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

import {formatFileSize} from './formatters.js';
import {detailMediaCanvasExpandedObjectIds, detailMediaCanvasItems, detailMediaCanvasSelectionOrder, registryCoverflowSourceMediaKind, renderDetailUnsupportedCardHtml} from './detail-drawer.js';
import {gwCall} from './domain-gate.js';
import {canRunShotVectorJob} from './registry-filters-board.js';
import {registrySourceLabel, registryVisibleAssetList} from './registry-filters-folder.js';
import {assetInboxUnreadCount, folderHiddenStatesForKey, registryProjectEntityMatches, registryStructureMemberAsset} from './registry-filters-structure.js';
import {registryAssetTypeLabel, syncRegistryScrollTopButton} from './registry-filters.js';
import {detailMediaCanvasPersistId, detailViewerItem, detailViewerUrl, isRegistryStructureActiveAsset, registryAssetTypeIcon, registryGroupStructureMembers, registryStructureAssetType, registryStructureTypeDisplayName} from './registry-grid-folder.js';
import {assetOrganizeLeafName, assetPreviewUrl, registryGroupStructureProjection, registryVersionStructureProjection} from './registry-grid-group.js';
import {closeRegistryVersionStructureRemoveDialog, ensureQin792PreviewStyles} from './registry-grid-structure.js';
import {assetFileExtension, assetTreeExpanded, escapeAttr, escapeHtml} from './registry-helpers.js';
import {registryBoardCustomGroups} from './registry-selection.js';
import {root} from './registry-session.js';
import {detailViewerState, registryAssets, registryStatus, registryTotal, registryTotalKnown} from './registry-state-group.js';
import {activeTab, registryAssetStructures, registryFacets, registryPageHasMore, registryStructureRemoveState} from './registry-state-structure.js';
import {registryGroupMode, registryLoading} from './registry-state.js';
import {assetTreeGlobalRootsList, gwAssetTreeEntryKey} from './registry-tree-folder.js';
import {assetRackGlobalFolderTree, registryAssetFolderLabel, registryNavFolderMatches, serializeAssetRackFolderNode} from './registry-tree-group.js';
import {assetOrganizeWritableRoot, assetRackRootDiskPath, assetRackRoots} from './registry-tree.js';

