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

import { closeDetailMediaCanvasContextMenu, detailMediaCanvasGroupBox } from './media-canvas-selection.js';
import { detailMediaCanvasNaturalSize, detailMediaCanvasPersistKey } from './media-canvas-viewport.js';
import { detailReferenceCanvasFilename } from './media-canvas-viewport-actions.js';
import { detailReferenceCurrentRootId } from './media-canvas-library.js';
import { drawDetailMediaCanvasText } from './media-canvas-annotations.js';
import { loadDetailMediaCanvasBitmap } from './media-canvas-timeline.js';
import { syncDetailReferenceTitleFromDom } from './media-canvas-viewport-render.js';
import { apiJsonResponse, assetBoardById, assetPreviewUrl, boardFolderSelection, detailMediaCanvasAnnotations, detailMediaCanvasDrawings, detailMediaCanvasExpandedObjectIds, detailMediaCanvasGroup, detailMediaCanvasGroups, detailMediaCanvasItems, detailMediaCanvasObjectIds, detailMediaCanvasPersistId, detailMediaCanvasRawObjectIds, detailMediaCanvasSelectionOrder, detailViewerState, detailViewerType, detailViewerUrl, normalizeRegistryAsset, registryAssets, registryTotal, registryTotalKnown, setActiveCanvasAssetCanvasId, setActiveCanvasAssetCategory, setCanvasAssetsData, setRegistryAssets, setRegistryTotal, setStatus, showAssetFailure, showAssetNotice } from '../asset-manager.js';
import assetManagerApi from './api.js';
import { normalizeCanvasAssetState } from './canvas-bridge.js';
import { renderDetailViewer } from './preview-inspector-render.js';
import { signalFlowAccentColor } from './settings-preferences.js';
import { workflowSourceId } from './workflow-assets.js';

function detailMediaCanvasExportContent(scopeOverride=''){
    const scope = (scopeOverride || detailViewerState.mediaCanvasExportScope) === 'selection' ? 'selection' : 'all';
    const selectedObjectIds = detailMediaCanvasSelectionOrder().filter(id => detailMediaCanvasObjectIds().includes(id));
    if(scope === 'selection' && !selectedObjectIds.length) throw new Error('请先选择要输出的画布对象');
    const rawIds = scope === 'selection' ? new Set(detailMediaCanvasExpandedObjectIds(selectedObjectIds)) : new Set(detailMediaCanvasRawObjectIds());
    return {
        scope,
        label:scope === 'selection' ? '当前选中' : '全部画布',
        items:detailMediaCanvasItems().filter(item => rawIds.has(item.id)),
        annotations:detailMediaCanvasAnnotations().filter(note => rawIds.has(note.id)),
        groups:scope === 'selection' ? selectedObjectIds.map(detailMediaCanvasGroup).filter(Boolean) : detailMediaCanvasGroups(),
        drawings:detailMediaCanvasDrawings().filter(drawing => scope !== 'selection' || rawIds.has(drawing.id) || (drawing.boundTo && rawIds.has(drawing.boundTo))),
    };
}

function detailMediaCanvasExportMetrics(content){
    let minX=Infinity,minY=Infinity,maxX=-Infinity,maxY=-Infinity;
    const includeBox = box => {
        if(!box) return;
        const x=Number(box.x||0),y=Number(box.y||0),width=Number(box.width||0),height=Number(box.height||0);
        minX=Math.min(minX,x); minY=Math.min(minY,y); maxX=Math.max(maxX,x+width); maxY=Math.max(maxY,y+height);
    };
    content.items.forEach(item => includeBox(detailViewerState.mediaCanvasLayout?.[item.id]));
    content.annotations.forEach(note => includeBox({x:note.x,y:note.y,width:note.width||280,height:note.height||120}));
    content.groups.forEach(group => includeBox(detailMediaCanvasGroupBox(group)));
    content.drawings.forEach(drawing => (drawing.points || []).forEach(point => {
        const radius=Math.max(2,Number(drawing.width||3));
        includeBox({x:Number(point.x||0)-radius,y:Number(point.y||0)-radius,width:radius*2,height:radius*2});
    }));
    if(!Number.isFinite(minX)){ minX=0; minY=0; maxX=1; maxY=1; }
    return {minX,minY,maxX,maxY,width:Math.max(1,maxX-minX),height:Math.max(1,maxY-minY)};
}

