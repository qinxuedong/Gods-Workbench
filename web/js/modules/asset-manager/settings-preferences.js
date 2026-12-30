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
import { openStorageSettings, renderStorageSettingsModal } from './settings-directory-browser.js';
import { renderJxlLosslessTranscodeSettingsBody, renderThumbnailFormatOptions, thumbnailGeneratorAssetIds } from './settings-thumbnails.js';
import { LOCAL_CAPTION_SETTINGS_KEY, SIGNAL_FLOW_ACCENT_FALLBACK, activeLocalLibraryKind, activeProjectId, apiJsonResponse, apiProviders, assetFileExtension, assetKind, assetLibrary, assetLibraryVersionForItem, assetPreviewAllState, copyTextToClipboard, detailViewerFileInfoCache, detailViewerState, escapeAttr, escapeHtml, findAssetItem, findLocalUpload, findWorkflowItem, loadLocalAssets, localAssets, localAutoClassify, localCaptionBusy, localCaptionModel, localCaptionPrompt, localCaptionProvider, localClassifyBusy, localClassifyPrompt, localClassifyPromptOpen, localUploadTree, normalizeRegistryAsset, registryAssets, registryFilterDefinition, registryPresets, registryStatus, render, requireExpectedVersion, selectedLocalUploadId, selectedLocalUploadIds, setAssetLibrary, setLocalAssets, setLocalCaptionBusy, setLocalCaptionModel, setLocalCaptionProvider, setLocalUploadTree, setRegistryAssets, setRegistryDetail, setRegistryPresets, setRegistryStatus, setSelectedLocalUploadId, setStatus, thumbnailGeneratorState } from '../asset-manager.js';
import assetManagerApi from './api.js';
import { loadDetailViewerFileInfo, renderDetailViewer } from './preview-inspector-render.js';
import { detailViewerFileKey, detailViewerItems, detailViewerSyncSelection, previewCacheStats, renderPreviewCacheDeletePanel } from './preview-inspector.js';
import { formatFileSize } from './formatters.js';
import { renderRegistryFeatureControl } from './legacy-pages.js';
import { selectedLocalUploadImageItems } from './upload.js';

function signalFlowAccentColor(){
    const raw = getComputedStyle(document.documentElement).getPropertyValue('--gw-info').trim(), m = raw.match(/^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i);
    return /^#[0-9a-f]{6}$/i.test(raw) ? raw : (m ? `#${m.slice(1, 4).map(v => Number(v).toString(16).padStart(2, '0')).join('')}` : SIGNAL_FLOW_ACCENT_FALLBACK);
}

function writeLocalCaptionSettings(){
    try {
        localStorage.setItem(LOCAL_CAPTION_SETTINGS_KEY, JSON.stringify({
            provider:localCaptionProvider || '',
            model:localCaptionModel || '',
            captionPrompt:localCaptionPrompt || '描述图片',
            classifyPrompt:localClassifyPrompt || '',
            autoClassify:Boolean(localAutoClassify)
        }));
    } catch(_) {}
}

