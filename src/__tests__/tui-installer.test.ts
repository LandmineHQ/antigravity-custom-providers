import { afterEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as asar from '@electron/asar';
import {
  createEmbeddedPayloadArchive,
  verifyEmbeddedPayloadArchive,
  withMaterializedPayload,
} from '../../tui/payload';
import {
  runDiagnostics,
  runInstall,
  runPreflightCheck,
  runUninstall,
} from '../../tui/installer';
import { inspectInstallationPath } from '../../tui/paths';
import { parseTuiArgs } from '../../tui/index';
import { REQUIRED_BUILD_FILES } from '../../scripts/deploy.mjs';
import { parseBuildArgs, renderRunReadme, TARGETS } from '../../scripts/build-tui.mjs';
import { vendorBinary } from './fixtures/native-frontend';

vi.setConfig({ testTimeout: 30000 });

const roots: string[] = [];

function makeTempDir(prefix = 'antigravity-tui-installer-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  roots.push(dir);
  return dir;
}

function put(filename: string, contents: string | Buffer): void {
  fs.mkdirSync(path.dirname(filename), { recursive: true });
  fs.writeFileSync(filename, contents);
}

async function createStandaloneFixture(root: string): Promise<{ resources: string; dist: string; stateHome: string }> {
  const resources = path.join(root, 'App', 'resources');
  const dist = path.join(root, 'dist');
  const stateHome = path.join(root, 'state');
  for (const file of REQUIRED_BUILD_FILES) put(path.join(dist, file), `// compiled ${file}\n`);

  const src = fs.mkdtempSync(path.join(root, 'vendor-'));
  put(path.join(src, 'package.json'), JSON.stringify({ version: '2.0.1', main: 'dist/main.js' }));
  put(
    path.join(src, 'dist/main.js'),
    `const electron_1 = require('electron');\nelectron_1.app.whenReady().then(async () => {});\n`,
  );
  put(path.join(src, 'dist/preload.js'), `const electron_1 = require('electron');\n`);
  put(
    path.join(src, 'dist/languageServer.js'),
    `function startLanguageServer(port, csrf, options = {}) {\n return new Promise((resolve) => {\n  const args = ['--https_server_port', String(port), '--api_server_url', 'https://generativelanguage.googleapis.com', '--cloud_code_endpoint', 'https://daily-cloudcode-pa.googleapis.com'];\n  resolve({ port, args });\n });\n}\n`,
  );
  fs.mkdirSync(resources, { recursive: true });
  await asar.createPackage(src, path.join(resources, 'app.asar'));
  put(
    path.join(resources, 'bin/language_server.exe'),
    vendorBinary('https://daily-cloudcode-pa.googleapis.com'),
  );
  asar.uncache(path.join(resources, 'app.asar'));
  return { resources, dist, stateHome };
}

afterEach(() => {
  asar.uncacheAll();
  for (const dir of roots.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('tui/payload and tui/installer', () => {
  it('builds, verifies, materializes, and cleans up embedded payload archives and rejects tampering', async () => {
    const root = makeTempDir();
    const dist = path.join(root, 'dist');
    for (const file of REQUIRED_BUILD_FILES) put(path.join(dist, file), `// module ${file}\n`);

    const archive = createEmbeddedPayloadArchive({ distDir: dist, addonVersion: '2.0.1' });
    expect(archive.schemaVersion).toBe(1);
    expect(archive.fileCount).toBeGreaterThan(REQUIRED_BUILD_FILES.length);

    const decoded = verifyEmbeddedPayloadArchive(archive);
    expect(decoded.dist.size).toBe(REQUIRED_BUILD_FILES.length);
    expect(decoded.yaml.has('dist/index.js')).toBe(true);

    let extractedDist = '';
    await withMaterializedPayload(
      (materialized) => {
        extractedDist = materialized.dist;
        expect(materialized.source).toBe('embedded');
        expect(fs.existsSync(path.join(materialized.dist, 'desktop.js'))).toBe(true);
        expect(fs.existsSync(path.join(materialized.yamlRoot, 'dist/index.js'))).toBe(true);
      },
      { archive },
    );
    // Temp directory must be removed automatically after use
    expect(fs.existsSync(extractedDist)).toBe(false);

    // Tampered digest fails verification
    expect(() =>
      verifyEmbeddedPayloadArchive({ ...archive, digest: '0'.repeat(64) }),
    ).toThrow(/PAYLOAD_INVALID/);
  });

  it('runs full embedded-payload preflight, install (with Windows endpoint patch), diagnostics, and restore', async () => {
    const root = makeTempDir();
    const fx = await createStandaloneFixture(root);
    const dataDir = path.join(root, 'data');
    fs.mkdirSync(dataDir, { recursive: true });
    const archive = createEmbeddedPayloadArchive({ distDir: fx.dist, addonVersion: '2.0.1' });

    const pre = await runPreflightCheck({
      resources: fx.resources,
      patchLanguageServer: true,
      stateHome: fx.stateHome,
      platform: 'win32',
      payloadOverrides: { archive },
    });
    expect(pre.version).toBe('2.0.1');
    expect(pre.willPatchBinary).toBe(true);
    expect(pre.binaryMode).toBe('fixed');
    expect(pre.payloadSource).toBe('embedded');

    const progressSteps: string[] = [];
    const installed = await runInstall(
      {
        resources: fx.resources,
        patchLanguageServer: true,
        stateHome: fx.stateHome,
        platform: 'win32',
        payloadOverrides: { archive },
      },
      (evt) => progressSteps.push(evt.message),
    );
    expect(installed.mode).toBe('in-place');
    expect(installed.binaryMode).toBe('fixed');
    expect(progressSteps.length).toBeGreaterThanOrEqual(3);

    const inspectedAfterInstall = inspectInstallationPath(fx.resources, {
      platform: 'win32',
      stateHome: fx.stateHome,
    });
    expect(inspectedAfterInstall.patchState).toBe('patched');
    expect(inspectedAfterInstall.binaryMode).toBe('fixed');

    const report = await runDiagnostics({
      resources: fx.resources,
      dataDirectory: dataDir,
      stateHome: fx.stateHome,
      platform: 'win32',
      payloadOverrides: { archive },
      proxyUrl: 'http://127.0.0.1:9',
    });
    expect(report.healthy).toBe(true);
    expect(report.checks.some((c) => c.name === '补丁包完整性' && c.status === 'ok')).toBe(true);
    expect(report.checks.some((c) => c.name === '安装目标预检' && c.status === 'ok')).toBe(true);

    const uninstalled = await runUninstall({
      resources: fx.resources,
      mode: 'restore',
      stateHome: fx.stateHome,
      platform: 'win32',
    });
    expect(uninstalled.mode).toBe('restore');

    const inspectedAfterRestore = inspectInstallationPath(fx.resources, {
      platform: 'win32',
      stateHome: fx.stateHome,
    });
    expect(inspectedAfterRestore.patchState).toBe('unpatched');
    expect(inspectedAfterRestore.binaryMode).toBe('dynamic');
  });

  it('parses CLI flags cleanly and rejects conflicting modes', () => {
    expect(parseTuiArgs([])).toEqual({ mode: 'tui' });
    expect(parseTuiArgs(['--check', '--resources', '/tmp/app', '--patch-language-server'])).toEqual({
      mode: 'check',
      resources: '/tmp/app',
      patchLanguageServer: true,
    });
    expect(parseTuiArgs(['--import-yaml', 'a.yaml', '--mode', 'replace', '--data-dir', '/tmp/d'])).toEqual({
      mode: 'import-yaml',
      filePath: 'a.yaml',
      importMode: 'replace',
      dataDir: '/tmp/d',
    });
    expect(parseTuiArgs(['--internal-pack-asar', 's', 'c', 'p'])).toEqual({
      mode: 'internal-pack-asar',
      packArgs: ['s', 'c', 'p'],
    });
    expect(() => parseTuiArgs(['--install', '--uninstall'])).toThrow(/冲突/);
    expect(() => parseTuiArgs(['--unknown'])).toThrow(/未知参数/);
  });

  it('supports all 7 binary build targets (including bun-* prefix and musl) and renders RUN-README', () => {
    expect(Object.keys(TARGETS)).toEqual([
      'windows-x64',
      'linux-x64',
      'linux-x64-musl',
      'linux-arm64',
      'linux-arm64-musl',
      'darwin-x64',
      'darwin-arm64',
    ]);
    expect(parseBuildArgs(['--all']).targets).toHaveLength(7);
    expect(parseBuildArgs(['--target=bun-linux-x64-musl']).targets).toEqual(['linux-x64-musl']);
    expect(parseBuildArgs(['--target', 'windows-x64,bun-darwin-arm64']).targets).toEqual([
      'windows-x64',
      'darwin-arm64',
    ]);
    const readme = renderRunReadme(TARGETS['windows-x64'], '2.0.1');
    expect(readme).toContain('antigravity-add-model.exe');
    expect(readme).toContain('language_server.exe');
  });
});
