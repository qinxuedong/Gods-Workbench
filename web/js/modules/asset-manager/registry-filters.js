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

import {REGISTRY_CACHE_REVISION_FIELD, REGISTRY_FILE_TYPE_LABELS, REGISTRY_PAGE_SIZE, REGISTRY_VIRTUAL_WINDOW_SIZE} from './registry-constants.js';
import {cloneRegistryTransitionValue, registryCategoryCount} from './registry-filters-folder.js';
import {isRegistryAssetDeleting, normalizeRegistryAsset, registryAssetExtension} from './registry-filters-group.js';
import {renderCanvasOverviewStatCard} from './registry-grid.js';
import {assetCategories, assetKind, escapeAttr, escapeHtml, registryVirtualHeightCache, uniqueCanvasAssets} from './registry-helpers.js';
import {normalizeIndexJobRecord} from './registry-index-jobs.js';
import {registryAssetsQueryCache, root} from './registry-session.js';
import {activeAssetCategoryId, registryAssets, registryKind, registryProjectFilterId, registryRecentDays, registryRecycleBinState, registryRootId, registryStatCategory, registryStatus, registryTotal, registryTotalKnown, selectedRegistryAssetId, setRegistryAssets, setRegistryDetail, setRegistryStatus, setRegistryTotal, setRegistryTotalKnown, setSelectedRegistryAssetId} from './registry-state-group.js';
import {ASSET_AUDIO_PREVIEW_EXTENSIONS, ASSET_VIDEO_EXTENSIONS, REGISTRY_CACHE_FIRST_COOLDOWN_MS, REGISTRY_CACHE_FIRST_MISS_THRESHOLD, activeTab, registryCacheFirstConsecutiveMisses, registryCollectionId, registryFacets, registryNextOffset, registryPageHasMore, registryQuery, registryReconcilePageIds, registrySelectedIds, registrySort, registrySortManualForQuery, savedScrollPositions, setRegistryCacheFirstBypassUntil, setRegistryCacheFirstConsecutiveMisses, setRegistryFocusRestoreId, setRegistryNextCursor, setRegistryNextOffset, setRegistryPageHasMore, setRegistryQueryValue, setRegistryReconcilePageIds, setRegistrySearchMode, setRegistrySelectedIds, setRegistrySemanticReason, setRegistrySortManualForQuery, setRegistryWarmCacheVisible, storageSettingsState} from './registry-state-structure.js';
import {canvasAssetsData, registryExcludeTags, registryGroupMode, registryIncludeTags, registryLayout, registryPendingApplyScrollBound, registryScrollTopObservedNode, registryScrollTopObserver, registrySessionScroll, setRegistryPendingApplyScrollBound, setRegistryScrollTopObservedNode, setRegistryScrollTopObserver, setRegistryVirtualHeightCacheMode, setRegistryVirtualState} from './registry-state.js';

