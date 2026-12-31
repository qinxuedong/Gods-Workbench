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

import { activateDetailVideoStoryboard } from './preview-video-storyboard-render.js';
import { adjustDetailPreviewZoom, applyDetailMarkdownFormat, copyDetailText, invalidateDetailTextRequests, replaceDetailTextMatches, setDetailTextZoom } from './preview-document-render.js';
import { cancelDetailTextEdit, cancelDetailTextVersionEdit, deleteDetailTextVersion, detailTextTextarea, exportDetailOfficePdf, loadDetailTextVersions, loadDetailViewerText, navigateDetailFontPreviewToId, restoreDetailTextVersion, returnToCurrentDetailText, selectDetailTextSearchMatch, selectDetailTextVersion, startDetailTextEdit, startDetailTextVersionEdit, toggleDetailFontPanel } from './preview-document.js';
import { closeDetailVideoControlMenus, handleDetailVideoControl } from './preview-video.js';
import { closeDetailVideoSegmentsPopover, copyVideoDescription, markCurrentDetailVideoSegment, seekVideoDescriptionMarker, startVideoDescriptionJob } from './preview-video-render.js';
import { closeDetailVideoStoryboard } from './preview-video-storyboard.js';
import { deleteDetailImageVersion, editDetailImageVersion, selectDetailImageVersionFromSwitcher } from './preview-image.js';
import { enterCurrentDetailEditableContent, openDetailOfficeAsset, returnFromDetailViewer, revealDetailViewerFile } from './preview-inspector-actions.js';
import { handleDetailImageEditorClick } from './preview-image-editor-render.js';
import { handleDetailVideoSegmentJump, releaseDetailVideoPointerFocus } from './preview-video-actions.js';
import { navigateDetailPreview, navigateDetailPreviewToId, openRegistryAssetFullscreenViewer } from './preview-lightbox.js';
import { openRegistryRelatedAsset, removeRegistryAssetRelation } from './preview-inspector.js';
import { renderDetailImageEditor } from './preview-image-editor.js';
import { renderDetailViewer, toggleDetailInspector } from './preview-inspector-render.js';
import { ASSET_DETAIL_INSPECTOR_COLLAPSED_KEY, closeDetailPreview, closeRegistrySelectMenus, closeRegistryStructureMenu, closeRegistryVersionStructureRemoveDialog, confirmRegistryVersionStructureRemoval, detailImageEditorState, detailMediaCanvasCoverflowVisible, detailMediaCanvasItems, detailMediaCanvasMinimapVisible, detailMediaLutSplitDragEndedAt, detailViewerInspectorCollapsed, detailViewerItem, detailViewerState, detailViewerType, handleClick, handleDetailCopyButtonClick, openRegistryStructureRemoveDialog, parseRegistryTagNames, registryStructureMenu, runRegistryStructureAction, seekDetailVideoTo, setDetailViewerInspectorCollapsed, setRegistryTagEditorAssetId, setStatus, showAssetFailure } from '../asset-manager.js';
import { finishDetailMediaCanvasAnnotationEdit, handleDetailMediaCanvasContextAction } from './media-canvas-annotations.js';
import { saveDetailReferenceCanvas } from './media-canvas-export.js';
import { selectDetailMediaCanvasLibraryItem, setDetailMediaCanvasSidebarView, toggleDetailMediaCanvasLibrary } from './media-canvas-library.js';
import { applyDetailMediaSelectValue, closeDetailMediaSelectMenus, deleteDetailMediaCanvasSelection, toggleDetailMediaSelectMenu } from './media-canvas-selection-render.js';
import { addSelectedAssetsToDetailMediaCanvas, closeDetailMediaCanvasContextMenu, selectDetailMediaCanvasItem } from './media-canvas-selection.js';
import { activateDetailMediaCanvasItem } from './media-canvas-viewport-actions.js';
import { adjustDetailMediaCanvasZoom, setDetailMediaCanvasMinimapVisible } from './media-canvas-viewport-render.js';
import { initialDetailMediaCanvasLayout } from './media-canvas-viewport.js';
import { addRegistryAssetTags, deleteRegistryAssetTag } from './tags.js';
import { chooseRegistryRecyclerSetup, closeRegistryRecycleBin, closeRegistryRecycleDialog, closeRegistryRecyclerSetupDialog, confirmRegistryRecycle, loadRegistryRecycleBin, restoreRegistryRecycleEntry } from './recycle.js';
import { clearDetailMediaNodeLut, closeDetailMediaNodeLutPanel, handleDetailMediaLutMenuClick, navigateDetailLutToId, refreshDetailMediaLutEntryDom, saveDetailMediaNodeLutVersion, setDetailLutCompare, setDetailMediaNodeLut, setDetailMediaNodeLutCompare, toggleDetailMediaNodeLutPanel } from './lut.js';
import { downloadRegistryPdf } from './organize-batch-ops.js';
import { closeBoardSourceModal } from './organize-boards-render.js';
import { closeBoardEditModal, closeCustomBoardFolderCreateModal, handleAssetOrganizeOverlayClick } from './organize-dialogs.js';
import { closeBoardCreatePathBrowser } from './organize-folders-actions.js';
import { closeCreateLibraryModal } from './organize-libraries-render.js';
import { toggleDetailFontLibrary } from './organize-libraries.js';
import { closeStorageSettings } from './settings-directory-browser.js';
import { saveDetailViewerName } from './settings-preferences.js';
import { saveDetailTextVersionEdit } from './settings-roots-render.js';
import { saveDetailTextEdit } from './preview-document.js';
import { closeThumbnailGenerator } from './settings-thumbnails-render.js';
import { handleProvenanceNodeClick } from './provenance.js';
import { setDetailMediaCanvasCoverflowVisible } from './coverflow-bridge.js';

