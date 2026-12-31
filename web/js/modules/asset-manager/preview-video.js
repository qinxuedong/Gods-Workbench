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

import { previewState, DETAIL_VIDEO_SCENE_SLICE_AXIS_KEY } from './preview-state.js';
import { detailTranscriptAt, detailTranscriptEntries, detailTranscriptTime, renderDetailVideoTranscriptTimeline, submitDetailAsrJob, toggleDetailVideoTranscript } from './preview-video-storyboard.js';
import { detailVideoAudioGraph } from './preview-audio.js';
import { handleDetailMediaMetaBridgeEvent } from './preview-inspector-actions.js';
import { hydrateVideoDescriptionTimeline, seekDetailVideoTimeline, setDetailVideoRatePreset, startDetailVideoVuMeter, stopDetailVideoVuMeter } from './preview-video-render.js';
import { renderDetailVideoSceneSliceAxis } from './preview-video-actions.js';
import { activateDetailMediaCanvasItem } from './media-canvas-viewport-actions.js';
import { ensureDetailReferenceAssetIds } from './media-canvas-viewport-render.js';
import assetManagerApi from './api.js';
import { copyDetailVideoFrameToClipboard, registryDownloadName } from './organize-batch-ops.js';
import { importDetailVideoBlobToLibrary } from './organize-libraries.js';
import { detailMediaCanvasItems, detailMediaCanvasPersistId, detailViewerState, detailViewerType, detailViewerVideo, detailViewerVideoItem, escapeAttr, escapeHtml, root, setStatus } from '../asset-manager.js';
import { saveDetailVideoBlobToPath } from './settings-preferences.js';
import { detailWritableStorageRoots } from './settings-roots-render.js';
function formatDetailVideoTime(value){
    const seconds = Math.max(0, Number(value || 0));
    if(!Number.isFinite(seconds)) return '0:00';
    const whole = Math.floor(seconds);
    const hours = Math.floor(whole / 3600);
    const minutes = Math.floor((whole % 3600) / 60);
    const remain = whole % 60;
    return hours ? `${hours}:${String(minutes).padStart(2,'0')}:${String(remain).padStart(2,'0')}` : `${minutes}:${String(remain).padStart(2,'0')}`;
}

function detailViewerVideoState(videoId=''){
    const id = String(videoId || detailViewerState.mediaCanvasActiveId || '');
    if(!detailViewerState.videoRanges || typeof detailViewerState.videoRanges !== 'object') detailViewerState.videoRanges = {};
    if(!detailViewerState.videoRanges[id]) detailViewerState.videoRanges[id] = {inPoint:null,outPoint:null,rate:1,loop:false};
    const state = detailViewerState.videoRanges[id];
    state.rate = Math.max(.1,Math.min(4,Math.round(Number(state.rate || 1)*10)/10));
    state.loop = Boolean(state.loop);
    return state;
}

function detailVideoPoint(value){
    if(value === null || value === undefined || value === '') return null;
    const number = Number(value);
    return Number.isFinite(number) ? Math.max(0,number) : null;
}

function detailVideoRemainingRows(rows=[]){
    return rows.filter(([label])=>['存储位置','所属画布'].includes(label));
}

