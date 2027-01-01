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
import {ALLOWED_ROOT_FIELD_KEY, THUMBNAIL_DIRECTORY_FIELD_KEY, VERSION_CONFLICT_MESSAGE} from './registry-constants.js';
import {currentStatusElement, markInsertedTopbar, resolveEffectiveStatusText, resolveFontsTopbarSubtitleFromDom} from './registry-filters-board.js';
import {registryCategoryCount, registryDisplayedItemKey, registryPendingFreshCount, registryPendingFreshNoticeText, registryVisibleAssetList} from './registry-filters-folder.js';
import {customAssetLibraryBaseItems, normalizeRegistryAsset, setRegistryAssetCache} from './registry-filters-group.js';
import {announceTopbarStatus, disconnectFontsTopbarObserver, embeddedTopbarPresent, governanceSuggestionTotal, governanceTriggerLabel, openVisualSearchSettings, resolveEffectiveStatusOptions} from './registry-filters-query.js';
import {refreshIcons, registryCoverflowAssetsForItems, registryGroupedSections, registryVisibleAssets, showAssetFailure} from './registry-filters-rack.js';
import {showAssetNotice} from './registry-filters-source.js';
import {assetOrganizeTargetFromKey, registryStructureMemberAsset} from './registry-filters-structure.js';
import {registryAssetPageCacheEntry, registryFacetKindCount, registryTotalFromResponse, renderRegistryOverview, renderRegistryOverviewStats, syncRegistryScrollTopButton} from './registry-filters.js';
import {scheduleRegistryOverviewStatsLayout} from './registry-grid-group.js';
import {renderRegistryMetaTagsControl} from './registry-grid.js';
import {escapeAttr, escapeHtml, registryPendingNewItems} from './registry-helpers.js';
import {registryBoardCustomGroups, registryQueryString, renderRegistrySelectCapsule} from './registry-selection.js';
import {assetBoardById, root} from './registry-session.js';
import {assetTreeSelectedKey, detailViewerState, registryAssets, registryDetail, registryTotal, registryTotalKnown, selectedRegistryAssetId, setRegistryAssets, setRegistryDetail} from './registry-state-group.js';
import {activeTab, assetViewRenderSeq, assetViewTopbarSnapshot, boardFolderSelection, boardGroupSelection, boardReferenceCanvasSelection, currentIndexState, currentStatusText, fontsTopbarObserver, registryAspect, registryAssetStructures, registryFacets, registryPendingNewIds, registryPendingVanishedIds, registryQuery, registryReconcilePageIds, registrySearchMode, registrySelectedIds, registrySimple, setCurrentStatusText, setFontsTopbarObserver, setLastFontsTopbarSubtitle, setRegistryPendingNewIds, setRegistryPendingVanishedIds, setRegistryReconcilePageIds, workspaceContext} from './registry-state-structure.js';
import {canvasAssetsData, governanceDrawerOpen, governanceSuggestionsData, governanceSuggestionsError, governanceSuggestionsLoading, lutImportBusy, registryLayout} from './registry-state.js';
import {customBoardFolderIsHidden, notifyShellTreeSnapshot, renderAssetTreePanel} from './registry-tree-board.js';
import {registryAssetFolderPath, registryAssetMatchesFolder} from './registry-tree-group.js';
import {assetOrganizeWritableRoot, assetRackRoots} from './registry-tree.js';

