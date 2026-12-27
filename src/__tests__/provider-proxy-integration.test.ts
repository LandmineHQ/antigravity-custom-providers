import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as https from 'node:https';
import * as os from 'node:os';
import * as path from 'node:path';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import { serializeProviderConfig, type ModelTarget, type ProviderConfig } from '../providerConfig';
import { ProviderRuntime, ProviderRoutingError } from '../providerRuntime';
import * as providerRuntimeModule from '../providerRuntime';
import { closeProviderRuntimes } from '../providerRuntime';
import { ProviderNativeSelectionHost } from '../providerNativeSelection';
import * as providerNativeSelectionModule from '../providerNativeSelection';
import * as cryptoStore from '../cryptoStore';
import * as shared from '../proxy/shared';
import * as modelUtils from '../proxy/modelUtils';
import * as modelCatalog from '../proxy/modelCatalog';
import * as thoughtSignatures from '../proxy/thoughtSignatures';
import * as modelIdentity from '../modelIdentity';
import * as modelStore from '../modelStore';
import * as schemaValidator from '../schemaValidator';
import * as nativeModelRedirects from '../nativeModelRedirects';
import * as loopbackSecurity from '../proxy/loopbackSecurity';
import * as subagentRoutingModule from '../proxy/subagentRouting';
import * as subagentModels from '../proxy/subagentModels';
import * as googlePoolFailover from '../proxy/googlePoolFailover';
import * as nativeSubagentResponse from '../proxy/nativeSubagentResponse';
import * as customRequest from '../proxy/customRequest';

