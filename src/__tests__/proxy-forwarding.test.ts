import * as nativeModelRedirects from '../nativeModelRedirects';
import * as googlePoolFailover from '../proxy/googlePoolFailover';
import * as loopbackSecurity from '../proxy/loopbackSecurity';
import * as subagentRoutingModule from '../proxy/subagentRouting';
import * as subagentModels from '../proxy/subagentModels';
import * as nativeSubagentResponse from '../proxy/nativeSubagentResponse';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as http from 'node:http';
import * as zlib from 'node:zlib';
import { tmpdir } from 'node:os';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import { listenProxy } from '../proxy/listen';
import { CloudCodeRouting } from '../proxy/cloudCodeRouting';
import * as modelCatalog from '../proxy/modelCatalog';
import * as thoughtSignatures from '../proxy/thoughtSignatures';
import * as modelIdentity from '../modelIdentity';
import * as customRequest from '../proxy/customRequest';
import type { ProxyStartOptions } from '../proxy';
import { clearOfficialQuota, getOfficialQuota, recordOfficialQuota } from '../proxy/shared';

vi.mock('electron-log', () => ({ default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }));

const compiled = ts.transpileModule(fs.readFileSync(path.resolve('src/proxy.ts'), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true },
}).outputText;
const servers: http.Server[] = [];
const proxies: { stopProxy(): Promise<void> }[] = [];
const directories: string[] = [];

