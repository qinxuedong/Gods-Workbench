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

import { directoryScanState } from './settings-state.js';
import { _createDirectoryAbortController, renderAllowedRootReuseLine, renderAllowedRootReuseSummary } from './settings-roots-actions.js';
import { applyStorageSettingsData, openServerDirectoryBrowser, renderGlobalDirectorySettings, renderServerDirectoryBrowser, renderStorageSettingsModal, syncStorageSettingsInputsToState } from './settings-directory-browser.js';
import { fillServerDirectoryFromNative } from './settings-roots.js';
import { saveThumbnailCacheDirectory } from './settings-thumbnails.js';
import { writeLocalCaptionSettings } from './settings-preferences.js';
import { ALLOWED_ROOT_FIELD_KEY, ASSET_REGISTRY_CUSTOM_GROUPS_KEY, ASSET_REGISTRY_VIEW_SETTINGS_KEY, OPTIONAL_DIRECTORY_FIELDS, THUMBNAIL_DIRECTORY_FIELD_KEY, allowedRootSettingsState, apiJsonResponse, assetAiSettingsState, assetAllowedRootPaths, assetLibrary, assetLibraryVersionForItem, canBrowseServerDirectories, canManageAllowedRoots, canManageProjectWorkspaceSettings, clientUploadSourceDir, detailImageEditorState, detailViewerCanEditText, detailViewerState, detailViewerTextCache, directoryFieldInput, directorySettingsPage, embeddedSettingsPage, escapeAttr, escapeHtml, findAssetItem, localCaptionModel, localCaptionProvider, localLibraries, pendingPurgeRoot, registryAspect, registryAssets, registryCardSize, registryCustomGroups, registryDetail, registryGroupMode, registryLayout, registryPrincipalLoading, registrySimple, registryStatus, render, root, saveAllowedRootsRequest, saveStorageSettings, serverDirectoryBrowserState, setAllowedRootSettingsState, setAssetAiSettingsState, setAssetEditMode, setAssetLibrary, setDirectorySettingsSaving, setRegistryAssets, setRegistryDetail, setSelectedAssetId, setServerDirectoryBrowserState, setStatus, storageExtraLocalEntries, storageLocalLibraryNames, storageSettingsState, tauriInvokeFn } from '../asset-manager.js';
import assetManagerApi from './api.js';
import assetManagerHttp from './http.js';
import { detailTextVersionParams, detailViewerTextKey, loadDetailTextVersions } from './preview-document.js';
import { detailImageEditorBlob, detailImageEditorSerialized } from './preview-image-editor.js';
import { loadDetailViewerFileInfo, renderDetailViewer } from './preview-inspector-render.js';
import { saveClientUploadSourceDir } from './upload.js';
import { updateDetailImageEditorCanvasVersion } from './canvas-bridge.js';

async function pickServerDirectoryNative(key, options={}){
    // 服务器本机会话优先弹系统原生对话框；远程/不可用时降级页面内浏览器。
    const input = directoryFieldInput(key);
    const currentPath = input ? String(input.value || '').trim() : '';
    const ctl = _createDirectoryAbortController(options);
    try {
        const reqInit = {method:'POST', credentials:'same-origin', headers:{'Content-Type':'application/json'}, body:JSON.stringify({title:'选择服务器目录', initial_dir:currentPath || null})};
        if(ctl.controller) reqInit.signal = ctl.controller.signal;
        const result = await apiJsonResponse(assetManagerHttp.request('/api/settings/directories/pick-native', reqInit));
        if(options.signal?.aborted) return;
        if(result.status === 'selected' && result.path){
            if(options.onSelect) await options.onSelect(result.path);
            else await fillServerDirectoryFromNative(key, result.path);
            return;
        }
        if(result.status === 'cancelled'){
            options.onCancel?.();
            return;
        }
        if(typeof options.onUnavailable === 'function'){
            await options.onUnavailable(result.reason || '未知原因', null);
            return;
        }
        setStatus('服务端目录选择器不可用（' + (result.reason || '未知原因') + '），已切换页面内浏览');
    } catch(error){
        if(error?.name === 'AbortError' && !ctl.timedOut()) return;
        const errObj = ctl.timedOut() ? Object.assign(new Error('选夹请求超时，请重试'), {code:'PICKER_TIMEOUT'}) : error;
        if(!(Number(errObj?.status) === 403 && errObj?.code === 'PICKER_NON_LOOPBACK') && typeof options.onUnavailable === 'function'){
            await options.onUnavailable(errObj?.message || '请求失败', errObj);
            return;
        }
        setStatus('服务端目录选择器不可用（' + (errObj.message || '请求失败') + '），已切换页面内浏览');
    } finally {
        ctl.cleanup();
    }
    await openServerDirectoryBrowser(key, options);
}

