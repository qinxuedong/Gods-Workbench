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

import { settingsState, directoryScanState, directoryScheduleState } from './settings-state.js';
import { loadAssetRackRegisteredFolders, storageKindEntries } from './settings-storage.js';
import { normalizeLocalCaptionSettings, writeLocalCaptionSettings } from './settings-preferences.js';
import { renderGlobalDirectorySettings, renderStorageSettingsModal, syncStorageSettingsInputsToState } from './settings-directory-browser.js';
import { saveDirectoryScheduleSettings } from './settings-index-jobs-render.js';
import { AVATAR_PLATFORM_LABELS, AVATAR_SUPPORTED_PLATFORMS, activeAssetClassFilter, activeAssetLibraryId, activeLocalLibraryKind, activeLocalUploadClassFilter, apiJsonResponse, apiProviders, assetAiSettingsState, assetClassificationChips, assetClassifyBusy, assetLibrary, avatarRegisterProvider, canManageAllowedRoots, escapeAttr, escapeHtml, findAssetItem, loadLocalAssets, localAutoClassify, localCaptionModel, localCaptionProvider, localClassifyBusy, localClassifyPrompt, refreshRegistryAssets, render, setAssetAiSettingsState, setAssetClassifyBusy, setAssetLibrary, setLocalAutoClassify, setLocalClassifyBusy, setRegistryRegisteredFoldersLoaded, setSelectedAssetId, setSelectedLocalUploadId, setStatus } from '../asset-manager.js';
import assetManagerApi from './api.js';
import assetManagerHttp from './http.js';
import { selectedAssetImageItems } from './organize-batch-ops.js';
import { selectedLocalUploadImageItems } from './upload.js';

function storageKindExists(kind){ return storageKindEntries().some(item => item.key === kind); }

async function setAssetAiAutoClassify(enabled){
    if(assetAiSettingsState.saving) return;
    syncStorageSettingsInputsToState();
    if(enabled && (!localCaptionProvider || !localCaptionModel)){
        setLocalAutoClassify(false);
        writeLocalCaptionSettings();
        setAssetAiSettingsState({...assetAiSettingsState, message:'请先配置可用的平台和模型'});
        renderStorageSettingsModal();
        setStatus('请先配置 AI 分类平台和模型');
        return;
    }
    const previous = localAutoClassify;
    setLocalAutoClassify(Boolean(enabled));
    writeLocalCaptionSettings();
    setAssetAiSettingsState({...assetAiSettingsState, saving:true, message:enabled ? '正在启动后台分类…' : '正在停止后台分类…'});
    renderStorageSettingsModal();
    try {
        if(enabled){
            const queued = await apiJsonResponse(assetManagerApi.startAssetClassificationBackground({
                provider:localCaptionProvider,
                model:localCaptionModel,
                prompt:localClassifyPrompt || '',
            }));
            const task = queued.task || null;
            setAssetAiSettingsState({...assetAiSettingsState, saving:false, backgroundTaskId:task?.id || '', message:'后台分类已启动'});
            setStatus('AI 智能分类已启动，可在任务中心查看进度');
            if(task?.id) pollAssetClassificationJob(task.id);
        } else {
            await apiJsonResponse(assetManagerApi.stopAssetClassificationBackground());
            setAssetAiSettingsState({...assetAiSettingsState, saving:false, backgroundTaskId:'', message:'后台分类已停止'});
            setStatus('AI 智能分类已停止');
        }
    } catch(err){
        setLocalAutoClassify(previous);
        writeLocalCaptionSettings();
        setAssetAiSettingsState({...assetAiSettingsState, saving:false, message:err.message || (enabled ? '启动失败' : '停止失败')});
        throw err;
    } finally {
        renderStorageSettingsModal();
    }
}

async function pollAssetClassificationJob(taskId){
    if(!taskId) return;
    try {
        const data = await apiJsonResponse(assetManagerApi.getAssetClassificationJob(taskId));
        const task = data.task || {};
        const progress = task.progress || {};
        if(['queued','running'].includes(task.status)){
            setStatus(`AI 分类后台执行中：${Number(progress.processed || 0)} / ${Number(progress.total || 0)}`);
            window.setTimeout(() => pollAssetClassificationJob(taskId), 1800);
            return;
        }
        if(task.status === 'succeeded'){
            await refreshRegistryAssets(false).catch(() => null);
            setStatus(`AI 分类完成：新增 ${Number(progress.classified || 0)} 张，失败 ${Number(progress.failed || 0)} 张`);
        } else if(task.status === 'cancelled') setStatus('AI 智能分类已停止');
        else setStatus(task.error || 'AI 分类后台任务失败');
    } catch(_) {}
}

