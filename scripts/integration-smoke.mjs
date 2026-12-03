#!/usr/bin/env node
/** Exercise the local desktop proxy against a local mock provider. No live account. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import Module, { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'antigravity-proxy-smoke-'));
const home = path.join(temporary, 'home');
const modelDirectory = path.join(home, '.gemini', 'antigravity');
const providerKey = 'fixture-provider-key';
let proxy;
let calls = 0;
const originalLoad = Module._load;
const provider = http.createServer(async (req, res) => {
  assert.equal(req.headers.authorization, `Bearer ${providerKey}`);
  assert.equal(req.method, 'POST');
  assert.equal(req.url, '/v1/chat/completions');
  const buffers = [];
  for await (const chunk of req) buffers.push(chunk);
  const body = JSON.parse(Buffer.concat(buffers).toString('utf8'));
  assert.equal(body.model, 'mock-model');
  calls++;
  if (body.stream !== true) {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ id: 'local-smoke', choices: [{ index: 0, message: { role: 'assistant', content: 'Local proxy integration works.' }, finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 5, total_tokens: 6 } }));
    return;
  }
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: 'Local proxy integration works.' }, finish_reason: null }] })}\n\n`);
  res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })}\n\n`);
  res.end('data: [DONE]\n\n');
});

async function availablePort() {
  const probe = http.createServer();
  await new Promise(resolve => probe.listen(0, '127.0.0.1', resolve));
  const port = probe.address().port;
  await new Promise(resolve => probe.close(resolve));
  return port;
}

try {
  await new Promise(resolve => provider.listen(0, '127.0.0.1', resolve));
  const logger = { info() {}, warn() {}, error() {}, debug() {} };
  const electron = {
    app: { getPath: () => home, getAppPath: () => temporary },
    safeStorage: {
      isEncryptionAvailable: () => true,
      encryptString: value => Buffer.from(value),
      decryptString: value => value.toString(),
    },
  };
  Module._load = function(id, ...args) {
    if (id === 'electron') return electron;
    if (id === 'electron-log') return logger;
    return originalLoad.call(this, id, ...args);
  };

  const require = createRequire(import.meta.url);
  const { createModelManager } = require(path.join(root, 'dist/modelManagement.js'));
  const codec = require(path.join(root, 'dist/cryptoStore.js'));
  const manager = createModelManager(modelDirectory, codec, async () => {});
  manager.saveModel({
    name: 'models/mock-model',
    provider: 'openai',
    apiFormat: 'openai',
    apiUrl: `http://127.0.0.1:${provider.address().port}/v1`,
    apiKey: providerKey,
    externalModelName: 'mock-model',
    enabled: true,
    maxRetries: 0,
  });

  proxy = require(path.join(root, 'dist/proxy.js'));
  const port = await proxy.startProxy({ port: await availablePort(), dataDirectory: modelDirectory, allowLanguageServerRouting: false });
  const request = { conversationId: 'smoke-conversation', contents: [{ role: 'user', parts: [{ text: 'Hello' }] }] };
  const generated = await fetch(`http://127.0.0.1:${port}/v1internal:generateContent`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'models/mock-model', conversationId: 'smoke-conversation', request }),
    signal: AbortSignal.timeout(10000),
  });
  assert.equal(generated.status, 200, await generated.clone().text());
  const generatedBody = await generated.json();
  assert.match(generatedBody.response.candidates[0].content.parts[0].text, /Local proxy integration works/);

  const streamed = await fetch(`http://127.0.0.1:${port}/v1internal:streamGenerateContent`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'models/mock-model', conversationId: 'smoke-conversation', request }),
    signal: AbortSignal.timeout(10000),
  });
  assert.equal(streamed.status, 200);
  const frames = (await streamed.text()).split('\n').filter(line => line.startsWith('data: ')).map(line => JSON.parse(line.slice(6)));
  assert.ok(frames.some(frame => frame.response?.candidates?.[0]?.content?.parts?.some(part => /Local proxy integration works/.test(part.text))));
  assert.equal(calls, 2);
  const health = await fetch(`http://127.0.0.1:${port}/health`);
  assert.equal(health.status, 200);
  console.log('PASS: saved custom model reaches a local mock provider through proxy JSON, SSE, and health routes.');
} finally {
  await proxy?.stopProxy();
  Module._load = originalLoad;
  provider.closeAllConnections();
  await new Promise(resolve => provider.close(resolve));
  const tempRoot = path.resolve(os.tmpdir());
  const resolvedTemporary = path.resolve(temporary);
  if (path.dirname(resolvedTemporary) !== tempRoot) throw new Error('Refusing to remove a path outside the OS temporary directory');
  fs.rmSync(resolvedTemporary, { recursive: true, force: true });
}
