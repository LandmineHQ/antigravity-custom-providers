import { existsSync, readFileSync } from 'node:fs';
import * as path from 'node:path';
import { runInNewContext } from 'node:vm';
import { describe, expect, it, vi } from 'vitest';
import { extractEmbeddedWebBundle, patchNativeFrontend } from '../../scripts/native-frontend-patch.mjs';
import { patchNativeSelectionFrontend, patchMainSource, NATIVE_SELECTION_PATCH_CAPABILITIES,
  NATIVE_SELECTION_PATCH_MARKER } from '../../scripts/native-selection-patch.mjs';
import { nativeHook, nativeRoleEffortPattern, nativeRoleHook, nativeSideQuestionContracts } from './fixtures/native-frontend';

// Captured native contracts. Fixture execution substitutes services and never executes the official bundle.
const chat = 'p(j3a({conversationId:b,...(c!==void 0&&{fallbackConversationId:c}),model:pa.value,customLabel:pa.isCustom?pa.label:void 0,contextWindow:ha,pick:{atStep:ua?.totalStepsLength||ua?.stepsInSlice.length||0,queuedMessageIds:pxc(ja)}}));P(pa)';
const orch = 'select:ja=>{J||p(GD({conversationId:b,model:ja,...(c!==void 0&&{fallbackConversationId:c})}))}';
const pair = 'var C=v?.getState();C&&C.setPrefValues({orchestratorModel:A,orchestratorExecutorModel:B})';
const mainDefault = 'y=(0,F.useCallback)(A=>{p?(A=A===G.Model.UNSPECIFIED?m?.value??G.Model.UNSPECIFIED:A,r===G.Model.UNSPECIFIED&&n?w(A,n.value):\nv?.getState().setPrefValue("orchestratorModel",A)):v?.getState().setPrefValue("orchestratorModel",A)},[p,m,n,r,w,v])';
const executorDefault = 'z=(0,F.useCallback)(A=>{p?(A=A===G.Model.UNSPECIFIED?n?.value??G.Model.UNSPECIFIED:A,q===G.Model.UNSPECIFIED&&m?w(m.value,A):v?.getState().setPrefValue("orchestratorExecutorModel",A)):v?.getState().setPrefValue("orchestratorExecutorModel",A)},[p,m,n,q,w,v])';
const start = 'startCascade:async t=>{var {signal:v,...w}=t;t=b?.citcWorkspaceDetailsProvider?.getState();return g.startCascade(kc(iia,{...w,citcWorkspaceDetails:t?Object.fromEntries(t.entries()):void 0}),v?{signal:v}:void 0)}';
const prepared = 'pa(await ha(t({...ja,cascadeConfig:na?void 0:ja.cascadeConfig,customAgentSpec:na?void 0:B})));Q?.onDidSendChatMessage({cascadeId:ja.cascadeId})';
const fixtureSource = `
${nativeRoleEffortPattern}${nativeRoleHook}${nativeHook}
${nativeSideQuestionContracts}
function discovery(b){return b.getAvailableModels(kc(Qha,{forceRefresh:!0}))}
function ssb(a,b){var c=new Ph(!1),d=new Ph(!1),f=lsb(a),g=jsb({});return{${start}}}
function pickChat(pa,b,c){const p=dispatch,j3a=makeAction,ha=undefined,ua={stepsInSlice:[]},ja={},P=afterPick;${chat}}
function pickOrchestrator(b,c,J=false){const p=dispatch,GD=makeAction,w=modelOptions,x={cascadeModelConfigData:{groupedModels}};return{${orch}}}
function defaults(){const v={getState:()=>preferences},k=modelOptions,l=modelOptions,c=groupedModels,p=false,r=0,q=0,m=modelOptions[0],n=modelOptions[1];var w=(0,F.useCallback)((A,B)=>{${pair}},[v]),${mainDefault},${executorDefault};return{main:y,executor:z,pair:w}}
async function send(ja,q,na=false,m=true,K){const pa=v=>v,ha=v=>v,t=sendRPC,Q={onDidSendChatMessage:afterSend},B={marker:'native-spec'},z={getState:()=>state};${prepared}}
function contractGuard(){var n,b,k,m;var q=qX(n??b,k);var {singleAgentPlanModel:K}=uSc(n??b,{orchestratorModels:m,fallbackConversationId:k});return q}
function xcc(a){return a!==void 0&&a.executionModel===void 0?a.planModel:void 0}
function nativeRoleCollapse(a,c){return a===c?{planModel:a}:{planModel:a,executionModel:c}}
globalThis.hooks={pickChat,pickOrchestrator,defaults,send,start:req=>ssb(null,null).startCascade(req),sideStart:sideQuestionFactory,helpReply:mid,commitStart:parent=>Kwc({parentConversationId:parent,trajectoryType:L.CortexTrajectoryType.COMMIT_MESSAGE_GENERATION}).start};
`;
function fixture() {
  const events: any[] = [], calls: string[] = [];
  const modelOptions = [
    { value: 1400, modelId: 'custom-fixture-low' },
    { value: 1401, modelId: 'custom-fixture-high' },
    { value: 1402, modelId: 'custom-fixture-off' },
    { value: 1403, modelId: 'custom-fixture-minimal' },
    { value: 300, modelId: 'gemini-native-google' },
  ];
  const groupedModels = { 'custom-fixture': { supportedThinkingLevels: [
    { thinkingSuffix: 'low' }, { thinkingSuffix: 'high' }, { thinkingSuffix: 'off' }, { thinkingSuffix: 'minimal' },
  ] } };
  const state = { modelOptions, userStatus: { cascadeModelConfigData: { groupedModels } } };
  const dispatch = vi.fn(() => { calls.push('dispatch'); });
  const startRPC = vi.fn(async () => ({ cascadeId: 'actual-cascade' }));
  const sendRPC = vi.fn(async () => { calls.push('rpc'); });
  const sideStartRPC = vi.fn(async (value: { cascadeId: string }) => { calls.push('fork-start'); return { cascadeId: value.cascadeId }; });
  const sideSendRPC = vi.fn(async () => { calls.push('side-rpc'); });
  const preferences = { setPrefValue: vi.fn(), setPrefValues: vi.fn() };
  const readyEvents: Array<{ type: string; bridgePublished: boolean; detail: unknown }> = [];
  const context: any = { modelOptions, groupedModels, state, x: state.userStatus,
    Event: class { constructor(readonly type: string) {} },
    dispatchEvent: (event: { type: string; detail?: unknown }) => {
      readyEvents.push({ type: event.type, bridgePublished: !!context.__agyNativeSelectionBridge, detail: event.detail }); return true;
    },
    dispatch, makeAction: (value: unknown) => value, pxc: () => [], afterPick: vi.fn(), afterSend: vi.fn(),
    sendRPC, preferences, Ph: class {}, lsb: (value: unknown) => value, jsb: () => ({ startCascade: startRPC }),
    F: { useCallback: (value: unknown) => value }, G: { Model: { UNSPECIFIED: 0 } },
    L: { CortexTrajectoryType: { SIDE_QUESTION: 2, COMMIT_MESSAGE_GENERATION: 3 }, CortexTrajectorySource: { CASCADE_CLIENT: 1 } },
    Ff: { BaseTrajectoryIdentifierSchema: {} }, RN: () => 'actual-side-cascade',
    iC: () => ({ startCascade: sideStartRPC, sendUserCascadeMessage: sideSendRPC }), Hl: () => dispatch, Gl: () => ({ getState: () => state }),
    xO: (value: unknown) => value, helpService: { sendUserCascadeMessage: sideSendRPC }, helpCustomAgentSpec: { retained: true },
    kc: (_schema: unknown, value: unknown) => value, iia: {}, ID: (value: any) => value.modelOptions,
    WW: (option: any) => option?.orchestratorNative === true,
  };
  runInNewContext(patchNativeSelectionFrontend(fixtureSource), context);
  const bridge = context.__agyNativeSelectionBridge;
  bridge.subscribe((event: any) => { events.push(event); calls.push(event.kind); });
  return { context, bridge, events, calls, modelOptions, state, dispatch, startRPC, sendRPC, sideStartRPC, sideSendRPC, preferences, readyEvents };
}
const request = (planModel = 1400, executionModel?: number) => ({ cascadeId: 'session-one', clientMessageId: 'message-one',
  items: [{ text: 'private prompt must stay private' }], apiKey: 'never expose', cascadeConfig: { plannerConfig: {
    planModel, ...(executionModel === undefined ? {} : { planExecuteConfig: { executionModel } }),
  } } });

