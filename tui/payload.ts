import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { gunzipSync, gzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import {
  planRuntimeDependencies,
  REQUIRED_BUILD_FILES,
} from '../scripts/deploy.mjs';
import type {
  EmbeddedPayloadArchive,
  EmbeddedPayloadContents,
  MaterializedPayload,
} from './types';

let registeredArchive: EmbeddedPayloadArchive | null = null;

function sha256(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex');
}

function assertSafeRelativePosixPath(relPath: string): void {
  const normalized = relPath.replaceAll('\\', '/');
  if (
    !normalized ||
    normalized.startsWith('/') ||
    normalized.includes('\0') ||
    normalized.split('/').some((part) => !part || part === '.' || part === '..')
  ) {
    throw new Error(`PAYLOAD_INVALID: Unsafe embedded file path: ${relPath}`);
  }
}

export function registerEmbeddedPayload(archive: EmbeddedPayloadArchive): void {
  registeredArchive = archive;
}

export function hasEmbeddedPayload(): boolean {
  return registeredArchive !== null;
}

export function getEmbeddedPayloadMeta(): {
  embedded: boolean;
  addonVersion: string;
  builtAt?: string;
  fileCount?: number;
  digest?: string;
} {
  if (registeredArchive) {
    return {
      embedded: true,
      addonVersion: registeredArchive.addonVersion,
      builtAt: registeredArchive.builtAt,
      fileCount: registeredArchive.fileCount,
      digest: registeredArchive.digest,
    };
  }
  return {
    embedded: false,
    addonVersion: readWorkspaceVersion(),
  };
}

export function isCompiledBinary(): boolean {
  if (registeredArchive) return true;
  return /\$bunfs|[\\/]~BUN[\\/]/i.test(import.meta.url);
}

function workspaceRoot(): string {
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
}

function readWorkspaceVersion(): string {
  try {
    const pkgPath = path.join(workspaceRoot(), 'package.json');
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as { version?: string };
    return pkg.version || '2.0.1';
  } catch {
    return '2.0.1';
  }
}

/**
 * Build a verified gzip-compressed archive of `dist/` (REQUIRED_BUILD_FILES)
 * and the pinned `yaml` CommonJS runtime closure.
 */
export function createEmbeddedPayloadArchive(options: {
  distDir: string;
  yamlRoot?: string;
  addonVersion: string;
}): EmbeddedPayloadArchive {
  const distDir = path.resolve(options.distDir);
  const distEntries: Record<string, string> = {};
  const yamlEntries: Record<string, string> = {};
  const hashes: Record<string, string> = {};

  for (const rel of REQUIRED_BUILD_FILES) {
    assertSafeRelativePosixPath(rel);
    const fullPath = path.join(distDir, rel);
    if (!fs.existsSync(fullPath)) {
      throw new Error(`BUILD_MISSING: Missing compiled file ${fullPath}. Run npm run build first.`);
    }
    const stat = fs.lstatSync(fullPath);
    if (stat.isSymbolicLink() || !stat.isFile() || stat.size === 0) {
      throw new Error(`UNSAFE_BUILD: Invalid compiled file ${fullPath}.`);
    }
    const bytes = fs.readFileSync(fullPath);
    distEntries[rel] = bytes.toString('base64');
    hashes[`dist/${rel}`] = sha256(bytes);
  }

  const runtimeDeps: Map<string, Buffer> = planRuntimeDependencies(options.yamlRoot);
  const yamlPrefix = 'dist/modelPatch/node_modules/yaml/';
  for (const [destPath, bytes] of runtimeDeps.entries()) {
    if (!destPath.startsWith(yamlPrefix)) {
      throw new Error(`PAYLOAD_INVALID: Unexpected runtime dependency destination: ${destPath}`);
    }
    const rel = destPath.slice(yamlPrefix.length);
    assertSafeRelativePosixPath(rel);
    yamlEntries[rel] = bytes.toString('base64');
    hashes[`yaml/${rel}`] = sha256(bytes);
  }

  const contents: EmbeddedPayloadContents = {
    dist: distEntries,
    yaml: yamlEntries,
    sha256: hashes,
  };
  const jsonBytes = Buffer.from(JSON.stringify(contents), 'utf8');
  const compressed = gzipSync(jsonBytes, { level: 9 });
  return {
    schemaVersion: 1,
    addonVersion: options.addonVersion,
    builtAt: new Date().toISOString(),
    digest: sha256(jsonBytes),
    fileCount: Object.keys(hashes).length,
    gzipBase64: compressed.toString('base64'),
  };
}

/** Decode and verify every file hash in an embedded payload archive. */
export function verifyEmbeddedPayloadArchive(
  archive: EmbeddedPayloadArchive,
): { dist: Map<string, Buffer>; yaml: Map<string, Buffer> } {
  if (!archive || archive.schemaVersion !== 1 || typeof archive.gzipBase64 !== 'string') {
    throw new Error('PAYLOAD_INVALID: Embedded payload metadata is invalid.');
  }
  const jsonBytes = gunzipSync(Buffer.from(archive.gzipBase64, 'base64'));
  if (sha256(jsonBytes) !== archive.digest) {
    throw new Error('PAYLOAD_INVALID: Embedded payload digest mismatch.');
  }
  const contents = JSON.parse(jsonBytes.toString('utf8')) as EmbeddedPayloadContents;
  const distMap = new Map<string, Buffer>();
  const yamlMap = new Map<string, Buffer>();

  for (const rel of REQUIRED_BUILD_FILES) {
    const encoded = contents.dist?.[rel];
    if (typeof encoded !== 'string') {
      throw new Error(`PAYLOAD_INVALID: Missing embedded build file: ${rel}`);
    }
    const bytes = Buffer.from(encoded, 'base64');
    if (sha256(bytes) !== contents.sha256?.[`dist/${rel}`]) {
      throw new Error(`PAYLOAD_INVALID: SHA-256 verification failed for dist/${rel}`);
    }
    distMap.set(rel, bytes);
  }

  for (const [rel, encoded] of Object.entries(contents.yaml || {})) {
    assertSafeRelativePosixPath(rel);
    const bytes = Buffer.from(encoded, 'base64');
    if (sha256(bytes) !== contents.sha256?.[`yaml/${rel}`]) {
      throw new Error(`PAYLOAD_INVALID: SHA-256 verification failed for yaml/${rel}`);
    }
    yamlMap.set(rel, bytes);
  }

  if (!yamlMap.has('package.json') || !yamlMap.has('dist/index.js') || !yamlMap.has('LICENSE')) {
    throw new Error('PAYLOAD_INVALID: Embedded YAML runtime is incomplete.');
  }

  return { dist: distMap, yaml: yamlMap };
}

function createPrivateTempRoot(prefix: string): string {
  const candidates = [
    os.tmpdir(),
    process.cwd(),
    path.dirname(process.execPath),
  ];
  let lastError: unknown;
  for (const base of candidates) {
    try {
      return fs.mkdtempSync(path.join(base, prefix));
    } catch (error) {
      const code = (error as NodeJS.ErrnoException)?.code;
      lastError = error;
      if (code === 'EPERM' || code === 'EACCES' || code === 'EROFS') continue;
      throw error;
    }
  }
  throw lastError;
}

/**
 * Provide verified `dist` and `yamlRoot` directories to deployment operations.
 * In compiled binaries, extracts the embedded payload to a private temporary
 * directory and deletes it automatically on completion.
 */
export async function withMaterializedPayload<T>(
  operation: (payload: MaterializedPayload) => Promise<T> | T,
  overrides?: { archive?: EmbeddedPayloadArchive; distDir?: string; yamlRoot?: string },
): Promise<T> {
  const archive = overrides?.archive ?? registeredArchive;
  if (archive) {
    const { dist, yaml } = verifyEmbeddedPayloadArchive(archive);
    const root = createPrivateTempRoot('.antigravity-payload-');
    try {
      const distDir = path.join(root, 'dist');
      const yamlRoot = path.join(root, 'yaml');
      fs.mkdirSync(distDir, { recursive: true, mode: 0o700 });
      fs.mkdirSync(yamlRoot, { recursive: true, mode: 0o700 });

      for (const [rel, bytes] of dist.entries()) {
        const target = path.join(distDir, rel);
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, bytes);
      }
      for (const [rel, bytes] of yaml.entries()) {
        const target = path.join(yamlRoot, rel);
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, bytes);
      }

      return await operation({
        dist: distDir,
        yamlRoot,
        version: archive.addonVersion,
        source: 'embedded',
        fileCount: dist.size + yaml.size,
      });
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  }

  const root = workspaceRoot();
  const distDir = path.resolve(overrides?.distDir || path.join(root, 'dist'));
  let yamlRoot = overrides?.yamlRoot ? path.resolve(overrides.yamlRoot) : '';
  if (!yamlRoot) {
    const req = createRequire(import.meta.url);
    yamlRoot = fs.realpathSync(path.dirname(req.resolve('yaml/package.json')));
  }
  const deps = planRuntimeDependencies(yamlRoot);
  return await operation({
    dist: distDir,
    yamlRoot,
    version: readWorkspaceVersion(),
    source: 'workspace',
    fileCount: REQUIRED_BUILD_FILES.length + deps.size,
  });
}
