/**
 * Copyright 2026 qinxuedong (Gods-Workbench Authors)
 * SPDX-License-Identifier: FSL-1.1-Apache-2.0
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import {dropTree, installHost, loadProduct, makeProductTree, wait} from './qin-602-asset-view-harness.mjs';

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
        assert.equal(await old, false, '被取代的校验不得覆盖最新代际');
        assert.equal(main.registryAssets[0].version, 3);
    } finally {
        dropTree(tree);
    }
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
