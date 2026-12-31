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

import { previewState, videoStoryboardGenerationRequests, videoStoryboardNodeGenerations, videoStoryboardReadRequests } from './preview-state.js';
import { ensureDetailVideoAssetId } from './preview-video.js';
import { hydrateDetailRegistryAsset, syncActiveDetailMediaFromDom } from './preview-inspector-actions.js';
import { markAssetFloatingSurface } from './preview-lightbox.js';
import { VIDEO_STORYBOARD_IMAGE_STYLE, VIDEO_STORYBOARD_LARGE_STYLE, apiJsonResponse, detailMediaCanvasItems, detailMediaCanvasPersistId, detailViewerState, detailViewerVideoItem, escapeAttr, escapeHtml, refreshIcons, refreshRegistryAssets, render, setStatus, setThumbnailCacheVersion, setThumbnailGeneratorState, thumbnailGeneratorState, videoStoryboardImageCache } from '../asset-manager.js';
import assetManagerApi from './api.js';
import { renderStorageSettingsModal } from './settings-directory-browser.js';
import { thumbnailGeneratorAssetIds } from './settings-thumbnails.js';
async function generateBoardVideoStoryboards(){
    const ids = thumbnailGeneratorAssetIds();
    if(!ids.length || thumbnailGeneratorState.generatingStoryboards) return;
    setThumbnailGeneratorState({...thumbnailGeneratorState, generatingStoryboards:true, error:''});
    renderStorageSettingsModal();
    setStatus(`正在生成 ${ids.length} 项视频九宫格…`);
    try {
        const data = await apiJsonResponse(assetManagerApi.generateThumbnailStoryboards({asset_ids:ids}));
        const taskId = data.job_id || data.task?.id || '';
        const job = taskId ? await apiJsonResponse(assetManagerApi.getThumbnailJob(taskId)) : {};
        const result = job.result || data.result || {};
        setThumbnailGeneratorState({...thumbnailGeneratorState, generatingStoryboards:false});
        videoStoryboardImageCache.clear();
        // 分镜缩略图已回写注册表元数据，需要重新拉取素材与能力开关才能看到九宫格。
        await refreshRegistryAssets(false);
        render();
        renderStorageSettingsModal();
        const failed = Number(result.failed || 0);
        setStatus(`九宫格已生成：新增 ${Number(result.generated || 0)} 项，复用 ${Number(result.cached || 0)} 项${failed ? `，失败 ${failed} 项（非视频或缺少本地文件）` : ''}`);
    } catch(err) {
        setThumbnailGeneratorState({...thumbnailGeneratorState, generatingStoryboards:false, error:err.message || '生成九宫格失败'});
        renderStorageSettingsModal();
        setStatus(thumbnailGeneratorState.error);
    }
}

async function deleteBoardVideoStoryboards(){
    const ids = thumbnailGeneratorAssetIds();
    if(!ids.length || thumbnailGeneratorState.deletingStoryboards) return;
    if(!window.confirm(`直接删除 ${ids.length} 项素材的九宫格缩略图？普通缩略图和视频转码缓存会保留。`)) return;
    setThumbnailGeneratorState({...thumbnailGeneratorState, deletingStoryboards:true, error:''});
    renderStorageSettingsModal();
    try {
        const data = await apiJsonResponse(assetManagerApi.deleteThumbnailStoryboards({asset_ids:ids}));
        // 【修复问题1】显式删除九宫格属于真实失效，保留会话级 bump（仅影响旧版 url 参数 URL）
        setThumbnailCacheVersion(Date.now());
        setThumbnailGeneratorState({...thumbnailGeneratorState, deletingStoryboards:false});
        videoStoryboardImageCache.clear();
        // 元数据里的片段缩略图已被清空，重新拉取注册表避免界面显示已删除的路径。
        await refreshRegistryAssets(false);
        render();
        renderStorageSettingsModal();
        setStatus(`已从受管缓存删除 ${Number(data.removed || 0)} 个九宫格缩略图，并清空 ${Number(data.metadata_cleared || 0)} 项素材的片段缩略图字段；可点击“生成九宫格”恢复`);
    } catch(err){
        setThumbnailGeneratorState({...thumbnailGeneratorState, deletingStoryboards:false, error:err.message || '删除九宫格缩略图失败'});
        renderStorageSettingsModal();
        setStatus(thumbnailGeneratorState.error);
    }
}