function renderDetailMediaVideoControls(item={}, playerWindow=''){
    if(detailViewerType(detailViewerState.source,item) !== 'video') return '';
    const videoId = String(item.id || '');
    const state = detailViewerVideoState(videoId);
    const duration = Math.max(0, Number(item.duration || item.metadata?.duration || 0)), metadata = item.metadata && typeof item.metadata === 'object' ? item.metadata : {}, sourceWidth = Number(item.natural_w || item.naturalWidth || metadata.width || item.width || 0), sourceHeight = Number(item.natural_h || item.naturalHeight || metadata.height || item.height || 0), frameRate = Number(item.frame_rate || metadata.frame_rate || 0), sourceSpecs = [sourceWidth > 0 && sourceHeight > 0 ? `${Math.round(sourceWidth)}×${Math.round(sourceHeight)}` : '', frameRate > 0 ? `${frameRate.toFixed(frameRate % 1 ? 2 : 0)} FPS` : ''].filter(Boolean).join(' · ') || '-';
    const inPoint = detailVideoPoint(state.inPoint);
    const outPoint = detailVideoPoint(state.outPoint);
    const rangeReady = inPoint !== null && outPoint !== null && outPoint > inPoint;
    const hasTranscript = typeof detailTranscriptEntries === 'function' && detailTranscriptEntries(item).length > 0;
    const hasSceneSlices = Array.isArray(metadata.video_segments) && metadata.video_segments.length > 0, safeVideoId = videoId.replace(/[^a-zA-Z0-9_-]/g,'-');
    const transcriptPanelId = `detail-video-transcript-${safeVideoId}`;
    const sceneSliceAxisId = `detail-video-scene-slices-${safeVideoId}`;
    const roots = detailWritableStorageRoots();
    if(!roots.some(root => root.id === detailViewerState.videoExportRootId)){
        const sourceRoot = String(item.storage_root_id || item.assetStorageRootId || item.asset_storage_root_id || '');
        detailViewerState.videoExportRootId = roots.find(root => String(root.id) === sourceRoot)?.id || roots[0]?.id || '';
    }
    const rootMenuOptions = roots.map(root => `<button class="asset-detail-video-dropdown-option${String(root.id) === String(detailViewerState.videoExportRootId) ? ' is-selected' : ''}" type="button" role="menuitemradio" aria-checked="${String(root.id) === String(detailViewerState.videoExportRootId)}" data-detail-video-action="select-export-root" data-detail-video-root-id="${escapeAttr(root.id)}">${escapeHtml(root.name || root.id)}</button>`).join(''); const rootOptions=roots.map(root=>`<option value="${escapeAttr(root.id)}" ${String(root.id)===String(detailViewerState.videoExportRootId)?'selected':''}>${escapeHtml(root.name || root.id)}</option>`).join('');
    return `<section class="asset-detail-video-dock player-chassis asset-detail-video-player-card" data-detail-video-dock data-detail-video-player-card data-detail-video-controls data-detail-video-for="${escapeAttr(videoId)}" role="group" aria-label="视频播放与截取控制">
        <div class="chassis-screw chassis-screw-tl" aria-hidden="true"></div>
        <div class="chassis-screw chassis-screw-tr" aria-hidden="true"></div>
        <div class="chassis-screw chassis-screw-bl" aria-hidden="true"></div>
        <div class="chassis-screw chassis-screw-br" aria-hidden="true"></div><header class="asset-detail-video-player-header" data-detail-video-drag-handle title="拖动以移动播放器"><strong>GODS' WORKBENCH <span>· AV-DECK</span></strong><span class="asset-detail-video-player-name" title="${escapeAttr(item.name || '未命名视频')}">${escapeHtml(item.name || '未命名视频')}</span><span class="asset-detail-video-feed">FEED：- <i aria-hidden="true">·</i> GENLOCK：-</span></header>${playerWindow}
        <div class="asset-detail-video-telemetry"><div class="asset-detail-video-source-group"><span class="telemetry-deck">SOURCE</span><button class="asset-detail-video-transcript-toggle" type="button" data-detail-video-action="toggle-transcript" data-detail-video-transcript-toggle="${escapeAttr(videoId)}" aria-controls="${escapeAttr(transcriptPanelId)}" aria-expanded="false" ${hasTranscript ? '' : 'disabled'} title="${hasTranscript ? '展开台词' : '暂无已转写台词'}"><i data-lucide="captions"></i><span>台词</span></button><button class="asset-detail-video-transcript-button is-labeled hw-capsule-btn" type="button" data-detail-video-action="transcribe" disabled aria-label="转写台词" title="正在检查本机 ASR 状态"><i data-lucide="audio-lines"></i><span>转写台词</span></button><button class="asset-detail-video-icon-action asset-detail-video-scene-slice-toggle${detailVideoSceneSliceAxisButtonClass(hasSceneSlices)}" type="button" data-detail-video-action="toggle-scene-slice-axis" data-detail-video-tooltip="场景切片" aria-label="场景切片" title="场景切片" aria-controls="${escapeAttr(sceneSliceAxisId)}" aria-expanded="${detailVideoSceneSliceAxisIsExpanded(hasSceneSlices)}" ${hasSceneSlices ? '' : 'disabled'}><i data-lucide="film" aria-hidden="true"></i></button></div>
            <div class="asset-detail-video-controls asset-detail-video-range-rate-controls" role="group" aria-label="入/出点与播放速度"><output class="asset-detail-video-range" aria-label="视频入点和出点"><span class="asset-detail-video-range-point"><button class="asset-detail-video-range-action" type="button" data-detail-video-action="set-in" aria-label="设置入点（I）"><span aria-hidden="true">[</span></button><b data-detail-video-in>${inPoint === null ? '--:--' : formatDetailVideoTime(inPoint)}</b></span><span class="asset-detail-video-range-point"><button class="asset-detail-video-range-action" type="button" data-detail-video-action="set-out" aria-label="设置出点（O）"><span aria-hidden="true">]</span></button><b data-detail-video-out>${outPoint === null ? '--:--' : formatDetailVideoTime(outPoint)}</b></span><button class="asset-detail-video-range-action asset-detail-video-range-clear" type="button" data-detail-video-action="clear-range" aria-label="清除入点和出点" ${inPoint === null && outPoint === null ? 'disabled' : ''}><i data-lucide="eraser"></i></button></output>
                <div class="asset-detail-video-rate" role="group" aria-label="播放速度微调"><button type="button" data-detail-video-action="rate-down" title="减速 0.1 倍（X）" aria-label="减速 0.1 倍"><i data-lucide="minus"></i></button><button type="button" data-detail-video-action="rate-up" title="加速 0.1 倍（C）" aria-label="加速 0.1 倍"><i data-lucide="plus"></i></button></div><div class="asset-detail-video-rate-menu-wrap asset-detail-video-menu-root" data-detail-video-menu-root><button class="asset-detail-video-rate-menu-trigger" type="button" data-detail-video-action="toggle-rate-menu" aria-haspopup="menu" aria-expanded="false" aria-label="选择播放速度"><span data-detail-video-rate>${state.rate.toFixed(1)}×</span><i data-lucide="chevron-down" aria-hidden="true"></i></button><div class="asset-detail-video-dropdown asset-detail-video-rate-menu" role="menu" aria-label="常用播放速度" hidden>${[0.5,1,1.5,2].map(rate => `<button class="asset-detail-video-dropdown-option" type="button" role="menuitemradio" data-detail-video-action="rate-preset" data-detail-video-rate-value="${rate.toFixed(1)}" aria-checked="${Math.abs(state.rate-rate)<.001}">${rate.toFixed(1)}×</button>`).join('')}</div></div></div>
            <div class="asset-detail-video-controls asset-detail-video-edit-controls asset-detail-video-action-group" role="group" aria-label="导出与截取操作"><div class="asset-detail-video-root asset-detail-video-root-menu asset-detail-video-menu-root" data-detail-video-menu-root><button class="asset-detail-video-icon-action" type="button" data-detail-video-action="toggle-export-root-menu" data-detail-video-tooltip="导出到库" aria-label="导出到库" aria-haspopup="menu" aria-expanded="false" ${roots.length ? '' : 'disabled'}><i data-lucide="library-big"></i></button><div class="asset-detail-video-dropdown asset-detail-video-export-root-menu" role="menu" aria-label="选择导出素材库" data-detail-video-export-root-menu hidden>${rootMenuOptions || '<span class="asset-detail-video-menu-empty">没有可写素材库</span>'}</div></div><button class="asset-detail-video-icon-action" type="button" data-detail-video-action="clip-file" data-detail-video-export data-detail-video-tooltip="截取到文件" aria-label="截取到文件" ${rangeReady ? '' : 'disabled'}><i data-lucide="scissors"></i></button><button class="asset-detail-video-icon-action" type="button" data-detail-video-action="clip-library" data-detail-video-export data-detail-video-tooltip="截取到库" aria-label="截取到库" ${rangeReady && roots.length ? '' : 'disabled'}><i data-lucide="library-big"></i></button><button class="asset-detail-video-icon-action" type="button" data-detail-video-action="frame-file" data-detail-video-export data-detail-video-tooltip="单帧到文件" aria-label="单帧到文件"><i data-lucide="image-down"></i></button><button class="asset-detail-video-icon-action" type="button" data-detail-video-action="frame-library" data-detail-video-export data-detail-video-tooltip="单帧到库" aria-label="单帧到库" ${roots.length ? '' : 'disabled'}><i data-lucide="images"></i></button><button class="asset-detail-video-icon-action" type="button" data-detail-video-action="frame-copy" data-detail-video-tooltip="复制帧（Ctrl+C）" aria-label="复制帧（Ctrl+C）"><i data-lucide="copy"></i></button></div>
            <div class="asset-detail-video-meta-group"><output class="asset-detail-video-time timecode-recessed asset-detail-video-time-meta" aria-live="off"><span data-detail-video-current>0:00</span><i>/</i><span data-detail-video-duration>${duration ? formatDetailVideoTime(duration) : '--:--'}</span><span class="asset-detail-video-remaining"><b data-detail-video-remaining>${duration ? `-${formatDetailVideoTime(duration)}` : '--:--'}</b></span></output><span class="telemetry-specs">${escapeHtml(sourceSpecs)} · GENLOCK：-</span></div><div class="asset-detail-video-transcript-popover" id="${escapeAttr(transcriptPanelId)}" data-detail-transcript-popover="${escapeAttr(videoId)}" hidden>${renderDetailVideoTranscriptTimeline(item,{showEmpty:false})}</div>
        </div>
        <div class="asset-detail-video-control-panel transport-bar-trough">
            <div class="asset-detail-video-controls asset-detail-video-primary-controls">
                <button class="asset-detail-video-play hw-tactile-btn" type="button" data-detail-video-action="toggle" title="播放（Space）" aria-label="播放（Space）"><div class="hw-tactile-btn-inner hw-play-tactile-inner"><i class="asset-detail-video-icon-play" data-lucide="play"></i><i class="asset-detail-video-icon-pause" data-lucide="pause"></i></div></button>
                <button class="hw-tactile-btn" type="button" data-detail-video-action="stop" title="暂停并返回入点或开头" aria-label="停止并返回入点或开头"><div class="hw-tactile-btn-inner"><i data-lucide="square"></i></div></button>
                <button class="hw-tactile-btn asset-detail-video-loop${state.loop ? ' is-active' : ''}" type="button" data-detail-video-action="toggle-loop" title="开启循环播放" aria-label="循环播放" aria-pressed="${state.loop ? 'true' : 'false'}"><div class="hw-tactile-btn-inner"><i data-lucide="repeat"></i></div></button>
                <div class="asset-detail-video-progress-wrap scrubber-track">
                    <div class="scrubber-track-bar">
                        <div class="scrubber-loaded" style="width:100%;"></div>
                        <div class="scrubber-fill" data-detail-video-fill style="width:0%;"></div>
                    </div>
                    <input class="asset-detail-video-progress" type="range" min="0" max="${duration || 0}" step="any" value="0" ${duration ? '' : 'disabled'} data-detail-video-progress aria-label="播放进度" aria-valuetext="0:00 / ${duration ? formatDetailVideoTime(duration) : '时长读取中'}">
                    <i data-detail-video-in-marker ${inPoint === null ? 'hidden' : ''}></i>
                    <i data-detail-video-out-marker ${outPoint === null ? 'hidden' : ''}></i>${renderDetailVideoSceneSliceAxis(item,duration)}
                </div>
                <div class="asset-detail-video-audio-controls" role="group" aria-label="音量和左右声道电平"><button class="asset-detail-video-mute hw-tactile-btn" type="button" data-detail-video-action="mute" title="静音（Q）" aria-label="静音（Q）" aria-pressed="false"><div class="hw-tactile-btn-inner"><i class="asset-detail-video-icon-volume" data-lucide="volume-2"></i><i class="asset-detail-video-icon-muted" data-lucide="volume-x"></i></div></button>
                    <div class="asset-detail-video-vu-meter" data-detail-video-vu aria-label="音频电平：左声道 -，右声道 -" title="实时音频电平：-">
                        <div class="vu-channels"><div class="vu-ch"><span class="vu-ch-name">L</span><div class="vu-bar-track"><div class="vu-bar-fill vu-bar-left" data-detail-video-vu-fill="left"></div></div><span class="vu-ch-value vu-ch-value-single-line" data-detail-video-vu-value="left">-<small class="vu-ch-value-unit" data-detail-video-vu-unit aria-hidden="true" hidden></small></span></div></div>
                        <label class="asset-detail-video-volume" aria-label="视频音量"><span data-detail-video-volume-min aria-hidden="true">0</span><input type="range" min="0" max="1" step="0.05" value="1" data-detail-video-volume aria-label="音量"><output class="asset-detail-video-volume-value" data-detail-video-volume-value aria-hidden="true">100%</output></label>
                        <div class="vu-channels"><div class="vu-ch"><span class="vu-ch-name">R</span><div class="vu-bar-track"><div class="vu-bar-fill vu-bar-right" data-detail-video-vu-fill="right"></div></div><span class="vu-ch-value vu-ch-value-single-line" data-detail-video-vu-value="right">-<small class="vu-ch-value-unit" data-detail-video-vu-unit aria-hidden="true" hidden></small></span></div></div>
                    </div>
                </div>
            </div>

                <label class="asset-detail-video-root"><span>导出到库</span><select data-detail-video-root hidden tabindex="-1" aria-hidden="true" aria-label="选择导出素材库" ${roots.length ? '' : 'disabled'}>${rootOptions || '<option value="">没有可写素材库</option>'}</select></label></div><footer class="asset-detail-video-bottom-telemetry" aria-label="遥测占位"><span>NEWS：-</span><span>STOCK：-</span><span>BUFFER：-ms（-DROPS）</span></footer>
    </section>`;
}

