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

import { previewState, VIDEO_STORYBOARD_GENERATION_TIMEOUT_MS, videoStoryboardGenerationRequests } from './preview-state.js';
import { fetchDetailVideoBlob, requestDetailVideoFileDestination } from './preview-video.js';
import { hydrateVideoStoryboardImageNode, hydrateVideoStoryboardImages, openDetailVideoStoryboard, readCachedVideoStoryboard, submitAndPollVideoStoryboard, updateVideoStoryboardPanels, videoStoryboardImageKey, videoStoryboardResultOutput } from './preview-video-storyboard.js';
import { refreshIcons, setStatus, videoStoryboardImageCache } from '../asset-manager.js';

async function generateDetailVideoStoryboard(button){
    const assetId = String(button?.dataset?.detailVideoStoryboardOpen || '');
    const slot = button?.querySelector?.('[data-storyboard-image]');
    if(!assetId || !slot) return;
    const version = String(button.dataset.storyboardVersion || slot.dataset.storyboardVersion || '');
    const existing = videoStoryboardGenerationRequests.get(assetId);
    if(existing){
        updateVideoStoryboardPanels(assetId, version, 'generating');
        return existing.promise;
    }
    const token = ++previewState.videoStoryboardGenerationSequence;
    const key = videoStoryboardImageKey(assetId, version);
    videoStoryboardImageCache.delete(key);
    updateVideoStoryboardPanels(assetId, version, 'generating');
    const controller = new AbortController();
    const deadline = Date.now() + VIDEO_STORYBOARD_GENERATION_TIMEOUT_MS;
    let timeoutId = null;
    let generatedData = null;
    const operation = (async() => {
        const {job, submitted} = await submitAndPollVideoStoryboard(assetId, controller.signal, deadline);
        const task = job?.task || job || {};
        const output = videoStoryboardResultOutput(job, {...submitted, asset_id:assetId});
        const jobStatus = String(task.status || task.state || '').toLowerCase();
        const isFailedItem = (task.result?.items || job?.result?.items || []).some(item => (
            String(item.asset_id || '') === assetId && item.status === 'failed'
        ));
        if(isFailedItem) throw new Error('九宫格生成失败');
        let imageData = null;
        try { imageData = await readCachedVideoStoryboard(assetId, version); }
        catch(error){ if(!output) throw error; }
        if(!imageData?.image && output) imageData = {...(imageData || {}), image:output, image_status:'cached'};
        if(!imageData?.image) throw new Error(jobStatus ? '任务已结束，但未找到九宫格图片' : '未能读取生成后的九宫格');
        return imageData;
    })();
    const timeout = new Promise((_, reject) => {
        timeoutId = window.setTimeout(() => {
            controller.abort();
            reject(new Error('九宫格生成超过 121 秒，请重试'));
        }, VIDEO_STORYBOARD_GENERATION_TIMEOUT_MS);
    });
    const promise = Promise.race([operation, timeout]);
    const request = {token, promise};
    videoStoryboardGenerationRequests.set(assetId, request);
    try{
        const data = await promise;
        videoStoryboardImageCache.set(key, data);
        updateVideoStoryboardPanels(assetId, version, 'ready', '', data);
        generatedData = data;
    }catch(error){
        updateVideoStoryboardPanels(assetId, version, 'failed', error?.message || '九宫格生成失败');
        setStatus(error?.message || '九宫格生成失败');
    }finally{
        if(timeoutId !== null) window.clearTimeout(timeoutId);
        if(videoStoryboardGenerationRequests.get(assetId) === request){
            videoStoryboardGenerationRequests.delete(assetId);
            // 右栏可能在生成期间重绘成了新版本节点。释放 in-flight 锁后再只读回填，
            // 否则 hydrate 会因看到仍在生成而退出，节点将一直停留在“正在读取”。
            const otherVersions = [...(document.querySelectorAll?.('[data-storyboard-image]') || [])]
                .some(node => node.dataset.storyboardImage === assetId
                    && node.dataset.storyboardVersion !== version);
            if(otherVersions) void hydrateVideoStoryboardImages(document);
        }
    }
    if(generatedData && detailVideoStoryboardButtonIsCurrent(button, assetId)
        && String(button.dataset.storyboardVersion || slot.dataset.storyboardVersion || '') === version
        && slot.dataset.storyboardState === 'ready') await openDetailVideoStoryboard(button);
}