function renderAssetPreviewSettingsBody(){
    const features = Array.isArray(registryStatus?.overview?.features) ? registryStatus.overview.features : [];
    const thumbnailFeature = features.find(feature => feature.id === 'thumbnail') || {id:'thumbnail',name:'自动缩略图',enabled:true};
    const state = assetPreviewAllState;
    const stats = previewCacheStats();
    const job = state.job || null;
    // 暂停中仍是「运行中」：轮询要继续，删除缓存等互斥操作也要保持禁用。
    const running = Boolean(job && ['queued','running','paused'].includes(job.status));
    const paused = job?.status === 'paused';
    const controlling = Boolean(state.controlling);
    const result = job?.result || null;
    const progress = job?.progress || {};
    const total = Number(progress.total || 0);
    const processed = Math.min(total, Number(progress.processed || 0));
    const percent = total ? Math.round(processed / total * 100) : 0;
    const busy = running || state.submitting || state.deleting;
    // 按钮态看真实缓存覆盖，而不是上一次任务状态：新增素材后应回到【全部缓存】。
    const complete = !running && stats.totalAssets > 0 && stats.cachedAssets >= stats.totalAssets;
    const primaryLabel = complete ? '重建缓存' : '全部缓存';
    const progressLabel = paused
        ? (total ? `已暂停 ${processed}/${total}` : '已暂停')
        : (total ? `正在缓存 ${processed}/${total}…` : '正在缓存…');
    const terminalLabel = job?.status === 'succeeded'
        ? (result?.mode === 'rebuild' ? '已重建' : '已完成')
        : job?.status === 'cancelled' ? '已取消'
        : job?.status === 'failed' ? '失败'
        : job?.status === 'paused' ? '已暂停'
        : '排队中';
    const confirmText = state.confirmMode === 'rebuild'
        ? `将先清空全部预览缓存，再重新生成 ${stats.totalAssets.toLocaleString('zh-CN')} 项素材的预览，会占用一定 CPU 与磁盘；确认重建？`
        : `将遍历全库 ${stats.totalAssets.toLocaleString('zh-CN')} 项素材生成预览缓存，已缓存项自动跳过；确认开始？`;
    return `<section class="asset-pref-section board-preview-settings" data-preview-cache-settings aria-busy="${busy}">
        <div class="asset-pref-title board-preview-title"><span><i data-lucide="images"></i>预览缓存</span><div class="board-preview-feature-switches">${renderRegistryFeatureControl(thumbnailFeature)}</div></div>
        <p class="board-settings-hint">为全库素材后台生成预览图，适合离线前预热。已缓存的素材会自动跳过，不重复解码。</p>
        <div class="thumbnail-cache-summary board-thumbnail-summary"><span><i data-lucide="database"></i>全库 ${stats.totalAssets.toLocaleString('zh-CN')} 项 · 已缓存 ${stats.cachedAssets.toLocaleString('zh-CN')} 项 · 占用 ${escapeHtml(formatFileSize(stats.bytes))}</span><small>默认按 256px 宽度预热，与网格预览一致</small></div>
        ${renderThumbnailFormatOptions()}${thumbnailGeneratorState.error ? `<div class="thumbnail-cache-error board-thumbnail-error" role="alert">${escapeHtml(thumbnailGeneratorState.error)}</div>` : ''}
        ${!stats.available ? `<div class="thumbnail-cache-error board-thumbnail-error" role="alert">缓存目录当前不可用，请先在下方重新选择缓存目录。</div>` : ''}
        ${job ? `<div class="thumbnail-cache-summary board-thumbnail-summary" role="status" aria-live="polite"><span>${escapeHtml(running ? progressLabel : terminalLabel)}${result ? ` · 新增 ${Number(result.generated || 0)} 项 · 跳过 ${Number(result.skipped || 0)} 项 · 失败 ${Number(result.failed || 0)} 项 · 耗时 ${Number(result.elapsed_seconds || 0)} 秒` : ''}</span>${total && running ? `<progress class="board-preview-all-progress" max="${Math.max(1, total)}" value="${processed}" aria-label="预览缓存进度" title="${percent}%"></progress>` : ''}</div>` : ''}
        ${state.confirming ? `<p class="board-settings-hint">${escapeHtml(confirmText)}</p>` : ''}
        ${state.error ? `<div class="thumbnail-cache-error board-thumbnail-error" role="alert">${escapeHtml(state.error)}</div>` : ''}
        ${state.notice ? `<div class="thumbnail-cache-summary board-thumbnail-summary" role="status"><span><i data-lucide="check-circle"></i>${escapeHtml(state.notice)}</span></div>` : ''}
        ${state.deleteOpen ? renderPreviewCacheDeletePanel() : `<div class="board-thumbnail-actions">
            <button class="hw-btn hw-btn-danger" type="button" data-preview-cache-delete ${busy ? 'disabled' : ''}><i data-lucide="trash-2"></i><span>${state.deleting ? '正在删除…' : '删除缓存'}</span></button>
            ${running
                ? `<button class="hw-btn" type="button" data-preview-all-pause ${controlling ? 'disabled' : ''}><i data-lucide="${paused ? 'play' : 'pause'}"></i><span>${paused ? '继续' : '暂停'}</span></button>
                   <button class="hw-btn hw-btn-danger" type="button" data-preview-all-stop ${controlling ? 'disabled' : ''}><i data-lucide="ban"></i><span>取消</span></button>`
                : state.confirming
                ? `<button class="hw-btn" type="button" data-preview-all-cancel ${state.submitting ? 'disabled' : ''}>取消</button>
                   <button class="hw-btn hw-btn-gold" type="button" data-preview-all-confirm ${state.submitting ? 'disabled' : ''}><i data-lucide="${state.submitting ? 'loader-2' : 'check'}"></i><span>${state.submitting ? '正在提交…' : '确认'}</span></button>`
                : `<button class="hw-btn hw-btn-gold" type="button" data-preview-all-start data-preview-all-mode="${complete ? 'rebuild' : 'fill'}" ${busy || !stats.totalAssets ? 'disabled' : ''}><i data-lucide="${complete ? 'refresh-cw' : 'download-cloud'}"></i><span>${primaryLabel}</span></button>`}
        </div>`}
        <div class="board-settings-divider" aria-hidden="true"></div>
        ${renderJxlLosslessTranscodeSettingsBody()}
    </section>`;
}

