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

/** QIN-690：真实模块的 /status 单航班与 /ws/stats 握手熔断。 */

import {test} from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {dropTree, installHost, loadProduct, makeProductTree} from './qin-602-asset-view-harness.mjs';

function jsonResponse(value) {
    return new Response(JSON.stringify(value), {status: 200, headers: {'Content-Type': 'application/json'}});
}

test('QIN-690：多个首屏调用共享同一个 /status 在途请求', async () => {
    let release;
    const requests = [];
    const pending = new Promise(resolve => { release = resolve; });
    installHost({
        embedded: true,
        fetchImpl(url) {
            const target = String(url);
            requests.push(target);
            if(target.includes('/api/asset-registry/status')) return pending;
            if(target.includes('/api/asset-auth/status')) return Promise.resolve(jsonResponse({
                authenticated:true,
                auth_mode:'local_account',
                principal:{user_id:'qin-690-test', role:'admin', groups:[]},
            }));
            if(target.includes('/api/storage-settings')) return Promise.resolve(jsonResponse({revision:1, roots:[]}));
            return Promise.resolve(jsonResponse({}));
        },
    });
    const tree = makeProductTree();
    try {
        const main = await loadProduct(tree);
        const first = main.getRegistryStatusInFlight();
        const second = main.getRegistryStatusInFlight();
        assert.equal(first, second, '并发调用必须拿到同一 Promise');
        await Promise.resolve();
        await Promise.resolve();
        assert.equal(requests.filter(url => url.includes('/api/asset-registry/status')).length, 1);
        release(jsonResponse({ready:true, revision:9, overview:{}}));
        assert.equal((await first).revision, 9);
    } finally {
        dropTree(tree);
    }
});

test('QIN-690：背景刷新仅记录当前错误并过滤取消与旧代际', async () => {
    installHost({embedded:true});
    const tree = makeProductTree();
    const main = await loadProduct(tree);
    const warnings = [];
    const originalWarn = console.warn;
    console.warn = (...args) => warnings.push(args.join(' '));
    try {
        main.reportRegistryBackgroundFailure('缓存状态校对', new Error('sensitive error detail'), null, null);
        main.reportRegistryBackgroundFailure('取消请求', new DOMException('cancelled', 'AbortError'), null, null);
        main.reportRegistryBackgroundFailure('旧代际请求', new Error('stale'), -1, null);
        main.reportRegistryBackgroundFailure('旧查询请求', new Error('stale'), null, '__stale__');

        assert.equal(warnings.length, 1);
        assert.match(warnings[0], /缓存状态校对/);
        assert.match(warnings[0], /（Error）/);
        assert.doesNotMatch(warnings[0], /sensitive error detail/);
        const windowDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'window');
        delete globalThis.window;
        try {
            assert.doesNotThrow(() => main.reportRegistryBackgroundFailure('卸载后迟到的校对', new Error('stale'), null, '__stale__'));
        } finally {
            Object.defineProperty(globalThis, 'window', windowDescriptor);
        }
    } finally {
        console.warn = originalWarn;
        dropTree(tree);
    }
});

test('QIN-690：缓存目录切换不继承旧目录的列表滚动位置', async () => {
    const host = installHost({embedded:true});
    const tree = makeProductTree();
    const main = await loadProduct(tree);
    try {
        main.setActiveTab('registry');
        main.render();
        await new Promise(resolve => setTimeout(resolve, 5));

        let scrollRoot = host.document.querySelector('.registry-assets-scroll');
        assert.ok(scrollRoot, '真实产品渲染器应建立素材列表滚动区');
        scrollRoot.scrollTop = 420;
        main.render();
        await new Promise(resolve => setTimeout(resolve, 5));
        scrollRoot = host.document.querySelector('.registry-assets-scroll');
        assert.equal(scrollRoot.scrollTop, 420, '普通重绘继续保留当前列表位置');

        main.render({skipRegistryScrollRestore:true});
        await new Promise(resolve => setTimeout(resolve, 5));
        scrollRoot = host.document.querySelector('.registry-assets-scroll');
        assert.equal(scrollRoot.scrollTop, 0, '切换缓存目录后新列表从顶部显示');
    } finally {
        dropTree(tree);
    }
});

