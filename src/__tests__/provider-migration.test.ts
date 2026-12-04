import { describe, expect, it, vi } from 'vitest';
import type { ModelEntry } from '../modelStore';
import {
  normalizeProviderConfig,
  resolveModelTarget,
  serializeProviderConfig,
  validateProviderConfig,
} from '../providerConfig';
import { buildLegacyMigrationPreview, redactMigrationPreview } from '../providerMigration';

function legacy(overrides: Partial<ModelEntry> = {}): ModelEntry {
  return {
    name: 'models/local-chat',
    provider: 'custom',
    apiFormat: 'openai',
    apiUrl: 'https://gateway.example/v1/chat/completions',
    apiKey: 'synthetic-api-secret',
    externalModelName: 'upstream-chat',
    displayName: 'Friendly Chat',
    enabled: true,
    contextWindow: 160000,
    maxOutputTokens: 12000,
    supportsVision: false,
    ...overrides,
  };
}
function ids() {
  let sequence = 1;
  return () => `40000000-0000-4000-8000-${String(sequence++).padStart(12, '0')}`;
}
function plan(models: ModelEntry[], redirects?: Parameters<typeof buildLegacyMigrationPreview>[1]) {
  return buildLegacyMigrationPreview(models, redirects, { createRecordId: ids() });
}
function first(preview: ReturnType<typeof plan>) {
  const provider = Object.values(preview.config.providers)[0];
  return { provider, model: provider.models[0] };
}
function freeze<T>(value: T): T {
  if (value && typeof value === 'object') {
    Object.values(value).forEach(freeze);
    Object.freeze(value);
  }
  return value;
}

