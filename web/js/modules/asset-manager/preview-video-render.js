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

import { detailVideoAudioGraphs } from './preview-state.js';
import { detailVideoAudioGraph } from './preview-audio.js';
import { detailVideoPoint, detailVideoSceneSliceAxisPreference, detailViewerVideoState, formatDetailVideoTime, syncDetailVideoControls } from './preview-video.js';
import { apiJsonResponse, detailMediaCanvasPersistId, detailViewerItem, detailViewerState, detailViewerVideo, detailViewerVideoItem, mergeRegistryAssetUpdate, normalizeRegistryAsset, setStatus } from '../asset-manager.js';
import assetManagerApi from './api.js';
import { mergeResolvedReferenceAsset } from './media-canvas-viewport-render.js';
function setDetailVideoVuUnavailable(controls){
    if(!controls) return;
    controls.querySelectorAll('[data-detail-video-vu-fill]').forEach(fill=>{fill.style.width='0%';});
    controls.querySelectorAll('[data-detail-video-vu-value]').forEach(value=>{
        const reading=value.childNodes?.[0];
        if(reading?.nodeType===3) reading.textContent='-'; else value.textContent='-';
        const unit=value.querySelector('[data-detail-video-vu-unit]');
        if(unit){unit.textContent='';unit.setAttribute('hidden','');}
    });
    const meter=controls.querySelector('[data-detail-video-vu]');
    meter?.setAttribute('aria-label','音频电平：左声道 -，右声道 -');
    if(meter) meter.title='实时音频电平：-';
}

function detailVideoVuRms(analyser,samples){
    analyser.getFloatTimeDomainData(samples);
    let sum=0;
    for(let index=0;index<samples.length;index++) sum+=samples[index]*samples[index];
    return Math.sqrt(sum/Math.max(1,samples.length));
}

function setDetailVideoVuLevel(controls,channel,amplitude){
    const dbfs=amplitude>0 ? Math.max(-60,20*Math.log10(amplitude)) : Number.NEGATIVE_INFINITY;
    const label=Number.isFinite(dbfs) ? `${Math.round(dbfs)} dB` : '-∞';
    const percent=Number.isFinite(dbfs) ? Math.max(0,Math.min(100,(dbfs+60)/60*100)) : 0;
    const value=controls.querySelector(`[data-detail-video-vu-value="${channel}"]`);
    const fill=controls.querySelector(`[data-detail-video-vu-fill="${channel}"]`);
    if(value){
        const reading=value.childNodes?.[0];
        const numberLabel=Number.isFinite(dbfs) ? String(Math.round(dbfs)) : '-∞';
        if(reading?.nodeType===3) reading.textContent=numberLabel; else value.textContent=label;
        const unit=value.querySelector('[data-detail-video-vu-unit]');
        if(unit){
            unit.textContent=Number.isFinite(dbfs) ? ' dB' : '';
            unit.toggleAttribute('hidden',!Number.isFinite(dbfs));
        }
    }
    if(fill) fill.style.width=`${percent}%`;
    return label;
}

function detailVideoVuControls(video,videoId,fallback){
    if(videoId){
        const escaped=CSS.escape(videoId);
        return document.querySelector(`.asset-detail-viewer [data-detail-video-controls][data-detail-video-for="${escaped}"]`) || fallback;
    }
    return fallback;
}

function stopDetailVideoVuMeter(video,controls=null){
    const graph=video && detailVideoAudioGraphs.get(video);
    if(graph?.running){
        graph.running=false;
        if(graph.frameHandle !== null){
            if(graph.frameKind==='raf') globalThis.cancelAnimationFrame?.(graph.frameHandle);
            else clearTimeout(graph.frameHandle);
        }
        graph.frameHandle=null;
    }
    setDetailVideoVuUnavailable(controls);
}

