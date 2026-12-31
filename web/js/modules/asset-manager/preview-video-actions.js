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

import { closeDetailVideoSegmentsPopover, markCurrentDetailVideoSegment, videoDescriptionParts } from './preview-video-render.js';
import { detailVideoSceneSliceAxisHiddenAttribute, formatDetailVideoTime } from './preview-video.js';
import { alignTimeToFps, detailViewerVideoItem, escapeAttr, seekDetailVideoTo } from '../asset-manager.js';

function handleDetailVideoSegmentJump(button){
    const rawSec = parseFloat(button?.dataset?.videoJumpSec || '');
    if(!Number.isFinite(rawSec)) return false;
    const panel = button.closest?.('.asset-video-segments-panel');
    const fps = parseFloat(button.dataset.videoFrameRate || '') || 0;
    const videoId = button.dataset.videoAssetId || '';
    const currentItem = detailViewerVideoItem(videoId);
    const effectiveFps = fps || Number(currentItem?.frame_rate || currentItem?.metadata?.frame_rate || 0);
    const sec = alignTimeToFps(rawSec,effectiveFps);
    if(!Number.isFinite(sec)) return false;
    if(panel) markCurrentDetailVideoSegment(button);
    seekDetailVideoTo(sec,{play:true,videoId,fps:effectiveFps});
    if(panel) closeDetailVideoSegmentsPopover(panel);
    return true;
}

function releaseDetailVideoPointerFocus(event){
    if(event?.type === 'click' && Number(event.detail || 0) <= 0) return;
    const button=event.target?.closest?.('[data-detail-video-player-card] button');
    const progress=event.target?.closest?.('[data-detail-video-progress]');
    const volume=event.target?.closest?.('[data-detail-video-volume]');
    const control=button || progress || volume;
    if(!control || typeof control.blur !== 'function') return;
    window.setTimeout(()=>{
        const active=document.activeElement;
        const canvas=event.target?.closest?.('[data-detail-media-canvas-viewport]')
            || document.querySelector('.asset-detail-viewer [data-detail-media-canvas-viewport]');
        if(active===control || (canvas?.contains?.(active) && active?.matches?.('button'))){
            if(canvas && document.querySelector('.asset-detail-viewer [data-detail-media-canvas-viewport]')===canvas) canvas.focus?.({preventScroll:true});
            else active.blur();
        }
    },0);
}

function renderDetailVideoSceneSliceAxis(item={}, duration=0){
    const metadata = item?.metadata && typeof item.metadata === 'object' ? item.metadata : {};
    const videoId = String(item?.id || '');
    const segments = Array.isArray(metadata.video_segments) ? metadata.video_segments : [];
    const markers = Number(duration) > 0 ? segments.map((segment,index) => {
        const start = Number(segment?.start_sec);
        if(!Number.isFinite(start) || start < 0 || start > Number(duration)) return '';
        const parts = videoDescriptionParts(segment);
        const title = [`镜头 ${formatDetailVideoTime(start)}`,parts.summary,parts.tags.length ? `标签：${parts.tags.join('、')}` : ''].filter(Boolean).join('\n');
        const label = `跳至第 ${index + 1} 段镜头：${parts.summary || parts.tags.join('、') || formatDetailVideoTime(start)}`;
        return `<button class="asset-detail-video-scene-slice-dot" type="button" data-video-description-marker data-video-description-seek="${start}" data-detail-video-for="${escapeAttr(videoId)}" style="left:${Math.max(0,Math.min(100,start / Number(duration) * 100))}%" title="${escapeAttr(title)}" aria-label="${escapeAttr(label)}" aria-pressed="false"></button>`;
    }).filter(Boolean) : [];
    const safeVideoId=videoId.replace(/[^a-zA-Z0-9_-]/g,'-');
    return `<div id="detail-video-scene-slices-${escapeAttr(safeVideoId)}" class="asset-detail-video-scene-slice-axis" data-detail-video-scene-slice-axis data-detail-video-for="${escapeAttr(videoId)}" role="group" aria-label="场景切片时间轴" ${detailVideoSceneSliceAxisHiddenAttribute(markers.length)}>${markers.join('')}</div>`;
}

export { handleDetailVideoSegmentJump, releaseDetailVideoPointerFocus, renderDetailVideoSceneSliceAxis };
