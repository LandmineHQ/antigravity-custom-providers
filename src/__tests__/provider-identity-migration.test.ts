import { afterEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';
import { randomUUID } from 'node:crypto';
import { buildLegacyMigrationPreview } from '../providerMigration';
import { planLegacyNativeIdentityMigration } from '../providerIdentityMigration';
import { allocateModelIdentities } from '../modelIdentity';
import { enumerateNativeVariants } from '../providerNativeCatalog';
import { catalogModelSlug, localModelSlug } from '../proxy/modelCatalog';
const directories: string[] = [];
afterEach(() => { for (const directory of directories.splice(0)) fs.rmSync(directory, { recursive: true, force: true }); });
const fixture = (extra: Record<string, unknown> = {}) => buildLegacyMigrationPreview([
  { name: 'models/legacy-one', displayName: 'One', provider: 'openai', apiFormat: 'openai',
    apiUrl: 'https://example.test/v1/chat/completions', externalModelName: 'same-upstream', apiKey: 'private-key',
    reasoningEffort: 'high', ...extra },
  { name: 'models/legacy-two', displayName: 'Two', provider: 'openai', apiFormat: 'openai',
    apiUrl: 'https://example.test/v1/chat/completions', externalModelName: 'same-upstream', apiKey: 'private-key' },
]);
const raw = (assignments: Record<string, number>, reserved: number[] = []) => JSON.stringify({ version: 1, assignments, reserved });

describe('confirmed migration native identity plan', () => {
  it('transfers exact allocated placeholders without reclaiming retired identities or reservations', () => {
    const preview = fixture(), source = raw({ 'models/legacy-one': 412, 'models/legacy-two': 413, 'models/retired': 414 }, [3, 8]);
    const plan = planLegacyNativeIdentityMigration(source, preview, preview.config);
    const migrated = JSON.parse(plan.identityJson!);
    const variants = enumerateNativeVariants(preview.config);
    expect(migrated.assignments).toEqual({ [variants[0].identityName]: 412, [variants[1].identityName]: 413, 'models/retired': 414 });
    expect(migrated.reserved).toEqual([3, 8]); expect(plan.warnings).toEqual([]);
    expect(source).toBe(raw({ 'models/legacy-one': 412, 'models/legacy-two': 413, 'models/retired': 414 }, [3, 8]));
  });
  it('produces registry bytes accepted by the real allocator with the old enum IDs unchanged', () => {
    const preview = fixture(), plan = planLegacyNativeIdentityMigration(raw({ 'models/legacy-one': 400, 'models/legacy-two': 401 }), preview, preview.config);
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'provider-identities-')); directories.push(directory);
    fs.writeFileSync(path.join(directory, 'custom_model_identities.json'), plan.identityJson!);
    const identities = allocateModelIdentities(directory, enumerateNativeVariants(preview.config).map((spec) => ({ name: spec.identityName })));
    expect(identities.map((identity) => identity.placeholderId)).toEqual(['MODEL_PLACEHOLDER_M400', 'MODEL_PLACEHOLDER_M401']);
  });
  it('maps old unique names and distinct catalog aliases to record UUIDs including effort', () => {
    const preview = fixture(), plan = planLegacyNativeIdentityMigration(raw({ 'models/legacy-one': 410, 'models/legacy-two': 411 }), preview, preview.config);
    const aliases = JSON.parse(plan.aliasesJson).aliases;
    const legacyModels = ['one', 'two'].map((name) => ({ name: `models/legacy-${name}`, externalModelName: 'same-upstream' }));
    for (const [index, identity] of preview.legacyIdentities.entries()) {
      const expected = { kind: 'model', providerRecordId: identity.providerRecordId, modelRecordId: identity.modelRecordId, ...(index === 0 ? { effort: 'high' } : {}) };
      expect(aliases[identity.legacyName]).toEqual(expected);
      expect(aliases[catalogModelSlug(legacyModels[index], legacyModels)]).toEqual(expected);
      expect(aliases[`models/${localModelSlug(legacyModels[index])}`]).toEqual(expected);
    }
    expect(aliases['same-upstream']).toBeUndefined(); expect(plan.aliasesJson).not.toContain('private-key');
  });
  it('keeps disabled records allocated so re-enabling restores the same native identity', () => {
    const preview = fixture({ enabled: false });
    const plan = planLegacyNativeIdentityMigration(raw({ 'models/legacy-one': 420, 'models/legacy-two': 421 }), preview, preview.config);
    const first = preview.legacyIdentities[0];
    expect(JSON.parse(plan.identityJson!).assignments[`models/record-${first.modelRecordId}-high`]).toBe(420);
  });
  it('allows provider renames and model regrouping without changing native ownership', () => {
    const preview = fixture(), config = structuredClone(preview.config);
    const oldKey = Object.keys(config.providers)[0], oldProvider = config.providers[oldKey];
    const moved = oldProvider.models.shift()!, newId = randomUUID();
    config.providers.renamed = { ...oldProvider, recordId: newId, models: [moved] };
    const plan = planLegacyNativeIdentityMigration(raw({ 'models/legacy-one': 430, 'models/legacy-two': 431 }), preview, config);
    expect(JSON.parse(plan.aliasesJson).aliases['models/legacy-one'].providerRecordId).toBe(newId);
    expect(JSON.parse(plan.identityJson!).assignments[`models/record-${moved.recordId}-high`]).toBe(430);
  });
  it('is idempotent when the same transfer has already been planned', () => {
    const preview = fixture(), first = planLegacyNativeIdentityMigration(raw({ 'models/legacy-one': 440, 'models/legacy-two': 441 }), preview, preview.config);
    const second = planLegacyNativeIdentityMigration(first.identityJson!, preview, preview.config);
    expect(second.identityJson).toBeUndefined(); expect(second.aliasesJson).toBe(first.aliasesJson); expect(second.warnings).toEqual([]);
  });
  it('warns instead of guessing when no saved allocation exists', () => {
    const preview = fixture(), plan = planLegacyNativeIdentityMigration(undefined, preview, preview.config);
    expect(plan.identityJson).toBeUndefined(); expect(plan.warnings).toHaveLength(2);
    expect(plan.warnings.every((warning) => warning.code === 'native-identity-unassigned' && warning.requiresAttention)).toBe(true);
    expect(JSON.stringify(plan)).not.toContain('private-key');
  });
  it('blocks corrupted metadata, duplicate enum ownership, unsafe fields and native reservations', () => {
    const preview = fixture();
    for (const source of ['bad json', '{}', raw({ 'models/legacy-one': 651 }), raw({ a: 5, b: 5 }),
      raw({ 'models/legacy-one': 450 }, [450]), '{"version":1,"assignments":{"__proto__":3},"reserved":[]}'])
      expect(() => planLegacyNativeIdentityMigration(source, preview, preview.config)).toThrow();
  });
  it('blocks overwriting an allocation already assigned to the target identity', () => {
    const preview = fixture(), identity = enumerateNativeVariants(preview.config)[0].identityName;
    expect(() => planLegacyNativeIdentityMigration(raw({ 'models/legacy-one': 460, [identity]: 461 }), preview, preview.config)).toThrow('overwrite');
  });
  it('retains removed source allocations as retired slots instead of assigning them to another record', () => {
    const preview = fixture(), config = structuredClone(preview.config);
    const provider = Object.values(config.providers)[0]; provider.models.shift();
    const plan = planLegacyNativeIdentityMigration(raw({ 'models/legacy-one': 470, 'models/legacy-two': 471 }), preview, config);
    expect(JSON.parse(plan.identityJson!).assignments['models/legacy-one']).toBe(470);
    expect(JSON.parse(plan.aliasesJson).aliases['models/legacy-one']).toBeUndefined();
  });
  it('blocks capability changes rather than redirecting an old effort selection', () => {
    const preview = fixture(), config = structuredClone(preview.config);
    Object.values(config.providers)[0].models[0].reasoningEfforts = { max: 'max' };
    Object.values(config.providers)[0].models[0].defaultReasoningEffort = 'max';
    expect(() => planLegacyNativeIdentityMigration(raw({ 'models/legacy-one': 480 }), preview, config)).toThrow('reasoning');
  });
});
