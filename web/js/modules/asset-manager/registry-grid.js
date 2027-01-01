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

import {gwCall, registryDeferredPreviewSource} from './domain-gate.js';
import {REGISTRY_CARD_META_CATEGORY_LABELS, REGISTRY_CARD_META_TAGS_STORAGE_KEY, REGISTRY_MASONRY_SPAN_CACHE_LIMIT, REGISTRY_PREVIEW_IMAGE_CACHE_LIMIT, REGISTRY_PREVIEW_PLACEHOLDER, sourceTagMeta} from './registry-constants.js';
import {escapeAttr, escapeHtml, registryMasonrySpanCache, registryPreviewImageCache, registryPreviewInFlight, registryPreviewWatchdogs} from './registry-helpers.js';
import {root} from './registry-session.js';
import {registryAssets, registryStatCategory, setRegistryDetail, setSelectedRegistryAssetId} from './registry-state-group.js';
import {REGISTRY_PREVIEW_WARM_URL_LIMIT, registryAspect, registryContentLabelBusy, registrySimple} from './registry-state-structure.js';
import {registryCardMetaTagsPrefs, registryCardSize, registryLayout, registryMasonryCurrentScope, registryMetaTagsPanelOpen, registryMetaTagsSaveError, registryPreviewQueue, registryPreviewQueueRevision, registryPreviewRetryTimers, registryPreviewWarmUrls, setRegistryCardMetaTagsPrefs, setRegistryPreviewQueue, setRegistryPreviewQueueRevision, setRegistryPreviewWarmUrls} from './registry-state.js';

