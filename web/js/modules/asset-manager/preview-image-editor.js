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
import { confirmDetailImageEditorTransition, requestCloseDetailImageEditor } from './preview-image-editor-render.js';
import { markAssetFloatingSurface } from './preview-lightbox.js';
import { renderDetailViewer } from './preview-inspector-render.js';
import { apiJsonResponse, detailImageEditorState, detailMediaCanvasItems, detailMediaCanvasPersistId, detailViewerItem, detailViewerState, detailViewerType, detailViewerUrl, escapeAttr, escapeHtml, refreshIcons, setDetailImageEditorState, setStatus } from '../asset-manager.js';
import assetManagerApi from './api.js';
import { detailMediaCanvasSingleSelectedImageItem } from './media-canvas-selection.js';
import { drawDetailImageEditorCanvas } from './canvas-bridge.js';
import { mountDetailImageEditorCoverflow, openRegistryCoverflowAssetInEditor, restoreDetailImageEditorCoverflow } from './coverflow-bridge.js';
import { signalFlowAccentColor } from './settings-preferences.js';
async function switchDetailImageEditorAsset(detail={}){
    const state = detailImageEditorState;
    const id = String(detail.assetId || detail.currentAssetId || '').trim();
    if(!state || !id || id === String(state.itemId || '')) return;
    if(state.saving){
        setStatus('当前图片正在保存，请稍后再切换');
        return;
    }
    state.saving = true;
    renderDetailImageEditor();
    try {
        await confirmDetailImageEditorTransition('切换到另一张素材');
        await openRegistryCoverflowAssetInEditor({
        mode:'editor',
        source:detail.source || detailViewerState.source,
        assetId:id,
        asset:detail.asset,
            skipEditorSwitch:true,
        });
        setStatus(`已切换到 Coverflow 图片：${detailImageEditorState?.name || id}`);
    } finally {
        if(detailImageEditorState === state){
            state.saving = false;
            renderDetailImageEditor();
        }
    }
}

function detailImageEditorLayer(raw={}){
    const type = raw.type === 'text' ? 'text' : 'brush';
    const id=String(raw.id || `${type}_${Date.now()}_${Math.random().toString(36).slice(2,7)}`);
    const common={
        id,type,name:String(raw.name || (type === 'text' ? '文字图层' : '画笔图层')),
        hidden:Boolean(raw.hidden),locked:Boolean(raw.locked),groupId:String(raw.groupId || raw.group_id || ''),
    };
    if(type === 'brush'){
        const legacyPoints=Array.isArray(raw.points) ? raw.points : [];
        const rawPaths=Array.isArray(raw.paths) ? raw.paths : (legacyPoints.length ? [{mode:'draw',color:raw.color,width:raw.width,points:legacyPoints}] : []);
        return {...common,paths:rawPaths.map(path => ({
            mode:path?.mode === 'erase' ? 'erase' : 'draw',color:path?.color || raw.color || signalFlowAccentColor(),
            width:Math.max(1,Number(path?.width || raw.width || 8)),
            points:(path?.points || []).map(point => ({x:Number(point.x || 0),y:Number(point.y || 0)})),
        }))};
    }
    return {...common,text:String(raw.text || '输入文字'),x:Number(raw.x || 0),y:Number(raw.y || 0),
        color:raw.color || '#ffffff',fontSize:Math.max(8,Number(raw.fontSize || raw.font_size || 48))};
}

function detailImageEditorSerialized(){
    const state = detailImageEditorState;
    if(!state) return null;
    return {
        version:2,
        asset_version_id:state.assetVersionId || '',
        asset_version_number:Number(state.assetVersionNumber || 0),
        source_asset_id:state.sourceAssetId || '',
        source_width:state.sourceWidth,
        source_height:state.sourceHeight,
        crop:{...state.crop},
        flip_x:Boolean(state.flipX),
        flip_y:Boolean(state.flipY),
        groups:(state.groups || []).map(group => ({id:group.id,name:group.name,hidden:Boolean(group.hidden),locked:Boolean(group.locked)})),
        layers:state.layers.map(layer => layer.type === 'brush' ? {
            id:layer.id,type:'brush',name:layer.name,hidden:Boolean(layer.hidden),locked:Boolean(layer.locked),group_id:layer.groupId || '',
            paths:(layer.paths || []).map(path => ({mode:path.mode === 'erase' ? 'erase' : 'draw',color:path.color,width:path.width,
                points:path.points.slice(0,100000).map(point => ({x:point.x,y:point.y}))})),
        } : {
            id:layer.id,type:'text',name:layer.name,hidden:Boolean(layer.hidden),locked:Boolean(layer.locked),group_id:layer.groupId || '',
            text:layer.text,x:layer.x,y:layer.y,color:layer.color,font_size:layer.fontSize,
        }),
    };
}

