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

import { ASSET_DETAIL_FONT_LIST_COLLAPSED_KEY, ASSET_LIBRARY_FOLDER_COLLAPSED_KEY, ASSET_LIBRARY_FOLDER_HIDDEN_KEY, ASSET_LIBRARY_PRESETS, VERSION_CONFLICT_MESSAGE, activeAssetLibraryId, activeWorkflowCategory, activeWorkflowCategoryId, activeWorkflowLibrary, activeWorkflowLibraryId, apiJsonResponse, assetBoardById, assetFileExtension, assetLibraries, assetLibrary, assetLibraryForItemId, assetLibraryVersionForItem, assetPreviewAllState, boardCollapsedFolders, boardFolderSelection, boardGroupSelection, boardHiddenFolders, boardReferenceCanvasSelection, boardSourceSelection, canvasAssetsData, customAssetLibraryItems, detailImageEditorState, detailMediaLibraryDragId, detailViewerFontListCollapsed, detailViewerState, escapeAttr, escapeHtml, findWorkflowItem, loadAll, normalizeRegistryAsset, pendingDeleteAssetId, pendingTreeDelete, refreshIcons, registryAspect, registryAssetExtension, registryAssets, registryBoardCustomGroups, registryCardSize, registryLayout, registryLoading, registryPageHasMore, registrySelectedIds, registrySimple, registryTotal, registryTotalKnown, registryVisibleAssetList, render, renderAssetTreePanel, renderRegistryAssetSections, renderRegistryFilterChips, renderRegistryPagination, renderRegistrySelectionBar, renderRegistryToolbar, requireExpectedVersion, root, selectedRegistryAssetId, selectedWorkflowId, selectedWorkflowIds, setActiveAssetCategoryId, setActiveAssetLibraryId, setActiveTab, setActiveWorkflowCategoryId, setActiveWorkflowLibraryId, setAssetLibrary, setAssetPreviewAllState, setDetailMediaLibraryDragId, setDetailViewerFontListCollapsed, setPendingDeleteAssetId, setPendingTreeDelete, setRegistryAssets, setRegistryDetail, setRegistryTotal, setSelectedAssetId, setSelectedRegistryAssetId, setSelectedWorkflowId, setSelectedWorkflowIds, setStatus, setWorkflowTreeEdit, workflowCategories, workflowDeleteBusy, workflowDeleteVersions, workflowKindLabel, workflowManageMode, workflowQuery, workflowThumb, workflowTreeEdit } from '../asset-manager.js';
import assetManagerApi from './api.js';
import { detailViewerFontItems, fitDetailFontLineWidth } from './preview-document.js';
import { detailImageEditorBlob, renderDetailImageEditor } from './preview-image-editor.js';
import { mergeDetailExportedRegistryAsset } from './preview-inspector-actions.js';
import { renderRegistryDetailPanel, renderRegistryDetailResizer } from './preview-inspector.js';
import { detailReferenceCurrentRootId } from './media-canvas-library.js';
import { renderStorageSettingsModal } from './settings-directory-browser.js';
import { ensureAssetRackDirectoryIndex } from './settings-index-jobs.js';
import { saveDetailImageEditorVersion } from './settings-roots-render.js';
import { formatDate } from './formatters.js';
import { renderWorkflowUploadCard } from './upload.js';
import { workflowAssetId, workflowCategoryId, workflowLibraryId, workflowSourceId, zipWorkflowFiles } from './workflow-assets.js';

function togglePreviewDeleteCategory(id){
    const keys = ['image','video','storyboard','other'];
    const current = assetPreviewAllState.deleteCategories || {};
    const next = {...current};
    if(id === 'all'){
        const everyChecked = keys.every(key => current[key]);
        for(const key of keys) next[key] = !everyChecked;
    } else if(keys.includes(id)){
        next[id] = !current[id];
    } else {
        return;
    }
    setAssetPreviewAllState({...assetPreviewAllState, deleteCategories:next});
    renderStorageSettingsModal();
}

function expectedAssetLibraryVersions(assetIds){
    const versions = {};
    for(const assetId of new Set((assetIds || []).map(value => String(value || '')).filter(Boolean))){
        const library = assetLibraryForItemId(assetId);
        if(!library) throw new Error('素材已变化，请刷新');
        versions[library.id] = requireExpectedVersion(library.version, '素材库');
    }
    return versions;
}