function videoStoryboardImageKey(assetId, version){
    return `${assetId || ''}@${version || ''}`;
}

function videoStoryboardImageUrl(outputName){
    return `/api/download-output?path=${encodeURIComponent(String(outputName || ''))}`;
}

function paintVideoStoryboardImage(node, data, style = VIDEO_STORYBOARD_IMAGE_STYLE){
    if(!node) return; if(node.dataset?.storyboardImage) return paintDetailVideoStoryboardPanelImage(node, data);
    const image = String(data?.image || '');
    if(!image){
        node.innerHTML = `<span class="asset-video-storyboard-placeholder"><i data-lucide="grid-3x3"></i><small>暂无九宫格</small></span>`;
        refreshIcons();
        return;
    }
    node.innerHTML = `<img src="${escapeAttr(videoStoryboardImageUrl(image))}" alt="视频九宫格" data-storyboard-grid loading="lazy" style="${style}">`;
    refreshIcons();
}

function hydrateVideoStoryboardImages(scope){
    syncActiveDetailMediaFromDom(scope?.closest?.('.asset-detail-viewer') || document.querySelector('.asset-detail-viewer'));
    const nodes = scope?.querySelectorAll ? [...scope.querySelectorAll('[data-storyboard-image]')] : [];
    return Promise.all(nodes.map(async node => {
        const assetId = node.dataset.storyboardImage || '';
        if(!assetId) return;
        const version = node.dataset.storyboardVersion || '';
        const key = videoStoryboardImageKey(assetId, version);
        const cached = videoStoryboardImageCache.get(key);
        if(cached){ paintVideoStoryboardImage(node, cached); return; }
        if(node.dataset.storyboardLoading === '1') return;
        node.dataset.storyboardLoading = '1';
        try{
            await hydrateVideoStoryboardImageNode(node);
            // The node helper owns the shared cache and guarded DOM update.
            // Keep hydration on the same path for detail and canvas surfaces.
        }catch(err){
            setVideoStoryboardPanelState(node, 'read-error', err?.message || '');
            // Keep the cover and let the user retry after unexpected helper errors.
        }finally{
            delete node.dataset.storyboardLoading;
        }
    }));
}

// 放大层外框贴合图片：按视口可用高度/宽度等比缩放，外框 = 图片 + 四周 10px 内边距 + 边框。
function fitDetailVideoStoryboardOverlay(overlay){
    const section = overlay?.querySelector('[role="dialog"]');
    const slot = overlay?.querySelector('[data-video-storyboard-large]');
    const image = slot?.querySelector('img');
    if(!section || !slot || !image) return;
    const naturalWidth = Number(image.naturalWidth) || 0;
    const naturalHeight = Number(image.naturalHeight) || 0;
    if(!naturalWidth || !naturalHeight) return;
    const overlayStyle = getComputedStyle(overlay);
    const sectionStyle = getComputedStyle(section);
    const slotStyle = getComputedStyle(slot);
    const px = value => Number.parseFloat(value) || 0;
    const borderX = px(sectionStyle.borderLeftWidth) + px(sectionStyle.borderRightWidth);
    const borderY = px(sectionStyle.borderTopWidth) + px(sectionStyle.borderBottomWidth);
    const slotPadX = px(slotStyle.paddingLeft) + px(slotStyle.paddingRight);
    const slotPadY = px(slotStyle.paddingTop) + px(slotStyle.paddingBottom);
    const frameX = px(overlayStyle.paddingLeft) + px(overlayStyle.paddingRight) + borderX + slotPadX;
    const frameY = px(overlayStyle.paddingTop) + px(overlayStyle.paddingBottom) + borderY + slotPadY + (section.querySelector('header')?.getBoundingClientRect().height || 0);
    const availableWidth = Math.max(160, window.innerWidth - frameX);
    const availableHeight = Math.max(120, window.innerHeight - frameY);
    const scale = Math.min(1, availableWidth / naturalWidth, availableHeight / naturalHeight);
    const width = Math.max(1, Math.round(naturalWidth * scale));
    const height = Math.max(1, Math.round(naturalHeight * scale));
    image.style.width = `${width}px`;
    image.style.height = `${height}px`;
    image.style.maxWidth = 'none';
    image.style.maxHeight = 'none';
    section.style.boxSizing = 'border-box';
    section.style.width = `${width + slotPadX + borderX}px`;
}

