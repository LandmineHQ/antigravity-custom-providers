/** Pure, version-specific selection observation for the verified LS 2.37 frontend. */
export const NATIVE_SELECTION_PATCH_MARKER = '/* agy-native-selection-bridge:2.37:v1 */';
export const NATIVE_SELECTION_PATCH_CAPABILITIES = Object.freeze({
  modelPicker: true,
  orchestratorPicker: true,
  executorDefaultsPicker: true,
  cascadeStarted: true,
  preparedConversationGeneration: true,
  awaitPreparedObservers: true,
  sideQuestionPreparedGeneration: true,
  sideQuestionHelpPreparedGeneration: true,
  cloudCodeSessionCorrelation: false,
});

const INSTALL = 'function ssb(a,b){var c=new Ph(!1),d=new Ph(!1),f=lsb(a),g=jsb(';
const CHAT = 'p(j3a({conversationId:b,...(c!==void 0&&{fallbackConversationId:c}),model:pa.value,customLabel:pa.isCustom?pa.label:void 0,contextWindow:ha,pick:{atStep:ua?.totalStepsLength||ua?.stepsInSlice.length||0,queuedMessageIds:pxc(ja)}}));P(pa)';
const ORCHESTRATOR = 'select:ja=>{J||p(GD({conversationId:b,model:ja,...(c!==void 0&&{fallbackConversationId:c})}))}';
const DEFAULT_PAIR = 'var C=v?.getState();C&&C.setPrefValues({orchestratorModel:A,orchestratorExecutorModel:B})';
const DEFAULT_ORCHESTRATOR = 'y=(0,F.useCallback)(A=>{p?(A=A===G.Model.UNSPECIFIED?m?.value??G.Model.UNSPECIFIED:A,r===G.Model.UNSPECIFIED&&n?w(A,n.value):\nv?.getState().setPrefValue("orchestratorModel",A)):v?.getState().setPrefValue("orchestratorModel",A)},[p,m,n,r,w,v])';
const DEFAULT_EXECUTOR = 'z=(0,F.useCallback)(A=>{p?(A=A===G.Model.UNSPECIFIED?n?.value??G.Model.UNSPECIFIED:A,q===G.Model.UNSPECIFIED&&m?w(m.value,A):v?.getState().setPrefValue("orchestratorExecutorModel",A)):v?.getState().setPrefValue("orchestratorExecutorModel",A)},[p,m,n,q,w,v])';
const START = 'startCascade:async t=>{var {signal:v,...w}=t;t=b?.citcWorkspaceDetailsProvider?.getState();return g.startCascade(kc(iia,{...w,citcWorkspaceDetails:t?Object.fromEntries(t.entries()):void 0}),v?{signal:v}:void 0)}';
const PREPARED = 'pa(await ha(t({...ja,cascadeConfig:na?void 0:ja.cascadeConfig,customAgentSpec:na?void 0:B})));Q?.onDidSendChatMessage({cascadeId:ja.cascadeId})';
const FORK_CREATE = 'let N=d.startCascade({cascadeId:y,trajectoryType:c,source:q??L.CortexTrajectorySource.CASCADE_CLIENT,baseTrajectoryIdentifier:kc(Ff.BaseTrajectoryIdentifierSchema,\n{identifier:{case:"cascadeId",value:b}}),agentScriptItem:n,signal:A})';
const FORK_START = 'J(await H(xO(N,A)))';
const FORK_SEND = 'J(await H(xO(d.sendUserCascadeMessage({cascadeId:y,items:k,media:l,cascadeConfig:m,customAgentSpec:p,signal:A}),A)))';
const SIDE_HELP = 'y(await x(h.sendUserCascadeMessage({cascadeId:b,items:[kc(G.TextOrScopeItemSchema,{chunk:{case:"text",value:z}})],cascadeConfig:A,customAgentSpec:m})))';
const GUARDS = [
  'function Kwc(a){var b=a.parentConversationId,c=a.trajectoryType,d=iC(),f=Hl(),g=Gl();',
  '{start:E}=Kwc({parentConversationId:a,trajectoryType:L.CortexTrajectoryType.SIDE_QUESTION})',
  'function mid({parentCascadeId:a,cascadeId:b,disabled:c,onMinimize:d,onSendHelpReply:f})',
  'F.createElement(mid,{key:g.cascadeId,parentCascadeId:a,cascadeId:g.cascadeId,disabled:R,onMinimize:A,onSendHelpReply:d})',
  'q=qX(n??b,k)',
  'singleAgentPlanModel:K}=uSc(n??b,{orchestratorModels:m,fallbackConversationId:k})',
  'function xcc(a){return a!==void 0&&a.executionModel===void 0?a.planModel:void 0}',
  'return a===c?{planModel:a}:{planModel:a,executionModel:c}',
];

