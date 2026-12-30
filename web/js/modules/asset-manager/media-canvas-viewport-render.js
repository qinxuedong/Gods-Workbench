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

import { mediaCanvasState } from './media-canvas-state.js';
import { arrangeDetailMediaCanvasItems, captureDetailMediaCanvasSnapshot, detailMediaCanvasMetrics, detailMediaCanvasNaturalSize, snapDetailMediaCanvasValue } from './media-canvas-viewport.js';
import { closeDetailMediaCanvasContextMenu, detailMediaCanvasDisplayBox, detailMediaCanvasDrawingBox, detailMediaCanvasGroupBox, detailMediaCanvasObjectBox, resizeDetailMediaCanvasBox, selectDetailMediaCanvasItem, setDetailMediaCanvasObjectBox, syncDetailMediaCanvasSelectionDom } from './media-canvas-selection.js';
import { detailMediaCanvasAnnotation, detailMediaCanvasDrawing, detailMediaCanvasDrawingPath, finishDetailMediaCanvasAnnotationEdit, scheduleDetailMediaCanvasVideoPlayerRepair } from './media-canvas-annotations.js';
import { hydrateDetailMediaCanvasProgressive, syncDetailMediaCanvasVideoPreload, syncDetailMediaProgressiveNaturalState } from './media-canvas-timeline.js';
import { ASSET_DETAIL_MEDIA_MINIMAP_VISIBLE_KEY, apiJsonResponse, detailMediaCanvasEditState, detailMediaCanvasItems, detailMediaCanvasMinimapVisible, detailMediaCanvasPanState, detailMediaCanvasPersistId, detailMediaCanvasSelectedIds, detailMediaCanvasSelectionOrder, detailViewerState, detailViewerType, detailViewerUrl, gwSetDetailMediaCanvasMinimapVisible, isDetailMediaCanvasMode, normalizeRegistryAsset, registryAssets, setDetailMediaCanvasEditState, setDetailMediaCanvasPanState } from '../asset-manager.js';
import assetManagerApi from './api.js';
import { renderDetailViewer } from './preview-inspector-render.js';
import { positionDetailMediaVideoDock, scheduleDetailMediaVideoDockPosition } from './preview-video.js';
import './media-canvas-events.js';
import { syncDetailMediaNodeLutScale } from './lut.js';

