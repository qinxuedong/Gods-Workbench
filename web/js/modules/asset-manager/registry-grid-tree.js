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

import assetManagerApi from './api.js';
import assetManagerHttp from './http.js';
import {workflowCategoryId, workflowLibraryId} from './workflow-assets.js';
import {gwCall} from './domain-gate.js';
import {registryRecentProjects} from './registry-filters-folder.js';
import {customAssetLibraryBaseItems} from './registry-filters-group.js';
import {activeWorkflowCategory} from './registry-filters-query.js';
import {registryStructureIsRenderable, renderRegistryVersionStructureRemoveDialog, showAssetFailure} from './registry-filters-rack.js';
import {promptCategoryVersion, requireExpectedVersion, showAssetNotice} from './registry-filters-source.js';
import {activeWorkflowLibrary, assetInboxUnreadCount, normalizeRegistryAssetStructure, registryStructureMemberAsset} from './registry-filters-structure.js';
import {apiJsonResponse, setStatus} from './registry-filters-tree.js';
import {render} from './registry-filters-virtual.js';
import {activeAssetCategory} from './registry-filters.js';
import {reloadRegistryAssetStructure} from './registry-grid-board.js';
import {closeRegistryVersionStructureRemoveDialog} from './registry-grid-structure.js';
import {focusRegistryStructureMemberAfterRemoval} from './registry-grid.js';
import {activeAssetLibrary, activePromptLibrary, registryProjectAssetCounts} from './registry-helpers.js';
import {assetBoardById, captureRegistrySessionSelection} from './registry-session.js';
import {activeAssetCategoryId, activeAssetLibraryId, activePromptLibraryId, activeWorkflowCategoryId, activeWorkflowLibraryId, detailViewerState, registryAssets, registryDetail, setActiveAssetCategoryId, setActiveAssetClassFilter, setActiveAssetLibraryId, setActivePromptLibraryId, setActiveWorkflowCategoryId, setActiveWorkflowLibraryId, setRegistryDetail, setRegistrySelectionAnchorId, setSelectedRegistryAssetId} from './registry-state-group.js';
import {activeTab, boardFolderSelection, boardGroupSelection, boardReferenceCanvasSelection, boardSourceSelection, registryAssetStructures, registrySelectedIds, registryStructureRemoveState, setAssetTreeFocus, setPromptTreeFocus, setRegistryProjectCountsStale, setRegistryStructureMutationId, setRegistryStructureRemoveState} from './registry-state-structure.js';
import {activePromptCategory, assetLibrary, assetTreeEdit, boardCollapsedFolders, boardHiddenFolders, promptLibrary, promptTreeEdit, registryProjectCountsLoading, setActivePromptCategory, setAssetLibrary, setAssetTreeEdit, setPendingTreeDelete, setPromptLibrary, setPromptTreeEdit, setRegistryAssetStructuresRevision, setRegistryProjectCountsLoading, setWorkflowTreeEdit, workflowTreeEdit} from './registry-state.js';
import {closeRegistryStructureMenu} from './registry-structure-menu.js';
import {customBoardCachedFolderEntries, customBoardFolderParentPaths} from './registry-tree-board.js';
import {customBoardFolderTree} from './registry-tree-group.js';

