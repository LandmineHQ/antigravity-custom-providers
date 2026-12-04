import { type ProviderConfig, type ProviderConfigDiagnostic, type RoutingTarget, type DefaultRoutingTarget } from './providerConfig';
import { type ProviderEdit, type ProviderMergeConflict } from './providerConfigMerge';
export declare const PROVIDER_CONFIG_FILE = "providers.yaml";
export interface ProviderConfigSnapshot {
    revision: string;
    config: ProviderConfig;
    diagnostics: ProviderConfigDiagnostic[];
    status: 'current' | 'stale';
    error?: string;
}
export declare class ProviderRevisionConflict extends Error {
    readonly currentRevision: string;
    constructor(currentRevision: string);
}
export declare class ProviderEditConflict extends Error {
    readonly conflicts: ProviderMergeConflict[];
    constructor(conflicts: ProviderMergeConflict[]);
}
export declare class ProviderConfigStore {
    readonly filename: string;
    private current?;
    private watcher?;
    private timer?;
    private readonly subscribers;
    constructor(filename: string);
    /** Explicit first-time initialization. Migration must supply its confirmed preview, never happen here implicitly. */
    initialize(config: ProviderConfig): ProviderConfigSnapshot;
    /** A failed external update is visible but cannot replace the last known valid configuration. */
    reload(): ProviderConfigSnapshot;
    /** Returns a copy. Neither clients nor callbacks can mutate the service's last valid state. */
    snapshot(): ProviderConfigSnapshot;
    replace(config: ProviderConfig, expectedRevision: string): ProviderConfigSnapshot;
    /** Three-way merge affects only this provider; concurrent edits in other cards and automatic mappings survive. */
    saveProvider(base: ProviderEdit | null, draft: ProviderEdit | null): ProviderConfigSnapshot;
    setDefaultTarget(target: DefaultRoutingTarget, expectedRevision: string): ProviderConfigSnapshot;
    setDescendantNativeTarget(target: DefaultRoutingTarget, expectedRevision: string): ProviderConfigSnapshot;
    setRule(sourceModel: string, target: RoutingTarget, expectedRevision: string): ProviderConfigSnapshot;
    deleteRule(sourceModel: string, expectedRevision: string): ProviderConfigSnapshot;
    /** Call only after classifying a request as internal generation, never merely because its model ID is unknown. */
    registerInternalModel(sourceModel: string): ProviderConfigSnapshot;
    subscribe(callback: (state: ProviderConfigSnapshot) => void): () => void;
    /** Directory watch handles editors which save via rename, rather than losing an inode-only file watch. */
    watch(debounceMs?: number): void;
    close(): void;
    private mutate;
    private persist;
    private accept;
    private notify;
    private locked;
    private writeAtomic;
}
//# sourceMappingURL=providerConfigStore.d.ts.map