function captureDetailMediaCanvasNaturalSize(event){
    const media = event.target?.closest?.('[data-detail-media-natural]');
    if(!media || !detailViewerState.open) return;
    const id = media.dataset.detailMediaNatural || '';
    const item = detailMediaCanvasItems().find(value => value.id === id);
    const width = Number(media.naturalWidth || media.videoWidth || 0);
    const height = Number(media.naturalHeight || media.videoHeight || 0);
    if(!item || !(width > 0) || !(height > 0)) return;
    const progressive = media.dataset.detailMediaProgressive || '';
    const isProgressivePreview = progressive === 'loading' || (progressive === 'error' && media.dataset.detailMediaErrorReason === 'original-failed');
    const isProgressiveOriginal = progressive === 'original' || progressive === 'fallback-original';
    if(detailViewerType(detailViewerState.source,item) === 'video'){
        item.natural_w = width;
        item.natural_h = height;
        return; // 固定 16:9 contain 画框不随源尺寸重排。
    }
    const currentBox = detailViewerState.mediaCanvasLayout?.[id];
    const naturalRatio = width / height;
    const currentRatio = currentBox && Number(currentBox.width) > 0 && Number(currentBox.height) > 0
        ? (Number(currentBox.width) / Number(currentBox.height))
        : 0;
    const ratioChanged = !(currentRatio > 0) || Math.abs(currentRatio - naturalRatio) > 0.03;
    syncDetailMediaProgressiveNaturalState(media, width, height, Boolean(currentBox && ratioChanged && !currentBox.userResized));
    // 2048 预览阶段绝不覆写原图 natural_w/natural_h，也不触发二次重排/重渲染/缩放重拟合（消除缩放跳变与角标脱离）
    if(isProgressivePreview){
        if(currentBox && ratioChanged && !currentBox.userResized){
            const baseW = Number(currentBox.width) || 1600;
            const newHeight = Math.max(60, snapDetailMediaCanvasValue(baseW / naturalRatio));
            const centerY = Number(currentBox.y || 0) + (Number(currentBox.height) || 0) / 2;
            currentBox.y = snapDetailMediaCanvasValue(centerY - newHeight / 2);
            currentBox.height = newHeight;
            syncDetailMediaCanvasGeometryDom();
        }
        return;
    }
    const naturalChanged = Number(item.natural_w) !== width || Number(item.natural_h) !== height;
    item.natural_w = width;
    item.natural_h = height;
    if(currentBox && ((!currentBox.userResized && !isProgressiveOriginal) || ratioChanged)){
        const maxDim = Math.max(360, Math.min(1600, Math.max(Number(currentBox.width) || 0, Number(currentBox.height) || 0, 800)));
        let newWidth, newHeight;
        if(width >= height){
            newWidth = snapDetailMediaCanvasValue(maxDim);
            newHeight = snapDetailMediaCanvasValue(maxDim / naturalRatio);
        } else {
            newHeight = snapDetailMediaCanvasValue(maxDim);
            newWidth = snapDetailMediaCanvasValue(maxDim * naturalRatio);
        }
        const centerX = Number(currentBox.x || 0) + (Number(currentBox.width) || 0) / 2;
        const centerY = Number(currentBox.y || 0) + (Number(currentBox.height) || 0) / 2;
        currentBox.x = snapDetailMediaCanvasValue(centerX - newWidth / 2);
        currentBox.y = snapDetailMediaCanvasValue(centerY - newHeight / 2);
        currentBox.width = Math.max(80, newWidth);
        currentBox.height = Math.max(60, newHeight);
        syncDetailMediaCanvasGeometryDom();
    }
    if(detailViewerState.mediaCanvasLayout?.[id]?.auto && naturalChanged && (ratioChanged || !isProgressiveOriginal)){
        arrangeDetailMediaCanvasItems('grid', false);
        renderDetailViewer();
        requestAnimationFrame(fitDetailMediaCanvas);
    }
}

function detailMediaCanvasNextLayout(id,previous,box){
    const item=detailMediaCanvasItems().find(value=>value.id===id);
    if(!item || detailViewerType(detailViewerState.source,item)!=='video') return {...box};
    const frame=detailMediaCanvasDisplayBox(item,previous);
    const width=Math.max(80,Number(box.width||previous.width||80));
    const height=Math.max(1,Number(box.height||frame.height||1));
    const positionOnly=Math.abs(width-Number(frame.width||0))<.01 && Math.abs(height-Number(frame.height||0))<.01;
    return positionOnly ? {...box,width:previous.width,height:previous.height,auto:previous.auto}
        : {...box,width,height:Math.max(1,width*9/16),auto:false};
}

function mergeResolvedReferenceAsset(item={},rawAsset={}){
    const asset = normalizeRegistryAsset(rawAsset);
    if(!asset.id) return item;
    Object.assign(item,{
        asset_id:asset.id, assetId:asset.id,
        assetSha256:String(asset.sha256 || item.assetSha256 || ''),
        assetStorageRootId:String(asset.storage_root_id || item.assetStorageRootId || ''),
        assetRelativePath:String(asset.relative_path || item.assetRelativePath || ''),
        sha256:String(asset.sha256 || item.sha256 || ''),
        storage_root_id:String(asset.storage_root_id || item.storage_root_id || ''),
        relative_path:String(asset.relative_path || item.relative_path || ''),
        absolute_path:String(asset.absolute_path || ''),
        storage_root_name:asset.storage_root_name || item.storage_root_name || '',
        public_url:asset.public_url || item.public_url || '',
        locations:Array.isArray(asset.locations) ? asset.locations : (item.locations || []),
        versions:Array.isArray(asset.versions) ? asset.versions : (item.versions || []),
        location_count:Number(asset.location_count || 0),
        version_count:Number(asset.version_count || 0),
        size:Number(asset.size || item.size || 0),
        metadata:{...(asset.metadata || {}),...(item.metadata || {})},
    });
    if(!item.url) item.url = asset.url || asset.public_url || '';
    const registryIndex = registryAssets.findIndex(value => value.id === asset.id);
    if(registryIndex >= 0) registryAssets[registryIndex] = {...registryAssets[registryIndex],...asset};
    else registryAssets.unshift(asset);
    return item;
}

