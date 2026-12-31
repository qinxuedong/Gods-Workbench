/**
 * Copyright 2026 qinxuedong (Gods-Workbench Authors)
 * SPDX-License-Identifier: FSL-1.1-Apache-2.0
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { spawn, spawnSync } from 'node:child_process';
import {readCssAggregate} from './css-aggregate.mjs';
import {
  readEpisodePipelineBundle,
  readProductionControllerBundle,
} from './production-bundle-harness.mjs';

const ROOT = process.cwd();
const read = rel => readCssAggregate(ROOT, rel);

function extractFunctionSource(source, fnName) {
  const sigRe = new RegExp(`(?:async\\s+)?function\\s+${fnName}\\s*\\(`);
  const m = sigRe.exec(source);
  assert.ok(m, `未在源码中找到函数 ${fnName}`);
  const start = m.index;
  const openParen = source.indexOf('(', start);
  assert.ok(openParen > start, `函数 ${fnName} 缺少参数列表`);
  let parenDepth = 0;
  let closeParen = -1;
  for (let i = openParen; i < source.length; i += 1) {
    if (source[i] === '(') parenDepth += 1;
    else if (source[i] === ')') {
      parenDepth -= 1;
      if (parenDepth === 0) { closeParen = i; break; }
    }
  }
  assert.ok(closeParen > openParen, `函数 ${fnName} 参数括号未闭合`);
  const openBrace = source.indexOf('{', closeParen);
  assert.ok(openBrace > closeParen, `函数 ${fnName} 缺少函数体`);
  let depth = 0;
  let inSingle = false;
  let inDouble = false;
  let inTemplate = false;
  let inLineComment = false;
  let inBlockComment = false;
  for (let i = openBrace; i < source.length; i += 1) {
    const ch = source[i];
    const next = source[i + 1];
    if (inLineComment) {
      if (ch === '\n') inLineComment = false;
      continue;
    }
    if (inBlockComment) {
      if (ch === '*' && next === '/') { inBlockComment = false; i += 1; }
      continue;
    }
    if (inSingle) {
      if (ch === '\\') { i += 1; continue; }
      if (ch === "'") inSingle = false;
      continue;
    }
    if (inDouble) {
      if (ch === '\\') { i += 1; continue; }
      if (ch === '"') inDouble = false;
      continue;
    }
    if (inTemplate) {
      if (ch === '\\') { i += 1; continue; }
      if (ch === '`') inTemplate = false;
      continue;
    }
    if (ch === '/' && next === '/') { inLineComment = true; i += 1; continue; }
    if (ch === '/' && next === '*') { inBlockComment = true; i += 1; continue; }
    if (ch === "'") { inSingle = true; continue; }
    if (ch === '"') { inDouble = true; continue; }
    if (ch === '`') { inTemplate = true; continue; }
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(start, i + 1);
    }
  }
  throw new Error(`函数 ${fnName} 大括号未闭合`);
}

function createFakeDom(extraElements = {}) {
  const attrsMap = new WeakMap();
  const listenersMap = new WeakMap();
  const stylesMap = new WeakMap();
  let activeElement = null;

  function makeEl(tag = 'div', id = '') {
    const el = {
      nodeType: 1,
      tagName: String(tag).toUpperCase(),
      id,
      className: '',
      textContent: '',
      title: '',
      children: [],
      get firstElementChild() { return el.children[0] || null; },
      ownerDocument: null,
      parentNode: null,
      dataset: {},
      style: new Proxy({}, {
        get(target, prop) {
          const store = stylesMap.get(el) || {};
          if (prop === 'setProperty') return (k, v) => { store[k] = String(v); stylesMap.set(el, store); };
          if (prop === 'removeProperty') return k => { delete store[k]; stylesMap.set(el, store); };
          if (prop === 'getPropertyValue') return k => store[k] || '';
          return store[prop] || '';
        },
        set(target, prop, value) {
          const store = stylesMap.get(el) || {};
          store[prop] = value;
          stylesMap.set(el, store);
          return true;
        },
      }),
      classList: {
        add(...cls) {
          const set = new Set(String(el.className || '').split(/\s+/).filter(Boolean));
          cls.forEach(c => set.add(c));
          el.className = [...set].join(' ');
        },
        remove(...cls) {
          const set = new Set(String(el.className || '').split(/\s+/).filter(Boolean));
          cls.forEach(c => set.delete(c));
          el.className = [...set].join(' ');
        },
        toggle(c, force) {
          const has = this.contains(c);
          const next = force === undefined ? !has : Boolean(force);
          if (next) this.add(c);
          else this.remove(c);
          return next;
        },
        contains(c) {
          return String(el.className || '').split(/\s+/).filter(Boolean).includes(c);
        },
      },
      setAttribute(k, v) {
        const map = attrsMap.get(el) || {};
        map[k] = String(v);
        attrsMap.set(el, map);
        if (k === 'id') el.id = String(v);
      },
      getAttribute(k) {
        const map = attrsMap.get(el) || {};
        return Object.prototype.hasOwnProperty.call(map, k) ? map[k] : null;
      },
      removeAttribute(k) {
        const map = attrsMap.get(el) || {};
        delete map[k];
        attrsMap.set(el, map);
      },
      hasAttribute(k) {
        const map = attrsMap.get(el) || {};
        return Object.prototype.hasOwnProperty.call(map, k);
      },
      appendChild(child) {
        if (child.parentNode) child.parentNode.removeChild(child);
        child.parentNode = el;
        el.children.push(child);
        return child;
      },
      removeChild(child) {
        const idx = el.children.indexOf(child);
        if (idx >= 0) el.children.splice(idx, 1);
        child.parentNode = null;
        return child;
      },
      remove() {
        if (activeElement === el) activeElement = null;
        if (el.parentNode) el.parentNode.removeChild(el);
      },
      contains(node) {
        if (!node) return false;
        if (node === el) return true;
        return el.children.some(c => c.contains(node));
      },
      focus() {
        activeElement = el;
        el.dispatchEvent({ type: 'focusin', target: el, bubbles: true });
      },
      blur() {
        if (activeElement === el) activeElement = null;
        el.dispatchEvent({ type: 'focusout', target: el, relatedTarget: null, bubbles: true });
      },
      addEventListener(type, fn) {
        const map = listenersMap.get(el) || {};
        map[type] = map[type] || [];
        map[type].push(fn);
        listenersMap.set(el, map);
      },
      removeEventListener(type, fn) {
        const map = listenersMap.get(el) || {};
        if (!map[type]) return;
        map[type] = map[type].filter(f => f !== fn);
      },
      dispatchEvent(ev) {
        let cur = el;
        while (cur) {
          const map = listenersMap.get(cur) || {};
          const list = map[ev.type] || [];
          for (const fn of list) fn(ev);
          if (!ev.bubbles) break;
          cur = cur.parentNode;
        }
      },
      click() {
        el.dispatchEvent({
          type: 'click',
          target: el,
          bubbles: true,
          preventDefault() {},
          stopPropagation() {},
        });
      },
      querySelector(sel) {
        const all = el.querySelectorAll(sel);
        return all[0] || null;
      },
      querySelectorAll(sel) {
        const out = [];
        const walk = node => {
          for (const c of node.children) {
            if (matches(c, sel)) out.push(c);
            walk(c);
          }
        };
        walk(el);
        return out;
      },
      closest(sel) {
        let cur = el;
        while (cur) {
          if (matches(cur, sel)) return cur;
          cur = cur.parentNode;
        }
        return null;
      },
      getClientRects() {
        return [{ width: 100, height: 24 }];
      },
      getBoundingClientRect() {
        return { width: 220, height: 24 };
      },
      scrollWidth: 120,
      clientWidth: 220,
    };
    return el;
  }

  function matches(el, sel) {
    if (!el || !sel) return false;
    return sel.split(',').some(part => {
      const s = part.trim();
      if (!s) return false;
      if (s.startsWith('#')) return el.id === s.slice(1);
      if (s.startsWith('.')) return el.classList.contains(s.slice(1));
      const attrMatch = s.match(/^\[([^=\]]+)(?:="([^"]*)")?\]$/);
      if (attrMatch) {
        const [, k, v] = attrMatch;
        if (v === undefined) return el.hasAttribute(k);
        return el.getAttribute(k) === v;
      }
      return el.tagName === s.toUpperCase();
    });
  }

  const body = makeEl('body');
  const bar = makeEl('div');
  bar.className = 'gw-topbar-msg-bar';
  const barInner = makeEl('div');
  barInner.className = 'gw-topbar-msg-inner';
  bar.appendChild(barInner);
  const statusSlot = makeEl('span', 'topbarStatus');
  statusSlot.setAttribute('data-gw-topbar-status', 'true');
  statusSlot.setAttribute('role', 'status');
  statusSlot.textContent = '准备就绪';
  barInner.appendChild(statusSlot);
  body.appendChild(bar);

  const byId = { topbarStatus: statusSlot, ...extraElements };
  Object.values(extraElements).forEach(el => {
    if (el && !el.parentNode) body.appendChild(el);
  });

  const document = {
    body,
    documentElement: makeEl('html'),
    readyState: 'complete',
    get activeElement() {
      return activeElement;
    },
    createElement: tag => {
      const node = makeEl(tag);
      node.ownerDocument = document;
      return node;
    },
    getElementById: id => byId[id] || body.querySelector(`#${id}`),
    querySelector: sel => body.querySelector(sel),
    querySelectorAll: sel => body.querySelectorAll(sel),
    addEventListener(type, fn) {
      body.addEventListener(type, fn);
    },
    removeEventListener(type, fn) {
      body.removeEventListener(type, fn);
    },
  };
  body.ownerDocument = document;
  bar.ownerDocument = document;
  barInner.ownerDocument = document;
  statusSlot.ownerDocument = document;
  Object.values(extraElements).forEach(el => {
    if (el) el.ownerDocument = document;
  });

  return { document, body, bar, statusSlot, makeEl };
}

function loadWorkbenchShell({ fakeTimers = false } = {}) {
  const dom = createFakeDom();
  const scheduled = [];
  let now = 1000;
  let nextTimerId = 1;

  const setTimeoutFn = fakeTimers
    ? (fn, ms) => {
        const id = nextTimerId++;
        scheduled.push({ id, fn, at: now + Math.max(0, Number(ms) || 0), cleared: false });
        return id;
      }
    : setTimeout;
  const clearTimeoutFn = fakeTimers
    ? id => {
        const item = scheduled.find(t => t.id === id);
        if (item) item.cleared = true;
      }
    : clearTimeout;

  function advance(ms) {
    now += ms;
    while (true) {
      const due = scheduled
        .filter(t => !t.cleared && t.at <= now)
        .sort((a, b) => a.at - b.at)[0];
      if (!due) break;
      due.cleared = true;
      due.fn();
    }
  }

  const windowObj = {
    document: dom.document,
    location: { origin: 'http://127.0.0.1:8000', pathname: '/static/pages/projects.html', href: 'http://127.0.0.1:8000/static/pages/projects.html' },
    addEventListener() {},
    removeEventListener() {},
    getComputedStyle: () => ({ display: 'block', visibility: 'visible' }),
    requestAnimationFrame: cb => cb(),
    setTimeout: setTimeoutFn,
    clearTimeout: clearTimeoutFn,
    Date: fakeTimers ? { now: () => now } : Date,
    matchMedia: () => ({ matches: false }),
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} },
  };
  windowObj.window = windowObj;
  windowObj.self = windowObj;
  windowObj.top = windowObj;
  windowObj.parent = windowObj;

  const sandbox = {
    window: windowObj,
    self: windowObj,
    document: dom.document,
    location: windowObj.location,
    console,
    setTimeout: setTimeoutFn,
    clearTimeout: clearTimeoutFn,
    requestAnimationFrame: cb => cb(),
    Date: windowObj.Date,
    URL,
    URLSearchParams,
    CustomEvent: class CustomEvent { constructor(type, init = {}) { this.type = type; this.detail = init.detail; } },
  };
  vm.runInNewContext(read('web/js/core/workbench-shell.js'), sandbox, { filename: 'workbench-shell.js' });
  return { window: windowObj, dom, advance, bus: windowObj.GWTopbarStatus };
}

test('AC1/AC5/AC6 静态门禁：旧浮窗 DOM/CSS 与 9 处原生 alert 已清零且豁免边界完好', () => {
  const projectsHtml = read('web/pages/projects.html');
  const workflowHtml = read('web/pages/workflow.html');
  const assetsHtml = read('web/pages/assets.html');
  assert.doesNotMatch(projectsHtml, /id="workbenchToastContainer"/);
  assert.doesNotMatch(workflowHtml, /id="toastBanner"/);
  assert.doesNotMatch(assetsHtml, /class="asset-organize-toast"/);

  const projectsCtrl = [
    'web/js/modules/projects/shared.js',
    'web/js/controllers/projects-controller.js',
  ].map(read).join('\n');
  assert.match(projectsCtrl, /window\.GWTopbarStatus/);
  assert.match(projectsCtrl, /bus\.announce\(text, \{ phase: 'done', tone, durationMs: 3600 \}\)/);
  assert.match(projectsCtrl, /\bshowToast\s*[,}]/, '保留 projects-controller.js 的 showToast 导出');
  assert.doesNotMatch(projectsCtrl, /workbenchToastContainer/);

  const workflowCtrl = [
    'web/js/modules/workflow/workflow-state.js',
    'web/js/modules/workflow/workflow-normalize.js',
    'web/js/modules/workflow/workflow-catalog.js',
    'web/js/modules/workflow/workflow-comfy-bridge.js',
    'web/js/modules/workflow/workflow-editor.js',
    'web/js/modules/workflow/workflow-media.js',
    'web/js/modules/workflow/workflow-canvas.js',
    'web/js/modules/workflow/workflow-runner.js',
    'web/js/modules/workflow/workflow-import.js',
    'web/js/modules/workflow/workflow-events.js',
    'web/js/controllers/workflow-controller.js',
  ].map(read).join('\n');
  assert.match(workflowCtrl, /GWTopbarStatus/);
  assert.match(workflowCtrl, /bus\.announce\(/);
  assert.doesNotMatch(workflowCtrl, /getElementById\(['"]toastBanner['"]\)/);

  const shellJs = read('web/js/core/workbench-shell.js');
  assert.doesNotMatch(shellJs, /gwComfyNotice/);
  assert.doesNotMatch(shellJs, /typeof window\.showToast === ['"]function['"]/);

  const prodCtrl = readProductionControllerBundle();
  const sbCtrl = read('web/js/controllers/storyboard-controller.js');
  const collabCtrl = read('web/js/controllers/collab-controller.js');
  const homeCtrl = read('web/js/controllers/home-controller.js');
  assert.doesNotMatch(prodCtrl, /\b(?:window\.)?alert\s*\(/, 'production-controller 不得包含裸 alert 或 window.alert');
  assert.doesNotMatch(sbCtrl, /\b(?:window\.)?alert\s*\(/, 'storyboard-controller 不得包含裸 alert 或 window.alert');
  assert.doesNotMatch(collabCtrl, /\b(?:window\.)?alert\s*\(/, 'collab-controller 不得包含裸 alert 或 window.alert');
  assert.doesNotMatch(homeCtrl, /\b(?:window\.)?alert\s*\(/, 'home-controller 不得包含裸 alert 或 window.alert');
  assert.doesNotMatch(homeCtrl, /onclick="alert\(/);
  assert.match(homeCtrl, /data-prompt-source-verify/);

  const designCss = read('web/css/base/hardware-design-system.css');
  const assetMgrCss = read('web/css/pages/asset-manager.css');
  const assetReviewCss = read('web/css/pages/asset-review.css');
  assert.doesNotMatch(designCss, /\.topbar-toast-active|\.toast-banner|#toastBanner|\.asset-organize-toast/);
  assert.doesNotMatch(assetMgrCss, /\.asset-organize-toast/);
  assert.match(designCss, /\.production-toast/, '保留独立打开子页的 .production-toast 亮色兜底');
  assert.match(assetReviewCss, /\.asset-review-toast/, '保留 asset-review.css 独立打开兜底样式');

  // AC6 豁免面保持完整
  const assetMgrJs = read('web/js/modules/asset-manager.js');
  assert.match(assetMgrJs, /function showAssetNotice\s*\(/);
  assert.match(homeCtrl, /function showAuraUploadNotice\s*\(/);
});

test('AC5 真实运行：workbench-shell priority:low 高保护态不覆盖 danger/action 且返回当前代际哨兵防止 L3 双弹', () => {
  const { bus, dom, advance } = loadWorkbenchShell({ fakeTimers: true });
  const dangerGen = bus.announce('保存失败：磁盘只读', { phase: 'done', tone: 'danger', durationMs: 5200 });
  assert.equal(typeof dangerGen, 'number');
  assert.equal(bus.snapshot().text, '保存失败：磁盘只读');

  // 活跃 danger 期间，低优先级热键提示不得覆盖，且必须返回非空当前代际
  const suppressedGen = bus.announce('快捷键已切换', { phase: 'done', tone: 'info', durationMs: 1800, priority: 'low' });
  assert.equal(suppressedGen, dangerGen, '被拦截时返回当前 generation 哨兵而非 null');
  assert.equal(bus.snapshot().text, '保存失败：磁盘只读');
  assert.equal(bus.snapshot().tone, 'danger');

  // 5200ms 结算回空闲后，priority:low 恢复正常播报并在 1800ms 回空闲
  advance(5250);
  assert.equal(bus.snapshot().phase, 'idle');

  const lowGen = bus.announce('快捷键已切换', { phase: 'done', tone: 'info', durationMs: 1800, priority: 'low' });
  assert.ok(lowGen > dangerGen);
  assert.equal(bus.snapshot().text, '快捷键已切换');
  advance(1850);
  assert.equal(bus.snapshot().phase, 'idle');

  // 活跃 action 态同样拦截 priority:low
  const actionGen = bus.announce('已移动 2 项', {
    phase: 'done',
    tone: 'success',
    durationMs: 8000,
    action: { label: '撤销', onClick() {} },
  });
  const suppressedDuringAction = bus.announce('低优提示', { phase: 'done', tone: 'info', durationMs: 1800, priority: 'low' });
  assert.equal(suppressedDuringAction, actionGen);
  assert.equal(bus.snapshot().text, '已移动 2 项');
  assert.ok(dom.bar.querySelector('.gw-topbar-action-btn'), '撤销按钮仍存在');
});

test('AC3/B3 真实运行：悬停/聚焦暂停恢复（6500ms/9000ms 超阈）、progress 挂起、btn.remove() 聚焦释放与 clear/代际作废', () => {
  const { bus, dom, advance } = loadWorkbenchShell({ fakeTimers: true });

  // 1. 悬停暂停超过 6500ms（大于 6200ms 报错档位）不提前回空闲，离开后按剩余时长准确回空闲
  bus.announce('409 版本冲突：内容已被更新', { phase: 'done', tone: 'danger', durationMs: 6200 });
  advance(1200);
  dom.bar.dispatchEvent({ type: 'mouseenter', target: dom.bar });
  advance(6500);
  assert.equal(bus.snapshot().phase, 'done', '悬停期间超过 6500ms 不得提前回空闲');
  assert.equal(bus.snapshot().text, '409 版本冲突：内容已被更新');
  dom.bar.dispatchEvent({ type: 'mouseleave', target: dom.bar });
  advance(4900);
  assert.equal(bus.snapshot().phase, 'done', '恢复计时未满剩余 5000ms 前保持活跃');
  advance(200);
  assert.equal(bus.snapshot().phase, 'idle', '剩余时长耗尽后准确回空闲');

  // 2. 动作按钮聚焦暂停超过 9000ms（大于 8000ms 显式动作档位）不提前回空闲，失焦后恢复结算
  let navClicked = 0;
  bus.announce('未配置视觉模型，请前往设置', {
    phase: 'done',
    tone: 'danger',
    durationMs: 8000,
    action: { label: '前往设置', onClick() { navClicked += 1; } },
  });
  const navBtn = dom.bar.querySelector('.gw-topbar-action-btn');
  assert.ok(navBtn, '顶栏已渲染「前往设置」动作按钮');
  advance(1000);
  navBtn.focus();
  dom.bar.dispatchEvent({ type: 'focusin', target: navBtn });
  advance(9000);
  assert.equal(bus.snapshot().phase, 'done', '聚焦期间超过 9000ms 不得提前回空闲');
  navBtn.blur();
  dom.bar.dispatchEvent({ type: 'focusout', target: navBtn });
  advance(7100);
  assert.equal(bus.snapshot().phase, 'idle', '失焦后按剩余时长准确回空闲');
  assert.equal(navClicked, 0);

  // 3. progress 阶段挂起超过 9500ms 不提前标就绪或回空闲
  const progGen = bus.announce('正在生成分镜...', { phase: 'progress', tone: 'info' });
  advance(9500);
  assert.equal(bus.snapshot().phase, 'progress', 'progress 阶段不得自动提前结束');
  assert.equal(bus.snapshot().generation, progGen);

  // 4. 动作按钮聚焦后点击触发 btn.remove()，focus 锁自动释放且后续 done 正常回空闲
  let undone = 0;
  bus.announce('已移动 1 个素材', {
    phase: 'done',
    tone: 'success',
    durationMs: 4200,
    action: {
      label: '撤销',
      onClick() {
        undone += 1;
        bus.announce('已撤销上次整理', { phase: 'done', tone: 'info', durationMs: 4200 });
      },
    },
  });
  const actionBtn = dom.bar.querySelector('.gw-topbar-action-btn');
  assert.ok(actionBtn, '顶栏已渲染内联撤销按钮');
  actionBtn.focus();
  assert.equal(dom.document.activeElement, actionBtn);
  actionBtn.click();
  assert.equal(undone, 1);
  assert.equal(bus.snapshot().text, '已撤销上次整理');
  assert.equal(dom.bar.querySelector('.gw-topbar-action-btn'), null, '旧动作按钮已卸载');
  advance(4250);
  assert.equal(bus.snapshot().phase, 'idle', 'btn.remove() 后未锁死自动结算计时器');

  // 5. clear() / 新代际覆写后旧定时器与旧动作按钮作废，不再产生副作用
  let staleClicked = 0;
  bus.announce('待清理动作', {
    phase: 'done',
    tone: 'info',
    durationMs: 4200,
    action: { label: '撤销', onClick() { staleClicked += 1; } },
  });
  const staleBtn = dom.bar.querySelector('.gw-topbar-action-btn');
  bus.clear();
  assert.equal(bus.snapshot().phase, 'idle');
  assert.equal(dom.bar.querySelector('.gw-topbar-action-btn'), null);
  assert.equal(staleClicked, 0);
  // 即使旧引用存在，其不再挂载在 bar 内
  assert.equal(staleBtn.parentNode, null);
});

test('AC5/B3 真实运行：context-hotkeys 就绪顶栏 priority:low、旧 L3 浮窗即时清零、独立页降级与卸载作废', () => {
  // 场景 1：先无顶栏产生 L3 浮窗，随后顶栏就绪再按快捷键 → 旧 L3 浮窗即时清理，绝不残留
  const env = loadWorkbenchShell({ fakeTimers: true });
  const savedBus = env.window.GWTopbarStatus;
  env.window.GWTopbarStatus = null;
  const hotkeySandbox = {
    window: env.window,
    document: env.dom.document,
    console,
    setTimeout: env.window.setTimeout,
    clearTimeout: env.window.clearTimeout,
  };
  vm.runInNewContext(read('web/js/core/context-hotkeys.js'), hotkeySandbox, { filename: 'context-hotkeys.js' });

  let called = 0;
  env.window.ContextHotkeys.configure({
    focusToolbar() {
      called += 1;
      return true;
    },
  });
  const pressCtrlK = () => env.dom.document.body.dispatchEvent({
    type: 'keydown',
    key: 'k',
    ctrlKey: true,
    metaKey: false,
    altKey: false,
    shiftKey: false,
    repeat: false,
    isComposing: false,
    defaultPrevented: false,
    target: env.dom.body,
    preventDefault() { this.defaultPrevented = true; },
  });

  pressCtrlK();
  assert.equal(called, 1);
  assert.ok(env.dom.document.querySelector('.context-hotkey-feedback'), '无顶栏时先降级 L3 浮窗');

  // 顶栏挂载就绪并进入 danger 高保护态后按 Ctrl+K：即时清理旧 L3 浮窗且不覆盖 danger
  env.window.GWTopbarStatus = savedBus;
  env.bus.announce('严重错误', { phase: 'done', tone: 'danger', durationMs: 5200 });
  pressCtrlK();
  assert.equal(called, 2);
  assert.equal(env.bus.snapshot().text, '严重错误', '活跃 danger 不被热键覆盖');
  assert.equal(env.dom.document.querySelector('.context-hotkey-feedback'), null, '顶栏就绪后旧 L3 浮窗已即时清理');

  // 等 danger 结算后再按 Ctrl+K，顶栏正常播报 1800ms
  env.advance(5250);
  pressCtrlK();
  assert.equal(env.bus.snapshot().text, '已聚焦上下文工具栏');
  env.advance(1850);
  assert.equal(env.bus.snapshot().phase, 'idle');

  // 卸载/取消配置后快捷键作废，不再触发回调或弹窗
  env.window.ContextHotkeys.configure(null);
  pressCtrlK();
  assert.equal(called, 3, 'configure(null) 后不再触发 focusToolbar');
  assert.equal(env.bus.snapshot().phase, 'idle');
  assert.equal(env.dom.document.querySelector('.context-hotkey-feedback'), null);
});

test('AC2/B1/B3 真实运行：episode-pipeline.js toast() 实测 error=true danger/6200ms、正常 5200ms、progress 识别与独立页兜底', () => {
  const epSrc = readEpisodePipelineBundle();
  const resolveSrc = extractFunctionSource(epSrc, 'resolveReadyTopbarBus');
  const toastSrc = extractFunctionSource(epSrc, 'toast');

  const announced = [];
  let busReady = true;
  const fallbackEl = { textContent: '', className: '' };
  const state = { toastTimer: null };
  const timers = [];
  const win = {
    GWTopbarStatus: {
      snapshot: () => (busReady ? { phase: 'idle', idleText: '准备就绪' } : null),
      classify: (text) => (/正在|生成中/.test(text) ? { phase: 'progress', tone: 'info' } : { phase: 'done', tone: 'info' }),
      announce: (text, opts) => {
        announced.push({ text, opts });
        return announced.length;
      },
    },
    setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length; },
    clearTimeout() {},
  };
  win.window = win;
  win.parent = win;
  win.top = win;

  const factory = new Function('window', 'q', 'state', `${resolveSrc}\n${toastSrc}\nreturn { resolveReadyTopbarBus, toast };`);
  const { toast } = factory(win, (sel) => (sel === '#episodeToast' ? fallbackEl : null), state);

  // 1. 报错路径（P3 变异改坏 tone='info' 时此处必红）
  toast('409 版本冲突：内容已被更新', true);
  assert.equal(announced.length, 1);
  assert.equal(announced[0].text, '409 版本冲突：内容已被更新');
  assert.equal(announced[0].opts.tone, 'danger', 'episode-pipeline error=true 必须标 danger');
  assert.equal(announced[0].opts.phase, 'done');
  assert.equal(announced[0].opts.durationMs, 6200, 'episode-pipeline error=true 必须为 6200ms');

  // 2. 进行中路径
  toast('正在生成分镜脚本...', false);
  assert.equal(announced[1].opts.phase, 'progress');
  assert.equal(announced[1].opts.tone, 'info');
  assert.equal(announced[1].opts.durationMs, 5200);

  // 3. 常规完成路径
  toast('保存成功', false);
  assert.equal(announced[2].opts.phase, 'done');
  assert.equal(announced[2].opts.tone, 'info');
  assert.equal(announced[2].opts.durationMs, 5200);

  // 4. 独立页模式（无就绪顶栏）回退至 #episodeToast
  busReady = false;
  toast('独立页报错 500', true);
  assert.equal(announced.length, 3, '无就绪顶栏时不得误调 announce');
  assert.equal(fallbackEl.textContent, '独立页报错 500');
  assert.equal(fallbackEl.className, 'episode-toast visible error');
  assert.equal(timers[timers.length - 1]?.ms, 6200);
});

test('AC3/B1/B4 真实运行：assets-controller showShellOrganizeToast（纯撤销 4200ms vs 显式动作 8000ms + 回调透传）、organize.js 与 asset-manager skipTopbar', () => {
  // 1. 真实运行 assets-controller.js 的 showShellOrganizeToast（P4 action:null 与 B4 durationMs 偏差必红）
  const assetsSrc = read('web/js/controllers/assets-controller.js');
  const showToastSrc = extractFunctionSource(assetsSrc, 'showShellOrganizeToast');
  const announced = [];
  let undoCount = 0;
  let customActionCount = 0;
  const win = {
    GWTopbarStatus: {
      snapshot: () => ({ phase: 'idle' }),
      announce: (text, opts) => { announced.push({ text, opts }); return announced.length; },
    },
  };
  const showShellOrganizeToast = new Function(
    'window',
    'organizeBridge',
    `${showToastSrc}\nreturn showShellOrganizeToast;`
  )(win, () => ({ undoLast() { undoCount += 1; } }));

  // 1a. 纯撤销：必须 4200ms（R3 §2 #5），且 action.label==='撤销'、onClick 可触发 undoLast
  showShellOrganizeToast('已移动 2 个素材', true);
  assert.equal(announced.length, 1);
  assert.equal(announced[0].opts.durationMs, 4200, '纯撤销提示必须遵循 R3 §2 #5 为 4200ms');
  assert.equal(announced[0].opts.tone, 'info');
  assert.ok(announced[0].opts.action, 'undoable=true 必须透传撤销 action 对象（P4 反假护栏）');
  assert.equal(announced[0].opts.action.label, '撤销');
  assert.equal(typeof announced[0].opts.action.onClick, 'function');
  announced[0].opts.action.onClick();
  assert.equal(undoCount, 1, '点击撤销按钮回调必须真实调用 organizeBridge().undoLast()');

  // 1b. 显式动作（qin-823 前往设置）：必须 8000ms、tone==='danger'、onClick 透传
  showShellOrganizeToast('尚未配置可用的 VLM 视觉模型', false, {
    label: '前往设置',
    onClick() { customActionCount += 1; },
  });
  assert.equal(announced.length, 2);
  assert.equal(announced[1].opts.durationMs, 8000, '显式 action 提示必须为 8000ms');
  assert.equal(announced[1].opts.tone, 'danger');
  assert.equal(announced[1].opts.action?.label, '前往设置');
  announced[1].opts.action.onClick();
  assert.equal(customActionCount, 1);

  // 2. 真实运行 organize.js 的 resolveOrganizeTopbarBus + showAssetOrganizeToast
  const orgSrc = ['web/js/modules/asset-manager/organize.js', 'web/js/modules/asset-manager/organize-batch-ops.js', 'web/js/modules/asset-manager/organize-boards-render.js', 'web/js/modules/asset-manager/organize-boards.js', 'web/js/modules/asset-manager/organize-dialogs.js', 'web/js/modules/asset-manager/organize-folders-actions.js', 'web/js/modules/asset-manager/organize-folders-render.js', 'web/js/modules/asset-manager/organize-folders.js', 'web/js/modules/asset-manager/organize-libraries-render.js', 'web/js/modules/asset-manager/organize-libraries.js', 'web/js/modules/asset-manager/organize-projects.js', 'web/js/modules/asset-manager/organize-prompts.js', 'web/js/modules/asset-manager/organize-state.js'].map((rel) => read(rel)).join('\n');
  assert.doesNotMatch(orgSrc, /assetOrganizeToastTimer/);
  const orgResolveSrc = extractFunctionSource(orgSrc, 'resolveOrganizeTopbarBus');
  const orgToastSrc = extractFunctionSource(orgSrc, 'showAssetOrganizeToast');
  const orgAnnounced = [];
  let orgUndoCount = 0;
  let fallbackStatus = '';
  const orgParent = {
    GWTopbarStatus: {
      snapshot: () => ({ phase: 'idle' }),
      announce: (text, opts) => { orgAnnounced.push({ text, opts }); return orgAnnounced.length; },
    },
  };
  const orgWin = { parent: orgParent, top: orgParent };
  orgWin.window = orgWin;
  const showAssetOrganizeToast = new Function(
    'window',
    'assetOrganizeUndoLast',
    'setStatus',
    `${orgResolveSrc}\n${orgToastSrc}\nreturn showAssetOrganizeToast;`
  )(orgWin, () => { orgUndoCount += 1; }, (msg) => { fallbackStatus = msg; });

  showAssetOrganizeToast('已重命名文件夹为「分镜」', { undoable: true });
  assert.equal(orgAnnounced.length, 1);
  assert.equal(orgAnnounced[0].opts.durationMs, 4200);
  assert.equal(orgAnnounced[0].opts.action?.label, '撤销');
  orgAnnounced[0].opts.action.onClick();
  assert.equal(orgUndoCount, 1);
  assert.equal(fallbackStatus, '');

  // 3. 真实运行 asset-manager.js 的 setStatus skipTopbar 守卫
  const assetMgrSrc = read('web/js/modules/asset-manager.js');
  const setStatusSrc = extractFunctionSource(assetMgrSrc, 'setStatus');
  let topbarSent = 0;
  let currentStatusText = '';
  const statusEl = { textContent: '', hidden: false, style: {}, attrs: {}, setAttribute(k, v) { this.attrs[k] = v; }, removeAttribute(k) { delete this.attrs[k]; } };
  const setStatus = new Function(
    'currentStatusElement',
    'announceTopbarStatus',
    'resolveEffectiveStatusText',
    'resolveEffectiveStatusOptions',
    'currentStatusText',
    'activeTab',
    'currentIndexState',
    'document',
    'window',
    `${setStatusSrc}\nreturn setStatus;`
  )(
    () => statusEl,
    () => { topbarSent += 1; return true; },
    (t) => String(t ?? ''),
    (_t, opts) => opts,
    currentStatusText,
    'mine',
    '',
    { body: { classList: { contains: () => false } } },
    {},
  );
  setStatus('已删除文件夹「测试」', { skipTopbar: true });
  assert.equal(topbarSent, 0, 'skipTopbar:true 必须阻止同 tick 覆写顶栏撤销按钮');
  setStatus('普通状态同步');
  assert.equal(topbarSent, 1, '未传 skipTopbar 时正常上报顶栏');
});

test('AC1/AC4/B3 真实运行：projects-controller / task-center / governance 顶栏桥接与 403/409/500 失败态 danger 播报', () => {
  // 1. projects-controller.js showToast 真实运行
  const projSrc = read('web/js/modules/projects/shared.js');
  const projToastSrc = extractFunctionSource(projSrc, 'showToast');
  const projCalls = [];
  const projWin = {
    GWTopbarStatus: {
      snapshot: () => ({ phase: 'idle' }),
      announce: (text, opts) => { projCalls.push({ text, opts }); return projCalls.length; },
    },
  };
  const projShowToast = new Function('window', `${projToastSrc}\nreturn showToast;`)(projWin);
  projShowToast('保存失败（403）：无权修改归档项目', 'danger');
  assert.equal(projCalls[0].opts.tone, 'danger');
  assert.equal(projCalls[0].opts.durationMs, 3600);
  projShowToast('项目信息已保存', 'success');
  assert.equal(projCalls[1].opts.tone, 'success');

  // 2. governance.js showToast 真实运行（含就绪桥接与独立页兜底）
  const govSrc = read('web/js/modules/governance.js');
  const govResolveSrc = extractFunctionSource(govSrc, 'resolveReadyTopbarBus');
  const govToastSrc = extractFunctionSource(govSrc, 'showToast');
  const govCalls = [];
  let govReady = true;
  const govFallback = { textContent: '', style: {}, classList: { add() {}, remove() {} } };
  const govParent = {
    GWTopbarStatus: {
      snapshot: () => (govReady ? { phase: 'idle' } : null),
      announce: (text, opts) => { govCalls.push({ text, opts }); return govCalls.length; },
    },
  };
  const govWin = { parent: govParent, top: govParent };
  govWin.window = govWin;
  const govShowToast = new Function(
    'window',
    'q',
    'toastTimer',
    'setTimeout',
    'clearTimeout',
    `${govResolveSrc}\n${govToastSrc}\nreturn showToast;`
  )(govWin, () => govFallback, 0, () => 1, () => {});
  govShowToast('治理接口异常 500：数据库不可用', true);
  assert.equal(govCalls.length, 1);
  assert.equal(govCalls[0].opts.tone, 'danger');
  assert.equal(govCalls[0].opts.phase, 'done');
  govReady = false;
  govShowToast('独立页提示', false);
  assert.equal(govFallback.textContent, '独立页提示');

  // 3. task-center.js showToast 真实运行
  const tcSrc = read('web/js/modules/task-center.js');
  const tcResolveSrc = extractFunctionSource(tcSrc, 'resolveReadyTopbarBus');
  const tcToastSrc = extractFunctionSource(tcSrc, 'showToast');
  const tcCalls = [];
  const tcParent = {
    GWTopbarStatus: {
      snapshot: () => ({ phase: 'idle' }),
      announce: (text, opts) => { tcCalls.push({ text, opts }); return tcCalls.length; },
    },
  };
  const tcWin = { parent: tcParent, top: tcParent };
  tcWin.window = tcWin;
  const tcShowToast = new Function(
    'window',
    'q',
    'state',
    'setTimeout',
    'clearTimeout',
    `${tcResolveSrc}\n${tcToastSrc}\nreturn showToast;`
  )(tcWin, () => null, { toastTimer: 0 }, () => 1, () => {});
  tcShowToast('取消任务失败（409）：任务已结束', 'error');
  assert.equal(tcCalls.length, 1);
  assert.equal(tcCalls[0].opts.tone, 'danger');
  assert.equal(tcCalls[0].opts.phase, 'done');
});

const PYTHON_COMMAND = process.env.PYTHON || 'python';
const CHROMIUM_PREFLIGHT_PY = String.raw`import importlib.util
missing = [name for name in ('fastapi', 'playwright', 'gw') if importlib.util.find_spec(name) is None]
if missing:
    raise SystemExit('缺少真实浏览器验收依赖: ' + ', '.join(missing))`;

const CHROMIUM_VERIFY_PY = String.raw`import asyncio, json, os, sys, tempfile
from pathlib import Path
from urllib.parse import urlsplit

TMP_DIR = tempfile.TemporaryDirectory(prefix="gw-qin821-chromium-")
TMP_ROOT = Path(TMP_DIR.name)
(TMP_ROOT / "data" / "auth").mkdir(parents=True, exist_ok=True)
(TMP_ROOT / "video").mkdir(parents=True, exist_ok=True)
os.environ.update({
    "GW_RUNTIME_MODE": "test",
    "GW_AUTH_MODE": "local",
    "GW_DATA_DIR": str(TMP_ROOT / "data"),
    "GW_LOCAL_AUTH_DB": str(TMP_ROOT / "data" / "auth" / "auth.sqlite3"),
    "GW_VIDEO_DIR": str(TMP_ROOT / "video"),
    "GW_DISABLE_AGENT_INTEGRATION": "1",
})

from fastapi.testclient import TestClient
from playwright.async_api import async_playwright
from gw.api.app import create_app

ORIGIN = "http://testserver"
PAGES = [
    ("projects", "/static/pages/projects.html"),
    ("production", "/static/pages/production.html"),
    ("storyboard", "/static/pages/storyboard.html"),
    ("assets", "/static/pages/assets.html"),
    ("collab", "/static/pages/collab.html"),
    ("workflow", "/static/pages/workflow.html"),
    ("settings", "/static/pages/settings.html"),
]
WIDTHS = [724, 900, 1440, 1920]
THEMES = ["dark", "light"]

async def main():
    app = create_app()
    client = TestClient(app)
    results = []
    async with async_playwright() as p:
        browser = await p.chromium.launch(headless=True)
        context = await browser.new_context(viewport={"width": 1440, "height": 900})

        async def handle_route(route):
            req = route.request
            parts = urlsplit(req.url)
            if f"{parts.scheme}://{parts.netloc}" != ORIGIN:
                await route.abort()
                return
            path = parts.path + (f"?{parts.query}" if parts.query else "")
            if parts.path == "/api/auth/me":
                await route.fulfill(status=200, headers={"content-type": "application/json"}, body=json.dumps({
                    "auth_mode": "local", "oidc_ready": False, "authenticated": True,
                    "principal": {"user_id": "qin821-audit", "username": "qin821-audit", "role": "admin"},
                    "login_available": False, "logout_available": False, "release_authorized": False,
                    "trusted_local": {"enabled": False, "established": False, "mode": "disabled"},
                }).encode("utf-8"))
                return
            headers = {k: v for k, v in req.headers.items() if k.lower() not in ("host", "content-length")}
            headers.setdefault("Authorization", "Bearer cleanroom-test")
            headers.setdefault("X-User-Role", "admin")
            headers.setdefault("X-User-Id", "qin821-audit")
            try:
                body = req.post_data_buffer
            except Exception:
                body = None
            try:
                resp = client.request(req.method, path, headers=headers, content=body)
                resp_headers = {k: v for k, v in resp.headers.items() if k.lower() not in ("content-encoding", "transfer-encoding", "content-length")}
                await route.fulfill(status=resp.status_code, headers=resp_headers, body=resp.content)
            except Exception as exc:
                await route.fulfill(status=500, headers={"content-type": "application/json"}, body=json.dumps({"error": str(exc)}).encode("utf-8"))

        await context.route(f"{ORIGIN}/**", handle_route)
        page = await context.new_page()

        for slug, route_path in PAGES:
            await page.set_viewport_size({"width": 1440, "height": 900})
            await page.goto(f"{ORIGIN}{route_path}", wait_until="domcontentloaded", timeout=30000)
            await page.wait_for_function("() => Boolean(window.GWTopbarStatus && window.GWTopbarStatus.snapshot && window.GWTopbarStatus.snapshot() !== null && document.querySelector('[data-gw-topbar-status]'))", timeout=15000)
            for theme in THEMES:
                await page.evaluate("(t) => { document.documentElement.setAttribute('data-theme', t); document.documentElement.dataset.theme = t; }", theme)
                for width in WIDTHS:
                    await page.set_viewport_size({"width": width, "height": 900})
                    await page.evaluate("() => { window.dispatchEvent(new Event('resize')); return new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))); }")
                    await page.wait_for_function("() => { const s = document.querySelector('.gw-topbar-msg-slot'); return Boolean(s && getComputedStyle(s).display !== 'none'); }", timeout=5000)
                    probe = await page.evaluate("""() => {
                        window.__qin821Clicked = false;
                        const bus = window.GWTopbarStatus;
                        bus.clear();
                        const gen = bus.announce('顶栏统一实测告警：动作已阻塞', {
                            phase: 'done',
                            tone: 'danger',
                            durationMs: 8000,
                            action: { label: '撤销', onClick() { window.__qin821Clicked = true; } }
                        });
                        const supGen = bus.announce('低优热键不应覆盖', {
                            phase: 'done',
                            tone: 'info',
                            durationMs: 1800,
                            priority: 'low'
                        });
                        const bar = document.querySelector('[data-gw-topbar-bar]') || document.querySelector('[data-gw-topbar-status]');
                        const statusEl = document.querySelector('[data-gw-topbar-status]') || bar;
                        const textEl = statusEl?.querySelector('[data-gw-topbar-runner]') || statusEl;
                        const btn = document.querySelector('.gw-topbar-action-btn');
                        const legacyCount = document.querySelectorAll('#workbenchToastContainer, #toastBanner, .asset-organize-toast, .context-hotkey-feedback').length;

                        const parseRgb = (s) => {
                            const m = String(s || '').match(/rgba?\\((\\d+),\\s*(\\d+),\\s*(\\d+)(?:,\\s*([\\d.]+))?\\)/);
                            if (!m) return null;
                            return [Number(m[1]), Number(m[2]), Number(m[3]), m[4] === undefined ? 1 : Number(m[4])];
                        };
                        const getEffectiveBg = (el) => {
                            let cur = el;
                            while (cur) {
                                const c = parseRgb(getComputedStyle(cur).backgroundColor);
                                if (c && c[3] > 0.05) return c;
                                cur = cur.parentElement;
                            }
                            return document.documentElement.getAttribute('data-theme') === 'light' ? [255,255,255,1] : [11,13,18,1];
                        };
                        const lum = ([r,g,b]) => {
                            const f = (v) => { const x = v / 255; return x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4); };
                            return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
                        };
                        const fg = parseRgb(getComputedStyle(textEl).color) || [255,255,255,1];
                        const bg = getEffectiveBg(bar);
                        const l1 = lum(fg), l2 = lum(bg);
                        const contrast = Number(((Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05)).toFixed(2));

                        const textBeforeClick = (textEl?.textContent || '').trim();
                        const toneBeforeClick = bar?.getAttribute('data-gw-topbar-tone') || statusEl?.getAttribute('data-gw-topbar-tone') || '';
                        const hasBtn = Boolean(btn);
                        let focusable = false;
                        let activeDesc = '';
                        let btnDisplay = '';
                        if (btn) {
                            btnDisplay = getComputedStyle(btn).display + '/' + getComputedStyle(btn).visibility;
                            btn.focus();
                            focusable = document.activeElement === btn;
                            activeDesc = (document.activeElement?.tagName || '') + '#' + (document.activeElement?.id || '') + '.' + (document.activeElement?.className || '');
                            btn.click();
                        }
                        const overflow = document.documentElement.scrollWidth > window.innerWidth;
                        return {
                            text: textBeforeClick,
                            tone: toneBeforeClick,
                            lowProtected: supGen === gen,
                            legacyCount,
                            overflow,
                            scrollWidth: document.documentElement.scrollWidth,
                            innerWidth: window.innerWidth,
                            hasBtn,
                            focusable,
                            activeDesc,
                            btnDisplay,
                            clicked: Boolean(window.__qin821Clicked),
                            contrast,
                        };
                    }""")
                    results.append({"page": slug, "theme": theme, "width": width, **probe})
        await browser.close()
    TMP_DIR.cleanup()
    print("QIN821_CHROMIUM_JSON:" + json.dumps(results, ensure_ascii=False))

asyncio.run(main())`;

test('AC6/B2 真实无头 Chromium 四宽（724/900/1440/1920）× 双主题 × 7 页面行为验证与零残留回读', async (t) => {
  const pre = spawnSync(PYTHON_COMMAND, ['-c', CHROMIUM_PREFLIGHT_PY], {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: 30_000,
  });
  if (pre.status !== 0) {
    t.skip(`当前环境未安装 fastapi/playwright/gw（${(pre.stderr || pre.stdout || '').trim()}），跳过真实 Chromium 用例`);
    return;
  }

  const out = await new Promise((resolve, reject) => {
    const child = spawn(PYTHON_COMMAND, ['-u', '-'], {
      cwd: ROOT,
      env: {
        ...process.env,
        PYTHONIOENCODING: 'utf-8',
        PYTHONUTF8: '1',
        PYTHONDONTWRITEBYTECODE: '1',
        GW_RUNTIME_MODE: 'test',
        GW_AUTH_MODE: 'local',
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error('Chromium 实测超时 (120s)'));
    }, 120_000);
    child.stdout.on('data', chunk => { stdout += chunk.toString('utf8'); });
    child.stderr.on('data', chunk => { stderr += chunk.toString('utf8'); });
    child.on('error', err => { clearTimeout(timer); reject(err); });
    child.on('close', code => {
      clearTimeout(timer);
      if (code !== 0) reject(new Error(`Chromium 实测退出码 ${code}:\n${stderr}\n${stdout}`));
      else resolve(stdout);
    });
    child.stdin.write(CHROMIUM_VERIFY_PY);
    child.stdin.end();
  });

  const line = out.split(/\r?\n/).find(l => l.startsWith('QIN821_CHROMIUM_JSON:'));
  assert.ok(line, '必须输出 QIN821_CHROMIUM_JSON 回读数据');
  const rows = JSON.parse(line.slice('QIN821_CHROMIUM_JSON:'.length));
  assert.equal(rows.length, 56, '7 页面 × 2 主题 × 4 宽度 = 56 组回读');

  for (const row of rows) {
    const tag = `${row.page}/${row.theme}/${row.width}`;
    assert.match(row.text, /顶栏统一实测告警/, `${tag}: 顶栏必须渲染通知文案`);
    assert.equal(row.tone, 'danger', `${tag}: data-gw-topbar-tone 必须为 danger`);
    assert.equal(row.lowProtected, true, `${tag}: priority:low 不得覆盖活跃 danger`);
    assert.equal(row.legacyCount, 0, `${tag}: 旧漂浮 Toast 容器数必须为 0`);
    assert.equal(row.overflow, false, `${tag}: 无横向溢出 (scrollWidth=${row.scrollWidth}, innerWidth=${row.innerWidth})`);
    assert.equal(row.hasBtn, true, `${tag}: 顶栏动作按钮必须渲染`);
    assert.equal(row.focusable, true, `${tag}: 顶栏动作按钮必须可聚焦 (btn=${row.btnDisplay}, active=${row.activeDesc})`);
    assert.equal(row.clicked, true, `${tag}: 顶栏动作按钮点击回调必须生效`);
    assert.ok(row.contrast >= 4.5, `${tag}: 顶栏文案对比度须 >= 4.5:1，实际 ${row.contrast}`);
  }
  if (process.env.QIN821_PRINT_METRICS === '1') {
    const minDark = Math.min(...rows.filter(r => r.theme === 'dark').map(r => r.contrast));
    const minLight = Math.min(...rows.filter(r => r.theme === 'light').map(r => r.contrast));
    console.log(JSON.stringify({ total: rows.length, minDarkContrast: minDark, minLightContrast: minLight, legacyMax: Math.max(...rows.map(r => r.legacyCount)), overflowCount: rows.filter(r => r.overflow).length }));
  }
});

test('清单登记守护：qin-821-unified-topbar-notifications.test.mjs 已在 node-files.txt 唯一登记', () => {
  const list = read('tests/frontend/node-files.txt').split(/\r?\n/).map(s => s.trim()).filter(Boolean);
  const count = list.filter(line => line === 'tests/frontend/qin-821-unified-topbar-notifications.test.mjs').length;
  assert.equal(count, 1, '测试文件必须在 node-files.txt 中恰好登记 1 次');
});
