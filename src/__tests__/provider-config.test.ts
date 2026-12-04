import { describe, expect, it, vi } from 'vitest';
import {
  findProviderByRecordId,
  ModelTarget,
  normalizeProviderConfig,
  parseProviderConfig,
  PROVIDER_APIS,
  ProviderConfig,
  ProviderConfigError,
  redirectDeletedModelTargetsToDefault,
  resolveModelTarget,
  serializeProviderConfig,
  validateProviderConfig,
} from '../providerConfig';

const P1 = '10000000-0000-4000-8000-000000000001';
const P2 = '10000000-0000-4000-8000-000000000002';
const M1 = '20000000-0000-4000-8000-000000000001';
const M2 = '20000000-0000-4000-8000-000000000002';
const M3 = '20000000-0000-4000-8000-000000000003';
const G1 = '30000000-0000-4000-8000-000000000001';
const G2 = '30000000-0000-4000-8000-000000000002';
const target = (modelRecordId = M1, providerRecordId = P1, effort?: ModelTarget['effort']): ModelTarget => ({
  kind: 'model',
  providerRecordId,
  modelRecordId,
  ...(effort === undefined ? {} : { effort }),
});
function fixture(): ProviderConfig {
  return {
    schemaVersion: 1,
    providers: {
      custom: {
        recordId: P1,
        displayName: 'My Gateway',
        baseURL: 'https://gateway.example/v1',
        api: 'openai-completions',
        apiKeyEnv: 'GATEWAY_API_KEY',
        models: [
          {
            recordId: M1,
            id: 'same-upstream',
            name: 'Chat',
            contextWindow: 200000,
            maxTokens: 16000,
            input: ['text', 'image'],
            nativeRoles: ['orchestrator'],
          },
          { recordId: M2, id: 'same-upstream', name: 'Executor', maxTokens: 32000, nativeRoles: ['executor'] },
        ],
      },
      second: {
        recordId: P2,
        baseURL: 'http://localhost:8080/v1',
        api: 'openai-responses',
        models: [{ recordId: M3, id: 'local' }],
      },
    },
    routing: { defaultTarget: 'origin', rules: [] },
  };
}
function freeze<T>(value: T): T {
  if (value && typeof value === 'object') {
    Object.values(value).forEach(freeze);
    Object.freeze(value);
  }
  return value;
}

