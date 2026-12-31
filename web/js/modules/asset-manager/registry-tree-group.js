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

import {assetCountForLibrary, assetInboxUnreadCount, assetRackAutomaticDirectories, assetRackAutomaticItems, assetRackDiskDirectories, assetRackDiskDirectoriesForItems, assetTreeRootsList, folderHiddenStatesForKey, registryStripSourcePrefix} from './registry-filters-structure.js';
import {registryGroupStructureMembers} from './registry-grid-folder.js';
import {activeAssetClassEntry, assetClassificationEntriesForLibrary, assetClassificationEntryGroup, assetTreeExpanded, escapeAttr, escapeHtml, groupedAssetClassificationEntries, registryRootFolders} from './registry-helpers.js';
import {registryRenderedFolderDomCache} from './registry-session.js';
import {activeAssetCategoryId, activeAssetClassFilter, activeAssetLibraryId, registryAssets, registryIndexedFolders, registryNavFolder, registryRegisteredFoldersLoaded, selectedRegistryAssetId} from './registry-state-group.js';
import {assetTreeFocus, openAssetClassGroup, registryAssetStructures, registryFacets, registrySelectedIds} from './registry-state-structure.js';
import {renderAssetTreeActionBar, renderAssetTreeNode} from './registry-tree-folder.js';
import {assetOrganizeWritableRoot, assetRackBoard, assetRackBoardPool, assetRackRegisteredFoldersByRoot, assetTreeFolderNodeFor, isSystemExcludedAssetFolderPath, registryNavFolderActive} from './registry-tree.js';

