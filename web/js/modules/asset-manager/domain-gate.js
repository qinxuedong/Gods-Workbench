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

import {GW_DEFERRED} from './state.js';
import {DEFERRED_DOMAIN_JOB_TIMEOUT_MS, deferredDomainQueue} from './registry-constants.js';
import {REGISTRY_CACHE_FIRST_MISS_THRESHOLD, deferredDomainsFlushing, deferredDomainsOpen, registryCacheFirstBypassUntil, registryCacheFirstConsecutiveMisses, setDeferredDomainsFlushing, setDeferredDomainsOpen, setRegistryCacheFirstBypassUntil, setRegistryCacheFirstConsecutiveMisses} from './registry-state-structure.js';

let domainLoaders = {};
function configureDomainGate(loaders){
    domainLoaders = Object.assign({}, loaders);
}
function shouldBypassCacheFirstProbe(){
    if(registryCacheFirstConsecutiveMisses < REGISTRY_CACHE_FIRST_MISS_THRESHOLD) return false;
    if(registryCacheFirstBypassUntil > 0 && Date.now() >= registryCacheFirstBypassUntil){
        // 半开探测：放行一次 cache_only=1，命中即恢复，未命中立即重新进入冷却窗口。
        setRegistryCacheFirstConsecutiveMisses(REGISTRY_CACHE_FIRST_MISS_THRESHOLD - 1);
        setRegistryCacheFirstBypassUntil(0);
        return false;
    }
    return true;
}
function deferredDomainsGateOpen() { return deferredDomainsOpen; }
function withDeferredJobTimeout(task, label){
    let timer = 0;
    const timeout = new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(
            `延后域任务超时（${DEFERRED_DOMAIN_JOB_TIMEOUT_MS}ms），已跳过以不阻塞后续：${label}`
        )), DEFERRED_DOMAIN_JOB_TIMEOUT_MS);
        // Node 中后台域遗留任务不应拖住测试退出；治理超时需要保活以释放 FIFO 队列。
        if (label !== 'governance/loadGovernanceSuggestions') timer.unref?.();
    });
    return Promise.race([task, timeout]).finally(() => clearTimeout(timer));
}
const DEFERRED_LAST_WINS_CALLS = new Set(['settings/selectAssetRackFolder']);
function registryDeferredPreviewSource(image){
    const raw = image.getAttribute('src') || '';
    const offline = image.hasAttribute('data-registry-cache-only');
    const cacheFirst = image.hasAttribute('data-registry-cache-first');
    if((!offline && !cacheFirst) || !raw.startsWith('/api/media-preview?')) return raw;
    if(!offline && cacheFirst && typeof shouldBypassCacheFirstProbe === 'function' && shouldBypassCacheFirstProbe()) return raw;
    const params = new URLSearchParams(raw.slice('/api/media-preview?'.length));
    if(!params.has('asset_id') || (!offline && !params.get('v'))) return raw;
    params.set('cache_only', '1');
    return '/api/media-preview?' + params.toString();
}
function queueWhileGateClosed(kind, domain, fn, args) {
    if(kind === 'call' && DEFERRED_LAST_WINS_CALLS.has(`${domain}/${fn}`)){
        for(let index = deferredDomainQueue.length - 1; index >= 0; index -= 1){
            const queued = deferredDomainQueue[index];
            if(queued.kind !== 'call' || queued.domain !== domain || queued.fn !== fn) continue;
            deferredDomainQueue.splice(index, 1);
            queued.resolve(undefined);
        }
    }
    const request = new Promise((resolve, reject) => {
        deferredDomainQueue.push({kind, domain, fn, args, resolve, reject});
    });
    return request;
}
function gwCallNow(domain, fn, ...args) {
    const api = GW_DEFERRED[domain];
    if (api && typeof api[fn] === 'function') {
        // 域函数同步抛错时也必须以 reject 形式返回：网关契约是「gwCall 一定返回 Promise」，
        // 同步抛出会绕过调用点的所有 .catch 兜底，直接炸进点击委托/渲染流程。
        try { return Promise.resolve(api[fn](...args)); }
        catch (err) { return Promise.reject(err); }
    }
    if (!domainLoaders[domain]) return Promise.reject(new Error(`gwCall: 未知域 ${domain}`));
    // 用微任务包一层再取 loader：loader 自身同步抛错同样要变成 reject，而不是抛给调用方。
    return Promise.resolve().then(() => domainLoaders[domain]()).then(() => {
        const loaded = GW_DEFERRED[domain];
        if (!loaded || typeof loaded[fn] !== 'function') throw new Error(`gwCall: ${domain}/${fn} 未注册`);
        return loaded[fn](...args);
    });
}
function gwLoadNow(domain) {
    const api = GW_DEFERRED[domain];
    if (api) return Promise.resolve(api);
    return (domainLoaders[domain] || Promise.reject(new Error(`gwLoad: 未知域 ${domain}`)))()
        .then(() => GW_DEFERRED[domain]);
}
async function flushDeferredDomainQueue() {
    if (deferredDomainsFlushing) return;
    setDeferredDomainsFlushing(true);
    try {
        while (deferredDomainQueue.length) {
            const job = deferredDomainQueue.shift();
            const label = job.kind === 'load' ? job.domain : `${job.domain}/${job.fn}`;
            try {
                const task = job.kind === 'load'
                    ? gwLoadNow(job.domain)
                    : gwCallNow(job.domain, job.fn, ...job.args);
                job.resolve(await withDeferredJobTimeout(task, label));
            } catch (err) {
                if(
                    job.kind === 'call'
                    && job.domain === 'governance'
                    && job.fn === 'loadGovernanceSuggestions'
                    && String(err?.message || '').includes('延后域任务超时')
                ){
                    GW_DEFERRED.governance?.cancelGovernanceSuggestions?.();
                }
                job.reject(err);
            }
        }
    } finally {
        setDeferredDomainsFlushing(false);
    }
}
function gwCall(domain, fn, ...args) {
    // 调用点大量使用 `await gwCall(...)` / `gwCall(...).catch(...)`，两条分支都必须返回 Promise。
    // 闸门未开（或正在顺序放行队列）时返回「轮到自己才执行」的 Promise，调用方的
    // .catch / await 语义不变；返回值仍是域函数的真实返回值。
    const request = (deferredDomainsOpen && !deferredDomainsFlushing)
        ? gwCallNow(domain, fn, ...args)
        : queueWhileGateClosed('call', domain, fn, args);
    // 只挂日志旁路：不消费 request，调用方的 .catch / await 仍能拿到真实错误。
    request.catch(err => console.error(`gwCall 失败: ${domain}/${fn}`, err));
    return request;
}
function gwLoad(domain) {
    return (deferredDomainsOpen && !deferredDomainsFlushing)
        ? gwLoadNow(domain)
        : queueWhileGateClosed('load', domain);
}
function openDeferredDomainGate() {
    if (deferredDomainsOpen) return;
    setDeferredDomainsOpen(true);
    void flushDeferredDomainQueue();
}

export { configureDomainGate, deferredDomainsGateOpen, gwCall, gwCallNow, gwLoad, gwLoadNow, openDeferredDomainGate };
export { registryDeferredPreviewSource };
