import { readCssAggregate } from './css-aggregate.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createAssetViewHost } from './qin-602-asset-view-harness.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const ASSETS_HTML = fs.readFileSync(path.join(ROOT, 'web/pages/assets.html'), 'utf8');
const INDEX_HTML = fs.readFileSync(path.join(ROOT, 'web/pages/index.html'), 'utf8');
const ASSET_MANAGER_CSS = readCssAggregate(path.join(ROOT, 'web/css/pages/asset-manager.css'));

const wait = (ms = 20) => new Promise(resolve => setTimeout(resolve, ms));

function trackTimers() {
    const timeouts = new Set();
    const intervals = new Set();
    const origSetTimeout = globalThis.setTimeout;
    const origClearTimeout = globalThis.clearTimeout;
    const origSetInterval = globalThis.setInterval;
    const origClearInterval = globalThis.clearInterval;
    globalThis.setTimeout = (fn, delay, ...args) => {
        const id = origSetTimeout(() => { timeouts.delete(id); fn(...args); }, delay);
        timeouts.add(id);
        return id;
    };
    globalThis.clearTimeout = id => { timeouts.delete(id); return origClearTimeout(id); };
    globalThis.setInterval = (fn, delay, ...args) => {
        const id = origSetInterval(fn, delay, ...args);
        intervals.add(id);
        return id;
    };
    globalThis.clearInterval = id => { intervals.delete(id); return origClearInterval(id); };
    return () => {
        for (const id of [...timeouts]) origClearTimeout(id);
        for (const id of [...intervals]) origClearInterval(id);
        timeouts.clear();
        intervals.clear();
        globalThis.setTimeout = origSetTimeout;
        globalThis.clearTimeout = origClearTimeout;
        globalThis.setInterval = origSetInterval;
        globalThis.clearInterval = origClearInterval;
    };
}

function keyEvent(key, { type = 'keydown', code = '', target = null, ctrlKey = false, metaKey = false, shiftKey = false, altKey = false, repeat = false } = {}) {
    return {
        type,
        key,
        code: code || (key === ' ' ? 'Space' : key === '`' ? 'Backquote' : key),
        target,
        ctrlKey,
        metaKey,
        shiftKey,
        altKey,
        repeat,
        isComposing: false,
        prevented: false,
        stopped: false,
        immediateStopped: false,
        preventDefault() { this.prevented = true; },
        stopPropagation() { this.stopped = true; },
        stopImmediatePropagation() { this.immediateStopped = true; this.stopped = true; },
    };
}

function clickEvent(target) {
    return {
        type: 'click',
        target,
        prevented: false,
        stopped: false,
        immediateStopped: false,
        preventDefault() { this.prevented = true; },
        stopPropagation() { this.stopped = true; },
        stopImmediatePropagation() { this.immediateStopped = true; this.stopped = true; },
    };
}