function unbindDetailVideoStoryboardFit(){
    if(!previewState.detailVideoStoryboardFitHandler) return;
    window.removeEventListener('resize', previewState.detailVideoStoryboardFitHandler);
    previewState.detailVideoStoryboardFitHandler = null;
}

function bindDetailVideoStoryboardFit(overlay, target){
    unbindDetailVideoStoryboardFit();
    const fit = () => fitDetailVideoStoryboardOverlay(overlay);
    previewState.detailVideoStoryboardFitHandler = fit;
    window.addEventListener('resize', fit);
    const image = target?.querySelector('img');
    if(!image) return;
    if(image.complete) fit();
    else image.addEventListener('load', fit, {once:true});
}

function closeDetailVideoStoryboard(){
    unbindDetailVideoStoryboardFit();
    document.querySelector('[data-video-storyboard-overlay]')?.remove();
    detailViewerState.videoStoryboardExpandedId = '';
}

async function openDetailVideoStoryboard(button){
    const assetId = String(button?.dataset?.detailVideoStoryboardOpen || '');
    if(!assetId) return;
    closeDetailVideoStoryboard();
    const overlay = document.createElement('div');
    overlay.className = 'asset-video-storyboard-overlay';
    overlay.dataset.videoStoryboardOverlay = ''; overlay.dataset.videoStoryboardAssetId = assetId;
    overlay.innerHTML = `<section data-floating-content role="dialog" aria-modal="true" aria-label="视频九宫格预览"><button type="button" data-video-storyboard-close aria-label="关闭九宫格预览"><i data-lucide="x"></i></button><div class="asset-video-storyboard-slot is-large" data-video-storyboard-large><span class="asset-video-storyboard-placeholder">正在读取九宫格…</span></div></section>`;
    document.body.appendChild(overlay);
    markAssetFloatingSurface(overlay, {surface:'asset-video-storyboard', content:'[role="dialog"], [data-video-storyboard-context-menu]', close:closeDetailVideoStoryboard});
    detailViewerState.videoStoryboardExpandedId = assetId;
    refreshIcons();
    requestAnimationFrame(() => overlay.querySelector('[data-video-storyboard-close]')?.focus());
    const target = overlay.querySelector('[data-video-storyboard-large]');
    const version = String(button?.dataset?.storyboardVersion || '');
    const key = videoStoryboardImageKey(assetId, version);
    const cached = videoStoryboardImageCache.get(key);
    if(cached?.image){ paintVideoStoryboardImage(target, cached, VIDEO_STORYBOARD_LARGE_STYLE); bindDetailVideoStoryboardFit(overlay, target); return; }
    try{
        const data = await apiJsonResponse(assetManagerApi.getRegistryVideoStoryboard(assetId, '', {cachedOnly:true}));
        videoStoryboardImageCache.set(key, data || {});
        paintVideoStoryboardImage(target, data, VIDEO_STORYBOARD_LARGE_STYLE);
        bindDetailVideoStoryboardFit(overlay, target);
    }catch(err){
        if(target) target.innerHTML = `<span class="asset-video-storyboard-placeholder is-error">九宫格读取失败：${escapeHtml(err?.message || '未知错误')}</span>`;
    }
}

