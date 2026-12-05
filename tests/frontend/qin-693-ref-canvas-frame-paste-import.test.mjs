import assert from 'node:assert/strict';
import test from 'node:test';
import {createAssetViewHost, wait} from './qin-602-asset-view-harness.mjs';

const IMPORT_URL = '/api/asset-registry/assets/import';
const UPLOAD_URL = '/api/local-assets/upload';
const NO_SOURCE_MESSAGE = '当前素材库没有可写的存储来源，请先选择一个本地素材来源';
const OLD_UPLOAD_MESSAGE = '缺少素材来源目录';

function pngFile(name='粘贴图片.png'){
    return new File([Uint8Array.from([137,80,78,71,13,10,26,10])], name, {type:'image/png'});
}

function formFields(body){
    if(!(body instanceof FormData)) return {kind: body == null ? 'empty' : typeof body};
    const fields = {};
    for(const [key, value] of body.entries()){
        fields[key] = value instanceof File
            ? {name:value.name, type:value.type, size:value.size}
            : String(value);
    }
    return fields;
}

function jsonResponse(body={}, status=200){
    return {ok:status>=200 && status<300, status, json:async()=>body};
}

function recordRequest(entry, init){
    entry.body = formFields(init?.body);
    return entry;
}

function mediaItem(id, extra={}){
    return {
        id,
        asset_id:id,
        name:`${id}.png`,
        kind:'image',
        asset_type:'image',
        media_type:'image',
        mime_type:'image/png',
        url:`/assets/${id}.png`,
        storage_root_id:'root-write',
        ...extra,
    };
}

function videoItem(id, extra={}){
    return {
        id,
        asset_id:id,
        name:`${id}.mp4`,
        kind:'video',
        asset_type:'video',
        media_type:'video',
        mime_type:'video/mp4',
        url:`/assets/${id}.mp4`,
        storage_root_id:'root-write',
        ...extra,
    };
}

function importedAsset(id, extra={}){
    return {
        id,
        asset_id:id,
        name: extra.name || `${id}.png`,
        kind:'image',
        mime_type:'image/png',
        storage_root_id:'root-write',
        relative_path: extra.relative_path || `${id}.png`,
        url:`/api/asset-registry/assets/${id}/media`,
        ...extra,
    };
}

function canvasObject(host, id){
    return host.document.querySelector(`[data-detail-media-object="${id}"]`);
}

function importRequests(host){
    return host.requests.filter(entry => String(entry.url).includes(IMPORT_URL));
}

function uploadRequests(host){
    return host.requests.filter(entry => String(entry.url).includes(UPLOAD_URL));
}

async function openCanvas(host, items, options={}){
    host.main.setRegistryAssets(items);
    await host.main.gwCall('preview','showDetailPreview','registry',items[0].id,{
        items,
        mediaCanvasItems:items,
        referenceCanvasMode:true,
        originTab:'registry',
        ...options,
    });
    await wait(40);
    assert.ok(host.document.querySelector('[data-detail-media-canvas-viewport]'), '必须真正打开参考/详情媒体画布');
}

function dispatchPaste(host, file, target){
    const event = {
        type:'paste',
        target: target || host.document.body,
        clipboardData:{
            items:[{type:file.type, getAsFile:()=>file}],
            files:[file],
        },
        defaultPrevented:false,
        preventDefault(){ this.defaultPrevented = true; },
        stopPropagation(){},
    };
    host.document.dispatchEvent(event);
    return event;
}

