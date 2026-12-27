import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { ProviderRuntime, ProviderRoutingError, isKnownInternalRequestType } from '../providerRuntime';
import { serializeProviderConfig, type ModelTarget, type ProviderConfig } from '../providerConfig';
import { type ProviderNativeCatalog } from '../providerNativeCatalog';
import type { SecretCodec } from '../modelStore';

vi.mock('node:fs', { spy: true });

const PROVIDER = '10000000-0000-4000-8000-000000000001';
const OTHER_PROVIDER = '10000000-0000-4000-8000-000000000002';
const MODEL = '20000000-0000-4000-8000-000000000001';
const SECOND = '20000000-0000-4000-8000-000000000002';
const OTHER_MODEL = '20000000-0000-4000-8000-000000000003';
const UNKNOWN = '20000000-0000-4000-8000-000000000099';
const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value));
const aliasFile = 'provider_legacy_aliases.json';
const registryFile = 'custom_model_identities.json';
function fixture(): ProviderConfig {
  return { schemaVersion: 1, providers: {
    custom: { recordId: PROVIDER, displayName: 'Provider', baseURL: 'https://original.invalid/v1',
      api: 'openai-completions', timeout: 1000, models: [
        { recordId: MODEL, id: 'upstream-original', name: 'Reasoner', maxTokens: 2000,
          reasoningEfforts: { off: null, high: 'wire-high', max: 'wire-max' }, defaultReasoningEffort: 'high',
          nativeRoles: ['orchestrator', 'executor'] },
        { recordId: SECOND, id: 'second-model', name: 'Plain', reasoningEfforts: false },
      ] },
    other: { recordId: OTHER_PROVIDER, baseURL: 'https://other.invalid/v1', api: 'google-generative-ai',
      models: [{ recordId: OTHER_MODEL, id: 'upstream-original' }] },
  }, routing: { defaultTarget: 'origin', rules: [] } };
}
function target(modelRecordId = MODEL, effort: ModelTarget['effort'] = 'high', providerRecordId = PROVIDER): ModelTarget {
  return { kind: 'model', providerRecordId, modelRecordId, ...(effort === undefined ? {} : { effort }) };
}
const plainTarget = (): ModelTarget => ({ kind: 'model', providerRecordId: PROVIDER, modelRecordId: SECOND });
function custom(result: ReturnType<ProviderRuntime['resolve']>) {
  expect(result.kind).toBe('custom');
  if (result.kind !== 'custom') throw new Error('Expected a custom selection.');
  return result;
}
let directory: string, codec: SecretCodec;
const runtimes: ProviderRuntime[] = [];
function runtime(config: ProviderConfig | null = fixture()): ProviderRuntime {
  const result = new ProviderRuntime(directory, codec); runtimes.push(result);
  if (config && !fs.existsSync(result.config.filename)) result.config.initialize(config);
  return result;
}
function save(config: ProviderConfig) { fs.writeFileSync(path.join(directory, 'providers.yaml'), serializeProviderConfig(config), 'utf8'); }
function aliases(value: unknown) { fs.writeFileSync(path.join(directory, aliasFile), JSON.stringify(value), 'utf8'); }
function variant(catalog: ProviderNativeCatalog, model = MODEL, effort: ModelTarget['effort'] = 'high') {
  const entry = catalog.variants.find((item) => item.modelRecordId === model && item.effort === effort);
  if (!entry) throw new Error('Fixture variant is missing.');
  return entry;
}
function error(action: () => unknown, message: RegExp) {
  let caught: unknown;
  try { action(); } catch (failure) { caught = failure; }
  expect(caught).toBeInstanceOf(ProviderRoutingError);
  expect(caught).toMatchObject({ status: 503 });
  expect(String(caught)).toMatch(message);
}
beforeEach(() => {
  directory = fs.mkdtempSync(path.join(os.tmpdir(), 'provider-runtime-'));
  codec = {
    encryptString: vi.fn((value: string) => `test:${Buffer.from(value, 'utf8').toString('base64')}`),
    decryptString: vi.fn((value: string) => {
      if (!value.startsWith('test:')) throw new Error('Invalid test envelope.');
      return Buffer.from(value.slice(5), 'base64').toString('utf8');
    }),
  };
});
afterEach(() => {
  for (const instance of runtimes.splice(0)) instance.close();
  vi.restoreAllMocks(); vi.unstubAllEnvs();
  fs.rmSync(directory, { recursive: true, force: true });
});