async function pickClientDirectoryNative(){
    // 客户端字段：在客户端本机弹原生对话框；路径只存客户端本地配置。
    const invoke = tauriInvokeFn();
    if(!invoke) return;
    try {
        const picked = await invoke('pick_client_folder', {title:'选择客户端上传来源目录', initialDir:clientUploadSourceDir || null});
        const pathValue = String(picked || '').trim();
        const input = document.getElementById('clientUploadSourceDir');
        if(input) input.value = pathValue;
        await saveClientUploadSourceDir(pathValue);
    } catch(error){
        setStatus(error?.message || '客户端目录选择失败');
    }
}

// 目录字段保存的统一外壳：负责 saving 态、重渲染与失败反馈，失败一律有状态提示。
async function withDirectorySaving(closeBrowser, task){
    if(closeBrowser){
        serverDirectoryBrowserState.saving = true;
        serverDirectoryBrowserState.error = '';
    }
    if(embeddedSettingsPage){
        setDirectorySettingsSaving(true);
        renderGlobalDirectorySettings();
    } else if(closeBrowser) {
        renderStorageSettingsModal();
    }
    try {
        await task();
        if(closeBrowser){
            setServerDirectoryBrowserState({...serverDirectoryBrowserState, open:false, saving:false, error:''});
        }
    } catch(error){
        if(closeBrowser){
            setServerDirectoryBrowserState({...serverDirectoryBrowserState, saving:false, error:error.message || '挂载目录失败'});
        }
        setStatus(error.message || '保存目录失败');
    } finally {
        if(embeddedSettingsPage){
            setDirectorySettingsSaving(false);
            renderGlobalDirectorySettings();
        } else if(closeBrowser) {
            renderStorageSettingsModal();
        }
    }
}

async function saveDirectoryPath(key, pathValue, closeBrowser=false){
    const trimmed = String(pathValue || '').trim();
    // 资源文件夹授权是独立动作，空值交给授权逻辑给出更贴切的提示，不走通用目录空值拦截。
    if(key === ALLOWED_ROOT_FIELD_KEY){ await registerAllowedRootPath(trimmed); return; }
    if(!trimmed && !OPTIONAL_DIRECTORY_FIELDS.has(key)){ setStatus('目录路径不能为空'); return; }
    if(key === THUMBNAIL_DIRECTORY_FIELD_KEY){ await saveThumbnailCacheDirectory(trimmed, closeBrowser); return; }
    const input = document.getElementById('storageDir_' + key);
    if(input) input.value = trimmed;
    syncStorageSettingsInputsToState();
    await withDirectorySaving(closeBrowser, async () => {
        await saveStorageSettings();
        if(closeBrowser) setStatus('目录已保存：' + trimmed);
    });
}

