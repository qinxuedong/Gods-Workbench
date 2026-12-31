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
import {REGISTRY_PREVIEW_PLACEHOLDER} from './registry-constants.js';
import {getCachedMediaPreviewPlayer} from './registry-helpers.js';
import {root} from './registry-session.js';
import {mediaPreviewPlayerLoading, registryAspect, registryStructureRemoveState, setCachedMediaPreviewPlayer, setMediaPreviewPlayerLoading, setRegistryStructureRemoveState, storageSettingsState} from './registry-state-structure.js';
import {assetAiSettingsState, assetPreviewAllState, registryPreviewFallbackCleanup, registryPreviewObserver, registryPreviewRetryTimers, registryPreviewSrcObserver, setAssetAiSettingsState, setRegistryPreviewFallbackCleanup, setRegistryPreviewObserver, setRegistryPreviewSrcObserver, thumbnailGeneratorState} from './registry-state.js';

async function ensureMediaPreviewPlayer() {
    const existing = getCachedMediaPreviewPlayer(); if (existing) { setCachedMediaPreviewPlayer(existing); return existing; }
    if (mediaPreviewPlayerLoading) return mediaPreviewPlayerLoading;
    setMediaPreviewPlayerLoading((async () => {
        try {
            const mod = await import('../media-preview-player.js');
            const player = mod?.MediaPreviewPlayer || (typeof window !== 'undefined' ? window.MediaPreviewPlayer : null) || null;
            if (player) { setCachedMediaPreviewPlayer(player); if (typeof window !== 'undefined') { window.MediaPreviewPlayer = player; if (window.GW?.bridges) window.GW.bridges.MediaPreviewPlayer = player; } }
            return player;
        } catch (err) {
            console.warn('[AssetManager] 动态加载 media-preview-player.js 失败:', err);
            return null;
        }
    })());
    return mediaPreviewPlayerLoading;
}
function closeRegistryVersionStructureRemoveDialog(force=false){
    if(registryStructureRemoveState.busy && !force) return;
    const trigger = registryStructureRemoveState.trigger;
    setRegistryStructureRemoveState({open:false, structureId:'', busy:false, error:'', trigger:null});
    document.getElementById('registryStructureRemoveOverlay')?.remove();
    if(!force && trigger?.isConnected && typeof trigger.focus === 'function'){
        requestAnimationFrame(() => trigger.focus({preventScroll:true}));
    }
}
function clearRegistryPreviewObservers(){
    registryPreviewObserver?.disconnect?.();
    setRegistryPreviewObserver(null); registryPreviewSrcObserver?.disconnect?.(); setRegistryPreviewSrcObserver(null);
    registryPreviewFallbackCleanup?.();
    setRegistryPreviewFallbackCleanup(null);
    gwCall('lut', 'clearRegistryLutThumbObserver');
}
function applyRegistryVirtualPreviewAspect(image){
    if(registryAspect !== 'original' || !image?.naturalWidth || !image?.naturalHeight) return false;
    const thumb = image.closest?.('.asset-thumb');
    if(!thumb || thumb.style.getPropertyValue('--asset-media-aspect')) return false;
    thumb.style.setProperty('--asset-media-aspect', String(image.naturalWidth / image.naturalHeight));
    return true;
}
function handlePreviewSettingsClicks(event, target){
if(target.closest?.('[data-board-ai-reset]')){
        gwCall('settings', 'syncStorageSettingsInputsToState');
        setAssetAiSettingsState({...assetAiSettingsState, rule:assetAiSettingsState.defaultRule || '', message:'已恢复，保存后生效'});
        gwCall('settings', 'renderStorageSettingsModal');
        return true;
    }
const settingsTab = target.closest?.('[data-storage-settings-tab]');
if(settingsTab){
        gwCall('settings', 'syncStorageSettingsInputsToState');
        thumbnailGeneratorState.directory = String(document.getElementById('thumbnailDirectory')?.value || thumbnailGeneratorState.directory || '').trim();
        thumbnailGeneratorState.transcodeVideos = Boolean(document.getElementById('thumbnailTranscodeVideos')?.checked ?? thumbnailGeneratorState.transcodeVideos);
        storageSettingsState.tab = settingsTab.dataset.storageSettingsTab || 'boards';
        gwCall('settings', 'renderStorageSettingsModal');
        return true;
    }
    if(target.closest?.('[data-board-proxy-save]')){
        return (async () => {
 await gwCall('settings', 'saveAssetProxySettings'); return;
        })();
    }
    if(target.closest?.('[data-jxl-transcode-scan]')){
        return (async () => {
 await gwCall('settings', 'loadJxlTranscodeScan'); return;
        })();
    }
    if(target.closest?.('[data-jxl-transcode-start]')){
        return (async () => {
 await gwCall('settings', 'startJxlLosslessTranscode'); return;
        })();
    }
    if(target.closest?.('[data-jxl-transcode-cancel]')){
        return (async () => {
 await gwCall('settings', 'cancelJxlLosslessTranscode'); return;
        })();
    }
const boardThumbnailMode = target.closest?.('[data-board-thumbnail-mode]');
if(boardThumbnailMode){
        gwCall('settings', 'syncStorageSettingsInputsToState');
        const nextDirectory = String(document.getElementById('thumbnailDirectory')?.value || thumbnailGeneratorState.directory || '').trim();
        thumbnailGeneratorState.transcodeVideos = Boolean(document.getElementById('thumbnailTranscodeVideos')?.checked ?? thumbnailGeneratorState.transcodeVideos);
        gwCall('settings', 'commitThumbnailSettingsChange', boardThumbnailMode.dataset.boardThumbnailMode === 'custom' ? 'custom' : 'source', nextDirectory);
        gwCall('settings', 'renderStorageSettingsModal');
        return true;
    }
const previewCacheStart = target.closest?.('[data-preview-all-start]');
if(previewCacheStart){
        gwCall('preview', 'requestPreviewAllConfirm', previewCacheStart.dataset.previewAllMode === 'rebuild' ? 'rebuild' : 'fill');
        return true;
    }
    if(target.closest?.('[data-preview-all-confirm]')){
        return (async () => {
 await gwCall('preview', 'startPreviewAllCache'); return;
        })();
    }
if(target.closest?.('[data-preview-all-cancel]')){ gwCall('preview', 'cancelPreviewAllConfirm'); return true; }
const previewPause = target.closest?.('[data-preview-all-pause]');
    if(previewPause){
        return (async () => {
        await gwCall('preview', 'controlPreviewAllJob', assetPreviewAllState.job?.status === 'paused' ? 'resume' : 'pause');
        return;

        })();
    }
    if(target.closest?.('[data-preview-all-stop]')){
        return (async () => {
 await gwCall('preview', 'controlPreviewAllJob', 'cancel'); return;
        })();
    }
if(target.closest?.('[data-preview-cache-delete]')){ gwCall('preview', 'openPreviewCacheDeletePanel'); return true; }
const previewDeleteToggle = target.closest?.('[data-preview-delete-toggle]');
if(previewDeleteToggle){ gwCall('organize', 'togglePreviewDeleteCategory', previewDeleteToggle.dataset.previewDeleteToggle); return true; }
if(target.closest?.('[data-preview-delete-cancel]')){ gwCall('preview', 'cancelPreviewCacheDelete'); return true; }
    return false;
}
function ensureQin792PreviewStyles(){
    if(typeof document === 'undefined' || !document.head) return;
    if(document.getElementById('gw-qin-792-preview-styles')) return;
    const style = document.createElement('style');
    style.id = 'gw-qin-792-preview-styles';
    style.textContent = `
.asset-detail-type-unsupported .asset-detail-thumbnail-fallback {
    width: min(560px, calc(100% - 24px));
    height: auto;
    min-height: 0;
    margin: auto;
    border-radius: 12px;
    border: 1px solid rgba(223, 195, 132, 0.28);
    background: var(--panel, #171a1f);
    color: var(--text, #eef1f5);
    box-shadow: 0 18px 44px rgba(0, 0, 0, 0.36);
    overflow: hidden;
}
html[data-theme="light"] .asset-detail-type-unsupported .asset-detail-thumbnail-fallback {
    border-color: rgba(24, 34, 48, 0.16);
    background: #ffffff;
    color: #182230;
    box-shadow: 0 16px 36px rgba(15, 23, 42, 0.12);
}
.asset-detail-unsupported-card {
    display: flex;
    flex-direction: column;
    align-items: center;
    text-align: center;
    gap: 14px;
    padding: 28px 24px;
    box-sizing: border-box;
    width: 100%;
}
.asset-detail-unsupported-icon {
    width: 52px;
    height: 52px;
    border-radius: 12px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    background: rgba(223, 195, 132, 0.14);
    color: var(--accent, #dfc384);
    border: 1px solid rgba(223, 195, 132, 0.3);
}
html[data-theme="light"] .asset-detail-unsupported-icon {
    background: rgba(15, 23, 42, 0.06);
    color: #1e293b;
    border-color: rgba(15, 23, 42, 0.14);
}
.asset-detail-unsupported-title {
    margin: 0;
    font-size: var(--gw-type-headline-md);
    font-weight: 600;
    line-height: 1.4;
    word-break: break-word;
}
.asset-detail-unsupported-meta {
    width: 100%;
    display: grid;
    gap: 8px;
    padding: 12px 14px;
    border-radius: 8px;
    background: rgba(255, 255, 255, 0.04);
    border: 1px solid rgba(255, 255, 255, 0.08);
    text-align: left;
    font-size: var(--gw-type-body-sm);
    box-sizing: border-box;
}
html[data-theme="light"] .asset-detail-unsupported-meta {
    background: #f5f7fa;
    border-color: rgba(15, 23, 42, 0.1);
}
.asset-detail-unsupported-meta-row {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 12px;
    min-width: 0;
}
.asset-detail-unsupported-meta-row span {
    color: var(--muted, #9aa4b2);
    flex-shrink: 0;
}
html[data-theme="light"] .asset-detail-unsupported-meta-row span {
    color: #526071;
}
.asset-detail-unsupported-meta-row strong {
    font-weight: 500;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    min-width: 0;
}
.asset-detail-unsupported-actions {
    display: flex;
    flex-wrap: wrap;
    justify-content: center;
    gap: 10px;
    width: 100%;
}
.asset-detail-unsupported-actions .hw-btn,
.asset-detail-unsupported-actions a.hw-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    padding: 8px 14px;
    border-radius: 8px;
    font-size: var(--gw-type-button-md);
    text-decoration: none;
    border: 1px solid rgba(223, 195, 132, 0.36);
    background: rgba(223, 195, 132, 0.12);
    color: inherit;
    cursor: pointer;
}
html[data-theme="light"] .asset-detail-unsupported-actions .hw-btn,
html[data-theme="light"] .asset-detail-unsupported-actions a.hw-btn {
    border-color: rgba(15, 23, 42, 0.2);
    background: #eef2f6;
    color: #0f172a;
}
.asset-detail-media-node-clip[data-detail-media-aspect] {
    position: relative;
    inset: auto;
    width: 100%;
    height: auto;
    max-height: 100%;
}
.asset-detail-progressive-badge {
    position: absolute;
    right: 12px;
    bottom: 12px;
    zoom: var(--media-badge-zoom, 1);
    z-index: 6;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    max-width: calc(100% - 24px);
    padding: 5px 10px;
    border-radius: 999px;
    font-size: var(--gw-type-body-sm);
    line-height: 1.3;
    color: #f3f6fa;
    background: rgba(14, 18, 24, 0.82);
    border: 1px solid rgba(223, 195, 132, 0.42);
    box-shadow: 0 4px 14px rgba(0, 0, 0, 0.32);
    pointer-events: none;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
}
.asset-detail-progressive-badge[hidden] { display: none; }
.asset-detail-progressive-badge[data-state="error"] {
    border-color: rgba(248, 113, 113, 0.65);
    background: rgba(69, 14, 18, 0.88);
    color: #fee2e2;
}
html[data-theme="light"] .asset-detail-progressive-badge {
    color: #0f172a;
    background: rgba(255, 255, 255, 0.92);
    border-color: rgba(15, 23, 42, 0.2);
    box-shadow: 0 4px 12px rgba(15, 23, 42, 0.14);
}
html[data-theme="light"] .asset-detail-progressive-badge[data-state="error"] {
    color: #991b1b;
    background: rgba(254, 242, 242, 0.96);
    border-color: rgba(220, 38, 38, 0.4);
}
.asset-detail-progressive-dot {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: var(--accent, #dfc384);
    flex-shrink: 0;
}
.asset-detail-progressive-badge[data-state="error"] .asset-detail-progressive-dot {
    background: #ef4444;
}
@media (max-width: 760px) {
    .asset-detail-unsupported-card { padding: 20px 16px; gap: 10px; }
    .asset-detail-progressive-badge { right: 8px; bottom: 8px; font-size: var(--gw-type-label-md); padding: 4px 8px; }
}
`;
    document.head.appendChild(style);
}
function isRegistryPreviewInViewport(image){
    if(!image || !image.isConnected) return false;
    if(typeof image.getBoundingClientRect !== 'function'){
        return image.dataset.registryPreviewVisible !== 'false';
    }
    const scrollRoot = image.closest?.('.registry-assets-scroll')
        || (typeof root !== 'undefined' ? root?.querySelector?.('.registry-assets-scroll') : null);
    const rootRect = scrollRoot?.getBoundingClientRect?.();
    const viewportTop = rootRect && rootRect.bottom > rootRect.top ? rootRect.top : 0;
    const viewportBottom = rootRect && rootRect.bottom > rootRect.top
        ? rootRect.bottom
        : (typeof window !== 'undefined' && Number.isFinite(window.innerHeight) ? window.innerHeight : 0);
    if(viewportBottom <= viewportTop){
        return image.dataset.registryPreviewVisible !== 'false';
    }
    const rect = image.getBoundingClientRect();
    return rect.bottom >= viewportTop - 96 && rect.top <= viewportBottom + 96;
}
function cancelOffscreenRegistryPreviewRetries(viewTop, viewBottom){
    if(!(registryPreviewRetryTimers instanceof Map) || !registryPreviewRetryTimers.size) return;
    for(const [image, pending] of [...registryPreviewRetryTimers.entries()]){
        const connected = Boolean(image?.isConnected);
        let inRange = false;
        if(connected && typeof image.getBoundingClientRect === 'function'){
            const rect = image.getBoundingClientRect();
            inRange = rect.bottom >= viewTop && rect.top <= viewBottom;
        }
        if(!connected || !inRange){
            clearTimeout(pending.timer);
            registryPreviewRetryTimers.delete(image);
            if(connected){
                image.dataset.registryPreviewVisible = 'false';
                image.dataset.registryPreviewSrc = pending.source;
                image.dataset.registryPreviewLoaded = 'false';
                image.dataset.registryPreviewQueued = 'false';
                image.removeAttribute('aria-busy');
                image.setAttribute('src', REGISTRY_PREVIEW_PLACEHOLDER);
            }
        }
    }
}

export { applyRegistryVirtualPreviewAspect, cancelOffscreenRegistryPreviewRetries, clearRegistryPreviewObservers };
export { closeRegistryVersionStructureRemoveDialog, ensureMediaPreviewPlayer, ensureQin792PreviewStyles };
export { handlePreviewSettingsClicks, isRegistryPreviewInViewport };
