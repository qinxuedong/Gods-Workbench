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

import {gwCall, openDeferredDomainGate} from './domain-gate.js';
import {loadGlobalDirectorySettings, loadPermissionsAllowedRootsSettings} from './registry-directory-settings.js';
import {handleAssetOrganizeKeydown} from './registry-events-folder.js';
import {beginAssetOrganizeDrag} from './registry-events-source.js';
import {hydrateBoardMigrationMirror, readBoardNavigationState} from './registry-filters-board.js';
import {endMarqueeSelection, startRegistryAutomaticIndexPolling} from './registry-filters-detail.js';
import {loadRegistryPrincipal} from './registry-filters-facet.js';
import {markRegistryFirstScreenReady, tryApplyRegistrySnapshot} from './registry-filters-filter.js';
import {isRegistryAbortError, isRegistryBootstrapPending, waitRegistryBootstrapSettled} from './registry-filters-folder.js';
import {restoreRegistryBrowseSession} from './registry-filters-font.js';
import {loadAll, scheduleDeferredBootRequests} from './registry-filters-list.js';
import {refreshRegistryAssets} from './registry-filters-preview.js';
import {beginLightboxPan, endLightboxPan, updateLightboxPan} from './registry-filters-query.js';
import {registryStructureMemberAsset} from './registry-filters-structure.js';
import {setStatus} from './registry-filters-tree.js';
import {openAssetOrganizeMenu} from './registry-filters-version.js';
import {render} from './registry-filters-virtual.js';
import {syncRegistryScrollTopButton} from './registry-filters.js';
import {gwAssetVirtualGridRelayout, handleRegistryCardResizeWheel, scheduleRegistryVirtualWindow} from './registry-grid-source.js';
import {SEARCH_INPUT_IDS, detailCopyFeedbackTimers, directorySettingsPage, permissionsSettingsPage} from './registry-helpers.js';
import {prioritizedRegistryPreviewCall} from './registry-selection-board.js';
import {syncRegistrySelectionDom} from './registry-selection-group.js';
import {copyTextToClipboard} from './registry-selection.js';
import {captureRegistrySessionSelection, root, saveRegistryBrowseSession} from './registry-session.js';
import {selectedRegistryAssetId, setRegistryDetail, setRegistryManageMode, setRegistrySelectionAnchorId, setSelectedRegistryAssetId} from './registry-state-group.js';
import {localLibraryDragId, registryAssetStructures, registryBootstrapSettled, registrySelectedIds, searchRenderTimer, setLocalLibraryDragId, setRegistryBrowseInteracted, setRegistryLoadError, setRegistrySessionReady, setSearchCompositionActive, storageSettingsState} from './registry-state-structure.js';
import {boardMigrationState, boardSourceState, localAutoClassify, localLibraries, setBoardMigrationState, setLocalCaptionModel, setLocalCaptionProvider, setThumbnailGeneratorState, thumbnailGeneratorState} from './registry-state.js';
import {openRegistryStructureContextMenu} from './registry-structure-menu.js';
import {finishDetailSpacePress} from './registry-tree-query.js';
import {beginMarqueeSelection, updateMarqueeSelection} from './registry-tree-structure.js';
import {handleAssetTreeKeydown, restoreAssetTreeState} from './registry-tree-tree.js';

