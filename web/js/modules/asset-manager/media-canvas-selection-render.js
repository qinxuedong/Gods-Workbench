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

import { DETAIL_MEDIA_SELECT_META } from './media-canvas-state.js';
import { detailMediaCanvasAnnotation, pushDetailMediaCanvasHistory } from './media-canvas-annotations.js';
import { refreshDetailMediaCanvasSidebarDetail } from './media-canvas-library.js';
import { setDetailMediaCanvasSelection } from './media-canvas-selection.js';
import { syncDetailReferenceTitleFromDom } from './media-canvas-viewport-render.js';
import { detailMediaCanvasAnnotations, detailMediaCanvasDrawings, detailMediaCanvasExpandedObjectIds, detailMediaCanvasGroups, detailMediaCanvasItems, detailMediaCanvasSelectedIds, detailMediaCanvasSelectionObjectId, detailMediaCanvasSelectionOrder, detailViewerState, escapeAttr, escapeHtml, loadDetailImageVersions, setStatus } from '../asset-manager.js';
import { loadDetailViewerFileInfo, renderDetailViewer } from './preview-inspector-render.js';
import { detailViewerSyncSelection } from './preview-inspector.js';
function deleteDetailMediaCanvasSelection(){
    const selectedIds = detailMediaCanvasSelectionOrder();
    const rawIds = new Set(detailMediaCanvasExpandedObjectIds(selectedIds));
    const mediaIds = detailMediaCanvasItems().map(item => item.id).filter(id => rawIds.has(id));
    const noteIds = detailMediaCanvasAnnotations().map(note => note.id).filter(id => rawIds.has(id));
    const drawingIds = detailMediaCanvasDrawings().filter(drawing => rawIds.has(drawing.id) || (drawing.boundTo && rawIds.has(drawing.boundTo))).map(drawing => drawing.id);
    if(!mediaIds.length && !noteIds.length && !drawingIds.length) return;
    detailViewerState.cancelImageVersionSwitch?.({refresh:false});
    syncDetailReferenceTitleFromDom();
    pushDetailMediaCanvasHistory();
    const previousActiveId = detailViewerState.mediaCanvasActiveId;
    const nextItems = detailMediaCanvasItems().filter(value => !rawIds.has(value.id));
    detailViewerState.mediaCanvasItems = nextItems;
    detailViewerState.mediaCanvasAnnotations = detailMediaCanvasAnnotations().filter(note => !rawIds.has(note.id));
    detailViewerState.mediaCanvasDrawings = detailMediaCanvasDrawings().filter(drawing => !drawingIds.includes(drawing.id));
    rawIds.forEach(id => { delete detailViewerState.mediaCanvasLayout?.[id]; });
    detailViewerState.mediaCanvasGroups = detailMediaCanvasGroups().map(group => ({...group,memberIds:(group.memberIds || []).filter(id => !rawIds.has(id))})).filter(group => group.memberIds.length > 1);
    detailViewerState.mediaCanvasEditingAnnotationId = '';
    const next = nextItems[0];
    setDetailMediaCanvasSelection(next ? [detailMediaCanvasSelectionObjectId(next.id)] : [],next?.id || '');
    if(mediaIds.includes(previousActiveId)){
        detailViewerState.mediaCanvasActiveId = next?.id || '';
        if(next){
            detailViewerState.id = next.id;
            const nextIndex = detailViewerState.items.findIndex(value => value.id === next.id);
            if(nextIndex >= 0) detailViewerState.index = nextIndex;
            detailViewerSyncSelection(detailViewerState.source,next);
        }
    }
    detailViewerState.mediaCanvasFitted = false;
    renderDetailViewer();
    const nextActive=nextItems.find(item=>item.id===detailViewerState.mediaCanvasActiveId) || next;
    if(nextActive) {
        loadDetailViewerFileInfo();
        loadDetailImageVersions(nextActive,true).catch(error=>setStatus(error.message || '图片版本刷新失败'));
    } else loadDetailImageVersions(null,true);
    refreshDetailMediaCanvasSidebarDetail();
    setStatus(`已从当前画布移除 ${mediaIds.length+noteIds.length+drawingIds.length} 个对象，素材库原文件不受影响`);
}

