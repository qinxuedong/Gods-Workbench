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

import { adjustDetailAudioZoom } from './preview-audio.js';
import { adjustDetailFontScale, loadDetailTextVersions, loadDetailViewerText } from './preview-document.js';
import { adjustDetailTextZoomByWheel, invalidateDetailTextRequests, readDetailTextStoredZoom } from './preview-document-render.js';
import { applyDetailImageEditorZoom, openDetailImageEditor, positionDetailImageEditorInlineText } from './preview-image-editor.js';
import { detailViewerScrollableCanMove, hydrateDetailRegistryAsset, showDetailPreview } from './preview-inspector-actions.js';
import { detailViewerSyncSelection } from './preview-inspector.js';
import { loadDetailViewerFileInfo, preloadDetailViewerNeighbors, renderDetailViewer } from './preview-inspector-render.js';
import { adjustDetailMediaCanvasZoom } from './media-canvas-viewport-render.js';
import { assetPreviewUrl, detailImageEditorState, detailMediaCanvasItems, detailMediaCanvasSelectedIds, detailMediaCanvasSelectionObjectId, detailViewerAudioFrame, detailViewerFontExpandedPreference, detailViewerState, detailViewerType, detailViewerUrl, loadDetailImageVersions, markFullscreenViewerExited, registryCoverflowAssets, registryCoverflowAssetsForItems, registryCoverflowCurrentAssetId, registryFullscreenViewerState, selectedRegistryAssetId, setRegistryFullscreenViewerState, setStatus } from '../asset-manager.js';
import { registryCoverflowBoard } from './coverflow-bridge.js';

function markAssetFloatingSurface(element, {surface, kind='modal', content='self', close, trigger, parent}={}){
    if(!element || !surface) return element;
    const attributes = {
        'data-floating-surface': surface,
        'data-floating-kind': kind,
        'data-floating-content': content,
        'data-floating-dismiss': 'outside',
        'data-floating-escape': 'close-only',
    };
    if(typeof close === 'string' && close) attributes['data-floating-close'] = close;
    if(typeof trigger === 'string' && trigger) attributes['data-floating-trigger'] = trigger;
    if(typeof parent === 'string' && parent) attributes['data-floating-parent'] = parent;
    Object.entries(attributes).forEach(([name, value]) => element.setAttribute(name, String(value)));
    window.FloatingDismissal?.mark(element, {surface, kind, content, close, trigger, parent});
    return element;
}

function registryFullscreenViewerMediaUrl(item={}){
    // 真全屏查看器与 Coverflow 同口径：中央媒体始终使用原片地址。
    return String(item.mediaSrc || item.url || item.public_url || '').trim();
}

function registryFullscreenViewerPosterUrl(item={}){
    const url = registryFullscreenViewerMediaUrl(item);
    return assetPreviewUrl(url, 512, item) || url;
}

function normalizeFullscreenViewerItems(items=[], source='registry'){
    const list = Array.isArray(items) ? items.filter(Boolean) : [];
    if(!list.length) return [];
    if(source === 'registry'){
        return registryCoverflowAssetsForItems(list);
    }
    const seen = new Set();
    const out = [];
    for(const raw of list){
        const type = detailViewerType(source, raw);
        if(!['image','video'].includes(type)) continue;
        const id = String(raw.id || raw.asset_id || '').trim();
        if(!id || seen.has(id)) continue;
        seen.add(id);
        const assetId = String(raw.asset_id || raw.id || '').trim();
        const mediaSrc = String(detailViewerUrl(source, raw) || raw.mediaSrc || raw.url || raw.public_url || '').trim();
        out.push({
            ...raw,
            id,
            asset_id: assetId,
            name: raw.name || raw.title || id,
            mediaKind: type,
            mediaSrc,
            url: raw.url || mediaSrc,
            public_url: raw.public_url || mediaSrc,
        });
    }
    return out;
}

