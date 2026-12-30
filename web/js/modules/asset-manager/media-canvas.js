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

import { activateDetailMediaCanvasItem, cycleDetailMediaCanvasItem } from './media-canvas-viewport-actions.js';
import { buildDetailMediaProgressiveMarkup, cancelDetailMediaProgressiveUpgrades, hydrateDetailMediaCanvasProgressive } from './media-canvas-timeline.js';
import { captureDetailMediaCanvasNaturalSize } from './media-canvas-viewport-render.js';
import { closeDetailMediaCanvasContextMenu, copyDetailMediaCanvasSelectionToClipboard, groupDetailMediaCanvasSelection, setDetailMediaCanvasSelection, syncDetailMediaCanvasSelectionDom, ungroupDetailMediaCanvasSelection } from './media-canvas-selection.js';
import { deleteDetailMediaCanvasSelection } from './media-canvas-selection-render.js';
import { handleCoverflowAddToReferenceCanvas, handleCoverflowChange } from './media-canvas-viewport.js';
import { refreshDetailMediaCanvasSidebarDetail, selectDetailMediaCanvasLibraryItem, setDetailMediaCanvasLibraryWidth } from './media-canvas-library.js';
import { undoDetailMediaCanvas } from './media-canvas-annotations.js';
import { GW_DEFERRED } from './state.js';
import './media-canvas-events.js';

// 域函数面注册：主文件 gwCall('media-canvas', fn) 经由此对象分派。
GW_DEFERRED['media-canvas'] = {
    activateDetailMediaCanvasItem,
    refreshDetailMediaCanvasSidebarDetail,
    closeDetailMediaCanvasContextMenu,
    copyDetailMediaCanvasSelectionToClipboard,
    cycleDetailMediaCanvasItem,
    deleteDetailMediaCanvasSelection,
    groupDetailMediaCanvasSelection,
    // 主文件首屏绑定的 gw:asset-coverflow-* 监听器经 gwCall 转发到这两个 handler，
    // 必须注册进函数面，否则事件派发时只会报「未注册」。
    handleCoverflowChange,
    handleCoverflowAddToReferenceCanvas,
    buildDetailMediaProgressiveMarkup,
    captureDetailMediaCanvasNaturalSize,
    hydrateDetailMediaCanvasProgressive,
    cancelDetailMediaProgressiveUpgrades,
    selectDetailMediaCanvasLibraryItem,
    setDetailMediaCanvasLibraryWidth,
    setDetailMediaCanvasSelection,
    syncDetailMediaCanvasSelectionDom,
    undoDetailMediaCanvas,
    ungroupDetailMediaCanvasSelection,
};

export { applyDetailMediaCanvasAnnotationColor, beginDetailMediaCanvasAnnotationEdit, finishDetailMediaCanvasAnnotationEdit, fitDetailMediaCanvasAnnotationToText, handleDetailMediaCanvasContextAction, initialDetailMediaCanvasDrawings, openReferenceCanvasDetail, pushDetailMediaCanvasHistory } from './media-canvas-annotations.js';
export { saveDetailReferenceCanvas } from './media-canvas-export.js';
export { addDetailMediaCanvasLibraryItem, detailMediaCanvasInitialLibraryScope, detailMediaCanvasLibraryItems, detailReferenceCurrentRootId, loadDetailMediaCanvasLibraryRoot, refreshDetailMediaCanvasLibraryGrid, refreshDetailMediaCanvasSidebarDetail, renderDetailMediaCanvasLibrary, selectDetailMediaCanvasLibraryItem, setDetailMediaCanvasSidebarView, toggleDetailMediaCanvasLibrary } from './media-canvas-library.js';
export { applyDetailMediaSelectValue, closeDetailMediaSelectMenus, deleteDetailMediaCanvasSelection, toggleDetailMediaSelectMenu } from './media-canvas-selection-render.js';
export { addSelectedAssetsToDetailMediaCanvas, closeDetailMediaCanvasContextMenu, detailMediaCanvasSingleSelectedImageItem, selectDetailMediaCanvasItem } from './media-canvas-selection.js';
export { cancelDetailMediaProgressiveUpgrades, hydrateDetailMediaCanvasProgressive } from './media-canvas-timeline.js';
export { activateDetailMediaCanvasItem, beginDetailReferenceTitleEdit, cancelDetailReferenceTitleEdit, commitDetailReferenceTitleEdit, renderDetailMediaCanvasToolbar } from './media-canvas-viewport-actions.js';
export { adjustDetailMediaCanvasZoom, applyDetailMediaCanvasTransform, captureDetailMediaCanvasNaturalSize, ensureDetailReferenceAssetIds, fitDetailMediaCanvas, mergeResolvedReferenceAsset, observeDetailMediaCanvasViewport, setDetailMediaCanvasMinimapVisible, syncDetailMediaCanvasActiveDom } from './media-canvas-viewport-render.js';
export { customBoardReferenceCanvases, handleCoverflowAddToReferenceCanvas, handleCoverflowChange, initialDetailMediaCanvasGroups, initialDetailMediaCanvasItems, initialDetailMediaCanvasLayout, renderDetailMediaCanvas, renderDetailMediaCanvasNode } from './media-canvas-viewport.js';
