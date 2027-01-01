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

import {formatFileSize} from './formatters.js';
import {GW_DEFERRED} from './state.js';
import {registrySuggestedTags} from './detail-drawer.js';
import {gwCall, gwLoad} from './domain-gate.js';
import {REGISTRY_CARD_SIZE} from './registry-constants.js';
import {markInsertedTopbar, renderBoardMigrationNotice} from './registry-filters-board.js';
import {registryOwningStructures, renderRegistryPagination} from './registry-filters-folder.js';
import {renderRegistryIndexInterruptedBanner, syncRegistryDockSpace, syncRegistryFacetLayout} from './registry-filters-group.js';
import {disconnectFontsTopbarObserver, embeddedTopbarPresent, scheduleAssetTouchbarReport} from './registry-filters-query.js';
import {areRegistryStructureSameTypeAssets, refreshIcons, registryVisibleAssets, syncRegistryVaultFooter} from './registry-filters-rack.js';
import {renderRegistryFilterChips} from './registry-filters-structure.js';
import {renderRegistryFreshNotice, renderRegistryToolbar, restoreEmbeddedAssetTopbar, runAssetViewRenderer} from './registry-filters-tree.js';
import {registryCategoryLabel, registryTotalSummary, renderRegistryOverview, syncRegistryScrollTopButton} from './registry-filters.js';
import {registryEmptyStateMarkup, registryGroupStructureMembers, syncRegistryPreviewScope} from './registry-grid-folder.js';
import {disconnectRegistryPreviewScheduling, restoreCachedRegistryMasonrySpans, scheduleRegistryOverviewStatsLayout} from './registry-grid-group.js';
import {scheduleRegistryPreviewImages} from './registry-grid-query.js';
import {scheduleRegistryVirtualWindow} from './registry-grid-source.js';
import {canvasAssetViewTitle, canvasKindLabel, embeddedSettingsPage, escapeAttr, escapeHtml} from './registry-helpers.js';
import {registryActiveSelectedIds, registrySelectedAssets} from './registry-selection-board.js';
import {prepareRegistryMasonryFolderScope, registryBoardCustomGroups, registrySelectionRelationState, scheduleRegistryMasonryLayout} from './registry-selection.js';
import {assetBoardById, captureRegistrySessionSelection, clearRegistryRenderedFolderDomCache, root} from './registry-session.js';
import {registryArchiveBusy, registryAssets, registryBulkPanel, registryCanvasLoading, registryCanvasTargets, registryDetailPanelCollapsed, registryPdfBusy, registryProjectFilterId, registryRequestSeq, registryStatCategory, registryTotal, registryTotalKnown, selectedRegistryAssetId} from './registry-state-group.js';
import {activeTab, assetViewRenderSeq, lastFontsTopbarSubtitle, lastRenderedAssetTab, projects, registryAspect, registryAssetStructures, registryBootstrapError, registryContentLabelBusy, registryPageHasMore, registrySelectedIds, registrySessionSuspended, registrySimple, savedScrollPositions, setAssetViewRenderSeq, setAssetViewTopbarSnapshot, setLastRenderedAssetTab, setRegistryFocusRestoreId} from './registry-state-structure.js';
import {registryCardSize, registryLayout, registryLoading, setRegistryMasonryPreparedFolderScope, setRegistryRenderedFolderDomCurrentKey} from './registry-state.js';
import {notifyShellTreeSnapshot, renderAssetTreePanel, renderRegistryAssetSections} from './registry-tree-board.js';
import {canvasAssetsToolbarSubtitle} from './registry-tree-folder.js';
import {restoreRegistryFolderDom} from './registry-tree-group.js';
import {cacheRegistryFolderDom, registryRenderedFolderDomKey, renderRegistryDetail} from './registry-tree-structure.js';
import {renderAssetTreeBreadcrumb} from './registry-tree.js';

