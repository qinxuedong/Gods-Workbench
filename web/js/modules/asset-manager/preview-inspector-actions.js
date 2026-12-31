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

import { assetAuthContext, invalidateDetailTextRequests, isDetailTextEditingActive, readDetailTextStoredZoom } from './preview-document-render.js';
import { cancelDetailImageVersionSwitch, refreshDetailImageVersionsPanelDom } from './preview-image.js';
import { detailViewerFileItem, detailViewerItems, detailViewerSyncSelection } from './preview-inspector.js';
import { hydrateRegistryAssetProvenance } from './preview-inspector-controls.js';
import { loadDetailTextVersions, loadDetailViewerText, startDetailTextEdit } from './preview-document.js';
import { loadDetailViewerFileInfo, preloadDetailViewerNeighbors, renderDetailViewer } from './preview-inspector-render.js';
import { openDetailImageEditor } from './preview-image-editor.js';
import { refreshDetailTranscriptTimeline } from './preview-video-storyboard.js';
import { activateAssetBoard } from './organize-folders.js';
import { activeTab, alignTimeToFps, apiJsonResponse, assetBoardById, assetHoverPreviewMedia, closeDetailPreview, detailMediaCanvasItems, detailMediaCanvasPersistId, detailMetaResolvedMap, detailMetaSettledIds, detailViewerCanEditText, detailViewerFileParams, detailViewerFontExpandedPreference, detailViewerItem, detailViewerState, detailViewerType, detailViewerUrl, ensureMediaPreviewPlayer, escapeAttr, escapeHtml, formatMediaDuration, formatStableAssetIdDisplay, isDetailMediaCanvasMode, loadDetailImageVersions, normalizeRegistryAsset, registryAssets, registryDetail, registrySort, registryTotal, registryTotalKnown, renderDetailCopyButton, root, seekDetailVideoTo, selectedRegistryAssetId, setAssetHoverPreviewMedia, setDetailViewerState, setRegistryDetail, setRegistryTotal, setStatus } from '../asset-manager.js';
import assetManagerApi from './api.js';
import { initialDetailMediaCanvasDrawings } from './media-canvas-annotations.js';
import { detailMediaCanvasInitialLibraryScope, refreshDetailMediaCanvasLibraryGrid } from './media-canvas-library.js';
import { detailMediaCanvasSingleSelectedImageItem } from './media-canvas-selection.js';
import { ensureDetailReferenceAssetIds, mergeResolvedReferenceAsset, syncDetailMediaCanvasActiveDom } from './media-canvas-viewport-render.js';
import { initialDetailMediaCanvasGroups, initialDetailMediaCanvasItems, initialDetailMediaCanvasLayout } from './media-canvas-viewport.js';
async function revealDetailViewerFile(){
    let item = detailViewerFileItem();
    if(!item || item.is_remote) return;
    let params = detailViewerFileParams(detailViewerState.source, item);
    if(!params.toString() && detailViewerState.source !== 'registry'){
        const candidate = detailMediaCanvasItems().find(value => String(value.id || '') === String(detailViewerState.mediaCanvasActiveId || '')) || item;
        if(candidate){
            setStatus('正在解析素材真实路径…');
            await ensureDetailReferenceAssetIds([candidate], {silent:false});
            item = detailViewerFileItem();
            params = detailViewerFileParams(detailViewerState.source, item);
        }
    }
    if(!params.toString() && !item.absolute_path) throw new Error('当前素材没有可用的本地文件路径');
    if(!item.absolute_path){
        await loadDetailViewerFileInfo();
        item = detailViewerFileItem();
    }
    await apiJsonResponse(assetManagerApi.revealAssetFile({asset_id:params.get('asset_id') || '', url:params.get('url') || '', path:item.absolute_path || ''}));
    setStatus('已在文件夹中定位素材');
}

async function returnFromDetailViewer(destination='origin'){
    const originTab = assetBoardById(detailViewerState.originTab) ? detailViewerState.originTab : activeTab;
    if(!closeDetailPreview()) return;
    await activateAssetBoard(destination === 'home' ? 'registry' : originTab);
}

