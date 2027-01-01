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

import {formatDate, formatFileSize} from './formatters.js';
import {gwCall} from './domain-gate.js';
import {REGISTRY_CARD_SIZE, REGISTRY_PREVIEW_PLACEHOLDER} from './registry-constants.js';
import {registryModifiedLabel, registrySourceNames} from './registry-filters-folder.js';
import {registryVisualType} from './registry-filters-query.js';
import {refreshIcons} from './registry-filters-rack.js';
import {assetThumb} from './registry-filters-source.js';
import {registryCardFormatLabel} from './registry-filters-structure.js';
import {activeRegistryVisibleAssets, setStatus} from './registry-filters-tree.js';
import {registryAssetTypeLabel, registryVirtualizationEnabled} from './registry-filters.js';
import {registryVirtualItemsForActiveBoard} from './registry-grid-board.js';
import {registryAssetTypeIcon, registryMediaAspectStyle, registryVirtualRange, restoreRegistryVirtualScroll} from './registry-grid-folder.js';
import {remeasureRegistryMasonryGrid} from './registry-grid-group.js';
import {observeRegistryVirtualCards, pumpRegistryPreviewQueue, scheduleRegistryPreviewImages, scheduleRegistryVirtualRemeasure, updateRegistryVirtualWindow} from './registry-grid-query.js';
import {isRegistryPreviewInViewport} from './registry-grid-structure.js';
import {captureRegistryPreviewImages, clearRegistryPreviewRetryTimer, clearRegistryPreviewWatchdog, deferRegistryPreviewThumb, registryVirtualStateKey, restoreRegistryPreviewImages} from './registry-grid.js';
import {escapeAttr, escapeHtml, registryPreviewInFlight, registryVirtualHeightCache} from './registry-helpers.js';
import {scheduleRegistryMasonryLayout} from './registry-selection.js';
import {root} from './registry-session.js';
import {registryAssets, selectedRegistryAssetId} from './registry-state-group.js';
import {REGISTRY_PREVIEW_RETRY_BASE_MS, REGISTRY_PREVIEW_RETRY_MAX, registryAspect, registrySelectedIds, registrySessionSuspended} from './registry-state-structure.js';
import {registryCardSize, registryCardSizeLayoutFrame, registryCardSizeSaveTimer, registryCardSizeVirtualMeasureRevision, registryLayout, registryPreviewInteractionCount, registryPreviewQueue, registryPreviewRetryTimers, registryPreviewScheduleRevision, registryVirtualScrollCleanup, setRegistryCardSize, setRegistryCardSizeLayoutFrame, setRegistryCardSizeSaveTimer, setRegistryCardSizeVirtualMeasureRevision, setRegistryPreviewInteractionCount, setRegistryPreviewRetryTimers, setRegistryVirtualHeightCacheMode, setRegistryVirtualScrollCleanup, setRegistryVirtualState} from './registry-state.js';
import {registryVirtualGridMarkup, registryVirtualLayout, renderRegistryCard, syncRegistryStandardCardInPlace} from './registry-tree-board.js';
import {registrySourcePath, renderRegistryListRow} from './registry-tree-structure.js';

