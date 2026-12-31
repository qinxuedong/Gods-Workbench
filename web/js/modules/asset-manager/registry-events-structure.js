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

import {gwCall} from './domain-gate.js';
import {boardMigrationFingerprint, clearPersistedBoardMigrationFailure, persistBoardMigrationDismissal, persistBoardMigrationFailedMessage, readBoardMigrationMeta} from './registry-filters-board.js';
import {loadMoreRegistryAssets} from './registry-filters-font.js';
import {loadAll, retryInterruptedIndexJob} from './registry-filters-list.js';
import {showAssetFailure} from './registry-filters-rack.js';
import {clearInterruptedIndexJobState} from './registry-filters-source.js';
import {setStatus} from './registry-filters-tree.js';
import {runRegistryStructureAction} from './registry-filters-version.js';
import {render} from './registry-filters-virtual.js';
import {resetRegistryScroll} from './registry-filters.js';
import {openRegistryImageVersion} from './registry-grid-board.js';
import {deleteRegistryImageVersion, setRegistryImageVersionHidden} from './registry-grid-tree.js';
import {assetTabsEl, dismissedInterruptedJobIds, findCanvasAssetItem} from './registry-helpers.js';
import {createRegistryRemoteAsset} from './registry-remote-actions.js';
import {registryActiveSelectedIds} from './registry-selection-board.js';
import {syncRegistrySelectionDom} from './registry-selection-group.js';
import {copyTextToClipboard, toggleSelectionSet} from './registry-selection.js';
import {assetBoardById, captureRegistrySessionSelection} from './registry-session.js';
import {activeCanvasAssetCategory, registryBulkPanel, registryCanvasTargets, selectedCanvasAssetId, selectedCanvasAssetIds, selectedRegistryAssetId, setActiveCanvasAssetCanvasId, setActiveCanvasAssetCategory, setRegistryBulkPanel, setRegistryManageMode, setRegistrySelectionAnchorId, setSelectedCanvasAssetId} from './registry-state-group.js';
import {activeTab, canvasAssetManageMode, interruptedIndexJobState, registryMarqueeSuppressClickUntil, registrySelectedIds, setCanvasAssetManageMode, setRegistryBootstrapError} from './registry-state-structure.js';
import {boardMigrationState, registryLayout, setBoardMigrationState, setRegistryLayout, setRegistryMetaTagsPanelOpen, setRegistryMetaTagsSaveError} from './registry-state.js';
import {defaultCanvasAssetCategory} from './registry-tree-folder.js';
import {clearRegistrySelectionDom} from './registry-tree-rack.js';
import {saveAssetTreeState} from './registry-tree.js';

