/** Pure projection of a validated provider snapshot onto the Desktop native model catalog. */
import type { ModelIdentity } from './modelIdentity';
import type { ProviderConfig, ProviderModel, ProviderRecord, ReasoningEffort } from './providerConfig';
import {
  NATIVE_DEFAULT_CHECKPOINT_RESERVE,
  NATIVE_DEFAULT_CHECKPOINT_THRESHOLD,
  nativeCheckpointConfig,
  nativeModelExperiments,
  type CustomModelConfig,
} from './proxy/modelUtils';
import {
  mergeCloudCodeCatalog,
  nativeRoleCatalogId,
  type CatalogEntry,
  type OrchestratorRoleIds,
} from './proxy/modelCatalog';

export interface NativeVariantSpec {
  /** Pass this as ModelIdentity.name to the existing allocator; its generated catalogId is not used. */
  identityName: string;
  familyId: string;
  catalogId: string;
  providerId: string;
  providerRecordId: string;
  modelRecordId: string;
  provider: ProviderRecord;
  model: ProviderModel;
  effort?: ReasoningEffort;
  /** Absent for no reasoning declaration and for an off mapping of null/empty string. */
  wireEffort?: string;
  omitReasoningEffort: boolean;
}

export interface NativePublishedVariant extends NativeVariantSpec {
  placeholderId: string;
  placeholderValue: number;
  displayName: string;
}

export interface ProviderNativeCatalogDiagnostic {
  code:
    | 'provider-empty'
    | 'provider-disabled'
    | 'provider-unavailable'
    | 'model-disabled'
    | 'identity-unavailable'
    | 'identity-collision'
    | 'native-id-collision'
    | 'default-effort-unavailable'
    | 'native-role-effort-unsupported';
  message: string;
  providerRecordId: string;
  modelRecordId?: string;
  catalogId?: string;
  effort?: ReasoningEffort;
}

export interface ProviderNativeCatalog {
  catalog: Record<string, unknown>;
  /** One entry per published variant, never one entry per selector alias. */
  variants: NativePublishedVariant[];
  /** Exact aliases only: native catalog IDs, allocator names, enum names, and enum numbers. */
  routing: Map<string, NativePublishedVariant>;
  roles: OrchestratorRoleIds;
  diagnostics: ProviderNativeCatalogDiagnostic[];
}

const EFFORT_LABELS: Record<string, string> = {
  off: 'Off',
  minimal: 'Minimal',
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'Extra',
  max: 'Max',
};
/** Configured keys are free-form; an unknown key is shown as written. */
const effortLabel = (effort: string): string => EFFORT_LABELS[effort] ?? effort;
// Standalone 2.42 reserves coordinator, orchestrator, and worker-agy IDs during synthesis and aliasing.
const isNativeOrchestratorId = (id: string): boolean =>
  id === 'gemini-pro-coordinator' ||
  id === 'gemini-pro-orchestrator' ||
  id.startsWith('gemini-pro-orchestrator-') ||
  id === 'gemini-flash-worker-agy';
const COLLECTIONS = ['models', 'availableModels', 'available_models'] as const;
const GROUP_COLLECTIONS = ['groupedModels', 'grouped_models'] as const;
const object = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const activeProvider = (provider: ProviderRecord) =>
  provider.enabled !== false && typeof provider.baseURL === 'string' && provider.baseURL.trim().length > 0;

/**
 * Model IDs are user-visible: the swarm board and subagent rows print them verbatim, so they are
 * derived from the model name. Anything outside the native ID alphabet is folded to a dash, and an
 * empty or purely numeric result keeps the stable UUID form.
 */