function loadDetailImageEditorImage(url){
    return new Promise((resolve,reject) => {
        const image = new Image();
        image.decoding = 'async';
        image.onload = () => resolve(image);
        image.onerror = () => reject(new Error('图片加载失败，无法进入编辑模式'));
        image.src = url;
    });
}

async function openDetailImageEditor(itemId, options={}){
    const suppliedItem = options?.item || null; const isRequestCurrent = typeof options?.isRequestCurrent === 'function' ? options.isRequestCurrent : null;
    const returnToCoverflow = options?.returnToCoverflow || null; const allowContextSwitch = Boolean(options?.allowContextSwitch);
    const requestedItemId = String(suppliedItem?.id || itemId || '').trim();
    if(previewState.detailImageEditorOpeningPromise && previewState.detailImageEditorOpeningItemId === requestedItemId) return previewState.detailImageEditorOpeningPromise; const generation = ++previewState.detailImageEditorOpenGeneration;
    const opening = openDetailImageEditorNow(requestedItemId, suppliedItem, returnToCoverflow, allowContextSwitch, generation, isRequestCurrent);
    previewState.detailImageEditorOpeningPromise = opening;
    previewState.detailImageEditorOpeningItemId = requestedItemId;
    try {
        return await opening;
    } finally {
        if(previewState.detailImageEditorOpeningPromise === opening){
            previewState.detailImageEditorOpeningPromise = null;
            previewState.detailImageEditorOpeningItemId = '';
        }
    }
}

async function openDetailImageEditorNow(itemId, suppliedItem=null, returnToCoverflow=null, allowContextSwitch=false, generation=previewState.detailImageEditorOpenGeneration, isRequestCurrent=null){
    const item = suppliedItem
        || detailMediaCanvasItems().find(value => value.id === itemId)
        || detailViewerItem(detailViewerState.source, itemId); const viewerAtRequest = detailViewerState; const viewerIdAtRequest = String(detailViewerState.id || ''); const requestIsCurrent = () => generation === previewState.detailImageEditorOpenGeneration && detailViewerState === viewerAtRequest && (!isRequestCurrent || isRequestCurrent()) && (returnToCoverflow || allowContextSwitch || (viewerAtRequest.referenceCanvasMode ? detailMediaCanvasSingleSelectedImageItem()?.id === item.id : String(detailViewerState.id || '') === viewerIdAtRequest));
    if(!item || detailViewerType(detailViewerState.source,item) !== 'image') return;
    const abandonRequest = () => { if(generation === previewState.detailImageEditorOpenGeneration) setStatus('单图编辑入口已取消'); return false; }; setStatus('正在打开单图影院编辑器…');
    const currentAssetId = detailMediaCanvasPersistId(item);
    let stored = item.reference_edit && typeof item.reference_edit === 'object' ? item.reference_edit : {};
    const explicitVersion=String(item.image_version_selection || '');
    if(currentAssetId && !explicitVersion && !Object.keys(stored).length){
        const versionData=await apiJsonResponse(assetManagerApi.getRegistryImageVersions(currentAssetId,1)).catch(()=>null); if(!requestIsCurrent()) return abandonRequest();
        const latest=versionData?.versions?.[0];
        if(latest?.edit) stored=latest.edit;
    }
    const sourceAssetId = String(stored.source_asset_id || currentAssetId || '');
    const sourceUrl = sourceAssetId ? `/api/asset-registry/assets/${encodeURIComponent(sourceAssetId)}/media` : String(stored.source_url || detailViewerUrl(detailViewerState.source,item) || '');
    let sourceImage; try{sourceImage = await loadDetailImageEditorImage(sourceUrl);}catch(error){if(generation !== previewState.detailImageEditorOpenGeneration || !requestIsCurrent()) return abandonRequest();throw error;} if(!requestIsCurrent()) return abandonRequest();
    const sourceWidth = Math.max(1,Number(stored.source_width || sourceImage.naturalWidth || 1));
    const sourceHeight = Math.max(1,Number(stored.source_height || sourceImage.naturalHeight || 1));
    const rawCrop = stored.crop && typeof stored.crop === 'object' ? stored.crop : {};
    const crop = {
        x:Math.max(0,Math.min(sourceWidth-1,Number(rawCrop.x || 0))),
        y:Math.max(0,Math.min(sourceHeight-1,Number(rawCrop.y || 0))),
        w:Math.max(1,Math.min(sourceWidth,Number(rawCrop.w || sourceWidth))),
        h:Math.max(1,Math.min(sourceHeight,Number(rawCrop.h || sourceHeight))),
    };
    crop.w = Math.min(crop.w,sourceWidth-crop.x);
    crop.h = Math.min(crop.h,sourceHeight-crop.y);
    setDetailImageEditorState({
        itemId:item.id, name:item.name || '图片', sourceImage, sourceAssetId, sourceUrl,
        sourceWidth, sourceHeight, crop, flipX:Boolean(stored.flip_x), flipY:Boolean(stored.flip_y),
        layers:Array.isArray(stored.layers) ? stored.layers.map(detailImageEditorLayer) : [],
        groups:Array.isArray(stored.groups) ? stored.groups.map(group => ({id:String(group.id || ''),name:String(group.name || '图层组'),hidden:Boolean(group.hidden),locked:Boolean(group.locked)})).filter(group => group.id) : [],
        selectedLayerIds:new Set(),selectionAnchorId:'',activeBrushLayerId:'',tool:'select',brushColor:signalFlowAccentColor(),brushWidth:8,
        cropDraft:null,cropRatio:'free',zoom:1,panX:0,panY:0,eraserCursor:null,inlineTextId:'',lastTextClickId:'',lastTextClickAt:0,dirty:false,saving:false,pendingCanvasSave:false,
        assetVersionId:String(stored.asset_version_id || ''),assetVersionNumber:Number(stored.asset_version_number || 0),
        coverflowAssetId:item.id,
        returnToCoverflow,
    });
    renderDetailImageEditor();
    document.body.classList.add('asset-image-editor-open');
    setStatus(`已进入单图编辑模式：${item.name || '图片'}`);
}

