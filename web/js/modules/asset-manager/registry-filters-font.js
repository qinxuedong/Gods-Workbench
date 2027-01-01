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
import {REGISTRY_ROUTE_PENDING_KEY, REGISTRY_SESSION_KEY} from './registry-constants.js';
import {setActiveTab} from './registry-filters-board.js';
import {getRegistryStatusInFlight, refreshRegistryAssetStructures, refreshRegistryFacetData} from './registry-filters-facet.js';
import {applyRegistryFilterDefinition, applyRegistryIndexReconcile, maybeCheckpointSyncIndexStats, scheduleRegistryPrefetch} from './registry-filters-filter.js';
import {cancelRegistryPrefetchTimer, isRegistryAbortError, registryHasMoreAssets} from './registry-filters-folder.js';
import {abortRegistryAssetRequests, beginRegistryAssetRequest, registryAppendDomContext, setRegistryAssetCache} from './registry-filters-group.js';
import {applyRegistryStatusForRequest, refreshRegistryAssets} from './registry-filters-preview.js';
import {syncRegistryVaultFooter} from './registry-filters-rack.js';
import {clearInterruptedIndexJobState, contextSentinelBusy, handleInterruptedIndexJob, showAssetNotice} from './registry-filters-source.js';
import {assetOrganizeVisibilityTargetFromKey, registryDirectoryScopeSignature} from './registry-filters-structure.js';
import {apiJsonResponse, registryDisplayedItems, setStatus} from './registry-filters-tree.js';
import {render} from './registry-filters-virtual.js';
import {applyRegistryAssetResponse, registryAssetPageCacheEntry, registryCategoryLabel, registryStatusJobKey, registryStatusRootTotal, registryVirtualizationEnabled, resetRegistryScroll} from './registry-filters.js';
import {ensureBuiltinLutsRegistered} from './registry-grid-board.js';
import {appendRegistryAssetPageCards, promoteRegistryGridToVirtual} from './registry-grid-source.js';
import {REGISTRY_INDEX_TERMINAL_STATES, assetTreeExpanded, registryPendingNewItems} from './registry-helpers.js';
import {REGISTRY_INDEX_ACTIVE_STATES, clearActiveIndexJobState, normalizeIndexJobRecord, updateActiveIndexJobProgress} from './registry-index-jobs.js';
import {registryQueryString} from './registry-selection.js';
import {assetBoardById, invalidateRegistryAssetCache, registryAssetsQueryCache, root} from './registry-session.js';
import {registryAssets, registryNavFolder, registryPageLoading, registryProjectEntityFilter, registryProjectFilterId, registryRequestSeq, registryRootId, registryStatus, selectedCanvasAssetIds, setActiveCanvasAssetCanvasId, setActiveCanvasAssetCategory, setAssetTreeSelectedKey, setRegistryAssets, setRegistryNavFolder, setRegistryPageLoading, setRegistryProjectEntityFilter, setRegistryProjectFilterId, setRegistryRequestSeq, setRegistryRootId, setRegistryStatCategory, setRegistryTotal, setRegistryTotalKnown, setSelectedCanvasAssetId} from './registry-state-group.js';
import {activeTab, registryAutoPollDisposed, registryBrowseInteracted, registryGroupSimilar, registryNextCursor, registryNextOffset, registryPrefetchInFlight, registryPrefetchPromise, registryStructureBootstrapPromise, savedScrollPositions, setActiveTabValue, setBoardFolderSelection, setBoardSourceSelection, setRegistryLoadError, setRegistryPendingNewIds, setRegistryPendingVanishedIds, setRegistryReconcilePageIds, setRegistryRequestAbortController} from './registry-state-structure.js';
import {registryLoading, registryObservedJobKey, registryPrefetchQueryKey, setRegistryDirectoryScopeSettled, setRegistryFolderTransitionHandoff, setRegistryObservedJobKey, setRegistryPendingFolderTransition} from './registry-state.js';
import {notifyShellTreeSnapshot} from './registry-tree-board.js';
import {saveAssetTreeState} from './registry-tree.js';