async function ensureDetailReferenceAssetIds(items=detailMediaCanvasItems(),{silent=false}={}){
    const failures = [];
    for(const item of items){
        if(!item || detailViewerState.source === 'registry') continue;
        const natural = detailMediaCanvasNaturalSize(item);
        const sourceCandidates = [...new Set([
            item.assetUrl, item.asset_url, item.public_url, item.url, item.src, item.path, item.file, item.source_url,
            item.reference_edit?.source_url, item.referenceEdit?.source_url,
            detailViewerUrl(detailViewerState.source,item),
        ].map(value => String(value || '').trim()).filter(Boolean))];
        const relativeCandidates = [...new Set([
            item.assetRelativePath, item.asset_relative_path, item.relative_path, item.relativePath,
        ].map(value => String(value || '').trim()).filter(Boolean))];
        try {
            const basePayload = {
                asset_id:detailMediaCanvasPersistId(item),
                sha256:String(item.assetSha256 || item.asset_sha256 || item.sha256 || ''),
                storage_root_id:String(item.assetStorageRootId || item.asset_storage_root_id || item.storage_root_id || ''),
                relative_path:relativeCandidates[0] || '',
                name:String(item.name || '').slice(0,500),
                width:Number(item.natural_w || item.naturalWidth || item.metadata?.width || natural.width || 0),
                height:Number(item.natural_h || item.naturalHeight || item.metadata?.height || natural.height || 0),
            };
            let resolved = null;
            for(const sourceUrl of sourceCandidates.length ? sourceCandidates : ['']){
                try {
                    const data = await apiJsonResponse(assetManagerApi.resolveRegistryAssetReference({...basePayload,source_url:sourceUrl.slice(0,4000)}));
                    if(data.asset?.id){ resolved = data.asset; break; }
                } catch(err){
                    if(!sourceCandidates.length || sourceUrl === sourceCandidates[sourceCandidates.length - 1]) throw err;
                }
            }
            if(!resolved) throw new Error('鏈壘鍒颁笌褰撳墠绱犳潗瀵瑰簲鐨勭粺涓€璧勪骇绱㈠紩');
            mergeResolvedReferenceAsset(item,resolved);
        } catch(err){
            failures.push(`${item.name || item.id || '未命名素材'}：${err.message || '未找到统一资产索引'}`);
        }
    }
    if(failures.length && !silent) throw new Error(failures.join('\n'));
    return items;
}

function setDetailMediaCanvasMinimapVisible(visible){
    gwSetDetailMediaCanvasMinimapVisible(Boolean(visible));
    try { localStorage.setItem(ASSET_DETAIL_MEDIA_MINIMAP_VISIBLE_KEY,String(detailMediaCanvasMinimapVisible)); } catch(_) {}
    const minimap = document.querySelector('.asset-detail-viewer .asset-detail-media-minimap');
    minimap?.classList.toggle('is-hidden',!detailMediaCanvasMinimapVisible);
    minimap?.setAttribute('aria-hidden',String(!detailMediaCanvasMinimapVisible));
    document.querySelectorAll('.asset-detail-viewer [data-detail-media-minimap-toggle]').forEach(button => {
        button.classList.toggle('is-active',detailMediaCanvasMinimapVisible);
        button.setAttribute('aria-pressed',String(detailMediaCanvasMinimapVisible));
        button.title = detailMediaCanvasMinimapVisible ? '隐藏画布缩略图' : '显示画布缩略图';
        button.setAttribute('aria-label',button.title);
    });
}

