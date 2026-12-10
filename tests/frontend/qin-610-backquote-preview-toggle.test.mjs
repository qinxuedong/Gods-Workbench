import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import {pathToFileURL} from 'node:url';
import {createAssetViewHost, wait} from './qin-602-asset-view-harness.mjs';

function backquote(target, extra = {}){
    return {
        type:'keydown', key:'`', code:'Backquote', target,
        repeat:false, ctrlKey:false, metaKey:false, altKey:false, isComposing:false,
        defaultPrevented:false, prevented:false, stopped:false,
        preventDefault(){ this.defaultPrevented = true; this.prevented = true; },
        stopPropagation(){ this.stopped = true; },
        ...extra,
    };
}

function keyEvent(key, code, target, extra = {}){
    return {
        type:'keydown', key, code, target,
        repeat:false, ctrlKey:false, metaKey:false, altKey:false, isComposing:false,
        defaultPrevented:false, prevented:false, stopped:false,
        preventDefault(){ this.defaultPrevented = true; this.prevented = true; },
        stopPropagation(){ this.stopped = true; },
        ...extra,
    };
}

// 确保测试宿主启动期间注册的定时器不会阻止 Node 测试进程在用例结束后退出。
function trackUnrefTimers(){
    const prevSetInterval = globalThis.setInterval;
    const prevSetTimeout = globalThis.setTimeout;
    const intervals = new Set();
    const timeouts = new Set();
    globalThis.setInterval = (...args) => {
        const id = prevSetInterval(...args);
        id?.unref?.();
        intervals.add(id);
        return id;
    };
    globalThis.setTimeout = (...args) => {
        const id = prevSetTimeout(...args);
        timeouts.add(id);
        return id;
    };
    return () => {
        for(const id of intervals) clearInterval(id);
        for(const id of timeouts) clearTimeout(id);
        globalThis.setInterval = prevSetInterval;
        globalThis.setTimeout = prevSetTimeout;
    };
}

function installCanvasAndImageStubs(doc){
    const prevImage = globalThis.Image;
    globalThis.Image = class MockImage {
        constructor(){
            this.naturalWidth = 320;
            this.naturalHeight = 180;
            this.width = 320;
            this.height = 180;
        }
        set src(val){
            this._src = val;
            queueMicrotask(() => this.onload?.());
        }
        get src(){ return this._src || ''; }
    };
    const StubProto = Object.getPrototypeOf(doc.body);
    const origQsa = StubProto.querySelectorAll;
    const origQs = StubProto.querySelector;
    const origAppend = StubProto.append;
    const origReplaceWith = StubProto.replaceWith;
    const origGetContext = StubProto.getContext;
    const normalizeSel = sel => String(sel).replace(/:scope\s*>\s*/g, '').replace(/\s*>\s*/g, '>');
    StubProto.querySelectorAll = function(sel){
        return origQsa.call(this, normalizeSel(sel));
    };
    StubProto.querySelector = function(sel){
        return origQs.call(this, normalizeSel(sel));
    };
    if(typeof StubProto.append !== 'function'){
        StubProto.append = function(...nodes){
            nodes.forEach(n => this.appendChild(typeof n === 'string' ? doc.createTextNode(n) : n));
        };
    }
    if(typeof StubProto.replaceWith !== 'function'){
        StubProto.replaceWith = function(...nodes){
            const parent = this.parentNode;
            if(!parent) return;
            const list = nodes.map(n => (typeof n === 'string' ? doc.createTextNode(n) : n));
            const idx = parent.childNodes.indexOf(this);
            if(idx >= 0){
                this.parentNode = null;
                list.forEach(n => { n.parentNode = parent; });
                parent.childNodes.splice(idx, 1, ...list);
            }
        };
    }
    StubProto.getContext = function(){
        if(this.localName !== 'canvas') return origGetContext ? origGetContext.apply(this, arguments) : null;
        return {
            save(){}, restore(){}, clearRect(){}, fillRect(){}, strokeRect(){},
            beginPath(){}, moveTo(){}, lineTo(){}, stroke(){}, fill(){},
            translate(){}, scale(){}, rotate(){}, drawImage(){}, setTransform(){},
            measureText: text => ({width:String(text || '').length * 8}),
            fillText(){}, setLineDash(){},
        };
    };
    if(typeof StubProto.toDataURL !== 'function'){
        StubProto.toDataURL = () => 'data:image/png;base64,';
    }
    if(typeof doc.createElementNS !== 'function'){
        doc.createElementNS = (_ns, tag) => doc.createElement(tag);
    }
    return () => {
        StubProto.querySelectorAll = origQsa;
        StubProto.querySelector = origQs;
        if(origAppend) StubProto.append = origAppend;
        else delete StubProto.append;
        if(origReplaceWith) StubProto.replaceWith = origReplaceWith;
        else delete StubProto.replaceWith;
        if(origGetContext) StubProto.getContext = origGetContext;
        else delete StubProto.getContext;
        if(prevImage === undefined) delete globalThis.Image;
        else globalThis.Image = prevImage;
    };
}

function registerLocalImage(host, id = 'qin-610-img'){
    const asset = {
        id, name:'QIN-610 shot.png', filename:'qin-610-shot.png',
        path:'shots/qin-610-shot.png',
        kind:'image', mime_type:'image/png', url:'/assets/qin-610-shot.png',
    };
    host.main.setLocalItemMap(new Map([[asset.id, asset]]));
    host.main.setAssetLibrary({libraries:[{id:'test', categories:[{items:[asset]}]}]});
    const card = host.document.createElement('div');
    card.setAttribute('data-detail-source', 'local');
    card.setAttribute('data-detail-id', asset.id);
    card.setAttribute('data-local-card', asset.id);
    host.root.appendChild(card);
    host.document.activeElement = card;
    return {asset, card};
}