describe('provider host runtime catalog and credentials', () => {
  it('does no I/O in its constructor, including for an absent explicit directory', () => {
    const absent = path.join(directory, 'not-created');
    const instance = new ProviderRuntime(absent, codec); runtimes.push(instance);
    expect(fs.existsSync(absent)).toBe(false);
    expect(codec.encryptString).not.toHaveBeenCalled(); expect(codec.decryptString).not.toHaveBeenCalled();
    expect(instance.enabled()).toBe(false); expect(fs.readdirSync(directory)).toEqual([]);
  });

  it('catalog/model descriptors never read or decode the credential file', () => {
    const instance = runtime();
    instance.credentials.update(PROVIDER, { apiKey: 'private-test-key', headers: { 'X-Private': 'private-header' } });
    vi.mocked(codec.decryptString).mockClear(); vi.mocked(fs.readFileSync).mockClear();
    const catalog = instance.nativeCatalog({ models: { official: { displayName: 'Google', model: 'MODEL_GOOGLE' } } });
    const models = instance.models();
    expect(catalog.variants).toHaveLength(5); expect(models).toHaveLength(5);
    expect(models.every((model) => model.apiKey === '' && Object.keys(model.customHeaders || {}).length === 0)).toBe(true);
    expect(codec.decryptString).not.toHaveBeenCalled();
    expect(vi.mocked(fs.readFileSync).mock.calls.some(([filename]) => String(filename) === instance.credentials.filename)).toBe(false);
    expect(JSON.stringify([catalog.catalog, models])).not.toContain('private-test-key');
    expect(JSON.stringify([catalog.catalog, models])).not.toContain('private-header');
  });

  it('does not create session mirrors merely from resolving a direct selector without verified session provenance', () => {
    const instance = runtime();
    custom(instance.resolve([`custom-${MODEL}-high`]));
    expect(fs.existsSync(path.join(directory, 'session_models'))).toBe(false);
    expect(instance.resolve(['official-native'])).toEqual({ kind: 'origin', source: 'unclassified' });
  });

  it('reads current credentials on every direct request without changing a previous execution copy', () => {
    const instance = runtime(), selected = variant(instance.nativeCatalog()).catalogId;
    instance.credentials.update(PROVIDER, { apiKey: 'first-test-key', headers: { 'X-Version': 'one' } });
    const first = custom(instance.resolve([selected])).model;
    instance.credentials.update(PROVIDER, { apiKey: 'second-test-key', headers: { 'X-Version': 'two' } });
    const second = custom(instance.resolve([selected])).model;
    expect(first.apiKey).toBe('first-test-key'); expect(first.customHeaders).toEqual({ 'X-Version': 'one' });
    expect(second.apiKey).toBe('second-test-key'); expect(second.customHeaders).toEqual({ 'X-Version': 'two' });
    expect(first.reasoningEffortWire).toBe('wire-high');
  });

  it('keeps an executor selector on its own UUID across normalized ID collisions, disablement and reordering', () => {
    const config = fixture();
    const [first, second] = config.providers.custom.models;
    first.id = 'worker'; first.reasoningEfforts = false; delete first.defaultReasoningEffort;
    second.id = 'worker-high';
    const third = { recordId: OTHER_MODEL, id: 'worker-high-custom', reasoningEfforts: false as const };
    config.providers.custom.models.push(third);
    delete config.providers.other;
    const instance = runtime(config);
    const selected = instance.nativeCatalog().variants.find((item) => item.modelRecordId === SECOND)!.catalogId;
    const execute = (host: ProviderRuntime) => {
      const model = custom(host.resolve([selected])).model;
      expect(model.modelRecordId).toBe(SECOND);
      expect(model.externalModelName).toBe('worker-high');
    };
    execute(instance);
    first.enabled = false; save(config); execute(instance);
    config.providers.custom.models = [third, second, first]; save(config); execute(instance);
    config.providers.custom.models = [third, second]; save(config); execute(instance);
    const recovered = runtime(null); execute(recovered);
    second.enabled = false; save(config);
    error(() => recovered.resolve([selected]), /disabled|unavailable/i);
  });

  it('preserves all four explicit protocols and omits the off/no-reasoning wire value', () => {
    const config = fixture(); config.providers.custom.api = 'openai-responses';
    const instance = runtime(config);
    expect(custom(instance.resolve([`custom-${MODEL}-high`])).model.apiFormat).toBe('openai-responses');
    config.providers.custom.api = 'anthropic-messages'; save(config);
    expect(custom(instance.resolve([`custom-${MODEL}-high`])).model.apiFormat).toBe('anthropic');
    expect(custom(instance.resolve([`custom-${MODEL}-off`])).model.reasoningEffortWire).toBeNull();
    expect(custom(instance.resolve([`custom-${SECOND}`])).model.reasoningEffortWire).toBeNull();
    expect(custom(instance.resolve([`custom-${OTHER_MODEL}`])).model.apiFormat).toBe('google');
  });
});