function syncDetailReferenceTitleFromDom(){
    const input = document.querySelector('.asset-detail-viewer [data-detail-reference-title]');
    if(input) detailViewerState.referenceCanvasTitle = String(input.value || '').trim().slice(0, 80) || '参考画布';
}

function applyDetailMediaCanvasTransform(){
    const world = document.querySelector('.asset-detail-viewer [data-detail-media-canvas-world]');
    if(!world) return;
    const scale = Math.max(.005, Math.min(4, Number(detailViewerState.mediaCanvasScale || 1)));
    const x = Number(detailViewerState.mediaCanvasX || 0);
    const y = Number(detailViewerState.mediaCanvasY || 0);
    const scaleChanged=world.style.zoom!==String(scale);
    if(scaleChanged){
        world.style.zoom=String(scale);
        world.style.setProperty('--media-handle-size',`${10/scale}px`);
        world.style.setProperty('--media-handle-half',`${-5/scale}px`);
        world.style.setProperty('--media-outline-size',`${2/scale}px`);
        world.style.setProperty('--media-badge-zoom',`${Math.max(1, 1/Math.max(0.15, scale)).toFixed(4)}`);
    }
    // 缩放和位移都由布局计算，避免合成位移与 zoom 不同步造成单帧跳动。
    world.style.left = `${x}px`;
    world.style.top = `${y}px`;
    const grid = document.querySelector('.asset-detail-viewer .asset-detail-media-canvas-grid');
    if(grid){
        grid.style.backgroundPosition = `${x*scale}px ${y*scale}px,${x*scale}px ${y*scale}px`;
        if(scaleChanged) grid.style.backgroundSize = `${24*scale}px ${24*scale}px,${24*scale}px ${24*scale}px`;
    }
    if(scaleChanged) document.querySelectorAll('.asset-detail-viewer [data-detail-media-canvas-scale]').forEach(label => { label.textContent = `${Math.round(scale * 100)}%`; });
}

function observeDetailMediaCanvasViewport(){
    const viewport = document.querySelector('.asset-detail-viewer [data-detail-media-canvas-viewport]');
    if(!viewport) return;
    if(viewport !== mediaCanvasState.detailMediaCanvasObservedViewport){
        mediaCanvasState.detailMediaCanvasResizeObserver?.disconnect?.();
        mediaCanvasState.detailMediaCanvasObservedViewport = viewport;
        mediaCanvasState.detailMediaCanvasObservedVideoDock = null;
        if(typeof ResizeObserver === 'function'){
            mediaCanvasState.detailMediaCanvasResizeObserver = new ResizeObserver(() => scheduleDetailMediaVideoDockPosition());
            mediaCanvasState.detailMediaCanvasResizeObserver.observe(viewport);
        }
    }
    const videoDock = viewport.querySelector('[data-detail-video-player-card]');
    if(videoDock !== mediaCanvasState.detailMediaCanvasObservedVideoDock){
        if(mediaCanvasState.detailMediaCanvasObservedVideoDock) mediaCanvasState.detailMediaCanvasResizeObserver?.unobserve?.(mediaCanvasState.detailMediaCanvasObservedVideoDock);
        mediaCanvasState.detailMediaCanvasObservedVideoDock = videoDock || null;
        if(videoDock) mediaCanvasState.detailMediaCanvasResizeObserver?.observe?.(videoDock);
    }
    scheduleDetailMediaVideoDockPosition();
    hydrateDetailMediaCanvasProgressive();
}

