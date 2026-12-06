import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as asar from '@electron/asar';
import {
  discoverInstallations,
  getDirectoryGuide,
  inspectInstallationPath,
  normalizeUserPath,
} from '../../tui/paths';
import { vendorBinary } from './fixtures/native-frontend';

const roots: string[] = [];

function makeTempDir(prefix = 'antigravity-tui-paths-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  roots.push(dir);
  return dir;
}

function put(filename: string, contents: string | Buffer): void {
  fs.mkdirSync(path.dirname(filename), { recursive: true });
  fs.writeFileSync(filename, contents);
}

async function createStandaloneFixture(
  root: string,
  resources: string,
  version = '2.0.1',
  withWindowsBinary = true,
): Promise<void> {
  const src = fs.mkdtempSync(path.join(root, 'vendor-src-'));
  put(path.join(src, 'package.json'), JSON.stringify({ version, main: 'dist/main.js' }));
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
  if (withWindowsBinary) {
    put(
      path.join(resources, 'bin/language_server.exe'),
      vendorBinary('https://daily-cloudcode-pa.googleapis.com'),
    );
  }
  asar.uncache(path.join(resources, 'app.asar'));
}

afterEach(() => {
  asar.uncacheAll();
  for (const dir of roots.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('tui/paths', () => {
  it('normalizes quoted, dragged-and-dropped, tilde, and env-expanded paths', () => {
    expect(
      normalizeUserPath(`  & "C:\\Program Files\\Antigravity"  `, {
        platform: 'win32',
        env: {},
        home: 'C:\\Users\\demo',
      }),
    ).toBe('C:\\Program Files\\Antigravity');

    expect(
      normalizeUserPath('%LOCALAPPDATA%\\Programs\\antigravity', {
        platform: 'win32',
        env: { LOCALAPPDATA: 'C:\\Users\\demo\\AppData\\Local' },
        home: 'C:\\Users\\demo',
      }),
    ).toBe('C:\\Users\\demo\\AppData\\Local\\Programs\\antigravity');

    expect(
      normalizeUserPath('/Applications/Antigravity\\ IDE.app', {
        platform: 'darwin',
        env: {},
        home: '/Users/demo',
      }),
    ).toBe('/Applications/Antigravity IDE.app');

    expect(
      normalizeUserPath('~/Applications/Antigravity.app', {
        platform: 'darwin',
        env: {},
        home: '/Users/demo',
      }),
    ).toBe(path.join('/Users/demo', 'Applications/Antigravity.app'));
  });

  it('explains required files in the manual directory guide for every platform', () => {
    const win = getDirectoryGuide('win32');
    expect(win.expectedFiles.join('\n')).toContain('Antigravity.exe');
    expect(win.expectedFiles.join('\n')).toContain('app.asar');
    expect(win.expectedFiles.join('\n')).toContain('language_server.exe');
    expect(win.notes.join('\n')).toContain('app\\out');

    const mac = getDirectoryGuide('darwin');
    expect(mac.expectedFiles.join('\n')).toContain('Contents/Info.plist');
    expect(mac.expectedFiles.join('\n')).toContain('app.asar');

    const linux = getDirectoryGuide('linux');
    expect(linux.expectedFiles.join('\n')).toContain('resources/');
    expect(linux.expectedFiles.join('\n')).toContain('app.asar');
  });

  it('recognizes standalone installations from root, resources, or direct app.asar path', async () => {
    const root = makeTempDir();
    const appDir = path.join(root, 'antigravity');
    const resources = path.join(appDir, 'resources');
    await createStandaloneFixture(root, resources, '2.1.0', true);

    for (const candidate of [appDir, resources, path.join(resources, 'app.asar')]) {
      const result = inspectInstallationPath(candidate, { platform: 'win32' });
      expect(result.kind).toBe('standalone');
      expect(result.version).toBe('2.1.0');
      expect(result.patchState).toBe('unpatched');
      expect(result.binaryMode).toBe('dynamic');
      expect(result.resourcesPath).toBe(fs.realpathSync(resources));
    }
  });

  it('detects macOS .addmodel clones separately from official standalone apps', async () => {
    const root = makeTempDir();
    const cloneApp = path.join(root, 'Antigravity (add-model).app');
    const resources = path.join(cloneApp, 'Contents', 'Resources');
    await createStandaloneFixture(root, resources, '2.0.1', false);
    put(
      path.join(cloneApp, 'Contents', 'Info.plist'),
      `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
  <key>CFBundleIdentifier</key>
  <string>com.google.antigravity.addmodel</string>
</dict></plist>`,
    );

    const inspected = inspectInstallationPath(cloneApp, { platform: 'darwin' });
    expect(inspected.kind).toBe('macos-clone');
    expect(inspected.patchState).toBe('clone-ready');
    expect(inspected.bundleId).toBe('com.google.antigravity.addmodel');
  });

  it('distinguishes Antigravity IDE (app/out) and rejects invalid folders with directory contents', () => {
    const root = makeTempDir();
    const ideDir = path.join(root, 'Antigravity IDE');
    put(path.join(ideDir, 'resources', 'app', 'out', 'main.js'), '// ide');

    const ideResult = inspectInstallationPath(ideDir, { platform: 'win32' });
    expect(ideResult.kind).toBe('ide');
    expect(ideResult.error).toContain('Antigravity IDE');

    const emptyDir = path.join(root, 'wrong-folder');
    put(path.join(emptyDir, 'README.txt'), 'not antigravity');
    const invalidResult = inspectInstallationPath(emptyDir, { platform: 'win32' });
    expect(invalidResult.kind).toBe('invalid');
    expect(invalidResult.error).toContain('app.asar');
    expect(invalidResult.error).toContain('README.txt');
  });

  it('discovers installations, deduplicates canonical paths, and orders standalone before IDE', async () => {
    const root = makeTempDir();
    const localAppData = path.join(root, 'LocalAppData');
    const standaloneResources = path.join(localAppData, 'Programs', 'antigravity', 'resources');
    await createStandaloneFixture(root, standaloneResources, '2.0.1', true);
    put(path.join(localAppData, 'Programs', 'Antigravity IDE', 'resources', 'app', 'out', 'main.js'), '// ide');

    const found = discoverInstallations({
      platform: 'win32',
      env: { LOCALAPPDATA: localAppData },
      home: root,
    });
    expect(found.length).toBe(2);
    expect(found[0].kind).toBe('standalone');
    expect(found[1].kind).toBe('ide');
  });
});
