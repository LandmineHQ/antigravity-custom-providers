export interface NativeModelRedirect {
    sourceModel: string;
    targetModel: string;
    enabled: boolean;
}
export interface NativeModelRedirectConfig {
    version: 1;
    redirects: NativeModelRedirect[];
}
export declare const NATIVE_MODEL_REDIRECTS_FILE = "native_model_redirects.json";
export declare function readNativeModelRedirects(directory: string): NativeModelRedirectConfig;
export declare function saveNativeModelRedirects(directory: string, payload: unknown, models: {
    name: string;
    enabled?: boolean;
}[]): NativeModelRedirectConfig;
//# sourceMappingURL=nativeModelRedirects.d.ts.map