function renderDetailMediaSelectCapsule(kind, currentValue, placement='toolbar'){
    const meta = DETAIL_MEDIA_SELECT_META[kind] || DETAIL_MEDIA_SELECT_META.basis;
    const currentOpt = meta.options.find(opt => opt.value === currentValue) || meta.options[0];
    const dataHook = kind === 'basis' ? 'data-detail-media-normalize-basis' : 'data-detail-media-export-scope';
    return `<label class="hw-btn registry-toolbar-select asset-detail-media-select-capsule" data-detail-media-select-capsule="${escapeAttr(kind)}" data-detail-media-select-placement="${escapeAttr(placement)}" title="${escapeAttr(meta.title)}"><span>${escapeHtml(meta.label)}</span><button class="registry-select-trigger" type="button" data-detail-media-select-trigger="${escapeAttr(kind)}" ${dataHook}="${escapeAttr(currentOpt.value)}" aria-haspopup="listbox" aria-expanded="false" aria-label="${escapeAttr(meta.label)}：${escapeAttr(currentOpt.label)}">${escapeHtml(currentOpt.label)}</button><div class="registry-select-menu" role="listbox" aria-label="${escapeAttr(meta.label)}" hidden>${meta.options.map(opt => `<button class="registry-select-option${opt.value === currentOpt.value ? ' is-selected' : ''}" type="button" role="option" data-detail-media-select-kind="${escapeAttr(kind)}" data-detail-media-select-option="${escapeAttr(opt.value)}" aria-selected="${opt.value === currentOpt.value}">${escapeHtml(opt.label)}</button>`).join('')}</div></label>`;
}

function closeDetailMediaSelectMenus(){
    [...document.querySelectorAll('[data-detail-media-select-capsule="basis"]'), ...document.querySelectorAll('[data-detail-media-select-capsule="scope"]')].forEach(capsule => {
        if(!capsule.classList.contains('is-open')) return;
        capsule.classList.remove('is-open');
        capsule.querySelector('[data-detail-media-select-trigger]')?.setAttribute('aria-expanded', 'false');
        const menu = capsule.querySelector('.registry-select-menu');
        if(menu){
            menu.hidden = true;
            menu.style.position = '';
            menu.style.left = '';
            menu.style.top = '';
            menu.style.minWidth = '';
        }
    });
}

function toggleDetailMediaSelectMenu(trigger){
    const capsule = trigger?.closest?.('[data-detail-media-select-capsule]');
    if(!capsule) return;
    const willOpen = !capsule.classList.contains('is-open');
    closeDetailMediaSelectMenus();
    if(!willOpen) return;
    capsule.classList.add('is-open');
    trigger.setAttribute('aria-expanded', 'true');
    const menu = capsule.querySelector('.registry-select-menu');
    if(menu){
        menu.hidden = false;
        const rect = capsule.getBoundingClientRect?.();
        if(rect && (rect.width > 0 || rect.height > 0)){
            menu.style.position = 'fixed';
            menu.style.left = `${Math.max(8, Math.round(rect.left))}px`;
            menu.style.top = `${Math.round(rect.bottom + 6)}px`;
            menu.style.minWidth = `${Math.round(rect.width)}px`;
        }
    }
}

function applyDetailMediaSelectValue(kind, value){
    closeDetailMediaSelectMenus();
    const meta = DETAIL_MEDIA_SELECT_META[kind];
    if(!meta) return;
    const option = meta.options.find(opt => opt.value === value) || meta.options[0];
    if(kind === 'basis'){
        detailViewerState.mediaCanvasNormalizeBasis = option.value;
        setStatus(`规格化基准已切换为${option.value === 'average' ? '平均值' : option.value === 'last' ? '最后一个' : '第一个'}`);
    } else if(kind === 'scope'){
        detailViewerState.mediaCanvasExportScope = option.value === 'selection' ? 'selection' : 'all';
        const helper = document.querySelector('.asset-detail-media-export-tools > small');
        const selectedCount = detailMediaCanvasSelectedIds().size;
        if(helper) helper.textContent = detailViewerState.mediaCanvasExportScope === 'selection' ? (selectedCount ? `输出已选 ${selectedCount} 项` : '请先选择对象') : '输出全部画布';
    }
    const dataHook = kind === 'basis' ? 'data-detail-media-normalize-basis' : 'data-detail-media-export-scope';
    document.querySelectorAll(`[data-detail-media-select-capsule="${kind}"]`).forEach(capsule => {
        const trigger = capsule.querySelector('[data-detail-media-select-trigger]');
        if(trigger){
            trigger.textContent = option.label;
            trigger.setAttribute(dataHook, option.value);
            trigger.setAttribute('aria-label', `${meta.label}：${option.label}`);
        }
        capsule.querySelectorAll('[data-detail-media-select-option]').forEach(btn => {
            const isSel = btn.dataset.detailMediaSelectOption === option.value;
            btn.classList.toggle('is-selected', isSel);
            btn.setAttribute('aria-selected', String(isSel));
        });
    });
}

function detailMediaCanvasSelectedAnnotation(){
    const selectedIds = detailMediaCanvasSelectedIds();
    const selectedNote = [...selectedIds].map(detailMediaCanvasAnnotation).find(Boolean);
    if(selectedNote) return selectedNote;
    if(detailViewerState.mediaCanvasEditingAnnotationId){
        return detailMediaCanvasAnnotation(detailViewerState.mediaCanvasEditingAnnotationId) || null;
    }
    return null;
}

export { deleteDetailMediaCanvasSelection, renderDetailMediaSelectCapsule, closeDetailMediaSelectMenus, toggleDetailMediaSelectMenu, applyDetailMediaSelectValue, detailMediaCanvasSelectedAnnotation };
