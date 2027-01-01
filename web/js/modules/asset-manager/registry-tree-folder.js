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
import {GW_DEFERRED} from './state.js';
import {activeCanvasAssetCanvas, assetAllowedRootPaths, assetClassificationEntriesForItems, assetKind, canvasAssetCategories, canvasAssetCountForCanvas, canvasKindLabel, escapeAttr, escapeHtml, uniqueCanvasAssets} from './registry-helpers.js';
import {assetBoardById, root} from './registry-session.js';
import {activeAssetCategoryId, activeAssetLibraryId, activeCanvasAssetCanvasId, activeCanvasAssetCategory, assetTreeSelectedKey, registryNavFolder} from './registry-state-group.js';
import {activeTab, boardFolderSelection, registryFacets, storageSettingsState} from './registry-state-structure.js';
import {allowedRootSettingsState, assetTreeEdit, canvasAssetsData, localAssets, localLibraries, pendingTreeDelete} from './registry-state.js';

function defaultCanvasAssetCategory(){

    const cats = canvasAssetCategories().filter(cat => cat.id !== 'all');
    return cats.find(cat => Number(cat.canvas_count || 0) > 0)?.id || (cats[0] ? cats[0].id : 'smart');
}
function canvasAssetsForCategory(categoryId=activeCanvasAssetCategory){

    if(categoryId === 'all'){
        return (Array.isArray(canvasAssetsData.canvases) ? canvasAssetsData.canvases.slice() : []).sort((a, b) => String(a.title || '').localeCompare(String(b.title || ''), 'zh-Hans-CN', {numeric:true, sensitivity:'base'}));
    }
    let list = Array.isArray(canvasAssetsData.canvases) ? canvasAssetsData.canvases.slice() : [];
    list = list.filter(canvas => (canvas.kind || 'classic') === categoryId);
    return list.sort((a, b) => String(a.title || '').localeCompare(String(b.title || ''), 'zh-Hans-CN', {numeric:true, sensitivity:'base'}));
}
function focusAssetTreeSelectedRow(){
    // render 重建 DOM 后焦点随旧节点丢失；下一帧把焦点挪回新树的选中行，保证连续键盘导航
    requestAnimationFrame(() => {
        const key = String(assetTreeSelectedKey || '');
        if(!key) return;
        const fresh = root.querySelector(`.asset-tree-panel [data-asset-tree-node="${CSS.escape(key)}"]`);
        fresh?.focus();
    });
}
function assetTreeDomNodes(){
    // 键盘导航按 DOM 顺序遍历（与视觉顺序一致），不重算树逻辑
    return [...root.querySelectorAll('.asset-tree-panel .asset-tree-row')];
}
function localUploadClassEntries(){
    return assetClassificationEntriesForItems((localAssets || []).filter(item => assetKind(item) === 'image'));
}
function assetTreeKeyPath(key=''){
    // 根到当前节点的祖先 key 链：按 `:` 分段生成；目录 key（mine:root:<id>::<path>）
    // 中路径可能含 `:`，但祖先链只在 root 层（mine:root:<id>）需要命中，安全。
    const parts = String(key || '').split(':');
    const chain = [];
    for(let index = 1; index < parts.length; index += 1){
        chain.push(parts.slice(0, index).join(':'));
    }
    return chain;
}
function assetTreeSystemBoards(){

    return ['scripts', 'canvas-assets', 'prompts', 'fonts'].map(id => assetBoardById(id)).filter(Boolean);
}
function assetTreeEntityAssetIds(detail, predicate){

    const ids = new Set();
    (detail?.entities || []).forEach(entity => {
        if(predicate && !predicate(entity)) return;
        (entity.assets || []).forEach(asset => { if(asset?.id) ids.add(String(asset.id)); });
    });
    return ids;
}
function assetTreeResolveRootPath(rootId, rootName=''){
    const id = String(rootId || '').trim();
    const name = String(rootName || '').trim();
    if(!id && !name) return '';

    // 1. localLibraries（按 id / kind 查）
    const fromLib = (localLibraries || []).find(l => String(l.id || '') === id || String(l.kind || '') === id);
    if(fromLib?.path) return fromLib.path;

    // 2. storageSettingsState.localLibraries（按 id / kind 查）
    const fromStateLib = (storageSettingsState?.localLibraries || []).find(l => String(l.id || '') === id || String(l.kind || '') === id);
    if(fromStateLib?.path) return fromStateLib.path;

    // 3. storageSettingsState.extraLocalEntries（按 id / kind 查）
    const fromExtra = (storageSettingsState?.extraLocalEntries || []).find(e => String(e.id || '') === id || String(e.kind || '') === id);
    if(fromExtra?.path) return fromExtra.path;

    // 4. allowedRootSettingsState.roots（按 id、aliases、aliasCandidates 查）
    const allowedRoots = Array.isArray(allowedRootSettingsState?.roots) ? allowedRootSettingsState.roots : [];
    for(const r of allowedRoots){
        if(!r?.path) continue;
        if(id && (String(r.id || '') === id || (Array.isArray(r.aliases) && r.aliases.map(String).includes(id)))) return r.path;
        if(id && Array.isArray(r.aliasCandidates) && r.aliasCandidates.some(c => String(c.storage_root_id || c.id || '') === id)) return r.path;
    }

    // 5. assetAllowedRootPaths Map 缓存（含 id 与 aliasId）
    if(id && assetAllowedRootPaths.has(id)) return assetAllowedRootPaths.get(id);

    // 6. 内置目录
    if(id === 'local' && storageSettingsState?.dirs?.local) return storageSettingsState.dirs.local;
    if(id === 'uploads' && storageSettingsState?.dirs?.uploads) return storageSettingsState.dirs.uploads;

    // 7. 降级兜底：按名称反查（当 facets 根仅有 name 和 id，而 id 在配置重载后变化或未直接匹配时）
    if(name){
        const fromExtraByName = (storageSettingsState?.extraLocalEntries || []).find(e => String(e.name || '') === name);
        if(fromExtraByName?.path) return fromExtraByName.path;
        const fromLibByName = (localLibraries || []).find(l => String(l.name || '') === name);
        if(fromLibByName?.path) return fromLibByName.path;
    }

    return '';
}
function renderAssetTreeInlineEdit(kind){
    if(!assetTreeEdit) return '';
    if(assetTreeEdit.placement === 'head') return '';
    const expectedKinds = kind === 'library'
        ? ['library-new', 'library-rename', 'category-new']
        : ['category-new', 'category-rename'];
    if(!expectedKinds.includes(assetTreeEdit.kind)) return '';
    const label = assetTreeEdit.label || '名称';
    return `<div class="tree-inline-edit ${kind === 'category' ? 'child-actions' : 'library-actions'}">
        <input id="assetTreeEditInput" type="text" value="${escapeAttr(assetTreeEdit.value || '')}" placeholder="${escapeAttr(label)}">
        <button type="button" class="primary" data-asset-tree-edit-save><i data-lucide="check"></i><span>保存</span></button>
        <button type="button" data-asset-tree-edit-cancel><i data-lucide="x"></i><span>取消</span></button>
    </div>`;
}
function renderCanvasAssetTreeBranch(cat){
    const canvases = canvasAssetsForCategory(cat.id);
    const activeParent = cat.id === activeCanvasAssetCategory && !activeCanvasAssetCanvasId;
    const containsActive = cat.id === activeCanvasAssetCategory && !!activeCanvasAssetCanvasId;
    return `<div class="tree-branch ${cat.id === activeCanvasAssetCategory ? 'expanded' : ''}">
        <button class="tree-row tree-parent ${activeParent ? 'active' : ''} ${containsActive ? 'contains-active' : ''}" type="button" data-canvas-asset-cat="${escapeAttr(cat.id)}">
            <span class="tree-row-icon"><i data-lucide="${cat.id === 'smart' ? 'sparkles' : cat.id === 'classic' ? 'layout-grid' : cat.id === 'reference' ? 'map' : 'layout-dashboard'}"></i></span>
            <span class="tree-row-name">${escapeHtml(cat.name || '画布')}</span>
            <span class="tree-row-count">${Number(cat.count || 0)}</span>
        </button>
        <div class="tree-children">
            ${canvases.length ? canvases.map(canvas => {
                const active = canvas.id === activeCanvasAssetCanvasId && cat.id === activeCanvasAssetCategory;
                const count = canvasAssetCountForCanvas(canvas.id);
                return `<button class="tree-row tree-child ${active ? 'active' : ''}" type="button" data-canvas-asset-canvas="${escapeAttr(canvas.id)}" data-canvas-asset-canvas-cat="${escapeAttr(cat.id)}">
                    <span class="tree-elbow"></span>
                    <span class="tree-row-icon"><i data-lucide="${canvas.kind === 'smart' ? 'sparkles' : canvas.kind === 'reference' ? 'map' : 'file-image'}"></i></span>
                    <span class="tree-row-name" title="${escapeAttr(canvas.title || '未命名画布')}">${escapeHtml(canvas.title || '未命名画布')}</span>
                    <span class="tree-row-count">${count}</span>
                </button>`;
            }).join('') : '<div class="tree-empty">暂无画布</div>'}
        </div>
    </div>`;
}
function assetTreeSelectedPathKeys(){
    const selected = String(assetTreeSelectedKey || '');
    if(!selected) return new Set();
    return new Set(assetTreeKeyPath(selected).concat([selected]));
}
function assetTreeGlobalRootsList(){
    const rawRoots = [];
    const seenPaths = new Map();
    const seenIds = new Set();
    const aliasToPrimaryId = new Map();
    const findRootPath = (rootId) => assetTreeResolveRootPath(rootId);

    const addRoot = (id, name, count = null, availability = '', path = '') => {
        const cleanId = String(id || '').trim();
        const cleanName = String(name || '').trim();
        const lowerId = cleanId.toLowerCase();
        if(!cleanId || lowerId === 'video' || lowerId === 'image' || lowerId === 'local' || cleanName === '视频库素材' || cleanName === '图片库素材') return;

        const resolvedPath = path || findRootPath(cleanId) || assetTreeResolveRootPath(cleanId, cleanName);
        const pathKey = resolvedPath ? pathCompareKey(resolvedPath) : '';

        let existingIndex = -1;
        if(pathKey && seenPaths.has(pathKey)){
            existingIndex = seenPaths.get(pathKey);
        } else if(aliasToPrimaryId.has(cleanId)){
            const primaryId = aliasToPrimaryId.get(cleanId);
            existingIndex = rawRoots.findIndex(r => r.id === primaryId);
        }

        if(pathKey && seenPaths.has(pathKey)){
            const existing = rawRoots[seenPaths.get(pathKey)];
            if(!existing.aliases) existing.aliases = [existing.id];
            if(!existing.aliases.includes(cleanId)) existing.aliases.push(cleanId);
            aliasToPrimaryId.set(cleanId, existing.id);

            if(!existing.path && resolvedPath){
                existing.path = resolvedPath;
            }

            if((existing.count == null || existing.count === 0) && count != null && count > 0){
                existing.count = Number(count);
            }

            if(count != null && count > 0 && (!existing.count || existing.count === 0)){
                const oldId = existing.id;
                existing.id = cleanId;
                if(!existing.aliases.includes(oldId)) existing.aliases.push(oldId);
                aliasToPrimaryId.set(oldId, cleanId);
                aliasToPrimaryId.set(cleanId, cleanId);
            }

            if(availability) existing.availability = availability;

            if(cleanName && (!existing.name || existing.name.endsWith('素材') || existing.name.startsWith('local_extra_') || existing.name.startsWith('root_'))){
                existing.name = cleanName;
            }
            return;
        }

        if(existingIndex >= 0){
            const existing = rawRoots[existingIndex];
            if(!existing.aliases) existing.aliases = [existing.id];
            if(!existing.aliases.includes(cleanId)) existing.aliases.push(cleanId);
            aliasToPrimaryId.set(cleanId, existing.id);
            if(!existing.path && resolvedPath){
                existing.path = resolvedPath;
                if(pathKey && !seenPaths.has(pathKey)) seenPaths.set(pathKey, existingIndex);
            }
            if((existing.count == null || existing.count === 0) && count != null && count > 0){
                existing.count = Number(count);
            }
            if(availability) existing.availability = availability;
            if(cleanName && (!existing.name || existing.name.endsWith('素材') || existing.name.startsWith('local_extra_') || existing.name.startsWith('root_'))){
                existing.name = cleanName;
            }
            return;
        }

        if(seenIds.has(cleanId)) return;
        seenIds.add(cleanId);

        const newIndex = rawRoots.length;
        if(pathKey) seenPaths.set(pathKey, newIndex);
        aliasToPrimaryId.set(cleanId, cleanId);

        const allowedRoots = Array.isArray(allowedRootSettingsState?.roots) ? allowedRootSettingsState.roots : [];
        const matchedAllowed = allowedRoots.find(r => String(r.id || '') === cleanId || (Array.isArray(r.aliases) && r.aliases.map(String).includes(cleanId)));
        const aliases = [cleanId];
        if(matchedAllowed){
            if(matchedAllowed.id && !aliases.includes(matchedAllowed.id)) aliases.push(matchedAllowed.id);
            if(Array.isArray(matchedAllowed.aliases)){
                matchedAllowed.aliases.forEach(a => { if(a && !aliases.includes(String(a))) aliases.push(String(a)); });
            }
        }
        aliases.forEach(a => aliasToPrimaryId.set(a, cleanId));

        rawRoots.push({
            id: cleanId,
            name: cleanName || cleanId,
            count,
            availability,
            path: resolvedPath,
            aliases,
        });
    };

    (registryFacets.roots || []).forEach(r => {
        if(String(r.availability || '') !== 'removed'){
            addRoot(r.id, r.name, r.count != null ? Number(r.count) : null, String(r.availability || ''), r.path || '');
        }
    });

    (localLibraries || []).forEach(lib => {
        addRoot(lib.id, lib.name, null, '', lib.path || '');
    });

    (allowedRootSettingsState.roots || []).forEach(root => {
        if(root.active !== false){
            addRoot(root.id, '', null, root.availability || '', root.path || '');
        }
    });

    return rawRoots;
}
function renderAssetTreeActionBar(kind){
    const editHtml = renderAssetTreeInlineEdit(kind);
    if(editHtml) return editHtml;
    const deleteKey = kind === 'library' ? `asset-lib:${activeAssetLibraryId}` : `asset-cat:${activeAssetLibraryId}:${activeAssetCategoryId}`;
    if(kind === 'library'){
        return `<div class="tree-action-bar library-actions">
            <button type="button" data-asset-cat-new><i data-lucide="folder-plus"></i><span>新分组</span></button>
            <button type="button" data-asset-lib-rename><i data-lucide="pencil"></i><span>重命名</span></button>
            <button type="button" class="danger ${pendingTreeDelete === deleteKey ? 'detail-confirm' : ''}" data-asset-lib-delete><i data-lucide="trash-2"></i><span>${pendingTreeDelete === deleteKey ? '确认删除' : '删除库'}</span></button>
        </div>`;
    }
    return `<div class="tree-action-bar child-actions">
        <button type="button" data-asset-cat-new><i data-lucide="folder-plus"></i><span>新分组</span></button>
        <button type="button" data-asset-cat-rename><i data-lucide="pencil"></i><span>重命名</span></button>
        <button type="button" class="danger ${pendingTreeDelete === deleteKey ? 'detail-confirm' : ''}" data-asset-cat-delete><i data-lucide="trash-2"></i><span>${pendingTreeDelete === deleteKey ? '确认删除' : '删除'}</span></button>
    </div>`;
}
function canvasAssetsToolbarSubtitle(){
    const activeCanvas = activeCanvasAssetCanvas();
    const catCanvasCount = canvasAssetsForCategory(activeCanvasAssetCategory).length;
    const visibleCount = GW_DEFERRED.canvas?.currentCanvasAssetItems?.().length ?? uniqueCanvasAssets(canvasAssetsData.items || []).length;
    return activeCanvas
        ? `${canvasKindLabel(activeCanvas.kind)} · 含 ${visibleCount} 个画布资产`
        : `共 ${catCanvasCount} 个画布 · 含 ${visibleCount} 个画布资产`;
}
function renderAssetTreeNode({key, icon, name, count, depth=0, children='', expanded=false, hasChildren=false, groupLabel=false, draggable=false, badge=0}){

    // is-selected=选中淡金底，is-empty=数量为 0 的目录变暗，is-group-label=分组标题小号灰字。
    const pathKeys = assetTreeSelectedPathKeys();
    const selected = assetTreeSelectedKey === key;
    const countValue = Number(count);
    const hasCount = count !== null && count !== undefined && String(count).trim() !== '' && Number.isFinite(countValue);
    const showCount = hasCount && countValue > 0;
    const zeroDim = hasCount && countValue === 0;
    return `<div class="asset-tree-node ${selected ? 'is-selected' : ''} ${pathKeys.has(key) ? 'is-path' : 'is-path-dim'} ${zeroDim ? 'is-empty' : ''}" style="--tree-depth:${Math.min(depth, 8)}" role="treeitem" aria-selected="${selected}" aria-expanded="${hasChildren ? String(Boolean(expanded)) : ''}" data-asset-tree-node-key="${escapeAttr(key)}">
        <button class="asset-tree-row" type="button" data-asset-tree-node="${escapeAttr(key)}" ${draggable ? `draggable="true" data-asset-tree-drag="${escapeAttr(key)}"` : ''} aria-label="${escapeAttr(name)}">
            <span class="asset-tree-twisty" ${hasChildren ? `data-asset-tree-toggle="${escapeAttr(key)}" aria-expanded="${Boolean(expanded)}" title="${expanded ? '折叠' : '展开'}"` : ''}>${hasChildren ? `<i data-lucide="${expanded ? 'chevron-down' : 'chevron-right'}"></i>` : ''}</span>
            <span class="asset-tree-dot"></span>
            <i class="asset-tree-icon" data-lucide="${escapeAttr(icon || 'folder')}"></i>
            <span class="asset-tree-name" title="${escapeAttr(name)}">${escapeHtml(name)}</span>
            ${groupLabel ? '' : `<span class="asset-tree-count">${showCount ? countValue.toLocaleString('zh-CN') : ''}</span>`}
            ${Number(badge) > 0 ? `<span class="asset-tree-badge" aria-label="${Number(badge)} 个新素材" title="${Number(badge)} 个新素材">${Number(badge) > 99 ? '99+' : Number(badge)}</span>` : ''}
        </button>
        ${children}
    </div>`;
}
function gwAssetTreeEntryKey(){
    // 外壳侧栏选中口径：收集箱、用户资源库、按根目录/子目录筛选的资产总览，或未带筛选的资产总览。
    if(activeTab === 'inbox') return 'mine:inbox';
    if(activeTab === 'registry'){
        let rootId = String(registryNavFolder?.rootId || '');
        const path = String(registryNavFolder?.path || '');
        if(rootId){
            const globalRoots = assetTreeGlobalRootsList();
            const matchedRoot = globalRoots.find(r => r.id === rootId || (Array.isArray(r.aliases) && r.aliases.includes(rootId)));
            if(matchedRoot?.id) rootId = matchedRoot.id;
            return path && path !== '__root__' ? `mine:root:${rootId}::${path}` : `mine:root:${rootId}`;
        }
        return 'registry';
    }
    const board = assetBoardById(activeTab);
    if(board && !board.system){
        const rawRootId = String(board.rootId || (board.sources && board.sources.length === 1 ? board.sources[0].id : '') || '');
        const boardPath = board.sources && board.sources.length === 1 ? String(board.sources[0].path || assetTreeResolveRootPath(board.sources[0].id, board.name) || '') : '';
        const boardPathKey = boardPath ? pathCompareKey(boardPath) : '';
        const globalRoots = assetTreeGlobalRootsList();
        const matchedRoot = globalRoots.find(r => (
            (rawRootId && (r.id === rawRootId || (Array.isArray(r.aliases) && r.aliases.includes(rawRootId)))) ||
            (boardPathKey && r.path && pathCompareKey(r.path) === boardPathKey)
        ));
        const mappedRootId = matchedRoot ? matchedRoot.id : rawRootId;
        const currentFolder = String(boardFolderSelection[board.id] || '');
        if(mappedRootId){
            return currentFolder && currentFolder !== '__root__'
                ? `mine:root:${mappedRootId}::${currentFolder}`
                : `mine:root:${mappedRootId}`;
        }
        return `mine:board:${board.id}`;
    }

    if(board && board.system) return `system:${board.id}`;
    return '';
}

export { assetTreeDomNodes, assetTreeEntityAssetIds, assetTreeGlobalRootsList, assetTreeResolveRootPath };
export { assetTreeSystemBoards, canvasAssetsForCategory, canvasAssetsToolbarSubtitle, defaultCanvasAssetCategory };
export { focusAssetTreeSelectedRow, gwAssetTreeEntryKey, localUploadClassEntries, renderAssetTreeActionBar };
export { renderAssetTreeNode };