function toggleDetailVideoTranscript(controls,button,videoId){
    const panel=controls?.querySelector?.('[data-detail-transcript-popover]');
    if(!panel || typeof detailTranscriptEntries !== 'function' || !detailTranscriptEntries(detailViewerVideoItem(videoId)).length) return;
    const open=panel.hasAttribute('hidden');
    if(open) panel.removeAttribute('hidden'); else panel.setAttribute('hidden','');
    button.setAttribute('aria-expanded',String(open));
    button.title=open ? '收起台词' : '展开台词';
}

function detailTranscriptEntries(item={}){
    const scenes = item?.metadata?.video_segments || item?.video_segments;
    if(!Array.isArray(scenes)) return [];
    return scenes.flatMap((scene,segmentIdx) => (Array.isArray(scene?.transcript) ? scene.transcript : [])
        .filter(line => line && Number.isFinite(Number(line.start_sec)) && Number.isFinite(Number(line.end_sec)) && String(line.text || '').trim())
        .map(line => ({segmentIdx,start:Number(line.start_sec),end:Number(line.end_sec),text:String(line.text).trim()})))
        .sort((a,b) => a.start-b.start);
}

function detailTranscriptTime(seconds){
    const total = Math.max(0,Math.floor(Number(seconds) || 0));
    return `${String(Math.floor(total/60)).padStart(2,'0')}:${String(total%60).padStart(2,'0')}`;
}

function detailTranscriptAt(item, seconds){
    const value = Number(seconds);
    return detailTranscriptEntries(item).find(line => value >= line.start && value < line.end) || null;
}

function refreshDetailTranscriptTimeline(id, assetId){
    const item = detailMediaCanvasItems().find(value => value.id === id || detailMediaCanvasPersistId(value) === assetId);
    if(!item) return;
    const transcriptId=String(item.id || item.asset_id || '');
    const hasTranscript=typeof detailTranscriptEntries==='function' && detailTranscriptEntries(item).length>0;
    document.querySelectorAll('[data-detail-transcript-popover]').forEach(panel=>{
        if(panel.dataset.detailTranscriptPopover !== transcriptId) return;
        panel.innerHTML=renderDetailVideoTranscriptTimeline(item,{showEmpty:false});
        if(!hasTranscript) panel.setAttribute('hidden','');
    });
    document.querySelectorAll('[data-detail-video-transcript-toggle]').forEach(button=>{
        if(button.dataset.detailVideoTranscriptToggle !== transcriptId) return;
        button.disabled=!hasTranscript;
        button.title=hasTranscript ? '展开台词' : '暂无已转写台词';
        if(!hasTranscript) button.setAttribute('aria-expanded','false');
    });
    document.querySelectorAll('[data-detail-transcript-timeline]').forEach(timeline => {
        if(timeline.closest?.('[data-detail-transcript-popover]')) return;
        if(timeline.dataset.detailTranscriptTimeline === transcriptId){
            timeline.outerHTML = renderDetailVideoTranscriptTimeline(item);
        }
    });
}

function renderDetailVideoTranscriptTimeline(item={}, {showEmpty=true}={}){
    queueMicrotask(refreshDetailAsrControls);
    const lines = detailTranscriptEntries(item);
    const assetId = String(item.id || item.asset_id || '');
    if(!lines.length) return showEmpty ? `<section class="asset-detail-transcript-timeline" data-detail-transcript-timeline="${escapeAttr(assetId)}" aria-label="视频分镜台词"><strong>[台词]</strong><span>尚无台词转写</span></section>` : '';
    return `<section class="asset-detail-transcript-timeline" data-detail-transcript-timeline="${escapeAttr(assetId)}" aria-label="视频分镜台词"><strong>[台词] 视频分镜台词</strong><div>${lines.map(line => `<div class="asset-detail-transcript-line"><button type="button" data-detail-transcript-seek="${line.start}" data-detail-transcript-video="${escapeAttr(assetId)}" title="跳转到 ${detailTranscriptTime(line.start)}">${detailTranscriptTime(line.start)}–${detailTranscriptTime(line.end)}　${escapeHtml(line.text)}</button><button type="button" data-detail-transcript-copy="${escapeAttr(line.text)}" aria-label="复制台词">复制</button></div>`).join('')}</div></section>`;
}