// Every fixture and parser input is synthetic. These tests never read or write user configuration.
describe('provider YAML core and stable identities', () => {
  it('defaults an empty providers map to origin without adding service records', () => {
    const result = parseProviderConfig('schemaVersion: 1\nproviders: {}\n');
    expect(result).toEqual({
      config: { schemaVersion: 1, providers: {}, routing: { defaultTarget: 'origin', rules: [] } },
      needsWriteback: true,
      diagnostics: [],
    });
    expect(parseProviderConfig(serializeProviderConfig(result.config)).needsWriteback).toBe(false);
  });

  it.each(PROVIDER_APIS)('requires and round-trips the explicit protocol %s', (api) => {
    const config = fixture();
    config.providers.custom.api = api;
    const result = parseProviderConfig(serializeProviderConfig(config));
    expect(result.config).toEqual(config);
    expect(result.needsWriteback).toBe(false);
  });

  it('generates missing provider/model UUIDs once and reports writeback without mutating the input', () => {
    const config = fixture();
    delete (config.providers.custom as Partial<typeof config.providers.custom>).recordId;
    delete (config.providers.custom.models[0] as Partial<(typeof config.providers.custom.models)[0]>).recordId;
    const before = structuredClone(config);
    const createRecordId = vi.fn().mockReturnValueOnce(G1).mockReturnValueOnce(G2);
    const result = normalizeProviderConfig(freeze(config), { createRecordId });
    expect(result.needsWriteback).toBe(true);
    expect(result.config.providers.custom.recordId).toBe(G1);
    expect(result.config.providers.custom.models[0].recordId).toBe(G2);
    expect(createRecordId).toHaveBeenCalledTimes(2);
    expect(config).toEqual(before);
    const again = normalizeProviderConfig(result.config, { createRecordId });
    expect(again.needsWriteback).toBe(false);
    expect(again.config).toEqual(result.config);
    expect(createRecordId).toHaveBeenCalledTimes(2);
  });

  it('uses real UUIDs by default but neither validation nor serialization allocates missing identities', () => {
    const value = {
      schemaVersion: 1,
      providers: { local: { api: 'openai-completions', baseURL: 'http://localhost:1234', models: [{ id: 'm' }] } },
    };
    const parsed = normalizeProviderConfig(value);
    expect(parsed.config.providers.local.recordId).toMatch(/^[a-f0-9-]{36}$/);
    expect(parsed.config.providers.local.models[0].recordId).not.toBe(parsed.config.providers.local.recordId);
    expect(validateProviderConfig(value)).toMatchObject({ valid: false, errors: [{ code: 'invalid-field' }] });
    expect(() => serializeProviderConfig(value as ProviderConfig)).toThrow(/record UUID/);
    expect(value.providers.local).not.toHaveProperty('recordId');
  });

  it.each(['provider-provider', 'model-model', 'provider-model', 'case-variant'])(
    'rejects duplicate UUIDs across the complete namespace (%s)',
    (mode) => {
      const config = fixture();
      if (mode === 'provider-provider') config.providers.second.recordId = P1;
      if (mode === 'model-model') config.providers.second.models[0].recordId = M1;
      if (mode === 'provider-model') config.providers.custom.models[0].recordId = P1;
      if (mode === 'case-variant') {
        config.providers.custom.recordId = 'abcdefab-0000-4000-8000-000000000001';
        config.providers.second.recordId = 'ABCDEFAB-0000-4000-8000-000000000001';
      }
      const createRecordId = vi.fn();
      expect(() => normalizeProviderConfig(config, { createRecordId })).toThrow(/Duplicate record UUID/);
      expect(createRecordId).not.toHaveBeenCalled();
      expect(validateProviderConfig(config)).toMatchObject({ valid: false, errors: [{ code: 'duplicate-record-id' }] });
    },
  );

  it('reserves all supplied UUIDs before generating and refuses generator collisions without retrying', () => {
    const config = fixture();
    delete (config.providers.custom as Partial<typeof config.providers.custom>).recordId;
    const createRecordId = vi.fn(() => M3);
    expect(() => normalizeProviderConfig(config, { createRecordId })).toThrow(/collides/);
    expect(createRecordId).toHaveBeenCalledTimes(1);
    expect(config.providers.custom).not.toHaveProperty('recordId');
  });

  it('allows duplicate upstream IDs and keeps references stable through provider and upstream ID edits', () => {
    const config = fixture();
    const renamed = config.providers.custom;
    delete config.providers.custom;
    config.providers.renamed = renamed;
    renamed.displayName = 'New display';
    renamed.models[0].id = 'renamed-upstream';
    const result = normalizeProviderConfig(config);
    expect(result.needsWriteback).toBe(false);
    expect(findProviderByRecordId(result.config, P1)?.providerId).toBe('renamed');
    expect(resolveModelTarget(result.config, target())).toMatchObject({
      ok: true,
      providerId: 'renamed',
      model: { recordId: M1, id: 'renamed-upstream', maxTokens: 16000 },
    });
    expect(resolveModelTarget(result.config, target(M2))).toMatchObject({
      ok: true,
      model: { recordId: M2, id: 'same-upstream', maxTokens: 32000 },
    });
  });

  it('preserves unknown non-fallback data and returns independent snapshots from frozen inputs', () => {
    const config = fixture();
    config.extension = { future: ['value', null, 17, true] };
    config.providers.custom.compat = { thinkingFormat: 'deepseek', nested: { extension: true } };
    config.providers.custom.headers = { 'X-Client': 'synthetic-client' };
    config.providers.custom.models[0].extraBody = { temperature: 0.7 };
    config.routing.extension = { label: 'routing' };
    config.routing.rules = [
      { sourceModel: 'native-model', target: { ...target(), extension: 'target' }, extension: 'rule' },
    ];
    const input = freeze(config);
    const result = normalizeProviderConfig(input);
    expect(result.config).toEqual(input);
    expect(result.config).not.toBe(input);
    expect(result.config.providers.custom.models[0]).not.toBe(input.providers.custom.models[0]);
    const serialized = serializeProviderConfig(input);
    expect(parseProviderConfig(serialized).config).toEqual(input);
    expect(input.providers.custom.models[0].extraBody).toEqual({ temperature: 0.7 });
    (result.config.extension as { future: unknown[] }).future.push('changed');
    expect(config.extension).toEqual({ future: ['value', null, 17, true] });
  });

  it('round-trips the catalog capability hint pre-filled by discovery', () => {
    // Discovery stores the endpoint's reasoning advertisement; it is not a reasoning-effort selector.
    const config = fixture();
    config.providers.custom.models[1].supportsThinking = true;
    const parsed = parseProviderConfig(serializeProviderConfig(config));
    expect(parsed.config.providers.custom.models[1]).toMatchObject({ supportsThinking: true, maxTokens: 32000 });
    expect(parsed.config.providers.custom.models[1].reasoningEfforts).toBeUndefined();
    expect(parsed.needsWriteback).toBe(false);
    expect(parsed.diagnostics).toEqual([]);
  });

  it('keeps the descendant native policy absent by default and round-trips an explicit target', () => {
    const omitted = normalizeProviderConfig(fixture());
    expect(omitted.config.routing).toEqual({ defaultTarget: 'origin', rules: [] });
    expect(omitted.needsWriteback).toBe(false);
    expect(serializeProviderConfig(omitted.config)).not.toContain('descendantNativeTarget');
    const config = fixture();
    config.routing.descendantNativeTarget = target(M2, P1);
    const parsed = parseProviderConfig(serializeProviderConfig(config));
    expect(parsed.config.routing.descendantNativeTarget).toEqual(target(M2, P1));
    expect(parsed.needsWriteback).toBe(false);
    expect(parsed.diagnostics).toEqual([]);
    expect(serializeProviderConfig(parsed.config)).toContain('descendantNativeTarget');
  });

  it('rejects an invalid descendant native policy and reports a dangling target without invalidating the file', () => {
    for (const value of ['default', { kind: 'origin' }, { kind: 'model', providerRecordId: P1, modelRecordId: 'nope' }]) {
      const config = fixture();
      (config.routing as unknown as Record<string, unknown>).descendantNativeTarget = value;
      expect(() => normalizeProviderConfig(config)).toThrow(ProviderConfigError);
    }
    const dangling = fixture();
    dangling.routing.descendantNativeTarget = target('20000000-0000-4000-8000-000000000009', P1);
    expect(validateProviderConfig(dangling).valid).toBe(true);
    expect(normalizeProviderConfig(dangling).diagnostics).toMatchObject([
      { code: 'missing-model', path: 'routing.descendantNativeTarget' },
    ]);
  });

  it('permits an empty provider as editable, explicitly unserviceable configuration', () => {
    const config = fixture();
    config.providers.custom.models = [];
    const result = normalizeProviderConfig(config);
    expect(result.diagnostics).toMatchObject([{ code: 'provider-empty', providerRecordId: P1 }]);
    expect(validateProviderConfig(config).valid).toBe(true);
    expect(parseProviderConfig(serializeProviderConfig(config)).config.providers.custom.models).toEqual([]);
  });

  it.each([
    (c: any) => {
      c.schemaVersion = 2;
    },
    (c: any) => {
      c.providers = [];
    },
    (c: any) => {
      c.providers.custom.models = {};
    },
    (c: any) => {
      c.providers.custom.recordId = 'not-a-uuid';
    },
    (c: any) => {
      c.providers.custom.api = 'openai';
    },
    (c: any) => {
      delete c.providers.custom.api;
    },
    (c: any) => {
      c.providers.custom.baseURL = 'file:///tmp/test';
    },
    (c: any) => {
      c.providers.custom.enabled = 'true';
    },
    (c: any) => {
      c.providers.custom.apiKeyEnv = '${KEY}';
    },
    (c: any) => {
      c.providers.custom.models[0].id = '';
    },
    (c: any) => {
      c.providers.custom.models[0].contextWindow = 0;
    },
    (c: any) => {
      c.providers.custom.models[0].maxTokens = 1.5;
    },
    (c: any) => {
      c.providers.custom.models[0].input = ['audio'];
    },
    (c: any) => {
      c.providers.custom.models[0].input = ['text', 'text'];
    },
    (c: any) => {
      c.providers.custom.models[0].nativeRoles = ['planner'];
    },
    (c: any) => {
      c.providers.custom.models[0].nativeRoles = ['executor', 'executor'];
    },
    (c: any) => {
      c.routing.defaultTarget = 'default';
    },
    (c: any) => {
      c.routing.defaultTarget = { kind: 'model', providerRecordId: P1 };
    },
    (c: any) => {
      c.routing.rules = [{ sourceModel: 'native', target: 'origin', enabled: false }];
    },
    (c: any) => {
      c.routing.rules = [{ sourceModel: 'native-*', target: 'origin' }];
    },
  ])('rejects invalid schema or known fields (%#)', (change) => {
    const config = fixture();
    change(config);
    expect(() => normalizeProviderConfig(config)).toThrow(ProviderConfigError);
    expect(validateProviderConfig(config).valid).toBe(false);
  });

  it('normalizes exact native sources and rejects duplicates after removing one models/ prefix', () => {
    const config = fixture();
    config.routing.rules = [{ sourceModel: ' models/native-model ', target: 'default' }];
    expect(normalizeProviderConfig(config)).toMatchObject({
      needsWriteback: true,
      config: { routing: { rules: [{ sourceModel: 'native-model', target: 'default' }] } },
    });
    config.routing.rules.push({ sourceModel: 'native-model', target: 'origin' });
    expect(() => normalizeProviderConfig(config)).toThrow(/Duplicate native/);
  });
});

