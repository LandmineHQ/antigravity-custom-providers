"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.legacyModelSlug = legacyModelSlug;
exports.localModelSlug = localModelSlug;
exports.catalogModelSlug = catalogModelSlug;
exports.matchesModelSlug = matchesModelSlug;
exports.fallbackModelDisplayName = fallbackModelDisplayName;
exports.catalogDisplayNames = catalogDisplayNames;
exports.nativeRoleCatalogId = nativeRoleCatalogId;
exports.mergeOrchestratorModelRoles = mergeOrchestratorModelRoles;
exports.mergeRemoteAgentModelOptions = mergeRemoteAgentModelOptions;
exports.mergeCloudCodeCatalog = mergeCloudCodeCatalog;
const node_crypto_1 = require("node:crypto");
const slugPart = (value) => value
    .replace(/^models\//, '')
    .replace(/[^a-zA-Z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .toLowerCase();
function legacyModelSlug(model) {
    return 'custom-' + slugPart(model.externalModelName || model.name);
}
/** An always-available routing alias tied to the saved model, including its effort settings. */
function localModelSlug(model) {
    return `custom-${slugPart(model.name)}-${(0, node_crypto_1.createHash)('sha256').update(model.name).digest('hex').slice(0, 12)}`;
}
function catalogModelSlug(model, models) {
    const legacy = legacyModelSlug(model);
    return models.filter((item) => legacyModelSlug(item) === legacy).length === 1 &&
        !models.some((item) => item.name !== model.name && localModelSlug(item) === legacy)
        ? legacy
        : localModelSlug(model);
}
function matchesModelSlug(model, value, models) {
    const id = value.replace(/^models\//, '');
    return id === localModelSlug(model) || id === catalogModelSlug(model, models);
}
function fallbackModelDisplayName(model) {
    const display = typeof model.displayName === 'string' ? model.displayName.trim() : '';
    if (display)
        return display;
    const external = typeof model.externalModelName === 'string' ? model.externalModelName.trim() : '';
    if (external)
        return external;
    return (String(model.name || '')
        .replace(/^models\//, '')
        .trim() || String(model.name || ''));
}
/** The native IDE resolves sorted options by label, so display labels must also be unique. */
function catalogDisplayNames(models, upstream = {}) {
    const used = new Set();
    if (upstream && typeof upstream === 'object') {
        for (const key of ['models', 'availableModels', 'available_models']) {
            const collection = upstream[key];
            if (!collection || typeof collection !== 'object')
                continue;
            for (const entry of Object.values(collection)) {
                if (typeof entry?.displayName === 'string')
                    used.add(entry.displayName);
            }
        }
    }
    const counts = new Map();
    for (const model of models) {
        const label = fallbackModelDisplayName(model);
        counts.set(label, (counts.get(label) || 0) + 1);
    }
    const labels = new Map();
    for (const model of [...models].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
        const base = fallbackModelDisplayName(model);
        let label = base;
        if (counts.get(base) > 1 || used.has(label))
            label = `${base} (${model.name.replace(/^models\//, '')})`;
        let suffix = 2;
        while (used.has(label))
            label = `${base} (${model.name.replace(/^models\//, '')} #${suffix++})`;
        used.add(label);
        labels.set(model.name, label);
    }
    return labels;
}
/** Desktop 2.42 role menus strip this suffix from the complete published modelId. */
function nativeRoleCatalogId(catalogId) {
    return catalogId.replace(/-(none|low|medium|high|xhigh|max)(?:-effort)?$/, '');
}
/**
 * Experiment flag that moves the language server's Mendel source from Cloud Code
 * (`/v1internal:listExperiments`, which this proxy can modify) to the AICode gateway
 * (which it cannot reach). Only the value of this one flag is normalized.
 */
const AICODE_MENDEL_FLAG = 'use-aicode-mendel';
/**
 * Force `use-aicode-mendel` to false when it is present in boolean or boolean-string form.
 * Returns the rewired flag list and whether the routing was actually pinned.
 */
function pinCloudCodeMendelSource(flags) {
    const index = flags.findIndex((entry) => Boolean(entry) && typeof entry === 'object' && !Array.isArray(entry) &&
        entry.name === AICODE_MENDEL_FLAG);
    if (index < 0)
        return { flags, pinned: false };
    const flag = flags[index];
    if (typeof flag.boolValue === 'boolean') {
        if (!flag.boolValue)
            return { flags, pinned: true };
        return { flags: flags.map((entry, at) => (at === index ? { ...flag, boolValue: false } : entry)), pinned: true };
    }
    if (typeof flag.bool_value === 'boolean') {
        if (!flag.bool_value)
            return { flags, pinned: true };
        return { flags: flags.map((entry, at) => (at === index ? { ...flag, bool_value: false } : entry)), pinned: true };
    }
    const stringKey = typeof flag.stringValue === 'string'
        ? 'stringValue'
        : typeof flag.string_value === 'string' ? 'string_value' : null;
    if (!stringKey)
        return { flags, pinned: false };
    const value = String(flag[stringKey]).trim().toLowerCase();
    if (value === 'false')
        return { flags, pinned: true };
    if (value !== 'true')
        return { flags, pinned: false };
    return { flags: flags.map((entry, at) => (at === index ? { ...flag, [stringKey]: 'false' } : entry)), pinned: true };
}
/**
 * Append opted-in custom catalog IDs to the `orchestrator-model-roles` flag in a
 * Cloud Code `ListExperimentsResponse` without touching any other flag or order.
 *
 * The AICode Mendel switch is pinned to Cloud Code only when custom roles are actually
 * added, so the remote frontend keeps receiving the merged roles through GetMendelFlags.
 */
function mergeOrchestratorModelRoles(upstream, roles) {
    if (!roles.orchestrators.length && !roles.executors.length)
        return { changed: false, payload: upstream };
    if (!upstream || typeof upstream !== 'object' || Array.isArray(upstream)) {
        return { changed: false, payload: upstream };
    }
    const root = upstream;
    if (!Array.isArray(root.flags))
        return { changed: false, payload: upstream };
    const flagIndex = root.flags.findIndex((entry) => Boolean(entry) &&
        typeof entry === 'object' &&
        !Array.isArray(entry) &&
        entry.name === 'orchestrator-model-roles');
    if (flagIndex < 0)
        return { changed: false, payload: upstream };
    const flag = root.flags[flagIndex];
    const valueKey = typeof flag.stringValue === 'string'
        ? 'stringValue'
        : typeof flag.string_value === 'string'
            ? 'string_value'
            : null;
    if (!valueKey)
        return { changed: false, payload: upstream };
    let decoded;
    try {
        decoded = JSON.parse(flag[valueKey]);
    }
    catch {
        return { changed: false, payload: upstream };
    }
    if (!decoded || typeof decoded !== 'object' || Array.isArray(decoded)) {
        return { changed: false, payload: upstream };
    }
    const roleMap = decoded;
    if (!Array.isArray(roleMap.orchestrators) || !roleMap.orchestrators.every((id) => typeof id === 'string') ||
        !Array.isArray(roleMap.executors) || !roleMap.executors.every((id) => typeof id === 'string')) {
        return { changed: false, payload: upstream };
    }
    const appendUnique = (existing, additions) => {
        const seen = new Set(existing);
        const next = [...existing];
        let added = false;
        for (const id of additions) {
            if (!id || seen.has(id))
                continue;
            seen.add(id);
            next.push(id);
            added = true;
        }
        return { next, added };
    };
    const orchestrators = appendUnique(roleMap.orchestrators, roles.orchestrators);
    const executors = appendUnique(roleMap.executors, roles.executors);
    if (!orchestrators.added && !executors.added)
        return { changed: false, payload: upstream };
    const updatedFlag = {
        ...flag,
        [valueKey]: JSON.stringify({
            ...roleMap,
            orchestrators: orchestrators.next,
            executors: executors.next,
        }),
    };
    const roleFlags = root.flags.map((entry, index) => (index === flagIndex ? updatedFlag : entry));
    const routing = pinCloudCodeMendelSource(roleFlags);
    return {
        changed: true,
        routingPinned: routing.pinned,
        payload: { ...root, flags: routing.flags },
    };
}
function addRemoteModelEnumKeys(keys, value) {
    if (typeof value === 'string') {
        const trimmed = value.trim();
        if (!trimmed)
            return;
        keys.add(trimmed);
        const named = /^MODEL_PLACEHOLDER_M(0|[1-9]\d*)$/.exec(trimmed);
        if (named) {
            keys.add(String(1000 + Number(named[1])));
        }
        else if (/^\d+$/.test(trimmed)) {
            const numeric = Number(trimmed);
            if (Number.isSafeInteger(numeric) && numeric >= 1000) {
                keys.add(`MODEL_PLACEHOLDER_M${numeric - 1000}`);
            }
        }
        return;
    }
    if (typeof value === 'number' && Number.isSafeInteger(value)) {
        keys.add(String(value));
        if (value >= 1000)
            keys.add(`MODEL_PLACEHOLDER_M${value - 1000}`);
    }
}
function canonicalRemoteModelEnum(seed) {
    const id = typeof seed.placeholderId === 'string' ? seed.placeholderId.trim() : '';
    if (id && id !== 'MODEL_UNSPECIFIED')
        return id;
    if (typeof seed.placeholderValue === 'number' && Number.isSafeInteger(seed.placeholderValue) && seed.placeholderValue > 0) {
        return seed.placeholderValue >= 1000
            ? `MODEL_PLACEHOLDER_M${seed.placeholderValue - 1000}`
            : seed.placeholderValue;
    }
    return undefined;
}
/**
 * Append custom model placeholder options to an AICode `remote:listAvailableModels`
 * response without modifying existing remote entries, order, or companion fields.
 *
 * Standalone 2.42 builds `remoteCascadeModelConfigOverride` by whitelisting local
 * `clientModelConfigs` against the enum values returned in top-level `models`.
 */
function mergeRemoteAgentModelOptions(upstream, entries) {
    if (!entries.length)
        return { changed: false, added: 0, payload: upstream };
    if (!upstream || typeof upstream !== 'object' || Array.isArray(upstream)) {
        return { changed: false, added: 0, payload: upstream };
    }
    const root = upstream;
    if (root.models !== undefined && !Array.isArray(root.models)) {
        return { changed: false, added: 0, payload: upstream };
    }
    // An unexpected error object must never be mistaken for an empty protojson response.
    if (root.models === undefined && 'error' in root) {
        return { changed: false, added: 0, payload: upstream };
    }
    const existing = Array.isArray(root.models) ? root.models : [];
    const seenEnums = new Set();
    const seenModelIds = new Set();
    for (const item of existing) {
        if (!item || typeof item !== 'object' || Array.isArray(item))
            continue;
        const entry = item;
        addRemoteModelEnumKeys(seenEnums, entry.model);
        for (const field of ['modelId', 'model_id']) {
            if (typeof entry[field] === 'string' && entry[field])
                seenModelIds.add(entry[field]);
        }
    }
    const additions = [];
    for (const seed of entries) {
        const wireModel = canonicalRemoteModelEnum(seed);
        if (wireModel === undefined)
            continue;
        const candidateKeys = new Set();
        addRemoteModelEnumKeys(candidateKeys, wireModel);
        addRemoteModelEnumKeys(candidateKeys, seed.placeholderValue);
        let duplicate = false;
        for (const key of candidateKeys) {
            if (seenEnums.has(key)) {
                duplicate = true;
                break;
            }
        }
        const modelId = typeof seed.modelId === 'string' ? seed.modelId.trim() : '';
        if (duplicate || (modelId && seenModelIds.has(modelId)))
            continue;
        for (const key of candidateKeys)
            seenEnums.add(key);
        if (modelId)
            seenModelIds.add(modelId);
        const displayName = typeof seed.displayName === 'string' ? seed.displayName.trim() : '';
        const description = typeof seed.description === 'string' ? seed.description.trim() : '';
        additions.push({
            model: wireModel,
            ...(displayName ? { displayName } : {}),
            ...(description ? { description } : {}),
            isDefault: false,
            ...(modelId ? { modelId } : {}),
        });
    }
    if (!additions.length)
        return { changed: false, added: 0, payload: upstream };
    return {
        changed: true,
        added: additions.length,
        payload: { ...root, models: [...existing, ...additions] },
    };
}
/** Preserve native metadata while advertising only configured custom models in every response shape. */
function mergeCloudCodeCatalog(upstream, entries) {
    const result = upstream && typeof upstream === 'object' && !Array.isArray(upstream)
        ? { ...upstream }
        : {};
    let merged = false;
    for (const key of ['models', 'availableModels', 'available_models']) {
        const value = result[key];
        if (Array.isArray(value)) {
            const customNames = new Set(entries.map((entry) => entry.listEntry.name));
            result[key] = [
                ...entries.map((entry) => ({ ...entry.listEntry })),
                ...value.filter((item) => !customNames.has(item?.name)),
            ];
            merged = true;
        }
        else if (value && typeof value === 'object') {
            result[key] = {
                ...value,
                ...Object.fromEntries(entries.map((entry) => [entry.slug, { ...entry.mapEntry }])),
            };
            merged = true;
        }
    }
    if (!merged)
        result.models = Object.fromEntries(entries.map((entry) => [entry.slug, { ...entry.mapEntry }]));
    if (!entries.length)
        return result;
    const ids = [...new Set(entries.map((entry) => entry.slug))];
    const sorts = Array.isArray(result.agentModelSorts) ? result.agentModelSorts : [];
    let attached = false;
    result.agentModelSorts = sorts.map((sort) => {
        if (!sort || typeof sort !== 'object' || !Array.isArray(sort.groups))
            return sort;
        return {
            ...sort,
            groups: sort.groups.map((group) => {
                if (!group || typeof group !== 'object')
                    return group;
                const original = group;
                if (!Array.isArray(original.modelIds))
                    return group;
                attached = true;
                return { ...original, modelIds: [...new Set([...original.modelIds, ...ids])] };
            }),
        };
    });
    if (!attached)
        result.agentModelSorts.push({ displayName: 'Custom models', groups: [{ modelIds: ids }] });
    return result;
}
//# sourceMappingURL=modelCatalog.js.map