function detailImageEditorSelectedLayers(){
    const state=detailImageEditorState;
    return state ? state.layers.filter(layer=>state.selectedLayerIds?.has(layer.id)) : [];
}

function detailImageEditorGroup(layer){ return detailImageEditorState?.groups?.find(group=>group.id === layer?.groupId) || null; }

function detailImageEditorLayerUnavailable(layer){
    const group=detailImageEditorGroup(layer);
    return Boolean(layer?.hidden || layer?.locked || group?.hidden || group?.locked);
}

function detailImageEditorTextBounds(layer,context){
    const lines=String(layer?.text || '').split('\n');
    context.save();
    context.font=`600 ${layer.fontSize}px "Microsoft YaHei",sans-serif`;
    const width=Math.max(layer.fontSize*.8,...lines.map(line=>context.measureText(line || ' ').width));
    context.restore();
    return {x:layer.x,y:layer.y,w:width,h:Math.max(layer.fontSize*1.22,lines.length*layer.fontSize*1.22)};
}

function detailImageEditorHitText(point,context){
    const state=detailImageEditorState;
    return [...state.layers].reverse().find(layer=>{
        if(layer.type !== 'text' || detailImageEditorLayerUnavailable(layer)) return false;
        const box=detailImageEditorTextBounds(layer,context);
        return point.x>=box.x && point.x<=box.x+box.w && point.y>=box.y && point.y<=box.y+box.h;
    }) || null;
}

function detailImageEditorWorldPixels(canvas,pixels=1){
    const state=detailImageEditorState;
    const rect=canvas?.getBoundingClientRect?.();
    return state && rect?.width ? Math.max(.01,Number(pixels || 1)*state.crop.w/rect.width) : Number(pixels || 1);
}

function applyDetailImageEditorZoom(){
    const state=detailImageEditorState;
    const canvas=document.querySelector('[data-image-editor-canvas]');
    if(!state || !canvas) return;
    canvas.style.transform=`translate(${Number(state.panX || 0)}px,${Number(state.panY || 0)}px) scale(${state.zoom})`;
    canvas.style.transformOrigin='center center';
    const output=document.querySelector('[data-image-editor-zoom-value]');
    if(output) output.textContent=`${Math.round(state.zoom*100)}%`;
}

function positionDetailImageEditorEraserCursor(event=null){
    const state=detailImageEditorState;
    const cursor=document.querySelector('[data-image-editor-eraser-cursor]');
    const canvas=document.querySelector('[data-image-editor-canvas]');
    const wrap=canvas?.closest('.asset-image-editor-canvas-wrap');
    if(!state || !cursor || !canvas || !wrap) return;
    if(event) state.eraserCursor={clientX:event.clientX,clientY:event.clientY};
    const point=state.eraserCursor;
    const canvasRect=canvas.getBoundingClientRect(),wrapRect=wrap.getBoundingClientRect();
    const inside=point && point.clientX>=canvasRect.left && point.clientX<=canvasRect.right && point.clientY>=canvasRect.top && point.clientY<=canvasRect.bottom;
    if(state.tool !== 'eraser' || !inside){ cursor.hidden=true; return; }
    const diameter=Math.max(12,Number(state.brushWidth || 1)*canvasRect.width/Math.max(1,state.crop.w));
    cursor.hidden=false;
    cursor.style.width=`${diameter}px`; cursor.style.height=`${diameter}px`;
    cursor.style.left=`${point.clientX-wrapRect.left}px`; cursor.style.top=`${point.clientY-wrapRect.top}px`;
}

