import type { ProviderRecord } from './providerConfig';
export interface ProviderEdit {
    providerId: string;
    provider: ProviderRecord;
}
export interface ProviderMergeConflict {
    path: string;
    kind: 'edit/edit' | 'delete/edit';
}
export interface ProviderMergeResult {
    value: ProviderEdit | null;
    conflicts: ProviderMergeConflict[];
}
/** Conflicts return paths only; a frontend must obtain its own appropriately redacted draft values. */
export declare function mergeProviderEdit(base: ProviderEdit | null, current: ProviderEdit | null, incoming: ProviderEdit | null): ProviderMergeResult;
//# sourceMappingURL=providerConfigMerge.d.ts.map