describe('reasoning efforts and routing diagnostics', () => {
  it('round-trips DSH effort wire mappings, including null off, without default inheritance', () => {
    const config = fixture();
    const model = config.providers.custom.models[0];
    model.reasoningEfforts = { off: null, high: 'vendor-high', max: 'ultra' };
    model.defaultReasoningEffort = 'high';
    config.routing.defaultTarget = target(M1, P1, 'off');
    const result = parseProviderConfig(serializeProviderConfig(config));
    expect(result.diagnostics).toEqual([]);
    expect(result.config.providers.custom.models[0].reasoningEfforts).toEqual(model.reasoningEfforts);
    expect(resolveModelTarget(result.config, target(M1, P1, 'max'))).toMatchObject({ ok: true, effort: 'max' });
    expect(resolveModelTarget(result.config, target())).toMatchObject({
      ok: false,
      diagnostic: { code: 'effort-required' },
    });
  });

  it.each([true, ['low', 'high'], { HIGH: 'max' }, { 'a b': 'max' }, { high: 4 }, { '': 'max' }])(
    'rejects invalid DSH effort declarations (%j)',
    (reasoningEfforts) => {
      const config = fixture();
      config.providers.custom.models[0].reasoningEfforts = reasoningEfforts as any;
      expect(() => normalizeProviderConfig(config)).toThrow(ProviderConfigError);
    },
  );

  it('accepts user-defined effort keys and empty wire values', () => {
    const config = fixture();
    config.providers.custom.models[0].reasoningEfforts = { fast: 'low', deep: 'high', off: null, plain: '' };
    const result = normalizeProviderConfig(config);
    expect(result.config.providers.custom.models[0].reasoningEfforts)
      .toEqual({ fast: 'low', deep: 'high', off: null, plain: '' });
  });

  it('does not reject deleted efforts or silently select a replacement/default', () => {
    const config = fixture();
    config.providers.custom.models[0].reasoningEfforts = { low: 'low' };
    config.providers.custom.models[0].defaultReasoningEffort = 'high';
    config.routing.defaultTarget = target(M1, P1, 'high');
    config.routing.rules = [
      { sourceModel: 'native-default', target: 'default' },
      { sourceModel: 'native-explicit', target: target(M1, P1, 'high') },
    ];
    const result = parseProviderConfig(serializeProviderConfig(config));
    expect(validateProviderConfig(result.config).valid).toBe(true);
    expect(result.config).toEqual(config);
    expect(result.diagnostics.map((issue) => issue.code)).toEqual([
      'default-effort-unavailable',
      'effort-unavailable',
      'effort-unavailable',
      'effort-unavailable',
    ]);
    expect(resolveModelTarget(result.config, target(M1, P1, 'high'))).toMatchObject({
      ok: false,
      diagnostic: { code: 'effort-unavailable' },
    });
  });

  it.each(['provider', 'model', 'disabled-provider', 'disabled-model', 'cross-provider'])(
    'loads an unavailable %s target and reports a diagnostic instead of rejecting YAML',
    (state) => {
      const config = fixture();
      config.routing.defaultTarget = target();
      config.routing.rules = [{ sourceModel: 'native', target: 'default' }];
      if (state === 'provider') delete config.providers.custom;
      if (state === 'model') config.providers.custom.models.shift();
      if (state === 'disabled-provider') config.providers.custom.enabled = false;
      if (state === 'disabled-model') config.providers.custom.models[0].enabled = false;
      if (state === 'cross-provider') config.providers.second.models.push(config.providers.custom.models.shift()!);
      const expected =
        state === 'provider'
          ? 'missing-provider'
          : state === 'disabled-provider'
            ? 'provider-disabled'
            : state === 'disabled-model'
              ? 'model-disabled'
              : 'missing-model';
      const result = parseProviderConfig(serializeProviderConfig(config));
      expect(result.diagnostics.map((item) => item.code)).toEqual([expected, expected]);
      expect(result.config.routing.defaultTarget).toEqual(target());
      expect(validateProviderConfig(result.config).valid).toBe(true);
      expect(resolveModelTarget(result.config, target())).toMatchObject({ ok: false, diagnostic: { code: expected } });
    },
  );

  it('a default rule follows the latest global target while an explicit rule stays fixed', () => {
    const config = fixture();
    config.routing.defaultTarget = target();
    config.routing.rules = [
      { sourceModel: 'native-default', target: 'default' },
      { sourceModel: 'native-explicit', target: target(M2) },
    ];
    const next = normalizeProviderConfig(config).config;
    next.routing.defaultTarget = target(M3, P2);
    expect(next.routing.rules[0].target).toBe('default');
    expect(next.routing.rules[1].target).toEqual(target(M2));
    expect(resolveModelTarget(next, next.routing.defaultTarget)).toMatchObject({ ok: true, model: { recordId: M3 } });
  });

  it('resets only deleted-model rules to default, preserving the global target and frozen input', () => {
    const config = fixture();
    config.routing.defaultTarget = target();
    config.routing.rules = [
      { sourceModel: 'one', target: target(), extension: true },
      { sourceModel: 'two', target: target(M2) },
      { sourceModel: 'origin', target: 'origin' },
      { sourceModel: 'default', target: 'default' },
    ];
    const result = redirectDeletedModelTargetsToDefault(freeze(config), P1, M1);
    expect(result.routing.rules.map((rule) => rule.target)).toEqual(['default', target(M2), 'origin', 'default']);
    expect(result.routing.rules[0].extension).toBe(true);
    expect(result.routing.defaultTarget).toEqual(target());
    expect(config.routing.rules[0].target).toEqual(target());
    const deletedProvider = redirectDeletedModelTargetsToDefault(result, P1);
    expect(deletedProvider.routing.rules.map((rule) => rule.target)).toEqual([
      'default',
      'default',
      'origin',
      'default',
    ]);
    expect(deletedProvider.routing.defaultTarget).toEqual(target());
  });
});

