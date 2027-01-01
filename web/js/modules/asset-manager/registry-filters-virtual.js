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
import {GW_DEFERRED} from './state.js';
import {gwCall} from './domain-gate.js';
import {setActiveTab} from './registry-filters-board.js';
import {mergePendingRegistryAssetsIntoModel} from './registry-filters-folder.js';
import {mergeRegistryAssetUpdate, registryRelatedAssetIds, registrySyncDomContext} from './registry-filters-group.js';
import {disconnectFontsTopbarObserver, scheduleAssetTouchbarReport} from './registry-filters-query.js';
import {areRegistryStructureSameTypeAssets, refreshIcons, registryStructureIsRenderable} from './registry-filters-rack.js';
import {renderBoardNavigation} from './registry-filters-source.js';
import {normalizeRegistryAssetStructure, registryStructureMemberAsset} from './registry-filters-structure.js';
import {apiJsonResponse, renderRegistryFreshNotice, setStatus} from './registry-filters-tree.js';
import {disconnectRegistryScrollTopObserver, registrySyncApplyScrollCleanup, registrySyncRefreshReconcileBaseline} from './registry-filters.js';
import {registryStructureTypeDisplayName, restoreRegistryVirtualScroll, syncRegistryPreviewScope} from './registry-grid-folder.js';
import {disconnectRegistryPreviewScheduling, scheduleRegistryOverviewStatsLayout} from './registry-grid-group.js';
import {scheduleRegistryPreviewImages} from './registry-grid-query.js';
import {insertPendingRegistryCards, scheduleRegistryVirtualWindow} from './registry-grid-source.js';
import {captureRegistryPreviewImages, restoreRegistryPreviewImages} from './registry-grid.js';
import {embeddedSettingsPage, registryPendingNewItems} from './registry-helpers.js';
import {registryActiveSelectedIds} from './registry-selection-board.js';
import {renderActiveAssetView, renderFastRegistryFolderTransition} from './registry-selection-group.js';
import {registryQueryString, scheduleRegistryMasonryLayout, syncRegistryFolderTransitionBusy} from './registry-selection.js';
import {assetBoardById, captureRegistrySessionSelection, root} from './registry-session.js';
import {detailViewerState, registryAssets, registryDetailPanelCollapsed, registryRequestSeq, selectedRegistryAssetId, setAssetTreeSelectedKey, setRegistryBulkPanel, setRegistryDetail, setRegistryManageMode, setRegistrySelectionAnchorId, setSelectedRegistryAssetId} from './registry-state-group.js';
import {activeTab, lastRenderedAssetTab, registryAssetStructures, registryFocusRestoreId, registryPendingNewIds, registrySelectedIds, savedScrollPositions, setLastRenderedAssetTab, setRegistryFocusRestoreId, setRegistryPendingNewIds, setRegistryStructureMutationId} from './registry-state-structure.js';
import {registryAssetStructuresRevision, registryLoading, registryLoadingFrameRendered, registryPendingApplyScrollBound, registryPendingFolderTransition, registryPreviewScheduleRevision, setRegistryAssetStructuresRevision, setRegistryPendingApplyScrollBound} from './registry-state.js';
import {closeRegistryStructureMenu} from './registry-structure-menu.js';
import {notifyShellTreeSnapshot, systemBoardRackActive} from './registry-tree-board.js';
import {renderAssetTreeBreadcrumb} from './registry-tree.js';