function renderClassificationChips(item, limit=10, options={}){
    const chips = assetClassificationChips(item, limit);
    const kind = options.kind || '';
    const libAttr = options.libraryId ? ` data-asset-class-lib="${escapeAttr(options.libraryId)}"` : '';
    const activeKey = kind === 'localup' ? activeLocalUploadClassFilter : kind === 'asset' ? activeAssetClassFilter : '';
    return chips.length
        ? `<div class="classification-chips">${chips.map(chip => {
            const filterAttr = kind === 'localup'
                ? ` data-localup-class-filter="${escapeAttr(chip.key)}"`
                : kind === 'asset'
                    ? ` data-asset-class-filter="${escapeAttr(chip.key)}"${libAttr}`
                    : '';
            return `<button class="${activeKey === chip.key ? 'active' : ''}" type="button"${filterAttr} title="${escapeAttr(chip.label)}">${escapeHtml(chip.tag)}</button>`;
        }).join('')}</div>`
        : '';
}

function providerAvatarPlatform(p){
    const proto = String(p?.protocol || '').toLowerCase();
    const base = String(p?.base_url || '').toLowerCase();
    if(proto === 'apimart' || base.includes('apimart.ai')) return 'apimart';
    if(proto === 'volcengine') return 'volcengine';
    return '';
}

function providerAvatarSupported(p){
    return AVATAR_SUPPORTED_PLATFORMS.includes(providerAvatarPlatform(p));
}

function avatarPlatformLabel(platform){
    return AVATAR_PLATFORM_LABELS[String(platform || '')] || String(platform || '平台');
}

// 列出 API 设置里所有启用的 provider 作为认证候选（以 API 设置为中心，由用户自己选平台）；
// 不支持的平台也列出，在下拉里标注「待接入」，避免用户以为漏了。
function avatarCandidateProviders(){
    return (apiProviders || []).filter(p => p && p.enabled !== false);
}

function activeAvatarProvider(){
    const list = avatarCandidateProviders();
    if(!list.length) return null;
    return list.find(p => p.id === avatarRegisterProvider)
        || list.find(p => providerAvatarSupported(p))
        || list[0];
}

function avatarProviderOptionLabel(p){
    const name = p.name || p.id;
    const platform = providerAvatarPlatform(p);
    if(!platform) return `${name}（暂不支持，待接入）`;
    if(!providerAvatarSupported(p)) return `${name}（${avatarPlatformLabel(platform)}·待接入）`;
    return `${name}（${avatarPlatformLabel(platform)}）`;
}

// 找出某平台当前可用的 provider_id（优先注册时记录的，其次同平台任一启用 provider）
function avatarProviderIdForPlatform(platform, preferredId=''){
    const list = avatarCandidateProviders();
    if(preferredId && list.some(p => p.id === preferredId)) return preferredId;
    const match = list.find(p => providerAvatarPlatform(p) === platform);
    return match ? match.id : '';
}

function resetAssetRackDirectoryIndex(){
    settingsState.assetRackDirectoryIndexPromise = null;
    setRegistryRegisteredFoldersLoaded(false);
}

async function ensureAssetRackDirectoryIndex(){
    // 文件夹摘要由后端聚合，避免为了目录树自动拉取整库素材。
    if(settingsState.assetRackDirectoryIndexPromise) return settingsState.assetRackDirectoryIndexPromise;
    const request = loadAssetRackRegisteredFolders();
    settingsState.assetRackDirectoryIndexPromise = request;
    await request;
    return request;
}

