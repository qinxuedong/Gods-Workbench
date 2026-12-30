import { readCssAggregate } from './css-aggregate.mjs';
/** QIN-589 / QIN-686：Coverflow 全屏主查看器与嵌入式模式回归。 */
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {createContext, runInContext} from 'node:vm';

const COVERFLOW = readFileSync(new URL('../../web/js/modules/asset-manager/coverflow.js', import.meta.url), 'utf8');
const COVERFLOW_CSS = readFileSync(new URL('../../web/css/pages/asset-manager-coverflow.css', import.meta.url), 'utf8');
const VAULT_CSS = readCssAggregate(new URL('../../web/css/pages/asset-vault.css', import.meta.url));
const MANIFEST = readFileSync(new URL('./node-files.txt', import.meta.url), 'utf8');

function readStringConstant(source, name) {
    const match = source.match(new RegExp(`const ${name} = '([^']+)'`));
    assert.ok(match, `源码缺少常量声明：${name}`);
    return match[1];
}

function functionSource(source, name) {
    let start = source.indexOf(`function ${name}(`);
    if (start < 0) start = source.indexOf(`async function ${name}(`);
    assert.ok(start >= 0, `缺少函数：${name}`);
    const open = source.indexOf('{', source.indexOf(')', start));
    let depth = 0;
    for (let index = open; index < source.length; index += 1) {
        if (source[index] === '{') depth += 1;
        else if (source[index] === '}') {
            depth -= 1;
            if (depth === 0) return source.slice(start, index + 1);
        }
    }
    assert.fail(`函数未闭合：${name}`);
}

/** 最小 DOM 桩：足以执行 coverflow.js 全模块的真实打开 / 关闭路径。 */
class FakeElement {
    constructor(tag, ownerDocument = null) {
        this.tagName = String(tag || 'div').toLowerCase();
        this.ownerDocument = ownerDocument;
        this.className = '';
        this.children = [];
        this.parentNode = null;
        this.dataset = {};
        this.attributes = {};
        this.style = {setProperty(key, value) { this[key] = value; }, removeProperty(key) { delete this[key]; }};
        this.vars = this.style;
        this.clientWidth = 0;
        this.clientHeight = 0;
        this.offsetWidth = 880;
        this.isConnected = false;
        this.nodeType = 1;
        this.__listeners = new Map();
        this.focusCalls = 0;
        this.removed = false;
        this.initClassList();
    }
    append(...nodes) {
        for (const node of nodes) {
            if (node && node.parentNode) node.parentNode.children = node.parentNode.children.filter(c => c !== node);
            node.parentNode = this;
            node.isConnected = true;
            this.children.push(node);
        }
    }
    replaceChildren(...nodes) {
        for (const child of this.children) { child.parentNode = null; child.isConnected = false; }
        this.children = [];
        this.append(...nodes);
    }
    remove() {
        this.removed = true;
        this.isConnected = false;
        if (this.parentNode) this.parentNode.children = this.parentNode.children.filter(c => c !== this);
        this.parentNode = null;
    }
    setAttribute(name, value) {
        this.attributes[name] = String(value);
        if (name === 'class') this.className = String(value);
    }
    getAttribute(name) { return this.attributes[name]; }
    removeAttribute(name) { delete this.attributes[name]; }
    addEventListener(type, fn) { this.__listeners.set(type, [...(this.__listeners.get(type) ?? []), fn]); }
    removeEventListener(type, fn) { this.__listeners.set(type, (this.__listeners.get(type) ?? []).filter(f => f !== fn)); }
    dispatchEvent(event) {
        for (const fn of this.__listeners.get(event.type) ?? []) fn(event);
        return true;
    }
    initClassList() {
        this.classList = {
            add: c => { if (!this.className.includes(c)) this.className = `${this.className} ${c}`.trim(); },
            remove: c => { this.className = this.className.split(/\s+/).filter(x => x && x !== c).join(' '); },
            contains: c => this.className.split(/\s+/).includes(c),
            toggle: (c, force) => {
                const active = force === undefined ? !this.className.split(/\s+/).includes(c) : Boolean(force);
                if (active) this.classList.add(c); else this.classList.remove(c);
                return active;
            },
        };
    }
    createElement(tag) { return new FakeElement(tag, this.ownerDocument || this); }
    createElementNS(_namespace, tag) { return this.createElement(tag); }
    getBoundingClientRect() {
        return {left: 0, top: 0, right: this.clientWidth, bottom: this.clientHeight, width: this.clientWidth, height: this.clientHeight};
    }
    getContext() { return {drawImage() {}, getImageData() { return {data: [255, 0, 0, 255]}; }}; }
    querySelector(selector) {
        for (const child of this.children) {
            if (matchesSimple(child, selector)) return child;
            const deep = child.querySelector?.(selector);
            if (deep) return deep;
        }
        return null;
    }
    querySelectorAll(selector) {
        const found = [];
        for (const child of this.children) {
            if (matchesSimple(child, selector)) found.push(child);
            found.push(...(child.querySelectorAll?.(selector) ?? []));
        }
        return found;
    }
    closest(selector) { return matchesSimple(this, selector) ? this : (this.parentNode?.closest?.(selector) ?? null); }
    focus() {
        this.focusCalls += 1;
        if (this.ownerDocument) this.ownerDocument.activeElement = this;
    }
    contains() { return false; }
    get childElementCount() { return this.children.length; }
}