function installDomShims(doc) {
    const proto = Object.getPrototypeOf(doc.body);
    const origAppend = proto.append;
    const origReplaceWith = proto.replaceWith;
    const origQuery = proto.querySelector;
    const origQueryAll = proto.querySelectorAll;
    const origFocus = proto.focus;
    const origContains = proto.contains;
    const origIsConnectedDesc = Object.getOwnPropertyDescriptor(proto, 'isConnected');
    Object.defineProperty(proto, 'isConnected', {
        configurable: true,
        get() {
            let cur = this;
            while (cur) {
                if (cur === doc.body || cur === doc.documentElement || cur === doc) return true;
                cur = cur.parentNode || null;
            }
            return false;
        },
    });
    const origAdd = doc.addEventListener.bind(doc);
    const origRemove = doc.removeEventListener.bind(doc);
    const origDispatch = doc.dispatchEvent.bind(doc);
    const origImage = globalThis.Image;
    globalThis.Image = class TestImage {
        set src(value) { this._src = String(value); }
        get src() { return this._src || ''; }
    };
    proto.focus = function () { doc.activeElement = this; };
    if (typeof proto.contains !== 'function') {
        proto.contains = function (other) {
            let cur = other;
            while (cur) {
                if (cur === this) return true;
                cur = cur.parentNode || null;
            }
            return false;
        };
    }

    // 严格两阶段捕获/冒泡事件派发，避免宿主忽略 stopPropagation / stopImmediatePropagation 导致伪绿
    const listenerStore = new Map();
    const parseCapture = options => (typeof options === 'boolean' ? options : Boolean(options?.capture));
    const parseOnce = options => (typeof options === 'object' && options !== null ? Boolean(options.once) : false);
    const recordListener = (type, fn, options) => {
        const capture = parseCapture(options);
        const once = parseOnce(options);
        if (!listenerStore.has(type)) listenerStore.set(type, []);
        const list = listenerStore.get(type);
        if (!list.some(entry => entry.fn === fn && entry.capture === capture)) {
            list.push({ fn, capture, once });
        }
    };
    const deleteListener = (type, fn, options) => {
        const capture = parseCapture(options);
        const list = listenerStore.get(type);
        if (!list) return;
        const idx = list.findIndex(entry => entry.fn === fn && entry.capture === capture);
        if (idx >= 0) list.splice(idx, 1);
    };
    if (doc._listeners instanceof Map) {
        for (const [type, setOrList] of doc._listeners.entries()) {
            for (const fn of setOrList) {
                const isCaptureTracker = String(fn).includes('fullscreenEscapeKeyDown');
                recordListener(type, fn, isCaptureTracker);
            }
        }
    }
    doc.addEventListener = (type, fn, options) => {
        recordListener(type, fn, options);
        origAdd(type, fn, options);
    };
    doc.removeEventListener = (type, fn, options) => {
        deleteListener(type, fn, options);
        origRemove(type, fn, options);
    };
    doc.dispatchEvent = event => {
        const list = [...(listenerStore.get(event.type) || [])];
        const runPhase = capturePhase => {
            for (const entry of list) {
                if (entry.capture !== capturePhase) continue;
                const current = listenerStore.get(event.type) || [];
                if (!current.includes(entry)) continue;
                if (entry.once) deleteListener(event.type, entry.fn, entry.capture);
                entry.fn(event);
                if (event.immediateStopped) return;
            }
        };
        runPhase(true);
        if (!event.stopped && !event.immediateStopped) {
            runPhase(false);
        }
        return !event.prevented;
    };

    const origHTMLElement = Object.getOwnPropertyDescriptor(globalThis, 'HTMLElement');
    const origCSS = Object.getOwnPropertyDescriptor(globalThis, 'CSS');
    Object.defineProperty(globalThis, 'HTMLElement', { configurable: true, writable: true, value: proto.constructor });
    Object.defineProperty(globalThis, 'CSS', {
        configurable: true,
        writable: true,
        value: { escape: value => String(value).replace(/["\\]/g, '\\$&') },
    });
    const normalize = selector => String(selector).replace(/:scope\s*>\s*/g, '').replace(/\s*>\s*/g, '>');
    proto.querySelector = function (selector) { return origQuery.call(this, normalize(selector)); };
    proto.querySelectorAll = function (selector) { return origQueryAll.call(this, normalize(selector)); };
    if (typeof proto.append !== 'function') {
        proto.append = function (...nodes) {
            nodes.forEach(node => this.appendChild(typeof node === 'string' ? doc.createTextNode(node) : node));
        };
    }
    if (typeof proto.replaceWith !== 'function') {
        proto.replaceWith = function (...nodes) {
            const parent = this.parentNode;
            if (!parent || !Array.isArray(parent.childNodes)) return;
            const idx = parent.childNodes.indexOf(this);
            if (idx < 0) return;
            const items = nodes.map(node => (typeof node === 'string' ? doc.createTextNode(node) : node));
            this.parentNode = null;
            items.forEach(node => { node.parentNode = parent; });
            parent.childNodes.splice(idx, 1, ...items);
        };
    }
    return () => {
        doc.addEventListener = origAdd;
        doc.removeEventListener = origRemove;
        doc.dispatchEvent = origDispatch;
        proto.querySelector = origQuery;
        proto.querySelectorAll = origQueryAll;
        if (origFocus) proto.focus = origFocus; else delete proto.focus;
        if (origContains) proto.contains = origContains; else delete proto.contains;
        if (origIsConnectedDesc) Object.defineProperty(proto, 'isConnected', origIsConnectedDesc);
        else delete proto.isConnected;
        if (origImage === undefined) delete globalThis.Image; else globalThis.Image = origImage;
        if (origAppend) proto.append = origAppend; else delete proto.append;
        if (origReplaceWith) proto.replaceWith = origReplaceWith; else delete proto.replaceWith;
        if (origHTMLElement) Object.defineProperty(globalThis, 'HTMLElement', origHTMLElement); else delete globalThis.HTMLElement;
        if (origCSS) Object.defineProperty(globalThis, 'CSS', origCSS); else delete globalThis.CSS;
    };
}

function sampleImage(id, name = `${id}.png`, extra = {}) {
    return {
        id,
        asset_id: id,
        name,
        kind: 'image',
        mime_type: 'image/png',
        url: `/media/${name}`,
        media_url: `/media/${name}`,
        metadata: { width: 1920, height: 1080 },
        ...extra,
    };
}

function sampleVideo(id, name = `${id}.mp4`) {
    return {
        id,
        asset_id: id,
        name,
        kind: 'video',
        mime_type: 'video/mp4',
        url: `/media/${name}`,
        media_url: `/media/${name}`,
        duration: 12,
        metadata: { width: 1920, height: 1080, frame_rate: 24 },
    };
}

function sampleAudio(id, name = `${id}.wav`) {
    return {
        id,
        asset_id: id,
        name,
        kind: 'audio',
        mime_type: 'audio/wav',
        url: `/media/${name}`,
        media_url: `/media/${name}`,
        duration: 8,
    };
}

test('AC2：assets.html 与 index.html 嵌入式 iframe 具备 fullscreen 权限', () => {
    const assetsIframe = ASSETS_HTML.match(/<iframe[^>]*id="assetVaultFrame"[^>]*>/);
    assert.ok(assetsIframe, 'assets.html 包含 #assetVaultFrame iframe');
    assert.match(assetsIframe[0], /\ballow="[^"]*fullscreen[^"]*"/, 'assets.html iframe 含 allow="fullscreen"');
    assert.match(assetsIframe[0], /\ballowfullscreen\b/, 'assets.html iframe 含 allowfullscreen');

    const indexIframe = INDEX_HTML.match(/<iframe[^>]*class="directory-settings-frame[^"]*"[^>]*>/);
    assert.ok(indexIframe, 'index.html 包含 .directory-settings-frame iframe');
    assert.match(indexIframe[0], /\ballow="[^"]*fullscreen[^"]*"/, 'index.html iframe 含 allow="fullscreen"');
    assert.match(indexIframe[0], /\ballowfullscreen\b/, 'index.html iframe 含 allowfullscreen');

    // AC1 卡片 .active 外框增强必须高于 asset-vault.css 的(?: !important)? 规则（暗/亮双主题）
    assert.match(
        ASSET_MANAGER_CSS,
        /html:not\(\[data-theme="light"\]\)\s+body\.gw-signal\.gw-page--asset-manager\s+\.registry-content\s+article\.asset-card\.registry-card\.active\s*\{[^}]*border-color:[^;]+!important;[^}]*box-shadow:[^;]+!important;/,
        'asset-manager.css 暗色主网格 .registry-card.active 规则必须以更高权重 +(?: !important)? 覆盖 asset-vault.css',
    );
    assert.match(
        ASSET_MANAGER_CSS,
        /html\[data-theme="light"\]\s+body\.gw-signal\.gw-page--asset-manager\s+\.registry-content\s+article\.asset-card\.registry-card\.active\s*\{[^}]*border-color:[^;]+!important;[^}]*box-shadow:[^;]+!important;/,
        'asset-manager.css 亮色主网格 .registry-card.active 规则必须以更高权重 +(?: !important)? 覆盖 asset-vault.css',
    );
});

test('AC1：单开图片/视频默认进入轻量快速预览抽屉，屏蔽画布快捷键（含 Ctrl+C），顶栏全屏与编排按钮真实可点击', async t => {
    const restoreTimers = trackTimers();
    const host = await createAssetViewHost({
        tab: 'registry',
        fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ asset: {}, versions: [], items: [], total: 0, roots: [] }) }),
    });
    const restoreDom = installDomShims(host.document);
    t.after(() => { host.dispose(); restoreDom(); restoreTimers(); });

    const items = [sampleImage('qin794-img-1', 'shot01.png'), sampleVideo('qin794-vid-1', 'clip01.mp4')];
    host.main.setRegistryAssets(items);

    await host.main.gwCall('preview', 'showDetailPreview', 'registry', items[0].id, { items });
    await wait(25);

    const doc = host.document;
    const page = doc.querySelector('.asset-detail-viewer-page');
    assert.ok(page, '打开详情后渲染详情页容器');
    assert.equal(page.classList.contains('is-media-canvas-mode'), false, '单图默认不进入 is-media-canvas-mode');
    assert.equal(doc.querySelector('.asset-detail-media-canvas-toolbar'), null, '轻量抽屉不展示两排 25+ 参考画布编排工具栏');
    assert.equal(doc.querySelector('[data-detail-media-canvas-viewport]'), null, '轻量抽屉不挂载参考画布视口');
    assert.ok(doc.querySelector('.asset-detail-viewer-head'), '轻量抽屉渲染简洁查看顶栏');
    const enterFsBtn = doc.querySelector('[data-detail-enter-fullscreen]');
    assert.ok(enterFsBtn, '顶栏保留全屏按钮');
    const enterCanvasBtn = doc.querySelector('[data-detail-enter-reference-canvas]');
    assert.ok(enterCanvasBtn, '顶栏提供显眼的「在参考画布中编排」二级入口按钮');
    assert.match(enterCanvasBtn.textContent, /在参考画布中编排/);
    const inspector = doc.querySelector('[data-detail-inspector]');
    assert.ok(inspector && !inspector.classList.contains('is-collapsed'), '右侧简洁元数据面板默认展开可见');

    // M1 护栏：轻量抽屉下按 Ctrl+C / Ctrl+A / Ctrl+G / Ctrl+Shift+G / Ctrl+Z / Delete 不得触发画布编排或复制
    const statusBefore = String(host.main.currentStatusText || '');
    const canvasCountBefore = host.main.detailViewerState.mediaCanvasItems.length;
    const ctrlCEv = keyEvent('c', { ctrlKey: true, target: page });
    doc.dispatchEvent(ctrlCEv);
    assert.equal(ctrlCEv.prevented, false, '轻量抽屉下 Ctrl+C 不应被画布复制分支拦截');
    for (const ev of [
        keyEvent('a', { ctrlKey: true, target: page }),
        keyEvent('g', { ctrlKey: true, target: page }),
        keyEvent('g', { ctrlKey: true, shiftKey: true, target: page }),
        keyEvent('z', { ctrlKey: true, target: page }),
        keyEvent('Delete', { target: page }),
    ]) {
        doc.dispatchEvent(ev);
    }
    await wait(15);
    assert.equal(host.main.detailViewerState.mediaCanvasItems.length, canvasCountBefore, '轻量抽屉按 Delete 不删除媒体项');
    assert.equal(host.main.detailViewerState.mediaCanvasGroups.length, 0, '轻量抽屉按 Ctrl+G 不打组');
    assert.equal(String(host.main.currentStatusText || ''), statusBefore, '轻量抽屉按 Ctrl+C / Ctrl+A 不触发画布复制或全选提示');

    // M3 护栏：通过文档点击委托真实点击顶栏全屏按钮 [data-detail-enter-fullscreen] 必须打开全屏查看层
    doc.dispatchEvent(clickEvent(enterFsBtn));
    await wait(20);
    const fsOverlay = doc.querySelector('[data-gw-asset-fsviewer]');
    assert.ok(fsOverlay, '点击顶栏全屏按钮必须打开全屏查看层');
    doc.dispatchEvent(keyEvent('Escape', { target: fsOverlay }));
    await wait(15);
    assert.equal(Boolean(doc.querySelector('[data-gw-asset-fsviewer]')), false, '按 Esc 退出由顶栏按钮打开的全屏查看层');

    // 点击「在参考画布中编排」后原地升级为参考画布模式，且画布态下 Ctrl+C 可正常被画布复制拦截
    doc.dispatchEvent(clickEvent(doc.querySelector('[data-detail-enter-reference-canvas]')));
    await wait(25);
    assert.equal(doc.querySelector('.asset-detail-viewer-page')?.classList.contains('is-media-canvas-mode'), true, '点击后进入 is-media-canvas-mode');
    assert.ok(doc.querySelector('.asset-detail-media-canvas-toolbar'), '展开参考画布编排工具栏');
    assert.ok(doc.querySelector('[data-detail-media-canvas-viewport]'), '挂载参考画布视口');
    const canvasCtrlCEv = keyEvent('c', { ctrlKey: true, target: doc.querySelector('.asset-detail-viewer-page') });
    doc.dispatchEvent(canvasCtrlCEv);
    assert.equal(canvasCtrlCEv.prevented, true, '进入参考画布态后 Ctrl+C 正常由画布复制处理');
});

