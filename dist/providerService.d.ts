import { type ProviderRuntime } from './providerRuntime';
import { type ProviderConfig } from './providerConfig';
import { type SecretCodec, type ModelEntry } from './modelStore';
import { type LegacyMigrationPreview, type LegacyMigrationWarning } from './providerMigration';
import type { NativeModelRedirectConfig } from './nativeModelRedirects';
import { type ProviderCredentialPatch } from './providerCredentials';
export interface ProviderMigrationFilesPlan {
    files: {
        filename: string;
        content: string;
    }[];
    warnings: LegacyMigrationWarning[];
}
export interface ProviderServiceOptions {
    directory: string;
    codec: SecretCodec;
    readLegacy: () => ModelEntry[];
    readLegacyRedirects: () => NativeModelRedirectConfig;
    /** Pure host planner: preview exposes its warnings; confirmed files join the transaction after backup. */
    prepareMigrationFiles?: (preview: LegacyMigrationPreview, config: ProviderConfig) => ProviderMigrationFilesPlan;
    /** Return only a model directory. Never perform a paid generation for discovery. */
    discover?: (payload: Record<string, unknown>) => Promise<unknown>;
    refresh?: () => Promise<unknown>;
}
/** The UI submits private header increments; the store itself deliberately accepts full dictionaries. */
export declare function validateProviderCredentialDraft(input: unknown): ProviderCredentialPatch;
/** Names are deliberately addon-only: none are invented native LanguageServer RPC handlers. */
export declare class ProviderService {
    private readonly options;
    readonly runtime: ProviderRuntime;
    private readonly plans;
    private refreshState;
    private refreshWork?;
    private refreshAgain;
    constructor(options: ProviderServiceOptions);
    get(): {
        mode: string;
        status: string;
        canInitialize: boolean;
        revision: string;
        config: {
            schemaVersion: number;
            providers: {};
            routing: {
                defaultTarget: string;
                rules: any[];
            };
        };
        credentials: {};
        diagnostics: any[];
        refresh: unknown;
    } | {
        mode: string;
        canInitialize: boolean;
        credentials: Record<string, unknown>;
        refresh: unknown;
        revision: string;
        config: ProviderConfig;
        diagnostics: import("./providerConfig").ProviderConfigDiagnostic[];
        status: "current" | "stale";
        error?: string;
    };
    actions(): Record<string, (payload?: any) => unknown>;
    private saveProvider;
    private deleteProvider;
    private previewMigration;
    private confirmMigration;
    private prepareMigration;
    /** Confirm only the rename/regroup edits exposed by the preview UI; credentials stay bound to this token's identities. */
    private migrationConfig;
    private export;
    private previewImport;
    private confirmImport;
    private previewReplacement;
    /** Prepare using the existing stores in a private same-volume directory, then publish YAML last.
     * The stores' real lock names exclude cooperating writers. Every publication and rollback also
     * compares exact bytes so an external writer's newer credentials are never replaced by a rollback.
     * This handles synchronous failures; it does not promise a cross-file filesystem crash transaction.
     */
    private transaction;
    private plan;
    private takePlan;
    private credentialFingerprint;
    private fingerprint;
    private changed;
    private refresh;
}
//# sourceMappingURL=providerService.d.ts.map