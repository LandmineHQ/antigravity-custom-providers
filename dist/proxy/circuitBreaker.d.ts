export interface CircuitBreakerOptions {
    enabled?: boolean;
    failureThreshold?: number;
    cooldownMs?: number;
    /** Consecutive failures further apart than this are counted from one again. */
    failureWindowMs?: number;
}
/** Read-only view of a paused model, so a rejected request can explain itself. */
export interface CircuitBlock {
    /** Milliseconds until the next half-open probe is allowed. */
    retryInMs: number;
    failures: number;
    /** Bounded, redacted description of the last counted failure. */
    reason?: string;
}
/**
 * One half-open probe per model; other callers use their configured fallback.
 * Only failures that a later request could survive should be counted by the caller: a request-level
 * rejection (bad schema, missing credential) repeats identically and would otherwise hide itself
 * behind a "paused" response for the whole cooldown.
 */
export declare class CircuitBreaker {
    private readonly now;
    private readonly states;
    constructor(now?: () => number);
    acquire(key: string, options?: CircuitBreakerOptions): boolean;
    /** Describe a key that `acquire` would refuse, without consuming the half-open probe. */
    block(key: string, options?: CircuitBreakerOptions): CircuitBlock | undefined;
    succeed(key: string): void;
    fail(key: string, options?: CircuitBreakerOptions, reason?: string): void;
    cancel(key: string): void;
    snapshot(): {
        tracked: number;
        open: number;
        probing: number;
    };
}
//# sourceMappingURL=circuitBreaker.d.ts.map