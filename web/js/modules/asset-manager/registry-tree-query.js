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

import {detailMediaCanvasItems, detailMediaCanvasSelectedIds, detailMediaCanvasSelectionObjectId} from './detail-drawer.js';
import {gwCall, gwCallNow} from './domain-gate.js';
import {toggleCoverflowSpaceMedia} from './registry-filters-filter.js';
import {refreshRegistryAssets} from './registry-filters-preview.js';
import {currentCoverflowSpaceMedia} from './registry-filters-query.js';
import {assetOrganizeTargetFromKey} from './registry-filters-structure.js';
import {assetOrganizeDefaultRootId, setStatus} from './registry-filters-tree.js';
import {render} from './registry-filters-virtual.js';
import {detailViewerType} from './registry-grid-folder.js';
import {refreshRegistryProjectCounts, uploadAssetInboxFiles} from './registry-grid-tree.js';
import {detailViewerMediaPreloads, getCachedMediaPreviewPlayer, isTauriClientMode} from './registry-helpers.js';
import {deleteRegistryRemoteAsset} from './registry-remote-actions.js';
import {root} from './registry-session.js';
import {detailMediaCanvasSpaceActiveId, detailMediaCanvasSpaceMediaElement, detailMediaCanvasSpacePending, detailMediaCanvasSpaceSurface, detailMediaCanvasSpaceTargetId, detailViewerAudioFrame, detailViewerFontExpandedPreference, detailViewerState, registryFullscreenViewerState, registryKind, registryProjectFilterId, registryRecentDays, setDetailMediaCanvasAnnotationSnapshot, setDetailMediaCanvasColorSnapshot, setDetailMediaCanvasEditState, setDetailMediaCanvasPanState, setDetailMediaCanvasSpaceActiveId, setDetailMediaCanvasSpaceMediaElement, setDetailMediaCanvasSpacePending, setDetailMediaCanvasSpaceSurface, setDetailMediaCanvasSpaceTargetId, setDetailViewerState, setRegistryKind, setRegistryProjectFilterId, setRegistryRecentDays} from './registry-state-group.js';
import {registryProjectFacetExpanded, setActiveProjectId, setFullscreenEscapeKeyDown, setInboxSourceFilter, setLightboxPanState, setNativeFullscreenExitAbsorbEscape, setRegistryProjectFacetExpanded} from './registry-state-structure.js';
import {assetTreeTab, clientUploadSourceDir, inboxSettingsOpen, setAssetTreeTab, setInboxSettingsOpen} from './registry-state.js';
import {refreshRegistryAssetsFromRack} from './registry-tree-rack.js';
import {handleAssetTreeCrumbClick, handleAssetTreeNodeClick, toggleAssetTreeNode} from './registry-tree-tree.js';
import {assetRackBoard} from './registry-tree.js';