describe('legacy provider migration preview', () => {
  it('returns an empty origin configuration without allocating IDs or writing anything', () => {
    const createRecordId = vi.fn();
    expect(buildLegacyMigrationPreview([], undefined, { createRecordId })).toEqual({
      config: { schemaVersion: 1, providers: {}, routing: { defaultTarget: 'origin', rules: [] } },
      legacyIdentities: [],
      secrets: [],
      warnings: [],
    });
    expect(createRecordId).not.toHaveBeenCalled();
  });

  it('groups exactly matching connections and unordered headers while preserving duplicate upstream records', () => {
    const preview = plan([
      legacy({ name: 'models/one', customHeaders: { 'X-First': 'one', 'X-Second': 'two' } }),
      legacy({
        name: 'models/two',
        apiUrl: 'https://gateway.example/v1',
        displayName: 'Executor',
        maxOutputTokens: 24000,
        nativeRoles: ['executor'],
        enabled: false,
        customHeaders: { 'X-Second': 'two', 'X-First': 'one' },
      }),
    ]);
    const providers = Object.values(preview.config.providers);
    expect(providers).toHaveLength(1);
    expect(providers[0].models.map((entry) => entry.id)).toEqual(['upstream-chat', 'upstream-chat']);
    expect(new Set(providers[0].models.map((entry) => entry.recordId)).size).toBe(2);
    expect(providers[0].models[1]).toMatchObject({
      name: 'Executor',
      maxTokens: 24000,
      nativeRoles: ['executor'],
      enabled: false,
    });
    expect(preview.secrets).toEqual([
      {
        providerRecordId: providers[0].recordId,
        apiKey: 'synthetic-api-secret',
        headers: { 'X-First': 'one', 'X-Second': 'two' },
      },
    ]);
    expect(preview.legacyIdentities.map((identity) => identity.legacyName)).toEqual(['models/one', 'models/two']);
    expect(validateProviderConfig(preview.config).valid).toBe(true);
  });

  it.each([
    { apiUrl: 'https://different.example/v1/chat/completions' },
    { apiKey: 'different-synthetic-secret' },
    { apiFormat: 'anthropic' },
    { customHeaders: { 'X-Key': 'different-value' } },
    { apiKeyEnv: 'OTHER_ENV_KEY' },
  ])('does not merge a connection with different endpoint/protocol/key/headers/env (%j)', (change) => {
    const preview = plan([legacy({ name: 'models/one' }), legacy({ name: 'models/two', ...change })]);
    expect(Object.keys(preview.config.providers)).toEqual(['custom', 'custom-2']);
    expect(preview.secrets).toHaveLength(2);
  });

  it('treats the old empty/none API key sentinel as the same unauthenticated connection', () => {
    const preview = plan([legacy({ name: 'models/one', apiKey: 'none' }), legacy({ name: 'models/two', apiKey: '' })]);
    expect(Object.values(preview.config.providers)).toHaveLength(1);
    expect(preview.secrets[0]).not.toHaveProperty('apiKey');
    expect(redactMigrationPreview(preview).credentials).toEqual([
      { providerRecordId: first(preview).provider.recordId, hasApiKey: false, hasHeaders: false },
    ]);
  });

  it.each(['deepseek', 'kimi', 'fireworks', 'lmstudio', 'llamacpp'])(
    'keeps the actual historical Anthropic default for %s without apiFormat',
    (provider) => {
      const preview = plan([legacy({ provider, apiFormat: undefined })]);
      expect(first(preview).provider.api).toBe('anthropic-messages');
      expect(first(preview).provider.baseURL).toBe('https://gateway.example/v1');
    },
  );

  it.each([
    ['openai', 'openai-completions'],
    ['anthropic', 'anthropic-messages'],
    ['google', 'google-generative-ai'],
    ['openai-completions', 'openai-completions'],
    ['openai-responses', 'openai-responses'],
    ['anthropic-messages', 'anthropic-messages'],
    ['google-generative-ai', 'google-generative-ai'],
  ])('maps explicit protocol %s to %s', (apiFormat, expected) => {
    expect(first(plan([legacy({ apiFormat })])).provider.api).toBe(expected);
  });

  it('does not guess Responses protocol from a historical Chat endpoint spelling', () => {
    const { provider } = first(plan([legacy({ apiUrl: 'https://gateway.example/v1/responses', apiFormat: 'openai' })]));
    expect(provider.api).toBe('openai-completions');
    expect(provider.baseURL).toBe('https://gateway.example/v1/responses');
    expect(
      first(plan([legacy({ apiUrl: 'https://gateway.example/v1/responses', apiFormat: 'openai-responses' })])).provider
        .baseURL,
    ).toBe('https://gateway.example/v1');
  });

  it.each(['chat/completions', 'completions', 'messages'])(
    'normalizes old Chat/Anthropic suffix %s exactly as the current URL builder',
    (suffix) => {
      expect(
        first(plan([legacy({ apiFormat: 'anthropic', apiUrl: `https://gateway.example/custom/${suffix}/` })])).provider
          .baseURL,
      ).toBe('https://gateway.example/custom');
    },
  );

  it('uses old root defaults and Google dynamic-model endpoint normalization', () => {
    expect(first(plan([legacy({ apiUrl: 'https://gateway.example/' })])).provider.baseURL).toBe(
      'https://gateway.example/v1',
    );
    const google = first(
      plan([
        legacy({
          provider: 'google',
          apiFormat: undefined,
          apiUrl: 'https://google.example/v1beta/models/old-model:streamGenerateContent?alt=sse&region=test',
        }),
      ]),
    );
    expect(google.provider).toMatchObject({
      api: 'google-generative-ai',
      baseURL: 'https://google.example/v1beta?region=test',
    });
    expect(
      first(plan([legacy({ provider: 'google', apiFormat: undefined, apiUrl: 'https://google.example/' })])).provider
        .baseURL,
    ).toBe('https://google.example/v1beta');
  });

  it('preserves raw endpoints and requires explicit attention before using their overrides', () => {
    const preview = plan([legacy({ rawUrl: true, apiUrl: 'https://gateway.example/custom-endpoint?mode=one' })]);
    expect(first(preview).provider.baseURL).toBe('https://gateway.example/custom-endpoint?mode=one');
    expect(first(preview).model.rawUrl).toBe(true);
    expect(preview.warnings).toContainEqual(expect.objectContaining({ code: 'raw-endpoint', requiresAttention: true }));
  });

  it('copies explicit display/roles/limits/input and preserves model-level advanced settings', () => {
    const input = legacy({
      enabled: false,
      nativeRoles: ['orchestrator', 'executor'],
      input: ['text', 'image'],
      rawUrl: false,
      extraBody: { temperature: 0.5, nested: { future: true } },
      timeout: 45000,
      idleTimeout: 10000,
      maxRetries: 2,
      retryBudgetMs: 90000,
      compactionThresholdPercent: 60,
      compactionReasoningEffort: 'none',
      thinkingBudget: 2048,
      systemPrompt: 'synthetic public setting',
      description: 'My description',
      futureField: { values: [1, null, 'kept'] },
      originalName: 'models/previous-path',
      path: 'private/legacy/path',
      encrypted: true,
      encryptedHeaders: true,
      encryptedGoogleAccounts: true,
      nativeModelId: 'old-native-id',
    });
    const preview = plan([input]);
    expect(first(preview).model).toMatchObject({
      id: 'upstream-chat',
      name: 'Friendly Chat',
      enabled: false,
      nativeRoles: ['orchestrator', 'executor'],
      contextWindow: 160000,
      maxTokens: 12000,
      input: ['text', 'image'],
      rawUrl: false,
      extraBody: input.extraBody,
      timeout: 45000,
      idleTimeout: 10000,
      maxRetries: 2,
      retryBudgetMs: 90000,
      compactionThresholdPercent: 60,
      compactionReasoningEffort: 'none',
      thinkingBudget: 2048,
      systemPrompt: input.systemPrompt,
      description: input.description,
      futureField: input.futureField,
    });
    const serialized = serializeProviderConfig(preview.config);
    for (const field of [
      'originalName:',
      'path:',
      'encrypted:',
      'encryptedHeaders:',
      'encryptedGoogleAccounts:',
      'nativeModelId:',
      'externalModelName:',
      'maxOutputTokens:',
      'apiFormat:',
      'apiUrl:',
    ])
      expect(serialized).not.toContain(field);
    expect(serialized).not.toContain('models/local-chat');
    expect(serialized).not.toContain('models/previous-path');
  });

  it('freezes old effective capacity/input defaults without inventing selectable reasoning levels', () => {
    const preview = plan([
      legacy({
        provider: 'openai',
        name: 'models/gpt-4o',
        externalModelName: 'gpt-4o',
        supportsVision: undefined,
        contextWindow: undefined,
        maxOutputTokens: undefined,
        supportsThinking: true,
      }),
    ]);
    expect(first(preview).model).toMatchObject({ contextWindow: 1048576, maxTokens: 32768, input: ['text', 'image'] });
    expect(first(preview).model.reasoningEfforts).toBeUndefined();
    expect(first(preview).model.defaultReasoningEffort).toBeUndefined();
    expect(preview.warnings.map((warning) => warning.code)).toEqual([
      'implicit-capabilities',
      'reasoning-capabilities-unknown',
    ]);
    expect(preview.warnings.every((warning) => warning.requiresAttention)).toBe(true);
  });

  it('maps the old vision alias and explicit text-only override faithfully', () => {
    expect(first(plan([legacy({ supportsVision: undefined, supportsImages: true })])).model.input).toEqual([
      'text',
      'image',
    ]);
    expect(first(plan([legacy({ externalModelName: 'gpt-4o', supportsVision: false })])).model.input).toEqual(['text']);
    expect(first(plan([legacy({ supportsThinking: false })])).model.reasoningEfforts).toBe(false);
  });

  it.each(['minimal', 'low', 'medium', 'high', 'xhigh', 'max'])(
    'keeps fixed effort %s as exactly one selectable level and its default',
    (reasoningEffort) => {
      const preview = plan([legacy({ reasoningEffort })]);
      expect(first(preview).model.reasoningEfforts).toEqual({ [reasoningEffort]: reasoningEffort });
      expect(first(preview).model.defaultReasoningEffort).toBe(reasoningEffort);
      expect(first(preview).model).not.toHaveProperty('reasoningEffort');
    },
  );

  it('maps legacy none to off while retaining the explicit none wire value', () => {
    const preview = plan([legacy({ reasoningEffort: 'none' })]);
    expect(first(preview).model.reasoningEfforts).toEqual({ off: 'none' });
    expect(first(preview).model.defaultReasoningEffort).toBe('off');
  });

  it('marks fixed reasoning fields that the old non-Chat protocol did not apply for review', () => {
    const preview = plan([legacy({ apiFormat: 'anthropic', reasoningEffort: 'max' })]);
    expect(first(preview).model.reasoningEfforts).toEqual({ max: 'max' });
    expect(preview.warnings).toContainEqual(
      expect.objectContaining({ code: 'inactive-reasoning-effort', requiresAttention: true }),
    );
  });

  it('keeps one preview identity allocation stable across renderer views and serialization', () => {
    const createRecordId = vi.fn(ids());
    const preview = buildLegacyMigrationPreview([legacy(), legacy({ name: 'models/second' })], undefined, {
      createRecordId,
    });
    expect(createRecordId).toHaveBeenCalledTimes(3);
    expect(redactMigrationPreview(preview).legacyIdentities).toEqual(preview.legacyIdentities);
    expect(redactMigrationPreview(preview).config).toEqual(normalizeProviderConfig(preview.config).config);
    expect(serializeProviderConfig(redactMigrationPreview(preview).config)).toBe(
      serializeProviderConfig(preview.config),
    );
    expect(createRecordId).toHaveBeenCalledTimes(3);
  });
});

