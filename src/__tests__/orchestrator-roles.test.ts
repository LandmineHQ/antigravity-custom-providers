import * as nativeModelRedirects from '../nativeModelRedirects';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as http from 'node:http';
import * as zlib from 'node:zlib';
import { tmpdir } from 'node:os';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import { mergeOrchestratorModelRoles } from '../proxy/modelCatalog';
import * as modelCatalog from '../proxy/modelCatalog';
import * as thoughtSignatures from '../proxy/thoughtSignatures';
import * as modelUtils from '../proxy/modelUtils';
import * as modelIdentity from '../modelIdentity';
import { validateCustomModel } from '../schemaValidator';
import { ModelStore, writeJsonAtomic } from '../modelStore';
import { listenProxy } from '../proxy/listen';
import { CloudCodeRouting } from '../proxy/cloudCodeRouting';
import * as customRequest from '../proxy/customRequest';
import * as googlePoolFailover from '../proxy/googlePoolFailover';
import * as loopbackSecurity from '../proxy/loopbackSecurity';
import * as subagentRoutingModule from '../proxy/subagentRouting';
import * as subagentModels from '../proxy/subagentModels';
import * as nativeSubagentResponse from '../proxy/nativeSubagentResponse';
import type { ProxyStartOptions } from '../proxy';

vi.mock('electron-log', () => ({ default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }));

const compiledProxy = ts.transpileModule(fs.readFileSync(path.resolve('src/proxy.ts'), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true },
}).outputText;

const servers: http.Server[] = [];
const proxies: { stopProxy(): Promise<void> }[] = [];
const directories: string[] = [];

const codec = {
  encryptString: (value: string) => `enc:${Buffer.from(value).toString('base64')}`,
  decryptString: (value: string) =>
    value.startsWith('enc:') ? Buffer.from(value.slice(4), 'base64').toString('utf8') : value,
};

