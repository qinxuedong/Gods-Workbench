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

import { apiJsonResponse, escapeAttr, escapeHtml, registryStatus, root } from '../asset-manager.js';
import assetManagerHttp from './http.js';

function rootReuseStatsFromRegistry(){
    const jobs = Array.isArray(registryStatus?.jobs) ? registryStatus.jobs : [];
    const byRoot = new Map();
    let latest = null;
    const timeOf = job => String(job?.created_at || job?.updated_at || '');
    for(const job of jobs){
        const reuse = job?.result?.reuse;
        if(!job || job.job_type !== 'asset.index' || !reuse || typeof reuse !== 'object') continue;
        if(!latest || timeOf(job) >= timeOf(latest.job)) latest = {job, reuse};
        const keys = new Set([
            ...(Array.isArray(reuse.root_ids) ? reuse.root_ids : []),
            ...(Array.isArray(reuse.storage_root_ids) ? reuse.storage_root_ids : []),
        ].map(value => String(value || '')).filter(Boolean));
        for(const key of keys){
            const previous = byRoot.get(key);
            if(!previous || timeOf(job) >= timeOf(previous.job)) byRoot.set(key, {job, reuse});
        }
    }
    return {latest, byRoot};
}

function formatRootReuseStatsText(reuse){
    if(!reuse || typeof reuse !== 'object') return '命中复用 0 条 / 新增待算 0 条';
    const reusedValue = Number(reuse.reused);
    const pendingValue = Number(reuse.pending_compute);
    const reused = Number.isFinite(reusedValue) ? Math.max(0, reusedValue) : 0;
    const pending = Number.isFinite(pendingValue) ? Math.max(0, pendingValue) : 0;
    return `命中复用 ${reused} 条 / 新增待算 ${pending} 条`;
}

function renderAllowedRootReuseSummary(){
    const stats = rootReuseStatsFromRegistry();
    if(!stats.latest) return '';
    return `<p class="allowed-root-reuse-summary" data-root-reuse-summary>最近一次挂载/迁移索引：<strong>${escapeHtml(formatRootReuseStatsText(stats.latest.reuse))}</strong></p>`;
}

function renderAllowedRootReuseLine(root){
    const reuse = rootReuseStatsFromRegistry().byRoot.get(String(root.id));
    if(!reuse) return '';
    return `<small class="allowed-root-reuse-stats" data-root-reuse-stats="${escapeAttr(root.id)}">最近一次挂载/迁移索引：${escapeHtml(formatRootReuseStatsText(reuse.reuse))}</small>`;
}

function renderDirectoryReuseSummaryCard(){
    const stats = rootReuseStatsFromRegistry();
    const text = formatRootReuseStatsText(stats.latest?.reuse);
    const hint = stats.latest
        ? '最近一次挂载/迁移索引结果：同内容素材自动继承已算出的哈希、切镜元数据与镜头向量。'
        : '尚未执行挂载/迁移索引；完成后在此显示命中复用与新增待算条数。';
    return `<section class="asset-pref-section bay-inset p-4 rounded-xl gw-settings-card directory-reuse-summary-card" data-directory-reuse-summary><div class="asset-pref-title"><i data-lucide="history"></i><span>挂载 / 迁移复用统计</span><small>最近一次</small></div><p class="directory-reuse-stats" data-directory-reuse-stats>${escapeHtml(text)}</p><p class="board-settings-hint">${escapeHtml(hint)}</p></section>`;
}

function _createDirectoryAbortController(options={}){
    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    const timeoutMs = Number(options.timeoutMs) > 0 ? Number(options.timeoutMs) : 0;
    let isTimedOut = false;
    const timer = (controller && timeoutMs > 0)
        ? setTimeout(() => { isTimedOut = true; controller.abort(); }, timeoutMs)
        : null;
    const onExternalAbort = () => controller?.abort();
    if(options.signal){
        if(options.signal.aborted){
            if(timer) clearTimeout(timer);
            controller?.abort();
        } else {
            options.signal.addEventListener?.('abort', onExternalAbort, {once:true});
        }
    }
    return {
        controller,
        timedOut: () => isTimedOut,
        cleanup: () => {
            if(timer) clearTimeout(timer);
            options.signal?.removeEventListener?.('abort', onExternalAbort);
        },
    };
}

async function _validateServerResourceDirectoryImpl(pathValue, options={}){
    const target = String(pathValue || '').trim();
    if(!target) throw new Error('请选择资源文件夹');
    const timeoutMs = Number(options.timeoutMs) > 0 ? Number(options.timeoutMs) : 8000;
    if(options.signal?.aborted){
        const abortErr = new Error('已取消目录校验');
        abortErr.name = 'AbortError';
        throw abortErr;
    }
    const ctl = _createDirectoryAbortController({...options, timeoutMs});
    try {
        const reqInit = {method:'GET', credentials:'same-origin'};
        if(ctl.controller) reqInit.signal = ctl.controller.signal;
        const response = await apiJsonResponse(assetManagerHttp.request(
            '/api/storage-settings/browse?path=' + encodeURIComponent(target),
            reqInit,
        ));
        return String(response?.path || target);
    } catch(error){
        if(ctl.timedOut()){
            const timeoutErr = new Error('服务端目录校验超时（超过 8 秒），请重试');
            timeoutErr.code = 'DIRECTORY_BROWSE_TIMEOUT';
            throw timeoutErr;
        }
        throw error;
    } finally {
        ctl.cleanup();
    }
}

export { rootReuseStatsFromRegistry, formatRootReuseStatsText, renderAllowedRootReuseSummary, renderAllowedRootReuseLine, renderDirectoryReuseSummaryCard, _createDirectoryAbortController, _validateServerResourceDirectoryImpl };
