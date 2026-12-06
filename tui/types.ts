export type PlatformKind = 'win32' | 'darwin' | 'linux';

export interface EmbeddedPayloadArchive {
  schemaVersion: 1;
  addonVersion: string;
  builtAt: string;
  digest: string;
  fileCount: number;
  gzipBase64: string;
}

export interface EmbeddedPayloadContents {
  dist: Record<string, string>;
  yaml: Record<string, string>;
  sha256: Record<string, string>;
}

export interface MaterializedPayload {
  dist: string;
  yamlRoot: string;
  version: string;
  source: 'embedded' | 'workspace';
  fileCount: number;
}

export type InstallationKind = 'standalone' | 'macos-clone' | 'ide' | 'invalid';

export type PatchState =
  | 'unpatched'
  | 'patched'
  | 'updated-upstream'
  | 'modified-unknown'
  | 'clone-ready';

export type BinaryMode = 'fixed' | 'dynamic' | 'unknown' | 'n/a';

export interface DetectedInstallation {
  inputPath: string;
  resourcesPath: string | null;
  rootPath: string;
  kind: InstallationKind;
  version: string | null;
  patchState: PatchState | null;
  binaryMode: BinaryMode;
  backupPath: string | null;
  bundleId?: string;
  source: 'auto' | 'manual';
  error?: string;
  hint?: string;
}

export interface DirectoryGuideSection {
  title: string;
  defaultPaths: string[];
  expectedFiles: string[];
  notes: string[];
}

export interface RunningProcessInfo {
  pid: number;
  name: string;
  executable?: string | null;
}

export interface ProcessCheckResult {
  supported: boolean;
  running: RunningProcessInfo[];
  otherInstallations: RunningProcessInfo[];
  unverifiable: RunningProcessInfo[];
  warning?: string;
  error?: string;
}

export interface PreflightSummary {
  resources: string;
  version: string;
  binaryMode: BinaryMode;
  willPatchBinary: boolean;
  isReapply: boolean;
  payloadSource: 'embedded' | 'workspace';
  payloadFileCount: number;
  hooksVerified: string[];
}

export interface InstallProgressEvent {
  step: number;
  total: number;
  message: string;
}

export interface InstallResult {
  mode: 'in-place' | 'macos-clone';
  resources: string;
  targetApp?: string;
  sourceApp?: string;
  bundleId?: string;
  version: string;
  binaryMode: BinaryMode;
  backup?: string | null;
}

export interface UninstallResult {
  mode: 'restore' | 'macos-clone-remove' | 'cleanup-obsolete';
  target: string;
  version?: string | null;
}

export interface DiagnosticCheck {
  name: string;
  status: 'ok' | 'warning' | 'error' | 'info';
  message: string;
}

export interface DiagnosticReport {
  generatedAt: string;
  platform: string;
  arch: string;
  addonVersion: string;
  dataDirectory: string;
  resourcesPath: string | null;
  healthy: boolean;
  checks: DiagnosticCheck[];
}

export interface ProviderSummaryItem {
  providerId: string;
  recordId: string;
  displayName: string;
  api: string;
  baseURL: string;
  enabled: boolean;
  modelCount: number;
  hasSavedCredentialRecord: boolean;
}

export interface DataDirectoryOverview {
  directory: string;
  exists: boolean;
  mode: 'providers' | 'legacy' | 'empty';
  hasProvidersYaml: boolean;
  hasLegacyModels: boolean;
  hasCredentials: boolean;
  credentialRecordCount: number;
  hasIdentities: boolean;
  hasLegacyAliases: boolean;
  hasLegacyRedirects: boolean;
  hasSessionModels: boolean;
  hasLocalKey: boolean;
  providerCount: number;
  modelCount: number;
  routingRuleCount: number;
  legacyModelCount: number;
  providers: ProviderSummaryItem[];
  diagnostics: { code: string; path: string; message: string }[];
  backups: LocalBackupInfo[];
  error?: string;
}

export interface YamlImportPreview {
  mode: 'merge' | 'replace' | 'initialize';
  sourcePath: string;
  willInitializeFromEmpty: boolean;
  hasLegacyConflict: boolean;
  providerCount: number;
  modelCount: number;
  routingRuleCount: number;
  addedProviders: string[];
  updatedProviders: string[];
  deletedItems: { recordId: string; name: string }[];
  diagnostics: { code: string; path: string; message: string }[];
  warnings: string[];
  normalizedYaml: string;
}

export interface PortableBundle {
  schemaVersion: 1;
  kind: 'antigravity-data-bundle';
  exportedAt: string;
  addonVersion: string;
  includesRedactedLegacy: boolean;
  files: Record<string, string>;
  sha256: Record<string, string>;
}

export interface PortableBundlePreview {
  sourcePath: string;
  exportedAt: string;
  addonVersion: string;
  fileNames: string[];
  providerCount: number;
  modelCount: number;
  hasIdentities: boolean;
  hasAliases: boolean;
  hasLegacyRedirects: boolean;
  hasRedactedLegacy: boolean;
  warnings: string[];
}

export interface LocalBackupInfo {
  name: string;
  path: string;
  createdAt: string;
  fileNames: string[];
  includesCredentials: boolean;
}
