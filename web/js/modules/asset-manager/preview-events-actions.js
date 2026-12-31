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

import { beginDetailImageEditorInlineText, detailImageEditorHitText, openDetailImageEditor } from './preview-image-editor.js';
import { beginDetailImageEditorPointer, endDetailImageEditorPointer, moveDetailImageEditorPointer, updateDetailImageEditorProperty } from './preview-image-editor-render.js';
import { beginRegistryDetailPanelResize, endRegistryDetailPanelResize, updateRegistryDetailPanelResize } from './preview-inspector.js';
import { bindComfyDialogDocument } from './preview-comfy.js';
import { closeDetailVideoControlMenus, handleDetailVideoMediaEvent, handleDetailVideoRangeContextMenu, syncDetailVideoControls } from './preview-video.js';
import { closeDetailVideoStoryboardContextMenu, handleDetailVideoStoryboardAction, handleDetailVideoStoryboardContextMenu, handleDetailVideoStoryboardKeyboard } from './preview-video-storyboard-render.js';
import { detailTranscriptAt, detailTranscriptTime } from './preview-video-storyboard.js';
import { handleDetailImageMediaEvent } from './preview-image.js';
import { navigateDetailPreviewWheel } from './preview-lightbox.js';
import { scheduleDetailTextConsoleStats, setDetailTextZoom } from './preview-document-render.js';
import { setDetailVideoRatePreset } from './preview-video-render.js';
import { syncDetailTextGutter, updateDetailTextSearchCount } from './preview-document.js';
import { ASSET_DETAIL_MEDIA_LIBRARY_SIZE_KEY, detailImageEditorState, detailMediaCanvasColorSnapshot, detailMediaCanvasItems, detailMediaCanvasLibraryThumbSize, detailMediaCanvasPersistId, detailMediaCanvasSelectedIds, detailViewerState, detailViewerType, detailViewerVideo, detailViewerVideoItem, setDetailMediaCanvasColorSnapshot, setDetailMediaCanvasLibraryThumbSize, setStatus, thumbnailGeneratorState } from '../asset-manager.js';
import { applyDetailMediaCanvasAnnotationColor, beginDetailMediaCanvasAnnotationEdit, fitDetailMediaCanvasAnnotationToText, pushDetailMediaCanvasHistory } from './media-canvas-annotations.js';
import { addDetailMediaCanvasLibraryItem, detailMediaCanvasLibraryItems, loadDetailMediaCanvasLibraryRoot, refreshDetailMediaCanvasLibraryGrid } from './media-canvas-library.js';
import { closeDetailMediaSelectMenus } from './media-canvas-selection-render.js';
import { activateDetailMediaCanvasItem, beginDetailReferenceTitleEdit, cancelDetailReferenceTitleEdit, commitDetailReferenceTitleEdit } from './media-canvas-viewport-actions.js';
import { syncBoardCreateDraftFromDom } from './organize-folders-actions.js';
import { beginDetailMediaLibraryDrag } from './organize-libraries.js';
import { detailImageEditorCanvasPoint } from './canvas-bridge.js';
import { setDetailLutStrength, setDetailMediaNodeLutStrength } from './lut.js';
import { syncProjectDirectoryTemplateDraft } from './settings-templates.js';
import { updateThumbnailCacheExclusionHint } from './settings-thumbnails.js';
document.addEventListener('dblclick', event => {
    const referenceTitleDisplay = event.target.closest?.('[data-detail-reference-title-display]');
    if(referenceTitleDisplay){
        event.preventDefault(); event.stopPropagation();
        beginDetailReferenceTitleEdit();
        return;
    }
    const editorCanvas=event.target.closest?.('[data-image-editor-canvas]');
    if(detailImageEditorState && editorCanvas){
        event.preventDefault(); event.stopPropagation();
        const point=detailImageEditorCanvasPoint(event,editorCanvas);
        const layer=detailImageEditorHitText(point,editorCanvas.getContext('2d'));
        if(layer) beginDetailImageEditorInlineText(layer.id,false);
        return;
    }
    const pointTarget = Number.isFinite(event.clientX) && Number.isFinite(event.clientY)
        ? document.elementFromPoint(event.clientX,event.clientY)
        : null;
    const cinemaImage = event.target.closest?.('[data-detail-media-canvas-node]')
        || pointTarget?.closest?.('[data-detail-media-canvas-node]');
    const cinemaControl = event.target.closest?.('.asset-detail-media-minimap,[data-detail-media-resize],button,a,input,textarea,select,video,.asset-detail-video-controls')
        || pointTarget?.closest?.('.asset-detail-media-minimap,[data-detail-media-resize],button,a,input,textarea,select,video,.asset-detail-video-controls');
    if(cinemaImage && !cinemaControl && !cinemaImage.closest?.('.asset-detail-media-minimap')){
        const id = cinemaImage.dataset.detailMediaCanvasNode || '';
        const latest = detailViewerState.mediaCanvasLastGesture;
        const previous = detailViewerState.mediaCanvasPreviousGesture;
        const bothClicksWithoutMovement = latest?.id === id && latest.mode === 'move' && !latest.moved
            && previous?.id === id && previous.mode === 'move' && !previous.moved
            && Date.now()-Number(latest.at || 0) <= 1200;
        const item = detailMediaCanvasItems().find(value => value.id === id);
        if(bothClicksWithoutMovement && item && detailViewerType(detailViewerState.source,item) === 'image'){
            event.preventDefault(); event.stopPropagation();
            document.querySelectorAll('.asset-detail-viewer .is-moving,.asset-detail-viewer .is-resizing').forEach(node => node.classList.remove('is-moving','is-resizing'));
            detailViewerState.mediaCanvasLastGesture = null;
            detailViewerState.mediaCanvasPreviousGesture = null;
            openDetailImageEditor(item.id,{item}).catch(err => setStatus(err.message || '无法打开单图编辑模式'));
            return;
        }
    }
    const libraryItem = event.target.closest?.('[data-detail-media-library-item]');
    if(libraryItem){
        event.preventDefault(); event.stopPropagation();
        const id = libraryItem.dataset.detailMediaLibraryItem || '';
        const candidate = detailMediaCanvasLibraryItems().find(item => item.id === id);
        const persistId = String(candidate?.asset_id || candidate?.assetId || candidate?.id || '');
        const existing = detailMediaCanvasItems().find(item => detailMediaCanvasPersistId(item) === persistId);
        if(existing) activateDetailMediaCanvasItem(existing.id);
        else {
            const viewport = document.querySelector('[data-detail-media-canvas-viewport]');
            const rect = viewport?.getBoundingClientRect();
            if(rect) addDetailMediaCanvasLibraryItem(id,rect.left+rect.width/2,rect.top+rect.height/2);
        }
        return;
    }
    const annotation = event.target.closest?.('[data-detail-media-annotation-node]');
    if(!annotation || event.target.closest?.('[data-detail-media-resize]')) return;
    event.preventDefault(); event.stopPropagation();
    beginDetailMediaCanvasAnnotationEdit(annotation.dataset.detailMediaAnnotationNode || '');
});

