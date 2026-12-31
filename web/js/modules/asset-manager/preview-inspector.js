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

import { previewState } from './preview-state.js';
import { hydrateRegistryAssetProvenance, syncRelatedAssetIntoDetailViewer } from './preview-inspector-controls.js';
import { hydrateVideoStoryboardImages } from './preview-video-storyboard.js';
import { loadDetailTextVersions, loadDetailViewerText } from './preview-document.js';
import { loadDetailViewerFileInfo, preloadDetailViewerNeighbors, renderDetailViewer } from './preview-inspector-render.js';
import { ASSET_REGISTRY_DETAIL_COLLAPSED_KEY, ASSET_REGISTRY_DETAIL_WIDTH_KEY, activeAssetCategory, activeAssetLibrary, activeAssetLibraryId, activeRegistryVisibleAssets, activeTab, apiJsonResponse, assetBoardById, assetEditMode, assetFileExtension, assetKind, assetPreviewAllState, assetPreviewUrl, assetThumb, boardFolderSelection, boardGroupSelection, boardReferenceCanvasSelection, boardSourceSelection, detailMediaCanvasItems, detailMediaCanvasPersistId, detailViewerSourceLabel, detailViewerState, detailViewerUrl, escapeAttr, escapeHtml, findAssetItem, formatAssetVersionLabel, formatAudioBitrate, formatMediaDuration, loadDetailImageVersions, mergeRegistryAssetUpdate, normalizeRegistryAsset, pendingDeleteAssetId, refreshIcons, refreshRegistryAssets, registryAssets, registryCategoryCount, registryDetail, registryDetailPanelCollapsed, registryDetailPanelWidth, registryModifiedLabel, render, renderRegistryDetail, resolveDetailMetaMetrics, root, scheduleAssetTouchbarReport, scheduleRegistryMasonryLayout, selectedAssetId, selectedRegistryAssetId, setAssetPreviewAllState, setRegistryDetail, setRegistryDetailPanelCollapsed, setRegistryFocusIndex, setSelectedAssetId, setSelectedCanvasAssetId, setSelectedLocalId, setSelectedLocalUploadId, setSelectedPromptId, setSelectedRegistryAssetId, setSelectedWorkflowId, setStatus, storageSettingsState, syncRegistrySelectionViews, thumbnailGeneratorState } from '../asset-manager.js';
import { formatModelCount } from './organize-folders-actions.js';
import { currentAssetItems } from './organize-folders-render.js';
import { activateAssetBoard, assetKindLabel } from './organize-folders.js';
import { currentWorkflowItems } from './organize-libraries.js';
import { currentPromptItems } from './organize-prompts.js';
import assetManagerApi from './api.js';
import assetManagerHttp from './http.js';
import { currentCanvasAssetItems } from './canvas-bridge.js';
import { formatDate, formatFileSize } from './formatters.js';
import { localItemsForFolder, localUploadItems } from './upload.js';
import { renderStorageSettingsModal } from './settings-directory-browser.js';
import { renderAvatarSection, renderClassificationChips } from './settings-index-jobs.js';
import { refreshThumbnailCacheStats } from './settings-thumbnails.js';
import { renderCollectProvenance } from './collect-provenance.js';
import { renderProvenanceChain } from './provenance.js';

function openEpisodePipelineFromAsset(asset={}){
    const params = new URLSearchParams();
    if(asset.projectId) params.set('project_id', String(asset.projectId));
    if(asset.pipelineId) params.set('pipeline_id', String(asset.pipelineId));
    const query = params.toString();
    try {
        const target = parent.document.getElementById('frame-episode-pipeline');
        if(target){
            const source = target.dataset.src || '/static/episode-pipeline.html?embedded=1';
            const targetUrl = new URL(source, window.location.origin);
            if(asset.projectId) targetUrl.searchParams.set('project_id', String(asset.projectId));
            if(asset.pipelineId) targetUrl.searchParams.set('pipeline_id', String(asset.pipelineId));
            target.src = targetUrl.href;
            parent.switchUI(parent.document.querySelector("[onclick*=\"'episode-pipeline'\"]"), 'episode-pipeline');
            return;
        }
    } catch(_) {}
    const workbenchTarget = `/static/pages/workshop.html?step=script${query ? `&${query}` : ''}`;
    try {
        if(window.top !== window){ window.top.location.href = workbenchTarget; return; }
    } catch(_) {}
    location.href = workbenchTarget;
}

