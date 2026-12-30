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

import { applyAllowedRootSettingsData } from './settings-roots-render.js';
import { applyStorageSettingsData, renderStorageSettingsModal } from './settings-directory-browser.js';
import { applyThumbnailSettingsSnapshot, renderThumbnailCacheBlock, renderThumbnailCacheHost, renderThumbnailFormatOptions, thumbnailCacheBlock, thumbnailCacheTargetText, thumbnailGeneratorAssetIds, thumbnailGeneratorRequest, thumbnailGeneratorResultText } from './settings-thumbnails.js';
import { activeTab, apiJsonResponse, assetBoardById, escapeAttr, escapeHtml, loadRegistryPrincipal, localLibraries, refreshIcons, registryActiveSelectedIds, registryPrincipal, registryPrincipalLoading, render, setStatus, setThumbnailCacheVersion, setThumbnailGeneratorState, storageSettingsState, thumbnailGeneratorState } from '../asset-manager.js';
import assetManagerApi from './api.js';
import assetManagerHttp from './http.js';
import { markAssetFloatingSurface } from './preview-lightbox.js';
import { pathCompareKey } from './path-utils.js';

async function registerThumbnailCacheAllowedRoot(path){
    const snapshot = await apiJsonResponse(assetManagerHttp.request('/api/storage-settings/roots', {method:'GET', credentials:'same-origin'}));
    applyAllowedRootSettingsData(snapshot);
    const updated = await apiJsonResponse(assetManagerHttp.request('/api/storage-settings/roots', {
        method:'POST', credentials:'same-origin', headers:{'Content-Type':'application/json'},
        body:JSON.stringify({path, expected_version:Number(snapshot.revision || 1)}),
    }));
    applyAllowedRootSettingsData(updated);
    return updated;
}

// 管理员确认后：授权资源文件夹 → 用原请求参数自动重试一次。
async function grantThumbnailCacheRootAndRetry(){
    const block = thumbnailGeneratorState.cacheBlocked;
    if(!block || thumbnailGeneratorState.grantingRoot) return;
    if(!block.directory || !block.payload){
        setThumbnailGeneratorState({...thumbnailGeneratorState, cacheBlocked:{...block, message:'缺少缓存目录或原始请求参数，请重新选择目录后生成'}});
        renderThumbnailCacheHost();
        return;
    }
    setThumbnailGeneratorState({...thumbnailGeneratorState, grantingRoot:true, error:''});
    renderThumbnailCacheHost();
    try {
        await registerThumbnailCacheAllowedRoot(block.directory);
    } catch(error) {
        // 版本冲突只提示刷新，不静默重发覆盖他人改动。
        const conflict = error?.code === 'VERSION_CONFLICT';
        setThumbnailGeneratorState({
            ...thumbnailGeneratorState,
            grantingRoot:false,
            cacheBlocked:{...block, conflict, message:conflict ? '资源文件夹授权配置已被其他窗口修改，请刷新后重试（未自动重发）' : (error.message || '授权资源文件夹失败')},
        });
        renderThumbnailCacheHost();
        setStatus(thumbnailGeneratorState.cacheBlocked.message);
        return;
    }
    setThumbnailGeneratorState({...thumbnailGeneratorState, grantingRoot:false, cacheBlocked:null, generating:true});
    renderThumbnailCacheHost();
    setStatus(`已授权资源文件夹 ${block.directory}，正在按原参数重试生成…`);
    try {
        const data = await apiJsonResponse(assetManagerApi.generateThumbnails(block.payload));
        setThumbnailGeneratorState({...thumbnailGeneratorState, generating:false, open:false});
        document.getElementById('thumbnailGeneratorOverlay')?.remove();
        render();
        setStatus(thumbnailGeneratorResultText(block.transcodeVideos ? data : {...data, transcoded:0, transcode_cached:0, transcode_failed:0}));
    } catch(error) {
        const again = thumbnailCacheBlock(error, block.payload, block.ids, block.transcodeVideos);
        setThumbnailGeneratorState({...thumbnailGeneratorState, generating:false, error:error.message || '生成缩略图失败', cacheBlocked:again});
        renderThumbnailCacheHost();
        setStatus(error.message || '生成缩略图失败');
    }
}

