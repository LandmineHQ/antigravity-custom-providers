import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { randomUUID } from 'node:crypto';
import { ProviderCredentialStore } from '../providerCredentials';
import type { ProviderRecord } from '../providerConfig';

const codec = { encryptString: (value: string) => 'test-encrypted:' + Buffer.from(value).toString('base64'),
  decryptString: (value: string) => value.startsWith('test-encrypted:')
    ? Buffer.from(value.slice(15), 'base64').toString('utf8') : 'DECRYPTION_FAILED' };
let directory: string, filename: string, provider: ProviderRecord;
beforeEach(() => {
  directory = fs.mkdtempSync(path.join(os.tmpdir(), 'provider-credentials-')); filename = path.join(directory, 'credentials.json');
  provider = { recordId: randomUUID(), api: 'openai-completions', baseURL: 'https://example.test/v1', apiKeyEnv: 'TEST_KEY', models: [] };
});
afterEach(() => fs.rmSync(directory, { recursive: true, force: true }));

describe('host provider credential storage', () => {
  it('does not create files on construction or resolving environment-only authentication', () => {
    const store = new ProviderCredentialStore(filename, codec);
    expect(store.resolve(provider, { TEST_KEY: 'environment-secret' })).toEqual({ apiKey: 'environment-secret', headers: {}, source: 'environment' });
    expect(fs.existsSync(filename)).toBe(false);
  });

  it('encrypts the whole credential payload and exposes only descriptors to clients', () => {
    const store = new ProviderCredentialStore(filename, codec);
    const descriptor = store.update(provider.recordId, { apiKey: 'saved-private-key', headers: { 'X-Private-Token': 'private-header-value' } });
    const raw = fs.readFileSync(filename, 'utf8');
    for (const secret of ['saved-private-key', 'private-header-value', 'X-Private-Token']) expect(raw).not.toContain(secret);
    expect(descriptor).toMatchObject({ hasSavedApiKey: true, headerNames: ['X-Private-Token'] });
    expect(JSON.stringify(descriptor)).not.toContain('saved-private-key');
    expect(store.resolve(provider, { TEST_KEY: 'environment-key' })).toEqual({ apiKey: 'saved-private-key', headers: { 'X-Private-Token': 'private-header-value' }, source: 'saved' });
  });

  it('uses the latest saved override, then restores environment authentication when removed', () => {
    const store = new ProviderCredentialStore(filename, codec);
    store.update(provider.recordId, { apiKey: 'first-key' });
    store.update(provider.recordId, { apiKey: 'second-key' });
    expect(store.resolve(provider, { TEST_KEY: 'env-key' }).apiKey).toBe('second-key');
    store.update(provider.recordId, { apiKey: null });
    expect(store.resolve(provider, { TEST_KEY: 'env-key' })).toMatchObject({ apiKey: 'env-key', source: 'environment' });
  });

  it('retains keys and custom headers independently when fields are absent', () => {
    const store = new ProviderCredentialStore(filename, codec);
    store.update(provider.recordId, { apiKey: 'key', headers: { 'X-Test': 'one' } });
    store.update(provider.recordId, { apiKey: 'updated-key' });
    expect(store.resolve(provider).headers).toEqual({ 'X-Test': 'one' });
    store.update(provider.recordId, { headers: { 'X-Other': 'two' } });
    expect(store.resolve(provider)).toMatchObject({ apiKey: 'updated-key', headers: { 'X-Other': 'two' } });
    store.update(provider.recordId, { headers: null });
    expect(store.resolve(provider).headers).toEqual({});
  });

  it('uses provider UUID across changes to display names, IDs, and endpoints', () => {
    const store = new ProviderCredentialStore(filename, codec); store.update(provider.recordId, { apiKey: 'stable-key' });
    expect(store.resolve({ ...provider, displayName: 'Renamed', baseURL: 'https://other.test/v1' }).apiKey).toBe('stable-key');
    expect(store.resolve({ ...provider, recordId: randomUUID() }).apiKey).toBe('');
  });

  it('supports descriptor CAS and rejects concurrent secret overwrite', () => {
    const store = new ProviderCredentialStore(filename, codec), original = store.describe(provider.recordId);
    store.update(provider.recordId, { apiKey: 'newer' }, original.revision);
    expect(() => store.update(provider.recordId, { apiKey: 'stale' }, original.revision)).toThrow('concurrently');
    expect(store.resolve(provider).apiKey).toBe('newer');
  });

  it('never falls back to environment authentication after a decryption failure', () => {
    const store = new ProviderCredentialStore(filename, codec); store.update(provider.recordId, { apiKey: 'key' });
    const broken = new ProviderCredentialStore(filename, { ...codec, decryptString: () => 'DECRYPTION_FAILED' });
    expect(() => broken.resolve(provider, { TEST_KEY: 'do-not-silently-use' })).toThrow('cannot be decrypted');
    expect(() => broken.describe(provider.recordId)).toThrow('cannot be decrypted');
    broken.delete(provider.recordId);
    expect(broken.resolve(provider, { TEST_KEY: 'valid-env' }).source).toBe('environment');
  });

  it('rejects masked, encrypted, and newline key drafts without changing the saved override', () => {
    const store = new ProviderCredentialStore(filename, codec); store.update(provider.recordId, { apiKey: 'keep' });
    for (const apiKey of ['********', 'enc:machine', 'local-gcm:machine', 'DECRYPTION_FAILED', 'bad\nkey'])
      expect(() => store.update(provider.recordId, { apiKey })).toThrow();
    expect(store.resolve(provider).apiKey).toBe('keep');
    expect(fs.readdirSync(directory)).toEqual(['credentials.json']);
  });

  it('rejects invalid, duplicate, or injected HTTP headers', () => {
    const store = new ProviderCredentialStore(filename, codec);
    for (const headers of [{ 'bad header': 'value' }, { Authorization: 'one', authorization: 'two' }, { 'X-Test': 'bad\r\nInjected: true' }])
      expect(() => store.update(provider.recordId, { headers })).toThrow();
  });

  it('does not replace a damaged file with an empty credential store', () => {
    const store = new ProviderCredentialStore(filename, codec); fs.writeFileSync(filename, 'corrupt', 'utf8');
    expect(() => store.resolve(provider)).toThrow('invalid');
    expect(() => store.update(provider.recordId, { apiKey: 'new' })).toThrow('invalid');
    expect(fs.readFileSync(filename, 'utf8')).toBe('corrupt');
  });

  it('deletes only the intended provider and does not reuse credentials with another UUID', () => {
    const store = new ProviderCredentialStore(filename, codec), other = { ...provider, recordId: randomUUID() };
    store.update(provider.recordId, { apiKey: 'delete-me' }); store.update(other.recordId, { apiKey: 'keep-me' });
    store.delete(provider.recordId);
    expect(store.describe(provider.recordId).hasSavedApiKey).toBe(false); expect(store.resolve(other).apiKey).toBe('keep-me');
    expect(store.resolve({ ...provider, recordId: randomUUID() }).apiKey).toBe('');
  });
});
