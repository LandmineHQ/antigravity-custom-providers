/** Bind provider management to the existing host's discovery and encrypted storage adapters. */
import * as path from 'node:path';
import * as fs from 'node:fs';
import { planLegacyNativeIdentityMigration } from './providerIdentityMigration';
import { ProviderService, validateProviderCredentialDraft } from './providerService';
import { readNativeModelRedirects } from './nativeModelRedirects';
import type { createModelManager, DiscoveredModel } from './modelManagement';
import type { ModelEntry, SecretCodec } from './modelStore';
import { PROVIDER_APIS, normalizeProviderConfig, type ProviderApi } from './providerConfig';

export function createProviderManagement(
  manager: ReturnType<typeof createModelManager>, codec: SecretCodec,
  options: { refresh?: () => Promise<unknown> } = {},
): ProviderService {
  const directory = path.dirname(manager.store.filename);
  let service: ProviderService;
  const decrypt = (ciphertext: string, label: string): string => {
    try {
      const plain = codec.decryptString(ciphertext);
      if (typeof plain !== 'string' || plain.startsWith('DECRYPTION_FAILED')) throw new Error();
      return plain;
    } catch { throw new Error(`A legacy ${label} cannot be decrypted. Repair it before migrating.`); }
  };
  service = new ProviderService({
    directory, codec, refresh: options.refresh,
    readLegacy: () => manager.store.read().map((saved) => {
      const model: ModelEntry = { ...saved };
      if (model.encrypted && typeof model.apiKey === 'string' && model.apiKey && model.apiKey !== 'none')
        model.apiKey = decrypt(model.apiKey, 'key');
      if (model.encryptedHeaders && model.customHeaders) {
        if (typeof model.customHeaders !== 'object' || Array.isArray(model.customHeaders)) throw new Error('Invalid legacy private headers.');
        model.customHeaders = Object.fromEntries(Object.entries(model.customHeaders).map(([name, ciphertext]) => {
          if (typeof ciphertext !== 'string') throw new Error('Invalid legacy private header.');
          return [name, decrypt(ciphertext, 'header')];
        }));
      }
      // Keep account-pool metadata opaque. The pure migration planner emits its loss-of-fidelity warning.
      return model;
    }),
    readLegacyRedirects: () => readNativeModelRedirects(directory),
    prepareMigrationFiles: (preview, config) => {
      let raw: string | undefined;
      try { raw = fs.readFileSync(path.join(directory, 'custom_model_identities.json'), 'utf8'); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
          throw new Error('Native model identities cannot be read. Repair them before migration.');
      }
      const plan = planLegacyNativeIdentityMigration(raw, preview, config);
      return { files: [
        ...(plan.identityJson === undefined ? [] : [{ filename: 'custom_model_identities.json', content: plan.identityJson }]),
        { filename: 'provider_legacy_aliases.json', content: plan.aliasesJson },
      ], warnings: plan.warnings };
    },
    discover: async (input) => {
      const payload = input || {};
      const saved = service.runtime.enabled() && typeof payload.providerRecordId === 'string'
        ? Object.values(service.runtime.config.reload().config.providers).find((provider) =>
          provider.recordId.toLowerCase() === String(payload.providerRecordId).toLowerCase()) : undefined;
      if (payload.providerRecordId !== undefined && !saved) throw new Error('The saved provider record is unavailable. Reload before discovery.');
      const api = payload.api ?? saved?.api;
      if (!PROVIDER_APIS.includes(api as ProviderApi)) throw new Error('Choose an explicit supported API protocol for discovery.');
      const baseURL = payload.baseURL ?? saved?.baseURL;
      const apiKeyEnv = payload.apiKeyEnv ?? saved?.apiKeyEnv;
      // Reuse the same credential-free endpoint/environment validation as YAML, without writing a file.
      const validated = normalizeProviderConfig({ schemaVersion: 1, providers: { discovery: {
        recordId: saved?.recordId || '10000000-0000-4000-8000-000000000001', api, baseURL,
        ...(apiKeyEnv === undefined ? {} : { apiKeyEnv }), models: [],
      } } }).config.providers.discovery;
      const draft = validateProviderCredentialDraft({
        ...(payload.apiKey === undefined ? {} : { apiKey: payload.apiKey }),
        ...(payload.customHeaders === undefined ? {} : { headers: payload.customHeaders }),
      });
      const endpoint = (value: string): string => {
        const url = new URL(value); url.hash = ''; url.pathname = url.pathname.replace(/\/+$/, '') || '/'; return url.toString();
      };
      const changed = !!saved && (api !== saved.api || endpoint(validated.baseURL) !== endpoint(saved.baseURL));
      const freshKey = typeof draft.apiKey === 'string' && !!draft.apiKey;
      const freshEnvironment = typeof payload.apiKeyEnv === 'string' && payload.apiKeyEnv !== saved?.apiKeyEnv;
      if (changed && !freshKey && !freshEnvironment)
        throw new Error('Enter fresh credentials to discover models after changing the protocol or server address.');
      let apiKey = freshKey ? draft.apiKey as string : apiKeyEnv ? process.env[String(apiKeyEnv)] || '' : '';
      let headers: Record<string, string> = {};
      if (saved && !changed) {
        const credentials = service.runtime.credentials.resolve(saved);
        apiKey = freshKey ? draft.apiKey as string : credentials.apiKey; headers = credentials.headers;
      }
      if (draft.headers === null) headers = {};
      else if (draft.headers) {
        const merged = new Map(Object.entries(headers).map(([name, value]) => [name.toLowerCase(), [name, value] as [string, string]]));
        for (const [name, value] of Object.entries(draft.headers)) {
          merged.delete(name.toLowerCase()); if (value) merged.set(name.toLowerCase(), [name, value]);
        }
        headers = Object.fromEntries(merged.values());
      }
      validateProviderCredentialDraft({ apiKey, headers });
      const format = api === 'openai-responses' ? 'openai-responses' : api === 'anthropic-messages' ? 'anthropic' :
        api === 'google-generative-ai' ? 'google' : 'openai';
      try {
        const result = await manager.discoverModels({ provider: format === 'openai-responses' ? 'openai' : format,
          apiFormat: format, apiUrl: validated.baseURL, apiKey, customHeaders: headers });
        if (!result?.success || !Array.isArray(result.models)) throw new Error();
        const secrets = [apiKey, ...Object.values(headers)].filter(Boolean);
        const publicText = (text: unknown): text is string => typeof text === 'string' &&
          !/[\u0000-\u001f\u007f]/.test(text) && !secrets.some((secret) => text.includes(secret));
        const directoryModels: DiscoveredModel[] = result.models;
        const models = directoryModels.filter((model) => model && publicText(model.id)).map((model) => {
          const name = model.displayName || (model as unknown as { name?: string }).name;
          return { id: model.id, ...(publicText(name) ? { name, displayName: name } : {}),
            ...(typeof model.contextWindow === 'number' && Number.isSafeInteger(model.contextWindow) && model.contextWindow > 0 ? { contextWindow: model.contextWindow } : {}),
            ...(typeof model.maxOutputTokens === 'number' && Number.isSafeInteger(model.maxOutputTokens) && model.maxOutputTokens > 0 ? { maxOutputTokens: model.maxOutputTokens } : {}),
            ...(typeof model.supportsVision === 'boolean' ? { supportsVision: model.supportsVision } : {}),
            ...(typeof model.supportsThinking === 'boolean' ? { supportsThinking: model.supportsThinking } : {}) };
        });
        return { success: true, models, ...(Number.isInteger(result.status) ? { status: result.status } : {}) };
      } catch { throw new Error('Model discovery failed. Check the protocol, endpoint, and credentials before retrying.'); }
    },
  });
  return service;
}
