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

import { activateDetailMediaCanvasItem } from './media-canvas-viewport-actions.js';
import { addDetailMediaCanvasLibraryItem, refreshDetailMediaCanvasLibraryGrid, refreshDetailMediaCanvasSidebarDetail } from './media-canvas-library.js';
import { buildDetailMediaProgressiveMarkup } from './media-canvas-timeline.js';
import { detailMediaCanvasDisplayBox, detailMediaCanvasGroupBox, detailMediaCanvasSelection, renderDetailMediaCanvasContextMenu, setDetailMediaCanvasRawObjectBox } from './media-canvas-selection.js';
import { renderDetailMediaCanvasAnnotation, renderDetailMediaCanvasDrawing } from './media-canvas-annotations.js';
import { renderDetailMediaSelectCapsule } from './media-canvas-selection-render.js';
import { syncDetailMediaCanvasActiveDom } from './media-canvas-viewport-render.js';
import { DETAIL_MEDIA_CANVAS_GROUP_COLORS, alignTimeToFps, assetPreviewUrl, assetVideoUrl, canvasAssetsData, detailImageEditorState, detailMediaCanvasAnnotations, detailMediaCanvasDrawings, detailMediaCanvasGroup, detailMediaCanvasGroupForMember, detailMediaCanvasGroups, detailMediaCanvasItems, detailMediaCanvasMinimapVisible, detailMediaCanvasPersistId, detailMediaCanvasSelectedIds, detailMediaCanvasSelectionOrder, detailViewerItem, detailViewerState, detailViewerType, detailViewerUrl, escapeAttr, registryAssets, setRegistryCoverflowCurrentAssetId, setRegistryDetail, setSelectedRegistryAssetId, setStatus, syncRegistrySelectionDom, workflowThumb } from '../asset-manager.js';
import { detailMediaLutMap, renderDetailMediaLutButton, scheduleDetailMediaLutPaint } from './lut.js';
import './media-canvas-events.js';
import { switchDetailImageEditorAsset } from './preview-image-editor.js';
import { renderMediaNodeParametricSvg } from './preview-inspector-render.js';
import { detailViewerItems } from './preview-inspector.js';
import { renderDetailMediaVideoControls } from './preview-video.js';
function handleCoverflowChange(event){
    const detail = event.detail || {};
    const mode = String(detail.mode || 'fullscreen');
    const source = String(detail.source || 'registry');
    const id = String(detail.assetId || detail.currentAssetId || '').trim();
    if(!id) return;
    if(mode === 'editor'){
        if(detailImageEditorState && source === detailViewerState.source){
            detailImageEditorState.coverflowAssetId = id;
            switchDetailImageEditorAsset(detail).catch(err => setStatus(err.message || '无法切换 Coverflow 当前图片'));
        } else if(detailViewerState.open && (detailViewerState.referenceCanvasMode || document.querySelector('[data-detail-media-canvas-viewport]')) && (source === detailViewerState.source || source === 'registry')){
            const item = detailMediaCanvasItems().find(value => String(detailMediaCanvasPersistId(value, source) || value.id || '') === id);
            detailViewerState.mediaCanvasLibrarySelectedId = id;
            if(item){
                detailViewerState.mediaCanvasActiveId = item.id;
                detailViewerState.mediaCanvasSelectedIds = new Set([item.id]);
                detailViewerState.mediaCanvasSelectionOrder = [item.id];
                syncDetailMediaCanvasActiveDom();
                refreshDetailMediaCanvasSidebarDetail();
            } else {
                refreshDetailMediaCanvasLibraryGrid();
            }
        }
        return;
    }
    if(source !== 'registry') return;
    setRegistryCoverflowCurrentAssetId(id);
    const item = detailViewerItem('registry', id) || registryAssets.find(value => value.id === id);
    if(item){
        setSelectedRegistryAssetId(id);
        setRegistryDetail(item);
        syncRegistrySelectionDom();
    }
}

