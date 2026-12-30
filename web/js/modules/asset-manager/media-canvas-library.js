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

import { mediaCanvasState } from './media-canvas-state.js';
import { activateDetailMediaCanvasItem } from './media-canvas-viewport-actions.js';
import { customBoardReferenceCanvases, detailMediaCanvasNaturalSize, snapDetailMediaCanvasValue } from './media-canvas-viewport.js';
import { detailMediaCanvasWorldPoint } from './media-canvas-viewport-render.js';
import { pushDetailMediaCanvasHistory, renderDetailMediaCanvasImageVersionHistory } from './media-canvas-annotations.js';
import { setDetailMediaCanvasRawObjectBox, setDetailMediaCanvasSelection } from './media-canvas-selection.js';
import { ASSET_DETAIL_MEDIA_LIBRARY_COLLAPSED_KEY, ASSET_DETAIL_MEDIA_LIBRARY_WIDTH_KEY, activeRegistryVisibleAssets, activeTab, apiJsonResponse, assetBoardById, assetThumb, boardFolderSelection, boardGroupSelection, boardReferenceCanvasSelection, boardSourceSelection, canvasAssetsData, customBoardFolderTree, detailActiveImageItem, detailMediaCanvasItems, detailMediaCanvasLibraryCollapsed, detailMediaCanvasLibraryRootItemsCache, detailMediaCanvasLibraryThumbSize, detailMediaCanvasLibraryWidth, detailMediaCanvasPersistId, detailMediaLibraryDragId, detailViewerState, detailViewerType, detailViewerUrl, escapeAttr, escapeHtml, gwSetDetailMediaCanvasLibraryWidth, normalizeRegistryAsset, refreshIcons, registryAssetExtension, registryAssetFolderPath, registryAssetMatchesFolder, registryAssets, registryBoardCustomGroups, registryDetail, registryFacets, registryTotal, root, setDetailMediaCanvasLibraryCollapsed, setDetailMediaLibraryDragId, setStatus } from '../asset-manager.js';
import { GW_DEFERRED } from './state.js';
import './media-canvas-events.js';
import assetManagerApi from './api.js';
import { customAssetLibraryAllItems } from './organize-libraries.js';
import { detailReferenceCanvasCoverflowAssets } from './coverflow-bridge.js';
import { renderDetailViewer, renderDetailViewerInspectorContent } from './preview-inspector-render.js';
import { detailViewerItems, detailViewerMetaRows, detailViewerTypeLabel } from './preview-inspector.js';
import { scheduleDetailMediaVideoDockPosition } from './preview-video.js';
import { detailViewerTags } from './tags.js';

function detailMediaCanvasInitialLibraryScope(originTab=activeTab){
    const board = assetBoardById(originTab);
    if(!board || board.system !== false) return 'all';
    const referenceId = boardReferenceCanvasSelection[board.id] || '';
    const groupId = boardGroupSelection[board.id] || '';
    const folder = boardFolderSelection[board.id] || '';
    const source = board.sourceBoard ? String(board.rootId || '') : (boardSourceSelection[board.id] || '');
    if(referenceId) return `reference:${referenceId}`;
    if(groupId) return `group:${groupId}`;
    if(folder) return `folder:${folder}`;
    if(source) return `source:${source}`;
    return 'all';
}

function detailMediaCanvasLibraryBaseItems(){
    const board = assetBoardById(detailViewerState.originTab);
    let values = detailViewerItems(detailViewerState.source);
    if(board?.system === false) values = customAssetLibraryAllItems(board);
    else if(detailViewerState.source === 'registry') values = activeRegistryVisibleAssets();
    else if(detailViewerState.source === 'canvas-asset' && registryAssets.length) values = registryAssets;
    const unique = new Map();
    values.filter(item => ['image','video'].includes(detailViewerType(detailViewerState.source,item))).forEach(item => unique.set(item.id,item));
    return [...unique.values()].slice(0,500);
}

