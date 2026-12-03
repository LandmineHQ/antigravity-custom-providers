"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
Object.defineProperty(exports, "__esModule", { value: true });
exports.registerCustomModelHandlers = registerCustomModelHandlers;
/** Addon-owned channels only; vendor desktop APIs are left intact. */
const electron_1 = require("electron");
const path = __importStar(require("node:path"));
const cryptoStore = __importStar(require("./cryptoStore"));
const modelManagement_1 = require("./modelManagement");
const modelActions_1 = require("./modelActions");
const providerManagement_1 = require("./providerManagement");
const providerNativeSelection_1 = require("./providerNativeSelection");
const node_crypto_1 = require("node:crypto");
function registerCustomModelHandlers(getNativeWindows = () => electron_1.BrowserWindow.getAllWindows()) {
    const manager = (0, modelManagement_1.createModelManager)(path.join(electron_1.app.getPath('home'), '.gemini', 'antigravity'), cryptoStore, (url) => electron_1.shell.openExternal(url));
    const publishedVariantIds = new WeakMap();
    const providers = (0, providerManagement_1.createProviderManagement)(manager, cryptoStore, { refresh: async () => {
            const windows = getNativeWindows().filter((win) => !win.isDestroyed());
            if (!windows.length)
                throw new Error('No active native frontend can confirm a model refresh.');
            const catalog = providers.runtime.nativeCatalog();
            const expected = catalog.variants.map((variant) => variant.catalogId);
            const currentIds = new Set(expected);
            const results = await Promise.allSettled(windows.map(async (win) => {
                // A successful sibling must not erase this window's pending deletion checks.
                const removed = [...(publishedVariantIds.get(win.webContents) || [])].filter((id) => !currentIds.has(id));
                const result = await win.webContents.executeJavaScript(`(async()=>{const bridge=globalThis.__agyNativeModelBridge;if(!bridge?.refresh)throw new Error('Native model refresh bridge is unavailable');if(!bridge.capabilities?.roles)throw new Error('Native role refresh bridge is unavailable');return bridge.refresh(${JSON.stringify(expected)},${JSON.stringify(removed)},${JSON.stringify(catalog.roles)});})()`, false);
                if (result?.confirmed === true)
                    publishedVariantIds.set(win.webContents, currentIds);
                return result;
            }));
            const confirmed = results.filter((result) => result.status === 'fulfilled' && result.value?.confirmed === true);
            if (!confirmed.length)
                throw new Error('Native model refresh was not confirmed.');
            for (const win of windows)
                win.webContents.send('storage:providers-changed');
            return { confirmed: true, windows: confirmed.length };
        } });
    const selectionHost = (0, providerNativeSelection_1.getProviderNativeSelectionHost)(providers.runtime);
    const relays = new Map();
    const attachedWindows = new WeakSet();
    const attachWindow = (win, startNow = false) => {
        if (typeof win.webContents.executeJavaScript !== 'function' || attachedWindows.has(win))
            return;
        attachedWindows.add(win);
        const scopeId = `desktop-${(0, node_crypto_1.randomUUID)()}`;
        let attachmentVersion = 0;
        const attach = async () => {
            const version = ++attachmentVersion;
            const previous = relays.get(win);
            if (previous) {
                relays.delete(win);
                await previous.close();
            }
            if (win.isDestroyed() || version !== attachmentVersion)
                return;
            const relay = (0, providerNativeSelection_1.connectNativeSelectionRelay)(selectionHost, (source) => win.webContents.executeJavaScript(source, false), { scopeId, onError: () => console.warn('[Model Patch] Native selection synchronization is unavailable; refresh the native page before custom generation.') });
            relays.set(win, relay);
            try {
                await relay.ready;
            }
            catch { /* Unsupported frontend stays visibly unavailable; no guessed session binding. */ }
        };
        win.webContents.on('did-finish-load', () => { void attach(); });
        win.on('closed', () => {
            attachmentVersion++;
            const relay = relays.get(win);
            relays.delete(win);
            if (relay)
                void relay.close();
        });
        if (startNow)
            void attach();
    };
    if (typeof electron_1.app.on === 'function') {
        electron_1.app.on('browser-window-created', (_event, win) => attachWindow(win));
        electron_1.app.on('will-quit', () => { for (const relay of relays.values())
            void relay.close(); relays.clear(); });
    }
    for (const win of electron_1.BrowserWindow.getAllWindows())
        attachWindow(win, true);
    let observedRevision;
    let observedStatus;
    let notification;
    providers.runtime.config.subscribe((state) => {
        if (state.revision === observedRevision && state.status === observedStatus)
            return;
        observedRevision = state.revision;
        observedStatus = state.status;
        for (const win of getNativeWindows())
            if (typeof win.isDestroyed !== 'function' || !win.isDestroyed())
                win.webContents.send('storage:providers-changed');
        if (state.status !== 'current')
            return;
        if (notification)
            clearTimeout(notification);
        notification = setTimeout(() => { notification = undefined; void providers.actions()['storage:providers-refresh'](); }, 120);
        notification.unref?.();
    });
    if (providers.runtime.enabled()) {
        try {
            providers.runtime.watch();
        }
        catch {
            console.warn('[Model Patch] Provider configuration is unavailable; repair the YAML file before using custom models.');
        }
    }
    const handle = (channel, action) => {
        electron_1.ipcMain.handle(channel, async (_event, ...args) => {
            try {
                return await action(...args);
            }
            catch (error) {
                if (channel === 'storage:get-custom-models' || channel === 'storage:export-custom-models')
                    throw error;
                const status = error.status;
                const raw = error.conflicts;
                const conflicts = Array.isArray(raw) ? raw.slice(0, 100).filter((item) => item &&
                    typeof item.path === 'string' && ['edit/edit', 'delete/edit'].includes(item.kind))
                    .map((item) => ({ path: item.path.replace(/[\u0000-\u001f\u007f]/g, '').slice(0, 512), kind: item.kind })) : [];
                return { success: false, error: error.message, ...(status ? { status } : {}),
                    ...(conflicts.length ? { conflicts } : {}) };
            }
        });
    };
    for (const [channel, action] of Object.entries((0, modelActions_1.createModelActions)(manager, providers.actions())))
        handle(channel, action);
}
//# sourceMappingURL=customIpc.js.map