async function hydrateDetailRegistryAsset(id){
    if(!id) return;
    try {
        const canvasItem = detailMediaCanvasItems().find(item => item.id === id || detailMediaCanvasPersistId(item) === id) || detailViewerState.items.find(item => item.id === id || detailMediaCanvasPersistId(item) === id) || null;
        if(canvasItem && !detailMediaCanvasPersistId(canvasItem)) await ensureDetailReferenceAssetIds([canvasItem],{silent:true});
        const assetId = canvasItem ? detailMediaCanvasPersistId(canvasItem) : (detailViewerState.source === 'registry' ? id : '');
        if(!assetId) return;
        const data = await apiJsonResponse(assetManagerApi.getRegistryAsset(assetId));
        const updated = normalizeRegistryAsset(data.asset || {});
        if(!updated.id) return;
        const registryIndex = registryAssets.findIndex(item => item.id === updated.id);
        if(registryIndex >= 0) registryAssets[registryIndex] = {...registryAssets[registryIndex],...updated};
        else registryAssets.unshift(updated);
        if(selectedRegistryAssetId === updated.id) setRegistryDetail(updated); if(!updated.provenance && updated.has_provenance !== false && typeof hydrateRegistryAssetProvenance === 'function') void hydrateRegistryAssetProvenance(updated.id);
        if(detailViewerState.open){
            const mergeItem = item => {
                if(item.id !== id && detailMediaCanvasPersistId(item) !== updated.id) return item;
                if(detailViewerState.source === 'registry') return {...item,...updated};
                mergeResolvedReferenceAsset(item,updated);
                return item;
            };
            detailViewerState.items = detailViewerState.items.map(mergeItem);
            detailViewerState.mediaCanvasItems = detailViewerState.mediaCanvasItems.map(mergeItem);
            if(!detailMediaCanvasItems().length && detailViewerState.mediaCanvasLayout?.[id]?.auto) delete detailViewerState.mediaCanvasLayout[id];
            if(detailMediaCanvasItems().length){
                syncDetailMediaCanvasActiveDom();
                refreshDetailImageVersionsPanelDom(); refreshDetailTranscriptTimeline(id, updated.id);
            } else if(!isDetailTextEditingActive()) renderDetailViewer();
        }
    } catch(err){ setStatus(err.message || '资产详情读取失败'); }
}

async function openDetailOfficeAsset(id){
    if(!id) return;
    const data = await apiJsonResponse(assetManagerApi.openRegistryAssetLocal(id));
    setStatus(`已使用本机文档应用打开：${data.name || 'Office 文件'}`);
}