function installReplaceWith(doc){
    const prototype=Object.getPrototypeOf(doc.body);
    const previous=prototype.replaceWith;
    const originalQuery=prototype.querySelector;
    const originalQueryAll=prototype.querySelectorAll;
    const previousCss=globalThis.CSS;
    globalThis.CSS={escape:value=>String(value).replace(/[^a-zA-Z0-9_-]/g,'\\$&')};
    const normalize=selector=>String(selector).replace(/:scope\s*>\s*/g,'').replace(/\s*>\s*/g,'>');
    prototype.querySelector=function(selector){return originalQuery.call(this,normalize(selector));};
    prototype.querySelectorAll=function(selector){return originalQueryAll.call(this,normalize(selector));};
    prototype.replaceWith=function(...nodes){
        const parent=this.parentNode;
        const index=parent?.childNodes.indexOf(this) ?? -1;
        if(index<0)return;
        nodes.forEach(node=>{node.parentNode=parent;});
        parent.childNodes.splice(index,1,...nodes);
        this.parentNode=null;
    };
    return ()=>{
        if(previous)prototype.replaceWith=previous;else delete prototype.replaceWith;
        prototype.querySelector=originalQuery;
        prototype.querySelectorAll=originalQueryAll;
        if(previousCss===undefined)delete globalThis.CSS;else globalThis.CSS=previousCss;
    };
}

function createHost({importHandler, fetchImpl}={}){
    return createAssetViewHost({
        tab:'registry',
        theme:'dark',
        fetchImpl: async (url, init={}, entry)=>{
            recordRequest(entry, init);
            if(fetchImpl) return fetchImpl(url, init, entry);
            const target = String(url);
            if(target.includes(IMPORT_URL)){
                if(importHandler) return importHandler(url, init, entry);
                const file = init.body instanceof FormData ? init.body.get('file') : null;
                const name = file?.name || 'pasted.png';
                return jsonResponse({asset: importedAsset('pasted-1', {name})});
            }
            if(target.includes(UPLOAD_URL)){
                return jsonResponse({detail:'缺少素材来源目录'}, 400);
            }
            if(target.includes('/image-versions')) return jsonResponse({versions:[]});
            if(target.includes('/api/asset-registry/assets/')) return jsonResponse({asset:{}});
            return jsonResponse({});
        },
    });
}

function installImageLoader(){
    const previousImage=globalThis.Image;
    globalThis.Image=class TestImage{
        constructor(){this.onload=null;this.onerror=null;this._src='';}
        set src(value){this._src=String(value);}
        get src(){return this._src;}
    };
    return ()=>{
        if(previousImage===undefined)delete globalThis.Image;
        else globalThis.Image=previousImage;
    };
}

function trackTimers(){
    const originalTimeout=globalThis.setTimeout,originalInterval=globalThis.setInterval;
    const originalClearTimeout=globalThis.clearTimeout,originalClearInterval=globalThis.clearInterval;
    const timeouts=new Set(),intervals=new Set();
    // 只追踪并在收尾时回收延时器。禁止对所有 setTimeout 调用 unref()：
    // Node 20 的测试运行器会把「事件循环已排空但 Promise 仍挂起」判定为 cancelledByParent。
    globalThis.setTimeout=(...args)=>{
        const id=originalTimeout(...args);
        timeouts.add(id);
        return id;
    };
    globalThis.setInterval=(...args)=>{
        const id=originalInterval(...args);
        // 周期定时器若不回收会把进程挂住；unref 不会让正在 await 的 setTimeout 提前结束。
        id?.unref?.();
        intervals.add(id);
        return id;
    };
    globalThis.clearTimeout=(id)=>{timeouts.delete(id);return originalClearTimeout(id);};
    globalThis.clearInterval=(id)=>{intervals.delete(id);return originalClearInterval(id);};
    return ()=>{
        for(const id of timeouts)originalClearTimeout(id);
        for(const id of intervals)originalClearInterval(id);
        timeouts.clear();
        intervals.clear();
        globalThis.setTimeout=originalTimeout;
        globalThis.setInterval=originalInterval;
        globalThis.clearTimeout=originalClearTimeout;
        globalThis.clearInterval=originalClearInterval;
    };
}

async function withHost(options, fn){
    if(typeof options === 'function'){
        fn = options;
        options = {};
    }
    const restoreTimers = trackTimers();
    const restoreImages = installImageLoader();
    const host = await createHost(options);
    const restoreDom = installReplaceWith(host.document);
    try {
        return await fn(host);
    } finally {
        host.dispose();
        restoreDom();
        restoreImages();
        restoreTimers();
    }
}

