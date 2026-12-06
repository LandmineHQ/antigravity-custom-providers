import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  displayWidth,
  padRight,
  paint,
  STYLE,
  TERM,
  truncateAnsi,
  truncatePlain,
  wrapText,
} from './ansi';
import { TerminalInputParser, type InputEvent } from './input';
import {
  hitTest,
  ScreenCanvas,
  ScreenFlusher,
  shouldUseAsciiBorders,
  type ButtonSpec,
  type ScreenFrame,
} from './screen';
import {
  discoverInstallations,
  formatBinaryModeLabel,
  formatPatchStateLabel,
  getDirectoryGuide,
  inspectInstallationPath,
  normalizePlatform,
  normalizeUserPath,
} from '../paths';
import {
  checkRunningProcesses,
  runDiagnostics,
  runInstall,
  runPreflightCheck,
  runUninstall,
} from '../installer';
import {
  confirmYamlImport,
  createLocalBackup,
  defaultDataDirectory,
  defaultExportPath,
  exportPortableBundle,
  exportProvidersYaml,
  importPortableBundle,
  inspectDataDirectory,
  previewPortableBundle,
  previewYamlImport,
  restoreLocalBackup,
} from '../dataExchange';
import { getEmbeddedPayloadMeta } from '../payload';
import type {
  DataDirectoryOverview,
  DetectedInstallation,
  DiagnosticReport,
  EmbeddedPayloadArchive,
  InstallResult,
  PlatformKind,
  PortableBundlePreview,
  PreflightSummary,
  ProcessCheckResult,
  UninstallResult,
  YamlImportPreview,
} from '../types';

export type TabId = 'detect' | 'install' | 'uninstall' | 'data' | 'doctor';
type InstallStep = 'options' | 'preflight' | 'running' | 'done';
type DataSubView = 'overview' | 'export-yaml' | 'import-yaml' | 'export-bundle' | 'import-bundle' | 'backup';

interface FocusTarget {
  id: string;
  kind: 'button' | 'input' | 'toggle' | 'item';
  activate: () => void;
  inputKey?: string;
}

export interface TuiAppOptions {
  platform?: PlatformKind;
  initialResources?: string;
  initialDataDir?: string;
  stateHome?: string;
  env?: NodeJS.ProcessEnv;
  home?: string;
  cwd?: string;
  payloadOverrides?: { archive?: EmbeddedPayloadArchive; distDir?: string; yamlRoot?: string };
  asciiBorders?: boolean;
  onExit?: () => void;
}

const TABS: { id: TabId; hotkey: string; label: string }[] = [
  { id: 'detect', hotkey: '1', label: '1 目录检测' },
  { id: 'install', hotkey: '2', label: '2 安装/更新' },
  { id: 'uninstall', hotkey: '3', label: '3 卸载/还原' },
  { id: 'data', hotkey: '4', label: '4 数据导入导出' },
  { id: 'doctor', hotkey: '5', label: '5 环境诊断' },
];

export class AntigravityTuiApp {
  readonly platform: PlatformKind;
  private readonly env: NodeJS.ProcessEnv;
  private readonly home: string;
  private readonly cwd: string;
  private readonly stateHome?: string;
  private readonly payloadOverrides?: TuiAppOptions['payloadOverrides'];
  private readonly asciiBorders: boolean;
  private readonly onExitCallback?: () => void;

  // Navigation & focus
  activeTab: TabId = 'detect';
  focusedId: string | null = null;
  private focusOrder: FocusTarget[] = [];
  private lastFrame: ScreenFrame | null = null;
  private scrollOffset = 0;
  private pendingFullClear = false;

  // Toast / status message
  toast: { level: 'info' | 'ok' | 'warn' | 'error'; message: string } | null = null;
  busy = false;
  exited = false;

  // Editable text inputs map
  inputs: Record<string, string> = {};

  // Tab 1: Detection & Manual input
  installations: DetectedInstallation[] = [];
  selectedInstallation: DetectedInstallation | null = null;
  showManualInput = false;
  manualValidationError: string | null = null;
  manualValidationHint: string | null = null;

  // Tab 2: Install Wizard
  installStep: InstallStep = 'options';
  patchLanguageServer = false;
  macInstallMode: 'clone' | 'in-place' = 'clone';
  processCheck: ProcessCheckResult | null = null;
  preflightSummary: PreflightSummary | null = null;
  installLogs: string[] = [];
  installResult: InstallResult | null = null;
  installError: string | null = null;

  // Tab 3: Uninstall
  uninstallConfirmPending = false;
  uninstallLogs: string[] = [];
  uninstallResult: UninstallResult | null = null;
  uninstallError: string | null = null;

  // Tab 4: Data Import / Export
  dataDirectory: string;
  editingDataDir = false;
  dataOverview: DataDirectoryOverview;
  dataSubView: DataSubView = 'overview';
  exportProviderRecordId: string | null = null; // null = all providers
  yamlImportMode: 'merge' | 'replace' = 'merge';
  yamlImportPreviewHandle: ReturnType<typeof previewYamlImport> | null = null;
  yamlImportPreview: YamlImportPreview | null = null;
  includeRedactedLegacy = false;
  bundleImportPreview: PortableBundlePreview | null = null;
  backupIncludeCredentials = false;
  selectedBackupPath: string | null = null;
  dataActionResult: { level: 'ok' | 'error'; lines: string[] } | null = null;

  // Tab 5: Diagnostics
  diagnosticReport: DiagnosticReport | null = null;
  diagnosticLoading = false;

  private renderListeners = new Set<() => void>();

  constructor(options: TuiAppOptions = {}) {
    this.platform = options.platform ?? normalizePlatform();
    this.env = options.env ?? process.env;
    this.home = options.home ?? os.homedir();
    this.cwd = options.cwd ?? process.cwd();
    this.stateHome = options.stateHome;
    this.payloadOverrides = options.payloadOverrides;
    this.asciiBorders = options.asciiBorders ?? shouldUseAsciiBorders(this.platform, this.env);
    this.onExitCallback = options.onExit;

    this.dataDirectory = options.initialDataDir
      ? path.resolve(options.initialDataDir)
      : defaultDataDirectory({ env: this.env, home: this.home });

    this.inputs = {
      manualPath: options.initialResources || '',
      macCloneTarget: path.join(this.home, 'Applications', 'Antigravity (add-model).app'),
      dataDirInput: this.dataDirectory,
      exportYamlPath: defaultExportPath('yaml', this.cwd),
      importYamlPath: '',
      exportBundlePath: defaultExportPath('bundle', this.cwd),
      importBundlePath: '',
      backupDirPath: '',
      restoreBackupPath: '',
    };

    this.dataOverview = inspectDataDirectory(this.dataDirectory);
    this.refreshInstallations(options.initialResources);
  }

  onRenderNeeded(listener: () => void): () => void {
    this.renderListeners.add(listener);
    return () => this.renderListeners.delete(listener);
  }

  private notifyRender(): void {
    for (const listener of this.renderListeners) listener();
  }

  private setToast(level: 'info' | 'ok' | 'warn' | 'error', message: string): void {
    this.toast = { level, message };
    this.notifyRender();
  }

  /** Re-scan default OS locations (and keep manual path if provided). */
  refreshInstallations(explicitPath?: string): void {
    const discovered = discoverInstallations({
      platform: this.platform,
      env: this.env,
      home: this.home,
      stateHome: this.stateHome,
      extraCandidates: explicitPath ? [explicitPath] : undefined,
    });
    this.installations = discovered;

    if (explicitPath) {
      const inspected = inspectInstallationPath(explicitPath, {
        platform: this.platform,
        env: this.env,
        home: this.home,
        stateHome: this.stateHome,
        source: 'manual',
      });
      if (inspected.kind === 'standalone' || inspected.kind === 'macos-clone') {
        this.selectInstallation(inspected);
        this.showManualInput = false;
        this.manualValidationError = null;
        this.manualValidationHint = null;
        return;
      }
      this.manualValidationError = inspected.error || '无法识别该路径。';
      this.manualValidationHint = inspected.hint || null;
      this.showManualInput = true;
    }

    const firstUsable = discovered.find((d) => d.kind === 'standalone' || d.kind === 'macos-clone') || null;
    if (firstUsable) {
      this.selectInstallation(firstUsable);
      this.showManualInput = false;
      this.setToast('ok', `已自动识别到 ${discovered.length} 个 Antigravity 目录`);
    } else {
      this.selectedInstallation = null;
      this.showManualInput = true;
      this.focusedId = 'input:manualPath';
      this.setToast(
        'warn',
        discovered.some((d) => d.kind === 'ide')
          ? '仅检测到 Antigravity IDE；如需独立桌面版请手动输入目录'
          : '未能自动识别到 Antigravity 目录，请参照下方说明手动输入路径',
      );
    }
  }

  selectInstallation(inst: DetectedInstallation): void {
    this.selectedInstallation = inst;
    this.installStep = 'options';
    this.preflightSummary = null;
    this.installResult = null;
    this.installError = null;
    this.installLogs = [];
    this.uninstallConfirmPending = false;
    this.uninstallResult = null;
    this.uninstallError = null;
    this.uninstallLogs = [];
    this.patchLanguageServer = inst.binaryMode === 'fixed';
    this.macInstallMode = this.platform === 'darwin' ? 'clone' : 'in-place';
  }

  submitManualPath(): void {
    const raw = this.inputs.manualPath || '';
    const inspected = inspectInstallationPath(raw, {
      platform: this.platform,
      env: this.env,
      home: this.home,
      stateHome: this.stateHome,
      source: 'manual',
    });
    if (inspected.kind === 'standalone' || inspected.kind === 'macos-clone') {
      // Merge into installations list
      const key = (inspected.resourcesPath || inspected.rootPath).toLowerCase();
      const idx = this.installations.findIndex(
        (item) => (item.resourcesPath || item.rootPath).toLowerCase() === key,
      );
      if (idx >= 0) this.installations[idx] = inspected;
      else this.installations.unshift(inspected);
      this.selectInstallation(inspected);
      this.manualValidationError = null;
      this.manualValidationHint = null;
      this.showManualInput = false;
      this.focusedId = 'btn:go-install';
      this.setToast('ok', `目录校验通过：Antigravity v${inspected.version || '未知'} (${inspected.resourcesPath})`);
    } else {
      this.manualValidationError = inspected.error || '目录验证失败。';
      this.manualValidationHint = inspected.hint || null;
      this.setToast('error', this.manualValidationError);
    }
    this.notifyRender();
  }

  switchTab(tab: TabId): void {
    if (this.busy) {
      this.setToast('warn', '正在执行操作，请等待当前任务完成...');
      return;
    }
    this.activeTab = tab;
    this.scrollOffset = 0;
    this.focusedId = null;
    this.pendingFullClear = true;
    if (tab === 'install' && this.selectedInstallation && !this.processCheck) {
      void this.triggerProcessCheck();
    }
    if (tab === 'data') {
      this.refreshDataOverview();
    }
    if (tab === 'doctor' && !this.diagnosticReport) {
      void this.triggerDiagnostics();
    }
    this.notifyRender();
  }

  async triggerProcessCheck(): Promise<void> {
    if (!this.selectedInstallation) return;
    this.processCheck = await checkRunningProcesses(this.selectedInstallation.rootPath, {
      platform: this.platform,
      env: this.env,
    });
    this.notifyRender();
  }