window.addEventListener('gw:asset-coverflow-open', event => {
    if(String(event.detail?.mode || '') === 'fullscreen'){
        try { window.parent?.GWAssetTreeHost?.onCoverflowOpen?.(event.detail); } catch(_) {}
    }
});
async function handleDetailCopyButtonClick(button){
    if(!button) return false;
    const value = String(button.dataset?.detailCopyValue || '').trim();
    const kind = String(button.dataset?.detailCopyKind || 'id');
    if(!value) return false;
    const ok = await copyTextToClipboard(value);
    const labelNode = button.querySelector?.('[data-detail-copy-label]') || button;
    const prevTimer = detailCopyFeedbackTimers.get(button);
    if(prevTimer) clearTimeout(prevTimer);
    if(ok){
        button.dataset.copied = '1';
        button.classList?.add?.('is-copied');
        if(button.style){
            button.style.borderColor = 'var(--gold-primary, #d4af37)';
            button.style.color = 'var(--gold-primary, #d4af37)';
        }
        labelNode.textContent = '已复制';
        setStatus(kind === 'path' ? '已复制完整路径' : '已复制完整 ID');
        const timer = setTimeout(() => {
            button.dataset.copied = '';
            button.classList?.remove?.('is-copied');
            if(button.style){
                button.style.borderColor = 'var(--line-2,var(--line))';
                button.style.color = 'var(--text)';
            }
            labelNode.textContent = '复制';
            detailCopyFeedbackTimers.delete(button);
        }, 1800);
        detailCopyFeedbackTimers.set(button, timer);
        return true;
    }
    button.dataset.copied = 'error';
    button.classList?.remove?.('is-copied');
    labelNode.textContent = '失败';
    setStatus(kind === 'path' ? '路径复制失败' : 'ID 复制失败');
    return false;
}
function handleRegistryClicks(event, target){
    if(target.closest?.('[data-registry-load-retry]')){
        return (async () => {
        setRegistryLoadError('');
        try { await refreshRegistryAssets(true, {resetScroll:true, invalidateCache:true}); }
        catch(err){ if(!isRegistryAbortError(err)) setStatus(err?.message || '资产列表加载失败'); }
        return;

        })();
    }
    return false;
}
root.addEventListener('pointerdown', event => {
    // 单击只负责选择。详情统一由 dblclick 或“·”快捷键打开。
    if(event.button !== 0) return;
});
document.addEventListener('keyup', event => {
    if(event.code === 'Space' || event.key === ' '){
        finishDetailSpacePress();
    }
});
window.addEventListener('blur', () => {
    finishDetailSpacePress(false);
});
function handleRegistryOverviewStatsWheel(event){
    const origin = event?.target;
    const element = origin && origin.nodeType === 1 ? origin : origin?.parentElement;
    const shell = element?.closest?.('.registry-overview-shell');
    if(!shell) return;
    const scroller = shell.querySelector?.('.registry-overview-stats');
    if(!scroller) return;
    event.preventDefault();
    event.stopPropagation?.();
    const deltaX = Number(event.deltaX || 0);
    const deltaY = Number(event.deltaY || 0);
    scroller.scrollLeft += Math.abs(deltaX) > 0.5 ? deltaX : deltaY;
}
document.addEventListener('wheel', handleRegistryCardResizeWheel, {passive:false});
window.addEventListener('resize', syncRegistryScrollTopButton);
document.addEventListener('contextmenu', openRegistryStructureContextMenu);
document.addEventListener('contextmenu', openAssetOrganizeMenu);
document.addEventListener('keydown', handleAssetOrganizeKeydown);
document.addEventListener('pointerdown', beginLightboxPan);
document.addEventListener('pointermove', updateLightboxPan);
document.addEventListener('pointerup', endLightboxPan);
document.addEventListener('pointercancel', endLightboxPan);
root.addEventListener('pointerdown', beginMarqueeSelection);
document.addEventListener('pointermove', event => updateMarqueeSelection(event));
document.addEventListener('pointerup', endMarqueeSelection);
document.addEventListener('pointercancel', endMarqueeSelection);
root.addEventListener('compositionstart', event => {
    if(SEARCH_INPUT_IDS.has(event.target?.id || '')){
        setSearchCompositionActive(true);
        clearTimeout(searchRenderTimer);
    }
});
document.addEventListener('change', event => {
    if(event.target?.matches?.('[data-thumbnail-format]')){
        const nextFormat = event.target.value === 'jxl' ? 'jxl' : 'webp';
        const previousFormat = thumbnailGeneratorState.format === 'jxl' ? 'jxl' : 'webp';
        if(nextFormat === previousFormat || thumbnailGeneratorState.savingFormat) return;
        setThumbnailGeneratorState({...thumbnailGeneratorState, format:nextFormat, savingFormat:true, error:''});
        if(storageSettingsState.open) gwCall('settings', 'renderStorageSettingsModal');
        if(thumbnailGeneratorState.open) gwCall('settings', 'renderThumbnailGeneratorModal');
        gwCall('settings', 'persistThumbnailStorageSettings', {format:nextFormat}).catch(error => {
            setThumbnailGeneratorState({...thumbnailGeneratorState, format:previousFormat, error:error.message || '保存缩略图格式失败'});
        }).finally(() => {
            setThumbnailGeneratorState({...thumbnailGeneratorState, savingFormat:false});
            if(storageSettingsState.open) gwCall('settings', 'renderStorageSettingsModal');
            if(thumbnailGeneratorState.open) gwCall('settings', 'renderThumbnailGeneratorModal');
        });
        return;
    }
    if(event.target?.id === 'thumbnailDirectoryPreset'){
        thumbnailGeneratorState.directory = event.target.value || '';
        const input = document.getElementById('thumbnailDirectory');
        if(input) input.value = thumbnailGeneratorState.directory;
        gwCall('settings', 'applyThumbnailCacheDirectoryField', thumbnailGeneratorState.directory);
        gwCall('settings', 'updateThumbnailCacheExclusionHint');
        return;
    }
    if(event.target?.id === 'boardSourceExisting'){
        boardSourceState.existingId = event.target.value || '';
        const lib = localLibraries.find(item => item.id === boardSourceState.existingId);
        const nameInput = document.getElementById('boardSourceName');
        const pathInput = document.getElementById('boardSourcePath');
        if(lib){
            if(nameInput) nameInput.value = lib.name || '用户素材';
            if(pathInput) pathInput.value = lib.path || '';
            boardSourceState.nameCustom = true;
        } else {
            if(nameInput && (!nameInput.value || boardSourceState.nameCustom)) nameInput.value = '用户素材';
            if(pathInput) pathInput.value = '';
            boardSourceState.nameCustom = false;
        }
        boardSourceState.pickedValidatedPath = '';
        boardSourceState.name = nameInput?.value || '';
        boardSourceState.path = pathInput?.value || '';
        return;
    }
    if(!event.target?.closest?.('#storageSettingsOverlay')) return;
    if(event.target?.id === 'thumbnailDirectory'){
        thumbnailGeneratorState.directory = String(event.target.value || '').trim();
        gwCall('settings', 'updateThumbnailCacheExclusionHint');
        if(!directorySettingsPage && thumbnailGeneratorState.mode === 'custom' && thumbnailGeneratorState.directory){
            gwCall('settings', 'persistThumbnailStorageSettings').catch(err => {
                thumbnailGeneratorState.error = err.message || '缓存目录创建失败';
                gwCall('settings', 'renderStorageSettingsModal');
            });
        }
        return;
    }
    if(event.target?.id === 'thumbnailTranscodeVideos'){
        thumbnailGeneratorState.transcodeVideos = Boolean(event.target.checked);
        return;
    }
    if(event.target?.id === 'prefCaptionProvider'){
        gwCall('settings', 'syncStorageSettingsInputsToState');
        setLocalCaptionProvider(event.target.value || '');
        setLocalCaptionModel('');
        gwCall('settings', 'normalizeLocalCaptionSettings');
        gwCall('settings', 'renderStorageSettingsModal');
        return;
    }
    if(event.target?.id === 'prefCaptionModel'){
        setLocalCaptionModel(event.target.value || '');
        return;
    }
});
root.addEventListener('dragend', () => {
    if(!localLibraryDragId) return;
    setLocalLibraryDragId('');
    render();
});
root.addEventListener('dragstart', beginAssetOrganizeDrag);
document.addEventListener('pointerdown', () => { setRegistryBrowseInteracted(true); }, {capture:true, once:true});
document.addEventListener('keydown', () => { setRegistryBrowseInteracted(true); }, {capture:true, once:true});
document.addEventListener('keydown', handleAssetTreeKeydown, {capture:true});
window.addEventListener('gw:asset-sidebar-collapsed', () => {
    gwAssetVirtualGridRelayout();
});
async function applyRegistryBrowseSessionScroll(desired){
    const deadline = Date.now() + 1500;
    let area = null;
    while(Date.now() < deadline){
        area = root.querySelector('.registry-assets-scroll');
        if(area && (desired <= 0 || desired <= area.scrollHeight - area.clientHeight)) break;
        await new Promise(resolve => setTimeout(resolve, 50));
    }
    area = root.querySelector('.registry-assets-scroll');
    if(area){ area.scrollTop = desired; scheduleRegistryVirtualWindow(); }
}
function handleRegistryBoardClicks(event, target){
const structureOpen = target.closest?.('[data-registry-structure-open]');
    if(structureOpen){
        return (async () => {
        const structure = registryAssetStructures.get(structureOpen.dataset.registryStructureOpen || '');
        if(structure?.structure_type === 'version'){
            // A normal click selects the current final version without
            // rebuilding the card. The browser can then deliver its native
            // dblclick to the stable card, which opens the reference canvas.
            event.preventDefault();
            event.stopPropagation();
            if(Number(event.detail || 0) <= 1 && structure.current_asset_id){
                const current = registryStructureMemberAsset(structure, structure.current_asset_id);
                if(current){
                    setSelectedRegistryAssetId(current.id);
                    setRegistryDetail(current);
                    registrySelectedIds.clear();
                    captureRegistrySessionSelection({force:true});
                    setRegistrySelectionAnchorId(current.id);
                    setRegistryManageMode(false);
                    syncRegistrySelectionDom();
                }
            }
            return;
        }
        if(structure?.current_asset_id) await prioritizedRegistryPreviewCall('openRegistryAsset', structure.current_asset_id);
        return;

        })();
    }
const detailCopyBtn = target.closest?.('[data-detail-copy-btn]');
    if(detailCopyBtn){
        return (async () => {
        event._gwDetailCopyHandled = true;
        event.stopPropagation?.();
        await handleDetailCopyButtonClick(detailCopyBtn);
        return;

        })();
    }
if(target.closest?.('[data-registry-detail-toggle]')){ gwCall('preview', 'toggleRegistryDetailPanel'); return true; }
const registryFileReveal = target.closest?.('[data-registry-file-reveal]');
    if(registryFileReveal){
        return (async () => {
        await gwCall('organize', 'revealRegistryAssetFile', registryFileReveal.dataset.registryFileReveal || selectedRegistryAssetId);
        return;

        })();
    }
const registryLinkedBoard = target.closest?.('[data-registry-linked-board]');
    if(registryLinkedBoard){
        return (async () => {
        await prioritizedRegistryPreviewCall('openRegistryAssetInBoard', registryLinkedBoard.dataset.registryLinkedBoard || '', registryLinkedBoard.dataset.assetId || selectedRegistryAssetId);
        return;

        })();
    }
    if(target.closest?.('[data-registry-recycle-bin-open]')){
        return (async () => {
 await gwCall('recycle', 'openRegistryRecycleBin'); return;
        })();
    }
    if(target.closest?.('[data-board-ai-auto]')){
        return (async () => {
        await gwCall('settings', 'setAssetAiAutoClassify', !localAutoClassify);
        return;

        })();
    }
    if(target.closest?.('[data-board-ai-save]')){
        return (async () => {
 await gwCall('settings', 'saveAssetAiSettings'); return;
        })();
    }
    return false;
}
document.addEventListener('wheel', handleRegistryOverviewStatsWheel, {passive:false});
document.addEventListener('DOMContentLoaded', () => {
    // 目录设置页与权限允许根子页没有资产库首屏，直接放行延后域，避免闸门永久关闭。
    if(directorySettingsPage){ openDeferredDomainGate(); loadGlobalDirectorySettings(); return; }
    if(typeof permissionsSettingsPage === 'boolean' && permissionsSettingsPage){ openDeferredDomainGate(); loadPermissionsAllowedRootsSettings(); return; }

    tryApplyRegistrySnapshot();
    loadRegistryPrincipal();

    // gwCall('governance', 'loadGovernanceSuggestions');
    loadAll().then(async () => {
        const restoredScroll = await restoreRegistryBrowseSession();

        await restoreAssetTreeState();
        setRegistrySessionReady(true);
        if(Number.isFinite(restoredScroll)) await applyRegistryBrowseSessionScroll(restoredScroll);
        saveRegistryBrowseSession();

        markRegistryFirstScreenReady();
        startRegistryAutomaticIndexPolling();

        hydrateBoardMigrationMirror();
        const bootStored = readBoardNavigationState();
        const bootHasPending = bootStored.customBoards.some(board => (board.sources || []).some(source => String(source?.migrationState || 'pending') !== 'needs-attention'));
        if(bootHasPending){
            void gwCall('organize', 'runAssetBoardOneTimeMigration', {trigger:'boot'}).catch(err => {
                setBoardMigrationState({
                    ...boardMigrationState,
                    running:false,
                    completed:false,
                    dismissed:false,
                    failedMessage:err?.message || '旧版资源库来源迁移启动失败，已保留原看板定义，请点击重试。',
                });
                setStatus('旧版资源库来源迁移失败，已保留原看板定义');
                render();
            });
        }
    }).catch(err => {
        markRegistryFirstScreenReady();
        setStatus(err.message || '加载失败');
    });

    // 屏幕，之后才允许 14 个延后域动态加载（跨域静态 import 会把整张域图带进来，早放行就等于
    // 首屏加载全部域）。空库 / 失败分支同样放行，避免延后链路永远不启动。
    void waitRegistryBootstrapSettled().then(() => {
        requestAnimationFrame(() => requestAnimationFrame(openDeferredDomainGate));
    });
    // 兜底：首屏流程若在登记终态之前就被打断（例如嵌入外壳提前卸载），闸门不得永久关闭。
    // 但**列表仍在途时绝不按超时放行**：16s 慢列表下 15s 开闸会让 14/14 延后域抢在首卡前

    // 的真实终态再走同一条双 rAF 放行路径：首卡都还没画出来时，延后域本来也无界面可服务。
    setTimeout(function armDeferredGateFallback(){
        if(!isRegistryBootstrapPending()){ openDeferredDomainGate(); return; }
        if(!registryBootstrapSettled){
            // 首屏列表从未登记终态（引导段被提前打断）：没有在途请求，直接放行。
            openDeferredDomainGate();
            return;
        }
        void waitRegistryBootstrapSettled().then(() => {
            requestAnimationFrame(() => requestAnimationFrame(openDeferredDomainGate));
        });
    }, 15000);

    // 调度内部只等首屏列表请求的真实终态，因此成功/失败两个分支共用这一处调用。
    scheduleDeferredBootRequests();
});

export { handleDetailCopyButtonClick, handleRegistryBoardClicks, handleRegistryClicks };
