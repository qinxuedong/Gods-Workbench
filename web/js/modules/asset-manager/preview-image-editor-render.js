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

import { previewState } from './preview-state.js';
import { addDetailImageEditorText, applyDetailImageEditorCrop, applyDetailImageEditorZoom, beginDetailImageEditorInlineText, deleteDetailImageEditorLayers, detailImageEditorCenteredCrop, detailImageEditorHitText, detailImageEditorLayerUnavailable, detailImageEditorSelectedLayers, detailImageEditorTextBounds, detailImageEditorWorldPixels, discardDetailImageEditor, ensureDetailImageEditorBrushLayer, groupDetailImageEditorLayers, newDetailImageEditorBrushLayer, positionDetailImageEditorEraserCursor, positionDetailImageEditorInlineText, renderDetailImageEditor, selectDetailImageEditorLayer, setDetailImageEditorTool, syncDetailImageEditorLayerSelectionDom, ungroupDetailImageEditorLayers } from './preview-image-editor.js';
import { renderDetailViewer } from './preview-inspector-render.js';
import { detailImageEditorCanvasPoint, drawDetailImageEditorCanvas } from './canvas-bridge.js';
import { detailImageEditorState, setDetailImageEditorState, setStatus } from '../asset-manager.js';
import { restoreDetailImageEditorCoverflow } from './coverflow-bridge.js';
import { signalFlowAccentColor } from './settings-preferences.js';
import { saveDetailImageEditorAs, saveDetailImageEditorVersion } from './settings-roots-render.js';
import { saveDetailImageEditorToLibrary } from './organize-libraries.js';
async function closeDetailImageEditor({save=true}={}){
    const state = detailImageEditorState;
    if(!state || state.saving) return;
    state.saving=true; renderDetailImageEditor();
    try {
        if(save && state.dirty) await saveDetailImageEditorVersion();
        document.querySelector('[data-image-editor-overlay]')?.remove();
        setDetailImageEditorState(null);
        previewState.detailImageEditorPointer = null;
        document.body.classList.remove('asset-image-editor-open');
        renderDetailViewer();
        restoreDetailImageEditorCoverflow(state);
        if(save){
            setStatus(`已保存 ${state.name} 的最新版本 V${state.assetVersionNumber || 1}，原素材未修改${state.pendingCanvasSave ? '；如需固定到参考画布，请点击更新参考画布' : ''}`);
        } else {
            setStatus(`已退出 ${state.name} 的单图编辑，未保存本次修改`);
        }
    } finally {
        state.saving=false;
        if(detailImageEditorState===state) renderDetailImageEditor();
    }
}

async function requestCloseDetailImageEditor(reason='关闭编辑器'){
    const state = detailImageEditorState;
    if(!state || state.saving) return;
    if(!state.dirty){
        await closeDetailImageEditor({save:false});
        return;
    }
    const save = window.confirm(`当前图片有未保存修改。点击“确定”保存后${reason}，点击“取消”直接放弃修改并退出。`);
    if(save) await closeDetailImageEditor({save:true});
    else discardDetailImageEditor();
}

async function confirmDetailImageEditorTransition(reason='切换素材'){
    const state = detailImageEditorState;
    if(!state || !state.dirty) return true;
    const save = window.confirm(`当前图片有未保存修改。点击“确定”保存后${reason}，点击“取消”放弃修改并继续。`);
    if(save) await saveDetailImageEditorVersion();
    else discardDetailImageEditor();
    return true;
}

