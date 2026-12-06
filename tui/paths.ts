import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import * as asar from '@electron/asar';
import {
  fingerprint,
  stateDirectory,
} from '../scripts/deploy.mjs';
import { planLanguageServerBinary } from '../scripts/language-server-binary-patch.mjs';
import type {
  BinaryMode,
  DetectedInstallation,
  DirectoryGuideSection,
  PatchState,
  PlatformKind,
} from './types';

const LEGACY_STATE_DIR = '.antigravity-model-patch';
const HASH_RE = /^[a-f0-9]{64}$/;
const BUNDLE_ID_SUFFIX = '.addmodel';

function exists(target: string): boolean {
  try {
    fs.lstatSync(target);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
}

function hasSymlinkSegment(target: string): string | null {
  const resolved = path.resolve(target);
  let current = path.parse(resolved).root;
  const remainder = resolved.slice(current.length);
  for (const part of remainder.split(path.sep).filter(Boolean)) {
    current = path.join(current, part);
    if (exists(current) && fs.lstatSync(current).isSymbolicLink()) {
      return current;
    }
  }
  return null;
}

export function normalizePlatform(platform: string = process.platform): PlatformKind {
  if (platform === 'win32') return 'win32';
  if (platform === 'darwin') return 'darwin';
  return 'linux';
}

/**
 * Clean a path typed, pasted, or dragged-and-dropped into a terminal.
 * Strips PowerShell `& ` prefix, matching quotes, and expands `~` / env vars.
 */
export function normalizeUserPath(
  raw: string,
  options: { platform?: PlatformKind; env?: NodeJS.ProcessEnv; home?: string } = {},
): string {
  const platform = options.platform ?? normalizePlatform();
  const env = options.env ?? process.env;
  const home = options.home ?? os.homedir();
  let value = raw.trim();

  // PowerShell drag-and-drop sometimes prepends `& `
  if (value.startsWith('& ')) {
    value = value.slice(2).trim();
  }
  // Strip matching single or double quotes
  while (
    value.length >= 2 &&
    ((value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'")))
  ) {
    value = value.slice(1, -1).trim();
  }
  // Unescape POSIX drag-and-drop backslash-escaped spaces (e.g. `/Applications/Antigravity\ IDE.app`)
  if (platform !== 'win32') {
    value = value.replace(/\\([ ()'"])/g, '$1');
  }
  // Expand leading `~`
  if (value === '~') {
    value = home;
  } else if (value.startsWith('~/') || value.startsWith('~\\')) {
    value = path.join(home, value.slice(2));
  }
  // Expand %VAR% on Windows or $VAR / ${VAR} on POSIX
  if (platform === 'win32') {
    value = value.replace(/%([A-Za-z_][A-Za-z0-9_]*)%/g, (full, name: string) => {
      const hit = Object.entries(env).find(([k]) => k.toLowerCase() === name.toLowerCase());
      return hit?.[1] ?? full;
    });
  } else {
    value = value.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}|\$([A-Za-z_][A-Za-z0-9_]*)/g, (full, a?: string, b?: string) => {
      const key = a || b || '';
      return env[key] ?? full;
    });
  }
  return value.trim();
}

/**
 * Detailed user-facing guide explaining which folder to select and what files
 * exist inside a valid Antigravity standalone desktop installation.
 */
export function getDirectoryGuide(platform: PlatformKind = normalizePlatform()): DirectoryGuideSection {
  if (platform === 'win32') {
    return {
      title: 'Windows 版 Antigravity 目录结构说明',
      defaultPaths: [
        '%LOCALAPPDATA%\\Programs\\antigravity',
        '%LOCALAPPDATA%\\Programs\\antigravity\\resources',
      ],
      expectedFiles: [
        '根目录应包含：Antigravity.exe 以及 resources\\ 子文件夹',
        'resources\\ 目录内必须包含：app.asar（核心应用包，内含 package.json、dist/main.js、dist/preload.js）',
        'resources\\ 目录内通常还包含：app.asar.unpacked\\（原生组件）和 bin\\language_server.exe（语言服务器）',
      ],
      notes: [
        '可直接输入安装根目录、resources 目录，甚至 app.asar 文件路径（支持拖拽文件夹到终端粘贴）。',
        '如果目录中出现的是 resources\\app\\out\\ 而没有 app.asar，说明这是 VS Code 架构的 Antigravity IDE，不适用独立桌面版补丁。',
      ],
    };
  }
  if (platform === 'darwin') {
    return {
      title: 'macOS 版 Antigravity 目录结构说明',
      defaultPaths: [
        '/Applications/Antigravity.app',
        '~/Applications/Antigravity.app',
        '/Applications/Antigravity.app/Contents/Resources',
      ],
      expectedFiles: [
        '应用包根目录（.app）应包含：Contents/Info.plist、Contents/MacOS/、Contents/Resources/',
        'Contents/Resources/ 目录内必须包含：app.asar（核心应用包，内含 package.json、dist/main.js、dist/preload.js）',
        'Contents/Resources/ 目录内通常还包含：app.asar.unpacked/（原生组件）',
      ],
      notes: [
        '可直接输入 Antigravity.app 或 Contents/Resources 路径（支持将 .app 拖入终端窗口）。',
        '推荐使用「克隆并本地重签名」模式，原版 /Applications/Antigravity.app 不会被修改，避免破坏官方代码签名。',
        '如果目录内为 Contents/Resources/app/out/ 而没有 app.asar，说明这是 Antigravity IDE，不适用独立桌面版补丁。',
      ],
    };
  }
  return {
    title: 'Linux 版 Antigravity 目录结构说明',
    defaultPaths: [
      '~/.local/share/Programs/antigravity',
      '/opt/antigravity',
      '/usr/lib/antigravity',
      '/usr/local/lib/antigravity',
    ],
    expectedFiles: [
      '根目录应包含：antigravity 可执行文件以及 resources/ 子文件夹',
      'resources/ 目录内必须包含：app.asar（核心应用包，内含 package.json、dist/main.js、dist/preload.js）',
      'resources/ 目录内通常还包含：app.asar.unpacked/（原生组件）',
    ],
    notes: [
      '可直接输入安装根目录、resources 目录，或 app.asar 文件路径。',
      '若目录需要 root 权限写入（如 /opt 或 /usr/lib），请以合适权限运行本工具。',
      '如果目录内为 resources/app/out/ 而没有 app.asar，说明这是 Antigravity IDE，不适用独立桌面版补丁。',
    ],
  };
}

export function getAutoCandidatePaths(
  options: { platform?: PlatformKind; env?: NodeJS.ProcessEnv; home?: string } = {},
): string[] {
  const platform = options.platform ?? normalizePlatform();
  const env = options.env ?? process.env;
  const home = options.home ?? os.homedir();

  if (platform === 'darwin') {
    return [
      '/Applications/Antigravity.app',
      path.join(home, 'Applications', 'Antigravity.app'),
      path.join(home, 'Applications', 'Antigravity (add-model).app'),
      '/Applications/Antigravity IDE.app',
    ];
  }
  if (platform === 'win32') {
    const localAppData = env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
    const programFiles = env.ProgramFiles || env.PROGRAMFILES || 'C:\\Program Files';
    return [
      path.join(localAppData, 'Programs', 'antigravity'),
      path.join(localAppData, 'Programs', 'Antigravity'),
      path.join(programFiles, 'Antigravity'),
      path.join(localAppData, 'Programs', 'Antigravity IDE'),
    ];
  }
  return [
    path.join(home, '.local', 'share', 'Programs', 'antigravity'),
    '/opt/antigravity',
    '/usr/lib/antigravity',
    '/usr/local/lib/antigravity',
    '/usr/share/antigravity',
    path.join(home, '.local', 'share', 'antigravity'),
  ];
}

function readBundleId(appRoot: string, platform: PlatformKind): string | undefined {
  const plistPath = path.join(appRoot, 'Contents', 'Info.plist');
  if (!exists(plistPath)) return undefined;
  try {
    const raw = fs.readFileSync(plistPath);
    // XML plist fast path (cross-platform & test-friendly)
    const text = raw.toString('utf8');
    const xmlMatch = /<key>\s*CFBundleIdentifier\s*<\/key>\s*<string>([^<]+)<\/string>/i.exec(text);
    if (xmlMatch?.[1]) return xmlMatch[1].trim();
    // Binary plist fallback on macOS via plutil
    if (platform === 'darwin') {
      const jsonOut = execFileSync('plutil', ['-convert', 'json', '-o', '-', plistPath], {
        encoding: 'utf8',
        timeout: 5000,
      });
      const parsed = JSON.parse(jsonOut) as { CFBundleIdentifier?: string };
      return parsed.CFBundleIdentifier;
    }
  } catch {
    return undefined;
  }
  return undefined;
}

interface StoredDeployState {
  schema: number;
  version: string;
  backupId: string;
  original: { archive: string; unpacked: string | null; binary: string | null };
  patched: { archive: string; unpacked: string | null; binary: string | null };
  backupPath: string;
}

function tryReadDeployState(
  resources: string,
  options: { stateHome?: string } = {},
): { state: StoredDeployState | null; invalid: boolean } {
  const validSnapshot = (value: unknown): boolean => {
    if (!value || typeof value !== 'object') return false;
    const snap = value as Record<string, unknown>;
    return (
      typeof snap.archive === 'string' &&
      HASH_RE.test(snap.archive) &&
      (snap.unpacked === null || (typeof snap.unpacked === 'string' && HASH_RE.test(snap.unpacked))) &&
      (snap.binary === null || (typeof snap.binary === 'string' && HASH_RE.test(snap.binary)))
    );
  };

  const candidates: { dir: string; schema: number }[] = [
    { dir: stateDirectory(resources, options), schema: 2 },
    { dir: path.join(resources, LEGACY_STATE_DIR), schema: 1 },
  ];

  for (const { dir, schema } of candidates) {
    const stateFile = path.join(dir, 'state.json');
    if (!exists(stateFile)) continue;
    try {
      const parsed = JSON.parse(fs.readFileSync(stateFile, 'utf8')) as Record<string, unknown>;
      if (
        parsed.schema !== schema ||
        typeof parsed.version !== 'string' ||
        typeof parsed.backupId !== 'string' ||
        !validSnapshot(parsed.original) ||
        !validSnapshot(parsed.patched)
      ) {
        return { state: null, invalid: true };
      }
      return {
        state: {
          schema,
          version: parsed.version,
          backupId: parsed.backupId,
          original: parsed.original as StoredDeployState['original'],
          patched: parsed.patched as StoredDeployState['patched'],
          backupPath: path.join(dir, 'backups', parsed.backupId),
        },
        invalid: false,
      };
    } catch {
      return { state: null, invalid: true };
    }
  }
  return { state: null, invalid: false };
}

function summarizeDirEntries(dir: string): string {
  try {
    const names = fs.readdirSync(dir).sort();
    if (names.length === 0) return '（该目录为空）';
    const preview = names.slice(0, 8).join(', ');
    return names.length > 8 ? `${preview} 等共 ${names.length} 项` : preview;
  } catch {
    return '（无法读取目录内容）';
  }
}

/**
 * Inspect an Antigravity installation path safely without modifying any files
 * and without executing any vendor JavaScript.
 */
export function inspectInstallationPath(
  input: string,
  options: {
    platform?: PlatformKind;
    env?: NodeJS.ProcessEnv;
    home?: string;
    stateHome?: string;
    source?: 'auto' | 'manual';
  } = {},
): DetectedInstallation {
  const platform = options.platform ?? normalizePlatform();
  const source = options.source ?? 'manual';
  const cleaned = normalizeUserPath(input, { platform, env: options.env, home: options.home });

  if (!cleaned) {
    return {
      inputPath: input,
      resourcesPath: null,
      rootPath: '',
      kind: 'invalid',
      version: null,
      patchState: null,
      binaryMode: 'n/a',
      backupPath: null,
      source,
      error: '路径不能为空，请输入 Antigravity 安装目录或 resources 目录。',
    };
  }

  let resolvedInput = path.resolve(cleaned);
  if (!exists(resolvedInput)) {
    return {
      inputPath: cleaned,
      resourcesPath: null,
      rootPath: resolvedInput,
      kind: 'invalid',
      version: null,
      patchState: null,
      binaryMode: 'n/a',
      backupPath: null,
      source,
      error: `路径不存在：${resolvedInput}`,
      hint: '请检查路径拼写是否正确，或直接将 Antigravity 文件夹拖入终端窗口。',
    };
  }

  // Allow users to paste the path directly to app.asar
  const stat = fs.lstatSync(resolvedInput);
  if (stat.isFile() && path.basename(resolvedInput).toLowerCase() === 'app.asar') {
    resolvedInput = path.dirname(resolvedInput);
  } else if (!stat.isDirectory() && !stat.isSymbolicLink()) {
    return {
      inputPath: cleaned,
      resourcesPath: null,
      rootPath: resolvedInput,
      kind: 'invalid',
      version: null,
      patchState: null,
      binaryMode: 'n/a',
      backupPath: null,
      source,
      error: `输入的不是文件夹也不是 app.asar 文件：${resolvedInput}`,
    };
  }

  const candidateResources = [
    resolvedInput,
    path.join(resolvedInput, 'Contents', 'Resources'),
    path.join(resolvedInput, 'resources'),
  ];

  let foundResources: string | null = null;
  let isIde = false;

  for (const candidate of candidateResources) {
    if (exists(path.join(candidate, 'app', 'out'))) {
      foundResources = candidate;
      isIde = true;
      break;
    }
    if (exists(path.join(candidate, 'app.asar'))) {
      foundResources = candidate;
      break;
    }
  }

  if (!foundResources) {
    const entries = summarizeDirEntries(resolvedInput);
    return {
      inputPath: cleaned,
      resourcesPath: null,
      rootPath: resolvedInput,
      kind: 'invalid',
      version: null,
      patchState: null,
      binaryMode: 'n/a',
      backupPath: null,
      source,
      error: `未在此目录中找到 app.asar（当前目录内容：${entries}）。`,
      hint: '正确的独立桌面版目录应包含 resources/app.asar（macOS 为 Contents/Resources/app.asar）。',
    };
  }

  // Refuse symlink inside app resources
  const archiveRawPath = path.join(foundResources, 'app.asar');
  if (!isIde && exists(archiveRawPath) && fs.lstatSync(archiveRawPath).isSymbolicLink()) {
    return {
      inputPath: cleaned,
      resourcesPath: foundResources,
      rootPath: path.dirname(foundResources),
      kind: 'invalid',
      version: null,
      patchState: null,
      binaryMode: 'n/a',
      backupPath: null,
      source,
      error: `出于安全原因拒绝操作符号链接文件：${archiveRawPath}`,
    };
  }

  const canonicalResources = fs.realpathSync(foundResources);
  const rootPath = /\.app[\\/]Contents[\\/]Resources$/i.test(canonicalResources)
    ? path.dirname(path.dirname(canonicalResources))
    : path.basename(canonicalResources).toLowerCase() === 'resources'
      ? path.dirname(canonicalResources)
      : canonicalResources;

  if (isIde) {
    return {
      inputPath: cleaned,
      resourcesPath: canonicalResources,
      rootPath,
      kind: 'ide',
      version: null,
      patchState: null,
      binaryMode: 'n/a',
      backupPath: null,
      source,
      error: '检测到 VS Code 架构的 Antigravity IDE（包含 resources/app/out），本独立桌面版补丁不适用于 IDE。',
      hint: '如需在独立桌面版中使用，请选择包含 resources/app.asar 的 Antigravity 目录；IDE 请使用仓库中的 ide:* 适配命令。',
    };
  }

  const symlinkInArchive = hasSymlinkSegment(path.join(canonicalResources, 'app.asar'));
  if (symlinkInArchive) {
    return {
      inputPath: cleaned,
      resourcesPath: canonicalResources,
      rootPath,
      kind: 'invalid',
      version: null,
      patchState: null,
      binaryMode: 'n/a',
      backupPath: null,
      source,
      error: `安装路径包含符号链接，已拒绝：${symlinkInArchive}`,
    };
  }

  // Inspect app.asar metadata without executing vendor JS
  const archivePath = path.join(canonicalResources, 'app.asar');
  let version = 'unknown';
  try {
    asar.uncache(archivePath);
    const entries = asar.listPackage(archivePath, { isPack: false }).map((item) => item.replaceAll('\\', '/').replace(/^\//, ''));
    const pkgRaw = asar.extractFile(archivePath, 'package.json').toString('utf8');
    const pkg = JSON.parse(pkgRaw) as { version?: string; main?: string };
    const main = String(pkg.main || '').replaceAll('\\', '/').replace(/^\.\//, '');
    if (main.startsWith('out/') || entries.includes('out/vs/workbench/workbench.desktop.main.js')) {
      return {
        inputPath: cleaned,
        resourcesPath: canonicalResources,
        rootPath,
        kind: 'ide',
        version: pkg.version || null,
        patchState: null,
        binaryMode: 'n/a',
        backupPath: null,
        source,
        error: '检测到 VS Code 架构的 Antigravity IDE，本补丁仅支持独立桌面版。',
      };
    }
    if (main !== 'dist/main.js' || !entries.includes('dist/preload.js')) {
      return {
        inputPath: cleaned,
        resourcesPath: canonicalResources,
        rootPath,
        kind: 'invalid',
        version: pkg.version || null,
        patchState: null,
        binaryMode: 'n/a',
        backupPath: null,
        source,
        error: `app.asar 结构不符合独立桌面版要求（期望 main=dist/main.js 且包含 dist/preload.js，实际 main=${main || '空'}）。`,
      };
    }
    version = String(pkg.version || 'unknown');
  } catch (error) {
    return {
      inputPath: cleaned,
      resourcesPath: canonicalResources,
      rootPath,
      kind: 'invalid',
      version: null,
      patchState: null,
      binaryMode: 'n/a',
      backupPath: null,
      source,
      error: `无法读取或校验 app.asar：${(error as Error).message}`,
    };
  }

  // Detect macOS clone created by macos-clone.mjs
  const bundleId = /\.app$/i.test(rootPath) ? readBundleId(rootPath, platform) : undefined;
  const isMacClone = Boolean(bundleId && bundleId.endsWith(BUNDLE_ID_SUFFIX));

  // Check Windows language_server.exe endpoint mode
  const binaryPath = path.join(canonicalResources, 'bin', 'language_server.exe');
  let binaryMode: BinaryMode = 'n/a';
  if (exists(binaryPath) && fs.lstatSync(binaryPath).isFile()) {
    try {
      const plan = planLanguageServerBinary(fs.readFileSync(binaryPath), false);
      binaryMode = plan.mode;
    } catch {
      binaryMode = 'unknown';
    }
  }

  // Determine patch state via saved deployment state & current fingerprint
  let patchState: PatchState = isMacClone ? 'clone-ready' : 'unpatched';
  let backupPath: string | null = null;
  let hint: string | undefined;

  if (!isMacClone) {
    const { state, invalid } = tryReadDeployState(canonicalResources, { stateHome: options.stateHome });
    if (invalid) {
      patchState = 'modified-unknown';
      hint = '备份状态文件校验失败，暂不可直接还原。';
    } else if (state) {
      try {
        const currentFp = fingerprint(canonicalResources);
        if (JSON.stringify(currentFp) === JSON.stringify(state.patched)) {
          patchState = 'patched';
          backupPath = state.backupPath;
        } else if (state.version !== version) {
          patchState = 'updated-upstream';
          backupPath = state.backupPath;
          hint = `检测到官方版本已从 ${state.version} 更新至 ${version}，请直接重新安装补丁（切勿还原旧备份）。`;
        } else {
          patchState = 'modified-unknown';
          backupPath = state.backupPath;
          hint = '安装文件在打补丁后被外部改动，还原功能已出于安全被锁定。';
        }
      } catch {
        patchState = 'modified-unknown';
      }
    } else {
      // Check if an untracked/older patch marker exists inside dist/main.js
      try {
        const mainText = asar.extractFile(archivePath, path.normalize('dist/main.js')).toString('utf8');
        if (mainText.includes('antigravity-model-patch:') || mainText.includes('./modelPatch/')) {
          patchState = 'modified-unknown';
          hint = '检测到 app.asar 中已存在无备份记录的旧补丁，建议先重装干净的官方原版后再安装。';
        }
      } catch {
        // Ignore; preflight will surface detailed errors
      }
    }
  } else {
    hint = '这是由本工具创建的 macOS 独立克隆副本（本地 Ad-hoc 签名），原版官方应用未受影响。';
  }

  return {
    inputPath: cleaned,
    resourcesPath: canonicalResources,
    rootPath,
    kind: isMacClone ? 'macos-clone' : 'standalone',
    version,
    patchState,
    binaryMode,
    backupPath,
    bundleId,
    source,
    hint,
  };
}

/**
 * Discover all existing Antigravity installations on the current platform.
 * Deduplicates canonical paths and orders supported standalone/clone targets first.
 */
export function discoverInstallations(
  options: {
    platform?: PlatformKind;
    env?: NodeJS.ProcessEnv;
    home?: string;
    stateHome?: string;
    extraCandidates?: string[];
  } = {},
): DetectedInstallation[] {
  const candidates = [
    ...(options.extraCandidates || []),
    ...getAutoCandidatePaths(options),
  ];
  const seen = new Set<string>();
  const results: DetectedInstallation[] = [];

  for (const candidate of candidates) {
    if (!exists(candidate)) continue;
    const inspected = inspectInstallationPath(candidate, {
      ...options,
      source: 'auto',
    });
    const dedupKey = (inspected.resourcesPath || inspected.rootPath || candidate).toLowerCase();
    if (seen.has(dedupKey)) continue;
    seen.add(dedupKey);
    if (inspected.kind !== 'invalid') {
      results.push(inspected);
    }
  }

  const order: Record<DetectedInstallation['kind'], number> = {
    standalone: 0,
    'macos-clone': 1,
    ide: 2,
    invalid: 3,
  };
  return results.sort((a, b) => order[a.kind] - order[b.kind]);
}

export function formatPatchStateLabel(state: PatchState | null): string {
  switch (state) {
    case 'unpatched':
      return '官方原版（未安装补丁）';
    case 'patched':
      return '已安装补丁（含可验证原版备份）';
    case 'updated-upstream':
      return '官方已升级（需重新安装补丁）';
    case 'modified-unknown':
      return '文件已被外部修改或含无备份旧补丁';
    case 'clone-ready':
      return 'macOS 克隆副本（已打补丁并重签名）';
    default:
      return '未知状态';
  }
}

export function formatBinaryModeLabel(mode: BinaryMode): string {
  switch (mode) {
    case 'fixed':
      return '已修补为本地代理端口 50999 (fixed)';
    case 'dynamic':
      return '原版远程端点 (dynamic，可选修补)';
    case 'unknown':
      return '未识别的二进制布局 (unknown)';
    case 'n/a':
      return '不适用（非 Windows 或无此文件）';
  }
}
