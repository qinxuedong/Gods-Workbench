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

import assetManagerHttp from './http.js';
import {gwCall} from './domain-gate.js';
import {applyClientJxlFallbackParam} from './image-codec-fallback.js';
import {ASSET_PREVIEW_RENDER_VERSION, REGISTRY_CARD_SIZE, REGISTRY_PREVIEW_PLACEHOLDER} from './registry-constants.js';
import {measureRegistryOverviewStatsIntrinsicWidth, planRegistryOverviewStatsRow, registryOverviewShellContentWidth} from './registry-filters-folder.js';
import {registryStructureMemberAsset} from './registry-filters-structure.js';
import {disconnectRegistryScrollTopObserver, recordRegistryCacheFirstMiss, registryCanRecycle, resetRegistryCacheFirstProbeState} from './registry-filters.js';
import {clearRegistryPreviewObservers} from './registry-grid-structure.js';
import {clearRegistryPreviewWatchdog, clearRegistryPreviewWatchdogs, ensureRegistryPreviewWarmUrls, registryMasonrySpanCacheKey, rememberRegistryMasonrySpan} from './registry-grid.js';
import {assetFileExtension, assetKind, assetSupportsImagePreview, registryMasonrySpanCache, registryPreviewInFlight} from './registry-helpers.js';
import {assetBoardById, root} from './registry-session.js';
import {registryAssets, registryDetail, registryRecycleBinState} from './registry-state-group.js';
import {ASSET_VIDEO_EXTENSIONS, activeTab, assetOrganizeMenu, registryAspect, registrySessionSuspended, registrySimple, setAssetOrganizeMenu} from './registry-state-structure.js';
import {registryCardSize, registryCollapsedGroupIds, registryGroupMode, registryLayout, registryMasonryCurrentScope, registryMasonryCurrentTheme, registryMasonryCurrentViewportWidth, registryMasonryObserver, registryMasonryPreparedFolderScope, registryMasonryScheduleRevision, registryOverviewStatsLayoutBusy, registryOverviewStatsLayoutObserver, registryPreviewQueue, registryPreviewQueueRevision, registryPreviewScheduleRevision, registryVirtualObserver, registryVirtualScrollCleanup, registryVirtualScrollFrame, setRegistryMasonryCurrentScope, setRegistryMasonryCurrentTheme, setRegistryMasonryCurrentViewportWidth, setRegistryMasonryObserver, setRegistryMasonryPreparedFolderScope, setRegistryMasonryScheduleRevision, setRegistryOverviewStatsLayoutBusy, setRegistryOverviewStatsLayoutObserver, setRegistryPreviewQueue, setRegistryPreviewQueueRevision, setRegistryPreviewScheduleRevision, setRegistryVirtualObserver, setRegistryVirtualScrollCleanup, setRegistryVirtualScrollFrame, thumbnailCacheVersion} from './registry-state.js';

