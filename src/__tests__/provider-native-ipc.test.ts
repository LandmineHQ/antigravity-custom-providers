import { describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import { JSDOM } from 'jsdom';
import { mountProviderManager } from '../providerManagerUi';

const source = ts.transpileModule(fs.readFileSync(path.resolve('src/customIpc.ts'), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true },
}).outputText;
type Handler = (...args: unknown[]) => unknown;
function fixture(providerEnabled = true, nativeWindowViews = false) {
  const handlers = new Map<string, Handler>();
  const appHandlers = new Map<string, Handler[]>();
  const webContentsHandlers = new Map<string, Handler>();
  const windowHandlers = new Map<string, Handler>();
  const windows: any[] = [];
  const relayInstances: Array<{ ready: Promise<void>; close: ReturnType<typeof vi.fn> }> = [];
  let configListener: Handler | undefined;
  let rejectRefresh = false;
  const executeJavaScript = vi.fn(async (_code: string, _gesture?: boolean) => {
    if (rejectRefresh) throw new Error('refresh rejected');
    return { confirmed: true, verifiedModelCount: 2 };
  });
  const listeners = new Set<() => void>();
  const send = vi.fn((channel: string) => { if (channel === 'storage:providers-changed') for (const listener of listeners) listener(); });
  const window = {
    isDestroyed: () => false,
    webContents: { executeJavaScript, send, on: vi.fn((event: string, handler: Handler) => webContentsHandlers.set(event, handler)) },
    on: vi.fn((event: string, handler: Handler) => windowHandlers.set(event, handler)),
  };
  windows.push(window);
  const connectRelay = vi.fn(() => {
    const relay = { ready: Promise.resolve(), close: vi.fn(async () => {}) };
    relayInstances.push(relay); return relay;
  });
  let variants = [{ catalogId: 'custom-first-high' }, { catalogId: 'custom-second' }];
  const roles = { orchestrators: ['custom-first'], executors: ['custom-second'] };
  const watch = vi.fn();
  const runtime = {
    enabled: () => providerEnabled, watch,
    nativeCatalog: () => ({ variants, roles }),
    config: { subscribe: vi.fn((listener: Handler) => { configListener = listener; return () => {}; }) },
  };
  const providerActions = {
    'storage:providers-get': vi.fn(() => ({ mode: 'providers', revision: 'r1' })),
    'storage:providers-refresh': vi.fn(async () => ({ confirmed: true })),
  };
  const fakeManager = { store: { filename: path.join('fixture', 'custom_models.json') } };
  const dependencies: Record<string, unknown> = {
    electron: {
      app: { getPath: () => path.join('fixture', 'home'), on: vi.fn((name: string, handler: Handler) => { appHandlers.set(name, [...(appHandlers.get(name) || []), handler]); }) },
      BrowserWindow: { getAllWindows: () => windows }, shell: { openExternal: vi.fn() },
      ipcMain: { handle: vi.fn((channel: string, handler: Handler) => handlers.set(channel, handler)) },
    },
    'node:path': path, './cryptoStore': {}, './modelManagement': { createModelManager: vi.fn(() => fakeManager) },
    './modelActions': { createModelActions: vi.fn((_manager: unknown, additions: Record<string, Handler>) => ({ ...additions, 'storage:legacy': vi.fn() })) },
    './providerManagement': { createProviderManagement: vi.fn((_manager: unknown, _codec: unknown, options: { refresh: () => Promise<unknown> }) => ({ runtime, actions: () => ({ ...providerActions, 'storage:providers-refresh': options.refresh }) })) },
    './providerNativeSelection': { getProviderNativeSelectionHost: vi.fn(() => ({ record: vi.fn(), releaseScope: vi.fn() })), connectNativeSelectionRelay: connectRelay },
    'node:crypto': { randomUUID: () => 'fixture-window-id' },
  };
  const module = { exports: {} as Record<string, Handler> };
  runInNewContext(`${source}\nexports.registerCustomModelHandlers=registerCustomModelHandlers;`, {
    module, exports: module.exports, process, console, URL, setTimeout, clearTimeout,
    require: (id: string) => { if (!(id in dependencies)) throw new Error(`Unexpected dependency ${id}`); return dependencies[id]; },
  });
  let nativeWindows: any[] = [];
  if (nativeWindowViews) module.exports.registerCustomModelHandlers(() => nativeWindows);
  else module.exports.registerCustomModelHandlers();
  return { setNativeWindows: (next: any[]) => { nativeWindows = next; }, handlers, appHandlers, webContentsHandlers, windowHandlers, executeJavaScript, send, window, windows, providerActions, relayInstances, connectRelay, watch, configListener: () => configListener,
    subscribe: (listener: () => void) => { listeners.add(listener); return () => listeners.delete(listener); },
    setVariants: (next: typeof variants) => { variants = next;
      roles.orchestrators = roles.orchestrators.filter((id) => next.some((variant) => variant.catalogId === id || variant.catalogId.startsWith(`${id}-`)));
      roles.executors = roles.executors.filter((id) => next.some((variant) => variant.catalogId === id || variant.catalogId.startsWith(`${id}-`)));
    } };
}

