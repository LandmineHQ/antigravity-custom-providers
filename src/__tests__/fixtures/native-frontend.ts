// Minimal authored vendor fixtures for the version-agnostic patch surface (main, language server,
// preload). The addon no longer ships an embedded web bundle, so the binary is just an opaque blob.
export const nativeHook =
  'function bjc(){var a=Gl(),b=(0,F.useContext)(hC),c=rk(),d=c.get("models")?.geminiModelsOnly===!0,f=c.get("settings")?.onTelemetrySettingChanged,g=ajc();return(0,F.useCallback)(async()=>{var h=e,k=e;try{if(b){var l=Cl(a.getState());k(await h($ic({agentService:b,store:a,geminiModelsOnly:d,onTelemetrySettingChanged:f,isDisposed:()=>Cl(a.getState())!==l,onStatusUnavailable:g,ifFetchFails:"keepStatus"})))}}finally{h()}},[a,b,d,f,g])}';
export const nativeRoleEffortPattern = 'const C$b=/-(low|medium|high|xhigh|max)$/;';
export const nativeRoleHook = 'function J$b(a=!0){var b=(0,F.useMemo)(()=>[],[]);return b}';
export const nativeSideQuestionContracts = '';
export const nativeSelectionContracts = '';
export const nativeMain = 'throw Error(\'fixture vendor code must never execute\'); function discovery(b){return b.getAvailableModels()}';
export const nativeResources = new Map<string, Buffer>([
  ['main.js', Buffer.from(nativeMain)],
]);
export function vendorBinary(endpoint = 'native-2.37-fixture') {
  return Buffer.concat([Buffer.from(`MZ\0\x01vendor ${endpoint}\0`), Buffer.from('suffix')]);
}
