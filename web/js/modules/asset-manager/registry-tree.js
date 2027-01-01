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

import {pathCompareKey} from './path-utils.js';
import {gwCall} from './domain-gate.js';
import {ASSET_TREE_GROUP_LABELS, ASSET_TREE_STATE_KEY, AssetRegistryDefaultEntityTypes} from './registry-constants.js';
import {customAssetLibraryBaseItems} from './registry-filters-group.js';
import {assetAllowedRootPaths, assetTreeExpanded, assetTreeProjectData, canvasAssetCategories, canvasAssetCountForCanvas, escapeAttr, escapeHtml} from './registry-helpers.js';
import {assetBoardById} from './registry-session.js';
import {registryAssets, registryNavFolder, registryProjectEntityFilter, registryProjectFilterId, registryRackSnapshot, registryRegisteredFolders} from './registry-state-group.js';
import {activeTab, boardFolderSelection, boardSourceSelection, projects, registryFacets, storageSettingsState} from './registry-state-structure.js';
import {allowedRootSettingsState, assetTreeTab, thumbnailGeneratorState} from './registry-state.js';
import {assetTreeResolveRootPath, assetTreeSystemBoards, canvasAssetsForCategory, gwAssetTreeEntryKey, renderAssetTreeNode} from './registry-tree-folder.js';