test('QIN-690：同一布局的热目录复用已测卡片跨度', async () => {
    installHost({embedded:true});
    const tree = makeProductTree();
    const main = await loadProduct(tree);
    const scope = main.registryMasonryScopeFor(
        {clientWidth:900},
        {gridTemplateColumns:'repeat(3, 1fr)', gridAutoRows:'8px', rowGap:'10px', columnGap:'10px'},
    );
    const makeCard = (id, version) => {
        const values = new Map();
        return {
            dataset:{registryCard:id, registryPreviewVersion:version},
            style:{
                getPropertyValue:key => values.get(key) || '',
                setProperty:(key, value) => values.set(key, value),
            },
        };
    };
    try {
        assert.equal(main.rememberRegistryMasonrySpan(makeCard('asset-a','v1'), 7, scope), true);
        const warmCard = makeCard('asset-a','v1');
        assert.equal(main.applyCachedRegistryMasonrySpan(warmCard, scope), true);
        assert.equal(warmCard.style.getPropertyValue('--registry-masonry-span'), '7');
        assert.equal(main.applyCachedRegistryMasonrySpan(makeCard('asset-a','v2'), scope), false, '新资产版本不能复用旧几何');
        const otherLayoutScope = main.registryMasonryScopeFor(
            {clientWidth:901},
            {gridTemplateColumns:'repeat(3, 1fr)', gridAutoRows:'8px', rowGap:'10px', columnGap:'10px'},
        );
        assert.notEqual(otherLayoutScope, scope);
        assert.equal(main.applyCachedRegistryMasonrySpan(makeCard('asset-a','v1'), otherLayoutScope), false, '不同网格宽度不能复用旧几何');
    } finally {
        dropTree(tree);
    }
});

test('QIN-690：热切在替换目录列表前准备 Masonry 范围并复用缓存', async () => {
    installHost({embedded:true});
    const tree = makeProductTree();
    const main = await loadProduct(tree);
    const originalStyleDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'getComputedStyle');
    let styleReads = 0;
    globalThis.getComputedStyle = () => {
        styleReads += 1;
        return {
            gridTemplateColumns:'repeat(3, 1fr)',
            gridAutoRows:'8px',
            rowGap:'10px',
            columnGap:'10px',
            getPropertyValue:() => '10px',
        };
    };
    const content = () => '<section class="registry-content registry-layout-grid"><div class="registry-grid"><div class="registry-card" data-registry-card="asset-a" data-registry-preview-version="v1"></div></div></section>';
    try {
        const host = globalThis.document.getElementById('assetManagerRoot');
        host.innerHTML = content();
        const previousGrid = host.querySelector('.registry-grid');
        previousGrid.clientWidth = 900;
        const scope = main.prepareRegistryMasonryFolderScope();
        const previousCard = host.querySelector('.registry-card');
        assert.ok(scope);
        assert.equal(styleReads, 1, '切换前从已有网格读取一次范围');
        assert.equal(main.rememberRegistryMasonrySpan(previousCard, 7, scope), true);

        host.innerHTML = content();
        const nextCard = host.querySelector('.registry-card');
        const spans = new Map();
        nextCard.style.setProperty = (name, value) => spans.set(name, value);
        assert.equal(main.restoreCachedRegistryMasonrySpans(), 1);
        assert.equal(spans.get('--registry-masonry-span'), '7');
        assert.equal(styleReads, 1, '替换列表后直接复用预取范围，避免强制重算样式');

        host.innerHTML = content();
        host.querySelector('.registry-grid').clientWidth = 900;
        const darkScope = main.prepareRegistryMasonryFolderScope();
        assert.equal(main.rememberRegistryMasonrySpan(host.querySelector('.registry-card'), 7, darkScope), true);
        host.innerHTML = content();
        globalThis.document.documentElement.dataset.theme = 'light';
        assert.equal(main.restoreCachedRegistryMasonrySpans(), 0, '主题变化时不能复用旧范围');
        assert.equal(styleReads, 3, '上下文变化时回退到新列表的样式范围');
    } finally {
        if (originalStyleDescriptor) Object.defineProperty(globalThis, 'getComputedStyle', originalStyleDescriptor);
        else delete globalThis.getComputedStyle;
        dropTree(tree);
    }
});

