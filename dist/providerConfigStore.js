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
exports.ProviderConfigStore = exports.ProviderEditConflict = exports.ProviderRevisionConflict = exports.PROVIDER_CONFIG_FILE = void 0;
/** Atomic YAML repository. Constructing it never reads, migrates, or writes any user directory. */
const fs = __importStar(require("node:fs"));
const path = __importStar(require("node:path"));
const node_crypto_1 = require("node:crypto");
const node_util_1 = require("node:util");
const yaml_1 = require("yaml");
const providerConfig_1 = require("./providerConfig");
const providerConfigMerge_1 = require("./providerConfigMerge");
exports.PROVIDER_CONFIG_FILE = 'providers.yaml';
class ProviderRevisionConflict extends Error {
    constructor(currentRevision) {
        super('Configuration changed; reload before applying this edit.');
        this.currentRevision = currentRevision;
    }
}
exports.ProviderRevisionConflict = ProviderRevisionConflict;
class ProviderEditConflict extends Error {
    constructor(conflicts) {
        super('The same provider fields were edited concurrently.');
        this.conflicts = conflicts;
    }
}
exports.ProviderEditConflict = ProviderEditConflict;
const hash = (value) => (0, node_crypto_1.createHash)('sha256').update(value).digest('hex');
const clone = (value) => JSON.parse(JSON.stringify(value));
const sameId = (a, b) => a.toLowerCase() === b.toLowerCase();
const find = (config, id) => {
    const found = Object.entries(config.providers).find(([, provider]) => sameId(provider.recordId, id));
    return found ? { providerId: found[0], provider: found[1] } : null;
};
function summary(error) {
    if (error instanceof providerConfig_1.ProviderConfigError) {
        // A YAML parser's source excerpt may contain a pasted secret: only expose our structural diagnostics.
        return error.issues.map((issue) => issue.code === 'yaml-syntax'
            ? 'YAML syntax is invalid; correct the configuration file.' : `${issue.path}: ${issue.message}`).join('; ');
    }
    const code = error?.code;
    return code ? `Configuration file is unavailable (${code}).` : 'Configuration could not be loaded.';
}
/** Preserve a dangling global default; only deleted concrete rule targets become dynamic default references. */
function reconcileDeletions(previous, next) {
    const result = clone(next);
    const deleted = new Set();
    for (const provider of Object.values(previous.providers)) {
        const current = find(next, provider.recordId)?.provider;
        for (const model of provider.models) {
            if (!current?.models.some((item) => sameId(item.recordId, model.recordId)))
                deleted.add(`${provider.recordId.toLowerCase()}/${model.recordId.toLowerCase()}`);
        }
    }
    for (const rule of result.routing.rules) {
        const target = rule.target;
        if (typeof target !== 'string' && deleted.has(`${target.providerRecordId.toLowerCase()}/${target.modelRecordId.toLowerCase()}`))
            rule.target = 'default';
    }
    return result;
}
class ProviderConfigStore {
    constructor(filename) {
        this.subscribers = new Set();
        this.filename = path.resolve(filename);
    }
    /** Explicit first-time initialization. Migration must supply its confirmed preview, never happen here implicitly. */
    initialize(config) {
        return this.locked(() => {
            if (fs.existsSync(this.filename))
                throw new Error('Configuration already exists; initialization was not applied.');
            return this.persist((0, providerConfig_1.normalizeProviderConfig)(config).config);
        });
    }
    /** A failed external update is visible but cannot replace the last known valid configuration. */
    reload() {
        try {
            const original = fs.readFileSync(this.filename, 'utf8');
            let parsed = (0, providerConfig_1.parseProviderConfig)(original);
            const reconciled = this.current ? reconcileDeletions(this.current.config, parsed.config) : parsed.config;
            const repairedRules = !(0, node_util_1.isDeepStrictEqual)(reconciled.routing.rules, parsed.config.routing.rules);
            if (repairedRules)
                parsed = { ...(0, providerConfig_1.normalizeProviderConfig)(reconciled), needsWriteback: true };
            let raw = original;
            if (parsed.needsWriteback) {
                raw = this.locked(() => {
                    if (fs.readFileSync(this.filename, 'utf8') !== original)
                        throw new Error('Configuration changed while allocating record IDs; retry loading.');
                    // Only materialize UUIDs in the user's YAML AST, retaining comments and unrelated formatting.
                    const document = (0, yaml_1.parseDocument)(original, { version: '1.2', uniqueKeys: true });
                    for (const [id, provider] of Object.entries(parsed.config.providers)) {
                        document.setIn(['providers', id, 'recordId'], provider.recordId);
                        provider.models.forEach((model, index) => document.setIn(['providers', id, 'models', index, 'recordId'], model.recordId));
                    }
                    if (!document.has('routing'))
                        document.set('routing', parsed.config.routing);
                    else {
                        if (!document.hasIn(['routing', 'defaultTarget']))
                            document.setIn(['routing', 'defaultTarget'], 'origin');
                        if (!document.hasIn(['routing', 'rules']))
                            document.setIn(['routing', 'rules'], []);
                        parsed.config.routing.rules.forEach((rule, index) => {
                            document.setIn(['routing', 'rules', index, 'sourceModel'], rule.sourceModel);
                            if (repairedRules)
                                document.setIn(['routing', 'rules', index, 'target'], rule.target);
                        });
                    }
                    const nextRaw = document.toString();
                    this.writeAtomic(nextRaw, hash(original));
                    return nextRaw;
                });
            }
            return this.accept(raw, parsed.config, parsed.diagnostics);
        }
        catch (error) {
            if (!this.current)
                throw new Error(summary(error));
            const previous = this.current;
            this.current = { ...previous, status: 'stale', error: summary(error) };
            if (previous.status !== 'stale' || previous.error !== this.current.error)
                this.notify();
            return this.snapshot();
        }
    }
    /** Returns a copy. Neither clients nor callbacks can mutate the service's last valid state. */
    snapshot() {
        if (!this.current)
            throw new Error('No valid provider configuration has been loaded.');
        return clone(this.current);
    }
    replace(config, expectedRevision) {
        return this.mutate((current) => {
            if (current.revision !== expectedRevision)
                throw new ProviderRevisionConflict(current.revision);
            return config;
        });
    }
    /** Three-way merge affects only this provider; concurrent edits in other cards and automatic mappings survive. */
    saveProvider(base, draft) {
        if (!base && !draft)
            throw new Error('No provider edit was supplied.');
        const id = base?.provider.recordId || draft.provider.recordId;
        if (draft && !sameId(draft.provider.recordId, id))
            throw new Error('A provider record UUID cannot be changed.');
        return this.mutate((current) => {
            const live = find(current.config, id);
            const merged = (0, providerConfigMerge_1.mergeProviderEdit)(base, live, draft);
            if (merged.conflicts.length)
                throw new ProviderEditConflict(merged.conflicts);
            const next = clone(current.config);
            if (live)
                delete next.providers[live.providerId];
            if (merged.value) {
                if (Object.prototype.hasOwnProperty.call(next.providers, merged.value.providerId))
                    throw new Error('That Provider ID already belongs to another record.');
                next.providers[merged.value.providerId] = merged.value.provider;
            }
            return next;
        });
    }
    setDefaultTarget(target, expectedRevision) {
        return this.mutate((current) => {
            if (current.revision !== expectedRevision)
                throw new ProviderRevisionConflict(current.revision);
            const next = clone(current.config);
            next.routing.defaultTarget = clone(target);
            return next;
        });
    }
    setDescendantNativeTarget(target, expectedRevision) {
        return this.mutate((current) => {
            if (current.revision !== expectedRevision)
                throw new ProviderRevisionConflict(current.revision);
            const next = clone(current.config);
            next.routing.descendantNativeTarget = clone(target);
            return next;
        });
    }
    setRule(sourceModel, target, expectedRevision) {
        return this.mutate((current) => {
            if (current.revision !== expectedRevision)
                throw new ProviderRevisionConflict(current.revision);
            const next = clone(current.config);
            const source = sourceModel.replace(/^models\//, '');
            const rule = next.routing.rules.find((item) => item.sourceModel === source);
            if (rule)
                rule.target = clone(target);
            else
                next.routing.rules.push({ sourceModel: source, target: clone(target) });
            return next;
        });
    }
    deleteRule(sourceModel, expectedRevision) {
        return this.mutate((current) => {
            if (current.revision !== expectedRevision)
                throw new ProviderRevisionConflict(current.revision);
            const next = clone(current.config);
            next.routing.rules = next.routing.rules.filter((rule) => rule.sourceModel !== sourceModel.replace(/^models\//, ''));
            return next;
        });
    }
    /** Call only after classifying a request as internal generation, never merely because its model ID is unknown. */
    registerInternalModel(sourceModel) {
        return this.mutate((current) => {
            const source = sourceModel.replace(/^models\//, '');
            if (current.config.routing.rules.some((rule) => rule.sourceModel === source))
                return current.config;
            const next = clone(current.config);
            next.routing.rules.push({ sourceModel: source, target: 'default' });
            return next;
        });
    }
    subscribe(callback) {
        this.subscribers.add(callback);
        return () => { this.subscribers.delete(callback); };
    }
    /** Directory watch handles editors which save via rename, rather than losing an inode-only file watch. */
    watch(debounceMs = 80) {
        if (this.watcher)
            return;
        this.watcher = fs.watch(path.dirname(this.filename), (_event, filename) => {
            if (filename && String(filename) !== path.basename(this.filename))
                return;
            if (this.timer)
                clearTimeout(this.timer);
            this.timer = setTimeout(() => {
                this.timer = undefined;
                try {
                    this.reload();
                }
                catch { /* No valid initial config: explicit load reports it to the caller. */ }
            }, debounceMs);
            this.timer.unref?.();
        });
        this.watcher.on('error', () => {
            if (this.current) {
                this.current = { ...this.current, status: 'stale', error: 'Configuration watcher failed; reload to resume updates.' };
                this.notify();
            }
        });
        this.watcher.unref();
    }
    close() {
        this.watcher?.close();
        this.watcher = undefined;
        if (this.timer)
            clearTimeout(this.timer);
        this.timer = undefined;
        this.subscribers.clear();
    }
    mutate(transform) {
        return this.locked(() => {
            const raw = fs.readFileSync(this.filename, 'utf8');
            const parsed = (0, providerConfig_1.parseProviderConfig)(raw);
            if (parsed.needsWriteback)
                throw new Error('Load configuration to allocate missing UUIDs before editing.');
            const state = {
                revision: hash(raw), config: parsed.config, diagnostics: parsed.diagnostics, status: 'current',
            };
            const next = (0, providerConfig_1.normalizeProviderConfig)(reconcileDeletions(parsed.config, transform(clone(state))));
            if (next.needsWriteback)
                throw new Error('New records must have UUIDs before submitting an edit.');
            if ((0, node_util_1.isDeepStrictEqual)(parsed.config, next.config))
                return this.accept(raw, parsed.config, parsed.diagnostics);
            return this.persist(next.config, state.revision);
        });
    }
    persist(config, expectedRevision) {
        const raw = (0, providerConfig_1.serializeProviderConfig)(config);
        this.writeAtomic(raw, expectedRevision);
        const parsed = (0, providerConfig_1.parseProviderConfig)(raw);
        return this.accept(raw, parsed.config, parsed.diagnostics);
    }
    accept(raw, config, diagnostics) {
        const next = { revision: hash(raw), config: clone(config), diagnostics: clone(diagnostics), status: 'current' };
        const changed = !this.current || this.current.revision !== next.revision || this.current.status !== 'current';
        this.current = next;
        if (changed)
            this.notify();
        return this.snapshot();
    }
    notify() {
        for (const callback of this.subscribers) {
            try {
                callback(this.snapshot());
            }
            catch { /* A client callback cannot roll back or misreport a persisted commit. */ }
        }
    }
    locked(operation) {
        const lockname = `${this.filename}.lock`;
        fs.mkdirSync(path.dirname(this.filename), { recursive: true, mode: 0o700 });
        let descriptor;
        try {
            descriptor = fs.openSync(lockname, 'wx', 0o600);
        }
        catch (error) {
            if (error.code === 'EEXIST')
                throw new Error('Configuration is being edited by another writer; retry.');
            throw error;
        }
        try {
            return operation();
        }
        finally {
            fs.closeSync(descriptor);
            fs.unlinkSync(lockname);
        }
    }
    writeAtomic(raw, expectedRevision) {
        const temporary = `${this.filename}.${(0, node_crypto_1.randomUUID)()}.tmp`;
        try {
            fs.writeFileSync(temporary, raw, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
            if (expectedRevision !== undefined && hash(fs.readFileSync(this.filename, 'utf8')) !== expectedRevision)
                throw new ProviderRevisionConflict(hash(fs.readFileSync(this.filename, 'utf8')));
            fs.renameSync(temporary, this.filename);
        }
        finally {
            if (fs.existsSync(temporary))
                fs.unlinkSync(temporary);
        }
    }
}
exports.ProviderConfigStore = ProviderConfigStore;
//# sourceMappingURL=providerConfigStore.js.map