describe('direct session provenance and exact model/effort reuse', () => {
  it('keeps chat/orchestrator/executor selections independent across runtime instances', () => {
    const instance = runtime();
    let state = instance.selectSession('session', 'chat', target(), null);
    state = instance.selectSession('session', 'orchestrator', target(MODEL, 'max'), state.revision);
    instance.selectSession('session', 'executor', plainTarget(), state.revision);
    const reopened = runtime(null);
    expect(custom(reopened.resolve([], { sessionId: 'session', role: 'chat' })).model.reasoningEffortWire).toBe('wire-high');
    expect(custom(reopened.resolve([], { sessionId: 'session', role: 'orchestrator' })).model.reasoningEffortWire).toBe('wire-max');
    expect(custom(reopened.resolve([], { sessionId: 'session', role: 'executor' })).model.externalModelName).toBe('second-model');
    expect(reopened.resolve([], {})).toEqual({ kind: 'origin', source: 'unclassified' });
  });

  it('reuses a session selection only for its exact provider/model/effort and always reads current settings', () => {
    const instance = runtime(); instance.selectSession('session', 'chat', target(), null);
    const config = fixture(); config.providers.custom.baseURL = 'https://latest.invalid/v2';
    config.providers.custom.models[0].id = 'upstream-latest'; config.providers.custom.models[0].maxTokens = 8000; save(config);
    const same = custom(instance.resolve([`custom-${MODEL}-high`], { sessionId: 'session' }));
    expect(same.source).toBe('session'); expect(same.model.externalModelName).toBe('upstream-latest');
    expect(same.model.apiUrl).toBe('https://latest.invalid/v2'); expect(same.model.maxOutputTokens).toBe(8000);
    const changed = custom(instance.resolve([`custom-${MODEL}-max`], { sessionId: 'session' }));
    expect(changed.source).toBe('selector'); expect(changed.model.reasoningEffortWire).toBe('wire-max');
    expect(changed.model.externalModelName).toBe('upstream-latest'); expect(changed.model.apiUrl).toBe('https://latest.invalid/v2');
    expect(changed.model.maxOutputTokens).toBe(8000);
  });

  it('does not reuse a mirror when the model record has moved into a different provider', () => {
    const instance = runtime(); instance.selectSession('session', 'chat', target(), null);
    const config = fixture(), moved = config.providers.custom.models.shift()!;
    config.providers.other.models.push(moved); save(config);
    const selected = custom(instance.resolve([`custom-${MODEL}-high`], { sessionId: 'session' }));
    expect(selected.source).toBe('selector'); expect(selected.model.providerRecordId).toBe(OTHER_PROVIDER);
    expect(selected.model.apiUrl).toBe('https://other.invalid/v1');
  });

  it('an explicit native selection wins over both direct aliases and an existing session mirror without decoding it', () => {
    const instance = runtime(); instance.selectSession('session', 'chat', target(), null);
    vi.mocked(codec.decryptString).mockClear();
    expect(instance.resolve([`custom-${MODEL}-high`], { sessionId: 'session', explicitlySelectedNative: true }))
      .toEqual({ kind: 'origin', source: 'explicit-native' });
    expect(instance.resolve(['gemini-official'], { sessionId: 'session', explicitlySelectedNative: true }))
      .toEqual({ kind: 'origin', source: 'explicit-native' });
    expect(codec.decryptString).not.toHaveBeenCalled();
  });

  it('lets the verified selection owner clear exactly one role using a session CAS revision', () => {
    const instance = runtime(); let state = instance.selectSession('session', 'chat', target(), null);
    state = instance.selectSession('session', 'executor', plainTarget(), state.revision);
    const original = copy(state);
    expect(() => instance.clearSessionSelection('session', 'chat', 'stale-revision')).toThrow(/changed/);
    expect(instance.sessions.load('session')).toEqual(original);
    instance.clearSessionSelection('session', 'chat', state.revision);
    expect(instance.resolve([], { sessionId: 'session', role: 'chat' })).toEqual({ kind: 'origin', source: 'unclassified' });
    expect(custom(instance.resolve([], { sessionId: 'session', role: 'executor' })).model.modelRecordId).toBe(SECOND);
  });

  it('selection/effort changes replace the entire mirror using the latest settings', () => {
    const instance = runtime(), original = instance.selectSession('session', 'chat', target(), null);
    const inFlight = custom(instance.resolve([], { sessionId: 'session' })).model;
    const config = fixture(); Object.assign(config.providers.custom, { api: 'openai-responses', baseURL: 'https://changed.invalid/v2', timeout: 9000 });
    Object.assign(config.providers.custom.models[0], { id: 'latest', maxTokens: 9000 }); save(config);
    instance.selectSession('session', 'chat', target(MODEL, 'max'), original.revision);
    const latest = custom(instance.resolve([], { sessionId: 'session' })).model;
    expect(latest).toMatchObject({ apiFormat: 'openai-responses', apiUrl: 'https://changed.invalid/v2', externalModelName: 'latest',
      timeout: 9000, maxOutputTokens: 9000, reasoningEffortWire: 'wire-max' });
    expect(inFlight).toMatchObject({ apiFormat: 'openai', externalModelName: 'upstream-original', reasoningEffortWire: 'wire-high' });
  });

  it('reports a deleted model and a removed effort instead of reusing a stored choice', () => {
    const instance = runtime(), old = variant(instance.nativeCatalog());
    instance.selectSession('session', 'chat', target(), null);
    const config = fixture(); config.providers.custom.models.shift(); save(config);
    for (const selector of [old.catalogId, old.identityName, old.placeholderId, old.placeholderValue]) {
      error(() => instance.resolve([selector], { sessionId: 'session' }), /model|reselect/i);
      error(() => instance.resolve([selector]), /model|reselect/i);
    }
    error(() => instance.resolve([`custom-${MODEL}-max`], { sessionId: 'session' }), /model|reselect/i);
    const restored = fixture(); delete (restored.providers.custom.models[0].reasoningEfforts as Record<string, unknown>).high; save(restored);
    error(() => instance.resolve([old.catalogId], { sessionId: 'session' }), /effort/i);
    error(() => instance.resolve([old.catalogId]), /effort/i);
  });

  it.each(['provider', 'model'] as const)('blocks a disabled %s even when an exact session mirror exists', (kind) => {
    const instance = runtime(), old = variant(instance.nativeCatalog()); instance.selectSession('session', 'chat', target(), null);
    const config = fixture(); if (kind === 'provider') config.providers.custom.enabled = false;
    else config.providers.custom.models[0].enabled = false;
    save(config);
    for (const selector of [old.catalogId, old.identityName, old.placeholderId, old.placeholderValue]) {
      error(() => instance.resolve([selector]), /disabled/i);
      error(() => instance.resolve([selector], { sessionId: 'session' }), /disabled/i);
    }
  });

  it('blocks deleted providers and resolves current auth references for every older mirror', () => {
    const instance = runtime(); instance.selectSession('session', 'chat', target(), null);
    instance.credentials.update(PROVIDER, { apiKey: 'first-mirror-key' });
    expect(custom(instance.resolve([], { sessionId: 'session' })).model.apiKey).toBe('first-mirror-key');
    instance.credentials.update(PROVIDER, { apiKey: 'latest-mirror-key' });
    expect(custom(instance.resolve([], { sessionId: 'session' })).model.apiKey).toBe('latest-mirror-key');
    const config = fixture(); delete config.providers.custom; save(config);
    error(() => instance.resolve([], { sessionId: 'session' }), /provider.*deleted|provider.*unavailable/i);
  });
});