function showDetailPreview(source, id, options={}){
    const suppliedItems = Array.isArray(options.items) ? options.items.filter(Boolean) : [];
    const item = suppliedItems.find(value => String(value.id || '') === String(id || '')) || detailViewerItem(source, id);
    if(!item) return;
    const items = (suppliedItems.length ? suppliedItems : detailViewerItems(source).filter(Boolean)).slice();
    let index = items.findIndex(value => value.id === item.id);
    if(index < 0){ items.unshift(item); index = 0; }
    let mediaCanvasItems = (Array.isArray(options.mediaCanvasItems) ? options.mediaCanvasItems : initialDetailMediaCanvasItems(source, item)).filter(Boolean);
    mediaCanvasItems = mediaCanvasItems.map(value => {
        const assetId=detailMediaCanvasPersistId(value,source);
        const explicit=String(value.image_version_selection || value.asset_version_id || value.reference_edit?.asset_version_id || '');
        if(assetId && detailViewerType(source,value)==='image' && !explicit){
            return {...value,url:`/api/asset-registry/assets/${encodeURIComponent(assetId)}/media`,reference_edit:null,image_version_selection:'original',asset_version_id:'',asset_version_number:0};
        }
        return value;
    });
    const storedReferenceCanvas = source === 'canvas-asset' && item.canvas_kind === 'reference';
    const referenceCanvasMode = Boolean(options.referenceCanvasMode || storedReferenceCanvas);
    const mediaCanvasAnnotations = storedReferenceCanvas && Array.isArray(item.reference_annotations) ? item.reference_annotations.map(value => ({
        ...value,
        width:Number(value.width || value.w || 280), height:Number(value.height || value.h || 120),
        backgroundColor:value.backgroundColor || value.background_color || '#202622',
        textColor:value.textColor || value.text_color || '#ffffff',
        fontSize:Math.max(8,Number(value.fontSize || value.font_size || 15)),
        padding:Math.max(2,Number(value.padding || 10)),
    })) : [];
    const mediaCanvasDrawings = initialDetailMediaCanvasDrawings(source,item,mediaCanvasItems);
    const mediaCanvasGroups = initialDetailMediaCanvasGroups(source,item,mediaCanvasItems,mediaCanvasAnnotations,mediaCanvasDrawings);
    const initialMediaCanvasObjectId = mediaCanvasGroups.find(group => group.memberIds.includes(item.id))?.id || item.id;
    invalidateDetailTextRequests();
    setDetailViewerState({
        open:true, source, id:item.id, index, items, text:'', textLoading:detailViewerType(source,item)==='text', textError:'', textEditing:false,
        textDraft:'', textTruncated:false, textLoaded:false, textExpectedVersion:null, textEncoding:'', textReadOnly:false,
        textSaving:false, textSearchQuery:'', textReplaceValue:'', textSearchIndex:0, textZoom:readDetailTextStoredZoom(), textWrapEnabled:false,
        textInspectorOpen:false, textBom:false, textStatsTimer:null,
        textVersions:[], textVersionsLoading:false, selectedTextVersion:null,
        textVersionEditing:false, textVersionError:'', modelInfo:null, modelInfoLoading:detailViewerType(source, item) === 'model', modelInfoError:'',
        wheelAt:0, audioZoom:1, fontScale:1, fontFit:1, fontLineWidth:0, fontExpanded:detailViewerFontExpandedPreference, fontListScrollTop:0,
        mediaCanvasItems, mediaCanvasActiveId:mediaCanvasItems.length ? item.id : '', mediaCanvasSelectedIds:new Set(mediaCanvasItems.length ? [initialMediaCanvasObjectId] : []), mediaCanvasSelectionOrder:mediaCanvasItems.length ? [initialMediaCanvasObjectId] : [],
        mediaCanvasLayout:initialDetailMediaCanvasLayout(source, mediaCanvasItems),
        mediaCanvasAnnotations,
        mediaCanvasDrawings,
        mediaCanvasGroups, mediaCanvasContextMenu:null,
        mediaCanvasEditingAnnotationId:'', mediaCanvasHistory:[], mediaCanvasSnap:true,
        mediaCanvasNormalizeBasis:'first', mediaCanvasExportScope:'all', mediaCanvasLibrarySelectedId:item.id,
        mediaCanvasLibraryQuery:'', mediaCanvasLibrarySort:registrySort || 'newest', mediaCanvasLibraryScope:detailMediaCanvasInitialLibraryScope(activeTab), mediaCanvasLibraryStorageRootId:'all', mediaCanvasLibraryScrollTop:0, mediaCanvasSidebarView:'detail',
        mediaCanvasLibraryVisible:mediaCanvasItems.length > 1 || referenceCanvasMode,
        mediaCanvasScale:1, mediaCanvasX:0, mediaCanvasY:0, mediaCanvasFitted:false,
        videoRanges:{}, videoExportRootId:'', videoExportBusy:'', videoStoryboardExpandedId:'',
        // 跳帧目标必须在首帧渲染前就写入状态，否则媒体画布节点重建后
        // 会丢掉只挂过一次的 loadedmetadata 监听，跳帧静默失效。
        startTime:options.startTime != null && Number.isFinite(Number(options.startTime))
            ? alignTimeToFps(Number(options.startTime), options.fps || Number(item?.frame_rate || item?.metadata?.frame_rate || 0))
            : null,
        imageVersions:[],imageVersionsAssetId:'',imageVersionsLoading:false,imageVersionSelectedId:'',imageVersionSwitchPendingId:'',imageVersionSwitchError:'',cancelImageVersionSwitch:cancelDetailImageVersionSwitch,
        // 画布节点的 LUT 配置与菜单状态每次打开详情都清零；
        // 但字段必须显式写在字面量里——整体重新赋值会把没列出的字段抹成 undefined，
        // 强度取不到值就会退化成 0（等于没套），这里漏一个字段就是「预览看起来没生效」。
        lutStrength:1, lutCompare:'applied', lutListScrollTop:0,
        mediaCanvasLut:{}, mediaCanvasLutPanel:'', mediaLutMenu:{open:false, step:'asset', assetId:''},
        referenceCanvasId:storedReferenceCanvas ? String(item.canvas_id || '') : '', referenceCanvasTitle:String(options.referenceCanvasTitle || (storedReferenceCanvas ? item.canvas_title || '参考画布' : '参考画布')), referenceCanvasTitleEditing:false, referenceCanvasTitleEditOriginal:'', referenceCanvasMode, referenceCanvasStructureId:referenceCanvasMode ? String(options.referenceCanvasStructureId || '') : '', referenceCanvasSaving:false,
        originTab:options.originTab || activeTab, returnFocus:options.returnFocus || document.activeElement, returnFocusAssetId:String(item.asset_id || item.id || '')
    });
    stopAssetHoverPreview();
    detailViewerSyncSelection(source, item);
    renderDetailViewer();
    if(!isDetailMediaCanvasMode(detailViewerType(source, item))){
        document.querySelector('.asset-detail-viewer .asset-detail-viewer-page')?.focus?.({preventScroll:true});
    }
    preloadDetailViewerNeighbors();
    loadDetailViewerText();
    loadDetailTextVersions();
    loadDetailImageVersions(item);
    loadDetailViewerFileInfo();
    if(['registry','canvas-asset'].includes(source) || detailMediaCanvasPersistId(item,source)) hydrateDetailRegistryAsset(item.id);
    document.body.classList.add('asset-lightbox-open');
    if((detailViewerType(source, item) === 'video' || options.startTime != null) && typeof window !== 'undefined' && !(window.GW?.bridges?.MediaPreviewPlayer || window.MediaPreviewPlayer)){
        ensureMediaPreviewPlayer();
    }
    if(options.startTime != null && Number.isFinite(Number(options.startTime))){
        const effectiveFps = options.fps || Number(item?.frame_rate || item?.metadata?.frame_rate || 0);
        const targetTime = alignTimeToFps(Number(options.startTime), effectiveFps);
        detailViewerState.startTime = targetTime;
        // seekDetailVideoTo 内部已具备 readyState 状态自适应与 loadedmetadata 事件监听，无需盲等一帧
        seekDetailVideoTo(targetTime, { play: true, fps: effectiveFps });
    }
}