function applyFullscreenViewerMode(state, mode='immersive'){
    if(!state?.overlay) return;
    const normalized = mode === 'native' ? 'native' : 'immersive';
    state.mode = normalized;
    state.overlay.dataset.gwAssetFsviewerMode = normalized;
    const badge = state.overlay.querySelector('[data-gw-asset-fsviewer-badge]');
    if(badge){
        badge.textContent = normalized === 'immersive'
            ? '全屏预览态 · 按 Esc 退出全屏'
            : '真全屏预览 · 按 Esc 退出全屏';
    }
}

function closeRegistryAssetFullscreenViewer({restoreFocus=true}={}){
    const state = registryFullscreenViewerState;
    if(!state) return false;
    setRegistryFullscreenViewerState(null);
    document.removeEventListener('keydown', state.onKeydown, true);
    document.removeEventListener('fullscreenchange', state.onFullscreenChange);
    if(document.fullscreenElement && document.exitFullscreen){
        const exitPromise = document.exitFullscreen();
        state.exitFullscreenPromise = exitPromise && typeof exitPromise.catch === 'function'
            ? exitPromise.catch(err => console.warn('[AssetManager] 退出真全屏失败:', err))
            : Promise.resolve();
    }
    state.overlay?.remove();
    if(restoreFocus){
        if(state.trigger?.isConnected && typeof state.trigger.focus === 'function'){
            state.trigger.focus({preventScroll:true});
        } else if(state.fromDetailDrawer && detailViewerState.open){
            const drawerFocusTarget = document.querySelector('.asset-detail-viewer [data-detail-enter-fullscreen], .asset-detail-viewer .asset-detail-viewer-page');
            drawerFocusTarget?.focus?.({preventScroll:true});
        } else if(state.trigger?.focus){
            state.trigger.focus({preventScroll:true});
        }
    }
    return true;
}

function registryFullscreenViewerShow(state, index){
    const items = state.items;
    if(!items.length) return;
    state.index = (index % items.length + items.length) % items.length;
    const item = items[state.index];
    const stage = state.overlay.querySelector('[data-gw-asset-fsviewer-stage]');
    stage.replaceChildren();
    if(item.mediaKind === 'video'){
        const video = document.createElement('video');
        video.src = registryFullscreenViewerMediaUrl(item);
        const poster = registryFullscreenViewerPosterUrl(item);
        if(poster && poster !== video.src) video.poster = poster;
        video.controls = true;
        video.autoplay = true;
        video.playsInline = true;
        video.setAttribute('aria-label', item.name || '视频素材');
        stage.append(video);
    } else {
        const image = document.createElement('img');
        image.src = registryFullscreenViewerMediaUrl(item);
        image.alt = item.name || '图片素材';
        image.decoding = 'async';
        stage.append(image);
    }
    state.overlay.querySelector('[data-gw-asset-fsviewer-name]').textContent = item.name || '';
    state.overlay.querySelector('[data-gw-asset-fsviewer-count]').textContent = `${state.index + 1} / ${items.length}`;
    if(state.fromDetailDrawer && detailViewerState.open && String(detailViewerState.id || '') !== String(item.id || '')){
        navigateDetailPreviewToId(item.id);
        if(registryFullscreenViewerState === state && document.activeElement !== state.overlay && !state.overlay.contains(document.activeElement)){
            state.overlay.focus({preventScroll:true});
        }
    }
}