async function loadMoreRegistryAssets(){
    if(registryLoading || registryPageLoading || !registryHasMoreAssets()) return;
    const requestId = registryRequestSeq; if(typeof GW_DEFERRED !== 'undefined') GW_DEFERRED.governance?.cancelGovernanceSuggestions?.();
    const offset = registryNextOffset;
    const cursor = registryNextCursor;
    if(!Number.isFinite(offset) || offset < 0) return;
    const queryKey = registryQueryString({offset,cursor});
    setRegistryPageLoading(true);
    cancelRegistryPrefetchTimer();
    // 【修复浏览刷新】加载前一律不整树 render()：网格快路径原地同步哨兵忙态；
    // 列表/分组布局回退路径同样只原地同步哨兵（分组顺序语义仍需收尾一次 render()，
    // 但加载前的整树重建已消除——原先加载前后各一次 render()，翻倍且引发跳顶）。
    const appendContext = registryAppendDomContext();
    let appendTarget = appendContext;
    contextSentinelBusy(appendContext ? appendContext.scrollRoot : root.querySelector('.registry-assets-scroll'), true);
    let appendedIds = [];
    let structurePresentationChanged = false;
    let promoteToVirtual = false;
    try {
        const cached = registryAssetsQueryCache.get(queryKey);
        let data = cached;
        if(!data && registryPrefetchInFlight && registryPrefetchQueryKey === queryKey && registryPrefetchPromise){
            // 【浏览预加载】命中进行中的预取：共享同一请求等待落地，不重复发起网络请求；
            // 预取完成后数据已在缓存中，直接读出消费。
            data = await registryPrefetchPromise.then(() => registryAssetsQueryCache.get(queryKey)).catch(() => null);
        }
        if(!data){
            const signal = beginRegistryAssetRequest();
            data = signal
                ? await apiJsonResponse(assetManagerApi.getRegistryAssets(queryKey, {signal}))
                : await apiJsonResponse(assetManagerApi.getRegistryAssets(queryKey));
        }
        if(requestId !== registryRequestSeq) return;
        setRegistryAssetCache(queryKey, registryAssetPageCacheEntry(data));
        const existingIds = new Set(registryAssets.map(item => item.id));
        applyRegistryAssetResponse(data, {append:true});
        // Keep structure discovery proportional to this page.  Re-querying the
        // accumulated registry IDs here turns every page append into an
        // increasingly expensive full-library fan-out.
        appendedIds = (Array.isArray(data.items) ? data.items : [])
            .map(item => String(item?.id || ''))
            .filter(id => id && !existingIds.has(id));

        // 结构查询共用同一个请求序号，抢跑会递增序号、把首屏页的结果作废在 await 检查点。
        if(registryStructureBootstrapPromise){
            await registryStructureBootstrapPromise.catch(() => {});
            if(requestId !== registryRequestSeq) return;
        }
        const structuresChanged = await refreshRegistryAssetStructures({
            requestId,
            assetIds: appendedIds,
            replace:false,
        });
        if(requestId !== registryRequestSeq) return;
        structurePresentationChanged = structuresChanged;
        // The first page is intentionally rendered as a normal grid so the

        // window crosses the virtualization threshold, upgrade the grid in
        // place instead of a whole-tree render(), so the scroll anchor and the
        // surrounding chrome survive the transition.
        if(appendTarget){
            const board = activeTab === 'registry' ? null : assetBoardById(activeTab);
            const shouldVirtualize = registryVirtualizationEnabled(registryDisplayedItems(board), board);
            if(shouldVirtualize !== appendTarget.virtual){
                promoteToVirtual = shouldVirtualize && !appendTarget.virtual && !structurePresentationChanged;
                appendTarget = null;
            }
        }
        if(appendTarget && !structurePresentationChanged){
            const appendedItems = appendedIds
                .map(id => registryAssets.find(item => item.id === id))
                .filter(Boolean);
            appendRegistryAssetPageCards(appendedItems, appendContext);
        }
    } catch(err) {
        if(requestId === registryRequestSeq && err.status === 409 && err.code === 'VERSION_CONFLICT'){
            // 集合变化后丢弃旧游标、预取与缓存，重新读取第一页，不拼接不同快照。
            await refreshRegistryAssets();
            setStatus('资产列表已变化，已重新读取第一页');
        } else if(requestId === registryRequestSeq && !isRegistryAbortError(err)) setStatus(err.message || '加载更多资产失败');
    } finally {
        if(requestId !== registryRequestSeq) return;
        setRegistryRequestAbortController(null);
        setRegistryPageLoading(false);
        if(promoteToVirtual){

            const promoted = promoteRegistryGridToVirtual();
            if(appendContext) contextSentinelBusy(appendContext.scrollRoot, false);
            if(promoted){
                if(!registryHasMoreAssets()) appendContext?.scrollRoot.querySelector('.registry-infinite-sentinel')?.remove();
                syncRegistryVaultFooter();
            } else {
                // 原地升级前置条件失效（布局/分组在本次加载中变化）时的兜底路径。
                render();
            }
        } else if(appendTarget && !structurePresentationChanged){
            // Fast path has already updated the existing sentinel and cards.
            if(appendContext){
                // 快路径收尾：仅同步哨兵忙态，不重建任何卡片节点；已无更多资产时摘除哨兵，避免残留误导文案
                contextSentinelBusy(appendContext.scrollRoot, false);
                if(!registryHasMoreAssets()) appendContext.scrollRoot.querySelector('.registry-infinite-sentinel')?.remove();
            }
            syncRegistryVaultFooter();
        } else {
            render();
            requestAnimationFrame(() => {
                if(requestId !== registryRequestSeq) return;
                document.querySelector('[data-registry-load-more]')?.focus({preventScroll:true});
            });
        }
        // 【浏览预加载】本页应用完成后的空闲时机预取下一页数据（只进缓存，不改游标、不重建 DOM）
        scheduleRegistryPrefetch();
    }
}
async function pollRegistryAutomaticIndexCore(){
    const previousStatus = registryStatus;
    const status = await getRegistryStatusInFlight().catch(() => null);
    if(!status || registryAutoPollDisposed || typeof window === 'undefined' || typeof document === 'undefined') return;
    const rawActive = status?.overview?.active_job || null;
    const rawLast = status?.overview?.last_job || null;
    const rawJob = rawActive || rawLast || {};
    const job = normalizeIndexJobRecord(rawJob) || {};
    const nextKey = registryStatusJobKey(status);
    const changed = Boolean(nextKey && nextKey !== registryObservedJobKey);
    applyRegistryStatusForRequest(status, registryRequestSeq, registryQueryString());
    if(changed) ((__gw_new) => (setRegistryObservedJobKey(__gw_new), __gw_new))(nextKey);
    if(rawActive && REGISTRY_INDEX_ACTIVE_STATES.has(job.status)){
        clearInterruptedIndexJobState();
        const progressText = `后台索引中：已扫描 ${job.scanned} 项`;
        updateActiveIndexJobProgress(job.id, job.sourceName, job.status, job.scanned, progressText);
        setStatus(progressText, {indexSticky:true, phase:'progress'});
        maybeCheckpointSyncIndexStats(job.id);
        return;
    }
    if(!rawActive && job.status === 'interrupted'){
        clearActiveIndexJobState(job.id);
        handleInterruptedIndexJob(rawLast, job.sourceName);
        if(changed){
            invalidateRegistryAssetCache('index-job');
            await refreshRegistryFacetData();
            setStatus('上次索引已中断，点击重新扫描/继续', {forceClearIndex:true, phase:'done', tone:'danger'});
        }
        return;
    }
    const completedChange = changed && REGISTRY_INDEX_TERMINAL_STATES.has(job.status);
    const assetChanged = job.scanned > 0 || registryStatusRootTotal(status) !== registryStatusRootTotal(previousStatus);
    if(completedChange){
        clearActiveIndexJobState(job.id);
        invalidateRegistryAssetCache('index-job');
        if(job.status === 'succeeded' || job.status === 'completed'){
            clearInterruptedIndexJobState();
            if(assetChanged){
                await applyRegistryIndexReconcile(job);
            } else {
                await refreshRegistryFacetData();
                setStatus(`已自动索引 ${job.scanned} 个新增或变更文件`, {forceClearIndex:true, phase:'done'});
            }
        } else {
            await refreshRegistryFacetData();
            const endMsg = job.status === 'failed'
                ? `后台索引失败${job.error_code ? `（${job.error_code}）` : ''}`
                : (job.status === 'cancelled' ? '后台索引已取消' : `后台索引已结束（${job.status}）`);
            setStatus(endMsg, {forceClearIndex:true, phase:'done', tone: job.status === 'failed' ? 'danger' : 'info'});
        }
    }
}
function handleRegistryFontClicks(event, target){
const registryStat = target.closest?.('[data-registry-stat]');
    if(registryStat){
        return (async () => {
        const category = registryStat.dataset.registryStat || '';
        if(category === 'font'){

            setRegistryStatCategory('');
            setAssetTreeSelectedKey('system:fonts');
            assetTreeExpanded.add('system:fonts');
            setActiveTabValue('fonts');
            saveAssetTreeState();
            render();
            return;
        }
        if(category === 'reference-canvas'){

            // 树选中态同步到「画布资产」节点下的「全部画布」分类子节点。
            setRegistryStatCategory('');
            setAssetTreeSelectedKey('system:canvas-assets:cat:all');
            setActiveTabValue('canvas-assets');
            setActiveCanvasAssetCategory('all');
            setActiveCanvasAssetCanvasId('');
            setSelectedCanvasAssetId('');
            selectedCanvasAssetIds.clear();
            saveAssetTreeState();
            render();
            return;
        }
        const hadFolderScope = Boolean(registryNavFolder.rootId || registryNavFolder.path || registryRootId || registryProjectFilterId || registryProjectEntityFilter);
        setRegistryPendingFolderTransition(null);
        setRegistryFolderTransitionHandoff(null);
        setRegistryNavFolder({rootId:'', path:''});
        setRegistryRootId('');
        setRegistryProjectFilterId('');
        setRegistryProjectEntityFilter(null);
        setRegistryLoadError('');
        setRegistryAssets([]);
        setRegistryTotal(0);
        setRegistryTotalKnown(false);
        applyRegistryFilterDefinition({category, groupSimilar:registryGroupSimilar});
        resetRegistryScroll({clearVirtualCache:true});

        // 即切换回资产总览并应用该分类筛选，保证「切换回资产分类仍可正常筛选」。
        if(activeTab !== 'registry') ((__gw_new) => (setActiveTabValue(__gw_new), __gw_new))('registry');
        setAssetTreeSelectedKey('registry');
        // 【审核残留修复】统计卡筛选同样收口持久化（侧栏选中清空后旧 mine:* 键不应残留）。
        saveAssetTreeState();
        notifyShellTreeSnapshot();
        if(hadFolderScope){
            const scopeNotice = `已切换至全库${registryCategoryLabel(category)}`;
            setStatus(scopeNotice);
            showAssetNotice(scopeNotice, 'success', 3500);
            const noticeEl = document.querySelector('[data-asset-notice]');
            if(noticeEl){
                noticeEl.dataset.assetNoticePlacement = 'bottom';
                noticeEl.style.top = 'auto';
                noticeEl.style.bottom = '56px';
                noticeEl.style.minWidth = '0';
                noticeEl.style.width = 'max-content';
                noticeEl.style.pointerEvents = 'none';
                const closeBtn = noticeEl.querySelector('[data-asset-notice-close]');
                if(closeBtn) closeBtn.style.pointerEvents = 'auto';
            }
        }

        if(category === 'lut'){
            try { await ensureBuiltinLutsRegistered(); } catch(err){ setStatus(err.message || '内置 LUT 登记失败'); }
        }
        try {
            await refreshRegistryAssets(true, {resetScroll:true});
        } catch(err){
            if(!isRegistryAbortError(err)) setStatus(err?.message || '资产列表加载失败');
        }
        return;

        })();
    }
    return false;
}
async function gwSetMountedRootAssetsHidden(rootTarget, hidden){
    const target = assetOrganizeVisibilityTargetFromKey(rootTarget?.key);
    if(!target) return {status:'invalid-target'};
    const result = await gwCall('organize', 'setMountedRootAssetsHidden', target, Boolean(hidden));
    if(result?.status !== 'saved') return result || {status:'failed'};

    // 显隐切换仅改变可见性过滤，不增删物理目录：同步目录作用域签名，避免后续
    // refreshRegistryAssetsRequest 误判为目录变更并清空已展开的子目录树缓存。
    if(typeof registryDirectoryScopeSignature === 'function') ((__gw_new) => (setRegistryDirectoryScopeSettled(__gw_new), __gw_new))(registryDirectoryScopeSignature());
    notifyShellTreeSnapshot();

    // 存储设置 revision 独立于 registry revision：同时废弃缓存与在途旧列表代际。
    invalidateRegistryAssetCache('mounted-root-visibility');
    setRegistryRequestSeq(registryRequestSeq + (1));
    abortRegistryAssetRequests();
    registryPendingNewItems.clear();
    setRegistryPendingNewIds(new Set());
    setRegistryPendingVanishedIds(new Set());
    setRegistryReconcilePageIds(new Set());
    const refreshes = await Promise.allSettled([
        refreshRegistryAssets(true, {invalidateCache:true}),
        refreshRegistryFacetData(),
    ]);
    notifyShellTreeSnapshot();
    const refreshFailed = refreshes.some(item => item.status === 'rejected');
    if(refreshFailed){
        const message = '显隐设置已保存，但浏览状态刷新失败，请手动刷新素材库';
        setStatus(message);
        gwCall('organize', 'showAssetOrganizeToast', message);
        return {status:'saved-refresh-failed', error:refreshes.find(item => item.status === 'rejected')?.reason};
    }
    // 分面统计在列表请求后异步更新；两者完成后重绘，确保顶部统计读取新分面。
    render();
    setStatus(hidden ? '已隐藏该文件夹素材' : '已显示该文件夹素材');
    return {status:'saved'};
}
async function restoreRegistryBrowseSession(){
    try {
        const navigation = performance.getEntriesByType?.('navigation')?.[0];
        const saved = JSON.parse(sessionStorage.getItem(REGISTRY_SESSION_KEY) || 'null');
        const restoreForShellRoute = sessionStorage.getItem(REGISTRY_ROUTE_PENDING_KEY) === '1';
        sessionStorage.removeItem(REGISTRY_SESSION_KEY);
        sessionStorage.removeItem(REGISTRY_ROUTE_PENDING_KEY);
        const parentNavigation = window.parent !== window ? window.parent.performance.getEntriesByType?.('navigation')?.[0] : navigation;
        if(!saved || navigation?.type === 'reload' || (parentNavigation?.type === 'reload' && !restoreForShellRoute) || registryBrowseInteracted) return;
        setRegistryNavFolder(saved.folder || {rootId:'', path:''});
        setBoardSourceSelection(saved.sources || {});
        setBoardFolderSelection(saved.folders || {});
        if(saved.tab === 'registry' && (registryNavFolder.rootId || registryNavFolder.path)) await refreshRegistryAssets(false);
        if(saved.tab && saved.tab !== 'registry' && assetBoardById(saved.tab)){
            await gwCall('organize', 'activateAssetBoard', saved.tab);
            if(registryLoading) await refreshRegistryAssets(false);
        } else if(saved.tab && saved.tab !== 'registry' && !assetBoardById(saved.tab)){
            setActiveTab('registry');
            setAssetTreeSelectedKey('registry');
        }
        render();
        const desired = Math.max(0, Number(saved.scroll) || 0);
        let scroll = root.querySelector('.registry-assets-scroll');
        while(scroll && desired > scroll.scrollHeight - scroll.clientHeight && registryHasMoreAssets()){
            const previous = registryNextOffset;
            await loadMoreRegistryAssets();
            if(registryNextOffset === previous) break;
            scroll = root.querySelector('.registry-assets-scroll');
        }
        savedScrollPositions.registry = desired;
        return desired;
    } catch(_) {}
}

export { gwSetMountedRootAssetsHidden, handleRegistryFontClicks, loadMoreRegistryAssets };
export { pollRegistryAutomaticIndexCore, restoreRegistryBrowseSession };