async function refreshDetailAsrControls(){
    const buttons = [...document.querySelectorAll('[data-detail-video-action="transcribe"]')];
    if(!buttons.length) return;
    try {
        previewState.detailAsrStatusPromise ||= apiClient.fetch('/api/asset-registry/asr/status',{credentials:'same-origin',headers:{Accept:'application/json'}})
            .then(async response => { const body = await response.json().catch(()=>({})); if(!response.ok) throw new Error(body?.detail?.message || '无法读取 ASR 状态'); return body; })
            .catch(error => { previewState.detailAsrStatusPromise = null; throw error; });
        const state = await previewState.detailAsrStatusPromise;
        buttons.forEach(button => {
            const ready = state?.enabled === true && state?.ready === true;
            button.disabled = !ready;
            button.title = ready ? '对当前视频提交异步台词转写' : (state?.message || (!state?.enabled ? '请先在设置中启用语音台词转写' : '本机 ASR 模型尚未就绪'));
        });
    } catch(error) {
        buttons.forEach(button => { button.disabled = true; button.title = error?.message || '无法读取本机 ASR 状态'; });
    }
}

async function submitDetailAsrJob(videoId=''){
    const item = detailViewerVideoItem(videoId);
    const assetId = await ensureDetailVideoAssetId(item);
    setStatus('正在提交视频台词转写任务…');
    const response = await apiClient.fetch('/api/asset-registry/asr/jobs',{
        method:'POST',credentials:'same-origin',
        headers:{'Content-Type':'application/json','Idempotency-Key':`asr:${assetId}:${globalThis.crypto?.randomUUID?.() || Date.now()}`},
        body:JSON.stringify({asset_id:assetId}),
    });
    const accepted = await response.json().catch(()=>({}));
    if(!response.ok) throw new Error(accepted?.detail?.message || '转写任务提交失败');
    const jobId = String(accepted?.job_id || '');
    if(!jobId) throw new Error('服务未返回转写任务编号');
    const deadline = Date.now()+120000;
    while(Date.now()<deadline){
        await new Promise(resolve=>setTimeout(resolve,500));
        const state = await apiJsonResponse(assetManagerApi.getWorkspaceJob(jobId));
        const job = state?.job || state;
        if(job.status==='succeeded'){
            setStatus(`台词转写完成：${Number(job?.result?.indexed_segments || 0)} 个镜头已写入检索索引`);
            previewState.detailAsrStatusPromise = null;
            if(detailViewerState.open) hydrateDetailRegistryAsset(item?.id || assetId).catch(()=>{});
            return job;
        }
        if(['failed','cancelled','interrupted'].includes(job.status)) throw new Error(`台词转写失败：${job.error_code || job.status}`);
    }
    setStatus('转写任务仍在后台运行，可稍后查看任务状态');
    return null;
}

function nextVideoStoryboardNodeGeneration(node){
    const generation = Number(videoStoryboardNodeGenerations.get(node) || 0) + 1;
    videoStoryboardNodeGenerations.set(node, generation);
    return generation;
}

function videoStoryboardNodeIsCurrent(node, assetId, version, generation){
    if(!node || node.dataset.storyboardImage !== assetId
        || node.dataset.storyboardVersion !== version
        || node.isConnected === false
        || videoStoryboardNodeGenerations.get(node) !== generation) return false;
    const owner = node.ownerDocument || document;
    const currentNodes = owner.querySelectorAll?.('[data-storyboard-image]');
    return !currentNodes || [...currentNodes].includes(node);
}

