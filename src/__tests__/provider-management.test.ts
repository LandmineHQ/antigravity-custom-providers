import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { randomUUID } from 'node:crypto';
import { createProviderManagement } from '../providerManagement';
import { closeProviderRuntimes } from '../providerRuntime';
import type { createModelManager } from '../modelManagement';
import type { SecretCodec, ModelEntry } from '../modelStore';
import type { ProviderApi, ProviderRecord } from '../providerConfig';

const codec: SecretCodec = {
  encryptString: (plain) => 'test:' + Buffer.from(plain).toString('base64'),
  decryptString: (cipher) => cipher.startsWith('test:') ? Buffer.from(cipher.slice(5), 'base64').toString('utf8') : 'DECRYPTION_FAILED',
};
let directory: string;
beforeEach(() => { directory = fs.mkdtempSync(path.join(os.tmpdir(), 'provider-management-test-')); });
afterEach(() => { closeProviderRuntimes(); vi.restoreAllMocks(); vi.unstubAllEnvs(); fs.rmSync(directory, { recursive: true, force: true }); });
function setup(models: ModelEntry[] = [], injectedCodec = codec) {
  const discoverModels = vi.fn().mockResolvedValue({ success: true, models: [{ id: 'model-one', displayName: 'Model One' }], status: 200 });
  const read = vi.fn(() => models);
  const manager = { store: { filename: path.join(directory, 'custom_models.json'), read }, discoverModels } as unknown as ReturnType<typeof createModelManager>;
  const service = createProviderManagement(manager, injectedCodec), actions = service.actions();
  return { service, discoverModels, read, call: (action: string, payload?: any): any => actions[`storage:providers-${action}`](payload) };
}
function saved(value: ReturnType<typeof setup>, api: ProviderApi = 'openai-completions') {
  const provider: ProviderRecord = { recordId: randomUUID(), api, baseURL: 'https://example.test/tenant-a/v1', models: [] };
  value.service.runtime.config.initialize({ schemaVersion: 1, providers: { custom: provider }, routing: { defaultTarget: 'origin', rules: [] } });
  value.service.runtime.credentials.update(provider.recordId, { apiKey: 'stored-private-key', headers: { 'X-Private': 'stored-private-header' } });
  return provider;
}