function detailMediaCanvasLibraryScopeOptions(baseItems=detailMediaCanvasLibraryBaseItems()){
    const board = assetBoardById(detailViewerState.originTab);
    const options = [{value:'all',label:'全部素材',count:baseItems.length}];
    if(!board || board.system !== false) return options;
    const knownSourceIds = new Set([...(board.sources || []).map(source => source.id), ...(board.excludedSourceIds || [])]);
    if(!board.sourceBoard && !board.automaticHidden){
        const count = baseItems.filter(item => !knownSourceIds.has(String(item.storage_root_id || ''))).length;
        options.push({value:'source:__automatic__',label:'来源 / 自动归档',count});
    }
    (board.sources || []).filter(source => !source.hidden).forEach(source => {
        const count = baseItems.filter(item => String(item.storage_root_id || '') === source.id).length;
        options.push({value:`source:${source.id}`,label:`来源 / ${source.name}`,count});
    });
    const flattenFolders = (nodes,depth=0) => nodes.flatMap(node => [{value:`folder:${node.path}`,label:`文件夹 / ${'　'.repeat(depth)}${node.name}`,count:node.count},...flattenFolders(node.children || [],depth+1)]);
    options.push(...flattenFolders(customBoardFolderTree(baseItems)));
    const availableIds = new Set(baseItems.map(item => item.id));
    registryBoardCustomGroups(board).forEach(group => options.push({
        value:`group:${group.id}`, label:`分组 / ${group.name}`,
        count:(group.assetIds || []).filter(id => availableIds.has(id)).length,
    }));
    customBoardReferenceCanvases(board,baseItems).forEach(canvas => options.push({
        value:`reference:${canvas.id}`, label:`参考画布 / ${canvas.title || '未命名'}`, count:canvas.boardAssetCount,
    }));
    return options;
}

function detailMediaCanvasLibraryItems(){
    const board = assetBoardById(detailViewerState.originTab);
    const baseItems = detailMediaCanvasLibraryBaseItems();
    const storageOptions = detailMediaCanvasLibraryStorageOptions(baseItems);
    if(!storageOptions.some(option => option.value === detailViewerState.mediaCanvasLibraryStorageRootId)) detailViewerState.mediaCanvasLibraryStorageRootId = 'all';
    const libraryId = String(detailViewerState.mediaCanvasLibraryStorageRootId || '');
    let values = libraryId !== 'all' && detailMediaCanvasLibraryRootItemsCache.has(libraryId)
        ? [...detailMediaCanvasLibraryRootItemsCache.get(libraryId)]
        : baseItems;
    if(libraryId && libraryId !== 'all' && !detailMediaCanvasLibraryRootItemsCache.has(libraryId)) values = values.filter(item => String(item.storage_root_id || (item.storage_root_name ? `name:${item.storage_root_name}` : '')) === libraryId);
    const scope = String(detailViewerState.mediaCanvasLibraryScope || 'all');
    const [scopeType,...scopeParts] = scope.split(':');
    const scopeValue = scopeParts.join(':');
    if(board?.system === false && scope !== 'all'){
        if(scopeType === 'source'){
            const knownSourceIds = new Set([...(board.sources || []).map(source => source.id), ...(board.excludedSourceIds || [])]);
            values = values.filter(item => scopeValue === '__automatic__' ? !knownSourceIds.has(String(item.storage_root_id || '')) : String(item.storage_root_id || '') === scopeValue);
        } else if(scopeType === 'folder') values = values.filter(item => registryAssetMatchesFolder(item,scopeValue));
        else if(scopeType === 'group'){
            const ids = new Set((registryBoardCustomGroups(board).find(group => group.id === scopeValue)?.assetIds || []).map(String));
            values = values.filter(item => ids.has(item.id));
        } else if(scopeType === 'reference'){
            const ids = new Set((canvasAssetsData.items || []).filter(item => item.canvas_id === scopeValue).map(item => String(item.asset_id || '')).filter(Boolean));
            values = values.filter(item => ids.has(String(item.id || item.asset_id || '')));
        }
    }
    const query = String(detailViewerState.mediaCanvasLibraryQuery || '').trim().toLocaleLowerCase('zh-CN');
    if(query) values = values.filter(item => [item.name,registryAssetExtension(item),registryAssetFolderPath(item),item.storage_root_name,...(item.tags || []).map(tag => tag.name)].some(value => String(value || '').toLocaleLowerCase('zh-CN').includes(query)));
    const sort = detailViewerState.mediaCanvasLibrarySort || 'newest';
    values.sort((left,right) => {
        if(sort === 'name') return String(left.name || '').localeCompare(String(right.name || ''),'zh-Hans-CN',{numeric:true,sensitivity:'base'});
        if(sort === 'size_desc') return Number(right.size || 0)-Number(left.size || 0);
        const delta = Number(right.created_at || right.updated_at || 0)-Number(left.created_at || left.updated_at || 0);
        return sort === 'oldest' ? -delta : delta;
    });
    return values;
}

