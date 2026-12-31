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
import {applyRegistryFilterDefinition} from './registry-filters-filter.js';
import {trackRegistryBootstrapSettled} from './registry-filters-folder.js';
import {loadRegistryBootstrap, refreshRegistryAssets} from './registry-filters-preview.js';
import {touchbarStableId} from './registry-filters-query.js';
import {renderBoardNavigation} from './registry-filters-source.js';
import {setStatus} from './registry-filters-tree.js';
import {render} from './registry-filters-virtual.js';
import {effectiveRegistrySort} from './registry-filters.js';
import {prioritizedRegistryPreviewCall} from './registry-selection-board.js';
import {syncRegistrySelectionDom} from './registry-selection-group.js';
import {closeRegistrySelectMenus} from './registry-selection.js';
import {assetBoardById, captureRegistrySessionSelection} from './registry-session.js';
import {registryBulkPanel, registryDetail, registryManageMode, registryProjectFilterId, selectedRegistryAssetId, setRegistryBulkPanel, setRegistryDetail, setRegistryDetailPanelCollapsed, setRegistryManageMode, setRegistryProjectEntityFilter, setRegistryProjectFilterId, setRegistrySelectionAnchorId, setSelectedRegistryAssetId} from './registry-state-group.js';
import {activeTab, boardFolderSelection, boardGroupSelection, boardReferenceCanvasSelection, boardSourceSelection, registryGroupSimilar, registryQuery, registrySelectedIds, setActiveProjectId, setActiveTabValue, setRegistryQueryValue, setRegistrySort, setRegistrySortManualForQuery} from './registry-state-structure.js';
import {boardCollapsedFolders, boardSourceState, registryGroupMode, setBoardSourceState, setRegistryGroupMode} from './registry-state.js';
import {systemBoardRackActive} from './registry-tree-board.js';