function renderDetailImageEditorLayerRow(layer,index){
    const state=detailImageEditorState;
    const selected=state.selectedLayerIds?.has(layer.id);
    const group=detailImageEditorGroup(layer);
    const pathCount=(layer.paths || []).length;
    return `<article class="${selected ? 'is-selected' : ''} ${layer.hidden || group?.hidden ? 'is-hidden' : ''} ${layer.locked || group?.locked ? 'is-locked' : ''}" data-image-editor-layer="${escapeAttr(layer.id)}">
        <button type="button" data-image-editor-layer-select="${escapeAttr(layer.id)}"><i data-lucide="${layer.type === 'text' ? 'type' : 'paintbrush'}"></i><span><strong>${escapeHtml(layer.name || (layer.type === 'text' ? layer.text : `画笔图层 ${index+1}`))}</strong><small>${layer.type === 'text' ? '文字图层' : `${pathCount} 条笔迹`}${group ? ` · ${escapeHtml(group.name)}` : ''}</small></span></button>
        <button type="button" data-image-editor-layer-visible="${escapeAttr(layer.id)}" title="${layer.hidden ? '显示图层' : '隐藏图层'}" aria-label="${layer.hidden ? '显示图层' : '隐藏图层'}"><i data-lucide="${layer.hidden ? 'eye-off' : 'eye'}"></i></button>
        <button type="button" data-image-editor-layer-lock="${escapeAttr(layer.id)}" title="${layer.locked ? '解锁图层' : '锁定图层'}" aria-label="${layer.locked ? '解锁图层' : '锁定图层'}"><i data-lucide="${layer.locked ? 'lock-keyhole' : 'lock-keyhole-open'}"></i></button>
        <button type="button" data-image-editor-layer-delete="${escapeAttr(layer.id)}" title="删除图层" aria-label="删除图层"><i data-lucide="trash-2"></i></button>
    </article>`;
}

function renderDetailImageEditorLayerList(){
    const state=detailImageEditorState;
    const groupedIds=new Set();
    const groups=(state.groups || []).map(group=>{
        const members=state.layers.filter(layer=>layer.groupId === group.id);
        members.forEach(layer=>groupedIds.add(layer.id));
        if(!members.length) return '';
        return `<section class="asset-image-editor-layer-group ${group.hidden ? 'is-hidden' : ''} ${group.locked ? 'is-locked' : ''}" data-image-editor-group="${escapeAttr(group.id)}"><header><button type="button" data-image-editor-group-select="${escapeAttr(group.id)}"><i data-lucide="layers-3"></i><span>${escapeHtml(group.name)}</span><small>${members.length}</small></button><button type="button" data-image-editor-group-visible="${escapeAttr(group.id)}" title="${group.hidden ? '显示组' : '隐藏组'}"><i data-lucide="${group.hidden ? 'eye-off' : 'eye'}"></i></button><button type="button" data-image-editor-group-lock="${escapeAttr(group.id)}" title="${group.locked ? '解锁组' : '锁定组'}"><i data-lucide="${group.locked ? 'lock-keyhole' : 'lock-keyhole-open'}"></i></button></header><div>${members.map((layer,index)=>renderDetailImageEditorLayerRow(layer,index)).join('')}</div></section>`;
    }).join('');
    const ungrouped=state.layers.filter(layer=>!groupedIds.has(layer.id)).map((layer,index)=>renderDetailImageEditorLayerRow(layer,index)).join('');
    return groups+ungrouped || '<p>按 Shift+N 新建画笔图层，或使用画笔、文字工具创建图层。</p>';
}

function positionDetailImageEditorInlineText(){
    const state=detailImageEditorState;
    const input=document.querySelector('[data-image-editor-inline-text]');
    const canvas=document.querySelector('[data-image-editor-canvas]');
    const wrap=canvas?.closest('.asset-image-editor-canvas-wrap');
    const layer=state?.layers.find(value=>value.id === state.inlineTextId && value.type === 'text');
    if(!input || !canvas || !wrap || !layer) return;
    const canvasRect=canvas.getBoundingClientRect(),wrapRect=wrap.getBoundingClientRect();
    const scaleX=canvasRect.width/Math.max(1,state.crop.w),scaleY=canvasRect.height/Math.max(1,state.crop.h);
    input.style.left=`${canvasRect.left-wrapRect.left+layer.x*scaleX}px`;
    input.style.top=`${canvasRect.top-wrapRect.top+layer.y*scaleY}px`;
    input.style.width=`${Math.max(120,Math.min(canvasRect.width-layer.x*scaleX,Math.max(layer.fontSize*3,String(layer.text||'').length*layer.fontSize*.75)*scaleX))}px`;
    input.style.minHeight=`${Math.max(34,layer.fontSize*1.35*scaleY)}px`;
    input.style.fontSize=`${Math.max(12,layer.fontSize*scaleY)}px`;
    input.style.color=layer.color;
    requestAnimationFrame(()=>{ input.focus(); if(state.inlineTextSelectAll){ input.select(); state.inlineTextSelectAll=false; } });
}