function detailMediaCanvasLibraryStorageOptions(baseItems=detailMediaCanvasLibraryBaseItems()){
    const counts = new Map();
    baseItems.forEach(item => {
        const id = String(item.storage_root_id || (item.storage_root_name ? `name:${item.storage_root_name}` : '')).trim();
        if(id) counts.set(id, (counts.get(id) || 0) + 1);
    });
    const options = [{value:'all',label:'全部素材库',count:registryTotal || baseItems.length}];
    const roots = new Map();
    (registryFacets.roots || []).forEach(root => {
        const id = String(root?.id || '').trim();
        if(!id) return;
        roots.set(id, {value:id,label:String(root.name || id),count:Number(root.count || counts.get(id) || 0)});
    });
    baseItems.forEach(item => {
        const name = String(item.storage_root_name || '').trim();
        const id = String(item.storage_root_id || (name ? `name:${name}` : '')).trim();
        if(!id) return;
        const current = roots.get(id) || {value:id,label:name || id,count:counts.get(id) || 0};
        if(!current.label || current.label === id) current.label = name || id;
        roots.set(id,current);
    });
    return options.concat([...roots.values()].sort((left,right) => left.label.localeCompare(right.label,'zh-Hans-CN',{numeric:true})));
}

function renderDetailMediaCanvasLibraryCards(values){
    const persisted = new Set(detailMediaCanvasItems().map(detailMediaCanvasPersistId).filter(Boolean));
    return values.map(item => {
        const persistId = String(item.asset_id || item.assetId || item.id || '');
        const onCanvas = persisted.has(persistId);
        const selected = detailViewerState.mediaCanvasLibrarySelectedId === item.id;
        const format = registryAssetExtension(item).toUpperCase() || detailViewerTypeLabel(detailViewerType(detailViewerState.source,item));
        return `<article class="${onCanvas ? 'is-on-canvas' : ''} ${selected ? 'is-selected' : ''}" draggable="true" data-detail-media-library-item="${escapeAttr(item.id)}" tabindex="0" title="单击选择，双击加入画布：${escapeAttr(item.name || '素材')}" aria-selected="${selected}"><div>${assetThumb(item)}</div><b>${escapeHtml(format)}</b><span>${escapeHtml(item.name || '未命名素材')}</span>${onCanvas ? '<small>画布内</small>' : ''}</article>`;
    }).join('') || '<div class="detail-empty"><span>当前范围没有匹配的图片或视频</span></div>';
}