function previewCacheStats(){
    const raw = thumbnailGeneratorState.cacheStats;
    const stats = (raw && typeof raw === 'object') ? raw : {};
    const fallbackTotal = registryCategoryCount('image') + registryCategoryCount('video');
    const categories = {};
    for(const key of ['image','video','storyboard','other']) categories[key] = {files:0, bytes:0};
    for(const item of (Array.isArray(stats.categories) ? stats.categories : [])){
        const key = String(item?.id || '');
        if(!(key in categories)) continue;
        categories[key] = {files:Number(item.files || 0) || 0, bytes:Number(item.bytes || 0) || 0};
    }
    return {
        available: stats.available !== false,
        totalAssets: Number(stats.total_assets ?? fallbackTotal) || 0,
        cachedAssets: Number(stats.cached_assets || 0) || 0,
        bytes: Number(stats.bytes || 0) || 0,
        categories,
    };
}

function previewCacheDeleteSelection(){
    const stats = previewCacheStats();
    const categories = ['image','video','storyboard','other'].filter(key => assetPreviewAllState.deleteCategories[key]);
    return {
        categories,
        files: categories.reduce((sum, key) => sum + Number(stats.categories[key]?.files || 0), 0),
        bytes: categories.reduce((sum, key) => sum + Number(stats.categories[key]?.bytes || 0), 0),
    };
}

function renderPreviewCacheDeletePanel(){
    const state = assetPreviewAllState;
    if(!state.deleteOpen) return '';
    const stats = previewCacheStats();
    const rows = [
        {id:'image', label:'图像预览'},
        {id:'video', label:'视频预览'},
        {id:'storyboard', label:'视频分镜'},
        {id:'other', label:'其他'},
    ].map(row => {
        const info = stats.categories[row.id] || {files:0, bytes:0};
        return `<label class="preview-cache-delete-row"><input type="checkbox" data-preview-delete-toggle="${row.id}" ${state.deleteCategories[row.id] ? 'checked' : ''} ${info.files ? '' : 'disabled'}><span><strong>${row.label}</strong><small>${info.files.toLocaleString('zh-CN')} 个文件 · ${escapeHtml(formatFileSize(info.bytes))}</small></span></label>`;
    }).join('');
    const selection = previewCacheDeleteSelection();
    const allChecked = selection.categories.length === 4;
    return `<div class="preview-cache-delete-panel" data-preview-delete-panel>
        <p class="board-settings-hint">勾选要删除的缓存分类；素材源文件、代理与无损转码产物不受影响。</p>
        ${rows}
        <div class="preview-cache-delete-foot">
            <label class="preview-cache-delete-all"><input type="checkbox" data-preview-delete-toggle="all" ${allChecked ? 'checked' : ''}><span>全选</span></label>
            <div class="board-thumbnail-actions">
                <button class="hw-btn" type="button" data-preview-delete-cancel>取消</button>
                <button class="hw-btn hw-btn-danger" type="button" data-preview-delete-confirm ${selection.files && !state.deleting ? '' : 'disabled'}><i data-lucide="${state.deleting ? 'loader-2' : 'trash-2'}"></i><span>${state.deleting ? '正在删除…' : `删除 ${selection.files.toLocaleString('zh-CN')} 个文件`}</span></button>
            </div>
        </div>
    </div>`;
}

function openPreviewCacheDeletePanel(){
    setAssetPreviewAllState({...assetPreviewAllState, deleteOpen:true, confirming:false, confirmMode:'fill', job:null, error:'', notice:''});
    renderStorageSettingsModal();
}

function cancelPreviewCacheDelete(){
    setAssetPreviewAllState({...assetPreviewAllState, deleteOpen:false, deleteCategories:{image:true, video:true, storyboard:true, other:true}});
    renderStorageSettingsModal();
}