function videoStoryboardPanelNodes(assetId, version){
    return [...(document.querySelectorAll?.('[data-storyboard-image]') || [])]
        .filter(node => node.dataset.storyboardImage === assetId
            && node.dataset.storyboardVersion === version
            && node.isConnected !== false);
}

function setVideoStoryboardPanelState(node, state, message=''){
    if(!node) return;
    node.dataset.storyboardState = state;
    const cover = node.querySelector?.('[data-storyboard-cover]');
    const grid = node.querySelector?.('[data-storyboard-grid]');
    const status = node.querySelector?.('[data-storyboard-status]');
    const button = node.closest?.('[data-detail-video-storyboard-open]');
    const isReady = state === 'ready';
    if(cover) cover.hidden = isReady;
    if(grid){
        grid.hidden = !isReady;
        if(isReady) grid.removeAttribute('hidden');
        else grid.setAttribute('hidden', '');
    }
    const labels = {
        checking: ['正在读取视频九宫格', '正在读取九宫格…'],
        empty: ['点击生成视频九宫格', ''],
        ready: ['放大查看九宫格', ''],
        generating: ['正在生成视频九宫格', '正在生成九宫格…'],
        'read-error': ['视频九宫格读取失败，点击重试', '九宫格读取失败，点击重试'],
        failed: ['视频九宫格生成失败，点击重试', `生成失败${message ? `：${message}` : ''}，点击封面重试`],
    };
    const [label, defaultMessage] = labels[state] || labels.empty;
    if(status){
        status.textContent = message || defaultMessage;
        status.hidden = isReady || !status.textContent;
        status.classList?.toggle('is-error', state === 'failed' || state === 'read-error');
    }
    if(button){
        button.setAttribute('aria-label', label);
        button.classList?.toggle('is-ready', isReady);
        button.classList?.toggle('is-error', state === 'failed' || state === 'read-error');
        if(state === 'checking' || state === 'generating') button.setAttribute('aria-busy', 'true');
        else button.removeAttribute('aria-busy');
        button.disabled = state === 'generating';
    }
}

function readCachedVideoStoryboard(assetId, version){
    const key = videoStoryboardImageKey(assetId, version);
    const cached = videoStoryboardImageCache.get(key);
    if(cached) return Promise.resolve(cached);
    const pending = videoStoryboardReadRequests.get(key);
    if(pending) return pending;
    let request;
    request = apiJsonResponse(assetManagerApi.getRegistryVideoStoryboard(
        assetId, '', {cachedOnly:true},
    )).then(data => {
        const result = data || {};
        videoStoryboardImageCache.set(key, result);
        return result;
    }).finally(() => {
        if(videoStoryboardReadRequests.get(key) === request) videoStoryboardReadRequests.delete(key);
    });
    videoStoryboardReadRequests.set(key, request);
    return request;
}

async function hydrateVideoStoryboardImageNode(node){
    const assetId = node?.dataset?.storyboardImage || '';
    if(!assetId) return null;
    const version = node.dataset.storyboardVersion || '';
    const generation = nextVideoStoryboardNodeGeneration(node);
    if(videoStoryboardGenerationRequests.has(assetId)){
        setVideoStoryboardPanelState(node, 'generating');
        return null;
    }
    const cached = videoStoryboardImageCache.get(videoStoryboardImageKey(assetId, version));
    if(cached){
        if(videoStoryboardNodeIsCurrent(node, assetId, version, generation)) paintVideoStoryboardImage(node, cached);
        return cached;
    }
    setVideoStoryboardPanelState(node, 'checking');
    try{
        const data = await readCachedVideoStoryboard(assetId, version);
        if(videoStoryboardNodeIsCurrent(node, assetId, version, generation)) paintVideoStoryboardImage(node, data);
        return data;
    }catch(err){
        if(videoStoryboardNodeIsCurrent(node, assetId, version, generation)){
            setVideoStoryboardPanelState(node, 'read-error', err?.message || '九宫格读取失败');
        }
        return null;
    }
}

