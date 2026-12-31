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

import { settingsState, directoryConcurrencyState, directoryScheduleState } from './settings-state.js';
import { ensureDirectoryScanBindings, loadDirectoryScheduleSettings } from './settings-index-jobs.js';
import { renderGlobalDirectorySettings } from './settings-directory-browser.js';
import { apiJsonResponse, canManageAllowedRoots, escapeAttr, escapeHtml, setStatus } from '../asset-manager.js';
import assetManagerHttp from './http.js';

function renderDirectoryScheduleSettings(){
    ensureDirectoryScanBindings();
    if(!canManageAllowedRoots()) return '';
    const snapshot = directoryScheduleState.snapshot;
    const busy = directoryScheduleState.loading || directoryScheduleState.saving;
    let body = '';
    if(!directoryScheduleState.loaded && !directoryScheduleState.error){
        body = '<p class="board-settings-hint" role="status">正在读取定时扫描配置…</p>';
        if(!directoryScheduleState.loading) void loadDirectoryScheduleSettings();
    } else if(directoryScheduleState.error && !snapshot){
        body = `<p class="allowed-root-error" role="alert">${escapeHtml(directoryScheduleState.error)}</p><button type="button" class="hw-btn" data-directory-schedule-reload>重试读取</button>`;
    } else {
        const mode = String(snapshot?.mode || 'off');
        const dailyTime = String(snapshot?.daily_time || '02:30');
        const intervalMinutes = Number(snapshot?.interval_minutes) || 60;
        const lastOutcome = String(snapshot?.last_outcome || '');
        const lastMessage = String(snapshot?.last_message || '');
        const outcomeLabel = lastOutcome === 'submitted' ? '已提交' : lastOutcome === 'skipped_active_job' ? '已跳过' : lastOutcome === 'failed' ? '失败' : '';
        const runtimeLines = [
            snapshot?.next_run_at ? `下次触发（UTC）：${escapeHtml(String(snapshot.next_run_at))}` : '',
            snapshot?.last_triggered_at ? `上次触发（UTC）：${escapeHtml(String(snapshot.last_triggered_at))}` : '',
            lastOutcome ? `上次结果：${escapeHtml(outcomeLabel || lastOutcome)}${snapshot?.last_job_id ? `（${escapeHtml(String(snapshot.last_job_id))}）` : ''}` : '',
            lastMessage ? escapeHtml(lastMessage) : ''
        ].filter(Boolean);
        body = `
        <div class="directory-schedule-form">
            <label class="storage-dir-row"><span>扫描模式</span><select id="directoryScanScheduleMode" data-gw-select class="gw-native-select-input" ${busy ? 'disabled' : ''}>
                <option value="off" ${mode === 'off' ? 'selected' : ''}>关闭</option>
                <option value="daily" ${mode === 'daily' ? 'selected' : ''}>每日夜间固定时段</option>
                <option value="interval" ${mode === 'interval' ? 'selected' : ''}>自定义间隔</option>
            </select></label>
            <label id="directoryScanScheduleDailyField" class="storage-dir-row" ${mode === 'daily' ? '' : 'hidden'}><span>每日夜间时间（服务器本地时间）</span><input id="directoryScanScheduleDailyTime" type="time" value="${escapeAttr(dailyTime)}" ${busy ? 'disabled' : ''}></label>
            <label id="directoryScanScheduleIntervalField" class="storage-dir-row" ${mode === 'interval' ? '' : 'hidden'}><span>自定义间隔（分钟，5–10080）</span><input id="directoryScanScheduleInterval" type="number" min="5" max="10080" value="${escapeAttr(String(intervalMinutes))}" ${busy ? 'disabled' : ''}></label>
            <div class="allowed-root-actions"><button type="button" class="hw-btn hw-btn-gold" data-directory-schedule-save ${busy ? 'disabled' : ''}><i data-lucide="${directoryScheduleState.saving ? 'loader-2' : 'save'}"></i><span>${directoryScheduleState.saving ? '正在保存…' : '保存定时扫描配置'}</span></button></div>
        </div>
        ${directoryScheduleState.error ? `<p class="allowed-root-error" role="alert">${escapeHtml(directoryScheduleState.error)}</p>` : ''}
        ${directoryScheduleState.message ? `<p class="board-settings-hint directory-schedule-status" role="status">${escapeHtml(directoryScheduleState.message)}</p>` : ''}
        ${runtimeLines.length ? `<div class="board-settings-hint directory-schedule-runtime">${runtimeLines.map(line => `<div>${line}</div>`).join('')}</div>` : ''}`;
    }
    return `<section class="asset-pref-section bay-inset p-4 rounded-xl gw-settings-card" data-directory-schedule-settings>
        <div class="asset-pref-title"><i data-lucide="clock"></i><span>定时夜间增量扫描</span></div>
        <p class="board-settings-hint">可按每日夜间固定时段或自定义间隔自动执行增量 reindex；已有在途索引任务时会安全跳过，不重复入队。</p>
        ${body}
    </section>`;
}

