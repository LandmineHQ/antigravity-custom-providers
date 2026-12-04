/** YAML configuration and stable record identities. No storage, credentials, or Electron dependencies. */
import { randomUUID } from 'node:crypto';
import { parseDocument, stringify } from 'yaml';

export const PROVIDER_APIS = [
  'openai-completions',
  'openai-responses',
  'anthropic-messages',
  'google-generative-ai',
] as const;
export type ProviderApi = (typeof PROVIDER_APIS)[number];
/** Offered as one-click presets in the UI; configuration accepts any safe key. */
export const REASONING_EFFORTS = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const;
export type PresetReasoningEffort = (typeof REASONING_EFFORTS)[number];
/** A selector key is free-form: the catalog suffix and the wire value both come from configuration. */
export type ReasoningEffort = string;
/** DSH-compatible selector keys mapped to their wire values; a null value omits the field. */
export type ReasoningEfforts = false | Record<ReasoningEffort, string | null>;
export type ProviderModelInput = 'text' | 'image';
export type ProviderNativeRole = 'orchestrator' | 'executor';

export interface ProviderModel {
  recordId: string;
  /** Editable upstream ID, deliberately not unique even within a provider. */
  id: string;
  name?: string;
  contextWindow?: number;
  maxTokens?: number;
  input?: ProviderModelInput[];
  reasoningEfforts?: ReasoningEfforts;
  defaultReasoningEffort?: ReasoningEffort;
  nativeRoles?: ProviderNativeRole[];
  enabled?: boolean;
  [key: string]: unknown;
}

export interface ProviderRecord {
  recordId: string;
  displayName?: string;
  baseURL: string;
  api: ProviderApi;
  apiKeyEnv?: string;
  enabled?: boolean;
  models: ProviderModel[];
  [key: string]: unknown;
}

export interface ModelTarget {
  kind: 'model';
  providerRecordId: string;
  modelRecordId: string;
  /** Explicit selector key; redirects never inherit a model's default or the native request's effort. */
  effort?: ReasoningEffort;
  [key: string]: unknown;
}
export type DefaultRoutingTarget = 'origin' | ModelTarget;
export type RoutingTarget = 'default' | DefaultRoutingTarget;
export interface RoutingRule {
  sourceModel: string;
  target: RoutingTarget;
  [key: string]: unknown;
}
export interface ProviderRouting {
  defaultTarget: DefaultRoutingTarget;
  /**
   * Opt-in policy for native generation that belongs to a child cascade and matches no configured
   * model. Absent or `origin` keeps Google's own model, which is the pre-existing behavior.
   */
  descendantNativeTarget?: DefaultRoutingTarget;
  rules: RoutingRule[];
  [key: string]: unknown;
}
export interface ProviderConfig {
  schemaVersion: 1;
  /** Editable provider IDs; references use recordId, never these keys. */
  providers: Record<string, ProviderRecord>;
  routing: ProviderRouting;
  [key: string]: unknown;
}

export interface ProviderConfigIssue {
  code:
    | 'yaml-syntax'
    | 'invalid-structure'
    | 'invalid-field'
    | 'duplicate-record-id'
    | 'unsupported-fallback'
    | 'secret-field';
  path: string;
  message: string;
}
export interface ProviderConfigDiagnostic {
  code:
    | 'provider-empty'
    | 'missing-provider'
    | 'missing-model'
    | 'provider-disabled'
    | 'model-disabled'
    | 'effort-unavailable'
    | 'effort-required'
    | 'default-effort-unavailable';
  path: string;
  message: string;
  providerRecordId?: string;
  modelRecordId?: string;
}
export class ProviderConfigError extends Error {
  readonly issues: ProviderConfigIssue[];
  constructor(issues: ProviderConfigIssue[]) {
    super(issues.map((issue) => `${issue.path || 'configuration'}: ${issue.message}`).join('; '));
    this.name = 'ProviderConfigError';
    this.issues = issues;
  }
}
export interface NormalizeProviderConfigOptions {
  /** Injection keeps tests and migration previews deterministic; no file is written here. */
  createRecordId?: () => string;
}
export interface NormalizedProviderConfig {
  config: ProviderConfig;
  needsWriteback: boolean;
  /** These are unavailable targets, not reasons to reject an otherwise valid YAML update. */
  diagnostics: ProviderConfigDiagnostic[];
}
export interface ProviderConfigValidation {
  valid: boolean;
  errors: ProviderConfigIssue[];
  diagnostics: ProviderConfigDiagnostic[];
}
export type ResolvedModelTarget =
  | {
      ok: true;
      providerId: string;
      provider: ProviderRecord;
      model: ProviderModel;
      effort?: ReasoningEffort;
    }
  | { ok: false; diagnostic: ProviderConfigDiagnostic };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SECRET_FIELD =
  /^(?:api[-_]?key|access[-_]?token|refresh[-_]?token|client[-_]?secret|password|authorization|proxy-authorization|x-api-key|x-goog-api-key|cookie|set-cookie)$/i;