function workflowCount(){
    return workflowCategories().reduce((sum, cat) => sum + ((cat.items || []).length), 0);
}

function currentWorkflowItems(){
    const query = workflowQuery.trim().toLowerCase();
    return (activeWorkflowCategory()?.items || []).filter(item => {
        if(!query) return true;
        return [item.name, item.url, workflowKindLabel(item)].join(' ').toLowerCase().includes(query);
    });
}

function selectedWorkflow(){
    const items = currentWorkflowItems();
    return items.find(item => workflowAssetId(item) === selectedWorkflowId) || items[0] || null;
}

function syncWorkflowSelectionDom(){
    document.querySelectorAll('[data-workflow-card]').forEach(card => {
        card.classList.toggle('active', card.dataset.workflowCard === selectedWorkflowId);
    });
    document.querySelectorAll('[data-workflow-check]').forEach(input => {
        input.checked = selectedWorkflowIds.has(input.dataset.workflowCheck);
    });
    const summary = root.querySelector('.asset-content .manage-tools > span');
    if(summary) summary.textContent = `已选择 ${selectedWorkflowIds.size} 个工作流。`;
    const detail = root.querySelector('.asset-detail');
    if(detail){ detail.innerHTML = renderWorkflowDetail(selectedWorkflow()); refreshIcons(); }
}

function normalizeWorkflowState(){
    const libs = assetLibraries();
    if(!activeWorkflowLibraryId || !libs.some(lib => workflowLibraryId(lib) === activeWorkflowLibraryId)) setActiveWorkflowLibraryId(assetLibrary.active_library_id || workflowLibraryId(libs[0]));
    const cats = workflowCategories();
    if(
        !activeWorkflowCategoryId
        || !cats.some(cat => workflowCategoryId(cat) === activeWorkflowCategoryId && cat.__libraryId === activeWorkflowLibraryId)
    ){
        setActiveWorkflowCategoryId(workflowCategoryId(cats[0]));
        setActiveWorkflowLibraryId(cats[0]?.__libraryId || activeWorkflowLibraryId);
    }
    const activeCat = cats.find(cat => workflowCategoryId(cat) === activeWorkflowCategoryId && cat.__libraryId === activeWorkflowLibraryId) || null;
    if(activeCat?.__libraryId) setActiveWorkflowLibraryId(activeCat.__libraryId);
    const items = currentWorkflowItems();
    if(selectedWorkflowId && !items.some(item => workflowAssetId(item) === selectedWorkflowId)) setSelectedWorkflowId('');
    if(!selectedWorkflowId && items.length) setSelectedWorkflowId(workflowAssetId(items[0]));
    setSelectedWorkflowIds(new Set([...selectedWorkflowIds].filter(id => findWorkflowItem(id))));
}

function saveHiddenLibraryFolders(){
    try { localStorage.setItem(ASSET_LIBRARY_FOLDER_HIDDEN_KEY, JSON.stringify(boardHiddenFolders)); }
    catch(_) {}
}

function saveCollapsedLibraryFolders(){
    try { localStorage.setItem(ASSET_LIBRARY_FOLDER_COLLAPSED_KEY, JSON.stringify(boardCollapsedFolders)); }
    catch(_) {}
}

