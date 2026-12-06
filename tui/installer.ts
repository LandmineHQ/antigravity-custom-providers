import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import {
  deploy,
  packPreservingUnpacked,
  preflight,
  removeRestoreData,
} from '../scripts/deploy.mjs';
import { cloneMacApp } from '../scripts/macos-clone.mjs';
import {
  classifyUpdateProcesses,
  listWindowsProcesses,
} from '../scripts/update-preflight.mjs';
import { languageServerEndpointCheck } from '../scripts/doctor.mjs';
import { readModelConfig } from '../src/modelStore';
import { validateCustomModel } from '../src/schemaValidator';
import { parseProviderConfig } from '../src/providerConfig';
import { getEmbeddedPayloadMeta, isCompiledBinary, withMaterializedPayload } from './payload';
import { inspectInstallationPath, normalizePlatform } from './paths';
import type {
  BinaryMode,
  DiagnosticCheck,
  DiagnosticReport,
  EmbeddedPayloadArchive,
  InstallProgressEvent,
  InstallResult,
  PlatformKind,
  PreflightSummary,
  ProcessCheckResult,
  UninstallResult,
} from './types';

const execFileAsync = promisify(execFile);
const BUNDLE_ID_SUFFIX = '.addmodel';

/**
 * Worker executed by a child process (`--internal-pack-asar <source> <candidate> <planJson>`)
 * so `@electron/asar` runs with `cwd = source` inside compiled Bun binaries without requiring Node.js.
 */
export async function runInternalPackAsar(
  source: string,
  candidate: string,
  planFile: string,
): Promise<void> {
  const entries = JSON.parse(fs.readFileSync(planFile, 'utf8'));
  await packPreservingUnpacked(source, candidate, entries);
}

/**
 * Create a runtime-appropriate isolated ASAR packer for `deploy.mjs`.
 * - Compiled Bun binary: re-invokes `process.execPath --internal-pack-asar ...`
 * - Bun dev mode (`bun run tui/index.ts`): re-invokes `bun run tui/index.ts --internal-pack-asar ...`
 * - Node (Vitest / Node ESM): returns undefined so `deploy.mjs`'s native Node child packer runs
 */
export function createIsolatedPacker():
  | ((source: string, candidate: string, entries: unknown) => Promise<void>)
  | undefined {
  const isBunRuntime = typeof (globalThis as { Bun?: unknown }).Bun !== 'undefined';
  if (!isBunRuntime && !isCompiledBinary()) {
    return undefined;
  }

  return async (source: string, candidate: string, entries: unknown) => {
    const plan = path.join(path.dirname(source), 'unpacked-plan.json');
    fs.writeFileSync(plan, JSON.stringify(entries));
    const args = isCompiledBinary()
      ? ['--internal-pack-asar', source, candidate, plan]
      : [
          'run',
          path.resolve(path.dirname(fileURLToPath(import.meta.url)), 'index.ts'),
          '--internal-pack-asar',
          source,
          candidate,
          plan,
        ];
    await execFileAsync(process.execPath, args, {
      cwd: source,
      windowsHide: true,
      maxBuffer: 2 * 1024 * 1024,
    });
  };
}

/**
 * Read-only check for running Antigravity or language-server processes.
 * NEVER kills or terminates any process.
 */