  async triggerPreflight(): Promise<void> {
    if (!this.selectedInstallation?.resourcesPath || this.busy) return;
    this.busy = true;
    this.installError = null;
    this.setToast('info', '正在执行安装前安全预检（不会修改任何文件）...');
    try {
      const summary = await runPreflightCheck({
        resources: this.selectedInstallation.resourcesPath,
        patchLanguageServer: this.platform === 'win32' && this.patchLanguageServer,
        stateHome: this.stateHome,
        platform: this.platform,
        env: this.env,
        payloadOverrides: this.payloadOverrides,
      });
      this.preflightSummary = summary;
      this.installStep = 'preflight';
      this.focusedId = 'btn:confirm-install';
      this.setToast('ok', '安全预检全部通过！可点击「确认并开始安装」继续。');
    } catch (error) {
      this.installError = (error as Error).message;
      this.setToast('error', `预检未通过：${this.installError}`);
    } finally {
      this.busy = false;
      this.notifyRender();
    }
  }

  async triggerInstall(): Promise<void> {
    if (!this.selectedInstallation?.resourcesPath || this.busy) return;
    this.busy = true;
    this.installStep = 'running';
    this.installLogs = ['正在准备安装环境...'];
    this.installError = null;
    this.installResult = null;
    this.setToast('info', '正在执行事务性安装，请勿关闭窗口...');
    this.notifyRender();

    try {
      const useClone = this.platform === 'darwin' && this.macInstallMode === 'clone';
      const cloneTarget = normalizeUserPath(this.inputs.macCloneTarget || '', {
        platform: this.platform,
        env: this.env,
        home: this.home,
      });
      const result = await runInstall(
        {
          resources: this.selectedInstallation.resourcesPath,
          patchLanguageServer: this.platform === 'win32' && this.patchLanguageServer,
          macClone: useClone,
          macCloneTarget: useClone ? cloneTarget : undefined,
          stateHome: this.stateHome,
          platform: this.platform,
          env: this.env,
          payloadOverrides: this.payloadOverrides,
        },
        (evt) => {
          this.installLogs.push(`[${evt.step}/${evt.total}] ${evt.message}`);
          this.notifyRender();
        },
      );
      this.installResult = result;
      this.installStep = 'done';
      // Refresh inspected installation metadata
      const refreshed = inspectInstallationPath(result.targetApp || result.resources, {
        platform: this.platform,
        env: this.env,
        home: this.home,
        stateHome: this.stateHome,
        source: this.selectedInstallation.source,
      });
      if (refreshed.kind !== 'invalid') {
        this.selectedInstallation = refreshed;
      }
      this.setToast('ok', `安装成功！Antigravity v${result.version} 已就绪。`);
    } catch (error) {
      this.installError = (error as Error).message;
      this.installLogs.push(`错误：${this.installError}`);
      this.installStep = 'done';
      this.setToast('error', `安装失败（原文件已保持安全/回滚）：${this.installError}`);
    } finally {
      this.busy = false;
      this.notifyRender();
    }
  }

  async triggerUninstall(mode: 'restore' | 'macos-clone-remove' | 'cleanup-obsolete'): Promise<void> {
    if (!this.selectedInstallation?.resourcesPath || this.busy) return;
    this.busy = true;
    this.uninstallConfirmPending = false;
    this.uninstallError = null;
    this.uninstallResult = null;
    this.uninstallLogs = ['正在执行卸载还原...'];
    this.setToast('info', '正在校验原版备份并执行卸载...');
    this.notifyRender();

    try {
      const targetResources = this.selectedInstallation.resourcesPath;
      const result = await runUninstall(
        {
          resources: targetResources,
          mode,
          stateHome: this.stateHome,
          platform: this.platform,
          env: this.env,
        },
        (evt) => {
          this.uninstallLogs.push(`[${evt.step}/${evt.total}] ${evt.message}`);
          this.notifyRender();
        },
      );
      this.uninstallResult = result;
      if (mode === 'macos-clone-remove') {
        this.refreshInstallations();
      } else {
        const refreshed = inspectInstallationPath(targetResources, {
          platform: this.platform,
          env: this.env,
          home: this.home,
          stateHome: this.stateHome,
          source: this.selectedInstallation.source,
        });
        if (refreshed.kind !== 'invalid') this.selectedInstallation = refreshed;
      }
      this.setToast('ok', '卸载还原完成，用户自定义模型数据已完整保留。');
    } catch (error) {
      this.uninstallError = (error as Error).message;
      this.uninstallLogs.push(`错误：${this.uninstallError}`);
      this.setToast('error', `卸载失败：${this.uninstallError}`);
    } finally {
      this.busy = false;
      this.notifyRender();
    }
  }

  refreshDataOverview(): void {
    this.dataOverview = inspectDataDirectory(this.dataDirectory);
    if (!this.selectedBackupPath && this.dataOverview.backups.length > 0) {
      this.selectedBackupPath = this.dataOverview.backups[0].path;
      this.inputs.restoreBackupPath = this.selectedBackupPath;
    }
    this.notifyRender();
  }

  applyDataDirectoryChange(): void {
    const cleaned = normalizeUserPath(this.inputs.dataDirInput || '', {
      platform: this.platform,
      env: this.env,
      home: this.home,
    });
    if (!cleaned) {
      this.setToast('error', '数据目录不能为空。');
      return;
    }
    this.dataDirectory = path.resolve(cleaned);
    this.inputs.dataDirInput = this.dataDirectory;
    this.editingDataDir = false;
    this.yamlImportPreview = null;
    this.yamlImportPreviewHandle = null;
    this.bundleImportPreview = null;
    this.dataActionResult = null;
    this.refreshDataOverview();
    this.setToast('ok', `已切换数据目录：${this.dataDirectory}`);
  }

  runExportYaml(): void {
    try {
      const outPath = normalizeUserPath(this.inputs.exportYamlPath || '', {
        platform: this.platform,
        env: this.env,
        home: this.home,
      });
      if (!outPath) throw new Error('请输入导出 YAML 文件路径。');
      const res = exportProvidersYaml({
        dataDirectory: this.dataDirectory,
        outputPath: outPath,
        providerRecordId: this.exportProviderRecordId || undefined,
      });
      this.dataActionResult = {
        level: 'ok',
        lines: [
          `导出成功：${res.outputPath}`,
          `共导出 ${res.providerCount} 个 Provider、${res.modelCount} 个模型。`,
          '安全提示：导出的 YAML 不包含任何 API Key 或私密请求头，可安全跨设备分享。',
        ],
      };
      this.setToast('ok', `已导出 YAML 至 ${res.outputPath}`);
    } catch (error) {
      this.dataActionResult = { level: 'error', lines: [(error as Error).message] };
      this.setToast('error', (error as Error).message);
    }
    this.notifyRender();
  }

  runPreviewYamlImport(): void {
    try {
      const srcPath = normalizeUserPath(this.inputs.importYamlPath || '', {
        platform: this.platform,
        env: this.env,
        home: this.home,
      });
      if (!srcPath) throw new Error('请输入待导入的 YAML 文件路径。');
      const handle = previewYamlImport({
        dataDirectory: this.dataDirectory,
        sourcePath: srcPath,
        mode: this.yamlImportMode,
      });
      this.yamlImportPreviewHandle = handle;
      this.yamlImportPreview = handle.preview;
      this.dataActionResult = null;
      this.focusedId = 'btn:confirm-yaml-import';
      this.setToast('ok', '导入预览已生成，请确认变更后点击「确认写入配置」。');
    } catch (error) {
      this.yamlImportPreviewHandle = null;
      this.yamlImportPreview = null;
      this.dataActionResult = { level: 'error', lines: [(error as Error).message] };
      this.setToast('error', (error as Error).message);
    }
    this.notifyRender();
  }

  runConfirmYamlImport(): void {
    if (!this.yamlImportPreviewHandle) return;
    try {
      const res = confirmYamlImport({
        dataDirectory: this.dataDirectory,
        previewHandle: this.yamlImportPreviewHandle,
      });
      this.yamlImportPreviewHandle = null;
      this.yamlImportPreview = null;
      this.refreshDataOverview();
      this.dataActionResult = {
        level: 'ok',
        lines: [
          `YAML 导入完成！当前共 ${res.providerCount} 个 Provider、${res.modelCount} 个模型。`,
          ...(res.backupPath ? [`原配置已自动备份至：${res.backupPath}`] : []),
          '提醒：新增 Provider 请在 Antigravity 设置中填写 API Key（或使用 apiKeyEnv）。',
        ],
      };
      this.setToast('ok', 'YAML 配置导入成功！');
    } catch (error) {
      this.dataActionResult = { level: 'error', lines: [(error as Error).message] };
      this.setToast('error', (error as Error).message);
    }
    this.notifyRender();
  }

  runExportBundle(): void {
    try {
      const outPath = normalizeUserPath(this.inputs.exportBundlePath || '', {
        platform: this.platform,
        env: this.env,
        home: this.home,
      });
      if (!outPath) throw new Error('请输入导出数据包 (.json) 文件路径。');
      const res = exportPortableBundle({
        dataDirectory: this.dataDirectory,
        outputPath: outPath,
        includeRedactedLegacy: this.includeRedactedLegacy,
      });
      this.dataActionResult = {
        level: 'ok',
        lines: [
          `完整配置数据包已导出：${res.outputPath}`,
          `包含文件：${res.fileNames.join(', ')}`,
          '安全保证：所有文件均含 SHA-256 校验，绝不包含任何 API Key、私密请求头或 OAuth 令牌。',
        ],
      };
      this.setToast('ok', `已导出配置数据包至 ${res.outputPath}`);
    } catch (error) {
      this.dataActionResult = { level: 'error', lines: [(error as Error).message] };
      this.setToast('error', (error as Error).message);
    }
    this.notifyRender();
  }

  runPreviewBundleImport(): void {
    try {
      const srcPath = normalizeUserPath(this.inputs.importBundlePath || '', {
        platform: this.platform,
        env: this.env,
        home: this.home,
      });
      if (!srcPath) throw new Error('请输入配置数据包 (.json) 文件路径。');
      const { preview } = previewPortableBundle(srcPath);
      this.bundleImportPreview = preview;
      this.dataActionResult = null;
      this.focusedId = 'btn:confirm-bundle-import';
      this.setToast('ok', '配置数据包 SHA-256 校验通过，请确认后导入。');
    } catch (error) {
      this.bundleImportPreview = null;
      this.dataActionResult = { level: 'error', lines: [(error as Error).message] };
      this.setToast('error', (error as Error).message);
    }
    this.notifyRender();
  }

  runConfirmBundleImport(): void {
    if (!this.bundleImportPreview) return;
    try {
      const res = importPortableBundle({
        dataDirectory: this.dataDirectory,
        sourcePath: this.bundleImportPreview.sourcePath,
      });
      this.bundleImportPreview = null;
      this.refreshDataOverview();
      this.dataActionResult = {
        level: 'ok',
        lines: [
          `配置数据包恢复成功！写入文件：${res.restoredFiles.join(', ')}`,
          ...(res.backupPath ? [`原目录已自动备份至：${res.backupPath}`] : []),
        ],
      };
      this.setToast('ok', '配置数据包导入成功！');
    } catch (error) {
      this.dataActionResult = { level: 'error', lines: [(error as Error).message] };
      this.setToast('error', (error as Error).message);
    }
    this.notifyRender();
  }

  runCreateLocalBackup(): void {
    try {
      const customTarget = normalizeUserPath(this.inputs.backupDirPath || '', {
        platform: this.platform,
        env: this.env,
        home: this.home,
      });
      const res = createLocalBackup({
        dataDirectory: this.dataDirectory,
        backupDirectory: customTarget || undefined,
        includeCredentials: this.backupIncludeCredentials,
      });
      this.refreshDataOverview();
      this.dataActionResult = {
        level: 'ok',
        lines: [
          `本机备份已创建：${res.backupDirectory}`,
          `已备份：${res.copiedFiles.join(', ')}`,
          res.includesCredentials
            ? '注意：此备份包含本机加密凭据文件，仅限本机同系统账户恢复，切勿分享给他人！'
            : '仅包含非密钥配置文件。',
        ],
      };
      this.setToast('ok', '本机备份创建成功！');
    } catch (error) {
      this.dataActionResult = { level: 'error', lines: [(error as Error).message] };
      this.setToast('error', (error as Error).message);
    }
    this.notifyRender();
  }

