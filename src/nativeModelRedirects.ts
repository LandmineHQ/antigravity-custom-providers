/** Exact generation-only redirects; credentials remain in the saved model store. */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { writeJsonAtomic } from './modelStore';

export interface NativeModelRedirect {
  sourceModel: string;
  targetModel: string;
  enabled: boolean;
}
export interface NativeModelRedirectConfig {
  version: 1;
  redirects: NativeModelRedirect[];
}
export const NATIVE_MODEL_REDIRECTS_FILE = 'native_model_redirects.json';

function normalizeConfig(payload: unknown): NativeModelRedirectConfig {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new Error('Redirect configuration must be an object.');
  const config = payload as Record<string, unknown>;
  if (config.version !== 1 || !Array.isArray(config.redirects)) throw new Error('Redirect configuration requires version 1 and a redirects array.');
  if (config.redirects.length > 100) throw new Error('At most 100 native model redirects are allowed.');
  const sources = new Set<string>();
  const redirects = config.redirects.map((value, index): NativeModelRedirect => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`Redirect ${index + 1} must be an object.`);
    const rule = value as Record<string, unknown>;
    if (typeof rule.sourceModel !== 'string') throw new Error(`Redirect ${index + 1} requires a source model ID.`);
    const sourceModel = rule.sourceModel.trim().replace(/^models\//, '');
    if (!/^[A-Za-z0-9][A-Za-z0-9._/-]{0,254}$/.test(sourceModel) || sourceModel.startsWith('models/')) {
      throw new Error(`Redirect ${index + 1} needs an exact model ID without wildcards, query strings or spaces.`);
    }
    if (sources.has(sourceModel)) throw new Error(`Duplicate source model ID: ${sourceModel}`);
    sources.add(sourceModel);
    if (typeof rule.targetModel !== 'string' || !rule.targetModel.startsWith('models/') ||
        rule.targetModel.length > 512 || rule.targetModel.trim() !== rule.targetModel || /[\u0000-\u001f\u007f]/.test(rule.targetModel) || rule.targetModel === 'models/') {
      throw new Error(`Redirect ${index + 1} requires an exact saved target model name.`);
    }
    if (typeof rule.enabled !== 'boolean') throw new Error(`Redirect ${index + 1} requires an enabled flag.`);
    // Keep only public routing fields, even if an IPC caller adds other properties.
    return { sourceModel, targetModel: rule.targetModel, enabled: rule.enabled };
  });
  return { version: 1, redirects };
}

export function readNativeModelRedirects(directory: string): NativeModelRedirectConfig {
  let text: string;
  try {
    text = fs.readFileSync(path.join(directory, NATIVE_MODEL_REDIRECTS_FILE), 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { version: 1, redirects: [] };
    throw new Error('Native model redirect configuration cannot be read.');
  }
  if (Buffer.byteLength(text, 'utf8') > 256 * 1024) throw new Error('Native model redirect configuration is too large.');
  let payload: unknown;
  try { payload = JSON.parse(text); }
  catch { throw new Error('Native model redirect configuration contains invalid JSON.'); }
  return normalizeConfig(payload);
}

export function saveNativeModelRedirects(
  directory: string,
  payload: unknown,
  models: { name: string; enabled?: boolean }[],
): NativeModelRedirectConfig {
  const config = normalizeConfig(payload);
  for (const rule of config.redirects) {
    if (rule.enabled && !models.some((model) => model.name === rule.targetModel && model.enabled !== false)) {
      throw new Error(`Target model ${rule.targetModel} is missing or disabled. Choose an enabled saved model or disable the rule.`);
    }
  }
  writeJsonAtomic(path.join(directory, NATIVE_MODEL_REDIRECTS_FILE), config);
  return config;
}