function render(){
    if(registryPendingFolderTransition && registryLoading && registryPendingFolderTransition.requestId === registryRequestSeq && registryPendingFolderTransition.targetActiveTab === activeTab){ syncRegistryFolderTransitionBusy(true); return; } else if(arguments[0]?.skipRegistryScrollRestore && renderFastRegistryFolderTransition()) return;
    if(lastRenderedAssetTab === 'lut' && activeTab !== 'lut'){
        GW_DEFERRED.lut?.cancelLutAsyncOperations?.();
        GW_DEFERRED.recycle?.invalidateRecycleOperations?.();
    }
    if(lastRenderedAssetTab === 'fonts' && activeTab !== 'fonts'){
        GW_DEFERRED.fonts?.cancelFontsAsyncOperations?.(); disconnectFontsTopbarObserver();
    }
    setLastRenderedAssetTab(activeTab);
    captureRegistrySessionSelection();
    if(embeddedSettingsPage){
        disconnectRegistryScrollTopObserver(); gwCall('settings', 'renderGlobalDirectorySettings');
        return;
    }
    syncRegistryPreviewScope();

    // 结构查询、外壳快照等异步入口再整页重绘只会画出一模一样的第二帧加载态。
    // 折叠它以保证一次点击 ≤2 帧；终态 render 时 registryLoading 已置 false，
    // 首屏 bootstrap 时 registryLoadingFrameRendered 为空，两者都不受影响。
    if(registryLoading && registryLoadingFrameRendered && registryLoadingFrameRendered === registryQueryString()) return;
    const skipRegistryScrollRestore = Boolean(arguments[0]?.skipRegistryScrollRestore), registryPreviewCache = skipRegistryScrollRestore ? new Map() : captureRegistryPreviewImages();
    disconnectRegistryPreviewScheduling();
    const previewScheduleRevision = registryPreviewScheduleRevision;
    const focusedRegistryCard = skipRegistryScrollRestore ? null : document.activeElement?.closest?.('[data-registry-card]');
    const registryFocusId = skipRegistryScrollRestore ? '' : registryFocusRestoreId || focusedRegistryCard?.dataset?.registryCard || '';
    const scheduleRegistryPreviews = () => {
        if(previewScheduleRevision === registryPreviewScheduleRevision) scheduleRegistryPreviewImages();
    };
    // 【修复问题4】在重新渲染前，保存当前标签页的滚动位置
    const contentScroll = document.querySelector('.content-scroll');
    if(contentScroll){
        if(skipRegistryScrollRestore){ savedScrollPositions.registry = 0; contentScroll.scrollTop = 0; }
        else if(activeTab === 'registry' || assetBoardById(activeTab)?.system === false) savedScrollPositions.registry = contentScroll.scrollTop;
        else if(contentScroll.scrollTop > 0 && activeTab === 'assets') savedScrollPositions.assets = contentScroll.scrollTop;
        else if(contentScroll.scrollTop > 0 && activeTab === 'workflows') savedScrollPositions.workflows = contentScroll.scrollTop;
        else if(contentScroll.scrollTop > 0 && activeTab === 'prompts') savedScrollPositions.prompts = contentScroll.scrollTop;
        else if(contentScroll.scrollTop > 0 && activeTab === 'local') savedScrollPositions.local = contentScroll.scrollTop;
        else if(contentScroll.scrollTop > 0 && activeTab === 'canvas-assets') savedScrollPositions.canvas = contentScroll.scrollTop;
    }
    // 【修复问题4-增强】按卡片身份锚定滚动：优先聚焦卡片，其次视口内第一张卡片；找不到时仍走序号回退
    let registryScrollAnchorId = '';
    let registryScrollAnchorOffset = 0;
    if(!skipRegistryScrollRestore && (activeTab === 'registry' || assetBoardById(activeTab)?.system === false) && contentScroll){
        const anchorCard = document.activeElement?.closest?.('[data-registry-card]')
            || [...contentScroll.querySelectorAll('[data-registry-card]')].find(card => {
                const rect = card.getBoundingClientRect();
                const scrollRect = contentScroll.getBoundingClientRect();
                return rect.bottom > scrollRect.top && rect.top < scrollRect.bottom;
            })
            || contentScroll.querySelector('[data-registry-card]');
        if(anchorCard){
            registryScrollAnchorId = anchorCard.dataset.registryCard || '';
            registryScrollAnchorOffset = anchorCard.getBoundingClientRect().top - contentScroll.getBoundingClientRect().top;
        }
    }
    const openSelectCapsule = root.querySelector('.registry-toolbar-select.is-open[data-registry-select-capsule]'), openSelectKind = openSelectCapsule?.dataset?.registrySelectCapsule || '', openSelectFocusOption = openSelectCapsule ? (document.activeElement?.closest?.('[data-registry-select-option]')?.dataset?.registrySelectOption || '') : '', openSelectFocusTrigger = Boolean(openSelectCapsule && document.activeElement?.closest?.('[data-registry-select-trigger]')), scrollState = [...document.querySelectorAll('.nav-scroll,.content-scroll,.detail-scroll')]
        .filter(el => !skipRegistryScrollRestore || !el.classList.contains('content-scroll'))
        .map((el, index) => ({index, top:el.scrollTop, left:el.scrollLeft}));
    renderBoardNavigation();
    renderAssetTreeBreadcrumb();
    const customLibraryActive = assetBoardById(activeTab)?.system === false;
    const systemRackActive = systemBoardRackActive();
    const pageClass = String(activeTab || 'assets').replace(/[^a-z0-9_-]/gi, '-');
    root.className = `asset-manager-root asset-tree-layout asset-manager-root-page-${pageClass}${activeTab === 'local' ? ' asset-manager-root-local' : ''}${activeTab === 'registry' ? ' asset-manager-root-registry' : ''}${customLibraryActive ? ' asset-manager-root-library' : ''}${customLibraryActive && registryDetailPanelCollapsed ? ' registry-detail-collapsed' : ''}${activeTab === 'lut' && registryDetailPanelCollapsed ? ' registry-detail-collapsed' : ''}${activeTab === 'fonts' ? ' asset-manager-root-fonts' : ''}${systemRackActive ? ' asset-manager-root-rack' : ''}`;
    gwCall('preview', 'syncRegistryDetailGridWidth');
    renderActiveAssetView(); if(openSelectKind){ const c = root.querySelector(`[data-registry-select-capsule="${CSS.escape(openSelectKind)}"]`), t = c?.querySelector('[data-registry-select-trigger]'), m = c?.querySelector('.registry-select-menu'); if(c){ c.classList.add('is-open'); t?.setAttribute('aria-expanded', 'true'); if(m) m.hidden = false; (openSelectFocusOption ? c.querySelector(`[data-registry-select-option="${CSS.escape(openSelectFocusOption)}"]`) : (openSelectFocusTrigger ? t : null))?.focus?.({preventScroll:true}); } }
    if(activeTab === 'registry' || customLibraryActive) renderRegistryFreshNotice();
    restoreRegistryPreviewImages(registryPreviewCache);
    if(activeTab === 'registry' || customLibraryActive){
        if(skipRegistryScrollRestore){const newScroll = root.querySelector('.registry-assets-scroll'); if(newScroll) newScroll.scrollTop = 0;}
        else restoreRegistryVirtualScroll(root.querySelector('.registry-assets-scroll'), contentScroll?.scrollTop ?? savedScrollPositions.registry, registryScrollAnchorId, registryScrollAnchorOffset);
    }
    refreshIcons();
    const bootSkeleton = document.getElementById('assetManagerBootSkeleton');
    if(bootSkeleton) bootSkeleton.hidden = true;
    scheduleRegistryMasonryLayout();
    scheduleRegistryVirtualWindow();
    if(scrollState.length){
        requestAnimationFrame(() => {
            document.querySelectorAll('.nav-scroll,.content-scroll,.detail-scroll').forEach((el, index) => {
                const saved = scrollState.find(item => item.index === index);
                if(!saved) return;
                el.scrollTop = saved.top;
                el.scrollLeft = saved.left;
            });
            scheduleRegistryPreviews();
        });
    } else scheduleRegistryPreviews();
    // 【修复问题4】在渲染完成后，恢复当前标签页的滚动位置
    requestAnimationFrame(() => {
        const newContentScroll = document.querySelector('.content-scroll');
        if(newContentScroll){
            let targetScroll = 0; if(skipRegistryScrollRestore){ newContentScroll.scrollTop = 0; return; }
            if(activeTab === 'registry') targetScroll = savedScrollPositions.registry;
            else if(activeTab === 'assets') targetScroll = savedScrollPositions.assets;
            else if(activeTab === 'workflows') targetScroll = savedScrollPositions.workflows;
            else if(activeTab === 'prompts') targetScroll = savedScrollPositions.prompts;
            else if(activeTab === 'local') targetScroll = savedScrollPositions.local;
            else if(activeTab === 'canvas-assets') targetScroll = savedScrollPositions.canvas;
            if(targetScroll > 0) newContentScroll.scrollTop = targetScroll;
            // 【修复问题4-增强】优先把锚点卡片恢复到原视口位置；卡片不存在时保持上方位置回退
            if(registryScrollAnchorId){
                const anchorCard = newContentScroll.querySelector(`[data-registry-card="${CSS.escape(registryScrollAnchorId)}"]`);
                if(anchorCard){
                    const anchorTop = anchorCard.getBoundingClientRect().top - newContentScroll.getBoundingClientRect().top;
                    newContentScroll.scrollTop = Math.max(0, newContentScroll.scrollTop + anchorTop - registryScrollAnchorOffset);
                }
            }
        }
    });
    if(registryFocusId){
        requestAnimationFrame(() => {
            const card = document.querySelector(`[data-registry-card="${CSS.escape(registryFocusId)}"]`);
            if(!card) return;
            card.scrollIntoView({block:'nearest'});
            card.focus({preventScroll:true});
            if(registryFocusRestoreId === registryFocusId) ((__gw_new) => (setRegistryFocusRestoreId(__gw_new), __gw_new))('');
        });
    }
    scheduleAssetTouchbarReport();
    gwCall('preview', 'hydrateVideoStoryboardImages', document);

    notifyShellTreeSnapshot();
    scheduleRegistryOverviewStatsLayout();
}
function registrySyncBindDeferredApply(){
    // 用户正在浏览下方内容（滚动容器离开顶部）：暂不插入以免顶走当前视口内容，
    // 保留“新素材”提示，注册一次性滚动监听——用户滚回顶部时自动补插，无需点击。
    if(registryPendingApplyScrollBound) return;
    setRegistryPendingApplyScrollBound(event => {
        const target = event.target?.closest?.('.registry-assets-scroll');
        if(!target || target.scrollTop > 4) return;
        registrySyncApplyScrollCleanup();
        applyPendingRegistryAssets();
    });
    document.addEventListener('scroll', registryPendingApplyScrollBound, true);
}
function applyPendingRegistryAssets(){
    // 消费待看缓冲：新素材自动新增进已加载列表，且绝不刷新/替换/重排已加载内容。
    if(!registryPendingNewIds.size){
        registrySyncApplyScrollCleanup();
        return;
    }
    const context = registrySyncDomContext();
    if(!context){
        // 不在注册表标签页/看板视图：只更新数据模型，清空新素材缓冲避免重复提示，
        // 待用户切回该标签页的下一次 render() 自然包含；消失素材提示按现状保留。
        mergePendingRegistryAssetsIntoModel();
        const appliedIds = [...registryPendingNewIds];
        registryPendingNewItems.clear();
        setRegistryPendingNewIds(new Set());
        registrySyncRefreshReconcileBaseline(appliedIds);
        renderRegistryFreshNotice();
        return;
    }
    if(context.scrollRoot.scrollTop > 4){
        registrySyncBindDeferredApply();
        return;
    }
    // 视口在顶部：立即合并数据模型并前插卡片
    registrySyncApplyScrollCleanup();
    const appliedIds = [...registryPendingNewIds];
    const deduped = mergePendingRegistryAssetsIntoModel();
    registryPendingNewItems.clear();
    setRegistryPendingNewIds(new Set());
    insertPendingRegistryCards(deduped, context);
    registrySyncRefreshReconcileBaseline(appliedIds);
    // 提示同步：新素材已应用即从提示移除；仍有消失素材则保留其提示（消失语义=现状，仅缓冲不抽卡）
    renderRegistryFreshNotice();
}
async function releaseRegistryRelations(assetIds=[]){
    const ids = [...new Set(assetIds.map(value => String(value || '').trim()).filter(Boolean))];
    if(ids.length < 2) throw new Error('至少选择两个素材才能解除关联');
    const removedPairs = [];
    for(const from of ids){
        for(const to of ids){
            if(from === to) continue;
            try {
                await apiJsonResponse(assetManagerApi.removeRegistryAssetRelation(from, to));
                removedPairs.push(`${from}->${to}`);
            } catch(err) {
                // 只有「关系不存在」才是可跳过的正常情况；
                // 素材已不存在等其它 404 必须上抛，不能被当成「本来就没关联」吞掉。
                if(err?.code === 'RELATION_NOT_FOUND') continue;
                throw err;
            }
        }
    }
    // 本地同步已解除的对端，菜单状态与详情面板立即反映真实结果。
    if(removedPairs.length){
        const removed = new Set(removedPairs);
        registryAssets.forEach(item => {
            if(!Array.isArray(item.related_assets)) return;
            const id = String(item.id || '');
            item.related_assets = item.related_assets.filter(asset => {
                const targetId = String(asset?.id || asset?.asset_id || '');
                return !removed.has(`${id}->${targetId}`) && !removed.has(`${targetId}->${id}`);
            });
        });
    }
    setStatus(removedPairs.length ? `已解除 ${removedPairs.length} 条素材关联` : '选中素材之间没有可解除的关联');
    if(detailViewerState.open && detailViewerState.source === 'registry') gwCall('preview', 'renderDetailViewer');
    else render();
}
async function createRegistryVersionStructure(assetIds=[]){
    const ids = [...new Set((assetIds || []).map(value => String(value || '').trim()).filter(Boolean))];
    const available = new Map(registryAssets.map(item => [String(item.id || ''), item]));
    const selectedAssets = ids.map(id => available.get(id));
    if(ids.length < 2 || selectedAssets.some(item => !item) || !areRegistryStructureSameTypeAssets(selectedAssets)){
        throw new Error('仅支持至少两项同类型素材合并为版本结构');
    }
    if(typeof assetManagerApi.createAssetStructure !== 'function') throw new Error('版本结构接口尚未加载');
    setRegistryStructureMutationId('create-version');
    try {
        const data = await apiJsonResponse(assetManagerApi.createAssetStructure({
            kind:'version',
            asset_ids:ids,
            current_asset_id:ids[0],
            expected_version:registryAssetStructuresRevision,
        }));
        setRegistryAssetStructuresRevision(registryAssetStructuresRevision + (1));
        const structure = normalizeRegistryAssetStructure(data?.structure || {});
        if(!registryStructureIsRenderable(structure)) throw new Error('服务端未返回可用的版本结构');
        registryAssetStructures.set(structure.id, structure);
        registrySelectedIds.clear();
        captureRegistrySessionSelection({force:true});
        setRegistrySelectionAnchorId('');
        setRegistryManageMode(false);
        setRegistryBulkPanel('');
        setSelectedRegistryAssetId(structure.current_asset_id);
        setRegistryDetail(registryAssets.find(item => item.id === selectedRegistryAssetId) || null);
        closeRegistryStructureMenu();
        setRegistryStructureMutationId('');
        render();
        setStatus(`已合并 ${structure.members.length} 项${registryStructureTypeDisplayName(selectedAssets[0])}素材为版本结构`);
    } finally {
        setRegistryStructureMutationId('');
    }
}
async function createRegistryGroupStructure(assetIds=[]){
    const ids = [...new Set((assetIds || []).map(value => String(value || '').trim()).filter(Boolean))];
    const available = new Map(registryAssets.map(item => [String(item.id || ''), item]));
    const selectedAssets = ids.map(id => available.get(id));
    if(ids.length < 2 || selectedAssets.some(item => !item) || !areRegistryStructureSameTypeAssets(selectedAssets)){
        throw new Error('仅支持至少两项同类型素材合并为组结构');
    }
    if(typeof assetManagerApi.createAssetStructure !== 'function') throw new Error('组结构接口尚未加载');
    setRegistryStructureMutationId('create-group');
    try {
        const data = await apiJsonResponse(assetManagerApi.createAssetStructure({
            kind:'group',
            asset_ids:ids,
            current_asset_id:ids[0],
            expected_version:registryAssetStructuresRevision,
        }));
        setRegistryAssetStructuresRevision(registryAssetStructuresRevision + (1));
        const structure = normalizeRegistryAssetStructure(data?.structure || {});
        if(!registryStructureIsRenderable(structure) || structure.structure_type !== 'group') throw new Error('服务端未返回可用的组结构');
        registryAssetStructures.set(structure.id, structure);
        registrySelectedIds.clear();
        captureRegistrySessionSelection({force:true});
        setRegistrySelectionAnchorId('');
        setRegistryManageMode(false);
        setRegistryBulkPanel('');
        setSelectedRegistryAssetId(structure.current_asset_id);
        setRegistryDetail(registryAssets.find(item => item.id === selectedRegistryAssetId) || registryStructureMemberAsset(structure, selectedRegistryAssetId) || null);
        closeRegistryStructureMenu();
        setRegistryStructureMutationId('');
        render();
        setStatus(`已合并 ${structure.members.length} 项${registryStructureTypeDisplayName(selectedAssets[0])}素材为组结构`);
    } finally {
        setRegistryStructureMutationId('');
    }
}
async function relateSelectedRegistryAssets(assetIds=[]){
    const explicit = [...new Set((assetIds || []).map(value => String(value || '').trim()).filter(Boolean))];
    const ids = explicit.length ? explicit : registryActiveSelectedIds(assetBoardById(activeTab));
    if(ids.length < 2){ setStatus('至少选择两个素材才能建立关联'); return; }
    const data = await apiJsonResponse(assetManagerApi.relateRegistryAssets({asset_ids:ids,relation_type:'related'}));
    (data.assets || []).forEach(mergeRegistryAssetUpdate);

    // 否则菜单判不出「已关联」，会一直停在「合并为关联结构」。
    const anchor = ids[0];
    const relations = Array.isArray(data?.relations) ? data.relations : [];
    const relatedTargets = relations
        .filter(relation => String(relation?.from_asset_id || '') === anchor)
        .map(relation => String(relation?.to_asset_id || '').trim())
        .filter(Boolean);
    if(relatedTargets.length){
        const anchorItem = registryAssets.find(item => String(item.id || '') === anchor);
        if(anchorItem){
            const existing = new Set(registryRelatedAssetIds(anchorItem));
            const summaries = relatedTargets
                .filter(targetId => !existing.has(targetId))
                .map(targetId => {
                    const target = registryAssets.find(item => String(item.id || '') === targetId);
                    return target
                        ? {id:target.id, asset_id:target.id, name:target.name, kind:target.kind}
                        : {id:targetId, asset_id:targetId};
                });
            if(summaries.length) anchorItem.related_assets = [...(anchorItem.related_assets || []), ...summaries];
        }
        // 双向同步：让被关联的目标素材也记录与 anchor 的关联，避免右键反向选择时出现判定盲区
        relatedTargets.forEach(targetId => {
            const targetItem = registryAssets.find(item => String(item.id || '') === targetId);
            if(targetItem){
                const existing = new Set(registryRelatedAssetIds(targetItem));
                if(!existing.has(anchor)){
                    const summary = anchorItem
                        ? {id:anchorItem.id, asset_id:anchorItem.id, name:anchorItem.name, kind:anchorItem.kind}
                        : {id:anchor, asset_id:anchor};
                    targetItem.related_assets = [...(targetItem.related_assets || []), summary];
                }
            }
        });
    }
    if(detailViewerState.open && detailViewerState.source === 'registry') gwCall('preview', 'renderDetailViewer');
    else render();
    setStatus(`已关联 ${ids.length} 个素材`);
}
function syncActivateRegistryOverview(){
    setActiveTab('registry');
    setAssetTreeSelectedKey('registry');
    render();
}

export { applyPendingRegistryAssets, createRegistryGroupStructure, createRegistryVersionStructure };
export { relateSelectedRegistryAssets, releaseRegistryRelations, render, syncActivateRegistryOverview };
