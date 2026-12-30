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

import { captureDetailMediaCanvasSnapshot, detailMediaCanvasNaturalSize } from './media-canvas-viewport.js';
import { convertDetailMediaCanvasImageToPng, renderDetailMediaCanvasPng } from './media-canvas-export.js';
import { detailMediaCanvasActionIds, detailMediaCanvasVisualOrder } from './media-canvas-viewport-actions.js';
import { detailMediaCanvasAnnotation, detailMediaCanvasDrawing, pushDetailMediaCanvasHistory, scheduleDetailMediaCanvasVideoPlayerRepair, syncDetailMediaAnnotationSettingsCardDom } from './media-canvas-annotations.js';
import { detailMediaCanvasNextLayout, detailMediaCanvasWorldPoint, syncDetailReferenceTitleFromDom } from './media-canvas-viewport-render.js';
import { refreshDetailMediaCanvasSidebarDetail } from './media-canvas-library.js';
import { renderDetailMediaSelectCapsule } from './media-canvas-selection-render.js';
import { syncDetailMediaCanvasVideoPreload } from './media-canvas-timeline.js';
import './media-canvas-events.js';
import { DETAIL_MEDIA_CANVAS_GROUP_COLORS, detailMediaCanvasDrawings, detailMediaCanvasExpandedObjectIds, detailMediaCanvasGroup, detailMediaCanvasGroupForMember, detailMediaCanvasGroups, detailMediaCanvasItems, detailMediaCanvasObjectIds, detailMediaCanvasSelectedIds, detailMediaCanvasSelectionObjectId, detailMediaCanvasSelectionOrder, detailViewerState, detailViewerType, detailViewerUrl, detailViewerVideo, registrySelectedIds, selectedAssetIds, selectedCanvasAssetIds, selectedLocalIds, selectedLocalUploadIds, setStatus } from '../asset-manager.js';
import { renderDetailViewer } from './preview-inspector-render.js';
import { detailViewerItems } from './preview-inspector.js';
function detailMediaCanvasSelection(source){
    if(source === 'registry') return registrySelectedIds;
    if(source === 'asset') return selectedAssetIds;
    if(source === 'localup') return selectedLocalUploadIds;
    if(source === 'local') return selectedLocalIds;
    if(source === 'canvas-asset') return selectedCanvasAssetIds;
    return new Set();
}

function setDetailMediaCanvasSelection(ids=[], activeId=''){
    const validIds = new Set(detailMediaCanvasObjectIds());
    const order = [];
    ids.forEach(id => {
        const objectId = detailMediaCanvasSelectionObjectId(id);
        if(validIds.has(objectId) && !order.includes(objectId)) order.push(objectId);
    });
    detailViewerState.mediaCanvasSelectedIds = new Set(order);
    detailViewerState.mediaCanvasSelectionOrder = order;
    if(activeId) detailViewerState.mediaCanvasActiveId = activeId;
}

function detailMediaCanvasDrawingBox(drawingOrId){
    const drawing = typeof drawingOrId === 'string' ? detailMediaCanvasDrawing(drawingOrId) : drawingOrId;
    if(!drawing || !(drawing.points || []).length) return null;
    const points = drawing.points || [];
    const padding = Math.max(4,Number(drawing.width || 3));
    const minX = Math.min(...points.map(point => Number(point.x || 0))) - padding;
    const minY = Math.min(...points.map(point => Number(point.y || 0))) - padding;
    const maxX = Math.max(...points.map(point => Number(point.x || 0))) + padding;
    const maxY = Math.max(...points.map(point => Number(point.y || 0))) + padding;
    return {x:minX,y:minY,width:Math.max(8,maxX-minX),height:Math.max(8,maxY-minY),auto:false};
}

function detailMediaCanvasRawObjectBox(id){
    const note = detailMediaCanvasAnnotation(id);
    if(note) return {x:Number(note.x || 0),y:Number(note.y || 0),width:Number(note.width || 280),height:Number(note.height || 120),auto:false};
    const drawing = detailMediaCanvasDrawing(id);
    if(drawing) return detailMediaCanvasDrawingBox(drawing);
    return detailMediaCanvasItemDisplayBox(id,detailViewerState.mediaCanvasLayout?.[id] || null);
}

