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

import { alignDetailMediaCanvasItems } from './media-canvas-viewport-actions.js';
import { arrangeDetailMediaCanvasSelection, closeDetailMediaCanvasContextMenu, detailMediaCanvasDrawingBox, detailMediaCanvasSingleSelectedImageItem, groupDetailMediaCanvasSelection, normalizeDetailMediaCanvasItems, selectDetailMediaCanvasItem, setDetailMediaCanvasSelection, ungroupDetailMediaCanvasSelection } from './media-canvas-selection.js';
import { captureDetailMediaCanvasSnapshot, detailMediaCanvasPersistKey, detailMediaCanvasSnapshotSignature, snapDetailMediaCanvasValue } from './media-canvas-viewport.js';
import { detailMediaCanvasSelectedAnnotation } from './media-canvas-selection-render.js';
import { detailMediaCanvasWorldPoint, syncDetailMediaCanvasGeometryDom, syncDetailReferenceTitleFromDom } from './media-canvas-viewport-render.js';
import { exportDetailMediaCanvas, saveDetailMediaCanvasImage } from './media-canvas-export.js';
import { canvasAssetsData, detailActiveImageItem, detailImageVersionAssetId, detailMediaCanvasAnnotationSnapshot, detailMediaCanvasAnnotations, detailMediaCanvasDrawings, detailMediaCanvasItems, detailMediaCanvasSelectedIds, detailMediaCanvasSelectionObjectId, detailViewerState, detailViewerType, escapeAttr, escapeHtml, setDetailMediaCanvasAnnotationSnapshot, setStatus } from '../asset-manager.js';
import { detailCurrentImageVersion, detailImageVersionActions, detailImageVersionLabel, detailImageVersionPreviewUrl, detailImageVersionSwitchStatus } from './preview-image.js';
import { showDetailPreview } from './preview-inspector-actions.js';
import './media-canvas-events.js';
import { renderDetailViewer } from './preview-inspector-render.js';
import { positionDetailMediaVideoDock } from './preview-video.js';
import { formatDate } from './formatters.js';
import { signalFlowAccentColor } from './settings-preferences.js';
function openReferenceCanvasDetail(canvasId){
    const item = (canvasAssetsData.items || []).find(value => value.canvas_id === canvasId && ['image','video'].includes(detailViewerType('canvas-asset',value)));
    if(!item){ setStatus('当前参考画布没有可预览的图片或视频'); return; }
    showDetailPreview('canvas-asset',item.id);
}

function initialDetailMediaCanvasDrawings(source, item, items=[]){
    if(source !== 'canvas-asset' || item?.canvas_kind !== 'reference' || !Array.isArray(item.reference_drawings)) return [];
    const mediaIdByPersistId = new Map(items.map(value => [detailMediaCanvasPersistKey(value,source),value.id]).filter(([persistId]) => persistId));
    return item.reference_drawings.map(value => {
        const points = (value?.points || []).map(point => ({x:Number(point?.x || 0),y:Number(point?.y || 0)}));
        const standalone = Boolean(value?.standalone);
        let boundTo = mediaIdByPersistId.get(String(value?.boundTo || value?.bound_to || '')) || '';
        if(!boundTo && !standalone && points.length){
            boundTo = [...items].reverse().find(candidate => {
                const x = Number(candidate.canvas_x || 0), y = Number(candidate.canvas_y || 0);
                const width = Number(candidate.canvas_w || candidate.w || 0), height = Number(candidate.canvas_h || candidate.h || 0);
                return width > 0 && height > 0 && points.some(point => point.x >= x && point.x <= x+width && point.y >= y && point.y <= y+height);
            })?.id || '';
        }
        return {
            ...value, boundTo, standalone:standalone && !boundTo,
            color:/^#[0-9a-f]{6}$/i.test(String(value?.color || '')) ? String(value.color).toLowerCase() : signalFlowAccentColor(),
            width:Math.max(1,Math.min(40,Number(value?.width || 3))), points,
        };
    }).filter(value => value.id && value.points.length > 1);
}

function detailMediaCanvasAnnotation(id){
    return detailMediaCanvasAnnotations().find(note => note.id === id) || null;
}

function detailMediaCanvasDrawing(id){
    return detailMediaCanvasDrawings().find(drawing => drawing.id === id) || null;
}