function registryAssetFolderPath(item={}){

    // 目录层级必须回退到 canonical_relpath，否则真实物理子目录会全部压到「根目录」。
    const relative = String(item.relative_path || item.canonical_relpath || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
    const index = relative.lastIndexOf('/');
    return registryStripSourcePrefix(item.storage_root_id || item.root_id || '', index > 0 ? relative.slice(0, index) : '');
}
function restoreRegistryFolderDom(scroll, cacheKey){
    if(!cacheKey || !registryRenderedFolderDomCache.has(cacheKey)) return false;
    const fragment = registryRenderedFolderDomCache.get(cacheKey);
    registryRenderedFolderDomCache.delete(cacheKey);
    scroll.replaceChildren(fragment);
    scroll.querySelectorAll('[data-registry-card]').forEach(card => {
        const id = String(card.dataset.registryCard || '');
        const active = id === selectedRegistryAssetId;
        const selected = registrySelectedIds.has(id);
        card.classList.toggle('active', active);
        card.classList.toggle('selected', selected);
        card.setAttribute('aria-pressed', active ? 'true' : 'false');
        const checkbox = card.querySelector('[data-registry-check]');
        if(checkbox) checkbox.checked = selected;
    });
    scroll.querySelectorAll('[data-registry-structure-card]').forEach(card => {
        const structure = registryAssetStructures.get(card.dataset.registryStructureCard || '');
        const active = Boolean(structure?.current_asset_id && structure.current_asset_id === selectedRegistryAssetId);
        const selectedGroupMember = structure?.structure_type === 'group'
            && registryGroupStructureMembers(structure).some(value => registrySelectedIds.has(value.asset.id));
        card.classList.toggle('active', active);
        card.classList.toggle('selected', selectedGroupMember);
        card.setAttribute('aria-current', active ? 'true' : 'false');
    });
    return true;
}
function renderAssetTreeBranch(lib){
    const isActiveLib = lib.id === activeAssetLibraryId;
    const cats = (lib.categories || []).filter(cat => (cat.type || 'image') === 'image');
    const smartClasses = isActiveLib ? assetClassificationEntriesForLibrary(lib) : [];
    const smartGroups = groupedAssetClassificationEntries(smartClasses);
    const activeClassEntry = isActiveLib ? activeAssetClassEntry() : null;
    const activeClassGroup = activeClassEntry ? assetClassificationEntryGroup(activeClassEntry)?.id : '';
    const showLibActions = isActiveLib && assetTreeFocus === 'library';
    return `<div class="tree-branch ${isActiveLib ? 'expanded' : ''}">
        <button class="tree-row tree-parent ${isActiveLib ? 'contains-active' : ''} ${showLibActions ? 'active' : ''}" type="button" data-asset-lib="${escapeAttr(lib.id)}">
            <span class="tree-row-icon"><i data-lucide="${isActiveLib ? 'folder-open' : 'folder'}"></i></span>
            <span class="tree-row-name">${escapeHtml(lib.name || '资产库')}</span>
            <span class="tree-row-count">${assetCountForLibrary(lib)}</span>
        </button>
        ${showLibActions ? renderAssetTreeActionBar('library') : ''}
        <div class="tree-children">
            ${cats.length ? cats.map(cat => `<button class="tree-row tree-child ${isActiveLib && cat.id === activeAssetCategoryId && assetTreeFocus === 'category' ? 'active' : ''}" type="button" data-asset-cat="${escapeAttr(cat.id)}" data-asset-cat-lib="${escapeAttr(lib.id)}">
                <span class="tree-elbow"></span>
                <span class="tree-row-icon"><i data-lucide="image"></i></span>
                <span class="tree-row-name">${escapeHtml(cat.name || '分组')}</span>
                <span class="tree-row-count">${(cat.items || []).length}</span>
            </button>${isActiveLib && cat.id === activeAssetCategoryId && assetTreeFocus === 'category' ? renderAssetTreeActionBar('category') : ''}`).join('') : '<div class="tree-empty">暂无分组</div>'}
            ${isActiveLib ? `<div class="tree-smart-class">
                <button class="tree-row tree-parent ${activeAssetClassFilter ? 'contains-active' : ''}" type="button" data-asset-class-root="${escapeAttr(lib.id)}">
                    <span class="tree-row-icon"><i data-lucide="tags"></i></span>
                    <span class="tree-row-name">智能分类</span>
                    <span class="tree-row-count">${smartGroups.length}</span>
                </button>
                ${smartGroups.length ? smartGroups.map(group => `<div class="smart-class-group">
                    <button class="smart-class-group-btn ${openAssetClassGroup === group.id ? 'open' : ''} ${activeClassGroup === group.id ? 'active' : ''}" type="button" data-asset-class-group="${escapeAttr(group.id)}">
                        <span>${escapeHtml(group.name)}</span><small>${group.entries.length}</small><i data-lucide="${openAssetClassGroup === group.id ? 'chevron-up' : 'chevron-down'}"></i>
                    </button>
                    ${openAssetClassGroup === group.id ? `<div class="smart-class-pills">
                        ${group.entries.map(entry => `<button class="smart-class-pill ${activeAssetClassFilter === entry.key ? 'active' : ''}" type="button" data-asset-class-filter="${escapeAttr(entry.key)}" data-asset-class-lib="${escapeAttr(lib.id)}" title="${escapeAttr(entry.label)}">
                            <span>${escapeHtml(entry.tag)}</span><small>${entry.count}</small>
                        </button>`).join('')}
                    </div>` : ''}
                </div>`).join('') : '<div class="tree-empty">暂无分类，先选择图片点“智能分类”</div>'}
            </div>` : ''}
        </div>
    </div>`;
}
function registryIndexedFolderPath(folder={}){
    // 索引目录条目（/api/asset-registry/folders 的 indexed_folders）：与资产同一套剥前缀口径。
    return registryStripSourcePrefix(String(folder?.root_id || ''), String(folder?.path || ''));
}
function registryAssetFolderLabel(item={}){
    return registryAssetFolderPath(item) || '根目录';
}
function registryAssetMatchesFolder(item, folderPath=''){
    const selected = String(folderPath || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
    if(!selected) return true;
    const folder = registryAssetFolderPath(item);
    if(selected === '__root__') return !folder;
    return folder === selected || folder.startsWith(`${selected}/`);
}
function customBoardFolderTree(items=[], directories=[], summary=null, category=''){
    const roots = [];
    const map = new Map();
    const ensureFolder = folder => {
        if(!folder) return;
        let parentPath = '';
        folder.split('/').filter(Boolean).forEach((name, index, segments) => {
            const path = segments.slice(0, index + 1).join('/');
            if(!map.has(path)){
                const node = {path, name, count:0, selfCount:0, children:[]};
                map.set(path, node);
                if(parentPath) map.get(parentPath)?.children.push(node);
                else roots.push(node);
            }
            parentPath = path;
        });
    };
    directories.forEach(entry => ensureFolder(typeof entry === 'string' ? entry : entry?.path));
    items.forEach(item => {
        const folder = registryAssetFolderPath(item);
        ensureFolder(folder);
        folder.split('/').filter(Boolean).forEach((_name, index, segments) => {
            const path = segments.slice(0, index + 1).join('/');
            if(map.has(path)){
                map.get(path).count += 1;

                if(index === segments.length - 1) map.get(path).selfCount += 1;
            }
        });
    });

    // 供空目录标记判定（QA 复验缺陷：有文件无子目录的目录曾被误标「空」）
    map.forEach(node => { node.hasIndexedAssets = node.count > 0; });
    if(Array.isArray(summary)){
        map.forEach(node => { node.count = 0; node.selfCount = 0; });
        summary.forEach(entry => {
            const folder = String(entry.path || '');
            ensureFolder(folder);
            // 后端 entry.count 是全类型本层文件数，与看板分类无关；有文件即非空目录
            if(Number(entry.count || 0) > 0){
                const selfNode = map.get(folder);
                if(selfNode) selfNode.hasIndexedAssets = true;
            }
            const selfC = category ? Number(entry.categories?.[category] || 0) : Number(entry.count || 0);
            folder.split('/').filter(Boolean).forEach((_name, index, segments) => {
                const path = segments.slice(0, index + 1).join('/');
                const node = map.get(path);
                if(!node) return;
                node.count += selfC;
                if(index === segments.length - 1) node.selfCount += selfC;
            });
        });

        if(!category){
            summary.forEach(entry => {
                const node = map.get(String(entry.path || ''));
                if(node && entry.total_count != null) node.count = Number(entry.total_count || 0);
            });
        }
    }
    const sortNodes = nodes => nodes.sort((a,b) => a.name.localeCompare(b.name, 'zh-Hans-CN', {numeric:true, sensitivity:'base'})).forEach(node => sortNodes(node.children));
    sortNodes(roots);
    return roots;
}
function assetRackFolderTotalCount(rootId, relPath){
    if(!registryRegisteredFoldersLoaded) return null;
    const cleanPath = String(relPath || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
    const rootKey = String(rootId || '');
    const rootIds = new Set([rootKey].filter(Boolean));
    const matchedFacet = (typeof registryFacets !== 'undefined' ? (registryFacets.roots || []) : []).find(r => (
        String(r.id || '') === rootKey || (Array.isArray(r.aliases) && r.aliases.map(String).includes(rootKey))
    ));
    if(matchedFacet){
        if(matchedFacet.id) rootIds.add(String(matchedFacet.id));
        (matchedFacet.aliases || []).forEach(a => { if(a) rootIds.add(String(a)); });
    }
    if(rootIds.size <= 1){
        const found = registryIndexedFolders.find(f => String(f.root_id || '') === rootKey && registryIndexedFolderPath(f) === cleanPath);
        if(found && found.total_count != null) return Number(found.total_count);
        if(found && found.count != null) return Number(found.count);
    }
    let total = 0;
    const prefix = cleanPath ? `${cleanPath}/` : '';
    rootIds.forEach(rid => {
        const entries = registryIndexedFolders.filter(f => String(f.root_id || '') === rid);
        const found = entries.find(f => registryIndexedFolderPath(f) === cleanPath);
        if(found && found.total_count != null){ total += Number(found.total_count); return; }
        if(found && found.count != null){ total += Number(found.count); return; }
        if(!cleanPath) return;
        entries.forEach(f => {
            const p = registryIndexedFolderPath(f);
            if(p.startsWith(prefix)) total += Number(f.count || 0);
        });
    });
    if(total > 0) return total;
    return 0;
}
function registryIndexedFolderPathEntry(folder={}){
    return {...folder, path: registryIndexedFolderPath(folder)};
}
function registryNavFolderMatches(item={}){
    // 看板态由 customAssetLibraryItems 完成来源/目录收敛，此处不再二次叠加
    if(assetRackBoard()) return true;
    if(!registryNavFolderActive()) return true;
    const itemRoot = String(item.storage_root_id || item.root_id || '');
    if(registryNavFolder.rootId && itemRoot !== registryNavFolder.rootId) return false;
    return registryAssetMatchesFolder(item, registryNavFolder.path);
}
function assetRackFolderTree(rootId){
    const root = String(rootId || '');
    const board = assetRackBoard();
    const notExcludedItem = item => !isSystemExcludedAssetFolderPath(registryAssetFolderPath(item));
    const notExcludedFolder = folder => !isSystemExcludedAssetFolderPath(folder?.path || '');
    if(board){
        if(root === '__automatic__'){

            // 未显式登记的根上，早先返回空树会让用户只看到一行「自动归档」而误判没有层级。
            const items = assetRackAutomaticItems(board).filter(notExcludedItem);
            const known = new Set([...(board.sources || []).map(source => String(source.id || '')), ...(board.excludedSourceIds || []).map(String)]);
            const directories = [
                ...registryIndexedFolders.filter(folder => !known.has(String(folder.root_id || ''))).map(registryIndexedFolderPath),
                ...assetRackAutomaticDirectories(items),
                ...assetRackDiskDirectoriesForItems(items),
            ].filter(dir => !isSystemExcludedAssetFolderPath(dir));
            const summary = registryIndexedFolders.filter(folder => !known.has(String(folder.root_id || '')) && notExcludedFolder(folder)).map(registryIndexedFolderPathEntry);
            return customBoardFolderTree(items, directories, summary, board.preset === 'other' ? '' : board.preset);
        }
        const items = assetRackBoardPool(board).filter(item => String(item.storage_root_id || '') === root && notExcludedItem(item));
        const directories = [
            ...registryIndexedFolders.filter(folder => String(folder.root_id || '') === root).map(registryIndexedFolderPath),
            ...(registryRootFolders.get(root) || []).map(folder => String(folder?.path || '')).filter(Boolean),
            ...assetRackDiskDirectories(root),
        ].filter(dir => !isSystemExcludedAssetFolderPath(dir));
        const summary = registryIndexedFolders.filter(folder => String(folder.root_id || '') === root && notExcludedFolder(folder)).map(registryIndexedFolderPathEntry);
        return customBoardFolderTree(items, directories, summary, board.preset === 'other' ? '' : board.preset);
    }
    const items = registryAssets.filter(item => String(item.storage_root_id || '') === root && notExcludedItem(item));
    const directories = [
        ...registryIndexedFolders.filter(folder => String(folder.root_id || '') === root).map(registryIndexedFolderPath),
        ...(assetRackRegisteredFoldersByRoot().get(root) || []),
        ...assetRackDiskDirectories(root),
    ].filter(dir => !isSystemExcludedAssetFolderPath(dir));
    const summary = registryIndexedFolders.filter(folder => String(folder.root_id || '') === root && notExcludedFolder(folder)).map(registryIndexedFolderPathEntry);
    return customBoardFolderTree(items, directories, summary);
}
function assetRackGlobalFolderTree(rootId){
    const root = String(rootId || '');
    const directories = [
        ...registryIndexedFolders.filter(folder => String(folder.root_id || '') === root).map(registryIndexedFolderPath),
        ...(assetRackRegisteredFoldersByRoot().get(root) || []),
        ...assetRackDiskDirectories(root),
    ].filter(dir => !isSystemExcludedAssetFolderPath(dir));
    const summary = registryIndexedFolders.filter(folder => String(folder.root_id || '') === root).map(registryIndexedFolderPathEntry);
    return customBoardFolderTree([], directories, summary);
}
function serializeAssetRackFolderNode(rootId, node, depth=1, parentHidden=false){
    const key = `mine:root:${rootId}::${node.path}`;
    const expanded = assetTreeExpanded.has(key);
    const totalCount = assetRackFolderTotalCount(rootId, node.path);
    const loading = totalCount === null;
    const nodeHasAssets = (targetNode) => {
        if(typeof registryRegisteredFoldersLoaded !== 'undefined' && !registryRegisteredFoldersLoaded) return true;
        const t = assetRackFolderTotalCount(rootId, targetNode?.path || '');
        if(t === null || t > 0) return true;
        const cleanPath = String(targetNode?.path || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
        const indexedList = typeof registryIndexedFolders !== 'undefined' && Array.isArray(registryIndexedFolders) ? registryIndexedFolders : [];
        if(cleanPath){
            const prefix = `${cleanPath}/`;
            const hasIndexedDescendant = indexedList.some(f => {
                if(String(f.root_id || '') !== String(rootId || '')) return false;
                const fp = registryIndexedFolderPath(f);
                if(!fp.startsWith(prefix)) return false;
                const cnt = f.total_count != null ? Number(f.total_count) : (f.count != null ? Number(f.count) : 0);
                return cnt > 0;
            });
            if(hasIndexedDescendant) return true;
        }
        return Array.isArray(targetNode?.children) && targetNode.children.some(child => nodeHasAssets(child));
    };
    const hasNonEmptyDescendant = nodeHasAssets(node);
    const {selfHidden, inheritedHidden, assetsHidden} = typeof folderHiddenStatesForKey === 'function'
        ? folderHiddenStatesForKey(rootId, node.path, parentHidden, false)
        : {selfHidden: false, inheritedHidden: Boolean(parentHidden), assetsHidden: Boolean(parentHidden)};
    return {
        key,
        name: node.name,
        path: node.path,
        isRoot: false,
        self_hidden: selfHidden,
        inherited_hidden: inheritedHidden,
        assets_hidden: assetsHidden,
        count: loading ? '' : totalCount,
        loading,
        hasNonEmptyDescendant,
        depth,
        hasChildren: Array.isArray(node.children) && node.children.length > 0,
        expanded,
        draggable: true,
        children: expanded && Array.isArray(node.children)
            ? node.children.map(child => serializeAssetRackFolderNode(rootId, child, depth + 1, assetsHidden))
            : [],
    };
}
function renderAssetTreeMineTree(){

    const inboxNode = renderAssetTreeNode({
        // 收集箱是固定入口，只显示未读角标，避免总数与角标挤在同一行。
        key:'mine:inbox', icon:'inbox', name:'收集箱', count:'', depth:0,
        badge:assetInboxUnreadCount(), hasChildren:false,
    });
    const roots = assetTreeRootsList();
    const rootNodes = roots.map(root => {
        const key = `mine:root:${root.id}`;
        const expanded = assetTreeExpanded.has(key);
        const tree = expanded ? assetRackFolderTree(root.id) : [];
        const children = expanded
            ? `<div class="asset-tree-children" role="group">${tree.map(node => assetTreeFolderNodeFor(root.id, node, 1)).join('')}</div>`
            : '';
        return renderAssetTreeNode({
            key, icon:'hard-drive', name:root.name, count:root.count, depth:1,
            children, expanded, hasChildren:true, draggable:assetOrganizeWritableRoot(root.id),
        });
    }).join('');

    const mountLabel = `<div class="asset-tree-group-label"><span>资源文件夹</span><button class="asset-tree-group-add" type="button" data-asset-organize-group-new aria-label="新建文件夹" title="新建文件夹"><i data-lucide="plus"></i></button></div>`;
    const emptyGuide = roots.length ? '' : `<div class="asset-tree-empty-guide"><p>尚未添加资源文件夹</p><small>添加后按真实磁盘子目录浏览</small></div>`;
    return `<div class="asset-tree-scroll" role="tree" aria-label="我的资源目录树" tabindex="0" data-asset-tree-view="mine">${inboxNode}<div class="asset-tree-mount-section">${mountLabel}${rootNodes}${emptyGuide}</div></div>`;
}

export { assetRackFolderTree, assetRackGlobalFolderTree, customBoardFolderTree, registryAssetFolderLabel };
export { registryAssetFolderPath, registryAssetMatchesFolder, registryNavFolderMatches, renderAssetTreeMineTree };
export { restoreRegistryFolderDom, serializeAssetRackFolderNode };
