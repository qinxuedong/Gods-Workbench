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

import { settingsState } from './settings-state.js';
import { applyAllowedRootSettingsData, withDirectorySaving } from './settings-roots-render.js';
import { assetPathWithinAllowedRoot } from './settings-roots.js';
import { renderStorageSettingsModal } from './settings-directory-browser.js';
import { renderThumbnailGeneratorModal, thumbnailKnownDirectories } from './settings-thumbnails-render.js';
import { THUMBNAIL_CACHE_BLOCK_CODES, THUMBNAIL_CACHE_EXCLUSION_HINT, THUMBNAIL_DIRECTORY_FIELD_KEY, activeRegistryVisibleAssets, activeTab, apiJsonResponse, assetBoardById, canBrowseServerDirectories, canManageAllowedRoots, directorySettingsPage, escapeAttr, escapeHtml, localLibraries, refreshIcons, registryActiveSelectedIds, render, root, serverDirectoryBrowserState, setServerDirectoryBrowserState, setStatus, setThumbnailCacheSwitchState, setThumbnailGeneratorState, storageSettingsState, thumbnailCacheSwitchState, thumbnailGeneratorState } from '../asset-manager.js';
import assetManagerApi from './api.js';
import assetManagerHttp from './http.js';
import { formatFileSize } from './formatters.js';
import { markAssetFloatingSurface } from './preview-lightbox.js';
import { pathCompareKey } from './path-utils.js';

function thumbnailCacheDirectoryIsInsideLibrary(directory=thumbnailGeneratorState.directory){
    const libraries = storageSettingsState.localLibraries?.length
        ? storageSettingsState.localLibraries
        : localLibraries;
    return (Array.isArray(libraries) ? libraries : []).some(library =>
        Boolean(library?.path) && assetPathWithinAllowedRoot(directory, library.path)
    );
}

function updateThumbnailCacheExclusionHint(){
    const hint = document.querySelector('#storageSettingsOverlay [data-thumbnail-cache-exclusion-hint]');
    if(!hint) return;
    const visible = thumbnailGeneratorState.mode === 'custom'
        && thumbnailCacheDirectoryIsInsideLibrary();
    hint.textContent = visible ? THUMBNAIL_CACHE_EXCLUSION_HINT : '';
    hint.hidden = !visible;
}

function thumbnailCacheTargetText(){
    const folder = thumbnailGeneratorState.cacheFolder || 'god-cache';
    return thumbnailGeneratorState.mode === 'custom'
        ? `真实写入所选目录下的 ${folder} 子目录；切换目录时会询问原缓存迁移还是删除，所选目录自动授权为资源文件夹`
        : `写入应用受管数据目录内的 ${folder}，不写入素材源目录`;
}

function renderAssetThumbnailCacheDirectoryBody(){
    const known = thumbnailKnownDirectories();
    const mode = thumbnailGeneratorState.mode === 'custom' ? 'custom' : 'source';
    const exclusionHint = mode === 'custom' && thumbnailCacheDirectoryIsInsideLibrary()
        ? THUMBNAIL_CACHE_EXCLUSION_HINT
        : '';
    const cacheRootPicker = canBrowseServerDirectories()
        ? '<button type="button" class="hw-btn hw-btn-icon directory-picker-btn" data-directory-picker="' + THUMBNAIL_DIRECTORY_FIELD_KEY + '" title="浏览服务器目录" aria-label="浏览服务器缓存根目录"><i data-lucide="folder-open"></i></button>'
        : '';
    return `<div class="board-directory-cache">
        <div class="asset-pref-title"><i data-lucide="folder-clock"></i><span>缓存目录</span></div>
        <p class="board-settings-hint">缩略图缓存${escapeHtml(thumbnailCacheTargetText())}；同一源文件未变更时直接复用已有缓存。</p>
        <div class="thumbnail-cache-options board-thumbnail-options">
            <button type="button" class="thumbnail-cache-option ${mode === 'source' ? 'is-active' : ''}" data-board-thumbnail-mode="source"><i data-lucide="folders"></i><span><strong>跟随素材源</strong><small>${escapeHtml(thumbnailGeneratorState.cacheFolder)} · 受管数据目录</small></span></button>
            <button type="button" class="thumbnail-cache-option ${mode === 'custom' ? 'is-active' : ''}" data-board-thumbnail-mode="custom"><i data-lucide="folder-cog"></i><span><strong>指定缓存目录</strong><small>${escapeHtml(thumbnailGeneratorState.cacheFolder)} · 写入所选目录</small></span></button>
        </div>
        ${mode === 'custom' ? `<div class="thumbnail-cache-directory">
            <label class="storage-dir-row"><span>选择资源文件夹</span><select id="thumbnailDirectoryPreset"><option value="">手工输入路径</option>${known.map(item => `<option value="${escapeAttr(item.path)}" ${pathCompareKey(item.path) === pathCompareKey(thumbnailGeneratorState.directory) ? 'selected' : ''}>${escapeHtml(item.name)} · ${escapeHtml(item.path)}</option>`).join('')}</select></label>
            <label class="storage-dir-row"><span>缓存根目录</span><div class="directory-input-row"><input id="thumbnailDirectory" value="${escapeAttr(thumbnailGeneratorState.directory)}" placeholder="例如 D:\\GodsCache" autocomplete="off">${cacheRootPicker}</div></label>
        </div>` : ''}
        <p class="board-settings-hint" data-thumbnail-cache-exclusion-hint role="status" aria-live="polite" ${exclusionHint ? '' : 'hidden'}>${escapeHtml(exclusionHint)}</p>
    </div>`;
}