async function saveDirectoryScheduleSettings(){
    if(directoryScheduleState.saving) return;
    const snapshot = directoryScheduleState.snapshot;
    if(!snapshot || !Number(snapshot.revision)){
        directoryScheduleState.error = '定时扫描配置尚未读取完成，请重试读取';
        renderGlobalDirectorySettings();
        return;
    }
    const modeValue = typeof document !== 'undefined' ? String(document.getElementById('directoryScanScheduleMode')?.value || 'off') : String(snapshot.mode || 'off');
    const dailyTimeValue = typeof document !== 'undefined' ? String(document.getElementById('directoryScanScheduleDailyTime')?.value || snapshot.daily_time || '02:30') : String(snapshot.daily_time || '02:30');
    const intervalRaw = typeof document !== 'undefined' ? document.getElementById('directoryScanScheduleInterval')?.value : String(snapshot.interval_minutes || 60);
    const payload = {
        expected_version: Number(snapshot.revision),
        mode: modeValue,
        daily_time: dailyTimeValue,
        interval_minutes: Number(intervalRaw)
    };
    directoryScheduleState.saving = true;
    directoryScheduleState.error = '';
    directoryScheduleState.message = '';
    renderGlobalDirectorySettings();
    try {
        const data = await apiJsonResponse(assetManagerHttp.request('/api/asset-registry/scan-schedule', {
            method:'PUT',
            credentials:'same-origin',
            headers:{'Content-Type':'application/json'},
            body:JSON.stringify(payload)
        }));
        directoryScheduleState.snapshot = data || null;
        directoryScheduleState.loaded = true;
        directoryScheduleState.message = payload.mode === 'off' ? '已关闭定时增量扫描' : '定时增量扫描配置已保存';
        setStatus?.(directoryScheduleState.message);
    } catch(error) {
        directoryScheduleState.error = `定时扫描配置保存失败：${error?.message || error}`;
        setStatus?.(directoryScheduleState.error);
    } finally {
        directoryScheduleState.saving = false;
        renderGlobalDirectorySettings();
    }
}

function ensureDirectoryConcurrencyBindings(){
    if(settingsState.directoryConcurrencyBindingsReady || typeof document === 'undefined' || typeof document.addEventListener !== 'function') return;
    settingsState.directoryConcurrencyBindingsReady = true;
    document.addEventListener('click', event => {
        const target = event.target && typeof event.target.closest === 'function'
            ? event.target.closest('[data-index-concurrency-mode],[data-index-concurrency-save],[data-index-concurrency-reload]')
            : null;
        if(!target) return;
        if(target.hasAttribute('data-index-concurrency-mode')){
            event.preventDefault();
            selectIndexConcurrencyMode(String(target.getAttribute('data-index-concurrency-mode') || 'auto'));
            return;
        }
        if(target.hasAttribute('data-index-concurrency-reload')){
            event.preventDefault();
            void loadDirectoryConcurrencySettings({refresh: true});
            return;
        }
        if(target.hasAttribute('data-index-concurrency-save')){
            event.preventDefault();
            void saveIndexConcurrencySettings();
        }
    });
}

