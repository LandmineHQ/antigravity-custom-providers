import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import {
  captureModelSelection, getExecutionSelection, SessionModelSnapshots, SessionModelSnapshotError,
  SessionSnapshotRevisionConflict, type SessionModelState,
} from '../sessionModelSnapshots';
import type { ModelTarget, ProviderConfig } from '../providerConfig';
import type { SecretCodec } from '../modelStore';

vi.mock('node:fs', { spy: true });

const PROVIDER = '10000000-0000-4000-8000-000000000001';
const MODEL = '20000000-0000-4000-8000-000000000001';
const SECOND = '20000000-0000-4000-8000-000000000002';
const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value));
function fixture(): ProviderConfig {
  return { schemaVersion: 1, providers: { custom: {
    recordId: PROVIDER, displayName: 'Original provider', baseURL: 'https://original.test/v1',
    api: 'openai-completions', apiKeyEnv: 'ORIGINAL_KEY', timeout: 1000,
    extra: { vendorSetting: ['preserve', 'all'] }, models: [
      { recordId: MODEL, id: 'upstream-original', name: 'Daily', maxTokens: 2000,
        reasoningEfforts: { high: 'wire-high', max: 'wire-max' }, defaultReasoningEffort: 'high',
        nativeRoles: ['orchestrator', 'executor'], extra: { temperature: 0.4 } },
      { recordId: SECOND, id: 'upstream-original', name: 'Independent duplicate' },
    ],
  } }, routing: { defaultTarget: 'origin', rules: [] } };
}
function target(modelRecordId = MODEL, effort?: ModelTarget['effort']): ModelTarget {
  return { kind: 'model', providerRecordId: PROVIDER, modelRecordId,
    ...(effort === undefined ? {} : { effort }) };
}
// Tests use an isolated key and a real cipher; no Electron, credential store, environment lookup, or user directory.
function testCodec(): SecretCodec {
  const key = randomBytes(32);
  return {
    encryptString(value) {
      const nonce = randomBytes(12), cipher = createCipheriv('aes-256-gcm', key, nonce);
      const encrypted = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
      return Buffer.concat([nonce, cipher.getAuthTag(), encrypted]).toString('base64');
    },
    decryptString(value) {
      const bytes = Buffer.from(value, 'base64'), decipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12));
      decipher.setAuthTag(bytes.subarray(12, 28));
      return Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString('utf8');
    },
  };
}
function expectCode(action: () => unknown, code: string): void {
  let caught: unknown;
  try { action(); } catch (error) { caught = error; }
  expect(caught).toBeInstanceOf(SessionModelSnapshotError);
  expect(caught).toMatchObject({ code });
}
let directory: string, codec: SecretCodec, sequence: number;
const clock = () => new Date('2026-12-02T12:00:00.000Z');
const store = (overrides: Partial<ConstructorParameters<typeof SessionModelSnapshots>[0]> = {}) => new SessionModelSnapshots({
  directory, codec, clock, createId: () => `revision-${++sequence}`, ...overrides,
});
function diskFile(id = 'stable-session'): string {
  return path.join(directory, `${createHash('sha256').update(id).digest('hex')}.json`);
}
function seed(id = 'stable-session', config = fixture()): SessionModelState {
  return store().select(id, 'chat', target(), config, null);
}
function corruptWith(value: unknown, id = 'stable-session'): void {
  fs.writeFileSync(diskFile(id), JSON.stringify({ schemaVersion: 1, payload: codec.encryptString(JSON.stringify(value)) }), 'utf8');
}
beforeEach(() => {
  directory = fs.mkdtempSync(path.join(os.tmpdir(), 'session-snapshots-'));
  codec = testCodec(); sequence = 0;
});
afterEach(() => { vi.restoreAllMocks(); fs.rmSync(directory, { recursive: true, force: true }); });