function renderAssetVideoSettingsBody(){
    const features = Array.isArray(registryStatus?.overview?.features) ? registryStatus.overview.features : [];
    const storyboardFeature = features.find(feature => feature.id === 'video_storyboard') || {id:'video_storyboard',name:'视频九宫格缩略图',enabled:false};
    const ids = thumbnailGeneratorAssetIds();
    const busy = thumbnailGeneratorState.loading || thumbnailGeneratorState.generating || thumbnailGeneratorState.deleting || thumbnailGeneratorState.deletingStoryboards || thumbnailGeneratorState.generatingStoryboards || thumbnailGeneratorState.submittingBackground;
    return `<section class="asset-pref-section board-video-settings" data-board-video-settings>
        <div class="asset-pref-title board-preview-title"><span><i data-lucide="film"></i>视频</span><div class="board-preview-feature-switches">${renderRegistryFeatureControl(storyboardFeature)}</div></div>
        <p class="board-settings-hint">视频九宫格按总时长九等分抽取 9 帧（首帧、尾帧与 7 个中间帧），由服务端合成为一张 3×3 单图，宽边不超过 2160px。</p>
        <label class="thumbnail-video-transcode board-thumbnail-transcode"><input id="thumbnailTranscodeVideos" type="checkbox" ${thumbnailGeneratorState.transcodeVideos ? 'checked' : ''}><span><strong>视频同时转码</strong><small>生成 H.264 MP4，与缩略图共用当前缓存目录。</small></span></label>
        <div class="board-settings-divider" aria-hidden="true"></div>
        ${renderAssetProxySettingsBody()}
        <div class="board-thumbnail-actions"><button class="hw-btn" type="button" data-board-storyboard-generate ${busy || !ids.length ? 'disabled' : ''}><i data-lucide="${thumbnailGeneratorState.generatingStoryboards ? 'loader-2' : 'grid-3x3'}"></i><span>${thumbnailGeneratorState.generatingStoryboards ? '正在生成…' : `生成九宫格 ${ids.length}`}</span></button><button class="hw-btn hw-btn-danger" type="button" data-board-storyboard-delete ${busy || !ids.length ? 'disabled' : ''}><i data-lucide="grid-3x3"></i><span>${thumbnailGeneratorState.deletingStoryboards ? '正在删除…' : `删除九宫格 ${ids.length}`}</span></button></div>
    </section>`;
}

