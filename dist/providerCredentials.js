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
exports.ProviderCredentialStore = void 0;
/** Host-only encrypted provider credentials. The YAML and browser descriptors never contain secret values. */
const fs = __importStar(require("node:fs"));
const path = __importStar(require("node:path"));
const node_crypto_1 = require("node:crypto");
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const EMPTY = { version: 1, providers: {} };
const digest = (raw) => (0, node_crypto_1.createHash)('sha256').update(raw).digest('hex');
const own = (object, key) => Object.prototype.hasOwnProperty.call(object, key);
function providerKey(id) {
    if (!UUID.test(id))
        throw new Error('Provider credentials require a stable record UUID.');
    return id.toLowerCase();
}
function checked(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value))
        throw new Error('Invalid provider credential payload.');
    const result = {};
    const source = value;
    if (source.apiKey !== undefined) {
        if (typeof source.apiKey !== 'string' || /[\r\n\u0000]/.test(source.apiKey))
            throw new Error('Invalid API key.');
        if (source.apiKey)
            result.apiKey = source.apiKey;
    }
    if (source.headers !== undefined) {
        if (!source.headers || typeof source.headers !== 'object' || Array.isArray(source.headers))
            throw new Error('Invalid custom headers.');
        const names = new Set();
        const entries = [];
        for (const [name, content] of Object.entries(source.headers)) {
            if (!/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(name) || ['__proto__', 'constructor', 'prototype'].includes(name))
                throw new Error('Invalid custom header name.');
            if (names.has(name.toLowerCase()))
                throw new Error('Duplicate custom header name.');
            if (typeof content !== 'string' || /[\r\n\u0000]/.test(content))
                throw new Error('Invalid custom header value.');
            names.add(name.toLowerCase());
            entries.push([name, content]);
        }
        if (entries.length)
            result.headers = Object.fromEntries(entries);
    }
    return result;
}
class ProviderCredentialStore {
    constructor(filename, codec) {
        this.codec = codec;
        this.filename = path.resolve(filename);
    }
    describe(providerRecordId) {
        const { envelope, revision } = this.read();
        const credentials = this.decode(envelope, providerKey(providerRecordId));
        return { revision, hasSavedApiKey: !!credentials.apiKey, headerNames: Object.keys(credentials.headers || {}) };
    }
    /** Called by the transport immediately before each new request, even for an older session mirror. */
    resolve(provider, environment = process.env) {
        const { envelope } = this.read();
        const credentials = this.decode(envelope, providerKey(provider.recordId));
        const fromEnvironment = provider.apiKeyEnv ? environment[provider.apiKeyEnv] || '' : '';
        return { apiKey: credentials.apiKey || fromEnvironment, headers: { ...(credentials.headers || {}) },
            source: credentials.apiKey ? 'saved' : fromEnvironment ? 'environment' : 'none' };
    }
    update(providerRecordId, patch, expectedRevision) {
        const id = providerKey(providerRecordId);
        this.withLock(() => {
            const { envelope, revision } = this.read();
            if (expectedRevision !== undefined && expectedRevision !== revision)
                throw new Error('Provider credentials changed concurrently; retry the edit.');
            const current = this.decode(envelope, id);
            if (own(patch, 'apiKey') && patch.apiKey !== undefined) {
                if (patch.apiKey === null || patch.apiKey === '')
                    delete current.apiKey;
                else {
                    if (typeof patch.apiKey !== 'string' || /^(?:\*{3,}|enc:|local-gcm:|DECRYPTION_FAILED)/.test(patch.apiKey))
                        throw new Error('Enter a new API key, not a masked or machine-encrypted value.');
                    current.apiKey = patch.apiKey;
                }
            }
            if (own(patch, 'headers') && patch.headers !== undefined) {
                if (patch.headers === null)
                    delete current.headers;
                else
                    current.headers = patch.headers;
            }
            const valid = checked(current);
            if (!valid.apiKey && !Object.keys(valid.headers || {}).length)
                delete envelope.providers[id];
            else
                envelope.providers[id] = this.codec.encryptString(JSON.stringify(valid));
            this.persist(envelope);
        });
        return this.describe(id);
    }
    /** Deletion never needs to decrypt a broken entry and cannot retain a hidden credential for old sessions. */
    delete(providerRecordId) {
        const id = providerKey(providerRecordId);
        this.withLock(() => { const { envelope } = this.read(); delete envelope.providers[id]; this.persist(envelope); });
    }
    read() {
        let raw;
        try {
            raw = fs.readFileSync(this.filename, 'utf8');
        }
        catch (error) {
            if (error.code === 'ENOENT')
                return { envelope: { version: 1, providers: {} }, revision: digest(JSON.stringify(EMPTY)) };
            throw new Error('Provider credentials cannot be read.');
        }
        if (raw.length > 4 * 1024 * 1024)
            throw new Error('Provider credential file exceeds the supported size.');
        let envelope;
        try {
            envelope = JSON.parse(raw);
        }
        catch {
            throw new Error('Provider credential file is invalid.');
        }
        if (!envelope || envelope.version !== 1 || !envelope.providers || typeof envelope.providers !== 'object' || Array.isArray(envelope.providers))
            throw new Error('Provider credential file has an unsupported structure.');
        for (const [id, ciphertext] of Object.entries(envelope.providers)) {
            if (!UUID.test(id) || typeof ciphertext !== 'string')
                throw new Error('Provider credential record is invalid.');
        }
        return { envelope, revision: digest(raw) };
    }
    decode(envelope, id) {
        if (!own(envelope.providers, id))
            return {};
        try {
            const plain = this.codec.decryptString(envelope.providers[id]);
            if (!plain || plain.startsWith('DECRYPTION_FAILED'))
                throw new Error();
            return checked(JSON.parse(plain));
        }
        catch {
            throw new Error('Saved provider credentials cannot be decrypted; enter them again.');
        }
    }
    persist(envelope) {
        const temporary = `${this.filename}.${(0, node_crypto_1.randomUUID)()}.tmp`;
        try {
            fs.writeFileSync(temporary, JSON.stringify(envelope, null, 2) + '\n', { encoding: 'utf8', mode: 0o600, flag: 'wx' });
            fs.renameSync(temporary, this.filename);
        }
        finally {
            if (fs.existsSync(temporary))
                fs.unlinkSync(temporary);
        }
    }
    withLock(operation) {
        fs.mkdirSync(path.dirname(this.filename), { recursive: true, mode: 0o700 });
        const lock = `${this.filename}.lock`;
        let descriptor;
        try {
            descriptor = fs.openSync(lock, 'wx', 0o600);
        }
        catch {
            throw new Error('Provider credentials are being modified by another writer; retry.');
        }
        try {
            return operation();
        }
        finally {
            fs.closeSync(descriptor);
            fs.unlinkSync(lock);
        }
    }
}
exports.ProviderCredentialStore = ProviderCredentialStore;
//# sourceMappingURL=providerCredentials.js.map