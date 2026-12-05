import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { createContext, runInContext } from 'node:vm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ProviderRuntime } from '../providerRuntime';
import { serializeProviderConfig, type ProviderConfig } from '../providerConfig';
import { ProviderNativeSelectionHost, ProviderNativeSelectionError, getProviderNativeSelectionHost,
  validateNativeSelectionEvent, connectNativeSelectionRelay, type NativeSelectionEvent, type NativeModelSelection,
  type NativeSelectionRecordResult } from '../providerNativeSelection';

const PROVIDER = '10000000-0000-4000-8000-000000000001';
const REASONER = '20000000-0000-4000-8000-000000000001';
const PLAIN = '20000000-0000-4000-8000-000000000002';
const UNKNOWN = '20000000-0000-4000-8000-000000000099';
const official: NativeModelSelection = { value: 300, modelId: 'native-google-model' };
function config(): ProviderConfig {
  return { schemaVersion: 1, providers: { fixture: { recordId: PROVIDER, baseURL: 'https://original.invalid/v1', api: 'openai-completions',
    timeout: 1000, models: [
      { recordId: REASONER, id: 'original-upstream', maxTokens: 2000, reasoningEfforts: { low: 'wire-low', high: 'wire-high' },
        defaultReasoningEffort: 'high', nativeRoles: ['orchestrator', 'executor'] },
      { recordId: PLAIN, id: 'plain-upstream', reasoningEfforts: false, nativeRoles: ['executor'] },
    ] } }, routing: { defaultTarget: 'origin', rules: [] } };
}
const codec = { encryptString: (value: string) => `test:${Buffer.from(value).toString('base64')}`,
  decryptString: (value: string) => Buffer.from(value.slice(5), 'base64').toString('utf8') };
let directory: string, runtime: ProviderRuntime, host: ProviderNativeSelectionHost;
function saved() { return runtime.sessions.load('actual-session'); }
function save(next: ProviderConfig) { fs.writeFileSync(path.join(directory, 'providers.yaml'), serializeProviderConfig(next), 'utf8'); }
function selected(model = REASONER, effort: string | undefined = model === REASONER ? 'high' : undefined): NativeModelSelection {
  const variant = runtime.nativeCatalog().variants.find((entry) => entry.modelRecordId === model && entry.effort === effort);
  if (!variant) throw new Error('Missing fixture variant');
  return { value: variant.placeholderValue, modelId: variant.catalogId, ...(effort === undefined ? {} : { effort }) };
}
function prepared(chat = selected(), cascadeId = 'actual-session'): NativeSelectionEvent {
  return { kind: 'generation-prepared', cascadeId, mode: 'chat', selections: { chat }, configuredModels: {} };
}
function orchestrated(orchestrator = selected(REASONER, 'low'), executor = selected(PLAIN, undefined), cascadeId = 'actual-session'): NativeSelectionEvent {
  return { kind: 'generation-prepared', cascadeId, mode: 'orchestrator', selections: { chat: official, orchestrator, executor },
    configuredModels: { planModel: orchestrator.value as number, executionModel: executor.value as number } };
}
function changedConfig() {
  const next = config(); next.providers.fixture.baseURL = 'https://latest.invalid/v2';
  next.providers.fixture.api = 'openai-responses'; next.providers.fixture.timeout = 9000;
  next.providers.fixture.models[0].id = 'latest-upstream'; next.providers.fixture.models[0].maxTokens = 8000;
  return next;
}
/** Capture the coded error instead of only its class, so a configuration conflict stays identifiable. */
function selectionError(action: () => unknown): ProviderNativeSelectionError {
  let caught: unknown;
  try { action(); } catch (error) { caught = error; }
  expect(caught).toBeInstanceOf(ProviderNativeSelectionError);
  return caught as ProviderNativeSelectionError;
}
beforeEach(() => {
  directory = fs.mkdtempSync(path.join(os.tmpdir(), 'native-selection-host-'));
  runtime = new ProviderRuntime(directory, codec); runtime.config.initialize(config());
  host = new ProviderNativeSelectionHost(runtime);
});
afterEach(() => { runtime.close(); vi.restoreAllMocks(); fs.rmSync(directory, { recursive: true, force: true }); });

