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
exports.ProviderService = void 0;
exports.validateProviderCredentialDraft = validateProviderCredentialDraft;
/** Host management actions shared by Electron and authenticated management transports. */
const fs = __importStar(require("node:fs"));
const path = __importStar(require("node:path"));
const node_crypto_1 = require("node:crypto");
const node_util_1 = require("node:util");
const node_http_1 = require("node:http");
const providerRuntime_1 = require("./providerRuntime");
const providerConfig_1 = require("./providerConfig");
const providerMigration_1 = require("./providerMigration");
const providerCredentials_1 = require("./providerCredentials");
const providerConfigStore_1 = require("./providerConfigStore");
class MigrationReviewRequired extends Error {
}
const copy = (value) => JSON.parse(JSON.stringify(value));
const sha = (value) => (0, node_crypto_1.createHash)('sha256').update(value).digest('hex');
const sameId = (a, b) => a.toLowerCase() === b.toLowerCase();
const own = (value, key) => Object.prototype.hasOwnProperty.call(value, key);
const MIGRATION_FILES = ['custom_models.json', 'native_model_redirects.json', 'custom_model_identities.json',
    'provider_legacy_aliases.json', 'provider_credentials.json'];
const IDENTITY_FILES = ['custom_model_identities.json', 'provider_legacy_aliases.json'];
const RESERVED_HEADERS = /^(?:host|content-length|connection|transfer-encoding|upgrade|keep-alive|proxy-connection|te|trailer)$/i;
const masked = (value) => /^(?:\*{3,}|enc:|local-gcm:|fallback:|DECRYPTION_FAILED)/.test(value) || value.includes('...');
function readOptional(filename) {
    try {
        return fs.readFileSync(filename, 'utf8');
    }
    catch (error) {
        if (error.code === 'ENOENT')
            return undefined;
        throw new Error('Provider files cannot be read.');
    }
}
/** The UI submits private header increments; the store itself deliberately accepts full dictionaries. */
function validateProviderCredentialDraft(input) {
    if (!input || typeof input !== 'object' || Array.isArray(input) || ![Object.prototype, null].includes(Object.getPrototypeOf(input)))
        throw new Error('Invalid provider credential draft.');
    if (Object.keys(input).some((key) => !['apiKey', 'headers'].includes(key)))
        throw new Error('Invalid provider credential draft.');
    const patch = input, result = {};
    if (own(patch, 'apiKey') && patch.apiKey !== undefined) {
        if (patch.apiKey !== null) {
            if (typeof patch.apiKey !== 'string' || masked(patch.apiKey) || /[\r\n\u0000]/.test(patch.apiKey))
                throw new Error('Enter a fresh API key without masked, encrypted, or control-character values.');
            try {
                (0, node_http_1.validateHeaderValue)('Authorization', patch.apiKey);
            }
            catch {
                throw new Error('Invalid API key.');
            }
        }
        result.apiKey = patch.apiKey;
    }
    if (own(patch, 'headers') && patch.headers !== undefined) {
        if (patch.headers === null)
            result.headers = null;
        else {
            if (typeof patch.headers !== 'object' || Array.isArray(patch.headers) || ![Object.prototype, null].includes(Object.getPrototypeOf(patch.headers)))
                throw new Error('Invalid private header draft.');
            const names = new Set(), entries = [];
            for (const [name, value] of Object.entries(patch.headers)) {
                if (['__proto__', 'constructor', 'prototype'].includes(name.toLowerCase()) || RESERVED_HEADERS.test(name))
                    throw new Error('Invalid or reserved private HTTP header.');
                if (names.has(name.toLowerCase()))
                    throw new Error('Duplicate private HTTP header.');
                if (typeof value !== 'string' || masked(value) || /[\r\n\u0000]/.test(value))
                    throw new Error('Invalid private HTTP header value.');
                try {
                    (0, node_http_1.validateHeaderName)(name);
                    (0, node_http_1.validateHeaderValue)(name, value);
                }
                catch {
                    throw new Error('Invalid private HTTP header.');
                }
                names.add(name.toLowerCase());
                entries.push([name, value]);
            }
            result.headers = Object.fromEntries(entries);
        }
    }
    return result;
}
/** Names are deliberately addon-only: none are invented native LanguageServer RPC handlers. */
class ProviderService {
    constructor(options) {
        this.options = options;
        this.plans = new Map();
        this.refreshState = { state: 'not-requested' };
        this.refreshAgain = false;
        this.runtime = (0, providerRuntime_1.getProviderRuntime)(options.directory, options.codec);
    }
    get() {
        const exists = this.runtime.enabled();
        const legacyExists = fs.existsSync(path.join(this.options.directory, 'custom_models.json'));
        if (!exists)
            return { mode: 'legacy', status: 'missing', canInitialize: !legacyExists,
                revision: '', config: { schemaVersion: 1, providers: {}, routing: { defaultTarget: 'origin', rules: [] } },
                credentials: {}, diagnostics: [], refresh: this.refreshState };
        this.runtime.watch();
        const state = this.runtime.config.snapshot();
        const credentials = {};
        for (const provider of Object.values(state.config.providers)) {
            try {
                credentials[provider.recordId] = this.runtime.credentials.describe(provider.recordId);
            }
            catch {
                credentials[provider.recordId] = { hasSavedApiKey: true, headerNames: [], error: 'Saved credentials need repair.' };
            }
        }
        return { ...state, mode: 'providers', canInitialize: false, credentials, refresh: this.refreshState };
    }
    actions() {
        return {
            'storage:providers-get': () => this.get(),
            'storage:providers-initialize': () => {
                if (fs.existsSync(path.join(this.options.directory, 'custom_models.json')))
                    throw new Error('Existing models require a migration preview before enabling YAML configuration.');
                this.runtime.config.initialize((0, providerConfig_1.normalizeProviderConfig)({ schemaVersion: 1, providers: {} }).config);
                this.runtime.watch();
                return this.changed();
            },
            'storage:providers-save': (payload) => this.saveProvider(payload),
            'storage:providers-delete': (payload) => this.deleteProvider(payload),
            'storage:providers-set-default': (payload) => {
                this.runtime.config.setDefaultTarget(payload.target, payload.revision);
                return this.get();
            },
            'storage:providers-set-descendant-target': (payload) => {
                this.runtime.config.setDescendantNativeTarget(payload.target, payload.revision);
                return this.get();
            },
            'storage:providers-set-rule': (payload) => {
                this.runtime.config.setRule(payload.sourceModel, payload.target, payload.revision);
                return this.get();
            },
            'storage:providers-delete-rule': (payload) => {
                this.runtime.config.deleteRule(payload.sourceModel, payload.revision);
                return this.get();
            },
            'storage:providers-preview-migration': () => this.previewMigration(),
            'storage:providers-confirm-migration': (payload) => this.confirmMigration(payload),
            'storage:providers-discover': async (payload) => {
                if (!this.options.discover)
                    throw new Error('Model discovery is unavailable in this transport.');
                // Caller secret drafts stay host-side. The discovery adapter resolves saved keys using the UUID.
                return this.options.discover(payload);
            },
            'storage:providers-export': (payload) => this.export(payload),
            'storage:providers-preview-import': (payload) => this.previewImport(payload),
            'storage:providers-confirm-import': (payload) => this.confirmImport(payload),
            'storage:providers-refresh': () => this.refresh(),
            'storage:providers-session-get': (payload) => this.runtime.sessions.load(payload.sessionId),
            'storage:providers-session-select': (payload) => this.runtime.selectSession(payload.sessionId, payload.role, payload.target, payload.revision ?? null),
            'storage:providers-session-update': (payload) => this.runtime.sessions.update(payload.sessionId, payload.role, this.runtime.config.reload().config, payload.revision),
            'storage:providers-session-clear': (payload) => this.runtime.sessions.clearSelection(payload.sessionId, payload.role, payload.revision ?? null),
        };
    }
    saveProvider(payload) {
        if (!payload?.draft?.provider)
            throw new Error('A provider draft is required.');
        const patch = payload.credentials === undefined ? undefined : validateProviderCredentialDraft(payload.credentials);
        this.transaction(({ config, credentials }) => {
            const state = config.saveProvider(payload.base, payload.draft);
            if (patch && Object.keys(patch).length) {
                const actual = Object.values(state.config.providers).find((item) => sameId(item.recordId, payload.draft.provider.recordId));
                if (!actual)
                    throw new Error('Provider was removed before credentials could be saved.');
                let fullPatch = patch;
                try {
                    if (patch.headers && typeof patch.headers === 'object') {
                        const merged = new Map(Object.entries(credentials.resolve(actual).headers).map(([name, value]) => [name.toLowerCase(), [name, value]]));
                        for (const [name, value] of Object.entries(patch.headers)) {
                            merged.delete(name.toLowerCase());
                            if (value !== '')
                                merged.set(name.toLowerCase(), [name, value]);
                        }
                        fullPatch = { ...patch, headers: Object.fromEntries(merged.values()) };
                    }
                    credentials.update(actual.recordId, fullPatch, payload.credentialRevision);
                }
                catch {
                    throw new Error('Credentials could not be prepared or changed in another client. Nothing was saved; keep the secret draft and retry.');
                }
            }
        });
        return this.changed();
    }
    deleteProvider(payload) {
        if (!payload?.base)
            throw new Error('The provider version being deleted is required.');
        this.transaction(({ config, credentials }) => {
            config.saveProvider(payload.base, null);
            credentials.delete(payload.base.provider.recordId);
        });
        return this.changed();
    }
    previewMigration() {
        if (this.runtime.enabled())
            throw new Error('YAML configuration is already enabled.');
        const fingerprint = this.fingerprint();
        let privateMigration, migrationFiles;
        try {
            privateMigration = (0, providerMigration_1.buildLegacyMigrationPreview)(this.options.readLegacy(), this.options.readLegacyRedirects());
            migrationFiles = this.prepareMigration(privateMigration, privateMigration.config);
            privateMigration.warnings.push(...copy(migrationFiles.warnings));
        }
        catch {
            throw new Error('Legacy migration preview could not be prepared. Repair invalid or unreadable legacy settings before retrying.');
        }
        if (this.fingerprint() !== fingerprint)
            throw new Error('Legacy configuration changed. Create a new migration preview.');
        const token = this.plan({ kind: 'migration', fingerprint, config: privateMigration.config, privateMigration, migrationFiles });
        return { token, preview: (0, providerMigration_1.redactMigrationPreview)(privateMigration) };
    }
    confirmMigration(payload) {
        const plan = this.takePlan(payload?.token, 'migration');
        if (this.runtime.enabled())
            throw new Error('YAML configuration was enabled in another client.');
        const check = () => { if (this.fingerprint() !== plan.fingerprint)
            throw new Error('Legacy configuration changed. Create a new migration preview.'); };
        check();
        const config = this.migrationConfig(plan, payload.config), preview = plan.privateMigration;
        this.transaction(({ config: repository, credentials, setFile }) => {
            check();
            const backupDirectory = path.join(this.options.directory, 'backups', `provider-migration-${(0, node_crypto_1.randomUUID)()}`);
            fs.mkdirSync(backupDirectory, { recursive: true, mode: 0o700 });
            for (const name of MIGRATION_FILES) {
                const source = path.join(this.options.directory, name);
                if (fs.existsSync(source))
                    fs.copyFileSync(source, path.join(backupDirectory, name), fs.constants.COPYFILE_EXCL);
            }
            let prepared = plan.migrationFiles;
            if (!(0, node_util_1.isDeepStrictEqual)(config, plan.config)) {
                prepared = this.prepareMigration(preview, config);
                const warnings = (value) => value.map((item) => JSON.stringify(item)).sort();
                if (!(0, node_util_1.isDeepStrictEqual)(warnings(prepared.warnings), warnings(plan.migrationFiles.warnings)))
                    throw new MigrationReviewRequired('Migration identity warnings changed. Generate another preview before confirming.');
            }
            for (const file of prepared.files)
                setFile(file.filename, file.content);
            for (const secret of preview.secrets) {
                const patch = validateProviderCredentialDraft({ apiKey: secret.apiKey || null, headers: secret.headers || null });
                credentials.update(secret.providerRecordId, patch);
            }
            repository.initialize(config);
        }, check);
        this.runtime.watch();
        this.plans.delete(payload.token);
        return this.changed();
    }
    prepareMigration(preview, config) {
        const prepared = this.options.prepareMigrationFiles?.(copy(preview), copy(config)) || { files: [], warnings: [] };
        if (!Array.isArray(prepared.files) || !Array.isArray(prepared.warnings))
            throw new Error('Invalid migration identity plan.');
        const names = new Set();
        for (const file of prepared.files) {
            if (!file || !IDENTITY_FILES.includes(file.filename) || names.has(file.filename) || typeof file.content !== 'string')
                throw new Error('Invalid migration identity file plan.');
            names.add(file.filename);
        }
        if (prepared.warnings.some((warning) => !warning || typeof warning.code !== 'string' || typeof warning.message !== 'string' || typeof warning.requiresAttention !== 'boolean'))
            throw new Error('Invalid migration identity warnings.');
        return copy(prepared);
    }
    /** Confirm only the rename/regroup edits exposed by the preview UI; credentials stay bound to this token's identities. */
    migrationConfig(plan, edited) {
        const normalized = (0, providerConfig_1.normalizeProviderConfig)(edited || plan.config);
        if (normalized.needsWriteback)
            throw new Error('Migration preview identities changed; create another preview.');
        const config = normalized.config;
        const originals = new Map(Object.values(plan.config.providers).map((provider) => [provider.recordId.toLowerCase(), provider]));
        const originalModels = new Map(Object.values(plan.config.providers).flatMap((provider) => provider.models.map((model) => [model.recordId.toLowerCase(), model])));
        const associations = new Map();
        if (Object.keys(config.providers).length !== originals.size)
            throw new Error('Migration preview provider identities changed.');
        for (const provider of Object.values(config.providers)) {
            const original = originals.get(provider.recordId.toLowerCase());
            const connection = (value) => { const { models, displayName, ...rest } = value; return rest; };
            if (!original || !(0, node_util_1.isDeepStrictEqual)(connection(provider), connection(original)))
                throw new Error('Migration preview connection or provider identities changed; create another preview.');
            for (const model of provider.models) {
                if (!(0, node_util_1.isDeepStrictEqual)(model, originalModels.get(model.recordId.toLowerCase())))
                    throw new Error('Migration preview model identities or settings changed; create another preview.');
                associations.set(model.recordId.toLowerCase(), provider.recordId);
            }
        }
        const publicRoot = (value) => { const { providers, ...rest } = value; return rest; };
        if (associations.size !== originalModels.size || !(0, node_util_1.isDeepStrictEqual)(publicRoot(config), publicRoot(plan.config)))
            throw new Error('Migration preview settings or identities changed; create another preview.');
        const regroup = (target) => typeof target === 'string' ? target :
            { ...target, providerRecordId: associations.get(target.modelRecordId.toLowerCase()) || target.providerRecordId };
        config.routing.defaultTarget = regroup(config.routing.defaultTarget);
        for (const rule of config.routing.rules)
            if (rule.target !== 'default')
                rule.target = regroup(rule.target);
        return (0, providerConfig_1.normalizeProviderConfig)(config).config;
    }
    export(payload) {
        const config = copy(this.runtime.config.reload().config);
        if (payload?.providerRecordId) {
            const item = Object.entries(config.providers).find(([, provider]) => sameId(provider.recordId, payload.providerRecordId));
            if (!item)
                throw new Error('Provider no longer exists.');
            config.providers = { [item[0]]: item[1] };
            config.routing = { defaultTarget: 'origin', rules: [] };
        }
        return { yaml: (0, providerConfig_1.serializeProviderConfig)(config) };
    }
    previewImport(payload) {
        if (payload?.mode !== undefined && !['merge', 'replace'].includes(payload.mode))
            throw new Error('Invalid provider import mode.');
        const incoming = (0, providerConfig_1.parseProviderConfig)(payload?.yaml).config;
        const current = this.runtime.config.reload();
        if (current.status !== 'current')
            throw new Error('Configuration changed or is invalid. Repair it before importing.');
        let selected = Object.entries(incoming.providers);
        if (payload.providerRecordId) {
            if (!Object.values(current.config.providers).some((provider) => sameId(provider.recordId, payload.providerRecordId)))
                throw new Error('The selected Provider record no longer exists.');
            selected = selected.filter(([, provider]) => sameId(provider.recordId, payload.providerRecordId));
            if (selected.length !== 1)
                throw new Error('Provider-only import requires a matching record UUID in the source.');
        }
        let result = copy(incoming);
        if (payload.mode !== 'replace' || payload.providerRecordId) {
            result = payload.providerRecordId ? copy(current.config) : { ...copy(current.config), ...copy(incoming),
                providers: copy(current.config.providers), routing: copy(current.config.routing) };
            const previousProviders = new Map(Object.values(result.providers).map((provider) => [provider.recordId.toLowerCase(), provider]));
            const selectedIds = new Set(selected.map(([, provider]) => provider.recordId.toLowerCase()));
            for (const [id, provider] of Object.entries(result.providers))
                if (selectedIds.has(provider.recordId.toLowerCase()))
                    delete result.providers[id];
            for (const [providerId, input] of selected) {
                const provider = copy(input), live = previousProviders.get(input.recordId.toLowerCase());
                if (live && payload.mode !== 'replace') {
                    const newIds = new Set(provider.models.map((model) => model.recordId.toLowerCase()));
                    provider.models.push(...live.models.filter((model) => !newIds.has(model.recordId.toLowerCase())));
                }
                if (own(result.providers, providerId) && !sameId(result.providers[providerId].recordId, provider.recordId))
                    throw new Error('An imported Provider ID belongs to a different UUID; rename it in the preview source.');
                result.providers[providerId] = provider;
            }
            if (!payload.providerRecordId) {
                const rules = new Map(result.routing.rules.map((rule) => [rule.sourceModel, rule]));
                for (const rule of incoming.routing.rules)
                    rules.set(rule.sourceModel, rule);
                result.routing = { ...result.routing, ...incoming.routing, rules: [...rules.values()] };
            }
        }
        // The repository applies deletion reconciliation to the preview too, so confirmation matches what was reviewed.
        const previewStore = this.previewReplacement(current.config, result);
        const normalized = (0, providerConfig_1.normalizeProviderConfig)(previewStore);
        const deleted = Object.values(current.config.providers).flatMap((provider) => {
            const remaining = Object.values(normalized.config.providers).find((item) => sameId(item.recordId, provider.recordId));
            return [
                ...(!remaining ? [{ recordId: provider.recordId, name: provider.displayName || 'Provider' }] : []),
                ...provider.models.filter((model) => !remaining?.models.some((item) => sameId(item.recordId, model.recordId)))
                    .map((model) => ({ recordId: model.recordId, name: model.name || model.id })),
            ];
        });
        const token = this.plan({ kind: 'import', fingerprint: current.revision,
            credentialFingerprint: this.credentialFingerprint(), config: normalized.config });
        return { token, preview: { config: copy(normalized.config), diagnostics: normalized.diagnostics, deleted,
                warnings: [{ code: 'credentials-not-imported', message: 'Saved keys are retained for matching UUIDs; new providers need credentials.', requiresAttention: true }] } };
    }
    confirmImport(payload) {
        const plan = this.takePlan(payload?.token, 'import');
        const check = () => {
            if (this.credentialFingerprint() !== plan.credentialFingerprint)
                throw new Error('Credentials changed after preview. Create a new import preview before confirming.');
        };
        check();
        this.transaction(({ config, credentials }) => {
            const before = config.reload();
            config.replace(plan.config, plan.fingerprint);
            const remaining = new Set(Object.values(plan.config.providers).map((provider) => provider.recordId.toLowerCase()));
            for (const provider of Object.values(before.config.providers))
                if (!remaining.has(provider.recordId.toLowerCase()))
                    credentials.delete(provider.recordId);
        }, check);
        this.plans.delete(payload.token);
        return this.changed();
    }
    previewReplacement(previous, next) {
        const result = copy(next);
        for (const rule of result.routing.rules) {
            const target = rule.target;
            if (typeof target === 'string')
                continue;
            const old = Object.values(previous.providers).find((provider) => sameId(provider.recordId, target.providerRecordId));
            if (!old?.models.some((model) => sameId(model.recordId, target.modelRecordId)))
                continue;
            const current = Object.values(next.providers).find((provider) => sameId(provider.recordId, target.providerRecordId));
            if (!current?.models.some((model) => sameId(model.recordId, target.modelRecordId)))
                rule.target = 'default';
        }
        return result;
    }
    /** Prepare using the existing stores in a private same-volume directory, then publish YAML last.
     * The stores' real lock names exclude cooperating writers. Every publication and rollback also
     * compares exact bytes so an external writer's newer credentials are never replaced by a rollback.
     * This handles synchronous failures; it does not promise a cross-file filesystem crash transaction.
     */
    transaction(operation, validate = () => { }) {
        const directory = path.resolve(this.options.directory), configName = path.basename(this.runtime.config.filename);
        const credentialName = path.basename(this.runtime.credentials.filename);
        const names = [credentialName, ...IDENTITY_FILES, configName];
        const locks = [];
        const stage = path.join(directory, `.provider-transaction-${(0, node_crypto_1.randomUUID)()}`);
        const entries = new Map();
        const published = [];
        let repository, preserveRecovery = false;
        try {
            fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
            for (const name of [configName, credentialName, ...IDENTITY_FILES]) {
                const filename = path.join(directory, `${name}.lock`);
                try {
                    locks.push({ filename, descriptor: fs.openSync(filename, 'wx', 0o600) });
                }
                catch {
                    throw new Error('Provider files are being modified by another writer.');
                }
            }
            validate();
            fs.mkdirSync(stage, { mode: 0o700 });
            for (const name of names) {
                const filename = path.join(directory, name), staged = path.join(stage, name), before = readOptional(filename);
                entries.set(name, { filename, staged, before });
                if (before !== undefined) {
                    fs.writeFileSync(staged, before, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
                    fs.writeFileSync(`${staged}.original`, before, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
                }
            }
            repository = new providerConfigStore_1.ProviderConfigStore(path.join(stage, configName));
            operation({ config: repository, credentials: new providerCredentials_1.ProviderCredentialStore(path.join(stage, credentialName), this.options.codec),
                setFile: (name, content) => {
                    if (!IDENTITY_FILES.includes(name))
                        throw new Error('Invalid prepared provider file.');
                    fs.writeFileSync(entries.get(name).staged, content, { encoding: 'utf8', mode: 0o600 });
                } });
            for (const entry of entries.values())
                entry.next = readOptional(entry.staged);
            validate();
            for (const [name, entry] of entries) {
                if (entry.next === entry.before)
                    continue;
                for (const [otherName, other] of entries) {
                    if (readOptional(other.filename) !== (published.includes(otherName) ? other.next : other.before))
                        throw new Error('Provider files changed during preparation.');
                }
                if (entry.next === undefined)
                    throw new Error('Prepared provider file is missing.');
                fs.renameSync(entry.staged, entry.filename);
                published.push(name);
            }
        }
        catch (error) {
            for (const name of [...published].reverse()) {
                const entry = entries.get(name);
                try {
                    if (readOptional(entry.filename) !== entry.next) {
                        preserveRecovery = true;
                        continue;
                    }
                    if (entry.before === undefined)
                        fs.unlinkSync(entry.filename);
                    else {
                        const rollback = `${entry.staged}.rollback`;
                        fs.writeFileSync(rollback, entry.before, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
                        fs.renameSync(rollback, entry.filename);
                    }
                }
                catch {
                    preserveRecovery = true;
                }
            }
            if (preserveRecovery)
                throw new Error('Save failed and some files could not be rolled back safely. Concurrent changes were preserved; keep this draft and inspect local transaction recovery files.');
            if (error instanceof providerConfigStore_1.ProviderEditConflict || error instanceof providerConfigStore_1.ProviderRevisionConflict || error instanceof MigrationReviewRequired)
                throw error;
            throw new Error('Provider settings or credentials changed, or could not be saved. Nothing was committed; keep this draft and retry.');
        }
        finally {
            repository?.close();
            if (!preserveRecovery && fs.existsSync(stage))
                fs.rmSync(stage, { recursive: true, force: true });
            for (const lock of locks.reverse()) {
                fs.closeSync(lock.descriptor);
                fs.unlinkSync(lock.filename);
            }
        }
    }
    plan(value) {
        for (const [token, plan] of this.plans)
            if (plan.expires < Date.now())
                this.plans.delete(token);
        const token = (0, node_crypto_1.randomUUID)();
        this.plans.set(token, { ...copy(value), expires: Date.now() + 15 * 60000 });
        return token;
    }
    takePlan(token, kind) {
        const plan = this.plans.get(token);
        if (!plan || plan.kind !== kind || plan.expires < Date.now())
            throw new Error('Preview expired or is not available. Generate another preview.');
        return copy(plan);
    }
    credentialFingerprint() { return sha(JSON.stringify(readOptional(this.runtime.credentials.filename) ?? null)); }
    fingerprint() {
        return sha(JSON.stringify(MIGRATION_FILES.map((name) => [name, readOptional(path.join(this.options.directory, name)) ?? null])));
    }
    changed() { void this.refresh(); return this.get(); }
    async refresh() {
        if (!this.options.refresh) {
            this.refreshState = { state: 'pending', message: 'Configuration saved; native host refresh adapter is not connected.' };
            return this.refreshState;
        }
        // One native refresh at a time; edits arriving during it require one final pass.
        // This also prevents an older completion from overwriting a newer result.
        this.refreshAgain = true;
        if (!this.refreshWork) {
            const refresh = this.options.refresh;
            this.refreshWork = Promise.resolve().then(async () => {
                try {
                    while (this.refreshAgain) {
                        this.refreshAgain = false;
                        this.refreshState = { state: 'refreshing' };
                        try {
                            const result = await refresh();
                            this.refreshState = { state: 'confirmed', result };
                        }
                        catch {
                            this.refreshState = { state: 'failed', message: 'Native model refresh was not confirmed; retry.' };
                        }
                    }
                    return this.refreshState;
                }
                finally {
                    this.refreshWork = undefined;
                }
            });
        }
        return this.refreshWork;
    }
}
exports.ProviderService = ProviderService;
//# sourceMappingURL=providerService.js.map