// 编辑器每次重绘时迁移按钮；保留原 data 属性、原生 disabled 和委托事件。
function applyDetailImageEditorButtons(overlay){
    const state=detailImageEditorState;
    overlay.querySelectorAll('button').forEach(button=>{
        const label=button.getAttribute('aria-label') || button.title || button.textContent.trim();
        if(label) button.setAttribute('aria-label',label);
        const danger=button.matches('[data-image-editor-discard],[data-image-editor-layer-delete],[data-image-editor-layer-delete-selected]');
        const iconOnly=!button.textContent.trim();
        button.classList.remove('primary','is-active');
        if(iconOnly){
            button.classList.add('hw-round-btn');
            if(danger) button.classList.add('hw-btn-danger');
            const inner=document.createElement('span');
            inner.className='hw-round-inner';
            inner.append(...button.childNodes);
            button.appendChild(inner);
        }else{
            button.classList.add('hw-btn');
            if(danger) button.classList.add('hw-btn-danger');
            if(button.matches('[data-image-editor-close],[data-image-editor-apply-crop]')) button.classList.add('hw-btn-gold');
        }
        if(button.hasAttribute('data-image-editor-tool')) button.setAttribute('aria-pressed',String(state.tool===button.dataset.imageEditorTool));
        if(button.hasAttribute('data-image-editor-layer-select')) button.setAttribute('aria-pressed',String(Boolean(state.selectedLayerIds?.has(button.dataset.imageEditorLayerSelect))));
        if(button.hasAttribute('data-image-editor-group-select')){
            const members=state.layers.filter(layer=>layer.groupId===button.dataset.imageEditorGroupSelect);
            button.setAttribute('aria-pressed',String(members.length>0 && members.every(layer=>state.selectedLayerIds?.has(layer.id))));
        }
    });
}