function startDetailVideoVuMeter(video,controls){
    if(!video || !controls) return;
    const graph=detailVideoAudioGraph(video);
    if(!graph?.available || video.muted || Number(video.volume ?? 1)<=0){
        setDetailVideoVuUnavailable(controls);
        return;
    }
    try {
        const resumed=graph.context.state==='suspended' ? graph.context.resume?.() : null;
        resumed?.catch?.(()=>{});
    } catch(_) {}
    if(graph.running) return;
    graph.running=true;
    const videoId=String(video.closest?.('[data-detail-media-canvas-node]')?.dataset?.detailMediaCanvasNode || controls.dataset.detailVideoFor || '');
    const tick=()=>{
        graph.frameHandle=null;
        if(!graph.running || video.paused || video.ended || video.error || video.muted || Number(video.volume ?? 1)<=0){
            stopDetailVideoVuMeter(video,detailVideoVuControls(video,videoId,controls));
            return;
        }
        const activeControls=detailVideoVuControls(video,videoId,controls);
        if(!activeControls || activeControls.isConnected===false){
            stopDetailVideoVuMeter(video,activeControls);
            return;
        }
        const leftLabel=setDetailVideoVuLevel(activeControls,'left',detailVideoVuRms(graph.left,graph.leftSamples));
        const rightLabel=setDetailVideoVuLevel(activeControls,'right',detailVideoVuRms(graph.right,graph.rightSamples));
        const meter=activeControls.querySelector('[data-detail-video-vu]');
        meter?.setAttribute('aria-label',`音频电平：左声道 ${leftLabel}，右声道 ${rightLabel}`);
        if(meter) meter.title=`实时音频电平：L ${leftLabel} / R ${rightLabel}`;
        graph.frameKind='timeout';
        graph.frameHandle=setTimeout(tick,50);
    };
    tick();
}

function setDetailVideoRatePreset(rate,videoId=''){
    const preset=Number(rate);
    if(![.5,1,1.5,2].includes(preset)) return false;
    const state=detailViewerVideoState(videoId);
    state.rate=preset;
    const video=detailViewerVideo(videoId);
    if(video){ video.playbackRate=preset; syncDetailVideoControls(video); }
    setStatus(`播放速度 ${preset.toFixed(1)}×`);
    return true;
}

function seekDetailVideoTimeline(videoId='',destination='start'){
    const video=detailViewerVideo(videoId);
    if(!video) return false;
    const state=detailViewerVideoState(videoId);
    const item=detailViewerVideoItem(videoId);
    const duration=Math.max(0,Number(video.duration || item.duration || item.metadata?.duration || 0));
    const inPoint=detailVideoPoint(state.inPoint);
    const outPoint=detailVideoPoint(state.outPoint);
    const target=destination==='in' ? (inPoint ?? 0)
        : destination==='out' ? (outPoint ?? duration)
            : destination==='end' ? duration
                : destination==='stop' ? (inPoint ?? 0) : 0;
    if(destination==='end' && !(duration > 0)) return false;
    if(destination==='out' && outPoint===null && !(duration > 0)) return false;
    if(destination==='stop') video.pause?.();
    try { video.currentTime=Math.max(0,Math.min(duration || target,target)); }
    catch(err){ setStatus(err?.message || '无法跳转到该时间'); return false; }
    syncDetailVideoControls(video);
    return true;
}

function videoDescriptionParts(segment={}){
    const summary = typeof segment.summary === 'string' ? segment.summary.trim() : '';
    const tags = Array.isArray(segment.tags) ? segment.tags.filter(tag => typeof tag === 'string' && tag.trim()).map(tag => tag.trim()) : [];
    return {summary, tags, text:[summary, tags.length ? `标签：${tags.join('、')}` : ''].filter(Boolean).join('\n')};
}