function applyAssetProxySettings(policy={}){
    settingsState.assetProxySettingsState = {
        ...settingsState.assetProxySettingsState,
        enabled:Boolean(policy.enabled),
        autoQueue:Boolean(policy.auto_queue),
        maxWidth:Number(policy.max_width || 960),
        maxHeight:Number(policy.max_height || 540),
        loading:false,
        saving:false,
        message:'已加载',
    };
}

function renderAssetProxySettingsBody(){
    const state = settingsState.assetProxySettingsState;
    const dimensions = `${state.maxWidth}x${state.maxHeight}`;
    const scope = state.projectId ? `项目覆盖 · ${state.projectId}` : '全局默认';
    return `<div class="board-proxy-settings" data-board-proxy-settings>
        <div class="asset-pref-title"><i data-lucide="film"></i><span>代理设置</span><small>${escapeHtml(state.loading ? '正在读取…' : state.saving ? '正在保存…' : state.message || scope)}</small></div>
        <p class="board-settings-hint">为超过预设尺寸的视频生成 H.264 / MP4 工作副本，媒体预览优先使用可用代理。</p>
        <div class="board-proxy-grid">
            <label class="board-proxy-switch"><input id="boardProxyEnabled" type="checkbox" ${state.enabled ? 'checked' : ''} ${state.loading || state.saving ? 'disabled' : ''}><span><strong>自动生成代理</strong><small>入库后只为超过预设尺寸的视频创建持久任务</small></span></label>
            <label class="storage-dir-row board-proxy-field"><span>最大尺寸</span><select id="boardProxyDimensions" ${state.loading || state.saving ? 'disabled' : ''}><option value="640x360" ${dimensions === '640x360' ? 'selected' : ''}>640 x 360</option><option value="960x540" ${dimensions === '960x540' ? 'selected' : ''}>960 x 540</option><option value="1280x720" ${dimensions === '1280x720' ? 'selected' : ''}>1280 x 720</option></select></label>
            <label class="board-proxy-switch"><input id="boardProxyAutoQueue" type="checkbox" ${state.autoQueue ? 'checked' : ''} ${state.loading || state.saving ? 'disabled' : ''}><span><strong>自动入队</strong><small>关闭后仅保留策略，需从素材动作手动提交</small></span></label>
            <div class="board-proxy-profile"><span>编码配置</span><strong>H.264 / MP4</strong><small>${escapeHtml(scope)}</small></div>
        </div>
        <div class="storage-settings-actions inline"><button class="hw-btn hw-btn-gold" type="button" data-board-proxy-save ${state.loading || state.saving ? 'disabled' : ''}><i data-lucide="save"></i><span>${state.saving ? '正在保存…' : '保存代理设置'}</span></button></div>
    </div>`;
}

async function saveAssetProxySettings(){
    const [maxWidth,maxHeight] = String(document.getElementById('boardProxyDimensions')?.value || '960x540').split('x').map(Number);
    const payload = {project_id:settingsState.assetProxySettingsState.projectId, enabled:Boolean(document.getElementById('boardProxyEnabled')?.checked), auto_queue:Boolean(document.getElementById('boardProxyAutoQueue')?.checked), max_width:maxWidth, max_height:maxHeight};
    settingsState.assetProxySettingsState = {...settingsState.assetProxySettingsState, saving:true, message:'正在保存…'};
    renderStorageSettingsModal();
    try {
        applyAssetProxySettings(await apiJsonResponse(assetManagerApi.updateAssetProxySettings(payload)));
        setStatus('视频代理设置已保存');
    } catch(error){
        settingsState.assetProxySettingsState = {...settingsState.assetProxySettingsState, saving:false, message:error.message || '保存失败'};
        setStatus(error.message || '视频代理设置保存失败');
    }
    renderStorageSettingsModal();
}

function localCaptionProviders(){
    return (apiProviders || []).filter(p => p && p.enabled !== false && Array.isArray(p.chat_models) && p.chat_models.length);
}

