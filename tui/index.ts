#!/usr/bin/env bun
import path from 'node:path';
import { getEmbeddedPayloadMeta } from './payload';
import {
  discoverInstallations,
  formatBinaryModeLabel,
  formatPatchStateLabel,
  getDirectoryGuide,
  inspectInstallationPath,
  normalizePlatform,
} from './paths';
import {
  runDiagnostics,
  runInstall,
  runInternalPackAsar,
  runPreflightCheck,
  runUninstall,
} from './installer';
import {
  confirmYamlImport,
  defaultDataDirectory,
  exportPortableBundle,
  exportProvidersYaml,
  importPortableBundle,
  previewYamlImport,
} from './dataExchange';
import { launchInteractiveTui } from './ui/app';

export interface ParsedTuiArgs {
  mode:
    | 'tui'
    | 'internal-pack-asar'
    | 'help'
    | 'version'
    | 'detect'
    | 'check'
    | 'install'
    | 'uninstall'
    | 'doctor'
    | 'export-yaml'
    | 'import-yaml'
    | 'export-bundle'
    | 'import-bundle';
  resources?: string;
  dataDir?: string;
  stateHome?: string;
  patchLanguageServer?: boolean;
  macClone?: boolean;
  macCloneTarget?: string;
  json?: boolean;
  filePath?: string;
  providerRecordId?: string;
  importMode?: 'merge' | 'replace';
  includeRedactedLegacy?: boolean;
  packArgs?: [string, string, string];
}

export function parseTuiArgs(argv: string[]): ParsedTuiArgs {
  if (argv[0] === '--internal-pack-asar') {
    if (argv.length !== 4) {
      throw new Error('USAGE: --internal-pack-asar requires <source> <candidate> <planJson>.');
    }
    return {
      mode: 'internal-pack-asar',
      packArgs: [argv[1], argv[2], argv[3]],
    };
  }

  const parsed: ParsedTuiArgs = { mode: 'tui' };
  const setMode = (next: ParsedTuiArgs['mode']) => {
    if (parsed.mode !== 'tui' && parsed.mode !== next) {
      throw new Error(`USAGE: 命令参数冲突（不能同时指定 --${parsed.mode} 与 --${next}）。`);
    }
    parsed.mode = next;
  };
  const takeValue = (flag: string, index: number): string => {
    const val = argv[index + 1];
    if (!val || val.startsWith('--')) throw new Error(`USAGE: ${flag} 需要一个参数值。`);
    return val;
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') setMode('help');
    else if (arg === '--version' || arg === '-v') setMode('version');
    else if (arg === '--detect') setMode('detect');
    else if (arg === '--check') setMode('check');
    else if (arg === '--install') setMode('install');
    else if (arg === '--uninstall' || arg === '--restore') setMode('uninstall');
    else if (arg === '--doctor') setMode('doctor');
    else if (arg === '--export-yaml') {
      setMode('export-yaml');
      parsed.filePath = takeValue(arg, i++);
    } else if (arg === '--import-yaml') {
      setMode('import-yaml');
      parsed.filePath = takeValue(arg, i++);
    } else if (arg === '--export-bundle') {
      setMode('export-bundle');
      parsed.filePath = takeValue(arg, i++);
    } else if (arg === '--import-bundle') {
      setMode('import-bundle');
      parsed.filePath = takeValue(arg, i++);
    } else if (arg === '--resources') {
      parsed.resources = takeValue(arg, i++);
    } else if (arg === '--data-dir') {
      parsed.dataDir = takeValue(arg, i++);
    } else if (arg === '--state-home') {
      parsed.stateHome = takeValue(arg, i++);
    } else if (arg === '--provider') {
      parsed.providerRecordId = takeValue(arg, i++);
    } else if (arg === '--mode') {
      const m = takeValue(arg, i++);
      if (m !== 'merge' && m !== 'replace') throw new Error('USAGE: --mode 仅支持 merge 或 replace。');
      parsed.importMode = m;
    } else if (arg === '--patch-language-server') {
      parsed.patchLanguageServer = true;
    } else if (arg === '--mac-clone') {
      parsed.macClone = true;
    } else if (arg === '--mac-clone-target') {
      parsed.macCloneTarget = takeValue(arg, i++);
    } else if (arg === '--include-redacted-legacy') {
      parsed.includeRedactedLegacy = true;
    } else if (arg === '--json') {
      parsed.json = true;
    } else {
      throw new Error(`USAGE: 未知参数：${arg}（使用 --help 查看帮助）`);
    }
  }
  return parsed;
}

