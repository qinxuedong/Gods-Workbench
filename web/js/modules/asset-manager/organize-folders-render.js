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

import { organizeState } from './organize-state.js';
import { assetItemsForClassFilter, assetKindLabel } from './organize-folders.js';
import { assetOrganizeMoveAssets } from './organize-folders-actions.js';
import { clearAssetOrganizeDropHint, openAssetOrganizeDialog, renderCustomBoardFolderCreateModal } from './organize-dialogs.js';
import { saveCollapsedLibraryFolders } from './organize-libraries.js';
import { selectedAsset, selectedAssetImageItems } from './organize-batch-ops.js';
import { ASSET_ORGANIZE_UNDO_LIMIT, activeAssetCategory, activeAssetCategoryId, activeAssetClassEntry, activeAssetClassFilter, activeAssetLibraryId, activeTab, apiJsonResponse, assetBoardById, assetCategories, assetClassificationSearchText, assetLibraries, assetLibrary, assetMoveTarget, assetOrganizeAbsPath, assetOrganizeAskConflict, assetOrganizeDrag, assetOrganizeDropTargetFor, assetOrganizeDropZoneFor, assetOrganizeErrorText, assetOrganizeFolderLabel, assetOrganizeLeafName, assetOrganizeParentPath, assetOrganizePhysicalRootId, assetOrganizeRequest, assetOrganizeUndoLast, assetOrganizeUndoStack, assetOrganizeValidateFolderName, assetQuery, assetTreeExpanded, assetTreeSelectedKey, boardCollapsedFolders, boardFolderCreateState, customAssetLibraryBaseItems, customBoardFolderRootIds, expandAssetTreeAncestors, findAssetItem, refreshIcons, refreshRegistryAssets, registryAssetFolderPath, registryAssetPrimaryPath, registryAssets, registryDetail, registryDiskFolderCache, registryDiskFolderLoading, registryDiskFolderPermissionDenied, registryDiskFolderPermissionNoticed, registryFacets, registryPresets, registryRootFolders, registryRootFoldersLoading, registryStatus, render, root, selectedAssetId, selectedAssetIds, selectedCanvasAssetId, selectedCanvasAssetIds, selectedLocalId, selectedLocalIds, selectedLocalUploadId, selectedLocalUploadIds, selectedPromptId, selectedPromptIds, selectedWorkflowId, selectedWorkflowIds, setActiveAssetCategoryId, setActiveAssetClassFilter, setActiveAssetLibraryId, setAssetMoveTarget, setAssetOrganizeDrag, setAssetTreeSelectedKey, setBoardFolderCreateState, setPendingBatchDelete, setPromptCreateMode, setPromptEditMode, setRegistryDetail, setRegistryDiskFolderPermissionNoticed, setRegistryPresets, setSelectedAssetId, setSelectedAssetIds, setSelectedCanvasAssetId, setSelectedLocalId, setSelectedLocalUploadId, setSelectedPromptId, setSelectedRegistryAssetId, setSelectedWorkflowId, setStatus, toggleSelectionSet } from '../asset-manager.js';
import assetManagerApi from './api.js';
import { resetAssetRackDirectoryIndex } from './settings-index-jobs.js';
import { loadAssetRackDiskFolders, loadAssetRackRegisteredFolders } from './settings-storage.js';
import { renderAssetDetail } from './preview-inspector.js';
function currentAssetItems(){
    const query = assetQuery.trim().toLowerCase();
    const source = activeAssetClassFilter
        ? assetItemsForClassFilter(activeAssetClassFilter)
        : query
            ? assetCategories().flatMap(cat => cat.items || [])
            : (activeAssetCategory()?.items || []);
    return source.filter(item => {
        if(!query) return true;
        return [item.name, item.url, assetKindLabel(item), assetClassificationSearchText(item)].join(' ').toLowerCase().includes(query);
    });
}