function registerLocalText(host, id = 'qin-610-text', content = 'initial text'){
    const asset = {
        id, name:'QIN-610 note.txt', filename:'qin-610-note.txt',
        asset_id:id,
        path:'notes/qin-610-note.txt',
        kind:'text', mime_type:'text/plain', url:'/assets/qin-610-note.txt',
        content, size:content.length,
    };
    host.main.setLocalItemMap(new Map([[asset.id, asset]]));
    host.main.setAssetLibrary({libraries:[{id:'test', categories:[{items:[asset]}]}]});
    const card = host.document.createElement('div');
    card.setAttribute('data-detail-source', 'local');
    card.setAttribute('data-detail-id', asset.id);
    card.setAttribute('data-local-card', asset.id);
    host.root.appendChild(card);
    host.document.activeElement = card;
    return {asset, card};
}

test('AC1：图片资产 500ms 内连续按两次 Backquote 只开关预览，不进入单图编辑器', async () => {
    const restoreTimers = trackUnrefTimers();
    const host = await createAssetViewHost({tab:'local'});
    const restore = installCanvasAndImageStubs(host.document);
    try {
        const {asset, card} = registerLocalImage(host);

        const openEvent = backquote(card);
        host.document.dispatchEvent(openEvent);
        await wait(20);
        assert.equal(openEvent.prevented, true);
        assert.ok(host.document.querySelector('.asset-detail-viewer'), '首次 Backquote 应打开图片预览');
        assert.equal(host.main.detailViewerState.open, true);
        assert.equal(host.main.detailViewerState.id, asset.id);

        // 500ms 内立刻第二次按下 Backquote：必须直接关闭预览，绝不进入单图编辑器
        const closeEvent = backquote(host.document.body);
        host.document.dispatchEvent(closeEvent);
        await wait(30);
        assert.equal(closeEvent.prevented, true);
        assert.equal(host.document.querySelector('.asset-detail-viewer'), null, '第二次 Backquote 应立即关闭预览');
        assert.equal(host.main.detailViewerState.open, false);
        assert.equal(host.main.detailImageEditorState, null, '不得进入单图编辑器');
        assert.equal(host.document.querySelector('[data-image-editor-canvas]'), null);
    } finally {
        restore();
        host.dispose();
        restoreTimers();
    }
});

test('AC2：非按键打开图片预览后，按一次 Backquote 立即关闭预览', async () => {
    const restoreTimers = trackUnrefTimers();
    const host = await createAssetViewHost({tab:'local'});
    const restore = installCanvasAndImageStubs(host.document);
    try {
        const {asset} = registerLocalImage(host);
        await host.main.gwCall('preview', 'showDetailPreview', 'local', asset.id);
        await wait(20);
        assert.equal(host.main.detailViewerState.open, true);
        assert.ok(host.document.querySelector('.asset-detail-viewer'));

        const closeEvent = backquote(host.document.body);
        host.document.dispatchEvent(closeEvent);
        await wait(20);
        assert.equal(closeEvent.prevented, true);
        assert.equal(host.main.detailViewerState.open, false);
        assert.equal(host.document.querySelector('.asset-detail-viewer'), null);
        assert.equal(host.main.detailImageEditorState, null);
    } finally {
        restore();
        host.dispose();
        restoreTimers();
    }
});

test('AC3：单图编辑器中按一次 Backquote 只退出编辑器回到预览，有未保存修改时触发确认提示', async () => {
    const restoreTimers = trackUnrefTimers();
    const host = await createAssetViewHost({tab:'local'});
    const restore = installCanvasAndImageStubs(host.document);
    const prevConfirm = globalThis.window.confirm;
    try {
        const {asset} = registerLocalImage(host);
        await host.main.gwCall('preview', 'showDetailPreview', 'local', asset.id);
        await wait(20);
        await host.main.gwCall('preview', 'openDetailImageEditor', asset.id, {item:asset});
        await wait(30);
        assert.ok(host.main.detailImageEditorState, '应成功打开单图编辑器');

        // 1. 有未保存改动且用户取消确认：保持在编辑器，不关闭
        let confirmCalls = 0;
        globalThis.window.confirm = msg => {
            confirmCalls += 1;
            assert.match(String(msg), /未保存/);
            return false;
        };
        host.main.detailImageEditorState.dirty = true;
        const dirtyCancelEvent = backquote(host.document.body);
        host.document.dispatchEvent(dirtyCancelEvent);
        await wait(20);
        assert.equal(dirtyCancelEvent.prevented, true);
        assert.equal(confirmCalls, 1, '有未保存改动时应触发 confirm 提示');
        assert.equal(host.main.detailImageEditorState, null, '取消保存即放弃修改并退出编辑器回到预览');
        assert.equal(host.main.detailViewerState.open, true, '不得越层关闭详情预览');

        // 2. 无未保存改动：重新进入单图编辑器后按一次 Backquote 直接返回预览
        await host.main.gwCall('preview', 'openDetailImageEditor', asset.id, {item:asset});
        await wait(30);
        assert.ok(host.main.detailImageEditorState);
        host.main.detailImageEditorState.dirty = false;
        confirmCalls = 0;
        const cleanExitEvent = backquote(host.document.body);
        host.document.dispatchEvent(cleanExitEvent);
        await wait(20);
        assert.equal(cleanExitEvent.prevented, true);
        assert.equal(confirmCalls, 0);
        assert.equal(host.main.detailImageEditorState, null, '按一次 Backquote 应退出单图编辑器');
        assert.equal(host.main.detailViewerState.open, true, '仍停留在素材预览，不回到列表');
        assert.ok(host.document.querySelector('.asset-detail-viewer'));
    } finally {
        globalThis.window.confirm = prevConfirm;
        restore();
        host.dispose();
        restoreTimers();
    }
});

