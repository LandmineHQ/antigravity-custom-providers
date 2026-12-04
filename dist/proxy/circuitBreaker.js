"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.CircuitBreaker = void 0;
const DEFAULT_THRESHOLD = 5;
const DEFAULT_COOLDOWN_MS = 30000;
const DEFAULT_WINDOW_MS = 60000;
/**
 * One half-open probe per model; other callers use their configured fallback.
 * Only failures that a later request could survive should be counted by the caller: a request-level
 * rejection (bad schema, missing credential) repeats identically and would otherwise hide itself
 * behind a "paused" response for the whole cooldown.
 */
class CircuitBreaker {
    constructor(now = Date.now) {
        this.now = now;
        this.states = new Map();
    }
    acquire(key, options = {}) {
        if (options.enabled === false)
            return true;
        const state = this.states.get(key);
        if (!state || state.openedAt === undefined)
            return true;
        if (state.probing || this.now() - state.openedAt < (options.cooldownMs ?? DEFAULT_COOLDOWN_MS))
            return false;
        state.probing = true;
        return true;
    }
    /** Describe a key that `acquire` would refuse, without consuming the half-open probe. */
    block(key, options = {}) {
        if (options.enabled === false)
            return undefined;
        const state = this.states.get(key);
        if (!state || state.openedAt === undefined)
            return undefined;
        return {
            retryInMs: Math.max(0, (options.cooldownMs ?? DEFAULT_COOLDOWN_MS) - (this.now() - state.openedAt)),
            failures: state.failures,
            ...(state.reason ? { reason: state.reason } : {}),
        };
    }
    succeed(key) {
        this.states.delete(key);
    }
    fail(key, options = {}, reason) {
        if (options.enabled === false)
            return;
        const state = this.states.get(key) || { failures: 0, probing: false };
        const now = this.now();
        // A failure long after the previous one is a new episode, not a trend: start over so sporadic
        // resets across hours cannot accumulate into a pause.
        const stale = state.lastFailureAt !== undefined && now - state.lastFailureAt > (options.failureWindowMs ?? DEFAULT_WINDOW_MS);
        state.failures = stale ? 1 : state.failures + 1;
        state.lastFailureAt = now;
        if (reason)
            state.reason = reason;
        if (state.probing || state.failures >= (options.failureThreshold ?? DEFAULT_THRESHOLD))
            state.openedAt = now;
        state.probing = false;
        this.states.set(key, state);
    }
    cancel(key) {
        const state = this.states.get(key);
        if (state)
            state.probing = false;
    }
    snapshot() {
        const states = [...this.states.values()];
        return {
            tracked: states.length,
            open: states.filter((s) => s.openedAt !== undefined).length,
            probing: states.filter((s) => s.probing).length,
        };
    }
}
exports.CircuitBreaker = CircuitBreaker;
//# sourceMappingURL=circuitBreaker.js.map