function normalizeLocalCaptionSettings(){
    const providers = localCaptionProviders();
    const beforeProvider = localCaptionProvider;
    const beforeModel = localCaptionModel;
    if(!providers.length){
        setLocalCaptionProvider('');
        setLocalCaptionModel('');
        if(beforeProvider || beforeModel) writeLocalCaptionSettings();
        return;
    }
    let provider = providers.find(p => p.id === localCaptionProvider) || providers[0];
    setLocalCaptionProvider(provider.id || '');
    const models = (provider.chat_models || []).filter(Boolean);
    if(!models.includes(localCaptionModel)) setLocalCaptionModel(models[0] || '');
    if(beforeProvider !== localCaptionProvider || beforeModel !== localCaptionModel) writeLocalCaptionSettings();
}

function localCaptionModels(){
    normalizeLocalCaptionSettings();
    const provider = localCaptionProviders().find(p => p.id === localCaptionProvider);
    return (provider?.chat_models || []).filter(Boolean);
}

function renderLocalCaptionTools(imageCount){
    normalizeLocalCaptionSettings();
    const providers = localCaptionProviders();
    const models = localCaptionModels();
    const captionDisabled = !imageCount || !providers.length || !localCaptionModel || localCaptionBusy || localClassifyBusy;
    const classifyDisabled = !imageCount || !providers.length || !localCaptionModel || localCaptionBusy || localClassifyBusy;
    return `
        <div class="local-caption-tools">
            <div class="local-caption-main-row">
            <select id="localCaptionProvider" class="manage-select" title="平台" ${providers.length ? '' : 'disabled'}>
                ${providers.length ? providers.map(p => `<option value="${escapeAttr(p.id)}" ${p.id === localCaptionProvider ? 'selected' : ''}>${escapeHtml(p.name || p.id)}</option>`).join('') : '<option value="">暂无聊天平台</option>'}
            </select>
            <select id="localCaptionModel" class="manage-select" title="模型" ${models.length ? '' : 'disabled'}>
                ${models.length ? models.map(m => `<option value="${escapeAttr(m)}" ${m === localCaptionModel ? 'selected' : ''}>${escapeHtml(m)}</option>`).join('') : '<option value="">暂无模型</option>'}
            </select>
            <input id="localCaptionPrompt" class="local-caption-prompt-input" type="text" value="${escapeAttr(localCaptionPrompt || '描述图片')}" placeholder="描述图片">
            <button class="hw-btn" type="button" data-local-classify-run ${classifyDisabled ? 'disabled' : ''}><i data-lucide="${localClassifyBusy ? 'loader-2' : 'tags'}"></i><span>${localClassifyBusy ? '分类中' : '智能分类'}</span></button>
            <button class="hw-btn hw-btn-gold" type="button" data-local-caption-run ${captionDisabled ? 'disabled' : ''}><i data-lucide="${localCaptionBusy ? 'loader-2' : 'wand-sparkles'}"></i><span>${localCaptionBusy ? '反推中' : '提示词反推'}</span></button>
            <button class="hw-btn hw-btn-icon" type="button" data-local-classify-toggle title="智能分类要求"><i data-lucide="${localClassifyPromptOpen ? 'chevron-up' : 'sliders-horizontal'}"></i></button>
            </div>
            ${localClassifyPromptOpen ? `<textarea id="localClassifyPrompt" class="local-classify-prompt-input" placeholder="默认已内置室内/室外、空间、主体、光影、模特、风格、色彩等分类。这里可以追加你的分类要求，例如：增加家装风格、镜头焦段、商业用途、人物年龄段、产品材质。">${escapeHtml(localClassifyPrompt || '')}</textarea>` : ''}
        </div>
    `;
}

async function saveRegistryPreset(){
    const name = window.prompt('筛选预设名称', '新筛选预设');
    if(!String(name || '').trim()) return;
    const data = await apiJsonResponse(assetManagerApi.createRegistryPreset({name:String(name).trim(), definition:registryFilterDefinition()}));
    if(data.preset) setRegistryPresets([data.preset, ...registryPresets.filter(item => item.id !== data.preset.id)]);
    render();
    setStatus('筛选预设已保存');
}

