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
exports.ProviderNativeSelectionHost = exports.ProviderNativeSelectionError = void 0;
exports.validateNativeSelectionEvent = validateNativeSelectionEvent;
exports.getProviderNativeSelectionHost = getProviderNativeSelectionHost;
exports.connectNativeSelectionRelay = connectNativeSelectionRelay;
/** Trusted native picker/prepared events → persistent role mirrors. No Electron or application RPC dependency. */
const fs = __importStar(require("node:fs"));
const path = __importStar(require("node:path"));
const node_crypto_1 = require("node:crypto");
const node_util_1 = require("node:util");
const yaml_1 = require("yaml");
const providerNativeCatalog_1 = require("./providerNativeCatalog");
const providerConfig_1 = require("./providerConfig");
const sessionModelSnapshots_1 = require("./sessionModelSnapshots");
class ProviderNativeSelectionError extends Error {
    constructor(code, message) {
        super(message);
        this.code = code;
        this.status = 503;
        this.name = 'ProviderNativeSelectionError';
    }
}
exports.ProviderNativeSelectionError = ProviderNativeSelectionError;
/** A stored choice the current configuration can no longer execute; these keep their own message. */
const selectionUnavailableCodes = new Set([
    'missing-provider', 'missing-model', 'provider-disabled', 'model-disabled', 'effort-unavailable', 'effort-required',
]);
const ROLES = ['chat', 'orchestrator', 'executor'];
const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}';
const STABLE = new RegExp(`^(?:models/)?(?:custom|record)-(${UUID})(?:-([a-z]+))?$`, 'i');
const object = (value) => !!value && typeof value === 'object' && !Array.isArray(value);
const equalId = (left, right) => left.toLowerCase() === right.toLowerCase();
const clone = (value) => JSON.parse(JSON.stringify(value));
function fail(code, message) { throw new ProviderNativeSelectionError(code, message); }
function text(value, optional = false) {
    if (value === undefined && optional)
        return undefined;
    if (typeof value !== 'string' || !value || value.length > 512 || value !== value.trim() || /[\u0000-\u0020\u007f]/.test(value))
        fail('invalid-event', 'A bounded native session or scope identifier is required.');
    return value;
}
function keys(value, allowed) {
    if (Object.keys(value).some((key) => !allowed.includes(key)))
        fail('invalid-event', 'Native selection event contains unsupported fields.');
}
function selection(value) {
    if (!object(value))
        fail('invalid-selector', 'A native model selector is required.');
    keys(value, ['value', 'modelId', 'effort']);
    if (!(typeof value.value === 'number' && Number.isSafeInteger(value.value) && value.value > 0)
        && !(typeof value.value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,511}$/.test(value.value)))
        fail('invalid-selector', 'The native model selector is invalid or unspecified.');
    if (value.modelId !== undefined && (typeof value.modelId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,511}$/.test(value.modelId)))
        fail('invalid-selector', 'The native catalog model ID is invalid.');
    if (value.effort !== undefined && (typeof value.effort !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(value.effort)))
        fail('invalid-selector', 'The native reasoning level is invalid.');
    return clone(value);
}
function role(value) {
    if (!ROLES.includes(value))
        fail('invalid-event', 'The native selection role is unsupported.');
    return value;
}
/** Copy only the witnessed contract; prompts, keys, arbitrary flags and unknown event kinds are refused. */
function validateNativeSelectionEvent(input) {
    if (!object(input) || typeof input.kind !== 'string')
        fail('invalid-event', 'A native selection event is required.');
    if (input.kind === 'model-picked' || input.kind === 'default-model-picked') {
        const isDefault = input.kind === 'default-model-picked';
        keys(input, isDefault ? ['kind', 'role', 'selection'] : ['kind', 'role', 'selection', 'conversationId', 'fallbackConversationId']);
        const selectedRole = role(input.role);
        if (isDefault && selectedRole === 'chat')
            fail('invalid-event', 'Chat is not an observed global role default.');
        return { kind: input.kind, role: selectedRole, selection: selection(input.selection),
            ...(!isDefault && input.conversationId !== undefined ? { conversationId: text(input.conversationId) } : {}),
            ...(!isDefault && input.fallbackConversationId !== undefined ? { fallbackConversationId: text(input.fallbackConversationId) } : {}) };
    }
    if (input.kind === 'defaults-picked') {
        keys(input, ['kind', 'selections']);
        if (!object(input.selections))
            fail('invalid-event', 'Native role defaults are missing.');
        keys(input.selections, ['orchestrator', 'executor']);
        return { kind: input.kind, selections: { orchestrator: selection(input.selections.orchestrator), executor: selection(input.selections.executor) } };
    }
    if (input.kind === 'cascade-started') {
        keys(input, ['kind', 'cascadeId', 'requestedCascadeId', 'selection']);
        return { kind: input.kind, cascadeId: text(input.cascadeId),
            ...(input.requestedCascadeId === undefined ? {} : { requestedCascadeId: text(input.requestedCascadeId) }),
            ...(input.selection === undefined ? {} : { selection: selection(input.selection) }) };
    }
    if (input.kind === 'side-question-prepared') {
        keys(input, ['kind', 'cascadeId', 'inherited', 'selection', 'configuredModel']);
        const cascadeId = text(input.cascadeId);
        if (typeof input.inherited !== 'boolean')
            fail('invalid-event', 'The side question inheritance witness is required.');
        if (input.inherited) {
            if (input.selection !== undefined || input.configuredModel !== undefined)
                fail('invalid-event', 'Inherited side questions cannot claim a witnessed model.');
            return { kind: input.kind, cascadeId, inherited: true };
        }
        const choice = selection(input.selection);
        if (typeof input.configuredModel !== 'number' || !Number.isSafeInteger(input.configuredModel) || input.configuredModel <= 0
            || choice.value !== input.configuredModel)
            fail('selection-conflict', 'The side question selector must match its actual configured model.');
        return { kind: input.kind, cascadeId, inherited: false, selection: choice, configuredModel: input.configuredModel };
    }
    if (input.kind !== 'generation-prepared')
        fail('invalid-event', 'The native selection event kind is unsupported.');
    keys(input, ['kind', 'cascadeId', 'clientMessageId', 'mode', 'selections', 'configuredModels', 'executorInheritedPlanner']);
    if (!['chat', 'orchestrator', 'inherited'].includes(input.mode) || !object(input.selections) || !object(input.configuredModels))
        fail('invalid-event', 'Native generation selection metadata is incomplete.');
    keys(input.selections, ROLES);
    keys(input.configuredModels, ['planModel', 'executionModel']);
    const selections = {};
    for (const [key, value] of Object.entries(input.selections))
        selections[role(key)] = selection(value);
    const configuredModels = {};
    for (const [key, value] of Object.entries(input.configuredModels)) {
        if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0)
            fail('invalid-event', 'Native planner selectors are invalid.');
        configuredModels[key] = value;
    }
    if (input.executorInheritedPlanner !== undefined && input.executorInheritedPlanner !== true)
        fail('invalid-event', 'The collapsed native role witness is invalid.');
    return { kind: input.kind, cascadeId: text(input.cascadeId), mode: input.mode, selections,
        configuredModels, ...(input.clientMessageId === undefined ? {} : { clientMessageId: text(input.clientMessageId) }),
        ...(input.executorInheritedPlanner === true ? { executorInheritedPlanner: true } : {}) };
}
function sameTarget(left, right) {
    return equalId(left.providerRecordId, right.providerRecordId) && equalId(left.modelRecordId, right.modelRecordId) && left.effort === right.effort;
}
function targetOf(snapshot) {
    return { kind: 'model', providerRecordId: snapshot.providerRecordId, modelRecordId: snapshot.modelRecordId,
        ...(snapshot.effort === undefined ? {} : { effort: snapshot.effort }) };
}
function stableAliases(target) {
    const suffix = target.effort === undefined ? '' : `-${target.effort}`, uuid = target.modelRecordId.toLowerCase();
    return [`custom-${uuid}${suffix}`, `models/custom-${uuid}${suffix}`, `record-${uuid}${suffix}`, `models/record-${uuid}${suffix}`];
}
function selectorValues(value) {
    return value.modelId === undefined ? [value.value] : [value.value, value.modelId];
}
function indexOf(value) {
    const match = typeof value === 'string' ? /^(?:models\/)?MODEL_PLACEHOLDER_M(0|[1-9]\d*)$/.exec(value) : undefined;
    const numeric = typeof value === 'number' ? value : /^\d+$/.test(value) ? Number(value) : undefined;
    const index = match ? Number(match[1]) : numeric === undefined ? undefined : numeric - 1000;
    return Number.isSafeInteger(index) && index >= 0 && index <= 650 ? index : undefined;
}
/** The factory shares provenance with the proxy only inside this host process; persisted custom mirrors also survive restart. */
class ProviderNativeSelectionHost {
    constructor(runtime, options = {}) {
        this.runtime = runtime;
        this.capabilities = Object.freeze({ preparedConversationGeneration: true, preparedSideQuestionGeneration: true, awaitHostPersistence: true,
            pureNativeInheritedPassthrough: true, inferredSubagentRoles: false, unscopedPickerReselection: false });
        this.pending = new Map();
        this.prepared = new Map();
        this.clock = options.clock || Date.now;
        this.maxPending = options.maxPending ?? 512;
        this.maxSessions = options.maxSessions ?? 2048;
        this.lifetime = options.intentLifetimeMs ?? 300000;
        if (![this.maxPending, this.maxSessions, this.lifetime].every((value) => Number.isSafeInteger(value) && value > 0))
            fail('invalid-event', 'Native selection host limits must be positive integers.');
    }
    record(input, scopeId = 'default') {
        const event = validateNativeSelectionEvent(input);
        text(scopeId);
        if (!this.runtime.enabled())
            return { kind: 'ignored', reason: 'providers-disabled' };
        this.expire();
        if (event.kind === 'default-model-picked' || event.kind === 'defaults-picked')
            return { kind: 'ignored', reason: 'global-defaults-do-not-update-existing-sessions' };
        if (event.kind === 'model-picked') {
            // A primary draft owns its choice; its parent's fallback ID is not permission to edit the parent session.
            const owner = event.conversationId;
            if (!owner)
                return { kind: 'ignored', reason: 'picker-has-no-correlatable-session' };
            const key = `${scopeId}\0${owner}`;
            if (!this.pending.has(key) && this.pending.size >= this.maxPending)
                fail('capacity-exceeded', 'Too many pending native selections.');
            const choices = this.pending.get(key) || new Map();
            choices.set(event.role, { selection: event.selection, expires: this.clock() + this.lifetime });
            this.pending.set(key, choices);
            return { kind: 'intent' };
        }
        if (event.kind === 'cascade-started') {
            if (event.requestedCascadeId && event.requestedCascadeId !== event.cascadeId) {
                const oldKey = `${scopeId}\0${event.requestedCascadeId}`, newKey = `${scopeId}\0${event.cascadeId}`;
                const previous = this.pending.get(oldKey);
                if (previous) {
                    if (this.pending.has(newKey))
                        fail('selection-conflict', 'Two draft selections claim the same actual native session.');
                    this.pending.delete(oldKey);
                    this.pending.set(newKey, previous);
                }
            }
            return { kind: 'bound', sessionId: event.cascadeId };
        }
        try {
            if (event.kind === 'side-question-prepared') {
                if (event.inherited) {
                    // No parent identifier is accepted here: server-managed inheritance does not prove a role or selection.
                    if (Object.keys(this.runtime.sessions.load(event.cascadeId)?.selections || {}).length)
                        fail('role-unresolved', 'The side question has no witnessed model; its existing provider mirror cannot be substituted.');
                    this.prepared.delete(event.cascadeId);
                    return { kind: 'prepared', sessionId: event.cascadeId, roles: [], persisted: false, reason: 'side-question-unresolved-selection' };
                }
                return this.prepare({ kind: 'generation-prepared', cascadeId: event.cascadeId, mode: 'chat',
                    selections: { chat: event.selection }, configuredModels: { planModel: event.configuredModel } }, scopeId);
            }
            return this.prepare(event, scopeId);
        }
        catch (error) {
            if (error instanceof ProviderNativeSelectionError)
                throw error;
            // A selection whose record was deleted, disabled, or whose effort was removed is a configuration
            // conflict, not a storage failure: name the cause instead of blaming persistence.
            if (error instanceof sessionModelSnapshots_1.SessionModelSnapshotError) {
                const code = selectionUnavailableCodes.has(error.code) ? 'selection-unavailable' : 'storage-failed';
                if (code === 'selection-unavailable')
                    throw new ProviderNativeSelectionError(code, error.message);
            }
            // Codecs and filesystem exceptions may contain private paths or pasted data. Never relay them into a page.
            throw new ProviderNativeSelectionError('storage-failed', 'The native session selection could not be persisted; retry after resolving the session/configuration conflict.');
        }
    }
    /** Only real cascade labels are considered. hashedsession_id, body flags, and a global "last session" are never used. */
    provenance(labels, selectors) {
        if (!this.runtime.enabled() || !object(labels) || labels.cascade_id === undefined)
            return undefined;
        const id = text(labels.cascade_id);
        if (!Array.isArray(selectors) || selectors.length > 32)
            fail('invalid-selector', 'A bounded selector list is required.');
        const values = selectors.filter((item) => typeof item === 'string' || typeof item === 'number');
        if (typeof labels.model_enum === 'string' || typeof labels.model_enum === 'number')
            values.push(labels.model_enum);
        const observed = this.prepared.get(id);
        const current = this.runtime.sessions.load(id);
        const registry = this.registry();
        let bindings = observed?.bindings;
        if (!bindings && current) {
            // Restart recovery only recovers exact custom selectors; it cannot invent which native model was picked.
            bindings = {};
            for (const [key, saved] of Object.entries(current.selections))
                bindings[key] = this.savedBinding(saved, registry);
        }
        if (!bindings) {
            const ancestors = [labels.root_cascade_id, labels.parent_cascade_id].filter((item) => typeof item === 'string' && !!item);
            if (ancestors.some((ancestor) => this.prepared.has(ancestor) || this.runtime.sessions.load(ancestor))
                && values.some((value) => this.customLooking(value, registry)))
                fail('role-unresolved', 'A child request has no witnessed role selection; its parent session mirror cannot be substituted.');
            return undefined;
        }
        const matches = Object.entries(bindings).filter(([, bound]) => values.some((value) => bound.aliases.has(String(value))))
            .sort(([left], [right]) => ROLES.indexOf(left) - ROLES.indexOf(right));
        if (!matches.length)
            return undefined;
        const config = matches.some(([key]) => !!current?.selections[key]) ? this.runtime.config.reload().config : undefined;
        // Validate every matching role before choosing a canonical one; an unavailable secondary role cannot be hidden.
        const executions = matches.map(([key, bound]) => {
            const saved = current?.selections[key];
            if (bound.target ? !saved || !sameTarget(bound.target, saved) : !!saved)
                fail('session-changed', 'The session selection changed after native preparation; prepare the request again.');
            return saved ? (0, sessionModelSnapshots_1.getExecutionSelection)(saved, config) : undefined;
        });
        const [selectedRole, bound] = matches[0], execution = executions[0];
        if (matches.length > 1 && !matches.every(([, other], index) => {
            const candidate = executions[index];
            if (!bound.target || !other.target) {
                return !bound.target && !other.target && !execution && !candidate
                    && String(bound.selection.value) === String(other.selection.value)
                    && bound.selection.effort === other.selection.effort
                    && (bound.selection.modelId === undefined || other.selection.modelId === undefined
                        || bound.selection.modelId === other.selection.modelId);
            }
            return sameTarget(bound.target, other.target) && !!execution && !!candidate
                && equalId(execution.currentProvider.recordId, candidate.currentProvider.recordId)
                && (0, node_util_1.isDeepStrictEqual)({ provider: execution.provider, model: execution.model, effort: execution.effort }, { provider: candidate.provider, model: candidate.model, effort: candidate.effort });
        }))
            fail('ambiguous-role', 'The requested selector belongs to multiple session roles with different execution settings; native role provenance is required.');
        // Equivalent roles keep their independent mirrors. This deterministic choice is not a claim about the native caller's role.
        return { sessionId: id, role: selectedRole, ...(bound.target ? {} : { explicitlySelectedNative: true }) };
    }
    /**
     * Remote Control and other frontends never run the local preload relay, so a cascade can arrive
     * without a prepared witness. Its own selector is then adopted into that cascade's mirror.
     *
     * A root cascade is authoritative for itself. A descendant is adopted only when one of its
     * ancestors is already a tracked provider session (the orchestrator's executor phase), so an
     * unrelated child never runs a custom model. Nothing is ever borrowed from the ancestor mirror:
     * the descendant gets its own entry, and only reachability is shared.
     */
    adoptUnwitnessedSelection(labels, selectors) {
        if (!this.runtime.enabled() || !object(labels))
            return undefined;
        const cascadeId = text(labels.cascade_id, true);
        if (!cascadeId)
            return undefined;
        const root = text(labels.root_cascade_id, true), parent = text(labels.parent_cascade_id, true);
        const isRoot = (root === undefined || root === cascadeId) && (parent === undefined || parent === cascadeId);
        if (!isRoot) {
            const ancestors = [root, parent].filter((id) => !!id && id !== cascadeId);
            if (!ancestors.some((id) => !!this.runtime.sessions.load(id)))
                return undefined;
        }
        if (this.prepared.has(cascadeId))
            return undefined;
        try {
            const catalog = this.runtime.nativeCatalog(), config = this.runtime.config.reload().config;
            const state = this.runtime.sessions.load(cascadeId), registry = this.registry();
            let chosen;
            for (const selector of selectors) {
                if (typeof selector !== 'string' || !selector)
                    continue;
                // Adoption needs a target this runtime knows, including a renamed model's previous ID.
                if (!(0, providerNativeCatalog_1.resolveProviderNativeVariant)(catalog, selector) && !this.runtime.retiredTarget(selector))
                    continue;
                const bound = this.bind({ value: selector }, catalog, config, state, registry);
                if (bound.target) {
                    chosen = bound;
                    break;
                }
            }
            if (!chosen?.target)
                return undefined;
            const next = state ? clone(state)
                : { schemaVersion: 1, sessionId: cascadeId, revision: 'new', selections: {} };
            const entries = Object.entries(next.selections);
            const existing = entries.find(([, saved]) => sameTarget(saved, chosen.target));
            const role = existing ? existing[0] : 'chat';
            if (!existing) {
                next.selections[role] = (0, sessionModelSnapshots_1.captureModelSelection)(config, chosen.target);
                this.runtime.sessions.save(next, state?.revision ?? null);
            }
            return { sessionId: cascadeId, role };
        }
        catch (error) {
            if (error instanceof ProviderNativeSelectionError)
                throw error;
            throw new ProviderNativeSelectionError('storage-failed', 'The native session selection could not be persisted; retry after resolving the session/configuration conflict.');
        }
    }
    /** A renderer's lifetime does not own durable custom mirrors. It only owns its uncommitted intentions and witnesses. */
    releaseScope(scopeId) {
        text(scopeId);
        for (const key of this.pending.keys())
            if (key.startsWith(`${scopeId}\0`))
                this.pending.delete(key);
        for (const [id, value] of this.prepared)
            if (value.scopeId === scopeId)
                this.prepared.delete(id);
    }
    prepare(event, scopeId) {
        const catalog = this.runtime.nativeCatalog(), config = this.runtime.config.reload().config;
        const state = this.runtime.sessions.load(event.cascadeId), registry = this.registry();
        if (!event.selections.chat)
            fail('role-unresolved', 'The native prepared generation has no witnessed chat selector.');
        const bindings = {};
        for (const [key, value] of Object.entries(event.selections))
            bindings[key] = this.bind(value, catalog, config, state, registry);
        const involvesCustom = Object.values(bindings).some((bound) => !!bound.target) || Object.keys(state?.selections || {}).length > 0;
        if (event.mode === 'inherited') {
            if (involvesCustom)
                fail('role-unresolved', 'Inherited native role configuration is unresolved for this provider session.');
            this.remember(event.cascadeId, { scopeId, bindings: { chat: bindings.chat } });
            return { kind: 'prepared', sessionId: event.cascadeId, roles: [], persisted: false, reason: 'pure-native-inherited' };
        }
        if (event.mode === 'chat' && (bindings.orchestrator || bindings.executor))
            fail('role-unresolved', 'Chat preparation contains unsupported role selections.');
        if (event.mode === 'orchestrator') {
            const witnessed = !!bindings.orchestrator && !!bindings.executor && event.configuredModels.planModel === event.selections.orchestrator?.value
                && (event.configuredModels.executionModel === event.selections.executor?.value
                    || (event.executorInheritedPlanner === true && event.configuredModels.executionModel === undefined
                        && event.selections.orchestrator?.value === event.selections.executor?.value));
            if (!witnessed) {
                if (involvesCustom)
                    fail('role-unresolved', 'Native orchestrator/executor selectors are incomplete; provider role mirrors were not changed.');
                this.remember(event.cascadeId, { scopeId, bindings: { chat: bindings.chat } });
                return { kind: 'prepared', sessionId: event.cascadeId, roles: [], persisted: false, reason: 'pure-native-unresolved-roles' };
            }
        }
        const intentKey = `${scopeId}\0${event.cascadeId}`, intentions = this.pending.get(intentKey);
        const next = state ? clone(state) : { schemaVersion: 1, sessionId: event.cascadeId, revision: 'new', selections: {} };
        let changed = false;
        const applied = [];
        for (const [key, bound] of Object.entries(bindings)) {
            const selectedRole = key, saved = next.selections[selectedRole], intent = intentions?.get(selectedRole);
            const explicitReselection = !!intent && this.sameSelection(intent.selection, bound.selection, catalog, config, state, registry);
            if (bound.target) {
                if (saved && sameTarget(saved, bound.target) && !explicitReselection)
                    (0, sessionModelSnapshots_1.getExecutionSelection)(saved, config);
                else {
                    next.selections[selectedRole] = (0, sessionModelSnapshots_1.captureModelSelection)(config, bound.target);
                    changed = true;
                }
            }
            else if (saved) {
                delete next.selections[selectedRole];
                changed = true;
            }
            if (explicitReselection)
                applied.push(selectedRole);
        }
        // One session-wide CAS commits every role together, or none; never leave half of an orchestrator pair saved.
        if (changed)
            this.runtime.sessions.save(next, state?.revision ?? null);
        else if ((this.runtime.sessions.load(event.cascadeId)?.revision ?? null) !== (state?.revision ?? null))
            fail('session-changed', 'Another client changed the session during native preparation.');
        this.remember(event.cascadeId, { scopeId, bindings });
        for (const selectedRole of applied)
            intentions.delete(selectedRole);
        if (intentions && !intentions.size)
            this.pending.delete(intentKey);
        return { kind: 'prepared', sessionId: event.cascadeId, roles: Object.keys(bindings), persisted: changed };
    }
    sameSelection(left, right, catalog, config, state, registry) {
        const a = this.bind(left, catalog, config, state, registry), b = this.bind(right, catalog, config, state, registry);
        return a.target && b.target ? sameTarget(a.target, b.target) : !a.target && !b.target
            && selectorValues(a.selection).some((value) => b.aliases.has(String(value)));
    }
    bind(value, catalog, config, state, registry) {
        const values = selectorValues(value), found = [], native = [];
        for (const candidate of values) {
            const variant = (0, providerNativeCatalog_1.resolveProviderNativeVariant)(catalog, candidate);
            if (variant) {
                found.push({ kind: 'model', providerRecordId: variant.providerRecordId, modelRecordId: variant.modelRecordId,
                    ...(variant.effort === undefined ? {} : { effort: variant.effort }) });
                continue;
            }
            // A renamed model still answers its previous readable ID.
            const retired = this.runtime.retiredTarget(candidate);
            if (retired) {
                found.push(retired);
                continue;
            }
            const index = indexOf(candidate);
            if (index !== undefined && registry.reserved.includes(index)) {
                native.push(candidate);
                continue;
            }
            const owner = index === undefined ? undefined : Object.entries(registry.assignments).find(([, assigned]) => assigned === index)?.[0];
            const stable = typeof (owner || candidate) === 'string' ? STABLE.exec(String(owner || candidate)) : undefined;
            if (stable) {
                const saved = Object.values(state?.selections || {}).find((item) => equalId(item.modelRecordId, stable[1]));
                const provider = Object.values(config.providers).find((item) => item.models.some((model) => equalId(model.recordId, stable[1])));
                const effort = stable[2]?.toLowerCase();
                if (!provider && !saved || effort !== undefined && !(0, providerConfig_1.isReasoningEffortKey)(effort))
                    fail('selection-unavailable', 'The selected provider model or effort is unavailable; reselect it.');
                found.push({ kind: 'model', providerRecordId: provider?.recordId || saved.providerRecordId,
                    modelRecordId: stable[1].toLowerCase(), ...(effort === undefined ? {} : { effort }) });
                continue;
            }
            if (owner || this.customLooking(candidate, registry))
                fail('selection-unavailable', 'The selected custom model identity is unavailable; reselect it.');
            native.push(candidate);
        }
        // A readable model ID changes when the model is renamed, so a page or pending intent can resend
        // the old spelling beside the current enum. An unresolvable string cannot own a published ID, so
        // the enum stays authoritative; a published selector naming another model still conflicts below.
        if (found.length && native.length && found.every((item) => sameTarget(item, found[0]))
            && native.every((item) => typeof item === 'string'))
            native.length = 0;
        if (found.length && (native.length || found.some((item) => !sameTarget(item, found[0]))))
            fail('selection-conflict', 'Native selector aliases disagree about the selected model.');
        const target = found[0];
        if (target && value.effort !== undefined && value.effort !== target.effort)
            fail('selection-conflict', 'Native family effort metadata disagrees with the selected variant.');
        const aliases = new Set(values.map(String));
        if (target) {
            for (const alias of stableAliases(target))
                aliases.add(alias);
            for (const alias of this.runtime.knownAliases(target))
                aliases.add(alias);
            for (const item of catalog.variants)
                if (sameTarget(target, item)) {
                    [item.identityName, item.catalogId, `models/${item.catalogId}`, item.placeholderId, `models/${item.placeholderId}`, String(item.placeholderValue)].forEach((alias) => aliases.add(alias));
                }
            for (const [name, assigned] of Object.entries(registry.assignments))
                if (stableAliases(target).some((alias) => equalId(alias, name)))
                    [String(1000 + assigned), `MODEL_PLACEHOLDER_M${assigned}`, `models/MODEL_PLACEHOLDER_M${assigned}`].forEach((alias) => aliases.add(alias));
        }
        return { selection: clone(value), aliases, ...(target ? { target } : {}) };
    }
    savedBinding(saved, registry) {
        const target = targetOf(saved), aliases = new Set(stableAliases(target));
        // Model IDs are readable now, so a stored mirror must match the catalog's current spellings.
        try {
            for (const item of this.runtime.nativeCatalog().variants)
                if (sameTarget(target, item))
                    [item.catalogId, `models/${item.catalogId}`, item.identityName].forEach((alias) => aliases.add(alias));
            // A renamed model keeps answering its previous readable ID for this same mirror.
            for (const alias of this.runtime.knownAliases(target))
                aliases.add(alias);
        }
        catch {
            // An unreadable catalog is reported where the generation is resolved.
        }
        for (const [name, index] of Object.entries(registry.assignments))
            if ([...aliases].some((alias) => equalId(alias, name)) && !registry.reserved.includes(index))
                [String(1000 + index), `MODEL_PLACEHOLDER_M${index}`, `models/MODEL_PLACEHOLDER_M${index}`].forEach((alias) => aliases.add(alias));
        return { target, aliases, selection: { value: stableAliases(target)[0], ...(target.effort === undefined ? {} : { effort: target.effort }) } };
    }
    customLooking(value, registry) {
        const index = indexOf(value);
        if (index !== undefined)
            return !registry.reserved.includes(index);
        if (typeof value !== 'string')
            return false;
        if (/^(?:models\/)?(?:custom-|record-|MODEL_PLACEHOLDER_M)/i.test(value))
            return true;
        // Readable catalog IDs carry no prefix, so ownership comes from the published catalog itself.
        try {
            return !!(0, providerNativeCatalog_1.resolveProviderNativeVariant)(this.runtime.nativeCatalog(), value);
        }
        catch {
            return false;
        }
    }
    registry() {
        try {
            const filename = path.join(this.runtime.directory, 'custom_model_identities.json');
            const stat = fs.lstatSync(filename);
            if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 4 * 1024 * 1024)
                throw new Error();
            const raw = fs.readFileSync(filename, 'utf8');
            if ((0, yaml_1.parseDocument)(raw, { version: '1.2', uniqueKeys: true }).errors.length)
                throw new Error();
            const value = JSON.parse(raw);
            if (!object(value) || value.version !== 1 || !object(value.assignments) || !Array.isArray(value.reserved))
                throw new Error();
            const valid = (item) => typeof item === 'number' && Number.isInteger(item) && item >= 0 && item <= 650;
            const assignments = Object.entries(value.assignments);
            if (assignments.some(([key, item]) => !key || ['__proto__', 'constructor', 'prototype'].includes(key) || !valid(item))
                || value.reserved.some((item) => !valid(item)) || new Set(assignments.map(([, item]) => item)).size !== assignments.length)
                throw new Error();
            return value;
        }
        catch (error) {
            if (error.code === 'ENOENT')
                return { assignments: {}, reserved: [] };
            throw new ProviderNativeSelectionError('metadata-unavailable', 'Native identity metadata is invalid or unavailable.');
        }
    }
    remember(id, value) {
        if (!this.prepared.has(id) && this.prepared.size >= this.maxSessions)
            this.prepared.delete(this.prepared.keys().next().value);
        this.prepared.set(id, value);
    }
    expire() {
        for (const [key, choices] of this.pending) {
            for (const [selectedRole, intent] of choices)
                if (intent.expires <= this.clock())
                    choices.delete(selectedRole);
            if (!choices.size)
                this.pending.delete(key);
        }
    }
}
exports.ProviderNativeSelectionHost = ProviderNativeSelectionHost;
const hosts = new WeakMap();
function getProviderNativeSelectionHost(runtime) {
    let host = hosts.get(runtime);
    if (!host) {
        host = new ProviderNativeSelectionHost(runtime);
        hosts.set(runtime, host);
    }
    return host;
}
/** Serialized into main world. There is no publish method and no API for application transports, tokens, or core. */
function installRelay(namespace, maximum) {
    const realm = globalThis;
    const prior = realm[namespace];
    if (prior !== undefined) {
        if (prior && typeof prior === 'object' && prior.cancelled === true) {
            delete realm[namespace];
            return Promise.reject(new Error('NATIVE_SELECTION_RELAY_CANCELLED'));
        }
        return Promise.reject(new Error('NATIVE_SELECTION_RELAY_ALREADY_INSTALLED'));
    }
    const readyEvent = 'agy-native-selection-ready';
    const queued = [];
    const waiting = new Map();
    let take, closed = false, counter = 0;
    let unsubscribe, installed = false;
    let resolveReady, rejectReady;
    const ready = new Promise((resolve, rejectEntry) => { resolveReady = resolve; rejectReady = rejectEntry; });
    const reject = () => new Error('NATIVE_SELECTION_HOST_REJECTED');
    const observer = (event) => {
        if (closed)
            throw reject();
        if (waiting.size >= maximum)
            throw new Error('NATIVE_SELECTION_RELAY_CAPACITY');
        // The subscribe-only native bridge produces a bounded metadata DTO. No request/prompt is forwarded.
        const raw = JSON.stringify(event);
        if (typeof raw !== 'string' || raw.length > 16384)
            throw new Error('NATIVE_SELECTION_RELAY_EVENT_INVALID');
        const dto = JSON.parse(raw), token = `${namespace}:${++counter}`;
        const entry = { token, event: dto };
        const acknowledgement = new Promise((resolve, rejectEntry) => waiting.set(token, { resolve, reject: rejectEntry }));
        if (take) {
            const receiver = take;
            take = undefined;
            receiver(entry);
        }
        else
            queued.push(entry);
        return acknowledgement;
    };
    function close() {
        if (closed)
            return;
        closed = true;
        realm.removeEventListener?.(readyEvent, attach);
        realm.removeEventListener?.('pagehide', close);
        unsubscribe?.();
        if (!installed)
            rejectReady(new Error('NATIVE_SELECTION_RELAY_CANCELLED'));
        for (const entry of waiting.values())
            entry.reject(reject());
        waiting.clear();
        queued.length = 0;
        if (take) {
            const receiver = take;
            take = undefined;
            receiver(null);
        }
        delete realm[namespace];
    }
    function attach() {
        if (closed || installed)
            return;
        const bridge = realm.__agyNativeSelectionBridge;
        if (bridge === undefined)
            return;
        if (!bridge || typeof bridge.subscribe !== 'function' || bridge.capabilities?.awaitPreparedObservers !== true) {
            rejectReady(new Error('NATIVE_SELECTION_BRIDGE_UNAVAILABLE'));
            close();
            return;
        }
        try {
            const release = bridge.subscribe(observer);
            if (typeof release !== 'function')
                throw new Error('Invalid native observer subscription.');
            unsubscribe = release;
            installed = true;
            realm.removeEventListener?.(readyEvent, attach);
            resolveReady(true);
        }
        catch {
            rejectReady(new Error('NATIVE_SELECTION_BRIDGE_UNAVAILABLE'));
            close();
        }
    }
    const relay = Object.freeze({
        take() {
            if (closed)
                return Promise.resolve(null);
            if (!installed)
                return Promise.reject(new Error('NATIVE_SELECTION_RELAY_NOT_READY'));
            if (take)
                return Promise.reject(new Error('NATIVE_SELECTION_RELAY_CONCURRENT_TAKE'));
            if (queued.length)
                return Promise.resolve(queued.shift());
            return new Promise((resolve) => { take = resolve; });
        },
        ack(token, ok) {
            if (typeof token !== 'string' || typeof ok !== 'boolean')
                throw reject();
            const entry = waiting.get(token);
            if (!entry)
                throw new Error('NATIVE_SELECTION_RELAY_UNKNOWN_ACK');
            waiting.delete(token);
            if (ok)
                entry.resolve();
            else
                entry.reject(reject());
        },
        close,
    });
    Object.defineProperty(realm, namespace, { value: relay, configurable: true, enumerable: false, writable: false });
    realm.addEventListener?.('pagehide', close, { once: true });
    if (realm.__agyNativeSelectionBridge === undefined) {
        if (typeof realm.addEventListener !== 'function' || typeof realm.removeEventListener !== 'function') {
            rejectReady(new Error('NATIVE_SELECTION_BRIDGE_UNAVAILABLE'));
            close();
        }
        else
            realm.addEventListener(readyEvent, attach);
    }
    attach();
    return ready;
}
/** One pending take per window. No timer polls; prepared RPC awaits a successful durable host acknowledgement. */
function connectNativeSelectionRelay(host, executeJavaScript, options = {}) {
    const namespace = `__agyNativeSelectionRelay_${(0, node_crypto_1.randomUUID)().replace(/-/g, '')}`;
    const scopeId = options.scopeId || namespace;
    text(scopeId);
    const maximum = options.maxPendingEvents ?? 64;
    if (!Number.isSafeInteger(maximum) || maximum < 1 || maximum > 4096)
        fail('invalid-event', 'Invalid native relay queue limit.');
    let stopped = false;
    const access = `globalThis[${JSON.stringify(namespace)}]`;
    const ready = executeJavaScript(`(${installRelay.toString()})(${JSON.stringify(namespace)},${maximum})`).then((installed) => {
        if (installed !== true)
            throw new Error('NATIVE_SELECTION_RELAY_INSTALL_FAILED');
    });
    async function pageClose(cancelIfAbsent = false) {
        await executeJavaScript(cancelIfAbsent
            ? `(()=>{const relay=${access};if(relay&&typeof relay.close==='function')relay.close();else if(relay===undefined)Object.defineProperty(globalThis,${JSON.stringify(namespace)},{value:Object.freeze({cancelled:true}),configurable:true,enumerable:false,writable:false});})()`
            : `${access}?.close()`);
    }
    const done = (async () => {
        try {
            await ready;
            while (!stopped) {
                const entry = await executeJavaScript(`${access}?.take() ?? null`);
                if (entry === null || entry === undefined || stopped)
                    break;
                if (!object(entry) || typeof entry.token !== 'string' || !entry.token.startsWith(`${namespace}:`) || entry.token.length > 128)
                    throw new Error('NATIVE_SELECTION_RELAY_ENTRY_INVALID');
                let ok = false;
                try {
                    await host.record(entry.event, scopeId);
                    ok = true;
                }
                catch {
                    options.onError?.(new Error('Native selection persistence was rejected; generation was blocked.'));
                }
                await executeJavaScript(`${access}.ack(${JSON.stringify(entry.token)},${ok})`);
            }
        }
        catch (error) {
            if (!stopped && error?.message !== 'NATIVE_SELECTION_RELAY_CANCELLED')
                options.onError?.(new Error('Native selection relay disconnected; pending generation was blocked.'));
        }
        finally {
            stopped = true;
            try {
                await pageClose();
            }
            catch { /* Renderer reload already rejects its pending preparation. */ }
            host.releaseScope(scopeId);
        }
    })();
    return { scopeId, ready, done, async close() {
            stopped = true;
            try {
                await pageClose(true);
            }
            catch { /* A destroyed/reloaded renderer has no remaining subscription. */ }
            await done;
        } };
}
//# sourceMappingURL=providerNativeSelection.js.map