test('AC4：可编辑文本预览中，编辑态按一次 Backquote 退出编辑回到预览（有改动自动保存，焦点在非输入区也不越层关闭）', async () => {
    const restoreTimers = trackUnrefTimers();
    const savedBodies = [];
    const host = await createAssetViewHost({
        tab:'local',
        fetchImpl: async (url, init) => {
            const u = String(url);
            const method = String(init?.method || 'GET').toUpperCase();
            if(u.includes('/api/asset-content') && method === 'GET'){
                return {ok:true, status:200, json: async () => ({
                    content:'initial text',
                    expected_version:'sha256:initial',
                    encoding:'utf-8',
                    limit:4 * 1024 * 1024,
                    truncated:false,
                    read_only:false,
                })};
            }
            if(u.includes('/api/asset-content') && (method === 'PATCH' || method === 'PUT' || method === 'POST')){
                savedBodies.push(JSON.parse(String(init?.body || '{}')));
                return {ok:true, status:200, json: async () => ({
                    content:savedBodies.at(-1)?.content || '',
                    expected_version:'sha256:updated',
                    ok:true,
                    size_bytes:String(savedBodies.at(-1)?.content || '').length,
                    updated_at:Date.now(),
                })};
            }
            if(u.includes('/api/asset-content/versions')){
                return {ok:true, status:200, json: async () => ({versions:[]})};
            }
            return {ok:true, status:200, json: async () => ({})};
        },
    });
    const restore = installCanvasAndImageStubs(host.document);
    try {
        const {asset} = registerLocalText(host);
        await host.main.gwCall('preview', 'showDetailPreview', 'local', asset.id);
        await wait(30);
        host.main.detailViewerState.text = 'initial text';
        host.main.detailViewerState.textLoading = false;
        host.main.detailViewerState.textError = '';
        host.main.detailViewerState.textTruncated = false;

        const clickEdit = () => {
            const btn = host.document.querySelector('[data-detail-text-edit]');
            assert.ok(btn, '应存在编辑正文按钮');
            host.document.dispatchEvent({type:'click', target:btn});
        };

        // 1. 进入正文编辑且无改动：在 textarea 中按一次 Backquote 退出编辑回到预览，不发保存请求
        clickEdit();
        await wait(20);
        assert.equal(host.main.detailViewerState.textEditing, true);
        const editor1 = host.document.querySelector('[data-detail-text-editor]');
        assert.ok(editor1, '应渲染正文编辑框');
        editor1.value = 'initial text';
        const exitCleanEvent = backquote(editor1);
        host.document.dispatchEvent(exitCleanEvent);
        await wait(20);
        assert.equal(exitCleanEvent.prevented, true);
        assert.equal(host.main.detailViewerState.textEditing, false, '无改动按 Backquote 应退出正文编辑');
        assert.equal(host.main.detailViewerState.open, true, '应回到预览，不关闭详情');
        assert.equal(savedBodies.length, 0);

        // 2. 进入正文编辑、焦点移到非输入区（如面板按钮）时按 Backquote：只退编辑、绝不越层关闭预览
        clickEdit();
        await wait(20);
        assert.equal(host.main.detailViewerState.textEditing, true);
        const editor2 = host.document.querySelector('[data-detail-text-editor]');
        editor2.value = 'initial text';
        const panelButton = host.document.createElement('button');
        host.root.appendChild(panelButton);
        const exitBlurEvent = backquote(panelButton);
        host.document.dispatchEvent(exitBlurEvent);
        await wait(20);
        assert.equal(exitBlurEvent.prevented, true);
        assert.equal(host.main.detailViewerState.textEditing, false, '焦点不在输入框时按 Backquote 也应退出正文编辑');
        assert.equal(host.main.detailViewerState.open, true, '不得越层关闭整个预览');

        // 3. 进入正文编辑且修改内容：按一次 Backquote 自动保存并回到预览
        clickEdit();
        await wait(20);
        const editor3 = host.document.querySelector('[data-detail-text-editor]');
        editor3.value = 'updated text';
        const exitDirtyEvent = backquote(editor3);
        host.document.dispatchEvent(exitDirtyEvent);
        await wait(30);
        assert.equal(exitDirtyEvent.prevented, true);
        assert.equal(savedBodies.length, 1, '有改动按 Backquote 应触发自动保存');
        assert.equal(savedBodies[0].content, 'updated text');
        assert.equal(savedBodies[0].expected_version, 'sha256:initial');
        assert.equal(host.main.detailViewerState.textEditing, false);
        assert.equal(host.main.detailViewerState.open, true, '保存后应留在预览而非关闭');
    } finally {
        restore();
        host.dispose();
        restoreTimers();
    }
});