function renderDetailImageEditor(){
    const state = detailImageEditorState;
    if(!state) return;
    let overlay = document.querySelector('[data-image-editor-overlay]');
    if(!overlay){
        overlay = document.createElement('div');
        overlay.className = 'asset-image-editor';
        overlay.dataset.imageEditorOverlay = '';
        document.documentElement.appendChild(overlay);
    }
    const selectedLayers=detailImageEditorSelectedLayers();
    const selectedText=selectedLayers.find(layer=>layer.type === 'text');
    const activeColor=selectedText?.color || state.brushColor;

    overlay.innerHTML = `<section class="asset-image-editor-shell" data-floating-content role="dialog" aria-modal="true" aria-label="单图影院编辑器">
        <header><div class="asset-image-editor-title"><i data-lucide="clapperboard"></i><span><strong>${escapeHtml(state.name)}</strong><small>非破坏性编辑 · 点击完成保存为当前素材的新版本</small></span></div><div class="asset-image-editor-save-actions"><button type="button" data-image-editor-discard><i data-lucide="undo-2"></i>放弃修改</button><button type="button" data-image-editor-save-as><i data-lucide="download"></i>另存为</button><button type="button" data-image-editor-save-library ${state.saving ? 'disabled' : ''}><i data-lucide="library"></i>保存到当前库</button><button class="primary" type="button" data-image-editor-close ${state.saving ? 'disabled' : ''}><i data-lucide="check"></i>完成</button></div></header>
        <div class="asset-image-editor-toolbar">
            <div class="asset-image-editor-toolset">
                <button class="${state.tool === 'select' ? 'is-active' : ''}" type="button" data-image-editor-tool="select" title="选择 Q"><i data-lucide="mouse-pointer-2"></i><span>选择</span><kbd>Q</kbd></button>
                <button class="${state.tool === 'brush' ? 'is-active' : ''}" type="button" data-image-editor-tool="brush" title="画笔 B"><i data-lucide="paintbrush"></i><span>画笔</span><kbd>B</kbd></button>
                <div class="asset-image-editor-brush-controls"><label title="画笔或选中文字颜色"><input type="color" data-image-editor-brush-color value="${escapeAttr(activeColor)}"><span>颜色</span></label><label title="画笔粗细，画笔模式可用 + / - 调整"><input type="range" min="1" max="300" value="${state.brushWidth}" data-image-editor-brush-width><output>${state.brushWidth}</output></label></div>
                <button class="${state.tool === 'eraser' ? 'is-active' : ''}" type="button" data-image-editor-tool="eraser" title="橡皮擦 E"><i data-lucide="eraser"></i><span>橡皮擦</span><kbd>E</kbd></button>
                <span class="asset-image-editor-tool-divider"></span>
                <button class="${state.tool === 'crop' ? 'is-active' : ''}" type="button" data-image-editor-tool="crop" title="裁切 C"><i data-lucide="crop"></i><span>裁切</span><kbd>C</kbd></button>
                <label class="asset-image-editor-crop-select"><select data-image-editor-crop-ratio aria-label="裁切比例"><option value="free" ${state.cropRatio==='free'?'selected':''}>自由</option><option value="1:1" ${state.cropRatio==='1:1'?'selected':''}>1:1</option><option value="4:3" ${state.cropRatio==='4:3'?'selected':''}>4:3</option><option value="3:2" ${state.cropRatio==='3:2'?'selected':''}>3:2</option><option value="16:9" ${state.cropRatio==='16:9'?'selected':''}>16:9</option><option value="9:16" ${state.cropRatio==='9:16'?'selected':''}>9:16</option></select></label>
                ${state.tool === 'crop' ? '<button class="primary" type="button" data-image-editor-apply-crop><i data-lucide="check"></i><span>完成裁切</span><kbd>Enter</kbd></button>' : ''}
                <button type="button" data-image-editor-add-text title="文字 T"><i data-lucide="type"></i><span>文字</span><kbd>T</kbd></button>
                <button type="button" data-image-editor-flip="x"><i data-lucide="flip-horizontal-2"></i><span>左右镜像</span></button>
                <button type="button" data-image-editor-flip="y"><i data-lucide="flip-vertical-2"></i><span>上下镜像</span></button>
            </div>
            <div class="asset-image-editor-options"><span data-image-editor-zoom-value>${Math.round(state.zoom*100)}%</span><small>滚轮缩放</small></div>
        </div>
        <div class="asset-image-editor-body">
            <main class="asset-image-editor-stage is-${state.tool}"><div class="asset-image-editor-canvas-wrap"><canvas data-image-editor-canvas aria-label="图片编辑画布"></canvas><span class="asset-image-editor-eraser-cursor" data-image-editor-eraser-cursor hidden aria-hidden="true"></span>${state.inlineTextId ? `<textarea data-image-editor-inline-text maxlength="2000">${escapeHtml(state.layers.find(layer=>layer.id===state.inlineTextId)?.text || '')}</textarea>` : ''}</div><small>${Math.round(state.crop.w)} × ${Math.round(state.crop.h)} px · 版本 ${state.assetVersionNumber || '未保存'}${state.dirty || state.pendingCanvasSave ? ' · 有待保存修改' : ''}</small></main>
            <aside class="asset-image-editor-layers"><header><strong>图层</strong><span>${state.layers.length}</span></header>
                <div class="asset-image-editor-layer-actions"><button type="button" data-image-editor-layer-new title="新建图层 Shift+N"><i data-lucide="plus"></i>新建图层</button><button type="button" data-image-editor-layer-group title="图层打组 Ctrl+G" ${selectedLayers.length<2?'disabled':''}><i data-lucide="group"></i>打组</button><button type="button" data-image-editor-layer-ungroup title="解组 Shift+G"><i data-lucide="ungroup"></i>解组</button><button type="button" data-image-editor-layer-delete-selected title="删除所选图层" ${selectedLayers.length?'':'disabled'}><i data-lucide="trash-2"></i></button></div>
                <div class="asset-image-editor-layer-list">${renderDetailImageEditorLayerList()}</div>
            </aside>
        </div>
        <footer><span><i data-lucide="keyboard"></i>Q 选择 · B 画笔 · E 橡皮擦 · C 裁切 · T 文字 · +/- 调整画笔/橡皮大小 · 中键拖动画布 · 滚轮缩放</span><strong>${state.saving ? '正在保存版本…' : '完成或关闭会保存新版本，原素材文件不会改变'}</strong></footer>
    </section>`;
    applyDetailImageEditorButtons(overlay);
    markAssetFloatingSurface(overlay, {surface:'asset-image-editor', content:'.asset-image-editor-shell', close:requestCloseDetailImageEditor});
    drawDetailImageEditorCanvas();
    refreshIcons();
    positionDetailImageEditorInlineText();
    mountDetailImageEditorCoverflow(state, overlay.querySelector('.asset-image-editor-shell'));
}

function newDetailImageEditorBrushLayer(select=true){
    const state=detailImageEditorState;
    if(!state) return null;
    const count=state.layers.filter(layer=>layer.type === 'brush').length+1;
    const layer=detailImageEditorLayer({type:'brush',name:`画笔图层 ${count}`,paths:[]});
    state.layers.push(layer);
    if(select){ state.selectedLayerIds=new Set([layer.id]); state.selectionAnchorId=layer.id; }
    state.activeBrushLayerId=layer.id; state.dirty=true;
    return layer;
}

function ensureDetailImageEditorBrushLayer(create=true){
    const state=detailImageEditorState;
    if(!state) return null;
    let layer=state.layers.find(value=>value.id === state.activeBrushLayerId && value.type === 'brush' && !detailImageEditorLayerUnavailable(value));
    layer=layer || detailImageEditorSelectedLayers().find(value=>value.type === 'brush' && !detailImageEditorLayerUnavailable(value));
    layer=layer || [...state.layers].reverse().find(value=>value.type === 'brush' && !detailImageEditorLayerUnavailable(value));
    if(!layer && create) layer=newDetailImageEditorBrushLayer(true);
    if(layer){ state.activeBrushLayerId=layer.id; state.selectedLayerIds=new Set([layer.id]); state.selectionAnchorId=layer.id; }
    return layer;
}