describe('internal request mapping and last-valid YAML', () => {
  it('automatically registers only confirmed auxiliary purposes as dynamic default rules', () => {
    const config = fixture(); config.routing.defaultTarget = target(); const instance = runtime(config);
    expect(isKnownInternalRequestType('checkpoint')).toBe(false);
    expect(isKnownInternalRequestType('context_check')).toBe(true);
    for (const requestType of ['chat', 'agent', 'plan', 'checkpoint', 'unknown']) {
      expect(instance.resolve(['gemini-unknown'], { requestType })).toEqual({ kind: 'origin', source: 'unclassified' });
    }
    expect(instance.config.reload().config.routing.rules).toEqual([]);
    const first = custom(instance.resolve(['models/gemini-aux'], { requestType: 'context_check' }));
    expect(first.source).toBe('internal-rule'); expect(first.model.externalModelName).toBe('upstream-original');
    expect(instance.config.reload().config.routing.rules).toEqual([{ sourceModel: 'gemini-aux', target: 'default' }]);
    const state = instance.config.snapshot(); instance.config.setDefaultTarget(plainTarget(), state.revision);
    expect(custom(instance.resolve(['gemini-aux'], { requestType: 'context_check' })).model.externalModelName).toBe('second-model');
    expect(instance.config.reload().config.routing.rules).toHaveLength(1);
  });

  it('keeps checkpoint on the conversation model instead of hijacking it through routing defaults', () => {
    const config = fixture(); config.routing.defaultTarget = plainTarget(); const instance = runtime(config);
    instance.selectSession('custom-chat', 'chat', target(), null);
    expect(instance.resolve(['gemini-4-neon-xhigh'], { requestType: 'checkpoint' }))
      .toEqual({ kind: 'origin', source: 'unclassified' });
    expect(instance.resolve(['gemini-4-neon-xhigh'], { requestType: 'checkpoint', explicitlySelectedNative: true }))
      .toEqual({ kind: 'origin', source: 'explicit-native' });
    const sessionCheckpoint = custom(instance.resolve(['gemini-4-neon-xhigh'], { requestType: 'checkpoint', sessionId: 'custom-chat' }));
    expect(sessionCheckpoint.source).toBe('session');
    expect(sessionCheckpoint.model.modelRecordId).toBe(MODEL);
    expect(instance.config.reload().config.routing.rules).toEqual([]);
  });

  it('accepts additional host-verified internal provenance without treating session mirrors as internal targets', () => {
    const config = fixture(); config.routing.defaultTarget = plainTarget(); const instance = runtime(config);
    instance.selectSession('session', 'chat', target(), null);
    const result = custom(instance.resolve(['official-agent-model'], { sessionId: 'session', requestType: 'agent', isInternal: true }));
    expect(result.source).toBe('internal-rule'); expect(result.model.modelRecordId).toBe(SECOND);
    expect(instance.config.reload().config.routing.rules).toEqual([{ sourceModel: 'official-agent-model', target: 'default' }]);
    const auxiliary = custom(instance.resolve(['gemini-explicit'], { requestType: 'context_check', explicitlySelectedNative: true, isInternal: true }));
    expect(auxiliary.source).toBe('internal-rule'); expect(auxiliary.model.modelRecordId).toBe(SECOND);
  });

  it('resolves auxiliary calls through latest mappings even when the source is a published custom selector', () => {
    const config = fixture(); config.routing.defaultTarget = plainTarget(); const instance = runtime(config);
    const source = variant(instance.nativeCatalog()).catalogId;
    instance.selectSession('active-chat', 'chat', target(), null);
    const first = custom(instance.resolve([source], { requestType: 'context_check', sessionId: 'active-chat' }));
    expect(first.source).toBe('internal-rule'); expect(first.model.modelRecordId).toBe(SECOND);
    const current = instance.config.reload();
    expect(current.config.routing.rules).toContainEqual({ sourceModel: source, target: 'default' });
    instance.config.setDefaultTarget('origin', current.revision);
    expect(instance.resolve([source], { requestType: 'context_check', explicitlySelectedNative: true }))
      .toEqual({ kind: 'origin', source: 'internal-rule' });
    expect(instance.sessions.load('active-chat')!.selections.chat!.modelRecordId).toBe(MODEL);
  });

  it('uses explicit origin overrides and errors on dangling/disabled/missing-effort defaults without fallback', () => {
    const config = fixture(); config.routing.defaultTarget = target(UNKNOWN); config.routing.rules.push({ sourceModel: 'native-origin', target: 'origin' });
    const instance = runtime(config);
    expect(instance.resolve(['native-origin'], { requestType: 'context_check' })).toEqual({ kind: 'origin', source: 'internal-rule' });
    error(() => instance.resolve(['native-missing'], { requestType: 'context_check' }), /model/i);
    config.routing.defaultTarget = { kind: 'model', providerRecordId: PROVIDER, modelRecordId: MODEL }; save(config);
    error(() => instance.resolve(['native-missing'], { requestType: 'context_check' }), /effort/i);
    config.routing.defaultTarget = target(); config.providers.custom.enabled = false; save(config);
    error(() => instance.resolve(['native-missing'], { requestType: 'context_check' }), /disabled/i);
  });

  it('continues last-valid direct and internal routing when later YAML is invalid without overwriting it', () => {
    const config = fixture(); config.routing.defaultTarget = target(); const instance = runtime(config);
    custom(instance.resolve(['native-existing'], { requestType: 'context_check' }));
    const invalid = 'schemaVersion: 1\nproviders: [\nsecret-pasted-do-not-echo';
    fs.writeFileSync(instance.config.filename, invalid, 'utf8');
    expect(custom(instance.resolve([`custom-${MODEL}-high`])).model.reasoningEffortWire).toBe('wire-high');
    expect(custom(instance.resolve(['native-existing'], { requestType: 'context_check' })).model.modelRecordId).toBe(MODEL);
    expect(custom(instance.resolve(['native-new'], { requestType: 'context_check' })).model.modelRecordId).toBe(MODEL);
    expect(instance.config.snapshot().status).toBe('stale');
    expect(fs.readFileSync(instance.config.filename, 'utf8')).toBe(invalid);
    expect(instance.config.snapshot().error).not.toContain('secret-pasted');
  });

  it('does not guess internal requests from native or model-like names and rejects invalid source IDs safely', () => {
    const instance = runtime();
    expect(instance.resolve(['models/gemini-summary'])).toEqual({ kind: 'origin', source: 'unclassified' });
    error(() => instance.resolve([], { requestType: 'context_check' }), /source model/i);
    error(() => instance.resolve(['invalid model\nprivate-test-key'], { requestType: 'context_check' }), /source model/i);
  });
});