test('AC6：正文工具使用 asset_id/content 契约，查找替换、行号、缩放与 Markdown 操作可用', async () => {
    const restoreTimers = trackUnrefTimers();
    const savedBodies = [];
    const requests = [];
    const host = await createAssetViewHost({
        tab:'local',
        fetchImpl: async (url, init) => {
            requests.push({url:String(url), method:String(init?.method || 'GET').toUpperCase()});
            const method = String(init?.method || 'GET').toUpperCase();
            if(String(url).includes('/api/asset-content/versions')){
                return {ok:true, status:200, json: async () => ({versions:[]})};
            }
            if(String(url).includes('/api/asset-content') && method === 'GET'){
                return {ok:true, status:200, json: async () => ({
                    content:'alpha\nbeta alpha',
                    expected_version:'sha256:initial',
                    encoding:'utf-8',
                    limit:4 * 1024 * 1024,
                    truncated:false,
                    read_only:false,
                })};
            }
            if(String(url).includes('/api/asset-content') && method === 'PATCH'){
                const body = JSON.parse(String(init?.body || '{}'));
                savedBodies.push(body);
                return {ok:true, status:200, json: async () => ({
                    content:body.content,
                    expected_version:'sha256:updated',
                })};
            }
            return {ok:true, status:200, json: async () => ({})};
        },
    });
    const restore = installCanvasAndImageStubs(host.document);
    try {
        const {asset} = registerLocalText(host);
        asset.name = 'QIN-610 note.md';
        asset.filename = 'qin-610-note.md';
        await host.main.gwCall('preview', 'showDetailPreview', 'local', asset.id);
        await wait(35);

        const contentRequest = requests.find(value => value.url.includes('/api/asset-content?'));
        assert.ok(contentRequest, '应读取正文 API');
        const query = new URL(contentRequest.url, 'http://localhost').searchParams;
        assert.equal(query.get('asset_id'), asset.id);
        assert.equal(query.has('url'), false, '不得把客户端路径传给正文接口');
        const viewer = host.document.querySelector('[data-detail-text-viewer]');
        assert.equal(viewer?.textContent, 'alpha\nbeta alpha');
        // qin-602 harness DOM parser 不会自动将 textarea 文本节点映射到 value。
        viewer.value = host.main.detailViewerState.text;
        assert.ok(host.document.querySelector('[data-detail-text-gutter]'), '应显示行号');
        assert.ok(host.document.querySelector('[data-detail-text-copy]'), '只读态应可复制');
        assert.ok(host.document.querySelector('[data-detail-text-search]'), '应显示查找工具');
        assert.ok(host.document.querySelector('[data-detail-text-replace]'), '应显示替换工具');

        const search = host.document.querySelector('[data-detail-text-search]');
        search.value = 'alpha';
        host.document.dispatchEvent({type:'input', target:search});
        assert.equal(host.document.querySelector('[data-detail-text-match-count]')?.textContent, '1 / 2');

        host.document.dispatchEvent({type:'click', target:host.document.querySelector('[data-detail-text-edit]')});
        await wait(15);
        const editor = host.document.querySelector('[data-detail-text-editor]');
        assert.ok(editor, '编辑态应显示编辑器');
        editor.value = host.main.detailViewerState.textDraft;
        assert.ok(host.document.querySelector('[data-detail-markdown="bold"]'), 'Markdown 工具应显示加粗操作');

        const replace = host.document.querySelector('[data-detail-text-replace]');
        replace.value = 'gamma';
        host.document.dispatchEvent({type:'input', target:replace});
        host.document.dispatchEvent({type:'click', target:host.document.querySelector('[data-detail-text-replace-all]')});
        assert.equal(editor.value, 'gamma\nbeta gamma');

        if(typeof editor.setSelectionRange === 'function') editor.setSelectionRange(0, 5);
        editor.selectionStart = 0;
        editor.selectionEnd = 5;
        host.document.dispatchEvent({type:'click', target:host.document.querySelector('[data-detail-markdown="bold"]')});
        assert.equal(editor.value, '**gamma**\nbeta gamma');

        host.document.dispatchEvent({type:'click', target:host.document.querySelector('[data-detail-text-zoom="1"]')});
        assert.ok(host.main.detailViewerState.textZoom > 1, '缩放按钮应更新字号状态');

        host.document.dispatchEvent({type:'click', target:host.document.querySelector('[data-detail-text-save]')});
        await wait(40);
        assert.equal(savedBodies.length, 1);
        assert.equal(savedBodies[0].asset_id, asset.id);
        assert.equal(savedBodies[0].content, '**gamma**\nbeta gamma');
        assert.equal(savedBodies[0].expected_version, 'sha256:initial');
    } finally {
        restore();
        host.dispose();
        restoreTimers();
    }
});

test('AC7：正文读取失败显示重试态，不显示空正文；PDF 与 Office 独立分流', async () => {
    const restoreTimers = trackUnrefTimers();
    const host = await createAssetViewHost({
        tab:'local',
        fetchImpl: async url => {
            if(String(url).includes('/api/asset-content')){
                return {ok:false, status:503, json:async () => ({
                    detail:{code:'FILE_READ_FAILED', message:'素材读取失败，请重试'},
                })};
            }
            return {ok:true, status:200, json:async () => ({})};
        },
    });
    const restore = installCanvasAndImageStubs(host.document);
    try {
        const {asset} = registerLocalText(host);
        await host.main.gwCall('preview', 'showDetailPreview', 'local', asset.id);
        await wait(30);
        assert.equal(host.main.detailViewerState.textLoaded, false);
        assert.match(host.main.detailViewerState.textError, /暂时不可用|503/);
        assert.ok(host.document.querySelector('.asset-detail-document-message.is-error'));
        assert.ok(host.document.querySelector('[data-detail-text-retry]'));
        assert.equal(host.document.querySelector('[data-detail-text-viewer]'), null);

        const pdf = {
            id:'pdf-asset',
            name:'source.pdf',
            filename:'source.pdf',
            asset_id:'pdf-asset',
            kind:'document',
            url:'/api/asset-registry/assets/pdf-asset/media',
        };
        await host.main.gwCall('preview', 'showDetailPreview', 'registry', pdf.id, {items:[pdf]});
        assert.ok(host.document.querySelector('.asset-detail-type-pdf .asset-detail-pdf-frame'));
        assert.match(host.document.querySelector('.asset-detail-pdf-frame')?.getAttribute('src') || '', /\/media/);

        const office = {
            id:'office-asset',
            name:'source.docx',
            filename:'source.docx',
            asset_id:'office-asset',
            kind:'document',
            url:'/api/asset-registry/assets/office-asset/media',
        };
        await host.main.gwCall('preview', 'showDetailPreview', 'registry', office.id, {items:[office]});
        assert.ok(host.document.querySelector('.asset-detail-type-office .asset-detail-office-cover'));
        assert.ok(host.document.querySelector('[data-detail-office-open]'));
        assert.ok(host.document.querySelector('[data-detail-office-pdf]'));
        assert.equal(host.document.querySelector('[data-detail-text-viewer]'), null);
    } finally {
        restore();
        host.dispose();
        restoreTimers();
    }
});

test('AC8：2 秒和 8 秒慢读期间保持读取态，完成后才展示正文', async () => {
    for(const delay of [2000, 8000]){
        const restoreTimers = trackUnrefTimers();
        const host = await createAssetViewHost({
            tab:'local',
            fetchImpl: async url => {
                const value = String(url);
                if(value.includes('/api/asset-content/versions')) return {ok:true, status:200, json:async () => ({versions:[]})};
                if(value.includes('/api/asset-content')){
                    await wait(delay);
                    return {ok:true, status:200, json:async () => ({
                        content:`慢读 ${delay}ms 正文`, expected_version:'sha256:slow-read',
                        encoding:'utf-8', limit:4 * 1024 * 1024, truncated:false, read_only:false,
                    })};
                }
                return {ok:true, status:200, json:async () => ({})};
            },
        });
        const restore = installCanvasAndImageStubs(host.document);
        try {
            const {asset} = registerLocalText(host, `slow-read-${delay}`);
            await host.main.gwCall('preview', 'showDetailPreview', 'local', asset.id);
            await wait(delay / 2);
            assert.equal(host.main.detailViewerState.textLoading, true, `${delay}ms 读取未完成时仍应显示读取态`);
            assert.ok(host.document.querySelector('.asset-detail-document-message.is-loading'));
            assert.equal(host.document.querySelector('[data-detail-text-viewer]'), null);
            assert.equal(host.document.querySelector('.asset-detail-text-empty'), null, '未完成读取不得伪装为空正文');
            await wait(delay / 2 + 150);
            assert.equal(host.main.detailViewerState.textLoaded, true);
            assert.equal(host.document.querySelector('[data-detail-text-viewer]')?.textContent, `慢读 ${delay}ms 正文`);
        } finally {
            restore();
            host.dispose();
            restoreTimers();
        }
    }
}, {timeout:30000});