// 用户取消只收起提示，不发登记请求、不重试、不改写设置项。
function dismissThumbnailCacheBlock(){
    if(thumbnailGeneratorState.grantingRoot) return;
    setThumbnailGeneratorState({...thumbnailGeneratorState, cacheBlocked:null});
    renderThumbnailCacheHost();
}

function watchThumbnailBackgroundJob(taskId, failures=0){
    if(!taskId) return;
    window.setTimeout(async () => {
        try {
            const data = await apiJsonResponse(assetManagerApi.getThumbnailJob(taskId));
            const task = data.task || {};
            if(task.status === 'succeeded'){
                // 【修复问题1】后台缩略图完成不再全局失效媒体 URL，避免所有缩略图重新下载
                render();
                setStatus(thumbnailGeneratorResultText(task.result || {}, '后台缩略图完成'));
                return;
            }
            if(task.status === 'failed'){
                setStatus(`后台缩略图失败：${task.error || '任务执行失败'}`);
                return;
            }
            const progress = task.progress || {};
            setStatus(`后台生成中：${Number(progress.processed || 0)} / ${Number(progress.total || 0)} 项，可继续使用资产中心`);
            watchThumbnailBackgroundJob(taskId, 0);
        } catch(err){
            if(failures < 4){ watchThumbnailBackgroundJob(taskId, failures + 1); return; }
            setStatus('后台任务仍在执行，可前往任务中心查看');
        }
    }, failures ? 2400 : 1200);
}

function thumbnailKnownDirectories(){
    const rows = [];
    const labels = {upload:'上传素材', generated:'生成素材', local:'本地素材'};
    Object.entries(storageSettingsState.dirs || {}).forEach(([kind,path]) => {
        if(path) rows.push({name:labels[kind] || kind, path});
    });
    localLibraries.forEach(lib => { if(lib.path) rows.push({name:lib.name || '素材来源', path:lib.path}); });
    const seen = new Set();
    return rows.filter(item => {
        const key = pathCompareKey(item.path);
        if(!key || seen.has(key)) return false;
        seen.add(key);
        return true;
    });
}

async function openThumbnailGenerator(){
    setThumbnailGeneratorState({...thumbnailGeneratorState, open:true, loading:true, error:''});
    renderThumbnailGeneratorModal();
    try {
        // 提示块要判断管理员身份（是否展示「添加到允许根并重试」），先确保身份已就绪。
        if(!registryPrincipal && !registryPrincipalLoading) await loadRegistryPrincipal();
        const [settings, storage] = await Promise.all([
            apiJsonResponse(assetManagerApi.getThumbnailSettings()),
            apiJsonResponse(assetManagerApi.getStorageSettings()).catch(() => null),
        ]);
        if(storage) applyStorageSettingsData(storage);
        applyThumbnailSettingsSnapshot(settings, {loading:false});
    } catch(err){
        const missingApi = /not found/i.test(String(err.message || ''));
        setThumbnailGeneratorState({
            ...thumbnailGeneratorState,
            loading:false,
            error:missingApi ? '缩略图服务尚未加载，请重启工作台后刷新页面' : (err.message || '加载缩略图设置失败'),
        });
    }
    renderThumbnailGeneratorModal();
}

function closeThumbnailGenerator(){
    if(thumbnailGeneratorState.generating) return;
    thumbnailGeneratorState.open = false;
    document.getElementById('thumbnailGeneratorOverlay')?.remove();
}

