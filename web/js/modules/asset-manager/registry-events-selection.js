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

import {workflowAssetId} from './workflow-assets.js';
import {gwCall} from './domain-gate.js';
import {focusTreeEditInput} from './registry-filters-tree.js';
import {render} from './registry-filters-virtual.js';
import {activePromptCategories, activePromptLibrary, uploadInput} from './registry-helpers.js';
import {toggleSelectionSet} from './registry-selection.js';
import {activePromptLibraryId, selectedAssetId, selectedAssetIds, selectedCanvasAssetId, selectedCanvasAssetIds, selectedLocalId, selectedLocalIds, selectedPromptId, selectedPromptIds, selectedWorkflowIds, setActiveLocalFolderId, setActivePromptLibraryId, setPendingDeleteAssetId, setPendingDeletePromptId, setSelectedAssetId, setSelectedCanvasAssetId, setSelectedLocalId, setSelectedPromptId} from './registry-state-group.js';
import {assetManageMode, canvasAssetManageMode, localManageMode, promptManageMode, setLocalClipboardValue, setLocalManageMode, setPromptManageMode, setPromptTreeFocus, setWorkflowManageMode, workflowManageMode} from './registry-state-structure.js';
import {activePromptCategory, setActivePromptCategory, setAssetEditMode, setPendingBatchDelete, setPendingTreeDelete, setPromptCreateMode, setPromptEditMode, setPromptTreeEdit, setWorkflowTreeEdit} from './registry-state.js';