function renderVideoDescriptionList(overlay, assetId, asset){
    const metadata = asset?.metadata && typeof asset.metadata === 'object' ? asset.metadata : {};
    const segments = Array.isArray(metadata.video_segments) ? metadata.video_segments : [];
    const panel = overlay.querySelector('.asset-video-segments-panel');
    if(!segments.length || !panel) return;
    panel.dataset.vlmVideoDescriptionList = '';
    panel.dataset.assetId = assetId;
    panel.querySelectorAll('[data-video-description-cell]').forEach(cell => {
        const index = Number(cell.dataset.videoDescriptionCell);
        const segment = segments[index];
        if(!segment || typeof segment !== 'object') return;
        const parts = videoDescriptionParts(segment);
        const content = document.createElement('div');
        content.className = 'asset-video-description-copy';
        const summary = document.createElement('small');
        summary.textContent = parts.summary || '暂无画面摘要';
        summary.className = 'asset-video-description-summary';
        const tags = document.createElement('small');
        tags.textContent = parts.tags.length ? `标签：${parts.tags.join(' · ')}` : '';
        tags.className = 'asset-video-description-tags';
        content.append(summary, tags);
        const copyButton = document.createElement('button');
        copyButton.type = 'button';
        copyButton.className = 'hw-btn';
        copyButton.textContent = '复制';
        copyButton.title = '复制此镜头摘要与标签';
        copyButton.setAttribute('aria-label', `复制第 ${index + 1} 段镜头摘要与标签`);
        copyButton.dataset.videoDescriptionCopy = '';
        copyButton.dataset.videoDescriptionText = parts.text;
        copyButton.disabled = !parts.text;
        cell.classList.toggle('is-empty', !parts.summary && !parts.tags.length);
        cell.replaceChildren(content, copyButton);
    });
    hydrateVideoDescriptionTimeline(overlay, asset, segments);
}

function hydrateVideoDescriptionTimeline(overlay, asset, segments){
    const videoId=String(asset?.id || '');
    const controls=String(overlay?.dataset?.detailVideoFor || '')===videoId
        ? overlay
        : (typeof overlay?.querySelectorAll==='function'
            ? [...overlay.querySelectorAll('[data-detail-video-controls]')].find(element=>String(element.dataset.detailVideoFor || '')===videoId)
            : null);
    // 兼容旧的单卡测试夹具；真实播放器始终按 videoId 选中目标卡片。
    const target=controls || (typeof overlay?.querySelectorAll!=='function' ? overlay : null);
    if(!target) return;
    const progress = target.querySelector('[data-detail-video-progress]');
    const track = progress?.closest('.asset-detail-video-progress-wrap');
    const axisLookup = typeof track?.querySelector === 'function';
    const axis = axisLookup ? track.querySelector('[data-detail-video-scene-slice-axis]') : track;
    if(!track || !axis) return;
    const axisToggle=target.querySelector('[data-detail-video-action="toggle-scene-slice-axis"]');
    axis.querySelectorAll('[data-video-description-marker]').forEach(marker => marker.remove());
    const metadata = asset?.metadata && typeof asset.metadata === 'object' ? asset.metadata : {};
    const duration = Number(progress.max) || Number(asset?.duration) || Number(metadata.video_metadata?.duration) || 0;
    if(typeof axis.setAttribute === 'function') axis.setAttribute('hidden','');
    if(!Number.isFinite(duration) || duration <= 0) return;
    progress.dataset.videoDescriptionDuration = String(duration);
    const markerVideoId = String(target.dataset?.detailVideoFor || axis.dataset?.detailVideoFor || videoId);
    segments.forEach((segment, index) => {
        const start = Number(segment?.start_sec);
        if(!Number.isFinite(start) || start < 0 || start > duration) return;
        const parts = videoDescriptionParts(segment);
        const marker = document.createElement('button');
        marker.type = 'button';
        marker.className = 'asset-detail-video-scene-slice-dot';
        marker.dataset.videoDescriptionMarker = '';
        marker.dataset.videoDescriptionSeek = String(start);
        marker.dataset.detailVideoFor = markerVideoId;
        marker.title = [`镜头 ${formatDetailVideoTime(start)}`, parts.summary, parts.tags.length ? `标签：${parts.tags.join('、')}` : ''].filter(Boolean).join('\n');
        marker.setAttribute('aria-label', `跳至第 ${index + 1} 段镜头：${parts.summary || parts.tags.join('、') || formatDetailVideoTime(start)}`);
        marker.setAttribute('aria-pressed','false');
        marker.style.left = `${Math.max(0, Math.min(100, start / duration * 100))}%`;
        axis.appendChild(marker);
    });
    const hasMarkers=axis.querySelectorAll('[data-video-description-marker]').length>0;
    const preferenceVisible=typeof detailVideoSceneSliceAxisPreference==='function'
        ? detailVideoSceneSliceAxisPreference()
        : (!axisToggle || axisToggle.getAttribute('aria-expanded')==='true');
    const showMarkers=hasMarkers && preferenceVisible;
    if(axisLookup && showMarkers) axis.removeAttribute('hidden');
    else if(axisLookup) axis.setAttribute('hidden','');
    if(axisToggle){ axisToggle.disabled=!hasMarkers; axisToggle.setAttribute('aria-expanded',String(showMarkers)); axisToggle.classList?.toggle('is-active',showMarkers); }
}

