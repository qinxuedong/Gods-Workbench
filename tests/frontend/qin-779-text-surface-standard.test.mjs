/**
 * QIN-779 (#1108) 全站文本表面与 Shift+滚轮缩放标准（GW-UI-TXT-01）回归与守护测试
 *
 * 当前覆盖（前置纯新增组件阶段）：
 * 1. gw-text-surface.css 零裸 hex、双主题 Token 映射、--gw-text-zoom calc() 联动与 prefers-reduced-motion；
 * 2. gw-text-surface.js 严禁裸写 style.fontSize；
 * 3. Shift + 滚轮缩放步进、0.75/2.00 边界钳位与胶囊提示、双击/按钮重置 100%、localStorage 持久化与异常降级；
 * 4. PM 硬修正 1：严格避让资产库正文控制台 [data-detail-text-stage] / .asset-detail-console-editor-shell / [data-gw-text-zoom-owner="custom"]；
 * 5. PM 硬修正 2：画布卡片内 <textarea> 命中 Shift+滚轮时同时 preventDefault() + stopPropagation()，杜绝画布视口双触发；
 * 6. 作用域隔离：不抢占资产库网格 [data-registry-zoom-area]、概览条、媒体视口与非 Shift 滚动。
 */

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import {readCssAggregate} from './css-aggregate.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '../..');

const CSS_PATH = path.join(REPO_ROOT, 'web/css/components/gw-text-surface.css');
const JS_PATH = path.join(REPO_ROOT, 'web/js/core/gw-text-surface.js');

/**
 * 轻量真实 DOM 节点宿主：支持属性、classList、style.setProperty、parentNode/children、
 * matches/closest、addEventListener（含 capture/bubble 传播与 stopPropagation）及自定义事件。
 */
