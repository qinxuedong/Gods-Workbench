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

import {gwCall} from './domain-gate.js';
import {assetOrganizeUndoStack} from './registry-constants.js';
import {isDefaultBoardSourceName} from './registry-filters-board.js';
import {applyRegistryFilterDefinition} from './registry-filters-filter.js';
import {assetOrganizeTargetFromKey, registryStructureMemberAsset} from './registry-filters-structure.js';
import {setStatus} from './registry-filters-tree.js';
import {render} from './registry-filters-virtual.js';
import {assetOrganizeUndoLast} from './registry-grid-board.js';
import {closeAssetOrganizeMenu} from './registry-grid-group.js';
import {setRegistryVersionStructureCurrent} from './registry-grid-tree.js';
import {syncRegistrySelectionDom} from './registry-selection-group.js';
import {managedSelectionTarget} from './registry-selection.js';
import {assetBoardById, captureRegistrySessionSelection, root} from './registry-session.js';
import {detailViewerState, registryPresets, registryRootId, setRegistryDetail, setRegistryKind, setRegistryManageMode, setRegistryProjectFilterId, setRegistryRecentDays, setRegistryRootId, setRegistrySelectionAnchorId, setRegistryStatCategory, setSelectedRegistryAssetId} from './registry-state-group.js';
import {activeTab, assetOrganizeMenu, boardFolderSelection, boardGroupSelection, boardReferenceCanvasSelection, boardSourceSelection, registryAspect, registryAssetStructures, registryCollectionId, registryGroupSimilar, registrySelectedIds, registrySimple, setLocalUploadManageMode, setManagedSelectionPointerGuard, setRegistryAspect, setRegistryCollectionId, setRegistrySimple} from './registry-state-structure.js';
import {assetOrganizeDialog, boardSourceState, registryExcludeTags, registryIncludeTags, setRegistryMetaTagsPanelOpen, setRegistryMetaTagsSaveError, thumbnailGeneratorState} from './registry-state.js';
import {boardSourceLeafFolderName} from './registry-tree-board.js';
import {refreshRegistryAssetsFromRack} from './registry-tree-rack.js';
import {assetRackBoard} from './registry-tree.js';