afterEach(async () => {
  clearOfficialQuota();
  // Close sockets even when a malformed forwarded response makes the client reject.
  for (const server of servers) server.closeAllConnections();
  for (const proxy of proxies.splice(0)) await proxy.stopProxy();
  await Promise.all(servers.splice(0).map((server) => new Promise<void>((resolve) => server.close(() => resolve()))));
  for (const directory of directories.splice(0)) {
    if (path.dirname(directory) !== path.resolve(tmpdir()) || !path.basename(directory).startsWith('agy-forwarding-'))
      throw new Error('Unexpected fixture cleanup path');
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

async function serve(handler: http.RequestListener): Promise<string> {
  const server = http.createServer(handler);
  servers.push(server);
  return `http://127.0.0.1:${await listenProxy(server, 0)}`;
}

async function fixture(
  upstream: string,
  ideCloudCodeRouting = false,
  lookup?: ConstructorParameters<typeof CloudCodeRouting>[1],
  shutdownGraceMs?: number,
  models: Record<string, unknown>[] = [],
) {
  const directory = fs.mkdtempSync(path.join(tmpdir(), 'agy-forwarding-'));
  directories.push(directory);
  fs.writeFileSync(path.join(directory, 'custom_models.json'), '{"models":[]}');
  fs.writeFileSync(path.join(directory, 'native_model_redirects.json'), JSON.stringify({ version: 1, redirects:
    ['gemini-4-hydrogen-high', 'gemini-3.5-flash-lite'].map((sourceModel) => ({
      sourceModel, targetModel: 'models/openai/DeepSeek-V4.1-Flash', enabled: true,
    })),
  }));
  // Only the transport destination changes: both sides use real HTTP parsers and sockets.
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
    electron: { app: { getAppPath: () => path.resolve('scratch/forwarding-fixture') } },
    'electron-log': log,
    './proxy/shared': { startCleanupInterval: vi.fn(), stopCleanupInterval: vi.fn(), recordOfficialQuota },
    './proxy/modelUtils': {},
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
    './modelStore': { readModelConfig: () => models },
    './schemaValidator': { validateCustomModel: () => ({ valid: true }) },
    './cryptoStore': {
      decryptModels: (models: unknown) => JSON.parse(JSON.stringify(models)),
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
  runInNewContext(compiled, {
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
  return {
    url: `http://127.0.0.1:${await module.exports.startProxy({ dataDirectory: directory, ideCloudCodeRouting, shutdownGraceMs })}`,
    forwarded,
    log,
    stop: module.exports.stopProxy,
    directory,
  };
}

function post(url: string, body: string, chunked: boolean) {
  return new Promise<{ status: number; headers: http.IncomingHttpHeaders; body: Buffer }>((resolve, reject) => {
    const request = http.request(
      url,
      {
        method: 'POST',
        headers: {
          authorization: 'Bearer forwarding-fixture-token',
          'content-type': 'application/json',
          ...(chunked ? { 'transfer-encoding': 'chunked' } : { 'content-length': Buffer.byteLength(body) }),
          'accept-encoding': 'gzip',
          connection: 'close, x-fixture-request-hop',
          'x-fixture-request-hop': 'must-not-forward',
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
    request.setTimeout(3000, () => request.destroy(new Error('Forwarding fixture timed out')));
    request.on('error', reject);
    if (chunked) {
      request.write(body.slice(0, 3));
      request.end(body.slice(3));
    } else request.end(body);
  });
}

describe('local native generation redirects to the saved DS Flash model', () => {
  const nativeIds = ['gemini-4-hydrogen-high', 'gemini-3.5-flash-lite'];
  const targetName = 'models/openai/DeepSeek-V4.1-Flash';
  const contents = [{ role: 'user', parts: [{ text: 'Local redirect fixture' }] }];
  const savedModel = (apiUrl: string) => ({
    name: targetName, displayName: 'DS Flash', description: '', provider: 'openai', apiFormat: 'openai',
    apiUrl, apiKey: 'redirect-fixture-key', encrypted: true, externalModelName: 'DeepSeek-V4.1-Flash',
    reasoningEffort: 'max', maxRetries: 0,
  });
  const endpoint = (url: string, id: string, cloud: boolean, stream = false) =>
    `${url}/${cloud ? 'v1internal:' : 'v1beta/models/' + id + ':'}${stream ? 'streamGenerateContent?alt=sse' : 'generateContent'}`;
  const body = (id: string, cloud: boolean) => JSON.stringify(cloud ? { model: id, request: { contents } } : { contents });

  it.each(nativeIds.flatMap((id) => [false, true].flatMap((cloud) =>
    [false, true].map((stream) => ({ id, cloud, stream })),
  )))('redirects $id (Cloud Code=$cloud, stream=$stream) through the real translator', async ({ id, cloud, stream }) => {
    const received: { model: string; reasoning_effort: string; stream: boolean; messages: { content: string }[] }[] = [];
    const upstream = await serve(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));
      const request = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      received.push(request);
      expect(req.url).toBe('/v1/chat/completions');
      expect(req.headers.authorization).toBe('Bearer redirect-fixture-key');
      if (request.stream) {
        res.setHeader('Content-Type', 'text/event-stream');
        res.end('data: {"choices":[{"delta":{"content":"Redirected locally"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
      } else {
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'Redirected locally' }, finish_reason: 'stop' }] }));
      }
    });
    const proxy = await fixture(upstream, false, undefined, undefined, [savedModel(upstream)]);
    const response = await post(endpoint(proxy.url, id, cloud, stream), body(id, cloud), false);
    expect(response.status).toBe(200);
    expect(response.body.toString()).toContain('Redirected locally');
    expect(response.headers['content-type']).toContain(stream ? 'text/event-stream' : 'application/json');
    expect(received).toHaveLength(1);
    expect(received[0]).toMatchObject({ model: 'DeepSeek-V4.1-Flash', reasoning_effort: 'max', stream });
    expect(JSON.stringify(received[0].messages)).toContain('Local redirect fixture');
    expect(proxy.forwarded).toEqual([]);
    expect(proxy.log.info).toHaveBeenCalledWith(expect.stringContaining(`Redirecting native generation: ${cloud ? id : 'models/' + id} => ${targetName}`));
  });

  it.each(['model', 'modelId', 'model_id'])('supports prefixed Cloud Code %s selectors', async (selector) => {
    const requests: string[] = [];
    const upstream = await serve(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));
      requests.push(JSON.parse(Buffer.concat(chunks).toString()).model);
      res.setHeader('Content-Type', 'application/json');
      res.end('{"choices":[{"message":{"content":"OK"},"finish_reason":"stop"}]}');
    });
    const proxy = await fixture(upstream, false, undefined, undefined, [savedModel(upstream)]);
    for (const id of nativeIds) {
      const response = await post(`${proxy.url}/v1internal:generateContent`, JSON.stringify({
        [selector]: `models/${id}`, request: { contents },
      }), false);
      expect(response.status).toBe(200);
    }
    expect(requests).toEqual(['DeepSeek-V4.1-Flash', 'DeepSeek-V4.1-Flash']);
    expect(proxy.forwarded).toEqual([]);
  });

  it.each(nativeIds.flatMap((id) => [false, true].flatMap((cloud) =>
    [false, true].map((disabled) => ({ id, cloud, disabled })),
  )))('refuses Google forwarding when the redirect target is unavailable ($id, Cloud Code=$cloud, disabled=$disabled)', async ({ id, cloud, disabled }) => {
    let upstreamCalls = 0;
    const upstream = await serve((_req, res) => { upstreamCalls++; res.end('{}'); });
    const models = disabled ? [{ ...savedModel(upstream), enabled: false }] : [];
    const proxy = await fixture(upstream, false, undefined, undefined, models);
    const response = await post(endpoint(proxy.url, id, cloud), body(id, cloud), false);
    expect(response.status).toBe(503);
    expect(JSON.parse(response.body.toString()).error.message).toContain('Google forwarding is disabled');
    expect(proxy.forwarded).toEqual([]);
    expect(upstreamCalls).toBe(0);
  });


  it.each([false, true])('hot reloads stored targets, added sources, disabled rules and malformed files (Cloud Code=%s)', async (cloud) => {
    const received: string[] = [];
    const upstream = await serve(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));
      res.setHeader('Content-Type', 'application/json');
      if (req.url === '/v1/chat/completions') {
        received.push(JSON.parse(Buffer.concat(chunks).toString()).model);
        res.end('{"choices":[{"message":{"content":"Stored route"},"finish_reason":"stop"}]}');
      } else res.end('{"native":true}');
    });
    const ds = savedModel(upstream);
    const summary = { ...ds, name: 'models/openai/summary', externalModelName: 'summary' };
    const proxy = await fixture(upstream, false, undefined, undefined, [ds, summary]);
    const generate = (id: string) => post(endpoint(proxy.url, id, cloud), body(id, cloud), false);
    expect((await generate(nativeIds[1])).status).toBe(200);
    const config = { version: 1, redirects: [
      { sourceModel: nativeIds[1], targetModel: summary.name, enabled: true },
      { sourceModel: 'another-native-model', targetModel: ds.name, enabled: true },
    ] };
    nativeModelRedirects.saveNativeModelRedirects(proxy.directory, config, [ds, summary]);
    expect((await generate(nativeIds[1])).status).toBe(200);
    expect((await generate('another-native-model')).status).toBe(200);
    expect(received).toEqual(['DeepSeek-V4.1-Flash', 'summary', 'DeepSeek-V4.1-Flash']);
    expect(proxy.forwarded).toEqual([]);
    config.redirects[0].enabled = false;
    nativeModelRedirects.saveNativeModelRedirects(proxy.directory, config, [ds, summary]);
    expect(JSON.parse((await generate(nativeIds[1])).body.toString())).toEqual({ native: true });
    nativeModelRedirects.saveNativeModelRedirects(proxy.directory, { version: 1, redirects: [] }, []);
    expect(JSON.parse((await generate('another-native-model')).body.toString())).toEqual({ native: true });
    fs.writeFileSync(path.join(proxy.directory, nativeModelRedirects.NATIVE_MODEL_REDIRECTS_FILE), '{bad-json');
    const before = proxy.forwarded.length;
    const blocked = await generate(nativeIds[1]);
    expect(blocked.status).toBe(503);
    expect(blocked.body.toString()).toContain('configuration cannot be read');
    expect(proxy.forwarded).toHaveLength(before);
    // A damaged redirect file must not stop an explicitly selected saved model.
    expect((await post(endpoint(proxy.url, summary.name.replace(/^models\//, ''), cloud), body(summary.name, cloud), false)).status).toBe(200);
  });

  it.each([false, true])('returns provider failures without falling back to Google (Cloud Code=%s)', async (cloud) => {
    let upstreamCalls = 0;
    const upstream = await serve((_req, res) => { upstreamCalls++; res.writeHead(400); res.end('{"error":{"message":"Fixture failure"}}'); });
    const proxy = await fixture(upstream, false, undefined, undefined, [savedModel(upstream)]);
    const response = await post(endpoint(proxy.url, nativeIds[0], cloud), body(nativeIds[0], cloud), false);
    expect(response.status).toBe(400);
    expect(upstreamCalls).toBe(1);
    expect(proxy.forwarded).toEqual([]);
  });

  it('keeps unrelated native models and quota requests on their existing routes', async () => {
    const upstream = await serve((_req, res) => { res.setHeader('Content-Type', 'application/json'); res.end('{"unchanged":true}'); });
    const proxy = await fixture(upstream);
    for (const cloud of [false, true]) {
      for (const id of ['gemini-4-neon-high', 'gemini-4-hydrogen-low', 'gemini-3.5-flash-lite-extra']) {
        const response = await post(endpoint(proxy.url, id, cloud), body(id, cloud), false);
        expect(response.status).toBe(200);
        expect(JSON.parse(response.body.toString())).toEqual({ unchanged: true });
      }
    }
    const quota = await post(`${proxy.url}/v1internal:retrieveUserQuotaSummary`, '{}', false);
    expect(quota.status).toBe(200);
    expect(proxy.forwarded).toHaveLength(7);
    expect(proxy.log.info).not.toHaveBeenCalledWith(expect.stringContaining('Redirecting native generation'));
  });

  it.each([false, true])('preserves selected Kimi and explicit custom subagent routing (Cloud Code=%s)', async (cloud) => {
    const received: string[] = [];
    const upstream = await serve(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));
      const request = JSON.parse(Buffer.concat(chunks).toString());
      received.push(request.model);
      expect(JSON.stringify(request)).not.toContain('antigravity-subagent-route:');
      res.setHeader('Content-Type', 'application/json');
      res.end('{"choices":[{"message":{"content":"Kimi fixture"},"finish_reason":"stop"}]}');
    });
    const kimi = { ...savedModel(upstream), name: 'models/openai/kimi-k3.1-pro', externalModelName: 'kimi-k3.1-pro' };
    // No DS target: an explicit custom selection still wins over the native redirect.
    const proxy = await fixture(upstream, false, undefined, undefined, [kimi]);
    const direct = await post(endpoint(proxy.url, kimi.name.replace(/^models\//, ''), cloud),
      body(kimi.name, cloud), false);
    expect(direct.status).toBe(200);
    const resolve = (name: string) => name === kimi.name ? name : undefined;
    const bridge = subagentRoutingModule.subagentRouting;
    const parentContext = bridge.prepareRequest({ conversationId: 'redirect-parent', contents }, resolve).context;
    const candidate = bridge.rewriteCandidate({ content: { role: 'model', parts: [{ functionCall: {
      name: 'invoke_subagent', args: { Subagents: [{ Model: kimi.name, Prompt: 'Explicit Kimi child' }] },
    } }] } }, parentContext, resolve);
    const prompt = candidate.content.parts[0].functionCall.args.Subagents[0].Prompt;
    const child = { conversationId: 'redirect-child', contents: [{ role: 'user', parts: [{ text: prompt }] }] };
    const response = await post(endpoint(proxy.url, nativeIds[0], cloud),
      JSON.stringify(cloud ? { model: nativeIds[0], request: child } : child), false);
    expect(response.status).toBe(200);
    expect(received).toEqual(['kimi-k3.1-pro', 'kimi-k3.1-pro']);
    expect(proxy.forwarded).toEqual([]);
  });
});