document.addEventListener('wheel', navigateDetailPreviewWheel, {passive:false});

document.addEventListener('input', event => {
    const textZoomSlider = event.target?.closest?.('[data-detail-text-zoom-slider]');
    if(textZoomSlider){ setDetailTextZoom(textZoomSlider.value); return; }
    const textSearch = event.target?.closest?.('[data-detail-text-search]');
    if(textSearch){
        detailViewerState.textSearchQuery = String(textSearch.value || '');
        detailViewerState.textSearchIndex = 0;
        updateDetailTextSearchCount();
        const enabled = Boolean(detailViewerState.textEditing && detailViewerState.textSearchQuery);
        document.querySelectorAll('[data-detail-text-replace-one],[data-detail-text-replace-all]').forEach(button => { button.disabled = !enabled; });
        return;
    }
    const textReplace = event.target?.closest?.('[data-detail-text-replace]');
    if(textReplace){
        detailViewerState.textReplaceValue = String(textReplace.value || '');
        return;
    }
    const textEditor = event.target?.closest?.('[data-detail-text-editor]');
    if(textEditor){
        detailViewerState.textDraft = String(textEditor.value || '');
        syncDetailTextGutter(textEditor);
        updateDetailTextSearchCount();
        scheduleDetailTextConsoleStats();
        return;
    }
    const textVersionEditor = event.target?.closest?.('[data-detail-version-editor]');
    if(textVersionEditor){
        syncDetailTextGutter(textVersionEditor);
        return;
    }
    if(event.target?.id === 'thumbnailDirectory'){
        thumbnailGeneratorState.directory = String(event.target.value || '').trim();
        updateThumbnailCacheExclusionHint();
        return;
    }
    if(event.target?.id === 'boardCreateName' || event.target?.id === 'boardCreatePath'){
        syncBoardCreateDraftFromDom(event.target.id);
        return;
    }
    if(event.target?.closest?.('[data-project-directory-template-editor]')){
        syncProjectDirectoryTemplateDraft();
        return;
    }
    const detailVideoProgress = event.target?.closest?.('[data-detail-video-progress]');
    if(detailVideoProgress){
        const video = detailViewerVideo(detailVideoProgress.closest('[data-detail-video-controls]')?.dataset.detailVideoFor || '');
        if(video){ video.currentTime = Math.max(0,Math.min(Number(video.duration || detailVideoProgress.max || 0),Number(detailVideoProgress.value || 0))); syncDetailVideoControls(video); }
        return;
    }
    const detailVideoVolume = event.target?.closest?.('[data-detail-video-volume]');
    if(detailVideoVolume){
        const video = detailViewerVideo(detailVideoVolume.closest('[data-detail-video-controls]')?.dataset.detailVideoFor || '');
        if(video){ video.volume = Math.max(0,Math.min(1,Number(detailVideoVolume.value || 0))); if(video.volume > 0) video.muted = false; syncDetailVideoControls(video); }
        return;
    }
    const detailLutStrength = event.target?.closest?.('[data-detail-lut-strength]');
    if(detailLutStrength){
        setDetailLutStrength(detailLutStrength.value);
        return;
    }
    // 节点 LUT 浮窗里的强度滑杆。
    const mediaNodeLutStrength = event.target?.closest?.('[data-detail-media-node-lut-strength]');
    if(mediaNodeLutStrength){
        const targetId = mediaNodeLutStrength.closest('[data-detail-media-node-lut-panel]')?.dataset.detailMediaNodeLutPanel || '';
        if(targetId) setDetailMediaNodeLutStrength(targetId, mediaNodeLutStrength.value);
        return;
    }
    if(event.target?.matches?.('[data-detail-reference-title]')) detailViewerState.referenceCanvasTitle = String(event.target.value || '').slice(0, 80);
    const annotation = event.target?.closest?.('[data-detail-media-annotation]');
    if(annotation){
        const note = (detailViewerState.mediaCanvasAnnotations || []).find(value => value.id === annotation.dataset.detailMediaAnnotation);
        if(note){
            note.text = String(annotation.value || '').slice(0,2000);
            fitDetailMediaCanvasAnnotationToText(note,annotation.closest('[data-detail-media-annotation-node]'));
        }
    }
    const librarySize = event.target?.closest?.('[data-detail-media-library-size]');
    if(librarySize){
        setDetailMediaCanvasLibraryThumbSize(Math.max(96,Math.min(220,Number(librarySize.value || 156))));
        document.querySelector('.asset-detail-media-library')?.style.setProperty('--media-library-thumb-size',`${detailMediaCanvasLibraryThumbSize}px`);
        const output = document.querySelector('[data-detail-media-library-size-output]');
        if(output) output.textContent = `${detailMediaCanvasLibraryThumbSize}px`;
        try { localStorage.setItem(ASSET_DETAIL_MEDIA_LIBRARY_SIZE_KEY,String(detailMediaCanvasLibraryThumbSize)); } catch(_) {}
    }
    const librarySearch = event.target?.closest?.('[data-detail-media-library-search]');
    if(librarySearch){
        detailViewerState.mediaCanvasLibraryQuery = String(librarySearch.value || '').slice(0,160);
        refreshDetailMediaCanvasLibraryGrid();
    }
    const annotationColor = event.target?.closest?.('[data-detail-annotation-color]');
    if(annotationColor) applyDetailMediaCanvasAnnotationColor(annotationColor.dataset.detailAnnotationColor || '',annotationColor.value || '#ffffff');
});

