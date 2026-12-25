import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createAssetViewHost } from './qin-602-asset-view-harness.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const ASSETS_HTML = fs.readFileSync(path.join(ROOT, 'web/pages/assets.html'), 'utf8');
const INDEX_HTML = fs.readFileSync(path.join(ROOT, 'web/pages/index.html'), 'utf8');
const ASSET_CSS = fs.readFileSync(path.join(ROOT, 'web/css/pages/asset-manager.css'), 'utf8');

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

function keyEvent(key, { code = '', target = null, ctrlKey = false, metaKey = false, shiftKey = false, altKey = false } = {}) {
    return {
        type: 'keydown',
        key,
        code: code || (key === ' ' ? 'Space' : key),
        target,
        ctrlKey,
        metaKey,
        shiftKey,
        altKey,
        repeat: false,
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
        preventDefault() {},
        stopPropagation() {},
    };
}

function installDomShims(doc) {
    const proto = Object.getPrototypeOf(doc.body);
    const origAppend = proto.append;
    const origReplaceWith = proto.replaceWith;
    const origQuery = proto.querySelector;
    const origQueryAll = proto.querySelectorAll;
    const origFocus = proto.focus;
    const origImage = globalThis.Image;
    globalThis.Image = class TestImage {
        set src(value) { this._src = String(value); }
        get src() { return this._src || ''; }
    };
    proto.focus = function () { doc.activeElement = this; };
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
        proto.querySelector = origQuery;
        proto.querySelectorAll = origQueryAll;
        if (origFocus) proto.focus = origFocus; else delete proto.focus;
        if (origImage === undefined) delete globalThis.Image; else globalThis.Image = origImage;
        if (origAppend) proto.append = origAppend; else delete proto.append;
        if (origReplaceWith) proto.replaceWith = origReplaceWith; else delete proto.replaceWith;
        if (origHTMLElement) Object.defineProperty(globalThis, 'HTMLElement', origHTMLElement); else delete globalThis.HTMLElement;
        if (origCSS) Object.defineProperty(globalThis, 'CSS', origCSS); else delete globalThis.CSS;
    };
}