describe('legacy redirect migration', () => {
  it('maps enabled rules to the exact model and its single effort, with global origin and disabled rules origin', () => {
    const preview = plan([legacy({ reasoningEffort: 'max' })], {
      version: 1,
      redirects: [
        { sourceModel: 'models/native-summary', targetModel: 'models/local-chat', enabled: true },
        { sourceModel: 'native-disabled', targetModel: 'models/missing', enabled: false },
      ],
    });
    const identity = preview.legacyIdentities[0];
    expect(preview.config.routing).toEqual({
      defaultTarget: 'origin',
      rules: [
        {
          sourceModel: 'native-summary',
          target: {
            kind: 'model',
            providerRecordId: identity.providerRecordId,
            modelRecordId: identity.modelRecordId,
            effort: 'max',
          },
        },
        { sourceModel: 'native-disabled', target: 'origin' },
      ],
    });
    expect(preview.warnings).toEqual([]);
    expect(resolveModelTarget(preview.config, preview.config.routing.rules[0].target as any)).toMatchObject({
      ok: true,
      effort: 'max',
    });
  });

  it('retains disabled-model targets and missing-target UUIDs rather than switching to default or origin', () => {
    const preview = plan([legacy({ enabled: false })], {
      version: 1,
      redirects: [
        { sourceModel: 'disabled-target', targetModel: 'models/local-chat', enabled: true },
        { sourceModel: 'missing-one', targetModel: 'models/deleted', enabled: true },
        { sourceModel: 'missing-two', targetModel: 'models/deleted', enabled: true },
      ],
    });
    expect(preview.config.routing.defaultTarget).toBe('origin');
    expect(preview.config.routing.rules[1].target).toEqual(preview.config.routing.rules[2].target);
    expect(preview.config.routing.rules.every((rule) => typeof rule.target === 'object')).toBe(true);
    expect(validateProviderConfig(preview.config)).toMatchObject({ valid: true });
    expect(validateProviderConfig(preview.config).diagnostics.map((diagnostic) => diagnostic.code)).toEqual([
      'model-disabled',
      'missing-provider',
      'missing-provider',
    ]);
    expect(preview.warnings.map((warning) => warning.code)).toEqual([
      'redirect-target-disabled',
      'redirect-target-missing',
    ]);
    expect(preview.warnings.every((warning) => warning.requiresAttention)).toBe(true);
  });
});