  runRestoreLocalBackup(): void {
    try {
      const targetDir = normalizeUserPath(
        this.inputs.restoreBackupPath || this.selectedBackupPath || '',
        { platform: this.platform, env: this.env, home: this.home },
      );
      if (!targetDir) throw new Error('请先选择一个备份或输入备份目录路径。');
      const res = restoreLocalBackup({
        dataDirectory: this.dataDirectory,
        backupDirectory: targetDir,
      });
      this.refreshDataOverview();
      this.dataActionResult = {
        level: 'ok',
        lines: [
          `备份恢复成功！已恢复：${res.restoredFiles.join(', ')}`,
          ...(res.safetyBackupPath ? [`恢复前已自动创建安全快照：${res.safetyBackupPath}`] : []),
        ],
      };
      this.setToast('ok', '已从本机备份恢复数据目录！');
    } catch (error) {
      this.dataActionResult = { level: 'error', lines: [(error as Error).message] };
      this.setToast('error', (error as Error).message);
    }
    this.notifyRender();
  }

  async triggerDiagnostics(): Promise<void> {
    if (this.diagnosticLoading) return;
    this.diagnosticLoading = true;
    this.notifyRender();
    try {
      this.diagnosticReport = await runDiagnostics({
        resources: this.selectedInstallation?.resourcesPath || null,
        dataDirectory: this.dataDirectory,
        stateHome: this.stateHome,
        platform: this.platform,
        env: this.env,
        payloadOverrides: this.payloadOverrides,
      });
      this.setToast(
        this.diagnosticReport.healthy ? 'ok' : 'warn',
        this.diagnosticReport.healthy ? '环境诊断完成：全部核心检查正常' : '环境诊断发现需要关注的项目',
      );
    } catch (error) {
      this.setToast('error', `诊断执行出错：${(error as Error).message}`);
    } finally {
      this.diagnosticLoading = false;
      this.notifyRender();
    }
  }

  exportDiagnosticReport(): void {
    if (!this.diagnosticReport) return;
    try {
      const filename = path.join(this.cwd, `antigravity-diagnostics-${Date.now()}.json`);
      fs.writeFileSync(filename, JSON.stringify(this.diagnosticReport, null, 2) + '\n', 'utf8');
      this.setToast('ok', `已导出只读脱敏诊断报告：${filename}`);
    } catch (error) {
      this.setToast('error', `导出诊断报告失败：${(error as Error).message}`);
    }
  }

  requestExit(): void {
    this.exited = true;
    this.onExitCallback?.();
  }

  /** Handle a parsed keyboard, mouse, or paste event. */
  handleInput(event: InputEvent): void {
    if (this.exited) return;

    if (event.type === 'mouse') {
      if (event.action === 'wheel-up') {
        this.scrollOffset = Math.max(0, this.scrollOffset - 2);
        this.notifyRender();
        return;
      }
      if (event.action === 'wheel-down') {
        this.scrollOffset += 2;
        this.notifyRender();
        return;
      }
      if (event.action === 'click' && event.button === 'left' && this.lastFrame) {
        const hit = hitTest(this.lastFrame.hitRegions, event.x, event.y);
        if (hit) {
          this.focusedId = hit.id;
          hit.onClick();
          this.notifyRender();
        }
      }
      return;
    }

    const activeFocus = this.focusOrder.find((item) => item.id === this.focusedId);

    if (event.type === 'paste') {
      if (activeFocus?.kind === 'input' && activeFocus.inputKey) {
        const cleaned = event.text.replace(/[\r\n]+/g, '').trim();
        this.inputs[activeFocus.inputKey] = (this.inputs[activeFocus.inputKey] || '') + cleaned;
        this.notifyRender();
      }
      return;
    }

    // Keyboard event
    if (event.name === 'ctrl-c') {
      this.requestExit();
      return;
    }
    if (event.name === 'ctrl-l') {
      this.pendingFullClear = true;
      this.notifyRender();
      return;
    }

    // Editing inside a focused text input
    if (activeFocus?.kind === 'input' && activeFocus.inputKey) {
      const key = activeFocus.inputKey;
      const current = this.inputs[key] || '';
      if (event.name === 'backspace') {
        const chars = Array.from(current);
        chars.pop();
        this.inputs[key] = chars.join('');
        this.notifyRender();
        return;
      }
      if (event.name === 'ctrl-u') {
        this.inputs[key] = '';
        this.notifyRender();
        return;
      }
      if (event.name === 'char' || event.name === 'space') {
        this.inputs[key] = current + (event.char ?? ' ');
        this.notifyRender();
        return;
      }
      if (event.name === 'enter') {
        activeFocus.activate();
        this.notifyRender();
        return;
      }
      if (event.name === 'escape') {
        this.moveFocus(1);
        this.notifyRender();
        return;
      }
      if (event.name === 'tab' || event.name === 'down') {
        this.moveFocus(1);
        this.notifyRender();
        return;
      }
      if (event.name === 'shift-tab' || event.name === 'up') {
        this.moveFocus(-1);
        this.notifyRender();
        return;
      }
      return;
    }

    // Non-input keyboard navigation
    if (event.name === 'char' && event.char) {
      const ch = event.char.toLowerCase();
      if (ch === 'q') {
        this.requestExit();
        return;
      }
      const tab = TABS.find((t) => t.hotkey === ch);
      if (tab) {
        this.switchTab(tab.id);
        return;
      }
    }

    if (event.name === 'tab' || event.name === 'down' || event.name === 'right') {
      this.moveFocus(1);
      this.notifyRender();
      return;
    }
    if (event.name === 'shift-tab' || event.name === 'up' || event.name === 'left') {
      this.moveFocus(-1);
      this.notifyRender();
      return;
    }
    if (event.name === 'pageup') {
      this.scrollOffset = Math.max(0, this.scrollOffset - 5);
      this.notifyRender();
      return;
    }
    if (event.name === 'pagedown') {
      this.scrollOffset += 5;
      this.notifyRender();
      return;
    }
    if (event.name === 'enter' || event.name === 'space') {
      if (activeFocus) {
        activeFocus.activate();
        this.notifyRender();
      }
      return;
    }
    if (event.name === 'escape') {
      if (this.activeTab === 'data' && this.dataSubView !== 'overview') {
        this.dataSubView = 'overview';
        this.dataActionResult = null;
        this.focusedId = null;
        this.notifyRender();
      } else if (this.activeTab === 'detect' && this.showManualInput && this.installations.length > 0) {
        this.showManualInput = false;
        this.focusedId = null;
        this.notifyRender();
      }
    }
  }

  private moveFocus(delta: number): void {
    if (!this.focusOrder.length) return;
    const idx = this.focusOrder.findIndex((item) => item.id === this.focusedId);
    const next = idx < 0 ? 0 : (idx + delta + this.focusOrder.length) % this.focusOrder.length;
    this.focusedId = this.focusOrder[next].id;
  }

  private registerFocus(target: FocusTarget): void {
    this.focusOrder.push(target);
  }

  /** Render the complete TUI frame for `(width, height)` and return hit regions. */
  render(width: number, height: number): ScreenFrame {
    const fullClear = this.pendingFullClear;
    this.pendingFullClear = false;
    const canvas = new ScreenCanvas(width, height, { asciiBorders: this.asciiBorders });
    this.focusOrder = [];
    const innerWidth = Math.max(10, canvas.width - 4);
    const meta = getEmbeddedPayloadMeta();

    // Row 1: Top Header
    const osLabel =
      this.platform === 'win32' ? 'Windows' : this.platform === 'darwin' ? 'macOS' : 'Linux';
    const badge = `[${osLabel}/${process.arch} | ${meta.embedded ? '内置补丁' : '开发模式'}]`;
    const fullTitle = ` Antigravity 自定义模型 | 跨平台安装与数据工具 v${meta.addonVersion}`;
    const badgeW = displayWidth(badge);
    let headerText: string;
    if (canvas.width >= badgeW + 14) {
      const title = truncatePlain(fullTitle, canvas.width - badgeW - 2);
      const gap = Math.max(1, canvas.width - displayWidth(title) - badgeW - 1);
      headerText = title + ' '.repeat(gap) + badge + ' ';
    } else {
      headerText = truncatePlain(fullTitle, canvas.width);
    }
    canvas.setRow(
      1,
      paint(padRight(headerText, canvas.width), STYLE.bold, STYLE.fg.brightWhite, STYLE.bg.darkBlue),
    );

    // Row 2: Clickable 5-Tab Bar
    let tabCol = 2;
    let tabLine = ' ';
    for (const tab of TABS) {
      const isCurrent = this.activeTab === tab.id;
      const text = ` ${tab.label} `;
      const w = displayWidth(text);
      if (tabCol + w - 1 > canvas.width) break;
      const styled = isCurrent
        ? paint(text, STYLE.bold, STYLE.fg.black, STYLE.bg.cyan)
        : paint(text, STYLE.fg.white, STYLE.bg.slate);
      canvas.addHit({
        id: `tab:${tab.id}`,
        x1: tabCol,
        y1: 2,
        x2: tabCol + w - 1,
        y2: 2,
        onClick: () => this.switchTab(tab.id),
      });
      tabLine += styled + ' ';
      tabCol += w + 1;
    }
    canvas.setRow(2, tabLine);

    // Row 3: Active target status strip
    const targetSummary = this.selectedInstallation
      ? `当前目录: ${truncatePlain(this.selectedInstallation.rootPath, Math.max(12, canvas.width - 48))}  (v${this.selectedInstallation.version || '?'}) | ${formatPatchStateLabel(this.selectedInstallation.patchState)}`
      : '当前目录: 尚未选定 Antigravity 安装目录（请在 [1 目录检测] 中识别或手动输入）';
    canvas.setRow(
      3,
      ' ' +
        paint(
          truncatePlain(targetSummary, Math.max(1, canvas.width - 2)),
          this.selectedInstallation ? STYLE.fg.brightGreen : STYLE.fg.brightYellow,
        ),
    );

    // Body area: rows 4 .. height - 2
    const bodyTop = 4;
    const bodyBottom = canvas.height - 2;

    if (this.activeTab === 'detect') {
      this.renderDetectTab(canvas, bodyTop, bodyBottom, innerWidth);
    } else if (this.activeTab === 'install') {
      this.renderInstallTab(canvas, bodyTop, bodyBottom, innerWidth);
    } else if (this.activeTab === 'uninstall') {
      this.renderUninstallTab(canvas, bodyTop, bodyBottom, innerWidth);
    } else if (this.activeTab === 'data') {
      this.renderDataTab(canvas, bodyTop, bodyBottom, innerWidth);
    } else {
      this.renderDoctorTab(canvas, bodyTop, bodyBottom, innerWidth);
    }

    // Ensure valid focus
    if (!this.focusedId || !this.focusOrder.some((f) => f.id === this.focusedId)) {
      this.focusedId = this.focusOrder[0]?.id ?? null;
    }

    // Row height - 1: Toast / status feedback
    const toastRow = canvas.height - 1;
    if (this.toast) {
      const icon =
        this.toast.level === 'ok'
          ? paint('[OK] ', STYLE.bold, STYLE.fg.brightGreen)
          : this.toast.level === 'error'
            ? paint('[X] ', STYLE.bold, STYLE.fg.brightRed)
            : this.toast.level === 'warn'
              ? paint('[!] ', STYLE.bold, STYLE.fg.brightYellow)
              : paint('[i] ', STYLE.bold, STYLE.fg.brightCyan);
      const iconW = displayWidth(icon);
      canvas.setRow(
        toastRow,
        ' ' + icon + truncatePlain(this.toast.message, Math.max(1, canvas.width - iconW - 2)),
      );
    } else {
      canvas.setRow(
        toastRow,
        paint(
          truncatePlain(
            ' 提示：所有按钮、选项卡与勾选框均支持鼠标直接点击，也支持方向键/Tab/Enter 操作。',
            Math.max(1, canvas.width - 1),
          ),
          STYLE.fg.gray,
        ),
      );
    }

    // Row height: Footer Help + Clickable Exit button (keep strictly <= width - 1 to avoid bottom-right wrap)
    const footerWidth = Math.max(10, canvas.width - 1);
    const exitRaw = '[ Q 退出 ]';
    const exitW = displayWidth(exitRaw);
    const helpText = ' 鼠标点击即可操作 | 1-5 切换页面 | Tab/方向键 移动焦点 | Enter 确认 | Esc 返回';
    if (footerWidth <= exitW + 2) {
      canvas.addHit({
        id: 'btn:footer-exit',
        x1: 1,
        y1: canvas.height,
        x2: Math.min(footerWidth, exitW),
        y2: canvas.height,
        onClick: () => this.requestExit(),
      });
      canvas.setRow(
        canvas.height,
        paint(truncatePlain(exitRaw, footerWidth), STYLE.bold, STYLE.fg.brightWhite, STYLE.bg.red),
      );
    } else {
      const helpShown = truncatePlain(helpText, Math.max(1, footerWidth - exitW - 1));
      const padLen = Math.max(1, footerWidth - displayWidth(helpShown) - exitW);
      const exitCol = displayWidth(helpShown) + padLen + 1;
      canvas.addHit({
        id: 'btn:footer-exit',
        x1: exitCol,
        y1: canvas.height,
        x2: exitCol + exitW - 1,
        y2: canvas.height,
        onClick: () => this.requestExit(),
      });
      canvas.setRow(
        canvas.height,
        paint(helpShown + ' '.repeat(padLen), STYLE.fg.gray, STYLE.bg.deep) +
          paint(exitRaw, STYLE.bold, STYLE.fg.brightWhite, STYLE.bg.red),
      );
    }

    const frame = canvas.build({ fullClear });
    this.lastFrame = frame;
    return frame;
  }