test('AC9：2 秒和 8 秒慢写期间保留保存中态，成功后再更新正文', async () => {
    for(const delay of [2000, 8000]){
        const restoreTimers = trackUnrefTimers();
        let notifyStarted;
        const started = new Promise(resolve => { notifyStarted = resolve; });
        const savedBodies = [];
        const host = await createAssetViewHost({
            tab:'local',
            fetchImpl: async (url, init) => {
                const value = String(url);
                const method = String(init?.method || 'GET').toUpperCase();
                if(value.includes('/api/asset-content/versions')) return {ok:true, status:200, json:async () => ({versions:[]})};
                if(value.includes('/api/asset-content') && method === 'GET') return {ok:true, status:200, json:async () => ({
                    content:'保存前正文', expected_version:'sha256:before', encoding:'utf-8',
                    limit:4 * 1024 * 1024, truncated:false, read_only:false,
                })};
                if(value.includes('/api/asset-content') && method === 'PATCH'){
                    const body = JSON.parse(String(init?.body || '{}'));
                    savedBodies.push(body);
                    notifyStarted();
                    await wait(delay);
                    return {ok:true, status:200, json:async () => ({content:body.content, expected_version:'sha256:after'})};
                }
                return {ok:true, status:200, json:async () => ({})};
            },
        });
        const restore = installCanvasAndImageStubs(host.document);
        try {
            const {asset} = registerLocalText(host, `slow-write-${delay}`);
            await host.main.gwCall('preview', 'showDetailPreview', 'local', asset.id);
            await wait(30);
            host.document.dispatchEvent({type:'click', target:host.document.querySelector('[data-detail-text-edit]')});
            const editor = host.document.querySelector('[data-detail-text-editor]');
            assert.ok(editor);
            editor.value = '保存后正文';
            host.document.dispatchEvent({type:'input', target:editor});
            host.document.dispatchEvent({type:'click', target:host.document.querySelector('[data-detail-text-save]')});
            await started;
            assert.equal(host.main.detailViewerState.textSaving, true);
            assert.match(host.document.querySelector('[data-detail-text-save]')?.textContent || '', /保存中/);
            assert.equal(host.main.detailViewerState.text, '保存前正文');
            await wait(delay / 2);
            assert.equal(host.main.detailViewerState.textSaving, true, `${delay}ms 写入未完成时仍应显示保存中`);
            assert.equal(host.main.detailViewerState.text, '保存前正文', '服务端未确认前不可切成已保存正文');
            await wait(delay / 2 + 150);
            await wait(30);
            assert.equal(host.main.detailViewerState.textSaving, false);
            assert.equal(host.main.detailViewerState.text, '保存后正文');
            assert.equal(host.main.detailViewerState.textExpectedVersion, 'sha256:after');
            assert.equal(savedBodies.length, 1);
        } finally {
            restore();
            host.dispose();
            restoreTimers();
        }
    }
}, {timeout:30000});

test('AC10：切换或关闭素材后，迟到正文响应不能覆盖当前页面', async () => {
    const restoreTimers = trackUnrefTimers();
    const pending = new Map();
    const host = await createAssetViewHost({
        tab:'local',
        fetchImpl: async url => {
            const value = String(url);
            if(value.includes('/api/asset-content/versions')) return {ok:true, status:200, json:async () => ({versions:[]})};
            if(value.includes('/api/asset-content')){
                const assetId = new URL(value, 'http://localhost').searchParams.get('asset_id');
                return await new Promise(resolve => pending.set(assetId, resolve));
            }
            return {ok:true, status:200, json:async () => ({})};
        },
    });
    const restore = installCanvasAndImageStubs(host.document);
    try {
        const first = {id:'late-a', asset_id:'late-a', name:'first.txt', filename:'first.txt', kind:'document', mime_type:'text/plain', url:'/api/asset-registry/assets/late-a/media'};
        const second = {id:'late-b', asset_id:'late-b', name:'second.txt', filename:'second.txt', kind:'document', mime_type:'text/plain', url:'/api/asset-registry/assets/late-b/media'};
        await host.main.gwCall('preview', 'showDetailPreview', 'registry', first.id, {items:[first, second]});
        await wait(15);
        assert.ok(pending.has(first.asset_id));
        await host.main.gwCall('preview', 'showDetailPreview', 'registry', second.id, {items:[first, second]});
        await wait(15);
        assert.ok(pending.has(second.asset_id));
        pending.get(second.asset_id)({ok:true, status:200, json:async () => ({content:'当前正文', expected_version:'sha256:b', limit:4194304, truncated:false})});
        await wait(20);
        assert.equal(host.main.detailViewerState.text, '当前正文');
        pending.get(first.asset_id)({ok:true, status:200, json:async () => ({content:'迟到正文', expected_version:'sha256:a', limit:4194304, truncated:false})});
        await wait(30);
        assert.equal(host.main.detailViewerState.id, second.id);
        assert.equal(host.main.detailViewerState.text, '当前正文');

        const closed = {id:'late-closed', asset_id:'late-closed', name:'closed.txt', filename:'closed.txt', kind:'document', mime_type:'text/plain', url:'/api/asset-registry/assets/late-closed/media'};
        await host.main.gwCall('preview', 'showDetailPreview', 'registry', closed.id, {items:[closed]});
        await wait(15);
        host.document.dispatchEvent({type:'click', target:host.document.querySelector('[data-detail-viewer-close]')});
        pending.get(closed.asset_id)({ok:true, status:200, json:async () => ({content:'关闭后迟到', expected_version:'sha256:c', limit:4194304, truncated:false})});
        await wait(30);
        assert.equal(host.main.detailViewerState.open, false);
        assert.equal(host.document.querySelector('.asset-detail-viewer'), null);
    } finally {
        restore();
        host.dispose();
        restoreTimers();
    }
});

