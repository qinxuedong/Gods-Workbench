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

import { closeOpenDetailVideoSegmentsPopovers, handleDetailVideoSegmentsPopoverClick } from './preview-video-render.js';
import { detailTargetIsInteractive } from './preview-lightbox.js';
import { releaseDetailVideoPointerFocus } from './preview-video-actions.js';
import { showDetailPreview } from './preview-inspector-actions.js';
import { detailReferenceFromTarget, findCanvasAssetItem, openRegistryStructureCoverflow, openRegistryStructureReferenceCanvas, root } from '../asset-manager.js';
import { openReferenceCanvasDetail } from './media-canvas-annotations.js';
root.addEventListener('dblclick', event => {
    // 统计卡「画布」单击即筛选全部画布资产，双击分支随  双击交互一并移除。
    const groupCard = event.target.closest?.('[data-registry-structure-card][data-registry-structure-type="group"]');
    if(groupCard){
        // Action buttons own their double-click semantics. Do not let a
        // second click on Coverflow or ungroup bubble into the card handler.
        const groupCardAction = event.target.closest?.('[data-registry-structure-coverflow],[data-registry-structure-remove]');
        if(groupCardAction) return;
        event.preventDefault();
        event.stopPropagation();
        openRegistryStructureCoverflow(groupCard.dataset.registryStructureCard || '', groupCard);
        return;
    }
    const versionCard = event.target.closest?.('[data-registry-structure-card][data-registry-structure-type="version"]');
    if(versionCard){
        event.preventDefault();
        event.stopPropagation();
        openRegistryStructureReferenceCanvas(versionCard.dataset.registryStructureCard || '', versionCard);
        return;
    }
    const referenceCanvas = event.target.closest?.('[data-board-reference-canvas],[data-reference-canvas-open]');
    if(referenceCanvas){
        event.preventDefault();
        openReferenceCanvasDetail(referenceCanvas.dataset.boardReferenceCanvas || referenceCanvas.dataset.referenceCanvasOpen || '');
        return;
    }
    const canvasAssetCard = event.target.closest?.('[data-canvas-asset-card]');
    if(canvasAssetCard){
        const item = findCanvasAssetItem(canvasAssetCard.dataset.canvasAssetCard || '');
        if(item?.canvas_kind === 'reference' && item.canvas_id){
            event.preventDefault();
            openReferenceCanvasDetail(item.canvas_id);
            return;
        }
    }
    if(detailTargetIsInteractive(event.target)) return;
    const reference = detailReferenceFromTarget(event.target);
    if(!reference?.id) return;
    event.preventDefault();
    showDetailPreview(reference.source, reference.id);
});

document.addEventListener('click', event => {
    if(handleDetailVideoSegmentsPopoverClick(event)) return;
    const panel = event.target?.closest?.('.asset-video-segments-panel');
    if(panel) return;
    closeOpenDetailVideoSegmentsPopovers();
});

document.addEventListener('scroll', event => {
    if(event.target?.closest?.('.asset-video-segments-panel')) return;
    closeOpenDetailVideoSegmentsPopovers();
}, true);

document.addEventListener('pointerup',releaseDetailVideoPointerFocus);