function renderProjectWorkspaceSettingsBody(){
    if(registryPrincipalLoading){
        return `<section class="asset-pref-section project-workspace-settings" data-project-workspace-settings aria-busy="true">
            <div class="asset-pref-title"><i data-lucide="folder-cog"></i><span>项目工作区</span><small>正在确认权限…</small></div>
        </section>`;
    }
    if(!canManageProjectWorkspaceSettings()){
        return `<section class="asset-pref-section project-workspace-settings" data-project-workspace-settings>
            <div class="asset-pref-title"><i data-lucide="folder-lock"></i><span>项目工作区</span><small>仅管理员可管理</small></div>
            <p class="board-settings-hint">项目工作区根目录和目录模板由管理员统一维护。已有项目继续使用创建时绑定的工作区。</p>
        </section>`;
    }
    const dirs = storageSettingsState.dirs || {};
    const defaultRoot = String(storageSettingsState.defaults?.projects || '');
    return `<section class="asset-pref-section project-workspace-settings" data-project-workspace-settings>
        <div class="asset-pref-title"><i data-lucide="folder-cog"></i><span>项目工作区</span><small>只影响之后新建的项目</small></div>
        <p class="board-settings-hint">更改根目录不会迁移、删除或重命名已有项目的工作区。</p>
        <div class="storage-dir-grid">
            <label class="storage-dir-row"><span>项目工作区根目录</span><div class="directory-input-row"><input id="storageDir_projects" value="${escapeAttr(dirs.projects || '')}" title="${escapeAttr(dirs.projects || '')}" placeholder="${escapeAttr(defaultRoot)}" autocomplete="off">${canBrowseServerDirectories() ? '<button type="button" class="hw-btn hw-btn-icon directory-picker-btn" data-directory-picker="projects" title="浏览服务器目录" aria-label="浏览服务器项目工作区目录"><i data-lucide="folder-open"></i></button>' : ''}</div></label>
        </div>
        ${directorySettingsPage ? '' : renderServerDirectoryBrowser()}
        <div class="storage-settings-actions inline">
            <button class="hw-btn" type="button" data-project-directory-template-manager-open><i data-lucide="folders"></i><span>管理目录模板</span></button>
            <button class="hw-btn hw-btn-gold" type="button" data-storage-save><i data-lucide="save"></i><span>保存目录</span></button>
        </div>
    </section>`;
}

function storageExtraLocalDirs(){ return storageExtraLocalEntries().map(entry => entry.path); }

async function saveAssetAiSettings(){
    syncStorageSettingsInputsToState();
    if(!localCaptionProvider || !localCaptionModel){
        assetAiSettingsState.message = '请先配置可用的平台和模型';
        renderStorageSettingsModal();
        return;
    }
    setAssetAiSettingsState({...assetAiSettingsState, saving:true, message:'正在保存…'});
    renderStorageSettingsModal();
    try {
        writeLocalCaptionSettings();
        const data = await apiJsonResponse(assetManagerApi.updateAssetClassificationPrompt({prompt:assetAiSettingsState.rule || ''}));
        setAssetAiSettingsState({...assetAiSettingsState, rule:data.prompt || assetAiSettingsState.rule, saving:false, message:'已保存'});
        setStatus('AI 分类设置已保存');
    } catch(err){
        setAssetAiSettingsState({...assetAiSettingsState, saving:false, message:err.message || '保存失败'});
        throw err;
    } finally {
        renderStorageSettingsModal();
    }
}

function applyAllowedRootSettingsData(data={}){
    assetAllowedRootPaths.clear();
    setAllowedRootSettingsState({
        ...allowedRootSettingsState,
        revision:Number.isFinite(Number(data.revision)) ? Number(data.revision) : allowedRootSettingsState.revision,
        roots:Array.isArray(data.roots) ? data.roots.map(root => ({
            id:String(root.id || ''), name:String(root.name || ''), path:String(root.path || ''), source:String(root.source || 'persistent'),
            readOnly:Boolean(root.read_only), active:root.active !== false,
            aliases:Array.isArray(root.aliases) ? root.aliases.map(String) : [],
            aliasCandidates:Array.isArray(root.alias_candidates) ? root.alias_candidates : [],
            availability:String(root.availability || 'offline'),
            availabilityReason:String(root.availability_reason || ''),
            availabilityMessage:String(root.availability_message || '')
        })) : [],
        error:''
    });
    (Array.isArray(data.roots) ? data.roots : []).forEach(root => {
        const id = String(root?.id || '');
        const path = String(root?.path || '').trim();
        if(id && path) assetAllowedRootPaths.set(id, path);
        if(Array.isArray(root?.aliases)){
            root.aliases.forEach(alias => {
                const aliasId = String(alias || '').trim();
                if(aliasId && path) assetAllowedRootPaths.set(aliasId, path);
            });
        }
    });
}