function renderCustomAssetLibrary(board){
    // board 无效时回到汇聚点 render()，由 renderActiveAssetView() 开新代际
    // 按 registry 冻结顶栏快照；直接调 renderRegistryManager() 会绕过顶栏生成导致嵌入态顶栏丢失。
    if(!board){ setActiveTab('registry'); render(); return; }
    const embeddedVault = document.documentElement.classList.contains('vault-shell-embedded');
    const matching = customAssetLibraryItems(board);
    const visible = registryVisibleAssetList(matching);
    if(selectedRegistryAssetId && !matching.some(item => item.id === selectedRegistryAssetId)){
        setSelectedRegistryAssetId('');
        setRegistryDetail(null);
    }
    const preset = ASSET_LIBRARY_PRESETS.find(item => item.id === board.preset) || ASSET_LIBRARY_PRESETS[3];
    const activeFolderPath = boardFolderSelection[board.id] || '';
    const folderLabel = activeFolderPath === '__root__' ? '根目录' : activeFolderPath.split('/').filter(Boolean).pop() || '';
    const emptyAssetMessage = activeFolderPath
        ? `“${folderLabel || activeFolderPath}”暂无已索引素材。素材进入统一索引后会自动显示在这里，可在设置中触发索引或等待后台扫描。`
        : board.sourceBoard
            ? `“${board.name}”暂无已索引素材。素材进入统一索引后会自动显示在这里，可在设置中触发索引或等待后台扫描。`
            : board.preset === 'other'
                ? '暂无可见资源。素材进入统一索引后会自动显示在这里。'
                : `暂无匹配的${preset.name.replace(/库$/, '')}资产。资产进入统一索引后会自动显示在这里。`;
    const activeSourceId = board.sourceBoard ? String(board.rootId || '') : (boardSourceSelection[board.id] || '');
    const activeSource = (board.sources || []).find(source => source.id === activeSourceId) || null;
    const sourceLabel = activeSource ? activeSource.name : activeSourceId === '__automatic__' ? '自动归档' : '全部素材';
    const activeGroup = registryBoardCustomGroups(board).find(group => group.id === (boardGroupSelection[board.id] || '')) || null;
    const activeReferenceCanvas = (canvasAssetsData.canvases || []).find(canvas => canvas.id === (boardReferenceCanvasSelection[board.id] || '')) || null;
    root.innerHTML = `${renderAssetTreePanel()}
    <section class="asset-panel asset-content registry-content registry-layout-${registryLayout} registry-aspect-${registryAspect} ${registrySimple ? 'registry-simple' : ''} ${registrySelectedIds.size ? 'manage-on' : ''}" style="--registry-card-size:${registryCardSize}px">
        ${embeddedVault ? '' : renderRegistryToolbar(board, board.name, `${matching.length} 个匹配资产 · ${activeReferenceCanvas ? `参考画布：${activeReferenceCanvas.title || '未命名'}` : sourceLabel}${folderLabel ? ` · ${folderLabel}` : ''}${activeGroup ? ` · ${activeGroup.name}` : ''}`)}
        ${renderRegistryFilterChips()}
        <div class="registry-fresh-notice" data-registry-fresh-notice></div>
        <div class="content-scroll registry-assets-scroll" data-registry-zoom-area>${renderRegistryAssetSections(visible, board, emptyAssetMessage)}${renderRegistryPagination()}</div>
        <div class="registry-vault-footer" aria-label="资产库状态"><span>匹配资产 <strong>${Number(matching.length || 0).toLocaleString('zh-CN')}</strong></span><span>${registryLoading ? '正在读取' : registryPageHasMore ? `已加载 ${visible.length} 项` : `已加载全部 ${visible.length} 项`}</span><span>${escapeHtml(sourceLabel)}</span></div>
        ${renderRegistrySelectionBar(board)}
    </section>
    ${renderRegistryDetailResizer()}
    ${renderRegistryDetailPanel()}`;
    // 注意：这里只能触发补齐目录索引（内部有 promise 去重，不会递归重绘）；
    // 不可在此调用 loadCustomBoardFolderDirectories —— 它收尾会无条件 render()，
    // 与渲染入口互相触发会直接把页面打成死循环。
    void ensureAssetRackDirectoryIndex();
}