function handleRegistryBoardClicks2(event, target){
if(target.closest?.('[data-board-migration-retry]')){

        // 避免 waitFor 命中旧横幅的重试按钮而把「重试后」断言变成竞态；任务重新运行后
        // 由迁移任务自己的渲染链路（running → 完成/失败）覆盖该空态。
        setBoardMigrationState({running:false, blockedBoards:[], failedMessage:'', completed:false, dismissed:false});
        clearPersistedBoardMigrationFailure();
        render();

        // 不只在内存态保留，横幅渲染读持久态才会展示重试失败句。
        const retryFailed = (reason) => {
            persistBoardMigrationFailedMessage(reason);
            setBoardMigrationState({
                ...boardMigrationState,
                running:false,
                completed:false,
                dismissed:false,
                failedMessage:reason,
            });
            setStatus('旧版资源库来源迁移失败，已保留原看板定义');
            render();
        };
        void gwCall('organize', 'runAssetBoardOneTimeMigration', {trigger:'retry'}).catch(err => {
            retryFailed(err?.message || '迁移任务启动失败，请点击重试。');
        });
        return true;
    }
if(target.closest?.('[data-board-migration-dismiss]')){
        const meta = readBoardMigrationMeta();
        const fingerprint = boardMigrationFingerprint(meta.blockedBoards || []);
        persistBoardMigrationDismissal(fingerprint);
        setBoardMigrationState({...boardMigrationState, dismissed:true});
        render();
        return true;
    }
const repairTarget = target.closest?.('[data-board-migration-repair]');
if(repairTarget){
        const [boardId, sourceId] = String(repairTarget.dataset.boardMigrationRepair || '').split('::');
        void gwCall('organize', 'openLegacySourceRepair', boardId, sourceId).catch(err => setStatus(err?.message || '指定目录失败'));
        return true;
    }
const retireTarget = target.closest?.('[data-board-migration-retire]');
if(retireTarget){
        const [boardId, sourceId] = String(retireTarget.dataset.boardMigrationRetire || '').split('::');
        void gwCall('organize', 'retireLegacySource', boardId, sourceId).catch(err => setStatus(err?.message || '不再迁移失败'));
        return true;
    }
if(target.closest?.('[data-registry-index-retry]')){
        void retryInterruptedIndexJob();
        return true;
    }
if(target.closest?.('[data-registry-index-interrupted-dismiss]')){
        if(interruptedIndexJobState?.jobId) dismissedInterruptedJobIds.add(interruptedIndexJobState.jobId);
        clearInterruptedIndexJobState();
        return true;
    }
if(target.closest?.('[data-registry-bootstrap-retry]')){

        setRegistryBootstrapError('');
        render();
        void loadAll();
        return true;
    }
if(target.closest?.('[data-registry-nav]')){

        const navBoard = target.closest('[data-registry-nav]').dataset.registryNav || '';
        if(assetBoardById(navBoard)) void gwCall('organize', 'activateAssetBoard', navBoard);
        // 【审核残留修复】顶栏路径同样收口持久化，避免外壳侧栏已取消选中而旧 mine:* 键残留复活。
        saveAssetTreeState();
        return true;
    }
    return false;
}
function handleRegistryOpenClicks(event, target){
const registryFeature = target.closest?.('[data-registry-feature-toggle]');
    if(registryFeature){
        return (async () => {
 await gwCall('legacy', 'toggleRegistryFeature', registryFeature.dataset.registryFeatureToggle || ''); return;
        })();
    }
    if(target.closest?.('[data-registry-add-url]')){
        return (async () => {
 await createRegistryRemoteAsset(); return;
        })();
    }
const registryVersionOpen=target.closest?.('[data-registry-image-version-open]');
    if(registryVersionOpen){
        return (async () => {
        event.stopPropagation();
        try { await openRegistryImageVersion(registryVersionOpen.dataset.assetId || '',registryVersionOpen.dataset.registryImageVersionOpen || '',false); }
        catch(err){ setStatus(err.message||'图片版本打开失败'); showAssetFailure('图片版本打开失败',err); }
        return;

        })();
    }
const registryVersionVisibility=target.closest?.('[data-registry-image-version-visibility]');
    if(registryVersionVisibility){
        return (async () => {
        event.stopPropagation();
        try { await setRegistryImageVersionHidden(registryVersionVisibility.dataset.assetId || '',registryVersionVisibility.dataset.registryImageVersionVisibility || '',Number(registryVersionVisibility.dataset.versionNumber||0),registryVersionVisibility.dataset.hidden!=='1'); }
        catch(err){ setStatus(err.message||'图片版本显示状态更新失败'); showAssetFailure('图片版本显示状态更新失败',err); }
        return;

        })();
    }
const registryVersionEdit=target.closest?.('[data-registry-image-version-edit]');
    if(registryVersionEdit){
        return (async () => {
        event.stopPropagation();
        try { await openRegistryImageVersion(registryVersionEdit.dataset.assetId || '',registryVersionEdit.dataset.registryImageVersionEdit || '',true); }
        catch(err){ setStatus(err.message||'图片版本编辑失败'); showAssetFailure('图片版本编辑失败',err); }
        return;

        })();
    }
const registryVersionDelete=target.closest?.('[data-registry-image-version-delete]');
    if(registryVersionDelete){
        return (async () => {
        event.stopPropagation();
        try { await deleteRegistryImageVersion(registryVersionDelete.dataset.assetId || '',registryVersionDelete.dataset.registryImageVersionDelete || '',Number(registryVersionDelete.dataset.versionNumber||0)); }
        catch(err){ setStatus(err.message||'图片版本删除失败'); showAssetFailure('图片版本删除失败',err); }
        return;

        })();
    }
if(target.closest?.('[data-registry-coverflow-open]')){
        gwCall('coverflow-bridge', 'openRegistryCoverflow', target.closest('[data-registry-coverflow-open]'), {currentAssetId:selectedRegistryAssetId});
        return true;
    }
const registryLayoutBtn = target.closest?.('[data-registry-layout]');
if(registryLayoutBtn){
        setRegistryLayout(registryLayoutBtn.dataset.registryLayout === 'list' ? 'list' : 'grid');
        if(registryLayout !== 'grid'){ setRegistryMetaTagsPanelOpen(false); setRegistryMetaTagsSaveError(''); }
        gwCall('settings', 'saveRegistryViewSettings');
        render();
        return true;
    }
const registryBulkPanelBtn = target.closest?.('[data-registry-bulk-panel]');
    if(registryBulkPanelBtn){
        return (async () => {
        const panel = registryBulkPanelBtn.dataset.registryBulkPanel || '';
        setRegistryBulkPanel(registryBulkPanel === panel ? '' : panel);
        render();
        if(registryBulkPanel === 'canvas' && !registryCanvasTargets.length) await gwCall('canvas', 'loadRegistryCanvasTargets');
        return;

        })();
    }
    return false;
}
function handleRegistryStructureClicks2(event, target){
    if(target.closest?.('[data-registry-structure-merge]')){
        return (async () => {
        const mergeBtn = target.closest('[data-registry-structure-merge]');
        await runRegistryStructureAction(mergeBtn.dataset.registryStructureMerge || '', registryActiveSelectedIds(assetBoardById(activeTab)));
        return;

        })();
    }
    if(target.closest?.('[data-registry-bulk-release]')){
        return (async () => {
        // 用独立属性，避免与右键菜单的 data-registry-structure-release 互相命中导致重复触发。
        const releaseBtn = target.closest('[data-registry-bulk-release]');
        await runRegistryStructureAction(`release-${releaseBtn.dataset.registryBulkRelease || ''}`, registryActiveSelectedIds(assetBoardById(activeTab)));
        return;

        })();
    }
    if(target.closest?.('[data-registry-archive]')){
        return (async () => {
 await gwCall('organize', 'downloadSelectedRegistryArchive', assetBoardById(activeTab)); return;
        })();
    }
    if(target.closest?.('[data-registry-export-pdf]')){
        return (async () => {
        const board = assetBoardById(activeTab);
        await gwCall('organize', 'downloadRegistryPdf', registryActiveSelectedIds(board),`${board?.name || '资产中心'}-${new Date().toISOString().slice(0,10)}`);
        return;

        })();
    }
if(target.closest?.('[data-registry-clear-selection]')){ registrySelectedIds.clear(); captureRegistrySessionSelection({force:true}); setRegistrySelectionAnchorId(''); setRegistryManageMode(false); setRegistryBulkPanel(''); render(); return true; }
    if(target.closest?.('[data-registry-copy-ids]')){
        return (async () => {
 await copyTextToClipboard([...registrySelectedIds].join('\n'));setStatus('资产 ID 已复制');return;
        })();
    }
const registryCheck = target.closest?.('[data-registry-check]');
if(registryCheck){ event.stopPropagation(); const id=registryCheck.dataset.registryCheck||''; if(registrySelectedIds.has(id))registrySelectedIds.delete(id);else registrySelectedIds.add(id);setRegistrySelectionAnchorId(id);setRegistryManageMode(registrySelectedIds.size>0);syncRegistrySelectionDom();return true; }
    if(target.closest?.('[data-registry-load-more]')){
        return (async () => {
 await loadMoreRegistryAssets(); return;
        })();
    }
const registryAssetsBlank = target.closest?.('.registry-assets-scroll');
if(registryAssetsBlank && !target.closest?.('[data-registry-card]')){
        if(Date.now() < registryMarqueeSuppressClickUntil) return true;
        clearRegistrySelectionDom();
        return true;
    }
    return false;
}
function handleCanvasAssetClicks(event, target){
const canvasAssetCat = target.closest?.('[data-canvas-asset-cat]');
if(canvasAssetCat){
        setActiveCanvasAssetCategory(canvasAssetCat.dataset.canvasAssetCat || defaultCanvasAssetCategory());
        setActiveCanvasAssetCanvasId('');
        setSelectedCanvasAssetId('');
        selectedCanvasAssetIds.clear();
        render();
        return true;
    }
const canvasAssetCanvas = target.closest?.('[data-canvas-asset-canvas]');
if(canvasAssetCanvas){
        setActiveCanvasAssetCategory(canvasAssetCanvas.dataset.canvasAssetCanvasCat || activeCanvasAssetCategory || 'all');
        setActiveCanvasAssetCanvasId(canvasAssetCanvas.dataset.canvasAssetCanvas || '');
        setSelectedCanvasAssetId('');
        selectedCanvasAssetIds.clear();
        render();
        return true;
    }
if(target.closest?.('[data-canvas-asset-manage]')){
        setCanvasAssetManageMode(!canvasAssetManageMode);
        if(!canvasAssetManageMode) selectedCanvasAssetIds.clear();
        render();
        return true;
    }
    if(target.closest?.('[data-canvas-asset-refresh]')){
        return (async () => {
 await gwCall('canvas', 'refreshCanvasAssets'); return;
        })();
    }
    if(target.closest?.('[data-canvas-asset-select-all]')){
        return (async () => {
 (await gwCall('canvas', 'currentCanvasAssetItems')).forEach(item => selectedCanvasAssetIds.add(item.id)); render(); return;
        })();
    }
if(target.closest?.('[data-canvas-asset-clear-selection]')){ selectedCanvasAssetIds.clear(); render(); return true; }
    if(target.closest?.('[data-canvas-asset-download-selected]')){
        return (async () => {
 await gwCall('canvas', 'downloadCanvasAssetItems', [...selectedCanvasAssetIds]); return;
        })();
    }
const canvasAssetDownload = target.closest?.('[data-canvas-asset-download]');
    if(canvasAssetDownload){
        return (async () => {
 await gwCall('canvas', 'downloadCanvasAssetItems', [canvasAssetDownload.dataset.canvasAssetDownload || '']); return;
        })();
    }
const canvasAssetOpen = target.closest?.('[data-canvas-asset-open]');
if(canvasAssetOpen){ const it = findCanvasAssetItem(canvasAssetOpen.dataset.canvasAssetOpen || ''); if(it?.url) window.open(it.url, '_blank', 'noopener'); return true; }
const canvasAssetCopy = target.closest?.('[data-canvas-asset-copy]');
    if(canvasAssetCopy){
        return (async () => {
 const it = findCanvasAssetItem(canvasAssetCopy.dataset.canvasAssetCopy || ''); const ok = await copyTextToClipboard(it?.url || ''); setStatus(ok ? '已复制画布资产链接' : '复制失败'); return;
        })();
    }
const canvasAssetCheck = target.closest?.('[data-canvas-asset-check]');
if(canvasAssetCheck){
        event.preventDefault();
        event.stopPropagation();
        if(canvasAssetManageMode){
            const id = canvasAssetCheck.dataset.canvasAssetCheck || '';
            const selected = toggleSelectionSet(selectedCanvasAssetIds, id);
            setSelectedCanvasAssetId(selected ? id : (selectedCanvasAssetId === id ? '' : selectedCanvasAssetId));
            gwCall('canvas', 'refreshCanvasAssetSelectionOnly');
        }
        return true;
    }
    return false;
}
assetTabsEl?.addEventListener('click', event => {
    if(event.target.closest?.('[data-board-create]')){ gwCall('organize', 'openBoardSourceModal', '', 'new'); return; }
    if(event.target.closest?.('[data-registry-recycle-bin-open]')){ gwCall('recycle', 'openRegistryRecycleBin').catch(err => setStatus(err.message || '打开回收站失败')); return; }
    if(event.target.closest?.('[data-thumbnail-generator-open]')){ gwCall('settings', 'openThumbnailGenerator').catch(err => setStatus(err.message || '打开缩略图工具失败')); return; }
    if(event.target.closest?.('[data-refresh-assets]')){ resetRegistryScroll(); loadAll().catch(err => setStatus(err.message || '刷新资产失败')); return; }
    if(event.target.closest?.('[data-storage-directories-open]')){ gwCall('settings', 'openStorageSettings', 'directories').catch(err => setStatus(err.message || '打开保存目录失败')); return; }
    if(event.target.closest?.('[data-board-settings-open]')){ gwCall('settings', 'openStorageSettings', 'ai').catch(err => setStatus(err.message || '打开资产设置失败')); return; }
    const tab = event.target.closest?.('[data-tab]');
    if(tab) gwCall('organize', 'activateAssetBoard', tab.dataset.tab || 'registry').catch(err => setStatus(err.message || '打开分类失败'));
});

export { handleCanvasAssetClicks, handleRegistryBoardClicks2, handleRegistryOpenClicks };
export { handleRegistryStructureClicks2 };
