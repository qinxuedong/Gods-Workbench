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

import {gwCall, gwLoad} from './domain-gate.js';
import {ASSET_TREE_STATE_KEY} from './registry-constants.js';
import {loadAssetAllowedRootPaths} from './registry-directory-settings.js';
import {setActiveTab} from './registry-filters-board.js';
import {applyRegistryFilterDefinition} from './registry-filters-filter.js';
import {refreshRegistryAssets} from './registry-filters-preview.js';
import {assetOrganizeAbsPath, assetOrganizeTargetFromKey} from './registry-filters-structure.js';
import {setStatus} from './registry-filters-tree.js';
import {render, syncActivateRegistryOverview} from './registry-filters-virtual.js';
import {assetOrganizeOpenFolderInSystem, assetOrganizeRequest, ensureAssetTreeProjectData} from './registry-grid-board.js';
import {assetOrganizeErrorText, assetOrganizeLeafName} from './registry-grid-group.js';
import {assetTreeExpanded} from './registry-helpers.js';
import {assetTreeSelectedKey, selectedCanvasAssetIds, setActiveCanvasAssetCanvasId, setActiveCanvasAssetCategory, setAssetTreeSelectedKey, setRegistryNavFolder, setRegistryProjectEntityFilter, setRegistryProjectFilterId, setRegistryRackSnapshot, setRegistryRootId, setRegistryStatCategory, setSelectedCanvasAssetId} from './registry-state-group.js';
import {activeTab, registryGroupSimilar, setActiveProjectId, setActiveTabValue} from './registry-state-structure.js';
import {setAssetTreeTab} from './registry-state.js';
import {assetTreeDomNodes, focusAssetTreeSelectedRow} from './registry-tree-folder.js';
import {refreshRegistryAssetsFromRack} from './registry-tree-rack.js';
import {captureRegistryFolderViewState, stageRegistryFolderTransition} from './registry-tree-structure.js';
import {assetOrganizeParentPath, assetOrganizePhysicalRootId, assetOrganizeValidateFolderName, expandAssetTreeAncestors, saveAssetTreeState} from './registry-tree.js';