async function confirmPreviewCacheDelete(){
    const state = assetPreviewAllState;
    if(state.deleting) return;
    const selection = previewCacheDeleteSelection();
    if(!selection.categories.length) return;
    setAssetPreviewAllState({...assetPreviewAllState, deleting:true, error:'', notice:''});
    renderStorageSettingsModal();
    try {
        const data = await apiJsonResponse(assetManagerHttp.request('/api/asset-thumbnails/delete', {
            method:'POST', credentials:'same-origin', headers:{'Content-Type':'application/json'},
            body:JSON.stringify({scope:'all', categories:selection.categories})
        }));
        const removed = Number(data.removed || 0);
        const failed = Array.isArray(data.failed) ? data.failed.length : 0;
        setAssetPreviewAllState({
            ...assetPreviewAllState,
            deleting:false,
            deleteOpen:false,
            deleteCategories:{image:true, video:true, storyboard:true, other:true},
            // 缓存已清空，上一轮任务结果不再代表当前状态，一并清掉避免并存误导。
            job:null,
            notice: failed ? `已删除 ${removed.toLocaleString('zh-CN')} 个缓存文件，${failed} 个删除失败` : `已删除 ${removed.toLocaleString('zh-CN')} 个缓存文件`,
            error:'',
        });
        renderStorageSettingsModal();
        setStatus(`已删除 ${removed} 个预览缓存文件`);
        await refreshThumbnailCacheStats();
    } catch(error){
        setAssetPreviewAllState({...assetPreviewAllState, deleting:false, error:`${error.code ? `${error.code}：` : ''}${error.message || '删除缓存失败'}`});
        renderStorageSettingsModal();
    }
}

function refreshRegistryDetailPanelDom(keepScroll=false){
    // 详情面板就地替换：不整树 render()；keepScroll 用于“同一素材详情数据到达”场景保留面板滚动。
    const panel = root.querySelector('.registry-detail-panel');
    if(!panel) return false;
    const detailScroll = panel.querySelector('.detail-scroll');
    const savedScrollTop = keepScroll && detailScroll ? detailScroll.scrollTop : 0;
    const template = document.createElement('template');
    template.innerHTML = renderRegistryDetailPanel().trim();
    const next = template.content?.firstElementChild;
    if(!next) return false;
    panel.replaceWith(next);
    if(savedScrollTop > 0) next.querySelector('.detail-scroll')?.scrollTo?.({top:savedScrollTop});
    refreshIcons();
    return true;
}

async function openRegistryAsset(id){
    setSelectedRegistryAssetId(id);
    setRegistryFocusIndex(activeRegistryVisibleAssets().findIndex(item => item.id === id));
    setRegistryDetail(registryAssets.find(item => item.id === id) || null);
    // 【修复浏览刷新】打开详情不再无条件整树 render()：网格已挂载时仅原地同步卡片选择态与详情面板，
    // 详情数据到达后同样原地更新——消除原先同步+数据到达两次连续整树重建导致的
    // “强制刷新1-2下”与视口跳顶。仅当视图未挂载（如跨页签进入）才回退整树渲染。
    if(!syncRegistrySelectionViews()) render();
    scheduleAssetTouchbarReport();
    try {
        const data = await apiJsonResponse(assetManagerApi.getRegistryAsset(id));
        if(selectedRegistryAssetId === id){
            const normalized = normalizeRegistryAsset(data.asset || {}); setRegistryDetail(normalized); if(!normalized.provenance && normalized.has_provenance !== false && normalized.id) void hydrateRegistryAssetProvenance(normalized.id, normalized);
            if(!syncRegistrySelectionViews(true)) render();
            scheduleAssetTouchbarReport();
        }
    } catch(err){ setStatus(err.message || '读取资产详情失败'); }
}

async function removeRegistryAssetRelation(assetId, relatedAssetId){
    if(!assetId || !relatedAssetId) return;
    const data = await apiJsonResponse(assetManagerApi.removeRegistryAssetRelation(assetId, relatedAssetId));
    if(data.asset) mergeRegistryAssetUpdate(data.asset);
    if(detailViewerState.open && detailViewerState.source === 'registry') renderDetailViewer();
    else render();
    setStatus('素材关联已解除');
}

async function openRegistryRelatedAsset(id){
    if(!id) return;
    const data = await apiJsonResponse(assetManagerApi.getRegistryAsset(id));
    const item = normalizeRegistryAsset(data.asset || {});
    if(!item.id) return;
    mergeRegistryAssetUpdate(item);
    setSelectedRegistryAssetId(item.id);
    setRegistryDetail(item); if(!item.provenance && item.has_provenance !== false && item.id) void hydrateRegistryAssetProvenance(item.id, item);
    if(detailViewerState.open && detailViewerState.source === 'registry'){
        // 同步切换参考画布 mediaCanvasItems 与活动检查器项，避免画布与详情栏脑裂
        syncRelatedAssetIntoDetailViewer(item);
        renderDetailViewer();
        preloadDetailViewerNeighbors();
        loadDetailViewerText();
        loadDetailTextVersions();
        loadDetailImageVersions(item);
        loadDetailViewerFileInfo();
    } else {
        render();
    }
}