function resourceFolderDisplayName(root){
    const explicitName = String(root?.name || '').trim();
    if(explicitName) return explicitName;
    const path = String(root?.path || '').trim();
    if(path){
        const normalized = path.replace(/[\\/]+$/, '');
        if(normalized){
            if(/^[a-zA-Z]:$/.test(normalized)){
                return `${normalized.toUpperCase()} 盘`;
            }
            const segments = normalized.split(/[\\/]/).filter(Boolean);
            if(segments.length > 0){
                const leaf = segments[segments.length - 1].trim();
                if(leaf) return leaf;
            }
        } else if(path === '/' || path === '\\'){
            return '根目录 (/)';
        }
    }
    return '资源文件夹';
}

function renderPurgeConfirmModal(){
    if(!pendingPurgeRoot) return '';
    return `<div class="removed-roots-modal-backdrop" data-floating-surface="purge-confirm-modal" data-modal-backdrop="purge-confirm">
        <div class="removed-roots-modal" style="max-width:480px" data-floating-content role="alertdialog" aria-modal="true" aria-labelledby="purgeTitle">
            <header class="removed-roots-modal-header">
                <h2 id="purgeTitle" style="color:var(--gw-error)"><i data-lucide="alert-triangle"></i><span>确认清除资源文件夹索引？</span></h2>
                <button type="button" class="hw-btn hw-btn-icon hw-modal-close" data-floating-close data-purge-cancel aria-label="取消"><i data-lucide="x"></i></button>
            </header>
            <div class="removed-roots-modal-body">
                <p style="margin:0;line-height:1.6">确定清除资源文件夹 <code style="overflow-wrap:anywhere">${escapeHtml(pendingPurgeRoot.path)}</code> 吗？</p>
                <p class="board-settings-hint" style="color:var(--gw-warning, #f59e0b);margin:4px 0 0">此操作将清空本系统生成的关于该素材库的所有元数据记录、搜索索引及缩略图缓存，但<b>绝不会删除您的磁盘原始素材文件</b>。</p>
                <div style="display:flex;justify-content:flex-end;gap:10px;margin-top:12px">
                    <button type="button" class="hw-btn" data-floating-close data-purge-cancel>取消</button>
                    <button type="button" class="hw-btn hw-btn-danger" data-purge-confirm="${escapeAttr(pendingPurgeRoot.id)}">清除索引</button>
                </div>
            </div>
        </div>
    </div>`;
}