function detailMediaCanvasGroupBox(groupOrId){
    const group = typeof groupOrId === 'string' ? detailMediaCanvasGroup(groupOrId) : groupOrId;
    if(!group) return null;
    const boxes = (group.memberIds || []).map(detailMediaCanvasRawObjectBox).filter(Boolean);
    if(!boxes.length) return null;
    const padding = Math.max(group.transparent ? 0 : 4,Number(group.padding ?? 18));
    const minX = Math.min(...boxes.map(box => Number(box.x || 0)));
    const minY = Math.min(...boxes.map(box => Number(box.y || 0)));
    const maxX = Math.max(...boxes.map(box => Number(box.x || 0)+Number(box.width || 0)));
    const maxY = Math.max(...boxes.map(box => Number(box.y || 0)+Number(box.height || 0)));
    return {x:minX-padding,y:minY-padding,width:maxX-minX+padding*2,height:maxY-minY+padding*2,auto:false};
}

function detailMediaCanvasObjectBox(id){
    return detailMediaCanvasGroupBox(id) || detailMediaCanvasRawObjectBox(id);
}

function setDetailMediaCanvasRawObjectBox(id, box){
    const note = detailMediaCanvasAnnotation(id);
    if(note){
        const previousWidth = Math.max(1,Number(note.width || 280));
        const previousHeight = Math.max(1,Number(note.height || 120));
        const nextWidth = Math.max(120,Number(box.width || 280));
        const nextHeight = Math.max(64,Number(box.height || 120));
        if(Math.abs(nextWidth-previousWidth) > .01 || Math.abs(nextHeight-previousHeight) > .01){
            const scale = Math.max(.1,Math.sqrt((nextWidth/previousWidth)*(nextHeight/previousHeight)));
            note.fontSize = Math.max(8,Math.min(160,Number(note.fontSize || 15)*scale));
            note.padding = Math.max(2,Math.min(80,Number(note.padding || 10)*scale));
        }
        note.x = Number(box.x || 0); note.y = Number(box.y || 0);
        note.width = nextWidth; note.height = nextHeight;
        return;
    }
    const drawing = detailMediaCanvasDrawing(id);
    if(drawing){
        const previous = detailMediaCanvasDrawingBox(drawing);
        if(!previous) return;
        const nextWidth = Math.max(8,Number(box.width || previous.width));
        const nextHeight = Math.max(8,Number(box.height || previous.height));
        const scaleX = nextWidth / Math.max(1,previous.width);
        const scaleY = nextHeight / Math.max(1,previous.height);
        drawing.points = (drawing.points || []).map(point => ({
            x:Number(box.x || 0)+(Number(point.x || 0)-previous.x)*scaleX,
            y:Number(box.y || 0)+(Number(point.y || 0)-previous.y)*scaleY,
        }));
        drawing.width = Math.max(1,Math.min(40,Number(drawing.width || 3)*Math.sqrt(scaleX*scaleY)));
        return;
    }
    if(detailViewerState.mediaCanvasLayout?.[id]) detailViewerState.mediaCanvasLayout[id] = detailMediaCanvasNextLayout(id,detailViewerState.mediaCanvasLayout[id],box);
}

function setDetailMediaCanvasObjectBox(id, box){
    const group = detailMediaCanvasGroup(id);
    if(!group){ setDetailMediaCanvasRawObjectBox(id,box); return; }
    const memberBoxes = (group.memberIds || []).map(memberId => ({id:memberId,box:{...(detailMediaCanvasRawObjectBox(memberId) || {})}})).filter(value => value.box.width > 0 && value.box.height > 0);
    if(!memberBoxes.length) return;
    const padding = Math.max(group.transparent ? 0 : 4,Number(group.padding ?? 18));
    const minX = Math.min(...memberBoxes.map(value => Number(value.box.x || 0)));
    const minY = Math.min(...memberBoxes.map(value => Number(value.box.y || 0)));
    const maxX = Math.max(...memberBoxes.map(value => Number(value.box.x || 0)+Number(value.box.width || 0)));
    const maxY = Math.max(...memberBoxes.map(value => Number(value.box.y || 0)+Number(value.box.height || 0)));
    const sourceWidth = Math.max(1,maxX-minX);
    const sourceHeight = Math.max(1,maxY-minY);
    const outerWidth = sourceWidth+padding*2;
    const outerHeight = sourceHeight+padding*2;
    const scaleX = Math.max(.01,Number(box.width || outerWidth)/outerWidth);
    const scaleY = Math.max(.01,Number(box.height || outerHeight)/outerHeight);
    const scale = Math.max(.01,Math.min(scaleX,scaleY));
    const nextPadding = Math.max(group.transparent ? 0 : 4,Math.min(240,padding*scale));
    group.padding = nextPadding;
    const targetX = Number(box.x || 0)+nextPadding;
    const targetY = Number(box.y || 0)+nextPadding;
    memberBoxes.forEach(value => {
        setDetailMediaCanvasRawObjectBox(value.id,{
            ...value.box,
            x:targetX+(Number(value.box.x || 0)-minX)*scale,
            y:targetY+(Number(value.box.y || 0)-minY)*scale,
            width:Number(value.box.width || 0)*scale,
            height:Number(value.box.height || 0)*scale,
            auto:false,
        });
    });
}

