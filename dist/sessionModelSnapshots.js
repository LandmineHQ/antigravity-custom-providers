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
exports.SessionModelSnapshots = exports.SessionSnapshotRevisionConflict = exports.SessionModelSnapshotError = void 0;
exports.captureModelSelection = captureModelSelection;
exports.getExecutionSelection = getExecutionSelection;
/** Persistent third-party selections only. Native session binding and internal redirects belong to callers. */
const fs = __importStar(require("node:fs"));
const path = __importStar(require("node:path"));
const node_crypto_1 = require("node:crypto");
const providerConfig_1 = require("./providerConfig");
class SessionModelSnapshotError extends Error {
    constructor(code, message) {
        super(message);
        this.code = code;
        this.name = 'SessionModelSnapshotError';
    }
}
exports.SessionModelSnapshotError = SessionModelSnapshotError;
class SessionSnapshotRevisionConflict extends Error {
    constructor(currentRevision) {
        super('Session selection changed; reload before applying this edit.');
        this.currentRevision = currentRevision;
        this.name = 'SessionSnapshotRevisionConflict';
    }
}
exports.SessionSnapshotRevisionConflict = SessionSnapshotRevisionConflict;
const ROLES = ['chat', 'orchestrator', 'executor'];
const MAX_JSON_BYTES = 4 * 1024 * 1024;
const MAX_FILE_BYTES = 16 * 1024 * 1024;
const hash = (value) => (0, node_crypto_1.createHash)('sha256').update(value).digest('hex');
const clone = (value) => JSON.parse(JSON.stringify(value));
const own = (value, key) => Object.prototype.hasOwnProperty.call(value, key);
const sameId = (left, right) => left.toLowerCase() === right.toLowerCase();
function fail(code, message) {
    throw new SessionModelSnapshotError(code, message);
}
function isObject(value) {
    return !!value && typeof value === 'object' && !Array.isArray(value)
        && [Object.prototype, null].includes(Object.getPrototypeOf(value));
}
function sessionId(value) {
    if (typeof value !== 'string' || !value.trim() || value.length > 4096 || /[\u0000-\u001f\u007f]/.test(value))
        fail('invalid-session', 'A stable, non-empty session ID without control characters is required.');
}
function role(value) {
    if (!ROLES.includes(value))
        fail('invalid-role', 'Only direct chat, orchestrator, and executor selections can be persisted.');
}
function revision(value) {
    if (typeof value !== 'string' || !value.trim() || value.length > 256 || /[\u0000-\u001f\u007f]/.test(value))
        fail('invalid-state', 'A valid session revision is required.');
}
function validatedConfig(config) {
    const result = (0, providerConfig_1.validateProviderConfig)(config);
    // Do not include input data or parser excerpts in an error: they may contain pasted credentials.
    if (!result.valid)
        fail('invalid-config', 'Provider configuration is invalid or contains credential material.');
    return (0, providerConfig_1.normalizeProviderConfig)(config).config;
}
function withoutModels(provider) {
    const { models: _models, ...settings } = provider;
    return settings;
}
function timestamp(clock) {
    const time = clock();
    if (!(time instanceof Date) || !Number.isFinite(time.getTime()))
        fail('invalid-state', 'The snapshot clock must return a valid Date.');
    return time.toISOString();
}
/** Capture a direct third-party selection. Omitted effort uses this model's current default, never a prior session. */
function captureModelSelection(latestConfig, target, options = {}) {
    const config = validatedConfig(latestConfig);
    if (!isObject(target) || target.kind !== 'model' || typeof target.providerRecordId !== 'string'
        || typeof target.modelRecordId !== 'string')
        fail('invalid-target', 'Select an explicit third-party provider and model record.');
    const found = (0, providerConfig_1.findProviderByRecordId)(config, target.providerRecordId);
    const model = found?.provider.models.find((item) => sameId(item.recordId, target.modelRecordId));
    const selectedEffort = target.effort === undefined ? model?.defaultReasoningEffort : target.effort;
    const resolved = (0, providerConfig_1.resolveModelTarget)(config, {
        kind: 'model', providerRecordId: target.providerRecordId, modelRecordId: target.modelRecordId,
        ...(selectedEffort === undefined ? {} : { effort: selectedEffort }),
    });
    if (resolved.ok === false)
        fail(resolved.diagnostic.code, resolved.diagnostic.message);
    return {
        kind: 'model', providerRecordId: resolved.provider.recordId, modelRecordId: resolved.model.recordId,
        ...(resolved.effort === undefined ? {} : { effort: resolved.effort }),
        capturedAt: timestamp(options.clock || (() => new Date())), revision: hash(JSON.stringify(config)),
        provider: withoutModels(resolved.provider), model: resolved.model,
    };
}
function validatedSnapshot(value) {
    const keys = ['kind', 'providerRecordId', 'modelRecordId', 'effort', 'capturedAt', 'revision', 'provider', 'model'];
    if (!isObject(value) || Object.keys(value).some((key) => !keys.includes(key)) || value.kind !== 'model'
        || typeof value.providerRecordId !== 'string' || typeof value.modelRecordId !== 'string'
        || typeof value.capturedAt !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value.capturedAt)
        || !Number.isFinite(Date.parse(value.capturedAt))
        || typeof value.revision !== 'string' || !/^[a-f0-9]{64}$/.test(value.revision)
        || !isObject(value.provider) || own(value.provider, 'models') || !isObject(value.model))
        fail('invalid-state', 'The stored selection has an invalid structure.');
    const config = validatedConfig({
        schemaVersion: 1, providers: { snapshot: { ...value.provider, models: [value.model] } },
        routing: { defaultTarget: 'origin', rules: [] },
    });
    const provider = config.providers.snapshot, model = provider.models[0];
    if (!sameId(value.providerRecordId, provider.recordId) || !sameId(value.modelRecordId, model.recordId))
        fail('invalid-state', 'Selection identities do not match the mirrored records.');
    const resolved = (0, providerConfig_1.resolveModelTarget)(config, {
        kind: 'model', providerRecordId: provider.recordId, modelRecordId: model.recordId,
        ...(value.effort === undefined ? {} : { effort: value.effort }),
    });
    if (resolved.ok === false)
        fail('invalid-state', 'The mirrored model or reasoning effort is invalid.');
    return {
        kind: 'model', providerRecordId: provider.recordId, modelRecordId: model.recordId,
        ...(resolved.effort === undefined ? {} : { effort: resolved.effort }),
        capturedAt: value.capturedAt, revision: value.revision, provider: withoutModels(provider), model,
    };
}
function validatedState(value) {
    if (!isObject(value) || Object.keys(value).some((key) => !['schemaVersion', 'sessionId', 'revision', 'selections'].includes(key))
        || value.schemaVersion !== 1 || !isObject(value.selections))
        fail('invalid-state', 'The session snapshot has an invalid structure or version.');
    sessionId(value.sessionId);
    revision(value.revision);
    const selections = {};
    for (const [key, selection] of Object.entries(value.selections)) {
        role(key);
        selections[key] = validatedSnapshot(selection);
    }
    return { schemaVersion: 1, sessionId: value.sessionId, revision: value.revision, selections };
}
/** No config refresh here: deletion/disable gates are current; execution settings and effort remain mirrored. */
function getExecutionSelection(snapshot, latestConfig) {
    const saved = validatedSnapshot(snapshot), config = validatedConfig(latestConfig);
    const found = (0, providerConfig_1.findProviderByRecordId)(config, saved.providerRecordId);
    if (!found)
        fail('missing-provider', 'The selected provider was deleted; select a provider and model again.');
    if (found.provider.enabled === false)
        fail('provider-disabled', 'The selected provider is disabled; re-enable it or reselect.');
    const currentModel = found.provider.models.find((item) => sameId(item.recordId, saved.modelRecordId));
    if (currentModel?.enabled === false)
        fail('model-disabled', 'The selected model is disabled; re-enable it or reselect.');
    // Deleting just the model or an effort deliberately does not invalidate a captured direct selection.
    return clone({
        snapshot: saved, providerRecordId: saved.providerRecordId, modelRecordId: saved.modelRecordId,
        provider: saved.provider, model: saved.model,
        ...(saved.effort === undefined ? {} : { effort: saved.effort }),
        currentProvider: withoutModels(found.provider), currentProviderId: found.providerId,
    });
}
/** All directories and encryption are explicit. Construction performs no I/O and reads no user configuration. */
class SessionModelSnapshots {
    constructor(options) {
        if (!options || typeof options.directory !== 'string' || !options.directory.trim()
            || typeof options.codec?.encryptString !== 'function' || typeof options.codec?.decryptString !== 'function')
            fail('invalid-state', 'An explicit storage directory and secret codec are required.');
        this.directory = path.resolve(options.directory);
        this.codec = options.codec;
        this.clock = options.clock || (() => new Date());
        this.createId = options.createId || node_crypto_1.randomUUID;
    }
    load(id) {
        sessionId(id);
        const filename = this.filename(id);
        let raw;
        try {
            const stat = fs.lstatSync(filename);
            if (!stat.isFile() || stat.isSymbolicLink() || stat.size > MAX_FILE_BYTES)
                fail('corrupt-snapshot', 'Session snapshot is not a regular file of supported size.');
            raw = fs.readFileSync(filename, 'utf8');
        }
        catch (error) {
            if (error.code === 'ENOENT')
                return null;
            if (error instanceof SessionModelSnapshotError)
                throw error;
            fail('storage-unavailable', 'The session snapshot could not be read.');
        }
        try {
            const envelope = JSON.parse(raw);
            if (!isObject(envelope) || Object.keys(envelope).some((key) => !['schemaVersion', 'payload'].includes(key))
                || envelope.schemaVersion !== 1 || typeof envelope.payload !== 'string' || !envelope.payload)
                throw new Error();
            const plaintext = this.codec.decryptString(envelope.payload);
            if (typeof plaintext !== 'string' || Buffer.byteLength(plaintext, 'utf8') > MAX_JSON_BYTES)
                throw new Error();
            const state = validatedState(JSON.parse(plaintext));
            if (state.sessionId !== id)
                throw new Error();
            return state;
        }
        catch {
            // A corrupt/undecryptable file is visible and stays untouched; never reset it or disclose its contents.
            fail('corrupt-snapshot', 'Session snapshot is invalid or cannot be decrypted; recovery or explicit reselection is required.');
        }
    }
    /** Compare the session revision under an exclusive lock; stale full-session saves cannot lose another role's edit. */
    save(state, expectedRevision) {
        const draft = validatedState(state);
        if (expectedRevision !== null)
            revision(expectedRevision);
        const filename = this.filename(draft.sessionId), lockfile = `${filename}.lock`;
        this.ensureDirectory();
        let lock;
        try {
            lock = fs.openSync(lockfile, 'wx', 0o600);
        }
        catch (error) {
            if (error.code === 'EEXIST')
                fail('write-locked', 'The session snapshot is locked by another writer; retry after it completes.');
            fail('storage-unavailable', 'The session snapshot lock could not be created.');
        }
        let temporary;
        try {
            const current = this.load(draft.sessionId);
            if ((current?.revision ?? null) !== expectedRevision)
                throw new SessionSnapshotRevisionConflict(current?.revision ?? null);
            const nextRevision = this.createId();
            revision(nextRevision);
            if (nextRevision === current?.revision)
                fail('invalid-state', 'The revision generator must produce a fresh token.');
            draft.revision = nextRevision;
            const plaintext = JSON.stringify(draft);
            if (Buffer.byteLength(plaintext, 'utf8') > MAX_JSON_BYTES)
                fail('invalid-state', 'Session snapshot exceeds the supported size.');
            const payload = this.codec.encryptString(plaintext);
            if (typeof payload !== 'string' || !payload)
                fail('invalid-state', 'The secret codec returned an invalid payload.');
            const raw = JSON.stringify({ schemaVersion: 1, payload });
            if (Buffer.byteLength(raw, 'utf8') > MAX_FILE_BYTES)
                fail('invalid-state', 'Encoded session snapshot exceeds the supported size.');
            // File names contain only our digest/random suffix, never the session ID or a custom ID generator's output.
            temporary = `${filename}.${(0, node_crypto_1.randomUUID)()}.tmp`;
            let descriptor;
            try {
                descriptor = fs.openSync(temporary, 'wx', 0o600);
                fs.writeFileSync(descriptor, raw, 'utf8');
                fs.fsyncSync(descriptor);
            }
            finally {
                if (descriptor !== undefined)
                    fs.closeSync(descriptor);
            }
            fs.renameSync(temporary, filename);
            temporary = undefined;
            return clone(draft);
        }
        finally {
            if (temporary) {
                try {
                    fs.unlinkSync(temporary);
                }
                catch { /* Retain the original error. */ }
            }
            fs.closeSync(lock);
            fs.unlinkSync(lockfile);
        }
    }
    /** Explicit selection/reselection captures fresh settings for exactly one role, even when the UUID is unchanged. */
    select(id, selectedRole, target, latestConfig, expectedRevision) {
        role(selectedRole);
        const state = this.editable(id, expectedRevision);
        state.selections[selectedRole] = captureModelSelection(latestConfig, target, { clock: this.clock });
        return this.save(state, expectedRevision);
    }
    /** User-requested update retains the selected effort and requires that choice to still exist in current settings. */
    update(id, selectedRole, latestConfig, expectedRevision) {
        const state = this.editable(id, expectedRevision), selection = this.selection(state, selectedRole);
        return this.select(id, selectedRole, {
            kind: 'model', providerRecordId: selection.providerRecordId, modelRecordId: selection.modelRecordId,
            ...(selection.effort === undefined ? {} : { effort: selection.effort }),
        }, latestConfig, expectedRevision);
    }
    /** Changing effort is a full recapture from current settings, with no partial write on failure. */
    changeEffort(id, selectedRole, effort, latestConfig, expectedRevision) {
        const state = this.editable(id, expectedRevision), selection = this.selection(state, selectedRole);
        return this.select(id, selectedRole, {
            kind: 'model', providerRecordId: selection.providerRecordId, modelRecordId: selection.modelRecordId,
            ...(effort === undefined ? {} : { effort }),
        }, latestConfig, expectedRevision);
    }
    /** For a caller-confirmed native selection. Native model identifiers/settings are never persisted by this service. */
    clearSelection(id, selectedRole, expectedRevision) {
        role(selectedRole);
        const current = this.load(id);
        if ((current?.revision ?? null) !== expectedRevision)
            throw new SessionSnapshotRevisionConflict(current?.revision ?? null);
        if (!current || !own(current.selections, selectedRole))
            return current;
        delete current.selections[selectedRole];
        return this.save(current, expectedRevision);
    }
    filename(id) { return path.join(this.directory, `${hash(id)}.json`); }
    editable(id, expectedRevision) {
        sessionId(id);
        if (expectedRevision !== null)
            revision(expectedRevision);
        const state = this.load(id);
        if ((state?.revision ?? null) !== expectedRevision)
            throw new SessionSnapshotRevisionConflict(state?.revision ?? null);
        return state || { schemaVersion: 1, sessionId: id, revision: 'new', selections: {} };
    }
    selection(state, selectedRole) {
        role(selectedRole);
        const selection = state.selections[selectedRole];
        if (!selection)
            fail('missing-selection', 'This role has no third-party model selection; select a model first.');
        return selection;
    }
    ensureDirectory() {
        try {
            fs.mkdirSync(this.directory, { recursive: true, mode: 0o700 });
            const stat = fs.lstatSync(this.directory);
            if (!stat.isDirectory() || stat.isSymbolicLink())
                throw new Error();
        }
        catch {
            fail('storage-unavailable', 'The explicit session snapshot directory is unavailable or unsafe.');
        }
    }
}
exports.SessionModelSnapshots = SessionModelSnapshots;
//# sourceMappingURL=sessionModelSnapshots.js.map