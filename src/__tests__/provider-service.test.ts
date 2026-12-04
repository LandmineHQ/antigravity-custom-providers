import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { randomUUID } from 'node:crypto';
import { ProviderService, type ProviderServiceOptions, type ProviderMigrationFilesPlan } from '../providerService';
import { closeProviderRuntimes } from '../providerRuntime';
import { ProviderEditConflict, ProviderRevisionConflict } from '../providerConfigStore';
import { parseProviderConfig, serializeProviderConfig, type ProviderConfig, type ProviderRecord } from '../providerConfig';
import type { ProviderEdit } from '../providerConfigMerge';
import type { ModelEntry, SecretCodec } from '../modelStore';

vi.mock('node:fs', async (original) => {
  const actual = await original<typeof import('node:fs')>();
  return { ...actual, renameSync: vi.fn(actual.renameSync) };
});

const codec: SecretCodec = {
  encryptString: (plain) => 'test:' + Buffer.from(plain).toString('base64'),
  decryptString: (cipher) => cipher.startsWith('test:') ? Buffer.from(cipher.slice(5), 'base64').toString('utf8') : 'DECRYPTION_FAILED',
};
const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value));
const record = (name = 'First'): ProviderRecord => ({ recordId: randomUUID(), displayName: name,
  api: 'openai-completions', baseURL: 'https://example.test/v1', models: [
    { recordId: randomUUID(), id: 'duplicate-upstream', name: 'Chat' },
    { recordId: randomUUID(), id: 'duplicate-upstream', name: 'Executor' },
  ] });
const fixture = (): ProviderConfig => ({ schemaVersion: 1, providers: { first: record(), second: record('Second') },
  routing: { defaultTarget: 'origin', rules: [] }, extensions: { preserved: true } });
const legacy = (change: Partial<ModelEntry> = {}): ModelEntry => ({ name: 'models/legacy', provider: 'custom',
  apiFormat: 'openai-responses', apiUrl: 'https://example.test/v1/responses', apiKey: 'migration-key',
  customHeaders: { 'X-Private': 'migration-header' }, externalModelName: 'legacy-upstream', contextWindow: 120000,
  maxOutputTokens: 8000, enabled: false, ...change });
let directory: string;
const service = (options: Partial<ProviderServiceOptions> = {}) => new ProviderService({ directory, codec,
  readLegacy: () => [], readLegacyRedirects: () => ({ version: 1, redirects: [] }), ...options });
const call = (value: ProviderService, action: string, payload?: any): any => value.actions()[`storage:providers-${action}`](payload);
function initialized(options: Partial<ProviderServiceOptions> = {}) {
  const value = service(options); value.runtime.config.initialize(fixture()); return value;
}
const edit = (value: ProviderService, id = 'first'): ProviderEdit => ({ providerId: id,
  provider: copy(value.runtime.config.reload().config.providers[id]) });
const savedBytes = (value: ProviderService) => [value.runtime.config.filename, value.runtime.credentials.filename]
  .map((filename) => fs.existsSync(filename) ? fs.readFileSync(filename, 'utf8') : undefined);
beforeEach(() => { directory = fs.mkdtempSync(path.join(os.tmpdir(), 'provider-service-test-')); });
afterEach(() => { closeProviderRuntimes(); vi.mocked(fs.renameSync).mockReset(); vi.restoreAllMocks(); fs.rmSync(directory, { recursive: true, force: true }); });

