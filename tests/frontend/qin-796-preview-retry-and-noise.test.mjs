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

/**
 * QIN-796 真实产品模块回归测试（遵循 GW-DoD-v1 §4.2）：
 * 全程通过 qin-602-asset-view-harness 真实 import `web/js/modules/asset-manager.js`
 * 与延后域 `preview.js`，不使用源码切片或 `new Function`。
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import {
    MOUNTED_BOARD,
    dropTree,
    installHost,
    loadProduct,
    makeProductTree,
    wait,
} from './qin-602-asset-view-harness.mjs';

function makeAsset(overrides = {}) {
    const id = overrides.id || 'qin796-asset-1';
    const kind = overrides.kind || 'image';
    const ext = kind === 'video' ? 'mp4' : 'png';
    return {
        id,
        asset_id: id,
        name: overrides.name || `${id}.${ext}`,
        kind,
        media_type: kind,
        mime_type: kind === 'video' ? 'video/mp4' : 'image/png',
        category: kind,
        status: 'active',
        is_remote: false,
        storage_root_id: 'root1',
        stored_name: `${id}.${ext}`,
        url: `/api/asset-registry/assets/${id}/media`,
        display_path: `${id}.${ext}`,
        width: 512,
        height: 512,
        size_bytes: 2048,
        version: 1,
        file_mtime: 1735084800,
        mtime_ns: 1735084800000000000,
        content_hash: `hash-${id}`,
        updated_at: '2026-12-25T00:00:00Z',
        root_availability: 'available',
        has_provenance: false,
        metadata: {width: 512, height: 512},
        ...overrides,
    };
}

function dispatchImgError(document, img) {
    let stopped = false;
    const event = {
        type: 'error',
        target: img,
        currentTarget: document,
        stopPropagation() { stopped = true; },
    };
    document.dispatchEvent(event);
    if (!stopped) {
        event.currentTarget = img;
        img.dispatchEvent(event);
    }
}

async function withRealAssetManager({fetchImpl = null, jxlSupport = '0'} = {}, runner) {
    const defaultApiFetch = (url) => {
        const parsed = new URL(String(url), 'http://gods-workbench.test');
        if (parsed.pathname.endsWith('/api/auth/session')) {
            return Promise.resolve(new Response(JSON.stringify({
                authenticated: true,
                principal: 'qin796-user',
                user: {username: 'qin796-user'},
            }), {status: 200, headers: {'Content-Type': 'application/json'}}));
        }
        if (parsed.pathname.endsWith('/api/storage-settings')) {
            return Promise.resolve(new Response(JSON.stringify({
                revision: 1,
                allowed_roots: [],
            }), {status: 200, headers: {'Content-Type': 'application/json'}}));
        }
        if (parsed.pathname.endsWith('/api/asset-registry/status')) {
            return Promise.resolve(new Response(JSON.stringify({
                ready: true,
                revision: 1,
                overview: {roots: [], features: []},
            }), {status: 200, headers: {'Content-Type': 'application/json'}}));
        }
        return Promise.resolve(new Response(JSON.stringify({
            items: [],
            structures: [],
            kinds: [],
            roots: [],
            folders: [],
            indexed_folders: [],
            projects: [],
            presets: [],
        }), {status: 200, headers: {'Content-Type': 'application/json'}}));
    };

    const host = installHost({
        embedded: true,
        theme: 'dark',
        boards: MOUNTED_BOARD,
        fetchImpl: (url, init, entry) => (fetchImpl ? fetchImpl(url, init, entry, defaultApiFetch) : defaultApiFetch(url)),
    });

    const sessionMap = new Map();
    if (jxlSupport !== null) sessionMap.set('gw.client_jxl_support.v1', String(jxlSupport));
    const prevSessionStorage = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage');
    Object.defineProperty(globalThis, 'sessionStorage', {
        configurable: true,
        writable: true,
        value: {
            getItem: key => (sessionMap.has(String(key)) ? sessionMap.get(String(key)) : null),
            setItem: (key, val) => { sessionMap.set(String(key), String(val)); },
            removeItem: key => { sessionMap.delete(String(key)); },
            clear: () => sessionMap.clear(),
            get length() { return sessionMap.size; },
        },
    });

    const prevCss = Object.getOwnPropertyDescriptor(globalThis, 'CSS');
    if (!globalThis.CSS) globalThis.CSS = {escape: v => String(v).replace(/[^a-zA-Z0-9_-]/g, '\\$&')};
    const prevInnerHeight = Object.getOwnPropertyDescriptor(globalThis, 'innerHeight');
    Object.defineProperty(globalThis, 'innerHeight', {configurable: true, writable: true, value: 800});

    const proto = Object.getPrototypeOf(host.document.body);
    const prevInnerHTML = Object.getOwnPropertyDescriptor(proto, 'innerHTML');
    const prevSetAttribute = Object.getOwnPropertyDescriptor(proto, 'setAttribute');
    const prevSrc = Object.getOwnPropertyDescriptor(proto, 'src');
    const prevCurrentSrc = Object.getOwnPropertyDescriptor(proto, 'currentSrc');
    const prevIsConnected = Object.getOwnPropertyDescriptor(proto, 'isConnected');
    const prevQsa = Object.getOwnPropertyDescriptor(proto, 'querySelectorAll');
    const prevReplaceWith = Object.getOwnPropertyDescriptor(proto, 'replaceWith');

    const decodeEntities = val => String(val).replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'");
    proto.setAttribute = function(name, value) {
        const lower = String(name).toLowerCase();
        const normalized = (lower === 'src' || lower.startsWith('data-registry-preview'))
            ? decodeEntities(value)
            : String(value);
        return prevSetAttribute.value.call(this, name, normalized);
    };
    Object.defineProperty(proto, 'innerHTML', {
        configurable: true,
        get: prevInnerHTML.get,
        set(v) {
            this.childNodes.forEach(n => { n.parentNode = null; });
            prevInnerHTML.set.call(this, v);
        },
    });
    Object.defineProperty(proto, 'src', {
        configurable: true,
        get() { return this.getAttribute('src') || ''; },
        set(v) { this.setAttribute('src', String(v)); },
    });
    Object.defineProperty(proto, 'currentSrc', {
        configurable: true,
        get() { return this.src; },
    });
    Object.defineProperty(proto, 'isConnected', {
        configurable: true,
        get() {
            let n = this;
            while (n) {
                if (n === host.document.documentElement) return true;
                n = n.parentNode;
            }
            return false;
        },
    });
    proto.querySelectorAll = function(selector) {
        const m = String(selector).match(/^:scope\s*>\s*(.+)$/);
        if (m) return this.children.filter(node => node.matches(m[1]));
        return prevQsa.value.call(this, selector);
    };
    proto.replaceWith = function(...nodes) {
        const parent = this.parentNode;
        if (!parent) return;
        const idx = parent.childNodes.indexOf(this);
        if (idx < 0) return;
        nodes.forEach(node => { node.parentNode = parent; });
        parent.childNodes.splice(idx, 1, ...nodes);
        this.parentNode = null;
    };

    const tree = makeProductTree();
    let main = null;
    try {
        main = await loadProduct(tree);
        main.openDeferredDomainGate();
        await main.gwLoadNow('organize');
        await wait(30);
        main.setActiveTab('registry');
        main.setRegistryLoading(false);
        await runner({main, host});
    } finally {
        try {
            if (main) {
                main.setRegistryAssets([]);
                main.render();
            }
        } catch (_) {}
        await wait(40);
        dropTree(tree);
        Object.defineProperty(proto, 'innerHTML', prevInnerHTML);
        Object.defineProperty(proto, 'setAttribute', prevSetAttribute);
        Object.defineProperty(proto, 'querySelectorAll', prevQsa);
        if (prevReplaceWith) Object.defineProperty(proto, 'replaceWith', prevReplaceWith); else delete proto.replaceWith;
        if (prevSrc) Object.defineProperty(proto, 'src', prevSrc); else delete proto.src;
        if (prevCurrentSrc) Object.defineProperty(proto, 'currentSrc', prevCurrentSrc); else delete proto.currentSrc;
        if (prevIsConnected) Object.defineProperty(proto, 'isConnected', prevIsConnected); else delete proto.isConnected;
        if (prevCss) Object.defineProperty(globalThis, 'CSS', prevCss); else delete globalThis.CSS;
        if (prevInnerHeight) Object.defineProperty(globalThis, 'innerHeight', prevInnerHeight); else delete globalThis.innerHeight;
        if (prevSessionStorage) Object.defineProperty(globalThis, 'sessionStorage', prevSessionStorage); else delete globalThis.sessionStorage;
    }
}

test('QIN-796 AC1/B1：预加载区激活后滚入视口，503 经真实 document error 捕获触发 2 次退避重试并最终降级 .preview-unavailable', async () => {
    await withRealAssetManager({}, async ({main, host}) => {
        const asset = makeAsset({id: 'qin796-b1-img', kind: 'image'});
        main.setRegistryAssets([asset]);
        main.render();

        const scroll = host.root.querySelector('.registry-assets-scroll');
        assert.ok(scroll, '应渲染 .registry-assets-scroll 容器');
        scroll.clientWidth = 900;
        scroll.clientHeight = 800;
        scroll.getBoundingClientRect = () => ({top: 0, bottom: 800, left: 0, right: 900, width: 900, height: 800});

        const img = host.root.querySelector('[data-registry-card] img[data-preview-fallback]');
        assert.ok(img, '应渲染带 data-preview-fallback 的资产缩略图');
        // 初始位于视口下方 96px 预加载带（top=830），此时激活会写入 registryPreviewVisible='false'
        let currentRect = {top: 830, bottom: 910, left: 0, right: 200, width: 200, height: 80};
        img.getBoundingClientRect = () => currentRect;

        await wait(40);
        assert.equal(img.dataset.registryPreviewVisible, 'false', '预加载区首次激活时应标记为非优先可见');
        assert.equal(img.dataset.registryPreviewLoaded, 'true', '预加载区图片应已发起首次预览请求');
        assert.match(img.getAttribute('src') || '', /\/api\/media-preview\?/, '首次激活后 src 应指向 /api/media-preview');

        // 用户将卡片滚入真实视口（top=100）
        currentRect = {top: 100, bottom: 180, left: 0, right: 200, width: 200, height: 80};

        // 第 1 次 503 失败：必须进入第 1 次退避重试（350ms），绝不可立刻降级或永久停留在透明占位
        dispatchImgError(host.document, img);
        await wait(20);
        assert.equal(img.isConnected, true, '第 1 次 503 后 img 必须仍在 DOM 中等待重试');
        assert.equal(host.root.querySelectorAll('.preview-unavailable').length, 0, '第 1 次 503 不得提前降级');
        assert.equal(img.dataset.registryPreviewRetryCount, '1', '应记录第 1 次重试计数');
        assert.match(img.getAttribute('src') || '', /^data:image\/svg\+xml/, '退避等待期间保持透明占位');

        // 350ms 退避窗口后应自动重新入队并拉起真实 /api/media-preview
        await wait(410);
        assert.equal(img.dataset.registryPreviewVisible, 'true', '重试触发时应根据实时视口刷新为可见');
        assert.match(img.getAttribute('src') || '', /\/api\/media-preview\?/, '第 1 次退避到期后应重新发起预览请求');

        // 第 2 次 503 失败：进入第 2 次退避重试（700ms）
        dispatchImgError(host.document, img);
        await wait(20);
        assert.equal(img.isConnected, true, '第 2 次 503 后 img 必须继续等待第 2 次重试');
        assert.equal(img.dataset.registryPreviewRetryCount, '2', '应记录第 2 次重试计数');
        assert.equal(host.root.querySelectorAll('.preview-unavailable').length, 0, '第 2 次 503 不得提前降级');

        await wait(760);
        assert.match(img.getAttribute('src') || '', /\/api\/media-preview\?/, '第 2 次退避到期后应再次发起预览请求');

        // 第 3 次 503 失败（重试耗尽）：微任务内替换为可见 .preview-unavailable 占位
        dispatchImgError(host.document, img);
        await wait(20);
        assert.equal(img.isConnected, false, '重试耗尽后旧 img 应被替换');
        const unavailable = host.root.querySelectorAll('.preview-unavailable');
        assert.equal(unavailable.length, 1, '重试耗尽后必须渲染可见 .preview-unavailable 占位');
        assert.match(unavailable[0].textContent, /暂无预览/);
    });
});

test('QIN-796 AC1：退避等待期间滚出视口，真实 scroll 取消待发重试并恢复延迟加载占位', async () => {
    await withRealAssetManager({}, async ({main, host}) => {
        const asset = makeAsset({id: 'qin796-offscreen-img', kind: 'image'});
        main.setRegistryAssets([asset]);
        main.render();

        const scroll = host.root.querySelector('.registry-assets-scroll');
        scroll.clientWidth = 900;
        scroll.clientHeight = 800;
        scroll.getBoundingClientRect = () => ({top: 0, bottom: 800, left: 0, right: 900, width: 900, height: 800});

        const img = host.root.querySelector('[data-registry-card] img[data-preview-fallback]');
        let currentRect = {top: 120, bottom: 200, left: 0, right: 200, width: 200, height: 80};
        img.getBoundingClientRect = () => currentRect;

        await wait(40);
        assert.match(img.getAttribute('src') || '', /\/api\/media-preview\?/);

        // 触发第 1 次 503 进入退避等待
        dispatchImgError(host.document, img);
        assert.equal(img.dataset.registryPreviewRetryCount, '1');
        assert.equal(img.getAttribute('aria-busy'), 'true');

        // 滚出视口并触发真实 scroll 事件
        currentRect = {top: 1600, bottom: 1680, left: 0, right: 200, width: 200, height: 80};
        scroll.dispatchEvent({type: 'scroll', target: scroll});

        // 超过 350ms 退避时间后也不得再发请求，且已恢复延迟占位状态
        await wait(430);
        assert.match(img.getAttribute('src') || '', /^data:image\/svg\+xml/, '滚出视口取消后不得再发起网络请求');
        assert.match(img.dataset.registryPreviewSrc || '', /\/api\/media-preview\?/, '应恢复 data-registry-preview-src 供后续滚回时重激活');
        assert.equal(img.dataset.registryPreviewLoaded, 'false');
        assert.equal(img.hasAttribute('aria-busy'), false);
        assert.equal(host.root.querySelectorAll('.preview-unavailable').length, 0);
    });
});

test('QIN-796 AC2：在线图片直连不带 cache_only=1；在线视频连续 3 次 cache_only=1 未命中后熔断直连；离线素材始终保留 cache_only=1', async () => {
    await withRealAssetManager({}, async ({main, host}) => {
        const assets = [
            makeAsset({id: 'qin796-online-img', kind: 'image', root_availability: 'available'}),
            makeAsset({id: 'qin796-vid-1', kind: 'video', root_availability: 'available'}),
            makeAsset({id: 'qin796-vid-2', kind: 'video', root_availability: 'available'}),
            makeAsset({id: 'qin796-vid-3', kind: 'video', root_availability: 'available'}),
            makeAsset({id: 'qin796-vid-off', kind: 'video', root_availability: 'offline'}),
        ];
        main.setRegistryAssets(assets);
        main.render();

        const scroll = host.root.querySelector('.registry-assets-scroll');
        scroll.clientWidth = 900;
        scroll.clientHeight = 800;
        scroll.getBoundingClientRect = () => ({top: 0, bottom: 800, left: 0, right: 900, width: 900, height: 800});

        const imgs = host.root.querySelectorAll('[data-registry-card] img[data-preview-fallback]');
        assert.equal(imgs.length, 5);
        imgs.forEach((node, idx) => {
            node.getBoundingClientRect = () => ({top: 20 + idx * 100, bottom: 100 + idx * 100, left: 0, right: 200, width: 200, height: 80});
        });

        await wait(50);
        const byAsset = id => imgs.find(node => (node.getAttribute('src') || node.dataset.registryPreviewSrc || '').includes(`asset_id=${id}`));

        const onlineImg = byAsset('qin796-online-img');
        assert.ok(onlineImg);
        assert.equal((onlineImg.getAttribute('src') || '').includes('cache_only=1'), false, '在线图片绝不发 cache_only=1 预探');

        // 连续 3 个在线视频触发 cache_only=1 404 未命中，由真实 error 捕获走 queueRegistryPreviewCold 并累计未命中次数
        for (const vidId of ['qin796-vid-1', 'qin796-vid-2', 'qin796-vid-3']) {
            const vidImg = byAsset(vidId);
            assert.ok(vidImg, `应找到 ${vidId}`);
            assert.equal((vidImg.getAttribute('src') || '').includes('cache_only=1'), true, `${vidId} 熔断前应先探 cache_only=1`);
            dispatchImgError(host.document, vidImg);
            await wait(25);
        }

        // 熔断后重新渲染新的在线视频与离线视频
        main.setRegistryAssets([
            makeAsset({id: 'qin796-vid-4', kind: 'video', root_availability: 'available'}),
            makeAsset({id: 'qin796-vid-off-2', kind: 'video', root_availability: 'offline'}),
        ]);
        main.render();
        const afterImgs = host.root.querySelectorAll('[data-registry-card] img[data-preview-fallback]');
        assert.equal(afterImgs.length, 2);
        const onlineAfter = afterImgs.find(n => (n.dataset.registryPreviewSrc || n.getAttribute('src') || '').includes('qin796-vid-4'));
        const offlineAfter = afterImgs.find(n => (n.dataset.registryPreviewSrc || n.getAttribute('src') || '').includes('qin796-vid-off-2'));
        assert.ok(onlineAfter && offlineAfter);
        assert.equal((onlineAfter.dataset.registryPreviewSrc || onlineAfter.getAttribute('src') || '').includes('cache_only=1'), false, '连续 3 次未命中后在线视频必须熔断跳过 cache_only=1');
        assert.equal((offlineAfter.dataset.registryPreviewSrc || offlineAfter.getAttribute('src') || '').includes('cache_only=1'), true, '离线素材在熔断期间仍必须保留 cache_only=1');
    });
});

test('QIN-796 AC2：真实 openRegistryAsset 仅对 has_provenance=true 请求 /provenance，普通扫描素材零 404 请求', async () => {
    const plainAsset = makeAsset({id: 'qin796-plain', name: 'plain.png', has_provenance: false});
    const genAsset = makeAsset({id: 'qin796-gen', name: 'gen.png', has_provenance: true});

    await withRealAssetManager({
        fetchImpl: (url, _init, _entry, fallback) => {
            const parsed = new URL(String(url), 'http://gods-workbench.test');
            if (parsed.pathname === '/api/asset-registry/assets/qin796-plain') {
                return Promise.resolve(new Response(JSON.stringify({asset: plainAsset}), {
                    status: 200,
                    headers: {'Content-Type': 'application/json'},
                }));
            }
            if (parsed.pathname === '/api/asset-registry/assets/qin796-gen') {
                return Promise.resolve(new Response(JSON.stringify({asset: genAsset}), {
                    status: 200,
                    headers: {'Content-Type': 'application/json'},
                }));
            }
            if (parsed.pathname === '/api/asset-registry/assets/qin796-gen/provenance') {
                return Promise.resolve(new Response(JSON.stringify({
                    provenance: {workflow_name: 'QIN796-WF', prompt_text: 'test prompt'},
                }), {status: 200, headers: {'Content-Type': 'application/json'}}));
            }
            return fallback(url);
        },
    }, async ({main, host}) => {
        await main.gwLoadNow('preview');
        main.setRegistryAssets([plainAsset, genAsset]);
        main.render();
        await wait(20);

        host.requests.length = 0;
        await main.gwCall('preview', 'openRegistryAsset', 'qin796-plain');
        await wait(30);
        const plainProvCalls = host.requests.filter(r => r.url.includes('/provenance'));
        assert.equal(plainProvCalls.length, 0, 'has_provenance=false 的普通扫描素材不得发出 /provenance 请求');
        assert.equal(
            host.requests.some(r => r.url.includes('/api/asset-registry/assets/qin796-plain')),
            true,
            '应发出资产详情请求',
        );

        host.requests.length = 0;
        await main.gwCall('preview', 'openRegistryAsset', 'qin796-gen');
        await wait(30);
        const genProvCalls = host.requests.filter(r => r.url.includes('/api/asset-registry/assets/qin796-gen/provenance'));
        assert.equal(genProvCalls.length, 1, 'has_provenance=true 的生成产物必须按需发出 1 次 /provenance 请求');
    });
});