describe('native selection host role mirrors', () => {
  it('constructs without I/O and leaves legacy installations untouched', () => {
    const absent = path.join(directory, 'absent'), legacy = new ProviderRuntime(absent, codec);
    try {
      const owner = new ProviderNativeSelectionHost(legacy);
      expect(fs.existsSync(absent)).toBe(false);
      expect(owner.record(prepared(official))).toEqual({ kind: 'ignored', reason: 'providers-disabled' });
      expect(owner.provenance({ cascade_id: 'one' }, ['native-google-model'])).toBeUndefined();
      expect(fs.existsSync(absent)).toBe(false);
    } finally { legacy.close(); }
  });
  it('captures the selected custom model using the real prepared cascade, not a draft picker ID', () => {
    host.record({ kind: 'model-picked', role: 'chat', conversationId: 'draft-id', selection: selected() }, 'window');
    expect(runtime.sessions.load('draft-id')).toBeNull();
    host.record({ kind: 'cascade-started', cascadeId: 'actual-session', requestedCascadeId: 'draft-id', selection: selected() }, 'window');
    host.record(prepared(), 'window');
    expect(saved()?.selections.chat).toMatchObject({ providerRecordId: PROVIDER, modelRecordId: REASONER, effort: 'high' });
    expect(saved()?.selections.chat).not.toHaveProperty('provider');
    expect(saved()?.selections.chat).not.toHaveProperty('model');
    expect(runtime.resolve([selected().modelId], { sessionId: 'actual-session', role: 'chat' }))
      .toMatchObject({ kind: 'custom', source: 'session', model: { apiUrl: 'https://original.invalid/v1', externalModelName: 'original-upstream' } });
    expect(runtime.sessions.load('draft-id')).toBeNull();
    expect(host.provenance({ cascade_id: 'actual-session' }, [selected().modelId])).toEqual({ sessionId: 'actual-session', role: 'chat' });
  });
  it('keeps the exact UUID/effort selection across messages and source edits while resolving current settings', () => {
    host.record(prepared()); const before = saved(); save(changedConfig());
    expect(host.record(prepared()).persisted).toBe(false);
    expect(saved()).toEqual(before);
    const provenance = host.provenance({ cascade_id: 'actual-session' }, [selected().value]);
    const result = runtime.resolve([selected().modelId], provenance);
    expect(result).toMatchObject({ kind: 'custom', source: 'session', model: { apiUrl: 'https://latest.invalid/v2', externalModelName: 'latest-upstream' } });
  });
  it('recaptures the same-variant selection from the latest configuration after an explicit reselection', () => {
    host.record(prepared()); const before = saved(); save(changedConfig());
    host.record({ kind: 'model-picked', role: 'chat', conversationId: 'actual-session', selection: selected() });
    host.record(prepared());
    expect(saved()?.revision).not.toBe(before?.revision);
    expect(saved()?.selections.chat).toMatchObject({ providerRecordId: PROVIDER, modelRecordId: REASONER, effort: 'high' });
    expect(saved()?.selections.chat).not.toHaveProperty('provider');
    expect(runtime.resolve([selected().modelId], { sessionId: 'actual-session', role: 'chat' }))
      .toMatchObject({ kind: 'custom', source: 'session', model: { apiUrl: 'https://latest.invalid/v2', externalModelName: 'latest-upstream', timeout: 9000, maxOutputTokens: 8000 } });
  });
  it('applies a prepared effort change and always executes the latest settings', () => {
    host.record(prepared(selected(REASONER, 'low'))); save(changedConfig());
    host.record(prepared(selected(REASONER, 'high')));
    expect(saved()?.selections.chat).toMatchObject({ providerRecordId: PROVIDER, modelRecordId: REASONER, effort: 'high' });
    expect(saved()?.selections.chat).not.toHaveProperty('model');
    expect(runtime.resolve([selected().modelId], { sessionId: 'actual-session', role: 'chat' }))
      .toMatchObject({ kind: 'custom', source: 'session', model: { apiUrl: 'https://latest.invalid/v2', maxOutputTokens: 8000 } });
  });
  it('does not clear a mirror until a prepared native selection is acknowledged', () => {
    host.record(prepared()); host.record({ kind: 'model-picked', role: 'chat', conversationId: 'actual-session', selection: official });
    expect(saved()?.selections.chat).toBeDefined();
    host.record(prepared(official));
    expect(saved()?.selections.chat).toBeUndefined();
    const provenance = host.provenance({ cascade_id: 'actual-session' }, ['native-google-model']);
    expect(provenance).toEqual({ sessionId: 'actual-session', role: 'chat', explicitlySelectedNative: true });
    expect(runtime.resolve(['native-google-model'], provenance)).toEqual({ kind: 'origin', source: 'explicit-native' });
  });
  it('persists independently witnessed orchestrator/executor roles in one session CAS', () => {
    const persist = vi.spyOn(runtime.sessions, 'save'); host.record(orchestrated());
    expect(persist).toHaveBeenCalledTimes(1);
    expect(saved()?.selections).toMatchObject({ orchestrator: { modelRecordId: REASONER, effort: 'low' }, executor: { modelRecordId: PLAIN } });
    const executor = saved()!.selections.executor; save(changedConfig());
    host.record(orchestrated(selected(REASONER, 'high')));
    expect(saved()?.selections.executor).toEqual(executor);
    expect(saved()?.selections.orchestrator).toMatchObject({ modelRecordId: REASONER, effort: 'high' });
    expect(saved()?.selections.orchestrator).not.toHaveProperty('model');
    expect(runtime.resolve([selected(REASONER, 'high').modelId], { sessionId: 'actual-session', role: 'orchestrator' }))
      .toMatchObject({ kind: 'custom', source: 'session', model: { externalModelName: 'latest-upstream' } });
    expect(host.provenance({ cascade_id: 'actual-session' }, [selected(REASONER, 'low').modelId])).toBeUndefined();
    expect(host.provenance({ cascade_id: 'actual-session' }, [selected(PLAIN, undefined).modelId])).toEqual({ sessionId: 'actual-session', role: 'executor' });
  });
  it('clears exactly the native role while retaining the other captured role', () => {
    host.record(orchestrated()); const executor = saved()!.selections.executor;
    host.record(orchestrated(official));
    expect(saved()?.selections.orchestrator).toBeUndefined(); expect(saved()?.selections.executor).toEqual(executor);
  });
  it('allows a witnessed collapsed planner/executor when both execution settings are equal', () => {
    const choice = selected(REASONER, 'low');
    host.record({ kind: 'generation-prepared', cascadeId: 'actual-session', mode: 'orchestrator',
      selections: { chat: official, orchestrator: choice, executor: choice }, configuredModels: { planModel: choice.value as number }, executorInheritedPlanner: true });
    const before = saved()!;
    expect(before.selections.orchestrator?.modelRecordId).toBe(REASONER);
    expect(before.selections.executor?.modelRecordId).toBe(REASONER);
    expect(host.provenance({ cascade_id: 'actual-session' }, [choice.modelId])).toEqual({ sessionId: 'actual-session', role: 'orchestrator' });
    expect(runtime.resolve([choice.modelId], host.provenance({ cascade_id: 'actual-session' }, [choice.value])))
      .toMatchObject({ kind: 'custom', source: 'session', model: { externalModelName: 'original-upstream' } });
    expect(saved()).toEqual(before);
  });
  it('ignores capture timestamps, source revisions and session CAS when shared role executions are equal', () => {
    const choice = selected(REASONER, 'low'); host.record(orchestrated(choice, choice));
    const state = saved()!;
    state.selections.executor!.capturedAt = '2027-01-01T00:00:00.000Z';
    state.selections.executor!.revision = 'a'.repeat(64);
    runtime.sessions.save(state, state.revision);
    const before = saved();
    expect(host.provenance({ cascade_id: 'actual-session' }, [choice.value])).toEqual({ sessionId: 'actual-session', role: 'orchestrator' });
    expect(new ProviderNativeSelectionHost(runtime).provenance({ cascade_id: 'actual-session' }, [choice.modelId]))
      .toEqual({ sessionId: 'actual-session', role: 'orchestrator' });
    expect(saved()).toEqual(before);
  });
  it.each(['endpoint', 'body'] as const)('treats shared UUID/effort role selections as equivalent after a %s edit', (difference) => {
    const choice = selected(REASONER, 'low'); host.record(orchestrated(choice, choice));
    const next = config();
    if (difference === 'endpoint') next.providers.fixture.baseURL = 'https://different.invalid/v1';
    else next.providers.fixture.models[0].extraBody = { temperature: 0.6, metadata: { purpose: 'executor' } };
    save(next);
    host.record({ kind: 'model-picked', role: 'executor', conversationId: 'actual-session', selection: choice });
    host.record(orchestrated(choice, choice));
    const before = saved();
    expect(before?.selections.orchestrator?.modelRecordId).toBe(before?.selections.executor?.modelRecordId);
    expect(before?.selections.orchestrator?.effort).toBe(before?.selections.executor?.effort);
    // No role stores its own endpoint or body any more, so the shared choice is one execution.
    expect(host.provenance({ cascade_id: 'actual-session' }, [choice.modelId]))
      .toEqual({ sessionId: 'actual-session', role: 'orchestrator' });
    expect(new ProviderNativeSelectionHost(runtime).provenance({ cascade_id: 'actual-session' }, [choice.value]))
      .toEqual({ sessionId: 'actual-session', role: 'orchestrator' });
    expect(runtime.resolve([choice.modelId], host.provenance({ cascade_id: 'actual-session' }, [choice.modelId])))
      .toMatchObject({ kind: 'custom', source: 'session' });
    expect(saved()).toEqual(before);
  });
  it('validates a disabled secondary matching role before accepting any canonical execution', () => {
    const planner = selected(REASONER, 'low'), executor = selected(PLAIN, undefined);
    host.record(orchestrated(planner, executor));
    const disabled = config(); disabled.providers.fixture.models[1].enabled = false; save(disabled);
    expect(() => host.provenance({ cascade_id: 'actual-session' }, [planner.modelId, executor.modelId])).toThrow(/model is disabled/);
  });
  it('allows shared official native roles but rejects distinct native selections matched by one request', () => {
    host.record(orchestrated(official, official));
    expect(host.provenance({ cascade_id: 'actual-session' }, [official.modelId]))
      .toEqual({ sessionId: 'actual-session', role: 'chat', explicitlySelectedNative: true });
    expect(saved()).toBeNull();
    const other = { value: 301, modelId: 'different-native-google' };
    host.record(orchestrated(official, other));
    expect(() => host.provenance({ cascade_id: 'actual-session' }, [official.modelId, other.modelId])).toThrow(/multiple session roles/);
  });
  it('does not partially update roles when a later capture fails', () => {
    const exec = selected(PLAIN, undefined); host.record(orchestrated()); const before = saved();
    const next = changedConfig(); next.providers.fixture.models[1].enabled = false; save(next);
    expect(() => host.record(orchestrated(selected(REASONER, 'high'), exec))).toThrow(ProviderNativeSelectionError);
    expect(saved()).toEqual(before);
  });
  it('refuses a prepared selection whose source model or effort was deleted and keeps the stored choice', () => {
    const choice = selected(); host.record(prepared(choice)); const before = saved();
    const next = config(); next.providers.fixture.models.splice(0, 1); save(next);
    const deleted = selectionError(() => host.record(prepared(choice)));
    expect(deleted.code).toBe('selection-unavailable');
    expect(deleted.message).toMatch(/deleted/i);
    expect(saved()).toEqual(before);
    expect(() => host.provenance({ cascade_id: 'actual-session' }, [choice.value])).toThrow(/deleted/i);
    const noEffort = config();
    delete (noEffort.providers.fixture.models[0].reasoningEfforts as Record<string, unknown>).high;
    save(noEffort);
    const removedEffort = selectionError(() => host.record(prepared(choice)));
    expect(removedEffort.code).toBe('selection-unavailable');
    expect(removedEffort.message).toMatch(/effort/i);
    expect(saved()).toEqual(before);
    expect(() => host.provenance({ cascade_id: 'actual-session' }, [choice.value])).toThrow(/effort/i);
  });
  it('blocks disabled models and deleted providers without changing the mirror', () => {
    const choice = selected(); host.record(prepared(choice)); const before = saved();
    const disabled = config(); disabled.providers.fixture.models[0].enabled = false; save(disabled);
    expect(() => host.record(prepared(choice))).toThrow(ProviderNativeSelectionError); expect(saved()).toEqual(before);
    save({ schemaVersion: 1, providers: {}, routing: { defaultTarget: 'origin', rules: [] } });
    expect(() => host.record(prepared(choice))).toThrow(ProviderNativeSelectionError); expect(saved()).toEqual(before);
  });
  it('does not overwrite a concurrent session selection after a CAS conflict', () => {
    host.record(prepared(selected(REASONER, 'low')));
    const persist = runtime.sessions.save.bind(runtime.sessions), observed = saved()!;
    vi.spyOn(runtime.sessions, 'save').mockImplementationOnce((state, revision) => {
      persist({ ...observed, selections: { ...observed.selections, executor: observed.selections.chat } }, observed.revision);
      return persist(state, revision);
    });
    expect(() => host.record(prepared(selected(REASONER, 'high')))).toThrow(ProviderNativeSelectionError);
    expect(saved()?.selections.chat?.effort).toBe('low'); expect(saved()?.selections.executor).toBeDefined();
  });
  it('rejects conflicting selector aliases and unknown custom identities before creating a mirror', () => {
    const low = selected(REASONER, 'low'), high = selected();
    expect(() => host.record(prepared({ value: low.value, modelId: high.modelId }))).toThrow(/aliases disagree/);
    expect(() => host.record(prepared({ ...low, effort: 'high' }))).toThrow(/effort metadata/);
    expect(() => host.record(prepared({ value: `custom-${UNKNOWN}-high` }))).toThrow(/unavailable/);
    expect(saved()).toBeNull();
  });
});

