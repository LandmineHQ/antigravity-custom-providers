/** Pure adapters for the verified LS 2.37 embedded frontend; no vendor code is executed. */
import { inflateRawSync } from 'node:zlib';
export const NATIVE_FRONTEND_PATCH_MARKER = '/* agy-native-model-bridge:2.37:v1 */';
export const NATIVE_FRONTEND_CAPABILITIES = Object.freeze({ refresh: true, selectionProvenance: false, roles: true, roleEfforts: true });
const FORCE_REFRESH_CALL = 'b.getAvailableModels(kc(Qha,{forceRefresh:!0}))';
// ZW removes this suffix before comparing a variant with the native role's family ID.
// The role hook subscribes to confirmed host metadata independently of the native Mendel cache.
const ROLE_HOOK = 'function J$b(a=!0){var b=(0,F.useMemo)(()=>{if(a)try{return Oj("orchestrator-model-roles")}catch{}},[a]),c=Ll(b);return(0,F.useMemo)(()=>{a:if(c){try{var d=JSON.parse(c)}catch{d=YW;break a}var {orchestrators:f,executors:g}=d??{};d=G$b(f)&&G$b(g)?{orchestrators:f,executors:g}:YW}else d=YW;return d},[c])}';
const ROLE_EFFORT_PATTERN = 'const C$b=/-(low|medium|high|xhigh|max)$/;';
const PATCHED_ROLE_EFFORT_PATTERN = 'const C$b=/-(off|minimal|low|medium|high|xhigh|max)$/;';
const HOOK = 'function bjc(){var a=Gl(),b=(0,F.useContext)(hC),c=rk(),d=c.get("models")?.geminiModelsOnly===!0,f=c.get("settings")?.onTelemetrySettingChanged,g=ajc();return(0,F.useCallback)(async()=>{var h=e,k=e;try{if(b){var l=Cl(a.getState());k(await h($ic({agentService:b,store:a,geminiModelsOnly:d,onTelemetrySettingChanged:f,isDisposed:()=>Cl(a.getState())!==l,onStatusUnavailable:g,ifFetchFails:"keepStatus"})))}}finally{h()}},[a,b,d,f,g])}';
function unsupported(reason) { throw Object.assign(new Error(`UNSUPPORTED_NATIVE_FRONTEND: ${reason}`), { code: 'UNSUPPORTED_NATIVE_FRONTEND' }); }
function unique(source, needle, label) {
  const offset = source.indexOf(needle);
  if (offset < 0 || source.indexOf(needle, offset + needle.length) >= 0) unsupported(`expected exactly one ${label}`);
  return offset;
}
function parse(source, label) {
  try { new Function(source); } catch { unsupported(`${label} is not valid classic JavaScript`); }
}
/** Public catalog metadata only. Native eligibility is left intact outside confirmed addon-owned families. */
function nativeRolesRuntime() {
  let snapshot;
  const listeners = new Set();
  const family = (value) => typeof value === 'string'
    ? /^(custom-[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})(?:-(?:off|minimal|low|medium|high|xhigh|max))?$/.exec(value)?.[1] : undefined;
  function validate(roles, expected, removed) {
    if (roles === undefined) return undefined;
    if (!roles || typeof roles !== 'object' || Array.isArray(roles)
      || Object.keys(roles).some((key) => !['orchestrators', 'executors'].includes(key))) throw Error('INVALID_MODEL_ROLES');
    const current = new Set(expected.map(family).filter(Boolean));
    const owned = new Set([...(snapshot?.owned || []), ...current, ...removed.map(family).filter(Boolean)]);
    const next = { owned: Object.freeze([...owned]) };
    for (const role of ['orchestrators', 'executors']) {
      const values = roles[role];
      if (!Array.isArray(values) || values.length > 10000 || values.some((id) => family(id) !== id || !current.has(id)))
        throw Error('INVALID_MODEL_ROLES');
      next[role] = Object.freeze([...new Set(values)]);
    }
    return Object.freeze(next);
  }
  function publish(next) {
    if (next === undefined || JSON.stringify(next) === JSON.stringify(snapshot)) return;
    snapshot = next;
    for (const listener of [...listeners]) listener();
  }
  function merge(native, overlay) {
    if (!overlay) return native;
    const owned = new Set(overlay.owned), result = { ...native };
    for (const role of ['orchestrators', 'executors']) result[role] = [...new Set([
      ...(Array.isArray(native?.[role]) ? native[role] : []).filter((id) => !owned.has(family(id))), ...overlay[role],
    ])];
    return result;
  }
  return Object.freeze({ validate, publish, merge, read: () => snapshot,
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); } });
}
export function patchNativeFrontend(source) {
  if (typeof source !== 'string' || !source) unsupported('expected nonempty source');
  if (source.includes(NATIVE_FRONTEND_PATCH_MARKER) || source.includes('__agyNativeModelBridge')) unsupported('bridge is already present');
  const offset = unique(source, HOOK, 'native bjc refresh hook');
  unique(source, FORCE_REFRESH_CALL, 'forceRefresh native discovery call');
  unique(source, ROLE_EFFORT_PATTERN, 'native role effort suffix pattern');
  unique(source, ROLE_HOOK, 'native role eligibility hook');
  parse(source, 'input');
  // Install inside the real hook's service/store closure. The vendor callback is otherwise unchanged.
  const bridge = `${NATIVE_FRONTEND_PATCH_MARKER}
const __agyCore=td()?.core;
Object.defineProperty(globalThis,"__agyNativeModelBridge",{configurable:true,enumerable:false,writable:false,value:Object.freeze({
capabilities:Object.freeze(${JSON.stringify(NATIVE_FRONTEND_CAPABILITIES)}),
async refresh(expectedVariantIDs=[],removedVariantIDs=[],roleIds){
 if([expectedVariantIDs,removedVariantIDs].some(ids=>!Array.isArray(ids)||ids.length>10000||ids.some(id=>typeof id!=="string"||id.length>512)))throw Error("INVALID_MODEL_IDS");
 if(removedVariantIDs.some(id=>expectedVariantIDs.includes(id)))throw Error("INVALID_MODEL_IDS");
 const nextRoles=__agyNativeRolesRuntime.validate(roleIds,expectedVariantIDs,removedVariantIDs);
 const core=__agyCore;
 if(!b||typeof b.getUserStatus!=="function"||typeof core?.cloudCodeService?.getAvailableModels!=="function")throw Error("NATIVE_MODEL_BRIDGE_UNAVAILABLE");
 const auth=Cl(a.getState());
 await core.cloudCodeService.getAvailableModels();
 let received,receivedStatus=false,disposed=false;
 const observedGet=async(...args)=>{const result=await b.getUserStatus(...args);received=result?.userStatus;receivedStatus=!!received;return result;};
 const agent=new Proxy(b,{get(target,key){if(key==="getUserStatus")return observedGet;const value=Reflect.get(target,key,target);return typeof value==="function"?value.bind(target):value;}});
 await $ic({agentService:agent,store:a,geminiModelsOnly:d,onTelemetrySettingChanged:f,isDisposed:()=>{const invalid=Cl(a.getState())!==auth;disposed=disposed||invalid;return invalid;},onStatusUnavailable:g,ifFetchFails:"keepStatus"});
 if(!receivedStatus||disposed)throw Error("NATIVE_MODEL_REFRESH_NOT_CONFIRMED");
 const wanted=new Set(expectedVariantIDs),removed=new Set(removedVariantIDs),seen=new Set(),visited=new Set();let inspected=0;
 function visit(value,depth=0,modelMap=false){if(!value||typeof value!=="object"||visited.has(value))return;visited.add(value);if(depth>20||++inspected>50000)throw Error("NATIVE_MODEL_REFRESH_NOT_CONFIRMED");
  for(const [key,item] of Object.entries(value)){if(modelMap&&removed.has(key))throw Error("NATIVE_MODEL_REFRESH_NOT_CONFIRMED");if((key==="modelId"||key==="model_id")&&typeof item==="string"&&removed.has(item))throw Error("NATIVE_MODEL_REFRESH_NOT_CONFIRMED");if(modelMap&&wanted.has(key))seen.add(key);if((key==="modelId"||key==="model_id")&&typeof item==="string"&&wanted.has(item))seen.add(item);
   if(item&&typeof item==="object"&&(Array.isArray(value)||modelMap||["userStatus","data","cascadeModelConfigData","cascade_model_config_data","clientModelConfigs","client_model_configs","models","availableModels","available_models"].includes(key)))visit(item,depth+1,["models","availableModels","available_models"].includes(key));}}
 // Verify the actual dispatched store as well as the newly fetched status; no account data leaves this closure.
 visit(received);if(seen.size!==wanted.size)throw Error("NATIVE_MODEL_REFRESH_NOT_CONFIRMED");
 seen.clear();visited.clear();inspected=0;visit(a.getState().userStatus);
 if(seen.size!==wanted.size)throw Error("NATIVE_MODEL_REFRESH_NOT_CONFIRMED");
 __agyNativeRolesRuntime.publish(nextRoles);
 return {confirmed:true,verifiedModelCount:wanted.size};
}})});`;
  const insertion = HOOK.indexOf('return(0,F.useCallback)');
  const patchedHook = HOOK.slice(0, insertion) + bridge + HOOK.slice(insertion);
  const refreshed = source.slice(0, offset) + patchedHook + source.slice(offset + HOOK.length);
  const roleHook = ROLE_HOOK.replace('{var b=', '{const __agyRoles=F.useSyncExternalStore(__agyNativeRolesRuntime.subscribe,__agyNativeRolesRuntime.read,__agyNativeRolesRuntime.read);var b=')
    .replace('return d},[c])}', 'return a?__agyNativeRolesRuntime.merge(d,__agyRoles):d},[c,a,__agyRoles])}');
  const result = refreshed.replace(ROLE_EFFORT_PATTERN,
    `${PATCHED_ROLE_EFFORT_PATTERN}\nconst __agyNativeRolesRuntime=(${nativeRolesRuntime.toString()})();\n`).replace(ROLE_HOOK, roleHook);
  parse(result, 'patched output'); return result;
}

