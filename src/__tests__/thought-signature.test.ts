import { describe, expect, it } from 'vitest';
import { stripProviderReplaySignatures } from '../proxy/thoughtSignatures';
import { isProviderReplaySignature, mapResponsesToGemini } from '../proxy/translators/responses';
import { mapGeminiToGoogle, mapGoogleChunkToGemini } from '../proxy/translators/google';

const importedCallSignature = 'skip_thought_signature_validator';

/** The exact token the OpenAI Responses translator invents for its own replay. */
function replaySignature(model = 'responses-model'): string {
  const mapped = mapResponsesToGemini(
    {
      model,
      status: 'completed',
      output: [{ id: 'rs_a', type: 'reasoning', summary: [{ type: 'summary_text', text: 'Inspect first.' }] }],
    },
    'request',
  );
  const part = mapped.candidates[0].content.parts.find((item) => item.thoughtSignature);
  return part!.thoughtSignature!;
}

function body(contents: unknown[]): Buffer {
  return Buffer.from(JSON.stringify({ model: 'gemini-4-neon-xhigh', request: { contents } }), 'utf8');
}

describe('native request thought signatures', () => {
  it('recognises only the token this proxy invents', () => {
    expect(isProviderReplaySignature(replaySignature())).toBe(true);
    // A Google-issued signature is opaque base64 too; it must never be classified as ours.
    expect(isProviderReplaySignature(Buffer.from('google-issued-blob').toString('base64'))).toBe(false);
    expect(isProviderReplaySignature('not base64 at all!!')).toBe(false);
    expect(isProviderReplaySignature(undefined)).toBe(false);
    expect(isProviderReplaySignature(42)).toBe(false);
  });

  it('removes the invented signature from replayed history and keeps the reasoning text', () => {
    const signature = replaySignature();
    const outbound = stripProviderReplaySignatures(
      body([
        { role: 'user', parts: [{ text: 'hello' }] },
        { role: 'model', parts: [{ text: 'Inspect first.', thought: true, thoughtSignature: signature }] },
      ]),
    );
    expect(outbound).toBeDefined();
    const parsed = JSON.parse(outbound!.toString('utf8')) as {
      request: { contents: { role: string; parts: Record<string, unknown>[] }[] };
    };
    expect(parsed.request.contents[1].parts).toEqual([{ text: 'Inspect first.', thought: true }]);
    expect(JSON.stringify(parsed)).not.toContain(signature);
  });

  it('removes a signature-only part and the empty turn it leaves behind', () => {
    const signature = replaySignature();
    const outbound = stripProviderReplaySignatures(
      body([
        { role: 'user', parts: [{ text: 'hi' }] },
        { role: 'model', parts: [{ text: '', thought: true, thoughtSignature: signature }] },
        { role: 'user', parts: [{ text: 'again' }] },
      ]),
    );
    const parsed = JSON.parse(outbound!.toString('utf8')) as { request: { contents: { role: string }[] } };
    expect(parsed.request.contents.map((item) => item.role)).toEqual(['user', 'user']);
  });

  it('replaces an invented tool-call signature with the Google compatibility marker', () => {
    const signature = replaySignature();
    const outbound = stripProviderReplaySignatures(
      body([
        { role: 'user', parts: [{ text: 'hi' }] },
        {
          role: 'model',
          parts: [{ functionCall: { id: 'call_a', name: 'inspect', args: { path: 'a.txt' } }, thoughtSignature: signature }],
        },
      ]),
    );
    const parsed = JSON.parse(outbound!.toString('utf8')) as {
      request: { contents: { parts: Record<string, unknown>[] }[] };
    };
    expect(parsed.request.contents[1].parts).toEqual([
      {
        functionCall: { id: 'call_a', name: 'inspect', args: { path: 'a.txt' } },
        thoughtSignature: importedCallSignature,
      },
    ]);
  });

  it('repairs signatureless sequential calls while preserving tools, results and envelope metadata', () => {
    const request = {
      contents: [
        { role: 'user', parts: [{ text: 'Continue the task.' }] },
        { role: 'model', parts: [{ functionCall: { name: 'default_api:update_steps', args: { steps: [] } } }] },
        { role: 'user', parts: [{ functionResponse: { name: 'default_api:update_steps', response: { ok: true } } }] },
        { role: 'model', parts: [{ functionCall: { name: 'inspect', args: { path: 'a.txt' } }, thoughtSignature: '' }] },
        { role: 'user', parts: [{ functionResponse: { name: 'inspect', response: { text: 'file' } } }] },
      ],
      tools: [{ functionDeclarations: [{ name: 'inspect' }, { name: 'default_api:update_steps' }] }],
      toolConfig: { functionCallingConfig: { mode: 'AUTO' } },
    };
    const original = { model: 'gemini-native', project: 'project', labels: { request: 'fixture' }, request };
    const outbound = stripProviderReplaySignatures(Buffer.from(JSON.stringify(original)));
    expect(outbound).toBeDefined();
    const expected = structuredClone(original);
    for (const index of [1, 3])
      Object.assign(expected.request.contents[index].parts[0], { thoughtSignature: importedCallSignature });
    expect(JSON.parse(outbound!.toString('utf8'))).toEqual(expected);
    expect(stripProviderReplaySignatures(outbound!)).toBeUndefined();
  });

  it('only adds the compatibility marker to the first call of an unsigned parallel batch', () => {
    const calls = [
      { functionCall: { id: 'a', name: 'inspect', args: { path: 'a.txt' } } },
      { functionCall: { id: 'b', name: 'inspect', args: { path: 'b.txt' } } },
    ];
    const outbound = stripProviderReplaySignatures(body([{ role: 'model', parts: calls }]));
    expect(outbound).toBeDefined();
    expect(JSON.parse(outbound!.toString('utf8')).request.contents[0].parts).toEqual([
      { ...calls[0], thoughtSignature: importedCallSignature },
      calls[1],
    ]);
  });

  it('preserves genuine signatures and the unsigned trailing calls of a native parallel batch', () => {
    const untouched = body([
      {
        role: 'model',
        parts: [
          { text: 'Inspect files.', thought: true, thoughtSignature: 'google-thought-signature' },
          { functionCall: { name: 'inspect', args: { path: 'a.txt' } }, thoughtSignature: 'google-call-signature' },
          { functionCall: { name: 'inspect', args: { path: 'b.txt' } } },
        ],
      },
    ]);
    expect(stripProviderReplaySignatures(untouched)).toBeUndefined();
  });

  it('normalizes the custom Google provider request without mutating its history', () => {
    const signature = replaySignature();
    const input = {
      contents: [
        { role: 'user', parts: [{ text: 'Inspect a file.' }] },
        { role: 'model', parts: [{ text: 'Inspect first.', thought: true, thoughtSignature: signature }] },
        { role: 'model', parts: [{ functionCall: { name: 'inspect', args: { path: 'a.txt' } } }] },
        { role: 'user', parts: [{ functionResponse: { name: 'inspect', response: { ok: true } } }] },
      ],
      tools: [{ functionDeclarations: [{ name: 'inspect' }] }],
      toolConfig: { functionCallingConfig: { mode: 'AUTO' } },
    };
    const snapshot = structuredClone(input);
    const result = mapGeminiToGoogle(input, 'gemini-native');
    expect(input).toEqual(snapshot);
    expect(result.contents![1].parts).toEqual([{ text: 'Inspect first.', thought: true }]);
    expect(result.contents![2].parts).toEqual([
      { functionCall: { name: 'inspect', args: { path: 'a.txt' } }, thoughtSignature: importedCallSignature },
    ]);
    expect(result.tools).toEqual(input.tools);
    expect(result).toHaveProperty('toolConfig', input.toolConfig);
    expect(result.contents![3]).toEqual(input.contents[3]);
    expect(JSON.stringify(result)).not.toContain(signature);
  });

  it('preserves Google signatures on tool calls and signature-only streaming parts', () => {
    for (const part of [
      { functionCall: { name: 'inspect', args: {} }, thoughtSignature: 'google-call-signature' },
      { text: '', thoughtSignature: 'google-final-signature' },
    ]) {
      const chunk = { candidates: [{ content: { role: 'model', parts: [part] } }] };
      expect(mapGoogleChunkToGemini(chunk, 'gemini-native')!.content).toEqual(chunk.candidates[0].content);
    }
  });

  it('keeps other part payloads and metadata after removing a provider replay token', () => {
    const signature = replaySignature();
    const payloads = [
      { executableCode: { language: 'PYTHON', code: 'print(1)' } },
      { codeExecutionResult: { outcome: 'OUTCOME_OK', output: '1' } },
      { customMetadata: { preserved: true } },
    ];
    const outbound = stripProviderReplaySignatures(body([
      { role: 'model', parts: payloads.map((part) => ({ ...part, thoughtSignature: signature })) },
    ]));
    expect(JSON.parse(outbound!.toString('utf8')).request.contents[0].parts).toEqual(payloads);
  });

  it('does not infer model roles or repair malformed function-call parts', () => {
    const untouched = body([
      null,
      [],
      { role: 'model', parts: [null, [], { functionCall: null }, { functionCall: [] }] },
      { parts: [{ functionCall: { name: 'inspect', args: {} } }] },
      { role: 'user', parts: [{ functionCall: { name: 'inspect', args: {} } }] },
      { role: 'model', parts: [] },
    ]);
    expect(stripProviderReplaySignatures(untouched)).toBeUndefined();
  });

  it('leaves a body without an invented signature byte-identical', () => {
    const untouched = body([
      { role: 'user', parts: [{ text: 'hello' }] },
      {
        role: 'model',
        parts: [{ text: 'Answer', thoughtSignature: Buffer.from('google-blob').toString('base64') }],
      },
    ]);
    expect(stripProviderReplaySignatures(untouched)).toBeUndefined();
    expect(stripProviderReplaySignatures(Buffer.from('not json'))).toBeUndefined();
    expect(stripProviderReplaySignatures(Buffer.alloc(0))).toBeUndefined();
  });
});