describe('provider-native IPC host integration', () => {
  it('registers provider actions additively alongside legacy IPC', async () => {
    const f = fixture();
    expect(f.handlers.has('storage:providers-get')).toBe(true);
    expect(f.handlers.has('storage:providers-refresh')).toBe(true);
    expect(f.handlers.has('storage:legacy')).toBe(true);
    await expect(f.handlers.get('storage:providers-get')!()).resolves.toMatchObject({ mode: 'providers' });
  });
  it('starts watching existing YAML before the settings page is opened and leaves legacy storage untouched', () => {
    expect(fixture().watch).toHaveBeenCalledTimes(1);
    expect(fixture(false).watch).not.toHaveBeenCalled();
  });
  it('executes native refresh with expected stable catalog IDs and relays confirmation', async () => {
    const f = fixture();
    const result = await f.handlers.get('storage:providers-refresh')!();
    expect(result).toEqual({ confirmed: true, windows: 1 });
    expect(f.executeJavaScript).toHaveBeenCalledTimes(1);
    const [script, gesture] = f.executeJavaScript.mock.calls[0];
    expect(gesture).toBe(false);
    expect(script).toContain('custom-first-high'); expect(script).toContain('custom-second');
    const refresh = vi.fn(async () => ({ confirmed: true }));
    const context = { __agyNativeModelBridge: { capabilities: { roles: true }, refresh } };
    await runInNewContext(script, context);
    expect(refresh).toHaveBeenLastCalledWith(['custom-first-high', 'custom-second'], [],
      { orchestrators: ['custom-first'], executors: ['custom-second'] });
    f.setVariants([{ catalogId: 'custom-second' }]);
    await f.handlers.get('storage:providers-refresh')!();
    const [nextScript] = f.executeJavaScript.mock.calls[1];
    await runInNewContext(nextScript, context);
    expect(refresh).toHaveBeenLastCalledWith(['custom-second'], ['custom-first-high'],
      { orchestrators: [], executors: ['custom-second'] });
    await expect(runInNewContext(nextScript, { __agyNativeModelBridge: { refresh } })).rejects.toThrow('Native role refresh bridge is unavailable');
    expect(refresh).toHaveBeenCalledTimes(2);
    expect(f.send).toHaveBeenCalledWith('storage:providers-changed');
  });
  it('refreshes and notifies the real Hub view instead of an auxiliary BrowserWindow', async () => {
    const f = fixture(true, true);
    const executeJavaScript = vi.fn(async (_code: string, _gesture?: boolean) => ({ confirmed: true }));
    const send = vi.fn();
    const contents = { executeJavaScript, send };
    const views = () => [{ isDestroyed: () => false, webContents: contents }];
    f.setNativeWindows(views());
    expect(await f.handlers.get('storage:providers-refresh')!()).toEqual({ confirmed: true, windows: 1 });
    expect(executeJavaScript).toHaveBeenCalledOnce();
    expect(f.executeJavaScript).not.toHaveBeenCalled();
    expect(send).toHaveBeenCalledWith('storage:providers-changed');
    expect(f.send).not.toHaveBeenCalled();

    // The vendor resolver can return new facades for the same actual renderer.
    f.setVariants([{ catalogId: 'custom-second' }]);
    f.setNativeWindows(views());
    await f.handlers.get('storage:providers-refresh')!();
    const refresh = vi.fn(async () => ({ confirmed: true }));
    await runInNewContext(executeJavaScript.mock.calls[1][0], {
      __agyNativeModelBridge: { capabilities: { roles: true }, refresh },
    });
    expect(refresh).toHaveBeenCalledWith(['custom-second'], ['custom-first-high'],
      { orchestrators: [], executors: ['custom-second'] });
    send.mockClear();
    f.configListener()!({ revision: 'view-r2', status: 'stale' });
    expect(send).toHaveBeenCalledWith('storage:providers-changed');
    expect(f.send).not.toHaveBeenCalled();
  });
  it('does not fall back to auxiliary BrowserWindows when no local Hub view exists', async () => {
    const f = fixture(true, true);
    expect(await f.handlers.get('storage:providers-refresh')!()).toMatchObject({ success: false });
    expect(f.executeJavaScript).not.toHaveBeenCalled();
  });
  it('retains each failed window deletion baseline after another window confirms the update', async () => {
    const f = fixture();
    const secondScript = vi.fn(async (_code: string, _gesture?: boolean) => ({ confirmed: true }));
    f.windows.push({ ...f.window, webContents: { ...f.window.webContents, executeJavaScript: secondScript } });
    await f.handlers.get('storage:providers-refresh')!();
    f.setVariants([{ catalogId: 'custom-second' }]);
    secondScript.mockRejectedValueOnce(new Error('window temporarily unavailable'));
    expect(await f.handlers.get('storage:providers-refresh')!()).toEqual({ confirmed: true, windows: 1 });
    expect(await f.handlers.get('storage:providers-refresh')!()).toEqual({ confirmed: true, windows: 2 });
    const refresh = vi.fn(async () => ({ confirmed: true }));
    const context = { __agyNativeModelBridge: { capabilities: { roles: true }, refresh } };
    await runInNewContext(f.executeJavaScript.mock.calls[2][0], context);
    expect(refresh).toHaveBeenLastCalledWith(['custom-second'], [], { orchestrators: [], executors: ['custom-second'] });
    await runInNewContext(secondScript.mock.calls[2][0], context);
    expect(refresh).toHaveBeenLastCalledWith(['custom-second'], ['custom-first-high'], { orchestrators: [], executors: ['custom-second'] });
  });
  it('returns a safe failed result when every native window rejects refresh', async () => {
    const f = fixture(); f.executeJavaScript.mockRejectedValue(new Error('refresh rejected'));
    const result = await f.handlers.get('storage:providers-refresh')!();
    expect(result).toMatchObject({ success: false }); expect(String((result as any).error)).not.toContain('refresh rejected');
  });
  it('broadcasts external config changes and schedules a native refresh only for a valid state', async () => {
    const f = fixture(); const listener = f.configListener(); expect(listener).toBeTypeOf('function');
    listener!({ revision: 'external-r2', status: 'current' });
    expect(f.send).toHaveBeenCalledWith('storage:providers-changed');
    await new Promise((resolve) => setTimeout(resolve, 140));
    expect(f.executeJavaScript).toHaveBeenCalledTimes(1);
    const before = f.executeJavaScript.mock.calls.length;
    listener!({ revision: 'invalid-r3', status: 'stale' });
    expect(f.executeJavaScript).toHaveBeenCalledTimes(before);
  });

  it('notifies recovery when repaired YAML has the same last-valid revision', async () => {
    const f = fixture(); const listener = f.configListener()!;
    listener({ revision: 'same', status: 'current' });
    listener({ revision: 'same', status: 'stale' });
    const before = f.send.mock.calls.length;
    listener({ revision: 'same', status: 'current' });
    expect(f.send.mock.calls.length).toBe(before + 1);
    await new Promise((resolve) => setTimeout(resolve, 140));
  });

  it('installs one relay per window and closes the previous relay on renderer reload', async () => {
    const f = fixture();
    const didFinishLoad = f.webContentsHandlers.get('did-finish-load'); expect(didFinishLoad).toBeTypeOf('function');
    expect(f.connectRelay).toHaveBeenCalledTimes(1); expect(f.relayInstances).toHaveLength(1);
    didFinishLoad!(); await new Promise((resolve) => setTimeout(resolve, 0));
    expect(f.connectRelay).toHaveBeenCalledTimes(2); expect(f.relayInstances[0].close).toHaveBeenCalledTimes(1);
    didFinishLoad!(); await new Promise((resolve) => setTimeout(resolve, 0));
    expect(f.connectRelay).toHaveBeenCalledTimes(3); expect(f.relayInstances[1].close).toHaveBeenCalledTimes(1);
    f.windowHandlers.get('closed')!(); await Promise.resolve();
    expect(f.relayInstances[2].close).toHaveBeenCalledTimes(1);
  });

  it('reloads the actual provider UI on host notification while preserving its dirty draft', async () => {
    const f = fixture();
    const dom = new JSDOM('<!doctype html><body><main id="root"></main></body>', { url: 'https://fixture.invalid/settings' });
    const oldDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
    Object.defineProperty(globalThis, 'document', { configurable: true, value: dom.window.document });
    const root = dom.window.document.getElementById('root')!;
    const provider = { recordId: '10000000-0000-4000-8000-000000000001', displayName: 'Original', baseURL: 'https://provider.invalid/v1', api: 'openai-completions', models: [] };
    let revision = 'r1';
    const invoke = vi.fn(async (action: string) => action === 'storage:providers-get'
      ? { mode: 'providers', status: 'current', revision, config: { schemaVersion: 1, providers: { fixture: provider }, routing: { defaultTarget: 'origin', rules: [] } }, credentials: {} }
      : { success: true });
    const controller = mountProviderManager(root, invoke);
    const unsubscribe = f.subscribe(() => { void controller.reload(); });
    try {
      await new Promise((resolve) => setTimeout(resolve, 0));
      const name = root.querySelector<HTMLInputElement>('[name="provider-display-name"]'); expect(name).not.toBeNull();
      name!.value = 'Unsaved local draft'; name!.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
      revision = 'r2'; f.send('storage:providers-changed');
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(invoke.mock.calls.some(([action]) => action === 'storage:providers-get')).toBe(true);
      expect(root.querySelector<HTMLInputElement>('[name="provider-display-name"]')?.value).toBe('Unsaved local draft');
    } finally {
      unsubscribe(); controller.destroy(); dom.window.close();
      if (oldDocument) Object.defineProperty(globalThis, 'document', oldDocument); else Reflect.deleteProperty(globalThis, 'document');
    }
  });

  it('does not invoke a removed independent gateway action', () => {
    const f = fixture();
    expect([...f.handlers.keys()].some((name) => name.includes('gateway'))).toBe(false);
  });
});
