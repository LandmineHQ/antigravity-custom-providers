"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.mergeProviderEdit = mergeProviderEdit;
/** Three-way provider edits, keyed by stable record UUIDs rather than upstream model IDs. */
const node_util_1 = require("node:util");
const ABSENT = Symbol('absent');
const clone = (value) => value === undefined ? value : JSON.parse(JSON.stringify(value));
const record = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const property = (value, key) => Object.prototype.hasOwnProperty.call(value, key) ? value[key] : ABSENT;
/** Conflicts return paths only; a frontend must obtain its own appropriately redacted draft values. */
function mergeProviderEdit(base, current, incoming) {
    const conflicts = [];
    const copy = (value) => value === ABSENT ? ABSENT : clone(value);
    function mergeModels(previous, live, draft, path) {
        const index = (items) => new Map(items.map((item) => {
            if (!record(item) || typeof item.recordId !== 'string')
                throw new Error('A model edit needs stable record IDs');
            return [item.recordId.toLowerCase(), item];
        }));
        const old = index(previous), now = index(live), next = index(draft);
        if (old.size !== previous.length || now.size !== live.length || next.size !== draft.length)
            throw new Error('Duplicate model record IDs in provider edit');
        const merged = new Map();
        for (const id of new Set([...old.keys(), ...now.keys(), ...next.keys()])) {
            const result = merge(old.has(id) ? old.get(id) : ABSENT, now.has(id) ? now.get(id) : ABSENT, next.has(id) ? next.get(id) : ABSENT, `${path}[${id}]`);
            if (result !== ABSENT)
                merged.set(id, result);
        }
        // Only compare relative order of surviving base models, so independent additions/deletions can merge.
        const shared = new Set([...old.keys()].filter((id) => now.has(id) && next.has(id) && merged.has(id)));
        const order = (items) => [...items.keys()].filter((id) => shared.has(id));
        const oldOrder = order(old), nowOrder = order(now), nextOrder = order(next);
        let preferred = now;
        if ((0, node_util_1.isDeepStrictEqual)(nowOrder, oldOrder))
            preferred = next;
        else if (!(0, node_util_1.isDeepStrictEqual)(nextOrder, oldOrder) && !(0, node_util_1.isDeepStrictEqual)(nowOrder, nextOrder))
            conflicts.push({ path: `${path}.order`, kind: 'edit/edit' });
        const ids = [...new Set([...preferred.keys(), ...now.keys(), ...next.keys()])];
        return ids.filter((id) => merged.has(id)).map((id) => merged.get(id));
    }
    function merge(previous, live, draft, path) {
        if ((0, node_util_1.isDeepStrictEqual)(live, previous))
            return copy(draft);
        if ((0, node_util_1.isDeepStrictEqual)(draft, previous) || (0, node_util_1.isDeepStrictEqual)(live, draft))
            return copy(live);
        if (previous !== ABSENT && record(previous) && record(live) && record(draft)) {
            const result = {};
            for (const key of new Set([...Object.keys(previous), ...Object.keys(live), ...Object.keys(draft)])) {
                if (['__proto__', 'prototype', 'constructor'].includes(key))
                    throw new Error('Unsafe configuration key');
                const value = merge(property(previous, key), property(live, key), property(draft, key), path ? `${path}.${key}` : key);
                if (value !== ABSENT)
                    result[key] = value;
            }
            return result;
        }
        if (path.endsWith('.models') && Array.isArray(previous) && Array.isArray(live) && Array.isArray(draft))
            return mergeModels(previous, live, draft, path);
        conflicts.push({ path: path || 'provider', kind: live === ABSENT || draft === ABSENT ? 'delete/edit' : 'edit/edit' });
        return copy(live);
    }
    const result = merge(base === null ? ABSENT : base, current === null ? ABSENT : current, incoming === null ? ABSENT : incoming, '');
    return { value: result === ABSENT ? null : result, conflicts };
}
//# sourceMappingURL=providerConfigMerge.js.map