function renderWorkflowManager(){
    normalizeWorkflowState();
    const cats = workflowCategories();
    const cat = activeWorkflowCategory();
    const items = currentWorkflowItems();
    const detail = selectedWorkflow();
    root.innerHTML = `
        ${renderAssetTreePanel()}}
        <section class="asset-panel asset-content ${workflowManageMode ? 'manage-on' : ''}">
            <div class="content-toolbar">
                <div class="content-heading">
                    <strong>${escapeHtml(cat?.name || '工作流管理')}</strong>
                    <span>工作流库 / ${items.length} 个工作流</span>
                </div>
                <div class="asset-tools">
                    <label class="asset-search-wrap"><i data-lucide="search"></i><input id="workflowSearch" class="asset-search" type="search" value="${escapeAttr(workflowQuery)}" placeholder="搜索工作流"></label>
                    <button class="${workflowManageMode ? 'hw-btn hw-btn-gold' : 'hw-btn'}" type="button" data-workflow-manage><i data-lucide="list-checks"></i><span>${workflowManageMode ? '完成管理' : '批量管理'}</span></button>
                </div>
            </div>
            <div class="manage-tools">
                <span>已选择 ${selectedWorkflowIds.size} 个工作流。</span>
                <div class="asset-tools">
                    <button class="hw-btn" type="button" data-workflow-select-all ${items.length ? '' : 'disabled'}><i data-lucide="check-square"></i><span>全选</span></button>
                    <button class="hw-btn" type="button" data-workflow-clear-selection ${selectedWorkflowIds.size ? '' : 'disabled'}><i data-lucide="square"></i><span>清空</span></button>
                    <button class="hw-btn" type="button" data-workflow-export-selected ${selectedWorkflowIds.size ? '' : 'disabled'}><i data-lucide="download"></i><span>导出所选</span></button>
                    <button class="hw-btn hw-btn-danger" type="button" data-workflow-delete-selected ${selectedWorkflowIds.size ? '' : 'disabled'}><i data-lucide="trash-2"></i><span>删除所选</span></button>
                </div>
            </div>
            <div class="content-scroll">
                <div class="asset-grid">
                    ${renderWorkflowUploadCard(cat)}
                    ${items.map(item => renderWorkflowCard(item)).join('')}
                    ${items.length ? '' : '<div class="empty-state">当前分组还没有工作流，可以上传 JSON / ZIP，或从传统画布导出到资产库。</div>'}
                </div>
            </div>
        </section>
        <aside class="asset-panel asset-detail">
            ${renderWorkflowDetail(detail)}
        </aside>
    `;
}

function renderWorkflowTreeActionBar(){
    const editHtml = renderWorkflowTreeInlineEdit();
    if(editHtml) return editHtml;
    const deleteKey = `workflow-cat:${activeWorkflowLibraryId}:${activeWorkflowCategoryId}`;
    return `<div class="tree-action-bar child-actions">
        <button type="button" data-workflow-cat-rename><i data-lucide="pencil"></i><span>重命名</span></button>
        <button type="button" class="danger ${pendingTreeDelete === deleteKey ? 'detail-confirm' : ''}" data-workflow-cat-delete><i data-lucide="trash-2"></i><span>${pendingTreeDelete === deleteKey ? '确认删除' : '删除'}</span></button>
    </div>`;
}

function renderWorkflowTreeInlineEdit(){
    if(!workflowTreeEdit || workflowTreeEdit.placement === 'head') return '';
    if(workflowTreeEdit.kind !== 'category-rename') return '';
    const label = workflowTreeEdit.label || '名称';
    return `<div class="tree-inline-edit child-actions">
        <input id="workflowTreeEditInput" type="text" value="${escapeAttr(workflowTreeEdit.value || '')}" placeholder="${escapeAttr(label)}">
        <button type="button" class="primary" data-workflow-tree-edit-save><i data-lucide="check"></i><span>保存</span></button>
        <button type="button" data-workflow-tree-edit-cancel><i data-lucide="x"></i><span>取消</span></button>
    </div>`;
}

function renderWorkflowCard(item){
    return `<article class="asset-card workflow-card ${workflowAssetId(item) === selectedWorkflowId ? 'active' : ''}" data-workflow-card="${escapeAttr(workflowAssetId(item))}" tabindex="0" role="button" aria-label="查看 ${escapeAttr(item.name || '工作流')} 详情">
        <input class="asset-card-check" type="checkbox" data-workflow-check="${escapeAttr(workflowAssetId(item))}" ${selectedWorkflowIds.has(workflowAssetId(item)) ? 'checked' : ''}>
        <div class="asset-thumb">${workflowThumb(item)}</div>
        <div class="asset-card-body">
            <div class="asset-card-name" title="${escapeAttr(item.name || '')}">${escapeHtml(item.name || 'workflow')}</div>
            <div class="asset-card-meta">${escapeHtml(workflowKindLabel(item))} · ${escapeHtml(formatDate(item.created_at))}</div>
        </div>
    </article>`;
}