function renderThumbnailGeneratorModal(){
    if(!thumbnailGeneratorState.open){ document.getElementById('thumbnailGeneratorOverlay')?.remove(); return; }
    let overlay = document.getElementById('thumbnailGeneratorOverlay');
    if(!overlay){
        overlay = document.createElement('div');
        overlay.id = 'thumbnailGeneratorOverlay';
        overlay.className = 'storage-settings-overlay';
        document.body.appendChild(overlay);
    }
    const ids = thumbnailGeneratorAssetIds();
    const selectedCount = registryActiveSelectedIds(assetBoardById(activeTab)).length;
    const known = thumbnailKnownDirectories();
    const mode = thumbnailGeneratorState.mode === 'custom' ? 'custom' : 'source';
    const busy = thumbnailGeneratorState.loading || thumbnailGeneratorState.generating || thumbnailGeneratorState.submittingBackground;
    overlay.innerHTML = `<div class="storage-settings-modal storage-settings-modal-compact thumbnail-generator-modal" data-floating-content role="dialog" aria-modal="true" aria-label="生成缩略图">
        <div class="storage-settings-head"><div><strong>生成缩略图</strong><span>预先生成缓存，提升大量素材的浏览速度。</span></div><button type="button" data-thumbnail-generator-close aria-label="关闭" ${busy ? 'disabled' : ''}><i data-lucide="x"></i></button></div>
        <div class="asset-pref-body">
            <div class="asset-pref-section">
                <div class="thumbnail-cache-notice"><i data-lucide="folder-plus"></i><div><strong>将写入 ${escapeHtml(thumbnailGeneratorState.cacheFolder)}</strong><span>${escapeHtml(thumbnailCacheTargetText())}；缓存文件不会进入素材索引。</span></div></div>
            </div>
            ${renderThumbnailFormatOptions()}
            <div class="asset-pref-section">
                <div class="asset-pref-title"><i data-lucide="hard-drive"></i><span>缓存存储位置</span></div>
                <div class="thumbnail-cache-options">
                    <button type="button" class="thumbnail-cache-option ${mode === 'source' ? 'is-active' : ''}" data-thumbnail-mode="source"><i data-lucide="folders"></i><span><strong>跟随素材源</strong><small>${escapeHtml(thumbnailGeneratorState.cacheFolder)} · 受管数据目录</small></span></button>
                    <button type="button" class="thumbnail-cache-option ${mode === 'custom' ? 'is-active' : ''}" data-thumbnail-mode="custom"><i data-lucide="folder-cog"></i><span><strong>指定缓存目录</strong><small>${escapeHtml(thumbnailGeneratorState.cacheFolder)} · 写入所选目录</small></span></button>
                </div>
                ${mode === 'custom' ? `<div class="thumbnail-cache-directory">
                    <label class="storage-dir-row"><span>选择资源文件夹</span><select id="thumbnailDirectoryPreset"><option value="">手工输入路径</option>${known.map(item => `<option value="${escapeAttr(item.path)}" ${pathCompareKey(item.path) === pathCompareKey(thumbnailGeneratorState.directory) ? 'selected' : ''}>${escapeHtml(item.name)} · ${escapeHtml(item.path)}</option>`).join('')}</select></label>
                    <label class="storage-dir-row"><span>缓存根目录</span><input id="thumbnailDirectory" value="${escapeAttr(thumbnailGeneratorState.directory)}" placeholder="例如 D:\\GodsCache"></label>
                </div>` : ''}
            </div>
            <div class="asset-pref-section thumbnail-cache-summary"><span><i data-lucide="images"></i>${selectedCount ? `已选择 ${selectedCount} 项` : `当前视图 ${ids.length} 项`}</span><small>图片、文档、3D、字体和视频将按支持能力生成预览。</small></div>
            <label class="thumbnail-video-transcode"><input id="thumbnailTranscodeVideos" type="checkbox" ${thumbnailGeneratorState.transcodeVideos ? 'checked' : ''}><span><strong>视频同时转码</strong><small>生成 H.264 MP4，与缩略图共用当前缓存目录。</small></span></label>
            ${thumbnailGeneratorState.error ? `<div class="thumbnail-cache-error">${escapeHtml(thumbnailGeneratorState.error)}</div>` : ''}
            ${renderThumbnailCacheBlock()}
        </div>
        <div class="thumbnail-cache-actions"><button class="hw-btn" type="button" data-thumbnail-generator-close ${busy ? 'disabled' : ''}>取消</button><button class="hw-btn thumbnail-background-action" type="button" data-thumbnail-generator-background title="关闭弹窗并在后台生成" ${busy || !ids.length ? 'disabled' : ''}><i data-lucide="${thumbnailGeneratorState.submittingBackground ? 'loader-2' : 'circle-play'}"></i><span>${thumbnailGeneratorState.submittingBackground ? '正在提交…' : '后台生成'}</span></button><button class="hw-btn hw-btn-gold" type="button" data-thumbnail-generator-run ${busy || !ids.length ? 'disabled' : ''}><i data-lucide="${thumbnailGeneratorState.generating ? 'loader-2' : 'images'}"></i><span>${thumbnailGeneratorState.generating ? '正在生成…' : `生成缩略图 ${ids.length}`}</span></button></div>
    </div>`;
    markAssetFloatingSurface(overlay, {surface:'asset-thumbnail-generator', content:'.thumbnail-generator-modal', close:closeThumbnailGenerator});
    refreshIcons();
}