async function openRegistryAssetFromGlobalSearch(assetId, startTime = null){
    const id = touchbarStableId(assetId);
    if(!id) return;
    setActiveTabValue('registry');
    setRegistryQueryValue('');
    setRegistrySortManualForQuery(false);
    setRegistryDetailPanelCollapsed(false);
    await refreshRegistryAssets(false);
    await prioritizedRegistryPreviewCall('openRegistryAsset', id);
    if(startTime != null && Number.isFinite(Number(startTime))){
        prioritizedRegistryPreviewCall('showDetailPreview', 'registry', id, { startTime: Number(startTime) });
    }
}
function refreshRegistryBootstrapTracked(){
    return trackRegistryBootstrapSettled(loadRegistryBootstrap());
}
function clearRegistrySelectionDom(){
    if(!selectedRegistryAssetId && !registryDetail && !registrySelectedIds.size && !registryManageMode && !registryBulkPanel) return false;
    setSelectedRegistryAssetId('');
    setRegistryDetail(null);
    registrySelectedIds.clear();
    captureRegistrySessionSelection({force:true});
    setRegistrySelectionAnchorId('');
    setRegistryManageMode(false);
    setRegistryBulkPanel('');
    syncRegistrySelectionDom();
    return true;
}
function applyRegistrySelectValue(kind, value){
    closeRegistrySelectMenus();
    if(kind === 'project'){
        const next = String(value || '__all__');
        if(next === (registryProjectFilterId || '__all__')) return;
        setRegistryProjectFilterId(next);
        if(next !== '__all__') ((__gw_new) => (setActiveProjectId(__gw_new), __gw_new))(next);
        setRegistryProjectEntityFilter(null);
        render();
        refreshRegistryAssets(false).then(() => { if(activeTab === 'projects') render(); }).catch(err => setStatus(err.message || '项目素材加载失败'));
        return;
    }
    if(kind === 'sort'){
        const next = String(value || 'newest');
        const prevEffective = effectiveRegistrySort();
        if(next === 'relevance'){
            setRegistrySortManualForQuery(false);
        } else {
            setRegistrySort(next);
            if(registryQuery.trim()) ((__gw_new) => (setRegistrySortManualForQuery(__gw_new), __gw_new))(true);
        }
        if(effectiveRegistrySort() === prevEffective) return;
        refreshRegistryAssets().catch(err => setStatus(err.message || '排序失败'));
        return;
    }
    if(!['none', 'source', 'folder', 'custom'].includes(value) || value === registryGroupMode) return;
    setRegistryGroupMode(value);
    gwCall('settings', 'saveRegistryViewSettings');
    render();
}
async function refreshRegistryAssetsFromRack(){
    if(systemBoardRackActive()){
        setActiveTabValue('registry');
        renderBoardNavigation();
    }
    await refreshRegistryAssets();
}
function handleBoardFolderClicks(event, target){
if(target.closest?.('[data-board-source-new]')){
        setBoardSourceState({...boardSourceState, editor:'new', existingId:'', name:`${assetBoardById(boardSourceState.boardId)?.name || ''}素材`, nameCustom:false, pickedValidatedPath:'', path:''});
        gwCall('organize', 'renderBoardSourceModal');
        return true;
    }
const boardSourceSettings = target.closest?.('[data-board-source-settings]');
if(boardSourceSettings){ gwCall('organize', 'openBoardSourceModal', boardSourceSettings.dataset.boardSourceSettings || activeTab); return true; }
    if(target.closest?.('[data-board-source-confirm]')){
        return (async () => {
        const currentPath = String(document.getElementById('boardSourcePath')?.value || '').trim();
        const confirmOpts = boardSourceState.pickedValidatedPath && currentPath === boardSourceState.pickedValidatedPath
            ? {atomicRegistration:true}
            : {};
        await gwCall('organize', 'confirmBoardSource', confirmOpts);
        return;

        })();
    }
const boardSourceAdd = target.closest?.('[data-board-source-add]');
if(boardSourceAdd){ gwCall('organize', 'openBoardSourceModal', boardSourceAdd.dataset.boardSourceAdd || ''); return true; }
const boardSource = target.closest?.('[data-board-source]');
    if(boardSource){
        return (async () => {
        const boardId = boardSource.dataset.boardId || activeTab;
        const sourceId = boardSource.dataset.boardSource || '';
        const nextSourceId = boardSourceSelection[boardId] === sourceId ? '' : sourceId;
        boardSourceSelection[boardId] = nextSourceId;
        boardFolderSelection[boardId] = '';
        boardGroupSelection[boardId] = '';
        boardReferenceCanvasSelection[boardId] = '';
        const board = assetBoardById(boardId);
        applyRegistryFilterDefinition({category:board?.category || '', rootId:nextSourceId === '__automatic__' ? '' : nextSourceId, groupSimilar:registryGroupSimilar});
        await refreshRegistryAssets();
        gwCall('organize', 'loadCustomBoardFolderDirectories', board).catch(() => null);
        return;

        })();
    }
if(target.closest?.('[data-board-folder-create-close]')){ gwCall('organize', 'closeCustomBoardFolderCreateModal'); return true; }
    if(target.closest?.('[data-board-folder-create-confirm]')){
        return (async () => {
 await gwCall('organize', 'submitCustomBoardFolderCreate'); return;
        })();
    }
const boardFolderCreate = target.closest?.('[data-board-folder-create]');
if(boardFolderCreate){ gwCall('organize', 'openCustomBoardFolderCreateModal', boardFolderCreate.dataset.boardFolderCreate || activeTab); return true; }
const boardFolder = target.closest?.('[data-board-folder]');
if(boardFolder){
        const boardId = boardFolder.dataset.boardId || activeTab;
        const folderPath = boardFolder.dataset.boardFolder || '';
        boardFolderSelection[boardId] = boardFolderSelection[boardId] === folderPath ? '' : folderPath;
        boardGroupSelection[boardId] = '';
        boardReferenceCanvasSelection[boardId] = '';
        registrySelectedIds.clear();
        captureRegistrySessionSelection({force:true});
        setRegistrySelectionAnchorId('');
        setSelectedRegistryAssetId('');
        setRegistryDetail(null);
        render();
        return true;
    }
const boardFolderToggle = target.closest?.('[data-board-folder-toggle]');
if(boardFolderToggle){
        const boardId = boardFolderToggle.dataset.boardId || activeTab;
        const path = boardFolderToggle.dataset.boardFolderToggle || '';
        const collapsed = new Set(boardCollapsedFolders[boardId] || []);
        if(collapsed.has(path)) collapsed.delete(path); else collapsed.add(path);
        boardCollapsedFolders[boardId] = [...collapsed];
        gwCall('organize', 'saveCollapsedLibraryFolders');
        render();
        return true;
    }
    return false;
}

export { applyRegistrySelectValue, clearRegistrySelectionDom, handleBoardFolderClicks };
export { openRegistryAssetFromGlobalSearch, refreshRegistryAssetsFromRack, refreshRegistryBootstrapTracked };