function registryCoverflowAsset(item={}){
    const id = String(item?.id || item?.asset_id || '').trim();
    if(!id) return null;
    const mediaKind = registryCoverflowSourceMediaKind('registry', item);
    if(!mediaKind) return null;
    const fallback = `/api/asset-registry/assets/${encodeURIComponent(id)}/media`;
    // Coverflow's center media is always the canonical source asset. Image
    // edit versions remain available to the editor, but must never replace
    // the original in this browsing surface.
    const explicitOriginal = item.original_url || item.originalUrl || item.media_url || item.mediaUrl || item.mediaSrc || item.media_src;
    const url = String(explicitOriginal || (item.is_remote ? item.public_url || item.url : item.public_url) || fallback).trim();
    if(!url) return null;
    const preview = assetPreviewUrl(url, 512, item) || url;
    return {
        ...item,
        id,
        kind:mediaKind,
        mediaKind,
        url,
        public_url:url,
        mediaSrc:url,
        backdropSrc:preview,
        // The bounded derivative is only for the carousel's backdrop and
        // compact mode. Fullscreen display consumes mediaSrc.
        src:preview,
        previewUrl:preview,
        preview_url:preview,
        thumbnail_url:preview,
    };
}
function registryCoverflowSourceIsVisual(source, item={}){
    return Boolean(registryCoverflowSourceMediaKind(source, item));
}
function detailMediaCanvasSelectedCoverflowAssets(){
    const source = detailViewerState.source || 'registry';
    const selectedIds = new Set(detailMediaCanvasExpandedObjectIds(detailMediaCanvasSelectionOrder()));
    const seen = new Set();
    return detailMediaCanvasItems().filter(item => selectedIds.has(String(item.id || ''))).map(item => {
        const id = String(detailMediaCanvasPersistId(item,source) || item.id || '').trim();
        const mediaKind = registryCoverflowSourceMediaKind(source,item);
        const rawUrl = String(detailViewerUrl(source,item) || item.public_url || item.url || item.mediaSrc || '').trim();
        if(!id || !mediaKind || !rawUrl || seen.has(id)) return null;
        seen.add(id);
        const preview = assetPreviewUrl(rawUrl,512,item) || rawUrl;
        return {...item,id,asset_id:id,kind:mediaKind,mediaKind,url:rawUrl,public_url:rawUrl,mediaSrc:rawUrl,backdropSrc:preview,src:preview,previewUrl:preview,preview_url:preview,thumbnail_url:preview};
    }).filter(Boolean);
}
function registryGroupedSections(items=[], board=null){
    const values = Array.isArray(items) ? items : [];
    if(registryGroupMode === 'none') return [{id:'all', name:'', items:values}];
    if(registryGroupMode === 'custom'){
        const groups = registryBoardCustomGroups(board);
        const assigned = new Set();
        const sections = groups.map(group => {
            const ids = new Set(group.assetIds || []);
            const members = values.filter(item => ids.has(item.id) || ids.has(item.structure_current_asset_id));
            members.forEach(item => assigned.add(item.id));
            return {id:group.id, name:group.name, icon:'bookmark', items:members};
        }).filter(section => section.items.length);
        const rest = values.filter(item => !assigned.has(item.id));
        if(rest.length) sections.push({id:'ungrouped', name:'未分组', icon:'inbox', items:rest});
        return sections.length ? sections : [{id:'ungrouped', name:'未分组', icon:'inbox', items:values}];
    }
    const groups = new Map();
    values.forEach(item => {
        const id = registryGroupMode === 'source' ? String(item.storage_root_id || '__automatic__') : registryAssetFolderLabel(item);
        const name = registryGroupMode === 'source' ? registrySourceLabel(item, board) : id;
        if(!groups.has(id)) groups.set(id, {id, name, icon:registryGroupMode === 'source' ? 'database' : 'folder', items:[]});
        groups.get(id).items.push(item);
    });
    return [...groups.values()].sort((a,b) => String(a.name).localeCompare(String(b.name), 'zh-Hans-CN', {numeric:true, sensitivity:'base'}));
}
function registryVisibleAssets(){

    return registryVisibleAssetList(registryAssets).filter(registryNavFolderMatches).filter(registryProjectEntityMatches);
}
function gwAssetTreeSnapshot(){
    const globalRoots = assetTreeGlobalRootsList();

    const roots = globalRoots.map(root => {
        const key = `mine:root:${root.id}`;
        const expanded = assetTreeExpanded.has(key);
        const tree = expanded ? assetRackGlobalFolderTree(root.id) : [];

        const facetRoot = (registryFacets.roots || []).find(r => (
            String(r.id || '') === root.id || (Array.isArray(root.aliases) && root.aliases.includes(String(r.id || '')))
        )) || ((typeof registryStatus !== 'undefined' && Array.isArray(registryStatus?.overview?.roots))
            ? registryStatus.overview.roots.find(r => (
                String(r.id || '') === root.id || (Array.isArray(root.aliases) && root.aliases.includes(String(r.id || '')))
            ))
            : null);
        const hasFacet = Boolean(facetRoot && facetRoot.count != null);
        const count = hasFacet ? Number(facetRoot.count) : (root.count != null ? Number(root.count) : '');
        const loading = !hasFacet && root.count == null;
        const offline = String(root.availability || '').toLowerCase() === 'offline' || String(facetRoot?.availability || '').toLowerCase() === 'offline';
        const facetHidden = Boolean(facetRoot?.assets_hidden || root.assets_hidden);
        const {selfHidden, inheritedHidden, assetsHidden} = typeof folderHiddenStatesForKey === 'function'
            ? folderHiddenStatesForKey(root.id, '', false, facetHidden)
            : {selfHidden: facetHidden, inheritedHidden: false, assetsHidden: facetHidden};

        const resolvedPath = assetRackRootDiskPath(root.id);
        return {
            id: String(root.id || ''),
            rootId: String(root.id || ''),
            aliases: Array.isArray(root.aliases) ? root.aliases.map(String) : [],
            path: resolvedPath,
            isRoot: true,
            name: root.name,
            icon: 'hard-drive',
            count,
            loading,
            offline,
            self_hidden: selfHidden,
            inherited_hidden: inheritedHidden,
            assets_hidden: assetsHidden,
            key,
            writable: assetOrganizeWritableRoot(root.id),
            expanded,
            hasChildren: true,
            draggable: assetOrganizeWritableRoot(root.id),
            children: expanded ? tree.map(node => serializeAssetRackFolderNode(root.id, node, 1, assetsHidden)) : [],
        };
    });

    return {
        inbox_badge: assetInboxUnreadCount(),
        boards: [],
        roots,
        selected_key: gwAssetTreeEntryKey(),
    };
}
function assetOrganizeFolderLabel(target){
    if(!target) return '';
    if(target.isRoot){
        return assetRackRoots().find(root => String(root.id || '') === target.rootId)?.name || '资源文件夹';
    }
    return assetOrganizeLeafName(target.path) || '文件夹';
}
function areRegistryStructureSameTypeAssets(items=[]){
    if(!Array.isArray(items) || items.length < 2) return false;
    const firstType = registryStructureAssetType(items[0]);
    if(!firstType) return false;
    return items.every(item => isRegistryStructureActiveAsset(item) && registryStructureAssetType(item) === firstType);
}
function hydrateDetailUnsupportedPreview(){
    ensureQin792PreviewStyles();
    if(typeof document === 'undefined') return;
    const overlay = document.querySelector('.asset-detail-viewer.asset-detail-type-unsupported');
    if(overlay){
        const fallback = overlay.querySelector('.asset-detail-thumbnail-fallback');
        if(fallback && !fallback.querySelector('[data-detail-unsupported-card]')){
            const item = detailViewerState.items?.[detailViewerState.index]
                || (typeof detailViewerItem === 'function' ? detailViewerItem(detailViewerState.source, detailViewerState.id) : null)
                || {};
            fallback.innerHTML = renderDetailUnsupportedCardHtml(detailViewerState.source, item);
        }
    }
    if(document.querySelector('.asset-detail-viewer [data-detail-media-original-src]')){
        queueMicrotask(() => { gwCall('media-canvas', 'hydrateDetailMediaCanvasProgressive'); });
    }
}
function refreshIcons(){ if(typeof hydrateDetailUnsupportedPreview === 'function') hydrateDetailUnsupportedPreview(); if(window.lucide) lucide.createIcons(); }
function registryStructureIsRenderable(structure){
    if(!Boolean(structure?.id) || !['version','group'].includes(structure.structure_type)
        || !Array.isArray(structure.members) || structure.members.length < 2) return false;
    return areRegistryStructureSameTypeAssets(structure.members.map(member => registryStructureMemberAsset(structure, member.asset_id)));
}
function registryCoverflowImageCandidate(item={}){
    return registryCoverflowSourceIsVisual('registry', item);
}
function syncRegistryVaultFooter(){
    if(activeTab !== 'registry') return; syncRegistryScrollTopButton();
    const footer = root.querySelector('.registry-vault-footer');
    const spans = Array.from(footer?.querySelectorAll('span') || []);
    if(spans.length < 3) return;
    const total = spans[0].querySelector('strong');
    if(total) total.textContent = registryTotalKnown ? Number(registryTotal || 0).toLocaleString('zh-CN') : '统计中';
    spans[1].textContent = registryLoading ? '正在读取' : `已加载${registryPageHasMore ? '' : '全部'} ${registryAssets.length} 项`;
    spans[2].hidden = registryPageHasMore; spans[2].textContent = registryPageHasMore ? '' : `当前显示 ${registryVisibleAssets().length} 项`;
}
function renderAssetOrganizeMenu(target){
    const label = assetOrganizeFolderLabel(target);
    const canManageRoot = canRunShotVectorJob(target.key);
    const rootActions = canManageRoot ? `<button type="button" role="menuitem" data-asset-organize-shot-vectors disabled title="正在检查本地视觉模型与索引状态"><i data-lucide="scan-search"></i><span>补跑视觉向量（图片+镜头）</span></button>
        <button type="button" role="menuitem" data-asset-organize-content-labels title="使用已配置的 VLM 视觉模型为该资源根内的图片/视频批量生成中文内容标签"><i data-lucide="sparkles"></i><span>VLM 图片自动打标</span></button>
        <button type="button" role="menuitem" data-asset-organize-remove-root><i data-lucide="folder-minus"></i><span>移出资源库</span></button>
        <button type="button" role="menuitem" class="is-danger" data-asset-organize-purge-root><i data-lucide="trash-2"></i><span>清除索引</span></button>` : '';
    return `<div class="asset-organize-menu" id="assetOrganizeMenu" role="menu" aria-label="文件夹整理">
        <div class="asset-organize-menu-title"><i data-lucide="folder"></i><span title="${escapeAttr(label)}">${escapeHtml(label)}</span></div>
        <button type="button" role="menuitem" data-asset-organize-new><i data-lucide="folder-plus"></i><span>新建子文件夹</span></button>
        <button type="button" role="menuitem" data-asset-organize-rename ${target.isRoot ? 'disabled' : ''}><i data-lucide="pencil"></i><span>重命名</span></button>
        <button type="button" role="menuitem" data-asset-organize-open><i data-lucide="folder-open"></i><span>在系统中打开</span></button>
        <button type="button" role="menuitem" class="is-danger" data-asset-organize-delete ${target.isRoot ? 'disabled' : ''}><i data-lucide="trash-2"></i><span>删除（进回收站）</span></button>
        ${rootActions}
    </div>`;
}
function registryStructureCoverflowAsset(item={}){
    const visual = registryCoverflowAsset(item);
    if(visual) return visual;
    const id = String(item?.id || item?.asset_id || '').trim();
    if(!id) return null;
    const visualType = registryStructureAssetType(item) || 'other';
    const fallback = `/api/asset-registry/assets/${encodeURIComponent(id)}/media`;
    const explicitOriginal = item.original_url || item.originalUrl || item.media_url || item.mediaUrl || item.mediaSrc || item.media_src;
    const url = String(explicitOriginal || (item.is_remote ? item.public_url || item.url : item.public_url) || item.url || fallback).trim();
    const rawSize = Number(item.size_bytes ?? item.size ?? 0);
    return {
        ...item,
        id,
        kind:visualType,
        mediaKind:visualType,
        visualType,
        allowNonVisual:true,
        typeLabel:typeof registryAssetTypeLabel === 'function' ? registryAssetTypeLabel(item) : registryStructureTypeDisplayName(item),
        fileExt:typeof assetFileExtension === 'function' ? assetFileExtension(item).toUpperCase() : '',
        iconName:typeof registryAssetTypeIcon === 'function' ? registryAssetTypeIcon(item) : 'file',
        sizeLabel:Number.isFinite(rawSize) && rawSize > 0 && typeof formatFileSize === 'function' ? formatFileSize(rawSize) : '',
        url,
        public_url:url,
        mediaSrc:url,
        backdropSrc:'',
        src:'',
        previewUrl:'',
        preview_url:'',
        thumbnail_url:'',
    };
}
function showAssetFailure(title,error){
    document.querySelector('[data-asset-error-dialog]')?.remove();
    const detail=String(error?.stack || error?.message || error || '未知错误').slice(0,8000);
    const overlay=document.createElement('div');
    overlay.className='asset-operation-error-overlay';
    overlay.dataset.assetErrorDialog='';
    overlay.innerHTML=`<section data-floating-content role="alertdialog" aria-modal="true" aria-label="${escapeAttr(title)}"><header><i data-lucide="triangle-alert"></i><div><strong>${escapeHtml(title)}</strong><span>后台返回的失败原因与前端调用日志</span></div></header><pre>${escapeHtml(detail)}</pre><footer><button class="hw-btn" type="button" data-asset-error-close>关闭日志</button></footer></section>`;
    document.body.appendChild(overlay);
    gwCall('preview', 'markAssetFloatingSurface', overlay, {surface:'asset-operation-error', content:'[role="alertdialog"]', close:() => overlay.remove()});
    refreshIcons();
}
function registryVersionStructuresForItems(items=[]){
    const visibleIds = new Set(items.map(item => String(item?.id || '')).filter(Boolean));
    return [...registryAssetStructures.values()]
        .filter(structure => structure.structure_type === 'version')
        .filter(registryStructureIsRenderable)
        .filter(structure => structure.members.some(member => visibleIds.has(member.asset_id)))
        .sort((left,right) => String(right.updated_at || '').localeCompare(String(left.updated_at || '')) || left.id.localeCompare(right.id));
}
function registryGroupStructuresForItems(items=[]){
    const visibleIds = new Set(items.map(item => String(item?.id || '')).filter(Boolean));
    return [...registryAssetStructures.values()]
        .filter(structure => structure.structure_type === 'group')
        .filter(registryStructureIsRenderable)
        .filter(structure => structure.members.some(member => visibleIds.has(member.asset_id)))
        .sort((left,right) => String(right.updated_at || '').localeCompare(String(left.updated_at || '')) || left.id.localeCompare(right.id));
}
function registryCoverflowAssetsForItems(items=[]){
    const seen = new Set();
    return (Array.isArray(items) ? items : []).filter(item => Boolean(item?.allowNonVisual) || registryCoverflowImageCandidate(item))
        .map(item => (item?.allowNonVisual ? registryStructureCoverflowAsset(item) : registryCoverflowAsset(item))).filter(item => {
        if(!item || seen.has(item.id)) return false;
        seen.add(item.id);
        return true;
    });
}
function registryStructureCoverflowAssets(structure){
    return registryGroupStructureMembers(structure)
        .map(value => registryStructureCoverflowAsset(value.asset))
        .filter(Boolean);
}
function renderRegistryVersionStructureRemoveDialog(){
    let overlay = document.getElementById('registryStructureRemoveOverlay');
    if(!registryStructureRemoveState.open){ overlay?.remove(); return; }
    const structure = registryAssetStructures.get(registryStructureRemoveState.structureId);
    if(!structure || !['version','group'].includes(structure.structure_type)){
        closeRegistryVersionStructureRemoveDialog(true);
        return;
    }
    const current = registryStructureMemberAsset(structure, structure.current_asset_id)
        || registryGroupStructureMembers(structure)[0]?.asset;
    if(!overlay){
        overlay = document.createElement('div');
        overlay.id = 'registryStructureRemoveOverlay';
        overlay.className = 'storage-settings-overlay registry-structure-remove-overlay';
        document.body.appendChild(overlay);
    }
    const busy = registryStructureRemoveState.busy;
    const isGroup = structure.structure_type === 'group';
    const title = isGroup ? '解组？' : '解除版本结构？';
    const actionLabel = isGroup ? '解组' : '解除结构';
    const body = isGroup
        ? '解组后将恢复组内素材的独立展示，不会删除文件、素材来源或素材版本。'
        : '解除后将恢复全部原始素材的独立展示，不会删除文件、素材来源或素材版本。';
    overlay.innerHTML = `<section class="registry-structure-remove-dialog" data-registry-structure-remove-type="${escapeAttr(structure.structure_type)}" data-floating-content role="dialog" aria-modal="true" aria-labelledby="registryStructureRemoveTitle">
        <header><span><i data-lucide="${isGroup ? 'ungroup' : 'unlink'}"></i></span><div><strong id="registryStructureRemoveTitle">${title}</strong><small>${escapeHtml(current?.name || (isGroup ? '当前素材组' : '当前最终版本'))}，共 ${structure.members.length} 项素材</small></div><button type="button" data-registry-structure-remove-dialog-close aria-label="关闭" ${busy ? 'disabled' : ''}><i data-lucide="x"></i></button></header>
        <div class="registry-structure-remove-body"><p>${body}</p>${registryStructureRemoveState.error ? `<div class="registry-structure-remove-error" role="alert">${escapeHtml(registryStructureRemoveState.error)}</div>` : ''}</div>
        <footer><button class="hw-btn" type="button" data-registry-structure-remove-dialog-close ${busy ? 'disabled' : ''}>取消</button><button class="hw-btn hw-btn-danger registry-structure-remove-confirm" type="button" data-registry-structure-remove-confirm ${busy ? 'disabled' : ''}><i data-lucide="${busy ? 'loader-2' : (isGroup ? 'ungroup' : 'unlink')}"></i><span>${busy ? '正在解除…' : actionLabel}</span></button></footer>
    </section>`;
    gwCall('preview', 'markAssetFloatingSurface', overlay, {
        surface:'asset-registry-version-structure-remove',
        content:'.registry-structure-remove-dialog',
        close:closeRegistryVersionStructureRemoveDialog,
        trigger:registryStructureRemoveState.trigger,
    });
    refreshIcons();
}
function registryProjectedAssetItems(items=[]){
    const structures = [...registryVersionStructuresForItems(items), ...registryGroupStructuresForItems(items)];
    if(!structures.length) return items;
    const structuresByMemberId = new Map();
    structures.forEach(structure => structure.members.forEach(member => {
        if(!structuresByMemberId.has(member.asset_id)) structuresByMemberId.set(member.asset_id, []);
        structuresByMemberId.get(member.asset_id).push(structure);
    }));
    const emitted = new Set();
    const consumed = new Set();
    const result = [];
    items.forEach(item => {
        const assetId = String(item?.id || '');
        if(!assetId || consumed.has(assetId)) return;
        const structure = (structuresByMemberId.get(assetId) || []).find(value => !emitted.has(value.id));
        if(!structure){
            result.push(item);
            return;
        }
        const projection = structure.structure_type === 'group'
            ? registryGroupStructureProjection(structure)
            : registryVersionStructureProjection(structure);
        if(projection) result.push(projection);
        emitted.add(structure.id);
        structure.members.forEach(member => consumed.add(member.asset_id));
    });
    return result;
}

export { areRegistryStructureSameTypeAssets, assetOrganizeFolderLabel, detailMediaCanvasSelectedCoverflowAssets };
export { gwAssetTreeSnapshot, refreshIcons, registryCoverflowAssetsForItems, registryCoverflowSourceIsVisual };
export { registryGroupedSections, registryProjectedAssetItems, registryStructureCoverflowAsset };
export { registryStructureCoverflowAssets, registryStructureIsRenderable, registryVisibleAssets };
export { renderAssetOrganizeMenu, renderRegistryVersionStructureRemoveDialog, showAssetFailure };
export { syncRegistryVaultFooter };