function pushDetailMediaCanvasHistory(snapshot=captureDetailMediaCanvasSnapshot()){
    const history = detailViewerState.mediaCanvasHistory || (detailViewerState.mediaCanvasHistory = []);
    const last = history[history.length - 1];
    if(last && detailMediaCanvasSnapshotSignature(last) === detailMediaCanvasSnapshotSignature(snapshot)) return;
    history.push(snapshot);
    if(history.length > 20) history.splice(0, history.length - 20);
}

function undoDetailMediaCanvas(){
    const history = detailViewerState.mediaCanvasHistory || [];
    const snapshot = history.pop();
    if(!snapshot){ setStatus('没有可撤销的画布操作'); return; }
    detailViewerState.mediaCanvasItems = [...(snapshot.items || [])];
    detailViewerState.mediaCanvasLayout = JSON.parse(JSON.stringify(snapshot.layout || {}));
    detailViewerState.mediaCanvasAnnotations = JSON.parse(JSON.stringify(snapshot.annotations || []));
    detailViewerState.mediaCanvasDrawings = JSON.parse(JSON.stringify(snapshot.drawings || []));
    detailViewerState.mediaCanvasGroups = JSON.parse(JSON.stringify(snapshot.groups || []));
    detailViewerState.mediaCanvasSelectedIds = new Set(snapshot.selectedIds || []);
    detailViewerState.mediaCanvasSelectionOrder = [...(snapshot.selectionOrder || snapshot.selectedIds || [])];
    detailViewerState.mediaCanvasActiveId = snapshot.activeId || '';
    detailViewerState.mediaCanvasNormalizeBasis = snapshot.normalizeBasis || 'first';
    detailViewerState.mediaCanvasEditingAnnotationId = '';
    detailViewerState.mediaCanvasFitted = true;
    renderDetailViewer();
    setStatus(`已撤销上一步，还可撤销 ${history.length} 步`);
}

function detailMediaCanvasDrawingPath(points=[]){
    return points.map((point,index) => `${index ? 'L' : 'M'}${Number(point.x || 0).toFixed(1)},${Number(point.y || 0).toFixed(1)}`).join(' ');
}

function renderDetailMediaCanvasDrawing(drawing){
    const path = detailMediaCanvasDrawingPath(drawing.points || []);
    const color = drawing.color || signalFlowAccentColor();
    const width = Math.max(1,Number(drawing.width || 3));
    const box = detailMediaCanvasDrawingBox(drawing);
    if(!box) return '';
    return `<div class="asset-detail-media-drawing-layer" data-detail-media-drawing-node="${escapeAttr(drawing.id)}" style="left:${box.x}px;top:${box.y}px;width:${box.width}px;height:${box.height}px" aria-hidden="true"><svg width="100%" height="100%" viewBox="${box.x} ${box.y} ${box.width} ${box.height}" overflow="visible"><path d="${escapeAttr(path)}" style="--drawing-color:${escapeAttr(color)};--drawing-width:${width}"></path></svg></div>`;
}

function renderDetailMediaCanvasAnnotation(note){
    const objectId = detailMediaCanvasSelectionObjectId(note.id);
    const grouped = objectId !== note.id;
    const selected = !grouped && detailMediaCanvasSelectedIds().has(note.id);
    const editing = detailViewerState.mediaCanvasEditingAnnotationId === note.id;
    const backgroundColor = note.backgroundColor || '#202622';
    const textColor = note.textColor || '#ffffff';
    const fontSize = Math.max(8,Number(note.fontSize || 15));
    const padding = Math.max(2,Number(note.padding || 10));
    const handles = ['nw','n','ne','e','se','s','sw','w'].map(direction => `<span class="asset-detail-media-resize-handle handle-${direction}" data-detail-media-resize="${direction}" aria-hidden="true"></span>`).join('');
    return `<article class="asset-detail-media-annotation ${selected ? 'is-selected' : ''} ${editing ? 'is-editing' : ''} ${grouped ? 'is-group-member' : ''}" data-detail-media-annotation-node="${escapeAttr(note.id)}" data-detail-media-object="${escapeAttr(objectId)}" ${grouped ? `data-detail-media-group-member="${escapeAttr(note.id)}"` : ''} style="left:${Number(note.x || 0)}px;top:${Number(note.y || 0)}px;width:${Number(note.width || 280)}px;height:${Number(note.height || 120)}px;--annotation-bg:${escapeAttr(backgroundColor)};--annotation-text:${escapeAttr(textColor)};--annotation-font-size:${fontSize}px;--annotation-padding:${padding}px" tabindex="0" aria-label="画布注释" aria-selected="${selected}">
        ${renderDetailMediaAnnotationSettingsCard(note, (selected || editing) && detailMediaCanvasSelectedAnnotation()?.id === note.id)}
        ${editing ? `<textarea class="asset-detail-media-annotation-editor" data-detail-media-annotation="${escapeAttr(note.id)}" maxlength="2000" aria-label="编辑画布注释" placeholder="输入注释">${escapeHtml(note.text || '')}</textarea>` : `<div class="asset-detail-media-annotation-copy">${escapeHtml(note.text || '双击输入注释')}</div>`}
        ${handles}
    </article>`;
}

