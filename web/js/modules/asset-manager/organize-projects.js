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

import { activeProjectId, apiJsonResponse, assetTreeExpanded, ensureAssetTreeProjectData, escapeHtml, projectBoard, projects, registryAspect, registryCardSize, registryLayout, registryProjectFilterId, registrySelectedIds, registrySimple, registryVisibleAssets, render, renderAssetTreePanel, renderRegistryAssetSections, renderRegistryFilterChips, renderRegistryPagination, renderRegistrySelectionBar, root, selectedProjectEntityId, setActiveProjectId, setProjectBoard, setSelectedProjectEntityId } from '../asset-manager.js';
import assetManagerApi from './api.js';

async function loadProjectBoard(projectId=activeProjectId, renderNow=true){
    setActiveProjectId(projectId || '');
    if(!activeProjectId){ setProjectBoard(null); if(renderNow) render(); return; }
    setProjectBoard(await apiJsonResponse(assetManagerApi.getRegistryProject(activeProjectId)));
    const entities = projectBoard?.entities || [];
    if(selectedProjectEntityId && !entities.some(item => item.id === selectedProjectEntityId)) setSelectedProjectEntityId('');
    if(!selectedProjectEntityId && entities.length) setSelectedProjectEntityId(entities[0].id);
    if(renderNow) render();
}

function projectStatusLabel(status='pending'){
    return {pending:'待处理',in_progress:'进行中',approved:'已通过',blocked:'已阻塞'}[status] || status;
}

function renderProjectManager(){
    const embeddedVault = document.documentElement.classList.contains('vault-shell-embedded');
    const selectedProject = (registryProjectFilterId && registryProjectFilterId !== '__all__')
        ? (projects.find(item => item.id === registryProjectFilterId) || projectBoard?.project || null)
        : null;
    const project = selectedProject || projectBoard?.project || projects.find(item => item.id === activeProjectId) || null;
    const entities = selectedProject ? (projectBoard?.entities || []) : [];
    const visible = registryVisibleAssets();
    root.innerHTML = `${renderAssetTreePanel()}
    <section class="asset-panel asset-content registry-content registry-layout-${registryLayout} registry-aspect-${registryAspect} ${registrySimple ? 'registry-simple' : ''} ${registrySelectedIds.size ? 'manage-on' : ''}" style="--registry-card-size:${registryCardSize}px">
        ${embeddedVault ? '' : `<div class="content-toolbar"><div class="content-heading"><strong>${escapeHtml(selectedProject?.name || '全部项目素材')}</strong><span>${selectedProject ? `${entities.length} 个条目 · ${Number(selectedProject?.asset_count || 0)} 个素材 · ` : ''}当前显示 ${visible.length} 项</span></div><div class="asset-tools"><button class="hw-btn" type="button" data-project-proxy-settings ${selectedProject?'':'disabled'}><i data-lucide="film"></i><span>代理设置</span></button><button class="hw-btn" type="button" data-project-template ${selectedProject?'':'disabled'}><i data-lucide="settings-2"></i><span>模板设置</span></button><button class="hw-btn" type="button" data-project-add-entity ${selectedProject?'':'disabled'}><i data-lucide="plus"></i><span>新增条目</span></button></div></div>`}
        ${renderRegistryFilterChips()}
        <div class="content-scroll registry-assets-scroll" data-registry-zoom-area>${renderRegistryAssetSections(visible, null, selectedProject ? '该项目暂无素材。' : '全部项目暂无素材。')}${renderRegistryPagination()}</div>
        ${renderRegistrySelectionBar(null)}
    </section>`;
    if(selectedProject?.id){
        if(!assetTreeExpanded.has('system:projects')){
            assetTreeExpanded.add('system:projects');
            assetTreeExpanded.add(`system:projects:${selectedProject.id}`);
        }
        void ensureAssetTreeProjectData(selectedProject.id);
    }
}

export { loadProjectBoard, projectStatusLabel, renderProjectManager };
