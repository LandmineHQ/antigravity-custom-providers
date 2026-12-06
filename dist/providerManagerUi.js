"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.mountProviderManager = mountProviderManager;
const APIS = ['openai-completions', 'openai-responses', 'anthropic-messages', 'google-generative-ai'];
// Presets only prefill common selector keys; configuration accepts any safe key.
const EFFORTS = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
const copy = (value) => JSON.parse(JSON.stringify(value));
const own = (value, key) => Object.prototype.hasOwnProperty.call(value, key);
const equal = (left, right) => JSON.stringify(left) === JSON.stringify(right);
const secretField = /^(?:api[-_]?key|access[-_]?token|refresh[-_]?token|client[-_]?secret|password|authorization|proxy-authorization|x-api-key|x-goog-api-key|cookie|set-cookie|secrets)$/i;
const sameId = (left, right) => left.toLowerCase() === right.toLowerCase();
/** Browser counterpart of providerConfigMerge: preserve server fields and match models by UUID.
 * Keep this self-contained: the service merge module depends on node:util. */
function rebaseProviderEdit(base, latest, incoming, choices) {
    const absent = Symbol('absent'), fields = [];
    const record = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
    const clone = (value) => value === absent ? absent : copy(value);
    const property = (value, key) => own(value, key) ? value[key] : absent;
    function same(left, right) {
        if (left === right)
            return true;
        if (Array.isArray(left) && Array.isArray(right))
            return left.length === right.length && left.every((value, index) => same(value, right[index]));
        if (!record(left) || !record(right))
            return false;
        const keys = Object.keys(left);
        return keys.length === Object.keys(right).length && keys.every((key) => own(right, key) && same(left[key], right[key]));
    }
    function conflict(live, draft, path, keys) {
        // Structural keys avoid ambiguity when an extension property itself contains a dot.
        const id = JSON.stringify(keys);
        fields.push({ id, path: path || 'provider', kind: live === absent || draft === absent ? 'delete/edit' : 'edit/edit',
            local: draft === absent ? null : clone(draft), server: live === absent ? null : clone(live),
            localDeleted: draft === absent, serverDeleted: live === absent });
        return clone(choices[id] === 'local' ? draft : live);
    }
    function models(previous, live, draft, path, keys) {
        const index = (items) => {
            const entries = new Map();
            for (const item of items) {
                if (!record(item) || typeof item.recordId !== 'string' || entries.has(item.recordId.toLowerCase()))
                    throw new Error('模型记录缺少唯一 UUID，无法安全合并。');
                entries.set(item.recordId.toLowerCase(), item);
            }
            return entries;
        };
        const old = index(previous), now = index(live), next = index(draft), merged = new Map();
        for (const id of new Set([...old.keys(), ...now.keys(), ...next.keys()])) {
            const result = merge(old.has(id) ? old.get(id) : absent, now.has(id) ? now.get(id) : absent, next.has(id) ? next.get(id) : absent, `${path}[${id}]`, [...keys, id]);
            if (result !== absent)
                merged.set(id, result);
        }
        const shared = new Set([...old.keys()].filter((id) => now.has(id) && next.has(id) && merged.has(id)));
        const order = (items) => [...items.keys()].filter((id) => shared.has(id));
        const oldOrder = order(old), nowOrder = order(now), nextOrder = order(next);
        let preferred = now;
        if (same(nowOrder, oldOrder))
            preferred = next;
        else if (!same(nextOrder, oldOrder) && !same(nowOrder, nextOrder)) {
            conflict(nowOrder, nextOrder, `${path}.order`, [...keys, 'order']);
            if (choices[JSON.stringify([...keys, 'order'])] === 'local')
                preferred = next;
        }
        return [...new Set([...preferred.keys(), ...now.keys(), ...next.keys()])].filter((id) => merged.has(id)).map((id) => merged.get(id));
    }
    function merge(previous, live, draft, path, keys) {
        if (same(live, previous))
            return clone(draft);
        if (same(draft, previous) || same(live, draft))
            return clone(live);
        if (previous !== absent && record(previous) && record(live) && record(draft)) {
            const result = {};
            for (const key of new Set([...Object.keys(previous), ...Object.keys(live), ...Object.keys(draft)])) {
                if (['__proto__', 'prototype', 'constructor'].includes(key))
                    throw new Error('配置字段不安全，无法合并。');
                const value = merge(property(previous, key), property(live, key), property(draft, key), path ? `${path}.${key}` : key, [...keys, key]);
                if (value !== absent)
                    result[key] = value;
            }
            return result;
        }
        if (path.endsWith('.models') && Array.isArray(previous) && Array.isArray(live) && Array.isArray(draft))
            return models(previous, live, draft, path, keys);
        return conflict(live, draft, path, keys);
    }
    const value = merge(base === null ? absent : base, latest === null ? absent : latest, incoming === null ? absent : incoming, '', []);
    return { value: value === absent ? null : value, fields };
}
const STYLE = `
.agy-provider-manager{font:inherit;color:var(--vscode-foreground,CanvasText);background:var(--vscode-editor-background,Canvas);color-scheme:light dark;padding:0;box-sizing:border-box;line-height:1.45}
.agy-provider-manager *{box-sizing:border-box}.agy-provider-manager h2{margin:0 0 12px;font-size:1.3em}.agy-provider-manager h3{font-size:1.08em;margin:12px 0}.agy-provider-manager h4{margin:8px 0}.agy-provider-manager p{margin:6px 0 12px}
.agy-provider-manager .pm-toolbar,.agy-provider-manager .pm-actions{display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin:10px 0}.agy-provider-manager button,.agy-provider-manager input,.agy-provider-manager select,.agy-provider-manager textarea{font:inherit;color:inherit;border:1px solid var(--vscode-input-border,var(--vscode-panel-border,GrayText));border-radius:4px;padding:6px 8px;background:var(--vscode-input-background,Field)}
.agy-provider-manager button{cursor:pointer;background:var(--vscode-button-secondaryBackground,ButtonFace);color:var(--vscode-button-secondaryForeground,ButtonText)}.agy-provider-manager button:disabled{opacity:.6;cursor:wait}.agy-provider-manager button.pm-primary{background:var(--vscode-button-background,Highlight);color:var(--vscode-button-foreground,HighlightText)}.agy-provider-manager button[aria-current=true]{outline:2px solid var(--vscode-focusBorder,Highlight)}
.agy-provider-manager .pm-layout{display:grid;grid-template-columns:minmax(160px,220px) minmax(0,1fr);gap:18px}.agy-provider-manager nav{display:flex;flex-direction:column;gap:6px}.agy-provider-manager nav button{text-align:left;overflow-wrap:anywhere}.agy-provider-manager .pm-card,.agy-provider-manager .pm-model,.agy-provider-manager .pm-preview{border:1px solid var(--vscode-panel-border,GrayText);border-radius:6px;padding:12px;margin:8px 0 14px}.agy-provider-manager .pm-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(190px,1fr));gap:10px}.agy-provider-manager label.pm-field{display:flex;flex-direction:column;gap:4px;min-width:0}.agy-provider-manager label.pm-check{display:inline-flex;align-items:center;gap:6px;margin:5px 14px 5px 0}.agy-provider-manager input[type=checkbox]{width:auto;margin:0}.agy-provider-manager textarea{resize:vertical;min-height:84px;width:100%}.agy-provider-manager input,.agy-provider-manager select{min-width:0;max-width:100%}
.agy-provider-manager .pm-provider-list{display:flex;flex-direction:column;margin:0;padding:0}
.agy-provider-manager .pm-provider-item{border-bottom:1px solid var(--vscode-panel-border,GrayText)}
.agy-provider-manager .pm-provider-item[data-expanded=true]{background:var(--vscode-editorWidget-background,transparent)}
.agy-provider-manager .pm-provider-row{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:10px 0}
.agy-provider-manager .pm-provider-name{margin:0;font-size:1.02em;font-weight:600;overflow-wrap:anywhere}
.agy-provider-manager .pm-provider-meta{margin:2px 0 0;font-size:.9em;color:var(--vscode-descriptionForeground,GrayText);overflow-wrap:anywhere}
.agy-provider-manager .pm-provider-actions{display:flex;gap:8px;flex-wrap:wrap;justify-content:flex-end}
.agy-provider-manager .pm-provider-body{padding:2px 0 18px}
.agy-provider-manager .pm-add-row{padding:12px 0}
.agy-provider-manager .pm-effort-row{display:grid;grid-template-columns:minmax(105px,150px) minmax(0,1fr) auto;gap:8px;align-items:end;margin:6px 0}
.agy-provider-manager .pm-chips{display:flex;gap:6px;flex-wrap:wrap;margin:6px 0 10px}
.agy-provider-manager .pm-chips button{padding:4px 8px;font-size:.9em}
.agy-provider-manager .pm-muted{color:var(--vscode-descriptionForeground,GrayText);font-size:.92em}.agy-provider-manager .pm-notice{border-left:3px solid var(--vscode-focusBorder,Highlight);padding:9px 12px;margin:10px 0;white-space:pre-wrap;overflow-wrap:anywhere}.agy-provider-manager .pm-error{border-color:var(--vscode-errorForeground,Mark);color:var(--vscode-errorForeground,CanvasText)}.agy-provider-manager .pm-warning{border-color:var(--vscode-editorWarning-foreground,Mark)}.agy-provider-manager details{margin:10px 0}.agy-provider-manager summary{cursor:pointer;font-weight:600}.agy-provider-manager .pm-effort{display:grid;grid-template-columns:130px minmax(100px,1fr);gap:8px;align-items:center}.agy-provider-manager .pm-rule{display:grid;grid-template-columns:minmax(120px,1fr) minmax(180px,2fr) auto;gap:8px;align-items:center;margin:8px 0}.agy-provider-manager .pm-header{display:grid;grid-template-columns:minmax(100px,1fr) minmax(100px,2fr) auto;gap:8px;margin:8px 0}.agy-provider-manager pre{white-space:pre-wrap;overflow-wrap:anywhere}.agy-provider-manager [hidden]{display:none!important}@media(max-width:650px){.agy-provider-manager .pm-layout{grid-template-columns:1fr}.agy-provider-manager nav{flex-direction:row;flex-wrap:wrap}.agy-provider-manager .pm-rule{grid-template-columns:1fr}.agy-provider-manager .pm-header{grid-template-columns:1fr}}
`;
/** Mount into an explicit host element; invoke may use local IPC or an authenticated remote transport. */
function mountProviderManager(root, invoke, options = {}) {
    const document = root.ownerDocument;
    const container = document.createElement('section');
    container.className = 'agy-provider-manager';
    container.setAttribute('aria-label', 'Provider 管理');
    root.append(container);
    let state, active = null, pending;
    let disposed = false, busy = false, request = 0, error = '', info = '', deletePending = null;
    let preview, importYaml = '', importMode = 'merge', importScope = '';
    let exportYaml, discovered = [], discoveryOwner = '';
    let discoverySelected = new Set(), discoverySearch = '';
    const drafts = new Map();
    const openDetails = new Set();
    let routingSection;
    function element(tag, text, className) {
        const result = document.createElement(tag);
        if (text !== undefined)
            result.textContent = text;
        if (className)
            result.className = className;
        return result;
    }
    function button(text, action, run, primary = false) {
        const result = element('button', text, primary ? 'pm-primary' : '');
        result.type = 'button';
        result.dataset.action = action;
        result.disabled = busy;
        result.addEventListener('click', () => { if (!busy && !disposed)
            void run(); });
        return result;
    }
    function input(parent, label, field, value, changed, type = 'text') {
        const wrapper = element('label', undefined, 'pm-field');
        wrapper.append(element('span', label));
        const control = element('input');
        control.type = type;
        control.name = field;
        control.dataset.field = field;
        control.value = value === undefined || value === null ? '' : String(value);
        if (type === 'password') {
            control.autocomplete = 'new-password';
            control.spellcheck = false;
        }
        control.addEventListener('input', () => changed(control.value));
        wrapper.append(control);
        parent.append(wrapper);
        return control;
    }
    function check(parent, label, field, checked, changed) {
        const wrapper = element('label', undefined, 'pm-check'), control = element('input');
        control.type = 'checkbox';
        control.name = field;
        control.dataset.field = field;
        control.checked = checked;
        control.addEventListener('change', () => changed(control.checked));
        wrapper.append(control, document.createTextNode(label));
        parent.append(wrapper);
        return control;
    }
    function select(parent, label, field, value, entries, changed) {
        const wrapper = element('label', undefined, 'pm-field'), control = element('select');
        wrapper.append(element('span', label));
        control.name = field;
        control.dataset.field = field;
        entries.forEach((entry) => {
            const option = element('option', entry.label);
            option.value = entry.value;
            option.disabled = !!entry.disabled;
            control.append(option);
        });
        control.value = value;
        control.dataset.committed = value;
        control.addEventListener('change', () => changed(control.value));
        wrapper.append(control);
        parent.append(wrapper);
        return control;
    }
    function notice(parent, text, warning = false) {
        const value = element('div', text, `pm-notice${warning ? ' pm-warning' : ''}`);
        parent.append(value);
        return value;
    }
    /** Rendered feedback is updated in place so a mapping save never has to rebuild the page. */
    function updateFeedback() {
        const host = container.querySelector('[data-feedback]');
        if (!host)
            return;
        host.replaceChildren();
        if (error) {
            const box = notice(host, error);
            box.classList.add('pm-error');
            box.setAttribute('role', 'alert');
        }
        if (info)
            host.append(element('p', info, 'pm-muted'));
    }
    function cleanMessage(value) {
        let message = value instanceof Error ? value.message : typeof value === 'string' ? value : '操作失败，请重试。';
        for (const draft of drafts.values())
            for (const secret of [draft.apiKey, ...draft.headers.map((header) => header.value)]) {
                if (secret)
                    message = message.split(secret).join('[已隐藏]');
            }
        return message;
    }
    async function call(action, payload) {
        const result = await invoke(`storage:providers-${action}`, payload);
        if (result?.success === false) {
            const conflicts = Array.isArray(result.conflicts) ? result.conflicts.filter((item) => typeof item?.path === 'string' && ['edit/edit', 'delete/edit'].includes(item.kind)) : [];
            const paths = conflicts.map((item) => item.path).join('、');
            throw Object.assign(new Error(`${cleanMessage(result.error)}${paths ? `\n冲突：${paths}。草稿已保留。` : ''}`), { conflicts });
        }
        return result;
    }
    function mark(draft) {
        draft.dirty = true;
        const badge = container.querySelector('[data-draft-status]');
        if (badge)
            badge.textContent = '有未保存修改';
    }
    function draftFor(recordId) {
        const existing = drafts.get(recordId);
        if (existing)
            return existing;
        const entry = Object.entries(state?.config?.providers || {}).find(([, provider]) => provider.recordId === recordId);
        if (!entry)
            return undefined;
        const credential = state?.credentials?.[recordId], base = { providerId: entry[0], provider: copy(entry[1]) };
        const result = { ...copy(base), base, dirty: false, apiKey: '', removeKey: false,
            headers: (credential?.headerNames || []).map((name) => ({ name, value: '', existing: true })),
            headerPatch: {}, clearHeaders: false, credentialRevision: credential?.revision, jsonErrors: {}, jsonDrafts: {} };
        drafts.set(recordId, result);
        return result;
    }
    function adopt(next, pruneCleanDrafts = true) {
        state = copy(next);
        // Unchanged cards follow new server state when re-rendering; in-place updates keep drafts bound to live inputs.
        if (pruneCleanDrafts) {
            for (const [id, draft] of drafts)
                if (!draft.dirty)
                    drafts.delete(id);
            if (active && !drafts.has(active) && !Object.values(state.config?.providers || {}).some((provider) => provider.recordId === active))
                active = null;
        }
    }
    /** A host echo of a revision this page already applied must not rebuild the DOM. */
    function sameState(left, right) {
        if (!left)
            return false;
        return left.revision === right.revision && left.status === right.status && left.error === right.error
            && left.mode === right.mode && left.canInitialize === right.canInitialize
            && JSON.stringify(left.config) === JSON.stringify(right.config)
            && JSON.stringify(left.credentials) === JSON.stringify(right.credentials)
            && JSON.stringify(left.diagnostics) === JSON.stringify(right.diagnostics)
            && JSON.stringify(left.refresh) === JSON.stringify(right.refresh);
    }
    async function reload() {
        const version = ++request;
        try {
            const next = await call('get');
            if (disposed || version !== request)
                return;
            if (!error && sameState(state, next))
                return;
            adopt(next);
            error = '';
            render();
        }
        catch (failure) {
            if (!disposed && version === request) {
                error = cleanMessage(failure);
                render();
            }
        }
    }
    async function prepareRebase(draft, base, incoming) {
        const next = await call('get');
        if (disposed)
            return;
        if (next?.mode !== 'providers' || !next.config?.providers)
            throw new Error('无法读取最新 Provider 配置；草稿已保留，请重试。');
        const entries = Object.entries(next.config.providers)
            .filter(([, provider]) => sameId(provider.recordId, draft.provider.recordId));
        if (entries.length > 1)
            throw new Error('服务器存在重复 Provider UUID，无法安全合并。');
        const latest = entries.length ? { providerId: entries[0][0], provider: copy(entries[0][1]) } : null;
        const result = rebaseProviderEdit(base, latest, incoming, {});
        draft.rebase = { base: copy(base), latest, incoming: copy(incoming), choices: {}, fields: result.fields };
        draft.dirty = true;
        deletePending = null;
        adopt(next);
    }
    async function mutate(action, payload, draft) {
        if (busy || disposed)
            return false;
        busy = true;
        ++request;
        error = '';
        info = '正在保存…';
        container.querySelectorAll('input,button,select,textarea')
            .forEach((control) => { control.disabled = true; });
        try {
            const result = await call(action, payload);
            const next = result?.config && result?.mode ? result : await call('get');
            if (disposed)
                return false;
            adopt(next);
            info = '已保存';
            try {
                options.onChanged?.();
            }
            catch { /* A host callback cannot undo a committed edit. */ }
            return true;
        }
        catch (failure) {
            if (!disposed) {
                error = cleanMessage(failure);
                info = '';
                if (draft && failure?.conflicts?.length) {
                    try {
                        await prepareRebase(draft, payload.base, action === 'delete' ? null : payload.draft);
                    }
                    catch (refreshFailure) {
                        error += `\n${cleanMessage(refreshFailure)}`;
                    }
                }
            }
            return false;
        }
        finally {
            busy = false;
            if (!disposed)
                render();
        }
    }
    /**
     * Mapping edits update one card, not the page. The provider list, scroll position and the
     * element that received the change all survive, so a dropdown change cannot shift the view.
     */
    async function mutateMapping(action, payload, source, settings) {
        if (busy || disposed) {
            // A change rejected while another save is in flight must not leave an unsaved value visible.
            if (source instanceof HTMLSelectElement && source.dataset.committed !== undefined)
                source.value = source.dataset.committed;
            return false;
        }
        busy = true;
        ++request;
        error = '';
        info = '';
        const committed = source instanceof HTMLSelectElement ? source.dataset.committed : undefined;
        if (source)
            source.disabled = true;
        try {
            const result = await call(action, payload);
            const next = result?.config && result?.mode ? result : await call('get');
            if (disposed)
                return false;
            adopt(next, false);
            info = '已保存';
            if (source instanceof HTMLSelectElement)
                source.dataset.committed = source.value;
            if (settings?.structural)
                refreshRoutingCard();
            updateFeedback();
            try {
                options.onChanged?.();
            }
            catch { /* A host callback cannot undo a committed edit. */ }
            return true;
        }
        catch (failure) {
            if (!disposed) {
                error = cleanMessage(failure);
                info = '';
                if (source instanceof HTMLSelectElement && committed !== undefined)
                    source.value = committed;
                updateFeedback();
            }
            return false;
        }
        finally {
            busy = false;
            if (!disposed && source)
                source.disabled = false;
        }
    }
    function uuid() {
        const crypto = document.defaultView?.crypto || globalThis.crypto;
        if (!crypto?.randomUUID)
            throw new Error('当前环境缺少安全 UUID 支持，无法创建记录。');
        return crypto.randomUUID();
    }
    function newModel(id = '', name) {
        return { recordId: uuid(), id, ...(name ? { name } : {}), nativeRoles: [], reasoningEfforts: false };
    }
    function positiveNumber(value) {
        return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
    }
    /** Compact count for the discovery list, e.g. 200000 -> 200k and 8192 -> 8.2k. */
    function tokenCount(value) {
        if (value < 1000)
            return String(value);
        const thousands = value / 1000;
        return `${Number.isInteger(thousands) ? thousands : Number(thousands.toFixed(1))}k`;
    }
    /** Why a discovered model would be pre-filled, shown next to its checkbox. */
    function discoverySummary(entry) {
        return [
            entry.contextWindow === undefined ? '' : `${tokenCount(entry.contextWindow)} 上下文`,
            entry.maxOutputTokens === undefined ? '' : `${tokenCount(entry.maxOutputTokens)} 输出`,
            entry.supportsVision ? '图像' : '',
            entry.supportsThinking ? '推理' : '',
        ].filter(Boolean).join(' · ');
    }
    /** Copy catalog metadata into fields the record does not declare; an explicit user value always wins. */
    function prefillFromCatalog(model, entry) {
        if (!model.name && entry.name)
            model.name = entry.name;
        if (model.contextWindow === undefined && entry.contextWindow !== undefined)
            model.contextWindow = entry.contextWindow;
        if (model.maxTokens === undefined && entry.maxOutputTokens !== undefined)
            model.maxTokens = entry.maxOutputTokens;
        // The schema only distinguishes text and image input; other modalities have no field to hold them.
        if (model.input === undefined)
            model.input = entry.supportsVision ? ['text', 'image'] : ['text'];
        if (model.supportsThinking === undefined && entry.supportsThinking !== undefined)
            model.supportsThinking = entry.supportsThinking;
        // reasoningEfforts stays at its schema default: the catalog advertises that reasoning exists, not the
        // selector keys or their literal wire values, so a key such as low/high is never invented here.
    }
    function setActive(next) {
        active = next;
        pending = undefined;
        deletePending = null;
        discovered = [];
        discoveryOwner = '';
        error = '';
        render();
    }
    function switchTo(next) {
        if (next === active)
            return;
        if (active && draftFor(active)?.dirty) {
            pending = next;
            render();
        }
        else
            setActive(next);
    }
    function addProvider() {
        if (active && draftFor(active)?.dirty) {
            pending = '__new__';
            render();
            return;
        }
        try {
            const id = uuid();
            let index = 1;
            while (Object.prototype.hasOwnProperty.call(state?.config?.providers || {}, `provider-${index}`))
                index++;
            drafts.set(id, { providerId: `provider-${index}`, provider: { recordId: id,
                    baseURL: '', api: 'openai-completions', models: [] }, base: null, dirty: true, apiKey: '', removeKey: false,
                headers: [], headerPatch: {}, clearHeaders: false, jsonErrors: {}, jsonDrafts: {} });
            setActive(id);
        }
        catch (failure) {
            error = cleanMessage(failure);
            render();
        }
    }
    function finishSwitch(next) { if (next === '__new__') {
        active = null;
        addProvider();
    }
    else
        setActive(next); }
    function validate(draft) {
        const problems = Object.values(draft.jsonErrors);
        if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(draft.providerId) || ['__proto__', 'constructor', 'prototype'].includes(draft.providerId))
            problems.push('Provider ID 只能使用字母、数字、点、下划线和连字符。');
        const other = state?.config?.providers[draft.providerId];
        if (other && other.recordId !== draft.provider.recordId)
            problems.push('该 Provider ID 已被另一记录使用。');
        try {
            const url = new URL(draft.provider.baseURL);
            if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password
                || [...url.searchParams.keys()].some((key) => /key|token|secret|signature/i.test(key)))
                throw new Error();
        }
        catch {
            problems.push('请输入有效且不含密钥的 HTTP(S) Base URL。');
        }
        if (draft.provider.apiKeyEnv && !/^[A-Za-z_][A-Za-z0-9_]*$/.test(draft.provider.apiKeyEnv))
            problems.push('环境变量名称无效。');
        function numbers(value, label) {
            for (const field of ['contextWindow', 'maxTokens', 'timeout'])
                if (value[field] !== undefined
                    && (!Number.isSafeInteger(value[field]) || Number(value[field]) < 1))
                    problems.push(`${label}的 ${field} 必须为正整数。`);
            if (value.maxRetries !== undefined && (!Number.isSafeInteger(value.maxRetries)
                || Number(value.maxRetries) < 0 || Number(value.maxRetries) > 5))
                problems.push(`${label}的 maxRetries 必须为 0..5 的整数。`);
        }
        numbers(draft.provider, 'Provider');
        draft.provider.models.forEach((model, index) => {
            const name = `模型 ${index + 1}`;
            if (!model.id || model.id !== model.id.trim() || /[\u0000-\u001f\u007f]/.test(model.id))
                problems.push(`${name}需要有效的上游 Model ID。`);
            numbers(model, name);
            const efforts = model.reasoningEfforts;
            if (efforts)
                for (const [effort, wire] of Object.entries(efforts)) {
                    if (!/^[a-z0-9][a-z0-9_-]{0,31}$/.test(effort))
                        problems.push(`${name}的档位名「${effort}」无效：只能使用小写字母、数字、- 或 _。`);
                    if (wire !== null && typeof wire !== 'string')
                        problems.push(`${name}的 ${effort} 需要字符串 wire 值（留空表示不发送）。`);
                }
            if (model.defaultReasoningEffort && (!efforts || !own(efforts, model.defaultReasoningEffort)))
                problems.push(`${name}的默认 effort 已不可用，请选择有效档位。`);
        });
        for (const header of draft.headers)
            if ((header.name || header.value) &&
                (!/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(header.name) || ['__proto__', 'constructor', 'prototype'].includes(header.name)))
                problems.push('请求头名称无效。');
        for (const [name, value] of Object.entries(draft.headerPatch)) {
            if (!/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(name) || ['__proto__', 'constructor', 'prototype'].includes(name))
                problems.push('请求头名称无效。');
            if (/[\r\n]/.test(value))
                problems.push('请求头值不能包含换行。');
        }
        function inspect(value) {
            if (!value || typeof value !== 'object')
                return;
            for (const [key, item] of Object.entries(value)) {
                if (secretField.test(key) || /fallback/i.test(key))
                    problems.push('配置中包含秘密字段或已移除的备用链，请改用独立凭据表单。');
                inspect(item);
            }
        }
        inspect(draft.provider);
        return [...new Set(problems)];
    }
    async function save(draft) {
        if (draft.rebase) {
            error = '请先明确选择冲突字段，或暂不处理。';
            render();
            return false;
        }
        const problems = validate(draft);
        if (problems.length) {
            error = problems.join('\n');
            render();
            return false;
        }
        const credentials = {};
        if (draft.removeKey)
            credentials.apiKey = null;
        else if (draft.apiKey)
            credentials.apiKey = draft.apiKey;
        if (draft.clearHeaders)
            credentials.headers = null;
        else if (Object.keys(draft.headerPatch).length)
            credentials.headers = copy(draft.headerPatch);
        const payload = { base: draft.base ? copy(draft.base) : null,
            draft: { providerId: draft.providerId, provider: copy(draft.provider) },
            ...(Object.keys(credentials).length ? { credentials, credentialRevision: draft.credentialRevision } : {}) };
        const success = await mutate('save', payload, draft);
        if (success) {
            drafts.delete(draft.provider.recordId);
            error = '';
            render();
        }
        return success;
    }
    function optionalText(draft, object, key, value) {
        if (value === '')
            delete object[key];
        else
            object[key] = value;
        mark(draft);
    }
    function advanced(parent, draft, object, prefix) {
        const details = element('details'), summary = element('summary', '高级：超时、同模型重试与额外请求参数');
        details.append(summary);
        details.dataset.section = `${String(object.recordId)}-advanced`;
        const grid = element('div', undefined, 'pm-grid');
        details.append(grid);
        for (const [key, label] of [['timeout', '超时（毫秒）'], ['maxRetries', '同模型重试次数（0..5）']]) {
            if (key !== 'maxRetries' && object[key] !== undefined && typeof object[key] !== 'number') {
                details.append(element('p', `${label}已有扩展配置，未修改时会完整保留。`, 'pm-muted'));
                continue;
            }
            const control = input(grid, label, `${prefix}-${key}`, object[key], (value) => {
                if (value === '')
                    delete object[key];
                else
                    object[key] = Number(value);
                mark(draft);
            }, 'number');
            control.min = key === 'maxRetries' ? '0' : '1';
            control.step = '1';
            if (key === 'maxRetries')
                control.max = '5';
        }
        const wrapper = element('label', undefined, 'pm-field');
        wrapper.append(element('span', '额外请求参数 extraBody（JSON 对象）'));
        const area = element('textarea');
        area.dataset.field = `${prefix}-extraBody`;
        area.name = `${prefix}-extraBody`;
        const jsonKey = `${String(object.recordId)}-extraBody`;
        area.value = draft.jsonDrafts[jsonKey] ?? (object.extraBody === undefined ? '' : JSON.stringify(object.extraBody, null, 2));
        area.addEventListener('input', () => {
            mark(draft);
            draft.jsonDrafts[jsonKey] = area.value;
            delete draft.jsonErrors[jsonKey];
            if (!area.value.trim()) {
                delete object.extraBody;
                return;
            }
            try {
                const parsed = JSON.parse(area.value);
                if (!parsed || Array.isArray(parsed) || typeof parsed !== 'object')
                    throw new Error();
                object.extraBody = parsed;
            }
            catch {
                draft.jsonErrors[jsonKey] = 'extraBody 必须为有效 JSON 对象。';
            }
        });
        wrapper.append(area);
        details.append(wrapper);
        parent.append(details);
    }
    function modelForm(parent, draft, model, index) {
        const section = element('section', undefined, 'pm-model'), prefix = `model-${index}`;
        section.dataset.modelRecordId = model.recordId;
        const heading = element('div', undefined, 'pm-actions');
        heading.append(element('h4', `模型 ${index + 1}`), button('删除此模型', `remove-model-${index}`, () => {
            delete draft.jsonErrors[`${model.recordId}-extraBody`];
            delete draft.jsonDrafts[`${model.recordId}-extraBody`];
            draft.provider.models.splice(index, 1);
            mark(draft);
            render();
        }));
        section.append(heading);
        const grid = element('div', undefined, 'pm-grid');
        section.append(grid);
        input(grid, '上游 Model ID（允许重复）', `${prefix}-id`, model.id, (value) => { model.id = value; mark(draft); });
        input(grid, '模型显示名称', `${prefix}-name`, model.name, (value) => optionalText(draft, model, 'name', value));
        for (const [key, label] of [['contextWindow', '上下文窗口'], ['maxTokens', '最大输出 Tokens']]) {
            const control = input(grid, label, `${prefix}-${key}`, model[key], (value) => {
                if (value === '')
                    delete model[key];
                else
                    model[key] = Number(value);
                mark(draft);
            }, 'number');
            control.min = '1';
            control.step = '1';
        }
        check(section, '启用模型', `${prefix}-enabled`, model.enabled !== false, (value) => { model.enabled = value; mark(draft); });
        const capabilities = element('div');
        capabilities.append(element('p', '输入能力与角色（新增模型默认不加入角色列表）', 'pm-muted'));
        for (const item of ['text', 'image'])
            check(capabilities, item === 'text' ? '文本输入' : '图片输入', `${prefix}-input-${item}`, (model.input || ['text']).includes(item), (value) => {
                const entries = new Set(model.input || ['text']);
                if (value)
                    entries.add(item);
                else
                    entries.delete(item);
                model.input = [...entries];
                mark(draft);
            });
        for (const item of ['orchestrator', 'executor'])
            check(capabilities, item === 'orchestrator' ? 'Orchestrator' : 'Executor', `${prefix}-role-${item}`, (model.nativeRoles || []).includes(item), (value) => {
                const roles = new Set(model.nativeRoles || []);
                if (value)
                    roles.add(item);
                else
                    roles.delete(item);
                model.nativeRoles = [...roles];
                mark(draft);
            });
        section.append(capabilities);
        // Reasoning mapping is free-form, like DSH: any number of selector keys, each with its own
        // upstream value. Presets only prefill the common names; nothing is fixed.
        const efforts = element('div', undefined, 'pm-card');
        efforts.dataset.section = `${model.recordId}-efforts`;
        efforts.append(element('h4', '思考档位映射'), element('p', '键是选择器里的档位名，值是发给上游的 reasoning effort；值留空表示不发送该参数。', 'pm-muted'));
        const mapping = model.reasoningEfforts
            ? { ...model.reasoningEfforts } : {};
        const effortError = `${model.recordId}-efforts`;
        const applyMapping = () => {
            model.reasoningEfforts = Object.keys(mapping).length ? { ...mapping } : false;
            if (!model.reasoningEfforts || !own(mapping, String(model.defaultReasoningEffort)))
                delete model.defaultReasoningEffort;
            mark(draft);
        };
        const renameKey = (from, to) => {
            if (!/^[a-z0-9][a-z0-9_-]{0,31}$/.test(to) || (to !== from && own(mapping, to)))
                return false;
            const entries = Object.entries(mapping).map(([key, value]) => [key === from ? to : key, value]);
            for (const key of Object.keys(mapping))
                delete mapping[key];
            for (const [key, value] of entries)
                mapping[key] = value;
            if (model.defaultReasoningEffort === from)
                model.defaultReasoningEffort = to;
            return true;
        };
        Object.entries(mapping).forEach(([key, wire], rowIndex) => {
            const row = element('div', undefined, 'pm-effort-row');
            const keyField = input(row, '档位名', `${prefix}-effort-key-${rowIndex}`, key, () => { });
            keyField.addEventListener('change', () => {
                if (renameKey(key, keyField.value.trim())) {
                    delete draft.jsonErrors[effortError];
                    applyMapping();
                    render();
                }
                else {
                    draft.jsonErrors[effortError] = `档位名「${keyField.value.trim() || '空'}」无效或重复：只能使用小写字母、数字、- 或 _。`;
                    render();
                }
            });
            const wireField = input(row, '上游值', `${prefix}-effort-wire-${rowIndex}`, wire ?? '', (value) => {
                mapping[key] = value.trim() === '' ? null : value;
                applyMapping();
            });
            wireField.placeholder = '留空＝不发送该参数';
            row.append(button('删除', `${prefix}-remove-effort-${rowIndex}`, () => { delete mapping[key]; applyMapping(); render(); }));
            efforts.append(row);
        });
        if (draft.jsonErrors[effortError])
            notice(efforts, draft.jsonErrors[effortError], true);
        const addRow = element('div', undefined, 'pm-effort-row');
        const newKey = input(addRow, '新档位名', `${prefix}-new-effort-key`, '', () => { });
        newKey.placeholder = '例如 fast、deep、custom';
        const newWire = input(addRow, '上游值', `${prefix}-new-effort-wire`, '', () => { });
        newWire.placeholder = '留空＝不发送该参数';
        addRow.append(button('添加映射', `add-effort-${index}`, () => {
            const key = newKey.value.trim(), wire = newWire.value.trim();
            if (!/^[a-z0-9][a-z0-9_-]{0,31}$/.test(key) || own(mapping, key)) {
                draft.jsonErrors[effortError] = `档位名「${key || '空'}」无效或重复：只能使用小写字母、数字、- 或 _。`;
                render();
                return;
            }
            delete draft.jsonErrors[effortError];
            mapping[key] = wire === '' ? null : wire;
            applyMapping();
            render();
        }));
        efforts.append(addRow);
        const presets = element('div', undefined, 'pm-chips');
        presets.append(element('span', '预设：', 'pm-muted'));
        for (const preset of EFFORTS) {
            if (own(mapping, preset))
                continue;
            presets.append(button(preset, `preset-effort-${preset}-${index}`, () => {
                mapping[preset] = preset === 'off' ? null : preset;
                applyMapping();
                render();
            }));
        }
        efforts.append(presets);
        select(efforts, '新会话默认 effort', `${prefix}-default-effort`, model.defaultReasoningEffort || '', [{ value: '', label: '无默认值 / 无思考档位' },
            ...Object.keys(mapping).map((key) => ({ value: key, label: key }))], (value) => {
            if (value)
                model.defaultReasoningEffort = value;
            else
                delete model.defaultReasoningEffort;
            mark(draft);
        });
        section.append(efforts);
        advanced(section, draft, model, prefix);
        parent.append(section);
    }
    function credentialForm(parent, draft) {
        const saved = state?.credentials?.[draft.provider.recordId];
        const key = input(parent, `API Key（${saved?.hasSavedApiKey ? '已保存' : '未保存'}；只写，留空保留）`, 'provider-api-key', draft.apiKey, (value) => { draft.apiKey = value; draft.removeKey = false; mark(draft); }, 'password');
        key.placeholder = saved?.hasSavedApiKey ? '已保存；不会回显现有密钥' : '留空时使用环境变量';
        check(parent, '删除已保存 API Key，恢复环境变量认证', 'provider-remove-key', draft.removeKey, (value) => { draft.removeKey = value; if (value)
            draft.apiKey = ''; mark(draft); render(); });
        const details = element('details');
        details.dataset.section = `${draft.provider.recordId}-headers`;
        details.append(element('summary', '私密请求头（独立加密保存）'), element('p', '已有值不回显。只提交改动；编辑已有请求头后留空会删除该项。', 'pm-muted'));
        check(details, '清空全部已保存请求头', 'provider-clear-headers', draft.clearHeaders, (value) => { draft.clearHeaders = value; mark(draft); });
        draft.headers.forEach((header, index) => {
            const row = element('div', undefined, 'pm-header');
            const name = input(row, '请求头名称', `header-${index}-name`, header.name, (value) => {
                if (header.name)
                    delete draft.headerPatch[header.name];
                header.name = value;
                if (header.name && header.value)
                    draft.headerPatch[header.name] = header.value;
                mark(draft);
            });
            name.readOnly = header.existing;
            const value = input(row, header.existing ? '新值（已保存，留空保留至编辑）' : '请求头值', `header-${index}-value`, header.value, (text) => { header.value = text; if (header.name)
                draft.headerPatch[header.name] = text; mark(draft); }, 'password');
            value.placeholder = header.existing ? '已有值已隐藏' : '';
            row.append(button('删除', `remove-header-${index}`, () => {
                if (header.existing)
                    draft.headerPatch[header.name] = '';
                else
                    delete draft.headerPatch[header.name];
                draft.headers.splice(index, 1);
                mark(draft);
                render();
            }));
            details.append(row);
        });
        details.append(button('添加私密请求头', 'add-header', () => { draft.headers.push({ name: '', value: '', existing: false }); mark(draft); render(); }));
        parent.append(details);
    }
    function discovery(parent, draft) {
        const section = element('details');
        section.dataset.section = `${draft.provider.recordId}-discovery`;
        section.append(element('summary', '从 API 获取模型目录'));
        section.append(button('获取目录', 'discover-models', async () => {
            try {
                busy = true;
                error = '';
                const result = await call('discover', { ...(draft.base ? { providerRecordId: draft.provider.recordId } : {}),
                    api: draft.provider.api, baseURL: draft.provider.baseURL,
                    ...(draft.apiKey ? { apiKey: draft.apiKey } : {}), ...(draft.provider.apiKeyEnv ? { apiKeyEnv: draft.provider.apiKeyEnv } : {}) });
                if (disposed)
                    return;
                const entries = Array.isArray(result?.models)
                    ? result.models.filter((item) => item && typeof item.id === 'string') : [];
                discovered = [...new Map(entries.map((item) => [item.id, {
                            id: item.id,
                            ...(typeof item.name === 'string' && item.name ? { name: item.name } : {}),
                            ...(positiveNumber(item.contextWindow) ? { contextWindow: item.contextWindow } : {}),
                            ...(positiveNumber(item.maxOutputTokens) ? { maxOutputTokens: item.maxOutputTokens } : {}),
                            ...(typeof item.supportsVision === 'boolean' ? { supportsVision: item.supportsVision } : {}),
                            ...(typeof item.supportsThinking === 'boolean' ? { supportsThinking: item.supportsThinking } : {}),
                        }])).values()];
                discoveryOwner = draft.provider.recordId;
                discoverySearch = '';
                discoverySelected = new Set(draft.provider.models.map((model) => model.id));
            }
            catch (failure) {
                error = cleanMessage(failure);
            }
            finally {
                busy = false;
                if (!disposed)
                    render();
            }
        }));
        if (discoveryOwner === draft.provider.recordId) {
            section.open = true;
            section.append(element('p', '已配置模型默认勾选；目录未返回的手工模型会保留。目录中的上下文窗口、输出上限、图像与推理能力会预填到新模型（已有字段不覆盖），思考档位不会自动猜测。应用到草稿后仍需保存此卡片。', 'pm-muted'));
            const list = element('div');
            function results() {
                list.replaceChildren();
                for (const model of discovered.filter((item) => `${item.id} ${item.name || ''}`.toLowerCase().includes(discoverySearch.toLowerCase()))) {
                    const summary = discoverySummary(model);
                    check(list, `${model.name || model.id} · ${model.id}${summary ? `（${summary}）` : ''}`, `discover-${model.id}`, discoverySelected.has(model.id), (value) => { if (value)
                        discoverySelected.add(model.id);
                    else
                        discoverySelected.delete(model.id); });
                }
                if (!list.childElementCount)
                    list.append(element('p', '没有匹配的模型。', 'pm-muted'));
            }
            input(section, '搜索目录', 'discover-search', discoverySearch, (value) => { discoverySearch = value; results(); });
            results();
            section.append(list);
            section.append(button('应用勾选到卡片草稿', 'apply-discovery', () => {
                try {
                    const returned = new Set(discovered.map((model) => model.id));
                    draft.provider.models = draft.provider.models.filter((model) => !returned.has(model.id) || discoverySelected.has(model.id));
                    for (const entry of discovered) {
                        if (!discoverySelected.has(entry.id))
                            continue;
                        const existing = draft.provider.models.filter((model) => model.id === entry.id);
                        if (existing.length) {
                            existing.forEach((model) => prefillFromCatalog(model, entry));
                            continue;
                        }
                        const created = newModel(entry.id, entry.name);
                        prefillFromCatalog(created, entry);
                        draft.provider.models.push(created);
                    }
                    mark(draft);
                    discoveryOwner = '';
                    render();
                }
                catch (failure) {
                    error = cleanMessage(failure);
                    render();
                }
            }));
        }
        parent.append(section);
    }
    async function resolveRebase(draft) {
        const rebase = draft.rebase;
        if (!rebase || busy)
            return;
        const result = rebaseProviderEdit(rebase.base, rebase.latest, rebase.incoming, rebase.choices);
        rebase.fields = result.fields;
        if (result.fields.some((field) => !rebase.choices[field.id])) {
            error = '请为每个冲突字段明确选择本地或服务器版本。';
            render();
            return;
        }
        if (!result.value) {
            // Adopting a server deletion needs no write; deleting an edited live record still uses CAS.
            if (rebase.latest && !await mutate('delete', { base: copy(rebase.latest) }, draft))
                return;
            drafts.delete(draft.provider.recordId);
            active = null;
            pending = undefined;
            error = '';
            info = '已采用删除';
            render();
            return;
        }
        draft.base = copy(rebase.latest);
        draft.providerId = result.value.providerId;
        draft.provider = result.value.provider;
        draft.jsonDrafts = {};
        draft.jsonErrors = {};
        delete draft.rebase;
        // Keep the original credential CAS revision and every secret draft until a successful save.
        await save(draft);
    }
    function conflictForm(parent, draft) {
        const rebase = draft.rebase;
        if (!rebase)
            return;
        const prompt = notice(parent, rebase.deferred ? '冲突尚未处理；卡片和秘密草稿已保留。' :
            '已读取最新卡片并按 UUID 合并无冲突字段。请逐项决定冲突字段；选择完成前不会写入。', true);
        prompt.dataset.conflictPrompt = '';
        if (rebase.deferred) {
            prompt.append(button('继续处理冲突', 'resume-conflicts', () => { rebase.deferred = false; render(); }));
            return;
        }
        if (!rebase.fields.length)
            prompt.append(element('p', '最新版本已无冲突，可按最新 base 重试保存。'));
        rebase.fields.forEach((field, index) => {
            const row = element('section', undefined, 'pm-preview');
            row.dataset.conflictPath = field.path;
            row.append(element('h4', field.path), element('p', field.kind === 'delete/edit' ?
                '删除与编辑冲突：必须明确决定保留（恢复）记录或采用删除。' : '只选择此冲突字段；服务器的其他修改会保留。', 'pm-muted'));
            const values = element('details');
            values.append(element('summary', '比较此字段'));
            values.append(element('pre', `本地：${field.localDeleted ? '（已删除）' : cleanMessage(JSON.stringify(field.local, null, 2))}\n服务器：${field.serverDeleted ? '（已删除）' : cleanMessage(JSON.stringify(field.server, null, 2))}`));
            row.append(values);
            const local = button(field.localDeleted ? '采用本地删除' : field.serverDeleted ? '恢复本地记录' : '保留本地', `conflict-local-${index}`, () => {
                rebase.choices[field.id] = 'local';
                rebase.fields = rebaseProviderEdit(rebase.base, rebase.latest, rebase.incoming, rebase.choices).fields;
                render();
            });
            const server = button(field.serverDeleted ? '采用服务器删除' : field.localDeleted ? '保留服务器记录' : '采用服务器', `conflict-server-${index}`, () => {
                rebase.choices[field.id] = 'server';
                rebase.fields = rebaseProviderEdit(rebase.base, rebase.latest, rebase.incoming, rebase.choices).fields;
                render();
            });
            local.setAttribute('aria-pressed', String(rebase.choices[field.id] === 'local'));
            server.setAttribute('aria-pressed', String(rebase.choices[field.id] === 'server'));
            row.append(local, server);
            prompt.append(row);
        });
        const retry = button('按选择重试保存', 'retry-conflicts', () => resolveRebase(draft), true);
        retry.disabled = busy || rebase.fields.some((field) => !rebase.choices[field.id]);
        prompt.append(retry, button('暂不处理', 'defer-conflicts', () => { rebase.deferred = true; error = ''; info = '草稿已保留'; render(); }));
    }
    function providerForm(parent, draft) {
        const card = element('section', undefined, 'pm-card');
        card.dataset.providerRecordId = draft.provider.recordId;
        const badge = element('p', draft.dirty ? '有未保存修改' : '已保存', 'pm-muted');
        badge.dataset.draftStatus = '';
        card.append(badge);
        conflictForm(card, draft);
        if (pending !== undefined) {
            const prompt = notice(card, '当前卡片有未保存修改。请选择保存、放弃，或留在此卡片。', true);
            prompt.dataset.dirtyPrompt = '';
            const next = pending;
            prompt.append(button('保存并切换', 'dirty-save', async () => { if (await save(draft))
                finishSwitch(next); }), button('放弃并切换', 'dirty-discard', () => { drafts.delete(draft.provider.recordId); finishSwitch(next); }), button('留在此卡片', 'dirty-stay', () => { pending = undefined; render(); }));
        }
        const form = element('form');
        form.noValidate = true;
        form.addEventListener('submit', (event) => { event.preventDefault(); if (!busy)
            void save(draft); });
        const grid = element('div', undefined, 'pm-grid');
        form.append(grid);
        input(grid, 'Provider ID', 'provider-id', draft.providerId, (value) => { draft.providerId = value; mark(draft); });
        input(grid, '显示名称', 'provider-display-name', draft.provider.displayName, (value) => optionalText(draft, draft.provider, 'displayName', value));
        input(grid, 'Base URL', 'provider-base-url', draft.provider.baseURL, (value) => { draft.provider.baseURL = value; mark(draft); }, 'url');
        select(grid, 'API 协议', 'provider-api', draft.provider.api, APIS.map((api) => ({ value: api, label: api })), (value) => { draft.provider.api = value; mark(draft); });
        input(grid, 'API Key 环境变量名称', 'provider-api-key-env', draft.provider.apiKeyEnv, (value) => optionalText(draft, draft.provider, 'apiKeyEnv', value));
        check(form, '启用 Provider', 'provider-enabled', draft.provider.enabled !== false, (value) => { draft.provider.enabled = value; mark(draft); });
        credentialForm(form, draft);
        advanced(form, draft, draft.provider, 'provider');
        discovery(form, draft);
        form.append(element('h3', '模型记录'));
        if (!draft.provider.models.length)
            form.append(element('p', '尚无模型。请手工添加或从目录勾选；新模型不会自动取得角色资格。', 'pm-muted'));
        draft.provider.models.forEach((model, index) => modelForm(form, draft, model, index));
        form.append(button('添加模型', 'add-model', () => {
            try {
                draft.provider.models.push(newModel());
                mark(draft);
                render();
            }
            catch (failure) {
                error = cleanMessage(failure);
                render();
            }
        }));
        const actions = element('div', undefined, 'pm-actions');
        actions.append(button('保存此 Provider', 'save-provider', () => save(draft), true), button('取消此卡片修改', 'cancel-provider', () => {
            drafts.delete(draft.provider.recordId);
            pending = undefined;
            if (!draft.base)
                active = null;
            render();
        }), button('导出此 Provider', 'export-provider', () => exportConfig(draft.provider.recordId)));
        form.append(actions);
        if (draft.rebase)
            form.querySelectorAll('input,button,select,textarea')
                .forEach((control) => { if (control.dataset.action !== 'cancel-provider')
                control.disabled = true; });
        card.append(form);
        if (deletePending === draft.provider.recordId) {
            const confirmation = notice(card, '删除此 Provider 将同时删除模型和已保存凭据。旧会话的后续调用需要重新选择；此卡片未保存的草稿也会放弃。', true);
            confirmation.append(button('确认删除 Provider', 'confirm-delete-provider', async () => {
                if (await mutate('delete', { base: copy(draft.base) }, draft)) {
                    drafts.delete(draft.provider.recordId);
                    active = null;
                    deletePending = null;
                    render();
                }
            }), button('保留 Provider', 'cancel-delete-provider', () => { deletePending = null; render(); }));
        }
        parent.append(card);
    }
    function targetValue(target) {
        return JSON.stringify(typeof target === 'string' ? target : {
            kind: 'model', providerRecordId: target.providerRecordId.toLowerCase(), modelRecordId: target.modelRecordId.toLowerCase(),
            ...(target.effort === undefined ? {} : { effort: target.effort }),
        });
    }
    function targetOptions(allowDefault, current) {
        const entries = [...(allowDefault ? [{ value: JSON.stringify('default'), label: 'default · 跟随全局默认' }] : []),
            { value: JSON.stringify('origin'), label: 'origin · 保留原生调用' }];
        for (const [providerId, provider] of Object.entries(state?.config?.providers || {}))
            for (const model of provider.models) {
                const efforts = model.reasoningEfforts ? Object.keys(model.reasoningEfforts) : [];
                for (const effort of efforts.length ? efforts : [undefined]) {
                    const target = { kind: 'model', providerRecordId: provider.recordId, modelRecordId: model.recordId,
                        ...(effort === undefined ? {} : { effort }) };
                    entries.push({ value: targetValue(target), label: `${provider.displayName || providerId} / ${model.name || model.id} · ${model.id} #${model.recordId.slice(0, 8)}${effort ? ` / ${effort}` : ''}`,
                        disabled: provider.enabled === false || model.enabled === false });
                }
            }
        const selected = targetValue(current);
        if (!entries.some((entry) => entry.value === selected))
            entries.push({ value: selected, label: '失效目标（保留原引用；请选择替代目标）' });
        return entries;
    }
    function routing(parent, existing) {
        const config = state?.config;
        if (!config)
            return;
        const section = existing ?? element('section', undefined, 'pm-card');
        section.replaceChildren();
        section.append(element('h3', '内部辅助生成映射'), element('p', '选择后立即保存。default 动态跟随全局目标；映射不固定到会话镜像中。', 'pm-muted'), element('p', '子代理（子会话）中未匹配到已保存模型的原生请求默认保留原生调用；选择目标后改走该模型，主会话不受影响。', 'pm-muted'));
        const defaultControl = select(section, '全局默认目标', 'default-target', targetValue(config.routing.defaultTarget), targetOptions(false, config.routing.defaultTarget), (value) => {
            void mutateMapping('set-default', { target: JSON.parse(value), revision: state.revision }, defaultControl);
        });
        const descendantTarget = config.routing.descendantNativeTarget ?? 'origin';
        const descendantControl = select(section, '子代理原生请求', 'descendant-native-target', targetValue(descendantTarget), targetOptions(false, descendantTarget), (value) => {
            void mutateMapping('set-descendant-target', { target: JSON.parse(value), revision: state.revision }, descendantControl);
        });
        for (const rule of config.routing.rules) {
            const row = element('div', undefined, 'pm-rule');
            row.append(element('span', rule.sourceModel));
            const ruleControl = select(row, '此行目标', `rule-${rule.sourceModel}`, targetValue(rule.target), targetOptions(true, rule.target), (value) => {
                void mutateMapping('set-rule', { sourceModel: rule.sourceModel, target: JSON.parse(value), revision: state.revision }, ruleControl);
            });
            const remove = button('删除映射', `delete-rule-${rule.sourceModel}`, () => mutateMapping('delete-rule', { sourceModel: rule.sourceModel, revision: state.revision }, remove, { structural: true }));
            row.append(remove);
            section.append(row);
        }
        routingSection = section;
        if (!existing)
            parent.append(section);
    }
    /** Rule rows change the card's height, so only that card is rebuilt; the rest of the page stays. */
    function refreshRoutingCard() {
        const section = routingSection;
        if (!section || !section.isConnected || !section.parentElement || !state?.config)
            return;
        routing(section.parentElement, section);
    }
    function safeSummary(value, depth = 0) {
        if (depth > 7)
            return '…';
        if (Array.isArray(value))
            return value.map((item) => safeSummary(item, depth + 1)).join('\n');
        if (value && typeof value === 'object')
            return Object.entries(value).filter(([key]) => !secretField.test(key))
                .map(([key, item]) => `${key}: ${safeSummary(item, depth + 1)}`).join('\n');
        return String(value ?? '');
    }
    async function makePreview(kind) {
        if (busy)
            return;
        busy = true;
        error = '';
        try {
            const result = await call(kind === 'migration' ? 'preview-migration' : 'preview-import', kind === 'migration' ? {} : {
                yaml: importYaml, mode: importMode, ...(importScope ? { providerRecordId: importScope } : {}),
            });
            if (disposed)
                return;
            if (typeof result?.token !== 'string' || !result.preview)
                throw new Error('主机未返回有效预览；尚未执行任何导入或迁移。');
            const value = copy(result.preview), config = value.config ? copy(value.config) : undefined;
            preview = { kind, token: result.token, value, config,
                ids: Object.fromEntries(Object.entries(config?.providers || {}).map(([id, provider]) => [provider.recordId, id])) };
        }
        catch (failure) {
            error = cleanMessage(failure);
        }
        finally {
            busy = false;
            if (!disposed)
                render();
        }
    }
    async function exportConfig(providerRecordId) {
        try {
            const result = await call('export', providerRecordId ? { providerRecordId } : {});
            if (typeof result?.yaml !== 'string')
                throw new Error('主机未返回 YAML 导出。');
            exportYaml = result.yaml;
            error = '';
        }
        catch (failure) {
            error = cleanMessage(failure);
        }
        if (!disposed)
            render();
    }
    function previewPanel(parent) {
        if (!preview)
            return;
        const current = preview, section = element('section', undefined, 'pm-preview');
        section.dataset.preview = current.kind;
        section.append(element('h3', current.kind === 'migration' ? '旧配置迁移预览' : '配置导入预览'));
        notice(section, '此预览尚未应用。请检查分组、模型和警告；只有点击下方确认按钮后才写入。', true);
        if (Array.isArray(current.value.warnings) && current.value.warnings.length) {
            const warnings = element('ul');
            current.value.warnings.forEach((warning) => warnings.append(element('li', typeof warning === 'string' ? warning : warning.message || safeSummary(warning))));
            section.append(warnings);
        }
        const extra = Object.fromEntries(Object.entries(current.value).filter(([key]) => !['config', 'warnings', 'secrets'].includes(key)));
        if (Object.keys(extra).length)
            section.append(element('pre', safeSummary(extra)));
        if (current.config)
            for (const [id, provider] of Object.entries(current.config.providers)) {
                const group = element('section', undefined, 'pm-model');
                group.append(element('h4', `${provider.displayName || id} · ${provider.models.length} 个模型`));
                const idInput = input(group, 'Provider ID', `preview-provider-${provider.recordId}-id`, current.ids[provider.recordId], (value) => { current.ids[provider.recordId] = value; });
                idInput.readOnly = current.kind === 'import';
                if (current.kind === 'migration')
                    input(group, 'Provider 显示名称', `preview-provider-${provider.recordId}-name`, provider.displayName, (value) => { if (value)
                        provider.displayName = value;
                    else
                        delete provider.displayName; });
                else
                    group.append(element('p', '导入预览由主机 token 固定；调整后请重新生成预览。', 'pm-muted'));
                for (const model of provider.models) {
                    group.append(element('p', `${model.name || model.id} · ${model.id} · ${model.recordId}`));
                    if (current.kind === 'migration')
                        select(group, '模型所属 Provider', `preview-model-${model.recordId}-provider`, provider.recordId, Object.entries(current.config.providers).map(([providerId, item]) => ({ value: item.recordId, label: item.displayName || providerId })), (value) => {
                            const destination = Object.values(current.config.providers).find((item) => item.recordId === value);
                            if (destination && destination !== provider) {
                                provider.models = provider.models.filter((item) => item.recordId !== model.recordId);
                                destination.models.push(model);
                                render();
                            }
                        });
                }
                section.append(group);
            }
        section.append(button(current.kind === 'migration' ? '确认迁移并保存' : '确认导入并保存', 'confirm-preview', async () => {
            let config;
            if (current.kind === 'migration' && current.config) {
                config = copy(current.config);
                const providers = {};
                for (const provider of Object.values(config.providers)) {
                    const id = current.ids[provider.recordId];
                    if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(id) || ['__proto__', 'constructor', 'prototype'].includes(id) || own(providers, id)) {
                        error = '迁移预览中的 Provider ID 无效或重复。';
                        render();
                        return;
                    }
                    providers[id] = provider;
                }
                config.providers = providers;
            }
            if (await mutate(current.kind === 'migration' ? 'confirm-migration' : 'confirm-import', {
                token: current.token, ...(config ? { config } : {}),
            })) {
                preview = undefined;
                importYaml = '';
                render();
            }
        }, true), button('取消此预览', 'cancel-preview', () => { preview = undefined; render(); }));
        parent.append(section);
    }
    function transfer(parent) {
        const section = element('details');
        section.dataset.section = 'transfer';
        section.append(element('summary', '导入与导出 YAML（不包含已保存密钥）'));
        section.append(button('导出全部配置', 'export-all', () => exportConfig()));
        const label = element('label', undefined, 'pm-field');
        label.append(element('span', '待导入 YAML'));
        const area = element('textarea');
        area.name = 'import-yaml';
        area.dataset.field = 'import-yaml';
        area.value = importYaml;
        area.addEventListener('input', () => { importYaml = area.value; });
        label.append(area);
        section.append(label);
        select(section, '导入模式', 'import-mode', importMode, [{ value: 'merge', label: '合并（按记录 UUID）' },
            { value: 'replace', label: '替换（先在预览中检查删除项）' }], (value) => { importMode = value; });
        select(section, '导入范围', 'import-scope', importScope, [{ value: '', label: '完整配置' },
            ...Object.entries(state?.config?.providers || {}).map(([id, provider]) => ({ value: provider.recordId, label: provider.displayName || id }))], (value) => { importScope = value; });
        section.append(button('生成导入预览', 'preview-import', () => makePreview('import')));
        if (exportYaml !== undefined) {
            const outputLabel = element('label', undefined, 'pm-field');
            outputLabel.append(element('span', '导出 YAML（可复制）'));
            const output = element('textarea');
            output.readOnly = true;
            output.value = exportYaml;
            output.dataset.field = 'export-yaml';
            outputLabel.append(output);
            section.append(outputLabel);
        }
        parent.append(section);
    }
    /** Replacing every node can clamp an ancestor's scroll position; capture it and the focus first. */
    function captureView() {
        const scrollers = [];
        const root = document.scrollingElement;
        if (root && root.scrollTop > 0)
            scrollers.push({ element: root, top: root.scrollTop });
        for (let node = container; node; node = node.parentElement) {
            if (node.scrollTop > 0 || node.scrollHeight > node.clientHeight)
                scrollers.push({ element: node, top: node.scrollTop });
        }
        const snapshot = { scrollers };
        const focused = document.activeElement;
        if (!focused || !container.contains(focused))
            return snapshot;
        if (focused.dataset.field)
            snapshot.field = focused.dataset.field;
        else if (focused.dataset.action)
            snapshot.action = focused.dataset.action;
        else
            return snapshot;
        if (focused instanceof HTMLInputElement || focused instanceof HTMLTextAreaElement)
            snapshot.selection = { start: focused.selectionStart, end: focused.selectionEnd };
        return snapshot;
    }
    function restoreView(snapshot) {
        for (const entry of snapshot.scrollers) {
            try {
                entry.element.scrollTop = entry.top;
            }
            catch { /* detached */ }
        }
        if (!snapshot.field && !snapshot.action)
            return;
        const target = [...container.querySelectorAll('[data-field],[data-action]')].find((element) => snapshot.field ? element.dataset.field === snapshot.field : element.dataset.action === snapshot.action);
        if (!target)
            return;
        try {
            target.focus({ preventScroll: true });
            if (snapshot.selection && (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement))
                target.setSelectionRange(snapshot.selection.start, snapshot.selection.end);
        }
        catch { /* focus is best effort */ }
    }
    function render() {
        if (disposed)
            return;
        const view = captureView();
        try {
            renderBody();
        }
        finally {
            restoreView(view);
        }
    }
    function renderBody() {
        container.querySelectorAll('details[data-section]').forEach((details) => {
            if (details.open)
                openDetails.add(details.dataset.section);
            else
                openDetails.delete(details.dataset.section);
        });
        container.replaceChildren();
        const style = element('style');
        style.textContent = STYLE;
        container.append(style);
        container.append(element('h2', 'Provider 与模型管理'));
        const toolbar = element('div', undefined, 'pm-toolbar');
        toolbar.append(button('重新载入', 'reload', () => reload()), button('刷新原生模型目录', 'refresh', async () => {
            if (await mutate('refresh', {}))
                info = '已保存。模型选择器会在下一次目录刷新时显示改动。';
        }));
        container.append(toolbar);
        const feedback = element('div');
        feedback.dataset.feedback = 'true';
        feedback.setAttribute('aria-live', 'polite');
        container.append(feedback);
        updateFeedback();
        if (!state) {
            container.append(element('p', error ? '配置尚未载入。' : '正在载入配置…'));
            return;
        }
        if (state.error)
            notice(container, state.error, true);
        if (state.status === 'stale')
            notice(container, '当前显示上一版有效配置；请先修复主机报告的配置错误。', true);
        if (state.refresh) {
            const details = element('details');
            details.append(element('summary', '目录刷新状态'), element('pre', safeSummary(state.refresh)));
            container.append(details);
        }
        if (state.diagnostics?.length) {
            const details = element('details');
            details.append(element('summary', `配置诊断（${state.diagnostics.length}）`));
            state.diagnostics.forEach((item) => details.append(element('p', `${item.path ? `${item.path}: ` : ''}${item.message || item.code || '目标不可用'}`)));
            container.append(details);
        }
        if (state.mode === 'legacy') {
            notice(container, '当前仍使用旧配置。先生成迁移预览并检查警告；确认前不会自动迁移。', true);
            container.append(button('生成旧配置迁移预览', 'preview-migration', () => makePreview('migration')));
            previewPanel(container);
            return;
        }
        if (state.canInitialize && state.status === 'missing') {
            notice(container, '尚未创建 provider 配置文件。初始化会创建一份空配置；不会导入旧配置。');
            container.append(button('初始化 Provider 配置', 'initialize', () => mutate('initialize', {}), true));
            return;
        }
        const list = element('div', undefined, 'pm-provider-list');
        const records = new Map(Object.entries(state.config?.providers || {}).map(([id, provider]) => [provider.recordId, { providerId: id, provider }]));
        for (const [id, draft] of drafts)
            if (!records.has(id))
                records.set(id, draft);
        for (const [id, entry] of records) {
            const draft = drafts.get(id), expanded = active === id;
            const item = element('section', undefined, 'pm-provider-item');
            item.dataset.providerRecordId = id;
            item.dataset.expanded = String(expanded);
            const row = element('div', undefined, 'pm-provider-row'), summary = element('div');
            summary.append(element('h3', `${entry.provider.displayName || entry.providerId}${draft?.dirty ? ' · 未保存' : ''}`, 'pm-provider-name'), element('p', `${entry.providerId} · ${entry.provider.api} · ${entry.provider.models.length} 个模型 · ${entry.provider.baseURL || '未设置 Base URL'}`, 'pm-provider-meta'));
            const actions = element('div', undefined, 'pm-provider-actions');
            actions.append(button(expanded ? '收起' : '编辑', `edit-provider-${id}`, () => switchTo(expanded ? null : id)), button('删除', `delete-provider-${id}`, () => { deletePending = id; if (!expanded)
                switchTo(id); render(); }));
            row.append(summary, actions);
            item.append(row);
            if (expanded) {
                const body = element('div', undefined, 'pm-provider-body'), current = draftFor(id);
                if (current)
                    providerForm(body, current);
                item.append(body);
            }
            list.append(item);
        }
        const add = element('div', undefined, 'pm-add-row');
        add.append(button('添加 Provider', 'add-provider', addProvider));
        list.append(add);
        container.append(list);
        routing(container);
        transfer(container);
        previewPanel(container);
        container.querySelectorAll('details[data-section]').forEach((details) => {
            if (openDetails.has(details.dataset.section))
                details.open = true;
        });
    }
    render();
    void reload();
    return { reload, destroy() { disposed = true; ++request; drafts.clear(); preview = undefined; importYaml = ''; exportYaml = undefined; container.remove(); } };
}
if (typeof window !== 'undefined') {
    globalThis.__agyProviderManagerMount = mountProviderManager;
}
//# sourceMappingURL=providerManagerUi.js.map