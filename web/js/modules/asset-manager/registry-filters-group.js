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

import {GW_DEFERRED} from './state.js';
import {DETAIL_COPY_BTN_STYLE, REGISTRY_CACHE_MAX_SIZE} from './registry-constants.js';
import {assetFileExtension, deletingAssetIds, dismissedInterruptedJobIds, escapeAttr, escapeHtml, registryFacetCompact, registryProjectAssetCounts} from './registry-helpers.js';
import {assetBoardById, registryAssetsQueryCache, root} from './registry-session.js';
import {activeAssetCategoryId, activeAssetClassFilter, detailViewerState, registryAssets, registryDetail, registryProjectFilterId, selectedAssetIds, selectedCanvasAssetIds, selectedLocalIds, selectedPromptIds, selectedRegistryAssetId, selectedWorkflowIds, setRegistryAssets, setRegistryDetail} from './registry-state-group.js';
import {activeProjectId, activeTab, assetManageMode, boardSourceSelection, canvasAssetManageMode, indexRetryInFlight, interruptedIndexJobState, localUploadManageMode, projects, promptManageMode, registryAssetStructures, registryDockSpaceObserver, registryPrefetchAbortController, registryPrincipal, registryRequestAbortController, registryStructureMutationId, registryStructureRemoveState, selectedLocalUploadIds, setRegistryDockSpaceObserver, setRegistryPrefetchAbortController, setRegistryRequestAbortController} from './registry-state-structure.js';
import {registryCollapsedGroupIds, registryGroupMode, registryLayout, registryPrincipalLoading} from './registry-state.js';