function renderAvatarRegistrationCard(item, platform, reg, busy){
    const status = String(reg.status || '');
    const tag = `<span class="avatar-platform-tag">${escapeHtml(avatarPlatformLabel(platform))}</span>`;
    const providerId = avatarProviderIdForPlatform(platform, reg.provider_id || '');
    const provAttr = `data-avatar-prov="${escapeAttr(providerId)}"`;
    if(status === 'Active' && reg.asset_uri){
        return `<div class="avatar-card registered">
            <div class="avatar-head"><i data-lucide="badge-check"></i><span>已认证可用</span>${tag}</div>
            <div class="avatar-uri" title="只能在 ${escapeAttr(avatarPlatformLabel(platform))} 平台的视频生成中通过 @ 调用">${escapeHtml(reg.asset_uri)}</div>
            <div class="asset-tools">
                <button class="hw-btn" type="button" data-avatar-copy="${escapeAttr(reg.asset_uri)}"><i data-lucide="copy"></i><span>复制 asset:// 地址</span></button>
                <button class="hw-btn" type="button" data-avatar-register="${escapeAttr(item.id)}" ${provAttr} ${busy ? 'disabled' : ''}><i data-lucide="refresh-cw"></i><span>${busy ? '处理中…' : '重新注册'}</span></button>
            </div>
        </div>`;
    }
    if(status === 'Processing'){
        return `<div class="avatar-card processing">
            <div class="avatar-head"><i data-lucide="loader"></i><span>审核中</span>${tag}</div>
            <div class="avatar-hint">已提交到 ${escapeHtml(avatarPlatformLabel(platform))} 审核（任务 ${escapeHtml(reg.task_id || '')}），通过后会自动生成 asset:// 地址。审核通常需要几十秒到几分钟。</div>
            <div class="asset-tools">
                <button class="hw-btn hw-btn-gold" type="button" data-avatar-check="${escapeAttr(item.id)}" ${provAttr} ${busy ? 'disabled' : ''}><i data-lucide="refresh-cw"></i><span>${busy ? '查询中…' : '刷新审核状态'}</span></button>
            </div>
        </div>`;
    }
    return `<div class="avatar-card failed">
        <div class="avatar-head"><i data-lucide="x-circle"></i><span>审核未通过</span>${tag}</div>
        <div class="avatar-hint warn">${escapeHtml(reg.detail || '审核未通过，请更换素材后重试。')}</div>
        <div class="asset-tools">
            <button class="hw-btn" type="button" data-avatar-register="${escapeAttr(item.id)}" ${provAttr} ${busy ? 'disabled' : ''}><i data-lucide="refresh-cw"></i><span>${busy ? '处理中…' : '重新提交'}</span></button>
        </div>
    </div>`;
}

function renderAvatarSection(item){
    const busy = settingsState.avatarBusyId === item.id;
    const regs = (item.registrations && typeof item.registrations === 'object') ? item.registrations : {};
    const cards = Object.keys(regs)
        .filter(platform => regs[platform] && regs[platform].task_id)
        .map(platform => renderAvatarRegistrationCard(item, platform, regs[platform], busy))
        .join('');
    const providers = avatarCandidateProviders();
    if(!providers.length){
        return `<div class="avatar-section">
            ${cards}
            <div class="avatar-head"><i data-lucide="user-round-cog"></i><span>注册为真人/数字人</span></div>
            <div class="avatar-hint">未检测到可用平台。请先在「API 平台管理」中添加并启用 API 平台（如 APIMart）并填写 Key。</div>
        </div>`;
    }
    const selected = activeAvatarProvider();
    const selPlatform = providerAvatarPlatform(selected);
    const supported = providerAvatarSupported(selected);
    const noKey = selected && selected.has_key === false;
    const alreadyRegistered = supported && regs[selPlatform] && regs[selPlatform].task_id;
    const select = `<select class="avatar-provider-select" data-avatar-provider>${providers.map(p => `<option value="${escapeAttr(p.id)}" ${p.id === selected?.id ? 'selected' : ''}>${escapeHtml(avatarProviderOptionLabel(p))}</option>`).join('')}</select>`;
    let registerUI;
    if(!supported){
        registerUI = `<div class="avatar-hint">认证是跨平台功能，但「${escapeHtml(selPlatform ? avatarPlatformLabel(selPlatform) : (selected?.name || selected?.id || '该平台'))}」的资产认证 API 尚未接入（待接入）。请选择已支持的平台，或继续使用官方控制台认证。</div>${select}`;
    } else {
        registerUI = `
            <div class="avatar-hint">提交到 ${escapeHtml(avatarPlatformLabel(selPlatform))} 私域素材审核，通过后生成 asset:// 地址，可在该平台的视频生成中通过 @ 直接调用（一个素材可注册到多个平台，平台间互相隔离）。</div>
            ${select}
            ${noKey ? '<div class="avatar-hint warn">该平台尚未配置 API Key。</div>' : ''}
            ${alreadyRegistered ? '<div class="avatar-hint">该平台已注册，再次提交会覆盖该平台的认证。</div>' : ''}
            <button class="hw-btn hw-btn-gold" type="button" data-avatar-register="${escapeAttr(item.id)}" data-avatar-prov="${escapeAttr(selected?.id || '')}" ${busy || noKey ? 'disabled' : ''}><i data-lucide="user-round-plus"></i><span>${busy ? '注册中，请稍候…' : (alreadyRegistered ? '重新注册到该平台' : '注册并等待审核')}</span></button>`;
    }
    return `<div class="avatar-section">
        ${cards}
        <div class="avatar-head"><i data-lucide="user-round-cog"></i><span>注册到平台</span></div>
        ${registerUI}
    </div>`;
}

