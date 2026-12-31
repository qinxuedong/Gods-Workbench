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

import { addDetailImageEditorText, applyDetailImageEditorCrop, deleteDetailImageEditorLayers, groupDetailImageEditorLayers, newDetailImageEditorBrushLayer, openDetailImageEditor, renderDetailImageEditor, setDetailImageEditorTool, ungroupDetailImageEditorLayers } from './preview-image-editor.js';
import { applyLightboxTransform, closeRegistryAssetFullscreenViewer, markAssetFloatingSurface, navigateDetailPreview, openRegistryAssetFullscreenViewer } from './preview-lightbox.js';
import { cancelDetailImageVersionSwitch, refreshDetailImageVersionsPanelDom, refreshRegistryAssetAfterImageVersion, selectDetailImageVersion, selectDetailImageVersionFromSwitcher } from './preview-image.js';
import { cancelDetailTextEdit, cancelDetailTextVersionEdit, clearDetailViewerFontFace } from './preview-document.js';
import { cancelPreviewAllConfirm, controlPreviewAllJob, requestPreviewAllConfirm, startPreviewAllCache } from './preview-batch-jobs.js';
import { cancelPreviewCacheDelete, confirmPreviewCacheDelete, openAssetItem, openEpisodePipelineFromAsset, openPreviewCacheDeletePanel, openRegistryAsset, openRegistryAssetInBoard, openRegistryRelatedAsset, refreshRegistryDetailPanelDom, removeRegistryAssetRelation, syncRegistryDetailGridWidth, toggleRegistryDetailPanel } from './preview-inspector.js';
import { closeDetailVideoStoryboard, deleteBoardVideoStoryboards, generateBoardVideoStoryboards, hydrateVideoStoryboardImages } from './preview-video-storyboard.js';
import { enterCurrentDetailEditableContent, showDetailPreview, startAssetHoverPreview, stopAssetHoverPreview } from './preview-inspector-actions.js';
import { enterDetailVideoFullscreen, exportDetailVideoFrame, handleDetailVideoControl, positionDetailMediaVideoDock, setDetailVideoRate, stepDetailVideoFrame, syncDetailVideoControls, toggleDetailPreviewPlayback, toggleDetailVideoFullscreen } from './preview-video.js';
import { exitDetailTextEditFromBackquote } from './preview-document-render.js';
import { renderComfyAssetActions } from './preview-comfy.js';
import { renderDetailViewer } from './preview-inspector-render.js';
import { requestCloseDetailImageEditor } from './preview-image-editor-render.js';
import { GW_DEFERRED } from './state.js';
import './preview-events.js';
import './preview-events-render.js';
import './preview-events-actions.js';

// 域函数面注册：主文件 gwCall('preview', fn) 经由此对象分派。
GW_DEFERRED['preview'] = {
    addDetailImageEditorText,
    renderComfyAssetActions,
    applyDetailImageEditorCrop,
    applyLightboxTransform,
    cancelDetailTextEdit,
    cancelDetailTextVersionEdit,
    cancelPreviewAllConfirm,
    cancelPreviewCacheDelete,
    clearDetailViewerFontFace,
    closeDetailVideoStoryboard,
    closeRegistryAssetFullscreenViewer,
    confirmPreviewCacheDelete,
    controlPreviewAllJob,
    deleteBoardVideoStoryboards,
    deleteDetailImageEditorLayers,
    enterCurrentDetailEditableContent,
    enterDetailVideoFullscreen,
    exitDetailTextEditFromBackquote,
    exportDetailVideoFrame,
    generateBoardVideoStoryboards,
    groupDetailImageEditorLayers,
    handleDetailVideoControl,
    setDetailVideoRate,
    hydrateVideoStoryboardImages,
    markAssetFloatingSurface,
    navigateDetailPreview,
    newDetailImageEditorBrushLayer,
    openAssetItem,
    openDetailImageEditor,
    openEpisodePipelineFromAsset,
    openPreviewCacheDeletePanel,
    openRegistryAsset,
    openRegistryAssetFullscreenViewer,
    openRegistryAssetInBoard,
    openRegistryRelatedAsset,
    positionDetailMediaVideoDock,
    refreshDetailImageVersionsPanelDom,
    refreshRegistryAssetAfterImageVersion,
    refreshRegistryDetailPanelDom,
    removeRegistryAssetRelation,
    renderDetailImageEditor,
    renderDetailViewer,
    requestCloseDetailImageEditor,
    requestPreviewAllConfirm,
    selectDetailImageVersion,
    selectDetailImageVersionFromSwitcher,
    cancelDetailImageVersionSwitch,
    setDetailImageEditorTool,
    showDetailPreview,
    startAssetHoverPreview,
    startPreviewAllCache,
    stepDetailVideoFrame,
    stopAssetHoverPreview,
    syncDetailVideoControls,
    syncRegistryDetailGridWidth,
    toggleDetailPreviewPlayback,
    toggleDetailVideoFullscreen,
    toggleRegistryDetailPanel,
    ungroupDetailImageEditorLayers,
};

export { detailTextVersionParams, detailViewerFontItems, detailViewerTextKey, fitDetailFontLineWidth, loadDetailTextVersions } from './preview-document.js';
export { applyDetailImageEditorZoom, detailImageEditorBlob, detailImageEditorGroup, detailImageEditorSerialized, detailImageEditorTextBounds, detailImageEditorWorldPixels, openDetailImageEditor, positionDetailImageEditorEraserCursor, renderDetailImageEditor, switchDetailImageEditorAsset } from './preview-image-editor.js';
export { detailCurrentImageVersion, detailImageVersionActions, detailImageVersionLabel, detailImageVersionPreviewUrl, detailImageVersionSwitchStatus, isDetailImageVersionSwitchable } from './preview-image.js';
export { hydrateDetailRegistryAsset, mergeDetailExportedRegistryAsset, showDetailPreview, syncDetailMediaMetadataToInspector } from './preview-inspector-actions.js';
export { detailFileInfoParams, loadDetailViewerFileInfo, renderDetailModelInspector, renderDetailViewer, renderDetailViewerInspectorContent, renderMediaNodeParametricSvg, toggleDetailInspector, updateDetailViewerPath } from './preview-inspector-render.js';
export { detailItemStorageLocation, detailJoinStoragePath, detailViewerFileKey, detailViewerItems, detailViewerMetaRows, detailViewerSyncSelection, detailViewerTypeLabel, previewCacheStats, renderAssetDetail, renderPreviewCacheDeletePanel, renderRegistryDetailPanel, renderRegistryDetailResizer, toggleRegistryDetailPanel } from './preview-inspector.js';
export { markAssetFloatingSurface, navigateDetailPreview } from './preview-lightbox.js';
export { hydrateVideoDescriptions } from './preview-video-render.js';
export { hydrateVideoStoryboardImages } from './preview-video-storyboard.js';
export { formatDetailVideoTime, positionDetailMediaVideoDock, renderDetailMediaVideoControls, scheduleDetailMediaVideoDockPosition } from './preview-video.js';