  private renderDetectTab(canvas: ScreenCanvas, top: number, bottom: number, innerWidth: number): void {
    let row = top;

    // Detected installations card
    const listLines: string[] = [];
    const listStartRow = row + 1;
    if (this.installations.length === 0) {
      listLines.push(paint('未在默认安装位置检测到 Antigravity 独立桌面版。', STYLE.fg.brightYellow));
      listLines.push(paint('请参照下方「目录结构说明」，手动输入或拖入 Antigravity 目录路径。', STYLE.fg.gray));
    } else {
      for (let i = 0; i < this.installations.length && i < 4; i++) {
        const inst = this.installations[i];
        const lineRow = listStartRow + listLines.length;
        const selected =
          this.selectedInstallation &&
          (inst.resourcesPath || inst.rootPath) ===
            (this.selectedInstallation.resourcesPath || this.selectedInstallation.rootPath);
        const itemId = `inst:${i}`;
        const focused = this.focusedId === itemId;
        const usable = inst.kind === 'standalone' || inst.kind === 'macos-clone';
        const tag =
          inst.kind === 'ide'
            ? paint('[IDE 不适用]', STYLE.fg.brightYellow)
            : inst.kind === 'macos-clone'
              ? paint('[macOS 克隆]', STYLE.fg.brightCyan)
              : paint(`[v${inst.version || '?'}]`, STYLE.fg.brightGreen);
        const stateText = usable ? formatPatchStateLabel(inst.patchState) : '请使用 ide:* 命令';
        const marker = selected ? paint('* ', STYLE.bold, STYLE.fg.brightGreen) : '- ';
        const fixedWidth = 1 + displayWidth(marker) + displayWidth(tag) + 1 + 2 + displayWidth(stateText);
        const pathPart = truncatePlain(inst.rootPath, Math.max(12, innerWidth - fixedWidth));
        const text = `${focused ? paint('>', STYLE.bold, STYLE.fg.brightCyan) : ' '}${marker}${tag} ${pathPart}  ${paint(stateText, STYLE.fg.gray)}`;
        listLines.push(text);
        if (usable) {
          const onClick = () => {
            this.selectInstallation(inst);
            this.setToast('ok', `已选择安装目录：${inst.rootPath}`);
          };
          canvas.addHit({ id: itemId, x1: 3, y1: lineRow, x2: canvas.width - 2, y2: lineRow, onClick });
          this.registerFocus({ id: itemId, kind: 'item', activate: onClick });
        }
      }
    }

    row = canvas.drawCard(row, '已检测到的 Antigravity 安装目录（点击选择）', listLines, {
      borderColor: this.selectedInstallation ? STYLE.fg.cyan : STYLE.fg.yellow,
    });

    // Action buttons row
    if (row <= bottom) {
      const buttons: ButtonSpec[] = [
        {
          id: 'btn:rescan',
          label: '重新自动扫描',
          focused: this.focusedId === 'btn:rescan',
          onClick: () => this.refreshInstallations(),
        },
        {
          id: 'btn:toggle-manual',
          label: this.showManualInput ? '收起手动输入' : '手动输入目录',
          focused: this.focusedId === 'btn:toggle-manual',
          onClick: () => {
            this.showManualInput = !this.showManualInput;
            if (this.showManualInput) this.focusedId = 'input:manualPath';
          },
        },
        {
          id: 'btn:go-install',
          label: '下一步：安装 / 更新 ->',
          variant: 'primary',
          disabled: !this.selectedInstallation,
          focused: this.focusedId === 'btn:go-install',
          onClick: () => this.switchTab('install'),
        },
        {
          id: 'btn:go-uninstall',
          label: '前往卸载 / 还原',
          disabled: !this.selectedInstallation,
          focused: this.focusedId === 'btn:go-uninstall',
          onClick: () => this.switchTab('uninstall'),
        },
      ];
      for (const b of buttons) {
        if (!b.disabled) this.registerFocus({ id: b.id, kind: 'button', activate: b.onClick });
      }
      canvas.drawButtonRow(row, 2, buttons, ' ');
      row += 2;
    }

    // Manual input & directory structure guide card (always shown if no app detected or user toggled it)
    if (row + 4 <= bottom) {
      const guide = getDirectoryGuide(this.platform);
      const guideLines: string[] = [];
      const cardStart = row + 1;

      if (this.showManualInput || !this.selectedInstallation) {
        const inputRow = cardStart;
        const inputId = 'input:manualPath';
        const inputFocused = this.focusedId === inputId;
        const inputBox = canvas.formatTextInput(
          inputRow,
          3,
          Math.min(innerWidth, 88),
          this.inputs.manualPath || '',
          `输入或粘贴路径，例如 ${guide.defaultPaths[0]}`,
          {
            id: inputId,
            focused: inputFocused,
            onClick: () => {
              this.focusedId = inputId;
            },
          },
        );
        this.registerFocus({
          id: inputId,
          kind: 'input',
          inputKey: 'manualPath',
          activate: () => this.submitManualPath(),
        });
        guideLines.push(inputBox);

        const verifyRow = cardStart + 1;
        const verifyId = 'btn:verify-manual';
        const verifyLabel = '[ 验证并选定此目录 (Enter) ]';
        const verifyFocused = this.focusedId === verifyId;
        const verifyStyled = verifyFocused
          ? paint(`> 验证并选定此目录 (Enter) <`, STYLE.bold, STYLE.fg.black, STYLE.bg.cyan)
          : paint(verifyLabel, STYLE.bold, STYLE.fg.brightCyan);
        canvas.addHit({
          id: verifyId,
          x1: 3,
          y1: verifyRow,
          x2: 3 + displayWidth(verifyLabel),
          y2: verifyRow,
          onClick: () => this.submitManualPath(),
        });
        this.registerFocus({ id: verifyId, kind: 'button', activate: () => this.submitManualPath() });
        guideLines.push(verifyStyled);

        if (this.manualValidationError) {
          for (const wrapped of wrapText(`[X] ${this.manualValidationError}`, innerWidth - 2)) {
            guideLines.push(paint(wrapped, STYLE.fg.brightRed));
          }
          if (this.manualValidationHint) {
            for (const wrapped of wrapText(`提示：${this.manualValidationHint}`, innerWidth - 2)) {
              guideLines.push(paint(wrapped, STYLE.fg.brightYellow));
            }
          }
        }
        guideLines.push('');
      }

      for (const wrapped of wrapText(`常见默认目录：${guide.defaultPaths.join('  或  ')}`, innerWidth - 2)) {
        guideLines.push(paint(wrapped, STYLE.fg.brightWhite));
      }
      guideLines.push(paint('正确目录应包含的文件：', STYLE.bold, STYLE.fg.brightCyan));
      for (const item of guide.expectedFiles) {
        for (const wrapped of wrapText(`- ${item}`, innerWidth - 2)) {
          guideLines.push(wrapped);
        }
      }
      for (const note of guide.notes) {
        for (const wrapped of wrapText(`[i] ${note}`, innerWidth - 2)) {
          guideLines.push(paint(wrapped, STYLE.fg.gray));
        }
      }

      const maxBody = Math.max(3, bottom - row - 2);
      canvas.drawCard(row, `手动输入目录与${guide.title}`, guideLines.slice(0, maxBody), {
        borderColor: this.manualValidationError ? STYLE.fg.red : STYLE.fg.gray,
      });
    }
  }

