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
import {addRegistryProjectEntity, cycleRegistryProjectEntity, cycleRegistryProjectGate, editRegistryProjectTemplate} from './registry-filters-facet.js';
import {setStatus} from './registry-filters-tree.js';
import {render} from './registry-filters-virtual.js';
import {activeAssetCategory} from './registry-filters.js';
import {activeAssetLibrary, assetCategories, assetClassificationEntriesForLibrary, assetClassificationGroupIdForFilter} from './registry-helpers.js';
import {toggleSelectionSet} from './registry-selection.js';
import {activeAssetCategoryId, activeAssetClassFilter, activeAssetLibraryId, activeLocalUploadClassFilter, selectedAssetIds, selectedCanvasAssetId, selectedCanvasAssetIds, selectedLocalId, selectedLocalIds, selectedLocalUploadId, selectedPromptId, selectedPromptIds, selectedWorkflowId, selectedWorkflowIds, setActiveAssetCategoryId, setActiveAssetClassFilter, setActiveAssetLibraryId, setActiveLocalUploadClassFilter, setActiveLocalUploadFolder, setSelectedAssetId, setSelectedCanvasAssetId, setSelectedLocalId, setSelectedLocalUploadId, setSelectedProjectEntityId, setSelectedPromptId, setSelectedWorkflowId} from './registry-state-group.js';
import {activeTab, canvasAssetManageMode, localLibraryDragBlockUntil, localManageMode, localUploadManageMode, openAssetClassGroup, promptManageMode, selectedLocalUploadIds, setAssetTreeFocus, setLocalUploadClipboardValue, setLocalUploadManageMode, setOpenAssetClassGroup, workflowManageMode} from './registry-state-structure.js';
import {localClassifyPromptOpen, openLocalUploadClassGroup, projectDirectoryTemplateManagerState, setAssetTreeEdit, setLocalClassifyPromptOpen, setOpenLocalUploadClassGroup, setPendingBatchDelete, setPendingTreeDelete, setProjectDirectoryTemplateManagerState, setPromptCreateMode, setPromptEditMode} from './registry-state.js';
import {localUploadClassEntries} from './registry-tree-folder.js';