async function refreshRegistryProjectCounts(renderNow = true){
    if(registryProjectCountsLoading) return;
    const recent = registryRecentProjects();
    if(!recent.length) return;
    setRegistryProjectCountsLoading(true);
    try {
        await Promise.all(recent.map(async proj => {
            try {
                const res = await apiJsonResponse(assetManagerApi.getRegistryAssets(`project_id=${encodeURIComponent(proj.id)}&limit=1`));
                const total = Number(res?.total);
                if(Number.isFinite(total)){
                    proj.asset_count = total;
                    registryProjectAssetCounts.set(proj.id, total);
                }
            } catch(_) {}
        }));
    } finally {
        setRegistryProjectCountsLoading(false);
    }
    setRegistryProjectCountsStale(false);

    // 不再排这个任务，于是这里也不会多画一帧。本函数保持「被调用即读权威计数并重绘」的语义，
    // 写后 / 索引任务后刷新仍会看到回落后的准确计数。
    if(renderNow) render();
}
async function releaseRegistryStructureMembers(structure, assetIds=[]){
    if(!structure || !['version','group'].includes(structure.structure_type)) throw new Error('待解除的结构不存在');
    const removing = new Set(assetIds.map(value => String(value || '').trim()).filter(Boolean));
    const remaining = structure.members.map(member => member.asset_id).filter(id => !removing.has(id));
    const isGroup = structure.structure_type === 'group';
    setRegistryStructureMutationId(structure.id);
    try {
        if(remaining.length >= 2){
            const payload = {asset_ids:remaining, expected_version:structure.version};
            // 当前代表素材被移出时必须改指剩余成员，否则服务端按非法成员拒绝。
            if(!remaining.includes(structure.current_asset_id)) payload.current_asset_id = remaining[0];
            const patchRequest = typeof assetManagerApi?.updateAssetStructure === 'function'
                ? assetManagerApi.updateAssetStructure(structure.id, payload)
                : assetManagerHttp.request(
                    `/api/asset-registry/asset-structures/${encodeURIComponent(structure.id)}`,
                    {method:'PATCH', credentials:'same-origin', headers:{'Content-Type':'application/json'}, body:JSON.stringify(payload)}
                );
            const data = await apiJsonResponse(patchRequest);
            const updated = normalizeRegistryAssetStructure(data?.structure || {});
            if(updated.id) registryAssetStructures.set(updated.id, updated);
            setStatus(`已移出 ${removing.size} 项素材，${isGroup ? '组结构' : '版本结构'}保留 ${remaining.length} 项`);
        } else {
            const deleted = await apiJsonResponse(assetManagerApi.deleteAssetStructure(structure.id, structure.version));
            const latestRevision = Number(deleted?.revision);
            if(Number.isFinite(latestRevision) && latestRevision >= 1) ((__gw_new) => (setRegistryAssetStructuresRevision(__gw_new), __gw_new))(latestRevision);
            registryAssetStructures.delete(structure.id);
            setStatus(`已解除${isGroup ? '组结构' : '版本结构'}`);
        }
    } catch(err) {
        // CAS 冲突时先回读结构真值，让下一次提交以服务端最新版本进行。
        await reloadRegistryAssetStructure(structure.id).catch(() => null);
        throw err;
    } finally {
        setRegistryStructureMutationId('');
    }
    closeRegistryStructureMenu();
    render();
}
async function setRegistryVersionStructureCurrent(structureId, assetId){
    const structure = registryAssetStructures.get(String(structureId || ''));
    const nextAssetId = String(assetId || '').trim();
    if(!structure || structure.structure_type !== 'version') return;
    if(!structure.members.some(member => member.asset_id === nextAssetId)) throw new Error('该素材不属于当前版本结构');
    if(typeof assetManagerApi.setAssetStructureCurrent !== 'function') throw new Error('版本结构接口尚未加载');
    setRegistryStructureMutationId(structure.id);
    render();
    try {
        const data = await apiJsonResponse(assetManagerApi.setAssetStructureCurrent(structure.id, {
            current_asset_id:nextAssetId,
            expected_version:structure.version,
        }));
        const updated = normalizeRegistryAssetStructure(data?.structure || {});
        if(!registryStructureIsRenderable(updated)) throw new Error('服务端未返回可用的版本结构');
        registryAssetStructures.set(updated.id, updated);
        setSelectedRegistryAssetId(updated.current_asset_id);
        setRegistryDetail(registryAssets.find(item => item.id === updated.current_asset_id)
            || registryStructureMemberAsset(updated, updated.current_asset_id)
            || null);
        setRegistryStructureMutationId('');
        render();
        setStatus(`当前最终版本已切换为 ${registryDetail?.name || '所选素材'}`);
        return updated;
    } catch(err) {
        // CAS 冲突或权限变化时，重新读取服务端真值，避免以旧 version 覆盖当前结果。
        const reloaded = await reloadRegistryAssetStructure(structure.id).catch(() => null);
        setRegistryStructureMutationId('');
        render();
        // The version rail inside an already-open scoped reference canvas is
        // not part of the registry render tree. Rebuild it only after a
        // successful server read so the rail reflects the authoritative CAS
        // result without closing the canvas or losing its placed nodes.
        const refreshReferenceCanvas = reloaded !== null
            && detailViewerState.open
            && detailViewerState.referenceCanvasMode
            && detailViewerState.referenceCanvasStructureId === structure.id;
        if(refreshReferenceCanvas) gwCall('preview', 'renderDetailViewer');
        throw err;
    } finally {
        setRegistryStructureMutationId('');
    }
}
async function confirmRegistryVersionStructureRemoval(){
    const structure = registryAssetStructures.get(registryStructureRemoveState.structureId);
    if(!structure || !['version','group'].includes(structure.structure_type) || registryStructureRemoveState.busy) return;
    if(typeof assetManagerApi.deleteAssetStructure !== 'function') throw new Error('结构解除接口尚未加载');
    setRegistryStructureRemoveState({...registryStructureRemoveState, busy:true, error:''});
    setRegistryStructureMutationId(structure.id);
    renderRegistryVersionStructureRemoveDialog();
    render();
    try {
        const deleted = await apiJsonResponse(assetManagerApi.deleteAssetStructure(structure.id, structure.version));
        const latestRevision = Number(deleted?.revision);
        if(Number.isFinite(latestRevision) && latestRevision >= 1) ((__gw_new) => (setRegistryAssetStructuresRevision(__gw_new), __gw_new))(latestRevision);
        const restoredAssetId = structure.current_asset_id;
        registryAssetStructures.delete(structure.id);
        setRegistryStructureMutationId('');
        closeRegistryVersionStructureRemoveDialog(true);
        render();
        focusRegistryStructureMemberAfterRemoval(restoredAssetId);
        setStatus(`${structure.structure_type === 'group' ? '已解组' : '已解除版本结构'}，恢复 ${structure.members.length} 项素材`);
    } catch(err) {
        // CAS 冲突时先回读结构真值，让确认层以服务端最新版本重新提交。
        await reloadRegistryAssetStructure(structure.id).catch(() => null);
        setRegistryStructureMutationId('');
        setRegistryStructureRemoveState({...registryStructureRemoveState, busy:false, error:err.message || (structure.structure_type === 'group' ? '解组失败' : '解除版本结构失败')});
        render();
        renderRegistryVersionStructureRemoveDialog();
        throw err;
    } finally {
        setRegistryStructureMutationId('');
    }
}
async function uploadAssetInboxFiles(files){
    const list = Array.from(files || []).filter(Boolean);
    if(!list.length) return;
    const form = new FormData();
    list.forEach(file => form.append('files', file, file.name));
    try{
        const result = await apiJsonResponse(assetManagerHttp.request('/api/asset-inbox/upload', {method:'POST', credentials:'same-origin', body:form}));
        showAssetNotice(`已上传 ${Number(result.count || list.length)} 个文件到收集箱`);

        await gwCall('inbox', 'loadAssetInbox', {refresh:true});
        // 用户此刻正在收集箱里看到新文件，角标不应再算作未读。
        if(activeTab === 'inbox' && assetInboxUnreadCount() > 0) await gwCall('inbox', 'markAssetInboxViewed');
    }catch(error){
        showAssetFailure('上传到收集箱失败', error);
    }
    if(activeTab === 'inbox') render();
}
async function setRegistryImageVersionHidden(assetId,versionId,versionNumber=0,hidden=false){
    if(!assetId || !versionId || versionId==='original') return;
    await apiJsonResponse(assetManagerApi.updateRegistryImageVersion(assetId, versionId, {hidden:Boolean(hidden)}));
    await gwCall('preview', 'refreshRegistryAssetAfterImageVersion', assetId);
    render();
    setStatus(`图片版本 V${Number(versionNumber||0)} 已${hidden?'隐藏':'显示'}`);
}
async function deleteRegistryImageVersion(assetId,versionId,versionNumber=0){
    if(!assetId || !versionId || versionId==='original') return;
    if(!window.confirm(`删除图片版本 V${Number(versionNumber||0)}？引用该版本的参考画布将回退到原始素材。`)) return;
    await apiJsonResponse(assetManagerApi.deleteRegistryImageVersion(assetId, versionId));
    await gwCall('preview', 'refreshRegistryAssetAfterImageVersion', assetId);
    render();
    setStatus(`已删除图片版本 V${Number(versionNumber||0)}`);
}
function handleBoardFolderClicks2(event, target){
const boardFolderVisibility = target.closest?.('[data-board-folder-visibility]');
if(boardFolderVisibility){
        const boardId = boardFolderVisibility.dataset.boardId || activeTab;
        const path = boardFolderVisibility.dataset.boardFolderVisibility || '';
        const hidden = new Set(boardHiddenFolders[boardId] || []);
        if(hidden.has(path)) hidden.delete(path); else hidden.add(path);
        boardHiddenFolders[boardId] = [...hidden];
        gwCall('organize', 'saveHiddenLibraryFolders');
        registrySelectedIds.clear();
        captureRegistrySessionSelection({force:true});
        setRegistrySelectionAnchorId('');
        setSelectedRegistryAssetId('');
        setRegistryDetail(null);
        render();
        setStatus(hidden.has(path) ? '已隐藏该文件夹内素材，目录仍保留' : '已显示该文件夹内素材');
        return true;
    }
const boardFolderExpandAll = target.closest?.('[data-board-folder-expand-all]');
if(boardFolderExpandAll){
        boardCollapsedFolders[boardFolderExpandAll.dataset.boardFolderExpandAll || activeTab] = [];
        gwCall('organize', 'saveCollapsedLibraryFolders');
        render();
        return true;
    }
const boardFolderCollapseAll = target.closest?.('[data-board-folder-collapse-all]');
if(boardFolderCollapseAll){
        const boardId = boardFolderCollapseAll.dataset.boardFolderCollapseAll || activeTab;
        const board = assetBoardById(boardId);
        boardCollapsedFolders[boardId] = customBoardFolderParentPaths(customBoardFolderTree(customAssetLibraryBaseItems(board), customBoardCachedFolderEntries(board, customAssetLibraryBaseItems(board))));
        gwCall('organize', 'saveCollapsedLibraryFolders');
        render();
        return true;
    }
const boardGroup = target.closest?.('[data-board-group]');
if(boardGroup){
        const boardId = boardGroup.dataset.boardId || activeTab;
        const groupId = boardGroup.dataset.boardGroup || '';
        boardGroupSelection[boardId] = boardGroupSelection[boardId] === groupId ? '' : groupId;
        boardFolderSelection[boardId] = '';
        boardReferenceCanvasSelection[boardId] = '';
        registrySelectedIds.clear();
        captureRegistrySessionSelection({force:true});
        setRegistrySelectionAnchorId('');
        setSelectedRegistryAssetId('');
        setRegistryDetail(null);
        render();
        return true;
    }
const boardReferenceCanvas = target.closest?.('[data-board-reference-canvas]');
if(boardReferenceCanvas){
        const boardId = boardReferenceCanvas.dataset.boardId || activeTab;
        const canvasId = boardReferenceCanvas.dataset.boardReferenceCanvas || '';
        boardReferenceCanvasSelection[boardId] = boardReferenceCanvasSelection[boardId] === canvasId ? '' : canvasId;
        boardFolderSelection[boardId] = '';
        boardGroupSelection[boardId] = '';
        if(!assetBoardById(boardId)?.sourceBoard) boardSourceSelection[boardId] = '';
        registrySelectedIds.clear();
        captureRegistrySessionSelection({force:true});
        setRegistrySelectionAnchorId('');
        setSelectedRegistryAssetId('');
        setRegistryDetail(null);
        render();
        return true;
    }
    return false;
}
async function saveAssetTreeEdit(){
    if(!assetTreeEdit) return;
    const name = document.getElementById('assetTreeEditInput')?.value || '';
    if(!String(name || '').trim()){
        setStatus('名称不能为空');
        return;
    }
    let data = null;
    if(assetTreeEdit.kind === 'library-new'){
        data = await apiJsonResponse(assetManagerApi.createAssetLibrary({name, expected_version:requireExpectedVersion(assetLibrary.version, '素材库目录')}));
        setAssetLibrary(data.library || assetLibrary);
        setActiveAssetLibraryId(data.asset_library?.id || activeAssetLibraryId);
        setActiveAssetClassFilter('');
        setAssetTreeFocus('library');
    } else if(assetTreeEdit.kind === 'library-rename'){
        const lib = activeAssetLibrary();
        if(!lib) return;
        data = await apiJsonResponse(assetManagerApi.renameAssetLibrary(lib.id, {name, expected_version:requireExpectedVersion(lib.version, '素材库')}));
        setAssetLibrary(data.library || assetLibrary);
        setAssetTreeFocus('library');
    } else if(assetTreeEdit.kind === 'category-new'){
        data = await apiJsonResponse(assetManagerApi.createAssetLibraryCategory({library_id:activeAssetLibraryId, name, type:'image', expected_version:requireExpectedVersion(activeAssetLibrary()?.version, '素材库')}));
        setAssetLibrary(data.library || assetLibrary);
        setActiveAssetCategoryId(data.category?.id || activeAssetCategoryId);
        setActiveAssetClassFilter('');
        setAssetTreeFocus('category');
    } else if(assetTreeEdit.kind === 'category-rename'){
        const cat = activeAssetCategory();
        if(!cat) return;
        data = await apiJsonResponse(assetManagerApi.renameAssetLibraryCategory(cat.id, {name, library_id:activeAssetLibraryId, expected_version:requireExpectedVersion(cat.version, '素材分类')}));
        setAssetLibrary(data.library || assetLibrary);
        setAssetTreeFocus('category');
    }
    setAssetTreeEdit(null);
    setPendingTreeDelete('');
    render();
    setStatus('已保存');
}
async function saveWorkflowTreeEdit(){
    if(!workflowTreeEdit) return;
    const name = document.getElementById('workflowTreeEditInput')?.value || '';
    if(!String(name || '').trim()){
        setStatus('名称不能为空');
        return;
    }
    if(workflowTreeEdit.kind === 'category-new'){
        const lib = activeWorkflowLibrary();
        if(!lib){
            setStatus('请先选择资产库');
            return;
        }
        setActiveWorkflowLibraryId(workflowLibraryId(lib) || activeWorkflowLibraryId);
        const data = await apiJsonResponse(assetManagerApi.createAssetLibraryCategory({library_id:activeWorkflowLibraryId, name, type:'workflow', expected_version:lib.version}));
        setAssetLibrary(data.asset_library || assetLibrary);
        setActiveWorkflowCategoryId(workflowCategoryId(data.category) || activeWorkflowCategoryId);
    } else if(workflowTreeEdit.kind === 'category-rename'){
        const cat = activeWorkflowCategory();
        const categoryId = workflowTreeEdit.categoryId || cat?.id || activeWorkflowCategoryId;
        if(!categoryId) return;
        const data = await apiJsonResponse(assetManagerApi.renameAssetLibraryCategory(categoryId, {name, library_id:activeWorkflowLibraryId, expected_version:requireExpectedVersion(cat?.version, '素材分类')}));
        setAssetLibrary(data.library || assetLibrary);
        setActiveWorkflowCategoryId(categoryId);
    }
    setWorkflowTreeEdit(null);
    setPendingTreeDelete('');
    render();
    setStatus('已保存');
}
async function savePromptTreeEdit(){
    if(!promptTreeEdit) return;
    const name = document.getElementById('promptTreeEditInput')?.value || '';
    if(!String(name || '').trim()){
        setStatus('名称不能为空');
        return;
    }
    let data = null;
    if(promptTreeEdit.kind === 'library-new'){
        data = await apiJsonResponse(assetManagerApi.createPromptLibrary({name, expected_version:requireExpectedVersion(promptLibrary.version, '提示词库目录')}));
        setPromptLibrary(data.library || promptLibrary);
        setActivePromptLibraryId(data.prompt_library?.id || activePromptLibraryId);
        setActivePromptCategory('all');
        setPromptTreeFocus('library');
    } else if(promptTreeEdit.kind === 'library-rename'){
        const lib = activePromptLibrary();
        if(!lib) return;
        data = await apiJsonResponse(assetManagerApi.renamePromptLibrary(lib.id, {name, expected_version:requireExpectedVersion(lib.version, '提示词库')}));
        setPromptLibrary(data.library || promptLibrary);
        setPromptTreeFocus('library');
    } else if(promptTreeEdit.kind === 'category-new'){
        const lib = activePromptLibrary();
        data = await apiJsonResponse(assetManagerApi.createPromptLibraryCategory({library_id:lib?.id || 'system', name, expected_version:requireExpectedVersion(lib?.version, '提示词库')}));
        setPromptLibrary(data.library || promptLibrary);
        setActivePromptCategory(data.category?.id || activePromptCategory);
        setPromptTreeFocus('category');
    } else if(promptTreeEdit.kind === 'category-rename'){
        data = await apiJsonResponse(assetManagerApi.renamePromptLibraryCategory(activePromptCategory, {name, expected_version:promptCategoryVersion(activePromptCategory)}));
        setPromptLibrary(data.library || promptLibrary);
        setPromptTreeFocus('category');
    }
    setPromptTreeEdit(null);
    setPendingTreeDelete('');
    render();
    setStatus('已保存');
}

export { confirmRegistryVersionStructureRemoval, deleteRegistryImageVersion, handleBoardFolderClicks2 };
export { refreshRegistryProjectCounts, releaseRegistryStructureMembers, saveAssetTreeEdit, savePromptTreeEdit };
export { saveWorkflowTreeEdit, setRegistryImageVersionHidden, setRegistryVersionStructureCurrent };
export { uploadAssetInboxFiles };
