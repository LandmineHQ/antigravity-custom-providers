import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { runInContext } from 'node:vm';
import { JSDOM } from 'jsdom';
import ts from 'typescript';

const compile = (path: string) => ts.transpileModule(readFileSync(resolve(path), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
}).outputText;
const providerManager = compile('src/providerManagerUi.ts');
const preload = compile('src/customPreload.ts');
const PROVIDER_ID = '10000000-0000-4000-8000-000000000001';
const MODEL_ID = '20000000-0000-4000-8000-000000000001';
const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value));

function initialState() {
  return {
    mode: 'providers',
    revision: 'revision-1',
    status: 'current',
    canInitialize: false,
    diagnostics: [],
    credentials: { [PROVIDER_ID]: { hasSavedApiKey: false, headerNames: [], revision: 'credential-revision-1' } },
    config: {
      schemaVersion: 1,
      providers: {
        daily: {
          recordId: PROVIDER_ID,
          displayName: 'Daily API',
          baseURL: 'https://provider.example/v1',
          api: 'openai-completions',
          models: [{ recordId: MODEL_ID, id: 'daily-model', name: 'Daily model', nativeRoles: [], reasoningEfforts: false }],
        },
      },
      routing: { defaultTarget: 'origin', rules: [] },
    },
  };
}

type FixtureOptions = {
  html?: string;
  path?: string;
  state?: ReturnType<typeof initialState>;
  installUi?: boolean;
  hook?: ((...args: any[]) => unknown) | null;
  ipcEvents?: boolean;
};
const windows: JSDOM[] = [];
const delay = (ms = 0) => new Promise<void>((resolveDelay) => setTimeout(resolveDelay, ms));

afterEach(() => {
  for (const dom of windows.splice(0)) {
    dom.window.dispatchEvent(new dom.window.Event('pagehide'));
    dom.window.close();
  }
});

