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

import {workflowAssetId, workflowLibraryId} from './workflow-assets.js';
import {normalizeRegistryAsset, registryAssetExtension} from './registry-filters-group.js';
import {registryCategoryLabel, registryKindLabel} from './registry-filters.js';
import {assetFileExtension, assetLibraries, escapeAttr, escapeHtml, registryDiskFolderCache, registryRootFolders, registrySourcePrefixCache, registryStructureId} from './registry-helpers.js';
import {activeWorkflowLibraryId, registryAssets, registryKind, registryProjectEntityFilter, registryProjectFilterId, registryRecentDays, registryRootId, registryStatCategory} from './registry-state-group.js';
import {activeTab, projects, registryCollectionId, registryFacets, storageSettingsState} from './registry-state-structure.js';
import {allowedRootSettingsState, inboxItems, inboxSettings, registryExcludeTags, registryIncludeTags} from './registry-state.js';
import {assetTreeEntityAssetIds} from './registry-tree-folder.js';
import {assetOrganizeIsMineTree, assetOrganizeWritableRoot, assetRackBoard, assetRackBoardPool, assetRackRootDiskPath, assetRackRoots, assetTreeProjectDetail, registryNavFolderActive, registryNavFolderLabel} from './registry-tree.js';

function registryDirectoryScopeSignature(){
    const roots = typeof assetRackRoots === 'function' ? assetRackRoots() : [];
    return roots.map(root => String(root?.id || '')).filter(Boolean).sort().join('|');
}
function assetLibraryForItemId(assetId){
    const id = String(assetId || '');
    for(const lib of assetLibraries()) for(const cat of lib.categories || []) for(const item of cat.items || []){
        if(String(item.id || item.asset_id || '') === id || workflowAssetId(item) === id) return lib;
    }
    return null;
}
function activeWorkflowLibrary(){
    const libs = assetLibraries();
    return libs.find(lib => workflowLibraryId(lib) === activeWorkflowLibraryId) || libs[0] || null;
}
function workflowCategories(){
    const cats = [];
    assetLibraries().forEach(lib => {
        (lib.categories || []).filter(cat => (cat.type || '') === 'workflow').forEach(cat => {
            cats.push({...cat, __libraryId:workflowLibraryId(lib), __libraryName:lib.name || '资产库'});
        });
    });
    return cats;
}
function assetCountForLibrary(lib){
    return (lib?.categories || [])
        .filter(cat => (cat.type || 'image') === 'image')
        .reduce((sum, cat) => sum + ((cat.items || []).length), 0);
}
function findAssetItem(id){
    for(const lib of assetLibraries()) for(const cat of lib.categories || []) for(const item of cat.items || []) if(item.id === id) return item;
    return null;
}
function findWorkflowItem(id){
    for(const lib of assetLibraries()) for(const cat of lib.categories || []) {
        if((cat.type || '') !== 'workflow') continue;
        for(const item of cat.items || []) if(workflowAssetId(item) === id) return item;
    }
    return null;
}
function normalizeRegistryAssetStructure(value={}){
    const id = registryStructureId(value);
    // API returns `kind`; keep `structure_type` as a read-only compatibility
    // alias for older persisted responses during rolling upgrades.
    const type = String(value?.structure_type || value?.kind || '').trim().toLowerCase();
    const memberIds = new Set();
    const members = (Array.isArray(value?.members) ? value.members : [])
        .map((member, index) => {
            const assetId = String(member?.asset_id || member?.asset?.id || '').trim();
            if(!assetId || memberIds.has(assetId)) return null;
            memberIds.add(assetId);
            const asset = member?.asset && typeof member.asset === 'object' && Object.keys(member.asset).length > 0 ? member.asset : null;
            return {
                asset_id:assetId,
                sort_order:Number.isFinite(Number(member?.sort_order)) ? Number(member.sort_order) : index,
                asset:asset ? normalizeRegistryAsset({...asset, id:assetId, asset_id:assetId}) : {id:assetId, asset_id:assetId, __synthetic_placeholder:true},
            };
        })
        .filter(Boolean)
        .sort((left,right) => left.sort_order - right.sort_order || left.asset_id.localeCompare(right.asset_id));
    const requestedCurrentId = String(value?.current_asset_id || '').trim();
    const currentAssetId = members.some(member => member.asset_id === requestedCurrentId)
        ? requestedCurrentId
        : (members[0]?.asset_id || '');
    return {
        id,
        structure_type:type,
        current_asset_id:currentAssetId,
        version:Number.isFinite(Number(value?.version)) ? Number(value.version) : 0,
        created_at:value?.created_at || '',
        updated_at:value?.updated_at || '',
        members,
    };
}
function lutPreviewIsAsset(item={}){
    const kind = String(item?.kind || item?.media_type || item?.type || '').toLowerCase();
    return kind === 'lut' || assetFileExtension(item).toLowerCase() === 'cube';
}
function registryProjectEntityMatches(asset){

    if(!registryProjectEntityFilter) return true;
    const filter = registryProjectEntityFilter;
    const detail = assetTreeProjectDetail(filter.projectId);
    if(!detail) return true;
    const ids = filter.entityId
        ? assetTreeEntityAssetIds(detail, entity => String(entity.id || '') === String(filter.entityId))
        : assetTreeEntityAssetIds(detail, entity => filter.entityTypes?.has(String(entity.entity_type || '')) || false);
    return ids.has(String(asset.id || ''));
}
function assetInboxUnreadCount(){
    return Math.max(0, Number(inboxSettings?.unread_count || 0));
}
function assetInboxItemsSignature(){
    return inboxItems.map(item => `${item.id}|${item.modified_at}|${item.size_bytes}`).join(',');
}
function renderRegistryFilterChips(){
    const tags = new Map((registryFacets.tags || []).map(tag => [tag.id, tag]));
    const chips = [];
    if(registryProjectFilterId && activeTab !== 'projects' && registryProjectFilterId !== '__all__'){
        const proj = projects.find(item => item.id === registryProjectFilterId);
        chips.push(`<button type="button" data-registry-clear="project">项目：${escapeHtml(proj?.name || registryProjectFilterId)} <i data-lucide="x"></i></button>`);
    }
    if(registryStatCategory) chips.push(`<button type="button" data-registry-clear="category">统计：${escapeHtml(registryCategoryLabel(registryStatCategory))} <i data-lucide="x"></i></button>`);
    if(registryRecentDays) chips.push(`<button type="button" data-registry-clear="recent">最近 ${registryRecentDays} 天 <i data-lucide="x"></i></button>`);
    if(registryKind) chips.push(`<button type="button" data-registry-clear="kind">类型：${escapeHtml(registryKindLabel(registryKind))} <i data-lucide="x"></i></button>`);
    if(registryCollectionId){
        const value = (registryFacets.collections || []).find(item => item.id === registryCollectionId);
        chips.push(`<button type="button" data-registry-clear="collection">集合：${escapeHtml(value?.name || '')} <i data-lucide="x"></i></button>`);
    }
    if(registryRootId){
        const value = (registryFacets.roots || []).find(item => item.id === registryRootId);
        chips.push(`<button type="button" data-registry-clear="root">来源：${escapeHtml(value?.name || '')} <i data-lucide="x"></i></button>`);
    }

    if(registryNavFolderActive()) chips.push(`<button type="button" data-asset-rack-clear-folder>目录：${escapeHtml(registryNavFolderLabel())} <i data-lucide="x"></i></button>`);
    registryIncludeTags.forEach(id => chips.push(`<button type="button" class="include" data-registry-remove-tag="${escapeAttr(id)}">包含：${escapeHtml(tags.get(id)?.name || id)} <i data-lucide="x"></i></button>`));
    registryExcludeTags.forEach(id => chips.push(`<button type="button" class="exclude" data-registry-remove-tag="${escapeAttr(id)}">排除：${escapeHtml(tags.get(id)?.name || id)} <i data-lucide="x"></i></button>`));
    return chips.length ? `<div class="registry-filter-chips">${chips.join('')}<button type="button" data-registry-clear="all">清空筛选</button></div>` : '';
}
function registryCardFormatLabel(item={}){
    const isLut = String(item.kind || item.media_type || item.type || '').toLowerCase() === 'lut'
        || registryAssetExtension(item).toLowerCase() === 'cube';
    const format = isLut ? 'LUT' : (registryAssetExtension(item).toUpperCase() || 'FILE');
    return format;
}
function assetRackAutomaticDirectories(items=[]){
    // 自动归档聚合了多个根目录，登记目录需要逐根合并（同路径去重）后才能参与建树
    const seenRoots = new Set();
    const directories = [];
    items.forEach(item => {
        const id = String(item.storage_root_id || '');
        if(!id || seenRoots.has(id)) return;
        seenRoots.add(id);
        (registryRootFolders.get(id) || []).forEach(folder => {
            const path = String(folder?.path || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
            if(path) directories.push(path);
        });
    });
    return directories;
}
function assetRackAutomaticItems(board=assetRackBoard()){
    // 「自动归档」= 池内但未在看板来源中显式登记的素材，与 assetRackBoardRoots 的计数口径保持一致
    if(!board) return [];
    const knownSources = new Set([
        ...(board.sources || []).map(source => String(source.id || '')),
        ...(board.excludedSourceIds || []).map(String),
    ]);
    return assetRackBoardPool(board).filter(item => !knownSources.has(String(item.storage_root_id || '')));
}
function assetRackDiskDirectories(rootId, relPath=''){

    // 逐层懒加载靠展开节点的 toggleAssetRackFolder 触发，这里只负责合并已有缓存。
    const id = String(rootId || '');
    if(!id) return [];
    const merged = [];
    const walk = prefix => {
        (registryDiskFolderCache.get(`${id}::${prefix}`) || []).forEach(entry => {
            const rel = String(entry?.rel || '');
            if(!rel || merged.includes(rel)) return;
            merged.push(rel);
            walk(rel);
        });
    };
    walk(relPath);
    return merged;
}
function assetTreeRootsList(){
    // 根目录清单沿用 facets 口径（含离线来源），排除系统预置的历史占位根（视频库素材/图片库素材）
    return assetRackRoots().filter(root => {
        const id = String(root?.id || '').toLowerCase();
        const name = String(root?.name || '').trim();
        return id !== 'video' && id !== 'image' && name !== '视频库素材' && name !== '图片库素材';
    });
}
function assetOrganizeTargetFromKey(key){
    if(!assetOrganizeIsMineTree()) return null;
    const value = String(key || '');
    if(!value.startsWith('mine:root:')) return null;
    const body = value.slice('mine:root:'.length);
    const separator = body.indexOf('::');
    const rootId = separator > 0 ? body.slice(0, separator) : body;
    const rootFacet = (typeof registryFacets !== 'undefined' ? registryFacets.roots : []).find(root => [root.id, ...(root.aliases || [])].map(String).includes(rootId));
    const lowerRoot = String(rootId || '').toLowerCase();
    if(lowerRoot === 'video' || lowerRoot === 'image') return null;
    const rawPath = separator > 0 ? body.slice(separator + 2) : '';
    if(!assetOrganizeWritableRoot(rootId)) return null;
    const path = rawPath === '__root__' ? '' : rawPath;
    const target = {key:value, rootId, path, isRoot:!path};
    if(rootFacet){
        target.id = String(rootFacet.id || rootId);
        target.aliases = Array.isArray(rootFacet.aliases) ? rootFacet.aliases : [];
    }
    return target;
}
function assetOrganizeAbsPath(rootId, relPath=''){
    const base = String(assetRackRootDiskPath(rootId) || '').replace(/\\/g, '/').replace(/\/+$/g, '');
    if(!base) return '';
    const rel = String(relPath || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
    return rel ? `${base}/${rel}` : base;
}
function resolveRegistryStructureMemberAsset(loaded, memberAsset, id){
    const snapshot = memberAsset && typeof memberAsset === 'object' && !memberAsset.__synthetic_placeholder ? memberAsset : null;
    if(!loaded && !snapshot) return null;
    if(loaded && !snapshot) return normalizeRegistryAsset({...loaded, id, asset_id:id});
    if(!loaded && snapshot) return normalizeRegistryAsset({...snapshot, id, asset_id:id});
    const merged = {...loaded, ...snapshot, id, asset_id:id};
    const snapSize = Number(snapshot.size_bytes ?? snapshot.size ?? 0);
    const loadedSize = Number(loaded.size_bytes ?? loaded.size ?? 0);
    if(!(Number.isFinite(snapSize) && snapSize > 0) && Number.isFinite(loadedSize) && loadedSize > 0){
        merged.size = loadedSize;
        if(loaded.size_bytes !== undefined) merged.size_bytes = loaded.size_bytes;
    }
    return normalizeRegistryAsset(merged);
}
function registrySourcePrefixInfoFor(rootId=''){
    // 返回 {kind:'exact', segments:[...]}（允许根可解析，剥整段序列）
    //    或 {kind:'names', candidates:[...]}（证据不足，只按来源目录名/显示名剥一层）。
    const id = String(rootId || '');
    if(!id || id === '__automatic__') return {kind:'exact', segments:[]};
    const cached = registrySourcePrefixCache.get(id);
    if(cached) return cached;
    const sourcePath = String(assetRackRootDiskPath(id) || '').replace(/\\/g, '/').replace(/\/+$/g, '').toLowerCase();
    const allowedRoots = (typeof allowedRootSettingsState === 'object' && Array.isArray(allowedRootSettingsState?.roots)) ? allowedRootSettingsState.roots : [];
    if(sourcePath && allowedRoots.length){
        let best = '';
        allowedRoots.forEach(root => {
            const rootPath = String(root?.path || '').replace(/\\/g, '/').replace(/\/+$/g, '').toLowerCase();
            if(!rootPath) return;
            if(sourcePath === rootPath && best === '') best = '';
            else if(sourcePath.startsWith(`${rootPath}/`) && rootPath.length > best.length) best = rootPath;
        });
        const segments = best ? sourcePath.slice(best.length + 1).split('/').filter(Boolean) : [];
        const info = {kind:'exact', segments};
        registrySourcePrefixCache.set(id, info);
        return info;
    }
    // 允许根清单还没加载（或来源没有磁盘路径）：不缓存，等设置/ facets 就绪后自然变准。
    const facet = (registryFacets.roots || []).find(item => String(item.id || '') === id);
    const board = assetRackBoard();
    const source = (board?.sources || []).find(item => String(item.id || '') === id);
    const candidates = [...new Set([
        sourcePath.split('/').pop() || '',
        String(source?.name || facet?.name || '').trim().toLowerCase(),
    ].filter(Boolean))];
    return {kind:'names', candidates};
}
function registryStructureMemberAsset(structure, assetId){
    const id = String(assetId || '').trim();
    const member = (structure?.members || []).find(value => value.asset_id === id);
    if(!member) return null;
    const loaded = registryAssets.find(item => String(item.id || '') === id) || null;
    // `member.asset` comes from asset-structures and carries the server-side
    // availability state; synthetic empty placeholders must never override real loaded records.
    return resolveRegistryStructureMemberAsset(loaded, member.asset, id);
}
function assetRackDiskDirectoriesForItems(items=[]){
    // 聚合（自动归档）视角：合并池内各素材根已缓存的磁盘目录
    const merged = [];
    new Set(items.map(item => String(item.storage_root_id || '')).filter(Boolean)).forEach(id => {
        assetRackDiskDirectories(id).forEach(rel => { if(!merged.includes(rel)) merged.push(rel); });
    });
    return merged;
}
function folderHiddenStatesForKey(rootId, relPath='', parentHidden=false, facetHidden=false){
    const normKey = raw => String(raw || '').replace(/\\/g, '/').replace(/\/+$/g, '').toLowerCase();
    const settingsObj = typeof storageSettingsState !== 'undefined' ? storageSettingsState : null;
    const hiddenKeys = (Array.isArray(settingsObj?.hiddenAssetRootKeys) ? settingsObj.hiddenAssetRootKeys : [])
        .map(normKey)
        .filter(Boolean);
    const cleanRel = String(relPath || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
    const abs = typeof assetOrganizeAbsPath === 'function' ? assetOrganizeAbsPath(rootId, cleanRel) : '';
    const selfKey = abs ? normKey(abs) : '';
    const selfHidden = Boolean(
        (selfKey && hiddenKeys.includes(selfKey)) ||
        (!cleanRel && !hiddenKeys.length && facetHidden)
    );
    const inheritedHidden = Boolean(parentHidden) || Boolean(
        selfKey && hiddenKeys.some(hk => hk !== selfKey && selfKey.startsWith(`${hk}/`))
    );
    return {
        selfHidden,
        inheritedHidden,
        assetsHidden: Boolean(selfHidden || inheritedHidden),
    };
}
function registryStripSourcePrefix(rootId='', folderPath=''){
    const clean = String(folderPath || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
    if(!clean) return '';
    const parts = clean.split('/');
    const lowered = parts.map(part => part.toLowerCase());
    const info = registrySourcePrefixInfoFor(String(rootId || ''));
    if(info.kind === 'exact'){
        const segments = info.segments.map(segment => segment.toLowerCase());
        if(segments.length && segments.length <= parts.length && segments.every((segment, index) => lowered[index] === segment)){
            return parts.slice(segments.length).join('/');
        }
        return clean;
    }
    // names：只剥一层，误剥面收窄到「来源下存在与来源同名子目录」的罕见布局；
    // 原口径本来就无法与树对齐，剥错一层好过整棵树失配。
    if(info.candidates.includes(lowered[0])) return parts.slice(1).join('/');
    return clean;
}
function assetOrganizeVisibilityTargetFromKey(key){
    if(!assetOrganizeIsMineTree()) return null;
    const value = String(key || '');
    if(!value.startsWith('mine:root:')) return null;
    const body = value.slice('mine:root:'.length);
    const sepIndex = body.indexOf('::');
    const rootId = sepIndex > 0 ? body.slice(0, sepIndex) : body;
    const relPath = sepIndex > 0 ? body.slice(sepIndex + 2).replace(/\\/g, '/').replace(/^\/+|\/+$/g, '') : '';
    if(!rootId || (sepIndex > 0 && !relPath)) return null;
    const rootFacet = (registryFacets.roots || []).find(root =>
        [root.id, ...(root.aliases || [])].map(String).includes(rootId));
    if(!rootFacet) return null;
    const lowerRoot = rootId.toLowerCase();
    if(lowerRoot === 'video' || lowerRoot === 'image') return null;
    const {selfHidden, inheritedHidden, assetsHidden} = folderHiddenStatesForKey(
        rootId,
        relPath,
        false,
        Boolean(rootFacet.assets_hidden),
    );
    return {
        key:value,
        id:String(rootFacet.id || rootId),
        rootId,
        path:relPath,
        aliases:Array.isArray(rootFacet.aliases) ? rootFacet.aliases.map(String) : [],
        name:relPath ? (relPath.split('/').pop() || relPath) : String(rootFacet.name || rootId),
        isRoot:!relPath,
        self_hidden:selfHidden,
        inherited_hidden:inheritedHidden,
        assets_hidden:assetsHidden,
    };
}

export { activeWorkflowLibrary, assetCountForLibrary, assetInboxItemsSignature, assetInboxUnreadCount };
export { assetLibraryForItemId, assetOrganizeAbsPath, assetOrganizeTargetFromKey };
export { assetOrganizeVisibilityTargetFromKey, assetRackAutomaticDirectories, assetRackAutomaticItems };
export { assetRackDiskDirectories, assetRackDiskDirectoriesForItems, assetTreeRootsList, findAssetItem };
export { findWorkflowItem, folderHiddenStatesForKey, lutPreviewIsAsset, normalizeRegistryAssetStructure };
export { registryCardFormatLabel, registryDirectoryScopeSignature, registryProjectEntityMatches };
export { registrySourcePrefixInfoFor, registryStripSourcePrefix, registryStructureMemberAsset };
export { renderRegistryFilterChips, workflowCategories };