function refreshDetailMediaCanvasLibraryGrid(){
    const values = detailMediaCanvasLibraryItems();
    const grid = document.querySelector('[data-detail-media-library-grid]');
    if(grid){
        const loading = detailViewerState.mediaCanvasLibraryStorageRootId !== 'all'
            && mediaCanvasState.detailMediaCanvasLibraryRootLoading === detailViewerState.mediaCanvasLibraryStorageRootId;
        grid.innerHTML = loading
            ? '<div class="detail-empty detail-media-library-loading"><i data-lucide="loader-2"></i><span>正在加载素材库…</span></div>'
            : renderDetailMediaCanvasLibraryCards(values);
    }
    const count = document.querySelector('[data-detail-media-library-count]');
    if(count) count.textContent = String(values.length);
    refreshIcons();
}

async function loadDetailMediaCanvasLibraryRoot(rootId){
    const id = String(rootId || '').trim();
    if(!id || id === 'all' || detailMediaCanvasLibraryRootItemsCache.has(id)) return;
    mediaCanvasState.detailMediaCanvasLibraryRootLoading = id;
    refreshDetailMediaCanvasLibraryGrid();
    try {
        const params = new URLSearchParams({limit:'500',sort:detailViewerState.mediaCanvasLibrarySort || 'newest',root_id:id});
        const data = await apiJsonResponse(assetManagerApi.getRegistryAssets(params.toString()));
        const items = (data.items || []).map(normalizeRegistryAsset).filter(item => ['image','video'].includes(detailViewerType('registry', item)));
        detailMediaCanvasLibraryRootItemsCache.set(id, items);
    } catch(err) {
        setStatus(err.message || '素材库加载失败');
    } finally {
        if(mediaCanvasState.detailMediaCanvasLibraryRootLoading === id) mediaCanvasState.detailMediaCanvasLibraryRootLoading = '';
        if(detailViewerState.open && detailViewerState.mediaCanvasLibraryStorageRootId === id) refreshDetailMediaCanvasLibraryGrid();
    }
}

function renderDetailMediaCanvasLibraryContent(values, baseItems, options, thumbSize){
    const libraryOptions = detailMediaCanvasLibraryStorageOptions(baseItems);
    if(!libraryOptions.some(option => option.value === detailViewerState.mediaCanvasLibraryStorageRootId)) detailViewerState.mediaCanvasLibraryStorageRootId = 'all';

    return `<div class="asset-detail-media-library-controls">
        <label class="asset-detail-media-library-search"><i data-lucide="search"></i><input type="search" value="${escapeAttr(detailViewerState.mediaCanvasLibraryQuery || '')}" data-detail-media-library-search placeholder="搜索文件名、标签或格式" aria-label="搜索当前图库"></label>
        <div><label><span>素材库</span><select data-detail-media-library-library aria-label="切换素材库">${libraryOptions.map(option => `<option value="${escapeAttr(option.value)}" ${detailViewerState.mediaCanvasLibraryStorageRootId === option.value ? 'selected' : ''}>${escapeHtml(option.label)} · ${option.count}</option>`).join('')}</select></label><label><span>浏览范围</span><select data-detail-media-library-scope aria-label="图库浏览范围">${options.map(option => `<option value="${escapeAttr(option.value)}" ${detailViewerState.mediaCanvasLibraryScope === option.value ? 'selected' : ''}>${escapeHtml(option.label)} · ${option.count}</option>`).join('')}</select></label><label><span>排序</span><select data-detail-media-library-sort aria-label="图库排序"><option value="newest" ${detailViewerState.mediaCanvasLibrarySort === 'newest' ? 'selected' : ''}>最近新增</option><option value="oldest" ${detailViewerState.mediaCanvasLibrarySort === 'oldest' ? 'selected' : ''}>最早新增</option><option value="name" ${detailViewerState.mediaCanvasLibrarySort === 'name' ? 'selected' : ''}>名称</option><option value="size_desc" ${detailViewerState.mediaCanvasLibrarySort === 'size_desc' ? 'selected' : ''}>大小</option></select></label></div>
    </div>
    <label class="asset-detail-media-library-size"><span>缩略图大小</span><input type="range" min="96" max="220" step="4" value="${thumbSize}" data-detail-media-library-size aria-label="调整图库缩略图大小"><output data-detail-media-library-size-output>${thumbSize}px</output></label>
    <div class="asset-detail-media-library-summary"><span><b data-detail-media-library-count>${values.length}</b> 个图库素材</span><small>单击选择 · 双击加入 · 可拖拽</small></div>
    <div class="asset-detail-media-library-grid" data-detail-media-library-grid>${renderDetailMediaCanvasLibraryCards(values)}</div>`;
}