function sampleImage(id, name = `${id}.png`) {
    return {
        id,
        asset_id: id,
        name,
        kind: 'image',
        mime_type: 'image/png',
        url: `/media/${name}`,
        media_url: `/media/${name}`,
        metadata: { width: 1920, height: 1080 },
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

test('AC2：assets.html 与 index.html 嵌入式 iframe 具备 fullscreen 权限且双主题 active 外框清晰', () => {
    const assetsIframe = ASSETS_HTML.match(/<iframe[^>]*id="assetVaultFrame"[^>]*>/);
    assert.ok(assetsIframe, 'assets.html 包含 #assetVaultFrame iframe');
    assert.match(assetsIframe[0], /\ballow="[^"]*fullscreen[^"]*"/, 'assets.html iframe 含 allow="fullscreen"');
    assert.match(assetsIframe[0], /\ballowfullscreen\b/, 'assets.html iframe 含 allowfullscreen');

    const indexIframe = INDEX_HTML.match(/<iframe[^>]*class="directory-settings-frame[^"]*"[^>]*>/);
    assert.ok(indexIframe, 'index.html 包含 .directory-settings-frame iframe');
    assert.match(indexIframe[0], /\ballow="[^"]*fullscreen[^"]*"/, 'index.html iframe 含 allow="fullscreen"');
    assert.match(indexIframe[0], /\ballowfullscreen\b/, 'index.html iframe 含 allowfullscreen');

    assert.match(ASSET_CSS, /\.asset-card\.active\s*\{[^}]*box-shadow:0 0 0 2px/, '亮主题 .asset-card.active 具备 2px 高辨识轮廓');
    assert.match(ASSET_CSS, /body\.theme-dark \.asset-card\.active\s*\{[^}]*box-shadow:0 0 0 2px/, '暗主题 .asset-card.active 具备 2px 高辨识轮廓');
});

test('AC1：单开图片/视频默认进入轻量快速预览抽屉，轻量态屏蔽画布快捷键，点击按钮原地展开参考画布', async t => {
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
    assert.ok(doc.querySelector('[data-detail-enter-fullscreen]'), '顶栏保留全屏按钮');
    const enterCanvasBtn = doc.querySelector('[data-detail-enter-reference-canvas]');
    assert.ok(enterCanvasBtn, '顶栏提供显眼的「在参考画布中编排」二级入口按钮');
    assert.match(enterCanvasBtn.textContent, /在参考画布中编排/);
    const inspector = doc.querySelector('[data-detail-inspector]');
    assert.ok(inspector && !inspector.classList.contains('is-collapsed'), '右侧简洁元数据面板默认展开可见');

    // 轻量抽屉下按 Ctrl+A / Ctrl+G / Ctrl+Z / Delete 不得误触发参考画布编排操作
    const statusBefore = String(host.main.currentStatusText || '');
    const canvasCountBefore = host.main.detailViewerState.mediaCanvasItems.length;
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
    assert.equal(String(host.main.currentStatusText || ''), statusBefore, '轻量抽屉按 Ctrl+A 不触发画布全选提示');

    // 点击「在参考画布中编排」后原地升级为参考画布模式
    doc.dispatchEvent(clickEvent(enterCanvasBtn));
    await wait(25);
    assert.equal(doc.querySelector('.asset-detail-viewer-page')?.classList.contains('is-media-canvas-mode'), true, '点击后进入 is-media-canvas-mode');
    assert.ok(doc.querySelector('.asset-detail-media-canvas-toolbar'), '展开参考画布编排工具栏');
    assert.ok(doc.querySelector('[data-detail-media-canvas-viewport]'), '挂载参考画布视口');
});

test('AC2：Enter/Esc 全屏键盘层级栈连续 10 轮无失灵、拒绝真全屏降级沉浸标识、全屏切图同步不抢焦', async t => {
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

    // 构造主网格素材卡节点以验证 Space 打开与 Esc 关闭后焦点精准返还
    const card = doc.createElement('article');
    card.dataset.registryCard = items[0].id;
    card.tabIndex = 0;
    doc.body.appendChild(card);

    // 模拟浏览器策略拒绝 requestFullscreen（验证降级沉浸层与清晰视觉标识）
    const proto = Object.getPrototypeOf(doc.body);
    const origRequestFullscreen = proto.requestFullscreen;
    proto.requestFullscreen = () => Promise.reject(new Error('Fullscreen denied by iframe policy'));
    t.after(() => {
        if (origRequestFullscreen) proto.requestFullscreen = origRequestFullscreen;
        else delete proto.requestFullscreen;
    });

    for (let round = 1; round <= 10; round += 1) {
        card.focus();
        assert.equal(doc.activeElement, card, `第 ${round} 轮：初始焦点在原素材卡`);

        // 1) Space 打开轻量快速预览抽屉
        const spaceOpen = keyEvent(' ', { code: 'Space', target: card });
        doc.dispatchEvent(spaceOpen);
        await wait(20);
        assert.equal(host.main.detailViewerState.open, true, `第 ${round} 轮：Space 打开详情抽屉`);
        assert.equal(doc.querySelector('.asset-detail-viewer-page')?.classList.contains('is-media-canvas-mode'), false, `第 ${round} 轮：默认轻量抽屉`);

        // 2) ArrowRight -> ArrowLeft 切图保持轻量抽屉
        const drawerPage = doc.querySelector('.asset-detail-viewer-page');
        doc.dispatchEvent(keyEvent('ArrowRight', { target: drawerPage }));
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
        assert.equal(doc.activeElement, fsOverlay, `第 ${round} 轮：同步切图不抢走全屏焦点`);

        // 4) 第一次 Esc 仅退出全屏，详情抽屉保持打开
        doc.dispatchEvent(keyEvent('Escape', { target: fsOverlay }));
        await wait(15);
        assert.equal(doc.querySelector('[data-gw-asset-fsviewer]'), null, `第 ${round} 轮：第一次 Esc 关闭全屏层`);
        assert.equal(host.main.detailViewerState.open, true, `第 ${round} 轮：第一次 Esc 后详情抽屉保持打开`);

        // 等待超过同帧防穿透保护窗口（120ms），确保第二次显式 Esc 正常关闭抽屉
        await wait(135);

        // 5) 第二次 Esc 关闭详情抽屉并把焦点返还原素材卡
        doc.dispatchEvent(keyEvent('Escape', { target: doc.querySelector('.asset-detail-viewer-page') }));
        await wait(15);
        assert.equal(host.main.detailViewerState.open, false, `第 ${round} 轮：第二次 Esc 一次关闭详情抽屉`);
        assert.equal(doc.activeElement, card, `第 ${round} 轮：关闭详情后焦点返还给原素材卡`);
    }
});

test('AC2 补充：原生 fullscreenchange 退出同帧残留 Esc 不误关抽屉，且全屏 E 保留原抽屉上下文', async t => {
    const restoreTimers = trackTimers();
    const host = await createAssetViewHost({
        tab: 'registry',
        fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ asset: {}, versions: [], items: [], total: 0, roots: [] }) }),
    });
    const restoreDom = installDomShims(host.document);
    t.after(() => { host.dispose(); restoreDom(); restoreTimers(); });

    const doc = host.document;
    const items = [sampleImage('qin794-native-1', 'n1.png'), sampleImage('qin794-native-2', 'n2.png')];
    host.main.setRegistryAssets(items);

    const card = doc.createElement('article');
    card.dataset.registryCard = items[0].id;
    card.tabIndex = 0;
    doc.body.appendChild(card);
    card.focus();

    const proto = Object.getPrototypeOf(doc.body);
    const origRequestFullscreen = proto.requestFullscreen;
    proto.requestFullscreen = function () {
        doc.fullscreenElement = this;
        return Promise.resolve();
    };
    t.after(() => {
        doc.fullscreenElement = null;
        if (origRequestFullscreen) proto.requestFullscreen = origRequestFullscreen;
        else delete proto.requestFullscreen;
    });

    await host.main.gwCall('preview', 'showDetailPreview', 'registry', items[0].id, { items, returnFocus: card });
    await wait(20);
    doc.dispatchEvent(keyEvent('Enter', { target: doc.querySelector('.asset-detail-viewer-page') }));
    await wait(20);

    const fsOverlay = doc.querySelector('[data-gw-asset-fsviewer]');
    assert.ok(fsOverlay);
    assert.equal(fsOverlay.dataset.gwAssetFsviewerMode, 'native', '真全屏成功时标记 native');

    // 模拟浏览器原生退出全屏（fullscreenchange）后同帧残留一次 Escape keydown
    doc.fullscreenElement = null;
    doc.dispatchEvent({ type: 'fullscreenchange', target: doc });
    doc.dispatchEvent(keyEvent('Escape', { target: doc.querySelector('.asset-detail-viewer-page') }));
    await wait(15);
    assert.equal(doc.querySelector('[data-gw-asset-fsviewer]'), null, 'fullscreenchange 卸载全屏层');
    assert.equal(host.main.detailViewerState.open, true, '同帧防穿透保护确保详情抽屉不被误关');
    assert.equal(host.main.detailViewerState.items.length, 2, '原抽屉 items 列表完好保留');
    assert.equal(host.main.detailViewerState.returnFocus, card, '原抽屉 returnFocus 完好保留');
});