function stopAssetHoverPreview(reset=true){
    const media = assetHoverPreviewMedia;
    if(!media) return;
    media.pause?.();
    if(reset){
        try { media.currentTime = 0; } catch(_) {}
    }
    media.closest?.('.asset-thumb')?.classList.remove('is-hover-playing');
    setAssetHoverPreviewMedia(null);
}

function startAssetHoverPreview(target){
    const thumb = target?.closest?.('.asset-grid .asset-thumb');
    const media = thumb?.querySelector?.('[data-asset-hover-preview]');
    if(!thumb || !media || media === assetHoverPreviewMedia) return;
    stopAssetHoverPreview();
    setAssetHoverPreviewMedia(media);
    if(media.tagName === 'VIDEO') media.muted = true;
    if(media.tagName === 'AUDIO') media.volume = .75;
    const playback = media.play?.();
    if(playback?.then){
        playback.then(() => thumb.classList.add('is-hover-playing')).catch(() => {
            if(assetHoverPreviewMedia === media) setAssetHoverPreviewMedia(null);
        });
    } else {
        thumb.classList.add('is-hover-playing');
    }
}

function mergeDetailExportedRegistryAsset(raw={}){
    const asset = normalizeRegistryAsset(raw);
    if(!asset.id) return null;
    const index = registryAssets.findIndex(item => item.id === asset.id);
    if(index >= 0) registryAssets[index] = {...registryAssets[index],...asset};
    else { registryAssets.unshift(asset); if(registryTotalKnown) setRegistryTotal(registryTotal + 1); }
    refreshDetailMediaCanvasLibraryGrid();
    return asset;
}

