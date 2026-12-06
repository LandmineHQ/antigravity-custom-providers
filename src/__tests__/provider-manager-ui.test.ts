// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  mountProviderManager, type ProviderManagerController, type ProviderManagerState,
} from '../providerManagerUi';
import { validateProviderConfig, type ProviderConfig, type ProviderRecord } from '../providerConfig';
import { mergeProviderEdit, type ProviderEdit } from '../providerConfigMerge';

const PROVIDER = '10000000-0000-4000-8000-000000000001';
const SECOND_PROVIDER = '10000000-0000-4000-8000-000000000002';
const MODEL = '20000000-0000-4000-8000-000000000001';
const MANUAL = '20000000-0000-4000-8000-000000000002';
const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value));
function fixture(): ProviderConfig {
  return { schemaVersion: 1, providers: { daily: {
    recordId: PROVIDER, displayName: 'Daily API', baseURL: 'https://example.test/v1', api: 'openai-completions',
    apiKeyEnv: 'DAILY_KEY', extension: { preserved: true }, models: [
      { recordId: MODEL, id: 'daily-model', name: 'Daily model', reasoningEfforts: { high: 'high', max: 'maximum' }, defaultReasoningEffort: 'high' },
      { recordId: MANUAL, id: 'manual-only', name: 'Manual model' },
    ],
  }, secondary: { recordId: SECOND_PROVIDER, displayName: 'Secondary API', baseURL: 'https://second.test/v1', api: 'anthropic-messages', models: [] } },
  routing: { defaultTarget: 'origin', rules: [{ sourceModel: 'internal-task', target: 'default' }] } };
}
let root: HTMLElement, controller: ProviderManagerController | undefined, state: ProviderManagerState;
let invoke: ReturnType<typeof vi.fn<(action: string, payload?: any) => Promise<any>>>, overrides: Record<string, (payload: any) => any>, counter: number;
function calls(action: string): any[] {
  return invoke.mock.calls.filter(([name]) => name === `storage:providers-${action}`).map(([, payload]) => payload);
}
async function mounted(options?: Parameters<typeof mountProviderManager>[2], expandFirst = true): Promise<void> {
  controller = mountProviderManager(root, invoke, options); await controller.reload();
  // Saved providers start collapsed; cases that need the form request it explicitly.
  if (expandFirst) root.querySelector<HTMLButtonElement>('[data-action^="edit-provider-"]')?.click();
}
function field<T extends HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement = HTMLInputElement>(name: string): T {
  const result = root.querySelector(`[data-field="${name}"]`); expect(result, `field ${name}`).not.toBeNull(); return result as T;
}
function set(name: string, value: string): void {
  const control = field(name); control.value = value;
  control.dispatchEvent(new Event(control.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
}
function toggle(name: string, value: boolean): void {
  const control = field(name); control.checked = value; control.dispatchEvent(new Event('change', { bubbles: true }));
}
function click(action: string): void {
  const control = root.querySelector<HTMLButtonElement>(`[data-action="${action}"]`);
  expect(control, `button ${action}`).not.toBeNull(); control!.click();
}
async function saved(action: string, count = 1): Promise<void> {
  await vi.waitFor(() => expect(calls(action)).toHaveLength(count));
  await vi.waitFor(() => expect(root.querySelector<HTMLButtonElement>('[data-action="reload"]')?.disabled).toBe(false));
}
/** Exercise the actual service merge contract instead of replacing whole cards in conflict tests. */
function concurrentWrite(payload: any, incoming: ProviderEdit | null = payload.draft): any {
  const entries = Object.entries(state.config!.providers);
  const found = entries.find(([, item]) => item.recordId.toLowerCase() === (payload.base?.provider.recordId || incoming?.provider.recordId).toLowerCase());
  const current = found ? { providerId: found[0], provider: copy(found[1]) } : null;
  const result = mergeProviderEdit(payload.base, current, incoming);
  if (result.conflicts.length) return { success: false, error: 'Concurrent provider edit', conflicts: result.conflicts };
  const config = copy(state.config!);
  if (found) delete config.providers[found[0]];
  if (result.value) config.providers[result.value.providerId] = copy(result.value.provider);
  expect(validateProviderConfig(config).valid).toBe(true);
  state.config = config; state.revision = `revision-${++counter}`; return copy(state);
}
function chooseConflict(path: string, choice: 'local' | 'server'): void {
  const row = [...root.querySelectorAll<HTMLElement>('[data-conflict-path]')].find((item) => item.dataset.conflictPath === path);
  expect(row, `conflict ${path}`).toBeDefined();
  const control = row!.querySelector<HTMLButtonElement>(`[data-action^="conflict-${choice}-"]`);
  expect(control).not.toBeNull(); control!.click();
}
beforeEach(() => {
  counter = 0; overrides = {};
  state = { mode: 'providers', revision: 'revision-0', status: 'current', canInitialize: false,
    config: fixture(), diagnostics: [], credentials: { [PROVIDER]: {
      hasSavedApiKey: true, headerNames: ['x-existing-secret', 'x-untouched-secret'], revision: 'secret-revision-1',
    } } };
  root = document.createElement('div'); document.body.append(root);
  invoke = vi.fn(async (action: string, payload?: any) => {
    const name = action.replace('storage:providers-', '');
    if (overrides[name]) return overrides[name](payload);
    if (name === 'get') return copy(state);
    if (name === 'save') {
      const config = copy(state.config!);
      if (payload.base) {
        const old = Object.entries(config.providers).find(([, provider]) => provider.recordId === payload.base.provider.recordId);
        if (old) delete config.providers[old[0]];
      }
      config.providers[payload.draft.providerId] = copy(payload.draft.provider);
      const validation = validateProviderConfig(config);
      if (!validation.valid) return { success: false, error: `invalid draft: ${validation.errors.map((issue) => issue.path).join(',')}` };
      state.config = config;
    } else if (name === 'set-default') state.config!.routing.defaultTarget = copy(payload.target);
    else if (name === 'set-descendant-target') state.config!.routing.descendantNativeTarget = copy(payload.target);
    else if (name === 'set-rule') {
      const rule = state.config!.routing.rules.find((item) => item.sourceModel === payload.sourceModel);
      if (rule) rule.target = copy(payload.target); else state.config!.routing.rules.push(copy(payload));
    } else if (name === 'delete-rule') state.config!.routing.rules = state.config!.routing.rules.filter((item) => item.sourceModel !== payload.sourceModel);
    else if (name === 'delete') {
      for (const [id, provider] of Object.entries(state.config!.providers)) if (provider.recordId === payload.base.provider.recordId) delete state.config!.providers[id];
    } else if (name === 'initialize') { state = { ...state, mode: 'providers', status: 'current', canInitialize: false,
      config: { schemaVersion: 1, providers: {}, routing: { defaultTarget: 'origin', rules: [] } } }; }
    else if (name === 'discover') return { models: [{ id: 'daily-model', name: 'Remote daily' }, { id: 'new-remote', name: 'Remote new' }] };
    else if (name === 'preview-migration') return { token: 'migration-token', preview: { config: fixture(),
      warnings: [{ message: '旧版备用链已不再支持；确认后移除生效字段。', requiresAttention: true }], credentials: [{ providerRecordId: PROVIDER, hasApiKey: true }] } };
    else if (name === 'confirm-migration') { state = { ...state, mode: 'providers', config: copy(payload.config || fixture()) }; }
    else if (name === 'preview-import') return { token: 'import-token', preview: { config: fixture(), warnings: ['替换模式将删除预览列出的旧记录。'], removed: ['old-record'] } };
    else if (name === 'confirm-import') state.config = fixture();
    else if (name === 'export') return { yaml: 'schemaVersion: 1\nproviders: {}\n' };
    else if (name !== 'refresh') throw new Error(`Unexpected action: ${name}`);
    state.revision = `revision-${++counter}`; return copy(state);
  });
});
afterEach(() => { controller?.destroy(); controller = undefined; root.remove(); vi.restoreAllMocks(); });

describe('transport-neutral embedded provider manager', () => {
  it('mounts actual DOM fields and registers a browser mount without Node runtime dependencies', async () => {
    await mounted();
    expect(field('provider-id').value).toBe('daily'); expect(field('provider-base-url').value).toBe('https://example.test/v1');
    expect(root.querySelector('form')).not.toBeNull(); expect(root.querySelectorAll('[data-model-record-id]')).toHaveLength(2);
    expect([...field<HTMLSelectElement>('provider-api').options].map((option) => option.value)).toEqual([
      'openai-completions', 'openai-responses', 'anthropic-messages', 'google-generative-ai',
    ]);
    expect((globalThis as any).__agyProviderManagerMount).toBe(mountProviderManager);
    expect(root.querySelector('style')!.textContent).toContain('Canvas');
    expect(root.querySelector('style')!.textContent).toContain('--vscode-editor-background');
    expect(calls('save')).toHaveLength(0); expect(calls('discover')).toHaveLength(0);
  });

  it('keeps saved providers collapsed until their editor is requested', async () => {
    await mounted(undefined, false);
    expect(root.querySelectorAll('[data-provider-record-id]')).toHaveLength(2);
    expect(root.querySelector('.pm-provider-body')).toBeNull();
    const toggle = () => root.querySelector<HTMLButtonElement>('[data-action^="edit-provider-"]')!;
    expect(toggle().textContent).toBe('编辑');
    toggle().click();
    expect(root.querySelectorAll('.pm-provider-body')).toHaveLength(1);
    expect(toggle().textContent).toBe('收起');
    expect(field('provider-id').value).toBe('daily');
    toggle().click();
    expect(root.querySelector('.pm-provider-body')).toBeNull();
  });

  it('creates a valid provider with duplicate upstream IDs, stable UUIDs, and roles opt-in', async () => {
    await mounted(); click('add-provider');
    set('provider-id', 'new-api'); set('provider-display-name', 'New API'); set('provider-base-url', 'https://new.test/v1');
    set('provider-api', 'openai-responses'); click('add-model'); set('model-0-id', 'same-upstream');
    expect(field('model-0-role-orchestrator').checked).toBe(false); expect(field('model-0-role-executor').checked).toBe(false);
    click('add-model'); set('model-1-id', 'same-upstream'); toggle('model-1-role-executor', true);
    const ids = [...root.querySelectorAll<HTMLElement>('[data-model-record-id]')].map((item) => item.dataset.modelRecordId);
    expect(new Set(ids).size).toBe(2); ids.forEach((id) => expect(id).toMatch(/^[a-f0-9-]{36}$/));
    click('save-provider'); await saved('save');
    const payload = calls('save')[0]; expect(payload.base).toBeNull();
    expect(payload.draft.provider.models.map((model: any) => model.id)).toEqual(['same-upstream', 'same-upstream']);
    expect(payload.draft.provider.models[0].nativeRoles).toEqual([]); expect(payload.draft.provider.models[1].nativeRoles).toEqual(['executor']);
    expect(state.config!.providers['new-api'].models).toHaveLength(2);
    expect(root.textContent).toContain('已保存');
  });

  it('edits known fields without losing unknown options or changing record identities', async () => {
    await mounted(); set('provider-id', 'renamed'); set('model-0-id', 'new-upstream'); set('model-0-maxTokens', '8192');
    toggle('model-0-input-image', true); toggle('model-0-role-orchestrator', true); click('save-provider'); await saved('save');
    const payload = calls('save')[0]; expect(payload.base.providerId).toBe('daily'); expect(payload.draft.provider.recordId).toBe(PROVIDER);
    expect(payload.draft.provider.extension).toEqual({ preserved: true });
    expect(payload.draft.provider.models[0]).toMatchObject({ recordId: MODEL, id: 'new-upstream', maxTokens: 8192, input: ['text', 'image'], nativeRoles: ['orchestrator'] });
    expect(state.config!.providers.daily).toBeUndefined(); expect(state.config!.providers.renamed).toBeTruthy();
  });

  it('blocks invalid drafts locally and preserves invalid advanced text for correction', async () => {
    await mounted(); set('provider-base-url', 'not-a-url'); set('model-0-maxTokens', '-1'); set('provider-extraBody', '{broken');
    click('save-provider');
    expect(calls('save')).toHaveLength(0); expect(root.textContent).toContain('Base URL'); expect(root.textContent).toContain('正整数');
    expect(field('provider-extraBody').value).toBe('{broken');
    set('provider-base-url', 'https://good.test'); set('model-0-maxTokens', '100'); set('provider-extraBody', '{"temperature":0.7}');
    click('save-provider'); await saved('save'); expect(calls('save')[0].draft.provider.extraBody).toEqual({ temperature: 0.7 });
  });

  it('requires a new model upstream ID and refuses secret fields in extraBody', async () => {
    await mounted(); click('add-model'); click('save-provider');
    expect(root.textContent).toContain('上游 Model ID'); expect(calls('save')).toHaveLength(0);
    set('model-2-id', 'manual'); set('provider-extraBody', '{"authorization":"do-not-save"}'); click('save-provider');
    expect(root.textContent).toContain('秘密字段'); expect(calls('save')).toHaveLength(0);
  });

  it('edits effort wire values, off omission, custom keys and new-session defaults', async () => {
    await mounted();
    click('preset-effort-off-0'); expect(field('model-0-effort-wire-2').value).toBe('');
    set('model-0-effort-wire-1', 'vendor-max');
    set('model-0-new-effort-key', 'deep'); set('model-0-new-effort-wire', 'ultra'); click('add-effort-0');
    set('model-0-default-effort', 'off'); click('save-provider'); await saved('save');
    expect(calls('save')[0].draft.provider.models[0]).toMatchObject({ reasoningEfforts: { high: 'high', max: 'vendor-max', off: null, deep: 'ultra' }, defaultReasoningEffort: 'off' });
  });

  it('shows inline save/discard/stay controls before switching a dirty card', async () => {
    await mounted(); set('provider-display-name', 'Unsaved local'); click(`edit-provider-${SECOND_PROVIDER}`);
    expect(root.querySelector('[data-dirty-prompt]')).not.toBeNull(); expect(field('provider-id').value).toBe('daily');
    click('dirty-stay'); expect(root.querySelector('[data-dirty-prompt]')).toBeNull(); expect(field('provider-display-name').value).toBe('Unsaved local');
    click(`edit-provider-${SECOND_PROVIDER}`); click('dirty-discard'); expect(field('provider-id').value).toBe('secondary');
    click(`edit-provider-${PROVIDER}`); expect(field('provider-display-name').value).toBe('Daily API'); expect(calls('save')).toHaveLength(0);
  });

  it('saves the dirty card before switching and independently cancels another card', async () => {
    await mounted(); set('provider-display-name', 'Saved local'); click(`edit-provider-${SECOND_PROVIDER}`); click('dirty-save');
    await vi.waitFor(() => expect(field('provider-id').value).toBe('secondary'));
    expect(state.config!.providers.daily.displayName).toBe('Saved local');
    set('provider-display-name', 'Secondary draft'); click('cancel-provider'); expect(field('provider-display-name').value).toBe('Secondary API');
    expect(state.config!.providers.daily.displayName).toBe('Saved local');
  });

  it.each(['dto', 'throw'])('retains provider, model, and key drafts on %s save errors', async (mode) => {
    await mounted(); overrides.save = () => {
      if (mode === 'throw') throw new Error('save rejected');
      return { success: false, error: 'save rejected', conflicts: [{ path: 'provider.displayName' }] };
    };
    set('provider-display-name', 'Keep me'); set('model-0-name', 'Keep model'); set('provider-api-key', 'new-secret'); click('save-provider');
    await vi.waitFor(() => expect(root.textContent).toContain('save rejected'));
    expect(field('provider-display-name').value).toBe('Keep me'); expect(field('model-0-name').value).toBe('Keep model');
    expect(field('provider-api-key').value).toBe('new-secret'); expect(state.config!.providers.daily.displayName).toBe('Daily API');
    delete overrides.save; click('save-provider'); await saved('save', 2);
    expect(state.config!.providers.daily.displayName).toBe('Keep me');
  });

  it('keeps original merge bases and local drafts across external reloads', async () => {
    await mounted(); set('provider-display-name', 'Local draft'); state.config!.providers.daily.baseURL = 'https://external.test'; state.revision = 'external';
    await controller!.reload(); expect(field('provider-display-name').value).toBe('Local draft');
    click('save-provider'); await saved('save'); expect(calls('save')[0].base.provider.baseURL).toBe('https://example.test/v1');
  });

  it('submits dynamic defaults and explicit model/effort mapping choices immediately', async () => {
    await mounted(); const selector = field<HTMLSelectElement>('default-target');
    const value = [...selector.options].find((option) => option.textContent!.includes('Daily API') && option.textContent!.endsWith('/ max'))!.value;
    set('default-target', value); await saved('set-default');
    expect(calls('set-default')[0]).toEqual({ target: { kind: 'model', providerRecordId: PROVIDER, modelRecordId: MODEL, effort: 'max' }, revision: 'revision-0' });
    set('rule-internal-task', JSON.stringify('origin')); await saved('set-rule');
    expect(calls('set-rule')[0].target).toBe('origin'); expect(calls('set-rule')[0]).not.toHaveProperty('enabled');
    set('rule-internal-task', JSON.stringify('default')); await saved('set-rule', 2); expect(calls('set-rule')[1].target).toBe('default');
    click('delete-rule-internal-task'); await saved('delete-rule'); expect(state.config!.routing.rules).toEqual([]);
  });

  it('stores a descendant native target separately from the global default', async () => {
    await mounted();
    const selector = field<HTMLSelectElement>('descendant-native-target');
    expect(selector.value).toBe(JSON.stringify('origin'));
    const value = [...selector.options].find((option) => option.textContent!.includes('Daily API') && option.textContent!.endsWith('/ max'))!.value;
    set('descendant-native-target', value); await saved('set-descendant-target');
    expect(calls('set-descendant-target')[0]).toEqual({ target: { kind: 'model', providerRecordId: PROVIDER, modelRecordId: MODEL, effort: 'max' }, revision: 'revision-0' });
    expect(calls('set-default')).toHaveLength(0);
  });

  it('applies mapping changes in place and ignores the host echo of the same revision', async () => {
    await mounted();
    const toolbar = root.querySelector('.pm-toolbar'), list = root.querySelector('.pm-provider-list');
    const selector = field<HTMLSelectElement>('default-target');
    const value = [...selector.options].find((option) => option.textContent!.includes('Daily API') && option.textContent!.endsWith('/ max'))!.value;
    set('default-target', value); await saved('set-default');
    expect(calls('set-default')[0]).toEqual({ target: { kind: 'model', providerRecordId: PROVIDER, modelRecordId: MODEL, effort: 'max' }, revision: 'revision-0' });
    expect(root.querySelector('.pm-toolbar')).toBe(toolbar);
    expect(root.querySelector('.pm-provider-list')).toBe(list);
    expect(selector.value).toBe(value);
    expect(root.textContent).toContain('已保存');
    const descendant = field<HTMLSelectElement>('descendant-native-target');
    const descendantValue = [...descendant.options].find((option) => option.textContent!.includes('Daily API') && option.textContent!.endsWith('/ max'))!.value;
    set('descendant-native-target', descendantValue); await saved('set-descendant-target');
    expect(root.querySelector('.pm-toolbar')).toBe(toolbar);
    expect(descendant.value).toBe(descendantValue);
    // The host announces the revision this page already applied; it must not replace the page.
    await controller!.reload();
    expect(root.querySelector('.pm-toolbar')).toBe(toolbar);
    expect(selector.isConnected).toBe(true);
  });

  it('keeps expanded clean drafts registered after a same-revision reload or in-place mapping save', async () => {
    await mounted();
    // Host echoes the same revision before the user types into the already-open card.
    await controller!.reload();
    set('provider-display-name', 'Typed after same-revision echo');
    state.config!.providers.daily.displayName = 'Saved by another client';
    state.revision = 'external-1';
    await controller!.reload();
    expect(field('provider-display-name').value).toBe('Typed after same-revision echo');
    expect(root.querySelector('[data-draft-status]')?.textContent).toContain('未保存');

    // Discard and verify the same invariant after an in-place mapping mutation.
    click('cancel-provider');
    expect(field('provider-display-name').value).toBe('Saved by another client');
    const selector = field<HTMLSelectElement>('default-target');
    const value = [...selector.options].find((option) => option.textContent!.includes('Saved by another client') && option.textContent!.endsWith('/ max'))!.value;
    set('default-target', value); await saved('set-default');
    set('provider-display-name', 'Typed after in-place mapping');
    state.config!.providers.daily.displayName = 'Saved externally again';
    state.revision = 'external-2';
    await controller!.reload();
    expect(field('provider-display-name').value).toBe('Typed after in-place mapping');
    expect(root.querySelector('[data-draft-status]')?.textContent).toContain('未保存');
  });

  it('updates only the routing card when a rule is removed', async () => {
    await mounted();
    const toolbar = root.querySelector('.pm-toolbar'), list = root.querySelector('.pm-provider-list');
    expect(root.querySelectorAll('.pm-rule')).toHaveLength(1);
    click('delete-rule-internal-task'); await saved('delete-rule');
    expect(root.querySelectorAll('.pm-rule')).toHaveLength(0);
    expect(state.config!.routing.rules).toEqual([]);
    expect(root.querySelector('.pm-toolbar')).toBe(toolbar);
    expect(root.querySelector('.pm-provider-list')).toBe(list);
  });

  it('reverts a mapping selection and keeps the page when the save fails', async () => {
    await mounted();
    const toolbar = root.querySelector('.pm-toolbar');
    const selector = field<HTMLSelectElement>('default-target');
    const previous = selector.value;
    overrides['set-default'] = () => { throw new Error('mapping rejected'); };
    const value = [...selector.options].find((option) => option.textContent!.includes('Daily API') && option.textContent!.endsWith('/ max'))!.value;
    set('default-target', value);
    await vi.waitFor(() => expect(calls('set-default')).toHaveLength(1));
    await vi.waitFor(() => expect(selector.value).toBe(previous));
    expect(root.querySelector('.pm-toolbar')).toBe(toolbar);
    expect(root.textContent).toContain('mapping rejected');
  });

  it('keeps invalid mapping references visible and never silently picks an alternative', async () => {
    state.config!.routing.defaultTarget = { kind: 'model', providerRecordId: PROVIDER, modelRecordId: MANUAL, effort: 'max' };
    await mounted(); expect(field<HTMLSelectElement>('default-target').selectedOptions[0].textContent).toContain('失效目标');
    expect(calls('set-default')).toHaveLength(0);
  });

  it('never fetches or displays saved plaintext and sends only changed credentials', async () => {
    await mounted(); expect(field('provider-api-key').type).toBe('password'); expect(field('provider-api-key').value).toBe('');
    expect(field('header-0-value').value).toBe(''); expect(field('header-0-name').readOnly).toBe(true);
    expect(root.textContent).toContain('已有值不回显'); expect(root.innerHTML).not.toContain('previous-secret-value');
    set('provider-api-key', 'new-write-only-key'); set('header-0-value', 'new-private-value'); click('save-provider'); await saved('save');
    expect(calls('save')[0].credentials).toEqual({ apiKey: 'new-write-only-key', headers: { 'x-existing-secret': 'new-private-value' } });
    expect(calls('save')[0].credentialRevision).toBe('secret-revision-1');
    expect(calls('save')[0].credentials.headers).not.toHaveProperty('x-untouched-secret');
    expect(field('provider-api-key').value).toBe('');
  });

  it('supports explicit key deletion, individual header deletion, and full-header clearing', async () => {
    await mounted(); toggle('provider-remove-key', true); click('remove-header-0'); click('save-provider'); await saved('save');
    expect(calls('save')[0].credentials).toEqual({ apiKey: null, headers: { 'x-existing-secret': '' } });
    toggle('provider-clear-headers', true); click('save-provider'); await saved('save', 2);
    expect(calls('save')[1].credentials).toEqual({ headers: null });
  });

  it('adds a private header without touching unedited saved credentials', async () => {
    await mounted(); click('add-header'); set('header-2-name', 'x-new'); set('header-2-value', 'new-header-secret'); click('save-provider'); await saved('save');
    expect(calls('save')[0].credentials).toEqual({ headers: { 'x-new': 'new-header-secret' } });
  });

  it('discovers/searches/selects models into the draft while retaining absent manual records', async () => {
    await mounted(); click('discover-models'); await vi.waitFor(() => expect(root.textContent).toContain('Remote new'));
    expect(field('discover-daily-model').checked).toBe(true); set('discover-search', 'new');
    expect(root.querySelector('[data-field="discover-daily-model"]')).toBeNull();
    toggle('discover-new-remote', true); click('apply-discovery'); expect(calls('save')).toHaveLength(0);
    expect(root.querySelectorAll('[data-model-record-id]')).toHaveLength(3); expect(field('model-1-id').value).toBe('manual-only');
    expect(field('model-2-role-executor').checked).toBe(false); click('save-provider'); await saved('save');
    expect(state.config!.providers.daily.models.map((model) => model.id)).toEqual(['daily-model', 'manual-only', 'new-remote']);
    expect(calls('discover')[0]).toMatchObject({ providerRecordId: PROVIDER, api: 'openai-completions', baseURL: 'https://example.test/v1' });
    expect(calls('discover')[0]).not.toHaveProperty('apiKey');
  });

  it('shows catalog capabilities and pre-fills applied models without inventing reasoning efforts', async () => {
    overrides.discover = () => ({ models: [
      { id: 'vision-reasoner', name: 'Vision Reasoner', contextWindow: 200000, maxOutputTokens: 64000,
        supportsVision: true, supportsThinking: true },
      { id: 'text-model', name: 'Text Model', contextWindow: 8192, supportsVision: false },
      { id: 'bare-model' },
    ] });
    await mounted(); click('discover-models');
    await vi.waitFor(() => expect(root.textContent).toContain('200k 上下文 · 64k 输出 · 图像 · 推理'));
    expect(root.textContent).toContain('8.2k 上下文');
    toggle('discover-vision-reasoner', true); toggle('discover-text-model', true); toggle('discover-bare-model', true);
    click('apply-discovery');
    expect(calls('save')).toHaveLength(0);
    click('save-provider'); await saved('save');
    const models = state.config!.providers.daily.models;
    const created = models.find((model) => model.id === 'vision-reasoner')!;
    expect(created).toMatchObject({ name: 'Vision Reasoner', contextWindow: 200000, maxTokens: 64000,
      input: ['text', 'image'], supportsThinking: true, nativeRoles: [] });
    // The catalog says reasoning exists, but a selector key and its wire spelling are user-defined.
    expect(created.reasoningEfforts).toBe(false);
    expect(created.defaultReasoningEffort).toBeUndefined();
    expect(created.recordId).toMatch(/^[a-f0-9-]{36}$/);
    const text = models.find((model) => model.id === 'text-model')!;
    expect(text).toMatchObject({ contextWindow: 8192, input: ['text'] });
    expect(text).not.toHaveProperty('maxTokens');
    expect(text).not.toHaveProperty('supportsThinking');
    // An entry without capabilities still yields a text-capable record, matching the runtime default.
    const bare = models.find((model) => model.id === 'bare-model')!;
    expect(bare).toMatchObject({ input: ['text'], reasoningEfforts: false });
    expect(bare).not.toHaveProperty('contextWindow');
    expect(bare).not.toHaveProperty('name');
  });

  it('fills only absent fields on an existing record and keeps every user-set capability', async () => {
    state.config!.providers.daily.models = [
      { recordId: MODEL, id: 'daily-model', name: 'My daily', contextWindow: 100000, input: ['text'],
        reasoningEfforts: { high: 'high' }, defaultReasoningEffort: 'high' },
    ];
    overrides.discover = () => ({ models: [{ id: 'daily-model', name: 'Catalog name', contextWindow: 200000,
      maxOutputTokens: 64000, supportsVision: true, supportsThinking: true }] });
    await mounted(); click('discover-models');
    await vi.waitFor(() => expect(root.textContent).toContain('200k 上下文'));
    click('apply-discovery'); click('save-provider'); await saved('save');
    const model = state.config!.providers.daily.models.find((item) => item.id === 'daily-model')!;
    expect(model.name).toBe('My daily');
    expect(model.contextWindow).toBe(100000);
    expect(model.input).toEqual(['text']);
    expect(model.maxTokens).toBe(64000);
    expect(model.supportsThinking).toBe(true);
    expect(model.reasoningEfforts).toEqual({ high: 'high' });
    expect(model.defaultReasoningEffort).toBe('high');
  });

  it('requires explicit migration preview confirmation and permits provider ID edits', async () => {
    state.mode = 'legacy'; await mounted(); expect(calls('confirm-migration')).toHaveLength(0);
    click('preview-migration'); await vi.waitFor(() => expect(root.querySelector('[data-preview="migration"]')).not.toBeNull());
    expect(root.textContent).toContain('备用链已不再支持'); expect(calls('confirm-migration')).toHaveLength(0);
    set(`preview-provider-${PROVIDER}-id`, 'migrated-api'); click('confirm-preview'); await saved('confirm-migration');
    expect(calls('confirm-migration')[0].token).toBe('migration-token');
    expect(calls('confirm-migration')[0].config.providers['migrated-api'].recordId).toBe(PROVIDER);
    expect(state.mode).toBe('providers'); expect(root.querySelector('[data-preview]')).toBeNull();
  });

  it('permits migration grouping changes without changing model UUIDs', async () => {
    state.mode = 'legacy'; await mounted(); click('preview-migration');
    await vi.waitFor(() => expect(root.querySelector('[data-preview="migration"]')).not.toBeNull());
    set(`preview-model-${MODEL}-provider`, SECOND_PROVIDER); click('confirm-preview'); await saved('confirm-migration');
    const config = calls('confirm-migration')[0].config as ProviderConfig;
    expect(config.providers.daily.models.some((model) => model.recordId === MODEL)).toBe(false);
    expect(config.providers.secondary.models[0].recordId).toBe(MODEL);
  });

  it('previews imports in merge or replace mode and confirms only the host token', async () => {
    await mounted(); set('import-yaml', 'schemaVersion: 1\nproviders: {}'); set('import-mode', 'replace'); click('preview-import');
    await vi.waitFor(() => expect(root.querySelector('[data-preview="import"]')).not.toBeNull());
    expect(calls('preview-import')[0]).toEqual({ yaml: 'schemaVersion: 1\nproviders: {}', mode: 'replace' });
    expect(root.textContent).toContain('old-record'); expect(root.textContent).toContain('尚未应用'); expect(calls('confirm-import')).toHaveLength(0);
    expect(field(`preview-provider-${PROVIDER}-id`).readOnly).toBe(true);
    click('confirm-preview'); await saved('confirm-import'); expect(calls('confirm-import')[0]).toEqual({ token: 'import-token' });
  });

  it('cancels previews without any confirm mutation', async () => {
    await mounted(); set('import-yaml', 'example'); click('preview-import');
    await vi.waitFor(() => expect(root.querySelector('[data-preview]')).not.toBeNull()); click('cancel-preview');
    expect(root.querySelector('[data-preview]')).toBeNull(); expect(calls('confirm-import')).toHaveLength(0);
  });

  it('initializes only when explicitly allowed and after a user action', async () => {
    state = { mode: 'providers', revision: '', status: 'missing', canInitialize: true, credentials: {} };
    await mounted(); expect(calls('initialize')).toHaveLength(0); expect(root.querySelector('[data-action="add-provider"]')).toBeNull();
    click('initialize'); await saved('initialize'); expect(root.querySelector('[data-action="add-provider"]')).not.toBeNull();
  });

  it('uses inline deletion confirmation and copyable YAML output', async () => {
    await mounted(); click('export-provider'); await vi.waitFor(() => expect(root.querySelector('[data-field="export-yaml"]')).not.toBeNull());
    expect(field('export-yaml').readOnly).toBe(true); expect(calls('export')[0]).toEqual({ providerRecordId: PROVIDER });
    click('delete-provider-' + PROVIDER); expect(calls('delete')).toHaveLength(0); expect(root.textContent).toContain('同时删除模型和已保存凭据');
    click('confirm-delete-provider'); await saved('delete'); expect(state.config!.providers.daily).toBeUndefined();
  });

  it('treats provider labels, model IDs, diagnostics, and preview warnings as text', async () => {
    state.config!.providers.daily.displayName = '<img src=x onerror=alert(1)>';
    state.diagnostics = [{ message: '<svg onload=alert(2)>' }]; await mounted();
    expect(root.querySelector('img,svg')).toBeNull(); expect(root.textContent).toContain('<img src=x onerror=alert(1)>');
    expect(root.textContent).toContain('<svg onload=alert(2)>');
  });

  it('keeps completed edits successful when the host onChanged callback throws', async () => {
    await mounted({ onChanged() { throw new Error('host callback'); } });
    set('provider-display-name', 'Saved despite callback'); click('save-provider'); await saved('save');
    expect(state.config!.providers.daily.displayName).toBe('Saved despite callback'); expect(root.querySelector('[role="alert"]')).toBeNull();
  });

  it('matches current targets by identity rather than YAML property order or extension fields', async () => {
    state.config!.routing.defaultTarget = { effort: 'max', modelRecordId: MODEL.toUpperCase(),
      providerRecordId: PROVIDER.toUpperCase(), kind: 'model', annotation: 'preserve' };
    await mounted();
    expect(field<HTMLSelectElement>('default-target').selectedOptions[0].textContent).toContain('/ max');
    expect(calls('set-default')).toHaveLength(0);
  });

  it('keeps effort mapping rows visible when changing model capabilities', async () => {
    await mounted(); click('preset-effort-off-0');
    toggle('model-0-role-orchestrator', true);
    expect(field('model-0-effort-key-2').value).toBe('off');
    expect(field('model-0-effort-wire-2').value).toBe('');
    expect(root.querySelector('[data-section="' + MODEL + '-efforts"]')).not.toBeNull();
  });

  it('drops validation errors belonging to a model that the user explicitly removes', async () => {
    await mounted(); set('model-0-extraBody', '{broken'); click('remove-model-0'); click('save-provider'); await saved('save');
    expect(state.config!.providers.daily.models.map((model) => model.recordId)).toEqual([MANUAL]);
  });

  it('blocks unsafe private-header names locally', async () => {
    await mounted(); click('add-header'); set('header-2-name', '__proto__'); set('header-2-value', 'secret'); click('save-provider');
    expect(calls('save')).toHaveLength(0); expect(root.textContent).toContain('请求头名称无效');
  });

  it.each([0, 5])('submits bounded maxRetries=%s and preserves legacy retry extensions verbatim', async (value) => {
    const legacyRetry = { unknownretry: { jitter: 'vendor', attempts: [1, 2] } };
    state.config!.providers.daily.retry = copy(legacyRetry); state.config!.providers.daily.models[0].retry = -20;
    await mounted();
    expect(root.querySelector('[data-field="provider-retry"]')).toBeNull();
    expect(field('provider-maxRetries').min).toBe('0'); expect(field('provider-maxRetries').max).toBe('5');
    set('provider-maxRetries', String(value)); set('model-0-maxRetries', String(5 - value));
    click('save-provider'); await saved('save');
    const provider = calls('save')[0].draft.provider;
    expect(provider.maxRetries).toBe(value); expect(provider.models[0].maxRetries).toBe(5 - value);
    expect(provider.retry).toEqual(legacyRetry); expect(provider.models[0].retry).toBe(-20);
    expect(provider.models[1]).not.toHaveProperty('retry');
  });

  it.each(['provider', 'model-0'])('rejects out-of-range or fractional %s maxRetries before transport', async (prefix) => {
    await mounted();
    for (const value of ['-1', '6', '1.5']) {
      set(`${prefix}-maxRetries`, value); click('save-provider');
      expect(calls('save')).toHaveLength(0); expect(root.textContent).toContain('maxRetries 必须为 0..5 的整数');
      expect(field(`${prefix}-maxRetries`).value).toBe(value);
    }
  });

  it.each(['local', 'server'] as const)('resolves same fields with %s while retaining concurrent fields and matching reordered duplicate-ID models by UUID', async (choice) => {
    state.config!.providers.daily.models.forEach((model) => { model.id = 'duplicate-upstream'; });
    await mounted(); overrides.save = concurrentWrite;
    set('provider-display-name', 'Local label'); set('model-0-name', 'Local model'); set('provider-maxRetries', '2');
    set('provider-api-key', 'draft-key'); set('header-0-value', 'draft-header');
    const server = state.config!.providers.daily;
    server.displayName = 'Server label'; server.baseURL = 'https://server.test/v2'; server.models.reverse();
    const target = server.models.find((model) => model.recordId === MODEL)!;
    target.name = 'Server model'; target.maxTokens = 999; server.extension = { server: true };
    // Provider lookup is also UUID-based when the server renames its YAML key.
    state.config!.providers.renamed = server; delete state.config!.providers.daily;
    const latest = { providerId: 'renamed', provider: copy(server) }, gets = calls('get').length;
    click('save-provider'); await saved('save');
    expect(calls('get')).toHaveLength(gets + 1); expect(root.querySelector('[data-conflict-prompt]')).not.toBeNull();
    expect(field('provider-api-key').value).toBe('draft-key'); expect(field('header-0-value').value).toBe('draft-header');
    expect(root.querySelector<HTMLButtonElement>('[data-action="retry-conflicts"]')!.disabled).toBe(true);
    chooseConflict('provider.displayName', choice);
    expect(calls('save')).toHaveLength(1);
    expect(root.querySelector<HTMLButtonElement>('[data-action="retry-conflicts"]')!.disabled).toBe(true);
    chooseConflict(`provider.models[${MODEL}].name`, choice); click('retry-conflicts'); await saved('save', 2);
    const payload = calls('save')[1]; expect(payload.base).toEqual(latest);
    expect(payload.credentialRevision).toBe('secret-revision-1');
    expect(payload.credentials).toEqual({ apiKey: 'draft-key', headers: { 'x-existing-secret': 'draft-header' } });
    expect(payload.draft.providerId).toBe('renamed');
    expect(payload.draft.provider).toMatchObject({ displayName: choice === 'local' ? 'Local label' : 'Server label',
      baseURL: 'https://server.test/v2', maxRetries: 2, extension: { server: true } });
    expect(payload.draft.provider.models.map((model: any) => model.recordId)).toEqual([MANUAL, MODEL]);
    expect(payload.draft.provider.models.find((model: any) => model.recordId === MODEL)).toMatchObject({
      name: choice === 'local' ? 'Local model' : 'Server model', maxTokens: 999,
    });
    expect(field('provider-api-key').value).toBe(''); expect(field('header-0-value').value).toBe('');
  });

  it('defers conflicts without a write and preserves key/header drafts through a failed retry', async () => {
    await mounted(); overrides.save = concurrentWrite;
    set('provider-display-name', 'Local label'); set('provider-api-key', 'draft-secret-key'); set('header-0-value', 'draft-secret-header');
    state.config!.providers.daily.displayName = 'Server label';
    click('save-provider'); await saved('save'); click('defer-conflicts');
    expect(root.textContent).toContain('冲突尚未处理'); expect(calls('save')).toHaveLength(1);
    expect(field('provider-api-key').value).toBe('draft-secret-key'); expect(field('header-0-value').value).toBe('draft-secret-header');
    click('resume-conflicts'); chooseConflict('provider.displayName', 'local');
    overrides.save = () => { throw new Error('retry rejected draft-secret-key draft-secret-header'); };
    click('retry-conflicts'); await saved('save', 2);
    expect(root.textContent).toContain('retry rejected'); expect(root.textContent).not.toContain('draft-secret-key');
    expect(root.textContent).not.toContain('draft-secret-header');
    expect(field('provider-api-key').value).toBe('draft-secret-key'); expect(field('header-0-value').value).toBe('draft-secret-header');
    expect(calls('save')[1].credentialRevision).toBe('secret-revision-1');
    overrides.save = concurrentWrite; click('save-provider'); await saved('save', 3);
    expect(calls('save')[2].credentials).toEqual({ apiKey: 'draft-secret-key', headers: { 'x-existing-secret': 'draft-secret-header' } });
    expect(field('provider-api-key').value).toBe('');
  });

  it.each(['local', 'server'] as const)('requires explicit %s choice when a server-deleted model was edited locally', async (choice) => {
    await mounted(); overrides.save = concurrentWrite;
    set('model-0-name', 'Restore local model'); set('provider-api-key', 'keep-until-success');
    state.config!.providers.daily.models = state.config!.providers.daily.models.filter((model) => model.recordId !== MODEL);
    state.config!.providers.daily.models[0].name = 'Concurrent sibling'; state.config!.providers.daily.baseURL = 'https://server.test';
    click('save-provider'); await saved('save');
    expect(root.textContent).toContain('恢复本地记录'); expect(root.textContent).toContain('采用服务器删除');
    click('retry-conflicts'); expect(calls('save')).toHaveLength(1);
    expect(field('provider-api-key').value).toBe('keep-until-success');
    chooseConflict(`provider.models[${MODEL}]`, choice); click('retry-conflicts'); await saved('save', 2);
    const payload = calls('save')[1]; expect(payload.base.provider.models.map((model: any) => model.recordId)).toEqual([MANUAL]);
    expect(payload.draft.provider.baseURL).toBe('https://server.test');
    expect(payload.draft.provider.models.find((model: any) => model.recordId === MANUAL).name).toBe('Concurrent sibling');
    expect(payload.draft.provider.models.some((model: any) => model.recordId === MODEL)).toBe(choice === 'local');
    if (choice === 'local') expect(payload.draft.provider.models.find((model: any) => model.recordId === MODEL).name).toBe('Restore local model');
  });

  it.each(['local', 'server'] as const)('requires explicit %s choice when a locally deleted model was edited on the server', async (choice) => {
    await mounted(); overrides.save = concurrentWrite; click('remove-model-0');
    state.config!.providers.daily.models[0].name = 'Keep server model'; state.config!.providers.daily.models[1].maxTokens = 456;
    click('save-provider'); await saved('save');
    expect(root.textContent).toContain('采用本地删除'); expect(root.textContent).toContain('保留服务器记录');
    chooseConflict(`provider.models[${MODEL}]`, choice); click('retry-conflicts'); await saved('save', 2);
    const models = calls('save')[1].draft.provider.models;
    expect(models.some((model: any) => model.recordId === MODEL)).toBe(choice === 'server');
    expect(models.find((model: any) => model.recordId === MANUAL).maxTokens).toBe(456);
    if (choice === 'server') expect(models.find((model: any) => model.recordId === MODEL).name).toBe('Keep server model');
  });

  it.each(['local', 'server'] as const)('explicitly restores a deleted provider or accepts its deletion with %s', async (choice) => {
    await mounted(); overrides.save = concurrentWrite;
    set('provider-display-name', 'Local restored provider'); set('provider-api-key', 'restore-key');
    delete state.config!.providers.daily; click('save-provider'); await saved('save');
    expect(root.querySelector('[data-conflict-prompt]')).not.toBeNull();
    chooseConflict('provider', choice); click('retry-conflicts');
    if (choice === 'local') {
      await saved('save', 2); expect(calls('save')[1].base).toBeNull();
      expect(state.config!.providers.daily.displayName).toBe('Local restored provider');
      expect(calls('save')[1].credentials.apiKey).toBe('restore-key');
    } else {
      expect(calls('save')).toHaveLength(1); expect(calls('delete')).toHaveLength(0);
      expect(state.config!.providers.daily).toBeUndefined(); expect(root.textContent).toContain('已采用删除');
    }
  });

  it('asks again when the server changes a resolved field before the retry instead of overwriting it', async () => {
    await mounted(); overrides.save = concurrentWrite;
    set('provider-display-name', 'Local label'); set('provider-api-key', 'pending-key'); set('header-0-value', 'pending-header');
    state.config!.providers.daily.displayName = 'Server first'; click('save-provider'); await saved('save');
    chooseConflict('provider.displayName', 'local');
    state.config!.providers.daily.displayName = 'Server second'; state.config!.providers.daily.baseURL = 'https://newer.test';
    click('retry-conflicts'); await saved('save', 2);
    expect(calls('save')[1].base.provider.displayName).toBe('Server first');
    expect(root.querySelector<HTMLButtonElement>('[data-action="retry-conflicts"]')!.disabled).toBe(true);
    expect(field('provider-api-key').value).toBe('pending-key'); expect(field('header-0-value').value).toBe('pending-header');
    chooseConflict('provider.displayName', 'local'); click('retry-conflicts'); await saved('save', 3);
    expect(calls('save')[2].base.provider.displayName).toBe('Server second');
    expect(calls('save')[2].draft.provider.baseURL).toBe('https://newer.test');
    expect(calls('save')[2].credentials).toEqual({ apiKey: 'pending-key', headers: { 'x-existing-secret': 'pending-header' } });
  });

  it.each(['local', 'server'] as const)('resolves a confirmed provider deletion against a concurrent edit with %s', async (choice) => {
    await mounted(); overrides.delete = (payload) => concurrentWrite(payload, null); overrides.save = concurrentWrite;
    state.config!.providers.daily.displayName = 'Concurrent provider edit'; state.config!.providers.daily.models[0].maxTokens = 321;
    const latest = { providerId: 'daily', provider: copy(state.config!.providers.daily) };
    click('delete-provider-' + PROVIDER); click('confirm-delete-provider'); await saved('delete');
    expect(root.querySelector<HTMLButtonElement>('[data-action="retry-conflicts"]')!.disabled).toBe(true);
    chooseConflict('provider', choice); click('retry-conflicts');
    if (choice === 'local') {
      await saved('delete', 2); expect(calls('delete')[1].base).toEqual(latest); expect(state.config!.providers.daily).toBeUndefined();
    } else {
      await saved('save'); expect(calls('delete')).toHaveLength(1); expect(calls('save')[0].base).toEqual(latest);
      expect(state.config!.providers.daily).toEqual(latest.provider);
    }
  });

  it('does not render late responses after destroy', async () => {
    let resolve: (value: any) => void = () => {};
    overrides.get = () => new Promise((done) => { resolve = done; });
    controller = mountProviderManager(root, invoke); controller.destroy(); resolve(copy(state));
    await Promise.resolve(); await Promise.resolve(); expect(root.childElementCount).toBe(0);
  });
});
