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

import {setProvenanceNavigateHandler} from './provenance.js';
import {gwCall} from './domain-gate.js';
import {ASSET_DETAIL_MEDIA_COVERFLOW_VISIBLE_KEY, assetOrganizeUndoStack} from './registry-constants.js';
import {canRunShotVectorJob} from './registry-filters-board.js';
import {resumeRegistryAutomaticIndexPolling, runContentLabelJob, runContentLabelJobForSelected, showRegistryUnavailableDetailNotice} from './registry-filters-detail.js';
import {validateRegistrySession} from './registry-filters-facet.js';
import {navigateProvenanceNode, runShotVectorJob, tryApplyRegistrySnapshot} from './registry-filters-filter.js';
import {registryReachedLoadMoreBoundary, registryVisibleViewportHeight} from './registry-filters-folder.js';
import {gwSetMountedRootAssetsHidden, loadMoreRegistryAssets} from './registry-filters-font.js';
import {refreshRegistryAssets} from './registry-filters-preview.js';
import {updateSearchQueryFromInput} from './registry-filters-query.js';
import {assetOrganizeFolderLabel, gwAssetTreeSnapshot} from './registry-filters-rack.js';
import {renderBoardNavigation} from './registry-filters-source.js';
import {assetOrganizeTargetFromKey, assetOrganizeVisibilityTargetFromKey} from './registry-filters-structure.js';
import {assetOrganizeDefaultRootId, setStatus} from './registry-filters-tree.js';
import {gwAssetTreeCreateFolder, gwAssetTreeDeleteFolder} from './registry-filters-version.js';
import {render} from './registry-filters-virtual.js';
import {registryPageScrollY, syncRegistryScrollTopButton} from './registry-filters.js';
import {assetOrganizeUndoLast, getShotVectorStatus, submitContentLabelJob} from './registry-grid-board.js';
import {isBackquoteKey} from './registry-grid-folder.js';
import {assetOrganizeAskConflict, clearRegistryPreviewWarmUrls, disconnectRegistryPreviewScheduling} from './registry-grid-group.js';
import {scheduleRegistryPreviewImages, updateRegistryVirtualWindow} from './registry-grid-query.js';
import {gwAssetVirtualGridRelayout, scheduleRegistryVirtualWindow} from './registry-grid-source.js';
import {cancelRegistryPreviewWorkForScopeChange, captureRegistryPreviewImages, syncRegistryMetaTagsPanelDom} from './registry-grid.js';
import {SEARCH_INPUT_IDS, canManageAllowedRoots, embeddedSettingsPage, registryPreviewImageCache} from './registry-helpers.js';
import {syncRegistrySelectionDom} from './registry-selection-group.js';
import {closeRegistrySelectMenus, scheduleRegistryMasonryLayout, toggleRegistryGroupCollapse, toggleRegistrySelectMenu} from './registry-selection.js';
import {assetBoardById, root, saveRegistryBrowseSession, saveRegistrySnapshot} from './registry-session.js';
import {detailViewerState, registryAssets, registryManageMode, registryRecycleBinState, registrySelectionAnchorId, setDetailMediaCanvasCoverflowVisibleValue, setRegistryManageMode, setRegistrySelectionAnchorId} from './registry-state-group.js';
import {activeTab, inboxBadgeTimer, lastSearchCompositionEndAt, registryAutoPollTimer, registrySelectedIds, registrySessionGeneration, registrySessionNeedsRender, registrySessionSelection, registrySessionSuspended, searchCompositionActive, searchRenderTimer, setLastSearchCompositionEndAt, setRegistrySelectedIds, setRegistrySessionGeneration, setRegistrySessionNeedsRender, setRegistrySessionSelection, setRegistrySessionSuspended, setSearchCompositionActive, setSearchRenderTimer, storageSettingsState} from './registry-state-structure.js';
import {assetOrganizeDrag, assetPreviewAllState, boardFolderCreateState, boardSourceState, projectDirectoryTemplateManagerState, registryLoading, registryMetaTagsPanelOpen, registrySessionScroll, serverDirectoryBrowserState, setAssetOrganizeDrag, setLocalCaptionPrompt, setLocalClassifyPrompt, setRegistryMetaTagsPanelOpen, setRegistryMetaTagsSaveError, setRegistrySessionScroll, setServerDirectoryBrowserState, thumbnailCacheSwitchState, thumbnailGeneratorState} from './registry-state.js';
import {applyRegistrySelectValue} from './registry-tree-rack.js';
import {gwAssetTreeActivate, gwAssetTreeCommitRename, gwAssetTreeMoveAssets, gwAssetTreeMoveFolder, gwAssetTreeOpenInSystem, toggleAssetTreeNode} from './registry-tree-tree.js';

