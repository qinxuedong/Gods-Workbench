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

import { applyDetailMediaCanvasTransform, detailMediaCanvasWorldPoint, syncDetailMediaCanvasActiveDom, syncDetailReferenceTitleFromDom } from './media-canvas-viewport-render.js';
import { deleteDetailMediaCanvasSelection } from './media-canvas-selection-render.js';
import { detailMediaCanvasDisplayBox, detailMediaCanvasObjectBox, detailMediaCanvasSingleSelectedImageItem, selectDetailMediaCanvasItem, setDetailMediaCanvasObjectBox, setDetailMediaCanvasSelection, syncDetailMediaCanvasSelectionDom, syncDetailMediaCanvasVideoSelectionToolbar } from './media-canvas-selection.js';
import { detailMediaCanvasNeedsActiveVideoPlayerRepair, pushDetailMediaCanvasHistory, scheduleDetailMediaCanvasVideoPlayerRepair } from './media-canvas-annotations.js';
import { pasteImageBlobToDetailMediaCanvas } from './media-canvas-timeline.js';
import { refreshDetailMediaCanvasSidebarDetail } from './media-canvas-library.js';
import { renderDetailMediaCanvasToolButtons } from './media-canvas-viewport.js';
import { detailMediaCanvasAnnotations, detailMediaCanvasEditState, detailMediaCanvasItems, detailMediaCanvasMinimapVisible, detailMediaCanvasObjectIds, detailMediaCanvasPanState, detailMediaCanvasPersistId, detailMediaCanvasSelectedIds, detailMediaCanvasSelectionObjectId, detailMediaCanvasSelectionOrder, detailViewerItem, detailViewerState, detailViewerType, escapeAttr, escapeHtml, loadDetailImageVersions, setDetailMediaCanvasEditState, setDetailMediaCanvasPanState, setStatus } from '../asset-manager.js';
import { hydrateDetailRegistryAsset } from './preview-inspector-actions.js';
import { loadDetailViewerFileInfo, renderDetailViewer } from './preview-inspector-render.js';
import { detailViewerSyncSelection } from './preview-inspector.js';
import { scheduleDetailMediaVideoDockPosition } from './preview-video.js';
function endDetailMediaCanvasPan(event){
    if(detailMediaCanvasPanState && event.pointerId === detailMediaCanvasPanState.pointerId){
        const pan=detailMediaCanvasPanState;
        if(Number.isFinite(Number(event.clientX))) pan.pendingClientX=event.clientX;
        if(Number.isFinite(Number(event.clientY))) pan.pendingClientY=event.clientY;
        if(pan.framePending) globalThis.cancelAnimationFrame?.(pan.frameId);
        pan.framePending=false;
        detailViewerState.mediaCanvasX=pan.originX+(pan.pendingClientX-pan.startX)/pan.scale;
        detailViewerState.mediaCanvasY=pan.originY+(pan.pendingClientY-pan.startY)/pan.scale;
        detailViewerState.mediaCanvasFitted=true;
        applyDetailMediaCanvasTransform();
        pan.viewport?.classList.remove('is-panning');
        setDetailMediaCanvasPanState(null);
        return;
    }
    const state = detailMediaCanvasEditState;
    if(!state || event.pointerId !== state.pointerId) return;
    if(['move','resize'].includes(state.mode)){
        const previous = detailViewerState.mediaCanvasLastGesture;
        detailViewerState.mediaCanvasPreviousGesture = previous?.id === state.id ? previous : null;
        detailViewerState.mediaCanvasLastGesture = {id:state.id,mode:state.mode,moved:Boolean(state.moved),at:Date.now()};
    }
    if(state.mode === 'marquee'){
        detailViewerState.cancelImageVersionSwitch?.({refresh:false});
        const end = detailMediaCanvasWorldPoint(event.clientX,event.clientY,state.viewport);
        const bounds = {left:Math.min(state.startWorld.x,end.x),right:Math.max(state.startWorld.x,end.x),top:Math.min(state.startWorld.y,end.y),bottom:Math.max(state.startWorld.y,end.y)};
        const selected = state.additive ? new Set(state.base) : new Set();
        if(state.moved){
            detailMediaCanvasItems().forEach(item => {
                const box = detailMediaCanvasDisplayBox(item,detailViewerState.mediaCanvasLayout?.[item.id] || {});
                if(Number(box.x||0) < bounds.right && Number(box.x||0)+Number(box.width||0) > bounds.left && Number(box.y||0) < bounds.bottom && Number(box.y||0)+Number(box.height||0) > bounds.top) selected.add(detailMediaCanvasSelectionObjectId(item.id));
            });
            detailMediaCanvasAnnotations().forEach(note => {
                const box = detailMediaCanvasObjectBox(note.id) || {};
                if(Number(box.x||0) < bounds.right && Number(box.x||0)+Number(box.width||0) > bounds.left && Number(box.y||0) < bounds.bottom && Number(box.y||0)+Number(box.height||0) > bounds.top) selected.add(detailMediaCanvasSelectionObjectId(note.id));
            });
        }
        detailViewerState.mediaCanvasSelectedIds = selected;
        detailViewerState.mediaCanvasSelectionOrder = [...(state.additive ? state.baseOrder : []),...selected].filter((id,index,values) => selected.has(id) && values.indexOf(id) === index);
        state.marquee?.remove();
        const selectedImage=detailMediaCanvasSingleSelectedImageItem();
        if(selectedImage) activateDetailMediaCanvasItem(selectedImage.id,false,true);
        else {
            syncDetailMediaCanvasSelectionDom();
            refreshDetailMediaCanvasSidebarDetail();
        }
    }
    if(['move','resize'].includes(state.mode)){
        document.querySelectorAll('.asset-detail-viewer .is-moving,.asset-detail-viewer .is-resizing').forEach(node => node.classList.remove('is-moving','is-resizing'));
        if(state.moved) pushDetailMediaCanvasHistory(state.before);
        else if(state.mode === 'move' && state.collapseTo) selectDetailMediaCanvasItem(state.collapseTo,{});
    }
    detailViewerState.mediaCanvasFitted = true;
    setDetailMediaCanvasEditState(null);
    if(state.mode === 'move' && state.moved && state.id === detailViewerState.mediaCanvasActiveId) scheduleDetailMediaVideoDockPosition();
    const needsPlayerRepair = detailMediaCanvasNeedsActiveVideoPlayerRepair();
    if(needsPlayerRepair) scheduleDetailMediaCanvasVideoPlayerRepair();
    const items = detailMediaCanvasItems();
    const previousItem = items.find(item => item.id === state.previousActiveId);
    const activeItem = items.find(item => item.id === detailViewerState.mediaCanvasActiveId);
    const videoSwitch = state.activeChanged && previousItem && activeItem
        && detailViewerType(detailViewerState.source,previousItem) === 'video'
        && detailViewerType(detailViewerState.source,activeItem) === 'video';
    if(state.annotationFinished || (state.activeChanged && !needsPlayerRepair && !videoSwitch)) requestAnimationFrame(renderDetailViewer);
    else if(videoSwitch && !needsPlayerRepair){
        // 点选视频只同步活动状态，避免重建整个画布导致所有播放器闪动。
        syncDetailMediaCanvasActiveDom();
        syncDetailMediaCanvasVideoSelectionToolbar();
    }
}