function assetMoveTargets(){
    const currentKey = `${activeAssetLibraryId}::${activeAssetCategoryId}`;
    const targets = [];
    assetLibraries().forEach(lib => {
        (lib.categories || []).filter(cat => (cat.type || 'image') === 'image').forEach(cat => {
            const key = `${lib.id}::${cat.id}`;
            if(key !== currentKey) targets.push({key, libraryId:lib.id, categoryId:cat.id, label:`${lib.name || '资产库'} / ${cat.name || '分组'}`});
        });
    });
    return targets;
}

function normalizeAssetMoveTarget(){
    const targets = assetMoveTargets();
    if(!targets.some(item => item.key === assetMoveTarget)) setAssetMoveTarget(targets[0]?.key || '');
    return targets;
}

function syncAssetSelectionDom(){
    document.querySelectorAll('[data-asset-card]').forEach(card => {
        card.classList.toggle('active', card.dataset.assetCard === selectedAssetId);
    });
    document.querySelectorAll('[data-asset-check]').forEach(input => {
        input.checked = selectedAssetIds.has(input.dataset.assetCheck);
    });
    const summary = root.querySelector('.asset-content .manage-summary');
    if(summary) summary.textContent = `已选 ${selectedAssetIds.size} 个，其中 ${selectedAssetImageItems().length} 张图片`;
    const detail = root.querySelector('.asset-detail');
    if(detail){ detail.innerHTML = renderAssetDetail(selectedAsset()); refreshIcons(); }
}

function applyManagedSelection(kind, id){
    if(kind === 'asset'){
        const selected = toggleSelectionSet(selectedAssetIds, id);
        setSelectedAssetId(selected ? id : (selectedAssetId === id ? '' : selectedAssetId));
    } else if(kind === 'localup'){
        const selected = toggleSelectionSet(selectedLocalUploadIds, id);
        setSelectedLocalUploadId(selected ? id : (selectedLocalUploadId === id ? '' : selectedLocalUploadId));
    } else if(kind === 'local'){
        const selected = toggleSelectionSet(selectedLocalIds, id);
        setSelectedLocalId(selected ? id : (selectedLocalId === id ? '' : selectedLocalId));
    } else if(kind === 'workflow'){
        const selected = toggleSelectionSet(selectedWorkflowIds, id);
        setSelectedWorkflowId(selected ? id : (selectedWorkflowId === id ? '' : selectedWorkflowId));
    } else if(kind === 'prompt'){
        const selected = toggleSelectionSet(selectedPromptIds, id);
        setSelectedPromptId(selected ? id : (selectedPromptId === id ? '' : selectedPromptId));
        setPromptEditMode(false);
        setPromptCreateMode(false);
    } else if(kind === 'canvasAsset'){
        const selected = toggleSelectionSet(selectedCanvasAssetIds, id);
        setSelectedCanvasAssetId(selected ? id : (selectedCanvasAssetId === id ? '' : selectedCanvasAssetId));
    }
    setPendingBatchDelete('');
}

async function deleteRegistryPreset(id){
    await apiJsonResponse(assetManagerApi.deleteRegistryPreset(id));
    setRegistryPresets(registryPresets.filter(item => item.id !== id));
    render();
}

function normalizeAssetState(){
    const libs = assetLibraries();
    if(!activeAssetLibraryId || !libs.some(lib => lib.id === activeAssetLibraryId)) setActiveAssetLibraryId(assetLibrary.active_library_id || libs[0]?.id || '');
    const cats = assetCategories();
    if(!activeAssetCategoryId || !cats.some(cat => cat.id === activeAssetCategoryId)) setActiveAssetCategoryId(cats[0]?.id || '');
    if(activeAssetClassFilter && !activeAssetClassEntry()) setActiveAssetClassFilter('');
    const items = currentAssetItems();
    if(selectedAssetId && !items.some(item => item.id === selectedAssetId)) setSelectedAssetId('');
    if(!selectedAssetId && items.length) setSelectedAssetId(items[0].id);
    setSelectedAssetIds(new Set([...selectedAssetIds].filter(id => findAssetItem(id))));
}

