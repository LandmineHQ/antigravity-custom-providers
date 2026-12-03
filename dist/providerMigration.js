"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.buildLegacyMigrationPreview = buildLegacyMigrationPreview;
exports.redactMigrationPreview = redactMigrationPreview;
/** Pure, host-only migration planning. The caller owns decryption, confirmation, backups, and persistence. */
const node_crypto_1 = require("node:crypto");
const providers_1 = require("./providers");
const modelUtils_1 = require("./proxy/modelUtils");
const providerConfig_1 = require("./providerConfig");
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SECRET_FIELD = /^(?:api[-_]?key|access[-_]?token|refresh[-_]?token|client[-_]?secret|password|authorization|proxy-authorization|x-api-key|x-goog-api-key|cookie|set-cookie)$/i;
const CONSUMED_FIELDS = new Set([
    'name',
    'path',
    'recordId',
    'id',
    'provider',
    'apiFormat',
    'apiUrl',
    'apiKey',
    'apiKeyEnv',
    'externalModelName',
    'displayName',
    'maxOutputTokens',
    'contextWindow',
    'maxTokens',
    'input',
    'reasoningEffort',
    'supportsVision',
    'supportsImages',
    'customHeaders',
    'extraHeaders',
    'headers',
    'encrypted',
    'encryptedHeaders',
    'encryptedGoogleAccounts',
    'googleAccounts',
    'googlePool',
    'originalName',
    'copyFrom',
    'nativeCatalogId',
    'nativeModelId',
    'nativePickerAvailable',
    'nativePickerError',
    'nativeContextWindow',
    'nativeMaxOutputTokens',
    'nativeModelExperiments',
]);
const API_NAMES = {
    openai: 'openai-completions',
    anthropic: 'anthropic-messages',
    google: 'google-generative-ai',
    'openai-completions': 'openai-completions',
    'openai-responses': 'openai-responses',
    'anthropic-messages': 'anthropic-messages',
    'google-generative-ai': 'google-generative-ai',
};
function assertText(value, label) {
    if (typeof value !== 'string' || !value.trim() || /[\u0000-\u001f\u007f]/.test(value)) {
        throw new Error(`Migration input requires ${label}.`);
    }
}
function object(value, label) {
    if (!value ||
        typeof value !== 'object' ||
        Array.isArray(value) ||
        ![Object.prototype, null].includes(Object.getPrototypeOf(value))) {
        throw new Error(`Migration input requires a plain ${label} object.`);
    }
    return value;
}
function checkedSecret(value, label) {
    if (value === undefined || value === '' || value === 'none')
        return undefined;
    if (typeof value !== 'string' || /^(?:enc:|local-gcm:|fallback:|DECRYPTION_FAILED|\*{3,})/.test(value)) {
        throw new Error(`Migration requires locally decrypted, unmasked ${label}; no credential was copied.`);
    }
    return value;
}
function modelHeaders(model) {
    const source = model.customHeaders ?? model.extraHeaders ?? model.headers;
    if (source === undefined)
        return {};
    const result = {};
    for (const [name, input] of Object.entries(object(source, 'headers'))) {
        if (!/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(name) || ['__proto__', 'constructor', 'prototype'].includes(name)) {
            throw new Error('Migration input contains an invalid header name.');
        }
        if (typeof input !== 'string' || /[\r\n]/.test(input))
            throw new Error('Migration input contains an invalid header value.');
        // Empty and literal "none" are real header values, unlike the legacy apiKey sentinel.
        checkedSecret(input, 'header values');
        result[name] = input;
    }
    return result;
}
/** Use old effective protocol resolution, including its intentional historical defaults. */
function effectiveApi(model) {
    const format = (0, providers_1.resolveApiFormat)(model.provider, model.apiFormat);
    const api = API_NAMES[format];
    if (!api || !providerConfig_1.PROVIDER_APIS.includes(api))
        throw new Error('Migration input contains an unsupported API protocol.');
    return api;
}
function endpoint(model, api, credentialOmitted) {
    assertText(model.apiUrl, 'an API endpoint');
    let url;
    try {
        url = new URL(model.apiUrl);
    }
    catch {
        throw new Error('Migration input contains an invalid API endpoint.');
    }
    if (!['http:', 'https:'].includes(url.protocol))
        throw new Error('Migration input requires an HTTP(S) API endpoint.');
    const privateIdentity = [
        url.username,
        url.password,
        [...url.searchParams.entries()].filter(([key]) => SECRET_FIELD.test(key) || /^(?:key|token|secret|signature)$/i.test(key)),
    ];
    let removed = false;
    if (url.username || url.password) {
        url.username = '';
        url.password = '';
        removed = true;
    }
    for (const key of [...url.searchParams.keys()]) {
        if (SECRET_FIELD.test(key) || /^(?:key|token|secret|signature)$/i.test(key)) {
            url.searchParams.delete(key);
            removed = true;
        }
    }
    // Fragments never reach the wire and may contain pasted credentials.
    url.hash = '';
    if (removed)
        credentialOmitted(JSON.stringify(privateIdentity));
    if (model.rawUrl === true || model.provider === 'google-cloudcode')
        return url.toString();
    let pathname = url.pathname.replace(/\/+$/, '');
    if (api === 'google-generative-ai') {
        pathname = pathname.replace(/:(?:streamGenerateContent|generateContent)$/, '');
        const modelsIndex = pathname.lastIndexOf('/models/');
        if (modelsIndex >= 0)
            pathname = pathname.slice(0, modelsIndex);
        else if (pathname.endsWith('/models'))
            pathname = pathname.slice(0, -7);
        if (!pathname)
            pathname = '/v1beta';
        if (url.searchParams.get('alt') === 'sse')
            url.searchParams.delete('alt');
    }
    else {
        // Do not guess Responses from an endpoint spelling: old Chat routes append after /responses.
        pathname =
            api === 'openai-responses'
                ? pathname.replace(/\/responses$/, '')
                : pathname.replace(/\/(?:chat\/completions|completions|messages)$/, '');
        if (!pathname)
            pathname = '/v1';
    }
    url.pathname = pathname;
    return url.toString();
}
function warningSink(warnings, identity) {
    return (code, message, requiresAttention = true) => {
        if (!warnings.some((entry) => entry.modelRecordId === identity.modelRecordId && entry.code === code)) {
            warnings.push({ code, message, requiresAttention, ...identity });
        }
    };
}
/** Preserve only JSON-compatible, non-secret extension data. Removed values remain in the caller's legacy backup. */
function publicExtensions(model, warn) {
    const ancestors = new Set();
    const visit = (value, depth = 0) => {
        if (value === null || typeof value === 'string' || typeof value === 'boolean')
            return value;
        if (typeof value === 'number' && Number.isFinite(value))
            return value;
        if (!value || typeof value !== 'object' || ancestors.has(value) || depth > 64) {
            throw new Error('Migration input contains unsupported or recursive extension data.');
        }
        ancestors.add(value);
        try {
            if (Array.isArray(value))
                return Array.from(value, (item) => visit(item, depth + 1));
            const input = object(value, 'extension');
            return Object.fromEntries(Object.entries(input).flatMap(([key, item]) => {
                if (['__proto__', 'prototype', 'constructor'].includes(key))
                    throw new Error('Migration input contains an unsafe extension key.');
                if (/fallback/i.test(key)) {
                    warn('fallback-removed', 'Cross-model fallback has been removed. The caller must back up the original JSON before confirming migration.', false);
                    return [];
                }
                if (SECRET_FIELD.test(key) ||
                    /^encrypted(?:$|[A-Z_])/.test(key) ||
                    /^(?:googleAccounts|googlePool)$/.test(key)) {
                    warn('secret-field-omitted', 'Unsupported credential material was omitted from YAML and the renderer preview; retain the original backup until repaired.');
                    return [];
                }
                return item === undefined ? [] : [[key, visit(item, depth + 1)]];
            }));
        }
        finally {
            ancestors.delete(value);
        }
    };
    // Examine fallback keys before dropping consumed storage fields, so removals are always visible.
    const entries = Object.entries(model).filter(([key]) => !CONSUMED_FIELDS.has(key));
    return visit(Object.fromEntries(entries));
}
/** This function never reads a file or decrypts anything. Preview identities are allocated once per call. */
function buildLegacyMigrationPreview(models, redirects, options = {}) {
    if (!Array.isArray(models))
        throw new Error('Migration input requires a models array.');
    if (redirects !== undefined &&
        (!redirects || typeof redirects !== 'object' || redirects.version !== 1 || !Array.isArray(redirects.redirects))) {
        throw new Error('Migration input requires legacy redirect version 1.');
    }
    const allocated = new Set();
    const nextId = () => {
        const id = (options.createRecordId || node_crypto_1.randomUUID)();
        if (typeof id !== 'string' || !UUID.test(id) || allocated.has(id.toLowerCase())) {
            throw new Error('Migration record IDs must be unique UUIDs; no identity was reassigned.');
        }
        allocated.add(id.toLowerCase());
        return id;
    };
    const config = { schemaVersion: 1, providers: {}, routing: { defaultTarget: 'origin', rules: [] } };
    const legacyIdentities = [];
    const secrets = [];
    const warnings = [];
    const groups = new Map();
    const byLegacyName = new Map();
    for (const source of models) {
        const legacy = object(source, 'model');
        assertText(legacy.name, 'a legacy model name');
        assertText(legacy.provider, 'a legacy provider ID');
        if (byLegacyName.has(legacy.name))
            throw new Error('Migration input contains duplicate legacy model names.');
        const modelRecordId = nextId();
        const pendingIdentity = { legacyName: legacy.name, providerRecordId: '', modelRecordId };
        const pendingWarnings = [];
        const warn = warningSink(pendingWarnings, pendingIdentity);
        const api = effectiveApi(legacy);
        let endpointCredentials;
        const baseURL = endpoint(legacy, api, (identity) => {
            endpointCredentials = identity;
            warn('endpoint-credentials-omitted', 'Embedded endpoint credentials were omitted. Configure authentication explicitly before migration.');
        });
        const apiKey = checkedSecret(legacy.apiKey, 'API keys');
        const headers = modelHeaders(legacy);
        const apiKeyEnv = legacy.apiKeyEnv;
        const groupKey = JSON.stringify([
            api,
            baseURL,
            endpointCredentials ?? null,
            apiKey || '',
            apiKeyEnv ?? null,
            Object.entries(headers).sort(([a], [b]) => a.localeCompare(b)),
        ]);
        let group = groups.get(groupKey);
        if (!group) {
            let providerId = legacy.provider
                .toLowerCase()
                .replace(/[^a-z0-9._-]+/g, '-')
                .replace(/^[^a-z0-9]+/, '') || 'custom';
            if (['constructor', 'prototype', '__proto__'].includes(providerId))
                providerId = 'custom';
            const stem = providerId;
            for (let index = 2; Object.prototype.hasOwnProperty.call(config.providers, providerId); index++)
                providerId = `${stem}-${index}`;
            const provider = {
                recordId: nextId(),
                displayName: (0, providers_1.getProvider)(legacy.provider)?.label || legacy.provider,
                api,
                baseURL,
                models: [],
            };
            if (apiKeyEnv !== undefined)
                provider.apiKeyEnv = apiKeyEnv;
            config.providers[providerId] = provider;
            group = { provider, providerId };
            groups.set(groupKey, group);
            secrets.push({
                providerRecordId: provider.recordId,
                ...(apiKey ? { apiKey } : {}),
                ...(Object.keys(headers).length ? { headers: { ...headers } } : {}),
            });
        }
        pendingIdentity.providerRecordId = group.provider.recordId;
        const extensions = publicExtensions(legacy, warn);
        const capabilities = (0, modelUtils_1.detectModelCapabilities)({
            ...legacy,
            supportsVision: legacy.supportsVision ??
                (typeof legacy.supportsImages === 'boolean' ? legacy.supportsImages : undefined),
        });
        const model = {
            ...extensions,
            recordId: modelRecordId,
            id: legacy.externalModelName || legacy.name.replace(/^models\//, ''),
            name: legacy.displayName?.trim() || legacy.externalModelName || legacy.name.replace(/^models\//, ''),
            contextWindow: capabilities.maxTokens,
            maxTokens: capabilities.maxOutputTokens,
            input: legacy.input !== undefined
                ? legacy.input
                : ['text', ...(capabilities.supportsImages ? ['image'] : [])],
        };
        if (legacy.contextWindow === undefined || legacy.maxOutputTokens === undefined) {
            warn('implicit-capabilities', 'Previously implicit context/output limits are copied from the old runtime defaults; verify them against the provider limits.');
        }
        if (legacy.reasoningEffort !== undefined) {
            const selected = legacy.reasoningEffort === 'none' ? 'off' : legacy.reasoningEffort;
            if (!providerConfig_1.REASONING_EFFORTS.includes(selected))
                throw new Error('Migration input contains an unsupported fixed reasoning effort.');
            model.reasoningEfforts = { [selected]: legacy.reasoningEffort };
            model.defaultReasoningEffort = selected;
            if (!['openai-completions', 'openai-responses'].includes(api)) {
                warn('inactive-reasoning-effort', 'The old protocol did not apply its fixed reasoningEffort field to normal requests; review the preserved single effort before migration.');
            }
        }
        else if (legacy.supportsThinking === false && model.reasoningEfforts === undefined) {
            model.reasoningEfforts = false;
        }
        else if (legacy.supportsThinking === true && model.reasoningEfforts === undefined) {
            warn('reasoning-capabilities-unknown', 'The old record declared thinking support without selectable efforts. No effort levels or default were invented.');
        }
        if (legacy.provider === 'google-cloudcode' ||
            legacy.googleAccounts !== undefined ||
            legacy.googlePool !== undefined) {
            warn('google-account-pool', 'Google account-pool credentials and routing cannot be migrated losslessly. Reconfigure this record explicitly; the caller must preserve the legacy backup.');
        }
        if (legacy.gateway === true)
            warn('gateway-model', 'Legacy gateway routing requires manual review and is not guaranteed by a standard provider protocol.');
        if (legacy.rawUrl === true)
            warn('raw-endpoint', 'The exact raw endpoint was retained; verify that the new runtime honors this model override before migration.');
        // warningSink copies identities when the warning occurs, including endpoint warnings created before grouping.
        for (const warning of pendingWarnings)
            warnings.push({ ...warning, providerRecordId: group.provider.recordId });
        group.provider.models.push(model);
        legacyIdentities.push({ ...pendingIdentity });
        byLegacyName.set(legacy.name, { identity: pendingIdentity, model });
    }
    const missingTargets = new Map();
    let missingProviderId;
    for (const rule of redirects?.redirects || []) {
        object(rule, 'redirect');
        assertText(rule.sourceModel, 'an exact redirect source ID');
        assertText(rule.targetModel, 'a legacy redirect target name');
        if (typeof rule.enabled !== 'boolean')
            throw new Error('Migration redirect enabled flags must be boolean.');
        if (!rule.enabled) {
            config.routing.rules.push({ sourceModel: rule.sourceModel, target: 'origin' });
            continue;
        }
        const known = byLegacyName.get(rule.targetModel);
        let target;
        if (known) {
            target = {
                kind: 'model',
                providerRecordId: known.identity.providerRecordId,
                modelRecordId: known.identity.modelRecordId,
                ...(known.model.defaultReasoningEffort !== undefined ? { effort: known.model.defaultReasoningEffort } : {}),
            };
            if (known.model.enabled === false)
                warnings.push({
                    code: 'redirect-target-disabled',
                    message: 'An enabled legacy redirect targets a disabled model. Its exact target is retained and requests must fail until repaired.',
                    requiresAttention: true,
                    ...known.identity,
                });
        }
        else {
            target = missingTargets.get(rule.targetModel);
            if (!target) {
                missingProviderId || (missingProviderId = nextId());
                target = { kind: 'model', providerRecordId: missingProviderId, modelRecordId: nextId() };
                missingTargets.set(rule.targetModel, target);
                warnings.push({
                    code: 'redirect-target-missing',
                    message: 'An enabled legacy redirect target is missing. Its invalid reference is retained; no default or origin replacement was chosen.',
                    requiresAttention: true,
                    legacyName: rule.targetModel,
                    providerRecordId: target.providerRecordId,
                    modelRecordId: target.modelRecordId,
                });
            }
        }
        config.routing.rules.push({ sourceModel: rule.sourceModel, target: { ...target } });
    }
    return { config: (0, providerConfig_1.normalizeProviderConfig)(config).config, legacyIdentities, secrets, warnings };
}
/** The only renderer DTO: fresh public snapshots and boolean credential-presence flags. */
function redactMigrationPreview(preview) {
    return {
        config: (0, providerConfig_1.normalizeProviderConfig)(preview.config).config,
        legacyIdentities: preview.legacyIdentities.map(({ legacyName, providerRecordId, modelRecordId }) => ({
            legacyName,
            providerRecordId,
            modelRecordId,
        })),
        warnings: preview.warnings.map(({ code, message, requiresAttention, legacyName, providerRecordId, modelRecordId }) => ({
            code,
            message,
            requiresAttention,
            ...(legacyName === undefined ? {} : { legacyName }),
            ...(providerRecordId === undefined ? {} : { providerRecordId }),
            ...(modelRecordId === undefined ? {} : { modelRecordId }),
        })),
        credentials: preview.secrets.map(({ providerRecordId, apiKey, headers }) => ({
            providerRecordId,
            hasApiKey: !!apiKey,
            hasHeaders: !!headers && Object.keys(headers).length > 0,
        })),
    };
}
//# sourceMappingURL=providerMigration.js.map