async function runLocalUploadCaptionSelected(){
    const images = selectedLocalUploadImageItems();
    if(!images.length || localCaptionBusy) return;
    normalizeLocalCaptionSettings();
    if(!localCaptionProvider || !localCaptionModel){
        setStatus('请先在”API 设置”配置平台，再到”资产设置 → AI 分类设置”选择模型');
        return;
    }
    setLocalCaptionBusy(true);
    render();
    setStatus(`正在反推 ${images.length} 张本地图片的提示词...`);
    try {
        const data = await apiJsonResponse(assetManagerApi.captionLocalAssets({
                kind:activeLocalLibraryKind(),
                names:images.map(item => item.file || item.id),
                provider:localCaptionProvider,
                model:localCaptionModel,
                prompt:(localCaptionPrompt || '描述图片').trim() || '描述图片'
        }));
        await loadLocalAssets();
        selectedLocalUploadIds.clear();
        if(images[0]?.id) setSelectedLocalUploadId(images[0].id);
        render();
        const failed = (data.items || []).filter(item => !item.ok);
        setStatus(failed.length ? `已完成 ${data.count || 0} 张，${failed.length} 张失败：${failed[0].error || '反推失败'}` : `已反推并保存 ${data.count || images.length} 张图片提示词`);
    } catch(err) {
        setStatus(err.message || '提示词反推失败');
    } finally {
        setLocalCaptionBusy(false);
        render();
    }
}

async function runLocalUploadCaptionOne(id){
    const item = findLocalUpload(id);
    if(!item || assetKind(item) !== 'image' || localCaptionBusy || localClassifyBusy) return;
    normalizeLocalCaptionSettings();
    if(!localCaptionProvider || !localCaptionModel){
        setStatus('请先在”API 设置”配置平台，再到”资产设置 → AI 分类设置”选择模型');
        return;
    }
    setLocalCaptionBusy(true);
    setSelectedLocalUploadId(item.id);
    render();
    setStatus(`正在反推「${item.name || '本地图片'}」的提示词...`);
    try {
        const data = await apiJsonResponse(assetManagerApi.captionLocalAssets({
                kind:activeLocalLibraryKind(),
                names:[item.file || item.id],
                provider:localCaptionProvider,
                model:localCaptionModel,
                prompt:(localCaptionPrompt || '描述图片').trim() || '描述图片'
        }));
        const result = (data.items || [])[0] || null;
        if(result && !result.ok) throw new Error(result.error || '反推失败');
        await loadLocalAssets();
        setSelectedLocalUploadId(item.id);
        render();
        setStatus('已反推并保存当前图片提示词');
    } catch(err) {
        setStatus(err.message || '提示词反推失败');
    } finally {
        setLocalCaptionBusy(false);
        render();
    }
}

async function copyLocalUploadCaption(id){
    const item = findLocalUpload(id);
    if(!item || assetKind(item) !== 'image') return;
    const textarea = document.getElementById('localUploadCaptionEdit');
    const text = textarea ? textarea.value : (item.caption || '');
    if(!String(text || '').trim()){
        setStatus('当前图片暂无可复制的提示词');
        return;
    }
    const ok = await copyTextToClipboard(text);
    setStatus(ok ? '已复制提示词' : '复制失败，请手动复制');
}

async function saveLocalUploadCaption(id){
    const item = findLocalUpload(id);
    if(!item || assetKind(item) !== 'image') return;
    const textarea = document.getElementById('localUploadCaptionEdit');
    const caption = textarea ? textarea.value : (item.caption || '');
    try {
        const data = await apiJsonResponse(assetManagerApi.saveLocalAssetCaption({kind:activeLocalLibraryKind(), name:item.file || item.id, caption}));
        item.caption = data.caption || '';
        item.caption_file = data.caption_file || item.caption_file || '';
        render();
        setStatus('已保存反推提示词');
    } catch(err) {
        setStatus(err.message || '保存提示词失败');
    }
}

function openProjectProxySettings(){
    if(!activeProjectId) return;
    openStorageSettings('proxy').catch(err => setStatus(err.message || '打开视频代理设置失败'));
}

