// API 设置域：薄入口引导（图标刷新、浮窗注册、全局事件与 window.onload 启动）

function refreshIcons(){ if(window.lucide) lucide.createIcons(); }

const pickerFloatingSurfaces = Object.freeze([
    [providerPresetOverlay, document.getElementById('openPresetPickerBtn'), closeProviderPresetPicker],
    [document.getElementById('modelPickerOverlay'), document.getElementById('openPickerBtn'), closeModelPicker],
    [jimengHelpOverlay, document.getElementById('openJimengHelpBtn'), closeJimengHelp],
    [codexHelpOverlay, document.getElementById('openCodexHelpBtn'), closeCodexHelp],
    [geminiCliHelpOverlay, document.getElementById('openGeminiHelpBtn'), closeGeminiCliHelp],
]);
function registerPickerFloatingSurfaces(){
    const dismissal = window.FloatingDismissal;
    if(!dismissal) return;
    pickerFloatingSurfaces.forEach(([overlay, trigger, close]) => {
        if(!overlay || !trigger) return;
        dismissal.register(overlay, {
            kind: 'modal',
            content: '[data-floating-content]',
            trigger,
            close,
        });
    });
}
function closePickerFromControl(event){
    if(!(event.target instanceof Element)) return;
    const control = event.target.closest('button[data-picker-close]');
    if(!control) return;
    const overlay = control.closest('[data-floating-surface]');
    if(!overlay) return;
    window.FloatingDismissal?.closeSurface(overlay);
}
document.addEventListener('click', closePickerFromControl);
document.addEventListener('input', event => {
    if(event.target.matches('input:not([type="checkbox"])')) document.getElementById('autofillAck').checked = false;
});
window.addEventListener('beforeunload', event => {
    if(!hasUnsavedChanges()) return;
    event.preventDefault();
    event.returnValue = '';
});
// 父壳用Ajax切页不会触发iframe的beforeunload；同源导航前同样保护当前草稿。
try {
    if(window.parent !== window){
        const parentDocument = window.parent.document;
        const protectParentNavigation = event => {
            if(!window.frameElement?.isConnected){ parentDocument.removeEventListener('click', protectParentNavigation, true); return; }
            const section = event.target.closest('button[data-section]');
            if(section && section.dataset.section !== 'api-settings'){
                if(!confirmLeaveEditor()){ event.preventDefault(); event.stopImmediatePropagation(); }
                return;
            }
            const link = event.target.closest('a[href]');
            if(!link || link.target === '_blank' || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
            const url = new URL(link.href, parentDocument.location.href);
            if(url.origin !== location.origin || !url.pathname.startsWith('/static/pages/')) return;
            if(!confirmLeaveEditor()){ event.preventDefault(); event.stopImmediatePropagation(); }
        };
        parentDocument.addEventListener('click', protectParentNavigation, true);
        window.addEventListener('pagehide', () => parentDocument.removeEventListener('click', protectParentNavigation, true));
    }
} catch(_) { /* 非同源宿主只使用浏览器退出保护。 */ }
registerPickerFloatingSurfaces();
window.addEventListener('message', event => {
    if(event.data?.type === 'studio-theme' && window.StudioTheme) window.StudioTheme.set(event.data.theme);
    if(event.data?.type === 'studio-lang' && window.StudioI18n) {
        window.StudioI18n.set(event.data.lang);
        renderEditor();
    }
});
let settingsApiToolbar = null;
function updateSettingsApiToolbarLabels(){
    if(!settingsApiToolbar) return;
    const labels = [
        ['[data-api-settings-action="delete"] [data-i18n="api.delete"]', 'api.delete'],
        ['[data-api-settings-action="save"] [data-i18n="api.save"]', 'api.save'],
    ];
    labels.forEach(([selector, key]) => {
        const label = settingsApiToolbar.querySelector(selector);
        if(label) label.textContent = tr(key);
    });
}
function mountSettingsApiToolbar(){
    if(window.parent === window || !document.documentElement.classList.contains('workspace-embedded')) return;
    try {
        const parentDocument = window.parent.document;
        if(!parentDocument.location.pathname.endsWith('/pages/settings.html')) return;
        const panel = parentDocument.querySelector('[data-panel="api-settings"]');
        const header = panel?.querySelector(':scope > .gw-settings-panel-head');
        const hostActions = header?.lastElementChild;
        const providerEditor = document.getElementById('providerEditor');
        const deleteButton = document.getElementById('deleteBtn');
        const saveButton = document.querySelector('.api-page-save-btn');
        if(!hostActions || !providerEditor || !deleteButton || !saveButton) return;

        parentDocument.querySelector('[data-api-settings-toolbar]')?.remove();
        document.documentElement.classList.add('settings-host');
        const toolbar = parentDocument.createElement('div');
        toolbar.dataset.apiSettingsToolbar = 'true';
        toolbar.setAttribute('role', 'group');
        toolbar.style.cssText = 'display:flex;align-items:center;gap:8px;flex-shrink:0;';
        const actions = [
            [deleteButton, 'delete', deleteProvider],
            [saveButton, 'save', saveProviders],
        ];
        actions.forEach(([button, name, action]) => {
            button.removeAttribute('onclick');
            button.dataset.apiSettingsAction = name;
            button.addEventListener('click', async () => {
                if(button.disabled) return;
                button.disabled = true;
                try { await action(); }
                finally { button.disabled = false; }
            });
            toolbar.appendChild(button);
        });
        hostActions.appendChild(toolbar);
        settingsApiToolbar = toolbar;
        const syncVisibility = () => {
            const hidden = providerEditor.hidden;
            toolbar.hidden = hidden;
            toolbar.style.display = hidden ? 'none' : 'flex';
        };
        const observer = new MutationObserver(syncVisibility);
        observer.observe(providerEditor, {attributes:true, attributeFilter:['hidden']});
        syncVisibility();
        window.addEventListener('pagehide', () => {
            observer.disconnect();
            toolbar.remove();
            settingsApiToolbar = null;
        }, {once:true});
        updateSettingsApiToolbarLabels();
    } catch(_) { /* 非同源或不可访问的宿主继续使用 iframe 内原有操作。 */ }
}
window.addEventListener('studio-lang-change', () => {
    renderEditor();
    updateSettingsApiToolbarLabels();
});
window.onload = () => {
    if(window.StudioTheme) window.StudioTheme.apply(window.StudioTheme.get());
    if(window.StudioI18n) window.StudioI18n.apply();
    loadProviders();
    // 平台名输入时实时预览生成的 ID
    if(nameInput) nameInput.addEventListener('input', updateIdPreview);
    if(protocolInput) protocolInput.addEventListener('change', updateProtocolFromInput);
    if(baseInput) baseInput.addEventListener('input', () => updateApimartDomesticHint());
    if(baseInput) baseInput.addEventListener('blur', normalizeProviderBaseInput);
    if(imageRequestModeInput) imageRequestModeInput.addEventListener('change', () => {
        const item = provider();
        if(!item) return;
        item.image_request_mode = normalizeImageRequestMode(imageRequestModeInput.value);
    });
    if(imageEditRouteInput) imageEditRouteInput.addEventListener('change', () => {
        const item = provider();
        if(!item) return;
        item.image_edit_route = normalizeImageEditRoute(imageEditRouteInput.value);
        syncImageEditRouteButtons(item.image_edit_route);
        refreshAdvancedConfigBadge(item);
    });
    [imageGenEndpointInput, imageEditEndpointInput].forEach(input => {
        if(!input) return;
        input.addEventListener('input', () => {
            input.removeAttribute('aria-invalid');
            const errId = input === imageGenEndpointInput ? 'imageGenEndpointError' : 'imageEditEndpointError';
            const errEl = document.getElementById(errId);
            if(errEl) errEl.textContent = '';
            refreshAdvancedConfigBadge();
        });
    });
    [keyInput].forEach(input => {
        if(input){
            input.addEventListener('input', () => {
                if(input === keyInput) updateApimartDomesticHint();
                updateDirtyState();
            });
            input.addEventListener('paste', event => {
                const targetId = selectedId;
                const clipText = event?.clipboardData?.getData?.('text') || '';
                setTimeout(async () => {
                    if(!targetId || selectedId !== targetId || activeSpecialPanel || providerSavePending) return;
                    const item = providers.find(p => p.id === targetId);
                    if(!item) return;
                    const pasted = (keyInput.value || clipText).trim();
                    if(!pasted) return;
                    const hadPrevKey = Object.prototype.hasOwnProperty.call(item, 'api_key');
                    const prevKey = item.api_key;
                    const hadClearKey = Object.prototype.hasOwnProperty.call(item, '_clearKey');
                    const prevClearKey = item._clearKey;
                    item.api_key = pasted;
                    delete item._clearKey;
                    const ok = await saveProviders();
                    if(ok){
                        if(selectedId === targetId) keyInput.value = '';
                    } else {
                        if(hadPrevKey) item.api_key = prevKey;
                        else delete item.api_key;
                        if(hadClearKey) item._clearKey = prevClearKey;
                        // 保留输入框内容便于用户修正后重试；不调用 updateDirtyState() 以免 syncEditor() 再次写入 item.api_key。
                    }
                }, 0);
            });
        }
    });
    document.addEventListener('input', event => {
        if(event.target.closest('#providerEditor')) updateDirtyState();
    });
    document.addEventListener('change', event => {
        if(event.target.closest('#providerEditor')) updateDirtyState();
    });
    // 首屏静态图标渲染：loadProviders() 为异步，此处统一刷新一次以替换初始 HTML 中的 data-lucide 占位
    refreshIcons();
    mountSettingsApiToolbar();
};