function detailVideoStoryboardButtonIsCurrent(button, assetId){
    if(!button || button.dataset.detailVideoStoryboardOpen !== assetId || button.isConnected === false) return false;
    const current = document.querySelectorAll?.('[data-detail-video-storyboard-open]');
    return !current || [...current].includes(button);
}

async function activateDetailVideoStoryboard(button){
    const assetId = String(button?.dataset?.detailVideoStoryboardOpen || '');
    const slot = button?.querySelector?.('[data-storyboard-image]');
    if(!assetId || !slot) return;
    let state = slot.dataset.storyboardState || 'checking';
    if(state === 'ready'){
        await openDetailVideoStoryboard(button);
        return;
    }
    if(state === 'checking' || state === 'read-error'){
        const data = await hydrateVideoStoryboardImageNode(slot);
        if(!detailVideoStoryboardButtonIsCurrent(button, assetId)) return;
        if(data?.image){ await openDetailVideoStoryboard(button); return; }
        if(!data) return;
        state = slot.dataset.storyboardState || 'empty';
    }
    if(state === 'generating' || videoStoryboardGenerationRequests.has(assetId)) return;
    await generateDetailVideoStoryboard(button);
}

function closeDetailVideoStoryboardContextMenu(overlay=document.querySelector('[data-video-storyboard-overlay]')){
    overlay?.querySelector?.('[data-video-storyboard-context-menu]')?.remove();
}

function openDetailVideoStoryboardContextMenu(overlay, clientX, clientY){
    closeDetailVideoStoryboardContextMenu(overlay);
    const menu = document.createElement('div');
    menu.className = 'asset-video-storyboard-context-menu';
    menu.dataset.videoStoryboardContextMenu = '';
    menu.setAttribute('role', 'menu');
    menu.setAttribute('aria-label', '视频九宫格图片操作');
    menu.innerHTML = '<button type="button" role="menuitem" data-video-storyboard-action="copy"><i data-lucide="copy"></i><span>复制图片</span><small>Ctrl+C</small></button><button type="button" role="menuitem" data-video-storyboard-action="save"><i data-lucide="download"></i><span>另存为…</span><small>Ctrl+Shift+S</small></button>';
    const viewportWidth = Number(window.innerWidth) || 1024;
    const viewportHeight = Number(window.innerHeight) || 768;
    const left = Math.max(8, Math.min(Number(clientX) || 0, viewportWidth - 264));
    const top = Math.max(8, Math.min(Number(clientY) || 0, viewportHeight - 92));
    menu.style.left = left + 'px';
    menu.style.top = top + 'px';
    overlay.appendChild(menu);
    menu.querySelectorAll('[data-video-storyboard-action]').forEach(button => button.addEventListener('click', event => {
        event.preventDefault();
        event.stopPropagation();
        handleDetailVideoStoryboardAction(button.dataset.videoStoryboardAction || '', overlay);
    }));
    refreshIcons();
    requestAnimationFrame(() => menu.querySelector('button')?.focus?.());
}

function detailVideoStoryboardImageSource(overlay){
    const image = overlay?.querySelector?.('[data-video-storyboard-large] [data-storyboard-grid]');
    return String(image?.currentSrc || image?.src || image?.getAttribute?.('src') || '');
}

async function detailVideoStoryboardEncodedBlob(blob, mimeType){
    if(String(blob?.type || '').toLowerCase() === mimeType) return blob;
    if(typeof globalThis.createImageBitmap !== 'function') throw new Error('当前浏览器无法转换九宫格图片');
    const bitmap = await globalThis.createImageBitmap(blob);
    const canvas = document.createElement('canvas');
    canvas.width = Number(bitmap.width) || 0;
    canvas.height = Number(bitmap.height) || 0;
    const context = canvas.getContext('2d');
    if(!context || !canvas.width || !canvas.height){ bitmap.close?.(); throw new Error('九宫格图片无法转换'); }
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close?.();
    const quality = mimeType === 'image/jpeg' ? 0.92 : undefined;
    return new Promise((resolve, reject) => canvas.toBlob(value => {
        if(value) resolve(value);
        else reject(new Error('九宫格图片转换失败'));
    }, mimeType, quality));
}