function handleLocalUploadClicks(event, target){
const canvasAssetCard = target.closest?.('[data-canvas-asset-card]');
if(canvasAssetCard){
        const id = canvasAssetCard.dataset.canvasAssetCard || '';
        if(canvasAssetManageMode){
            const selected = toggleSelectionSet(selectedCanvasAssetIds, id);
            setSelectedCanvasAssetId(selected ? id : (selectedCanvasAssetId === id ? '' : selectedCanvasAssetId));
        } else {
            setSelectedCanvasAssetId(id);
        }
        gwCall('canvas', 'refreshCanvasAssetSelectionOnly');
        return true;
    }
const sharedRemove = target.closest?.('[data-shared-remove]');
    if(sharedRemove){
        return (async () => {
 event.stopPropagation(); await gwCall('upload', 'unregisterSharedFolder', sharedRemove.dataset.sharedRemove || ''); return;
        })();
    }
const sharedOpen = target.closest?.('[data-shared-open]');
    if(sharedOpen){
        return (async () => {
 await gwCall('upload', 'openSharedFolder', sharedOpen.dataset.sharedOpen || ''); return;
        })();
    }
if(target.closest?.('[data-local-manage]')){
        setLocalManageMode(!localManageMode);
        setPendingBatchDelete('');
        if(!localManageMode) selectedLocalIds.clear();
        render();
        return true;
    }
    if(target.closest?.('[data-local-select-all]')){
        return (async () => {
 (await gwCall('upload', 'localItemsForFolder')).forEach(item => selectedLocalIds.add(item.id)); setPendingBatchDelete(''); render(); return;
        })();
    }
if(target.closest?.('[data-local-clear-selection]')){ selectedLocalIds.clear(); setPendingBatchDelete(''); render(); return true; }
if(target.closest?.('[data-local-copy-selected]')){ gwCall('upload', 'setLocalClipboard', 'copy'); return true; }
    if(target.closest?.('[data-local-import-clipboard]')){
        return (async () => {
 await gwCall('upload', 'pasteLocalClipboardToAssets'); return;
        })();
    }
if(target.closest?.('[data-local-clear-clipboard]')){ setLocalClipboardValue(null); render(); return true; }
const localImportOne = target.closest?.('[data-local-import-one]');
    if(localImportOne){
        return (async () => {
 gwCall('upload', 'setLocalClipboard', 'copy', [localImportOne.dataset.localImportOne || '']); await gwCall('upload', 'pasteLocalClipboardToAssets'); return;
        })();
    }
const localOpen = target.closest?.('[data-local-open]');
if(localOpen){ gwCall('upload', 'openLocalItem', localOpen.dataset.localOpen || ''); return true; }
const localFolder = target.closest?.('[data-local-folder]');
if(localFolder){ setActiveLocalFolderId(localFolder.dataset.localFolder || ''); setSelectedLocalId(''); selectedLocalIds.clear(); setPendingBatchDelete(''); render(); return true; }
const localCheck = target.closest?.('[data-local-check]');
if(localCheck){
        event.preventDefault();
        event.stopPropagation();
        if(localManageMode){
            const id = localCheck.dataset.localCheck || '';
            const selected = toggleSelectionSet(selectedLocalIds, id);
            setSelectedLocalId(selected ? id : (selectedLocalId === id ? '' : selectedLocalId));
            setPendingBatchDelete('');
            gwCall('upload', 'syncLocalSelectionDom');
        }
        return true;
    }
    return false;
}
function handleWorkflowOrganizeClicks(event, target){
const localCard = target.closest?.('[data-local-card]');
if(localCard){
        const id = localCard.dataset.localCard || '';
        if(localManageMode){
            const selected = toggleSelectionSet(selectedLocalIds, id);
            setSelectedLocalId(selected ? id : (selectedLocalId === id ? '' : selectedLocalId));
        } else {
            setSelectedLocalId(id);
        }
        setPendingBatchDelete('');
        gwCall('upload', 'syncLocalSelectionDom');
        return true;
    }
if(target.closest?.('[data-workflow-manage]')){
        setWorkflowManageMode(!workflowManageMode);
        if(!workflowManageMode) selectedWorkflowIds.clear();
        setPendingDeleteAssetId('');
        render();
        return true;
    }
    if(target.closest?.('[data-workflow-select-all]')){
        return (async () => {
 (await gwCall('organize', 'currentWorkflowItems')).forEach(item => selectedWorkflowIds.add(workflowAssetId(item))); render(); return;
        })();
    }
if(target.closest?.('[data-workflow-clear-selection]')){ selectedWorkflowIds.clear(); render(); return true; }
    if(target.closest?.('[data-workflow-export-selected]')){
        return (async () => {
 await gwCall('organize', 'exportWorkflowItems', [...selectedWorkflowIds]); return;
        })();
    }
    if(target.closest?.('[data-workflow-delete-selected]')){
        return (async () => {
 await gwCall('organize', 'deleteSelectedWorkflows'); return;
        })();
    }
if(target.closest?.('[data-workflow-upload]')){
        if(uploadInput) uploadInput.accept = '.json,.zip,application/json,application/zip,application/x-zip-compressed';
        uploadInput?.click();
        return true;
    }
const workflowDownload = target.closest?.('[data-workflow-download]');
    if(workflowDownload){
        return (async () => {
 await gwCall('organize', 'exportWorkflowItems', [workflowDownload.dataset.workflowDownload || '']); return;
        })();
    }
const workflowRename = target.closest?.('[data-workflow-rename]');
    if(workflowRename){
        return (async () => {
 await gwCall('organize', 'renameWorkflowItem', workflowRename.dataset.workflowRename || ''); return;
        })();
    }
const workflowDelete = target.closest?.('[data-workflow-delete]');
    if(workflowDelete){
        return (async () => {
 await gwCall('organize', 'deleteWorkflowItem', workflowDelete.dataset.workflowDelete || ''); return;
        })();
    }
if(target.closest?.('[data-workflow-cat-new]')){
        setWorkflowTreeEdit({kind:'category-new', placement:'head', value:'新工作流分组', label:'工作流分组名称'});
        setPendingTreeDelete('');
        render();
        focusTreeEditInput('workflowTreeEditInput');
        return true;
    }
    return false;
}
function handlePromptEditClicks(event, target){
const assetCheck = target.closest?.('[data-asset-check]');
if(assetCheck){
        event.preventDefault();
        event.stopPropagation();
        if(assetManageMode){
            const id = assetCheck.dataset.assetCheck || '';
            const selected = toggleSelectionSet(selectedAssetIds, id);
            setSelectedAssetId(selected ? id : (selectedAssetId === id ? '' : selectedAssetId));
            setPendingBatchDelete('');
            gwCall('organize', 'syncAssetSelectionDom');
        }
        return true;
    }
const assetCard = target.closest?.('[data-asset-card]');
if(assetCard){
        const id = assetCard.dataset.assetCard || '';
        if(assetManageMode){
            const selected = toggleSelectionSet(selectedAssetIds, id);
            setSelectedAssetId(selected ? id : (selectedAssetId === id ? '' : selectedAssetId));
        } else {
            setSelectedAssetId(id);
        }
        setAssetEditMode(false);
        setPendingDeleteAssetId('');
        setPendingBatchDelete('');
        gwCall('organize', 'syncAssetSelectionDom');
        return true;
    }
const promptEditSave = target.closest?.('[data-prompt-edit-save]');
    if(promptEditSave){
        return (async () => {
 await gwCall('organize', 'savePromptEdit', promptEditSave.dataset.promptEditSave || ''); return;
        })();
    }
    if(target.closest?.('[data-prompt-create-save]')){
        return (async () => {
 await gwCall('organize', 'savePromptCreate'); return;
        })();
    }
if(target.closest?.('[data-prompt-edit-cancel]')){ setPromptEditMode(false); setPromptCreateMode(false); render(); return true; }
const promptEditStart = target.closest?.('[data-prompt-edit-start]');
if(promptEditStart){ setSelectedPromptId(promptEditStart.dataset.promptEditStart || selectedPromptId); setPromptEditMode(true); setPromptCreateMode(false); setPendingDeletePromptId(''); render(); return true; }
if(target.closest?.('[data-prompt-manage]')){
        setPromptManageMode(!promptManageMode);
        setPendingBatchDelete('');
        if(!promptManageMode) selectedPromptIds.clear();
        render();
        return true;
    }
    if(target.closest?.('[data-prompt-select-all]')){
        return (async () => {
 (await gwCall('organize', 'currentPromptItems')).forEach(item => selectedPromptIds.add(item.id)); setPendingBatchDelete(''); render(); return;
        })();
    }
if(target.closest?.('[data-prompt-clear-selection]')){ selectedPromptIds.clear(); setPendingBatchDelete(''); render(); return true; }
const promptEdit = target.closest?.('[data-prompt-edit]');
    if(promptEdit){
        return (async () => {
 await gwCall('organize', 'editPromptItem', promptEdit.dataset.promptEdit || ''); return;
        })();
    }
const promptDelete = target.closest?.('[data-prompt-delete]');
    if(promptDelete){
        return (async () => {
 await gwCall('organize', 'deletePromptItem', promptDelete.dataset.promptDelete || ''); return;
        })();
    }
    if(target.closest?.('[data-prompt-delete-selected]')){
        return (async () => {
 await gwCall('organize', 'deleteSelectedPrompts'); return;
        })();
    }
    return false;
}
function handlePromptNewClicks(event, target){
const promptNewBtn = target.closest?.('[data-prompt-new]');
if(promptNewBtn){
        const libId = promptNewBtn.dataset.libId || target.closest('[data-prompt-lib]')?.dataset.promptLib;
        const catRow = target.closest('[data-prompt-cat]');
        if(libId){ setActivePromptLibraryId(libId); setActivePromptCategory('all'); }
        if(catRow){ setActivePromptLibraryId(catRow.dataset.promptCatLib || activePromptLibraryId); setActivePromptCategory(catRow.dataset.promptCat || activePromptCategory); }
        setPromptCreateMode(true); setPromptEditMode(false); setPendingDeletePromptId(''); render(); return true;
    }
if(target.closest?.('[data-prompt-lib-new]')){ setPromptTreeFocus('library'); setPromptTreeEdit({kind:'library-new', placement:'head', value:'新提示词库', label:'提示词库名称'}); render(); focusTreeEditInput('promptTreeEditInput'); return true; }
if(target.closest?.('[data-prompt-cat-new]')){
        const libRow = target.closest('[data-prompt-lib]');
        if(libRow) ((__gw_new) => (setActivePromptLibraryId(__gw_new), __gw_new))(libRow.dataset.promptLib || activePromptLibraryId);
        setPromptTreeFocus('library');
        setPromptTreeEdit({kind:'category-new', value:'新分组', label:'分组名称'});
        setPendingTreeDelete('');
        render(); return true;
    }
if(target.closest?.('[data-prompt-cat-rename]')){
        setPromptTreeFocus('category');
        const cat = activePromptCategories().find(c => c.id === activePromptCategory);
        setPromptTreeEdit({kind:'category-rename', value:cat?.name || '', label:'分组名称'});
        setPendingTreeDelete('');
        render(); return true;
    }
    if(target.closest?.('[data-prompt-cat-delete]')){
        return (async () => {
 await gwCall('organize', 'deletePromptCategory'); return;
        })();
    }
const promptLibRenameBtn = target.closest?.('[data-prompt-lib-rename]');
if(promptLibRenameBtn){
        const libRow = target.closest('[data-prompt-lib]');
        if(promptLibRenameBtn.dataset.libId) ((__gw_new) => (setActivePromptLibraryId(__gw_new), __gw_new))(promptLibRenameBtn.dataset.libId);
        if(libRow) ((__gw_new) => (setActivePromptLibraryId(__gw_new), __gw_new))(libRow.dataset.promptLib || activePromptLibraryId);
        setPromptTreeFocus('library');
        setPromptTreeEdit({kind:'library-rename', value:activePromptLibrary()?.name || '', label:'提示词库名称'});
        render(); return true;
    }
const promptLibDeleteBtn = target.closest?.('[data-prompt-lib-delete]');
    if(promptLibDeleteBtn){
        return (async () => {
        if(promptLibDeleteBtn.dataset.libId) ((__gw_new) => (setActivePromptLibraryId(__gw_new), __gw_new))(promptLibDeleteBtn.dataset.libId);
        await gwCall('organize', 'deletePromptLibrary'); return;

        })();
    }
const promptLib = target.closest?.('[data-prompt-lib]');
if(promptLib){ setActivePromptLibraryId(promptLib.dataset.promptLib || ''); setActivePromptCategory('all'); setPromptTreeFocus('library'); setSelectedPromptId(''); setPromptCreateMode(false); setPromptEditMode(false); selectedPromptIds.clear(); render(); return true; }
const promptCat = target.closest?.('[data-prompt-cat]');
if(promptCat){ setActivePromptLibraryId(promptCat.dataset.promptCatLib || activePromptLibraryId); setActivePromptCategory(promptCat.dataset.promptCat || 'all'); setPromptTreeFocus('category'); setSelectedPromptId(''); setPromptCreateMode(false); setPromptEditMode(false); selectedPromptIds.clear(); render(); return true; }
const promptRow = target.closest?.('[data-prompt-row]');
if(promptRow){
        const id = promptRow.dataset.promptRow || '';
        if(promptManageMode){
            const selected = toggleSelectionSet(selectedPromptIds, id);
            setSelectedPromptId(selected ? id : (selectedPromptId === id ? '' : selectedPromptId));
        } else {
            setSelectedPromptId(id);
        }
        setPromptEditMode(false);
        setPromptCreateMode(false);
        setPendingDeletePromptId('');
        setPendingBatchDelete('');
        render();
        return true;
    }
    return false;
}

export { handleLocalUploadClicks, handlePromptEditClicks, handlePromptNewClicks, handleWorkflowOrganizeClicks };
