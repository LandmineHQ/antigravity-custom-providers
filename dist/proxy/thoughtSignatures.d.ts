/**
 * Google accepts only the thought signatures it issued. A signature this proxy invents so an
 * OpenAI Responses reasoning item can be replayed to its own provider decodes as a foreign blob and
 * makes a native request fail with INVALID_THOUGHT_SIGNATURE, so it is removed before that request
 * reaches Google. The reasoning text stays; a part that held nothing else is dropped.
 */
export declare function stripProviderReplaySignatures(body: Buffer): Buffer | undefined;
//# sourceMappingURL=thoughtSignatures.d.ts.map