/*
 * 原 renderAssetDirectorySettingsBody()（「上传与生成目录」）已按  下线清理。
 * 对应目录设置页的上传与生成字段已一并下线，仅保留数据位置、项目工作区、缓存目录与工作区卡片。
 * 历史死代码已移除，保留此注释以维持下文既有控件行号基线对齐。
 */
function renderThumbnailFormatOptions(){
    const format = thumbnailGeneratorState.format === 'jxl' ? 'jxl' : 'webp';
    const disabled = thumbnailGeneratorState.loading || thumbnailGeneratorState.savingFormat;
    return `<fieldset class="thumbnail-format-options" aria-label="缩略图格式">
        <legend>缩略图格式</legend>
        <label class="thumbnail-format-option ${format === 'jxl' ? 'is-active' : ''}">
            <input type="radio" name="thumbnailFormat" value="jxl" data-thumbnail-format ${format === 'jxl' ? 'checked' : ''} ${disabled ? 'disabled' : ''}>
            <span>
                <strong>JXL</strong>
                <small>体积更小 · 需浏览器支持 JXL</small>
            </span>
        </label>
        <label class="thumbnail-format-option ${format === 'webp' ? 'is-active' : ''}">
            <input type="radio" name="thumbnailFormat" value="webp" data-thumbnail-format ${format === 'webp' ? 'checked' : ''} ${disabled ? 'disabled' : ''}>
            <span>
                <strong>WebP</strong>
                <small>默认推荐 · 兼容性更广</small>
            </span>
        </label>
    </fieldset>`;
}