describe('root cascade adoption without the preload relay', () => {
  const remoteSession = 'remote-root-session';
  it('adopts the request selector for a root cascade and persists a chat mirror', () => {
    const choice = selected();
    expect(host.provenance({ cascade_id: remoteSession }, [choice.modelId])).toBeUndefined();
    expect(host.adoptUnwitnessedSelection({ cascade_id: remoteSession }, [choice.modelId]))
      .toEqual({ sessionId: remoteSession, role: 'chat' });
    const state = runtime.sessions.load(remoteSession);
    expect(state?.selections.chat).toMatchObject({ modelRecordId: REASONER.toLowerCase(), effort: 'high' });
    // The adopted mirror is then usable by the ordinary provenance path.
    expect(host.provenance({ cascade_id: remoteSession }, [choice.modelId]))
      .toMatchObject({ sessionId: remoteSession, role: 'chat' });
  });

  it('adopts a descendant only while an ancestor is an already tracked provider session', () => {
    const choice = selected();
    // Unknown ancestry never runs a custom model: there is no configured session to belong to.
    expect(host.adoptUnwitnessedSelection({ cascade_id: 'orphan-child', root_cascade_id: 'unknown-parent' },
      [choice.modelId])).toBeUndefined();
    expect(runtime.sessions.load('orphan-child')).toBeNull();

    expect(host.adoptUnwitnessedSelection({ cascade_id: remoteSession, root_cascade_id: remoteSession },
      [choice.modelId])).toEqual({ sessionId: remoteSession, role: 'chat' });
    // The orchestrator's executor phase runs in a descendant; it binds its own selector.
    expect(host.adoptUnwitnessedSelection({ cascade_id: 'executor-child', root_cascade_id: remoteSession },
      [selected(PLAIN, undefined).modelId])).toEqual({ sessionId: 'executor-child', role: 'chat' });
    expect(runtime.sessions.load('executor-child')?.selections.chat)
      .toMatchObject({ modelRecordId: PLAIN.toLowerCase() });
    // The ancestor keeps its own selection instead of lending it to the child.
    expect(runtime.sessions.load(remoteSession)?.selections.chat)
      .toMatchObject({ modelRecordId: REASONER.toLowerCase(), effort: 'high' });
  });

  it('updates the mirror when the same root cascade selects a different custom model', () => {
    const first = selected(REASONER, 'high');
    host.adoptUnwitnessedSelection({ cascade_id: remoteSession }, [first.modelId]);
    runtime.sessions.load(remoteSession);
    const plain = selected(PLAIN, undefined);
    expect(host.adoptUnwitnessedSelection({ cascade_id: remoteSession }, [plain.modelId]))
      .toEqual({ sessionId: remoteSession, role: 'chat' });
    const state = runtime.sessions.load(remoteSession);
    expect(state?.selections.chat).toMatchObject({ modelRecordId: PLAIN.toLowerCase() });
    expect(state?.selections.chat?.effort).toBeUndefined();
  });

  it('ignores native selectors, unknown selectors and prepared sessions', () => {
    expect(host.adoptUnwitnessedSelection({ cascade_id: remoteSession }, [official.modelId, official.value])).toBeUndefined();
    expect(host.adoptUnwitnessedSelection({ cascade_id: remoteSession }, [`custom-${UNKNOWN}-high`])).toBeUndefined();
    expect(host.adoptUnwitnessedSelection({}, [selected().modelId])).toBeUndefined();
    expect(runtime.sessions.load(remoteSession)).toBeNull();
    host.record(prepared(selected(), remoteSession));
    expect(host.adoptUnwitnessedSelection({ cascade_id: remoteSession }, [selected(PLAIN, undefined).modelId])).toBeUndefined();
  });
});