function detailViewerScrollableCanMove(element, direction){
    if(!element) return false;
    if(direction > 0) return element.scrollTop + element.clientHeight < element.scrollHeight - 2;
    return element.scrollTop > 2;
}

function enterCurrentDetailEditableContent(){
    if(!detailViewerState.open) return false;
    if(detailViewerState.referenceCanvasMode){
        const selected = detailMediaCanvasSingleSelectedImageItem();
        if(!selected){
            if(detailViewerState.mediaCanvasSelectedIds?.size) setStatus('请选择唯一一张图片进入单图编辑器');
            return false;
        }
        openDetailImageEditor(selected.id,{item:selected}).catch(err => setStatus(err.message || '无法打开单图编辑器'));
        return true;
    }
    const item = detailViewerState.items[detailViewerState.index]
        || detailViewerItem(detailViewerState.source,detailViewerState.id);
    if(!item) return false;
    const type = detailViewerType(detailViewerState.source,item);
    if(type === 'image'){
        openDetailImageEditor(item.id,{item}).catch(err => setStatus(err.message || '无法打开单图编辑器'));
        return true;
    }
    if(type === 'text' && detailViewerCanEditText(detailViewerState.source,item)){
        if(detailViewerState.textLoading || detailViewerState.textError || detailViewerState.textTruncated){
            setStatus('正文尚未准备好，暂时无法编辑');
            return false;
        }
        startDetailTextEdit();
        return true;
    }
    return false;
}

/** 元数据行渲染、播放器事件绑定与局部回填（置于文件后段，避免偏移既有 select 基线行号）。 */
function renderDetailViewerMetaRowItem(label, value, kind, item, display){
    const assetId = String(item?.asset_id || item?.id || '').trim();
    if(kind === 'asset_id'){
        const fullId = String(value || '').trim();
        const displayId = formatStableAssetIdDisplay(fullId);
        const copyBtn = (fullId && fullId !== '未关联') ? renderDetailCopyButton('id', fullId) : '';
        return `<div><dt>${escapeHtml(label)}</dt><dd title="${escapeAttr(fullId)}" style="display:flex;align-items:center;justify-content:space-between;gap:6px;min-width:0;"><span data-detail-meta-field="asset_id" data-detail-meta-asset-id="${escapeAttr(assetId)}" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(displayId)}</span>${copyBtn}</dd></div>`;
    }
    if(kind !== 'path'){
        const fieldAttr = ['resolution','frame_rate','duration','bitrate'].includes(kind)
            ? ` data-detail-meta-field="${escapeAttr(kind)}" data-detail-meta-asset-id="${escapeAttr(assetId)}"`
            : '';
        return `<div><dt>${escapeHtml(label)}</dt><dd${fieldAttr} title="${escapeAttr(value)}">${escapeHtml(display)}</dd></div>`;
    }
    const copyPathBtn = renderDetailCopyButton('path', value);
    if(item.is_remote){
        return `<div class="asset-detail-path-row"><dt>${escapeHtml(label)}</dt><dd style="display:flex;align-items:center;gap:6px;min-width:0;"><a class="asset-detail-path" style="flex:1 1 auto;min-width:0;" href="${escapeAttr(detailViewerUrl(detailViewerState.source, item))}" target="_blank" rel="noopener" title="${escapeAttr(value)}"><span>${escapeHtml(display)}</span><i data-lucide="external-link"></i></a>${copyPathBtn}</dd></div>`;
    }
    const canReveal = detailViewerFileParams(detailViewerState.source,item).toString().length > 0;
    return `<div class="asset-detail-path-row"><dt>${escapeHtml(label)}</dt><dd style="display:flex;align-items:center;gap:6px;min-width:0;"><button class="asset-detail-path" style="flex:1 1 auto;min-width:0;" type="button" data-detail-file-reveal ${canReveal ? '' : 'disabled'} title="${escapeAttr(value)}"><span data-detail-path-value>${escapeHtml(display)}</span><i data-lucide="folder-search"></i></button>${copyPathBtn}</dd></div>`;
}

