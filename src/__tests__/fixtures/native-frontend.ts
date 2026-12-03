import { createWebBundleZip } from '../../../scripts/deploy.mjs';

// Small authored fixtures match only the verified 2.37 anchors; no official bundle is copied.
export const nativeHook =
  'function bjc(){var a=Gl(),b=(0,F.useContext)(hC),c=rk(),d=c.get("models")?.geminiModelsOnly===!0,f=c.get("settings")?.onTelemetrySettingChanged,g=ajc();return(0,F.useCallback)(async()=>{var h=e,k=e;try{if(b){var l=Cl(a.getState());k(await h($ic({agentService:b,store:a,geminiModelsOnly:d,onTelemetrySettingChanged:f,isDisposed:()=>Cl(a.getState())!==l,onStatusUnavailable:g,ifFetchFails:"keepStatus"})))}}finally{h()}},[a,b,d,f,g])}';
export const nativeRoleEffortPattern = 'const C$b=/-(low|medium|high|xhigh|max)$/;';
export const nativeRoleHook = 'function J$b(a=!0){var b=(0,F.useMemo)(()=>{if(a)try{return Oj("orchestrator-model-roles")}catch{}},[a]),c=Ll(b);return(0,F.useMemo)(()=>{a:if(c){try{var d=JSON.parse(c)}catch{d=YW;break a}var {orchestrators:f,executors:g}=d??{};d=G$b(f)&&G$b(g)?{orchestrators:f,executors:g}:YW}else d=YW;return d},[c])}';
export const nativeSideQuestionContracts = `
function Kwc(a){var b=a.parentConversationId,c=a.trajectoryType,d=iC(),f=Hl(),g=Gl();return{start:async h=>{var y=RN(),k=h.initialItems,l=h.initialMedia,m=h.cascadeConfig,n=h.agentScriptItem,p=h.customAgentSpec,q=h.trajectorySource,A=h.signal,H=value=>value,J=value=>value;let N=d.startCascade({cascadeId:y,trajectoryType:c,source:q??L.CortexTrajectorySource.CASCADE_CLIENT,baseTrajectoryIdentifier:kc(Ff.BaseTrajectoryIdentifierSchema,
{identifier:{case:"cascadeId",value:b}}),agentScriptItem:n,signal:A});J(await H(xO(N,A)));J(await H(xO(d.sendUserCascadeMessage({cascadeId:y,items:k,media:l,cascadeConfig:m,customAgentSpec:p,signal:A}),A)));return{cascadeId:y}}}}
function sideQuestionFactory(a){var {start:E}=Kwc({parentConversationId:a,trajectoryType:L.CortexTrajectoryType.SIDE_QUESTION});return E}
function mid({parentCascadeId:a,cascadeId:b,disabled:c,onMinimize:d,onSendHelpReply:f}){return async(A,z)=>{var x=value=>value,y=value=>value,h=helpService,m=helpCustomAgentSpec;y(await x(h.sendUserCascadeMessage({cascadeId:b,items:[kc(G.TextOrScopeItemSchema,{chunk:{case:"text",value:z}})],cascadeConfig:A,customAgentSpec:m})))}}
function sideHelpView(a,g,R,A,d){return F.createElement(mid,{key:g.cascadeId,parentCascadeId:a,cascadeId:g.cascadeId,disabled:R,onMinimize:A,onSendHelpReply:d})}
`;
export const nativeSelectionContracts = `
${nativeSideQuestionContracts}
function ssb(a,b){var c=new Ph(!1),d=new Ph(!1),f=lsb(a),g=jsb({});return{startCascade:async t=>{var {signal:v,...w}=t;t=b?.citcWorkspaceDetailsProvider?.getState();return g.startCascade(kc(iia,{...w,citcWorkspaceDetails:t?Object.fromEntries(t.entries()):void 0}),v?{signal:v}:void 0)}}}
function pickChat(pa,b,c){const p=dispatch,j3a=makeAction,ha=undefined,ua={stepsInSlice:[]},ja={},P=afterPick;p(j3a({conversationId:b,...(c!==void 0&&{fallbackConversationId:c}),model:pa.value,customLabel:pa.isCustom?pa.label:void 0,contextWindow:ha,pick:{atStep:ua?.totalStepsLength||ua?.stepsInSlice.length||0,queuedMessageIds:pxc(ja)}}));P(pa)}
function pickOrchestrator(b,c,J=false){const p=dispatch,GD=makeAction,w=modelOptions,x={cascadeModelConfigData:{groupedModels}};return{select:ja=>{J||p(GD({conversationId:b,model:ja,...(c!==void 0&&{fallbackConversationId:c})}))}}}
function defaults(){const v={getState:()=>preferences},k=modelOptions,l=modelOptions,c=groupedModels,p=false,r=0,q=0,m=modelOptions[0],n=modelOptions[1];var w=(0,F.useCallback)((A,B)=>{var C=v?.getState();C&&C.setPrefValues({orchestratorModel:A,orchestratorExecutorModel:B})},[v]),y=(0,F.useCallback)(A=>{p?(A=A===G.Model.UNSPECIFIED?m?.value??G.Model.UNSPECIFIED:A,r===G.Model.UNSPECIFIED&&n?w(A,n.value):
v?.getState().setPrefValue("orchestratorModel",A)):v?.getState().setPrefValue("orchestratorModel",A)},[p,m,n,r,w,v]),z=(0,F.useCallback)(A=>{p?(A=A===G.Model.UNSPECIFIED?n?.value??G.Model.UNSPECIFIED:A,q===G.Model.UNSPECIFIED&&m?w(m.value,A):v?.getState().setPrefValue("orchestratorExecutorModel",A)):v?.getState().setPrefValue("orchestratorExecutorModel",A)},[p,m,n,q,w,v]);return{main:y,executor:z,pair:w}}
async function send(ja,q,na=false,m=true,K){const pa=v=>v,ha=v=>v,t=sendRPC,Q={onDidSendChatMessage:afterSend},B={marker:'native-spec'},z={getState:()=>state};pa(await ha(t({...ja,cascadeConfig:na?void 0:ja.cascadeConfig,customAgentSpec:na?void 0:B})));Q?.onDidSendChatMessage({cascadeId:ja.cascadeId})}
function contractGuard(){var n,b,k,m;var q=qX(n??b,k);var {singleAgentPlanModel:K}=uSc(n??b,{orchestratorModels:m,fallbackConversationId:k});return q}
function xcc(a){return a!==void 0&&a.executionModel===void 0?a.planModel:void 0}
function nativeRoleCollapse(a,c){return a===c?{planModel:a}:{planModel:a,executionModel:c}}
`;
export const nativeMain = `throw Error('fixture vendor code must never execute'); ${nativeRoleEffortPattern}function discovery(b){return b.getAvailableModels(kc(Qha,{forceRefresh:!0}))};${nativeHook}\n${nativeRoleHook}\n${nativeSelectionContracts}`;
export const nativeResources = new Map([
  ['main.js', Buffer.from(nativeMain)],
  [
    'index.html',
    Buffer.from('<!doctype html><script src="main.js"></script><link href="assets/style.css" rel="stylesheet">'),
  ],
  ['assets/style.css', Buffer.from('body { color: red; }')],
  ['assets/fixture.wasm', Buffer.from([0, 97, 115, 109, 1, 0, 0, 0])],
]);
export function vendorBinary(endpoint = 'native-2.37-fixture') {
  return Buffer.concat([
    Buffer.from(`MZ\0\x01vendor ${endpoint}\0`),
    createWebBundleZip(nativeResources),
    Buffer.from('suffix'),
  ]);
}