describe('witnessed side-question preparation', () => {
  const sideQuestion = (choice = selected(), cascadeId = 'side-session'): NativeSelectionEvent => ({
    kind: 'side-question-prepared', cascadeId, inherited: false, selection: choice, configuredModel: choice.value as number,
  });
  it('captures only the actual child and does not borrow or modify its parent mirror or pending selection', () => {
    host.record(prepared()); const parent = saved();
    host.record({ kind: 'model-picked', role: 'chat', conversationId: 'actual-session', selection: selected(REASONER, 'low') }, 'window');
    save(changedConfig());
    const choice = selected();
    expect(host.record(sideQuestion(choice), 'window')).toMatchObject({ kind: 'prepared', sessionId: 'side-session', persisted: true });
    expect(runtime.sessions.load('side-session')?.selections.chat)
      .toMatchObject({ providerRecordId: PROVIDER, modelRecordId: REASONER, effort: 'high' });
    expect(runtime.sessions.load('side-session')?.selections.chat).not.toHaveProperty('model');
    expect(runtime.resolve([choice.modelId], { sessionId: 'side-session', role: 'chat' }))
      .toMatchObject({ kind: 'custom', source: 'session', model: { apiUrl: 'https://latest.invalid/v2', externalModelName: 'latest-upstream' } });
    expect(saved()).toEqual(parent);
    expect(host.provenance({ cascade_id: 'side-session', root_cascade_id: 'actual-session' }, [choice.value]))
      .toEqual({ sessionId: 'side-session', role: 'chat' });
    host.record(prepared(selected(REASONER, 'low')), 'window');
    expect(saved()?.selections.chat?.effort).toBe('low');
  });
  it('keeps the child selection across repeated messages and host recovery, and takes a new effort with current settings', () => {
    const choice = selected(); host.record(sideQuestion(choice));
    const before = runtime.sessions.load('side-session'); save(changedConfig());
    expect(host.record(sideQuestion(choice)).persisted).toBe(false);
    expect(runtime.sessions.load('side-session')).toEqual(before);
    const recovered = new ProviderNativeSelectionHost(runtime);
    expect(recovered.provenance({ cascade_id: 'side-session' }, [choice.value])).toEqual({ sessionId: 'side-session', role: 'chat' });
    recovered.record(sideQuestion(selected(REASONER, 'low')));
    expect(runtime.sessions.load('side-session')?.selections.chat)
      .toMatchObject({ effort: 'low', providerRecordId: PROVIDER, modelRecordId: REASONER });
    expect(runtime.sessions.load('side-session')?.selections.chat).not.toHaveProperty('provider');
    expect(runtime.resolve([selected(REASONER, 'low').modelId], { sessionId: 'side-session', role: 'chat' }))
      .toMatchObject({ kind: 'custom', source: 'session', model: { apiUrl: 'https://latest.invalid/v2', externalModelName: 'latest-upstream' } });
  });
  it('records an explicitly configured native side model without clearing the parent custom mirror', () => {
    host.record(prepared()); const parent = saved();
    host.record(sideQuestion(official));
    expect(runtime.sessions.load('side-session')).toBeNull(); expect(saved()).toEqual(parent);
    expect(host.provenance({ cascade_id: 'side-session' }, [official.value]))
      .toEqual({ sessionId: 'side-session', role: 'chat', explicitlySelectedNative: true });
  });
  it('never resolves an inherited side question from its parent and refuses unresolved reuse of a child provider mirror', () => {
    const choice = selected(); host.record(prepared(choice)); const parent = saved();
    const inherited = { kind: 'side-question-prepared', cascadeId: 'side-session', inherited: true };
    expect(host.record(inherited)).toMatchObject({ persisted: false, roles: [], reason: 'side-question-unresolved-selection' });
    expect(runtime.sessions.load('side-session')).toBeNull(); expect(saved()).toEqual(parent);
    expect(() => host.provenance({ cascade_id: 'side-session', parent_cascade_id: 'actual-session' }, [choice.value]))
      .toThrow(/no witnessed role/);
    host.record(sideQuestion(choice)); const before = runtime.sessions.load('side-session');
    expect(() => host.record(inherited)).toThrow(/no witnessed model/);
    expect(runtime.sessions.load('side-session')).toEqual(before);
  });
  it('validates side selection against the actual configured selector before writing any mirror', () => {
    const event = sideQuestion();
    for (const invalid of [{ ...event, configuredModel: 0 }, { ...event, configuredModel: 300 },
      { ...event, inherited: true }, { ...event, inherited: 'false' }, { ...event, parentCascadeId: 'actual-session' },
      { kind: 'side-question-prepared', cascadeId: 'side-session', inherited: false }])
      expect(() => host.record(invalid)).toThrow(ProviderNativeSelectionError);
    expect(runtime.sessions.load('side-session')).toBeNull();
  });
  it('validates disablement before acknowledging a side question and retains all earlier mirrors', () => {
    const choice = selected(); host.record(sideQuestion(choice)); const before = runtime.sessions.load('side-session');
    const disabled = config(); disabled.providers.fixture.models[0].enabled = false; save(disabled);
    expect(() => host.record(sideQuestion(choice))).toThrow(ProviderNativeSelectionError);
    expect(runtime.sessions.load('side-session')).toEqual(before);
  });
});