function formatConcurrencyDetection(snapshot){
    const detection = snapshot?.detection || {};
    const cpu = Number(detection.cpu_cores || 0);
    const memory = detection.available_memory_gb !== null && detection.available_memory_gb !== undefined
        ? `${Number(detection.available_memory_gb).toFixed(1)} GB`
        : '未知';
    const gpu = detection.cuda_available
        ? `${detection.gpu_name || 'CUDA GPU'}${detection.gpu_vram_gb ? `（${Number(detection.gpu_vram_gb).toFixed(1)} GB 显存）` : ''}`
        : '未检测到 CUDA GPU';
    const storage = detection.has_network_mount
        ? '检测到远端网络共享（SMB/UNC），自动档已限流'
        : '本地磁盘';
    return `设备自检：CPU ${cpu} 核 · 可用内存 ${memory} · ${gpu} · 存储链路：${storage}`;
}

function renderIndexConcurrencySettings(){
    ensureDirectoryConcurrencyBindings();
    if(!canManageAllowedRoots()) return '';
    const snapshot = directoryConcurrencyState.snapshot;
    const busy = directoryConcurrencyState.loading || directoryConcurrencyState.saving;
    if(!directoryConcurrencyState.loaded && !directoryConcurrencyState.loading && !directoryConcurrencyState.error){
        void loadDirectoryConcurrencySettings();
    }
    let body = '';
    if(!directoryConcurrencyState.loaded && !directoryConcurrencyState.error){
        body = '<p class="board-settings-hint" role="status">正在读取并发自检与配置…</p>';
    } else if(directoryConcurrencyState.error && !snapshot){
        body = `<p class="allowed-root-error" role="alert">${escapeHtml(directoryConcurrencyState.error)}</p><div class="allowed-root-actions"><button type="button" class="hw-btn" data-index-concurrency-reload ${busy ? 'disabled' : ''}><i data-lucide="refresh-cw"></i><span>重试读取</span></button></div>`;
    } else if(snapshot){
        const mode = directoryConcurrencyState.draftMode === 'manual' ? 'manual' : 'auto';
        const manual = snapshot.manual || {};
        const recommended = snapshot.recommended || {};
        const effective = snapshot.effective || {};
        const limits = snapshot.limits || {};
        const videoLimits = limits.video_concurrency || {min: 1, max: 4};
        const hashLimits = limits.hash_concurrency || {min: 1, max: 4};
        const batchLimits = limits.embedding_batch_size || {min: 1, max: 64};
        const source = mode === 'manual' ? manual : recommended;
        const videoValue = Number(source.video_concurrency ?? effective.video_concurrency ?? 1);
        const hashValue = Number(source.hash_concurrency ?? effective.hash_concurrency ?? 2);
        const batchValue = Number(source.embedding_batch_size ?? effective.embedding_batch_size ?? 8);
        const inputsDisabled = mode !== 'manual' || busy;
        const effectiveText = `当前生效：视频切镜并发 ${Number(effective.video_concurrency ?? 0)} · 文件哈希并发 ${Number(effective.hash_concurrency ?? 0)} · 推理批量 ${Number(effective.embedding_batch_size ?? 0)}`;
        const modeLabel = snapshot.mode === 'manual' ? '手动设置' : '自动推荐';
        body = `
        <div class="directory-concurrency-form">
            <div class="workspace-mode-switch" role="group" aria-label="索引并发模式">
                <button type="button" class="hw-btn ${mode === 'auto' ? 'hw-btn-gold' : ''}" data-index-concurrency-mode="auto" aria-pressed="${mode === 'auto' ? 'true' : 'false'}" ${busy ? 'disabled' : ''}>自动推荐</button>
                <button type="button" class="hw-btn ${mode === 'manual' ? 'hw-btn-gold' : ''}" data-index-concurrency-mode="manual" aria-pressed="${mode === 'manual' ? 'true' : 'false'}" ${busy ? 'disabled' : ''}>手动设置</button>
            </div>
            <p class="board-settings-hint">${escapeHtml(formatConcurrencyDetection(snapshot))}</p>
            <p class="board-settings-hint" data-index-concurrency-effective>${escapeHtml(effectiveText)}（已保存模式：${escapeHtml(modeLabel)}；设置对新启动或恢复的索引任务生效）</p>
            <label class="storage-dir-row"><span>视频切镜并发（${escapeHtml(String(videoLimits.min ?? 1))}–${escapeHtml(String(videoLimits.max ?? 4))}）</span><input id="directoryVideoConcurrency" type="number" min="${escapeAttr(String(videoLimits.min ?? 1))}" max="${escapeAttr(String(videoLimits.max ?? 4))}" step="1" value="${escapeAttr(String(videoValue))}" ${inputsDisabled ? 'disabled' : ''}></label>
            <label class="storage-dir-row"><span>文件哈希并发（${escapeHtml(String(hashLimits.min ?? 1))}–${escapeHtml(String(hashLimits.max ?? 4))}）</span><input id="directoryHashConcurrency" type="number" min="${escapeAttr(String(hashLimits.min ?? 1))}" max="${escapeAttr(String(hashLimits.max ?? 4))}" step="1" value="${escapeAttr(String(hashValue))}" ${inputsDisabled ? 'disabled' : ''}></label>
            <label class="storage-dir-row"><span>推理批量大小（${escapeHtml(String(batchLimits.min ?? 1))}–${escapeHtml(String(batchLimits.max ?? 64))}）</span><input id="directoryEmbeddingBatchSize" type="number" min="${escapeAttr(String(batchLimits.min ?? 1))}" max="${escapeAttr(String(batchLimits.max ?? 64))}" step="1" value="${escapeAttr(String(batchValue))}" ${inputsDisabled ? 'disabled' : ''}></label>
            <div class="allowed-root-actions"><button type="button" class="hw-btn hw-btn-gold" data-index-concurrency-save ${busy ? 'disabled' : ''}><i data-lucide="${directoryConcurrencyState.saving ? 'loader-2' : 'save'}"></i><span>${directoryConcurrencyState.saving ? '正在保存…' : '保存并发配置'}</span></button><button type="button" class="hw-btn" data-index-concurrency-reload ${busy ? 'disabled' : ''}><i data-lucide="refresh-cw"></i><span>重新自检</span></button></div>
        </div>
        ${directoryConcurrencyState.error ? `<p class="allowed-root-error" role="alert">${escapeHtml(directoryConcurrencyState.error)}</p>` : ''}
        ${directoryConcurrencyState.message ? `<p class="board-settings-hint directory-concurrency-status" role="status">${escapeHtml(directoryConcurrencyState.message)}</p>` : ''}`;
    }
    return `<section class="asset-pref-section bay-inset p-4 rounded-xl gw-settings-card" data-index-concurrency-settings>
        <div class="asset-pref-title"><i data-lucide="sliders-horizontal"></i><span>索引并发与推理批量</span></div>
        <p class="board-settings-hint">默认自动匹配本机 CPU、内存、CUDA GPU 与存储链路（本地磁盘 / SMB-UNC 网络共享）；可切换手动设置覆盖并带安全范围校验。</p>
        ${body}
    </section>`;
}