test('AC2：Enter/Esc 确定性键盘层级栈连续 10 轮无睡眠失灵、长按 repeat 不穿透、拒绝真全屏降级沉浸标识', async t => {
    const restoreTimers = trackTimers();
    const host = await createAssetViewHost({
        tab: 'registry',
        fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ asset: {}, versions: [], items: [], total: 0, roots: [] }) }),
    });
    const restoreDom = installDomShims(host.document);
    t.after(() => { host.dispose(); restoreDom(); restoreTimers(); });

    const doc = host.document;
    const items = [
        sampleImage('qin794-stack-1', 'frame01.png'),
        sampleImage('qin794-stack-2', 'frame02.png'),
        sampleAudio('qin794-audio-1', 'voice01.wav'),
    ];
    host.main.setRegistryAssets(items);

    const card = doc.createElement('article');
    card.dataset.registryCard = items[0].id;
    card.tabIndex = 0;
    doc.body.appendChild(card);

    const proto = Object.getPrototypeOf(doc.body);
    const origRequestFullscreen = proto.requestFullscreen;
    proto.requestFullscreen = () => Promise.reject(new Error('Fullscreen denied by iframe policy'));
    t.after(() => {
        if (origRequestFullscreen) proto.requestFullscreen = origRequestFullscreen;
        else delete proto.requestFullscreen;
    });

    for (let round = 1; round <= 10; round += 1) {
        card.focus();
        assert.equal(doc.activeElement === card, true, `第 ${round} 轮：初始焦点在原素材卡`);

        // 1) Space 打开轻量快速预览抽屉
        doc.dispatchEvent(keyEvent(' ', { code: 'Space', target: card }));
        await wait(20);
        assert.equal(host.main.detailViewerState.open, true, `第 ${round} 轮：Space 打开详情抽屉`);
        assert.equal(doc.querySelector('.asset-detail-viewer-page')?.classList.contains('is-media-canvas-mode'), false, `第 ${round} 轮：默认轻量抽屉`);

        // 2) ArrowRight -> ArrowLeft 切图保持轻量抽屉
        doc.dispatchEvent(keyEvent('ArrowRight', { target: doc.querySelector('.asset-detail-viewer-page') }));
        await wait(15);
        assert.equal(host.main.detailViewerState.id, items[1].id, `第 ${round} 轮：→ 切至第二张`);
        assert.equal(doc.querySelector('.asset-detail-viewer-page')?.classList.contains('is-media-canvas-mode'), false, `第 ${round} 轮：切图后仍为轻量抽屉`);

        doc.dispatchEvent(keyEvent('ArrowLeft', { target: doc.querySelector('.asset-detail-viewer-page') }));
        await wait(15);
        assert.equal(host.main.detailViewerState.id, items[0].id, `第 ${round} 轮：← 切回第一张`);

        // 3) Enter 进入全屏（拒绝后平稳降级到沉浸层）
        doc.dispatchEvent(keyEvent('Enter', { target: doc.querySelector('.asset-detail-viewer-page') }));
        await wait(20);
        const fsOverlay = doc.querySelector('[data-gw-asset-fsviewer]');
        assert.ok(fsOverlay, `第 ${round} 轮：Enter 打开全屏查看层`);
        assert.equal(fsOverlay.dataset.gwAssetFsviewerMode, 'immersive', `第 ${round} 轮：拒绝真全屏时标记 immersive`);
        assert.match(fsOverlay.querySelector('[data-gw-asset-fsviewer-badge]')?.textContent || '', /全屏预览态 · 按 Esc 退出全屏/);
        assert.equal(host.main.registryFullscreenViewerState.items.length, 2, `第 ${round} 轮：数据源归一化过滤音频，仅留 2 项图/视频`);

        // 全屏内按 → 同步更新底层抽屉，且不抢走全屏焦点
        doc.dispatchEvent(keyEvent('ArrowRight', { target: fsOverlay }));
        await wait(15);
        assert.equal(host.main.detailViewerState.id, items[1].id, `第 ${round} 轮：全屏 → 同步底层抽屉至第二张`);
        assert.equal(doc.activeElement === fsOverlay, true, `第 ${round} 轮：同步切图不抢走全屏焦点`);

        // 4) 第一次 Esc 仅退出全屏，详情抽屉保持打开
        doc.dispatchEvent(keyEvent('Escape', { target: fsOverlay }));
        assert.equal(Boolean(doc.querySelector('[data-gw-asset-fsviewer]')), false, `第 ${round} 轮：第一次 Esc 关闭全屏层`);
        assert.equal(host.main.detailViewerState.open, true, `第 ${round} 轮：第一次 Esc 后详情抽屉保持打开`);

        // 长按 Esc 产生的 repeat=true 不得穿透关闭抽屉
        doc.dispatchEvent(keyEvent('Escape', { target: doc.querySelector('.asset-detail-viewer-page'), repeat: true }));
        assert.equal(host.main.detailViewerState.open, true, `第 ${round} 轮：长按 Esc(repeat=true) 不得误关抽屉`);

        // 5) 零睡眠立即第二次显式 Esc（repeat=false）一次关闭详情抽屉并返还焦点
        doc.dispatchEvent(keyEvent('Escape', { target: doc.querySelector('.asset-detail-viewer-page'), repeat: false }));
        await wait(10);
        assert.equal(host.main.detailViewerState.open, false, `第 ${round} 轮：零延迟第二次显式 Esc 一次关闭详情抽屉`);
        assert.equal(doc.activeElement === card, true, `第 ${round} 轮：关闭详情后焦点返还给原素材卡`);
    }
});

