import { isProviderReplaySignature } from './translators/responses';

/**
 * Google accepts only the thought signatures it issued. A signature this proxy invents so an
 * OpenAI Responses reasoning item can be replayed to its own provider decodes as a foreign blob and
 * makes a native request fail with INVALID_THOUGHT_SIGNATURE, so it is removed before that request
 * reaches Google. The reasoning text stays; a part that held nothing else is dropped.
 */
export function stripProviderReplaySignatures(body: Buffer): Buffer | undefined {
  if (!body.length) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(body.toString('utf8'));
  } catch {
    return undefined;
  }
  const root = parsed as Record<string, unknown> | null;
  if (!root || typeof root !== 'object') return undefined;
  const envelope = root.request && typeof root.request === 'object' ? (root.request as Record<string, unknown>) : root;
  if (!Array.isArray(envelope.contents)) return undefined;
  let changed = false;
  const contents: unknown[] = [];
  for (const content of envelope.contents as unknown[]) {
    if (!content || typeof content !== 'object' || !Array.isArray((content as Record<string, unknown>).parts)) {
      contents.push(content);
      continue;
    }
    const record = content as Record<string, unknown>;
    const parts = record.parts as unknown[];
    const kept = parts.filter((part) => {
      if (!part || typeof part !== 'object') return true;
      const item = part as Record<string, unknown>;
      if (!isProviderReplaySignature(item.thoughtSignature)) return true;
      delete item.thoughtSignature;
      changed = true;
      // The signature can also sit on the last part of a stream, which may be a tool call. Keep any
      // part that still carries content; an empty thought part is rejected by Google as well.
      return (
        (typeof item.text === 'string' && item.text.length > 0) ||
        'functionCall' in item ||
        'functionResponse' in item ||
        'inlineData' in item ||
        'fileData' in item
      );
    });
    if (kept.length !== parts.length) {
      record.parts = kept;
      changed = true;
    }
    // Dropping the only part would leave an empty turn, which Google rejects as malformed history.
    if (kept.length > 0) contents.push(record);
    else changed = true;
  }
  if (!changed) return undefined;
  envelope.contents = contents;
  return Buffer.from(JSON.stringify(parsed), 'utf8');
}