function createMiniDom(options = {}) {
  const storageMap = new Map(Object.entries(options.initialStorage || {}));
  let storageThrows = Boolean(options.storageThrows);

  class MiniClassList {
    constructor(el) {
      this._el = el;
      this._set = new Set();
    }
    _syncFromString(str) {
      this._set = new Set(String(str || '').split(/\s+/).filter(Boolean));
    }
    add(...names) {
      names.forEach((n) => n && this._set.add(n));
    }
    remove(...names) {
      names.forEach((n) => this._set.delete(n));
    }
    toggle(name, force) {
      if (force === undefined) {
        if (this._set.has(name)) {
          this._set.delete(name);
          return false;
        }
        this._set.add(name);
        return true;
      }
      if (force) {
        this._set.add(name);
        return true;
      }
      this._set.delete(name);
      return false;
    }
    contains(name) {
      return this._set.has(name);
    }
    toString() {
      return Array.from(this._set).join(' ');
    }
  }

  function matchesSimpleSelector(el, selector) {
    const trimmed = selector.trim();
    if (!trimmed) return false;
    // 拆分复合选择器（如 textarea[data-foo="bar"].cls）
    const tokens = trimmed.match(/(?:^[a-zA-Z0-9_-]+)|(?:\.[a-zA-Z0-9_-]+)|(?:\[[^\]]+\])/g);
    if (!tokens || tokens.join('') !== trimmed) return false;
    for (const token of tokens) {
      if (token.startsWith('.')) {
        if (!el.classList.contains(token.slice(1))) return false;
      } else if (token.startsWith('[')) {
        const inner = token.slice(1, -1);
        const eqIdx = inner.indexOf('=');
        if (eqIdx === -1) {
          if (!el.hasAttribute(inner)) return false;
        } else {
          const attrName = inner.slice(0, eqIdx).trim();
          const attrVal = inner.slice(eqIdx + 1).trim().replace(/^["']|["']$/g, '');
          if (el.getAttribute(attrName) !== attrVal) return false;
        }
      } else {
        if (el.tagName !== token.toUpperCase()) return false;
      }
    }
    return true;
  }

  class MiniElement {
    constructor(tagName, ownerDocument) {
      this.nodeType = 1;
      this.tagName = String(tagName).toUpperCase();
      this.ownerDocument = ownerDocument;
      this.parentNode = null;
      this.parentElement = null;
      this.children = [];
      this.attributes = new Map();
      this.dataset = {};
      this.hidden = false;
      this.textContent = '';
      this.title = '';
      this.type = '';
      this.classList = new MiniClassList(this);
      this._styleProps = new Map();
      this._listeners = [];
      this.style = {
        setProperty: (k, v) => {
          this._styleProps.set(k, String(v));
        },
        getPropertyValue: (k) => this._styleProps.get(k) || '',
        removeProperty: (k) => {
          this._styleProps.delete(k);
        },
        get fontSize() {
          return this._fontSize || '';
        },
        set fontSize(v) {
          this._fontSize = v;
        },
      };
    }

    get className() {
      return this.classList.toString();
    }
    set className(val) {
      this.classList._syncFromString(val);
    }

    setAttribute(name, value) {
      const strVal = String(value);
      this.attributes.set(name, strVal);
      if (name === 'class') this.className = strVal;
      if (name === 'hidden') this.hidden = true;
      if (name.startsWith('data-')) {
        const camel = name.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
        this.dataset[camel] = strVal;
      }
    }
    getAttribute(name) {
      if (name === 'class') return this.className;
      return this.attributes.has(name) ? this.attributes.get(name) : null;
    }
    hasAttribute(name) {
      return this.attributes.has(name);
    }
    appendChild(child) {
      if (child.parentNode) child.parentNode.removeChild(child);
      child.parentNode = this;
      child.parentElement = this;
      this.children.push(child);
      return child;
    }
    removeChild(child) {
      const idx = this.children.indexOf(child);
      if (idx !== -1) {
        this.children.splice(idx, 1);
        child.parentNode = null;
        child.parentElement = null;
      }
      return child;
    }
    contains(node) {
      let cur = node;
      while (cur) {
        if (cur === this) return true;
        cur = cur.parentNode;
      }
      return false;
    }
    matches(selectorList) {
      return String(selectorList)
        .split(',')
        .some((sel) => matchesSimpleSelector(this, sel));
    }
    closest(selectorList) {
      let cur = this;
      while (cur && cur.nodeType === 1) {
        if (cur.matches(selectorList)) return cur;
        cur = cur.parentElement;
      }
      return null;
    }
    querySelectorAll(selectorList) {
      const out = [];
      const walk = (node) => {
        for (const child of node.children) {
          if (child.matches(selectorList)) out.push(child);
          walk(child);
        }
      };
      walk(this);
      return out;
    }
    querySelector(selectorList) {
      return this.querySelectorAll(selectorList)[0] || null;
    }
    addEventListener(type, fn, opts) {
      const capture = typeof opts === 'boolean' ? opts : Boolean(opts?.capture);
      this._listeners.push({ type, fn, capture });
    }
    removeEventListener(type, fn, opts) {
      const capture = typeof opts === 'boolean' ? opts : Boolean(opts?.capture);
      this._listeners = this._listeners.filter(
        (item) => !(item.type === type && item.fn === fn && item.capture === capture),
      );
    }
    dispatchEvent(event) {
      event.target = event.target || this;
      const pathNodes = [];
      let cur = this;
      while (cur) {
        pathNodes.unshift(cur);
        cur = cur.parentNode;
      }
      if (this.ownerDocument && pathNodes[0] !== this.ownerDocument) {
        pathNodes.unshift(this.ownerDocument);
      }

      // Capture 阶段（自顶向下）
      for (const node of pathNodes) {
        if (event._stopped) break;
        const list = (node._listeners || []).filter((l) => l.type === event.type && l.capture);
        for (const l of list) {
          l.fn.call(node, event);
          if (event._stopped) break;
        }
      }
      // Bubble 阶段（自底向上）
      if (event.bubbles !== false) {
        for (let i = pathNodes.length - 1; i >= 0; i -= 1) {
          if (event._stopped) break;
          const node = pathNodes[i];
          const list = (node._listeners || []).filter((l) => l.type === event.type && !l.capture);
          for (const l of list) {
            l.fn.call(node, event);
            if (event._stopped) break;
          }
        }
      }
      return !event.defaultPrevented;
    }
  }

  const doc = {
    nodeType: 9,
    readyState: 'complete',
    _listeners: [],
    createElement(tag) {
      return new MiniElement(tag, doc);
    },
    addEventListener(type, fn, opts) {
      const capture = typeof opts === 'boolean' ? opts : Boolean(opts?.capture);
      this._listeners.push({ type, fn, capture });
    },
    removeEventListener(type, fn, opts) {
      const capture = typeof opts === 'boolean' ? opts : Boolean(opts?.capture);
      this._listeners = this._listeners.filter(
        (item) => !(item.type === type && item.fn === fn && item.capture === capture),
      );
    },
    querySelectorAll(sel) {
      return this.documentElement.querySelectorAll(sel);
    },
    querySelector(sel) {
      return this.documentElement.querySelector(sel);
    },
  };
  doc.documentElement = new MiniElement('html', doc);
  doc.body = new MiniElement('body', doc);
  doc.documentElement.appendChild(doc.body);

  const localStorageMock = {
    getItem(k) {
      if (storageThrows) throw new Error('SecurityError: storage denied');
      return storageMap.has(k) ? storageMap.get(k) : null;
    },
    setItem(k, v) {
      if (storageThrows) throw new Error('QuotaExceededError: storage full');
      storageMap.set(k, String(v));
    },
    removeItem(k) {
      if (storageThrows) throw new Error('SecurityError: storage denied');
      storageMap.delete(k);
    },
  };

  class MiniCustomEvent {
    constructor(type, init = {}) {
      this.type = type;
      this.bubbles = init.bubbles !== false;
      this.detail = init.detail;
      this.defaultPrevented = false;
      this._stopped = false;
    }
    preventDefault() {
      this.defaultPrevented = true;
    }
    stopPropagation() {
      this._stopped = true;
    }
  }

  let fakeNow = 1000;
  const timers = [];
  const sandbox = {
    window: null,
    document: doc,
    localStorage: localStorageMock,
    CustomEvent: MiniCustomEvent,
    setTimeout(fn, ms) {
      const id = timers.length + 1;
      timers.push({ id, fn, ms, cleared: false });
      return id;
    },
    clearTimeout(id) {
      const item = timers.find((t) => t.id === id);
      if (item) item.cleared = true;
    },
    Date,
    Number,
    Math,
    Map,
    Set,
    Object,
    String,
    Boolean,
    Array,
    Error,
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;

  const code = fs.readFileSync(JS_PATH, 'utf8');
  vm.runInNewContext(code, sandbox, { filename: JS_PATH });

  const api = sandbox.GWTextSurface;
  api.init({
    document: doc,
    throttleMs: options.throttleMs ?? 0,
    now: () => fakeNow,
  });

  return {
    doc,
    api,
    storageMap,
    setStorageThrows(flag) {
      storageThrows = Boolean(flag);
    },
    advanceNow(ms) {
      fakeNow += ms;
    },
    makeWheelEvent(props = {}) {
      const ev = new MiniCustomEvent('wheel', { bubbles: true });
      ev.shiftKey = Boolean(props.shiftKey);
      ev.ctrlKey = Boolean(props.ctrlKey);
      ev.metaKey = Boolean(props.metaKey);
      ev.altKey = Boolean(props.altKey);
      ev.deltaY = props.deltaY ?? 0;
      return ev;
    },
    makeEvent(type) {
      return new MiniCustomEvent(type, { bubbles: true });
    },
  };
}

describe('QIN-779 GW-UI-TXT-01 公共文本表面静态守护', () => {
  test('gw-text-surface.css 零裸 hex、无蓝灰 #182532/#18232d、声明 --gw-text-zoom 与双主题支持', () => {
    assert.ok(fs.existsSync(CSS_PATH), '缺少 web/css/components/gw-text-surface.css');
    const css = fs.readFileSync(CSS_PATH, 'utf8');
    // 剔除注释后检查禁止裸 hex（守 2813 棘轮）
    const withoutComments = css.replace(/\/\*[\s\S]*?\*\//g, '');
    const bareHexMatches = withoutComments.match(/#[0-9a-fA-F]{3,8}\b/g) || [];
    assert.deepEqual(
      bareHexMatches,
      [],
      `gw-text-surface.css 不得包含裸 hex 色值，发现: ${bareHexMatches.join(', ')}`,
    );
    assert.ok(css.includes('--gw-text-zoom'), '必须通过 --gw-text-zoom 驱动缩放');
    assert.ok(css.includes('calc('), '必须使用 calc() 同步缩放字号与行高');
    assert.ok(css.includes('data-theme="light"'), '必须包含亮色主题语义映射');
    assert.ok(css.includes('prefers-reduced-motion'), '必须支持 prefers-reduced-motion');
    assert.ok(css.includes('::selection'), '必须定义暖金文字选区高亮');
  });

  test('gw-text-surface.js 严禁直接写裸 style.fontSize', () => {
    assert.ok(fs.existsSync(JS_PATH), '缺少 web/js/core/gw-text-surface.js');
    const js = fs.readFileSync(JS_PATH, 'utf8');
    const withoutComments = js
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\/\/[^\n]*/g, '');
    assert.equal(
      /\.style\.fontSize\s*=/.test(withoutComments),
      false,
      '严禁直接赋值 element.style.fontSize，必须经由 --gw-text-zoom 驱动',
    );
  });
});

describe('QIN-779 GWTextSurface Shift+滚轮缩放、持久化与作用域仲裁', () => {
  test('Shift+滚轮步进更新 --gw-text-zoom、边界钳位 [0.75, 2.00]、持久化与双击/按钮重置 100%', () => {
    const env = createMiniDom();
    const ta = env.doc.createElement('textarea');
    ta.className = 'gw-text-surface';
    env.doc.body.appendChild(ta);
    env.api.enhance(ta);

    assert.equal(ta.style.getPropertyValue('--gw-text-zoom'), '1');
    assert.equal(ta.style.fontSize, '', '不得写入裸 style.fontSize');

    // 向上滚放大 +0.05
    const upEvent = env.makeWheelEvent({ shiftKey: true, deltaY: -120 });
    ta.dispatchEvent(upEvent);
    assert.equal(upEvent.defaultPrevented, true, '命中文本表面时必须阻止默认滚动');
    assert.equal(ta.style.getPropertyValue('--gw-text-zoom'), '1.05');
    assert.equal(env.storageMap.get(env.api.CONSTANTS.DEFAULT_STORAGE_KEY), '1.05');

    // 连续放大到 2.00 上限钳位
    for (let i = 0; i < 30; i += 1) {
      ta.dispatchEvent(env.makeWheelEvent({ shiftKey: true, deltaY: -120 }));
    }
    assert.equal(ta.style.getPropertyValue('--gw-text-zoom'), '2');
    const pill = env.doc.querySelector('[data-gw-text-zoom-pill]');
    assert.ok(pill, '缩放后应渲染缩放提示胶囊');
    assert.equal(pill.classList.contains('is-clamped'), true, '到达 200% 上限应标记 is-clamped');
    assert.match(pill.querySelector('[data-gw-text-zoom-pill-value]').textContent, /200%/);

    // 双击胶囊重置 100%
    pill.dispatchEvent(env.makeEvent('dblclick'));
    assert.equal(ta.style.getPropertyValue('--gw-text-zoom'), '1');
    assert.equal(env.storageMap.get(env.api.CONSTANTS.DEFAULT_STORAGE_KEY), '1');

    // 连续缩小到 0.75 下限钳位
    for (let i = 0; i < 20; i += 1) {
      ta.dispatchEvent(env.makeWheelEvent({ shiftKey: true, deltaY: 120 }));
    }
    assert.equal(ta.style.getPropertyValue('--gw-text-zoom'), '0.75');
    assert.equal(pill.classList.contains('is-clamped'), true, '到达 75% 下限应标记 is-clamped');

    // 点击重置按钮归位 100%
    const resetBtn = pill.querySelector('[data-gw-text-zoom-reset]');
    resetBtn.dispatchEvent(env.makeEvent('click'));
    assert.equal(ta.style.getPropertyValue('--gw-text-zoom'), '1');
    assert.equal(ta.style.fontSize, '', '全程不得写入裸 style.fontSize');
  });

  test('冷读非法/越界 localStorage 值安全钳位，存储异常自动降级回内存态且不抛错', () => {
    const envClamped = createMiniDom({
      initialStorage: {
        'custom:overflow': '9.99',
        'custom:underflow': '0.1',
        'custom:invalid': 'not-a-number',
      },
    });
    const taOver = envClamped.doc.createElement('textarea');
    taOver.setAttribute('data-gw-text-zoom-key', 'custom:overflow');
    const taUnder = envClamped.doc.createElement('textarea');
    taUnder.setAttribute('data-gw-text-zoom-key', 'custom:underflow');
    const taBad = envClamped.doc.createElement('textarea');
    taBad.setAttribute('data-gw-text-zoom-key', 'custom:invalid');
    envClamped.doc.body.appendChild(taOver);
    envClamped.doc.body.appendChild(taUnder);
    envClamped.doc.body.appendChild(taBad);
    envClamped.api.enhanceAll(envClamped.doc);

    assert.equal(taOver.style.getPropertyValue('--gw-text-zoom'), '2');
    assert.equal(taUnder.style.getPropertyValue('--gw-text-zoom'), '0.75');
    assert.equal(taBad.style.getPropertyValue('--gw-text-zoom'), '1');

    // 存储异常降级内存态
    const envDenied = createMiniDom({ storageThrows: true });
    const taMem = envDenied.doc.createElement('textarea');
    taMem.setAttribute('data-gw-text-zoom-key', 'mem:only');
    envDenied.doc.body.appendChild(taMem);
    assert.doesNotThrow(() => envDenied.api.enhance(taMem));
    assert.doesNotThrow(() => {
      taMem.dispatchEvent(envDenied.makeWheelEvent({ shiftKey: true, deltaY: -120 }));
    });
    assert.equal(taMem.style.getPropertyValue('--gw-text-zoom'), '1.05');
    assert.equal(envDenied.api.readStoredZoom('mem:only'), 1.05);
  });

  test('PM 硬修正 1：严格避让资产库正文控制台 [data-detail-text-stage] 与 .asset-detail-console-editor-shell', () => {
    const env = createMiniDom();

    const detailStage = env.doc.createElement('div');
    detailStage.setAttribute('data-detail-text-stage', 'true');
    const detailTa = env.doc.createElement('textarea');
    detailStage.appendChild(detailTa);
    env.doc.body.appendChild(detailStage);

    const shell = env.doc.createElement('section');
    shell.className = 'asset-detail-console-editor-shell';
    const shellTa = env.doc.createElement('textarea');
    shell.appendChild(shellTa);
    env.doc.body.appendChild(shell);

    const customOwner = env.doc.createElement('div');
    customOwner.setAttribute('data-gw-text-zoom-owner', 'custom');
    const customTa = env.doc.createElement('textarea');
    customOwner.appendChild(customTa);
    env.doc.body.appendChild(customOwner);

    for (const ta of [detailTa, shellTa, customTa]) {
      assert.equal(env.api.isZoomTarget(ta), false);
      const ev = env.makeWheelEvent({ shiftKey: true, deltaY: -120 });
      ta.dispatchEvent(ev);
      assert.equal(ev.defaultPrevented, false, '专属正文台必须完全避让，防止双倍缩放');
      assert.equal(ta.style.getPropertyValue('--gw-text-zoom'), '');
    }
  });

  test('PM 硬修正 2：画布卡片内 <textarea> 触发 Shift+滚轮时阻止冒泡，画布舞台缩放零双触发', () => {
    const env = createMiniDom();
    const canvasStage = env.doc.createElement('div');
    canvasStage.className = 'storyboard-canvas-stage';
    const nodeCard = env.doc.createElement('article');
    nodeCard.className = 'canvas-node-card';
    const nodeTa = env.doc.createElement('textarea');
    nodeCard.appendChild(nodeTa);
    canvasStage.appendChild(nodeCard);
    env.doc.body.appendChild(canvasStage);

    let canvasWheelTriggered = 0;
    canvasStage.addEventListener('wheel', () => {
      canvasWheelTriggered += 1;
    });

    const ev = env.makeWheelEvent({ shiftKey: true, deltaY: -120 });
    nodeTa.dispatchEvent(ev);

    assert.equal(ev.defaultPrevented, true, '必须 preventDefault');
    assert.equal(ev._stopped, true, '必须 stopPropagation');
    assert.equal(canvasWheelTriggered, 0, '画布舞台 wheel 监听器绝不能被双触发');
    assert.equal(nodeTa.style.getPropertyValue('--gw-text-zoom'), '1.05');
  });

  test('作用域隔离：不抢占资产库网格卡片、概览条、媒体视口、非 Shift 滚动与 Ctrl+Shift 缩放', () => {
    const env = createMiniDom();

    // 资产库网格卡片（非文本框）
    const registryGrid = env.doc.createElement('div');
    registryGrid.setAttribute('data-registry-zoom-area', 'true');
    registryGrid.className = 'registry-content registry-layout-grid';
    const card = env.doc.createElement('div');
    card.className = 'asset-card';
    registryGrid.appendChild(card);
    env.doc.body.appendChild(registryGrid);

    const gridEv = env.makeWheelEvent({ shiftKey: true, deltaY: -120 });
    card.dispatchEvent(gridEv);
    assert.equal(gridEv.defaultPrevented, false, '不得抢占资产库网格卡片的 Shift+滚轮缩放');

    // 标准文本区未按 Shift 时放行原生滚动，按 Ctrl+Shift 时不拦截浏览器缩放
    const preview = env.doc.createElement('pre');
    preview.setAttribute('data-gw-text-surface', 'true');
    env.doc.body.appendChild(preview);

    const plainWheel = env.makeWheelEvent({ shiftKey: false, deltaY: 120 });
    preview.dispatchEvent(plainWheel);
    assert.equal(plainWheel.defaultPrevented, false, '未按 Shift 时放行原生滚动');

    const ctrlShiftWheel = env.makeWheelEvent({ shiftKey: true, ctrlKey: true, deltaY: -120 });
    preview.dispatchEvent(ctrlShiftWheel);
    assert.equal(ctrlShiftWheel.defaultPrevented, false, '按住 Ctrl 时不得拦截');

    // 60ms 节流验证
    const envThrottled = createMiniDom({ throttleMs: 60 });
    const taT = envThrottled.doc.createElement('textarea');
    envThrottled.doc.body.appendChild(taT);
    taT.dispatchEvent(envThrottled.makeWheelEvent({ shiftKey: true, deltaY: -120 }));
    assert.equal(taT.style.getPropertyValue('--gw-text-zoom'), '1.05');
    // 20ms 内再次滚轮被节流（但仍阻止页面误滚）
    envThrottled.advanceNow(20);
    const secondEv = envThrottled.makeWheelEvent({ shiftKey: true, deltaY: -120 });
    taT.dispatchEvent(secondEv);
    assert.equal(secondEv.defaultPrevented, true);
    assert.equal(taT.style.getPropertyValue('--gw-text-zoom'), '1.05');
    // 超过 60ms 后放行下一档
    envThrottled.advanceNow(50);
    taT.dispatchEvent(envThrottled.makeWheelEvent({ shiftKey: true, deltaY: -120 }));
    assert.equal(taT.style.getPropertyValue('--gw-text-zoom'), '1.1');
  });

  test('全站 10 核心页 + episode-pipeline embed 均引入 gw-text-surface 样式与脚本', () => {
    const pages = [
      'web/pages/index.html',
      'web/pages/projects.html',
      'web/pages/production.html',
      'web/pages/agents.html',
      'web/pages/storyboard.html',
      'web/pages/assets.html',
      'web/pages/collab.html',
      'web/pages/workflow.html',
      'web/pages/settings.html',
      'web/asset-share.html',
      'web/embeds/episode-pipeline.html',
    ];
    for (const rel of pages) {
      const html = readCssAggregate(REPO_ROOT, rel);
      assert.match(html, /gw-text-surface\.css/, `${rel} 必须引入 gw-text-surface.css`);
      assert.match(html, /gw-text-surface\.js/, `${rel} 必须引入 gw-text-surface.js`);
    }
  });

  test('旧底座与分集流水线 CSS 彻底移除冷蓝灰强制覆盖与 textarea 字号锁死', () => {
    const hds = fs.readFileSync(
      path.join(REPO_ROOT, 'web/css/base/hardware-design-system.css'),
      'utf8',
    );
    const ep = fs.readFileSync(
      path.join(REPO_ROOT, 'web/css/pages/episode-pipeline.css'),
      'utf8',
    );
    // hardware-design-system.css 表单文本控件不得再绑定 --sf-raised !important
    assert.doesNotMatch(
      hds,
      /input\[type="text"\][\s\S]{0,260}background:\s*var\(--sf-raised\)\s*!important/,
      'hardware-design-system.css 文本输入规则不得再强盖为 --sf-raised',
    );
    // episode-pipeline.css 不得再出现冷蓝灰 --sf-raised 或锁死 textarea font-size !important
    assert.doesNotMatch(
      ep,
      /\.ep-field\s+textarea[\s\S]{0,260}background:\s*var\(--sf-raised\)/,
      'episode-pipeline.css .ep-field textarea 不得再使用 --sf-raised',
    );
    assert.doesNotMatch(
      ep,
      /\.ep-field\s+textarea[\s\S]{0,260}font-size:\s*var\(--sf-fs-body\)\s*!important/,
      'episode-pipeline.css .ep-field textarea 不得用 !important 锁死字号',
    );
    assert.doesNotMatch(ep, /#182532|#18232d/i, 'episode-pipeline.css 不得残留历史冷蓝灰 hex');
  });

  test('shell 路由挂载、素材库正文台持久化与设计指南 GW-UI-TXT-01 均已接线', () => {
    const shellJs = fs.readFileSync(
      path.join(REPO_ROOT, 'web/js/core/workbench-shell.js'),
      'utf8',
    );
    const previewJs = fs.readFileSync(
      path.join(REPO_ROOT, 'web/js/modules/asset-manager/preview-document-render.js'),
      'utf8',
    );
    const guide = fs.readFileSync(
      path.join(REPO_ROOT, 'docs/design/DESIGN-SYSTEM-GUIDE.md'),
      'utf8',
    );
    assert.match(shellJs, /GWTextSurface\?\.enhanceAll/, 'workbench-shell.js 必须接入 GWTextSurface.enhanceAll');
    assert.match(previewJs, /readStoredZoom/, 'asset-manager/preview.js 必须读取持久化缩放值');
    assert.match(previewJs, /writeStoredZoom/, 'asset-manager/preview.js 必须回写持久化缩放值');
    assert.match(guide, /###\s+4\.2\s+文本输入与文档预览统一标准/, '设计指南必须包含 §4.2 章节');
    assert.match(guide, /GW-UI-TXT-01/, '设计指南必须包含 GW-UI-TXT-01 编号');
  });

  test('P1-1 回归：资产库独立 iframe 窗口（无 window.GWTextSurface）下 preview.js 本地持久化与冷读恢复有效', () => {
    const previewStateJs = fs.readFileSync(
      path.join(REPO_ROOT, 'web/js/modules/asset-manager/preview-state.js'),
      'utf8',
    );
    const previewDocJs = fs.readFileSync(
      path.join(REPO_ROOT, 'web/js/modules/asset-manager/preview-document-render.js'),
      'utf8',
    );
    const keyMatch = previewStateJs.match(/export\s+(const DETAIL_TEXT_ZOOM_STORAGE_KEY\s*=\s*[^;]+;)/);
    const fnMatch = previewDocJs.match(
      /function normalizeDetailTextZoom\([\s\S]*?function writeDetailTextStoredZoom\([\s\S]*?\n\}/,
    );
    assert.ok(keyMatch && fnMatch, 'preview 模块必须定义自包含的 DETAIL_TEXT_ZOOM_STORAGE_KEY 与读写降级函数');
    const combinedFn = `${keyMatch[1]}\n${fnMatch[0]}`;

    const store = new Map();
    const iframeCtx = {
      window: {
        // 真实复现 web/embeds/asset-manager.html 独立 iframe 窗口：不注入 GWTextSurface
        GWTextSurface: undefined,
        localStorage: {
          getItem: (k) => (store.has(k) ? store.get(k) : null),
          setItem: (k, v) => {
            store.set(k, String(v));
          },
        },
      },
    };
    vm.runInNewContext(
      `${combinedFn}\nthis.__api = { readDetailTextStoredZoom, writeDetailTextStoredZoom };`,
      iframeCtx,
    );
    const { readDetailTextStoredZoom, writeDetailTextStoredZoom } = iframeCtx.__api;

    assert.equal(readDetailTextStoredZoom(), 1, '首次冷读默认为 100%');
    assert.equal(writeDetailTextStoredZoom(1.5), 1.5);
    assert.equal(store.get('gw:asset-detail-text:zoom:v1'), '1.5', '独立 iframe 必须真实写入 localStorage');
    assert.equal(readDetailTextStoredZoom(), 1.5, '刷新/重新打开正文控制台必须从 localStorage 冷读恢复 150%');

    // 越界与非法值安全钳位
    store.set('gw:asset-detail-text:zoom:v1', '9.9');
    assert.equal(readDetailTextStoredZoom(), 2);
    store.set('gw:asset-detail-text:zoom:v1', '0.1');
    assert.equal(readDetailTextStoredZoom(), 0.75);
    store.set('gw:asset-detail-text:zoom:v1', 'not-a-number');
    assert.equal(readDetailTextStoredZoom(), 1);

    // 存储抛错时静默降级不抛异常
    const throwingCtx = {
      window: {
        GWTextSurface: undefined,
        localStorage: {
          getItem: () => {
            throw new Error('SecurityError');
          },
          setItem: () => {
            throw new Error('QuotaExceededError');
          },
        },
      },
    };
    vm.runInNewContext(
      `${combinedFn}\nthis.__api = { readDetailTextStoredZoom, writeDetailTextStoredZoom };`,
      throwingCtx,
    );
    assert.equal(throwingCtx.__api.readDetailTextStoredZoom(), 1);
    assert.equal(throwingCtx.__api.writeDetailTextStoredZoom(1.35), 1.35);
  });

  test('P2-1 回归：资产库网格 [data-registry-zoom-area] 内即使存在 textarea 也不被 GWTextSurface 抢占', () => {
    const env = createMiniDom();
    const registryGrid = env.doc.createElement('div');
    registryGrid.setAttribute('data-registry-zoom-area', 'true');
    registryGrid.className = 'registry-content registry-layout-grid';
    const innerTa = env.doc.createElement('textarea');
    innerTa.setAttribute('data-gw-text-surface', 'true');
    registryGrid.appendChild(innerTa);
    env.doc.body.appendChild(registryGrid);

    let gridWheelReceived = 0;
    registryGrid.addEventListener('wheel', () => {
      gridWheelReceived += 1;
    });

    const ev = env.makeWheelEvent({ shiftKey: true, deltaY: -120 });
    innerTa.dispatchEvent(ev);

    assert.equal(ev.defaultPrevented, false, '[data-registry-zoom-area] 内绝不得 preventDefault');
    assert.equal(ev._stopped, false, '[data-registry-zoom-area] 内绝不得 stopPropagation');
    assert.equal(gridWheelReceived, 1, '资产库网格 Shift+滚轮监听器必须正常收到事件');
    assert.equal(innerTa.style.getPropertyValue('--gw-text-zoom'), '');
  });

  test('P2-2 回归：动态插入的无类名 textarea 增强后自动套用完整共享底板/边框/文字/聚焦态样式', () => {
    const css = fs.readFileSync(CSS_PATH, 'utf8');
    assert.match(
      css,
      /textarea\[data-gw-text-surface-enhanced="true"\][^{]*\{[^}]*background:\s*var\(--gw-text-surface-bg\)[^}]*color:\s*var\(--gw-text-surface-fg\)[^}]*border:\s*1px solid var\(--gw-text-surface-border\)/s,
      '增强后的动态 textarea 必须自动获得完整底板/文字/边框视觉声明',
    );
    assert.match(
      css,
      /textarea\[data-gw-text-surface-enhanced="true"\]:focus/,
      '增强后的动态 textarea 必须自动获得香槟金聚焦态',
    );
    const env = createMiniDom();
    const dynTa = env.doc.createElement('textarea');
    env.doc.body.appendChild(dynTa);
    env.api.enhanceAll(env.doc);
    assert.equal(dynTa.dataset.gwTextSurfaceEnhanced, 'true');
  });

  test('QA 阻断回归：高特异度 Token 守护压过 theme.css (#111722 !important) 与 asset-review.css (#111620 !important) 强刷，且对齐 AC3 与 reduced-motion', () => {
    const css = fs.readFileSync(CSS_PATH, 'utf8');
    // 必须具备高于 html.studio-theme-dark body textarea (0,1,3) 与 .studio-theme-dark textarea (0,1,1) 的特异度与 !important
    assert.match(
      css,
      /html\.studio-theme-dark\s+body\s+textarea\[data-gw-text-surface-enhanced="true"\][^{]*\{[^}]*background-color:\s*var\(--gw-text-surface-bg\)\s*!important;[^}]*color:\s*var\(--gw-text-surface-fg\)\s*!important;[^}]*border-color:\s*var\(--gw-text-surface-border\)\s*!important;/s,
      'gw-text-surface.css 必须以高特异度 + !important 压过 theme.css 与 asset-review.css 的旧 textarea 强刷',
    );
    assert.match(
      css,
      /html\.studio-theme-dark\s+body\s+textarea\[data-gw-text-surface-enhanced="true"\]:focus[^{]*\{[^}]*border-color:\s*var\(--gw-text-surface-focus\)\s*!important;/s,
      '聚焦金边同样必须压过 theme.css 的 border-color: #334155 !important',
    );
    assert.match(
      css,
      /@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{[\s\S]*textarea\[data-gw-text-surface-enhanced="true"\]/,
      'prefers-reduced-motion 必须覆盖自动增强的裸 textarea',
    );
    const guide = fs.readFileSync(
      path.join(REPO_ROOT, 'docs/design/DESIGN-SYSTEM-GUIDE.md'),
      'utf8',
    );
    assert.match(
      guide,
      /^### 4\.2 文本输入与文档预览统一标准（GW-UI-TXT-01，强制）$/m,
      'DSG §4.2 标题必须与票面指定字符串逐字一致（无反引号）',
    );
    assert.match(guide, /bg-slate-\*/, 'DSG §4.2 禁令必须包含 bg-slate-* 字样');
  });
});