function selectIndexConcurrencyMode(mode){
    if(!directoryConcurrencyState.snapshot || directoryConcurrencyState.saving) return;
    directoryConcurrencyState.draftMode = String(mode) === 'manual' ? 'manual' : 'auto';
    directoryConcurrencyState.error = '';
    directoryConcurrencyState.message = '';
    renderGlobalDirectorySettings();
}

async function loadDirectoryConcurrencySettings(options = {}){
    if(directoryConcurrencyState.loading) return;
    directoryConcurrencyState.loading = true;
    directoryConcurrencyState.error = '';
    if(options.refresh) directoryConcurrencyState.message = '';
    renderGlobalDirectorySettings();
    try {
        const url = options.refresh ? '/api/settings/index-concurrency?refresh=1' : '/api/settings/index-concurrency';
        const data = await apiJsonResponse(assetManagerHttp.request(url, {method:'GET', credentials:'same-origin'}));
        directoryConcurrencyState.snapshot = data || null;
        directoryConcurrencyState.draftMode = String(data?.mode || 'auto') === 'manual' ? 'manual' : 'auto';
        directoryConcurrencyState.loaded = true;
        if(options.refresh) directoryConcurrencyState.message = '已重新读取设备与存储链路自检结果';
    } catch(error) {
        directoryConcurrencyState.error = `并发配置读取失败：${error?.message || error}`;
        directoryConcurrencyState.loaded = true;
    } finally {
        directoryConcurrencyState.loading = false;
        renderGlobalDirectorySettings();
    }
}

