import { afterEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as http from 'node:http';
import * as zlib from 'node:zlib';
import { tmpdir } from 'node:os';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import { mergeRemoteAgentModelOptions } from '../proxy/modelCatalog';
import * as modelCatalog from '../proxy/modelCatalog';
import * as thoughtSignatures from '../proxy/thoughtSignatures';
import * as modelUtils from '../proxy/modelUtils';
import * as modelIdentity from '../modelIdentity';
import { validateCustomModel } from '../schemaValidator';
import { writeJsonAtomic } from '../modelStore';
import { listenProxy } from '../proxy/listen';
import { CloudCodeRouting } from '../proxy/cloudCodeRouting';
import * as customRequest from '../proxy/customRequest';
import * as googlePoolFailover from '../proxy/googlePoolFailover';
import * as loopbackSecurity from '../proxy/loopbackSecurity';
import * as subagentRoutingModule from '../proxy/subagentRouting';
import * as subagentModels from '../proxy/subagentModels';
import * as nativeSubagentResponse from '../proxy/nativeSubagentResponse';
import * as nativeModelRedirects from '../nativeModelRedirects';
import * as providerRuntimeModule from '../providerRuntime';
import * as providerNativeSelectionModule from '../providerNativeSelection';
import { serializeProviderConfig, type ProviderConfig } from '../providerConfig';
import type { ProxyStartOptions } from '../proxy';
import log from 'electron-log';

vi.mock('electron-log', () => ({ default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }));

const compiledProxy = ts.transpileModule(fs.readFileSync(path.resolve('src/proxy.ts'), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true },
}).outputText;

const servers: http.Server[] = [];
const proxies: { stopProxy(): Promise<void> }[] = [];
const directories: string[] = [];

