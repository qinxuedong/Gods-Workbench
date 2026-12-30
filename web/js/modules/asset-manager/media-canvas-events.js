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

import { allowDetailMediaCanvasDrop, beginDetailMediaCanvasLibraryResize, dropDetailMediaCanvasLibraryItem, endDetailMediaCanvasLibraryResize, refreshDetailMediaCanvasSidebarDetail, selectDetailMediaCanvasLibraryItem, setDetailMediaCanvasLibraryWidth, updateDetailMediaCanvasLibraryResize } from './media-canvas-library.js';
import { beginDetailMediaCanvasPan, captureDetailMediaCanvasNaturalSize, updateDetailMediaCanvasPan } from './media-canvas-viewport-render.js';
import { captureDetailMediaCanvasSnapshot, handleCoverflowAddToReferenceCanvas, handleCoverflowChange } from './media-canvas-viewport.js';
import { activateDetailMediaCanvasItem, cycleDetailMediaCanvasItem, endDetailMediaCanvasPan, handleDetailMediaCanvasPaste, setDetailMediaCanvasHelpExpanded } from './media-canvas-viewport-actions.js';
import { finishDetailMediaCanvasAnnotationEdit, undoDetailMediaCanvas } from './media-canvas-annotations.js';
import { closeDetailMediaCanvasContextMenu, copyDetailMediaCanvasSelectionToClipboard, groupDetailMediaCanvasSelection, openDetailMediaCanvasContextMenu, setDetailMediaCanvasSelection, syncDetailMediaCanvasSelectionDom, ungroupDetailMediaCanvasSelection } from './media-canvas-selection.js';
import { deleteDetailMediaCanvasSelection } from './media-canvas-selection-render.js';
import { buildDetailMediaProgressiveMarkup, cancelDetailMediaProgressiveUpgrades, hydrateDetailMediaCanvasProgressive } from './media-canvas-timeline.js';
import { GW_DEFERRED } from './state.js';
import { detailImageEditorState, detailViewerState, setDetailMediaCanvasColorSnapshot } from '../asset-manager.js';
import { renderDetailImageEditor } from './preview-image-editor.js';
import { renderDetailViewer } from './preview-inspector-render.js';
document.addEventListener('pointerdown', event => {
    if(event.target?.matches?.('[data-detail-annotation-color]')) setDetailMediaCanvasColorSnapshot(captureDetailMediaCanvasSnapshot());
}, true);

document.addEventListener('click', event => {
    const toggle = event.target?.closest?.('[data-detail-media-canvas-help-toggle]');
    if(!toggle || !detailViewerState.open) return;
    event.preventDefault?.();
    setDetailMediaCanvasHelpExpanded(!detailViewerState.mediaCanvasHelpExpanded,true);
});

document.addEventListener('mouseleave', event => {
    const help = event.target;
    if(!help?.matches?.('[data-detail-media-canvas-help]')) return;
    // Viewer redraws replace the bar node. A delayed leave from the detached node,
    // or a leave whose next target is the replacement bar, is not a real exit.
    if(help !== document.querySelector('.asset-detail-viewer [data-detail-media-canvas-help]')) return;
    const related = event.relatedTarget;
    if(related?.closest?.('[data-detail-media-canvas-help]')) return;
    if(!related){
        if(help.isConnected === false) return;
        const rect = help.getBoundingClientRect?.();
        const x = Number(event.clientX);
        const y = Number(event.clientY);
        if(!rect || !(rect.right > rect.left) || !(rect.bottom > rect.top) || !Number.isFinite(x) || !Number.isFinite(y)) return;
        if(x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom) return;
    }
    setDetailMediaCanvasHelpExpanded(false);
}, true);

document.addEventListener('focusout', event => {
    if(detailImageEditorState && event.target?.matches?.('[data-image-editor-inline-text]')){
        requestAnimationFrame(() => {
            if(!detailImageEditorState || document.activeElement?.matches?.('[data-image-editor-inline-text]')) return;
            detailImageEditorState.inlineTextId='';
            renderDetailImageEditor();
        });
        return;
    }
    if(!event.target?.matches?.('[data-detail-media-annotation]')) return;
    requestAnimationFrame(() => {
        if(document.activeElement?.matches?.('[data-detail-media-annotation]')) return;
        if(finishDetailMediaCanvasAnnotationEdit()) renderDetailViewer();
    });
});

document.addEventListener('contextmenu', openDetailMediaCanvasContextMenu);

document.addEventListener('paste', handleDetailMediaCanvasPaste);

document.addEventListener('dragover', allowDetailMediaCanvasDrop);

document.addEventListener('drop', dropDetailMediaCanvasLibraryItem);

document.addEventListener('load', captureDetailMediaCanvasNaturalSize, true);

document.addEventListener('loadedmetadata', captureDetailMediaCanvasNaturalSize, true);

document.addEventListener('pointerdown', beginDetailMediaCanvasPan, true);

document.addEventListener('pointerdown', beginDetailMediaCanvasLibraryResize);

document.addEventListener('pointermove', updateDetailMediaCanvasPan);

document.addEventListener('pointermove', updateDetailMediaCanvasLibraryResize);

document.addEventListener('pointerup', endDetailMediaCanvasPan);

document.addEventListener('pointercancel', endDetailMediaCanvasPan);

document.addEventListener('pointerup', endDetailMediaCanvasLibraryResize);

document.addEventListener('pointercancel', endDetailMediaCanvasPan);

document.addEventListener('pointercancel', endDetailMediaCanvasLibraryResize);

if (!GW_DEFERRED['media-canvas']) {
    GW_DEFERRED['media-canvas'] = {
        activateDetailMediaCanvasItem,
        refreshDetailMediaCanvasSidebarDetail,
        closeDetailMediaCanvasContextMenu,
        copyDetailMediaCanvasSelectionToClipboard,
        cycleDetailMediaCanvasItem,
        deleteDetailMediaCanvasSelection,
        groupDetailMediaCanvasSelection,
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
}
