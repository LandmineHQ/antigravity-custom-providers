import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import * as http from 'node:http';
import { trimContext, type GeminiBody } from '../proxy/requestOptions';
import { mapGeminiToResponses, mapResponsesToGemini } from '../proxy/translators/responses';
import { runCustomModelRequest, stopCustomRequests } from '../proxy/customRequest';
import { stopCleanupInterval } from '../proxy/shared';
import type { CustomModel } from '../proxy';

vi.mock('electron-log', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

const servers: http.Server[] = [];

afterEach(async () => {
  stopCustomRequests();
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise<void>((resolve) => {
          server.closeAllConnections();
          server.close(() => resolve());
        }),
    ),
  );
});
afterAll(stopCleanupInterval);

async function serve(handler: http.RequestListener): Promise<string> {
  const server = http.createServer(handler);
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return `http://127.0.0.1:${(server.address() as { port: number }).port}`;
}

function textRequest(): GeminiBody {
  return { contents: [{ role: 'user', parts: [{ text: 'x'.repeat(1200) }] }] };
}

describe('context budget error messages', () => {
  it('explains how reserved output reduces the input budget and how to free that space', () => {
    expect(() => trimContext(textRequest(), 1000, 800)).toThrow(
      'estimated input tokens=418, available input tokens=200 ' +
        '(contextWindow=1000 minus reserved output tokens=800), over budget by 218 tokens. ' +
        'Reduce the maximum output token setting (maxTokens/maxOutputTokens) to leave more room for input, or shorten the input.',
    );
    expect(trimContext(textRequest(), 1000, 500).contents).toEqual(textRequest().contents);
  });

  it('does not suggest lowering output alone when the input exceeds the whole context window', () => {
    expect(() => trimContext(textRequest(), 300, 100)).toThrow(
      'estimated input tokens=418, available input tokens=200 ' +
        '(contextWindow=300 minus reserved output tokens=100), over budget by 218 tokens. ' +
        'Shorten the input or use a model with a larger supported context window; lowering the output limit alone cannot fit this input.',
    );
  });

  it('explains an exhausted input budget when output reserves the entire context window', () => {
    expect(() => trimContext(textRequest(), 1000, 1000)).toThrow(
      'available input tokens=0 (contextWindow=1000 minus reserved output tokens=1000), over budget by 418 tokens. ' +
        'Reduce the maximum output token setting',
    );
  });

  it('reports the remaining input estimate after trimming without disclosing request contents', () => {
    const body: GeminiBody = {
      systemInstruction: { parts: [{ text: 'private-system-sentinel' }] },
      tools: [{ functionDeclarations: [] }],
      contents: [
        { role: 'user', parts: [{ text: 'private-history-sentinel ' + 'x'.repeat(6000) }] },
        { role: 'user', parts: [{ text: 'private-latest-sentinel ' + 'x'.repeat(600) }] },
      ],
    };
    const snapshot = structuredClone(body);
    let message = '';
    try {
      trimContext(body, 300, 100);
    } catch (error) {
      message = (error as Error).message;
    }

    expect(message).toContain(
      'The latest turn (including tool calls/results), system instructions and tool definitions exceed the available input budget after removing older turns',
    );
    expect(message).toContain('estimated input tokens=261, available input tokens=200');
    expect(message).toContain('over budget by 61 tokens');
    expect(message).toContain('Token counts are local estimates; this request has not been sent to the upstream provider.');
    expect(message).not.toContain('private-');
    expect(body).toEqual(snapshot);
  });
});

