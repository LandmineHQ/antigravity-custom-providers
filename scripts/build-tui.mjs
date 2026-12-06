#!/usr/bin/env node
/**
 * Package the cross-platform TUI installer & data manager into standalone
 * binaries for Windows, macOS, and Linux (glibc + musl) using `bun build --compile`.
 *
 * Embeds a SHA-256-verified, gzip-compressed snapshot of `dist/` (all
 * REQUIRED_BUILD_FILES) and the pinned `yaml` CommonJS runtime so the compiled
 * executable works completely offline without Node.js or the source repository.
 */
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { planRuntimeDependencies, REQUIRED_BUILD_FILES } from './deploy.mjs';

const PROJECT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const STAGING_DIR = path.join(PROJECT, 'tui', '.build');
const DEFAULT_OUT_DIR = path.join(PROJECT, 'release');
const BINARY_NAME = 'antigravity-add-model';

export const TARGETS = {
  'windows-x64': {
    dir: 'windows-x64',
    bunTarget: 'bun-windows-x64',
    binaryName: `${BINARY_NAME}.exe`,
    isWindows: true,
    platformLabel: 'Windows x64',
  },
  'linux-x64': {
    dir: 'linux-x64',
    bunTarget: 'bun-linux-x64',
    binaryName: BINARY_NAME,
    isWindows: false,
    platformLabel: 'Linux x64 (glibc)',
  },
  'linux-x64-musl': {
    dir: 'linux-x64-musl',
    bunTarget: 'bun-linux-x64-musl',
    binaryName: BINARY_NAME,
    isWindows: false,
    platformLabel: 'Linux x64 (musl)',
  },
  'linux-arm64': {
    dir: 'linux-arm64',
    bunTarget: 'bun-linux-arm64',
    binaryName: BINARY_NAME,
    isWindows: false,
    platformLabel: 'Linux arm64 (glibc)',
  },
  'linux-arm64-musl': {
    dir: 'linux-arm64-musl',
    bunTarget: 'bun-linux-arm64-musl',
    binaryName: BINARY_NAME,
    isWindows: false,
    platformLabel: 'Linux arm64 (musl)',
  },
  'darwin-x64': {
    dir: 'darwin-x64',
    bunTarget: 'bun-darwin-x64',
    binaryName: BINARY_NAME,
    isWindows: false,
    platformLabel: 'macOS Intel (x64)',
  },
  'darwin-arm64': {
    dir: 'darwin-arm64',
    bunTarget: 'bun-darwin-arm64',
    binaryName: BINARY_NAME,
    isWindows: false,
    platformLabel: 'macOS Apple Silicon (arm64)',
  },
};

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function defaultHostTarget() {
  if (process.platform === 'win32') return 'windows-x64';
  if (process.platform === 'darwin') return process.arch === 'arm64' ? 'darwin-arm64' : 'darwin-x64';
  return process.arch === 'arm64' ? 'linux-arm64' : 'linux-x64';
}

function resolveTargetKey(raw) {
  const cleaned = String(raw || '').trim();
  if (TARGETS[cleaned]) return cleaned;
  const stripped = cleaned.replace(/^bun-/, '');
  if (TARGETS[stripped]) return stripped;
  throw new Error(
    `Unknown target "${raw}". Valid targets: ${Object.keys(TARGETS).join(', ')} (or with bun- prefix)`,
  );
}

