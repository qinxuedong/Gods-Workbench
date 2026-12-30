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

import { previewState, detailVideoAudioGraphs } from './preview-state.js';
import { detailViewerFileKey } from './preview-inspector.js';
import { apiJsonResponse, detailViewerAudioFrame, detailViewerAudioWaveformCache, detailViewerFileParams, detailViewerState, detailViewerType, escapeAttr, escapeHtml, formatMediaDuration, setDetailViewerAudioFrame } from '../asset-manager.js';
import assetManagerApi from './api.js';

function renderDetailAudioPlaylist(item){
    const audios = detailViewerState.items
        .filter(value => detailViewerType(detailViewerState.source, value) === 'audio')
        .sort((left,right) => String(left.name || '').localeCompare(String(right.name || ''), 'zh-CN', {numeric:true, sensitivity:'base'}));
    return `<section class="asset-detail-audio-library">
        <header><div><strong>当前素材库音频</strong><span>按名称排列</span></div><em>${audios.length}</em></header>
        <div class="asset-detail-audio-list">${audios.map(value => `<button class="${value.id === item.id ? 'is-active' : ''}" type="button" data-detail-audio-item="${escapeAttr(value.id || '')}" ${value.id === item.id ? 'aria-current="true"' : ''}><i data-lucide="${value.id === item.id ? 'volume-2' : 'file-audio'}"></i><span title="${escapeAttr(value.name || '未命名音频')}">${escapeHtml(value.name || '未命名音频')}</span></button>`).join('') || '<div class="detail-empty"><span>当前素材库没有其他音频</span></div>'}</div>
    </section>`;
}

function detailAudioWaveformPeaks(buffer, maxPoints=24000){
    const length = Math.max(1, buffer.length || 1);
    const pointCount = Math.max(256, Math.min(maxPoints, length));
    const stride = Math.max(1, Math.ceil(length / pointCount));
    const minimum = new Float32Array(pointCount);
    const maximum = new Float32Array(pointCount);
    const channels = Array.from({length:Math.max(1, buffer.numberOfChannels || 1)}, (_, index) => buffer.getChannelData(index));
    for(let point=0; point<pointCount; point++){
        const start = point * stride;
        const end = Math.min(length, start + stride);
        let low = 0;
        let high = 0;
        for(let sample=start; sample<end; sample++){
            for(const channel of channels){
                const value = channel[sample] || 0;
                if(value < low) low = value;
                if(value > high) high = value;
            }
        }
        minimum[point] = low;
        maximum[point] = high;
    }
    return {minimum, maximum, duration:Number(buffer.duration || 0)};
}

function drawDetailAudioWaveform(overlay, waveform){
    const shell = overlay?.querySelector?.('[data-detail-audio-waveform]');
    const track = shell?.querySelector?.('.asset-detail-waveform-track');
    const canvas = track?.querySelector?.('canvas');
    if(!shell || !track || !canvas || !waveform) return;
    const zoom = Math.max(1, Math.min(8, Number(detailViewerState.audioZoom || 1)));
    const cssWidth = Math.max(shell.clientWidth, Math.min(24000, Math.round(shell.clientWidth * zoom)));
    const cssHeight = Math.max(150, shell.clientHeight);
    const pixelRatio = Math.min(1.5, window.devicePixelRatio || 1);
    track.style.width = `${cssWidth}px`;
    canvas.style.width = `${cssWidth}px`;
    canvas.style.height = `${cssHeight}px`;
    canvas.width = Math.max(1, Math.round(cssWidth * pixelRatio));
    canvas.height = Math.max(1, Math.round(cssHeight * pixelRatio));
    const context = canvas.getContext('2d');
    if(!context) return;
    const signalFlow = Boolean(document.body?.classList.contains('gw-signal'));
    const darkTheme = Boolean(document.querySelector('.theme-dark'));
    context.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
    context.clearRect(0, 0, cssWidth, cssHeight);
    const center = cssHeight / 2;
    const amplitude = Math.max(24, cssHeight * .42);
    context.strokeStyle = signalFlow ? 'rgba(173,205,220,.2)' : (darkTheme ? 'rgba(223,230,218,.2)' : 'rgba(31,41,35,.2)');
    context.lineWidth = 1;
    context.beginPath();
    context.moveTo(0, Math.round(center) + .5);
    context.lineTo(cssWidth, Math.round(center) + .5);
    context.stroke();
    const {minimum, maximum} = waveform;
    const points = Math.max(1, minimum.length);
    context.strokeStyle = signalFlow ? '#69d6ff' : (darkTheme ? '#dfe6da' : '#222b25');
    context.lineWidth = 1;
    context.beginPath();
    for(let x=0; x<cssWidth; x++){
        const start = Math.min(points - 1, Math.floor((x / cssWidth) * points));
        const end = Math.max(start + 1, Math.min(points, Math.ceil(((x + 1) / cssWidth) * points)));
        let low = 0;
        let high = 0;
        for(let index=start; index<end; index++){
            if(minimum[index] < low) low = minimum[index];
            if(maximum[index] > high) high = maximum[index];
        }
        context.moveTo(x + .5, center + low * amplitude);
        context.lineTo(x + .5, center + high * amplitude);
    }
    context.stroke();
    shell.classList.add('is-loaded');
}