export function formatHelpText(): string {
  const meta = getEmbeddedPayloadMeta();
  const guide = getDirectoryGuide(normalizePlatform());
  return [
    `Antigravity Custom Model Enabler - 跨平台安装与数据管理工具 v${meta.addonVersion}`,
    '',
    '直接双击或在终端运行（不带参数）即可进入交互式可点击 TUI 界面。',
    '',
    '可选命令行参数：',
    '  --resources PATH               指定 Antigravity 安装目录或 resources 目录',
    '  --data-dir DIR                 指定配置数据目录（默认 ~/.gemini/antigravity）',
    '  --detect                       检测已安装的 Antigravity 目录并输出状态',
    '  --check                        执行只读安装前安全预检（不修改任何文件）',
    '  --install                      执行事务性安装（可配 --patch-language-server 或 --mac-clone）',
    '  --uninstall / --restore        卸载补丁并还原官方原版（保留用户模型数据）',
    '  --doctor [--json]              运行只读环境与配置诊断',
    '  --export-yaml FILE             导出 providers.yaml（不含密钥，可加 --provider UUID）',
    '  --import-yaml FILE             导入 providers.yaml（可加 --mode merge|replace）',
    '  --export-bundle FILE           导出完整可迁移配置数据包 .json（含身份映射，不含密钥）',
    '  --import-bundle FILE           校验并恢复配置数据包 .json（导入前自动备份）',
    '  --version / -v                 显示版本与内置补丁包信息',
    '  --help / -h                    显示此帮助信息',
    '',
    `${guide.title}：`,
    ...guide.expectedFiles.map((f) => `  - ${f}`),
  ].join('\n');
}

function resolveCliTargetResources(explicit?: string, stateHome?: string): string {
  if (explicit) {
    const inspected = inspectInstallationPath(explicit, { stateHome, source: 'manual' });
    if (inspected.kind !== 'standalone' && inspected.kind !== 'macos-clone') {
      throw new Error(inspected.error || `无法识别目录：${explicit}`);
    }
    return inspected.resourcesPath!;
  }
  const found = discoverInstallations({ stateHome }).find(
    (item) => item.kind === 'standalone' || item.kind === 'macos-clone',
  );
  if (!found?.resourcesPath) {
    throw new Error('未能自动识别到 Antigravity 目录，请使用 --resources PATH 手动指定。');
  }
  return found.resourcesPath;
}