describe('host provider service transactions and redaction', () => {
  it('serializes native refreshes and coalesces changes arriving during an active refresh', async () => {
    const release: Array<(value: unknown) => void> = [];
    let active = 0, maximum = 0;
    const refresh = vi.fn(() => new Promise<unknown>((resolve) => {
      active++; maximum = Math.max(maximum, active);
      release.push((value) => { active--; resolve(value); });
    }));
    const value = initialized({ refresh });
    const first = call(value, 'refresh');
    await vi.waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
    const second = call(value, 'refresh'), third = call(value, 'refresh');
    expect(refresh).toHaveBeenCalledTimes(1);
    release.shift()!({ confirmed: true, generation: 1 });
    await vi.waitFor(() => expect(refresh).toHaveBeenCalledTimes(2));
    expect(call(value, 'get').refresh).toEqual({ state: 'refreshing' });
    release.shift()!({ confirmed: true, generation: 2 });
    for (const result of await Promise.all([first, second, third]))
      expect(result).toEqual({ state: 'confirmed', result: { confirmed: true, generation: 2 } });
    expect(maximum).toBe(1); expect(refresh).toHaveBeenCalledTimes(2);
  });

  it('can retry after a synchronously throwing native refresh adapter', async () => {
    const refresh = vi.fn(() => { throw new Error('private-native-error'); });
    const value = initialized({ refresh });
    expect(await call(value, 'refresh')).toEqual({ state: 'failed', message: 'Native model refresh was not confirmed; retry.' });
    await call(value, 'refresh'); expect(refresh).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(call(value, 'get').refresh)).not.toContain('private-native-error');
  });

  it('get has no file effects; a legacy file blocks initialization until a confirmed preview', () => {
    const value = service(); expect(call(value, 'get')).toMatchObject({ status: 'missing', canInitialize: true });
    expect(fs.readdirSync(directory)).toEqual([]);
    fs.writeFileSync(path.join(directory, 'custom_models.json'), '{"models":[]}', 'utf8');
    expect(call(value, 'get')).toMatchObject({ mode: 'legacy', canInitialize: false });
    expect(() => call(value, 'initialize')).toThrow('migration preview');
    expect(fs.readdirSync(directory)).toEqual(['custom_models.json']);
  });

  it('describes credentials as presence and header names and exports no secret values', () => {
    const value = initialized(), base = edit(value), provider = base.provider;
    value.runtime.credentials.update(provider.recordId, { apiKey: 'saved-key', headers: { 'X-Private': 'saved-header' } });
    const state = call(value, 'get');
    expect(state.credentials[provider.recordId]).toMatchObject({ hasSavedApiKey: true, headerNames: ['X-Private'] });
    expect(JSON.stringify(state)).not.toContain('saved-key'); expect(JSON.stringify(state)).not.toContain('saved-header');
    for (const scope of [undefined, { providerRecordId: provider.recordId.toUpperCase() }]) {
      const result = call(value, 'export', scope); expect(result.yaml).not.toMatch(/saved-key|saved-header|X-Private/);
      if (scope) expect(Object.keys(parseProviderConfig(result.yaml).config.providers)).toEqual(['first']);
    }
  });

  it('three-way merges by UUID, keeps automatic routing, and does not mutate credential drafts', () => {
    const value = initialized(), base = edit(value), local = copy(base), remote = copy(base);
    local.provider.displayName = 'First client'; remote.providerId = 'renamed'; remote.provider.models[0].name = 'Second client';
    call(value, 'save', { base, draft: local }); value.runtime.config.registerInternalModel('internal-added');
    const credentials = { apiKey: 'draft-key', headers: { 'X-Added': 'draft-header' } }, untouched = copy(credentials);
    const state = call(value, 'save', { base, draft: remote, credentials });
    expect(state.config.providers.first).toBeUndefined();
    expect(state.config.providers.renamed).toMatchObject({ recordId: base.provider.recordId, displayName: 'First client' });
    expect(state.config.providers.renamed.models[0].name).toBe('Second client');
    expect(state.config.routing.rules).toEqual([{ sourceModel: 'internal-added', target: 'default' }]);
    expect(credentials).toEqual(untouched); expect(remote.provider.displayName).toBe(base.provider.displayName);
  });

  it('does not commit either file on a card conflict and preserves both drafts', () => {
    const value = initialized(), base = edit(value), first = copy(base), second = copy(base);
    first.provider.baseURL = 'https://first.test/v1'; second.provider.baseURL = 'https://second.test/v1';
    call(value, 'save', { base, draft: first }); const before = savedBytes(value), credentials = { apiKey: 'keep-draft' };
    expect(() => call(value, 'save', { base, draft: second, credentials })).toThrow(ProviderEditConflict);
    expect(savedBytes(value)).toEqual(before); expect(credentials.apiKey).toBe('keep-draft');
    expect(second.provider.baseURL).toBe('https://second.test/v1');
  });

  it.each([
    { apiKey: '********' }, { apiKey: 'enc:machine' }, { apiKey: 'local-gcm:machine' }, { apiKey: 'fallback:machine' },
    { apiKey: 'DECRYPTION_FAILED' }, { apiKey: 'bad\nkey' },
    { headers: { Host: 'other.test' } }, { headers: { 'Content-Length': '8' } },
    { headers: { 'X-Private': '***masked' } }, { headers: { 'X-Private': 'bad\r\nsecret' } },
    { headers: { 'X-Private': 'first', 'x-private': 'second' } }, { headers: { 'bad header': 'secret' } },
  ])('rejects invalid secret/header drafts before saving settings (%#)', (credentials) => {
    const value = initialized(), base = edit(value), draft = copy(base); draft.provider.displayName = 'Must not save';
    const before = savedBytes(value);
    let failure: unknown; try { call(value, 'save', { base, draft, credentials }); } catch (error) { failure = error; }
    expect(failure).toBeInstanceOf(Error); expect(savedBytes(value)).toEqual(before);
    expect(String(failure)).not.toContain('bad\r\nsecret'); expect(draft.provider.displayName).toBe('Must not save');
    expect(fs.readdirSync(directory).sort()).toEqual(['providers.yaml']);
  });

  it('applies secret headers as case-insensitive increments and supports individual deletion and full clearing', () => {
    const value = initialized(), base = edit(value), provider = base.provider;
    value.runtime.credentials.update(provider.recordId, { apiKey: 'keep-key', headers: { 'X-One': 'one', 'X-Two': 'two', 'X-Remove': 'gone' } });
    const credentialRevision = value.runtime.credentials.describe(provider.recordId).revision;
    call(value, 'save', { base, draft: base, credentials: { headers: { 'x-one': 'updated', 'X-New': 'new', 'x-remove': '' } }, credentialRevision });
    expect(value.runtime.credentials.resolve(provider)).toMatchObject({ apiKey: 'keep-key', headers: { 'x-one': 'updated', 'X-Two': 'two', 'X-New': 'new' } });
    call(value, 'save', { base, draft: base, credentials: { apiKey: null } });
    expect(value.runtime.credentials.resolve(provider).headers['X-Two']).toBe('two');
    call(value, 'save', { base, draft: base, credentials: { headers: null } });
    expect(value.runtime.credentials.resolve(provider)).toMatchObject({ apiKey: '', headers: {} });
  });

  it('rejects stale credential CAS before config changes and never overwrites a concurrent credential writer', () => {
    const value = initialized(), base = edit(value), draft = copy(base); draft.provider.displayName = 'Rejected';
    const revision = value.runtime.credentials.describe(base.provider.recordId).revision;
    value.runtime.credentials.update(base.provider.recordId, { apiKey: 'newer-key' }); const before = savedBytes(value);
    expect(() => call(value, 'save', { base, draft, credentials: { apiKey: 'stale-key' }, credentialRevision: revision })).toThrow(/concurr|another client|changed/);
    expect(savedBytes(value)).toEqual(before); expect(value.runtime.credentials.resolve(base.provider).apiKey).toBe('newer-key');
  });

  it('does not partially save when encryption fails, and error details never expose the key', () => {
    const failingCodec = { ...codec, encryptString: () => { throw new Error('backend echoed draft-sensitive-key'); } };
    const value = initialized({ codec: failingCodec }), base = edit(value), draft = copy(base); draft.provider.displayName = 'Rejected';
    const before = savedBytes(value);
    expect(() => call(value, 'save', { base, draft, credentials: { apiKey: 'draft-sensitive-key' } })).toThrow();
    expect(savedBytes(value)).toEqual(before);
    try { call(value, 'save', { base, draft, credentials: { apiKey: 'draft-sensitive-key' } }); }
    catch (error) { expect(String(error)).not.toContain('draft-sensitive-key'); }
  });

  it('rolls back prepared credentials after a YAML commit failure and leaves no transaction files', async () => {
    const value = initialized(), base = edit(value); value.runtime.credentials.update(base.provider.recordId, { apiKey: 'old-key' });
    const draft = copy(base); draft.provider.displayName = 'Rejected'; const before = savedBytes(value);
    const native = await vi.importActual<typeof import('node:fs')>('node:fs');
    let reachedYamlCommit = false;
    vi.mocked(fs.renameSync).mockImplementation((source, destination) => {
      if (String(destination) === value.runtime.config.filename) {
        expect(value.runtime.credentials.resolve(base.provider).apiKey).toBe('new-key'); reachedYamlCommit = true;
        throw new Error('injected YAML rename failure');
      }
      return native.renameSync(source, destination);
    });
    expect(() => call(value, 'save', { base, draft, credentials: { apiKey: 'new-key' } })).toThrow();
    expect(reachedYamlCommit).toBe(true); expect(savedBytes(value)).toEqual(before);
    expect(fs.readdirSync(directory).sort()).toEqual(['provider_credentials.json', 'providers.yaml']);
  });

  it('preserves a non-cooperating writer and encrypted recovery bytes instead of rolling its credentials back', async () => {
    const value = initialized(), base = edit(value); value.runtime.credentials.update(base.provider.recordId, { apiKey: 'original-key' });
    const draft = copy(base); draft.provider.displayName = 'Must not save'; const before = savedBytes(value);
    const native = await vi.importActual<typeof import('node:fs')>('node:fs');
    vi.mocked(fs.renameSync).mockImplementation((source, destination) => {
      native.renameSync(source, destination);
      if (String(destination) === value.runtime.credentials.filename) {
        const envelope = JSON.parse(fs.readFileSync(destination, 'utf8'));
        envelope.providers[base.provider.recordId.toLowerCase()] = codec.encryptString(JSON.stringify({ apiKey: 'concurrent-private-key' }));
        native.writeFileSync(destination, JSON.stringify(envelope), 'utf8');
      }
    });
    expect(() => call(value, 'save', { base, draft, credentials: { apiKey: 'transaction-key' } })).toThrow('could not be rolled back safely');
    expect(value.runtime.credentials.resolve(base.provider).apiKey).toBe('concurrent-private-key');
    expect(fs.readFileSync(value.runtime.config.filename, 'utf8')).toBe(before[0]);
    const recovery = fs.readdirSync(directory).find((name) => name.startsWith('.provider-transaction-'))!;
    expect(fs.readFileSync(path.join(directory, recovery, 'provider_credentials.json.original'), 'utf8')).toBe(before[1]);
    expect(fs.readdirSync(directory).some((name) => name.endsWith('.lock'))).toBe(false);
  });

  it('checks default and rule revisions and preserves new rules on later card saves', () => {
    const value = initialized(), base = edit(value), stale = call(value, 'get').revision;
    const next = call(value, 'set-rule', { sourceModel: 'models/internal', target: 'default', revision: stale });
    for (const [action, payload] of [
      ['set-default', { target: 'origin', revision: stale }], ['set-rule', { sourceModel: 'other', target: 'origin', revision: stale }],
      ['delete-rule', { sourceModel: 'internal', revision: stale }],
    ] as const) expect(() => call(value, action, payload)).toThrow(ProviderRevisionConflict);
    expect(call(value, 'get').revision).toBe(next.revision);
    call(value, 'save', { base, draft: { ...base, provider: { ...base.provider, displayName: 'Updated' } } });
    expect(call(value, 'get').config.routing.rules).toEqual([{ sourceModel: 'internal', target: 'default' }]);
  });
  it('stores a descendant native target without touching the global default or rules', () => {
    const value = initialized(), state = call(value, 'get');
    const provider = state.config.providers.first, model = provider.models[0];
    const selected = call(value, 'set-descendant-target', { revision: state.revision,
      target: { kind: 'model', providerRecordId: provider.recordId, modelRecordId: model.recordId } });
    expect(selected.config.routing.descendantNativeTarget).toMatchObject({ modelRecordId: model.recordId });
    expect(selected.config.routing.defaultTarget).toBe('origin');
    expect(selected.config.routing.rules).toEqual([]);
    expect(() => call(value, 'set-descendant-target', { revision: state.revision, target: 'origin' }))
      .toThrow(ProviderRevisionConflict);
    expect(call(value, 'set-descendant-target', { revision: selected.revision, target: 'origin' })
      .config.routing.descendantNativeTarget).toBe('origin');
  });
});