function detailMediaCanvasSelectedAnnotationColor(kind){
    const note = [...detailMediaCanvasSelectedIds()].map(detailMediaCanvasAnnotation).find(Boolean) || detailMediaCanvasAnnotation(detailViewerState.mediaCanvasEditingAnnotationId);
    return kind === 'text' ? (note?.textColor || '#ffffff') : (note?.backgroundColor || '#202622');
}

function renderDetailMediaCanvasContextMenu(){
    const menu = detailViewerState.mediaCanvasContextMenu;
    if(!menu?.open) return '';
    const selectedCount = detailMediaCanvasSelectedIds().size || detailMediaCanvasObjectIds().length; const editableImage = detailMediaCanvasSingleSelectedImageItem();
    return `<div class="asset-detail-media-context-menu" data-detail-media-context-menu style="left:${Number(menu.x || 0)}px;top:${Number(menu.y || 0)}px" role="menu" aria-label="参考画布菜单">
        <button type="button" data-detail-media-context-action="edit-image" aria-label="编辑图片" role="menuitem" ${editableImage ? '' : 'disabled'} title="${editableImage ? '编辑当前选中图片' : '仅支持单选一张图片'}"><i data-lucide="pencil"></i><span>编辑图片</span><small>${editableImage ? '进入单图编辑器' : '仅支持单选一张图片'}</small></button><button type="button" data-detail-media-context-action="annotation" role="menuitem"><i data-lucide="message-square-text"></i><span>注释</span><small>增加输入文本</small></button>
        <button type="button" data-detail-media-context-action="export" role="menuitem"><i data-lucide="download"></i><span>导出</span><small>选择保存位置</small></button>
        <button type="button" data-detail-media-context-action="save-image" role="menuitem"><i data-lucide="image-down"></i><span>保存图片</span><small>保存到当前库</small></button>
        <section><header><span>排列</span><small>当前摆放顺序</small></header><div><button type="button" data-detail-media-context-action="arrange-grid" title="网格排列"><i data-lucide="grid-2x2"></i></button><button type="button" data-detail-media-context-action="arrange-horizontal" title="水平排列"><i data-lucide="rows-3"></i></button><button type="button" data-detail-media-context-action="arrange-vertical" title="垂直排列"><i data-lucide="columns-3"></i></button></div></section>
        <section><header><span>分组</span><small>整体移动缩放</small></header><div><button type="button" data-detail-media-context-action="group" title="打组 Ctrl+G" ${selectedCount < 2 ? 'disabled' : ''}><i data-lucide="group"></i></button><button type="button" data-detail-media-context-action="ungroup" title="解组 Ctrl+Shift+G" ${!detailMediaCanvasSelectionOrder().some(id => detailMediaCanvasGroup(id)) ? 'disabled' : ''}><i data-lucide="ungroup"></i></button></div></section>
        <section class="${selectedCount < 2 ? 'is-disabled' : ''}"><header><span>对齐</span><small>最后选择为基准</small></header><div><button type="button" data-detail-media-context-action="align-left" title="左对齐" ${selectedCount < 2 ? 'disabled' : ''}><i data-lucide="align-start-vertical"></i></button><button type="button" data-detail-media-context-action="align-center-x" title="水平居中" ${selectedCount < 2 ? 'disabled' : ''}><i data-lucide="align-center-vertical"></i></button><button type="button" data-detail-media-context-action="align-right" title="右对齐" ${selectedCount < 2 ? 'disabled' : ''}><i data-lucide="align-end-vertical"></i></button><button type="button" data-detail-media-context-action="align-top" title="顶部对齐" ${selectedCount < 2 ? 'disabled' : ''}><i data-lucide="align-start-horizontal"></i></button><button type="button" data-detail-media-context-action="align-center-y" title="垂直居中" ${selectedCount < 2 ? 'disabled' : ''}><i data-lucide="align-center-horizontal"></i></button></div></section>
        <section><header><span>规格化</span>${renderDetailMediaSelectCapsule('basis', detailViewerState.mediaCanvasNormalizeBasis || 'first', 'context')}</header><div><button type="button" data-detail-media-context-action="normalize-width" title="统一宽度"><i data-lucide="move-horizontal"></i></button><button type="button" data-detail-media-context-action="normalize-height" title="统一高度"><i data-lucide="move-vertical"></i></button><button type="button" data-detail-media-context-action="normalize-original" title="恢复原始尺寸"><i data-lucide="maximize"></i></button></div></section>
    </div>`;
}