async function convertDetailMediaCanvasImageToPng(url){
    const response = await assetManagerApi.getMedia(url);
    if(!response.ok) throw new Error(`图片读取失败：${response.status}`);
    const sourceBlob = await response.blob();
    if(sourceBlob.type === 'image/png') return sourceBlob;
    const bitmap = typeof createImageBitmap === 'function' ? await createImageBitmap(sourceBlob) : await loadDetailMediaCanvasBitmap(url);
    if(!bitmap) throw new Error('图片解码失败');
    const sourceWidth = Number(bitmap.width || bitmap.naturalWidth || 1);
    const sourceHeight = Number(bitmap.height || bitmap.naturalHeight || 1);
    const scale = Math.min(1,8192/Math.max(sourceWidth,sourceHeight),Math.sqrt(48_000_000/Math.max(1,sourceWidth*sourceHeight)));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1,Math.round(sourceWidth*scale));
    canvas.height = Math.max(1,Math.round(sourceHeight*scale));
    const context = canvas.getContext('2d',{alpha:true});
    if(!context) throw new Error('当前浏览器无法转换剪贴板图片');
    context.drawImage(bitmap,0,0,canvas.width,canvas.height);
    bitmap.close?.();
    return new Promise((resolve,reject) => canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('PNG 转换失败')),'image/png'));
}

async function renderDetailMediaCanvasPng(scopeOverride=''){
    const content = detailMediaCanvasExportContent(scopeOverride);
    const metrics = detailMediaCanvasExportMetrics(content);
    const maxDimension = 8192;
    const maxPixels = 48_000_000;
    const outputScale = Math.min(1,maxDimension/Math.max(metrics.width,metrics.height),Math.sqrt(maxPixels/Math.max(1,metrics.width*metrics.height)));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1,Math.ceil(metrics.width*outputScale));
    canvas.height = Math.max(1,Math.ceil(metrics.height*outputScale));
    const context = canvas.getContext('2d',{alpha:true});
    if(!context) throw new Error('当前浏览器无法合成画布图片');
    context.setTransform(outputScale,0,0,outputScale,-metrics.minX*outputScale,-metrics.minY*outputScale);
    content.groups.forEach(group => {
        const box = detailMediaCanvasGroupBox(group);
        if(!box) return;
        context.fillStyle = group.color || '#173a5e';
        context.fillRect(box.x,box.y,box.width,box.height);
    });
    let skipped = 0;
    for(const item of content.items){
        const box = detailViewerState.mediaCanvasLayout?.[item.id];
        if(!box) continue;
        const type = detailViewerType(detailViewerState.source,item);
        if(type === 'workflow' || workflowSourceId(item)) { skipped += 1; continue; }
        const sourceUrl = type === 'video' ? assetPreviewUrl(detailViewerUrl(detailViewerState.source,item),2048,item) : detailViewerUrl(detailViewerState.source,item);
        try {
            const bitmap = await loadDetailMediaCanvasBitmap(sourceUrl);
            if(!bitmap) { skipped += 1; continue; }
            const sourceWidth = Number(bitmap.width || bitmap.naturalWidth || box.width);
            const sourceHeight = Number(bitmap.height || bitmap.naturalHeight || box.height);
            const ratio = Math.min(box.width/sourceWidth,box.height/sourceHeight);
            const width = sourceWidth*ratio, height = sourceHeight*ratio;
            context.drawImage(bitmap,box.x+(box.width-width)/2,box.y+(box.height-height)/2,width,height);
            bitmap.close?.();
        } catch(_) { skipped += 1; }
    }
    content.drawings.forEach(drawing => {
        const points = drawing.points || [];
        if(points.length < 2) return;
        context.beginPath(); context.moveTo(points[0].x,points[0].y);
        points.slice(1).forEach(point => context.lineTo(point.x,point.y));
        context.strokeStyle = drawing.color || signalFlowAccentColor(); context.lineWidth = Math.max(1,Number(drawing.width || 3));
        context.lineCap='round'; context.lineJoin='round'; context.stroke();
    });
    content.annotations.forEach(note => drawDetailMediaCanvasText(context,note));
    const blob = await new Promise((resolve,reject) => canvas.toBlob(value => value ? resolve(value) : reject(new Error('画布图片生成失败')),'image/png'));
    return {blob,scaled:outputScale<.999,skipped,scope:content.scope,label:content.label};
}

