import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { randomUUID } from 'node:crypto';
import { ProviderConfigStore, ProviderEditConflict, ProviderRevisionConflict } from '../providerConfigStore';
import { parseProviderConfig, serializeProviderConfig, type ModelTarget, type ProviderConfig } from '../providerConfig';

const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value));
function fixture(): ProviderConfig {
  return { schemaVersion: 1, providers: { custom: { recordId: randomUUID(), displayName: 'Custom API',
    api: 'openai-completions', baseURL: 'https://example.test/v1', models: [
      { recordId: randomUUID(), id: 'flash', name: 'Daily', reasoningEfforts: { high: 'high', max: 'max' }, defaultReasoningEffort: 'high' },
      { recordId: randomUUID(), id: 'summary', name: 'Summary' },
    ] } }, routing: { defaultTarget: 'origin', rules: [] } };
}
function target(config: ProviderConfig, index = 0): ModelTarget {
  const provider = config.providers.custom;
  return { kind: 'model', providerRecordId: provider.recordId, modelRecordId: provider.models[index].recordId,
    ...(index === 0 ? { effort: 'max' as const } : {}) };
}

let directory: string, filename: string;
const stores: ProviderConfigStore[] = [];
const store = () => { const value = new ProviderConfigStore(filename); stores.push(value); return value; };
beforeEach(() => { directory = fs.mkdtempSync(path.join(os.tmpdir(), 'provider-store-')); filename = path.join(directory, 'providers.yaml'); });
afterEach(() => { stores.splice(0).forEach((value) => value.close()); vi.restoreAllMocks(); fs.rmSync(directory, { recursive: true, force: true }); });

