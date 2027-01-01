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
import {saveStorageSettings} from './registry-directory-settings.js';
import {activeWorkflowCategory, findLocalUpload} from './registry-filters-query.js';
import {focusTreeEditInput, setStatus} from './registry-filters-tree.js';
import {render} from './registry-filters-virtual.js';
import {saveAssetTreeEdit, savePromptTreeEdit, saveWorkflowTreeEdit} from './registry-grid-tree.js';
import {directorySettingsPage, isTauriClientMode, uploadInput} from './registry-helpers.js';
import {copyTextToClipboard, guardMatchesManagedSelection, toggleSelectionSet} from './registry-selection.js';
import {activeWorkflowLibraryId, selectedAssetId, selectedAssetIds, selectedLocalUploadId, selectedWorkflowId, selectedWorkflowIds, setActiveWorkflowCategoryId, setActiveWorkflowLibraryId, setPendingDeleteAssetId, setSelectedAssetId, setSelectedLocalUploadId, setSelectedWorkflowId} from './registry-state-group.js';
import {activeTab, assetManageMode, directorySettingsReady, localUploadManageMode, selectedLocalUploadIds, setAssetClipboardValue, setAssetManageMode, setAssetTreeFocus, storageSettingsState, workflowManageMode} from './registry-state-structure.js';
import {directorySettingsSaving, projectDirectoryTemplateManagerState, setAssetEditMode, setAssetTreeEdit, setDirectorySettingsSaving, setPendingBatchDelete, setPendingTreeDelete, setProjectDirectoryTemplateManagerState, setPromptTreeEdit, setWorkflowTreeEdit, thumbnailGeneratorState} from './registry-state.js';