function toggleAssetTreeNode(key){

    const value = String(key || '');
    if(!value) return;
    if(assetTreeExpanded.has(value)){
        assetTreeExpanded.delete(value);
        render();
        return;
    }
    assetTreeExpanded.add(value);
    if(value.startsWith('system:projects:') && !value.includes(':group:')){
        const pid = value.slice('system:projects:'.length);
        void ensureAssetTreeProjectData(pid).then(() => { if(assetTreeExpanded.has(value)) render(); });
    }
    if(value.startsWith('mine:root:')){
        const body = value.slice('mine:root:'.length);
        const separator = body.indexOf('::');
        const rootId = separator > 0 ? body.slice(0, separator) : body;
        const path = separator > 0 ? body.slice(separator + 2) : '';
        if(path){

            void gwCall('settings', 'loadAssetRackDiskFolders', rootId, path).then(() => { if(assetTreeExpanded.has(value)) render(); });
        }
    }
    render();
}
async function gwAssetTreeOpenInSystem(key){
    await loadAssetAllowedRootPaths?.();
    const target = assetOrganizeTargetFromKey(key);
    if(!target) return {status:'failed', message:'目标不可整理'};
    return assetOrganizeOpenFolderInSystem(target);
}
async function gwAssetTreeCommitRename(key, newName){
    await loadAssetAllowedRootPaths?.();
    const target = assetOrganizeTargetFromKey(key);
    if(!target || target.isRoot) return false;
    const current = assetOrganizeLeafName(target.path);
    const next = String(newName || '').trim();
    if(!next || next === current) return true;
    try {
        const name = assetOrganizeValidateFolderName(next);
        const abs = assetOrganizeAbsPath(target.rootId, target.path);
        const data = await assetOrganizeRequest('/api/local-assets/folders', {
            path: abs,
            name: name,
            root_id: assetOrganizePhysicalRootId(target),
        }, {method:'PATCH'});
        gwCall('organize', 'assetOrganizePushUndo', data, `重命名为「${name}」`, target.rootId);
        gwCall('organize', 'showAssetOrganizeToast', `已重命名文件夹为「${name}」`, {undoable:true});
        setStatus(`已重命名文件夹为「${name}」`, {skipTopbar: true});
        const parent = assetOrganizeParentPath(target.path);
        const nextPath = parent ? `${parent}/${name}` : name;
        setAssetTreeSelectedKey(`mine:root:${target.rootId}::${nextPath}`);
        await gwCall('organize', 'assetOrganizeRefresh', target.rootId);
        return true;
    } catch(err) {
        gwCall('organize', 'showAssetOrganizeToast', assetOrganizeErrorText(err));
        setStatus(assetOrganizeErrorText(err));
        return false;
    }
}
async function gwAssetTreeMoveFolder(dragKey, targetKey, zone='into'){
    await loadAssetAllowedRootPaths?.();
    const drag = assetOrganizeTargetFromKey(dragKey);
    const target = assetOrganizeTargetFromKey(targetKey);
    if(!drag || !target || drag.isRoot) return false;
    if(drag.rootId !== target.rootId){
        gwCall('organize', 'showAssetOrganizeToast', '仅支持在同一资源文件夹内移动');
        setStatus('仅支持在同一资源文件夹内移动');
        return false;
    }
    const leaf = assetOrganizeLeafName(drag.path);
    let destPath = '';
    if(zone === 'into'){
        destPath = target.path ? `${target.path}/${leaf}` : leaf;
    } else {
        const parent = assetOrganizeParentPath(target.path);
        destPath = parent ? `${parent}/${leaf}` : leaf;
    }
    await gwCall('organize', 'assetOrganizeMoveFolder', drag, target.rootId, destPath);
    return true;
}
async function gwAssetTreeMoveAssets(assetIds, targetKey){
    await loadAssetAllowedRootPaths?.();
    const target = assetOrganizeTargetFromKey(targetKey);
    if(!target) return false;
    await gwCall('organize', 'assetOrganizeMoveAssets', assetIds, target.rootId, target.path);
    return true;
}
function selectAssetTreeNode(key){

    const value = String(key || '');
    if(!value) return;
    const previousFolderView = value.startsWith('mine:root:') && typeof captureRegistryFolderViewState === 'function'
        ? captureRegistryFolderViewState()
        : null;
    setAssetTreeSelectedKey(value);
    if(value.startsWith('mine:board:')){
        setActiveTab('registry');
        setAssetTreeSelectedKey('registry');
        render();
        return;
    }
    if(value === 'mine:inbox'){

        // 写在收集箱模块内部，模块一旦加载失败那两行根本不会执行，界面就只剩「点了没反应」，
        // 主文件的失败面板永远显示不出来。这里先切状态并经汇聚点开一代（失败由渲染器接住），
        // 模块可用时再走它自己的载入流程（拉数据、清未读角标）。
        setActiveTab('inbox');
        setAssetTreeTab('mine');
        setAssetTreeSelectedKey('mine:inbox');
        render();
        // 迟到的模块不得把用户已经切走的视图抢回收集箱：openAssetInbox 内部还会 setActiveTab。

        // 不在主文件里直调模块返回的函数——与其余树节点分支的派发口径保持一致。
        void gwLoad('inbox').then(() => {
            if(activeTab !== 'inbox') return;
            return gwCall('inbox', 'openAssetInbox');
        }).catch(error => {

            // 这里补记「拉列表 / 清角标」这一步，不能静默吞掉。
            console.error('收集箱载入失败', error);
        });
        return;
    }
    if(value.startsWith('mine:root:')){
        expandAssetTreeAncestors(value);
        const body = value.slice('mine:root:'.length);
        const separator = body.indexOf('::');
        const rootId = separator > 0 ? body.slice(0, separator) : body;
        const path = separator > 0 ? body.slice(separator + 2) : '';
        if(activeTab !== 'registry'){

            setActiveTabValue('registry');
            setRegistryRackSnapshot(null);
            gwCall('settings', 'clearAssetRackFolder', {refresh:false});
            setRegistryNavFolder({rootId:'', path:''});
            setRegistryRootId('');
            setRegistryStatCategory('');
            setRegistryProjectFilterId('');
            setRegistryProjectEntityFilter(null);
            setActiveProjectId('');
            applyRegistryFilterDefinition({groupSimilar:registryGroupSimilar});
        }
        const onFolderCommit = previousFolderView?.activeTab !== 'registry'
            ? () => gwCall('organize', 'resetBoardSelections')
            : null;
        if(typeof stageRegistryFolderTransition === 'function') stageRegistryFolderTransition(previousFolderView, onFolderCommit);
        gwCall('settings', 'selectAssetRackFolder', rootId, path === '__root__' ? '' : path, {force:true});
        return;
    }
    if(value === 'system:projects'){
        // 组节点点击=仅展开/折叠，不做素材筛选
        toggleAssetTreeNode(value);
        return;
    }
    if(value.startsWith('system:projects:')){
        const body = value.slice('system:projects:'.length);
        const pid = body.split(':')[0];
        const rest = body.slice(pid.length);
        if(!rest){
            // 点项目：右侧显示该项目全部素材
            setRegistryProjectEntityFilter(null);
            setRegistryProjectFilterId(pid);
            setActiveProjectId(pid);
            void gwCall('organize', 'loadProjectBoard', pid, false).then(() => render());
            void refreshRegistryAssetsFromRack().catch(() => null);
            return;
        }
        const rest2 = rest.startsWith(':') ? rest.slice(1) : rest;
        if(rest2.startsWith('group:')){
            const gBody = rest2.slice('group:'.length);
            const typeId = gBody.split(':')[0];
            const entityPart = gBody.slice(typeId.length);
            if(entityPart.startsWith(':entity:')){
                // 点条目：筛选到该条目素材
                const entityId = entityPart.slice(':entity:'.length);
                setRegistryProjectFilterId(pid);
                setActiveProjectId(pid);
                setRegistryProjectEntityFilter({projectId:pid, entityTypes:null, entityId});
                void ensureAssetTreeProjectData(pid).then(() => { void refreshRegistryAssetsFromRack().catch(() => null); render(); });
                return;
            }
            // 点分组：筛选到该类条目的素材
            setRegistryProjectFilterId(pid);
            setActiveProjectId(pid);
            setRegistryProjectEntityFilter({projectId:pid, entityTypes:new Set([typeId]), entityId:''});
            void ensureAssetTreeProjectData(pid).then(() => { void refreshRegistryAssetsFromRack().catch(() => null); render(); });
            return;
        }
    }
    if(value.startsWith('system:canvas-assets:cat:')){

        // 分类下画布子行聚焦单个画布。选中态由 assetTreeSelectedKey 统一承载。
        const body = value.slice('system:canvas-assets:cat:'.length);
        const canvasSep = body.indexOf(':canvas:');
        if(canvasSep >= 0){
            const catId = body.slice(0, canvasSep);
            const canvasId = body.slice(canvasSep + ':canvas:'.length);
            setActiveCanvasAssetCategory(catId);
            setActiveCanvasAssetCanvasId(canvasId);
            setSelectedCanvasAssetId('');
            selectedCanvasAssetIds.clear();
            if(activeTab !== 'canvas-assets') gwCall('organize', 'activateAssetBoard', 'canvas-assets');
            else render();
            return;
        }
        setActiveCanvasAssetCategory(body);
        setActiveCanvasAssetCanvasId('');
        setSelectedCanvasAssetId('');
        selectedCanvasAssetIds.clear();
        if(activeTab !== 'canvas-assets') gwCall('organize', 'activateAssetBoard', 'canvas-assets');
        else render();
        return;
    }
    if(value.startsWith('system:')){ gwCall('organize', 'activateAssetBoard', value.slice('system:'.length)); return; }
    render();
}
function handleAssetTreeCrumbClick(key){
    // 每级可点击：回退到对应层级（清空更深层的过滤态）
    const value = String(key || '');
    if(!value || value === 'registry'){
        // 根级「资产库」：清空项目/条目/目录过滤，回总览
        setRegistryProjectFilterId('');
        setRegistryProjectEntityFilter(null);
        setRegistryNavFolder({rootId:'', path:''});
        setRegistryRootId('');
        setActiveTabValue('registry');
        setAssetTreeSelectedKey('');
        render();
        void refreshRegistryAssets(false).then(render, render);
        return;
    }
    if(value.startsWith('system:crumbs:project')){
        // 项目级：保留项目过滤、清条目过滤
        setRegistryProjectEntityFilter(null);
        void refreshRegistryAssetsFromRack().catch(() => null);
        render();
        return;
    }
    if(value.startsWith('mine:root:')){
        const body = value.slice('mine:root:'.length);
        const separator = body.indexOf('::');
        const rootId = separator > 0 ? body.slice(0, separator) : body;
        const path = separator > 0 ? body.slice(separator + 2) : '';
        gwCall('settings', 'selectAssetRackFolder', rootId, path, { force: true });
        return;
    }
    selectAssetTreeNode(value);
}
function moveAssetTreeSelection(delta){
    const nodes = assetTreeDomNodes();
    if(!nodes.length) return;
    const currentIndex = nodes.findIndex(node => node.dataset.assetTreeNode === assetTreeSelectedKey);
    const nextIndex = currentIndex < 0 ? (delta > 0 ? 0 : nodes.length - 1) : Math.min(nodes.length - 1, Math.max(0, currentIndex + delta));
    const next = nodes[nextIndex];
    if(next) selectAssetTreeNode(next.dataset.assetTreeNode || '');
    focusAssetTreeSelectedRow();
}
function gwAssetTreeActivate(key){
    const value = String(key || '');
    if(!value || value === 'registry'){
        if(value === 'registry') syncActivateRegistryOverview();
        void gwCall('organize', 'activateAssetBoard', 'registry');
        saveAssetTreeState();
        return;
    }
    selectAssetTreeNode(value);
    saveAssetTreeState();
}
function handleAssetTreeNodeClick(event){
    const node = event?.target?.closest?.('[data-asset-tree-node]');
    if(!node) return false;
    selectAssetTreeNode(node.dataset.assetTreeNode || '');
    return true;
}
function handleAssetTreeKeydown(event){

    const panel = event.target?.closest?.('.asset-tree-panel');
    if(!panel) return;
    const row = event.target.closest('.asset-tree-row');
    const key = row?.dataset.assetTreeNode || assetTreeSelectedKey;
    if(event.key === 'ArrowDown'){ event.preventDefault(); event.stopPropagation(); moveAssetTreeSelection(1); }
    else if(event.key === 'ArrowUp'){ event.preventDefault(); event.stopPropagation(); moveAssetTreeSelection(-1); }
    else if(event.key === 'ArrowRight'){ event.preventDefault(); event.stopPropagation(); if(key) toggleAssetTreeNode(key); }
    else if(event.key === 'ArrowLeft'){ event.preventDefault(); event.stopPropagation(); if(key){ assetTreeExpanded.delete(key); render(); } }
    else if(event.key === 'Enter'){ event.preventDefault(); event.stopPropagation(); if(key){ selectAssetTreeNode(key); focusAssetTreeSelectedRow(); } }
}
function restoreAssetTreeState(){
    let entry = '';
    let savedExpanded = [];
    try {
        const raw = sessionStorage.getItem(ASSET_TREE_STATE_KEY);
        if(raw){
            const parsed = JSON.parse(raw);
            entry = String(parsed.entry || '');
            if(Array.isArray(parsed.expanded)) savedExpanded = parsed.expanded;
        }
    } catch(_) {}
    if(!entry || entry === 'registry') return '';
    savedExpanded.forEach(k => assetTreeExpanded.add(k));
    expandAssetTreeAncestors(entry);
    gwAssetTreeActivate(entry);
    return entry;
}

export { gwAssetTreeActivate, gwAssetTreeCommitRename, gwAssetTreeMoveAssets, gwAssetTreeMoveFolder };
export { gwAssetTreeOpenInSystem, handleAssetTreeCrumbClick, handleAssetTreeKeydown, handleAssetTreeNodeClick };
export { restoreAssetTreeState, selectAssetTreeNode, toggleAssetTreeNode };