vi.mock('electron', () => ({ app: { getPath: () => os.tmpdir(), getAppPath: () => process.cwd() } }));
vi.mock('electron-log', () => ({ default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }));
const proxyCompiled = ts.transpileModule(fs.readFileSync(path.resolve('src/proxy.ts'), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true },
}).outputText;
const proxyDependencies: Record<string, unknown> = {
  http, https, fs, path, electron: { app: { getPath: () => os.tmpdir(), getAppPath: () => process.cwd() } },
  'electron-log': { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
  './proxy/shared': shared, './proxy/modelUtils': modelUtils, './proxy/modelCatalog': modelCatalog,
  './proxy/thoughtSignatures': thoughtSignatures,
  './proxy/subagentRouting': subagentRoutingModule, './proxy/subagentModels': subagentModels,
  './proxy/googlePoolFailover': googlePoolFailover, './proxy/nativeSubagentResponse': nativeSubagentResponse,
  './proxy/cloudCodeRouting': {}, './proxy/customRequest': customRequest, './nativeModelRedirects': nativeModelRedirects,
  './modelStore': modelStore, './modelIdentity': modelIdentity, './schemaValidator': schemaValidator,
  './cryptoStore': cryptoStore, './proxy/loopbackSecurity': loopbackSecurity,
  './proxy/listen': { getRequiredProxyPort: () => undefined, listenProxy: (server: http.Server) => new Promise<number>((resolve) => server.listen(0, '127.0.0.1', () => resolve((server.address() as { port: number }).port))) },
  './providerRuntime': providerRuntimeModule, './providerNativeSelection': providerNativeSelectionModule,
};
function loadProductionProxy(): typeof import('../proxy') {
  const module = { exports: {} as Record<string, unknown> };
  runInNewContext(proxyCompiled, { module, exports: module.exports, require: (id: string) => {
    if (!(id in proxyDependencies)) throw new Error(`Unexpected proxy dependency ${id}`);
    return proxyDependencies[id];
  }, process, console, URL, Buffer, setTimeout, clearTimeout });
  return module.exports as typeof import('../proxy');
}

const PROVIDER = '10000000-0000-4000-8000-000000000001';
const MODEL = '20000000-0000-4000-8000-000000000001';
const SECOND = '20000000-0000-4000-8000-000000000002';
const codec = { encryptString: (value: string) => `test:${Buffer.from(value).toString('base64')}`, decryptString: (value: string) => Buffer.from(value.slice(5), 'base64').toString() };
const target = (modelRecordId = MODEL, effort: ModelTarget['effort'] = 'high'): ModelTarget => ({ kind: 'model', providerRecordId: PROVIDER, modelRecordId, ...(effort === undefined ? {} : { effort }) });
function config(baseURL: string, api: ProviderConfig['providers']['p']['api'] = 'openai-completions'): ProviderConfig {
  return { schemaVersion: 1, providers: { p: { recordId: PROVIDER, displayName: 'Fixture Provider', baseURL, api, apiKeyEnv: 'AGY_FIXTURE_KEY', models: [
    { recordId: MODEL, id: 'fixture-model', name: 'Fixture Model', maxTokens: 128, reasoningEfforts: { high: 'wire-high', max: 'wire-max' }, defaultReasoningEffort: 'high' },
    { recordId: SECOND, id: 'fixture-second', name: 'Second Model', reasoningEfforts: false },
  ] } }, routing: { defaultTarget: 'origin', rules: [] } };
}
function writeConfig(directory: string, value: ProviderConfig): void { fs.writeFileSync(path.join(directory, 'providers.yaml'), serializeProviderConfig(value), 'utf8'); }
function requestText(url: string, body: unknown): Promise<{ status: number; text: string }> {
  return new Promise((resolve, reject) => {
    const request = http.request(url, { method: 'POST', headers: { 'Content-Type': 'application/json' } }, (response) => {
      const chunks: Buffer[] = []; response.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
      response.on('end', () => resolve({ status: response.statusCode || 0, text: Buffer.concat(chunks).toString() }));
    }); request.on('error', reject); request.end(JSON.stringify(body));
  });
}
async function requestJson(url: string, body: unknown): Promise<{ status: number; json: any }> {
  const response = await requestText(url, body);
  return { status: response.status, json: JSON.parse(response.text) };
}
async function listen(handler: http.RequestListener) {
  const requests: any[] = [];
  const server = http.createServer((req, res) => { const chunks: Buffer[] = []; req.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
    req.on('end', () => { const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : undefined; requests.push({ req, body }); handler(req, res); }); });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve)); const port = (server.address() as { port: number }).port;
  return { url: `http://127.0.0.1:${port}`, requests, close: () => new Promise<void>((resolve) => server.close(() => resolve())) };
}
let directory = '';
let runtime: ProviderRuntime | undefined;
let proxy: ReturnType<typeof loadProductionProxy> | undefined;
const upstreams: Array<{ close: () => Promise<void> }> = [];
beforeEach(() => { directory = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-provider-proxy-')); process.env.AGY_FIXTURE_KEY = 'fixture-key'; });
afterEach(async () => {
  if (proxy) { await proxy.stopProxy(); proxy = undefined; }
  runtime?.close(); runtime = undefined; closeProviderRuntimes(); await Promise.all(upstreams.splice(0).map((server) => server.close()));
  shared.stopCleanupInterval(); delete process.env.AGY_FIXTURE_KEY; fs.rmSync(directory, { recursive: true, force: true });
});
describe('provider runtime/native selection integration', () => {
  it('resolves session executions from the latest endpoint and model with current credentials, and switches effort on demand', () => {
    writeConfig(directory, config('http://127.0.0.1:1/v1')); runtime = new ProviderRuntime(directory, codec);
    const host = new ProviderNativeSelectionHost(runtime);
    const picked = runtime.nativeCatalog().variants.find((item) => item.modelRecordId === MODEL && item.effort === 'high')!;
    host.record({ kind: 'generation-prepared', cascadeId: 's', mode: 'chat', selections: { chat: { value: picked.catalogId } }, configuredModels: {} }, 'window');
    runtime.credentials.update(PROVIDER, { apiKey: 'old-secret' });
    const latest = config('http://127.0.0.1:2/v2'); latest.providers.p.models[0].id = 'latest-model'; latest.providers.p.timeout = 9000; writeConfig(directory, latest);
    runtime.credentials.update(PROVIDER, { apiKey: 'new-secret' });
    const first = runtime.resolve([picked.catalogId], { ...host.provenance({ cascade_id: 's' }, [picked.catalogId]) });
    const second = runtime.resolve([picked.catalogId], { ...host.provenance({ cascade_id: 's' }, [picked.catalogId]) });
    expect(first.kind).toBe('custom'); expect(second.kind).toBe('custom');
    if (first.kind === 'custom' && second.kind === 'custom') {
      expect(first.source).toBe('session'); expect(second.source).toBe('session');
      for (const execution of [first, second]) expect(execution.model).toMatchObject({ apiUrl: 'http://127.0.0.1:2/v2', externalModelName: 'latest-model', timeout: 9000, apiKey: 'new-secret' });
    }
    runtime.sessions.changeEffort('s', 'chat', 'max', latest, runtime.sessions.load('s')!.revision);
    const refreshed = runtime.resolve([`custom-${MODEL}-max`], { sessionId: 's', role: 'chat' }); expect(refreshed.kind).toBe('custom');
    if (refreshed.kind === 'custom') expect(refreshed.model).toMatchObject({ apiUrl: 'http://127.0.0.1:2/v2', externalModelName: 'latest-model', timeout: 9000, reasoningEffortWire: 'wire-max', apiKey: 'new-secret' });
  });
  it('binds a witnessed cascade and keeps auxiliary routing on its current default, not its direct/session mirror', () => {
    const value = config('http://127.0.0.1:1/v1'); value.routing.defaultTarget = { kind: 'model', providerRecordId: PROVIDER, modelRecordId: SECOND }; writeConfig(directory, value);
    runtime = new ProviderRuntime(directory, codec); const host = new ProviderNativeSelectionHost(runtime);
    const variant = runtime.nativeCatalog().variants.find((item) => item.modelRecordId === MODEL && item.effort === 'high')!;
    expect(host.record({ kind: 'generation-prepared', cascadeId: 'cascade-1', mode: 'chat', selections: { chat: { value: variant.catalogId } }, configuredModels: {} }, 'window')).toMatchObject({ kind: 'prepared' });
    const provenance = host.provenance({ cascade_id: 'cascade-1' }, [variant.catalogId]);
    expect(provenance).toMatchObject({ sessionId: 'cascade-1', role: 'chat' });
    const selected = runtime.resolve([variant.catalogId], provenance);
    expect(selected.kind).toBe('custom'); if (selected.kind === 'custom') expect(selected.source).toBe('session');
    expect(runtime.resolve(['official-native'], { explicitlySelectedNative: true })).toEqual({ kind: 'origin', source: 'explicit-native' });
    const internal = runtime.resolve([variant.catalogId], { ...provenance, requestType: 'context_check', isInternal: true }); expect(internal.kind).toBe('custom');
    if (internal.kind === 'custom') { expect(internal.source).toBe('internal-rule'); expect(internal.model.modelRecordId).toBe(SECOND); }
  });
  it('does not resurrect old JSON models after YAML provider mode has been activated', () => {
    const legacy = { models: [{ name: 'models/legacy-only', provider: 'openai', apiUrl: 'http://127.0.0.1:1/v1', externalModelName: 'legacy-model', apiKey: 'legacy-key' }] };
    fs.writeFileSync(path.join(directory, 'custom_models.json'), JSON.stringify(legacy), 'utf8');
    writeConfig(directory, config('http://127.0.0.1:2/v2'));
    runtime = new ProviderRuntime(directory, codec);
    const selected = runtime.nativeCatalog().variants.find((item) => item.modelRecordId === MODEL && item.effort === 'high')!;
    fs.unlinkSync(path.join(directory, 'providers.yaml'));
    const result = runtime.resolve([selected.catalogId]);
    expect(result.kind).toBe('custom');
    if (result.kind === 'custom') expect(result.model.externalModelName).toBe('fixture-model');
    expect(runtime.enabled()).toBe(true);
  });

  it('hands the transport credentialed models for a routed subagent request', async () => {
    writeConfig(directory, config('http://127.0.0.1:1/v1'));
    runtime = providerRuntimeModule.getProviderRuntime(directory, codec);
    runtime.credentials.update(PROVIDER, { apiKey: 'dispatch-key' });
    proxy = loadProductionProxy();
    await proxy.startProxy({ dataDirectory: directory, port: 50997, allowLanguageServerRouting: false });
    // A subagent route makes the transport swap in one of these, so they must carry the key.
    const catalog = proxy.loadCustomModels();
    expect(catalog.length).toBeGreaterThan(0);
    expect(catalog.every((model) => !model.apiKey)).toBe(true);
    const dispatch = proxy.loadDispatchModels();
    expect(dispatch.length).toBe(catalog.length);
    expect(dispatch.every((model) => model.apiKey === 'dispatch-key')).toBe(true);
  });

  it('returns 503-class routing errors for disabled or stale-effort selections without a different-model fallback', () => {
    writeConfig(directory, config('http://127.0.0.1:1/v1')); runtime = new ProviderRuntime(directory, codec);
    const selected = runtime.nativeCatalog().variants.find((item) => item.modelRecordId === MODEL && item.effort === 'high')!;
    const disabled = config('http://127.0.0.1:1/v1'); disabled.providers.p.models[0].enabled = false; writeConfig(directory, disabled);
    expect(() => runtime.resolve([selected.catalogId])).toThrow(ProviderRoutingError);
    writeConfig(directory, config('http://127.0.0.1:1/v1'));
    expect(() => runtime.resolve([`custom-${MODEL}-missing`])).toThrow(ProviderRoutingError);
  });
  it('preserves all four explicit protocol choices through the host runtime', () => {
    writeConfig(directory, config('http://127.0.0.1:1/v1')); runtime = new ProviderRuntime(directory, codec);
    const cases = [
      ['openai-completions', 'openai'], ['openai-responses', 'openai-responses'],
      ['anthropic-messages', 'anthropic'], ['google-generative-ai', 'google'],
    ] as const;
    for (const [api, expected] of cases) {
      const value = config('http://127.0.0.1:1/v1', api); writeConfig(directory, value);
      const resolved = runtime.resolve([`custom-${MODEL}-high`]);
      expect(resolved.kind).toBe('custom'); if (resolved.kind === 'custom') expect(resolved.model.apiFormat).toBe(expected);
    }
  });

  it('returns a 503 for a disabled selection through the production proxy without contacting any upstream', async () => {
    const upstream = await listen((_req, res) => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ choices: [{ message: { content: 'must-not-run' } }] })); }); upstreams.push(upstream);
    const value = config(`${upstream.url}/v1`); writeConfig(directory, value);
    proxy = loadProductionProxy(); const port = await proxy.startProxy({ dataDirectory: directory, port: 50996, allowLanguageServerRouting: false });
    const selected = new ProviderRuntime(directory, codec).nativeCatalog().variants.find((item) => item.modelRecordId === MODEL && item.effort === 'high')!;
    value.providers.p.models[0].enabled = false; writeConfig(directory, value);
    const result = await requestJson(`http://127.0.0.1:${port}/v1beta/models/${selected.catalogId}:generateContent`, { contents: [{ role: 'user', parts: [{ text: 'hello' }] }] });
    expect(result.status).toBe(503); expect(upstream.requests).toHaveLength(0);
  });
});
describe('production proxy to local API mocks', () => {
  it('executes a persisted session selection over HTTP from the current configuration across edits and host recovery, and switches effort on demand', async () => {
    const answer = (text: string): http.RequestListener => (_req, res) => {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ choices: [{ message: { content: text }, finish_reason: 'stop' }] }));
    };
    const original = await listen(answer('original-endpoint'));
    const latest = await listen(answer('latest-endpoint'));
    upstreams.push(original, latest);
    const initial = config(`${original.url}/v1`);
    initial.providers.p.models[0].extraBody = { temperature: 0.2 };
    writeConfig(directory, initial);
    runtime = providerRuntimeModule.getProviderRuntime(directory, codec);
    const host = providerNativeSelectionModule.getProviderNativeSelectionHost(runtime);
    const high = runtime.nativeCatalog().variants.find((item) => item.modelRecordId === MODEL && item.effort === 'high')!;
    const prepared = (selector: string) => ({ kind: 'generation-prepared', cascadeId: 'http-mirrored-session', mode: 'chat',
      selections: { chat: { value: selector } }, configuredModels: {} });
    host.record(prepared(high.catalogId), 'http-window');
    runtime.credentials.update(PROVIDER, { apiKey: 'original-http-key' });
    proxy = loadProductionProxy();
    const port = await proxy.startProxy({ dataDirectory: directory, port: 50995, allowLanguageServerRouting: false });
    const generate = (selector: string, cascadeId = 'http-mirrored-session', rootCascadeId?: string) =>
      requestJson(`http://127.0.0.1:${port}/v1internal:generateContent`, { model: selector, requestType: 'agent', request: {
        labels: { cascade_id: cascadeId, ...(rootCascadeId ? { root_cascade_id: rootCascadeId } : {}) },
        contents: [{ role: 'user', parts: [{ text: 'local fixture' }] }],
      } });
    expect((await generate(high.catalogId)).status).toBe(200);
    const edited = config(`${latest.url}/v1`);
    edited.providers.p.models[0].id = 'edited-upstream-model';
    edited.providers.p.models[0].extraBody = { temperature: 0.8 };
    writeConfig(directory, edited);
    runtime.credentials.update(PROVIDER, { apiKey: 'latest-http-key' });
    const repeated = await generate(high.catalogId);
    expect(repeated.status).toBe(200); expect(JSON.stringify(repeated.json)).toContain('latest-endpoint');
    expect(latest.requests[0].body).toMatchObject({ model: 'edited-upstream-model', temperature: 0.8, reasoning_effort: 'wire-high' });
    expect(latest.requests[0].req.headers.authorization).toBe('Bearer latest-http-key');
    expect(original.requests).toHaveLength(1);

    closeProviderRuntimes();
    runtime = providerRuntimeModule.getProviderRuntime(directory, codec);
    const recovered = await generate(high.catalogId);
    expect(recovered.status).toBe(200); expect(JSON.stringify(recovered.json)).toContain('latest-endpoint');
    expect(latest.requests[1].req.headers.authorization).toBe('Bearer latest-http-key');
    expect(latest.requests).toHaveLength(2); expect(original.requests).toHaveLength(1);

    const max = runtime.nativeCatalog().variants.find((item) => item.modelRecordId === MODEL && item.effort === 'max')!;
    providerNativeSelectionModule.getProviderNativeSelectionHost(runtime).record(prepared(max.catalogId), 'recovered-http-window');
    const changed = await generate(max.catalogId);
    expect(changed.status).toBe(200); expect(JSON.stringify(changed.json)).toContain('latest-endpoint');
    expect(latest.requests).toHaveLength(3);
    expect(latest.requests[2].body).toMatchObject({ model: 'edited-upstream-model', temperature: 0.8, reasoning_effort: 'wire-max' });
    expect(latest.requests[2].req.headers.authorization).toBe('Bearer latest-http-key');

    // A descendant of the tracked session adopts its own selector from the current config
    // instead of borrowing the ancestor's selection.
    const adoptedChild = await generate(high.catalogId, 'adopted-child', 'http-mirrored-session');
    expect(adoptedChild.status).toBe(200);
    expect(JSON.stringify(adoptedChild.json)).toContain('latest-endpoint');
    expect(runtime.sessions.load('adopted-child')?.selections.chat?.modelRecordId?.toLowerCase())
      .toBe(MODEL.toLowerCase());
    expect(latest.requests).toHaveLength(4);
    // Without the optional native selection bridge, a descendant with an unrelated ancestor
    // resolves by its own published selector, exactly like a direct API call.
    const stranger = await generate(high.catalogId, 'stranger-child', 'untracked-parent');
    expect(stranger.status).toBe(200);
    expect(original.requests).toHaveLength(1); expect(latest.requests).toHaveLength(5);
  });

  it('routes an acknowledged side question without changing the parent selection, executing both against the current endpoint', async () => {
    const answer = (text: string): http.RequestListener => (_req, res) => {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ choices: [{ message: { content: text }, finish_reason: 'stop' }] }));
    };
    const parentUpstream = await listen(answer('parent-answer')), sideUpstream = await listen(answer('side-answer'));
    upstreams.push(parentUpstream, sideUpstream);
    writeConfig(directory, config(`${parentUpstream.url}/v1`));
    runtime = providerRuntimeModule.getProviderRuntime(directory, codec);
    const host = providerNativeSelectionModule.getProviderNativeSelectionHost(runtime);
    const choice = runtime.nativeCatalog().variants.find((item) => item.modelRecordId === MODEL && item.effort === 'high')!;
    host.record({ kind: 'generation-prepared', cascadeId: 'parent-session', mode: 'chat',
      selections: { chat: { value: choice.placeholderValue } }, configuredModels: {} });
    const parent = runtime.sessions.load('parent-session');
    const edited = config(`${sideUpstream.url}/v1`); edited.providers.p.models[0].id = 'side-specific-upstream'; writeConfig(directory, edited);
    host.record({ kind: 'side-question-prepared', cascadeId: 'actual-side-session', inherited: false,
      selection: { value: choice.placeholderValue }, configuredModel: choice.placeholderValue });
    expect(runtime.sessions.load('parent-session')).toEqual(parent);
    proxy = loadProductionProxy();
    const port = await proxy.startProxy({ dataDirectory: directory, port: 50995, allowLanguageServerRouting: false });
    const generate = (cascadeId: string) => requestJson(`http://127.0.0.1:${port}/v1internal:generateContent`, {
      model: choice.catalogId, requestType: 'agent', request: { labels: { cascade_id: cascadeId, root_cascade_id: 'parent-session' },
        contents: [{ role: 'user', parts: [{ text: 'local side fixture' }] }] },
    });
    const side = await generate('actual-side-session');
    expect(side.status).toBe(200); expect(JSON.stringify(side.json)).toContain('side-answer');
    expect(sideUpstream.requests[0].body.model).toBe('side-specific-upstream');
    const parentResult = await generate('parent-session');
    expect(parentResult.status).toBe(200); expect(JSON.stringify(parentResult.json)).toContain('side-answer');
    expect(sideUpstream.requests[1].body.model).toBe('side-specific-upstream');
    expect(parentUpstream.requests).toHaveLength(0);
    // An inherited side question of a tracked session binds its own entry instead of staying unresolved.
    host.record({ kind: 'side-question-prepared', cascadeId: 'unresolved-side-session', inherited: true });
    const inheritedSide = await generate('unresolved-side-session');
    expect(inheritedSide.status).toBe(200);
    expect(JSON.stringify(inheritedSide.json)).toContain('side-answer');
    expect(runtime.sessions.load('unresolved-side-session')?.selections.chat?.modelRecordId?.toLowerCase())
      .toBe(MODEL.toLowerCase());
    expect(parentUpstream.requests).toHaveLength(0); expect(sideUpstream.requests).toHaveLength(3);
    expect(runtime.sessions.load('parent-session')).toEqual(parent);
  });

  it('adopts an unwitnessed remote selector, including the orchestrator executor child', async () => {
    const upstream = await listen((_req, res) => {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ choices: [{ message: { content: 'remote-root-ok' }, finish_reason: 'stop' }] }));
    });
    upstreams.push(upstream);
    writeConfig(directory, config(`${upstream.url}/v1`));
    runtime = providerRuntimeModule.getProviderRuntime(directory, codec);
    const high = runtime.nativeCatalog().variants.find((item) => item.modelRecordId === MODEL && item.effort === 'high')!;
    proxy = loadProductionProxy();
    const port = await proxy.startProxy({ dataDirectory: directory, port: 50995, allowLanguageServerRouting: false });
    const generate = (cascadeId: string, rootCascadeId?: string) =>
      requestJson(`http://127.0.0.1:${port}/v1internal:generateContent`, { model: high.catalogId, requestType: 'agent',
        request: { labels: { cascade_id: cascadeId, ...(rootCascadeId ? { root_cascade_id: rootCascadeId } : {}) },
          contents: [{ role: 'user', parts: [{ text: 'remote fixture' }] }] } });

    // Remote Control never runs the local preload relay, so a root turn adopts its own selector.
    const root = await generate('remote-root-session');
    expect(root.status).toBe(200);
    expect(JSON.stringify(root.json)).toContain('remote-root-ok');
    expect(upstream.requests[0].body).toMatchObject({ model: 'fixture-model', reasoning_effort: 'wire-high' });
    expect(runtime.sessions.load('remote-root-session')?.selections.chat?.modelRecordId?.toLowerCase())
      .toBe(MODEL.toLowerCase());

    // The orchestrator's executor phase runs in a descendant of the tracked session: it binds
    // its own selector instead of borrowing the ancestor's, then runs on the same provider.
    const child = await generate('remote-child-session', 'remote-root-session');
    expect(child.status).toBe(200);
    expect(runtime.sessions.load('remote-child-session')?.selections.chat?.modelRecordId?.toLowerCase())
      .toBe(MODEL.toLowerCase());
    expect(runtime.sessions.load('remote-root-session')?.selections.chat?.modelRecordId?.toLowerCase())
      .toBe(MODEL.toLowerCase());

    // A descendant with an unrelated ancestor resolves by its own published selector.
    const stranger = await generate('stranger-child', 'unrelated-parent');
    expect(stranger.status).toBe(200);
    expect(upstream.requests).toHaveLength(3);
  });

  it.each([
    ['nested', false], ['outer', false], ['nested', true], ['outer', true],
  ] as const)('routes the 2.39 planner and executor by their own selectors (%s labels, stream=%s)', async (location, stream) => {
    const provider = async (answer: string) => {
      const upstream = await listen((_req, res) => {
        if (upstream.requests.at(-1).body.stream) {
          res.setHeader('content-type', 'text/event-stream');
          res.end(`data: ${JSON.stringify({ choices: [{ delta: { content: answer }, finish_reason: null }] })}\n\n` +
            `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`);
        } else {
          res.setHeader('content-type', 'application/json');
          res.end(JSON.stringify({ choices: [{ message: { content: answer }, finish_reason: 'stop' }] }));
        }
      });
      upstreams.push(upstream);
      return upstream;
    };
    const plannerUpstream = await provider('planner-answer');
    const executorUpstream = await provider('executor-answer');
    const value = config(`${plannerUpstream.url}/v1`);
    const [plannerModel, executorModel] = value.providers.p.models;
    plannerModel.nativeRoles = ['orchestrator'];
    executorModel.nativeRoles = ['executor'];
    value.providers.p.models = [plannerModel,
      { recordId: '20000000-0000-4000-8000-000000000003', id: 'dual', nativeRoles: ['orchestrator', 'executor'],
        reasoningEfforts: { 'budget-high': 'literal-budget', deep_scan2: null }, defaultReasoningEffort: 'deep_scan2' },
      { recordId: '20000000-0000-4000-8000-000000000004', id: 'unmarked', reasoningEfforts: false },
      { recordId: '20000000-0000-4000-8000-000000000005', id: 'disabled', enabled: false,
        nativeRoles: ['orchestrator', 'executor'], reasoningEfforts: false },
    ];
    value.providers.executor = { recordId: '10000000-0000-4000-8000-000000000002',
      baseURL: `${executorUpstream.url}/v1`, api: 'openai-completions', apiKeyEnv: 'AGY_FIXTURE_KEY', models: [executorModel] };
    writeConfig(directory, value);
    runtime = providerRuntimeModule.getProviderRuntime(directory, codec);
    const catalog = runtime.nativeCatalog();
    const planner = catalog.variants.find((item) => item.modelRecordId === MODEL && item.effort === 'high')!;
    const executor = catalog.variants.find((item) => item.modelRecordId === SECOND)!;
    const upstreamFlag = { name: 'orchestrator-model-roles', stringValue: JSON.stringify({
      orchestrators: ['official-planner'], executors: ['official-executor'],
    }) };
    const experiments = modelCatalog.mergeOrchestratorModelRoles({ flags: [upstreamFlag] }, catalog.roles);
    const roles = JSON.parse((experiments.payload as { flags: { stringValue: string }[] }).flags[0].stringValue);
    const eligible = (ids: string[]) => catalog.variants.filter((variant) =>
      ids.includes(variant.catalogId.replace(/-(none|low|medium|high|xhigh|max)(?:-effort)?$/, '')));
    expect(new Set(eligible(roles.orchestrators).map((item) => item.model.id))).toEqual(new Set(['fixture-model', 'dual']));
    expect(new Set(eligible(roles.executors).map((item) => item.model.id))).toEqual(new Set(['fixture-second', 'dual']));
    expect(roles.orchestrators[0]).toBe('official-planner');
    expect(roles.executors[0]).toBe('official-executor');
    for (const [key, group] of Object.entries(catalog.catalog.groupedModels as Record<string, {
      defaultThinkingSuffix: string; supportedThinkingLevels: { thinkingSuffix: string }[];
    }>)) {
      const members = group.supportedThinkingLevels.map((level) => `${key}-${level.thinkingSuffix}`);
      expect(members).toContain(`${key}-${group.defaultThinkingSuffix}`);
      for (const id of members) expect(catalog.variants.some((item) => item.catalogId === id)).toBe(true);
    }
    proxy = loadProductionProxy();
    const port = await proxy.startProxy({ dataDirectory: directory, port: 50995, allowLanguageServerRouting: false });
    const envelope = (selector: string | number, modelId: string, cascadeId: string, parent?: string) => {
      const labels = { cascade_id: cascadeId, ...(parent ? { root_cascade_id: parent, parent_cascade_id: parent } : {}) };
      return { model: selector, model_id: modelId, request_type: 'agent',
        ...(location === 'outer' ? { labels } : { labels: { cascade_id: 'outer-must-not-bind' } }),
        request: { ...(location === 'nested' ? { labels } : {}),
          contents: [{ role: 'user', parts: [{ text: 'synthetic orchestrator turn' }] }] } };
    };
    // Production preload installs no generation-prepared witness; each request owns its choice.
    const root = await requestJson(`http://127.0.0.1:${port}/v1internal:generateContent`,
      envelope(planner.placeholderId, planner.catalogId, 'native-planner-root'));
    expect(root.status).toBe(200);
    expect(JSON.stringify(root.json)).toContain('planner-answer');
    const parent = runtime.sessions.load('native-planner-root');
    expect(parent?.selections.chat?.modelRecordId).toBe(MODEL);
    const childBody = envelope(executor.placeholderValue, executor.catalogId, 'native-executor-child', 'native-planner-root');
    const endpoint = `http://127.0.0.1:${port}/v1internal:${stream ? 'streamGenerateContent?alt=sse' : 'generateContent'}`;
    const child = await requestText(endpoint, childBody);
    expect(child.status).toBe(200);
    expect(child.text).toContain('executor-answer');
    if (stream) expect(child.text).toContain('data:');
    expect(plannerUpstream.requests).toHaveLength(1);
    expect(executorUpstream.requests).toHaveLength(1);
    expect(plannerUpstream.requests[0].body).toMatchObject({ model: 'fixture-model', reasoning_effort: 'wire-high' });
    expect(executorUpstream.requests[0].body.model).toBe('fixture-second');
    expect(executorUpstream.requests[0].body).not.toHaveProperty('reasoning_effort');
    expect(runtime.sessions.load('native-executor-child')?.selections.chat?.modelRecordId).toBe(SECOND);
    expect(runtime.sessions.load('native-planner-root')).toEqual(parent);
    expect(runtime.sessions.load('outer-must-not-bind')).toBeNull();
    value.providers.executor.models[0].enabled = false;
    writeConfig(directory, value);
    const unavailable = await requestText(endpoint, childBody);
    expect(unavailable.status).toBe(503);
    expect(plannerUpstream.requests).toHaveLength(1);
    expect(executorUpstream.requests).toHaveLength(1);
  });

  it('applies the descendant native policy to a child cascade instead of forwarding it to Google', async () => {
    const upstream = await listen((_req, res) => {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ choices: [{ message: { content: 'descendant-ok' }, finish_reason: 'stop' }] }));
    });
    upstreams.push(upstream);
    const value = config(`${upstream.url}/v1`);
    value.routing.descendantNativeTarget = { kind: 'model', providerRecordId: PROVIDER, modelRecordId: SECOND };
    writeConfig(directory, value);
    runtime = providerRuntimeModule.getProviderRuntime(directory, codec);
    runtime.credentials.update(PROVIDER, { apiKey: 'descendant-key' });
    proxy = loadProductionProxy();
    const port = await proxy.startProxy({ dataDirectory: directory, port: 50994, allowLanguageServerRouting: false });
    const child = await requestJson(`http://127.0.0.1:${port}/v1internal:generateContent`, {
      model: 'gemini-4-hydrogen-xhigh', requestType: 'agent',
      request: { labels: { cascade_id: 'worker-child', root_cascade_id: 'orchestrator-root' },
        contents: [{ role: 'user', parts: [{ text: 'swarm worker' }] }] },
    });
    expect(child.status).toBe(200);
    expect(JSON.stringify(child.json)).toContain('descendant-ok');
    expect(upstream.requests).toHaveLength(1);
    expect(upstream.requests[0].body.model).toBe('fixture-second');
    expect(upstream.requests[0].req.headers.authorization).toBe('Bearer descendant-key');
  });

  it('dispatches the YAML-selected OpenAI Chat model over the real proxy transport', async () => {
    const upstream = await listen((_req, res) => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ choices: [{ message: { content: 'chat-ok' }, finish_reason: 'stop' }] })); }); upstreams.push(upstream);
    writeConfig(directory, config(`${upstream.url}/v1`)); proxy = loadProductionProxy(); const port = await proxy.startProxy({ dataDirectory: directory, port: 50997, allowLanguageServerRouting: false });
    const selected = new ProviderRuntime(directory, codec).nativeCatalog().variants.find((item) => item.modelRecordId === MODEL && item.effort === 'high')!;
    const result = await requestJson(`http://127.0.0.1:${port}/v1beta/models/${selected.catalogId}:generateContent`, { contents: [{ role: 'user', parts: [{ text: 'hello' }] }] });
    expect(result.status).toBe(200); expect(JSON.stringify(result.json)).toContain('chat-ok'); expect(upstream.requests[0].body.model).toBe('fixture-model');
  });
  it('dispatches OpenAI Responses through the real proxy registry and normalizes its result', async () => {
    const upstream = await listen((_req, res) => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ id: 'resp_1', model: 'fixture-model', output: [{ type: 'message', content: [{ type: 'output_text', text: 'responses-ok' }] }], status: 'completed', usage: { input_tokens: 2, output_tokens: 3 } })); }); upstreams.push(upstream);
    writeConfig(directory, config(`${upstream.url}/v1`, 'openai-responses')); proxy = loadProductionProxy(); const port = await proxy.startProxy({ dataDirectory: directory, port: 50998, allowLanguageServerRouting: false });
    const selected = new ProviderRuntime(directory, codec).nativeCatalog().variants.find((item) => item.modelRecordId === MODEL && item.effort === 'high')!;
    const result = await requestJson(`http://127.0.0.1:${port}/v1beta/models/${selected.catalogId}:generateContent`, { contents: [{ role: 'user', parts: [{ text: 'hello' }] }] });
    expect(result.status).toBe(200); expect(JSON.stringify(result.json)).toContain('responses-ok'); expect(upstream.requests[0].req.url).toBe('/v1/responses');
  });
});