async function saveDetailViewerName(){
    const input = document.querySelector('.asset-detail-viewer [data-detail-name-input]');
    const item = detailViewerState.items[detailViewerState.index];
    if(!input || !item) return;
    let name = String(input.value || '').trim();
    if(!name){ setStatus('文件名称不能为空'); input.focus(); return; }
    const extension = assetFileExtension(item);
    const requestedExtension = (name.match(/\.([^./\\]+)$/) || [])[1] || '';
    if(extension && !requestedExtension) name = `${name}.${extension}`;
    else if(extension && requestedExtension.toLowerCase() !== extension.toLowerCase()){
        setStatus(`请保留 .${extension} 扩展名`);
        input.focus();
        return;
    }
    if(name === item.name) return;
    const source = detailViewerState.source;
    const previousFileKey = detailViewerFileKey(source, item);
    let updated = null;
    if(source === 'registry'){
        const data = await apiJsonResponse(assetManagerApi.updateRegistryAsset(item.id, {name, expected_version:requireExpectedVersion(registryStatus?.revision, '资产注册表')}));
        const nextRevision = Number(data?.revision);
        if(Number.isSafeInteger(nextRevision) && nextRevision >= 1) setRegistryStatus({...(registryStatus || {}), revision:nextRevision});
        updated = normalizeRegistryAsset(data.asset || {});
        setRegistryAssets(registryAssets.map(value => value.id === item.id ? {...value,...updated} : value));
        setRegistryDetail(updated);
    } else if(source === 'asset' || source === 'workflow'){
        const data = await apiJsonResponse(assetManagerApi.updateAssetLibraryItem(item.id, {name, expected_version:assetLibraryVersionForItem(item.id)}));
        setAssetLibrary(data.library || assetLibrary);
        updated = source === 'asset' ? findAssetItem(item.id) : findWorkflowItem(item.id);
    } else if(source === 'localup'){
        const data = await apiJsonResponse(assetManagerApi.updateLocalAsset({kind:activeLocalLibraryKind(), path:item.file || item.id, name}));
        setLocalAssets(Array.isArray(data.items) ? data.items : localAssets);
        setLocalUploadTree(data.tree || localUploadTree);
        updated = data.item || null;
        setSelectedLocalUploadId(updated?.id || updated?.file || selectedLocalUploadId);
    }
    if(!updated) return;
    detailViewerFileInfoCache.delete(previousFileKey);
    const items = detailViewerItems(source).filter(Boolean);
    const updatedId = updated.id || item.id;
    let index = items.findIndex(value => value.id === updatedId);
    if(index < 0){ items.splice(detailViewerState.index, 0, updated); index = detailViewerState.index; }
    items[index] = {...items[index], ...updated};
    delete items[index].absolute_path;
    detailViewerState.items = items;
    detailViewerState.index = index;
    detailViewerState.id = updatedId;
    detailViewerSyncSelection(source, items[index]);
    renderDetailViewer();
    loadDetailViewerFileInfo();
    setStatus('文件名称已保存');
}

async function saveDetailVideoBlobToPath(blob,filename,destination){
    if(destination?.handle){
        const writable = await destination.handle.createWritable();
        await writable.write(blob);
        await writable.close();
        return true;
    }
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url; link.download = filename;
    document.body.appendChild(link); link.click(); link.remove();
    setTimeout(() => URL.revokeObjectURL(url),1000);
    return true;
}

export { signalFlowAccentColor, writeLocalCaptionSettings, renderAssetPreviewSettingsBody, renderAssetVideoSettingsBody, applyAssetProxySettings, renderAssetProxySettingsBody, saveAssetProxySettings, localCaptionProviders, normalizeLocalCaptionSettings, localCaptionModels, renderLocalCaptionTools, saveRegistryPreset, runLocalUploadCaptionSelected, runLocalUploadCaptionOne, copyLocalUploadCaption, saveLocalUploadCaption, openProjectProxySettings, saveDetailViewerName, saveDetailVideoBlobToPath };
