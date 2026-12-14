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
export declare function normalizeGoogleThoughtSignatures<T>(body: T): T;
/** Normalize both native Cloud Code envelopes and direct Gemini requests before forwarding. */
export declare function stripProviderReplaySignatures(body: Buffer): Buffer | undefined;
//# sourceMappingURL=thoughtSignatures.d.ts.map