async function handleDetailImageEditorClick(event){
    const state = detailImageEditorState;
    if(!state || !event.target.closest?.('[data-image-editor-overlay]')) return false;
    const target = event.target;
    event.stopPropagation();
    const tool = target.closest?.('[data-image-editor-tool]');
    if(tool){ setDetailImageEditorTool(tool.dataset.imageEditorTool || 'select'); return true; }
    const flip = target.closest?.('[data-image-editor-flip]');
    if(flip){ if(flip.dataset.imageEditorFlip === 'x') state.flipX=!state.flipX; else state.flipY=!state.flipY; state.dirty=true; renderDetailImageEditor(); return true; }
    if(target.closest?.('[data-image-editor-add-text]')){ addDetailImageEditorText(); return true; }
    if(target.closest?.('[data-image-editor-apply-crop]')){ if(state.cropDraft) applyDetailImageEditorCrop(state.cropDraft); return true; }
    const select = target.closest?.('[data-image-editor-layer-select]');
    if(select){ selectDetailImageEditorLayer(select.dataset.imageEditorLayerSelect || '',event); return true; }
    const groupSelect=target.closest?.('[data-image-editor-group-select]');
    if(groupSelect){ const id=groupSelect.dataset.imageEditorGroupSelect||''; state.selectedLayerIds=new Set(state.layers.filter(layer=>layer.groupId===id).map(layer=>layer.id)); state.selectionAnchorId=[...state.selectedLayerIds][0]||''; renderDetailImageEditor(); return true; }
    const visible=target.closest?.('[data-image-editor-layer-visible]');
    if(visible){ const layer=state.layers.find(value=>value.id===visible.dataset.imageEditorLayerVisible); if(layer){layer.hidden=!layer.hidden;state.dirty=true;renderDetailImageEditor();} return true; }
    const lock=target.closest?.('[data-image-editor-layer-lock]');
    if(lock){ const layer=state.layers.find(value=>value.id===lock.dataset.imageEditorLayerLock); if(layer){layer.locked=!layer.locked;state.dirty=true;renderDetailImageEditor();} return true; }
    const groupVisible=target.closest?.('[data-image-editor-group-visible]');
    if(groupVisible){ const group=state.groups.find(value=>value.id===groupVisible.dataset.imageEditorGroupVisible); if(group){group.hidden=!group.hidden;state.dirty=true;renderDetailImageEditor();} return true; }
    const groupLock=target.closest?.('[data-image-editor-group-lock]');
    if(groupLock){ const group=state.groups.find(value=>value.id===groupLock.dataset.imageEditorGroupLock); if(group){group.locked=!group.locked;state.dirty=true;renderDetailImageEditor();} return true; }
    const remove = target.closest?.('[data-image-editor-layer-delete]');
    if(remove){ deleteDetailImageEditorLayers(new Set([remove.dataset.imageEditorLayerDelete])); return true; }
    if(target.closest?.('[data-image-editor-layer-delete-selected]')){ deleteDetailImageEditorLayers(); return true; }
    if(target.closest?.('[data-image-editor-layer-new]')){ newDetailImageEditorBrushLayer(true); renderDetailImageEditor(); return true; }
    if(target.closest?.('[data-image-editor-layer-group]')){ groupDetailImageEditorLayers(); return true; }
    if(target.closest?.('[data-image-editor-layer-ungroup]')){ ungroupDetailImageEditorLayers(); return true; }
    if(target.closest?.('[data-image-editor-discard]')){ if(!state.dirty || window.confirm('放弃本次单图编辑修改？')) discardDetailImageEditor(); return true; }
    if(target.closest?.('[data-image-editor-save-as]')){ await saveDetailImageEditorAs(); return true; }
    if(target.closest?.('[data-image-editor-save-library]')){ await saveDetailImageEditorToLibrary(); return true; }
    if(target.closest?.('[data-image-editor-close]')){ await closeDetailImageEditor({save:true}); return true; }
    return true;
}

function updateDetailImageEditorProperty(event){
    const state = detailImageEditorState;
    if(!state || !event.target.closest?.('[data-image-editor-overlay]')) return;
    const target = event.target;
    if(target.matches('[data-image-editor-brush-color]')){
        const textLayers=detailImageEditorSelectedLayers().filter(layer=>layer.type==='text' && !detailImageEditorLayerUnavailable(layer));
        if(textLayers.length){ textLayers.forEach(layer=>layer.color=target.value || '#ffffff'); state.dirty=true; drawDetailImageEditorCanvas(); }
        else state.brushColor=target.value || signalFlowAccentColor();
    }
    else if(target.matches('[data-image-editor-brush-width]')){
        state.brushWidth=Math.max(1,Math.min(300,Number(target.value || 8)));
        const output=target.parentElement?.querySelector('output'); if(output) output.textContent=String(state.brushWidth);
        positionDetailImageEditorEraserCursor();
    } else if(target.matches('[data-image-editor-crop-ratio]')){
        detailImageEditorCenteredCrop(target.value || 'free');
        renderDetailImageEditor();
    } else if(target.matches('[data-image-editor-inline-text]')){
        const layer=state.layers.find(value=>value.id===state.inlineTextId && value.type==='text');
        if(layer){ layer.text=String(target.value || '').slice(0,2000); state.dirty=true; drawDetailImageEditorCanvas(); }
    }
}

function detailImageEditorCropHandle(point,rect,tolerance){
    const handles=[['nw',rect.x,rect.y],['n',rect.x+rect.w/2,rect.y],['ne',rect.x+rect.w,rect.y],['w',rect.x,rect.y+rect.h/2],['e',rect.x+rect.w,rect.y+rect.h/2],['sw',rect.x,rect.y+rect.h],['s',rect.x+rect.w/2,rect.y+rect.h],['se',rect.x+rect.w,rect.y+rect.h]];
    const hit=handles.find(([,x,y])=>Math.abs(point.x-x)<=tolerance && Math.abs(point.y-y)<=tolerance);
    if(hit) return hit[0];
    if(point.x>=rect.x && point.x<=rect.x+rect.w && point.y>=rect.y && point.y<=rect.y+rect.h) return 'move';
    return '';
}

