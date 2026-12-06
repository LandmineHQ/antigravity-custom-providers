import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import {
  normalizeProviderConfig,
  parseProviderConfig,
  serializeProviderConfig,
  type ProviderConfig,
} from '../src/providerConfig';
import { ProviderConfigStore, PROVIDER_CONFIG_FILE } from '../src/providerConfigStore';
import { ProviderService } from '../src/providerService';
import { readModelConfig, type ModelEntry, type SecretCodec } from '../src/modelStore';
import { getEmbeddedPayloadMeta } from './payload';
import type {
  DataDirectoryOverview,
  LocalBackupInfo,
  PortableBundle,
  PortableBundlePreview,
  ProviderSummaryItem,
  YamlImportPreview,
} from './types';

const MAX_IMPORT_BYTES = 4 * 1024 * 1024;
const PORTABLE_CONFIG_FILES = [
  'providers.yaml',
  'custom_model_identities.json',
  'provider_legacy_aliases.json',
  'native_model_redirects.json',
] as const;

const LOCAL_SECRET_FILES = [
  'provider_credentials.json',
  '.model-credentials-key',
  'custom_models.json',
] as const;

const PORTABLE_ALLOWLIST = new Set<string>([
  ...PORTABLE_CONFIG_FILES,
  'custom_models.json',
]);

const NON_DECRYPTING_CODEC: SecretCodec = {
  encryptString() {
    throw new Error('Standalone TUI does not encrypt or write plaintext secrets.');
  },
  decryptString() {
    throw new Error('Standalone TUI does not decrypt host secrets.');
  },
};

function sha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

function sameId(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase();
}

function timestampSlug(now = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return [
    now.getFullYear(),
    pad(now.getMonth() + 1),
    pad(now.getDate()),
    '-',
    pad(now.getHours()),
    pad(now.getMinutes()),
    pad(now.getSeconds()),
  ].join('');
}

