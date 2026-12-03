import { afterEach, describe, expect, it } from 'vitest';
import {
  cleanupResponsesStream,
  mapGeminiToResponses,
  mapResponsesChunkToGemini,
  mapResponsesToGemini,
  type ResponsesGeminiCandidate,
} from '../proxy/translators/responses';
import { collectToolSchemas } from '../proxy/translators/utils';

const scopes = new Set<string>();
function stream(scope: string, event: unknown, key = 'stream'): ResponsesGeminiCandidate | null {
  scopes.add(scope);
  return mapResponsesChunkToGemini(event, scope, key);
}
function parts(chunks: (ResponsesGeminiCandidate | null)[]) {
  return chunks.flatMap((chunk) => chunk?.content.parts || []);
}
const created = (model = 'responses-model') => ({ type: 'response.created', response: { id: 'resp_same', model } });
const toolAdded = (id = 'fc_a', callId = 'call_a', index = 0, name = 'inspect') => ({
  type: 'response.output_item.added',
  output_index: index,
  item: { type: 'function_call', id, call_id: callId, name, arguments: '' },
});
const toolDone = (args: string, id = 'fc_a', callId = 'call_a', index = 0, name = 'inspect') => ({
  type: 'response.output_item.done',
  output_index: index,
  item: { type: 'function_call', id, call_id: callId, name, arguments: args },
});
afterEach(() => {
  for (const scope of scopes) cleanupResponsesStream(scope);
  scopes.clear();
});

