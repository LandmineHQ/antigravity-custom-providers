import { describe, expect, it } from 'vitest';
import { CircuitBreaker } from '../proxy/circuitBreaker';

describe('same-model circuit breaker', () => {
  it('opens only after the default run of failures and reports why', () => {
    let now = 0;
    const circuit = new CircuitBreaker(() => now);
    for (let i = 0; i < 4; i++) {
      circuit.fail('model', {}, `reset ${i}`);
      expect(circuit.acquire('model')).toBe(true);
    }
    circuit.fail('model', {}, 'ECONNRESET: read ECONNRESET');
    expect(circuit.acquire('model')).toBe(false);
    expect(circuit.block('model')).toEqual({
      retryInMs: 30_000,
      failures: 5,
      reason: 'ECONNRESET: read ECONNRESET',
    });
    now += 12_000;
    expect(circuit.block('model')).toMatchObject({ retryInMs: 18_000 });
  });

  it('forgets an isolated failure outside the window instead of accumulating it', () => {
    let now = 0;
    const circuit = new CircuitBreaker(() => now);
    circuit.fail('model', {}, 'first');
    now += 90_000;
    circuit.fail('model', {}, 'second');
    expect(circuit.block('model')).toBeUndefined();
    expect(circuit.acquire('model')).toBe(true);
  });

  it('keeps a single half-open probe and clears the reason after a success', () => {
    let now = 0;
    const circuit = new CircuitBreaker(() => now);
    circuit.fail('a', { failureThreshold: 1 }, 'timeout');
    expect(circuit.block('a')).toMatchObject({ retryInMs: 30_000, reason: 'timeout' });
    now += 31_000;
    expect(circuit.acquire('a', { cooldownMs: 30_000 })).toBe(true);
    expect(circuit.acquire('a', { cooldownMs: 30_000 })).toBe(false);
    expect(circuit.block('a')).toBeDefined();
    circuit.succeed('a');
    expect(circuit.block('a')).toBeUndefined();
    expect(circuit.acquire('a')).toBe(true);
  });

  it('never blocks or records when a model disables the breaker', () => {
    const circuit = new CircuitBreaker();
    circuit.fail('off', { enabled: false }, 'ignored');
    expect(circuit.acquire('off', { enabled: false })).toBe(true);
    expect(circuit.block('off', { enabled: false })).toBeUndefined();
    expect(circuit.snapshot()).toEqual({ tracked: 0, open: 0, probing: 0 });
  });
});