document.addEventListener('change', event => {
    if(event.target?.closest?.('[data-project-directory-template-editor]')){
        syncProjectDirectoryTemplateDraft();
        return;
    }
    if(event.target?.matches?.('[data-detail-media-library-scope]')){
        detailViewerState.mediaCanvasLibraryScope = event.target.value || 'all';
        refreshDetailMediaCanvasLibraryGrid();
        return;
    }
    if(event.target?.matches?.('[data-detail-media-library-library]')){
        detailViewerState.mediaCanvasLibraryStorageRootId = event.target.value || 'all';
        detailViewerState.mediaCanvasLibraryScope = 'all';
        const scope = document.querySelector('[data-detail-media-library-scope]');
        if(scope) scope.value = 'all';
        refreshDetailMediaCanvasLibraryGrid();
        loadDetailMediaCanvasLibraryRoot(detailViewerState.mediaCanvasLibraryStorageRootId);
        return;
    }
    if(event.target?.matches?.('[data-detail-media-library-sort]')){
        detailViewerState.mediaCanvasLibrarySort = ['newest','oldest','name','size_desc'].includes(event.target.value) ? event.target.value : 'newest';
        refreshDetailMediaCanvasLibraryGrid();
        return;
    }
    if(event.target?.matches?.('[data-detail-media-export-scope]')){
        detailViewerState.mediaCanvasExportScope = event.target.value === 'selection' ? 'selection' : 'all';
        document.querySelectorAll('[data-detail-media-export-scope]').forEach(select => { select.value = detailViewerState.mediaCanvasExportScope; });
        const helper = document.querySelector('.asset-detail-media-export-tools > small');
        if(helper) helper.textContent = detailViewerState.mediaCanvasExportScope === 'selection' ? (detailMediaCanvasSelectedIds().size ? `输出已选 ${detailMediaCanvasSelectedIds().size} 项` : '请先选择对象') : '输出全部画布';
        return;
    }
    if(event.target?.matches?.('[data-detail-media-normalize-basis]')){
        detailViewerState.mediaCanvasNormalizeBasis = ['first','average','last'].includes(event.target.value) ? event.target.value : 'first';
        document.querySelectorAll('[data-detail-media-normalize-basis]').forEach(select => { select.value = detailViewerState.mediaCanvasNormalizeBasis; });
        setStatus(`规格化基准已切换为${detailViewerState.mediaCanvasNormalizeBasis === 'average' ? '平均值' : detailViewerState.mediaCanvasNormalizeBasis === 'last' ? '最后一个' : '第一个'}`);
        return;
    }
    if(!event.target?.matches?.('[data-detail-annotation-color]')) return;
    if(detailMediaCanvasColorSnapshot) pushDetailMediaCanvasHistory(detailMediaCanvasColorSnapshot);
    setDetailMediaCanvasColorSnapshot(null);
});