export async function runMain(argv: string[] = process.argv.slice(2)): Promise<number> {
  const args = parseTuiArgs(argv);

  if (args.mode === 'internal-pack-asar' && args.packArgs) {
    await runInternalPackAsar(args.packArgs[0], args.packArgs[1], args.packArgs[2]);
    return 0;
  }

  if (args.mode === 'help') {
    console.log(formatHelpText());
    return 0;
  }

  if (args.mode === 'version') {
    const meta = getEmbeddedPayloadMeta();
    const out = {
      addonVersion: meta.addonVersion,
      embeddedPayload: meta.embedded,
      fileCount: meta.fileCount ?? null,
      builtAt: meta.builtAt ?? null,
      platform: process.platform,
      arch: process.arch,
    };
    console.log(args.json ? JSON.stringify(out, null, 2) : `antigravity-add-model TUI v${meta.addonVersion} (${meta.embedded ? 'standalone binary' : 'workspace'})`);
    return 0;
  }

  const dataDir = args.dataDir ? path.resolve(args.dataDir) : defaultDataDirectory();

  if (args.mode === 'detect') {
    const list = args.resources
      ? [inspectInstallationPath(args.resources, { stateHome: args.stateHome, source: 'manual' })]
      : discoverInstallations({ stateHome: args.stateHome });
    if (args.json) {
      console.log(JSON.stringify(list, null, 2));
    } else if (list.length === 0) {
      console.log('未自动检测到 Antigravity 目录。');
    } else {
      for (const item of list) {
        console.log(
          `[${item.kind}] ${item.rootPath} (v${item.version || '?'}) | ${formatPatchStateLabel(item.patchState)} | ${formatBinaryModeLabel(item.binaryMode)}`,
        );
        if (item.error) console.log(`  错误: ${item.error}`);
      }
    }
    return list.some((i) => i.kind === 'standalone' || i.kind === 'macos-clone') ? 0 : 1;
  }

  if (args.mode === 'check') {
    const resources = resolveCliTargetResources(args.resources, args.stateHome);
    const summary = await runPreflightCheck({
      resources,
      patchLanguageServer: args.patchLanguageServer,
      stateHome: args.stateHome,
    });
    console.log(
      args.json
        ? JSON.stringify(summary, null, 2)
        : `CHECK PASSED: Antigravity v${summary.version} at ${summary.resources} (binaryMode=${summary.binaryMode})`,
    );
    return 0;
  }

  if (args.mode === 'install') {
    const resources = resolveCliTargetResources(args.resources, args.stateHome);
    const result = await runInstall(
      {
        resources,
        patchLanguageServer: args.patchLanguageServer,
        macClone: args.macClone,
        macCloneTarget: args.macCloneTarget,
        stateHome: args.stateHome,
      },
      args.json ? undefined : (evt) => console.log(`[${evt.step}/${evt.total}] ${evt.message}`),
    );
    if (args.json) console.log(JSON.stringify(result, null, 2));
    else console.log(`INSTALLED: v${result.version} (${result.mode}) at ${result.targetApp || result.resources}`);
    return 0;
  }

  if (args.mode === 'uninstall') {
    const resources = resolveCliTargetResources(args.resources, args.stateHome);
    const inspected = inspectInstallationPath(resources, { stateHome: args.stateHome });
    const mode = inspected.kind === 'macos-clone' ? 'macos-clone-remove' : 'restore';
    const result = await runUninstall(
      { resources, mode, stateHome: args.stateHome },
      args.json ? undefined : (evt) => console.log(`[${evt.step}/${evt.total}] ${evt.message}`),
    );
    if (args.json) console.log(JSON.stringify(result, null, 2));
    else console.log(`UNINSTALLED (${result.mode}): ${result.target}`);
    return 0;
  }

  if (args.mode === 'doctor') {
    const resources = args.resources
      ? inspectInstallationPath(args.resources, { stateHome: args.stateHome }).resourcesPath
      : discoverInstallations({ stateHome: args.stateHome }).find((i) => i.resourcesPath)?.resourcesPath ?? null;
    const report = await runDiagnostics({
      resources,
      dataDirectory: dataDir,
      stateHome: args.stateHome,
    });
    if (args.json) {
      console.log(JSON.stringify(report, null, 2));
    } else {
      for (const check of report.checks) {
        console.log(`[${check.status.toUpperCase()}] ${check.name}: ${check.message}`);
      }
    }
    return report.healthy ? 0 : 1;
  }

  if (args.mode === 'export-yaml' && args.filePath) {
    const res = exportProvidersYaml({
      dataDirectory: dataDir,
      outputPath: args.filePath,
      providerRecordId: args.providerRecordId,
    });
    console.log(
      args.json
        ? JSON.stringify({ outputPath: res.outputPath, providerCount: res.providerCount, modelCount: res.modelCount }, null, 2)
        : `EXPORTED YAML: ${res.outputPath} (${res.providerCount} providers, ${res.modelCount} models)`,
    );
    return 0;
  }

  if (args.mode === 'import-yaml' && args.filePath) {
    const handle = previewYamlImport({
      dataDirectory: dataDir,
      sourcePath: args.filePath,
      mode: args.importMode ?? 'merge',
    });
    const res = confirmYamlImport({ dataDirectory: dataDir, previewHandle: handle });
    console.log(
      args.json
        ? JSON.stringify(res, null, 2)
        : `IMPORTED YAML: ${res.providerCount} providers, ${res.modelCount} models${res.backupPath ? ` (backup: ${res.backupPath})` : ''}`,
    );
    return 0;
  }

  if (args.mode === 'export-bundle' && args.filePath) {
    const res = exportPortableBundle({
      dataDirectory: dataDir,
      outputPath: args.filePath,
      includeRedactedLegacy: Boolean(args.includeRedactedLegacy),
    });
    console.log(
      args.json
        ? JSON.stringify({ outputPath: res.outputPath, fileNames: res.fileNames }, null, 2)
        : `EXPORTED BUNDLE: ${res.outputPath} (${res.fileNames.join(', ')})`,
    );
    return 0;
  }

  if (args.mode === 'import-bundle' && args.filePath) {
    const res = importPortableBundle({
      dataDirectory: dataDir,
      sourcePath: args.filePath,
    });
    console.log(
      args.json
        ? JSON.stringify(res, null, 2)
        : `IMPORTED BUNDLE: ${res.restoredFiles.join(', ')}${res.backupPath ? ` (backup: ${res.backupPath})` : ''}`,
    );
    return 0;
  }

  await launchInteractiveTui({
    initialResources: args.resources,
    initialDataDir: args.dataDir,
    stateHome: args.stateHome,
  });
  return 0;
}

export async function waitForKeyBeforeExit(): Promise<void> {
  if (!process.stdin.isTTY || !process.stdout.isTTY) return;
  console.log('\n按任意键退出...');
  await new Promise<void>((resolve) => {
    try {
      process.stdin.setRawMode(true);
    } catch {
      resolve();
      return;
    }
    process.stdin.resume();
    process.stdin.once('data', () => {
      try {
        process.stdin.setRawMode(false);
      } catch {
        // ignore
      }
      process.stdin.pause();
      resolve();
    });
  });
}

// Execute automatically only when run directly as `bun run tui/index.ts` (never in compiled entry.ts or tests)
const bunGlobal = (globalThis as { Bun?: { main?: string } }).Bun;
const isCompiled = /\$bunfs|[\\/]~BUN[\\/]/i.test(import.meta.url);
const isDirectDevRun =
  !isCompiled &&
  Boolean(bunGlobal?.main) &&
  bunGlobal?.main === (import.meta as { path?: string }).path;

if (isDirectDevRun) {
  runMain()
    .then((code) => {
      process.exitCode = code;
    })
    .catch(async (error) => {
      console.error((error as Error)?.message || String(error));
      process.exitCode = 1;
      if (process.argv.length <= 2 && process.stdin.isTTY) {
        await waitForKeyBeforeExit();
      }
    });
}