async function openRegistryAssetInBoard(boardId,assetId){
    const board = assetBoardById(boardId);
    if(!board || board.system !== false || !assetId) return;
    boardFolderSelection[boardId] = '';
    boardGroupSelection[boardId] = '';
    boardReferenceCanvasSelection[boardId] = '';
    if(!board.sourceBoard) boardSourceSelection[boardId] = '';
    await activateAssetBoard(boardId);
    await refreshRegistryAssets(false);
    await openRegistryAsset(assetId);
    requestAnimationFrame(() => requestAnimationFrame(() => {
        const card = document.querySelector(`[data-registry-card="${CSS.escape(assetId)}"]`);
        card?.scrollIntoView({block:'center',inline:'center',behavior:'smooth'});
        card?.focus({preventScroll:true});
    }));
}

function renderRegistryDetailPanel(){
    if(registryDetailPanelCollapsed){
        return `<aside class="asset-panel asset-detail registry-detail-panel is-collapsed" data-registry-detail><button class="registry-detail-expand" type="button" data-registry-detail-toggle aria-expanded="false" title="展开资产详情" aria-label="展开资产详情"><i data-lucide="panel-right-open"></i><span>资产详情</span></button></aside>`;
    }
    return `<aside class="asset-panel asset-detail registry-detail-panel" data-registry-detail>${renderRegistryDetail()}</aside>`;
}

function renderRegistryDetailResizer(){
    if(registryDetailPanelCollapsed) return '';
    return `<span class="registry-detail-resizer" data-registry-detail-resizer role="separator" aria-label="拖动调整资产详情宽度" aria-orientation="vertical" aria-valuemin="280" aria-valuemax="720" aria-valuenow="${registryDetailPanelWidth}"></span>`;
}

function toggleRegistryDetailPanel(){
    setRegistryDetailPanelCollapsed(!registryDetailPanelCollapsed);
    try { localStorage.setItem(ASSET_REGISTRY_DETAIL_COLLAPSED_KEY,String(registryDetailPanelCollapsed)); } catch(_) {}
    // 【修复滚动跳顶】折叠/展开只切换根类与详情面板局部节点：网格卡片节点保持不变，
    // 布局变化由 CSS 类（registry-detail-collapsed 列宽切换）与 masonry 重排承接，
    // 不整树 render()，避免锚点恢复失败导致的视口跳顶与缩略图回退。
    root.classList.toggle('registry-detail-collapsed', (assetBoardById(activeTab)?.system === false || activeTab === 'lut') && registryDetailPanelCollapsed);
    syncRegistryDetailGridWidth();
    const panel = root.querySelector('.registry-detail-panel');
    if(!panel){ render(); return; }
    const template = document.createElement('template');
    template.innerHTML = renderRegistryDetailPanel().trim();
    const next = template.content?.firstElementChild;
    if(next){
        panel.replaceWith(next);
        refreshIcons(); hydrateVideoStoryboardImages(next);
        scheduleRegistryMasonryLayout();
    } else render();
}

function syncRegistryDetailGridWidth(){
    root?.style.setProperty('--registry-detail-width',`${registryDetailPanelCollapsed ? 44 : registryDetailPanelWidth}px`);
}

function setRegistryDetailPanelWidth(width,persist=false){
    registryDetailPanelWidth = Math.max(280,Math.min(720,Math.round(Number(width || 360))));
    syncRegistryDetailGridWidth();
    document.querySelector('[data-registry-detail-resizer]')?.setAttribute('aria-valuenow',String(registryDetailPanelWidth));
    if(persist){
        try { localStorage.setItem(ASSET_REGISTRY_DETAIL_WIDTH_KEY,String(registryDetailPanelWidth)); } catch(_) {}
    }
}

function beginRegistryDetailPanelResize(event){
    const handle = event.target.closest?.('[data-registry-detail-resizer]');
    if(!handle || event.button !== 0) return;
    event.preventDefault();
    previewState.registryDetailPanelResizeState = {pointerId:event.pointerId,startX:event.clientX,startWidth:registryDetailPanelWidth,handle};
    handle.setPointerCapture?.(event.pointerId);
    handle.classList.add('is-resizing');
    root.classList.add('registry-detail-resizing');
    document.body.style.cursor = 'ew-resize';
    document.body.style.userSelect = 'none';
}