function paintDetailVideoStoryboardPanelImage(node, data){
    const image = String(data?.image || '');
    if(image){
        const grid = node.querySelector?.('[data-storyboard-grid]');
        if(grid) grid.setAttribute('src', videoStoryboardImageUrl(image));
        setVideoStoryboardPanelState(node, 'ready');
    } else {
        setVideoStoryboardPanelState(node, 'empty');
    }
}

function updateVideoStoryboardPanels(assetId, version, state, message='', data=null){
    videoStoryboardPanelNodes(assetId, version).forEach(node => {
        const generation = nextVideoStoryboardNodeGeneration(node);
        if(!videoStoryboardNodeIsCurrent(node, assetId, version, generation)) return;
        if(data) paintVideoStoryboardImage(node, data);
        else setVideoStoryboardPanelState(node, state, message);
    });
}

function videoStoryboardResultOutput(job, submission){
    const task = job?.task || job || {};
    const result = task.result || job?.result || submission?.result || {};
    const item = (result.items || []).find(value => String(value.asset_id || '') === String(submission?.asset_id || ''))
        || (result.items || [])[0];
    if(item?.status === 'failed') throw new Error(item.error?.message || '九宫格生成失败');
    return String(item?.output || result.output || '');
}

async function submitAndPollVideoStoryboard(assetId, signal, deadline){
    const submitted = await apiJsonResponse(assetManagerApi.generateThumbnailStoryboards(
        {asset_ids:[assetId]}, {signal},
    ));
    const task = submitted?.task || {};
    const pollHint = String(submitted?.poll_hint || task.poll_hint || '');
    const hintedJobId = pollHint.match(/\/jobs\/([^/?#]+)/)?.[1] || '';
    const jobId = String(submitted?.job_id || task.job_id || task.id || hintedJobId || '');
    if(!jobId) throw new Error('生成任务未返回 job_id');
    while(Date.now() < deadline){
        const job = await apiJsonResponse(assetManagerApi.getThumbnailJob(jobId, {signal}));
        const record = job?.task || job || {};
        const state = String(record.status || record.state || '').toLowerCase();
        if(['succeeded','success','completed','complete','done'].includes(state)) return {job, submitted};
        if(['failed','error','cancelled','canceled'].includes(state)){
            throw new Error(record.message || record.error?.message || record.error || '九宫格生成失败');
        }
        await new Promise(resolve => window.setTimeout(resolve, Math.min(750, Math.max(0, deadline - Date.now()))));
    }
    throw new Error('九宫格生成超过 121 秒，请重试');
}

export { generateBoardVideoStoryboards, deleteBoardVideoStoryboards, videoStoryboardImageKey, videoStoryboardImageUrl, paintVideoStoryboardImage, hydrateVideoStoryboardImages, fitDetailVideoStoryboardOverlay, unbindDetailVideoStoryboardFit, bindDetailVideoStoryboardFit, closeDetailVideoStoryboard, openDetailVideoStoryboard, toggleDetailVideoTranscript, detailTranscriptEntries, detailTranscriptTime, detailTranscriptAt, refreshDetailTranscriptTimeline, renderDetailVideoTranscriptTimeline, refreshDetailAsrControls, submitDetailAsrJob, nextVideoStoryboardNodeGeneration, videoStoryboardNodeIsCurrent, videoStoryboardPanelNodes, setVideoStoryboardPanelState, readCachedVideoStoryboard, hydrateVideoStoryboardImageNode, paintDetailVideoStoryboardPanelImage, updateVideoStoryboardPanels, videoStoryboardResultOutput, submitAndPollVideoStoryboard };