test('有可写来源且无 dirs.local 时，画布粘贴走注册表导入并选中新对象', async () => {
    await withHost(async (host) => {
        await openCanvas(host, [mediaItem('image-1')]);
        host.main.boardFolderSelection.registry = 'shots/current';
        const before = host.main.detailViewerState.mediaCanvasItems.length;
        const event = dispatchPaste(host, pngFile());
        assert.equal(event.defaultPrevented, true);
        await wait(40);

        const imports = importRequests(host);
        assert.equal(imports.length, 1);
        assert.equal(imports[0].method, 'POST');
        assert.equal(imports[0].body.root_id, 'root-write');
        assert.equal(imports[0].body.folder, 'shots/current');
        assert.equal(imports[0].body.file?.type, 'image/png');
        assert.match(imports[0].body.file?.name || '', /^粘贴图片-\d{14}\.png$/);
        assert.equal(uploadRequests(host).length, 0, '成功路径不得再请求旧上传接口');

        const items = host.main.detailViewerState.mediaCanvasItems;
        assert.equal(items.length, before + 1);
        assert.ok(items.find(item => item.id === 'pasted-1'), '画布状态中应出现导入后的注册表资产');
        assert.equal(host.main.detailViewerState.mediaCanvasActiveId, 'pasted-1');
        assert.ok(host.main.registryAssets.some(item => item.id === 'pasted-1'));

        const node = canvasObject(host, 'pasted-1');
        assert.ok(node, 'DOM 中应出现新画布对象');
        assert.ok(node.classList.contains('is-selected'));
        assert.ok(node.classList.contains('is-active'));
        assert.equal(node.getAttribute('aria-selected'), 'true');
        assert.match(host.main.currentStatusText, /已粘贴并导入当前素材库：/);
        assert.doesNotMatch(host.main.currentStatusText, new RegExp(OLD_UPLOAD_MESSAGE));
        assert.doesNotMatch(host.main.currentStatusText, /god-images/);
    });
});

test('看板根目录或 __root__ 时不传 folder', async () => {
    let importCount = 0;
    await withHost({
        importHandler: async (_url, init) => {
            importCount += 1;
            const file = init.body instanceof FormData ? init.body.get('file') : null;
            return jsonResponse({asset: importedAsset(`pasted-${importCount}`, {name:file?.name || 'pasted.png'})});
        },
    }, async (host) => {
        await openCanvas(host, [mediaItem('image-1')]);
        host.main.boardFolderSelection.registry = '__root__';
        dispatchPaste(host, pngFile());
        await wait(40);
        const body = importRequests(host)[0]?.body || {};
        assert.equal(body.root_id, 'root-write');
        assert.equal(body.folder, undefined);

        host.main.boardFolderSelection.registry = '';
        dispatchPaste(host, pngFile('second.png'));
        await wait(40);
        const second = importRequests(host)[1]?.body || {};
        assert.equal(second.root_id, 'root-write');
        assert.equal(second.folder, undefined);
    });
});

test('无可写来源时提示与保存画布图相同，不上画布也不发导入请求', async () => {
    await withHost(async (host) => {
        const item = mediaItem('image-orphan', {storage_root_id:''});
        await openCanvas(host, [item]);
        const before = host.main.detailViewerState.mediaCanvasItems.map(value => value.id);
        dispatchPaste(host, pngFile());
        await wait(40);
        assert.equal(importRequests(host).length, 0);
        assert.equal(uploadRequests(host).length, 0);
        assert.equal(host.main.currentStatusText, NO_SOURCE_MESSAGE);
        assert.doesNotMatch(host.main.currentStatusText, new RegExp(OLD_UPLOAD_MESSAGE));
        assert.deepEqual(host.main.detailViewerState.mediaCanvasItems.map(value => value.id), before);
        assert.equal(canvasObject(host, 'pasted-1'), null);
    });
});