function setDetailImageEditorTool(tool){
    const state=detailImageEditorState;
    if(!state) return;
    const next=['select','brush','eraser','crop'].includes(tool) ? tool : 'select';
    if(state.tool === 'brush' && next !== 'brush') state.activeBrushLayerId='';
    state.tool=next; state.inlineTextId='';
    if(next === 'brush'){
        const selectedBrush=detailImageEditorSelectedLayers().find(layer=>layer.type === 'brush' && !detailImageEditorLayerUnavailable(layer));
        if(selectedBrush) state.activeBrushLayerId=selectedBrush.id;
        else newDetailImageEditorBrushLayer(true);
    } else if(next === 'eraser') ensureDetailImageEditorBrushLayer(true);
    else if(next === 'crop') detailImageEditorCenteredCrop(state.cropRatio || 'free');
    renderDetailImageEditor();
}

function selectDetailImageEditorLayer(layerId,event={}){
    const state=detailImageEditorState;
    if(!state || !state.layers.some(layer=>layer.id===layerId)) return;
    const ids=state.layers.map(layer=>layer.id);
    if(event.shiftKey && state.selectionAnchorId){
        const start=ids.indexOf(state.selectionAnchorId),end=ids.indexOf(layerId);
        if(start>=0 && end>=0) state.selectedLayerIds=new Set(ids.slice(Math.min(start,end),Math.max(start,end)+1));
    } else if(event.ctrlKey || event.metaKey){
        const next=new Set(state.selectedLayerIds || []);
        if(next.has(layerId)) next.delete(layerId); else next.add(layerId);
        state.selectedLayerIds=next; state.selectionAnchorId=layerId;
    } else { state.selectedLayerIds=new Set([layerId]); state.selectionAnchorId=layerId; }
    const layer=state.layers.find(value=>value.id===layerId);
    if(layer?.type === 'brush') state.activeBrushLayerId=layer.id;
    renderDetailImageEditor();
}

function syncDetailImageEditorLayerSelectionDom(){
    const state=detailImageEditorState;
    if(!state) return;
    document.querySelectorAll('[data-image-editor-layer]').forEach(row=>row.classList.toggle('is-selected',state.selectedLayerIds.has(row.dataset.imageEditorLayer || '')));
}

function deleteDetailImageEditorLayers(ids=detailImageEditorState?.selectedLayerIds){
    const state=detailImageEditorState;
    const selected=new Set(ids || []);
    if(!state || !selected.size) return;
    const deletable=new Set(state.layers.filter(layer=>selected.has(layer.id) && !layer.locked && !detailImageEditorGroup(layer)?.locked).map(layer=>layer.id));
    state.layers=state.layers.filter(layer=>!deletable.has(layer.id));
    state.selectedLayerIds=new Set(); state.selectionAnchorId='';
    if(deletable.has(state.activeBrushLayerId)) state.activeBrushLayerId='';
    state.groups=(state.groups || []).filter(group=>state.layers.some(layer=>layer.groupId===group.id));
    if(deletable.size) state.dirty=true;
    renderDetailImageEditor();
}

function groupDetailImageEditorLayers(){
    const state=detailImageEditorState;
    const layers=detailImageEditorSelectedLayers();
    if(!state || layers.length<2) return;
    const id=`layer_group_${Date.now()}_${Math.random().toString(36).slice(2,6)}`;
    state.groups.push({id,name:`图层组 ${state.groups.length+1}`,hidden:false,locked:false});
    layers.forEach(layer=>layer.groupId=id);
    state.dirty=true; renderDetailImageEditor();
}

function ungroupDetailImageEditorLayers(){
    const state=detailImageEditorState;
    if(!state) return;
    const groupIds=new Set(detailImageEditorSelectedLayers().map(layer=>layer.groupId).filter(Boolean));
    if(!groupIds.size) return;
    state.layers.forEach(layer=>{ if(groupIds.has(layer.groupId)) layer.groupId=''; });
    state.groups=state.groups.filter(group=>!groupIds.has(group.id));
    state.dirty=true; renderDetailImageEditor();
}

function beginDetailImageEditorInlineText(layerId,selectAll=false){
    const state=detailImageEditorState;
    const layer=state?.layers.find(value=>value.id===layerId && value.type==='text' && !detailImageEditorLayerUnavailable(value));
    if(!layer) return;
    state.tool='select'; state.inlineTextId=layer.id; state.inlineTextSelectAll=selectAll;
    state.selectedLayerIds=new Set([layer.id]); state.selectionAnchorId=layer.id;
    renderDetailImageEditor();
}