describe('descendant native policy', () => {
  it('routes an unmatched native selector from a child cascade only when a target is configured', () => {
    expect(runtime().resolve(['gemini-4-hydrogen-xhigh'], { requestType: 'agent', descendant: true }))
      .toEqual({ kind: 'origin', source: 'unclassified' });
    const config = fixture();
    config.routing.descendantNativeTarget = plainTarget();
    save(config);
    const instance = runtime(config);
    // A root turn never reaches the policy, even when it is enabled.
    expect(instance.resolve(['gemini-4-hydrogen-xhigh'], { requestType: 'agent', descendant: false }))
      .toEqual({ kind: 'origin', source: 'unclassified' });
    const routed = custom(instance.resolve(['gemini-4-hydrogen-xhigh'], { requestType: 'agent', descendant: true }));
    expect(routed.source).toBe('descendant-rule');
    expect(routed.model.modelRecordId).toBe(SECOND);
    // A published custom selector still resolves on its own instead of being replaced by the policy.
    expect(custom(instance.resolve([`custom-${MODEL}-high`], { descendant: true })).source).toBe('selector');
    // Auxiliary purposes keep their own mapping instead of the descendant policy.
    expect(instance.resolve(['gemini-4-hydrogen-xhigh'], { requestType: 'context_check', descendant: true }))
      .toEqual({ kind: 'origin', source: 'internal-rule' });
  });

  it('fails closed when the configured descendant target is unavailable', () => {
    const config = fixture();
    config.routing.descendantNativeTarget = target(UNKNOWN);
    save(config);
    error(() => runtime(config).resolve(['gemini-4-hydrogen-xhigh'], { descendant: true }), /model/i);
  });
});

