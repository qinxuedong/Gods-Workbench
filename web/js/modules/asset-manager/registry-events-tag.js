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

import assetManagerApi from './api.js';
import {gwCall} from './domain-gate.js';
import {syncRegistryFacetLayout} from './registry-filters-group.js';
import {assetLibraryVersionForItem} from './registry-filters-source.js';
import {apiJsonResponse, setStatus} from './registry-filters-tree.js';
import {render} from './registry-filters-virtual.js';
import {toggleRegistryCardMetaTag} from './registry-grid-board.js';
import {syncRegistryCardsInPlace} from './registry-grid-source.js';
import {syncRegistryMetaTagsPanelDom} from './registry-grid.js';
import {registryFacetCompact} from './registry-helpers.js';
import {root} from './registry-session.js';
import {setSelectedCanvasAssetId} from './registry-state-group.js';
import {setAvatarRegisterProvider, setCanvasAssetSort} from './registry-state-structure.js';
import {assetLibrary, setAssetLibrary, setAssetMoveTarget, setLocalCaptionModel, setLocalCaptionProvider, setPendingBatchDelete} from './registry-state.js';

registryFacetCompact.addEventListener('change', syncRegistryFacetLayout);
document.addEventListener('change', event => {
    // 客户端来源目录只保存在客户端本机，不进入服务器 storage settings。
    const input = event.target?.closest?.('#clientUploadSourceDir');
    if(!input) return;
    void gwCall('upload', 'saveClientUploadSourceDir', String(input.value || '').trim());
});
root.addEventListener('change', event => {
    const metaTagCheckbox = event.target?.closest?.('[data-registry-meta-tag-checkbox]');
    if(metaTagCheckbox){
        const tagId = metaTagCheckbox.dataset.registryMetaTagCheckbox || '';
        const result = toggleRegistryCardMetaTag(tagId, Boolean(metaTagCheckbox.checked));
        if(!result.ok) metaTagCheckbox.checked = !metaTagCheckbox.checked;
        syncRegistryMetaTagsPanelDom();
        if(typeof syncRegistryCardsInPlace === 'function') syncRegistryCardsInPlace();
        render();
        return;
    }
    const lutImportInput = event.target.closest?.('[data-lut-import-input]');
    if(lutImportInput){
        const files = lutImportInput.files;
        if(files?.length) void gwCall('lut', 'importLutFiles', files);
        lutImportInput.value = '';
        return;
    }
    const inlineLocalUploadName = event.target.closest?.('[data-localup-inline-name]');
    if(inlineLocalUploadName){
        gwCall('upload', 'saveLocalUploadInlineName', inlineLocalUploadName.dataset.localupInlineName || '', inlineLocalUploadName.value || '').catch(err => setStatus(err.message || '保存失败'));
        return;
    }
    const inlineAssetName = event.target.closest?.('[data-asset-inline-name]');
    if(inlineAssetName){
        gwCall('settings', 'saveAssetInlineName', inlineAssetName.dataset.assetInlineName || '', inlineAssetName.value || '').catch(err => setStatus(err.message || '保存失败'));
        return;
    }
    const inlineWorkflowName = event.target.closest?.('[data-workflow-inline-name]');
    if(inlineWorkflowName){
        const itemId = inlineWorkflowName.dataset.workflowInlineName || '';
        apiJsonResponse(assetManagerApi.updateAssetLibraryItem(itemId, {name:inlineWorkflowName.value || '', expected_version:assetLibraryVersionForItem(itemId)})).then(data => {
            setAssetLibrary(data.library || assetLibrary);
            render();
            setStatus('已保存工作流名称');
        }).catch(err => setStatus(err.message || '保存失败'));
        return;
    }
    if(event.target?.id === 'canvasAssetSort'){
        setCanvasAssetSort(event.target.value || 'canvas_asc');
        setSelectedCanvasAssetId('');
        render();
    }
    if(event.target?.id === 'assetMoveTarget'){
        setAssetMoveTarget(event.target.value || '');
        setPendingBatchDelete('');
        render();
    }
    if(event.target?.id === 'localCaptionProvider'){
        setLocalCaptionProvider(event.target.value || '');
        setLocalCaptionModel('');
        gwCall('settings', 'normalizeLocalCaptionSettings');
        gwCall('settings', 'writeLocalCaptionSettings');
        render();
    }
    if(event.target?.id === 'localCaptionModel'){
        setLocalCaptionModel(event.target.value || '');
        gwCall('settings', 'writeLocalCaptionSettings');
        render();
    }
    const avatarProvider = event.target.closest?.('[data-avatar-provider]');
    if(avatarProvider){
        setAvatarRegisterProvider(avatarProvider.value || '');
        render();
    }
});
