import { describe, expect, it } from 'vitest';
import type { ModelIdentity } from '../modelIdentity';
import type { ProviderConfig } from '../providerConfig';
import {
  buildProviderNativeCatalog,
  enumerateNativeVariants,
  resolveProviderNativeVariant,
} from '../providerNativeCatalog';

const P1 = '10000000-0000-4000-8000-000000000001';
const P2 = '10000000-0000-4000-8000-000000000002';
const M1 = '20000000-0000-4000-8000-000000000001';
const M2 = '20000000-0000-4000-8000-000000000002';
const M3 = '20000000-0000-4000-8000-000000000003';
const family = `custom-${M1}`;
const visible = 'upstream-chat';

function fixture(): ProviderConfig {
  return {
    schemaVersion: 1,
    providers: {
      first: {
        recordId: P1,
        displayName: 'Gateway',
        baseURL: 'https://gateway.example/v1',
        api: 'openai-responses',
        models: [
          {
            recordId: M1,
            id: 'upstream-chat',
            name: 'Chat',
            contextWindow: 200000,
            maxTokens: 16000,
            input: ['text', 'image'],
            reasoningEfforts: { low: 'provider-low', high: 'provider-high' },
            defaultReasoningEffort: 'high',
            nativeRoles: ['orchestrator', 'executor'],
          },
        ],
      },
    },
    routing: { defaultTarget: 'origin', rules: [] },
  };
}

function identities(config: ProviderConfig): ModelIdentity[] {
  return enumerateNativeVariants(config).map((spec, index) => ({
    name: spec.identityName,
    // Deliberately unlike the family contract: the legacy allocator derives this from old slug rules.
    catalogId: `legacy-slug-${index}`,
    placeholderId: `MODEL_PLACEHOLDER_M${400 + index}`,
    placeholderValue: 1400 + index,
  }));
}
function freeze<T>(value: T): T {
  if (value && typeof value === 'object') {
    Object.values(value).forEach(freeze);
    Object.freeze(value);
  }
  return value;
}
function modelMap(result: ReturnType<typeof buildProviderNativeCatalog>) {
  return result.catalog.models as Record<string, Record<string, unknown>>;
}
function sortIds(result: ReturnType<typeof buildProviderNativeCatalog>): string[] {
  return (result.catalog.agentModelSorts as { groups: { modelIds: string[] }[] }[]).flatMap((sort) =>
    sort.groups.flatMap((group) => group.modelIds),
  );
}

