import { describe, expect, it } from 'vitest';
import { detectModelCapabilities, nativeCatalogCapabilities, nativeCheckpointConfig, nativeModelExperiments } from '../proxy/modelUtils';
import { validateCustomModel } from '../schemaValidator';

const model = {
  name: 'models/ollama/qwen3.8:27b',
  displayName: 'Qwen 3.8 27B',
  provider: 'ollama',
  externalModelName: 'qwen3.8:27b',
  apiUrl: 'http://127.0.0.1:11434/v1',
  apiKey: 'none',
  contextWindow: 85000,
};

describe('native IDE compaction thresholds', () => {
  it('leaves native checkpoint defaults intact unless a setting is explicit', () => {
    expect(nativeCheckpointConfig(model)).toBeUndefined();
    expect(nativeModelExperiments(model)).toBeUndefined();
    expect(nativeCheckpointConfig({ ...model, compactionReasoningEffort: 'low' })).toEqual({
      useLastPlannerModel: true, maxOutputTokens: 8192,
    });
  });

  it('removes both native 40k reserve and independent 50k trigger when an 80% limit is selected', () => {
    const configured = { ...model, maxOutputTokens: 8192, compactionThresholdPercent: 80 };
    expect(validateCustomModel(configured)).toEqual({ valid: true });
    expect(nativeCheckpointConfig(configured)).toEqual({ tokenThreshold: 68000, maxTokenLimit: 75784 });
    expect(detectModelCapabilities(configured)).toMatchObject({ maxTokens: 85000, maxOutputTokens: 8192 });
    expect(JSON.parse(nativeModelExperiments(configured)!.experiments.CASCADE_USE_EXPERIMENT_CHECKPOINTER.stringValue))
      .toEqual({ tokenThreshold: 68000, maxTokenLimit: 75784 });
  });

  it('caps the requested percentage for inferred output tokens without inflating the provider context', () => {
    const configured = { ...model, compactionThresholdPercent: 80 };
    expect(detectModelCapabilities(configured).maxOutputTokens).toBe(16384);
    expect(nativeCheckpointConfig(configured)).toEqual({ tokenThreshold: 67592, maxTokenLimit: 67592 });
    expect(configured.contextWindow).toBe(85000);
    expect(configured).not.toHaveProperty('maxOutputTokens');
  });

  it('keeps independent summary effort while applying a bounded native threshold', () => {
    expect(nativeCheckpointConfig({
      ...model, maxOutputTokens: 8192, compactionThresholdPercent: 90, compactionReasoningEffort: 'none',
    })).toEqual({ useLastPlannerModel: true, maxOutputTokens: 8192, tokenThreshold: 75784, maxTokenLimit: 75784 });
  });

  it('rejects a smaller real input budget that cannot safely fit the native defaults before overrides', () => {
    const configured = { ...model, contextWindow: 16000, maxOutputTokens: 2048, compactionThresholdPercent: 80 };
    expect(validateCustomModel(configured)).toMatchObject({ valid: false, error: expect.stringContaining('IDE 2.5.5 requires at least 50000') });
    expect(nativeCheckpointConfig(configured)).toBeUndefined();
    expect(nativeCatalogCapabilities(configured).maxTokens).toBe(16000);
  });

  it('caps native summary output when routing checkpoints to a model with a smaller output limit', () => {
    expect(nativeCheckpointConfig({
      ...model, maxOutputTokens: 4096, compactionReasoningEffort: 'low',
    })).toEqual({ useLastPlannerModel: true, maxOutputTokens: 4096 });
    // A threshold-only override preserves the native summary model and output.
    expect(nativeCheckpointConfig({
      ...model, maxOutputTokens: 4096, compactionThresholdPercent: 80,
    })).not.toHaveProperty('maxOutputTokens');
  });

  it.each([10, 50, 80, 90])('accepts an integer percentage %s within the supported bounds', (compactionThresholdPercent) => {
    expect(validateCustomModel({ ...model, compactionThresholdPercent })).toEqual({ valid: true });
  });

  it.each([0, 9, 91, 100, -1, 50.5, '80', null, true, Number.NaN, Number.POSITIVE_INFINITY])(
    'rejects an invalid threshold percentage %s', (compactionThresholdPercent) => {
      expect(validateCustomModel({ ...model, compactionThresholdPercent })).toEqual({
        valid: false, error: 'compactionThresholdPercent must be an integer from 10 to 90',
      });
    },
  );

  it('requires the actual context window instead of applying a percentage to a guessed default', () => {
    const configured = { ...model, contextWindow: undefined, compactionThresholdPercent: 80 };
    expect(validateCustomModel(configured)).toMatchObject({ valid: false, error: expect.stringContaining('actual contextWindow') });
    expect(nativeCheckpointConfig(configured)).toBeUndefined();
  });

  it.each([
    { contextWindow: 8192 },
    { contextWindow: 16000, maxOutputTokens: 15000 },
    { contextWindow: 4000, maxOutputTokens: 2048 },
    { contextWindow: 4000, maxOutputTokens: 1024, compactionThresholdPercent: 10 },
  ])('rejects a nonusable input budget after reserving output and checkpoint overhead: %j', (limits) => {
    const configured = { ...model, compactionThresholdPercent: 80, ...limits };
    expect(validateCustomModel(configured)).toMatchObject({ valid: false, error: expect.stringContaining('IDE 2.5.5 requires at least 50000') });
    expect(nativeCheckpointConfig(configured)).toBeUndefined();
  });

  it.each([
    { contextWindow: undefined },
    { contextWindow: '85000' },
    { contextWindow: Number.POSITIVE_INFINITY },
    { contextWindow: -1 },
    { maxOutputTokens: '8192' },
    { maxOutputTokens: 0 },
    { maxOutputTokens: -1 },
    { maxOutputTokens: 85000 },
    { maxOutputTokens: Number.NaN },
    { compactionThresholdPercent: '80' },
    { compactionThresholdPercent: 0 },
  ])('does not emit a threshold override from malformed hand-edited model data: %j', (invalid) => {
    expect(nativeCheckpointConfig({ ...model, compactionThresholdPercent: 80, ...invalid } as unknown as Parameters<typeof nativeCheckpointConfig>[0])).toBeUndefined();
  });

  it('raises only the native catalog floor while preserving the saved and provider context', () => {
    const configured = { ...model, maxOutputTokens: 8192, compactionThresholdPercent: 80 };
    const snapshot = JSON.stringify(configured);
    expect(nativeCatalogCapabilities(configured)).toMatchObject({ maxTokens: 90000, maxOutputTokens: 8192 });
    expect(detectModelCapabilities(configured)).toMatchObject({ maxTokens: 85000, maxOutputTokens: 8192 });
    expect(nativeCheckpointConfig(configured)).toEqual({ tokenThreshold: 68000, maxTokenLimit: 75784 });
    expect(JSON.stringify(configured)).toBe(snapshot);
  });

  it.each([
    {},
    { compactionReasoningEffort: 'low' },
    { compactionThresholdPercent: 9 },
    { compactionThresholdPercent: 91 },
    { compactionThresholdPercent: 80, maxOutputTokens: 40000 },
  ])('does not raise native context without a valid threshold and safe real input budget: %j', (fields) => {
    const configured = { ...model, ...fields };
    expect(nativeCatalogCapabilities(configured).maxTokens).toBe(85000);
  });

  it('accepts the minimum safe native budget and rejects one token below it', () => {
    const configured = { ...model, contextWindow: 59216, maxOutputTokens: 8192, compactionThresholdPercent: 80 };
    expect(validateCustomModel(configured)).toEqual({ valid: true });
    expect(nativeCheckpointConfig(configured)).toEqual({ tokenThreshold: 47372, maxTokenLimit: 50000 });
    expect(nativeCatalogCapabilities(configured).maxTokens).toBe(90000);
    const tooSmall = { ...configured, contextWindow: configured.contextWindow - 1 };
    expect(validateCustomModel(tooSmall)).toMatchObject({ valid: false });
    expect(nativeCheckpointConfig(tooSmall)).toBeUndefined();
    expect(nativeCatalogCapabilities(tooSmall).maxTokens).toBe(59215);
  });

  it.each([
    { contextWindow: 128000, maxOutputTokens: 8192 },
    { contextWindow: 120000, maxOutputTokens: 60000 },
  ])('leaves an already compatible native context unchanged: %j', (limits) => {
    const configured = { ...model, ...limits, compactionThresholdPercent: 80 };
    expect(nativeCatalogCapabilities(configured).maxTokens).toBe(limits.contextWindow);
  });

  describe('language server 256k checkpoint clamp', () => {
    const longContext = { ...model, contextWindow: 1000000, maxOutputTokens: 128000 };
    const experiment = (entry: ReturnType<typeof nativeModelExperiments>) =>
      JSON.parse(entry!.experiments.CASCADE_USE_EXPERIMENT_CHECKPOINTER.stringValue);

    it('replaces the built-in clamp with the declared input budget', () => {
      // utils.GetCheckpointConfig clamps API_PROVIDER_GOOGLE_GEMINI models to
      // min(MaxTokens - reserve, 256000); an explicit input budget above that
      // only exists through this experiment override.
      expect(nativeCheckpointConfig(longContext)).toEqual({ maxTokenLimit: 870976 });
      expect(experiment(nativeModelExperiments(longContext))).toEqual({ maxTokenLimit: 870976 });
      expect(nativeCatalogCapabilities(longContext).maxTokens).toBe(1000000);
    });

    it('keeps the native summary route while raising the input budget', () => {
      expect(nativeCheckpointConfig({ ...longContext, compactionReasoningEffort: 'low' })).toEqual({
        useLastPlannerModel: true, maxOutputTokens: 8192, maxTokenLimit: 870976,
      });
      // A partial maxTokenLimit would be valid on its own, so the summary fields
      // must stay capped by the real output limit.
      expect(nativeCheckpointConfig({ ...longContext, maxOutputTokens: 4096, compactionReasoningEffort: 'low' })).toEqual({
        useLastPlannerModel: true, maxOutputTokens: 4096, maxTokenLimit: 994880,
      });
    });

    it('combines a percentage threshold with the real budget', () => {
      expect(nativeCheckpointConfig({ ...longContext, compactionThresholdPercent: 80 })).toEqual({
        maxTokenLimit: 870976, tokenThreshold: 800000,
      });
    });

    it('reserves the native 40k default when the model declares no output limit', () => {
      const configured = { ...longContext, maxOutputTokens: undefined };
      expect(nativeCheckpointConfig(configured, { explicitLimitsOnly: true })).toEqual({ maxTokenLimit: 958976 });
      // The legacy path keeps its 16384 guessed output limit; the catalog path
      // must never mix that guess with an explicit 1M window.
      expect(nativeCheckpointConfig(configured)).toEqual({ maxTokenLimit: 982592 });
    });

    it.each([
      { contextWindow: undefined },
      { contextWindow: 200000, maxOutputTokens: 16000 },
      { contextWindow: 256000, maxOutputTokens: 16000 },
      { contextWindow: 255999, maxOutputTokens: 16000 },
    ])('leaves the built-in default in place at or below the clamp: %j', (limits) => {
      expect(nativeCheckpointConfig({ ...model, ...limits })).toBeUndefined();
      expect(nativeModelExperiments({ ...model, ...limits })).toBeUndefined();
    });

    it.each([
      { maxOutputTokens: 1000000 },
      { maxOutputTokens: 1000001 },
      { contextWindow: '1000000' },
      { contextWindow: Number.POSITIVE_INFINITY },
      { maxOutputTokens: 0 },
      { compactionThresholdPercent: 9 },
      { compactionThresholdPercent: 91 },
      { compactionThresholdPercent: '80' },
      { compactionThresholdPercent: Number.NaN },
    ])('refuses to publish an override from malformed or unusable limits: %j', (invalid) => {
      const configured = { ...longContext, ...invalid } as unknown as Parameters<typeof nativeCheckpointConfig>[0];
      expect(nativeCheckpointConfig(configured, { explicitLimitsOnly: true })).toBeUndefined();
      expect(nativeCheckpointConfig(configured)).toBeUndefined();
    });

    it('keeps the explicit-limits path free of capability guesses', () => {
      // detectModelCapabilities still guesses a 1048576 window from the provider
      // alone; neither path may turn that guess into an override the real endpoint
      // never confirmed, because the override moves the IDE checkpoint limit.
      const guessed = { name: 'models/acme-ultra', provider: 'openai' };
      expect(detectModelCapabilities(guessed).maxTokens).toBe(1048576);
      expect(nativeCheckpointConfig(guessed)).toBeUndefined();
      expect(nativeCheckpointConfig(guessed, { explicitLimitsOnly: true })).toBeUndefined();
    });
  });
});