  private renderInstallTab(canvas: ScreenCanvas, top: number, bottom: number, innerWidth: number): void {
    let row = top;

    // Wizard step indicator
    const stepLabels: { step: InstallStep; label: string }[] = [
      { step: 'options', label: '1. 确认目标与选项' },
      { step: 'preflight', label: '2. 安全预检' },
      { step: 'running', label: '3. 执行安装' },
      { step: 'done', label: '4. 完成' },
    ];
    const stepBar =
      ' ' +
      stepLabels
        .map((s) =>
          s.step === this.installStep
            ? paint(` ${s.label} `, STYLE.bold, STYLE.fg.black, STYLE.bg.green)
            : paint(` ${s.label} `, STYLE.fg.gray),
        )
        .join(paint(' -> ', STYLE.fg.gray));
    canvas.setRow(row, stepBar);
    row += 2;

    if (!this.selectedInstallation) {
      row = canvas.drawCard(row, '尚未选择 Antigravity 安装目录', [
        paint('请先在 [1 目录检测] 页面选择或手动输入有效的 Antigravity 独立桌面版目录。', STYLE.fg.brightYellow),
      ]);
      const backBtn: ButtonSpec = {
        id: 'btn:back-to-detect',
        label: '<- 返回选择目录',
        variant: 'primary',
        focused: this.focusedId === 'btn:back-to-detect',
        onClick: () => this.switchTab('detect'),
      };
      this.registerFocus({ id: backBtn.id, kind: 'button', activate: backBtn.onClick });
      canvas.drawButtonRow(row, 2, [backBtn], ' ');
      return;
    }

    const inst = this.selectedInstallation;

    if (inst.kind === 'macos-clone') {
      row = canvas.drawCard(
        row,
        '当前选中的是 macOS 克隆副本',
        [
          `目标路径：${truncatePlain(inst.rootPath, innerWidth - 12)}`,
          ...wrapText('[i] 如需重建/升级克隆副本，请先回到 [1 目录检测] 选中官方原版 /Applications/Antigravity.app，再执行克隆安装。', innerWidth - 2).map((w) => paint(w, STYLE.fg.brightCyan)),
          paint('[i] 如需删除此克隆副本，请前往 [3 卸载/还原]。', STYLE.fg.gray),
        ],
        { borderColor: STYLE.fg.cyan },
      );
      const btns: ButtonSpec[] = [
        {
          id: 'btn:clone-back-detect',
          label: '<- 返回选择官方原版',
          variant: 'primary',
          focused: this.focusedId === 'btn:clone-back-detect',
          onClick: () => this.switchTab('detect'),
        },
        {
          id: 'btn:clone-go-uninstall',
          label: '前往卸载此克隆副本',
          focused: this.focusedId === 'btn:clone-go-uninstall',
          onClick: () => this.switchTab('uninstall'),
        },
      ];
      for (const b of btns) this.registerFocus({ id: b.id, kind: 'button', activate: b.onClick });
      canvas.drawButtonRow(row, 2, btns, ' ');
      return;
    }

    if (this.installStep === 'options') {
      const infoLines: string[] = [
        `安装路径：${truncatePlain(inst.resourcesPath || inst.rootPath, innerWidth - 12)}`,
        `应用版本：v${inst.version || '未知'}   当前状态：${formatPatchStateLabel(inst.patchState)}`,
      ];
      if (this.platform === 'win32') {
        infoLines.push(`Windows 语言服务器端点：${formatBinaryModeLabel(inst.binaryMode)}`);
      }
      if (this.processCheck) {
        const activeCount =
          this.processCheck.running.length +
          this.processCheck.otherInstallations.length +
          this.processCheck.unverifiable.length;
        if (activeCount > 0) {
          for (const w of wrapText(
            `[!] 检测到 ${activeCount} 个运行中的 Antigravity/语言服务器进程，请先手动关闭 Antigravity 后再安装！`,
            innerWidth - 2,
          )) {
            infoLines.push(paint(w, STYLE.bold, STYLE.fg.brightYellow));
          }
        } else if (this.processCheck.error) {
          infoLines.push(paint(`[!] ${this.processCheck.error}`, STYLE.fg.brightYellow));
        } else {
          infoLines.push(paint('[OK] 未检测到运行中的 Antigravity 进程（安装前请保持关闭）。', STYLE.fg.brightGreen));
        }
      } else {
        infoLines.push(paint('[i] 安装前请先完全关闭 Antigravity 客户端（本工具不会强制结束进程）。', STYLE.fg.gray));
      }
      row = canvas.drawCard(row, '步骤 1：目标与环境确认', infoLines, { borderColor: STYLE.fg.cyan });

      // Platform-specific options card
      const optStart = row + 1;
      const optLines: string[] = [];
      if (this.platform === 'win32') {
        const cbId = 'toggle:patch-ls';
        const canPatchBinary = inst.binaryMode === 'dynamic' || inst.binaryMode === 'fixed';
        const toggleFn = () => {
          this.patchLanguageServer = !this.patchLanguageServer;
        };
        optLines.push(
          canvas.formatCheckbox(
            optStart,
            3,
            this.patchLanguageServer,
            '同时修补 language_server.exe 模型目录端点（解决部分 Windows 版本原生列表不显示自定义模型）',
            {
              id: cbId,
              focused: this.focusedId === cbId,
              disabled: !canPatchBinary,
              onClick: toggleFn,
            },
          ),
        );
        if (canPatchBinary) {
          this.registerFocus({ id: cbId, kind: 'toggle', activate: toggleFn });
        }
        optLines.push(
          paint(
            '  说明：勾选此项要求本地代理固定使用 50999 端口，同样受 SHA-256 备份与事务回滚保护。',
            STYLE.fg.gray,
          ),
        );
      } else if (this.platform === 'darwin') {
        const rCloneId = 'radio:mac-clone';
        const rInPlaceId = 'radio:mac-inplace';
        const pickClone = () => {
          this.macInstallMode = 'clone';
        };
        const pickInPlace = () => {
          this.macInstallMode = 'in-place';
        };
        optLines.push(
          canvas.formatRadio(
            optStart,
            3,
            this.macInstallMode === 'clone',
            '推荐：克隆到独立 .app 并 Ad-hoc 本地重签名（官方原版 App 保持原样，不会报已损坏）',
            { id: rCloneId, focused: this.focusedId === rCloneId, onClick: pickClone },
          ),
        );
        this.registerFocus({ id: rCloneId, kind: 'toggle', activate: pickClone });

        if (this.macInstallMode === 'clone') {
          const cloneInputId = 'input:macCloneTarget';
          optLines.push(
            '  克隆路径：' +
              canvas.formatTextInput(
                optStart + 1,
                13,
                Math.min(innerWidth - 12, 74),
                this.inputs.macCloneTarget || '',
                '~/Applications/Antigravity (add-model).app',
                {
                  id: cloneInputId,
                  focused: this.focusedId === cloneInputId,
                  onClick: () => {
                    this.focusedId = cloneInputId;
                  },
                },
              ),
          );
          this.registerFocus({
            id: cloneInputId,
            kind: 'input',
            inputKey: 'macCloneTarget',
            activate: () => void this.triggerPreflight(),
          });
        }

        const inPlaceRow = optStart + optLines.length;
        optLines.push(
          canvas.formatRadio(
            inPlaceRow,
            3,
            this.macInstallMode === 'in-place',
            '高级：直接原地修补官方 .app（会破坏官方签名，macOS 可能提示应用已损坏）',
            { id: rInPlaceId, focused: this.focusedId === rInPlaceId, onClick: pickInPlace },
          ),
        );
        this.registerFocus({ id: rInPlaceId, kind: 'toggle', activate: pickInPlace });
      } else {
        optLines.push('Linux 标准事务性安装：仅修改 3 处已验证的官方扩展点（app.whenReady / languageServer / preload）。');
        optLines.push(paint('自动保存原版 SHA-256 备份，如遇异常自动回滚，随时可在 [3 卸载/还原] 恢复。', STYLE.fg.gray));
      }

      if (this.installError) {
        optLines.push('');
        for (const w of wrapText(`[X] 上次预检错误：${this.installError}`, innerWidth - 2)) {
          optLines.push(paint(w, STYLE.fg.brightRed));
        }
      }

      row = canvas.drawCard(row, '平台安装选项', optLines);

      if (row <= bottom) {
        const buttons: ButtonSpec[] = [
          {
            id: 'btn:check-procs',
            label: '重新检测运行进程',
            focused: this.focusedId === 'btn:check-procs',
            onClick: () => void this.triggerProcessCheck(),
          },
          {
            id: 'btn:run-preflight',
            label: '开始安装前安全预检 ->',
            variant: 'primary',
            focused: this.focusedId === 'btn:run-preflight',
            disabled: this.busy,
            onClick: () => void this.triggerPreflight(),
          },
        ];
        for (const b of buttons) {
          if (!b.disabled) this.registerFocus({ id: b.id, kind: 'button', activate: b.onClick });
        }
        canvas.drawButtonRow(row, 2, buttons, ' ');
      }
      return;
    }

    if (this.installStep === 'preflight' && this.preflightSummary) {
      const pre = this.preflightSummary;
      const lines: string[] = [
        paint('[OK] 全部安全预检通过（尚未对 Antigravity 做任何文件修改）', STYLE.bold, STYLE.fg.brightGreen),
        '',
        `- 目标版本：Antigravity v${pre.version} (${pre.isReapply ? '覆盖更新已有补丁，将基于已校验原版重建' : '全新安装'})`,
        `- 目标目录：${truncatePlain(pre.resources, innerWidth - 14)}`,
        `- 补丁包校验：已通过 SHA-256 校验（${pre.payloadFileCount} 个核心与 YAML 运行时文件）`,
        ...pre.hooksVerified.map((h) => `- 已验证扩展点：${h}`),
      ];
      if (this.platform === 'win32') {
        lines.push(
          `- Windows language_server.exe：${pre.willPatchBinary ? '将修补为本地端口 50999 (fixed)' : formatBinaryModeLabel(pre.binaryMode)}`,
        );
      }
      if (this.platform === 'darwin') {
        lines.push(
          this.macInstallMode === 'clone'
            ? `- macOS 模式：克隆至 ${this.inputs.macCloneTarget} 并本地 Ad-hoc 重签名`
            : '- macOS 模式：原地修补（[!] 将破坏官方代码签名）',
        );
      }
      row = canvas.drawCard(row, '步骤 2：安全预检结果', lines, { borderColor: STYLE.fg.green });
      if (row <= bottom) {
        const buttons: ButtonSpec[] = [
          {
            id: 'btn:back-options',
            label: '<- 返回修改选项',
            focused: this.focusedId === 'btn:back-options',
            onClick: () => {
              this.installStep = 'options';
            },
          },
          {
            id: 'btn:confirm-install',
            label: '确认并开始安装',
            variant: 'success',
            focused: this.focusedId === 'btn:confirm-install',
            disabled: this.busy,
            onClick: () => void this.triggerInstall(),
          },
        ];
        for (const b of buttons) {
          if (!b.disabled) this.registerFocus({ id: b.id, kind: 'button', activate: b.onClick });
        }
        canvas.drawButtonRow(row, 2, buttons, ' ');
      }
      return;
    }

    if (this.installStep === 'running') {
      const lines = this.installLogs.map((l) => `  ${truncatePlain(l, innerWidth - 4)}`);
      canvas.drawCard(row, '步骤 3：正在安装，请稍候...', lines, { borderColor: STYLE.fg.yellow });
      return;
    }

    // Done step
    const doneLines: string[] = [];
    if (this.installResult) {
      const r = this.installResult;
      doneLines.push(paint(`[OK] 安装完成！Antigravity v${r.version} 已成功注入自定义模型扩展。`, STYLE.bold, STYLE.fg.brightGreen));
      doneLines.push('');
      if (r.mode === 'macos-clone') {
        doneLines.push(`- 克隆应用路径：${r.targetApp}`);
        doneLines.push(`- Bundle ID：${r.bundleId}`);
        doneLines.push(`- 官方原版未做修改：${r.sourceApp}`);
        doneLines.push(...wrapText('- 请打开新建的克隆副本（本地 Ad-hoc 签名），进入 设置 -> Models & Usage -> Custom Models 配置模型。', innerWidth - 2));
      } else {
        doneLines.push(`- 已修补目录：${r.resources}`);
        if (r.backup) doneLines.push(`- 原版备份位置：${r.backup}`);
        if (r.binaryMode === 'fixed') {
          doneLines.push('- Windows language_server.exe 已指向本地代理端口 50999。');
        }
        doneLines.push(...wrapText('- 下一步：请手动重新启动 Antigravity，进入 设置 -> Models & Usage -> Custom Models 添加或导入模型。', innerWidth - 2));
      }
    } else {
      doneLines.push(paint('[X] 安装过程中出现错误（原有应用文件已受事务回滚保护）：', STYLE.bold, STYLE.fg.brightRed));
      doneLines.push('');
      for (const w of wrapText(this.installError || '未知错误', innerWidth - 4)) {
        doneLines.push(paint(w, STYLE.fg.brightRed));
      }
    }
    row = canvas.drawCard(row, '步骤 4：安装结果', doneLines, {
      borderColor: this.installResult ? STYLE.fg.green : STYLE.fg.red,
    });
    if (row <= bottom) {
      const buttons: ButtonSpec[] = [
        {
          id: 'btn:done-data',
          label: '前往导入/导出配置',
          variant: 'primary',
          focused: this.focusedId === 'btn:done-data',
          onClick: () => this.switchTab('data'),
        },
        {
          id: 'btn:done-doctor',
          label: '运行环境诊断',
          focused: this.focusedId === 'btn:done-doctor',
          onClick: () => this.switchTab('doctor'),
        },
        {
          id: 'btn:done-reset',
          label: '返回安装选项',
          focused: this.focusedId === 'btn:done-reset',
          onClick: () => {
            this.installStep = 'options';
          },
        },
      ];
      for (const b of buttons) this.registerFocus({ id: b.id, kind: 'button', activate: b.onClick });
      canvas.drawButtonRow(row, 2, buttons, ' ');
    }
  }