export async function checkRunningProcesses(
  installationRoot: string | null,
  options: { platform?: PlatformKind; env?: NodeJS.ProcessEnv } = {},
): Promise<ProcessCheckResult> {
  const platform = options.platform ?? normalizePlatform();
  if (platform === 'win32') {
    if (!installationRoot || !fs.existsSync(installationRoot)) {
      return {
        supported: true,
        running: [],
        otherInstallations: [],
        unverifiable: [],
        warning: '尚未选定有效的安装目录，无法按目录匹配进程。',
      };
    }
    try {
      const processes = await listWindowsProcesses({ platform: 'win32', env: options.env });
      const classified = classifyUpdateProcesses(installationRoot, processes, { platform: 'win32' });
      const totalBlocking =
        classified.matching.length +
        classified.otherInstallations.length +
        classified.unverifiable.length;
      return {
        supported: true,
        running: classified.matching,
        otherInstallations: classified.otherInstallations,
        unverifiable: classified.unverifiable,
        warning:
          totalBlocking > 0
            ? '检测到正在运行的 Antigravity 或语言服务器进程。请先手动完全退出 Antigravity（含托盘图标），本工具不会强制结束进程。'
            : undefined,
      };
    } catch (error) {
      return {
        supported: true,
        running: [],
        otherInstallations: [],
        unverifiable: [],
        error: `无法自动检测 Windows 进程：${(error as Error).message}。请手动确认 Antigravity 已完全退出。`,
      };
    }
  }

  // POSIX read-only best-effort check (never terminates anything)
  try {
    const { stdout } = await execFileAsync('ps', ['-eo', 'pid=,comm='], {
      timeout: 5000,
      maxBuffer: 1024 * 1024,
    });
    const running: { pid: number; name: string }[] = [];
    for (const line of stdout.split(/\r?\n/)) {
      const match = /^\s*(\d+)\s+(.+)$/.exec(line);
      if (!match) continue;
      const pid = Number(match[1]);
      const name = path.basename(match[2].trim());
      if (pid === process.pid) continue;
      if (/^(?:antigravity|language_server(?:_[a-z0-9_]+)?)$/i.test(name)) {
        running.push({ pid, name });
      }
    }
    return {
      supported: true,
      running,
      otherInstallations: [],
      unverifiable: [],
      warning:
        running.length > 0
          ? '检测到正在运行的 Antigravity 或语言服务器进程。请先手动完全退出 Antigravity，本工具不会强制结束进程。'
          : undefined,
    };
  } catch {
    return {
      supported: false,
      running: [],
      otherInstallations: [],
      unverifiable: [],
      warning: '请手动确认 Antigravity 及语言服务器已完全关闭。',
    };
  }
}

export interface InstallerRunOptions {
  resources: string;
  patchLanguageServer?: boolean;
  macClone?: boolean;
  macCloneTarget?: string;
  stateHome?: string;
  platform?: PlatformKind;
  env?: NodeJS.ProcessEnv;
  payloadOverrides?: { archive?: EmbeddedPayloadArchive; distDir?: string; yamlRoot?: string };
}

/** Non-destructive installation preflight check (equivalent to `deploy.mjs --check`). */
export async function runPreflightCheck(options: InstallerRunOptions): Promise<PreflightSummary> {
  return await withMaterializedPayload(async (payload) => {
    const info = preflight({
      resources: options.resources,
      dist: payload.dist,
      yamlRoot: payload.yamlRoot,
      patchLanguageServer: Boolean(options.patchLanguageServer),
      stateHome: options.stateHome,
      platform: options.platform,
      env: options.env,
    });
    const isReapply = Boolean(
      info.state && JSON.stringify(info.state.patched) === JSON.stringify(info.current),
    );
    return {
      resources: info.resources || options.resources,
      version: info.version,
      binaryMode: (info.plan?.mode ?? 'n/a') as BinaryMode,
      willPatchBinary: Boolean(info.plan?.bytes),
      isReapply,
      payloadSource: payload.source,
      payloadFileCount: payload.fileCount,
      hooksVerified: [
        'dist/main.js -> app.whenReady() 启动钩子',
        'dist/languageServer.js -> startLanguageServer 本地推理端点参数',
        'dist/preload.js -> 设置界面安全注入脚本',
      ],
    };
  }, options.payloadOverrides);
}

