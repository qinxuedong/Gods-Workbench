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

import {GW_DEFERRED} from './state.js';
import {gwCall} from './domain-gate.js';
import {ASSET_BOARD_SETTINGS_KEY} from './registry-constants.js';
import {cancelActiveBoardMigration, hydrateBoardMigrationMirror, isDefaultBoardSourceName} from './registry-filters-board.js';
import {refreshRegistryAssets} from './registry-filters-preview.js';
import {reorderLocalLibraries} from './registry-filters-query.js';
import {attachRegistryPreviewWatchdog, replaceImageWithPreviewUnavailable, setWorkspaceContext} from './registry-filters-source.js';
import {assetOrganizeTargetFromKey} from './registry-filters-structure.js';
import {setStatus} from './registry-filters-tree.js';
import {render} from './registry-filters-virtual.js';
import {openRegistryStructureReferenceCanvasDetail} from './registry-grid-folder.js';
import {queueRegistryPreviewCold, scheduleRegistryOverviewStatsLayout} from './registry-grid-group.js';
import {scheduleRegistryPreviewRetry} from './registry-grid-source.js';
import {clearRegistryPreviewWatchdog, syncRegistryMetaTagsPanelDom, withPreviewFallbackUrl} from './registry-grid.js';
import {assetTabsEl, invalidateAllowedRootMutation, uploadInput} from './registry-helpers.js';
import {stopRegistryAutomaticIndexPolling} from './registry-index-jobs.js';
import {prioritizedRegistryPreviewCall} from './registry-selection-board.js';
import {root, saveRegistryBrowseSession} from './registry-session.js';
import {detailViewerState, registryAssets, selectedPromptIds, setDetailMediaLibraryDragId, setRegistryCoverflowBoardId, setSelectedPromptId} from './registry-state-group.js';
import {activeTab, localLibraryDragId, registrySelectedIds, registrySessionReady, setLocalLibraryDragBlockUntil, setLocalLibraryDragId} from './registry-state-structure.js';
import {assetHoverPreviewMedia, assetOrganizeDrag, assetOrganizeDropHint, boardMigrationState, boardSourceState, registryMetaTagsPanelOpen, registryPreviewScheduleRevision, setAssetOrganizeDrag, setBoardNavigationState, setRegistryMetaTagsPanelOpen, setRegistryMetaTagsSaveError} from './registry-state.js';
import {openRegistryAssetFromGlobalSearch} from './registry-tree-rack.js';
import {handleAssetTreeCrumbClick} from './registry-tree-tree.js';
import {assetOrganizeIsMineTree} from './registry-tree.js';

