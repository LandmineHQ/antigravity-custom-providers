import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { runInContext } from 'node:vm';
import { JSDOM } from 'jsdom';
import ts from 'typescript';

const preload = ts.transpileModule(readFileSync(resolve('src/customPreload.ts'), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
}).outputText;
const windows: JSDOM[] = [];
const waitForReady = async (dom: JSDOM): Promise<void> => {
  if (dom.window.document.readyState === 'loading') {
    await new Promise<void>((resolveReady) =>
      dom.window.addEventListener('DOMContentLoaded', () => resolveReady(), { once: true }));
  }
  await new Promise<void>((resolveTurn) => setImmediate(resolveTurn));
};

afterEach(() => {
  for (const dom of windows.splice(0)) {
    dom.window.dispatchEvent(new dom.window.Event('pagehide'));
    dom.window.close();
  }
});

async function fixture(response: Response, withMountHook = false) {
  const dom = new JSDOM('<!doctype html><html><head></head><body><section><h2>Models &amp; Usage</h2></section></body></html>', {
    url: 'https://app.example/settings',
    runScripts: 'outside-only',
    pretendToBeVisual: true,
  });
  windows.push(dom);
  const vendorStorage = Object.freeze({ getItems: vi.fn(), updateItems: vi.fn() });
  const nativeFetch = vi.fn(async () => response);
  const calls: unknown[][] = [];
  const invoke = vi.fn(async (channel: string, ...args: unknown[]) => {
    calls.push([channel, ...args]);
    throw new Error(`Unexpected IPC: ${channel}`);
  });
  const exposeInMainWorld = vi.fn();
  const managerReload = vi.fn(async () => {});
  const managerDestroy = vi.fn();
  const managerMount = vi.fn((root: HTMLElement) => {
    root.dataset.testManager = 'mounted';
    return { reload: managerReload, destroy: managerDestroy };
  });
  if (withMountHook) (dom.window as any).__agyProviderManagerMount = managerMount;
  const xhrPrototype = dom.window.XMLHttpRequest.prototype;
  const nativeOpen = xhrPrototype.open;
  const nativeSend = xhrPrototype.send;
  Object.assign(dom.window, { nativeStorage: vendorStorage, fetch: nativeFetch });
  const dependencies: string[] = [];
  const context = dom.getInternalVMContext();
  Object.assign(context, {
    exports: {},
    require: (id: string) => {
      dependencies.push(id);
      if (id !== 'electron') throw new Error(`Unexpected preload dependency: ${id}`);
      return { ipcRenderer: { invoke }, contextBridge: { exposeInMainWorld } };
    },
    Response,
    Request,
  });
  runInContext(preload, context);
  await waitForReady(dom);
  return {
    dom, nativeFetch, vendorStorage, calls, invoke, exposeInMainWorld,
    dependencies, nativeOpen, nativeSend, managerMount, managerReload, managerDestroy,
  };
}

describe('provider manager preload compatibility', () => {
  it('accepts every provider-manager action the embedded UI can send', () => {
    const ui = readFileSync(resolve('src/providerManagerUi.ts'), 'utf8');
    const preloadSource = readFileSync(resolve('src/customPreload.ts'), 'utf8');
    // The manager calls invoke(`storage:providers-${action}`); the preload allowlist is hand-maintained,
    // so a new UI action without a matching entry fails at runtime with "Unsupported provider manager action."
    const actions = new Set([...ui.matchAll(/\b(?:call|mutate)\('([a-z0-9-]+)'/g)].map((match) => match[1]));
    expect(actions.size).toBeGreaterThan(5);
    for (const action of actions) expect(preloadSource, action).toContain(`'storage:providers-${action}'`);
  });

  it('runs with Electron alone and preserves vendor preload APIs', async () => {
    const f = await fixture(new Response());
    expect(f.dependencies).toEqual(['electron']);
    expect(f.exposeInMainWorld).not.toHaveBeenCalled();
    expect((f.dom.window as any).nativeStorage).toBe(f.vendorStorage);
    expect(Object.keys((f.dom.window as any).nativeStorage)).toEqual(['getItems', 'updateItems']);
    expect(f.invoke).not.toHaveBeenCalled();
  });

  it('mounts with an invoke-only browser bridge when event subscriptions are unavailable', async () => {
    const f = await fixture(new Response(), true);
    const host = f.dom.window.document.getElementById('agy-provider-manager-host');
    expect(host?.dataset.testManager).toBe('mounted');
    expect(f.managerMount).toHaveBeenCalledOnce();
    expect(f.invoke).not.toHaveBeenCalled();
    expect(host?.querySelector('[role="alert"]')).toBeNull();
  });

  it('leaves plain model-list responses unchanged for the host-owned catalog', async () => {
    const catalog = { models: { existing: { displayName: 'Existing', model: 'MODEL_NATIVE' } } };
    const original = new Response(JSON.stringify(catalog), { headers: { 'content-type': 'application/json' } });
    const clone = vi.spyOn(original, 'clone');
    const f = await fixture(original);
    expect(f.dom.window.fetch).toBe(f.nativeFetch);
    expect(f.dom.window.XMLHttpRequest.prototype.open).toBe(f.nativeOpen);
    expect(f.dom.window.XMLHttpRequest.prototype.send).toBe(f.nativeSend);
    const result = await f.dom.window.fetch('https://app.example/fetchAvailableModels');
    expect(result).toBe(original);
    expect(await result.json()).toEqual(catalog);
    expect(clone).not.toHaveBeenCalled();
    expect(f.calls).toEqual([]);
  });

  it.each([
    'https://app.example/exa.language_server_pb.LanguageServerService/GetAvailableModels',
    'https://app.example/LanguageServerService/GetAvailableModels',
  ])('preserves framed LanguageServer RPC response bytes: %s', async (url) => {
    const frame = new Uint8Array([0, 0, 0, 0, 3, 0x7b, 0x7d]);
    const original = new Response(frame, { headers: { 'content-type': 'application/json' } });
    const clone = vi.spyOn(original, 'clone');
    const f = await fixture(original);
    const result = await f.dom.window.fetch(url);
    expect(result).toBe(original);
    expect(clone).not.toHaveBeenCalled();
    expect(original.bodyUsed).toBe(false);
    expect(Array.from(new Uint8Array(await original.arrayBuffer()))).toEqual(Array.from(frame));
    expect(f.calls).toEqual([]);
  });

  it('does not wrap fetch/XHR for other model-list formats or endpoints', async () => {
    const responses = [
      new Response('connect stream', { headers: { 'content-type': 'application/connect+json' } }),
      new Response('event stream', { headers: { 'content-type': 'text/event-stream' } }),
      new Response('unrelated', { status: 403, headers: { 'content-type': 'application/json' } }),
    ];
    const f = await fixture(responses[0]);
    const fetch = f.dom.window.fetch;
    const responsesByUrl = new Map([
      ['https://app.example/fetchAvailableModels', responses[0]],
      ['https://app.example/GetAvailableModels', responses[1]],
      ['https://app.example/health', responses[2]],
    ]);
    f.nativeFetch.mockImplementation(async (input?: RequestInfo | URL) =>
      responsesByUrl.get(typeof input === 'string' ? input : input instanceof URL ? input.href : input?.url) || responses[2]);
    for (const [url, expected] of responsesByUrl) expect(await f.dom.window.fetch(url)).toBe(expected);
    expect(f.dom.window.fetch).toBe(fetch);
    expect(f.calls).toEqual([]);
  });
});
