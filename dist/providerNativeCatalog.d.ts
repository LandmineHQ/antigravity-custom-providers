/** Pure projection of a validated provider snapshot onto the Desktop native model catalog. */
import type { ModelIdentity } from './modelIdentity';
import type { ProviderConfig, ProviderModel, ProviderRecord, ReasoningEffort } from './providerConfig';
import { type OrchestratorRoleIds } from './proxy/modelCatalog';
export interface NativeVariantSpec {
    /** Pass this as ModelIdentity.name to the existing allocator; its generated catalogId is not used. */
    identityName: string;
    familyId: string;
    catalogId: string;
    providerId: string;
    providerRecordId: string;
    modelRecordId: string;
    provider: ProviderRecord;
    model: ProviderModel;
    effort?: ReasoningEffort;
    /** Absent for no reasoning declaration and for an off mapping of null/empty string. */
    wireEffort?: string;
    omitReasoningEffort: boolean;
}
export interface NativePublishedVariant extends NativeVariantSpec {
    placeholderId: string;
    placeholderValue: number;
    displayName: string;
}
export interface ProviderNativeCatalogDiagnostic {
    code: 'provider-empty' | 'provider-disabled' | 'provider-unavailable' | 'model-disabled' | 'identity-unavailable' | 'identity-collision' | 'native-id-collision' | 'default-effort-unavailable' | 'native-role-effort-unsupported';
    message: string;
    providerRecordId: string;
    modelRecordId?: string;
    catalogId?: string;
    effort?: ReasoningEffort;
}
export interface ProviderNativeCatalog {
    catalog: Record<string, unknown>;
    /** One entry per published variant, never one entry per selector alias. */
    variants: NativePublishedVariant[];
    /** Exact aliases only: native catalog IDs, allocator names, enum names, and enum numbers. */
    routing: Map<string, NativePublishedVariant>;
    roles: OrchestratorRoleIds;
    diagnostics: ProviderNativeCatalogDiagnostic[];
}
/**
 * Model IDs are user-visible: the swarm board and subagent rows print them verbatim, so they are
 * derived from the model name. Anything outside the native ID alphabet is folded to a dash, and an
 * empty or purely numeric result keeps the stable UUID form.
 */
export declare function readableFamilyId(model: ProviderModel): string;
/** Enumerate before allocating identities. No identity allocation, credential access, or config I/O occurs here. */
export declare function enumerateNativeVariants(config: ProviderConfig): NativeVariantSpec[];
/** Project only variants with unambiguous allocated native identities, preserving every upstream field. */
export declare function buildProviderNativeCatalog(config: ProviderConfig, identities: ModelIdentity[], upstream?: unknown): ProviderNativeCatalog;
/** No prefixes, fuzzy labels, model defaults, or provider names participate in native routing. */
export declare function resolveProviderNativeVariant(result: Pick<ProviderNativeCatalog, 'routing'>, selector: unknown): NativePublishedVariant | undefined;
//# sourceMappingURL=providerNativeCatalog.d.ts.map