describe('provider management discovery adapter', () => {
  it.each([
    ['openai-completions', 'openai', 'openai'], ['openai-responses', 'openai', 'openai-responses'],
    ['anthropic-messages', 'anthropic', 'anthropic'], ['google-generative-ai', 'google', 'google'],
  ] as const)('uses the explicit %s format with only a model-directory call', async (api, provider, apiFormat) => {
    const value = setup(); await value.call('discover', { api, baseURL: 'https://example.test/v1', apiKey: 'draft-key' });
    expect(value.discoverModels).toHaveBeenCalledOnce(); expect(value.discoverModels.mock.calls[0][0]).toEqual({
      provider, apiFormat, apiUrl: 'https://example.test/v1', apiKey: 'draft-key', customHeaders: {},
    });
    expect(fs.readdirSync(directory)).toEqual([]); expect(value.read).not.toHaveBeenCalled();
  });

  it('resolves a saved provider by UUID without returning credentials or adapter-internal fields', async () => {
    const value = setup(), provider = saved(value);
    value.discoverModels.mockResolvedValue({ success: true, models: [{ id: 'model-one', displayName: 'Model One', apiKey: 'stored-private-key' }], status: 200,
      debug: 'stored-private-header', apiKey: 'stored-private-key' });
    const result = await value.call('discover', { providerRecordId: provider.recordId.toUpperCase() });
    expect(value.discoverModels.mock.calls[0][0]).toMatchObject({ apiKey: 'stored-private-key', customHeaders: { 'X-Private': 'stored-private-header' } });
    expect(result.models[0]).toMatchObject({ id: 'model-one', name: 'Model One' });
    expect(JSON.stringify(result)).not.toMatch(/stored-private-key|stored-private-header/);
  });

  it('forwards catalog capabilities to the management UI and drops malformed metadata', async () => {
    const value = setup();
    value.discoverModels.mockResolvedValueOnce({ success: true, status: 200, models: [
      { id: 'vision-reasoner', displayName: 'Vision Reasoner', contextWindow: 200000, maxOutputTokens: 64000,
        supportsVision: true, supportsThinking: true },
      { id: 'text-model', displayName: 'Text Model', contextWindow: -1, maxOutputTokens: 0,
        supportsVision: 'yes', supportsThinking: null },
    ] });
    await expect(value.call('discover', { api: 'openai-completions', baseURL: 'https://example.test/v1', apiKey: 'fresh-key' }))
      .resolves.toEqual({ success: true, status: 200, models: [
        { id: 'vision-reasoner', name: 'Vision Reasoner', displayName: 'Vision Reasoner',
          contextWindow: 200000, maxOutputTokens: 64000, supportsVision: true, supportsThinking: true },
        { id: 'text-model', name: 'Text Model', displayName: 'Text Model' },
      ] });
  });

  it.each(['https://different.test/tenant-a/v1', 'https://example.test/tenant-b/v1', 'https://example.test/tenant-a/v1?tenant=other'])
  ('requires fresh credentials on endpoint change (%s)', async (baseURL) => {
    const value = setup(), provider = saved(value), before = fs.readFileSync(value.service.runtime.credentials.filename, 'utf8');
    await expect(value.call('discover', { providerRecordId: provider.recordId, baseURL })).rejects.toThrow(/fresh|different|chang/i);
    expect(value.discoverModels).not.toHaveBeenCalled(); expect(fs.readFileSync(value.service.runtime.credentials.filename, 'utf8')).toBe(before);
  });

  it('never carries saved headers or a saved key to a changed endpoint even when a fresh key is supplied', async () => {
    const value = setup(), provider = saved(value);
    await value.call('discover', { providerRecordId: provider.recordId, baseURL: 'https://different.test/v1', apiKey: 'fresh-key' });
    expect(value.discoverModels.mock.calls[0][0]).toMatchObject({ apiKey: 'fresh-key', customHeaders: {}, apiUrl: 'https://different.test/v1' });
    expect(value.service.runtime.credentials.resolve(provider)).toMatchObject({ apiKey: 'stored-private-key', headers: { 'X-Private': 'stored-private-header' } });
  });

  it('does not read or decrypt old credentials when fresh authentication is used for a new endpoint/protocol', async () => {
    const value = setup(), provider = saved(value);
    vi.spyOn(value.service.runtime.credentials, 'resolve').mockImplementation(() => { throw new Error('old credential unreadable'); });
    await expect(value.call('discover', { providerRecordId: provider.recordId, api: 'anthropic-messages',
      baseURL: 'https://different.test/v1', apiKey: 'fresh-key' })).resolves.toMatchObject({ success: true });
    expect(value.discoverModels.mock.calls[0][0]).toMatchObject({ provider: 'anthropic', apiFormat: 'anthropic', apiKey: 'fresh-key', customHeaders: {} });
  });

  it('treats a protocol change as an authentication boundary and rejects masked fresh drafts', async () => {
    const value = setup(), provider = saved(value);
    await expect(value.call('discover', { providerRecordId: provider.recordId, api: 'google-generative-ai' })).rejects.toThrow(/fresh|chang/i);
    await expect(value.call('discover', { providerRecordId: provider.recordId, baseURL: 'https://different.test/v1', apiKey: '********' })).rejects.toThrow();
    expect(value.discoverModels).not.toHaveBeenCalled();
  });

  it.each([
    { api: 'unknown', baseURL: 'https://example.test/v1' }, { api: 'openai-completions', baseURL: 'file:///private' },
    { api: 'openai-completions', baseURL: 'https://user:secret@example.test/v1' },
    { api: 'openai-completions', baseURL: 'https://example.test/v1?api_key=secret' },
    { api: 'openai-completions', baseURL: 'https://example.test/v1', apiKey: 'bad\nkey' },
    { api: 'openai-completions', baseURL: 'https://example.test/v1', apiKeyEnv: 'INVALID=NAME' },
    { providerRecordId: 'not-a-record', api: 'openai-completions', baseURL: 'https://example.test/v1' },
  ])('rejects invalid discovery input before the adapter is invoked (%#)', async (payload) => {
    const value = setup(); await expect(value.call('discover', payload)).rejects.toThrow();
    expect(value.discoverModels).not.toHaveBeenCalled(); expect(fs.readdirSync(directory)).toEqual([]);
  });

  it('resolves an explicitly requested environment variable without persisting it', async () => {
    vi.stubEnv('PROVIDER_TEST_DIRECTORY_KEY', 'environment-private-key'); const value = setup();
    const result = await value.call('discover', { api: 'openai-responses', baseURL: 'https://example.test/v1', apiKeyEnv: 'PROVIDER_TEST_DIRECTORY_KEY' });
    expect(value.discoverModels.mock.calls[0][0].apiKey).toBe('environment-private-key');
    expect(JSON.stringify(result)).not.toContain('environment-private-key'); expect(fs.readdirSync(directory)).toEqual([]);
  });

  it('sanitizes thrown and returned adapter errors without echoing any key/header value', async () => {
    const value = setup(), provider = saved(value);
    value.discoverModels.mockRejectedValueOnce(new Error('server echoed stored-private-key stored-private-header'));
    await expect(value.call('discover', { providerRecordId: provider.recordId })).rejects.toThrow('Model discovery failed');
    value.discoverModels.mockResolvedValueOnce({ success: false, error: 'stored-private-key stored-private-header' });
    try { await value.call('discover', { providerRecordId: provider.recordId }); }
    catch (error) { expect(String(error)).not.toMatch(/stored-private-key|stored-private-header/); }
  });
});

