import { describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mergeProviderEdit, type ProviderEdit } from '../providerConfigMerge';

function fixture(): ProviderEdit {
  return { providerId: 'custom-api', provider: { recordId: randomUUID(), api: 'openai-completions',
    baseURL: 'https://example.test/v1', displayName: 'Original', models: [
      { recordId: randomUUID(), id: 'same', name: 'First', maxTokens: 1024 },
      { recordId: randomUUID(), id: 'same', name: 'Second', maxTokens: 2048 },
    ] } };
}
const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value));

describe('provider three-way merge', () => {
  it('merges different provider fields without mutating inputs', () => {
    const base = fixture(), current = copy(base), draft = copy(base);
    current.provider.baseURL = 'https://new.example.test/v1';
    draft.provider.displayName = 'Edited remotely';
    const before = copy([base, current, draft]);
    const result = mergeProviderEdit(base, current, draft);
    expect(result.conflicts).toEqual([]);
    expect(result.value?.provider).toMatchObject({ baseURL: current.provider.baseURL, displayName: draft.provider.displayName });
    expect([base, current, draft]).toEqual(before);
  });

  it('reports only the conflicting field, retaining current value and independent edits', () => {
    const base = fixture(), current = copy(base), draft = copy(base);
    current.provider.baseURL = 'https://local.test/v1';
    draft.provider.baseURL = 'https://remote.test/v1'; draft.provider.displayName = 'Remote';
    const result = mergeProviderEdit(base, current, draft);
    expect(result.conflicts).toEqual([{ path: 'provider.baseURL', kind: 'edit/edit' }]);
    expect(result.value?.provider.baseURL).toBe(current.provider.baseURL);
    expect(result.value?.provider.displayName).toBe('Remote');
  });

  it('merges changes to duplicate upstream IDs by independent record UUID', () => {
    const base = fixture(), current = copy(base), draft = copy(base);
    current.provider.models[0].name = 'Local first'; draft.provider.models[1].name = 'Remote second';
    const result = mergeProviderEdit(base, current, draft);
    expect(result.conflicts).toEqual([]);
    expect(result.value?.provider.models.map((model) => model.name)).toEqual(['Local first', 'Remote second']);
  });

  it('merges different fields on the same model record', () => {
    const base = fixture(), current = copy(base), draft = copy(base);
    current.provider.models[0].id = 'upstream-renamed'; draft.provider.models[0].maxTokens = 4096;
    expect(mergeProviderEdit(base, current, draft).value?.provider.models[0])
      .toMatchObject({ id: 'upstream-renamed', maxTokens: 4096, recordId: base.provider.models[0].recordId });
  });

  it('detects delete/edit conflicts instead of resurrecting or silently deleting a model', () => {
    const base = fixture(), current = copy(base), draft = copy(base);
    current.provider.models.shift(); draft.provider.models[0].name = 'Changed after deletion';
    const result = mergeProviderEdit(base, current, draft);
    expect(result.conflicts).toEqual([{ path: `provider.models[${base.provider.models[0].recordId}]`, kind: 'delete/edit' }]);
    expect(result.value?.provider.models).toHaveLength(1);
  });

  it('retains independent additions and deletions', () => {
    const base = fixture(), current = copy(base), draft = copy(base);
    current.provider.models.push({ recordId: randomUUID(), id: 'new-local' });
    draft.provider.models.shift(); draft.provider.models.push({ recordId: randomUUID(), id: 'new-remote' });
    const result = mergeProviderEdit(base, current, draft);
    expect(result.conflicts).toEqual([]);
    expect(result.value?.provider.models.map((model) => model.id)).toEqual(['same', 'new-remote', 'new-local']);
  });

  it('retains a remote reorder along with local metadata changes', () => {
    const base = fixture(), current = copy(base), draft = copy(base);
    current.provider.models[0].name = 'Edited locally'; draft.provider.models.reverse();
    const result = mergeProviderEdit(base, current, draft);
    expect(result.conflicts).toEqual([]);
    expect(result.value?.provider.models[1].name).toBe('Edited locally');
  });

  it('detects conflicting relative model order', () => {
    const base = fixture(); base.provider.models.push({ recordId: randomUUID(), id: 'third' });
    const current = copy(base), draft = copy(base);
    current.provider.models = [current.provider.models[1], current.provider.models[0], current.provider.models[2]];
    draft.provider.models.reverse();
    expect(mergeProviderEdit(base, current, draft).conflicts).toContainEqual({ path: 'provider.models.order', kind: 'edit/edit' });
  });

  it('merges editable provider rename and local edits under the same UUID', () => {
    const base = fixture(), current = copy(base), draft = copy(base);
    current.provider.displayName = 'New display'; draft.providerId = 'renamed';
    expect(mergeProviderEdit(base, current, draft)).toMatchObject({ conflicts: [], value: {
      providerId: 'renamed', provider: { displayName: 'New display', recordId: base.provider.recordId },
    } });
  });

  it('accepts an unchanged draft after another client deletes the provider', () => {
    const base = fixture(); expect(mergeProviderEdit(base, null, copy(base))).toEqual({ value: null, conflicts: [] });
  });

  it('reports provider deletion conflicting with remote edits', () => {
    const base = fixture(), draft = copy(base); draft.provider.displayName = 'Unsaved';
    expect(mergeProviderEdit(base, null, draft).conflicts).toEqual([{ path: 'provider', kind: 'delete/edit' }]);
  });

  it('treats identical concurrent edits as already resolved', () => {
    const base = fixture(), draft = copy(base); draft.provider.displayName = 'Same';
    expect(mergeProviderEdit(base, copy(draft), draft)).toEqual({ value: draft, conflicts: [] });
  });
});