function detailMediaCanvasDisplayBox(item,box={},source=detailViewerState.source){
    if(!box) return box;
    return detailViewerType(source,item)==='video'
        ? {...box,height:Math.max(1,Number(box.width||0)*9/16)}
        : {...box};
}

function detailMediaCanvasItemDisplayBox(id,box){
    const item=detailMediaCanvasItems().find(value=>value.id===id);
    return item ? detailMediaCanvasDisplayBox(item,box) : box;
}

function syncDetailMediaCanvasSelectionDom(){
    const selected = detailMediaCanvasSelectedIds();
    document.querySelectorAll('.asset-detail-viewer [data-detail-media-object]').forEach(node => {
        const id = node.dataset.detailMediaObject || '';
        const mediaId = node.dataset.detailMediaCanvasNode || '';
        const active = (mediaId || id) === detailViewerState.mediaCanvasActiveId;
        const isSelected = selected.has(id) && !node.hasAttribute('data-detail-media-group-member');
        const memberId = node.dataset.detailMediaGroupMember || '';
        const memberGroup = memberId ? detailMediaCanvasGroupForMember(memberId) : null;
        const selectedViaGroup = Boolean(node.hasAttribute('data-detail-media-canvas-node') && memberGroup && selected.has(memberGroup.id));
        node.classList.toggle('is-active', active);
        node.classList.toggle('is-selected', isSelected);
        node.classList.toggle('is-selected-via-group', selectedViaGroup);
        node.setAttribute('aria-selected', String(isSelected || selectedViaGroup));
    });
    syncDetailMediaAnnotationSettingsCardDom();
}

function syncDetailMediaCanvasVideoSelectionToolbar(){
    const activeId = detailViewerState.mediaCanvasActiveId || '';
    const item = detailMediaCanvasItems().find(value => value.id === activeId);
    const selectedCount = detailMediaCanvasSelectedIds().size;
    const toolbar = document.querySelector('.asset-detail-viewer .asset-detail-media-canvas-toolbar');
    if(!toolbar || !item) return;
    const filename = toolbar.querySelector('.asset-detail-media-canvas-filename');
    if(filename){
        filename.title = item.name || '';
        const label = filename.querySelector('strong');
        if(label) label.textContent = item.name || '未命名素材';
    }
    const remove = toolbar.querySelector('[data-detail-media-canvas-remove]');
    if(remove){ remove.dataset.detailMediaCanvasRemove = activeId; remove.disabled = !selectedCount; }
    const edit = toolbar.querySelector('[data-detail-media-context-action="edit-image"]');
    if(edit){
        const editable = Boolean(detailMediaCanvasSingleSelectedImageItem());
        edit.disabled = !editable;
        edit.title = editable ? '编辑当前选中图片' : '仅支持单选一张图片';
    }
    const group = toolbar.querySelector('[data-detail-media-context-action="group"]');
    if(group) group.disabled = selectedCount < 2;
    const ungroup = toolbar.querySelector('[data-detail-media-context-action="ungroup"]');
    if(ungroup) ungroup.disabled = !detailMediaCanvasSelectionOrder().some(id => detailMediaCanvasGroup(id));
    const output = toolbar.querySelector('.asset-detail-media-export-tools small');
    if(output) output.textContent = detailViewerState.mediaCanvasExportScope === 'selection' ? (selectedCount ? `输出已选 ${selectedCount} 项` : '请先选择对象') : '输出全部画布';
    const overlay = document.querySelector('.asset-detail-viewer');
    if(overlay) overlay.dataset.detailItemId = String(item.id || '');
    const page = overlay?.querySelector('.asset-detail-viewer-page');
    page?.setAttribute('aria-label',item.name || '素材详情');
}