function registryPageScrollTarget(event){
    const target = event?.target;
    const isDocumentScroll = !target || target === document || target === document.documentElement || target === document.body;
    if(!isDocumentScroll) return null;
    if(activeTab !== 'registry' && assetBoardById(activeTab)?.system !== false) return null;
    if(registryLoading) return null;
    const area = root?.querySelector?.('.registry-assets-scroll');
    if(!area || typeof area.getBoundingClientRect !== 'function') return null;
    const rect = area.getBoundingClientRect();
    const viewportHeight = Math.max(1, Number(window.innerHeight) || 768);
    const visible = Math.min(viewportHeight, Number(rect.bottom) || 0) - Math.max(0, Number(rect.top) || 0);
    return visible > 0 ? area : null;
}
function scheduleSearchRender(id, pos=0, delay=140){
    clearTimeout(searchRenderTimer);
    setSearchRenderTimer(setTimeout(() => {
        gwCall('organize', 'clearSearchSelection', id);
        const restoreFocus = () => requestAnimationFrame(() => {
            const input = document.getElementById(id);
            input?.focus();
            try { input?.setSelectionRange?.(pos, pos); } catch(_) {}
        });
        if(id === 'registrySearch'){
            refreshRegistryAssets(true).then(restoreFocus).catch(err => setStatus(err.message || '筛选失败'));
            return;
        }
        render();
        restoreFocus();
    }, Math.max(0, delay)));
}
function assetOrganizeDropZoneFor(row, clientY, isRoot){
    if(isRoot) return 'into';
    const bounds = row.getBoundingClientRect();
    const ratio = (clientY - bounds.top) / Math.max(1, bounds.height);
    // 上下 26% 视为「插到这一层」，中间视为「放进去」——两种落点视觉与语义都要区分
    return ratio < 0.26 || ratio > 0.74 ? 'insert' : 'into';
}
function assetOrganizeDropTargetFor(event){
    const row = event.target.closest?.('.asset-tree-row');
    if(!row || !row.closest('.asset-tree-panel')) return null;
    if(!assetOrganizeDrag) return null;
    const target = assetOrganizeTargetFromKey(row.dataset.assetTreeNode || '');
    if(!target) return null;
    if(assetOrganizeDrag.kind === 'folder'){
        // 不允许把文件夹拖进自己或自己的子目录
        if(target.path === assetOrganizeDrag.path) return null;
        if(target.path.startsWith(`${assetOrganizeDrag.path}/`)) return null;
    }
    return {row, target};
}
function endAssetOrganizeDrag(){
    setAssetOrganizeDrag(null);
    try { if(window.parent !== window) window.parent.GWAssetDragState = null; } catch(_) {}
    gwCall('organize', 'clearAssetOrganizeDropHint');
    document.querySelectorAll('.is-organize-dragging').forEach(el => el.classList.remove('is-organize-dragging'));
}
try {
    setDetailMediaCanvasCoverflowVisibleValue(localStorage.getItem(ASSET_DETAIL_MEDIA_COVERFLOW_VISIBLE_KEY) === 'true');
} catch(_) {}
function editImageShortcutModalOpen(){
    return Boolean(storageSettingsState.open || registryRecycleBinState.open || thumbnailGeneratorState.open
        || projectDirectoryTemplateManagerState.open || boardSourceState.open || boardFolderCreateState.open
        || thumbnailCacheSwitchState.open || serverDirectoryBrowserState.open || assetPreviewAllState.confirming
        || assetPreviewAllState.deleteOpen || detailViewerState.mediaLutMenu?.open
        || document.querySelector('[data-video-storyboard-overlay],[data-detail-media-lut-layer],#storageSettingsOverlay,#boardCreateOverlay,#boardSourceOverlay,#boardEditOverlay,#boardFolderCreateOverlay,#thumbnailGeneratorOverlay,#registryRecycleOverlay,#registryRecycleBinOverlay,#projectDirectoryTemplateManagerOverlay,#assetOrganizeDialog'));
}
function isBackquoteShortcut(event){
    return isBackquoteKey(event)
        && !event.ctrlKey && !event.metaKey && !event.altKey && !event.isComposing;
}
window.GWAssetRegistrySnapshot = Object.freeze({save:saveRegistrySnapshot, apply:tryApplyRegistrySnapshot});
window.GWAssetTreeBridge = Object.freeze({snapshot:gwAssetTreeSnapshot, activate:gwAssetTreeActivate});
window.GWAssetVirtualGridHost = Object.freeze({relayout: gwAssetVirtualGridRelayout});
window.GWAssetOrganizeBridge = Object.freeze({
    toggleExpand: toggleAssetTreeNode,
    canOrganize: key => Boolean(assetOrganizeTargetFromKey(key)),
    getTarget: key => assetOrganizeTargetFromKey(key),
    canToggleAssetsVisibility: key => Boolean(assetOrganizeVisibilityTargetFromKey(key)),
    setMountedRootAssetsHidden: gwSetMountedRootAssetsHidden,
    canRunShotVectorJob,
    getShotVectorStatus,
    runShotVectorJob,
    runContentLabelJob,
    runContentLabelJobForSelected,
    submitContentLabelJob,
    canManageResourceFolders: canManageAllowedRoots,
    executeResourceFolderAction: (rootTarget, action) => gwCall('organize', 'executeResourceFolderAction', rootTarget, action, {source:'sidebar'}),
    openInSystem: gwAssetTreeOpenInSystem,
    createFolder: gwAssetTreeCreateFolder,
    commitRename: gwAssetTreeCommitRename,
    deleteFolder: gwAssetTreeDeleteFolder,
    moveFolder: gwAssetTreeMoveFolder,
    moveAssets: gwAssetTreeMoveAssets,
    undoLast: assetOrganizeUndoLast,
    getSelectedAssetIds: () => Array.from(registrySelectedIds),
    defaultRootId: () => assetOrganizeDefaultRootId(),
    askConflict: assetOrganizeAskConflict,
    hasUndo: () => assetOrganizeUndoStack.length > 0,
    folderLabel: key => assetOrganizeFolderLabel(assetOrganizeTargetFromKey(key)),
});
if(!embeddedSettingsPage){
    renderBoardNavigation();
    if(document.readyState !== 'loading') tryApplyRegistrySnapshot();
}
setProvenanceNavigateHandler(navigateProvenanceNode, {navigableKinds:['asset', 'task', 'reference']});
window.GWAssetSessionLifecycle = Object.freeze({
    async suspend(){
        setRegistrySessionGeneration(registrySessionGeneration + (1));
        setRegistrySessionScroll({
            page:Number(document.scrollingElement?.scrollTop || window.scrollY || 0),
            container:Number(root.querySelector('.registry-assets-scroll')?.scrollTop || 0),
        });
        const liveSelection = {
            ids:[...registrySelectedIds].map(id => String(id || '')).filter(Boolean),
            anchor:String(registrySelectionAnchorId || ''),
            manageMode:Boolean(registryManageMode),
        };
        // Another route/focus handler can clear transient UI state before the shell
        // calls suspend; keep the latest explicit selection snapshot in that case.
        if(liveSelection.ids.length || !registrySessionSelection) ((__gw_new) => (setRegistrySessionSelection(__gw_new), __gw_new))(liveSelection);
        setRegistrySessionSuspended(true);
        cancelRegistryPreviewWorkForScopeChange();
        disconnectRegistryPreviewScheduling();
        clearInterval(registryAutoPollTimer); clearInterval(inboxBadgeTimer);
        // Keep successful images from previously visited folders and virtualized
        // rows; only refresh entries represented by the currently mounted DOM.
        captureRegistryPreviewImages(true);
    },
    async resume(){
        const generation = ((__gw_new) => (setRegistrySessionGeneration(__gw_new), __gw_new))(registrySessionGeneration + 1);
        const valid = await validateRegistrySession(generation);
        if(generation !== registrySessionGeneration) return null;
        if(valid === false){
            setRegistrySessionSelection(null);
            registryPreviewImageCache.clear();
            registryPreviewImageCache.__registryPreviewMetadata?.clear();
            clearRegistryPreviewWarmUrls();
            try {
                sessionStorage.removeItem('gw_asset_registry_snapshot_v1');
                sessionStorage.removeItem('gw.registry.browse.session');
                sessionStorage.removeItem('gw.registry.browse.route.pending');
            } catch(_) {}
        } else if(valid === true && registrySessionSelection){
            // Route controllers can clear the transient checkbox UI while the iframe
            // is hidden. Restore only IDs still present in the authority-validated view.
            const available = new Set(registryAssets.map(item => String(item?.id || '')).filter(Boolean));
            const retainedIds = registrySessionSelection.ids.filter(id => available.has(id));
            setRegistrySelectedIds(new Set(retainedIds));
            setRegistrySelectionAnchorId(retainedIds.includes(registrySessionSelection.anchor)
                ? registrySessionSelection.anchor : '');
            setRegistryManageMode(retainedIds.length > 0 && registrySessionSelection.manageMode);
            setRegistrySessionSelection(null);
            syncRegistrySelectionDom();
        }
        return valid;
    },
    visible(){
        const wasSuspended = registrySessionSuspended;
        setRegistrySessionSuspended(false);
        if(wasSuspended) resumeRegistryAutomaticIndexPolling();
        if(registrySessionNeedsRender){ setRegistrySessionNeedsRender(false); render(); }
        scheduleRegistryVirtualWindow();
        updateRegistryVirtualWindow(true);
        scheduleRegistryMasonryLayout();
        scheduleRegistryPreviewImages();
        showRegistryUnavailableDetailNotice();
        const restoreScroll = () => {
            if(registrySessionSuspended) return;
            const scroll = root.querySelector('.registry-assets-scroll');
            if(scroll) scroll.scrollTop = registrySessionScroll.container;
            window.scrollTo?.(0, registrySessionScroll.page);
        };
        restoreScroll();
        requestAnimationFrame(() => { restoreScroll(); requestAnimationFrame(restoreScroll); });
    },
});
function scrollRegistryAssetsToTop(scrollRoot){
    if(!scrollRoot) return;
    const selfScrollable = Number(scrollRoot.scrollHeight) - Number(scrollRoot.clientHeight) > 8;
    const hasContainerScroll = Number(scrollRoot.scrollTop) > 1;
    if(selfScrollable && hasContainerScroll){
        scrollRoot.scrollTop = 0;
    }
    const pageStart = Number(scrollRoot.dataset.registryPageScrollStart);
    const target = Math.max(0, Number.isFinite(pageStart)
        ? pageStart
        : registryPageScrollY() + Number(scrollRoot.getBoundingClientRect().top || 0));

    // 解除容器/文档分支互斥：容器未滚动或清零后文档仍越过资产区起点时一并复位文档滚动，避免吞掉页面级回顶点击。
    if(!selfScrollable || !hasContainerScroll || registryPageScrollY() > target + 1){
        const pageScroller = document.scrollingElement || document.documentElement;
        if(pageScroller && registryPageScrollY() > target) pageScroller.scrollTop = target;
    }
    syncRegistryScrollTopButton();
}
function allowAssetOrganizeDrop(event){
    const hit = assetOrganizeDropTargetFor(event);
    if(!hit) return;
    event.preventDefault();
    if(event.dataTransfer) event.dataTransfer.dropEffect = 'move';
    const zone = assetOrganizeDropZoneFor(hit.row, event.clientY, hit.target.isRoot);
    const bounds = hit.row.getBoundingClientRect();
    gwCall('organize', 'applyAssetOrganizeDropHint', hit.row, zone, (event.clientY - bounds.top) < bounds.height / 2);
}
function handleRegistryGovernanceClicks(event, target){
const scrollTopButton = target.closest?.('[data-registry-scroll-top]');
if(scrollTopButton){
        event.preventDefault();
        event.stopPropagation();
        scrollRegistryAssetsToTop(scrollTopButton.closest('.registry-assets-scroll'));
        return true;
    }
const groupCollapseButton = target.closest?.('[data-registry-group-toggle]');
if(groupCollapseButton){
        event.preventDefault();
        event.stopPropagation();
        toggleRegistryGroupCollapse(groupCollapseButton);
        return true;
    }
const governanceOpenTarget = target.closest?.('[data-governance-open]');
if(governanceOpenTarget){
        gwCall('governance', 'openGovernanceDrawer', governanceOpenTarget);
        return true;
    }
const registryMetaTagsToggle = target.closest?.('[data-registry-meta-tags-toggle]');
if(registryMetaTagsToggle){
        event.preventDefault();
        event.stopPropagation();
        closeRegistrySelectMenus();
        setRegistryMetaTagsPanelOpen(!registryMetaTagsPanelOpen);
        if(!registryMetaTagsPanelOpen) ((__gw_new) => (setRegistryMetaTagsSaveError(__gw_new), __gw_new))('');
        syncRegistryMetaTagsPanelDom();
        render();
        return true;
    }
const registrySelectTrigger = target.closest?.('[data-registry-select-trigger]');
if(registrySelectTrigger){
        event.preventDefault();
        event.stopPropagation();
        toggleRegistrySelectMenu(registrySelectTrigger.dataset.registrySelectTrigger || '');
        return true;
    }
const registrySelectOption = target.closest?.('[data-registry-select-option]');
if(registrySelectOption){
        event.preventDefault();
        event.stopPropagation();
        applyRegistrySelectValue(registrySelectOption.dataset.registrySelectKind || '', registrySelectOption.dataset.registrySelectOption || '');
        return true;
    }
const governanceConfirmTarget = target.closest?.('[data-governance-confirm]');
    if(governanceConfirmTarget){
        return (async () => {
        await gwCall('governance', 'confirmGovernanceSuggestion', governanceConfirmTarget.dataset.governanceConfirm || '');
        return;

        })();
    }
const directoryBrowserClose = target.closest?.('[data-server-directory-close]');
if(directoryBrowserClose){
        serverDirectoryBrowserState.abortController?.abort?.();
        setServerDirectoryBrowserState({...serverDirectoryBrowserState, open:false, loading:false, abortController:null});
        gwCall('settings', 'renderServerDirectoryBrowserHost');
        return true;
    }
const directoryBrowserRetry = target.closest?.('[data-server-directory-retry]');
    if(directoryBrowserRetry){
        return (async () => {
        const retryPath = directoryBrowserRetry.dataset.serverDirectoryRetry || null;
        await gwCall('settings', 'loadServerDirectoryBrowser', retryPath || null);
        return;

        })();
    }
    return false;
}
document.addEventListener('scroll', event => {
    if(event.target?.matches?.('[data-detail-media-library-grid]')) detailViewerState.mediaCanvasLibraryScrollTop = event.target.scrollTop;
    syncRegistryScrollTopButton();
    const directScroll = event.target?.closest?.('.registry-assets-scroll');
    const registryScroll = directScroll || registryPageScrollTarget(event);
    if(registryScroll){
        // 页面级滚动布局下容器的 scrollTop 恒为 0，保存它没有意义；且文档滚动事件密集，
        // 每次都写 sessionStorage / 快照会拖慢滚动，故只对容器自身的滚动做位置沉淀。
        if(directScroll) saveRegistryBrowseSession();
        // 【浏览预加载】触发提前量从固定 520px 提升到约 1.3 倍可见视口高度（1.2~1.5 倍区间取中），
        // 下一页数据预取先于滚动到位，配合 prefetchRegistryNextPage 实现无感续读；
        // 键盘可达的 [data-registry-load-more] 按钮保留不动。

        const lead = Math.max(520, Math.round(registryVisibleViewportHeight(registryScroll) * 1.3));
        if(registryReachedLoadMoreBoundary(registryScroll, lead)){
            loadMoreRegistryAssets().catch(err => setStatus(err.message || '加载更多资产失败'));
        }
    }
}, true);
root.addEventListener('compositionend', event => {
    const id = event.target?.id || '';
    if(!SEARCH_INPUT_IDS.has(id)) return;
    setSearchCompositionActive(false);
    setLastSearchCompositionEndAt(Date.now());
    updateSearchQueryFromInput(id, event.target.value || '');
    scheduleSearchRender(id, event.target.selectionStart || String(event.target.value || '').length, 0);
});
root.addEventListener('input', event => {
    const searchId = event.target?.id || '';
    if(SEARCH_INPUT_IDS.has(searchId)){
        updateSearchQueryFromInput(searchId, event.target.value || '');
        if(event.isComposing || searchCompositionActive) return;
        if(Date.now() - lastSearchCompositionEndAt < 40) return;
        scheduleSearchRender(searchId, event.target.selectionStart || 0);
        return;
    }
    if(event.target?.id === 'localCaptionPrompt'){
        setLocalCaptionPrompt(event.target.value || '');
        gwCall('settings', 'writeLocalCaptionSettings');
    }
    if(event.target?.id === 'localClassifyPrompt'){
        setLocalClassifyPrompt(event.target.value || '');
        gwCall('settings', 'writeLocalCaptionSettings');
    }
});
root.addEventListener('dragend', endAssetOrganizeDrag);
root.addEventListener('dragover', allowAssetOrganizeDrop);

export { assetOrganizeDropTargetFor, assetOrganizeDropZoneFor, editImageShortcutModalOpen };
export { handleRegistryGovernanceClicks, isBackquoteShortcut, scheduleSearchRender };