function handleCoverflowAddToReferenceCanvas(event){
    const detail = event.detail || {};
    const assetId = String(detail.assetId || detail.currentAssetId || '').trim();
    if(
        !assetId
        || detail.mode !== 'editor'
        || detail.scope !== 'reference-canvas'
        || !detailViewerState.open
        || (!detailViewerState.referenceCanvasMode && !document.querySelector('[data-detail-media-canvas-viewport]'))
        || (String(detail.source || '') !== String(detailViewerState.source || '') && String(detail.source || '') !== 'registry')
    ) return;
    const viewport = document.querySelector('[data-detail-media-canvas-viewport]');
    const rect = viewport?.getBoundingClientRect();
    if(!rect){ setStatus('参考画布不可用，无法加入当前图片'); return; }
    const existing = detailMediaCanvasItems().find(item => (
        String(detailMediaCanvasPersistId(item, detailViewerState.source) || item.id || '') === assetId
    ));
    if(existing){
        activateDetailMediaCanvasItem(existing.id);
        setStatus('当前图片已在参考画布中');
        return;
    }
    // The Coverflow payload is authoritative for the selected asset. Keep it
    // as a fallback when a paged/structured library projection has not yet
    // surfaced the same stable ID in its local candidate list.
    addDetailMediaCanvasLibraryItem(assetId,rect.left+rect.width/2,rect.top+rect.height/2,detail.asset || null);
}

function customBoardReferenceCanvases(board, items=[]){
    const availableIds = new Set(items.map(item => item.id));
    return (canvasAssetsData.canvases || []).filter(canvas => canvas.kind === 'reference').map(canvas => {
        const canvasItems = (canvasAssetsData.items || []).filter(item => item.canvas_id === canvas.id && availableIds.has(String(item.asset_id || '')));
        return {...canvas, boardAssetCount:canvasItems.length};
    }).filter(canvas => canvas.boardAssetCount > 0);
}

function paintAllDetailMediaLut(options = {}){
    Object.keys(detailMediaLutMap()).forEach(itemId => scheduleDetailMediaLutPaint(itemId, options));
}

function initialDetailMediaCanvasItems(source, item){
    if(!['image','video'].includes(detailViewerType(source, item))) return [];
    if(source === 'canvas-asset' && item?.canvas_kind === 'reference' && item?.canvas_id){
        return (canvasAssetsData.items || []).filter(value => value.canvas_id === item.canvas_id && ['image','video'].includes(detailViewerType(source, value)));
    }
    const selectedIds = detailMediaCanvasSelection(source);
    const selected = detailViewerItems(source).filter(value => selectedIds.has(value.id) && ['image','video'].includes(detailViewerType(source, value)));
    const values = selected.length > 1 ? [...selected, item] : [item];
    const unique = new Map();
    values.forEach(value => { if(value?.id) unique.set(value.id, value); });
    return [...unique.values()];
}

function detailMediaCanvasPersistKey(item={}, source=detailViewerState.source){
    return String(
        detailMediaCanvasPersistId(item,source)
        || item.reference_key
        || item.referenceKey
        || item.node_id
        || item.id
        || ''
    ).trim();
}

function detailMediaCanvasNaturalSize(item={}){
    const metadata = item.metadata && typeof item.metadata === 'object' ? item.metadata : {};
    let width = Number(item.natural_w || item.naturalWidth || metadata.width || item.width || 0);
    let height = Number(item.natural_h || item.naturalHeight || metadata.height || item.height || 0);
    if(!(width > 0) && height > 0) width = height * 16 / 9;
    if(!(height > 0) && width > 0) height = width * 9 / 16;
    if(!(width > 0) || !(height > 0)){
        width = detailViewerType(detailViewerState.source, item) === 'video' ? 1920 : 1600;
        height = detailViewerType(detailViewerState.source, item) === 'video' ? 1080 : 1000;
    }
    return {width:Math.max(80, Math.round(width)), height:Math.max(60, Math.round(height))};
}

function initialDetailMediaCanvasLayout(source, items=[]){
    const layout = {};
    if(source !== 'canvas-asset') return layout;
    items.forEach(item => {
        const width = Number(item.canvas_w || item.w || 0);
        const height = Number(item.canvas_h || item.h || 0);
        if(width > 0 && height > 0){
            layout[item.id] = {
                x:Number(item.canvas_x || 0),
                y:Number(item.canvas_y || 0),
                width:Math.max(80, width), height:Math.max(60, height), auto:false,
            };
        }
    });
    return layout;
}