function focusRegistryStructureMemberAfterRemoval(assetId){
    const id = String(assetId || '');
    requestAnimationFrame(() => {
        const card = [...root.querySelectorAll('[data-registry-card]')]
            .find(node => node.dataset.registryCard === id);
        card?.focus?.({preventScroll:true});
    });
}
function lutPreviewSourceUrl(item={}, source='registry'){
    const explicit = String(item?.url || item?.public_url || '').trim();
    if(explicit) return explicit;
    const assetId = String(item?.id || item?.asset_id || '').trim();
    if(source === 'registry' && assetId) return `/api/asset-registry/assets/${encodeURIComponent(assetId)}/media`;
    return '';
}
function registryVirtualHeightCacheKey(item, index=0, cacheMode=''){
    item = item || {};
    const width = Number(item?.width || item?.metadata?.width || 0);
    const height = Number(item?.height || item?.metadata?.height || 0);
    return `${cacheMode}:${String(item?.id || index)}:${String(item?.kind || item?.type || '')}:${width}x${height}:${String(item?.name || '')}`;
}
function registryPreviewCacheKey(image){
    const card = image.closest?.('[data-registry-card]');
    if(!card) return '';
    const imageIndex = [...card.querySelectorAll('img')].indexOf(image);
    return imageIndex < 0 ? '' : `${card.dataset.registryCard || ''}:${imageIndex}`;
}
function registryCardMetaTagStorage(storage){
    if(storage !== undefined) return storage;
    try { return typeof localStorage !== 'undefined' ? localStorage : null; } catch(_) { return null; }
}
function registryCardMetaTagCategoryKey(category=registryStatCategory){
    const raw = String(category || '').trim().toLowerCase();
    return raw || 'all';
}
function syncRegistryContentLabelBusyUi(){
    const busy = Boolean(registryContentLabelBusy);
    document.querySelectorAll('[data-registry-bulk-content-labels]').forEach(btn => {
        btn.disabled = busy;
        if(busy){
            btn.setAttribute('aria-busy', 'true');
            btn.title = 'VLM 自动打标任务正在运行，请稍候';
        } else {
            btn.removeAttribute('aria-busy');
            btn.title = '调用已配置的 VLM 视觉模型为所选素材自动生成中文内容标签';
        }
        const labelSpan = btn.querySelector('span');
        if(labelSpan) labelSpan.textContent = busy ? 'VLM 打标中…' : 'VLM 自动打标';
    });
}
function registryMasonrySpanCacheKey(card, scope=registryMasonryCurrentScope){
    const assetId = String(card?.dataset?.registryCard || '');
    const version = String(card?.dataset?.registryPreviewVersion || '');
    return assetId && version && scope ? `${scope}:${assetId}:${version}` : '';
}
function openRegistryStructureNonImageFallback(assets=[], currentAssetId='', trigger=null){
    const current = assets.find(asset => asset.id === currentAssetId) || assets[0];
    if(!current) return;
    setSelectedRegistryAssetId(current.id);
    setRegistryDetail(current);
    gwCall('preview', 'showDetailPreview', 'registry', current.id, {
        items:assets,
        returnFocus:trigger || document.activeElement,
    });
}
function ensureRegistryPreviewWarmUrls(){
    if(!(registryPreviewWarmUrls instanceof Set)) ((__gw_new) => (setRegistryPreviewWarmUrls(__gw_new), __gw_new))(new Set());
    return registryPreviewWarmUrls;
}
function registryAssetPreviewPolicyAttr(item={}, kind=''){
    // 离线来源强制仅读缓存；在线视频保留缓存优先避免慢抽帧堵队列；在线图片直连 /api/media-preview 一次命中或出图。
    if(item.root_availability === 'offline') return ' data-registry-cache-only';
    if(item.root_availability === 'available' && kind === 'video') return ' data-registry-cache-first';
    return '';
}
function withPreviewFallbackUrl(src='', image=null){
    const raw = String(src || '');
    if(!raw || !raw.includes('/api/media-preview')) return '';
    try {
        const base = typeof document !== 'undefined' && document.baseURI ? document.baseURI : 'http://localhost';
        const parsed = new URL(raw, base);
        if(parsed.searchParams.get('fallback') === 'webp' || (parsed.searchParams.has('cache_only') && image?.classList?.contains('asset-video-poster'))) return '';
        parsed.searchParams.set('fallback', 'webp');
        return `${parsed.pathname}${parsed.search}`;
    } catch(_) {
        return raw.includes('fallback=webp') ? '' : `${raw}${raw.includes('?') ? '&' : '?'}fallback=webp`;
    }
}
function clearRegistryPreviewWatchdog(image){
    const timer = registryPreviewWatchdogs.get(image);
    if(timer){
        clearTimeout(timer);
        registryPreviewWatchdogs.delete(image);
    }
}
function clearRegistryPreviewRetryTimer(image){
    if(!(registryPreviewRetryTimers instanceof Map)) return;
    const pending = registryPreviewRetryTimers.get(image);
    if(!pending) return;
    clearTimeout(pending.timer);
    registryPreviewRetryTimers.delete(image);
}
function clearRegistryPreviewRetryTimers(){
    if(!(registryPreviewRetryTimers instanceof Map)) return;
    for(const pending of registryPreviewRetryTimers.values()) clearTimeout(pending.timer);
    registryPreviewRetryTimers.clear();
}
function takeRegistryPreviewImage(){
    const isFast = node => node.dataset.registryPreviewCold !== 'true';
    const isVisible = node => node.dataset.registryPreviewVisible === 'true';
    const coldActive = [...registryPreviewInFlight].filter(entry => entry.cold).length;
    let index = registryPreviewQueue.findLastIndex(node => isFast(node) && isVisible(node));
    // 可见缺图可以先启动一条抽帧，不让大量缓存探测反过来饿死真实出图。
    if(coldActive < (index < 0 ? 2 : 1)){
        const visibleCold = registryPreviewQueue.findIndex(node => !isFast(node) && isVisible(node));
        if(visibleCold >= 0) index = visibleCold;
    }
    if(index < 0) index = registryPreviewQueue.findIndex(isFast);
    if(index < 0){
        if(coldActive >= 2) return null;
        index = 0;
    }
    return registryPreviewQueue.splice(index, 1)[0];
}
function renderCanvasOverviewStatCard(stat, active, canvasTotal, canvasAssetTotal, rawRatio){

    const canvasCountLabel = `${canvasTotal} 个画布 · ${canvasAssetTotal} 个资产`;
    return `<button type="button" class="registry-stat-card ${active ? 'active' : ''} ${canvasTotal === 0 ? 'is-empty' : ''}" data-registry-stat="reference-canvas" aria-pressed="${active}" title="${escapeAttr(canvasCountLabel)}" aria-label="${escapeAttr(`画布（${canvasCountLabel}）`)}" data-canvas-count="${canvasTotal}" data-canvas-asset-count="${canvasAssetTotal}"><span class="registry-stat-icon"><i data-lucide="${stat.icon}"></i></span><span class="registry-stat-copy"><small>${escapeHtml(stat.name)}</small><strong>${canvasTotal.toLocaleString('zh-CN')}</strong></span><em>${canvasAssetTotal.toLocaleString('zh-CN')} 资产</em><span class="registry-stat-meter" aria-hidden="true"><span style="--vault-ratio:${Math.min(100, Math.max(0, canvasTotal > 0 && rawRatio === 0 ? 1 : rawRatio))}%"></span></span></button>`;
}
function registryPreviewRecordVersion(item={}){
    const version = [item.version, item.asset_version, item.updated_at, item.indexed_at];
    return version.some(value => value !== undefined && value !== null && value !== '') ? JSON.stringify([...version, item.root_availability || '']) : '';
}
function cancelRegistryPreviewWorkForScopeChange(){
    setRegistryPreviewQueueRevision(registryPreviewQueueRevision + (1));
    registryPreviewQueue.forEach(image => {
        if(image?.dataset) image.dataset.registryPreviewQueued = 'false';
    });
    setRegistryPreviewQueue([]); if(typeof clearRegistryPreviewRetryTimers === 'function') clearRegistryPreviewRetryTimers();
    [...registryPreviewInFlight].forEach(entry => entry.cancel?.());
}
function captureRegistryPreviewImages(requireVersion=false){
    const cache = registryPreviewImageCache;
    root?.querySelectorAll('img[data-registry-preview-loaded="true"]').forEach(image => {

        if(image.dataset.registryPreviewFailed === 'true') return; if(image.complete !== undefined && (!image.complete || !image.naturalWidth)) return;
        const key = registryPreviewCacheKey(image), version = image.closest?.('[data-registry-card]')?.dataset.registryPreviewVersion || '', source = image.currentSrc || image.src || '', metadata = cache.__registryPreviewMetadata || (cache.__registryPreviewMetadata = new Map()), limit = typeof REGISTRY_PREVIEW_IMAGE_CACHE_LIMIT === 'undefined' ? 256 : REGISTRY_PREVIEW_IMAGE_CACHE_LIMIT;
        if(!key || !source || ((requireVersion || image.complete !== undefined) && !version)) return;
        cache.delete(key); metadata.delete(key); cache.set(key, image); metadata.set(key, {source, version}); while(cache.size > limit){const oldest=cache.keys().next().value;cache.delete(oldest);metadata.delete(oldest);}
    });
    return cache;
}
function restoreRegistryPreviewImages(cache){
    if(!cache?.size) return;
    root?.querySelectorAll('img[data-registry-preview-src]').forEach(image => {
        const key = registryPreviewCacheKey(image), version = image.closest?.('[data-registry-card]')?.dataset.registryPreviewVersion || '';
        const entry = cache.get(key), metadataCache = cache.__registryPreviewMetadata, entryMetadata = metadataCache?.get(key);
        const source = String(image.dataset.registryPreviewSrc || '');
        if(!key || !source) return;
        let expectedSource = '', expectedLive = '';
        try { expectedSource = new URL(source, document.baseURI).href; if(image.dataset.registryPreviewLiveSrc) expectedLive = new URL(image.dataset.registryPreviewLiveSrc, document.baseURI).href; } catch(_) { return; }
        if(!entry || entry.isConnected) return;
        if(!entryMetadata || entryMetadata.version !== version || (entryMetadata.source !== expectedSource && entryMetadata.source !== expectedLive) || ((entry.complete !== undefined || image.complete !== undefined) && !version)){
            cache.delete(key); metadataCache?.delete(key);
            return;
        }
        cache.delete(key); metadataCache.delete(key); cache.set(key, entry); metadataCache.set(key, entryMetadata); image.replaceWith(entry);
    });
}
function registryCardMetaTagDefaultIds(categoryKey='all'){
    const key = registryCardMetaTagCategoryKey(categoryKey);
    return [...(sourceTagMeta.defaults[key] || sourceTagMeta.defaults.all)];
}
function rememberRegistryMasonrySpan(card, span, scope=registryMasonryCurrentScope){
    const key = registryMasonrySpanCacheKey(card, scope);
    const parsedSpan = Number(span);
    if(!key || !Number.isFinite(parsedSpan) || parsedSpan < 1) return false;
    const value = Math.ceil(parsedSpan);
    registryMasonrySpanCache.delete(key);
    registryMasonrySpanCache.set(key, value);
    while(registryMasonrySpanCache.size > REGISTRY_MASONRY_SPAN_CACHE_LIMIT){
        const oldest = registryMasonrySpanCache.keys().next().value;
        if(oldest === undefined) break;
        registryMasonrySpanCache.delete(oldest);
    }
    return true;
}
function rememberRegistryPreviewWarmUrl(url=''){
    const warmUrls = ensureRegistryPreviewWarmUrls();
    const key = String(url || '').trim();
    if(!key || key === REGISTRY_PREVIEW_PLACEHOLDER || key.startsWith('data:') || key.includes('cache_only=1')) return;
    warmUrls.delete(key);
    warmUrls.add(key);
    while(warmUrls.size > REGISTRY_PREVIEW_WARM_URL_LIMIT){
        warmUrls.delete(warmUrls.values().next().value);
    }
}
function tryReuseWarmRegistryPreviewThumb(image, original){
    if(!ensureRegistryPreviewWarmUrls().has(original)) return false;
    image.setAttribute('data-registry-preview-loaded', 'true');
    image.setAttribute('data-preview-ready', 'true');
    image.setAttribute('loading', 'eager');
    image.removeAttribute('aria-busy');
    return true;
}
function clearRegistryPreviewWatchdogs(){
    for(const timer of registryPreviewWatchdogs.values()) clearTimeout(timer);
    registryPreviewWatchdogs.clear();
    if(typeof clearRegistryPreviewRetryTimers === 'function') clearRegistryPreviewRetryTimers();
}
function registryStructurePreviewVersion(structure){
    const members = (structure?.members || []).map(member => {
        const asset = registryAssets.find(item => String(item.id || '') === member.asset_id);
        const version = asset && registryPreviewRecordVersion(asset);
        return version ? [member.asset_id, version] : null;
    });
    return members.length && members.every(Boolean)
        ? JSON.stringify([structure.id, structure.version, structure.current_asset_id, members]) : '';
}
function deferRegistryPreviewThumb(markup){
    const raw = String(markup || '');
    if(!raw.includes('<img')) return raw;
    const template = document.createElement('template');
    template.innerHTML = raw;
    const scope = template.content || template;
    scope.querySelectorAll('img[src]').forEach(image => {
        const original = image.getAttribute('src') || ''; const source = registryDeferredPreviewSource(image);
        if(!source || source === REGISTRY_PREVIEW_PLACEHOLDER || tryReuseWarmRegistryPreviewThumb(image, original)) return;
        image.setAttribute('src', REGISTRY_PREVIEW_PLACEHOLDER);
        image.setAttribute('data-registry-preview-src', source);
        image.setAttribute('data-registry-preview-loaded', 'false');
        image.setAttribute('aria-busy', 'true'); if(source !== original && image.hasAttribute('data-registry-cache-first')) image.dataset.registryPreviewLiveSrc = original; else if(source === original && image.hasAttribute('data-registry-cache-first')) image.dataset.registryPreviewCold = 'true';
    });
    return template.innerHTML;
}
function normalizeRegistryCardMetaTagList(list, categoryKey='all'){
    if(!Array.isArray(list)) return registryCardMetaTagDefaultIds(categoryKey);
    if(list.length === 0) return [];
    const valid = new Set(list.filter(id => typeof id === 'string' && sourceTagMeta.idSet.has(id)));
    if(!valid.size) return registryCardMetaTagDefaultIds(categoryKey);
    return sourceTagMeta.ids.filter(id => valid.has(id));
}
function loadRegistryCardMetaTagsPrefs(storage){
    const store = registryCardMetaTagStorage(storage);
    const fallback = {version: 1, categories: {}};
    if(!store || typeof store.getItem !== 'function') return fallback;
    try {
        const raw = store.getItem(REGISTRY_CARD_META_TAGS_STORAGE_KEY);
        if(!raw) return fallback;
        const parsed = JSON.parse(raw);
        if(!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return fallback;
        const rawCats = parsed.categories;
        if(!rawCats || typeof rawCats !== 'object' || Array.isArray(rawCats)) return fallback;
        const categories = {};
        Object.entries(rawCats).forEach(([cat, value]) => {
            if(!Array.isArray(value)) return;
            const key = registryCardMetaTagCategoryKey(cat);
            categories[key] = normalizeRegistryCardMetaTagList(value, key);
        });
        return {version: 1, categories};
    } catch(_) {
        return fallback;
    }
}
function getRegistryCardMetaTagIds(category=registryStatCategory, storage){
    if(!registryCardMetaTagsPrefs) ((__gw_new) => (setRegistryCardMetaTagsPrefs(__gw_new), __gw_new))(loadRegistryCardMetaTagsPrefs(storage));
    const key = registryCardMetaTagCategoryKey(category);
    if(Object.prototype.hasOwnProperty.call(registryCardMetaTagsPrefs.categories, key)){
        return [...registryCardMetaTagsPrefs.categories[key]];
    }
    return registryCardMetaTagDefaultIds(key);
}
function registryCardMetaTagsSignature(){
    if(registryAspect !== 'original' || registrySimple) return '';
    return `${registryCardMetaTagCategoryKey(registryStatCategory)}:${getRegistryCardMetaTagIds().join(',')}`;
}
function syncRegistryMetaTagsPanelDom(){
    const control = typeof root?.querySelector === 'function'
        ? root.querySelector('[data-registry-meta-tags-control]')
        : null;
    if(!control) return;
    control.classList.toggle('is-open', registryMetaTagsPanelOpen);
    const toggle = control.querySelector('[data-registry-meta-tags-toggle]');
    if(toggle){
        toggle.classList.toggle('is-active', registryMetaTagsPanelOpen);
        toggle.setAttribute('aria-expanded', String(registryMetaTagsPanelOpen));
    }
    const panel = control.querySelector('[data-registry-meta-tags-panel]');
    if(panel){
        panel.hidden = !registryMetaTagsPanelOpen;
        const selectedSet = new Set(getRegistryCardMetaTagIds());
        panel.querySelectorAll('[data-registry-meta-tag-checkbox]').forEach(input => {
            const id = input.dataset?.registryMetaTagCheckbox || '';
            input.checked = selectedSet.has(id);
        });
        let errNode = panel.querySelector('.registry-meta-tags-error');
        if(registryMetaTagsSaveError){
            if(!errNode && typeof document?.createElement === 'function'){
                errNode = document.createElement('div');
                errNode.className = 'registry-meta-tags-error';
                errNode.setAttribute('role', 'alert');
                panel.appendChild(errNode);
            }
            if(errNode) errNode.textContent = registryMetaTagsSaveError;
        } else {
            errNode?.remove?.();
        }
    }
}
function renderRegistryMetaTagsControl(){
    if(registryLayout !== 'grid' || registryAspect !== 'original' || registrySimple) return '';
    const categoryKey = registryCardMetaTagCategoryKey(registryStatCategory);
    const categoryLabel = REGISTRY_CARD_META_CATEGORY_LABELS[categoryKey] || categoryKey;
    const selectedSet = new Set(getRegistryCardMetaTagIds(categoryKey));
    const techDefs = sourceTagMeta.defs.filter(def => def.group === 'tech');
    const sourceDefs = sourceTagMeta.defs.filter(def => def.group === 'source');
    const renderOption = def => `<label class="registry-meta-tags-option"><input type="checkbox" data-registry-meta-tag-checkbox="${escapeAttr(def.id)}" ${selectedSet.has(def.id) ? 'checked' : ''}><span>${escapeHtml(def.label)}</span></label>`;
    return `<div class="registry-meta-tags-control${registryMetaTagsPanelOpen ? ' is-open' : ''}" data-registry-meta-tags-control><button class="hw-btn registry-meta-tags-toggle${registryMetaTagsPanelOpen ? ' is-active' : ''}" type="button" data-registry-meta-tags-toggle aria-haspopup="true" aria-expanded="${registryMetaTagsPanelOpen}" title="配置当前分类卡片显示的元数据标签"><i data-lucide="tags"></i><span>标签显示</span></button><div class="registry-meta-tags-panel" data-registry-meta-tags-panel role="region" aria-label="标签显示设置"${registryMetaTagsPanelOpen ? '' : ' hidden'}><div class="registry-meta-tags-panel-head"><strong>标签显示</strong><small>当前分类：${escapeHtml(categoryLabel)}</small></div><div class="registry-meta-tags-group"><div class="registry-meta-tags-group-title">技术</div>${techDefs.map(renderOption).join('')}</div><div class="registry-meta-tags-group"><div class="registry-meta-tags-group-title">来源</div>${sourceDefs.map(renderOption).join('')}</div>${registryMetaTagsSaveError ? `<div class="registry-meta-tags-error" role="alert">${escapeHtml(registryMetaTagsSaveError)}</div>` : ''}</div></div>`;
}
function registryVirtualStateKey(items=[]){
    return [
        items.length,
        items[0]?.id || '',
        items[items.length - 1]?.id || '',
        registryCardSize,
        registrySimple ? 1 : 0,
        registryAspect, typeof registryCardMetaTagsSignature === 'function' ? registryCardMetaTagsSignature() : '',
    ].join(':');
}

export { cancelRegistryPreviewWorkForScopeChange, captureRegistryPreviewImages, clearRegistryPreviewRetryTimer };
export { clearRegistryPreviewWatchdog, clearRegistryPreviewWatchdogs, deferRegistryPreviewThumb };
export { ensureRegistryPreviewWarmUrls, focusRegistryStructureMemberAfterRemoval, getRegistryCardMetaTagIds };
export { loadRegistryCardMetaTagsPrefs, lutPreviewSourceUrl, normalizeRegistryCardMetaTagList };
export { openRegistryStructureNonImageFallback, registryAssetPreviewPolicyAttr, registryCardMetaTagCategoryKey };
export { registryCardMetaTagStorage, registryCardMetaTagsSignature, registryMasonrySpanCacheKey };
export { registryPreviewRecordVersion, registryStructurePreviewVersion, registryVirtualHeightCacheKey };
export { registryVirtualStateKey, rememberRegistryMasonrySpan, rememberRegistryPreviewWarmUrl };
export { renderCanvasOverviewStatCard, renderRegistryMetaTagsControl, restoreRegistryPreviewImages };
export { syncRegistryContentLabelBusyUi, syncRegistryMetaTagsPanelDom, takeRegistryPreviewImage };
export { withPreviewFallbackUrl };