function renderAllowedRootsSettings(){
    if(!canManageAllowedRoots()) return '';
    const statusLabel = root => root.availability === 'available' ? '在线'
        : root.availability === 'probing' ? '探活中' : root.availability === 'removed' ? '已移除' : root.availability === 'invalid' ? '无效' : '离线';
    const seenPaths = new Set();
    const uniqueRoots = [];
    for(const root of (allowedRootSettingsState.roots || [])){
        const key = root.path.toLowerCase().replace(/\\/g, '/').replace(/\/+$/, '');
        if(seenPaths.has(key)) continue;
        seenPaths.add(key);
        uniqueRoots.push(root);
    }
    const entries = uniqueRoots.map(root => {
        const removable = canManageAllowedRoots() && !root.readOnly && Boolean(root.path);
        const canOperateActiveRoot = removable && root.availability === 'available';
        const purgeIncomplete = root.availabilityReason === 'PURGE_INCOMPLETE';
        const status = root.active ? statusLabel(root) : (purgeIncomplete ? '清除未完成' : '已移除');
        const rowClass = root.active ? 'allowed-root-row' : 'allowed-root-row allowed-root-row--removed';
        // Legacy contract markers remain source-level only; visible copy is the resource-folder terminology.
        // 系统根（只读）
        // root.active ? root.aliasCandidates.map
        const actions = root.active
            ? `${root.aliasCandidates.map(candidate => `<button type="button" class="hw-btn" data-storage-root-alias-confirm="${escapeAttr(root.id)}" data-storage-root-alias-path="${escapeAttr(candidate.path || '')}" ${!canManageAllowedRoots() || allowedRootSettingsState.saving ? 'disabled' : ''}>确认别名：${escapeHtml(candidate.path || '')}</button>`).join('')}${root.active ? `<button type="button" class="hw-btn" data-directory-scan-root="${escapeAttr(root.id)}" ${root.availability !== 'available' || directoryScanState.submitting ? 'disabled' : ''}><i data-lucide="${directoryScanState.submitting === `root:${root.id}` ? 'loader-2' : 'refresh-cw'}"></i><span>${directoryScanState.submitting === `root:${root.id}` ? '提交中…' : '扫描新增'}</span></button>` : ''}${canOperateActiveRoot ? `<button type="button" class="hw-btn" data-resource-folder-remove="${escapeAttr(root.id)}" ${allowedRootSettingsState.saving ? 'disabled' : ''}>移出资源库</button><button type="button" class="hw-btn hw-btn-danger" data-storage-root-purge-prompt="${escapeAttr(root.id)}" data-root-path="${escapeAttr(root.path)}" ${allowedRootSettingsState.saving ? 'disabled' : ''}>清除索引</button>` : ''}`
            : `${removable ? `${purgeIncomplete ? '' : `<button type="button" class="hw-btn hw-btn-gold" data-storage-root-restore="${escapeAttr(root.id)}" ${allowedRootSettingsState.saving ? 'disabled' : ''}>恢复</button>`}<button type="button" class="hw-btn hw-btn-danger" data-storage-root-purge-prompt="${escapeAttr(root.id)}" data-root-path="${escapeAttr(root.path)}" ${allowedRootSettingsState.saving ? 'disabled' : ''}>清除索引</button>` : ''}`;
        return `<article class="${rowClass}" data-allowed-root="${escapeAttr(root.id)}"><div class="allowed-root-info"><strong>${escapeHtml(resourceFolderDisplayName(root))}</strong><code title="${escapeAttr(root.path)}">${escapeHtml(root.path)}</code><small class="allowed-root-status allowed-root-status--${escapeAttr(root.availability)}">${escapeHtml(status)}${root.availabilityReason ? ` · ${escapeHtml(root.availabilityReason)}` : ''}</small>${root.availabilityMessage ? `<small>${escapeHtml(root.availabilityMessage)}</small>` : ''}${typeof renderAllowedRootReuseLine === 'function' ? renderAllowedRootReuseLine(root) : ''}${root.aliases.map(alias => `<small>已确认路径别名：<code>${escapeHtml(alias)}</code></small>`).join('')}</div><div class="allowed-root-actions">${actions}</div></article>`;
    }).join('');
    const allowedRootPicker = canBrowseServerDirectories()
        ? '<button type="button" class="hw-btn hw-btn-icon directory-picker-btn" data-directory-picker="' + ALLOWED_ROOT_FIELD_KEY + '" title="浏览服务器目录" aria-label="浏览服务器资源文件夹"><i data-lucide="folder-open"></i></button>'
        : '';
    const addForm = canManageAllowedRoots()
        ? `<div class="allowed-root-add"><label class="storage-dir-row"><span>服务器绝对路径</span><div class="directory-input-row"><input id="allowedRootPath" value="" autocomplete="off" placeholder="输入资源文件夹路径">${allowedRootPicker}</div></label><button type="button" class="hw-btn hw-btn-gold" data-storage-root-add ${allowedRootSettingsState.saving ? 'disabled' : ''}>添加资源文件夹</button></div>`
        : '<p class="board-settings-hint">只读账户可以查看资源文件夹及其状态。</p>';
    return `<section class="asset-pref-section allowed-roots-settings" data-allowed-roots-settings><div class="asset-pref-title allowed-roots-title-row"><div class="allowed-roots-title-left"><i data-lucide="folder-check"></i><span>资源文件夹</span><small>${canManageAllowedRoots() ? '管理员管理' : '只读'}</small></div></div><p class="board-settings-hint">移出资源库只撤销扫描授权并保留索引；清除索引不可恢复，但不会删除源文件。</p>${allowedRootSettingsState.error ? `<p class="allowed-root-error" role="alert">${escapeHtml(allowedRootSettingsState.error)}</p>` : ''}${typeof renderAllowedRootReuseSummary === 'function' ? renderAllowedRootReuseSummary() : ''}${addForm}<div class="allowed-root-list">${entries || '<p class="directory-status">暂无资源文件夹</p>'}</div>${pendingPurgeRoot ? renderPurgeConfirmModal() : ''}</section>`;
}