function isPrimaryDetailMediaElement(mediaEl){
    if(!mediaEl) return false;
    if(mediaEl.closest?.('.asset-detail-media-minimap')) return false;
    const tagName = String(mediaEl.tagName || '').toUpperCase();
    if(tagName === 'VIDEO'){
        return Boolean(mediaEl.matches?.('video.asset-detail-player'));
    }
    if(tagName === 'AUDIO'){
        return Boolean(mediaEl.matches?.('audio.asset-detail-player'));
    }
    if(tagName === 'IMG'){
        if(mediaEl.matches?.('img.asset-lightbox-image')) return true;
        if(mediaEl.matches?.('img.asset-detail-media-node-content[data-detail-media-natural]')){
            const canvasNode = mediaEl.closest?.('[data-detail-media-canvas-node]');
            if(canvasNode && (!canvasNode.classList?.contains('asset-detail-media-node') || canvasNode.classList?.contains('is-video'))){
                return false;
            }
            return true;
        }
        return false;
    }
    return false;
}

function bindDetailViewerMediaMetaListeners(overlay, type){
    if(!overlay) return;
    if(type === 'video'){
        const readyVideo = overlay.querySelector('.asset-detail-media-node.is-active video.asset-detail-player')
            || overlay.querySelector('video.asset-detail-player');
        if(readyVideo){
            if(!readyVideo.dataset.detailMetaBound){
                readyVideo.dataset.detailMetaBound = '1';
                readyVideo.addEventListener('loadedmetadata', () => syncDetailMediaMetadataToInspector(readyVideo, {eventType:'loadedmetadata'}));
                readyVideo.addEventListener('durationchange', () => syncDetailMediaMetadataToInspector(readyVideo, {eventType:'durationchange'}));
                readyVideo.addEventListener('error', () => syncDetailMediaMetadataToInspector(readyVideo, {failed:true, eventType:'error'}));
            }
            if(Number(readyVideo.readyState || 0) >= 1 || readyVideo.error) syncDetailMediaMetadataToInspector(readyVideo);
        }
    } else if(type === 'image'){
        const readyImg = overlay.querySelector('.asset-detail-media-node.is-active:not(.is-video) img.asset-detail-media-node-content[data-detail-media-natural]')
            || overlay.querySelector('.asset-detail-media-node:not(.is-video) img.asset-detail-media-node-content[data-detail-media-natural]')
            || overlay.querySelector('img.asset-lightbox-image');
        if(readyImg){
            if(!readyImg.dataset.detailMetaBound){
                readyImg.dataset.detailMetaBound = '1';
                readyImg.addEventListener('load', () => syncDetailMediaMetadataToInspector(readyImg, {eventType:'load'}));
                readyImg.addEventListener('error', () => syncDetailMediaMetadataToInspector(readyImg, {failed:true, eventType:'error'}));
            }
            if(readyImg.complete && Number(readyImg.naturalWidth || 0) > 0) syncDetailMediaMetadataToInspector(readyImg);
        }
    }
}

function syncActiveDetailMediaFromDom(overlay){
    if(!overlay || !detailViewerState.open) return false;
    const activeId = detailActiveMetadataAssetId();
    if(!activeId) return false;
    const candidates = [
        ...(overlay.querySelectorAll?.('video.asset-detail-player, audio.asset-detail-player, img.asset-detail-media-node-content[data-detail-media-natural], img.asset-lightbox-image') || []),
    ];
    const target = candidates.find(el => {
        if(!isPrimaryDetailMediaElement(el)) return false;
        const elId = String(
            el.dataset?.detailMediaAssetId
            || el.dataset?.detailMediaNatural
            || el.closest?.('.asset-detail-media-node[data-detail-media-canvas-node]')?.dataset?.detailMediaCanvasNode
            || ''
        ).trim();
        return elId === activeId;
    });
    if(!target) return false;
    const tagName = String(target.tagName || '').toUpperCase();
    if(tagName === 'VIDEO' || tagName === 'AUDIO'){
        if(!target.dataset.detailMetaBound){
            target.dataset.detailMetaBound = '1';
            target.addEventListener('loadedmetadata', () => syncDetailMediaMetadataToInspector(target, {eventType:'loadedmetadata'}));
            target.addEventListener('durationchange', () => syncDetailMediaMetadataToInspector(target, {eventType:'durationchange'}));
            target.addEventListener('error', () => syncDetailMediaMetadataToInspector(target, {failed:true, eventType:'error'}));
        }
        if(Number(target.readyState || 0) >= 1 || target.error) return syncDetailMediaMetadataToInspector(target);
        return false;
    }
    if(tagName === 'IMG'){
        if(!target.dataset.detailMetaBound){
            target.dataset.detailMetaBound = '1';
            target.addEventListener('load', () => syncDetailMediaMetadataToInspector(target, {eventType:'load'}));
            target.addEventListener('error', () => syncDetailMediaMetadataToInspector(target, {failed:true, eventType:'error'}));
        }
        if(target.complete && Number(target.naturalWidth || 0) > 0) return syncDetailMediaMetadataToInspector(target);
    }
    return false;
}