/** Read a bounded, non-ZIP64 embedded ZIP using its directory. Paths stay relative and never escape. */
export function extractEmbeddedWebBundle(binaryBytes) {
  const binary = Buffer.isBuffer(binaryBytes) ? binaryBytes : Buffer.from(binaryBytes);
  const signature = Buffer.from([80, 75, 5, 6]);
  let cursor = 0;
  while ((cursor = binary.indexOf(signature, cursor)) >= 0) {
    const end = cursor; cursor += 4;
    if (end + 22 > binary.length) continue;
    const count = binary.readUInt16LE(end + 10), directorySize = binary.readUInt32LE(end + 12), relativeDirectory = binary.readUInt32LE(end + 16);
    const start = end - directorySize - relativeDirectory;
    if (count < 1 || count > 20000 || start < 0 || binary.readUInt16LE(end + 4) !== 0 || binary.readUInt16LE(end + 6) !== 0) continue;
    let position = start + relativeDirectory, total = 0;
    const entries = [];
    let plausible = true;
    for (let index = 0; index < count; index++) {
      if (position < 0 || position + 46 > end || binary.readUInt32LE(position) !== 0x02014b50) { plausible = false; break; }
      const nameLength = binary.readUInt16LE(position + 28), extra = binary.readUInt16LE(position + 30), comment = binary.readUInt16LE(position + 32);
      const name = binary.subarray(position + 46, position + 46 + nameLength).toString('utf8');
      entries.push({ name, flags: binary.readUInt16LE(position + 8), method: binary.readUInt16LE(position + 10),
        size: binary.readUInt32LE(position + 24), compressed: binary.readUInt32LE(position + 20), local: binary.readUInt32LE(position + 42),
        external: binary.readUInt32LE(position + 38) });
      position += 46 + nameLength + extra + comment;
    }
    if (!plausible || position !== end || !entries.some((entry) => entry.name === 'main.js')) continue;
    const result = new Map();
    for (const entry of entries) {
      const { name } = entry;
      if (!name || /(^\/|^[a-z]:|\\|\u0000)/i.test(name) || name.split('/').some((part) => part === '..' || part === '.')) unsupported('unsafe ZIP resource path');
      if (name.endsWith('/')) continue;
      if (result.has(name)) unsupported('duplicate ZIP resource');
      if ((entry.external >>> 16 & 0xf000) === 0xa000) unsupported('symlink ZIP resource');
      if (entry.flags & 1 || ![0, 8].includes(entry.method)) unsupported('unsupported ZIP compression');
      if (entry.size > 64 * 1024 * 1024 || (total += entry.size) > 256 * 1024 * 1024) unsupported('embedded resource size limit');
      const header = start + entry.local;
      if (header < start || header + 30 > start + relativeDirectory || binary.readUInt32LE(header) !== 0x04034b50) unsupported('invalid ZIP entry');
      const begin = header + 30 + binary.readUInt16LE(header + 26) + binary.readUInt16LE(header + 28);
      if (begin + entry.compressed > start + relativeDirectory) unsupported('truncated ZIP entry');
      const payload = binary.subarray(begin, begin + entry.compressed);
      const decoded = entry.method === 8 ? inflateRawSync(payload, { maxOutputLength: entry.size + 1 }) : Buffer.from(payload);
      if (decoded.length !== entry.size) unsupported('ZIP resource size mismatch');
      result.set(name, decoded);
    }
    return result;
  }
  unsupported('embedded web bundle directory was not found');
}
