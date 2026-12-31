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

import apiClient from '../../core/api-client.js';
import {ASSET_REGISTRY_GROUP_COLLAPSE_KEY, REGISTRY_CARD_SIZE, REGISTRY_PAGE_SIZE, REGISTRY_SELECT_OPTIONS} from './registry-constants.js';
import {registryDynamicPageSize} from './registry-filters-folder.js';
import {registryRelatedAssetIds} from './registry-filters-group.js';
import {registrySourcePrefixInfoFor} from './registry-filters-structure.js';
import {effectiveRegistrySort, readRegistryAssetCache} from './registry-filters.js';
import {clearRegistryPreviewWarmUrls, registryBoardGroupKey, registryMasonryEntryIsMeasurable, registryMasonryScopeFor, syncRegistryDeletingCardDom, updateRegistryMasonryCards} from './registry-grid-group.js';
import {deletingAssetIds, escapeAttr, escapeHtml, registryPreviewImageCache} from './registry-helpers.js';
import {acceptRegistryStorageRevision, assetBoardById, invalidateRegistryAssetCache, readRegistrySessionPrincipal, registrySessionPrincipal, registrySessionStorageRevisionReady, root} from './registry-session.js';
import {registryAssets, registryDetail, registryKind, registryNavFolder, registryProjectFilterId, registryRecentDays, registryRequestSeq, registryRootId, registryStatCategory, selectedRegistryAssetId, setRegistryProjectFilterId} from './registry-state-group.js';
import {activeTab, assetManageMode, boardFolderSelection, boardSourceSelection, canvasAssetManageMode, localManageMode, localUploadManageMode, managedSelectionPointerGuard, projects, promptManageMode, registryAspect, registryCollectionId, registryPageHasMore, registryQuery, registrySessionSuspended, registrySimple, registrySort, registrySortManualForQuery, workflowManageMode} from './registry-state-structure.js';
import {projectDirectoryTemplateManagerState, registryCardSize, registryCollapsedGroupIds, registryCustomGroups, registryExcludeTags, registryGroupMode, registryIncludeTags, registryLayout, registryMasonryObserver, registryMasonryScheduleRevision, setRegistryCollapsedGroupIds, setRegistryMasonryObserver, setRegistryMasonryPreparedFolderScope, setRegistryMasonryScheduleRevision} from './registry-state.js';