async function generateAssetThumbnails(){
    const request = thumbnailGeneratorRequest();
    if(!request) return;
    const {ids, directory, transcodeVideos, payload} = request;
    setThumbnailGeneratorState({...thumbnailGeneratorState, directory, transcodeVideos, generating:true, error:''});
    renderThumbnailGeneratorModal();
    setStatus(`正在生成 ${ids.length} 项缩略图…`);
    try {
        const data = await apiJsonResponse(assetManagerApi.generateThumbnails(payload));
        // 【修复问题1】生成完成不再做全局 cache-bust：媒体 URL 版本已按资产 updated_at 粒度携带
        setThumbnailGeneratorState({...thumbnailGeneratorState, generating:false, open:false});
        document.getElementById('thumbnailGeneratorOverlay')?.remove();
        render();
        setStatus(thumbnailGeneratorResultText(transcodeVideos ? data : {...data, transcoded:0, transcode_cached:0, transcode_failed:0}));
    } catch(err){
        const blocked = thumbnailCacheBlock(err, payload, ids, transcodeVideos);
        setThumbnailGeneratorState({...thumbnailGeneratorState, generating:false, error:err.message || '生成缩略图失败', cacheBlocked:blocked});
        renderThumbnailGeneratorModal();
        setStatus(blocked ? `缓存目录无法写入：${blocked.directory || '所选目录'}` : thumbnailGeneratorState.error);
    }
}

async function generateAssetThumbnailsInBackground(){
    const request = thumbnailGeneratorRequest();
    if(!request) return;
    const {ids, directory, transcodeVideos, payload} = request;
    setThumbnailGeneratorState({...thumbnailGeneratorState, directory, transcodeVideos, submittingBackground:true, error:''});
    renderThumbnailGeneratorModal();
    try {
        const data = await apiJsonResponse(assetManagerApi.generateThumbnailsBackground(payload));
        const task = data.task || {};
        setThumbnailGeneratorState({...thumbnailGeneratorState, submittingBackground:false, open:false, backgroundTaskId:task.id || ''});
        document.getElementById('thumbnailGeneratorOverlay')?.remove();
        setStatus(`已转入后台生成 ${ids.length} 项，可继续使用资产中心`);
        watchThumbnailBackgroundJob(task.id || '');
    } catch(err){
        const blocked = thumbnailCacheBlock(err, payload, ids, transcodeVideos);
        setThumbnailGeneratorState({...thumbnailGeneratorState, submittingBackground:false, error:err.message || '后台任务提交失败', cacheBlocked:blocked});
        renderThumbnailGeneratorModal();
        setStatus(blocked ? `缓存目录无法写入：${blocked.directory || '所选目录'}` : thumbnailGeneratorState.error);
    }
}

