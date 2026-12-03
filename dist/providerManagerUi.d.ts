/** Browser-only, transport-neutral provider management. No Node APIs or runtime module dependencies. */
import type { ProviderConfig } from './providerConfig';
export interface ProviderManagerState {
    mode: 'providers' | 'legacy';
    revision: string;
    config?: ProviderConfig;
    diagnostics?: {
        message?: string;
        path?: string;
        code?: string;
    }[];
    status?: 'missing' | 'current' | 'stale';
    canInitialize?: boolean;
    error?: string;
    credentials?: Record<string, {
        hasSavedApiKey: boolean;
        headerNames: string[];
        revision: string;
    }>;
    refresh?: unknown;
}
export interface ProviderManagerController {
    destroy(): void;
    reload(): Promise<void>;
}
type Invoke = (action: string, payload?: any) => Promise<any>;
/** Mount into an explicit host element; invoke may use local IPC or an authenticated remote transport. */
export declare function mountProviderManager(root: HTMLElement, invoke: Invoke, options?: {
    onChanged?: () => void;
}): ProviderManagerController;
export {};
//# sourceMappingURL=providerManagerUi.d.ts.map