function openRegistryAssetFullscreenViewer(trigger=null, options={}){
    if(registryFullscreenViewerState) closeRegistryAssetFullscreenViewer({restoreFocus:false});
    const source = String(options?.source || detailViewerState.source || 'registry').trim() || 'registry';
    const assets = Array.isArray(options?.items) && options.items.length
        ? normalizeFullscreenViewerItems(options.items, source)
        : registryCoverflowAssets(registryCoverflowBoard());
    if(!assets.length){
        setStatus('当前素材库没有可展示的图片或视频');
        return;
    }
    const wanted = [options?.currentAssetId, selectedRegistryAssetId, registryCoverflowCurrentAssetId]
        .map(value => String(value || '').trim())
        .find(id => assets.some(item => item.id === id || (item.asset_id && item.asset_id === id))) || assets[0].id;
    const overlay = document.createElement('section');
    overlay.className = 'gw-asset-fsviewer';
    overlay.dataset.gwAssetFsviewer = '';
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.setAttribute('aria-label', '素材真全屏查看');
    overlay.setAttribute('data-floating-content', '');
    overlay.innerHTML = [
        '<div class="gw-asset-fsviewer-topbar">',
        '  <span class="gw-asset-fsviewer-badge" data-gw-asset-fsviewer-badge>全屏预览态 · 按 Esc 退出全屏</span>',
        '  <button type="button" class="gw-asset-fsviewer-exit" data-gw-asset-fsviewer-exit aria-label="退出全屏">退出全屏 (Esc)</button>',
        '</div>',
        '<button type="button" class="gw-asset-fsviewer-nav" data-gw-asset-fsviewer-prev aria-label="上一张">',
        '  <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 18l-6-6 6-6"/></svg>',
        '</button>',
        '<div class="gw-asset-fsviewer-stage" data-gw-asset-fsviewer-stage></div>',
        '<div class="gw-asset-fsviewer-status">',
        '  <span class="gw-asset-fsviewer-name" data-gw-asset-fsviewer-name></span>',
        '  <span class="gw-asset-fsviewer-count" data-gw-asset-fsviewer-count></span>',
        '</div>',
        '<button type="button" class="gw-asset-fsviewer-nav gw-asset-fsviewer-nav--next" data-gw-asset-fsviewer-next aria-label="下一张">',
        '  <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 6l6 6-6 6"/></svg>',
        '</button>',
    ].join('');
    document.body.append(overlay);
    const state = {
        overlay,
        items: assets,
        index: Math.max(0, assets.findIndex(item => item.id === wanted || (item.asset_id && item.asset_id === wanted))),
        trigger: trigger instanceof HTMLElement ? trigger : null,
        fromDetailDrawer: Boolean(options?.fromDetailDrawer),
        mode: 'immersive',
        onKeydown: null,
        onFullscreenChange: null,
    };
    setRegistryFullscreenViewerState(state);
    state.onFullscreenChange = () => {
        if(registryFullscreenViewerState === state && !document.fullscreenElement){
            closeRegistryAssetFullscreenViewer();
            if(typeof markFullscreenViewerExited === 'function') markFullscreenViewerExited({fromNativeFullscreenChange:true});
        } else if(registryFullscreenViewerState === state && document.fullscreenElement === state.overlay){
            applyFullscreenViewerMode(state, 'native');
        }
    };
    document.addEventListener('fullscreenchange', state.onFullscreenChange);
    state.onKeydown = event => {
        const key = String(event.key || '');
        if(key.toLowerCase() === 'e' && !event.ctrlKey && !event.metaKey && !event.altKey && !event.isComposing && !event.repeat && !event.target?.closest?.('input,textarea,select,[contenteditable="true"]')) handleRegistryFullscreenViewerEdit(event,state); else if(['ArrowLeft','ArrowRight'].includes(key)){
            event.preventDefault();
            event.stopPropagation();
            registryFullscreenViewerShow(state, state.index + (key === 'ArrowRight' ? 1 : -1));
        } else if(key.toLowerCase() === 'f' && !event.ctrlKey && !event.metaKey && !event.altKey){
            event.preventDefault();
            event.stopPropagation();
            closeRegistryAssetFullscreenViewer();
        } else if(key === 'Escape'){
            event.preventDefault();
            event.stopImmediatePropagation?.();
            event.stopPropagation();
            closeRegistryAssetFullscreenViewer();
        } else if((key === ' ' || event.code === 'Space') && !event.ctrlKey && !event.metaKey && !event.altKey && !event.isComposing && !event.target.closest?.('button,a,input,textarea,select,[contenteditable]')){
            const item=state.items[state.index], video=state.overlay.querySelector('[data-gw-asset-fsviewer-stage] video'); event.preventDefault(); event.stopPropagation();
            if(!event.repeat && item?.mediaKind==='video' && video){ if(video.paused || video.ended){ const playback=video.play?.(); playback?.catch?.(err=>setStatus(err.message || '播放失败')); } else video.pause?.(); }
        } else if(key === 'ArrowUp' || key === 'ArrowDown'){
            event.preventDefault();
            event.stopPropagation();
        }
    };
    document.addEventListener('keydown', state.onKeydown, true);
    overlay.addEventListener('click', event => {
        if(event.target.closest('[data-gw-asset-fsviewer-exit]')){
            closeRegistryAssetFullscreenViewer();
        } else if(event.target.closest('[data-gw-asset-fsviewer-prev]')){
            registryFullscreenViewerShow(state, state.index - 1);
        } else if(event.target.closest('[data-gw-asset-fsviewer-next]')){
            registryFullscreenViewerShow(state, state.index + 1);
        }
    });
    markAssetFloatingSurface(overlay, {surface:'asset-fsviewer', kind:'modal', content:'self', close:() => closeRegistryAssetFullscreenViewer()});
    registryFullscreenViewerShow(state, state.index);
    overlay.tabIndex = -1;
    overlay.focus({preventScroll:true});
    applyFullscreenViewerMode(state, 'immersive');
    const enterPromise = overlay.requestFullscreen?.();
    if(enterPromise && typeof enterPromise.catch === 'function'){
        enterPromise.catch(err => console.warn('[AssetManager] 进入真全屏失败（回落页面内覆盖层）:', err));
        enterPromise.then(
            () => { if(registryFullscreenViewerState === state) applyFullscreenViewerMode(state, 'native'); },
            () => { if(registryFullscreenViewerState === state) applyFullscreenViewerMode(state, 'immersive'); }
        );
    }
}