test('AC10a：A→B→A 后，第一次 A 的迟到正文不得覆盖最新读取', async () => {
    const restoreTimers = trackUnrefTimers();
    const pending = new Map();
    const host = await createAssetViewHost({
        tab:'local',
        fetchImpl: async url => {
            const value = String(url);
            if(value.includes('/api/asset-content/versions')) return {ok:true, status:200, json:async () => ({versions:[]})};
            if(value.includes('/api/asset-content')){
                const assetId = new URL(value, 'http://localhost').searchParams.get('asset_id');
                const requests = pending.get(assetId) || [];
                pending.set(assetId, requests);
                return await new Promise(resolve => requests.push(resolve));
            }
            return {ok:true, status:200, json:async () => ({})};
        },
    });
    const restore = installCanvasAndImageStubs(host.document);
    try {
        const first = {id:'generation-a', asset_id:'generation-a', name:'first.txt', filename:'first.txt', kind:'document', mime_type:'text/plain'};
        const second = {id:'generation-b', asset_id:'generation-b', name:'second.txt', filename:'second.txt', kind:'document', mime_type:'text/plain'};
        await host.main.gwCall('preview', 'showDetailPreview', 'registry', first.id, {items:[first, second]});
        await wait(15);
        await host.main.gwCall('preview', 'navigateDetailPreview', 1);
        await wait(15);
        host.main.detailViewerState.textSaveError = '上一页保存错误';
        await host.main.gwCall('preview', 'navigateDetailPreview', -1);
        await wait(15);
        assert.equal(pending.get(first.asset_id)?.length, 2);
        assert.equal(host.main.detailViewerState.textSaveError, '', '切页应清掉上一页的保存错误');

        pending.get(first.asset_id)[1]({ok:true, status:200, json:async () => ({content:'最新 A 正文', expected_version:'sha256:a-new', limit:4194304, truncated:false})});
        await wait(25);
        pending.get(first.asset_id)[0]({ok:true, status:200, json:async () => ({content:'迟到 A 正文', expected_version:'sha256:a-old', limit:4194304, truncated:false})});
        pending.get(second.asset_id)[0]({ok:true, status:200, json:async () => ({content:'B 正文', expected_version:'sha256:b', limit:4194304, truncated:false})});
        await wait(35);
        assert.equal(host.main.detailViewerState.id, first.id);
        assert.equal(host.main.detailViewerState.text, '最新 A 正文');
        assert.equal(host.main.detailViewerState.textExpectedVersion, 'sha256:a-new');
    } finally {
        restore();
        host.dispose();
        restoreTimers();
    }
});

test('AC10b：恢复版本读取期间切页，不写入或污染新素材', async () => {
    const restoreTimers = trackUnrefTimers();
    let resolveVersionRead;
    let restoreCalls = 0;
    const host = await createAssetViewHost({
        tab:'local',
        fetchImpl: async (url, init) => {
            const value = String(url);
            const method = String(init?.method || 'GET').toUpperCase();
            if(value.includes('/api/asset-content/versions/revision-a') && method === 'GET'){
                return await new Promise(resolve => { resolveVersionRead = resolve; });
            }
            if(value.includes('/api/asset-content/versions') && method === 'GET'){
                const assetId = new URL(value, 'http://localhost').searchParams.get('asset_id');
                return {ok:true, status:200, json:async () => ({versions:assetId === 'restore-a' ? [{id:'revision-a', version_number:1}] : []})};
            }
            if(value.includes('/api/asset-content/versions/revision-a/restore')){
                restoreCalls += 1;
                return {ok:true, status:200, json:async () => ({content:'A 恢复正文', expected_version:'sha256:a-restored'})};
            }
            if(value.includes('/api/asset-content')){
                const assetId = new URL(value, 'http://localhost').searchParams.get('asset_id');
                return {ok:true, status:200, json:async () => ({
                    content:assetId === 'restore-a' ? 'A 当前正文' : 'B 当前正文',
                    expected_version:assetId === 'restore-a' ? 'sha256:a' : 'sha256:b',
                    limit:4194304, truncated:false,
                })};
            }
            return {ok:true, status:200, json:async () => ({})};
        },
    });
    const prevConfirm = globalThis.window.confirm;
    globalThis.window.confirm = () => true;
    const restore = installCanvasAndImageStubs(host.document);
    try {
        const first = {id:'restore-a', asset_id:'restore-a', name:'first.txt', filename:'first.txt', kind:'document', mime_type:'text/plain'};
        const second = {id:'restore-b', asset_id:'restore-b', name:'second.txt', filename:'second.txt', kind:'document', mime_type:'text/plain'};
        await host.main.gwCall('preview', 'showDetailPreview', 'registry', first.id, {items:[first, second]});
        await wait(35);
        host.document.dispatchEvent({type:'click', target:host.document.querySelector('[data-detail-text-inspector-toggle]')});
        await wait(15);
        host.document.dispatchEvent({type:'click', target:host.document.querySelector('[data-detail-version-restore="revision-a"]')});
        await wait(15);
        assert.equal(typeof resolveVersionRead, 'function');
        await host.main.gwCall('preview', 'navigateDetailPreview', 1);
        await wait(35);
        resolveVersionRead({ok:true, status:200, json:async () => ({version:{id:'revision-a', content:'A 历史正文'}})});
        await wait(30);
        assert.equal(restoreCalls, 0, '切页后旧版本读取不得继续提交恢复');
        assert.equal(host.main.detailViewerState.id, second.id);
        assert.equal(host.main.detailViewerState.text, 'B 当前正文');
        assert.equal(host.main.detailViewerState.textExpectedVersion, 'sha256:b');
    } finally {
        globalThis.window.confirm = prevConfirm;
        restore();
        host.dispose();
        restoreTimers();
    }
});

