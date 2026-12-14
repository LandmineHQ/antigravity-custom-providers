import { type ToolSchemas } from './utils';
type Json = Record<string, unknown>;
interface GeminiPart {
    text?: string;
    thought?: boolean;
    thoughtSignature?: string;
    functionCall?: {
        name: string;
        args: Record<string, unknown>;
        id?: string;
    };
    functionResponse?: {
        name: string;
        response: unknown;
        id?: string;
        parts?: GeminiPart[];
    };
    inlineData?: {
        mimeType: string;
        data: string;
    };
    fileData?: {
        mimeType?: string;
        fileUri: string;
    };
}
export interface ResponsesUsageMetadata {
    promptTokenCount: number;
    candidatesTokenCount: number;
    totalTokenCount: number;
    cachedContentTokenCount?: number;
    thoughtsTokenCount?: number;
}
export interface ResponsesGeminiCandidate {
    content: {
        parts: GeminiPart[];
        role: 'model';
    };
    finishReason: string;
    index: number;
    /** The stream caller moves this to the Gemini response envelope. */
    usageMetadata?: ResponsesUsageMetadata;
}
export interface ResponsesRequestBody extends Json {
    model: string;
    input: Json[];
    instructions?: string;
    tools?: Json[];
    reasoning?: Json;
}
/** Decode a proxy-invented Responses reasoning token if it replays for this model. */
export declare function decodeResponsesReplayReasoning(value: unknown, model?: string): Json | undefined;
/**
 * True when this `thoughtSignature` is the opaque token this proxy invents so an OpenAI Responses
 * reasoning item survives in Gemini-shaped history. Google validates the signatures it issued and
 * rejects a foreign blob with INVALID_THOUGHT_SIGNATURE, so a native request must not carry one.
 */
export declare function isProviderReplaySignature(value: unknown): boolean;
export declare function mapGeminiToResponses(body: unknown, modelName: string, _stateKey?: string): ResponsesRequestBody;
export declare function mapResponsesToGemini(response: unknown, _stateKey: string, toolSchemas?: ToolSchemas): {
    candidates: ResponsesGeminiCandidate[];
    usageMetadata?: ResponsesUsageMetadata;
};
/** Call in the request's finally block on completion, disconnect, abort, or parse failure. */
export declare function cleanupResponsesStream(stateKey: string, streamKey?: string): void;
export declare function mapResponsesChunkToGemini(chunk: unknown, stateKey: string, streamKey?: string, toolSchemas?: ToolSchemas): ResponsesGeminiCandidate | null;
export {};
//# sourceMappingURL=responses.d.ts.map