function initialDetailMediaCanvasGroups(source, item, items=[], annotations=[], drawings=[]){
    if(source !== 'canvas-asset' || item?.canvas_kind !== 'reference') return [];
    const mediaIdByPersistId = new Map(items.map(value => [detailMediaCanvasPersistKey(value,source),value.id]).filter(([persistId]) => persistId));
    const annotationIds = new Set(annotations.map(value => value.id));
    const drawingIds = new Set(drawings.map(value => value.id));
    const claimed = new Set();
    const groups = (Array.isArray(item.reference_groups) ? item.reference_groups : []).slice(0,100).map((raw,index) => {
        const memberIds = (raw?.member_ids || raw?.memberIds || []).map(value => {
            const id = String(value || '');
            return mediaIdByPersistId.get(id) || (annotationIds.has(id) || drawingIds.has(id) ? id : '');
        }).filter(value => value && !claimed.has(value)).filter((value,memberIndex,values) => values.indexOf(value) === memberIndex);
        memberIds.forEach(value => claimed.add(value));
        return {
            id:String(raw?.id || `group_${index+1}`).slice(0,80),
            memberIds,
            color:/^#[0-9a-f]{6}$/i.test(String(raw?.color || '')) ? String(raw.color).toLowerCase() : DETAIL_MEDIA_CANVAS_GROUP_COLORS[index % DETAIL_MEDIA_CANVAS_GROUP_COLORS.length],
            padding:Math.max(0,Math.min(240,Number(raw?.padding ?? 18))),
            transparent:Boolean(raw?.transparent),
        };
    }).filter(group => group.memberIds.length > 1);
    drawings.filter(drawing => drawing.boundTo).forEach(drawing => {
        if(claimed.has(drawing.id)) return;
        const existing = groups.find(group => group.memberIds.includes(drawing.boundTo));
        if(existing){
            existing.memberIds.push(drawing.id);
            claimed.add(drawing.id);
            return;
        }
        if(claimed.has(drawing.boundTo)) return;
        const group = {
            id:`group_bound_${String(drawing.boundTo).replace(/[^a-z0-9_-]/gi,'').slice(0,40)}_${groups.length+1}`,
            memberIds:[drawing.boundTo,drawing.id], color:'#173a5e', padding:0, transparent:true,
        };
        groups.push(group);
        claimed.add(drawing.boundTo); claimed.add(drawing.id);
    });
    return groups;
}

function captureDetailMediaCanvasSnapshot(){
    const selectionOrder = detailMediaCanvasSelectionOrder();
    return {
        items:[...detailMediaCanvasItems()],
        layout:JSON.parse(JSON.stringify(detailViewerState.mediaCanvasLayout || {})),
        annotations:JSON.parse(JSON.stringify(detailMediaCanvasAnnotations())),
        drawings:JSON.parse(JSON.stringify(detailViewerState.mediaCanvasDrawings || [])),
        groups:JSON.parse(JSON.stringify(detailMediaCanvasGroups())),
        selectedIds:[...detailMediaCanvasSelectedIds()],
        selectionOrder:[...selectionOrder],
        activeId:detailViewerState.mediaCanvasActiveId || '',
        normalizeBasis:detailViewerState.mediaCanvasNormalizeBasis || 'first',
    };
}

function detailMediaCanvasSnapshotSignature(snapshot){
    return JSON.stringify({
        items:(snapshot.items || []).map(item => item.id), layout:snapshot.layout,
        annotations:snapshot.annotations, drawings:snapshot.drawings, groups:snapshot.groups,
    });
}

function snapDetailMediaCanvasValue(value){
    return detailViewerState.mediaCanvasSnap ? Math.round(Number(value || 0) / 10) * 10 : Number(value || 0);
}