function renderDetailMediaCanvasImageVersionHistory(){
    const item=detailActiveImageItem(),assetId=detailImageVersionAssetId(item);
    if(!assetId || detailMediaCanvasSingleSelectedImageItem()?.id!==item.id) return '';
    const versions=detailViewerState.imageVersionsAssetId===assetId ? detailViewerState.imageVersions : [];
    const currentVersion=detailCurrentImageVersion(versions,detailViewerState.imageVersionSelectedId);
    const currentLabel=detailImageVersionLabel(currentVersion);
    const actions=detailImageVersionActions(currentVersion);
    const switchStatus=detailImageVersionSwitchStatus(detailViewerState);
    const content=detailViewerState.imageVersionsLoading
        ? '<p class="asset-detail-media-version-status">正在读取版本…</p>'
        : currentVersion
            ? `<div class="registry-detail-image-version asset-detail-media-version-card is-selected ${currentVersion.is_hidden?'is-hidden':''}" data-detail-current-image-version="${escapeAttr(currentVersion.id)}"><div class="asset-detail-media-version-card-info"><img src="${escapeAttr(detailImageVersionPreviewUrl(item,assetId,currentVersion))}" alt="${escapeAttr(currentLabel)}预览" loading="lazy"><span><b>${escapeHtml(currentLabel)}${currentVersion.is_hidden?' · 已隐藏':''}</b><small>${escapeHtml(formatDate(currentVersion.created_at))}</small></span></div><button type="button" data-detail-image-version-edit="${escapeAttr(actions.edit.id)}" title="${escapeAttr(actions.edit.title)}" aria-label="${escapeAttr(actions.edit.ariaLabel)}"><i data-lucide="pencil"></i></button><button type="button" data-detail-image-version-delete="${escapeAttr(actions.delete.id)}" title="${escapeAttr(actions.delete.title)}" aria-label="${escapeAttr(actions.delete.ariaLabel)}" ${actions.delete.disabled?'disabled':''}><i data-lucide="trash-2"></i></button><span class="asset-detail-media-version-count" aria-label="共 ${versions.length || 0} 个版本">${versions.length || 0}</span></div>`
            : '<p class="asset-detail-media-version-status">当前没有可用版本</p>';
    const switchVersions=!detailViewerState.imageVersionsLoading ? versions : [];
    const switcher=switchVersions.length<2 ? '' : `<div class="asset-detail-media-version-switcher" data-detail-canvas-image-version-switcher role="group" aria-label="画布图片版本切换" ${switchStatus.isPending?`aria-busy="${switchStatus.ariaBusy}"`:''}>
        ${switchVersions.map(version=>{
            const original=version.is_original || version.id==='original';
            const label=original?'原始':`版本${Number(version.version_number||0)}`;
            const hidden=Boolean(version.is_hidden);
            const selected=String(detailViewerState.imageVersionSelectedId)===String(version.id);
            const pending=switchStatus.pendingId===String(version.id);
            const buttonLabel=hidden?`${label}（已隐藏）`:label;
            const title=hidden?`已隐藏的${label}，点击查看并使用眼睛恢复`:`切换到${label}`;
            return `<button type="button" class="${selected?'is-selected':''} ${pending?'is-pending':''} ${hidden?'is-hidden':''}" data-hidden="${hidden?'1':'0'}" data-detail-canvas-image-version-select="${escapeAttr(version.id)}" aria-pressed="${selected}" aria-label="${escapeAttr(buttonLabel)}" title="${escapeAttr(title)}">${escapeHtml(label)}</button>`;
        }).join('')}
        ${switchStatus.isPending?`<span class="asset-detail-media-version-switch-status" role="status">正在加载目标版本…</span>`:''}
        ${switchStatus.hasError?`<span class="asset-detail-media-version-switch-status is-error" role="alert">${escapeHtml(switchStatus.error)}</span>`:''}
    </div>`;
    return `<section class="registry-detail-block registry-image-versions asset-detail-media-version-history">${content}${switcher}</section>`;
}