function updateRegistryDetailPanelResize(event){
    const state = previewState.registryDetailPanelResizeState;
    if(!state || state.pointerId !== event.pointerId) return;
    setRegistryDetailPanelWidth(state.startWidth+state.startX-event.clientX);
}

function endRegistryDetailPanelResize(event){
    const state = previewState.registryDetailPanelResizeState;
    if(!state || state.pointerId !== event.pointerId) return;
    state.handle?.classList.remove('is-resizing');
    previewState.registryDetailPanelResizeState = null;
    root.classList.remove('registry-detail-resizing');
    document.body.style.removeProperty('cursor');
    document.body.style.removeProperty('user-select');
    setRegistryDetailPanelWidth(registryDetailPanelWidth,true);
}

function renderAssetDetail(item){
    if(!item) return `<div class="panel-head"><div class="panel-title"><strong>素材预览</strong><span>选择一个素材查看详情</span></div></div><div class="detail-scroll"><div class="detail-empty"><i data-lucide="image"></i><span>暂无可预览素材</span></div></div>`;
    const isImage = assetKind(item) === 'image';
    if(assetEditMode && item.id === selectedAssetId){
        return `
            <div class="panel-head">
                <div class="panel-title"><strong>编辑素材</strong><span>当前分组内直接保存</span></div>
                <div class="panel-actions">
                    <button class="hw-btn hw-btn-gold" type="button" data-asset-edit-save="${escapeAttr(item.id)}"><i data-lucide="check"></i><span>保存</span></button>
                    <button class="hw-btn hw-btn-icon" type="button" data-asset-edit-cancel title="取消"><i data-lucide="x"></i></button>
                </div>
            </div>
            <div class="detail-scroll">
                <div class="detail-media"><button class="detail-media-frame detail-media-zoomable" type="button" data-asset-preview="${escapeAttr(item.id)}" title="点击放大预览">${assetThumb(item)}</button></div>
                <div class="inline-edit-form">
                    <label class="inline-edit-field"><span>素材名称</span><input id="assetEditName" type="text" value="${escapeAttr(item.name || '')}" placeholder="素材名称"></label>
                    <div class="detail-meta-grid">
                        <div class="detail-meta"><span>类型</span><strong>${escapeHtml(assetKindLabel(item))}</strong></div>
                        <div class="detail-meta"><span>创建时间</span><strong>${escapeHtml(formatDate(item.created_at))}</strong></div>
                    </div>
                    <div class="detail-url">${escapeHtml(item.url || '')}</div>
                </div>
            </div>
        `;
    }
    return `
        <div class="panel-head">
            <div class="panel-title"><strong>素材预览</strong><span>${escapeHtml(assetKindLabel(item))}</span></div>
            <div class="panel-actions">
                <button class="hw-btn hw-btn-icon" type="button" data-asset-download="${escapeAttr(item.id)}" title="下载素材"><i data-lucide="download"></i></button>
                <button class="hw-btn hw-btn-icon" type="button" data-asset-edit-start="${escapeAttr(item.id)}" title="编辑"><i data-lucide="pencil"></i></button>
                <button class="hw-btn hw-btn-icon hw-btn-danger ${pendingDeleteAssetId === item.id ? 'detail-confirm' : ''}" type="button" data-asset-delete="${escapeAttr(item.id)}" title="${pendingDeleteAssetId === item.id ? '再次点击确认删除' : '删除'}"><i data-lucide="trash-2"></i></button>
            </div>
        </div>
        <div class="detail-scroll">
            <div class="detail-media"><button class="detail-media-frame detail-media-zoomable" type="button" data-asset-preview="${escapeAttr(item.id)}" title="点击放大预览">${assetThumb(item)}</button></div>
            <div class="detail-body">
                <input class="detail-name-input" data-asset-inline-name="${escapeAttr(item.id)}" type="text" value="${escapeAttr(item.name || 'asset')}" title="直接修改名称">
                <div class="detail-meta-grid">
                    <div class="detail-meta"><span>类型</span><strong>${escapeHtml(assetKindLabel(item))}</strong></div>
                    <div class="detail-meta"><span>创建时间</span><strong>${escapeHtml(formatDate(item.created_at))}</strong></div>
                    <div class="detail-meta"><span>资产库</span><strong>${escapeHtml(activeAssetLibrary()?.name || '资产库')}</strong></div>
                    <div class="detail-meta"><span>分组</span><strong>${escapeHtml(activeAssetCategory()?.name || '分组')}</strong></div>
                </div>
                <div class="detail-url">${escapeHtml(item.url || '')}</div>
                ${renderCollectProvenance(item)}
                ${renderProvenanceChain(item)}
                ${isImage ? `<div class="detail-caption-card">
                    <div class="detail-caption-head"><strong>智能分类</strong></div>
                    <div class="detail-classification-body">${renderClassificationChips(item, 32, {kind:'asset', libraryId:activeAssetLibraryId}) || '<span class="classification-empty">暂无智能分类，可以选中图片后点击“智能分类”。</span>'}</div>
                </div>` : ''}
                ${renderAvatarSection(item)}
            </div>
        </div>
    `;
}

