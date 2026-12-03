import type { ProviderRuntime, GenerationProvenance } from './providerRuntime';
import { type SessionModelRole } from './sessionModelSnapshots';
export interface NativeModelSelection {
    value: string | number;
    modelId?: string;
    effort?: string;
}
export type NativeSelectionEvent = {
    kind: 'model-picked';
    role: SessionModelRole;
    conversationId?: string;
    fallbackConversationId?: string;
    selection: NativeModelSelection;
} | {
    kind: 'default-model-picked';
    role: 'orchestrator' | 'executor';
    selection: NativeModelSelection;
} | {
    kind: 'defaults-picked';
    selections: {
        orchestrator: NativeModelSelection;
        executor: NativeModelSelection;
    };
} | {
    kind: 'cascade-started';
    cascadeId: string;
    requestedCascadeId?: string;
    selection?: NativeModelSelection;
} | {
    kind: 'side-question-prepared';
    cascadeId: string;
    inherited: boolean;
    selection?: NativeModelSelection;
    configuredModel?: number;
} | {
    kind: 'generation-prepared';
    cascadeId: string;
    clientMessageId?: string;
    mode: 'chat' | 'orchestrator' | 'inherited';
    selections: Partial<Record<SessionModelRole, NativeModelSelection>>;
    configuredModels: {
        planModel?: number;
        executionModel?: number;
    };
    executorInheritedPlanner?: boolean;
};
export interface NativeSelectionRecordResult {
    kind: 'prepared' | 'intent' | 'bound' | 'ignored';
    sessionId?: string;
    roles?: SessionModelRole[];
    persisted?: boolean;
    reason?: string;
}
export type NativeSelectionErrorCode = 'invalid-event' | 'invalid-selector' | 'metadata-unavailable' | 'selection-unavailable' | 'selection-conflict' | 'role-unresolved' | 'ambiguous-role' | 'session-changed' | 'storage-failed' | 'capacity-exceeded';
export declare class ProviderNativeSelectionError extends Error {
    readonly code: NativeSelectionErrorCode;
    readonly status = 503;
    constructor(code: NativeSelectionErrorCode, message: string);
}
export interface ProviderNativeSelectionHostOptions {
    clock?: () => number;
    maxPending?: number;
    maxSessions?: number;
    intentLifetimeMs?: number;
}
/** Copy only the witnessed contract; prompts, keys, arbitrary flags and unknown event kinds are refused. */
export declare function validateNativeSelectionEvent(input: unknown): NativeSelectionEvent;
/** The factory shares provenance with the proxy only inside this host process; persisted custom mirrors also survive restart. */
export declare class ProviderNativeSelectionHost {
    readonly runtime: ProviderRuntime;
    readonly capabilities: Readonly<{
        preparedConversationGeneration: true;
        preparedSideQuestionGeneration: true;
        awaitHostPersistence: true;
        pureNativeInheritedPassthrough: true;
        inferredSubagentRoles: false;
        unscopedPickerReselection: false;
    }>;
    private readonly pending;
    private readonly prepared;
    private readonly clock;
    private readonly maxPending;
    private readonly maxSessions;
    private readonly lifetime;
    constructor(runtime: ProviderRuntime, options?: ProviderNativeSelectionHostOptions);
    record(input: unknown, scopeId?: string): NativeSelectionRecordResult;
    /** Only real cascade labels are considered. hashedsession_id, body flags, and a global "last session" are never used. */
    provenance(labels: unknown, selectors: unknown[]): GenerationProvenance | undefined;
    /**
     * Remote Control and other frontends never run the local preload relay, so a cascade can arrive
     * without a prepared witness. Its own selector is then adopted into that cascade's mirror.
     *
     * A root cascade is authoritative for itself. A descendant is adopted only when one of its
     * ancestors is already a tracked provider session (the orchestrator's executor phase), so an
     * unrelated child never runs a custom model. Nothing is ever borrowed from the ancestor mirror:
     * the descendant gets its own entry, and only reachability is shared.
     */
    adoptUnwitnessedSelection(labels: unknown, selectors: unknown[]): GenerationProvenance | undefined;
    /** A renderer's lifetime does not own durable custom mirrors. It only owns its uncommitted intentions and witnesses. */
    releaseScope(scopeId: string): void;
    private prepare;
    private sameSelection;
    private bind;
    private savedBinding;
    private customLooking;
    private registry;
    private remember;
    private expire;
}
export declare function getProviderNativeSelectionHost(runtime: ProviderRuntime): ProviderNativeSelectionHost;
export interface NativeSelectionRelayHost {
    record(input: unknown, scopeId: string): NativeSelectionRecordResult | Promise<NativeSelectionRecordResult>;
    releaseScope(scopeId: string): void;
}
export type NativeSelectionJavaScriptRunner = (source: string) => Promise<unknown>;
export interface NativeSelectionRelay {
    readonly scopeId: string;
    readonly ready: Promise<void>;
    readonly done: Promise<void>;
    close(): Promise<void>;
}
export interface NativeSelectionRelayOptions {
    scopeId?: string;
    maxPendingEvents?: number;
    onError?: (error: Error) => void;
}
/** One pending take per window. No timer polls; prepared RPC awaits a successful durable host acknowledgement. */
export declare function connectNativeSelectionRelay(host: NativeSelectionRelayHost, executeJavaScript: NativeSelectionJavaScriptRunner, options?: NativeSelectionRelayOptions): NativeSelectionRelay;
//# sourceMappingURL=providerNativeSelection.d.ts.map