function fitDetailMediaCanvas(){
    const viewport = document.querySelector('.asset-detail-viewer [data-detail-media-canvas-viewport]');
    if(!viewport) return;
    const metrics = detailMediaCanvasMetrics();
    positionDetailMediaVideoDock();
    const contentHeight = Math.max(120,viewport.clientHeight);
    const insetX = viewport.clientWidth < 720 ? 44 : 100;
    const insetY = contentHeight < 520 ? 52 : 88;
    const scale = Math.max(.005, Math.min(1.35, Math.min((viewport.clientWidth - insetX) / metrics.width, (contentHeight - insetY) / metrics.height)));
    detailViewerState.mediaCanvasScale = Number.isFinite(scale) ? scale : 1;
    detailViewerState.mediaCanvasX = (viewport.clientWidth / detailViewerState.mediaCanvasScale - metrics.width) / 2 - metrics.minX;
    detailViewerState.mediaCanvasY = (contentHeight / detailViewerState.mediaCanvasScale - metrics.height) / 2 - metrics.minY;
    detailViewerState.mediaCanvasFitted = true;
    applyDetailMediaCanvasTransform();
    positionDetailMediaVideoDock();
}

function adjustDetailMediaCanvasZoom(direction, clientX=null, clientY=null){
    const viewport = document.querySelector('.asset-detail-viewer [data-detail-media-canvas-viewport]');
    if(!viewport) return false;
    if(Number(direction) === 0){ fitDetailMediaCanvas(); return true; }
    const rect = viewport.getBoundingClientRect();
    const current = Math.max(.005, Math.min(4, Number(detailViewerState.mediaCanvasScale || 1)));
    const next = Math.max(.005, Math.min(4, current * (Number(direction) > 0 ? 1.16 : .86)));
    if(next === current) return true;
    const anchorX = clientX === null ? rect.left + rect.width / 2 : clientX;
    const anchorY = clientY === null ? rect.top + rect.height / 2 : clientY;
    const localX = anchorX - rect.left;
    const localY = anchorY - rect.top;
    const worldX = localX / current - Number(detailViewerState.mediaCanvasX || 0);
    const worldY = localY / current - Number(detailViewerState.mediaCanvasY || 0);
    detailViewerState.mediaCanvasScale = next;
    detailViewerState.mediaCanvasX = localX / next - worldX;
    detailViewerState.mediaCanvasY = localY / next - worldY;
    detailViewerState.mediaCanvasFitted = true;
    applyDetailMediaCanvasTransform();
    scheduleDetailMediaVideoDockPosition({keepInsideViewport:false});
    return true;
}

function detailMediaCanvasWorldPoint(clientX, clientY, viewport=null){
    const target = viewport || document.querySelector('.asset-detail-viewer [data-detail-media-canvas-viewport]');
    if(!target) return {x:0,y:0};
    const rect = target.getBoundingClientRect();
    const scale = Math.max(.005, Number(detailViewerState.mediaCanvasScale || 1));
    return {
        x:(Number(clientX || 0) - rect.left) / scale - Number(detailViewerState.mediaCanvasX || 0),
        y:(Number(clientY || 0) - rect.top) / scale - Number(detailViewerState.mediaCanvasY || 0),
    };
}

function syncDetailMediaCanvasActiveDom(){
    const items = detailMediaCanvasItems();
    const activeId = detailViewerState.mediaCanvasActiveId || '';
    const activeItem = items.find(item => item.id === activeId) || null;
    syncDetailMediaCanvasSelectionDom();
    document.querySelectorAll('.asset-detail-viewer .asset-detail-media-minimap [data-detail-media-canvas-node]').forEach(node => {
        node.classList.toggle('is-active',(node.dataset.detailMediaCanvasNode || '') === activeId);
    });
    const breadcrumb = document.querySelector('.asset-detail-viewer .asset-detail-breadcrumb strong');
    if(breadcrumb && activeItem) breadcrumb.textContent = activeItem.name || '未命名素材';
    const position = document.querySelector('.asset-detail-viewer [data-detail-position-label]');
    if(position){
        const inMediaCanvas = typeof isDetailMediaCanvasMode === 'function' ? isDetailMediaCanvasMode() : true;
        if(inMediaCanvas){
            const index = Math.max(0,items.findIndex(item => item.id === activeId));
            position.textContent = items.length ? `${index + 1} / ${items.length}` : '空画布';
        } else {
            const list = Array.isArray(detailViewerState.items) ? detailViewerState.items : [];
            const currentIndex = Math.max(0, Math.min(Number(detailViewerState.index) || 0, Math.max(0, list.length - 1)));
            position.textContent = list.length ? `${currentIndex + 1} / ${list.length}` : '';
        }
    }
    const hasVideo = Boolean(activeItem && detailViewerType(detailViewerState.source,activeItem) === 'video');
    syncDetailMediaCanvasVideoPreload();
    document.querySelector('.asset-detail-viewer [data-detail-media-canvas-shell]')?.classList.toggle('has-video-controls',Boolean(hasVideo));
    document.querySelector('.asset-detail-viewer [data-detail-media-canvas-viewport]')?.classList.toggle('has-video-dock',Boolean(hasVideo));
    scheduleDetailMediaCanvasVideoPlayerRepair();
    positionDetailMediaVideoDock();
}