function openAssetItem(id){
    const item = findAssetItem(id);
    if(item?.url) window.open(item.url, '_blank', 'noopener');
}

function detailViewerItems(source){
    if(source === 'registry') return activeRegistryVisibleAssets();
    if(source === 'asset') return currentAssetItems();
    if(source === 'workflow') return currentWorkflowItems();
    if(source === 'prompt') return currentPromptItems();
    if(source === 'localup') return localUploadItems();
    if(source === 'local') return localItemsForFolder();
    if(source === 'canvas-asset') return currentCanvasAssetItems();
    return [];
}

function detailViewerTypeLabel(type){
    return {image:'图片',video:'视频',audio:'音频',text:'文本',pdf:'PDF 文档',office:'Office 文档',workflow:'工作流',model:'3D 模型',font:'字体',lut:'LUT',other:'文件'}[type] || '文件';
}

function detailViewerNameHtml(value=''){
    return escapeHtml(value || '未命名素材').replace(/([_.-])/g, '$1<wbr>');
}

function detailViewerSyncSelection(source, item){
    if(!item) return;
    if(source === 'registry'){ setSelectedRegistryAssetId(item.id); setRegistryDetail(item); }
    else if(source === 'asset') setSelectedAssetId(item.id);
    else if(source === 'workflow') setSelectedWorkflowId(item.id);
    else if(source === 'prompt') setSelectedPromptId(item.id);
    else if(source === 'localup') setSelectedLocalUploadId(item.id);
    else if(source === 'local') setSelectedLocalId(item.id);
    else if(source === 'canvas-asset') setSelectedCanvasAssetId(item.id);
}

function detailViewerFileItem(){
    const activeId = String(detailViewerState.mediaCanvasActiveId || '');
    const current = detailMediaCanvasItems().find(value => String(value.id || '') === activeId)
        || detailViewerState.items[detailViewerState.index]
        || {};
    if(!current || detailViewerState.source === 'registry') return current;
    const assetId = detailMediaCanvasPersistId(current, detailViewerState.source);
    if(!assetId) return current;
    const registryItem = registryDetail?.id === assetId
        ? registryDetail
        : registryAssets.find(value => String(value.id || '') === String(assetId));
    if(!registryItem) return current;
    return {...registryItem, ...current, id:registryItem.id, asset_id:registryItem.id, assetId:registryItem.id};
}

function detailViewerFileKey(source, item={}){
    return `${source}:${item.id || detailViewerUrl(source, item) || item.name || ''}`;
}

function detailViewerCanRename(source){
    return ['registry','asset','workflow','localup'].includes(source);
}

/** 从已加载的本地素材库配置解析资产物理路径，不臆造不存在的路径。 */
function detailStorageRootLocation(item={}, knownLibraries=[]){
    const rootId = String(item.storage_root_id || item.assetStorageRootId || item.asset_storage_root_id || item.root_id || '').trim();
    const rootName = String(item.storage_root_name || item.storageRootName || '').trim();
    const libraries = knownLibraries.length ? knownLibraries : [
        ...(Array.isArray(storageSettingsState.localLibraries) ? storageSettingsState.localLibraries : []),
        ...(Array.isArray(storageSettingsState.extraLocalEntries) ? storageSettingsState.extraLocalEntries : []),
    ];
    const matched = libraries.find(library => rootId && String(library.id || '') === rootId)
        || libraries.find(library => rootName && (String(library.name || '') === rootName || String(library.kind || '') === rootName));
    const rootPath = String(matched?.path || '').trim();
    return rootPath ? {rootPath, rootId:rootId || String(matched.id || '')} : null;
}

function detailJoinStoragePath(rootPath, relativePath){
    const separator = String(rootPath).includes('\\') ? '\\' : '/';
    const segments = String(relativePath).split(/[\\/]+/).filter(Boolean);
    return [String(rootPath).replace(/[\\/]+$/, ''), ...segments].join(separator);
}