test('AC2 补充：原生 fullscreenchange 同帧去重、全屏 E 保留抽屉上下文、Backquote/外部强制关闭不留孤儿层、非 registry 全屏切图同步与脱树还焦', async t => {
    const restoreTimers = trackTimers();
    const host = await createAssetViewHost({
        tab: 'registry',
        fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ asset: {}, versions: [], items: [], total: 0, roots: [] }) }),
    });
    const restoreDom = installDomShims(host.document);
    t.after(() => { host.dispose(); restoreDom(); restoreTimers(); });

    const doc = host.document;
    const items = [
        sampleImage('qin794-native-1', 'n1.png'),
        sampleImage('qin794-native-2', 'n2.png'),
        sampleImage('qin794-native-3', 'n3.png'),
    ];
    host.main.setRegistryAssets(items);

    const card = doc.createElement('article');
    card.dataset.registryCard = items[0].id;
    card.tabIndex = 0;
    doc.body.appendChild(card);
    card.focus();

    let exitFullscreenCalls = 0;
    const proto = Object.getPrototypeOf(doc.body);
    const origRequestFullscreen = proto.requestFullscreen;
    const origExitFullscreen = doc.exitFullscreen;
    proto.requestFullscreen = function () {
        doc.fullscreenElement = this;
        return Promise.resolve();
    };
    doc.exitFullscreen = () => {
        exitFullscreenCalls += 1;
        doc.fullscreenElement = null;
        return Promise.resolve();
    };
    t.after(() => {
        doc.fullscreenElement = null;
        doc.exitFullscreen = origExitFullscreen;
        if (origRequestFullscreen) proto.requestFullscreen = origRequestFullscreen;
        else delete proto.requestFullscreen;
    });

    // A1) R2 必改 1：非键盘原生 fullscreenchange 退出（如浏览器退出按钮/OS手势/脚本 exitFullscreen）不得吞掉后续独立 Esc
    await host.main.gwCall('preview', 'showDetailPreview', 'registry', items[0].id, { items, returnFocus: card });
    await wait(20);
    doc.dispatchEvent(keyEvent('Enter', { target: doc.querySelector('.asset-detail-viewer-page') }));
    await wait(20);

    let fsOverlay = doc.querySelector('[data-gw-asset-fsviewer]');
    assert.ok(fsOverlay);
    assert.equal(fsOverlay.dataset.gwAssetFsviewerMode, 'native', '真全屏成功时标记 native');

    doc.fullscreenElement = null;
    doc.dispatchEvent({ type: 'fullscreenchange', target: doc });
    assert.equal(Boolean(doc.querySelector('[data-gw-asset-fsviewer]')), false, '非键盘 fullscreenchange 卸载全屏层');
    assert.equal(host.main.detailViewerState.open, true, '非键盘原生退出后详情抽屉保持打开');
    doc.dispatchEvent(keyEvent('Escape', { target: doc.querySelector('.asset-detail-viewer-page'), repeat: false }));
    assert.equal(host.main.detailViewerState.open, false, 'R2 必改 1：非键盘原生退出后，首次独立 Esc 必须一次关闭抽屉');
    assert.equal(doc.activeElement === card, true, 'R2 必改 1：一次关闭抽屉后焦点精准返还给原卡');

    // A2) R2 必改 1：非键盘原生退出 -> 鼠标关闭抽屉 -> 重新打开抽屉 -> 首次 Esc 必须一次关闭
    card.focus();
    await host.main.gwCall('preview', 'showDetailPreview', 'registry', items[0].id, { items, returnFocus: card });
    await wait(20);
    doc.dispatchEvent(keyEvent('Enter', { target: doc.querySelector('.asset-detail-viewer-page') }));
    await wait(20);
    doc.fullscreenElement = null;
    doc.dispatchEvent({ type: 'fullscreenchange', target: doc });
    const closeBtn = doc.querySelector('[data-detail-viewer-close]');
    if (closeBtn) doc.dispatchEvent(clickEvent(closeBtn));
    else host.main.closeDetailPreview();
    assert.equal(host.main.detailViewerState.open, false, '鼠标关闭抽屉成功');
    await host.main.gwCall('preview', 'showDetailPreview', 'registry', items[0].id, { items, returnFocus: card });
    await wait(20);
    doc.dispatchEvent(keyEvent('Escape', { target: doc.querySelector('.asset-detail-viewer-page'), repeat: false }));
    assert.equal(host.main.detailViewerState.open, false, 'R2 必改 1：跨鼠标关闭重开抽屉后，首次 Esc 不得被旧标志吞掉');

    // A3) 物理 Esc 配对原生 fullscreenchange：全屏期物理 Esc 按下并触发 fullscreenchange 时，同帧残留 Esc 仅吸收一次，随后独立 Esc 正常关抽屉
    card.focus();
    await host.main.gwCall('preview', 'showDetailPreview', 'registry', items[0].id, { items, returnFocus: card });
    await wait(20);
    doc.dispatchEvent(keyEvent('Enter', { target: doc.querySelector('.asset-detail-viewer-page') }));
    await wait(20);
    fsOverlay = doc.querySelector('[data-gw-asset-fsviewer]');
    assert.ok(fsOverlay);
    // 模拟浏览器在物理 Esc keydown 期间退出原生全屏并派发 fullscreenchange
    const savedExit = doc.exitFullscreen;
    doc.exitFullscreen = () => {
        exitFullscreenCalls += 1;
        doc.fullscreenElement = null;
        return Promise.resolve();
    };
    // 模拟浏览器在物理 Esc keydown 期间退出原生全屏并派发 fullscreenchange：
    // 先由捕获期追踪器观测到全屏内物理 Esc 按下，随后在 keyup 前浏览器派发 fullscreenchange
    const preFsEsc = keyEvent('Escape', { target: fsOverlay, repeat: false });
    preFsEsc.stopImmediatePropagation();
    doc.dispatchEvent(preFsEsc);
    doc.fullscreenElement = null;
    doc.dispatchEvent({ type: 'fullscreenchange', target: doc });
    doc.exitFullscreen = savedExit;
    assert.equal(Boolean(doc.querySelector('[data-gw-asset-fsviewer]')), false, '物理 Esc 配对 fullscreenchange 卸载全屏层');
    doc.dispatchEvent(keyEvent('Escape', { target: doc.querySelector('.asset-detail-viewer-page'), repeat: false }));
    assert.equal(host.main.detailViewerState.open, true, '物理 Esc 配对原生退出同帧残留 Esc 被吸收一次，抽屉不被误关');
    doc.dispatchEvent(keyEvent('Escape', { type: 'keyup', target: doc.querySelector('.asset-detail-viewer-page') }));
    doc.dispatchEvent(keyEvent('Escape', { target: doc.querySelector('.asset-detail-viewer-page'), repeat: false }));
    assert.equal(host.main.detailViewerState.open, false, '物理 Esc 吸收一次后，下一次独立 Esc 立即关闭抽屉');

    // B) M2 护栏：全屏态真实派发 E 键进入单图编辑器，必须保留原抽屉 3 项 items 与 returnFocus
    card.focus();
    await host.main.gwCall('preview', 'showDetailPreview', 'registry', items[0].id, { items, returnFocus: card });
    await wait(20);
    doc.dispatchEvent(keyEvent('Enter', { target: doc.querySelector('.asset-detail-viewer-page') }));
    await wait(20);
    fsOverlay = doc.querySelector('[data-gw-asset-fsviewer]');
    assert.ok(fsOverlay);
    doc.dispatchEvent(keyEvent('e', { code: 'KeyE', target: fsOverlay }));
    await wait(25);
    assert.equal(Boolean(doc.querySelector('[data-gw-asset-fsviewer]')), false, '全屏按 E 后卸载全屏层');
    assert.equal(host.main.detailViewerState.open, true, '全屏按 E 保持详情抽屉上下文打开');
    assert.equal(host.main.detailViewerState.items.length, 3, 'M2：全屏按 E 保留原抽屉 3 项 items，不被压成单元素');
    assert.equal(host.main.detailViewerState.returnFocus === card, true, 'M2：全屏按 E 保留原抽屉 returnFocus');
    assert.match(String(host.main.currentStatusText || ''), /编辑器/, '全屏按 E 触发单图编辑器入口');

    // C) 必改 1：全屏态按 Backquote 与外部强制 closeDetailPreview(true) 均须先卸载全屏层与原生全屏，不留孤儿层
    doc.dispatchEvent(keyEvent('Enter', { target: doc.querySelector('.asset-detail-viewer-page') }));
    await wait(20);
    assert.ok(doc.querySelector('[data-gw-asset-fsviewer]'), '再次进入全屏');
    const exitsBeforeBackquote = exitFullscreenCalls;
    doc.dispatchEvent(keyEvent('`', { code: 'Backquote', target: doc.querySelector('[data-gw-asset-fsviewer]') }));
    await wait(15);
    assert.equal(host.main.detailViewerState.open, false, '全屏态按 Backquote 关闭抽屉');
    assert.equal(Boolean(doc.querySelector('[data-gw-asset-fsviewer]')), false, '全屏态按 Backquote 不留孤儿全屏 DOM');
    assert.equal(host.main.registryFullscreenViewerState, null, '全屏态按 Backquote 清空全屏状态');
    assert.equal(exitFullscreenCalls > exitsBeforeBackquote, true, '全屏态按 Backquote 退出原生全屏');
    assert.equal(doc.activeElement === card, true, '全屏态按 Backquote 后焦点精准回到原卡');

    await host.main.gwCall('preview', 'showDetailPreview', 'registry', items[0].id, { items, returnFocus: card });
    await wait(20);
    doc.dispatchEvent(keyEvent('Enter', { target: doc.querySelector('.asset-detail-viewer-page') }));
    await wait(20);
    const exitsBeforeForceClose = exitFullscreenCalls;
    host.main.closeDetailPreview(true);
    await wait(15);
    assert.equal(Boolean(doc.querySelector('[data-gw-asset-fsviewer]')), false, '外部强制 closeDetailPreview(true) 清理全屏 DOM');
    assert.equal(host.main.registryFullscreenViewerState, null, '外部强制关闭清空全屏状态');
    assert.equal(exitFullscreenCalls > exitsBeforeForceClose, true, '外部强制关闭退出原生全屏');

    // D) 必改 3：非 registry（canvas-asset，id !== asset_id）全屏 ←/→ 后退回抽屉必须同步到新项
    const canvasItems = [
        sampleImage('canvas-99::ref::asset-a', 'cv-one.png', { asset_id: 'asset-a' }),
        sampleImage('canvas-99::ref::asset-b', 'cv-two.png', { asset_id: 'asset-b' }),
    ];
    await host.main.gwCall('preview', 'showDetailPreview', 'canvas-asset', canvasItems[0].id, {
        items: canvasItems,
        referenceCanvasMode: false,
    });
    await wait(20);
    assert.equal(doc.querySelector('.asset-detail-viewer-page')?.classList.contains('is-media-canvas-mode'), false, 'canvas-asset 单开默认轻量抽屉');
    doc.dispatchEvent(keyEvent('Enter', { target: doc.querySelector('.asset-detail-viewer-page') }));
    await wait(20);
    fsOverlay = doc.querySelector('[data-gw-asset-fsviewer]');
    assert.ok(fsOverlay, 'canvas-asset 按 Enter 进入全屏');
    doc.dispatchEvent(keyEvent('ArrowRight', { target: fsOverlay }));
    await wait(15);
    assert.equal(fsOverlay.querySelector('[data-gw-asset-fsviewer-name]')?.textContent, 'cv-two.png', '全屏切到 cv-two.png');
    assert.equal(host.main.detailViewerState.id, canvasItems[1].id, '必改 3：严格 stopPropagation 下 canvas-asset 全屏切图同步底层抽屉 id');
    doc.dispatchEvent(keyEvent('Escape', { target: fsOverlay }));
    assert.equal(host.main.detailViewerState.id, canvasItems[1].id, 'Esc 退回抽屉后仍保持 cv-two.png');
    host.main.closeDetailPreview(true);

    // E) closeDetailPreview 脱树还焦兜底分支（含全局 CSS 缺失环境回退）
    const detachedCard = doc.createElement('article');
    detachedCard.dataset.registryCard = items[0].id;
    detachedCard.tabIndex = 0;
    doc.body.appendChild(detachedCard);
    detachedCard.focus();
    await host.main.gwCall('preview', 'showDetailPreview', 'registry', items[0].id, { items, returnFocus: detachedCard });
    await wait(15);
    detachedCard.remove();
    assert.equal(detachedCard.isConnected, false, '移除原卡后 isConnected 变为 false');
    const freshCard = doc.createElement('article');
    freshCard.dataset.registryCard = items[0].id;
    freshCard.tabIndex = 0;
    doc.body.appendChild(freshCard);
    card.remove();
    const savedCss = globalThis.CSS;
    delete globalThis.CSS;
    try {
        host.main.closeDetailPreview(true);
    } finally {
        globalThis.CSS = savedCss;
    }
    assert.equal(doc.activeElement === freshCard, true, '原卡脱树且无 CSS.escape 时，按 returnFocusAssetId 兜底还焦至新渲染卡片');
});

