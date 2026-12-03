import { ProviderService } from './providerService';
import type { createModelManager } from './modelManagement';
import type { SecretCodec } from './modelStore';
export declare function createProviderManagement(manager: ReturnType<typeof createModelManager>, codec: SecretCodec, options?: {
    refresh?: () => Promise<unknown>;
}): ProviderService;
//# sourceMappingURL=providerManagement.d.ts.map