test('AC10c：恢复接口响应迟到时不把旧正文与版本号写进当前素材', async () => {
    const restoreTimers = trackUnrefTimers();
    let resolveRestore;
    let restoreCalls = 0;
    const host = await createAssetViewHost({
        tab:'local',
        fetchImpl: async (url, init) => {
            const value = String(url);
            const method = String(init?.method || 'GET').toUpperCase();
            if(value.includes('/api/asset-content/versions/revision-a/restore')){
                restoreCalls += 1;
                return await new Promise(resolve => { resolveRestore = resolve; });
            }
            if(value.includes('/api/asset-content/versions/revision-a')){
                return {ok:true, status:200, json:async () => ({version:{id:'revision-a', content:'A 历史正文'}})};
            }
            if(value.includes('/api/asset-content/versions')){
                const assetId = new URL(value, 'http://localhost').searchParams.get('asset_id');
                return {ok:true, status:200, json:async () => ({versions:assetId === 'late-restore-a' ? [{id:'revision-a', version_number:1}] : []})};
            }
            if(value.includes('/api/asset-content')){
                const assetId = new URL(value, 'http://localhost').searchParams.get('asset_id');
                return {ok:true, status:200, json:async () => ({
                    content:assetId === 'late-restore-a' ? 'A 当前正文' : 'B 当前正文',
                    expected_version:assetId === 'late-restore-a' ? 'sha256:a' : 'sha256:b',
                    limit:4194304, truncated:false,
                })};
            }
            return {ok:true, status:200, json:async () => ({})};
        },
    });
    const previousConfirm = globalThis.window.confirm;
    globalThis.window.confirm = () => true;
    const restore = installCanvasAndImageStubs(host.document);
    try {
        const first = {id:'late-restore-a', asset_id:'late-restore-a', name:'first.txt', filename:'first.txt', kind:'document', mime_type:'text/plain'};
        const second = {id:'late-restore-b', asset_id:'late-restore-b', name:'second.txt', filename:'second.txt', kind:'document', mime_type:'text/plain'};
        await host.main.gwCall('preview', 'showDetailPreview', 'registry', first.id, {items:[first, second]});
        await wait(35);
        host.document.dispatchEvent({type:'click', target:host.document.querySelector('[data-detail-text-inspector-toggle]')});
        await wait(15);
        host.document.dispatchEvent({type:'click', target:host.document.querySelector('[data-detail-version-restore="revision-a"]')});
        await wait(20);
        assert.equal(restoreCalls, 1);
        await host.main.gwCall('preview', 'navigateDetailPreview', 1);
        await wait(35);
        resolveRestore({ok:true, status:200, json:async () => ({content:'A 恢复正文', expected_version:'sha256:a-restored'})});
        await wait(30);
        assert.equal(host.main.detailViewerState.id, second.id);
        assert.equal(host.main.detailViewerState.text, 'B 当前正文');
        assert.equal(host.main.detailViewerState.textExpectedVersion, 'sha256:b');
        assert.equal(host.main.detailViewerTextCache.get('registry:late-restore-b')?.text, 'B 当前正文');
    } finally {
        globalThis.window.confirm = previousConfirm;
        restore();
        host.dispose();
        restoreTimers();
    }
});

test('AC6a：取消脏正文草稿前确认，拒绝确认时保留草稿', async () => {
    const restoreTimers = trackUnrefTimers();
    const host = await createAssetViewHost({
        tab:'local',
        fetchImpl: async (url, init) => {
            const value = String(url);
            if(value.includes('/api/asset-content/versions')) return {ok:true, status:200, json:async () => ({versions:[]})};
            if(value.includes('/api/asset-content') && String(init?.method || 'GET').toUpperCase() === 'GET') return {ok:true, status:200, json:async () => ({
                content:'取消前正文', expected_version:'sha256:before', limit:4194304, truncated:false,
            })};
            return {ok:true, status:200, json:async () => ({})};
        },
    });
    const prevConfirm = globalThis.window.confirm;
    const restore = installCanvasAndImageStubs(host.document);
    try {
        const {asset} = registerLocalText(host, 'cancel-draft');
        await host.main.gwCall('preview', 'showDetailPreview', 'local', asset.id);
        await wait(30);
        host.document.dispatchEvent({type:'click', target:host.document.querySelector('[data-detail-text-edit]')});
        const editor = host.document.querySelector('[data-detail-text-editor]');
        assert.ok(editor);
        editor.value = '尚未保存的草稿';
        host.document.dispatchEvent({type:'input', target:editor});

        globalThis.window.confirm = () => false;
        host.document.dispatchEvent({type:'click', target:host.document.querySelector('[data-detail-text-cancel]')});
        assert.equal(host.main.detailViewerState.textEditing, true);
        assert.equal(host.main.detailViewerState.textDraft, '尚未保存的草稿');

        globalThis.window.confirm = () => true;
        host.document.dispatchEvent({type:'click', target:host.document.querySelector('[data-detail-text-cancel]')});
        assert.equal(host.main.detailViewerState.textEditing, false);
        assert.equal(host.main.detailViewerState.textDraft, '取消前正文');
    } finally {
        globalThis.window.confirm = prevConfirm;
        restore();
        host.dispose();
        restoreTimers();
    }
});