function clearSearchSelection(id){
    if(id === 'registrySearch') { setSelectedRegistryAssetId(''); setRegistryDetail(null); }
    else if(id === 'assetSearch') setSelectedAssetId('');
    else if(id === 'workflowSearch') setSelectedWorkflowId('');
    else if(id === 'promptSearch') setSelectedPromptId('');
    else if(id === 'localSearch') setSelectedLocalId('');
    else if(id === 'localUploadSearch') setSelectedLocalUploadId('');
    else if(id === 'canvasAssetSearch') setSelectedCanvasAssetId('');
}

async function loadCustomBoardFolderDirectories(board, force=false){
    const baseItems = customAssetLibraryBaseItems(board);
    const rootIds = customBoardFolderRootIds(board, baseItems);
    await Promise.all(rootIds.map(async rootId => {
        if(registryRootFoldersLoading.has(rootId) || (!force && registryRootFolders.has(rootId))) return;
        registryRootFoldersLoading.add(rootId);
        try {
            const data = await apiJsonResponse(assetManagerApi.getRegistryFolders(rootId));
            registryRootFolders.set(rootId, Array.isArray(data.folders) ? data.folders : []);
        } catch(_) {
            if(!registryRootFolders.has(rootId)) registryRootFolders.set(rootId, []);
        } finally {
            registryRootFoldersLoading.delete(rootId);
        }
    }));
    // 磁盘真实子目录（含空目录）懒加载；自动归档聚合各素材根的一层目录
    const diskResults = await Promise.all([
        ...rootIds.map(rootId => loadAssetRackDiskFolders(rootId)),
        loadAssetRackDiskFolders('__automatic__'),
    ]);
    //  403 提示条需要一次强制重绘（可能其他结果全为空），noticed 只放行一次
    if(registryDiskFolderPermissionDenied && !registryDiskFolderPermissionNoticed){
        setRegistryDiskFolderPermissionNoticed(true);
        if(activeTab === board?.id) render();
        return;
    }
    if(activeTab === board?.id && diskResults.some(entries => entries.length)) render();
}

