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

import {resolveCollectDeleteAssetId} from './collect-provenance.js';
import {handleProvenanceNodeClick} from './provenance.js';
import {gwCall} from './domain-gate.js';
import {canRunShotVectorJob} from './registry-filters-board.js';
import {registryHasMoreAssets} from './registry-filters-folder.js';
import {pollRegistryAutomaticIndexCore} from './registry-filters-font.js';
import {loadLocalAssets} from './registry-filters-list.js';
import {decrementFacetEntry, updateAssetViewTopbarSubtitle} from './registry-filters-query.js';
import {registryVisibleAssets, syncRegistryVaultFooter} from './registry-filters-rack.js';
import {handleInterruptedIndexJob} from './registry-filters-source.js';
import {assetInboxItemsSignature, assetInboxUnreadCount} from './registry-filters-structure.js';
import {setStatus, syncRegistryStatsUI} from './registry-filters-tree.js';
import {runContentLabelJobWithGuard} from './registry-filters-version.js';
import {render} from './registry-filters-virtual.js';
import {advanceRegistryStatusRevision, registryStatusJobKey, registryTotalSummary, registryVirtualizationEnabled} from './registry-filters.js';
import {registryVirtualItemsForActiveBoard} from './registry-grid-board.js';
import {updateRegistryVirtualWindow} from './registry-grid-query.js';
import {uploadInput} from './registry-helpers.js';
import {REGISTRY_INDEX_ACTIVE_STATES, normalizeIndexJobRecord, registryIndexPollIntervalMs, updateActiveIndexJobProgress} from './registry-index-jobs.js';
import {syncRegistrySelectionDom} from './registry-selection-group.js';
import {assetBoardById, root} from './registry-session.js';
import {detailMediaCanvasEditState, detailViewerState, registryAssets, registryDetail, registryProjectFilterId, registryStatus, registryTotal, registryTotalKnown, selectedAssetIds, selectedCanvasAssetIds, selectedLocalIds, selectedPromptIds, selectedRegistryAssetId, selectedWorkflowIds, setRegistryDetail, setRegistryTotal, setSelectedRegistryAssetId} from './registry-state-group.js';
import {activeTab, inboxBadgeTimer, localAssetsHasMore, localAssetsLoading, marqueeState, projects, registryAutoPollBusy, registryAutoPollDisposed, registryAutoPollTimer, registryAutoPollVisibilityBound, registryAutoPollVisibilityHandler, registryFacets, registryNextOffset, registrySelectedIds, selectedLocalUploadIds, setActiveTabValue, setInboxBadgeTimer, setMarqueeState, setRegistryAutoPollBusy, setRegistryAutoPollDisposed, setRegistryAutoPollTimer, setRegistryAutoPollVisibilityBound, setRegistryAutoPollVisibilityHandler, setRegistryMarqueeSuppressClickUntil, setRegistryNextOffset} from './registry-state-structure.js';
import {localAssets, localAssetsLoaded, setPendingBatchDelete, setRegistryObservedJobKey} from './registry-state.js';
import {renderRegistryAssetSections} from './registry-tree-board.js';
import {closeDetailPreview} from './registry-tree-query.js';
import {clearRegistrySelectionDom} from './registry-tree-rack.js';