  private renderUninstallTab(canvas: ScreenCanvas, top: number, bottom: number, innerWidth: number): void {
    let row = top;
    if (!this.selectedInstallation) {
      row = canvas.drawCard(row, '尚未选择 Antigravity 目录', [
        paint('请先在 [1 目录检测] 中选择已安装的 Antigravity 目录。', STYLE.fg.brightYellow),
      ]);
      const btn: ButtonSpec = {
        id: 'btn:uninstall-back',
        label: '<- 返回目录检测',
        variant: 'primary',
        focused: this.focusedId === 'btn:uninstall-back',
        onClick: () => this.switchTab('detect'),
      };
      this.registerFocus({ id: btn.id, kind: 'button', activate: btn.onClick });
      canvas.drawButtonRow(row, 2, [btn], ' ');
      return;
    }

    const inst = this.selectedInstallation;
    const infoLines: string[] = [
      `目标目录：${truncatePlain(inst.rootPath, innerWidth - 12)}`,
      `应用版本：v${inst.version || '未知'}   当前状态：${formatPatchStateLabel(inst.patchState)}`,
      ...(inst.backupPath ? [`备份位置：${truncatePlain(inst.backupPath, innerWidth - 12)}`] : []),
      '',
      ...wrapText('[i] 卸载与还原仅恢复 Antigravity 程序文件，不会删除 ~/.gemini/antigravity 中的模型配置与凭据。', innerWidth - 2).map((w) => paint(w, STYLE.fg.brightCyan)),
    ];

    if (inst.patchState === 'unpatched') {
      infoLines.push(paint('[OK] 当前目录已经是官方原版，无需卸载。', STYLE.fg.brightGreen));
    } else if (inst.patchState === 'updated-upstream') {
      infoLines.push(
        ...wrapText(
          '[!] 检测到 Antigravity 已官方升级：切勿用旧版本备份覆盖新版本！如需继续使用补丁，请前往 [2 安装/更新] 重新安装。',
          innerWidth - 2,
        ).map((w) => paint(w, STYLE.fg.brightYellow)),
      );
    } else if (inst.patchState === 'modified-unknown') {
      infoLines.push(
        ...wrapText(
          '[!] 无法安全还原：文件在打补丁后发生未知改动，或缺少本工具的原版 SHA-256 备份。建议重新运行官方安装包恢复干净原版。',
          innerWidth - 2,
        ).map((w) => paint(w, STYLE.fg.brightRed)),
      );
    }

    row = canvas.drawCard(row, '卸载补丁 / 还原官方原版', infoLines, {
      borderColor: inst.patchState === 'patched' || inst.kind === 'macos-clone' ? STYLE.fg.yellow : STYLE.fg.gray,
    });

    if (row <= bottom) {
      const buttons: ButtonSpec[] = [];
      if (inst.kind === 'macos-clone') {
        if (!this.uninstallConfirmPending) {
          buttons.push({
            id: 'btn:arm-uninstall',
            label: '卸载并删除此 macOS 克隆副本',
            variant: 'danger',
            focused: this.focusedId === 'btn:arm-uninstall',
            onClick: () => {
              this.uninstallConfirmPending = true;
              this.focusedId = 'btn:confirm-uninstall';
            },
          });
        } else {
          buttons.push({
            id: 'btn:confirm-uninstall',
            label: '确认删除克隆副本（官方 App 不受影响）',
            variant: 'danger',
            focused: this.focusedId === 'btn:confirm-uninstall',
            disabled: this.busy,
            onClick: () => void this.triggerUninstall('macos-clone-remove'),
          });
          buttons.push({
            id: 'btn:cancel-uninstall',
            label: '取消',
            focused: this.focusedId === 'btn:cancel-uninstall',
            onClick: () => {
              this.uninstallConfirmPending = false;
            },
          });
        }
      } else if (inst.patchState === 'patched') {
        if (!this.uninstallConfirmPending) {
          buttons.push({
            id: 'btn:arm-uninstall',
            label: '卸载补丁并还原官方原版',
            variant: 'danger',
            focused: this.focusedId === 'btn:arm-uninstall',
            onClick: () => {
              this.uninstallConfirmPending = true;
              this.focusedId = 'btn:confirm-uninstall';
            },
          });
        } else {
          buttons.push({
            id: 'btn:confirm-uninstall',
            label: '确认立即还原原版（请先关闭 Antigravity）',
            variant: 'danger',
            focused: this.focusedId === 'btn:confirm-uninstall',
            disabled: this.busy,
            onClick: () => void this.triggerUninstall('restore'),
          });
          buttons.push({
            id: 'btn:cancel-uninstall',
            label: '取消',
            focused: this.focusedId === 'btn:cancel-uninstall',
            onClick: () => {
              this.uninstallConfirmPending = false;
            },
          });
        }
      } else if (inst.patchState === 'updated-upstream') {
        buttons.push({
          id: 'btn:reinstall-after-update',
          label: '前往重新安装补丁 ->',
          variant: 'primary',
          focused: this.focusedId === 'btn:reinstall-after-update',
          onClick: () => this.switchTab('install'),
        });
        buttons.push({
          id: 'btn:cleanup-obsolete',
          label: '仅清理过期旧备份',
          focused: this.focusedId === 'btn:cleanup-obsolete',
          disabled: this.busy,
          onClick: () => void this.triggerUninstall('cleanup-obsolete'),
        });
      }
      for (const b of buttons) {
        if (!b.disabled) this.registerFocus({ id: b.id, kind: 'button', activate: b.onClick });
      }
      if (buttons.length > 0) {
        canvas.drawButtonRow(row, 2, buttons, ' ');
        row += 2;
      }
    }

    if ((this.uninstallLogs.length > 0 || this.uninstallResult || this.uninstallError) && row + 3 <= bottom) {
      const resultLines: string[] = [];
      for (const line of this.uninstallLogs) resultLines.push(truncatePlain(line, innerWidth - 2));
      if (this.uninstallResult) {
        resultLines.push(paint(`[OK] 已完成操作：${this.uninstallResult.target}`, STYLE.bold, STYLE.fg.brightGreen));
      }
      if (this.uninstallError) {
        for (const w of wrapText(`[X] ${this.uninstallError}`, innerWidth - 2)) {
          resultLines.push(paint(w, STYLE.fg.brightRed));
        }
      }
      canvas.drawCard(row, '卸载执行日志', resultLines.slice(0, Math.max(2, bottom - row - 2)), {
        borderColor: this.uninstallError ? STYLE.fg.red : STYLE.fg.green,
      });
    }
  }