function handleProjectDirectoryClicks2(event, target){
if(target.closest?.('[data-project-directory-template-discard-confirm]')){
        const action = projectDirectoryTemplateManagerState.pendingAction;
        if(projectDirectoryTemplateManagerState.editor) projectDirectoryTemplateManagerState.editor.dirty = false;
        setProjectDirectoryTemplateManagerState({...projectDirectoryTemplateManagerState, pendingAction:null});
        gwCall('settings', 'runProjectDirectoryTemplatePendingAction', action);
        return true;
    }
    if(target.closest?.('[data-project-directory-template-save]')){
        return (async () => {
 await gwCall('settings', 'saveProjectDirectoryTemplate'); return;
        })();
    }
const projectDirectoryTemplateDefault = target.closest?.('[data-project-directory-template-default]');
    if(projectDirectoryTemplateDefault){
        return (async () => {
 await gwCall('settings', 'setProjectDirectoryTemplateDefault', projectDirectoryTemplateDefault.dataset.projectDirectoryTemplateDefault || ''); return;
        })();
    }
const projectDirectoryTemplateArchive = target.closest?.('[data-project-directory-template-archive]');
if(projectDirectoryTemplateArchive){
        setProjectDirectoryTemplateManagerState({...projectDirectoryTemplateManagerState, archiveId:projectDirectoryTemplateArchive.dataset.projectDirectoryTemplateArchive || ''});
        gwCall('settings', 'renderProjectDirectoryTemplateManagerSheet');
        return true;
    }
if(target.closest?.('[data-project-directory-template-archive-cancel]')){
        setProjectDirectoryTemplateManagerState({...projectDirectoryTemplateManagerState, archiveId:''});
        gwCall('settings', 'renderProjectDirectoryTemplateManagerSheet');
        return true;
    }
    if(target.closest?.('[data-project-directory-template-archive-confirm]')){
        return (async () => {
 await gwCall('settings', 'archiveProjectDirectoryTemplate', projectDirectoryTemplateManagerState.archiveId); return;
        })();
    }
if(target.closest?.('[data-storage-close]')){ gwCall('settings', 'closeStorageSettings'); return true; }
    if(target.closest?.('[data-storage-save]')){
        return (async () => {
        if(directorySettingsPage && (!directorySettingsReady || directorySettingsSaving)) return;
        if(directorySettingsPage){
            gwCall('settings', 'syncStorageSettingsInputsToState');
            if(!storageSettingsState.dirs.projects){ setStatus('项目工作区根目录不能为空'); return; }
            thumbnailGeneratorState.directory = document.getElementById('thumbnailDirectory')?.value.trim() || '';
            setDirectorySettingsSaving(true);
            gwCall('settings', 'renderGlobalDirectorySettings');
        }
        try { await saveStorageSettings(); }
        catch(err){ setStatus(err.message || '保存存储设置失败'); }
        finally { if(directorySettingsPage){ setDirectorySettingsSaving(false); gwCall('settings', 'renderGlobalDirectorySettings'); } }
        return;

        })();
    }
if(guardMatchesManagedSelection(target)){
        event.preventDefault();
        event.stopPropagation();
        return true;
    }
if(activeTab === 'assets' && assetManageMode){
        const assetCheck = target.closest?.('[data-asset-check]');
        const assetCard = target.closest?.('[data-asset-card]');
        if(assetCheck || assetCard){
            event.preventDefault();
            event.stopPropagation();
            const id = assetCheck?.dataset.assetCheck || assetCard?.dataset.assetCard || '';
            const selected = toggleSelectionSet(selectedAssetIds, id);
            setSelectedAssetId(selected ? id : (selectedAssetId === id ? '' : selectedAssetId));
            setPendingBatchDelete('');
            gwCall('organize', 'syncAssetSelectionDom');
            return true;
        }
    }
    return false;
}
function handleLocalSettingsClicks(event, target){
    if(target.closest?.('[data-local-caption-run]')){
        return (async () => {
 await gwCall('settings', 'runLocalUploadCaptionSelected'); return;
        })();
    }
const localUpCaptionOne = target.closest?.('[data-localup-caption-one]');
    if(localUpCaptionOne){
        return (async () => {
 await gwCall('settings', 'runLocalUploadCaptionOne', localUpCaptionOne.dataset.localupCaptionOne || ''); return;
        })();
    }
const localUpCaptionCopy = target.closest?.('[data-localup-caption-copy]');
    if(localUpCaptionCopy){
        return (async () => {
 await gwCall('settings', 'copyLocalUploadCaption', localUpCaptionCopy.dataset.localupCaptionCopy || ''); return;
        })();
    }
const localUpCaptionSave = target.closest?.('[data-localup-caption-save]');
    if(localUpCaptionSave){
        return (async () => {
 await gwCall('settings', 'saveLocalUploadCaption', localUpCaptionSave.dataset.localupCaptionSave || ''); return;
        })();
    }
const localUpRename = target.closest?.('[data-localup-rename]');
if(localUpRename){ event.stopPropagation(); gwCall('upload', 'beginLocalUploadInlineRename', localUpRename.dataset.localupRename || ''); return true; }
const localUpDeleteOne = target.closest?.('[data-localup-delete-one]');
    if(localUpDeleteOne){
        return (async () => {
 await gwCall('upload', 'deleteLocalAssets', [localUpDeleteOne.dataset.localupDeleteOne || '']); return;
        })();
    }
const localUpCheck = target.closest?.('[data-localup-check]');
if(localUpCheck){
        const id = localUpCheck.dataset.localupCheck || '';
        const selected = toggleSelectionSet(selectedLocalUploadIds, id);
        setSelectedLocalUploadId(selected ? id : (selectedLocalUploadId === id ? '' : selectedLocalUploadId));
        setPendingBatchDelete('');
        render();
        return true;
    }
const localUpOpen = target.closest?.('[data-localup-open]');
if(localUpOpen){ const it = findLocalUpload(localUpOpen.dataset.localupOpen || ''); if(it?.url) window.open(it.url, '_blank'); return true; }
const localUpCopy = target.closest?.('[data-localup-copy]');
    if(localUpCopy){
        return (async () => {
 const it = findLocalUpload(localUpCopy.dataset.localupCopy || ''); const ok = await copyTextToClipboard(it?.url || ''); setStatus(ok ? '已复制链接' : '复制失败'); return;
        })();
    }
const localUpCard = target.closest?.('[data-localup-card]');
if(localUpCard){
        const id = localUpCard.dataset.localupCard || '';
        if(localUploadManageMode){
            const selected = toggleSelectionSet(selectedLocalUploadIds, id);
            setSelectedLocalUploadId(selected ? id : (selectedLocalUploadId === id ? '' : selectedLocalUploadId));
            setPendingBatchDelete('');
            render();
        } else {
            setSelectedLocalUploadId(id);
            setPendingBatchDelete('');
            gwCall('upload', 'refreshLocalUploadSelectionOnly');
        }
        return true;
    }
    if(target.closest?.('[data-local-pick-folder]')){
        return (async () => {
 await gwCall('upload', 'registerSharedFolder'); return;
        })();
    }
    return false;
}
function handleEditWorkflowClicks(event, target){
if(target.closest?.('[data-workflow-cat-rename]')){
        const cat = activeWorkflowCategory();
        if(!cat) return true;
        setWorkflowTreeEdit({kind:'category-rename', value:cat.name || '', label:'工作流分组名称', categoryId:cat.id});
        setPendingTreeDelete('');
        render();
        focusTreeEditInput('workflowTreeEditInput');
        return true;
    }
    if(target.closest?.('[data-workflow-cat-delete]')){
        return (async () => {
 await gwCall('organize', 'deleteWorkflowCategory'); return;
        })();
    }
const workflowLib = target.closest?.('[data-workflow-lib]');
if(workflowLib){ setActiveWorkflowLibraryId(workflowLib.dataset.workflowLib || ''); setActiveWorkflowCategoryId(''); setSelectedWorkflowId(''); selectedWorkflowIds.clear(); render(); return true; }
const workflowCat = target.closest?.('[data-workflow-cat]');
if(workflowCat){ setActiveWorkflowLibraryId(workflowCat.dataset.workflowCatLib || activeWorkflowLibraryId); setActiveWorkflowCategoryId(workflowCat.dataset.workflowCat || ''); setSelectedWorkflowId(''); selectedWorkflowIds.clear(); render(); return true; }
const workflowCard = target.closest?.('[data-workflow-card]');
if(workflowCard){
        const id = workflowCard.dataset.workflowCard || '';
        if(workflowManageMode){
            const selected = toggleSelectionSet(selectedWorkflowIds, id);
            setSelectedWorkflowId(selected ? id : (selectedWorkflowId === id ? '' : selectedWorkflowId));
        } else {
            setSelectedWorkflowId(id);
        }
        setPendingDeleteAssetId('');
        gwCall('organize', 'syncWorkflowSelectionDom');
        return true;
    }
    if(target.closest?.('[data-asset-tree-edit-save]')){
        return (async () => {
 await saveAssetTreeEdit(); return;
        })();
    }
if(target.closest?.('[data-asset-tree-edit-cancel]')){ setAssetTreeEdit(null); render(); return true; }
    if(target.closest?.('[data-workflow-tree-edit-save]')){
        return (async () => {
 await saveWorkflowTreeEdit(); return;
        })();
    }
if(target.closest?.('[data-workflow-tree-edit-cancel]')){ setWorkflowTreeEdit(null); render(); return true; }
    if(target.closest?.('[data-prompt-tree-edit-save]')){
        return (async () => {
 await savePromptTreeEdit(); return;
        })();
    }
if(target.closest?.('[data-prompt-tree-edit-cancel]')){ setPromptTreeEdit(null); render(); return true; }
const assetEditSave = target.closest?.('[data-asset-edit-save]');
    if(assetEditSave){
        return (async () => {
 await gwCall('settings', 'saveAssetEdit', assetEditSave.dataset.assetEditSave || ''); return;
        })();
    }
if(target.closest?.('[data-asset-edit-cancel]')){ setAssetEditMode(false); render(); return true; }
const assetEditStart = target.closest?.('[data-asset-edit-start]');
if(assetEditStart){ setSelectedAssetId(assetEditStart.dataset.assetEditStart || selectedAssetId); setAssetEditMode(true); setPendingDeleteAssetId(''); render(); return true; }
if(target.closest?.('[data-asset-manage]')){
        setAssetManageMode(!assetManageMode);
        setPendingBatchDelete('');
        if(!assetManageMode) selectedAssetIds.clear();
        render();
        return true;
    }
    if(target.closest?.('[data-asset-select-all]')){
        return (async () => {
 (await gwCall('organize', 'currentAssetItems')).forEach(item => selectedAssetIds.add(item.id)); setPendingBatchDelete(''); render(); return;
        })();
    }
if(target.closest?.('[data-asset-clear-selection]')){ selectedAssetIds.clear(); setPendingBatchDelete(''); render(); return true; }
if(target.closest?.('[data-asset-cut-selected]')){ gwCall('organize', 'setAssetClipboard', 'cut'); return true; }
if(target.closest?.('[data-asset-copy-selected]')){ gwCall('organize', 'setAssetClipboard', 'copy'); return true; }
    return false;
}
function handleOrganizeAssetClicks(event, target){
    if(target.closest?.('[data-asset-paste-clipboard]')){
        return (async () => {
 await gwCall('organize', 'pasteAssetClipboard'); return;
        })();
    }
if(target.closest?.('[data-asset-clear-clipboard]')){ setAssetClipboardValue(null); render(); return true; }
const assetRename = target.closest?.('[data-asset-rename]');
    if(assetRename){
        return (async () => {
 await gwCall('organize', 'renameAssetItem', assetRename.dataset.assetRename || ''); return;
        })();
    }
const assetDelete = target.closest?.('[data-asset-delete]');
    if(assetDelete){
        return (async () => {
 await gwCall('organize', 'deleteAssetItem', assetDelete.dataset.assetDelete || ''); return;
        })();
    }
const assetDownload = target.closest?.('[data-asset-download]');
if(assetDownload){ gwCall('organize', 'downloadAssetItem', assetDownload.dataset.assetDownload || ''); return true; }
const assetOpen = target.closest?.('[data-asset-open]');
if(assetOpen){ gwCall('preview', 'openAssetItem', assetOpen.dataset.assetOpen || ''); return true; }
const avatarCopy = target.closest?.('[data-avatar-copy]');
    if(avatarCopy){
        return (async () => {
        const uri = avatarCopy.dataset.avatarCopy || '';
        const ok = await copyTextToClipboard(uri);
        setStatus(ok ? '已复制 asset:// 地址' : `复制失败，请手动复制：${uri}`);
        return;

        })();
    }
const avatarRegister = target.closest?.('[data-avatar-register]');
    if(avatarRegister){
        return (async () => {
 await gwCall('settings', 'registerAssetAvatar', avatarRegister.dataset.avatarRegister || '', avatarRegister.dataset.avatarProv || ''); return;
        })();
    }
const avatarCheck = target.closest?.('[data-avatar-check]');
    if(avatarCheck){
        return (async () => {
 await gwCall('settings', 'checkAssetAvatarStatus', avatarCheck.dataset.avatarCheck || '', false, avatarCheck.dataset.avatarProv || ''); return;
        })();
    }
    if(target.closest?.('[data-asset-classify-selected]')){
        return (async () => {
 await gwCall('settings', 'runAssetClassifySelected'); return;
        })();
    }
    if(target.closest?.('[data-asset-download-selected]')){
        return (async () => {
 await gwCall('organize', 'downloadSelectedAssets'); return;
        })();
    }
if(target.closest?.('[data-asset-copy-to-canvas]')){ gwCall('canvas', 'copySelectedAssetsToCanvas'); return true; }
    if(target.closest?.('[data-asset-delete-selected]')){
        return (async () => {
 await gwCall('organize', 'deleteSelectedAssets'); return;
        })();
    }
if(target.closest?.('[data-asset-upload]')){
        if(isTauriClientMode()){
            void gwCall('upload', 'uploadViaClientPicker');
            return true;
        }
        if(uploadInput) uploadInput.accept = 'image/*,video/*,audio/*';
        uploadInput?.click();
        return true;
    }
if(target.closest?.('[data-asset-lib-new]')){ setAssetTreeFocus('library'); setAssetTreeEdit({kind:'library-new', placement:'head', value:'新资产库', label:'资产库名称'}); render(); focusTreeEditInput('assetTreeEditInput'); return true; }
    return false;
}

export { handleEditWorkflowClicks, handleLocalSettingsClicks, handleOrganizeAssetClicks };
export { handleProjectDirectoryClicks2 };
