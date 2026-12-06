import { afterEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as asar from '@electron/asar';
import { displayWidth, fitAnsi, paint, stripAnsi, STYLE, TERM, truncateAnsi, truncatePlain, wrapText } from '../../tui/ui/ansi';
import { TerminalInputParser } from '../../tui/ui/input';
import { ScreenFlusher, shouldUseAsciiBorders } from '../../tui/ui/screen';
import { AntigravityTuiApp, type TabId } from '../../tui/ui/app';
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
  it('computes CJK display widths, ANSI-safe truncation, fitting, and wrapping accurately', () => {
    expect(displayWidth('abc')).toBe(3);
    expect(displayWidth('安装目录')).toBe(8);
    expect(displayWidth('\x1b[32m安装\x1b[0mOK')).toBe(6);
    expect(truncatePlain('安装目录测试文件', 7)).toBe('安装...');
    expect(truncatePlain('安装目录测试文件', 7, '…')).toBe('安装目…');
    expect(wrapText('安装目录测试说明文本', 8)).toEqual(['安装目录', '测试说明', '文本']);

    const styled = paint('安装目录测试文件', STYLE.bold, STYLE.fg.brightCyan);
    const clipped = truncateAnsi(styled, 7);
    expect(displayWidth(clipped)).toBeLessThanOrEqual(7);
    expect(stripAnsi(clipped)).toBe('安装...');
    expect(clipped.endsWith(STYLE.reset)).toBe(true);

    const fittedLong = fitAnsi(styled, 8);
    expect(displayWidth(fittedLong)).toBe(8);
    const fittedShort = fitAnsi(paint('目录', STYLE.fg.green), 8);
    expect(displayWidth(fittedShort)).toBe(8);
    expect(stripAnsi(fittedShort)).toBe('目录    ');
  });

  it('never overflows terminal width or emits CP936-ambiguous symbols across all tabs and sizes', async () => {
    const root = makeTempDir();
    const fx = await createAppFixture(root);
    const dataDir = path.join(root, 'data');
    fs.mkdirSync(dataDir, { recursive: true });

    // Classic Windows ConHost (no WT_SESSION/TERM_PROGRAM/TERM) uses pure ASCII borders
    expect(shouldUseAsciiBorders('win32', {})).toBe(true);
    expect(shouldUseAsciiBorders('win32', { WT_SESSION: '1' })).toBe(false);
    expect(shouldUseAsciiBorders('darwin', {})).toBe(false);
    expect(shouldUseAsciiBorders('linux', {})).toBe(false);

    const app = new AntigravityTuiApp({
      platform: 'win32',
      env: {},
      home: root,
      cwd: root,
      initialResources: fx.resources,
      initialDataDir: dataDir,
      stateHome: fx.stateHome,
      payloadOverrides: { distDir: fx.dist },
    });

    // Simulate CP936 / East Asian Ambiguous = 2 width calculation for strict verification
    const cp936Ambiguous = new Set([
      0x00b7, 0x2014, 0x201c, 0x201d, 0x2022, 0x2026, 0x2139, 0x2190, 0x2191, 0x2192, 0x2193,
      0x2460, 0x2461, 0x2462, 0x2463, 0x2500, 0x2502, 0x250c, 0x2510, 0x2514, 0x2518, 0x256d,
      0x256e, 0x256f, 0x2570, 0x258f, 0x25cb, 0x25cf, 0x26a0,
    ]);
    const cp936Width = (line: string): number => {
      let w = 0;
      for (const ch of stripAnsi(line)) {
        const cp = ch.codePointAt(0) ?? 0;
        w += cp936Ambiguous.has(cp) ? 2 : displayWidth(ch);
      }
      return w;
    };

    const tabs: TabId[] = ['detect', 'install', 'uninstall', 'data', 'doctor'];
    const sizes: [number, number][] = [
      [60, 20],
      [80, 24],
      [126, 29],
    ];
    for (const [w, h] of sizes) {
      for (const tab of tabs) {
        app.switchTab(tab);
        const frame = app.render(w, h);
        expect(frame.fullClear).toBe(true);
        expect(frame.lines).toHaveLength(h);
        for (let i = 0; i < frame.lines.length; i++) {
          const maxCols = i === h - 1 ? w - 1 : w;
          const plain = stripAnsi(frame.lines[i]);
          for (const ch of plain) {
            expect(cp936Ambiguous.has(ch.codePointAt(0) ?? 0), `Unexpected ambiguous char "${ch}" on ${tab} row ${i + 1}`).toBe(false);
          }
          expect(displayWidth(frame.lines[i]), `${tab} ${w}x${h} row ${i + 1}`).toBeLessThanOrEqual(maxCols);
          expect(cp936Width(frame.lines[i]), `CP936 ${tab} ${w}x${h} row ${i + 1}`).toBeLessThanOrEqual(maxCols);
        }
        // Bottom row exit button must remain clickable inside [1, w - 1]
        const exitHit = frame.hitRegions.find((r) => r.id === 'btn:footer-exit');
        expect(exitHit).toBeDefined();
        expect(exitHit!.x2).toBeLessThanOrEqual(w - 1);
      }
    }

    // Verify ScreenFlusher disables auto-wrap, resets SGR before clearLine, and clears cleanly on fullClear
    const flusher = new ScreenFlusher();
    const chunks: string[] = [];
    const f1 = app.render(80, 24);
    flusher.flush((c) => chunks.push(c), f1);
    expect(chunks[0]).toContain(TERM.wrapOff);
    expect(chunks[0]).toContain(`${STYLE.reset}${TERM.clearLine}`);
    expect(chunks[0]).toContain(`${STYLE.reset}${TERM.wrapOff}${TERM.clear}`);

    chunks.length = 0;
    app.switchTab('detect');
    const f2 = app.render(80, 24);
    flusher.flush((c) => chunks.push(c), f2);
    expect(chunks[0]).toContain(`${STYLE.reset}${TERM.wrapOff}${TERM.clear}`);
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