async function copyDetailVideoStoryboardImage(overlay){
    const source = detailVideoStoryboardImageSource(overlay);
    const clipboard = globalThis.navigator?.clipboard;
    const ClipboardItemType = globalThis.ClipboardItem;
    if(!source) throw new Error('九宫格图片尚未载入');
    if(!clipboard?.write || typeof ClipboardItemType !== 'function') throw new Error('当前浏览器不支持复制图片到剪贴板');
    const pngPromise = fetchDetailVideoBlob(source).then(result => detailVideoStoryboardEncodedBlob(result.blob, 'image/png'));
    await clipboard.write([new ClipboardItemType({'image/png': pngPromise})]);
    setStatus('已复制视频九宫格图片');
}

function detailVideoStoryboardSaveFilename(overlay){
    const assetId = String(overlay?.dataset?.videoStoryboardAssetId || 'asset').replace(/[^a-zA-Z0-9_-]/g, '_');
    return '视频九宫格_' + assetId + '.jpg';
}

async function saveDetailVideoStoryboardImage(overlay){
    const source = detailVideoStoryboardImageSource(overlay);
    if(!source) throw new Error('九宫格图片尚未载入');
    const filename = detailVideoStoryboardSaveFilename(overlay);
    if(typeof window.showSaveFilePicker !== 'function'){
        const link = document.createElement('a');
        link.href = source;
        link.download = filename;
        link.hidden = true;
        document.body.appendChild(link);
        link.click();
        link.remove();
        setStatus('已另存视频九宫格图片：' + filename);
        return true;
    }
    const destination = await requestDetailVideoFileDestination(filename, 'image/jpeg', '.jpg');
    if(!destination){ setStatus('已取消另存视频九宫格图片'); return false; }
    const result = await fetchDetailVideoBlob(source);
    const jpegBlob = await detailVideoStoryboardEncodedBlob(result.blob, 'image/jpeg');
    const writer = await destination.handle.createWritable();
    try{
        await writer.write(jpegBlob);
        await writer.close();
    }catch(error){
        await writer.abort?.();
        throw error;
    }
    setStatus('已另存视频九宫格图片：' + filename);
    return true;
}

function handleDetailVideoStoryboardAction(action, overlay=document.querySelector('[data-video-storyboard-overlay]')){
    if(!overlay) return false;
    closeDetailVideoStoryboardContextMenu(overlay);
    if(action === 'copy') void copyDetailVideoStoryboardImage(overlay).catch(error => setStatus(error?.message || '九宫格复制失败'));
    else if(action === 'save') void saveDetailVideoStoryboardImage(overlay).catch(error => setStatus(error?.message || '九宫格另存失败'));
    else return false;
    return true;
}

function handleDetailVideoStoryboardContextMenu(event){
    const overlay = event.target?.closest?.('[data-video-storyboard-overlay]');
    const image = event.target?.closest?.('[data-storyboard-grid]');
    if(!overlay || !image || !overlay.querySelector?.('[data-video-storyboard-large] [data-storyboard-grid]')) return;
    event.preventDefault();
    openDetailVideoStoryboardContextMenu(overlay, event.clientX, event.clientY);
}

function handleDetailVideoStoryboardKeyboard(event){
    const overlay = document.querySelector('[data-video-storyboard-overlay]');
    if(!overlay) return;
    const menu = overlay.querySelector('[data-video-storyboard-context-menu]');
    if(event.key === 'Escape' && menu){
        event.preventDefault();
        event.stopImmediatePropagation?.();
        closeDetailVideoStoryboardContextMenu(overlay);
        return;
    }
    const key = String(event.key || '').toLowerCase();
    const command = Boolean(event.ctrlKey || event.metaKey);
    const action = command && !event.altKey && !event.shiftKey && key === 'c'
        ? 'copy'
        : command && !event.altKey && event.shiftKey && key === 's' ? 'save' : '';
    if(!action || !detailVideoStoryboardImageSource(overlay)) return;
    event.preventDefault();
    event.stopImmediatePropagation?.();
    handleDetailVideoStoryboardAction(action, overlay);
}

export { generateDetailVideoStoryboard, detailVideoStoryboardButtonIsCurrent, activateDetailVideoStoryboard, closeDetailVideoStoryboardContextMenu, openDetailVideoStoryboardContextMenu, detailVideoStoryboardImageSource, detailVideoStoryboardEncodedBlob, copyDetailVideoStoryboardImage, detailVideoStoryboardSaveFilename, saveDetailVideoStoryboardImage, handleDetailVideoStoryboardAction, handleDetailVideoStoryboardContextMenu, handleDetailVideoStoryboardKeyboard };