function detailMediaCanvasNeedsActiveVideoPlayerRepair(){
    const viewport = document.querySelector('.asset-detail-viewer [data-detail-media-canvas-viewport]');
    if(!viewport) return false;
    const videoItems = detailMediaCanvasItems().filter(item => detailViewerType(detailViewerState.source,item) === 'video');
    const expanded = viewport.querySelectorAll('[data-detail-media-canvas-video-expanded]');
    if(expanded.length !== videoItems.length) return true;
    return videoItems.some(item => {
        const node = [...expanded].find(value => value.dataset.detailMediaCanvasNode === String(item.id));
        const playerCard = node?.querySelector('[data-detail-video-player-card]');
        return !playerCard || !playerCard.querySelector('[data-detail-video-action="toggle"]');
    });
}

function scheduleDetailMediaCanvasVideoPlayerRepair(){
    if(!detailMediaCanvasNeedsActiveVideoPlayerRepair() || detailViewerState.mediaCanvasVideoPlayerRepairRaf) return;
    detailViewerState.mediaCanvasVideoPlayerRepairRaf = requestAnimationFrame(() => {
        detailViewerState.mediaCanvasVideoPlayerRepairRaf = 0;
        if(!detailViewerState.open || !detailMediaCanvasNeedsActiveVideoPlayerRepair()) return;
        renderDetailViewer();
        positionDetailMediaVideoDock();
    });
}

function fitDetailMediaCanvasAnnotationToText(note, node=null){
    if(!note) return;
    const fontSize = Math.max(8,Math.min(160,Number(note.fontSize || 15)));
    const padding = Math.max(2,Math.min(80,Number(note.padding || 10)));
    const context = document.createElement('canvas').getContext('2d');
    if(!context) return;
    context.font = `700 ${fontSize}px "Source Han Sans CN", "Microsoft YaHei", sans-serif`;
    const paragraphs = String(note.text || '').split('\n');
    const measuredWidths = paragraphs.map(line => context.measureText(line || ' ').width);
    const innerWidth = Math.max(72,Math.min(560,Math.max(...measuredWidths,72)));
    const width = Math.max(120,Math.min(640,innerWidth+padding*2));
    const availableWidth = Math.max(20,width-padding*2);
    let lineCount = 0;
    paragraphs.forEach(paragraph => {
        if(!paragraph){ lineCount += 1; return; }
        let line = '';
        [...paragraph].forEach(character => {
            const next = line+character;
            if(line && context.measureText(next).width > availableWidth){ lineCount += 1; line = character; }
            else line = next;
        });
        if(line) lineCount += 1;
    });
    note.width = width;
    note.height = Math.max(64,lineCount*fontSize*1.5+padding*2);
    const target = node || document.querySelector(`[data-detail-media-annotation-node="${CSS.escape(note.id)}"]`);
    if(target){ target.style.width=`${note.width}px`; target.style.height=`${note.height}px`; }
    syncDetailMediaCanvasGeometryDom();
}

function beginDetailMediaCanvasAnnotationEdit(id){
    const note = detailMediaCanvasAnnotation(id);
    if(!note) return;
    if(detailViewerState.mediaCanvasEditingAnnotationId === id){
        document.querySelector(`[data-detail-media-annotation="${CSS.escape(id)}"]`)?.focus();
        return;
    }
    finishDetailMediaCanvasAnnotationEdit();
    selectDetailMediaCanvasItem(id,{});
    setDetailMediaCanvasAnnotationSnapshot(captureDetailMediaCanvasSnapshot());
    detailViewerState.mediaCanvasEditingAnnotationId = id;
    renderDetailViewer();
    requestAnimationFrame(() => {
        const editor = document.querySelector(`[data-detail-media-annotation="${CSS.escape(id)}"]`);
        editor?.focus(); editor?.setSelectionRange?.(editor.value.length,editor.value.length);
    });
}