function toggleDetailPreviewPlayback(videoId=''){
    const media = detailViewerVideo(videoId)
        || (!detailMediaCanvasItems().length ? document.querySelector('.asset-detail-viewer .asset-detail-player') : null);
    if(!media) return false;
    if(media.paused){
        document.querySelectorAll('.asset-detail-viewer audio.asset-detail-player,.asset-detail-viewer video.asset-detail-player').forEach(other => { if(other !== media) other.pause?.(); });
        const graph=detailVideoAudioGraph(media); try { if(graph?.context?.state==='suspended'){const resumed=graph.context.resume?.();resumed?.catch?.(()=>{});} } catch(_) {}
        media.play?.().catch(err => {
            // 中断型失败（用户立刻暂停/切换媒体导致的 AbortError）属预期行为，不打扰用户
            if(err?.name === 'AbortError') return;
            setStatus(err.message || '播放失败');
        });
    }
    else media.pause?.();
    return true;
}

function syncDetailVideoControls(video){
    const videoId = video?.closest?.('[data-detail-media-canvas-node]')?.dataset?.detailMediaCanvasNode || '';
    const controls = videoId ? document.querySelector(`.asset-detail-viewer [data-detail-video-controls][data-detail-video-for="${CSS.escape(videoId)}"]`) : null;
    if(!video) return; const node = video.closest('[data-detail-media-canvas-node]'); if(node && node.isConnected === false) return; const playing=!video.paused && !video.ended && !video.error; node?.classList.toggle('is-video-playing',playing); if(!controls) return; if(playing){if(typeof startDetailVideoVuMeter==='function') startDetailVideoVuMeter(video,controls);} else if(typeof stopDetailVideoVuMeter==='function') stopDetailVideoVuMeter(video,controls);
    const current = Math.max(0, Number(video.currentTime || 0));
    const item = detailViewerVideoItem(controls.dataset.detailVideoFor || '');
    const state = detailViewerVideoState(controls.dataset.detailVideoFor || '');
    const metadataDuration = Number(video.duration || 0);
    const duration = Number.isFinite(metadataDuration) && metadataDuration > 0 ? metadataDuration : Math.max(0, Number(item.duration || item.metadata?.duration || 0));
    const progress = controls.querySelector('[data-detail-video-progress]');
    const volume = controls.querySelector('[data-detail-video-volume]');
    const playButton = controls.querySelector('[data-detail-video-action="toggle"]');
    const muteButton = controls.querySelector('[data-detail-video-action="mute"]');
    const loopButton = controls.querySelector('[data-detail-video-action="toggle-loop"]');
    const muted = Boolean(video.muted || Number(video.volume || 0) === 0);
    const loopEnabled = Boolean(state.loop);
    if(Boolean(video.loop) !== loopEnabled) video.loop = loopEnabled;
    if(Math.abs(Number(video.playbackRate || 1)-Number(state.rate || 1)) > .001) video.playbackRate = Number(state.rate || 1);
    controls.classList.toggle('is-playing', playing);
    controls.classList.toggle('is-muted', muted);
    if(playButton){
        playButton.title = video.paused || video.ended ? '播放（Space）' : '暂停（Space）';
        playButton.setAttribute('aria-label', playButton.title);
    }
    if(muteButton){
        muteButton.title = muted ? '取消静音（Q）' : '静音（Q）';
        muteButton.setAttribute('aria-label', muteButton.title);
        muteButton.setAttribute('aria-pressed', String(muted)); muteButton.classList.toggle('is-active',muted);
    }
    if(loopButton){
        loopButton.title = loopEnabled ? '关闭循环播放' : '开启循环播放';
        loopButton.setAttribute('aria-pressed',String(loopEnabled));
        loopButton.classList.toggle('is-active',loopEnabled);
    }
    const currentLabel = controls.querySelector('[data-detail-video-current]'), durationLabel = controls.querySelector('[data-detail-video-duration]');
    const remainingLabel = controls.querySelector('[data-detail-video-remaining]');
    if(currentLabel) currentLabel.textContent = formatDetailVideoTime(current);
    if(durationLabel) durationLabel.textContent = duration ? formatDetailVideoTime(duration) : '--:--'; if(remainingLabel) remainingLabel.textContent = duration ? `-${formatDetailVideoTime(Math.max(0,duration-current))}` : '--:--';
    if(progress){
        progress.disabled = !(duration > 0);
        progress.max = String(duration || 0);
        progress.value = String(Math.min(duration || current, current));
        progress.setAttribute('aria-valuetext', `${formatDetailVideoTime(current)} / ${duration ? formatDetailVideoTime(duration) : '时长读取中'}`); progress.title = (() => { const transcript = detailTranscriptAt(item,current); return transcript ? `[台词] ${detailTranscriptTime(transcript.start)}–${detailTranscriptTime(transcript.end)} ${transcript.text}` : '拖动定位播放时间'; })();
        const overlay = controls.closest('.asset-detail-viewer');
        const videoMetadata = item.metadata && typeof item.metadata === 'object' ? item.metadata : {};
        const videoSegments = Array.isArray(videoMetadata.video_segments) ? videoMetadata.video_segments : [];
        if(duration > 0 && progress.dataset.videoDescriptionDuration !== String(duration)){
            hydrateVideoDescriptionTimeline(controls, item, videoSegments);
        }
    }
    const fill = controls.querySelector('[data-detail-video-fill]');
    if(fill){
        const percent = duration > 0 ? Math.max(0, Math.min(100, (current / duration) * 100)) : 0;
        fill.style.width = `${percent}%`;
    }
    if(volume){ const level=Math.max(0,Math.min(1,Number(video.volume ?? 1))); volume.value=String(level); const value=controls.querySelector('[data-detail-video-volume-value]'); if(value) value.textContent=String(Math.round(level*100))+'%'; }
    const inPoint = detailVideoPoint(state.inPoint);
    const outPoint = detailVideoPoint(state.outPoint);
    const rangeReady = inPoint !== null && outPoint !== null && outPoint > inPoint && (!duration || outPoint <= duration+.05);
    const inLabel = controls.querySelector('[data-detail-video-in]');
    const outLabel = controls.querySelector('[data-detail-video-out]');
    const rateLabel = controls.querySelector('[data-detail-video-rate]');
    if(inLabel) inLabel.textContent = inPoint === null ? '--:--' : formatDetailVideoTime(inPoint);
    if(outLabel) outLabel.textContent = outPoint === null ? '--:--' : formatDetailVideoTime(outPoint);
    const clearRange=controls.querySelector('[data-detail-video-action="clear-range"]'); if(clearRange) clearRange.disabled=inPoint===null && outPoint===null;
    if(rateLabel) rateLabel.textContent = `${Number(state.rate || 1).toFixed(1)}×`;
    controls.querySelectorAll('[data-detail-video-action="rate-preset"]').forEach(button => { const active=Math.abs(Number(button.dataset.detailVideoRateValue)-Number(state.rate || 1))<.001; button.setAttribute('aria-checked',String(active)); button.classList.toggle('is-active',active); });
    controls.querySelectorAll('[data-detail-video-root-id]').forEach(button => { const active=String(button.dataset.detailVideoRootId || '') === String(detailViewerState.videoExportRootId || ''); button.setAttribute('aria-checked',String(active)); button.classList.toggle('is-selected',active); });
    [['in',inPoint],['out',outPoint]].forEach(([name,value]) => {
        const marker = controls.querySelector(`[data-detail-video-${name}-marker]`);
        if(!marker) return;
        marker.hidden = value === null || !(duration > 0);
        marker.style.left = `${duration > 0 && value !== null ? Math.max(0,Math.min(100,value/duration*100)) : 0}%`;
    });
    const rootReady = detailWritableStorageRoots().some(root => root.id === detailViewerState.videoExportRootId);
    controls.querySelectorAll('[data-detail-video-action="clip-file"]').forEach(button => { button.disabled = !rangeReady || Boolean(detailViewerState.videoExportBusy); });
    controls.querySelectorAll('[data-detail-video-action="clip-library"]').forEach(button => { button.disabled = !rangeReady || !rootReady || Boolean(detailViewerState.videoExportBusy); });
    controls.querySelectorAll('[data-detail-video-action="frame-file"]').forEach(button => { button.disabled = Boolean(detailViewerState.videoExportBusy); });
    controls.querySelectorAll('[data-detail-video-action="frame-library"]').forEach(button => { button.disabled = !rootReady || Boolean(detailViewerState.videoExportBusy); });
    controls.classList.toggle('is-busy',Boolean(detailViewerState.videoExportBusy));
    controls.setAttribute('aria-busy',String(Boolean(detailViewerState.videoExportBusy)));
}