function matchesSimple(node, selector) {
    if (!node || node.nodeType === undefined) return false;
    return selector.split(',').map(part => part.trim()).some(part => {
        const dataAttribute = part.match(/^\[data-([a-z0-9-]+)\]$/i);
        if (dataAttribute) {
            const key = dataAttribute[1].replace(/-([a-z])/g, (_, letter) => letter.toUpperCase());
            return Object.hasOwn(node.dataset || {}, key);
        }
        return part.split('.').filter(Boolean).every(cls => node.className.split(/\s+/).includes(cls));
    });
}

/** 构造可执行 coverflow.js 全模块的 vm 环境（最小浏览器桩）。 */
function createCoverflowRuntime({stageW = 1890, stageH = 958, trackW = 1718, trackH = 918, zeroSize = false} = {}) {
    const document = new FakeElement('document');
    document.nodeType = 9;
    document.ownerDocument = document;
    document.activeElement = null;
    const body = document.createElement('body');
    document.body = body;
    body.isConnected = true;
    const events = new Map();
    const listeners = new Map();
    const observers = [];
    const autoplayTimers = new Map();
    const clipboardWrites = [];
    const scheduleTimeout = (fn, delay, ...args) => {
        const id = setTimeout(() => {
            autoplayTimers.delete(id);
            fn(...args);
        }, delay);
        if (delay === 5000) autoplayTimers.set(id, {id, fn});
        return id;
    };
    const cancelTimeout = id => {
        autoplayTimers.delete(id);
        clearTimeout(id);
    };
    const window = {
        addEventListener(type, fn) { events.set(type, [...(events.get(type) ?? []), fn]); },
        removeEventListener(type, fn) { events.set(type, (events.get(type) ?? []).filter(f => f !== fn)); },
        dispatchEvent(event) {
            for (const fn of events.get(event.type) ?? []) fn(event);
            return true;
        },
        location: {href: 'http://127.0.0.1:2077/'},
        FloatingDismissal: null,
    };
    document.addEventListener = (type, fn) => { listeners.set(type, [...(listeners.get(type) ?? []), fn]); };
    document.removeEventListener = (type, fn) => { listeners.set(type, (listeners.get(type) ?? []).filter(f => f !== fn)); };
    document.dispatchEvent = event => {
        for (const fn of listeners.get(event.type) ?? []) fn(event);
        return true;
    };
    class CustomEvent {
        constructor(type, opts) { this.type = type; this.detail = opts?.detail; }
    }
    class ResizeObserverStub {
        constructor(cb) { this.cb = cb; observers.push(this); }
        observe(element) {
            if (zeroSize) return;
            element.clientWidth = stageW;
            element.clientHeight = stageH;
            if (this.cb) this.cb();
        }
        disconnect() {}
    }
    const context = createContext({
        window,
        document,
        navigator: {clipboard: {writeText: async value => clipboardWrites.push(value)}},
        Element: FakeElement,
        CustomEvent,
        ResizeObserver: ResizeObserverStub,
        requestAnimationFrame: fn => setTimeout(fn, 0),
        performance,
        URL,
        console,
        setTimeout: scheduleTimeout,
        clearTimeout: cancelTimeout,
    });
    runInContext(COVERFLOW, context);
    const fireNextAutoplay = async () => {
        const timer = autoplayTimers.values().next().value;
        if (!timer) return false;
        clearTimeout(timer.id);
        autoplayTimers.delete(timer.id);
        await timer.fn();
        return true;
    };
    return {context, document, body, window, listeners, observers, autoplayTimers, clipboardWrites, fireNextAutoplay, CustomEvent: context.CustomEvent};
}

/** 打开全屏 Coverflow（走真实模块 openFullscreen 路径）。 */
function openFullscreenInRuntime(runtime, extra = {}) {
    const payload = {
        mode: 'fullscreen',
        assets: Array.from({length: 7}, (_, i) => ({
            id: `asset-${i + 1}`,
            name: `素材 ${i + 1}`,
            mediaSrc: `/media/asset-${i + 1}.png`,
        })),
        currentAssetId: 'asset-1',
        ...extra,
    };
    runtime.window.dispatchEvent(new runtime.CustomEvent('gw:asset-coverflow-open', {detail: payload}));
}

const tick = () => new Promise(resolve => setTimeout(resolve, 0));

test('全屏新布局：移除 3D 侧卡并保留当前媒体与底部胶片条', () => {
    assert.doesNotMatch(COVERFLOW_CSS, /perspective|rotateY|preserve-3d/);
    assert.match(COVERFLOW_CSS, /\.gw-coverflow-stage\s*\{[^}]*min-height:\s*0/);
    assert.match(COVERFLOW_CSS, /\.gw-coverflow-canvas\s*\{[^}]*background-image:\s*linear-gradient/);
    assert.match(COVERFLOW_CSS, /\.gw-coverflow-filmstrip\s*\{[^}]*width:\s*100%/);
    assert.match(COVERFLOW_CSS, /\.gw-coverflow-filmstrip\s*\{[^}]*mask-image:\s*linear-gradient/);
    assert.match(COVERFLOW_CSS, /\.gw-coverflow-filmstrip-row\s*\{[^}]*grid-template-columns:/);
    assert.match(COVERFLOW_CSS, /\.gw-coverflow-overlay\s*\{[^}]*place-items:\s*stretch;\s*padding:\s*10px/);
    assert.match(COVERFLOW_CSS, /\.gw-coverflow--fullscreen\s*\{[^}]*width:\s*100%;\s*height:\s*100%/);
    assert.match(COVERFLOW_CSS, /\.gw-coverflow--fullscreen\s*\{[^}]*border-radius:\s*18px/);
    assert.match(COVERFLOW_CSS, /\.gw-coverflow--fullscreen \.gw-coverflow-close\s*\{[^}]*width:\s*30px;[^}]*border:\s*0/);
    assert.match(COVERFLOW_CSS, /\.gw-coverflow-metadata\s*\{[^}]*justify-content:\s*flex-end/);
    assert.doesNotMatch(COVERFLOW_CSS, /\.gw-coverflow-filmstrip-label/);
    assert.match(COVERFLOW, /function renderSlides\(view/);
});