test('AC1（QA D2 回归）：5 项列表单开第 4 项轻量抽屉，异步水合后位置计数保持 4 / 5，箭头切换与切入参考画布准确', async t => {
    const restoreTimers = trackTimers();
    const items = [
        sampleImage('ast_0001', 'qa_square.png'),
        sampleImage('ast_0002', 'qa_portrait.png'),
        sampleVideo('ast_0003', 'qa_clip.mp4'),
        sampleImage('ast_0004', 'qa_red_landscape.png'),
        sampleAudio('ast_0005', 'qa_tone.mp3'),
    ];
    let hydrateFetchCount = 0;
    const host = await createAssetViewHost({
        tab: 'registry',
        fetchImpl: async url => {
            const matched = items.find(it => String(url || '').includes(`/assets/${it.id}`));
            if (matched) {
                hydrateFetchCount += 1;
                return {
                    ok: true,
                    status: 200,
                    json: async () => ({
                        asset: { ...matched, size_bytes: 20480, metadata: { ...(matched.metadata || {}), width: 1280, height: 720 } },
                    }),
                };
            }
            return { ok: true, status: 200, json: async () => ({ asset: {}, versions: [], items: [], total: 0, roots: [] }) };
        },
    });
    const restoreDom = installDomShims(host.document);
    t.after(() => { host.dispose(); restoreDom(); restoreTimers(); });

    host.main.setRegistryAssets(items);
    await host.main.gwCall('preview', 'showDetailPreview', 'registry', items[3].id, { items });
    await wait(40);

    const doc = host.document;
    assert.equal(hydrateFetchCount >= 1, true, '打开轻量抽屉后真实触发异步 hydrateDetailRegistryAsset 水合');
    assert.equal(doc.querySelector('.asset-detail-viewer-page')?.classList.contains('is-media-canvas-mode'), false, '水合后仍保持轻量快速预览抽屉');
    assert.equal(doc.querySelector('[data-detail-position-label]')?.textContent?.trim(), '4 / 5', 'QA D2：水合后轻量抽屉初始位置计数必须保持 4 / 5，不得被覆写为 1 / 1');

    // 箭头切换：→ 到第 5 项，← 回第 4 项
    doc.dispatchEvent(keyEvent('ArrowRight', { target: doc.querySelector('.asset-detail-viewer-page') }));
    await wait(30);
    assert.equal(doc.querySelector('[data-detail-position-label]')?.textContent?.trim(), '5 / 5', '按 ArrowRight 切到第 5 项显示 5 / 5');
    doc.dispatchEvent(keyEvent('ArrowLeft', { target: doc.querySelector('.asset-detail-viewer-page') }));
    await wait(30);
    assert.equal(doc.querySelector('[data-detail-position-label]')?.textContent?.trim(), '4 / 5', '按 ArrowLeft 切回第 4 项显示 4 / 5');

    // 显式切入参考画布后，水合走画布同步分支并显示画布项数 1 / 1
    const enterCanvasBtn = doc.querySelector('[data-detail-enter-reference-canvas]');
    assert.ok(enterCanvasBtn, '轻量抽屉顶栏含进入参考画布按钮');
    doc.dispatchEvent(clickEvent(enterCanvasBtn));
    await wait(25);
    assert.equal(doc.querySelector('.asset-detail-viewer-page')?.classList.contains('is-media-canvas-mode'), true, '点击按钮后进入参考画布模式');
    assert.ok(doc.querySelector('.asset-detail-media-canvas-toolbar'), '参考画布模式展示画布工具栏');

    // 关闭后再次单开第 4 项，异步水合后仍保持轻量态 4 / 5
    host.main.closeDetailPreview(true);
    await host.main.gwCall('preview', 'showDetailPreview', 'registry', items[3].id, { items });
    await wait(40);
    assert.equal(doc.querySelector('.asset-detail-viewer-page')?.classList.contains('is-media-canvas-mode'), false, '重开后恢复轻量抽屉');
    assert.equal(doc.querySelector('[data-detail-position-label]')?.textContent?.trim(), '4 / 5', '重开异步水合后位置计数仍保持 4 / 5');
});