/** Transactional installation (in-place or macOS ad-hoc signed clone). */
export async function runInstall(
  options: InstallerRunOptions,
  onProgress?: (event: InstallProgressEvent) => void,
): Promise<InstallResult> {
  const emit = (step: number, total: number, message: string) => {
    onProgress?.({ step, total, message });
  };

  return await withMaterializedPayload(async (payload) => {
    const pack = createIsolatedPacker();

    if (options.macClone) {
      const total = 4;
      emit(1, total, '已校验内置补丁包完整性，准备克隆官方 .app 应用包...');
      const sourceApp = /\.app[\\/]Contents[\\/]Resources$/i.test(options.resources)
        ? path.dirname(path.dirname(options.resources))
        : options.resources;
      emit(2, total, '正在复制官方 .app 并写入补丁（官方原版不会被修改）...');
      const cloneResult = await cloneMacApp(
        {
          source: sourceApp,
          target: options.macCloneTarget || undefined,
        },
        {
          patch: (resources: string, userDataDir: string) =>
            deploy(
              {
                resources,
                userDataDir,
                dist: payload.dist,
                yamlRoot: payload.yamlRoot,
                stateHome: options.stateHome,
              },
              pack ? { pack } : {},
            ),
        },
      );
      emit(3, total, '已完成 ElectronAsarIntegrity 更新与 Ad-hoc 代码重签名校验。');
      emit(4, total, `克隆副本已就绪：${cloneResult.target}`);
      return {
        mode: 'macos-clone',
        resources: path.join(cloneResult.target, 'Contents', 'Resources'),
        targetApp: cloneResult.target,
        sourceApp: cloneResult.source,
        bundleId: cloneResult.bundleId,
        version: cloneResult.version || 'unknown',
        binaryMode: 'n/a',
        backup: null,
      };
    }

    const total = 4;
    emit(1, total, `已校验补丁包（${payload.fileCount} 个文件，来源：${payload.source === 'embedded' ? '二进制内置' : '工作区'}）`);
    emit(2, total, '正在执行 AST 安全预检、解包原版 app.asar 并写入扩展模块...');
    const result = await deploy(
      {
        resources: options.resources,
        dist: payload.dist,
        yamlRoot: payload.yamlRoot,
        patchLanguageServer: Boolean(options.patchLanguageServer),
        stateHome: options.stateHome,
        platform: options.platform,
        env: options.env,
      },
      pack ? { pack } : {},
    );
    emit(3, total, '已完成新 app.asar 完整性校验与原子替换，并保留原版备份。');
    emit(4, total, `安装完成：Antigravity ${result.version}`);
    return {
      mode: 'in-place',
      resources: result.resources || options.resources,
      version: result.version,
      binaryMode: (result.binaryMode ?? 'n/a') as BinaryMode,
      backup: result.backup ?? null,
    };
  }, options.payloadOverrides);
}

/** Transactional restore or safe macOS clone removal. */
export async function runUninstall(
  options: {
    resources: string;
    mode: 'restore' | 'macos-clone-remove' | 'cleanup-obsolete';
    stateHome?: string;
    platform?: PlatformKind;
    env?: NodeJS.ProcessEnv;
  },
  onProgress?: (event: InstallProgressEvent) => void,
): Promise<UninstallResult> {
  const emit = (step: number, total: number, message: string) => {
    onProgress?.({ step, total, message });
  };

  if (options.mode === 'macos-clone-remove') {
    emit(1, 3, '正在校验目标是否为本工具创建的 macOS 克隆副本...');
    const inspected = inspectInstallationPath(options.resources, {
      platform: options.platform,
      env: options.env,
      stateHome: options.stateHome,
    });
    if (
      inspected.kind !== 'macos-clone' ||
      !inspected.bundleId?.endsWith(BUNDLE_ID_SUFFIX) ||
      !inspected.rootPath.endsWith('.app')
    ) {
      throw new Error(
        'REFUSE_REMOVE: 目标不是由本工具创建的 .addmodel 克隆副本，已拒绝删除以保护官方应用。',
      );
    }
    emit(2, 3, `正在移除克隆应用：${inspected.rootPath}`);
    fs.rmSync(inspected.rootPath, { recursive: true, force: true });
    if (inspected.resourcesPath) {
      removeRestoreData(inspected.resourcesPath, { stateHome: options.stateHome });
    }
    emit(3, 3, '克隆副本已移除，官方原版 Antigravity 未受影响，用户模型配置已保留。');
    return {
      mode: 'macos-clone-remove',
      target: inspected.rootPath,
      version: inspected.version,
    };
  }

  if (options.mode === 'cleanup-obsolete') {
    emit(1, 2, '正在清理已过期的旧版本备份记录（不会修改当前应用文件）...');
    removeRestoreData(options.resources, { stateHome: options.stateHome });
    emit(2, 2, '已清理过期备份记录。');
    return {
      mode: 'cleanup-obsolete',
      target: options.resources,
    };
  }

  emit(1, 3, '正在校验当前补丁指纹与已保存的原版 SHA-256 备份...');
  const result = await deploy({
    resources: options.resources,
    restore: true,
    stateHome: options.stateHome,
    platform: options.platform,
    env: options.env,
  });
  emit(2, 3, '已原子还原 app.asar、原生文件及语言服务器，并清理部署备份。');
  emit(3, 3, '卸载还原完成！用户配置目录（~/.gemini/antigravity）已完整保留。');
  return {
    mode: 'restore',
    target: result.resources || options.resources,
    version: result.version,
  };
}