function renderJxlLosslessTranscodeSettingsBody(){
    const state = settingsState.assetJxlTranscodeState;
    const scan = state.scan || {};
    const tools = scan.tool_status || {};
    const encoder = tools.cjxl || {};
    const decoder = tools.djxl || {};
    const job = state.job || null;
    const running = Boolean(job && ['queued','running'].includes(job.status));
    const ready = Boolean(encoder.available && decoder.available);
    const toolLabel = tools.status === 'ready' ? '已就绪' : tools.status === 'error' ? '探测失败' : '未安装';
    const progress = job?.progress || {};
    const progressTotal = Math.max(1, Number(progress.total || 0));
    const progressCompleted = Math.min(progressTotal, Number(progress.completed || 0));
    const progressText = `${progressCompleted} / ${Number(progress.total || 0)}`;
    const statusText = job ? ({queued:'排队中',running:'处理中',succeeded:'已完成',failed:'失败',cancelled:'已取消',interrupted:'服务重启后中断'}[job.status] || job.status) : '';
    const guidance = tools.guidance || '请安装官方 libjxl 工具，并确保 cjxl 与 djxl 位于 PATH 或应用 bin/ 目录。';
    return `<section class="asset-jxl-transcode" data-jxl-transcode-settings aria-busy="${state.loading || state.starting || state.cancelling}">
        <div class="asset-pref-title"><i data-lucide="file-output"></i><span>旧 JPEG 无损转码</span><small>${escapeHtml(state.loading ? '正在扫描…' : toolLabel)}</small></div>
        <p class="board-settings-hint">使用官方 cjxl 生成 JXL，并以 djxl 还原校验 SHA256。原 JPEG 始终保留。</p>
        <div class="thumbnail-cache-summary board-thumbnail-summary">
            <span>工具：cjxl ${escapeHtml(encoder.version || encoder.code || '未探测')} · djxl ${escapeHtml(decoder.version || decoder.code || '未探测')}</span>
            <small>登记 JPEG ${Number(scan.jpeg_assets || 0)} 项 · 待转码 ${Number(scan.pending_count || 0)} 项 · 预计节省 ${escapeHtml(formatFileSize(scan.estimated_savings_min_bytes || 0))}–${escapeHtml(formatFileSize(scan.estimated_savings_max_bytes || 0))}</small>
        </div>
        ${!ready ? `<p class="board-settings-hint">${escapeHtml(guidance)} ${tools.download_url ? `<a href="${escapeAttr(tools.download_url)}" target="_blank" rel="noopener noreferrer">官方发布页</a>` : ''}</p>` : ''}
        ${scan.unavailable_count ? `<p class="board-settings-hint">${Number(scan.unavailable_count)} 项源文件当前不可读取，已跳过。</p>` : ''}
        ${state.error ? `<div class="thumbnail-cache-error board-thumbnail-error" role="alert">${escapeHtml(state.error)}</div>` : ''}
        ${job ? `<div class="thumbnail-cache-summary board-thumbnail-summary" role="status" aria-live="polite"><span>${escapeHtml(statusText)} · ${escapeHtml(progressText)} · 已节省 ${escapeHtml(formatFileSize(progress.saved_bytes || 0))}</span><progress class="board-jxl-transcode-progress" max="${progressTotal}" value="${progressCompleted}" aria-label="JPEG XL 无损转码进度"></progress><small>${progress.failed ? `失败 ${Number(progress.failed)} 项` : ''}${job.error_code ? ` · ${escapeHtml(job.error_code)}` : ''}${job.cancel_requested ? ' · 当前文件结束后停止' : ''}</small></div>` : ''}
        <div class="board-thumbnail-actions">
            <button class="hw-btn" type="button" data-jxl-transcode-scan ${state.loading || state.starting || state.cancelling ? 'disabled' : ''}><i data-lucide="${state.loading ? 'loader-2' : 'refresh-cw'}"></i><span>重新扫描</span></button>
            ${running
                ? `<button class="hw-btn hw-btn-danger" type="button" data-jxl-transcode-cancel ${state.cancelling || job.cancel_requested ? 'disabled' : ''}><i data-lucide="ban"></i><span>${state.cancelling ? '正在取消…' : '完成当前项后取消'}</span></button>`
                : `<button class="hw-btn hw-btn-gold" type="button" data-jxl-transcode-start ${!ready || state.loading || state.starting || !Number(scan.pending_count || 0) ? 'disabled' : ''}><i data-lucide="${state.starting ? 'loader-2' : 'file-output'}"></i><span>${state.starting ? '正在提交…' : `开始无损转码 ${Number(scan.pending_count || 0)} 项`}</span></button>`}
        </div>
    </section>`;
}

async function loadJxlTranscodeScan(){
    settingsState.assetJxlTranscodeState = {...settingsState.assetJxlTranscodeState, loading:true, error:''};
    if(storageSettingsState.open) renderStorageSettingsModal();
    try {
        const scan = await apiJsonResponse(assetManagerHttp.request('/api/assets/transcode-jpeg-lossless/scan', {method:'GET', credentials:'same-origin'}));
        const activeJob = scan.active_job && ['queued','running'].includes(scan.active_job.status) ? scan.active_job : null;
        const shouldStartPoll = Boolean(activeJob && settingsState.assetJxlTranscodeState.pollingJobId !== activeJob.job_id);
        settingsState.assetJxlTranscodeState = {
            ...settingsState.assetJxlTranscodeState,
            scan,
            job:activeJob || settingsState.assetJxlTranscodeState.job,
            pollingJobId:activeJob?.job_id || settingsState.assetJxlTranscodeState.pollingJobId,
            loading:false,
        };
        if(shouldStartPoll && activeJob){
            void pollJxlTranscodeJob(activeJob.job_id, Number(scan.active_job.poll_hint?.interval_ms || 500));
        }
    } catch(error){
        settingsState.assetJxlTranscodeState = {...settingsState.assetJxlTranscodeState, loading:false, error:error.message || 'JPEG 扫描失败'};
    }
    if(storageSettingsState.open) renderStorageSettingsModal();
}

