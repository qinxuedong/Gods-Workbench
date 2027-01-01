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

import {gwCall} from './domain-gate.js';
import {REGISTRY_PREVIEW_CONCURRENCY, REGISTRY_PREVIEW_PLACEHOLDER, REGISTRY_PREVIEW_ROOT_MARGIN, REGISTRY_PREVIEW_SCROLL_AHEAD_COUNT, REGISTRY_PREVIEW_SCROLL_PRELOAD_INTERVAL_MS} from './registry-constants.js';
import {refreshIcons} from './registry-filters-rack.js';
import {observeRegistryPreviewWatchdogs} from './registry-filters-source.js';
import {recordRegistryCacheFirstHit, registryVirtualizationEnabled} from './registry-filters.js';
import {registryVirtualItemsForActiveBoard} from './registry-grid-board.js';
import {registryVirtualRange} from './registry-grid-folder.js';
import {applyRegistryVirtualPreviewAspect, cancelOffscreenRegistryPreviewRetries, clearRegistryPreviewObservers} from './registry-grid-structure.js';
import {captureRegistryPreviewImages, registryVirtualStateKey, rememberRegistryPreviewWarmUrl, restoreRegistryPreviewImages, takeRegistryPreviewImage} from './registry-grid.js';
import {registryPreviewInFlight} from './registry-helpers.js';
import {root} from './registry-session.js';
import {registrySessionSuspended} from './registry-state-structure.js';
import {registryPreviewActive, registryPreviewInteractionCount, registryPreviewObserver, registryPreviewQueue, registryPreviewScheduleRevision, registryVirtualObserver, registryVirtualRemeasureFrame, registryVirtualState, setRegistryPreviewActive, setRegistryPreviewFallbackCleanup, setRegistryPreviewObserver, setRegistryVirtualObserver, setRegistryVirtualRemeasureFrame, setRegistryVirtualState} from './registry-state.js';
import {registryVirtualGridMarkup, registryVirtualLayout} from './registry-tree-board.js';