describe('safe YAML handling and removal of fallback chains', () => {
  it.each([
    'schemaVersion: 1\nschemaVersion: 1\nproviders: {}',
    'schemaVersion: 1\nproviders: {}\nproviders: {}',
    'schemaVersion: 1\nproviders: {}\nmetadata: {a: 1, a: 2}',
    'schemaVersion: 1\nproviders: {}\nmetadata: {1: one, "1": two}',
    'schemaVersion: 1\nproviders: {}\nmetadata: {[a, b]: complex-key}',
    'schemaVersion: 1\nproviders: {}\n---\nschemaVersion: 1',
    'schemaVersion: [',
    'schemaVersion: 1\nproviders: {}\nmetadata: !unrecognized value',
  ])('rejects duplicate keys, unsupported tags or malformed YAML (%#)', (yaml) => {
    expect(() => parseProviderConfig(yaml)).toThrow(ProviderConfigError);
  });

  it('rejects alias expansion bombs and recursive aliases while permitting bounded metadata aliases', () => {
    const bomb =
      'schemaVersion: 1\nproviders: {}\na: &a [x, x, x, x, x, x, x, x, x, x]\nb: &b [*a, *a, *a, *a, *a, *a, *a, *a, *a, *a]\nc: &c [*b, *b, *b, *b, *b, *b, *b, *b, *b, *b]\nd: [*c, *c, *c, *c, *c, *c, *c, *c, *c, *c]\n';
    expect(() => parseProviderConfig(bomb)).toThrow(/aliased/);
    expect(() => parseProviderConfig('schemaVersion: 1\nproviders: {}\na: &a [*a]')).toThrow(/Recursive/);
    const parsed = parseProviderConfig('schemaVersion: 1\nproviders: {}\na: &a {label: safe}\nb: *a');
    expect(parsed.config.a).toEqual({ label: 'safe' });
    expect(parsed.config.a).not.toBe(parsed.config.b);
    expect(serializeProviderConfig(parsed.config)).not.toContain('&a');
  });

  it.each(['__proto__', 'constructor', 'prototype'])('rejects unsafe object keys at any depth (%s)', (key) => {
    const config = fixture();
    config.extension = JSON.parse(`{"nested":{"${key}":{"polluted":true}}}`);
    expect(() => normalizeProviderConfig(config)).toThrow(/Unsafe object key/);
    expect(() => parseProviderConfig(`schemaVersion: 1\nproviders: {}\n${key}: {polluted: true}`)).toThrow(
      /Unsafe object key/,
    );
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it.each(['fallbackModels', 'fallbackModel', 'fallbackChain', 'fallback', 'allowedFallbackModels'])(
    'refuses retired fallback configuration instead of preserving an active chain (%s)',
    (field) => {
      const config = fixture();
      for (const owner of [config, config.providers.custom, config.providers.custom.models[0], { compat: {} }]) {
        const value = structuredClone(config);
        if (owner === config) value[field] = [];
        else if (owner === config.providers.custom) value.providers.custom[field] = [];
        else if (owner === config.providers.custom.models[0]) value.providers.custom.models[0][field] = [];
        else value.providers.custom.compat = { [field]: [] };
        expect(() => normalizeProviderConfig(value)).toThrow(/fallback has been removed/);
        expect(validateProviderConfig(value)).toMatchObject({
          valid: false,
          errors: [{ code: 'unsupported-fallback' }],
        });
      }
    },
  );

  it('does not mistake an editable provider ID for a retired configuration field', () => {
    const config = fixture();
    config.providers['fallback-provider'] = config.providers.custom;
    delete config.providers.custom;
    expect(normalizeProviderConfig(config).config.providers['fallback-provider'].recordId).toBe(P1);
  });

  it.each(['apiKey', 'accessToken', 'refreshToken', 'clientSecret', 'Authorization', 'X-API-Key', 'Cookie'])(
    'rejects known credential fields and headers without echoing their values (%s)',
    (field) => {
      const config = fixture();
      config.providers.custom.headers = { [field]: 'synthetic-secret-do-not-echo' };
      try {
        normalizeProviderConfig(config);
        expect.unreachable();
      } catch (error) {
        expect(error).toBeInstanceOf(ProviderConfigError);
        expect((error as ProviderConfigError).issues[0].code).toBe('secret-field');
        expect(String(error)).not.toContain('synthetic-secret-do-not-echo');
      }
    },
  );

  it.each(['https://user:synthetic-secret@gateway.example/v1', 'https://gateway.example/v1?api_key=synthetic-secret'])(
    'rejects credentials embedded in the endpoint (%#)',
    (baseURL) => {
      const config = fixture();
      config.providers.custom.baseURL = baseURL;
      expect(() => normalizeProviderConfig(config)).toThrow(/without embedded credentials/);
    },
  );

  it('rejects cycles, non-JSON data and non-finite YAML values', () => {
    const config = fixture();
    config.extension = config;
    expect(() => normalizeProviderConfig(config)).toThrow(/Recursive/);
    expect(() => normalizeProviderConfig({ ...fixture(), extension: new Date() })).toThrow(/plain YAML/);
    const sparse = fixture();
    sparse.providers.custom.models = new Array(1);
    expect(() => normalizeProviderConfig(sparse)).toThrow(/JSON-compatible/);
    expect(() => parseProviderConfig('schemaVersion: 1\nproviders: {}\nmetadata: .nan')).toThrow(/finite/);
  });
});