async function pollJxlTranscodeJob(jobId, intervalMs=500){
    if(!jobId) return;
    try {
        const job = await apiJsonResponse(assetManagerHttp.request(`/api/assets/transcode-jpeg-lossless/jobs/${encodeURIComponent(jobId)}`, {method:'GET', credentials:'same-origin'}));
        if(settingsState.assetJxlTranscodeState.job?.job_id !== jobId) return;
        settingsState.assetJxlTranscodeState = {...settingsState.assetJxlTranscodeState, job, pollingJobId:['queued','running'].includes(job.status) ? jobId : ''};
        if(storageSettingsState.open) renderStorageSettingsModal();
        if(['queued','running'].includes(job.status)){
            window.setTimeout(() => void pollJxlTranscodeJob(jobId, intervalMs), intervalMs);
        } else {
            await loadJxlTranscodeScan();
        }
    } catch(error){
        if(settingsState.assetJxlTranscodeState.job?.job_id !== jobId) return;
        if([401,403,404].includes(error.status)){
            settingsState.assetJxlTranscodeState = {...settingsState.assetJxlTranscodeState, pollingJobId:'', error:error.message || '转码任务不可读取'};
            if(storageSettingsState.open) renderStorageSettingsModal();
            return;
        }
        settingsState.assetJxlTranscodeState = {...settingsState.assetJxlTranscodeState, error:error.message || '读取转码进度失败'};
        if(storageSettingsState.open) renderStorageSettingsModal();
        window.setTimeout(() => void pollJxlTranscodeJob(jobId, Math.max(intervalMs, 1500)), Math.max(intervalMs, 1500));
    }
}

async function startJxlLosslessTranscode(){
    if(settingsState.assetJxlTranscodeState.starting || Number(settingsState.assetJxlTranscodeState.scan?.pending_count || 0) < 1) return;
    settingsState.assetJxlTranscodeState = {...settingsState.assetJxlTranscodeState, starting:true, error:''};
    renderStorageSettingsModal();
    try {
        const accepted = await apiJsonResponse(assetManagerHttp.request('/api/assets/transcode-jpeg-lossless', {
            method:'POST', credentials:'same-origin', headers:{'Content-Type':'application/json'}, body:JSON.stringify({})
        }));
        settingsState.assetJxlTranscodeState = {...settingsState.assetJxlTranscodeState, starting:false, job:accepted.job || null, pollingJobId:accepted.job_id || ''};
        renderStorageSettingsModal();
        if(accepted.job_id) void pollJxlTranscodeJob(accepted.job_id, Number(accepted.poll_hint?.interval_ms || 500));
    } catch(error){
        settingsState.assetJxlTranscodeState = {...settingsState.assetJxlTranscodeState, starting:false, error:`${error.code ? `${error.code}：` : ''}${error.message || '提交转码失败'}`};
        renderStorageSettingsModal();
    }
}

async function cancelJxlLosslessTranscode(){
    const jobId = settingsState.assetJxlTranscodeState.job?.job_id;
    if(!jobId || settingsState.assetJxlTranscodeState.cancelling) return;
    settingsState.assetJxlTranscodeState = {...settingsState.assetJxlTranscodeState, cancelling:true, error:''};
    renderStorageSettingsModal();
    try {
        const job = await apiJsonResponse(assetManagerHttp.request(`/api/assets/transcode-jpeg-lossless/jobs/${encodeURIComponent(jobId)}/cancel`, {
            method:'POST', credentials:'same-origin', headers:{'Content-Type':'application/json'}, body:JSON.stringify({})
        }));
        settingsState.assetJxlTranscodeState = {...settingsState.assetJxlTranscodeState, cancelling:false, job};
        renderStorageSettingsModal();
        if(!['queued','running'].includes(job.status)) await loadJxlTranscodeScan();
    } catch(error){
        settingsState.assetJxlTranscodeState = {...settingsState.assetJxlTranscodeState, cancelling:false, error:error.message || '取消转码失败'};
        renderStorageSettingsModal();
    }
}

async function refreshThumbnailCacheStats(){
    try {
        const data = await apiJsonResponse(assetManagerApi.getThumbnailSettings());
        applyThumbnailSettingsSnapshot(data || {});
        if(storageSettingsState.open) renderStorageSettingsModal();
        return data;
    } catch(error){
        return null;
    }
}

