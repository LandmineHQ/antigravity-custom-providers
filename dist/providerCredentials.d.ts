import type { SecretCodec } from './modelStore';
import type { ProviderRecord } from './providerConfig';
export interface ProviderCredentialPatch {
    /** undefined preserves the stored value; null or empty removes the override and restores environment fallback. */
    apiKey?: string | null;
    /** The full explicit header dictionary. undefined preserves it; null removes it. */
    headers?: Record<string, string> | null;
}
export interface ProviderCredentialDescriptor {
    revision: string;
    hasSavedApiKey: boolean;
    headerNames: string[];
}
export declare class ProviderCredentialStore {
    private readonly codec;
    readonly filename: string;
    constructor(filename: string, codec: SecretCodec);
    describe(providerRecordId: string): ProviderCredentialDescriptor;
    /** Called by the transport immediately before each new request, even for an older session mirror. */
    resolve(provider: ProviderRecord, environment?: NodeJS.ProcessEnv): {
        apiKey: string;
        headers: Record<string, string>;
        source: 'saved' | 'environment' | 'none';
    };
    update(providerRecordId: string, patch: ProviderCredentialPatch, expectedRevision?: string): ProviderCredentialDescriptor;
    /** Deletion never needs to decrypt a broken entry and cannot retain a hidden credential for old sessions. */
    delete(providerRecordId: string): void;
    private read;
    private decode;
    private persist;
    private withLock;
}
//# sourceMappingURL=providerCredentials.d.ts.map