function resizeDetailImageEditorCrop(pointer,point){
    const state=detailImageEditorState,start=pointer.startRect,action=pointer.action;
    if(action==='move'){
        const dx=point.x-pointer.start.x,dy=point.y-pointer.start.y;
        return {...start,x:Math.max(0,Math.min(state.crop.w-start.w,start.x+dx)),y:Math.max(0,Math.min(state.crop.h-start.h,start.y+dy))};
    }
    let left=start.x,top=start.y,right=start.x+start.w,bottom=start.y+start.h;
    if(action.includes('w')) left=Math.max(0,Math.min(right-4,point.x));
    if(action.includes('e')) right=Math.min(state.crop.w,Math.max(left+4,point.x));
    if(action.includes('n')) top=Math.max(0,Math.min(bottom-4,point.y));
    if(action.includes('s')) bottom=Math.min(state.crop.h,Math.max(top+4,point.y));
    let rect={x:left,y:top,w:right-left,h:bottom-top};
    if(state.cropRatio !== 'free'){
        const [rw,rh]=state.cropRatio.split(':').map(Number),ratio=rw/rh;
        const anchorX=action.includes('w') ? right : left,anchorY=action.includes('n') ? bottom : top;
        if(rect.w/rect.h>ratio) rect.w=rect.h*ratio; else rect.h=rect.w/ratio;
        rect.x=action.includes('w') ? anchorX-rect.w : anchorX;
        rect.y=action.includes('n') ? anchorY-rect.h : anchorY;
        if(rect.x<0){ rect.w+=rect.x; rect.x=0; rect.h=rect.w/ratio; }
        if(rect.y<0){ rect.h+=rect.y; rect.y=0; rect.w=rect.h*ratio; }
        if(rect.x+rect.w>state.crop.w){ rect.w=state.crop.w-rect.x; rect.h=rect.w/ratio; }
        if(rect.y+rect.h>state.crop.h){ rect.h=state.crop.h-rect.y; rect.w=rect.h*ratio; }
    }
    return rect;
}

function beginDetailImageEditorPointer(event){
    const state = detailImageEditorState;
    const stage = event.target.closest?.('.asset-image-editor-stage');
    const canvas = event.target.closest?.('[data-image-editor-canvas]');
    if(!state || !stage) return;
    if(event.button === 1){
        event.preventDefault(); event.stopPropagation();
        previewState.detailImageEditorPointer={mode:'pan',pointerId:event.pointerId,target:stage,startClient:{x:event.clientX,y:event.clientY},startPan:{x:Number(state.panX||0),y:Number(state.panY||0)}};
        stage.setPointerCapture?.(event.pointerId); stage.classList.add('is-panning');
        return;
    }
    if(!canvas || event.button !== 0) return;
    event.preventDefault(); event.stopPropagation();
    const point = detailImageEditorCanvasPoint(event,canvas);
    if(state.tool === 'brush' || state.tool === 'eraser'){
        const layer=ensureDetailImageEditorBrushLayer(true);
        if(!layer || detailImageEditorLayerUnavailable(layer)) return;
        const path={mode:state.tool === 'eraser' ? 'erase' : 'draw',color:state.brushColor,width:state.brushWidth,points:[point]};
        layer.paths.push(path); state.dirty=true;
        previewState.detailImageEditorPointer={mode:'paint',pointerId:event.pointerId,canvas,layer,path,start:point,current:point};
    } else if(state.tool === 'crop'){
        if(!state.cropDraft) detailImageEditorCenteredCrop(state.cropRatio || 'free');
        const tolerance=detailImageEditorWorldPixels(canvas,22);
        const action=detailImageEditorCropHandle(point,state.cropDraft,tolerance);
        if(!action) return;
        previewState.detailImageEditorPointer={mode:'crop',pointerId:event.pointerId,canvas,action,start:point,startRect:{...state.cropDraft},current:point};
    } else if(state.tool === 'select'){
        const context=canvas.getContext('2d');
        const layer=detailImageEditorHitText(point,context);
        if(!layer){ state.selectedLayerIds=new Set(); state.selectionAnchorId=''; syncDetailImageEditorLayerSelectionDom(); drawDetailImageEditorCanvas(); return; }
        if(!state.selectedLayerIds.has(layer.id)) state.selectedLayerIds=new Set([layer.id]);
        state.selectionAnchorId=layer.id;
        const bounds=detailImageEditorTextBounds(layer,context);
        const tolerance=detailImageEditorWorldPixels(canvas,22);
        const resize=Math.abs(point.x-(bounds.x+bounds.w))<=tolerance && Math.abs(point.y-(bounds.y+bounds.h))<=tolerance;
        const snapshots=detailImageEditorSelectedLayers().filter(value=>value.type==='text' && !detailImageEditorLayerUnavailable(value)).map(value=>({layer:value,x:value.x,y:value.y,fontSize:value.fontSize}));
        previewState.detailImageEditorPointer={mode:resize?'text-resize':'text-move',pointerId:event.pointerId,canvas,layer,start:point,bounds,snapshots,current:point};
    }
    if(!previewState.detailImageEditorPointer) return;
    canvas.setPointerCapture?.(event.pointerId);
    drawDetailImageEditorCanvas();
}