async function runLocalUploadClassifySelected(){
    const images = selectedLocalUploadImageItems();
    if(!images.length || localClassifyBusy) return;
    normalizeLocalCaptionSettings();
    if(!localCaptionProvider || !localCaptionModel){
        setStatus('请先在”API 设置”配置平台，再到”资产设置 → AI 分类设置”选择模型');
        return;
    }
    setLocalClassifyBusy(true);
    render();
    setStatus(`正在智能分类 ${images.length} 张本地图片...`);
    try {
        const data = await apiJsonResponse(assetManagerApi.classifyLocalAssets({
                kind:activeLocalLibraryKind(),
                names:images.map(item => item.file || item.id),
                provider:localCaptionProvider,
                model:localCaptionModel,
                prompt:(localClassifyPrompt || '').trim()
        }));
        await loadLocalAssets();
        if(images[0]?.id) setSelectedLocalUploadId(images[0].id);
        render();
        const failed = (data.items || []).filter(item => !item.ok);
        setStatus(failed.length ? `处理完成 ${data.count || 0} 张，${failed.length} 张失败：${failed[0].error || '分类失败'}` : `处理完成 ${data.count || images.length} 张图片`);
    } catch(err) {
        setStatus(err.message || '智能分类失败');
    } finally {
        setLocalClassifyBusy(false);
        render();
    }
}

async function runAssetClassifySelected(){
    const images = selectedAssetImageItems();
    if(!images.length || assetClassifyBusy) return;
    normalizeLocalCaptionSettings();
    if(!localCaptionProvider || !localCaptionModel){
        setStatus('请先在”API 设置”配置平台，再到”资产设置 → AI 分类设置”选择模型');
        return;
    }
    setAssetClassifyBusy(true);
    render();
    setStatus(`正在智能分类 ${images.length} 张资产图片...`);
    try {
        const data = await apiJsonResponse(assetManagerApi.classifyAssetLibraryItems({
                library_id:activeAssetLibraryId,
                ids:images.map(item => item.id),
                provider:localCaptionProvider,
                model:localCaptionModel,
                prompt:(localClassifyPrompt || '').trim()
        }));
        setAssetLibrary(data.library || assetLibrary);
        if(images[0]?.id) setSelectedAssetId(images[0].id);
        render();
        const failed = (data.items || []).filter(item => !item.ok);
        setStatus(failed.length ? `处理完成 ${data.count || 0} 张，${failed.length} 张失败：${failed[0].error || '分类失败'}` : `处理完成 ${data.count || images.length} 张资产图片`);
    } catch(err) {
        setStatus(err.message || '智能分类失败');
    } finally {
        setAssetClassifyBusy(false);
        render();
    }
}

async function registerAssetAvatar(id, providerId=''){
    const item = findAssetItem(id);
    if(!item) return;
    const provider = (providerId && (apiProviders || []).find(p => p.id === providerId)) || activeAvatarProvider();
    if(!provider){ setStatus('请先在 API 平台管理中添加并启用 API 平台'); return; }
    if(!providerAvatarSupported(provider)){ setStatus(`「${avatarPlatformLabel(providerAvatarPlatform(provider))}」的资产认证 API 尚未接入`); return; }
    if(settingsState.avatarBusyId) return;
    settingsState.avatarBusyId = id;
    setSelectedAssetId(id);
    render();
    setStatus(`正在上传素材并提交 ${avatarPlatformLabel(providerAvatarPlatform(provider))} 审核…`);
    try {
        const data = await apiJsonResponse(assetManagerApi.registerAssetAvatar(id, {
            library_id:activeAssetLibraryId,
            provider_id:provider.id,
        }));
        setAssetLibrary(data.library || assetLibrary);
        setStatus(`已提交审核，正在等待 ${avatarPlatformLabel(providerAvatarPlatform(provider))} 通过…`);
        scheduleAvatarPoll(id, provider.id);
    } catch(err) {
        setStatus(err.message || '数字人提交失败');
    } finally {
        settingsState.avatarBusyId = '';
        render();
    }
}