function detailItemStorageLocation(source, item={}, knownLibraries=[]){
    if(item.is_remote) return {value:detailViewerUrl(source, item), absolute:'', rootId:''};
    const direct = String(item.absolute_path || '').trim();
    if(direct) return {value:direct, absolute:direct, rootId:String(item.storage_root_id || '').trim()};
    const relative = String(item.canonical_relpath || item.relative_path || item.relativePath || '').trim();
    if(!relative) return {value:'位置不可用', absolute:'', rootId:''};
    const root = detailStorageRootLocation(item, knownLibraries);
    if(root){
        const absolute = detailJoinStoragePath(root.rootPath, relative);
        return {value:absolute, absolute, rootId:root.rootId};
    }
    const rootName = String(item.storage_root_name || '').trim();
    return {value:rootName ? `${rootName}/${relative}` : relative, absolute:'', rootId:''};
}

function detailViewerMetaRows(source, item, type, knownLibraries=[]){
    const extension = assetFileExtension(item).toUpperCase() || detailViewerTypeLabel(type);
    const path = detailItemStorageLocation(source, item, knownLibraries).value;
    const assetId = String(item.asset_id || item.id || '').trim();
    const {width, height, frameRate, duration, settled} = typeof resolveDetailMetaMetrics === 'function' ? resolveDetailMetaMetrics(item) : {width: Number(item.width || item.metadata?.width || 0), height: Number(item.height || item.metadata?.height || 0), frameRate: Number(item.frame_rate || item.metadata?.frame_rate || 0), duration: Number(item.duration || item.metadata?.duration || 0), settled: Boolean(item._detailMetaSettled)};
    const versionLabel = typeof formatAssetVersionLabel === 'function' ? formatAssetVersionLabel(item, type) : 'v' + String(Math.max(1, Number(item.version_count || (Array.isArray(item.versions) ? item.versions.length : 0) || item.version || 1))).padStart(3, '0');
    const fmtDur = sec => (Number.isFinite(sec) && sec > 0 ? (typeof formatMediaDuration === 'function' ? formatMediaDuration(sec) : `${Math.round(sec)}s`) : (settled ? '—' : '读取中'));
    const bitrateText = typeof formatAudioBitrate === 'function' ? formatAudioBitrate(item) : '—';
    const rows = [
        ['文件格式', extension],
        ['稳定 ID', assetId || '未关联', 'asset_id'],
        ['文件大小', formatFileSize(item.size ?? item.size_bytes ?? 0)],
        ['素材来源', detailViewerSourceLabel(source, item)],
        ['当前版本', versionLabel],
        ['修改时间', registryModifiedLabel(item)],
    ];
    let insertAt = 3;
    // 解析指标已由 resolveDetailMetaMetrics 统一读取（保持行号基线对齐）。
    if(['image','video'].includes(type)) rows.splice(insertAt++, 0, ['分辨率', width && height ? `${width} × ${height}` : (settled ? '—' : '读取中'), 'resolution']);
    if(type === 'video'){ rows.splice(insertAt++, 0, ['帧率', frameRate ? `${Number.isInteger(frameRate) ? frameRate : frameRate.toFixed(2)} fps` : (settled ? '—' : '读取中'), 'frame_rate']); rows.splice(insertAt++, 0, ['时长', fmtDur(duration), 'duration']); }
    if(type === 'audio'){ rows.splice(insertAt++, 0, ['时长', fmtDur(duration), 'duration']); rows.splice(insertAt++, 0, ['码率', bitrateText, 'bitrate']); }
    if(type === 'model' && detailViewerState.modelInfo){
        const info = detailViewerState.modelInfo;
        const dimensions = Array.isArray(info.geometry?.dimensions) ? info.geometry.dimensions : [];
        rows.splice(insertAt++, 0, ['预览方式', info.preview_source_label || '静态预览']);
        if(info.companion?.name) rows.splice(insertAt++, 0, ['伴随文件', info.companion.name]);
        if(dimensions.length === 3 && dimensions.some(Boolean)) rows.splice(insertAt++, 0, ['模型尺寸', dimensions.map(value => Number(value).toLocaleString('zh-CN')).join(' × ')]);
    }
    if(type === 'lut'){
        const lut = item.metadata?.lut || {}, grid = Number(lut.lut_3d_size) > 0 ? `${Number(lut.lut_3d_size)}³` : (Number(lut.lut_1d_size) > 0 ? `${Number(lut.lut_1d_size)} 点` : '');
        if(lut.title) rows.splice(insertAt++, 0, ['LUT 标题', String(lut.title)]); if(grid) rows.splice(insertAt++, 0, ['LUT 网格', grid]); if(Number(lut.sample_count) > 0) rows.splice(insertAt++, 0, ['采样点', String(Number(lut.sample_count))]);
    }
    if(item.canvas_title) rows.push(['所属画布', item.canvas_title]); if(path) rows.push(['存储位置', path, 'path']); return rows;
}

