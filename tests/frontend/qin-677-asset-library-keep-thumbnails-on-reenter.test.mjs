/**
 * Copyright 2026 qinxuedong (Gods-Workbench Authors)
 * SPDX-License-Identifier: FSL-1.1-Apache-2.0
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {dropTree, installHost, loadProduct, makeProductTree, wait} from './qin-602-asset-view-harness.mjs';

const jsonResponse = value => Promise.resolve(new Response(JSON.stringify(value), {
    status:200,
    headers:{'content-type':'application/json'},
}));

function makeRegistryFetch(state){
    return async url => {
        const path = String(url);
        if(path.includes('/api/asset-auth/status')){
            if(state.authStatus) return Promise.resolve(new Response('', {status:state.authStatus}));
            return jsonResponse({authenticated:true,auth_mode:'local_account',principal:{user_id:'owner',role:'admin',groups:[]}});
        }
        if(path.includes('/api/storage-settings')) return jsonResponse({revision:state.storageRevision});
        if(path.includes('/api/asset-registry/status')){
            if(state.statusDelay) await wait(state.statusDelay);
            return jsonResponse({revision:state.registryRevision});
        }
        if(path.includes('/api/asset-registry/assets')){
            state.assetListCalls = (state.assetListCalls || 0) + 1;
            const query = new URLSearchParams(path.split('?')[1] || '');
            const folder = query.get('folder_path') || '';
            const allItems = state.assetsByFolder ? (state.assetsByFolder[folder] || []) : (state.items || []);
            const offset = Number(query.get('offset') || 0);
            const limit = Number(query.get('limit') || 100);
            const items = allItems.slice(offset, offset + limit);
            const nextOffset = offset + items.length < allItems.length ? offset + items.length : null;
            return jsonResponse({
                items,
                total:allItems.length,
                total_known:true,
                limit,
                offset,
                has_more:nextOffset !== null,
                next_offset:nextOffset,
            });
        }
        if(path.includes('/api/asset-registry/asset-structures')) return jsonResponse({revision:1,items:[]});
        return jsonResponse({items:[]});
    };
}

function markPreviewLoaded(image, document){
    assert.ok(image, '产品卡片应包含预览图片');
    image.src = new URL(image.dataset.registryPreviewSrc, document.baseURI).href;
    image.dataset.registryPreviewLoaded = 'true';
    image.complete = true;
    image.naturalWidth = 128;
    image.naturalHeight = 72;
    image.removeAttribute('data-registry-preview-src');
    return image;
}

function enableConnectedImageDom(host){
    const document = host.document;
    const previousCss = Object.getOwnPropertyDescriptor(globalThis, 'CSS');
    if(!globalThis.CSS) globalThis.CSS = {escape:value => String(value).replace(/[^a-zA-Z0-9_-]/g, '\\$&')};
    const proto = Object.getPrototypeOf(document.body);
    const innerHTML = Object.getOwnPropertyDescriptor(proto, 'innerHTML');
    const isConnected = Object.getOwnPropertyDescriptor(proto, 'isConnected');
    const src = Object.getOwnPropertyDescriptor(proto, 'src');
    const currentSrc = Object.getOwnPropertyDescriptor(proto, 'currentSrc');
    const replaceWith = Object.getOwnPropertyDescriptor(proto, 'replaceWith');
    Object.defineProperty(proto, 'innerHTML', {configurable:true, get:innerHTML.get, set(value){
        this.childNodes.forEach(node => { node.parentNode = null; });
        innerHTML.set.call(this, value);
    }});
    Object.defineProperty(proto, 'isConnected', {configurable:true, get(){
        let node = this;
        while(node){ if(node === document.documentElement) return true; node = node.parentNode; }
        return false;
    }});
    Object.defineProperty(proto, 'src', {configurable:true, get(){return this.getAttribute('src') || '';}, set(value){this.setAttribute('src', value);}});
    Object.defineProperty(proto, 'currentSrc', {configurable:true, get(){return this.src;}});
    proto.replaceWith = function(node){ const parent = this.parentNode; parent.insertBefore(node, this); parent.removeChild(this); };
    return () => {
        for(const [name, descriptor] of Object.entries({innerHTML, isConnected, src, currentSrc, replaceWith})){
            if(descriptor) Object.defineProperty(proto, name, descriptor);
            else delete proto[name];
        }
        if(previousCss) Object.defineProperty(globalThis, 'CSS', previousCss); else delete globalThis.CSS;
    };
}

function enableScopeCardQueries(host){
    const proto = Object.getPrototypeOf(host.document.body);
    const previous = Object.getOwnPropertyDescriptor(proto, 'querySelectorAll');
    proto.querySelectorAll = function(selector){
        if(selector === ':scope > .registry-card') return this.children.filter(node => node.matches('.registry-card'));
        return previous.value.call(this, selector);
    };
    return () => Object.defineProperty(proto, 'querySelectorAll', previous);
}

async function createLiveShellHarness(host, tree, lifecycle){
    const document = host.document;
    const globalNames = ['location','history','DOMParser','fetch','WorkbenchShortcuts','GWOmnibar','GWWorkbenchShell'];
    const savedGlobals = new Map(globalNames.map(name => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
    const restoreDocumentQuery = Object.getOwnPropertyDescriptor(document, 'querySelector');
    const restoreDocumentQueryAll = Object.getOwnPropertyDescriptor(document, 'querySelectorAll');
    const restoreDocumentImport = Object.getOwnPropertyDescriptor(document, 'importNode');
    const bodyAttributes = document.body.attributes;
    const originalAttributeIterator = bodyAttributes[Symbol.iterator];
    bodyAttributes[Symbol.iterator] = function*(){
        for(const [name, value] of originalAttributeIterator.call(this)) yield {name, value};
    };
    const location = {href:'http://127.0.0.1:2077/static/pages/assets.html',origin:'http://127.0.0.1:2077',pathname:'/static/pages/assets.html',search:'',hash:''};
    Object.defineProperty(globalThis, 'location', {configurable:true,writable:true,value:location});
    Object.defineProperty(globalThis, 'history', {configurable:true,writable:true,value:{pushState(){}}});
    Object.defineProperty(globalThis, 'WorkbenchShortcuts', {configurable:true,writable:true,value:{bind(){}}});
    Object.defineProperty(globalThis, 'GWOmnibar', {configurable:true,writable:true,value:{init(){}}});
    const originalFetch = globalThis.fetch;
    Object.defineProperty(globalThis, 'fetch', {configurable:true,writable:true,value:async (url, init) => {
        const target = String(url);
        if(target.includes('/static/pages/')) return {ok:true,status:200,text:async()=>target};
        return originalFetch(url, init);
    }});

    const assetFrame = document.createElement('iframe');
    assetFrame.id = 'assetVaultFrame';
    assetFrame.contentWindow = {GWAssetSessionLifecycle:lifecycle};
    const routeWorkspaces = [];
    function workspace(frame=null){
        const node = document.createElement('main');
        node.className = 'app-shell-workspace';
        node.hidden = false;
        node.inert = false;
        node.style.display = '';
        if(frame) node.appendChild(frame);
        const originalQuery = node.querySelector.bind(node);
        node.querySelector = selector => selector === '#assetVaultFrame' ? frame
            : selector === ':scope > aside' ? null : originalQuery(selector);
        node.after = next => node.parentNode.insertBefore(next, node.nextElementSibling);
        node.replaceWith = next => { node.parentNode.insertBefore(next, node); node.remove(); };
        routeWorkspaces.push(node);
        return node;
    }
    const assetWorkspace = workspace(assetFrame);
    document.body.appendChild(assetWorkspace);
    const originalQuery = document.querySelector.bind(document);
    const originalQueryAll = document.querySelectorAll.bind(document);
    document.querySelector = selector => selector === '.app-shell-workspace' ? assetWorkspace : originalQuery(selector);
    document.querySelectorAll = selector => selector === 'body > script' ? [] : originalQueryAll(selector);
    document.importNode = node => node;
    const parser = class {
        parseFromString(source){
            const kind = String(source).endsWith('/assets.html') ? 'assets' : 'projects';
            const routeWorkspace = workspace(kind === 'assets' ? assetFrame : null);
            return {
                body:{className:`route-${kind}`,attributes:[]},
                head:{querySelectorAll(){return [];},baseURI:location.href},
                title:kind,
                baseURI:location.href,
                querySelector(selector){
                    if(selector === '.app-shell-workspace') return routeWorkspace;
                    return null;
                },
                querySelectorAll(){return [];},
            };
        }
    };
    Object.defineProperty(globalThis, 'DOMParser', {configurable:true,writable:true,value:parser});
    await import(pathToFileURL(path.join(tree, 'web/js/core/workbench-shell.js')).href);

    async function navigateTo(href){
        const link = document.createElement('a');
        link.className = 'nav-pill-btn';
        link.setAttribute('href', href);
        link.href = new URL(href, location.href).href;
        const event = {type:'click',target:link,button:0,defaultPrevented:false,
            preventDefault(){this.defaultPrevented = true;}};
        const routeLoaded = new Promise((resolve,reject) => {
            const timer = setTimeout(() => reject(new Error(`真实工作台路由未完成：${href}`)), 10000);
            const listener = value => {
                clearTimeout(timer);
                document.removeEventListener('gw:route-loaded', listener);
                resolve(value);
            };
            document.addEventListener('gw:route-loaded', listener);
        });
        document.dispatchEvent(event);
        assert.equal(event.defaultPrevented, true, '导航点击应由 workbench-shell 接管');
        await routeLoaded;
    }

    return {
        assetWorkspace,
        assetFrame,
        document,
        routeWorkspaces,
        navigateTo,
        restore(){
            if(restoreDocumentQuery) Object.defineProperty(document, 'querySelector', restoreDocumentQuery); else delete document.querySelector;
            if(restoreDocumentQueryAll) Object.defineProperty(document, 'querySelectorAll', restoreDocumentQueryAll); else delete document.querySelectorAll;
            if(restoreDocumentImport) Object.defineProperty(document, 'importNode', restoreDocumentImport); else delete document.importNode;
            bodyAttributes[Symbol.iterator] = originalAttributeIterator;
            for(const [name, descriptor] of savedGlobals){
                if(descriptor) Object.defineProperty(globalThis, name, descriptor); else delete globalThis[name];
            }
        },
    };
}

test('会话恢复只接受当前主体、可见列表及版本一致的权威结果', async () => {
    const item = {id:'qin677-image', asset_id:'qin677-image', name:'image.png', kind:'image',
        is_remote:true, public_url:'/image.png', version:1, updated_at:1};
    const other = {...item, id:'qin677-other', asset_id:'qin677-other', public_url:'/other.png'};
    const state = {actor:'owner', version:1, visible:true, deny:false, hold:false};
    let releaseHeld;
    let heldStarted;
    const held = new Promise(resolve => { heldStarted = resolve; });
    const json = value => Promise.resolve(new Response(JSON.stringify(value), {status:200, headers:{'content-type':'application/json'}}));
    const fetchImpl = url => {
        const path = String(url);
        if(path.includes('/api/asset-auth/status')) return json({authenticated:true, auth_mode:'local_account', principal:{user_id:state.actor, role:'admin', groups:[]}});
        if(path.includes('/api/storage-settings')) return json({revision:1});
        if(path.includes('/api/asset-registry/status')) return json({revision:7});
        if(path.includes('/api/asset-registry/asset-structures')) return json({revision:1, items:[]});
        if(path.includes('/api/asset-registry/assets')) {
            if(state.deny) return Promise.resolve(new Response('', {status:403}));
            const body = {items:[...(state.visible ? [{...item, version:state.version}] : []), other], next_offset:null};
            if(state.hold){ state.hold = false; heldStarted(); return new Promise(resolve => { releaseHeld = () => resolve(new Response(JSON.stringify(body), {status:200})); }); }
            return json(body);
        }
        return json({items:[]});
    };
    const host = installHost({embedded:true, fetchImpl});
    const tree = makeProductTree();
    try {
        const main = await loadProduct(tree);
        main.setActiveTab('registry');
        main.setRegistryAssets([{...item, url:item.public_url}, {...other, url:other.public_url}]);
        await globalThis.GWAssetSessionLifecycle.suspend();
        assert.equal(await globalThis.GWAssetSessionLifecycle.resume(), true);
        state.version = 2;
        assert.equal(await globalThis.GWAssetSessionLifecycle.resume(), true);
        assert.equal(main.registryAssets[0].version, 2, '版本变化必须替换旧记录');
        assert.equal(main.registryAssets[1].id, other.id, '另一条可见素材仍保留');
        state.visible = false;
        assert.equal(await globalThis.GWAssetSessionLifecycle.resume(), true);
        assert.deepEqual(main.registryAssets.map(record => record.id), [other.id], '不可见素材不得恢复，其他素材仍保留');
        state.visible = true; state.actor = 'other';
        assert.equal(await globalThis.GWAssetSessionLifecycle.resume(), false, '不同主体不得恢复旧视图');
        state.actor = 'owner'; state.deny = true; main.setRegistryAssets([{...item, url:item.public_url}]);
        assert.equal(await globalThis.GWAssetSessionLifecycle.resume(), false, '读取失败不得绕过权威校验');
        state.deny = false; state.version = 2; state.hold = true;
        const old = globalThis.GWAssetSessionLifecycle.resume();
        await held;
        state.version = 3;
        assert.equal(await globalThis.GWAssetSessionLifecycle.resume(), true);
        releaseHeld();
        assert.equal(await old, null, '被取代的校验必须判为已过期，且不得覆盖最新代际');
        assert.equal(main.registryAssets[0].version, 3);
    } finally {
        dropTree(tree);
    }
});

test('隐藏工作台页签下资产 iframe 忽略全局搜索消息', async () => {
    const asset = {id:'qin677-hidden-search', name:'hidden.png', kind:'image', is_remote:true, url:'/hidden.png', version:1};
    const state = {items:[asset], storageRevision:1, registryRevision:7};
    const host = installHost({embedded:true, fetchImpl:makeRegistryFetch(state)});
    const restoreCss = enableConnectedImageDom(host);
    const tree = makeProductTree();
    const previousFrameElement = Object.getOwnPropertyDescriptor(globalThis, 'frameElement');
    const hiddenWorkspace = {hidden:true, inert:true, style:{display:'none'}, parentElement:null, hasAttribute(){return false;}};
    const frameElement = {hidden:false, inert:false, style:{display:'block'}, parentElement:hiddenWorkspace, hasAttribute(){return false;}};
    Object.defineProperty(globalThis, 'frameElement', {configurable:true, writable:true, value:frameElement});
    try {
        await loadProduct(tree);
        const requestsBefore = host.requests.filter(request => request.url.includes('/api/asset-registry/assets')).length;
        globalThis.dispatchEvent({
            type:'message',
            origin:globalThis.location.origin,
            source:globalThis,
            data:{type:'asset-global-search', asset_id:asset.id},
        });
        await wait(40);
        const requestsAfter = host.requests.filter(request => request.url.includes('/api/asset-registry/assets')).length;
        assert.equal(requestsAfter, requestsBefore, '隐藏的资产工作区不得因其他页签的全局搜索触发列表请求');
    } finally {
        if(previousFrameElement) Object.defineProperty(globalThis, 'frameElement', previousFrameElement);
        else delete globalThis.frameElement;
        await wait(100);
        dropTree(tree);
        restoreCss();
    }
});

test('隐藏资产库的 0×0 ResizeObserver 回调不污染卡片高度状态', async () => {
    const asset = {id:'qin677-zero-measure', name:'measure.png', kind:'image', is_remote:true, url:'/measure.png', version:1};
    const host = installHost({embedded:true});
    const restoreCss = enableConnectedImageDom(host);
    const restoreScopeQueries = enableScopeCardQueries(host);
    const tree = makeProductTree();
    const previousResizeObserver = Object.getOwnPropertyDescriptor(globalThis, 'ResizeObserver');
    const observers = [];
    class RecordingResizeObserver {
        constructor(callback){ this.callback = callback; this.targets = []; observers.push(this); }
        observe(target){ this.targets.push(target); }
        disconnect(){}
        deliver(entries){ this.callback(entries, this); }
    }
    Object.defineProperty(globalThis, 'ResizeObserver', {configurable:true, writable:true, value:RecordingResizeObserver});
    const previousFrameElement = Object.getOwnPropertyDescriptor(globalThis, 'frameElement');
    const hiddenWorkspace = {hidden:true, inert:true, style:{display:'none'}, parentElement:null, hasAttribute(){return false;}};
    Object.defineProperty(globalThis, 'frameElement', {configurable:true, writable:true, value:{
        hidden:false, inert:false, style:{display:'block'}, parentElement:hiddenWorkspace, hasAttribute(){return false;},
    }});
    try {
        const main = await loadProduct(tree);
        main.setActiveTab('registry');
        main.setRegistryLoading(false);
        main.setRegistryAssets([asset]);
        main.render();
        await wait(30);
        const card = host.root.querySelector('.registry-card');
        assert.ok(card, '网格应挂载一张真实资产卡片');
        const observer = observers.find(value => value.targets.includes(card));
        assert.ok(observer, '生产 masonry ResizeObserver 应观察真实卡片');
        delete card.dataset.registryMasonryDirty;
        observer.deliver([{target:card, contentRect:{width:0, height:0}}]);
        assert.equal(card.dataset.registryMasonryDirty, undefined, '隐藏态 0×0 测量不得将卡片标为待高度缓存');
    } finally {
        if(previousFrameElement) Object.defineProperty(globalThis, 'frameElement', previousFrameElement);
        else delete globalThis.frameElement;
        if(previousResizeObserver) Object.defineProperty(globalThis, 'ResizeObserver', previousResizeObserver);
        else delete globalThis.ResizeObserver;
        await globalThis.GWAssetSessionLifecycle?.suspend?.();
        await wait(100);
        dropTree(tree);
        restoreScopeQueries();
        restoreCss();
    }
});

test('挂起资产库保留其他目录与虚拟窗口已缓存的成功图片', async () => {
    const a = {id:'qin677-suspend-a', name:'a.png', kind:'image', is_remote:true, url:'/a.png', version:1, root_id:'qin677-root', relative_path:'A/a.png'};
    const b = {id:'qin677-suspend-b', name:'b.png', kind:'image', is_remote:true, url:'/b.png', version:1, root_id:'qin677-root', relative_path:'B/b.png'};
    const state = {assetsByFolder:{A:[a],B:[b]}, storageRevision:1, registryRevision:7};
    const host = installHost({embedded:true, fetchImpl:makeRegistryFetch(state)});
    const restoreCss = enableConnectedImageDom(host);
    const tree = makeProductTree();
    host.document.baseURI = 'http://127.0.0.1:2077/';
    try {
        const main = await loadProduct(tree);
        main.setActiveTab('registry');
        main.setRegistryNavFolder({rootId:'qin677-root', path:'A'});
        main.setRegistryLoading(false);
        main.setRegistryAssets([a]);
        main.render();
        const imageA = markPreviewLoaded(host.root.querySelector('img[data-registry-preview-src]'), host.document);

        main.setRegistryNavFolder({rootId:'qin677-root', path:'B'});
        main.setRegistryAssets([b]);
        main.render();
        await globalThis.GWAssetSessionLifecycle.suspend();
        assert.equal(await globalThis.GWAssetSessionLifecycle.resume(), true);
        main.setRegistryNavFolder({rootId:'qin677-root', path:'A'});
        main.setRegistryAssets([a]);
        main.render();
        assert.equal(
            host.root.querySelector('img[data-registry-preview-loaded="true"]') === imageA,
            true,
            '切回目录 A 应复用离开前成功出图的节点',
        );
    } finally {
        await globalThis.GWAssetSessionLifecycle?.suspend?.();
        await wait(100);
        dropTree(tree);
        restoreCss();
    }
});

test('恢复会话会抓取空列表新增项，并并入已加载范围内的尾部新增资产', async () => {
    const first = {id:'qin677-empty-new', name:'first.png', kind:'image', is_remote:true, url:'/first.png', version:1};
    const second = {id:'qin677-tail-new', name:'second.png', kind:'image', is_remote:true, url:'/second.png', version:1};
    const state = {items:[], storageRevision:1, registryRevision:7};
    const host = installHost({embedded:true, fetchImpl:makeRegistryFetch(state)});
    const restoreCss = enableConnectedImageDom(host);
    const tree = makeProductTree();
    try {
        const main = await loadProduct(tree);
        main.setActiveTab('registry');
        main.setRegistryAssets([]);
        await globalThis.GWAssetSessionLifecycle.suspend();
        state.items = [first];
        assert.equal(await globalThis.GWAssetSessionLifecycle.resume(), true);
        assert.deepEqual(main.registryAssets.map(item => item.id), [first.id], '离开时为空的目录也必须查询首屏');
        await globalThis.GWAssetSessionLifecycle.suspend();
        state.items = [first, second];
        assert.equal(await globalThis.GWAssetSessionLifecycle.resume(), true);
        assert.deepEqual(main.registryAssets.map(item => item.id), [first.id, second.id], '同一结果页新增的尾部资产必须并入恢复列表');
    } finally {
        await globalThis.GWAssetSessionLifecycle?.suspend?.();
        await wait(100);
        dropTree(tree);
        restoreCss();
    }
});

test('资产路由即使先清理瞬态选择 DOM 也恢复权威列表内多选状态', async () => {
    const asset = {id:'qin677-selection-restore', name:'selected.png', kind:'image', is_remote:true, url:'/selected.png', version:1};
    const state = {items:[asset], storageRevision:1, registryRevision:7};
    const host = installHost({embedded:true, fetchImpl:makeRegistryFetch(state)});
    const restoreCss = enableConnectedImageDom(host);
    const tree = makeProductTree();
    try {
        const main = await loadProduct(tree);
        main.setRegistryStatus({revision:7});
        main.setActiveTab('registry');
        main.setRegistryAssets([asset]);
        main.render();
        globalThis.registrySelectedIds.add(asset.id);
        assert.equal(globalThis.registrySelectedIds.has(asset.id), true, '选择 ID 写入真实产品状态');
        main.syncRegistrySelectionDom();

        globalThis.registrySelectedIds.clear();
        assert.equal(globalThis.registrySelectedIds.has(asset.id), false, '模拟路由焦点清理先于挂起入口发生');
        await globalThis.GWAssetSessionLifecycle.suspend();
        assert.equal(await globalThis.GWAssetSessionLifecycle.resume(), true, '主体与资产仍有效');

        assert.equal(globalThis.registrySelectedIds.has(asset.id), true, '仅恢复权威列表内仍可见的原选择');
    } finally {
        await globalThis.GWAssetSessionLifecycle?.suspend?.();
        await wait(100);
        dropTree(tree);
        restoreCss();
    }
});

test('storage revision 经权威会话校验推进后仍可复用页面缓存与图片', async () => {
    const asset = {id:'qin677-storage-revision', name:'revision.png', kind:'image', is_remote:true, url:'/revision.png', version:1};
    const state = {items:[asset], storageRevision:1, registryRevision:7};
    const host = installHost({embedded:true, fetchImpl:makeRegistryFetch(state)});
    const restoreCss = enableConnectedImageDom(host);
    const tree = makeProductTree();
    host.document.baseURI = 'http://127.0.0.1:2077/';
    try {
        const main = await loadProduct(tree);
        main.setRegistryStatus({revision:7});
        main.storageSettingsState.revision = 1;
        main.setActiveTab('registry');
        main.setRegistryAssets([asset]);
        main.render();
        const image = markPreviewLoaded(host.root.querySelector('img[data-registry-preview-src]'), host.document);

        await globalThis.GWAssetSessionLifecycle.suspend();
        state.storageRevision = 2;
        assert.equal(await globalThis.GWAssetSessionLifecycle.resume(), true, '合法存储设置更新后同主体会话可重新校验');
        await main.refreshRegistryAssets(false);
        main.render();
        assert.equal(main.registryAssetsQueryCache.size > 0, true, '当前 revision 的列表页进入查询缓存');
        const callsBeforeWarmReuse = state.assetListCalls;
        const pending = main.refreshRegistryAssets(true, {reuseCache:true});
        await wait(30);
        assert.equal(host.root.querySelector('img[data-registry-preview-loaded="true"]') === image, true, 'reuseCache 校验期间已出图保持可见');
        await pending;
        assert.equal(state.assetListCalls, callsBeforeWarmReuse, '最近一次权威 revision 必须允许稳定缓存命中');
        assert.equal(host.root.querySelector('img[data-registry-preview-loaded="true"]') === image, true);
    } finally {
        await globalThis.GWAssetSessionLifecycle?.suspend?.();
        await wait(100);
        dropTree(tree);
        restoreCss();
    }
});

test('主体校验暂不可达时保留暖图与会话，连接恢复后可继续验证', async () => {
    const asset = {id:'qin677-transient-auth', name:'transient.png', kind:'image', is_remote:true, url:'/transient.png', version:1};
    const state = {items:[asset], storageRevision:1, registryRevision:7, authStatus:0};
    const host = installHost({embedded:true, fetchImpl:makeRegistryFetch(state)});
    const restoreCss = enableConnectedImageDom(host);
    const tree = makeProductTree();
    host.document.baseURI = 'http://127.0.0.1:2077/';
    try {
        const main = await loadProduct(tree);
        main.setRegistryStatus({revision:7});
        main.setActiveTab('registry');
        main.setRegistryAssets([asset]);
        main.render();
        const image = markPreviewLoaded(host.root.querySelector('img[data-registry-preview-src]'), host.document);
        await globalThis.GWAssetSessionLifecycle.suspend();
        image.remove();
        assert.equal(image.isConnected, false, '模拟路由重绘：原图片节点暂时脱离 DOM');

        state.authStatus = 503;
        assert.equal(await globalThis.GWAssetSessionLifecycle.resume(), null, '服务暂不可达必须返回未验证，而不是身份失效');
        assert.equal(image.isConnected, false, '暂时失败不得把已脱离的缓存节点替换成空占位节点');

        state.authStatus = 0;
        assert.equal(await globalThis.GWAssetSessionLifecycle.resume(), true, '连接恢复后可再次完成权威校验');
        main.render();
        globalThis.GWAssetSessionLifecycle.visible();
        assert.equal(host.root.querySelector('img[data-registry-preview-loaded="true"]') === image, true, '恢复校验后继续显示同一张已解码图片');
    } finally {
        await globalThis.GWAssetSessionLifecycle?.suspend?.();
        await wait(100);
        dropTree(tree);
        restoreCss();
    }
});

test('reuseCache 切回 A 目录在 1500ms 与 5000ms 校验延迟下不清屏不重跑预览', async () => {
    const a = {id:'qin677-folder-a', name:'folder-a.png', kind:'image', is_remote:true, url:'/folder-a.png', version:1, root_id:'qin677-root', relative_path:'A/folder-a.png'};
    const b = {id:'qin677-folder-b', name:'folder-b.png', kind:'image', is_remote:true, url:'/folder-b.png', version:1, root_id:'qin677-root', relative_path:'B/folder-b.png'};
    const state = {
        assetsByFolder:{A:[a],B:[b]},
        storageRevision:1,
        registryRevision:7,
        statusDelay:0,
        assetListCalls:0,
    };
    const host = installHost({embedded:true, fetchImpl:makeRegistryFetch(state)});
    const restoreCss = enableConnectedImageDom(host);
    const restoreScopeQueries = enableScopeCardQueries(host);
    const tree = makeProductTree();
    host.document.baseURI = 'http://127.0.0.1:2077/';
    try {
        const main = await loadProduct(tree);
        main.setRegistryStatus({revision:7});
        main.storageSettingsState.revision = 1;
        main.setActiveTab('registry');
        main.setRegistryNavFolder({rootId:'qin677-root', path:'A'});
        await main.refreshRegistryAssets(false);
        main.render();
        const imageA = markPreviewLoaded(host.root.querySelector('img[data-registry-preview-src]'), host.document);
        const scrollRoot = host.root.querySelector('.registry-assets-scroll');
        assert.ok(scrollRoot, '资产列表应有独立滚动容器');
        scrollRoot.scrollTop = 380;

        main.setRegistryNavFolder({rootId:'qin677-root', path:'B'});
        await main.refreshRegistryAssets(false, {reuseCache:true});
        main.render();
        assert.equal(main.registryAssets[0].id, b.id);

        for(const delay of [1500,5000]){
            main.setRegistryNavFolder({rootId:'qin677-root', path:'A'});
            state.statusDelay = delay;
            const listCalls = state.assetListCalls;
            const pending = main.refreshRegistryAssets(true, {reuseCache:true});
            await wait(40);
            assert.strictEqual(
                host.root.querySelector('img[data-registry-preview-loaded="true"]') === imageA,
                true,
                String(delay) + 'ms 权威校验期间应直接显示目录 A 的原缩略图',
            );
            assert.equal(host.root.textContent.includes('正在加载…'), false, '热目录切换不得整面显示加载占位');
            await pending;
            assert.equal(state.assetListCalls, listCalls, '热目录切换不得重新取资产列表或触发缩略图请求');
            assert.equal(host.root.querySelector('img[data-registry-preview-loaded="true"]') === imageA, true);
            assert.equal(scrollRoot.scrollTop, 380, '热切目录不得重置列表滚动位置');

            if(delay !== 5000){
                state.statusDelay = 0;
                main.setRegistryNavFolder({rootId:'qin677-root', path:'B'});
                await main.refreshRegistryAssets(true, {reuseCache:true});
            }
        }
    } finally {
        await globalThis.GWAssetSessionLifecycle?.suspend?.();
        await wait(100);
        dropTree(tree);
        restoreScopeQueries();
        restoreCss();
    }
});

test('workbench-shell navigate 对真实路由调用资产会话 lifecycle hooks', async () => {
    const state = {
        scrollTop:432,
        selectedIds:new Set(['qin677-selected']),
        image:{src:'/already-loaded.png', complete:true, naturalWidth:128},
        snapshot:null,
        resumeDelay:0,
        suspendCalls:0,
        resumeCalls:0,
        visibleCalls:0,
    };
    const lifecycle = {
        async suspend(){
            state.suspendCalls += 1;
            state.snapshot = {scrollTop:state.scrollTop, selectedIds:[...state.selectedIds]};
        },
        async resume(){
            state.resumeCalls += 1;
            if(state.resumeDelay) await wait(state.resumeDelay);
            return true;
        },
        visible(){
            state.visibleCalls += 1;
            state.scrollTop = state.snapshot.scrollTop;
            state.selectedIds = new Set(state.snapshot.selectedIds);
        },
    };
    const host = installHost({embedded:true});
    const tree = makeProductTree();
    const route = await createLiveShellHarness(host, tree, lifecycle);
    try {
        for(const delay of [1500,5000]){
            state.scrollTop = 432;
            state.selectedIds = new Set(['qin677-selected']);
            await route.navigateTo('/static/pages/projects.html');
            assert.equal(route.assetWorkspace.hidden, true);
            assert.equal(route.assetWorkspace.inert, true);
            state.scrollTop = 0;
            state.selectedIds.clear();
            state.resumeDelay = delay;
            const started = Date.now();
            await route.navigateTo('/static/pages/assets.html');
            const elapsed = Date.now() - started;
            assert.ok(elapsed >= delay - 30, `${delay}ms 延迟应覆盖真实 navigate 恢复路径（耗时 ${elapsed}ms，resume ${state.resumeCalls} 次）`);
            assert.equal(route.assetWorkspace.parentNode, host.document.body, '应恢复原资产工作区而非创建新 iframe');
            assert.equal(route.assetWorkspace.querySelector('#assetVaultFrame'), route.assetFrame, '原 iframe 节点须保留');
            assert.equal(route.assetFrame.contentWindow.GWAssetSessionLifecycle, lifecycle, '子帧文档与已解码缩略图对象须保留');
            assert.equal(route.assetWorkspace.hidden, false);
            assert.equal(route.assetWorkspace.inert, false);
            assert.equal(state.scrollTop, 432);
            assert.deepEqual([...state.selectedIds], ['qin677-selected']);
            assert.equal(state.resumeCalls, state.visibleCalls);
        }
        assert.equal(state.suspendCalls, 2);
        assert.equal(state.resumeCalls, 2);
    } finally {
        route.restore();
        dropTree(tree);
    }
});

test('可选 Chromium 验收：真实 iframe 离开返回、预览延迟与四宽双主题布局', {skip:process.env.GW_QIN677_REAL_BROWSER !== '1'}, () => {
    const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
    const testPath = path.join(repoRoot, 'tests/frontend/qin-677-asset-library-browser-e2e.py');
    const result = spawnSync(process.env.PYTHON || 'python', ['-m','pytest','-q','-s',testPath], {
        cwd:repoRoot,
        encoding:'utf8',
        timeout:20 * 60 * 1000,
        maxBuffer:4 * 1024 * 1024,
    });
    if(result.stdout) process.stdout.write(result.stdout);
    if(result.stderr) process.stderr.write(result.stderr);
    assert.equal(result.error, undefined, `启动真实 Chromium 验收失败：${result.error || ''}`);
    assert.equal(result.status, 0, `真实 Chromium 验收失败（exit=${result.status}）：\n${result.stdout}\n${result.stderr}`);
});


test('OIDC 会话绑定主体、发行者与信任配置', async () => {
    const state = {issuer:'https://identity.example.test', generation:'one'};
    const json = data => Promise.resolve(new Response(JSON.stringify(data), {status:200}));
    const host = installHost({embedded:true, fetchImpl:url => {
        const path=String(url);
        if(path.includes('/api/asset-auth/status')) return json({authenticated:true,auth_mode:'oidc',principal:{username:'subject',issuer:state.issuer,audience:'app',config_generation:state.generation,role:'editor',groups:[]}});
        if(path.includes('/api/storage-settings')) return json({revision:1});
        if(path.includes('/api/asset-registry/status')) return json({revision:1});
        return json({items:[],revision:1});
    }});
    const tree=makeProductTree();
    try {
        const main=await loadProduct(tree); main.setActiveTab('registry'); main.setRegistryAssets([]);
        await globalThis.GWAssetSessionLifecycle.suspend();
        assert.equal(await globalThis.GWAssetSessionLifecycle.resume(),true);
        state.generation='two';
        assert.equal(await globalThis.GWAssetSessionLifecycle.resume(),false, '信任配置变更不得恢复旧会话');
    } finally { dropTree(tree); }
});

test('受信本机免登完成后再采集身份与存储版本', async () => {
    let finishBootstrap;
    let statusCalls=0;
    const previous=Object.getOwnPropertyDescriptor(globalThis,'GWTrustedLocal');
    const ready=new Promise(resolve=>{finishBootstrap=resolve;});
    const json = data => Promise.resolve(new Response(JSON.stringify(data), {status:200}));
    const host=installHost({embedded:true,fetchImpl:url=>{
        const path=String(url);
        if(path.includes('/api/asset-auth/status')){ statusCalls+=1; return json({authenticated:true,auth_mode:'local_account',principal:{user_id:'owner',role:'admin'}}); }
        if(path.includes('/api/storage-settings') || path.includes('/api/asset-registry/status')) return json({revision:1});
        return json({items:[],revision:1});
    }});
    globalThis.GWTrustedLocal={ready};
    const tree=makeProductTree();
    try {
        const main=await loadProduct(tree); main.setActiveTab('registry'); main.setRegistryAssets([]);
        assert.equal(statusCalls,0,'免登未结束前不得将空身份固定为会话身份');
        finishBootstrap();
        await globalThis.GWAssetSessionLifecycle.suspend();
        assert.equal(await globalThis.GWAssetSessionLifecycle.resume(),true);
    } finally {
        finishBootstrap(); dropTree(tree);
        if(previous) Object.defineProperty(globalThis,'GWTrustedLocal',previous); else delete globalThis.GWTrustedLocal;
    }
});

test('同一文档切走再切回时复用成功图片，版本变化时不复用', async () => {
    const host = installHost({embedded:true});
    const tree = makeProductTree();
    const previousCss = Object.getOwnPropertyDescriptor(globalThis, 'CSS');
    if(!globalThis.CSS) globalThis.CSS = {escape:value => String(value).replace(/[^a-zA-Z0-9_-]/g, '\\$&')};
    const doc = host.document;
    doc.baseURI = 'http://example.test/';
    const proto = Object.getPrototypeOf(doc.body);
    const innerHTML = Object.getOwnPropertyDescriptor(proto, 'innerHTML');
    Object.defineProperty(proto, 'innerHTML', {configurable:true, get:innerHTML.get, set(value){
        this.childNodes.forEach(node => { node.parentNode = null; });
        innerHTML.set.call(this, value);
    }});
    Object.defineProperty(proto, 'isConnected', {configurable:true, get(){
        let node=this; while(node){ if(node===doc.documentElement) return true; node=node.parentNode; } return false;
    }});
    proto.replaceWith = function(node){ const parent=this.parentNode; parent.insertBefore(node,this); parent.removeChild(this); };
    Object.defineProperty(proto, 'src', {configurable:true, get(){return this.getAttribute('src') || '';}, set(value){this.setAttribute('src',value);}});
    Object.defineProperty(proto, 'currentSrc', {configurable:true, get(){return this.src;}});
    try {
        const main = await loadProduct(tree);
        const a = {id:'qin677-a', name:'a.png', kind:'image', is_remote:true, url:'/a.png', version:1};
        const b = {id:'qin677-b', name:'b.png', kind:'image', is_remote:true, url:'/b.png', version:1};
        main.setActiveTab('registry'); main.setRegistryLoading(false); main.setRegistryAssets([a]); main.render();
        const image = host.root.querySelector('img[data-registry-preview-src]');
        assert.ok(image, '生产卡片应包含待加载的缩略图');
        image.src = new URL(image.dataset.registryPreviewSrc,doc.baseURI).href;
        image.dataset.registryPreviewLoaded = 'true'; image.complete = true; image.naturalWidth = 128;
        image.removeAttribute('data-registry-preview-src');
        main.setRegistryAssets([b]); main.render();
        main.setRegistryAssets([a]); main.render();
        assert.equal(host.root.querySelector('img[data-registry-preview-loaded="true"]'),image, '切回后应复用原成功图片节点');
        main.setRegistryAssets([b]); main.render();
        main.setRegistryAssets([{...a,version:2}]); main.render();
        assert.notEqual(host.root.querySelector('img[data-registry-preview-loaded="true"]'),image, '版本变化不得复用旧图片');
        const failed = host.root.querySelector('img[data-registry-preview-src]');
        failed.src = new URL(failed.dataset.registryPreviewSrc,doc.baseURI).href;
        failed.dataset.registryPreviewLoaded = 'true'; failed.dataset.registryPreviewFailed = 'true';
        failed.complete = true; failed.naturalWidth = 128; failed.removeAttribute('data-registry-preview-src');
        main.setRegistryAssets([b]); main.render();
        main.setRegistryAssets([{...a,version:2}]); main.render();
        assert.notEqual(host.root.querySelector('img[data-registry-preview-loaded="true"]'),failed, '失败图片不得进入缓存');

        const batches = [0,1,2].map(group => Array.from({length:100}, (_, index) => ({
            id:`qin677-${group}-${index}`, name:`${group}-${index}.png`, kind:'image', is_remote:true,
            url:`/images/${group}-${index}.png`, version:1,
        })));
        for(const batch of batches){
            main.setRegistryAssets(batch); main.render();
            for(const node of host.root.querySelectorAll('img[data-registry-preview-src]')){
                node.src = new URL(node.dataset.registryPreviewSrc,doc.baseURI).href;
                node.dataset.registryPreviewLoaded='true'; node.complete=true; node.naturalWidth=128;
                node.removeAttribute('data-registry-preview-src');
            }
        }
        main.setRegistryAssets(batches[0]); main.render();
        const restored = host.root.querySelectorAll('img[data-registry-preview-loaded="true"]').length;
        assert.ok(restored > 0 && restored <= 56, `缓存须有界逐出旧图，实际复用 ${restored}`);
    } finally {
        await globalThis.GWAssetSessionLifecycle?.suspend();
        await wait(100);
        dropTree(tree);
        if(previousCss) Object.defineProperty(globalThis, 'CSS', previousCss); else delete globalThis.CSS;
    }
});