// 用户显式指定缓存目录这一步本身就是授权许可：与「创建资源库」同口径自动授权资源文件夹，
// 不让用户先撞一次 403 再点按钮。登记失败不抛错，交给生成链路的提示块说明原因。
async function ensureThumbnailCacheRootAllowed(directory, options={}){
    const path = String(directory || '').trim();
    if(!path) return {ok:false, registered:false, reason:'empty'};
    if(!canManageAllowedRoots()) return {ok:false, registered:false, reason:'forbidden'};
    const announce = options.announce !== false;
    for(let attempt = 0; attempt < 2; attempt++){
        let snapshot;
        try {
            snapshot = await apiJsonResponse(assetManagerHttp.request('/api/storage-settings/roots', {method:'GET', credentials:'same-origin'}));
        } catch(error){
            return {ok:false, registered:false, error, reason:'unavailable'};
        }
        applyAllowedRootSettingsData(snapshot);
        if((snapshot.roots || []).some(root => root.active !== false && assetPathWithinAllowedRoot(path, root.path))){
            return {ok:true, registered:false};
        }
        try {
            const updated = await apiJsonResponse(assetManagerHttp.request('/api/storage-settings/roots', {
                method:'POST', credentials:'same-origin',
                headers:{'Content-Type':'application/json'},
                body:JSON.stringify({path, expected_version:Number(snapshot.revision || 1)}),
            }));
            applyAllowedRootSettingsData(updated);
            if(announce) setStatus(`已授权资源文件夹 ${path}，缓存将写入该目录`);
            return {ok:true, registered:true};
        } catch(error){
            // 已被别的窗口登记：视为成功，不重复写。
            if(error?.code === 'ALLOWED_ROOT_ALREADY_REGISTERED') return {ok:true, registered:false};
            if(attempt === 0 && error?.code === 'VERSION_CONFLICT') continue;
            return {ok:false, registered:false, error, reason:'rejected'};
        }
    }
    return {ok:false, registered:false, reason:'unstable'};
}

// 缓存根目录走独立的缩略图设置接口，与 storage 目录共用保存外壳与反馈。
async function saveThumbnailCacheDirectory(pathValue, closeBrowser=false){
    const trimmed = String(pathValue ?? '').trim();
    if(!trimmed){ setStatus('缓存根目录不能为空'); return; }
    const input = document.getElementById('thumbnailDirectory');
    if(input) input.value = trimmed;
    // 换到别的目录：先问原缓存是迁移、删除还是取消，别让选择器一挂载就把旧缓存留在原地。
    if(commitThumbnailSettingsChange('custom', trimmed)){
        if(closeBrowser) setServerDirectoryBrowserState({...serverDirectoryBrowserState, open:false, saving:false, error:''});
        return;
    }
    await withDirectorySaving(closeBrowser, async () => {
        const granted = await ensureThumbnailCacheRootAllowed(trimmed, {announce:false});
        await persistThumbnailStorageSettings();
        setStatus((closeBrowser ? '已保存缓存目录：' : '缓存目录已保存：') + trimmed + thumbnailCacheGrantSuffix(granted));
    });
}

// 自动授权失败时把原因留在状态行，生成时仍会弹出可授权的提示块。
function thumbnailCacheGrantSuffix(granted){
    if(!granted || granted.ok) return granted?.registered ? '（已授权资源文件夹）' : '';
    if(granted.reason === 'forbidden') return '（当前身份不能授权，请联系管理员授权该文件夹）';
    return '（未能授权资源文件夹：' + String(granted.error?.message || '目录不可用') + '）';
}

// 设置快照统一入口：同时记住"已保存"的目录，供切换判断使用。
function applyThumbnailSettingsSnapshot(data={}, extra={}){
    const mode = data.mode === 'custom' ? 'custom' : 'source';
    const directory = String(data.directory || '');
    // 格式 / 版本号由  引入，切换缓存目录的响应也带这两项；缺省时保留现值，
    // 不能把 revision 归 1，否则后续 CAS 保存会误判版本冲突。
    const format = data.format === 'webp' ? 'webp' : (data.format === 'jxl' ? 'jxl' : (thumbnailGeneratorState.format === 'jxl' ? 'jxl' : 'webp'));
    const revision = Number.isFinite(Number(data.revision)) ? Number(data.revision) : Number(thumbnailGeneratorState.revision || 1);
    setThumbnailGeneratorState({
        ...thumbnailGeneratorState,
        mode,
        directory,
        cacheFolder:data.cache_folder || thumbnailGeneratorState.cacheFolder || 'god-cache',
        format,
        revision,
        // GET 设置附带缓存统计；PATCH 响应没有该字段时保留最近一次快照。
        cacheStats:(data.cache && typeof data.cache === 'object') ? data.cache : thumbnailGeneratorState.cacheStats,
        savedMode:mode,
        savedDirectory:directory,
        error:'',
        ...extra,
    });
    return thumbnailGeneratorState;
}

function thumbnailCacheSwitchResultText(data={}){
    const action = String(data.cache_action || 'keep');
    if(action === 'migrate') return `缓存目录已切换，迁移 ${Number(data.cache_moved || 0)} 个文件，跳过 ${Number(data.cache_skipped || 0)} 个同名文件`;
    if(action === 'delete') return `缓存目录已切换，已删除原缓存 ${Number(data.cache_deleted || 0)} 个文件`;
    return '缓存目录已切换';
}