const MAX_YAML_LENGTH = 4 * 1024 * 1024;
const own = (value: object, key: string): boolean => Object.prototype.hasOwnProperty.call(value, key);
const sameId = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();
const memberPath = (parent: string, key: string): string => (parent ? `${parent}[${JSON.stringify(key)}]` : key);

function fail(path: string, message: string, code: ProviderConfigIssue['code'] = 'invalid-field'): never {
  throw new ProviderConfigError([{ code, path, message }]);
}
function object(value: unknown, path: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    fail(path, 'Expected an object', 'invalid-structure');
  return value as Record<string, unknown>;
}
function text(value: unknown, path: string): asserts value is string {
  if (typeof value !== 'string' || !value.trim() || value !== value.trim() || /[\u0000-\u001f\u007f]/.test(value)) {
    fail(path, 'Expected non-empty text without surrounding whitespace or control characters');
  }
}
function optionalText(value: unknown, path: string): void {
  if (value !== undefined) text(value, path);
}
function uuid(value: unknown, path: string): asserts value is string {
  if (typeof value !== 'string' || !UUID.test(value)) fail(path, 'Expected a record UUID');
}
function optionalBoolean(value: unknown, path: string): void {
  if (value !== undefined && typeof value !== 'boolean') fail(path, 'Expected a boolean');
}
function optionalPositiveInteger(value: unknown, path: string): void {
  if (value !== undefined && (!Number.isSafeInteger(value) || Number(value) <= 0))
    fail(path, 'Expected a positive safe integer');
}
const EFFORT_KEY = /^[a-z0-9][a-z0-9_-]{0,31}$/;
/** Selector keys are user-defined, so every layer validates the shape, never a fixed list. */
export function isReasoningEffortKey(value: unknown): value is ReasoningEffort {
  return typeof value === 'string' && EFFORT_KEY.test(value);
}
function effort(value: unknown, path: string): asserts value is ReasoningEffort {
  if (!isReasoningEffortKey(value))
    fail(path, 'Expected a reasoning effort key: lowercase letters, digits, dash or underscore (max 32)');
}

/** Clone JSON-compatible data, preserving unknown fields while rejecting retired chains and credential material. */
function cloneData(value: unknown, path = '', ancestors = new Set<object>()): unknown {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (!value || typeof value !== 'object')
    fail(path, 'Expected YAML data with finite JSON-compatible values', 'invalid-structure');
  if (ancestors.has(value) || ancestors.size >= 64)
    fail(path, 'Recursive or excessively nested YAML is not supported', 'invalid-structure');
  if (!Array.isArray(value) && ![Object.prototype, null].includes(Object.getPrototypeOf(value))) {
    fail(path, 'Expected a plain YAML object', 'invalid-structure');
  }
  ancestors.add(value);
  try {
    if (Array.isArray(value))
      return Array.from(value, (item, index) => cloneData(item, `${path}[${index}]`, ancestors));
    const entries = Object.entries(value).flatMap(([key, item]) => {
      if (['__proto__', 'prototype', 'constructor'].includes(key))
        fail(memberPath(path, key), 'Unsafe object key is not supported');
      // Provider dictionary keys are user-editable IDs, not schema field names.
      if (path !== 'providers') {
        if (/fallback/i.test(key))
          fail(memberPath(path, key), 'Cross-model fallback has been removed', 'unsupported-fallback');
        if (SECRET_FIELD.test(key))
          fail(memberPath(path, key), 'Store credentials separately and use apiKeyEnv references', 'secret-field');
      }
      return item === undefined ? [] : [[key, cloneData(item, memberPath(path, key), ancestors)]];
    });
    return Object.fromEntries(entries);
  } finally {
    ancestors.delete(value);
  }
}

