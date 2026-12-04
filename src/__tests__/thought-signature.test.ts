import { describe, expect, it } from 'vitest';
import { stripProviderReplaySignatures } from '../proxy/thoughtSignatures';
import { isProviderReplaySignature, mapResponsesToGemini } from '../proxy/translators/responses';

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

  it('keeps a tool call that carried the invented signature and only drops the signature', () => {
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
      { functionCall: { id: 'call_a', name: 'inspect', args: { path: 'a.txt' } } },
    ]);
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