function finishDetailMediaCanvasAnnotationEdit(){
    const id = detailViewerState.mediaCanvasEditingAnnotationId || '';
    if(!id) return false;
    const note = detailMediaCanvasAnnotation(id);
    const before = detailMediaCanvasAnnotationSnapshot;
    if(note) fitDetailMediaCanvasAnnotationToText(note);
    detailViewerState.mediaCanvasEditingAnnotationId = '';
    setDetailMediaCanvasAnnotationSnapshot(null);
    if(note && before && detailMediaCanvasSnapshotSignature(before) !== detailMediaCanvasSnapshotSignature(captureDetailMediaCanvasSnapshot())) pushDetailMediaCanvasHistory(before);
    return true;
}

function addDetailMediaCanvasAnnotation(){
    const menu = detailViewerState.mediaCanvasContextMenu || {};
    const viewport = document.querySelector('[data-detail-media-canvas-viewport]');
    const center = viewport ? detailMediaCanvasWorldPoint(viewport.getBoundingClientRect().left + viewport.clientWidth/2,viewport.getBoundingClientRect().top + viewport.clientHeight/2,viewport) : {x:0,y:0};
    const note = {
        id:`note_${Date.now()}_${Math.random().toString(16).slice(2,8)}`,
        x:snapDetailMediaCanvasValue(Number(menu.open ? menu.worldX : center.x)), y:snapDetailMediaCanvasValue(Number(menu.open ? menu.worldY : center.y)),
        width:280, height:120, text:'', backgroundColor:'#202622', textColor:'#ffffff', fontSize:15, padding:10,
    };
    pushDetailMediaCanvasHistory();
    detailViewerState.mediaCanvasAnnotations.push(note);
    setDetailMediaCanvasSelection([note.id],note.id);
    detailViewerState.mediaCanvasEditingAnnotationId = note.id;
    closeDetailMediaCanvasContextMenu();
    renderDetailViewer();
    requestAnimationFrame(() => {
        setDetailMediaCanvasAnnotationSnapshot(captureDetailMediaCanvasSnapshot());
        document.querySelector(`[data-detail-media-annotation="${CSS.escape(note.id)}"]`)?.focus();
    });
}

function applyDetailMediaCanvasAnnotationColor(kind, color){
    const ids = [...detailMediaCanvasSelectedIds()].filter(id => detailMediaCanvasAnnotation(id));
    if(!ids.length && detailViewerState.mediaCanvasEditingAnnotationId) ids.push(detailViewerState.mediaCanvasEditingAnnotationId);
    ids.forEach(id => {
        const note = detailMediaCanvasAnnotation(id);
        if(note) note[kind === 'text' ? 'textColor' : 'backgroundColor'] = color;
    });
    document.querySelectorAll('.asset-detail-viewer [data-detail-media-annotation-node]').forEach(node => {
        const note = detailMediaCanvasAnnotation(node.dataset.detailMediaAnnotationNode || '');
        if(note){ node.style.setProperty('--annotation-bg',note.backgroundColor || '#202622'); node.style.setProperty('--annotation-text',note.textColor || '#ffffff'); }
    });
}

function drawDetailMediaCanvasText(context, note){
    const fontSize = Math.max(8,Math.min(160,Number(note.fontSize || 15)));
    const padding = Math.max(2,Math.min(80,Number(note.padding || 10)));
    const horizontalPadding = padding;
    const maxWidth = Math.max(20,Number(note.width || 280)-horizontalPadding*2);
    const lineHeight = fontSize*1.5;
    context.save();
    context.fillStyle = note.backgroundColor || '#202622';
    context.fillRect(Number(note.x || 0),Number(note.y || 0),Number(note.width || 280),Number(note.height || 120));
    context.fillStyle = note.textColor || '#ffffff';
    context.font = `700 ${fontSize}px "Source Han Sans CN", "Microsoft YaHei", sans-serif`;
    context.textBaseline = 'top';
    let y = Number(note.y || 0)+padding;
    const bottom = Number(note.y || 0)+Number(note.height || 120)-padding;
    String(note.text || '').split('\n').forEach(paragraph => {
        let line = '';
        [...paragraph].forEach(character => {
            const next = line + character;
            if(line && context.measureText(next).width > maxWidth){
                if(y+lineHeight <= bottom) context.fillText(line,Number(note.x || 0)+horizontalPadding,y,maxWidth);
                y += lineHeight; line = character;
            } else line = next;
        });
        if(line && y+lineHeight <= bottom) context.fillText(line,Number(note.x || 0)+horizontalPadding,y,maxWidth);
        y += lineHeight;
    });
    context.restore();
}