function renderThumbnailCacheSwitchDialog(){
    const state = thumbnailCacheSwitchState;
    let overlay = document.getElementById('thumbnailCacheSwitchOverlay');
    if(!state.open){ overlay?.remove(); return; }
    if(!overlay){
        overlay = document.createElement('div');
        overlay.id = 'thumbnailCacheSwitchOverlay';
        overlay.className = 'storage-settings-overlay';
        document.body.appendChild(overlay);
    }
    const busy = state.busy;
    const targetLabel = state.toMode === 'custom' ? state.toDirectory : '受管数据目录（跟随素材源）';
    overlay.innerHTML = `<div class="storage-settings-modal storage-settings-modal-compact thumbnail-cache-switch-modal" role="dialog" aria-modal="true" aria-label="切换缓存目录">
        <div class="storage-settings-head"><div><strong>是否迁移原缓存</strong><span>缓存目录要换位置，原目录里的缓存文件需要一个去处。</span></div><button type="button" data-thumbnail-cache-switch="cancel" aria-label="关闭" ${busy ? 'disabled' : ''}><i data-lucide="x"></i></button></div>
        <div class="asset-pref-body">
            <div class="asset-pref-section">
                <p class="thumbnail-cache-switch-paths"><span>原目录</span><code>${escapeHtml(state.fromMode === 'custom' ? (state.fromDirectory || '所选目录') : '受管数据目录（跟随素材源）')}</code><span>新目录</span><code>${escapeHtml(targetLabel)}</code></p>
                <ul class="thumbnail-cache-switch-notes">
                    <li><strong>迁移</strong>：把原缓存搬到新目录，同名文件保留新目录已有版本。</li>
                    <li><strong>删除</strong>：清空原目录下的缓存文件，新目录从零开始。</li>
                    <li><strong>取消</strong>：不改动设置，继续使用原目录。</li>
                </ul>
                ${state.error ? `<div class="thumbnail-cache-error">${escapeHtml(state.error)}</div>` : ''}
            </div>
        </div>
        <div class="thumbnail-cache-actions">
            <button class="hw-btn" type="button" data-thumbnail-cache-switch="cancel" ${busy ? 'disabled' : ''}>取消</button>
            <button class="hw-btn" type="button" data-thumbnail-cache-switch="delete" ${busy ? 'disabled' : ''}><i data-lucide="trash-2"></i><span>${busy && state.action === 'delete' ? '正在删除…' : '删除'}</span></button>
            <button class="hw-btn hw-btn-gold" type="button" data-thumbnail-cache-switch="migrate" ${busy ? 'disabled' : ''}><i data-lucide="folder-input"></i><span>${busy && state.action === 'migrate' ? '正在迁移…' : '迁移'}</span></button>
        </div>
    </div>`;
    markAssetFloatingSurface(overlay, {surface:'thumbnail-cache-switch', content:'.thumbnail-cache-switch-modal', close:() => confirmThumbnailCacheSwitch('cancel')});
    refreshIcons();
}

function openThumbnailCacheSwitchDialog(toMode, toDirectory){
    setThumbnailCacheSwitchState({
        open:true, busy:false, action:'', error:'',
        fromMode:String(thumbnailGeneratorState.savedMode || 'source'),
        fromDirectory:String(thumbnailGeneratorState.savedDirectory || ''),
        toMode:toMode === 'custom' ? 'custom' : 'source',
        toDirectory:String(toDirectory || ''),
    });
    renderThumbnailCacheSwitchDialog();
}

function cancelThumbnailCacheSwitch(){
    if(thumbnailCacheSwitchState.busy) return;
    setThumbnailCacheSwitchState({open:false, busy:false, action:'', error:'', fromMode:'source', fromDirectory:'', toMode:'source', toDirectory:''});
    renderThumbnailCacheSwitchDialog();
    // 取消即继续用原目录：输入框回退到已保存值，界面不显示未生效的路径。
    setThumbnailGeneratorState({...thumbnailGeneratorState, mode:thumbnailGeneratorState.savedMode || thumbnailGeneratorState.mode, directory:thumbnailGeneratorState.savedDirectory || ''});
    const input = document.getElementById('thumbnailDirectory');
    if(input) input.value = thumbnailGeneratorState.savedDirectory || '';
    renderThumbnailCacheHost();
    setStatus('已取消切换，继续使用原缓存目录');
}