function registryStructurePresentationKey(structures){
    return [...structures.values()]
        .map(structure => `${structure.id}:${structure.structure_type}:${structure.version}:${structure.current_asset_id}:${structure.members.map(member => `${member.asset_id}@${member.sort_order}:${member.asset?.status || ''}`).join(',')}`)
        .sort()
        .join('|');
}
function registryVersionStructureProjection(structure){
    const current = registryStructureMemberAsset(structure, structure.current_asset_id) || registryStructureMemberAsset(structure, structure.members[0]?.asset_id);
    if(!current) return null;
    return {
        ...current,
        id:`structure:${structure.id}`,
        asset_id:current.id,
        structure_current_asset_id:current.id,
        __registry_asset_structure:structure,
    };
}
function registryGroupStructureProjection(structure){
    const cover = registryStructureMemberAsset(structure, structure.current_asset_id) || registryStructureMemberAsset(structure, structure.members[0]?.asset_id);
    if(!cover) return null;
    return {
        ...cover,
        id:`structure:${structure.id}`,
        asset_id:cover.id,
        structure_current_asset_id:cover.id,
        structure_group_cover_asset_id:cover.id,
        __registry_asset_structure:structure,
    };
}
function registryBoardGroupKey(board=assetBoardById(activeTab)){
    return board?.id || (activeTab === 'registry' ? 'registry' : String(activeTab || 'registry'));
}
function disconnectRegistryPreviewScheduling(keepScrollTopObserver = false){
    setRegistryPreviewScheduleRevision(registryPreviewScheduleRevision + (1));
    clearRegistryPreviewObservers(); clearRegistryPreviewWatchdogs();
    setRegistryPreviewQueueRevision(registryPreviewQueueRevision + (1));
    setRegistryPreviewQueue([]);
    registryVirtualScrollCleanup?.();
    setRegistryVirtualScrollCleanup(null);
    registryVirtualObserver?.disconnect?.();
    setRegistryVirtualObserver(null);
    if(registryVirtualScrollFrame) cancelAnimationFrame(registryVirtualScrollFrame);
    setRegistryVirtualScrollFrame(0);
    setRegistryMasonryScheduleRevision(registryMasonryScheduleRevision + (1));
    registryMasonryObserver?.disconnect?.();
    setRegistryMasonryObserver(null); if(!keepScrollTopObserver && typeof disconnectRegistryScrollTopObserver === 'function') disconnectRegistryScrollTopObserver();
}
function syncRegistryDeletingCardDom(assetId='', active=false){
    const targetId = String(assetId || '');
    if(!targetId || typeof root === 'undefined' || !root?.querySelectorAll) return;
    const item = registryAssets.find(value => value.id === targetId) || (registryDetail?.id === targetId ? registryDetail : null);
    const readOnly = item ? !registryCanRecycle(item) : false;
    const restoring = Boolean(registryRecycleBinState?.restoringId);
    root.querySelectorAll('[data-registry-card]').forEach(card => {
        if((card.dataset?.registryCard || '') !== targetId) return;
        card.classList.toggle('is-deleting', Boolean(active));
        const btn = card.querySelector('[data-registry-recycle]');
        if(btn){
            btn.disabled = Boolean(active || readOnly || restoring);
            btn.setAttribute('aria-busy', active ? 'true' : 'false');
            if(active) btn.title = '正在移入回收站…';
            else btn.title = readOnly ? '当前素材来源为只读，不能移入回收站' : '移入 god-recycler';
        }
    });
}
function assetOrganizeLeafName(relPath=''){
    const rel = String(relPath || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
    const index = rel.lastIndexOf('/');
    return index >= 0 ? rel.slice(index + 1) : rel;
}
function assetOrganizeRevealReason(reason){
    return ({
        'spawn-failed':'系统未允许启动文件管理器',
        'launch-failed':'启动文件管理器失败',
        'target-missing':'目标文件夹已不存在',
    })[String(reason || '')] || '当前环境不支持唤起系统文件管理器';
}
function assetOrganizeRequestUrl(url, payload, {method='POST'}={}){
    return assetManagerHttp.request(url, {
        method,
        credentials:'same-origin',
        headers:{'Content-Type':'application/json'},
        body:JSON.stringify(payload),
    });
}
function closeAssetOrganizeMenu(){
    if(!assetOrganizeMenu) return;
    setAssetOrganizeMenu(null);
    document.getElementById('assetOrganizeMenu')?.remove();
}
function assetOrganizeAskConflict(name){
    return new Promise(resolve => {
        gwCall('organize', 'openAssetOrganizeDialog', {kind:'conflict', name, resolve});
    });
}
function assetOrganizeErrorText(err){
    if(err?.code === 'FILE_LOCKED') return '文件被占用，无法完成移动；请关闭占用该文件的程序后重试';
    if(err?.code === 'TARGET_EXISTS') return '目标位置已存在同名项';
    if(err?.code === 'CROSS_ROOT_FORBIDDEN') return '禁止跨资源文件夹操作';
    if(err?.code === 'INVALID_MOVE_DESTINATION') return '不能移动到自身或其子目录';
    return err?.message || '整理操作失败';
}
function registryMasonryThemeKey(){
    if(typeof document === 'undefined') return '';
    const html = document.documentElement;
    const body = document.body;
    return `${html?.dataset?.theme || html?.getAttribute?.('data-theme') || ''}:${body?.dataset?.theme || body?.getAttribute?.('data-theme') || ''}`;
}
function clearRegistryPreviewWarmUrls(){
    ensureRegistryPreviewWarmUrls().clear();
    if(typeof resetRegistryCacheFirstProbeState === 'function') resetRegistryCacheFirstProbeState();
}
function queueRegistryPreviewCold(image){
    const source = image?.dataset?.registryPreviewLiveSrc;
    if(!source || image.dataset.registryPreviewCold === 'true') return false;
    const entry = [...registryPreviewInFlight].find(candidate => candidate.image === image);
    if(!entry || entry.settled) return false;
    clearRegistryPreviewWatchdog(image);
    if(typeof recordRegistryCacheFirstMiss === 'function') recordRegistryCacheFirstMiss();
    image.dataset.registryPreviewCold = 'true';
    image.dataset.registryPreviewSrc = source;
    image.dataset.registryPreviewLoaded = 'false';
    image.dataset.registryPreviewQueued = 'true';
    image.setAttribute('aria-busy', 'true');
    // 排队等待冷出图期间保持透明占位图，绝不移除 src 导致浏览器暴露破图图标与文件名。
    image.setAttribute('src', REGISTRY_PREVIEW_PLACEHOLDER);
    registryPreviewQueue.push(image);
    entry.retrying = true;
    entry.finish(undefined);
    return true;
}
function syncRegistryOverviewStatsLayout(scope){
    if(registryOverviewStatsLayoutBusy) return null;
    const origin = scope && scope.querySelector ? scope : (typeof root !== 'undefined' && root) || (typeof document !== 'undefined' ? document : null);
    const shell = origin?.querySelector?.('.registry-overview-shell');
    const stats = shell?.querySelector?.('.registry-overview-stats');
    if(!shell || !stats) return null;
    setRegistryOverviewStatsLayoutBusy(true);
    try{
        const available = registryOverviewShellContentWidth(shell);
        const intrinsic = measureRegistryOverviewStatsIntrinsicWidth(stats);
        const plan = planRegistryOverviewStatsRow(available, intrinsic);
        const nextWidth = `${Math.max(0, Math.round(plan.width * 100) / 100)}px`;
        if(stats.style.width !== nextWidth) stats.style.width = nextWidth;
        stats.style.maxWidth = '100%';
        return plan;
    }finally{
        setRegistryOverviewStatsLayoutBusy(false);
    }
}
function registryMasonryGridIsMeasurable(grid){
    if(registrySessionSuspended) return false;
    const rect = grid.getBoundingClientRect?.();
    return !rect || (rect.width > 0 && rect.height > 0);
}
function registryMasonryEntryIsMeasurable(entry){
    const width = Number(entry.contentRect?.width ?? entry.target.getBoundingClientRect?.().width ?? 0);
    const height = Number(entry.contentRect?.height ?? entry.target.getBoundingClientRect?.().height ?? 0);
    return width > 0 && height > 0;
}
function assetPreviewVersionFingerprint(item={}){
    const timestamp = value => {
        if(typeof value !== 'string' || !value.trim()) return null;
        const text = value.trim();
        const hasZone = /(?:z|[+-]\d{2}(?::?\d{2})?)$/i.test(text);
        const normalized = /[T ]\d{2}:\d{2}/.test(text) && !hasZone ? `${text}Z` : text;
        const milliseconds = Date.parse(normalized);
        return Number.isFinite(milliseconds) ? milliseconds : null;
    };
    const epochMs = timestamp(item?.updated_at) ?? timestamp(item?.modified_at);
    const integer = (value, minimum) => {
        if(typeof value !== 'number' && typeof value !== 'string') return null;
        if(typeof value === 'string' && !/^\d+$/.test(value.trim())) return null;
        const number = Number(value);
        return Number.isSafeInteger(number) && number >= minimum ? number : null;
    };
    const size = integer(item?.size_bytes, 0);
    const version = integer(item?.version, 1);
    return epochMs === null || size === null || version === null
        ? ''
        : `${epochMs}.${size}.${version}`;
}
function registryGroupIsCollapsed(section={}, allowGroupCollapse=true){
    const mode = registryGroupMode;
    return allowGroupCollapse && Boolean(section.name)
        && typeof registryCollapsedGroupIds !== 'undefined'
        && Array.isArray(registryCollapsedGroupIds[mode])
        && registryCollapsedGroupIds[mode].includes(String(section.id || ''));
}
function assetPreviewUrl(url, w=256, item={}){
    const raw = String(url || '');
    if(!raw || raw.startsWith('data:') || raw.startsWith('blob:')) return raw;
    let path = raw;
    if(/^https?:\/\//i.test(raw)){
        try { path = new URL(raw).pathname; } catch(e) { return raw; }
    }
    const local = path.startsWith('/output/') || path.startsWith('/assets/') || path.startsWith('/api/storage-files/') || path.startsWith('/api/shared-folders/') || path.startsWith('/api/asset-registry/');
    if(!local) return raw;
    const mergedItem = {...item, url:raw}, mergedKind = typeof assetKind === 'function' ? assetKind(mergedItem) : String(mergedItem?.kind || mergedItem?.type || '').trim().toLowerCase();
    const video = ASSET_VIDEO_EXTENSIONS.has(assetFileExtension(mergedItem)) || mergedKind === 'video';
    if((!video && !assetSupportsImagePreview(mergedItem)) || (!video && assetFileExtension(mergedItem) === 'svg')) return raw;
    const width = Math.max(64, Math.min(2048, Math.round(Number(w) || 256)));
    if(raw.includes('/image-versions/') && /\/media(?:\?|#|$)/.test(raw)){
        const separator=raw.includes('?') ? '&' : '?';
        return `${raw}${separator}w=${width}`;
    }
    const params = new URLSearchParams({w:String(width)});
    params.set('rv', ASSET_PREVIEW_RENDER_VERSION); const registryMatch = path.match(/^\/api\/asset-registry\/assets\/([^/?#]+)\/media$/i); let explicitAssetId = String(item?.asset_id || '').trim(); if(!explicitAssetId && registryMatch){ try { explicitAssetId = decodeURIComponent(registryMatch[1]); } catch(_) { explicitAssetId = registryMatch[1]; } } const isCompositeCanvasId = Boolean(item?.canvas_id) || String(item?.id || '').includes('::');
    if(explicitAssetId && !item?.is_remote){ params.set('asset_id', explicitAssetId); const fp = typeof assetPreviewVersionFingerprint === 'function' ? assetPreviewVersionFingerprint(item) : ''; if(fp) params.set('v', fp); } else if(item?.id && !isCompositeCanvasId && !item?.is_remote){
        params.set('asset_id', String(item.id));
        const fingerprint = typeof assetPreviewVersionFingerprint === 'function' ? assetPreviewVersionFingerprint(item) : '';
        if(fingerprint) params.set('v', fingerprint);
    } else {
        params.set('url', raw);
        // 旧版 url 参数没有资产元数据，保留会话级版本（不再因任务完成而变化）
        if(thumbnailCacheVersion) params.set('v', String(thumbnailCacheVersion));
    }
    if(!video) applyClientJxlFallbackParam(params); return `/api/media-preview?${params.toString()}`;
}
function registryMasonryScopeFor(grid, gridStyle=getComputedStyle(grid)){
    const viewportWidth = typeof window === 'undefined' ? 0 : Number(window.innerWidth || 0);
    const theme = registryMasonryThemeKey();
    const scope = JSON.stringify([
        viewportWidth,
        Math.round(Number(grid?.clientWidth || 0)),
        String(gridStyle?.gridTemplateColumns || ''),
        String(gridStyle?.gridAutoRows || ''),
        String(gridStyle?.rowGap || ''),
        String(gridStyle?.columnGap || ''),
        String(gridStyle?.getPropertyValue?.('--registry-masonry-gap') || ''),
        registryAspect,
        registrySimple ? 1 : 0,
        Number(registryCardSize) || REGISTRY_CARD_SIZE.fallback,
        theme,
    ]);
    setRegistryMasonryCurrentScope(scope);
    setRegistryMasonryCurrentViewportWidth(viewportWidth);
    setRegistryMasonryCurrentTheme(theme);
    return scope;
}
function applyCachedRegistryMasonrySpan(card, scope=registryMasonryCurrentScope){
    if(typeof window !== 'undefined' && Number(window.innerWidth || 0) !== registryMasonryCurrentViewportWidth) return false;
    if(registryMasonryThemeKey() !== registryMasonryCurrentTheme) return false;
    const key = registryMasonrySpanCacheKey(card, scope);
    const span = key ? registryMasonrySpanCache.get(key) : null;
    if(!span || !card?.style?.setProperty) return false;
    registryMasonrySpanCache.delete(key);
    registryMasonrySpanCache.set(key, span);
    card.style.setProperty('--registry-masonry-span', String(span));
    if(card.dataset) delete card.dataset.registryMasonryDirty;
    return true;
}
function scheduleRegistryOverviewStatsLayout(){
    const origin = (typeof root !== 'undefined' && root) || (typeof document !== 'undefined' ? document : null);
    const shell = origin?.querySelector?.('.registry-overview-shell');
    if(!shell) return;
    if(typeof ResizeObserver === 'function'){
        if(!registryOverviewStatsLayoutObserver){
            setRegistryOverviewStatsLayoutObserver(new ResizeObserver(() => { syncRegistryOverviewStatsLayout(); }));
        }
        registryOverviewStatsLayoutObserver.disconnect();
        registryOverviewStatsLayoutObserver.observe(shell);
    }
    syncRegistryOverviewStatsLayout();
}
function updateRegistryMasonryCards(cards=[], grid){
    if(!grid || !cards.length || !registryMasonryGridIsMeasurable(grid)) return;
    const candidates = cards.filter(card => card
        && !card.classList.contains('registry-virtual-spacer')
        && (!card.style.getPropertyValue('--registry-masonry-span') || card.dataset.registryMasonryDirty === 'true'));
    if(!candidates.length) return;
    const gridStyle = getComputedStyle(grid);
    const rowHeight = Math.max(1, parseFloat(gridStyle.gridAutoRows) || 1);
    const rowGap = Math.max(0, Number.parseFloat(gridStyle.rowGap) || 0);
    const requiredGap = Math.max(0, Number.parseFloat(gridStyle.getPropertyValue('--registry-masonry-gap')) || 10), cacheScope = registryMasonryScopeFor(grid, gridStyle);
    // 【修复 masonry 测量塌陷】测量态（grid-row:auto + 固定行轨道）会让整块网格瞬时塌陷，
    // getBoundingClientRect 强制回流时浏览器可能把 scrollTop 钳回顶部——浏览中“跳回顶部”的元凶之一。
    // 测量前记录滚动容器位置，跨度回填完成后立即恢复。
    const measureScrollRoot = grid.closest('.registry-assets-scroll');
    const savedMeasureScrollTop = measureScrollRoot ? measureScrollRoot.scrollTop : 0;
    // Measure intrinsic card height outside the assigned span. Metadata-backed
    // image ratios keep this stable even while the preview URL is deferred.
    candidates.forEach(card => { card.dataset.registryMasonryMeasuring = 'true'; });
    const measurements = candidates.map(card => ({
        card,
        height: Math.max(1, card.getBoundingClientRect().height),
    }));
    measurements.forEach(({card}) => {
        delete card.dataset.registryMasonryMeasuring;
        delete card.dataset.registryMasonryDirty;
    });
    measurements.forEach(({card, height}) => {
        const span = Math.max(1, Math.ceil((height + requiredGap) / (rowHeight + rowGap))); rememberRegistryMasonrySpan(card, span, cacheScope);
        if(card.style.getPropertyValue('--registry-masonry-span') !== String(span)){
            card.style.setProperty('--registry-masonry-span', String(span));
        }
    });
    // 跨度回填完成后，若测量态塌陷已把滚动位置钳走，立即恢复到测量前位置。
    if(measureScrollRoot && savedMeasureScrollTop > 0 && measureScrollRoot.scrollTop !== savedMeasureScrollTop){
        measureScrollRoot.scrollTop = savedMeasureScrollTop;
    }
}
function restoreCachedRegistryMasonrySpans(){
    const preparedScope = registryMasonryPreparedFolderScope;
    setRegistryMasonryPreparedFolderScope(null);
    const content = root.querySelector('.registry-content');
    if(!content?.classList?.contains('registry-layout-grid')) return 0;
    const grid = content.querySelector('.registry-grid');
    if(!grid || grid.classList?.contains('registry-grid-virtualized')) return 0;
    const preparedScopeIsCurrent = preparedScope
        && preparedScope.layout === registryLayout
        && preparedScope.aspect === registryAspect
        && preparedScope.simple === Boolean(registrySimple)
        && preparedScope.cardSize === (Number(registryCardSize) || REGISTRY_CARD_SIZE.fallback)
        && (typeof window === 'undefined' ? 0 : Number(window.innerWidth || 0)) === registryMasonryCurrentViewportWidth
        && registryMasonryThemeKey() === registryMasonryCurrentTheme;
    const scope = preparedScopeIsCurrent ? preparedScope.scope : registryMasonryScopeFor(grid, getComputedStyle(grid));
    let restored = 0;
    grid.querySelectorAll('.registry-card').forEach(card => {
        if(card?.dataset?.registryCard && applyCachedRegistryMasonrySpan(card, scope)) restored += 1;
    });
    return restored;
}
function remeasureRegistryMasonryGrid(grid){
    if(!grid || grid.classList?.contains('registry-grid-virtualized') || grid.classList?.contains('registry-masonry-fallback')) return;
    const cards = [...grid.querySelectorAll(':scope > .registry-card')];
    cards.forEach(card => { card.dataset.registryMasonryDirty = 'true'; });
    updateRegistryMasonryCards(cards, grid);
}

export { applyCachedRegistryMasonrySpan, assetOrganizeAskConflict, assetOrganizeErrorText, assetOrganizeLeafName };
export { assetOrganizeRequestUrl, assetOrganizeRevealReason, assetPreviewUrl, assetPreviewVersionFingerprint };
export { clearRegistryPreviewWarmUrls, closeAssetOrganizeMenu, disconnectRegistryPreviewScheduling };
export { queueRegistryPreviewCold, registryBoardGroupKey, registryGroupIsCollapsed };
export { registryGroupStructureProjection, registryMasonryEntryIsMeasurable, registryMasonryScopeFor };
export { registryMasonryThemeKey, registryStructurePresentationKey, registryVersionStructureProjection };
export { remeasureRegistryMasonryGrid, restoreCachedRegistryMasonrySpans, scheduleRegistryOverviewStatsLayout };
export { syncRegistryDeletingCardDom, updateRegistryMasonryCards };