function renderDetailMediaCanvasSidebarDetail(){
    const canvasItem=detailActiveImageItem();
    if(!canvasItem) return '<div class="detail-empty"><i data-lucide="library-big"></i><span>选择画布素材查看资产详情</span></div>';
    const assetId=detailMediaCanvasPersistId(canvasItem);
    const registryItem=(registryDetail?.id===assetId ? registryDetail : registryAssets.find(value=>String(value.id)===String(assetId))) || null;
    const source=registryItem ? 'registry' : detailViewerState.source;
    const item=registryItem ? {...registryItem,...canvasItem,id:registryItem.id,tags:registryItem.tags,related_assets:registryItem.related_assets,storage_root_name:registryItem.storage_root_name,absolute_path:registryItem.absolute_path,locations:registryItem.locations,versions:registryItem.versions,location_count:registryItem.location_count,version_count:registryItem.version_count} : canvasItem;
    const type=detailViewerType(source,item);
    const tags=detailViewerTags(item);
    const rows=detailViewerMetaRows(source,item,type);
    const url=detailViewerUrl(source,item);
    const history=type==='image' ? renderDetailMediaCanvasImageVersionHistory() : '';
    return `<div class="asset-detail-media-sidebar-detail asset-detail-inspector-content" data-detail-media-sidebar-detail>${renderDetailViewerInspectorContent(item,type,tags,rows,url,history,source)}</div>`;
}

function refreshDetailMediaCanvasSidebarDetail(){
    const current=document.querySelector('[data-detail-media-sidebar-detail]');
    if(!current || detailViewerState.mediaCanvasSidebarView!=='detail') return;
    current.outerHTML=renderDetailMediaCanvasSidebarDetail();
    refreshIcons();
    const refreshed=document.querySelector('[data-detail-media-sidebar-detail]');
    if(refreshed) GW_DEFERRED['preview']?.hydrateVideoStoryboardImages(refreshed);
}