describe('OpenAI tool reasoning through the desktop HTTP proxy', () => {
  it.each([
    { stream: false, omitThought: false },
    { stream: true, omitThought: false },
    { stream: false, omitThought: true },
    { stream: true, omitThought: true },
  ])(
    'replays reasoning with a tool result without exposing it as content (stream=$stream, IDE omits thought=$omitThought)',
    async ({ stream, omitThought }) => {
      const reasoning = 'Inspect the fixture before answering. Keep this analysis with the tool call.';
      const visible = 'I will read the fixture.';
      const toolCall = {
        id: 'reasoning-replay-call',
        type: 'function',
        function: { name: 'fixture_read', arguments: JSON.stringify({ path: '/fixture.txt' }) },
      };
      const received: {
        path: string;
        body: { model: string; stream: boolean; messages: Record<string, unknown>[] };
      }[] = [];
      const upstream = await serve((req, res) => {
        const chunks: Buffer[] = [];
        req.on('data', (chunk: Buffer) => chunks.push(chunk));
        req.on('end', () => {
          received.push({ path: req.url || '', body: JSON.parse(Buffer.concat(chunks).toString('utf8')) });
          const firstTurn = received.length === 1;
          if (stream) {
            res.setHeader('Content-Type', 'text/event-stream');
            const deltas = firstTurn
              ? [
                  { delta: { reasoning_content: reasoning } },
                  { delta: { content: visible } },
                  { delta: { tool_calls: [{ index: 0, ...toolCall }] }, finish_reason: 'tool_calls' },
                ]
              : [{ delta: { content: 'Fixture read successfully.' }, finish_reason: 'stop' }];
            for (const choice of deltas) res.write(`data: ${JSON.stringify({ choices: [choice] })}\n\n`);
            res.end('data: [DONE]\n\n');
          } else {
            res.setHeader('Content-Type', 'application/json');
            res.end(
              JSON.stringify({
                choices: [
                  {
                    message: firstTurn
                      ? { role: 'assistant', content: visible, reasoning_content: reasoning, tool_calls: [toolCall] }
                      : { role: 'assistant', content: 'Fixture read successfully.' },
                    finish_reason: firstTurn ? 'tool_calls' : 'stop',
                  },
                ],
              }),
            );
          }
        });
      });
      const modelName = 'models/reasoning-replay-fixture';
      const proxy = await fixture(upstream, false, undefined, undefined, [
        {
          name: modelName,
          displayName: 'Reasoning replay fixture',
          description: '',
          provider: 'openai',
          apiKey: 'local-fixture-key',
          encrypted: true,
          apiUrl: upstream,
          externalModelName: 'reasoning-fixture',
          maxRetries: 0,
        },
      ]);
      const endpoint = `${proxy.url}/v1beta/${modelName}:${stream ? 'streamGenerateContent' : 'generateContent'}`;
      const user = { role: 'user', parts: [{ text: 'Read the fixture, then answer.' }] };
      const tools = [
        {
          functionDeclarations: [
            {
              name: 'fixture_read',
              parameters: { type: 'OBJECT', properties: { path: { type: 'STRING' } }, required: ['path'] },
            },
          ],
        },
      ];
      const labels = { cascade_id: 'reasoning-replay-fixture-cascade' };
      const first = await post(endpoint, JSON.stringify({ contents: [user], tools, labels }), false);
      expect(first.status).toBe(200);
      type Part = { text?: string; thought?: boolean; functionCall?: { id: string; name: string; args: unknown } };
      type Reply = { candidates: { content: { parts: Part[] } }[] };
      const replies: Reply[] = stream
        ? first.body
            .toString('utf8')
            .split('\n')
            .filter((line) => line.startsWith('data: '))
            .map((line) => JSON.parse(line.slice(6)))
        : [JSON.parse(first.body.toString('utf8'))];
      const parts = replies.flatMap((reply) => reply.candidates.flatMap((candidate) => candidate.content.parts));
      expect(
        parts
          .filter((part) => part.thought)
          .map((part) => part.text)
          .join(''),
      ).toBe(reasoning);
      expect(
        parts
          .filter((part) => !part.thought && part.text)
          .map((part) => part.text)
          .join(''),
      ).toBe(visible);
      expect(parts.filter((part) => part.functionCall)).toEqual([
        {
          functionCall: {
            id: toolCall.id,
            name: toolCall.function.name,
            args: { path: '/fixture.txt' },
          },
        },
      ]);
      const toolResult = { content: 'fixture file content' };
      const replay = await post(
        endpoint,
        JSON.stringify({
          contents: [
            user,
            { role: 'model', parts: omitThought ? parts.filter((part) => !part.thought) : parts },
            {
              role: 'user',
              parts: [
                {
                  functionResponse: {
                    id: toolCall.id,
                    name: toolCall.function.name,
                    response: toolResult,
                  },
                },
              ],
            },
          ],
          tools,
          labels,
        }),
        true,
      );
      expect(replay.status).toBe(200);
      expect(replay.body.toString('utf8')).toContain('Fixture read successfully.');
      expect(received).toHaveLength(2);
      expect(received.map((request) => request.path)).toEqual(['/v1/chat/completions', '/v1/chat/completions']);
      expect(received[1].body).toMatchObject({ model: 'reasoning-fixture', stream });
      expect(received[1].body.messages).toEqual([
        { role: 'user', content: 'Read the fixture, then answer.' },
        { role: 'assistant', content: visible, reasoning_content: reasoning, tool_calls: [toolCall] },
        { role: 'tool', content: JSON.stringify(toolResult), tool_call_id: toolCall.id },
      ]);
    },
  );
});