function activateDetailMediaCanvasItem(id, rerender=true, preserveSelection=false){
    if(!id) return;
    const item = detailMediaCanvasItems().find(value => value.id === id);
    if(!item) return;
    if(detailViewerState.mediaCanvasActiveId && detailViewerState.mediaCanvasActiveId !== id){
        detailViewerState.cancelImageVersionSwitch?.({refresh:false});
    }
    if(detailViewerState.mediaCanvasActiveId && detailViewerState.mediaCanvasActiveId !== id){
        document.querySelectorAll('.asset-detail-viewer video.asset-detail-player').forEach(video => { if(video.closest('[data-detail-media-canvas-node]')?.dataset.detailMediaCanvasNode !== id) video.pause?.(); });
    }
    syncDetailReferenceTitleFromDom();
    const next = detailViewerState.items.findIndex(value => value.id === id);
    if(next >= 0) detailViewerState.index = next;
    detailViewerState.id = id;
    detailViewerState.mediaCanvasActiveId = id;
    const objectId = detailMediaCanvasSelectionObjectId(id);
    if(!preserveSelection && !detailMediaCanvasSelectedIds().has(objectId)) setDetailMediaCanvasSelection([objectId],id);
    detailViewerSyncSelection(detailViewerState.source, item);
    if(rerender) renderDetailViewer();
    else { syncDetailMediaCanvasActiveDom(); refreshDetailMediaCanvasSidebarDetail(); }
    loadDetailViewerFileInfo();
    loadDetailImageVersions(item);
    if(detailViewerState.source === 'registry' || detailMediaCanvasPersistId(item)) hydrateDetailRegistryAsset(id);
}

