/** Host-only encrypted provider credentials. The YAML and browser descriptors never contain secret values. */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import type { SecretCodec } from './modelStore';
import type { ProviderRecord } from './providerConfig';

interface CredentialEnvelope { version: 1; providers: Record<string, string> }
interface Credentials { apiKey?: string; headers?: Record<string, string> }
export interface ProviderCredentialPatch {
  /** undefined preserves the stored value; null or empty removes the override and restores environment fallback. */
  apiKey?: string | null;
  /** The full explicit header dictionary. undefined preserves it; null removes it. */
  headers?: Record<string, string> | null;
}
export interface ProviderCredentialDescriptor {
  revision: string;
  hasSavedApiKey: boolean;
  headerNames: string[];
}
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const EMPTY: CredentialEnvelope = { version: 1, providers: {} };
const digest = (raw: string): string => createHash('sha256').update(raw).digest('hex');
const own = (object: object, key: string): boolean => Object.prototype.hasOwnProperty.call(object, key);
function providerKey(id: string): string {
  if (!UUID.test(id)) throw new Error('Provider credentials require a stable record UUID.');
  return id.toLowerCase();
}
function checked(value: unknown): Credentials {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid provider credential payload.');
  const result: Credentials = {};
  const source = value as Credentials;
  if (source.apiKey !== undefined) {
    if (typeof source.apiKey !== 'string' || /[\r\n\u0000]/.test(source.apiKey))
      throw new Error('Invalid API key.');
    if (source.apiKey) result.apiKey = source.apiKey;
  }
  if (source.headers !== undefined) {
    if (!source.headers || typeof source.headers !== 'object' || Array.isArray(source.headers))
      throw new Error('Invalid custom headers.');
    const names = new Set<string>();
    const entries: [string, string][] = [];
    for (const [name, content] of Object.entries(source.headers)) {
      if (!/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(name) || ['__proto__', 'constructor', 'prototype'].includes(name))
        throw new Error('Invalid custom header name.');
      if (names.has(name.toLowerCase())) throw new Error('Duplicate custom header name.');
      if (typeof content !== 'string' || /[\r\n\u0000]/.test(content)) throw new Error('Invalid custom header value.');
      names.add(name.toLowerCase()); entries.push([name, content]);
    }
    if (entries.length) result.headers = Object.fromEntries(entries);
  }
  return result;
}

export class ProviderCredentialStore {
  readonly filename: string;
  constructor(filename: string, private readonly codec: SecretCodec) { this.filename = path.resolve(filename); }

  describe(providerRecordId: string): ProviderCredentialDescriptor {
    const { envelope, revision } = this.read();
    const credentials = this.decode(envelope, providerKey(providerRecordId));
    return { revision, hasSavedApiKey: !!credentials.apiKey, headerNames: Object.keys(credentials.headers || {}) };
  }

  /** Called by the transport immediately before each new request, even for an older session mirror. */
  resolve(provider: ProviderRecord, environment: NodeJS.ProcessEnv = process.env): {
    apiKey: string; headers: Record<string, string>; source: 'saved' | 'environment' | 'none';
  } {
    const { envelope } = this.read();
    const credentials = this.decode(envelope, providerKey(provider.recordId));
    const fromEnvironment = provider.apiKeyEnv ? environment[provider.apiKeyEnv] || '' : '';
    return { apiKey: credentials.apiKey || fromEnvironment, headers: { ...(credentials.headers || {}) },
      source: credentials.apiKey ? 'saved' : fromEnvironment ? 'environment' : 'none' };
  }

  update(providerRecordId: string, patch: ProviderCredentialPatch, expectedRevision?: string): ProviderCredentialDescriptor {
    const id = providerKey(providerRecordId);
    this.withLock(() => {
      const { envelope, revision } = this.read();
      if (expectedRevision !== undefined && expectedRevision !== revision)
        throw new Error('Provider credentials changed concurrently; retry the edit.');
      const current = this.decode(envelope, id);
      if (own(patch, 'apiKey') && patch.apiKey !== undefined) {
        if (patch.apiKey === null || patch.apiKey === '') delete current.apiKey;
        else {
          if (typeof patch.apiKey !== 'string' || /^(?:\*{3,}|enc:|local-gcm:|DECRYPTION_FAILED)/.test(patch.apiKey))
            throw new Error('Enter a new API key, not a masked or machine-encrypted value.');
          current.apiKey = patch.apiKey;
        }
      }
      if (own(patch, 'headers') && patch.headers !== undefined) {
        if (patch.headers === null) delete current.headers;
        else current.headers = patch.headers;
      }
      const valid = checked(current);
      if (!valid.apiKey && !Object.keys(valid.headers || {}).length) delete envelope.providers[id];
      else envelope.providers[id] = this.codec.encryptString(JSON.stringify(valid));
      this.persist(envelope);
    });
    return this.describe(id);
  }

  /** Deletion never needs to decrypt a broken entry and cannot retain a hidden credential for old sessions. */
  delete(providerRecordId: string): void {
    const id = providerKey(providerRecordId);
    this.withLock(() => { const { envelope } = this.read(); delete envelope.providers[id]; this.persist(envelope); });
  }

  private read(): { envelope: CredentialEnvelope; revision: string } {
    let raw: string;
    try { raw = fs.readFileSync(this.filename, 'utf8'); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { envelope: { version: 1, providers: {} }, revision: digest(JSON.stringify(EMPTY)) };
      throw new Error('Provider credentials cannot be read.');
    }
    if (raw.length > 4 * 1024 * 1024) throw new Error('Provider credential file exceeds the supported size.');
    let envelope: CredentialEnvelope;
    try { envelope = JSON.parse(raw); } catch { throw new Error('Provider credential file is invalid.'); }
    if (!envelope || envelope.version !== 1 || !envelope.providers || typeof envelope.providers !== 'object' || Array.isArray(envelope.providers))
      throw new Error('Provider credential file has an unsupported structure.');
    for (const [id, ciphertext] of Object.entries(envelope.providers)) {
      if (!UUID.test(id) || typeof ciphertext !== 'string') throw new Error('Provider credential record is invalid.');
    }
    return { envelope, revision: digest(raw) };
  }

  private decode(envelope: CredentialEnvelope, id: string): Credentials {
    if (!own(envelope.providers, id)) return {};
    try {
      const plain = this.codec.decryptString(envelope.providers[id]);
      if (!plain || plain.startsWith('DECRYPTION_FAILED')) throw new Error();
      return checked(JSON.parse(plain));
    } catch { throw new Error('Saved provider credentials cannot be decrypted; enter them again.'); }
  }

  private persist(envelope: CredentialEnvelope): void {
    const temporary = `${this.filename}.${randomUUID()}.tmp`;
    try {
      fs.writeFileSync(temporary, JSON.stringify(envelope, null, 2) + '\n', { encoding: 'utf8', mode: 0o600, flag: 'wx' });
      fs.renameSync(temporary, this.filename);
    } finally { if (fs.existsSync(temporary)) fs.unlinkSync(temporary); }
  }

  private withLock<T>(operation: () => T): T {
    fs.mkdirSync(path.dirname(this.filename), { recursive: true, mode: 0o700 });
    const lock = `${this.filename}.lock`;
    let descriptor: number;
    try { descriptor = fs.openSync(lock, 'wx', 0o600); }
    catch { throw new Error('Provider credentials are being modified by another writer; retry.'); }
    try { return operation(); }
    finally { fs.closeSync(descriptor); fs.unlinkSync(lock); }
  }
}
