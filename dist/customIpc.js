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
function registerCustomModelHandlers(getNativeWindows = () => electron_1.BrowserWindow.getAllWindows()) {
    const manager = (0, modelManagement_1.createModelManager)(path.join(electron_1.app.getPath('home'), '.gemini', 'antigravity'), cryptoStore, (url) => electron_1.shell.openExternal(url));
    const providers = (0, providerManagement_1.createProviderManagement)(manager, cryptoStore, { refresh: async () => {
            // The addon no longer injects a native refresh hook: tell open windows the configuration
            // changed and let the language server's next catalog fetch pick the models up, exactly like
            // the original version-agnostic integration.
            const windows = getNativeWindows().filter((win) => !win.isDestroyed());
            for (const win of windows)
                win.webContents.send('storage:providers-changed');
            return { confirmed: false, deferred: true, windows: windows.length,
                reason: 'Saved. The native picker shows the change on its next catalog refresh.' };
        } });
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