describe('session correlation and honest unresolved roles', () => {
  it('does not consume another window or session picker intent', () => {
    host.record(prepared()); const before = saved(); save(changedConfig());
    host.record({ kind: 'model-picked', role: 'chat', conversationId: 'actual-session', selection: selected() }, 'window-two');
    host.record(prepared(), 'window-one'); expect(saved()).toEqual(before);
    host.record(prepared(), 'window-two'); expect(saved()).not.toEqual(before);
    expect(runtime.resolve([selected().modelId], { sessionId: 'actual-session', role: 'chat' }))
      .toMatchObject({ kind: 'custom', source: 'session', model: { externalModelName: 'latest-upstream' } });
    const updated = saved();
    host.record({ kind: 'model-picked', role: 'chat', conversationId: 'other-session', selection: selected() }, 'window-two');
    host.record(prepared(), 'window-two'); expect(saved()).toEqual(updated);
  });
  it('does not apply a draft choice to the parent named by fallbackConversationId', () => {
    host.record(prepared()); const before = saved(); save(changedConfig());
    host.record({ kind: 'model-picked', role: 'chat', conversationId: 'draft', fallbackConversationId: 'actual-session', selection: selected() });
    host.record(prepared()); expect(saved()).toEqual(before);
    host.record({ kind: 'cascade-started', cascadeId: 'new-actual', requestedCascadeId: 'draft' });
    host.record(prepared(selected(), 'new-actual'));
    expect(runtime.sessions.load('new-actual')?.selections.chat)
      .toMatchObject({ providerRecordId: PROVIDER, modelRecordId: REASONER });
    expect(runtime.sessions.load('new-actual')?.selections.chat).not.toHaveProperty('model');
    expect(runtime.resolve([selected().modelId], { sessionId: 'new-actual', role: 'chat' }))
      .toMatchObject({ kind: 'custom', source: 'session', model: { externalModelName: 'latest-upstream' } });
    expect(saved()).toEqual(before);
  });
  it('consumes a scoped explicit intent once and never refreshes subsequent messages', () => {
    host.record(prepared()); save(changedConfig());
    host.record({ kind: 'model-picked', role: 'chat', conversationId: 'draft', selection: selected() });
    host.record({ kind: 'cascade-started', requestedCascadeId: 'draft', cascadeId: 'actual-session' });
    host.record(prepared()); const after = saved();
    const next = changedConfig(); next.providers.fixture.models[0].id = 'later-config'; save(next);
    host.record(prepared()); expect(saved()).toEqual(after);
  });
  it('ignores global role defaults for existing sessions and makes unscoped reselection limits explicit', () => {
    host.record(orchestrated()); const before = saved(); save(changedConfig());
    expect(host.record({ kind: 'default-model-picked', role: 'executor', selection: selected() }).kind).toBe('ignored');
    expect(host.record({ kind: 'model-picked', role: 'chat', selection: selected() }).reason).toBe('picker-has-no-correlatable-session');
    host.record(orchestrated()); expect(saved()).toEqual(before);
    expect(host.capabilities.inferredSubagentRoles).toBe(false); expect(host.capabilities.unscopedPickerReselection).toBe(false);
  });
  it('allows pure official inherited/server-managed requests without inventing provider roles', () => {
    expect(host.record({ kind: 'generation-prepared', cascadeId: 'native', mode: 'inherited', selections: { chat: official }, configuredModels: {} }).reason)
      .toBe('pure-native-inherited');
    expect(runtime.sessions.load('native')).toBeNull();
    expect(host.provenance({ cascade_id: 'native' }, [official.value])).toEqual({ sessionId: 'native', role: 'chat', explicitlySelectedNative: true });
    expect(host.record({ kind: 'generation-prepared', cascadeId: 'server-managed', mode: 'orchestrator', selections: { chat: official }, configuredModels: {} }).reason)
      .toBe('pure-native-unresolved-roles');
  });
  it('refuses inherited/incomplete provider roles instead of capturing current defaults', () => {
    expect(() => host.record({ kind: 'generation-prepared', cascadeId: 'actual-session', mode: 'inherited', selections: { chat: selected() }, configuredModels: {} }))
      .toThrow(/Inherited/);
    host.record(prepared()); const before = saved();
    expect(() => host.record({ kind: 'generation-prepared', cascadeId: 'actual-session', mode: 'inherited', selections: { chat: official }, configuredModels: {} }))
      .toThrow(/Inherited/);
    expect(() => host.record({ kind: 'generation-prepared', cascadeId: 'actual-session', mode: 'orchestrator', selections: { chat: official }, configuredModels: {} }))
      .toThrow(/incomplete/);
    expect(saved()).toEqual(before);
  });
  it('never uses hashedsession_id, a global last session, or parent/root alone as direct role proof', () => {
    host.record(prepared()); const choice = selected();
    expect(host.provenance({ hashedsession_id: 'actual-session' }, [choice.modelId])).toBeUndefined();
    expect(host.provenance({ root_cascade_id: 'actual-session' }, [choice.modelId])).toBeUndefined();
    expect(host.provenance({ cascade_id: 'unrelated' }, [choice.modelId])).toBeUndefined();
    expect(() => host.provenance({ cascade_id: 'child', root_cascade_id: 'actual-session', parent_cascade_id: 'actual-session', subagent_type: 'Executor' }, [choice.modelId]))
      .toThrow(/child request/);
    expect(host.provenance({ cascade_id: 'child', root_cascade_id: 'actual-session' }, [official.modelId])).toBeUndefined();
  });
  it('supports exact persisted custom provenance after a host restart', () => {
    const choice = selected(); host.record(prepared(choice));
    const reopened = new ProviderNativeSelectionHost(runtime);
    expect(reopened.provenance({ cascade_id: 'actual-session' }, [choice.value])).toEqual({ sessionId: 'actual-session', role: 'chat' });
    expect(reopened.provenance({ cascade_id: 'actual-session' }, [official.modelId])).toBeUndefined();
    expect(getProviderNativeSelectionHost(runtime)).toBe(getProviderNativeSelectionHost(runtime));
  });
  it('uses witnessed model_enum but refuses ambiguous selector lists across roles', () => {
    host.record(orchestrated());
    expect(host.provenance({ cascade_id: 'actual-session', model_enum: selected(PLAIN, undefined).value }, []))
      .toEqual({ sessionId: 'actual-session', role: 'executor' });
    expect(() => host.provenance({ cascade_id: 'actual-session' }, [selected(REASONER, 'low').value, selected(PLAIN, undefined).value])).toThrow(/multiple session roles/);
  });
  it('expires pending intents and cleans renderer scope without deleting durable mirrors', () => {
    let now = 0; host = new ProviderNativeSelectionHost(runtime, { clock: () => now, intentLifetimeMs: 10 });
    host.record(prepared(), 'window'); const before = saved(); save(changedConfig());
    host.record({ kind: 'model-picked', role: 'chat', conversationId: 'actual-session', selection: selected() }, 'window');
    now = 11; host.record(prepared(), 'window'); expect(saved()).toEqual(before);
    host.releaseScope('window'); expect(saved()).toEqual(before);
    expect(host.provenance({ cascade_id: 'actual-session' }, [selected().modelId])).toEqual({ sessionId: 'actual-session', role: 'chat' });
  });
  it('never treats a fallback-only draft picker as permission to refresh its parent', () => {
    host.record(prepared()); const before = saved(); save(changedConfig());
    expect(host.record({ kind: 'model-picked', role: 'chat', fallbackConversationId: 'actual-session', selection: selected() }).kind).toBe('ignored');
    host.record(prepared()); expect(saved()).toEqual(before);
  });
  it('rejects conflicting actual-session draft ownership and enforces bounded pending intent storage', () => {
    const choice = selected(); host = new ProviderNativeSelectionHost(runtime, { maxPending: 2 });
    host.record({ kind: 'model-picked', role: 'chat', conversationId: 'one', selection: choice });
    host.record({ kind: 'model-picked', role: 'chat', conversationId: 'two', selection: choice });
    expect(() => host.record({ kind: 'model-picked', role: 'chat', conversationId: 'three', selection: choice })).toThrow(/Too many/);
    expect(() => host.record({ kind: 'cascade-started', cascadeId: 'two', requestedCascadeId: 'one' })).toThrow(/Two draft selections/);
    expect(saved()).toBeNull();
  });
  it('refuses corrupted native identity ownership without replacing it or creating a mirror', () => {
    const choice = selected(), filename = path.join(directory, 'custom_model_identities.json');
    fs.writeFileSync(filename, '{broken metadata', 'utf8');
    expect(() => host.record(prepared(choice))).toThrow(ProviderNativeSelectionError);
    expect(fs.readFileSync(filename, 'utf8')).toBe('{broken metadata'); expect(saved()).toBeNull();
  });
  it('rejects unknown kinds, unexpected/private fields, invalid selectors and session identifiers', () => {
    for (const value of [null, { kind: 'publish' }, { ...prepared(), apiKey: 'never-forward' },
      { ...prepared(), cascadeId: 'bad\nsession' }, { ...prepared(), selections: { chat: { value: 0 } } },
      { ...prepared(), selections: { chat: { value: 123, modelId: 'private model' } } },
      { ...prepared(), selections: { chat: { value: 123, context: 'private-prompt' } } }])
      expect(() => validateNativeSelectionEvent(value)).toThrow(ProviderNativeSelectionError);
    expect(saved()).toBeNull();
  });
});