function avatarRegistrationOf(item, platform){
    const regs = (item && item.registrations && typeof item.registrations === 'object') ? item.registrations : {};
    return regs[platform] || null;
}

async function checkAssetAvatarStatus(id, silent=false, providerId=''){
    const item = findAssetItem(id);
    if(!item) return;
    const provider = (providerId && (apiProviders || []).find(p => p.id === providerId)) || activeAvatarProvider();
    if(!provider) return;
    const platform = providerAvatarPlatform(provider);
    const reg = avatarRegistrationOf(item, platform);
    if(!reg || !reg.task_id) return;
    if(!silent){ settingsState.avatarBusyId = id; render(); setStatus('正在查询审核状态…'); }
    try {
        const data = await apiJsonResponse(assetManagerApi.checkAssetAvatarStatus(id, {
            library_id:activeAssetLibraryId,
            provider_id:provider.id,
        }));
        setAssetLibrary(data.library || assetLibrary);
        const newReg = (data.item?.registrations && data.item.registrations[platform]) || {};
        const status = newReg.status || '';
        if(status === 'Active') setStatus('审核通过，已生成 asset:// 地址，可在视频生成中通过 @ 调用');
        else if(status === 'Failed') setStatus(newReg.detail || '审核未通过');
        else { setStatus('仍在审核中，稍后会自动刷新…'); scheduleAvatarPoll(id, provider.id); }
    } catch(err) {
        if(!silent) setStatus(err.message || '查询审核状态失败');
    } finally {
        settingsState.avatarBusyId = '';
        render();
    }
}

function scheduleAvatarPoll(id, providerId){
    setTimeout(() => {
        const item = findAssetItem(id);
        const provider = (apiProviders || []).find(p => p.id === providerId);
        if(!item || !provider) return;
        const reg = avatarRegistrationOf(item, providerAvatarPlatform(provider));
        if(reg && reg.task_id && reg.status === 'Processing'){
            checkAssetAvatarStatus(id, true, providerId);
        }
    }, 6000);
}

function ensureDirectoryScanBindings(){
    if(settingsState.directoryScanBindingsReady || typeof document === 'undefined' || typeof document.addEventListener !== 'function') return;
    settingsState.directoryScanBindingsReady = true;
    document.addEventListener('click', event => {
        const target = event.target?.closest?.('[data-directory-scan-all],[data-directory-scan-root],[data-directory-schedule-save],[data-directory-schedule-reload]');
        if(!target) return;
        event.preventDefault?.();
        if(target.closest?.('[data-directory-scan-all]')){ void submitDirectoryScan(''); return; }
        const rootScanButton = target.closest?.('[data-directory-scan-root]');
        if(rootScanButton){
            const rootId = rootScanButton.getAttribute?.('data-directory-scan-root') || rootScanButton.dataset?.directoryScanRoot || '';
            void submitDirectoryScan(rootId);
            return;
        }
        if(target.closest?.('[data-directory-schedule-save]')){ void saveDirectoryScheduleSettings(); return; }
        if(target.closest?.('[data-directory-schedule-reload]')){ directoryScheduleState.error = ''; directoryScheduleState.loaded = false; void loadDirectoryScheduleSettings(); }
    });
    document.addEventListener('change', event => {
        if(event.target?.closest?.('#directoryScanScheduleMode')) syncDirectoryScheduleFieldVisibility();
    });
}