function renderWorkflowDetail(item){
    if(!item) return `<div class="panel-head"><div class="panel-title"><strong>工作流详情</strong><span>选择一个工作流查看详情</span></div></div><div class="detail-scroll"><div class="detail-empty"><i data-lucide="workflow"></i><span>暂无工作流</span></div></div>`;
    const asset_id = workflowAssetId(item), workflow_id = workflowSourceId(item);
    return `
        <div class="panel-head">
            <div class="panel-title"><strong>工作流详情</strong><span>${escapeHtml(workflowKindLabel(item))}</span></div>
            <div class="panel-actions">
                ${workflow_id ? `<a class="hw-btn hw-btn-icon" href="/static/pages/workflow.html?id=${encodeURIComponent(workflow_id)}" title="编辑工作流" aria-label="编辑工作流"><i data-lucide="external-link"></i></a>` : ''}
                <button class="hw-btn hw-btn-icon" type="button" data-workflow-download="${escapeAttr(asset_id)}" title="导出工作流"><i data-lucide="download"></i></button>
                <button class="hw-btn hw-btn-icon" type="button" data-workflow-rename="${escapeAttr(asset_id)}" title="重命名"><i data-lucide="pencil"></i></button>
                <button class="hw-btn hw-btn-icon hw-btn-danger ${pendingDeleteAssetId === asset_id ? 'detail-confirm' : ''}" type="button" data-workflow-delete="${escapeAttr(asset_id)}" ${workflowDeleteBusy.has(asset_id) ? 'disabled aria-busy="true"' : ''} title="${pendingDeleteAssetId === asset_id ? '再次点击确认删除' : '删除'}"><i data-lucide="trash-2"></i></button>
            </div>
        </div>
        <div class="detail-scroll">
            <div class="detail-media"><div class="detail-media-frame">${workflowThumb(item)}</div></div>
            <div class="detail-body">
                <input class="detail-name-input" data-workflow-inline-name="${escapeAttr(asset_id)}" type="text" value="${escapeAttr(item.name || 'workflow')}" ${workflow_id ? 'readonly' : ''} title="${workflow_id ? '使用重命名按钮按文档版本保存' : '直接修改名称'}">
                <div class="detail-meta-grid">
                    <div class="detail-meta"><span>类型</span><strong>${escapeHtml(workflowKindLabel(item))}</strong></div>
                    <div class="detail-meta"><span>创建时间</span><strong>${escapeHtml(formatDate(item.created_at))}</strong></div>
                    <div class="detail-meta"><span>位置</span><strong>工作流库</strong></div>
                    <div class="detail-meta"><span>分组</span><strong>${escapeHtml(activeWorkflowCategory()?.name || '工作流')}</strong></div>
                </div>
                <div class="detail-url">${escapeHtml(item.url || '')}</div>
            </div>
        </div>
    `;
}

async function exportWorkflowItems(ids){
    const items = (ids || []).map(id => findWorkflowItem(id)).filter(item => item?.url);
    if(!items.length) return;
    if(items.length > 100) throw new Error('每次最多导出100个工作流');
    const files = [];
    for(const item of items){
        const workflow_id = workflowSourceId(item);
        let content, extension;
        if(workflow_id){
            const graph = await apiJsonResponse(assetManagerApi.exportWorkflowDocument(workflow_id));
            content = JSON.stringify(graph, null, 2); extension = '.json';
        } else {
            const url = new URL(item.url, location.origin);
            if(url.origin !== location.origin) throw new Error('外部工作流文件请从原来源下载');
            const response = await assetManagerApi.getWorkflowFile(url.pathname + url.search);
            if(!response.ok) await apiJsonResponse(response);
            content = new Uint8Array(await response.arrayBuffer());
            if(content.length > 30 * 1024 * 1024) throw new Error('工作流文件超过导出限制');
            if(content[0] === 0x50 && content[1] === 0x4b && content[2] === 3 && content[3] === 4){
                extension = '.zip';
            } else {
                try { JSON.parse(new TextDecoder().decode(content)); extension = '.json'; }
                catch(_) { throw new Error('工作流内容不是受支持的JSON或ZIP文件'); }
            }
        }
        const name = String(item.name || 'workflow').replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').slice(0, 100).replace(/\.(json|zip)$/i, '');
        files.push({name:items.length === 1 ? name + extension : `${name}-${workflowAssetId(item)}${extension}`, content});
    }
    const blob = files.length === 1 ? new Blob([files[0].content], {type:files[0].name.endsWith('.json') ? 'application/json' : 'application/zip'}) : zipWorkflowFiles(files);
    if(blob.size > 30 * 1024 * 1024) throw new Error('工作流导出包超过限制');
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = files.length === 1 ? files[0].name : 'workflows.zip';
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(link.href), 1200);
    setStatus(`已导出 ${items.length} 个工作流`);
}