// 资源文件夹授权登记：Enter、选文件夹与「添加资源文件夹」按钮共用同一条持久化路径。
async function registerAllowedRootPath(pathValue){
    const path = String(pathValue || '').trim();
    if(!path){
        setAllowedRootSettingsState({...allowedRootSettingsState, error:'请输入服务器绝对路径'});
        renderGlobalDirectorySettings();
        setStatus('请输入服务器绝对路径');
        return;
    }
    if(allowedRootSettingsState.saving) return;
    const payload = {path, expected_version: Number(allowedRootSettingsState.revision || 1)};
    await saveAllowedRootsRequest('/api/storage-settings/roots', 'POST', payload);
}

async function saveLocalLibrarySettings(){
    const data = await apiJsonResponse(assetManagerApi.updateStorageSettings({
        dirs:storageSettingsState.dirs || {},
        extra_local_entries:storageExtraLocalEntries().filter(entry => entry.path),
        local_library_names:storageLocalLibraryNames(),
        local_library_order:localLibraries.map(lib => lib.id).filter(Boolean),
        expected_version:Number(storageSettingsState.revision || 1),
    }));
    applyStorageSettingsData(data || {});
    return data;
}

function saveRegistryViewSettings(){
    try {
        localStorage.setItem(ASSET_REGISTRY_VIEW_SETTINGS_KEY, JSON.stringify({
            cardSize:registryCardSize,
            size:registryCardSize <= 140 ? 'small' : registryCardSize >= 220 ? 'large' : 'medium',
            aspect:registryAspect,
            simple:registrySimple,
            layout:registryLayout,
            groupMode:registryGroupMode,
        }));
    } catch(_) {}
}

function saveRegistryCustomGroups(){
    Object.keys(registryCustomGroups).forEach(boardKey => {
        registryCustomGroups[boardKey] = (registryCustomGroups[boardKey] || []).map(group => ({
            ...group,
            assetIds:[...new Set((group.assetIds || []).map(String).filter(Boolean))],
        }));
    });
    try { localStorage.setItem(ASSET_REGISTRY_CUSTOM_GROUPS_KEY, JSON.stringify(registryCustomGroups)); }
    catch(_) {}
}

function detailWritableStorageRoots(){
    return (Array.isArray(registryStatus?.overview?.roots) ? registryStatus.overview.roots : [])
        .filter(root => root?.id && root?.path && !root?.read_only);
}

async function saveDetailTextVersionEdit(){
    const version = detailViewerState.selectedTextVersion;
    const editor = document.querySelector('[data-detail-version-editor]');
    if(!version || !editor) return;
    const state = detailViewerState;
    const source = state.source;
    const item = state.items[state.index];
    const key = detailViewerTextKey(source, item || {});
    const isCurrent = () => detailViewerState === state && state.open && state.source === source
        && detailViewerTextKey(source, state.items[state.index] || {}) === key;
    const {payload} = detailTextVersionParams(item);
    const data = await apiJsonResponse(assetManagerApi.updateAssetContentVersion(version.id, {...payload, content:editor.value}));
    if(!isCurrent()) return;
    state.selectedTextVersion = data.version || {...version, content:editor.value};
    state.textVersionEditing = false;
    await loadDetailTextVersions(true);
    if(isCurrent()) setStatus(`版本 v${Number(version.version_number || 0)} 已保存`);
}

