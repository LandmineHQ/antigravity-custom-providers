/**
 * Antigravity Local Proxy Server.
 * Routes requests to Google, OpenAI, Anthropic, Ollama, and custom provider endpoints.
 * Intercepts model lists to inject user-defined custom models.
 */
import * as http from 'http';
export interface CustomModel {
    name: string;
    displayName: string;
    description: string;
    provider: string;
    apiKey: string;
    apiUrl: string;
    externalModelName: string;
    allowUnauthorized?: boolean;
    encrypted?: boolean;
    _slug?: string;
    timeout?: number;
    maxRetries?: number;
    enabled?: boolean;
    nativeRoles?: import('./proxy/modelCatalog').NativeModelRole[];
    apiFormat?: import('./providers').ApiFormat;
    /** Explicit protocol wire value from a YAML reasoningEfforts mapping; null omits the parameter. */
    reasoningEffortWire?: string | null;
    /** Stable YAML record references, never display names or upstream IDs. */
    providerRecordId?: string;
    modelRecordId?: string;
    reasoningEffort?: 'none' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max';
    compactionReasoningEffort?: 'none' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh';
    compactionThresholdPercent?: number;
    thinkingBudget?: number;
    maxOutputTokens?: number;
    contextWindow?: number;
    idleTimeout?: number;
    retryBudgetMs?: number;
    circuitBreaker?: import('./proxy/circuitBreaker').CircuitBreakerOptions;
    customHeaders?: Record<string, string>;
    encryptedHeaders?: boolean;
    extraBody?: Record<string, unknown>;
    /** Extra instructions appended after Antigravity's own system instruction for this model. */
    systemPrompt?: string;
    rawUrl?: boolean;
    gateway?: boolean;
    supportsVision?: boolean;
    supportsThinking?: boolean;
    googleProject?: string;
    googleAccounts?: import('./googleAccounts').GoogleAccount[];
    googlePool?: import('./googleAccounts').GooglePoolOptions;
    encryptedGoogleAccounts?: boolean;
}
export interface ProxyStartOptions {
    /** Fixed loopback port for the IDE service; no automatic port fallback. */
    port?: number;
    dataDirectory?: string;
    /** Addon-owned HTTP management routes. Return true when handled. */
    handleManagement?: (req: http.IncomingMessage, res: http.ServerResponse) => boolean;
    /** IDE service has no owned desktop LS; never reuse desktop routing/origin exceptions. */
    allowLanguageServerRouting?: boolean;
    /** Bound draining of unfinished requests on shutdown (default 1500 ms). */
    shutdownGraceMs?: number;
    /** IDE account bootstrap uses PROD, then the account's declared Cloud Code tier. */
    ideCloudCodeRouting?: boolean;
}
/** Registered by the desktop with its own live language-server port getter. */
export declare function setLanguageServerPortResolver(resolve: () => number | undefined): void;
/** YAML catalogs are injected before LS conversion, so its authenticated native RPC remains untouched. */
export declare function isProviderConfigurationActive(): boolean;
/**
 * Catalog models for dispatch. `models()` omits secrets because the enumerated catalog is handed to
 * the native client, but the transport can swap in one of these for a routed subagent request, so a
 * dispatch list must carry the provider key.
 */
export declare function loadDispatchModels(): CustomModel[];
export declare function loadCustomModels(): CustomModel[];
export declare function startProxy(options?: ProxyStartOptions): Promise<number>;
export declare function stopProxy(): Promise<void>;
export declare function getProxyPort(): number;
//# sourceMappingURL=proxy.d.ts.map