function registryAssetPrimaryPath(item={}){
    if(item.is_remote) return String(item.url || '').trim();
    const direct = String(item.absolute_path || '').trim();
    if(direct) return direct;
    const locations = Array.isArray(item.locations) ? item.locations : [];
    const primary = locations.find(location => location?.is_primary && location?.is_available !== false && location?.absolute_path)
        || locations.find(location => location?.is_available !== false && location?.absolute_path);
    const located = String(primary?.absolute_path || '').trim();
    if(located) return located;
    const relative = String(item.canonical_relpath || item.relative_path || item.relativePath || '').trim();
    if(!relative) return '';
    const rootId = String(item.storage_root_id || item.assetStorageRootId || item.asset_storage_root_id || item.root_id || '').trim();
    const rootName = String(item.storage_root_name || item.storageRootName || '').trim();
    const libraries = [
        ...(Array.isArray(storageSettingsState?.localLibraries) ? storageSettingsState.localLibraries : []),
        ...(Array.isArray(storageSettingsState?.extraLocalEntries) ? storageSettingsState.extraLocalEntries : []),
    ];
    const matched = libraries.find(library => rootId && String(library.id || '') === rootId)
        || libraries.find(library => rootName && (String(library.name || '') === rootName || String(library.kind || '') === rootName));
    const rootPath = String(matched?.path || '').trim();
    if(rootPath){
        const separator = rootPath.includes('\\') ? '\\' : '/';
        const segments = relative.split(/[\\/]+/).filter(Boolean);
        return [rootPath.replace(/[\\/]+$/, ''), ...segments].join(separator);
    }
    return rootName ? `${rootName}/${relative}` : relative;
}
function assetRackBoard(){
    const board = assetBoardById(activeTab);
    return board && board.system === false ? board : null;
}
function isSystemExcludedAssetFolderPath(relPath=''){
    const cacheFolder = String(typeof thumbnailGeneratorState !== 'undefined' ? (thumbnailGeneratorState?.cacheFolder || '') : '').trim().toLowerCase();
    const excluded = new Set(['god-recycler', 'god-cache', '.gods-workbench']);
    if(cacheFolder) excluded.add(cacheFolder);
    const segments = String(relPath || '').replace(/\\/g, '/').split('/').filter(Boolean);
    return segments.some(seg => excluded.has(seg.toLowerCase()));
}
function assetTreeUserBoards(){

    return [];
}
function assetTreeProjectDetail(projectId){
    // 已落地的详情数据（Promise 未决时为 null，渲染自然降级为空分组）
    const value = assetTreeProjectData.get(String(projectId || ''));
    return value && typeof value === 'object' && !value.then ? value : null;
}
function assetTreeProjectGroupNode(pid, type, detail){
    // 单类条目分组节点：剧集/场景/镜头/角色/任务，点分组筛选到该类条目的素材
    const pKey = `system:projects:${pid}`;
    const gKey = `${pKey}:group:${type.id}`;
    const gExpanded = assetTreeExpanded.has(gKey);
    const group = (detail.groups || []).find(item => item.entity_type === type.id);
    const entities = (detail.entities || []).filter(item => item.entity_type === type.id);
    const entityNodes = gExpanded ? entities.map(entity => renderAssetTreeNode({
        key:`${gKey}:entity:${entity.id}`, icon:'tag', name:entity.name || entity.code || entity.id,
        count:entity.asset_count, depth:3, hasChildren:false,
    })) : '';
    return renderAssetTreeNode({
        key:gKey, icon:'layers', name:ASSET_TREE_GROUP_LABELS[type.id] || type.name || type.id,
        count:group?.asset_count, depth:2,
        children:`<div class="asset-tree-children" role="group">${entityNodes}</div>`,
        expanded:gExpanded, hasChildren:true,
    });
}
function assetTreeFolderNodeFor(rootId, node, depth=0){

    const key = `mine:root:${rootId}::${node.path}`;
    const expanded = assetTreeExpanded.has(key);
    const children = expanded
        ? `<div class="asset-tree-children" role="group">${node.children.map(child => assetTreeFolderNodeFor(rootId, child, depth + 1)).join('')}</div>`
        : '';
    return renderAssetTreeNode({
        key, icon:'folder', name:node.name, count:node.count, depth,
        children, expanded, hasChildren:true, draggable:true,
    });
}
function renderAssetTreeCanvasBranch(){

    // 分类节点计数显示画布数（本地从画布索引推导，不依赖 API canvas_count 字段），画布子行计数显示该画布资产数。
    const catNode = cat => {
        const catCanvases = canvasAssetsForCategory(cat.id);
        return renderAssetTreeNode({
            key:`system:canvas-assets:cat:${cat.id}`,
            icon: cat.id === 'all' ? 'layers' : cat.id === 'smart' ? 'sparkles' : cat.id === 'classic' ? 'layout-grid' : 'map',
            name:cat.name, count:catCanvases.length, depth:1,
            children: assetTreeExpanded.has(`system:canvas-assets:cat:${cat.id}`)
                ? `<div class="asset-tree-children" role="group">${catCanvases.map(canvas => renderAssetTreeNode({
                    key:`system:canvas-assets:cat:${cat.id}:canvas:${canvas.canvas_id || canvas.id}`,
                    icon: canvas.kind === 'smart' ? 'sparkles' : canvas.kind === 'reference' ? 'map' : 'file-image',
                    name:canvas.title || '未命名画布',
                    count:canvasAssetCountForCanvas(canvas.canvas_id || canvas.id),
                    depth:2,
                    hasChildren:false,
                })).join('')}</div>`
                : '',
            expanded: assetTreeExpanded.has(`system:canvas-assets:cat:${cat.id}`),
            hasChildren:true,
        });
    };
    return `<div class="asset-tree-children" role="group">${canvasAssetCategories().map(catNode).join('')}</div>`;
}
function expandAssetTreeAncestors(key){
    const value = String(key || '');
    if(!value.startsWith('mine:root:')) return;
    const body = value.slice('mine:root:'.length);
    const separator = body.indexOf('::');
    const rootId = separator > 0 ? body.slice(0, separator) : body;
    const path = separator > 0 ? body.slice(separator + 2) : '';
    assetTreeExpanded.add(`mine:root:${rootId}`);
    if(path){
        const segments = path.split('/').filter(Boolean);
        for(let i = 1; i <= segments.length; i++){
            const sub = segments.slice(0, i).join('/');
            if(i < segments.length) assetTreeExpanded.add(`mine:root:${rootId}::${sub}`);
            void gwCall('settings', 'loadAssetRackDiskFolders', rootId, sub);
        }
    }
}
function saveAssetTreeState(){
    const entry = gwAssetTreeEntryKey();
    try {
        if(!entry || entry === 'registry') sessionStorage.removeItem(ASSET_TREE_STATE_KEY);
        else sessionStorage.setItem(ASSET_TREE_STATE_KEY, JSON.stringify({entry, expanded:Array.from(assetTreeExpanded)}));
    } catch(_) {}
}
function assetOrganizeIsMineTree(){
    return assetTreeTab === 'mine' || (typeof document !== 'undefined' && Boolean(document?.documentElement?.classList?.contains('vault-shell-embedded')));
}
function assetOrganizeParentPath(relPath=''){
    const rel = String(relPath || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
    const index = rel.lastIndexOf('/');
    return index > 0 ? rel.slice(0, index) : '';
}
function assetOrganizeValidateFolderName(name){
    const value = String(name || '').trim();
    if(!value) throw new Error('文件夹名称不能为空');
    if(/[\\/:*?"<>|]/.test(value) || value === '.' || value === '..') throw new Error('文件夹名称不能包含 \\ / : * ? " < > |');
    if([...value].length > 120) throw new Error('文件夹名称过长');
    return value;
}
function registryNavFolderActive(){

    const board = assetRackBoard();
    if(board) return Boolean(boardSourceSelection[board.id] || boardFolderSelection[board.id]);
    return Boolean(registryNavFolder.rootId || registryNavFolder.path);
}
function assetRackBoardPool(board=assetRackBoard()){
    return board ? customAssetLibraryBaseItems(board, {ignoreSourceSelection:true, items:registryRackSnapshot || registryAssets}) : [];
}
function renderAssetTreeProjectsBranch(){

    const expanded = assetTreeExpanded.has('system:projects');
    const projectNodes = expanded ? projects.map(project => {
        const pid = String(project.id || '');
        const pKey = `system:projects:${pid}`;
        const detail = assetTreeProjectDetail(pid);
        const gExpanded = assetTreeExpanded.has(pKey);
        const types = (project?.template?.entity_types || AssetRegistryDefaultEntityTypes);
        const groupNodes = (detail && gExpanded)
            ? types.map(type => assetTreeProjectGroupNode(pid, type, detail)).join('')
            : '';
        return renderAssetTreeNode({
            key:pKey, icon:'clapperboard', name:project.name || pid, count:project.asset_count, depth:1,
            children:`<div class="asset-tree-children" role="group">${groupNodes}</div>`,
            expanded:gExpanded, hasChildren:true,
        });
    }).join('') : '';
    return renderAssetTreeNode({
        key:'system:projects', icon:'clapperboard', name:'项目制片',
        count:projects.reduce((sum, item) => sum + Number(item.asset_count || 0), 0), depth:0,
        children:`<div class="asset-tree-children" role="group">${projectNodes}</div>`,
        expanded, hasChildren:true,
    });
}
function renderAssetTreeCanvasBoardNode(board){

    // 分类展开列出各画布子行。数据来自画布资产索引（loadAll 预取的本地状态），无新增 API。
    const expanded = assetTreeExpanded.has('system:canvas-assets');
    return renderAssetTreeNode({
        key:'system:canvas-assets', icon:board?.icon || 'layout-dashboard', name:board?.name || '画布资产', count:'', depth:0,
        children: expanded ? renderAssetTreeCanvasBranch() : '',
        expanded, hasChildren:true,
    });
}
function assetTreeBreadcrumbTrail(){

    const trail = [{key:'registry', label:'资产库'}];
    const board = assetBoardById(activeTab);
    if(registryProjectEntityFilter?.entityId){
        const detail = assetTreeProjectDetail(registryProjectEntityFilter.projectId);
        const entity = (detail?.entities || []).find(item => String(item.id) === String(registryProjectEntityFilter.entityId));
        const project = projects.find(item => String(item.id) === String(registryProjectEntityFilter.projectId));
        if(project) trail.push({key:`system:projects:${project.id}`, label:project.name});
        if(entity) trail.push({key:`system:projects:${registryProjectEntityFilter.projectId}:group:${entity.entity_type}:entity:${entity.id}`, label:entity.name || entity.code || '条目'});
        return trail;
    }
    if((registryProjectEntityFilter?.entityTypes?.size || 0) || registryProjectFilterId){
        const project = projects.find(item => String(item.id) === String(registryProjectFilterId));
        if(project) trail.push({key:`system:crumbs:project`, label:project.name});
        return trail;
    }
    if(registryNavFolderActive()){
        const root = (registryFacets.roots || []).find(item => String(item.id) === String(registryNavFolder.rootId));
        if(root) trail.push({key:`mine:root:${root.id}`, label:root.name});
        const segments = String(registryNavFolder.path || '').split('/').filter(Boolean);
        let path = '';
        segments.forEach(segment => {
            path = path ? `${path}/${segment}` : segment;
            trail.push({key:`mine:root:${registryNavFolder.rootId}::${path}`, label:segment});
        });
        return trail;
    }
    if(board && activeTab !== 'registry') trail.push({key:`system:${board.id}`, label:board.name});
    return trail;
}
function assetRackBoardRoots(board){
    const pool = assetRackBoardPool(board);
    const counts = new Map();
    pool.forEach(item => {
        const id = String(item.storage_root_id || '');
        if(!id) return;
        counts.set(id, (counts.get(id) || 0) + 1);
    });
    const sources = (board.sources || []).filter(source => !source.hidden);
    const roots = sources.map(source => ({
        id:String(source.id || ''),
        name:String(source.name || '未命名来源'),
        count:counts.get(String(source.id || '')) || 0,
        availability:'',
    })).filter(root => root.id);
    if(!roots.length && board.sourceBoard && board.rootId){
        const id = String(board.rootId);
        roots.push({id, name:String(board.name || '未命名来源'), count:counts.get(id) || 0, availability:''});
    }
    if(!board.sourceBoard && !board.automaticHidden){
        const known = new Set([...sources.map(source => String(source.id || '')), ...(board.excludedSourceIds || []).map(String)]);
        const automaticCount = pool.filter(item => !known.has(String(item.storage_root_id || ''))).length;
        if(automaticCount || boardSourceSelection[board.id] === '__automatic__'){
            roots.push({id:'__automatic__', name:'自动归档', count:automaticCount, availability:''});
        }
    }
    return roots;
}
function renderAssetTreeSystemTree(){

    const projectBranch = renderAssetTreeProjectsBranch();
    const boardNodes = assetTreeSystemBoards().map(board => {
        if(board.id === 'canvas-assets') return renderAssetTreeCanvasBoardNode(board);
        return renderAssetTreeNode({
            key:`system:${board.id}`, icon:board.icon, name:board.id === 'prompts' ? '提示词库' : board.name, count:'', depth:0,
            hasChildren:false,
        });
    }).join('');
    return `<div class="asset-tree-scroll" role="tree" aria-label="系统资源树" tabindex="0" data-asset-tree-view="system">${projectBranch}${boardNodes}</div>`;
}
function registryNavFolderLabel(){
    const board = assetRackBoard();
    if(board){
        const rootName = assetRackBoardRoots(board).find(root => root.id === String(boardSourceSelection[board.id] || ''))?.name || '';
        const path = String(boardFolderSelection[board.id] || '');
        const folderName = path === '__root__' ? '根目录' : (path.split('/').filter(Boolean).pop() || '');
        return [rootName, folderName].filter(Boolean).join(' / ');
    }
    if(!registryNavFolderActive()) return '';
    const rootName = (registryFacets.roots || []).find(root => String(root.id || '') === registryNavFolder.rootId)?.name || '';
    const folderName = registryNavFolder.path === '__root__' ? '根目录' : (registryNavFolder.path.split('/').filter(Boolean).pop() || '');
    return [rootName, folderName].filter(Boolean).join(' / ') || rootName;
}
function renderAssetTreeBreadcrumb(){

    const holder = document.querySelector('.asset-breadcrumbs .asset-heading-row');
    if(!holder) return;
    const trail = assetTreeBreadcrumbTrail();
    holder.innerHTML = trail.map((item, index) => {
        const last = index === trail.length - 1;
        return `<button class="asset-tree-crumb ${last ? 'is-current' : ''}" type="button" data-asset-tree-crumb="${escapeAttr(item.key)}" ${last ? 'aria-current="location"' : ''}>${escapeHtml(item.label)}</button>`;
    }).join('');
}
function assetRackRoots(){
    const board = assetRackBoard();
    if(board) return assetRackBoardRoots(board);
    const facets = (registryFacets.roots || []).filter(root => String(root.availability || '') !== 'removed');
    if(facets.length){
        return facets.map(root => ({
            id:String(root.id || ''),
            name:String(root.name || '未命名来源'),
            path:String(root.path || ''),
            count:Number(root.count || 0),
            availability:String(root.availability || ''),
            aliases:Array.isArray(root.aliases) ? root.aliases.map(String) : [],
        }));
    }
    // 来源面尚未返回时，从已加载素材推导，避免目录层级空窗
    const derived = new Map();
    registryAssets.forEach(item => {
        const id = String(item.storage_root_id || '');
        if(!id) return;
        if(!derived.has(id)) derived.set(id, {id, name:String(item.storage_root_name || '未命名来源'), count:0, availability:''});
        derived.get(id).count += 1;
    });
    return [...derived.values()];
}
function assetRackRegisteredFoldersByRoot(){
    // 后端 /api/asset-registry/folders?root_id= 只按 parent_id === root_id 列出根层登记，
    // 因此这里只采信可直接归属到某个根目录的登记项，避免把嵌套记录挂到错误来源。
    const knownRoots = new Set(assetRackRoots().map(root => root.id));
    const result = new Map();
    (registryRegisteredFolders || []).forEach(folder => {
        const parent = String(folder?.parent_id || '');
        const name = String(folder?.name || '').trim();
        if(!knownRoots.has(parent) || !name) return;
        if(!result.has(parent)) result.set(parent, []);
        result.get(parent).push(name);
    });
    return result;
}
function assetRackRootDiskPath(rootId){
    const id = String(rootId || '');
    if(!id || id === '__automatic__') return '';
    const board = assetRackBoard();
    const source = (board?.sources || []).find(item => String(item.id || '') === id);
    const root = assetRackRoots().find(item => String(item.id || '') === id);
    const path = source?.path || (root?.path || '') || assetAllowedRootPaths.get(id) || assetTreeResolveRootPath(id, root?.name || '') || '';
    return String(path || '').trim();
}
function assetOrganizeWritableRoot(rootId){
    // 聚合根没有单一物理目录；离线根没有可写路径；其余挂载根按真实磁盘路径判定
    const id = String(rootId || '');
    if(!id || id === '__automatic__') return false;
    return Boolean(assetRackRootDiskPath(id));
}
function assetOrganizePhysicalRootId(targetOrRootId){
    const rootId = typeof targetOrRootId === 'string' ? targetOrRootId : String(targetOrRootId?.rootId || '');
    if(!rootId) return '';
    const diskPath = assetRackRootDiskPath(rootId);
    const allowedRoots = typeof allowedRootSettingsState !== 'undefined' && Array.isArray(allowedRootSettingsState?.roots) ? allowedRootSettingsState.roots : [];
    const matchedAllowed = allowedRoots.find(r => (
        String(r.id || '') === rootId ||
        (Array.isArray(r.aliases) && r.aliases.map(String).includes(rootId)) ||
        (diskPath && r.path && typeof pathCompareKey === 'function' && pathCompareKey(r.path) === pathCompareKey(diskPath))
    ));
    const rootFacet = (typeof registryFacets !== 'undefined' ? registryFacets.roots : []).find(root => [root.id, ...(root.aliases || [])].map(String).includes(rootId));
    return String(matchedAllowed?.id || rootFacet?.root_id || rootId);
}

export { assetOrganizeIsMineTree, assetOrganizeParentPath, assetOrganizePhysicalRootId };
export { assetOrganizeValidateFolderName, assetOrganizeWritableRoot, assetRackBoard, assetRackBoardPool };
export { assetRackRegisteredFoldersByRoot, assetRackRootDiskPath, assetRackRoots, assetTreeFolderNodeFor };
export { assetTreeProjectDetail, expandAssetTreeAncestors, isSystemExcludedAssetFolderPath };
export { registryAssetPrimaryPath, registryNavFolderActive, registryNavFolderLabel, renderAssetTreeBreadcrumb };
export { renderAssetTreeSystemTree, saveAssetTreeState };