function syncDetailMediaCanvasGeometryDom(){
    const metrics = detailMediaCanvasMetrics();
    const world = document.querySelector('.asset-detail-viewer [data-detail-media-canvas-world]');
    if(world){ world.style.width = `${metrics.width}px`; world.style.height = `${metrics.height}px`; }
    document.querySelectorAll('.asset-detail-viewer .asset-detail-media-node').forEach(node => {
        const id=node.dataset.detailMediaCanvasNode || '';
        const item=detailMediaCanvasItems().find(value=>value.id===id);
        const box=detailMediaCanvasDisplayBox(item,detailViewerState.mediaCanvasLayout?.[id]);
        if(!box) return;
        node.style.left = `${box.x}px`;
        node.style.top = `${box.y}px`;
        node.style.width = `${box.width}px`;
        node.style.height = `${box.height}px`;
    });
    // 缩放/平移后角标与浮窗要跟着换回恒定视觉尺寸。
    syncDetailMediaNodeLutScale();
    document.querySelectorAll('.asset-detail-viewer [data-detail-media-annotation-node]').forEach(node => {
        const note = detailMediaCanvasAnnotation(node.dataset.detailMediaAnnotationNode || '');
        if(!note) return;
        node.style.left = `${note.x}px`; node.style.top = `${note.y}px`;
        node.style.width = `${note.width}px`; node.style.height = `${note.height}px`;
    });
    document.querySelectorAll('.asset-detail-viewer [data-detail-media-group-node]').forEach(node => {
        const box = detailMediaCanvasGroupBox(node.dataset.detailMediaGroupNode || '');
        if(!box) return;
        node.style.left = `${box.x}px`; node.style.top = `${box.y}px`;
        node.style.width = `${box.width}px`; node.style.height = `${box.height}px`;
    });
    document.querySelectorAll('.asset-detail-viewer [data-detail-media-drawing-node]').forEach(node => {
        const drawing = detailMediaCanvasDrawing(node.dataset.detailMediaDrawingNode || '');
        const box = detailMediaCanvasDrawingBox(drawing);
        const svg = node.querySelector('svg');
        const path = svg?.querySelector('path');
        if(!drawing || !box) return;
        node.style.left = `${box.x}px`; node.style.top = `${box.y}px`;
        node.style.width = `${box.width}px`; node.style.height = `${box.height}px`;
        svg?.setAttribute('viewBox',`${box.x} ${box.y} ${box.width} ${box.height}`);
        path?.setAttribute('d',detailMediaCanvasDrawingPath(drawing.points || []));
        path?.style.setProperty('--drawing-width',String(Math.max(1,Number(drawing.width || 3))));
    });
    const svg = document.querySelector('.asset-detail-viewer .asset-detail-media-drawings');
    if(svg){
        svg.setAttribute('width', String(metrics.width));
        svg.setAttribute('height', String(metrics.height));
        svg.setAttribute('viewBox', `0 0 ${metrics.width} ${metrics.height}`);
    }
}