test('AC11：远程文本只读，保存冲突时保留草稿并显示失败态', async () => {
    const restoreRemoteTimers = trackUnrefTimers();
    const remoteHost = await createAssetViewHost({
        tab:'local',
        fetchImpl: async url => {
            if(String(url).includes('/api/asset-content/versions')) return {ok:true, status:200, json:async () => ({versions:[]})};
            if(String(url).includes('/api/asset-content')) return {ok:true, status:200, json:async () => ({
                content:'远程只读正文', expected_version:'sha256:remote', encoding:'utf-8',
                limit:4 * 1024 * 1024, truncated:false, read_only:true,
            })};
            return {ok:true, status:200, json:async () => ({})};
        },
    });
    const restoreRemote = installCanvasAndImageStubs(remoteHost.document);
    try {
        const remote = {id:'remote-note', asset_id:'remote-note', name:'remote.txt', filename:'remote.txt', is_remote:true, kind:'document', mime_type:'text/plain', url:'/api/asset-registry/assets/remote-note/media'};
        await remoteHost.main.gwCall('preview', 'showDetailPreview', 'registry', remote.id, {items:[remote]});
        await wait(30);
        assert.equal(remoteHost.main.detailViewerState.text, '远程只读正文');
        assert.equal(remoteHost.main.detailViewerState.textReadOnly, true);
        assert.ok(remoteHost.document.querySelector('[data-detail-text-edit]')?.hasAttribute('disabled'));
    } finally {
        restoreRemote();
        remoteHost.dispose();
        restoreRemoteTimers();
    }

    const restoreFailedTimers = trackUnrefTimers();
    const failedHost = await createAssetViewHost({
        tab:'local',
        fetchImpl: async (url, init) => {
            const value = String(url);
            const method = String(init?.method || 'GET').toUpperCase();
            if(value.includes('/api/asset-content/versions')) return {ok:true, status:200, json:async () => ({versions:[]})};
            if(value.includes('/api/asset-content') && method === 'GET') return {ok:true, status:200, json:async () => ({
                content:'保存前正文', expected_version:'sha256:before', limit:4 * 1024 * 1024, truncated:false,
            })};
            if(value.includes('/api/asset-content') && method === 'PATCH') return {ok:false, status:409, json:async () => ({
                detail:{code:'VERSION_CONFLICT', message:'原文件已变化，请重新读取后再保存'},
            })};
            return {ok:true, status:200, json:async () => ({})};
        },
    });
    const restoreFailed = installCanvasAndImageStubs(failedHost.document);
    try {
        const {asset} = registerLocalText(failedHost, 'save-conflict');
        await failedHost.main.gwCall('preview', 'showDetailPreview', 'local', asset.id);
        await wait(30);
        failedHost.document.dispatchEvent({type:'click', target:failedHost.document.querySelector('[data-detail-text-edit]')});
        const editor = failedHost.document.querySelector('[data-detail-text-editor]');
        assert.ok(editor);
        editor.value = '保留待重试草稿';
        failedHost.document.dispatchEvent({type:'input', target:editor});
        failedHost.document.dispatchEvent({type:'click', target:failedHost.document.querySelector('[data-detail-text-save]')});
        await wait(40);
        assert.equal(failedHost.main.detailViewerState.textEditing, true);
        assert.equal(failedHost.main.detailViewerState.textDraft, '保留待重试草稿');
        assert.ok(failedHost.main.detailViewerState.textSaveError);
        assert.ok(failedHost.document.querySelector('.asset-detail-text-save-error'));
    } finally {
        restoreFailed();
        failedHost.dispose();
        restoreFailedTimers();
    }
});

test('AC5：真实加载 coverflow.js 全屏 Coverflow 时，连按 Backquote 不进编辑，F / Escape 关闭', async () => {
    const restoreTimers = trackUnrefTimers();
    const host = await createAssetViewHost({tab:'local'});
    const restore = installCanvasAndImageStubs(host.document);
    try {
        const coverflowUrl = pathToFileURL(path.join(host.tree, 'web/js/modules/asset-manager/coverflow.js')).href;
        await import(coverflowUrl);

        let editCount = 0;
        let closeCount = 0;
        const prevFloating = globalThis.window.FloatingDismissal;
        globalThis.window.FloatingDismissal = null;
        globalThis.window.addEventListener('gw:asset-coverflow-edit', () => { editCount += 1; });
        globalThis.window.addEventListener('gw:asset-coverflow-closed', () => { closeCount += 1; });

        try {
            globalThis.window.dispatchEvent(new globalThis.window.CustomEvent('gw:asset-coverflow-open', {
                detail:{
                    mode:'fullscreen',
                    source:'registry',
                    scope:'library',
                    assets:[{id:'cf-1', name:'shot-1.png', kind:'image', url:'/assets/shot-1.png'}],
                    currentAssetId:'cf-1',
                },
            }));
            await wait(20);
            const surface = host.document.querySelector('[data-gw-coverflow="fullscreen"]');
            assert.ok(surface, '应打开全屏 Coverflow');

            const tap1 = backquote(surface);
            surface.dispatchEvent(tap1);
            const tap2 = backquote(surface);
            surface.dispatchEvent(tap2);
            await wait(20);
            assert.equal(tap1.prevented, true);
            assert.equal(tap2.prevented, true);
            assert.equal(editCount, 0, '连按 Backquote 不得进入编辑器');
            assert.ok(host.document.querySelector('[data-gw-coverflow="fullscreen"]'), 'Backquote 不得关闭 Coverflow');

            const fKey = keyEvent('f', 'KeyF', surface);
            surface.dispatchEvent(fKey);
            await wait(20);
            assert.equal(closeCount, 1);
            assert.equal(host.document.querySelector('[data-gw-coverflow="fullscreen"]'), null, 'F 应关闭全屏 Coverflow');

            // 再次打开并用 Escape 关闭
            globalThis.window.dispatchEvent(new globalThis.window.CustomEvent('gw:asset-coverflow-open', {
                detail:{
                    mode:'fullscreen',
                    source:'registry',
                    scope:'library',
                    assets:[{id:'cf-1', name:'shot-1.png', kind:'image', url:'/assets/shot-1.png'}],
                    currentAssetId:'cf-1',
                },
            }));
            await wait(20);
            const surface2 = host.document.querySelector('[data-gw-coverflow="fullscreen"]');
            assert.ok(surface2);
            surface2.dispatchEvent(keyEvent('Escape', 'Escape', surface2));
            await wait(20);
            assert.equal(closeCount, 2);
            assert.equal(host.document.querySelector('[data-gw-coverflow="fullscreen"]'), null, 'Escape 应关闭全屏 Coverflow');
        } finally {
            globalThis.window.FloatingDismissal = prevFloating;
        }
    } finally {
        restore();
        host.dispose();
        restoreTimers();
    }
});