async function confirmThumbnailCacheSwitch(action){
    const state = thumbnailCacheSwitchState;
    if(!state.open || state.busy) return;
    if(action === 'cancel'){ cancelThumbnailCacheSwitch(); return; }
    if(!['migrate', 'delete'].includes(action)) return;
    setThumbnailCacheSwitchState({...state, busy:true, action, error:''});
    renderThumbnailCacheSwitchDialog();
    // 新目录先自动授权为资源文件夹；授权被拒时后端也会失败关闭，这里提前给出原因。
    if(state.toMode === 'custom'){
        const granted = await ensureThumbnailCacheRootAllowed(state.toDirectory, {announce:false});
        if(granted.reason === 'rejected'){
            setThumbnailCacheSwitchState({...thumbnailCacheSwitchState, busy:false, action:'', error:'未能授权新资源文件夹：' + String(granted.error?.message || '目录不可用')});
            renderThumbnailCacheSwitchDialog();
            return;
        }
    }
    try {
        const data = await apiJsonResponse(assetManagerApi.switchThumbnailCache({mode:state.toMode, directory:state.toDirectory, cache_action:action}));
        applyThumbnailSettingsSnapshot(data);
        setThumbnailCacheSwitchState({open:false, busy:false, action:'', error:'', fromMode:'source', fromDirectory:'', toMode:'source', toDirectory:''});
        renderThumbnailCacheSwitchDialog();
        renderThumbnailCacheHost();
        render();
        setStatus(thumbnailCacheSwitchResultText(data));
    } catch(error) {
        setThumbnailCacheSwitchState({...thumbnailCacheSwitchState, busy:false, action:'', error:error.message || '切换缓存目录失败'});
        renderThumbnailCacheSwitchDialog();
        setStatus(thumbnailCacheSwitchState.error);
    }
}

// 缓存模式 / 目录的统一提交入口：真的换了根就问旧缓存去处，否则只保存设置。
function commitThumbnailSettingsChange(nextMode, nextDirectory){
    const mode = nextMode === 'custom' ? 'custom' : 'source';
    const directory = mode === 'custom' ? String(nextDirectory || '').trim() : '';
    setThumbnailGeneratorState({...thumbnailGeneratorState, mode, directory, error:''});
    if(mode === 'custom' && !directory) return false;
    const changed = mode !== (thumbnailGeneratorState.savedMode || 'source')
        || (mode === 'custom' && pathCompareKey(directory) !== pathCompareKey(thumbnailGeneratorState.savedDirectory || ''));
    if(changed){
        openThumbnailCacheSwitchDialog(mode, directory);
        return true;
    }
    if(!directorySettingsPage && storageSettingsState.open){
        ensureThumbnailCacheRootAllowed(directory, {announce:false})
            .then(granted => persistThumbnailStorageSettings().then(() => {
                setStatus(`缓存目录已设置：${directory || '受管数据目录'}${thumbnailCacheGrantSuffix(granted)}`);
            }))
            .catch(err => {
                thumbnailGeneratorState.error = err.message || '缓存目录创建失败';
                renderStorageSettingsModal();
            });
    }
    return false;
}

// 设置页 / 生成弹窗改缓存目录：先确认旧缓存去处，确认后再落设置。
function applyThumbnailCacheDirectoryField(directory){
    commitThumbnailSettingsChange('custom', directory);
}

function thumbnailGeneratorAssetIds(){
    const selected = registryActiveSelectedIds(assetBoardById(activeTab));
    const visible = activeRegistryVisibleAssets().map(item => item.id).filter(Boolean);
    return [...new Set(selected.length ? selected : visible)];
}

async function persistThumbnailStorageSettings(patch={}){
    const mode = thumbnailGeneratorState.mode === 'custom' ? 'custom' : 'source';
    const directory = String(document.getElementById('thumbnailDirectory')?.value || thumbnailGeneratorState.directory || '').trim();
    if(mode === 'custom' && !directory && patch.format === undefined) return null;
    const expectedVersion = Number(thumbnailGeneratorState.revision || 1);
    const data = await apiJsonResponse(assetManagerApi.updateThumbnailSettings({mode,directory,...patch,expected_version:expectedVersion}));
    applyThumbnailSettingsSnapshot(data, {revision:Number(data.revision || expectedVersion + 1)});
    if(data.cache_directory) setStatus(`缓存目录已就绪：${data.cache_directory}`);
    return data;
}

