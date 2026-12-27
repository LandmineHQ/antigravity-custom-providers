import { localFilePath } from '../loopbackSecurity';
export { localFilePath };
export interface GeminiImagePart {
    inlineData?: {
        mimeType: string;
        data: string;
    };
    fileData?: {
        mimeType?: string;
        fileUri: string;
    };
}
type ImageMimeType = 'image/jpeg' | 'image/png' | 'image/gif' | 'image/webp';
export type ImageSource = {
    type: 'base64';
    media_type: ImageMimeType;
    data: string;
} | {
    type: 'url';
    url: string;
};
export declare function hasImagePart(part: GeminiImagePart): boolean;
export declare function assertUserImageParts(parts: GeminiImagePart[], role: string): void;
/**
 * A function response may itself carry parts. The language server reports media
 * produced by a tool execution as `functionResponse.parts[].inlineData`, because
 * the response payload is a JSON Struct and cannot hold image bytes itself.
 */
export interface GeminiNestedFunctionResponse {
    parts?: GeminiImagePart[];
}
export declare function omitUnsupportedToolImages<T extends {
    contents?: unknown[];
}>(body: T, supportsImages: boolean): T;
/**
 * Automatic checkpoint/summarization requests replay the whole conversation, including
 * historical user attachments. A text-only model rejects that request with HTTP 400
 * forever because the user cannot easily remove images from an existing transcript.
 * Replace direct user-message image parts with a text placeholder for this guard only;
 * normal user turns keep their images via omitUnsupportedToolImages and the translators.
 */
export declare function omitUnsupportedUserImages<T extends {
    contents?: unknown[];
}>(body: T, supportsImages: boolean): T;
export declare function nestedFunctionResponseParts(part: {
    functionResponse?: GeminiNestedFunctionResponse;
}): GeminiImagePart[];
/** Never fetch remote URLs here; the selected provider resolves them. */
export declare function getImageSource(part: GeminiImagePart): ImageSource | undefined;
//# sourceMappingURL=images.d.ts.map