function unsupported(reason) {
  throw Object.assign(new Error(`UNSUPPORTED_NATIVE_SELECTION_FRONTEND: ${reason}`), { code: 'UNSUPPORTED_NATIVE_SELECTION_FRONTEND' });
}
function unique(source, value, label) {
  const offset = source.indexOf(value);
  if (offset < 0 || source.indexOf(value, offset + value.length) >= 0) unsupported(`expected exactly one ${label}`);
  return offset;
}
function parse(source, label) {
  try { new Function(source); } catch { unsupported(`${label} is not valid classic JavaScript`); }
}

/** Serialized into the vendor closure; it neither knows nor exposes transports, credentials, or core services. */
function selectionRuntime() {
  const listeners = new Set();
  const text = (value) => typeof value === 'string' && value.length > 0 && value.length <= 512 ? value : undefined;
  function selector(option, groups) {
    const value = option?.value;
    if (typeof value !== 'string' && (typeof value !== 'number' || !Number.isSafeInteger(value))) return undefined;
    if (typeof value === 'string' && !text(value)) return undefined;
    const modelId = text(option?.modelId);
    const result = { value, ...(modelId ? { modelId } : {}) };
    // Effort is taken only from declared native family metadata, never inferred from labels or suffix guesses.
    if (modelId && groups && typeof groups === 'object') {
      for (const [familyId, group] of Object.entries(groups)) {
        if (!group || typeof group !== 'object' || !Array.isArray(group.supportedThinkingLevels)) continue;
        for (const level of group.supportedThinkingLevels) {
          const suffix = text(level?.thinkingSuffix);
          if (suffix && modelId === `${familyId}-${suffix}`) return Object.freeze({ ...result, effort: suffix });
        }
      }
    }
    return Object.freeze(result);
  }
  function scope(conversationId, fallbackConversationId) {
    return { ...(text(conversationId) ? { conversationId } : {}),
      ...(text(fallbackConversationId) ? { fallbackConversationId } : {}) };
  }
  function observe(event) {
    Object.freeze(event);
    for (const listener of [...listeners]) {
      // Selection callbacks have already committed native state; observers cannot undo the native UI choice.
      try { Promise.resolve(listener(event)).catch(() => {}); } catch { /* RPC preparation is the acknowledgement boundary. */ }
    }
  }
  async function prepare(request, logicalOption, inherited, orchestratorMode, collapsedPlanner, options, groups) {
    const cascadeId = text(request?.cascadeId);
    if (!cascadeId) throw new Error('NATIVE_SELECTION_CASCADE_ID_UNAVAILABLE');
    const planner = !inherited ? request?.cascadeConfig?.plannerConfig : undefined;
    const planModel = planner?.planModel;
    const executionModel = planner?.planExecuteConfig?.executionModel;
    const valid = (value) => typeof value === 'number' && Number.isSafeInteger(value) && value !== 0;
    const fromValue = (value) => selector(options?.find((option) => option.value === value) || { value }, groups);
    const selections = {};
    const chat = selector(logicalOption, groups);
    if (chat) selections.chat = chat;
    let executorInheritedPlanner = false;
    // Native ycc collapses equal explicitly selected roles into planModel; xcc exposes exactly that case.
    if (!inherited && orchestratorMode && valid(planModel) && (valid(executionModel) || collapsedPlanner === planModel)) {
      selections.orchestrator = fromValue(planModel);
      selections.executor = fromValue(valid(executionModel) ? executionModel : planModel);
      executorInheritedPlanner = !valid(executionModel);
    }
    const event = Object.freeze({ kind: 'generation-prepared', cascadeId,
      ...(text(request?.clientMessageId) ? { clientMessageId: request.clientMessageId } : {}),
      mode: inherited ? 'inherited' : orchestratorMode ? 'orchestrator' : 'chat',
      selections: Object.freeze(selections), configuredModels: Object.freeze({
        ...(valid(planModel) ? { planModel } : {}), ...(valid(executionModel) ? { executionModel } : {}),
      }), ...(executorInheritedPlanner ? { executorInheritedPlanner: true } : {}),
    });
    // The trusted host adapter can persist role mirrors before the original generation RPC is dispatched.
    await Promise.all([...listeners].map((listener) => Promise.resolve().then(() => listener(event))));
  }
  async function prepareSideQuestion(cascadeId, startResponse, config, options, groups) {
    // Kwc sends the requested fork ID. Only the start response may confirm that same actual ID.
    // Unconfirmed native starts remain inherited, preserving official/legacy behavior without inventing a binding.
    if (!text(cascadeId)) throw new Error('NATIVE_SELECTION_CASCADE_ID_UNAVAILABLE');
    return prepareSideQuestionModel(cascadeId, config, options, groups, text(startResponse?.cascadeId) === cascadeId);
  }
  async function prepareSideQuestionReply(cascadeId, config, options, groups) {
    // The side-question reply component sends directly to its existing child ID, not the config's parent scope.
    return prepareSideQuestionModel(cascadeId, config, options, groups, true);
  }
  async function prepareSideQuestionModel(cascadeId, config, options, groups, confirmed) {
    if (!text(cascadeId)) throw new Error('NATIVE_SELECTION_CASCADE_ID_UNAVAILABLE');
    const planner = config?.plannerConfig;
    const planModel = planner?.planModel;
    const executionModel = planner?.planExecuteConfig?.executionModel;
    const valid = (value) => typeof value === 'number' && Number.isSafeInteger(value) && value !== 0;
    // A separate executor or malformed/inherited planner cannot be classified as a chat selection.
    const inherited = !confirmed || !valid(planModel) || (executionModel !== undefined && executionModel !== 0);
    const selection = inherited ? undefined : selector(options?.find((option) => option.value === planModel) || { value: planModel }, groups);
    const event = Object.freeze({ kind: 'side-question-prepared', cascadeId, inherited,
      ...(selection ? { selection, configuredModel: planModel } : {}),
    });
    await Promise.all([...listeners].map((listener) => Promise.resolve().then(() => listener(event))));
  }
  const capabilities = Object.freeze({ modelPicker: true, orchestratorPicker: true, executorDefaultsPicker: true,
    cascadeStarted: true, preparedConversationGeneration: true, awaitPreparedObservers: true,
    sideQuestionPreparedGeneration: true, sideQuestionHelpPreparedGeneration: true, cloudCodeSessionCorrelation: false });
  const bridge = Object.freeze({ capabilities, subscribe(listener) {
    if (typeof listener !== 'function') throw new TypeError('A native selection observer function is required.');
    listeners.add(listener);
    return () => listeners.delete(listener);
  } });
  return { bridge, observe, prepare, prepareSideQuestion, prepareSideQuestionReply, selector, scope };
}