function updateRegistryVirtualWindow(force=false, skipMeasurements=false){ if(typeof registrySessionSuspended !== 'undefined' && registrySessionSuspended) return false;
    const grid = root.querySelector('[data-registry-virtual-grid]');
    const scrollRoot = grid?.closest('.registry-assets-scroll');
    if(!grid || !scrollRoot) return false;
    const {board, items} = registryVirtualItemsForActiveBoard();
    if(!registryVirtualizationEnabled(items, board)) return false;
    const width = Math.max(320, grid.clientWidth || scrollRoot.clientWidth || root.querySelector('.registry-content')?.clientWidth || window.innerWidth || 1024);
    const key = registryVirtualStateKey(items);
    const canReuseLayout = !force
        && registryVirtualState.key === key
        && registryVirtualState.itemLayouts?.length === items.length
        && Math.abs(Number(registryVirtualState.width || 0) - width) < 1;
    const oldState = registryVirtualState;
    const anchorIndex = force && oldState.key === key
        ? oldState.itemLayouts.findIndex(position => position.top + position.height > scrollRoot.scrollTop)
        : -1;
    const anchorOffset = anchorIndex >= 0 ? oldState.itemLayouts[anchorIndex].top - scrollRoot.scrollTop : 0;
    const layout = canReuseLayout ? oldState : registryVirtualLayout(items, width, !skipMeasurements);
    const adjustedScrollTop = anchorIndex >= 0 && layout.itemLayouts[anchorIndex]
        ? Math.max(0, layout.itemLayouts[anchorIndex].top - anchorOffset) : scrollRoot.scrollTop;
    const range = registryVirtualRange(items, layout, adjustedScrollTop, scrollRoot.clientHeight || 650);
    const sameWindow = !force
        && registryVirtualState.key === key
        && registryVirtualState.start === range.start
        && registryVirtualState.end === range.end
        && registryVirtualState.cols === layout.cols
        && Math.abs(Number(registryVirtualState.width || 0) - width) < 1
        && Math.abs(Number(registryVirtualState.totalHeight || 0) - layout.totalHeight) < 1;
    if(sameWindow) return false;
    const registryPreviewCache = captureRegistryPreviewImages();
    grid.style.setProperty('--registry-virtual-height', `${layout.totalHeight.toFixed(2)}px`);
    if(grid.ownerDocument?.createElement && typeof grid.insertBefore === 'function'){
        const template = grid.ownerDocument.createElement('template');
        template.innerHTML = registryVirtualGridMarkup(items, layout, range);
        const nextGrid = template.content.querySelector('[data-registry-virtual-grid]');
        if(nextGrid){
            const currentCards = new Map([...grid.querySelectorAll(':scope > .registry-card[data-registry-card]')]
                .map(card => [String(card.dataset.registryCard || ''), card]));
            const nextCards = [...nextGrid.querySelectorAll(':scope > .registry-card[data-registry-card]')];
            const wantedKeys = new Set(nextCards.map(card => String(card.dataset.registryCard || '')));
            const nextTopSpacer = nextGrid.querySelector(':scope > [data-registry-virtual-spacer="top"]');
            const nextBottomSpacer = nextGrid.querySelector(':scope > [data-registry-virtual-spacer="bottom"]');
            let topSpacer = grid.querySelector(':scope > [data-registry-virtual-spacer="top"]');
            let bottomSpacer = grid.querySelector(':scope > [data-registry-virtual-spacer="bottom"]');
            if(!topSpacer && nextTopSpacer){
                topSpacer = nextTopSpacer;
                grid.insertBefore(topSpacer, grid.firstChild);
            }
            if(!bottomSpacer && nextBottomSpacer){
                bottomSpacer = nextBottomSpacer;
                grid.append(bottomSpacer);
            }
            if(topSpacer && nextTopSpacer) topSpacer.style.height = nextTopSpacer.style.height;
            if(bottomSpacer && nextBottomSpacer) bottomSpacer.style.height = nextBottomSpacer.style.height;
            currentCards.forEach((card, id) => {
                if(!wantedKeys.has(id)) card.remove();
            });
            const desiredCards = nextCards.map(nextCard => {
                const id = String(nextCard.dataset.registryCard || '');
                const currentCard = currentCards.get(id);
                if(!currentCard) return nextCard;
                ['--registry-virtual-left','--registry-virtual-top','--registry-virtual-width'].forEach(property => {
                    const value = nextCard.style.getPropertyValue(property);
                    if(currentCard.style.getPropertyValue(property) !== value) currentCard.style.setProperty(property, value);
                });
                return currentCard;
            });
            let reference = bottomSpacer;
            for(let index = desiredCards.length - 1; index >= 0; index -= 1){
                const card = desiredCards[index];
                if(card.parentElement !== grid || card.nextElementSibling !== reference) grid.insertBefore(card, reference);
                reference = card;
            }
            if(topSpacer && grid.firstElementChild !== topSpacer) grid.insertBefore(topSpacer, grid.firstChild);
            if(bottomSpacer && bottomSpacer.parentElement !== grid) grid.append(bottomSpacer);
        }
    }
    // 键控差分替代旧的 grid.innerHTML = 整窗重建路径，保留仍在窗口内的卡片实例。
    restoreRegistryPreviewImages(registryPreviewCache);
    grid.querySelectorAll('img[data-registry-preview-loaded="true"]').forEach(applyRegistryVirtualPreviewAspect);
    setRegistryVirtualState({
        ...layout,
        width,
        key,
        start:range.start,
        end:range.end,
    });
    refreshIcons();
    scrollRoot.scrollTop = adjustedScrollTop;
    observeRegistryVirtualCards(grid);
    scheduleRegistryPreviewImages();
    return true;
}
function observeRegistryVirtualCards(grid){
    registryVirtualObserver?.disconnect?.();
    setRegistryVirtualObserver(null);
    if(!grid || typeof ResizeObserver !== 'function') return;
    setRegistryVirtualObserver(new ResizeObserver(() => scheduleRegistryVirtualRemeasure()));
    grid.querySelectorAll(':scope > .registry-card[data-registry-card]').forEach(card => registryVirtualObserver.observe(card));
}
function scheduleRegistryVirtualRemeasure(){ if(typeof registrySessionSuspended !== 'undefined' && registrySessionSuspended) return;
    if(registryVirtualRemeasureFrame) return;
    setRegistryVirtualRemeasureFrame(requestAnimationFrame(() => {
        setRegistryVirtualRemeasureFrame(0); if(typeof registrySessionSuspended !== 'undefined' && registrySessionSuspended) return;
        const grid = root.querySelector('[data-registry-virtual-grid]');
        if(!grid) return;
        const {items} = registryVirtualItemsForActiveBoard();
        const positions = new Map(items.map((item, index) => [String(item.id || ''), registryVirtualState.itemLayouts?.[index]]));
        const changed = [...grid.querySelectorAll(':scope > .registry-card[data-registry-card]')].some(card => {
            const position = positions.get(String(card.dataset.registryCard || ''));
            return position && Math.abs(card.getBoundingClientRect().height - position.height) > 1;
        });
        if(changed) updateRegistryVirtualWindow(true);
    }));
}
function pumpRegistryPreviewQueue(){ if(typeof registrySessionSuspended !== 'undefined' && registrySessionSuspended) return;

    // 不清扫会让泄漏的槽位占满并发上限、队列永久卡死（改前即存在的缺陷，本票修复）。
    for(const entry of registryPreviewInFlight){
        if(!entry.image.isConnected) entry.finish(undefined);
    }
    if(registryPreviewInteractionCount > 0) return;
    while(registryPreviewActive < REGISTRY_PREVIEW_CONCURRENCY && registryPreviewQueue.length){
        const image = takeRegistryPreviewImage(); if(!image) break;
        if(!image.isConnected) continue;
        const source = String(image.dataset.registryPreviewSrc || '');
        image.removeAttribute('data-registry-preview-src');
        image.removeAttribute('aria-busy');
        image.dataset.registryPreviewQueued = 'false';
        image.dataset.registryPreviewLoaded = 'true';
        if(!source) continue;
        setRegistryPreviewActive(registryPreviewActive + (1));
        const entry = {image, source, cold:image.dataset.registryPreviewCold === 'true', settled:false, cancelled:false, onLoad:null, onError:null};
        entry.finish = (success) => {
            if(entry.settled) return;
            entry.settled = true;
            registryPreviewInFlight.delete(entry);
            setRegistryPreviewActive(Math.max(0, registryPreviewActive - 1));
            image.removeEventListener?.('load', entry.onLoad);
            image.removeEventListener?.('error', entry.onError);

            // 断连节点跳过 aspect/remeasure 副作用（槽位照常释放）。
            if(image.isConnected){ if(entry.retrying){ pumpRegistryPreviewQueue(); return; }
                if(entry.cancelled){
                    image.setAttribute('src', REGISTRY_PREVIEW_PLACEHOLDER);
                    image.dataset.registryPreviewSrc = source;
                    image.dataset.registryPreviewQueued = 'false';
                    image.dataset.registryPreviewLoaded = 'false';
                    image.removeAttribute('aria-busy');
                    image.removeAttribute('data-registry-preview-failed');
                } else {
                    if(success === false) image.dataset.registryPreviewFailed = 'true';
                    else { image.removeAttribute('data-registry-preview-failed'); if(success === true && source.includes('cache_only=1') && typeof recordRegistryCacheFirstHit === 'function') recordRegistryCacheFirstHit(); }
                    finalizeRegistryPreviewLayout(image, source, success);
                }
            }
            pumpRegistryPreviewQueue();
        };
        entry.cancel = () => {
            if(entry.settled) return;
            entry.cancelled = true;
            entry.finish(undefined);
        };
        registryPreviewInFlight.add(entry);
        entry.onLoad = () => entry.finish(true);
        entry.onError = () => entry.finish(false);
        image.addEventListener('load', entry.onLoad, {once:true});
        image.addEventListener('error', entry.onError, {once:true});
        image.loading = 'eager'; image.src = source; // 可见性由队列控制，不叠加浏览器懒加载。
        if(image.complete && image.naturalWidth > 0 && image.currentSrc === image.src) queueMicrotask(() => entry.finish(true));
    }
}
function activateRegistryPreviewImage(image, priority=false){
    const source = String(image?.dataset?.registryPreviewSrc || '');
    if(!source || image.dataset.registryPreviewLoaded === 'true') return false; if(image.dataset.registryPreviewQueued === 'true'){ if(priority) image.dataset.registryPreviewVisible = 'true'; return false; }
    image.dataset.registryPreviewQueued = 'true'; image.dataset.registryPreviewVisible = String(priority);

    if(priority) registryPreviewQueue.unshift(image);
    else registryPreviewQueue.push(image);
    pumpRegistryPreviewQueue();
    return true;
}
function scheduleRegistryPreviewFallback(scrollRoot){
    let frame = 0;
    let preloadAhead = false;
    let lastScrollPreloadAt = Number.NEGATIVE_INFINITY;
    const activateVisible = (preloadOutsideViewport=false) => {
        const rootRect = scrollRoot.getBoundingClientRect();

        // window 视口的交集并用 rootMargin 同款 96px 提前量扩展；否则全部 defer
        // 都被当成「视口内」瞬间激活，视口优先与预载分支双双失效。
        const viewportTop = Math.max(rootRect.top, 0);
        const viewportBottom = Math.min(rootRect.bottom, window.innerHeight || 0);
        const viewTop = viewportTop - 96;
        const viewBottom = viewportBottom + 96; if(typeof cancelOffscreenRegistryPreviewRetries === 'function') cancelOffscreenRegistryPreviewRetries(viewTop, viewBottom);
        const previews = [...root.querySelectorAll('img[data-registry-preview-src]')]
            .filter(image => image.dataset.registryPreviewQueued !== 'true')
            .map(image => ({
                image,
                rect:image.getBoundingClientRect(),
            }))
            .filter(({rect}) => rect.right >= rootRect.left && rect.left <= rootRect.right);
        previews.forEach(({image,rect}) => {
            const inVisualViewport = rect.bottom >= viewportTop && rect.top <= viewportBottom;
            const visible = rect.bottom >= viewTop && rect.top <= viewBottom;

            if(visible) activateRegistryPreviewImage(image, inVisualViewport);
        });
        if(!preloadOutsideViewport) return;
        previews.filter(({rect}) => rect.top >= viewBottom)
            .sort((a,b) => a.rect.top - b.rect.top || a.rect.left - b.rect.left)
            .slice(0, REGISTRY_PREVIEW_SCROLL_AHEAD_COUNT)
            .forEach(({image}) => activateRegistryPreviewImage(image));
    };
    const scheduleVisible = (preloadOutsideViewport=false) => {
        if(preloadOutsideViewport) preloadAhead = true;
        if(frame) return;
        frame = requestAnimationFrame(() => {
            frame = 0;
            const shouldPreloadAhead = preloadAhead;
            preloadAhead = false;
            activateVisible(shouldPreloadAhead);
        });
    };
    const onScroll = () => scheduleVisible();
    const onWheel = event => {
        if(Number(event.deltaY || 0) <= 0){
            preloadAhead = false;
            lastScrollPreloadAt = Number.NEGATIVE_INFINITY;
            scheduleVisible();
            return;
        }
        const currentTime = performance.now();
        if(currentTime - lastScrollPreloadAt < REGISTRY_PREVIEW_SCROLL_PRELOAD_INTERVAL_MS) return;
        lastScrollPreloadAt = currentTime;
        scheduleVisible(true);
    };
    scrollRoot.addEventListener('scroll', onScroll, {passive:true});
    scrollRoot.addEventListener('wheel', onWheel, {passive:true});
    setRegistryPreviewFallbackCleanup(() => {
        scrollRoot.removeEventListener('scroll', onScroll);
        scrollRoot.removeEventListener('wheel', onWheel);
        if(frame) cancelAnimationFrame(frame);
        preloadAhead = false;
    });
    activateVisible();
}
function scheduleRegistryPreviewImages(){
    clearRegistryPreviewObservers();

    gwCall('lut', 'scheduleRegistryLutThumbs');
    const revision = registryPreviewScheduleRevision;
    requestAnimationFrame(() => {
        if(revision !== registryPreviewScheduleRevision) return;
        const scrollRoot = root.querySelector('.registry-assets-scroll');
        const images = [...root.querySelectorAll('img[data-registry-preview-src]')];
        if(!scrollRoot || !images.length) return;
        // Chromium can occasionally miss an observer notification while the
        // registry scroll container is being repainted. Keep the same
        // viewport-bounded scroll pass active even when the observer exists.
        observeRegistryPreviewWatchdogs(scrollRoot, revision); scheduleRegistryPreviewFallback(scrollRoot);
        if(typeof IntersectionObserver !== 'function'){
            return;
        }
        const deferredImages = images.filter(image => image.dataset.registryPreviewSrc);
        if(!deferredImages.length) return;
        const observer = new IntersectionObserver(entries => {
            if(registryPreviewObserver !== observer) return;
            entries.forEach(entry => {
                if(!entry.isIntersecting) return;
                const image = entry.target;
                activateRegistryPreviewImage(image, true);
                observer.unobserve(image);
            });
        }, {root:scrollRoot, rootMargin:REGISTRY_PREVIEW_ROOT_MARGIN});
        setRegistryPreviewObserver(observer);
        deferredImages.forEach(image => observer.observe(image));
    });
}
function finalizeRegistryPreviewLayout(image, source, success){
    // 成功缩略图记入会话热集合，仅在失败或纵横比实际更新时重测虚拟布局。
    if(success === true){
        rememberRegistryPreviewWarmUrl(image.getAttribute?.('src') || source);
    }
    const aspectChanged = success !== false
        && Boolean(image.closest?.('[data-registry-virtual-grid]'))
        && Boolean(applyRegistryVirtualPreviewAspect(image));
    if(success === false || aspectChanged){
        scheduleRegistryVirtualRemeasure();
    }
}

export { observeRegistryVirtualCards, pumpRegistryPreviewQueue, scheduleRegistryPreviewImages };
export { scheduleRegistryVirtualRemeasure, updateRegistryVirtualWindow };