function directoryFieldInput(key){
    if(key === THUMBNAIL_DIRECTORY_FIELD_KEY) return document.getElementById('thumbnailDirectory');
    if(key === ALLOWED_ROOT_FIELD_KEY) return document.getElementById('allowedRootPath');
    return document.getElementById('storageDir_' + key);
}
function focusTreeEditInput(id){
    requestAnimationFrame(() => {
        const input = document.getElementById(id);
        input?.focus();
        input?.select?.();
    });
}
function customAssetLibraryItems(board){
    const folderPath = boardFolderSelection[board?.id] || '';
    const groupId = boardGroupSelection[board?.id] || '';
    const referenceCanvasId = boardReferenceCanvasSelection[board?.id] || '';
    const group = groupId ? registryBoardCustomGroups(board).find(item => item.id === groupId) : null;
    const groupIds = group ? new Set(group.assetIds || []) : null;
    const referenceIds = referenceCanvasId ? new Set((canvasAssetsData.items || []).filter(item => item.canvas_id === referenceCanvasId).map(item => String(item.asset_id || '')).filter(Boolean)) : null;
    return customAssetLibraryBaseItems(board).filter(item => !customBoardFolderIsHidden(board?.id, registryAssetFolderPath(item)) && registryAssetMatchesFolder(item, folderPath) && (!groupIds || groupIds.has(item.id)) && (!referenceIds || referenceIds.has(item.id)));
}
function syncRegistryStatsUI(){

    if(typeof document === 'undefined') return;
    const statsHost = document.querySelector('.registry-overview-stats');
    if(statsHost){
        const temp = document.createElement('div');
        temp.innerHTML = renderRegistryOverviewStats();
        const nextSection = temp.querySelector('.registry-overview-stats');
        if(nextSection){
            statsHost.innerHTML = nextSection.innerHTML;
            refreshIcons();
        }
    }
    const lutTotal = Math.max(registryCategoryCount('lut'), registryFacetKindCount('lut'));
    const facetTotal = (registryFacets.categories || []).reduce((total, item) => total + Number(item.count || 0), 0)
        || (registryFacets.kinds || []).reduce((total, item) => total + Number(item.count || 0), 0);
    const globalTotal = Math.max(0, facetTotal - lutTotal);
    const footerStrong = document.querySelector('.registry-vault-footer strong');
    if(footerStrong && (facetTotal > 0 || registryTotalKnown)){
        const displayTotal = facetTotal > 0 ? globalTotal : Number(registryTotal || 0);
        footerStrong.textContent = Number(displayTotal).toLocaleString('zh-CN');
    }
    notifyShellTreeSnapshot();
}
function assetOrganizeDefaultRootId(){
    const selected = assetOrganizeTargetFromKey(assetTreeSelectedKey);
    if(selected) return selected.rootId;
    return assetRackRoots().map(root => String(root.id || '')).find(id => assetOrganizeWritableRoot(id)) || '';
}
function registryCoverflowRawItems(board=assetBoardById(activeTab)){
    return board?.system === false ? customAssetLibraryItems(board) : registryAssets;
}
function registryDisplayedItems(board=assetBoardById(activeTab)){
    const base = board?.system === false ? registryVisibleAssetList(customAssetLibraryItems(board)) : registryVisibleAssets();
    return registryGroupedSections(base, board).flatMap(section => section.items);
}
function registryEditImageCandidate(target){
    const board = assetBoardById(activeTab);
    if(activeTab !== 'registry' && board?.system !== false) return null;
    const focused = target?.closest?.('[data-registry-structure-card],[data-registry-card]')
        || document.activeElement?.closest?.('[data-registry-structure-card],[data-registry-card]');
    const structureType = focused?.dataset.registryStructureType || '';
    if(structureType === 'group') return {kind:'group'};
    if(structureType === 'version'){
        const structureId = String(focused.dataset.registryStructureCard || '').trim();
        const structure = registryAssetStructures.get(structureId);
        const assetId = String(structure?.current_asset_id || '').trim();
        return {kind:assetId ? 'asset' : 'missing', item:structure && assetId
            ? registryStructureMemberAsset(structure,assetId) || registryAssets.find(item => item.id === assetId) || null
            : null};
    }
    if(registrySelectedIds.size > 1) return {kind:'multiple'};
    const directId = String(focused?.dataset.registryCard || '').trim();
    if(directId.startsWith('structure:')) return {kind:'group'};
    const selectedId = directId || selectedRegistryAssetId || [...registrySelectedIds][0] || '';
    if(!selectedId) return null;
    const items = board?.system === false ? customAssetLibraryItems(board) : registryAssets;
    const item = items.find(value => String(value.id || value.asset_id || '') === selectedId)
        || registryAssets.find(value => String(value.id || value.asset_id || '') === selectedId)
        || (registryDetail?.id === selectedId ? registryDetail : null);
    return {kind:item ? 'asset' : 'missing',item};
}
function registryCoverflowAssets(board=assetBoardById(activeTab), extraItems=[]){
    return registryCoverflowAssetsForItems([
        ...registryCoverflowRawItems(board),
        ...(Array.isArray(extraItems) ? extraItems : []),
    ]);
}
function activeRegistryVisibleAssets(){
    return registryDisplayedItems(assetBoardById(activeTab));
}
function renderRegistryToolbar(board, title, subtitle, options={}){

    // 顶栏不再读取选中态与自定义分组态，也不再渲染这两颗按钮（含禁用态占位）。
    const searchLabel = board?.name || '全部资产';
    const coverflowAvailable = registryCoverflowAssets(board).length > 0;
    const coverflowLabel = coverflowAvailable ? '打开当前素材库 Coverflow' : '当前素材库没有图片或视频';
    const coverflowControl = `<button class="hw-btn registry-coverflow-open" type="button" data-registry-coverflow-open ${coverflowAvailable ? '' : 'disabled'} aria-label="${coverflowLabel}" title="${coverflowLabel}"><i data-lucide="images"></i><span>Coverflow</span></button>`;
    const embeddedVault = document.documentElement.classList.contains('vault-shell-embedded');

    // 「资产总览」页脚。嵌入式顶栏也不再读取父页隐藏按钮，避免第二套入口。
    // 独立（非嵌入）资产库页仍保留建议入口，见下方 governanceTrigger。
    const governanceTotal = governanceSuggestionTotal();
    const governanceBadge = governanceSuggestionsError ? '!' : governanceSuggestionsLoading ? '…' : governanceSuggestionsData ? String(governanceTotal) : '—';

    // 独立（非嵌入）资产库页保留原顶栏入口。governanceBadge 计算保留，供独立页角标使用。
    const governanceTrigger = document.documentElement.classList.contains('vault-shell-embedded') ? '' : '<button class="hw-btn governance-topbar-entry' + (governanceSuggestionsError ? ' has-error' : '') + '" type="button" data-governance-open aria-haspopup="dialog" aria-expanded="' + String(governanceDrawerOpen) + '" aria-label="' + escapeAttr(governanceTriggerLabel()) + '" title="' + escapeAttr(governanceTriggerLabel()) + '"><i data-lucide="list-checks"></i><span>建议</span><span class="governance-topbar-count" data-governance-total>' + escapeHtml(governanceBadge) + '</span></button>';
    if(embeddedVault && activeTab === 'scripts') options.hideHeading = true;
    const hideHeading = Boolean(options.hideHeading || (embeddedVault && ['prompts', 'canvas-assets', 'workflows'].includes(activeTab)));
    const transferControl = !board && ['assets', 'registry'].includes(activeTab)
        ? `<button class="hw-btn" type="button" data-transfer-open${workspaceContext?.active_workspace_id === 'ws_nas_01' ? '' : ' hidden'} aria-haspopup="dialog" aria-label="传输到工作区" title="把本机选择的文件显式传输到当前工作区"><i data-lucide="cloud-upload"></i><span>传输到工作区</span></button>`
        : '';
    return `<div class="content-toolbar registry-toolbar">
        ${options.hideHeading ? '' : (hideHeading ? '' : `<div class="content-heading"><strong>${escapeHtml(title)}</strong><span>${escapeHtml(subtitle)}</span></div>`)}
        <div class="registry-toolbar-controls">
            ${!board && document.documentElement.classList.contains('vault-shell-embedded') ? '<button class="hw-btn hw-btn-icon vault-filters-toggle" type="button" popovertarget="registryFacetPopover" title="目录层级" aria-label="目录层级"><i data-lucide="folder-tree"></i></button>' : ''}
            ${governanceTrigger}${coverflowControl}
            <button class="hw-btn registry-refresh" type="button" data-refresh-assets title="刷新资产" aria-label="刷新资产"><i data-lucide="refresh-cw"></i><span>刷新</span></button>
            ${transferControl}
            <label class="asset-search-wrap"><i data-lucide="search"></i><input id="registrySearch" class="asset-search" type="search" aria-label="搜索 ${escapeAttr(searchLabel)}" value="${escapeAttr(registryQuery)}" placeholder="搜索文件名 / 标签 / 画面内容 / ID"></label>
            ${registryQuery.trim() ? (registrySearchMode === 'hybrid'
                ? '<span class="hw-btn registry-search-mode-pill is-hybrid" data-search-mode="hybrid" title="已启用本地视觉语义与关键词双轨检索"><i data-lucide="sparkles"></i><span>语义+关键词</span></span>'
                : '<button class="hw-btn registry-search-mode-pill is-lexical" type="button" data-search-mode="lexical_only" data-open-visual-search-settings title="当前仅关键词匹配，点击前往设置页启用本地视觉搜图"><i data-lucide="scan-search"></i><span>仅关键词 · 前往设置开启</span></button>') : ''}
            <div class="registry-layout-switch btn-segmented-deck" role="group" aria-label="显示方式"><button class="btn-segmented-item btn-size-sm hw-btn-icon ${registryLayout === 'grid' ? 'is-active' : ''}" type="button" data-registry-layout="grid" title="方格视图" aria-label="方格视图" aria-pressed="${registryLayout === 'grid'}"><i data-lucide="grid-2x2"></i></button><button class="btn-segmented-item btn-size-sm hw-btn-icon ${registryLayout === 'list' ? 'is-active' : ''}" type="button" data-registry-layout="list" title="列表视图" aria-label="列表视图" aria-pressed="${registryLayout === 'list'}"><i data-lucide="list"></i></button></div>
            ${activeTab === 'projects' ? renderRegistrySelectCapsule({kind:'project', icon:'folder-kanban', label:'项目'}) : ''}
            ${renderRegistrySelectCapsule({kind:'sort', icon:'arrow-down-wide-narrow', label:'排序'})}
            ${renderRegistrySelectCapsule({kind:'group', icon:'layers', label:'分组'})}
            <button class="hw-btn" type="button" data-registry-aspect-toggle aria-pressed="${registryAspect === 'square'}" title="${registryAspect === 'square' ? '当前方格显示，点击恢复原始比例' : '当前原始比例，点击切换方格显示'}"><i data-lucide="square"></i><span>方格</span></button>
            <button class="hw-btn registry-toggle ${registrySimple ? 'is-active' : ''}" type="button" data-registry-simple-toggle aria-pressed="${registrySimple}"><i data-lucide="image"></i><span>简洁</span></button>
            ${typeof renderRegistryMetaTagsControl === 'function' ? renderRegistryMetaTagsControl() : ''}
            ${(options.lutImport || activeTab === 'lut') ? `<button class="hw-btn" type="button" data-registry-recycle-bin-open><i data-lucide="trash-2"></i><span>回收站</span></button><button class="hw-btn hw-btn-gold registry-lut-import-btn" type="button" data-lut-import-trigger ${(options.lutImportBusy || lutImportBusy) ? 'disabled="disabled" aria-busy="true"' : ''}><i data-lucide="upload"></i><span>${(options.lutImportBusy || lutImportBusy) ? '正在导入…' : '导入 LUT'}</span></button><input type="file" accept=".cube" multiple data-lut-import-input hidden>` : ''}
        </div>
    </div>`;
}
function embeddedAssetTopbarMarkup(snapshot){
    return `${renderRegistryOverview()}${renderRegistryToolbar(null, snapshot.title, snapshot.subtitle, {allowUrl:true,hideHeading:snapshot.hideHeading})}`;
}
function restoreEmbeddedAssetTopbar(seq){
    const snapshot = assetViewTopbarSnapshot;
    if(!snapshot || snapshot.seq !== seq || seq !== assetViewRenderSeq || snapshot.tab !== activeTab) return;
    if(snapshot.tab === 'fonts'){ observeFontsTopbarSubtitle(seq); const synced = resolveFontsTopbarSubtitleFromDom(); if(synced){ snapshot.subtitle = synced; if(synced !== '正在读取字库索引…' && synced !== '字体库加载失败') ((__gw_new) => (setLastFontsTopbarSubtitle(__gw_new), __gw_new))(synced); } }
    if(embeddedTopbarPresent()){ if(snapshot.tab === 'fonts'){ const node = root.querySelector('.content-heading span'); if(node && node.textContent !== snapshot.subtitle) node.textContent = snapshot.subtitle; } return; }
    root.insertAdjacentHTML('afterbegin', embeddedAssetTopbarMarkup(snapshot));
    markInsertedTopbar();
    scheduleRegistryOverviewStatsLayout(); syncRegistryScrollTopButton();
    try{
        refreshIcons();
    }catch(error){
        // 图标刷新失败不得连带把已经渲染成功的内容判成失败（调用方会 catch 后画错误面板）。
        console.error('资产视图图标刷新失败', error);
    }
}
function observeFontsTopbarSubtitle(seq){
    if(typeof MutationObserver !== 'function' || !root || fontsTopbarObserver) return;
    if(seq !== assetViewRenderSeq || activeTab !== 'fonts') return;
    let scheduled = false;
    const obs = new MutationObserver(() => {
        if(scheduled) return;
        scheduled = true;
        Promise.resolve().then(() => {
            scheduled = false;
            if(seq !== assetViewRenderSeq || activeTab !== 'fonts'){
                disconnectFontsTopbarObserver();
                return;
            }
            restoreEmbeddedAssetTopbar(seq);
        });
    });
    try{
        obs.observe(root, {childList:true, subtree:true, attributes:true, attributeFilter:['data-fonts-total', 'data-fonts-loading', 'data-fonts-error']});
        setFontsTopbarObserver(obs);
    }catch(_){}
}
function setStatus(text='准备就绪', options={}){
    setCurrentStatusText(resolveEffectiveStatusText(text, options)); if(activeTab === 'fonts') restoreEmbeddedAssetTopbar(assetViewRenderSeq);
    const el = currentStatusElement();
    if(el){
        const handled = options?.skipTopbar === true
            ? true
            : announceTopbarStatus(currentStatusText, typeof resolveEffectiveStatusOptions === 'function' ? resolveEffectiveStatusOptions(text, options) : options);
        if(!handled){
            const runner = el.querySelector?.('[data-gw-topbar-runner]');
            if(runner) runner.textContent = currentStatusText;
            else el.textContent = currentStatusText;
        }
        if(currentIndexState) el.setAttribute('data-gw-index-state', currentIndexState);
        else el.removeAttribute('data-gw-index-state');
        // 显式降级标记（用户 2026-09-21 裁决第 3 项）：未接入 / 暂不可用必须可被核验，
        // 不得静默。父页 /static/pages/assets.html 会读取该标记并同步展示。
        const kind = /未纳入当前切片/.test(currentStatusText) ? 'not_integrated'
            : (/暂时不可用/.test(currentStatusText) ? 'service_unavailable'
                : (/项目不存在|无权访问|权限不足|只读/.test(currentStatusText) ? 'forbidden' : ''));
        if(kind) el.setAttribute('data-gw-degradation', kind);
        else el.removeAttribute('data-gw-degradation');
    }
}
function showEmbeddedAssetViewFailure(seq, domain, error){

    // 过期代际的失败只记日志、不写面板——面板属于最后选中的那个视图。
    console.error(`资产视图渲染失败: ${domain || 'unknown'}`, error);
    if(seq !== assetViewRenderSeq) return;

    // 给出可操作的下一步：回总览或刷新重试，而不是重复两遍技术细节。
    const raw = String(error?.message || error || '视图加载失败').replace(/https?:\/\/\S+/g, '').trim();
    const message = escapeHtml(raw || '视图加载失败');
    // 复用既有面板类：非嵌入态保留左栏树，嵌入态 renderAssetTreePanel 本就返回空串。
    root.innerHTML = `${renderAssetTreePanel()}<section class="asset-panel asset-content asset-view-load-error" role="alert" data-asset-view-error><div class="content-toolbar"><div class="content-heading"><strong>视图加载失败</strong></div></div><div class="content-scroll"><div class="tree-empty">当前视图暂时无法加载：${message}<br>可点击左侧「资产总览」返回，或刷新页面后重试。</div></div></section>`;
    restoreEmbeddedAssetTopbar(seq);
}
async function apiJsonResponse(response){
    const res = await response;
    const data = await res.json().catch(() => ({}));
    if(res.status === 401) window.dispatchEvent(new CustomEvent('asset-auth-needed'));
    if(!res.ok){
        const detail = data.detail;
        const error = new Error((typeof detail === 'object' ? detail?.message : detail) || data.message || '操作失败');
        error.status = res.status;
        error.code = typeof detail === 'object' ? detail?.code : null;
        if(error.status === 409 && error.code === 'VERSION_CONFLICT'){
            error.message = VERSION_CONFLICT_MESSAGE;
            if(!arguments[1]?.suppressConflictSideEffects) setStatus(`${VERSION_CONFLICT_MESSAGE}（版本冲突）`);
            if(!arguments[1]?.suppressConflictSideEffects) void gwCall('organize', 'refreshCASReadState');
        }
        throw error;
    }
    return data;
}
function renderRegistryFreshNotice(){
    // 顶部待看提示：由用户决定何时刷新，绝不自动重排网格
    const host = document.querySelector('[data-registry-fresh-notice]');
    if(!host){
        if(registryPendingFreshCount()) setStatus(registryPendingFreshNoticeText());
        return;
    }

    // 不再 remove() 宿主，避免提示条消失后整树渲染前永久失效。
    if(!registryPendingFreshCount()){ host.innerHTML = ''; return; }
    host.innerHTML = `<button class="hw-btn registry-fresh-capsule" type="button" data-registry-fresh-apply><i data-lucide="refresh-cw"></i><span>${escapeHtml(registryPendingFreshNoticeText())}</span></button>`;
    refreshIcons();
}
function reportRegistryWriteRefreshFailure(message, error){
    const reason = error?.message || error || '列表读取失败';
    const text = `${message}：${reason}`;
    setStatus(text);
    showAssetFailure(message, error);
    return text;
}
function runAssetViewRenderer(seq, domain, request, invoke){
    const fail = error => showEmbeddedAssetViewFailure(seq, domain, error);
    Promise.resolve(request).then(api => {
        // 切走后旧 Promise 回来不得写入当前视图（内容与顶栏都只属于最后选中的视图）。
        if(seq !== assetViewRenderSeq) return;
        let outcome;
        try{
            outcome = invoke(api);
        }catch(error){
            fail(error);
            return;
        }
        restoreEmbeddedAssetTopbar(seq);
        // 接住返回值：域渲染器以后改成 async 时，内容落地后要再补一次顶栏，失败仍落到同一面板。
        Promise.resolve(outcome).then(() => restoreEmbeddedAssetTopbar(seq)).catch(fail);
    }).catch(fail);
}
function showVlmConfigGuide(message=''){
    const text = message || '尚未配置可用的 VLM 视觉模型，请前往「设置 → 智能检索与媒体分析」配置';
    setStatus(text);
    showAssetNotice(text, 'error', 8000, {
        label: '前往设置',
        onClick: () => openVisualSearchSettings(),
    });
}
async function reconcileRegistryIndexChanges(){
    // 轻量对账（契约：后台刷新保留现有网格）：
    // - 已显示素材的原地更新（标签/元数据/时间戳）静默合并，不打乱顺序、不重渲染；
    // - 新增素材进入待看缓冲，以"新素材提示"呈现，由用户点击后显式刷新；
    // - 已显示素材从当前页消失同样只记录，不在浏览中抽卡。
    const queryKey = registryQueryString();
    const data = await apiJsonResponse(assetManagerApi.getRegistryAssets(queryKey)).catch(() => null);
    if(!data) return false;
    setRegistryAssetCache(queryKey, registryAssetPageCacheEntry(data));
    const incoming = (Array.isArray(data.items) ? data.items : []).map(normalizeRegistryAsset);
    const incomingById = new Map(incoming.map(item => [item.id, item]));
    const displayedIds = new Set(registryAssets.map(item => item.id));
    let metadataChanged = false;
    setRegistryAssets(registryAssets.map(item => {
        const fresh = incomingById.get(item.id);
        if(!fresh) return item;
        const before = registryDisplayedItemKey(item);
        const after = registryDisplayedItemKey(fresh);
        if(before !== after) metadataChanged = true;
        return {...item, ...fresh};
    }));
    const newIds = [];
    incoming.forEach(item => { if(!displayedIds.has(item.id)) newIds.push(item.id); });
    const vanishedIds = [...registryReconcilePageIds].filter(id => !incomingById.has(id) && displayedIds.has(id));
    if(newIds.length || vanishedIds.length){
        setRegistryPendingNewIds(new Set([...(registryPendingNewIds || new Set()), ...newIds]));
        setRegistryPendingVanishedIds(new Set([...(registryPendingVanishedIds || new Set()), ...vanishedIds]));
        // 暂存新素材完整对象（已 normalize）供 applyPendingRegistryAssets 前插复用；
        // 本函数保持"对账核心不前插网格"契约：这里只写数据缓冲，不做任何网格 DOM 操作。
        newIds.forEach(id => { const item = incomingById.get(id); if(item) registryPendingNewItems.set(id, item); });
        renderRegistryFreshNotice();
    }
    registryTotalFromResponse(data);
    setRegistryReconcilePageIds(new Set(incoming.map(item => item.id)));
    if(selectedRegistryAssetId && incomingById.has(selectedRegistryAssetId)){
        setRegistryDetail(registryDetail ? {...registryDetail, ...incomingById.get(selectedRegistryAssetId)} : {...incomingById.get(selectedRegistryAssetId)});
    }
    if(detailViewerState.open && detailViewerState.source === 'registry'){
        detailViewerState.items = detailViewerState.items.map(item => incomingById.has(item.id) ? {...item, ...incomingById.get(item.id)} : item);
    }
    return metadataChanged;
}

export { activeRegistryVisibleAssets, apiJsonResponse, assetOrganizeDefaultRootId, customAssetLibraryItems };
export { directoryFieldInput, focusTreeEditInput, reconcileRegistryIndexChanges, registryCoverflowAssets };
export { registryDisplayedItems, registryEditImageCandidate, renderRegistryFreshNotice, renderRegistryToolbar };
export { reportRegistryWriteRefreshFailure, restoreEmbeddedAssetTopbar, runAssetViewRenderer, setStatus };
export { showVlmConfigGuide, syncRegistryStatsUI };