function handleDetailMediaCanvasContextAction(action){
    if(!action) return;
    syncDetailReferenceTitleFromDom();
    if(action === 'annotation'){ addDetailMediaCanvasAnnotation(); return; }
    if(action === 'snap'){
        detailViewerState.mediaCanvasSnap = !detailViewerState.mediaCanvasSnap;
        closeDetailMediaCanvasContextMenu();
        renderDetailViewer();
        setStatus(detailViewerState.mediaCanvasSnap ? '吸附网格已开启，移动和缩放按 10 像素吸附' : '吸附网格已关闭');
        return;
    }
    if(action === 'export'){
        exportDetailMediaCanvas().catch(err => setStatus(err.message || '参考画布导出失败'));
        return;
    }
    if(action === 'save-image'){
        saveDetailMediaCanvasImage().catch(err => setStatus(err.message || '画布图片保存失败'));
        return;
    }
    if(action === 'group'){
        closeDetailMediaCanvasContextMenu();
        groupDetailMediaCanvasSelection();
        return;
    }
    if(action === 'ungroup'){
        closeDetailMediaCanvasContextMenu();
        ungroupDetailMediaCanvasSelection();
        return;
    }
    if(action.startsWith('arrange-')){
        arrangeDetailMediaCanvasSelection(action.replace('arrange-',''));
        closeDetailMediaCanvasContextMenu();
        renderDetailViewer();
        setStatus('画布对象已按 10 像素间距重新排列');
        return;
    }
    if(action.startsWith('align-')){
        closeDetailMediaCanvasContextMenu();
        alignDetailMediaCanvasItems(action.replace('align-',''));
        return;
    }
    if(action.startsWith('normalize-')){
        closeDetailMediaCanvasContextMenu();
        normalizeDetailMediaCanvasItems(action.replace('normalize-',''));
    }
}

function renderDetailMediaAnnotationSettingsCard(note, visible=false){
    const backgroundColor = note?.backgroundColor || '#202622';
    return `<aside class="asset-detail-annotation-settings-card" data-detail-annotation-settings-card aria-label="注释设置" ${visible ? '' : 'hidden'} aria-hidden="${String(!visible)}">
        <header class="asset-detail-annotation-settings-head"><span>注释</span></header>
        <div class="asset-detail-annotation-settings-body">
            <label title="注释背景色"><span>背景</span><input type="color" data-detail-annotation-color="background" value="${escapeAttr(backgroundColor)}" aria-label="注释背景色"></label>
        </div>
    </aside>`;
}

function syncDetailMediaAnnotationSettingsCardDom(){
    const activeNote = detailMediaCanvasSelectedAnnotation();
    document.querySelectorAll('.asset-detail-viewer [data-detail-media-annotation-node]').forEach(node => {
        const noteId = node.dataset.detailMediaAnnotationNode || '';
        const card = node.querySelector('[data-detail-annotation-settings-card]');
        if(!card) return;
        const visible = Boolean(activeNote && activeNote.id === noteId);
        card.hidden = !visible;
        if(visible) card.removeAttribute('hidden');
        else card.setAttribute('hidden', '');
        card.setAttribute('aria-hidden', String(!visible));
        if(visible){
            const input = card.querySelector('[data-detail-annotation-color="background"]');
            if(input) input.value = activeNote.backgroundColor || '#202622';
        }
    });
}

export { openReferenceCanvasDetail, initialDetailMediaCanvasDrawings, detailMediaCanvasAnnotation, detailMediaCanvasDrawing, pushDetailMediaCanvasHistory, undoDetailMediaCanvas, detailMediaCanvasDrawingPath, renderDetailMediaCanvasDrawing, renderDetailMediaCanvasAnnotation, renderDetailMediaCanvasImageVersionHistory, detailMediaCanvasNeedsActiveVideoPlayerRepair, scheduleDetailMediaCanvasVideoPlayerRepair, fitDetailMediaCanvasAnnotationToText, beginDetailMediaCanvasAnnotationEdit, finishDetailMediaCanvasAnnotationEdit, addDetailMediaCanvasAnnotation, applyDetailMediaCanvasAnnotationColor, drawDetailMediaCanvasText, handleDetailMediaCanvasContextAction, renderDetailMediaAnnotationSettingsCard, syncDetailMediaAnnotationSettingsCardDom };