function selectedRegistryCustomGroupIds(board=assetBoardById(activeTab)){
    const selectedIds = new Set(registryActiveSelectedIds(board));
    if(!selectedIds.size) return [];
    return registryBoardCustomGroups(board)
        .filter(group => (group.assetIds || []).some(id => selectedIds.has(id)))
        .map(group => group.id);
}
function renderRegistryBulkPanel(board=null){
    const selected = registrySelectedAssets(board);
    if(!selected.length || !registryBulkPanel) return '';
    if(registryBulkPanel === 'canvas'){
        return `<div class="registry-bulk-panel registry-canvas-panel">
            <div class="registry-bulk-panel-title"><span><i data-lucide="layout-dashboard"></i><strong>加入画布</strong></span><button type="button" data-registry-bulk-close aria-label="关闭"><i data-lucide="x"></i></button></div>
            <div class="registry-canvas-target-row"><label><span>已有画布</span><select id="registryCanvasTarget" ${registryCanvasLoading ? 'disabled' : ''}><option value="">${registryCanvasLoading ? '正在读取…' : '选择画布'}</option>${registryCanvasTargets.map(canvas => `<option value="${escapeAttr(canvas.id)}">${escapeHtml(canvas.title || '未命名画布')} · ${escapeHtml(canvasKindLabel(canvas.kind))}</option>`).join('')}</select></label><button class="hw-btn hw-btn-gold" type="button" data-registry-add-to-canvas ${registryCanvasLoading || !registryCanvasTargets.length ? 'disabled' : ''}><i data-lucide="plus"></i><span>加入已有画布</span></button></div>
            <div class="registry-canvas-target-row"><label><span>新画布名称</span><input id="registryNewCanvasTitle" type="text" value="资产画布" maxlength="80"></label><label class="compact"><span>类型</span><select id="registryNewCanvasKind"><option value="classic">普通画布</option><option value="smart">智能画布</option><option value="reference">参考画布</option></select></label><button class="hw-btn" type="button" data-registry-create-canvas><i data-lucide="panel-top-open"></i><span>新建并加入</span></button></div>
        </div>`;
    }
    if(registryBulkPanel === 'tags'){
        const tags = registrySuggestedTags(selected);
        return `<div class="registry-bulk-panel registry-tags-panel">
            <div class="registry-bulk-panel-title"><span><i data-lucide="tags"></i><strong>添加标签</strong></span><button type="button" data-registry-bulk-close aria-label="关闭"><i data-lucide="x"></i></button></div>
            <div class="registry-tag-suggestions"><span>智能推荐</span>${tags.map(tag => `<button type="button" data-registry-tag-suggestion="${escapeAttr(tag)}">${escapeHtml(tag)}</button>`).join('')}</div>
            <div class="registry-tag-entry"><input id="registryBulkTagInput" type="text" placeholder="输入标签，多个标签用逗号分隔" maxlength="500"><button class="hw-btn hw-btn-gold" type="button" data-registry-tags-save><i data-lucide="plus"></i><span>添加到 ${selected.length} 项</span></button></div>
        </div>`;
    }
    return '';
}
function renderRegistrySelectionBar(board=null){
    const selected = registrySelectedAssets(board);
    if(!selected.length) return '';
    const totalSize = selected.reduce((total,item) => total + Number(item.size || 0), 0);

    const sameTypeMergeable = areRegistryStructureSameTypeAssets(selected);
    const mergeDisabled = sameTypeMergeable ? '' : ' disabled';
    const mergeTitle = sameTypeMergeable ? '' : ' title="仅支持至少两项同类型素材"';

    const selectedIds = selected.map(item => item.id);
    const customGroupIds = selectedRegistryCustomGroupIds(board), owning = registryOwningStructures(selectedIds);
    const related = registrySelectionRelationState(selectedIds);
    const versionLabel = owning.version ? '解除版本' : '合并为版本';
    const groupLabel = owning.group ? '解除组' : '合并为组';
    const relationLabel = related ? '解除关联' : '建立关联';
    const versionIcon = owning.version ? 'unlink' : 'git-branch';
    const groupIcon = owning.group ? 'unlink' : 'layers-2';
    const relationIcon = related ? 'unlink' : 'link-2';
    return `<div class="registry-selection-dock">
        ${renderRegistryBulkPanel(board)}
        <div class="registry-selection-bar">
            <div class="registry-selection-summary"><span class="registry-selection-badge"><i data-lucide="check-check"></i>${selected.length}</span><strong>已选素材</strong><small>${escapeHtml(formatFileSize(totalSize))}</small></div>
            <div class="registry-selection-actions">
                <button class="hw-btn${registryBulkPanel === 'canvas' ? ' is-active' : ''}" type="button" data-registry-bulk-panel="canvas"><i data-lucide="layout-dashboard"></i><span>加入画布</span></button>
                <button class="hw-btn${registryBulkPanel === 'tags' ? ' is-active' : ''}" type="button" data-registry-bulk-panel="tags"><i data-lucide="tags"></i><span>添加标签</span></button>
                <button class="hw-btn" type="button" data-registry-bulk-content-labels${(typeof registryContentLabelBusy !== 'undefined' && registryContentLabelBusy) ? ' disabled aria-busy="true"' : ''} title="${(typeof registryContentLabelBusy !== 'undefined' && registryContentLabelBusy) ? 'VLM 自动打标任务正在运行，请稍候' : '调用已配置的 VLM 视觉模型为所选素材自动生成中文内容标签'}"><i data-lucide="sparkles"></i><span>${(typeof registryContentLabelBusy !== 'undefined' && registryContentLabelBusy) ? 'VLM 打标中…' : 'VLM 自动打标'}</span></button>
                <button class="hw-btn" type="button" data-registry-${owning.version ? 'bulk-release' : 'structure-merge'}="version"${owning.version ? '' : mergeDisabled}${owning.version ? '' : mergeTitle}><i data-lucide="${versionIcon}"></i><span>${versionLabel}</span></button>
                <button class="hw-btn" type="button" data-registry-${owning.group ? 'bulk-release' : 'structure-merge'}="group"${owning.group ? '' : mergeDisabled}${owning.group ? '' : mergeTitle}><i data-lucide="${groupIcon}"></i><span>${groupLabel}</span></button>
                <button class="hw-btn" type="button" data-registry-${related ? 'bulk-release' : 'relate'}="relation"${selected.length < 2 ? 'disabled' : ''}><i data-lucide="${relationIcon}"></i><span>${relationLabel}</span></button>
                <button class="hw-btn" type="button" data-registry-archive ${registryArchiveBusy ? 'disabled' : ''}><i data-lucide="package"></i><span>打包导出</span></button>
                <button class="hw-btn" type="button" data-registry-export-pdf ${registryPdfBusy ? 'disabled' : ''}><i data-lucide="file-down"></i><span>导出 PDF</span></button><span class="registry-selection-group-divider" aria-hidden="true"></span><button class="hw-btn" type="button" data-registry-group-selected title="将所选素材写入本地自定义分组"><i data-lucide="folder-plus"></i><span>加入分组</span></button><button class="hw-btn" type="button" data-registry-group-remove ${customGroupIds.length ? '' : 'disabled'} title="${customGroupIds.length ? '从本地自定义分组移出所选素材' : '所选素材尚未加入本地自定义分组'}"><i data-lucide="folder-minus"></i><span>移出分组</span></button>
            </div>
            <button class="registry-selection-clear" type="button" data-registry-clear-selection title="清空选择"><i data-lucide="x"></i></button>
        </div>
    </div>`;
}
function syncRegistrySelectionDom(){
    captureRegistrySessionSelection();
    const board = assetBoardById(activeTab)?.system === false ? assetBoardById(activeTab) : null;
    root.querySelectorAll('[data-registry-card]').forEach(card => {
        const id = card.dataset.registryCard || '';
        card.classList.toggle('active', id === selectedRegistryAssetId);
        card.classList.toggle('selected', registrySelectedIds.has(id));
        card.setAttribute('aria-pressed', id === selectedRegistryAssetId ? 'true' : 'false');
        const checkbox = card.querySelector('[data-registry-check]');
        if(checkbox) checkbox.checked = registrySelectedIds.has(id);
    });
    root.querySelectorAll('[data-registry-structure-card]').forEach(card => {
        const structure = registryAssetStructures.get(card.dataset.registryStructureCard || '');
        const active = Boolean(structure?.current_asset_id && structure.current_asset_id === selectedRegistryAssetId);
        const selectedGroupMember = structure?.structure_type === 'group'
            && registryGroupStructureMembers(structure).some(value => registrySelectedIds.has(value.asset.id));
        card.classList.toggle('active', active);
        card.classList.toggle('selected', selectedGroupMember);
        card.setAttribute('aria-current', active ? 'true' : 'false');
    });
    const content = root.querySelector('.registry-content');
    if(content) content.classList.toggle('manage-on', registrySelectedIds.size > 0);
    const selectionDock = root.querySelector('.registry-selection-dock');
    if(registrySelectedIds.size){
        const html = renderRegistrySelectionBar(board);
        if(selectionDock) selectionDock.outerHTML = html;
        else content?.insertAdjacentHTML('beforeend', html);
    } else selectionDock?.remove(); syncRegistryDockSpace(content, content?.querySelector('.registry-selection-dock') || null);
    const detailPanel = root.querySelector('.registry-detail-panel');
    if(detailPanel && !registryDetailPanelCollapsed){
        detailPanel.innerHTML = renderRegistryDetail(); gwCall('preview', 'hydrateVideoStoryboardImages', detailPanel);

        if(detailPanel.querySelector('canvas[data-lut-thumb-url]')) gwCall('lut', 'scheduleRegistryLutThumbs');
    }
    refreshIcons();
}
function renderRegistryManager(){
    clearRegistryRenderedFolderDomCache();
    setRegistryMasonryPreparedFolderScope(null);
    const visible = registryVisibleAssets();
    const embeddedVault = document.documentElement.classList.contains('vault-shell-embedded');
    root.innerHTML = `${embeddedVault ? '' : renderRegistryOverview()}${renderAssetTreePanel()}
    <section class="asset-panel asset-content registry-content registry-layout-${registryLayout} registry-aspect-${registryAspect} ${registrySimple ? 'registry-simple' : ''} ${registrySelectedIds.size ? 'manage-on' : ''}" style="--registry-card-size:${registryCardSize}px">
        ${embeddedVault ? '' : renderRegistryToolbar(null, registryCategoryLabel(registryStatCategory), `${registryProjectFilterId ? `【项目: ${projects.find(item => item.id === registryProjectFilterId)?.name || registryProjectFilterId}】` : ''}${registryTotalSummary(visible.length)}${registryTotalKnown && registryTotal > visible.length ? `，当前显示 ${visible.length} 项` : ''}`, {allowUrl:true,hideHeading:true})}
        ${renderRegistryFilterChips()}
        ${registryBootstrapError ? `<div class="registry-bootstrap-error" role="alert" data-registry-bootstrap-error><i data-lucide="alert-triangle"></i><span>统一资产注册表加载失败：${escapeHtml(registryBootstrapError)}</span><button class="hw-btn btn-size-sm" type="button" data-registry-bootstrap-retry>重试</button></div>` : ''}
        <div data-registry-index-interrupted-host>${renderRegistryIndexInterruptedBanner()}</div>
        ${renderBoardMigrationNotice()}
        <div class="registry-fresh-notice" data-registry-fresh-notice></div>
        <div class="content-scroll registry-assets-scroll" data-registry-zoom-area aria-busy="${registryLoading ? 'true' : 'false'}">${renderRegistryAssetSections(visible, null, {html: registryEmptyStateMarkup()})}${renderRegistryPagination()}<button type="button" class="registry-scroll-top" data-registry-scroll-top aria-label="回到顶部" hidden><i data-lucide="arrow-up"></i></button></div>
        <div class="registry-vault-footer" aria-label="资产库状态"><span>资产索引 <strong>${registryTotalKnown ? Number(registryTotal).toLocaleString('zh-CN') : '统计中'}</strong></span><span>${registryLoading ? '正在读取' : `已加载${registryPageHasMore ? '' : '全部'} ${registryAssets.length} 项`}</span><span${registryPageHasMore ? ' hidden' : ''}>${registryPageHasMore ? '' : `当前显示 ${visible.length} 项`}</span></div>
        ${renderRegistrySelectionBar(null)}
    </section>`;
    restoreCachedRegistryMasonrySpans();
    syncRegistryFacetLayout();

    syncRegistryDockSpace(root.querySelector('.registry-content'), root.querySelector('.registry-selection-dock'));

    // renderActiveAssetView() 紧随其后 afterbegin 插入并同步，避免插顶栏前以 rect.top=0 抢跑。
    if(!document.documentElement.classList.contains('vault-shell-embedded') || embeddedTopbarPresent()){
        syncRegistryScrollTopButton();
    }
    setRegistryRenderedFolderDomCurrentKey(registryRenderedFolderDomKey(
        root.querySelector('.registry-content'),
        root.querySelector('.registry-assets-scroll'),
    ));

    gwCall('settings', 'loadAssetRackRegisteredFolders').catch(() => null);
    void gwCall('settings', 'ensureAssetRackDirectoryIndex');
}
function renderFastRegistryFolderContents(viewSeq){
    const content = root.querySelector('.registry-content');
    const scroll = content?.querySelector('.registry-assets-scroll');
    if(!content || !scroll) return false;

    content.classList.toggle('registry-layout-grid', registryLayout === 'grid');
    content.classList.toggle('registry-layout-list', registryLayout === 'list');
    content.classList.toggle('registry-aspect-square', registryAspect === 'square');
    content.classList.toggle('registry-aspect-original', registryAspect === 'original');
    content.classList.toggle('registry-simple', Boolean(registrySimple));
    content.style.setProperty('--registry-card-size', `${Number(registryCardSize) || REGISTRY_CARD_SIZE.fallback}px`);

    // 暖目录保留已渲染节点；冷目录才生成新卡片与 Masonry 跨度。
    scroll.scrollTop = 0;
    setRegistryMasonryPreparedFolderScope(null);
    const cacheKey = registryRenderedFolderDomKey(content, scroll);
    cacheRegistryFolderDom(scroll, cacheKey);
    const fromDomCache = restoreRegistryFolderDom(scroll, cacheKey);
    const visible = registryVisibleAssets();
    const emptyText = {html: registryEmptyStateMarkup()};
    if(!fromDomCache){
        prepareRegistryMasonryFolderScope();
        scroll.innerHTML = `${renderRegistryAssetSections(visible, null, emptyText)}${renderRegistryPagination()}<button type="button" class="registry-scroll-top" data-registry-scroll-top aria-label="回到顶部" hidden><i data-lucide="arrow-up"></i></button>`;
        restoreCachedRegistryMasonrySpans();
    }
    scroll.setAttribute('aria-busy', registryLoading ? 'true' : 'false');
    setRegistryRenderedFolderDomCurrentKey(cacheKey);

    const chips = renderRegistryFilterChips();
    const previousChips = content.querySelector('.registry-filter-chips');
    if(chips){
        if(previousChips) previousChips.outerHTML = chips;
        else scroll.insertAdjacentHTML('beforebegin', chips);
    } else previousChips?.remove();

    content.classList.toggle('manage-on', registrySelectedIds.size > 0);
    const selectionDock = content.querySelector('.registry-selection-dock');
    const selectionMarkup = renderRegistrySelectionBar(null);
    if(selectionMarkup){
        if(selectionDock) selectionDock.outerHTML = selectionMarkup;
        else content.insertAdjacentHTML('beforeend', selectionMarkup);
    } else selectionDock?.remove();

    if(!fromDomCache){
        syncRegistryFacetLayout();
        syncRegistryDockSpace(content, content.querySelector('.registry-selection-dock'));
    }
    syncRegistryVaultFooter();

    const title = registryCategoryLabel(registryStatCategory);
    const subtitle = registryTotalSummary(visible.length);
    setAssetViewTopbarSnapshot({seq:viewSeq, tab:'registry', title, subtitle, hideHeading:true});
    const headingSubtitle = root.querySelector('.content-heading')?.querySelector('span');
    if(headingSubtitle) headingSubtitle.textContent = subtitle;
    if(!embeddedTopbarPresent()) restoreEmbeddedAssetTopbar(viewSeq);
    root.querySelectorAll('[data-registry-stat]').forEach(btn => {
        const id = btn.dataset.registryStat || '';
        const active = id === 'reference-canvas'
            ? activeTab === 'canvas-assets'
            : id === 'font'
                ? activeTab === 'fonts'
                : activeTab === 'registry' && registryStatCategory === id;
        btn.classList.toggle('active', active);
        btn.setAttribute('aria-pressed', String(active));
    });
    return {fromDomCache};
}
function renderActiveAssetView(){
    const viewSeq = ((__gw_new) => (setAssetViewRenderSeq(__gw_new), __gw_new))(assetViewRenderSeq + 1); disconnectFontsTopbarObserver();
    setAssetViewTopbarSnapshot(null);
    // 派发时先捕获看板：回调里再求值会读到用户已经切走的那个 tab。
    const boardAtDispatch = assetBoardById(activeTab);
    // 新代际从干净容器开始：旧代际若因异步结果被丢弃而没写内容，旧顶栏会残留，
    // 直接再插就会累积多排且标题串台。各内容分支都会重写 root.innerHTML，
    // 仅嵌入态清空（非嵌入态没有顶栏，沿用原有渲染语义）。
    if(document.documentElement.classList.contains('vault-shell-embedded')) root.innerHTML = '';
    if(activeTab === 'registry') renderRegistryManager();
    else if(activeTab === 'scripts') runAssetViewRenderer(viewSeq, 'organize', gwLoad('organize'), m => m.renderScriptAssetsManager());
    else if(activeTab === 'projects') runAssetViewRenderer(viewSeq, 'organize', gwLoad('organize'), m => m.renderProjectManager());
    else if(activeTab === 'prompts') runAssetViewRenderer(viewSeq, 'organize', gwLoad('organize'), m => m.renderPromptManager());
    else if(activeTab === 'lut') runAssetViewRenderer(viewSeq, 'lut', gwLoad('lut'), m => m.renderLutManager());
    else if(activeTab === 'fonts') runAssetViewRenderer(viewSeq, 'fonts', gwLoad('fonts'), m => m.renderFontsManager());
    else if(activeTab === 'workflows') runAssetViewRenderer(viewSeq, 'organize', gwLoad('organize'), m => m.renderWorkflowManager());
    else if(activeTab === 'inbox') runAssetViewRenderer(viewSeq, 'inbox', gwLoad('inbox'), m => m.renderInboxManager());
    else if(activeTab === 'local') runAssetViewRenderer(viewSeq, 'upload', gwLoad('upload'), m => m.renderLocalManager());
    else if(activeTab === 'canvas-assets') runAssetViewRenderer(viewSeq, 'canvas', gwLoad('canvas'), m => m.renderCanvasAssetsManager());
    else if(boardAtDispatch?.system === false) runAssetViewRenderer(viewSeq, 'organize', gwLoad('organize'), m => m.renderCustomAssetLibrary(boardAtDispatch));
    // 看板已被删除而 activeTab 还停在旧 id：必须经挂载文件夹渲染器的无效看板旁路回到总览，
    // 不能落到兼容期的通用资源视图（那里没有顶栏快照语义）。
    else if(!boardAtDispatch && activeTab !== 'assets') runAssetViewRenderer(viewSeq, 'organize', gwLoad('organize'), m => m.renderCustomAssetLibrary(null));
    else runAssetViewRenderer(viewSeq, 'organize', gwLoad('organize'), m => m.renderAssetManager());
    if(document.documentElement.classList.contains('vault-shell-embedded')){
        const board = boardAtDispatch;
        let toolbarTitle = board?.name || '资源库';
        let toolbarSubtitle = '统一资产工具';
        if(activeTab === 'registry'){
            toolbarTitle = registryCategoryLabel(registryStatCategory);
            toolbarSubtitle = registryTotalSummary(registryVisibleAssets().length);
        } else if(activeTab === 'fonts'){
            toolbarTitle = '字体库';
            toolbarSubtitle = lastFontsTopbarSubtitle || '正在读取字库索引…';
        } else if(activeTab === 'canvas-assets'){ toolbarTitle = canvasAssetViewTitle(); toolbarSubtitle = canvasAssetsToolbarSubtitle(); } else if(activeTab === 'projects'){
            toolbarTitle = '项目素材';
            const selectedProj = (registryProjectFilterId && registryProjectFilterId !== '__all__')
                ? projects.find(item => item.id === registryProjectFilterId)
                : null;
            toolbarSubtitle = `${selectedProj?.name || '全部项目'} · ${registryTotalSummary(registryVisibleAssets().length)}`;
        } else if(board?.system === false){
            toolbarSubtitle = registryTotalSummary(registryVisibleAssets().length);
        }
        root.insertAdjacentHTML('afterbegin', `${renderRegistryOverview()}${renderRegistryToolbar(null, toolbarTitle, toolbarSubtitle, {allowUrl:true,hideHeading:activeTab === 'registry' || activeTab === 'projects'})}`);
        markInsertedTopbar();
        scheduleRegistryOverviewStatsLayout(); syncRegistryScrollTopButton();
        setAssetViewTopbarSnapshot({
            seq:viewSeq,
            tab:activeTab,
            title:toolbarTitle,
            subtitle:toolbarSubtitle,
            hideHeading:activeTab === 'registry' || activeTab === 'projects',
        });
    }
}
function renderFastRegistryFolderTransition(){
    if(activeTab !== 'registry' || embeddedSettingsPage || !document.documentElement.classList.contains('vault-shell-embedded')) return false;
    if(lastRenderedAssetTab === 'lut' && activeTab !== 'lut'){
        GW_DEFERRED.lut?.cancelLutAsyncOperations?.();
        GW_DEFERRED.recycle?.invalidateRecycleOperations?.();
    }
    setLastRenderedAssetTab(activeTab);
    captureRegistrySessionSelection();
    syncRegistryPreviewScope();

    disconnectRegistryPreviewScheduling(true);
    setRegistryFocusRestoreId('');
    savedScrollPositions.registry = 0;
    renderAssetTreeBreadcrumb();
    root.className = 'asset-manager-root asset-tree-layout asset-manager-root-page-registry asset-manager-root-registry';
    gwCall('preview', 'syncRegistryDetailGridWidth');
    const transitionRequestId = registryRequestSeq;
    const viewSeq = ((__gw_new) => (setAssetViewRenderSeq(__gw_new), __gw_new))(assetViewRenderSeq + 1);
    setAssetViewTopbarSnapshot(null);
    const contentRender = renderFastRegistryFolderContents(viewSeq);
    if(!contentRender) renderActiveAssetView();
    const bootSkeleton = document.getElementById('assetManagerBootSkeleton');
    if(bootSkeleton) bootSkeleton.hidden = true;
    if(!contentRender?.fromDomCache) scheduleRegistryMasonryLayout();
    scheduleRegistryVirtualWindow();
    requestAnimationFrame(() => setTimeout(() => {
        if(typeof window === 'undefined' || registrySessionSuspended || transitionRequestId !== registryRequestSeq || activeTab !== 'registry') return;
        if(contentRender?.fromDomCache){
            const content = root.querySelector('.registry-content');
            syncRegistryFacetLayout();
            syncRegistryDockSpace(content, content?.querySelector('.registry-selection-dock') || null);
            scheduleRegistryMasonryLayout({remeasure:false});
        }
        renderRegistryFreshNotice();
        refreshIcons();
        scheduleRegistryPreviewImages();
        scheduleAssetTouchbarReport();
        gwCall('preview', 'hydrateVideoStoryboardImages', document);
        notifyShellTreeSnapshot();
    }, 0));
    return true;
}

export { renderActiveAssetView, renderFastRegistryFolderTransition, renderRegistryManager };
export { renderRegistrySelectionBar, syncRegistrySelectionDom };
