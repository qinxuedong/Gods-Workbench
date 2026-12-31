/**
 * Copyright 2026 qinxuedong (Gods-Workbench Authors)
 * SPDX-License-Identifier: FSL-1.1-Apache-2.0
 *
 * Licensed under the Functional Source License, Version 1.1, Apache 2.0
 * Future License (the "License"); you may not use this file except in
 * compliance with the License. You may obtain a copy of the License at
 *     https://fsl.software/
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import { settingsState } from './settings-state.js';
import { _createDirectoryAbortController, renderDirectoryReuseSummaryCard } from './settings-roots-actions.js';
import { applyAssetProxySettings, localCaptionProviders, normalizeLocalCaptionSettings, renderAssetPreviewSettingsBody, renderAssetVideoSettingsBody } from './settings-preferences.js';
import { applyProjectDirectoryTemplates } from './settings-templates.js';
import { applyThumbnailSettingsSnapshot, loadJxlTranscodeScan, renderAssetThumbnailCacheDirectoryBody } from './settings-thumbnails.js';
import { captureWorkspaceMappingForm, normalizeLocalLibrariesFromSettings, renderWorkspaceSettingsBody } from './settings-roots.js';
import { ensureDataLocationBindings, renderDataLocationBanner, renderDataLocationCard } from './settings-data-location.js';
import { renderAllowedRootsMigratedNotice, renderAllowedRootsSettings, renderProjectWorkspaceSettingsBody } from './settings-roots-render.js';
import { renderDirectoryScanSettings } from './settings-index-jobs.js';
import { renderDirectoryScheduleSettings, renderIndexConcurrencySettings } from './settings-index-jobs-render.js';
import { activeLocalLibraryId, activeProjectId, apiJsonResponse, assetAiSettingsState, canBrowseServerDirectories, canManageProjectWorkspaceSettings, currentStatusText, directorySettingsError, directorySettingsPage, directorySettingsReady, directorySettingsSaving, escapeAttr, escapeHtml, handleClick, loadRegistryPrincipal, localLibraries, permissionsSettingsPage, projectDirectoryTemplateManagerState, refreshIcons, serverDirectoryBrowserState, setActiveLocalLibraryId, setApiProviders, setAssetAiSettingsState, setLocalCaptionModel, setLocalCaptionPrompt, setLocalCaptionProvider, setLocalClassifyPrompt, setLocalLibraries, setProjectDirectoryTemplateManagerState, setRegistryStatus, setServerDirectoryBrowserState, setStatus, setThumbnailGeneratorState, storageCleanName, storageExtraDefaultName, storageSettingsState, thumbnailGeneratorState } from '../asset-manager.js';
import assetManagerApi from './api.js';
import assetManagerHttp from './http.js';
import { markAssetFloatingSurface } from './preview-lightbox.js';
function applyStorageSettingsData(data={}){
    storageSettingsState.dirs = data.dirs || storageSettingsState.dirs || {};
    if(Number.isFinite(Number(data.revision))) storageSettingsState.revision = Number(data.revision);
    storageSettingsState.hiddenAssetRootKeys = Array.isArray(data.hidden_asset_root_keys) ? data.hidden_asset_root_keys.map(String) : storageSettingsState.hiddenAssetRootKeys || []; storageSettingsState.defaults = data.defaults || storageSettingsState.defaults || {};
    storageSettingsState.extraLocalDirs = Array.isArray(data.extra_local_dirs) ? data.extra_local_dirs : storageSettingsState.extraLocalDirs || [];
    storageSettingsState.extraLocalEntries = Array.isArray(data.extra_local_entries)
        ? data.extra_local_entries.map((entry, index) => ({
            id:String(entry.id || entry.kind || `local_extra_${index}`),
            kind:String(entry.kind || entry.id || `local_extra_${index}`),
            name:storageCleanName(entry.name, storageExtraDefaultName(entry.path, index)),
            path:String(entry.path || '')
        }))
        : storageSettingsState.extraLocalDirs.map((path, index) => ({id:`local_extra_${index}`, kind:`local_extra_${index}`, name:storageExtraDefaultName(path, index), path}));
    storageSettingsState.localLibraryNames = data.local_library_names || storageSettingsState.localLibraryNames || {};
    storageSettingsState.localLibraryReadOnly = data.local_library_read_only || {};
    storageSettingsState.localLibraries = normalizeLocalLibrariesFromSettings(data);
    setLocalLibraries(storageSettingsState.localLibraries.slice());
    if(!localLibraries.some(lib => lib.id === activeLocalLibraryId)) setActiveLocalLibraryId(localLibraries[0]?.id || 'local');
}

function renderServerDirectoryBrowser(){
    const state = serverDirectoryBrowserState;
    if(!state.open) return '';
    const selectLabel = state.onSelect ? '选择此文件夹' : '选择并挂载';
    const rows = state.directories.map(directory =>
        '<div class="server-directory-row">' +
            '<button type="button" class="server-directory-enter" data-server-directory-enter="' + escapeAttr(directory.path) + '"' + (state.loading || state.saving ? ' disabled' : '') + '>' +
                '<i data-lucide="folder"></i><span>' + escapeHtml(directory.name) + '</span><small>进入</small>' +
            '</button>' +
            '<button type="button" class="hw-btn hw-btn-gold server-directory-mount" data-server-directory-mount="' + escapeAttr(directory.path) + '"' + (state.loading || state.saving ? ' disabled' : '') + '><i data-lucide="check"></i>' + selectLabel + '</button>' +
        '</div>'
    ).join('');
    const path = state.path || '服务器根目录';
    const parentButton = '<button type="button" class="hw-btn" data-server-directory-parent' + (!state.parent || state.loading || state.saving ? ' disabled' : '') + '><i data-lucide="corner-left-up"></i>上级目录</button>';
    const currentButton = state.path
        ? '<button type="button" class="hw-btn hw-btn-gold" data-server-directory-mount-current="' + escapeAttr(state.path) + '"' + (state.loading || state.saving ? ' disabled' : '') + '><i data-lucide="check"></i>' + (state.onSelect ? '选择当前文件夹' : '选择当前目录并挂载') + '</button>'
        : '';
    const message = state.loading
        ? '<p class="server-directory-browser-message" role="status">正在读取目录…</p>'
        : (!rows && !state.error
            ? '<p class="server-directory-browser-message">' + (state.path ? '此目录下没有可浏览的子目录。' : '服务器没有可浏览的根目录。') + '</p>'
            : '');
    return '<section class="server-directory-browser" data-server-directory-browser aria-busy="' + (state.loading || state.saving ? 'true' : 'false') + '">' +
        '<header class="server-directory-browser-head"><div><strong>浏览服务器目录</strong><code title="' + escapeAttr(path) + '">' + escapeHtml(path) + '</code></div>' +
            '<button type="button" class="hw-btn hw-btn-icon" data-server-directory-close aria-label="关闭服务器目录浏览器" title="关闭"><i data-lucide="x"></i></button></header>' +
        '<div class="server-directory-browser-toolbar">' + parentButton + currentButton + '</div>' +
        (state.error ? '<p class="server-directory-browser-error" role="alert">' + escapeHtml(state.error) + ' <button type="button" class="hw-btn" data-server-directory-retry="' + escapeAttr(state.path || '') + '">重试</button></p>' : '') +
        '<div class="server-directory-list" role="tree" aria-label="服务器子目录">' + message + rows + '</div>' +
        (state.truncated ? '<p class="server-directory-browser-note">目录较多，仅显示前 ' + (state.limit || 100) + ' 项。</p>' : '') +
        '<p class="server-directory-browser-note">仅显示文件夹。选择并挂载会立即保存所选目录字段。</p>' +
    '</section>';
}

function renderServerDirectoryBrowserHost(){
    if(serverDirectoryBrowserState.key === 'boardSource'){
        let overlay = document.getElementById('boardSourceDirectoryBrowserOverlay');
        if(!serverDirectoryBrowserState.open){ overlay?.remove(); return; }
        if(!overlay){
            overlay = document.createElement('div'); overlay.id = 'boardSourceDirectoryBrowserOverlay'; overlay.className = 'storage-settings-overlay';
            overlay.addEventListener('click', event => { handleClick(event).catch(err => setStatus(err?.message || '操作失败')); }); document.body.appendChild(overlay);
        }
        overlay.innerHTML = `<div class="storage-settings-modal board-settings-modal" data-floating-content role="dialog" aria-modal="true" aria-label="选择服务器资源文件夹">${renderServerDirectoryBrowser()}</div>`;
        markAssetFloatingSurface(overlay, {surface:'board-source-directory-picker', content:'.board-settings-modal', close:() => setServerDirectoryBrowserState({...serverDirectoryBrowserState, open:false, loading:false})});
        refreshIcons();
        return;
    }
    renderStorageSettingsModal();
}

async function loadServerDirectoryBrowser(pathValue=null, options={}){
    return _loadServerDirectoryBrowserImpl(pathValue, options);
}

async function openServerDirectoryBrowser(key, options={}){
    if(!key || !canBrowseServerDirectories()) return;
    serverDirectoryBrowserState.abortController?.abort?.();
    const generation = Number(serverDirectoryBrowserState.generation || 0) + 1;
    setServerDirectoryBrowserState({open:true, path:null, parent:null, directories:[], loading:false, saving:false, error:'', key, truncated:false, limit:100, generation, abortController:null, onSelect:options.onSelect || null});
    renderServerDirectoryBrowserHost();
    await loadServerDirectoryBrowser(null, options);
}

async function openStorageSettings(tab='ai'){
    if(tab === 'directories' && !directorySettingsPage){
        window.top.location.href = '/static/pages/index.html?view=settings&section=directories';
        return;
    }
    if(!storageSettingsState.open) settingsState.storageSettingsReturnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    storageSettingsState.tab = 'all';
    storageSettingsState.focusSection = ['ai','directories','proxy','video'].includes(tab) ? tab : '';
    storageSettingsState.open = true;
    setAssetAiSettingsState({...assetAiSettingsState, loading:true, message:''});
    settingsState.assetProxySettingsState = {...settingsState.assetProxySettingsState, projectId:String(activeProjectId || new URLSearchParams(location.search).get('project_id') || '').trim(), loading:true, message:''};
    setThumbnailGeneratorState({...thumbnailGeneratorState, loading:true, error:''});
    renderStorageSettingsModal();
    try {
        const principalRequest = loadRegistryPrincipal().catch(() => null);
        const templateRequest = principalRequest.then(() => (
            canManageProjectWorkspaceSettings()
                ? apiJsonResponse(assetManagerApi.getProjectDirectoryTemplates()).catch(error => ({__error:error}))
                : null
        ));
        const [storage, thumbnail, status, providerData, ruleData, proxy] = await Promise.all([
            apiJsonResponse(assetManagerApi.getStorageSettings()),
            apiJsonResponse(assetManagerApi.getThumbnailSettings()),
            apiJsonResponse(assetManagerApi.getRegistryStatus()).catch(() => null),
            apiJsonResponse(assetManagerApi.getProviders()).catch(() => ({providers:[]})),
            apiJsonResponse(assetManagerApi.getAssetClassificationPrompt()).catch(() => ({})),
            apiJsonResponse(assetManagerApi.getAssetProxySettings(settingsState.assetProxySettingsState.projectId)).catch(() => null),
        ]);
        const templateData = await templateRequest;
        applyStorageSettingsData(storage || {});
        if(templateData?.__error){
            setProjectDirectoryTemplateManagerState({...projectDirectoryTemplateManagerState, error:templateData.__error.message || '目录模板读取失败'});
        } else if(templateData){
            applyProjectDirectoryTemplates(templateData);
        }
        if(status) setRegistryStatus(status);
        setApiProviders(Array.isArray(providerData.providers) ? providerData.providers : []);
        normalizeLocalCaptionSettings();
        setAssetAiSettingsState({
            ...assetAiSettingsState,
            rule:ruleData.prompt || ruleData.default_prompt || '',
            defaultRule:ruleData.default_prompt || '',
            loading:false,
            message:localCaptionProviders().length ? '已连接可用模型' : '请先配置 API 平台',
        });
        applyThumbnailSettingsSnapshot(thumbnail, {loading:false});
        if(proxy) applyAssetProxySettings(proxy);
        else settingsState.assetProxySettingsState = {...settingsState.assetProxySettingsState, loading:false, message:'代理设置读取失败'};
        renderStorageSettingsModal();
    } catch(err){
        setAssetAiSettingsState({...assetAiSettingsState, loading:false, message:err.message || 'AI 分类设置读取失败'});
        setThumbnailGeneratorState({...thumbnailGeneratorState, loading:false, error:err.message || '加载资产设置失败'});
        settingsState.assetProxySettingsState = {...settingsState.assetProxySettingsState, loading:false, message:err.message || '代理设置读取失败'};
        setStatus(thumbnailGeneratorState.error);
        renderStorageSettingsModal();
    }
    void loadJxlTranscodeScan();
}

function closeStorageSettings(){
    if(directorySettingsPage) return;
    storageSettingsState.open = false;
    document.getElementById('storageSettingsOverlay')?.remove();
    const returnFocus = settingsState.storageSettingsReturnFocus;
    settingsState.storageSettingsReturnFocus = null;
    if(returnFocus?.isConnected) requestAnimationFrame(() => returnFocus.focus());
}

function syncStorageSettingsInputsToState(){
    storageSettingsState.dirs = storageSettingsState.dirs || {};
    const trashEl = document.getElementById('storageDir_trash');
    if(trashEl) storageSettingsState.dirs.trash = trashEl.value.trim();
    if(canManageProjectWorkspaceSettings()){
        const projectsRoot = document.getElementById('storageDir_projects');
        if(projectsRoot) storageSettingsState.dirs.projects = projectsRoot.value.trim();
    }
    const provider = document.getElementById('prefCaptionProvider');
    const model = document.getElementById('prefCaptionModel');
    const captionPrompt = document.getElementById('prefCaptionPrompt');
    const classifyPrompt = document.getElementById('prefClassifyPrompt');
    const classificationRule = document.getElementById('prefClassificationRule');
    if(provider) setLocalCaptionProvider(provider.value || '');
    if(model) setLocalCaptionModel(model.value || '');
    if(captionPrompt) setLocalCaptionPrompt(captionPrompt.value.trim() || '描述图片');
    if(classifyPrompt) setLocalClassifyPrompt(classifyPrompt.value.trim());
    if(classificationRule) assetAiSettingsState.rule = classificationRule.value;
}

function renderGlobalDirectorySettings(){
    captureWorkspaceMappingForm();
    let host = document.getElementById('storageSettingsOverlay');
    if(!host){ host = document.createElement('main'); host.id = 'storageSettingsOverlay'; host.className = 'directory-page'; document.body.appendChild(host); }
    const focusId = host.contains(document.activeElement) ? String(document.activeElement?.id || '') : '';
    if(permissionsSettingsPage){
        host.innerHTML = `<header class="directory-page-header gw-settings-panel-head"><h1><i data-lucide="folder-check"></i>资源文件夹管理</h1><button type="button" class="hw-btn" data-directory-reload title="重新读取资源文件夹配置" ${directorySettingsSaving ? 'disabled' : ''}><i data-lucide="refresh-cw"></i>重新读取</button></header>
        ${directorySettingsError ? `<div class="directory-error" role="alert">${escapeHtml(directorySettingsError)}</div>` : ''}
        ${!directorySettingsReady ? `<div class="directory-status" role="status">${directorySettingsError ? '<span>请检查权限或连接后重新读取。</span> <button type="button" class="hw-btn" data-directory-reload data-directory-retry><i data-lucide="refresh-cw"></i>重试读取</button>' : '正在读取资源文件夹配置…'}</div>` : `<fieldset class="permissions-roots-fieldset" ${directorySettingsSaving ? 'disabled' : ''}>${renderAllowedRootsMigratedNotice()}</fieldset>${renderWorkspaceSettingsBody()}${renderServerDirectoryBrowser()}<footer class="directory-footer"><div id="assetStatus" class="directory-status" role="status" aria-live="polite">${escapeHtml(currentStatusText)}</div></footer>`}`;
    } else {
        // 目录设置页保留两列布局：左列仅保留数据位置；右列依次为资源文件夹、扫描与定时扫描、项目工作区、缓存目录、工作区。
        const headerHtml = `<header class="directory-page-header gw-settings-panel-head"><h1><i data-lucide="folder-cog"></i>目录设置</h1><button type="button" class="hw-btn" data-directory-reload title="重新读取目录设置" ${directorySettingsSaving ? 'disabled' : ''}><i data-lucide="refresh-cw"></i>重新读取</button></header>`;
        const loadingHtml = directorySettingsError
            ? '<span>请检查权限或连接后重新读取。</span> <button type="button" class="hw-btn" data-directory-reload data-directory-retry><i data-lucide="refresh-cw"></i>重试读取</button>'
            : '正在读取目录设置…';
        const leftColumnHtml = `
        <div class="directory-cards-column directory-cards-column--left">
        ${renderDataLocationCard()}${typeof renderDirectoryReuseSummaryCard === 'function' ? renderDirectoryReuseSummaryCard() : ''}
        </div>`;
        const rightColumnHtml = `
        <div class="directory-cards-column directory-cards-column--right">
        ${renderAllowedRootsSettings()}${renderDirectoryScanSettings()}${renderDirectoryScheduleSettings()}${renderIndexConcurrencySettings()}${renderProjectWorkspaceSettingsBody()}
        <section class="asset-pref-section bay-inset p-4 rounded-xl gw-settings-card">${renderAssetThumbnailCacheDirectoryBody()}</section>
        ${renderWorkspaceSettingsBody()}
        </div>`;
        const cardsHtml = `
        <fieldset class="directory-cards-grid" ${directorySettingsSaving ? 'disabled' : ''}>
        ${leftColumnHtml}
        ${rightColumnHtml}
        </fieldset>${directorySettingsPage ? renderServerDirectoryBrowser() : ''}`;
        const footerHtml = `<footer class="directory-footer"><div id="assetStatus" class="directory-status" role="status" aria-live="polite">${escapeHtml(currentStatusText)}</div></footer>`;
        host.innerHTML = `${headerHtml}
        ${renderDataLocationBanner()}
        ${directorySettingsError ? `<div class="directory-error" role="alert">${escapeHtml(directorySettingsError)}</div>` : ''}
        ${!directorySettingsReady ? `<div class="directory-status" role="status">${loadingHtml}</div>` : `${cardsHtml}${footerHtml}`}`;
        host.querySelector('.project-workspace-settings [data-storage-save]')?.remove();
    }
    refreshIcons();
    if(permissionsSettingsPage && typeof window !== 'undefined' && window.parent && window.parent !== window){
        requestAnimationFrame(() => {
            const height = Math.max(220, Math.ceil(Math.max(host.scrollHeight || 0, document.documentElement?.scrollHeight || 0)));
            window.parent.postMessage({type:'gw-permissions-roots-height', height}, window.location.origin);
        });
    }
    // 自动保存会整体重建页面，渲染后把焦点还给原字段，避免打断连续录入。
    requestAnimationFrame(() => {
        if(!focusId) return;
        const next = host.querySelector(`[id="${focusId.replace(/"/g,'')}"]`);
        if(next && document.activeElement !== next) next.focus({preventScroll:true});
    });
    ensureDataLocationBindings(host);
}

function renderStorageSettingsModal(){
    if(!storageSettingsState.open) return;
    if(directorySettingsPage){ renderGlobalDirectorySettings(); return; }
    let overlay = document.getElementById('storageSettingsOverlay');
    if(!overlay){
        overlay = document.createElement('div');
        overlay.id = 'storageSettingsOverlay';
        overlay.className = 'storage-settings-overlay';
        document.body.appendChild(overlay);
    }
    const previousFocusId = overlay.contains(document.activeElement) ? String(document.activeElement?.id || '') : '';
    const unifiedBody = `<p class="board-settings-hint">AI 分类设置已迁至「设置 → 智能检索与媒体分析」。</p><div class="board-settings-divider" aria-hidden="true"></div><a class="hw-btn" href="/static/pages/index.html?view=settings&section=directories" target="_top"><i data-lucide="folder-cog"></i>目录设置<i data-lucide="arrow-up-right"></i></a><div class="board-settings-divider" aria-hidden="true"></div>${renderAssetPreviewSettingsBody()}<div class="board-settings-divider" aria-hidden="true"></div>${renderAssetVideoSettingsBody()}`;
    overlay.innerHTML = `
        <div class="storage-settings-modal board-settings-modal" data-floating-content role="dialog" aria-modal="true" aria-labelledby="storageSettingsTitle" tabindex="-1">
            <div class="storage-settings-head">
                <div>
                    <strong id="storageSettingsTitle">资产设置</strong>
                    <span>统一管理 AI 分类、缩略图与视频。</span>
                </div>
                <button id="storageSettingsClose" type="button" data-storage-close aria-label="关闭"><i data-lucide="x"></i></button>
            </div>
            <div class="asset-pref-body board-settings-body">${unifiedBody}</div>
        </div>
    `;
    markAssetFloatingSurface(overlay, {surface:'asset-storage-settings', content:'.board-settings-modal', close:closeStorageSettings});
    refreshIcons();
    requestAnimationFrame(() => {
        if(!storageSettingsState.open) return;
        const focusTarget = previousFocusId ? document.getElementById(previousFocusId) : document.getElementById('storageSettingsClose');
        focusTarget?.focus();
    });
    if(storageSettingsState.focusSection) requestAnimationFrame(() => {
        overlay.querySelector(`[data-board-${storageSettingsState.focusSection}-settings]`)?.scrollIntoView({block:'start'});
        storageSettingsState.focusSection = '';
    });
}

async function _loadServerDirectoryBrowserImpl(pathValue=null, options={}){
    const state = serverDirectoryBrowserState;
    state.abortController?.abort?.();
    const generation = Number(state.generation || 0) + 1;
    const timeoutMs = Number(options.timeoutMs) > 0 ? Number(options.timeoutMs) : 8000;
    const ctl = _createDirectoryAbortController({...options, timeoutMs});
    state.generation = generation;
    state.abortController = ctl.controller;
    state.path = pathValue;
    state.parent = null;
    state.directories = [];
    state.truncated = false;
    state.loading = true;
    state.error = '';
    renderServerDirectoryBrowserHost();
    try {
        const query = pathValue ? '?path=' + encodeURIComponent(pathValue) : '';
        const reqInit = {method:'GET', credentials:'same-origin'};
        if(ctl.controller) reqInit.signal = ctl.controller.signal;
        const response = await apiJsonResponse(assetManagerHttp.request('/api/storage-settings/browse' + query, reqInit));
        if(!serverDirectoryBrowserState.open || Number(serverDirectoryBrowserState.generation || 0) !== generation) return;
        setServerDirectoryBrowserState({
            ...serverDirectoryBrowserState,
            path:response.path ?? null,
            parent:response.parent ?? null,
            directories:Array.isArray(response.directories) ? response.directories : [],
            truncated:Boolean(response.truncated),
            limit:Number(response.limit) || 100,
            loading:false,
            abortController:null,
            error:''
        });
    } catch(error){
        if(!serverDirectoryBrowserState.open || Number(serverDirectoryBrowserState.generation || 0) !== generation) return;
        if(error?.name === 'AbortError' && !ctl.timedOut()) return;
        const message = ctl.timedOut()
            ? '读取服务器目录超时（超过 8 秒），请重试或关闭'
            : (error?.message || '服务器目录读取失败');
        setServerDirectoryBrowserState({...serverDirectoryBrowserState, loading:false, abortController:null, error:message});
    } finally {
        ctl.cleanup();
    }
    renderServerDirectoryBrowserHost();
}

export { applyStorageSettingsData, renderServerDirectoryBrowser, renderServerDirectoryBrowserHost, loadServerDirectoryBrowser, openServerDirectoryBrowser, openStorageSettings, closeStorageSettings, syncStorageSettingsInputsToState, renderGlobalDirectorySettings, renderStorageSettingsModal, _loadServerDirectoryBrowserImpl };
