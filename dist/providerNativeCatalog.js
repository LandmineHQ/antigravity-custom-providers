"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.readableFamilyId = readableFamilyId;
exports.enumerateNativeVariants = enumerateNativeVariants;
exports.buildProviderNativeCatalog = buildProviderNativeCatalog;
exports.resolveProviderNativeVariant = resolveProviderNativeVariant;
const modelCatalog_1 = require("./proxy/modelCatalog");
const EFFORT_LABELS = {
    off: 'Off',
    minimal: 'Minimal',
    low: 'Low',
    medium: 'Medium',
    high: 'High',
    xhigh: 'Extra',
    max: 'Max',
};
/** Configured keys are free-form; an unknown key is shown as written. */
const effortLabel = (effort) => EFFORT_LABELS[effort] ?? effort;
const NATIVE_SUFFIX_EFFORTS = new Set(['low', 'medium', 'high', 'xhigh', 'max']);
const COLLECTIONS = ['models', 'availableModels', 'available_models'];
const GROUP_COLLECTIONS = ['groupedModels', 'grouped_models'];
const object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const activeProvider = (provider) => provider.enabled !== false && typeof provider.baseURL === 'string' && provider.baseURL.trim().length > 0;
/**
 * Model IDs are user-visible: the swarm board and subagent rows print them verbatim, so they are
 * derived from the model name. Anything outside the native ID alphabet is folded to a dash, and an
 * empty or purely numeric result keeps the stable UUID form.
 */
