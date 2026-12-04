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
      [family]: {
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
    expect((result.catalog.groupedModels as Record<string, unknown>)[family]).toMatchObject({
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
    const group = (result.catalog.groupedModels as Record<string, Record<string, unknown>>)[family];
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
    expect((result.catalog.groupedModels as Record<string, unknown>)[family]).toMatchObject({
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
    expect((result.catalog.grouped_models as Record<string, unknown>)[family]).toEqual(
      (result.catalog.groupedModels as Record<string, unknown>)[family],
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

  it.each(['model-key', 'family-key', 'snake-group-key', 'array-name', 'numeric-enum', 'named-enum'] as const)(
    'does not overwrite or reroute a native owner (%s)',
    (mode) => {
      const config = fixture();
      let upstream: Record<string, unknown> = {};
      if (mode === 'model-key') upstream = { models: { [`${visible}-low`]: { displayName: 'Official' } } };
      if (mode === 'family-key') upstream = { groupedModels: { [family]: { displayName: 'Official' } } };
      if (mode === 'snake-group-key') upstream = { grouped_models: { [family]: { displayName: 'Official' } } };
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
      if (mode === 'family-key')
        expect((result.catalog.groupedModels as Record<string, unknown>)[family]).toEqual({ displayName: 'Official' });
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
});