describe('format-aware context budgeting', () => {
  it('excludes unsent unsigned thinking parts from OpenAI Responses input budget and keeps all turns', () => {
    const body: GeminiBody = {
      contents: [
        { role: 'user', parts: [{ text: 'first prompt' }] },
        {
          role: 'model',
          parts: [
            { text: 'thinking-zero '.repeat(3000), thought: true },
            { text: 'first answer' },
          ],
        },
        { role: 'user', parts: [{ text: 'second prompt' }] },
        {
          role: 'model',
          parts: [
            { text: 'thinking-one '.repeat(3000), thought: true },
            { text: 'second answer' },
          ],
        },
      ],
    };
    const snapshot = structuredClone(body);
    // 42,000 chars per thinking block; latest turn alone exceeds 6,160 tokens if thinking is billed.
    expect(() => trimContext(body, 10_000, 3_840)).toThrow(/latest turn/);

    const result = trimContext(body, 10_000, 3_840, {
      format: 'openai-responses',
      modelName: 'deepseek-v4.1-flash',
    });
    expect(result.contents).toEqual(body.contents);
    expect(result.contents?.[1].parts?.[0]).toMatchObject({ thought: true });
    expect(body).toEqual(snapshot);
  });

  it('excludes unsent thought parts from system, developer, user and tool-result turns for OpenAI Responses', () => {
    const hugeThought = 'unsent-thought '.repeat(2000); // 30,000 chars
    const body: GeminiBody = {
      systemInstruction: {
        parts: [{ text: hugeThought, thought: true }, { text: 'System policy.' }],
      },
      contents: [
        { role: 'developer', parts: [{ text: hugeThought, thought: true }, { text: 'Developer policy.' }] },
        { role: 'user', parts: [{ text: hugeThought, thought: true }, { text: 'Hello.' }] },
        { role: 'model', parts: [{ functionCall: { id: 'call_1', name: 'inspect', args: {} } }] },
        {
          role: 'user',
          parts: [
            { text: hugeThought, thought: true },
            {
              functionResponse: {
                id: 'call_1',
                name: 'inspect',
                response: { ok: true },
                parts: [{ text: hugeThought, thought: true }, { text: 'result text' }],
              },
            },
          ],
        },
      ],
    };
    const result = trimContext(body, 8_000, 2_000, {
      format: 'openai-responses',
      modelName: 'deepseek-v4.1-flash',
    });
    expect(result.contents).toEqual(body.contents);
    expect(() => trimContext(body, 8_000, 2_000)).toThrow(/latest turn/);
  });

  it('budgets replayed Responses encrypted reasoning only when it replays for the selected model and deduplicates repeats', () => {
    const mapped = mapResponsesToGemini(
      {
        model: 'responses-model',
        status: 'completed',
        output: [
          {
            id: 'rs_big',
            type: 'reasoning',
            summary: [{ type: 'summary_text', text: 'short summary' }],
            encrypted_content: 'E'.repeat(30_000),
          },
        ],
      },
      'req',
    );
    const replayPart = mapped.candidates[0].content.parts[0];
    const body: GeminiBody = {
      contents: [
        { role: 'user', parts: [{ text: 'hello' }] },
        { role: 'model', parts: [replayPart] },
      ],
    };
    // Matching model replays ~30 KB encrypted_content (~10k+ tokens), exceeding 3,000.
    expect(() =>
      trimContext(body, 4_000, 1_000, { format: 'openai-responses', modelName: 'responses-model' }),
    ).toThrow(/latest turn/);
    // Different model never replays the signature, so it contributes nothing to the wire payload.
    expect(
      trimContext(body, 1_000, 200, { format: 'openai-responses', modelName: 'different-model' }).contents,
    ).toEqual(body.contents);

    // One replay item fits a 15,000-token budget, while two duplicate parts in the same turn
    // would exceed it if counted twice; the Responses translator deduplicates repeated signatures.
    const duplicated: GeminiBody = {
      contents: [
        { role: 'user', parts: [{ text: 'hello' }] },
        { role: 'model', parts: [replayPart, replayPart] },
      ],
    };
    expect(
      trimContext(duplicated, 20_000, 5_000, {
        format: 'openai-responses',
        modelName: 'responses-model',
      }).contents,
    ).toEqual(duplicated.contents);
  });

  it('does not bill huge thought text that sits beside a small replayed Responses reasoning token', () => {
    const mapped = mapResponsesToGemini(
      {
        model: 'responses-model',
        status: 'completed',
        output: [{ id: 'rs_small', type: 'reasoning', summary: [] }],
      },
      'req',
    );
    const tinySignature = mapped.candidates[0].content.parts[0].thoughtSignature!;
    const body: GeminiBody = {
      contents: [
        { role: 'user', parts: [{ text: 'hello' }] },
        {
          role: 'model',
          parts: [
            { text: 'huge unsent thought '.repeat(3000), thought: true, thoughtSignature: tinySignature },
            { text: 'reply' },
          ],
        },
      ],
    };
    const result = trimContext(body, 2_000, 500, {
      format: 'openai-responses',
      modelName: 'responses-model',
    });
    expect(result.contents).toEqual(body.contents);
  });

  it.each(['openai-responses', 'openai'] as const)(
    'excludes thoughtSignature and placeholder-only non-image inlineData payloads for %s, while anthropic bills inlineData',
    (format) => {
      const body: GeminiBody = {
        contents: [
          {
            role: 'user',
            parts: [
              { text: 'Read the attachment.' },
              { inlineData: { mimeType: 'application/pdf', data: 'A'.repeat(30_000) } },
            ],
          },
          {
            role: 'model',
            parts: [
              { text: 'Done.' },
              { functionCall: { id: 'call_1', name: 'inspect', args: {} }, thoughtSignature: 'S'.repeat(30_000) },
            ],
          },
        ],
      };
      expect(() => trimContext(body, 2_000, 500)).toThrow(/latest turn/);
      expect(trimContext(body, 2_000, 500, { format }).contents).toEqual(body.contents);
      if (format === 'openai') {
        expect(() => trimContext(body, 2_000, 500, { format: 'anthropic' })).toThrow(/latest turn/);
      }
    },
  );

  it('still bills thought text for openai and anthropic but excludes thoughtSignature and tool-result thought parts', () => {
    const hugeThoughtBody: GeminiBody = {
      contents: [
        { role: 'user', parts: [{ text: 'hello' }] },
        {
          role: 'model',
          parts: [
            { text: 'sent-thought '.repeat(2500), thought: true },
            { text: 'reply' },
          ],
        },
      ],
    };
    expect(() => trimContext(hugeThoughtBody, 2_000, 500, { format: 'openai' })).toThrow(/latest turn/);
    expect(() => trimContext(hugeThoughtBody, 2_000, 500, { format: 'anthropic' })).toThrow(/latest turn/);

    const excludedPartsBody: GeminiBody = {
      contents: [
        { role: 'user', parts: [{ text: 'hello' }] },
        {
          role: 'model',
          parts: [{ text: 'reply', thoughtSignature: 'S'.repeat(30_000) }, { functionCall: { id: 'c1', name: 'inspect', args: {} } }],
        },
        {
          role: 'user',
          parts: [
            { text: 'tool-thought '.repeat(2500), thought: true },
            { functionResponse: { id: 'c1', name: 'inspect', response: { ok: true } } },
          ],
        },
      ],
    };
    for (const format of ['openai', 'anthropic'] as const) {
      expect(trimContext(excludedPartsBody, 2_000, 500, { format }).contents).toEqual(excludedPartsBody.contents);
    }
  });

  it('excludes foreign provider replay signatures for google while billing genuine Google signatures and thought text', () => {
    const mapped = mapResponsesToGemini(
      {
        model: 'responses-model',
        status: 'completed',
        output: [
          {
            id: 'rs_big',
            type: 'reasoning',
            summary: [{ type: 'summary_text', text: 'short summary' }],
            encrypted_content: 'E'.repeat(30_000),
          },
        ],
      },
      'req',
    );
    const foreignSignature = mapped.candidates[0].content.parts[0].thoughtSignature!;
    const foreignBody: GeminiBody = {
      contents: [
        { role: 'user', parts: [{ text: 'hi' }] },
        { role: 'model', parts: [{ text: '', thought: true, thoughtSignature: foreignSignature }] },
        { role: 'user', parts: [{ text: 'continue' }] },
      ],
    };
    expect(trimContext(foreignBody, 1_000, 200, { format: 'google' }).contents).toEqual(foreignBody.contents);

    const genuineBody: GeminiBody = {
      contents: [
        { role: 'user', parts: [{ text: 'hi' }] },
        { role: 'model', parts: [{ text: 'reply', thoughtSignature: 'G'.repeat(30_000) }] },
      ],
    };
    expect(() => trimContext(genuineBody, 2_000, 500, { format: 'google' })).toThrow(/latest turn/);
  });

  it('budgets OpenAI Responses requests from the actual translated payload instead of Gemini metadata wrappers', async () => {
    const estimatePayload = (body: GeminiBody) =>
      mapGeminiToResponses(body, 'deepseek-v4.1-flash') as Record<string, unknown>;
    const hugeDroppedMeta = 'unsent-metadata '.repeat(1500); // 24,000 chars
    const body: GeminiBody = {
      systemInstruction: {
        parts: [{ text: 'System policy.', customMetadata: hugeDroppedMeta }],
      },
      contents: [
        { role: 'user', parts: [{ text: 'first prompt', customMetadata: hugeDroppedMeta }] },
        {
          role: 'model',
          parts: [
            { text: 'huge unsent thought '.repeat(2000), thought: true, customMetadata: hugeDroppedMeta },
            { text: 'first answer' },
            {
              functionCall: { id: 'call_1', name: 'inspect', args: { path: 'a.txt' } },
              thoughtSignature: hugeDroppedMeta,
              customMetadata: hugeDroppedMeta,
            },
          ],
        },
        {
          role: 'user',
          parts: [
            {
              functionResponse: { id: 'call_1', name: 'inspect', response: { ok: true } },
              customMetadata: hugeDroppedMeta,
            },
          ],
        },
        { role: 'user', parts: [{ text: 'second prompt', customMetadata: hugeDroppedMeta }] },
      ],
      extraDebugField: hugeDroppedMeta,
    };
    const snapshot = structuredClone(body);
    const cw = 10_000;
    const maxOut = 3_840;
    // Legacy Gemini budgeting rejects because it bills fields that the Responses wire payload never sends.
    expect(() => trimContext(body, cw, maxOut)).toThrow(/latest turn/);
    expect(() => trimContext(body, cw, maxOut, { format: 'openai-responses', modelName: 'deepseek-v4.1-flash' })).toThrow(
      /latest turn/,
    );

    const trimmed = trimContext(body, cw, maxOut, {
      format: 'openai-responses',
      modelName: 'deepseek-v4.1-flash',
      estimatePayload,
    });
    expect(trimmed.contents).toEqual(body.contents);
    expect(body).toEqual(snapshot);
    expect(JSON.stringify(mapGeminiToResponses(trimmed, 'deepseek-v4.1-flash'))).not.toContain('unsent-metadata');
  });

  it('still trims oldest turns or rejects when the real Responses wire payload exceeds the budget', () => {
    const estimatePayload = (body: GeminiBody) =>
      mapGeminiToResponses(body, 'deepseek-v4.1-flash') as Record<string, unknown>;
    const oldTurn = { role: 'user', parts: [{ text: 'old '.repeat(6000) }] };
    const latest = { role: 'user', parts: [{ text: 'latest' }] };
    const body: GeminiBody = { contents: [oldTurn, latest] };
    const trimmed = trimContext(body, 4_000, 1_000, {
      format: 'openai-responses',
      modelName: 'deepseek-v4.1-flash',
      estimatePayload,
    });
    expect(trimmed.contents).toEqual([latest]);

    const tooLarge: GeminiBody = { contents: [{ role: 'user', parts: [{ text: 'x'.repeat(60_000) }] }] };
    expect(() =>
      trimContext(tooLarge, 4_000, 1_000, {
        format: 'openai-responses',
        modelName: 'deepseek-v4.1-flash',
        estimatePayload,
      }),
    ).toThrow(/latest turn/);
  });

  it('uses content-aware ASCII weights on the wire payload so code-heavy history is not rejected by the /3 divisor', () => {
    const estimatePayload = (body: GeminiBody) =>
      mapGeminiToResponses(body, 'deepseek-v4.1-flash') as Record<string, unknown>;
    // 63,000 ASCII code bytes: /3 => 21,000 > 20,000 budget; weighted /3.5 => ~18,000 + wrappers < 20,000.
    const code = 'const value = "sample line";\n'.repeat(2100).slice(0, 63_000);
    const body: GeminiBody = { contents: [{ role: 'user', parts: [{ text: code }] }] };
    const cw = 100_000;
    const maxOut = 80_000;
    expect(() =>
      trimContext(body, cw, maxOut, { format: 'openai-responses', modelName: 'deepseek-v4.1-flash' }),
    ).toThrow(/latest turn/);
    const result = trimContext(body, cw, maxOut, {
      format: 'openai-responses',
      modelName: 'deepseek-v4.1-flash',
      estimatePayload,
    });
    expect(result.contents).toEqual(body.contents);
  });

  it('does not underestimate CJK or emoji content under the content-aware wire estimate', () => {
    const estimatePayload = (body: GeminiBody) =>
      mapGeminiToResponses(body, 'deepseek-v4.1-flash') as Record<string, unknown>;
    const options = {
      format: 'openai-responses' as const,
      modelName: 'deepseek-v4.1-flash',
      estimatePayload,
    };
    // 20,000 Chinese chars = 60,000 UTF-8 bytes => 30,000 tokens > 20,000 budget.
    const cjk: GeminiBody = { contents: [{ role: 'user', parts: [{ text: '汉'.repeat(20_000) }] }] };
    expect(() => trimContext(cjk, 100_000, 80_000, options)).toThrow(/latest turn/);
    // 12,000 4-byte emoji = 48,000 UTF-8 bytes => 24,000 tokens > 20,000 budget.
    const emoji: GeminiBody = { contents: [{ role: 'user', parts: [{ text: '😀'.repeat(12_000) }] }] };
    expect(() => trimContext(emoji, 100_000, 80_000, options)).toThrow(/latest turn/);
  });

  it('counts wire tools and instructions, while placing image base64 on the fixed image cost', () => {
    const estimatePayload = (body: GeminiBody) =>
      mapGeminiToResponses(body, 'deepseek-v4.1-flash') as Record<string, unknown>;
    const options = {
      format: 'openai-responses' as const,
      modelName: 'deepseek-v4.1-flash',
      estimatePayload,
    };
    // 70,000 ASCII chars in tools/instructions => 20,000 weighted tokens > 10,000 budget.
    const bigTools: GeminiBody = {
      contents: [{ role: 'user', parts: [{ text: 'hi' }] }],
      tools: [{ functionDeclarations: [{ name: 'inspect', description: 'd'.repeat(70_000) }] }],
    };
    expect(() => trimContext(bigTools, 50_000, 40_000, options)).toThrow(/latest turn/);
    const bigInstructions: GeminiBody = {
      systemInstruction: { parts: [{ text: 'i'.repeat(70_000) }] },
      contents: [{ role: 'user', parts: [{ text: 'hi' }] }],
    };
    expect(() => trimContext(bigInstructions, 50_000, 40_000, options)).toThrow(/latest turn/);

    // 300,000 base64 image chars cost 1,024 image tokens, not ~100,000 text tokens.
    const withImage: GeminiBody = {
      contents: [
        {
          role: 'user',
          parts: [
            { text: 'describe this' },
            { inlineData: { mimeType: 'image/png', data: 'a'.repeat(300_000) } },
          ],
        },
      ],
    };
    const result = trimContext(withImage, 10_000, 8_000, options);
    expect(result.contents).toEqual(withImage.contents);
  });

  it('passes the selected format and model to trimContext for OpenAI Responses end-to-end', async () => {
    let captured: Record<string, unknown> | undefined;
    const upstream = await serve(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk as Buffer);
      captured = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>;
      res.setHeader('Content-Type', 'application/json');
      res.end(
        JSON.stringify({
          model: 'deepseek-v4.1-flash',
          status: 'completed',
          output: [{ type: 'message', content: [{ type: 'output_text', text: 'OK' }] }],
        }),
      );
    });
    const configured: CustomModel = {
      name: 'models/deepseek-v4.1-flash-max',
      displayName: 'DeepSeek-V4.1-Flash',
      description: '',
      provider: 'openai',
      apiFormat: 'openai-responses',
      apiKey: 'secret-test-token',
      externalModelName: 'deepseek-v4.1-flash',
      apiUrl: upstream,
      contextWindow: 10_000,
      maxOutputTokens: 3_840,
      maxRetries: 0,
    };
    const requestBody: GeminiBody = {
      contents: [
        { role: 'user', parts: [{ text: 'first question' }] },
        {
          role: 'model',
          parts: [
            { text: 'thinking-zero '.repeat(2500), thought: true },
            { text: 'first answer' },
          ],
        },
        { role: 'user', parts: [{ text: 'second question' }] },
        {
          role: 'model',
          parts: [
            { text: 'thinking-one '.repeat(2500), thought: true },
            { text: 'second answer' },
          ],
        },
      ],
    };
    const proxyUrl = await serve((_req, res) => {
      void runCustomModelRequest(res, configured, requestBody, false, [configured], false);
    });
    const response = await fetch(proxyUrl);
    expect(response.status).toBe(200);
    expect(JSON.stringify(captured)).not.toContain('thinking-zero');
    expect(JSON.stringify(captured)).not.toContain('thinking-one');
    expect(captured?.input).toEqual([
      { type: 'message', role: 'user', content: 'first question' },
      { type: 'message', role: 'assistant', content: 'first answer' },
      { type: 'message', role: 'user', content: 'second question' },
      { type: 'message', role: 'assistant', content: 'second answer' },
    ]);
  });
});