describe('provider import previews and confirmation', () => {
  it('merges simultaneous provider-ID swaps by UUID independently of source ordering', () => {
    const value = initialized(), initial = value.runtime.config.reload().config, incoming = copy(initial);
    incoming.providers = { second: incoming.providers.first, first: incoming.providers.second };
    const preview = call(value, 'preview-import', { yaml: serializeProviderConfig(incoming), mode: 'merge' });
    const state = call(value, 'confirm-import', { token: preview.token });
    expect(state.config.providers.second.recordId).toBe(initial.providers.first.recordId);
    expect(state.config.providers.first.recordId).toBe(initial.providers.second.recordId);
    expect(preview.preview.deleted).toEqual([]);
  });

  it('provider-only merge preserves omitted target models and every unrelated public setting', () => {
    const value = initialized(), initial = value.runtime.config.reload().config, incoming = copy(initial);
    incoming.providers.first.models = [incoming.providers.first.models[0]]; incoming.providers.first.models[0].name = 'Scoped import';
    incoming.providers.second.displayName = 'Ignored'; incoming.extensions = { ignored: true };
    incoming.routing.rules = [{ sourceModel: 'ignored', target: 'origin' }];
    const preview = call(value, 'preview-import', { yaml: serializeProviderConfig(incoming), mode: 'merge', providerRecordId: initial.providers.first.recordId });
    const state = call(value, 'confirm-import', { token: preview.token });
    expect(preview.preview.deleted).toEqual([]); expect(state.config.providers.first.models).toHaveLength(2);
    expect(state.config.providers.first.models[0].name).toBe('Scoped import'); expect(state.config.providers.second).toEqual(initial.providers.second);
    expect(state.config.extensions).toEqual(initial.extensions); expect(state.config.routing).toEqual(initial.routing);
  });

  it.each(['delete', 'import'] as const)('rolls back credential removal when %s cannot publish YAML', async (kind) => {
    const value = initialized(), base = edit(value); value.runtime.credentials.update(base.provider.recordId, { apiKey: 'keep-on-failure' });
    const incoming = value.runtime.config.reload().config; delete incoming.providers.first;
    const preview = kind === 'import' ? call(value, 'preview-import', { yaml: serializeProviderConfig(incoming), mode: 'replace' }) : undefined;
    const before = savedBytes(value), native = await vi.importActual<typeof import('node:fs')>('node:fs'); let removalPrepared = false;
    vi.mocked(fs.renameSync).mockImplementation((source, destination) => {
      if (String(destination) === value.runtime.config.filename) {
        expect(value.runtime.credentials.describe(base.provider.recordId).hasSavedApiKey).toBe(false); removalPrepared = true;
        throw new Error('injected final YAML failure');
      }
      native.renameSync(source, destination);
    });
    expect(() => call(value, kind === 'import' ? 'confirm-import' : 'delete', kind === 'import' ? { token: preview.token } : { base })).toThrow();
    expect(removalPrepared).toBe(true); expect(savedBytes(value)).toEqual(before);
    expect(fs.readdirSync(directory).sort()).toEqual(['provider_credentials.json', 'providers.yaml']);
  });

  it('merges by case-insensitive UUID, retains omitted models, and imports full public extensions/routing', () => {
    const value = initialized(), before = value.runtime.config.reload().config, incoming = copy(before);
    const first = incoming.providers.first; first.recordId = first.recordId.toUpperCase(); first.models = [first.models[0]];
    first.models[0].name = 'Imported'; incoming.providers = { renamed: first }; incoming.extensions = { imported: true };
    incoming.routing.rules.push({ sourceModel: 'new-internal', target: 'origin' });
    const preview = call(value, 'preview-import', { yaml: serializeProviderConfig(incoming), mode: 'merge' });
    expect(preview.preview.deleted).toEqual([]); const state = call(value, 'confirm-import', { token: preview.token });
    expect(state.config.providers.first).toBeUndefined(); expect(state.config.providers.renamed.models).toHaveLength(2);
    expect(state.config.providers.renamed.models[0].name).toBe('Imported'); expect(state.config.providers.second).toEqual(before.providers.second);
    expect(state.config.extensions).toEqual({ imported: true }); expect(state.config.routing.rules).toContainEqual({ sourceModel: 'new-internal', target: 'origin' });
  });

  it('provider-only replace ignores other imported providers and routing while previewing only target deletions', () => {
    const value = initialized(), initial = value.runtime.config.reload().config, incoming = copy(initial);
    incoming.providers.first.models.shift(); incoming.providers.second.displayName = 'Must be ignored';
    incoming.providers.third = record('Must not be added'); incoming.routing.rules = [{ sourceModel: 'ignored-rule', target: 'origin' }];
    const preview = call(value, 'preview-import', { yaml: serializeProviderConfig(incoming), mode: 'replace', providerRecordId: initial.providers.first.recordId.toUpperCase() });
    expect(preview.preview.deleted.map((item: any) => item.recordId)).toEqual([initial.providers.first.models[0].recordId]);
    const state = call(value, 'confirm-import', { token: preview.token });
    expect(state.config.providers.second).toEqual(initial.providers.second); expect(state.config.providers.third).toBeUndefined();
    expect(state.config.routing).toEqual(initial.routing);
  });

  it('rejects provider-only sources for another UUID without reassigning saved credentials', () => {
    const value = initialized(), initial = value.runtime.config.reload().config, incoming = copy(initial); delete incoming.providers.first;
    const before = savedBytes(value);
    expect(() => call(value, 'preview-import', { yaml: serializeProviderConfig(incoming), providerRecordId: initial.providers.first.recordId })).toThrow(/UUID|record|Provider/);
    expect(savedBytes(value)).toEqual(before);
  });

  it('requires a frozen, unexpired token, previews replacement deletions, and cleans up only removed credentials', () => {
    const value = initialized(), initial = value.runtime.config.reload().config, incoming = copy(initial);
    for (const provider of Object.values(initial.providers)) value.runtime.credentials.update(provider.recordId, { apiKey: provider.displayName + '-key' });
    delete incoming.providers.second; incoming.providers.first.models.pop();
    const before = savedBytes(value), preview = call(value, 'preview-import', { yaml: serializeProviderConfig(incoming), mode: 'replace' });
    expect(savedBytes(value)).toEqual(before); expect(preview.preview.deleted).toHaveLength(4);
    preview.preview.config.providers.first.displayName = 'Tampered response';
    expect(() => call(value, 'confirm-import', { token: 'invented' })).toThrow('Preview');
    const state = call(value, 'confirm-import', { token: preview.token, config: initial });
    expect(state.config.providers.first.displayName).toBe(initial.providers.first.displayName); expect(state.config.providers.second).toBeUndefined();
    expect(value.runtime.credentials.resolve(initial.providers.first).apiKey).toBe('First-key');
    expect(value.runtime.credentials.describe(initial.providers.second.recordId).hasSavedApiKey).toBe(false);
    expect(() => call(value, 'confirm-import', { token: preview.token })).toThrow('Preview');
    const expiring = call(value, 'preview-import', { yaml: serializeProviderConfig(state.config) });
    const now = Date.now(); vi.spyOn(Date, 'now').mockReturnValue(now + 16 * 60000);
    expect(() => call(value, 'confirm-import', { token: expiring.token })).toThrow('expired');
  });

  it('invalidates confirmation after configuration or credential changes without deleting new data', () => {
    const value = initialized(), incoming = value.runtime.config.reload().config; delete incoming.providers.second;
    const payload = { yaml: serializeProviderConfig(incoming), mode: 'replace' }, preview = call(value, 'preview-import', payload);
    value.runtime.config.registerInternalModel('concurrent'); let before = savedBytes(value);
    expect(() => call(value, 'confirm-import', { token: preview.token })).toThrow(/changed|reload/); expect(savedBytes(value)).toEqual(before);
    const fresh = call(value, 'preview-import', payload), second = edit(value, 'second').provider;
    value.runtime.credentials.update(second.recordId, { apiKey: 'concurrent-credential' }); before = savedBytes(value);
    expect(() => call(value, 'confirm-import', { token: fresh.token })).toThrow(/changed|preview|concurr/); expect(savedBytes(value)).toEqual(before);
  });
});