function renderDetailMediaCanvasLibrary(){
    const values = detailMediaCanvasLibraryItems();
    const baseItems = detailMediaCanvasLibraryBaseItems();
    const options = detailMediaCanvasLibraryScopeOptions(baseItems);
    if(!options.some(option => option.value === detailViewerState.mediaCanvasLibraryScope)) detailViewerState.mediaCanvasLibraryScope = 'all';
    const collapsed = detailMediaCanvasLibraryCollapsed;
    const thumbSize = detailMediaCanvasLibraryThumbSize;
    const view=detailViewerState.mediaCanvasSidebarView==='detail' ? 'detail' : 'library';
    const toggleLabel = collapsed ? '展开右侧栏' : '折叠右侧栏';
    // 删除「资产详情 + 文件名」整行标题，两个分页按钮直接置于面板顶部；
    // 折叠按钮并入同一行，保证折叠态仍可展开。
    const toggleButton = `<button type="button" class="asset-detail-media-sidebar-toggle" data-detail-media-library-toggle aria-expanded="${!collapsed}" aria-label="${toggleLabel}" title="${toggleLabel}"><i data-lucide="${collapsed ? 'panel-right-open' : 'panel-right-close'}"></i></button>`;
    // 折叠态保持与 LUT 页一致的窄条展开按钮结构（顶部图标 + 竖排标题），并保持相同触发属性。
    const collapsedExpandButton = `<button type="button" class="asset-detail-media-sidebar-toggle asset-detail-media-sidebar-expand" data-detail-media-library-toggle aria-expanded="false" aria-label="${toggleLabel}" title="${toggleLabel}"><span class="asset-detail-media-sidebar-expand-icon"><i data-lucide="panel-right-open"></i></span><span class="asset-detail-media-sidebar-expand-label">资产详情</span></button>`;
    return `<aside class="asset-detail-media-library asset-detail-media-sidebar ${collapsed ? 'is-collapsed' : ''} ${view==='detail'?'is-detail-view':'is-library-view'}" style="--media-library-thumb-size:${thumbSize}px" aria-label="素材库和资产详情">
        ${collapsed ? '' : `<span class="asset-detail-media-library-resizer" data-detail-media-library-resizer role="separator" tabindex="0" aria-label="拖动调整图库宽度" aria-orientation="vertical" aria-valuemin="280" aria-valuemax="720" aria-valuenow="${detailMediaCanvasLibraryWidth}"></span>`}
        ${collapsed ? collapsedExpandButton : `<nav class="asset-detail-media-sidebar-tabs" role="tablist" aria-label="右侧栏内容"><button type="button" role="tab" data-detail-media-sidebar-view="detail" aria-selected="${view==='detail'}" class="${view==='detail'?'is-active':''}"><i data-lucide="info"></i><span>资产详情</span></button><button type="button" role="tab" data-detail-media-sidebar-view="library" aria-selected="${view==='library'}" class="${view==='library'?'is-active':''}"><i data-lucide="library-big"></i><span>素材库</span></button>${toggleButton}</nav>${view==='library' ? renderDetailMediaCanvasLibraryContent(values,baseItems,options,thumbSize) : renderDetailMediaCanvasSidebarDetail()}`}
    </aside>`;
}

function detailReferenceCurrentRootId(){
    const board = assetBoardById(detailViewerState.originTab);
    if(board?.sourceBoard) return String(board.rootId || '');
    const selectedSource = board ? String(boardSourceSelection[board.id] || '') : '';
    if(selectedSource && selectedSource !== '__automatic__') return selectedSource;
    const canvasAssetRoot = detailMediaCanvasItems().map(detailMediaCanvasPersistId).map(id => registryAssets.find(item => item.id === id)?.storage_root_id).find(Boolean);
    const onlyVisibleSource = board && !board.sourceBoard ? (board.sources || []).filter(source => !source.hidden) : [];
    return String(detailMediaCanvasItems().find(item => item.storage_root_id)?.storage_root_id || canvasAssetRoot || (onlyVisibleSource.length === 1 ? onlyVisibleSource[0].id : '') || registryDetail?.storage_root_id || '');
}