document.addEventListener('focusout', event => {
    if(detailViewerState.referenceCanvasTitleEditing && event.target?.matches?.('[data-detail-reference-title]')){
        requestAnimationFrame(() => {
            if(!detailViewerState.referenceCanvasTitleEditing) return;
            if(document.activeElement?.matches?.('[data-detail-reference-title]')) return;
            commitDetailReferenceTitleEdit(true);
        });
    }
});

document.addEventListener('keydown', event => {
    if(!detailViewerState.open) return;
    if(event.key === 'Escape'){
        const openVideoMenu=[...document.querySelectorAll('[data-detail-video-menu-root]')].find(wrapper => {
            const menu=wrapper.querySelector('.asset-detail-video-rate-menu,.asset-detail-video-export-root-menu');
            return menu && !menu.hasAttribute('hidden');
        });
        if(openVideoMenu){
            event.preventDefault();
            event.stopImmediatePropagation();
            const trigger=openVideoMenu.querySelector('[data-detail-video-action="toggle-rate-menu"],[data-detail-video-action="toggle-export-root-menu"]');
            closeDetailVideoControlMenus();
            trigger?.focus?.({preventScroll:true});
            return;
        }
        const openCapsule = [...document.querySelectorAll('[data-detail-media-select-capsule="basis"]'), ...document.querySelectorAll('[data-detail-media-select-capsule="scope"]')].find(el => el.classList.contains('is-open'));
        if(openCapsule){
            event.preventDefault();
            event.stopImmediatePropagation();
            const trigger = openCapsule.querySelector('[data-detail-media-select-trigger]');
            closeDetailMediaSelectMenus();
            trigger?.focus?.({preventScroll:true});
            return;
        }
    }
    const presetRates={'1':.5,'2':1,'3':1.5,'4':2};
    if(Object.hasOwn(presetRates,String(event.key || '')) && !event.repeat && !event.ctrlKey && !event.metaKey && !event.altKey && !event.isComposing && !event.target?.closest?.('input,textarea,select,[contenteditable="true"]')){
        const videoId=String(detailViewerState.mediaCanvasActiveId || '');
        const controls=[...document.querySelectorAll('.asset-detail-viewer [data-detail-video-controls]')].find(element => String(element.dataset.detailVideoFor || '') === videoId);
        if(videoId && controls){
            event.preventDefault();
            event.stopImmediatePropagation();
            setDetailVideoRatePreset(presetRates[String(event.key)],videoId);
            closeDetailVideoControlMenus(controls);
            return;
        }
    }
    if(String(event.key || '').toLowerCase() === 'q' && !event.repeat && !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey && !event.isComposing && !event.target?.closest?.('input,textarea,select,[contenteditable="true"]')){
        const videoId=String(detailViewerState.mediaCanvasActiveId || '');
        const controls=[...document.querySelectorAll('.asset-detail-viewer [data-detail-video-controls]')].find(element => String(element.dataset.detailVideoFor || '') === videoId);
        const video=videoId && controls ? detailViewerVideo(videoId) : null;
        if(video){
            event.preventDefault();
            event.stopImmediatePropagation();
            video.muted=!video.muted;
            syncDetailVideoControls(video);
            closeDetailVideoControlMenus(controls);
            return;
        }
    }
    if(!detailViewerState.referenceCanvasTitleEditing) return;
    if(!event.target?.matches?.('[data-detail-reference-title]')) return;
    if(event.key === 'Escape'){
        event.preventDefault();
        event.stopImmediatePropagation();
        cancelDetailReferenceTitleEdit();
        return;
    }
    if(event.key === 'Enter'){
        event.preventDefault();
        event.stopImmediatePropagation();
        commitDetailReferenceTitleEdit(true);
    }
}, true);