function detailActiveMetadataAssetId(){
    if(!detailViewerState.open) return '';
    if(detailMediaCanvasItems().length && detailViewerState.mediaCanvasActiveId){
        return String(detailViewerState.mediaCanvasActiveId || '').trim();
    }
    const activeItem = detailViewerState.items[detailViewerState.index]
        || detailViewerItem(detailViewerState.source, detailViewerState.id);
    return String(activeItem?.asset_id || activeItem?.id || detailViewerState.id || '').trim();
}

function syncDetailMediaMetadataToInspector(mediaEl, {failed = false, eventType = ''} = {}){
    if(!isPrimaryDetailMediaElement(mediaEl)) return false;
    const tagName = String(mediaEl.tagName || '').toUpperCase();
    const mediaAssetId = String(
        mediaEl.dataset?.detailMediaAssetId
        || mediaEl.dataset?.detailMediaNatural
        || mediaEl.closest?.('.asset-detail-media-node[data-detail-media-canvas-node]')?.dataset?.detailMediaCanvasNode
        || ''
    ).trim();
    const activeId = detailActiveMetadataAssetId();
    if(!mediaAssetId || !activeId || mediaAssetId !== activeId) return false;
    const activeItem = detailMediaCanvasItems().find(it => String(it?.asset_id || it?.id || '') === activeId)
        || detailViewerState.items[detailViewerState.index]
        || detailViewerItem(detailViewerState.source, activeId)
        || null;
    if(activeItem && tagName === 'IMG' && detailViewerType(detailViewerState.source, activeItem) === 'video') return false;
    let width = 0, height = 0, duration = 0;
    const isError = Boolean(failed || eventType === 'error' || mediaEl.error);
    let settled = isError;
    if(tagName === 'VIDEO'){
        width = Number(mediaEl.videoWidth || 0);
        height = Number(mediaEl.videoHeight || 0);
        const rawDur = Number(mediaEl.duration || 0);
        if(Number.isFinite(rawDur) && rawDur > 0) duration = rawDur;
        if(eventType === 'loadedmetadata' || eventType === 'durationchange' || Number(mediaEl.readyState || 0) >= 1) settled = true;
    } else if(tagName === 'IMG'){
        width = Number(mediaEl.naturalWidth || 0);
        height = Number(mediaEl.naturalHeight || 0);
        if(eventType === 'load' || Boolean(mediaEl.complete)) settled = true;
    } else if(tagName === 'AUDIO'){
        const rawDur = Number(mediaEl.duration || 0);
        if(Number.isFinite(rawDur) && rawDur > 0) duration = rawDur;
        if(eventType === 'loadedmetadata' || eventType === 'durationchange' || Number(mediaEl.readyState || 0) >= 1) settled = true;
    } else {
        return false;
    }
    const applyResolved = targetItem => {
        if(!targetItem) return;
        if(width > 0 && height > 0){
            targetItem.width = width;
            targetItem.height = height;
        }
        if(duration > 0) targetItem.duration = duration;
        if(settled) targetItem._detailMetaSettled = true;
    };
    applyResolved(activeItem);
    if(registryDetail && String(registryDetail.asset_id || registryDetail.id || '').trim() === activeId){
        applyResolved(registryDetail);
    }
    if(Array.isArray(registryAssets)){
        const listHit = registryAssets.find(it => String(it?.asset_id || it?.id || '').trim() === activeId);
        if(listHit) applyResolved(listHit);
    }
    if(typeof detailMetaResolvedMap !== 'undefined' && detailMetaResolvedMap){
        const prev = detailMetaResolvedMap.get(activeId) || {};
        detailMetaResolvedMap.set(activeId, {
            width: width || prev.width || 0,
            height: height || prev.height || 0,
            frameRate: prev.frameRate || 0,
            duration: duration || prev.duration || 0,
        });
    }
    if(settled && typeof detailMetaSettledIds !== 'undefined' && detailMetaSettledIds){
        detailMetaSettledIds.add(activeId);
    }
    const effectiveW = width || Number(activeItem?.width || activeItem?.metadata?.width || 0);
    const effectiveH = height || Number(activeItem?.height || activeItem?.metadata?.height || 0);
    const effectiveFps = Number(activeItem?.frame_rate || activeItem?.metadata?.frame_rate || 0);
    const effectiveDur = duration || Number(activeItem?.duration || activeItem?.metadata?.duration || 0);
    const scopes = [document.querySelector('.asset-detail-viewer'), root].filter(Boolean);
    let updated = false;
    scopes.forEach(scope => {
        scope.querySelectorAll?.('[data-detail-meta-field][data-detail-meta-asset-id]').forEach(node => {
            if(String(node.dataset?.detailMetaAssetId || '').trim() !== activeId) return;
            const field = String(node.dataset?.detailMetaField || '');
            if(field === 'resolution'){
                if(effectiveW > 0 && effectiveH > 0){
                    const text = `${effectiveW} × ${effectiveH}`;
                    node.textContent = text;
                    node.title = text;
                    updated = true;
                } else if(settled && node.textContent === '读取中'){
                    node.textContent = '—';
                    node.title = '—';
                    updated = true;
                }
            } else if(field === 'frame_rate'){
                if(effectiveFps > 0){
                    const text = `${Number.isInteger(effectiveFps) ? effectiveFps : effectiveFps.toFixed(2)} fps`;
                    node.textContent = text;
                    node.title = text;
                    updated = true;
                } else if(settled && node.textContent === '读取中'){
                    node.textContent = '—';
                    node.title = '—';
                    updated = true;
                }
            } else if(field === 'duration'){
                if(Number.isFinite(effectiveDur) && effectiveDur > 0){
                    const text = formatMediaDuration(effectiveDur);
                    node.textContent = text;
                    node.title = text;
                    updated = true;
                } else if(settled && (node.textContent === '读取中' || node.textContent === '时长读取中')){
                    node.textContent = '—';
                    node.title = '—';
                    updated = true;
                }
            }
        });
    });
    return updated;
}

