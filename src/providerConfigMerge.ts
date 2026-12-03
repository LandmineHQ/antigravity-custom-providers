/** Three-way provider edits, keyed by stable record UUIDs rather than upstream model IDs. */
import { isDeepStrictEqual } from 'node:util';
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

const ABSENT = Symbol('absent');
const clone = <T>(value: T): T => value === undefined ? value : JSON.parse(JSON.stringify(value));
const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const property = (value: Record<string, unknown>, key: string): unknown =>
  Object.prototype.hasOwnProperty.call(value, key) ? value[key] : ABSENT;

/** Conflicts return paths only; a frontend must obtain its own appropriately redacted draft values. */
export function mergeProviderEdit(
  base: ProviderEdit | null,
  current: ProviderEdit | null,
  incoming: ProviderEdit | null,
): ProviderMergeResult {
  const conflicts: ProviderMergeConflict[] = [];
  const copy = (value: unknown): unknown => value === ABSENT ? ABSENT : clone(value);

  function mergeModels(previous: unknown[], live: unknown[], draft: unknown[], path: string): unknown[] {
    const index = (items: unknown[]) => new Map(items.map((item) => {
      if (!record(item) || typeof item.recordId !== 'string') throw new Error('A model edit needs stable record IDs');
      return [item.recordId.toLowerCase(), item];
    }));
    const old = index(previous), now = index(live), next = index(draft);
    if (old.size !== previous.length || now.size !== live.length || next.size !== draft.length)
      throw new Error('Duplicate model record IDs in provider edit');
    const merged = new Map<string, unknown>();
    for (const id of new Set([...old.keys(), ...now.keys(), ...next.keys()])) {
      const result = merge(old.has(id) ? old.get(id) : ABSENT, now.has(id) ? now.get(id) : ABSENT,
        next.has(id) ? next.get(id) : ABSENT, `${path}[${id}]`);
      if (result !== ABSENT) merged.set(id, result);
    }
    // Only compare relative order of surviving base models, so independent additions/deletions can merge.
    const shared = new Set([...old.keys()].filter((id) => now.has(id) && next.has(id) && merged.has(id)));
    const order = (items: Map<string, unknown>) => [...items.keys()].filter((id) => shared.has(id));
    const oldOrder = order(old), nowOrder = order(now), nextOrder = order(next);
    let preferred = now;
    if (isDeepStrictEqual(nowOrder, oldOrder)) preferred = next;
    else if (!isDeepStrictEqual(nextOrder, oldOrder) && !isDeepStrictEqual(nowOrder, nextOrder))
      conflicts.push({ path: `${path}.order`, kind: 'edit/edit' });
    const ids = [...new Set([...preferred.keys(), ...now.keys(), ...next.keys()])];
    return ids.filter((id) => merged.has(id)).map((id) => merged.get(id));
  }

  function merge(previous: unknown, live: unknown, draft: unknown, path: string): unknown {
    if (isDeepStrictEqual(live, previous)) return copy(draft);
    if (isDeepStrictEqual(draft, previous) || isDeepStrictEqual(live, draft)) return copy(live);
    if (previous !== ABSENT && record(previous) && record(live) && record(draft)) {
      const result: Record<string, unknown> = {};
      for (const key of new Set([...Object.keys(previous), ...Object.keys(live), ...Object.keys(draft)])) {
        if (['__proto__', 'prototype', 'constructor'].includes(key)) throw new Error('Unsafe configuration key');
        const value = merge(property(previous, key), property(live, key), property(draft, key),
          path ? `${path}.${key}` : key);
        if (value !== ABSENT) result[key] = value;
      }
      return result;
    }
    if (path.endsWith('.models') && Array.isArray(previous) && Array.isArray(live) && Array.isArray(draft))
      return mergeModels(previous, live, draft, path);
    conflicts.push({ path: path || 'provider', kind: live === ABSENT || draft === ABSENT ? 'delete/edit' : 'edit/edit' });
    return copy(live);
  }

  const result = merge(base === null ? ABSENT : base, current === null ? ABSENT : current,
    incoming === null ? ABSENT : incoming, '');
  return { value: result === ABSENT ? null : result as ProviderEdit, conflicts };
}