function beginDetailMediaCanvasPan(event){
    const viewport = event.target.closest?.('[data-detail-media-canvas-viewport]');
    if(!viewport || event.target.closest?.('[data-detail-media-canvas-help],[data-detail-annotation-settings-card],.asset-detail-media-minimap,.asset-detail-media-context-menu,.asset-detail-media-annotation-editor,[data-detail-media-lut-split]')) return;
    if(event.button === 1){
        event.preventDefault();
        closeDetailMediaCanvasContextMenu();
        setDetailMediaCanvasPanState({
            viewport, pointerId:event.pointerId, startX:event.clientX, startY:event.clientY,
            originX:Number(detailViewerState.mediaCanvasX || 0), originY:Number(detailViewerState.mediaCanvasY || 0), scale:Math.max(.005,Number(detailViewerState.mediaCanvasScale||1)),
            pendingClientX:event.clientX, pendingClientY:event.clientY, framePending:false, frameId:0,
        });
        viewport.setPointerCapture?.(event.pointerId);
        viewport.classList.add('is-panning');
        return;
    }
    if(event.target.closest?.('.asset-detail-video-dock') && !event.target.closest?.('[data-detail-video-drag-handle]')) return;
    if(event.button !== 0 || event.target.closest?.('button,a,input,textarea,select')) return;
    event.preventDefault();
    viewport.focus({preventScroll:true});
    const targetAnnotationId = event.target.closest?.('[data-detail-media-annotation-node]')?.dataset.detailMediaAnnotationNode || '';
    const annotationFinished = targetAnnotationId !== detailViewerState.mediaCanvasEditingAnnotationId && finishDetailMediaCanvasAnnotationEdit();
    closeDetailMediaCanvasContextMenu();
    const startWorld = detailMediaCanvasWorldPoint(event.clientX,event.clientY,viewport);
    const handle = event.target.closest?.('[data-detail-media-resize]');
    const node = event.target.closest?.('[data-detail-media-object]');
    if(handle && node){
        const id = node.dataset.detailMediaObject || '';
        const previousActiveId = detailViewerState.mediaCanvasActiveId || '';
        selectDetailMediaCanvasItem(id,event);
        const origin = {...(detailMediaCanvasObjectBox(id) || {})};
        setDetailMediaCanvasEditState({mode:'resize',viewport,pointerId:event.pointerId,id,handle:handle.dataset.detailMediaResize || 'se',startWorld,origin,moved:false,before:captureDetailMediaCanvasSnapshot(),previousActiveId,activeChanged:detailViewerState.mediaCanvasActiveId !== previousActiveId});
        node.classList.add('is-resizing');
    } else if(node){
        const id = node.dataset.detailMediaObject || '';
        const selected = detailMediaCanvasSelectedIds();
        const keepMultiSelection = !event.shiftKey && !event.ctrlKey && !event.metaKey && selected.size > 1 && selected.has(id);
        const previousActiveId = detailViewerState.mediaCanvasActiveId || '';
        const remainsSelected = keepMultiSelection || selectDetailMediaCanvasItem(id,event);
        if(!remainsSelected){
            if(annotationFinished) requestAnimationFrame(renderDetailViewer);
            return;
        }
        const origins = new Map([...detailMediaCanvasSelectedIds()].map(selectedId => [selectedId,{...(detailMediaCanvasObjectBox(selectedId) || {})}]).filter(([,box]) => box.width > 0));
        setDetailMediaCanvasEditState({mode:'move',viewport,pointerId:event.pointerId,id,startWorld,origins,moved:false,before:captureDetailMediaCanvasSnapshot(),collapseTo:keepMultiSelection ? id : '',previousActiveId,activeChanged:detailViewerState.mediaCanvasActiveId !== previousActiveId});
        node.classList.add('is-moving');
    } else {
        const rect = viewport.getBoundingClientRect();
        const marquee = document.createElement('div');
        marquee.className = 'asset-detail-media-marquee';
        viewport.appendChild(marquee);
        setDetailMediaCanvasEditState({
            mode:'marquee',viewport,pointerId:event.pointerId,startWorld,
            startLocal:{x:event.clientX-rect.left,y:event.clientY-rect.top},
            additive:event.ctrlKey || event.metaKey || event.shiftKey,
            base:new Set(detailMediaCanvasSelectedIds()),baseOrder:[...detailMediaCanvasSelectionOrder()],marquee,moved:false,
        });
    }
    if(detailMediaCanvasEditState) detailMediaCanvasEditState.annotationFinished = annotationFinished;
    viewport.setPointerCapture?.(event.pointerId);
}