function addDetailMediaCanvasLibraryItem(id,clientX,clientY,candidateOverride=null){
    const stableId = String(id || '').trim();
    const candidate = (candidateOverride && String(candidateOverride.id || candidateOverride.asset_id || '') === stableId
        ? {...candidateOverride, id:stableId, asset_id:stableId, kind:candidateOverride.kind || 'image'} : null)
        || detailMediaCanvasLibraryItems().find(item => (
        String(item.id || '') === stableId || detailMediaCanvasPersistId(item) === stableId
    )) || detailReferenceCanvasCoverflowAssets().find(item => String(item.id || '') === stableId);
    const viewport = document.querySelector('[data-detail-media-canvas-viewport]');
    if(!candidate || !viewport) return;
    const persistId = String(detailMediaCanvasPersistId(candidate) || candidate.asset_id || candidate.assetId || candidate.id || '');
    const existing = detailMediaCanvasItems().find(item => detailMediaCanvasPersistId(item) === persistId);
    const point = detailMediaCanvasWorldPoint(clientX,clientY,viewport);
    pushDetailMediaCanvasHistory();
    let target = existing;
    if(!target){
        target = detailViewerState.source === 'registry' ? candidate : {...candidate,asset_id:persistId};
        detailViewerState.mediaCanvasItems.push(target);
    }
    if(!target.natural_w || !target.natural_h){
        const previewEl = document.querySelector(`.gw-coverflow-slide[data-gw-coverflow-id="${CSS.escape(stableId)}"] :is(img,video)`)
            || document.querySelector(`[data-detail-media-canvas-node="${CSS.escape(stableId)}"] :is(img,video)`)
            || document.querySelector(`img[src*="${CSS.escape(stableId)}"]`);
        const nw = Number(previewEl?.naturalWidth || previewEl?.videoWidth || 0);
        const nh = Number(previewEl?.naturalHeight || previewEl?.videoHeight || 0);
        if(nw > 0 && nh > 0){
            target.natural_w = nw;
            target.natural_h = nh;
        }
    }
    const natural = detailMediaCanvasNaturalSize(target);
    const nextBox = {
        x:snapDetailMediaCanvasValue(point.x-natural.width/2), y:snapDetailMediaCanvasValue(point.y-natural.height/2),
        width:natural.width,height:natural.height,auto:false,
    };
    if(detailViewerState.mediaCanvasLayout[target.id]) setDetailMediaCanvasRawObjectBox(target.id,nextBox);
    else detailViewerState.mediaCanvasLayout[target.id] = nextBox;
    setDetailMediaCanvasSelection([target.id],target.id);
    detailViewerState.mediaCanvasFitted = true;
    renderDetailViewer();
    setStatus(existing ? '素材已移动到拖放位置' : '素材已加入当前参考画布');
}

function allowDetailMediaCanvasDrop(event){
    const viewport = event.target.closest?.('[data-detail-media-canvas-viewport]');
    if(!viewport) return;
    const types = Array.from(event.dataTransfer?.types || []);
    if(!detailMediaLibraryDragId && !types.includes('application/x-gods-reference-asset')) return;
    event.preventDefault();
    if(event.dataTransfer) event.dataTransfer.dropEffect='copy';
    viewport.classList.add('is-asset-drag-over');
}

function dropDetailMediaCanvasLibraryItem(event){
    const viewport = event.target.closest?.('[data-detail-media-canvas-viewport]');
    if(!viewport) return;
    const id = event.dataTransfer?.getData?.('application/x-gods-reference-asset') || detailMediaLibraryDragId || '';
    if(!id) return;
    event.preventDefault();
    viewport.classList.remove('is-asset-drag-over');
    setDetailMediaLibraryDragId('');
    addDetailMediaCanvasLibraryItem(id,event.clientX,event.clientY);
}

function selectDetailMediaCanvasLibraryItem(id){
    const stableId = String(id || '').trim();
    const item = detailMediaCanvasLibraryItems().find(value => (
        String(value.id || '') === stableId || detailMediaCanvasPersistId(value) === stableId
    ));
    if(!item) return;
    detailViewerState.mediaCanvasLibrarySelectedId = id;
    const persistId = String(item.asset_id || item.assetId || item.id || '');
    const canvasItem = detailMediaCanvasItems().find(value => detailMediaCanvasPersistId(value) === persistId);
    if(canvasItem){
        activateDetailMediaCanvasItem(canvasItem.id);
        setStatus(`已在画布中选中：${item.name || '素材'}`);
        return;
    }
    document.querySelectorAll('[data-detail-media-library-item]').forEach(node => {
        const selected = node.dataset.detailMediaLibraryItem === id;
        node.classList.toggle('is-selected',selected);
        node.setAttribute('aria-selected',String(selected));
    });
    setStatus(`已选择图库素材：${item.name || '素材'}，可拖入画布`);
}

function toggleDetailMediaCanvasLibrary(){
    setDetailMediaCanvasLibraryCollapsed(!detailMediaCanvasLibraryCollapsed);
    try { localStorage.setItem(ASSET_DETAIL_MEDIA_LIBRARY_COLLAPSED_KEY,String(detailMediaCanvasLibraryCollapsed)); } catch(_) {}
    renderDetailViewer();
}