function navigateDetailPreview(delta){
    if(!detailViewerState.open || !delta) return;
    if(detailViewerState.textEditing || detailViewerState.textVersionEditing){ setStatus('请先保存或取消文本编辑'); return; }
    const currentType = detailViewerType(detailViewerState.source, detailViewerState.items[detailViewerState.index] || {});
    const next = Math.max(0, Math.min(detailViewerState.items.length - 1, detailViewerState.index + Number(delta)));
    if(next === detailViewerState.index) return;
    const nextType = detailViewerType(detailViewerState.source, detailViewerState.items[next] || {});
    const keepFontState = currentType === 'font' && nextType === 'font';
    const replaceSingleMediaCanvas = detailMediaCanvasItems().length === 1;
    const currentCanvasId = detailViewerState.mediaCanvasActiveId || '';
    const currentCanvasSelected = currentCanvasId && detailMediaCanvasSelectedIds().has(detailMediaCanvasSelectionObjectId(currentCanvasId));
    document.querySelector('.asset-detail-viewer')?.querySelectorAll('audio,video').forEach(media => media.pause?.());
    invalidateDetailTextRequests();
    detailViewerState.index = next;
    detailViewerState.id = detailViewerState.items[next]?.id || '';
    if(replaceSingleMediaCanvas){
        const nextItem = detailViewerState.items[next];
        detailViewerState.mediaCanvasItems = ['image','video'].includes(nextType) && nextItem ? [nextItem] : [];
        detailViewerState.mediaCanvasActiveId = detailViewerState.mediaCanvasItems[0]?.id || '';
        detailViewerState.mediaCanvasSelectedIds = new Set(currentCanvasSelected && detailViewerState.mediaCanvasActiveId ? [detailViewerState.mediaCanvasActiveId] : []);
        detailViewerState.mediaCanvasSelectionOrder = currentCanvasSelected && detailViewerState.mediaCanvasActiveId ? [detailViewerState.mediaCanvasActiveId] : [];
        detailViewerState.mediaCanvasLayout = {};
        detailViewerState.mediaCanvasAnnotations = [];
        detailViewerState.mediaCanvasDrawings = [];
        detailViewerState.mediaCanvasGroups = [];
        detailViewerState.mediaCanvasContextMenu = null;
        detailViewerState.mediaCanvasEditingAnnotationId = '';
        detailViewerState.mediaCanvasHistory = [];
        detailViewerState.mediaCanvasLibraryVisible = false;
        detailViewerState.mediaCanvasLibrarySelectedId = detailViewerState.mediaCanvasActiveId;
        detailViewerState.mediaCanvasFitted = false;
    }
    if(detailViewerState.textStatsTimer) window.clearTimeout(detailViewerState.textStatsTimer);
    Object.assign(detailViewerState, {
        text:'', textDraft:'',
        textLoading:detailViewerType(detailViewerState.source, detailViewerState.items[next] || {}) === 'text',
        textError:'', textSaveError:'', textEditing:false, textTruncated:false, textLoaded:false,
        textExpectedVersion:null, textEncoding:'', textReadOnly:false, textSaving:false,
        textSearchQuery:'', textReplaceValue:'', textSearchIndex:0, textZoom:readDetailTextStoredZoom(),
        textWrapEnabled:false, textInspectorOpen:false, textBom:false, textStatsTimer:null,
        textVersions:[], textVersionsLoading:false, selectedTextVersion:null,
        textVersionEditing:false, textVersionError:'',
        imageVersions:[], imageVersionsAssetId:'', imageVersionsLoading:false,
        imageVersionSelectedId:'', modelInfo:null,
        modelInfoLoading:detailViewerType(detailViewerState.source, detailViewerState.items[next] || {}) === 'model', modelInfoError:'',
        audioZoom:1,
    });
    if(!keepFontState){
        detailViewerState.fontScale = 1;
        detailViewerState.fontFit = 1;
        detailViewerState.fontLineWidth = 0;
        detailViewerState.fontExpanded = detailViewerFontExpandedPreference;
        detailViewerState.fontListScrollTop = 0;
    }
    cancelAnimationFrame(detailViewerAudioFrame);
    detailViewerSyncSelection(detailViewerState.source, detailViewerState.items[next]);
    renderDetailViewer();
    preloadDetailViewerNeighbors();
    loadDetailViewerText();
    loadDetailTextVersions();
    loadDetailImageVersions(detailViewerState.items[next]);
    loadDetailViewerFileInfo();
    if(detailViewerState.source === 'registry') hydrateDetailRegistryAsset(detailViewerState.id);
}

