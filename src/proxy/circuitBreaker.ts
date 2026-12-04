export interface CircuitBreakerOptions {
  enabled?: boolean;
  failureThreshold?: number;
  cooldownMs?: number;
  /** Consecutive failures further apart than this are counted from one again. */
  failureWindowMs?: number;
}
interface CircuitState {
  failures: number;
  openedAt?: number;
  probing: boolean;
  lastFailureAt?: number;
  reason?: string;
}

/** Read-only view of a paused model, so a rejected request can explain itself. */
export interface CircuitBlock {
  /** Milliseconds until the next half-open probe is allowed. */
  retryInMs: number;
  failures: number;
  /** Bounded, redacted description of the last counted failure. */
  reason?: string;
}

const DEFAULT_THRESHOLD = 5;
const DEFAULT_COOLDOWN_MS = 30_000;
const DEFAULT_WINDOW_MS = 60_000;

/**
 * One half-open probe per model; other callers use their configured fallback.
 * Only failures that a later request could survive should be counted by the caller: a request-level
 * rejection (bad schema, missing credential) repeats identically and would otherwise hide itself
 * behind a "paused" response for the whole cooldown.
 */
export class CircuitBreaker {
  private readonly states = new Map<string, CircuitState>();
  constructor(private readonly now: () => number = Date.now) {}

  acquire(key: string, options: CircuitBreakerOptions = {}): boolean {
    if (options.enabled === false) return true;
    const state = this.states.get(key);
    if (!state || state.openedAt === undefined) return true;
    if (state.probing || this.now() - state.openedAt < (options.cooldownMs ?? DEFAULT_COOLDOWN_MS)) return false;
    state.probing = true;
    return true;
  }

  /** Describe a key that `acquire` would refuse, without consuming the half-open probe. */
  block(key: string, options: CircuitBreakerOptions = {}): CircuitBlock | undefined {
    if (options.enabled === false) return undefined;
    const state = this.states.get(key);
    if (!state || state.openedAt === undefined) return undefined;
    return {
      retryInMs: Math.max(0, (options.cooldownMs ?? DEFAULT_COOLDOWN_MS) - (this.now() - state.openedAt)),
      failures: state.failures,
      ...(state.reason ? { reason: state.reason } : {}),
    };
  }

  succeed(key: string): void {
    this.states.delete(key);
  }

  fail(key: string, options: CircuitBreakerOptions = {}, reason?: string): void {
    if (options.enabled === false) return;
    const state = this.states.get(key) || { failures: 0, probing: false };
    const now = this.now();
    // A failure long after the previous one is a new episode, not a trend: start over so sporadic
    // resets across hours cannot accumulate into a pause.
    const stale = state.lastFailureAt !== undefined && now - state.lastFailureAt > (options.failureWindowMs ?? DEFAULT_WINDOW_MS);
    state.failures = stale ? 1 : state.failures + 1;
    state.lastFailureAt = now;
    if (reason) state.reason = reason;
    if (state.probing || state.failures >= (options.failureThreshold ?? DEFAULT_THRESHOLD)) state.openedAt = now;
    state.probing = false;
    this.states.set(key, state);
  }

  cancel(key: string): void {
    const state = this.states.get(key);
    if (state) state.probing = false;
  }

  snapshot(): { tracked: number; open: number; probing: number } {
    const states = [...this.states.values()];
    return {
      tracked: states.length,
      open: states.filter((s) => s.openedAt !== undefined).length,
      probing: states.filter((s) => s.probing).length,
    };
  }
}