describe('native identity migration factory integration', () => {
  it('plans identity transfers without writes, then commits them with YAML and backups on confirmation', () => {
    const legacy = { name: 'models/legacy-stable', provider: 'openai', apiFormat: 'openai',
      apiUrl: 'https://example.test/v1', externalModelName: 'model-one', apiKey: '', reasoningEffort: 'high' } as ModelEntry;
    const identityName = path.join(directory, 'custom_model_identities.json');
    const original = JSON.stringify({ version: 1, assignments: { [legacy.name]: 410 }, reserved: [5] });
    fs.writeFileSync(identityName, original);
    fs.writeFileSync(path.join(directory, 'custom_models.json'), JSON.stringify([legacy]));
    const value = setup([legacy]), preview = value.call('preview-migration');
    expect(fs.readFileSync(identityName, 'utf8')).toBe(original);
    expect(fs.existsSync(value.service.runtime.config.filename)).toBe(false);
    expect(fs.existsSync(path.join(directory, 'provider_legacy_aliases.json'))).toBe(false);
    expect(preview.preview.warnings.some((warning: any) => warning.code === 'native-identity-unassigned')).toBe(false);
    value.call('confirm-migration', { token: preview.token });
    const model = Object.values(value.service.runtime.config.reload().config.providers)[0].models[0];
    expect(JSON.parse(fs.readFileSync(identityName, 'utf8')).assignments[`models/record-${model.recordId}-high`]).toBe(410);
    const aliases = JSON.parse(fs.readFileSync(path.join(directory, 'provider_legacy_aliases.json'), 'utf8'));
    expect(aliases.aliases[legacy.name].modelRecordId).toBe(model.recordId);
    const backups = fs.readdirSync(path.join(directory, 'backups'));
    expect(backups).toHaveLength(1);
    expect(fs.readFileSync(path.join(directory, 'backups', backups[0], 'custom_model_identities.json'), 'utf8')).toBe(original);
  });
  it('shows a missing identity warning in the preview and blocks a damaged registry before confirmation', () => {
    const input = { name: 'models/legacy-stable', provider: 'openai', apiFormat: 'openai',
      apiUrl: 'https://example.test/v1', externalModelName: 'model-one', apiKey: '' } as ModelEntry;
    const value = setup([input]);
    expect(value.call('preview-migration').preview.warnings).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: 'native-identity-unassigned', requiresAttention: true }),
    ]));
    expect(fs.readdirSync(directory)).toEqual([]);
    fs.writeFileSync(path.join(directory, 'custom_model_identities.json'), 'broken');
    expect(() => value.call('preview-migration')).toThrow('Repair invalid or unreadable legacy settings');
    expect(fs.existsSync(value.service.runtime.config.filename)).toBe(false);
  });
});

describe('legacy decryption stays on the host', () => {
  function legacy(): ModelEntry {
    return { name: 'models/legacy', provider: 'google', apiFormat: 'google', apiUrl: 'https://example.test/v1beta',
      externalModelName: 'legacy-model', apiKey: codec.encryptString('legacy-private-key'), encrypted: true,
      customHeaders: { 'X-Private': codec.encryptString('legacy-private-header') }, encryptedHeaders: true,
      googleAccounts: [{ id: 'account', accessToken: 'opaque-google-token', refreshToken: 'opaque-refresh-token' }],
      encryptedGoogleAccounts: true, googlePool: { strategy: 'round-robin' }, contextWindow: 100000, maxOutputTokens: 8000 };
  }
  it('decrypts only key/custom headers and retains pool metadata for an explicit migration warning', () => {
    const input = legacy(), snapshot = JSON.stringify(input), decryptString = vi.fn(codec.decryptString), value = setup([input], { ...codec, decryptString });
    const preview = value.call('preview-migration');
    expect(decryptString.mock.calls.map(([arg]) => arg)).toEqual([input.apiKey, (input.customHeaders as Record<string, string>)['X-Private']]);
    expect(preview.preview.warnings.some((item: any) => item.code === 'google-account-pool')).toBe(true);
    expect(JSON.stringify(preview)).not.toMatch(/legacy-private-key|legacy-private-header|opaque-google-token|opaque-refresh-token/);
    expect(JSON.stringify(input)).toBe(snapshot); expect(fs.readdirSync(directory)).toEqual([]);
  });
  it('does not leak codec exceptions or write a partial migration plan on decryption failure', () => {
    const value = setup([legacy()], { ...codec, decryptString: () => { throw new Error('codec echoed private-key'); } });
    let failure: unknown; try { value.call('preview-migration'); } catch (error) { failure = error; }
    expect(failure).toBeInstanceOf(Error); expect(String(failure)).not.toContain('private-key'); expect(fs.readdirSync(directory)).toEqual([]);
  });
});