function relayFixture(record?: (event: unknown, scopeId: string) => NativeSelectionRecordResult | Promise<NativeSelectionRecordResult>, maximum?: number, lateBridge = false) {
  const observers = new Set<(event: unknown) => unknown>(), hide = new Set<() => void>(), readyListeners = new Set<() => void>();
  const bridge = Object.freeze({ capabilities: { awaitPreparedObservers: true },
    subscribe: vi.fn((callback: (event: unknown) => unknown) => { observers.add(callback); return () => observers.delete(callback); }) });
  const timeout = vi.fn(() => { throw new Error('Readiness must not use timers.'); });
  const interval = vi.fn(() => { throw new Error('Readiness must not poll.'); });
  const realm = createContext({ ...(lateBridge ? {} : { __agyNativeSelectionBridge: bridge }),
    setTimeout: timeout, setInterval: interval,
    addEventListener: (name: string, callback: () => void) => {
      if (name === 'pagehide') hide.add(callback);
      if (name === 'agy-native-selection-ready') readyListeners.add(callback);
    },
    removeEventListener: (name: string, callback: () => void) => {
      if (name === 'pagehide') hide.delete(callback);
      if (name === 'agy-native-selection-ready') readyListeners.delete(callback);
    },
  });
  const calls: string[] = [];
  const runner = vi.fn(async (source: string) => { calls.push(source); return runInContext(source, realm); });
  const owner = { record: vi.fn(record || ((event: unknown, scope: string) => host.record(event, scope))), releaseScope: vi.fn((scope: string) => host.releaseScope(scope)) };
  const errors: Error[] = [];
  const relay = connectNativeSelectionRelay(owner, runner, { scopeId: 'fixture-window', maxPendingEvents: maximum, onError: (error) => errors.push(error) });
  async function emit(event: unknown) { await Promise.all([...observers].map((observer) => Promise.resolve().then(() => observer(event)))); }
  function notifyReady() { for (const listener of [...readyListeners]) listener(); }
  function publishBridge() { realm.__agyNativeSelectionBridge = bridge; notifyReady(); }
  return { realm, calls, runner, owner, errors, relay, emit, observers, hide, bridge, readyListeners, publishBridge, notifyReady, timeout, interval };
}
const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