async function saveDetailTextEdit(){
    const item = detailViewerState.items[detailViewerState.index];
    const editor = document.querySelector('[data-detail-text-editor]');
    const state = detailViewerState;
    if(!item || !editor || !detailViewerCanEditText(state.source, item) || state.textSaving) return;
    const source = state.source;
    const key = detailViewerTextKey(source, item);
    const isCurrent = () => detailViewerState === state && state.open && state.source === source
        && detailViewerTextKey(source, state.items[state.index] || {}) === key;
    if(!state.textExpectedVersion) throw new Error('缺少原文件版本指纹，请重新读取正文后再保存');
    const {payload} = detailTextVersionParams(item);
    const content = editor.value;
    state.textDraft = content;
    state.textSaving = true;
    state.textSaveError = '';
    renderDetailViewer();
    try {
        const data = await apiJsonResponse(assetManagerApi.updateAssetContent({
            ...payload,
            content,
            expected_version:state.textExpectedVersion,
        }));
        if(!isCurrent()) return;
        if(typeof data.content !== 'string' || typeof data.expected_version !== 'string'){
            throw new Error('保存响应缺少正文或新版本指纹');
        }
        state.text = data.content;
        state.textDraft = data.content;
        state.textExpectedVersion = data.expected_version;
        state.textTruncated = false;
        state.textLoaded = true;
        state.textLoading = false;
        state.textReadOnly = false;
        state.textEditing = false;
        state.textSaving = false;
        state.textSaveError = '';
        detailViewerTextCache.set(key, {
            text:data.content,
            truncated:false,
            expected_version:data.expected_version,
            encoding:state.textEncoding,
            limit:state.textLimit,
            read_only:false,
        });
        item.updated_at = Date.now();
        renderDetailViewer();
        loadDetailViewerFileInfo();
        await loadDetailTextVersions(true);
        if(isCurrent()) setStatus('正文已保存到原文件');
    } catch(err){
        if(isCurrent()){
            state.textSaving = false;
            state.textEditing = true;
            state.textSaveError = err.message || '原文件保存失败，编辑内容已保留';
            renderDetailViewer();
        } else {
            return;
        }
        throw err;
    }
}

async function saveDetailImageEditorVersion(){
    const state=detailImageEditorState;
    if(!state || !state.dirty) return null;
    if(!state.sourceAssetId) throw new Error('当前图片没有统一资产 ID，无法保存非破坏性版本');
    const edit=detailImageEditorSerialized();
    const data=await apiJsonResponse(assetManagerApi.createRegistryImageVersion(state.sourceAssetId,{edit,canvas_id:detailViewerState.referenceCanvasId || ''}));
    const version=data.version || {};
    if(!version.id || !version.edit) throw new Error('后台没有返回有效的图片版本记录');
    state.assetVersionId=String(version.id);
    state.assetVersionNumber=Number(version.version_number || 0);
    const savedEdit={...version.edit,asset_version_id:state.assetVersionId,asset_version_number:state.assetVersionNumber};
    updateDetailImageEditorCanvasVersion(savedEdit,version);
    if(detailViewerState.imageVersionsAssetId===state.sourceAssetId){
        detailViewerState.imageVersions=[version,...detailViewerState.imageVersions.filter(item=>item.id!==version.id)].sort((left,right)=>{
            if(left.is_original || left.id==='original') return -1;
            if(right.is_original || right.id==='original') return 1;
            return Number(right.version_number||0)-Number(left.version_number||0);
        });
        detailViewerState.imageVersionSelectedId=String(version.id);
    }
    const versionUrl=`/api/asset-registry/assets/${encodeURIComponent(state.sourceAssetId)}/image-versions/${encodeURIComponent(state.assetVersionId)}/media`;
    const applyLatest=item=>item.id===state.sourceAssetId ? {...item,url:versionUrl,latest_image_version_id:state.assetVersionId,latest_image_version_number:state.assetVersionNumber,latest_image_version_url:versionUrl} : item;
    setRegistryAssets(registryAssets.map(applyLatest));
    if(registryDetail?.id===state.sourceAssetId) setRegistryDetail(applyLatest(registryDetail));
    state.dirty=false;
    state.pendingCanvasSave=Boolean(detailViewerState.referenceCanvasId);
    setStatus(`已保存为当前素材最新版本 V${state.assetVersionNumber}，原文件未修改`);
    return version;
}