function registryStatusViewSignatureOf(status){
    const job = normalizeIndexJobRecord(status?.overview?.active_job || status?.overview?.last_job || {}) || {};
    const features = (status?.overview?.features || [])
        .map(feature => `${feature?.id || ''}:${feature?.enabled ? 1 : 0}`).join(',');
    return [job.id || '', job.status || '', job.finished_at || '', features, Number(status?.revision || 0)].join('|');
}
function resetRegistryScroll(options={}){
    savedScrollPositions.registry = 0; registrySessionScroll.container = 0; setRegistryFocusRestoreId('');
    if(options?.clearVirtualCache){ setRegistryVirtualState({key:'', start:0, end:0, cols:1, totalHeight:0, rowTops:[], rowHeights:[], itemLayouts:[]}); registryVirtualHeightCache.clear(); setRegistryVirtualHeightCacheMode(''); }
    const currentScroll = root.querySelector('.registry-assets-scroll'); if(currentScroll) currentScroll.scrollTop = 0;
}
function activeAssetCategory(){
    const cats = assetCategories();
    return cats.find(cat => cat.id === activeAssetCategoryId) || cats[0] || null;
}
function localItemKind(item){
    // 统一收敛到 assetKind：显式扩展名集合优先于宽泛 kind 字符串，未知与二进制不兜底成图片
    if(!item || typeof item !== 'object') return 'other';
    return assetKind(item);
}
function registryCanRecycle(item={}){
    return typeof item.can_recycle === 'boolean'
        ? item.can_recycle
        : Boolean(item.storage_root_path && !item.storage_root_read_only && !item.is_remote);
}
function registryVirtualizationEnabled(items=[], board=null){
    return registryLayout === 'grid'
        && registryGroupMode === 'none'
        && items.length > REGISTRY_VIRTUAL_WINDOW_SIZE
        && (activeTab === 'registry' || board?.system === false);
}
function registryFilterDefinition(){
    return {
        query:registryQuery,
        kind:registryKind,
        category:registryStatCategory,
        collectionId:registryCollectionId,
        rootId:registryRootId,
        recentDays:registryRecentDays,
        sort:registrySort,
        projectId:registryProjectFilterId,
        includeTags:[...registryIncludeTags],
        excludeTags:[...registryExcludeTags],
        groupSimilar:false,
        groupMode:registryGroupMode,
    };
}
function effectiveRegistrySort(){
    if(registryQuery.trim() && !registrySortManualForQuery) return 'relevance';
    return registrySort || 'newest';
}
function registryTotalFromResponse(data={}){
    const value = Number(data?.total);
    const explicitlyKnown = data?.total_known === true;
    const explicitlyUnknown = data?.total_known === false;
    setRegistryTotalKnown(!explicitlyUnknown && (explicitlyKnown || Number.isFinite(value)));
    setRegistryTotal(registryTotalKnown ? Math.max(0, value) : null);
    return registryTotal;
}
function registryTotalSummary(visibleCount=registryAssets.length){
    return registryTotalKnown
        ? `共 ${Number(registryTotal || 0)} 项`
        : `已加载 ${Math.max(0, Number(visibleCount || 0))} 项`;
}
function registryCacheRevision(){
    return `${Number(registryStatus?.revision || 0)}:${Number(storageSettingsState?.revision || 0)}`;
}
function registryStatusJobKey(status=registryStatus){
    const job = normalizeIndexJobRecord(status?.overview?.active_job || status?.overview?.last_job || {});
    return job?.id ? `${job.id}:${job.status || ''}:${job.finished_at || ''}` : '';
}
function registryStatusRootTotal(status=registryStatus){
    return (status?.overview?.roots || []).reduce((total,root) => total+Number(root.asset_count ?? root.count ?? 0),0);
}
function registrySyncRefreshReconcileBaseline(appliedIds=[]){
    // 前插完成后把已应用的新素材并入对账基线（新素材按当前排序位于对账第一页内），
    // 避免下一轮对账把它们误判为“消失”；既有基线保持不动，不纳入未加载的后续页 id。
    if(!appliedIds.length) return;
    setRegistryReconcilePageIds(new Set([...registryReconcilePageIds, ...appliedIds]));
}
function registrySyncApplyScrollCleanup(){
    if(registryPendingApplyScrollBound){
        document.removeEventListener('scroll', registryPendingApplyScrollBound, true);
        setRegistryPendingApplyScrollBound(null);
    }
}
function registryKindLabel(kind=''){
    return {image:'图片',video:'视频',audio:'音频',workflow:'工作流',document:'文档',project_file:'工程文件',lut:'LUT'}[kind] || kind || '其他';
}
function registryFacetKindCount(...kinds){
    const wanted = new Set(kinds);
    return (registryFacets.kinds || []).reduce((total, item) => wanted.has(String(item.name || item.id || '')) ? total + Number(item.count || 0) : total, 0);
}
function registryCategoryLabel(category=''){
    return {image:'图片',video:'视频',audio:'音频',document:'文档',model:'模型',font:'字体',lut:'LUT',other:'其他'}[category] || '全部资产';
}
function advanceRegistryStatusRevision(candidateRevision){
    const candidate = Number(candidateRevision);
    const current = Number(registryStatus?.revision);
    const hasCurrent = Number.isSafeInteger(current) && current >= 1;
    if(Number.isSafeInteger(candidate) && candidate >= 1){
        const next = hasCurrent ? Math.max(current, candidate) : candidate;
        if(!hasCurrent || next > current){
            setRegistryStatus({...(registryStatus || {}), revision: next});
        }
        return next;
    }
    return hasCurrent ? current : null;
}
function registryLinkedBoardLabel(board={}){
    const name = String(board.name || '素材库').trim();
    return name.endsWith('素材') ? name : `${name}素材`;
}
function resetRegistryCacheFirstProbeState(){
    setRegistryCacheFirstConsecutiveMisses(0);
    setRegistryCacheFirstBypassUntil(0);
}
function recordRegistryCacheFirstHit(){
    setRegistryCacheFirstConsecutiveMisses(0);
    setRegistryCacheFirstBypassUntil(0);
}
function recordRegistryCacheFirstMiss(){
    setRegistryCacheFirstConsecutiveMisses(registryCacheFirstConsecutiveMisses + (1));
    if(registryCacheFirstConsecutiveMisses >= REGISTRY_CACHE_FIRST_MISS_THRESHOLD){
        setRegistryCacheFirstBypassUntil(Date.now() + REGISTRY_CACHE_FIRST_COOLDOWN_MS);
    }
}
function setRegistryQuery(v){
    const prevHasQuery = Boolean(registryQuery.trim());
    setRegistryQueryValue(v);
    const nextHasQuery = Boolean(String(registryQuery || '').trim());
    if(prevHasQuery !== nextHasQuery) ((__gw_new) => (setRegistrySortManualForQuery(__gw_new), __gw_new))(false);
}
function registryHasExclusionFilters(){
    return Boolean(registryExcludeTags && registryExcludeTags.size > 0);
}
function disconnectRegistryScrollTopObserver(){
    registryScrollTopObserver?.disconnect?.();
    setRegistryScrollTopObserver(null);
    setRegistryScrollTopObservedNode(null);
}
function registryPageScrollY(){
    return Math.max(0, Number(window.scrollY) || Number(document.scrollingElement?.scrollTop) || Number(document.documentElement?.scrollTop) || 0);
}
function renderRegistryRecycleButton(item={}, className=''){
    if(item.is_remote){
        return `<button class="${escapeAttr(className)} registry-card-recycle" type="button" data-registry-delete-remote="${escapeAttr(item.id || '')}" title="删除 URL 资产" aria-label="删除 ${escapeAttr(item.name || 'URL 资产')}"><i data-lucide="trash-2"></i></button>`;
    }
    const deleting = typeof isRegistryAssetDeleting === 'function' ? isRegistryAssetDeleting(item.id) : false, readOnly = !registryCanRecycle(item), disabled = readOnly || deleting || Boolean(registryRecycleBinState?.restoringId);
    const title = deleting ? '正在移入回收站…' : (readOnly ? '当前素材来源为只读，不能移入回收站' : '移入 god-recycler');
    return `<button class="${escapeAttr(className)} registry-card-recycle" type="button" data-registry-recycle="${escapeAttr(item.id || '')}" title="${escapeAttr(title)}" aria-label="删除 ${escapeAttr(item.name || '素材')}" ${disabled ? 'disabled' : ''}${deleting ? ' aria-busy="true"' : ''}><i data-lucide="trash-2"></i></button>`;
}
function registryAssetPageCacheEntry(data={}){
    const totalValue = Number(data.total);
    const totalKnown = data.total_known === true || (data.total_known === undefined && Number.isFinite(totalValue));
    const nextOffset = data.next_offset;
    return {
        items:Array.isArray(data.items) ? cloneRegistryTransitionValue(data.items) : [],
        total:totalKnown ? Math.max(0, totalValue) : null,
        total_known:totalKnown,
        limit:Number(data.limit || REGISTRY_PAGE_SIZE),
        offset:Math.max(0, Number(data.offset) || 0),
        has_more:data.has_more === true,
        next_offset:nextOffset === null || nextOffset === undefined ? null : Number(nextOffset),
        next_cursor:typeof data.next_cursor === 'string' ? data.next_cursor : '',

        [REGISTRY_CACHE_REVISION_FIELD]:registryCacheRevision(),
    };
}
function readRegistryAssetCache(queryKey){
    const entry = registryAssetsQueryCache.get(queryKey);
    if(!entry) return null;
    if(String(entry[REGISTRY_CACHE_REVISION_FIELD] || '') !== registryCacheRevision()){
        registryAssetsQueryCache.delete(queryKey);
        return null;
    }
    return cloneRegistryTransitionValue(entry);
}
function applyRegistryAssetResponse(data={}, {append=false}={}){
    const incoming = (data.items || []).map(normalizeRegistryAsset);
    if(append){
        const existingIds = new Set(registryAssets.map(item => item.id));
        setRegistryAssets([...registryAssets, ...incoming.filter(item => !existingIds.has(item.id))]);
    } else {
        setRegistryAssets(incoming);
    }
    setRegistrySearchMode(String(data.search_mode || 'lexical_only'));
    setRegistrySemanticReason(data.semantic_reason || null);
    registryTotalFromResponse(data);
    const responseOffset = Math.max(0, Number(data.offset) || 0);
    const responseNextOffset = data.next_offset === null || data.next_offset === undefined
        ? Number.NaN
        : Number(data.next_offset);
    setRegistryNextOffset(Number.isFinite(responseNextOffset) ? responseNextOffset : responseOffset + incoming.length);
    setRegistryPageHasMore(typeof data.has_more === 'boolean'
        ? data.has_more
        : registryTotalKnown
            ? registryNextOffset < registryTotal
            : incoming.length >= (Number(data.limit) || REGISTRY_PAGE_SIZE));
    setRegistryNextCursor(registryPageHasMore && typeof data.next_cursor === 'string' ? data.next_cursor : '');
    if(!append) ((__gw_new) => (setRegistrySelectedIds(__gw_new), __gw_new))(new Set([...registrySelectedIds].filter(id => registryAssets.some(item => item.id === id))));
    if(!append && selectedRegistryAssetId && !registryAssets.some(item => item.id === selectedRegistryAssetId)){
        setSelectedRegistryAssetId('');
        setRegistryDetail(null);
    }
}
function registryAssetTypeLabel(item={}){
    const extension = registryAssetExtension(item);
    if(REGISTRY_FILE_TYPE_LABELS[extension]) return REGISTRY_FILE_TYPE_LABELS[extension];
    if(ASSET_VIDEO_EXTENSIONS.has(extension)) return `${extension.toUpperCase()} 视频`;
    if(ASSET_AUDIO_PREVIEW_EXTENSIONS.includes(extension)) return `${extension.toUpperCase()} 音频`;
    return registryKindLabel(item.kind);
}
function renderRegistryOverviewStats(){

    const lutTotal = Math.max(registryCategoryCount('lut'), registryFacetKindCount('lut'));
    const facetTotal = (registryFacets.categories || []).reduce((total, item) => total + Number(item.count || 0), 0)
        || (registryFacets.kinds || []).reduce((total, item) => total + Number(item.count || 0), 0)
        || Number(registryTotal || 0);
    const globalTotal = Math.max(0, facetTotal - lutTotal);

    const canvasTotal = Array.isArray(canvasAssetsData.canvases) ? canvasAssetsData.canvases.length : 0; const canvasAssetTotal = uniqueCanvasAssets(canvasAssetsData.items || []).length;
    const stats = [
        {id:'', name:'资产总量', value:globalTotal, icon:'boxes', primary:true},
        {id:'image', name:'图片', value:registryCategoryCount('image'), icon:'image'},
        {id:'video', name:'视频', value:registryCategoryCount('video'), icon:'film'},
        {id:'audio', name:'音频', value:registryCategoryCount('audio'), icon:'audio-lines'},
        {id:'document', name:'文档', value:registryCategoryCount('document'), icon:'files'},
        {id:'model', name:'模型', value:registryCategoryCount('model'), icon:'box'},
        {id:'font', name:'字体', value:registryCategoryCount('font'), icon:'type'},

        {id:'reference-canvas', name:'画布', value:canvasTotal, icon:'map'},
        {id:'other', name:'其他', value:registryCategoryCount('other'), icon:'package-open'},

        {id:'projects', name:'项目', nav:true, icon:'clapperboard'},
        {id:'scripts', name:'剧本', nav:true, icon:'file-text'},
        {id:'prompts', name:'提示词', nav:true, icon:'text-cursor-input'},

        {id:'lut', name:'LUT', nav:true, icon:'palette'},
    ];
    return `<section class="registry-overview-stats" aria-label="资产统计">${stats.map(stat => {
        const rawRatio = globalTotal ? Math.round(Number(stat.value || 0) / globalTotal * 100) : 0, ratio = (!stat.primary && Number(stat.value || 0) > 0 && rawRatio === 0) ? '&lt;1' : rawRatio;

        // 其余统计卡必须仍处于资产总览（registry）才允许点亮，避免切换到项目/剧本/提示词后 LUT 等高亮残留。
        const active = stat.nav
            ? activeTab === stat.id
            : (stat.id === 'reference-canvas'
                ? activeTab === 'canvas-assets'
                : stat.id === 'font'
                    ? activeTab === 'fonts'
                    : activeTab === 'registry' && registryStatCategory === stat.id);
        if(stat.nav){

            return `<button type="button" class="registry-stat-card is-nav ${active ? 'active' : ''}" data-registry-nav="${escapeAttr(stat.id)}" aria-label="${escapeAttr(stat.name)}" title="${escapeAttr(stat.name)}"><span class="registry-stat-icon"><i data-lucide="${stat.icon}"></i></span><span class="registry-stat-copy"><small>${escapeHtml(stat.name)}</small></span></button>`;
        }
        // 双行结构：第 1 行名称 + 占比，第 2 行「图标 + 数量」与高光渐变进度条。
        if(stat.id === 'reference-canvas') return renderCanvasOverviewStatCard(stat, active, canvasTotal, canvasAssetTotal, rawRatio); return `<button type="button" class="registry-stat-card ${stat.primary ? 'primary' : ''} ${active ? 'active' : ''} ${Number(stat.value || 0) === 0 ? 'is-empty' : ''}" data-registry-stat="${escapeAttr(stat.id)}" aria-pressed="${active}"><span class="registry-stat-icon"><i data-lucide="${stat.icon}"></i></span><span class="registry-stat-copy"><small>${stat.name}</small><strong>${Number(stat.value || 0).toLocaleString('zh-CN')}</strong></span><em>${stat.primary ? '统一资产索引' : `${ratio}%`}</em><span class="registry-stat-meter" aria-hidden="true"><span style="--vault-ratio:${Math.min(100, Math.max(0, Number(stat.value || 0) > 0 && rawRatio === 0 ? 1 : rawRatio))}%"></span></span></button>`;
    }).join('')}</section>`;
}
function renderRegistryFacetRow(item, type, activeValue=''){
    const active = String(item.id || item.name) === String(activeValue || '');
    return `<button class="registry-facet-basic ${active ? 'active' : ''}" type="button" data-registry-${type}="${escapeAttr(item.id || item.name || '')}">
        <span>${escapeHtml(type === 'kind' ? registryKindLabel(item.name) : (item.name || '未命名'))}${type === 'root' && item.availability === 'offline' ? ' · 离线' : ''}</span><em>${Number(item.count || 0)}</em>
    </button>`;
}
function registryHasActiveNonCategoryFilters(){
    return Boolean(
        String(registryQuery || '').trim()
        || registryKind
        || registryCollectionId
        || registryRootId
        || registryRecentDays
        || (registryProjectFilterId && registryProjectFilterId !== '__all__')
        || (registryIncludeTags && registryIncludeTags.size > 0)
        || registryHasExclusionFilters()
    );
}
function syncRegistryScrollTopButton(){
    const scrollRoot = root?.querySelector?.('.registry-assets-scroll');
    const button = scrollRoot?.querySelector?.('[data-registry-scroll-top]');
    if(!scrollRoot || !button){
        disconnectRegistryScrollTopObserver();
        return;
    }

    // 跟随当前 scrollRoot 与 root 尺寸变化自动复同步，避免模式卡死在 container 或 start 停留在旧偏移。
    if(typeof ResizeObserver === 'function' && registryScrollTopObservedNode !== scrollRoot){
        disconnectRegistryScrollTopObserver();
        setRegistryScrollTopObservedNode(scrollRoot);
        setRegistryScrollTopObserver(new ResizeObserver(() => { syncRegistryScrollTopButton(); }));
        registryScrollTopObserver.observe(scrollRoot);
        if(root && root !== scrollRoot) registryScrollTopObserver.observe(root);
    }
    const rect = scrollRoot.getBoundingClientRect();
    if(!scrollRoot.isConnected || (rect.width === 0 && rect.height === 0)){
        button.hidden = true;
        return;
    }
    const pageY = registryPageScrollY();
    const selfScrollable = Number(scrollRoot.scrollHeight) - Number(scrollRoot.clientHeight) > 8;
    if(!selfScrollable){
        // 页面级滚动下，pageY + rect.top 恒等于资产区相对文档顶部的真实偏移；
        // 每次同步按实测刷新，确保顶栏 afterbegin 插入或上方统计卡高度变化后 start 始终准确，绝不锁死为 0。
        const areaDocTop = Math.max(0, pageY + Number(rect.top || 0));
        scrollRoot.dataset.registryPageScrollMode = 'page';
        scrollRoot.dataset.registryPageScrollStart = String(areaDocTop);
    } else {
        scrollRoot.dataset.registryPageScrollMode = 'container';
        delete scrollRoot.dataset.registryPageScrollStart;
    }
    const pageStart = Number(scrollRoot.dataset.registryPageScrollStart);
    const awayFromTop = selfScrollable
        ? Number(scrollRoot.scrollTop) > 1
        : pageY > (Number.isFinite(pageStart) ? pageStart : Math.max(0, pageY + Number(rect.top || 0))) + 1;
    const viewportHeight = Math.max(1, Number(window.innerHeight) || 768);
    const viewportWidth = Math.max(1, Number(window.innerWidth) || 1024);
    const visibleTop = Math.max(0, Number(rect.top) || 0);
    const visibleBottom = Math.min(viewportHeight, Number(rect.bottom) || 0);
    const buttonWidth = Number(button.offsetWidth) || 40;
    const buttonHeight = Number(button.offsetHeight) || 40;
    button.hidden = !awayFromTop || visibleBottom - visibleTop < buttonHeight + 8;
    if(button.hidden) return;
    const left = Math.max(8, Math.min(Number(rect.right) - buttonWidth - 12, viewportWidth - buttonWidth - 8));
    const top = Math.max(visibleTop + 8, visibleBottom - buttonHeight - 12);
    button.style.left = `${Math.round(left)}px`;
    button.style.top = `${Math.round(top)}px`;
}
function renderRegistryOverview(){
    // 资产中心仅保留统计入口，索引状态、托管目录和问题详情分别归入资产设置与中心页。
    return `<section class="registry-overview-shell">${renderRegistryOverviewStats()}</section>`;
}
function prepareRegistryWarmCache(queryKey, reuseCache){
    const warmCache = reuseCache ? readRegistryAssetCache(queryKey) : null;
    if(warmCache) applyRegistryAssetResponse(warmCache);
    setRegistryWarmCacheVisible(Boolean(warmCache));
    return warmCache;
}
function markedOverviewMarkup(){

    // data-asset-view-topbar，比较串必须同口径，否则判等永远不成立、每次都整节点替换并丢标记。
    // 非嵌入态本来就不打标记（顶栏由独立页自己生成），这里同步省略。
    const markup = renderRegistryOverview();
    if(!document.documentElement.classList.contains('vault-shell-embedded')) return markup;
    return markup.replace(/^<([a-zA-Z][\w:-]*)\b/, '<$1 data-asset-view-topbar');
}

export { activeAssetCategory, advanceRegistryStatusRevision, applyRegistryAssetResponse };
export { disconnectRegistryScrollTopObserver, effectiveRegistrySort, localItemKind, markedOverviewMarkup };
export { prepareRegistryWarmCache, readRegistryAssetCache, recordRegistryCacheFirstHit };
export { recordRegistryCacheFirstMiss, registryAssetPageCacheEntry, registryAssetTypeLabel, registryCacheRevision };
export { registryCanRecycle, registryCategoryLabel, registryFacetKindCount, registryFilterDefinition };
export { registryHasActiveNonCategoryFilters, registryHasExclusionFilters, registryKindLabel };
export { registryLinkedBoardLabel, registryPageScrollY, registryStatusJobKey, registryStatusRootTotal };
export { registryStatusViewSignatureOf, registrySyncApplyScrollCleanup, registrySyncRefreshReconcileBaseline };
export { registryTotalFromResponse, registryTotalSummary, registryVirtualizationEnabled, renderRegistryFacetRow };
export { renderRegistryOverview, renderRegistryOverviewStats, renderRegistryRecycleButton };
export { resetRegistryCacheFirstProbeState, resetRegistryScroll, setRegistryQuery, syncRegistryScrollTopButton };