function cycleDetailMediaCanvasItem(delta){
    const items = detailMediaCanvasItems();
    if(items.length < 2) return;
    const current = Math.max(0, items.findIndex(value => value.id === detailViewerState.mediaCanvasActiveId));
    activateDetailMediaCanvasItem(items[(current + Number(delta) + items.length) % items.length]?.id || '',false,true);
}

function detailMediaCanvasActionIds(){
    const objectIds = new Set(detailMediaCanvasObjectIds());
    const selected = detailMediaCanvasSelectionOrder().filter(id => objectIds.has(id));
    if(selected.length) return selected;
    return [...objectIds];
}

function detailMediaCanvasVisualOrder(ids, mode='grid'){
    return ids.map((id,index) => ({id,index,box:detailMediaCanvasObjectBox(id)})).filter(value => value.box).sort((left,right) => {
        const primary = mode === 'horizontal'
            ? Number(left.box.x || 0)-Number(right.box.x || 0)
            : Number(left.box.y || 0)-Number(right.box.y || 0);
        const secondary = mode === 'horizontal'
            ? Number(left.box.y || 0)-Number(right.box.y || 0)
            : Number(left.box.x || 0)-Number(right.box.x || 0);
        return primary || secondary || left.index-right.index;
    });
}

function alignDetailMediaCanvasItems(axis){
    const ids = detailMediaCanvasActionIds();
    if(ids.length < 2){ setStatus('至少需要两个画布对象才能对齐'); return; }
    const entries = ids.map(id => ({id,box:{...(detailMediaCanvasObjectBox(id) || {})}})).filter(value => value.box.width > 0 && value.box.height > 0);
    if(entries.length < 2) return;
    const selectionOrder = detailMediaCanvasSelectionOrder().filter(id => entries.some(value => value.id === id));
    const targetId = selectionOrder.at(-1) || entries.at(-1).id;
    const targetBox = entries.find(value => value.id === targetId)?.box || entries.at(-1).box;
    const horizontalEdge = ['left','center-x','right'].includes(axis);
    const ordered = detailMediaCanvasVisualOrder(ids,horizontalEdge ? 'vertical' : 'horizontal');
    const gap = 10;
    pushDetailMediaCanvasHistory();
    let cursor = horizontalEdge
        ? Math.min(...entries.map(value => Number(value.box.y || 0)))
        : Math.min(...entries.map(value => Number(value.box.x || 0)));
    ordered.forEach(value => {
        const box = {...value.box};
        if(axis === 'left') box.x = targetBox.x;
        else if(axis === 'center-x') box.x = targetBox.x+targetBox.width/2-box.width/2;
        else if(axis === 'right') box.x = targetBox.x+targetBox.width-box.width;
        else if(axis === 'top') box.y = targetBox.y;
        else box.y = targetBox.y+targetBox.height/2-box.height/2;
        if(horizontalEdge){ box.y = cursor; cursor += box.height+gap; }
        else { box.x = cursor; cursor += box.width+gap; }
        box.auto = false;
        setDetailMediaCanvasObjectBox(value.id,box);
    });
    detailViewerState.mediaCanvasFitted = true;
    renderDetailViewer();
    setStatus(`已按最后选择对象对齐 ${ids.length} 项，并保持 10 像素无重叠间距`);
}