describe('strict legacy aliases and retired native selectors', () => {
  it('resolves exact legacy aliases and validates current availability for every execution', () => {
    const instance = runtime(); aliases({ schemaVersion: 1, aliases: { 'models/old-name': target(), 'old-name': target() } });
    expect(custom(instance.resolve(['old-name'])).model.modelRecordId).toBe(MODEL);
    expect(custom(instance.resolve(['models/old-name'])).model.reasoningEffortWire).toBe('wire-high');
    expect(instance.resolve(['old-name-high'])).toEqual({ kind: 'origin', source: 'unclassified' });
    aliases({ schemaVersion: 1, aliases: { 'old-name': plainTarget() } });
    expect(custom(instance.resolve(['old-name'])).model.modelRecordId).toBe(SECOND);
    aliases({ schemaVersion: 1, aliases: { 'old-name': target(UNKNOWN) } });
    error(() => instance.resolve(['old-name']), /model/i);
  });

  it('does not substitute an older different-effort mirror for an alias and reports the deleted model', () => {
    const instance = runtime(); instance.selectSession('session', 'chat', target(), null);
    aliases({ schemaVersion: 1, aliases: { old: target(MODEL, 'max') } });
    expect(custom(instance.resolve(['old'], { sessionId: 'session' })).model.reasoningEffortWire).toBe('wire-max');
    const config = fixture(); config.providers.custom.models.shift(); save(config);
    error(() => instance.resolve(['old'], { sessionId: 'session' }), /model/i);
    aliases({ schemaVersion: 1, aliases: { old: target() } });
    error(() => instance.resolve(['old'], { sessionId: 'session' }), /model/i);
    error(() => instance.resolve(['old']), /model/i);
  });

  it('persists a retired spelling so a model ID change still resolves after a restart', () => {
    const initial = fixture();
    initial.providers.custom.models[0].id = 'upstream-unique';
    const first = runtime(initial);
    const oldAlias = variant(first.nativeCatalog()).catalogId;
    const renamed = copy(initial);
    renamed.providers.custom.models[0].id = 'upstream-renamed';
    save(renamed);
    // Republishing retires the previous readable ID and records it for the next process.
    first.nativeCatalog();
    const stored = JSON.parse(fs.readFileSync(path.join(directory, aliasFile), 'utf8')) as {
      aliases: Record<string, unknown>;
    };
    expect(stored.aliases[oldAlias]).toMatchObject({ modelRecordId: MODEL, effort: 'high' });
    // A fresh directory has no in-memory alias history: only the persisted file can resolve it.
    const restarted = fs.mkdtempSync(path.join(os.tmpdir(), 'provider-runtime-restart-'));
    try {
      fs.writeFileSync(path.join(restarted, 'providers.yaml'), serializeProviderConfig(renamed), 'utf8');
      fs.copyFileSync(path.join(directory, aliasFile), path.join(restarted, aliasFile));
      const instance = new ProviderRuntime(restarted, codec);
      runtimes.push(instance);
      expect(custom(instance.resolve([oldAlias])).model.externalModelName).toBe('upstream-renamed');
    } finally {
      fs.rmSync(restarted, { recursive: true, force: true });
    }
  });

  it('leaves an unreadable alias file untouched while retiring a spelling', () => {
    const first = runtime();
    first.nativeCatalog();
    fs.writeFileSync(path.join(directory, aliasFile), 'not json', 'utf8');
    const renamed = fixture();
    renamed.providers.custom.models[0].id = 'upstream-renamed';
    save(renamed);
    expect(() => first.nativeCatalog()).not.toThrow();
    expect(fs.readFileSync(path.join(directory, aliasFile), 'utf8')).toBe('not json');
  });


  it.each([
    null, [], { schemaVersion: 2, aliases: {} }, { schemaVersion: 1, aliases: [] },
    { schemaVersion: 1, aliases: {}, unexpected: true },
    { schemaVersion: 1, aliases: { old: 'origin' } },
    { schemaVersion: 1, aliases: { old: { ...target(), providerRecordId: 'not-a-uuid' } } },
    { schemaVersion: 1, aliases: { old: { ...target(), effort: 'FUTURE' } } },
    { schemaVersion: 1, aliases: { old: { ...target(), apiKey: 'private-alias-key' } } },
    { schemaVersion: 1, aliases: { ' bad alias ': target() } },
    { schemaVersion: 1, aliases: JSON.parse('{"__proto__":{}}') },
  ])('rejects a malformed aliases file instead of silently routing to Google (%j)', (value) => {
    const instance = runtime(); aliases(value);
    error(() => instance.resolve(['old']), /legacy.*alias|alias.*invalid/i);
  });

  it('reports unreadable and invalid alias files safely, never exposing their contents', () => {
    const instance = runtime(), filename = path.join(directory, aliasFile);
    fs.writeFileSync(filename, '{private-alias-key', 'utf8');
    try { instance.resolve(['old']); throw new Error('Expected failure.'); }
    catch (caught) { expect(caught).toBeInstanceOf(ProviderRoutingError); expect(String(caught)).not.toContain('private-alias-key'); }
    fs.unlinkSync(filename); fs.mkdirSync(filename);
    error(() => instance.resolve(['old']), /legacy.*alias|alias.*invalid/i);
  });

  it('blocks deleted/disabled cached placeholders across runtime instances without claiming unowned native enums', () => {
    const instance = runtime(), old = variant(instance.nativeCatalog());
    const config = fixture(); config.providers.custom.models[0].enabled = false; save(config);
    const reopened = runtime(null);
    error(() => reopened.resolve([old.placeholderId]), /disabled/i);
    error(() => reopened.resolve([old.catalogId]), /disabled/i);
    expect(reopened.resolve(['MODEL_PLACEHOLDER_M650'])).toEqual({ kind: 'origin', source: 'unclassified' });
    expect(reopened.resolve([1650])).toEqual({ kind: 'origin', source: 'unclassified' });
    error(() => reopened.resolve([`custom-${UNKNOWN}-high`]), /model|reselect/i);
  });

  it('gives a native upstream reservation precedence over a retired custom enum', () => {
    const instance = runtime(), old = variant(instance.nativeCatalog());
    instance.nativeCatalog({ models: { official: { displayName: 'Official', model: old.placeholderId } } });
    const config = fixture(); config.providers.custom.enabled = false; save(config);
    expect(instance.resolve([old.placeholderId])).toEqual({ kind: 'origin', source: 'unclassified' });
    expect(instance.resolve([old.placeholderValue])).toEqual({ kind: 'origin', source: 'unclassified' });
    const registry = JSON.parse(fs.readFileSync(path.join(directory, registryFile), 'utf8'));
    expect(registry.reserved).toContain(old.placeholderValue - 1000);
  });

  it('rejects a known stable selection with unavailable effort even if a different mirror exists', () => {
    const instance = runtime(); instance.selectSession('session', 'chat', target(), null);
    error(() => instance.resolve([`models/record-${MODEL}-low`], { sessionId: 'session' }), /effort/i);
    error(() => instance.resolve([`custom-${MODEL}`], { sessionId: 'session' }), /effort/i);
  });
});