  private renderDataTab(canvas: ScreenCanvas, top: number, bottom: number, innerWidth: number): void {
    let row = top;
    const ov = this.dataOverview;

    // Data directory summary header card
    const modeLabel =
      ov.mode === 'providers'
        ? paint('YAML 配置模式 (providers.yaml)', STYLE.fg.brightGreen)
        : ov.mode === 'legacy'
          ? paint(`旧版 JSON 模式 (custom_models.json | ${ov.legacyModelCount} 个模型)`, STYLE.fg.brightYellow)
          : paint('未初始化（空目录）', STYLE.fg.gray);

    const headerLines: string[] = [];
    if (this.editingDataDir) {
      const inputId = 'input:dataDirInput';
      headerLines.push(
        '数据目录：' +
          canvas.formatTextInput(
            row + 1,
            13,
            Math.min(innerWidth - 12, 74),
            this.inputs.dataDirInput || '',
            '~/.gemini/antigravity',
            {
              id: inputId,
              focused: this.focusedId === inputId,
              onClick: () => {
                this.focusedId = inputId;
              },
            },
          ),
      );
      this.registerFocus({
        id: inputId,
        kind: 'input',
        inputKey: 'dataDirInput',
        activate: () => this.applyDataDirectoryChange(),
      });
    } else {
      const dirBudget = Math.max(12, innerWidth - 19 - displayWidth(modeLabel));
      headerLines.push(`数据目录：${truncatePlain(ov.directory, dirBudget)}   模式：${modeLabel}`);
    }
    headerLines.push(
      `YAML：${ov.providerCount} 个 Provider / ${ov.modelCount} 个模型 / ${ov.routingRuleCount} 条路由   ` +
        `身份映射：${ov.hasIdentities ? '有' : '无'}   加密凭据：${ov.credentialRecordCount} 条   本机备份：${ov.backups.length} 份`,
    );
    if (ov.error) {
      headerLines.push(paint(`[X] ${truncatePlain(ov.error, innerWidth - 6)}`, STYLE.fg.brightRed));
    }
    row = canvas.drawCard(row, '数据目录状态总览（凭据仅存本机，导出绝不包含密钥）', headerLines, {
      borderColor: STYLE.fg.cyan,
    });

    // Sub-navigation buttons
    const subButtons: ButtonSpec[] = [
      {
        id: 'btn:data-overview',
        label: '总览',
        variant: this.dataSubView === 'overview' ? 'primary' : 'secondary',
        focused: this.focusedId === 'btn:data-overview',
        onClick: () => {
          this.dataSubView = 'overview';
          this.dataActionResult = null;
        },
      },
      {
        id: 'btn:data-export-yaml',
        label: '导出 YAML',
        variant: this.dataSubView === 'export-yaml' ? 'primary' : 'secondary',
        focused: this.focusedId === 'btn:data-export-yaml',
        onClick: () => {
          this.dataSubView = 'export-yaml';
          this.inputs.exportYamlPath = defaultExportPath('yaml', this.cwd);
          this.dataActionResult = null;
        },
      },
      {
        id: 'btn:data-import-yaml',
        label: '导入 YAML',
        variant: this.dataSubView === 'import-yaml' ? 'primary' : 'secondary',
        focused: this.focusedId === 'btn:data-import-yaml',
        onClick: () => {
          this.dataSubView = 'import-yaml';
          this.dataActionResult = null;
        },
      },
      {
        id: 'btn:data-export-bundle',
        label: '导出完整数据包',
        variant: this.dataSubView === 'export-bundle' ? 'primary' : 'secondary',
        focused: this.focusedId === 'btn:data-export-bundle',
        onClick: () => {
          this.dataSubView = 'export-bundle';
          this.inputs.exportBundlePath = defaultExportPath('bundle', this.cwd);
          this.dataActionResult = null;
        },
      },
      {
        id: 'btn:data-import-bundle',
        label: '导入完整数据包',
        variant: this.dataSubView === 'import-bundle' ? 'primary' : 'secondary',
        focused: this.focusedId === 'btn:data-import-bundle',
        onClick: () => {
          this.dataSubView = 'import-bundle';
          this.dataActionResult = null;
        },
      },
      {
        id: 'btn:data-backup',
        label: '本机备份/恢复',
        variant: this.dataSubView === 'backup' ? 'primary' : 'secondary',
        focused: this.focusedId === 'btn:data-backup',
        onClick: () => {
          this.dataSubView = 'backup';
          this.dataActionResult = null;
          this.refreshDataOverview();
        },
      },
      {
        id: 'btn:data-change-dir',
        label: this.editingDataDir ? '确认目录' : '更改目录',
        focused: this.focusedId === 'btn:data-change-dir',
        onClick: () => {
          if (this.editingDataDir) this.applyDataDirectoryChange();
          else {
            this.editingDataDir = true;
            this.focusedId = 'input:dataDirInput';
          }
        },
      },
    ];
    for (const b of subButtons) this.registerFocus({ id: b.id, kind: 'button', activate: b.onClick });
    canvas.drawButtonRow(row, 2, subButtons, ' ');
    row += 2;

    if (row + 3 > bottom) return;

    if (this.dataSubView === 'overview') {
      const lines: string[] = [];
      if (ov.providers.length === 0) {
        lines.push('当前数据目录尚无 YAML Provider 配置。');
        lines.push(paint('你可以点击上方 [ 导入 YAML ] 或 [ 导入完整数据包 ] 导入已有配置。', STYLE.fg.gray));
      } else {
        lines.push(paint('已配置的 Provider 列表：', STYLE.bold, STYLE.fg.brightCyan));
        for (const p of ov.providers.slice(0, Math.max(3, bottom - row - 5))) {
          const status = p.enabled ? paint('启用', STYLE.fg.brightGreen) : paint('停用', STYLE.fg.gray);
          const cred = p.hasSavedCredentialRecord ? paint('[已存密钥]', STYLE.fg.brightCyan) : paint('[无本机密钥]', STYLE.fg.gray);
          lines.push(
            `- ${p.displayName} (${p.providerId}) | ${p.api} | ${p.modelCount} 模型 | ${status} ${cred}`,
          );
        }
      }
      lines.push('');
      lines.push(paint('数据功能说明：', STYLE.bold, STYLE.fg.white));
      lines.push(...wrapText('- YAML 导出/导入：跨设备共享 Provider 与模型，支持按 UUID 合并或预览后覆盖，不含密钥。', innerWidth - 2));
      lines.push(...wrapText('- 完整数据包 (.json)：打包 providers.yaml + 原生身份映射 + 路由规则（带 SHA-256，不含密钥）。', innerWidth - 2));
      lines.push(...wrapText('- 本机备份/恢复：备份整个配置目录（可选包含本机加密凭据，仅限同机同账户恢复）。', innerWidth - 2));
      canvas.drawCard(row, '数据总览', lines.slice(0, Math.max(3, bottom - row - 2)));
      return;
    }

    if (this.dataSubView === 'export-yaml') {
      const start = row + 1;
      const lines: string[] = [];
      const allId = 'radio:exp-all';
      const pickAll = () => {
        this.exportProviderRecordId = null;
      };
      lines.push(
        canvas.formatRadio(start, 3, this.exportProviderRecordId === null, '导出全部 Provider 与路由规则', {
          id: allId,
          focused: this.focusedId === allId,
          onClick: pickAll,
        }),
      );
      this.registerFocus({ id: allId, kind: 'toggle', activate: pickAll });

      for (let i = 0; i < Math.min(ov.providers.length, 4); i++) {
        const p = ov.providers[i];
        const pid = `radio:exp-p-${i}`;
        const pick = () => {
          this.exportProviderRecordId = p.recordId;
        };
        lines.push(
          canvas.formatRadio(
            start + lines.length,
            3,
            this.exportProviderRecordId === p.recordId,
            `仅导出：${p.displayName} (${p.providerId} | ${p.modelCount} 模型)`,
            { id: pid, focused: this.focusedId === pid, onClick: pick },
          ),
        );
        this.registerFocus({ id: pid, kind: 'toggle', activate: pick });
      }

      const inputRow = start + lines.length;
      const inId = 'input:exportYamlPath';
      lines.push(
        '输出文件：' +
          canvas.formatTextInput(
            inputRow,
            13,
            Math.min(innerWidth - 12, 74),
            this.inputs.exportYamlPath || '',
            '输入导出 .yaml 文件路径',
            {
              id: inId,
              focused: this.focusedId === inId,
              onClick: () => {
                this.focusedId = inId;
              },
            },
          ),
      );
      this.registerFocus({
        id: inId,
        kind: 'input',
        inputKey: 'exportYamlPath',
        activate: () => this.runExportYaml(),
      });

      this.appendDataResultLines(lines, innerWidth);
      row = canvas.drawCard(row, '导出 YAML 配置（不含 API Key 与私密请求头）', lines.slice(0, Math.max(3, bottom - row - 4)));
      if (row <= bottom) {
        const btn: ButtonSpec = {
          id: 'btn:do-export-yaml',
          label: '执行导出 YAML',
          variant: 'success',
          disabled: !ov.hasProvidersYaml,
          focused: this.focusedId === 'btn:do-export-yaml',
          onClick: () => this.runExportYaml(),
        };
        if (!btn.disabled) this.registerFocus({ id: btn.id, kind: 'button', activate: btn.onClick });
        canvas.drawButtonRow(row, 2, [btn], ' ');
      }
      return;
    }

    if (this.dataSubView === 'import-yaml') {
      const start = row + 1;
      const lines: string[] = [];
      const inId = 'input:importYamlPath';
      lines.push(
        '源文件：' +
          canvas.formatTextInput(
            start,
            11,
            Math.min(innerWidth - 10, 76),
            this.inputs.importYamlPath || '',
            '输入或拖入待导入的 providers.yaml 路径',
            {
              id: inId,
              focused: this.focusedId === inId,
              onClick: () => {
                this.focusedId = inId;
              },
            },
          ),
      );
      this.registerFocus({
        id: inId,
        kind: 'input',
        inputKey: 'importYamlPath',
        activate: () => this.runPreviewYamlImport(),
      });

      const rMergeId = 'radio:imp-merge';
      const rReplaceId = 'radio:imp-replace';
      const setMerge = () => {
        this.yamlImportMode = 'merge';
        this.yamlImportPreview = null;
        this.yamlImportPreviewHandle = null;
      };
      const setReplace = () => {
        this.yamlImportMode = 'replace';
        this.yamlImportPreview = null;
        this.yamlImportPreviewHandle = null;
      };
      lines.push(
        canvas.formatRadio(
          start + 1,
          3,
          this.yamlImportMode === 'merge',
          '合并导入 (Merge)：保留现有未包含的 Provider，按 UUID 合并模型与规则',
          { id: rMergeId, focused: this.focusedId === rMergeId, onClick: setMerge },
        ),
      );
      this.registerFocus({ id: rMergeId, kind: 'toggle', activate: setMerge });
      lines.push(
        canvas.formatRadio(
          start + 2,
          3,
          this.yamlImportMode === 'replace',
          '覆盖替换 (Replace)：以该文件替换整个配置（已匹配 UUID 的密钥仍会保留）',
          { id: rReplaceId, focused: this.focusedId === rReplaceId, onClick: setReplace },
        ),
      );
      this.registerFocus({ id: rReplaceId, kind: 'toggle', activate: setReplace });

      if (this.yamlImportPreview) {
        const pv = this.yamlImportPreview;
        lines.push('');
        lines.push(
          paint(
            `预览通过 (${pv.mode})：共 ${pv.providerCount} 个 Provider、${pv.modelCount} 个模型、${pv.routingRuleCount} 条路由`,
            STYLE.bold,
            STYLE.fg.brightGreen,
          ),
        );
        if (pv.addedProviders.length) {
          lines.push(`- 新增 Provider：${truncatePlain(pv.addedProviders.join(', '), innerWidth - 18)}`);
        }
        if (pv.updatedProviders.length) {
          lines.push(`- 更新 Provider：${truncatePlain(pv.updatedProviders.join(', '), innerWidth - 18)}`);
        }
        if (pv.deletedItems.length) {
          lines.push(
            paint(
              `- 将移除 ${pv.deletedItems.length} 项：${truncatePlain(pv.deletedItems.map((d) => d.name).join(', '), innerWidth - 20)}`,
              STYLE.fg.brightYellow,
            ),
          );
        }
        for (const w of pv.warnings.slice(0, 2)) {
          lines.push(paint(`! ${truncatePlain(w, innerWidth - 4)}`, STYLE.fg.brightYellow));
        }
      }
      this.appendDataResultLines(lines, innerWidth);
      row = canvas.drawCard(row, '导入 YAML 配置（预览确认后自动备份并原子写入）', lines.slice(0, Math.max(4, bottom - row - 4)));
      if (row <= bottom) {
        const buttons: ButtonSpec[] = [
          {
            id: 'btn:preview-yaml-import',
            label: '生成导入预览',
            variant: 'primary',
            focused: this.focusedId === 'btn:preview-yaml-import',
            onClick: () => this.runPreviewYamlImport(),
          },
          {
            id: 'btn:confirm-yaml-import',
            label: '确认写入配置',
            variant: 'success',
            disabled: !this.yamlImportPreviewHandle,
            focused: this.focusedId === 'btn:confirm-yaml-import',
            onClick: () => this.runConfirmYamlImport(),
          },
        ];
        for (const b of buttons) {
          if (!b.disabled) this.registerFocus({ id: b.id, kind: 'button', activate: b.onClick });
        }
        canvas.drawButtonRow(row, 2, buttons, ' ');
      }
      return;
    }

    if (this.dataSubView === 'export-bundle') {
      const start = row + 1;
      const lines: string[] = [];
      const inId = 'input:exportBundlePath';
      lines.push(
        '输出文件：' +
          canvas.formatTextInput(
            start,
            13,
            Math.min(innerWidth - 12, 74),
            this.inputs.exportBundlePath || '',
            '输入导出数据包 .json 路径',
            {
              id: inId,
              focused: this.focusedId === inId,
              onClick: () => {
                this.focusedId = inId;
              },
            },
          ),
      );
      this.registerFocus({
        id: inId,
        kind: 'input',
        inputKey: 'exportBundlePath',
        activate: () => this.runExportBundle(),
      });

      const cbId = 'toggle:bundle-legacy';
      const toggleLegacy = () => {
        this.includeRedactedLegacy = !this.includeRedactedLegacy;
      };
      lines.push(
        canvas.formatCheckbox(
          start + 1,
          3,
          this.includeRedactedLegacy,
          '附带已脱敏的旧版 custom_models.json（自动清除全部 API Key / Headers / OAuth 令牌）',
          {
            id: cbId,
            focused: this.focusedId === cbId,
            disabled: !ov.hasLegacyModels,
            onClick: toggleLegacy,
          },
        ),
      );
      if (ov.hasLegacyModels) this.registerFocus({ id: cbId, kind: 'toggle', activate: toggleLegacy });
      lines.push(
        ...wrapText(
          '打包范围：providers.yaml、custom_model_identities.json、provider_legacy_aliases.json、native_model_redirects.json（均带 SHA-256 校验，绝不含密钥）。',
          innerWidth - 2,
        ).map((w) => paint(w, STYLE.fg.gray)),
      );
      this.appendDataResultLines(lines, innerWidth);
      row = canvas.drawCard(row, '导出完整可迁移配置数据包 (.json)', lines.slice(0, Math.max(4, bottom - row - 4)));
      if (row <= bottom) {
        const btn: ButtonSpec = {
          id: 'btn:do-export-bundle',
          label: '导出完整数据包',
          variant: 'success',
          focused: this.focusedId === 'btn:do-export-bundle',
          onClick: () => this.runExportBundle(),
        };
        this.registerFocus({ id: btn.id, kind: 'button', activate: btn.onClick });
        canvas.drawButtonRow(row, 2, [btn], ' ');
      }
      return;
    }

    if (this.dataSubView === 'import-bundle') {
      const start = row + 1;
      const lines: string[] = [];
      const inId = 'input:importBundlePath';
      lines.push(
        '数据包路径：' +
          canvas.formatTextInput(
            start,
            15,
            Math.min(innerWidth - 14, 72),
            this.inputs.importBundlePath || '',
            '输入或拖入 antigravity-data-bundle-*.json 路径',
            {
              id: inId,
              focused: this.focusedId === inId,
              onClick: () => {
                this.focusedId = inId;
              },
            },
          ),
      );
      this.registerFocus({
        id: inId,
        kind: 'input',
        inputKey: 'importBundlePath',
        activate: () => this.runPreviewBundleImport(),
      });

      if (this.bundleImportPreview) {
        const bp = this.bundleImportPreview;
        lines.push('');
        lines.push(
          paint(
            `[OK] SHA-256 校验通过（导出时间：${bp.exportedAt} | v${bp.addonVersion}）`,
            STYLE.bold,
            STYLE.fg.brightGreen,
          ),
        );
        lines.push(`- 包含文件：${bp.fileNames.join(', ')}`);
        lines.push(`- YAML 模型：${bp.providerCount} 个 Provider / ${bp.modelCount} 个模型   原生身份映射：${bp.hasIdentities ? '有' : '无'}`);
        for (const w of bp.warnings.slice(0, 2)) {
          lines.push(paint(`! ${truncatePlain(w, innerWidth - 4)}`, STYLE.fg.brightYellow));
        }
      }
      this.appendDataResultLines(lines, innerWidth);
      row = canvas.drawCard(row, '导入完整配置数据包 (.json)', lines.slice(0, Math.max(4, bottom - row - 4)));
      if (row <= bottom) {
        const buttons: ButtonSpec[] = [
          {
            id: 'btn:preview-bundle',
            label: '校验并预览数据包',
            variant: 'primary',
            focused: this.focusedId === 'btn:preview-bundle',
            onClick: () => this.runPreviewBundleImport(),
          },
          {
            id: 'btn:confirm-bundle-import',
            label: '确认恢复数据包',
            variant: 'success',
            disabled: !this.bundleImportPreview,
            focused: this.focusedId === 'btn:confirm-bundle-import',
            onClick: () => this.runConfirmBundleImport(),
          },
        ];
        for (const b of buttons) {
          if (!b.disabled) this.registerFocus({ id: b.id, kind: 'button', activate: b.onClick });
        }
        canvas.drawButtonRow(row, 2, buttons, ' ');
      }
      return;
    }

    // Local Backup & Restore view
    const start = row + 1;
    const lines: string[] = [];
    const cbCredId = 'toggle:backup-creds';
    const toggleCred = () => {
      this.backupIncludeCredentials = !this.backupIncludeCredentials;
    };
    lines.push(
      canvas.formatCheckbox(
        start,
        3,
        this.backupIncludeCredentials,
        '同时原样备份本机加密凭据与会话（仅限本机同账户恢复，绝不解密，切勿分享给他人！）',
        { id: cbCredId, focused: this.focusedId === cbCredId, onClick: toggleCred },
      ),
    );
    this.registerFocus({ id: cbCredId, kind: 'toggle', activate: toggleCred });

    const bInId = 'input:restoreBackupPath';
    lines.push(
      '恢复目录：' +
        canvas.formatTextInput(
          start + 1,
          13,
          Math.min(innerWidth - 12, 74),
          this.inputs.restoreBackupPath || '',
          '点击下方已有备份，或手动输入备份文件夹路径',
          {
            id: bInId,
            focused: this.focusedId === bInId,
            onClick: () => {
              this.focusedId = bInId;
            },
          },
        ),
    );
    this.registerFocus({
      id: bInId,
      kind: 'input',
      inputKey: 'restoreBackupPath',
      activate: () => this.runRestoreLocalBackup(),
    });

    if (ov.backups.length > 0) {
      lines.push(paint('已有本机备份（点击选中）：', STYLE.bold, STYLE.fg.brightCyan));
      for (let i = 0; i < Math.min(ov.backups.length, 3); i++) {
        const bk = ov.backups[i];
        const bkRow = start + lines.length;
        const bkId = `bk:${i}`;
        const chosen = this.selectedBackupPath === bk.path;
        const onPick = () => {
          this.selectedBackupPath = bk.path;
          this.inputs.restoreBackupPath = bk.path;
        };
        const label = `${chosen ? paint('* ', STYLE.fg.brightGreen) : '- '}${bk.name} (${bk.fileNames.length} 项${bk.includesCredentials ? ' | 含加密凭据' : ''})`;
        lines.push((this.focusedId === bkId ? paint('> ', STYLE.fg.brightCyan) : '  ') + truncateAnsi(label, innerWidth - 4));
        canvas.addHit({ id: bkId, x1: 3, y1: bkRow, x2: canvas.width - 2, y2: bkRow, onClick: onPick });
        this.registerFocus({ id: bkId, kind: 'item', activate: onPick });
      }
    } else {
      lines.push(paint('暂无历史备份，可点击下方按钮创建第一份备份。', STYLE.fg.gray));
    }

    this.appendDataResultLines(lines, innerWidth);
    row = canvas.drawCard(row, '本机备份与恢复', lines.slice(0, Math.max(4, bottom - row - 4)));
    if (row <= bottom) {
      const buttons: ButtonSpec[] = [
        {
          id: 'btn:create-backup',
          label: '创建本机备份',
          variant: 'primary',
          focused: this.focusedId === 'btn:create-backup',
          onClick: () => this.runCreateLocalBackup(),
        },
        {
          id: 'btn:restore-backup',
          label: '从选中备份恢复',
          variant: 'success',
          focused: this.focusedId === 'btn:restore-backup',
          onClick: () => this.runRestoreLocalBackup(),
        },
      ];
      for (const b of buttons) this.registerFocus({ id: b.id, kind: 'button', activate: b.onClick });
      canvas.drawButtonRow(row, 2, buttons, ' ');
    }
  }