describe('verified native selection boundary', () => {
  it('only parses source and returns a new string without executing the app', () => {
    const result = patchMainSource(`throw Error('must not run');\n${fixtureSource}`);
    expect(result).toContain(NATIVE_SELECTION_PATCH_MARKER);
    expect(() => new Function(result)).not.toThrow();
    expect(fixtureSource).not.toContain(NATIVE_SELECTION_PATCH_MARKER);
  });
  it('composes with the controlled native effort-role patch in either order on the authored fixture', () => {
    for (const patched of [
      patchNativeSelectionFrontend(patchNativeFrontend(fixtureSource)),
      patchNativeFrontend(patchNativeSelectionFrontend(fixtureSource)),
    ]) {
      expect(patched).toContain('const C$b=/-(off|minimal|low|medium|high|xhigh|max)$/;');
      expect(patched).toContain(NATIVE_SELECTION_PATCH_MARKER);
      expect(() => new Function(patched)).not.toThrow();
    }
  });
  it('exposes a frozen subscribe-only bridge with honest unresolved capabilities', () => {
    const f = fixture();
    expect(Object.keys(f.bridge).sort()).toEqual(['capabilities', 'subscribe']);
    expect(f.bridge.capabilities).toEqual(NATIVE_SELECTION_PATCH_CAPABILITIES);
    expect(f.bridge.capabilities.cloudCodeSessionCorrelation).toBe(false);
    expect(f.bridge.capabilities.sideQuestionPreparedGeneration).toBe(true);
    expect(f.bridge.capabilities.sideQuestionHelpPreparedGeneration).toBe(true);
    expect(Object.isFrozen(f.bridge)).toBe(true);
    expect(Object.getOwnPropertyDescriptor(f.context, '__agyNativeSelectionBridge')).toMatchObject({ enumerable: false, writable: false, configurable: false });
    expect(() => f.bridge.subscribe(null)).toThrow();
  });
  it('announces readiness once after publication with a payload-free DOM event', () => {
    const f = fixture();
    expect(f.readyEvents).toEqual([{ type: 'agy-native-selection-ready', bridgePublished: true, detail: undefined }]);
    expect(f.events).toEqual([]);
    expect(f.sendRPC).not.toHaveBeenCalled();
  });
  it('reports exact chat picker selector and conversation after the native dispatch', () => {
    const f = fixture(); f.context.hooks.pickChat(f.modelOptions[1], 'conversation-one');
    expect(f.events).toEqual([{ kind: 'model-picked', role: 'chat', conversationId: 'conversation-one',
      selection: { value: 1401, modelId: 'custom-fixture-high', effort: 'high' } }]);
    expect(f.calls).toEqual(['dispatch', 'model-picked']);
  });
  it('retains declared off and minimal effort names without label parsing', () => {
    const f = fixture();
    for (const option of f.modelOptions.slice(2, 4)) f.context.hooks.pickChat(option, 'conversation-one');
    expect(f.events.map((event) => event.selection.effort)).toEqual(['off', 'minimal']);
    f.context.hooks.pickChat({ value: 1408, modelId: 'undeclared-high', label: 'Guess (High)' }, 'conversation-one');
    expect(f.events.at(-1).selection).toEqual({ value: 1408, modelId: 'undeclared-high' });
  });
  it('does not invent a session for a pre-conversation or fallback draft picker', () => {
    const f = fixture(); f.context.hooks.pickChat(f.modelOptions[0]);
    expect(f.events[0]).not.toHaveProperty('conversationId');
    expect(f.events[0]).not.toHaveProperty('cascadeId');
    f.context.hooks.pickChat(f.modelOptions[1], 'draft-scope', 'parent-conversation');
    expect(f.events[1]).toMatchObject({ conversationId: 'draft-scope', fallbackConversationId: 'parent-conversation' });
    expect(f.events[1]).not.toHaveProperty('cascadeId');
  });
  it('observes independent per-conversation orchestrator picks and respects native picker locking', () => {
    const f = fixture(); f.context.hooks.pickOrchestrator('conversation-one').select(1400);
    expect(f.events).toEqual([{ kind: 'model-picked', role: 'orchestrator', conversationId: 'conversation-one',
      selection: { value: 1400, modelId: 'custom-fixture-low', effort: 'low' } }]);
    f.context.hooks.pickOrchestrator('conversation-one', undefined, true).select(1401);
    expect(f.events).toHaveLength(1); expect(f.dispatch).toHaveBeenCalledTimes(1);
  });
  it('observes executor defaults separately without attaching them to existing sessions', () => {
    const f = fixture(), defaults = f.context.hooks.defaults();
    defaults.executor(1403); defaults.main(1401); defaults.pair(1400, 1402);
    expect(f.events.map((event) => event.kind)).toEqual(['default-model-picked', 'default-model-picked', 'defaults-picked']);
    expect(f.events[0]).toMatchObject({ role: 'executor', selection: { value: 1403, effort: 'minimal' } });
    expect(f.events[2].selections.executor).toMatchObject({ value: 1402, effort: 'off' });
    for (const event of f.events) expect(event).not.toHaveProperty('cascadeId');
    expect(f.preferences.setPrefValue).toHaveBeenCalledWith('orchestratorExecutorModel', 1403);
  });
  it('uses the actual StartCascade response ID instead of assuming the requested ID was retained', async () => {
    const f = fixture(); const input = { cascadeId: 'requested-cascade', requestedModel: 1401 };
    await expect(f.context.hooks.start(input)).resolves.toEqual({ cascadeId: 'actual-cascade' });
    expect(f.startRPC.mock.calls[0][0]).toMatchObject(input);
    expect(f.events).toEqual([{ kind: 'cascade-started', cascadeId: 'actual-cascade', requestedCascadeId: 'requested-cascade', selection: { value: 1401 } }]);
  });
  it('emits no successful cascade binding after a failed StartCascade', async () => {
    const f = fixture(); f.startRPC.mockRejectedValueOnce(new Error('fixture start failure'));
    await expect(f.context.hooks.start({ cascadeId: 'request' })).rejects.toThrow('fixture start failure');
    expect(f.events).toEqual([]);
  });
  it('publishes actual per-session planner and executor selectors before the generation RPC', async () => {
    const f = fixture(); await f.context.hooks.send(request(1401, 1403), { value: 400, modelId: 'native-coordinator', orchestratorNative: true });
    expect(f.events).toEqual([{ kind: 'generation-prepared', cascadeId: 'session-one', clientMessageId: 'message-one', mode: 'orchestrator',
      selections: { chat: { value: 400, modelId: 'native-coordinator' },
        orchestrator: { value: 1401, modelId: 'custom-fixture-high', effort: 'high' },
        executor: { value: 1403, modelId: 'custom-fixture-minimal', effort: 'minimal' } },
      configuredModels: { planModel: 1401, executionModel: 1403 } }]);
    expect(f.calls).toEqual(['generation-prepared', 'rpc']);
    expect(JSON.stringify(f.events)).not.toContain('private prompt'); expect(JSON.stringify(f.events)).not.toContain('never expose');
  });
  it('only expands equal native role collapse when the explicit singleAgentPlanModel witness matches', async () => {
    const f = fixture(), logical = { value: 400, orchestratorNative: true };
    await f.context.hooks.send(request(1400), logical, false, true, 1400);
    expect(f.events[0]).toMatchObject({ executorInheritedPlanner: true, selections: {
      orchestrator: { value: 1400 }, executor: { value: 1400 } } });
    await f.context.hooks.send(request(1400), logical);
    expect(f.events[1].selections).toEqual({ chat: { value: 400 } });
    expect(f.events[1]).not.toHaveProperty('executorInheritedPlanner');
  });
  it('keeps inherited configuration unresolved instead of substituting current settings', async () => {
    const f = fixture(); await f.context.hooks.send(request(1400, 1401), { value: 400, orchestratorNative: true }, true);
    expect(f.events[0]).toMatchObject({ mode: 'inherited', selections: { chat: { value: 400 } }, configuredModels: {} });
    expect(f.sendRPC.mock.calls[0][0].cascadeConfig).toBeUndefined();
  });
  it('reports an explicitly selected native Google model without changing the original request', async () => {
    const f = fixture(), req = request(300), original = structuredClone(req);
    f.context.hooks.pickChat(f.modelOptions[4], 'session-one');
    await f.context.hooks.send(req, f.modelOptions[4]);
    expect(f.events[0].selection).toEqual({ value: 300, modelId: 'gemini-native-google' });
    expect(f.events[1]).toMatchObject({ mode: 'chat', selections: { chat: { value: 300, modelId: 'gemini-native-google' } } });
    expect(req).toEqual(original); expect(f.sendRPC.mock.calls[0][0].cascadeConfig).toEqual(original.cascadeConfig);
  });
  it('awaits host acknowledgement before sending and propagates persistence failures', async () => {
    const f = fixture(); let release!: () => void;
    const unsubscribe = f.bridge.subscribe((event: any) => event.kind === 'generation-prepared' ? new Promise<void>((resolve) => { release = resolve; }) : undefined);
    const pending = f.context.hooks.send(request(), f.modelOptions[0]);
    await Promise.resolve(); await Promise.resolve(); expect(f.sendRPC).not.toHaveBeenCalled();
    release(); await pending; expect(f.sendRPC).toHaveBeenCalledTimes(1); unsubscribe();
    f.bridge.subscribe(() => { throw new Error('mirror save failed'); });
    await expect(f.context.hooks.send(request(), f.modelOptions[0])).rejects.toThrow('mirror save failed');
    expect(f.sendRPC).toHaveBeenCalledTimes(1);
  });
  it('prepares the exact side-question fork selector in its actual child scope without exposing the parent or content', async () => {
    const f = fixture(), config = request(1401).cascadeConfig, items = [{ text: 'private-side-question' }];
    const original = structuredClone(config);
    await f.context.hooks.sideStart('main-parent')({ initialItems: items, cascadeConfig: config, customAgentSpec: { keep: true } });
    expect(f.events).toEqual([{ kind: 'side-question-prepared', cascadeId: 'actual-side-cascade', inherited: false,
      selection: { value: 1401, modelId: 'custom-fixture-high', effort: 'high' }, configuredModel: 1401 }]);
    expect(f.calls).toEqual(['fork-start', 'side-question-prepared', 'side-rpc']);
    expect(f.sideStartRPC.mock.calls[0][0]).toMatchObject({ cascadeId: 'actual-side-cascade', baseTrajectoryIdentifier: { identifier: { value: 'main-parent' } } });
    expect((f.sideSendRPC.mock.calls[0] as unknown[])[0]).toMatchObject({ cascadeId: 'actual-side-cascade', cascadeConfig: original, items, customAgentSpec: { keep: true } });
    expect(config).toEqual(original);
    expect(JSON.stringify(f.events)).not.toMatch(/main-parent|private-side-question|customAgentSpec/);
  });
  it.each([undefined, {}, { cascadeId: '' }, { cascadeId: 'a-different-start-id' }])(
    'keeps an unconfirmed StartCascade response inherited without inventing a child binding (%j)', async (response) => {
      const f = fixture(); f.sideStartRPC.mockResolvedValueOnce(response as never);
      await f.context.hooks.sideStart('parent')({ cascadeConfig: request(1401).cascadeConfig });
      expect(f.events).toEqual([{ kind: 'side-question-prepared', cascadeId: 'actual-side-cascade', inherited: true }]);
      expect(f.sideSendRPC).toHaveBeenCalledTimes(1);
    });
  it.each([undefined, {}, { plannerConfig: { planModel: 0 } }, { plannerConfig: { planModel: '1400' } },
    { plannerConfig: { planModel: 1400, planExecuteConfig: { executionModel: 1401 } } },
    { plannerConfig: { planModel: 1400, planExecuteConfig: { executionModel: 1400 } } }])(
    'does not guess the chat role for inherited, malformed, or multi-role side-question config (%j)', async (config) => {
      const f = fixture(); await f.context.hooks.sideStart('parent')({ cascadeConfig: config });
      expect(f.events).toEqual([{ kind: 'side-question-prepared', cascadeId: 'actual-side-cascade', inherited: true }]);
    });
  it('awaits the side-question host acknowledgement and blocks its RPC when persistence rejects', async () => {
    const f = fixture(); let release!: () => void;
    const unsubscribe = f.bridge.subscribe((event: any) => event.kind === 'side-question-prepared'
      ? new Promise<void>((resolve) => { release = resolve; }) : undefined);
    const pending = f.context.hooks.sideStart('parent')({ cascadeConfig: request(1400).cascadeConfig });
    await vi.waitFor(() => expect(release).toBeTypeOf('function'));
    expect(f.sideSendRPC).not.toHaveBeenCalled(); release(); await pending; unsubscribe();
    f.bridge.subscribe((event: any) => { if (event.kind === 'side-question-prepared') throw new Error('child snapshot rejected'); });
    await expect(f.context.hooks.sideStart('parent')({ cascadeConfig: request(1401).cascadeConfig })).rejects.toThrow('child snapshot rejected');
    expect(f.sideSendRPC).toHaveBeenCalledTimes(1);
  });
  it('lets the host reject an unconfirmed side-question binding while retaining official observer-free behavior', async () => {
    const f = fixture(); f.sideStartRPC.mockResolvedValue({ cascadeId: '' });
    f.bridge.subscribe((event: any) => { if (event.kind === 'side-question-prepared' && event.inherited) throw new Error('unwitnessed provider child'); });
    await expect(f.context.hooks.sideStart('parent')({ cascadeConfig: request(1400).cascadeConfig })).rejects.toThrow('unwitnessed provider child');
    expect(f.sideSendRPC).not.toHaveBeenCalled();
  });
  it('does not observe side-question preparation or alter commit-message fork sends', async () => {
    const f = fixture(); f.sideStartRPC.mockResolvedValue({ cascadeId: '' });
    await f.context.hooks.commitStart('parent')({ cascadeConfig: request(1400).cascadeConfig });
    expect(f.events).toEqual([]); expect(f.sideSendRPC).toHaveBeenCalledTimes(1);
  });
  it('emits no side-question preparation or send after a failed fork start', async () => {
    const f = fixture(); f.sideStartRPC.mockRejectedValue(new Error('fork start failed'));
    await expect(f.context.hooks.sideStart('parent')({ cascadeConfig: request(1400).cascadeConfig })).rejects.toThrow('fork start failed');
    expect(f.events).toEqual([]); expect(f.sideSendRPC).not.toHaveBeenCalled();
  });
  it('prepares direct help replies with the actual child ID and exact configured selector', async () => {
    const f = fixture(), config = request(1402).cascadeConfig;
    await f.context.hooks.helpReply({ parentCascadeId: 'main-parent', cascadeId: 'existing-help-child' })(config, 'private-help-reply');
    expect(f.events).toEqual([{ kind: 'side-question-prepared', cascadeId: 'existing-help-child', inherited: false,
      selection: { value: 1402, modelId: 'custom-fixture-off', effort: 'off' }, configuredModel: 1402 }]);
    expect((f.sideSendRPC.mock.calls[0] as unknown[])[0]).toMatchObject({ cascadeId: 'existing-help-child', cascadeConfig: config,
      items: [{ chunk: { case: 'text', value: 'private-help-reply' } }], customAgentSpec: { retained: true } });
    expect(JSON.stringify(f.events)).not.toMatch(/main-parent|private-help-reply/);
  });
  it('awaits help reply persistence and leaves a missing planner selector unresolved', async () => {
    const f = fixture(); let release!: () => void;
    f.bridge.subscribe((event: any) => event.kind === 'side-question-prepared'
      ? new Promise<void>((resolve) => { release = resolve; }) : undefined);
    const pending = f.context.hooks.helpReply({ parentCascadeId: 'parent', cascadeId: 'child' })({}, 'reply');
    await vi.waitFor(() => expect(release).toBeTypeOf('function'));
    expect(f.events).toEqual([{ kind: 'side-question-prepared', cascadeId: 'child', inherited: true }]);
    expect(f.sideSendRPC).not.toHaveBeenCalled(); release(); await pending;
  });
  it('fails closed when a side-question contract anchor drifts, disappears or is duplicated', () => {
    for (const source of [fixtureSource.replace('J(await H(xO(N,A)))', 'J(await N)'),
      fixtureSource.replace('source:q??L.CortexTrajectorySource.CASCADE_CLIENT', 'source:q'),
      fixtureSource.replace('cascadeConfig:m,customAgentSpec:p,signal:A', 'cascadeConfig:m,signal:A'),
      fixtureSource.replace('cascadeConfig:A,customAgentSpec:m', 'cascadeConfig:A'),
      fixtureSource + ';async function duplicated(){J(await H(xO(N,A)))}'])
      expect(() => patchNativeSelectionFrontend(source)).toThrow('UNSUPPORTED_NATIVE_SELECTION_FRONTEND');
  });
  it('does not undo native UI picks if an observer throws and supports unsubscribing', () => {
    const f = fixture(); const listener = vi.fn(() => { throw new Error('observer failed'); });
    const unsubscribe = f.bridge.subscribe(listener);
    expect(() => f.context.hooks.pickChat(f.modelOptions[0], 'one')).not.toThrow();
    expect(f.dispatch).toHaveBeenCalledTimes(1); unsubscribe();
    f.context.hooks.pickChat(f.modelOptions[1], 'two'); expect(listener).toHaveBeenCalledTimes(1);
  });
  it('fails before dispatch if a prepared request has no real cascade identifier', async () => {
    const f = fixture(); await expect(f.context.hooks.send({ cascadeConfig: {} }, f.modelOptions[0])).rejects.toThrow('CASCADE_ID_UNAVAILABLE');
    expect(f.sendRPC).not.toHaveBeenCalled();
  });
  it('fails closed on drift, duplicate anchors, invalid source, and repeat installation', () => {
    for (const source of ['', 'function unrelated(){}', fixtureSource.replace('queuedMessageIds:pxc(ja)', 'queuedMessageIds:[]'), fixtureSource + `\nfunction duplicate(pa,b,c){${chat}}`])
      expect(() => patchNativeSelectionFrontend(source)).toThrow('UNSUPPORTED_NATIVE_SELECTION_FRONTEND');
    expect(() => patchNativeSelectionFrontend(patchNativeSelectionFrontend(fixtureSource))).toThrow('already present');
    expect(() => patchNativeSelectionFrontend(fixtureSource + '\nfunction invalid(')).toThrow('input is not valid');
  });
});
const installed = process.env.ANTIGRAVITY_NATIVE_FRONTEND_BINARY || path.join(process.env.LOCALAPPDATA || '', 'Programs', 'antigravity', 'resources', 'bin', 'language_server.exe');
it.skipIf(!existsSync(installed))('composes with the refresh patch on the actual installed frontend entirely in memory', () => {
  const source = extractEmbeddedWebBundle(readFileSync(installed)).get('main.js')!.toString('utf8');
  const patched = patchNativeSelectionFrontend(patchNativeFrontend(source));
  expect(patched).toContain(NATIVE_SELECTION_PATCH_MARKER);
  expect(() => new Function(patched)).not.toThrow();
  expect(() => new Function(patchNativeFrontend(patchNativeSelectionFrontend(source)))).not.toThrow();
}, 30_000);
