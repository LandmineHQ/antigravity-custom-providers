export interface CatalogIdentity {
    name: string;
    externalModelName?: string;
    displayName?: string;
}
export declare function legacyModelSlug(model: CatalogIdentity): string;
/** An always-available routing alias tied to the saved model, including its effort settings. */
export declare function localModelSlug(model: CatalogIdentity): string;
export declare function catalogModelSlug(model: CatalogIdentity, models: CatalogIdentity[]): string;
export declare function matchesModelSlug(model: CatalogIdentity, value: string, models: CatalogIdentity[]): boolean;
export declare function fallbackModelDisplayName(model: CatalogIdentity): string;
/** The native IDE resolves sorted options by label, so display labels must also be unique. */
export declare function catalogDisplayNames(models: CatalogIdentity[], upstream?: unknown): Map<string, string>;
export interface CatalogEntry {
    slug: string;
    mapEntry: Record<string, unknown>;
    listEntry: Record<string, unknown>;
}
export type NativeModelRole = 'orchestrator' | 'executor';
export interface OrchestratorRoleIds {
    orchestrators: string[];
    executors: string[];
}
/** Desktop 2.39 role menus strip this suffix from the complete published modelId. */
export declare function nativeRoleCatalogId(catalogId: string): string;
/**
 * Append opted-in custom catalog IDs to the `orchestrator-model-roles` flag in a
 * Cloud Code `ListExperimentsResponse` without touching any other flag or order.
 *
 * The AICode Mendel switch is pinned to Cloud Code only when custom roles are actually
 * added, so the remote frontend keeps receiving the merged roles through GetMendelFlags.
 */
export declare function mergeOrchestratorModelRoles(upstream: unknown, roles: OrchestratorRoleIds): {
    changed: boolean;
    payload: unknown;
    routingPinned?: boolean;
};
/** Preserve native metadata while advertising only configured custom models in every response shape. */
export declare function mergeCloudCodeCatalog(upstream: unknown, entries: CatalogEntry[]): Record<string, unknown>;
//# sourceMappingURL=modelCatalog.d.ts.map