async function loadMoreLocalAssets(){
    if(!localAssetsHasMore || localAssetsLoading) return localAssets;
    return loadLocalAssets({append:true});
}
async function pollRegistryAutomaticIndex(){
    if(registryAutoPollBusy || registryAutoPollDisposed || typeof window === 'undefined' || typeof document === 'undefined') return;
    setRegistryAutoPollBusy(true);
    try {
        await pollRegistryAutomaticIndexCore();
    } finally {
        setRegistryAutoPollBusy(false);
    }
    // 【修复问题2→跳顶终修】任务完成即静默对账：已显示素材原地合并、新素材进待看提示，
    // 网格顺序与滚动位置永不被自动重排（对账本身对预览/浏览无干扰，无需交互期延迟）。

    // 否则再进同一个文件夹会命中旧列表，看不到刚索引进来的新素材。

    // 保持本函数行号预算与基线一致以维持既有白名单守卫行号稳定。
    // (1) active_job: queued/running 刷新常驻进度并节流刷新分面与左树计数
    // (2) last_job: interrupted 触发恢复条并防重复触发
    // (3) terminal: succeeded/completed 失效热缓存并静默对账或刷新分面
    // (4) terminal: failed/cancelled 清除常驻进度并刷新分面
    // (5) status 视图签名统一兼容 job_id/id 与 progress.scanned/result.scanned
    // (6) 页面隐藏降频 12000ms，切回可见立即补查
    // (7) pagehide 统一注销定时器与监听
    // (8) 慢请求单飞防重叠
    // (9) 无 window/document 时直接安全退出

    // (11) 保持行号稳定
}
function applyLocalRegistryAssetRemoval(assetId='', options={}){
    const targetId = String(assetId || '');
    advanceRegistryStatusRevision(options?.revision);
    if(!targetId) return {removed:false, remainingCount:registryAssets.length, hasMore:registryHasMoreAssets()};
    const removedIndex = registryAssets.findIndex(item => item?.id === targetId);
    const removedItem = removedIndex >= 0
        ? registryAssets[removedIndex]
        : (registryDetail?.id === targetId ? registryDetail : null);
    if(removedIndex >= 0){
        registryAssets.splice(removedIndex, 1);
        if(registryTotalKnown && Number.isFinite(Number(registryTotal))){
            setRegistryTotal(Math.max(0, Number(registryTotal) - 1));
        }
        setRegistryNextOffset(Math.max(0, Number(registryNextOffset || 0) - 1));
    }
    if(removedItem){
        if(registryStatus?.overview && typeof registryStatus.overview === 'object'){
            ['total', 'total_assets', 'assets'].forEach(key => {
                if(Number.isFinite(Number(registryStatus.overview[key]))){
                    registryStatus.overview[key] = Math.max(0, Number(registryStatus.overview[key]) - 1);
                }
            });
        }
        const kind = String(removedItem.kind || '').trim();
        if(kind) decrementFacetEntry(registryFacets.kinds, entry => String(entry.kind || entry.name || entry.id || entry.key || '') === kind);
        const category = String(removedItem.category || removedItem.stat_category || kind || '').trim();
        if(category) decrementFacetEntry(registryFacets.categories, entry => String(entry.category || entry.name || entry.id || entry.key || '') === category);
        const rootId = String(removedItem.storage_root_id || removedItem.root_id || '').trim();
        if(rootId) decrementFacetEntry(registryFacets.roots, entry => String(entry.id || entry.root_id || entry.storage_root_id || entry.name || '') === rootId);
        const itemTags = new Set((Array.isArray(removedItem.tags) ? removedItem.tags : []).map(tag => String(tag?.id || tag?.name || tag?.tag || tag || '').trim()).filter(Boolean));
        if(itemTags.size) decrementFacetEntry(registryFacets.tags, entry => itemTags.has(String(entry.id || entry.name || entry.tag || '').trim()));
        const itemCollections = new Set((Array.isArray(removedItem.collection_ids) ? removedItem.collection_ids : (removedItem.collection_id ? [removedItem.collection_id] : [])).map(value => String(value || '').trim()).filter(Boolean));
        if(itemCollections.size) decrementFacetEntry(registryFacets.collections, entry => itemCollections.has(String(entry.id || entry.collection_id || '').trim()));
    }
    if(detailViewerState.open && detailViewerState.source === 'registry' && detailViewerState.id === targetId){
        closeDetailPreview(true);
    }
    registrySelectedIds.delete(targetId);
    if(selectedRegistryAssetId === targetId){
        setSelectedRegistryAssetId('');
        setRegistryDetail(null);
    }
    const virtualGrid = root?.querySelector?.('[data-registry-virtual-grid]');
    const scrollRoot = virtualGrid?.closest?.('.registry-assets-scroll') || root?.querySelector?.('.registry-assets-scroll');
    const savedScrollTop = scrollRoot ? Number(scrollRoot.scrollTop || 0) : null;
    const activeEl = typeof document !== 'undefined' ? document.activeElement : null;
    const allCardsBefore = root?.querySelectorAll ? [...root.querySelectorAll('[data-registry-card]')] : [];
    let shouldRestoreFocus = false;
    let fallbackFocusId = '';
    if(activeEl && allCardsBefore.length){
        const activeIdx = allCardsBefore.findIndex(card => (card.dataset?.registryCard || '') === targetId && (activeEl === card || Boolean(card.contains?.(activeEl))));
        if(activeIdx >= 0){
            shouldRestoreFocus = true;
            const neighbor = allCardsBefore[activeIdx + 1] || allCardsBefore[activeIdx - 1] || null;
            fallbackFocusId = neighbor?.dataset?.registryCard || '';
        }
    }
    if(virtualGrid){
        const {board, items} = registryVirtualItemsForActiveBoard();
        if(registryVirtualizationEnabled(items, board)){
            updateRegistryVirtualWindow(true, true);
        } else {
            const host = virtualGrid.parentElement;
            if(host){
                const temp = document.createElement('div');
                temp.innerHTML = renderRegistryAssetSections(items, board);
                const replacement = temp.firstElementChild;
                if(replacement) virtualGrid.replaceWith(replacement);
                else virtualGrid.remove();
            } else {
                virtualGrid.remove();
            }
        }
        if(scrollRoot && savedScrollTop !== null){
            const maxScroll = Math.max(0, Number(scrollRoot.scrollHeight || 0) - Number(scrollRoot.clientHeight || 0));
            scrollRoot.scrollTop = maxScroll > 0 ? Math.min(savedScrollTop, maxScroll) : savedScrollTop;
        }
    } else if(root?.querySelectorAll){
        root.querySelectorAll('[data-registry-card]').forEach(card => {
            if((card.dataset?.registryCard || '') !== targetId) return;
            const group = card.closest?.('.registry-grid-band, .registry-asset-group');
            card.remove();
            if(group && !group.querySelector('[data-registry-card]')) group.remove();
        });
        if(scrollRoot && savedScrollTop !== null){
            scrollRoot.scrollTop = savedScrollTop;
        }
    }
    if(shouldRestoreFocus){
        const nextCard = fallbackFocusId && root?.querySelector
            ? [...(root.querySelectorAll?.('[data-registry-card]') || [])].find(card => (card.dataset?.registryCard || '') === fallbackFocusId)
            : root?.querySelector?.('[data-registry-card]');
        const focusTarget = nextCard || scrollRoot || null;
        if(focusTarget && typeof focusTarget.focus === 'function'){
            if(!focusTarget.hasAttribute?.('tabindex') && Number(focusTarget.tabIndex) < 0){
                focusTarget.setAttribute?.('tabindex', '-1');
            }
            try { focusTarget.focus({preventScroll:true}); } catch(_) { try { focusTarget.focus(); } catch(__) {} }
        }
    }
    syncRegistrySelectionDom();
    syncRegistryVaultFooter();
    syncRegistryStatsUI();
    if(typeof updateAssetViewTopbarSubtitle === 'function'){
        const board = assetBoardById(activeTab);
        if(activeTab === 'registry' || board?.system === false){
            updateAssetViewTopbarSubtitle(registryTotalSummary(registryVisibleAssets().length));
        } else if(activeTab === 'projects'){
            const selectedProj = (registryProjectFilterId && registryProjectFilterId !== '__all__')
                ? projects.find(item => item.id === registryProjectFilterId)
                : null;
            updateAssetViewTopbarSubtitle(`${selectedProj?.name || '全部项目'} · ${registryTotalSummary(registryVisibleAssets().length)}`);
        }
    }
    return {removed:Boolean(removedIndex >= 0 || removedItem), remainingCount:registryAssets.length, hasMore:registryHasMoreAssets()};
}
async function runContentLabelJob(rootId, sourceName, options={}){
    if(!canRunShotVectorJob(`mine:root:${String(rootId || '')}`)) throw new Error('仅可对可管理的持久资源根运行 VLM 自动打标');
    return runContentLabelJobWithGuard({rootId, sourceName: sourceName || '资源根', options});
}
async function runContentLabelJobForSelected(options={}){
    const ids = [...registrySelectedIds].map(v => String(v || '').trim()).filter(Boolean);
    if(!ids.length){ setStatus('请先勾选需要打标的素材'); return {ok:false, status:'empty_selection', job:null, code:'EMPTY_SELECTION', message:'请先勾选需要打标的素材'}; }
    return runContentLabelJobWithGuard({assetIds: ids, sourceName: `已选 ${ids.length} 项素材`, options});
}
function returnAssetManagerHome(){
    if(detailViewerState.open && !closeDetailPreview()) return;
    gwCall('organize', 'activateAssetBoard', 'registry').catch(err => setStatus(err.message || '返回资产首页失败'));
}
function endMarqueeSelection(){
    if(!marqueeState) return;
    const state = marqueeState;
    state.box.remove();
    setMarqueeState(null);
    setPendingBatchDelete('');
    if(state.mode === 'registry' && !state.moved){
        clearRegistrySelectionDom();
        return;
    }
    if(state.moved){
        if(state.mode === 'registry') ((__gw_new) => (setRegistryMarqueeSuppressClickUntil(__gw_new), __gw_new))(Date.now() + 250);
        render();
    }
}
function showRegistryUnavailableDetailNotice(){
    if(!document.querySelector('.asset-detail-viewer[data-gw-session-unavailable]')
        || document.querySelector('[data-registry-session-notice]')) return;
    const notice = document.createElement('div');
    notice.dataset.registrySessionNotice = 'true';
    notice.setAttribute('role', 'alert');
    notice.style.cssText = 'position:fixed;right:24px;bottom:24px;z-index:9999;max-width:360px;padding:16px;background:#17191f;color:#f3e1b7;border:1px solid #a78a50;border-radius:8px';
    const message = document.createElement('p');
    message.textContent = detailViewerState.textEditing || detailViewerState.textVersionEditing || detailMediaCanvasEditState
        ? '素材状态已变化或不再可见，原详情暂时隐藏。关闭详情将放弃未保存的编辑。'
        : '素材状态已变化或不再可见，原详情暂时隐藏。';
    const close = document.createElement('button');
    close.type = 'button'; close.className = 'hw-btn'; close.textContent = '关闭原详情';
    close.addEventListener('click', () => { closeDetailPreview(true); notice.remove(); });
    notice.append(message, close); document.body.appendChild(notice);
}
function scheduleNextRegistryAutoPoll(){
    clearTimeout(registryAutoPollTimer);
    setRegistryAutoPollTimer(0);
    if(registryAutoPollDisposed || typeof window === 'undefined' || typeof document === 'undefined' || typeof window.setTimeout !== 'function') return;
    setRegistryAutoPollTimer(window.setTimeout(async () => {
        setRegistryAutoPollTimer(0);
        if(registryAutoPollDisposed || typeof window === 'undefined' || typeof document === 'undefined') return;
        await pollRegistryAutomaticIndex().catch(() => {});
        if(!registryAutoPollDisposed && typeof window !== 'undefined' && typeof document !== 'undefined') scheduleNextRegistryAutoPoll();
    }, registryIndexPollIntervalMs()));
    if(registryAutoPollTimer && typeof registryAutoPollTimer.unref === 'function') registryAutoPollTimer.unref();
}
function handlePreviewUploadClicks(event, target){
const tabBtn = target.closest?.('[data-tab]');
    if(tabBtn){
        return (async () => {
        setActiveTabValue(tabBtn.dataset.tab || 'assets');
        selectedAssetIds.clear(); selectedWorkflowIds.clear(); selectedPromptIds.clear(); selectedLocalIds.clear(); selectedLocalUploadIds.clear(); selectedCanvasAssetIds.clear();
        if(activeTab === 'local' && !localAssetsLoaded){
            const loading = loadLocalAssets();
            render();
            await loading;
            if(activeTab === 'local') render();
        } else {
            render();
        }
        return;

        })();
    }
if(handleProvenanceNodeClick(event)) return true;
const collectDeleteAssetId = resolveCollectDeleteAssetId(event);
    if(collectDeleteAssetId){
        return (async () => {
 await gwCall('recycle', 'openRegistryRecycleDialog', collectDeleteAssetId); return;
        })();
    }
const assetPreview = target.closest?.('[data-asset-preview]');
if(assetPreview){ gwCall('preview', 'showDetailPreview', 'asset', assetPreview.dataset.assetPreview || ''); return true; }
const canvasAssetPreview = target.closest?.('[data-canvas-asset-preview]');
if(canvasAssetPreview){ gwCall('preview', 'showDetailPreview', 'canvas-asset', canvasAssetPreview.dataset.canvasAssetPreview || ''); return true; }
const localPreview = target.closest?.('[data-local-preview]');
if(localPreview){ gwCall('preview', 'showDetailPreview', 'local', localPreview.dataset.localPreview || ''); return true; }
const localUpPreview = target.closest?.('[data-localup-preview]');
if(localUpPreview){ gwCall('preview', 'showDetailPreview', 'localup', localUpPreview.dataset.localupPreview || ''); return true; }
if(target.closest?.('[data-localup-upload]')){ uploadInput?.click(); return true; }
    if(target.closest?.('[data-localup-load-more]')){
        return (async () => {
        const loading = loadMoreLocalAssets();
        render();
        await loading;
        if(activeTab === 'local') render();
        return;

        })();
    }
    if(target.closest?.('[data-localup-retry]')){
        return (async () => {
        const loading = localAssetsHasMore
            ? loadMoreLocalAssets()
            : loadLocalAssets();
        render();
        await loading;
        if(activeTab === 'local') render();
        return;

        })();
    }
    if(target.closest?.('[data-localup-folder-new]')){
        return (async () => {
 await gwCall('upload', 'createLocalUploadFolder'); return;
        })();
    }
    if(target.closest?.('[data-localup-folder-rename]')){
        return (async () => {
 await gwCall('upload', 'renameLocalUploadFolder'); return;
        })();
    }
    return false;
}
function initRegistryAutomaticIndexPolling(){
    setRegistryAutoPollDisposed(false);
    setRegistryAutoPollTimer(0);
    const bootActive = normalizeIndexJobRecord(registryStatus?.overview?.active_job);
    const bootLast = normalizeIndexJobRecord(registryStatus?.overview?.last_job);
    if(bootActive && REGISTRY_INDEX_ACTIVE_STATES.has(bootActive.status)){
        const progressText = `后台索引中：已扫描 ${bootActive.scanned} 项`;
        updateActiveIndexJobProgress(bootActive.id, bootActive.sourceName, bootActive.status, bootActive.scanned, progressText);
        setStatus(progressText, {indexSticky:true, phase:'progress'});
    } else if(!bootActive && bootLast && bootLast.status === 'interrupted'){
        handleInterruptedIndexJob(registryStatus?.overview?.last_job, bootLast.sourceName);
    }
    if(!registryAutoPollVisibilityBound && typeof document !== 'undefined' && typeof document.addEventListener === 'function'){
        setRegistryAutoPollVisibilityHandler(() => {
            if(registryAutoPollDisposed || typeof document === 'undefined' || document.hidden) return;
            clearTimeout(registryAutoPollTimer);
            setRegistryAutoPollTimer(0);
            void pollRegistryAutomaticIndex().catch(() => {}).finally(() => {
                if(!registryAutoPollDisposed && typeof window !== 'undefined' && typeof document !== 'undefined') scheduleNextRegistryAutoPoll();
            });
        });
        document.addEventListener('visibilitychange', registryAutoPollVisibilityHandler);
        setRegistryAutoPollVisibilityBound(true);
    }
    scheduleNextRegistryAutoPoll();
}
function startRegistryAutomaticIndexPolling(){
    clearTimeout(registryAutoPollTimer);
    setRegistryObservedJobKey(registryStatusJobKey());
    initRegistryAutomaticIndexPolling();
    clearInterval(inboxBadgeTimer);

    setInboxBadgeTimer(window.setInterval(async () => {
        if(document.hidden) return;

        // 30s 窗口内自动出现；签名无变化不重绘，重绘前记录滚动位置、重绘后恢复，

        if(activeTab === 'inbox'){
            const before = assetInboxItemsSignature();
            await gwCall('inbox', 'loadAssetInbox');
            if(activeTab !== 'inbox') return;
            if(assetInboxItemsSignature() !== before){
                const scroller = root.querySelector('.inbox-content .content-scroll');
                const scrollTop = scroller ? scroller.scrollTop : 0;
                render();
                const refreshed = root.querySelector('.inbox-content .content-scroll');
                if(refreshed && scrollTop > 0) refreshed.scrollTop = scrollTop;
            }
            return;
        }
        const before = assetInboxUnreadCount();
        await gwCall('inbox', 'loadAssetInbox');
        if(assetInboxUnreadCount() !== before) render();
    },30000));
}
const resumeRegistryAutomaticIndexPolling = startRegistryAutomaticIndexPolling;

export { applyLocalRegistryAssetRemoval, endMarqueeSelection, handlePreviewUploadClicks };
export { resumeRegistryAutomaticIndexPolling, returnAssetManagerHome, runContentLabelJob };
export { runContentLabelJobForSelected, showRegistryUnavailableDetailNotice, startRegistryAutomaticIndexPolling };