describe('atomic YAML configuration repository', () => {
  it('has no constructor side effects and requires explicit confirmed initialization', () => {
    const repository = store();
    expect(fs.existsSync(filename)).toBe(false);
    expect(() => repository.snapshot()).toThrow('No valid');
    const config = fixture(); expect(repository.initialize(config).config).toEqual(config);
    expect(() => repository.initialize(config)).toThrow('already exists');
    expect(fs.readdirSync(directory)).toEqual(['providers.yaml']);
  });

  it('makes UUIDs in hand-written YAML stable and retains comments', () => {
    fs.writeFileSync(filename, '# Hand maintained\nschemaVersion: 1\nproviders:\n  custom:\n    api: openai-completions\n    baseURL: https://example.test/v1 # endpoint\n    models:\n      - id: same\n      - id: same\n', 'utf8');
    const repository = store(); const first = repository.reload(), second = repository.reload();
    expect(first.config.providers.custom.models).toHaveLength(2);
    expect(new Set(first.config.providers.custom.models.map((item) => item.recordId)).size).toBe(2);
    expect(second.revision).toBe(first.revision);
    expect(second.config).toEqual(first.config);
    const raw = fs.readFileSync(filename, 'utf8');
    expect(raw).toContain('# Hand maintained'); expect(raw).toContain('# endpoint');
    expect(parseProviderConfig(raw).needsWriteback).toBe(false);
  });

  it('keeps last valid config when an external update is malformed and recovers after correction', () => {
    const repository = store(), initial = repository.initialize(fixture());
    fs.writeFileSync(filename, 'providers: [broken', 'utf8');
    const stale = repository.reload();
    expect(stale.status).toBe('stale'); expect(stale.error).toBeTruthy();
    expect(stale.config).toEqual(initial.config); expect(stale.revision).toBe(initial.revision);
    fs.writeFileSync(filename, serializeProviderConfig(initial.config), 'utf8');
    expect(repository.reload().status).toBe('current');
  });

  it('cannot invent a last valid config on the first invalid load', () => {
    fs.writeFileSync(filename, 'not: [valid', 'utf8'); expect(() => store().reload()).toThrow('YAML');
  });

  it('does not disclose invalid YAML source excerpts', () => {
    const repository = store(); repository.initialize(fixture());
    fs.writeFileSync(filename, 'secret: [private-secret-value\n  broken:', 'utf8');
    expect(repository.reload().error).not.toContain('private-secret-value');
  });

  it('rejects stale replacements instead of losing another client edit', () => {
    const first = store(), second = store(); const initial = first.initialize(fixture()); second.reload();
    const draft = copy(initial.config); draft.providers.custom.displayName = 'New local';
    first.replace(draft, initial.revision);
    expect(() => second.replace(initial.config, initial.revision)).toThrow(ProviderRevisionConflict);
    expect(second.reload().config.providers.custom.displayName).toBe('New local');
  });

  it('merges provider-card edits from two clients while preserving automatically discovered rules', () => {
    const repository = store(); const original = repository.initialize(fixture());
    const base = { providerId: 'custom', provider: copy(original.config.providers.custom) };
    const local = copy(base); local.provider.displayName = 'Local name';
    const remote = copy(base); remote.provider.baseURL = 'https://remote.test/v1';
    repository.saveProvider(base, local); repository.registerInternalModel('gemini-new-internal');
    const final = repository.saveProvider(base, remote);
    expect(final.config.providers.custom).toMatchObject({ displayName: 'Local name', baseURL: remote.provider.baseURL });
    expect(final.config.routing.rules).toEqual([{ sourceModel: 'gemini-new-internal', target: 'default' }]);
  });

  it('reports conflicts without changing the saved file or losing the caller draft', () => {
    const repository = store(), initial = repository.initialize(fixture());
    const base = { providerId: 'custom', provider: initial.config.providers.custom }, local = copy(base), remote = copy(base);
    local.provider.baseURL = 'https://local.test/v1'; remote.provider.baseURL = 'https://remote.test/v1';
    repository.saveProvider(base, local); const before = fs.readFileSync(filename, 'utf8');
    expect(() => repository.saveProvider(base, remote)).toThrow(ProviderEditConflict);
    expect(fs.readFileSync(filename, 'utf8')).toBe(before); expect(remote.provider.baseURL).toBe('https://remote.test/v1');
  });

  it('renames a provider by UUID while retaining targets and models', () => {
    const repository = store(), config = fixture(); config.routing.defaultTarget = target(config);
    const initial = repository.initialize(config), base = { providerId: 'custom', provider: initial.config.providers.custom };
    const draft = copy(base); draft.providerId = 'renamed';
    const next = repository.saveProvider(base, draft);
    expect(next.config.providers.custom).toBeUndefined();
    expect(next.config.providers.renamed.recordId).toBe(base.provider.recordId);
    expect(next.config.routing.defaultTarget).toEqual(config.routing.defaultTarget);
  });

  it('resets deleted concrete model rules to default but retains an invalid global default', () => {
    const repository = store(), config = fixture(); config.routing.defaultTarget = target(config);
    config.routing.rules = [{ sourceModel: 'internal-a', target: target(config) }, { sourceModel: 'internal-b', target: target(config, 1) }];
    const initial = repository.initialize(config), draft = copy(initial.config); draft.providers.custom.models.shift();
    const final = repository.replace(draft, initial.revision);
    expect(final.config.routing.defaultTarget).toEqual(config.routing.defaultTarget);
    expect(final.config.routing.rules[0].target).toBe('default');
    expect(final.config.routing.rules[1].target).toEqual(target(config, 1));
    expect(final.diagnostics.some((item) => item.code === 'missing-model')).toBe(true);
  });

  it('reconciles deleted model references after a manual YAML edit without discarding comments', () => {
    const repository = store(), config = fixture(); config.routing.defaultTarget = target(config);
    config.routing.rules = [{ sourceModel: 'internal', target: target(config) }];
    repository.initialize(config); const external = copy(config); external.providers.custom.models.shift();
    fs.writeFileSync(filename, '# manual change\n' + serializeProviderConfig(external), 'utf8');
    const result = repository.reload();
    expect(result.status).toBe('current'); expect(result.config.routing.rules[0].target).toBe('default');
    expect(result.config.routing.defaultTarget).toEqual(config.routing.defaultTarget);
    expect(fs.readFileSync(filename, 'utf8')).toContain('# manual change');
    expect(repository.reload().revision).toBe(result.revision);
  });

  it('treats disabling as distinct from deletion and retains the concrete rule', () => {
    const repository = store(), config = fixture(); config.routing.rules = [{ sourceModel: 'internal', target: target(config) }];
    const initial = repository.initialize(config), draft = copy(initial.config); draft.providers.custom.models[0].enabled = false;
    const final = repository.replace(draft, initial.revision);
    expect(final.config.routing.rules[0].target).toEqual(config.routing.rules[0].target);
    expect(final.diagnostics.some((item) => item.code === 'model-disabled')).toBe(true);
  });

  it('loads removal of a referenced effort as a valid but unavailable target', () => {
    const repository = store(), config = fixture(); config.routing.defaultTarget = target(config);
    const initial = repository.initialize(config), draft = copy(initial.config);
    draft.providers.custom.models[0].reasoningEfforts = { high: 'high' };
    const final = repository.replace(draft, initial.revision);
    expect(final.status).toBe('current'); expect(final.config.routing.defaultTarget).toEqual(config.routing.defaultTarget);
    expect(final.diagnostics.some((item) => item.code === 'effort-unavailable')).toBe(true);
  });

  it('registers an internal ID once with dynamic default, then recreates it after deletion', () => {
    const repository = store(); repository.initialize(fixture());
    const first = repository.registerInternalModel('models/gemini-internal'), second = repository.registerInternalModel('gemini-internal');
    expect(first.config.routing.rules).toEqual([{ sourceModel: 'gemini-internal', target: 'default' }]);
    expect(second.revision).toBe(first.revision);
    const removed = repository.deleteRule('gemini-internal', second.revision); expect(removed.config.routing.rules).toEqual([]);
    expect(repository.registerInternalModel('gemini-internal').config.routing.rules).toEqual(first.config.routing.rules);
  });

  it('keeps explicit origin rules and the default reference when the global target changes', () => {
    const repository = store(); repository.initialize(fixture());
    let state = repository.registerInternalModel('internal-a');
    state = repository.setRule('internal-b', 'origin', state.revision);
    state = repository.setDefaultTarget(target(state.config), state.revision);
    expect(state.config.routing.rules).toEqual([{ sourceModel: 'internal-a', target: 'default' }, { sourceModel: 'internal-b', target: 'origin' }]);
    expect(state.config.routing.defaultTarget).toMatchObject({ kind: 'model', effort: 'max' });
  });

  it('rejects writes while a competing lock exists, with no stale-lock guessing', () => {
    const repository = store(), initial = repository.initialize(fixture());
    fs.writeFileSync(`${filename}.lock`, 'another-writer', 'utf8');
    expect(() => repository.replace(initial.config, initial.revision)).toThrow('another writer');
    expect(fs.readFileSync(`${filename}.lock`, 'utf8')).toBe('another-writer');
  });

  it('does not overwrite externally invalid YAML with an automatic mapping', () => {
    const repository = store(); repository.initialize(fixture());
    fs.writeFileSync(filename, 'invalid: [', 'utf8');
    expect(() => repository.registerInternalModel('new-internal')).toThrow();
    expect(fs.readFileSync(filename, 'utf8')).toBe('invalid: [');
    expect(fs.readdirSync(directory)).toEqual(['providers.yaml']);
  });

  it('returns copies and isolates subscribers from persistence and each other', () => {
    const repository = store(); repository.initialize(fixture());
    const callback = vi.fn(); repository.subscribe(() => { throw new Error('client failed'); });
    repository.subscribe((state) => { state.config.providers.custom.displayName = 'mutated client copy'; });
    const unsubscribe = repository.subscribe(callback);
    const state = repository.registerInternalModel('internal');
    expect(callback).toHaveBeenCalledTimes(1);
    state.config.providers.custom.displayName = 'external mutation';
    expect(repository.snapshot().config.providers.custom.displayName).toBe('Custom API');
    unsubscribe(); repository.registerInternalModel('another'); expect(callback).toHaveBeenCalledTimes(1);
  });

  it('observes an editor atomic rename and notifies after loading its valid change', async () => {
    const repository = store(), initial = repository.initialize(fixture());
    const callback = vi.fn(); repository.subscribe(callback); repository.watch(5);
    const draft = copy(initial.config); draft.providers.custom.displayName = 'From editor';
    const temporary = path.join(directory, 'editor.tmp'); fs.writeFileSync(temporary, serializeProviderConfig(draft), 'utf8');
    fs.renameSync(temporary, filename);
    await vi.waitFor(() => expect(repository.snapshot().config.providers.custom.displayName).toBe('From editor'), { timeout: 2000 });
    expect(callback).toHaveBeenCalled();
  });
});
