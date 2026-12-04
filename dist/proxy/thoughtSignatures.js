"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.stripProviderReplaySignatures = stripProviderReplaySignatures;
const responses_1 = require("./translators/responses");
/**
 * Google accepts only the thought signatures it issued. A signature this proxy invents so an
 * OpenAI Responses reasoning item can be replayed to its own provider decodes as a foreign blob and
 * makes a native request fail with INVALID_THOUGHT_SIGNATURE, so it is removed before that request
 * reaches Google. The reasoning text stays; a part that held nothing else is dropped.
 */
function stripProviderReplaySignatures(body) {
    if (!body.length)
        return undefined;
    let parsed;
    try {
        parsed = JSON.parse(body.toString('utf8'));
    }
    catch {
        return undefined;
    }
    const root = parsed;
    if (!root || typeof root !== 'object')
        return undefined;
    const envelope = root.request && typeof root.request === 'object' ? root.request : root;
    if (!Array.isArray(envelope.contents))
        return undefined;
    let changed = false;
    const contents = [];
    for (const content of envelope.contents) {
        if (!content || typeof content !== 'object' || !Array.isArray(content.parts)) {
            contents.push(content);
            continue;
        }
        const record = content;
        const parts = record.parts;
        const kept = parts.filter((part) => {
            if (!part || typeof part !== 'object')
                return true;
            const item = part;
            if (!(0, responses_1.isProviderReplaySignature)(item.thoughtSignature))
                return true;
            delete item.thoughtSignature;
            changed = true;
            // The signature can also sit on the last part of a stream, which may be a tool call. Keep any
            // part that still carries content; an empty thought part is rejected by Google as well.
            return ((typeof item.text === 'string' && item.text.length > 0) ||
                'functionCall' in item ||
                'functionResponse' in item ||
                'inlineData' in item ||
                'fileData' in item);
        });
        if (kept.length !== parts.length) {
            record.parts = kept;
            changed = true;
        }
        // Dropping the only part would leave an empty turn, which Google rejects as malformed history.
        if (kept.length > 0)
            contents.push(record);
        else
            changed = true;
    }
    if (!changed)
        return undefined;
    envelope.contents = contents;
    return Buffer.from(JSON.stringify(parsed), 'utf8');
}
//# sourceMappingURL=thoughtSignatures.js.map