describe('persistent direct session model snapshots', () => {
  it('requires explicit directory and codec and performs no constructor I/O', () => {
    const absent = path.join(directory, 'not-created');
    const repository = store({ directory: absent });
    expect(repository.load('session')).toBeNull(); expect(fs.existsSync(absent)).toBe(false);
    expect(() => new SessionModelSnapshots({ directory } as never)).toThrow(SessionModelSnapshotError);
    expect(fs.readdirSync(directory)).toEqual([]);
  });

  it('persists across instances and messages without automatically recapturing settings', () => {
    const config = fixture(), original = seed('stable-session', config);
    config.providers.custom.models[0].id = 'upstream-new';
    config.providers.custom.baseURL = 'https://new.test/v2';
    const restored = store().load('stable-session')!;
    expect(restored).toEqual(original);
    const first = getExecutionSelection(restored.selections.chat!, config);
    const second = getExecutionSelection(store().load('stable-session')!.selections.chat!, config);
    expect(first).toEqual(second);
    expect(first.model.id).toBe('upstream-original');
    expect(first.provider.baseURL).toBe('https://original.test/v1');
    expect(first.currentProvider.baseURL).toBe('https://new.test/v2');
  });

  it('links provider and model UUIDs through provider rename and editable upstream IDs', () => {
    const state = seed(), config = fixture();
    config.providers.renamed = config.providers.custom; delete config.providers.custom;
    config.providers.renamed.displayName = 'Renamed';
    config.providers.renamed.models[0].id = 'changed-upstream-id';
    const result = getExecutionSelection(state.selections.chat!, config);
    expect(result.currentProviderId).toBe('renamed'); expect(result.providerRecordId).toBe(PROVIDER);
    expect(result.model.id).toBe('upstream-original');
    const refreshed = store().update('stable-session', 'chat', config, state.revision);
    expect(refreshed.selections.chat!.model.id).toBe('changed-upstream-id');
    expect(refreshed.selections.chat!.provider.displayName).toBe('Renamed');
  });

  it('keeps duplicate upstream IDs independently selectable by model UUID', () => {
    const state = store().select('session', 'chat', target(SECOND), fixture(), null);
    expect(state.selections.chat).toMatchObject({ modelRecordId: SECOND, model: { name: 'Independent duplicate' } });
    expect(state.selections.chat!.effort).toBeUndefined();
  });

  it('takes defaults independently for new sessions and preserves explicit effort per session', () => {
    const config = fixture(), repository = store();
    const first = repository.select('first', 'chat', target(MODEL, 'max'), config, null);
    const second = repository.select('second', 'chat', target(), config, null);
    expect(first.selections.chat!.effort).toBe('max'); expect(second.selections.chat!.effort).toBe('high');
    expect(second.selections.chat!.capturedAt).toBe('2026-12-02T12:00:00.000Z');
    expect(second.selections.chat!.revision).toMatch(/^[a-f0-9]{64}$/);
  });

  it('refreshes the whole provider and model when effort changes, retaining in-flight copies', () => {
    const initial = seed(), config = fixture(), before = copy(initial);
    const running = getExecutionSelection(initial.selections.chat!, config);
    Object.assign(config.providers.custom, { baseURL: 'https://changed.test/v2', timeout: 9000, api: 'openai-responses' });
    Object.assign(config.providers.custom.models[0], { id: 'new-model', maxTokens: 8000, extra: { temperature: 0.9 } });
    const changed = store({ clock: () => new Date('2026-12-03T12:00:00.000Z') })
      .changeEffort('stable-session', 'chat', 'max', config, initial.revision);
    expect(changed.selections.chat).toMatchObject({ effort: 'max', capturedAt: '2026-12-03T12:00:00.000Z',
      provider: { baseURL: 'https://changed.test/v2', timeout: 9000, api: 'openai-responses' },
      model: { id: 'new-model', maxTokens: 8000, extra: { temperature: 0.9 } } });
    expect(changed.selections.chat!.revision).not.toBe(initial.selections.chat!.revision);
    expect(initial).toEqual(before); expect(running.model.id).toBe('upstream-original');
    expect(running.provider.baseURL).toBe('https://original.test/v1'); expect(running.effort).toBe('high');
  });

  it('keeps a removed effort in old mirrors but refuses an unavailable recapture atomically', () => {
    const initial = store().select('stable-session', 'chat', target(MODEL, 'max'), fixture(), null);
    const config = fixture(); config.providers.custom.models[0].reasoningEfforts = { high: 'changed-wire' };
    const oldFile = fs.readFileSync(diskFile(), 'utf8');
    expect(getExecutionSelection(initial.selections.chat!, config).effort).toBe('max');
    expectCode(() => store().update('stable-session', 'chat', config, initial.revision), 'effort-unavailable');
    expectCode(() => store().changeEffort('stable-session', 'chat', 'max', config, initial.revision), 'effort-unavailable');
    expect(fs.readFileSync(diskFile(), 'utf8')).toBe(oldFile);
    expect(store().load('stable-session')).toEqual(initial);
  });

  it('permits old mirrors after model deletion but requires reselect when refreshing or first capturing', () => {
    const initial = seed(), config = fixture(); config.providers.custom.models.shift();
    expect(getExecutionSelection(initial.selections.chat!, config).model.id).toBe('upstream-original');
    expectCode(() => store().update('stable-session', 'chat', config, initial.revision), 'missing-model');
    expectCode(() => store().select('new', 'chat', target(), config, null), 'missing-model');
    expect(store().load('stable-session')).toEqual(initial); expect(store().load('new')).toBeNull();
  });

  it('blocks disabled models during new requests and resumes the original mirror after re-enable', () => {
    const initial = seed(), config = fixture(); config.providers.custom.models[0].enabled = false;
    expectCode(() => getExecutionSelection(initial.selections.chat!, config), 'model-disabled');
    expectCode(() => store().update('stable-session', 'chat', config, initial.revision), 'model-disabled');
    config.providers.custom.models[0].enabled = true; config.providers.custom.models[0].id = 'edited';
    expect(getExecutionSelection(initial.selections.chat!, config).model.id).toBe('upstream-original');
    expect(store().load('stable-session')).toEqual(initial);
  });

  it('blocks deleted or disabled providers even when a valid mirror is available', () => {
    const initial = seed(), disabled = fixture(); disabled.providers.custom.enabled = false;
    expectCode(() => getExecutionSelection(initial.selections.chat!, disabled), 'provider-disabled');
    const deleted = fixture(); delete deleted.providers.custom;
    expectCode(() => getExecutionSelection(initial.selections.chat!, deleted), 'missing-provider');
    expect(store().load('stable-session')).toEqual(initial);
  });

  it('exposes the latest credential references each time without resolving or retaining API keys', () => {
    const initial = seed(), config = fixture(), savedKeys = new Map([[PROVIDER, 'first-live-key']]);
    const execute = () => {
      const selection = getExecutionSelection(initial.selections.chat!, config);
      return { selection, key: savedKeys.get(selection.currentProvider.recordId) };
    };
    expect(execute().key).toBe('first-live-key');
    savedKeys.set(PROVIDER, 'rotated-live-key'); config.providers.custom.apiKeyEnv = 'LATEST_KEY';
    const next = execute(); expect(next.key).toBe('rotated-live-key');
    expect(next.selection.currentProvider.apiKeyEnv).toBe('LATEST_KEY');
    expect(next.selection.provider.apiKeyEnv).toBe('ORIGINAL_KEY');
    const plaintext = codec.decryptString(JSON.parse(fs.readFileSync(diskFile(), 'utf8')).payload);
    expect(plaintext).not.toMatch(/first-live-key|rotated-live-key|LATEST_KEY/);
    expect(next.selection.currentProvider).not.toHaveProperty('models');
  });

  it('rejects secret material at provider/model/extension/header paths before writing', () => {
    const initial = seed(), before = fs.readFileSync(diskFile(), 'utf8');
    for (const inject of [
      (config: ProviderConfig) => { config.providers.custom.apiKey = 'sensitive-api-key'; },
      (config: ProviderConfig) => { config.providers.custom.headers = { Authorization: 'Bearer sensitive-api-key' }; },
      (config: ProviderConfig) => { config.providers.custom.models[0].extra = { nested: { access_token: 'sensitive-api-key' } }; },
      (config: ProviderConfig) => { config.providers.custom.baseURL = 'https://example.test/?key=sensitive-api-key'; },
    ]) {
      const config = fixture(); inject(config);
      expectCode(() => store().select('stable-session', 'chat', target(), config, initial.revision), 'invalid-config');
      expect(fs.readFileSync(diskFile(), 'utf8')).toBe(before);
    }
    const bad = copy(initial); bad.selections.chat!.provider.apiKey = 'sensitive-api-key';
    expectCode(() => store().save(bad, initial.revision), 'invalid-config');
    expect(fs.readFileSync(diskFile(), 'utf8')).toBe(before);
  });

  it('encrypts all JSON including unknown extension data and omits unselected models', () => {
    const config = fixture(); config.providers.custom.extra = { vendorOpaque: 'opaque-extension-value' };
    config.providers.custom.models[1].privateMarker = 'unselected-model-value';
    const state = seed('stable-session', config), raw = fs.readFileSync(diskFile(), 'utf8');
    expect(raw).not.toMatch(/stable-session|opaque-extension-value|upstream-original|Original provider/);
    const plaintext = codec.decryptString(JSON.parse(raw).payload);
    expect(plaintext).toContain('opaque-extension-value'); expect(plaintext).not.toContain('unselected-model-value');
    expect(state.selections.chat!.provider).not.toHaveProperty('models');
    expect(store().load('stable-session')).toEqual(state);
  });

  it('preserves the other two roles across explicit update and native selection clearing', () => {
    const repository = store(), config = fixture();
    let state = repository.select('session', 'chat', target(MODEL, 'max'), config, null);
    state = repository.select('session', 'orchestrator', target(), config, state.revision);
    state = repository.select('session', 'executor', target(SECOND), config, state.revision);
    const before = copy(state);
    config.providers.custom.models[0].id = 'refreshed';
    state = repository.changeEffort('session', 'orchestrator', 'max', config, state.revision);
    expect(state.selections.chat).toEqual(before.selections.chat);
    expect(state.selections.executor).toEqual(before.selections.executor);
    expect(state.selections.orchestrator!.model.id).toBe('refreshed');
    const cleared = repository.clearSelection('session', 'orchestrator', state.revision)!;
    expect(cleared.selections.orchestrator).toBeUndefined();
    expect(cleared.selections.chat).toEqual(before.selections.chat);
    expect(cleared.selections.executor).toEqual(before.selections.executor);
    expect(repository.clearSelection('native-only', 'chat', null)).toBeNull();
    expect(fs.existsSync(diskFile('native-only'))).toBe(false);
  });

  it('rejects stale saves from another instance instead of losing independent role updates', () => {
    const initial = seed(), first = store(), second = store(), stale = second.load('stable-session')!;
    const updated = first.select('stable-session', 'orchestrator', target(), fixture(), initial.revision);
    stale.selections.executor = captureModelSelection(fixture(), target(SECOND), { clock });
    expect(() => second.save(stale, stale.revision)).toThrow(SessionSnapshotRevisionConflict);
    expect(second.load('stable-session')).toEqual(updated);
    const retried = second.select('stable-session', 'executor', target(SECOND), fixture(), updated.revision);
    expect(Object.keys(retried.selections).sort()).toEqual(['chat', 'executor', 'orchestrator']);
    expect(() => first.select('stable-session', 'chat', target(), fixture(), null)).toThrow(SessionSnapshotRevisionConflict);
  });

  it('returns independent copies so clients and running requests cannot alter stored or future selections', () => {
    const initial = seed(), original = copy(initial), latest = fixture();
    initial.selections.chat!.model.id = 'client-mutated';
    const restored = store().load('stable-session')!;
    const execution = getExecutionSelection(restored.selections.chat!, latest);
    execution.model.id = 'execution-mutated'; execution.provider.baseURL = 'https://mutated.test';
    execution.currentProvider.apiKeyEnv = 'MUTATED_KEY'; execution.snapshot.model.id = 'snapshot-mutated';
    expect(restored).toEqual(original); expect(store().load('stable-session')).toEqual(original);
    expect(latest).toEqual(fixture());
  });

  it('uses only SHA256 session filenames even for traversal-like stable IDs and injected revision strings', () => {
    const id = '../../outside/会话:C:\\temp\\evil', repository = store({ createId: () => '../../revision-file' });
    const state = repository.select(id, 'chat', target(), fixture(), null);
    expect(state.sessionId).toBe(id); expect(repository.load(id)).toEqual(state);
    expect(fs.readdirSync(directory)).toEqual([path.basename(diskFile(id))]);
    expect(path.basename(diskFile(id))).toMatch(/^[a-f0-9]{64}\.json$/);
  });

  it('rejects malformed, wrong-session, secret-bearing, wrong-version, and undecryptable files without resetting them', () => {
    const original = seed();
    const invalids: unknown[] = [
      { ...copy(original), schemaVersion: 2 },
      { ...copy(original), sessionId: 'different-session' },
      { ...copy(original), apiKey: 'do-not-expose-secret' },
      { ...copy(original), selections: { internal: original.selections.chat } },
      { ...copy(original), selections: { chat: { ...original.selections.chat, providerRecordId: SECOND } } },
    ];
    const secret = copy(original); secret.selections.chat!.model.headers = { 'x-api-key': 'do-not-expose-secret' }; invalids.push(secret);
    for (const invalid of invalids) {
      corruptWith(invalid); const before = fs.readFileSync(diskFile(), 'utf8');
      expectCode(() => store().load('stable-session'), 'corrupt-snapshot');
      expect(() => store().select('stable-session', 'chat', target(), fixture(), original.revision)).toThrow('invalid or cannot be decrypted');
      expect(fs.readFileSync(diskFile(), 'utf8')).toBe(before);
    }
    for (const raw of ['{broken', JSON.stringify({ schemaVersion: 1, payload: 'not-ciphertext' })]) {
      fs.writeFileSync(diskFile(), raw, 'utf8');
      expectCode(() => store().load('stable-session'), 'corrupt-snapshot');
      expect(fs.readFileSync(diskFile(), 'utf8')).toBe(raw);
    }
  });

  it('does not replace existing files on encryption failure or leave a lock behind', () => {
    const initial = seed(), before = fs.readFileSync(diskFile(), 'utf8');
    const broken = store({ codec: { ...codec, encryptString() { throw new Error('encryption unavailable'); } } });
    expect(() => broken.update('stable-session', 'chat', fixture(), initial.revision)).toThrow();
    expect(fs.readFileSync(diskFile(), 'utf8')).toBe(before);
    expect(fs.readdirSync(directory)).toEqual([path.basename(diskFile())]);
    expect(store().load('stable-session')).toEqual(initial);
  });

  it('does not replace existing files after atomic rename failure and cleans its temporary file', () => {
    const initial = seed(), before = fs.readFileSync(diskFile(), 'utf8');
    vi.mocked(fs.renameSync).mockImplementationOnce(() => { throw new Error('rename failed'); });
    expect(() => store().update('stable-session', 'chat', fixture(), initial.revision)).toThrow('rename failed');
    expect(fs.readFileSync(diskFile(), 'utf8')).toBe(before);
    expect(fs.readdirSync(directory)).toEqual([path.basename(diskFile())]);
  });

  it('refuses another writer lock without guessing whether it is stale', () => {
    const initial = seed(), lock = `${diskFile()}.lock`;
    fs.writeFileSync(lock, 'another-writer', 'utf8');
    expectCode(() => store().update('stable-session', 'chat', fixture(), initial.revision), 'write-locked');
    expect(fs.readFileSync(lock, 'utf8')).toBe('another-writer');
    expect(store().load('stable-session')).toEqual(initial);
  });

  it('has no implicit native, redirect, or alternate-model persistence path', () => {
    expectCode(() => captureModelSelection(fixture(), 'origin' as never), 'invalid-target');
    expectCode(() => store().select('session', 'internal' as never, target(), fixture(), null), 'invalid-role');
    const config = fixture(); config.providers.custom.fallback = [target(SECOND)];
    expectCode(() => store().select('session', 'chat', target(), config, null), 'invalid-config');
    expect(fs.readdirSync(directory)).toEqual([]);
  });

  it('requires explicit effort when supported efforts exist without a valid model default', () => {
    const config = fixture(); delete config.providers.custom.models[0].defaultReasoningEffort;
    expectCode(() => captureModelSelection(config, target()), 'effort-required');
    expect(captureModelSelection(config, target(MODEL, 'max')).effort).toBe('max');
    config.providers.custom.models[0].defaultReasoningEffort = 'low';
    expectCode(() => captureModelSelection(config, target()), 'effort-unavailable');
  });

  it('validates IDs, missing selections, unsafe file types, and fresh CAS tokens', () => {
    expectCode(() => store().load(''), 'invalid-session');
    expectCode(() => store().load('line\nbreak'), 'invalid-session');
    expect(() => store().update('missing', 'chat', fixture(), 'revision')).toThrow(SessionSnapshotRevisionConflict);
    const initial = seed();
    expectCode(() => store().changeEffort('stable-session', 'executor', 'max', fixture(), initial.revision), 'missing-selection');
    expectCode(() => store({ createId: () => initial.revision }).update('stable-session', 'chat', fixture(), initial.revision), 'invalid-state');
    const fake = 'directory-in-place-of-file'; fs.mkdirSync(diskFile(fake));
    expectCode(() => store().load(fake), 'corrupt-snapshot');
  });
});
