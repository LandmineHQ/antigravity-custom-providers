export declare const PROVIDER_APIS: readonly ["openai-completions", "openai-responses", "anthropic-messages", "google-generative-ai"];
export type ProviderApi = (typeof PROVIDER_APIS)[number];
/** Offered as one-click presets in the UI; configuration accepts any safe key. */
export declare const REASONING_EFFORTS: readonly ["off", "minimal", "low", "medium", "high", "xhigh", "max"];
export type PresetReasoningEffort = (typeof REASONING_EFFORTS)[number];
/** A selector key is free-form: the catalog suffix and the wire value both come from configuration. */
export type ReasoningEffort = string;
/** DSH-compatible selector keys mapped to their wire values; a null value omits the field. */
export type ReasoningEfforts = false | Record<ReasoningEffort, string | null>;
export type ProviderModelInput = 'text' | 'image';
export type ProviderNativeRole = 'orchestrator' | 'executor';
export interface ProviderModel {
    recordId: string;
    /** Editable upstream ID, deliberately not unique even within a provider. */
    id: string;
    name?: string;
    contextWindow?: number;
    maxTokens?: number;
    input?: ProviderModelInput[];
    reasoningEfforts?: ReasoningEfforts;
    defaultReasoningEffort?: ReasoningEffort;
    nativeRoles?: ProviderNativeRole[];
    enabled?: boolean;
    [key: string]: unknown;
}
export interface ProviderRecord {
    recordId: string;
    displayName?: string;
    baseURL: string;
    api: ProviderApi;
    apiKeyEnv?: string;
    enabled?: boolean;
    models: ProviderModel[];
    [key: string]: unknown;
}
export interface ModelTarget {
    kind: 'model';
    providerRecordId: string;
    modelRecordId: string;
    /** Explicit selector key; redirects never inherit a model's default or the native request's effort. */
    effort?: ReasoningEffort;
    [key: string]: unknown;
}
export type DefaultRoutingTarget = 'origin' | ModelTarget;
export type RoutingTarget = 'default' | DefaultRoutingTarget;
export interface RoutingRule {
    sourceModel: string;
    target: RoutingTarget;
    [key: string]: unknown;
}
export interface ProviderRouting {
    defaultTarget: DefaultRoutingTarget;
    /**
     * Opt-in policy for native generation that belongs to a child cascade and matches no configured
     * model. Absent or `origin` keeps Google's own model, which is the pre-existing behavior.
     */
    descendantNativeTarget?: DefaultRoutingTarget;
    rules: RoutingRule[];
    [key: string]: unknown;
}
export interface ProviderConfig {
    schemaVersion: 1;
    /** Editable provider IDs; references use recordId, never these keys. */
    providers: Record<string, ProviderRecord>;
    routing: ProviderRouting;
    [key: string]: unknown;
}
export interface ProviderConfigIssue {
    code: 'yaml-syntax' | 'invalid-structure' | 'invalid-field' | 'duplicate-record-id' | 'unsupported-fallback' | 'secret-field';
    path: string;
    message: string;
}
export interface ProviderConfigDiagnostic {
    code: 'provider-empty' | 'missing-provider' | 'missing-model' | 'provider-disabled' | 'model-disabled' | 'effort-unavailable' | 'effort-required' | 'default-effort-unavailable';
    path: string;
    message: string;
    providerRecordId?: string;
    modelRecordId?: string;
}
export declare class ProviderConfigError extends Error {
    readonly issues: ProviderConfigIssue[];
    constructor(issues: ProviderConfigIssue[]);
}
export interface NormalizeProviderConfigOptions {
    /** Injection keeps tests and migration previews deterministic; no file is written here. */
    createRecordId?: () => string;
}
export interface NormalizedProviderConfig {
    config: ProviderConfig;
    needsWriteback: boolean;
    /** These are unavailable targets, not reasons to reject an otherwise valid YAML update. */
    diagnostics: ProviderConfigDiagnostic[];
}
export interface ProviderConfigValidation {
    valid: boolean;
    errors: ProviderConfigIssue[];
    diagnostics: ProviderConfigDiagnostic[];
}
export type ResolvedModelTarget = {
    ok: true;
    providerId: string;
    provider: ProviderRecord;
    model: ProviderModel;
    effort?: ReasoningEffort;
} | {
    ok: false;
    diagnostic: ProviderConfigDiagnostic;
};
/** Selector keys are user-defined, so every layer validates the shape, never a fixed list. */
export declare function isReasoningEffortKey(value: unknown): value is ReasoningEffort;
/** Parse strictly; syntax and field errors reject the update, target diagnostics do not. */
export declare function parseProviderConfig(yaml: string, options?: NormalizeProviderConfigOptions): NormalizedProviderConfig;
export declare function normalizeProviderConfig(value: unknown, options?: NormalizeProviderConfigOptions): NormalizedProviderConfig;
/** Validation never allocates record IDs or mutates the supplied object. */
export declare function validateProviderConfig(value: unknown): ProviderConfigValidation;
/** Only a config with already assigned, unique UUIDs may be serialized. Unknown data is retained. */
export declare function serializeProviderConfig(config: ProviderConfig): string;
export declare function findProviderByRecordId(config: ProviderConfig, providerRecordId: string): {
    providerId: string;
    provider: ProviderRecord;
} | undefined;
/** Resolve only by stable UUID. An invalid target fails explicitly and never selects another model. */
export declare function resolveModelTarget(config: ProviderConfig, target: ModelTarget, path?: string): ResolvedModelTarget;
/** Apply after an intentional model/provider deletion, never while loading a dangling hand-edited reference.
 * A missing model argument means the entire provider was deleted. The global default deliberately remains.
 */
export declare function redirectDeletedModelTargetsToDefault(config: ProviderConfig, providerRecordId: string, modelRecordId?: string): ProviderConfig;
//# sourceMappingURL=providerConfig.d.ts.map