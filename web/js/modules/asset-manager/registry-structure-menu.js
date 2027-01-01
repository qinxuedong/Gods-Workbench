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

import {registryOwningStructures} from './registry-filters-folder.js';
import {areRegistryStructureSameTypeAssets, refreshIcons} from './registry-filters-rack.js';
import {registrySelectedAssets} from './registry-selection-board.js';
import {registrySelectionRelationState} from './registry-selection.js';
import {assetBoardById} from './registry-session.js';
import {activeTab, registrySelectedIds, setRegistryStructureMenu} from './registry-state-structure.js';

function closeRegistryStructureMenu(){
    setRegistryStructureMenu(null);
    document.querySelector('[data-registry-structure-menu]')?.remove();
}
function renderRegistryStructureContextMenu(assetIds=[], options={}){
    const count = assetIds.length;
    const sameTypeMergeable = options.sameTypeMergeable !== undefined
        ? Boolean(options.sameTypeMergeable)
        : (options.imageOnly !== false);
    const owning = options.owning || {version:null, group:null};
    const related = Boolean(options.related);
    const versionStructure = owning.version || null;
    const groupStructure = owning.group || null;
    const versionDisabled = sameTypeMergeable ? '' : ' disabled';
    const versionLabel = versionStructure ? '解除版本结构' : '合并为版本结构';
    const versionHint = versionStructure ? '移出该版本结构，保留其余成员' : (sameTypeMergeable ? '切换最终版本' : '仅支持至少两项同类型素材');
    const groupLabel = groupStructure ? '解除组结构' : '合并为组结构';
    const groupHint = groupStructure ? '移出该组结构，保留其余成员' : (sameTypeMergeable ? '叠放缩略图，双击进入组 Coverflow' : '仅支持至少两项同类型素材');
    const relationLabel = related ? '解除关联结构' : '合并为关联结构';
    const relationHint = related ? '断开选中素材之间的关联' : '建立素材互相关联';
    // 解除态统一用 unlink 图标，与底部批量栏的解除按钮保持同一视觉语言。
    const versionIcon = versionStructure ? 'unlink' : 'git-branch';
    const groupIcon = groupStructure ? 'unlink' : 'layers-2';
    const relationIcon = related ? 'unlink' : 'link-2';
    return `<div class="registry-structure-context-menu" data-registry-structure-menu role="menu" aria-label="合并已选素材">
        <div class="registry-structure-context-title"><i data-lucide="layers-3"></i><span><b>${count}</b> 项素材</span></div>
        <button type="button" role="menuitem" data-registry-structure-${versionStructure ? 'release' : 'create'}="version"${versionStructure ? '' : versionDisabled}><i data-lucide="${versionIcon}"></i><span>${versionLabel}</span><small>${versionHint}</small></button>
        <button type="button" role="menuitem" data-registry-structure-${related ? 'release' : 'create'}="relation"><i data-lucide="${relationIcon}"></i><span>${relationLabel}</span><small>${relationHint}</small></button>
        <button type="button" role="menuitem" data-registry-structure-${groupStructure ? 'release' : 'create'}="group"${groupStructure ? '' : versionDisabled}><i data-lucide="${groupIcon}"></i><span>${groupLabel}</span><small>${groupHint}</small></button>
    </div>`;
}
function openRegistryStructureContextMenu(event){
    if(activeTab !== 'registry' && assetBoardById(activeTab)?.system !== false) return;
    const board = assetBoardById(activeTab);
    const selected = registrySelectedAssets(board);
    if(selected.length < 2) return;
    const card = event.target?.closest?.('[data-registry-card]');
    if(card){
        if(!registrySelectedIds.has(String(card.dataset.registryCard || ''))) return;
    } else if(!event.target?.closest?.('.registry-grid, .registry-assets-scroll')){
        return;
    }
    event.preventDefault();
    event.stopPropagation();
    closeRegistryStructureMenu();
    const menuHost = document.createElement('div');
    const selectedIds = selected.map(item => item.id);
    const sameTypeMergeable = areRegistryStructureSameTypeAssets(selected);

    const owning = registryOwningStructures(selectedIds);
    const related = registrySelectionRelationState(selectedIds);
    menuHost.innerHTML = renderRegistryStructureContextMenu(selectedIds, {sameTypeMergeable, owning, related});
    const menu = menuHost.firstElementChild;
    if(!menu) return;
    document.body.appendChild(menu);
    const margin = 10;
    const bounds = menu.getBoundingClientRect();
    menu.style.left = `${Math.max(margin, Math.min(event.clientX, window.innerWidth - bounds.width - margin))}px`;
    menu.style.top = `${Math.max(margin, Math.min(event.clientY, window.innerHeight - bounds.height - margin))}px`;
    setRegistryStructureMenu({assetIds:selected.map(item => item.id), trigger:card});
    window.FloatingDismissal?.mark?.(menu, {kind:'popover', content:'self', trigger:card, close:closeRegistryStructureMenu});
    refreshIcons();
    requestAnimationFrame(() => menu.querySelector('button:not(:disabled)')?.focus({preventScroll:true}));
}

export { closeRegistryStructureMenu, openRegistryStructureContextMenu, renderRegistryStructureContextMenu };