describe('Gemini to native Responses requests', () => {
  it('uses instructions/input and flat tools without Chat Completions fields or input mutation', () => {
    const body = {
      systemInstruction: { parts: [{ text: 'System policy.' }] },
      contents: [
        { role: 'developer', parts: [{ text: 'Developer policy.' }] },
        { role: 'user', parts: [{ text: 'Hello.' }] },
        { role: 'model', parts: [{ text: 'Unsigned private thought.', thought: true }, { text: 'Welcome.' }] },
      ],
      generationConfig: { maxOutputTokens: 500, temperature: 0.2, topP: 0.8 },
      tools: [
        {
          functionDeclarations: [
            {
              name: 'inspect',
              description: 'Inspect an item.',
              parametersJsonSchema: {
                type: 'OBJECT',
                properties: { path: { type: 'STRING', minLength: '1' } },
                required: ['path'],
              },
            },
          ],
        },
      ],
    };
    const original = structuredClone(body);
    const result = mapGeminiToResponses(body, 'responses-model', 'request-a');
    expect(result).toMatchObject({
      model: 'responses-model',
      instructions: 'System policy.\nDeveloper policy.',
      store: false,
      include: ['reasoning.encrypted_content'],
      max_output_tokens: 500,
      temperature: 0.2,
      top_p: 0.8,
      input: [
        { type: 'message', role: 'user', content: 'Hello.' },
        { type: 'message', role: 'assistant', content: 'Welcome.' },
      ],
      tools: [
        {
          type: 'function',
          name: 'inspect',
          parameters: { type: 'object', properties: { path: { type: 'string', minLength: 1 } } },
        },
      ],
    });
    expect(result).not.toHaveProperty('messages');
    expect(result).not.toHaveProperty('max_tokens');
    expect(result.tools![0]).not.toHaveProperty('function');
    expect(JSON.stringify(result)).not.toContain('Unsigned private thought');
    expect(body).toEqual(original);
  });

  it('preserves explicit parallel call IDs and sends split outputs before their feedback and nested images', () => {
    const body = {
      contents: [
        {
          role: 'model',
          parts: [
            { text: 'Checking both.' },
            { functionCall: { id: 'a', name: 'inspect', args: { path: 'a.txt' } } },
            { functionCall: { id: 'b', name: 'inspect', args: { path: 'b.txt' } } },
          ],
        },
        {
          role: 'user',
          parts: [
            { text: 'First result failed.' },
            {
              functionResponse: {
                name: 'inspect',
                id: 'b',
                response: { error: 'denied' },
                parts: [{ inlineData: { mimeType: 'image/png', data: 'aGVsbG8=' } }],
              },
            },
          ],
        },
        {
          role: 'user',
          parts: [{ functionResponse: { name: 'inspect', response: 'found' } }, { text: 'Retry safely.' }],
        },
      ],
    };
    const result = mapGeminiToResponses(body, 'responses-model', 'history');
    expect(result.input).toEqual([
      { type: 'message', role: 'assistant', content: 'Checking both.' },
      { type: 'function_call', call_id: 'a', name: 'inspect', arguments: '{"path":"a.txt"}' },
      { type: 'function_call', call_id: 'b', name: 'inspect', arguments: '{"path":"b.txt"}' },
      { type: 'function_call_output', call_id: 'b', output: '{"error":"denied"}' },
      { type: 'function_call_output', call_id: 'a', output: 'found' },
      {
        type: 'message',
        role: 'user',
        content: [
          { type: 'input_text', text: 'First result failed.' },
          { type: 'input_image', image_url: 'data:image/png;base64,aGVsbG8=' },
          { type: 'input_text', text: 'Retry safely.' },
        ],
      },
    ]);
  });

  it('generates an ID once for ID-less call history and matches its output locally', () => {
    const body = {
      contents: [
        { role: 'model', parts: [{ functionCall: { name: 'inspect', args: {} } }] },
        { role: 'user', parts: [{ functionResponse: { name: 'inspect', response: null } }] },
      ],
    };
    const result = mapGeminiToResponses(body, 'model');
    expect(result.input[0].call_id).toMatch(/^call_/);
    expect(result.input[1].call_id).toBe(result.input[0].call_id);
    expect(() => mapGeminiToResponses({ contents: [body.contents[1]] }, 'model', 'unrelated')).toThrow(
      'no matching call ID',
    );
  });

  it('maps HTTP and inline images to input_image and rejects assistant/system images', () => {
    const inlineData = { mimeType: 'image/png', data: 'aGVsbG8=' };
    const fileData = { mimeType: 'image/jpeg', fileUri: 'https://example.invalid/photo.jpg' };
    const result = mapGeminiToResponses(
      { contents: [{ role: 'user', parts: [{ text: 'Compare.' }, { inlineData }, { fileData }] }] },
      'vision',
    );
    expect(result.input[0].content).toEqual([
      { type: 'input_text', text: 'Compare.' },
      { type: 'input_image', image_url: 'data:image/png;base64,aGVsbG8=' },
      { type: 'input_image', image_url: fileData.fileUri },
    ]);
    expect(() => mapGeminiToResponses({ contents: [{ role: 'model', parts: [{ inlineData }] }] }, 'vision')).toThrow(
      'only supported in user',
    );
    expect(() => mapGeminiToResponses({ systemInstruction: { parts: [{ inlineData }] } }, 'vision')).toThrow(
      'only supported in user',
    );
  });

  it.each([
    [{ reasoningEffort: 'HIGH' }, { effort: 'high' }],
    [{ reasoning_effort: 'max' }, { effort: 'high' }],
    [{ reasoning: { effort: 'xhigh', summary: 'auto' } }, { effort: 'xhigh', summary: 'auto' }],
    [{ generationConfig: { thinkingConfig: { thinkingLevel: 'MINIMAL' } } }, { effort: 'minimal' }],
    [{ generationConfig: { thinkingConfig: { thinkingBudget: 0 } } }, { effort: 'none' }],
    [{ generationConfig: { thinkingConfig: { thinkingBudget: -1 } } }, undefined],
  ])('maps reasoning options from %j', (body, reasoning) => {
    expect(mapGeminiToResponses(body, 'reasoner').reasoning).toEqual(reasoning);
  });

  it('maps native function tool choice and preserves schema references', () => {
    const body = {
      tools: [
        {
          functionDeclarations: [
            {
              name: 'inspect',
              parametersJsonSchema: {
                type: 'object',
                $defs: { path: { type: 'string' } },
                properties: { path: { $ref: '#/$defs/path' } },
                additionalProperties: false,
              },
            },
          ],
        },
      ],
      toolConfig: { functionCallingConfig: { mode: 'ANY', allowedFunctionNames: ['inspect'] } },
    };
    const result = mapGeminiToResponses(body, 'model');
    expect(result.tool_choice).toEqual({ type: 'function', name: 'inspect' });
    expect(result.tools![0].parameters).toEqual(body.tools[0].functionDeclarations[0].parametersJsonSchema);
  });
});

