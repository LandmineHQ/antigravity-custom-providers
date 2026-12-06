import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  confirmYamlImport,
  createLocalBackup,
  exportPortableBundle,
  exportProvidersYaml,
  importPortableBundle,
  inspectDataDirectory,
  previewPortableBundle,
  previewYamlImport,
  restoreLocalBackup,
} from '../../tui/dataExchange';

const roots: string[] = [];

function makeTempDir(prefix = 'antigravity-tui-data-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  roots.push(dir);
  return dir;
}

const PROVIDER_A_UUID = '11111111-1111-4111-8111-111111111111';
const MODEL_A_UUID = '22222222-2222-4222-8222-222222222222';
const PROVIDER_B_UUID = '33333333-3333-4333-8333-333333333333';
const MODEL_B_UUID = '44444444-4444-4444-8444-444444444444';

const SAMPLE_YAML_A = `schemaVersion: 1
providers:
  openrouter:
    recordId: ${PROVIDER_A_UUID}
    displayName: OpenRouter
    baseURL: https://openrouter.ai/api/v1
    api: openai-completions
    apiKeyEnv: OPENROUTER_API_KEY
    models:
      - recordId: ${MODEL_A_UUID}
        id: openai/gpt-4o-mini
        name: GPT-4o Mini
        contextWindow: 128000
        maxTokens: 16384
routing:
  defaultTarget: origin
  rules: []
`;

const SAMPLE_YAML_B = `schemaVersion: 1
providers:
  anthropic:
    recordId: ${PROVIDER_B_UUID}
    displayName: Anthropic Direct
    baseURL: https://api.anthropic.com/v1
    api: anthropic-messages
    models:
      - recordId: ${MODEL_B_UUID}
        id: claude-sonnet-4-5
        name: Claude Sonnet 4.5
routing:
  defaultTarget: origin
  rules: []
`;