function detailImageEditorCenteredCrop(ratio){
    const state = detailImageEditorState;
    if(!state) return;
    state.tool='crop'; state.cropRatio=ratio || 'free';
    if(state.cropRatio === 'free'){
        state.cropDraft={x:0,y:0,w:state.crop.w,h:state.crop.h};
        return;
    }
    const [rw,rh] = ratio.split(':').map(Number);
    const target = rw/rh;
    let width = state.crop.w, height = width/target;
    if(height > state.crop.h){ height=state.crop.h; width=height*target; }
    state.cropDraft={x:(state.crop.w-width)/2,y:(state.crop.h-height)/2,w:width,h:height};
}

function applyDetailImageEditorCrop(rect){
    const state = detailImageEditorState;
    if(!state || rect.w < 2 || rect.h < 2) return;
    const old = {...state.crop};
    const sourceX = old.x + (state.flipX ? old.w-rect.x-rect.w : rect.x);
    const sourceY = old.y + (state.flipY ? old.h-rect.y-rect.h : rect.y);
    state.crop = {x:sourceX,y:sourceY,w:rect.w,h:rect.h};
    state.layers = state.layers.map(layer => layer.type === 'brush' ? {
        ...layer,paths:(layer.paths || []).map(path=>({...path,points:path.points.map(point => ({x:point.x-rect.x,y:point.y-rect.y}))})),
    } : {...layer,x:layer.x-rect.x,y:layer.y-rect.y}).filter(layer => layer.type === 'text'
        ? layer.x < rect.w && layer.y < rect.h && layer.x+layer.fontSize > 0 && layer.y+layer.fontSize > 0
        : layer.paths.some(path=>path.points.some(point => point.x >= 0 && point.y >= 0 && point.x <= rect.w && point.y <= rect.h)));
    state.cropDraft = null;
    state.dirty = true;
    state.tool = 'select';
    renderDetailImageEditor();
}

function addDetailImageEditorText(){
    const state = detailImageEditorState;
    if(!state) return;
    const fontSize=Math.max(24,Math.min(96,state.crop.w/12));
    const layer = detailImageEditorLayer({type:'text',name:`文字图层 ${state.layers.filter(value=>value.type==='text').length+1}`,text:'输入文字',x:state.crop.w*.5-fontSize*2,y:state.crop.h*.5-fontSize*.6,fontSize,color:state.brushColor});
    state.layers.push(layer);
    state.selectedLayerIds = new Set([layer.id]); state.selectionAnchorId=layer.id;
    state.tool = 'select';
    state.dirty = true;
    beginDetailImageEditorInlineText(layer.id,true);
}

async function detailImageEditorBlob(){
    drawDetailImageEditorCanvas(false);
    const canvas = document.querySelector('[data-image-editor-canvas]');
    if(!canvas) throw new Error('编辑画布不可用');
    const blob = await new Promise((resolve,reject) => canvas.toBlob(value => value ? resolve(value) : reject(new Error('编辑图片生成失败')),'image/png'));
    drawDetailImageEditorCanvas(true);
    return blob;
}

function discardDetailImageEditor(){
    const state = detailImageEditorState;
    const restoreReferenceCanvas = detailViewerState.open && detailViewerState.referenceCanvasMode;
    document.querySelector('[data-image-editor-overlay]')?.remove();
    setDetailImageEditorState(null);
    previewState.detailImageEditorPointer = null;
    document.body.classList.remove('asset-image-editor-open');
    if(restoreReferenceCanvas) renderDetailViewer();
    restoreDetailImageEditorCoverflow(state);
    setStatus('已放弃本次单图编辑修改');
}

export { switchDetailImageEditorAsset, detailImageEditorLayer, detailImageEditorSerialized, loadDetailImageEditorImage, openDetailImageEditor, openDetailImageEditorNow, detailImageEditorSelectedLayers, detailImageEditorGroup, detailImageEditorLayerUnavailable, detailImageEditorTextBounds, detailImageEditorHitText, detailImageEditorWorldPixels, applyDetailImageEditorZoom, positionDetailImageEditorEraserCursor, renderDetailImageEditorLayerRow, renderDetailImageEditorLayerList, positionDetailImageEditorInlineText, applyDetailImageEditorButtons, renderDetailImageEditor, newDetailImageEditorBrushLayer, ensureDetailImageEditorBrushLayer, setDetailImageEditorTool, selectDetailImageEditorLayer, syncDetailImageEditorLayerSelectionDom, deleteDetailImageEditorLayers, groupDetailImageEditorLayers, ungroupDetailImageEditorLayers, beginDetailImageEditorInlineText, detailImageEditorCenteredCrop, applyDetailImageEditorCrop, addDetailImageEditorText, detailImageEditorBlob, discardDetailImageEditor };