test('QIN-690：握手前失败熔断，打开后保留退避，pagehide 清理 timer 与 handler', async () => {
    installHost({embedded:true});
    const tree = makeProductTree();
    const saved = new Map();
    const replaceGlobal = (key, value) => {
        saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
        Object.defineProperty(globalThis, key, {configurable:true, writable:true, value});
    };
    const retryTimers = new Map();
    let timerId = 0;
    const nativeSetTimeout = globalThis.setTimeout;
    const nativeClearTimeout = globalThis.clearTimeout;
    let attempts = 0;
    let throwNext = true;
    const sockets = [];

    class FakeWebSocket {
        constructor(url) {
            attempts += 1;
            if(throwNext){ throwNext = false; throw new Error('handshake constructor failure'); }
            this.url = url;
            this.onopen = null;
            this.onmessage = null;
            this.onerror = null;
            this.onclose = null;
            this.closed = false;
            sockets.push(this);
        }
        open() { this.onopen?.({type:'open'}); }
        close(code=1006) { this.closed = true; this.onclose?.({code}); }
    }

    replaceGlobal('GodsWorkbenchAssetAuthApi', {getStatus:() => jsonResponse({authenticated:true, principal:{role:'editor'}})});
    replaceGlobal('WebSocket', FakeWebSocket);
    replaceGlobal('setTimeout', (callback, delay=0, ...args) => {
        if(Number(delay) >= 4000){
            const handle = {id:++timerId};
            retryTimers.set(handle, {callback, delay:Number(delay), args, cancelled:false});
            return handle;
        }
        return nativeSetTimeout(callback, delay, ...args);
    });
    replaceGlobal('clearTimeout', handle => {
        if(retryTimers.has(handle)) retryTimers.get(handle).cancelled = true;
        else nativeClearTimeout(handle);
    });

    const dispatch = (type, init={}) => globalThis.dispatchEvent(new Event(type, init));
    const tick = () => new Promise(resolve => nativeSetTimeout(resolve, 0));
    try {
        await import(pathToFileURL(path.join(tree, 'web/js/modules/asset-review.js')).href);
        await tick();
        assert.equal(attempts, 1, '构造失败后本生命周期不安排自动重试');
        assert.equal([...retryTimers.values()].filter(timer => !timer.cancelled).length, 0);

        dispatch('pageshow', {persisted:true});
        await tick();
        assert.equal(attempts, 2, 'BFCache 页面重新进入可开启新生命周期');
        const rejectedHandshake = sockets.at(-1);
        rejectedHandshake.close(1006);
        assert.equal([...retryTimers.values()].filter(timer => !timer.cancelled).length, 0, 'onopen 前 1006 不得重试');
        assert.equal(rejectedHandshake.onclose, null, '关闭后解绑 socket handler');

        dispatch('pageshow', {persisted:true});
        await tick();
        const openedSocket = sockets.at(-1);
        openedSocket.open();
        openedSocket.close(1006);
        const activeRetry = [...retryTimers.entries()].find(([, timer]) => !timer.cancelled);
        assert.ok(activeRetry, '成功 onopen 后断线继续使用有界退避');
        assert.equal(activeRetry[1].delay, 4000);
        dispatch('pagehide');
        assert.equal(activeRetry[1].cancelled, true, '页面 teardown 清除退避 timer');
        assert.equal(openedSocket.onmessage, null, '关闭连接释放消息 handler');

        dispatch('pageshow', {persisted:true});
        await tick();
        const activeSocket = sockets.at(-1);
        dispatch('pagehide');
        assert.equal(activeSocket.closed, true);
        assert.equal(activeSocket.onopen, null);
        assert.equal(activeSocket.onmessage, null);
        assert.equal(activeSocket.onclose, null);
    } finally {
        dispatch('pagehide');
        dropTree(tree);
        for(const [key, descriptor] of saved){
            if(descriptor) Object.defineProperty(globalThis, key, descriptor);
            else delete globalThis[key];
        }
    }
});