document.addEventListener('dragstart', beginDetailMediaLibraryDrag);

['loadedmetadata','durationchange','timeupdate','play','pause','ended','error','volumechange','ratechange'].forEach(type => document.addEventListener(type,handleDetailVideoMediaEvent,true));

['load','error'].forEach(type => document.addEventListener(type,handleDetailImageMediaEvent,true));

document.addEventListener('input', updateDetailImageEditorProperty);

document.addEventListener('change', updateDetailImageEditorProperty);

document.addEventListener('pointerdown', beginDetailImageEditorPointer, true);

document.addEventListener('pointermove', moveDetailImageEditorPointer);

document.addEventListener('pointerup', endDetailImageEditorPointer);

document.addEventListener('pointercancel', endDetailImageEditorPointer);

document.addEventListener('pointerdown', beginRegistryDetailPanelResize);

document.addEventListener('pointermove', updateRegistryDetailPanelResize);

document.addEventListener('pointerup', endRegistryDetailPanelResize);

document.addEventListener('pointercancel', endRegistryDetailPanelResize);

bindComfyDialogDocument(document, window);

document.addEventListener('pointermove', event => {
    const progress = event.target?.closest?.('[data-detail-video-progress]');
    if(!progress) return;
    const controls = progress.closest('[data-detail-video-controls]');
    const item = detailViewerVideoItem(controls?.dataset?.detailVideoFor || '');
    const rect = progress.getBoundingClientRect();
    if(!rect.width) return;
    const ratio = Math.max(0,Math.min(1,(event.clientX-rect.left)/rect.width));
    const seconds = ratio*Math.max(0,Number(progress.max || 0));
    const transcript = detailTranscriptAt(item,seconds);
    progress.title = transcript
        ? `[台词] ${detailTranscriptTime(transcript.start)}–${detailTranscriptTime(transcript.end)} ${transcript.text}`
        : `定位 ${detailTranscriptTime(seconds)}`;
});

document.addEventListener('contextmenu', handleDetailVideoStoryboardContextMenu, true);

document.addEventListener('contextmenu', handleDetailVideoRangeContextMenu, true);

document.addEventListener('keydown', handleDetailVideoStoryboardKeyboard, true);

document.addEventListener('click', event => {
    const action = event.target?.closest?.('[data-video-storyboard-action]');
    if(action){
        const overlay = action.closest?.('[data-video-storyboard-overlay]');
        if(overlay) handleDetailVideoStoryboardAction(action.dataset.videoStoryboardAction || '', overlay);
        return;
    }
    const menu = document.querySelector('[data-video-storyboard-context-menu]');
    if(menu && !event.target?.closest?.('[data-video-storyboard-context-menu]')) closeDetailVideoStoryboardContextMenu();
});