function setDetailMediaCanvasSidebarView(view){
    const next=view==='detail' ? 'detail' : 'library';
    detailViewerState.mediaCanvasSidebarView=next;
    if(detailMediaCanvasLibraryCollapsed){
        setDetailMediaCanvasLibraryCollapsed(false);
        try { localStorage.setItem(ASSET_DETAIL_MEDIA_LIBRARY_COLLAPSED_KEY,'false'); } catch(_) {}
    }
    renderDetailViewer();
}

function setDetailMediaCanvasLibraryWidth(width,persist=false){
    gwSetDetailMediaCanvasLibraryWidth(Math.max(280,Math.min(720,Math.round(Number(width || 420)))));
    const body = document.querySelector('.asset-detail-viewer-body.asset-detail-media-library-layout');
    body?.style.setProperty('--media-library-width',`${detailMediaCanvasLibraryWidth}px`);
    const handle = document.querySelector('[data-detail-media-library-resizer]');
    handle?.setAttribute('aria-valuenow',String(detailMediaCanvasLibraryWidth));
    scheduleDetailMediaVideoDockPosition();
    if(persist){
        try { localStorage.setItem(ASSET_DETAIL_MEDIA_LIBRARY_WIDTH_KEY,String(detailMediaCanvasLibraryWidth)); } catch(_) {}
    }
}

function beginDetailMediaCanvasLibraryResize(event){
    const handle = event.target.closest?.('[data-detail-media-library-resizer]');
    if(!handle || event.button !== 0 || window.matchMedia?.('(max-width: 960px)').matches) return;
    event.preventDefault();
    mediaCanvasState.detailMediaCanvasLibraryResizeState = {pointerId:event.pointerId,startX:event.clientX,startWidth:detailMediaCanvasLibraryWidth,handle};
    handle.setPointerCapture?.(event.pointerId);
    handle.classList.add('is-resizing');
}

function updateDetailMediaCanvasLibraryResize(event){
    const state = mediaCanvasState.detailMediaCanvasLibraryResizeState;
    if(!state || state.pointerId !== event.pointerId) return;
    setDetailMediaCanvasLibraryWidth(state.startWidth+state.startX-event.clientX);
}

function endDetailMediaCanvasLibraryResize(event){
    const state = mediaCanvasState.detailMediaCanvasLibraryResizeState;
    if(!state || state.pointerId !== event.pointerId) return;
    state.handle?.classList.remove('is-resizing');
    mediaCanvasState.detailMediaCanvasLibraryResizeState = null;
    setDetailMediaCanvasLibraryWidth(detailMediaCanvasLibraryWidth,true);
}

export { detailMediaCanvasInitialLibraryScope, detailMediaCanvasLibraryBaseItems, detailMediaCanvasLibraryScopeOptions, detailMediaCanvasLibraryItems, detailMediaCanvasLibraryStorageOptions, renderDetailMediaCanvasLibraryCards, refreshDetailMediaCanvasLibraryGrid, loadDetailMediaCanvasLibraryRoot, renderDetailMediaCanvasLibraryContent, renderDetailMediaCanvasSidebarDetail, refreshDetailMediaCanvasSidebarDetail, renderDetailMediaCanvasLibrary, detailReferenceCurrentRootId, addDetailMediaCanvasLibraryItem, allowDetailMediaCanvasDrop, dropDetailMediaCanvasLibraryItem, selectDetailMediaCanvasLibraryItem, toggleDetailMediaCanvasLibrary, setDetailMediaCanvasSidebarView, setDetailMediaCanvasLibraryWidth, beginDetailMediaCanvasLibraryResize, updateDetailMediaCanvasLibraryResize, endDetailMediaCanvasLibraryResize };