document.addEventListener('click', event => {
    releaseDetailVideoPointerFocus(event);
    // 收集箱媒体预览浮层打开时，页面点击委托整体短路（GW-UI-FW-01：
    // 禁止穿透误触发底层元素）；浮层自身的关闭由其内部监听处理。
    if(document.querySelector('.inbox-media-preview')) return;
    if(!event.target.closest?.('.registry-toolbar-select')) closeRegistrySelectMenus();
    if(!event.target.closest?.('[data-detail-video-menu-root]')) closeDetailVideoControlMenus();
    // 「套用 LUT」是下拉菜单，点别处就收起。菜单挂在 body 上的
    // `[data-detail-media-lut-layer]` 里，点菜单自身不算「点别处」。
    if(detailViewerState.mediaLutMenu?.open
        && !event.target.closest?.('.asset-detail-media-lut-entry')
        && !event.target.closest?.('[data-detail-media-lut-layer]')){
        detailViewerState.mediaLutMenu = {open:false, step:'asset', assetId:''};
        refreshDetailMediaLutEntryDom();
    }
    const structureCreate = event.target.closest?.('[data-registry-structure-create]');
    if(structureCreate){
        const type = structureCreate.dataset.registryStructureCreate || '';
        const ids = registryStructureMenu?.assetIds || [];
        closeRegistryStructureMenu();
        runRegistryStructureAction(type, ids).catch(err => setStatus(err.message || '结构创建失败'));
        return;
    }
    const structureRelease = event.target.closest?.('[data-registry-structure-release]');
    if(structureRelease){
        // 右键菜单的解除入口：菜单挂在 body 上，根级点击处理不会命中，这里独占处理。
        const type = structureRelease.dataset.registryStructureRelease || '';
        const ids = registryStructureMenu?.assetIds || [];
        closeRegistryStructureMenu();
        runRegistryStructureAction(`release-${type}`, ids).catch(err => setStatus(err.message || '结构解除失败'));
        return;
    }
    if(event.target.closest?.('[data-registry-structure-remove-dialog-close]')){
        closeRegistryVersionStructureRemoveDialog();
        return;
    }
    if(event.target.closest?.('[data-registry-structure-remove-confirm]')){
        confirmRegistryVersionStructureRemoval().catch(err => setStatus(err.message || '解除版本结构失败'));
        return;
    }
    const structureRemove = event.target.closest?.('[data-registry-structure-remove]');
    if(structureRemove){
        openRegistryStructureRemoveDialog(structureRemove.dataset.registryStructureRemove || '', structureRemove);
        return;
    }
    if(event.target.closest?.('[data-asset-notice-close]')){ event.target.closest('[data-asset-notice]')?.remove(); return; }
    if(event.target.closest?.('[data-asset-error-close]') || (event.target.matches?.('[data-asset-error-dialog]'))){ document.querySelector('[data-asset-error-dialog]')?.remove(); return; }
    const videoDescriptionRun = event.target.closest?.('[data-video-description-run]');
    if(videoDescriptionRun){ void startVideoDescriptionJob(videoDescriptionRun); return; }
    const videoDescriptionCopy = event.target.closest?.('[data-video-description-copy]');
    if(videoDescriptionCopy){ void copyVideoDescription(videoDescriptionCopy); return; }
    const videoDescriptionMarker = event.target.closest?.('[data-video-description-marker]');
    if(videoDescriptionMarker){ seekVideoDescriptionMarker(videoDescriptionMarker); return; }
    if(event.target.closest?.('[data-video-storyboard-close]') || event.target.matches?.('[data-video-storyboard-overlay]')){ closeDetailVideoStoryboard(); return; }
    const storyboardOpen = event.target.closest?.('[data-detail-video-storyboard-open]');
    if(storyboardOpen){ void activateDetailVideoStoryboard(storyboardOpen); return; }
    if(event.target?.classList?.contains('storage-settings-overlay')){
        const overlayId = event.target.id || '';
        if(overlayId === 'storageSettingsOverlay') closeStorageSettings();
        else if(overlayId === 'boardCreateOverlay') closeCreateLibraryModal();
        else if(overlayId === 'boardCreatePathPickerOverlay') closeBoardCreatePathBrowser();
        else if(overlayId === 'boardSourceOverlay') closeBoardSourceModal();
        else if(overlayId === 'boardEditOverlay') closeBoardEditModal();
        else if(overlayId === 'boardFolderCreateOverlay') closeCustomBoardFolderCreateModal();
        else if(overlayId === 'thumbnailGeneratorOverlay') closeThumbnailGenerator();
        else if(overlayId === 'registryRecycleOverlay') closeRegistryRecycleDialog();
        else if(overlayId === 'registryRecycleBinOverlay') closeRegistryRecycleBin();
        else if(overlayId === 'registryStructureRemoveOverlay') closeRegistryVersionStructureRemoveDialog();
        return;
    }
    if(event.target.closest?.('[data-image-editor-overlay]')){
        handleDetailImageEditorClick(event).catch(err => { setStatus(err.message || '单图编辑操作失败'); if(detailImageEditorState){ detailImageEditorState.saving=false; renderDetailImageEditor(); } });
        return;
    }
    const canvasImageVersionSwitch=event.target.closest?.('[data-detail-canvas-image-version-select]');
    if(canvasImageVersionSwitch){ selectDetailImageVersionFromSwitcher(canvasImageVersionSwitch.dataset.detailCanvasImageVersionSelect || ''); return; }
    const imageVersionEdit=event.target.closest?.('[data-detail-image-version-edit]');
    if(imageVersionEdit){ editDetailImageVersion(imageVersionEdit.dataset.detailImageVersionEdit || '').catch(err=>setStatus(err.message||'图片版本编辑失败')); return; }

    const imageVersionDelete=event.target.closest?.('[data-detail-image-version-delete]');
    if(imageVersionDelete){ deleteDetailImageVersion(imageVersionDelete.dataset.detailImageVersionDelete || '').catch(err=>{ setStatus(err.message||'图片版本删除失败'); showAssetFailure('图片版本删除失败',err); }); return; }
    if(detailViewerState.mediaCanvasContextMenu && !event.target.closest?.('[data-detail-media-context-menu]')) closeDetailMediaCanvasContextMenu();
    if(event.target.closest?.('[data-registry-recycle-bin-close]')){ closeRegistryRecycleBin(); return; }
    if(event.target.closest?.('[data-registry-recycle-bin-reload]')){ loadRegistryRecycleBin(); return; }
    if(event.target.closest?.('[data-registry-recycler-setup-close]')){ closeRegistryRecyclerSetupDialog(); return; }
    if(event.target.closest?.('[data-registry-recycler-setup-default]')){ chooseRegistryRecyclerSetup('default').catch(err => setStatus(err.message || '回收目录设置失败')); return; }
    if(event.target.closest?.('[data-registry-recycler-setup-custom]')){ chooseRegistryRecyclerSetup('custom').catch(err => setStatus(err.message || '回收目录设置失败')); return; }
    const recycleRestore = event.target.closest?.('[data-registry-recycle-restore]');
    if(recycleRestore){ restoreRegistryRecycleEntry(recycleRestore.dataset.registryRecycleRestore || ''); return; }
    if(event.target.closest?.('[data-registry-recycle-close]')){ closeRegistryRecycleDialog(); return; }
    if(event.target.closest?.('[data-registry-recycle-confirm]')){
        confirmRegistryRecycle().catch(err => setStatus(err.message || '移入回收站失败'));
        return;
    }
    const detailVideoJump = event.target.closest?.('[data-video-jump-sec]');
    if(detailVideoJump && event.target.closest?.('.asset-detail-viewer')){
        event.preventDefault();
        handleDetailVideoSegmentJump(detailVideoJump);
        return;
    }
    const transcriptSeek = event.target.closest?.('[data-detail-transcript-seek]');
    if(transcriptSeek){
        event.preventDefault();
        const start = Number(transcriptSeek.dataset.detailTranscriptSeek);
        const videoId = transcriptSeek.dataset.detailTranscriptVideo || '';
        const transcriptPanel = transcriptSeek.closest?.('.asset-video-segments-panel');
        if(transcriptPanel){
            const segment = [...transcriptPanel.querySelectorAll('.asset-video-segment-chip')].find(button => {
                const from = Number(button.dataset.videoJumpSec);
                const to = Number(button.dataset.videoJumpEnd);
                return Number.isFinite(from) && Number.isFinite(start) && start >= from && start <= to;
            });
            if(segment) markCurrentDetailVideoSegment(segment);
            closeDetailVideoSegmentsPopover(transcriptPanel);
        }
        if(Number.isFinite(start)) seekDetailVideoTo(start,{play:true,videoId});
        return;
    }
    const transcriptCopy = event.target.closest?.('[data-detail-transcript-copy]');
    if(transcriptCopy){
        event.preventDefault();
        const text = transcriptCopy.dataset.detailTranscriptCopy || '';
        const fallbackCopy = () => {
            const field = document.createElement('textarea');
            field.value = text; field.style.position = 'fixed'; field.style.opacity = '0';
            document.body.appendChild(field); field.select();
            const copied = document.execCommand('copy'); field.remove();
            if(!copied) throw new Error('剪贴板不可用');
        };
        (navigator.clipboard?.writeText ? navigator.clipboard.writeText(text) : Promise.resolve().then(fallbackCopy))
            .then(() => setStatus('已复制台词文本'))
            .catch(() => { try { fallbackCopy(); setStatus('已复制台词文本'); } catch(_) { setStatus('复制失败，请检查剪贴板权限'); } });
        return;
    }
    const viewer = event.target.closest?.('.asset-detail-viewer');
    if(viewer){
        const registryTagEditor = event.target.closest?.('[data-registry-tag-editor]');
        if(registryTagEditor){
            setRegistryTagEditorAssetId(registryTagEditor.dataset.registryTagEditor || '');
            renderDetailViewer();
            requestAnimationFrame(() => document.querySelector('.asset-detail-viewer [data-registry-tag-input]')?.focus());
            return;
        }
        const registryTagPreset = event.target.closest?.('[data-registry-tag-preset]');
        if(registryTagPreset){
            const assetId = registryTagPreset.dataset.assetId || '';
            const input = [...viewer.querySelectorAll('[data-registry-tag-input]')].find(node => node.dataset.registryTagInput === assetId);
            const tag = registryTagPreset.dataset.registryTagPreset || '';
            if(input && tag){ const names=parseRegistryTagNames(input.value); if(!names.includes(tag)) names.push(tag); input.value=names.join('，'); input.focus(); }
            return;
        }
        const registryTagSave = event.target.closest?.('[data-registry-tag-save]');
        if(registryTagSave){
            const assetId = registryTagSave.dataset.registryTagSave || '';
            const input = [...viewer.querySelectorAll('[data-registry-tag-input]')].find(node => node.dataset.registryTagInput === assetId);
            addRegistryAssetTags([assetId], input?.value || '').catch(err => setStatus(err.message || '标签添加失败'));
            return;
        }
        const registryTagDelete = event.target.closest?.('[data-registry-tag-delete]');
        if(registryTagDelete){ deleteRegistryAssetTag(registryTagDelete.dataset.assetId || '', registryTagDelete.dataset.registryTagDelete || '').catch(err => setStatus(err.message || '标签删除失败')); return; }
        if(handleProvenanceNodeClick(event)) return;
        const registryRelatedOpen = event.target.closest?.('[data-registry-related-open]');
        if(registryRelatedOpen){ openRegistryRelatedAsset(registryRelatedOpen.dataset.registryRelatedOpen || '').catch(err => setStatus(err.message || '关联素材读取失败')); return; }
        const registryRelationDelete = event.target.closest?.('[data-registry-relation-delete]');
        if(registryRelationDelete){ removeRegistryAssetRelation(registryRelationDelete.dataset.assetId || '', registryRelationDelete.dataset.registryRelationDelete || '').catch(err => setStatus(err.message || '解除关联失败')); return; }
    }
    const mediaCanvasContextAction = event.target.closest?.('[data-detail-media-context-action]');
    if(mediaCanvasContextAction){
        const action = mediaCanvasContextAction.dataset.detailMediaContextAction || '';
        if(action === 'edit-image') enterCurrentDetailEditableContent();
        else handleDetailMediaCanvasContextAction(action);
        return;
    }
    const detailVideoAction = event.target.closest?.('[data-detail-video-action]');
    if(detailVideoAction){ handleDetailVideoControl(detailVideoAction,event).catch(err => { setStatus(err.message || '视频操作失败'); showAssetFailure('视频操作失败',err); }); return; }
    if(event.target.closest?.('[data-detail-media-coverflow-toggle]')){ setDetailMediaCanvasCoverflowVisible(!detailMediaCanvasCoverflowVisible); return; }
    if(event.target.closest?.('[data-detail-reference-share]')){
        const currentItem = detailViewerState.items[detailViewerState.index] || detailViewerItem(detailViewerState.source, detailViewerState.id);
        const shareUrl = window.location.href;
        const shareText = currentItem?.name ? `${currentItem.name} - ${shareUrl}` : shareUrl;
        navigator.clipboard?.writeText(shareText).then(() => {
            setStatus('已复制素材链接到剪贴板');
        }).catch(() => {
            setStatus('已生成素材链接');
        });
        return;
    }
    if(event.target.closest?.('[data-detail-media-minimap-toggle]')){ setDetailMediaCanvasMinimapVisible(!detailMediaCanvasMinimapVisible); return; }
    const mediaCanvasRemove = event.target.closest?.('[data-detail-media-canvas-remove]');
    if(mediaCanvasRemove){ deleteDetailMediaCanvasSelection(); return; }
    if(event.target.closest?.('[data-detail-media-library-toggle]')){ toggleDetailMediaCanvasLibrary(); return; }
    const mediaSidebarView=event.target.closest?.('[data-detail-media-sidebar-view]');
    if(mediaSidebarView){ setDetailMediaCanvasSidebarView(mediaSidebarView.dataset.detailMediaSidebarView || 'library'); return; }
    const mediaLibraryItem = event.target.closest?.('[data-detail-media-library-item]');
    if(mediaLibraryItem){ selectDetailMediaCanvasLibraryItem(mediaLibraryItem.dataset.detailMediaLibraryItem || ''); return; }
    // 画布 LUT：节点角标浮窗。
    // 这几条必须排在 [data-detail-media-object] 之前——角标和浮窗都在节点内部，
    // 否则点角标会被当成「点节点」而切回活动项，浮窗刚开就被关掉。
    // 工具条下拉菜单挂在 body 上的浮层里，root 委托收不到，由浮层自身的监听处理。
    if(handleDetailMediaLutMenuClick(event)) return;
    const mediaNodeLut = event.target.closest?.('[data-detail-media-node-lut]');
    if(mediaNodeLut){ toggleDetailMediaNodeLutPanel(mediaNodeLut.dataset.detailMediaNodeLut || '').catch(() => {}); return; }
    const mediaNodeLutPanel = event.target.closest?.('[data-detail-media-node-lut-panel]');
    if(mediaNodeLutPanel){
        const targetId = mediaNodeLutPanel.dataset.detailMediaNodeLutPanel || '';
        if(event.target.closest?.('[data-detail-media-node-lut-close]')){ closeDetailMediaNodeLutPanel(); return; }
        const nodeLutItem = event.target.closest?.('[data-detail-media-node-lut-item]');
        if(nodeLutItem){ setDetailMediaNodeLut(targetId, nodeLutItem.dataset.detailMediaNodeLutItem || '').catch(() => {}); return; }
        const nodeLutCompare = event.target.closest?.('[data-detail-media-node-lut-compare]');
        if(nodeLutCompare){ setDetailMediaNodeLutCompare(targetId, nodeLutCompare.dataset.detailMediaNodeLutCompare || ''); return; }
        if(event.target.closest?.('[data-detail-media-node-lut-save]')){ saveDetailMediaNodeLutVersion(targetId).catch(() => {}); return; }
        if(event.target.closest?.('[data-detail-media-node-lut-clear]')){ clearDetailMediaNodeLut(targetId); return; }
    }
    const detailMediaSelectOpt = event.target.closest?.('[data-detail-media-select-option]');
    if(detailMediaSelectOpt){
        event.preventDefault(); event.stopPropagation();
        applyDetailMediaSelectValue(detailMediaSelectOpt.dataset.detailMediaSelectKind || '', detailMediaSelectOpt.dataset.detailMediaSelectOption || '');
        return;
    }
    const detailMediaSelectTrigger = event.target.closest?.('[data-detail-media-select-trigger]');
    if(detailMediaSelectTrigger){
        event.preventDefault(); event.stopPropagation();
        toggleDetailMediaSelectMenu(detailMediaSelectTrigger);
        return;
    }
    if(!event.target.closest?.('[data-detail-media-select-capsule]')) closeDetailMediaSelectMenus();
    // 分割线只管拖，别让它多选一次节点；刚拖完补上的那次 click 也一并跳过。
    if(event.target.closest?.('[data-detail-media-lut-split]') || Date.now() - detailMediaLutSplitDragEndedAt < 400) return;
    // 点空白处（面板和角标之外的任何地方）自动收起调节浮窗。
    if(String(detailViewerState.mediaCanvasLutPanel || '')){ closeDetailMediaNodeLutPanel(); }
    const mediaCanvasNode = event.target.closest?.('[data-detail-media-canvas-node]');
    if(mediaCanvasNode?.closest?.('.asset-detail-media-minimap')){
        const id = mediaCanvasNode.dataset.detailMediaCanvasNode || '';
        selectDetailMediaCanvasItem(id,event);
        if(!event.ctrlKey && !event.metaKey && !event.shiftKey) activateDetailMediaCanvasItem(id,false);
        return;
    }
    const mediaCanvasObject = event.target.closest?.('[data-detail-media-object]');
    if(mediaCanvasObject){
        if(event.detail === 0){
            const id = mediaCanvasObject.dataset.detailMediaObject || '';
            selectDetailMediaCanvasItem(id,event);
            if(mediaCanvasNode && !event.ctrlKey && !event.metaKey && !event.shiftKey) activateDetailMediaCanvasItem(mediaCanvasNode.dataset.detailMediaCanvasNode || '',false);
        } else if(mediaCanvasNode && !event.ctrlKey && !event.metaKey && !event.shiftKey){
            activateDetailMediaCanvasItem(mediaCanvasNode.dataset.detailMediaCanvasNode || '',false);
        }
        return;
    }
    if(event.target.closest?.('[data-detail-reference-add-selection]')){ addSelectedAssetsToDetailMediaCanvas(); return; }
    const mediaCanvasZoom = event.target.closest?.('[data-detail-media-canvas-zoom]');
    if(mediaCanvasZoom){ adjustDetailMediaCanvasZoom(Number(mediaCanvasZoom.dataset.detailMediaCanvasZoom || 0)); return; }
    if(event.target.closest?.('[data-detail-reference-save]')){ saveDetailReferenceCanvas().catch(err => setStatus(err.message || '参考画布保存失败')); return; }
    if(event.target.closest?.('[data-detail-media-canvas-viewport]') && !event.target.closest?.('[data-detail-media-object],[data-detail-media-context-menu]') && finishDetailMediaCanvasAnnotationEdit()){
        renderDetailViewer();
        return;
    }
    if(event.target.closest?.('[data-detail-inspector-toggle], .asset-detail-inspector.is-collapsed .asset-detail-inspector-head')){ toggleDetailInspector(); return; }
    const officePdf = event.target.closest?.('[data-detail-office-pdf]');
    if(officePdf){ exportDetailOfficePdf(officePdf.dataset.detailOfficePdf || '', officePdf).catch(err => setStatus(err.message || 'PDF 转换失败')); return; }
    const officeOpen = event.target.closest?.('[data-detail-office-open]');
    if(officeOpen){ openDetailOfficeAsset(officeOpen.dataset.detailOfficeOpen || '').catch(err => setStatus(err.message || '无法打开 Office 文件')); return; }
    const detailExportPdf = event.target.closest?.('[data-detail-export-pdf]');
    if(detailExportPdf){
        const item = detailViewerState.items[detailViewerState.index] || {};
        downloadRegistryPdf([detailExportPdf.dataset.detailExportPdf || ''],String(item.name || '资产导出').replace(/\.[^.]+$/,'')).catch(err => setStatus(err.message || 'PDF 导出失败'));
        return;
    }
    if(event.target.closest?.('[data-detail-font-library-toggle]')){ toggleDetailFontLibrary(); return; }
    const fontExpand = event.target.closest?.('[data-detail-font-expand]');
    if(fontExpand){ toggleDetailFontPanel(fontExpand.dataset.detailFontExpand || ''); return; }
    const fontItem = event.target.closest?.('[data-detail-font-item]');
    if(fontItem){ navigateDetailFontPreviewToId(fontItem.dataset.detailFontItem || ''); return; }
    const lutItem = event.target.closest?.('[data-detail-lut-item]');
    if(lutItem){ navigateDetailLutToId(lutItem.dataset.detailLutItem || ''); return; }
    const lutCompare = event.target.closest?.('[data-detail-lut-compare]');
    if(lutCompare){ setDetailLutCompare(lutCompare.dataset.detailLutCompare || ''); return; }
    if(event.target.closest?.('[data-detail-viewer-close]')){
        //  R3：用户拒绝放弃草稿时详情仍是打开的，此时不能提前作废在途的正文 / 版本请求。
        if(closeDetailPreview()) invalidateDetailTextRequests();
        return;
    }
    if(event.target.closest?.('[data-detail-text-inspector-toggle]')){
        if(!detailViewerState.textInspectorOpen && detailViewerInspectorCollapsed){
            setDetailViewerInspectorCollapsed(false);
            try { localStorage.setItem(ASSET_DETAIL_INSPECTOR_COLLAPSED_KEY, 'false'); } catch(_) {}
        }
        detailViewerState.textInspectorOpen = !detailViewerState.textInspectorOpen;
        renderDetailViewer();
        return;
    }
    if(event.target.closest?.('[data-detail-text-wrap]')){
        detailViewerState.textWrapEnabled = !detailViewerState.textWrapEnabled;
        const editor = detailTextTextarea();
        if(editor) editor.wrap = detailViewerState.textWrapEnabled ? 'soft' : 'off';
        const button = document.querySelector('[data-detail-text-wrap]');
        if(button){
            button.textContent = detailViewerState.textWrapEnabled ? '开启' : '关闭';
            button.classList.toggle('is-active', detailViewerState.textWrapEnabled);
            button.setAttribute('aria-pressed', String(detailViewerState.textWrapEnabled));
        }
        return;
    }
    const textCommand = event.target.closest?.('[data-detail-text-command]');
    if(textCommand){
        const editor = document.querySelector('[data-detail-text-editor]');
        if(editor && detailViewerState.textEditing){
            editor.focus();
            document.execCommand(textCommand.dataset.detailTextCommand || 'undo');
            editor.dispatchEvent(new Event('input', {bubbles:true}));
        }
        return;
    }
    if(event.target.closest?.('[data-detail-text-retry]')){ loadDetailViewerText(); return; }
    if(event.target.closest?.('[data-detail-text-copy]')){ copyDetailText(); return; }
    if(event.target.closest?.('[data-detail-text-find-prev]')){ selectDetailTextSearchMatch(-1); return; }
    if(event.target.closest?.('[data-detail-text-find-next]')){ selectDetailTextSearchMatch(1); return; }
    if(event.target.closest?.('[data-detail-text-replace-one]')){ replaceDetailTextMatches(false); return; }
    if(event.target.closest?.('[data-detail-text-replace-all]')){ replaceDetailTextMatches(true); return; }
    const textZoom = event.target.closest?.('[data-detail-text-zoom]');
    if(textZoom){
        const direction = Number(textZoom.dataset.detailTextZoom || 0);
        const current = Number(detailViewerState.textZoom || 1);
        setDetailTextZoom(direction === 0 ? 1 : current + direction * .1);
        return;
    }
    const markdown = event.target.closest?.('[data-detail-markdown]');
    if(markdown){ applyDetailMarkdownFormat(markdown.dataset.detailMarkdown || ''); return; }
    if(event.target.closest?.('[data-detail-text-edit]')){ startDetailTextEdit(); return; }
    if(event.target.closest?.('[data-detail-text-cancel]')){ cancelDetailTextEdit(); return; }
    if(event.target.closest?.('[data-detail-text-save]')){
        saveDetailTextEdit().catch(err => setStatus(err.message || '正文保存失败'));
        return;
    }
    if(event.target.closest?.('[data-detail-version-current]')){ returnToCurrentDetailText(); return; }
    if(event.target.closest?.('[data-detail-version-edit]')){ startDetailTextVersionEdit(); return; }
    if(event.target.closest?.('[data-detail-version-edit-cancel]')){ cancelDetailTextVersionEdit(); return; }
    if(event.target.closest?.('[data-detail-version-edit-save]')){
        saveDetailTextVersionEdit().catch(err => setStatus(err.message || '版本保存失败'));
        return;
    }
    if(event.target.closest?.('[data-detail-version-refresh]')){
        loadDetailTextVersions(true).catch(err => setStatus(err.message || '版本刷新失败'));
        return;
    }
    const versionEdit = event.target.closest?.('[data-detail-version-edit-id]');
    if(versionEdit){ selectDetailTextVersion(versionEdit.dataset.detailVersionEditId || '', true).catch(err => setStatus(err.message || '版本读取失败')); return; }
    const versionView = event.target.closest?.('[data-detail-version-view]');
    if(versionView){ selectDetailTextVersion(versionView.dataset.detailVersionView || '').catch(err => setStatus(err.message || '版本读取失败')); return; }
    const versionRestore = event.target.closest?.('[data-detail-version-restore]');
    if(versionRestore){ restoreDetailTextVersion(versionRestore.dataset.detailVersionRestore || '').catch(err => setStatus(err.message || '版本恢复失败')); return; }
    const versionDelete = event.target.closest?.('[data-detail-version-delete]');
    if(versionDelete){ deleteDetailTextVersion(versionDelete.dataset.detailVersionDelete || '').catch(err => setStatus(err.message || '版本删除失败')); return; }
    const detailBreadcrumb = event.target.closest?.('[data-detail-breadcrumb]');
    if(detailBreadcrumb){
        returnFromDetailViewer(detailBreadcrumb.dataset.detailBreadcrumb || 'origin').catch(err => setStatus(err.message || '返回资产页面失败'));
        return;
    }
    const audioItem = event.target.closest?.('[data-detail-audio-item]');
    if(audioItem){ navigateDetailPreviewToId(audioItem.dataset.detailAudioItem || ''); return; }
    const detailCopyBtn = event.target.closest?.('[data-detail-copy-btn]');
    if(detailCopyBtn){
        if(event._gwDetailCopyHandled) return;
        event._gwDetailCopyHandled = true;
        handleDetailCopyButtonClick(detailCopyBtn).catch(err => setStatus(err.message || '复制失败'));
        return;
    }
    if(event.target.closest?.('[data-detail-file-reveal]')){
        revealDetailViewerFile().catch(err => setStatus(err.message || '无法打开目标文件夹'));
        return;
    }
    if(event.target.closest?.('[data-detail-name-save]')){
        saveDetailViewerName().catch(err => setStatus(err.message || '名称保存失败'));
        return;
    }
    const detailNavigate = event.target.closest?.('[data-detail-navigate]');
    if(detailNavigate){ navigateDetailPreview(Number(detailNavigate.dataset.detailNavigate || 0)); return; }
    const detailZoom = event.target.closest?.('[data-detail-zoom]');
    if(detailZoom){ adjustDetailPreviewZoom(Number(detailZoom.dataset.detailZoom || 0)); return; }
    const detailEnterFullscreen = event.target.closest?.('[data-detail-enter-fullscreen]');
    if(detailEnterFullscreen){
        const currentItem = detailViewerState.items[detailViewerState.index] || detailViewerItem(detailViewerState.source, detailViewerState.id);
        if(currentItem){
            openRegistryAssetFullscreenViewer(detailEnterFullscreen, {
                currentAssetId:String(currentItem.id || currentItem.asset_id || ''),
                items:detailViewerState.items,
                source:detailViewerState.source,
                fromDetailDrawer:true,
            });
        }
        return;
    }
    if(event.target.closest?.('[data-detail-enter-reference-canvas]')){
        const currentItem = detailViewerState.items[detailViewerState.index] || detailViewerItem(detailViewerState.source, detailViewerState.id);
        if(currentItem && ['image','video'].includes(detailViewerType(detailViewerState.source, currentItem))){
            detailViewerState.referenceCanvasMode = true;
            detailViewerState.mediaCanvasLibraryVisible = true;
            if(!detailMediaCanvasItems().length){
                detailViewerState.mediaCanvasItems = [currentItem];
                detailViewerState.mediaCanvasLayout = initialDetailMediaCanvasLayout(detailViewerState.source, [currentItem]);
            }
            detailViewerState.mediaCanvasActiveId = currentItem.id;
            detailViewerState.mediaCanvasSelectedIds = new Set([currentItem.id]);
            detailViewerState.mediaCanvasSelectionOrder = [currentItem.id];
            detailViewerState.mediaCanvasFitted = false;
            renderDetailViewer();
        }
        return;
    }
    // 挂在 body 上的浮层不在 #assetManagerRoot 内，root 的点击委托收不到事件；
    // 新增 body 级浮层时务必把容器 id 加到这份清单，否则按钮点击全部无效。
    // 整理菜单/弹窗/toast 走独立委托：与通用 handleClick 语义不同，不能混在一起。
    if(event.target.closest?.('#assetOrganizeMenu,#assetOrganizeDialog,#assetOrganizeToast')){
        handleAssetOrganizeOverlayClick(event).catch(err => setStatus(err.message || '操作失败'));
        return;
    }
    if(event.target.closest?.('#storageSettingsOverlay,#boardCreateOverlay,#boardSourceOverlay,#boardEditOverlay,#boardFolderCreateOverlay,#thumbnailGeneratorOverlay,#thumbnailCacheSwitchOverlay')){
        handleClick(event).catch(err => setStatus(err.message || '操作失败'));
        return;
    }
});