async function renameWorkflowItem(id){
    const item = findWorkflowItem(id);
    if(!item) return;
    const workflow_id = workflowSourceId(item);
    // 用户输入前捕获来源版本；输入期间发生并发编辑时拒绝覆盖。
    const source = workflow_id ? await apiJsonResponse(assetManagerApi.getWorkflowDocument(workflow_id)) : null;
    const name = window.prompt('工作流名称', item?.name || '');
    if(!item || !String(name || '').trim()) return;
    if(workflow_id){
        await apiJsonResponse(assetManagerApi.renameWorkflowDocument(workflow_id, {name:String(name).trim(), expected_version:source.version}));
        await loadAll(); setStatus('已重命名工作流'); return;
    }
    const data = await apiJsonResponse(assetManagerApi.updateAssetLibraryItem(id, {name, expected_version:assetLibraryVersionForItem(id)}));
    setAssetLibrary(data.library || assetLibrary);
    render();
    setStatus('已重命名工作流');
}

async function deleteWorkflowItem(id){
    if(workflowDeleteBusy.has(id)) return;
    const item = findWorkflowItem(id);
    if(!item) return;
    const workflow_id = workflowSourceId(item);
    if(pendingDeleteAssetId !== id){
        // 取版本期间锁定当前动作，避免快速点击重复进入首次确认。
        workflowDeleteBusy.add(id);
        render();
        try {
            if(workflow_id){
                const source = await apiJsonResponse(assetManagerApi.getWorkflowDocument(workflow_id));
                workflowDeleteVersions.set(id, source.version);
            }
            setPendingDeleteAssetId(id);
            setStatus('再次点击确认删除工作流');
        } finally {
            workflowDeleteBusy.delete(id);
            render();
        }
        return;
    }
    if(workflow_id){
        workflowDeleteBusy.add(id);
        render();
        let deleteError = null;
        try {
            await apiJsonResponse(assetManagerApi.deleteWorkflowDocument(workflow_id, workflowDeleteVersions.get(id)));
        } catch(error) {
            deleteError = error;
        } finally { workflowDeleteBusy.delete(id); workflowDeleteVersions.delete(id); setPendingDeleteAssetId(''); render(); }
        if(deleteError){
            if(deleteError.status === 409 && deleteError.code === 'VERSION_CONFLICT'){
                setStatus(`${VERSION_CONFLICT_MESSAGE}（版本冲突）`);
                return;
            }
            throw deleteError;
        }
        selectedWorkflowIds.delete(id); setSelectedWorkflowId('');
        await loadAll(); setStatus('已删除工作流'); return;
    }
    const data = await apiJsonResponse(assetManagerApi.deleteAssetLibraryItem(id, assetLibraryVersionForItem(id)));
    setAssetLibrary(data.library || assetLibrary);
    selectedWorkflowIds.delete(id);
    setSelectedWorkflowId('');
    setPendingDeleteAssetId('');
    render();
    setStatus('已删除工作流');
}

async function deleteSelectedWorkflows(){
    const ids = [...selectedWorkflowIds];
    if(!ids.length) return;
    const sources = [];
    for(const id of ids){
        const workflow_id = workflowSourceId(findWorkflowItem(id));
        if(!workflow_id) break;
        const source = await apiJsonResponse(assetManagerApi.getWorkflowDocument(workflow_id));
        sources.push({workflow_id, version:source.version});
    }
    if(sources.length === ids.length){
        if(!window.confirm(`确认删除这${ids.length}个工作流文档？`)) return;
        let removed = 0, failure = null;
        try {
            for(const source of sources){
                await apiJsonResponse(assetManagerApi.deleteWorkflowDocument(source.workflow_id, source.version)); removed++;
            }
        } catch(error){ failure = error; }
        selectedWorkflowIds.clear(); setSelectedWorkflowId(''); await loadAll();
        setStatus(failure ? `已删除${removed}个，其余未删除：${failure.message}` : `已删除${removed}个工作流`);
        return;
    }
    const data = await apiJsonResponse(assetManagerApi.deleteAssetLibraryItems({library_id:activeWorkflowLibraryId, asset_ids:ids, expected_version:requireExpectedVersion(activeWorkflowLibrary()?.version, '素材库'), expected_versions:expectedAssetLibraryVersions(ids)}));
    setAssetLibrary(data.library || assetLibrary);
    selectedWorkflowIds.clear();
    setSelectedWorkflowId('');
    render();
    setStatus(`已删除 ${data.removed || 0} 个工作流`);
}