afterEach(() => {
  for (const dir of roots.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('tui/dataExchange', () => {
  it('exports providers.yaml (full and single provider) without any secrets', () => {
    const root = makeTempDir();
    const dataDir = path.join(root, 'data');
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(path.join(dataDir, 'providers.yaml'), SAMPLE_YAML_A, 'utf8');
    // Seed an encrypted credential envelope to verify it is counted as metadata and never exported
    fs.writeFileSync(
      path.join(dataDir, 'provider_credentials.json'),
      JSON.stringify({ version: 1, providers: { [PROVIDER_A_UUID]: 'enc:SUPER_SECRET_CIPHERTEXT' } }),
      'utf8',
    );

    const overview = inspectDataDirectory(dataDir);
    expect(overview.mode).toBe('providers');
    expect(overview.providerCount).toBe(1);
    expect(overview.modelCount).toBe(1);
    expect(overview.credentialRecordCount).toBe(1);
    expect(overview.providers[0].hasSavedCredentialRecord).toBe(true);

    const outAll = path.join(root, 'export-all.yaml');
    const resAll = exportProvidersYaml({ dataDirectory: dataDir, outputPath: outAll });
    expect(resAll.providerCount).toBe(1);
    expect(resAll.modelCount).toBe(1);
    const exportedText = fs.readFileSync(outAll, 'utf8');
    expect(exportedText).toContain('OpenRouter');
    expect(exportedText).not.toContain('SUPER_SECRET_CIPHERTEXT');
    expect(exportedText).not.toContain('apiKey:');

    const outSingle = path.join(root, 'export-one.yaml');
    const resSingle = exportProvidersYaml({
      dataDirectory: dataDir,
      outputPath: outSingle,
      providerRecordId: PROVIDER_A_UUID,
    });
    expect(resSingle.providerCount).toBe(1);
  });

  it('previews and commits YAML imports across initialize, merge, and replace modes', () => {
    const root = makeTempDir();
    const dataDir = path.join(root, 'data');
    const fileA = path.join(root, 'a.yaml');
    const fileB = path.join(root, 'b.yaml');
    fs.writeFileSync(fileA, SAMPLE_YAML_A, 'utf8');
    fs.writeFileSync(fileB, SAMPLE_YAML_B, 'utf8');

    // 1. Initialize empty directory
    const initHandle = previewYamlImport({ dataDirectory: dataDir, sourcePath: fileA, mode: 'merge' });
    expect(initHandle.preview.willInitializeFromEmpty).toBe(true);
    expect(initHandle.preview.providerCount).toBe(1);
    confirmYamlImport({ dataDirectory: dataDir, previewHandle: initHandle });
    expect(inspectDataDirectory(dataDir).providerCount).toBe(1);

    // Seed credential for Provider A
    fs.writeFileSync(
      path.join(dataDir, 'provider_credentials.json'),
      JSON.stringify({ version: 1, providers: { [PROVIDER_A_UUID]: 'enc:KEEP_OR_DELETE' } }),
      'utf8',
    );

    // 2. Merge Provider B -> both A and B present, A's credential retained
    const mergeHandle = previewYamlImport({ dataDirectory: dataDir, sourcePath: fileB, mode: 'merge' });
    expect(mergeHandle.preview.mode).toBe('merge');
    expect(mergeHandle.preview.providerCount).toBe(2);
    expect(mergeHandle.preview.deletedItems).toHaveLength(0);
    const mergeResult = confirmYamlImport({ dataDirectory: dataDir, previewHandle: mergeHandle });
    expect(mergeResult.backupPath).toBeTruthy();
    expect(inspectDataDirectory(dataDir).providerCount).toBe(2);
    expect(inspectDataDirectory(dataDir).credentialRecordCount).toBe(1);

    // 3. Replace with B only -> A is deleted AND A's credential record is deleted without decrypting
    const replaceHandle = previewYamlImport({ dataDirectory: dataDir, sourcePath: fileB, mode: 'replace' });
    expect(replaceHandle.preview.providerCount).toBe(1);
    expect(replaceHandle.preview.deletedItems.some((d) => d.recordId === PROVIDER_A_UUID)).toBe(true);
    confirmYamlImport({ dataDirectory: dataDir, previewHandle: replaceHandle });
    const afterReplace = inspectDataDirectory(dataDir);
    expect(afterReplace.providerCount).toBe(1);
    expect(afterReplace.credentialRecordCount).toBe(0);
  });

  it('exports, validates, and restores portable zero-secret data bundles with SHA-256 verification', () => {
    const root = makeTempDir();
    const srcDir = path.join(root, 'src-data');
    const dstDir = path.join(root, 'dst-data');
    fs.mkdirSync(srcDir, { recursive: true });
    fs.writeFileSync(path.join(srcDir, 'providers.yaml'), SAMPLE_YAML_A, 'utf8');
    fs.writeFileSync(
      path.join(srcDir, 'custom_model_identities.json'),
      JSON.stringify({ version: 1, assignments: { 'models/test': 3 }, reserved: [0] }),
      'utf8',
    );
    fs.writeFileSync(
      path.join(srcDir, 'provider_credentials.json'),
      JSON.stringify({ version: 1, providers: { [PROVIDER_A_UUID]: 'enc:TOP_SECRET' } }),
      'utf8',
    );
    fs.writeFileSync(
      path.join(srcDir, 'custom_models.json'),
      JSON.stringify({
        models: [
          {
            name: 'models/legacy-1',
            provider: 'openai',
            apiUrl: 'https://api.openai.com/v1',
            apiKey: 'sk-plain-secret-must-not-leak',
            externalModelName: 'gpt-4o',
            customHeaders: { Authorization: 'Bearer secret-header' },
          },
        ],
      }),
      'utf8',
    );

    const bundleFile = path.join(root, 'bundle.json');
    const exported = exportPortableBundle({
      dataDirectory: srcDir,
      outputPath: bundleFile,
      includeRedactedLegacy: true,
    });
    expect(exported.fileNames).toContain('providers.yaml');
    expect(exported.fileNames).toContain('custom_model_identities.json');
    expect(exported.fileNames).toContain('custom_models.json');
    expect(exported.fileNames).not.toContain('provider_credentials.json');

    const rawBundle = fs.readFileSync(bundleFile, 'utf8');
    expect(rawBundle).not.toContain('TOP_SECRET');
    expect(rawBundle).not.toContain('sk-plain-secret-must-not-leak');
    expect(rawBundle).not.toContain('secret-header');

    const preview = previewPortableBundle(bundleFile);
    expect(preview.preview.providerCount).toBe(1);
    expect(preview.preview.hasIdentities).toBe(true);
    expect(preview.preview.hasRedactedLegacy).toBe(true);

    const imported = importPortableBundle({ dataDirectory: dstDir, sourcePath: bundleFile });
    expect(imported.restoredFiles).toContain('providers.yaml');
    expect(imported.restoredFiles).toContain('custom_model_identities.json');
    expect(inspectDataDirectory(dstDir).providerCount).toBe(1);

    // Tampered hash must be rejected
    const tampered = JSON.parse(rawBundle);
    tampered.files['providers.yaml'] += '\n# tampered\n';
    const tamperedFile = path.join(root, 'tampered.json');
    fs.writeFileSync(tamperedFile, JSON.stringify(tampered), 'utf8');
    expect(() => previewPortableBundle(tamperedFile)).toThrow(/SHA-256/);
  });

  it('creates and restores local directory backups with opt-in encrypted credential preservation', () => {
    const root = makeTempDir();
    const dataDir = path.join(root, 'data');
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(path.join(dataDir, 'providers.yaml'), SAMPLE_YAML_A, 'utf8');
    fs.writeFileSync(
      path.join(dataDir, 'provider_credentials.json'),
      JSON.stringify({ version: 1, providers: { [PROVIDER_A_UUID]: 'local-gcm:CIPHER' } }),
      'utf8',
    );

    // Default backup excludes credentials
    const nonSecretBackup = createLocalBackup({ dataDirectory: dataDir, includeCredentials: false });
    expect(nonSecretBackup.includesCredentials).toBe(false);
    expect(fs.existsSync(path.join(nonSecretBackup.backupDirectory, 'provider_credentials.json'))).toBe(false);

    // Opt-in backup preserves encrypted file verbatim
    const fullBackup = createLocalBackup({ dataDirectory: dataDir, includeCredentials: true });
    expect(fullBackup.includesCredentials).toBe(true);
    expect(fs.existsSync(path.join(fullBackup.backupDirectory, 'provider_credentials.json'))).toBe(true);

    // Overwrite dataDir with B, then restore from fullBackup
    fs.writeFileSync(path.join(dataDir, 'providers.yaml'), SAMPLE_YAML_B, 'utf8');
    fs.unlinkSync(path.join(dataDir, 'provider_credentials.json'));
    expect(inspectDataDirectory(dataDir).providers[0].providerId).toBe('anthropic');

    const restored = restoreLocalBackup({
      dataDirectory: dataDir,
      backupDirectory: fullBackup.backupDirectory,
    });
    expect(restored.safetyBackupPath).toBeTruthy();
    expect(restored.restoredFiles).toContain('providers.yaml');
    expect(restored.restoredFiles).toContain('provider_credentials.json');
    expect(inspectDataDirectory(dataDir).providers[0].providerId).toBe('openrouter');
    expect(inspectDataDirectory(dataDir).credentialRecordCount).toBe(1);
  });
});
