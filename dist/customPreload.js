"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
/** Electron-only preload bridge for the browser-only provider manager UI. */
const electron_1 = require("electron");
const SETTINGS_ROOT_SELECTOR = '[data-testid="settings-main-scroller"],[role="dialog"][aria-label="Settings"],.settings-modal-container,[data-testid="settings-view"],[data-testid="settings-panel"]';
const NON_SETTINGS_SELECTOR = '#agy-provider-manager-host,button,a,nav,[role="navigation"],[role="tablist"],[role="menu"],[role="listbox"],' +
    'article,[role="article"],pre,code,[data-testid="conversation-view"],[data-testid="autoscroll-viewport"],[role="log"]';
const MODELS_NAV_ACTIVE_SELECTOR = '[data-testid="settings-nav-item-Models"][aria-current="page"]';
const MODELS_CONTENT_MARKER_SELECTOR = '#guidedModelSelection,#models-orchestrator-mode,#models-orchestrator-model,#models-executor-model,[data-testid="orchestrator-mode"],[data-testid="api-keys-section"]';
const PAGE_HEADING_SELECTOR = 'h1,h2,[role="heading"][aria-level="1"],[role="heading"][aria-level="2"]';
const PROVIDER_ACTIONS = new Set([
    'storage:providers-get',
    'storage:providers-initialize',
    'storage:providers-save',
    'storage:providers-delete',
    'storage:providers-set-default',
    'storage:providers-set-descendant-target',
    'storage:providers-set-rule',
    'storage:providers-delete-rule',
    'storage:providers-preview-migration',
    'storage:providers-confirm-migration',
    'storage:providers-discover',
    'storage:providers-export',
    'storage:providers-preview-import',
    'storage:providers-confirm-import',
    'storage:providers-refresh',
]);
const HOST_ID = 'agy-provider-manager-host';
// Antigravity 2.43+ split "Models & Usage" into separate "Models" and "Usage" screens; keep legacy and i18n titles.
const MODELS_HEADING = /^(?:Models(?:\s*(?:&|and)\s*Usage)?|模型|モデル|모델|Modelle|Modèles|Modelos|Modelli|Modellen|Modeller|Modele|Modely|Mallit|Modellar|Mô hình|Модели|Модельдер|Моделі|मॉडल|মডেল|මාදිලි|โมเดล|Mga Model|Model)$/i;
function installProviderManager() {
    let disposed = false;
    let started = false;
    let observer;
    let pendingReconcile;
    let host;
    let mountedInto;
    let controller;
    let uiRefreshAwaitingChange = false;
    let providersChangedListener;
    const eventIpc = electron_1.ipcRenderer;
    function subscribeToProviderChanges() {
        if (providersChangedListener || typeof eventIpc.on !== 'function' || typeof eventIpc.removeListener !== 'function')
            return;
        const listener = () => {
            const current = controller;
            if (!current || !host?.isConnected)
                return;
            void current.reload().catch(() => undefined);
        };
        try {
            eventIpc.on('storage:providers-changed', listener);
            providersChangedListener = listener;
        }
        catch {
            // Optional in browser-only bridges that expose invoke without event subscriptions.
        }
    }
    function unsubscribeFromProviderChanges() {
        const listener = providersChangedListener;
        providersChangedListener = undefined;
        if (!listener || typeof eventIpc.removeListener !== 'function')
            return;
        try {
            eventIpc.removeListener('storage:providers-changed', listener);
        }
        catch {
            // Teardown must complete even when a host event bridge is already gone.
        }
    }
    function isVisible(node) {
        for (let ancestor = node; ancestor; ancestor = ancestor.parentElement) {
            if (ancestor.hidden || ancestor.getAttribute('aria-hidden') === 'true')
                return false;
            const style = window.getComputedStyle(ancestor);
            if (style.display === 'none' || style.visibility === 'hidden')
                return false;
        }
        return true;
    }
    function isSettingsContent(node) {
        if (node.closest(NON_SETTINGS_SELECTOR))
            return false;
        return isVisible(node);
    }
    function settingsRoots() {
        const scrollers = Array.from(document.querySelectorAll('[data-testid="settings-main-scroller"]'))
            .filter((node) => isSettingsContent(node));
        if (scrollers.length)
            return scrollers;
        const explicit = Array.from(document.querySelectorAll(SETTINGS_ROOT_SELECTOR))
            .filter((node) => isSettingsContent(node));
        const settingsRoute = /^\/settings(?:-standalone)?(?:\/|$)/i.test(window.location.pathname) ||
            /^#\/?settings(?:-standalone)?(?:\/|\?|$)/i.test(window.location.hash);
        if (explicit.length)
            return explicit;
        return settingsRoute && document.body ? [document.body] : [];
    }
    function resolveMountFromHeading(root, heading) {
        const title = heading.closest('h1,h2,h3,h4,[role="heading"]') ?? heading;
        // The native title contains an inline refresh toolbar. Mount after the page's
        // content sections instead of appending the manager beside that title.
        for (let content = title.parentElement; content && root.contains(content); content = content.parentElement) {
            const hasFollowingSection = Array.from(content.querySelectorAll('h2,h3,h4,[role="heading"]'))
                .some((node) => !node.contains(heading) && isSettingsContent(node) &&
                Boolean(title.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING));
            if (hasFollowingSection)
                return content;
            if (content === root)
                break;
        }
        const panel = heading.closest('[role="tabpanel"]');
        if (panel && root.contains(panel))
            return panel;
        const section = heading.closest('section');
        if (section && root.contains(section))
            return section;
        const titleContainer = title.parentElement;
        if (!titleContainer || titleContainer === root)
            return root;
        return titleContainer.parentElement && titleContainer.parentElement !== root &&
            root.contains(titleContainer.parentElement)
            ? titleContainer.parentElement : titleContainer;
    }
    function findSettingsMount() {
        const modelsNavActive = Array.from(document.querySelectorAll(MODELS_NAV_ACTIVE_SELECTOR))
            .some((node) => isVisible(node));
        for (const root of settingsRoots()) {
            // 1. Prefer locale-independent Models screen markers (Antigravity 2.43+ split Models / Usage).
            const marker = Array.from(root.querySelectorAll(MODELS_CONTENT_MARKER_SELECTOR))
                .find((node) => isSettingsContent(node));
            if (marker) {
                for (let ancestor = marker.parentElement; ancestor && root.contains(ancestor); ancestor = ancestor.parentElement) {
                    const pageHeading = Array.from(ancestor.querySelectorAll(PAGE_HEADING_SELECTOR))
                        .find((node) => isSettingsContent(node) &&
                        Boolean(node.compareDocumentPosition(marker) & Node.DOCUMENT_POSITION_FOLLOWING));
                    if (pageHeading)
                        return ancestor;
                    if (ancestor === root)
                        break;
                }
                return marker.parentElement && root.contains(marker.parentElement) ? marker.parentElement : root;
            }
            // 2. Match explicit/localized Models heading (handles legacy "Models & Usage" and sidebar-less mobile views).
            const heading = Array.from(root.querySelectorAll('h1,h2,h3,h4,[role="heading"],div,span'))
                .find((node) => node.children.length === 0 && MODELS_HEADING.test(node.textContent?.trim() || '') &&
                isSettingsContent(node));
            if (heading)
                return resolveMountFromHeading(root, heading);
            // 3. Fallback when sidebar confirms the Models screen is active in settings-main-scroller.
            if (modelsNavActive && root.matches('[data-testid="settings-main-scroller"]')) {
                const pageHeading = Array.from(root.querySelectorAll(PAGE_HEADING_SELECTOR))
                    .find((node) => isSettingsContent(node) && !node.closest('[data-testid="models-quota-section"]'));
                if (pageHeading)
                    return resolveMountFromHeading(root, pageHeading);
            }
        }
        return null;
    }
    function serviceInvoke(action, payload) {
        if (!PROVIDER_ACTIONS.has(action))
            return Promise.reject(new Error('Unsupported provider manager action.'));
        return payload === undefined ? electron_1.ipcRenderer.invoke(action) : electron_1.ipcRenderer.invoke(action, payload);
    }
    function removeMountedManager() {
        const current = controller;
        controller = undefined;
        mountedInto = undefined;
        if (current) {
            try {
                current.destroy();
            }
            catch {
                // A detached UI must not prevent preload teardown.
            }
        }
        host?.remove();
        host = undefined;
    }
    function createManagerHost() {
        const element = document.createElement('section');
        element.id = HOST_ID;
        element.setAttribute('aria-label', 'Provider manager');
        Object.assign(element.style, {
            display: 'block', width: '100%', minWidth: '0', boxSizing: 'border-box',
            alignSelf: 'stretch', flex: '0 0 auto', gridColumn: '1 / -1',
        });
        return element;
    }
    function placeManagerHost(target) {
        if (host && (host.parentElement !== target || target.lastElementChild !== host))
            target.append(host);
        mountedInto = target;
    }
    function showMountError(target, message) {
        if (!host)
            host = createManagerHost();
        const notice = document.createElement('p');
        notice.setAttribute('role', 'alert');
        notice.textContent = message;
        host.replaceChildren(notice);
        placeManagerHost(target);
    }
    function mountManager(target) {
        if (controller && host) {
            // Keep the same component instance when the renderer replaces or moves the settings subtree.
            placeManagerHost(target);
            return;
        }
        if (host && host.parentElement === target) {
            placeManagerHost(target);
            return;
        }
        host = createManagerHost();
        placeManagerHost(target);
        const mount = globalThis.__agyProviderManagerMount;
        if (typeof mount !== 'function') {
            showMountError(target, 'Provider manager could not be loaded. Reload the settings page to try again.');
            return;
        }
        const invoke = async (action, payload) => {
            const result = await serviceInvoke(action, payload);
            if (action === 'storage:providers-refresh')
                uiRefreshAwaitingChange = true;
            return result;
        };
        const onChanged = () => {
            if (uiRefreshAwaitingChange) {
                uiRefreshAwaitingChange = false;
                return;
            }
            // The host service owns the native model catalog and handles this refresh request.
            void serviceInvoke('storage:providers-refresh').catch(() => undefined);
        };
        try {
            const mounted = mount(host, invoke, { onChanged });
            if (!mounted || typeof mounted.destroy !== 'function' || typeof mounted.reload !== 'function')
                throw new Error('Provider manager mount hook returned an invalid controller.');
            controller = mounted;
        }
        catch (error) {
            controller = undefined;
            showMountError(target, error && typeof error === 'object' && 'message' in error
                ? String(error.message || 'Provider manager could not be mounted.')
                : 'Provider manager could not be mounted.');
        }
    }
    function reconcile() {
        if (disposed)
            return;
        const target = findSettingsMount();
        if (!target) {
            if (host || controller)
                removeMountedManager();
            return;
        }
        if (controller && host) {
            // Moving the existing host preserves the UI controller and its dirty drafts.
            placeManagerHost(target);
            return;
        }
        if (host && host.parentElement === target && mountedInto === target) {
            placeManagerHost(target);
            return;
        }
        removeMountedManager();
        mountManager(target);
    }
    function scheduleReconcile() {
        if (disposed || pendingReconcile)
            return;
        pendingReconcile = setTimeout(() => {
            pendingReconcile = undefined;
            reconcile();
        }, 80);
    }
    function teardown() {
        if (disposed)
            return;
        disposed = true;
        unsubscribeFromProviderChanges();
        observer?.disconnect();
        observer = undefined;
        if (pendingReconcile)
            clearTimeout(pendingReconcile);
        pendingReconcile = undefined;
        removeMountedManager();
    }
    function start() {
        if (started || disposed)
            return;
        started = true;
        subscribeToProviderChanges();
        reconcile();
        if (document.documentElement && typeof MutationObserver !== 'undefined') {
            observer = new MutationObserver(scheduleReconcile);
            observer.observe(document.documentElement, {
                childList: true,
                subtree: true,
                characterData: true,
                attributes: true,
                attributeFilter: ['hidden', 'aria-hidden', 'aria-current', 'class', 'style', 'data-state'],
            });
        }
        window.addEventListener('pagehide', teardown, { once: true });
    }
    window.addEventListener('pagehide', teardown, { once: true });
    if (document.readyState === 'loading')
        window.addEventListener('DOMContentLoaded', start, { once: true });
    else
        start();
}
if (document.readyState === 'loading')
    window.addEventListener('DOMContentLoaded', installProviderManager, { once: true });
else
    installProviderManager();
//# sourceMappingURL=customPreload.js.map