describe('injected main-world native selection take/ack relay', () => {
  it('waits for a late bridge ready event and subscribes once without polling', async () => {
    const f = relayFixture(undefined, undefined, true);
    let becameReady = false; f.relay.ready.then(() => { becameReady = true; });
    await settle(); expect(becameReady).toBe(false); expect(f.readyListeners.size).toBe(1);
    expect(f.calls).toHaveLength(1); expect(f.observers.size).toBe(0);
    f.notifyReady(); await settle(); expect(becameReady).toBe(false);
    f.publishBridge(); await f.relay.ready;
    expect(f.readyListeners.size).toBe(0); expect(f.bridge.subscribe).toHaveBeenCalledTimes(1);
    f.notifyReady(); f.publishBridge(); await settle();
    expect(f.bridge.subscribe).toHaveBeenCalledTimes(1);
    await f.emit(prepared()); expect(saved()?.selections.chat?.modelRecordId).toBe(REASONER);
    expect(f.timeout).not.toHaveBeenCalled(); expect(f.interval).not.toHaveBeenCalled();
    await f.relay.close(); expect(f.hide.size).toBe(0);
  });
  it.each(['close', 'pagehide'] as const)('cancels a pending ready event on %s and removes all listeners', async (reason) => {
    const f = relayFixture(undefined, undefined, true);
    const cancelled = expect(f.relay.ready).rejects.toThrow('RELAY_CANCELLED');
    await settle(); expect(f.readyListeners.size).toBe(1);
    if (reason === 'close') await f.relay.close();
    else { for (const hide of [...f.hide]) hide(); await f.relay.done; }
    await cancelled;
    expect(f.readyListeners.size).toBe(0); expect(f.hide.size).toBe(0); expect(f.observers.size).toBe(0);
    f.publishBridge(); expect(f.bridge.subscribe).not.toHaveBeenCalled();
    expect(f.owner.releaseScope).toHaveBeenCalledTimes(1); expect(f.errors).toEqual([]);
    expect(f.timeout).not.toHaveBeenCalled(); expect(f.interval).not.toHaveBeenCalled();
  });
  it('can cancel before the injected installation executes and does not reinstall after close', async () => {
    const realm = createContext({}), releaseScope = vi.fn();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    let initial = true;
    const runner = async (source: string) => {
      if (initial) { initial = false; await gate; }
      return runInContext(source, realm);
    };
    const connection = connectNativeSelectionRelay({ record: vi.fn(), releaseScope }, runner);
    const cancelled = expect(connection.ready).rejects.toThrow('RELAY_CANCELLED');
    const closing = connection.close(); await settle();
    expect(Object.getOwnPropertyNames(realm).some((key) => key.startsWith('__agyNativeSelectionRelay_'))).toBe(true);
    release(); await closing; await cancelled;
    expect(Object.getOwnPropertyNames(realm).some((key) => key.startsWith('__agyNativeSelectionRelay_'))).toBe(false);
    expect(releaseScope).toHaveBeenCalledTimes(1);
  });
  it('rejects a late bridge without the required await capability and cleans its readiness listener', async () => {
    const f = relayFixture(undefined, undefined, true);
    const failed = expect(f.relay.ready).rejects.toThrow('BRIDGE_UNAVAILABLE');
    f.realm.__agyNativeSelectionBridge = { capabilities: { awaitPreparedObservers: false }, subscribe: vi.fn() };
    f.notifyReady(); await failed; await f.relay.done;
    expect(f.readyListeners.size).toBe(0); expect(f.hide.size).toBe(0); expect(f.observers.size).toBe(0);
    expect(f.errors).toHaveLength(1);
  });
  it('awaits durable host work before the prepared RPC can proceed', async () => {
    let release!: () => void, entered!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const started = new Promise<void>((resolve) => { entered = resolve; });
    const f = relayFixture(async (event, scope) => { entered(); await gate; return host.record(event, scope); });
    await f.relay.ready;
    let rpcSent = false;
    const send = (async () => { await f.emit(prepared()); rpcSent = true; })();
    await started; expect(rpcSent).toBe(false); expect(saved()).toBeNull();
    release(); await send;
    expect(rpcSent).toBe(true); expect(saved()?.selections.chat?.modelRecordId).toBe(REASONER);
    await f.relay.close(); expect(f.owner.releaseScope).toHaveBeenCalledWith('fixture-window');
  });
  it('rejects the prepared send after persistence failure without exposing private error text', async () => {
    const f = relayFixture(() => { throw new Error('private-provider-key-path'); }); await f.relay.ready;
    await expect(f.emit(prepared())).rejects.toThrow('NATIVE_SELECTION_HOST_REJECTED');
    expect(saved()).toBeNull(); expect(JSON.stringify(f.errors.map((error) => error.message))).not.toContain('private-provider-key-path');
    await f.relay.close();
  });
  it('exposes no publish or arbitrary invocation capability and keeps one long pending take', async () => {
    const f = relayFixture(); await f.relay.ready; await settle();
    const namespace = Object.getOwnPropertyNames(f.realm).find((name) => name.startsWith('__agyNativeSelectionRelay_'))!;
    expect(runInContext(`Object.keys(globalThis[${JSON.stringify(namespace)}]).sort()`, f.realm)).toEqual(['ack', 'close', 'take']);
    expect(runInContext(`Object.isFrozen(globalThis[${JSON.stringify(namespace)}])`, f.realm)).toBe(true);
    expect(runInContext(`Object.getOwnPropertyDescriptor(globalThis,${JSON.stringify(namespace)}).enumerable`, f.realm)).toBe(false);
    expect(f.calls.filter((source) => source.endsWith('?.take() ?? null'))).toHaveLength(1);
    await settle(); expect(f.calls.filter((source) => source.endsWith('?.take() ?? null'))).toHaveLength(1);
    expect(() => runInContext(`globalThis[${JSON.stringify(namespace)}].ack('arbitrary',true)`, f.realm)).toThrow('UNKNOWN_ACK');
    await f.relay.close(); expect(f.observers.size).toBe(0);
  });
  it('fails cleanly on pagehide and permits a new renderer relay to install', async () => {
    const f = relayFixture(); await f.relay.ready; for (const hide of [...f.hide]) hide(); await f.relay.done;
    expect(f.observers.size).toBe(0); expect(f.owner.releaseScope).toHaveBeenCalledTimes(1);
    const second = connectNativeSelectionRelay(f.owner, f.runner, { scopeId: 'new-window' });
    await second.ready; await second.close(); expect(f.observers.size).toBe(0);
  });
  it('bounds queued events and rejects overflow instead of dropping an acknowledged generation', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const f = relayFixture(async () => { await gate; return { kind: 'ignored' }; }, 1); await f.relay.ready;
    const first = f.emit(prepared()); await settle();
    await expect(f.emit(prepared())).rejects.toThrow('CAPACITY');
    release(); await first; await f.relay.close();
  });
  it('refuses installation without the verified await-capable bridge', async () => {
    const releaseScope = vi.fn(), errors: Error[] = [];
    const realm = createContext({});
    const connection = connectNativeSelectionRelay({ record: vi.fn(), releaseScope }, async (source) => runInContext(source, realm), { onError: (error) => errors.push(error) });
    await expect(connection.ready).rejects.toThrow('BRIDGE_UNAVAILABLE'); await connection.done;
    expect(releaseScope).toHaveBeenCalledTimes(1); expect(errors).toHaveLength(1);
  });
});