async function hydrateVideoDescriptions(overlay, item){
    const assetId = String(detailMediaCanvasPersistId(item, detailViewerState.source) || item?.id || '').trim();
    if(!assetId) return;
    const panel = overlay.querySelector('.asset-video-storyboard-panel');
    const scenePanel = overlay.querySelector('.asset-video-segments-panel');
    const actionHost = scenePanel?.querySelector('[data-video-description-action]') || panel?.parentElement;
    let button = actionHost?.querySelector('[data-video-description-run]');
    if(actionHost && !button){
        button = document.createElement('button');
        button.type = 'button';
        button.className = 'hw-btn hw-btn-gold hw-btn-sm';
        button.textContent = '生成画面描述';
        button.dataset.videoDescriptionRun = assetId;
        button.title = '使用已配置的视觉模型生成此视频各镜头的摘要与标签';
        button.setAttribute('aria-label', '生成画面描述');
        button.dataset.videoDescriptionConfigured = 'pending';
        actionHost.appendChild(button);
    }
    if(button?.dataset.videoDescriptionConfigured === 'pending'){
        button.disabled = true;
        try{
            const response = await apiClient.fetch('/api/asset-registry/video-descriptions/settings', {credentials:'same-origin', headers:{Accept:'application/json'}});
            const settings = await apiJsonResponse(response);
            if(button.isConnected){
                button.dataset.videoDescriptionConfigured = settings?.configured === true ? 'true' : 'false';
                button.disabled = false;
                if(button.dataset.videoDescriptionConfigured !== 'true') button.title = '未配置视觉模型；点击后可前往「设置 → 智能检索与媒体分析」';
            }
        }catch(_error){
            if(button.isConnected){
                button.dataset.videoDescriptionConfigured = 'unknown';
                button.disabled = false;
                button.title = '无法读取视觉模型配置；点击后可前往设置检查';
            }
        }
    }
    if(overlay.isConnected) renderVideoDescriptionList(overlay, assetId, item);
}

async function hydrateDetailVideoSegmentsPopover(scope, panel){
    const assetId = String(panel?.dataset.assetId || panel?.querySelector('[data-video-asset-id]')?.dataset.videoAssetId || '').trim();
    if(!assetId || !panel?.isConnected) return;
    try{
        const data = await apiJsonResponse(assetManagerApi.getRegistryAsset(assetId));
        const item = normalizeRegistryAsset(data.asset || {});
        if(item.id && panel.isConnected) await hydrateVideoDescriptions(scope, item);
    }catch(_error){
        // 即使详情刷新失败，浮窗里的生成按钮仍可按点击时读取的设置给出指引。
    }
}