function handleAssetOrganizeKeydown(event){
    const renameInput = event.target?.closest?.('[data-asset-organize-rename-input]');
    if(renameInput){
        // 内联改名：回车提交、Esc 放弃，其余按键留在输入框内
        if(event.key === 'Enter'){
            event.preventDefault();
            event.stopPropagation();
            const target = assetOrganizeTargetFromKey(renameInput.dataset.assetOrganizeRenameInput || '');
            if(target) void gwCall('organize', 'commitAssetOrganizeRename', target, renameInput.value);
            return;
        }
        if(event.key === 'Escape'){
            event.preventDefault();
            event.stopPropagation();
            gwCall('organize', 'cancelAssetOrganizeRename');
            return;
        }
        return;
    }
    const active = document.activeElement;
    const editing = active && (active.matches?.('input, textarea, select') || active.isContentEditable);
    if(event.key === 'Escape'){
        if(assetOrganizeMenu){ closeAssetOrganizeMenu(); return; }
        if(assetOrganizeDialog){ gwCall('organize', 'closeAssetOrganizeDialog', 'cancel'); return; }
        return;
    }
    if(!(event.ctrlKey || event.metaKey) || event.shiftKey || event.altKey) return;
    if(String(event.key || '').toLowerCase() !== 'z') return;
    if(editing || detailViewerState?.open) return;
    if(!assetOrganizeUndoStack.length) return;
    event.preventDefault();
    void assetOrganizeUndoLast();
}
function handleRegistryStructureClicks(event, target){
const groupSelect = target.closest?.('[data-registry-structure-group-select]');
if(groupSelect){
        event.preventDefault();
        event.stopPropagation();
        if(Number(event.detail || 0) <= 1){
            const structure = registryAssetStructures.get(groupSelect.dataset.registryStructureGroupSelect || '');
            const cover = structure ? registryStructureMemberAsset(structure, structure.current_asset_id) : null;
            if(cover){
                setSelectedRegistryAssetId(cover.id);
                setRegistryDetail(cover);
                registrySelectedIds.clear();
                captureRegistrySessionSelection({force:true});
                setRegistrySelectionAnchorId(cover.id);
                setRegistryManageMode(false);
                syncRegistrySelectionDom();
            }
        }
        return true;
    }
const groupCard = target.closest?.('[data-registry-structure-card][data-registry-structure-type="group"]');
if(groupCard){
        event.preventDefault();
        event.stopPropagation();
        if(Number(event.detail || 0) <= 1){
            const structure = registryAssetStructures.get(groupCard.dataset.registryStructureCard || '');
            const cover = structure ? registryStructureMemberAsset(structure, structure.current_asset_id) : null;
            if(cover){
                setSelectedRegistryAssetId(cover.id);
                setRegistryDetail(cover);
                registrySelectedIds.clear();
                captureRegistrySessionSelection({force:true});
                setRegistrySelectionAnchorId(cover.id);
                setRegistryManageMode(false);
                syncRegistrySelectionDom();
            }
        }
        return true;
    }
const versionCurrent = target.closest?.('[data-registry-structure-current]');
    if(versionCurrent){
        return (async () => {
        await setRegistryVersionStructureCurrent(versionCurrent.dataset.registryStructureId || '', versionCurrent.dataset.registryStructureCurrent || '');
        return;

        })();
    }
    return false;
}
function handleSettingsBoardClicks(event, target){
    if(target.closest?.('[data-preview-delete-confirm]')){
        return (async () => {
 await gwCall('preview', 'confirmPreviewCacheDelete'); return;
        })();
    }
    if(target.closest?.('[data-board-storyboard-generate]')){
        return (async () => {
 await gwCall('preview', 'generateBoardVideoStoryboards'); return;
        })();
    }
    if(target.closest?.('[data-board-storyboard-delete]')){
        return (async () => {
 await gwCall('preview', 'deleteBoardVideoStoryboards'); return;
        })();
    }
    if(target.closest?.('[data-thumbnail-generator-open]')){
        return (async () => {
 await gwCall('settings', 'openThumbnailGenerator'); return;
        })();
    }
if(target.closest?.('[data-thumbnail-generator-close]')){ gwCall('settings', 'closeThumbnailGenerator'); return true; }
const thumbnailMode = target.closest?.('[data-thumbnail-mode]');
if(thumbnailMode){
        const nextDirectory = String(document.getElementById('thumbnailDirectory')?.value || thumbnailGeneratorState.directory || '').trim();
        thumbnailGeneratorState.transcodeVideos = Boolean(document.getElementById('thumbnailTranscodeVideos')?.checked);
        gwCall('settings', 'commitThumbnailSettingsChange', thumbnailMode.dataset.thumbnailMode === 'custom' ? 'custom' : 'source', nextDirectory);
        gwCall('settings', 'renderThumbnailGeneratorModal');
        return true;
    }
    if(target.closest?.('[data-thumbnail-generator-run]')){
        return (async () => {
 await gwCall('settings', 'generateAssetThumbnails'); return;
        })();
    }
    if(target.closest?.('[data-thumbnail-generator-background]')){
        return (async () => {
 await gwCall('settings', 'generateAssetThumbnailsInBackground'); return;
        })();
    }
const cacheSwitchAction = target.closest?.('[data-thumbnail-cache-switch]');
    if(cacheSwitchAction){
        return (async () => {
 await gwCall('settings', 'confirmThumbnailCacheSwitch', cacheSwitchAction.dataset.thumbnailCacheSwitch || ''); return;
        })();
    }
    if(target.closest?.('[data-thumbnail-cache-grant]')){
        return (async () => {
 await gwCall('settings', 'grantThumbnailCacheRootAndRetry'); return;
        })();
    }
if(target.closest?.('[data-thumbnail-cache-cancel]')){ gwCall('settings', 'dismissThumbnailCacheBlock'); return true; }
if(target.closest?.('[data-local-ai-start]')){
        setLocalUploadManageMode(true);
        render();
        setStatus('请选择图片，然后使用 AI 分类或提示词反推');
        return true;
    }
if(target.closest?.('[data-board-source-close]')){ gwCall('organize', 'closeBoardSourceModal'); return true; }
if(target.closest?.('[data-board-source-editor-cancel]')){ gwCall('organize', 'cancelBoardSourceEditor'); return true; }
    return false;
}
function handleBoardClicks(event, target){
    if(target.closest?.('[data-board-source-pick]')){
        return (async () => {
        if(boardSourceState.picking || boardSourceState.validating || boardSourceState.saving) return;
        boardSourceState.abortController?.abort?.();
        const generation = Number(boardSourceState.generation || 0) + 1;
        const controller = typeof AbortController === 'function' ? new AbortController() : null;
        boardSourceState.generation = generation;
        boardSourceState.abortController = controller;
        boardSourceState.error = '';
        boardSourceState.picking = true;
        boardSourceState.validating = false;
        gwCall('organize', 'renderBoardSourceModal');
        await gwCall('settings', 'pickServerDirectoryNative', 'boardSource', {
            signal: controller?.signal,
            onCancel: () => {
                if(!boardSourceState.open || Number(boardSourceState.generation || 0) !== generation) return;
                boardSourceState.picking = false;
                boardSourceState.validating = false;
                boardSourceState.abortController = null;
                gwCall('organize', 'renderBoardSourceModal');
            },
            onUnavailable: reason => {
                if(!boardSourceState.open || Number(boardSourceState.generation || 0) !== generation) return;
                boardSourceState.picking = false;
                boardSourceState.validating = false;
                boardSourceState.abortController = null;
                boardSourceState.error = `无法弹出本机原生文件夹选择对话框（${String(reason || '未知原因')}），请重试或手动输入路径`;
                gwCall('organize', 'renderBoardSourceModal');
                setStatus(boardSourceState.error);
            },
            onSelect: async pathValue => {
                if(!boardSourceState.open || Number(boardSourceState.generation || 0) !== generation) return;
                boardSourceState.existingId = '';
                boardSourceState.path = String(pathValue || '').trim();
                boardSourceState.pickedValidatedPath = '';
                boardSourceState.picking = false;
                boardSourceState.validating = true;
                gwCall('organize', 'renderBoardSourceModal');
                try {
                    const validatedPath = await gwCall('settings', 'validateServerResourceDirectory', boardSourceState.path, {signal:controller?.signal, timeoutMs:8000});
                    if(!boardSourceState.open || Number(boardSourceState.generation || 0) !== generation) return;
                    const finalPath = String(validatedPath || boardSourceState.path).trim();
                    boardSourceState.path = finalPath;
                    boardSourceState.pickedValidatedPath = finalPath;
                    const leaf = boardSourceLeafFolderName(finalPath);
                    if(leaf && (!boardSourceState.nameCustom || isDefaultBoardSourceName(boardSourceState.name))){
                        boardSourceState.name = leaf;
                        boardSourceState.nameCustom = false;
                    }
                    boardSourceState.validating = false;
                    boardSourceState.abortController = null;
                    gwCall('organize', 'renderBoardSourceModal');
                } catch(error) {
                    if(!boardSourceState.open || Number(boardSourceState.generation || 0) !== generation) return;
                    if(error?.name === 'AbortError' && controller?.signal?.aborted) return;
                    boardSourceState.validating = false;
                    boardSourceState.abortController = null;
                    boardSourceState.error = Number(error?.status) === 400 || Number(error?.status) === 404 || Number(error?.status) >= 500
                        ? '当前文件夹后端不可访问，需授权（共享）给后端'
                        : (error?.message || '目录访问校验失败');
                    gwCall('organize', 'renderBoardSourceModal');
                    setStatus(boardSourceState.error);
                    return;
                }
            },
        });
        if(boardSourceState.open && Number(boardSourceState.generation || 0) === generation){
            boardSourceState.picking = false;
            boardSourceState.abortController = null;
            gwCall('organize', 'renderBoardSourceModal');
        }
        return;

        })();
    }
    return false;
}
function handleRegistryTagClicks2(event, target){
const registryRootBtn = target.closest?.('[data-registry-root]');
    if(registryRootBtn){
        return (async () => {
 const value=registryRootBtn.dataset.registryRoot||''; setRegistryRootId(registryRootId===value?'':value); await refreshRegistryAssetsFromRack(); return;
        })();
    }
const registryCollectionBtn = target.closest?.('[data-registry-collection]');
    if(registryCollectionBtn){
        return (async () => {
 const value=registryCollectionBtn.dataset.registryCollection||''; setRegistryCollectionId(registryCollectionId===value?'':value); await refreshRegistryAssetsFromRack(); return;
        })();
    }
const registryTagBtn = target.closest?.('[data-registry-tag]');
    if(registryTagBtn){
        return (async () => {
 const id=registryTagBtn.dataset.registryTag||''; if(registryIncludeTags.has(id)) registryIncludeTags.delete(id); else {registryIncludeTags.add(id);registryExcludeTags.delete(id);} await refreshRegistryAssetsFromRack(); return;
        })();
    }
const registryTagExclude = target.closest?.('[data-registry-tag-exclude]');
    if(registryTagExclude){
        return (async () => {
 const id=registryTagExclude.dataset.registryTagExclude||''; if(registryExcludeTags.has(id)) registryExcludeTags.delete(id); else {registryExcludeTags.add(id);registryIncludeTags.delete(id);} await refreshRegistryAssetsFromRack(); return;
        })();
    }
const registryRemoveTag = target.closest?.('[data-registry-remove-tag]');
    if(registryRemoveTag){
        return (async () => {
 const id=registryRemoveTag.dataset.registryRemoveTag||''; registryIncludeTags.delete(id); registryExcludeTags.delete(id); await refreshRegistryAssetsFromRack(); return;
        })();
    }
const registryClear = target.closest?.('[data-registry-clear]');
    if(registryClear){
        return (async () => {
 const key=registryClear.dataset.registryClear||''; if(key==='all'){ applyRegistryFilterDefinition({groupSimilar:registryGroupSimilar}); setRegistryProjectFilterId(''); const board = assetRackBoard(); if(board){ boardSourceSelection[board.id]=''; boardFolderSelection[board.id]=''; boardGroupSelection[board.id]=''; boardReferenceCanvasSelection[board.id]=''; } } else if(key==='exclude'){ registryExcludeTags.clear(); } else if(key==='project'){ setRegistryProjectFilterId(''); } else if(key==='recent') ((__gw_new) => (setRegistryRecentDays(__gw_new), __gw_new))(0); else if(key==='kind') ((__gw_new) => (setRegistryKind(__gw_new), __gw_new))(''); else if(key==='category') ((__gw_new) => (setRegistryStatCategory(__gw_new), __gw_new))(''); else if(key==='collection') ((__gw_new) => (setRegistryCollectionId(__gw_new), __gw_new))(''); else if(key==='root') ((__gw_new) => (setRegistryRootId(__gw_new), __gw_new))(''); await refreshRegistryAssetsFromRack(); return;
        })();
    }
    if(target.closest?.('[data-registry-preset-save]')){
        return (async () => {
 await gwCall('settings', 'saveRegistryPreset'); return;
        })();
    }
const registryPreset = target.closest?.('[data-registry-preset]');
    if(registryPreset){
        return (async () => {
 const item=registryPresets.find(value=>value.id===(registryPreset.dataset.registryPreset||'')); if(item){applyRegistryFilterDefinition(item.definition||{});await refreshRegistryAssetsFromRack();} return;
        })();
    }
const registryPresetDelete = target.closest?.('[data-registry-preset-delete]');
    if(registryPresetDelete){
        return (async () => {
 await gwCall('organize', 'deleteRegistryPreset', registryPresetDelete.dataset.registryPresetDelete||''); return;
        })();
    }
const registryAspectToggle = target.closest?.('[data-registry-aspect-toggle]');
if(registryAspectToggle){
        setRegistryAspect(registryAspect === 'square' ? 'original' : 'square');
        if(registryAspect !== 'original'){ setRegistryMetaTagsPanelOpen(false); setRegistryMetaTagsSaveError(''); }
        gwCall('settings', 'saveRegistryViewSettings');
        render();
        return true;
    }
if(target.closest?.('[data-registry-simple-toggle]')){
        setRegistrySimple(!registrySimple);
        if(registrySimple){ setRegistryMetaTagsPanelOpen(false); setRegistryMetaTagsSaveError(''); }
        gwCall('settings', 'saveRegistryViewSettings');
        render();
        return true;
    }
if(target.closest?.('[data-registry-group-selected]')){ gwCall('organize', 'addSelectedRegistryAssetsToGroup', assetBoardById(activeTab)); return true; }
if(target.closest?.('[data-registry-group-remove]')){ gwCall('organize', 'removeSelectedRegistryAssetsFromGroups', assetBoardById(activeTab)); return true; }
    return false;
}
root.addEventListener('pointerdown', event => {
    if(event.button !== 0) return;
    const target = managedSelectionTarget(event.target);
    if(!target) return;
    event.preventDefault();
    event.stopPropagation();
    gwCall('organize', 'applyManagedSelection', target.kind, target.id);
    setManagedSelectionPointerGuard({...target, at:Date.now()});
    if(target.kind === 'asset') gwCall('organize', 'syncAssetSelectionDom');
    else if(target.kind === 'localup') gwCall('upload', 'refreshLocalUploadSelectionOnly');
    else if(target.kind === 'local') gwCall('upload', 'syncLocalSelectionDom');
    else if(target.kind === 'workflow') gwCall('organize', 'syncWorkflowSelectionDom');
    else if(target.kind === 'canvasAsset') gwCall('canvas', 'refreshCanvasAssetSelectionOnly');
    else render();
}, true);
document.addEventListener('dblclick', event => {
    const nameEl = event.target.closest?.('.asset-tree-panel .asset-tree-row .asset-tree-name');
    if(!nameEl) return;
    const row = nameEl.closest('[data-asset-tree-node]');
    const target = assetOrganizeTargetFromKey(row?.dataset.assetTreeNode || '');
    if(!target || target.isRoot) return;
    event.preventDefault();
    event.stopPropagation();
    gwCall('organize', 'beginAssetOrganizeRename', target);
});

export { handleAssetOrganizeKeydown, handleBoardClicks, handleRegistryStructureClicks, handleRegistryTagClicks2 };
export { handleSettingsBoardClicks };