export function parseBuildArgs(argv) {
  const options = {
    targets: [],
    all: false,
    outDir: DEFAULT_OUT_DIR,
    skipDistBuild: false,
    keepStaging: false,
    help: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--all') options.all = true;
    else if (arg === '--skip-dist-build') options.skipDistBuild = true;
    else if (arg === '--keep-staging') options.keepStaging = true;
    else if (arg === '--help' || arg === '-h') options.help = true;
    else if (arg.startsWith('--target=')) {
      for (const item of arg.slice('--target='.length).split(',').map((s) => s.trim()).filter(Boolean)) {
        options.targets.push(resolveTargetKey(item));
      }
    } else if (arg === '--target' && argv[i + 1]) {
      for (const item of argv[++i].split(',').map((s) => s.trim()).filter(Boolean)) {
        options.targets.push(resolveTargetKey(item));
      }
    } else if (arg.startsWith('--out-dir=')) {
      options.outDir = path.resolve(arg.slice('--out-dir='.length));
    } else if (arg === '--out-dir' && argv[i + 1]) {
      options.outDir = path.resolve(argv[++i]);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  if (options.all) {
    options.targets = Object.keys(TARGETS);
  } else if (options.targets.length === 0) {
    options.targets = [defaultHostTarget()];
  }
  options.targets = [...new Set(options.targets)];
  return options;
}

export function buildPayloadArchive(projectRoot = PROJECT) {
  const pkg = JSON.parse(fs.readFileSync(path.join(projectRoot, 'package.json'), 'utf8'));
  const distDir = path.join(projectRoot, 'dist');
  const distEntries = {};
  const yamlEntries = {};
  const hashes = {};

  for (const rel of REQUIRED_BUILD_FILES) {
    const full = path.join(distDir, rel);
    if (!fs.existsSync(full)) {
      throw new Error(`BUILD_MISSING: Missing ${full}. Run "npm run build" first.`);
    }
    const stat = fs.lstatSync(full);
    if (stat.isSymbolicLink() || !stat.isFile() || stat.size === 0) {
      throw new Error(`UNSAFE_BUILD: Invalid compiled file ${full}.`);
    }
    const bytes = fs.readFileSync(full);
    distEntries[rel] = bytes.toString('base64');
    hashes[`dist/${rel}`] = sha256(bytes);
  }

  const runtimeDeps = planRuntimeDependencies();
  const yamlPrefix = 'dist/modelPatch/node_modules/yaml/';
  for (const [destPath, bytes] of runtimeDeps.entries()) {
    if (!destPath.startsWith(yamlPrefix)) {
      throw new Error(`Unexpected runtime dependency path: ${destPath}`);
    }
    const rel = destPath.slice(yamlPrefix.length);
    yamlEntries[rel] = bytes.toString('base64');
    hashes[`yaml/${rel}`] = sha256(bytes);
  }

  const jsonBytes = Buffer.from(
    JSON.stringify({ dist: distEntries, yaml: yamlEntries, sha256: hashes }),
    'utf8',
  );
  const compressed = gzipSync(jsonBytes, { level: 9 });
  return {
    schemaVersion: 1,
    addonVersion: String(pkg.version || '2.0.1'),
    builtAt: new Date().toISOString(),
    digest: sha256(jsonBytes),
    fileCount: Object.keys(hashes).length,
    gzipBase64: compressed.toString('base64'),
  };
}

export function renderRunReadme(spec, version) {
  const launchCmd = spec.isWindows
    ? `双击运行 ${spec.binaryName}，或在 Windows Terminal / PowerShell 中执行 .\\${spec.binaryName}`
    : `在终端执行：chmod +x ./${spec.binaryName} && ./${spec.binaryName}`;

  const extraNote = spec.dir.startsWith('darwin-')
    ? [
        '- macOS 首次运行如遇 Gatekeeper 提示，可执行：xattr -dr com.apple.quarantine ./antigravity-add-model',
        '- macOS 安装时推荐使用“克隆到独立 .app 并本地 Ad-hoc 重签名”模式，原版 /Applications/Antigravity.app 不会被修改。',
      ]
    : spec.isWindows
      ? [
          '- 若部分 Windows 版本原生模型选择器未显示自定义模型，可在安装向导中勾选修补 language_server.exe（需占用本地 50999 端口）。',
          '- 本程序未进行商业代码签名，Windows SmartScreen 可能会提示未知发布者，选择“仍要运行”即可。',
        ]
      : [
          '- 若 Antigravity 安装在 /opt 或 /usr/lib 等系统目录，执行安装/卸载时请使用具备写权限的账户。',
        ];

  return [
    `Antigravity Custom Model Enabler — 跨平台安装与数据管理工具 (v${version})`,
    `目标平台：${spec.platformLabel}`,
    '',
    '=== 快速启动 ===',
    `- ${launchCmd}`,
    '- 进入交互式 TUI 后，支持鼠标直接点击选项卡、按钮、复选框与输入框，也支持方向键 / Tab / Enter / 1-5 / Q 操作。',
    '- 安装或卸载前请先完全关闭 Antigravity 客户端（本工具不会强制结束进程）。',
    '',
    '=== 主要功能 ===',
    '1. 目录检测：自动识别本机 Antigravity 安装目录；如未识别可手动输入或拖入文件夹（界面内置目录文件特征说明）。',
    '2. 安装 / 更新：安全预检（不改文件）→ 事务性安装 → 自动保留原版 SHA-256 备份（异常自动回滚）。',
    '3. 卸载 / 还原：一键还原至官方原版（或安全移除 macOS 克隆副本），保留 ~/.gemini/antigravity 用户配置与凭据。',
    '4. 数据导入导出：支持 providers.yaml 导出/导入（按 UUID 合并或覆盖，绝不含密钥）、完整可迁移数据包（.json）及本机备份恢复。',
    '5. 环境诊断：只读检查安装状态、配置文件与本地代理健康状态，支持导出脱敏 JSON 诊断报告。',
    '',
    '=== 平台说明 ===',
    ...extraNote,
    '',
    '=== 命令行模式（可选） ===',
    `运行 ${spec.isWindows ? `.\\${spec.binaryName}` : `./${spec.binaryName}`} --help 查看全部非交互式参数。`,
    '',
  ].join('\n');
}

function windowsNumericVersion(version) {
  const parts = String(version)
    .split(/[^0-9]+/)
    .filter(Boolean)
    .slice(0, 4)
    .map((n) => Number(n) || 0);
  while (parts.length < 4) parts.push(0);
  return parts.join('.');
}

function runBun(args, cwd) {
  const bunCmd = process.platform === 'win32' ? 'bun.exe' : 'bun';
  execFileSync(bunCmd, args, {
    cwd,
    stdio: 'inherit',
  });
}

export function buildTuiBinaries(options = {}) {
  const parsed = {
    targets: (options.targets || [defaultHostTarget()]).map(resolveTargetKey),
    outDir: path.resolve(options.outDir || DEFAULT_OUT_DIR),
    skipDistBuild: Boolean(options.skipDistBuild),
    keepStaging: Boolean(options.keepStaging),
  };

  try {
    const version = execFileSync(process.platform === 'win32' ? 'bun.exe' : 'bun', ['--version'], {
      encoding: 'utf8',
    }).trim();
    console.log(`Using Bun v${version}`);
  } catch {
    throw new Error('Bun is required to build standalone TUI binaries. Install Bun from https://bun.sh');
  }

  if (!parsed.skipDistBuild) {
    console.log('Ensuring addon TypeScript build (dist/) is up to date...');
    const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';
    execFileSync(npmCmd, ['run', 'build'], {
      cwd: PROJECT,
      stdio: 'inherit',
      shell: process.platform === 'win32',
    });
  }

  console.log('Packing verified addon dist/ and yaml runtime payload...');
  const archive = buildPayloadArchive(PROJECT);
  console.log(
    `Embedded payload ready: v${archive.addonVersion}, ${archive.fileCount} files, ${(archive.gzipBase64.length / 1024).toFixed(1)} KiB compressed`,
  );

  fs.rmSync(STAGING_DIR, { recursive: true, force: true });
  fs.mkdirSync(STAGING_DIR, { recursive: true });
  fs.mkdirSync(parsed.outDir, { recursive: true });

  const payloadTs = [
    "import type { EmbeddedPayloadArchive } from '../types';",
    `export const EMBEDDED_PAYLOAD: EmbeddedPayloadArchive = ${JSON.stringify(archive)};`,
    '',
  ].join('\n');
  const entryTs = [
    "import { registerEmbeddedPayload } from '../payload';",
    "import { EMBEDDED_PAYLOAD } from './embedded-payload';",
    "import { runMain, waitForKeyBeforeExit } from '../index';",
    '',
    'registerEmbeddedPayload(EMBEDDED_PAYLOAD);',
    '',
    'runMain()',
    '  .then((code) => {',
    '    process.exitCode = code;',
    '  })',
    '  .catch(async (error) => {',
    '    console.error((error as Error)?.message || String(error));',
    '    process.exitCode = 1;',
    '    if (process.argv.length <= 2 && process.stdin.isTTY) {',
    '      await waitForKeyBeforeExit();',
    '    }',
    '  });',
    '',
  ].join('\n');

  fs.writeFileSync(path.join(STAGING_DIR, 'embedded-payload.ts'), payloadTs, 'utf8');
  const entryPath = path.join(STAGING_DIR, 'entry.ts');
  fs.writeFileSync(entryPath, entryTs, 'utf8');

  const builtFiles = [];
  try {
    for (const targetKey of parsed.targets) {
      const spec = TARGETS[targetKey];
      const targetDir = path.join(parsed.outDir, spec.dir);
      fs.mkdirSync(targetDir, { recursive: true });
      const outFile = path.join(targetDir, spec.binaryName);

      const args = [
        'build',
        '--compile',
        `--target=${spec.bunTarget}`,
        '--no-compile-autoload-dotenv',
        '--no-compile-autoload-bunfig',
        `--outfile=${outFile}`,
      ];
      if (spec.isWindows) {
        args.push(
          '--windows-title=Antigravity Custom Model Installer',
          `--windows-version=${windowsNumericVersion(archive.addonVersion)}`,
          '--windows-description=Cross-platform TUI installer and data manager for Antigravity Custom Models',
        );
      }
      args.push(entryPath);

      console.log(`\nCompiling ${targetKey} -> ${outFile}`);
      runBun(args, PROJECT);

      const readmePath = path.join(targetDir, 'RUN-README.txt');
      fs.writeFileSync(readmePath, renderRunReadme(spec, archive.addonVersion), 'utf8');

      const stat = fs.statSync(outFile);
      builtFiles.push({
        target: targetKey,
        dir: spec.dir,
        filename: spec.binaryName,
        path: outFile,
        readmePath,
        size: stat.size,
      });
      console.log(`Built ${spec.dir}/${spec.binaryName} (${(stat.size / (1024 * 1024)).toFixed(2)} MiB)`);
    }

    return builtFiles;
  } finally {
    if (!parsed.keepStaging) {
      fs.rmSync(STAGING_DIR, { recursive: true, force: true });
    }
  }
}

if (
  process.argv[1] &&
  path.basename(fileURLToPath(import.meta.url)) === 'build-tui.mjs' &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
) {
  try {
    const options = parseBuildArgs(process.argv.slice(2));
    if (options.help) {
      console.log(
        [
          'Usage: node scripts/build-tui.mjs [--all] [--target LIST] [--out-dir DIR] [--skip-dist-build]',
          `Targets: ${Object.keys(TARGETS).join(', ')} (also accepts bun-* prefix)`,
          'Examples:',
          '  npm run build:tui                            # Build for current OS',
          '  npm run build:tui:all                        # Cross-compile all 7 OS/arch targets',
          '  node scripts/build-tui.mjs --target=bun-linux-x64',
        ].join('\n'),
      );
    } else {
      buildTuiBinaries(options);
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