function syncDetailAudioPlayhead(overlay, player){
    const playhead = overlay?.querySelector?.('.asset-detail-waveform-playhead');
    const duration = Number(player?.duration || 0);
    if(!playhead || !duration || !Number.isFinite(duration)) return;
    playhead.style.left = `${Math.max(0, Math.min(100, (Number(player.currentTime || 0) / duration) * 100))}%`;
}

function runDetailAudioPlayhead(overlay, player){
    cancelAnimationFrame(detailViewerAudioFrame);
    const update = () => {
        if(!detailViewerState.open || !player?.isConnected) return;
        syncDetailAudioPlayhead(overlay, player);
        if(!player.paused) setDetailViewerAudioFrame(requestAnimationFrame(update));
    };
    update();
}

async function initializeDetailAudioWaveform(overlay, item, url){
    const shell = overlay?.querySelector?.('[data-detail-audio-waveform]');
    const player = overlay?.querySelector?.('audio.asset-detail-player');
    if(!shell || !player || !url) return;
    const key = detailViewerFileKey(detailViewerState.source, item);
    const updateDuration = value => {
        const label = overlay.querySelector('[data-detail-audio-duration]');
        if(label && Number(value || 0)) label.textContent = formatMediaDuration(value);
    };
    player.addEventListener('loadedmetadata', () => {
        updateDuration(player.duration);
        syncDetailAudioPlayhead(overlay, player);
    });
    player.addEventListener('timeupdate', () => syncDetailAudioPlayhead(overlay, player));
    player.addEventListener('play', () => runDetailAudioPlayhead(overlay, player));
    player.addEventListener('pause', () => runDetailAudioPlayhead(overlay, player));
    shell.addEventListener('click', event => {
        if(!Number(player.duration) || !Number.isFinite(player.duration)) return;
        const track = shell.querySelector('.asset-detail-waveform-track');
        const bounds = track?.getBoundingClientRect();
        if(!bounds?.width) return;
        const ratio = Math.max(0, Math.min(1, (event.clientX - bounds.left) / bounds.width));
        player.currentTime = ratio * player.duration;
        syncDetailAudioPlayhead(overlay, player);
    });
    try {
        let waveform = detailViewerAudioWaveformCache.get(key);
        if(!waveform){
            try {
                const response = await assetManagerApi.getMedia(url);
                if(!response.ok) throw new Error(`音频读取失败 (${response.status})`);
                const AudioContextClass = window.AudioContext || window.webkitAudioContext;
                if(!AudioContextClass) throw new Error('当前浏览器不支持音频波形解析');
                const context = new AudioContextClass();
                try {
                    const buffer = await context.decodeAudioData(await response.arrayBuffer());
                    waveform = detailAudioWaveformPeaks(buffer);
                } finally {
                    context.close?.();
                }
            } catch(_browserDecodeError){
                const params = detailViewerFileParams(detailViewerState.source, item);
                params.set('points', '24000');
                const data = await apiJsonResponse(assetManagerApi.getAudioWaveformData(params.toString()));
                waveform = {
                    minimum:Float32Array.from(data.minimum || []),
                    maximum:Float32Array.from(data.maximum || []),
                    duration:Number(data.duration || 0),
                };
            }
            detailViewerAudioWaveformCache.set(key, waveform);
        }
        if(!detailViewerState.open || detailViewerFileKey(detailViewerState.source, detailViewerState.items[detailViewerState.index] || {}) !== key) return;
        updateDuration(waveform.duration);
        drawDetailAudioWaveform(overlay, waveform);
    } catch(err){
        const status = shell.querySelector('.asset-detail-waveform-status');
        shell.classList.add('is-failed');
        if(status){ status.textContent = err.message || '波形解析失败'; }
    }
}

