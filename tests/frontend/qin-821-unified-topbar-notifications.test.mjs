/**
 * Copyright 2026 qinxuedong (Gods-Workbench Authors)
 * SPDX-License-Identifier: FSL-1.1-Apache-2.0
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const ROOT = process.cwd();
const read = rel => fs.readFileSync(path.join(ROOT, rel), 'utf8');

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

  const projectsCtrl = read('web/js/controllers/projects-controller.js');
  assert.match(projectsCtrl, /window\.GWTopbarStatus/);
  assert.match(projectsCtrl, /bus\.announce\(text, \{ phase: 'done', tone, durationMs: 3600 \}\)/);
  assert.match(projectsCtrl, /\bshowToast\s*[,}]/, '保留 projects-controller.js 的 showToast 导出');
  assert.doesNotMatch(projectsCtrl, /workbenchToastContainer/);

  const workflowCtrl = read('web/js/controllers/workflow-controller.js');
  assert.match(workflowCtrl, /GWTopbarStatus/);
  assert.match(workflowCtrl, /bus\.announce\(/);
  assert.doesNotMatch(workflowCtrl, /getElementById\(['"]toastBanner['"]\)/);

  const shellJs = read('web/js/core/workbench-shell.js');
  assert.doesNotMatch(shellJs, /gwComfyNotice/);
  assert.doesNotMatch(shellJs, /typeof window\.showToast === ['"]function['"]/);

  const prodCtrl = read('web/js/controllers/production-controller.js');
  const sbCtrl = read('web/js/controllers/storyboard-controller.js');
  const collabCtrl = read('web/js/controllers/collab-controller.js');
  const homeCtrl = read('web/js/controllers/home-controller.js');
  assert.doesNotMatch(prodCtrl, /\bwindow\.alert\s*\(/);
  assert.doesNotMatch(sbCtrl, /\bwindow\.alert\s*\(/);
  assert.doesNotMatch(collabCtrl, /\bwindow\.alert\s*\(/);
  assert.doesNotMatch(homeCtrl, /\b(?:window\.)?alert\s*\(/);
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

test('AC3 真实运行：顶栏动作按钮聚焦后点击被 btn.remove() 卸载，focus 锁自动释放且后续 done 正常回空闲', () => {
  const { bus, dom, advance } = loadWorkbenchShell({ fakeTimers: true });
  let undone = false;
  bus.announce('已移动 1 个素材', {
    phase: 'done',
    tone: 'success',
    durationMs: 8000,
    action: {
      label: '撤销',
      onClick() {
        undone = true;
        bus.announce('已撤销上次整理', { phase: 'done', tone: 'info', durationMs: 4200 });
      },
    },
  });

  const actionBtn = dom.bar.querySelector('.gw-topbar-action-btn');
  assert.ok(actionBtn, '顶栏已渲染内联撤销按钮');
  actionBtn.focus();
  assert.equal(dom.document.activeElement, actionBtn);

  // 点击动作按钮：触发 btn.remove() 并播报后续完成提示
  actionBtn.click();
  assert.equal(undone, true);
  assert.equal(bus.snapshot().text, '已撤销上次整理');
  assert.equal(dom.bar.querySelector('.gw-topbar-action-btn'), null, '旧动作按钮已卸载');

  // 验证未陷入 focused=true 死锁：4200ms 后必须正常回到空闲
  advance(4250);
  assert.equal(bus.snapshot().phase, 'idle', 'btn.remove() 后未锁死自动结算计时器');
});

test('AC5 真实运行：context-hotkeys 有就绪顶栏时经 priority:low 上报且零浮窗，独立页降级 L3', () => {
  // 场景 1：顶栏就绪（即使处于 danger 高保护态）→ 绝不创建 .context-hotkey-feedback 浮窗
  const env = loadWorkbenchShell({ fakeTimers: true });
  env.bus.announce('严重错误', { phase: 'done', tone: 'danger', durationMs: 5200 });
  const hotkeySandbox = {
    window: env.window,
    document: env.dom.document,
    console,
    setTimeout: env.window.setTimeout,
    clearTimeout: env.window.clearTimeout,
  };
  vm.runInNewContext(read('web/js/core/context-hotkeys.js'), hotkeySandbox, { filename: 'context-hotkeys.js' });

  let called = false;
  env.window.ContextHotkeys.configure({
    focusToolbar() {
      called = true;
      return true;
    },
  });
  env.dom.document.body.dispatchEvent({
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
  assert.equal(called, true);
  assert.equal(env.bus.snapshot().text, '严重错误', '活跃 danger 不被热键覆盖');
  assert.equal(env.dom.document.querySelector('.context-hotkey-feedback'), null, '绝不回落创建 L3 浮窗');

  // 等 danger 结算后再按 Ctrl+K，顶栏正常播报 1800ms
  env.advance(5250);
  env.dom.document.body.dispatchEvent({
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
  assert.equal(env.bus.snapshot().text, '已聚焦上下文工具栏');
  env.advance(1850);
  assert.equal(env.bus.snapshot().phase, 'idle');

  // 场景 2：无顶栏独立页 → 降级创建 .context-hotkey-feedback 并在 1800ms 后移除
  const standaloneDom = createFakeDom();
  standaloneDom.statusSlot.remove();
  const timers = [];
  const standaloneWin = {
    document: standaloneDom.document,
    getComputedStyle: () => ({ display: 'block', visibility: 'visible' }),
    addEventListener() {},
    removeEventListener() {},
    setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length; },
    clearTimeout() {},
  };
  standaloneWin.window = standaloneWin;
  standaloneWin.parent = standaloneWin;
  standaloneWin.top = standaloneWin;
  vm.runInNewContext(read('web/js/core/context-hotkeys.js'), {
    window: standaloneWin,
    document: standaloneDom.document,
    console,
    setTimeout: standaloneWin.setTimeout,
    clearTimeout: standaloneWin.clearTimeout,
  }, { filename: 'context-hotkeys.js' });
  standaloneWin.ContextHotkeys.configure({ focusToolbar: () => true });
  standaloneDom.document.body.dispatchEvent({
    type: 'keydown',
    key: 'k',
    ctrlKey: true,
    metaKey: false,
    altKey: false,
    shiftKey: false,
    repeat: false,
    isComposing: false,
    defaultPrevented: false,
    target: standaloneDom.body,
    preventDefault() {},
  });
  const fb = standaloneDom.document.querySelector('.context-hotkey-feedback');
  assert.ok(fb, '无顶栏时降级为 L3 浮窗');
  assert.equal(fb.textContent, '已聚焦上下文工具栏');
  assert.equal(timers[0]?.ms, 1800);
});

test('AC3 源码与契约：assets-controller 3 参兼容 qin-823、asset-manager 同 tick skipTopbar 保护撤销按钮', () => {
  const assetsCtrl = read('web/js/controllers/assets-controller.js');
  assert.match(assetsCtrl, /function showShellOrganizeToast\s*\(\s*text\s*,\s*undoable\s*=\s*false\s*,\s*action\s*=\s*null\s*\)/);
  assert.match(assetsCtrl, /const resolvedAction = explicitAction \|\| \(undoable \?/);
  assert.match(assetsCtrl, /durationMs:\s*resolvedAction \? 8000 : 4200/);

  const assetMgr = read('web/js/modules/asset-manager.js');
  assert.match(assetMgr, /options\?\.skipTopbar\s*===\s*true/);
  const skipMatches = assetMgr.match(/\{\s*skipTopbar:\s*true\s*\}/g) || [];
  assert.ok(skipMatches.length >= 4, `asset-manager.js 至少 4 处同 tick setStatus 传 { skipTopbar: true }，实际 ${skipMatches.length}`);

  const organizeJs = read('web/js/modules/asset-manager/organize.js');
  assert.match(organizeJs, /function resolveOrganizeTopbarBus\s*\(/);
  assert.doesNotMatch(organizeJs, /assetOrganizeToastTimer/);
});

test('AC2/AC4 源码与契约：episode-pipeline / task-center / governance / asset-review 具备 L1/L2 就绪检测与 L3 独立页兜底', () => {
  for (const rel of [
    'web/js/modules/episode-pipeline.js',
    'web/js/modules/task-center.js',
    'web/js/modules/governance.js',
    'web/js/modules/asset-review.js',
  ]) {
    const src = read(rel);
    assert.match(src, /GWTopbarStatus/, `${rel} 接入 GWTopbarStatus`);
    assert.match(src, /snapshot\(\)\s*!==\s*null/, `${rel} 检查顶栏就绪态（snapshot() !== null）`);
  }
  const epJs = read('web/js/modules/episode-pipeline.js');
  assert.match(epJs, /error \? 6200 : 5200/, 'episode-pipeline 区分 danger 6200ms 与普通 5200ms');
  assert.match(epJs, /phase = classified\?\.phase === 'progress' \? 'progress' : 'done'/, 'episode-pipeline 自动识别进行中与完成态');
});

test('清单登记守护：qin-821-unified-topbar-notifications.test.mjs 已在 node-files.txt 唯一登记', () => {
  const list = read('tests/frontend/node-files.txt').split(/\r?\n/).map(s => s.trim()).filter(Boolean);
  const count = list.filter(line => line === 'tests/frontend/qin-821-unified-topbar-notifications.test.mjs').length;
  assert.equal(count, 1, '测试文件必须在 node-files.txt 中恰好登记 1 次');
});