function closeDetailMediaCanvasContextMenu(){
    detailViewerState.mediaCanvasContextMenu = null;
    document.querySelector('.asset-detail-viewer [data-detail-media-context-menu]')?.remove();
}

function selectDetailMediaCanvasItem(id, event={}){
    if(!id) return false;
    const previousActiveId = detailViewerState.mediaCanvasActiveId || '';
    const objectId = detailMediaCanvasSelectionObjectId(id);
    let order = detailMediaCanvasSelectionOrder();
    const selected = detailMediaCanvasSelectedIds();
    if(event.shiftKey){
        if(!selected.has(objectId)){
            selected.add(objectId);
            order.push(objectId);
        }
    } else if(event.ctrlKey || event.metaKey){
        if(selected.has(objectId)){
            selected.delete(objectId);
            order = order.filter(value => value !== objectId);
        } else {
            selected.add(objectId);
            order.push(objectId);
        }
    } else if(!selected.has(objectId) || selected.size !== 1){
        selected.clear();
        selected.add(objectId);
        order = [objectId];
    }
    detailViewerState.mediaCanvasSelectionOrder = order;
    detailViewerState.cancelImageVersionSwitch?.({refresh:false});
    const mediaItem = detailMediaCanvasItems().find(value => value.id === id);
    if(selected.has(objectId) && mediaItem) detailViewerState.mediaCanvasActiveId = id;
    else if(!selected.has(objectId) && detailViewerState.mediaCanvasActiveId === id){
        detailViewerState.mediaCanvasActiveId = [...order].reverse().map(value => {
            if(detailMediaCanvasItems().some(item => item.id === value)) return value;
            const group = detailMediaCanvasGroup(value);
            return (group?.memberIds || []).find(memberId => detailMediaCanvasItems().some(item => item.id === memberId)) || '';
        }).find(Boolean) || '';
    }
    const nextMediaId = selected.has(objectId) && mediaItem ? id : detailViewerState.mediaCanvasActiveId;
    if(previousActiveId && nextMediaId !== previousActiveId){
        const previousVideo = detailViewerVideo(previousActiveId);
        previousVideo?.pause?.();
    }
    const nextIndex = detailViewerState.items.findIndex(value => value.id === nextMediaId);
    if(nextIndex >= 0){ detailViewerState.id = nextMediaId; detailViewerState.index = nextIndex; }
    syncDetailMediaCanvasVideoPreload();
    syncDetailMediaCanvasSelectionDom();
    if(event.type !== 'pointerdown') scheduleDetailMediaCanvasVideoPlayerRepair();
    refreshDetailMediaCanvasSidebarDetail();
    return selected.has(objectId);
}

function resizeDetailMediaCanvasBox(origin, handle, dx, dy, preserveAspect=true){
    if(!preserveAspect){
        let x = Number(origin.x || 0), y = Number(origin.y || 0);
        let width = Number(origin.width || 280), height = Number(origin.height || 120);
        if(handle.includes('w')){ x += dx; width -= dx; }
        if(handle.includes('e')) width += dx;
        if(handle.includes('n')){ y += dy; height -= dy; }
        if(handle.includes('s')) height += dy;
        if(width < 120){ if(handle.includes('w')) x -= 120-width; width=120; }
        if(height < 64){ if(handle.includes('n')) y -= 64-height; height=64; }
        return {x,y,width,height,auto:false};
    }
    const aspect = Math.max(.01, origin.width / Math.max(1, origin.height));
    const horizontal = handle.includes('e') || handle.includes('w');
    const vertical = handle.includes('n') || handle.includes('s');
    const rawWidth = handle.includes('w') ? origin.width - dx : handle.includes('e') ? origin.width + dx : origin.width;
    const rawHeight = handle.includes('n') ? origin.height - dy : handle.includes('s') ? origin.height + dy : origin.height;
    const widthScale = rawWidth / Math.max(1, origin.width);
    const heightScale = rawHeight / Math.max(1, origin.height);
    let scale = horizontal && vertical
        ? (Math.abs(widthScale - 1) >= Math.abs(heightScale - 1) ? widthScale : heightScale)
        : horizontal ? widthScale : heightScale;
    scale = Math.max(Math.max(80 / origin.width, 60 / origin.height), scale);
    const width = origin.width * scale;
    const height = width / aspect;
    let x = origin.x;
    let y = origin.y;
    if(handle.includes('w')) x = origin.x + origin.width - width;
    else if(!handle.includes('e')) x = origin.x + (origin.width - width) / 2;
    if(handle.includes('n')) y = origin.y + origin.height - height;
    else if(!handle.includes('s')) y = origin.y + (origin.height - height) / 2;
    return {x, y, width, height, auto:false};
}

