import { afterEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as asar from '@electron/asar';
import { displayWidth, stripAnsi, truncatePlain, wrapText } from '../../tui/ui/ansi';
import { TerminalInputParser } from '../../tui/ui/input';
import { AntigravityTuiApp } from '../../tui/ui/app';
import { REQUIRED_BUILD_FILES } from '../../scripts/deploy.mjs';
import { vendorBinary } from './fixtures/native-frontend';

vi.setConfig({ testTimeout: 30000 });

const roots: string[] = [];

function makeTempDir(prefix = 'antigravity-tui-ui-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  roots.push(dir);
  return dir;
}

function put(filename: string, contents: string | Buffer): void {
  fs.mkdirSync(path.dirname(filename), { recursive: true });
  fs.writeFileSync(filename, contents);
}

async function createAppFixture(root: string): Promise<{ appRoot: string; resources: string; dist: string; stateHome: string }> {
  const appRoot = path.join(root, 'AntigravityApp');
  const resources = path.join(appRoot, 'resources');
  const dist = path.join(root, 'fake-dist');
  const stateHome = path.join(root, 'state');
  for (const file of REQUIRED_BUILD_FILES) put(path.join(dist, file), `// stub ${file}\n`);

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
  put(path.join(resources, 'bin/language_server.exe'), vendorBinary());
  asar.uncache(path.join(resources, 'app.asar'));
  return { appRoot, resources, dist, stateHome };
}

function clickRegion(app: AntigravityTuiApp, id: string, width = 120, height = 36): void {
  const frame = app.render(width, height);
  const region = frame.hitRegions.find((r) => r.id === id);
  expect(region, `Expected clickable hit region "${id}"`).toBeDefined();
  app.handleInput({
    type: 'mouse',
    action: 'click',
    button: 'left',
    x: region!.x1,
    y: region!.y1,
  });
}

afterEach(() => {
  asar.uncacheAll();
  for (const dir of roots.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('tui/ui utilities and input parser', () => {
  it('computes CJK display widths, truncation, and wrapping accurately', () => {
    expect(displayWidth('abc')).toBe(3);
    expect(displayWidth('安装目录')).toBe(8);
    expect(displayWidth('\x1b[32m安装\x1b[0mOK')).toBe(6);
    expect(truncatePlain('安装目录测试文件', 7)).toBe('安装目…');
    expect(wrapText('安装目录测试说明文本', 8)).toEqual(['安装目录', '测试说明', '文本']);
  });

  it('parses SGR mouse clicks, scroll wheel, keyboard keys, Chinese text, and bracketed paste', () => {
    const parser = new TerminalInputParser();
    expect(parser.feed('\x1b[<0;15;4M\x1b[<0;15;4m')).toEqual([
      { type: 'mouse', action: 'click', button: 'left', x: 15, y: 4 },
      { type: 'mouse', action: 'release', button: 'left', x: 15, y: 4 },
    ]);
    expect(parser.feed('\x1b[<64;10;10M\x1b[<65;10;10M')).toEqual([
      { type: 'mouse', action: 'wheel-up', button: 'left', x: 10, y: 10 },
      { type: 'mouse', action: 'wheel-down', button: 'left', x: 10, y: 10 },
    ]);
    expect(parser.feed('\x1b[A\x1b[Z\r\n中')).toEqual([
      { type: 'key', name: 'up' },
      { type: 'key', name: 'shift-tab' },
      { type: 'key', name: 'enter' },
      { type: 'key', name: 'char', char: '中' },
    ]);
    expect(parser.feed('\x1b[200~"C:\\Antigravity"\x1b[201~')).toEqual([
      { type: 'paste', text: '"C:\\Antigravity"' },
    ]);
  });
});

describe('tui/ui interactive click-through workflow', () => {
  it('guides manual input when auto-detection fails, then installs, restores, and exports via mouse clicks', async () => {
    const root = makeTempDir();
    const fx = await createAppFixture(root);
    const emptyHome = path.join(root, 'empty-home');
    const dataDir = path.join(root, 'data');
    fs.mkdirSync(emptyHome, { recursive: true });
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(
      path.join(dataDir, 'providers.yaml'),
      `schemaVersion: 1
providers:
  demo:
    recordId: 11111111-1111-4111-8111-111111111111
    displayName: Demo Provider
    baseURL: https://example.com/v1
    api: openai-completions
    models:
      - recordId: 22222222-2222-4222-8222-222222222222
        id: demo-model
        name: Demo Model
routing:
  defaultTarget: origin
  rules: []
`,
      'utf8',
    );

    const app = new AntigravityTuiApp({
      platform: 'win32',
      env: { LOCALAPPDATA: path.join(root, 'nonexistent-localappdata') },
      home: emptyHome,
      cwd: root,
      initialDataDir: dataDir,
      stateHome: fx.stateHome,
      payloadOverrides: { distDir: fx.dist },
    });

    // 1. Auto-detect found nothing -> manual input + directory file guide shown automatically
    expect(app.selectedInstallation).toBeNull();
    expect(app.showManualInput).toBe(true);
    const frame1 = app.render(120, 36);
    const screenText1 = frame1.lines.map(stripAnsi).join('\n');
    expect(screenText1).toContain('app.asar');
    expect(screenText1).toContain('Antigravity.exe');

    // 2. Focus manual path input, paste quoted folder path, click verify button
    clickRegion(app, 'input:manualPath');
    app.handleInput({ type: 'paste', text: `"${fx.appRoot}"` });
    clickRegion(app, 'btn:verify-manual');
    expect(app.selectedInstallation?.kind).toBe('standalone');
    expect(app.selectedInstallation?.version).toBe('2.0.1');

    // 3. Click Tab 2 (Install), click preflight, click confirm install
    clickRegion(app, 'tab:install');
    expect(app.activeTab).toBe('install');
    clickRegion(app, 'btn:run-preflight');
    // Wait for async preflight
    await vi.waitFor(() => expect(app.installStep).toBe('preflight'), { timeout: 15000 });
    clickRegion(app, 'btn:confirm-install');
    await vi.waitFor(() => expect(app.installStep).toBe('done'), { timeout: 15000 });
    expect(app.installError).toBeNull();
    expect(app.installResult?.version).toBe('2.0.1');
    expect(app.selectedInstallation?.patchState).toBe('patched');

    // 4. Click Tab 3 (Uninstall), click arm + confirm restore
    clickRegion(app, 'tab:uninstall');
    expect(app.activeTab).toBe('uninstall');
    clickRegion(app, 'btn:arm-uninstall');
    clickRegion(app, 'btn:confirm-uninstall');
    await vi.waitFor(() => expect(app.uninstallResult?.mode).toBe('restore'), { timeout: 15000 });
    expect(app.selectedInstallation?.patchState).toBe('unpatched');

    // 5. Click Tab 4 (Data), click Export YAML sub-view, export file
    clickRegion(app, 'tab:data');
    expect(app.activeTab).toBe('data');
    clickRegion(app, 'btn:data-export-yaml');
    const outFile = path.join(root, 'clicked-export.yaml');
    app.inputs.exportYamlPath = outFile;
    clickRegion(app, 'btn:do-export-yaml');
    expect(fs.existsSync(outFile)).toBe(true);
    expect(fs.readFileSync(outFile, 'utf8')).toContain('Demo Provider');

    // 6. Click footer exit button
    clickRegion(app, 'btn:footer-exit');
    expect(app.exited).toBe(true);
  });
});