function detailReferenceCanvasFilename(scope=detailViewerState.mediaCanvasExportScope){
    const title = String(detailViewerState.referenceCanvasTitle || '参考画布').replace(/[<>:"/\\|?*\x00-\x1f]/g,'_').trim() || '参考画布';
    return `${title}${scope === 'selection' ? '-当前选中' : ''}.png`;
}

function handleDetailMediaCanvasPaste(event){
    if(!detailViewerState.open || !document.querySelector('[data-detail-media-canvas-viewport]')) return;
    if(event.target?.closest?.('input,textarea,[contenteditable="true"]')) return;
    const file = [...(event.clipboardData?.items || [])].find(item => String(item.type || '').startsWith('image/'))?.getAsFile?.()
        || [...(event.clipboardData?.files || [])].find(value => String(value.type || '').startsWith('image/'));
    if(!file) return;
    event.preventDefault();
    pasteImageBlobToDetailMediaCanvas(file,file.name || '').catch(err => setStatus(err.message || '剪贴板图片粘贴失败'));
}

function removeDetailMediaCanvasItem(id){
    if(!id) return;
    setDetailMediaCanvasSelection([id],id);
    deleteDetailMediaCanvasSelection();
}

function setDetailMediaCanvasHelpExpanded(expanded, focusViewport=false){
    const help = document.querySelector('.asset-detail-viewer [data-detail-media-canvas-help]');
    if(!help) return false;
    const next = Boolean(expanded);
    detailViewerState.mediaCanvasHelpExpanded = next;
    help.classList.toggle('is-expanded',next);
    help.querySelector('[data-detail-media-canvas-help-toggle]')?.setAttribute('aria-expanded',String(next));
    if(focusViewport) document.querySelector('.asset-detail-viewer [data-detail-media-canvas-viewport]')?.focus?.({preventScroll:true});
    return true;
}

function renderDetailMediaCanvasToolbar(source, currentItem){
    const items = detailMediaCanvasItems();
    const activeId = detailViewerState.mediaCanvasActiveId || items[0]?.id || '';
    const activeItem = items.find(item => item.id === activeId) || items[0] || null;
    const canPersist = items.length > 0 || Boolean(detailViewerState.referenceCanvasId);
    const item = currentItem || detailViewerState.items[detailViewerState.index] || detailViewerItem(source, detailViewerState.id) || activeItem || {};
    const editableImage = detailMediaCanvasSingleSelectedImageItem();
    const title = detailViewerState.referenceCanvasTitle || '参考画布';
    const titleControl = detailViewerState.referenceCanvasTitleEditing
        ? `<label class="asset-detail-reference-title is-editing" data-detail-reference-title-wrap><i data-lucide="map"></i><input type="text" data-detail-reference-title value="${escapeAttr(title)}" maxlength="80" aria-label="参考画布名称"></label>`
        : `<span class="asset-detail-reference-title" data-detail-reference-title-display title="双击修改参考画布名称" aria-label="参考画布名称：${escapeAttr(title)}，双击修改"><i data-lucide="map"></i><span>${escapeHtml(title)}</span></span>`;
    return `<div class="asset-detail-media-canvas-toolbar">
        <div class="asset-detail-media-toolbar-primary">
            ${titleControl}
            <span class="asset-detail-media-canvas-filename" title="${escapeAttr(item.name || '')}"><strong>${escapeHtml(item.name || '未命名素材')}</strong></span>
            <span><b>${items.length}</b> 个素材</span>
            <div>
            <button class="hw-btn" type="button" data-detail-media-context-action="edit-image" aria-label="编辑图片" ${editableImage ? '' : 'disabled'} title="${editableImage ? '编辑当前选中图片' : '仅支持单选一张图片'}"><i data-lucide="pencil"></i><span>编辑图片</span></button>
            <button class="hw-btn" type="button" data-detail-reference-add-selection title="将当前多选图片或视频加入画布"><i data-lucide="images"></i><span>加选</span></button>
            <button class="hw-btn" type="button" data-detail-media-canvas-remove="${escapeAttr(activeId)}" ${!detailMediaCanvasSelectedIds().size ? 'disabled' : ''}><i data-lucide="trash-2"></i><span>移除选中</span></button>
            <button class="hw-btn" type="button" data-detail-media-canvas-zoom="0"><i data-lucide="scan"></i><span>自适应</span></button>
            <button class="hw-btn asset-detail-media-coverflow-toggle ${detailViewerState.mediaCanvasCoverflowVisible ? 'is-active' : ''}" type="button" data-detail-media-coverflow-toggle aria-pressed="${Boolean(detailViewerState.mediaCanvasCoverflowVisible)}" title="${detailViewerState.mediaCanvasCoverflowVisible ? '隐藏 Coverflow 预览' : '显示 Coverflow 预览'}"><i data-lucide="gallery-horizontal"></i><span>Coverflow</span></button>
            <button class="hw-btn asset-detail-media-minimap-toggle ${detailMediaCanvasMinimapVisible ? 'is-active' : ''}" type="button" data-detail-media-minimap-toggle aria-pressed="${detailMediaCanvasMinimapVisible}" title="${detailMediaCanvasMinimapVisible ? '隐藏小地图' : '显示小地图'}"><i class="asset-detail-minimap-visible" data-lucide="map"></i><i class="asset-detail-minimap-hidden" data-lucide="map-off"></i><span class="asset-detail-minimap-visible">小地图</span><span class="asset-detail-minimap-hidden">显示小地图</span></button>
            <button class="hw-btn hw-btn-gold" type="button" data-detail-reference-save ${!canPersist || detailViewerState.referenceCanvasSaving ? 'disabled' : ''}><i data-lucide="${detailViewerState.referenceCanvasSaving ? 'loader-2' : 'save'}"></i><span>${detailViewerState.referenceCanvasId ? '更新参考画布' : '保存参考画布'}</span></button>
            <button class="hw-btn" type="button" data-detail-reference-share title="分享素材 / 复制链接" aria-label="分享素材"><i data-lucide="share-2"></i><span>分享</span></button>
            <button class="hw-btn" type="button" data-detail-viewer-close title="关闭 (Esc)" aria-label="关闭详情"><i data-lucide="x"></i><span>关闭</span></button>
            </div>
        </div>
        <div class="asset-detail-media-toolbar-tools">${renderDetailMediaCanvasToolButtons()}</div>
    </div>`;
}

function beginDetailReferenceTitleEdit(){
    if(!detailViewerState.open) return;
    detailViewerState.referenceCanvasTitleEditOriginal = detailViewerState.referenceCanvasTitle || '参考画布';
    detailViewerState.referenceCanvasTitleEditing = true;
    renderDetailViewer();
    requestAnimationFrame(() => {
        const input = document.querySelector('.asset-detail-viewer [data-detail-reference-title]');
        if(input){
            input.focus({preventScroll:true});
            input.select?.();
        }
    });
}

function commitDetailReferenceTitleEdit(saveFromInput=true){
    if(!detailViewerState.referenceCanvasTitleEditing) return;
    const input = document.querySelector('.asset-detail-viewer [data-detail-reference-title]');
    const raw = saveFromInput && input ? input.value : detailViewerState.referenceCanvasTitle;
    detailViewerState.referenceCanvasTitle = String(raw || '').trim().slice(0, 80) || '参考画布';
    detailViewerState.referenceCanvasTitleEditing = false;
    detailViewerState.referenceCanvasTitleEditOriginal = '';
    renderDetailViewer();
}

function cancelDetailReferenceTitleEdit(){
    if(!detailViewerState.referenceCanvasTitleEditing) return;
    detailViewerState.referenceCanvasTitle = detailViewerState.referenceCanvasTitleEditOriginal || '参考画布';
    detailViewerState.referenceCanvasTitleEditing = false;
    detailViewerState.referenceCanvasTitleEditOriginal = '';
    renderDetailViewer();
}

export { endDetailMediaCanvasPan, activateDetailMediaCanvasItem, cycleDetailMediaCanvasItem, detailMediaCanvasActionIds, detailMediaCanvasVisualOrder, alignDetailMediaCanvasItems, detailReferenceCanvasFilename, handleDetailMediaCanvasPaste, removeDetailMediaCanvasItem, setDetailMediaCanvasHelpExpanded, renderDetailMediaCanvasToolbar, beginDetailReferenceTitleEdit, commitDetailReferenceTitleEdit, cancelDetailReferenceTitleEdit };