async function exportDetailMediaCanvas(){
    syncDetailReferenceTitleFromDom();
    closeDetailMediaCanvasContextMenu();
    const scope = detailViewerState.mediaCanvasExportScope === 'selection' ? 'selection' : 'all';
    detailMediaCanvasExportContent(scope);
    let handle = null;
    if(typeof window.showSaveFilePicker === 'function'){
        try { handle = await window.showSaveFilePicker({suggestedName:detailReferenceCanvasFilename(scope),types:[{description:'PNG 图片',accept:{'image/png':['.png']}}]}); }
        catch(err){ if(err?.name === 'AbortError') return; throw err; }
    }
    setStatus('正在合成参考画布图片…');
    const result = await renderDetailMediaCanvasPng(scope);
    if(handle){ const writable = await handle.createWritable(); await writable.write(result.blob); await writable.close(); }
    else {
        const href = URL.createObjectURL(result.blob); const link = document.createElement('a');
        link.href=href; link.download=detailReferenceCanvasFilename(scope); document.body.appendChild(link); link.click(); link.remove();
        setTimeout(() => URL.revokeObjectURL(href),1200);
    }
    setStatus(`${result.label}已导出${result.scaled ? '（超大画布已等比缩放）' : ''}${result.skipped ? `，${result.skipped} 项素材未能读取` : ''}`);
}

async function saveDetailMediaCanvasImage(){
    syncDetailReferenceTitleFromDom();
    closeDetailMediaCanvasContextMenu();
    const scope = detailViewerState.mediaCanvasExportScope === 'selection' ? 'selection' : 'all';
    detailMediaCanvasExportContent(scope);
    if(!window.confirm(`将把${scope === 'selection' ? '当前选中内容' : '全部参考画布'}合成为 PNG，保存后自动导入当前素材库。`)) return;
    const rootId = detailReferenceCurrentRootId();
    if(!rootId) throw new Error('当前素材库没有可写的存储来源，请先选择一个本地素材来源');
    setStatus('正在合成并保存到当前素材库…');
    const result = await renderDetailMediaCanvasPng(scope);
    const form = new FormData();
    form.append('file',new File([result.blob],detailReferenceCanvasFilename(scope),{type:'image/png'}));
    form.append('root_id',rootId);
    const board = assetBoardById(detailViewerState.originTab);
    const folder = board ? boardFolderSelection[board.id] || '' : '';
    if(folder && folder !== '__root__') form.append('folder',folder);
    const data = await apiJsonResponse(assetManagerApi.importRegistryAsset(form));
    const asset = normalizeRegistryAsset(data.asset || {});
    if(asset.id){
        const alreadyKnown = registryAssets.some(item => item.id === asset.id);
        setRegistryAssets([asset,...registryAssets.filter(item => item.id !== asset.id)]);
        if(!alreadyKnown && registryTotalKnown) setRegistryTotal(registryTotal + 1);
        detailViewerState.mediaCanvasLibrarySelectedId = asset.id;
        renderDetailViewer();
    }
    setStatus(`${result.label}已保存并导入当前素材库：${asset.name || detailReferenceCanvasFilename(scope)}${result.scaled ? '（已等比缩放）' : ''}`);
}