function renderDetailFontLibrary(item){
    const fonts = detailViewerFontItems();
    return `<aside class="asset-detail-font-library ${detailViewerFontListCollapsed ? 'is-collapsed' : ''}" data-detail-font-library>
        <button class="asset-detail-font-library-toggle" type="button" data-detail-font-library-toggle aria-expanded="${!detailViewerFontListCollapsed}" title="${detailViewerFontListCollapsed ? '展开字体列表' : '收起字体列表'}"><i data-lucide="${detailViewerFontListCollapsed ? 'panel-left-open' : 'panel-left-close'}"></i></button>
        <div class="asset-detail-font-library-content">
            <header><div><strong>当前资产库字体</strong><span>按名称排列，点击切换</span></div><em>${fonts.length}</em></header>
            <div class="asset-detail-font-library-list">${fonts.map(font => `<button class="${font.id === item.id ? 'is-active' : ''}" type="button" data-detail-font-item="${escapeAttr(font.id || '')}" ${font.id === item.id ? 'aria-current="true"' : ''}><i data-lucide="type"></i><span title="${escapeAttr(font.name || '未命名字体')}">${escapeHtml(font.name || '未命名字体')}</span><small>${escapeHtml(assetFileExtension(font).toUpperCase() || 'FONT')}</small></button>`).join('') || '<div class="detail-empty"><span>当前资产库没有其他字体</span></div>'}</div>
        </div>
    </aside>`;
}

function customAssetLibraryAllItems(board){
    if(!board) return [];
    const kinds = new Set(Array.isArray(board.kinds) ? board.kinds : []);
    const extensions = new Set(Array.isArray(board.extensions) ? board.extensions : []);
    const sources = Array.isArray(board.sources) ? board.sources : [];
    const sourceIds = new Set([...sources.map(source => source.id), ...(board.excludedSourceIds || [])]);
    const visibleSourceIds = new Set(sources.filter(source => !source.hidden).map(source => source.id));
    return registryAssets.filter(item => {
        const categoryMatch = board.preset === 'other' || kinds.has(String(item.kind || '')) || extensions.has(registryAssetExtension(item));
        if(!categoryMatch) return false;
        const sourceId = String(item.storage_root_id || '');
        if(board.sourceBoard) return sourceId === String(board.rootId || '');
        if(sourceIds.has(sourceId)) return visibleSourceIds.has(sourceId);
        return !board.automaticHidden;
    });
}

function toggleDetailFontLibrary(){
    const overlay = document.querySelector('.asset-detail-viewer');
    const workspace = overlay?.querySelector?.('[data-detail-font-workspace]');
    const library = overlay?.querySelector?.('[data-detail-font-library]');
    const button = library?.querySelector?.('[data-detail-font-library-toggle]');
    if(!workspace || !library || !button) return;
    setDetailViewerFontListCollapsed(!detailViewerFontListCollapsed);
    try { localStorage.setItem(ASSET_DETAIL_FONT_LIST_COLLAPSED_KEY, String(detailViewerFontListCollapsed)); } catch(_) {}
    workspace.classList.toggle('asset-detail-font-library-collapsed', detailViewerFontListCollapsed);
    library.classList.toggle('is-collapsed', detailViewerFontListCollapsed);
    button.setAttribute('aria-expanded', String(!detailViewerFontListCollapsed));
    button.title = detailViewerFontListCollapsed ? '展开字体列表' : '收起字体列表';
    button.innerHTML = `<i data-lucide="${detailViewerFontListCollapsed ? 'panel-left-open' : 'panel-left-close'}"></i>`;
    refreshIcons();
    requestAnimationFrame(() => fitDetailFontLineWidth(overlay));
}

async function importDetailVideoBlobToLibrary(blob,filename,rootId){
    if(!rootId) throw new Error('请选择可写素材库');
    const form = new FormData();
    form.append('root_id',rootId);
    form.append('folder','');
    form.append('file',blob,filename);
    const data = await apiJsonResponse(assetManagerApi.importRegistryAsset(form));
    return mergeDetailExportedRegistryAsset(data.asset || {});
}

