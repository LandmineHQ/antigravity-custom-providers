/** Addon-owned channels only; vendor desktop APIs are left intact. */
import { app, ipcMain, shell, BrowserWindow } from 'electron';
import * as path from 'node:path';
import * as cryptoStore from './cryptoStore';
import { createModelManager } from './modelManagement';
import { createModelActions } from './modelActions';
import { createProviderManagement } from './providerManagement';
import { connectNativeSelectionRelay, getProviderNativeSelectionHost, type NativeSelectionRelay } from './providerNativeSelection';
import { randomUUID } from 'node:crypto';

type NativeFrontendWindow = Pick<ReturnType<typeof BrowserWindow.getAllWindows>[number], 'isDestroyed' | 'webContents'>;
export type NativeFrontendWindows = () => NativeFrontendWindow[];

export function registerCustomModelHandlers(getNativeWindows: NativeFrontendWindows = () => BrowserWindow.getAllWindows()): void {
  const manager = createModelManager(path.join(app.getPath('home'), '.gemini', 'antigravity'), cryptoStore, (url) =>
    shell.openExternal(url),
  );
  const publishedVariantIds = new WeakMap<object, Set<string>>();
  const providers = createProviderManagement(manager, cryptoStore, { refresh: async () => {
    const windows = getNativeWindows().filter((win) => !win.isDestroyed());
    if (!windows.length) throw new Error('No active native frontend can confirm a model refresh.');
    const catalog = providers.runtime.nativeCatalog();
    const expected = catalog.variants.map((variant) => variant.catalogId);
    const currentIds = new Set(expected);
    const results = await Promise.allSettled(windows.map(async (win) => {
      // A successful sibling must not erase this window's pending deletion checks.
      const removed = [...(publishedVariantIds.get(win.webContents) || [])].filter((id) => !currentIds.has(id));
      const result = await win.webContents.executeJavaScript<{ confirmed?: boolean; verifiedModelCount?: number }>(
        `(async()=>{const bridge=globalThis.__agyNativeModelBridge;if(!bridge?.refresh)throw new Error('Native model refresh bridge is unavailable');if(!bridge.capabilities?.roles)throw new Error('Native role refresh bridge is unavailable');return bridge.refresh(${JSON.stringify(expected)},${JSON.stringify(removed)},${JSON.stringify(catalog.roles)});})()`,
        false,
      );
      if (result?.confirmed === true) publishedVariantIds.set(win.webContents, currentIds);
      return result;
    }));
    const confirmed = results.filter((result) => result.status === 'fulfilled' && result.value?.confirmed === true);
    if (!confirmed.length) throw new Error('Native model refresh was not confirmed.');
    for (const win of windows) win.webContents.send('storage:providers-changed');
    return { confirmed: true, windows: confirmed.length };
  } });
  const selectionHost = getProviderNativeSelectionHost(providers.runtime);
  const relays = new Map<object, NativeSelectionRelay>();
  const attachedWindows = new WeakSet<object>();
  const attachWindow = (win: ReturnType<typeof BrowserWindow.getAllWindows>[number], startNow = false) => {
    if (typeof win.webContents.executeJavaScript !== 'function' || attachedWindows.has(win)) return;
    attachedWindows.add(win);
    const scopeId = `desktop-${randomUUID()}`;
    let attachmentVersion = 0;
    const attach = async () => {
      const version = ++attachmentVersion;
      const previous = relays.get(win);
      if (previous) { relays.delete(win); await previous.close(); }
      if (win.isDestroyed() || version !== attachmentVersion) return;
      const relay = connectNativeSelectionRelay(selectionHost, (source) => win.webContents.executeJavaScript(source, false),
        { scopeId, onError: () => console.warn('[Model Patch] Native selection synchronization is unavailable; refresh the native page before custom generation.') });
      relays.set(win, relay);
      try { await relay.ready; } catch { /* Unsupported frontend stays visibly unavailable; no guessed session binding. */ }
    };
    win.webContents.on('did-finish-load', () => { void attach(); });
    win.on('closed', () => {
      attachmentVersion++;
      const relay = relays.get(win); relays.delete(win); if (relay) void relay.close();
    });
    if (startNow) void attach();
  };
  if (typeof app.on === 'function') {
    app.on('browser-window-created', (_event, win) => attachWindow(win as ReturnType<typeof BrowserWindow.getAllWindows>[number]));
    app.on('will-quit', () => { for (const relay of relays.values()) void relay.close(); relays.clear(); });
  }
  for (const win of BrowserWindow.getAllWindows()) attachWindow(win, true);
  let observedRevision: string | undefined;
  let observedStatus: string | undefined;
  let notification: ReturnType<typeof setTimeout> | undefined;
  providers.runtime.config.subscribe((state) => {
    if (state.revision === observedRevision && state.status === observedStatus) return;
    observedRevision = state.revision; observedStatus = state.status;
    for (const win of getNativeWindows()) if (typeof win.isDestroyed !== 'function' || !win.isDestroyed())
      win.webContents.send('storage:providers-changed');
    if (state.status !== 'current') return;
    if (notification) clearTimeout(notification);
    notification = setTimeout(() => { notification = undefined; void providers.actions()['storage:providers-refresh'](); }, 120);
    notification.unref?.();
  });
  if (providers.runtime.enabled()) {
    try { providers.runtime.watch(); }
    catch { console.warn('[Model Patch] Provider configuration is unavailable; repair the YAML file before using custom models.'); }
  }
  const handle = (channel: string, action: (...args: unknown[]) => unknown) => {
    ipcMain.handle(channel, async (_event, ...args) => {
      try {
        return await action(...args);
      } catch (error) {
        if (channel === 'storage:get-custom-models' || channel === 'storage:export-custom-models') throw error;
        const status = (error as { status?: number }).status;
        const raw = (error as { conflicts?: unknown }).conflicts;
        const conflicts = Array.isArray(raw) ? raw.slice(0, 100).filter((item) => item &&
          typeof item.path === 'string' && ['edit/edit', 'delete/edit'].includes(item.kind))
          .map((item) => ({ path: item.path.replace(/[\u0000-\u001f\u007f]/g, '').slice(0, 512), kind: item.kind })) : [];
        return { success: false, error: (error as Error).message, ...(status ? { status } : {}),
          ...(conflicts.length ? { conflicts } : {}) };
      }
    });
  };
  for (const [channel, action] of Object.entries(createModelActions(manager, providers.actions()))) handle(channel, action);
}