// Synthetic snapshots and supplied enum identities only; never invoke the allocator or real RPC/storage.
describe('provider native effort catalog', () => {
  it('publishes the exact native family map and real variant model IDs, sorts, roles, and wire mapping', () => {
    const config = fixture();
    const result = buildProviderNativeCatalog(config, identities(config));
    expect(result.catalog.groupedModels).toEqual({
      [visible]: {
        displayName: 'Chat',
        supportedThinkingLevels: [
          { thinkingSuffix: 'low', thinkingDisplayName: 'Low' },
          { thinkingSuffix: 'high', thinkingDisplayName: 'High' },
        ],
        defaultThinkingSuffix: 'high',
      },
    });
    expect(Object.keys(modelMap(result))).toEqual([`${visible}-low`, `${visible}-high`]);
    expect(modelMap(result)[`${visible}-low`]).toMatchObject({
      displayName: 'Chat (Low)',
      model: 'MODEL_PLACEHOLDER_M400',
      maxTokens: 200000,
      maxOutputTokens: 16000,
      supportsImages: true,
      supportsThinking: true,
      supportsVideo: false,
      supportedMimeTypes: { 'image/png': true, 'text/plain': true },
    });
    expect(modelMap(result)).not.toHaveProperty(family);
    expect(modelMap(result)[`${visible}-low`]).not.toHaveProperty('isCustom');
    expect(sortIds(result)).toEqual([`${visible}-low`, `${visible}-high`]);
    expect(result.roles).toEqual({
      orchestrators: [family, visible],
      executors: [family, visible],
    });
    expect(result.variants.map((variant) => [variant.effort, variant.wireEffort])).toEqual([
      ['low', 'provider-low'],
      ['high', 'provider-high'],
    ]);
    expect(result.diagnostics).toEqual([]);
  });

  it('resolves every exact selector to the same allocated variant without fuzzy matches or default inheritance', () => {
    const config = fixture();
    const result = buildProviderNativeCatalog(config, identities(config));
    const variant = result.variants[0];
    for (const selector of [
      variant.catalogId,
      `models/${variant.catalogId}`,
      variant.identityName,
      variant.placeholderId,
      `models/${variant.placeholderId}`,
      variant.placeholderValue,
      String(variant.placeholderValue),
    ]) {
      expect(resolveProviderNativeVariant(result, selector)).toBe(variant);
    }
    expect(variant).toMatchObject({
      providerId: 'first',
      providerRecordId: P1,
      modelRecordId: M1,
      effort: 'low',
      wireEffort: 'provider-low',
      omitReasoningEffort: false,
    });
    for (const selector of [
      family,
      'Chat',
      'upstream-chat',
      'legacy-slug-0',
      `${family}-lo`,
      ` ${variant.catalogId}`,
      1400.5,
      null,
      {},
      undefined,
    ]) {
      expect(resolveProviderNativeVariant(result, selector)).toBeUndefined();
    }
  });

  it('keeps native and allocator identity names stable across provider rename, upstream edits, and UUID case', () => {
    const config = fixture();
    const original = enumerateNativeVariants(config);
    config.providers.renamed = config.providers.first;
    delete config.providers.first;
    config.providers.renamed.recordId = P1.toUpperCase();
    config.providers.renamed.models[0].recordId = M1.toUpperCase();
    config.providers.renamed.models[0].id = 'new-upstream-model';
    config.providers.renamed.models[0].name = 'New label';
    const edited = enumerateNativeVariants(config);
    expect(edited.map(({ identityName, familyId, catalogId }) => ({ identityName, familyId, catalogId }))).toEqual(
      original.map(({ identityName, familyId, catalogId }) => ({ identityName, familyId, catalogId })),
    );
    expect(edited[0].identityName).toBe(`models/record-${M1}-low`);
    const result = buildProviderNativeCatalog(
      config,
      original.map((entry, index) => ({
        name: entry.identityName,
        catalogId: 'ignored',
        placeholderId: `MODEL_PLACEHOLDER_M${400 + index}`,
      })),
    );
    expect(result.variants[0]).toMatchObject({ providerId: 'renamed', model: { id: 'new-upstream-model' } });
  });

  it('keeps duplicate upstream models distinct even in the same provider, with unique native labels', () => {
    const config = fixture();
    config.providers.first.models.push({ ...structuredClone(config.providers.first.models[0]), recordId: M2 });
    const result = buildProviderNativeCatalog(config, identities(config));
    expect(new Set(result.variants.map((variant) => variant.catalogId)).size).toBe(4);
    expect(new Set(result.variants.map((variant) => variant.displayName)).size).toBe(4);
    expect(new Set(result.variants.map((variant) => variant.placeholderValue)).size).toBe(4);
    expect(Object.keys(result.catalog.groupedModels as object)).toEqual([family, `custom-${M2}`]);
    for (const [base, modelRecordId] of [[family, M1], [`custom-${M2}`, M2]]) {
      const group = (
        result.catalog.groupedModels as Record<
          string,
          { supportedThinkingLevels: { thinkingSuffix: string }[]; defaultThinkingSuffix: string }
        >
      )[base];
      const members = group.supportedThinkingLevels.map(({ thinkingSuffix }) =>
        resolveProviderNativeVariant(result, `${base}-${thinkingSuffix}`),
      );
      expect(members.map((variant) => variant?.modelRecordId)).toEqual([modelRecordId, modelRecordId]);
      expect(members.map((variant) => variant?.effort)).toEqual(['low', 'high']);
      expect(resolveProviderNativeVariant(result, `${base}-${group.defaultThinkingSuffix}`)?.effort).toBe('high');
      expect(resolveProviderNativeVariant(result, `custom-${modelRecordId}-low`)).toBe(members[0]);
    }
  });

  it.each([false, undefined, {}] as const)('publishes one base model without invented effort for %j', (reasoning) => {
    const config = fixture();
    config.providers.first.models[0].reasoningEfforts = reasoning;
    delete config.providers.first.models[0].defaultReasoningEffort;
    const result = buildProviderNativeCatalog(config, identities(config));
    expect(Object.keys(modelMap(result))).toEqual([visible]);
    expect(result.variants[0]).toMatchObject({ identityName: `models/record-${M1}`, omitReasoningEffort: true });
    expect(result.variants[0]).not.toHaveProperty('effort');
    expect(result.variants[0]).not.toHaveProperty('wireEffort');
    expect(modelMap(result)[visible].supportsThinking).toBe(false);
    expect(result.catalog).not.toHaveProperty('groupedModels');
    expect(result.roles.orchestrators).toEqual([family, visible]);
  });

  it('retains off omission and minimal wire values and publishes both native roles for every declared effort', () => {
    const config = fixture();
    config.providers.first.models[0].reasoningEfforts = { off: null, minimal: 'tiny', max: 'extra-high' };
    config.providers.first.models[0].defaultReasoningEffort = 'minimal';
    const result = buildProviderNativeCatalog(config, identities(config));
    expect(result.variants[0]).toMatchObject({ effort: 'off', omitReasoningEffort: true });
    expect(result.variants[0]).not.toHaveProperty('wireEffort');
    expect(result.variants[1]).toMatchObject({ effort: 'minimal', wireEffort: 'tiny', omitReasoningEffort: false });
    expect(result.roles).toEqual({
      // off/minimal are not stripped by the native effort pattern, so their exact variant IDs join the list.
      orchestrators: [family, visible, `${visible}-off`, `${visible}-minimal`],
      executors: [family, visible, `${visible}-off`, `${visible}-minimal`],
    });
    expect(result.diagnostics).toEqual([]);
    expect((result.catalog.groupedModels as Record<string, unknown>)[visible]).toMatchObject({
      supportedThinkingLevels: [
        { thinkingSuffix: 'off', thinkingDisplayName: 'Off' },
        { thinkingSuffix: 'minimal', thinkingDisplayName: 'Minimal' },
        { thinkingSuffix: 'max', thinkingDisplayName: 'Max' },
      ],
      defaultThinkingSuffix: 'minimal',
    });
  });

  it('includes all seven configured efforts only in explicitly opted-in native roles', () => {
    const config = fixture();
    const model = config.providers.first.models[0];
    const efforts = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const;
    model.reasoningEfforts = { off: null, minimal: 'tiny', low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh', max: 'max' };
    for (const role of ['orchestrator', 'executor'] as const) {
      model.nativeRoles = [role];
      const result = buildProviderNativeCatalog(config, identities(config));
      expect(result.roles).toEqual({
        orchestrators: role === 'orchestrator' ? [family, visible, `${visible}-off`, `${visible}-minimal`] : [],
        executors: role === 'executor' ? [family, visible, `${visible}-off`, `${visible}-minimal`] : [],
      });
      expect(result.diagnostics).toEqual([]);
      expect(new Set(result.variants.map((variant) => variant.placeholderId)).size).toBe(efforts.length);
    }
    delete model.nativeRoles;
    const result = buildProviderNativeCatalog(config, identities(config));
    expect(result.roles).toEqual({ orchestrators: [], executors: [] });
    expect(result.variants.map((variant) => variant.effort)).toEqual(efforts);
  });

  it.each(['none', 'low', 'medium', 'high', 'xhigh', 'max', 'none-effort', 'medium-effort', 'max-effort'])(
    'keeps a model ID ending in -%s eligible without a declared effort',
    (suffix) => {
      const config = fixture();
      const model = config.providers.first.models[0];
      model.id = `worker-${suffix}`;
      model.reasoningEfforts = false;
      model.nativeRoles = ['executor'];
      delete model.defaultReasoningEffort;
      const result = buildProviderNativeCatalog(config, identities(config));
      expect(result.variants[0].catalogId).toBe(model.id);
      expect(result.roles).toEqual({ orchestrators: [], executors: [family, model.id, 'worker'] });
      expect(result.roles.executors).toContain(model.id.replace(/-(none|low|medium|high|xhigh|max)(?:-effort)?$/, ''));
      expect(resolveProviderNativeVariant(result, family)).toBe(result.variants[0]);
      expect(result.catalog).not.toHaveProperty('groupedModels');
    },
  );

  it('joins native metadata to readable variant IDs for free-form efforts and retains stable UUID routing', () => {
    const config = fixture();
    const model = config.providers.first.models[0];
    model.id = 'worker-high';
    model.reasoningEfforts = { 'budget-high': 'wire-budget', deep_scan2: 'wire-deep', low: 'wire-low' };
    model.defaultReasoningEffort = 'budget-high';
    model.nativeRoles = ['orchestrator'];
    const result = buildProviderNativeCatalog(config, identities(config));
    expect(result.catalog.groupedModels).toEqual({
      'worker-high': {
        displayName: 'Chat',
        supportedThinkingLevels: [
          { thinkingSuffix: 'budget-high', thinkingDisplayName: 'budget-high' },
          { thinkingSuffix: 'deep_scan2', thinkingDisplayName: 'deep_scan2' },
          { thinkingSuffix: 'low', thinkingDisplayName: 'Low' },
        ],
        defaultThinkingSuffix: 'budget-high',
      },
    });
    for (const [effort, wire] of Object.entries(model.reasoningEfforts)) {
      const catalogId = `${model.id}-${effort}`;
      const member = resolveProviderNativeVariant(result, catalogId);
      expect(modelMap(result)[catalogId]).toBeDefined();
      expect(member).toMatchObject({ familyId: family, modelRecordId: M1, effort, wireEffort: wire });
      expect(resolveProviderNativeVariant(result, `${family}-${effort}`)).toBe(member);
      expect(resolveProviderNativeVariant(result, `models/record-${M1}-${effort}`)).toBe(member);
      expect(result.roles.orchestrators).toContain(catalogId.replace(/-(none|low|medium|high|xhigh|max)(?:-effort)?$/, ''));
    }
    expect(result.roles).toEqual({
      orchestrators: [family, 'worker-high', 'worker-high-budget', 'worker-high-deep_scan2'],
      executors: [],
    });
    expect(result.diagnostics).toEqual([]);
  });

  it.each([
    { firstId: 'worker', secondId: 'worker-high', secondEfforts: false as const },
    { firstId: 'worker', secondId: 'worker-none', secondEfforts: false as const },
    { firstId: 'worker', secondId: 'worker-high-effort', secondEfforts: false as const },
    { firstId: 'worker-budget', secondId: 'worker', secondEfforts: { low: 'cheap', 'budget-high': 'deep' } },
  ])('keeps explicit roles isolated across normalized ID collisions ($firstId / $secondId)', ({ firstId, secondId, secondEfforts }) => {
    const config = fixture();
    const first = config.providers.first.models[0];
    first.id = firstId;
    first.reasoningEfforts = false;
    delete first.defaultReasoningEffort;
    const second = { ...structuredClone(first), recordId: M2, id: secondId, reasoningEfforts: secondEfforts };
    for (const reverse of [false, true]) {
      config.providers.first.models = reverse ? [second, first] : [first, second];
      for (const optedIn of [M1, M2]) {
        first.nativeRoles = first.recordId === optedIn ? ['orchestrator', 'executor'] : [];
        second.nativeRoles = second.recordId === optedIn ? ['orchestrator', 'executor'] : [];
        const result = buildProviderNativeCatalog(config, identities(config));
        expect(new Set(result.variants.map((variant) => variant.modelRecordId))).toEqual(new Set([M1, M2]));
        for (const role of ['orchestrators', 'executors'] as const) {
          const eligible = result.variants.filter((variant) =>
            result.roles[role].includes(variant.catalogId.replace(/-(none|low|medium|high|xhigh|max)(?:-effort)?$/, '')),
          );
          expect(new Set(eligible.map((variant) => variant.modelRecordId))).toEqual(new Set([optedIn]));
        }
        for (const variant of result.variants) {
          expect(resolveProviderNativeVariant(result, variant.identityName)).toBe(variant);
          const legacy = `custom-${variant.modelRecordId}${variant.effort === undefined ? '' : `-${variant.effort}`}`;
          expect(resolveProviderNativeVariant(result, legacy)).toBe(variant);
        }
      }
    }
  });

  it.each(['model-disabled', 'provider-disabled', 'provider-unavailable'] as const)(
    'keeps readable selectors stable when a conflicting record becomes %s or configuration is reordered',
    (mode) => {
      const config = fixture();
      const template = config.providers.first;
      const models = ['worker', 'worker-high', 'worker-high-p'].map((id, index) => ({
        ...structuredClone(template.models[0]),
        recordId: [M1, M2, M3][index],
        id,
        name: id,
        reasoningEfforts: false as const,
      }));
      for (const model of models) delete model.defaultReasoningEffort;
      config.providers = {
        blocking: { ...structuredClone(template), models: [models[0]] },
        p: { ...structuredClone(template), recordId: P2, models: models.slice(1) },
      };
      const allocated = identities(config);
      const original = buildProviderNativeCatalog(config, allocated);
      expect(original.variants.map(({ catalogId }) => catalogId)).toEqual([family, `custom-${M2}`, 'worker-high-p']);
      const selectors = original.variants.slice(1).map(({ catalogId, modelRecordId }) => ({ catalogId, modelRecordId }));
      for (const reordered of [false, true]) {
        const changed = structuredClone(config);
        if (mode === 'model-disabled') changed.providers.blocking.models[0].enabled = false;
        if (mode === 'provider-disabled') changed.providers.blocking.enabled = false;
        if (mode === 'provider-unavailable') changed.providers.blocking.baseURL = ' ';
        if (reordered) {
          changed.providers.p.models.reverse();
          changed.providers = { p: changed.providers.p, blocking: changed.providers.blocking };
        }
        const result = buildProviderNativeCatalog(changed, allocated);
        expect(result.variants.map(({ catalogId }) => catalogId)).toEqual(selectors.map(({ catalogId }) => catalogId));
        for (const { catalogId, modelRecordId } of selectors) {
          expect(resolveProviderNativeVariant(result, catalogId)?.modelRecordId).toBe(modelRecordId);
          expect(resolveProviderNativeVariant(result, `models/${catalogId}`)?.modelRecordId).toBe(modelRecordId);
        }
        expect(resolveProviderNativeVariant(result, family)).toBeUndefined();
      }
      config.providers = { p: config.providers.p, blocking: config.providers.blocking };
      config.providers.p.models.reverse();
      const reordered = buildProviderNativeCatalog(config, allocated);
      expect(reordered.catalog).toEqual(original.catalog);
      expect(reordered.roles).toEqual(original.roles);
      expect(reordered.variants.map(({ catalogId }) => catalogId)).toEqual(original.variants.map(({ catalogId }) => catalogId));
      const { blocking, p } = config.providers;
      config.providers = { renamed: p, blocking };
      expect(buildProviderNativeCatalog(config, allocated).catalog).toEqual(original.catalog);
    },
  );

  it('keeps old UUID selectors owned when another model uses one as its natural readable ID', () => {
    const config = fixture();
    const first = config.providers.first.models[0];
    first.id = 'worker';
    first.reasoningEfforts = false;
    delete first.defaultReasoningEffort;
    const second = { ...structuredClone(first), recordId: M2, id: 'worker-high' };
    config.providers.first.models.push(second);
    const original = buildProviderNativeCatalog(config, identities(config));
    const old = original.variants.find(({ modelRecordId }) => modelRecordId === M2)!;
    expect(old.catalogId).toBe(`custom-${M2}`);
    config.providers.first.models.unshift({ ...structuredClone(first), recordId: M3, id: old.catalogId });
    const result = buildProviderNativeCatalog(config, identities(config));
    expect(result.variants.map(({ catalogId }) => catalogId)).toEqual([family, `custom-${M2}`, `custom-${M3}`]);
    expect(resolveProviderNativeVariant(result, old.catalogId)?.modelRecordId).toBe(M2);
    expect(resolveProviderNativeVariant(result, `models/${old.catalogId}`)?.modelRecordId).toBe(M2);
  });

  it.each(['base', 'variant', 'allocator'] as const)(
    'reserves disabled records and their %s aliases from another readable family',
    (mode) => {
      const config = fixture();
      const first = config.providers.first.models[0];
      first.enabled = false;
      const second = {
        ...structuredClone(first),
        recordId: M2,
        id: mode === 'base' ? family : mode === 'variant' ? `${family}-low` : `record-${M1}-low`,
        reasoningEfforts: false as const,
        enabled: true,
      };
      delete second.defaultReasoningEffort;
      config.providers.first.models.unshift(second);
      const result = buildProviderNativeCatalog(config, identities(config));
      expect(result.variants.map(({ catalogId }) => catalogId)).toEqual([`custom-${M2}`]);
      expect(resolveProviderNativeVariant(result, second.id)).toBeUndefined();
      expect(resolveProviderNativeVariant(result, `models/${second.id}`)).toBeUndefined();
      expect(resolveProviderNativeVariant(result, `custom-${M2}`)?.modelRecordId).toBe(M2);
    },
  );

  it('keeps overlapping effort norms within one family readable with every group member intact', () => {
    const config = fixture();
    const model = config.providers.first.models[0];
    model.reasoningEfforts = { budget: 'wire-budget', 'budget-high': 'wire-deep', low: 'wire-low', high: 'wire-high' };
    const result = buildProviderNativeCatalog(config, identities(config));
    expect(result.variants.map(({ catalogId }) => catalogId)).toEqual([
      `${visible}-budget`, `${visible}-budget-high`, `${visible}-low`, `${visible}-high`,
    ]);
    expect(Object.keys(result.catalog.groupedModels as object)).toEqual([visible]);
    expect((result.catalog.groupedModels as Record<string, unknown>)[visible]).toMatchObject({
      supportedThinkingLevels: ['budget', 'budget-high', 'low', 'high'].map((thinkingSuffix) => ({ thinkingSuffix })),
      defaultThinkingSuffix: 'high',
    });
    expect(result.roles).toEqual({
      orchestrators: [family, visible, `${visible}-budget`],
      executors: [family, visible, `${visible}-budget`],
    });
    for (const variant of result.variants)
      expect(resolveProviderNativeVariant(result, `${family}-${variant.effort}`)).toBe(variant);
    expect(result.diagnostics).toEqual([]);
  });

  it.each(['worker', 'worker-low'])('skips a custom worker-high when native ID %s owns its normalized role ID', (nativeId) => {
    const config = fixture();
    const model = config.providers.first.models[0];
    model.id = 'worker-high';
    model.reasoningEfforts = false;
    delete model.defaultReasoningEffort;
    const upstream = { models: { [nativeId]: { displayName: 'Official', model: 'MODEL_PLACEHOLDER_M1' } } };
    const result = buildProviderNativeCatalog(config, identities(config), upstream);
    expect(result.variants).toEqual([]);
    expect(result.roles).toEqual({ orchestrators: [], executors: [] });
    expect(result.catalog).toEqual(upstream);
    expect(result.diagnostics).toEqual([expect.objectContaining({ code: 'native-id-collision' })]);
  });

  it('omits a compatibility base role alias when it would opt in an unrelated native model', () => {
    const config = fixture();
    const model = config.providers.first.models[0];
    model.id = 'worker';
    model.reasoningEfforts = { 'budget-high': 'deep' };
    model.defaultReasoningEffort = 'budget-high';
    const upstream = { models: { worker: { displayName: 'Official', model: 'MODEL_PLACEHOLDER_M1' } } };
    // A different native map key can still carry the overlapping native modelId.
    const result = buildProviderNativeCatalog(config, identities(config), {
      models: { official: { ...upstream.models.worker, modelId: 'worker-low' } },
    });
    expect(result.variants).toHaveLength(1);
    expect(result.roles).toEqual({ orchestrators: [family, 'worker-budget'], executors: [family, 'worker-budget'] });
    expect(result.roles.orchestrators).not.toContain('worker');
    expect(resolveProviderNativeVariant(result, `${family}-budget-high`)).toBe(result.variants[0]);
  });

  it('isolates a readable normalized ID from another record UUID role alias', () => {
    const config = fixture();
    const optedIn = config.providers.first.models[0];
    optedIn.reasoningEfforts = false;
    delete optedIn.defaultReasoningEffort;
    config.providers.first.models.push({
      ...structuredClone(optedIn),
      recordId: M2,
      id: `${family}-high`,
      nativeRoles: [],
    });
    const result = buildProviderNativeCatalog(config, identities(config));
    expect(result.variants.map(({ catalogId }) => catalogId)).toEqual([family, `custom-${M2}`]);
    expect(result.roles).toEqual({ orchestrators: [family], executors: [family] });
    expect(resolveProviderNativeVariant(result, family)?.modelRecordId).toBe(M1);
    for (const role of ['orchestrators', 'executors'] as const) {
      const eligible = result.variants.filter((variant) =>
        result.roles[role].includes(variant.catalogId.replace(/-(none|low|medium|high|xhigh|max)(?:-effort)?$/, '')),
      );
      expect(eligible.map((variant) => variant.modelRecordId)).toEqual([M1]);
    }
  });

  it('accepts the legacy empty off mapping as omission and preserves a nonempty off wire value', () => {
    const config = fixture();
    config.providers.first.models[0].reasoningEfforts = { off: '' };
    const omitted = buildProviderNativeCatalog(config, identities(config));
    expect(omitted.variants[0].omitReasoningEffort).toBe(true);
    config.providers.first.models[0].reasoningEfforts = { off: 'none' };
    const mapped = buildProviderNativeCatalog(config, identities(config));
    expect(mapped.variants[0]).toMatchObject({ effort: 'off', wireEffort: 'none', omitReasoningEffort: false });
  });

  it('diagnoses an unavailable default and selects the first published declared effort without adding capabilities', () => {
    const config = fixture();
    config.providers.first.models[0].reasoningEfforts = { high: 'expensive', low: 'cheap' };
    config.providers.first.models[0].defaultReasoningEffort = 'medium';
    const result = buildProviderNativeCatalog(config, identities(config));
    const group = (result.catalog.groupedModels as Record<string, Record<string, unknown>>)[visible];
    expect(group.defaultThinkingSuffix).toBe('high');
    expect(group.supportedThinkingLevels).toEqual([
      { thinkingSuffix: 'high', thinkingDisplayName: 'High' },
      { thinkingSuffix: 'low', thinkingDisplayName: 'Low' },
    ]);
    expect(result.diagnostics).toEqual([expect.objectContaining({ code: 'default-effort-unavailable' })]);
  });

  it('publishes only allocated variants and removes missing defaults from family metadata and roles', () => {
    const config = fixture();
    const allocated = identities(config).slice(0, 1);
    const result = buildProviderNativeCatalog(config, allocated);
    expect(Object.keys(modelMap(result))).toEqual([`${visible}-low`]);
    expect(result.variants).toHaveLength(1);
    expect(sortIds(result)).toEqual([`${visible}-low`]);
    expect(result.roles.executors).toEqual([family, visible]);
    expect(resolveProviderNativeVariant(result, `${visible}-high`)).toBeUndefined();
    expect((result.catalog.groupedModels as Record<string, unknown>)[visible]).toMatchObject({
      supportedThinkingLevels: [{ thinkingSuffix: 'low', thinkingDisplayName: 'Low' }],
      defaultThinkingSuffix: 'low',
    });
    expect(result.diagnostics.map(({ code }) => code)).toEqual(['identity-unavailable', 'default-effort-unavailable']);
  });

  it.each(['missing', 'invalid-enum', 'inconsistent-value', 'duplicate-name', 'duplicate-placeholder'] as const)(
    'rejects ambiguous or unavailable identities (%s)',
    (mode) => {
      const config = fixture();
      let allocated = identities(config);
      if (mode === 'missing') allocated = [];
      if (mode === 'invalid-enum') allocated[0].placeholderId = 'MODEL_PLACEHOLDER_M651';
      if (mode === 'inconsistent-value') allocated[0].placeholderValue = 1000;
      if (mode === 'duplicate-name') allocated.push({ ...allocated[0] });
      if (mode === 'duplicate-placeholder')
        allocated[1] = {
          ...allocated[1],
          placeholderId: allocated[0].placeholderId,
          placeholderValue: allocated[0].placeholderValue,
        };
      const result = buildProviderNativeCatalog(config, allocated);
      expect(resolveProviderNativeVariant(result, `${visible}-low`)).toBeUndefined();
      expect(
        result.diagnostics.some(({ code }) => code === 'identity-unavailable' || code === 'identity-collision'),
      ).toBe(true);
      if (mode === 'missing' || mode === 'duplicate-placeholder') {
        expect(result.variants).toEqual([]);
        expect(result.catalog).not.toHaveProperty('agentModelSorts');
        expect(result.catalog).not.toHaveProperty('groupedModels');
      }
    },
  );

  it('accepts a valid numeric-only allocation without using the allocator catalog slug', () => {
    const config = fixture();
    const allocated = identities(config).map((entry) => {
      const copy = { ...entry };
      delete copy.placeholderId;
      return copy;
    });
    const result = buildProviderNativeCatalog(config, allocated);
    expect(modelMap(result)[`${visible}-low`].model).toBe('MODEL_PLACEHOLDER_M400');
    expect(resolveProviderNativeVariant(result, 1400)?.catalogId).toBe(`${visible}-low`);
  });

  it('filters disabled models, disabled providers, unavailable endpoints, and empty providers before allocation', () => {
    const config = fixture();
    config.providers.first.models[0].enabled = false;
    config.providers.empty = {
      recordId: P2,
      api: 'google-generative-ai',
      baseURL: 'https://example.invalid',
      models: [],
    };
    expect(enumerateNativeVariants(config)).toEqual([]);
    const result = buildProviderNativeCatalog(config, []);
    expect(result.variants).toEqual([]);
    expect(result.diagnostics.map(({ code }) => code)).toEqual(['model-disabled', 'provider-empty']);
    config.providers.first.models[0].enabled = true;
    config.providers.first.enabled = false;
    expect(enumerateNativeVariants(config)).toEqual([]);
    expect(buildProviderNativeCatalog(config, []).diagnostics.some(({ code }) => code === 'provider-disabled')).toBe(
      true,
    );
    config.providers.first.enabled = true;
    config.providers.first.baseURL = '   ';
    expect(enumerateNativeVariants(config)).toEqual([]);
    expect(buildProviderNativeCatalog(config, []).diagnostics.some(({ code }) => code === 'provider-unavailable')).toBe(
      true,
    );
  });

  it('preserves native models, sorts, group metadata, aliases, and unknown fields without mutating inputs', () => {
    const config = freeze(fixture());
    const allocated = freeze(identities(config));
    const upstream = freeze({
      models: { native: { model: 'MODEL_PLACEHOLDER_M1', displayName: 'Native', quotaInfo: { remaining: 42 } } },
      availableModels: [{ name: 'models/native', displayName: 'Native', extra: true }],
      groupedModels: { native: { displayName: 'Native', privateMetadata: ['keep'] } },
      grouped_models: { legacy: { displayName: 'Legacy', privateMetadata: { keep: true } } },
      agentModelSorts: [
        { displayName: 'Native sort', private: 4, groups: [{ label: 'Native', modelIds: ['native'] }] },
      ],
      defaultAgentModelId: 'native',
      futureMetadata: { nested: ['original'] },
    });
    const before = structuredClone({ config, allocated, upstream });
    const result = buildProviderNativeCatalog(config, allocated, upstream);
    expect(modelMap(result).native).toEqual(upstream.models.native);
    expect(result.catalog).toMatchObject({ defaultAgentModelId: 'native', futureMetadata: upstream.futureMetadata });
    expect((result.catalog.groupedModels as Record<string, unknown>).native).toEqual(upstream.groupedModels.native);
    expect((result.catalog.grouped_models as Record<string, unknown>).legacy).toEqual(upstream.grouped_models.legacy);
    expect((result.catalog.grouped_models as Record<string, unknown>)[visible]).toEqual(
      (result.catalog.groupedModels as Record<string, unknown>)[visible],
    );
    expect(sortIds(result)).toEqual(['native', `${visible}-low`, `${visible}-high`]);
    expect((result.catalog.agentModelSorts as { private: number }[])[0].private).toBe(4);
    expect(result.catalog.availableModels).toEqual([
      expect.objectContaining({ name: `models/${visible}-low`, inputTokenLimit: 200000, outputTokenLimit: 16000 }),
      expect.objectContaining({ name: `models/${visible}-high` }),
      upstream.availableModels[0],
    ]);
    (result.catalog.futureMetadata as { nested: string[] }).nested.push('result only');
    result.variants[0].model.name = 'result only';
    expect({ config, allocated, upstream }).toEqual(before);
  });

  it.each(['gemini-pro-coordinator', 'gemini-pro-orchestrator', 'gemini-pro-orchestrator-fast', 'gemini-flash-worker-agy'])(
    'keeps the reserved upstream ID %s out of native coordinator rows',
    (upstreamId) => {
      const config = fixture();
      const model = config.providers.first.models[0];
      model.id = upstreamId;
      const result = buildProviderNativeCatalog(config, identities(config));
      const base = `custom-${upstreamId}`;
      expect(Object.keys(modelMap(result))).toEqual([`${base}-low`, `${base}-high`]);
      expect(Object.keys(result.catalog.groupedModels as object)).toEqual([base]);
      for (const variant of result.variants) {
        const id = variant.catalogId;
        expect(
          id === 'gemini-pro-coordinator' ||
            id === 'gemini-pro-orchestrator' ||
            id.startsWith('gemini-pro-orchestrator-') ||
            id === 'gemini-flash-worker-agy',
        ).toBe(false);
        expect(resolveProviderNativeVariant(result, `${family}-${variant.effort}`)).toBe(variant);
        expect(variant.model.id).toBe(upstreamId);
      }
      expect(result.roles).toEqual({ orchestrators: [family, base], executors: [family, base] });
    },
  );

  it.each([
    { upstreamId: 'gemini-pro', effort: 'orchestrator' },
    { upstreamId: 'gemini-pro', effort: 'orchestrator-fast' },
    { upstreamId: 'gemini', effort: 'pro-coordinator' },
    { upstreamId: 'gemini-flash', effort: 'worker-agy' },
  ])('keeps free-form effort $effort from turning $upstreamId into a native coordinator row', ({ upstreamId, effort }) => {
    const config = fixture();
    const model = config.providers.first.models[0];
    model.id = upstreamId;
    model.reasoningEfforts = { [effort]: 'wire', low: 'cheap' };
    model.defaultReasoningEffort = effort;
    const result = buildProviderNativeCatalog(config, identities(config));
    const base = `custom-${upstreamId}`;
    expect(Object.keys(result.catalog.groupedModels as object)).toEqual([base]);
    expect(Object.keys(modelMap(result))).toEqual([`${base}-${effort}`, `${base}-low`]);
    for (const variant of result.variants) {
      const id = variant.catalogId;
      expect(
        id === 'gemini-pro-coordinator' ||
          id === 'gemini-pro-orchestrator' ||
          id.startsWith('gemini-pro-orchestrator-') ||
          id === 'gemini-flash-worker-agy',
      ).toBe(false);
      expect(resolveProviderNativeVariant(result, `${family}-${variant.effort}`)).toBe(variant);
    }
  });

  it.each([false, true])('preserves UUID routing when a readable model ID equals another record legacy selector (reverse=%s)', (reverse) => {
    const config = fixture();
    const first = config.providers.first.models[0];
    const second = { ...structuredClone(first), recordId: M2, id: `${family}-low`, reasoningEfforts: false as const };
    delete second.defaultReasoningEffort;
    config.providers.first.models = reverse ? [second, first] : [first, second];
    const result = buildProviderNativeCatalog(config, identities(config));
    expect(result.variants.find((variant) => variant.modelRecordId === M2)?.catalogId).not.toBe(`${family}-low`);
    for (const variant of result.variants) {
      const legacy = `custom-${variant.modelRecordId}${variant.effort === undefined ? '' : `-${variant.effort}`}`;
      expect(resolveProviderNativeVariant(result, legacy)).toBe(variant);
      expect(resolveProviderNativeVariant(result, variant.catalogId)).toBe(variant);
    }
  });

  it.each(['model-key', 'family-key', 'snake-group-key', 'readable-group-key', 'readable-snake-group-key', 'readable-base', 'array-name', 'numeric-enum', 'named-enum'] as const)(
    'does not overwrite or reroute a native owner (%s)',
    (mode) => {
      const config = fixture();
      let upstream: Record<string, unknown> = {};
      if (mode === 'model-key') upstream = { models: { [`${visible}-low`]: { displayName: 'Official' } } };
      if (mode === 'family-key') upstream = { groupedModels: { [family]: { displayName: 'Official' } } };
      if (mode === 'snake-group-key') upstream = { grouped_models: { [family]: { displayName: 'Official' } } };
      if (mode === 'readable-group-key') upstream = { groupedModels: { [visible]: { displayName: 'Official' } } };
      if (mode === 'readable-snake-group-key') upstream = { grouped_models: { [visible]: { displayName: 'Official' } } };
      if (mode === 'readable-base') upstream = { models: { [visible]: { displayName: 'Official' } } };
      if (mode === 'array-name') upstream = { available_models: [{ name: `models/${visible}-low`, original: true }] };
      if (mode === 'numeric-enum') upstream = { models: { official: { model: 1400 } } };
      if (mode === 'named-enum') upstream = { models: { official: { model: 'MODEL_PLACEHOLDER_M400' } } };
      const original = structuredClone(upstream);
      const result = buildProviderNativeCatalog(config, identities(config), upstream);
      expect(resolveProviderNativeVariant(result, `${visible}-low`)).toBeUndefined();
      expect(resolveProviderNativeVariant(result, 1400)).toBeUndefined();
      expect(
        result.diagnostics.some(({ code }) => code === 'native-id-collision' || code === 'identity-collision'),
      ).toBe(true);
      expect(upstream).toEqual(original);
      if (mode === 'model-key') expect(modelMap(result)[`${visible}-low`]).toEqual({ displayName: 'Official' });
      if (mode === 'family-key' || mode === 'readable-group-key')
        expect(result.catalog.groupedModels).toEqual(upstream.groupedModels);
      if (mode === 'snake-group-key' || mode === 'readable-snake-group-key')
        expect(result.catalog.grouped_models).toEqual(upstream.grouped_models);
      if (mode === 'readable-base') expect(modelMap(result)[visible]).toEqual({ displayName: 'Official' });
      if (mode === 'array-name') expect(result.catalog.available_models).toContainEqual(original.available_models[0]);
    },
  );

  it('advertises only declared input/limits and never guesses capabilities from the upstream name', () => {
    const config = fixture();
    const model = config.providers.first.models[0];
    model.id = 'claude-gemini-vision-thinking';
    const visible = model.id;
    model.reasoningEfforts = false;
    delete model.defaultReasoningEffort;
    delete model.contextWindow;
    delete model.maxTokens;
    delete model.input;
    delete model.nativeRoles;
    let result = buildProviderNativeCatalog(config, identities(config));
    const entry = modelMap(result)[visible];
    expect(entry).toMatchObject({
      supportsThinking: false,
      supportsImages: false,
      supportedMimeTypes: { 'text/plain': true },
    });
    expect(entry).not.toHaveProperty('maxTokens');
    expect(entry).not.toHaveProperty('maxOutputTokens');
    expect(entry.supportedMimeTypes).not.toHaveProperty('image/png');
    expect(result.roles).toEqual({ orchestrators: [], executors: [] });
    model.input = ['image'];
    result = buildProviderNativeCatalog(config, identities(config));
    expect(modelMap(result)[visible].supportedMimeTypes).toEqual({
      'image/png': true,
      'image/jpeg': true,
      'image/webp': true,
      'image/gif': true,
    });
    model.input = [];
    result = buildProviderNativeCatalog(config, identities(config));
    expect(modelMap(result)[visible].supportedMimeTypes).toEqual({});
  });

  describe('native checkpoint override', () => {
    const checkpointOf = (entry: Record<string, unknown>) =>
      JSON.parse(
        ((entry.modelExperiments as { experiments: Record<string, { stringValue: string }> }).experiments
          .CASCADE_USE_EXPERIMENT_CHECKPOINTER).stringValue,
      );
    function longContext(limits: Record<string, unknown> = {}): ProviderConfig {
      const config = fixture();
      const model = config.providers.first.models[0];
      delete model.reasoningEfforts;
      delete model.defaultReasoningEffort;
      Object.assign(model, { contextWindow: 1000000, maxTokens: 128000 }, limits);
      return config;
    }

    it('publishes the declared 1M input budget that the language server would otherwise clamp to 256k', () => {
      const config = longContext();
      const result = buildProviderNativeCatalog(config, identities(config), { models: {}, availableModels: [] });
      const entry = modelMap(result)[visible];
      // The raw catalog keeps the declared window; the override must raise the
      // checkpoint limit the IDE reads for both the usage readout and compaction.
      expect(entry).toMatchObject({ maxTokens: 1000000, maxOutputTokens: 128000 });
      expect(checkpointOf(entry)).toEqual({ maxTokenLimit: 870976 });
      expect(
        (result.catalog.availableModels as Record<string, unknown>[]).find((item) => item.name === `models/${visible}`),
      ).toMatchObject({ inputTokenLimit: 1000000, outputTokenLimit: 128000 });
    });

    it.each(['low', 'high', 'max'])('keeps the summary route on every effort variant (%s)', (effort) => {
      const config = longContext({ reasoningEfforts: { [effort]: effort } });
      const result = buildProviderNativeCatalog(config, identities(config));
      expect(checkpointOf(modelMap(result)[`${visible}-${effort}`])).toEqual({ maxTokenLimit: 870976 });
    });

    it('routes the summary to the planner model when a compaction effort is configured', () => {
      const config = longContext({ compactionReasoningEffort: 'low' });
      const result = buildProviderNativeCatalog(config, identities(config));
      expect(checkpointOf(modelMap(result)[visible])).toEqual({
        useLastPlannerModel: true, maxOutputTokens: 8192, maxTokenLimit: 870976,
      });
    });

    it('reserves the native 40k default instead of inventing an output limit', () => {
      const config = longContext();
      delete config.providers.first.models[0].maxTokens;
      const result = buildProviderNativeCatalog(config, identities(config));
      const entry = modelMap(result)[visible];
      expect(entry).not.toHaveProperty('maxOutputTokens');
      expect(checkpointOf(entry)).toEqual({ maxTokenLimit: 958976 });
    });

    it('omits the override when the built-in checkpoint limit already exceeds the input budget', () => {
      const config = fixture();
      const result = buildProviderNativeCatalog(config, identities(config));
      for (const id of Object.keys(modelMap(result)))
        expect(modelMap(result)[id]).not.toHaveProperty('modelExperiments');
    });

    it('keeps the 50k compatibility floor paired with a percentage threshold', () => {
      const config = fixture();
      const model = config.providers.first.models[0];
      model.contextWindow = 85000;
      model.maxTokens = 8192;
      model.compactionThresholdPercent = 80;
      const result = buildProviderNativeCatalog(config, identities(config), { models: {}, availableModels: [] });
      const entry = modelMap(result)[`${visible}-low`];
      expect(entry).toMatchObject({ maxTokens: 90000, maxOutputTokens: 8192 });
      expect(checkpointOf(entry)).toEqual({ tokenThreshold: 68000, maxTokenLimit: 75784 });
      expect(
        (result.catalog.availableModels as Record<string, unknown>[]).find((item) => item.name === `models/${visible}-low`),
      ).toMatchObject({ inputTokenLimit: 85000 });
    });

    it('does not mutate the configuration it derives the override from', () => {
      const config = freeze(longContext({ compactionThresholdPercent: 80 }));
      const snapshot = structuredClone(config);
      const result = buildProviderNativeCatalog(config, identities(longContext()));
      expect(checkpointOf(modelMap(result)[visible])).toEqual({ maxTokenLimit: 870976, tokenThreshold: 800000 });
      expect(config).toEqual(snapshot);
    });

    it.each([
      { contextWindow: '1000000' },
      { maxTokens: 0 },
      { maxTokens: 1000000 },
      { compactionThresholdPercent: 9 },
      { compactionThresholdPercent: 91 },
    ])('refuses to publish an override from malformed limits: %j', (invalid) => {
      const config = fixture();
      const model = config.providers.first.models[0] as unknown as Record<string, unknown>;
      Object.assign(model, { contextWindow: 1000000, maxTokens: 128000 }, invalid);
      const result = buildProviderNativeCatalog(config, identities(config));
      for (const id of Object.keys(modelMap(result)))
        expect(modelMap(result)[id]).not.toHaveProperty('modelExperiments');
    });
  });
});