function checkTarget(value: unknown, path: string, allowDefault: boolean): void {
  if (value === 'origin' || (allowDefault && value === 'default')) return;
  const target = object(value, path);
  if (target.kind !== 'model') fail(`${path}.kind`, 'Expected a model target, origin, or an allowed default reference');
  uuid(target.providerRecordId, `${path}.providerRecordId`);
  uuid(target.modelRecordId, `${path}.modelRecordId`);
  if (target.effort !== undefined) effort(target.effort, `${path}.effort`);
}

function normalize(
  value: unknown,
  generateIds: boolean,
  options: NormalizeProviderConfigOptions = {},
): NormalizedProviderConfig {
  const root = object(cloneData(value), '');
  if (root.schemaVersion !== 1) fail('schemaVersion', 'Expected schemaVersion 1');
  const providers = object(root.providers, 'providers');
  const ids = new Set<string>();
  const records: { value: Record<string, unknown>; path: string }[] = [];
  let needsWriteback = false;
  for (const [providerId, entry] of Object.entries(providers)) {
    const path = `providers[${JSON.stringify(providerId)}]`;
    if (
      !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(providerId) ||
      ['__proto__', 'constructor', 'prototype'].includes(providerId)
    ) {
      fail(path, 'Provider ID must contain only letters, digits, dots, underscores, or hyphens');
    }
    const provider = object(entry, path);
    records.push({ value: provider, path });
    if (!PROVIDER_APIS.includes(provider.api as ProviderApi))
      fail(`${path}.api`, 'An explicit supported API protocol is required');
    text(provider.baseURL, `${path}.baseURL`);
    try {
      const url = new URL(provider.baseURL);
      if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error();
      for (const key of url.searchParams.keys()) {
        if (/^(?:key|token|secret|signature)$/i.test(key) || SECRET_FIELD.test(key)) throw new Error();
      }
    } catch {
      fail(`${path}.baseURL`, 'Expected an HTTP(S) endpoint without embedded credentials');
    }
    optionalText(provider.displayName, `${path}.displayName`);
    if (
      provider.apiKeyEnv !== undefined &&
      (typeof provider.apiKeyEnv !== 'string' || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(provider.apiKeyEnv))
    ) {
      fail(`${path}.apiKeyEnv`, 'Expected an environment variable name');
    }
    optionalBoolean(provider.enabled, `${path}.enabled`);
    if (!Array.isArray(provider.models)) fail(`${path}.models`, 'Expected a models array', 'invalid-structure');
    provider.models.forEach((entry, index) => {
      const modelPath = `${path}.models[${index}]`;
      const model = object(entry, modelPath);
      records.push({ value: model, path: modelPath });
      text(model.id, `${modelPath}.id`);
      optionalText(model.name, `${modelPath}.name`);
      optionalBoolean(model.enabled, `${modelPath}.enabled`);
      optionalPositiveInteger(model.contextWindow, `${modelPath}.contextWindow`);
      optionalPositiveInteger(model.maxTokens, `${modelPath}.maxTokens`);
      for (const [field, allowed] of [
        ['input', ['text', 'image']],
        ['nativeRoles', ['orchestrator', 'executor']],
      ] as const) {
        const items = model[field];
        if (
          items !== undefined &&
          (!Array.isArray(items) ||
            items.some((item) => !(allowed as readonly unknown[]).includes(item)) ||
            new Set(items).size !== items.length)
        ) {
          fail(`${modelPath}.${field}`, `Expected unique values from ${allowed.join(', ')}`);
        }
      }
      if (model.reasoningEfforts !== undefined && model.reasoningEfforts !== false) {
        const efforts = object(model.reasoningEfforts, `${modelPath}.reasoningEfforts`);
        for (const [key, wire] of Object.entries(efforts)) {
          effort(key, `${modelPath}.reasoningEfforts.${key}`);
          // An empty value means "send no reasoning field", which some providers require per level.
          if (wire === null || wire === '') continue;
          text(wire, `${modelPath}.reasoningEfforts.${key}`);
        }
      }
      if (model.defaultReasoningEffort !== undefined)
        effort(model.defaultReasoningEffort, `${modelPath}.defaultReasoningEffort`);
    });
  }
  // Reserve every supplied UUID before generating any missing identity. Never repair collisions silently.
  for (const record of records) {
    if (record.value.recordId === undefined && generateIds) continue;
    uuid(record.value.recordId, `${record.path}.recordId`);
    const id = record.value.recordId.toLowerCase();
    if (ids.has(id))
      fail(`${record.path}.recordId`, 'Duplicate record UUID across providers or models', 'duplicate-record-id');
    ids.add(id);
  }
  for (const record of records) {
    if (record.value.recordId !== undefined) continue;
    const id = (options.createRecordId || randomUUID)();
    uuid(id, `${record.path}.recordId`);
    if (ids.has(id.toLowerCase()))
      fail(
        `${record.path}.recordId`,
        'Generated record UUID collides with an existing identity',
        'duplicate-record-id',
      );
    record.value.recordId = id;
    ids.add(id.toLowerCase());
    needsWriteback = true;
  }
  if (root.routing === undefined) {
    root.routing = { defaultTarget: 'origin', rules: [] };
    needsWriteback = true;
  }
  const routing = object(root.routing, 'routing');
  if (routing.defaultTarget === undefined) {
    routing.defaultTarget = 'origin';
    needsWriteback = true;
  }
  checkTarget(routing.defaultTarget, 'routing.defaultTarget', false);
  // Absence keeps the previous behavior, so loading an older file never rewrites it just to add a policy.
  if (routing.descendantNativeTarget !== undefined)
    checkTarget(routing.descendantNativeTarget, 'routing.descendantNativeTarget', false);
  if (routing.rules === undefined) {
    routing.rules = [];
    needsWriteback = true;
  }
  if (!Array.isArray(routing.rules)) fail('routing.rules', 'Expected a rules array', 'invalid-structure');
  const sourceModels = new Set<string>();
  routing.rules.forEach((entry, index) => {
    const path = `routing.rules[${index}]`;
    const rule = object(entry, path);
    if (own(rule, 'enabled'))
      fail(`${path}.enabled`, 'Routing rules use default, origin, or a model target; no enabled switch is supported');
    if (typeof rule.sourceModel !== 'string') fail(`${path}.sourceModel`, 'Expected an exact native model ID');
    const source = rule.sourceModel.trim().replace(/^models\//, '');
    if (!/^[A-Za-z0-9][A-Za-z0-9._:/-]*$/.test(source) || source.startsWith('models/'))
      fail(`${path}.sourceModel`, 'Expected an exact native model ID');
    if (sourceModels.has(source)) fail(`${path}.sourceModel`, 'Duplicate native source model ID');
    sourceModels.add(source);
    if (rule.sourceModel !== source) needsWriteback = true;
    rule.sourceModel = source;
    checkTarget(rule.target, `${path}.target`, true);
  });
  const config = root as unknown as ProviderConfig;
  return { config, needsWriteback, diagnostics: collectDiagnostics(config) };
}

/** Parse strictly; syntax and field errors reject the update, target diagnostics do not. */
export function parseProviderConfig(
  yaml: string,
  options: NormalizeProviderConfigOptions = {},
): NormalizedProviderConfig {
  if (typeof yaml !== 'string' || yaml.length > MAX_YAML_LENGTH)
    fail('', 'YAML configuration must be text of at most 4 MB', 'invalid-structure');
  let value: unknown;
  try {
    const document = parseDocument(yaml, {
      strict: true,
      uniqueKeys: true,
      stringKeys: true,
      prettyErrors: false,
      version: '1.2',
      schema: 'core',
      merge: false,
      resolveKnownTags: false,
    });
    if (document.errors.length || document.warnings.length)
      fail('', 'Invalid or unsupported YAML syntax', 'yaml-syntax');
    value = document.toJS({ maxAliasCount: 100 });
  } catch (error) {
    if (error instanceof ProviderConfigError) throw error;
    fail('', 'Invalid or excessively aliased YAML configuration', 'yaml-syntax');
  }
  return normalizeProviderConfig(value, options);
}

export function normalizeProviderConfig(
  value: unknown,
  options: NormalizeProviderConfigOptions = {},
): NormalizedProviderConfig {
  return normalize(value, true, options);
}

/** Validation never allocates record IDs or mutates the supplied object. */
export function validateProviderConfig(value: unknown): ProviderConfigValidation {
  try {
    const result = normalize(value, false);
    return { valid: true, errors: [], diagnostics: result.diagnostics };
  } catch (error) {
    if (!(error instanceof ProviderConfigError)) throw error;
    return { valid: false, errors: error.issues, diagnostics: [] };
  }
}

/** Only a config with already assigned, unique UUIDs may be serialized. Unknown data is retained. */
export function serializeProviderConfig(config: ProviderConfig): string {
  return stringify(normalize(config, false).config, { aliasDuplicateObjects: false, lineWidth: 0 });
}

export function findProviderByRecordId(
  config: ProviderConfig,
  providerRecordId: string,
): { providerId: string; provider: ProviderRecord } | undefined {
  for (const [providerId, provider] of Object.entries(config.providers)) {
    if (sameId(provider.recordId, providerRecordId)) return { providerId, provider };
  }
  return undefined;
}

/** Resolve only by stable UUID. An invalid target fails explicitly and never selects another model. */
export function resolveModelTarget(config: ProviderConfig, target: ModelTarget, path = 'target'): ResolvedModelTarget {
  const found = findProviderByRecordId(config, target.providerRecordId);
  const diagnostic = (code: ProviderConfigDiagnostic['code'], message: string): ResolvedModelTarget => ({
    ok: false,
    diagnostic: { code, path, message, providerRecordId: target.providerRecordId, modelRecordId: target.modelRecordId },
  });
  if (!found) return diagnostic('missing-provider', 'Target provider has been deleted or is unavailable');
  const model = found.provider.models.find((entry) => sameId(entry.recordId, target.modelRecordId));
  if (!model) return diagnostic('missing-model', 'Target model does not exist in the referenced provider');
  if (found.provider.enabled === false) return diagnostic('provider-disabled', 'Target provider is disabled');
  if (model.enabled === false) return diagnostic('model-disabled', 'Target model is disabled');
  const efforts = model.reasoningEfforts;
  if (target.effort !== undefined && (!efforts || !own(efforts, target.effort))) {
    return diagnostic(
      'effort-unavailable',
      'Target reasoning effort is no longer available; select an explicit replacement',
    );
  }
  if (target.effort === undefined && efforts && Object.keys(efforts).length > 0) {
    return diagnostic(
      'effort-required',
      'Target requires an explicit reasoning effort; model defaults are not inherited by redirects',
    );
  }
  return { ok: true, ...found, model, ...(target.effort === undefined ? {} : { effort: target.effort }) };
}

function collectDiagnostics(config: ProviderConfig): ProviderConfigDiagnostic[] {
  const diagnostics: ProviderConfigDiagnostic[] = [];
  for (const [providerId, provider] of Object.entries(config.providers)) {
    const path = `providers[${JSON.stringify(providerId)}]`;
    if (provider.models.length === 0)
      diagnostics.push({
        code: 'provider-empty',
        path: `${path}.models`,
        message: 'Provider has no models and cannot serve requests',
        providerRecordId: provider.recordId,
      });
    provider.models.forEach((model, index) => {
      if (
        model.defaultReasoningEffort !== undefined &&
        (!model.reasoningEfforts || !own(model.reasoningEfforts, model.defaultReasoningEffort))
      ) {
        diagnostics.push({
          code: 'default-effort-unavailable',
          path: `${path}.models[${index}].defaultReasoningEffort`,
          message: 'Model default reasoning effort is no longer available',
          providerRecordId: provider.recordId,
          modelRecordId: model.recordId,
        });
      }
    });
  }
  const inspect = (target: DefaultRoutingTarget, path: string): void => {
    if (target === 'origin') return;
    const result = resolveModelTarget(config, target, path);
    if (result.ok === false) diagnostics.push(result.diagnostic);
  };
  inspect(config.routing.defaultTarget, 'routing.defaultTarget');
  if (config.routing.descendantNativeTarget !== undefined)
    inspect(config.routing.descendantNativeTarget, 'routing.descendantNativeTarget');
  config.routing.rules.forEach((rule, index) =>
    inspect(rule.target === 'default' ? config.routing.defaultTarget : rule.target, `routing.rules[${index}].target`),
  );
  return diagnostics;
}

/** Apply after an intentional model/provider deletion, never while loading a dangling hand-edited reference.
 * A missing model argument means the entire provider was deleted. The global default deliberately remains.
 */
export function redirectDeletedModelTargetsToDefault(
  config: ProviderConfig,
  providerRecordId: string,
  modelRecordId?: string,
): ProviderConfig {
  const rules = config.routing.rules.map((rule) => {
    const target = rule.target;
    if (
      typeof target !== 'object' ||
      !sameId(target.providerRecordId, providerRecordId) ||
      (modelRecordId !== undefined && !sameId(target.modelRecordId, modelRecordId))
    )
      return rule;
    return { ...rule, target: 'default' as const };
  });
  return { ...config, routing: { ...config.routing, rules } };
}
