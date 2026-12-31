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

import { mediaCanvasState, ASSET_NON_BROWSER_NATIVE_IMAGE_EXTENSIONS } from './media-canvas-state.js';
import { detailMediaCanvasWorldPoint, syncDetailReferenceTitleFromDom } from './media-canvas-viewport-render.js';
import { detailReferenceCurrentRootId } from './media-canvas-library.js';
import { pushDetailMediaCanvasHistory } from './media-canvas-annotations.js';
import { setDetailMediaCanvasSelection } from './media-canvas-selection.js';
import { snapDetailMediaCanvasValue } from './media-canvas-viewport.js';
import { apiJsonResponse, assetBoardById, boardFolderSelection, detailImageEditorState, detailMediaCanvasDrawings, detailMediaCanvasGroups, detailMediaCanvasItems, detailMediaCanvasSelectionObjectId, detailViewerState, escapeAttr, normalizeRegistryAsset, registryAssetExtension, registryAssets, registryTotal, registryTotalKnown, root, setRegistryAssets, setRegistryTotal, setStatus } from '../asset-manager.js';
import assetManagerApi from './api.js';
import { renderDetailViewer } from './preview-inspector-render.js';
function captureDetailViewerVideoDock(overlay){
    const dock = overlay?.querySelector?.('[data-detail-video-dock]');
    return dock ? {dock, videoId:String(dock.dataset.detailVideoFor || '')} : null;
}

function restoreDetailViewerVideoDock(overlay,snapshot){
    if(!overlay || !snapshot?.dock) return;
    const current = overlay.querySelector?.('[data-detail-video-dock]');
    if(!current || !snapshot.videoId || String(current.dataset.detailVideoFor || '') !== snapshot.videoId) return;
    current.replaceWith(snapshot.dock);
}

function syncDetailMediaCanvasVideoPreload(){
    const activeId = String(detailViewerState.mediaCanvasActiveId || '');
    document.querySelectorAll('.asset-detail-viewer .asset-detail-media-node video[data-detail-media-natural]').forEach(video => {
        const preload = video.dataset.detailMediaNatural === activeId ? 'auto' : 'metadata';
        if(video.getAttribute('preload') !== preload) video.setAttribute('preload',preload);
    });
}

async function loadDetailMediaCanvasBitmap(url){
    if(!url) return null;
    const response = await assetManagerApi.getMedia(url);
    if(!response.ok) throw new Error(`素材读取失败：${response.status}`);
    const blob = await response.blob();
    if(typeof createImageBitmap === 'function') return createImageBitmap(blob);
    const objectUrl = URL.createObjectURL(blob);
    try {
        return await new Promise((resolve,reject) => {
            const image = new Image(); image.onload=()=>resolve(image); image.onerror=()=>reject(new Error('素材解码失败')); image.src=objectUrl;
        });
    } finally { setTimeout(() => URL.revokeObjectURL(objectUrl),0); }
}