// 设置面板已收口为「全部缓存 / 删除缓存」两个全库按钮，按选中批量的入口
// 暂无 UI 挂载点；两个函数保留给后续右键 / 工具栏入口复用，文案不再出现旧按钮名。
async function generateBoardAssetThumbnails(background=false){
    const request = thumbnailGeneratorRequest();
    if(!request) return;
    const {ids, directory, transcodeVideos, payload} = request;
    setThumbnailGeneratorState({
        ...thumbnailGeneratorState,
        directory,
        transcodeVideos,
        generating:!background,
        submittingBackground:background,
        error:'',
    });
    renderStorageSettingsModal();
    try {
        const response = background
            ? assetManagerApi.generateThumbnailsBackground(payload)
            : assetManagerApi.generateThumbnails(payload);
        const data = await apiJsonResponse(response);
        setThumbnailGeneratorState({...thumbnailGeneratorState, generating:false, submittingBackground:false});
        if(background){
            const task = data.task || {};
            thumbnailGeneratorState.backgroundTaskId = task.id || '';
            setStatus(`已转入后台生成 ${ids.length} 项，可继续使用资产中心`);
            watchThumbnailBackgroundJob(task.id || '');
        } else {
            // 【修复问题1】生成完成同样不再全局 bump 缩略图版本
            render();
            setStatus(thumbnailGeneratorResultText(data, '缩略图已生成'));
        }
        renderStorageSettingsModal();
    } catch(err){
        const blocked = thumbnailCacheBlock(err, payload, ids, transcodeVideos);
        setThumbnailGeneratorState({...thumbnailGeneratorState, generating:false, submittingBackground:false, error:err.message || '缩略图生成失败', cacheBlocked:blocked});
        renderStorageSettingsModal();
        setStatus(blocked ? `缓存目录无法写入：${blocked.directory || '所选目录'}` : thumbnailGeneratorState.error);
    }
}

async function deleteBoardAssetThumbnails(){
    const ids = thumbnailGeneratorAssetIds();
    if(!ids.length || thumbnailGeneratorState.deleting) return;
    if(!window.confirm(`直接删除 ${ids.length} 项素材的预览缓存？删除后不会自动重建。`)) return;
    setThumbnailGeneratorState({...thumbnailGeneratorState, deleting:true, error:''});
    renderStorageSettingsModal();
    try {
        const data = await apiJsonResponse(assetManagerApi.deleteThumbnails({asset_ids:ids}));
        // 【修复问题1】显式删除缓存属于真实失效，保留会话级 bump（仅影响旧版 url 参数 URL）
        setThumbnailCacheVersion(Date.now());
        setThumbnailGeneratorState({...thumbnailGeneratorState, deleting:false});
        render();
        renderStorageSettingsModal();
        setStatus(`已删除 ${Number(data.removed || 0)} 个缓存，${ids.length} 项素材已停止自动重建`);
    } catch(err){
        setThumbnailGeneratorState({...thumbnailGeneratorState, deleting:false, error:err.message || '删除缓存失败'});
        renderStorageSettingsModal();
        setStatus(thumbnailGeneratorState.error);
    }
}

export { registerThumbnailCacheAllowedRoot, grantThumbnailCacheRootAndRetry, dismissThumbnailCacheBlock, watchThumbnailBackgroundJob, thumbnailKnownDirectories, openThumbnailGenerator, closeThumbnailGenerator, renderThumbnailGeneratorModal, generateAssetThumbnails, generateAssetThumbnailsInBackground, generateBoardAssetThumbnails, deleteBoardAssetThumbnails };