export function readableFamilyId(model: ProviderModel): string {
  const raw = (model.id || model.name || '').trim();
  const folded = raw
    .replace(/[^0-9A-Za-z._-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[-._]+|[-._]+$/g, '')
    .slice(0, 64);
  return isNativeOrchestratorId(folded)
    ? `custom-${folded}`
    : folded && !/^\d+$/.test(folded)
      ? folded
      : `custom-${model.recordId.toLowerCase()}`;
}

/** Enumerate before allocating identities. No identity allocation, credential access, or config I/O occurs here. */
export function enumerateNativeVariants(config: ProviderConfig): NativeVariantSpec[] {
  const snapshot = structuredClone(config);
  const variants: NativeVariantSpec[] = [];
  for (const [providerId, provider] of Object.entries(snapshot.providers)) {
    if (!activeProvider(provider)) continue;
    for (const model of provider.models) {
      if (model.enabled === false) continue;
      const uuid = model.recordId.toLowerCase();
      // Roles and saved settings keep the stable UUID family; the selectable ID is readable.
      const familyId = `custom-${uuid}`;
      const entries = model.reasoningEfforts ? Object.entries(model.reasoningEfforts) : [];
      const efforts: [ReasoningEffort | undefined, string | null | undefined][] = entries.length
        ? (entries as [ReasoningEffort, string | null][])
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

function placeholder(identity: ModelIdentity): { id: string; value: number } | undefined {
  const match =
    typeof identity.placeholderId === 'string'
      ? /^MODEL_PLACEHOLDER_M(0|[1-9]\d*)$/.exec(identity.placeholderId)
      : undefined;
  const byName = match ? Number(match[1]) : undefined;
  const byValue = identity.placeholderValue === undefined ? undefined : identity.placeholderValue - 1000;
  if (identity.placeholderId !== undefined && byName === undefined) return undefined;
  if (byName === undefined && byValue === undefined) return undefined;
  const index = byName ?? byValue;
  // The existing allocator's native enum range is M0..M650 = 1000..1650.
  if (!Number.isInteger(index) || index < 0 || index > 650 || (byValue !== undefined && byValue !== index))
    return undefined;
  return { id: `MODEL_PLACEHOLDER_M${index}`, value: 1000 + index };
}

function upstreamInventory(upstream: Record<string, unknown>) {
  const ids = new Set<string>();
  const enums = new Set<string>();
  const labels = new Set<string>();
  for (const key of COLLECTIONS) {
    const collection = upstream[key];
    const entries = Array.isArray(collection)
      ? collection.map((entry) => [undefined, entry] as const)
      : object(collection)
        ? Object.entries(collection)
        : [];
    for (const [id, entry] of entries) {
      if (id) ids.add(id.replace(/^models\//, ''));
      if (!object(entry)) continue;
      for (const field of ['name', 'modelId', 'model_id']) {
        if (typeof entry[field] === 'string') ids.add((entry[field] as string).replace(/^models\//, ''));
      }
      if (typeof entry.displayName === 'string') labels.add(entry.displayName);
      if (typeof entry.model === 'string') enums.add(entry.model);
      if (typeof entry.model === 'number' && Number.isInteger(entry.model))
        enums.add(`MODEL_PLACEHOLDER_M${entry.model - 1000}`);
    }
  }
  for (const key of GROUP_COLLECTIONS) {
    const groups = upstream[key];
    if (!object(groups)) continue;
    for (const [id, entry] of Object.entries(groups)) {
      ids.add(id);
      if (object(entry) && typeof entry.displayName === 'string') labels.add(entry.displayName);
    }
  }
  return { ids, roleIds: new Set([...ids].map(nativeRoleCatalogId)), enums, labels };
}

function mimeTypes(model: ProviderModel): Record<string, boolean> {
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
export function buildProviderNativeCatalog(
  config: ProviderConfig,
  identities: ModelIdentity[],
  upstream: unknown = {},
): ProviderNativeCatalog {
  const native = object(upstream) ? structuredClone(upstream) : {};
  const inventory = upstreamInventory(native);
  const diagnostics: ProviderNativeCatalogDiagnostic[] = [];
  const variants: NativePublishedVariant[] = [];
  const routing = new Map<string, NativePublishedVariant>();
  const roles: OrchestratorRoleIds = { orchestrators: [], executors: [] };
  // Reserve every configured family's natural IDs and stable aliases before publishing active models.
  // Disabled records keep their namespace, and two efforts in one family may share a native role ID.
  const configuredFamilies = Object.values(config.providers).flatMap((provider) => provider.models.map((model) => {
    const modelRecordId = model.recordId.toLowerCase();
    const familyId = `custom-${modelRecordId}`;
    const efforts = model.reasoningEfforts ? Object.keys(model.reasoningEfforts) : [];
    const suffixes = efforts.length ? efforts.map((effort) => `-${effort}`) : [''];
    let readable = readableFamilyId(model);
    if (suffixes.some((suffix) => isNativeOrchestratorId(`${readable}${suffix}`))) readable = `custom-${readable}`;
    return { modelRecordId, familyId, readable, suffixes };
  })).sort((a, b) => a.familyId.localeCompare(b.familyId));
  const namespaceOwners = new Map<string, Set<string>>();
  for (const { modelRecordId, familyId, readable, suffixes } of configuredFamilies) {
    // The bare token also reserves models/<token>, including the allocator's models/record-UUID alias.
    for (const base of [readable, familyId, `record-${modelRecordId}`]) {
      for (const id of [base, ...suffixes.map((suffix) => `${base}${suffix}`)]) {
        for (const token of [id, nativeRoleCatalogId(id)]) {
          const key = token.toLowerCase();
          const owners = namespaceOwners.get(key) ?? new Set<string>();
          owners.add(familyId);
          namespaceOwners.set(key, owners);
        }
      }
    }
  }
  const conflictingFamilies = new Set<string>();
  for (const owners of namespaceOwners.values()) {
    if (owners.size > 1) for (const familyId of owners) conflictingFamilies.add(familyId);
  }
  // Full UUID families already own their aliases. They cannot claim another record's UUID and do
  // not depend on provider keys, model ordering, enabled state, or a shortened UUID's uniqueness.
  const readableByModel = new Map(configuredFamilies.map(({ modelRecordId, familyId, readable }) => [
    modelRecordId, conflictingFamilies.has(familyId) ? familyId : readable,
  ]));
  const specs = enumerateNativeVariants(config)
    .sort((a, b) => a.familyId.localeCompare(b.familyId))
    .map((spec) => ({
      ...spec,
      catalogId: `${readableByModel.get(spec.modelRecordId)!}${spec.catalogId.slice(spec.familyId.length)}`,
    }));
  const diagnose = (spec: NativeVariantSpec, code: ProviderNativeCatalogDiagnostic['code'], message: string) => {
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
    } else if (!activeProvider(provider)) {
      diagnostics.push({ code: 'provider-unavailable', providerRecordId, message: 'Provider has no endpoint.' });
    } else {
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

  const identityNames = new Map<string, ModelIdentity[]>();
  const enumOwners = new Map<string, Set<string>>();
  for (const identity of identities) {
    const existing = identityNames.get(identity.name) ?? [];
    existing.push(identity);
    identityNames.set(identity.name, existing);
    const allocated = placeholder(identity);
    if (allocated) {
      const owners = enumOwners.get(allocated.id) ?? new Set<string>();
      owners.add(identity.name);
      enumOwners.set(allocated.id, owners);
    }
  }
  const specCounts = new Map<string, number>();
  for (const spec of specs) specCounts.set(spec.catalogId, (specCounts.get(spec.catalogId) ?? 0) + 1);
  const candidates: { spec: NativeVariantSpec; allocated: { id: string; value: number } }[] = [];
  for (const spec of specs) {
    const readableBase = readableByModel.get(spec.modelRecordId)!;
    if (
      inventory.ids.has(spec.familyId) ||
      inventory.ids.has(spec.catalogId) ||
      inventory.ids.has(readableBase) ||
      inventory.roleIds.has(nativeRoleCatalogId(spec.catalogId))
    ) {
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
  const families = new Map<string, NativeVariantSpec>();
  for (const { spec } of candidates) families.set(spec.familyId, spec);
  const counts = new Map<string, number>();
  const baseName = (spec: NativeVariantSpec) => spec.model.name || spec.model.id;
  for (const spec of families.values()) counts.set(baseName(spec), (counts.get(baseName(spec)) ?? 0) + 1);
  const familyLabels = new Map<string, string>();
  const usedLabels = new Set(inventory.labels);
  for (const spec of [...families.values()].sort((a, b) => a.familyId.localeCompare(b.familyId))) {
    const base = baseName(spec);
    let label = base;
    if (counts.get(base) > 1 || usedLabels.has(label))
      label = `${base} (${spec.provider.displayName || spec.providerId})`;
    if (usedLabels.has(label)) label = `${label} [${spec.modelRecordId}]`;
    let index = 2;
    const stem = label;
    while (usedLabels.has(label)) label = `${stem} #${index++}`;
    usedLabels.add(label);
    familyLabels.set(spec.familyId, label);
  }
  const roleOwners = new Map(candidates.map(({ spec }) => [nativeRoleCatalogId(spec.catalogId), spec.familyId]));
  const usedVariantLabels = new Set(inventory.labels);
  const entries: CatalogEntry[] = [];
  for (const { spec, allocated } of candidates) {
    const familyLabel = familyLabels.get(spec.familyId)!;
    let displayName = spec.effort === undefined ? familyLabel : `${familyLabel} (${effortLabel(spec.effort)})`;
    if (usedVariantLabels.has(displayName)) displayName = `${displayName} [${spec.catalogId}]`;
    while (usedVariantLabels.has(displayName)) displayName += ' #';
    usedVariantLabels.add(displayName);
    const variant: NativePublishedVariant = {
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
    // The native checkpoint override is the only way past the language server's
    // built-in 256k clamp, and it must be derived from the declared window alone:
    // a provider/name fallback here would publish an override for a model whose
    // real limit is unknown. Malformed hand-edited fields stay visible to
    // nativeCheckpointConfig so it fails closed instead of guessing.
    const checkpointModel: CustomModelConfig = {
      name: spec.model.name ?? spec.model.id,
      provider: spec.provider.api,
      externalModelName: spec.model.id,
      contextWindow: spec.model.contextWindow as number | undefined,
      maxOutputTokens: spec.model.maxTokens as number | undefined,
      compactionReasoningEffort: spec.model.compactionReasoningEffort as string | undefined,
      compactionThresholdPercent: spec.model.compactionThresholdPercent as number | undefined,
    };
    const checkpoint = nativeCheckpointConfig(checkpointModel, { explicitLimitsOnly: true });
    const modelExperiments = nativeModelExperiments(checkpointModel, { explicitLimitsOnly: true });
    // IDE 2.5.5 checks its own 50k threshold / 40k reserve before it reads the
    // override, so a raised threshold needs the matching catalog floor.
    const advertisedMaxTokens =
      spec.model.contextWindow === undefined
        ? undefined
        : checkpoint?.tokenThreshold !== undefined &&
            checkpoint.maxTokenLimit !== undefined &&
            checkpoint.maxTokenLimit >= NATIVE_DEFAULT_CHECKPOINT_THRESHOLD
          ? Math.max(
              spec.model.contextWindow,
              NATIVE_DEFAULT_CHECKPOINT_THRESHOLD +
                Math.max(NATIVE_DEFAULT_CHECKPOINT_RESERVE, spec.model.maxTokens ?? 0),
            )
          : spec.model.contextWindow;
    entries.push({
      slug: spec.catalogId,
      mapEntry: {
        displayName,
        ...capabilities,
        recommended: true,
        ...(advertisedMaxTokens === undefined ? {} : { maxTokens: advertisedMaxTokens }),
        ...(spec.model.maxTokens === undefined ? {} : { maxOutputTokens: spec.model.maxTokens }),
        ...(modelExperiments === undefined ? {} : { modelExperiments }),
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
    // Native eligibility strips its effort pattern from the complete catalog ID, including
    // suffixes inside an upstream ID or a free-form effort. Retain only compatibility aliases
    // that cannot give another native or custom model the opted-in role.
    const readableBase = readableByModel.get(spec.modelRecordId)!;
    const nativeRoleId = nativeRoleCatalogId(spec.catalogId);
    const roleIds = [...new Set([spec.familyId, readableBase, nativeRoleId])].filter(
      (id) =>
        id === nativeRoleId ||
        (!inventory.roleIds.has(id) && (!roleOwners.has(id) || roleOwners.get(id) === spec.familyId)),
    );
    if (spec.model.nativeRoles?.includes('orchestrator'))
      for (const id of roleIds) if (!roles.orchestrators.includes(id)) roles.orchestrators.push(id);
    if (spec.model.nativeRoles?.includes('executor'))
      for (const id of roleIds) if (!roles.executors.includes(id)) roles.executors.push(id);
  }

  const catalog = mergeCloudCodeCatalog(native, entries);
  const groups: Record<string, unknown> = {};
  for (const [familyId, spec] of families) {
    const members = variants.filter((entry) => entry.familyId === familyId);
    const levels = members.filter((entry) => entry.effort !== undefined);
    const requested = spec.model.defaultReasoningEffort;
    if (requested !== undefined && !levels.some((entry) => entry.effort === requested))
      diagnose(
        spec,
        'default-effort-unavailable',
        'Default effort is not published; the first available effort is used.',
      );
    if (!levels.length) continue;
    const selected = levels.find((entry) => entry.effort === requested) ?? levels[0];
    // Native clients join a group to its members by `${groupKey}-${thinkingSuffix}`.
    groups[readableByModel.get(spec.modelRecordId)!] = {
      displayName: familyLabels.get(familyId),
      supportedThinkingLevels: levels.map((entry) => ({
        thinkingSuffix: entry.effort!,
        thinkingDisplayName: effortLabel(entry.effort!),
      })),
      defaultThinkingSuffix: selected.effort,
    };
  }
  if (Object.keys(groups).length) {
    catalog.groupedModels = { ...(object(native.groupedModels) ? native.groupedModels : {}), ...groups };
    if (object(native.grouped_models)) catalog.grouped_models = { ...native.grouped_models, ...groups };
  }
  return { catalog, variants, routing, roles, diagnostics };
}

/** No prefixes, fuzzy labels, model defaults, or provider names participate in native routing. */
export function resolveProviderNativeVariant(
  result: Pick<ProviderNativeCatalog, 'routing'>,
  selector: unknown,
): NativePublishedVariant | undefined {
  if (typeof selector === 'string') return result.routing.get(selector);
  if (typeof selector === 'number' && Number.isSafeInteger(selector)) return result.routing.get(String(selector));
  return undefined;
}