async function pasteImageBlobToDetailMediaCanvas(blob,sourceName=''){
    if(!blob || !String(blob.type || '').startsWith('image/')) throw new Error('剪贴板中没有可粘贴的图片');
    const pasteState = detailViewerState;
    setStatus('正在把剪贴板图片导入当前素材库…');
    const rootId = detailReferenceCurrentRootId();
    if(!rootId) throw new Error('当前素材库没有可写的存储来源，请先选择一个本地素材来源');
    let width=1600,height=900;
    try {
        const bitmap = typeof createImageBitmap === 'function' ? await createImageBitmap(blob) : null;
        if(bitmap){ width=Number(bitmap.width||width); height=Number(bitmap.height||height); bitmap.close?.(); }
    } catch(_) {}
    const extension = {'image/jpeg':'jpg','image/webp':'webp','image/gif':'gif','image/png':'png'}[String(blob.type || '').toLowerCase()] || 'png';
    const baseName = String(sourceName || '').replace(/\.[^.]+$/,'').replace(/[<>:"/\\|?*\x00-\x1f]/g,'_').trim() || '粘贴图片';
    const filename = `${baseName}-${new Date().toISOString().replace(/[-:TZ.]/g,'').slice(0,14)}.${extension}`;
    const form = new FormData();
    form.append('file',new File([blob],filename,{type:blob.type || 'image/png'}));
    form.append('root_id',rootId);
    const board = assetBoardById(pasteState.originTab);
    const folder = board ? boardFolderSelection[board.id] || '' : '';
    if(folder && folder !== '__root__') form.append('folder',folder);
    const data = await apiJsonResponse(assetManagerApi.importRegistryAsset(form));
    const asset = normalizeRegistryAsset(data.asset || {});
    if(!asset.id) throw new Error('剪贴板图片导入失败');
    const alreadyKnown = registryAssets.some(item => item.id === asset.id);
    setRegistryAssets([asset,...registryAssets.filter(item => item.id !== asset.id)]);
    if(!alreadyKnown && registryTotalKnown) setRegistryTotal(registryTotal + 1);
    if(detailViewerState !== pasteState || !pasteState.open || !document.querySelector('[data-detail-media-canvas-viewport]')) return asset;
    syncDetailReferenceTitleFromDom();
    pushDetailMediaCanvasHistory();
    const target = {...asset,natural_w:width,natural_h:height};
    pasteState.mediaCanvasItems.push(target);
    const viewport = document.querySelector('[data-detail-media-canvas-viewport]');
    const rect = viewport?.getBoundingClientRect();
    const center = rect ? detailMediaCanvasWorldPoint(rect.left+rect.width/2,rect.top+rect.height/2,viewport) : {x:0,y:0};
    pasteState.mediaCanvasLayout[target.id] = {x:snapDetailMediaCanvasValue(center.x-width/2),y:snapDetailMediaCanvasValue(center.y-height/2),width,height,auto:false};
    pasteState.mediaCanvasActiveId = target.id;
    pasteState.mediaCanvasLibrarySelectedId = asset.id;
    pasteState.mediaCanvasLibraryVisible = true;
    setDetailMediaCanvasSelection([target.id],target.id);
    pasteState.mediaCanvasFitted = true;
    renderDetailViewer();
    setStatus(`已粘贴并导入当前素材库：${asset.name || filename}`);
    return asset;
}

function replaceDetailImageEditorCanvasItem(asset,referenceEdit){
    const state = detailImageEditorState;
    const oldId = state.itemId;
    const oldItem = detailMediaCanvasItems().find(item => item.id === oldId) || {};
    const target = {...oldItem,...asset,id:asset.id,asset_id:asset.id,reference_edit:referenceEdit,natural_w:state.crop.w,natural_h:state.crop.h};
    detailViewerState.mediaCanvasItems = detailViewerState.mediaCanvasItems.map(item => item.id === oldId ? target : item);
    const oldBox = detailViewerState.mediaCanvasLayout?.[oldId];
    if(oldBox){ detailViewerState.mediaCanvasLayout[target.id] = oldBox; delete detailViewerState.mediaCanvasLayout[oldId]; }
    detailViewerState.mediaCanvasGroups = detailMediaCanvasGroups().map(group => ({...group,memberIds:(group.memberIds || []).map(id => id === oldId ? target.id : id)}));
    detailViewerState.mediaCanvasDrawings = detailMediaCanvasDrawings().map(drawing => drawing.boundTo === oldId ? {...drawing,boundTo:target.id} : drawing);
    detailViewerState.items = detailViewerState.items.map(item => item.id === oldId ? target : item);
    if(!detailViewerState.items.some(item => item.id === target.id)) detailViewerState.items.push(target);
    detailViewerState.id = target.id;
    detailViewerState.index = Math.max(0,detailViewerState.items.findIndex(item => item.id === target.id));
    detailViewerState.mediaCanvasActiveId = target.id;
    setDetailMediaCanvasSelection([detailMediaCanvasSelectionObjectId(target.id)],target.id);
    state.itemId = target.id;
    state.name = target.name || state.name;
    const known = registryAssets.some(item => item.id === target.id);
    setRegistryAssets([target,...registryAssets.filter(item => item.id !== target.id)]);
    if(!known && registryTotalKnown) setRegistryTotal(registryTotal + 1);
}

function buildDetailMediaProgressiveMarkup(type, edit, url, previewFallback, assetId, item, box){
    const ext = String(registryAssetExtension(item) || '').toLowerCase();
    const nonBrowserNativeImage = type === 'image' && !edit && Boolean(previewFallback) && ASSET_NON_BROWSER_NATIVE_IMAGE_EXTENSIONS.has(ext);
    const progressivePreview = !nonBrowserNativeImage && type === 'image' && !edit && previewFallback && previewFallback !== url ? previewFallback : '';
    const progressiveAssetKey = String(assetId || item.id || '');
    const initialImgSrc = nonBrowserNativeImage ? previewFallback : (progressivePreview || url);
    const progressiveAttrs = nonBrowserNativeImage
        ? ''
        : (progressivePreview
            ? `data-detail-media-original-src="${escapeAttr(url)}" data-detail-media-asset-id="${escapeAttr(progressiveAssetKey)}" data-detail-media-progressive="loading" data-detail-media-preview-src="${escapeAttr(progressivePreview)}"`
            : `data-detail-media-preview-fallback="${escapeAttr(previewFallback)}"`);
    const progressiveBadge = progressivePreview
        ? `<div class="asset-detail-progressive-badge" data-detail-progressive-badge="${escapeAttr(item.id)}" data-state="loading" role="status" aria-live="polite"><span class="asset-detail-progressive-dot" aria-hidden="true"></span><span>高清原图加载中…</span></div>`
        : '';
    const clipAspectStyle = type === 'image' && box.width > 0 && box.height > 0
        ? ` style="aspect-ratio:${Math.round(box.width)} / ${Math.round(box.height)}"`
        : '';
    return { initialImgSrc, progressiveAttrs, progressiveBadge, clipAspectStyle };
}

function findDetailMediaProgressiveBadge(img){
    return img?.closest?.('[data-detail-media-canvas-node]')?.querySelector?.('[data-detail-progressive-badge]') || null;
}

function syncDetailMediaProgressiveBadge(img){
    const badge = findDetailMediaProgressiveBadge(img);
    if(!badge) return;
    const state = img?.dataset?.detailMediaProgressive || '';
    if(state === 'original'){
        badge.hidden = true;
        badge.dataset.state = 'done';
    } else if(state === 'error'){
        badge.hidden = false;
        badge.dataset.state = 'error';
        const textNode = badge.querySelector('span:last-child');
        if(textNode) textNode.textContent = img.dataset.detailMediaPreviewFailed === '1' ? '图片加载失败' : '原图加载失败，已保留预览图';
    } else if(state === 'fallback-original'){
        badge.hidden = false;
        badge.dataset.state = 'loading';
        const textNode = badge.querySelector('span:last-child');
        if(textNode) textNode.textContent = '预览失败，正在加载原图…';
    }
}

function syncDetailMediaProgressiveNaturalState(media, width, height, forceSyncAspect=false){
    const clipEl = media.closest?.('.asset-detail-media-node-clip');
    const isPreviewKept = media.dataset.detailMediaProgressive === 'loading'
        || (media.dataset.detailMediaProgressive === 'error' && media.dataset.detailMediaErrorReason === 'original-failed');
    if(clipEl && width > 0 && height > 0 && (!clipEl.style.aspectRatio || forceSyncAspect || !isPreviewKept)){
        clipEl.style.aspectRatio = `${width} / ${height}`;
    }
    if(media.dataset.detailMediaProgressive === 'fallback-original'){
        media.dataset.detailMediaProgressive = 'original';
        syncDetailMediaProgressiveBadge(media);
    }
}

function ensureDetailProgressivePreloads(){
    if(!(mediaCanvasState.detailProgressivePreloads instanceof Map)) mediaCanvasState.detailProgressivePreloads = new Map();
    return mediaCanvasState.detailProgressivePreloads;
}

function cancelDetailMediaProgressiveUpgrades(){
    mediaCanvasState.detailProgressiveCancelGen = ++mediaCanvasState.detailProgressiveGeneration;
    const preloads = ensureDetailProgressivePreloads();
    preloads.forEach(entry => {
        entry.aborted = true;
        if(entry.loader){ entry.loader.onload = null; entry.loader.onerror = null; entry.loader.src = ''; }
    });
    preloads.clear();
}

function hydrateDetailMediaCanvasProgressive(root=document, createImage=null){
    if(!detailViewerState.open){ cancelDetailMediaProgressiveUpgrades(); return; }
    const ImageCtor = typeof createImage === 'function' ? null : (typeof Image === 'function' ? Image : (typeof window !== 'undefined' && typeof window.Image === 'function' ? window.Image : null));
    const preloads = ensureDetailProgressivePreloads();
    const imgs = [...(root?.querySelectorAll?.('img[data-detail-media-original-src][data-detail-media-progressive]') || [])];
    const activeKeys = new Set();
    imgs.forEach(img => {
        const state = String(img.dataset.detailMediaProgressive || '');
        if(state !== 'loading'){
            syncDetailMediaProgressiveBadge(img);
            return;
        }
        const node = img.closest?.('[data-detail-media-canvas-node]');
        const nodeId = String(node?.dataset?.detailMediaCanvasNode || img.dataset.detailMediaNatural || '');
        const assetId = String(img.dataset.detailMediaAssetId || nodeId);
        const originalSrc = String(img.dataset.detailMediaOriginalSrc || '');
        if(!originalSrc || !assetId) return;
        const key = `${nodeId}::${assetId}::${originalSrc}`;
        activeKeys.add(key);
        const existing = preloads.get(key);
        if(existing && !existing.aborted && existing.img === img) return;
        if(existing){ existing.aborted = true; if(existing.loader){ existing.loader.onload = null; existing.loader.onerror = null; existing.loader.src = ''; } }
        if(typeof createImage !== 'function' && !ImageCtor) return;
        const gen = ++mediaCanvasState.detailProgressiveGeneration;
        const loader = typeof createImage === 'function' ? createImage() : new ImageCtor();
        const entry = {gen, aborted:false, img, assetId, originalSrc, loader};
        preloads.set(key, entry);
        loader.onload = () => {
            if(preloads.get(key) === entry) preloads.delete(key);
            if(entry.aborted || entry.gen <= mediaCanvasState.detailProgressiveCancelGen || !detailViewerState.open || img.isConnected === false) return;
            if(String(img.dataset.detailMediaAssetId || '') !== assetId || String(img.dataset.detailMediaOriginalSrc || '') !== originalSrc || img.dataset.detailMediaProgressive !== 'loading') return;
            img.dataset.detailMediaProgressive = 'original';
            img.src = originalSrc;
            syncDetailMediaProgressiveBadge(img);
        };
        loader.onerror = () => {
            if(preloads.get(key) === entry) preloads.delete(key);
            if(entry.aborted || entry.gen <= mediaCanvasState.detailProgressiveCancelGen || !detailViewerState.open || img.isConnected === false) return;
            if(String(img.dataset.detailMediaAssetId || '') !== assetId || String(img.dataset.detailMediaOriginalSrc || '') !== originalSrc || img.dataset.detailMediaProgressive !== 'loading') return;
            img.dataset.detailMediaProgressive = 'error';
            img.dataset.detailMediaErrorReason = 'original-failed';
            syncDetailMediaProgressiveBadge(img);
        };
        loader.src = originalSrc;
    });
    [...preloads.entries()].forEach(([key, entry]) => {
        if(!activeKeys.has(key)){ entry.aborted = true; if(entry.loader){ entry.loader.onload = null; entry.loader.onerror = null; entry.loader.src = ''; } preloads.delete(key); }
    });
}

export { captureDetailViewerVideoDock, restoreDetailViewerVideoDock, syncDetailMediaCanvasVideoPreload, loadDetailMediaCanvasBitmap, pasteImageBlobToDetailMediaCanvas, replaceDetailImageEditorCanvasItem, buildDetailMediaProgressiveMarkup, findDetailMediaProgressiveBadge, syncDetailMediaProgressiveBadge, syncDetailMediaProgressiveNaturalState, ensureDetailProgressivePreloads, cancelDetailMediaProgressiveUpgrades, hydrateDetailMediaCanvasProgressive };
