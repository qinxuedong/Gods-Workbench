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

import { detailViewerSyncSelection } from './preview-inspector.js';
import { invalidateDetailTextRequests, isDetailTextEditingActive } from './preview-document-render.js';
import { renderDetailViewer } from './preview-inspector-render.js';
import assetManagerApi from './api.js';
import { detailMediaCanvasItems, detailMediaCanvasPersistId, detailViewerState, detailViewerType, mergeRegistryAssetUpdate, registryAssets, registryDetail, render, selectedRegistryAssetId, syncRegistrySelectionViews } from '../asset-manager.js';
import { initialDetailMediaCanvasLayout } from './media-canvas-viewport.js';
function syncRelatedAssetIntoDetailViewer(item){
    if(!item?.id || !detailViewerState.open || detailViewerState.source !== 'registry') return;
    let index = detailViewerState.items.findIndex(value => value.id === item.id);
    if(index < 0){ detailViewerState.items.push(item); index = detailViewerState.items.length - 1; }
    else detailViewerState.items[index] = {...detailViewerState.items[index], ...item};
    detailViewerState.index = index;
    detailViewerState.id = item.id;
    const nextType = detailViewerType(detailViewerState.source, item);
    const isMedia = ['image', 'video'].includes(nextType);
    const explicit = String(item.image_version_selection || item.asset_version_id || item.reference_edit?.asset_version_id || '');
    const canvasItem = isMedia && nextType === 'image' && !explicit
        ? {...item, url:`/api/asset-registry/assets/${encodeURIComponent(item.id)}/media`, reference_edit:null, image_version_selection:'original', asset_version_id:'', asset_version_number:0}
        : item;
    detailViewerState.mediaCanvasItems = isMedia ? [canvasItem] : [];
    detailViewerState.mediaCanvasActiveId = isMedia ? canvasItem.id : '';
    detailViewerState.mediaCanvasSelectedIds = new Set(isMedia ? [canvasItem.id] : []);
    detailViewerState.mediaCanvasSelectionOrder = isMedia ? [canvasItem.id] : [];
    detailViewerState.mediaCanvasLayout = initialDetailMediaCanvasLayout(detailViewerState.source, detailViewerState.mediaCanvasItems);
    detailViewerState.mediaCanvasAnnotations = [];
    detailViewerState.mediaCanvasDrawings = [];
    detailViewerState.mediaCanvasGroups = [];
    detailViewerState.mediaCanvasContextMenu = null;
    detailViewerState.mediaCanvasEditingAnnotationId = '';
    detailViewerState.mediaCanvasHistory = [];
    detailViewerState.mediaCanvasLibrarySelectedId = isMedia ? canvasItem.id : '';
    detailViewerState.mediaCanvasLibraryVisible = Boolean(detailViewerState.referenceCanvasMode);
    detailViewerState.mediaCanvasScale = 1;
    detailViewerState.mediaCanvasX = 0;
    detailViewerState.mediaCanvasY = 0;
    detailViewerState.mediaCanvasFitted = false;
    invalidateDetailTextRequests();
    Object.assign(detailViewerState, {
        text:'', textDraft:'', textLoaded:false, textLoading:nextType === 'text', textError:'', textSaveError:'',
        textEditing:false, textTruncated:false, textExpectedVersion:null, textEncoding:'', textReadOnly:false, textSaving:false,
        textVersions:[], textVersionsLoading:false, selectedTextVersion:null, textVersionEditing:false, textVersionError:'',
        imageVersions:[], imageVersionsAssetId:'', imageVersionsLoading:false, imageVersionSelectedId:'',
        modelInfo:null, modelInfoLoading:nextType === 'model', modelInfoError:'', audioZoom:1,
    });
    detailViewerSyncSelection(detailViewerState.source, item);
}

function shouldHydrateRegistryAssetProvenance(item){
    if(!item || typeof item !== 'object') return false;
    if(item.provenance && typeof item.provenance === 'object' && !Array.isArray(item.provenance)) return false;
    if(item.has_provenance === false) return false;
    return Boolean(String(item.id || item.asset_id || '').trim());
}

async function hydrateRegistryAssetProvenance(assetId, assetHint=null){
    const id = String(assetId || '').trim();
    if(!id || typeof assetManagerApi.getRegistryAssetProvenance !== 'function') return;
    const known = assetHint || (registryDetail?.id === id ? registryDetail
        : (registryAssets.find(entry => entry.id === id)
            || detailViewerState.items.find(entry => entry.id === id || detailMediaCanvasPersistId(entry) === id)
            || detailMediaCanvasItems().find(entry => entry.id === id || detailMediaCanvasPersistId(entry) === id)));
    if(known && !shouldHydrateRegistryAssetProvenance(known)) return;
    try {
        const response = await assetManagerApi.getRegistryAssetProvenance(id);
        if(!response || !response.ok) return;
        const data = await response.json().catch(() => null);
        const provenance = data?.provenance;
        if(!provenance || typeof provenance !== 'object' || Array.isArray(provenance)) return;
        const current = registryDetail?.id === id ? registryDetail
            : (registryAssets.find(entry => entry.id === id)
                || detailViewerState.items.find(entry => entry.id === id || detailMediaCanvasPersistId(entry) === id)
                || detailMediaCanvasItems().find(entry => entry.id === id || detailMediaCanvasPersistId(entry) === id));
        if(!current) return;
        mergeRegistryAssetUpdate({...current, provenance});
        if(detailViewerState.open){
            const patchProvenance = entry => (entry && (entry.id === id || detailMediaCanvasPersistId(entry) === id))
                ? {...entry, provenance}
                : entry;
            detailViewerState.items = (detailViewerState.items || []).map(patchProvenance);
            detailViewerState.mediaCanvasItems = (detailViewerState.mediaCanvasItems || []).map(patchProvenance);
            const activeItem = detailViewerState.items[detailViewerState.index] || {};
            const isActiveInViewer = detailViewerState.id === id
                || detailViewerState.mediaCanvasActiveId === id
                || detailMediaCanvasPersistId(activeItem) === id;
            if(isActiveInViewer && !isDetailTextEditingActive()) renderDetailViewer();
        } else if(selectedRegistryAssetId === id){
            if(!syncRegistrySelectionViews(true)) render();
        }
    } catch(_err){
        // 普通资产无来源链（404）或离线时静默忽略，不打断详情展示。
    }
}

export { syncRelatedAssetIntoDetailViewer, shouldHydrateRegistryAssetProvenance, hydrateRegistryAssetProvenance };