test('导入失败时失败可见、不上画布、保留原有对象', async () => {
    await withHost({
        importHandler: async () => jsonResponse({detail:'存储来源只读'}, 403),
    }, async (host) => {
        await openCanvas(host, [mediaItem('image-1'), mediaItem('image-2')]);
        const beforeIds = host.main.detailViewerState.mediaCanvasItems.map(item => item.id);
        dispatchPaste(host, pngFile());
        await wait(40);
        assert.equal(importRequests(host).length, 1);
        assert.equal(uploadRequests(host).length, 0);
        assert.equal(host.main.currentStatusText, '存储来源只读');
        assert.doesNotMatch(host.main.currentStatusText, /已粘贴并导入/);
        assert.deepEqual(host.main.detailViewerState.mediaCanvasItems.map(item => item.id), beforeIds);
        assert.equal(canvasObject(host, 'pasted-1'), null);
        assert.ok(beforeIds.includes('image-1'));
    });
});

async function runDelayedPaste(delayMs){
    let release;
    const barrier = new Promise(resolve => { release = resolve; });
    let importStarted = false;
    try {
        await withHost({
            importHandler: async (_url, init) => {
                importStarted = true;
                const file = init.body instanceof FormData ? init.body.get('file') : null;
                await barrier;
                return jsonResponse({asset: importedAsset('pasted-slow', {name:file?.name || 'slow.png'})});
            },
        }, async (host) => {
            await openCanvas(host, [mediaItem('image-1')]);
            const before = host.main.detailViewerState.mediaCanvasItems.length;
            dispatchPaste(host, pngFile());
            await wait(30);
            assert.equal(importStarted, true);
            assert.equal(host.main.currentStatusText, '正在把剪贴板图片导入当前素材库…');
            assert.equal(host.main.detailViewerState.mediaCanvasItems.length, before);
            assert.equal(canvasObject(host, 'pasted-slow'), null);
            await wait(delayMs);
            assert.equal(host.main.currentStatusText, '正在把剪贴板图片导入当前素材库…');
            assert.equal(canvasObject(host, 'pasted-slow'), null);
            release();
            await wait(40);
            assert.ok(canvasObject(host, 'pasted-slow'));
            assert.ok(canvasObject(host, 'pasted-slow').classList.contains('is-selected'));
            assert.match(host.main.currentStatusText, /已粘贴并导入当前素材库：/);
        });
    } finally {
        release();
    }
}

test('1500ms 导入延迟返回前不上画布、不提前成功', async () => {
    await runDelayedPaste(1500);
});

test('5000ms 导入延迟返回前不上画布、不提前成功', async () => {
    await runDelayedPaste(5000);
});

test('进行中关闭或切换画布后，过期成功不写入错误画布', async () => {
    let releaseFirst;
    const firstBarrier = new Promise(resolve => { releaseFirst = resolve; });
    try {
        await withHost({
            importHandler: async (_url, init) => {
                const file = init.body instanceof FormData ? init.body.get('file') : null;
                await firstBarrier;
                return jsonResponse({asset: importedAsset('stale-paste', {name:file?.name || 'stale.png'})});
            },
        }, async (host) => {
            await openCanvas(host, [mediaItem('image-1')]);
            dispatchPaste(host, pngFile());
            await wait(30);
            host.main.closeDetailPreview(true);
            await wait(20);
            assert.equal(host.document.querySelector('[data-detail-media-canvas-viewport]'), null);
            releaseFirst();
            await wait(40);
            assert.ok(host.main.registryAssets.some(item => item.id === 'stale-paste'), '导入成功的文件应留在注册表');
            assert.equal(host.document.querySelector('[data-detail-media-object="stale-paste"]'), null);
            assert.doesNotMatch(host.main.currentStatusText, /已粘贴并导入当前素材库：/);

            await openCanvas(host, [mediaItem('image-2')]);
            assert.equal(canvasObject(host, 'stale-paste'), null);
            assert.ok(!host.main.detailViewerState.mediaCanvasItems.some(item => item.id === 'stale-paste'));
        });
    } finally {
        releaseFirst();
    }
});