function arrangeDetailMediaCanvasItems(mode='grid', preserveSizes=true){
    const items = detailMediaCanvasItems();
    if(!items.length) return;
    const gap = 10;
    const layout = detailViewerState.mediaCanvasLayout || {};
    const sizes = items.map(item => {
        const existing = layout[item.id];
        const natural = detailMediaCanvasNaturalSize(item);
        return {
            item,
            width:preserveSizes && existing?.width > 0 ? existing.width : natural.width,
            height:preserveSizes && existing?.height > 0 ? existing.height : natural.height,
        };
    });
    const next = {...layout};
    if(mode === 'horizontal' || mode === 'vertical'){
        let cursor = 0;
        sizes.forEach(value => {
            next[value.item.id] = {
                x:mode === 'horizontal' ? cursor : 0,
                y:mode === 'vertical' ? cursor : 0,
                width:value.width, height:value.height, auto:true,
            };
            cursor += (mode === 'horizontal' ? value.width : value.height) + gap;
        });
    } else {
        const columns = Math.max(1, Math.ceil(Math.sqrt(sizes.length)));
        const rows = [];
        for(let index=0; index<sizes.length; index += columns) rows.push(sizes.slice(index,index + columns));
        const rowWidths = rows.map(row => row.reduce((total,value) => total + value.width, 0) + Math.max(0,row.length - 1) * gap);
        const canvasWidth = Math.max(...rowWidths, 1);
        let y = 0;
        rows.forEach((row,rowIndex) => {
            const rowHeight = Math.max(...row.map(value => value.height), 1);
            let x = (canvasWidth - rowWidths[rowIndex]) / 2;
            row.forEach(value => {
                next[value.item.id] = {x, y, width:value.width, height:value.height, auto:true};
                x += value.width + gap;
            });
            y += rowHeight + gap;
        });
    }
    Object.entries(next).forEach(([id,box]) => {
        if(layout[id]) setDetailMediaCanvasRawObjectBox(id,box);
        else layout[id] = box;
    });
    detailViewerState.mediaCanvasLayout = layout;
    detailViewerState.mediaCanvasFitted = false;
}

function ensureDetailMediaCanvasLayout(){
    const items = detailMediaCanvasItems();
    const layout = detailViewerState.mediaCanvasLayout || {};
    if(items.some(item => !(layout[item.id]?.width > 0 && layout[item.id]?.height > 0))) arrangeDetailMediaCanvasItems('grid', false);
}

function detailMediaCanvasMetrics(items=detailMediaCanvasItems()){
    ensureDetailMediaCanvasLayout();
    const layout = detailViewerState.mediaCanvasLayout || {};
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    const includeBox = box => {
        const x = Number(box.x || 0), y = Number(box.y || 0);
        minX = Math.min(minX,x); minY = Math.min(minY,y);
        maxX = Math.max(maxX,x + Number(box.width || 0)); maxY = Math.max(maxY,y + Number(box.height || 0));
    };
    items.forEach(item => {
        const box = detailMediaCanvasDisplayBox(item,layout[item.id] || {});
        includeBox(box);
    });
    (detailViewerState.mediaCanvasAnnotations || []).forEach(note => {
        includeBox({x:note.x,y:note.y,width:note.width || 280,height:note.height || 120});
    });
    detailMediaCanvasGroups().forEach(group => {
        const box = detailMediaCanvasGroupBox(group);
        if(box) includeBox(box);
    });
    (detailViewerState.mediaCanvasDrawings || []).forEach(drawing => (drawing.points || []).forEach(point => {
        const x = Number(point.x || 0), y = Number(point.y || 0);
        minX = Math.min(minX,x - 20); minY = Math.min(minY,y - 20);
        maxX = Math.max(maxX,x + 20); maxY = Math.max(maxY,y + 20);
    }));
    if(!Number.isFinite(minX)){ minX = 0; minY = 0; maxX = 1; maxY = 1; }
    const width = Math.max(1,maxX-minX);
    const height = Math.max(1,maxY-minY);
    return {
        columns:Math.max(1, Math.ceil(Math.sqrt(Math.max(1, items.length)))),
        rows:Math.max(1, Math.ceil(items.length / Math.max(1, Math.ceil(Math.sqrt(Math.max(1, items.length)))))),
        gap:10, minX, minY, maxX, maxY, width, height,
    };
}