function readConcurrencyIntegerInput(id, label, limits){
    const raw = typeof document !== 'undefined' ? document.getElementById(id)?.value : undefined;
    const minimum = Number(limits?.min ?? 1);
    const maximum = Number(limits?.max ?? 64);
    const text = raw === undefined || raw === null ? '' : String(raw).trim();
    const value = Number(text);
    if(!text || !Number.isInteger(value) || value < minimum || value > maximum){
        throw new Error(`${label}必须为 ${minimum}–${maximum} 的整数`);
    }
    return value;
}

async function saveIndexConcurrencySettings(){
    if(directoryConcurrencyState.saving) return;
    const snapshot = directoryConcurrencyState.snapshot;
    if(!snapshot || !Number(snapshot.revision)){
        directoryConcurrencyState.error = '并发配置尚未读取完成，请重试读取';
        renderGlobalDirectorySettings();
        return;
    }
    const mode = directoryConcurrencyState.draftMode === 'manual' ? 'manual' : 'auto';
    const limits = snapshot.limits || {};
    const payload = {
        expected_version: Number(snapshot.revision),
        mode
    };
    if(mode === 'manual'){
        try {
            payload.video_concurrency = readConcurrencyIntegerInput('directoryVideoConcurrency', '视频切镜并发', limits.video_concurrency || {min: 1, max: 4});
            payload.hash_concurrency = readConcurrencyIntegerInput('directoryHashConcurrency', '文件哈希并发', limits.hash_concurrency || {min: 1, max: 4});
            payload.embedding_batch_size = readConcurrencyIntegerInput('directoryEmbeddingBatchSize', '推理批量大小', limits.embedding_batch_size || {min: 1, max: 64});
        } catch(error) {
            directoryConcurrencyState.error = error?.message || String(error);
            directoryConcurrencyState.message = '';
            renderGlobalDirectorySettings();
            return;
        }
    }
    directoryConcurrencyState.saving = true;
    directoryConcurrencyState.error = '';
    directoryConcurrencyState.message = '';
    renderGlobalDirectorySettings();
    try {
        const data = await apiJsonResponse(assetManagerHttp.request('/api/settings/index-concurrency', {
            method:'PUT',
            credentials:'same-origin',
            headers:{'Content-Type':'application/json'},
            body:JSON.stringify(payload)
        }));
        directoryConcurrencyState.snapshot = data || null;
        directoryConcurrencyState.draftMode = String(data?.mode || mode) === 'manual' ? 'manual' : 'auto';
        directoryConcurrencyState.loaded = true;
        directoryConcurrencyState.message = mode === 'manual'
            ? '手动并发配置已保存，对新启动或恢复的索引任务生效'
            : '已切换为自动推荐并发';
        setStatus?.(directoryConcurrencyState.message);
    } catch(error) {
        directoryConcurrencyState.error = `并发配置保存失败：${error?.message || error}`;
        setStatus?.(directoryConcurrencyState.error);
    } finally {
        directoryConcurrencyState.saving = false;
        renderGlobalDirectorySettings();
    }
}

export { renderDirectoryScheduleSettings, saveDirectoryScheduleSettings, ensureDirectoryConcurrencyBindings, formatConcurrencyDetection, renderIndexConcurrencySettings, selectIndexConcurrencyMode, loadDirectoryConcurrencySettings, readConcurrencyIntegerInput, saveIndexConcurrencySettings };