async function copyTextToClipboard(text){
    const value = String(text || '');
    if(!value) return false;
    try {
        if(navigator.clipboard?.writeText){ await navigator.clipboard.writeText(value); return true; }
    } catch(_) {}
    try {
        const ta = document.createElement('textarea');
        ta.value = value;
        ta.setAttribute('readonly', '');
        ta.style.position = 'fixed';
        ta.style.left = '-9999px';
        ta.style.top = '0';
        document.body.appendChild(ta);
        ta.focus();
        ta.select();
        const ok = document.execCommand('copy');
        ta.remove();
        return ok;
    } catch(_) { return false; }
}
function trapProjectDirectoryTemplateManagerFocus(event){
    if(event.key !== 'Tab' || !projectDirectoryTemplateManagerState.open) return false;
    const dialog = document.querySelector('#projectDirectoryTemplateSheetOverlay [role="dialog"]');
    if(!dialog) return false;
    const focusables = [...dialog.querySelectorAll('button:not(:disabled),input:not(:disabled),select:not(:disabled),textarea:not(:disabled),[href]')]
        .filter(element => !element.hidden && element.getAttribute('aria-hidden') !== 'true');
    if(!focusables.length){ event.preventDefault(); dialog.focus(); return true; }
    const active = document.activeElement;
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    if(event.shiftKey && (active === first || !dialog.contains(active))){ event.preventDefault(); last.focus(); return true; }
    if(!event.shiftKey && (active === last || !dialog.contains(active))){ event.preventDefault(); first.focus(); return true; }
    return false;
}
function toggleSelectionSet(set, id){
    if(!id) return false;
    if(set.has(id)){
        set.delete(id);
        return false;
    }
    set.add(id);
    return true;
}
function managedSelectionTarget(target){
    if(activeTab === 'assets' && assetManageMode){
        const check = target.closest?.('[data-asset-check]');
        const card = target.closest?.('[data-asset-card]');
        const id = check?.dataset.assetCheck || card?.dataset.assetCard || '';
        if(id) return {kind:'asset', id};
    }
    if(activeTab === 'local' && localUploadManageMode){
        const check = target.closest?.('[data-localup-check]');
        const card = target.closest?.('[data-localup-card]');
        const id = check?.dataset.localupCheck || card?.dataset.localupCard || '';
        if(id) return {kind:'localup', id};
    }
    if(activeTab === 'local' && localManageMode){
        const check = target.closest?.('[data-local-check]');
        const card = target.closest?.('[data-local-card]');
        const id = check?.dataset.localCheck || card?.dataset.localCard || '';
        if(id) return {kind:'local', id};
    }
    if(activeTab === 'workflows' && workflowManageMode){
        const check = target.closest?.('[data-workflow-check]');
        const card = target.closest?.('[data-workflow-card]');
        const id = check?.dataset.workflowCheck || card?.dataset.workflowCard || '';
        if(id) return {kind:'workflow', id};
    }
    if(activeTab === 'prompts' && promptManageMode){
        const check = target.closest?.('[data-prompt-check]');
        const row = target.closest?.('[data-prompt-row]');
        const id = check?.dataset.promptCheck || row?.dataset.promptRow || '';
        if(id) return {kind:'prompt', id};
    }
    if(activeTab === 'canvas-assets' && canvasAssetManageMode){
        const check = target.closest?.('[data-canvas-asset-check]');
        const card = target.closest?.('[data-canvas-asset-card]');
        const id = check?.dataset.canvasAssetCheck || card?.dataset.canvasAssetCard || '';
        if(id) return {kind:'canvasAsset', id};
    }
    return null;
}
function registrySelectedAssetMap(assetIds=[]){
    const wanted = new Set(assetIds.map(value => String(value || '').trim()).filter(Boolean));
    const found = new Map();
    registryAssets.forEach(item => {
        const id = String(item?.id || '');
        if(wanted.has(id)) found.set(id, item);
    });
    return found;
}
function registryBoardCustomGroups(board=assetBoardById(activeTab)){
    return registryCustomGroups[registryBoardGroupKey(board)] || [];
}
function selectedRegistryAsset(){
    return registryAssets.find(item => item.id === selectedRegistryAssetId) || registryDetail || null;
}
function scheduleRegistryMasonryLayout({remeasure=true}={}){
    const revision = ((__gw_new) => (setRegistryMasonryScheduleRevision(__gw_new), __gw_new))(registryMasonryScheduleRevision + 1);
    requestAnimationFrame(() => {
        if(revision !== registryMasonryScheduleRevision || registrySessionSuspended) return;
        const grids = [...root.querySelectorAll('.registry-content.registry-layout-grid .registry-grid')];
        if(!grids.length) return;
        registryMasonryObserver?.disconnect?.();
        setRegistryMasonryObserver(null);
        if(grids.some(grid => grid.classList.contains('registry-grid-virtualized'))) return;
        if(typeof ResizeObserver !== 'function'){
            // Older engines cannot measure intrinsic card height. Fall back to
            // content-sized rows so cards never overlap while remaining usable.
            grids.forEach(grid => grid.classList.add('registry-masonry-fallback'));
            return;
        }
        const observer = new ResizeObserver(entries => {
            if(registryMasonryObserver !== observer || registrySessionSuspended) return;
            const cardsByGrid = new Map();
            entries.forEach(entry => {
                const grid = registryMasonryEntryIsMeasurable(entry) ? entry.target.closest('.registry-grid') : null;
                if(!grid) return;
                entry.target.dataset.registryMasonryDirty = 'true';
                if(!cardsByGrid.has(grid)) cardsByGrid.set(grid, []);
                cardsByGrid.get(grid).push(entry.target);
            });
            cardsByGrid.forEach((cards, grid) => updateRegistryMasonryCards(cards, grid));
        });
        setRegistryMasonryObserver(observer);
        grids.forEach(grid => {
            const cards = [...(grid.children || [])].filter(el => el.classList?.contains('registry-card'));
            cards.forEach(card => {
                observer.observe(card);
            });
            if(remeasure) updateRegistryMasonryCards(cards, grid);
        });
    });
}
function setRegistryAssetDeleting(assetId='', active=true){
    const targetId = String(assetId || '');
    if(!targetId) return;
    if(active) deletingAssetIds.add(targetId);
    else deletingAssetIds.delete(targetId);
    syncRegistryDeletingCardDom(targetId, Boolean(active));
}
function clearDeletingRegistryAssets(){
    const previous = [...deletingAssetIds];
    deletingAssetIds.clear();
    previous.forEach(id => syncRegistryDeletingCardDom(id, false));
}
function registrySelectOptions(kind){
    if(kind === 'project'){
        return [
            {value:'__all__', label:'全部项目'},
            ...projects.map(p => ({value:String(p.id || ''), label:p.name || p.id}))
        ];
    }
    if(kind === 'sort'){
        return registryQuery.trim()
            ? [{value:'relevance', label:'相关性'}, ...REGISTRY_SELECT_OPTIONS.sort]
            : REGISTRY_SELECT_OPTIONS.sort;
    }
    return REGISTRY_SELECT_OPTIONS[kind] || REGISTRY_SELECT_OPTIONS.sort;
}
function registrySelectCurrentValue(kind){
    if(kind === 'project') return registryProjectFilterId || '__all__';
    return kind === 'sort' ? effectiveRegistrySort() : (registryGroupMode || 'none');
}
function closeRegistrySelectMenus(){
    root.querySelectorAll('.registry-toolbar-select.is-open').forEach(node => {
        node.classList.remove('is-open');
        node.querySelector('[data-registry-select-trigger]')?.setAttribute('aria-expanded', 'false');
        const menu = node.querySelector('.registry-select-menu');
        if(menu) menu.hidden = true;
    });
}
function prepareRegistryMasonryFolderScope(){
    setRegistryMasonryPreparedFolderScope(null);
    const content = root.querySelector('.registry-content');
    if(!content?.classList?.contains('registry-layout-grid')) return '';
    const grid = content.querySelector('.registry-grid');
    if(!grid || grid.classList?.contains('registry-grid-virtualized')) return '';
    const scope = registryMasonryScopeFor(grid, getComputedStyle(grid));
    setRegistryMasonryPreparedFolderScope({
        scope,
        layout:registryLayout,
        aspect:registryAspect,
        simple:Boolean(registrySimple),
        cardSize:Number(registryCardSize) || REGISTRY_CARD_SIZE.fallback,
    });
    return scope;
}
function syncRegistryFolderTransitionBusy(busy){
    const scroll = root.querySelector('.registry-assets-scroll');
    if(scroll) scroll.setAttribute('aria-busy', busy ? 'true' : 'false');
    const footerStatus = root.querySelector('.registry-vault-footer')?.querySelectorAll('span')?.[1];
    if(footerStatus) footerStatus.textContent = busy ? '正在读取' : `已加载${registryPageHasMore ? '' : '全部'} ${registryAssets.length} 项`;
}
async function validateCachedRegistryAssets(queryKey, requestId, statusRequest){
    let data = readRegistryAssetCache(queryKey);
    if(!data?.items?.length) return data;
    const [statusData, principal, storageResponse] = await Promise.all([
        statusRequest, readRegistrySessionPrincipal(),
        apiClient.fetch('/api/storage-settings', {credentials:'same-origin', cache:'no-store'}).catch(() => null),
    ]);
    if(requestId !== registryRequestSeq) return undefined;
    const storage = storageResponse?.ok ? await storageResponse.json().catch(() => null) : null;
    const [initialPrincipal] = await Promise.all([registrySessionPrincipal, registrySessionStorageRevisionReady]);
    if(requestId !== registryRequestSeq) return undefined;
    if(!principal || principal !== initialPrincipal){
        registryPreviewImageCache.clear();
        registryPreviewImageCache.__registryPreviewMetadata?.clear();
        clearRegistryPreviewWarmUrls();
        invalidateRegistryAssetCache('principal-change');
        return null;
    }
    if(!statusData || statusData.revision == null || storage?.revision == null) return null;
    acceptRegistryStorageRevision(storage.revision);
    // Registry/storage revisions advance with authoritative server state. A stale
    // page cache misses, while successful per-asset preview nodes remain reusable.
    return readRegistryAssetCache(queryKey);
}
function registryExpandFolderPathForQuery(rootId='', folderPath=''){
    // 树点击 / 面包屑用的是剥口径；/assets 的 folder_path 参数是后端 relpath 口径，加回前缀。
    const clean = String(folderPath || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
    if(!clean || clean === '__root__') return clean;
    const parts = clean.split('/');
    const lowered = parts.map(part => part.toLowerCase());
    const info = registrySourcePrefixInfoFor(String(rootId || ''));
    if(info.kind === 'exact'){
        const segments = info.segments.map(segment => segment.toLowerCase());
        if(segments.length && segments.every((segment, index) => lowered[index] === segment)) return clean;
        return [...info.segments, ...parts].join('/');
    }
    return clean;
}
function guardMatchesManagedSelection(target){
    const current = managedSelectionTarget(target);
    return !!current
        && !!managedSelectionPointerGuard
        && current.kind === managedSelectionPointerGuard.kind
        && current.id === managedSelectionPointerGuard.id
        && Date.now() - managedSelectionPointerGuard.at < 600;
}
function registrySelectionRelationState(assetIds=[]){
    const ids = [...new Set(assetIds.map(value => String(value || '').trim()).filter(Boolean))];
    if(ids.length < 2) return false;
    const selected = new Set(ids);
    const items = registrySelectedAssetMap(ids);
    return ids.some(id => registryRelatedAssetIds(items.get(id) || {}).some(targetId => selected.has(targetId)));
}
function registryQueryString({offset=0, limit=null, cursor=''}={}){

    // 不再默认 limit=1500 让千级库一次下发全库。limit 与 dynamic_limit 同源，
    // 前后端口径不会各说各话；后续页沿用同一页大小，保证分页不重不漏。
    // 显式 limit 也不能把服务端上限顶大：dynamic_limit 永远不超过视口页大小。
    const viewportLimit = registryDynamicPageSize();
    const pageLimit = Math.min(REGISTRY_PAGE_SIZE, Math.max(1, Number(limit) || viewportLimit));
    const params = new URLSearchParams({limit:String(pageLimit), offset:String(Math.max(0, Number(offset) || 0)), sort:(registryQuery.trim() && !(typeof registrySortManualForQuery !== 'undefined' && registrySortManualForQuery)) ? 'relevance' : (registrySort || 'newest'), view:'card'});
    // 默认呈现全局统一资产金库；仅当用户通过「项目素材」智能筛选选择项目时携带（解耦默认的 activeProjectId）

    if(activeTab === 'projects' && !registryProjectFilterId) ((__gw_new) => (setRegistryProjectFilterId(__gw_new), __gw_new))('__all__');
    if(registryProjectFilterId) params.set('project_id', registryProjectFilterId);
    params.set('dynamic_limit', String(Math.min(pageLimit, viewportLimit)));
    if(cursor) params.set('cursor', cursor);
    if(registryQuery.trim()) params.set('search', registryQuery.trim());
    const board = assetBoardById(activeTab);
    const folderRoot = board?.system === false ? (board.sourceBoard ? board.rootId : boardSourceSelection[board.id]) : registryNavFolder.rootId;
    const folderPath = board?.system === false ? boardFolderSelection[board.id] : registryNavFolder.path;
    const selectedRoot = folderRoot && folderRoot !== '__automatic__' ? folderRoot : registryRootId;
    if(registryKind) params.set('kind', registryKind);
    if(registryStatCategory) params.set('category', registryStatCategory);
    else if(activeTab === 'registry' && !registryKind) params.set('category', 'image,video,audio,document,model,font,other');
    if(registryCollectionId) params.set('collection_id', registryCollectionId);
    if(selectedRoot) params.set('root_id', selectedRoot);
    if(board?.system === false && !board.sourceBoard){
        const sources = Array.isArray(board.sources) ? board.sources : [];
        const visible = sources.filter(source => !source.hidden).map(source => String(source.id));
        const known = [...new Set([...sources.map(source => String(source.id)), ...(board.excludedSourceIds || []).map(String)])];
        params.set('board_sources', JSON.stringify({visible, known, automatic:!board.automaticHidden, automatic_only:folderRoot === '__automatic__'}));
    }
    if(folderPath) params.set('folder_path', registryExpandFolderPathForQuery(selectedRoot || folderRoot, folderPath));
    if(registryRecentDays) params.set('recent_days', String(registryRecentDays));
    if(registryIncludeTags.size) params.set('include_tags', [...registryIncludeTags].join(','));
    if(registryExcludeTags.size) params.set('exclude_tags', [...registryExcludeTags].join(','));
    return params.toString();
}
function registrySelectCurrentLabel(kind){
    const value = registrySelectCurrentValue(kind);
    return (registrySelectOptions(kind).find(option => option.value === value) || registrySelectOptions(kind)[0]).label;
}
function toggleRegistrySelectMenu(kind){
    const capsule = root.querySelector(`[data-registry-select-capsule="${CSS.escape(kind)}"]`);
    if(!capsule) return;
    const willOpen = !capsule.classList.contains('is-open');
    closeRegistrySelectMenus();
    if(!willOpen) return;
    capsule.classList.add('is-open');
    capsule.querySelector('[data-registry-select-trigger]')?.setAttribute('aria-expanded', 'true');
    const menu = capsule.querySelector('.registry-select-menu');
    if(menu) menu.hidden = false;
}
function toggleRegistryGroupCollapse(button){
    const mode = String(button?.dataset?.registryGroupMode || '');
    const groupId = String(button?.dataset?.registryGroupId || '');
    if(!['source','folder','custom'].includes(mode) || !groupId) return false;
    const current = registryCollapsedGroupIds || {source:[], folder:[], custom:[]};
    const currentIds = Array.isArray(current[mode]) ? current[mode] : [];
    const wasCollapsed = currentIds.includes(groupId);
    const nextIds = wasCollapsed ? currentIds.filter(id => id !== groupId) : [...currentIds, groupId];
    const candidate = {...current, [mode]:nextIds};
    try {
        localStorage.setItem(ASSET_REGISTRY_GROUP_COLLAPSE_KEY, JSON.stringify(candidate));
    } catch(_) {
        return false;
    }
    setRegistryCollapsedGroupIds(candidate);
    const group = button.closest?.('.registry-grid-band, .registry-asset-group');
    group?.classList?.toggle('is-collapsed', !wasCollapsed);
    const content = Array.from(group?.children || []).find(child => child.classList?.contains('registry-grid') || child.classList?.contains('registry-list'));
    if(content) content.hidden = !wasCollapsed;
    button.setAttribute('aria-expanded', wasCollapsed ? 'true' : 'false');
    button.setAttribute('aria-label', `${wasCollapsed ? '收起' : '展开'}${group?.querySelector?.('.registry-group-title strong')?.textContent || ''}`);
    const chevron = wasCollapsed ? 'chevron-down' : 'chevron-right';
    const iconPath = wasCollapsed ? 'm6 9 6 6 6-6' : 'm9 18 6-6-6-6';
    const icon = button.querySelector?.('.registry-group-collapse-icon');
    if(icon){
        if(icon.tagName.toLowerCase() !== 'svg'){
            icon.outerHTML = `<svg class="registry-group-collapse-icon lucide lucide-${chevron}" data-lucide="${chevron}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${iconPath}"></path></svg>`;
        } else {
            icon.setAttribute('class', `registry-group-collapse-icon lucide lucide-${chevron}`);
            icon.setAttribute('data-lucide', chevron);
            icon.innerHTML = `<path d="${iconPath}"></path>`;
        }
    }
    if(wasCollapsed && typeof scheduleRegistryMasonryLayout === 'function') scheduleRegistryMasonryLayout();
    return true;
}
function renderRegistrySelectCapsule({kind, icon, label}){
    const current = registrySelectCurrentValue(kind);
    if(kind === 'project'){
        return `<label class="hw-btn registry-toolbar-select" data-registry-select-capsule="${kind}"><i data-lucide="${icon}"></i><span>${label}</span><button class="registry-select-trigger" id="registryProjectSelect" type="button" data-registry-select-trigger="${kind}" aria-haspopup="listbox" aria-expanded="false" aria-label="${escapeAttr(label)}：${escapeAttr(registrySelectCurrentLabel(kind))}">${escapeHtml(registrySelectCurrentLabel(kind))}</button><div class="registry-select-menu" role="listbox" aria-label="${escapeAttr(label)}" hidden>${registrySelectOptions(kind).map(option => `<button class="registry-select-option${option.value === current ? ' is-selected' : ''}" type="button" role="option" data-registry-select-kind="${kind}" data-registry-select-option="${escapeAttr(option.value)}" aria-selected="${option.value === current}">${escapeHtml(option.label)}</button>`).join('')}</div></label>`;
    }
    return `<label class="hw-btn registry-toolbar-select" data-registry-select-capsule="${kind}"><i data-lucide="${icon}"></i><span>${label}</span><button class="registry-select-trigger" id="${kind === 'sort' ? 'registrySort' : 'registryGroupMode'}" type="button" data-registry-select-trigger="${kind}" aria-haspopup="listbox" aria-expanded="false" aria-label="${escapeAttr(label)}：${escapeAttr(registrySelectCurrentLabel(kind))}">${escapeHtml(registrySelectCurrentLabel(kind))}</button><div class="registry-select-menu" role="listbox" aria-label="${escapeAttr(label)}" hidden>${registrySelectOptions(kind).map(option => `<button class="registry-select-option${option.value === current ? ' is-selected' : ''}" type="button" role="option" data-registry-select-kind="${kind}" data-registry-select-option="${escapeAttr(option.value)}" aria-selected="${option.value === current}">${escapeHtml(option.label)}</button>`).join('')}</div></label>`;
}

export { clearDeletingRegistryAssets, closeRegistrySelectMenus, copyTextToClipboard, guardMatchesManagedSelection };
export { managedSelectionTarget, prepareRegistryMasonryFolderScope, registryBoardCustomGroups, registryQueryString };
export { registrySelectionRelationState, renderRegistrySelectCapsule, scheduleRegistryMasonryLayout };
export { selectedRegistryAsset, setRegistryAssetDeleting, syncRegistryFolderTransitionBusy };
export { toggleRegistryGroupCollapse, toggleRegistrySelectMenu, toggleSelectionSet };
export { trapProjectDirectoryTemplateManagerFocus, validateCachedRegistryAssets };