function handleDetailVideoMediaEvent(event){
    const video = event.target?.matches?.('.asset-detail-viewer video.asset-detail-player') ? event.target : null;
    if(video) syncDetailVideoControls(video); handleDetailMediaMetaBridgeEvent(event);
}

function detailVideoSafeStem(item={}){
    return String(item.name || '视频').replace(/\.[^.]+$/,'').replace(/[<>:"/\\|?*\x00-\x1f]/g,'_').trim().slice(0,100) || '视频';
}

async function fetchDetailVideoBlob(url,options={}){
    const response = await assetManagerApi.getMedia(url,{...options,credentials:'same-origin'});
    if(response.status === 401) window.dispatchEvent(new CustomEvent('asset-auth-needed'));
    if(!response.ok){
        const data = await response.json().catch(() => ({}));
        throw new Error(data.detail || data.message || `导出失败（${response.status}）`);
    }
    return {blob:await response.blob(),filename:registryDownloadName(response,'')};
}

async function requestDetailVideoFileDestination(filename,mime,extension){
    if(typeof window.showSaveFilePicker === 'function'){
        try {
            const handle = await window.showSaveFilePicker({suggestedName:filename,types:[{description:extension === '.mp4' ? 'MP4 视频' : extension === '.jpg' ? 'JPEG 图片' : 'PNG 图片',accept:{[mime]:[extension]}}]});
            return {handle};
        } catch(err){
            if(err?.name === 'AbortError') return null;
            throw err;
        }
    }
    return {download:true};
}

function setDetailVideoExportBusy(value='',videoId=''){
    detailViewerState.videoExportBusy = String(value || '');
    const video = detailViewerVideo(videoId);
    if(video) syncDetailVideoControls(video);
}

async function ensureDetailVideoAssetId(item={}){
    if(detailMediaCanvasPersistId(item)) return detailMediaCanvasPersistId(item);
    await ensureDetailReferenceAssetIds([item],{silent:true});
    const assetId = detailMediaCanvasPersistId(item);
    if(!assetId) throw new Error('当前视频尚未关联统一资产索引，无法导出');
    return assetId;
}

async function exportDetailVideoClip(videoId='',toLibrary=false){
    const video = detailViewerVideo(videoId);
    const item = detailViewerVideoItem(videoId);
    const state = detailViewerVideoState(videoId);
    const inPoint = detailVideoPoint(state.inPoint), outPoint = detailVideoPoint(state.outPoint);
    if(!video || inPoint === null || outPoint === null || outPoint <= inPoint) throw new Error('请先使用 I / O 设置有效的入点和出点');
    const suggestedName = `${detailVideoSafeStem(item)}_${inPoint.toFixed(2)}-${outPoint.toFixed(2)}.mp4`;
    const destination = toLibrary ? null : await requestDetailVideoFileDestination(suggestedName,'video/mp4','.mp4');
    if(!toLibrary && !destination){ setStatus('已取消截取视频导出'); return; }
    const assetId = await ensureDetailVideoAssetId(item);
    setDetailVideoExportBusy(toLibrary ? 'clip-library' : 'clip-file',videoId);
    setStatus(`正在截取 ${formatDetailVideoTime(inPoint)} 到 ${formatDetailVideoTime(outPoint)}…`);
    try {
        const result = await fetchDetailVideoBlob(`/api/asset-registry/assets/${encodeURIComponent(assetId)}/video/clip`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({in_seconds:inPoint,out_seconds:outPoint})});
        const filename = result.filename || suggestedName;
        if(toLibrary){
            const asset = await importDetailVideoBlobToLibrary(result.blob,filename,detailViewerState.videoExportRootId);
            setStatus(`截取视频已导入：${asset?.name || filename}`);
        } else if(await saveDetailVideoBlobToPath(result.blob,filename,destination)) setStatus(`截取视频已导出：${filename}`);
        else setStatus('已取消截取视频导出');
    } finally { setDetailVideoExportBusy('',videoId); }
}

async function exportDetailVideoFrame(videoId='',toLibrary=false){
    const video = detailViewerVideo(videoId);
    const item = detailViewerVideoItem(videoId);
    if(!video) throw new Error('当前视频不可用');
    const at = Math.max(0,Number(video.currentTime || 0));
    const suggestedName = `${detailVideoSafeStem(item)}_frame_${at.toFixed(3)}.png`;
    const destination = toLibrary ? null : await requestDetailVideoFileDestination(suggestedName,'image/png','.png');
    if(!toLibrary && !destination){ setStatus('已取消单帧导出'); return; }
    const assetId = await ensureDetailVideoAssetId(item);
    setDetailVideoExportBusy(toLibrary ? 'frame-library' : 'frame-file',videoId);
    setStatus(`正在截取 ${formatDetailVideoTime(at)} 的单帧…`);
    try {
        const result = await fetchDetailVideoBlob(`/api/asset-registry/assets/${encodeURIComponent(assetId)}/video/frame?at=${encodeURIComponent(at.toFixed(6))}`);
        const filename = result.filename || suggestedName;
        if(toLibrary){
            const asset = await importDetailVideoBlobToLibrary(result.blob,filename,detailViewerState.videoExportRootId);
            setStatus(`视频单帧已导入：${asset?.name || filename}`);
        } else if(await saveDetailVideoBlobToPath(result.blob,filename,destination)) setStatus(`视频单帧已导出：${filename}`);
        else setStatus('已取消单帧导出');
    } finally { setDetailVideoExportBusy('',videoId); }
}

function setDetailVideoRate(delta=0,videoId=''){
    const state = detailViewerVideoState(videoId);
    state.rate = Number(delta) === 0 ? 1 : Math.max(.1,Math.min(4,Math.round((Number(state.rate || 1)+Number(delta))*10)/10));
    const video = detailViewerVideo(videoId);
    if(video){ video.playbackRate = state.rate; syncDetailVideoControls(video); }
    setStatus(`播放速度 ${state.rate.toFixed(1)}×`);
}

function closeDetailVideoControlMenus(root=document){ root.querySelectorAll?.('[data-detail-video-menu-root]').forEach(wrapper => { const menu=wrapper.querySelector('.asset-detail-video-rate-menu,.asset-detail-video-export-root-menu'); const trigger=wrapper.querySelector('[data-detail-video-action="toggle-rate-menu"],[data-detail-video-action="toggle-export-root-menu"]'); menu?.setAttribute('hidden',''); trigger?.setAttribute('aria-expanded','false'); }); }

async function handleDetailVideoControl(button,event={}){
    const controls = button?.closest?.('[data-detail-video-controls]');
    const videoId = controls?.dataset.detailVideoFor || button?.dataset?.detailVideoFor || '';
    const video = detailViewerVideo(videoId);
    if(!video) return;
    const canvasNode=button.closest?.('[data-detail-media-canvas-node]'); if(canvasNode && canvasNode.dataset.detailMediaCanvasNode!==detailViewerState.mediaCanvasActiveId) activateDetailMediaCanvasItem(canvasNode.dataset.detailMediaCanvasNode,false);
    const action = button.dataset.detailVideoAction || '';
    if(action === 'toggle-rate-menu' || action === 'toggle-export-root-menu'){
        const wrapper=button.closest('[data-detail-video-menu-root]');
        const menu=wrapper?.querySelector(action === 'toggle-rate-menu' ? '.asset-detail-video-rate-menu' : '.asset-detail-video-export-root-menu');
        const open=Boolean(menu?.hasAttribute?.('hidden'));
        closeDetailVideoControlMenus(controls);
        if(menu){ if(open) menu.removeAttribute('hidden'); else menu.setAttribute('hidden',''); button.setAttribute('aria-expanded',String(open)); }
        return;
    }
    if(action === 'select-export-root'){ handleDetailVideoExportRoot(button,controls,video); return; }
    if(action === 'toggle') toggleDetailPreviewPlayback(videoId); else if(action === 'stop') seekDetailVideoTimeline(videoId,'stop'); else if(action === 'toggle-loop'){
        const state=detailViewerVideoState(videoId);
        state.loop=!state.loop;
        video.loop=state.loop;
        syncDetailVideoControls(video);
        setStatus(state.loop ? '循环播放已开启' : '循环播放已关闭');
    }
    else if(action === 'toggle-transcript') toggleDetailVideoTranscript(controls,button,videoId); else if(action === 'toggle-scene-slice-axis') toggleDetailVideoSceneSliceAxis(controls,button); else if(['jump-start','jump-in','jump-out','jump-end'].includes(action)) seekDetailVideoTimeline(videoId,action==='jump-in' ? 'in' : action==='jump-out' ? 'out' : action==='jump-end' ? 'end' : 'start');
    else if(action === 'mute'){
        video.muted = !video.muted;
        syncDetailVideoControls(video);
    } else if(action === 'set-in'){
        const state = detailViewerVideoState(videoId);
        state.inPoint = Math.max(0,Number(video.currentTime || 0));
        if(detailVideoPoint(state.outPoint) !== null && Number(state.outPoint) <= Number(state.inPoint)) state.outPoint = null;
        syncDetailVideoControls(video); setStatus(`入点 ${formatDetailVideoTime(state.inPoint)}`);
    } else if(action === 'set-out'){
        const state = detailViewerVideoState(videoId);
        state.outPoint = Math.max(0,Number(video.currentTime || 0));
        if(detailVideoPoint(state.inPoint) !== null && Number(state.inPoint) >= Number(state.outPoint)) state.inPoint = null;
        syncDetailVideoControls(video); setStatus(`出点 ${formatDetailVideoTime(state.outPoint)}`);
    } else if(action === 'clear-range'){
        const state = detailViewerVideoState(videoId); state.inPoint = null; state.outPoint = null;
        syncDetailVideoControls(video); setStatus('已清除视频入点和出点');
    } else if(action === 'rate-down') setDetailVideoRate(-.1,videoId);
    else if(action === 'rate-up') setDetailVideoRate(.1,videoId);
    else if(action === 'rate-preset') handleDetailVideoRatePreset(button,event,controls,videoId);
    else if(action === 'clip-file') await exportDetailVideoClip(videoId,false);
    else if(action === 'clip-library') await exportDetailVideoClip(videoId,true);
    else if(action === 'frame-file') await exportDetailVideoFrame(videoId,false);
    else if(action === 'frame-library') await exportDetailVideoFrame(videoId,true);
    else if(action === 'frame-copy') await copyDetailVideoFrameToClipboard(videoId); else if(action === 'transcribe') await submitDetailAsrJob(videoId);
}

function stepDetailVideoFrame(direction,videoId=''){
    const video = detailViewerVideo(videoId);
    const item = detailViewerVideoItem(videoId);
    if(!video || detailViewerType(detailViewerState.source, item) !== 'video') return false;
    if(video.readyState < 1){
        video.addEventListener('loadedmetadata', () => stepDetailVideoFrame(direction), {once:true});
        video.load?.();
        return true;
    }
    video.pause?.();
    const frameRate = Math.max(1, Number(item.frame_rate || item.metadata?.frame_rate || 30));
    const duration = Number.isFinite(video.duration) ? video.duration : Number.MAX_SAFE_INTEGER;
    video.currentTime = Math.max(0, Math.min(duration, Number(video.currentTime || 0) + Number(direction || 0) / frameRate));
    syncDetailVideoControls(video);
    setStatus(`${direction > 0 ? '下一帧' : '上一帧'} · ${video.currentTime.toFixed(3)} 秒`);
    return true;
}

async function enterDetailVideoFullscreen(){
    const video = detailViewerVideo();
    if(!video) return false;
    try {
        if(document.fullscreenElement !== video) await video.requestFullscreen?.();
        await video.play?.();
        return true;
    } catch(err){
        setStatus(err.message || '无法进入全屏播放');
        return false;
    }
}

async function toggleDetailVideoFullscreen(){
    const video = detailViewerVideo();
    if(!video) return false;
    try {
        if(document.fullscreenElement === video){
            await document.exitFullscreen?.();
            return true;
        }
        await video.requestFullscreen?.();
        await video.play?.();
        return true;
    } catch(err){
        setStatus(err.message || '无法切换视频全屏');
        return false;
    }
}

function positionDetailMediaVideoDock(){
    const viewport=document.querySelector('.asset-detail-viewer [data-detail-media-canvas-viewport]'); if(!viewport) return;
    viewport.querySelectorAll('[data-detail-video-player-card]').forEach(card=>{
        const node=card.closest?.('[data-detail-media-canvas-node]');
        const frame=card.querySelector('[data-detail-video-player-window]');
        const horizontalChrome=30; // 卡片左右内边距与描边。
        const nodeId=String(node?.dataset?.detailMediaCanvasNode || '');
        const savedWidth=Number(detailViewerState.mediaCanvasLayout?.[nodeId]?.width || 0);
        const frameWidth=Math.max(1,savedWidth || Number(node?.offsetWidth || node?.clientWidth || 0));
        const requestedWidth=frameWidth+horizontalChrome;
        card.style.maxHeight='none';
        card.style.overflowY='visible';
        card.style.overflowX='visible';
        card.style.transformOrigin='top left';
        card.style.transform='none';
        card.style.width=`${requestedWidth}px`;
        if(frame){ frame.style.height=''; frame.style.aspectRatio='16 / 9'; }
        if(!node) return;
        const finalCardRect=card.getBoundingClientRect();
        const finalFrameRect=frame?.getBoundingClientRect();
        const visualCardWidth=Math.round(finalCardRect.width);
        const visualCardHeight=Math.round(finalCardRect.height);
        const visualFrameWidth=Math.round(finalFrameRect?.width || frameWidth);
        card.dataset.detailVideoCardVisualWidth=String(visualCardWidth);
        card.dataset.detailVideoCardVisualHeight=String(visualCardHeight);
        card.dataset.detailVideoFrameWidth=String(visualFrameWidth);
        card.classList.remove('is-positioning');
    });
}

function scheduleDetailMediaVideoDockPosition(){
    if(previewState.detailMediaCanvasPositionRaf) return;
    previewState.detailMediaCanvasPositionRaf = requestAnimationFrame(() => { previewState.detailMediaCanvasPositionRaf = requestAnimationFrame(() => {
        previewState.detailMediaCanvasPositionRaf = 0;
        positionDetailMediaVideoDock(); });
    });
}

function handleDetailVideoExportRoot(button,controls,video){
    const rootId=String(button.dataset.detailVideoRootId || '');
    const root=detailWritableStorageRoots().find(value => String(value.id) === rootId);
    if(!root) return;
    detailViewerState.videoExportRootId=rootId;
    const nativeRootSelect=controls.querySelector('[data-detail-video-root]');
    if(nativeRootSelect) nativeRootSelect.value=rootId;
    closeDetailVideoControlMenus(controls);
    syncDetailVideoControls(video);
    setStatus(`视频导出素材库：${root.name || root.id}`);
}

function handleDetailVideoRatePreset(button,event,controls,videoId){
    setDetailVideoRatePreset(button.dataset.detailVideoRateValue,videoId);
    closeDetailVideoControlMenus(controls);
    if(Number(event.detail || 0) === 0 && document.activeElement === button) button.blur?.();
}

function handleDetailVideoRangeContextMenu(event){
    const button=event.target?.closest?.('[data-detail-video-action]');
    const action=button?.dataset?.detailVideoAction || '';
    if(!button || !['set-in','set-out'].includes(action) || !button.closest?.('[data-detail-video-player-card]')) return;
    event.preventDefault();
    event.stopPropagation?.();
    const controls=button.closest('[data-detail-video-controls]');
    const videoId=controls?.dataset?.detailVideoFor || '';
    const state=detailViewerVideoState(videoId);
    if(detailVideoPoint(action==='set-in' ? state.inPoint : state.outPoint) === null){
        setStatus(action === 'set-in' ? '请先设置入点后再跳转' : '请先设置出点后再跳转');
        return;
    }
    seekDetailVideoTimeline(videoId,action==='set-in' ? 'in' : 'out');
}

function detailVideoSceneSliceAxisPreference(){
    try { return localStorage.getItem(DETAIL_VIDEO_SCENE_SLICE_AXIS_KEY)==='true'; } catch(_) { return false; }
}

function detailVideoSceneSliceAxisIsExpanded(hasSceneSlices){
    return String(Boolean(hasSceneSlices && detailVideoSceneSliceAxisPreference()));
}

function detailVideoSceneSliceAxisButtonClass(hasSceneSlices){
    return hasSceneSlices && detailVideoSceneSliceAxisPreference() ? ' is-active' : '';
}

function detailVideoSceneSliceAxisHiddenAttribute(markerCount){
    return Number(markerCount)>0 && detailVideoSceneSliceAxisPreference() ? '' : 'hidden';
}

function setDetailVideoSceneSliceAxisPreference(visible){
    try { localStorage.setItem(DETAIL_VIDEO_SCENE_SLICE_AXIS_KEY,String(Boolean(visible))); } catch(_) {}
}

function toggleDetailVideoSceneSliceAxis(controls,button){
    const axis=controls?.querySelector?.('[data-detail-video-scene-slice-axis]');
    if(!axis || button?.disabled) return;
    const open=axis.hasAttribute('hidden');
    setDetailVideoSceneSliceAxisPreference(open);
    // 所有视频卡片常驻；全局偏好改变时立即同步，无须重建画布。
    const cards = [...document.querySelectorAll('.asset-detail-viewer [data-detail-video-controls]')];
    if(!cards.includes(controls)) cards.push(controls);
    cards.forEach(card => {
        const targetAxis = card?.querySelector?.('[data-detail-video-scene-slice-axis]');
        const targetButton = card?.querySelector?.('[data-detail-video-action="toggle-scene-slice-axis"]');
        if(!targetAxis || !targetButton) return;
        const visible = open && !targetButton.disabled;
        if(visible) targetAxis.removeAttribute('hidden'); else targetAxis.setAttribute('hidden','');
        targetButton.setAttribute('aria-expanded',String(visible));
        targetButton.classList?.toggle('is-active',visible);
    });
}

export { formatDetailVideoTime, detailViewerVideoState, detailVideoPoint, detailVideoRemainingRows, renderDetailMediaVideoControls, toggleDetailPreviewPlayback, syncDetailVideoControls, handleDetailVideoMediaEvent, detailVideoSafeStem, fetchDetailVideoBlob, requestDetailVideoFileDestination, setDetailVideoExportBusy, ensureDetailVideoAssetId, exportDetailVideoClip, exportDetailVideoFrame, setDetailVideoRate, closeDetailVideoControlMenus, handleDetailVideoControl, stepDetailVideoFrame, enterDetailVideoFullscreen, toggleDetailVideoFullscreen, positionDetailMediaVideoDock, scheduleDetailMediaVideoDockPosition, handleDetailVideoExportRoot, handleDetailVideoRatePreset, handleDetailVideoRangeContextMenu, detailVideoSceneSliceAxisPreference, detailVideoSceneSliceAxisIsExpanded, detailVideoSceneSliceAxisButtonClass, detailVideoSceneSliceAxisHiddenAttribute, setDetailVideoSceneSliceAxisPreference, toggleDetailVideoSceneSliceAxis };
