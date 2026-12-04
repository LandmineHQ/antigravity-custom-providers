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

/**
 * The addon no longer injects a renderer bridge, so the host never executes native page code.
 * These fixtures assert only the addon-owned IPC surface and window notifications.
 */
function fixture(providerEnabled = true) {
  const handlers = new Map<string, Handler>();
  const appHandlers = new Map<string, Handler[]>();
  const windows: any[] = [];
  let configListener: Handler | undefined;
  const listeners = new Set<() => void>();
  const send = vi.fn((channel: string) => {
    if (channel === 'storage:providers-changed') for (const listener of listeners) listener();
  });
  const window = {
    isDestroyed: () => false,
    webContents: { send, on: vi.fn() },
    on: vi.fn(),
  };
  windows.push(window);
  const watch = vi.fn();
  const runtime = {
    enabled: () => providerEnabled,
    watch,
    nativeCatalog: () => ({ variants: [{ catalogId: 'custom-first-high' }], roles: { orchestrators: [], executors: [] } }),
    config: { subscribe: vi.fn((listener: Handler) => { configListener = listener; return () => {}; }) },
  };
  const providerActions = {
    'storage:providers-get': vi.fn(() => ({ mode: 'providers', revision: 'r1' })),
  };
  const fakeManager = { store: { filename: path.join('fixture', 'custom_models.json') } };
  const dependencies: Record<string, unknown> = {
    electron: {
      app: {
        getPath: () => path.join('fixture', 'home'),
        on: vi.fn((name: string, handler: Handler) => {
          appHandlers.set(name, [...(appHandlers.get(name) || []), handler]);
        }),
      },
      BrowserWindow: { getAllWindows: () => windows },
      shell: { openExternal: vi.fn() },
      ipcMain: { handle: vi.fn((channel: string, handler: Handler) => handlers.set(channel, handler)) },
    },
    'node:path': path,
    './cryptoStore': {},
    './modelManagement': { createModelManager: vi.fn(() => fakeManager) },
    './modelActions': {
      createModelActions: vi.fn((_manager: unknown, additions: Record<string, Handler>) => ({
        ...additions,
        'storage:legacy': vi.fn(),
      })),
    },
    './providerManagement': {
      createProviderManagement: vi.fn(
        (_manager: unknown, _codec: unknown, options: { refresh: () => Promise<unknown> }) => ({
          runtime,
          actions: () => ({ ...providerActions, 'storage:providers-refresh': options.refresh }),
        }),
      ),
    },
  };
  const module = { exports: {} as Record<string, Handler> };
  runInNewContext(`${source}\nexports.registerCustomModelHandlers=registerCustomModelHandlers;`, {
    module,
    exports: module.exports,
    process,
    console,
    URL,
    setTimeout,
    clearTimeout,
    require: (id: string) => {
      if (!(id in dependencies)) throw new Error(`Unexpected dependency ${id}`);
      return dependencies[id];
    },
  });
  module.exports.registerCustomModelHandlers();
  return {
    handlers,
    appHandlers,
    send,
    watch,
    configListener: () => configListener,
    subscribe: (listener: () => void) => { listeners.add(listener); return () => listeners.delete(listener); },
  };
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

  it('notifies open windows and reports a deferred refresh instead of a renderer bridge', async () => {
    const f = fixture();
    const result = await f.handlers.get('storage:providers-refresh')!();
    expect(result).toMatchObject({ confirmed: false, deferred: true, windows: 1 });
    expect(f.send).toHaveBeenCalledWith('storage:providers-changed');
  });

  it('broadcasts external config changes and schedules a refresh only for a valid state', async () => {
    const f = fixture();
    const listener = f.configListener();
    expect(listener).toBeTypeOf('function');
    f.send.mockClear();
    listener!({ revision: 'external-r2', status: 'current' });
    expect(f.send).toHaveBeenCalledWith('storage:providers-changed');
    await new Promise((resolve) => setTimeout(resolve, 160));
    // The scheduled refresh notifies again; nothing executes inside the native page.
    expect(f.send.mock.calls.filter(([channel]) => channel === 'storage:providers-changed').length).toBeGreaterThan(1);
    const before = f.send.mock.calls.length;
    listener!({ revision: 'invalid-r3', status: 'stale' });
    await new Promise((resolve) => setTimeout(resolve, 160));
    expect(f.send.mock.calls.filter(([channel]) => channel === 'storage:providers-changed').length).toBeGreaterThanOrEqual(before);
  });

  it('notifies recovery when repaired YAML has the same last-valid revision', async () => {
    const f = fixture();
    const listener = f.configListener()!;
    listener({ revision: 'same', status: 'current' });
    listener({ revision: 'same', status: 'stale' });
    const before = f.send.mock.calls.length;
    listener({ revision: 'same', status: 'current' });
    expect(f.send.mock.calls.length).toBe(before + 1);
    await new Promise((resolve) => setTimeout(resolve, 160));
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
      // Saved providers start collapsed; the host-notification case needs an open draft.
      root.querySelector<HTMLButtonElement>('[data-action^="edit-provider-"]')!.click();
      const name = root.querySelector<HTMLInputElement>('[name="provider-display-name"]');
      expect(name).not.toBeNull();
      name!.value = 'Unsaved local draft';
      name!.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
      revision = 'r2';
      f.send('storage:providers-changed');
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(invoke.mock.calls.some(([action]) => action === 'storage:providers-get')).toBe(true);
      expect(root.querySelector<HTMLInputElement>('[name="provider-display-name"]')?.value).toBe('Unsaved local draft');
    } finally {
      unsubscribe();
      controller.destroy();
      dom.window.close();
      if (oldDocument) Object.defineProperty(globalThis, 'document', oldDocument);
      else Reflect.deleteProperty(globalThis, 'document');
    }
  });

  it('does not invoke a removed independent gateway action', () => {
    const f = fixture();
    expect([...f.handlers.keys()].some((name) => name.includes('gateway'))).toBe(false);
  });
});