afterEach(async () => {
  providerRuntimeModule.closeProviderRuntimes();
  for (const server of servers) server.closeAllConnections();
  for (const proxy of proxies.splice(0)) await proxy.stopProxy();
  await Promise.all(servers.splice(0).map((server) => new Promise<void>((resolve) => server.close(() => resolve()))));
  for (const directory of directories.splice(0)) {
    if (path.dirname(directory) !== path.resolve(tmpdir()) || !path.basename(directory).startsWith('agy-remote-models-')) {
      throw new Error('Unexpected fixture cleanup path');
    }
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

function makeTempDir(): string {
  const directory = fs.mkdtempSync(path.join(tmpdir(), 'agy-remote-models-'));
  directories.push(directory);
  return directory;
}

async function serve(handler: http.RequestListener): Promise<string> {
  const server = http.createServer(handler);
  servers.push(server);
  return `http://127.0.0.1:${await listenProxy(server, 0)}`;
}

async function proxyFixture(
  upstream: string,
  options: { legacyModels?: Record<string, unknown>[]; providerConfig?: ProviderConfig } = {},
) {
  const directory = makeTempDir();
  const legacyModels = options.legacyModels ?? [];
  if (options.providerConfig) {
    fs.writeFileSync(path.join(directory, 'providers.yaml'), serializeProviderConfig(options.providerConfig), 'utf8');
  } else {
    fs.writeFileSync(path.join(directory, 'custom_models.json'), JSON.stringify({ models: legacyModels }), 'utf8');
  }

  const forwarded: { target: string; method?: string; headers: http.OutgoingHttpHeaders }[] = [];
  const log = { info: vi.fn(), error: vi.fn(), warn: vi.fn() };
  const dependencies: Record<string, unknown> = {
    http: {
      ...http,
      createServer: (handler: http.RequestListener) => {
        const server = http.createServer(handler);
        servers.push(server);
        return server;
      },
    },
    https: {
      request: (target: URL, reqOptions: http.RequestOptions, callback: (response: http.IncomingMessage) => void) => {
        forwarded.push({ target: target.href, method: reqOptions.method, headers: { ...reqOptions.headers } });
        return http.request(new URL(target.pathname + target.search, upstream), reqOptions, callback);
      },
    },
    fs,
    path,
    zlib,
    electron: { app: { getAppPath: () => path.resolve('scratch/remote-models-fixture') } },
    'electron-log': log,
    './proxy/shared': { startCleanupInterval: vi.fn(), stopCleanupInterval: vi.fn(), recordOfficialQuota: vi.fn() },
    './proxy/modelUtils': modelUtils,
    './proxy/modelCatalog': modelCatalog,
    './proxy/thoughtSignatures': thoughtSignatures,
    './modelIdentity': modelIdentity,
    './proxy/subagentRouting': subagentRoutingModule,
    './proxy/subagentModels': subagentModels,
    './proxy/googlePoolFailover': googlePoolFailover,
    './proxy/nativeSubagentResponse': nativeSubagentResponse,
    './proxy/cloudCodeRouting': { CloudCodeRouting },
    './proxy/customRequest': customRequest,
    './nativeModelRedirects': nativeModelRedirects,
    './modelStore': { readModelConfig: () => legacyModels, writeJsonAtomic },
    './schemaValidator': { validateCustomModel },
    './cryptoStore': {
      isEncryptionAvailable: () => false,
      encryptModels: (items: unknown) => JSON.parse(JSON.stringify(items)),
      encryptString: (value: string) => value,
      protectStoredSecret: (value: string) => value,
      decryptModels: (items: unknown) => JSON.parse(JSON.stringify(items)),
      decryptString: (value: string) => value,
      removePlaintextBackup: () => false,
    },
    './proxy/loopbackSecurity': loopbackSecurity,
    './proxy/listen': {
      getRequiredProxyPort: () => undefined,
      listenProxy: (server: http.Server) => listenProxy(server, 0),
    },
    './providerRuntime': providerRuntimeModule,
    './providerNativeSelection': providerNativeSelectionModule,
  };
  const module = {
    exports: {} as { startProxy(opts: ProxyStartOptions): Promise<number>; stopProxy(): Promise<void> },
  };
  runInNewContext(compiledProxy, {
    module,
    exports: module.exports,
    URL,
    Buffer,
    AbortController,
    process,
    setTimeout,
    clearTimeout,
    require: (id: string) => {
      if (!Object.hasOwn(dependencies, id)) throw new Error(`Unexpected proxy dependency: ${id}`);
      return dependencies[id];
    },
  });
  proxies.push(module.exports);
  const port = await module.exports.startProxy({ dataDirectory: directory });
  return { url: `http://127.0.0.1:${port}`, forwarded, log, directory };
}

function sendRequest(
  url: string,
  method: 'GET' | 'POST' = 'GET',
  body?: string,
  extraHeaders: Record<string, string> = {},
) {
  return new Promise<{ status: number; headers: http.IncomingHttpHeaders; body: Buffer }>((resolve, reject) => {
    const headers: Record<string, string | number> = {
      authorization: 'Bearer aicode-fixture-token',
      'accept-encoding': 'gzip',
      ...extraHeaders,
    };
    if (body !== undefined) {
      headers['content-type'] = headers['content-type'] ?? 'application/json';
      headers['content-length'] = Buffer.byteLength(body);
    }
    const request = http.request(url, { method, headers }, (response) => {
      const chunks: Buffer[] = [];
      response.on('data', (chunk: Buffer) => chunks.push(chunk));
      response.on('error', reject);
      response.on('end', () =>
        resolve({ status: response.statusCode || 0, headers: response.headers, body: Buffer.concat(chunks) }),
      );
    });
    request.setTimeout(3000, () => request.destroy(new Error('Request timed out')));
    request.on('error', reject);
    if (body !== undefined) request.write(body);
    request.end();
  });
}

describe('mergeRemoteAgentModelOptions', () => {
  it('appends custom placeholder options while preserving official models, order, and companion fields', () => {
    const upstream = {
      models: [
        { model: 'MODEL_PLACEHOLDER_M667', displayName: 'Orchestrator (Carbon)', isDefault: true },
        { model: 'MODEL_PLACEHOLDER_M537', displayName: 'Orchestrator (Neon)', modelId: 'gemini-pro-orchestrator-neon' },
      ],
      modelTiers: { proModels: [{ model: 'MODEL_PLACEHOLDER_M667' }] },
      groupedModels: { 'gemini-4-neon': { variants: [] } },
      defaultAgentModelId: 'gemini-pro-orchestrator',
    };
    const snapshot = structuredClone(upstream);
    const merged = mergeRemoteAgentModelOptions(upstream, [
      {
        placeholderId: 'MODEL_PLACEHOLDER_M554',
        placeholderValue: 1554,
        modelId: 'kimi-k3.1-pro-high',
        displayName: 'Kimi K3.1 Pro (High)',
        description: 'Custom reasoning model',
      },
      {
        placeholderValue: 1577,
        modelId: 'deepseek-v4.1-flash',
        displayName: 'DeepSeek-V4.1-Flash',
      },
    ]);
    expect(merged.changed).toBe(true);
    expect(merged.added).toBe(2);
    expect(upstream).toEqual(snapshot);
    expect(merged.payload).toEqual({
      ...snapshot,
      models: [
        ...snapshot.models,
        {
          model: 'MODEL_PLACEHOLDER_M554',
          displayName: 'Kimi K3.1 Pro (High)',
          description: 'Custom reasoning model',
          isDefault: false,
          modelId: 'kimi-k3.1-pro-high',
        },
        {
          model: 'MODEL_PLACEHOLDER_M577',
          displayName: 'DeepSeek-V4.1-Flash',
          isDefault: false,
          modelId: 'deepseek-v4.1-flash',
        },
      ],
    });
  });

  it('deduplicates against string enums, numeric enums, modelId, and duplicate seeds', () => {
    const upstream = {
      models: [
        { model: 'MODEL_PLACEHOLDER_M401', modelId: 'official-a' },
        { model: 1402, modelId: 'official-b' },
        { model: '1403', model_id: 'official-c' },
      ],
    };
    const merged = mergeRemoteAgentModelOptions(upstream, [
      { placeholderId: 'MODEL_PLACEHOLDER_M401', placeholderValue: 1401, modelId: 'custom-a' },
      { placeholderId: 'MODEL_PLACEHOLDER_M402', placeholderValue: 1402, modelId: 'custom-b' },
      { placeholderId: 'MODEL_PLACEHOLDER_M403', placeholderValue: 1403, modelId: 'custom-c' },
      { placeholderId: 'MODEL_PLACEHOLDER_M404', placeholderValue: 1404, modelId: 'official-c' },
      { placeholderId: 'MODEL_PLACEHOLDER_M405', placeholderValue: 1405, modelId: 'custom-unique', displayName: 'Unique' },
      { placeholderId: 'MODEL_PLACEHOLDER_M405', placeholderValue: 1405, modelId: 'custom-dup', displayName: 'Dup' },
    ]);
    expect(merged.changed).toBe(true);
    expect(merged.added).toBe(1);
    const payload = merged.payload as { models: Record<string, unknown>[] };
    expect(payload.models).toHaveLength(4);
    expect(payload.models[3]).toEqual({
      model: 'MODEL_PLACEHOLDER_M405',
      displayName: 'Unique',
      isDefault: false,
      modelId: 'custom-unique',
    });
  });

  it('handles empty protojson objects and leaves malformed, error, or empty inputs untouched', () => {
    const emptyProto = mergeRemoteAgentModelOptions({}, [{ placeholderId: 'MODEL_PLACEHOLDER_M410', displayName: 'A' }]);
    expect(emptyProto.changed).toBe(true);
    expect(emptyProto.payload).toEqual({
      models: [{ model: 'MODEL_PLACEHOLDER_M410', displayName: 'A', isDefault: false }],
    });

    const seed = [{ placeholderId: 'MODEL_PLACEHOLDER_M410', displayName: 'A' }];
    for (const bad of [null, [], 'raw', { models: {} }, { models: 'invalid' }, { error: { code: 403 } }]) {
      const result = mergeRemoteAgentModelOptions(bad, seed);
      expect(result.changed).toBe(false);
      expect(result.added).toBe(0);
      expect(result.payload).toBe(bad);
    }

    const noValidEnum = mergeRemoteAgentModelOptions({ models: [] }, [
      { placeholderId: 'MODEL_UNSPECIFIED' },
      { placeholderValue: 0 },
      {},
    ]);
    expect(noValidEnum.changed).toBe(false);
    expect(noValidEnum.added).toBe(0);
  });
});

describe('AICode /__aicode proxy routing and remote:listAvailableModels injection', () => {
  const PROVIDER = '10000000-0000-4000-8000-000000000001';
  const MODEL_1 = '20000000-0000-4000-8000-000000000001';
  const MODEL_2 = '20000000-0000-4000-8000-000000000002';
  const MODEL_DISABLED = '20000000-0000-4000-8000-000000000003';

  const sampleYamlConfig = (): ProviderConfig => ({
    schemaVersion: 1,
    providers: {
      custom: {
        recordId: PROVIDER,
        displayName: 'Fixture Provider',
        baseURL: 'https://provider.example/v1',
        api: 'openai-completions',
        apiKeyEnv: 'FIXTURE_KEY',
        models: [
          {
            recordId: MODEL_1,
            id: 'kimi-k3.1-pro',
            name: 'Kimi K3.1 Pro',
            reasoningEfforts: { low: 'low', high: 'high' },
            defaultReasoningEffort: 'high',
          },
          {
            recordId: MODEL_2,
            id: 'deepseek-v4.1-flash',
            name: 'DeepSeek-V4.1-Flash',
            reasoningEfforts: false,
          },
          {
            recordId: MODEL_DISABLED,
            id: 'disabled-model',
            name: 'Disabled Model',
            enabled: false,
            reasoningEfforts: false,
          },
        ],
      },
    },
    routing: { defaultTarget: 'origin', rules: [] },
  });

  it('forwards GET /__aicode/v1alpha/remote:listAvailableModels to aicode.googleapis.com and injects YAML variants', async () => {
    const upstream = await serve((req, res) => {
      req.resume();
      req.on('end', () => {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            models: [{ model: 'MODEL_PLACEHOLDER_M667', displayName: 'Orchestrator (Carbon)', isDefault: true }],
            defaultAgentModelId: 'gemini-pro-orchestrator',
          }),
        );
      });
    });
    const proxy = await proxyFixture(upstream, { providerConfig: sampleYamlConfig() });

    const response = await sendRequest(
      `${proxy.url}/__aicode/v1alpha/remote:listAvailableModels?executionIdentity=personal`,
      'GET',
    );
    expect(response.status).toBe(200);
    expect(proxy.forwarded).toHaveLength(1);
    expect(proxy.forwarded[0].method).toBe('GET');
    expect(proxy.forwarded[0].target).toBe(
      'https://aicode.googleapis.com/v1alpha/remote:listAvailableModels?executionIdentity=personal',
    );
    expect(proxy.forwarded[0].headers.host).toBe('aicode.googleapis.com');
    expect(proxy.forwarded[0].headers.authorization).toBe('Bearer aicode-fixture-token');
    expect(proxy.forwarded[0].headers['accept-encoding']).toBeUndefined();
    expect(proxy.forwarded[0].headers['content-length']).toBeUndefined();

    const parsed = JSON.parse(response.body.toString('utf8')) as {
      models: { model: string; modelId?: string; displayName?: string; isDefault?: boolean }[];
      defaultAgentModelId: string;
    };
    expect(parsed.defaultAgentModelId).toBe('gemini-pro-orchestrator');
    expect(parsed.models[0]).toEqual({
      model: 'MODEL_PLACEHOLDER_M667',
      displayName: 'Orchestrator (Carbon)',
      isDefault: true,
    });
    const injected = parsed.models.slice(1);
    expect(injected).toHaveLength(3);
    expect(injected.map((item) => item.modelId).sort()).toEqual([
      'deepseek-v4.1-flash',
      'kimi-k3.1-pro-high',
      'kimi-k3.1-pro-low',
    ]);
    for (const item of injected) {
      expect(item.model).toMatch(/^MODEL_PLACEHOLDER_M\d+$/);
      expect(item.isDefault).toBe(false);
    }
    expect(Number(response.headers['content-length'])).toBe(response.body.length);
  });

  it('supports legacy custom_models.json mode and skips identity allocation when no models are configured', async () => {
    const upstream = await serve((req, res) => {
      req.resume();
      req.on('end', () => {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ models: [{ model: 'MODEL_PLACEHOLDER_M667', displayName: 'Official' }] }));
      });
    });

    const emptyProxy = await proxyFixture(upstream, { legacyModels: [] });
    const emptyRes = await sendRequest(`${emptyProxy.url}/__aicode/v1alpha/remote:listAvailableModels`, 'GET');
    expect(emptyRes.status).toBe(200);
    expect(JSON.parse(emptyRes.body.toString('utf8')).models).toHaveLength(1);
    expect(emptyProxy.forwarded[0].headers['accept-encoding']).toBe('gzip');
    expect(fs.readdirSync(emptyProxy.directory).filter((name) => name.startsWith('custom_model_identities'))).toEqual([]);

    const populatedProxy = await proxyFixture(upstream, {
      legacyModels: [
        {
          name: 'models/custom-legacy',
          displayName: 'Legacy Custom',
          provider: 'openai',
          apiUrl: 'https://provider.example/v1',
          apiKey: 'secret',
          encrypted: true,
          externalModelName: 'legacy-chat',
          enabled: true,
        },
      ],
    });
    const postRes = await sendRequest(`${populatedProxy.url}/__aicode/v1alpha/remote:listAvailableModels`, 'POST', '{}');
    expect(postRes.status).toBe(200);
    const parsed = JSON.parse(postRes.body.toString('utf8')) as { models: Record<string, unknown>[] };
    expect(parsed.models).toHaveLength(2);
    expect(parsed.models[1]).toMatchObject({
      displayName: 'Legacy Custom',
      modelId: 'custom-legacy-chat',
      isDefault: false,
    });
    expect(String(parsed.models[1].model)).toMatch(/^MODEL_PLACEHOLDER_M\d+$/);
  });

  it('passes non-2xx, gzipped, and non-JSON remote:listAvailableModels responses through unchanged', async () => {
    const gzipped = zlib.gzipSync(Buffer.from(JSON.stringify({ models: [] })));
    const cases = [
      { status: 403, headers: { 'content-type': 'application/json' }, body: Buffer.from('{"error":"denied"}') },
      { status: 200, headers: { 'content-type': 'text/plain' }, body: Buffer.from('not-json') },
      { status: 200, headers: { 'content-type': 'application/json', 'content-encoding': 'gzip' }, body: gzipped },
    ];
    let index = 0;
    const upstream = await serve((req, res) => {
      req.resume();
      req.on('end', () => {
        const next = cases[index++];
        res.writeHead(next.status, next.headers);
        res.end(next.body);
      });
    });
    const proxy = await proxyFixture(upstream, { providerConfig: sampleYamlConfig() });

    for (const expected of cases) {
      const response = await sendRequest(`${proxy.url}/__aicode/v1alpha/remote:listAvailableModels`, 'GET');
      expect(response.status).toBe(expected.status);
      expect(response.body).toEqual(expected.body);
    }
  });

  it('transparently forwards all other /__aicode paths to aicode.googleapis.com without disturbing Gemini/Cloud Code routes', async () => {
    const upstream = await serve((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', () => {
        if (req.url === '/v1alpha/streamGenerateContent?alt=sse') {
          res.writeHead(200, { 'content-type': 'text/event-stream' });
          res.write('data: {"chunk":1}\n\n');
          res.end('data: {"chunk":2}\n\n');
          return;
        }
        res.writeHead(200, { 'content-type': 'application/json', 'x-echo-url': req.url || '' });
        res.end(JSON.stringify({ url: req.url, method: req.method, body: Buffer.concat(chunks).toString('utf8') }));
      });
    });
    const proxy = await proxyFixture(upstream, { providerConfig: sampleYamlConfig() });

    const cfg = await sendRequest(`${proxy.url}/__aicode/v1alpha/fetchConfig?surface=desktop`, 'GET');
    expect(cfg.status).toBe(200);
    expect(JSON.parse(cfg.body.toString('utf8'))).toEqual({
      url: '/v1alpha/fetchConfig?surface=desktop',
      method: 'GET',
      body: '',
    });

    const sse = await sendRequest(
      `${proxy.url}/__aicode/v1alpha/streamGenerateContent?alt=sse`,
      'POST',
      '{"prompt":"hi"}',
    );
    expect(sse.status).toBe(200);
    expect(sse.headers['content-type']).toBe('text/event-stream');
    expect(sse.body.toString('utf8')).toBe('data: {"chunk":1}\n\ndata: {"chunk":2}\n\n');

    const scotty = await sendRequest(`${proxy.url}/__aicode/upload/v1alpha/remote:createAgent`, 'POST', 'payload');
    expect(scotty.status).toBe(200);
    expect(JSON.parse(scotty.body.toString('utf8'))).toEqual({
      url: '/upload/v1alpha/remote:createAgent',
      method: 'POST',
      body: 'payload',
    });

    // Non-AICode paths still go to their existing origins (not aicode.googleapis.com).
    const nativeModels = await sendRequest(`${proxy.url}/v1beta/models`, 'GET');
    expect(nativeModels.status).toBe(200);

    expect(proxy.forwarded.map((entry) => entry.target)).toEqual([
      'https://aicode.googleapis.com/v1alpha/fetchConfig?surface=desktop',
      'https://aicode.googleapis.com/v1alpha/streamGenerateContent?alt=sse',
      'https://aicode.googleapis.com/upload/v1alpha/remote:createAgent',
      'https://generativelanguage.googleapis.com/v1beta/models',
    ]);
    // Transparent AICode pass-through keeps the caller's accept-encoding header.
    expect(proxy.forwarded[0].headers['accept-encoding']).toBe('gzip');
  });

  it('rejects protocol-relative /__aicode targets without contacting upstream', async () => {
    const upstream = await serve((_req, res) => {
      res.writeHead(200);
      res.end('must-not-reach');
    });
    const proxy = await proxyFixture(upstream, { providerConfig: sampleYamlConfig() });

    for (const badPath of ['/__aicode//evil.example/v1alpha/remote:listAvailableModels', '/__aicode/\\evil.example']) {
      const response = await sendRequest(`${proxy.url}${badPath}`, 'GET');
      expect(response.status).toBe(400);
    }
    expect(proxy.forwarded).toHaveLength(0);
  });

  it('omits historical user images on text-only model checkpoint requests routed through Cloud Code envelope', async () => {
    const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC';
    let captured: Record<string, unknown> | undefined;
    const upstream = await serve(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));
      captured = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write(
        `data: ${JSON.stringify({
          choices: [{ index: 0, delta: { content: 'Summary.' }, finish_reason: null }],
        })}\n\n`,
      );
      res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })}\n\n`);
      res.end('data: [DONE]\n\n');
    });
    const baseConfig = sampleYamlConfig();
    baseConfig.providers.custom.baseURL = `${upstream}/v1`;
    const proxy = await proxyFixture(upstream, {
      providerConfig: baseConfig,
    });
    const envelope = {
      project: 'fixture-project',
      requestId: 'checkpoint-req',
      model: `custom-${MODEL_2}`,
      requestType: 'checkpoint',
      request: {
        contents: [
          { role: 'user', parts: [{ text: 'Look at this.' }, { inlineData: { mimeType: 'image/png', data: png } }] },
          { role: 'model', parts: [{ text: 'Seen.' }] },
          { role: 'user', parts: [{ text: 'Summarize the session.' }] },
        ],
      },
    };
    const response = await sendRequest(
      `${proxy.url}/v1internal:streamGenerateContent?alt=sse`,
      'POST',
      JSON.stringify(envelope),
    );
    expect(response.status).toBe(200);
    const serialized = JSON.stringify(captured);
    expect(serialized).not.toContain(png);
    expect(serialized).not.toContain('input_image');
    expect(serialized).toContain('Image omitted');
    expect(serialized).toContain('Summarize the session.');
    expect(vi.mocked(log.info).mock.calls.map(([m]) => String(m))).toContainEqual(
      expect.stringContaining('Checkpoint request for text-only model DeepSeek-V4.1-Flash: omitted unsupported images'),
    );
  });
});