function readableFamilyId(model) {
    const raw = (model.id || model.name || '').trim();
    const folded = raw
        .replace(/[^0-9A-Za-z._-]+/g, '-')
        .replace(/-+/g, '-')
        .replace(/^[-._]+|[-._]+$/g, '')
        .slice(0, 64);
    return folded && !/^\d+$/.test(folded) ? folded : `custom-${model.recordId.toLowerCase()}`;
}
/** Enumerate before allocating identities. No identity allocation, credential access, or config I/O occurs here. */
function enumerateNativeVariants(config) {
    const snapshot = structuredClone(config);
    const variants = [];
    for (const [providerId, provider] of Object.entries(snapshot.providers)) {
        if (!activeProvider(provider))
            continue;
        for (const model of provider.models) {
            if (model.enabled === false)
                continue;
            const uuid = model.recordId.toLowerCase();
            // Roles and saved settings keep the stable UUID family; the selectable ID is readable.
            const familyId = `custom-${uuid}`;
            const entries = model.reasoningEfforts ? Object.entries(model.reasoningEfforts) : [];
            const efforts = entries.length
                ? entries
                : [[undefined, undefined]];
            for (const [effort, wire] of efforts) {
                const suffix = effort === undefined ? '' : `-${effort}`;
                const wireEffort = typeof wire === 'string' && wire.length > 0 ? wire : undefined;
                variants.push({
                    identityName: `models/record-${uuid}${suffix}`,
                    familyId,
                    catalogId: `${familyId}${suffix}`,
                    providerId,
                    providerRecordId: provider.recordId.toLowerCase(),
                    modelRecordId: uuid,
                    provider,
                    model,
                    ...(effort === undefined ? {} : { effort }),
                    ...(wireEffort === undefined ? {} : { wireEffort }),
                    omitReasoningEffort: wireEffort === undefined,
                });
            }
        }
    }
    return variants;
}
function placeholder(identity) {
    const match = typeof identity.placeholderId === 'string'
        ? /^MODEL_PLACEHOLDER_M(0|[1-9]\d*)$/.exec(identity.placeholderId)
        : undefined;
    const byName = match ? Number(match[1]) : undefined;
    const byValue = identity.placeholderValue === undefined ? undefined : identity.placeholderValue - 1000;
    if (identity.placeholderId !== undefined && byName === undefined)
        return undefined;
    if (byName === undefined && byValue === undefined)
        return undefined;
    const index = byName ?? byValue;
    // The existing allocator's native enum range is M0..M650 = 1000..1650.
    if (!Number.isInteger(index) || index < 0 || index > 650 || (byValue !== undefined && byValue !== index))
        return undefined;
    return { id: `MODEL_PLACEHOLDER_M${index}`, value: 1000 + index };
}
function upstreamInventory(upstream) {
    const ids = new Set();
    const enums = new Set();
    const labels = new Set();
    for (const key of COLLECTIONS) {
        const collection = upstream[key];
        const entries = Array.isArray(collection)
            ? collection.map((entry) => [undefined, entry])
            : object(collection)
                ? Object.entries(collection)
                : [];
        for (const [id, entry] of entries) {
            if (id)
                ids.add(id.replace(/^models\//, ''));
            if (!object(entry))
                continue;
            for (const field of ['name', 'modelId', 'model_id']) {
                if (typeof entry[field] === 'string')
                    ids.add(entry[field].replace(/^models\//, ''));
            }
            if (typeof entry.displayName === 'string')
                labels.add(entry.displayName);
            if (typeof entry.model === 'string')
                enums.add(entry.model);
            if (typeof entry.model === 'number' && Number.isInteger(entry.model))
                enums.add(`MODEL_PLACEHOLDER_M${entry.model - 1000}`);
        }
    }
    for (const key of GROUP_COLLECTIONS) {
        const groups = upstream[key];
        if (!object(groups))
            continue;
        for (const [id, entry] of Object.entries(groups)) {
            ids.add(id);
            if (object(entry) && typeof entry.displayName === 'string')
                labels.add(entry.displayName);
        }
    }
    return { ids, enums, labels };
}
function mimeTypes(model) {
    const inputs = model.input ?? ['text'];
    return {
        ...(inputs.includes('text')
            ? {
                'text/plain': true,
                'text/markdown': true,
                'text/html': true,
                'text/css': true,
                'text/xml': true,
                'text/csv': true,
                'application/json': true,
                'application/x-javascript': true,
                'application/x-typescript': true,
                'application/x-python-code': true,
            }
            : {}),
        ...(inputs.includes('image')
            ? {
                'image/png': true,
                'image/jpeg': true,
                'image/webp': true,
                'image/gif': true,
            }
            : {}),
    };
}
/** Project only variants with unambiguous allocated native identities, preserving every upstream field. */
function buildProviderNativeCatalog(config, identities, upstream = {}) {
    const native = object(upstream) ? structuredClone(upstream) : {};
    const inventory = upstreamInventory(native);
    const diagnostics = [];
    const variants = [];
    const routing = new Map();
    const roles = { orchestrators: [], executors: [] };
    // The readable ID is user-visible (pickers, swarm board, subagent rows), so it must stay unique
    // against both the native inventory and every other configured model.
    // Native ownership is a skip (checked below), not a rename; this set only de-duplicates our own.
    const usedReadableIds = new Set();
    const readableByModel = new Map();
    const specs = enumerateNativeVariants(config).map((spec) => {
        const suffix = spec.catalogId.slice(spec.familyId.length);
        let readable = readableByModel.get(spec.modelRecordId);
        if (!readable) {
            const taken = (value) => usedReadableIds.has(value.toLowerCase());
            readable = readableFamilyId(spec.model);
            if (taken(readable))
                readable = `${readable}-${spec.providerId}`.replace(/[^0-9A-Za-z._-]+/g, '-');
            if (taken(readable))
                readable = `${readable}-${spec.modelRecordId.slice(0, 8)}`;
            if (taken(readable))
                readable = spec.catalogId;
            usedReadableIds.add(readable.toLowerCase());
            readableByModel.set(spec.modelRecordId, readable);
        }
        return { ...spec, catalogId: `${readable}${suffix}` };
    });
    const diagnose = (spec, code, message) => {
        diagnostics.push({
            code,
            message,
            providerRecordId: spec.providerRecordId,
            modelRecordId: spec.modelRecordId,
            catalogId: spec.catalogId,
            ...(spec.effort === undefined ? {} : { effort: spec.effort }),
        });
    };
    for (const provider of Object.values(config.providers)) {
        const providerRecordId = provider.recordId.toLowerCase();
        if (!provider.models.length)
            diagnostics.push({ code: 'provider-empty', providerRecordId, message: 'Provider has no models to publish.' });
        if (provider.enabled === false) {
            diagnostics.push({ code: 'provider-disabled', providerRecordId, message: 'Provider is disabled.' });
        }
        else if (!activeProvider(provider)) {
            diagnostics.push({ code: 'provider-unavailable', providerRecordId, message: 'Provider has no endpoint.' });
        }
        else {
            for (const model of provider.models)
                if (model.enabled === false)
                    diagnostics.push({
                        code: 'model-disabled',
                        providerRecordId,
                        modelRecordId: model.recordId.toLowerCase(),
                        message: 'Model is disabled.',
                    });
        }
    }
    const identityNames = new Map();
    const enumOwners = new Map();
    for (const identity of identities) {
        const existing = identityNames.get(identity.name) ?? [];
        existing.push(identity);
        identityNames.set(identity.name, existing);
        const allocated = placeholder(identity);
        if (allocated) {
            const owners = enumOwners.get(allocated.id) ?? new Set();
            owners.add(identity.name);
            enumOwners.set(allocated.id, owners);
        }
    }
    const specCounts = new Map();
    for (const spec of specs)
        specCounts.set(spec.catalogId, (specCounts.get(spec.catalogId) ?? 0) + 1);
    const candidates = [];
    for (const spec of specs) {
        if (inventory.ids.has(spec.familyId) || inventory.ids.has(spec.catalogId)) {
            diagnose(spec, 'native-id-collision', 'A native model or family already owns this catalog ID.');
            continue;
        }
        const matches = identityNames.get(spec.identityName) ?? [];
        if (matches.length > 1 || specCounts.get(spec.catalogId) !== 1) {
            diagnose(spec, 'identity-collision', 'Variant identity is duplicated; it was not published.');
            continue;
        }
        const allocated = matches.length === 1 ? placeholder(matches[0]) : undefined;
        if (!allocated) {
            diagnose(spec, 'identity-unavailable', 'Variant has no valid allocated native placeholder.');
            continue;
        }
        if (enumOwners.get(allocated.id)?.size !== 1 || inventory.enums.has(allocated.id)) {
            diagnose(spec, 'identity-collision', 'Native placeholder has another owner; it was not published.');
            continue;
        }
        candidates.push({ spec, allocated });
    }
    // Native clients resolve labels as well as IDs. Distinguish families without deriving IDs from labels.
    const families = new Map();
    for (const { spec } of candidates)
        families.set(spec.familyId, spec);
    const counts = new Map();
    const baseName = (spec) => spec.model.name || spec.model.id;
    for (const spec of families.values())
        counts.set(baseName(spec), (counts.get(baseName(spec)) ?? 0) + 1);
    const familyLabels = new Map();
    const usedLabels = new Set(inventory.labels);
    for (const spec of [...families.values()].sort((a, b) => a.familyId.localeCompare(b.familyId))) {
        const base = baseName(spec);
        let label = base;
        if (counts.get(base) > 1 || usedLabels.has(label))
            label = `${base} (${spec.provider.displayName || spec.providerId})`;
        if (usedLabels.has(label))
            label = `${label} [${spec.modelRecordId}]`;
        let index = 2;
        const stem = label;
        while (usedLabels.has(label))
            label = `${stem} #${index++}`;
        usedLabels.add(label);
        familyLabels.set(spec.familyId, label);
    }
    const usedVariantLabels = new Set(inventory.labels);
    const entries = [];
    for (const { spec, allocated } of candidates) {
        const familyLabel = familyLabels.get(spec.familyId);
        let displayName = spec.effort === undefined ? familyLabel : `${familyLabel} (${effortLabel(spec.effort)})`;
        if (usedVariantLabels.has(displayName))
            displayName = `${displayName} [${spec.catalogId}]`;
        while (usedVariantLabels.has(displayName))
            displayName += ' #';
        usedVariantLabels.add(displayName);
        const variant = {
            ...spec,
            placeholderId: allocated.id,
            placeholderValue: allocated.value,
            displayName,
        };
        variants.push(variant);
        // The UUID form predates readable IDs; keep resolving it so existing selections keep working.
        const legacy = `custom-${spec.modelRecordId}${spec.effort === undefined ? '' : `-${spec.effort}`}`;
        for (const alias of [
            spec.catalogId,
            `models/${spec.catalogId}`,
            legacy,
            `models/${legacy}`,
            spec.identityName,
            allocated.id,
            `models/${allocated.id}`,
            String(allocated.value),
        ])
            routing.set(alias, variant);
        const capabilities = {
            supportsImages: spec.model.input?.includes('image') ?? false,
            supportsThinking: spec.effort !== undefined,
            supportsVideo: false,
            supportedMimeTypes: mimeTypes(spec.model),
        };
        entries.push({
            slug: spec.catalogId,
            mapEntry: {
                displayName,
                ...capabilities,
                recommended: true,
                ...(spec.model.contextWindow === undefined ? {} : { maxTokens: spec.model.contextWindow }),
                ...(spec.model.maxTokens === undefined ? {} : { maxOutputTokens: spec.model.maxTokens }),
                tokenizerType: 'LLAMA_WITH_SPECIAL',
                model: allocated.id,
                apiProvider: 'API_PROVIDER_GOOGLE_GEMINI',
                modelProvider: 'MODEL_PROVIDER_GOOGLE',
            },
            listEntry: {
                name: `models/${spec.catalogId}`,
                version: '1.0',
                displayName,
                ...capabilities,
                ...(spec.model.contextWindow === undefined ? {} : { inputTokenLimit: spec.model.contextWindow }),
                ...(spec.model.maxTokens === undefined ? {} : { outputTokenLimit: spec.model.maxTokens }),
                supportedGenerationMethods: ['generateContent', 'countTokens'],
            },
        });
        // Native ZW matches eligibility after stripping the effort suffix. Publish the family once;
        // the individual catalog IDs and placeholder enums still identify each selectable variant.
        // The native filter compares the effort-stripped catalog ID with a role entry. Family and
        // readable base cover every suffix the native pattern strips; an effort it does not strip
        // (off/minimal) needs its exact variant ID, which keeps the arrays short for common efforts.
        const readableBase = readableByModel.get(spec.modelRecordId);
        const unlisted = spec.effort !== undefined && !NATIVE_SUFFIX_EFFORTS.has(spec.effort) ? [spec.catalogId] : [];
        const roleIds = [...new Set([spec.familyId, readableBase, ...unlisted]
                .filter((id) => typeof id === 'string' && id.length > 0))];
        if (spec.model.nativeRoles?.includes('orchestrator'))
            for (const id of roleIds)
                if (!roles.orchestrators.includes(id))
                    roles.orchestrators.push(id);
        if (spec.model.nativeRoles?.includes('executor'))
            for (const id of roleIds)
                if (!roles.executors.includes(id))
                    roles.executors.push(id);
    }
    const catalog = (0, modelCatalog_1.mergeCloudCodeCatalog)(native, entries);
    const groups = {};
    for (const [familyId, spec] of families) {
        const members = variants.filter((entry) => entry.familyId === familyId);
        const levels = members.filter((entry) => entry.effort !== undefined);
        const requested = spec.model.defaultReasoningEffort;
        if (requested !== undefined && !levels.some((entry) => entry.effort === requested))
            diagnose(spec, 'default-effort-unavailable', 'Default effort is not published; the first available effort is used.');
        if (!levels.length)
            continue;
        const selected = levels.find((entry) => entry.effort === requested) ?? levels[0];
        groups[familyId] = {
            displayName: familyLabels.get(familyId),
            supportedThinkingLevels: levels.map((entry) => ({
                thinkingSuffix: entry.effort,
                thinkingDisplayName: effortLabel(entry.effort),
            })),
            defaultThinkingSuffix: selected.effort,
        };
    }
    if (Object.keys(groups).length) {
        catalog.groupedModels = { ...(object(native.groupedModels) ? native.groupedModels : {}), ...groups };
        if (object(native.grouped_models))
            catalog.grouped_models = { ...native.grouped_models, ...groups };
    }
    return { catalog, variants, routing, roles, diagnostics };
}
/** No prefixes, fuzzy labels, model defaults, or provider names participate in native routing. */
function resolveProviderNativeVariant(result, selector) {
    if (typeof selector === 'string')
        return result.routing.get(selector);
    if (typeof selector === 'number' && Number.isSafeInteger(selector))
        return result.routing.get(String(selector));
    return undefined;
}
//# sourceMappingURL=providerNativeCatalog.js.map