function adjustDetailAudioZoom(event){
    const overlay = document.querySelector('.asset-detail-viewer.asset-detail-type-audio');
    const shell = event.target.closest?.('[data-detail-audio-waveform]');
    const track = shell?.querySelector?.('.asset-detail-waveform-track');
    const player = overlay?.querySelector?.('audio.asset-detail-player');
    if(!overlay || !shell || !track || !player || Math.abs(event.deltaY) < 4) return false;
    event.preventDefault();
    const current = Math.max(1, Number(detailViewerState.audioZoom || 1));
    const next = Math.max(1, Math.min(8, current * (event.deltaY < 0 ? 1.18 : .84)));
    if(Math.abs(next - current) < .01) return true;
    const duration = Number(player.duration || 0);
    const ratio = duration && Number.isFinite(duration) ? Number(player.currentTime || 0) / duration : .5;
    const oldWidth = Math.max(1, track.scrollWidth);
    const playheadViewportX = Math.max(0, Math.min(shell.clientWidth, ratio * oldWidth - shell.scrollLeft));
    detailViewerState.audioZoom = next;
    const key = detailViewerFileKey(detailViewerState.source, detailViewerState.items[detailViewerState.index] || {});
    drawDetailAudioWaveform(overlay, detailViewerAudioWaveformCache.get(key));
    const newWidth = Math.max(1, track.scrollWidth);
    shell.scrollLeft = Math.max(0, ratio * newWidth - playheadViewportX);
    const label = overlay.querySelector('[data-detail-audio-zoom]');
    if(label) label.textContent = `${next.toFixed(1)}×`;
    syncDetailAudioPlayhead(overlay, player);
    return true;
}

function detailVideoAudioGraph(video){
    if(detailVideoAudioGraphs.has(video)) return detailVideoAudioGraphs.get(video);
    const AudioContextConstructor = globalThis.AudioContext || globalThis.webkitAudioContext;
    if(typeof AudioContextConstructor !== 'function'){
        const unavailable={available:false,frameHandle:null,frameKind:'',running:false};
        detailVideoAudioGraphs.set(video,unavailable);
        return unavailable;
    }
    const sourceUrl=String(video.currentSrc || video.src || '');
    const pageUrl=String(globalThis.location?.href || '');
    if(sourceUrl && pageUrl){
        try {
            if(new URL(sourceUrl,pageUrl).origin !== new URL(pageUrl).origin){
                const unavailable={available:false,frameHandle:null,frameKind:'',running:false};
                detailVideoAudioGraphs.set(video,unavailable);
                return unavailable;
            }
        } catch(_) {}
    }
    const graph={available:false,frameHandle:null,frameKind:'',running:false};
    detailVideoAudioGraphs.set(video,graph);
    try {
        previewState.detailVideoAudioContext ||= new AudioContextConstructor();
        graph.context=previewState.detailVideoAudioContext;
        graph.source=graph.context.createMediaElementSource(video);
        // 先直连扬声器保证原声，再并联只读分析支路。
        graph.source.connect(graph.context.destination);
        const splitter=graph.context.createChannelSplitter(2);
        const left=graph.context.createAnalyser();
        const right=graph.context.createAnalyser();
        const silentSink=graph.context.createGain();
        left.fftSize=256;
        right.fftSize=256;
        silentSink.gain.value=0;
        graph.source.connect(splitter);
        splitter.connect(left,0);
        splitter.connect(right,1);
        // 零增益支路让分析器保持活动，但不叠加或改变扬声器中的原声。
        left.connect(silentSink);
        right.connect(silentSink);
        silentSink.connect(graph.context.destination);
        graph.left=left;
        graph.right=right;
        graph.leftSamples=new Float32Array(left.fftSize);
        graph.rightSamples=new Float32Array(right.fftSize);
        graph.available=true;
    } catch(_) {
        // 分析器不可用时保留原声直连，VU 显示占位符。
    }
    return graph;
}

export { renderDetailAudioPlaylist, detailAudioWaveformPeaks, drawDetailAudioWaveform, syncDetailAudioPlayhead, runDetailAudioPlayhead, initializeDetailAudioWaveform, adjustDetailAudioZoom, detailVideoAudioGraph };
