"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.planLegacyNativeIdentityMigration = planLegacyNativeIdentityMigration;
/** Pure identity transfer plan. Only the confirmed migration transaction may publish these files. */
const providerConfig_1 = require("./providerConfig");
const modelCatalog_1 = require("./proxy/modelCatalog");
const modelIdentity_1 = require("./modelIdentity");
const own = (object, key) => Object.prototype.hasOwnProperty.call(object, key);
function invalid() { throw new Error('Native model identity metadata is invalid. Repair it before migration.'); }
function readState(raw) {
    if (raw.length > 4 * 1024 * 1024)
        invalid();
    let state;
    try {
        state = JSON.parse(raw);
    }
    catch {
        invalid();
    }
    if (!state || state.version !== 1 || !state.assignments || typeof state.assignments !== 'object' ||
        Array.isArray(state.assignments) || !Array.isArray(state.reserved))
        invalid();
    const valid = (value) => Number.isInteger(value) && Number(value) >= 0 && Number(value) < modelIdentity_1.NATIVE_MODEL_CAPACITY;
    const entries = Object.entries(state.assignments);
    if (entries.some(([name, value]) => !name || ['__proto__', 'constructor', 'prototype'].includes(name) || !valid(value)) ||
        state.reserved.some((value) => !valid(value)) || new Set(entries.map(([, value]) => value)).size !== entries.length)
        invalid();
    return { version: 1, assignments: Object.fromEntries(entries), reserved: [...new Set(state.reserved)] };
}
function selectedEffort(model) {
    if (!model.reasoningEfforts)
        return undefined;
    const levels = Object.keys(model.reasoningEfforts);
    if (!levels.length)
        return undefined;
    const selected = model.defaultReasoningEffort || (levels.length === 1 ? levels[0] : undefined);
    if (!selected || !own(model.reasoningEfforts, selected))
        throw new Error('Migration cannot preserve the selected reasoning level. Review the preview.');
    return selected;
}
function planLegacyNativeIdentityMigration(rawIdentityState, preview, config) {
    const validated = (0, providerConfig_1.normalizeProviderConfig)(config).config;
    const original = (0, providerConfig_1.normalizeProviderConfig)(preview.config).config;
    const state = rawIdentityState === undefined ? undefined : readState(rawIdentityState);
    const warnings = [];
    const aliases = new Map();
    const records = new Map(Object.values(validated.providers).flatMap((provider) => provider.models.map((model) => [model.recordId.toLowerCase(), { provider, model }])));
    const originals = new Map(Object.values(original.providers).flatMap((provider) => provider.models.map((model) => [model.recordId.toLowerCase(), { provider, model }])));
    const names = new Set();
    const legacyModels = preview.legacyIdentities.map((identity) => {
        const record = originals.get(identity.modelRecordId.toLowerCase());
        if (!record)
            throw new Error('Migration preview identity is missing its source model.');
        return { name: identity.legacyName, externalModelName: record.model.id, displayName: record.model.name };
    });
    function addAlias(alias, target) {
        if (!alias || ['__proto__', 'constructor', 'prototype'].includes(alias))
            throw new Error('Migration contains an unsafe legacy model alias.');
        const existing = aliases.get(alias);
        if (existing && JSON.stringify(existing) !== JSON.stringify(target))
            throw new Error('Legacy model aliases conflict. Resolve the ambiguous selections before migration.');
        aliases.set(alias, target);
    }
    let changed = false;
    for (const [index, identity] of preview.legacyIdentities.entries()) {
        if (names.has(identity.legacyName))
            throw new Error('Migration contains duplicate legacy model identities.');
        names.add(identity.legacyName);
        const record = records.get(identity.modelRecordId.toLowerCase());
        const old = originals.get(identity.modelRecordId.toLowerCase());
        if (!old || old.provider.recordId.toLowerCase() !== identity.providerRecordId.toLowerCase())
            throw new Error('Migration preview identity does not match its source provider.');
        // Removing a model deliberately retires the old allocation; it never releases that slot.
        if (!record)
            continue;
        const effort = selectedEffort(record.model);
        if (effort !== selectedEffort(old.model) ||
            JSON.stringify(record.model.reasoningEfforts) !== JSON.stringify(old.model.reasoningEfforts))
            throw new Error('Migration cannot change reasoning capabilities while preserving old model identities.');
        const target = { kind: 'model', providerRecordId: record.provider.recordId,
            modelRecordId: record.model.recordId, ...(effort === undefined ? {} : { effort }) };
        const identityName = `models/record-${record.model.recordId.toLowerCase()}${effort === undefined ? '' : `-${effort}`}`;
        const oldIndex = state && own(state.assignments, identity.legacyName) ? state.assignments[identity.legacyName] : undefined;
        const newIndex = state && own(state.assignments, identityName) ? state.assignments[identityName] : undefined;
        const assignedIndex = oldIndex ?? newIndex;
        if (assignedIndex !== undefined) {
            if (state.reserved.includes(assignedIndex))
                throw new Error('A legacy native model identity is reserved by a native model. Resolve the conflict before migration.');
            if (oldIndex !== undefined && newIndex !== undefined && oldIndex !== newIndex)
                throw new Error('Native identity transfer would overwrite another allocation. Migration was blocked.');
            if (identity.legacyName !== identityName && oldIndex !== undefined) {
                delete state.assignments[identity.legacyName];
                state.assignments[identityName] = oldIndex;
                changed = true;
            }
        }
        else
            warnings.push({ code: 'native-identity-unassigned', requiresAttention: true,
                message: 'No saved native identity exists for this model. Historical picker selections need to be selected again; migration will not guess an old placeholder.',
                legacyName: identity.legacyName, providerRecordId: record.provider.recordId, modelRecordId: record.model.recordId });
        const legacy = legacyModels[index];
        for (const alias of [identity.legacyName, identity.legacyName.replace(/^models\//, ''),
            (0, modelCatalog_1.catalogModelSlug)(legacy, legacyModels), (0, modelCatalog_1.localModelSlug)(legacy)]) {
            addAlias(alias, target);
            if (!alias.startsWith('models/'))
                addAlias(`models/${alias}`, target);
        }
    }
    return {
        ...(state && changed ? { identityJson: JSON.stringify(state, null, 2) + '\n' } : {}),
        aliasesJson: JSON.stringify({ schemaVersion: 1, aliases: Object.fromEntries(aliases) }, null, 2) + '\n',
        warnings,
    };
}
//# sourceMappingURL=providerIdentityMigration.js.map