describe('runtime failure boundaries and persistence', () => {
  it('latches provider mode after successful initialization or observing YAML, including after file deletion', () => {
    const instance = runtime(); expect(instance.enabled()).toBe(true);
    fs.unlinkSync(instance.config.filename);
    expect(instance.enabled()).toBe(true);
    expect(custom(instance.resolve([`custom-${MODEL}-high`])).model.modelRecordId).toBe(MODEL);
    expect(instance.config.snapshot().status).toBe('stale');
    const absent = path.join(directory, 'absent'), unopened = new ProviderRuntime(absent, codec); runtimes.push(unopened);
    expect(unopened.enabled()).toBe(false);
    fs.mkdirSync(absent); fs.writeFileSync(unopened.config.filename, 'broken YAML', 'utf8');
    expect(unopened.enabled()).toBe(true); fs.unlinkSync(unopened.config.filename);
    expect(unopened.enabled()).toBe(true);
    error(() => unopened.resolve(['gemini']), /configuration/i);
  });

  it('uses only current authentication references and endpoint for an existing selection', () => {
    const config = fixture(); config.providers.custom.apiKeyEnv = 'PROVIDER_RUNTIME_TEST_OLD';
    vi.stubEnv('PROVIDER_RUNTIME_TEST_OLD', 'old-env-key'); vi.stubEnv('PROVIDER_RUNTIME_TEST_LATEST', 'new-env-key');
    const instance = runtime(config); instance.selectSession('session', 'chat', target(), null);
    expect(custom(instance.resolve([], { sessionId: 'session' })).model.apiKey).toBe('old-env-key');
    config.providers.custom.apiKeyEnv = 'PROVIDER_RUNTIME_TEST_LATEST';
    config.providers.custom.baseURL = 'https://updated.invalid/v9'; save(config);
    const mirrored = custom(instance.resolve([], { sessionId: 'session' })).model;
    expect(mirrored.apiKey).toBe('new-env-key'); expect(mirrored.apiUrl).toBe('https://updated.invalid/v9');
    instance.credentials.update(PROVIDER, { apiKey: 'saved-override', headers: { 'X-Current': 'new' } });
    expect(custom(instance.resolve([], { sessionId: 'session' })).model.apiKey).toBe('saved-override');
    instance.credentials.delete(PROVIDER);
    const refreshed = custom(instance.resolve([], { sessionId: 'session' })).model;
    expect(refreshed.apiKey).toBe('new-env-key'); expect(refreshed.customHeaders).toEqual({});
  });

  it.each(['context_check', 'generate_commit_message', 'agent_monitoring', 'antigravity_review'])(
    'registers verified built-in auxiliary purpose %s and keeps direct mirrors isolated', (requestType) => {
      const instance = runtime(); instance.selectSession('session', 'chat', target(), null);
      expect(isKnownInternalRequestType(requestType)).toBe(true);
      expect(instance.resolve(['native-aux'], { requestType, sessionId: 'session' })).toEqual({ kind: 'origin', source: 'internal-rule' });
      expect(instance.config.reload().config.routing.rules).toEqual([{ sourceModel: 'native-aux', target: 'default' }]);
    });

  it('registers a previously observed internal source once broken YAML is repaired', () => {
    const config = fixture(); config.routing.defaultTarget = plainTarget(); const instance = runtime(config);
    instance.config.reload(); fs.writeFileSync(instance.config.filename, 'providers: [', 'utf8');
    expect(custom(instance.resolve(['new-source'], { isInternal: true })).model.modelRecordId).toBe(SECOND);
    expect(instance.config.snapshot().config.routing.rules).toEqual([]);
    save(config);
    expect(custom(instance.resolve(['new-source'], { isInternal: true })).model.modelRecordId).toBe(SECOND);
    expect(instance.config.reload().config.routing.rules).toEqual([{ sourceModel: 'new-source', target: 'default' }]);
  });

  it.each(['missing-provider', 'disabled-provider', 'disabled-model', 'missing-effort'])(
    'fails a matching legacy alias for %s instead of consulting other selectors or defaults', (kind) => {
      const config = fixture();
      if (kind === 'missing-provider') delete config.providers.custom;
      if (kind === 'disabled-provider') config.providers.custom.enabled = false;
      if (kind === 'disabled-model') config.providers.custom.models[0].enabled = false;
      if (kind === 'missing-effort') delete (config.providers.custom.models[0].reasoningEfforts as Record<string, unknown>).high;
      config.routing.defaultTarget = { kind: 'model', providerRecordId: OTHER_PROVIDER, modelRecordId: OTHER_MODEL };
      const instance = runtime(config); aliases({ schemaVersion: 1, aliases: { old: target() } });
      error(() => instance.resolve(['old', `custom-${OTHER_MODEL}`]), /provider|model|effort/i);
      const auxiliary = custom(instance.resolve(['old'], { isInternal: true }));
      expect(auxiliary.source).toBe('internal-rule'); expect(auxiliary.model.modelRecordId).toBe(OTHER_MODEL);
    });

  it('validates every alias before resolving even when the malformed entry does not match', () => {
    const instance = runtime(); aliases({ schemaVersion: 1, aliases: { valid: target(), malformed: { ...target(), effort: 'not a key' } } });
    error(() => instance.resolve(['valid']), /alias/i);
  });

  it('rejects duplicate JSON alias keys and conflicting native ownership without exposing payloads', () => {
    const instance = runtime(), filename = path.join(directory, aliasFile);
    fs.writeFileSync(filename, `{"schemaVersion":1,"aliases":{"old":${JSON.stringify(target())},"old":${JSON.stringify(plainTarget())}}}`, 'utf8');
    error(() => instance.resolve(['old']), /alias/i);
    aliases({ schemaVersion: 1, aliases: { [`custom-${MODEL}-high`]: plainTarget() } });
    error(() => instance.resolve([`custom-${MODEL}-high`]), /conflict/i);
  });

  it('does not forget a legacy alias that was removed after being observed in this runtime', () => {
    const instance = runtime(); aliases({ schemaVersion: 1, aliases: { old: target() } });
    custom(instance.resolve(['old'])); aliases({ schemaVersion: 1, aliases: {} });
    error(() => instance.resolve(['old']), /alias/i);
    fs.unlinkSync(path.join(directory, aliasFile));
    error(() => instance.resolve(['old']), /alias/i);
    expect(instance.resolve(['old'], { explicitlySelectedNative: true })).toEqual({ kind: 'origin', source: 'explicit-native' });
  });

  it('honors a native enum reservation even in a session with an exact older mirror', () => {
    const instance = runtime(), selected = variant(instance.nativeCatalog());
    instance.selectSession('session', 'chat', target(), null);
    instance.nativeCatalog({ models: { official: { model: selected.placeholderValue, displayName: 'Official Google' } } });
    expect(instance.resolve([selected.placeholderId], { sessionId: 'session' })).toEqual({ kind: 'origin', source: 'unclassified' });
    expect(instance.resolve([selected.placeholderValue], { sessionId: 'session' })).toEqual({ kind: 'origin', source: 'unclassified' });
    expect(custom(instance.resolve([selected.catalogId], { sessionId: 'session' })).model.modelRecordId).toBe(MODEL);
  });

  it('refuses corrupt identity ownership before an allocator can overwrite its bytes', () => {
    const instance = runtime(), filename = path.join(directory, registryFile);
    const invalid = '{"version":1,"assignments":{"same":400,"same":401},"reserved":[]}';
    fs.writeFileSync(filename, invalid, 'utf8');
    error(() => instance.resolve(['MODEL_PLACEHOLDER_M400']), /identity/i);
    expect(() => instance.nativeCatalog()).toThrow(/identity/i);
    expect(fs.readFileSync(filename, 'utf8')).toBe(invalid);
  });

  it('contains credential decode failures and never exposes arbitrary codec details', () => {
    const instance = runtime(); instance.credentials.update(PROVIDER, { apiKey: 'fixture-secret' });
    vi.mocked(codec.decryptString).mockImplementation(() => { throw new Error('fixture-secret-private-details'); });
    let caught: unknown;
    try { instance.resolve([`custom-${MODEL}-high`]); } catch (failure) { caught = failure; }
    expect(caught).toBeInstanceOf(ProviderRoutingError); expect(String(caught)).toMatch(/credentials/i);
    expect(String(caught)).not.toContain('fixture-secret');
    expect(instance.models().every((model) => model.apiKey === '')).toBe(true);
  });

  it('reattaches credentials to a catalog model before it is dispatched', () => {
    const instance = runtime(); instance.credentials.update(PROVIDER, { apiKey: 'fixture-dispatch-key' });
    const catalogModel = instance.models().find((model) => model.modelRecordId === MODEL)!;
    expect(catalogModel.apiKey).toBe('');
    const dispatched = instance.withCredentials(catalogModel);
    expect(dispatched.apiKey).toBe('fixture-dispatch-key');
    // The enumerated catalog stays secret-free; only the dispatched copy carries the key.
    expect(instance.models().every((model) => model.apiKey === '')).toBe(true);
    const alreadyAuthenticated = instance.resolve([`custom-${MODEL}-high`]);
    if (alreadyAuthenticated.kind !== 'custom') throw new Error('Expected a custom resolution');
    expect(instance.withCredentials(alreadyAuthenticated.model)).toBe(alreadyAuthenticated.model);
  });
});