function arrangeDetailMediaCanvasSelection(mode='grid'){
    const ids = detailMediaCanvasActionIds();
    if(!ids.length) return;
    pushDetailMediaCanvasHistory();
    const boxes = detailMediaCanvasVisualOrder(ids,mode).map(value => ({id:value.id,box:{...value.box}})).filter(value => value.box.width > 0 && value.box.height > 0);
    if(!boxes.length) return;
    const gap = 10;
    const startX = Math.min(...boxes.map(value => Number(value.box.x || 0)));
    const startY = Math.min(...boxes.map(value => Number(value.box.y || 0)));
    if(mode === 'horizontal' || mode === 'vertical'){
        let cursor = mode === 'horizontal' ? startX : startY;
        boxes.forEach(value => {
            setDetailMediaCanvasObjectBox(value.id,{...value.box,x:mode === 'horizontal' ? cursor : startX,y:mode === 'vertical' ? cursor : startY,auto:false});
            cursor += (mode === 'horizontal' ? value.box.width : value.box.height) + gap;
        });
    } else {
        const columns = Math.max(1,Math.ceil(Math.sqrt(boxes.length)));
        let y = startY;
        for(let index=0;index<boxes.length;index+=columns){
            const row = boxes.slice(index,index+columns);
            let x = startX;
            const rowHeight = Math.max(...row.map(value => value.box.height));
            row.forEach(value => {
                setDetailMediaCanvasObjectBox(value.id,{...value.box,x,y,auto:false});
                x += value.box.width + gap;
            });
            y += rowHeight + gap;
        }
    }
    detailViewerState.mediaCanvasFitted = true;
}

function normalizeDetailMediaCanvasItems(mode){
    const ids = detailMediaCanvasActionIds();
    if(!ids.length){ setStatus('请先选择要规格化的素材'); return; }
    const selectionOrder = detailMediaCanvasSelectionOrder().filter(id => ids.includes(id));
    const orderedIds = selectionOrder.length ? selectionOrder : detailMediaCanvasVisualOrder(ids,'grid').map(value => value.id);
    const boxes = orderedIds.map(detailMediaCanvasObjectBox).filter(Boolean);
    const basis = detailViewerState.mediaCanvasNormalizeBasis || 'first';
    const basisBox = basis === 'last' ? boxes.at(-1) : boxes[0];
    const targetWidth = basis === 'average' ? boxes.reduce((total,box) => total+Number(box.width || 0),0)/boxes.length : Number(basisBox?.width || 0);
    const targetHeight = basis === 'average' ? boxes.reduce((total,box) => total+Number(box.height || 0),0)/boxes.length : Number(basisBox?.height || 0);
    pushDetailMediaCanvasHistory();
    ids.forEach(id => {
        const group = detailMediaCanvasGroup(id);
        if(mode === 'original' && group){
            (group.memberIds || []).forEach(memberId => {
                const memberItem = detailMediaCanvasItems().find(value => value.id === memberId);
                const memberNote = detailMediaCanvasAnnotation(memberId);
                const memberBox = detailMediaCanvasRawObjectBox(memberId);
                if(!memberBox || (!memberItem && !memberNote)) return;
                const natural = memberItem ? detailMediaCanvasNaturalSize(memberItem) : {width:280,height:120};
                setDetailMediaCanvasRawObjectBox(memberId,{x:memberBox.x+(memberBox.width-natural.width)/2,y:memberBox.y+(memberBox.height-natural.height)/2,width:natural.width,height:natural.height,auto:false});
            });
            return;
        }
        const item = detailMediaCanvasItems().find(value => value.id === id);
        const note = detailMediaCanvasAnnotation(id);
        const box = detailMediaCanvasObjectBox(id);
        if((!item && !note && !group) || !box) return;
        const natural = item ? detailMediaCanvasNaturalSize(item) : {width:280,height:120};
        const centerX = box.x + box.width / 2;
        const centerY = box.y + box.height / 2;
        let width = natural.width;
        let height = natural.height;
        if(mode === 'width'){
            width = targetWidth || box.width;
            height = width * box.height / Math.max(1,box.width);
        } else if(mode === 'height'){
            height = targetHeight || box.height;
            width = height * box.width / Math.max(1,box.height);
        }
        setDetailMediaCanvasObjectBox(id,{x:centerX-width/2,y:centerY-height/2,width,height,auto:false});
    });
    detailViewerState.mediaCanvasFitted = true;
    renderDetailViewer();
    const basisLabel = basis === 'average' ? '平均值' : basis === 'last' ? '最后一个' : '第一个';
    setStatus(`已按${basisLabel}规格化 ${ids.length} 项`);
}

