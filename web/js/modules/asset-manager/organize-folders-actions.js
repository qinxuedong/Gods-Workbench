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

import { organizeState } from './organize-state.js';
import { assetKindLabel, assetViewSubtitle, assetViewTitle } from './organize-folders.js';
import { assetOrganizeMoveOne, assetOrganizeRefresh, currentAssetItems, normalizeAssetState, showAssetOrganizeToast } from './organize-folders-render.js';
import { renderAssetClipboardBar, selectedAsset, selectedAssetImageItems } from './organize-batch-ops.js';
import { activeAssetCategory, activeAssetClassFilter, activeAssetLibrary, apiJsonResponse, assetAllowedRootPaths, assetCategories, assetClassifyBusy, assetLibraries, assetLibrary, assetLibraryVersionForItem, assetManageMode, assetOrganizeLeafName, assetQuery, assetThumb, escapeAttr, escapeHtml, findAssetItem, localLibraries, registryAssets, render, renderAssetTreePanel, root, selectedAssetId, selectedAssetIds, setAssetLibrary, setLocalLibraries, setPendingDeleteAssetId, setSelectedAssetId, setStatus, storageSettingsState } from '../asset-manager.js';
import { applyStorageSettingsData } from './settings-directory-browser.js';
import assetManagerApi from './api.js';
import { formatDate } from './formatters.js';
import { renderAssetDetail } from './preview-inspector.js';
import { renderLocalClipboardBar, renderUploadCard } from './upload.js';

async function assetOrganizeMoveAssets(assetIds=[], destRootId='', destPath=''){
    const ids = [...new Set((assetIds || []).map(String).filter(Boolean))];
    if(!ids.length) return;
    const pool = new Map(registryAssets.map(item => [String(item.id || ''), item]));
    let moved = 0;
    const failures = [];
    for(const id of ids){
        const item = pool.get(id);
        if(!item){ failures.push({id, reason:'素材不在当前列表'}); continue; }
        const result = await assetOrganizeMoveOne(id, item, destRootId, destPath);
        if(result.status === 'moved') moved += 1;
        else if(result.status === 'aborted') break;
        else if(result.status === 'failed') failures.push({id, reason:result.reason});
    }
    const targetLabel = destPath ? assetOrganizeLeafName(destPath) : '根目录';
    if(moved){
        showAssetOrganizeToast(`已移动 ${moved} 项到「${targetLabel}」${failures.length ? `，${failures.length} 项失败` : ''}`, {undoable:true});
        setStatus(`已移动 ${moved} 项到「${targetLabel}」`);
        await assetOrganizeRefresh(destRootId);
        return;
    }
    if(failures.length){
        showAssetOrganizeToast(failures[0].reason || '移动失败');
        setStatus(failures[0].reason || '移动失败');
    }
    render();
}