function navigateDetailPreviewToId(id){
    if(!detailViewerState.open || !id) return;
    let next = detailViewerState.items.findIndex(item => String(item.id || '') === String(id));
    if(next < 0) next = detailViewerState.items.findIndex(item => item.asset_id && String(item.asset_id) === String(id));
    if(next < 0 || next === detailViewerState.index) return;
    navigateDetailPreview(next - detailViewerState.index);
}

function applyLightboxTransform(overlay){
    const image = overlay?.querySelector?.('.asset-lightbox-image');
    if(!image) return;
    const scale = Number(overlay.dataset.scale || 1);
    const x = Number(overlay.dataset.x || 0);
    const y = Number(overlay.dataset.y || 0);
    image.style.transform = `translate(${x}px, ${y}px) scale(${scale})`;
    overlay.classList.toggle('zoomed', scale > 1.01);
}

function navigateDetailPreviewWheel(event){
    if(detailImageEditorState && event.target.closest?.('.asset-image-editor-stage')){
        event.preventDefault();
        const factor=event.deltaY<0 ? 1.12 : .89;
        detailImageEditorState.zoom=Math.max(.2,Math.min(8,detailImageEditorState.zoom*factor));
        applyDetailImageEditorZoom();
        positionDetailImageEditorInlineText();
        return;
    }
    if(!detailViewerState.open || !event.target.closest?.('.asset-detail-viewer')) return;
    if(event.target.closest?.('.asset-detail-media-sidebar,[data-detail-media-sidebar-detail],.asset-detail-inspector')) return;
    const overPlayerFrame = Boolean(event.target.closest?.('[data-detail-video-player-window]'));
    if(event.target.closest?.('[data-detail-video-controls]') && !overPlayerFrame) return;
    // LUT 抽屉里的滚轮归 LUT 列表：放行给原生滚动，不能拿去缩放画布。
    if(event.target.closest?.('.asset-detail-media-node-lut-panel')) return;
    if(event.target.closest?.('[data-detail-media-canvas-viewport]')){
        event.preventDefault();
        adjustDetailMediaCanvasZoom(event.deltaY < 0 ? 1 : -1, event.clientX, event.clientY);
        return;
    }
    const type = detailViewerType(detailViewerState.source, detailViewerState.items[detailViewerState.index] || {});
    if(type === 'audio' && adjustDetailAudioZoom(event)) return;
    if(type === 'font' && adjustDetailFontScale(event)) return;
    // 预览文档时 Shift + 滚轮调正文字号；未按 Shift 仍交给原生滚动。
    if(type === 'text' && event.shiftKey && event.target.closest?.('.asset-detail-text-console-stage')){
        adjustDetailTextZoomByWheel(event);
        return;
    }
    if(type === 'text' || type === 'audio' || type === 'font' || type === 'lut') return;
    const direction = event.deltaY > 0 ? 1 : -1;
    const scrollable = event.target.closest?.('.asset-detail-copy,.asset-detail-inspector,.asset-detail-audio-list,.asset-detail-media-library-grid');
    if(scrollable?.matches?.('.asset-detail-media-library-grid')) return;
    if(detailViewerScrollableCanMove(scrollable, direction)) return;
    if(Math.abs(event.deltaY) < 18) return;
    event.preventDefault();
    const now = Date.now();
    if(now - Number(detailViewerState.wheelAt || 0) < 420) return;
    detailViewerState.wheelAt = now;
    navigateDetailPreview(direction);
}