describe('IDE history that omits tool reasoning', () => {
  type Part = { text?: string; thought?: boolean; functionCall?: { id: string; name: string; args: unknown } };
  type Content = { role: string; parts: Record<string, unknown>[] };
  type Call = { id: string; type: 'function'; function: { name: string; arguments: string } };
  type Turn = { reasoning: string; calls: Call[] };
  const identity = { labels: { cascade_id: 'omitted-reasoning-cascade' } };
  const call = (id: string, file: string): Call => ({
    id,
    type: 'function',
    function: { name: 'fixture_read', arguments: JSON.stringify({ path: file }) },
  });

  async function replayFixture(stream: boolean, turns: Turn[], outcome: 'success' | 'truncated' | 'error' = 'success') {
    const received: { model: string; messages: Record<string, unknown>[] }[] = [];
    const upstream = await serve((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', () => {
        const turn = turns[received.length];
        received.push(JSON.parse(Buffer.concat(chunks).toString('utf8')));
        if (stream) {
          res.setHeader('Content-Type', 'text/event-stream');
          const choices = turn
            ? [
                { delta: { reasoning_content: turn.reasoning } },
                {
                  delta: { tool_calls: turn.calls.map((tool, index) => ({ index, ...tool })) },
                  ...(outcome === 'truncated' ? {} : { finish_reason: 'tool_calls' }),
                },
              ]
            : [{ delta: { content: 'Finished.' }, finish_reason: 'stop' }];
          for (const choice of choices) res.write(`data: ${JSON.stringify({ choices: [choice] })}\n\n`);
          if (turn && outcome === 'error')
            res.end(`data: ${JSON.stringify({ error: { message: 'Fixture failure.' } })}\n\n`);
          else res.end(turn && outcome === 'truncated' ? '' : 'data: [DONE]\n\n');
        } else {
          res.setHeader('Content-Type', 'application/json');
          res.end(
            JSON.stringify({
              choices: [
                {
                  message: turn
                    ? { content: '', reasoning_content: turn.reasoning, tool_calls: turn.calls }
                    : { content: 'Finished.' },
                  finish_reason: turn ? 'tool_calls' : 'stop',
                },
              ],
            }),
          );
        }
      });
    });
    const model = {
      name: 'models/omitted-reasoning-fixture',
      displayName: 'Omitted reasoning fixture',
      provider: 'openai',
      apiKey: 'omitted-reasoning-local-key',
      encrypted: true,
      apiUrl: upstream,
      externalModelName: 'omitted-reasoning-model',
      maxRetries: 0,
    };
    const proxy = await fixture(upstream, false, undefined, undefined, [model]);
    return {
      model,
      received,
      async send(contents: Content[], scope: Record<string, unknown>, expectStreamError = false) {
        const endpoint = `${proxy.url}/v1beta/${model.name}:${stream ? 'streamGenerateContent' : 'generateContent'}`;
        const response = await post(endpoint, JSON.stringify({ contents, ...scope }), false);
        expect(response.status).toBe(200);
        const replies: { candidates?: { content: { parts: Part[] } }[]; error?: unknown }[] = stream
          ? response.body
              .toString('utf8')
              .split('\n')
              .filter((line) => line.startsWith('data: '))
              .map((line) => JSON.parse(line.slice(6)))
          : [JSON.parse(response.body.toString('utf8'))];
        expect(replies.some((reply) => reply.error)).toBe(expectStreamError);
        return replies.flatMap((reply) => reply.candidates?.flatMap((candidate) => candidate.content.parts) || []);
      },
    };
  }

  function appendToolTurn(history: Content[], parts: Part[]): Content[] {
    return [
      ...history,
      { role: 'model', parts: parts.filter((part) => !part.thought) },
      {
        role: 'user',
        parts: parts
          .filter((part) => part.functionCall)
          .map((part) => ({
            functionResponse: {
              id: part.functionCall!.id,
              name: part.functionCall!.name,
              response: { content: `Result for ${part.functionCall!.id}` },
            },
          })),
      },
    ];
  }

  it.each([false, true])(
    'restores each sequential turn and its parallel calls independently (stream=%s)',
    async (stream) => {
      const turns: Turn[] = [
        {
          reasoning: 'Read the two fixtures together.',
          calls: [call('parallel-a', '/a.txt'), call('parallel-b', '/b.txt')],
        },
        { reasoning: 'Compare those results with the third fixture.', calls: [call('sequential-c', '/c.txt')] },
      ];
      const fixture = await replayFixture(stream, turns);
      let history: Content[] = [{ role: 'user', parts: [{ text: 'Compare the three fixtures.' }] }];
      for (const turn of turns) {
        const parts = await fixture.send(history, identity);
        expect(
          parts
            .filter((part) => part.thought)
            .map((part) => part.text)
            .join(''),
        ).toBe(turn.reasoning);
        history = appendToolTurn(history, parts);
      }
      await fixture.send(history, identity);
      expect(fixture.received).toHaveLength(3);
      expect(fixture.received[2].messages.filter((message) => message.role === 'assistant')).toEqual(
        turns.map((turn) => ({
          role: 'assistant',
          content: null,
          reasoning_content: turn.reasoning,
          tool_calls: turn.calls,
        })),
      );
      expect(
        fixture.received[2].messages
          .filter((message) => message.role === 'tool')
          .map((message) => message.tool_call_id),
      ).toEqual(['parallel-a', 'parallel-b', 'sequential-c']);
      expect(history.flatMap((content) => content.parts).some((part) => part.thought)).toBe(false);
    },
  );

  it.each(['conversation', 'missing identity', 'configured model', 'external model', 'endpoint', 'credential'])(
    'does not replay cached reasoning after changing %s',
    async (changedScope) => {
      const turn = {
        reasoning: 'This reasoning belongs only to the original request scope.',
        calls: [call('scoped-call', '/a.txt')],
      };
      const fixture = await replayFixture(true, [turn]);
      const initial: Content[] = [{ role: 'user', parts: [{ text: 'Read the fixture.' }] }];
      const history = appendToolTurn(initial, await fixture.send(initial, identity));
      let scope: Record<string, unknown> = identity;
      if (changedScope === 'conversation') scope = { labels: { cascade_id: 'other-reasoning-cascade' } };
      if (changedScope === 'missing identity') scope = {};
      if (changedScope === 'configured model') fixture.model.name = 'models/other-reasoning-fixture';
      if (changedScope === 'external model') fixture.model.externalModelName = 'other-reasoning-model';
      if (changedScope === 'endpoint') fixture.model.apiUrl += '/other-provider';
      if (changedScope === 'credential') fixture.model.apiKey = 'different-local-fixture-key';
      await fixture.send(history, scope);
      expect(fixture.received).toHaveLength(2);
      const assistant = fixture.received[1].messages.find((message) => message.role === 'assistant')!;
      expect(assistant.reasoning_content || '').toBe('');
      expect(assistant.tool_calls).toEqual(turn.calls);
    },
  );

  it.each(['truncated', 'error'] as const)('does not cache reasoning from a %s stream', async (outcome) => {
    const turn = {
      reasoning: 'Reasoning from an unsuccessful fixture response.',
      calls: [call('failed-call', '/a.txt')],
    };
    const fixture = await replayFixture(true, [turn], outcome);
    const initial: Content[] = [{ role: 'user', parts: [{ text: 'Read the fixture.' }] }];
    await fixture.send(initial, identity, true);
    const history = appendToolTurn(
      initial,
      turn.calls.map((tool) => ({
        functionCall: { id: tool.id, name: tool.function.name, args: JSON.parse(tool.function.arguments) },
      })),
    );
    await fixture.send(history, identity);
    const assistant = fixture.received[1].messages.find((message) => message.role === 'assistant')!;
    expect(assistant.reasoning_content || '').toBe('');
    expect(assistant.tool_calls).toEqual(turn.calls);
  });

  it('clears retained reasoning when custom requests stop', async () => {
    const turn = { reasoning: 'Reasoning retained until the proxy stops.', calls: [call('stop-call', '/a.txt')] };
    const fixture = await replayFixture(true, [turn]);
    const initial: Content[] = [{ role: 'user', parts: [{ text: 'Read the fixture.' }] }];
    const history = appendToolTurn(initial, await fixture.send(initial, identity));
    customRequest.stopCustomRequests();
    await fixture.send(history, identity);
    const assistant = fixture.received[1].messages.find((message) => message.role === 'assistant')!;
    expect(assistant.reasoning_content || '').toBe('');
    expect(assistant.tool_calls).toEqual(turn.calls);
  });
});