/** Transform without executing the app; every contract anchor must occur exactly once. */
export function patchNativeSelectionFrontend(source) {
  if (typeof source !== 'string' || !source) unsupported('expected a nonempty source string');
  if (source.includes(NATIVE_SELECTION_PATCH_MARKER) || source.includes('__agyNativeSelectionBridge')) unsupported('selection bridge is already present');
  const anchors = [INSTALL, CHAT, ORCHESTRATOR, DEFAULT_PAIR, DEFAULT_ORCHESTRATOR, DEFAULT_EXECUTOR, START, PREPARED, FORK_CREATE, FORK_START, FORK_SEND, SIDE_HELP, ...GUARDS];
  anchors.forEach((anchor, index) => unique(source, anchor, `selection contract anchor ${index + 1}`));
  parse(source, 'input');
  const installation = `${NATIVE_SELECTION_PATCH_MARKER}\nconst __agyNativeSelectionRuntime=(${selectionRuntime.toString()})();\nObject.defineProperty(globalThis,"__agyNativeSelectionBridge",{configurable:false,enumerable:false,writable:false,value:__agyNativeSelectionRuntime.bridge});\nif(typeof globalThis.dispatchEvent==="function"&&typeof globalThis.Event==="function")globalThis.dispatchEvent(new globalThis.Event("agy-native-selection-ready"));\n`;
  let result = source.replace(INSTALL, installation + INSTALL);
  result = result.replace(CHAT, CHAT + ';__agyNativeSelectionRuntime.observe({kind:"model-picked",role:"chat",...__agyNativeSelectionRuntime.scope(b,c),selection:__agyNativeSelectionRuntime.selector(pa,x?.cascadeModelConfigData?.groupedModels)})');
  result = result.replace(ORCHESTRATOR, 'select:ja=>{if(!J){p(GD({conversationId:b,model:ja,...(c!==void 0&&{fallbackConversationId:c})}));__agyNativeSelectionRuntime.observe({kind:"model-picked",role:"orchestrator",...__agyNativeSelectionRuntime.scope(b,c),selection:__agyNativeSelectionRuntime.selector(w.find(option=>option.value===ja)||{value:ja},x?.cascadeModelConfigData?.groupedModels)})}}');
  result = result.replace(DEFAULT_PAIR, DEFAULT_PAIR.replace('C&&C.setPrefValues({orchestratorModel:A,orchestratorExecutorModel:B})', 'C&&(C.setPrefValues({orchestratorModel:A,orchestratorExecutorModel:B}),__agyNativeSelectionRuntime.observe({kind:"defaults-picked",selections:Object.freeze({orchestrator:__agyNativeSelectionRuntime.selector(k.find(option=>option.value===A)||{value:A},c),executor:__agyNativeSelectionRuntime.selector(l.find(option=>option.value===B)||{value:B},c)})}))'));
  const addDefault = (anchor, role, optionsName, tail) => anchor.replace(tail,
    `;if(v)__agyNativeSelectionRuntime.observe({kind:"default-model-picked",role:"${role}",selection:__agyNativeSelectionRuntime.selector(${optionsName}.find(option=>option.value===A)||{value:A},c)})${tail}`);
  result = result.replace(DEFAULT_ORCHESTRATOR, addDefault(DEFAULT_ORCHESTRATOR, 'orchestrator', 'k', '},[p,m,n,r,w,v])'));
  result = result.replace(DEFAULT_EXECUTOR, addDefault(DEFAULT_EXECUTOR, 'executor', 'l', '},[p,m,n,q,w,v])'));
  result = result.replace(START, 'startCascade:async t=>{var {signal:v,...w}=t;t=b?.citcWorkspaceDetailsProvider?.getState();const response=await g.startCascade(kc(iia,{...w,citcWorkspaceDetails:t?Object.fromEntries(t.entries()):void 0}),v?{signal:v}:void 0);if(typeof response?.cascadeId==="string"&&response.cascadeId)__agyNativeSelectionRuntime.observe({kind:"cascade-started",cascadeId:response.cascadeId,...(typeof w.cascadeId==="string"?{requestedCascadeId:w.cascadeId}:{}),selection:__agyNativeSelectionRuntime.selector({value:w.requestedModel})});return response}');
  result = result.replace(PREPARED, 'await __agyNativeSelectionRuntime.prepare(ja,q,na,m&&WW(q),K,ID(z.getState()),z.getState().userStatus?.cascadeModelConfigData?.groupedModels);' + PREPARED);
  result = result.replace(FORK_START, 'var __agyNativeForkStartResponse=await H(xO(N,A));J(__agyNativeForkStartResponse)');
  result = result.replace(FORK_SEND, 'if(c===L.CortexTrajectoryType.SIDE_QUESTION)await __agyNativeSelectionRuntime.prepareSideQuestion(y,__agyNativeForkStartResponse,m,ID(g.getState()),g.getState().userStatus?.cascadeModelConfigData?.groupedModels);' + FORK_SEND);
  result = result.replace(SIDE_HELP, 'await __agyNativeSelectionRuntime.prepareSideQuestionReply(b,A,ID(Gl().getState()),Gl().getState().userStatus?.cascadeModelConfigData?.groupedModels);' + SIDE_HELP);
  parse(result, 'patched output');
  return result;
}

/** Packaging composition alias; this patch owns no disk or runtime operations. */
export const patchMainSource = patchNativeSelectionFrontend;