function thumbnailGeneratorRequest(){
    const ids = thumbnailGeneratorAssetIds();
    const mode = thumbnailGeneratorState.mode === 'custom' ? 'custom' : 'source';
    const directory = String(document.getElementById('thumbnailDirectory')?.value || thumbnailGeneratorState.directory || '').trim();
    const transcodeVideos = Boolean(document.getElementById('thumbnailTranscodeVideos')?.checked);
    if(mode === 'custom' && !directory){
        thumbnailGeneratorState.error = '请选择或输入缓存根目录';
        if(storageSettingsState.open) renderStorageSettingsModal();
        else renderThumbnailGeneratorModal();
        return null;
    }
    // 后端按已保存的设置落盘；界面上的目录还没确认切换时必须先问旧缓存去处。
    if(mode !== (thumbnailGeneratorState.savedMode || 'source')
        || (mode === 'custom' && pathCompareKey(directory) !== pathCompareKey(thumbnailGeneratorState.savedDirectory || ''))){
        openThumbnailCacheSwitchDialog(mode, directory);
        setStatus('缓存目录尚未切换，请先选择原缓存的处理方式');
        return null;
    }
    return {
        ids, mode, directory, transcodeVideos,
        payload:{asset_ids:ids, mode, directory, width:256, transcode_videos:transcodeVideos, replace_existing:true},
    };
}

function thumbnailGeneratorResultText(result={}, prefix='缩略图完成'){
    const videoText = `；MP4 新转码 ${Number(result.transcoded || 0)}，已有 ${Number(result.transcode_cached || 0)}，失败 ${Number(result.transcode_failed || 0)}`;
    return `${prefix}：新生成 ${Number(result.generated || 0)}，已有 ${Number(result.cached || 0)}，失败 ${Number(result.failed || 0)}，跳过 ${Number(result.skipped || 0)}${videoText}`;
}

function isThumbnailCacheBlockError(error){
    return THUMBNAIL_CACHE_BLOCK_CODES.includes(String(error?.code || ''));
}

// 缓存目录被拒时的提示块：说清「写哪个目录失败、为什么、可以怎么做」。
function thumbnailCacheBlock(error, payload, ids=[], transcodeVideos=false){
    if(!isThumbnailCacheBlockError(error)) return null;
    return {
        code:String(error.code || ''),
        message:String(error.message || '缓存目录无法写入'),
        directory:String(thumbnailGeneratorState.directory || ''),
        canGrant:canManageAllowedRoots(),
        payload:payload ? {...payload} : null,
        ids:Array.isArray(ids) ? [...ids] : [],
        transcodeVideos:Boolean(transcodeVideos),
    };
}

function renderThumbnailCacheBlock(){
    const block = thumbnailGeneratorState.cacheBlocked;
    if(!block) return '';
    const busy = thumbnailGeneratorState.grantingRoot;
    const directory = block.directory || '所选目录';
    const actions = block.canGrant
        ? `<div class="thumbnail-cache-block-actions"><button type="button" class="hw-btn hw-btn-gold" data-thumbnail-cache-grant ${busy ? 'disabled' : ''}>${busy ? '正在授权…' : '授权资源文件夹并重试'}</button><button type="button" class="hw-btn" data-thumbnail-cache-cancel ${busy ? 'disabled' : ''}>取消</button></div>`
        : `<small class="thumbnail-cache-block-hint">请联系管理员授权该资源文件夹后重试。</small>`;
    return `<div class="thumbnail-cache-block" data-thumbnail-cache-block><div class="thumbnail-cache-block-text"><strong>无法写入 ${escapeHtml(directory)}</strong><span>${escapeHtml(block.message)}</span></div>${actions}</div>`;
}

function renderThumbnailCacheHost(){
    if(thumbnailGeneratorState.open) renderThumbnailGeneratorModal();
    else renderStorageSettingsModal();
}

export { thumbnailCacheDirectoryIsInsideLibrary, updateThumbnailCacheExclusionHint, thumbnailCacheTargetText, renderAssetThumbnailCacheDirectoryBody, renderThumbnailFormatOptions, renderJxlLosslessTranscodeSettingsBody, loadJxlTranscodeScan, pollJxlTranscodeJob, startJxlLosslessTranscode, cancelJxlLosslessTranscode, refreshThumbnailCacheStats, ensureThumbnailCacheRootAllowed, saveThumbnailCacheDirectory, thumbnailCacheGrantSuffix, applyThumbnailSettingsSnapshot, thumbnailCacheSwitchResultText, renderThumbnailCacheSwitchDialog, openThumbnailCacheSwitchDialog, cancelThumbnailCacheSwitch, confirmThumbnailCacheSwitch, commitThumbnailSettingsChange, applyThumbnailCacheDirectoryField, thumbnailGeneratorAssetIds, persistThumbnailStorageSettings, thumbnailGeneratorRequest, thumbnailGeneratorResultText, isThumbnailCacheBlockError, thumbnailCacheBlock, renderThumbnailCacheBlock, renderThumbnailCacheHost };