describe('Responses JSON to Gemini', () => {
  it('preserves reasoning, text, tool calls, cached/reasoning usage and generated images', () => {
    const result = mapResponsesToGemini(
      {
        id: 'resp_a',
        model: 'responses-model',
        status: 'completed',
        output: [
          {
            id: 'rs_a',
            type: 'reasoning',
            summary: [{ type: 'summary_text', text: 'Inspect first.' }],
            encrypted_content: 'opaque-a',
          },
          { id: 'msg_a', type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Checking.' }] },
          { id: 'fc_a', type: 'function_call', call_id: 'call_a', name: 'inspect', arguments: '{"path":"a.txt"}' },
          { type: 'image_generation_call', result: 'aGVsbG8=', output_format: 'webp' },
        ],
        usage: {
          input_tokens: 20,
          output_tokens: 12,
          total_tokens: 32,
          input_tokens_details: { cached_tokens: 5 },
          output_tokens_details: { reasoning_tokens: 7 },
        },
      },
      'request',
    );
    expect(result.candidates[0]).toMatchObject({
      finishReason: 'STOP',
      content: {
        role: 'model',
        parts: [
          { text: 'Inspect first.', thought: true, thoughtSignature: expect.any(String) },
          { text: 'Checking.' },
          { functionCall: { id: 'call_a', name: 'inspect', args: { path: 'a.txt' } } },
          { inlineData: { mimeType: 'image/webp', data: 'aGVsbG8=' } },
        ],
      },
    });
    expect(result.usageMetadata).toEqual({
      promptTokenCount: 20,
      candidatesTokenCount: 12,
      totalTokenCount: 32,
      cachedContentTokenCount: 5,
      thoughtsTokenCount: 7,
    });
  });

  it('round-trips native reasoning next to its own tool turn without a global model cache', () => {
    const response = mapResponsesToGemini(
      {
        model: 'responses-model',
        status: 'completed',
        output: [
          {
            id: 'rs_a',
            type: 'reasoning',
            summary: [{ type: 'summary_text', text: 'Only turn A.' }],
            encrypted_content: 'opaque-a',
          },
          { id: 'fc_a', type: 'function_call', call_id: 'call_a', name: 'inspect', arguments: '{}' },
        ],
      },
      'response-a',
    );
    const history = {
      contents: [
        { role: 'model', parts: response.candidates[0].content.parts },
        { role: 'user', parts: [{ functionResponse: { id: 'call_a', name: 'inspect', response: 'ok' } }] },
        { role: 'model', parts: [{ text: 'Unsigned unrelated thought.', thought: true }, { text: 'Done.' }] },
      ],
    };
    const request = mapGeminiToResponses(history, 'responses-model', 'new-request');
    expect(request.input).toEqual([
      {
        type: 'reasoning',
        id: 'rs_a',
        summary: [{ type: 'summary_text', text: 'Only turn A.' }],
        encrypted_content: 'opaque-a',
      },
      { type: 'function_call', call_id: 'call_a', name: 'inspect', arguments: '{}' },
      { type: 'function_call_output', call_id: 'call_a', output: 'ok' },
      { type: 'message', role: 'assistant', content: 'Done.' },
    ]);
    expect(mapGeminiToResponses(history, 'different-model').input.some((item) => item.type === 'reasoning')).toBe(
      false,
    );
    expect(
      mapGeminiToResponses({ contents: [{ role: 'user', parts: [{ text: 'Separate request.' }] }] }, 'responses-model')
        .input,
    ).toEqual([{ type: 'message', role: 'user', content: 'Separate request.' }]);
  });

  it('keeps encrypted reasoning even when no readable summary is supplied', () => {
    const result = mapResponsesToGemini(
      { output: [{ type: 'reasoning', id: 'rs_hidden', summary: [], encrypted_content: 'opaque' }] },
      'hidden',
    );
    expect(result.candidates[0].content.parts).toEqual([
      { text: '', thought: true, thoughtSignature: expect.any(String) },
    ]);
  });

  it('uses the current declared tool schema for args without inventing aliases or converting tools', () => {
    const schemas = collectToolSchemas({
      tools: [
        {
          functionDeclarations: [
            { name: 'read_file', parameters: { type: 'object', properties: { path: { type: 'string' } } } },
          ],
        },
      ],
    });
    const result = mapResponsesToGemini(
      { output: [{ type: 'function_call', call_id: 'read', name: 'read_file', arguments: '{"path":"a.txt"}' }] },
      'schema',
      schemas,
    );
    expect(result.candidates[0].content.parts[0].functionCall!.args).toEqual({ path: 'a.txt' });
  });

  it.each([
    [{ status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' }, output: [] }, 'MAX_TOKENS'],
    [{ status: 'incomplete', incomplete_details: { reason: 'content_filter' }, output: [] }, 'SAFETY'],
    [
      { status: 'completed', output: [{ type: 'message', content: [{ type: 'refusal', refusal: 'Cannot comply.' }] }] },
      'SAFETY',
    ],
  ])('maps terminal finish reasons', (response, expected) => {
    expect(mapResponsesToGemini(response, 'finish').candidates[0].finishReason).toBe(expected);
  });

  it('rejects Chat Completions objects, errors and malformed tool JSON', () => {
    expect(() => mapResponsesToGemini({ choices: [{ message: { content: 'Not Responses.' } }] }, 'chat')).toThrow(
      'expected output items',
    );
    expect(() => mapResponsesToGemini({ status: 'failed', error: { message: 'provider failure' } }, 'error')).toThrow(
      'provider failure',
    );
    for (const args of ['{bad', 'null', '[]', '"text"'])
      expect(() =>
        mapResponsesToGemini(
          { output: [{ type: 'function_call', call_id: 'bad', name: 'inspect', arguments: args }] },
          'bad',
        ),
      ).toThrow(/arguments/);
  });
});

describe('native Responses named SSE translation', () => {
  it('emits text deltas once across done/item/completed snapshots and preserves terminal usage', () => {
    const chunks = [
      stream('text', created()),
      stream('text', {
        event: 'response.output_text.delta',
        data: JSON.stringify({ output_index: 0, content_index: 0, delta: 'Hel', sequence_number: 1 }),
      }),
      stream(
        'text',
        'event: response.output_text.delta\ndata: {"output_index":0,"content_index":0,"delta":"lo","sequence_number":2}\n\n',
      ),
      stream('text', {
        type: 'response.output_text.delta',
        output_index: 0,
        content_index: 0,
        delta: 'lo',
        sequence_number: 2,
      }),
      stream('text', { type: 'response.output_text.done', output_index: 0, content_index: 0, text: 'Hello' }),
      stream('text', {
        type: 'response.output_item.done',
        output_index: 0,
        item: { id: 'msg', type: 'message', content: [{ type: 'output_text', text: 'Hello' }] },
      }),
      stream('text', {
        type: 'response.completed',
        response: {
          status: 'completed',
          output: [{ id: 'msg', type: 'message', content: [{ type: 'output_text', text: 'Hello' }] }],
          usage: { input_tokens: 4, output_tokens: 2 },
        },
      }),
    ];
    expect(parts(chunks)).toEqual([{ text: 'Hel' }, { text: 'lo' }]);
    expect(chunks.at(-1)).toMatchObject({
      finishReason: 'STOP',
      usageMetadata: { promptTokenCount: 4, candidatesTokenCount: 2, totalTokenCount: 6 },
    });
    expect(stream('text', { type: 'response.completed', response: { output: [] } })).toBeNull();
    expect(stream('text', '[DONE]')).toBeNull();
  });

  it('recovers a final text suffix when the provider skips a delta', () => {
    stream('suffix', { type: 'response.output_text.delta', output_index: 0, delta: 'Hello' });
    const result = stream('suffix', {
      type: 'response.completed',
      response: {
        status: 'completed',
        output: [{ id: 'msg', type: 'message', content: [{ type: 'output_text', text: 'Hello world' }] }],
      },
    });
    expect(result?.content.parts).toEqual([{ text: ' world' }]);
  });

  it('accumulates fragmented parallel arguments without appending done snapshots or emitting calls twice', () => {
    const events = [
      created(),
      toolAdded(),
      toolAdded('fc_b', 'call_b', 1),
      {
        type: 'response.function_call_arguments.delta',
        output_index: 0,
        item_id: 'fc_a',
        delta: '{"path":',
        sequence_number: 4,
      },
      {
        type: 'response.function_call_arguments.delta',
        output_index: 0,
        item_id: 'fc_a',
        delta: '{"path":',
        sequence_number: 4,
      },
      { type: 'response.function_call_arguments.delta', output_index: 1, item_id: 'fc_b', delta: '{"path":"b.txt"}' },
      { type: 'response.function_call_arguments.delta', output_index: 0, item_id: 'fc_a', delta: '"a.txt"}' },
      {
        type: 'response.function_call_arguments.done',
        output_index: 0,
        item_id: 'fc_a',
        arguments: '{"path":"a.txt"}',
      },
      toolDone('{"path":"a.txt"}'),
      toolDone('{"path":"a.txt"}'),
      toolDone('{"path":"b.txt"}', 'fc_b', 'call_b', 1),
      {
        type: 'response.completed',
        response: {
          status: 'completed',
          output: [
            { type: 'function_call', id: 'fc_a', call_id: 'call_a', name: 'inspect', arguments: '{"path":"a.txt"}' },
            { type: 'function_call', id: 'fc_b', call_id: 'call_b', name: 'inspect', arguments: '{"path":"b.txt"}' },
          ],
          usage: { input_tokens: 8, output_tokens: 9 },
        },
      },
    ];
    const chunks = events.map((event) => stream('tools', event));
    expect(parts(chunks).map((part) => part.functionCall)).toEqual([
      { id: 'call_a', name: 'inspect', args: { path: 'a.txt' } },
      { id: 'call_b', name: 'inspect', args: { path: 'b.txt' } },
    ]);
    expect(chunks.at(-1)?.finishReason).toBe('STOP');
    expect(chunks.at(-1)?.usageMetadata?.totalTokenCount).toBe(17);
  });

  it('flushes arguments.done on completed and only uses native call_id for a matching tool result', () => {
    stream('flush-tool', toolAdded());
    stream('flush-tool', {
      type: 'response.function_call_arguments.done',
      output_index: 0,
      item_id: 'fc_a',
      arguments: '{"value":1}',
    });
    const result = stream('flush-tool', { type: 'response.completed', response: { status: 'completed' } });
    expect(result?.content.parts).toEqual([{ functionCall: { id: 'call_a', name: 'inspect', args: { value: 1 } } }]);
  });

  it('retains readable reasoning deltas and encrypted reasoning once beside its own tool call', () => {
    stream('reasoning', created());
    stream('reasoning', {
      type: 'response.output_item.added',
      output_index: 0,
      item: { id: 'rs_a', type: 'reasoning', summary: [] },
    });
    const a = stream('reasoning', {
      type: 'response.reasoning_summary_text.delta',
      output_index: 0,
      item_id: 'rs_a',
      summary_index: 0,
      delta: 'Inspect ',
    });
    const b = stream('reasoning', {
      type: 'response.reasoning_summary_text.delta',
      output_index: 0,
      item_id: 'rs_a',
      summary_index: 0,
      delta: 'carefully.',
    });
    const native = {
      id: 'rs_a',
      type: 'reasoning',
      summary: [{ type: 'summary_text', text: 'Inspect carefully.' }],
      encrypted_content: 'opaque',
    };
    const c = stream('reasoning', { type: 'response.output_item.done', output_index: 0, item: native });
    const d = stream('reasoning', toolDone('{}', 'fc', 'call', 1));
    const end = stream('reasoning', {
      type: 'response.completed',
      response: {
        status: 'completed',
        output: [native, { id: 'fc', type: 'function_call', call_id: 'call', name: 'inspect', arguments: '{}' }],
      },
    });
    const all = parts([a, b, c, d, end]);
    expect(
      all
        .filter((part) => part.thought)
        .map((part) => part.text)
        .join(''),
    ).toBe('Inspect carefully.');
    expect(all.filter((part) => part.thoughtSignature)).toHaveLength(1);
    const replay = mapGeminiToResponses({ contents: [{ role: 'model', parts: all }] }, 'responses-model');
    expect(replay.input).toEqual([
      native,
      { type: 'function_call', call_id: 'call', name: 'inspect', arguments: '{}' },
    ]);
  });

  it('isolates concurrent request scopes even when response, stream and item IDs are identical', () => {
    stream('request-a', created());
    stream('request-b', created());
    stream('request-a', toolAdded());
    stream('request-b', toolAdded());
    stream('request-a', {
      type: 'response.function_call_arguments.delta',
      output_index: 0,
      item_id: 'fc_a',
      delta: '{"request":"A"}',
    });
    stream('request-b', {
      type: 'response.function_call_arguments.delta',
      output_index: 0,
      item_id: 'fc_a',
      delta: '{"request":"B"}',
    });
    const a = stream('request-a', { type: 'response.completed', response: { status: 'completed' } });
    const b = stream('request-b', { type: 'response.completed', response: { status: 'completed' } });
    expect(a?.content.parts[0].functionCall?.args).toEqual({ request: 'A' });
    expect(b?.content.parts[0].functionCall?.args).toEqual({ request: 'B' });
  });

  it('isolates distinct streams within a request and abort cleanup discards all its pending state', () => {
    for (const key of ['one', 'two']) {
      stream('abort', toolAdded(), key);
      stream('abort', { type: 'response.function_call_arguments.delta', output_index: 0, delta: '{"old":true}' }, key);
    }
    cleanupResponsesStream('abort', 'one');
    const one = stream('abort', { type: 'response.completed', response: { status: 'completed' } }, 'one');
    expect(one?.content.parts).toEqual([]);
    const two = stream('abort', { type: 'response.completed', response: { status: 'completed' } }, 'two');
    expect(two?.content.parts[0].functionCall?.args).toEqual({ old: true });
    cleanupResponsesStream('abort');
    expect(
      stream('abort', { type: 'response.completed', response: { status: 'completed' } }, 'two')?.content.parts,
    ).toEqual([]);
  });

  it.each([
    { type: 'response.failed', response: { error: { message: 'failed cleanly' } } },
    { type: 'response.cancelled' },
    { type: 'error', message: 'failed cleanly' },
  ])('cleans pending tools on terminal errors: %j', (event) => {
    stream('error', toolAdded());
    stream('error', { type: 'response.function_call_arguments.delta', output_index: 0, delta: '{"old":true}' });
    expect(() => stream('error', event)).toThrow();
    expect(stream('error', { type: 'response.completed', response: { status: 'completed' } })?.content.parts).toEqual(
      [],
    );
  });

  it('cleans state when a named event has malformed JSON or tool arguments are invalid', () => {
    stream('invalid', toolAdded());
    expect(() => stream('invalid', { event: 'response.output_text.delta', data: '{bad' })).toThrow();
    expect(stream('invalid', { type: 'response.completed', response: { status: 'completed' } })?.content.parts).toEqual(
      [],
    );
    cleanupResponsesStream('invalid');
    stream('invalid', toolAdded());
    expect(() => stream('invalid', toolDone('{invalid'))).toThrow('invalid JSON');
    expect(stream('invalid', { type: 'response.completed', response: { status: 'completed' } })?.content.parts).toEqual(
      [],
    );
  });

  it('returns incomplete finish/usage and handles usage-only completion', () => {
    const result = stream('incomplete', {
      type: 'response.incomplete',
      response: {
        status: 'incomplete',
        incomplete_details: { reason: 'max_output_tokens' },
        output: [],
        usage: { input_tokens: 10, output_tokens: 5, output_tokens_details: { reasoning_tokens: 3 } },
      },
    });
    expect(result).toMatchObject({
      content: { parts: [] },
      finishReason: 'MAX_TOKENS',
      usageMetadata: { totalTokenCount: 15, thoughtsTokenCount: 3 },
    });
  });

  it('does not execute a budget-truncated tool call in JSON or SSE responses', () => {
    const incomplete = {
      status: 'incomplete',
      incomplete_details: { reason: 'max_output_tokens' },
      output: [
        {
          id: 'fc_a',
          type: 'function_call',
          status: 'incomplete',
          call_id: 'call_a',
          name: 'inspect',
          arguments: '{\"path\":',
        },
      ],
    };
    expect(mapResponsesToGemini(incomplete, 'truncated').candidates[0]).toMatchObject({
      finishReason: 'MAX_TOKENS',
      content: { parts: [] },
    });
    stream('truncated', { ...toolAdded(), item: { ...toolAdded().item, status: 'in_progress' } });
    stream('truncated', { type: 'response.function_call_arguments.delta', output_index: 0, delta: '{\"path\":' });
    expect(
      stream('truncated', { type: 'response.output_item.done', output_index: 0, item: incomplete.output[0] }),
    ).toBeNull();
    expect(stream('truncated', { type: 'response.incomplete', response: incomplete })).toMatchObject({
      finishReason: 'MAX_TOKENS',
      content: { parts: [] },
    });
  });

  it('maps streamed refusal to SAFETY without repeating its completed snapshot', () => {
    const a = stream('refusal', {
      type: 'response.refusal.delta',
      output_index: 0,
      content_index: 0,
      delta: 'Cannot comply.',
    });
    const b = stream('refusal', {
      type: 'response.completed',
      response: {
        status: 'completed',
        output: [{ id: 'msg_refuse', type: 'message', content: [{ type: 'refusal', refusal: 'Cannot comply.' }] }],
      },
    });
    expect(parts([a, b])).toEqual([{ text: 'Cannot comply.' }]);
    expect(b?.finishReason).toBe('SAFETY');
  });

  it('treats item.done as completion when a compatible provider omits its item status', () => {
    stream('item-status', { ...toolAdded(), item: { ...toolAdded().item, status: 'in_progress' } });
    expect(stream('item-status', toolDone('{}'))?.content.parts).toEqual([
      { functionCall: { name: 'inspect', id: 'call_a', args: {} } },
    ]);
  });

  it('ignores Chat Completions and keeps generated images in output item/completed snapshots once', () => {
    expect(stream('images', { choices: [{ delta: { content: 'not Responses' } }] })).toBeNull();
    const image = { id: 'image_1', type: 'image_generation_call', result: 'aGVsbG8=', output_format: 'png' };
    const first = stream('images', { type: 'response.output_item.done', output_index: 0, item: image });
    const end = stream('images', { type: 'response.completed', response: { status: 'completed', output: [image] } });
    expect(parts([first, end])).toEqual([{ inlineData: { mimeType: 'image/png', data: 'aGVsbG8=' } }]);
  });
});