function renderDetailModelPipeline(info){
    const proprietary = Boolean(info?.application?.name);
    const steps = [
        ['embedded','内嵌缩略图','优先读取工程文件'],
        ['rendered','通用格式渲染','GLB / FBX / OBJ 等'],
        ['companion','伴随模型','匹配同名 FBX / GLB'],
        [proprietary ? 'logo' : 'default', proprietary ? '官方 Logo' : '默认封面', proprietary ? '无可用预览时降级' : '解析失败时显示'],
    ];
    const active = info?.preview_source || '';
    const activeIndex = steps.findIndex(([id]) => id === active);
    return `<div class="asset-detail-model-pipeline" aria-label="静态预览生成顺序">${steps.map(([id,label,detail], index) => {
        const state = !active ? 'is-pending' : id === active ? 'is-used' : index < activeIndex ? 'is-checked' : 'is-unused';
        return `<div class="${state}"><span>${index + 1}</span><p><strong>${escapeHtml(label)}</strong><small>${escapeHtml(detail)}</small></p>${id === active ? '<em>当前</em>' : ''}</div>`;
    }).join('')}</div>`;
}

function renderDetailModelMedia(source, item){
    const info = detailViewerState.modelInfo;
    const geometry = info?.geometry || {};
    const url = detailViewerUrl(source, item);
    const previewUrl = assetPreviewUrl(url, 2048, item);
    const status = detailViewerState.modelInfoLoading ? '正在分析预览来源' : detailViewerState.modelInfoError ? '预览信息不可用' : (info?.preview_source_label || '静态预览');
    const detail = detailViewerState.modelInfoLoading ? '正在检查内嵌预览、通用渲染与伴随模型' : (info?.preview_source_detail || '静态图片，不加载实时 3D 查看器');
    return `<div class="asset-detail-model-preview">
        <header><div><span>静态模型预览</span><strong>${escapeHtml(status)}</strong></div><p title="${escapeAttr(detail)}">${escapeHtml(detail)}</p></header>
        <div class="asset-detail-model-canvas">
            <img class="asset-lightbox-image" src="${escapeAttr(previewUrl)}" alt="${escapeAttr(item.name || '3D 模型静态预览')}" data-preview-fallback="${escapeAttr(assetFileExtension(item).toUpperCase() || '3D')}" draggable="false">
            <dl class="asset-detail-model-stats">
                <div><dt>面数</dt><dd>${escapeHtml(formatModelCount(geometry.faces))}</dd></div>
                <div><dt>顶点</dt><dd>${escapeHtml(formatModelCount(geometry.vertices))}</dd></div>
                <div><dt>材质</dt><dd>${escapeHtml(formatModelCount(geometry.materials))}</dd></div>
            </dl>
        </div>
        ${renderDetailModelPipeline(info)}
    </div>`;
}

export { openEpisodePipelineFromAsset, previewCacheStats, previewCacheDeleteSelection, renderPreviewCacheDeletePanel, openPreviewCacheDeletePanel, cancelPreviewCacheDelete, confirmPreviewCacheDelete, refreshRegistryDetailPanelDom, openRegistryAsset, removeRegistryAssetRelation, openRegistryRelatedAsset, openRegistryAssetInBoard, renderRegistryDetailPanel, renderRegistryDetailResizer, toggleRegistryDetailPanel, syncRegistryDetailGridWidth, setRegistryDetailPanelWidth, beginRegistryDetailPanelResize, updateRegistryDetailPanelResize, endRegistryDetailPanelResize, renderAssetDetail, openAssetItem, detailViewerItems, detailViewerTypeLabel, detailViewerNameHtml, detailViewerSyncSelection, detailViewerFileItem, detailViewerFileKey, detailViewerCanRename, detailStorageRootLocation, detailJoinStoragePath, detailItemStorageLocation, detailViewerMetaRows, renderDetailModelPipeline, renderDetailModelMedia };
