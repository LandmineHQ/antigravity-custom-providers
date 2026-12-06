#!/usr/bin/env node
/**
 * End-to-end smoke verification for a compiled standalone TUI binary.
 * Exercises --version, --help, --detect, --check, --install (including
 * --internal-pack-asar self-spawn), YAML/bundle import & export, --doctor,
 * and byte-exact --uninstall against an isolated synthetic ASAR fixture.
 * Never touches any real Antigravity installation or real user home directory.
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as asar from '@electron/asar';

const KNOWN_MAGICS = new Set([
  '4d5a', // Windows PE (MZ)
  '7f454c46', // Linux ELF
  'cffaedfe', // Mach-O 64-bit little-endian
  'cefaedfe', // Mach-O 32-bit little-endian
  'feedfacf', // Mach-O 64-bit big-endian
  'feedface', // Mach-O 32-bit big-endian
  'cafebabe', // Mach-O universal fat binary
  'bebafeca', // Mach-O universal swapped
]);

function parseArgs(argv) {
  const options = { exe: '', timeout: 90_000 };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--exe' && argv[i + 1]) options.exe = argv[++i];
    else if (arg.startsWith('--exe=')) options.exe = arg.slice('--exe='.length);
    else if (arg === '--timeout' && argv[i + 1]) options.timeout = Number(argv[++i]);
    else if (arg.startsWith('--timeout=')) options.timeout = Number(arg.slice('--timeout='.length));
    else throw new Error(`Unknown argument: ${arg}`);
  }
  if (!options.exe) throw new Error('Usage: node scripts/verify-tui-binary.mjs --exe PATH [--timeout MS]');
  if (!Number.isFinite(options.timeout) || options.timeout <= 0) {
    throw new Error('Invalid --timeout value.');
  }
  return options;
}

export async function verifyBinary(options) {
  const exe = path.resolve(options.exe);
  if (!fs.existsSync(exe)) throw new Error(`Binary not found: ${exe}`);
  const stat = fs.statSync(exe);
  const head = Buffer.alloc(4);
  const fd = fs.openSync(exe, 'r');
  try {
    fs.readSync(fd, head, 0, 4, 0);
  } finally {
    fs.closeSync(fd);
  }
  const magic4 = head.toString('hex');
  const magic2 = head.subarray(0, 2).toString('hex');
  if (!KNOWN_MAGICS.has(magic4) && !KNOWN_MAGICS.has(magic2)) {
    throw new Error(`Unrecognized executable magic header: ${magic4}`);
  }
  console.log(`Binary ok: ${exe} (${stat.size} bytes, magic=${magic4})`);

  // Stage synthetic fixture next to the binary so sandboxed unsigned exe runs stay writable.
  const root = fs.mkdtempSync(path.join(path.dirname(exe), '.verify-smoke-'));
  try {
    const appDir = path.join(root, 'Antigravity');
    const resources = path.join(appDir, 'resources');
    const stateHome = path.join(root, 'state');
    const dataDir = path.join(root, 'data');
    const dataImportYaml = path.join(root, 'data-import-yaml');
    const dataImportBundle = path.join(root, 'data-import-bundle');
    const vendorSrc = path.join(root, 'vendor-src');

    fs.mkdirSync(path.join(vendorSrc, 'dist'), { recursive: true });
    fs.writeFileSync(
      path.join(vendorSrc, 'package.json'),
      JSON.stringify({ version: '2.0.1', main: 'dist/main.js' }),
    );
    fs.writeFileSync(
      path.join(vendorSrc, 'dist/main.js'),
      "const electron_1 = require('electron');\nelectron_1.app.whenReady().then(async () => {});\n",
    );
    fs.writeFileSync(
      path.join(vendorSrc, 'dist/preload.js'),
      "const electron_1 = require('electron');\n",
    );
    fs.writeFileSync(
      path.join(vendorSrc, 'dist/languageServer.js'),
      "function startLanguageServer(port, csrf, options = {}) {\n return new Promise((resolve) => {\n  const args = ['--https_server_port', String(port), '--api_server_url', 'https://generativelanguage.googleapis.com', '--cloud_code_endpoint', 'https://daily-cloudcode-pa.googleapis.com'];\n  resolve({ port, args });\n });\n}\n",
    );

    fs.mkdirSync(resources, { recursive: true });
    await asar.createPackage(vendorSrc, path.join(resources, 'app.asar'));
    const testWinBinary = process.platform === 'win32';
    if (testWinBinary) {
      fs.mkdirSync(path.join(resources, 'bin'), { recursive: true });
      fs.writeFileSync(
        path.join(resources, 'bin/language_server.exe'),
        Buffer.from('MZ\0\x01vendor https://daily-cloudcode-pa.googleapis.com\0suffix'),
      );
    }
    const origAsar = fs.readFileSync(path.join(resources, 'app.asar'));
    const origBin = testWinBinary
      ? fs.readFileSync(path.join(resources, 'bin/language_server.exe'))
      : null;

    const run = (args) =>
      execFileSync(exe, args, {
        encoding: 'utf8',
        cwd: root,
        timeout: options.timeout,
        stdio: ['ignore', 'pipe', 'pipe'],
      });

    // 1. Version & Help
    const ver = JSON.parse(run(['--version', '--json']));
    if (!ver.embeddedPayload || !ver.fileCount) {
      throw new Error(`Expected embedded payload metadata, got: ${JSON.stringify(ver)}`);
    }
    const help = run(['--help']);
    if (!help.includes('--install') || !help.includes('--uninstall')) {
      throw new Error('Help output missing expected commands');
    }
    console.log(`1/7 version+help ok (v${ver.addonVersion}, ${ver.fileCount} embedded files)`);

    // 2. Detect
    const detected = JSON.parse(run(['--detect', '--resources', appDir, '--state-home', stateHome, '--json']));
    if (!Array.isArray(detected) || detected[0]?.kind !== 'standalone' || detected[0]?.patchState !== 'unpatched') {
      throw new Error(`Unexpected detect result: ${JSON.stringify(detected)}`);
    }
    console.log(`2/7 detect ok (version=${detected[0].version}, binaryMode=${detected[0].binaryMode})`);

    // 3. Preflight check
    const patchFlags = testWinBinary ? ['--patch-language-server'] : [];
    const checked = JSON.parse(
      run(['--check', '--resources', appDir, ...patchFlags, '--state-home', stateHome, '--json']),
    );
    if (checked.payloadSource !== 'embedded') {
      throw new Error(`Expected embedded payload source, got: ${JSON.stringify(checked)}`);
    }
    console.log(`3/7 check ok (binaryMode=${checked.binaryMode})`);

    // 4. Transactional install
    const installed = JSON.parse(
      run(['--install', '--resources', appDir, ...patchFlags, '--state-home', stateHome, '--json']),
    );
    if (installed.mode !== 'in-place') {
      throw new Error(`Unexpected install result: ${JSON.stringify(installed)}`);
    }
    if (testWinBinary && installed.binaryMode !== 'fixed') {
      throw new Error(`Expected fixed binary mode on Windows, got: ${installed.binaryMode}`);
    }
    console.log(`4/7 install ok (mode=${installed.mode}, binaryMode=${installed.binaryMode})`);

    // 5. Data export & import (YAML + Portable Bundle)
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(
      path.join(dataDir, 'providers.yaml'),
      [
        'schemaVersion: 1',
        'providers:',
        '  smoke:',
        '    recordId: 11111111-1111-4111-8111-111111111111',
        '    displayName: Smoke Provider',
        '    baseURL: https://example.com/v1',
        '    api: openai-completions',
        '    models:',
        '      - recordId: 22222222-2222-4222-8222-222222222222',
        '        id: smoke-model',
        'routing:',
        '  defaultTarget: origin',
        '  rules: []',
        '',
      ].join('\n'),
      'utf8',
    );
    const yamlOut = path.join(root, 'exported.yaml');
    const bundleOut = path.join(root, 'exported-bundle.json');
    run(['--export-yaml', yamlOut, '--data-dir', dataDir]);
    run(['--import-yaml', yamlOut, '--data-dir', dataImportYaml]);
    run(['--export-bundle', bundleOut, '--data-dir', dataDir]);
    run(['--import-bundle', bundleOut, '--data-dir', dataImportBundle]);
    if (!fs.existsSync(path.join(dataImportYaml, 'providers.yaml'))) {
      throw new Error('YAML import did not write providers.yaml');
    }
    if (!fs.existsSync(path.join(dataImportBundle, 'providers.yaml'))) {
      throw new Error('Bundle import did not write providers.yaml');
    }
    console.log('5/7 data exchange (YAML + bundle export/import) ok');

    // 6. Diagnostics
    const doc = JSON.parse(
      run(['--doctor', '--resources', appDir, '--data-dir', dataDir, '--state-home', stateHome, '--json']),
    );
    if (!doc.healthy) {
      throw new Error(`Doctor reported unhealthy: ${JSON.stringify(doc)}`);
    }
    console.log(`6/7 doctor ok (${doc.checks.length} checks)`);

    // 7. Transactional uninstall / byte-exact restore
    const uninstalled = JSON.parse(
      run(['--uninstall', '--resources', appDir, '--state-home', stateHome, '--json']),
    );
    if (uninstalled.mode !== 'restore') {
      throw new Error(`Unexpected uninstall result: ${JSON.stringify(uninstalled)}`);
    }
    if (!fs.readFileSync(path.join(resources, 'app.asar')).equals(origAsar)) {
      throw new Error('Restored app.asar bytes do not match original');
    }
    if (origBin && !fs.readFileSync(path.join(resources, 'bin/language_server.exe')).equals(origBin)) {
      throw new Error('Restored language_server.exe bytes do not match original');
    }
    console.log('7/7 uninstall + byte-exact restore ok');
  } finally {
    asar.uncacheAll();
    fs.rmSync(root, { recursive: true, force: true });
  }
}

if (
  process.argv[1] &&
  path.basename(fileURLToPath(import.meta.url)) === 'verify-tui-binary.mjs' &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
) {
  try {
    await verifyBinary(parseArgs(process.argv.slice(2)));
  } catch (error) {
    console.error(error?.message || String(error));
    process.exitCode = 1;
  }
}
