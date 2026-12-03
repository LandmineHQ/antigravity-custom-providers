import type { ModelEntry } from './modelStore';
import type { NativeModelRedirectConfig } from './nativeModelRedirects';
import { type ProviderConfig } from './providerConfig';
export interface LegacyMigrationIdentity {
    legacyName: string;
    providerRecordId: string;
    modelRecordId: string;
}
/** Host-private credential plan. Never send this object or the complete preview to a renderer. */
export interface LegacyMigrationSecret {
    providerRecordId: string;
    apiKey?: string;
    headers?: Record<string, string>;
}
export interface LegacyMigrationWarning {
    code: 'fallback-removed' | 'google-account-pool' | 'gateway-model' | 'raw-endpoint' | 'endpoint-credentials-omitted' | 'secret-field-omitted' | 'implicit-capabilities' | 'reasoning-capabilities-unknown' | 'inactive-reasoning-effort' | 'redirect-target-missing' | 'redirect-target-disabled' | 'native-identity-unassigned';
    message: string;
    requiresAttention: boolean;
    legacyName?: string;
    providerRecordId?: string;
    modelRecordId?: string;
}
export interface LegacyMigrationPreview {
    config: ProviderConfig;
    legacyIdentities: LegacyMigrationIdentity[];
    /** Private host plan, excluded completely by redactMigrationPreview. */
    secrets: LegacyMigrationSecret[];
    warnings: LegacyMigrationWarning[];
}
export interface LegacyMigrationOptions {
    createRecordId?: () => string;
}
export interface RedactedMigrationPreview {
    config: ProviderConfig;
    legacyIdentities: LegacyMigrationIdentity[];
    warnings: LegacyMigrationWarning[];
    credentials: {
        providerRecordId: string;
        hasApiKey: boolean;
        hasHeaders: boolean;
    }[];
}
/** This function never reads a file or decrypts anything. Preview identities are allocated once per call. */
export declare function buildLegacyMigrationPreview(models: ModelEntry[], redirects?: NativeModelRedirectConfig, options?: LegacyMigrationOptions): LegacyMigrationPreview;
/** The only renderer DTO: fresh public snapshots and boolean credential-presence flags. */
export declare function redactMigrationPreview(preview: LegacyMigrationPreview): RedactedMigrationPreview;
//# sourceMappingURL=providerMigration.d.ts.map