async function fixture(options: FixtureOptions = {}) {
  const dom = new JSDOM(`<!doctype html><html><head></head><body>${options.html ??
    '<section id="settings"><h2>Models &amp; Usage</h2></section>'}</body></html>`, {
    url: `https://app.example${options.path ?? '/settings'}`,
    runScripts: 'outside-only',
    pretendToBeVisual: true,
  });
  windows.push(dom);
  let state = copy(options.state ?? initialState());
  const calls: unknown[][] = [];
  const handler = (channel: string, payload?: any): unknown => {
    if (channel === 'storage:providers-get') return copy(state);
    if (channel === 'storage:providers-refresh') return { state: 'confirmed' };
    if (channel === 'storage:providers-preview-migration') return {
      token: 'migration-preview-token',
      preview: { config: copy(state.config), warnings: ['Check the migration preview before confirming.'] },
    };
    if (channel === 'storage:providers-confirm-migration') {
      state = { ...state, mode: 'providers', config: copy(payload?.config ?? state.config) };
      return copy(state);
    }
    if (channel === 'storage:providers-save') {
      const next = copy(state);
      if (payload.base) {
        const oldId = Object.keys(next.config.providers).find((id) =>
          next.config.providers[id].recordId === payload.base.provider.recordId);
        if (oldId) delete next.config.providers[oldId];
      }
      next.config.providers[payload.draft.providerId] = copy(payload.draft.provider);
      next.revision = 'revision-2';
      state = next;
      return copy(state);
    }
    if (channel.startsWith('storage:providers-')) return copy(state);
    throw new Error(`Unexpected IPC: ${channel}`);
  };
  const invoke = vi.fn(async (channel: string, ...args: unknown[]) => {
    calls.push([channel, ...args]);
    return handler(channel, args[0]);
  });
  const eventListeners = new Map<string, ((...args: unknown[]) => void)[]>();
  const eventOn = vi.fn((channel: string, listener: (...args: unknown[]) => void) => {
    eventListeners.set(channel, [...(eventListeners.get(channel) || []), listener]);
  });
  const eventRemove = vi.fn((channel: string, listener: (...args: unknown[]) => void) => {
    eventListeners.set(channel, (eventListeners.get(channel) || []).filter((current) => current !== listener));
  });
  const emitEvent = (channel = 'storage:providers-changed') => {
    for (const listener of [...(eventListeners.get(channel) || [])]) listener({});
  };
  const ipcRenderer = options.ipcEvents ? { invoke, on: eventOn, removeListener: eventRemove } : { invoke };
  const originalStorage = Object.freeze({ getItems: vi.fn(), updateItems: vi.fn() });
  const nativeFetch = vi.fn(async () => new Response('{"models":{}}', {
    headers: { 'content-type': 'application/json' },
  }));
  const xhrPrototype = dom.window.XMLHttpRequest.prototype;
  const originalXhrOpen = xhrPrototype.open;
  const originalXhrSend = xhrPrototype.send;
  Object.assign(dom.window, { nativeStorage: originalStorage, fetch: nativeFetch });
  const context = dom.getInternalVMContext();
  const dependencies: string[] = [];
  Object.assign(context, {
    exports: {},
    require: (id: string) => {
      dependencies.push(id);
      if (id !== 'electron') throw new Error(`Sandbox dependency: ${id}`);
      return { ipcRenderer };
    },
    Response,
    Request,
  });

  let mountHook: ReturnType<typeof vi.fn> | undefined;
  if (options.installUi !== false) {
    runInContext(providerManager, context);
    const realMount = (dom.window as unknown as { __agyProviderManagerMount: (...args: any[]) => unknown })
      .__agyProviderManagerMount;
    if (options.hook === null) delete (dom.window as unknown as { __agyProviderManagerMount?: unknown }).__agyProviderManagerMount;
    else if (options.hook) (dom.window as unknown as { __agyProviderManagerMount: unknown }).__agyProviderManagerMount = options.hook;
    else {
      mountHook = vi.fn((...args: any[]) => realMount(...args));
      (dom.window as unknown as { __agyProviderManagerMount: unknown }).__agyProviderManagerMount = mountHook;
    }
  }
  runInContext(preload, context);
  if (dom.window.document.readyState === 'loading') {
    await new Promise<void>((resolveReady) => dom.window.addEventListener('DOMContentLoaded', () => resolveReady(), { once: true }));
  }
  await delay(0);
  const document = dom.window.document;
  const host = () => document.getElementById('agy-provider-manager-host');
  function field<T extends HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement = HTMLInputElement>(name: string): T {
    const element = host()?.querySelector(`[data-field="${name}"]`);
    expect(element, `Missing provider manager field ${name}`).toBeTruthy();
    return element as T;
  }
  function setField(name: string, value: string): void {
    const element = field(name);
    element.value = value;
    element.dispatchEvent(new dom.window.Event(element.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
  }
  function click(action: string): void {
    const element = host()?.querySelector<HTMLButtonElement>(`[data-action="${action}"]`);
    expect(element, `Missing provider manager action ${action}`).toBeTruthy();
    element!.click();
  }
  async function ready(): Promise<void> {
    await vi.waitFor(() => expect(invoke).toHaveBeenCalledWith('storage:providers-get'));
    await vi.waitFor(() => expect(host()?.textContent).not.toContain('正在载入配置'));
    // Saved providers start collapsed; these cases exercise the editor itself.
    host()?.querySelector<HTMLButtonElement>('[data-action^="edit-provider-"]')?.click();
  }
  return {
    dom, document, invoke, calls, dependencies, field, setField, click, ready, host, mountHook,
    getState: () => state, nativeFetch, originalStorage, originalXhrOpen, originalXhrSend,
    eventOn, eventRemove, emitEvent, eventListeners,
  };
}

describe('provider manager preload integration', () => {
  it('loads the browser mount with an invoke-only bridge and imports no runtime module except Electron', async () => {
    const f = await fixture();
    await f.ready();
    expect(typeof (f.dom.window as any).__agyProviderManagerMount).toBe('function');
    expect(f.dependencies).toEqual(['electron']);
    expect(f.host()?.querySelector('form')).not.toBeNull();
    expect(f.host()?.querySelectorAll('[data-model-record-id]')).toHaveLength(1);
    expect(f.host()?.textContent).toContain('Daily API');
    expect(f.invoke).toHaveBeenCalledWith('storage:providers-get');
  });

  it('only mounts inside an explicit Settings surface or the settings route with Models & Usage', async () => {
    const chat = await fixture({
      html: '<main data-testid="conversation-view"><h2>Models &amp; Usage</h2><p>MCP Servers</p></main><nav><button>Models &amp; Usage</button></nav>',
      path: '/c/chat',
    });
    expect(chat.host()).toBeNull();
    expect(chat.invoke).not.toHaveBeenCalled();

    const mcp = await fixture({
      html: '<section id="settings"><h2>MCP Servers</h2><button>Refresh</button></section>',
      path: '/settings',
    });
    expect(mcp.host()).toBeNull();
    expect(mcp.invoke).not.toHaveBeenCalled();

    const modal = await fixture({
      html: '<div role="dialog" aria-label="Settings"><section id="models"><h2><span>Models &amp; Usage</span></h2></section></div>',
      path: '/c/chat',
    });
    await modal.ready();
    expect(modal.document.querySelector('#models > #agy-provider-manager-host')).not.toBeNull();
    expect(modal.document.querySelector('[data-testid="conversation-view"] #agy-provider-manager-host')).toBeNull();
  });

  it('mounts on Antigravity 2.43+ split Models screen across locales and unmounts on Usage', async () => {
    const f = await fixture({
      html: `<div role="dialog" aria-label="设置" class="agy-dialog settings-modal-container">
        <div data-testid="settings-sidebar">
          <button type="button" data-testid="settings-nav-item-Models" aria-current="page"><span>模型</span></button>
          <button type="button" data-testid="settings-nav-item-Usage"><span>用量</span></button>
        </div>
        <div data-testid="settings-main-scroller"><div class="grow w-full">
          <div id="models-pane" style="display:block">
            <div class="w-full h-full overflow-y-auto">
              <div id="models-inner" class="p-6 flex flex-col gap-4 w-full max-w-2xl mx-auto">
                <div class="flex flex-col gap-2"><div><div>
                  <h2>模型</h2><div>配置模型选择和编排器路由。</div>
                </div></div></div>
                <div class="flex flex-col gap-8 w-full">
                  <div class="space-y-2">
                    <h3>模型选择</h3>
                    <div id="models-orchestrator-mode" data-testid="orchestrator-mode"></div>
                  </div>
                </div>
              </div>
            </div>
          </div>
          <div id="usage-pane" style="display:none">
            <div id="usage-inner" class="p-6 flex flex-col gap-4 w-full max-w-2xl mx-auto">
              <h2>用量</h2>
              <div data-testid="models-quota-section"><h3>模型额度</h3></div>
            </div>
          </div>
        </div></div>
      </div>`,
      path: '/c/chat',
    });
    await f.ready();
    const modelsInner = f.document.getElementById('models-inner')!;
    const host = f.host()!;
    expect(host.parentElement).toBe(modelsInner);
    expect(modelsInner.lastElementChild).toBe(host);
    expect(f.document.getElementById('usage-inner')!.querySelector('#agy-provider-manager-host')).toBeNull();

    // Switching to Usage hides the Models pane and updates aria-current.
    f.document.getElementById('models-pane')!.style.display = 'none';
    f.document.getElementById('usage-pane')!.style.display = 'block';
    f.document.querySelector('[data-testid="settings-nav-item-Models"]')!.removeAttribute('aria-current');
    f.document.querySelector('[data-testid="settings-nav-item-Usage"]')!.setAttribute('aria-current', 'page');
    await vi.waitFor(() => expect(f.host()).toBeNull());

    // Switching back to Models remounts in the same NW column.
    f.document.getElementById('usage-pane')!.style.display = 'none';
    f.document.getElementById('models-pane')!.style.display = 'block';
    f.document.querySelector('[data-testid="settings-nav-item-Usage"]')!.removeAttribute('aria-current');
    f.document.querySelector('[data-testid="settings-nav-item-Models"]')!.setAttribute('aria-current', 'page');
    await vi.waitFor(() => expect(f.host()?.parentElement).toBe(modelsInner));
  });

  it('mounts on /settings-standalone and sidebar-less Models screen with English "Models" heading', async () => {
    const standalone = await fixture({
      html: `<div data-testid="settings-main-scroller"><div class="grow w-full">
        <div id="standalone-inner" class="p-6 flex flex-col gap-4 w-full max-w-2xl mx-auto">
          <div><h2>Models</h2><div>Configure model selection and orchestrator routing.</div></div>
          <div><div id="guidedModelSelection"></div></div>
        </div>
      </div></div>`,
      path: '/settings-standalone',
    });
    await standalone.ready();
    expect(standalone.host()?.parentElement).toBe(standalone.document.getElementById('standalone-inner'));

    const mobile = await fixture({
      html: `<div class="settings-modal-container"><div id="mobile-models"><h2>Models</h2></div></div>`,
      path: '/c/chat',
    });
    await mobile.ready();
    expect(mobile.host()?.parentElement).toBe(mobile.document.getElementById('mobile-models'));
  });

  it.each(['div', 'section'])('mounts below all native content outside the %s title toolbar', async (headerTag) => {
    const f = await fixture({
      html: `<div role="dialog" aria-label="Settings"><h1>Settings</h1>
        <nav><button>Models</button></nav><div id="models-page" style="display:flex;flex-direction:column">
        <${headerTag} id="page-header"><h2><div id="title-toolbar" style="display:flex;align-items:center">
        <span>Models &amp; Usage</span><button>Refresh quota</button></div></h2>
        <p>Manage your model quota and credits.</p></${headerTag}>
        <div id="plan"><h3>Plan</h3><p>Your plan</p></div>
        <div id="quota"><h3>Model Quota</h3><p>Quota details</p></div></div></div>`,
      path: '/c/chat',
    });
    await f.ready();
    const page = f.document.getElementById('models-page')!;
    const host = f.host()!;
    expect(host.parentElement).toBe(page);
    expect(page.lastElementChild).toBe(host);
    expect(f.document.querySelector('#title-toolbar #agy-provider-manager-host')).toBeNull();
    expect(f.document.getElementById('title-toolbar')!.children).toHaveLength(2);
    expect(host.style.display).toBe('block');
    expect(host.style.width).toBe('100%');
    expect(host.style.alignSelf).toBe('stretch');
    expect(host.style.gridColumn).toBe('1 / -1');

    f.setField('provider-display-name', 'Unsaved layout draft');
    const name = f.field('provider-display-name');
    const lateQuota = f.document.createElement('div');
    const lateHeading = f.document.createElement('h3');
    lateHeading.textContent = 'Credits';
    lateQuota.append(lateHeading);
    page.append(lateQuota);
    await vi.waitFor(() => expect(page.lastElementChild).toBe(host));
    expect(host.previousElementSibling).toBe(lateQuota);
    expect(f.mountHook).toHaveBeenCalledOnce();
    expect(f.field('provider-display-name')).toBe(name);
    expect(name.value).toBe('Unsaved layout draft');
  });

  it('uses provider service IPC actions and sends native refresh after a committed mutation', async () => {
    const f = await fixture();
    await f.ready();
    f.setField('model-0-name', 'Edited model');
    f.click('save-provider');
    await vi.waitFor(() => expect(f.invoke).toHaveBeenCalledWith('storage:providers-save', expect.any(Object)));
    await vi.waitFor(() => expect(f.invoke).toHaveBeenCalledWith('storage:providers-refresh'));
    const save = f.calls.find(([channel]) => channel === 'storage:providers-save')?.[1] as any;
    expect(save.draft.provider.models[0].name).toBe('Edited model');
    expect(f.getState().config.providers.daily.models[0].name).toBe('Edited model');
    expect(f.calls.every(([channel]) => String(channel).startsWith('storage:providers-'))).toBe(true);
  });

  it('creates provider and model records through inline DOM forms without opening a modal', async () => {
    const f = await fixture({ state: { ...initialState(), config: {
      schemaVersion: 1, providers: {}, routing: { defaultTarget: 'origin', rules: [] },
    } } });
    await f.ready();
    f.click('add-provider');
    expect(f.host()?.querySelector('form')).not.toBeNull();
    f.setField('provider-id', 'new-service');
    f.setField('provider-display-name', 'New service');
    f.setField('provider-base-url', 'https://new.example/v1');
    f.click('add-model');
    f.setField('model-0-id', 'model-v1');
    f.click('save-provider');
    await vi.waitFor(() => expect(f.invoke).toHaveBeenCalledWith('storage:providers-save', expect.any(Object)));
    const payload = f.calls.find(([channel]) => channel === 'storage:providers-save')?.[1] as any;
    expect(payload.draft.providerId).toBe('new-service');
    expect(payload.draft.provider.models[0].id).toBe('model-v1');
    expect(f.host()?.querySelector('[role="dialog"],#agy-modal-overlay,#agy-modal-card')).toBeNull();
    expect(f.host()?.textContent).not.toMatch(/Remote gateway|Native model redirects|fallback editor/i);
  });

  it('shows legacy migration preview without automatically initializing or migrating', async () => {
    const legacy = { ...initialState(), mode: 'legacy', status: 'missing', canInitialize: false };
    const f = await fixture({ state: legacy });
    await f.ready();
    expect(f.host()?.textContent).toContain('旧配置迁移预览');
    expect(f.invoke).not.toHaveBeenCalledWith('storage:providers-preview-migration');
    expect(f.invoke).not.toHaveBeenCalledWith('storage:providers-confirm-migration');
    expect(f.invoke).not.toHaveBeenCalledWith('storage:providers-initialize');
    f.click('preview-migration');
    await vi.waitFor(() => expect(f.host()?.querySelector('[data-preview="migration"]')).not.toBeNull());
    expect(f.invoke).toHaveBeenCalledWith('storage:providers-preview-migration', {});
    expect(f.invoke).not.toHaveBeenCalledWith('storage:providers-confirm-migration', expect.anything());
    expect(f.host()?.querySelector('[role="dialog"],#agy-modal-overlay')).toBeNull();
  });

  it('keeps the same manager root, controller and dirty draft through DOM churn and renderer replacement', async () => {
    const f = await fixture();
    await f.ready();
    const host = f.host()!;
    const name = f.field('provider-display-name');
    f.setField('provider-display-name', 'Unsaved draft');
    const getCount = () => f.calls.filter(([channel]) => channel === 'storage:providers-get').length;
    const initialReads = getCount();

    f.document.getElementById('settings')!.setAttribute('data-state', 'hydrated');
    f.document.getElementById('settings')!.append(f.document.createElement('small'));
    await delay(140);
    expect(f.mountHook).toHaveBeenCalledOnce();
    expect(f.host()).toBe(host);
    expect(f.field('provider-display-name')).toBe(name);
    expect(f.field('provider-display-name').value).toBe('Unsaved draft');
    expect(getCount()).toBe(initialReads);

    const settings = f.document.getElementById('settings')!;
    settings.innerHTML = '<h2>Models &amp; Usage</h2><p>Renderer refreshed the panel</p>';
    await delay(140);
    expect(f.host()).toBe(host);
    expect(f.mountHook).toHaveBeenCalledOnce();
    expect(f.field('provider-display-name')).toBe(name);
    expect(f.field('provider-display-name').value).toBe('Unsaved draft');
    expect(getCount()).toBe(initialReads);
  });

  it('reloads external provider changes, preserves dirty drafts and removes its listener on pagehide', async () => {
    const f = await fixture({ ipcEvents: true });
    await f.ready();
    expect(f.eventOn).toHaveBeenCalledOnce();
    expect(f.eventOn).toHaveBeenCalledWith('storage:providers-changed', expect.any(Function));
    f.setField('provider-display-name', 'Unsaved local draft');
    const readsBeforeChange = f.calls.filter(([channel]) => channel === 'storage:providers-get').length;
    const externalState = f.getState();
    externalState.revision = 'revision-from-another-window';
    (externalState.config.providers as Record<string, unknown>).secondary = {
      recordId: '10000000-0000-4000-8000-000000000002',
      displayName: 'External provider',
      baseURL: 'https://external.example/v1',
      api: 'openai-completions',
      models: [{ recordId: '20000000-0000-4000-8000-000000000002', id: 'external-model', reasoningEfforts: false }],
    };

    f.emitEvent();
    await vi.waitFor(() => expect(f.calls.filter(([channel]) => channel === 'storage:providers-get')).toHaveLength(readsBeforeChange + 1));
    await vi.waitFor(() => expect(f.host()?.querySelector('[data-action="edit-provider-10000000-0000-4000-8000-000000000002"]')).not.toBeNull());
    expect(f.field('provider-display-name').value).toBe('Unsaved local draft');
    expect(f.mountHook).toHaveBeenCalledOnce();

    const listener = f.eventOn.mock.calls[0][1];
    f.dom.window.dispatchEvent(new f.dom.window.Event('pagehide'));
    expect(f.eventRemove).toHaveBeenCalledWith('storage:providers-changed', listener);
    expect(f.eventListeners.get('storage:providers-changed')).toEqual([]);
    const readsAfterTeardown = f.calls.filter(([channel]) => channel === 'storage:providers-get').length;
    f.emitEvent();
    await delay();
    expect(f.calls.filter(([channel]) => channel === 'storage:providers-get')).toHaveLength(readsAfterTeardown);
  });

  it('ignores provider change events after the settings manager unmounts', async () => {
    const f = await fixture({ ipcEvents: true });
    await f.ready();
    f.document.getElementById('settings')!.remove();
    await delay(140);
    expect(f.host()).toBeNull();
    const readsAfterUnmount = f.calls.filter(([channel]) => channel === 'storage:providers-get').length;
    f.emitEvent();
    await delay();
    expect(f.calls.filter(([channel]) => channel === 'storage:providers-get')).toHaveLength(readsAfterUnmount);
  });

  it('destroys the mounted controller on settings unmount and pagehide', async () => {
    const unmounted = await fixture();
    await unmounted.ready();
    const controller = unmounted.mountHook!.mock.results[0].value;
    const destroy = vi.spyOn(controller, 'destroy');
    unmounted.document.getElementById('settings')!.remove();
    await delay(140);
    expect(destroy).toHaveBeenCalledOnce();
    expect(unmounted.host()).toBeNull();

    const page = await fixture();
    await page.ready();
    const pageController = page.mountHook!.mock.results[0].value;
    const pageDestroy = vi.spyOn(pageController, 'destroy');
    page.dom.window.dispatchEvent(new page.dom.window.Event('pagehide'));
    expect(pageDestroy).toHaveBeenCalledOnce();
    expect(page.host()).toBeNull();
  });

  it('reports missing and failing global mount hooks in the settings surface', async () => {
    const missing = await fixture({ installUi: false });
    expect(missing.host()?.querySelector('[role="alert"]')?.textContent).toContain('could not be loaded');
    expect(missing.invoke).not.toHaveBeenCalled();

    const failed = await fixture({ hook: () => { throw new Error('mount hook failed'); } });
    expect(failed.host()?.querySelector('[role="alert"]')?.textContent).toBe('mount hook failed');
    expect(failed.invoke).not.toHaveBeenCalled();
  });

  it('does not patch native fetch or XHR and leaves model catalog JSON untouched', async () => {
    const f = await fixture();
    await f.ready();
    const xhr = f.dom.window.XMLHttpRequest.prototype;
    expect(f.dom.window.fetch).toBe(f.nativeFetch);
    expect(xhr.open).toBe(f.originalXhrOpen);
    expect(xhr.send).toBe(f.originalXhrSend);

    const catalog = { models: { 'native-model': { displayName: 'Native model', model: 'MODEL_NATIVE' } } };
    const response = new Response(JSON.stringify(catalog), { headers: { 'content-type': 'application/json' } });
    f.nativeFetch.mockResolvedValueOnce(response);
    const result = await f.dom.window.fetch('https://app.example/fetchAvailableModels');
    expect(result).toBe(response);
    expect(await result.json()).toEqual(catalog);
    expect(f.invoke).not.toHaveBeenCalledWith('storage:get-custom-models');
    expect(f.invoke.mock.calls.some(([channel]) => String(channel).includes('custom-model'))).toBe(false);
  });

  it('keeps framed internal LanguageServer responses opaque and unread', async () => {
    const f = await fixture();
    await f.ready();
    const frame = new Uint8Array([0, 0, 0, 0, 3, 0x7b, 0x7d]);
    const response = new Response(frame, { headers: { 'content-type': 'application/json' } });
    const clone = vi.spyOn(response, 'clone');
    f.nativeFetch.mockResolvedValueOnce(response);
    const url = 'https://app.example/exa.language_server_pb.LanguageServerService/GetAvailableModels';
    const forwarded = await f.dom.window.fetch(url);
    expect(forwarded).toBe(response);
    expect(clone).not.toHaveBeenCalled();
    expect(response.bodyUsed).toBe(false);
    expect(Array.from(new Uint8Array(await response.arrayBuffer()))).toEqual(Array.from(frame));
    expect(f.invoke).not.toHaveBeenCalledWith('storage:get-custom-models');
  });
});