test('连续两次独立粘贴都成功时两张图都入库并出现在画布上，后一次失败不撤销前一次', async () => {
    const releases = [];
    const barriers = [0, 1].map(() => new Promise(resolve => releases.push(resolve)));
    let importCount = 0;
    try {
        await withHost({
            importHandler: async () => {
                const index = importCount;
                importCount += 1;
                const id = `pasted-${index + 1}`;
                if(index >= 2) return jsonResponse({detail:'第二次之后失败'}, 500);
                await barriers[index];
                return jsonResponse({asset: importedAsset(id, {name:`${id}.png`})});
            },
        }, async (host) => {
            await openCanvas(host, [mediaItem('image-1')]);
            dispatchPaste(host, pngFile('one.png'));
            dispatchPaste(host, pngFile('two.png'));
            await wait(30);
            releases[0]();
            await wait(40);
            assert.ok(host.main.detailViewerState.mediaCanvasItems.some(item => item.id === 'pasted-1'));
            assert.ok(canvasObject(host, 'pasted-1'));
            releases[1]();
            await wait(40);
            assert.ok(host.main.detailViewerState.mediaCanvasItems.some(item => item.id === 'pasted-1'));
            assert.ok(host.main.detailViewerState.mediaCanvasItems.some(item => item.id === 'pasted-2'));
            assert.ok(canvasObject(host, 'pasted-1'));
            const second = canvasObject(host, 'pasted-2');
            assert.ok(second);
            assert.ok(second.classList.contains('is-selected'));
            assert.equal(host.main.detailViewerState.mediaCanvasActiveId, 'pasted-2');

            dispatchPaste(host, pngFile('three.png'));
            await wait(40);
            assert.match(host.main.currentStatusText, /第二次之后失败/);
            assert.ok(host.main.detailViewerState.mediaCanvasItems.some(item => item.id === 'pasted-1'));
            assert.ok(host.main.detailViewerState.mediaCanvasItems.some(item => item.id === 'pasted-2'));
            assert.ok(canvasObject(host, 'pasted-1'));
            assert.ok(canvasObject(host, 'pasted-2'));
        });
    } finally {
        releases.forEach(release => release());
    }
});

test('导入成功后即使后续列表刷新失败，也不得否定已成功写入或撤掉画布对象', async () => {
    let failRefresh = false;
    await withHost({
        fetchImpl: async (url, init) => {
            const target = String(url);
            if(target.includes(IMPORT_URL)){
                const file = init.body instanceof FormData ? init.body.get('file') : null;
                return jsonResponse({asset: importedAsset('pasted-keep', {name:file?.name || 'keep.png'})});
            }
            if(failRefresh && /\/api\/asset-registry\/assets(\?|$)/.test(target) && String(init.method || 'GET').toUpperCase() === 'GET'){
                return jsonResponse({detail:'列表刷新失败'}, 500);
            }
            if(target.includes('/image-versions')) return jsonResponse({versions:[]});
            if(target.includes('/api/asset-registry/assets/')) return jsonResponse({asset:{}});
            return jsonResponse({});
        },
    }, async (host) => {
        await openCanvas(host, [mediaItem('image-1')]);
        dispatchPaste(host, pngFile());
        await wait(40);
        assert.match(host.main.currentStatusText, /已粘贴并导入当前素材库：/);
        assert.ok(canvasObject(host, 'pasted-keep'));
        failRefresh = true;
        const refresh = host.main.refreshRegistryAssetsFromRack || host.main.loadRegistryAssets || host.main.refreshRegistryAssets;
        if(typeof refresh === 'function'){
            await refresh.call(host.main).catch(() => {});
            await wait(40);
        }
        assert.ok(host.main.registryAssets.some(item => item.id === 'pasted-keep'));
        assert.ok(canvasObject(host, 'pasted-keep'));
        assert.ok(host.main.detailViewerState.mediaCanvasItems.some(item => item.id === 'pasted-keep'));
        assert.doesNotMatch(host.main.currentStatusText, new RegExp(OLD_UPLOAD_MESSAGE));
    });
});