async function pollVideoDescriptionJob(pollHint){
    const rawUrl = String(pollHint?.url || '');
    const url = new URL(rawUrl, window.location.origin);
    const pathParts = url.pathname.split('/').filter(Boolean);
    const jobId = decodeURIComponent(pathParts.at(-1) || '');
    if(url.origin !== window.location.origin || pathParts[0] !== 'api' || pathParts[1] !== 'asset-registry' || !/^job_index_\d{8}$/.test(jobId)) throw new Error('任务状态地址无效');
    const interval = Math.max(1000, Number(pollHint?.interval_ms) || 1000);
    const deadline = Date.now() + 5 * 60 * 1000;
    while(Date.now() < deadline){
        await new Promise(resolve => window.setTimeout(resolve, interval));
        const response = await assetManagerApi.getWorkspaceJob(jobId);
        const payload = await apiJsonResponse(response);
        const job = payload?.job || payload;
        if(['succeeded','failed','cancelled','interrupted'].includes(String(job?.status || ''))) return job;
    }
    throw new Error('任务仍在后台运行，可在任务中心查看进度');
}

async function startVideoDescriptionJob(button){
    const assetId = String(button?.dataset?.videoDescriptionRun || '');
    if(!assetId || button.disabled) return;
    if(button.dataset.videoDescriptionConfigured === 'pending'){
        button.disabled = true;
        try{
            const response = await apiClient.fetch('/api/asset-registry/video-descriptions/settings', {credentials:'same-origin', headers:{Accept:'application/json'}});
            const settings = await apiJsonResponse(response);
            button.dataset.videoDescriptionConfigured = settings?.configured === true ? 'true' : 'false';
        }catch(_error){ button.dataset.videoDescriptionConfigured = 'unknown'; }
        finally{ if(button.isConnected) button.disabled = false; }
    }
    if(button.dataset.videoDescriptionConfigured !== 'true'){
        const message = button.dataset.videoDescriptionConfigured === 'false'
            ? '尚未配置可用的视觉模型。是否前往「设置 → 智能检索与媒体分析」？'
            : '暂时无法读取视觉模型配置。是否前往「设置 → 智能检索与媒体分析」检查？';
        if(window.confirm(message)){
            const settingsUrl = '/static/pages/settings.html?section=smart-search';
            try{
                if(window.top && window.top !== window){ window.top.location.href = settingsUrl; return; }
            }catch(_error){}
            window.location.href = settingsUrl;
        }
        return;
    }
    button.disabled = true;
    setStatus('正在提交单视频镜头描述任务');
    try{
        const key = globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(16).slice(2)}`;
        const response = await apiClient.fetch('/api/asset-registry/video-descriptions/jobs', {
            method:'POST', credentials:'same-origin',
            headers:{'Content-Type':'application/json', Accept:'application/json', 'Idempotency-Key':`video-description:${assetId}:${key}`},
            body:JSON.stringify({asset_id:assetId}),
        });
        const accepted = await apiJsonResponse(response);
        const job = await pollVideoDescriptionJob(accepted?.poll_hint);
        if(job.status === 'succeeded') setStatus(`镜头描述已完成：${Number(job.result?.generated || 0)} 段已更新`);
        else setStatus(`镜头描述任务${job.status === 'cancelled' ? '已取消' : '未完成'}：${Number(job.error_count || job.result?.failed || 0)} 段失败`);
        const currentItem = () => detailViewerVideoItem() || detailViewerState.items?.[detailViewerState.index] || detailViewerItem(detailViewerState.source, detailViewerState.id);
        const isCurrent = () => detailViewerState.open && String(detailMediaCanvasPersistId(currentItem(), detailViewerState.source) || currentItem()?.id || '') === assetId;
        if(isCurrent()){
            try{
                const viewerAtRequest = detailViewerState;
                const overlayAtRequest = document.querySelector('.asset-detail-viewer');
                const data = await apiJsonResponse(assetManagerApi.getRegistryAsset(assetId));
                const refreshedItem = normalizeRegistryAsset(data.asset || {});
                if(!refreshedItem.id) throw new Error('资产详情缺失');
                if(detailViewerState !== viewerAtRequest || !isCurrent() || document.querySelector('.asset-detail-viewer') !== overlayAtRequest) return;
                mergeRegistryAssetUpdate(refreshedItem);
                const updateItem = item => {
                    if(detailMediaCanvasPersistId(item, detailViewerState.source) !== assetId) return item;
                    if(detailViewerState.source === 'registry') return {...item, ...refreshedItem};
                    mergeResolvedReferenceAsset(item, refreshedItem);
                    return item;
                };
                detailViewerState.items = (detailViewerState.items || []).map(updateItem);
                detailViewerState.mediaCanvasItems = (detailViewerState.mediaCanvasItems || []).map(updateItem);
                if(overlayAtRequest) renderVideoDescriptionList(overlayAtRequest, assetId, refreshedItem);
            }catch(_refreshError){
                if(isCurrent()) setStatus('任务已结束，但当前素材详情刷新失败；重新打开详情可读取最新摘要');
            }
        }
    }catch(error){
        setStatus(error?.message || '镜头描述任务提交失败');
    }finally{
        if(button.isConnected) button.disabled = false;
    }
}

async function copyVideoDescription(button){
    const text = String(button?.dataset?.videoDescriptionText || '');
    if(!text) return;
    try{
        if(navigator.clipboard?.writeText) await navigator.clipboard.writeText(text);
        else {
            const field = document.createElement('textarea');
            field.value = text;
            field.style.position = 'fixed';
            field.style.opacity = '0';
            document.body.appendChild(field);
            field.select();
            const copied = document.execCommand('copy');
            field.remove();
            if(!copied) throw new Error('复制失败');
        }
        setStatus('已复制镜头摘要与标签');
    }catch(_error){
        setStatus('复制失败，请检查浏览器剪贴板权限');
    }
}

function selectVideoDescriptionMarker(marker){
    const axis=marker?.closest?.('[data-detail-video-scene-slice-axis]');
    const markers=axis?.querySelectorAll?.('[data-video-description-marker]');
    if(!markers) return;
    markers.forEach(candidate=>{
        const selected=candidate===marker;
        candidate.classList?.toggle('is-selected',selected);
        candidate.setAttribute?.('aria-pressed',String(selected));
    });
}

function seekVideoDescriptionMarker(marker){
    const seconds = Number(marker?.dataset?.videoDescriptionSeek);
    const video = marker?.closest('[data-detail-video-player-card]')?.querySelector('video.asset-detail-player');
    if(!video || !Number.isFinite(seconds) || seconds < 0) return;
    selectVideoDescriptionMarker(marker);
    const seek = () => { try{ video.currentTime = seconds; }catch(_error){} };
    if(video.readyState >= 1) seek();
    else video.addEventListener('loadedmetadata', seek, {once:true});
}

function closeDetailVideoSegmentsPopover(panel){
    if(!panel) return;
    panel.hidden = true;
    panel.classList.remove('is-open');
    panel.setAttribute('aria-hidden','true');
    const toggle = panel.closest?.('.asset-video-detail')?.querySelector?.('[data-video-segments-toggle]');
    toggle?.setAttribute('aria-expanded','false');
}

function closeOpenDetailVideoSegmentsPopovers(){
    document.querySelectorAll('.asset-video-segments-panel.is-open').forEach(closeDetailVideoSegmentsPopover);
}

function positionDetailVideoSegmentsPopover(toggle,panel,scope){
    const rect = toggle.getBoundingClientRect();
    const detailRect = scope?.getBoundingClientRect?.() || rect;
    const viewportWidth = Number(window.innerWidth) || document.documentElement?.clientWidth || 0;
    const viewportHeight = Number(window.innerHeight) || document.documentElement?.clientHeight || 0;
    const desiredWidth = Number(detailRect.width) || Math.max(0, Number(detailRect.right) - Number(detailRect.left)) || 280;
    const width = Math.min(desiredWidth, Math.max(0, viewportWidth - 16));
    const left = Math.max(8, Math.min(Number(detailRect.left) || 0, viewportWidth - width - 8));
    const below = Math.max(0, viewportHeight - rect.bottom - 8);
    const above = Math.max(0, rect.top - 8);
    const openBelow = below >= above;
    const availableHeight = Math.min(360, Math.max(0, viewportHeight - 16), openBelow ? below : above);
    panel.style.width = Math.round(width) + 'px';
    panel.style.left = Math.round(left) + 'px';
    panel.style.maxHeight = Math.round(availableHeight) + 'px';
    if(openBelow){
        panel.style.top = Math.round(rect.bottom + 6) + 'px';
        panel.style.bottom = 'auto';
    }else{
        panel.style.top = 'auto';
        panel.style.bottom = Math.round(viewportHeight - rect.top + 6) + 'px';
    }
}

function setDetailVideoSegmentsPopoverOpen(scope,open){
    const panel = scope?.querySelector?.('.asset-video-segments-panel');
    const toggle = scope?.querySelector?.('[data-video-segments-toggle]');
    if(!panel || !toggle) return false;
    if(!open){
        closeDetailVideoSegmentsPopover(panel);
        return true;
    }
    document.querySelectorAll('.asset-video-segments-panel.is-open').forEach(other => {
        if(other !== panel) closeDetailVideoSegmentsPopover(other);
    });
    // 用实例回调关闭浮窗；data-floating-close 标在容器上会截获内部所有点击。
    window.FloatingDismissal?.register(panel, {close:() => closeDetailVideoSegmentsPopover(panel), trigger:toggle});
    panel.hidden = false;
    panel.classList.add('is-open');
    panel.setAttribute('aria-hidden','false');
    toggle.setAttribute('aria-expanded','true');
    positionDetailVideoSegmentsPopover(toggle,panel,scope);
    void hydrateDetailVideoSegmentsPopover(scope,panel);
    return true;
}

function handleDetailVideoSegmentsPopoverClick(event){
    const target = event.target;
    const toggle = target?.closest?.('[data-video-segments-toggle]');
    if(toggle){
        event.preventDefault();
        const scope = toggle.closest?.('.asset-video-detail');
        const panel = scope?.querySelector?.('.asset-video-segments-panel');
        setDetailVideoSegmentsPopoverOpen(scope, !panel?.classList?.contains('is-open'));
        return true;
    }
    if(!target?.closest?.('.asset-video-segments-panel')) closeOpenDetailVideoSegmentsPopovers();
    return false;
}

function markCurrentDetailVideoSegment(button){
    const panel = button?.closest?.('.asset-video-segments-panel');
    if(!panel) return;
    panel.querySelectorAll('.asset-video-segment-chip[aria-current="location"]').forEach(current => {
        current.classList.remove('is-current');
        current.removeAttribute('aria-current');
    });
    button.classList.add('is-current');
    button.setAttribute('aria-current','location');
}

export { setDetailVideoVuUnavailable, detailVideoVuRms, setDetailVideoVuLevel, detailVideoVuControls, stopDetailVideoVuMeter, startDetailVideoVuMeter, setDetailVideoRatePreset, seekDetailVideoTimeline, videoDescriptionParts, renderVideoDescriptionList, hydrateVideoDescriptionTimeline, hydrateVideoDescriptions, hydrateDetailVideoSegmentsPopover, pollVideoDescriptionJob, startVideoDescriptionJob, copyVideoDescription, selectVideoDescriptionMarker, seekVideoDescriptionMarker, closeDetailVideoSegmentsPopover, closeOpenDetailVideoSegmentsPopovers, positionDetailVideoSegmentsPopover, setDetailVideoSegmentsPopoverOpen, handleDetailVideoSegmentsPopoverClick, markCurrentDetailVideoSegment };
