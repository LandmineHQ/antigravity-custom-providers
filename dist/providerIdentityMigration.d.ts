/** Pure identity transfer plan. Only the confirmed migration transaction may publish these files. */
import { type ProviderConfig, type ModelTarget } from './providerConfig';
import type { LegacyMigrationPreview, LegacyMigrationWarning } from './providerMigration';
export interface LegacyProviderAliases {
    schemaVersion: 1;
    aliases: Record<string, ModelTarget>;
}
export interface LegacyNativeIdentityMigrationPlan {
    identityJson?: string;
    aliasesJson: string;
    warnings: LegacyMigrationWarning[];
}
export declare function planLegacyNativeIdentityMigration(rawIdentityState: string | undefined, preview: LegacyMigrationPreview, config: ProviderConfig): LegacyNativeIdentityMigrationPlan;
//# sourceMappingURL=providerIdentityMigration.d.ts.map