test('舞台固定深色、棋盘格背景与透明媒体画布', () => {
    assert.doesNotMatch(COVERFLOW_CSS, /mix-blend-mode:\s*screen|gw-coverflow-backdrop|gw-coverflow-veil/);
    assert.match(COVERFLOW_CSS, /\.gw-coverflow--fullscreen\s*\{[^}]*background:\s*#090b0e/);
    assert.match(COVERFLOW_CSS, /\.gw-coverflow-overlay\s*\{[^}]*background:\s*#030405/);
    assert.match(COVERFLOW_CSS, /\.gw-coverflow--fullscreen \.gw-coverflow-header\s*\{[^}]*background:\s*#07090b/);
    assert.match(COVERFLOW_CSS, /\.gw-coverflow-canvas\s*\{[^}]*background-image:\s*linear-gradient/);
    assert.match(COVERFLOW_CSS, /\.gw-coverflow-media\s*\{[^}]*object-fit:\s*contain/);
    assert.match(COVERFLOW_CSS, /\.gw-coverflow-media\s*\{[^}]*max-width:\s*100%;\s*max-height:\s*100%/);
    assert.doesNotMatch(COVERFLOW_CSS, /backdrop-filter:\s*blur/);
});

test('按钮焦点静默：归还焦点但不再常亮，Tab 焦点框保留；连续登记不累积监听', () => {
    const closeSource = functionSource(COVERFLOW, 'closeFullscreen');
    assert.match(closeSource, /markTriggerFocusQuiet\(trigger\)/);
    assert.match(closeSource, /document\.activeElement === trigger/);
    assert.match(VAULT_CSS, /registry-coverflow-open\[data-gw-coverflow-focus-quiet\][^}]*outline:\s*none/);
    assert.match(VAULT_CSS, /registry-coverflow-open\[data-gw-coverflow-focus-quiet\][^}]*border-color:\s*var\(--vault-line\)/);
    assert.match(VAULT_CSS, /:is\(button,input,select\):focus-visible \{ outline: 2px solid var\(--vault-accent\)/);
    // 静默态不覆写文字色——与相邻普通按钮常态完全一致
    const quietStart = VAULT_CSS.indexOf('registry-coverflow-open[data-gw-coverflow-focus-quiet]');
    const quietRule = VAULT_CSS.slice(quietStart, VAULT_CSS.indexOf('}', quietStart) + 1);
    assert.ok(quietRule, '缺少静默态规则');
    assert.doesNotMatch(quietRule, /^\s+color:/m);
    const listeners = {};
    const fakeDocument = {
        addEventListener(type, fn) { (listeners[type] ||= []).push(fn); },
        removeEventListener(type, fn) { listeners[type] = (listeners[type] ?? []).filter(f => f !== fn); },
    };
    const quietValue = readStringConstant(COVERFLOW, 'FOCUS_QUIET_ATTR');
    const quietState = {revert: null};
    const sandbox = new Function('document', 'FOCUS_QUIET_ATTR', 'quietFocusState', `
        ${functionSource(COVERFLOW, 'clearFocusQuiet')}
        ${functionSource(COVERFLOW, 'markTriggerFocusQuiet')}
        const isElement = value => Boolean(value);
        return {markTriggerFocusQuiet, clearFocusQuiet};
    `)(fakeDocument, quietValue, quietState);
    const calls = [];
    const trigger = {
        isConnected: true,
        setAttribute(name) { calls.push(['set', name]); },
        removeAttribute(name) { calls.push(['remove', name]); },
    };
    sandbox.markTriggerFocusQuiet(trigger);
    assert.deepEqual(calls, [['set', 'data-gw-coverflow-focus-quiet']]);
    assert.equal(listeners.keydown.length, 1);
    assert.equal(listeners.pointerdown.length, 1);
    listeners.keydown[0]();
    assert.deepEqual(calls, [['set', 'data-gw-coverflow-focus-quiet'], ['remove', 'data-gw-coverflow-focus-quiet']]);
    assert.equal(listeners.keydown.length, 0, 'revert 后文档级监听已移除');
    listeners.pointerdown[0]?.();
    assert.equal(calls.length, 2, '静默标记只移除一次');
    // 连续登记 3 次且无真实键鼠交互：旧监听必须先被清理，不得累积。
    for (let index = 0; index < 3; index += 1) {
        sandbox.markTriggerFocusQuiet(trigger);
        assert.equal(listeners.keydown.length, 1, `第 ${index + 1} 次登记后 keydown 监听应为 1`);
        assert.equal(listeners.pointerdown.length, 1, `第 ${index + 1} 次登记后 pointerdown 监听应为 1`);
    }
    sandbox.clearFocusQuiet();
    assert.equal(listeners.keydown.length, 0);
    assert.equal(listeners.pointerdown.length, 0);
});

test('真实模块：只挂载当前媒体，胶片条、计数与缺失元数据正确', async () => {
    const runtime = createCoverflowRuntime();
    openFullscreenInRuntime(runtime);
    await tick();
    const overlay = runtime.document.body.children.find(node => node.className.includes('gw-coverflow-overlay'));
    assert.ok(overlay, '全屏 overlay 未挂载');
    const surface = overlay.children[0];
    const track = surface.querySelector('.gw-coverflow-track');
    const strip = surface.querySelector('.gw-coverflow-filmstrip');
    assert.equal(track.children.filter(node => node.className.includes('gw-coverflow-slide')).length, 1,
        '中央查看器只保留当前媒体');
    assert.equal(strip.children.length, 7, '胶片条按窗口半径显示邻近素材');
    assert.ok(strip.children.find(node => node.className.includes('is-current')), '当前胶片项应有选中态');
    assert.equal(surface.querySelector('.gw-coverflow-count').textContent, '1 / 7');
    assert.ok(surface.querySelector('.gw-coverflow-tools'), '全屏检查工具应存在');
    const bottom = surface.querySelector('.gw-coverflow-bottom');
    assert.equal(bottom.children[0].className, 'gw-coverflow-tools', '检查工具放在主画布下方');
    assert.equal(bottom.children[1].className, 'gw-coverflow-filmstrip-row', '胶片导航位于工具栏下方');
    const currentName = surface.querySelector('.gw-coverflow-current-name');
    assert.equal(currentName.textContent, '素材 1', '当前素材名称只出现在顶栏品牌旁');
    assert.equal(surface.querySelector('.gw-coverflow-caption'), null, '不在预览底部重复显示素材名');
    assert.equal(surface.querySelector('.gw-coverflow-filmstrip-label'), null, '胶片缩略图不附素材名称');
    assert.equal(strip.children[0].children.length, 1, '胶片项仅渲染缩略图，不含文字覆盖层');
    assert.equal(strip.children[0].getAttribute('title') ?? null, null, '胶片项不弹出可见名称提示');
    const headerMain = surface.querySelector('.gw-coverflow-header-main');
    assert.equal(headerMain.children[1], surface.querySelector('.gw-coverflow-metadata'), '元数据紧邻关闭操作并靠右排列');
    assert.equal(headerMain.children[2], surface.querySelector('.gw-coverflow-header-actions'));
    const fields = surface.querySelector('.gw-coverflow-metadata').children.map(node => node.children[1].textContent);
    assert.deepEqual(fields, ['asset-1', '-', '-', '-'], '缺失元数据必须显示短横线');
    assert.ok(surface.querySelector('.gw-coverflow-canvas'), '当前媒体应位于中央画布');
    await assert.doesNotReject(async () => {
        runtime.window.dispatchEvent(new runtime.CustomEvent('gw:asset-coverflow-close', {detail: {mode: 'fullscreen'}}));
        await tick();
    });
    assert.ok(overlay.removed, '关闭后 overlay 已移除');
    assert.ok(!runtime.document.body.style.overflow, 'body 滚动锁已恢复');
});

test('全屏查看工具：缩放、通道、取样及交互暂停自动浏览', async () => {
    const runtime = createCoverflowRuntime();
    openFullscreenInRuntime(runtime);
    await tick();
    const surface = runtime.document.body.querySelector('.gw-coverflow');
    const canvas = surface.querySelector('.gw-coverflow-canvas');
    canvas.clientWidth = 1000;
    canvas.clientHeight = 600;
    const media = surface.querySelector('.gw-coverflow-media');
    media.naturalWidth = 400;
    media.naturalHeight = 200;
    media.dispatchEvent({type: 'load'});
    assert.equal(media.style['--gw-coverflow-zoom'], '1', 'FIT 模式使用 contain 适配比例');
    assert.equal(media.style.width, '1000px', 'FIT 应真实放大图片元素到舞台适配宽度');
    assert.equal(media.style.height, '500px', 'FIT 保持图片原比例，不只更新缩放读数');
    assert.equal(surface.querySelector('.gw-coverflow-zoom-value').textContent, '250%', 'FIT 百分比对应舞台与图片的适配比例');
    const zoom200 = surface.querySelectorAll('[data-gw-coverflow-action]').find(node => node.dataset.gwCoverflowAction === 'zoom-200');
    surface.dispatchEvent({type: 'click', target: zoom200});
    assert.equal(media.style['--gw-coverflow-zoom'], '0.8', '200% 相对 FIT 比例更新渲染变换');
    assert.equal(zoom200.classList.contains('is-active'), true, '当前缩放档位有选中态');
    for (const [action, expectedZoom] of [['zoom-100', '0.4'], ['zoom-400', '1.6'], ['zoom-fit', '1']]) {
        const button = surface.querySelectorAll('[data-gw-coverflow-action]').find(node => node.dataset.gwCoverflowAction === action);
        surface.dispatchEvent({type: 'click', target: button});
        assert.equal(media.style['--gw-coverflow-zoom'], expectedZoom, `${action} 更新查看缩放`);
    }
    const slider = surface.querySelector('[data-gw-coverflow-zoom-range]');
    slider.value = '300';
    slider.dispatchEvent({type: 'input'});
    assert.equal(media.style['--gw-coverflow-zoom'], '1.2', '滑杆只更新当前渲染缩放');
    const filterMatrix = surface.querySelector('.gw-coverflow-filter-defs').children[0].children[0];
    for (const [value, expected] of [
        ['rgb', '1 0 0 0 0'], ['r', '1 0 0 0 0 1 0'], ['g', '0 1 0 0 0'],
        ['b', '0 0 1 0 0'], ['alpha', '0 0 0 1 0'], ['luma', '0.2126 0.7152 0.0722'],
    ]) {
        const channel = surface.querySelectorAll('[data-gw-coverflow-channel]')
            .find(node => node.dataset.gwCoverflowChannel === value);
        surface.dispatchEvent({type: 'click', target: channel});
        assert.ok(filterMatrix.getAttribute('values').includes(expected), `${value} 通道滤镜写入预览`);
        if (value === 'alpha') assert.equal(filterMatrix.getAttribute('values').trim().split(/\s+/).length, 20, 'ALPHA 使用完整且合法的 4×5 矩阵');
    }
    const sampleButton = surface.querySelectorAll('[data-gw-coverflow-action]').find(node => node.dataset.gwCoverflowAction === 'sample');
    surface.dispatchEvent({type: 'click', target: sampleButton});
    const stage = surface.querySelector('.gw-coverflow-stage');
    assert.equal(stage.classList.contains('is-sampling'), true, '吸管模式在舞台显示取样指针状态');
    stage.dispatchEvent({type: 'pointermove', target: canvas, clientX: 500, clientY: 300});
    assert.equal(surface.querySelector('.gw-coverflow-sample-coordinates').textContent, 'X: 200  |  Y: 100');
    assert.match(surface.querySelector('.gw-coverflow-sample-readout').textContent, /LUMA: #/);
    stage.dispatchEvent({type: 'click', target: canvas, clientX: 500, clientY: 300, stopPropagation() {}});
    assert.equal(stage.classList.contains('is-sampling'), false, '点击媒体后退出吸管模式');
    assert.equal(surface.querySelector('.gw-coverflow-sample-history').children.length, 1, '点击媒体后新增色样');
    stage.dispatchEvent({type: 'pointerleave'});
    assert.match(surface.querySelector('.gw-coverflow-sample-readout').textContent, /LUMA: #/, '提交的取样值不会因移出舞台清空');
    const autoplay = surface.querySelector('.gw-coverflow-autoplay');
    surface.dispatchEvent({type: 'click', target: autoplay});
    assert.equal(autoplay.getAttribute('aria-pressed'), 'true');
    assert.equal(runtime.autoplayTimers.size, 1, '自动浏览按 5 秒节拍调度');
    assert.equal(await runtime.fireNextAutoplay(), true, '自动浏览计时到期后推进胶片条');
    assert.equal(surface.querySelector('.gw-coverflow-count').textContent, '2 / 7');
    assert.equal(surface.querySelector('.gw-coverflow-current-name').textContent, '素材 2', '切换素材后顶栏名称同步');
    assert.equal(runtime.autoplayTimers.size, 1, '自动推进后继续按 5 秒节拍调度');
    surface.dispatchEvent({type: 'pointerdown', target: canvas, button: 0});
    assert.equal(autoplay.getAttribute('aria-pressed'), 'false', '任意查看交互都暂停自动浏览');
    assert.equal(runtime.autoplayTimers.size, 0, '交互后应清除自动浏览计时器');
    surface.dispatchEvent({type: 'click', target: autoplay});
    assert.equal(runtime.autoplayTimers.size, 1);
    runtime.window.dispatchEvent(new runtime.CustomEvent('gw:asset-coverflow-close', {detail: {mode: 'fullscreen'}}));
    assert.equal(runtime.autoplayTimers.size, 0, '关闭时应清除自动浏览计时器');
    await tick();
});

test('吸管色样仅保存在全屏会话内，支持展开、查看、复制与切素材保留', async () => {
    const runtime = createCoverflowRuntime();
    openFullscreenInRuntime(runtime);
    await tick();
    let surface = runtime.document.body.querySelector('.gw-coverflow');
    const canvas = surface.querySelector('.gw-coverflow-canvas');
    canvas.clientWidth = 1000;
    canvas.clientHeight = 600;
    const media = surface.querySelector('.gw-coverflow-media');
    media.naturalWidth = 400;
    media.naturalHeight = 200;
    media.dispatchEvent({type: 'load'});
    const stage = surface.querySelector('.gw-coverflow-stage');
    const sampleButton = surface.querySelectorAll('[data-gw-coverflow-action]').find(node => node.dataset.gwCoverflowAction === 'sample');
    for (let index = 0; index < 7; index += 1) {
        surface.dispatchEvent({type: 'click', target: sampleButton});
        stage.dispatchEvent({type: 'click', target: canvas, clientX: 500, clientY: 300, stopPropagation() {}});
    }
    const history = surface.querySelector('.gw-coverflow-sample-history');
    assert.equal(history.children.length, 5, '折叠时最多显示最近 5 个色样');
    const toggle = surface.querySelectorAll('[data-gw-coverflow-action]').find(node => node.dataset.gwCoverflowAction === 'fold-samples');
    assert.equal(toggle.hidden, false, '超过 5 项时显示展开入口');
    surface.dispatchEvent({type: 'click', target: toggle});
    assert.equal(history.children.length, 7, '展开后全部色样可访问');
    const latestSwatch = history.children.at(-1);
    surface.dispatchEvent({type: 'click', target: latestSwatch});
    const details = surface.querySelector('.gw-coverflow-sample-details');
    assert.equal(details.hidden, false, '点击色样后展开颜色详情');
    assert.equal(details.querySelector('.gw-coverflow-sample-details-hex').textContent, '#FF0000');
    assert.equal(details.children[2].textContent, 'RGBA  255, 0, 0, 255');
    const copy = details.querySelectorAll('[data-gw-coverflow-action]').find(node => node.dataset.gwCoverflowAction === 'copy-sample');
    surface.dispatchEvent({type: 'click', target: copy});
    await tick();
    assert.deepEqual(runtime.clipboardWrites, ['#FF0000'], '一键复制显示通道的 HEX 色值');
    const next = surface.querySelectorAll('[data-gw-coverflow-action]').find(node => node.dataset.gwCoverflowAction === 'next');
    surface.dispatchEvent({type: 'click', target: next});
    assert.equal(surface.querySelector('.gw-coverflow-sample-history').children.length, 7, '切换素材后已展开的色样历史仍保留');
    runtime.window.dispatchEvent(new runtime.CustomEvent('gw:asset-coverflow-close', {detail: {mode: 'fullscreen'}}));
    await tick();
    openFullscreenInRuntime(runtime);
    await tick();
    surface = runtime.document.body.querySelector('.gw-coverflow');
    assert.equal(surface.querySelector('.gw-coverflow-sample-history').children.length, 0, '退出后重新打开不保留旧会话色样');
    runtime.window.dispatchEvent(new runtime.CustomEvent('gw:asset-coverflow-close', {detail: {mode: 'fullscreen'}}));
    await tick();
});

test('全屏 Tab/Shift+Tab 只切换通道并拦截焦点遍历', async () => {
    const runtime = createCoverflowRuntime();
    openFullscreenInRuntime(runtime);
    await tick();
    const surface = runtime.document.body.querySelector('.gw-coverflow');
    const stage = surface.querySelector('.gw-coverflow-stage');
    const zoom200 = surface.querySelectorAll('[data-gw-coverflow-action]')
        .find(node => node.dataset.gwCoverflowAction === 'zoom-200');
    const zoomStateBefore = zoom200.classList.contains('is-active');
    const expected = ['r', 'g', 'b', 'alpha', 'luma', 'rgb'];
    for (const channelName of expected) {
        const event = {
            type: 'keydown', target: zoom200, key: 'Tab', shiftKey: false,
            preventDefault() { this.defaultPrevented = true; },
            stopPropagation() { this.propagationStopped = true; },
        };
        surface.dispatchEvent(event);
        const selected = surface.querySelectorAll('[data-gw-coverflow-channel]').find(node => node.getAttribute('aria-pressed') === 'true');
        assert.equal(selected.dataset.gwCoverflowChannel, channelName);
        assert.equal(event.defaultPrevented, true, 'Tab 阻止默认焦点遍历');
        assert.equal(event.propagationStopped, true, 'Tab 不冒泡到页面快捷键');
        assert.equal(zoom200.classList.contains('is-active'), zoomStateBefore, 'Tab 不改变缩放按钮状态');
    }
    const reverseEvent = {
        type: 'keydown', target: stage, key: 'Tab', shiftKey: true,
        preventDefault() { this.defaultPrevented = true; },
        stopPropagation() { this.propagationStopped = true; },
    };
    surface.dispatchEvent(reverseEvent);
    const reversed = surface.querySelectorAll('[data-gw-coverflow-channel]').find(node => node.getAttribute('aria-pressed') === 'true');
    assert.equal(reversed.dataset.gwCoverflowChannel, 'luma', 'Shift+Tab 反向切换');
    assert.equal(reverseEvent.defaultPrevented, true);
    assert.equal(reverseEvent.propagationStopped, true);
    const input = runtime.document.createElement('input');
    input.type = 'text';
    const editEvent = {
        type: 'keydown', target: input, key: 'Tab',
        preventDefault() { this.defaultPrevented = true; },
        stopPropagation() { this.propagationStopped = true; },
    };
    surface.dispatchEvent(editEvent);
    const selected = surface.querySelectorAll('[data-gw-coverflow-channel]').find(node => node.getAttribute('aria-pressed') === 'true');
    assert.equal(selected.dataset.gwCoverflowChannel, 'luma', '文本编辑控件中的 Tab 不切换通道');
    assert.notEqual(editEvent.defaultPrevented, true, '编辑控件保留原生 Tab');
    runtime.window.dispatchEvent(new runtime.CustomEvent('gw:asset-coverflow-close', {detail: {mode: 'fullscreen'}}));
    await tick();
});

test('舞台初始为零尺寸时 FIT 等待尺寸就绪再计算', async () => {
    const runtime = createCoverflowRuntime({zeroSize: true});
    openFullscreenInRuntime(runtime);
    await tick();
    const surface = runtime.document.body.querySelector('.gw-coverflow');
    const canvas = surface.querySelector('.gw-coverflow-canvas');
    const media = surface.querySelector('.gw-coverflow-media');
    media.naturalWidth = 1600;
    media.naturalHeight = 1000;
    media.dispatchEvent({type: 'load'});
    assert.equal(media.style['--gw-coverflow-zoom'], undefined, '尺寸为零时不写 NaN 或错误缩放');
    canvas.clientWidth = 800;
    canvas.clientHeight = 600;
    runtime.observers[0].cb();
    assert.equal(media.style['--gw-coverflow-zoom'], '1');
    assert.equal(surface.querySelector('.gw-coverflow-zoom-value').textContent, '50%');
    runtime.window.dispatchEvent(new runtime.CustomEvent('gw:asset-coverflow-close', {detail: {mode: 'fullscreen'}}));
    await tick();
});

test('全屏查看器方向键切换当前胶片，点击舞台后仍可接收键盘', async () => {
    const runtime = createCoverflowRuntime();
    openFullscreenInRuntime(runtime);
    await tick();
    const surface = runtime.document.body.querySelector('.gw-coverflow');
    const stage = surface.querySelector('.gw-coverflow-stage');
    assert.equal(runtime.document.activeElement, surface.querySelector('[data-gw-coverflow-action="close"]'), '打开后保留对话框关闭按钮的初始焦点');
    let prevented = false;
    let stopped = false;
    surface.dispatchEvent({type: 'keydown', key: 'ArrowRight', defaultPrevented: false,
        preventDefault() { prevented = true; }, stopPropagation() { stopped = true; }});
    await tick();
    assert.equal(surface.querySelector('.gw-coverflow-count').textContent, '2 / 7');
    assert.equal(prevented, true);
    assert.equal(stopped, true);
    stage.dispatchEvent({type: 'pointerdown', target: stage, button: 0, pointerId: 1, clientX: 0, clientY: 0,
        preventDefault() {}, stopPropagation() {}});
    assert.equal(runtime.document.activeElement, stage, '点击舞台后将键盘焦点交给轮播区域');
});

test('真实模块：带 trigger 打开 → Esc / 关闭键 → 焦点归还 + 静默标记', async () => {
    const quietAttr = readStringConstant(COVERFLOW, 'FOCUS_QUIET_ATTR');
    for (const path of ['escape', 'close-button']) {
        const runtime = createCoverflowRuntime();
        const trigger = runtime.document.createElement('button');
        trigger.className = 'hw-btn registry-coverflow-open';
        runtime.document.body.append(trigger);
        openFullscreenInRuntime(runtime, {trigger});
        await tick();
        const overlay = runtime.document.body.children.find(node => node.className.includes('gw-coverflow-overlay'));
        assert.ok(overlay, `${path}：overlay 未挂载`);
        const surface = overlay.children[0];
        if (path === 'escape') {
            surface.dispatchEvent({
                type: 'keydown', key: 'Escape', code: 'Escape',
                ctrlKey: false, metaKey: false, altKey: false, defaultPrevented: false,
                preventDefault() {}, stopPropagation() {},
            });
        } else {
            const close = surface.querySelector('.gw-coverflow-close');
            assert.ok(close, `${path}：缺少关闭按钮`);
            // 关闭键走容器级点击委托；桩不冒泡，直接向容器派发并带 close 作为 target。
            surface.dispatchEvent({type: 'click', target: close, stopPropagation() {}, preventDefault() {}});
        }
        await tick();
        await tick();
        assert.ok(overlay.removed, `${path}：overlay 未移除`);
        assert.equal(runtime.document.activeElement, trigger, `${path}：焦点未归还触发按钮`);
        assert.ok(trigger.getAttribute(quietAttr) !== undefined, `${path}：缺少静默标记`);
        // 下一次真实键盘交互移除标记
        runtime.document.dispatchEvent({type: 'keydown', key: 'ArrowDown'});
        assert.equal(trigger.getAttribute(quietAttr), undefined, `${path}：标记未在下一次键盘交互后移除`);
    }
});

test('真实模块：连续程序化开关不累积文档级监听', async () => {
    const runtime = createCoverflowRuntime();
    const trigger = runtime.document.createElement('button');
    trigger.className = 'hw-btn registry-coverflow-open';
    runtime.document.body.append(trigger);
    for (let index = 0; index < 4; index += 1) {
        openFullscreenInRuntime(runtime, {trigger});
        await tick();
        runtime.window.dispatchEvent(new runtime.CustomEvent('gw:asset-coverflow-close', {detail: {mode: 'fullscreen'}}));
        await tick();
        await tick();
        const keydown = runtime.listeners.get('keydown') ?? [];
        const pointerdown = runtime.listeners.get('pointerdown') ?? [];
        assert.equal(keydown.length, 1, `第 ${index + 1} 轮 keydown 监听累积为 ${keydown.length}`);
        assert.equal(pointerdown.length, 1, `第 ${index + 1} 轮 pointerdown 监听累积为 ${pointerdown.length}`);
    }
});

test('异步媒体代际隔离：迟到的旧图片事件不改写当前条目', async () => {
    const runtime = createCoverflowRuntime();
    openFullscreenInRuntime(runtime);
    await tick();
    const surface = runtime.document.body.querySelector('.gw-coverflow');
    const oldMedia = surface.querySelector('.gw-coverflow-media');
    oldMedia.naturalWidth = 999;
    const next = surface.querySelectorAll('.gw-coverflow-filmstrip-item').find(node => node.dataset.gwCoverflowIndex === '1');
    next.dispatchEvent({type: 'click'});
    const current = surface.querySelector('.gw-coverflow-media');
    current.naturalWidth = 640;
    current.naturalHeight = 480;
    current.dispatchEvent({type: 'load'});
    oldMedia.dispatchEvent({type: 'load'});
    const metadata = surface.querySelector('.gw-coverflow-metadata').children;
    assert.equal(metadata[0].children[1].textContent, 'asset-2');
    assert.equal(metadata[1].children[1].textContent, '640 × 480');
    runtime.window.dispatchEvent(new runtime.CustomEvent('gw:asset-coverflow-close', {detail: {mode: 'fullscreen'}}));
    await tick();
});

test('媒体加载失败显示不可用态且不残留上一项尺寸', async () => {
    const runtime = createCoverflowRuntime();
    openFullscreenInRuntime(runtime);
    await tick();
    const surface = runtime.document.body.querySelector('.gw-coverflow');
    const firstMedia = surface.querySelector('.gw-coverflow-media');
    firstMedia.naturalWidth = 800;
    firstMedia.naturalHeight = 600;
    firstMedia.dispatchEvent({type: 'load'});
    const next = surface.querySelectorAll('.gw-coverflow-filmstrip-item').find(node => node.dataset.gwCoverflowIndex === '1');
    next.dispatchEvent({type: 'click'});
    const currentSlide = surface.querySelector('.gw-coverflow-slide');
    currentSlide.querySelector('.gw-coverflow-media').dispatchEvent({type: 'error'});
    assert.ok(currentSlide.className.includes('is-unavailable'), '失败媒体应显示不可用状态');
    const metadata = surface.querySelector('.gw-coverflow-metadata').children;
    assert.equal(metadata[0].children[1].textContent, 'asset-2');
    assert.equal(metadata[1].children[1].textContent, '-', '失败媒体不得保留上一项尺寸');
    runtime.window.dispatchEvent(new runtime.CustomEvent('gw:asset-coverflow-close', {detail: {mode: 'fullscreen'}}));
    await tick();
});

test('视频进入即暂停自动浏览，Space 原样透传', async () => {
    const runtime = createCoverflowRuntime();
    openFullscreenInRuntime(runtime, {assets: [
        {id: 'image-1', name: '图片', kind: 'image', mediaSrc: '/image.png'},
        {id: 'video-1', name: '视频', kind: 'video', mediaSrc: '/video.mp4', preview_url: '/poster.png'},
    ], currentAssetId: 'image-1'});
    await tick();
    const surface = runtime.document.body.querySelector('.gw-coverflow');
    const autoplay = surface.querySelector('.gw-coverflow-autoplay');
    surface.dispatchEvent({type: 'click', target: autoplay});
    assert.equal(runtime.autoplayTimers.size, 1);
    const videoThumb = surface.querySelectorAll('.gw-coverflow-filmstrip-item').find(node => node.dataset.gwCoverflowIndex === '1');
    videoThumb.dispatchEvent({type: 'click'});
    assert.equal(autoplay.getAttribute('aria-pressed'), 'false');
    assert.equal(runtime.autoplayTimers.size, 0, '切换到视频必须清除自动浏览计时器');
    const video = surface.querySelector('.gw-coverflow-media');
    assert.equal(video.tagName, 'video');
    assert.notEqual(video.controls, true, '不显示原生视频控件');
    const videoCanvas = surface.querySelector('.gw-coverflow-canvas');
    videoCanvas.clientWidth = 800;
    videoCanvas.clientHeight = 600;
    video.videoWidth = 512;
    video.videoHeight = 288;
    video.dispatchEvent({type: 'loadedmetadata'});
    assert.equal(video.style.width, '800px', 'FIT 将暂停视频放大到舞台可见范围');
    assert.equal(video.style.height, '450px', '视频 FIT 保持固有宽高比');
    let prevented = false;
    let stopped = false;
    surface.dispatchEvent({type: 'keydown', target: surface, key: ' ', code: 'Space', defaultPrevented: false,
        preventDefault() { prevented = true; }, stopPropagation() { stopped = true; }});
    assert.equal(prevented, false, 'Space 不得被拦截');
    assert.equal(stopped, false, 'Space 不得被阻止传播');
    runtime.window.dispatchEvent(new runtime.CustomEvent('gw:asset-coverflow-close', {detail: {mode: 'fullscreen'}}));
    await tick();
});

test('嵌入式紧凑模式保留胶片条、拖拽入口与 Space 透传', async () => {
    const runtime = createCoverflowRuntime();
    const host = runtime.document.createElement('div');
    host.isConnected = true;
    runtime.document.body.append(host);
    runtime.window.dispatchEvent(new runtime.CustomEvent('gw:asset-coverflow-open', {detail: {
        mode: 'editor', host, scope: 'reference-canvas', assets: Array.from({length: 7}, (_, i) => ({
            id: 'asset-' + (i + 1), name: '素材 ' + (i + 1), mediaSrc: '/image-' + (i + 1) + '.png',
        })), currentAssetId: 'asset-1',
    }}));
    const surface = host.querySelector('.gw-coverflow');
    assert.ok(surface, '嵌入式查看器应挂载');
    assert.equal(surface.querySelector('.gw-coverflow-tools'), null, '嵌入式不显示检查工具');
    assert.equal(surface.querySelector('.gw-coverflow-current-name').textContent, '素材 1', '嵌入式当前素材名仍只在顶栏显示');
    assert.equal(surface.querySelector('.gw-coverflow-caption'), null, '嵌入式底部不重复显示素材名');
    assert.equal(surface.querySelector('.gw-coverflow-track').children.length, 1);
    assert.equal(surface.querySelector('.gw-coverflow-filmstrip').children.length, 7);
    assert.equal(surface.querySelector('.gw-coverflow-filmstrip-label'), null, '嵌入式胶片条也只保留缩略图');
    assert.ok(surface.querySelector('.gw-coverflow-drag-handle'), '参考画布拖拽入口保留');
    let prevented = false;
    let stopped = false;
    surface.dispatchEvent({type: 'keydown', target: surface, key: ' ', code: 'Space', defaultPrevented: false,
        preventDefault() { prevented = true; }, stopPropagation() { stopped = true; }});
    assert.equal(prevented, false);
    assert.equal(stopped, false, '嵌入式不得截断播放器的 Space 事件');
    assert.match(COVERFLOW, /event\.key === 'ArrowLeft'/);
    assert.match(COVERFLOW, /event\.key === 'Escape'/);
    runtime.window.dispatchEvent(new runtime.CustomEvent('gw:asset-coverflow-close', {detail: {mode: 'editor'}}));
});

test('新测试已登记 node-files.txt', () => {
    assert.match(MANIFEST, /tests\/frontend\/qin-589-coverflow-visual\.test\.mjs/);
});