describe('buffered Google metadata forwarding', () => {
  it('attributes native quota only to a matching saved credential and its actual request scope', async () => {
    const quota = { buckets: [{ modelId: 'gemini-pro', remainingFraction: 0.4 }] };
    const upstream = await serve((_req, res) => res.end(JSON.stringify(quota)));
    const proxy = await fixture(upstream, false, undefined, undefined, [
      {
        name: 'models/quota-fixture',
        provider: 'google-cloudcode',
        encryptedGoogleAccounts: true,
        googleAccounts: [
          {
            id: 'matched',
            clientId: 'desktop',
            project: 'different-saved-project',
            accessToken: 'forwarding-fixture-token',
          },
          { id: 'unrelated', clientId: 'desktop', project: 'actual-project', accessToken: 'another-token' },
        ],
      },
    ]);
    const response = await post(
      `${proxy.url}/v1internal:retrieveUserQuotaSummary`,
      '{"project":"actual-project"}',
      false,
    );
    expect(response.status).toBe(200);
    const observedScope = {
      accountId: 'matched',
      clientId: 'desktop',
      project: 'actual-project',
      endpoint: 'https://daily-cloudcode-pa.googleapis.com',
    };
    expect(getOfficialQuota(observedScope)?.data).toEqual(quota);
    expect(getOfficialQuota({ ...observedScope, accountId: 'unrelated' })).toBeUndefined();
    expect(getOfficialQuota({ ...observedScope, project: 'different-saved-project' })).toBeUndefined();
    expect(getOfficialQuota({ ...observedScope, endpoint: 'https://cloudcode-pa.googleapis.com' })).toBeUndefined();
  });
  it('delivers a catalogue that completes within the shutdown grace period', async () => {
    let received!: () => void;
    const accepted = new Promise<void>((resolve) => {
      received = resolve;
    });
    let upstreamResponse!: http.ServerResponse;
    const upstream = await serve((_req, res) => {
      upstreamResponse = res;
      received();
    });
    const proxy = await fixture(upstream, false, undefined, 1000);
    const result = post(`${proxy.url}/v1internal:fetchAvailableModels`, '{}', false);
    await accepted;
    const stopping = proxy.stop();
    upstreamResponse.end(JSON.stringify({ models: { 'native-fixture': { displayName: 'Native fixture' } } }));
    const response = await result;
    await stopping;
    expect(response.status).toBe(200);
    expect(JSON.parse(response.body.toString())).toMatchObject({
      models: { 'native-fixture': { displayName: 'Native fixture' } },
    });
  });

  it.each(
    ['/v1internal:loadCodeAssist', '/v1internal:fetchAvailableModels', '/v1beta/models'].flatMap((route) =>
      [true, false].map((headers) => ({ route, headers })),
    ),
  )('releases an unfinished upstream socket during shutdown: $route (headers=$headers)', async ({ route, headers }) => {
    let received!: () => void;
    let closed!: () => void;
    const accepted = new Promise<void>((resolve) => {
      received = resolve;
    });
    const upstreamClosed = new Promise<void>((resolve) => {
      closed = resolve;
    });
    const upstream = await serve((req, res) => {
      req.socket.once('close', closed);
      if (headers) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.write('{"pending":');
      }
      received();
    });
    const proxy = await fixture(upstream, false, undefined, 50);
    const request = http.request(`${proxy.url}${route}`, { method: route === '/v1beta/models' ? 'GET' : 'POST' });
    request.on('error', () => {});
    request.on('response', (response) => {
      response.on('error', () => {});
      response.resume();
    });
    request.end();
    try {
      await accepted;
      await proxy.stop();
      await upstreamClosed;
      expect(proxy.forwarded).toHaveLength(1);
    } finally {
      request.destroy();
    }
  });

  it('discovers a signed-in caller before forwarding exactly one native generation unchanged', async () => {
    const bodies: string[] = [];
    const upstream = await serve((request, response) => {
      let body = '';
      request.setEncoding('utf8');
      request.on('data', (chunk) => (body += chunk));
      request.on('end', () => {
        bodies.push(body);
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end('{"candidates":[]}');
      });
    });
    const lookup = vi.fn().mockResolvedValue({ status: 200, body: { paidTier: { usesGcpTos: false } } });
    const proxy = await fixture(upstream, true, lookup);
    const body = JSON.stringify({ model: 'gemini-native', project: 'same-project', request: { contents: [] } });
    const result = await post(proxy.url + '/v1internal:streamGenerateContent', body, true);
    expect(result.status).toBe(200);
    expect(bodies).toEqual([body]);
    expect(lookup).toHaveBeenCalledTimes(1);
    expect(proxy.forwarded).toHaveLength(1);
    expect(proxy.forwarded[0].target).toBe(
      'https://daily-cloudcode-pa.googleapis.com/v1internal:streamGenerateContent',
    );
    expect(proxy.forwarded[0].headers.authorization).toBe('Bearer forwarding-fixture-token');
  });

  it('strips a proxy-invented thought signature before replaying history to Google', async () => {
    const bodies: string[] = [];
    const upstream = await serve((request, response) => {
      let body = '';
      request.setEncoding('utf8');
      request.on('data', (chunk) => (body += chunk));
      request.on('end', () => {
        bodies.push(body);
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end('{"candidates":[]}');
      });
    });
    const lookup = vi.fn().mockResolvedValue({ status: 200, body: { paidTier: { usesGcpTos: false } } });
    const proxy = await fixture(upstream, true, lookup);
    // Exactly what the OpenAI Responses translator invents so it can replay its own reasoning item.
    const signature = Buffer.from(
      JSON.stringify({ kind: 'openai-responses-reasoning-v1', model: 'saved', item: { type: 'reasoning', id: 'rs_a' } }),
    ).toString('base64');
    const body = JSON.stringify({
      model: 'gemini-4-neon-xhigh',
      project: 'same-project',
      request: {
        contents: [
          { role: 'user', parts: [{ text: 'hello' }] },
          { role: 'model', parts: [{ text: 'Inspect first.', thought: true, thoughtSignature: signature }] },
        ],
      },
    });
    const result = await post(proxy.url + '/v1internal:streamGenerateContent', body, true);
    expect(result.status).toBe(200);
    expect(bodies).toHaveLength(1);
    expect(bodies[0]).not.toContain(signature);
    const forwarded = JSON.parse(bodies[0]) as { request: { contents: { parts: Record<string, unknown>[] }[] } };
    expect(forwarded.request.contents[1].parts).toEqual([{ text: 'Inspect first.', thought: true }]);
  });

  it.each([false, true].flatMap((cloud) => [false, true].map((stream) => ({ cloud, stream }))))(
    'preserves native tools and repairs imported call signatures (Cloud Code=$cloud, stream=$stream)',
    async ({ cloud, stream }) => {
      const signature = Buffer.from(JSON.stringify({
        kind: 'openai-responses-reasoning-v1', model: 'saved', item: { type: 'reasoning', id: 'rs_a' },
      })).toString('base64');
      const history = {
        contents: [
          { role: 'user', parts: [{ text: 'Continue.' }] },
          { role: 'model', parts: [{ functionCall: { name: 'inspect', args: {} }, thoughtSignature: 'google-original' }] },
          { role: 'user', parts: [{ functionResponse: { name: 'inspect', response: { ok: true } } }] },
          {
            role: 'model', parts: [
              { functionCall: { name: 'default_api:update_steps', args: { steps: [] } }, thoughtSignature: signature },
              { functionCall: { name: 'inspect', args: {} } },
            ],
          },
          { role: 'user', parts: [
            { functionResponse: { name: 'default_api:update_steps', response: { ok: true } } },
            { functionResponse: { name: 'inspect', response: { text: 'file' } } },
          ] },
          { role: 'model', parts: [{ functionCall: { name: 'inspect', args: { path: 'next.txt' } } }] },
          { role: 'user', parts: [{ functionResponse: { name: 'inspect', response: { ok: true } } }] },
        ],
        tools: [{ functionDeclarations: [{ name: 'default_api:update_steps' }, { name: 'inspect' }] }],
        toolConfig: { functionCallingConfig: { mode: 'AUTO' } },
      };
      const captured: unknown[] = [];
      const upstream = await serve(async (request, response) => {
        const chunks: Buffer[] = [];
        for await (const chunk of request) chunks.push(Buffer.from(chunk));
        const bytes = Buffer.concat(chunks);
        const parsed = JSON.parse(bytes.toString('utf8'));
        captured.push(parsed);
        expect(request.headers['content-length']).toBe(String(bytes.length));
        const payload: {
          contents: { role?: string; parts: { functionCall?: unknown; thoughtSignature?: string }[] }[];
        } = cloud ? parsed.request : parsed;
        // Model the upstream rule: only the first call in each parallel batch needs a signature.
        const missing = payload.contents.some((content) => {
          const call = content.role === 'model' && content.parts.find((part) => part.functionCall);
          return call && !call.thoughtSignature;
        });
        if (missing || bytes.includes(Buffer.from(signature))) {
          response.writeHead(400, { 'Content-Type': 'application/json' });
          response.end(JSON.stringify({ error: { message: 'Function call is missing a thought_signature' } }));
          return;
        }
        const result = { candidates: [{ content: { role: 'model', parts: [{ text: 'Continued.' }] } }] };
        const reply = JSON.stringify(cloud ? { response: result } : result);
        response.writeHead(200, { 'Content-Type': stream ? 'text/event-stream' : 'application/json' });
        response.end(stream ? `data: ${reply}\n\n` : reply);
      });
      const proxy = await fixture(upstream);
      const route = cloud ? '/v1internal:' : '/v1beta/models/gemini-native:';
      const input = cloud ? { model: 'gemini-native', project: 'project', request: history } : history;
      const result = await post(proxy.url + route + (stream ? 'streamGenerateContent?alt=sse' : 'generateContent'),
        JSON.stringify(input), true);
      expect(result.status).toBe(200);
      expect(result.body.toString()).toContain('Continued.');
      expect(captured).toHaveLength(1);
      const expected = structuredClone(history);
      for (const index of [3, 5])
        Object.assign(expected.contents[index].parts[0], { thoughtSignature: 'skip_thought_signature_validator' });
      expect(captured[0]).toEqual(cloud ? { model: 'gemini-native', project: 'project', request: expected } : expected);
    },
  );

  it('reports a failed route lookup without sending generation to an assumed account endpoint', async () => {
    const upstream = await serve((_request, response) => response.end('unexpected generation'));
    const proxy = await fixture(upstream, true, async () => ({
      status: 429,
      body: { error: { status: 'RESOURCE_EXHAUSTED' } },
    }));
    const result = await post(proxy.url + '/v1internal:streamGenerateContent', '{"model":"native"}', true);
    expect(result.status).toBe(502);
    expect(result.body.toString()).toContain('Could not determine the native Cloud Code account route');
    expect(proxy.forwarded).toEqual([]);
  });

  it('looks up an unknown account route before forwarding the native model catalog', async () => {
    const upstream = await serve((request, response) => {
      request.resume();
      request.on('end', () => {
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ models: { 'native-fixture': { displayName: 'Native fixture' } } }));
      });
    });
    const lookup = vi.fn().mockResolvedValue({ status: 200, body: { paidTier: { usesGcpTos: false } } });
    const proxy = await fixture(upstream, true, lookup);
    for (let attempt = 0; attempt < 2; attempt++) {
      const result = await post(proxy.url + '/v1internal:fetchAvailableModels', '{"project":"same-project"}', false);
      expect(result.status).toBe(200);
      expect(JSON.parse(result.body.toString('utf8'))).toMatchObject({
        models: { 'native-fixture': { displayName: 'Native fixture' } },
      });
    }
    expect(lookup).toHaveBeenCalledTimes(1);
    expect(proxy.forwarded.map((entry) => entry.target)).toEqual([
      'https://daily-cloudcode-pa.googleapis.com/v1internal:fetchAvailableModels',
      'https://daily-cloudcode-pa.googleapis.com/v1internal:fetchAvailableModels',
    ]);
  });

  it('still forwards the native model catalog when the account route lookup fails', async () => {
    const upstream = await serve((request, response) => {
      request.resume();
      request.on('end', () => {
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ models: { 'native-fixture': { displayName: 'Native fixture' } } }));
      });
    });
    const proxy = await fixture(upstream, true, async () => {
      throw new Error('lookup unavailable');
    });
    const result = await post(proxy.url + '/v1internal:fetchAvailableModels', '{}', false);
    expect(result.status).toBe(200);
    expect(JSON.parse(result.body.toString('utf8'))).toMatchObject({ models: { 'native-fixture': {} } });
    expect(proxy.forwarded.map((entry) => entry.target)).toEqual([
      'https://cloudcode-pa.googleapis.com/v1internal:fetchAvailableModels',
    ]);
  });

  it('logs why the native model catalog is missing instead of failing silently', async () => {
    const upstream = await serve((request, response) => {
      request.resume();
      request.on('end', () => {
        response.writeHead(403, { 'content-type': 'application/json' });
        response.end('{"error":{"status":"PERMISSION_DENIED"}}');
      });
    });
    const proxy = await fixture(upstream);
    const result = await post(proxy.url + '/v1internal:fetchAvailableModels', '{}', false);
    expect(result.status).toBe(200);
    expect(proxy.log.warn).toHaveBeenCalledWith(expect.stringContaining('Native model catalog unavailable'));
    expect(proxy.log.warn).toHaveBeenCalledWith(expect.stringContaining('HTTP 403'));
    expect(JSON.stringify(proxy.log.warn.mock.calls)).not.toContain('forwarding-fixture-token');
  });

  it('preserves the IDE tier route across metadata and model-catalog requests', async () => {
    let loadCalls = 0;
    const received: { path: string; authorization?: string; host?: string }[] = [];
    const upstream = await serve((request, response) => {
      request.resume();
      request.on('end', () => {
        received.push({
          path: request.url || '',
          authorization: request.headers.authorization,
          host: request.headers.host,
        });
        const body =
          request.url === '/v1internal:loadCodeAssist'
            ? { paidTier: { usesGcpTos: ++loadCalls === 2 } }
            : { models: {}, agentModelSorts: [] };
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(JSON.stringify(body));
      });
    });
    const proxy = await fixture(upstream, true);
    const paths = [
      '/v1internal:loadCodeAssist',
      '/v1internal:fetchAvailableModels',
      '/v1internal:loadCodeAssist',
      '/v1internal:fetchAvailableModels',
    ];
    for (const endpoint of paths) {
      const result = await post(proxy.url + endpoint, '{}', true);
      expect(result.status).toBe(200);
      expect(JSON.parse(result.body.toString('utf8'))).toBeTypeOf('object');
    }
    const hosts = [
      'cloudcode-pa.googleapis.com',
      'daily-cloudcode-pa.googleapis.com',
      'daily-cloudcode-pa.googleapis.com',
      'cloudcode-pa.googleapis.com',
    ];
    expect(proxy.forwarded.map((entry) => entry.target)).toEqual(
      paths.map((endpoint, index) => `https://${hosts[index]}${endpoint}`),
    );
    expect(received).toEqual(
      paths.map((endpoint, index) => ({
        path: endpoint,
        host: hosts[index],
        authorization: 'Bearer forwarding-fixture-token',
      })),
    );
    for (const entry of proxy.forwarded) {
      expect(entry.headers.host).toBe(new URL(entry.target).host);
      expect(entry.headers.authorization).toBe('Bearer forwarding-fixture-token');
      expect(entry.headers['transfer-encoding']).toBeUndefined();
    }
  });

  it.each([false, true].flatMap((gzip) => [false, true].map((chunkedRequest) => ({ gzip, chunkedRequest }))))(
    'reframes metadata when gzip=$gzip and chunkedRequest=$chunkedRequest',
    async ({ gzip, chunkedRequest }) => {
      const observed: { path: string; headers: http.IncomingHttpHeaders; body: string }[] = [];
      const payload = JSON.stringify({
        message: 'Türkçe metadata ✓',
        endpoint: 'https://daily-cloudcode-pa.googleapis.com/v1internal:generateContent',
        alternate: 'https://cloudcode-pa.googleapis.com/v1internal:loadCodeAssist',
        publicEndpoint: 'https://generativelanguage.googleapis.com/v1beta/models',
      });
      const upstream = await serve((request, response) => {
        let body = '';
        request.setEncoding('utf8');
        request.on('data', (chunk: string) => {
          body += chunk;
        });
        request.on('end', () => {
          observed.push({ path: request.url || '', headers: request.headers, body });
          response.writeHead(203, {
            'content-type': 'application/json; charset=utf-8',
            'transfer-encoding': 'chunked',
            connection: 'close, x-fixture-response-hop',
            'x-fixture-response-hop': 'must-not-forward',
            'keep-alive': 'timeout=5',
            trailer: 'x-fixture-trailer',
            ...(gzip ? { 'content-encoding': 'gzip' } : {}),
          });
          const bytes = gzip ? zlib.gzipSync(payload) : Buffer.from(payload);
          const middle = Math.floor(bytes.length / 2);
          response.write(bytes.subarray(0, middle));
          response.addTrailers({ 'x-fixture-trailer': 'must-not-forward' });
          response.end(bytes.subarray(middle));
        });
      });
      const proxy = await fixture(upstream);
      const requestBody = JSON.stringify({ fixture: true });
      const result = await post(`${proxy.url}/v1internal:loadCodeAssist?fixture=1`, requestBody, chunkedRequest);

      expect(result.status).toBe(203);
      expect(result.headers['content-type']).toBe('application/json; charset=utf-8');
      expect(result.headers['transfer-encoding']).toBeUndefined();
      expect(result.headers['content-encoding']).toBeUndefined();
      expect(result.headers['x-fixture-response-hop']).toBeUndefined();
      expect(result.headers['keep-alive']).toBeUndefined();
      expect(result.headers.trailer).toBeUndefined();
      expect(result.headers['content-length']).toBe(String(result.body.length));
      expect(JSON.parse(result.body.toString('utf8'))).toEqual({
        message: 'Türkçe metadata ✓',
        endpoint: `${proxy.url}/v1internal:generateContent`,
        alternate: `${proxy.url}/v1internal:loadCodeAssist`,
        publicEndpoint: `${proxy.url}/v1beta/models`,
      });
      expect(observed).toHaveLength(1);
      expect(observed[0]).toMatchObject({
        path: '/v1internal:loadCodeAssist?fixture=1',
        headers: { authorization: 'Bearer forwarding-fixture-token', host: 'daily-cloudcode-pa.googleapis.com' },
        body: requestBody,
      });
      expect(observed[0].headers['accept-encoding']).toBeUndefined();
      expect(observed[0].headers['transfer-encoding']).toBeUndefined();
      expect(observed[0].headers['x-fixture-request-hop']).toBeUndefined();
      expect(observed[0].headers['content-length']).toBe(String(Buffer.byteLength(requestBody)));
      expect(proxy.forwarded).toHaveLength(1);
      expect(proxy.forwarded[0].target).toBe(
        'https://daily-cloudcode-pa.googleapis.com/v1internal:loadCodeAssist?fixture=1',
      );
      expect(proxy.forwarded[0].headers.connection).toBeUndefined();
    },
  );
});