function renderAssetManager(){
    normalizeAssetState();
    const libs = assetLibraries();
    const cats = assetCategories();
    const lib = activeAssetLibrary();
    const cat = activeAssetCategory();
    const items = currentAssetItems();
    const detail = selectedAsset();
    const imageCount = selectedAssetImageItems().length;
    root.innerHTML = `
        ${renderAssetTreePanel()}}
        <section class="asset-panel asset-content ${assetManageMode ? 'manage-on' : ''}">
            <div class="content-toolbar">
                <div class="content-heading">
                    <strong>${escapeHtml(assetViewTitle())}</strong>
                    <span>${assetViewSubtitle(items)}</span>
                </div>
                <div class="asset-tools">
                    <label class="asset-search-wrap"><i data-lucide="search"></i><input id="assetSearch" class="asset-search" type="search" value="${escapeAttr(assetQuery)}" placeholder="搜索素材"></label>
                    <button class="${assetManageMode ? 'hw-btn hw-btn-gold' : 'hw-btn'}" type="button" data-asset-manage><i data-lucide="list-checks"></i><span>${assetManageMode ? '完成管理' : '批量管理'}</span></button>
                </div>
            </div>
            ${renderAssetClipboardBar()}
            ${renderLocalClipboardBar()}
            <div class="manage-tools">
                <div class="manage-group manage-select-group">
                    <span class="manage-group-title">管理</span>
                    <span class="manage-summary">已选 ${selectedAssetIds.size} 个，其中 ${imageCount} 张图片</span>
                    <div class="asset-tools">
                        <button class="hw-btn" type="button" data-asset-select-all ${items.length ? '' : 'disabled'}><i data-lucide="check-square"></i><span>全选</span></button>
                        <button class="hw-btn" type="button" data-asset-clear-selection ${selectedAssetIds.size ? '' : 'disabled'}><i data-lucide="square"></i><span>清空</span></button>
                        <button class="hw-btn" type="button" data-asset-cut-selected ${selectedAssetIds.size ? '' : 'disabled'}><i data-lucide="scissors"></i><span>剪切</span></button>
                        <button class="hw-btn" type="button" data-asset-copy-selected ${selectedAssetIds.size ? '' : 'disabled'}><i data-lucide="copy"></i><span>复制</span></button>
                        <button class="hw-btn" type="button" data-asset-download-selected ${selectedAssetIds.size ? '' : 'disabled'}><i data-lucide="download"></i><span>下载所选</span></button>
                        <button class="hw-btn" type="button" data-asset-copy-to-canvas ${selectedAssetIds.size ? '' : 'disabled'}><i data-lucide="clipboard-paste"></i><span>复制到画布</span></button>
                        <button class="hw-btn hw-btn-danger" type="button" data-asset-delete-selected ${selectedAssetIds.size ? '' : 'disabled'}><i data-lucide="trash-2"></i><span>删除所选</span></button>
                    </div>
                </div>
                <div class="manage-group manage-ai-group">
                    <span class="manage-group-title">AI 处理</span>
                    <button class="hw-btn" type="button" data-asset-classify-selected ${imageCount && !assetClassifyBusy ? '' : 'disabled'}><i data-lucide="${assetClassifyBusy ? 'loader-2' : 'tags'}"></i><span>${assetClassifyBusy ? '分类中' : '智能分类'}</span></button>
                </div>
            </div>
            <div class="content-scroll">
                <div class="asset-grid">
                    ${activeAssetClassFilter ? '' : renderUploadCard(cat)}
                    ${items.map(item => renderAssetCard(item)).join('')}
                    ${items.length ? '' : '<div class="empty-state">当前分组还没有素材，可以上传，或从智能画布输出保存到素材库。</div>'}
                </div>
            </div>
        </section>
        <aside class="asset-panel asset-detail">
            ${renderAssetDetail(detail)}
        </aside>
    `;
}

function renderAssetCard(item){
    return `<article class="asset-card ${item.id === selectedAssetId ? 'active' : ''}" data-asset-card="${escapeAttr(item.id)}" tabindex="0" role="button" aria-label="查看 ${escapeAttr(item.name || '素材')} 详情">
        <input class="asset-card-check" type="checkbox" data-asset-check="${escapeAttr(item.id)}" ${selectedAssetIds.has(item.id) ? 'checked' : ''}>
        <div class="asset-thumb">${assetThumb(item)}</div>
        <div class="asset-card-body">
            <div class="asset-card-name" title="${escapeAttr(item.name || '')}">${escapeHtml(item.name || 'asset')}</div>
            <div class="asset-card-meta">${escapeHtml(assetKindLabel(item))} · ${escapeHtml(formatDate(item.created_at))}</div>
        </div>
    </article>`;
}

function formatModelCount(value){
    const number = Number(value || 0);
    return Number.isFinite(number) && number > 0 ? new Intl.NumberFormat('zh-CN').format(number) : '未解析';
}

function textVersionActionLabel(changeType=''){
    return ({baseline:'原始快照',save:'保存正文',restore:'恢复版本',edit:'编辑版本'}[changeType] || '版本记录');
}

async function renameAssetItem(id){
    const item = findAssetItem(id);
    if(!item) return;
    setSelectedAssetId(id);
    render();
    requestAnimationFrame(() => {
        const input = [...root.querySelectorAll('[data-asset-inline-name]')].find(el => el.dataset.assetInlineName === id);
        input?.focus();
        input?.select?.();
    });
}