function groupDetailMediaCanvasSelection(){
    const selectedIds = detailMediaCanvasSelectionOrder();
    if(selectedIds.length < 2){ setStatus('请至少按顺序选择两个画布对象再打组'); return; }
    const memberIds = detailMediaCanvasExpandedObjectIds(selectedIds);
    if(memberIds.length < 2){ setStatus('当前选择不足以打组'); return; }
    const before = captureDetailMediaCanvasSnapshot();
    const selectedGroups = new Set(selectedIds.filter(id => detailMediaCanvasGroup(id)));
    const retainedGroups = detailMediaCanvasGroups().filter(group => !selectedGroups.has(group.id) && !(group.memberIds || []).some(id => memberIds.includes(id)));
    const usedColors = new Set(retainedGroups.map(group => group.color));
    const color = DETAIL_MEDIA_CANVAS_GROUP_COLORS.find(value => !usedColors.has(value)) || DETAIL_MEDIA_CANVAS_GROUP_COLORS[retainedGroups.length % DETAIL_MEDIA_CANVAS_GROUP_COLORS.length];
    const group = {id:`group_${Date.now()}_${Math.random().toString(16).slice(2,8)}`,memberIds,color,padding:18,transparent:false};
    detailViewerState.mediaCanvasGroups = [...retainedGroups,group];
    setDetailMediaCanvasSelection([group.id]);
    pushDetailMediaCanvasHistory(before);
    detailViewerState.mediaCanvasFitted = true;
    renderDetailViewer();
    setStatus(`已将 ${memberIds.length} 个对象打组，可整体移动和缩放`);
}

function ungroupDetailMediaCanvasSelection(){
    const selectedIds = detailMediaCanvasSelectionOrder();
    const groups = selectedIds.map(detailMediaCanvasGroup).filter(Boolean);
    if(!groups.length){ setStatus('请先选择要解组的图片组'); return; }
    const before = captureDetailMediaCanvasSnapshot();
    const groupIds = new Set(groups.map(group => group.id));
    const memberIds = groups.flatMap(group => group.memberIds || []).filter((id,index,values) => values.indexOf(id) === index);
    const memberSet = new Set(memberIds);
    detailMediaCanvasDrawings().forEach(drawing => {
        if(memberSet.has(drawing.id) && memberSet.has(drawing.boundTo)){
            drawing.boundTo = '';
            drawing.standalone = true;
        }
    });
    detailViewerState.mediaCanvasGroups = detailMediaCanvasGroups().filter(group => !groupIds.has(group.id));
    const remainingSelection = selectedIds.filter(id => !groupIds.has(id));
    setDetailMediaCanvasSelection([...remainingSelection,...memberIds]);
    pushDetailMediaCanvasHistory(before);
    renderDetailViewer();
    setStatus(`已解组 ${groups.length} 个图片组`);
}

function detailMediaCanvasSelectedImageItems(){
    const selectedIds = new Set(detailMediaCanvasExpandedObjectIds(detailMediaCanvasSelectionOrder()));
    return detailMediaCanvasItems().filter(item => selectedIds.has(item.id) && detailViewerType(detailViewerState.source,item) === 'image');
}

function detailMediaCanvasSingleSelectedImageItem(){
    const selected = detailMediaCanvasSelectedIds();
    const order = detailMediaCanvasSelectionOrder();
    if(selected.size !== 1 || order.length !== 1) return null;
    const [objectId] = order;
    if(detailMediaCanvasGroup(objectId)) return null;
    const [id] = detailMediaCanvasExpandedObjectIds(order);
    if(!id || id !== objectId) return null;
    const item = detailMediaCanvasItems().find(value => value.id === id);
    return item && detailViewerType(detailViewerState.source,item) === 'image' ? item : null;
}