function beginRegistryPreviewInteraction(){
    setRegistryPreviewInteractionCount(registryPreviewInteractionCount + (1));
    let released = false;
    return () => {
        if(released) return;
        released = true;
        setRegistryPreviewInteractionCount(Math.max(0, registryPreviewInteractionCount - 1));
        if(registryPreviewInteractionCount === 0) pumpRegistryPreviewQueue();
    };
}
function scheduleRegistryVirtualWindow(){
    registryVirtualScrollCleanup?.();
    setRegistryVirtualScrollCleanup(null);
    const grid = root.querySelector('[data-registry-virtual-grid]');
    const scrollRoot = grid?.closest('.registry-assets-scroll');
    if(!grid || !scrollRoot) return;
    let frame = 0;
    const onScroll = () => {
        if(frame) return;
        frame = requestAnimationFrame(() => {
            frame = 0;
            updateRegistryVirtualWindow();
        });
    };
    scrollRoot.addEventListener('scroll', onScroll, {passive:true});

    let resizeObserver = null;
    if(typeof ResizeObserver === 'function'){
        let lastObservedWidth = scrollRoot.clientWidth || 0;
        resizeObserver = new ResizeObserver((entries) => {
            const entry = entries[0];
            const currentWidth = entry?.contentRect?.width || scrollRoot.clientWidth || 0; if((typeof registrySessionSuspended !== 'undefined' && registrySessionSuspended) || currentWidth <= 0 || (entry?.contentRect && entry.contentRect.height <= 0)) return;
            if(Math.abs(currentWidth - lastObservedWidth) >= 1){
                lastObservedWidth = currentWidth;
                updateRegistryVirtualWindow(true);
            }
        });
        resizeObserver.observe(scrollRoot);
    }

    setRegistryVirtualScrollCleanup(() => {
        scrollRoot.removeEventListener('scroll', onScroll);
        resizeObserver?.disconnect?.();
        if(frame) cancelAnimationFrame(frame);
    });
    observeRegistryVirtualCards(grid);
    requestAnimationFrame(() => scheduleRegistryVirtualRemeasure());
}
function syncRegistryCardsInPlace(){
    // 只同步现有卡片的可见 DOM；卡片身份和网格节点保持不变，避免滚动位置漂移。
    let previewChanged = false;
    let iconsChanged = false, layoutChanged = false;
    document.querySelectorAll('[data-registry-card]').forEach(card => {
        const item = registryAssets.find(value => value.id === card.dataset.registryCard);
        if(!item) return;
        [...card.classList].forEach(className => {
            if(className.startsWith('asset-type-')) card.classList.remove(className);
        });
        card.classList.add(`asset-type-${registryVisualType(item)}`);
        card.classList.toggle('active', item.id === selectedRegistryAssetId);
        card.classList.toggle('selected', registrySelectedIds.has(item.id));
        card.setAttribute('aria-label', `查看资产 ${item.name || 'asset'}`);
        const nameNode = card.querySelector('[data-registry-card-name]');
        if(nameNode){
            const name = item.name || 'asset';
            if(nameNode.textContent !== name) nameNode.textContent = name;
            nameNode.setAttribute('title', name);
        }
        const checkbox = card.querySelector('[data-registry-check]');
        if(checkbox){
            checkbox.checked = registrySelectedIds.has(item.id);
            checkbox.setAttribute('aria-label', `选择 ${item.name || 'asset'}`);
        }
        const formatNode = card.querySelector('.registry-card-format');
        if(formatNode){
            const format = registryCardFormatLabel(item);
            formatNode.textContent = format;
            formatNode.setAttribute('aria-label', `文件格式 ${format}`);
        }
        const stdSync = syncRegistryStandardCardInPlace(card, item);
        if(stdSync.layoutChanged) layoutChanged = true;
        if(stdSync.iconsChanged) iconsChanged = true;
        const mediaMeta = card.querySelector('.asset-card-meta');
        if(mediaMeta){
            const values = mediaMeta.querySelectorAll('span');
            if(values[0]) values[0].textContent = registryAssetTypeLabel(item);
            if(values[1]) values[1].textContent = formatDate(item.created_at);
        }
        const sourceNode = registryAspect === 'square' ? card.querySelector('.registry-card-source') : null;
        if(sourceNode){
            const names = registrySourceNames(item);
            const label = names.join(' · ');
            const labelNode = sourceNode.querySelector(':scope > span');
            const countNode = sourceNode.querySelector(':scope > em');
            sourceNode.title = label;
            if(labelNode?.textContent !== label || Boolean(countNode) !== (names.length > 1)){
                sourceNode.innerHTML = `<i data-lucide="${names.length > 1 ? 'database-zap' : 'database'}"></i><span>${escapeHtml(label)}</span>${names.length > 1 ? `<em>${names.length} 库</em>` : ''}`;
                iconsChanged = true;
            }
        }
        const listTypeNode = card.querySelector('.registry-list-type');
        if(listTypeNode){
            const label = registryAssetTypeLabel(item);
            if(listTypeNode.textContent.trim() !== label){
                listTypeNode.innerHTML = `<i data-lucide="${escapeAttr(registryAssetTypeIcon(item))}"></i>${escapeHtml(label)}`;
                iconsChanged = true;
            }
        }
        const listCells = [...card.children];
        if(card.classList.contains('registry-list-row')){
            if(listCells[3]) listCells[3].textContent = formatFileSize(item.size || 0);
            if(listCells[4]) listCells[4].textContent = registryModifiedLabel(item);
            const tagsNode = card.querySelector('.registry-list-tags');
            if(tagsNode){
                const tags = Array.isArray(item.tags) ? item.tags : [];
                const visibleTags = tags.slice(0, 4);
                tagsNode.innerHTML = `${visibleTags.map(tag => `<em>${escapeHtml(tag.name || tag.tag || String(tag))}</em>`).join('') || '<small>—</small>'}${tags.length > visibleTags.length ? `<small>+${tags.length - visibleTags.length}</small>` : ''}`;
            }
            const pathNode = card.querySelector('.registry-list-path');
            if(pathNode){
                const names = registrySourceNames(item);
                pathNode.title = `${names.join(' · ')} / ${registrySourcePath(item)}`;
                const pathLabel = pathNode.querySelector(':scope > span');
                if(pathLabel) pathLabel.textContent = names.join(' · ');
            }
        }
        const thumb = card.querySelector('.asset-thumb, .registry-list-thumb');
        if(thumb){
            const nextTemplate = document.createElement('template');
            nextTemplate.innerHTML = `<div>${deferRegistryPreviewThumb(assetThumb(item))}</div>`;
            const nextMedia = nextTemplate.content.firstElementChild;
            const currentSources = [...thumb.children]
                .filter(node => !node.classList.contains('registry-card-selection-overlay'))
                .map(node => node.dataset?.registryPreviewSrc || node.getAttribute('src') || node.textContent || '');
            const nextSources = nextMedia ? [...nextMedia.children].map(node => node.dataset?.registryPreviewSrc || node.getAttribute('src') || node.textContent || '') : [];
            const nextAspect = registryMediaAspectStyle(item);
            if(nextAspect) thumb.setAttribute('style', nextAspect); else thumb.removeAttribute('style');
            if(currentSources.join('\u001f') !== nextSources.join('\u001f')){
                const overlay = thumb.querySelector('.registry-card-selection-overlay');
                [...thumb.children].forEach(node => { if(node !== overlay) node.remove(); });
                if(nextMedia){
                    [...nextMedia.children].forEach(node => {
                        if(node.classList.contains('registry-card-selection-overlay')) return;
                        thumb.insertBefore(document.importNode(node, true), overlay || null);
                    });
                }
                previewChanged = true;
            }
        }
    });
    if(layoutChanged){ registryVirtualHeightCache.clear(); setRegistryVirtualHeightCacheMode(''); }
    if(previewChanged) scheduleRegistryPreviewImages();
    if(iconsChanged) refreshIcons();
}
function insertPendingRegistryCards(newItems=[], context){
    // DOM 层前插：只为“当前显示列表会包含”的新素材建卡（自定义看板有类型/来源过滤），
    // 复用既有卡片模板 insertBefore 到当前第一张卡片之前；严禁整体 render()、严禁替换既有卡片节点。
    if(!newItems.length || !context) return;
    const displayIds = new Set(activeRegistryVisibleAssets().map(item => item.id));
    const domIds = new Set([...context.scrollRoot.querySelectorAll('[data-registry-card]')].map(node => node.dataset.registryCard || ''));
    const container = context.firstCard.parentNode;
    if(!container) return;
    let anchor = context.firstCard;
    let insertedAny = false;
    newItems.forEach(item => {
        if(!displayIds.has(item.id) || domIds.has(item.id)) return;
        const markup = (registryLayout === 'list' ? renderRegistryListRow(item) : renderRegistryCard(item)).trim();
        const template = document.createElement('template');
        template.innerHTML = markup;
        const node = template.content.firstElementChild;
        if(!node) return;
        container.insertBefore(node, anchor);
        anchor = node;
        domIds.add(item.id);
        insertedAny = true;
    });
    if(!insertedAny) return;
    // 与现有渲染一致的后处理：图标、masonry span、懒加载预览观察；不动滚动位置、不抢焦点
    refreshIcons();
    const bootSkeleton = document.getElementById('assetManagerBootSkeleton');
    if(bootSkeleton) bootSkeleton.hidden = true;
    scheduleRegistryMasonryLayout();
    scheduleRegistryPreviewImages();
}
function scheduleRegistryPreviewRetry(image, options={}){
    if(!image || !image.isConnected) return false;
    if(image.hasAttribute?.('data-registry-cache-only')) return false;
    const currentSrc = String(image.getAttribute?.('src') || image.src || '');
    if(!currentSrc || currentSrc === REGISTRY_PREVIEW_PLACEHOLDER || !currentSrc.includes('/api/media-preview')) return false;
    if(currentSrc.includes('cache_only=1')) return false;
    const maxRetries = Number.isFinite(options.maxRetries) ? options.maxRetries : REGISTRY_PREVIEW_RETRY_MAX;
    const baseDelayMs = Number.isFinite(options.baseDelayMs) ? options.baseDelayMs : REGISTRY_PREVIEW_RETRY_BASE_MS;
    const attempts = Number(image.dataset.registryPreviewRetryCount || 0);
    if(attempts >= maxRetries) return false;
    const entry = typeof registryPreviewInFlight !== 'undefined'
        ? [...registryPreviewInFlight].find(candidate => candidate.image === image)
        : null;
    clearRegistryPreviewWatchdog(image);
    clearRegistryPreviewRetryTimer(image);
    const nextAttempt = attempts + 1;
    image.dataset.registryPreviewRetryCount = String(nextAttempt);
    image.dataset.registryPreviewLoaded = 'false';
    image.dataset.registryPreviewQueued = 'false';
    image.setAttribute('aria-busy', 'true');
    image.setAttribute('src', REGISTRY_PREVIEW_PLACEHOLDER);
    if(entry && !entry.settled){
        entry.retrying = true;
        entry.finish(undefined);
    }
    const revision = typeof registryPreviewScheduleRevision === 'number' ? registryPreviewScheduleRevision : 0;
    const delayMs = Math.min(2000, baseDelayMs * Math.pow(2, nextAttempt - 1));
    const timer = setTimeout(() => {
        if(registryPreviewRetryTimers instanceof Map) registryPreviewRetryTimers.delete(image);
        if(!image.isConnected) return;
        if(typeof registryPreviewScheduleRevision === 'number' && revision !== registryPreviewScheduleRevision) return;
        if(image.closest?.('.registry-assets-scroll') && !isRegistryPreviewInViewport(image)){
            image.dataset.registryPreviewVisible = 'false';
            image.dataset.registryPreviewSrc = currentSrc;
            image.dataset.registryPreviewLoaded = 'false';
            image.removeAttribute('aria-busy');
            return;
        }
        image.dataset.registryPreviewVisible = 'true';
        image.dataset.registryPreviewSrc = currentSrc;
        image.dataset.registryPreviewQueued = 'true';
        registryPreviewQueue.push(image);
        pumpRegistryPreviewQueue();
    }, delayMs);
    if(!(registryPreviewRetryTimers instanceof Map)) ((__gw_new) => (setRegistryPreviewRetryTimers(__gw_new), __gw_new))(new Map());
    registryPreviewRetryTimers.set(image, {timer, source: currentSrc});
    return true;
}
function handleRegistryCardResizeWheel(event){
    if(!event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) return;
    const target = event.target;
    if(!target?.closest?.('[data-registry-zoom-area]')) return;
    if(!target.closest('.registry-content.registry-layout-grid')) return;
    event.preventDefault();
    setRegistryCardSize(Math.max(REGISTRY_CARD_SIZE.min, Math.min(REGISTRY_CARD_SIZE.max, registryCardSize + (event.deltaY > 0 ? -12 : 12))));
    root.querySelectorAll('.registry-content').forEach(node => node.style.setProperty('--registry-card-size', registryCardSize + 'px'));
    setRegistryCardSizeVirtualMeasureRevision(registryCardSizeVirtualMeasureRevision + (1));
    if(!registryCardSizeLayoutFrame){
        setRegistryCardSizeLayoutFrame(requestAnimationFrame(() => {
            setRegistryCardSizeLayoutFrame(0);
            if(root.querySelector('.registry-grid-virtualized')){
                updateRegistryVirtualWindow(true, true);
                const virtualMeasureRevision = registryCardSizeVirtualMeasureRevision;
                requestAnimationFrame(() => {
                    if(virtualMeasureRevision !== registryCardSizeVirtualMeasureRevision) return;
                    if(root.querySelector('.registry-grid-virtualized')) updateRegistryVirtualWindow(true, true);
                });
            } else {
                root.querySelectorAll('.registry-content.registry-layout-grid .registry-grid:not(.registry-grid-virtualized)').forEach(remeasureRegistryMasonryGrid);
                scheduleRegistryMasonryLayout();
            }
        }));
    }
    clearTimeout(registryCardSizeSaveTimer);
    setRegistryCardSizeSaveTimer(setTimeout(() => {
        gwCall('settings', 'saveRegistryViewSettings');
        const boundary = registryCardSize === REGISTRY_CARD_SIZE.min ? '（已到最小）' : registryCardSize === REGISTRY_CARD_SIZE.max ? '（已到最大）' : '';
        setStatus('预览大小 ' + registryCardSize + 'px' + boundary);
    }, 240));
}
function gwAssetVirtualGridRelayout(){
    updateRegistryVirtualWindow(true);
}
function appendRegistryAssetPageCards(items=[], context){
    // 【修复滚动跳顶】DOM 安全末尾追加：只为当前显示列表会包含的素材建卡（自定义看板有类型/来源过滤），
    // 复用既有卡片模板 appendChild 到网格末尾；严禁整体 render()、严禁替换既有卡片节点；
    // 后处理仅 refreshIcons + masonry span 调度 + 懒加载预览观察；不动滚动位置、不抢焦点。
    if(!items.length || !context) return 0;
    if(context.virtual){
        updateRegistryVirtualWindow(true);
        return 0;
    }
    const displayIds = new Set(activeRegistryVisibleAssets().map(item => item.id));
    const domIds = new Set([...context.scrollRoot.querySelectorAll('[data-registry-card]')].map(node => node.dataset.registryCard || ''));
    let inserted = 0;
    items.forEach(item => {
        if(!displayIds.has(item.id) || domIds.has(item.id)) return;
        const template = document.createElement('template');
        template.innerHTML = renderRegistryCard(item).trim();
        const node = template.content.firstElementChild;
        if(!node) return;
        context.grid.appendChild(node);
        domIds.add(item.id);
        inserted += 1;
    });
    if(!inserted) return 0;
    refreshIcons();
    const bootSkeleton = document.getElementById('assetManagerBootSkeleton');
    if(bootSkeleton) bootSkeleton.hidden = true;
    scheduleRegistryMasonryLayout();
    scheduleRegistryVirtualWindow();
    scheduleRegistryPreviewImages();
    return inserted;
}
function promoteRegistryGridToVirtual(){

    // 只把网格容器内部结构换成虚拟窗口，筛选栏/侧栏/滚动容器节点全部保留，
    // 严禁调用全局 render() 整树重建，因此不会出现翻页闪跳。
    const scrollRoot = root.querySelector('.registry-assets-scroll');
    const grid = scrollRoot?.querySelector?.(':scope > .registry-grid');
    if(!scrollRoot || !grid || grid.classList.contains('registry-grid-virtualized')) return false;
    const {board, items} = registryVirtualItemsForActiveBoard();
    if(!registryVirtualizationEnabled(items, board)) return false;
    const previousScrollTop = scrollRoot.scrollTop;
    const scrollRect = scrollRoot.getBoundingClientRect();
    let anchorId = '';
    let anchorOffset = 0;
    for(const card of grid.querySelectorAll(':scope > .registry-card[data-registry-card]')){
        const cardRect = card.getBoundingClientRect();
        if(cardRect.bottom <= scrollRect.top + 1) continue;
        anchorId = String(card.dataset.registryCard || '');
        anchorOffset = cardRect.top - scrollRect.top;
        break;
    }
    const registryPreviewCache = captureRegistryPreviewImages();
    const width = Math.max(320, grid.clientWidth || scrollRoot.clientWidth || 0);
    const layout = registryVirtualLayout(items, width);
    const range = registryVirtualRange(items, layout, previousScrollTop, scrollRoot.clientHeight || 650);
    const template = document.createElement('template');
    template.innerHTML = registryVirtualGridMarkup(items, layout, range).trim();
    const nextGrid = template.content.firstElementChild;
    if(!nextGrid) return false;
    grid.replaceWith(nextGrid);
    setRegistryVirtualState({
        ...layout,
        width,
        key:registryVirtualStateKey(items),
        start:range.start,
        end:range.end,
    });
    restoreRegistryPreviewImages(registryPreviewCache);
    refreshIcons();
    // 先恢复 scrollTop 再按锚点卡片微调，保证升级前后视口停留位置一致。
    scrollRoot.scrollTop = previousScrollTop;
    restoreRegistryVirtualScroll(scrollRoot, previousScrollTop, anchorId, anchorOffset);
    scheduleRegistryVirtualWindow();
    scheduleRegistryPreviewImages();
    return true;
}

export { appendRegistryAssetPageCards, beginRegistryPreviewInteraction, gwAssetVirtualGridRelayout };
export { handleRegistryCardResizeWheel, insertPendingRegistryCards, promoteRegistryGridToVirtual };
export { scheduleRegistryPreviewRetry, scheduleRegistryVirtualWindow, syncRegistryCardsInPlace };