function renderDetailMediaCanvasNode(source, item){
    const type = detailViewerType(source, item);
    const currentUrl = detailViewerUrl(source, item);
    const assetId = detailMediaCanvasPersistId(item, source);
    const explicitVersion = /\/image-versions\/[^/?#]+\/media(?:\?|#|$)/i.test(currentUrl);
    const url = type === 'image' && assetId && !explicitVersion
        ? `/api/asset-registry/assets/${encodeURIComponent(assetId)}/media`
        : String(item.assetUrl || item.asset_url || item.original_url || currentUrl || '');
    if(!detailViewerState.mediaCanvasLayout[item.id]){
        detailViewerState.mediaCanvasLayout[item.id] = {x:0,y:0,...detailMediaCanvasNaturalSize(item)};
    }
    const layoutBox=detailViewerState.mediaCanvasLayout[item.id]; const box=detailViewerType(source,item)==='video'?{...layoutBox,height:Math.max(1,Number(layoutBox.width||0)*9/16)}:layoutBox;
    const active = item.id === detailViewerState.mediaCanvasActiveId;
    const group = detailMediaCanvasGroupForMember(item.id);
    const objectId = group?.id || item.id;
    const grouped = Boolean(group);
    const selected = !grouped && detailMediaCanvasSelectedIds().has(item.id);
    const selectedViaGroup = Boolean(group && detailMediaCanvasSelectedIds().has(group.id)); const hasVideoPlayer = type === 'video';
    const previewFallback = type === 'workflow' ? '' : assetPreviewUrl(url, 2048, item);
    const videoSource = type === 'video' ? assetVideoUrl(url, item) : '';
    const jumpTarget = active && detailViewerState.startTime != null
        && Number.isFinite(Number(detailViewerState.startTime))
        ? alignTimeToFps(Number(detailViewerState.startTime), Number(item.frame_rate || item.metadata?.frame_rate || 0))
        : null;
    // 跳帧目标同时写进媒体地址：节点重建不会丢时间点，浏览器加载后直接从该帧起播。
    const videoSrcWithJump = jumpTarget != null && videoSource && !videoSource.includes('#t=')
        ? `${videoSource}#t=${jumpTarget}`
        : videoSource;
    const edit = (item.reference_edit && typeof item.reference_edit === 'object')
        ? item.reference_edit
        : (item.edit && typeof item.edit === 'object' ? item.edit : null);
    const prog = buildDetailMediaProgressiveMarkup(type, edit, url, previewFallback, assetId, item, box);
    const media = type === 'workflow'
        ? workflowThumb(item)
        : type === 'video'
            ? `<video class="asset-detail-media-node-content asset-detail-player" src="${escapeAttr(videoSrcWithJump)}" playsinline preload="${active ? 'auto' : 'metadata'}" data-detail-media-natural="${escapeAttr(item.id)}"></video>`
            : (edit
                ? renderMediaNodeParametricSvg(item, edit, url, previewFallback)
                : `<img class="asset-detail-media-node-content" src="${escapeAttr(prog.initialImgSrc)}" ${prog.progressiveAttrs} data-preview-fallback="${escapeAttr(item.name || '图片')}" data-detail-media-natural="${escapeAttr(item.id)}" alt="${escapeAttr(item.name || '素材')}" draggable="false" loading="eager" decoding="async">`);
    const centerPlay = type === 'video'
        ? `<div class="asset-detail-video-center-play-socket" aria-hidden="true"><button class="asset-detail-video-center-play hw-play-capsule" type="button" data-detail-video-action="toggle" data-detail-video-for="${escapeAttr(item.id)}" aria-label="播放视频" title="播放 / 暂停（Space）"><i class="asset-detail-video-icon-play" data-lucide="play"></i><i class="asset-detail-video-icon-pause" data-lucide="pause"></i></button></div>`
        : '';
    const playerWindow = type === 'video' ? `<div class="asset-detail-media-node-clip viewport-bezel asset-detail-video-player-window" data-detail-video-player-window data-detail-video-frame data-detail-video-drag-handle style="aspect-ratio:16 / 9">${media}${centerPlay}</div>` : ''; const videoControls = hasVideoPlayer ? renderDetailMediaVideoControls(item, playerWindow) : '';
    const handles = ['nw','n','ne','e','se','s','sw','w'].map(direction => `<span class="asset-detail-media-resize-handle handle-${direction}" data-detail-media-resize="${direction}" aria-hidden="true"></span>`).join('');
    return `<article class="asset-detail-media-node ${type === 'video' ? 'is-video' : ''} ${hasVideoPlayer ? 'is-video-player-expanded' : ''} ${active ? 'is-active' : ''} ${selected ? 'is-selected' : ''} ${selectedViaGroup ? 'is-selected-via-group' : ''} ${grouped ? 'is-group-member' : ''}" data-detail-media-canvas-node="${escapeAttr(item.id)}" data-detail-media-object="${escapeAttr(objectId)}" ${hasVideoPlayer ? 'data-detail-media-canvas-video-expanded' : ''} ${grouped ? `data-detail-media-group-member="${escapeAttr(item.id)}"` : ''} style="left:${box.x}px;top:${box.y}px;width:${box.width}px;height:${box.height}px" tabindex="0" aria-label="选择 ${escapeAttr(item.name || '画布素材')}" aria-selected="${selected || selectedViaGroup}">
        ${hasVideoPlayer ? videoControls : `<div class="asset-detail-media-node-clip"${prog.clipAspectStyle ? ` data-detail-media-aspect${prog.clipAspectStyle}` : ''}>${media}${prog.progressiveBadge}${centerPlay}</div>`}${hasVideoPlayer ? '' : handles}
    </article>`;
}

function renderDetailMediaCanvasGroup(group){
    const box = detailMediaCanvasGroupBox(group);
    if(!box) return '';
    const selected = detailMediaCanvasSelectedIds().has(group.id);
    const handles = ['nw','n','ne','e','se','s','sw','w'].map(direction => `<span class="asset-detail-media-resize-handle handle-${direction}" data-detail-media-resize="${direction}" aria-hidden="true"></span>`).join('');
    return `<article class="asset-detail-media-group ${group.transparent ? 'is-transparent' : ''} ${selected ? 'is-selected' : ''}" data-detail-media-group-node="${escapeAttr(group.id)}" data-detail-media-object="${escapeAttr(group.id)}" style="left:${box.x}px;top:${box.y}px;width:${box.width}px;height:${box.height}px;--media-group-color:${escapeAttr(group.color || '#173a5e')}" tabindex="0" aria-label="图片组，包含 ${(group.memberIds || []).length} 个对象" aria-selected="${selected}">${handles}</article>`;
}

function renderDetailMediaCanvasToolButtons(){
    const selectedCount = detailMediaCanvasSelectedIds().size;
    const selectedGroupCount = detailMediaCanvasSelectionOrder().filter(id => detailMediaCanvasGroup(id)).length;
    const normalizeBasis = detailViewerState.mediaCanvasNormalizeBasis || 'first';
    return `<div class="asset-detail-media-tool-group" role="group" aria-label="画布创建工具">
        <button class="hw-btn" type="button" data-detail-media-context-action="annotation"><i data-lucide="message-square-text"></i><span>注释</span></button>
        <button class="hw-btn ${detailViewerState.mediaCanvasSnap ? 'is-active' : ''}" type="button" data-detail-media-context-action="snap" aria-pressed="${detailViewerState.mediaCanvasSnap}"><i data-lucide="magnet"></i><span>吸附网格</span></button>
    </div>
    <div class="asset-detail-media-tool-group" role="group" aria-label="排列">
        <button class="hw-btn" type="button" data-detail-media-context-action="arrange-grid" title="网格排列"><i data-lucide="grid-2x2"></i><span>网格</span></button>
        <button class="hw-btn" type="button" data-detail-media-context-action="arrange-horizontal" title="水平排列"><i data-lucide="rows-3"></i><span>横排</span></button>
        <button class="hw-btn" type="button" data-detail-media-context-action="arrange-vertical" title="垂直排列"><i data-lucide="columns-3"></i><span>竖排</span></button>
    </div>
    <div class="asset-detail-media-tool-group" role="group" aria-label="分组">
        <button class="hw-btn" type="button" data-detail-media-context-action="group" title="打组 Ctrl+G" ${selectedCount < 2 ? 'disabled' : ''}><i data-lucide="group"></i><span>打组</span></button>
        <button class="hw-btn" type="button" data-detail-media-context-action="ungroup" title="解组 Ctrl+Shift+G" ${!selectedGroupCount ? 'disabled' : ''}><i data-lucide="ungroup"></i><span>解组</span></button>
    </div>
    <div class="asset-detail-media-tool-group" role="group" aria-label="对齐">
        <button class="hw-btn" type="button" data-detail-media-context-action="align-left" title="左对齐"><i data-lucide="align-start-vertical"></i></button>
        <button class="hw-btn" type="button" data-detail-media-context-action="align-center-x" title="水平居中"><i data-lucide="align-center-vertical"></i></button>
        <button class="hw-btn" type="button" data-detail-media-context-action="align-right" title="右对齐"><i data-lucide="align-end-vertical"></i></button>
        <button class="hw-btn" type="button" data-detail-media-context-action="align-top" title="顶部对齐"><i data-lucide="align-start-horizontal"></i></button>
        <button class="hw-btn" type="button" data-detail-media-context-action="align-center-y" title="垂直居中"><i data-lucide="align-center-horizontal"></i></button>
    </div>
    <div class="asset-detail-media-tool-group" role="group" aria-label="规格化">
        ${renderDetailMediaSelectCapsule('basis', normalizeBasis, 'toolbar')}
        <button class="hw-btn" type="button" data-detail-media-context-action="normalize-width" title="统一宽度"><i data-lucide="move-horizontal"></i></button>
        <button class="hw-btn" type="button" data-detail-media-context-action="normalize-height" title="统一高度"><i data-lucide="move-vertical"></i></button>
        <button class="hw-btn" type="button" data-detail-media-context-action="normalize-original" title="恢复原始尺寸"><i data-lucide="maximize"></i></button>
    </div>
    <!-- 【QIN-669】注释底色已移至注释块正上方跟随卡片 [data-detail-annotation-settings-card]。 -->
    <!-- 【QIN-580】原「文字」控件（注释文字色）位置改为 LUT 入口。 -->
    ${renderDetailMediaLutButton()}
    <div class="asset-detail-media-tool-group asset-detail-media-export-tools" role="group" aria-label="输出">
        ${renderDetailMediaSelectCapsule('scope', detailViewerState.mediaCanvasExportScope === 'selection' ? 'selection' : 'all', 'toolbar')}
        <button class="hw-btn" type="button" data-detail-media-context-action="export"><i data-lucide="download"></i><span>导出</span></button>
        <button class="hw-btn" type="button" data-detail-media-context-action="save-image"><i data-lucide="image-down"></i><span>保存图片</span></button>
        <small>${detailViewerState.mediaCanvasExportScope === 'selection' ? (selectedCount ? `输出已选 ${selectedCount} 项` : '请先选择对象') : '输出全部画布'}</small>
    </div>`;
}

function renderDetailMediaCanvas(source, currentItem){
    const items = detailMediaCanvasItems();
    const metrics = detailMediaCanvasMetrics(items);
    const scale = Math.max(.005, Math.min(4, Number(detailViewerState.mediaCanvasScale || 1)));
    const x = Number(detailViewerState.mediaCanvasX || 0);
    const y = Number(detailViewerState.mediaCanvasY || 0);
    const activeId = detailViewerState.mediaCanvasActiveId || items[0]?.id || '';
    const activeItem = items.find(item => item.id === activeId) || items[0] || null;
    const hasVideo = Boolean(activeItem && detailViewerType(source,activeItem) === 'video');
    const minimapScale = Math.min(196 / Math.max(1, metrics.width), 106 / Math.max(1, metrics.height));
    const gridPos = `${x*scale}px ${y*scale}px,${x*scale}px ${y*scale}px`;
    const gridSize = `${24*scale}px ${24*scale}px,${24*scale}px ${24*scale}px`;
    const worldStyle = [
        `width:${metrics.width}px`,
        `height:${metrics.height}px`,
        `--media-handle-size:${10/scale}px`,
        `--media-handle-half:${-5/scale}px`,
        `--media-outline-size:${2/scale}px;--media-badge-zoom:${Math.max(1, 1/Math.max(0.15, scale)).toFixed(4)}`,
        `zoom:${scale};left:${x}px;top:${y}px`,
    ].join(';');
    const helpExpanded = Boolean(detailViewerState.mediaCanvasHelpExpanded);
    const helpHints = [
        '<span>左键选择/框选</span>',
        '<span><kbd>Shift</kbd> 加选</span>',
        '<span><kbd>Space</kbd> 播放/暂停，中键拖动画布</span>',
        '<span><kbd>Ctrl+A</kbd> 全选</span>',
        '<span><kbd>Ctrl+C/V</kbd> 复制/粘贴</span>',
        '<span><kbd>Ctrl+Z</kbd> 撤销</span>',
    ].join('');
    const helpBar = `<button class="asset-detail-media-canvas-help-toggle" type="button" data-detail-media-canvas-help-toggle aria-label="快捷键提示" aria-expanded="${helpExpanded}" title="快捷键提示"><i data-lucide="keyboard" aria-hidden="true"></i></button><div class="asset-detail-media-canvas-help-hints" data-detail-media-canvas-help-hints>${helpHints}</div><b data-detail-media-canvas-scale>${Math.round(scale * 100)}%</b>`;
    return `<div class="asset-detail-media-canvas-shell ${hasVideo ? 'has-video-controls' : ''}" data-detail-media-canvas-shell>
        <div
            class="asset-detail-media-canvas-viewport ${hasVideo ? 'has-video-dock' : ''}" data-detail-media-canvas-viewport tabindex="0" aria-label="无限画布，左键选择或框选，Shift 加选，空格播放或暂停，中键拖动画布，滚轮缩放">
            <div class="asset-detail-media-canvas-grid ${detailViewerState.mediaCanvasSnap ? '' : 'is-snap-off'}" style="background-position:${gridPos};background-size:${gridSize}" aria-hidden="true"></div>
            <div class="asset-detail-media-canvas-world" data-detail-media-canvas-world style="${worldStyle}">
                ${detailMediaCanvasGroups().map(renderDetailMediaCanvasGroup).join('')}
                <svg class="asset-detail-media-drawings" width="${metrics.width}" height="${metrics.height}" viewBox="0 0 ${metrics.width} ${metrics.height}" overflow="visible" aria-hidden="true"></svg>
                ${items.map(value => renderDetailMediaCanvasNode(source, value)).join('')}
                ${detailMediaCanvasDrawings().map(renderDetailMediaCanvasDrawing).join('')}
                ${(detailViewerState.mediaCanvasAnnotations || []).map(renderDetailMediaCanvasAnnotation).join('')}
            </div>
            <div class="asset-detail-media-canvas-help ${helpExpanded ? 'is-expanded' : ''}" data-detail-media-canvas-help>${helpBar}</div>
            <aside class="asset-detail-media-minimap ${detailMediaCanvasMinimapVisible ? '' : 'is-hidden'}" aria-label="画布缩略图" aria-hidden="${!detailMediaCanvasMinimapVisible}">
                <header><span>画布缩略图</span><b>${items.length}</b><button class="asset-detail-media-minimap-toggle is-active" type="button" data-detail-media-minimap-toggle aria-pressed="true" title="隐藏画布缩略图" aria-label="隐藏画布缩略图"><i data-lucide="eye-off"></i></button></header>
                <div class="asset-detail-media-minimap-world" style="width:${Math.max(1,metrics.width * minimapScale)}px;height:${Math.max(1,metrics.height * minimapScale)}px">${items.map(value => {
                    const type = detailViewerType(source, value);
                    const url = detailViewerUrl(source, value);
                    const box = detailViewerState.mediaCanvasLayout?.[value.id] || {};
                    const edit = (value.reference_edit && typeof value.reference_edit === 'object') ? value.reference_edit : (value.edit && typeof value.edit === 'object' ? value.edit : null);
                    const preview = type === 'workflow'
                        ? workflowThumb(value)
                        : (edit
                            ? renderMediaNodeParametricSvg(value, edit, url, '')
                            : `<img src="${escapeAttr(assetPreviewUrl(url, 320, value))}" alt="">`);
                    return `<button class="${value.id === activeId ? 'is-active' : ''}" type="button" data-detail-media-canvas-node="${escapeAttr(value.id)}" title="${escapeAttr(value.name || '画布素材')}" style="left:${(Number(box.x || 0)-metrics.minX) * minimapScale}px;top:${(Number(box.y || 0)-metrics.minY) * minimapScale}px;width:${Math.max(2,Number(box.width || 0) * minimapScale)}px;height:${Math.max(2,Number(box.height || 0) * minimapScale)}px">${preview}</button>`;
                }).join('')}</div>
            </aside>
            ${renderDetailMediaCanvasContextMenu()}
            <!-- QIN-669 注释设置卡片已随注释块内联渲染 -->
        </div>
    </div>`;
}

export { handleCoverflowChange, handleCoverflowAddToReferenceCanvas, customBoardReferenceCanvases, paintAllDetailMediaLut, initialDetailMediaCanvasItems, detailMediaCanvasPersistKey, detailMediaCanvasNaturalSize, initialDetailMediaCanvasLayout, initialDetailMediaCanvasGroups, captureDetailMediaCanvasSnapshot, detailMediaCanvasSnapshotSignature, snapDetailMediaCanvasValue, arrangeDetailMediaCanvasItems, ensureDetailMediaCanvasLayout, detailMediaCanvasMetrics, renderDetailMediaCanvasNode, renderDetailMediaCanvasGroup, renderDetailMediaCanvasToolButtons, renderDetailMediaCanvas };
