/** Real Node processes and local HTTP fixtures; no provider account or IDE install required. */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { createHash, randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { JSDOM } from 'jsdom';
import { serviceCommand } from '../../scripts/desktop-service.mjs';
import { serializeProviderConfig, type ProviderConfig } from '../providerConfig';

vi.setConfig({ hookTimeout: 20000, testTimeout: 20000 });
const directories: string[] = [];
const servers: http.Server[] = [];
function directory() {
  const result = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-owned-service-'));
  directories.push(result); return result;
}
async function listen(server: http.Server) {
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return (server.address() as AddressInfo).port;
}
async function unusedPort() {
  const server = http.createServer();
  const port = await listen(server);
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}
function request(port: number, url: string, options: { method?: string; body?: string; headers?: Record<string, string> } = {}) {
  return new Promise<{ status: number; text: string; headers: http.IncomingHttpHeaders }>((resolve, reject) => {
    const req = http.request({ hostname: '127.0.0.1', port, path: url, method: options.method || 'GET', headers: options.headers, timeout: 5000 }, (res) => {
      let text = ''; res.setEncoding('utf8'); res.on('data', (chunk) => text += chunk);
      res.on('end', () => resolve({ status: res.statusCode!, text, headers: res.headers }));
      res.on('error', reject);
    });
    req.on('error', reject); req.on('timeout', () => req.destroy(new Error('Request timed out')));
    req.end(options.body);
  });
}

type ProviderChange = { revision: string; status: 'current' | 'stale' };
async function providerEvents(endpoint: string, token: string) {
  const abort = new AbortController();
  const response = await fetch(`${endpoint}/_addon/events`, { headers: {
    Authorization: `Bearer ${token}`, Accept: 'text/event-stream', Origin: endpoint,
  }, signal: abort.signal });
  if (response.status !== 200) {
    const body = await response.text();
    throw new Error(`Event stream returned ${response.status}: ${body}`);
  }
  expect(response.headers.get('content-type')).toContain('text/event-stream');
  expect(response.headers.get('cache-control')).toContain('no-store');
  const reader = response.body!.getReader(), decoder = new TextDecoder();
  const events: { name: string; data: ProviderChange }[] = [];
  let error: unknown, ended = false;
  const finished = (async () => {
    let buffer = '';
    try {
      for (;;) {
        const part = await reader.read();
        if (part.done) break;
        buffer += decoder.decode(part.value, { stream: true });
        let boundary: number;
        while ((boundary = buffer.indexOf('\n\n')) >= 0) {
          const frame = buffer.slice(0, boundary); buffer = buffer.slice(boundary + 2);
          const name = /^event: (.+)$/m.exec(frame)?.[1], data = /^data: (.+)$/m.exec(frame)?.[1];
          if (name && data) events.push({ name, data: JSON.parse(data) });
        }
      }
    } catch (failure) { if (!abort.signal.aborted) error = failure; }
    finally { ended = true; reader.releaseLock(); }
  })();
  return { events, abort, finished, get error() { return error; }, get ended() { return ended; },
    async close() { abort.abort(); await finished; } };
}


describe('owned Node proxy and management HTTP', () => {
  let options: { command: string; port: number; dataDirectory: string; open: boolean };
  let endpoint: string;
  let token: string;
  let pid: number;
  let upstreamPort: number;
  const upstreamCalls: { body: unknown; authorization?: string; path?: string }[] = [];
  const apiKey = 'integration-key-never-return-in-ui';
  beforeAll(async () => {
    const server = http.createServer(async (req, res) => {
      let body = ''; for await (const chunk of req) body += chunk;
      upstreamCalls.push({ body: body ? JSON.parse(body) : null, authorization: req.headers.authorization, path: req.url });
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ id: 'chatcmpl-fixture', object: 'chat.completion', model: 'local-fixture', choices: [{ index: 0, message: { role: 'assistant', content: 'Hello from the real local fixture' }, finish_reason: 'stop' }], usage: { prompt_tokens: 3, completion_tokens: 8, total_tokens: 11 } }));
    });
    upstreamPort = await listen(server);
    options = { command: 'start', port: await unusedPort(), dataDirectory: directory(), open: false };
    const started = await serviceCommand(options);
    expect(started.status).toBe('running'); endpoint = started.endpoint; pid = started.pid;
    token = new URLSearchParams(new URL(started.managementUrl).hash.slice(1)).get('token')!;
    expect(token).toMatch(/^[a-f0-9]{64}$/);
  });
  afterAll(async () => {
    try { if (options) await serviceCommand({ ...options, command: 'stop' }); }
    finally {
      for (const server of servers.splice(0)) await new Promise<void>((resolve) => { server.close(() => resolve()); server.closeAllConnections(); });
      for (const root of directories.splice(0)) {
        expect(path.dirname(path.resolve(root))).toBe(path.resolve(os.tmpdir()));
        expect(path.basename(root)).toMatch(/^agy-owned-service-/);
        fs.rmSync(root, { recursive: true, force: true });
      }
    }
  });
  const rpc = async (channel: string, args: unknown[] = []) => {
    const result = await request(options.port, '/_addon/rpc', { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Origin: endpoint }, body: JSON.stringify({ channel, args }) });
    expect(result.status).toBe(200); return JSON.parse(result.text);
  };
  it('starts idempotently and reports only the authenticated owned instance', async () => {
    const second = await serviceCommand(options);
    expect(second.pid).toBe(pid);
    const status = await serviceCommand({ ...options, command: 'status' });
    expect(status).toMatchObject({ status: 'running', port: options.port, pid });
    expect(status).not.toHaveProperty('managementUrl');
    await expect(serviceCommand({ ...options, port: await unusedPort() })).rejects.toThrow('already uses port');
    const health = await request(options.port, '/_addon/health', { headers: { Authorization: `Bearer ${token}` } });
    expect(JSON.parse(health.text)).toMatchObject({ service: 'antigravity-model-proxy', port: options.port, pid });
  });
  it('serves a browser manager with restrictive headers and no embedded credentials', async () => {
    const html = await request(options.port, '/_addon/');
    expect(html.status).toBe(200);
    expect(html.text).toContain('Antigravity Model Manager');
    expect(html.text).not.toContain(token);
    expect(html.headers['content-security-policy']).toContain("frame-ancestors 'none'");
    expect(html.headers['referrer-policy']).toBe('no-referrer');
    const script = await request(options.port, '/_addon/app.js');
    expect(script.status).toBe(200);
    expect(script.text).toContain('sessionStorage');
    expect(script.text).toContain('history.replaceState');
    expect(script.text).not.toContain(token);
  });
  it('runs the actual browser bridge and mounts the model manager using authenticated HTTP', async () => {
    const html = await request(options.port, '/_addon/');
    const script = await request(options.port, '/_addon/app.js');
    const dom = new JSDOM(html.text, { url: `${endpoint}/_addon/#token=${token}`, runScripts: 'outside-only' });
    const observed: string[] = [];
    dom.window.fetch = async (input: string, init: RequestInit) => {
      observed.push(String(input));
      return fetch(new URL(String(input), endpoint), { ...init, headers: { ...init?.headers, Origin: endpoint } });
    };
    try {
      dom.window.eval(script.text);
      dom.window.dispatchEvent(new dom.window.Event('DOMContentLoaded'));
      await vi.waitFor(() => expect(dom.window.document.querySelector('#agy-provider-manager-host')).not.toBeNull());
      await vi.waitFor(() => expect(observed).toContain('/_addon/rpc'));
      expect(dom.window.location.hash).toBe('');
      expect(dom.window.sessionStorage.getItem('antigravity-addon-token')).toBe(token);
      await vi.waitFor(() => expect(dom.window.document.body.textContent).toContain('生成旧配置迁移预览'));
      const preview = Array.from(dom.window.document.querySelectorAll('button')).find(button => button.textContent === '生成旧配置迁移预览')!;
      preview.click();
      await vi.waitFor(() => expect(dom.window.document.querySelector('.pm-preview')).not.toBeNull());
      expect(dom.window.document.querySelector('#agy-modal-overlay')).toBeNull();
      expect(fs.existsSync(path.join(options.dataDirectory, 'providers.yaml'))).toBe(false);
    } finally {
      dom.window.dispatchEvent(new dom.window.Event('pagehide'));
      dom.window.close();
    }
  });
  const post = (route: string, body: unknown, headers: Record<string, string> = {}) =>
    request(options.port, route, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: endpoint, ...headers }, body: JSON.stringify(body) });
  it('exchanges a single-use sign-in code for the management token', async () => {
    expect((await post('/_addon/handoff', {})).status).toBe(401);
    const issued = await post('/_addon/handoff', {}, { Authorization: `Bearer ${token}` });
    expect(issued.status).toBe(200);
    const { code } = JSON.parse(issued.text);
    expect(code).toMatch(/^[a-f0-9]{64}$/);
    expect(code).not.toBe(token);
    for (const wrong of ['0'.repeat(64), '', code.slice(1), 7]) {
      const refused = await post('/_addon/redeem', { code: wrong });
      expect(refused.status).toBe(401);
      expect(refused.text).not.toContain(token);
    }
    const redeemed = await post('/_addon/redeem', { code });
    expect(redeemed.status).toBe(200);
    expect(JSON.parse(redeemed.text)).toEqual({ token });
    expect((await post('/_addon/redeem', { code })).status).toBe(401);
  });
  it('opens the browser manager with a sign-in code, never the token, and the page signs itself in', async () => {
    const opened: string[] = [];
    const started = await serviceCommand({ ...options, open: true }, { openBrowser: async (url: string) => void opened.push(url) });
    expect(started).toMatchObject({ status: 'running', port: options.port, pid });
    expect(started).not.toHaveProperty('managementUrl');
    expect(opened).toHaveLength(1);
    expect(opened[0]).toMatch(new RegExp(`^${endpoint}/_addon/#code=[a-f0-9]{64}$`));
    expect(opened[0]).not.toContain(token);

    const html = await request(options.port, '/_addon/');
    const script = await request(options.port, '/_addon/app.js');
    const dom = new JSDOM(html.text, { url: opened[0], runScripts: 'outside-only' });
    const observed: string[] = [];
    dom.window.fetch = async (input: string, init: RequestInit) => {
      observed.push(String(input));
      return fetch(new URL(String(input), endpoint), { ...init, headers: { ...init?.headers, Origin: endpoint } });
    };
    try {
      dom.window.eval(script.text);
      dom.window.dispatchEvent(new dom.window.Event('DOMContentLoaded'));
      expect(dom.window.location.hash).toBe('');
      await vi.waitFor(() => expect(dom.window.sessionStorage.getItem('antigravity-addon-token')).toBe(token));
      await vi.waitFor(() => expect(dom.window.document.body.textContent).toContain('生成旧配置迁移预览'));
      expect(observed.indexOf('/_addon/redeem')).toBe(0);
      expect(observed).toContain('/_addon/rpc');
    } finally {
      dom.window.dispatchEvent(new dom.window.Event('pagehide'));
      dom.window.close();
    }
  });
  it('requires the management token for every action and health/stop operation', async () => {
    for (const route of ['/_addon/health', '/_addon/rpc', '/_addon/stop', '/_addon/delegation/models', '/_addon/delegation/run']) {
      const response = await request(options.port, route, { method: route.endsWith('health') ? 'GET' : 'POST', headers: { Authorization: 'Bearer invalid', 'Content-Type': 'application/json' }, body: route.endsWith('health') ? undefined : '{}' });
      expect(response.status).toBe(401);
      expect(response.text).not.toContain(token);
    }
    expect((await serviceCommand({ ...options, command: 'status' })).status).toBe('running');
  });
  it('blocks foreign origins and DNS rebound hosts before management or generation', async () => {
    const count = upstreamCalls.length;
    for (const headers of [{ Origin: 'https://attacker.test' }, { Host: 'attacker.test' }, { Origin: 'null' }]) {
      for (const route of ['/_addon/', '/_addon/rpc', '/v1beta/models/local-fixture:generateContent']) {
        const response = await request(options.port, route, { method: 'POST', headers: { ...headers, Authorization: `Bearer ${token}`, 'Content-Type': 'text/plain' }, body: '{"contents":[{"role":"user","parts":[{"text":"bad"}]}]}' });
        expect(response.status).toBe(403);
      }
    }
    expect(upstreamCalls).toHaveLength(count);
  });
  it('accepts localhost at the actual service port without weakening management authentication', async () => {
    const headers = { Host: `localhost:${options.port}`, Origin: `http://localhost:${options.port}` };
    expect((await request(options.port, '/_addon/', { headers })).status).toBe(200);
    expect((await request(options.port, '/_addon/health', { headers })).status).toBe(401);
    expect((await request(options.port, '/_addon/health', { headers: { ...headers, Authorization: `Bearer ${token}` } })).status).toBe(200);
    expect((await request(options.port, '/health', { headers: { Host: `localhost:${options.port + 1}` } })).status).toBe(403);
  });
  it('validates management JSON, route, media type and action names', async () => {
    const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
    expect((await request(options.port, '/_addon/rpc', { method: 'POST', headers, body: '{bad}' })).status).toBe(400);
    expect((await request(options.port, '/_addon/rpc', { method: 'POST', headers, body: JSON.stringify({ channel: 'constructor', args: [] }) })).status).toBe(400);
    expect((await request(options.port, '/_addon/rpc', { method: 'POST', headers, body: JSON.stringify({ channel: 'storage:get-custom-models', args: Array(11).fill(null) }) })).status).toBe(400);
    expect((await request(options.port, '/_addon/rpc', { method: 'POST', headers: { ...headers, 'Content-Type': 'text/plain' }, body: '{}' })).status).toBe(415);
    expect((await request(options.port, '/_addon/rpc', { headers })).status).toBe(404);
  });
  it('saves encrypted models through HTTP and masks credentials in list/export', async () => {
    const model = { name: 'models/local-fixture', displayName: 'Local fixture', provider: 'openai', apiFormat: 'openai', apiUrl: `http://127.0.0.1:${upstreamPort}/v1`, apiKey, externalModelName: 'local-fixture', maxRetries: 0, timeout: 2000 };
    expect(await rpc('storage:save-custom-model', [model])).toEqual({ success: true });
    const list = await rpc('storage:get-custom-models');
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ name: model.name, externalModelName: model.externalModelName });
    expect(JSON.stringify(list)).not.toContain(apiKey);
    const saved = fs.readFileSync(path.join(options.dataDirectory, 'custom_models.json'), 'utf8');
    expect(saved).toContain('local-gcm:');
    expect(saved).not.toContain(apiKey);
    expect(fs.readFileSync(path.join(options.dataDirectory, '.model-credentials-key'))).toHaveLength(32);
    const exported = await rpc('storage:export-custom-models');
    expect(exported.models[0]).not.toHaveProperty('apiKey');
    expect(JSON.stringify(exported)).not.toContain(apiKey);
  });
  it('delegates through the authenticated service using its decrypted saved model', async () => {
    const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
    const listed = await request(options.port, '/_addon/delegation/models', { headers });
    expect(listed.status).toBe(200);
    expect(JSON.parse(listed.text)).toMatchObject({ mode: 'text-only', models: [{ name: 'models/local-fixture' }] });
    expect(listed.text).not.toContain(apiKey);
    expect(listed.text).not.toContain('apiUrl');
    const result = await request(options.port, '/_addon/delegation/run', { method: 'POST', headers, body: JSON.stringify({ model: 'models/local-fixture', prompt: 'Summarize this independent task' }) });
    expect(result.status).toBe(200);
    expect(result.text).toContain('Hello from the real local fixture');
    expect(result.text).not.toContain(apiKey);
    expect(upstreamCalls.at(-1)).toMatchObject({ authorization: `Bearer ${apiKey}`, path: '/v1/chat/completions', body: { model: 'local-fixture', stream: false } });
    expect(upstreamCalls.at(-1)!.body).not.toHaveProperty('tools');
  });
  it('routes a native generateContent request to the configured provider with its decrypted key', async () => {
    const response = await request(options.port, '/v1beta/models/local-fixture:generateContent', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ contents: [{ role: 'user', parts: [{ text: 'Hello native IDE request' }] }] }) });
    expect(response.status).toBe(200);
    expect(response.text).toContain('Hello from the real local fixture');
    expect(response.text).not.toContain(apiKey);
    expect(upstreamCalls.at(-1)).toMatchObject({ authorization: `Bearer ${apiKey}`, path: '/v1/chat/completions', body: { model: 'local-fixture', messages: [{ role: 'user', content: 'Hello native IDE request' }] } });
  });
  it('refuses to replace an unrelated listener or stop it using stale state', async () => {
    let stopRequests = 0;
    const foreign = http.createServer((req, res) => { if (req.url === '/_addon/stop') stopRequests++; res.setHeader('Content-Type', 'application/json'); res.end('{"status":"ok"}'); });
    const port = await listen(foreign);
    const dataDirectory = directory();
    fs.mkdirSync(path.join(dataDirectory, '.ide-proxy'));
    fs.writeFileSync(path.join(dataDirectory, '.ide-proxy/state.json'), JSON.stringify({ version: 1, token: 'a'.repeat(64), instance: randomUUID(), port, pid: process.pid }));
    const foreignOptions = { ...options, port, dataDirectory };
    expect((await serviceCommand({ ...foreignOptions, command: 'status' })).status).toBe('stopped');
    await expect(serviceCommand({ ...foreignOptions, command: 'stop' })).rejects.toThrow(/still alive|still running|could not be verified/);
    expect(stopRequests).toBe(0);
    await expect(serviceCommand(foreignOptions)).rejects.toThrow(/exited|occupied|EADDRINUSE/);
    expect((await request(port, '/still-here')).status).toBe(200);
    expect(stopRequests).toBe(0);
  });
  it('does not report stopped while an unresponsive recorded process or run lock is alive', async () => {
    const dataDirectory = directory();
    const serviceDirectory = path.join(dataDirectory, '.ide-proxy');
    fs.mkdirSync(serviceDirectory);
    const state = { version: 1, token: 'b'.repeat(64), instance: randomUUID(), port: await unusedPort(), pid: process.pid };
    const stoppedOptions = { ...options, command: 'stop', port: state.port, dataDirectory };
    fs.writeFileSync(path.join(serviceDirectory, 'state.json'), JSON.stringify(state));
    await expect(serviceCommand(stoppedOptions)).rejects.toThrow(/still alive|still running|could not be verified/);
    expect(fs.readFileSync(path.join(serviceDirectory, 'state.json'), 'utf8')).toBe(JSON.stringify(state));
    fs.unlinkSync(path.join(serviceDirectory, 'state.json'));
    fs.writeFileSync(path.join(serviceDirectory, 'run.lock'), String(process.pid));
    await expect(serviceCommand(stoppedOptions)).rejects.toThrow(/still alive|still running|could not be verified/);
    expect(fs.readFileSync(path.join(serviceDirectory, 'run.lock'), 'utf8')).toBe(String(process.pid));
    const cli = fileURLToPath(new URL('../../scripts/desktop-service.mjs', import.meta.url));
    await expect(promisify(execFile)(process.execPath, [cli, 'stop', '--data-dir', dataDirectory], { windowsHide: true, timeout: 5000 }))
      .rejects.toMatchObject({ code: 1, stdout: '', stderr: expect.stringContaining('shutdown could not be verified') });
  });
  it('still treats absent and dead service records as stopped without deleting them', async () => {
    const dataDirectory = directory();
    const serviceDirectory = path.join(dataDirectory, '.ide-proxy');
    const stoppedOptions = { ...options, command: 'stop', port: await unusedPort(), dataDirectory };
    expect((await serviceCommand(stoppedOptions)).status).toBe('stopped');
    // A completed child supplies a real stale PID; no signal is sent to it beyond the liveness probe.
    const exited = await promisify(execFile)(process.execPath, ['-e', 'process.stdout.write(String(process.pid))'], { windowsHide: true });
    const deadPid = Number(exited.stdout);
    expect(() => process.kill(deadPid, 0)).toThrow();
    let foreignRequests = 0;
    stoppedOptions.port = await listen(http.createServer((_req, res) => { foreignRequests++; res.end('{}'); }));
    fs.mkdirSync(serviceDirectory);
    const state = JSON.stringify({ version: 1, token: 'c'.repeat(64), instance: randomUUID(), port: stoppedOptions.port, pid: deadPid });
    fs.writeFileSync(path.join(serviceDirectory, 'state.json'), state);
    fs.writeFileSync(path.join(serviceDirectory, 'run.lock'), String(deadPid));
    expect((await serviceCommand(stoppedOptions)).status).toBe('stopped');
    expect(fs.readFileSync(path.join(serviceDirectory, 'state.json'), 'utf8')).toBe(state);
    expect(fs.readFileSync(path.join(serviceDirectory, 'run.lock'), 'utf8')).toBe(String(deadPid));
    expect(foreignRequests).toBe(0);
  });
  it('refuses malformed run locks instead of declaring an unverified service stopped', async () => {
    const dataDirectory = directory();
    const serviceDirectory = path.join(dataDirectory, '.ide-proxy');
    fs.mkdirSync(serviceDirectory);
    fs.writeFileSync(path.join(serviceDirectory, 'run.lock'), 'invalid-owner');
    await expect(serviceCommand({ ...options, command: 'stop', dataDirectory })).rejects.toThrow('Invalid service lock');
    expect(fs.readFileSync(path.join(serviceDirectory, 'run.lock'), 'utf8')).toBe('invalid-owner');
  });
  it('does not declare shutdown complete when an authenticated owner removes its records but remains alive', async () => {
    const dataDirectory = directory();
    const serviceDirectory = path.join(dataDirectory, '.ide-proxy');
    fs.mkdirSync(serviceDirectory);
    let stopRequests = 0;
    const server = http.createServer((req, res) => {
      if (req.headers.authorization !== `Bearer ${state.token}`) { res.writeHead(401).end(); return; }
      res.setHeader('Content-Type', 'application/json');
      if (req.url === '/_addon/health') {
        res.end(JSON.stringify({ service: 'antigravity-model-proxy', instance: state.instance, pid: state.pid, port: state.port }));
      } else if (req.url === '/_addon/stop' && req.method === 'POST') {
        stopRequests++;
        fs.unlinkSync(path.join(serviceDirectory, 'state.json'));
        fs.unlinkSync(path.join(serviceDirectory, 'run.lock'));
        res.end('{"success":true}');
        // A faulty owner acknowledges shutdown and cleans its records before exiting.
        // This fixture deliberately stays alive and listening.
      } else res.writeHead(404).end();
    });
    const state = { version: 1, token: 'd'.repeat(64), instance: randomUUID(), port: await listen(server), pid: process.pid };
    fs.writeFileSync(path.join(serviceDirectory, 'state.json'), JSON.stringify(state));
    fs.writeFileSync(path.join(serviceDirectory, 'run.lock'), String(state.pid));
    await expect(serviceCommand({ ...options, command: 'stop', dataDirectory })).rejects.toThrow('Shutdown is still pending');
    expect(stopRequests).toBe(1);
    expect(server.listening).toBe(true);
    expect(fs.existsSync(path.join(serviceDirectory, 'state.json'))).toBe(false);
    expect(fs.existsSync(path.join(serviceDirectory, 'run.lock'))).toBe(false);
  });
  it('rejects a second direct run for the same data directory even on a different free port', async () => {
    const cli = fileURLToPath(new URL('../../scripts/desktop-service.mjs', import.meta.url));
    const before = fs.readFileSync(path.join(options.dataDirectory, '.ide-proxy/state.json'));
    await expect(promisify(execFile)(process.execPath, [cli, 'run', '--port', String(await unusedPort()), '--data-dir', options.dataDirectory], { windowsHide: true, timeout: 5000 })).rejects.toThrow(/already|progress/);
    expect(fs.readFileSync(path.join(options.dataDirectory, '.ide-proxy/state.json'))).toEqual(before);
    expect((await serviceCommand({ ...options, command: 'status' })).pid).toBe(pid);
  });
  it('bounds shutdown with an incomplete authenticated RPC body and permits immediate restart', async () => {
    const partial = http.request({ hostname: '127.0.0.1', port: options.port, path: '/_addon/rpc', method: 'POST', agent: false,
      headers: { Authorization: `Bearer ${token}`, Origin: endpoint, 'Content-Type': 'application/json', 'Content-Length': '50000' } });
    partial.on('error', () => {});
    try {
      await new Promise<void>((resolve, reject) => {
        partial.once('error', reject);
        partial.on('socket', (socket) => { if (socket.connecting) socket.once('connect', () => resolve()); else resolve(); });
        partial.write('{"channel":"storage:get-custom-models",');
      });
      // The body deliberately stays open after headers and an incomplete JSON prefix.
      await new Promise(resolve => setTimeout(resolve, 75));
      const start = Date.now();
      expect((await serviceCommand({ ...options, command: 'stop' })).status).toBe('stopped');
      expect(Date.now() - start).toBeLessThan(7500);
      const restarted = await serviceCommand(options);
      expect(restarted.status).toBe('running');
      expect(restarted.pid).not.toBe(pid);
      pid = restarted.pid;
      token = new URLSearchParams(new URL(restarted.managementUrl).hash.slice(1)).get('token')!;
      expect((await serviceCommand({ ...options, command: 'status' })).pid).toBe(pid);
      expect(await rpc('storage:get-custom-models')).toHaveLength(1);
    } finally { partial.destroy(); }
  });
  it('authenticates event fetches, rejects URL tokens and foreign origins, and refuses incomplete GET bodies', async () => {
    const headers = { Authorization: `Bearer ${token}`, Accept: 'text/event-stream', Origin: endpoint };
    for (const authorization of [undefined, 'Bearer invalid']) {
      const response = await fetch(`${endpoint}/_addon/events`, { headers: {
        Accept: 'text/event-stream', ...(authorization ? { Authorization: authorization } : {}),
      } });
      expect(response.status).toBe(401); expect(await response.text()).not.toContain(token);
    }
    for (const origin of ['https://attacker.test', 'null']) {
      const response = await fetch(`${endpoint}/_addon/events`, { headers: { ...headers, Origin: origin } });
      expect(response.status).toBe(403); expect(await response.text()).not.toContain(token);
    }
    for (const supplied of [{ Accept: 'text/event-stream' }, headers]) {
      const response = await fetch(`${endpoint}/_addon/events?token=${token}`, { headers: supplied });
      expect(response.status).toBe(supplied === headers ? 404 : 401);
      expect(await response.text()).not.toContain(token);
    }
    const wrongAccept = await fetch(`${endpoint}/_addon/events`, { headers: { ...headers, Accept: 'application/json' } });
    expect(wrongAccept.status).toBe(406); await wrongAccept.body?.cancel();
    const incomplete = await request(options.port, '/_addon/events', { headers: {
      ...headers, 'Content-Length': '50000',
    }, body: 'x' });
    expect(incomplete.status).toBe(400); expect(incomplete.headers.connection).toBe('close');
    expect((await serviceCommand({ ...options, command: 'status' })).status).toBe('running');
  });
  const providerId = '10000000-0000-4000-8000-000000000001';
  const secondProviderId = '10000000-0000-4000-8000-000000000002';
  const providerFixture = (displayName = 'Watched provider'): ProviderConfig => ({
    schemaVersion: 1, providers: { watched: { recordId: providerId, displayName,
      baseURL: `http://127.0.0.1:${upstreamPort}/v1`, api: 'openai-completions',
      models: [{ recordId: '20000000-0000-4000-8000-000000000001', id: 'watched-model', reasoningEfforts: false }],
    } }, routing: { defaultTarget: 'origin', rules: [] },
  });
  const writeProviders = (config: ProviderConfig) => {
    const yaml = serializeProviderConfig(config);
    fs.writeFileSync(path.join(options.dataDirectory, 'providers.yaml'), yaml, 'utf8');
    return createHash('sha256').update(yaml).digest('hex');
  };
  it('notifies two Bearer fetch readers on valid, stale and recovered YAML while retaining the last valid config', async () => {
    const clients = await Promise.all([providerEvents(endpoint, token), providerEvents(endpoint, token)]);
    const hasChange = (change: ProviderChange) => {
      for (const client of clients) expect(client.events).toContainEqual({ name: 'storage:providers-changed', data: change });
    };
    try {
      writeProviders(providerFixture());
      const initial = await rpc('storage:providers-get');
      expect(initial.status).toBe('current');
      await vi.waitFor(() => hasChange({ revision: initial.revision, status: 'current' }), { timeout: 5000 });
      const updated = providerFixture('Externally updated provider');
      const revision = writeProviders(updated);
      // No RPC reload until the watcher has delivered to both live HTTP connections.
      await vi.waitFor(() => hasChange({ revision, status: 'current' }), { timeout: 5000 });
      const valid = await rpc('storage:providers-get');
      expect(valid.config.providers.watched.displayName).toBe('Externally updated provider');
      expect(valid.revision).toBe(revision);
      fs.writeFileSync(path.join(options.dataDirectory, 'providers.yaml'), 'secret: [SSE-PRIVATE-SOURCE\n  broken:', 'utf8');
      await vi.waitFor(() => hasChange({ revision, status: 'stale' }), { timeout: 5000 });
      const stale = await rpc('storage:providers-get');
      expect(stale.status).toBe('stale'); expect(stale.revision).toBe(revision); expect(stale.config).toEqual(valid.config);
      expect(stale.error).not.toContain('SSE-PRIVATE-SOURCE');
      const beforeRecovery = clients.map(client => client.events.length);
      expect(writeProviders(updated)).toBe(revision);
      await vi.waitFor(() => clients.forEach((client, index) =>
        expect(client.events.slice(beforeRecovery[index])).toContainEqual({
          name: 'storage:providers-changed', data: { revision, status: 'current' },
        })), { timeout: 5000 });
      expect(await rpc('storage:providers-get')).toMatchObject({ status: 'current', revision, config: valid.config });
      for (const client of clients) {
        expect(client.error).toBeUndefined();
        for (const event of client.events) {
          expect(event.name).toBe('storage:providers-changed');
          expect(Object.keys(event.data).sort()).toEqual(['revision', 'status']);
          expect(event.data.revision).toMatch(/^[a-f0-9]{64}$/);
          expect(['current', 'stale']).toContain(event.data.status);
          expect(JSON.stringify(event)).not.toMatch(/SSE-PRIVATE-SOURCE|baseURL|apiKey|watched-model/);
          expect(JSON.stringify(event)).not.toContain(token);
        }
      }
    } finally { await Promise.all(clients.map(client => client.close())); }
  });
  it('releases disconnected event clients so the bounded connection slots can be reused', async () => {
    const clients: Awaited<ReturnType<typeof providerEvents>>[] = [];
    try {
      for (let index = 0; index < 8; index++) clients.push(await providerEvents(endpoint, token));
      const full = await fetch(`${endpoint}/_addon/events`, { headers: { Authorization: `Bearer ${token}`, Accept: 'text/event-stream' } });
      expect(full.status).toBe(429); await full.body?.cancel();
      await clients[0].close(); expect(clients[0].ended).toBe(true);
      await vi.waitFor(async () => { clients.push(await providerEvents(endpoint, token)); }, { timeout: 5000 });
      const revision = writeProviders(providerFixture('After client disconnect'));
      await vi.waitFor(() => {
        for (const client of clients.slice(1)) expect(client.events).toContainEqual({ name: 'storage:providers-changed', data: { revision, status: 'current' } });
      }, { timeout: 5000 });
      expect(clients[0].events).toEqual([]);
    } finally { await Promise.all(clients.map(client => client.close())); }
  });
  const browserClient = async (settings = true, sessionToken = token) => {
    const html = await request(options.port, '/_addon/'), script = await request(options.port, '/_addon/app.js');
    const dom = new JSDOM(settings ? html.text : '<p id="connection-status"></p>', {
      url: `${endpoint}/_addon/#token=${sessionToken}`, runScripts: 'outside-only',
    });
    const calls: { route: string; channel?: string; signal?: AbortSignal | null; status?: number; error?: string }[] = [];
    Object.assign(dom.window, { TextDecoder, TextEncoder, ReadableStream, AbortController, AbortSignal });
    dom.window.fetch = async (input: string, init?: RequestInit) => {
      const call = { route: String(input), channel: init?.body ? JSON.parse(String(init.body)).channel : undefined,
        signal: init?.signal, status: undefined as number | undefined, error: undefined as string | undefined };
      calls.push(call);
      try {
        const headers = new Headers(init?.headers); headers.set('Origin', endpoint);
        const response = await fetch(new URL(String(input), endpoint), { ...init, headers });
        call.status = response.status; return response;
      } catch (failure) { call.error = String(failure); throw failure; }
    };
    const bridge = dom.window.eval(`${script.text}\nbridge;`);
    const on = vi.spyOn(bridge, 'on'), removeListener = vi.spyOn(bridge, 'removeListener');
    dom.window.dispatchEvent(new dom.window.Event('DOMContentLoaded'));
    if (!settings) {
      await vi.waitFor(() => expect(on).toHaveBeenCalledWith('storage:providers-changed', expect.any(Function)));
      for (const [channel, listener] of on.mock.calls) bridge.removeListener(channel, listener);
      calls.splice(0);
    }
    const field = (name: string) => dom.window.document.querySelector(`[data-field="${name}"]`) as HTMLInputElement;
    const set = (name: string, value: string) => {
      const control = field(name); expect(control).not.toBeNull(); control.value = value;
      control.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    };
    return { dom, bridge, on, removeListener, calls, field, set,
      events: () => calls.filter(call => call.route === '/_addon/events'),
      reads: () => calls.filter(call => call.channel === 'storage:providers-get').length,
      close() { dom.window.dispatchEvent(new dom.window.Event('pagehide')); on.mockRestore(); removeListener.mockRestore(); dom.window.close(); },
    };
  };
  it('reloads two real JSDOM managers through the event bridge without dropping dirty or private drafts', async () => {
    const clients: Awaited<ReturnType<typeof browserClient>>[] = [];
    writeProviders(providerFixture('Before browser change'));
    try {
      clients.push(await browserClient(), await browserClient());
      // Saved providers start collapsed; these clients read and edit the provider form.
      for (const client of clients) {
        await vi.waitFor(() => expect(client.dom.window.document.querySelector('[data-action^="edit-provider-"]')).not.toBeNull());
        client.dom.window.document.querySelector<HTMLButtonElement>('[data-action^="edit-provider-"]')!.click();
      }
      await vi.waitFor(() => {
        for (const client of clients) {
          expect(client.field('provider-display-name')?.value).toBe('Before browser change');
          expect(client.events().map(({ status, error }) => ({ status, error }))).toEqual([{ status: 200, error: undefined }]);
          expect(client.on).toHaveBeenCalledWith('storage:providers-changed', expect.any(Function));
        }
      }, { timeout: 5000 });
      const hosts = clients.map(client => client.dom.window.document.querySelector('#agy-provider-manager-host'));
      clients[0].set('provider-display-name', 'Unsaved browser name');
      clients[0].set('provider-api-key', 'unsaved-private-key');
      const reads = clients.map(client => client.reads());
      const updated = providerFixture('Saved by another client');
      updated.providers.secondary = { recordId: secondProviderId, displayName: 'External second provider',
        baseURL: `http://127.0.0.1:${upstreamPort}/v1`, api: 'openai-completions', models: [] };
      writeProviders(updated);
      await vi.waitFor(() => {
        clients.forEach((client, index) => {
          expect(client.reads()).toBeGreaterThan(reads[index]);
          expect(client.dom.window.document.querySelector(`[data-action="edit-provider-${secondProviderId}"]`)).not.toBeNull();
          expect(client.dom.window.document.querySelector('#agy-provider-manager-host')).toBe(hosts[index]);
        });
        expect(clients[1].field('provider-display-name').value).toBe('Saved by another client');
      }, { timeout: 5000 });
      expect(clients[0].field('provider-display-name').value).toBe('Unsaved browser name');
      expect(clients[0].field('provider-api-key').value).toBe('unsaved-private-key');
      expect(clients[0].dom.window.document.querySelector('[data-draft-status]')?.textContent).toContain('未保存');
      expect(fs.readFileSync(path.join(options.dataDirectory, 'providers.yaml'), 'utf8')).not.toContain('Unsaved browser name');
      expect(fs.existsSync(path.join(options.dataDirectory, 'provider_credentials.json'))).toBe(false);
      for (const client of clients) {
        const subscribed = client.on.mock.calls.find(([channel]) => channel === 'storage:providers-changed')![1];
        client.dom.window.dispatchEvent(new client.dom.window.Event('pagehide'));
        expect(client.removeListener).toHaveBeenCalledWith('storage:providers-changed', subscribed);
        expect(client.events()[0].signal?.aborted).toBe(true);
      }
      const afterClose = clients.map(client => client.reads());
      writeProviders(providerFixture('After pagehide'));
      await new Promise(resolve => setTimeout(resolve, 400));
      clients.forEach((client, index) => {
        expect(client.reads()).toBe(afterClose[index]); expect(client.events()).toHaveLength(1);
      });
    } finally { clients.forEach(client => client.close()); }
  });
  it('gates browser streams on the supported listeners, backs off real HTTP rejections and aborts on remove/pagehide', async () => {
    const client = await browserClient(false);
    client.dom.window.sessionStorage.setItem('antigravity-addon-token', 'invalid');
    const retry = vi.spyOn(client.dom.window, 'setTimeout');
    const listener = vi.fn(), second = vi.fn();
    try {
      expect(client.bridge.on('unsupported:event', listener)).toBe(client.bridge);
      await Promise.resolve(); expect(client.events()).toEqual([]);
      expect(client.bridge.on('storage:providers-changed', listener)).toBe(client.bridge);
      await vi.waitFor(() => expect(client.events().filter(call => call.status === 401)).toHaveLength(3), { timeout: 3000 });
      expect(retry.mock.calls.filter(([, delay]) => [250, 500, 1000].includes(Number(delay))).map(([, delay]) => delay))
        .toEqual([250, 500, 1000]);
      expect(client.bridge.removeListener('storage:providers-changed', listener)).toBe(client.bridge);
      const rejected = client.events().length;
      await new Promise(resolve => setTimeout(resolve, 1100)); expect(client.events()).toHaveLength(rejected);
      client.dom.window.sessionStorage.setItem('antigravity-addon-token', token);
      client.bridge.on('storage:providers-changed', listener); client.bridge.on('storage:providers-changed', second);
      await vi.waitFor(() => expect(client.events().at(-1)?.status).toBe(200), { timeout: 5000 });
      const stream = client.events().at(-1)!;
      client.bridge.removeListener('storage:providers-changed', listener);
      expect(stream.signal?.aborted).toBe(false);
      const revision = writeProviders(providerFixture('Listener remained subscribed'));
      await vi.waitFor(() => expect(second).toHaveBeenCalledWith(expect.objectContaining({ type: 'storage:providers-changed' }),
        { revision, status: 'current' }), { timeout: 5000 });
      expect(listener).not.toHaveBeenCalled();
      client.bridge.removeListener('storage:providers-changed', second);
      expect(stream.signal?.aborted).toBe(true);
      client.bridge.on('storage:providers-changed', listener);
      await vi.waitFor(() => expect(client.events().at(-1)?.status).toBe(200), { timeout: 5000 });
      const last = client.events().at(-1)!; expect(last).not.toBe(stream);
      client.dom.window.dispatchEvent(new client.dom.window.Event('pagehide'));
      expect(last.signal?.aborted).toBe(true);
      const ended = client.events().length;
      await new Promise(resolve => setTimeout(resolve, 400)); expect(client.events()).toHaveLength(ended);
    } finally { retry.mockRestore(); client.close(); }
  });
  it('stops only its own service and removes its state', async () => {
    const clients = await Promise.all([providerEvents(endpoint, token), providerEvents(endpoint, token)]);
    try {
      expect((await serviceCommand({ ...options, command: 'stop' })).status).toBe('stopped');
      await vi.waitFor(() => clients.forEach(client => {
        expect(client.ended).toBe(true); expect(client.error).toBeUndefined();
      }), { timeout: 5000 });
      await Promise.all(clients.map(client => client.finished));
      expect((await serviceCommand({ ...options, command: 'status' })).status).toBe('stopped');
      expect(fs.existsSync(path.join(options.dataDirectory, '.ide-proxy/state.json'))).toBe(false);
      expect((await request(upstreamPort, '/v1/models')).status).toBe(200);
    } finally { await Promise.all(clients.map(client => client.close())); }
  });
});
