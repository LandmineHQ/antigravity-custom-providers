import { createHash } from 'node:crypto';

export interface CatalogIdentity {
  name: string;
  externalModelName?: string;
  displayName?: string;
}
const slugPart = (value: string) =>
  value
    .replace(/^models\//, '')
    .replace(/[^a-zA-Z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .toLowerCase();
export function legacyModelSlug(model: CatalogIdentity): string {
  return 'custom-' + slugPart(model.externalModelName || model.name);
}
/** An always-available routing alias tied to the saved model, including its effort settings. */
export function localModelSlug(model: CatalogIdentity): string {
  return `custom-${slugPart(model.name)}-${createHash('sha256').update(model.name).digest('hex').slice(0, 12)}`;
}
export function catalogModelSlug(model: CatalogIdentity, models: CatalogIdentity[]): string {
  const legacy = legacyModelSlug(model);
  return models.filter((item) => legacyModelSlug(item) === legacy).length === 1 &&
    !models.some((item) => item.name !== model.name && localModelSlug(item) === legacy)
    ? legacy
    : localModelSlug(model);
}
export function matchesModelSlug(model: CatalogIdentity, value: string, models: CatalogIdentity[]): boolean {
  const id = value.replace(/^models\//, '');
  return id === localModelSlug(model) || id === catalogModelSlug(model, models);
}

export function fallbackModelDisplayName(model: CatalogIdentity): string {
  const display = typeof model.displayName === 'string' ? model.displayName.trim() : '';
  if (display) return display;
  const external = typeof model.externalModelName === 'string' ? model.externalModelName.trim() : '';
  if (external) return external;
  return (
    String(model.name || '')
      .replace(/^models\//, '')
      .trim() || String(model.name || '')
  );
}

/** The native IDE resolves sorted options by label, so display labels must also be unique. */
export function catalogDisplayNames(models: CatalogIdentity[], upstream: unknown = {}): Map<string, string> {
  const used = new Set<string>();
  if (upstream && typeof upstream === 'object') {
    for (const key of ['models', 'availableModels', 'available_models']) {
      const collection = (upstream as Record<string, unknown>)[key];
      if (!collection || typeof collection !== 'object') continue;
      for (const entry of Object.values(collection)) {
        if (typeof entry?.displayName === 'string') used.add(entry.displayName);
      }
    }
  }
  const counts = new Map<string, number>();
  for (const model of models) {
    const label = fallbackModelDisplayName(model);
    counts.set(label, (counts.get(label) || 0) + 1);
  }
  const labels = new Map<string, string>();
  for (const model of [...models].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
    const base = fallbackModelDisplayName(model);
    let label = base;
    if (counts.get(base)! > 1 || used.has(label)) label = `${base} (${model.name.replace(/^models\//, '')})`;
    let suffix = 2;
    while (used.has(label)) label = `${base} (${model.name.replace(/^models\//, '')} #${suffix++})`;
    used.add(label);
    labels.set(model.name, label);
  }
  return labels;
}

export interface CatalogEntry {
  slug: string;
  mapEntry: Record<string, unknown>;
  listEntry: Record<string, unknown>;
}

export type NativeModelRole = 'orchestrator' | 'executor';

export interface OrchestratorRoleIds {
  orchestrators: string[];
  executors: string[];
}

/** Desktop 2.39 role menus strip this suffix from the complete published modelId. */
export function nativeRoleCatalogId(catalogId: string): string {
  return catalogId.replace(/-(low|medium|high|xhigh|max)$/, '');
}

/**
 * Experiment flag that moves the language server's Mendel source from Cloud Code
 * (`/v1internal:listExperiments`, which this proxy can modify) to the AICode gateway
 * (which it cannot reach). Only the value of this one flag is normalized.
 */
const AICODE_MENDEL_FLAG = 'use-aicode-mendel';
const ORCHESTRATOR_SELECTION_FLAG = 'enable-orchestrator-model-selection';

/**
 * Ensure `enable-orchestrator-model-selection` stays enabled when pinning Cloud Code Mendel
 * so Antigravity 2.40+ keeps rendering the Orchestrator Settings UI.
 */
function ensureOrchestratorSelectionFlag(flags: unknown[]): unknown[] {
  const index = flags.findIndex(
    (entry) => Boolean(entry) && typeof entry === 'object' && !Array.isArray(entry) &&
      (entry as Record<string, unknown>).name === ORCHESTRATOR_SELECTION_FLAG,
  );
  if (index < 0) return [...flags, { name: ORCHESTRATOR_SELECTION_FLAG, boolValue: true }];
  const flag = flags[index] as Record<string, unknown>;
  const key = (['boolValue', 'bool_value', 'stringValue', 'string_value'] as const)
    .find((name) => typeof flag[name] === 'boolean' || typeof flag[name] === 'string');
  if (!key) return flags;
  const textual = typeof flag[key] === 'string';
  const enabled = textual ? String(flag[key]).trim().toLowerCase() === 'true' : flag[key] === true;
  if (enabled) return flags;
  return flags.map((entry, at) => (at === index ? { ...flag, [key]: textual ? 'true' : true } : entry));
}

/**
 * Force `use-aicode-mendel` to false when it is present in boolean or boolean-string form.
 * Returns the rewired flag list and whether the routing was actually pinned.
 */
function pinCloudCodeMendelSource(flags: unknown[]): { flags: unknown[]; pinned: boolean } {
  const index = flags.findIndex(
    (entry) => Boolean(entry) && typeof entry === 'object' && !Array.isArray(entry) &&
      (entry as Record<string, unknown>).name === AICODE_MENDEL_FLAG,
  );
  if (index < 0) return { flags, pinned: false };
  const flag = flags[index] as Record<string, unknown>;
  if (typeof flag.boolValue === 'boolean') {
    if (!flag.boolValue) return { flags, pinned: true };
    return { flags: flags.map((entry, at) => (at === index ? { ...flag, boolValue: false } : entry)), pinned: true };
  }
  if (typeof flag.bool_value === 'boolean') {
    if (!flag.bool_value) return { flags, pinned: true };
    return { flags: flags.map((entry, at) => (at === index ? { ...flag, bool_value: false } : entry)), pinned: true };
  }
  const stringKey = typeof flag.stringValue === 'string'
    ? 'stringValue'
    : typeof flag.string_value === 'string' ? 'string_value' : null;
  if (!stringKey) return { flags, pinned: false };
  const value = String(flag[stringKey]).trim().toLowerCase();
  if (value === 'false') return { flags, pinned: true };
  if (value !== 'true') return { flags, pinned: false };
  return { flags: flags.map((entry, at) => (at === index ? { ...flag, [stringKey]: 'false' } : entry)), pinned: true };
}

/**
 * Append opted-in custom catalog IDs to the `orchestrator-model-roles` flag in a
 * Cloud Code `ListExperimentsResponse` without touching any other flag or order.
 *
 * The AICode Mendel switch is pinned to Cloud Code only when custom roles are actually
 * added, so the remote frontend keeps receiving the merged roles through GetMendelFlags.
 */
export function mergeOrchestratorModelRoles(
  upstream: unknown,
  roles: OrchestratorRoleIds,
): { changed: boolean; payload: unknown; routingPinned?: boolean } {
  if (!roles.orchestrators.length && !roles.executors.length) return { changed: false, payload: upstream };
  if (!upstream || typeof upstream !== 'object' || Array.isArray(upstream)) {
    return { changed: false, payload: upstream };
  }
  const root = upstream as Record<string, unknown>;
  if (!Array.isArray(root.flags)) return { changed: false, payload: upstream };

  const flagIndex = root.flags.findIndex(
    (entry) =>
      Boolean(entry) &&
      typeof entry === 'object' &&
      !Array.isArray(entry) &&
      (entry as Record<string, unknown>).name === 'orchestrator-model-roles',
  );
  if (flagIndex < 0) return { changed: false, payload: upstream };

  const flag = root.flags[flagIndex] as Record<string, unknown>;
  const valueKey =
    typeof flag.stringValue === 'string'
      ? 'stringValue'
      : typeof flag.string_value === 'string'
        ? 'string_value'
        : null;
  if (!valueKey) return { changed: false, payload: upstream };

  let decoded: unknown;
  try {
    decoded = JSON.parse(flag[valueKey] as string);
  } catch {
    return { changed: false, payload: upstream };
  }
  if (!decoded || typeof decoded !== 'object' || Array.isArray(decoded)) {
    return { changed: false, payload: upstream };
  }
  const roleMap = decoded as Record<string, unknown>;
  if (!Array.isArray(roleMap.orchestrators) || !roleMap.orchestrators.every((id) => typeof id === 'string') ||
      !Array.isArray(roleMap.executors) || !roleMap.executors.every((id) => typeof id === 'string')) {
    return { changed: false, payload: upstream };
  }

  const appendUnique = (existing: string[], additions: string[]) => {
    const seen = new Set(existing);
    const next = [...existing];
    let added = false;
    for (const id of additions) {
      if (!id || seen.has(id)) continue;
      seen.add(id);
      next.push(id);
      added = true;
    }
    return { next, added };
  };

  const orchestrators = appendUnique(roleMap.orchestrators, roles.orchestrators);
  const executors = appendUnique(roleMap.executors, roles.executors);
  if (!orchestrators.added && !executors.added) return { changed: false, payload: upstream };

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
  const finalFlags = routing.pinned ? ensureOrchestratorSelectionFlag(routing.flags) : routing.flags;
  return {
    changed: true,
    routingPinned: routing.pinned,
    payload: { ...root, flags: finalFlags },
  };
}

/** Preserve native metadata while advertising only configured custom models in every response shape. */
export function mergeCloudCodeCatalog(upstream: unknown, entries: CatalogEntry[]): Record<string, unknown> {
  const result: Record<string, unknown> =
    upstream && typeof upstream === 'object' && !Array.isArray(upstream)
      ? { ...(upstream as Record<string, unknown>) }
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
    } else if (value && typeof value === 'object') {
      result[key] = {
        ...(value as Record<string, unknown>),
        ...Object.fromEntries(entries.map((entry) => [entry.slug, { ...entry.mapEntry }])),
      };
      merged = true;
    }
  }
  if (!merged) result.models = Object.fromEntries(entries.map((entry) => [entry.slug, { ...entry.mapEntry }]));
  if (!entries.length) return result;

  const ids = [...new Set(entries.map((entry) => entry.slug))];
  const sorts = Array.isArray(result.agentModelSorts) ? result.agentModelSorts : [];
  let attached = false;
  result.agentModelSorts = sorts.map((sort) => {
    if (!sort || typeof sort !== 'object' || !Array.isArray(sort.groups)) return sort;
    return {
      ...sort,
      groups: sort.groups.map((group: unknown) => {
        if (!group || typeof group !== 'object') return group;
        const original = group as Record<string, unknown>;
        if (!Array.isArray(original.modelIds)) return group;
        attached = true;
        return { ...original, modelIds: [...new Set([...original.modelIds, ...ids])] };
      }),
    };
  });
  if (!attached)
    (result.agentModelSorts as unknown[]).push({ displayName: 'Custom models', groups: [{ modelIds: ids }] });
  return result;
}
