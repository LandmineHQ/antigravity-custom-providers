import { describe, expect, it } from 'vitest';
import type { CustomModel } from '../proxy';
import { applyRequestOptions } from '../proxy/requestOptions';
import type { ApiFormat } from '../providers';

function model(fields: Partial<CustomModel> = {}): CustomModel {
  return {
    name: 'models/provider-model',
    displayName: 'Provider model',
    description: '',
    provider: 'fixture',
    apiKey: '',
    apiUrl: 'https://example.invalid/v1',
    externalModelName: 'upstream-model',
    ...fields,
  };
}

function apply(format: ApiFormat, wire: string | null, fields: Partial<CustomModel> = {}, payload: Record<string, unknown> = {}) {
  return applyRequestOptions(payload, model({ ...fields, reasoningEffortWire: wire }), format, false);
}

describe('explicit provider reasoning wire values', () => {
  it('writes OpenAI Chat Completions effort exactly and retains unrelated reasoning options', () => {
    expect(apply('openai', 'effort/custom spelling', {}, {
      reasoning: { effort: 'old', enabled: false, max_tokens: 7000, exclude: true },
      reasoning_effort: 'stale',
    })).toEqual({ reasoning: { exclude: true }, stream: false, reasoning_effort: 'effort/custom spelling' });
  });

  it('omits the Chat Completions reasoning field on explicit null without dropping unrelated reasoning options', () => {
    expect(apply('openai', null, {}, {
      reasoning_effort: 'stale', reasoning: { effort: 'old', enabled: true, max_tokens: 99, exclude: true },
    })).toEqual({ stream: false, reasoning: { exclude: true } });
  });

  it('writes Responses effort in its nested object and retains other nested settings', () => {
    expect(apply('openai-responses', 'custom-wire', {}, {
      reasoning: { effort: 'old', summary: 'detailed', max_tokens: 2048 },
      reasoning_effort: 'legacy',
    })).toEqual({ stream: false, reasoning: { summary: 'detailed', effort: 'custom-wire' } });
  });

  it('omits Responses effort on null while retaining non-conflicting reasoning fields', () => {
    expect(apply('openai-responses', null, {}, {
      reasoning: { effort: 'old', summary: 'auto' }, reasoning_effort: 'legacy',
    })).toEqual({ stream: false, reasoning: { summary: 'auto' } });
  });

  it('sets Anthropic output_config.effort exactly without enabling adaptive thinking or losing sibling output config', () => {
    expect(apply('anthropic', 'provider-exact-effort', {}, {
      output_config: { effort: 'stale', format: { type: 'json_schema', name: 'answer' } },
      thinking: { type: 'adaptive', budget_tokens: 1200 },
    })).toEqual({
      stream: false,
      output_config: { format: { type: 'json_schema', name: 'answer' }, effort: 'provider-exact-effort' },
      thinking: { type: 'adaptive', budget_tokens: 1200 },
    });
  });

  it('null omits only Anthropic output_config.effort and keeps explicit thinking budget and output format', () => {
    expect(apply('anthropic', null, {}, {
      output_config: { effort: 'stale', format: { type: 'json' } },
      thinking: { type: 'enabled', budget_tokens: 4096 },
    })).toEqual({
      stream: false,
      output_config: { format: { type: 'json' } },
      thinking: { type: 'enabled', budget_tokens: 4096 },
    });
  });

  it('replaces Google native level/budget conflicts with the exact configured wire string', () => {
    expect(apply('google', 'wire_low_case', {}, {
      generationConfig: {
        temperature: 0.2,
        maxOutputTokens: 1024,
        thinkingConfig: { thinkingLevel: 'HIGH', thinkingBudget: 8192, includeThoughts: true },
      },
    })).toEqual({
      generationConfig: {
        temperature: 0.2,
        maxOutputTokens: 1024,
        thinkingConfig: { includeThoughts: true, thinkingLevel: 'wire_low_case' },
      },
    });
  });

  it('null omits Google thinkingLevel while retaining an independent explicit token budget', () => {
    expect(apply('google', null, {}, {
      generationConfig: {
        temperature: 0.2,
        thinkingConfig: { thinkingLevel: 'HIGH', thinkingBudget: 321, includeThoughts: true },
      },
    })).toEqual({
      generationConfig: {
        temperature: 0.2,
        thinkingConfig: { thinkingBudget: 321, includeThoughts: true },
      },
    });
  });

  it('preserves legacy Google thinkingBudget when no explicit wire override exists', () => {
    expect(applyRequestOptions({}, model({ thinkingBudget: 3072 }), 'google', false)).toEqual({
      generationConfig: { thinkingConfig: { thinkingBudget: 3072 } },
    });
  });

  it('preserves an Anthropic legacy budget and validates it against output tokens when no wire override exists', () => {
    expect(applyRequestOptions({ max_tokens: 2048 }, model({ thinkingBudget: 1024 }), 'anthropic', false)).toEqual({
      max_tokens: 2048,
      stream: false,
      thinking: { type: 'enabled', budget_tokens: 1024 },
    });
  });

  it('never replaces conversation, system, or tool payload fields with extraBody or a reasoning override', () => {
    const original = {
      contents: [{ role: 'user', parts: [{ text: 'keep' }] }],
      systemInstruction: { parts: [{ text: 'system' }] },
      tools: [{ functionDeclarations: [{ name: 'lookup' }] }],
      generationConfig: { temperature: 0.25 },
    };
    const result = applyRequestOptions(original, model({
      reasoningEffortWire: 'exact',
      extraBody: { generationConfig: { thinkingConfig: { thinkingLevel: 'OLD' } } },
    }), 'google', false);
    expect(result.contents).toEqual(original.contents);
    expect(result.systemInstruction).toEqual(original.systemInstruction);
    expect(result.tools).toEqual(original.tools);
    expect(() => applyRequestOptions(original, model({ extraBody: { tools: [] } }), 'google', false)).toThrow(/cannot override tools/);
  });
});
