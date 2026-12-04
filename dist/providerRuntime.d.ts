import { ProviderConfigStore } from './providerConfigStore';
import { ProviderCredentialStore } from './providerCredentials';
import { SessionModelSnapshots, type SessionModelRole } from './sessionModelSnapshots';
import { type ModelTarget } from './providerConfig';
import { type ProviderNativeCatalog } from './providerNativeCatalog';
import type { SecretCodec } from './modelStore';
import type { CustomModel } from './proxy';
export declare class ProviderRoutingError extends Error {
    readonly status = 503;
}
export interface GenerationProvenance {
    /** Supplied only from a verified selection boundary, never inferred from model names or prompt text. */
    explicitlySelectedNative?: boolean;
    sessionId?: string;
    role?: SessionModelRole;
    requestType?: string;
    /** Set only from request labels that place the request in a child cascade; never inferred from a model name. */
    descendant?: boolean;
    /** Additional internal purposes require positive provenance from the host, never an arbitrary request-body flag. */
    isInternal?: boolean;
}
export type ProviderGenerationResolution = {
    kind: 'custom';
    model: CustomModel;
    source: 'session' | 'selector' | 'internal-rule' | 'descendant-rule';
} | {
    kind: 'origin';
    source: 'explicit-native' | 'internal-rule' | 'unclassified';
};
export declare class ProviderRuntime {
    readonly directory: string;
    readonly config: ProviderConfigStore;
    readonly credentials: ProviderCredentialStore;
    readonly sessions: SessionModelSnapshots;
    private catalog?;
    private catalogRevision?;
    private catalogUpstream;
    private activated;
    private readonly observedLegacyAliases;
    /** Spellings that a previous catalog published; they must keep reporting their own failure. */
    private readonly retiredAliases;
    private readonly closeSubscription;
    constructor(directory: string, codec: SecretCodec);
    /** Once YAML is observed, deleting it cannot silently reactivate old JSON in this runtime. */
    enabled(): boolean;
    nativeCatalog(upstream?: unknown): ProviderNativeCatalog;
    models(): CustomModel[];
    /**
     * Re-attach credentials to a catalog model immediately before it is sent. `models()` deliberately
     * omits them so the enumerated catalog can be handed to the native client without secrets, but a
     * dispatch path that selects straight from that list would otherwise send an unauthenticated request.
     */
    withCredentials(model: CustomModel): CustomModel;
    /** The target a previously published spelling belongs to, if this runtime ever published it. */
    retiredTarget(selector: unknown): ModelTarget | undefined;
    /** Every spelling this runtime still recognizes for a target, including retired catalog IDs. */
    knownAliases(target: ModelTarget): string[];
    resolve(selectors: unknown[], provenance?: GenerationProvenance): ProviderGenerationResolution;
    /** Management/native selection adapters explicitly invoke this on selection or effort changes. */
    selectSession(sessionId: string, role: SessionModelRole, target: ModelTarget, expectedRevision: string | null): import("./sessionModelSnapshots").SessionModelState;
    /** The verified native-selection owner calls this once per selection event, not once per generation request. */
    clearSessionSelection(sessionId: string, role: SessionModelRole, expectedRevision: string | null): import("./sessionModelSnapshots").SessionModelState;
    watch(): void;
    close(): void;
    private mirroredModel;
    private variantModel;
    private executionModel;
}
export declare function getProviderRuntime(directory: string, codec: SecretCodec): ProviderRuntime;
export declare function closeProviderRuntimes(): void;
export declare const isKnownInternalRequestType: (value: unknown) => boolean;
//# sourceMappingURL=providerRuntime.d.ts.map