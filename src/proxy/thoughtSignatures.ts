import { isProviderReplaySignature } from './translators/responses';

type JsonObject = Record<string, unknown>;
const IMPORTED_CALL_SIGNATURE = 'skip_thought_signature_validator';

function object(value: unknown): JsonObject | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as JsonObject) : undefined;
}

/**
 * Google cannot replay the opaque reasoning tokens this proxy creates for other providers.
 * Remove those tokens, but keep Google's own signatures on their original parts. Imported
 * tool history may have no Google signature at all; use Google's documented compatibility
 * marker only for the first call of such a batch. Later parallel calls normally have no
 * signature and must remain that way. A marker cannot recover the missing reasoning state.
 * https://docs.cloud.google.com/gemini/platform/models/capabilities/thinking/thought-signatures
 *
 * Copy only changed history so preparing a Google attempt never mutates another provider's replay.
 */
export function normalizeGoogleThoughtSignatures<T>(body: T): T {
  const root = object(body);
  if (!root || !Array.isArray(root.contents)) return body;
  let changed = false;
  const contents: unknown[] = [];
  for (const content of root.contents) {
    const record = object(content);
    if (!record || !Array.isArray(record.parts)) {
      contents.push(content);
      continue;
    }
    let firstCall = true;
    let changedParts = false;
    const parts: unknown[] = [];
    for (const part of record.parts) {
      let item = object(part);
      if (!item) {
        parts.push(part);
        continue;
      }
      if (isProviderReplaySignature(item.thoughtSignature)) {
        item = { ...item };
        delete item.thoughtSignature;
        changedParts = true;
        // A signature-only streaming part becomes empty after its foreign token is removed.
        if (
          !(typeof item.text === 'string' && item.text.length > 0) &&
          Object.keys(item).every((key) => key === 'text' || key === 'thought')
        )
          continue;
      }
      if (record.role === 'model' && object(item.functionCall) && firstCall) {
        firstCall = false;
        if (typeof item.thoughtSignature !== 'string' || !item.thoughtSignature.length) {
          item = { ...item, thoughtSignature: IMPORTED_CALL_SIGNATURE };
          changedParts = true;
        }
      }
      parts.push(item);
    }
    // Dropping the only part must not leave an empty turn in Google's history.
    if (!parts.length && changedParts) changed = true;
    else if (changedParts) {
      changed = true;
      contents.push({ ...record, parts });
    } else contents.push(content);
  }
  return changed ? ({ ...root, contents } as T) : body;
}

/** Normalize both native Cloud Code envelopes and direct Gemini requests before forwarding. */
export function stripProviderReplaySignatures(body: Buffer): Buffer | undefined {
  if (!body.length) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(body.toString('utf8'));
  } catch {
    return undefined;
  }
  const root = object(parsed);
  if (!root) return undefined;
  const envelope = object(root.request) || root;
  const normalized = normalizeGoogleThoughtSignatures(envelope);
  if (normalized === envelope) return undefined;
  return Buffer.from(JSON.stringify(envelope === root ? normalized : { ...root, request: normalized }), 'utf8');
}