function customBoardWritableRoots(board, parent=''){
    const baseItems = customAssetLibraryBaseItems(board);
    const candidates = customBoardFolderRootIds(board, baseItems);
    const statusRoots = new Map((registryStatus?.overview?.roots || []).map(root => [String(root.id || ''), root]));
    const facetRoots = new Map((registryFacets.roots || []).map(root => [String(root.id || ''), root]));
    const boardSources = new Map((board?.sources || []).map(source => [String(source.id || ''), source]));
    const writable = candidates.map(rootId => {
        const statusRoot = statusRoots.get(rootId) || {};
        const facetRoot = facetRoots.get(rootId) || {};
        const source = boardSources.get(rootId) || {};
        return {
            id:rootId,
            name:String(source.name || statusRoot.name || facetRoot.name || rootId),
            path:String(source.path || statusRoot.path || ''),
            readOnly:String(rootId).startsWith('shared_') || Boolean(statusRoot.read_only),
        };
    }).filter(root => !root.readOnly);
    const cleanParent = String(parent || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
    if(!cleanParent || writable.length < 2) return writable;
    const parentRootIds = new Set();
    writable.forEach(root => {
        if((registryRootFolders.get(root.id) || []).some(folder => String(folder?.path || '') === cleanParent)) parentRootIds.add(root.id);
    });
    baseItems.forEach(item => {
        const folder = registryAssetFolderPath(item);
        if(folder === cleanParent || folder.startsWith(`${cleanParent}/`)) parentRootIds.add(String(item.storage_root_id || ''));
    });
    const matching = writable.filter(root => parentRootIds.has(root.id));
    return matching.length ? matching : writable;
}

async function submitCustomBoardFolderCreate(){
    if(!boardFolderCreateState.open || boardFolderCreateState.saving) return;
    const board = assetBoardById(boardFolderCreateState.boardId);
    const name = String(document.getElementById('boardFolderCreateName')?.value || '').trim().slice(0, 120);
    const rootId = String(document.getElementById('boardFolderCreateRoot')?.value || boardFolderCreateState.rootId || '');
    const fail = message => {
        setBoardFolderCreateState({...boardFolderCreateState, name, rootId, error:message});
        renderCustomBoardFolderCreateModal();
        setStatus(message);
    };
    if(!board){ fail('当前资源库不存在'); return; }
    if(!name){ fail('请输入文件夹名称'); return; }
    if(!rootId){ fail('当前资源库没有可写素材来源'); return; }
    setBoardFolderCreateState({...boardFolderCreateState, name, rootId, saving:true, error:''});
    renderCustomBoardFolderCreateModal();
    try {
        const data = await apiJsonResponse(assetManagerApi.createRegistryFolder({root_id:rootId,parent:boardFolderCreateState.parent,name}));
        registryRootFolders.set(rootId, Array.isArray(data.folders) ? data.folders : []);
        const createdName = data.folder?.name || name;
        const parent = boardFolderCreateState.parent;
        if(parent){
            boardCollapsedFolders[board.id] = (boardCollapsedFolders[board.id] || []).filter(path => path !== parent);
            saveCollapsedLibraryFolders();
        }
        setBoardFolderCreateState({...boardFolderCreateState, open:false, saving:false, error:''});
        renderCustomBoardFolderCreateModal();
        render();
        setStatus(`已在${parent ? `“${parent}”中` : '根目录'}新建文件夹“${createdName}”`);
    } catch(err){
        const message = err.message || '新建文件夹失败';
        setBoardFolderCreateState({...boardFolderCreateState, saving:false, error:message});
        renderCustomBoardFolderCreateModal();
        setStatus(message);
    }
}

async function revealRegistryAssetFile(itemOrId){
    const item = typeof itemOrId === 'string'
        ? (registryDetail?.id === itemOrId ? registryDetail : registryAssets.find(value => value.id === itemOrId))
        : itemOrId;
    if(!item?.id) throw new Error('未找到对应素材');
    const path = registryAssetPrimaryPath(item);
    if(!path || item.is_remote) throw new Error('当前素材没有可用的本地文件路径');
    await apiJsonResponse(assetManagerApi.revealAssetFile({asset_id:item.id,path}));
    setStatus('已在文件夹中定位素材');
}

function resolveOrganizeTopbarBus(){
    const candidates = [window];
    if(window.parent && window.parent !== window) candidates.push(window.parent);
    if(window.top && window.top !== window && window.top !== window.parent) candidates.push(window.top);
    for(const host of candidates){
        try {
            const bus = host?.GWTopbarStatus;
            if(bus && typeof bus.announce === 'function' && (typeof bus.snapshot !== 'function' || bus.snapshot() !== null)){
                return bus;
            }
        } catch(_) {}
    }
    return null;
}

function showAssetOrganizeToast(text, {undoable=false}={}){
    const message = String(text ?? '');
    const bus = resolveOrganizeTopbarBus();
    if(bus){
        const tone = /失败|无法|不可用|错误|仅支持|没有可/.test(message) ? 'danger' : 'info';
        bus.announce(message, {
            phase: 'done',
            tone,
            durationMs: 4200,
            action: undoable ? { label: '撤销', onClick: () => { void assetOrganizeUndoLast(); } } : null,
        });
        return;
    }
    // 独立直开 embeds/asset-manager.html 无顶栏时退回既有状态栏并保留 Ctrl+Z 撤销
    if(typeof setStatus === 'function'){
        setStatus(undoable ? `${message}（按 Ctrl+Z 可撤销）` : message);
    }
}

function assetOrganizePushUndo(data, label, rootId=''){
    const undo = data?.undo;
    if(!undo || !undo.undo_id) return;
    assetOrganizeUndoStack.push({undo, label, rootId:String(data?.root_id || rootId || '')});
    while(assetOrganizeUndoStack.length > ASSET_ORGANIZE_UNDO_LIMIT) assetOrganizeUndoStack.shift();
}

function assetOrganizeInvalidateDiskFolders(rootId){
    // 目录树读的是逐层磁盘缓存；整理后必须让受影响根整棵缓存失效，否则看到的还是旧层级
    const prefix = `${rootId}::`;
    [...registryDiskFolderCache.keys()].forEach(key => {
        if(key.startsWith(prefix)) registryDiskFolderCache.delete(key);
    });
    [...registryDiskFolderLoading.keys()].forEach(key => {
        if(key.startsWith(prefix)) registryDiskFolderLoading.delete(key);
    });
}

async function assetOrganizeRefresh(rootId=''){
    const id = String(rootId || '');
    const expandedSubPaths = new Set();
    if(id){
        const prefix = `mine:root:${id}::`;
        assetTreeExpanded.forEach(key => {
            const text = String(key || '');
            if(!text.startsWith(prefix)) return;
            const rel = text.slice(prefix.length).replace(/^\/+|\/+$/g, '');
            if(!rel) return;
            const segs = rel.split('/').filter(Boolean);
            for(let i = 1; i <= segs.length; i += 1){
                expandedSubPaths.add(segs.slice(0, i).join('/'));
            }
        });
        assetOrganizeInvalidateDiskFolders(id);
    }
    resetAssetRackDirectoryIndex();
    try {
        if(id){
            assetTreeExpanded.add(`mine:root:${id}`);
            await loadAssetRackDiskFolders(id, '');
            if(expandedSubPaths.size){
                await Promise.all([...expandedSubPaths].map(sub => loadAssetRackDiskFolders(id, sub)));
            }
        }
        await loadAssetRackRegisteredFolders(true);
    } catch(_) {}
    await refreshRegistryAssets().catch(() => null);
    render();
}

async function assetOrganizeCreateFolder(state, rawName){
    const name = assetOrganizeValidateFolderName(rawName);
    const relPath = state.parentPath ? `${state.parentPath}/${name}` : name;
    const abs = assetOrganizeAbsPath(state.rootId, relPath);
    if(!abs) throw new Error('资源文件夹路径不可用，无法新建文件夹');
    const physicalRootId = typeof assetOrganizePhysicalRootId === 'function' ? assetOrganizePhysicalRootId(state.rootId) : state.rootId;
    const data = await assetOrganizeRequest('/api/local-assets/folders', {path:abs, root_id:physicalRootId});
    assetOrganizePushUndo(data, `新建 ${name}`, state.rootId);
    setAssetTreeSelectedKey(`mine:root:${state.rootId}::${relPath}`);
    if(typeof expandAssetTreeAncestors === 'function') expandAssetTreeAncestors(`mine:root:${state.rootId}::${relPath}`);
    showAssetOrganizeToast(`已新建文件夹「${name}」`, {undoable:true});
    setStatus(`已新建文件夹「${name}」`);
    await assetOrganizeRefresh(state.rootId);
}

function beginAssetOrganizeRename(target){
    // 行本身就是带 data-asset-tree-node 的 button，不能再按后代去查 .asset-tree-row
    const row = root.querySelector(`.asset-tree-panel [data-asset-tree-node="${CSS.escape(target.key)}"]`);
    const nameEl = row?.querySelector('.asset-tree-name');
    if(!row || !nameEl) return;
    const current = assetOrganizeLeafName(target.path);
    organizeState.assetOrganizeInline = {key:target.key, value:current, busy:false};
    const input = document.createElement('input');
    input.className = 'asset-tree-rename';
    input.value = current;
    input.maxLength = 120;
    input.setAttribute('data-asset-organize-rename-input', target.key);
    input.setAttribute('aria-label', '重命名文件夹');
    nameEl.replaceWith(input);
    input.focus();
    input.select?.();
}

function cancelAssetOrganizeRename(){
    if(!organizeState.assetOrganizeInline) return;
    organizeState.assetOrganizeInline = null;
    render();
}

async function commitAssetOrganizeRename(target, rawValue){
    if(!organizeState.assetOrganizeInline || organizeState.assetOrganizeInline.busy) return;
    const current = assetOrganizeLeafName(target.path);
    const next = String(rawValue || '').trim();
    if(!next || next === current){ cancelAssetOrganizeRename(); return; }
    organizeState.assetOrganizeInline = {key:target.key, value:next, busy:true};
    try {
        const name = assetOrganizeValidateFolderName(next);
        const abs = assetOrganizeAbsPath(target.rootId, target.path);
        const physicalRootId = typeof assetOrganizePhysicalRootId === 'function' ? assetOrganizePhysicalRootId(target) : target.rootId;
        const data = await assetOrganizeRequest('/api/local-assets/folders', {path:abs, name, root_id:physicalRootId}, {method:'PATCH'});
        assetOrganizePushUndo(data, `重命名 ${current} → ${name}`, target.rootId);
        organizeState.assetOrganizeInline = null;
        const renamed = `${assetOrganizeParentPath(target.path) ? `${assetOrganizeParentPath(target.path)}/` : ''}${name}`;
        setAssetTreeSelectedKey(`mine:root:${target.rootId}::${renamed}`);
        assetTreeExpanded.add(target.key);
        assetTreeExpanded.add(`mine:root:${target.rootId}::${renamed}`);
        showAssetOrganizeToast(`已重命名为「${name}」`, {undoable:true});
        setStatus(`已重命名为「${name}」`);
        await assetOrganizeRefresh(target.rootId);
    } catch(err) {
        organizeState.assetOrganizeInline = {key:target.key, value:next, busy:false};
        showAssetOrganizeToast(err?.message || '重命名失败');
        setStatus(err?.message || '重命名失败');
        render();
    }
}

async function assetOrganizeDeleteFolder(target){
    openAssetOrganizeDialog({
        kind:'delete',
        label:assetOrganizeFolderLabel(target),
        resolve: choice => {
            if(choice !== 'confirm') return;
            void (async () => {
                try {
                    const abs = assetOrganizeAbsPath(target.rootId, target.path);
                    const physicalRootId = typeof assetOrganizePhysicalRootId === 'function' ? assetOrganizePhysicalRootId(target) : target.rootId;
                    const data = await assetOrganizeRequest('/api/local-assets/folders/delete', {path:abs, root_id:physicalRootId});
                    assetOrganizePushUndo(data, `删除 ${assetOrganizeFolderLabel(target)}`, target.rootId);
                    if(assetTreeSelectedKey === target.key) setAssetTreeSelectedKey('');
                    showAssetOrganizeToast(`已移入回收站：${assetOrganizeFolderLabel(target)}`, {undoable:true});
                    setStatus(`已移入回收站：${assetOrganizeFolderLabel(target)}`);
                    await assetOrganizeRefresh(target.rootId);
                } catch(err) {
                    showAssetOrganizeToast(err?.message || '删除失败');
                    setStatus(err?.message || '删除失败');
                }
            })();
        },
    });
}

async function dropAssetOrganize(event){
    if(!assetOrganizeDrag) return;
    const hit = assetOrganizeDropTargetFor(event);
    if(!hit) return;
    event.preventDefault();
    const zone = assetOrganizeDropZoneFor(hit.row, event.clientY, hit.target.isRoot);
    const drag = assetOrganizeDrag;
    clearAssetOrganizeDropHint();
    setAssetOrganizeDrag(null);
    document.querySelectorAll('.is-organize-dragging').forEach(el => el.classList.remove('is-organize-dragging'));
    const destPath = zone === 'into' ? hit.target.path : assetOrganizeParentPath(hit.target.path);
    if(drag.kind === 'folder'){
        // api/local-assets/folders/move 的 target 是「最终路径」（不像素材移动
        // 那支会在 target 为目录时自动拼文件名），这里必须把本层名字补上，
        // 否则拖进任何已存在的目录都会 409 TARGET_EXISTS。
        const leaf = assetOrganizeLeafName(drag.path);
        const folderDestPath = destPath ? `${destPath}/${leaf}` : leaf;
        await assetOrganizeMoveFolder(drag, hit.target.rootId, folderDestPath);
        return;
    }
    await assetOrganizeMoveAssets(drag.assetIds, hit.target.rootId, destPath);
}

async function assetOrganizeMoveFolder(drag, destRootId, destPath){
    // destPath 是本层移动后的最终路径（含自身名字），与 folders/move 的 target 语义一致
    if(drag.rootId !== destRootId){
        showAssetOrganizeToast('仅支持在同一资源文件夹内移动');
        setStatus('仅支持在同一资源文件夹内移动');
        return;
    }
    if(destPath === drag.path){
        // 拖回原位置 = 无变化
        render();
        return;
    }
    const sourceAbs = assetOrganizeAbsPath(drag.rootId, drag.path);
    const targetAbs = assetOrganizeAbsPath(destRootId, destPath);
    if(!sourceAbs || !targetAbs) return;
    try {
        const data = await assetOrganizeRequest('/api/local-assets/folders/move', {
            source:sourceAbs,
            target:targetAbs,
            source_root_id:drag.rootId,
            target_root_id:destRootId,
        });
        assetOrganizePushUndo(data, `移动 ${assetOrganizeLeafName(drag.path)}`, drag.rootId);
        setAssetTreeSelectedKey(`mine:root:${destRootId}::${destPath}`);
        showAssetOrganizeToast(`已移动文件夹「${assetOrganizeLeafName(drag.path)}」`, {undoable:true});
        setStatus(`已移动文件夹「${assetOrganizeLeafName(drag.path)}」`);
        await assetOrganizeRefresh(destRootId);
    } catch(err) {
        showAssetOrganizeToast(assetOrganizeErrorText(err));
        setStatus(assetOrganizeErrorText(err));
        render();
    }
}

async function assetOrganizeMoveOne(assetId, item, destRootId, destPath){
    const sourceRoot = String(item?.storage_root_id || '');
    const rel = String(item?.canonical_relpath || item?.relative_path || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
    if(!sourceRoot || !rel) return {status:'failed', reason:'素材缺少真实磁盘路径'};
    if(sourceRoot !== destRootId) return {status:'failed', reason:'仅支持在同一资源文件夹内移动'};
    if(assetOrganizeParentPath(rel) === destPath) return {status:'unchanged'};
    const sourceAbs = assetOrganizeAbsPath(sourceRoot, rel);
    const targetAbs = assetOrganizeAbsPath(destRootId, destPath);
    if(!sourceAbs || !targetAbs) return {status:'failed', reason:'资源文件夹路径不可用'};
    const move = async extra => assetOrganizeRequest('/api/local-assets/move', {
        source:sourceAbs,
        target:targetAbs,
        source_root_id:sourceRoot,
        target_root_id:destRootId,
        organize:true,
        ...extra,
    });
    try {
        const data = await move({});
        assetOrganizePushUndo(data, `移动 ${item.name || assetId}`, sourceRoot);
        return {status:'moved', rootId:sourceRoot};
    } catch(err) {
        if(err?.code !== 'TARGET_EXISTS') return {status:'failed', reason:assetOrganizeErrorText(err)};
        const choice = await assetOrganizeAskConflict(item?.name || assetId);
        if(choice === 'cancel') return {status:'aborted'};
        if(choice === 'skip') return {status:'skipped'};
        try {
            const data = await move({conflict_resolution:choice});
            assetOrganizePushUndo(data, `移动 ${item.name || assetId}`, sourceRoot);
            return {status:'moved', rootId:sourceRoot};
        } catch(retryErr) {
            return {status:'failed', reason:assetOrganizeErrorText(retryErr)};
        }
    }
}

export { currentAssetItems, assetMoveTargets, normalizeAssetMoveTarget, syncAssetSelectionDom, applyManagedSelection, deleteRegistryPreset, normalizeAssetState, clearSearchSelection, loadCustomBoardFolderDirectories, customBoardWritableRoots, submitCustomBoardFolderCreate, revealRegistryAssetFile, resolveOrganizeTopbarBus, showAssetOrganizeToast, assetOrganizePushUndo, assetOrganizeInvalidateDiskFolders, assetOrganizeRefresh, assetOrganizeCreateFolder, beginAssetOrganizeRename, cancelAssetOrganizeRename, commitAssetOrganizeRename, assetOrganizeDeleteFolder, dropAssetOrganize, assetOrganizeMoveFolder, assetOrganizeMoveOne };
