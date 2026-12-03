import { afterEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { tmpdir } from 'node:os';
import { readNativeModelRedirects, saveNativeModelRedirects, NATIVE_MODEL_REDIRECTS_FILE } from '../nativeModelRedirects';

const directories: string[] = [];
const model = { name: 'models/openai/DeepSeek-V4.1-Flash', enabled: true };
const summary = { name: 'models/openai/summary', enabled: true };
const rule = { sourceModel: 'gemini-3.5-flash-lite', targetModel: model.name, enabled: true };
function fixture() {
  const directory = fs.mkdtempSync(path.join(tmpdir(), 'agy-redirect-store-'));
  directories.push(directory);
  return { directory, file: path.join(directory, NATIVE_MODEL_REDIRECTS_FILE) };
}
afterEach(() => {
  for (const directory of directories.splice(0)) {
    if (path.dirname(directory) !== path.resolve(tmpdir()) || !path.basename(directory).startsWith('agy-redirect-store-')) throw new Error('Unexpected cleanup path');
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

describe('native model redirect configuration', () => {
  it('returns no rules for a missing file without creating defaults', () => {
    const { directory, file } = fixture();
    expect(readNativeModelRedirects(directory)).toEqual({ version: 1, redirects: [] });
    expect(fs.existsSync(file)).toBe(false);
  });
  it('persists exact rules, strips one source prefix and omits caller secrets', () => {
    const { directory, file } = fixture();
    saveNativeModelRedirects(directory, { version: 1, apiKey: 'must-not-save', redirects: [{
      ...rule, sourceModel: ' models/gemini-3.5-flash-lite ', secret: 'must-not-save',
    }] }, [model]);
    expect(readNativeModelRedirects(directory)).toEqual({ version: 1, redirects: [rule] });
    expect(fs.readFileSync(file, 'utf8')).not.toContain('must-not-save');
    expect(fs.readdirSync(directory)).toEqual([NATIVE_MODEL_REDIRECTS_FILE]);
  });
  it('changes the target to summary and persists additions, disabling and removal', () => {
    const { directory } = fixture();
    saveNativeModelRedirects(directory, { version: 1, redirects: [rule] }, [model]);
    const changed = { ...rule, targetModel: summary.name };
    const extra = { sourceModel: 'gemini-4-hydrogen-high', targetModel: model.name, enabled: false };
    saveNativeModelRedirects(directory, { version: 1, redirects: [changed, extra] }, [model, summary]);
    expect(readNativeModelRedirects(directory).redirects).toEqual([changed, extra]);
    saveNativeModelRedirects(directory, { version: 1, redirects: [] }, []);
    expect(readNativeModelRedirects(directory).redirects).toEqual([]);
  });
  it.each(['missing', 'disabled'])('rejects an enabled rule with a %s target without replacing saved data', (state) => {
    const { directory, file } = fixture();
    saveNativeModelRedirects(directory, { version: 1, redirects: [rule] }, [model]);
    const before = fs.readFileSync(file, 'utf8');
    expect(() => saveNativeModelRedirects(directory, { version: 1, redirects: [rule] },
      state === 'missing' ? [] : [{ ...model, enabled: false }])).toThrow(/missing or disabled/);
    expect(fs.readFileSync(file, 'utf8')).toBe(before);
    // Reads retain the target reference so a deleted model cannot silently restore Google forwarding.
    expect(readNativeModelRedirects(directory).redirects[0]).toEqual(rule);
  });
  it('allows disabling a rule whose target no longer exists', () => {
    const { directory } = fixture();
    saveNativeModelRedirects(directory, { version: 1, redirects: [{ ...rule, enabled: false }] }, []);
    expect(readNativeModelRedirects(directory).redirects[0].enabled).toBe(false);
  });
  it.each(['', 'gemini-*', 'gemini flash', 'gemini?alt=sse', 'gemini#x', 'gemini\nflash', 'models/models/flash'])('rejects invalid source %j', (sourceModel) => {
    expect(() => saveNativeModelRedirects(fixture().directory, { version: 1, redirects: [{ ...rule, sourceModel }] }, [model])).toThrow(/exact model ID/);
  });
  it('rejects duplicate source IDs after normalization', () => {
    expect(() => saveNativeModelRedirects(fixture().directory, { version: 1, redirects: [rule, { ...rule, sourceModel: `models/${rule.sourceModel}` }] }, [model])).toThrow(/Duplicate/);
  });
  it.each([null, [], {}, { version: 2, redirects: [] }, { version: 1, redirects: [{ ...rule, enabled: 'yes' }] },
    { version: 1, redirects: [{ ...rule, targetModel: '' }] }, { version: 1, redirects: Array(101).fill(rule) }])('rejects malformed configuration %j', (config) => {
    expect(() => saveNativeModelRedirects(fixture().directory, config, [model])).toThrow();
  });
  it.each(['{broken', '{"version":2,"redirects":[]}', 'x'.repeat(256 * 1024 + 1)])('does not replace unreadable or invalid files with empty rules (%#)', (text) => {
    const { directory, file } = fixture();
    fs.writeFileSync(file, text);
    expect(() => readNativeModelRedirects(directory)).toThrow();
    expect(fs.readFileSync(file, 'utf8')).toBe(text);
  });
});