function handleProjectDirectoryClicks(event, target){
const projectBtn = target.closest?.('[data-project]');
    if(projectBtn){
        return (async () => {
 setSelectedProjectEntityId('');await gwCall('organize', 'loadProjectBoard', projectBtn.dataset.project||'');return;
        })();
    }
    if(target.closest?.('[data-project-add-entity]')){
        return (async () => {
 await addRegistryProjectEntity();return;
        })();
    }
if(target.closest?.('[data-project-proxy-settings]')){ gwCall('settings', 'openProjectProxySettings');return true; }
    if(target.closest?.('[data-project-template]')){
        return (async () => {
 await editRegistryProjectTemplate();return;
        })();
    }
const projectEntity = target.closest?.('[data-project-entity]');
if(projectEntity){ setSelectedProjectEntityId(projectEntity.dataset.projectEntity||'');render();return true; }
const projectEntityStatus = target.closest?.('[data-project-entity-status]');
    if(projectEntityStatus){
        return (async () => {
 await cycleRegistryProjectEntity(projectEntityStatus.dataset.projectEntityStatus||'',projectEntityStatus.dataset.status||'pending');return;
        })();
    }
const projectGate = target.closest?.('[data-project-gate]');
    if(projectGate){
        return (async () => {
 await cycleRegistryProjectGate(projectGate.dataset.projectGate||'',projectGate.dataset.status||'pending');return;
        })();
    }
    if(target.closest?.('[data-project-link-selected]')){
        return (async () => {
 await gwCall('organize', 'linkSelectedRegistryAssets');return;
        })();
    }
const localLibraryRename = target.closest?.('[data-local-library-rename]');
    if(localLibraryRename){
        return (async () => {
 await gwCall('upload', 'renameActiveLocalLibrary'); return;
        })();
    }
const localLibraryTab = target.closest?.('[data-local-library-tab]');
    if(localLibraryTab){
        return (async () => {
        if(Date.now() < localLibraryDragBlockUntil) return;
        await gwCall('upload', 'switchLocalLibrary', localLibraryTab.dataset.localLibraryTab || 'local');
        return;

        })();
    }
    if(target.closest?.('[data-project-directory-template-manager-open]')){
        return (async () => {
 await gwCall('settings', 'openProjectDirectoryTemplateManagerSheet'); return;
        })();
    }
if(target.closest?.('[data-project-directory-template-manager-close]')){ gwCall('settings', 'closeProjectDirectoryTemplateManagerSheet'); return true; }
const projectDirectoryTemplateSelect = target.closest?.('[data-project-directory-template-select]');
if(projectDirectoryTemplateSelect){
        gwCall('settings', 'requestProjectDirectoryTemplatePendingAction', {kind:'select', templateId:projectDirectoryTemplateSelect.dataset.projectDirectoryTemplateSelect || ''});
        return true;
    }
if(target.closest?.('[data-project-directory-template-new]')){ gwCall('settings', 'requestProjectDirectoryTemplatePendingAction', {kind:'new'}); return true; }
const projectDirectoryTemplateCopy = target.closest?.('[data-project-directory-template-copy]');
if(projectDirectoryTemplateCopy){
        gwCall('settings', 'requestProjectDirectoryTemplatePendingAction', {kind:'copy', templateId:projectDirectoryTemplateCopy.dataset.projectDirectoryTemplateCopy || ''});
        return true;
    }
if(target.closest?.('[data-project-directory-template-discard-cancel]')){
        setProjectDirectoryTemplateManagerState({...projectDirectoryTemplateManagerState, pendingAction:null});
        gwCall('settings', 'renderProjectDirectoryTemplateManagerSheet');
        return true;
    }
    return false;
}
function handleLocalCanvasClicks(event, target){
if(activeTab === 'local' && localUploadManageMode){
        const localUpCheck = target.closest?.('[data-localup-check]');
        const localUpCard = target.closest?.('[data-localup-card]');
        if(localUpCheck || localUpCard){
            event.preventDefault();
            event.stopPropagation();
            const id = localUpCheck?.dataset.localupCheck || localUpCard?.dataset.localupCard || '';
            const selected = toggleSelectionSet(selectedLocalUploadIds, id);
            setSelectedLocalUploadId(selected ? id : (selectedLocalUploadId === id ? '' : selectedLocalUploadId));
            setPendingBatchDelete('');
            gwCall('upload', 'refreshLocalUploadSelectionOnly');
            return true;
        }
    }
if(activeTab === 'local' && localManageMode){
        const localCheck = target.closest?.('[data-local-check]');
        const localCard = target.closest?.('[data-local-card]');
        if(localCheck || localCard){
            event.preventDefault();
            event.stopPropagation();
            const id = localCheck?.dataset.localCheck || localCard?.dataset.localCard || '';
            const selected = toggleSelectionSet(selectedLocalIds, id);
            setSelectedLocalId(selected ? id : (selectedLocalId === id ? '' : selectedLocalId));
            setPendingBatchDelete('');
            gwCall('upload', 'syncLocalSelectionDom');
            return true;
        }
    }
if(activeTab === 'workflows' && workflowManageMode){
        const workflowCheck = target.closest?.('[data-workflow-check]');
        const workflowCard = target.closest?.('[data-workflow-card]');
        if(workflowCheck || workflowCard){
            event.preventDefault();
            event.stopPropagation();
            const id = workflowCheck?.dataset.workflowCheck || workflowCard?.dataset.workflowCard || '';
            const selected = toggleSelectionSet(selectedWorkflowIds, id);
            setSelectedWorkflowId(selected ? id : (selectedWorkflowId === id ? '' : selectedWorkflowId));
            setPendingBatchDelete('');
            gwCall('organize', 'syncWorkflowSelectionDom');
            return true;
        }
    }
if(activeTab === 'prompts' && promptManageMode){
        const promptCheck = target.closest?.('[data-prompt-check]');
        const promptRow = target.closest?.('[data-prompt-row]');
        if(promptCheck || promptRow){
            event.preventDefault();
            event.stopPropagation();
            const id = promptCheck?.dataset.promptCheck || promptRow?.dataset.promptRow || '';
            const selected = toggleSelectionSet(selectedPromptIds, id);
            setSelectedPromptId(selected ? id : (selectedPromptId === id ? '' : selectedPromptId));
            setPromptEditMode(false);
            setPromptCreateMode(false);
            setPendingBatchDelete('');
            render();
            return true;
        }
    }
if(activeTab === 'canvas-assets' && canvasAssetManageMode){
        const canvasCheck = target.closest?.('[data-canvas-asset-check]');
        const canvasCard = target.closest?.('[data-canvas-asset-card]');
        if(canvasCheck || canvasCard){
            event.preventDefault();
            event.stopPropagation();
            const id = canvasCheck?.dataset.canvasAssetCheck || canvasCard?.dataset.canvasAssetCard || '';
            const selected = toggleSelectionSet(selectedCanvasAssetIds, id);
            setSelectedCanvasAssetId(selected ? id : (selectedCanvasAssetId === id ? '' : selectedCanvasAssetId));
            gwCall('canvas', 'refreshCanvasAssetSelectionOnly');
            return true;
        }
    }
    return false;
}
function handleUploadLocalClicks(event, target){
const localUpFolder = target.closest?.('[data-localup-folder]');
if(localUpFolder){
        setActiveLocalUploadFolder(localUpFolder.dataset.localupFolder || '');
        setActiveLocalUploadClassFilter('');
        setSelectedLocalUploadId('');
        selectedLocalUploadIds.clear();
        setPendingBatchDelete('');
        render();
        return true;
    }
if(target.closest?.('[data-localup-class-root]')){
        if(!localUploadClassEntries().length) setStatus('暂无智能分类，请先选择图片并点击“智能分类”');
        return true;
    }
const localUpClassGroup = target.closest?.('[data-localup-class-group]');
if(localUpClassGroup){
        const groupId = localUpClassGroup.dataset.localupClassGroup || '';
        setOpenLocalUploadClassGroup(openLocalUploadClassGroup === groupId ? '' : groupId);
        render();
        return true;
    }
const localUpClass = target.closest?.('[data-localup-class-filter]');
if(localUpClass){
        const nextFilter = localUpClass.dataset.localupClassFilter || '';
        setActiveLocalUploadClassFilter(activeLocalUploadClassFilter === nextFilter ? '' : nextFilter);
        // 不再联动展开左侧「智能分类」分组；也不再清空预览选中——切换分类时保持当前预览的那张图，
        // 方便频繁切分类找相似图片。
        selectedLocalUploadIds.clear();
        setPendingBatchDelete('');
        render();
        return true;
    }
if(target.closest?.('[data-localup-manage]')){
        setLocalUploadManageMode(!localUploadManageMode);
        if(!localUploadManageMode) selectedLocalUploadIds.clear();
        render();
        return true;
    }
    if(target.closest?.('[data-localup-select-all]')){
        return (async () => {
 (await gwCall('upload', 'localUploadItems')).forEach(item => selectedLocalUploadIds.add(item.id)); render(); return;
        })();
    }
if(target.closest?.('[data-localup-clear]')){ selectedLocalUploadIds.clear(); render(); return true; }
    if(target.closest?.('[data-localup-download-selected]')){
        return (async () => {
 await gwCall('upload', 'downloadSelectedLocalUploads'); return;
        })();
    }
if(target.closest?.('[data-localup-canvas-selected]')){ gwCall('canvas', 'copySelectedLocalUploadsToCanvas'); return true; }
if(target.closest?.('[data-localup-cut-selected]')){ gwCall('upload', 'setLocalUploadClipboard'); return true; }
    if(target.closest?.('[data-localup-paste-clipboard]')){
        return (async () => {
 await gwCall('upload', 'pasteLocalUploadClipboard'); return;
        })();
    }
if(target.closest?.('[data-localup-clear-clipboard]')){ setLocalUploadClipboardValue(null); render(); return true; }
const localUpDownload = target.closest?.('[data-localup-download]');
if(localUpDownload){ gwCall('upload', 'downloadLocalUpload', localUpDownload.dataset.localupDownload || ''); return true; }
    if(target.closest?.('[data-localup-delete-selected]')){
        return (async () => {
 await gwCall('upload', 'deleteLocalAssets', [...selectedLocalUploadIds]); return;
        })();
    }
if(target.closest?.('[data-local-classify-toggle]')){ setLocalClassifyPromptOpen(!localClassifyPromptOpen); render(); return true; }
    if(target.closest?.('[data-local-classify-run]')){
        return (async () => {
 await gwCall('settings', 'runLocalUploadClassifySelected'); return;
        })();
    }
    return false;
}
function handleAssetRenameClicks(event, target){
if(target.closest?.('[data-asset-lib-rename]')){
        const row = target.closest('[data-asset-lib]');
        if(row) ((__gw_new) => (setActiveAssetLibraryId(__gw_new), __gw_new))(row.dataset.assetLib || activeAssetLibraryId);
        setAssetTreeFocus('library');
        setAssetTreeEdit({kind:'library-rename', value:activeAssetLibrary()?.name || '', label:'资产库名称'});
        setPendingTreeDelete('');
        render(); return true;
    }
    if(target.closest?.('[data-asset-lib-delete]')){
        return (async () => {
        const row = target.closest('[data-asset-lib]');
        if(row) ((__gw_new) => (setActiveAssetLibraryId(__gw_new), __gw_new))(row.dataset.assetLib || activeAssetLibraryId);
        await gwCall('organize', 'deleteAssetLibrary'); return;

        })();
    }
if(target.closest?.('[data-asset-cat-new]')){
        const row = target.closest('[data-asset-lib]');
        const catRow = target.closest('[data-asset-cat]');
        if(row) ((__gw_new) => (setActiveAssetLibraryId(__gw_new), __gw_new))(row.dataset.assetLib || activeAssetLibraryId);
        if(catRow) ((__gw_new) => (setActiveAssetLibraryId(__gw_new), __gw_new))(catRow.dataset.assetCatLib || activeAssetLibraryId);
        setAssetTreeEdit({kind:'category-new', value:'新分组', label:'分组名称'});
        setPendingTreeDelete('');
        render(); return true;
    }
if(target.closest?.('[data-asset-cat-rename]')){
        const row = target.closest('[data-asset-cat]');
        if(row){ setActiveAssetLibraryId(row.dataset.assetCatLib || activeAssetLibraryId); setActiveAssetCategoryId(row.dataset.assetCat || activeAssetCategoryId); }
        setAssetTreeFocus('category');
        setAssetTreeEdit({kind:'category-rename', value:activeAssetCategory()?.name || '', label:'分组名称'});
        setPendingTreeDelete('');
        render(); return true;
    }
    if(target.closest?.('[data-asset-cat-delete]')){
        return (async () => {
        const row = target.closest('[data-asset-cat]');
        if(row){ setActiveAssetLibraryId(row.dataset.assetCatLib || activeAssetLibraryId); setActiveAssetCategoryId(row.dataset.assetCat || activeAssetCategoryId); }
        await gwCall('organize', 'deleteAssetCategory'); return;

        })();
    }
const assetLib = target.closest?.('[data-asset-lib]');
if(assetLib){ setActiveAssetLibraryId(assetLib.dataset.assetLib || ''); setAssetTreeFocus('library'); setActiveAssetClassFilter(''); setActiveAssetCategoryId(assetCategories()[0]?.id || ''); setSelectedAssetId(''); selectedAssetIds.clear(); render(); return true; }
const assetClassRoot = target.closest?.('[data-asset-class-root]');
if(assetClassRoot){
        setActiveAssetLibraryId(assetClassRoot.dataset.assetClassRoot || activeAssetLibraryId);
        setAssetTreeFocus('class');
        if(!assetClassificationEntriesForLibrary(activeAssetLibrary()).length) setStatus('暂无智能分类，请先选择图片并点击“智能分类”');
        return true;
    }
const assetClassGroup = target.closest?.('[data-asset-class-group]');
if(assetClassGroup){
        setOpenAssetClassGroup(openAssetClassGroup === (assetClassGroup.dataset.assetClassGroup || '') ? '' : (assetClassGroup.dataset.assetClassGroup || ''));
        render();
        return true;
    }
const assetClass = target.closest?.('[data-asset-class-filter]');
if(assetClass){
        setActiveAssetLibraryId(assetClass.dataset.assetClassLib || activeAssetLibraryId);
        const nextFilter = assetClass.dataset.assetClassFilter || '';
        setActiveAssetClassFilter(activeAssetClassFilter === nextFilter ? '' : nextFilter);
        if(activeAssetClassFilter) {
            setOpenAssetClassGroup(assetClassificationGroupIdForFilter(activeAssetClassFilter, assetClassificationEntriesForLibrary(activeAssetLibrary())) || openAssetClassGroup);
        }
        setAssetTreeFocus('class');
        setSelectedAssetId('');
        selectedAssetIds.clear();
        setPendingBatchDelete('');
        render();
        return true;
    }
const assetCat = target.closest?.('[data-asset-cat]');
if(assetCat){ setActiveAssetLibraryId(assetCat.dataset.assetCatLib || activeAssetLibraryId); setActiveAssetCategoryId(assetCat.dataset.assetCat || ''); setActiveAssetClassFilter(''); setAssetTreeFocus('category'); setSelectedAssetId(''); selectedAssetIds.clear(); render(); return true; }
    return false;
}

export { handleAssetRenameClicks, handleLocalCanvasClicks, handleProjectDirectoryClicks, handleUploadLocalClicks };