function beginDetailMediaLibraryDrag(event){
    const item = event.target.closest?.('[data-detail-media-library-item]');
    if(!item || !event.dataTransfer) return;
    setDetailMediaLibraryDragId(item.dataset.detailMediaLibraryItem || '');
    event.dataTransfer.effectAllowed = 'copy';
    event.dataTransfer.setData('application/x-gods-reference-asset',detailMediaLibraryDragId);
    event.dataTransfer.setData('text/plain',detailMediaLibraryDragId);
}

async function saveDetailImageEditorToLibrary(){
    const state = detailImageEditorState;
    if(!state || state.saving) return;
    state.saving = true;
    renderDetailImageEditor();
    try {
        if(state.dirty) await saveDetailImageEditorVersion();
        const rootId = detailReferenceCurrentRootId();
        if(!rootId) throw new Error('当前素材库没有可写的存储来源');
        const blob = await detailImageEditorBlob();
        const safeStem = String(state.name || '图片').replace(/\.[^.]+$/,'').replace(/[<>:"/\\|?*\x00-\x1f]+/g,'_').slice(0,120) || '图片';
        const form = new FormData();
        form.append('file',new File([blob],`${safeStem}_版本V${state.assetVersionNumber || 1}_${Date.now()}.png`,{type:'image/png'}));
        form.append('root_id',rootId);
        const board = assetBoardById(detailViewerState.originTab);
        const folder = board ? boardFolderSelection[board.id] || '' : '';
        if(folder && folder !== '__root__') form.append('folder',folder);
        const data = await apiJsonResponse(assetManagerApi.importRegistryAsset(form));
        const asset = normalizeRegistryAsset(data.asset || {});
        if(!asset.id) throw new Error('编辑图片导入当前库失败');
        const known=registryAssets.some(item=>item.id===asset.id);
        setRegistryAssets([asset,...registryAssets.filter(item=>item.id!==asset.id)]);
        if(!known && registryTotalKnown) setRegistryTotal(registryTotal + 1);
        setStatus(`编辑图片已另存到当前库并完成导入：${asset.name || state.name}`);
    } finally {
        state.saving = false;
        if(detailImageEditorState === state) renderDetailImageEditor();
    }
}

async function createAssetLibrary(){
    const name = window.prompt('资产库名称', '新资产库');
    if(!String(name || '').trim()) return;
    const data = await apiJsonResponse(assetManagerApi.createAssetLibrary({name, expected_version:requireExpectedVersion(assetLibrary.version, '素材库目录')}));
    setAssetLibrary(data.library || assetLibrary);
    setActiveAssetLibraryId(data.asset_library?.id || activeAssetLibraryId);
    setActiveAssetCategoryId('');
    setSelectedAssetId('');
    render();
}

async function deleteWorkflowCategory(){
    const cat = activeWorkflowCategory();
    if(!cat) return;
    const libraryId = cat.__libraryId || activeWorkflowLibraryId;
    const key = `workflow-cat:${libraryId}:${cat.id}`;
    if(pendingTreeDelete !== key){
        setPendingTreeDelete(key);
        setWorkflowTreeEdit(null);
        render();
        setStatus('再次点击确认删除工作流分组');
        return;
    }
    const data = await apiJsonResponse(assetManagerApi.deleteAssetLibraryCategory(cat.id, {libraryId, expectedVersion:requireExpectedVersion(cat.version, '素材分类')}));
    setAssetLibrary(data.library || assetLibrary);
    setActiveWorkflowCategoryId('');
    setSelectedWorkflowId('');
    selectedWorkflowIds.clear();
    setPendingTreeDelete('');
    render();
    setStatus('工作流分组已删除');
}

export { togglePreviewDeleteCategory, expectedAssetLibraryVersions, workflowCount, currentWorkflowItems, selectedWorkflow, syncWorkflowSelectionDom, normalizeWorkflowState, saveHiddenLibraryFolders, saveCollapsedLibraryFolders, renderCustomAssetLibrary, renderWorkflowManager, renderWorkflowTreeActionBar, renderWorkflowTreeInlineEdit, renderWorkflowCard, renderWorkflowDetail, exportWorkflowItems, renameWorkflowItem, deleteWorkflowItem, deleteSelectedWorkflows, renderDetailFontLibrary, customAssetLibraryAllItems, toggleDetailFontLibrary, importDetailVideoBlobToLibrary, beginDetailMediaLibraryDrag, saveDetailImageEditorToLibrary, createAssetLibrary, deleteWorkflowCategory };
