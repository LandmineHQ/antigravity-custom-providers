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
exports.NATIVE_MODEL_REDIRECTS_FILE = void 0;
exports.readNativeModelRedirects = readNativeModelRedirects;
exports.saveNativeModelRedirects = saveNativeModelRedirects;
/** Exact generation-only redirects; credentials remain in the saved model store. */
const fs = __importStar(require("node:fs"));
const path = __importStar(require("node:path"));
const modelStore_1 = require("./modelStore");
exports.NATIVE_MODEL_REDIRECTS_FILE = 'native_model_redirects.json';
function normalizeConfig(payload) {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload))
        throw new Error('Redirect configuration must be an object.');
    const config = payload;
    if (config.version !== 1 || !Array.isArray(config.redirects))
        throw new Error('Redirect configuration requires version 1 and a redirects array.');
    if (config.redirects.length > 100)
        throw new Error('At most 100 native model redirects are allowed.');
    const sources = new Set();
    const redirects = config.redirects.map((value, index) => {
        if (!value || typeof value !== 'object' || Array.isArray(value))
            throw new Error(`Redirect ${index + 1} must be an object.`);
        const rule = value;
        if (typeof rule.sourceModel !== 'string')
            throw new Error(`Redirect ${index + 1} requires a source model ID.`);
        const sourceModel = rule.sourceModel.trim().replace(/^models\//, '');
        if (!/^[A-Za-z0-9][A-Za-z0-9._/-]{0,254}$/.test(sourceModel) || sourceModel.startsWith('models/')) {
            throw new Error(`Redirect ${index + 1} needs an exact model ID without wildcards, query strings or spaces.`);
        }
        if (sources.has(sourceModel))
            throw new Error(`Duplicate source model ID: ${sourceModel}`);
        sources.add(sourceModel);
        if (typeof rule.targetModel !== 'string' || !rule.targetModel.startsWith('models/') ||
            rule.targetModel.length > 512 || rule.targetModel.trim() !== rule.targetModel || /[\u0000-\u001f\u007f]/.test(rule.targetModel) || rule.targetModel === 'models/') {
            throw new Error(`Redirect ${index + 1} requires an exact saved target model name.`);
        }
        if (typeof rule.enabled !== 'boolean')
            throw new Error(`Redirect ${index + 1} requires an enabled flag.`);
        // Keep only public routing fields, even if an IPC caller adds other properties.
        return { sourceModel, targetModel: rule.targetModel, enabled: rule.enabled };
    });
    return { version: 1, redirects };
}
function readNativeModelRedirects(directory) {
    let text;
    try {
        text = fs.readFileSync(path.join(directory, exports.NATIVE_MODEL_REDIRECTS_FILE), 'utf8');
    }
    catch (error) {
        if (error.code === 'ENOENT')
            return { version: 1, redirects: [] };
        throw new Error('Native model redirect configuration cannot be read.');
    }
    if (Buffer.byteLength(text, 'utf8') > 256 * 1024)
        throw new Error('Native model redirect configuration is too large.');
    let payload;
    try {
        payload = JSON.parse(text);
    }
    catch {
        throw new Error('Native model redirect configuration contains invalid JSON.');
    }
    return normalizeConfig(payload);
}
function saveNativeModelRedirects(directory, payload, models) {
    const config = normalizeConfig(payload);
    for (const rule of config.redirects) {
        if (rule.enabled && !models.some((model) => model.name === rule.targetModel && model.enabled !== false)) {
            throw new Error(`Target model ${rule.targetModel} is missing or disabled. Choose an enabled saved model or disable the rule.`);
        }
    }
    (0, modelStore_1.writeJsonAtomic)(path.join(directory, exports.NATIVE_MODEL_REDIRECTS_FILE), config);
    return config;
}
//# sourceMappingURL=nativeModelRedirects.js.map