window.addEventListener('storage', event => {

    if(event.key === 'prompt_source_settings_v1'){
        if(activeTab !== 'prompts') return;
        setSelectedPromptId('');
        selectedPromptIds.clear();
        render();
        return;
    }
    if(event.key === ASSET_BOARD_SETTINGS_KEY || event.key === null){
        setBoardNavigationState(null);
        if(boardMigrationState.running) return;
        hydrateBoardMigrationMirror();
        render();
        return;
    }
});
document.addEventListener('gw-workspace-changed', event => setWorkspaceContext(event.detail));
window.addEventListener('gw:asset-coverflow-change', event => {
    gwCall('media-canvas', 'handleCoverflowChange', event);
});
window.addEventListener('gw:asset-coverflow-add-to-reference-canvas', event => {
    gwCall('media-canvas', 'handleCoverflowAddToReferenceCanvas', event);
});
window.addEventListener('gw:asset-coverflow-request-edit', event => {
    gwCall('coverflow-bridge', 'openRegistryCoverflowAssetInEditor', event.detail || {}).catch(err => setStatus(err.message || '无法打开 Coverflow 图片编辑模式'));
});
window.addEventListener('gw:asset-coverflow-status', event => {
    const message = String(event.detail?.message || '').trim();
    if(message) setStatus(message);
});
window.addEventListener('gw:asset-coverflow-closed', event => {
    if(event.detail?.mode === 'editor'){ gwCall('coverflow-bridge', 'setDetailMediaCanvasCoverflowVisible', false); }
    if(String(event.detail?.mode || '') === 'fullscreen'){
        setRegistryCoverflowBoardId('');
        try { window.parent?.GWAssetTreeHost?.onCoverflowClose?.(event.detail); } catch(_) {}
    }
});
function beginAssetOrganizeDrag(event){
    const folderRow = event.target.closest?.('[data-asset-tree-drag]');
    if(folderRow){
        if(!assetOrganizeIsMineTree()){ event.preventDefault(); return; }
        const target = assetOrganizeTargetFromKey(folderRow.dataset.assetTreeDrag || '');
        if(!target || target.isRoot){ event.preventDefault(); return; }
        setAssetOrganizeDrag({kind:'folder', key:target.key, rootId:target.rootId, path:target.path, assetIds:[]});
        event.dataTransfer?.setData('application/x-gw-organize', target.path);
        event.dataTransfer.effectAllowed = 'move';
        folderRow.classList.add('is-organize-dragging');
        return;
    }
    const card = event.target.closest?.('[data-registry-drag]');
    if(!card) return;
    // 系统资源视图里的卡片同样带 draggable，这里显式取消拖拽，避免出现拖不动的幽灵影子
    if(!assetOrganizeIsMineTree()){ event.preventDefault(); return; }
    const assetId = String(card.dataset.registryDrag || '');
    if(!assetId){ event.preventDefault(); return; }
    const ids = registrySelectedIds.has(assetId) ? [...registrySelectedIds] : [assetId];
    setAssetOrganizeDrag({kind:'assets', key:'', rootId:'', path:'', assetIds:ids});
    event.dataTransfer?.setData('application/x-gw-organize', ids.join('\n'));
    event.dataTransfer?.setData('text/plain', ids.join('\n'));
    event.dataTransfer.effectAllowed = 'move';
    card.classList.add('is-organize-dragging');
    try { if(window.parent !== window) window.parent.GWAssetDragState = assetOrganizeDrag; } catch(_) {}
}
window.addEventListener('gw:asset-structure-reference-canvas-open', event => {
    try {
        openRegistryStructureReferenceCanvasDetail(event.detail || {});
    } catch(err) {
        setStatus(err.message || '无法打开结构参考画布');
    }
});
document.addEventListener('error', event => {
    const progressive = event.target?.closest?.('img[data-detail-media-progressive]');
    if(progressive){
        const originalSrc = progressive.dataset.detailMediaOriginalSrc || '';
        const node = progressive.closest?.('[data-detail-media-canvas-node]');
        const badge = node?.querySelector?.('[data-detail-progressive-badge]');
        if(progressive.dataset.detailMediaPreviewFailed !== '1' && originalSrc && progressive.getAttribute('src') !== originalSrc){
            progressive.dataset.detailMediaPreviewFailed = '1';
            progressive.dataset.detailMediaProgressive = 'fallback-original';
            if(badge){
                badge.hidden = false;
                badge.dataset.state = 'loading';
                const textNode = badge.querySelector('span:last-child');
                if(textNode) textNode.textContent = '预览失败，正在加载原图…';
            }
            progressive.src = originalSrc;
            return;
        }
        progressive.dataset.detailMediaProgressive = 'error';
        if(badge){
            badge.hidden = false;
            badge.dataset.state = 'error';
            const textNode = badge.querySelector('span:last-child');
            if(textNode) textNode.textContent = '图片加载失败';
        }
    }
    const original = event.target?.closest?.('img[data-detail-media-preview-fallback]');
    if(original){
        const fallbackUrl = original.dataset.detailMediaPreviewFallback || '';
        original.removeAttribute('data-detail-media-preview-fallback');
        if(fallbackUrl && original.src !== fallbackUrl) original.src = fallbackUrl;
        return;
    }
    const image = event.target?.closest?.('img[data-preview-fallback]');
    if(!image) return;
    if(queueRegistryPreviewCold(image)){ event.stopPropagation(); return; }
    if(image.dataset.jxlFallbackAttempted !== '1'){
        const fallbackUrl = withPreviewFallbackUrl(image.getAttribute('src') || image.src || '', image);
        if(fallbackUrl){
            event.stopPropagation();
            image.dataset.jxlFallbackAttempted = '1';
            attachRegistryPreviewWatchdog(image, registryPreviewScheduleRevision);
            image.src = fallbackUrl;
            return;
        }
    }
    if(scheduleRegistryPreviewRetry(image)){ event.stopPropagation(); return; }
    clearRegistryPreviewWatchdog(image);
    // 微任务内替换为可见失败占位，确保目标 img 上的队列 error 监听先同步释放并发槽位。
    queueMicrotask(() => replaceImageWithPreviewUnavailable(image));
}, true);
root.addEventListener('pointerover', event => {
    const thumb = event.target?.closest?.('.asset-grid .asset-thumb');
    if(!thumb || thumb.contains(event.relatedTarget)) return;
    gwCall('preview', 'startAssetHoverPreview', event.target);
});
root.addEventListener('pointerout', event => {
    const thumb = event.target?.closest?.('.asset-grid .asset-thumb');
    if(!thumb || thumb.contains(event.relatedTarget)) return;
    if(assetHoverPreviewMedia && thumb.contains(assetHoverPreviewMedia)) gwCall('preview', 'stopAssetHoverPreview');
});
document.querySelector('.asset-breadcrumbs .asset-heading-row')?.addEventListener('click', event => {
    // 面包屑位于 assetManagerRoot 外，根节点的点击委托无法接收这里的点击。
    const crumb = event.target.closest?.('[data-asset-tree-crumb]');
    if(crumb) handleAssetTreeCrumbClick(crumb.dataset.assetTreeCrumb || '');
});
document.addEventListener('click', event => {
    if(registryMetaTagsPanelOpen && !event.target?.closest?.('[data-registry-meta-tags-control]')){
        setRegistryMetaTagsPanelOpen(false);
        setRegistryMetaTagsSaveError('');
        syncRegistryMetaTagsPanelDom();
        render();
    }
});
window.addEventListener('gw:shortcut-preview', event => {
    if(detailViewerState.open) return;
    const card=event.detail?.item?.closest?.('[data-registry-card]');
    const assetId=String(card?.dataset?.registryCard || '');
    if(!assetId || assetId.startsWith('structure:')) return;
    if(!registryAssets.some(item=>String(item.id || '')===assetId)) return;
    prioritizedRegistryPreviewCall('showDetailPreview','registry',assetId);
});
window.addEventListener('resize', () => { scheduleRegistryOverviewStatsLayout(); });
document.addEventListener('focusout', event => {
    const input = event.target?.closest?.('[data-asset-organize-rename-input]');
    // 输入框随重绘被摘除时也会触发 focusout，已断连的节点不得再提交一次
    if(!input || !input.isConnected) return;
    const target = assetOrganizeTargetFromKey(input.dataset.assetOrganizeRenameInput || '');
    if(target) void gwCall('organize', 'commitAssetOrganizeRename', target, input.value);
});
document.addEventListener('dragleave', event => {
    const viewport = event.target.closest?.('[data-detail-media-canvas-viewport]');
    if(viewport && !viewport.contains(event.relatedTarget)) viewport.classList.remove('is-asset-drag-over');
});
document.addEventListener('dragend', () => {
    setDetailMediaLibraryDragId('');
    document.querySelector('[data-detail-media-canvas-viewport]')?.classList.remove('is-asset-drag-over');
});
document.addEventListener('auxclick', event => {
    if(event.button === 1 && event.target.closest?.('[data-detail-media-canvas-viewport],.asset-image-editor-stage')) event.preventDefault();
});
root.addEventListener('dragstart', event => {
    const tab = event.target.closest?.('[data-local-library-drag]');
    if(!tab) return;
    setLocalLibraryDragId(tab.dataset.localLibraryDrag || '');
    event.dataTransfer?.setData('text/plain', localLibraryDragId);
    event.dataTransfer.effectAllowed = 'move';
    tab.classList.add('dragging');
});
root.addEventListener('dragover', event => {
    const lutZone = event.target.closest?.('[data-lut-dropzone]');
    if(lutZone){
        event.preventDefault();
        lutZone.classList.add('is-drag-over');
        return;
    }
    const libraryTab = event.target.closest?.('[data-local-library-tab]');
    if(localLibraryDragId && libraryTab){
        event.preventDefault();
        event.dataTransfer.dropEffect = 'move';
        return;
    }
    const drop = event.target.closest?.('#assetDrop, #localUploadDrop, #workflowDrop');
    if(!drop) return;
    event.preventDefault();
    drop.classList.add('drag-over');
});
root.addEventListener('dragleave', event => {
    const lutZone = event.target.closest?.('[data-lut-dropzone]');
    if(lutZone && (!event.relatedTarget || !lutZone.contains(event.relatedTarget))){
        lutZone.classList.remove('is-drag-over');
    }
    event.target.closest?.('#assetDrop, #localUploadDrop, #workflowDrop')?.classList.remove('drag-over');
});
root.addEventListener('drop', event => {
    const lutZone = event.target.closest?.('[data-lut-dropzone]');
    if(lutZone && !assetOrganizeDrag && !localLibraryDragId){
        event.preventDefault();
        lutZone.classList.remove('is-drag-over');
        const files = event.dataTransfer?.files;
        if(files?.length) void gwCall('lut', 'importLutFiles', files);
        return;
    }
    const libraryTab = event.target.closest?.('[data-local-library-tab]');
    if(localLibraryDragId && libraryTab){
        event.preventDefault();
        const changed = reorderLocalLibraries(localLibraryDragId, libraryTab.dataset.localLibraryTab || '');
        setLocalLibraryDragBlockUntil(Date.now() + 500);
        setLocalLibraryDragId('');
        if(changed) gwCall('settings', 'saveLocalLibrarySettings').then(() => render()).catch(err => setStatus(err.message || '保存素材库排序失败'));
        else render();
        return;
    }
    const drop = event.target.closest?.('#assetDrop, #localUploadDrop, #workflowDrop');
    if(!drop) return;
    event.preventDefault();
    drop.classList.remove('drag-over');
    if(drop.id === 'localUploadDrop') gwCall('upload', 'uploadLocalAssets', event.dataTransfer.files);
    else if(drop.id === 'workflowDrop') gwCall('upload', 'uploadWorkflowFiles', event.dataTransfer.files).catch(err => setStatus(err.message || '上传失败'));
    else gwCall('upload', 'uploadFiles', event.dataTransfer.files).catch(err => setStatus(err.message || '上传失败'));
});
root.addEventListener('dragleave', event => {
    if(!assetOrganizeDropHint?.row) return;
    if(event.target?.closest?.('.asset-tree-row') === assetOrganizeDropHint.row) gwCall('organize', 'clearAssetOrganizeDropHint');
});
root.addEventListener('drop', event => {
    if(!assetOrganizeDrag) return;
    event.preventDefault();
    void gwCall('organize', 'dropAssetOrganize', event);
});
uploadInput?.addEventListener('change', event => {
    const files = event.target.files;
    if(files?.length){
        if(activeTab === 'local') gwCall('upload', 'uploadLocalAssets', files);
        else if(activeTab === 'workflows') gwCall('upload', 'uploadWorkflowFiles', files).catch(err => setStatus(err.message || '上传失败'));
        else gwCall('upload', 'uploadFiles', files).catch(err => setStatus(err.message || '上传失败'));
    }
    event.target.value = '';
});
assetTabsEl?.addEventListener('keydown', event => {
    const current = event.target.closest?.('[data-tab]');
    if(!current || !['ArrowLeft','ArrowRight','Home','End'].includes(event.key)) return;
    event.preventDefault();
    const tabs = [...assetTabsEl.querySelectorAll('[data-tab]')];
    const index = tabs.indexOf(current);
    const nextIndex = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 : (index + (event.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length;
    tabs[nextIndex]?.focus();
    tabs[nextIndex]?.click();
});
window.addEventListener('gw:omnibar-result-select', (event) => {
    const detail = event?.detail || {};
    const result = detail.result || {};
    const assetId = result.asset_id || result.id;
    let targetTime = null;
    if (result.start_sec != null) targetTime = Number(result.start_sec);
    else if (result.time != null) targetTime = Number(result.time);
    else if (typeof result.href === 'string' && result.href.includes('#t=')) {
        const match = result.href.match(/#t=([\d.]+)/);
        if (match) targetTime = Number(match[1]);
    }
    if (assetId) {
        openRegistryAssetFromGlobalSearch(assetId, targetTime).catch(err => {
            console.error(err);
            setStatus(err.message || '打开素材失败');
        });
    }
});
window.addEventListener('pagehide', () => {
    stopRegistryAutomaticIndexPolling();
    saveRegistryBrowseSession();
    GW_DEFERRED.lut?.cancelLutAsyncOperations?.();
    GW_DEFERRED.recycle?.invalidateRecycleOperations?.();
    invalidateAllowedRootMutation();
    GW_DEFERRED.organize?.invalidateResourceFolderAction?.();
    cancelActiveBoardMigration();
});
window.addEventListener('message', event => {
    if(event.origin !== window.location.origin) return;
    if(event.data?.type === 'gw-permissions-section-leave'){
        invalidateAllowedRootMutation();
        GW_DEFERRED.organize?.invalidateResourceFolderAction?.();
    }
});
document.addEventListener('click', () => {
    if(registrySessionReady) setTimeout(saveRegistryBrowseSession, 250);
});
document.addEventListener('gw-transfer-completed', () => {
    void refreshRegistryAssets(false)
        .then(() => render())
        .catch(error => setStatus(`传输已完成，但资产列表刷新失败：${error?.message || '请手动刷新'}`));
});
document.addEventListener('input', event => {
    if(event.target?.id === 'boardSourceName'){
        const nextName = String(event.target.value || '');
        boardSourceState.name = nextName;
        boardSourceState.nameCustom = !isDefaultBoardSourceName(nextName);
        return;
    }
    if(event.target?.id === 'boardSourcePath'){
        const nextPath = String(event.target.value || '');
        boardSourceState.path = nextPath;
        if(nextPath.trim() !== boardSourceState.pickedValidatedPath){
            boardSourceState.pickedValidatedPath = '';
        }
        return;
    }
});

export { beginAssetOrganizeDrag };