async function submitDirectoryScan(rootId=''){
    const target = String(rootId || '');
    if(directoryScanState.submitting) return;
    directoryScanState.submitting = target ? `root:${target}` : 'all';
    directoryScanState.error = '';
    directoryScanState.message = '';
    renderGlobalDirectorySettings();
    try {
        const payload = {background:true, hash_files:true, max_files:250000};
        if(target) payload.roots = [target];
        const nonce = (globalThis.crypto && typeof globalThis.crypto.randomUUID === 'function')
            ? globalThis.crypto.randomUUID()
            : `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
        const idempotencyKey = `${target ? `directory-scan:${target}` : 'directory-scan:all'}:${nonce}`;
        const data = await apiJsonResponse(assetManagerApi.reindexAssetSource(payload, {
            headers:{'Idempotency-Key': idempotencyKey}
        }));
        const jobId = data?.job_id || data?.job?.job_id || '';
        directoryScanState.message = target
            ? `已提交该资源文件夹的扫描新增任务${jobId ? `（${jobId}）` : ''}`
            : `已提交全库扫描新增任务${jobId ? `（${jobId}）` : ''}`;
        setStatus?.(directoryScanState.message);
    } catch(error) {
        directoryScanState.error = `扫描提交失败：${error?.message || error}`;
        setStatus?.(directoryScanState.error);
    } finally {
        directoryScanState.submitting = '';
        renderGlobalDirectorySettings();
    }
}

function renderDirectoryScanSettings(){
    ensureDirectoryScanBindings();
    if(!canManageAllowedRoots()) return '';
    const busy = Boolean(directoryScanState.submitting);
    const statusText = directoryScanState.error
        ? `<p class="allowed-root-error" role="alert">${escapeHtml(directoryScanState.error)}</p>`
        : directoryScanState.message
            ? `<p class="board-settings-hint directory-scan-status" role="status">${escapeHtml(directoryScanState.message)}</p>`
            : '';
    return `<section class="asset-pref-section bay-inset p-4 rounded-xl gw-settings-card" data-directory-scan-settings>
        <div class="asset-pref-title"><i data-lucide="refresh-cw"></i><span>扫描新增 / 重新扫描</span></div>
        <p class="board-settings-hint">外部新增素材后，可触发全库或单个资源文件夹的增量扫描；扫描在后台任务中执行，可在任务中心查看进度。</p>
        <div class="allowed-root-actions directory-scan-actions"><button type="button" class="hw-btn hw-btn-gold" data-directory-scan-all ${busy ? 'disabled' : ''}><i data-lucide="${directoryScanState.submitting === 'all' ? 'loader-2' : 'refresh-cw'}"></i><span>${directoryScanState.submitting === 'all' ? '正在提交…' : '全库扫描新增'}</span></button></div>
        ${statusText}
    </section>`;
}

async function loadDirectoryScheduleSettings(){
    if(directoryScheduleState.loading) return;
    directoryScheduleState.loading = true;
    directoryScheduleState.error = '';
    try {
        const data = await apiJsonResponse(assetManagerHttp.request('/api/asset-registry/scan-schedule', {
            method:'GET', credentials:'same-origin'
        }));
        directoryScheduleState.snapshot = data || null;
        directoryScheduleState.loaded = true;
    } catch(error) {
        directoryScheduleState.error = `定时扫描配置读取失败：${error?.message || error}`;
        directoryScheduleState.loaded = true;
    } finally {
        directoryScheduleState.loading = false;
        renderGlobalDirectorySettings();
    }
}

function syncDirectoryScheduleFieldVisibility(){
    if(typeof document === 'undefined' || typeof document.getElementById !== 'function') return;
    const modeEl = document.getElementById('directoryScanScheduleMode');
    if(!modeEl) return;
    const mode = String(modeEl.value || 'off');
    const dailyField = document.getElementById('directoryScanScheduleDailyField');
    const intervalField = document.getElementById('directoryScanScheduleIntervalField');
    if(dailyField) dailyField.hidden = mode !== 'daily';
    if(intervalField) intervalField.hidden = mode !== 'interval';
}

export { storageKindExists, setAssetAiAutoClassify, pollAssetClassificationJob, renderClassificationChips, providerAvatarPlatform, providerAvatarSupported, avatarPlatformLabel, avatarCandidateProviders, activeAvatarProvider, avatarProviderOptionLabel, avatarProviderIdForPlatform, resetAssetRackDirectoryIndex, ensureAssetRackDirectoryIndex, renderAvatarRegistrationCard, renderAvatarSection, runLocalUploadClassifySelected, runAssetClassifySelected, registerAssetAvatar, avatarRegistrationOf, checkAssetAvatarStatus, scheduleAvatarPoll, ensureDirectoryScanBindings, submitDirectoryScan, renderDirectoryScanSettings, loadDirectoryScheduleSettings, syncDirectoryScheduleFieldVisibility };