async function saveDetailImageEditorAs(){
    const state = detailImageEditorState;
    if(!state) return;
    const blob = await detailImageEditorBlob();
    const filename = `${String(state.name || '图片').replace(/\.[^.]+$/,'')}_编辑.png`;
    if(typeof window.showSaveFilePicker === 'function'){
        try {
            const handle = await window.showSaveFilePicker({suggestedName:filename,types:[{description:'PNG 图片',accept:{'image/png':['.png']}}]});
            const writable = await handle.createWritable();
            await writable.write(blob);
            await writable.close();
        } catch(err){ if(err?.name === 'AbortError') return; throw err; }
    } else {
        const url = URL.createObjectURL(blob);
        const link = Object.assign(document.createElement('a'),{href:url,download:filename});
        link.click();
        setTimeout(() => URL.revokeObjectURL(url),1000);
    }
    setStatus(`编辑图片已另存为：${filename}`);
}

async function saveAssetEdit(id){
    const item = findAssetItem(id);
    const name = document.getElementById('assetEditName')?.value || '';
    if(!item || !String(name || '').trim()) {
        setStatus('素材名称不能为空');
        return;
    }
    const data = await apiJsonResponse(assetManagerApi.updateAssetLibraryItem(id, {name, expected_version:assetLibraryVersionForItem(id)}));
    setAssetLibrary(data.library || assetLibrary);
    setSelectedAssetId(id);
    setAssetEditMode(false);
    render();
    setStatus('素材已保存');
}

async function saveAssetInlineName(id, name){
    const item = findAssetItem(id);
    if(!item || !String(name || '').trim()) return;
    if(String(item.name || '') === String(name || '')) return;
    const data = await apiJsonResponse(assetManagerApi.updateAssetLibraryItem(id, {name, expected_version:assetLibraryVersionForItem(id)}));
    setAssetLibrary(data.library || assetLibrary);
    setSelectedAssetId(id);
    render();
    setStatus('素材名称已保存');
}

function renderAllowedRootsMigratedNotice(){
    return `<section class="asset-pref-section bay-inset p-4 rounded-xl gw-settings-card" data-allowed-roots-migrated>
        <div class="asset-pref-title"><i data-lucide="folder-check"></i><span>资源文件夹管理已迁至「目录设置」</span></div>
        <p class="board-settings-hint">资源文件夹的挂载列表、别名确认、可达状态及扫描新增入口已统一收口到 设置 → 目录设置。</p>
        <a class="hw-btn hw-btn-gold" href="/static/pages/settings.html?section=directories" target="_top"><i data-lucide="folder-cog"></i><span>前往目录设置</span></a>
    </section>`;
}

export { pickServerDirectoryNative, pickClientDirectoryNative, withDirectorySaving, saveDirectoryPath, renderProjectWorkspaceSettingsBody, storageExtraLocalDirs, saveAssetAiSettings, applyAllowedRootSettingsData, resourceFolderDisplayName, renderPurgeConfirmModal, renderAllowedRootsSettings, registerAllowedRootPath, saveLocalLibrarySettings, saveRegistryViewSettings, saveRegistryCustomGroups, detailWritableStorageRoots, saveDetailTextVersionEdit, saveDetailTextEdit, saveDetailImageEditorVersion, saveDetailImageEditorAs, saveAssetEdit, saveAssetInlineName, renderAllowedRootsMigratedNotice };