describe('explicit legacy migration', () => {
  function migration(options: Partial<ProviderServiceOptions> = {}) {
    const models = [legacy({ fallbackModels: ['models/other'], googlePool: { strategy: 'round-robin' } })];
    fs.writeFileSync(path.join(directory, 'custom_models.json'), JSON.stringify({ models: ['original-encrypted-record'] }), 'utf8');
    fs.writeFileSync(path.join(directory, 'custom_model_identities.json'), '{"original":"native-identity"}', 'utf8');
    fs.writeFileSync(path.join(directory, 'native_model_redirects.json'), '{"version":1,"redirects":[]}', 'utf8');
    const value = service({ readLegacy: () => models, readLegacyRedirects: () => ({ version: 1, redirects: [
      { sourceModel: 'enabled-internal', targetModel: models[0].name, enabled: true },
      { sourceModel: 'disabled-internal', targetModel: models[0].name, enabled: false },
    ] }), ...options });
    return { value, models };
  }

  it('preview never writes and exposes migration warnings without keys, pool credentials, or fallback fields', () => {
    const { value } = migration(), before = fs.readdirSync(directory), preview = call(value, 'preview-migration');
    expect(fs.readdirSync(directory)).toEqual(before); expect(fs.existsSync(value.runtime.config.filename)).toBe(false);
    expect(preview.preview.warnings.map((item: any) => item.code)).toEqual(expect.arrayContaining(['google-account-pool', 'fallback-removed', 'redirect-target-disabled']));
    const provider = Object.values(preview.preview.config.providers)[0] as ProviderRecord;
    expect(provider.models[0].enabled).toBe(false); expect(preview.preview.config.routing.rules[1].target).toBe('origin');
    expect(JSON.stringify(preview)).not.toMatch(/migration-key|migration-header|round-robin|fallbackModels/);
  });

  it('plans identity files without preview writes and backs up original bytes before confirming edited plans', () => {
    let calls = 0;
    const { value } = migration({ prepareMigrationFiles: (preview, config) => {
      calls++; const backups = path.join(directory, 'backups'); expect(fs.existsSync(backups)).toBe(calls > 1);
      if (calls > 1) {
        const backup = path.join(backups, fs.readdirSync(backups)[0]);
        expect(fs.readFileSync(path.join(backup, 'custom_model_identities.json'), 'utf8')).toBe('{"original":"native-identity"}');
      }
      expect(fs.existsSync(value.runtime.config.filename)).toBe(false); expect(preview.secrets[0].apiKey).toBe('migration-key');
      expect(Object.values(config.providers)[0].models[0].enabled).toBe(false);
      return { files: [{ filename: 'custom_model_identities.json', content: '{"preserved":"native-identity"}' },
        { filename: 'provider_legacy_aliases.json', content: '{"version":1,"aliases":[]}' }], warnings: [] };
    } });
    const originalFiles = fs.readdirSync(directory), preview = call(value, 'preview-migration'); expect(fs.readdirSync(directory)).toEqual(originalFiles);
    const config = copy(preview.preview.config), provider = Object.values(config.providers)[0] as ProviderRecord;
    const oldId = Object.keys(config.providers)[0]; delete config.providers[oldId]; config.providers.renamed = provider; provider.displayName = 'Renamed';
    const state = call(value, 'confirm-migration', { token: preview.token, config }); expect(calls).toBe(2);
    expect(state.mode).toBe('providers'); expect(state.config.providers.renamed.recordId).toBe(provider.recordId);
    expect(value.runtime.credentials.resolve(provider)).toMatchObject({ apiKey: 'migration-key', headers: { 'X-Private': 'migration-header' } });
    expect(fs.readFileSync(path.join(directory, 'custom_model_identities.json'), 'utf8')).toBe('{"preserved":"native-identity"}');
    expect(fs.readFileSync(path.join(directory, 'custom_models.json'), 'utf8')).toBe('{"models":["original-encrypted-record"]}');
    expect(() => call(value, 'confirm-migration', { token: preview.token })).toThrow('Preview');
  });

  it('exposes native planner warnings while freezing host file contents and redacting private warning metadata', () => {
    const planned: ProviderMigrationFilesPlan = { files: [{ filename: 'custom_model_identities.json', content: '{"frozen":"identity"}' }],
      warnings: [{ code: 'implicit-capabilities', message: 'Review native placeholder preservation.', requiresAttention: true,
        privateMetadata: 'host-private-metadata' } as any] };
    const planner = vi.fn(() => planned), { value } = migration({ prepareMigrationFiles: planner }), originalFiles = fs.readdirSync(directory);
    const preview = call(value, 'preview-migration'); expect(planner).toHaveBeenCalledOnce();
    expect(fs.readdirSync(directory)).toEqual(originalFiles);
    expect(preview.preview.warnings).toContainEqual({ code: 'implicit-capabilities', message: 'Review native placeholder preservation.', requiresAttention: true });
    expect(JSON.stringify(preview)).not.toMatch(/host-private-metadata|frozen|custom_model_identities/);
    planned.files[0].content = '{"tampered":"host-output"}'; planned.warnings[0].message = 'Tampered host warning';
    preview.preview.warnings.find((warning: any) => warning.message === 'Review native placeholder preservation.').message = 'Tampered response';
    call(value, 'confirm-migration', { token: preview.token });
    expect(planner).toHaveBeenCalledOnce(); expect(fs.readFileSync(path.join(directory, 'custom_model_identities.json'), 'utf8')).toBe('{"frozen":"identity"}');
  });

  it('requires a new preview when a permitted name/group edit produces an unreviewed native warning', () => {
    const { value } = migration({ prepareMigrationFiles: (_preview, config) => ({ files: [], warnings:
      Object.values(config.providers).some((provider) => provider.displayName === 'Edited')
        ? [{ code: 'implicit-capabilities', message: 'Review this changed native identity plan.', requiresAttention: true }] : [] }) });
    const preview = call(value, 'preview-migration'), config = copy(preview.preview.config);
    (Object.values(config.providers)[0] as ProviderRecord).displayName = 'Edited';
    const before = savedBytes(value), identityBefore = fs.readFileSync(path.join(directory, 'custom_model_identities.json'), 'utf8');
    expect(() => call(value, 'confirm-migration', { token: preview.token, config })).toThrow('warnings changed');
    expect(savedBytes(value)).toEqual(before); expect(fs.readFileSync(path.join(directory, 'custom_model_identities.json'), 'utf8')).toBe(identityBefore);
  });

  it.each([
    { files: [{ filename: '../outside.json', content: '{}' }], warnings: [] },
    { files: [{ filename: 'custom_model_identities.json', content: '{}' }, { filename: 'custom_model_identities.json', content: '{}' }], warnings: [] },
    { files: [], warnings: [{ code: 'implicit-capabilities', message: 'Missing acknowledgement flag' }] },
  ])('rejects malformed host planner output during read-only preview (%#)', (planned) => {
    const { value } = migration({ prepareMigrationFiles: () => planned as ProviderMigrationFilesPlan }), before = fs.readdirSync(directory);
    expect(() => call(value, 'preview-migration')).toThrow('Legacy migration preview could not be prepared'); expect(fs.readdirSync(directory)).toEqual(before);
  });

  it('regroups only existing preview models and updates concrete redirects to the reviewed provider UUID', () => {
    const { value } = migration({ readLegacy: () => [legacy(), legacy({ name: 'models/other', apiKey: 'other-key', externalModelName: 'other-upstream' })] });
    const preview = call(value, 'preview-migration'), config = copy(preview.preview.config), providers = Object.values(config.providers) as ProviderRecord[];
    const model = providers[0].models.shift()!; providers[1].models.push(model);
    const state = call(value, 'confirm-migration', { token: preview.token, config });
    expect(state.config.routing.rules[0].target).toMatchObject({ modelRecordId: model.recordId, providerRecordId: providers[1].recordId });
    expect(state.config.providers[Object.keys(config.providers)[0]].models).toEqual([]);
  });

  it('rolls back identity sidecars and credentials when final YAML enabling fails, retaining original backups', async () => {
    const originalAliases = '{"version":1,"aliases":["old"]}';
    const { value } = migration({ prepareMigrationFiles: () => ({ files: [
      { filename: 'custom_model_identities.json', content: '{"new":"identity"}' },
      { filename: 'provider_legacy_aliases.json', content: '{"new":"aliases"}' },
    ], warnings: [] }) });
    fs.writeFileSync(path.join(directory, 'provider_legacy_aliases.json'), originalAliases, 'utf8');
    const existing = record(); value.runtime.credentials.update(existing.recordId, { apiKey: 'preserved-orphan-key' });
    const before = savedBytes(value), preview = call(value, 'preview-migration'), native = await vi.importActual<typeof import('node:fs')>('node:fs');
    const migrated = Object.values(preview.preview.config.providers)[0] as ProviderRecord; let publishedBeforeYaml = false;
    vi.mocked(fs.renameSync).mockImplementation((source, destination) => {
      if (String(destination) === value.runtime.config.filename) {
        expect(fs.readFileSync(path.join(directory, 'custom_model_identities.json'), 'utf8')).toBe('{"new":"identity"}');
        expect(fs.readFileSync(path.join(directory, 'provider_legacy_aliases.json'), 'utf8')).toBe('{"new":"aliases"}');
        expect(value.runtime.credentials.resolve(migrated).apiKey).toBe('migration-key'); publishedBeforeYaml = true;
        throw new Error('injected YAML enable failure');
      }
      native.renameSync(source, destination);
    });
    expect(() => call(value, 'confirm-migration', { token: preview.token })).toThrow();
    expect(publishedBeforeYaml).toBe(true); expect(savedBytes(value)).toEqual(before);
    expect(fs.readFileSync(path.join(directory, 'custom_model_identities.json'), 'utf8')).toBe('{"original":"native-identity"}');
    expect(fs.readFileSync(path.join(directory, 'provider_legacy_aliases.json'), 'utf8')).toBe(originalAliases);
    const backups = path.join(directory, 'backups'), backup = path.join(backups, fs.readdirSync(backups)[0]);
    expect(fs.readdirSync(backup).sort()).toEqual(['custom_model_identities.json', 'custom_models.json', 'native_model_redirects.json', 'provider_credentials.json', 'provider_legacy_aliases.json']);
    expect(fs.readFileSync(path.join(backup, 'provider_credentials.json'), 'utf8')).toBe(before[1]);
    expect(fs.readdirSync(directory).some((name) => name.startsWith('.provider-transaction-') || name.endsWith('.lock'))).toBe(false);
  });

  it.each(['provider-uuid', 'model-uuid', 'endpoint', 'model-payload', 'other-token'])('rejects migration confirmation identity/secret reassignment (%s)', (kind) => {
    const { value } = migration(), first = call(value, 'preview-migration'), second = call(value, 'preview-migration');
    const config = copy(kind === 'other-token' ? second.preview.config : first.preview.config), provider = Object.values(config.providers)[0] as ProviderRecord;
    if (kind === 'provider-uuid') provider.recordId = randomUUID();
    if (kind === 'model-uuid') provider.models[0].recordId = randomUUID();
    if (kind === 'endpoint') provider.baseURL = 'https://different.test/v1';
    if (kind === 'model-payload') provider.models[0].id = 'unrelated-model';
    expect(() => call(value, 'confirm-migration', { token: first.token, config })).toThrow(/preview|identit|changed/i);
    expect(fs.existsSync(value.runtime.config.filename)).toBe(false); expect(fs.existsSync(value.runtime.credentials.filename)).toBe(false);
  });

  it.each(['custom_models.json', 'custom_model_identities.json', 'provider_legacy_aliases.json', 'provider_credentials.json'])
  ('stale %s bytes invalidate confirmation without writing YAML or credentials', (filename) => {
    const { value } = migration(), preview = call(value, 'preview-migration');
    fs.appendFileSync(path.join(directory, filename), '\n', 'utf8');
    const beforeCredentials = fs.existsSync(value.runtime.credentials.filename) ? fs.readFileSync(value.runtime.credentials.filename, 'utf8') : undefined;
    expect(() => call(value, 'confirm-migration', { token: preview.token })).toThrow('changed');
    expect(fs.existsSync(value.runtime.config.filename)).toBe(false);
    expect(fs.existsSync(value.runtime.credentials.filename) ? fs.readFileSync(value.runtime.credentials.filename, 'utf8') : undefined).toBe(beforeCredentials);
  });

  it('a failed preview planner leaves original files usable and creates no backup, credentials, or YAML', () => {
    const { value } = migration({ prepareMigrationFiles: () => { throw new Error('injected private preparation details'); } });
    const beforeFiles = fs.readdirSync(directory), before = fs.readFileSync(path.join(directory, 'custom_model_identities.json'), 'utf8');
    expect(() => call(value, 'preview-migration')).toThrow('Legacy migration preview could not be prepared');
    expect(fs.readdirSync(directory)).toEqual(beforeFiles);
    expect(fs.readFileSync(path.join(directory, 'custom_model_identities.json'), 'utf8')).toBe(before);
  });
});