function detailTargetIsInteractive(target){
    if(target?.closest?.('[data-registry-preview],[data-asset-preview],[data-canvas-asset-preview],[data-local-preview],[data-localup-preview]')) return false;
    return Boolean(target?.closest?.('button,input,textarea,select,a,[data-asset-check],[data-localup-check],[data-local-check],[data-workflow-check],[data-prompt-check],[data-canvas-asset-check]'));
}

function handleRegistryFullscreenViewerEdit(event,state){
    event.preventDefault();
    event.stopPropagation();
    const item = state.items[state.index];
    if(!item || detailViewerType('registry',item) !== 'image'){
        setStatus('当前素材不是图片，不能进入单图编辑器');
        return;
    }
    const viewerBefore = detailViewerState;
    const keepDrawerContext = Boolean(state.fromDetailDrawer && detailViewerState.open);
    closeRegistryAssetFullscreenViewer({restoreFocus:false});
    Promise.resolve(state.exitFullscreenPromise).then(() => {
        if(registryFullscreenViewerState || detailViewerState !== viewerBefore) return;
        if(keepDrawerContext){
            if(String(detailViewerState.id || '') !== String(item.id || '')){
                navigateDetailPreviewToId(item.id);
            }
        } else {
            showDetailPreview('registry',item.id,{items:[item]});
        }
        return openDetailImageEditor(item.id,{item}).catch(err => setStatus(err.message || '无法打开单图编辑器'));
    }).catch(err => setStatus(err.message || '无法退出真全屏查看器'));
}

export { markAssetFloatingSurface, registryFullscreenViewerMediaUrl, registryFullscreenViewerPosterUrl, normalizeFullscreenViewerItems, applyFullscreenViewerMode, closeRegistryAssetFullscreenViewer, registryFullscreenViewerShow, openRegistryAssetFullscreenViewer, navigateDetailPreview, navigateDetailPreviewToId, applyLightboxTransform, navigateDetailPreviewWheel, detailTargetIsInteractive, handleRegistryFullscreenViewerEdit };