function updateDetailMediaCanvasPan(event){
    if(detailMediaCanvasPanState && event.pointerId === detailMediaCanvasPanState.pointerId){
        const pan=detailMediaCanvasPanState;
        pan.pendingClientX=event.clientX;
        pan.pendingClientY=event.clientY;
        if(!pan.framePending){
            pan.framePending=true;
            pan.frameId=requestAnimationFrame(() => {
                if(detailMediaCanvasPanState !== pan) return;
                pan.framePending=false;
                pan.frameId=0;
                detailViewerState.mediaCanvasX=pan.originX+(pan.pendingClientX-pan.startX)/pan.scale;
                detailViewerState.mediaCanvasY=pan.originY+(pan.pendingClientY-pan.startY)/pan.scale;
                detailViewerState.mediaCanvasFitted=true;
                applyDetailMediaCanvasTransform();
            });
        }
        return;
    }
    const state = detailMediaCanvasEditState;
    if(!state || event.pointerId !== state.pointerId) return;
    const current = detailMediaCanvasWorldPoint(event.clientX,event.clientY,state.viewport);
    const dx = current.x - state.startWorld.x;
    const dy = current.y - state.startWorld.y;
    if(Math.hypot(dx,dy) > 2) state.moved = true;
    if(state.mode === 'move'){
        const anchor = state.origins.get(state.id) || state.origins.values().next().value || {x:0,y:0};
        const safeDx = snapDetailMediaCanvasValue(Number(anchor.x || 0)+dx)-Number(anchor.x || 0);
        const safeDy = snapDetailMediaCanvasValue(Number(anchor.y || 0)+dy)-Number(anchor.y || 0);
        state.origins.forEach((origin,id) => {
            setDetailMediaCanvasObjectBox(id,{...origin,x:Number(origin.x || 0)+safeDx,y:Number(origin.y || 0)+safeDy,auto:false});
        });
        syncDetailMediaCanvasGeometryDom();
    } else if(state.mode === 'resize'){
        const snappedDx = detailViewerState.mediaCanvasSnap ? Math.round(dx/10)*10 : dx;
        const snappedDy = detailViewerState.mediaCanvasSnap ? Math.round(dy/10)*10 : dy;
        setDetailMediaCanvasObjectBox(state.id,{...resizeDetailMediaCanvasBox(state.origin,state.handle,snappedDx,snappedDy,!detailMediaCanvasAnnotation(state.id)),userResized:true});
        syncDetailMediaCanvasGeometryDom();
    } else if(state.mode === 'marquee'){
        const rect = state.viewport.getBoundingClientRect();
        const local = {x:event.clientX-rect.left,y:event.clientY-rect.top};
        state.marquee.style.left = `${Math.min(state.startLocal.x,local.x)}px`;
        state.marquee.style.top = `${Math.min(state.startLocal.y,local.y)}px`;
        state.marquee.style.width = `${Math.abs(local.x-state.startLocal.x)}px`;
        state.marquee.style.height = `${Math.abs(local.y-state.startLocal.y)}px`;
    }
}

export { captureDetailMediaCanvasNaturalSize, detailMediaCanvasNextLayout, mergeResolvedReferenceAsset, ensureDetailReferenceAssetIds, setDetailMediaCanvasMinimapVisible, syncDetailReferenceTitleFromDom, applyDetailMediaCanvasTransform, observeDetailMediaCanvasViewport, fitDetailMediaCanvas, adjustDetailMediaCanvasZoom, detailMediaCanvasWorldPoint, syncDetailMediaCanvasActiveDom, syncDetailMediaCanvasGeometryDom, beginDetailMediaCanvasPan, updateDetailMediaCanvasPan };