afterEach(async () => {
  for (const server of servers) server.closeAllConnections();
  for (const proxy of proxies.splice(0)) await proxy.stopProxy();
  await Promise.all(servers.splice(0).map((server) => new Promise<void>((resolve) => server.close(() => resolve()))));
  for (const directory of directories.splice(0)) {
    if (path.dirname(directory) !== path.resolve(tmpdir()) || !path.basename(directory).startsWith('agy-orch-roles-')) {
      throw new Error('Unexpected fixture cleanup path');
    }
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

function makeTempDir(): string {
  const directory = fs.mkdtempSync(path.join(tmpdir(), 'agy-orch-roles-'));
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
  models: Record<string, unknown>[],
  ideCloudCodeRouting = false,
  lookup?: ConstructorParameters<typeof CloudCodeRouting>[1],
) {
  const directory = makeTempDir();
  fs.writeFileSync(path.join(directory, 'custom_models.json'), JSON.stringify({ models }));
  const forwarded: { target: string; headers: http.OutgoingHttpHeaders }[] = [];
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
      request: (target: URL, options: http.RequestOptions, callback: (response: http.IncomingMessage) => void) => {
        forwarded.push({ target: target.href, headers: { ...options.headers } });
        return http.request(new URL(target.pathname + target.search, upstream), options, callback);
      },
    },
    fs,
    path,
    zlib,
    electron: { app: { getAppPath: () => path.resolve('scratch/orchestrator-roles-fixture') } },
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
    './proxy/cloudCodeRouting': {
      CloudCodeRouting: class extends CloudCodeRouting {
        constructor() {
          super(Date.now, lookup);
        }
      },
    },
    './proxy/customRequest': customRequest,
    './nativeModelRedirects': nativeModelRedirects,
    './modelStore': { readModelConfig: () => models, writeJsonAtomic },
    './schemaValidator': { validateCustomModel },
    './cryptoStore': {
      isEncryptionAvailable: () => false,
      encryptModels: (items: unknown) => JSON.parse(JSON.stringify(items)),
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
  };
  const module = {
    exports: {} as { startProxy(options: ProxyStartOptions): Promise<number>; stopProxy(): Promise<void> },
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
  const port = await module.exports.startProxy({ dataDirectory: directory, ideCloudCodeRouting });
  return { url: `http://127.0.0.1:${port}`, forwarded, log, directory };
}

function post(url: string, body = '{}') {
  return new Promise<{ status: number; headers: http.IncomingHttpHeaders; body: Buffer }>((resolve, reject) => {
    const request = http.request(
      url,
      {
        method: 'POST',
        headers: {
          authorization: 'Bearer orchestrator-roles-token',
          'content-type': 'application/json',
          'content-length': Buffer.byteLength(body),
          'accept-encoding': 'gzip',
        },
      },
      (response) => {
        const chunks: Buffer[] = [];
        response.on('data', (chunk: Buffer) => chunks.push(chunk));
        response.on('error', reject);
        response.on('end', () =>
          resolve({ status: response.statusCode || 0, headers: response.headers, body: Buffer.concat(chunks) }),
        );
      },
    );
    request.setTimeout(3000, () => request.destroy(new Error('Request timed out')));
    request.on('error', reject);
    request.end(body);
  });
}

describe('mergeOrchestratorModelRoles', () => {
  const sampleResponse = () => ({
    experimentIds: ['101', '202'],
    flags: [
      { name: 'use-aicode-mendel', boolValue: false },
      {
        name: 'orchestrator-model-roles',
        flagId: '42',
        stringValue: JSON.stringify({
          orchestrators: ['gemini-4-neon', 'claude-opus-5-5'],
          executors: ['gemini-4-hydrogen'],
        }),
      },
      { name: 'other-flag', intValue: '7' },
    ],
  });

  it('appends opted-in catalog IDs to requested roles only, keeping existing order and other flags intact', () => {
    const upstream = sampleResponse();
    const orchOnly = mergeOrchestratorModelRoles(upstream, {
      orchestrators: ['custom-planner'],
      executors: [],
    });
    expect(orchOnly.changed).toBe(true);
    const flags = (orchOnly.payload as { flags: Record<string, unknown>[] }).flags;
    expect(flags[0]).toEqual({ name: 'use-aicode-mendel', boolValue: false });
    expect(flags[2]).toEqual({ name: 'other-flag', intValue: '7' });
    expect(flags[1].flagId).toBe('42');
    expect(JSON.parse(flags[1].stringValue as string)).toEqual({
      orchestrators: ['gemini-4-neon', 'claude-opus-5-5', 'custom-planner'],
      executors: ['gemini-4-hydrogen'],
    });

    const execOnly = mergeOrchestratorModelRoles(upstream, {
      orchestrators: [],
      executors: ['custom-worker'],
    });
    expect(execOnly.changed).toBe(true);
    const execFlags = (execOnly.payload as { flags: Record<string, unknown>[] }).flags;
    expect(JSON.parse(execFlags[1].stringValue as string)).toEqual({
      orchestrators: ['gemini-4-neon', 'claude-opus-5-5'],
      executors: ['gemini-4-hydrogen', 'custom-worker'],
    });
  });

  it('supports snake_case string_value while preserving field name', () => {
    const upstream = {
      flags: [
        {
          name: 'orchestrator-model-roles',
          string_value: JSON.stringify({ orchestrators: ['gemini-4-neon'], executors: ['gemini-4-hydrogen'] }),
        },
      ],
    };
    const merged = mergeOrchestratorModelRoles(upstream, {
      orchestrators: ['custom-a'],
      executors: ['custom-b'],
    });
    expect(merged.changed).toBe(true);
    const flag = (merged.payload as { flags: Record<string, unknown>[] }).flags[0];
    expect(flag.stringValue).toBeUndefined();
    expect(JSON.parse(flag.string_value as string)).toEqual({
      orchestrators: ['gemini-4-neon', 'custom-a'],
      executors: ['gemini-4-hydrogen', 'custom-b'],
    });
  });

  it('adds no duplicates and never reorders or removes existing entries', () => {
    const upstream = sampleResponse();
    const alreadyPresent = mergeOrchestratorModelRoles(upstream, {
      orchestrators: ['gemini-4-neon', 'claude-opus-5-5'],
      executors: ['gemini-4-hydrogen'],
    });
    expect(alreadyPresent.changed).toBe(false);
    expect(alreadyPresent.payload).toBe(upstream);

    const mixed = mergeOrchestratorModelRoles(upstream, {
      orchestrators: ['claude-opus-5-5', 'custom-new', 'custom-new'],
      executors: ['gemini-4-hydrogen', 'custom-exec', 'custom-exec'],
    });
    expect(mixed.changed).toBe(true);
    const parsed = JSON.parse((mixed.payload as { flags: Record<string, unknown>[] }).flags[1].stringValue as string);
    expect(parsed.orchestrators).toEqual(['gemini-4-neon', 'claude-opus-5-5', 'custom-new']);
    expect(parsed.executors).toEqual(['gemini-4-hydrogen', 'custom-exec']);
  });

  it('pins Cloud Code as the Mendel source when custom roles are added on an AICode-routed account', () => {
    const upstream = {
      flags: [
        { name: 'use-aicode-mendel', boolValue: true },
        {
          name: 'orchestrator-model-roles',
          stringValue: JSON.stringify({ orchestrators: ['gemini-4-neon'], executors: ['gemini-4-hydrogen'] }),
        },
        { name: 'other-flag', intValue: '7' },
      ],
    };
    const merged = mergeOrchestratorModelRoles(upstream, {
      orchestrators: ['custom-kimi'],
      executors: ['custom-kimi'],
    });
    expect(merged.changed).toBe(true);
    expect(merged.routingPinned).toBe(true);
    const flags = (merged.payload as { flags: Record<string, unknown>[] }).flags;
    // Only the routing switch changes; every other flag keeps its value and position.
    expect(flags[0]).toEqual({ name: 'use-aicode-mendel', boolValue: false });
    expect(flags[2]).toEqual({ name: 'other-flag', intValue: '7' });
    expect(JSON.parse((flags as { stringValue?: string }[])[1].stringValue as string)).toEqual({
      orchestrators: ['gemini-4-neon', 'custom-kimi'],
      executors: ['gemini-4-hydrogen', 'custom-kimi'],
    });
    // The upstream response is treated as immutable.
    expect((upstream.flags[0] as { boolValue: boolean }).boolValue).toBe(true);
  });

  it('pins snake_case and string boolean forms of the AICode switch', () => {
    const roles = { orchestrators: ['custom-a'], executors: [] };
    const roleFlag = { name: 'orchestrator-model-roles', stringValue: JSON.stringify({ orchestrators: [], executors: [] }) };
    const snake = mergeOrchestratorModelRoles(
      { flags: [{ name: 'use-aicode-mendel', bool_value: true }, roleFlag] },
      roles,
    );
    expect(snake.routingPinned).toBe(true);
    expect((snake.payload as { flags: Record<string, unknown>[] }).flags[0]).toEqual({
      name: 'use-aicode-mendel',
      bool_value: false,
    });

    const textual = mergeOrchestratorModelRoles(
      { flags: [{ name: 'use-aicode-mendel', stringValue: 'true' }, roleFlag] },
      roles,
    );
    expect(textual.routingPinned).toBe(true);
    expect((textual.payload as { flags: Record<string, unknown>[] }).flags[0]).toEqual({
      name: 'use-aicode-mendel',
      stringValue: 'false',
    });

    const alreadyPinned = mergeOrchestratorModelRoles(
      { flags: [{ name: 'use-aicode-mendel', boolValue: false }, roleFlag] },
      roles,
    );
    expect(alreadyPinned.routingPinned).toBe(true);
    expect((alreadyPinned.payload as { flags: Record<string, unknown>[] }).flags[0]).toEqual({
      name: 'use-aicode-mendel',
      boolValue: false,
    });
  });

  it('keeps enable-orchestrator-model-selection enabled whenever Cloud Code Mendel is pinned', () => {
    const roleFlag = {
      name: 'orchestrator-model-roles',
      stringValue: JSON.stringify({ orchestrators: [], executors: [] }),
    };
    const roles = { orchestrators: ['custom-a'], executors: [] };
    const isGating = (entry: unknown) =>
      (entry as { name?: string }).name === 'enable-orchestrator-model-selection';

    for (const gate of [
      { name: 'enable-orchestrator-model-selection', boolValue: false },
      { name: 'enable-orchestrator-model-selection', bool_value: false },
      { name: 'enable-orchestrator-model-selection', stringValue: 'false' },
    ]) {
      const upstream = { flags: [{ name: 'use-aicode-mendel', boolValue: true }, roleFlag, gate] };
      const merged = mergeOrchestratorModelRoles(upstream, roles);
      const flags = (merged.payload as { flags: Record<string, unknown>[] }).flags;
      const key = Object.keys(gate)[1];
      expect(flags.find(isGating)).toEqual({ ...gate, [key]: key.startsWith('bool') ? true : 'true' });
      // The upstream response stays immutable.
      expect(upstream.flags[2]).toEqual(gate);
    }

    const absent = mergeOrchestratorModelRoles(
      { flags: [{ name: 'use-aicode-mendel', boolValue: true }, roleFlag] },
      roles,
    );
    expect((absent.payload as { flags: unknown[] }).flags).toContainEqual({
      name: 'enable-orchestrator-model-selection',
      boolValue: true,
    });

    // Without the AICode switch nothing is pinned, so no gating flag is invented.
    const unpinned = mergeOrchestratorModelRoles({ flags: [roleFlag] }, roles);
    expect((unpinned.payload as { flags: unknown[] }).flags.some(isGating)).toBe(false);
  });

  it('appends roles but reports routingPinned=false when the AICode switch is absent or unreadable', () => {
    const roles = { orchestrators: ['custom-a'], executors: [] };
    for (const routingFlag of [undefined, { name: 'use-aicode-mendel', intValue: '1' }]) {
      const upstream = {
        flags: [
          ...(routingFlag ? [routingFlag] : []),
          { name: 'orchestrator-model-roles', stringValue: JSON.stringify({ orchestrators: [], executors: [] }) },
        ],
      };
      const merged = mergeOrchestratorModelRoles(upstream, roles);
      expect(merged.changed).toBe(true);
      expect(merged.routingPinned).toBe(false);
      const flags = (merged.payload as { flags: Record<string, unknown>[] }).flags;
      const roleFlag = flags.find((entry) => (entry as { name?: string }).name === 'orchestrator-model-roles');
      expect(JSON.parse((roleFlag as { stringValue: string }).stringValue)).toEqual({
        orchestrators: ['custom-a'],
        executors: [],
      });
    }
  });

  it('does not pin routing when no custom role is actually added', () => {
    const upstream = {
      flags: [
        { name: 'use-aicode-mendel', boolValue: true },
        {
          name: 'orchestrator-model-roles',
          stringValue: JSON.stringify({ orchestrators: ['gemini-4-neon'], executors: [] }),
        },
      ],
    };
    const merged = mergeOrchestratorModelRoles(upstream, { orchestrators: ['gemini-4-neon'], executors: [] });
    expect(merged.changed).toBe(false);
    expect(merged.routingPinned).toBeUndefined();
    expect(merged.payload).toBe(upstream);
  });

  it('leaves response unchanged when flag is missing, malformed, or response has unexpected shape', () => {
    const roles = { orchestrators: ['custom-a'], executors: ['custom-b'] };
    const cases: unknown[] = [
      null,
      [],
      {},
      { flags: 'not-an-array' },
      { flags: [{ name: 'other-flag', stringValue: '{}' }] },
      { flags: [{ name: 'orchestrator-model-roles', boolValue: true }] },
      { flags: [{ name: 'orchestrator-model-roles', stringValue: '{not-valid-json' }] },
      { flags: [{ name: 'orchestrator-model-roles', stringValue: '[]' }] },
      { flags: [{ name: 'orchestrator-model-roles', stringValue: '{"orchestrators":["a"]}' }] },
      { flags: [{ name: 'orchestrator-model-roles', stringValue: '{"orchestrators":"a","executors":[]}' }] },
      { flags: [{ name: 'orchestrator-model-roles', stringValue: '{"orchestrators":["a",42],"executors":[]}' }] },
      { flags: [{ name: 'orchestrator-model-roles', stringValue: '{"orchestrators":[],"executors":[null]}' }] },
    ];
    for (const payload of cases) {
      const result = mergeOrchestratorModelRoles(payload, roles);
      expect(result.changed).toBe(false);
      expect(result.payload).toBe(payload);
    }
  });
});

describe('nativeRoles schema validation and JSON import', () => {
  const baseModel = {
    name: 'models/deepseek',
    displayName: 'DeepSeek',
    provider: 'openai',
    apiUrl: 'https://api.example.com/v1',
    apiKey: 'secret-key',
    externalModelName: 'deepseek-v4.1-flash',
  };

  it('accepts omitted, empty, single, and dual roles and rejects invalid or duplicate entries', () => {
    expect(validateCustomModel({ ...baseModel }).valid).toBe(true);
    expect(validateCustomModel({ ...baseModel, nativeRoles: [] }).valid).toBe(true);
    expect(validateCustomModel({ ...baseModel, nativeRoles: ['orchestrator'] }).valid).toBe(true);
    expect(validateCustomModel({ ...baseModel, nativeRoles: ['executor'] }).valid).toBe(true);
    expect(validateCustomModel({ ...baseModel, nativeRoles: ['orchestrator', 'executor'] }).valid).toBe(true);

    expect(validateCustomModel({ ...baseModel, nativeRoles: ['planner'] }).valid).toBe(false);
    expect(validateCustomModel({ ...baseModel, nativeRoles: ['orchestrator', 'orchestrator'] }).valid).toBe(false);
    expect(validateCustomModel({ ...baseModel, nativeRoles: 'orchestrator' }).valid).toBe(false);
  });

  it('preserves nativeRoles through JSON import and drops empty arrays on save', () => {
    const dir = makeTempDir();
    const store = new ModelStore(path.join(dir, 'custom_models.json'), codec);
    store.import(
      JSON.stringify({
        models: [
          { ...baseModel, name: 'models/orch', nativeRoles: ['orchestrator'] },
          { ...baseModel, name: 'models/both', nativeRoles: ['orchestrator', 'executor'] },
          { ...baseModel, name: 'models/none', nativeRoles: [] },
        ],
      }),
    );
    const saved = store.read();
    expect(saved.find((m) => m.name === 'models/orch')?.nativeRoles).toEqual(['orchestrator']);
    expect(saved.find((m) => m.name === 'models/both')?.nativeRoles).toEqual(['orchestrator', 'executor']);
    expect(saved.find((m) => m.name === 'models/none')).not.toHaveProperty('nativeRoles');
  });
});

describe('Cloud Code /v1internal:listExperiments proxy boundary', () => {
  const makeModel = (
    name: string,
    externalModelName: string,
    extra: Record<string, unknown> = {},
  ): Record<string, unknown> => ({
    name,
    displayName: externalModelName,
    provider: 'openai',
    apiUrl: 'https://provider.example/v1',
    apiKey: 'secret-key',
    encrypted: true,
    externalModelName,
    enabled: true,
    ...extra,
  });

  it('retries a dropped catalog connection instead of degrading to saved models only', async () => {
    let attempts = 0;
    const upstream = await serve((req, res) => {
      req.resume();
      req.on('end', () => {
        attempts += 1;
        // The first connection dies the way a startup TLS drop does; the retry must still win.
        if (attempts === 1) {
          req.socket.destroy();
          return;
        }
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ models: { 'gemini-4-neon': { displayName: 'Gemini 4 Neon' } } }));
      });
    });
    const proxy = await proxyFixture(upstream, [makeModel('models/ordinary', 'ordinary-model')]);
    const result = await post(`${proxy.url}/v1internal:fetchAvailableModels`);
    expect(result.status).toBe(200);
    const body = result.body.toString('utf8');
    expect(body).toContain('gemini-4-neon');
    expect(attempts).toBe(2);
    expect(proxy.log.warn).not.toHaveBeenCalled();
  });

  it('forwards /v1internal:listExperiments untouched when no enabled model opts in', async () => {
    const rawUpstream = JSON.stringify({
      flags: [
        {
          name: 'orchestrator-model-roles',
          stringValue: JSON.stringify({ orchestrators: ['gemini-4-neon'], executors: ['gemini-4-hydrogen'] }),
        },
        { name: 'use-aicode-mendel', boolValue: true },
      ],
    });
    const upstream = await serve((req, res) => {
      req.resume();
      req.on('end', () => {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(rawUpstream);
      });
    });
    const proxy = await proxyFixture(upstream, [
      makeModel('models/ordinary', 'ordinary-model'),
      makeModel('models/disabled-opted', 'disabled-model', {
        enabled: false,
        nativeRoles: ['orchestrator', 'executor'],
      }),
    ]);

    const result = await post(`${proxy.url}/v1internal:listExperiments`);
    expect(result.status).toBe(200);
    expect(result.body.toString('utf8')).toBe(rawUpstream);
  });

  // The language server polls listExperiments. Without an opted-in model the proxy must not
  // allocate native identities (a file lock and a write) on every poll.
  it('does not allocate model identities for listExperiments when no enabled model opts in', async () => {
    const upstream = await serve((req, res) => {
      req.resume();
      req.on('end', () => {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ flags: [] }));
      });
    });
    const proxy = await proxyFixture(upstream, [makeModel('models/ordinary', 'ordinary-model')]);
    for (let poll = 0; poll < 3; poll++) {
      expect((await post(`${proxy.url}/v1internal:listExperiments`)).status).toBe(200);
    }
    expect(fs.readdirSync(proxy.directory).filter((name) => name.startsWith('custom_model_identities'))).toEqual([]);
  });

  it('appends exact catalog IDs for opted-in roles only on the same cloudCodeRouting route', async () => {
    const upstreamExperiments = {
      experimentIds: ['9001'],
      flags: [
        { name: 'use-aicode-mendel', boolValue: false },
        {
          name: 'orchestrator-model-roles',
          stringValue: JSON.stringify({
            orchestrators: ['gemini-4-neon', 'claude-opus-5-5'],
            executors: ['gemini-4-hydrogen'],
          }),
        },
        { name: 'keep-me', stringValue: 'untouched' },
      ],
    };
    const upstream = await serve((req, res) => {
      req.resume();
      req.on('end', () => {
        res.writeHead(200, { 'content-type': 'application/json' });
        if (req.url?.includes('/v1internal:fetchAvailableModels')) {
          res.end(JSON.stringify({ models: { 'gemini-4-neon': { displayName: 'Gemini 4 Neon' } } }));
          return;
        }
        res.end(JSON.stringify(upstreamExperiments));
      });
    });
    const lookup = vi.fn().mockResolvedValue({ status: 200, body: { paidTier: { usesGcpTos: true } } });
    const proxy = await proxyFixture(
      upstream,
      [
        makeModel('models/orch-only', 'planner-alpha', { nativeRoles: ['orchestrator'] }),
        makeModel('models/exec-only', 'worker-beta', { nativeRoles: ['executor'] }),
        makeModel('models/both-roles', 'dual-gamma', { nativeRoles: ['orchestrator', 'executor'] }),
        makeModel('models/default-off', 'plain-delta'),
        makeModel('models/disabled-dual', 'disabled-eps', {
          enabled: false,
          nativeRoles: ['orchestrator', 'executor'],
        }),
      ],
      true,
      lookup,
    );

    const catalogRes = await post(`${proxy.url}/v1internal:fetchAvailableModels`);
    expect(catalogRes.status).toBe(200);
    const catalogModels = Object.keys(
      (JSON.parse(catalogRes.body.toString('utf8')) as { models: Record<string, unknown> }).models,
    );

    const expRes = await post(`${proxy.url}/v1internal:listExperiments`);
    expect(expRes.status).toBe(200);
    expect(proxy.log.error).not.toHaveBeenCalled();

    // Same cloudCodeRouting account route as fetchAvailableModels, and uncompressed request.
    expect(proxy.forwarded.map((entry) => entry.target)).toEqual([
      'https://cloudcode-pa.googleapis.com/v1internal:fetchAvailableModels',
      'https://cloudcode-pa.googleapis.com/v1internal:listExperiments',
    ]);
    expect(proxy.forwarded[1].headers['accept-encoding']).toBeUndefined();

    const parsed = JSON.parse(expRes.body.toString('utf8')) as {
      experimentIds: string[];
      flags: Record<string, unknown>[];
    };
    expect(parsed.experimentIds).toEqual(['9001']);
    expect(parsed.flags[0]).toEqual({ name: 'use-aicode-mendel', boolValue: false });
    expect(parsed.flags[2]).toEqual({ name: 'keep-me', stringValue: 'untouched' });

    const roles = JSON.parse(parsed.flags[1].stringValue as string) as {
      orchestrators: string[];
      executors: string[];
    };
    expect(roles.orchestrators).toEqual([
      'gemini-4-neon',
      'claude-opus-5-5',
      'custom-planner-alpha',
      'custom-dual-gamma',
    ]);
    expect(roles.executors).toEqual(['gemini-4-hydrogen', 'custom-worker-beta', 'custom-dual-gamma']);

    // Every appended ID matches what fetchAvailableModels advertises.
    for (const id of ['custom-planner-alpha', 'custom-worker-beta', 'custom-dual-gamma']) {
      expect(catalogModels).toContain(id);
    }
    expect(roles.orchestrators).not.toContain('custom-worker-beta');
    expect(roles.executors).not.toContain('custom-planner-alpha');
    expect(roles.orchestrators).not.toContain('custom-plain-delta');
    expect(roles.executors).not.toContain('custom-plain-delta');
    expect(roles.orchestrators).not.toContain('custom-disabled-eps');
    expect(roles.executors).not.toContain('custom-disabled-eps');
  });

  it('keeps legacy models with native effort suffixes eligible in the 2.39 role menus', async () => {
    const upstream = await serve((req, res) => {
      req.resume();
      req.on('end', () => {
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify(req.url?.includes('fetchAvailableModels') ? { models: {} } : {
          flags: [{ name: 'orchestrator-model-roles', stringValue: JSON.stringify({ orchestrators: [], executors: [] }) }],
        }));
      });
    });
    const proxy = await proxyFixture(upstream, [
      makeModel('models/planner-high', 'planner-high', { nativeRoles: ['orchestrator'] }),
      makeModel('models/worker-max', 'worker-max', { nativeRoles: ['executor'] }),
    ]);
    const catalog = JSON.parse((await post(`${proxy.url}/v1internal:fetchAvailableModels`)).body.toString()) as {
      models: Record<string, unknown>;
    };
    const experiments = JSON.parse((await post(`${proxy.url}/v1internal:listExperiments`)).body.toString());
    const roles = JSON.parse(experiments.flags[0].stringValue) as { orchestrators: string[]; executors: string[] };
    // This is the native role menu's comparison, independent of the publication helper.
    const eligible = (ids: string[]) => Object.keys(catalog.models).filter((id) =>
      ids.includes(id.replace(/-(low|medium|high|xhigh|max)$/, '')));
    expect(eligible(roles.orchestrators)).toEqual(['custom-planner-high']);
    expect(eligible(roles.executors)).toEqual(['custom-worker-max']);
  });

  it.each([false, true])('keeps legacy normalized role collisions explicit (both opted in: %s)', async (both) => {
    const upstream = await serve((req, res) => {
      req.resume();
      req.on('end', () => {
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify(req.url?.includes('fetchAvailableModels') ? { models: {} } : {
          flags: [{ name: 'orchestrator-model-roles', stringValue: JSON.stringify({ orchestrators: [], executors: [] }) }],
        }));
      });
    });
    const proxy = await proxyFixture(upstream, [
      makeModel('models/worker', 'worker', { nativeRoles: both ? ['orchestrator', 'executor'] : ['executor'] }),
      makeModel('models/worker-high', 'worker-high', { nativeRoles: ['orchestrator', 'executor'] }),
    ]);
    const catalog = JSON.parse((await post(`${proxy.url}/v1internal:fetchAvailableModels`)).body.toString());
    const experiments = JSON.parse((await post(`${proxy.url}/v1internal:listExperiments`)).body.toString());
    const roles = JSON.parse(experiments.flags[0].stringValue) as { orchestrators: string[]; executors: string[] };
    const eligible = (ids: string[]) => Object.keys(catalog.models).filter((id) =>
      ids.includes(id.replace(/-(low|medium|high|xhigh|max)$/, '')));
    expect(eligible(roles.orchestrators)).toEqual(both ? ['custom-worker', 'custom-worker-high'] : []);
    expect(eligible(roles.executors)).toEqual(['custom-worker', 'custom-worker-high']);
  });

  it('passes missing flag, malformed JSON, and non-200 responses through unchanged', async () => {
    const responses = [
      { status: 200, body: '{"flags":[{"name":"other","boolValue":true}]}' },
      { status: 200, body: '{"flags":[{"name":"orchestrator-model-roles","stringValue":"{broken"}]}' },
      { status: 403, body: '{"error":{"status":"PERMISSION_DENIED"}}' },
    ];
    let index = 0;
    const upstream = await serve((req, res) => {
      req.resume();
      req.on('end', () => {
        const next = responses[index++];
        res.writeHead(next.status, { 'content-type': 'application/json' });
        res.end(next.body);
      });
    });
    const proxy = await proxyFixture(upstream, [
      makeModel('models/orch', 'planner-alpha', { nativeRoles: ['orchestrator'] }),
    ]);

    for (const expected of responses) {
      const result = await post(`${proxy.url}/v1internal:listExperiments`);
      expect(result.status).toBe(expected.status);
      expect(result.body.toString('utf8')).toBe(expected.body);
    }
  });
});