function activateAssetTreeTab(tab){

    const next = tab === 'mine' ? 'mine' : 'system';
    if(assetTreeTab === next) return;
    setAssetTreeTab(next);
    render();
}
function handleLocalUploadBackClick(event){
    const button = event?.target?.closest?.('[data-localup-back-to-tree]');
    if(!button) return false;
    handleAssetTreeCrumbClick('registry');
    return true;
}
function handleInboxRackClicks(event, target){
const treeNode = target.closest?.('[data-asset-tree-node]');
if(treeNode && Number(event.detail) >= 2 && target.closest?.('.asset-tree-panel .asset-tree-name')){
        const dblTarget = assetOrganizeTargetFromKey(treeNode.dataset.assetTreeNode || '');
        if(dblTarget && !dblTarget.isRoot){
            event.preventDefault();
            gwCall('organize', 'beginAssetOrganizeRename', dblTarget);
            return true;
        }
    }
if(handleAssetTreeNodeClick(event)) return true;
if(target.closest?.('[data-inbox-upload]')){
        if(isTauriClientMode()){
            void gwCall('upload', 'uploadViaClientPicker');
            return true;
        }
        const inboxInput = document.getElementById('inboxFileInput');
        if(inboxInput){
            inboxInput.value = '';
            inboxInput.onchange = async () => { await uploadAssetInboxFiles(inboxInput.files); };
            inboxInput.click();
        }
        return true;
    }
    if(target.closest?.('[data-inbox-migrate-run]')){
        return (async () => {
 await gwCall('inbox', 'migrateAssetLibraryToInbox'); return;
        })();
    }
if(target.closest?.('[data-inbox-settings-toggle]')){
        setInboxSettingsOpen(!inboxSettingsOpen);
        render();
        if(inboxSettingsOpen && isTauriClientMode()){
            void Promise.resolve(gwCall('upload', 'loadClientUploadSourceDir')).then(() => {
                const el = document.getElementById('clientUploadSourceDir');
                if(el && typeof clientUploadSourceDir === 'string' && document.activeElement !== el) el.value = clientUploadSourceDir;
            }).catch(() => {});
        }
        return true;
    }
if(target.closest?.('[data-inbox-settings-cancel]')){ setInboxSettingsOpen(false); render(); return true; }
    if(target.closest?.('[data-inbox-settings-save]')){
        return (async () => {
 await gwCall('inbox', 'saveAssetInboxSettings'); return;
        })();
    }
const inboxSourceChip = target.closest?.('[data-inbox-source]');
if(inboxSourceChip){ setInboxSourceFilter(inboxSourceChip.dataset.inboxSource || ''); render(); return true; }
const inboxCard = target.closest?.('[data-inbox-card]');
if(inboxCard){ gwCall('inbox', 'openInboxMediaPreview', inboxCard.dataset.inboxCard || ''); return true; }
if(target.closest?.('[data-asset-rack-collapse]')){ gwCall('settings', 'setAssetRackCollapsed', true); return true; }
if(target.closest?.('[data-asset-rack-expand]')){ gwCall('settings', 'setAssetRackCollapsed', false); return true; }
const assetRackToggle = target.closest?.('[data-asset-rack-toggle]');
if(assetRackToggle){ gwCall('settings', 'toggleAssetRackFolder', assetRackToggle.dataset.assetRackToggle || ''); return true; }
const assetRackFolder = target.closest?.('[data-asset-rack-folder-root]');
if(assetRackFolder){ gwCall('settings', 'selectAssetRackFolder', assetRackFolder.dataset.assetRackFolderRoot || '', assetRackFolder.dataset.assetRackFolderPath || ''); return true; }
if(target.closest?.('[data-asset-rack-expand-all]')){ gwCall('settings', 'toggleAssetRackFoldersAll'); return true; }
const assetRackFolderCreate = target.closest?.('[data-asset-rack-folder-create]');
    if(assetRackFolderCreate){
        return (async () => {
 await gwCall('settings', 'createAssetRackFolder', assetRackFolderCreate.dataset.assetRackFolderCreate || ''); return;
        })();
    }
if(target.closest?.('[data-asset-rack-clear-folder]')){ gwCall('settings', 'clearAssetRackFolder'); return true; }
if(target.closest?.('[data-asset-rack-register-root]')){
        const board = assetRackBoard();
        gwCall('organize', 'openBoardSourceModal', board ? board.id : '', 'new');
        return true;
    }
const registryKindBtn = target.closest?.('[data-registry-kind]');
    if(registryKindBtn){
        return (async () => {
 const value=registryKindBtn.dataset.registryKind||''; setRegistryKind(registryKind===value?'':value); await refreshRegistryAssetsFromRack(); return;
        })();
    }
    return false;
}
function finishDetailSpacePress(playback=true){
    if(!detailMediaCanvasSpacePending) return;
    const surface=detailMediaCanvasSpaceSurface;
    const targetId=detailMediaCanvasSpaceTargetId;
    const activeId=detailMediaCanvasSpaceActiveId;
    const mediaElement=detailMediaCanvasSpaceMediaElement;
    setDetailMediaCanvasSpacePending(false);
    setDetailMediaCanvasSpaceSurface('');
    setDetailMediaCanvasSpaceTargetId('');
    setDetailMediaCanvasSpaceActiveId('');
    setDetailMediaCanvasSpaceMediaElement(null);
    if(!playback) return;
    if(surface==='coverflow'){
        if(mediaElement && currentCoverflowSpaceMedia()===mediaElement) toggleCoverflowSpaceMedia(mediaElement);
        return;
    }
    if(!targetId || !detailViewerState.open) return;
    if(surface==='canvas'){
        const selected=detailMediaCanvasSelectedIds().has(detailMediaCanvasSelectionObjectId(targetId));
        const current=detailViewerState.mediaCanvasActiveId===targetId && selected;
        const item=detailMediaCanvasItems().find(value=>String(value.id)===targetId);
        if(current && item && detailViewerType(detailViewerState.source,item)==='video'){
            gwCall('preview','toggleDetailPreviewPlayback',targetId);
        }
        return;
    }
    if(surface==='canvas-node'){
        const selected=detailMediaCanvasSelectedIds().has(detailMediaCanvasSelectionObjectId(targetId));
        const unchangedActiveId=detailViewerState.mediaCanvasActiveId===activeId
            && targetId===activeId && selected;
        const item=detailMediaCanvasItems().find(value=>String(value.id)===targetId);
        const video=document.querySelector(`.asset-detail-viewer [data-detail-media-canvas-node="${CSS.escape(targetId)}"] video.asset-detail-player`);
        if(unchangedActiveId && item && detailViewerType(detailViewerState.source,item)==='video' && video && video===mediaElement){
            gwCall('preview','toggleDetailPreviewPlayback',targetId);
        }
        return;
    }
    const item=detailViewerState.items[detailViewerState.index] || {};
    if(String(item.id || '')!==targetId) return;
    if(['video','audio'].includes(detailViewerType(detailViewerState.source,item))){
        gwCall('preview','toggleDetailPreviewPlayback',targetId);
    }
}
function handleRegistryTreeClicks(event, target){
const registryDeleteRemote = target.closest?.('[data-registry-delete-remote]');
    if(registryDeleteRemote){
        return (async () => {
 await deleteRegistryRemoteAsset(registryDeleteRemote.dataset.registryDeleteRemote || ''); return;
        })();
    }
const registryFreshApply = target.closest?.('[data-registry-fresh-apply]');
    if(registryFreshApply){
        return (async () => {
 event.stopPropagation(); await refreshRegistryAssets(); return;
        })();
    }
if(target.closest?.('[data-lut-import-trigger]')){
        const input = root.querySelector('[data-lut-import-input]');
        if(input) input.click();
        return true;
    }
if(target.closest?.('[data-lut-async-retry]')){
        gwCall('lut', 'retryLutListRefresh');
        return true;
    }
const registryRecycle = target.closest?.('[data-registry-recycle]');
    if(registryRecycle){
        return (async () => {
 event.stopPropagation(); await gwCall('recycle', 'openRegistryRecycleDialog', registryRecycle.dataset.registryRecycle || ''); return;
        })();
    }
const registryRecent = target.closest?.('[data-registry-recent]');
    if(registryRecent){
        return (async () => {
 const value=Number(registryRecent.dataset.registryRecent||0); setRegistryRecentDays(registryRecentDays===value?0:value); await refreshRegistryAssetsFromRack(); return;
        })();
    }
const registryProjectToggle = target.closest?.('[data-registry-project-toggle]');
if(registryProjectToggle){
        setRegistryProjectFacetExpanded(!registryProjectFacetExpanded);
        if(registryProjectFacetExpanded){
            void refreshRegistryProjectCounts(true);
        }
        render();
        return true;
    }
const registryProjectFilter = target.closest?.('[data-registry-project-filter]');
    if(registryProjectFilter){
        return (async () => {
        const pid = registryProjectFilter.dataset.registryProjectFilter || '';
        setRegistryProjectFilterId(registryProjectFilterId === pid ? '' : pid);
        if(registryProjectFilterId) ((__gw_new) => (setActiveProjectId(__gw_new), __gw_new))(registryProjectFilterId);
        await refreshRegistryAssetsFromRack();
        return;

        })();
    }
if(handleLocalUploadBackClick(event)) return true;
const treeTabBtn = target.closest?.('[data-asset-tree-tab]');
if(treeTabBtn){ activateAssetTreeTab(treeTabBtn.dataset.assetTreeTab || ''); return true; }
const treeToggle = target.closest?.('[data-asset-tree-toggle]');
if(treeToggle){ event.stopPropagation(); toggleAssetTreeNode(treeToggle.dataset.assetTreeToggle || ''); return true; }
const treeMount = target.closest?.('[data-asset-tree-mount]');
if(treeMount){ gwCall('organize', 'openBoardSourceModal', '', 'new'); return true; }
const treeCrumb = target.closest?.('[data-asset-tree-crumb]');
if(treeCrumb){ handleAssetTreeCrumbClick(treeCrumb.dataset.assetTreeCrumb || ''); return true; }
if(target.closest?.('[data-asset-organize-group-new]')){
        event.stopPropagation();
        gwCall('organize', 'openAssetOrganizeCreateDialog', null, assetOrganizeDefaultRootId());
        return true;
    }
    return false;
}
function closeDetailPreview(force=false){
    if(detailViewerState.textVersionEditing && !force){

        gwCall('preview', 'cancelDetailTextVersionEdit').then(exited => {
            if(exited !== false) setStatus('已取消版本编辑，再次关闭可退出详情');
        }).catch(() => {});
        return false;
    }
    if(detailViewerState.textEditing && !force){
        gwCall('preview', 'cancelDetailTextEdit').then(exited => {
            if(exited !== false) setStatus('已取消正文编辑，再次关闭可退出详情');
        }).catch(() => {});
        return false;
    }
    detailViewerState.cancelImageVersionSwitch?.({refresh:false});
    gwCall('media-canvas', 'cancelDetailMediaProgressiveUpgrades');
    setFullscreenEscapeKeyDown(false);
    setNativeFullscreenExitAbsorbEscape(false);
    if(registryFullscreenViewerState){
        gwCallNow('preview', 'closeRegistryAssetFullscreenViewer', { restoreFocus: false });
    }
    const returnFocus = detailViewerState.returnFocus;
    const returnFocusAssetId = String(detailViewerState.returnFocusAssetId || detailViewerState.id || '').trim();
    const fullscreen = document.fullscreenElement;
    if(fullscreen?.closest?.('.asset-detail-viewer,.gw-asset-fsviewer')){
        const exitPromise = document.exitFullscreen?.();
        if(exitPromise && typeof exitPromise.catch === 'function') exitPromise.catch(err => console.warn('[AssetManager] 退出全屏失败:', err));
    }
    document.querySelector('.asset-detail-viewer')?.querySelectorAll('audio,video').forEach(media => {
        try {
            if (typeof media.pause === 'function') media.pause();
            media.src = '';
            media.removeAttribute('src');
            if (typeof media.load === 'function') media.load();
        } catch (err) {
            console.warn('[AssetManager] 释放媒体元素资源失败:', err);
        }
    });
    const viewer = document.querySelector('.asset-detail-viewer');
    const activeMediaPlayer = getCachedMediaPreviewPlayer(); if (viewer && activeMediaPlayer?.destroy) {
        try {
            activeMediaPlayer.destroy(viewer);
        } catch (err) {
            console.warn('[AssetManager] 销毁播放器组件失败:', err);
        }
    }
    viewer?.remove();

    document.querySelector('[data-detail-media-lut-layer]')?.remove();
    detailViewerMediaPreloads.clear();
    document.body.classList.remove('asset-lightbox-open');
    setLightboxPanState(null);
    setDetailMediaCanvasPanState(null);
    finishDetailSpacePress(false);
    setDetailMediaCanvasEditState(null);
    setDetailMediaCanvasAnnotationSnapshot(null);
    setDetailMediaCanvasColorSnapshot(null);
    cancelAnimationFrame(detailViewerAudioFrame);
    gwCall('preview', 'clearDetailViewerFontFace');
    setDetailViewerState({
        open:false, source:'', id:'', index:0, items:[], text:'', textLoading:false, textError:'', textEditing:false,
        textDraft:'', textTruncated:false, textLoaded:false, textExpectedVersion:null, textEncoding:'', textReadOnly:false,
        textSaving:false, textSaveError:'', textLimit:0, textSearchQuery:'', textReplaceValue:'', textSearchIndex:0, textZoom:1,
        textVersions:[], textVersionsLoading:false, selectedTextVersion:null,
        textVersionEditing:false, textVersionError:'', modelInfo:null, modelInfoLoading:false, modelInfoError:'',
        wheelAt:0, audioZoom:1, fontScale:1, fontFit:1, fontLineWidth:0, fontExpanded:detailViewerFontExpandedPreference, fontListScrollTop:0,
        mediaCanvasItems:[], mediaCanvasActiveId:'', mediaCanvasSelectedIds:new Set(), mediaCanvasSelectionOrder:[], mediaCanvasLayout:{},
        mediaCanvasAnnotations:[], mediaCanvasDrawings:[], mediaCanvasGroups:[], mediaCanvasContextMenu:null,
        mediaCanvasEditingAnnotationId:'', mediaCanvasHistory:[], mediaCanvasSnap:true, mediaCanvasLibraryVisible:false,
        mediaCanvasNormalizeBasis:'first', mediaCanvasExportScope:'all', mediaCanvasLibrarySelectedId:'',
        mediaCanvasLibraryQuery:'', mediaCanvasLibrarySort:'newest', mediaCanvasLibraryScope:'all', mediaCanvasLibraryStorageRootId:'all', mediaCanvasLibraryScrollTop:0, mediaCanvasSidebarView:'detail',
        mediaCanvasScale:1, mediaCanvasX:0, mediaCanvasY:0, mediaCanvasFitted:false,
        videoRanges:{}, videoExportRootId:'', videoExportBusy:'', videoStoryboardExpandedId:'',
        imageVersions:[],imageVersionsAssetId:'',imageVersionsLoading:false,imageVersionSelectedId:'',imageVersionSwitchPendingId:'',imageVersionSwitchError:'',
        // 与打开处保持同一份字段表；少写一项，下次打开就拿到 undefined。
        lutStrength:1, lutCompare:'applied', lutListScrollTop:0,
        mediaCanvasLut:{}, mediaCanvasLutPanel:'', mediaLutMenu:{open:false, step:'asset', assetId:''},
        referenceCanvasId:'', referenceCanvasTitle:'参考画布', referenceCanvasMode:false, referenceCanvasStructureId:'', referenceCanvasSaving:false, originTab:'registry', returnFocusAssetId:''
    });
    if(returnFocus?.isConnected && typeof returnFocus.focus === 'function'){
        returnFocus.focus({preventScroll:true});
    } else if(returnFocusAssetId){
        const escapedId = (typeof CSS !== 'undefined' && typeof CSS.escape === 'function')
            ? CSS.escape(returnFocusAssetId)
            : String(returnFocusAssetId).replace(/["\\]/g, '\\$&');
        const fallbackCard = document.querySelector(`[data-registry-card="${escapedId}"]`);
        if(fallbackCard?.focus) fallbackCard.focus({preventScroll:true});
        else returnFocus?.focus?.({preventScroll:true});
    } else {
        returnFocus?.focus?.({preventScroll:true});
    }
    return true;
}

export { activateAssetTreeTab, closeDetailPreview, finishDetailSpacePress, handleInboxRackClicks };
export { handleLocalUploadBackClick, handleRegistryTreeClicks };
