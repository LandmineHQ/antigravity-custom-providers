/** Addon-owned channels only; vendor desktop APIs are left intact. */
import { app, ipcMain, shell, BrowserWindow } from 'electron';
import * as path from 'node:path';
import * as cryptoStore from './cryptoStore';
import { createModelManager } from './modelManagement';
import { createModelActions } from './modelActions';
import { createProviderManagement } from './providerManagement';

type NativeFrontendWindow = Pick<ReturnType<typeof BrowserWindow.getAllWindows>[number], 'isDestroyed' | 'webContents'>;
export type NativeFrontendWindows = () => NativeFrontendWindow[];

export function registerCustomModelHandlers(getNativeWindows: NativeFrontendWindows = () => BrowserWindow.getAllWindows()): void {
  const manager = createModelManager(path.join(app.getPath('home'), '.gemini', 'antigravity'), cryptoStore, (url) =>
    shell.openExternal(url),
  );
  const providers = createProviderManagement(manager, cryptoStore, { refresh: async () => {
    // The addon no longer injects a native refresh hook: tell open windows the configuration
    // changed and let the language server's next catalog fetch pick the models up, exactly like
    // the original version-agnostic integration.
    const windows = getNativeWindows().filter((win) => !win.isDestroyed());
    for (const win of windows) win.webContents.send('storage:providers-changed');
    return { confirmed: false, deferred: true, windows: windows.length,
      reason: 'Saved. The native picker shows the change on its next catalog refresh.' };
  } });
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