function writeFileAtomic(filename: string, content: string | Buffer, mode = 0o600): void {
  const dir = path.dirname(filename);
  fs.mkdirSync(dir, { recursive: true });
  const temp = `${filename}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(temp, content, { mode, flag: 'wx' });
    fs.renameSync(temp, filename);
  } finally {
    if (fs.existsSync(temp)) fs.unlinkSync(temp);
  }
}

function readBoundedUtf8(filename: string, label: string): string {
  const resolved = path.resolve(filename);
  if (!fs.existsSync(resolved)) {
    throw new Error(`找不到${label}：${resolved}`);
  }
  const stat = fs.lstatSync(resolved);
  if (stat.isSymbolicLink() || !stat.isFile()) {
    throw new Error(`${label}必须是普通文件（拒绝符号链接或目录）：${resolved}`);
  }
  if (stat.size > MAX_IMPORT_BYTES) {
    throw new Error(`${label}超过 4 MB 大小限制。`);
  }
  return fs.readFileSync(resolved, 'utf8');
}

function readCredentialRecordIds(directory: string): Set<string> {
  const filename = path.join(directory, 'provider_credentials.json');
  const ids = new Set<string>();
  if (!fs.existsSync(filename)) return ids;
  try {
    const parsed = JSON.parse(fs.readFileSync(filename, 'utf8')) as {
      version?: number;
      providers?: Record<string, unknown>;
    };
    if (parsed?.version === 1 && parsed.providers && typeof parsed.providers === 'object') {
      for (const id of Object.keys(parsed.providers)) {
        ids.add(id.toLowerCase());
      }
    }
  } catch {
    // Metadata inspection ignores corrupt file; diagnostics reports it explicitly.
  }
  return ids;
}

/** Scrub all secrets from legacy models before writing into a shareable bundle. */
function scrubLegacyModelsForPortableExport(models: ModelEntry[]): Record<string, unknown>[] {
  return models.map((model) => {
    const clean: Record<string, unknown> = { ...model };
    clean.apiKey = '';
    clean.encrypted = false;
    delete clean.customHeaders;
    delete clean.extraHeaders;
    delete clean.headers;
    delete clean.encryptedHeaders;
    delete clean.googleAccounts;
    delete clean.encryptedGoogleAccounts;
    return clean;
  });
}

export function defaultDataDirectory(options: { env?: NodeJS.ProcessEnv; home?: string } = {}): string {
  const env = options.env ?? process.env;
  const home = options.home ?? os.homedir();
  if (env.ANTIGRAVITY_DATA_DIR?.trim()) {
    return path.resolve(env.ANTIGRAVITY_DATA_DIR.trim());
  }
  return path.join(home, '.gemini', 'antigravity');
}

export function listLocalBackups(dataDirectory: string): LocalBackupInfo[] {
  const backupsRoot = path.join(path.resolve(dataDirectory), 'backups');
  if (!fs.existsSync(backupsRoot)) return [];
  const results: LocalBackupInfo[] = [];
  try {
    for (const entry of fs.readdirSync(backupsRoot)) {
      const full = path.join(backupsRoot, entry);
      let stat: fs.Stats;
      try {
        stat = fs.lstatSync(full);
      } catch {
        continue;
      }
      if (!stat.isDirectory() || stat.isSymbolicLink()) continue;
      const files = fs.readdirSync(full).filter((name) => name !== 'backup-manifest.json');
      let createdAt = stat.mtime.toISOString();
      let includesCredentials =
        files.includes('provider_credentials.json') || files.includes('.model-credentials-key');
      const manifestPath = path.join(full, 'backup-manifest.json');
      if (fs.existsSync(manifestPath)) {
        try {
          const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as {
            createdAt?: string;
            includesCredentials?: boolean;
          };
          if (manifest.createdAt) createdAt = manifest.createdAt;
          if (typeof manifest.includesCredentials === 'boolean') {
            includesCredentials = manifest.includesCredentials;
          }
        } catch {
          // Use filesystem metadata fallback
        }
      }
      if (files.length > 0) {
        results.push({
          name: entry,
          path: full,
          createdAt,
          fileNames: files.sort(),
          includesCredentials,
        });
      }
    }
  } catch {
    return [];
  }
  return results.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

/** Read-only overview of an Antigravity addon data directory (never reads secret values). */
export function inspectDataDirectory(dataDirectory: string): DataDirectoryOverview {
  const directory = path.resolve(dataDirectory);
  const exists = fs.existsSync(directory);
  const yamlPath = path.join(directory, PROVIDER_CONFIG_FILE);
  const legacyPath = path.join(directory, 'custom_models.json');
  const credPath = path.join(directory, 'provider_credentials.json');
  const identitiesPath = path.join(directory, 'custom_model_identities.json');
  const aliasesPath = path.join(directory, 'provider_legacy_aliases.json');
  const redirectsPath = path.join(directory, 'native_model_redirects.json');
  const sessionsPath = path.join(directory, 'session_models');
  const localKeyPath = path.join(directory, '.model-credentials-key');

  const hasProvidersYaml = exists && fs.existsSync(yamlPath);
  const hasLegacyModels = exists && fs.existsSync(legacyPath);
  const hasCredentials = exists && fs.existsSync(credPath);
  const credentialIds = readCredentialRecordIds(directory);

  const providers: ProviderSummaryItem[] = [];
  let providerCount = 0;
  let modelCount = 0;
  let routingRuleCount = 0;
  let legacyModelCount = 0;
  let diagnostics: { code: string; path: string; message: string }[] = [];
  let error: string | undefined;

  if (hasProvidersYaml) {
    try {
      const parsed = parseProviderConfig(fs.readFileSync(yamlPath, 'utf8'));
      const entries = Object.entries(parsed.config.providers);
      providerCount = entries.length;
      routingRuleCount = parsed.config.routing.rules.length;
      diagnostics = parsed.diagnostics.map((d) => ({
        code: d.code,
        path: d.path,
        message: d.message,
      }));
      for (const [providerId, record] of entries) {
        modelCount += record.models.length;
        providers.push({
          providerId,
          recordId: record.recordId,
          displayName: record.displayName || providerId,
          api: record.api,
          baseURL: record.baseURL,
          enabled: record.enabled !== false,
          modelCount: record.models.length,
          hasSavedCredentialRecord: credentialIds.has(record.recordId.toLowerCase()),
        });
      }
    } catch (err) {
      error = `providers.yaml 解析失败：${(err as Error).message}`;
    }
  }

  if (hasLegacyModels) {
    try {
      legacyModelCount = readModelConfig(legacyPath).length;
    } catch {
      if (!error) error = 'custom_models.json 无法解析，请检查 JSON 语法。';
    }
  }

  const mode = hasProvidersYaml ? 'providers' : hasLegacyModels ? 'legacy' : 'empty';
  return {
    directory,
    exists,
    mode,
    hasProvidersYaml,
    hasLegacyModels,
    hasCredentials,
    credentialRecordCount: credentialIds.size,
    hasIdentities: exists && fs.existsSync(identitiesPath),
    hasLegacyAliases: exists && fs.existsSync(aliasesPath),
    hasLegacyRedirects: exists && fs.existsSync(redirectsPath),
    hasSessionModels: exists && fs.existsSync(sessionsPath),
    hasLocalKey: exists && fs.existsSync(localKeyPath),
    providerCount,
    modelCount,
    routingRuleCount,
    legacyModelCount,
    providers,
    diagnostics,
    backups: exists ? listLocalBackups(directory) : [],
    error,
  };
}

function createReadWriteService(dataDirectory: string): ProviderService {
  return new ProviderService({
    directory: path.resolve(dataDirectory),
    codec: NON_DECRYPTING_CODEC,
    readLegacy: () => readModelConfig(path.join(dataDirectory, 'custom_models.json')),
    readLegacyRedirects: () => ({ version: 1, redirects: [] }),
  });
}

/**
 * Export `providers.yaml` (all providers or one provider by recordId).
 * Guaranteed to contain NO saved API keys or private headers.
 */
export function exportProvidersYaml(options: {
  dataDirectory: string;
  outputPath: string;
  providerRecordId?: string;
}): { outputPath: string; providerCount: number; modelCount: number; yaml: string } {
  const dataDir = path.resolve(options.dataDirectory);
  const yamlPath = path.join(dataDir, PROVIDER_CONFIG_FILE);
  if (!fs.existsSync(yamlPath)) {
    throw new Error(`数据目录中尚无 ${PROVIDER_CONFIG_FILE}，无法导出 YAML 配置。`);
  }
  const parsed = parseProviderConfig(fs.readFileSync(yamlPath, 'utf8'));
  const config: ProviderConfig = JSON.parse(JSON.stringify(parsed.config));
  if (options.providerRecordId) {
    const match = Object.entries(config.providers).find(([, p]) =>
      sameId(p.recordId, options.providerRecordId!),
    );
    if (!match) {
      throw new Error(`未找到指定的 Provider 记录：${options.providerRecordId}`);
    }
    config.providers = { [match[0]]: match[1] };
    config.routing = { defaultTarget: 'origin', rules: [] };
  }
  const yaml = serializeProviderConfig(config);
  let resolvedOut = path.resolve(options.outputPath);
  if (fs.existsSync(resolvedOut) && fs.lstatSync(resolvedOut).isDirectory()) {
    resolvedOut = path.join(resolvedOut, `antigravity-providers-${timestampSlug()}.yaml`);
  }
  writeFileAtomic(resolvedOut, yaml, 0o644);
  const providerCount = Object.keys(config.providers).length;
  const modelCount = Object.values(config.providers).reduce((sum, p) => sum + p.models.length, 0);
  return { outputPath: resolvedOut, providerCount, modelCount, yaml };
}

/** Preview importing a `providers.yaml` file without writing anything yet. */
export function previewYamlImport(options: {
  dataDirectory: string;
  sourcePath: string;
  mode: 'merge' | 'replace';
}): { preview: YamlImportPreview; token?: string; service?: ProviderService; incomingConfig?: ProviderConfig } {
  const dataDir = path.resolve(options.dataDirectory);
  let sourcePath = path.resolve(options.sourcePath);
  if (fs.existsSync(sourcePath) && fs.lstatSync(sourcePath).isDirectory()) {
    sourcePath = path.join(sourcePath, PROVIDER_CONFIG_FILE);
  }
  const rawYaml = readBoundedUtf8(sourcePath, 'YAML 配置文件');
  const parsedIncoming = parseProviderConfig(rawYaml);
  const normalizedIncoming = normalizeProviderConfig(parsedIncoming.config);

  const yamlPath = path.join(dataDir, PROVIDER_CONFIG_FILE);
  const hasExistingYaml = fs.existsSync(yamlPath);
  const hasLegacyConflict = !hasExistingYaml && fs.existsSync(path.join(dataDir, 'custom_models.json'));

  if (!hasExistingYaml) {
    const providers = Object.values(normalizedIncoming.config.providers);
    const warnings = [
      '导入 YAML 不包含 API Key 或私密请求头；导入后请在 Antigravity 设置中为各 Provider 录入密钥（或配置 apiKeyEnv）。',
    ];
    if (hasLegacyConflict) {
      warnings.push(
        '检测到数据目录存在旧版 custom_models.json。确认导入将在备份旧文件后启用新的 providers.yaml 配置模式。',
      );
    }
    return {
      incomingConfig: normalizedIncoming.config,
      preview: {
        mode: 'initialize',
        sourcePath,
        willInitializeFromEmpty: true,
        hasLegacyConflict,
        providerCount: providers.length,
        modelCount: providers.reduce((s, p) => s + p.models.length, 0),
        routingRuleCount: normalizedIncoming.config.routing.rules.length,
        addedProviders: Object.entries(normalizedIncoming.config.providers).map(
          ([id, p]) => `${p.displayName || id} (${id})`,
        ),
        updatedProviders: [],
        deletedItems: [],
        diagnostics: normalizedIncoming.diagnostics.map((d) => ({
          code: d.code,
          path: d.path,
          message: d.message,
        })),
        warnings,
        normalizedYaml: serializeProviderConfig(normalizedIncoming.config),
      },
    };
  }

  // Existing providers.yaml: delegate merge/replace preview to ProviderService
  const existingParsed = parseProviderConfig(fs.readFileSync(yamlPath, 'utf8'));
  const existingIds = new Set(
    Object.values(existingParsed.config.providers).map((p) => p.recordId.toLowerCase()),
  );
  const service = createReadWriteService(dataDir);
  const actions = service.actions();
  const result = actions['storage:providers-preview-import']({
    yaml: rawYaml,
    mode: options.mode,
  }) as {
    token: string;
    preview: {
      config: ProviderConfig;
      diagnostics: { code: string; path: string; message: string }[];
      deleted: { recordId: string; name: string }[];
      warnings: { message: string }[];
    };
  };

  const addedProviders: string[] = [];
  const updatedProviders: string[] = [];
  for (const [id, provider] of Object.entries(parsedIncoming.config.providers)) {
    const label = `${provider.displayName || id} (${id})`;
    if (existingIds.has(provider.recordId.toLowerCase())) updatedProviders.push(label);
    else addedProviders.push(label);
  }

  const finalProviders = Object.values(result.preview.config.providers);
  return {
    token: result.token,
    service,
    preview: {
      mode: options.mode,
      sourcePath,
      willInitializeFromEmpty: false,
      hasLegacyConflict: false,
      providerCount: finalProviders.length,
      modelCount: finalProviders.reduce((s, p) => s + p.models.length, 0),
      routingRuleCount: result.preview.config.routing.rules.length,
      addedProviders,
      updatedProviders,
      deletedItems: result.preview.deleted || [],
      diagnostics: result.preview.diagnostics || [],
      warnings: [
        '导入 YAML 不包含 API Key 或私密请求头；匹配 UUID 的已有密钥会被保留，新增 Provider 需在 Antigravity 设置中填写密钥。',
        ...(result.preview.deleted.length > 0
          ? [`本次替换将移除 ${result.preview.deleted.length} 个现有 Provider/模型（并清理对应已删除 Provider 的密钥记录）。`]
          : []),
      ],
      normalizedYaml: serializeProviderConfig(result.preview.config),
    },
  };
}

/** Commit a previously previewed YAML import after backing up existing configuration. */
export function confirmYamlImport(options: {
  dataDirectory: string;
  previewHandle: ReturnType<typeof previewYamlImport>;
}): { backupPath: string | null; providerCount: number; modelCount: number } {
  const dataDir = path.resolve(options.dataDirectory);
  fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });

  let backupPath: string | null = null;
  const existingOverview = inspectDataDirectory(dataDir);
  if (existingOverview.hasProvidersYaml || existingOverview.hasLegacyModels) {
    backupPath = createLocalBackup({
      dataDirectory: dataDir,
      backupDirectory: path.join(dataDir, 'backups', `pre-yaml-import-${timestampSlug()}`),
      includeCredentials: false,
    }).backupDirectory;
  }

  const { previewHandle } = options;
  if (previewHandle.preview.willInitializeFromEmpty) {
    const store = new ProviderConfigStore(path.join(dataDir, PROVIDER_CONFIG_FILE));
    try {
      store.initialize(previewHandle.incomingConfig!);
    } finally {
      store.close();
    }
  } else {
    const actions = previewHandle.service!.actions();
    actions['storage:providers-confirm-import']({ token: previewHandle.token! });
  }

  return {
    backupPath,
    providerCount: previewHandle.preview.providerCount,
    modelCount: previewHandle.preview.modelCount,
  };
}

/**
 * Export a portable, zero-secret JSON data bundle containing providers.yaml,
 * native model identities, legacy aliases, and redirects (optionally scrubbed legacy models).
 */
export function exportPortableBundle(options: {
  dataDirectory: string;
  outputPath: string;
  includeRedactedLegacy?: boolean;
}): { outputPath: string; fileNames: string[]; bundle: PortableBundle } {
  const dataDir = path.resolve(options.dataDirectory);
  const files: Record<string, string> = {};
  const hashes: Record<string, string> = {};

  for (const name of PORTABLE_CONFIG_FILES) {
    const full = path.join(dataDir, name);
    if (!fs.existsSync(full)) continue;
    const raw = readBoundedUtf8(full, name);
    if (name === 'providers.yaml') {
      // Parse and re-serialize through strict schema to guarantee zero secrets
      const parsed = parseProviderConfig(raw);
      const serialized = serializeProviderConfig(parsed.config);
      files[name] = serialized;
      hashes[name] = sha256(serialized);
    } else {
      // Validate JSON files before embedding
      JSON.parse(raw);
      files[name] = raw;
      hashes[name] = sha256(raw);
    }
  }

  let includedLegacy = false;
  if (options.includeRedactedLegacy) {
    const legacyPath = path.join(dataDir, 'custom_models.json');
    if (fs.existsSync(legacyPath)) {
      const models = readModelConfig(legacyPath);
      const scrubbed = JSON.stringify({ models: scrubLegacyModelsForPortableExport(models) }, null, 2) + '\n';
      files['custom_models.json'] = scrubbed;
      hashes['custom_models.json'] = sha256(scrubbed);
      includedLegacy = true;
    }
  }

  if (Object.keys(files).length === 0) {
    throw new Error(`数据目录 ${dataDir} 中没有可导出的配置文件。`);
  }

  const bundle: PortableBundle = {
    schemaVersion: 1,
    kind: 'antigravity-data-bundle',
    exportedAt: new Date().toISOString(),
    addonVersion: getEmbeddedPayloadMeta().addonVersion,
    includesRedactedLegacy: includedLegacy,
    files,
    sha256: hashes,
  };

  let resolvedOut = path.resolve(options.outputPath);
  if (fs.existsSync(resolvedOut) && fs.lstatSync(resolvedOut).isDirectory()) {
    resolvedOut = path.join(resolvedOut, `antigravity-data-bundle-${timestampSlug()}.json`);
  }
  writeFileAtomic(resolvedOut, JSON.stringify(bundle, null, 2) + '\n', 0o644);
  return {
    outputPath: resolvedOut,
    fileNames: Object.keys(files).sort(),
    bundle,
  };
}

/** Validate and preview a portable data bundle before importing. */
export function previewPortableBundle(sourcePath: string): {
  preview: PortableBundlePreview;
  bundle: PortableBundle;
} {
  const resolved = path.resolve(sourcePath);
  const raw = readBoundedUtf8(resolved, '配置数据包');
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error('配置数据包不是有效的 JSON 文件。');
  }

  const bundle = parsed as PortableBundle;
  if (
    !bundle ||
    bundle.schemaVersion !== 1 ||
    bundle.kind !== 'antigravity-data-bundle' ||
    !bundle.files ||
    typeof bundle.files !== 'object' ||
    Array.isArray(bundle.files) ||
    !bundle.sha256 ||
    typeof bundle.sha256 !== 'object'
  ) {
    throw new Error('配置数据包格式不受支持或结构无效。');
  }

  const fileNames = Object.keys(bundle.files);
  if (fileNames.length === 0) {
    throw new Error('配置数据包不包含任何配置文件。');
  }

  let providerCount = 0;
  let modelCount = 0;

  for (const name of fileNames) {
    if (!PORTABLE_ALLOWLIST.has(name)) {
      throw new Error(`配置数据包包含不受允许的文件项（已拒绝）：${name}`);
    }
    const content = bundle.files[name];
    if (typeof content !== 'string') {
      throw new Error(`配置数据包文件项内容无效：${name}`);
    }
    if (sha256(content) !== bundle.sha256[name]) {
      throw new Error(`配置数据包 SHA-256 校验失败：${name}`);
    }
    if (name === 'providers.yaml') {
      const config = parseProviderConfig(content).config;
      providerCount = Object.keys(config.providers).length;
      modelCount = Object.values(config.providers).reduce((s, p) => s + p.models.length, 0);
    } else {
      JSON.parse(content);
    }
  }

  const warnings = [
    '导入数据包前会自动将当前数据目录备份到 backups/ 目录。',
    '配置数据包不含 API Key 或私密请求头；匹配 UUID 的本机已有密钥会被保留，新设备需重新录入 API Key。',
  ];
  if (bundle.files['custom_models.json']) {
    warnings.push('数据包内包含已脱敏的旧版 custom_models.json（其中的密钥已清除）。');
  }

  return {
    bundle,
    preview: {
      sourcePath: resolved,
      exportedAt: bundle.exportedAt || '未知时间',
      addonVersion: bundle.addonVersion || '未知版本',
      fileNames: fileNames.sort(),
      providerCount,
      modelCount,
      hasIdentities: Boolean(bundle.files['custom_model_identities.json']),
      hasAliases: Boolean(bundle.files['provider_legacy_aliases.json']),
      hasLegacyRedirects: Boolean(bundle.files['native_model_redirects.json']),
      hasRedactedLegacy: Boolean(bundle.files['custom_models.json']),
      warnings,
    },
  };
}

/** Import a previously validated portable data bundle atomically after automatic backup. */
export function importPortableBundle(options: {
  dataDirectory: string;
  sourcePath: string;
}): { backupPath: string | null; restoredFiles: string[] } {
  const dataDir = path.resolve(options.dataDirectory);
  const { bundle } = previewPortableBundle(options.sourcePath);
  fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });

  let backupPath: string | null = null;
  const existing = inspectDataDirectory(dataDir);
  if (
    existing.hasProvidersYaml ||
    existing.hasIdentities ||
    existing.hasLegacyAliases ||
    existing.hasLegacyModels
  ) {
    backupPath = createLocalBackup({
      dataDirectory: dataDir,
      backupDirectory: path.join(dataDir, 'backups', `pre-bundle-import-${timestampSlug()}`),
      includeCredentials: false,
    }).backupDirectory;
  }

  const restoredFiles: string[] = [];
  for (const [name, content] of Object.entries(bundle.files)) {
    const target = path.join(dataDir, name);
    writeFileAtomic(target, content, 0o600);
    restoredFiles.push(name);
  }
  return { backupPath, restoredFiles: restoredFiles.sort() };
}

/**
 * Create a local directory backup of `<dataDirectory>`.
 * By default only copies non-secret config files; when `includeCredentials` is
 * explicitly true, copies encrypted local credential/session files verbatim
 * without ever decrypting them.
 */
export function createLocalBackup(options: {
  dataDirectory: string;
  backupDirectory?: string;
  includeCredentials?: boolean;
}): { backupDirectory: string; copiedFiles: string[]; includesCredentials: boolean } {
  const dataDir = path.resolve(options.dataDirectory);
  if (!fs.existsSync(dataDir)) {
    throw new Error(`数据目录不存在：${dataDir}`);
  }
  const targetDir = path.resolve(
    options.backupDirectory || path.join(dataDir, 'backups', `manual-${timestampSlug()}`),
  );
  fs.mkdirSync(targetDir, { recursive: true, mode: 0o700 });

  const candidates: string[] = [...PORTABLE_CONFIG_FILES];
  if (options.includeCredentials) {
    candidates.push(...LOCAL_SECRET_FILES);
  }

  const copiedFiles: string[] = [];
  for (const name of candidates) {
    const src = path.join(dataDir, name);
    if (!fs.existsSync(src)) continue;
    const stat = fs.lstatSync(src);
    if (stat.isSymbolicLink() || !stat.isFile()) continue;
    fs.copyFileSync(src, path.join(targetDir, name));
    copiedFiles.push(name);
  }

  if (options.includeCredentials) {
    const sessionsSrc = path.join(dataDir, 'session_models');
    if (fs.existsSync(sessionsSrc) && fs.lstatSync(sessionsSrc).isDirectory()) {
      fs.cpSync(sessionsSrc, path.join(targetDir, 'session_models'), {
        recursive: true,
        verbatimSymlinks: true,
      });
      copiedFiles.push('session_models/');
    }
  }

  if (copiedFiles.length === 0) {
    fs.rmSync(targetDir, { recursive: true, force: true });
    throw new Error(`数据目录 ${dataDir} 中未找到可备份的配置文件。`);
  }

  const includesCredentials = Boolean(
    options.includeCredentials &&
      copiedFiles.some((name) =>
        ['provider_credentials.json', '.model-credentials-key', 'custom_models.json'].includes(name),
      ),
  );

  writeFileAtomic(
    path.join(targetDir, 'backup-manifest.json'),
    JSON.stringify(
      {
        schemaVersion: 1,
        createdAt: new Date().toISOString(),
        sourceDirectory: dataDir,
        includesCredentials,
        warning: includesCredentials
          ? 'This backup contains machine-encrypted credential files. Keep private and never share.'
          : 'Non-secret configuration backup only.',
        files: copiedFiles,
      },
      null,
      2,
    ) + '\n',
    0o600,
  );

  return { backupDirectory: targetDir, copiedFiles, includesCredentials };
}

/** Restore a previously created local backup folder back into `<dataDirectory>`. */
export function restoreLocalBackup(options: {
  dataDirectory: string;
  backupDirectory: string;
}): { safetyBackupPath: string | null; restoredFiles: string[] } {
  const dataDir = path.resolve(options.dataDirectory);
  const backupDir = path.resolve(options.backupDirectory);
  if (!fs.existsSync(backupDir) || !fs.lstatSync(backupDir).isDirectory()) {
    throw new Error(`备份目录不存在或无效：${backupDir}`);
  }

  const allowedFiles = new Set<string>([...PORTABLE_CONFIG_FILES, ...LOCAL_SECRET_FILES]);
  const toRestore: string[] = [];
  for (const name of fs.readdirSync(backupDir)) {
    const full = path.join(backupDir, name);
    const stat = fs.lstatSync(full);
    if (stat.isSymbolicLink()) continue;
    if (stat.isFile() && allowedFiles.has(name)) {
      if (name === 'providers.yaml') {
        // Validate YAML before restoring
        parseProviderConfig(fs.readFileSync(full, 'utf8'));
      }
      toRestore.push(name);
    } else if (stat.isDirectory() && name === 'session_models') {
      toRestore.push('session_models');
    }
  }

  if (toRestore.length === 0) {
    throw new Error(`备份目录中未找到可恢复的 Antigravity 配置文件：${backupDir}`);
  }

  fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  let safetyBackupPath: string | null = null;
  const overview = inspectDataDirectory(dataDir);
  if (overview.hasProvidersYaml || overview.hasLegacyModels || overview.hasCredentials) {
    safetyBackupPath = createLocalBackup({
      dataDirectory: dataDir,
      backupDirectory: path.join(dataDir, 'backups', `pre-restore-${timestampSlug()}`),
      includeCredentials: overview.hasCredentials || overview.hasLocalKey,
    }).backupDirectory;
  }

  for (const item of toRestore) {
    const src = path.join(backupDir, item);
    const dst = path.join(dataDir, item);
    if (item === 'session_models') {
      fs.rmSync(dst, { recursive: true, force: true });
      fs.cpSync(src, dst, { recursive: true, verbatimSymlinks: true });
    } else {
      const bytes = fs.readFileSync(src);
      writeFileAtomic(dst, bytes, 0o600);
    }
  }

  return { safetyBackupPath, restoredFiles: toRestore.sort() };
}

export function defaultExportPath(kind: 'yaml' | 'bundle', cwd = process.cwd()): string {
  const slug = timestampSlug();
  return path.join(
    cwd,
    kind === 'yaml'
      ? `antigravity-providers-${slug}.yaml`
      : `antigravity-data-bundle-${slug}.json`,
  );
}
