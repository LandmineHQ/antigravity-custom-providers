import { existsSync, readFileSync } from 'node:fs';
import * as path from 'node:path';
import { runInNewContext } from 'node:vm';
import { describe, expect, it, vi } from 'vitest';
import { patchNativeFrontend, extractEmbeddedWebBundle, NATIVE_FRONTEND_PATCH_MARKER } from '../../scripts/native-frontend-patch.mjs';
import { buildProviderNativeCatalog, enumerateNativeVariants } from '../providerNativeCatalog';
import type { ProviderConfig } from '../providerConfig';
const hook = 'function bjc(){var a=Gl(),b=(0,F.useContext)(hC),c=rk(),d=c.get("models")?.geminiModelsOnly===!0,f=c.get("settings")?.onTelemetrySettingChanged,g=ajc();return(0,F.useCallback)(async()=>{var h=e,k=e;try{if(b){var l=Cl(a.getState());k(await h($ic({agentService:b,store:a,geminiModelsOnly:d,onTelemetrySettingChanged:f,isDisposed:()=>Cl(a.getState())!==l,onStatusUnavailable:g,ifFetchFails:"keepStatus"})))}}finally{h()}},[a,b,d,f,g])}';
const force = 'b.getAvailableModels(kc(Qha,{forceRefresh:!0}))';
const rolePattern = 'const C$b=/-(low|medium|high|xhigh|max)$/;';
const patchedRolePattern = 'const C$b=/-(off|minimal|low|medium|high|xhigh|max)$/;';
// Exact native filter contract; fixture services below exercise it without executing the vendor bundle.
const roleFilter = 'function ZW(a,b,c=YW){var d=new Set(b==="orchestrator"?c.orchestrators:c.executors);return a.filter(f=>!f.disabled&&!f.isCustom&&f.value!==G.Model.UNSPECIFIED&&!WW(f)&&f.modelId!==void 0&&d.has(f.modelId.replace(C$b,"")))}';
const roleHook = 'function J$b(a=!0){var b=(0,F.useMemo)(()=>{if(a)try{return Oj("orchestrator-model-roles")}catch{}},[a]),c=Ll(b);return(0,F.useMemo)(()=>{a:if(c){try{var d=JSON.parse(c)}catch{d=YW;break a}var {orchestrators:f,executors:g}=d??{};d=G$b(f)&&G$b(g)?{orchestrators:f,executors:g}:YW}else d=YW;return d},[c])}';
const source = `${rolePattern}${roleFilter};${roleHook};function discover(b){return ${force}};${hook};globalThis.hook=bjc;globalThis.filterRoles=ZW;globalThis.readRoles=J$b;`;
function fixture(options: { fail?: boolean; swallowStatus?: boolean; skipDispatch?: boolean; extraStatus?: object } = {}) {
  const events: string[] = [], auth = {};
  const state: any = { auth, userStatus: {} };
  const status = { cascadeModelConfigData: { clientModelConfigs: [{ modelId: 'custom-fixture-high' }] }, ...options.extraStatus };
  const store = { getState: () => state, dispatch: vi.fn((value: any) => { events.push('store'); state.userStatus = value; }) };
  const service = { marker: 'fixture', getUserStatus: vi.fn(async function(this: any) {
    expect(this.marker).toBe('fixture'); events.push('status');
    if (options.swallowStatus) throw new Error('status failed'); return { userStatus: status };
  }) };
  const core = { cloudCodeService: { getAvailableModels: vi.fn(async () => { events.push('catalog'); if (options.fail) throw new Error('catalog failed'); return {}; }) } };
  const callback = vi.fn((value: unknown) => value), roleListener = vi.fn();
  let rendering = false;
  const useCore = vi.fn(() => {
    if (!rendering) throw new Error('Invalid hook call: native core must be read during render');
    return { core };
  });
  let unsubscribe: (() => void) | undefined;
  const roles = { orchestrators: ['native-orchestrator'], executors: ['native-executor'] };
  const context: any = { Gl: () => store, F: { useContext: () => service, useCallback: callback,
    useMemo: (factory: () => unknown) => factory(), useSyncExternalStore: (subscribe: (listener: () => void) => () => void, read: () => unknown) => {
      unsubscribe?.(); unsubscribe = subscribe(roleListener); return read();
    } }, hC: {},
    Oj: () => JSON.stringify(roles), Ll: (value: unknown) => value, YW: { orchestrators: [], executors: [] },
    'G$b': (value: unknown) => Array.isArray(value) && value.every((id) => typeof id === 'string'),
    rk: () => new Map(), ajc: () => () => {}, Cl: (value: any) => value.auth, e: (value: unknown) => value,
    G: { Model: { UNSPECIFIED: 0 } }, WW: () => false,
    td: useCore, $ic: async ({ agentService, isDisposed }: any) => {
      try { const result = await agentService.getUserStatus(); if (!isDisposed() && !options.skipDispatch) store.dispatch(result.userStatus); } catch { /* native helper catches errors */ }
    },
  };
  runInNewContext(patchNativeFrontend(source), context);
  const renderHook = context.hook;
  context.hook = () => {
    rendering = true;
    try { return renderHook(); }
    finally { rendering = false; }
  };
  context.hook();
  return { context, events, core, service, state, store, callback, roles, roleListener, useCore, unsubscribeRoles: () => unsubscribe?.() };
}

