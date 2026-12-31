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

import {gwCall} from './domain-gate.js';
import {registryManagerViewMounted} from './registry-filters-group.js';
import {customAssetLibraryItems} from './registry-filters-tree.js';
import {beginRegistryPreviewInteraction, syncRegistryCardsInPlace} from './registry-grid-source.js';
import {assetBoardById, root} from './registry-session.js';
import {registryAssets} from './registry-state-group.js';
import {activeTab, registrySelectedIds} from './registry-state-structure.js';

function registryActiveSelectedIds(board=assetBoardById(activeTab)){
    const available = new Set((board?.system === false ? customAssetLibraryItems(board) : registryAssets).map(item => item.id));
    return [...registrySelectedIds].filter(id => available.has(id));
}
function withRegistryPreviewInteraction(operation){
    const release = beginRegistryPreviewInteraction();
    let result;
    try { result = operation(); }
    catch(error){ release(); throw error; }
    return Promise.resolve(result).finally(release);
}
function syncRegistrySelectionViews(keepDetailScroll=false){
    // 【修复浏览刷新】选中态+详情面板的就地轻量同步（syncRegistryCardsInPlace 模式）：
    // 视图未挂载或网格无卡片时返回 false，由调用方决定是否整树 render()。
    if(!registryManagerViewMounted()) return false;
    if(!root.querySelector('[data-registry-card]')) return false;
    syncRegistryCardsInPlace();
    gwCall('preview', 'refreshRegistryDetailPanelDom', keepDetailScroll);
    return true;
}
function prioritizedRegistryPreviewCall(action, ...args){
    return withRegistryPreviewInteraction(() => gwCall('preview', action, ...args));
}
function registrySelectedAssets(board=assetBoardById(activeTab)){
    const ids = new Set(registryActiveSelectedIds(board));
    // Selection must resolve against the currently visible library. Custom
    // libraries are filtered views over the same registry records, but using
    // the global list here drops their selected items from structure actions.
    const source = board?.system === false ? customAssetLibraryItems(board) : registryAssets;
    return source.filter(item => ids.has(item.id));
}

export { prioritizedRegistryPreviewCall, registryActiveSelectedIds, registrySelectedAssets };
export { syncRegistrySelectionViews, withRegistryPreviewInteraction };