function syncRegistryFacetLayout(){
    const panel = document.getElementById('registryFacetPopover');
    if(!panel) return;
    if(registryFacetCompact.matches){
        panel.setAttribute('popover', 'auto');
    }else{
        if(panel.matches(':popover-open')) panel.hidePopover();
        panel.removeAttribute('popover');
    }
}
function canAddRegistryAssetToCanvas(){
    if(registryPrincipalLoading) return false;
    const role = String(registryPrincipal?.role || '').trim().toLowerCase();
    return Boolean(registryPrincipal?.local_mode) || ['editor','admin'].includes(role);
}
function registryProjectAssetCount(projOrId){
    const projId = typeof projOrId === 'object' && projOrId ? (projOrId.id || projOrId.project_id) : String(projOrId || '');
    const proj = typeof projOrId === 'object' && projOrId ? projOrId : projects.find(item => item.id === projId);
    if(registryProjectAssetCounts.has(projId)){
        return registryProjectAssetCounts.get(projId);
    }
    if(typeof proj?.asset_count === 'number' && Number.isFinite(proj.asset_count)){
        return proj.asset_count;
    }
    return 0;
}
function normalizeRegistryAsset(item={}){
    const metadata = item.metadata && typeof item.metadata === 'object' ? item.metadata : {};
    const classification = metadata.classification && typeof metadata.classification === 'object'
        ? metadata.classification
        : (metadata.classification === null ? {} : (metadata.classification || {}));
    const assetId = String(item.id || item.asset_id || '').trim();

    // /media 端点回读真实文件，构造回读地址，不再留空 src。
    const localMediaUrl = !item.is_remote && assetId && (item.storage_root_id || item.stored_name)
        ? `/api/asset-registry/assets/${encodeURIComponent(assetId)}/media`
        : '';
    const size = Number(item.size ?? item.size_bytes ?? 0);
    return {
        ...item,
        url:item.latest_image_version_url || item.public_url || item.url || localMediaUrl,
        size:Number.isFinite(size) ? size : 0,
        classification:metadata.classification || metadata.classification === null
            ? classification
            : (metadata.classification || metadata?.classification || {}),
        created_at:Number(item.created_at || 0),
    };
}
function registryRelatedAssetIds(item={}){
    return (Array.isArray(item?.related_assets) ? item.related_assets : [])
        .map(asset => String(asset?.id || asset?.asset_id || '').trim())
        .filter(Boolean);
}
function setRegistryAssetCache(key, value){
    if(registryAssetsQueryCache.size >= REGISTRY_CACHE_MAX_SIZE){
        const firstKey = registryAssetsQueryCache.keys().next().value;
        if(firstKey !== undefined) registryAssetsQueryCache.delete(firstKey);
    }
    registryAssetsQueryCache.set(key, value);
}
function abortRegistryAssetRequests(){
    registryRequestAbortController?.abort?.();
    setRegistryRequestAbortController(null);
    registryPrefetchAbortController?.abort?.();
    setRegistryPrefetchAbortController(null);
}
function beginRegistryAssetRequest(){
    registryRequestAbortController?.abort?.();
    setRegistryRequestAbortController(typeof AbortController === 'function' ? new AbortController() : null); if(typeof GW_DEFERRED !== 'undefined') GW_DEFERRED.governance?.cancelGovernanceSuggestions?.();
    return registryRequestAbortController?.signal;
}
function registryAppendDomContext(){
    // 【修复滚动跳顶】快路径仅限网格布局且未启用分组：追加在网格末尾不会移动视口，
    // 无需整树渲染、无需滚动恢复；列表/分组布局存在组序语义，退回既有 render() 路径。
    if(registryLayout === 'list') return null;
    if(registryGroupMode !== 'none') return null;
    if(registryAssetStructures.size) return null;
    const board = assetBoardById(activeTab);
    if(activeTab !== 'registry' && board?.system !== false) return null;
    const scrollRoot = root.querySelector('.registry-assets-scroll');
    if(!scrollRoot) return null;
    const grid = scrollRoot.querySelector('.registry-grid');
    if(!grid) return null;
    if(!grid.classList.contains('registry-grid-virtualized')) return {scrollRoot, grid};
    return {scrollRoot, grid, virtual:true};
}
function registryManagerViewMounted(){
    // 当前挂载视图是否与 activeTab 匹配的注册表家族视图（注册表页/自定义看板）。
    // 跨页签调用（如全局搜索切到注册表页）时返回 false，交由调用方整树渲染。
    if(activeTab === 'registry') return Boolean(root.querySelector('.registry-nav'));
    const board = assetBoardById(activeTab);
    if(board?.system === false) return Boolean(root.querySelector('.library-board-nav'));
    return false;
}
function registrySyncDomContext(){
    // 仅当注册表标签页（或自定义看板）处于前台且网格中已有卡片时，才允许 DOM 前插；
    // 其他标签页/空结果占位返回 null，由调用方退化为“只合并数据模型”。
    const board = assetBoardById(activeTab);
    if(activeTab !== 'registry' && board?.system !== false) return null;
    const scrollRoot = root.querySelector('.registry-assets-scroll');
    if(!scrollRoot) return null;
    const firstCard = scrollRoot.querySelector('[data-registry-card]');
    if(!firstCard) return null;
    return {scrollRoot, firstCard};
}
function registryAssetExtension(item={}){
    const existing = assetFileExtension(item);
    if(existing) return existing;
    const source = String(item.display_path || item.canonical_relpath || item.relative_path || item.metadata?.original_filename || item.metadata?.file_name || item.metadata?.filename || '').split('?')[0].split('#')[0];
    const match = source.toLowerCase().match(/\.([a-z0-9]+)$/);
    if(match) return match[1];
    return String(item.metadata?.extension || item.metadata?.file_extension || '').trim().toLowerCase().replace(/^\./, '');
}
function renderRegistryVersionStructureRemoveButton(structure, current, className=''){
    const busy = registryStructureMutationId === structure.id || (registryStructureRemoveState.busy && registryStructureRemoveState.structureId === structure.id);
    const name = current?.name || '当前版本结构';
    return `<button type="button" class="registry-structure-remove ${escapeAttr(className)}" data-registry-structure-remove="${escapeAttr(structure.id)}" title="解除版本结构" aria-label="解除版本结构：${escapeAttr(name)}" ${busy ? 'disabled' : ''}><i data-lucide="unlink"></i></button>`;
}
function renderRegistryGroupStructureRemoveButton(structure, current, className=''){
    const busy = registryStructureMutationId === structure.id || (registryStructureRemoveState.busy && registryStructureRemoveState.structureId === structure.id);
    const name = current?.name || '当前素材组';
    return `<button type="button" class="registry-structure-remove registry-structure-group-remove ${escapeAttr(className)}" data-registry-structure-remove="${escapeAttr(structure.id)}" title="解组" aria-label="解组：${escapeAttr(name)}" ${busy ? 'disabled' : ''}><i data-lucide="ungroup"></i></button>`;
}
function renderRegistryStructureCoverflowButton(structure, className=''){
    const label = structure?.structure_type === 'group' ? '打开当前组 Coverflow' : '打开当前版本 Coverflow';
    return `<button type="button" class="registry-structure-coverflow ${escapeAttr(className)}" data-registry-structure-coverflow="${escapeAttr(structure?.id || '')}" title="${label}" aria-label="${label}"><i data-lucide="images"></i></button>`;
}
function isRegistryAssetDeleting(assetId=''){
    return Boolean(assetId) && deletingAssetIds.has(String(assetId));
}
function renderRegistryIndexInterruptedBanner(){
    if(!interruptedIndexJobState || (interruptedIndexJobState.jobId && dismissedInterruptedJobIds.has(interruptedIndexJobState.jobId))){
        return '';
    }
    return `<div class="registry-bootstrap-error" role="alert" data-registry-index-interrupted="${escapeAttr(interruptedIndexJobState.jobId || '')}" style="min-width:0;flex-wrap:wrap;gap:8px"><i data-lucide="alert-triangle"></i><span style="min-width:0;flex:1 1 200px">上次索引已中断，点击重新扫描/继续</span><button class="hw-btn btn-size-sm" type="button" data-registry-index-retry${indexRetryInFlight ? ' disabled' : ''}>${indexRetryInFlight ? '正在重启扫描…' : '重新扫描/继续'}</button><button class="hw-btn btn-size-sm" type="button" data-registry-index-interrupted-dismiss aria-label="关闭中断提示">忽略</button></div>`;
}
function normalizeRegistryContentLabels(item={}){
    const raw = Array.isArray(item?.content_labels) ? item.content_labels : [];
    const auto = [];
    const confirmed = [];
    const rejected = [];
    const seen = new Set();
    raw.forEach(entry => {
        if(!entry || typeof entry !== 'object') return;
        const label = String(entry.label || '').trim();
        if(!label) return;
        const key = label.toLowerCase();
        if(seen.has(key)) return;
        seen.add(key);
        const status = String(entry.status || '').trim().toLowerCase();
        const confidence = typeof entry.confidence === 'number' && Number.isFinite(entry.confidence)
            ? entry.confidence
            : null;
        const normalized = {
            label,
            status,
            source: String(entry.source || '').trim(),
            confidence,
            model: entry.model ? String(entry.model) : '',
            updated_at: entry.updated_at ? String(entry.updated_at) : '',
        };
        if(status === 'auto') auto.push(normalized);
        else if(status === 'confirmed') confirmed.push(normalized);
        else if(status === 'rejected') rejected.push(normalized);
    });
    return {auto, confirmed, rejected};
}
function findRegistryAssetForContentLabels(assetId){
    const id = String(assetId || '').trim();
    if(!id) return null;
    if(registryDetail && String(registryDetail.id || registryDetail.asset_id || '') === id) return registryDetail;
    const inViewer = Array.isArray(detailViewerState?.items)
        ? detailViewerState.items.find(item => String(item?.id || item?.asset_id || '') === id)
        : null;
    if(inViewer) return inViewer;
    return registryAssets.find(item => String(item?.id || item?.asset_id || '') === id) || null;
}
function applyRegistryContentLabelsUpdate(assetId, payload={}){
    const id = String(assetId || '').trim();
    if(!id) return;
    const nextVersion = Number(payload.version);
    const hasVersion = Number.isSafeInteger(nextVersion) && nextVersion >= 1;
    const nextLabels = Array.isArray(payload.content_labels) ? payload.content_labels : null;
    const patchItem = item => {
        if(!item || String(item.id || item.asset_id || '') !== id) return item;
        return {
            ...item,
            ...(hasVersion ? {version: nextVersion} : {}),
            ...(nextLabels ? {content_labels: nextLabels} : {}),
        };
    };
    setRegistryAssets(registryAssets.map(patchItem));
    if(registryDetail && String(registryDetail.id || registryDetail.asset_id || '') === id){
        setRegistryDetail(patchItem(registryDetail));
    }
    if(Array.isArray(detailViewerState?.items)){
        detailViewerState.items = detailViewerState.items.map(patchItem);
    }
    if(Array.isArray(detailViewerState?.mediaCanvasItems)){
        detailViewerState.mediaCanvasItems = detailViewerState.mediaCanvasItems.map(patchItem);
    }
}
function workflowProvenanceLinks(item){
    const metadata = item?.metadata || {}, source = metadata.source_context || {};
    if(!metadata.workflow_id) return '';
    const url = new URL('/static/pages/workflow.html', location.origin);
    url.searchParams.set('id', metadata.workflow_id);
    if(metadata.job_id) url.searchParams.set('job_id', metadata.job_id);
    if(source.project_id) url.searchParams.set('project_id', source.project_id);
    if(source.canvas_id) url.searchParams.set('canvas_id', source.canvas_id);
    return `<div class="registry-detail-block"><strong>生成来源</strong><div class="registry-linked-board-list"><a class="registry-linked-board-button" href="${escapeAttr(url.pathname + url.search)}">${metadata.job_id ? '查看来源工作流与任务' : '编辑来源工作流'}</a>${source.project_id ? `<a class="registry-linked-board-button" href="/static/pages/projects.html?project_id=${encodeURIComponent(source.project_id)}">返回来源项目</a>` : ''}</div></div>`;
}
function renderDetailCopyButton(kind, value, title = ''){
    const text = String(value || '').trim();
    if(!text || text === '未关联' || text === '位置不可用') return '';
    const labelTitle = title || (kind === 'path' ? '复制完整路径' : '复制完整 ID');
    return `<button type="button" class="asset-detail-copy-btn" data-detail-copy-btn data-detail-copy-kind="${escapeAttr(kind)}" data-detail-copy-value="${escapeAttr(text)}" title="${escapeAttr(labelTitle)}" aria-label="${escapeAttr(labelTitle)}" style="${DETAIL_COPY_BTN_STYLE}"><span data-detail-copy-label>复制</span></button>`;
}
function marqueeTargetSelector(){
    if(activeTab === 'registry' || assetBoardById(activeTab)?.system === false) return '[data-registry-card]';
    if(activeTab === 'assets' && assetManageMode) return '[data-asset-card]';
    if(activeTab === 'prompts' && promptManageMode) return '[data-prompt-row]';
    if(activeTab === 'local' && localUploadManageMode) return '[data-localup-card]';
    if(activeTab === 'canvas-assets' && canvasAssetManageMode) return '[data-canvas-asset-card]';
    return '';
}
function syncRegistryDockSpace(content, dock){
    registryDockSpaceObserver?.disconnect?.();
    setRegistryDockSpaceObserver(null);
    if(!content) return;
    if(!dock){ content.style.removeProperty('--registry-dock-h'); return; }
    const apply = () => content.style.setProperty('--registry-dock-h', `${Math.ceil(dock.getBoundingClientRect().height)}px`);
    apply();
    if(typeof ResizeObserver !== 'function') return;
    setRegistryDockSpaceObserver(new ResizeObserver(apply));
    registryDockSpaceObserver.observe(dock);
}
function registryGroupHeaderMarkup(section={}, allowGroupCollapse=true){
    const mode = registryGroupMode;
    const groupId = String(section.id || '');
    const fullName = String(section.name ?? '');
    let visibleName = fullName;
    let titleHint = '';
    if(mode === 'folder'){
        const pathWithoutTrailingSeparators = fullName.replace(/[\\/]+$/, '');
        if(pathWithoutTrailingSeparators){
            const lastSeparator = Math.max(pathWithoutTrailingSeparators.lastIndexOf('/'), pathWithoutTrailingSeparators.lastIndexOf('\\'));
            visibleName = pathWithoutTrailingSeparators.slice(lastSeparator + 1);
        }
        if(visibleName !== fullName) titleHint = ` title="${escapeAttr(fullName)}"`;
    }
    const collapsed = allowGroupCollapse && ['source','folder','custom'].includes(mode)
        && typeof registryCollapsedGroupIds !== 'undefined'
        && Array.isArray(registryCollapsedGroupIds?.[mode])
        && registryCollapsedGroupIds[mode].includes(groupId);
    const titleMarkup = `<span class="registry-group-title"><i data-lucide="${escapeAttr(section.icon || 'folder')}" aria-hidden="true"></i><strong${titleHint}>${escapeHtml(visibleName)}</strong><em>${section.items.length}</em></span>`;
    const toggle = allowGroupCollapse && Boolean(section.name) && ['source','folder','custom'].includes(mode)
        ? `<button type="button" class="registry-group-collapse-toggle" data-registry-group-toggle data-registry-group-mode="${escapeAttr(mode)}" data-registry-group-id="${escapeAttr(groupId)}" aria-expanded="${collapsed ? 'false' : 'true'}" aria-label="${collapsed ? '展开' : '收起'}${escapeAttr(fullName)}"><svg class="registry-group-collapse-icon lucide lucide-${collapsed ? 'chevron-right' : 'chevron-down'}" data-lucide="${collapsed ? 'chevron-right' : 'chevron-down'}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${collapsed ? 'm9 18 6-6-6-6' : 'm6 9 6 6 6-6'}"></path></svg>${titleMarkup}</button>`
        : titleMarkup;
    return `<header class="registry-grid-group-header" role="heading" aria-level="3">${toggle}</header>`;
}
function readWorkbenchAssetContext() {
    const tab = String(activeTab || 'registry');
    let selected = [];
    if (tab === 'workflows') selected = [...selectedWorkflowIds];
    else if (tab === 'prompts') selected = [...selectedPromptIds];
    else if (tab === 'local') selected = localUploadManageMode ? [...selectedLocalUploadIds] : [...selectedLocalIds];
    else if (tab === 'canvas-assets') selected = [...selectedCanvasAssetIds];
    else selected = [...selectedAssetIds];
    const filters = { tab };
    const projectId = String(activeProjectId || registryProjectFilterId || '');
    if (projectId && projectId !== '__all__') filters.projectId = projectId;
    if (activeAssetCategoryId) filters.category = String(activeAssetCategoryId);
    if (activeAssetClassFilter) filters.classFilter = String(activeAssetClassFilter);
    return {
        page: '资产库',
        projectId: projectId && projectId !== '__all__' ? projectId : null,
        episodeId: null,
        stage: null,
        selectedAssetIds: selected.map(String),
        selectedNodeIds: [],
        activeTaskIds: [],
        filters,
    };
}
function mergeRegistryAssetUpdate(updated={}){
    if(!updated?.id) return;
    const normalized = normalizeRegistryAsset(updated);
    setRegistryAssets(registryAssets.map(item => item.id === normalized.id ? {...item,...normalized} : item));
    if(selectedRegistryAssetId === normalized.id) ((__gw_new) => (setRegistryDetail(__gw_new), __gw_new))(normalized);
    if(detailViewerState.open && detailViewerState.source === 'registry'){
        const index = detailViewerState.items.findIndex(item => item.id === normalized.id);
        if(index >= 0) detailViewerState.items[index] = {...detailViewerState.items[index], ...normalized};
    }
}
function customAssetLibraryIncludesAsset(board,item={}){
    if(!board || board.system !== false || !item?.id) return false;
    const kinds = new Set(Array.isArray(board.kinds) ? board.kinds : []);
    const extensions = new Set(Array.isArray(board.extensions) ? board.extensions : []);
    const categoryMatch = board.preset === 'other' || kinds.has(String(item.kind || '')) || extensions.has(registryAssetExtension(item));
    if(!categoryMatch) return false;
    const itemSourceId = String(item.storage_root_id || item.root_id || '');
    if(board.sourceBoard) return itemSourceId === String(board.rootId || '');
    const sources = Array.isArray(board.sources) ? board.sources : [];
    const sourceIds = new Set([...sources.map(source => source.id), ...(board.excludedSourceIds || [])].map(String));
    const visibleSourceIds = new Set(sources.filter(source => !source.hidden).map(source => String(source.id)));
    if(sourceIds.has(itemSourceId)) return visibleSourceIds.has(itemSourceId);
    // 【修复资源库归属】未绑定任何可见路径/来源的资源库不再自动收纳全部同类未认领素材：
    // 只显示明确绑定来源的素材，未绑定路径时依赖空状态提示。
    if(!board.sourceBoard && !sources.some(source => !source.hidden)) return false;
    return !board.automaticHidden;
}
function customAssetLibraryBaseItems(board, options={}){
    const kinds = new Set(Array.isArray(board?.kinds) ? board.kinds : []);
    const extensions = new Set(Array.isArray(board?.extensions) ? board.extensions : []);

    const ignoreSourceSelection = Boolean(options.ignoreSourceSelection);
    const sourceId = ignoreSourceSelection ? '' : (board?.sourceBoard ? String(board.rootId || '') : (boardSourceSelection[board?.id] || ''));
    const sources = Array.isArray(board?.sources) ? board.sources : [];
    const sourceIds = new Set([...sources.map(source => source.id), ...(board?.excludedSourceIds || [])]);
    const visibleSourceIds = new Set(sources.filter(source => !source.hidden).map(source => String(source.id)));
    return (options.items || registryAssets).filter(item => {
        const categoryMatch = board?.preset === 'other' || kinds.has(String(item.kind || '')) || extensions.has(registryAssetExtension(item));
        if(!categoryMatch) return false;
        const itemSourceId = String(item.storage_root_id || item.root_id || '');
        if(sourceId === '__automatic__') return !board?.automaticHidden && !sourceIds.has(itemSourceId) && Boolean(board?.sourceBoard || sources.some(source => !source.hidden));
        if(sourceId){
            if(board?.sourceBoard) return itemSourceId === sourceId || String(board.rootId || '') === itemSourceId;
            return visibleSourceIds.has(sourceId) && itemSourceId === sourceId;
        }
        return customAssetLibraryIncludesAsset(board,item);
    });
}

export { abortRegistryAssetRequests, applyRegistryContentLabelsUpdate, beginRegistryAssetRequest };
export { canAddRegistryAssetToCanvas, customAssetLibraryBaseItems, customAssetLibraryIncludesAsset };
export { findRegistryAssetForContentLabels, isRegistryAssetDeleting, marqueeTargetSelector };
export { mergeRegistryAssetUpdate, normalizeRegistryAsset, normalizeRegistryContentLabels };
export { readWorkbenchAssetContext, registryAppendDomContext, registryAssetExtension, registryGroupHeaderMarkup };
export { registryManagerViewMounted, registryProjectAssetCount, registryRelatedAssetIds, registrySyncDomContext };
export { renderDetailCopyButton, renderRegistryGroupStructureRemoveButton, renderRegistryIndexInterruptedBanner };
export { renderRegistryStructureCoverflowButton, renderRegistryVersionStructureRemoveButton, setRegistryAssetCache };
export { syncRegistryDockSpace, syncRegistryFacetLayout, workflowProvenanceLinks };