describe('migration security, unsupported features and snapshots', () => {
  it('removes all active fallback fields with a clear caller-backup warning', () => {
    const input = legacy({
      fallbackModel: 'models/other',
      fallbackModels: ['models/third'],
      fallbackChain: ['models/fourth'],
      extraBody: { future: true, nested: { allowedFallbackModels: ['models/fifth'] } },
    });
    const preview = plan([input]);
    expect(JSON.stringify(preview.config)).not.toMatch(/fallback/i);
    expect(first(preview).model.extraBody).toEqual({ future: true, nested: {} });
    expect(preview.warnings).toEqual([
      expect.objectContaining({
        code: 'fallback-removed',
        message: expect.stringMatching(/caller must back up.*before confirming/),
      }),
    ]);
    expect(input.fallbackModels).toEqual(['models/third']);
  });

  it('keeps API key and every custom header only in the host-private secret plan', () => {
    const preview = plan([
      legacy({
        apiKeyEnv: 'GATEWAY_API_KEY',
        customHeaders: { Authorization: 'synthetic-header-secret', 'X-Private-Name': 'synthetic-second-secret' },
      }),
    ]);
    expect(preview.secrets[0]).toMatchObject({
      apiKey: 'synthetic-api-secret',
      headers: { Authorization: 'synthetic-header-secret', 'X-Private-Name': 'synthetic-second-secret' },
    });
    const renderer = redactMigrationPreview(preview);
    const text = JSON.stringify(renderer);
    for (const value of [
      'synthetic-api-secret',
      'synthetic-header-secret',
      'synthetic-second-secret',
      'X-Private-Name',
      'Authorization',
      'secrets',
    ])
      expect(text).not.toContain(value);
    expect(first(preview).provider.apiKeyEnv).toBe('GATEWAY_API_KEY');
    expect(renderer.credentials).toEqual([
      { providerRecordId: first(preview).provider.recordId, hasApiKey: true, hasHeaders: true },
    ]);
  });

  it('omits account-pool secrets and flags unsupported Google and gateway behavior for explicit review', () => {
    const preview = plan([
      legacy({
        provider: 'google-cloudcode',
        apiFormat: undefined,
        gateway: true,
        googleProject: 'public-project',
        googleAccounts: [
          {
            id: 'account-one',
            accessToken: 'synthetic-access-secret',
            refreshToken: 'synthetic-refresh-secret',
            clientSecret: 'synthetic-client-secret',
          },
        ],
        googlePool: { strategy: 'adaptive', preferredAccountId: 'account-one' },
      }),
    ]);
    const model = first(preview).model;
    expect(model).not.toHaveProperty('googleAccounts');
    expect(model).not.toHaveProperty('googlePool');
    expect(model).toMatchObject({ googleProject: 'public-project', gateway: true });
    const text = JSON.stringify(preview);
    for (const value of ['synthetic-access-secret', 'synthetic-refresh-secret', 'synthetic-client-secret'])
      expect(text).not.toContain(value);
    expect(preview.warnings.map((warning) => warning.code)).toEqual(['google-account-pool', 'gateway-model']);
    expect(preview.warnings.every((warning) => warning.requiresAttention)).toBe(true);
  });

  it('sanitizes nested unknown credentials while retaining other extension fields and warning without values', () => {
    const preview = plan([
      legacy({ extraBody: { metadata: { accessToken: 'synthetic-nested-secret', label: 'safe' } } }),
    ]);
    expect(first(preview).model.extraBody).toEqual({ metadata: { label: 'safe' } });
    expect(preview.warnings).toContainEqual(
      expect.objectContaining({ code: 'secret-field-omitted', requiresAttention: true }),
    );
    expect(JSON.stringify(preview)).not.toContain('synthetic-nested-secret');
  });

  it('never leaks embedded endpoint credentials or groups two different embedded credentials together', () => {
    const preview = plan([
      legacy({
        name: 'models/one',
        apiUrl:
          'https://user:synthetic-url-secret@gateway.example/v1?api_key=synthetic-query-secret#synthetic-fragment-secret',
      }),
      legacy({
        name: 'models/two',
        apiUrl: 'https://user:different-url-secret@gateway.example/v1?api_key=different-query-secret',
      }),
    ]);
    expect(Object.values(preview.config.providers)).toHaveLength(2);
    const text = JSON.stringify(redactMigrationPreview(preview));
    for (const value of [
      'synthetic-url-secret',
      'synthetic-query-secret',
      'synthetic-fragment-secret',
      'different-url-secret',
      'different-query-secret',
    ])
      expect(text).not.toContain(value);
    expect(
      preview.warnings.every((warning) => warning.code === 'endpoint-credentials-omitted' && warning.requiresAttention),
    ).toBe(true);
  });

  it('does not mutate frozen decrypted inputs and creates separate renderer snapshots', () => {
    const input = freeze([
      legacy({ customHeaders: { 'X-Key': 'synthetic-header-secret' }, extraBody: { nested: { count: 1 } } }),
    ]);
    const before = structuredClone(input);
    const preview = plan(input);
    const renderer = redactMigrationPreview(freeze(preview));
    const provider = Object.values(renderer.config.providers)[0];
    (provider.models[0].extraBody as any).nested.count = 99;
    renderer.legacyIdentities[0].legacyName = 'changed';
    expect(input).toEqual(before);
    expect(first(preview).model.extraBody).toEqual({ nested: { count: 1 } });
    expect(preview.legacyIdentities[0].legacyName).toBe('models/local-chat');
  });

  it.each([
    'enc:synthetic-cipher',
    'local-gcm:synthetic-cipher',
    'fallback:synthetic-base64',
    'DECRYPTION_FAILED',
    '********',
  ])('refuses an undecrypted or masked key without echoing its value (%#)', (apiKey) => {
    expect(() => plan([legacy({ apiKey })])).toThrow(/decrypted, unmasked API keys/);
    try {
      plan([legacy({ apiKey })]);
    } catch (error) {
      expect(String(error)).not.toContain(apiKey);
    }
  });

  it('refuses encrypted headers, duplicate identities and invalid fixed efforts instead of guessing', () => {
    expect(() => plan([legacy({ customHeaders: { 'X-Key': 'enc:synthetic-cipher' } })])).toThrow(
      /decrypted, unmasked header/,
    );
    expect(() => plan([legacy(), legacy()])).toThrow(/duplicate legacy model names/);
    expect(() => plan([legacy({ reasoningEffort: 'Ultra Max' })])).toThrow(/unsupported fixed reasoning effort/);
    expect(() =>
      buildLegacyMigrationPreview([legacy()], undefined, {
        createRecordId: () => '40000000-0000-4000-8000-000000000001',
      }),
    ).toThrow(/unique UUIDs/);
  });
});