async function copyDetailMediaCanvasSelectionToClipboard(){
    const images = detailMediaCanvasSelectedImageItems();
    if(!images.length) throw new Error('请先选择要复制的图片');
    if(!navigator.clipboard?.write || typeof ClipboardItem === 'undefined') throw new Error('当前浏览器不支持图片剪贴板，请使用最新版 Chrome');
    setStatus(`正在复制${images.length > 1 ? ` ${images.length} 张已选图片` : '已选图片'}…`);
    const pngPromise = images.length === 1
        ? convertDetailMediaCanvasImageToPng(detailViewerUrl(detailViewerState.source,images[0]))
        : renderDetailMediaCanvasPng('selection').then(result => result.blob);
    await navigator.clipboard.write([new ClipboardItem({'image/png':pngPromise})]);
    await pngPromise;
    setStatus(images.length > 1 ? `已将 ${images.length} 张图片合成为 PNG 并复制，可粘贴到画布或其他软件` : '已复制原尺寸 PNG，可粘贴到画布、微信等软件');
}

function openDetailMediaCanvasContextMenu(event){
    const viewport = event.target.closest?.('[data-detail-media-canvas-viewport]');
    if(!viewport || event.target.closest?.('.asset-detail-media-minimap')) return;
    event.preventDefault();
    const node = event.target.closest?.('[data-detail-media-object]');
    if(node && !detailMediaCanvasSelectedIds().has(node.dataset.detailMediaObject || '')) selectDetailMediaCanvasItem(node.dataset.detailMediaObject || '',{});
    const rect = viewport.getBoundingClientRect();
    const world = detailMediaCanvasWorldPoint(event.clientX,event.clientY,viewport);
    detailViewerState.mediaCanvasContextMenu = {
        open:true,
        x:Math.max(8,Math.min(viewport.clientWidth-248,event.clientX-rect.left)),
        y:Math.max(8,Math.min(viewport.clientHeight-420,event.clientY-rect.top)),
        worldX:world.x, worldY:world.y,
    };
    renderDetailViewer();
    requestAnimationFrame(() => document.querySelector('[data-detail-media-context-menu] button')?.focus());
}

function addSelectedAssetsToDetailMediaCanvas(){
    const selectedIds = detailMediaCanvasSelection(detailViewerState.source);
    const candidates = detailViewerItems(detailViewerState.source).filter(value => selectedIds.has(value.id) && ['image','video'].includes(detailViewerType(detailViewerState.source, value)));
    if(!candidates.length){ setStatus('请先在素材库选择要加入的图片或视频'); return; }
    syncDetailReferenceTitleFromDom();
    const unique = new Map(detailMediaCanvasItems().map(value => [value.id, value]));
    candidates.forEach(value => unique.set(value.id, value));
    const added = unique.size - detailMediaCanvasItems().length;
    if(added) pushDetailMediaCanvasHistory();
    detailViewerState.mediaCanvasItems = [...unique.values()];
    if(added){
        if(detailViewerState.mediaCanvasItems.length > 1) detailViewerState.mediaCanvasLibraryVisible = true;
        setDetailMediaCanvasSelection(candidates.map(value => value.id),candidates[candidates.length-1]?.id || '');
        detailViewerState.mediaCanvasActiveId = candidates[candidates.length-1]?.id || detailViewerState.mediaCanvasActiveId;
    }
    detailViewerState.mediaCanvasFitted = false;
    renderDetailViewer();
    setStatus(added ? `已向当前画布增加 ${added} 个素材` : '所选素材已在当前画布中');
}

export { detailMediaCanvasSelection, setDetailMediaCanvasSelection, detailMediaCanvasDrawingBox, detailMediaCanvasRawObjectBox, detailMediaCanvasGroupBox, detailMediaCanvasObjectBox, setDetailMediaCanvasRawObjectBox, setDetailMediaCanvasObjectBox, detailMediaCanvasSelectedAnnotationColor, renderDetailMediaCanvasContextMenu, detailMediaCanvasDisplayBox, detailMediaCanvasItemDisplayBox, syncDetailMediaCanvasSelectionDom, syncDetailMediaCanvasVideoSelectionToolbar, closeDetailMediaCanvasContextMenu, selectDetailMediaCanvasItem, resizeDetailMediaCanvasBox, arrangeDetailMediaCanvasSelection, normalizeDetailMediaCanvasItems, groupDetailMediaCanvasSelection, ungroupDetailMediaCanvasSelection, detailMediaCanvasSelectedImageItems, detailMediaCanvasSingleSelectedImageItem, copyDetailMediaCanvasSelectionToClipboard, openDetailMediaCanvasContextMenu, addSelectedAssetsToDetailMediaCanvas };