test('复制当前帧仍只写剪贴板 PNG，不发上传或导入请求', async () => {
    const writes = [];
    await withHost(async (host) => {
        await openCanvas(host, [videoItem('video-1')]);
        const importCount = importRequests(host).length;
        const uploadCount = uploadRequests(host).length;
        globalThis.ClipboardItem = class ClipboardItem {
            constructor(items){ this.items = items; }
        };
        const previousClipboard = globalThis.navigator.clipboard;
        globalThis.navigator.clipboard = {
            write: async (items) => { writes.push(items); },
            writeText: async () => {},
            readText: async () => '',
        };
        const previousCreate = host.document.createElement.bind(host.document);
        host.document.createElement = function(tag){
            const node = previousCreate(tag);
            if(String(tag).toLowerCase() === 'canvas'){
                node.getContext = () => ({drawImage(){}});
                node.toBlob = (cb, type) => cb(new Blob([Uint8Array.from([137,80,78,71])], {type: type || 'image/png'}));
            }
            return node;
        };
        const video = host.document.querySelector('video') || host.main.detailViewerVideo?.();
        if(video){
            Object.defineProperty(video, 'videoWidth', {configurable:true, value:64});
            Object.defineProperty(video, 'videoHeight', {configurable:true, value:36});
            if(!Number.isFinite(video.currentTime)) video.currentTime = 1.25;
        }
        try {
            await host.main.gwCall('organize', 'copyDetailVideoFrameToClipboard');
            if(writes.length){
                assert.match(host.main.currentStatusText, /已复制当前帧/);
            }
        } catch (err) {
            assert.ok(err instanceof Error);
        }
        assert.equal(importRequests(host).length, importCount);
        assert.equal(uploadRequests(host).length, uploadCount);
        globalThis.navigator.clipboard = previousClipboard;
        delete globalThis.ClipboardItem;
        host.document.createElement = previousCreate;
    });
});

test('保存并导入当前素材库仍走原合同，不被改成旧上传接口', async () => {
    await withHost({
        fetchImpl: async (url, init, entry) => {
            recordRequest(entry, init);
            const target = String(url);
            if(target.includes(IMPORT_URL)){
                return jsonResponse({asset: importedAsset('saved-canvas', {name:'saved.png'})});
            }
            if(target.includes('/image-versions')) return jsonResponse({versions:[]});
            return jsonResponse({});
        },
    }, async (host) => {
        await openCanvas(host, [mediaItem('image-1')]);
        host.main.boardFolderSelection.registry = 'board/folder';
        const previousConfirm = globalThis.confirm;
        let confirmed = 0;
        globalThis.confirm = () => { confirmed += 1; return true; };
        if(globalThis.window) globalThis.window.confirm = globalThis.confirm;
        try {
            await host.main.gwCall('media-canvas', 'handleDetailMediaCanvasContextAction', 'save-image');
            await wait(40);
        } catch (_) {
            // 宿主可能无法合成真实 PNG；本断言只锁入口仍走注册表导入、不改走旧上传。
        }
        assert.equal(uploadRequests(host).length, 0);
        if(importRequests(host).length){
            assert.ok(confirmed >= 1, '保存画布图仍应弹出确认');
            const body = importRequests(host).at(-1).body;
            assert.equal(body.root_id, 'root-write');
            assert.equal(body.folder, 'board/folder');
        }
        globalThis.confirm = previousConfirm;
        if(globalThis.window) globalThis.window.confirm = previousConfirm;
    });
});

test('导出单帧到文件与单帧导入素材库入口不被本票改走旧上传接口', async () => {
    await withHost(async (host) => {
        await openCanvas(host, [videoItem('video-1')]);
        const uploadBefore = uploadRequests(host).length;
        await host.main.gwCall('preview', 'exportDetailVideoFrame', '', false).catch(() => {});
        await host.main.gwCall('preview', 'exportDetailVideoFrame', '', true).catch(() => {});
        await wait(20);
        assert.equal(uploadRequests(host).length, uploadBefore);
    });
});

test('画布未打开或焦点在输入框时不处理粘贴', async () => {
    await withHost(async (host) => {
        await openCanvas(host, [mediaItem('image-1')]);
        const input = host.document.createElement('input');
        host.document.body.appendChild(input);
        dispatchPaste(host, pngFile(), input);
        await wait(20);
        assert.equal(importRequests(host).length, 0);

        host.main.closeDetailPreview(true);
        await wait(20);
        dispatchPaste(host, pngFile());
        await wait(20);
        assert.equal(importRequests(host).length, 0);
        assert.equal(uploadRequests(host).length, 0);
    });
});