  private appendDataResultLines(lines: string[], innerWidth: number): void {
    if (!this.dataActionResult) return;
    lines.push('');
    const color = this.dataActionResult.level === 'ok' ? STYLE.fg.brightGreen : STYLE.fg.brightRed;
    for (const item of this.dataActionResult.lines) {
      for (const w of wrapText(item, innerWidth - 2)) {
        lines.push(paint(w, color));
      }
    }
  }

  private renderDoctorTab(canvas: ScreenCanvas, top: number, bottom: number, innerWidth: number): void {
    let row = top;
    const buttons: ButtonSpec[] = [
      {
        id: 'btn:run-doctor',
        label: this.diagnosticLoading ? '正在诊断...' : '重新运行环境诊断',
        variant: 'primary',
        disabled: this.diagnosticLoading,
        focused: this.focusedId === 'btn:run-doctor',
        onClick: () => void this.triggerDiagnostics(),
      },
      {
        id: 'btn:export-doctor',
        label: '导出诊断报告 (.json)',
        disabled: !this.diagnosticReport,
        focused: this.focusedId === 'btn:export-doctor',
        onClick: () => this.exportDiagnosticReport(),
      },
    ];
    for (const b of buttons) {
      if (!b.disabled) this.registerFocus({ id: b.id, kind: 'button', activate: b.onClick });
    }
    canvas.drawButtonRow(row, 2, buttons, ' ');
    row += 2;

    const lines: string[] = [];
    if (this.diagnosticLoading) {
      lines.push(paint('正在执行只读环境诊断，请稍候...', STYLE.fg.brightCyan));
    } else if (!this.diagnosticReport) {
      lines.push('点击上方「重新运行环境诊断」开始检查。');
    } else {
      const rep = this.diagnosticReport;
      lines.push(
        rep.healthy
          ? paint('[OK] 总体状态：健康（无阻塞性错误）', STYLE.bold, STYLE.fg.brightGreen)
          : paint('[!] 总体状态：存在需要修复的错误项', STYLE.bold, STYLE.fg.brightRed),
      );
      lines.push(paint(truncatePlain(`检测时间：${rep.generatedAt}   数据目录：${rep.dataDirectory}`, innerWidth), STYLE.fg.gray));
      lines.push('');
      for (const check of rep.checks) {
        const tag =
          check.status === 'ok'
            ? paint('[OK 正常]', STYLE.bold, STYLE.fg.brightGreen)
            : check.status === 'warning'
              ? paint('[!  警告]', STYLE.bold, STYLE.fg.brightYellow)
              : check.status === 'error'
                ? paint('[X  错误]', STYLE.bold, STYLE.fg.brightRed)
                : paint('[i  信息]', STYLE.fg.brightCyan);
        const wrapped = wrapText(`${check.name}：${check.message}`, Math.max(16, innerWidth - 11));
        lines.push(`${tag} ${wrapped[0]}`);
        for (let i = 1; i < wrapped.length; i++) {
          lines.push(`          ${wrapped[i]}`);
        }
      }
    }

    const maxBody = Math.max(4, bottom - row - 2);
    const maxScroll = Math.max(0, lines.length - maxBody);
    this.scrollOffset = Math.min(this.scrollOffset, maxScroll);
    const visible = lines.slice(this.scrollOffset, this.scrollOffset + maxBody);
    canvas.drawCard(
      row,
      `环境诊断结果${maxScroll > 0 ? `（滚动 ${this.scrollOffset + 1}/${maxScroll + 1}）` : ''}`,
      visible,
      {
        borderColor:
          this.diagnosticReport && !this.diagnosticReport.healthy ? STYLE.fg.red : STYLE.fg.cyan,
      },
    );
  }
}

/** Launch the interactive full-screen TUI bound to `process.stdin` / `process.stdout`. */
export async function launchInteractiveTui(options: TuiAppOptions = {}): Promise<void> {
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    throw new Error(
      '当前终端不是交互式 TTY。请在交互式终端（如 Windows Terminal / macOS Terminal / bash）中运行，或使用 --help 查看非交互式 CLI 参数。',
    );
  }

  const stdin = process.stdin;
  const stdout = process.stdout;
  const parser = new TerminalInputParser();
  const flusher = new ScreenFlusher();

  let cleanedUp = false;
  const cleanup = () => {
    if (cleanedUp) return;
    cleanedUp = true;
    try {
      if (stdin.isTTY) stdin.setRawMode(false);
    } catch {
      // ignore
    }
    stdin.pause();
    stdout.write(
      TERM.pasteOff +
        TERM.mouseOff +
        TERM.cursorShow +
        STYLE.reset +
        TERM.wrapOn +
        TERM.altScreenOff,
    );
  };

  let resolveDone!: () => void;
  const donePromise = new Promise<void>((resolve) => {
    resolveDone = resolve;
  });

  const app = new AntigravityTuiApp({
    ...options,
    onExit: () => {
      cleanup();
      resolveDone();
    },
  });

  const redraw = () => {
    if (cleanedUp || app.exited) return;
    const cols = stdout.columns || 100;
    const rows = stdout.rows || 30;
    const frame = app.render(cols, rows);
    flusher.flush((chunk) => stdout.write(chunk), frame);
  };

  app.onRenderNeeded(redraw);

  const onData = (chunk: Buffer) => {
    for (const event of parser.feed(chunk)) {
      app.handleInput(event);
      if (app.exited) break;
    }
    redraw();
  };

  const onResize = () => {
    flusher.reset();
    redraw();
  };

  const onSignal = () => {
    cleanup();
    resolveDone();
  };

  try {
    stdout.write(
      TERM.altScreenOn +
        TERM.wrapOff +
        TERM.cursorHide +
        TERM.mouseOn +
        TERM.pasteOn +
        STYLE.reset +
        TERM.clear,
    );
    stdin.setRawMode(true);
    stdin.resume();
    stdin.on('data', onData);
    stdout.on('resize', onResize);
    process.on('SIGINT', onSignal);
    process.on('SIGTERM', onSignal);

    redraw();
    await donePromise;
  } finally {
    stdin.off('data', onData);
    stdout.off('resize', onResize);
    process.off('SIGINT', onSignal);
    process.off('SIGTERM', onSignal);
    cleanup();
  }
}