describe('verified native frontend patch', () => {
  it('only parses and transforms official source without executing it', () => {
    expect(patchNativeFrontend(`throw Error('never run');${source}`)).toContain(NATIVE_FRONTEND_PATCH_MARKER);
    expect(() => new Function(patchNativeFrontend(source))).not.toThrow();
  });
  it('keeps callback identity and exposes only immutable narrow capabilities', () => {
    const f = fixture();
    expect(f.context.hook()).toBe(f.callback.mock.results.at(-1)!.value);
    expect(Object.keys(f.context.__agyNativeModelBridge).sort()).toEqual(['capabilities', 'refresh']);
    expect(f.context.__agyNativeModelBridge.capabilities).toEqual({ refresh: true, roles: true, roleEfforts: true, selectionProvenance: false });
    expect(f.events).toEqual([]); expect(Object.isFrozen(f.context.__agyNativeModelBridge)).toBe(true);
  });
  it('recognizes all seven effort variants in both native roles and preserves native filtering', () => {
    const f = fixture();
    const efforts = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
    const variants = efforts.map((effort, index) => ({ value: 1400 + index, modelId: `custom-fixture-${effort}` }));
    const excluded = [
      { value: 1500, modelId: 'custom-fixture-unknown' },
      { value: 1501, modelId: 'custom-fixture-low-extra' },
      { value: 1502, modelId: 'custom-fixture-off', disabled: true },
      { value: 1503, modelId: 'custom-fixture-minimal', isCustom: true },
      { value: 0, modelId: 'custom-fixture-max' },
      { value: 1504 },
    ];
    const roles = { orchestrators: ['custom-fixture'], executors: ['custom-fixture'] };
    for (const role of ['orchestrator', 'executor']) {
      expect(Array.from(f.context.filterRoles([...variants, ...excluded], role, roles))).toEqual(variants);
    }
    expect(patchNativeFrontend(source)).toContain(patchedRolePattern);
    expect(patchNativeFrontend(source)).not.toContain(rolePattern);
  });
  it('accepts the real provider catalog role families in the exact native role filter', () => {
    const config: ProviderConfig = { schemaVersion: 1, providers: { fixture: {
      recordId: '10000000-0000-4000-8000-000000000001', api: 'openai-responses', baseURL: 'https://fixture.invalid/v1', models: [{
        recordId: '20000000-0000-4000-8000-000000000001', id: 'upstream-fixture',
        reasoningEfforts: { off: null, minimal: 'tiny', low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh', max: 'max' },
        defaultReasoningEffort: 'high', nativeRoles: ['orchestrator', 'executor'],
      }],
    } }, routing: { defaultTarget: 'origin', rules: [] } };
    const identities = enumerateNativeVariants(config).map((variant, index) => ({ name: variant.identityName,
      catalogId: variant.catalogId, placeholderId: `MODEL_PLACEHOLDER_M${400 + index}`, placeholderValue: 1400 + index }));
    const f = fixture();
    const published = buildProviderNativeCatalog(config, identities);
    const options = published.variants.map((variant) => ({ value: variant.placeholderValue, modelId: variant.catalogId }));
    for (const role of ['orchestrator', 'executor'])
      expect(Array.from(f.context.filterRoles(options, role, published.roles))).toEqual(options);
    // Both the stable family and the readable base are advertised, so ZW keeps the model when the
    // catalog moves from UUID IDs to model-derived ones.
    expect(published.roles.orchestrators).toEqual(['custom-20000000-0000-4000-8000-000000000001', 'upstream-fixture']);
    expect(published.roles.executors).toEqual(['custom-20000000-0000-4000-8000-000000000001', 'upstream-fixture']);
    delete config.providers.fixture.models[0].nativeRoles;
    const ordinaryOnly = buildProviderNativeCatalog(config, identities);
    expect(Array.from(f.context.filterRoles(options, 'executor', ordinaryOnly.roles))).toEqual([]);
  });
  it('refreshes the subscribed native role hook after confirmation, including removal and unsubscription', async () => {
    const f = fixture(), family = 'custom-20000000-0000-4000-8000-000000000001';
    const id = `${family}-high`, expected = [id];
    f.state.userStatus = {};
    f.service.getUserStatus.mockResolvedValue({ userStatus: { models: { [id]: {} } } });
    expect(f.context.readRoles()).toEqual(f.roles);
    await f.context.__agyNativeModelBridge.refresh(expected, [], { orchestrators: [family], executors: [family] });
    expect(f.roleListener).toHaveBeenCalledTimes(1);
    expect(f.context.readRoles()).toEqual({ orchestrators: ['native-orchestrator', family], executors: ['native-executor', family] });
    expect(f.context.readRoles(false)).toEqual({ orchestrators: [], executors: [] });
    // Native flag caching must not reintroduce a role after the host removes its opt-in.
    f.roles.orchestrators.push(family); f.roles.executors.push(`${family}-high`);
    await f.context.__agyNativeModelBridge.refresh(expected, [], { orchestrators: [], executors: [family] });
    expect(f.roleListener).toHaveBeenCalledTimes(2);
    expect(f.context.readRoles()).toEqual({ orchestrators: ['native-orchestrator'], executors: ['native-executor', family] });
    f.unsubscribeRoles();
    await f.context.__agyNativeModelBridge.refresh(expected, [], { orchestrators: [], executors: [] });
    expect(f.roleListener).toHaveBeenCalledTimes(2);
    expect(f.context.readRoles()).toEqual(fixture().roles);
    expect(f.events).toEqual(['catalog', 'store', 'catalog', 'store', 'catalog', 'store']);
  });
  it('keeps the prior confirmed role state if the status refresh fails', async () => {
    const f = fixture(), family = 'custom-20000000-0000-4000-8000-000000000001', id = `${family}-high`;
    f.service.getUserStatus.mockResolvedValue({ userStatus: { models: { [id]: {} } } });
    await f.context.__agyNativeModelBridge.refresh([id], [], { orchestrators: [family], executors: [] });
    f.context.readRoles();
    f.service.getUserStatus.mockResolvedValue({ userStatus: { models: {} } });
    await expect(f.context.__agyNativeModelBridge.refresh([id], [], { orchestrators: [], executors: [] })).rejects.toThrow('NOT_CONFIRMED');
    expect(f.context.readRoles().orchestrators).toEqual(['native-orchestrator', family]);
    expect(f.roleListener).not.toHaveBeenCalled();
  });
  it('rejects unowned, non-family, or malformed role metadata before native calls', async () => {
    const f = fixture(), family = 'custom-20000000-0000-4000-8000-000000000001', id = `${family}-high`;
    for (const roles of [{ orchestrators: ['native-orchestrator'], executors: [] },
      { orchestrators: [`${family}-high`], executors: [] }, { orchestrators: [], executors: [], secret: 'no' },
      { orchestrators: [], executors: null }, { orchestrators: [family] }]) {
      await expect(f.context.__agyNativeModelBridge.refresh([id], [], roles)).rejects.toThrow('INVALID_MODEL_ROLES');
    }
    await expect(f.context.__agyNativeModelBridge.refresh([], [], { orchestrators: [family], executors: [] })).rejects.toThrow('INVALID_MODEL_ROLES');
    expect(f.events).toEqual([]);
  });
  it('deduplicates confirmed role snapshots and clears removed families while preserving unrelated native roles', async () => {
    const f = fixture(), family = 'custom-20000000-0000-4000-8000-000000000001', id = `${family}-high`;
    const unrelated = 'custom-20000000-0000-4000-8000-000000000002';
    f.roles.orchestrators.push(family, unrelated);
    const subscription = vi.spyOn(f.context.F, 'useSyncExternalStore');
    f.context.readRoles();
    f.service.getUserStatus.mockResolvedValue({ userStatus: { models: { [id]: {} } } });
    await f.context.__agyNativeModelBridge.refresh([id], [], { orchestrators: [family, family], executors: [] });
    f.context.readRoles();
    const snapshot = subscription.mock.results.at(-1)!.value as any;
    expect(Object.isFrozen(snapshot)).toBe(true);
    expect(Object.isFrozen(snapshot.orchestrators)).toBe(true);
    expect(snapshot.orchestrators).toEqual([family]);
    await f.context.__agyNativeModelBridge.refresh([id], [], { orchestrators: [family], executors: [] });
    f.context.readRoles();
    expect(subscription.mock.results.at(-1)!.value).toBe(snapshot);
    expect(f.roleListener).toHaveBeenCalledTimes(1);
    f.service.getUserStatus.mockResolvedValue({ userStatus: { models: {} } });
    await f.context.__agyNativeModelBridge.refresh([], [id], { orchestrators: [], executors: [] });
    expect(f.context.readRoles()).toEqual({ orchestrators: ['native-orchestrator', unrelated], executors: ['native-executor'] });
    expect(f.roleListener).toHaveBeenCalledTimes(2);
  });
  it('requires the exact unique native role hook before publishing its capability', () => {
    for (const candidate of [source.replace(roleHook, ''), source + roleHook, source.replace('function J$b(a=!0)', 'function J$b(a=!1)')]) {
      expect(() => patchNativeFrontend(candidate)).toThrow('native role eligibility hook');
    }
  });
  it.each([
    ['missing', ''],
    ['duplicate', `${rolePattern}${rolePattern}`],
    ['drifted', 'const C$b=/-(low|medium|high|xhigh|max|future)$/;'],
    ['already expanded', patchedRolePattern],
  ])('fails closed when the native role suffix anchor is %s', (_name, replacement) => {
    expect(() => patchNativeFrontend(source.replace(rolePattern, replacement))).toThrow('native role effort suffix pattern');
  });
  it('forces discovery before native status/store synchronization and verifies actual IDs', async () => {
    const f = fixture();
    await expect(f.context.__agyNativeModelBridge.refresh(['custom-fixture-high'])).resolves.toEqual({ confirmed: true, verifiedModelCount: 1 });
    expect(f.events).toEqual(['catalog', 'status', 'store']);
  });
  it('captures native core during render and never calls its React hook from asynchronous refresh', async () => {
    const f = fixture();
    expect(f.useCore).toHaveBeenCalledOnce();
    expect(() => f.context.td()).toThrow('Invalid hook call');
    f.useCore.mockClear();
    await expect(f.context.__agyNativeModelBridge.refresh(['custom-fixture-high']))
      .resolves.toEqual({ confirmed: true, verifiedModelCount: 1 });
    expect(f.useCore).not.toHaveBeenCalled();
    f.context.hook();
    expect(f.useCore).toHaveBeenCalledOnce();
    f.useCore.mockClear();
    await f.context.__agyNativeModelBridge.refresh(['custom-fixture-high']);
    expect(f.useCore).not.toHaveBeenCalled();
    expect(f.events).toEqual(['catalog', 'status', 'store', 'catalog', 'status', 'store']);
  });
  it('confirms removal only when deleted variants are absent from fresh status and the actual store', async () => {
    const retained = fixture();
    await expect(retained.context.__agyNativeModelBridge.refresh([], ['custom-fixture-high'])).rejects.toThrow('NOT_CONFIRMED');
    const removed = fixture({ extraStatus: { cascadeModelConfigData: { clientModelConfigs: [] } } });
    await expect(removed.context.__agyNativeModelBridge.refresh([], ['custom-fixture-high'])).resolves.toEqual({ confirmed: true, verifiedModelCount: 0 });
    const stale = fixture({ skipDispatch: true, extraStatus: { cascadeModelConfigData: { clientModelConfigs: [] } } });
    stale.state.userStatus = { cascadeModelConfigData: { clientModelConfigs: [{ modelId: 'custom-fixture-high' }] } };
    await expect(stale.context.__agyNativeModelBridge.refresh([], ['custom-fixture-high'])).rejects.toThrow('NOT_CONFIRMED');
  });
  it('rejects conflicting and unbounded refresh identity inputs', async () => {
    const f = fixture();
    await expect(f.context.__agyNativeModelBridge.refresh(['same'], ['same'])).rejects.toThrow('INVALID_MODEL_IDS');
    await expect(f.context.__agyNativeModelBridge.refresh([], [null])).rejects.toThrow('INVALID_MODEL_IDS');
    expect(f.events).toEqual([]);
  });
  it('does not report confirmation if the native helper swallowed a failed status request', async () => {
    const f = fixture({ swallowStatus: true });
    await expect(f.context.__agyNativeModelBridge.refresh(['custom-fixture-high'])).rejects.toThrow('NOT_CONFIRMED');
    expect(f.store.dispatch).not.toHaveBeenCalled();
  });
  it('does not report confirmation when dispatch did not update the actual store', async () => {
    const f = fixture({ skipDispatch: true });
    await expect(f.context.__agyNativeModelBridge.refresh(['custom-fixture-high'])).rejects.toThrow('NOT_CONFIRMED');
  });
  it('does not confuse unrelated status strings/keys with native model IDs', async () => {
    const f = fixture({ extraStatus: { other: { 'custom-absent': true } } });
    await expect(f.context.__agyNativeModelBridge.refresh(['custom-absent'])).rejects.toThrow('NOT_CONFIRMED');
  });
  it('never refreshes status after discovery fails', async () => {
    const f = fixture({ fail: true }); await expect(f.context.__agyNativeModelBridge.refresh()).rejects.toThrow('catalog failed');
    expect(f.service.getUserStatus).not.toHaveBeenCalled();
  });
  it('rejects unsupported or duplicate anchors and repeat installation', () => {
    for (const invalid of ['', 'function unknown(){}', source + hook, source.replace('keepStatus', 'clearStatus'), source.replace(force, 'false'), source + `function second(b){return ${force}}`])
      expect(() => patchNativeFrontend(invalid)).toThrow('UNSUPPORTED_NATIVE_FRONTEND');
    expect(() => patchNativeFrontend(patchNativeFrontend(source))).toThrow('already present');
    expect(() => patchNativeFrontend(source + '\nfunction invalid(')).toThrow('input is not valid');
  });
  it('rejects arbitrary bytes rather than guessing an embedded ZIP', () => {
    expect(() => extractEmbeddedWebBundle(Buffer.from('not a zip'))).toThrow('bundle directory');
  });
});
const binary = process.env.ANTIGRAVITY_NATIVE_FRONTEND_BINARY || path.join(process.env.LOCALAPPDATA || '', 'Programs', 'antigravity', 'resources', 'bin', 'language_server.exe');
it.skipIf(!existsSync(binary))('patches the installed official frontend entirely in memory', () => {
  const entries = extractEmbeddedWebBundle(readFileSync(binary));
  expect(entries.size).toBeGreaterThan(100);
  const actual = entries.get('main.js')!.toString('utf8');
  expect(actual.split(rolePattern)).toHaveLength(2);
  const patched = patchNativeFrontend(actual);
  expect(patched).toContain(NATIVE_FRONTEND_PATCH_MARKER);
  expect(patched).toContain(patchedRolePattern);
  expect(patched).not.toContain(rolePattern);
  expect(() => new Function(patched)).not.toThrow();
}, 30_000);
