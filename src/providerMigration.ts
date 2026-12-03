/** Pure, host-only migration planning. The caller owns decryption, confirmation, backups, and persistence. */
import { randomUUID } from 'node:crypto';
import type { ModelEntry } from './modelStore';
import type { NativeModelRedirectConfig } from './nativeModelRedirects';
import { getProvider, resolveApiFormat, type ApiFormat } from './providers';
import { detectModelCapabilities } from './proxy/modelUtils';
import {
  normalizeProviderConfig,
  PROVIDER_APIS,
  REASONING_EFFORTS,
  type ModelTarget,
  type ProviderApi,
  type ProviderConfig,
  type ProviderModel,
  type ProviderRecord,
  type ReasoningEffort,
} from './providerConfig';

export interface LegacyMigrationIdentity {
  legacyName: string;
  providerRecordId: string;
  modelRecordId: string;
}
/** Host-private credential plan. Never send this object or the complete preview to a renderer. */
export interface LegacyMigrationSecret {
  providerRecordId: string;
  apiKey?: string;
  headers?: Record<string, string>;
}
export interface LegacyMigrationWarning {
  code:
    | 'fallback-removed'
    | 'google-account-pool'
    | 'gateway-model'
    | 'raw-endpoint'
    | 'endpoint-credentials-omitted'
    | 'secret-field-omitted'
    | 'implicit-capabilities'
    | 'reasoning-capabilities-unknown'
    | 'inactive-reasoning-effort'
    | 'redirect-target-missing'
    | 'redirect-target-disabled'
    | 'native-identity-unassigned';
  message: string;
  requiresAttention: boolean;
  legacyName?: string;
  providerRecordId?: string;
  modelRecordId?: string;
}
export interface LegacyMigrationPreview {
  config: ProviderConfig;
  legacyIdentities: LegacyMigrationIdentity[];
  /** Private host plan, excluded completely by redactMigrationPreview. */
  secrets: LegacyMigrationSecret[];
  warnings: LegacyMigrationWarning[];
}
export interface LegacyMigrationOptions {
  createRecordId?: () => string;
}
export interface RedactedMigrationPreview {
  config: ProviderConfig;
  legacyIdentities: LegacyMigrationIdentity[];
  warnings: LegacyMigrationWarning[];
  credentials: { providerRecordId: string; hasApiKey: boolean; hasHeaders: boolean }[];
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SECRET_FIELD =
  /^(?:api[-_]?key|access[-_]?token|refresh[-_]?token|client[-_]?secret|password|authorization|proxy-authorization|x-api-key|x-goog-api-key|cookie|set-cookie)$/i;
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
const API_NAMES: Record<string, ProviderApi> = {
  openai: 'openai-completions',
  anthropic: 'anthropic-messages',
  google: 'google-generative-ai',
  'openai-completions': 'openai-completions',
  'openai-responses': 'openai-responses',
  'anthropic-messages': 'anthropic-messages',
  'google-generative-ai': 'google-generative-ai',
};

function assertText(value: unknown, label: string): asserts value is string {
  if (typeof value !== 'string' || !value.trim() || /[\u0000-\u001f\u007f]/.test(value)) {
    throw new Error(`Migration input requires ${label}.`);
  }
}
function object(value: unknown, label: string): Record<string, unknown> {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    ![Object.prototype, null].includes(Object.getPrototypeOf(value))
  ) {
    throw new Error(`Migration input requires a plain ${label} object.`);
  }
  return value as Record<string, unknown>;
}
function checkedSecret(value: unknown, label: string): string | undefined {
  if (value === undefined || value === '' || value === 'none') return undefined;
  if (typeof value !== 'string' || /^(?:enc:|local-gcm:|fallback:|DECRYPTION_FAILED|\*{3,})/.test(value)) {
    throw new Error(`Migration requires locally decrypted, unmasked ${label}; no credential was copied.`);
  }
  return value;
}
function modelHeaders(model: ModelEntry): Record<string, string> {
  const source = model.customHeaders ?? model.extraHeaders ?? model.headers;
  if (source === undefined) return {};
  const result: Record<string, string> = {};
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
function effectiveApi(model: ModelEntry): ProviderApi {
  const format = resolveApiFormat(model.provider, model.apiFormat as ApiFormat);
  const api = API_NAMES[format];
  if (!api || !PROVIDER_APIS.includes(api)) throw new Error('Migration input contains an unsupported API protocol.');
  return api;
}

function endpoint(model: ModelEntry, api: ProviderApi, credentialOmitted: (identity: string) => void): string {
  assertText(model.apiUrl, 'an API endpoint');
  let url: URL;
  try {
    url = new URL(model.apiUrl);
  } catch {
    throw new Error('Migration input contains an invalid API endpoint.');
  }
  if (!['http:', 'https:'].includes(url.protocol)) throw new Error('Migration input requires an HTTP(S) API endpoint.');
  const privateIdentity = [
    url.username,
    url.password,
    [...url.searchParams.entries()].filter(
      ([key]) => SECRET_FIELD.test(key) || /^(?:key|token|secret|signature)$/i.test(key),
    ),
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
  if (removed) credentialOmitted(JSON.stringify(privateIdentity));
  if (model.rawUrl === true || model.provider === 'google-cloudcode') return url.toString();
  let pathname = url.pathname.replace(/\/+$/, '');
  if (api === 'google-generative-ai') {
    pathname = pathname.replace(/:(?:streamGenerateContent|generateContent)$/, '');
    const modelsIndex = pathname.lastIndexOf('/models/');
    if (modelsIndex >= 0) pathname = pathname.slice(0, modelsIndex);
    else if (pathname.endsWith('/models')) pathname = pathname.slice(0, -7);
    if (!pathname) pathname = '/v1beta';
    if (url.searchParams.get('alt') === 'sse') url.searchParams.delete('alt');
  } else {
    // Do not guess Responses from an endpoint spelling: old Chat routes append after /responses.
    pathname =
      api === 'openai-responses'
        ? pathname.replace(/\/responses$/, '')
        : pathname.replace(/\/(?:chat\/completions|completions|messages)$/, '');
    if (!pathname) pathname = '/v1';
  }
  url.pathname = pathname;
  return url.toString();
}

function warningSink(warnings: LegacyMigrationWarning[], identity: LegacyMigrationIdentity) {
  return (code: LegacyMigrationWarning['code'], message: string, requiresAttention = true): void => {
    if (!warnings.some((entry) => entry.modelRecordId === identity.modelRecordId && entry.code === code)) {
      warnings.push({ code, message, requiresAttention, ...identity });
    }
  };
}

/** Preserve only JSON-compatible, non-secret extension data. Removed values remain in the caller's legacy backup. */
function publicExtensions(model: ModelEntry, warn: ReturnType<typeof warningSink>): Record<string, unknown> {
  const ancestors = new Set<object>();
  const visit = (value: unknown, depth = 0): unknown => {
    if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
    if (typeof value === 'number' && Number.isFinite(value)) return value;
    if (!value || typeof value !== 'object' || ancestors.has(value) || depth > 64) {
      throw new Error('Migration input contains unsupported or recursive extension data.');
    }
    ancestors.add(value);
    try {
      if (Array.isArray(value)) return Array.from(value, (item) => visit(item, depth + 1));
      const input = object(value, 'extension');
      return Object.fromEntries(
        Object.entries(input).flatMap(([key, item]) => {
          if (['__proto__', 'prototype', 'constructor'].includes(key))
            throw new Error('Migration input contains an unsafe extension key.');
          if (/fallback/i.test(key)) {
            warn(
              'fallback-removed',
              'Cross-model fallback has been removed. The caller must back up the original JSON before confirming migration.',
              false,
            );
            return [];
          }
          if (
            SECRET_FIELD.test(key) ||
            /^encrypted(?:$|[A-Z_])/.test(key) ||
            /^(?:googleAccounts|googlePool)$/.test(key)
          ) {
            warn(
              'secret-field-omitted',
              'Unsupported credential material was omitted from YAML and the renderer preview; retain the original backup until repaired.',
            );
            return [];
          }
          return item === undefined ? [] : [[key, visit(item, depth + 1)]];
        }),
      );
    } finally {
      ancestors.delete(value);
    }
  };
  // Examine fallback keys before dropping consumed storage fields, so removals are always visible.
  const entries = Object.entries(model).filter(([key]) => !CONSUMED_FIELDS.has(key));
  return visit(Object.fromEntries(entries)) as Record<string, unknown>;
}

/** This function never reads a file or decrypts anything. Preview identities are allocated once per call. */
export function buildLegacyMigrationPreview(
  models: ModelEntry[],
  redirects?: NativeModelRedirectConfig,
  options: LegacyMigrationOptions = {},
): LegacyMigrationPreview {
  if (!Array.isArray(models)) throw new Error('Migration input requires a models array.');
  if (
    redirects !== undefined &&
    (!redirects || typeof redirects !== 'object' || redirects.version !== 1 || !Array.isArray(redirects.redirects))
  ) {
    throw new Error('Migration input requires legacy redirect version 1.');
  }
  const allocated = new Set<string>();
  const nextId = (): string => {
    const id = (options.createRecordId || randomUUID)();
    if (typeof id !== 'string' || !UUID.test(id) || allocated.has(id.toLowerCase())) {
      throw new Error('Migration record IDs must be unique UUIDs; no identity was reassigned.');
    }
    allocated.add(id.toLowerCase());
    return id;
  };
  const config: ProviderConfig = { schemaVersion: 1, providers: {}, routing: { defaultTarget: 'origin', rules: [] } };
  const legacyIdentities: LegacyMigrationIdentity[] = [];
  const secrets: LegacyMigrationSecret[] = [];
  const warnings: LegacyMigrationWarning[] = [];
  const groups = new Map<string, { provider: ProviderRecord; providerId: string }>();
  const byLegacyName = new Map<string, { identity: LegacyMigrationIdentity; model: ProviderModel }>();
  for (const source of models) {
    const legacy = object(source, 'model') as unknown as ModelEntry;
    assertText(legacy.name, 'a legacy model name');
    assertText(legacy.provider, 'a legacy provider ID');
    if (byLegacyName.has(legacy.name)) throw new Error('Migration input contains duplicate legacy model names.');
    const modelRecordId = nextId();
    const pendingIdentity: LegacyMigrationIdentity = { legacyName: legacy.name, providerRecordId: '', modelRecordId };
    const pendingWarnings: LegacyMigrationWarning[] = [];
    const warn = warningSink(pendingWarnings, pendingIdentity);
    const api = effectiveApi(legacy);
    let endpointCredentials: string | undefined;
    const baseURL = endpoint(legacy, api, (identity) => {
      endpointCredentials = identity;
      warn(
        'endpoint-credentials-omitted',
        'Embedded endpoint credentials were omitted. Configure authentication explicitly before migration.',
      );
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
      let providerId =
        legacy.provider
          .toLowerCase()
          .replace(/[^a-z0-9._-]+/g, '-')
          .replace(/^[^a-z0-9]+/, '') || 'custom';
      if (['constructor', 'prototype', '__proto__'].includes(providerId)) providerId = 'custom';
      const stem = providerId;
      for (let index = 2; Object.prototype.hasOwnProperty.call(config.providers, providerId); index++)
        providerId = `${stem}-${index}`;
      const provider: ProviderRecord = {
        recordId: nextId(),
        displayName: getProvider(legacy.provider)?.label || legacy.provider,
        api,
        baseURL,
        models: [],
      };
      if (apiKeyEnv !== undefined) provider.apiKeyEnv = apiKeyEnv as string;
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
    const capabilities = detectModelCapabilities({
      ...legacy,
      supportsVision:
        (legacy.supportsVision as boolean | undefined) ??
        (typeof legacy.supportsImages === 'boolean' ? legacy.supportsImages : undefined),
    });
    const model: ProviderModel = {
      ...extensions,
      recordId: modelRecordId,
      id: legacy.externalModelName || legacy.name.replace(/^models\//, ''),
      name: legacy.displayName?.trim() || legacy.externalModelName || legacy.name.replace(/^models\//, ''),
      contextWindow: capabilities.maxTokens,
      maxTokens: capabilities.maxOutputTokens,
      input:
        legacy.input !== undefined
          ? (legacy.input as ProviderModel['input'])
          : ['text', ...(capabilities.supportsImages ? ['image' as const] : [])],
    };
    if (legacy.contextWindow === undefined || legacy.maxOutputTokens === undefined) {
      warn(
        'implicit-capabilities',
        'Previously implicit context/output limits are copied from the old runtime defaults; verify them against the provider limits.',
      );
    }
    if (legacy.reasoningEffort !== undefined) {
      const selected = legacy.reasoningEffort === 'none' ? 'off' : legacy.reasoningEffort;
      if (!REASONING_EFFORTS.includes(selected as ReasoningEffort))
        throw new Error('Migration input contains an unsupported fixed reasoning effort.');
      model.reasoningEfforts = { [selected as string]: legacy.reasoningEffort as string };
      model.defaultReasoningEffort = selected as ReasoningEffort;
      if (!['openai-completions', 'openai-responses'].includes(api)) {
        warn(
          'inactive-reasoning-effort',
          'The old protocol did not apply its fixed reasoningEffort field to normal requests; review the preserved single effort before migration.',
        );
      }
    } else if (legacy.supportsThinking === false && model.reasoningEfforts === undefined) {
      model.reasoningEfforts = false;
    } else if (legacy.supportsThinking === true && model.reasoningEfforts === undefined) {
      warn(
        'reasoning-capabilities-unknown',
        'The old record declared thinking support without selectable efforts. No effort levels or default were invented.',
      );
    }
    if (
      legacy.provider === 'google-cloudcode' ||
      legacy.googleAccounts !== undefined ||
      legacy.googlePool !== undefined
    ) {
      warn(
        'google-account-pool',
        'Google account-pool credentials and routing cannot be migrated losslessly. Reconfigure this record explicitly; the caller must preserve the legacy backup.',
      );
    }
    if (legacy.gateway === true)
      warn(
        'gateway-model',
        'Legacy gateway routing requires manual review and is not guaranteed by a standard provider protocol.',
      );
    if (legacy.rawUrl === true)
      warn(
        'raw-endpoint',
        'The exact raw endpoint was retained; verify that the new runtime honors this model override before migration.',
      );
    // warningSink copies identities when the warning occurs, including endpoint warnings created before grouping.
    for (const warning of pendingWarnings) warnings.push({ ...warning, providerRecordId: group.provider.recordId });
    group.provider.models.push(model);
    legacyIdentities.push({ ...pendingIdentity });
    byLegacyName.set(legacy.name, { identity: pendingIdentity, model });
  }
  const missingTargets = new Map<string, ModelTarget>();
  let missingProviderId: string | undefined;
  for (const rule of redirects?.redirects || []) {
    object(rule, 'redirect');
    assertText(rule.sourceModel, 'an exact redirect source ID');
    assertText(rule.targetModel, 'a legacy redirect target name');
    if (typeof rule.enabled !== 'boolean') throw new Error('Migration redirect enabled flags must be boolean.');
    if (!rule.enabled) {
      config.routing.rules.push({ sourceModel: rule.sourceModel, target: 'origin' });
      continue;
    }
    const known = byLegacyName.get(rule.targetModel);
    let target: ModelTarget;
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
          message:
            'An enabled legacy redirect targets a disabled model. Its exact target is retained and requests must fail until repaired.',
          requiresAttention: true,
          ...known.identity,
        });
    } else {
      target = missingTargets.get(rule.targetModel)!;
      if (!target) {
        missingProviderId ||= nextId();
        target = { kind: 'model', providerRecordId: missingProviderId, modelRecordId: nextId() };
        missingTargets.set(rule.targetModel, target);
        warnings.push({
          code: 'redirect-target-missing',
          message:
            'An enabled legacy redirect target is missing. Its invalid reference is retained; no default or origin replacement was chosen.',
          requiresAttention: true,
          legacyName: rule.targetModel,
          providerRecordId: target.providerRecordId,
          modelRecordId: target.modelRecordId,
        });
      }
    }
    config.routing.rules.push({ sourceModel: rule.sourceModel, target: { ...target } });
  }
  return { config: normalizeProviderConfig(config).config, legacyIdentities, secrets, warnings };
}

/** The only renderer DTO: fresh public snapshots and boolean credential-presence flags. */
export function redactMigrationPreview(preview: LegacyMigrationPreview): RedactedMigrationPreview {
  return {
    config: normalizeProviderConfig(preview.config).config,
    legacyIdentities: preview.legacyIdentities.map(({ legacyName, providerRecordId, modelRecordId }) => ({
      legacyName,
      providerRecordId,
      modelRecordId,
    })),
    warnings: preview.warnings.map(
      ({ code, message, requiresAttention, legacyName, providerRecordId, modelRecordId }) => ({
        code,
        message,
        requiresAttention,
        ...(legacyName === undefined ? {} : { legacyName }),
        ...(providerRecordId === undefined ? {} : { providerRecordId }),
        ...(modelRecordId === undefined ? {} : { modelRecordId }),
      }),
    ),
    credentials: preview.secrets.map(({ providerRecordId, apiKey, headers }) => ({
      providerRecordId,
      hasApiKey: !!apiKey,
      hasHeaders: !!headers && Object.keys(headers).length > 0,
    })),
  };
}