function moveDetailImageEditorPointer(event){
    const state = detailImageEditorState;
    if(state) positionDetailImageEditorEraserCursor(event);
    const pointer = previewState.detailImageEditorPointer;
    if(!state || !pointer || event.pointerId !== pointer.pointerId) return;
    event.preventDefault();
    if(pointer.mode === 'pan'){
        state.panX=pointer.startPan.x+event.clientX-pointer.startClient.x;
        state.panY=pointer.startPan.y+event.clientY-pointer.startClient.y;
        applyDetailImageEditorZoom();
        positionDetailImageEditorInlineText();
        positionDetailImageEditorEraserCursor(event);
        return;
    }
    const point = detailImageEditorCanvasPoint(event,pointer.canvas);
    pointer.current=point;
    if(pointer.mode === 'paint'){
        const previous = pointer.path.points[pointer.path.points.length-1] || point;
        if(Math.hypot(point.x-previous.x,point.y-previous.y) >= Math.max(1,state.brushWidth*.2)) pointer.path.points.push(point);
    } else if(pointer.mode === 'crop') state.cropDraft=resizeDetailImageEditorCrop(pointer,point);
    else if(pointer.mode === 'text-move'){
        const dx=point.x-pointer.start.x,dy=point.y-pointer.start.y;
        pointer.snapshots.forEach(snapshot=>{snapshot.layer.x=snapshot.x+dx;snapshot.layer.y=snapshot.y+dy;}); state.dirty=true;
    } else if(pointer.mode === 'text-resize'){
        const factor=Math.max(.1,(point.x-pointer.bounds.x)/Math.max(1,pointer.bounds.w));
        pointer.snapshots.forEach(snapshot=>{snapshot.layer.fontSize=Math.max(8,Math.min(500,snapshot.fontSize*factor));}); state.dirty=true;
    }
    drawDetailImageEditorCanvas();
}

function endDetailImageEditorPointer(event){
    const state = detailImageEditorState;
    const pointer = previewState.detailImageEditorPointer;
    if(!state || !pointer || event.pointerId !== pointer.pointerId) return;
    (pointer.target || pointer.canvas)?.releasePointerCapture?.(event.pointerId);
    pointer.target?.classList?.remove('is-panning');
    previewState.detailImageEditorPointer=null;
    if(pointer.mode === 'pan'){ positionDetailImageEditorEraserCursor(event); return; }
    if(pointer.mode === 'paint' && !pointer.path.points.length) pointer.layer.paths=pointer.layer.paths.filter(path=>path!==pointer.path);
    if(pointer.mode === 'paint' || pointer.mode === 'crop') renderDetailImageEditor();
    else {
        syncDetailImageEditorLayerSelectionDom(); drawDetailImageEditorCanvas();
        if(pointer.mode === 'text-move'){
            const moved=Math.hypot(pointer.current.x-pointer.start.x,pointer.current.y-pointer.start.y)>detailImageEditorWorldPixels(pointer.canvas,4);
            const now=Date.now();
            if(!moved && state.lastTextClickId===pointer.layer.id && now-Number(state.lastTextClickAt||0)<420){
                state.lastTextClickId=''; state.lastTextClickAt=0;
                beginDetailImageEditorInlineText(pointer.layer.id,false);
            } else if(!moved){ state.lastTextClickId=pointer.layer.id; state.lastTextClickAt=now; }
            else { state.lastTextClickId=''; state.lastTextClickAt=0; }
        }
    }
}

export { closeDetailImageEditor, requestCloseDetailImageEditor, confirmDetailImageEditorTransition, handleDetailImageEditorClick, updateDetailImageEditorProperty, detailImageEditorCropHandle, resizeDetailImageEditorCrop, beginDetailImageEditorPointer, moveDetailImageEditorPointer, endDetailImageEditorPointer };