function handleDetailMediaMetaBridgeEvent(event){
    const target = event?.target;
    if(!target || !['loadedmetadata','durationchange','error'].includes(event.type)) return;
    if(target.matches?.('.asset-detail-viewer video.asset-detail-player, .asset-detail-viewer audio.asset-detail-player')){
        syncDetailMediaMetadataToInspector(target, {failed: event.type === 'error', eventType: event.type});
    }
}

function assetAuthPrincipalKey(){
    const auth = assetAuthContext().authState;
    const principal = auth.principal || {};
    const subject = principal.subject || principal.user_id || principal.username || '';
    if(!subject) return '';
    return JSON.stringify([principal.identity_domain || auth.auth_mode || '', subject]);
}

export { revealDetailViewerFile, returnFromDetailViewer, hydrateDetailRegistryAsset, openDetailOfficeAsset, showDetailPreview, stopAssetHoverPreview, startAssetHoverPreview, mergeDetailExportedRegistryAsset, detailViewerScrollableCanMove, enterCurrentDetailEditableContent, renderDetailViewerMetaRowItem, isPrimaryDetailMediaElement, bindDetailViewerMediaMetaListeners, syncActiveDetailMediaFromDom, detailActiveMetadataAssetId, syncDetailMediaMetadataToInspector, handleDetailMediaMetaBridgeEvent, assetAuthPrincipalKey };