async function deleteAssetItem(id){
    const item = findAssetItem(id);
    if(!item) return;
    const data = await apiJsonResponse(assetManagerApi.deleteAssetLibraryItem(id, assetLibraryVersionForItem(id)));
    setAssetLibrary(data.library || assetLibrary);
    selectedAssetIds.delete(id);
    if(selectedAssetId === id) setSelectedAssetId('');
    setPendingDeleteAssetId('');
    render();
    setStatus('素材已删除');
}

// 仅供未修改域 preview.js 静态 ESM 导入兼容保留的空操作存根（看板创建/编辑模态已按  删除）
function closeBoardCreatePathBrowser(){}

function syncBoardCreateDraftFromDom(){}

async function setMountedRootAssetsHidden(rootTarget, hidden){
    if(!rootTarget?.rootId){
        return {status:'invalid-target'};
    }
    const folderPath = rootTarget?.isRoot
        ? ''
        : String(rootTarget?.path || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
    if(!rootTarget?.isRoot && !folderPath){
        return {status:'invalid-target'};
    }
    const token = ++organizeState.mountedRootVisibilitySeq;
    const current = () => organizeState.mountedRootVisibilitySeq === token;
    const identity = String(rootTarget.id || rootTarget.rootId);
    for(let attempt = 0; attempt < 3; attempt += 1){
        if(!current()) return {status:'stale'};
        try {
            const latest = await apiJsonResponse(assetManagerApi.getStorageSettings());
            if(!current()) return {status:'stale'};
            applyStorageSettingsData(latest || {});
            const saved = await apiJsonResponse(assetManagerApi.setMountedRootVisibility(
                identity,
                Boolean(hidden),
                Number(latest?.revision || storageSettingsState.revision || 0),
                {},
                folderPath,
            ));
            if(!current()) return {status:'stale'};
            applyStorageSettingsData(saved || {});
            return {status:'saved'};
        } catch(error){
            if(!current()) return {status:'stale'};
            const errText = String(error?.code || '') + ' ' + String(error?.message || '');
            const isAncestorBlocked = /FOLDER_ANCESTOR_HIDDEN|上级文件夹已隐藏/.test(errText);
            if(!isAncestorBlocked && attempt < 2 && /409|VERSION_CONFLICT|版本冲突/i.test(errText)){
                continue;
            }
            const message = error?.message || '文件夹素材显隐设置失败';
            setStatus(message);
            showAssetOrganizeToast(message);
            return {status:'failed', error};
        }
    }
    return {status:'failed'};
}

function syncRemovedResourceFolderLibraries(ids){
    const libMatchesRemoved = lib => {
        const candidates = [lib?.id, lib?.root_id, lib?.storage_root_id, ...(Array.isArray(lib?.aliases) ? lib.aliases : [])]
            .map(v => String(v || '')).filter(Boolean);
        return candidates.some(id => ids.has(id));
    };
    if(typeof localLibraries !== 'undefined' && Array.isArray(localLibraries) && typeof setLocalLibraries === 'function'){
        setLocalLibraries(localLibraries.filter(lib => !libMatchesRemoved(lib)));
    }
    if(typeof storageSettingsState !== 'undefined' && Array.isArray(storageSettingsState?.localLibraries)){
        storageSettingsState.localLibraries = storageSettingsState.localLibraries.filter(lib => !libMatchesRemoved(lib));
    }
    if(typeof assetAllowedRootPaths !== 'undefined' && typeof assetAllowedRootPaths?.delete === 'function'){
        ids.forEach(id => assetAllowedRootPaths.delete(String(id)));
    }
}

async function fetchPhysicalRootAliasSuggestions(cleanPath){
    try {
        return await apiJsonResponse(assetManagerApi.getRootAliasSuggestions({path:cleanPath}));
    } catch(err) {
        if(err?.code === 'PATH_OUTSIDE_ALLOWED_ROOTS'){
            const permErr = new Error('该文件夹尚未授权，请联系管理员');
            permErr.migrationCode = 'PERMISSION_DENIED';
            throw permErr;
        }
        throw err;
    }
}

export { assetOrganizeMoveAssets, renderAssetManager, renderAssetCard, formatModelCount, textVersionActionLabel, renameAssetItem, deleteAssetItem, closeBoardCreatePathBrowser, syncBoardCreateDraftFromDom, setMountedRootAssetsHidden, syncRemovedResourceFolderLibraries, fetchPhysicalRootAliasSuggestions };