/** Comprehensive read-only environment & configuration diagnostic report. */
export async function runDiagnostics(options: {
  resources?: string | null;
  dataDirectory?: string;
  proxyUrl?: string;
  stateHome?: string;
  platform?: PlatformKind;
  env?: NodeJS.ProcessEnv;
  payloadOverrides?: { archive?: EmbeddedPayloadArchive; distDir?: string; yamlRoot?: string };
}): Promise<DiagnosticReport> {
  const checks: DiagnosticCheck[] = [];
  const add = (name: string, status: DiagnosticCheck['status'], message: string) =>
    checks.push({ name, status, message });

  const dataDirectory = path.resolve(
    options.dataDirectory || path.join(os.homedir(), '.gemini', 'antigravity'),
  );
  const meta = getEmbeddedPayloadMeta();
  const platform = options.platform ?? normalizePlatform();

  // 1. Payload integrity
  try {
    await withMaterializedPayload((payload) => {
      add(
        '补丁包完整性',
        'ok',
        `${payload.source === 'embedded' ? '二进制内置' : '工作区'}补丁完整，共 ${payload.fileCount} 个核心与 YAML 运行时文件（v${payload.version}）`,
      );
    }, options.payloadOverrides);
  } catch (error) {
    add('补丁包完整性', 'error', (error as Error).message);
  }

  // 2. Installation preflight
  if (options.resources) {
    const inspected = inspectInstallationPath(options.resources, {
      platform,
      env: options.env,
      stateHome: options.stateHome,
    });
    if (inspected.kind === 'macos-clone') {
      add('安装目标', 'ok', `macOS 克隆副本 (${inspected.version || '未知版本'})：${inspected.rootPath}`);
    } else if (inspected.kind === 'ide') {
      add('安装目标', 'warning', inspected.error || '检测到 Antigravity IDE，不适用独立版补丁。');
    } else if (inspected.kind === 'invalid') {
      add('安装目标', 'error', inspected.error || '安装目录无效。');
    } else {
      try {
        const pre = await runPreflightCheck({
          resources: inspected.resourcesPath!,
          stateHome: options.stateHome,
          platform,
          env: options.env,
          payloadOverrides: options.payloadOverrides,
        });
        add(
          '安装目标预检',
          'ok',
          `独立桌面版 v${pre.version} 预检通过（${pre.isReapply ? '已安装补丁，可覆盖更新或还原' : '官方原版，可安全安装'}）`,
        );
        const endpointCheck = languageServerEndpointCheck(pre.binaryMode);
        if (endpointCheck) {
          add(
            'Windows 模型目录端点',
            endpointCheck.status as DiagnosticCheck['status'],
            pre.binaryMode === 'dynamic'
              ? '当前 language_server.exe 仍指向远程 Cloud Code 端点。如原生模型列表中缺少自定义模型，可在安装向导中勾选「修补 language_server.exe」（需占用本地 50999 端口）。'
              : 'language_server.exe 已配置为本地代理端口 50999。',
          );
        }
      } catch (error) {
        add('安装目标预检', 'error', (error as Error).message);
      }
    }
  } else {
    add('安装目标', 'info', '尚未选择 Antigravity 目录（可先在「目录检测」页识别或手动输入）。');
  }

  // 3. YAML configuration (`providers.yaml`)
  const yamlPath = path.join(dataDirectory, 'providers.yaml');
  if (fs.existsSync(yamlPath)) {
    try {
      const raw = fs.readFileSync(yamlPath, 'utf8');
      const parsed = parseProviderConfig(raw);
      const providerCount = Object.keys(parsed.config.providers).length;
      const modelCount = Object.values(parsed.config.providers).reduce(
        (sum, p) => sum + p.models.length,
        0,
      );
      const warnCount = parsed.diagnostics.length;
      add(
        'YAML 配置 (providers.yaml)',
        warnCount > 0 ? 'warning' : 'ok',
        `${providerCount} 个 Provider、${modelCount} 个模型、${parsed.config.routing.rules.length} 条路由规则${warnCount > 0 ? `（含 ${warnCount} 条诊断提示）` : ''}`,
      );
    } catch (error) {
      add('YAML 配置 (providers.yaml)', 'error', `YAML 配置校验失败：${(error as Error).message}`);
    }
  } else {
    add('YAML 配置 (providers.yaml)', 'info', '尚未创建 providers.yaml');
  }

  // 4. Legacy JSON configuration (`custom_models.json`)
  const legacyPath = path.join(dataDirectory, 'custom_models.json');
  if (fs.existsSync(legacyPath)) {
    try {
      const models = readModelConfig(legacyPath);
      let invalid = 0;
      let fallbackWarn = 0;
      for (const model of models) {
        if (model.fallbackModels !== undefined || model.fallbackModel !== undefined) fallbackWarn++;
        const copy = { ...model };
        delete copy.fallbackModels;
        delete copy.fallbackModel;
        if (!validateCustomModel(copy).valid) invalid++;
      }
      add(
        '旧版配置 (custom_models.json)',
        invalid > 0 ? 'error' : fallbackWarn > 0 ? 'warning' : 'ok',
        `${models.length} 个模型，${invalid} 个无效${fallbackWarn > 0 ? `，${fallbackWarn} 个含已弃用的 fallback 字段` : ''}`,
      );
    } catch {
      add('旧版配置 (custom_models.json)', 'error', '无法解析 custom_models.json，请检查 JSON 语法。');
    }
  } else {
    add('旧版配置 (custom_models.json)', 'info', '无旧版 custom_models.json');
  }

  // 5. Encrypted credentials presence (metadata only - NEVER decrypt or print values)
  const credPath = path.join(dataDirectory, 'provider_credentials.json');
  if (fs.existsSync(credPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(credPath, 'utf8')) as {
        version?: number;
        providers?: Record<string, unknown>;
      };
      const count =
        parsed && parsed.version === 1 && parsed.providers && typeof parsed.providers === 'object'
          ? Object.keys(parsed.providers).length
          : 0;
      add('凭据存储 (provider_credentials.json)', 'ok', `已存在加密凭据文件（含 ${count} 条 Provider 加密记录）`);
    } catch {
      add('凭据存储 (provider_credentials.json)', 'error', '凭据文件格式损坏，需在 Antigravity 设置中重新录入密钥。');
    }
  } else {
    add('凭据存储 (provider_credentials.json)', 'info', '暂无本地加密凭据文件（也可使用 apiKeyEnv 环境变量）');
  }

  // 6. Local proxy health probe
  const endpoint = options.proxyUrl || 'http://127.0.0.1:50999';
  try {
    const url = new URL(endpoint);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
      throw new Error('无效的代理 URL');
    }
    url.pathname = '/health';
    url.search = '';
    url.hash = '';
    const response = await fetch(url, { signal: AbortSignal.timeout(1500), redirect: 'error' });
    const value = await response.json();
    if (!response.ok || !value || typeof value !== 'object') throw new Error('非健康响应');
    add('本地模型代理 (127.0.0.1:50999)', 'ok', '代理健康端点已响应');
  } catch {
    add('本地模型代理 (127.0.0.1:50999)', 'info', '未检测到运行中的本地代理（打开 Antigravity 后通常自动启动）');
  }

  return {
    generatedAt: new Date().toISOString(),
    platform,
    arch: process.arch,
    addonVersion: meta.addonVersion,
    dataDirectory,
    resourcesPath: options.resources || null,
    healthy: !checks.some((c) => c.status === 'error'),
    checks,
  };
}
