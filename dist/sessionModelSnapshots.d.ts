import { type ModelTarget, type ProviderApi, type ProviderConfig, type ProviderModel, type ReasoningEffort } from './providerConfig';
import type { SecretCodec } from './modelStore';
export type SessionModelRole = 'chat' | 'orchestrator' | 'executor';
/** Explicitly omit the model list; unknown non-secret provider options are retained. */
export interface SessionSnapshotProvider {
    recordId: string;
    displayName?: string;
    baseURL: string;
    api: ProviderApi;
    apiKeyEnv?: string;
    enabled?: boolean;
    [key: string]: unknown;
}
/**
 * What a session remembers: which saved record it chose and at what effort. Endpoint, protocol,
 * upstream model ID, parameters and capabilities are read from the current configuration on every
 * request, so editing a provider or model reaches a running session instead of an old copy.
 */
export interface SessionModelSnapshot {
    kind: 'model';
    providerRecordId: string;
    modelRecordId: string;
    effort?: ReasoningEffort;
    capturedAt: string;
    /** Hash of the validated source configuration at capture time; diagnostic only. */
    revision: string;
}
export interface SessionModelState {
    schemaVersion: 1;
    sessionId: string;
    /** Compare-and-swap token for the entire session, independently of each selection's source revision. */
    revision: string;
    selections: Partial<Record<SessionModelRole, SessionModelSnapshot>>;
}
export interface SessionModelSnapshotsOptions {
    directory: string;
    /** Required: the entire validated JSON is encoded, including unknown extension fields. */
    codec: SecretCodec;
    clock?: () => Date;
    createId?: () => string;
}
export interface SessionExecutionSelection {
    snapshot: SessionModelSnapshot;
    providerRecordId: string;
    modelRecordId: string;
    /** Current provider record without its model list; endpoint and protocol are never mirrored. */
    provider: SessionSnapshotProvider;
    model: ProviderModel;
    effort?: ReasoningEffort;
    /** Current authentication references only; resolve credentials afresh by provider UUID for every request. */
    currentProvider: SessionSnapshotProvider;
    currentProviderId: string;
}
export type SessionModelSnapshotErrorCode = 'invalid-session' | 'invalid-role' | 'invalid-state' | 'invalid-config' | 'invalid-target' | 'missing-selection' | 'missing-provider' | 'missing-model' | 'provider-disabled' | 'model-disabled' | 'effort-unavailable' | 'effort-required' | 'corrupt-snapshot' | 'storage-unavailable' | 'write-locked';
export declare class SessionModelSnapshotError extends Error {
    readonly code: SessionModelSnapshotErrorCode;
    constructor(code: SessionModelSnapshotErrorCode, message: string);
}
export declare class SessionSnapshotRevisionConflict extends Error {
    readonly currentRevision: string | null;
    constructor(currentRevision: string | null);
}
/** Capture a direct third-party selection. Omitted effort uses this model's current default, never a prior session. */
export declare function captureModelSelection(latestConfig: ProviderConfig, target: ModelTarget, options?: {
    clock?: () => Date;
}): SessionModelSnapshot;
/** The session keeps its choice; every execution field comes from the current configuration. */
export declare function getExecutionSelection(snapshot: SessionModelSnapshot, latestConfig: ProviderConfig): SessionExecutionSelection;
/** All directories and encryption are explicit. Construction performs no I/O and reads no user configuration. */
export declare class SessionModelSnapshots {
    readonly directory: string;
    private readonly codec;
    private readonly clock;
    private readonly createId;
    constructor(options: SessionModelSnapshotsOptions);
    load(id: string): SessionModelState | null;
    /** Compare the session revision under an exclusive lock; stale full-session saves cannot lose another role's edit. */
    save(state: SessionModelState, expectedRevision: string | null): SessionModelState;
    /** Explicit selection/reselection captures fresh settings for exactly one role, even when the UUID is unchanged. */
    select(id: string, selectedRole: SessionModelRole, target: ModelTarget, latestConfig: ProviderConfig, expectedRevision: string | null): SessionModelState;
    /** User-requested update retains the selected effort and requires that choice to still exist in current settings. */
    update(id: string, selectedRole: SessionModelRole, latestConfig: ProviderConfig, expectedRevision: string): SessionModelState;
    /** Changing effort is a full recapture from current settings, with no partial write on failure. */
    changeEffort(id: string, selectedRole: SessionModelRole, effort: ReasoningEffort | undefined, latestConfig: ProviderConfig, expectedRevision: string): SessionModelState;
    /** For a caller-confirmed native selection. Native model identifiers/settings are never persisted by this service. */
    clearSelection(id: string, selectedRole: SessionModelRole, expectedRevision: string | null): SessionModelState | null;
    private filename;
    private editable;
    private selection;
    private ensureDirectory;
}
//# sourceMappingURL=sessionModelSnapshots.d.ts.map