async function saveDetailReferenceCanvas(){
    const saveState = detailViewerState;
    const items = detailMediaCanvasItems();
    if(saveState.referenceCanvasSaving) return;
    syncDetailReferenceTitleFromDom();
    const existingId = saveState.referenceCanvasId || '';
    const actionLabel = existingId ? '更新参考画布' : '保存参考画布';
    const canvasTitle = saveState.referenceCanvasTitle || '未命名参考画布';
    if(!items.length && !existingId){
        const reason='参考画布中没有可保存的素材';
        const error=new Error(reason);
        const failureMessage=`${actionLabel}：${canvasTitle} 失败！`;
        setStatus(failureMessage);
        showAssetNotice(failureMessage,'error',8000);
        showAssetFailure(failureMessage,error);
        throw error;
    }
    saveState.referenceCanvasSaving = true;
    renderDetailViewer();
    try {
        const itemPayload = items.map(item => {
            const box = saveState.mediaCanvasLayout?.[item.id] || {};
            const natural = detailMediaCanvasNaturalSize(item);
            const assetId = detailMediaCanvasPersistId(item);
            const referenceKey = detailMediaCanvasPersistKey(item);
            const sourceUrl = String(item.assetUrl || item.asset_url || item.public_url || item.source_url || item.url || detailViewerUrl(saveState.source,item) || '').trim();
            return {
                id:referenceKey,
                node_id:item.node_id || '',
                reference_key:referenceKey,
                asset_id:assetId,
                sha256:String(item.assetSha256 || item.asset_sha256 || item.sha256 || ''),
                storage_root_id:String(item.assetStorageRootId || item.asset_storage_root_id || item.storage_root_id || ''),
                relative_path:String(item.assetRelativePath || item.asset_relative_path || item.relative_path || ''),
                name:String(item.name || '未命名素材').slice(0,500),
                media_kind:detailViewerType(saveState.source,item),
                source_url:sourceUrl,
                url:String(detailViewerUrl(saveState.source,item) || sourceUrl),
                x:Number(box.x || 0), y:Number(box.y || 0),
                w:Number(box.width || 0), h:Number(box.height || 0),
                natural_w:Number(item.natural_w || item.naturalWidth || item.metadata?.width || natural.width || 0),
                natural_h:Number(item.natural_h || item.naturalHeight || item.metadata?.height || natural.height || 0),
                reference_edit:item.reference_edit && detailViewerType(saveState.source,item) === 'image' ? item.reference_edit : null,
            };
        });
        const data = await apiJsonResponse(assetManagerApi.saveReferenceCanvas({
            canvas_id:existingId,
            title:saveState.referenceCanvasTitle,
            items:itemPayload,
            annotations:(saveState.mediaCanvasAnnotations || []).map(note => ({id:note.id,x:Number(note.x||0),y:Number(note.y||0),w:Number(note.width||280),h:Number(note.height||120),text:String(note.text||'').slice(0,2000),background_color:note.backgroundColor||'#202622',text_color:note.textColor||'#ffffff',font_size:Number(note.fontSize||15),padding:Number(note.padding||10)})),
            drawings:detailMediaCanvasDrawings().map(drawing => {
                const boundItem = items.find(value => value.id === drawing.boundTo);
                return {id:drawing.id,color:drawing.color||signalFlowAccentColor(),width:Number(drawing.width||3),bound_to:boundItem ? detailMediaCanvasPersistKey(boundItem) : '',standalone:Boolean(drawing.standalone || !boundItem),points:(drawing.points||[]).slice(0,5000).map(point => ({x:Number(point.x||0),y:Number(point.y||0)}))};
            }),
            groups:detailMediaCanvasGroups().map(group => ({
                id:group.id,
                member_ids:(group.memberIds || []).map(memberId => {
                    const memberItem = items.find(value => value.id === memberId);
                    return memberItem ? detailMediaCanvasPersistKey(memberItem) : memberId;
                }).filter(Boolean),
                color:group.color || '#173a5e',
                padding:Number(group.padding ?? 18),
                transparent:Boolean(group.transparent),
            })),
            viewport:{
                x:Number(saveState.mediaCanvasX || 0)*Number(saveState.mediaCanvasScale || 1),
                y:Number(saveState.mediaCanvasY || 0)*Number(saveState.mediaCanvasScale || 1),
                scale:Number(saveState.mediaCanvasScale || 1),
            },
        }));
        if(detailViewerState !== saveState) return data;
        const savedId = String(data.canvas?.canvas_id || data.canvas?.id || existingId || '').trim();
        if(!savedId) throw new Error('服务端没有返回参考画布 ID，保存结果无法确认');
        saveState.referenceCanvasId = savedId;
        const index = await apiJsonResponse(assetManagerApi.getCanvasAssets()).catch(() => null);
        if(detailViewerState !== saveState) return data;
        if(!index) throw new Error('画布已写入，但资产索引刷新失败；请刷新后检查参考画布分类');
        const canvases = Array.isArray(index.canvases) ? index.canvases : [];
        setCanvasAssetsData({
            categories:Array.isArray(index.categories) ? index.categories : [],
            canvases,
            items:Array.isArray(index.items) ? index.items : [],
        });
        const savedCanvas = canvases.find(canvas => String(canvas.canvas_id || canvas.id || '') === savedId);
        if(!savedCanvas || (savedCanvas.kind || 'classic') !== 'reference'){
            throw new Error('画布已写入，但未进入“参考画布”索引；请刷新后重试');
        }
        saveState.referenceCanvasId = savedId;
        setActiveCanvasAssetCategory('reference');
        setActiveCanvasAssetCanvasId(savedId);
        normalizeCanvasAssetState();
        const successMessage = `${actionLabel}：${canvasTitle} 成功！已保存为 .godmap`;
        setStatus(successMessage);
        showAssetNotice(successMessage,'success',8000);
        return data;
    } catch(err) {
        if(detailViewerState !== saveState) return null;
        const failureMessage = `${actionLabel}：${canvasTitle} 失败！`;
        setStatus(failureMessage);
        showAssetNotice(failureMessage,'error',8000);
        showAssetFailure(failureMessage,err);
        throw err;
    } finally {
        saveState.referenceCanvasSaving = false;
        if(detailViewerState === saveState) renderDetailViewer();
    }
}

export { detailMediaCanvasExportContent, detailMediaCanvasExportMetrics, convertDetailMediaCanvasImageToPng, renderDetailMediaCanvasPng, exportDetailMediaCanvas, saveDetailMediaCanvasImage, saveDetailReferenceCanvas };
