/**
 * Copyright 2026 qinxuedong (Gods-Workbench Authors)
 * SPDX-License-Identifier: FSL-1.1-Apache-2.0
 *
 * Licensed under the Functional Source License, Version 1.1, Apache 2.0
 * Future License (the "License"); you may not use this file except in
 * compliance with the License. You may obtain a copy of the License at
 *     https://fsl.software/
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

/**
 * QIN-820 / GitHub #1189：统一全站 9 页顶栏中心信息槽结构与中文标题、
 * 修复文案上偏与来回跳动并升级消息总线（AC1–AC6 + B1/C1 + 4.3 反向证伪）。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  cpSync, mkdtempSync, realpathSync, readFileSync, rmSync, writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {createContext, runInContext} from 'node:vm';
import { readCssAggregate } from './css-aggregate.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../..');
const read = rel => readCssAggregate(ROOT, rel);

const PAGE_TITLES = {
  index: '总控中心',
  projects: '项目中心',
  production: '《神谕之地》· 剧集制片',
  agents: '智能体',
  storyboard: '分镜画布',
  assets: '资产库',
  collab: '协作审阅',
  workflow: '《神谕之地》· 工作流',
  settings: '系统设置',
};
const SWITCH_PAGES = ['production', 'workflow'];
const PLAIN_PAGES = Object.keys(PAGE_TITLES).filter(p => !SWITCH_PAGES.includes(p));

let TREE = null;
let messageListeners = [];

function loadShellRuntime() {
  if (!TREE) {
    TREE = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'gw-qin820-shell-')));
    cpSync(path.join(ROOT, 'web', 'js'), path.join(TREE, 'web', 'js'), {recursive: true});
    writeFileSync(path.join(TREE, 'package.json'), '{"type":"module"}\n', 'utf8');
    messageListeners = [];
    const noop = () => {};
    const doc = {
      readyState: 'loading',
      addEventListener: noop,
      removeEventListener: noop,
      querySelector: () => null,
      querySelectorAll: () => [],
      body: {appendChild: noop},
      createElement: () => ({setAttribute: noop, appendChild: noop}),
    };
    globalThis.window = globalThis;
    globalThis.document = doc;
    globalThis.location = {
      href: 'https://workbench.local/static/pages/index.html',
      pathname: '/static/pages/index.html',
      origin: 'https://workbench.local',
    };
    globalThis.localStorage = {getItem: () => null, setItem: noop, removeItem: noop};
    globalThis.addEventListener = (type, fn) => {
      if (type === 'message' && typeof fn === 'function') messageListeners.push(fn);
    };
    globalThis.removeEventListener = noop;
    globalThis.innerWidth = 1440;
  }
  return import(pathToFileURL(path.join(TREE, 'web/js/core/workbench-shell.js')).href)
    .then(() => ({
      bus: globalThis.GWTopbarStatus,
      showWorkbenchToast: globalThis.showWorkbenchToast,
      messageListeners,
    }));
}

test.after(() => {
  if (TREE) {
    try { rmSync(TREE, {recursive: true, force: true}); } catch (_) {}
  }
});

function createVirtualClock() {
  let nowMs = 2_000_000;
  let nextId = 1;
  const queue = new Map();
  return {
    now: () => nowMs,
    timers: {
      setTimeout(fn, ms) {
        const id = nextId++;
        queue.set(id, {id, at: nowMs + Math.max(0, Number(ms) || 0), fn});
        return id;
      },
      clearTimeout(id) {
        queue.delete(id);
      },
    },
    advanceBy(ms) {
      const target = nowMs + ms;
      while (true) {
        let earliest = null;
        for (const item of queue.values()) {
          if (item.at <= target && (!earliest || item.at < earliest.at || (item.at === earliest.at && item.id < earliest.id))) {
            earliest = item;
          }
        }
        if (!earliest) break;
        queue.delete(earliest.id);
        nowMs = earliest.at;
        earliest.fn();
      }
      nowMs = target;
    },
  };
}

test('AC1 全站 9 页顶栏四件套语义类与中心槽结构统一、纯中文标题一致、项目槽对称且无残留英文标题', () => {
  for (const [page, expectedTitle] of Object.entries(PAGE_TITLES)) {
    const html = read(`web/pages/${page}.html`);
    assert.match(html, /master-deck-upper(?!-)/, `${page} 必须包含 .master-deck-upper 外层上层机架`);
    assert.match(html, /master-deck-upper-left/, `${page} 必须包含 .master-deck-upper-left 左簇语义类`);
    assert.match(html, /gw-topbar-msg-slot/, `${page} 必须包含 .gw-topbar-msg-slot`);
    assert.match(html, /master-deck-upper-right/, `${page} 必须包含 .master-deck-upper-right 右簇语义类`);
    assert.match(html, /gw-topbar-msg-bar/, `${page} 必须包含 .gw-topbar-msg-bar`);
    assert.match(html, /data-gw-topbar-divider/, `${page} 必须包含 data-gw-topbar-divider`);
    assert.match(html, /data-gw-topbar-status/, `${page} 必须包含 data-gw-topbar-status`);
    assert.match(html, /data-gw-topbar-runner/, `${page} 必须包含 data-gw-topbar-runner`);
    assert.doesNotMatch(html, /data-gw-header-prefix/, `${page} 不得残留 data-gw-header-prefix`);
    assert.doesNotMatch(html, /gw-topbar-project-context/, `${page} 不得残留 .gw-topbar-project-context`);

    const titleMatch = html.match(/<span[^>]*data-gw-topbar-title[^>]*>([^<]+)<\/span>/);
    assert.ok(titleMatch, `${page} 必须有 [data-gw-topbar-title] 标题节点`);
    assert.equal(titleMatch[1].trim(), expectedTitle, `${page} 顶栏标题须为「${expectedTitle}」`);
  }

  for (const page of SWITCH_PAGES) {
    const html = read(`web/pages/${page}.html`);
    assert.match(html, /data-gw-topbar-project-slot/, `${page} 须标记 data-gw-topbar-project-slot`);
    assert.match(html, /btn-hw-round[\s\S]{0,160}?prevProject\(\)/, `${page} 左侧切换钮须使用对称 btn-hw-round`);
    assert.match(html, /btn-hw-round[\s\S]{0,160}?nextProject\(\)/, `${page} 右侧切换钮须使用对称 btn-hw-round`);
    const barIdx = html.indexOf('gw-topbar-msg-bar');
    const titleMatch = html.match(/data-gw-topbar-project(?![-\w])/);
    assert.ok(barIdx >= 0 && titleMatch && titleMatch.index > barIdx, `${page} 项目标题必须位于 .gw-topbar-msg-bar 胶囊内部`);
  }

  for (const page of PLAIN_PAGES) {
    const html = read(`web/pages/${page}.html`);
    assert.doesNotMatch(html, /data-gw-topbar-project-slot/, `${page} 不得声明项目槽`);
    assert.doesNotMatch(html, /prevProject\(\)|nextProject\(\)/, `${page} 不得存在空切项按钮`);
  }
});

test('AC2 CSS 锁定 42px 高度、垂直居中、状态节点禁省略号且无自动收起/外置标题旧规则', () => {
  const css = read('web/css/base/hardware-design-system.css');
  assert.match(css, /--gw-topbar-msg-height:\s*42px/);
  assert.match(css, /\.topbar-master-deck \[data-gw-topbar-status\]\s*\{[\s\S]{0,280}?display:\s*inline-flex[\s\S]{0,120}?align-items:\s*center/);
  assert.match(css, /\.topbar-master-deck \[data-gw-topbar-status\]\s*\{[\s\S]{0,360}?text-overflow:\s*clip\s*!important/);
  assert.match(css, /\.topbar-master-deck \[data-gw-topbar-status\] \[data-gw-topbar-runner\]\s*\{[\s\S]{0,260}?display:\s*inline-block[\s\S]{0,180}?overflow:\s*visible\s*!important/);
  assert.match(css, /\.topbar-master-deck \[data-gw-topbar-status\]\[data-gw-topbar-tone="info"\]/);
  assert.match(css, /\.topbar-master-deck \[data-gw-topbar-status\]\[data-gw-topbar-tone="success"\]/);
  assert.match(css, /\.topbar-master-deck \[data-gw-topbar-status\]\[data-gw-topbar-tone="warning"\]/);
  assert.match(css, /\.topbar-master-deck \[data-gw-topbar-status\]\[data-gw-topbar-tone="danger"\]/);
  assert.match(css, /\.topbar-master-deck \.gw-topbar-action-btn\s*\{/);
  assert.doesNotMatch(css, /is-bar-collapsed/, '不得残留 15s 自动收起类');
  assert.doesNotMatch(css, /is-title-trailing/, '不得残留外置标题右侧补位类');
  assert.doesNotMatch(css, /\.gw-topbar-project-context/, '不得残留外置项目标题容器');
});

test('AC3 真实加载 hardware-telemetry.js：refreshForRoute 先回放缓存防闪烁，503 如实降级，401/403 清空缓存', async () => {
  const telemetrySrc = read('web/js/core/hardware-telemetry.js');
  assert.doesNotMatch(telemetrySrc, /applyHeaderTelemetryLabels/, '不得再由遥测覆写顶栏标题');

  function makeNode(id, initialText = '') {
    const attrs = new Map();
    const classes = new Set();
    return {
      id,
      textContent: initialText,
      title: '',
      className: '',
      style: {},
      dataset: {},
      parentElement: null,
      classList: {
        add: (...names) => names.forEach(n => classes.add(n)),
        remove: (...names) => names.forEach(n => classes.delete(n)),
        toggle: (n, force) => (force === undefined ? (classes.has(n) ? (classes.delete(n), false) : (classes.add(n), true)) : (force ? classes.add(n) : classes.delete(n), Boolean(force))),
        contains: n => classes.has(n),
      },
      setAttribute(k, v) { attrs.set(k, String(v)); },
      getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
      removeAttribute(k) { attrs.delete(k); },
      hasAttribute(k) { return attrs.has(k); },
      querySelectorAll: () => [],
      querySelector: () => null,
      addEventListener() {},
      removeEventListener() {},
    };
  }

  const onlineNode = makeNode('gwOnlineStatus', '探测中…');
  const onlineWrap = makeNode('gwOnlineWrap');
  const ledNode = makeNode('gwOnlineLed');
  onlineWrap.querySelectorAll = sel => (sel === 'span' ? [onlineNode, ledNode] : []);
  onlineNode.parentElement = onlineWrap;
  const cpuNode = makeNode('cpuValText', '未接入');
  const ramNode = makeNode('ramValText', '未接入');
  const nodesById = new Map([
    ['gwOnlineStatus', onlineNode],
    ['cpuValText', cpuNode],
    ['ramValText', ramNode],
  ]);

  let healthResponder = async () => ({
    ok: true,
    status: 200,
    json: async () => ({
      status: 'ok',
      data_status: 'ok',
      checks: [
        {name: 'hardware_telemetry', status: 'ok', metrics: {cpu_percent: 25, memory_percent: 42, disk_percent: 30}},
      ],
    }),
  });

  const ctx = createContext({
    URL,
    URLSearchParams,
    AbortSignal: {timeout: () => new AbortController().signal},
    CustomEvent: class CustomEvent { constructor(type, init = {}) { this.type = type; this.detail = init.detail; } },
    setTimeout: () => 1,
    clearTimeout() {},
    setInterval: () => 1,
    clearInterval() {},
    requestAnimationFrame: () => 1,
    cancelAnimationFrame() {},
    console,
    localStorage: {getItem: () => null, setItem() {}, removeItem() {}},
    sessionStorage: {getItem: () => null, setItem() {}, removeItem() {}},
    location: {href: 'https://workbench.local/static/pages/index.html', origin: 'https://workbench.local', pathname: '/static/pages/index.html', search: '', hash: ''},
    history: {replaceState() {}},
    document: {
      readyState: 'loading',
      documentElement: makeNode('html'),
      body: makeNode('body'),
      getElementById: id => nodesById.get(id) || null,
      querySelector: () => null,
      querySelectorAll: () => [],
      addEventListener() {},
      removeEventListener() {},
      createElement: tag => makeNode(tag),
    },
    fetch: async url => {
      if (String(url).includes('/api/asset-auth/status') || String(url).includes('/api/asset-auth/me') || String(url).includes('/api/auth/status')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({authenticated: true, user: {id: 'u1', username: 'admin', role: 'admin'}, principal: {id: 'u1', username: 'admin', role: 'admin'}}),
        };
      }
      if (String(url).includes('/api/observability/health')) {
        return healthResponder();
      }
      return {ok: true, status: 200, json: async () => ({})};
    },
  });
  ctx.window = ctx;
  ctx.window.addEventListener = () => {};
  ctx.window.removeEventListener = () => {};
  ctx.window.dispatchEvent = () => true;
  runInContext(telemetrySrc, ctx);

  const deck = ctx.window.HardwareDeck;
  assert.ok(deck && typeof deck.refreshForRoute === 'function', '须导出 HardwareDeck.refreshForRoute');

  // 1) 建立认证态与首次 200 ok 缓存
  await deck.syncAuth();
  await deck.syncOnlineStatus();
  assert.equal(onlineNode.textContent, '已接入', '首次 200 后应建立已接入在线态');
  assert.equal(deck.telemetryCache.online?.kind, 'ok', '首次 200 后应写入 telemetryCache.online');

  // 2) 模拟 SPA 切页新 DOM + 慢 health 响应（Promise 挂起），refreshForRoute 必须同步回放缓存而不闪「探测中…」
  onlineNode.textContent = '探测中…';
  const pendingResolvers = [];
  healthResponder = () => new Promise(resolve => { pendingResolvers.push(resolve); });
  const refreshPromise = deck.refreshForRoute();
  assert.equal(onlineNode.textContent, '已接入', 'refreshForRoute 在挂起期间须同步回放缓存，不得闪回探测中或未接入');

  // 3) 挂起请求返回 503：如实降级且保留原有 online 缓存对象
  await new Promise(r => setImmediate(r));
  assert.ok(pendingResolvers.length > 0, 'refreshForRoute 须触发后台 health 静默刷新');
  for (const resolve of pendingResolvers.splice(0)) {
    resolve({ok: false, status: 503, json: async () => ({})});
  }
  await refreshPromise;
  assert.notEqual(onlineNode.textContent, '已接入', '503 时不得伪装在线');
  assert.equal(onlineNode.getAttribute('data-gw-degradation'), 'service_unavailable');
  assert.equal(deck.telemetryCache.online?.kind, 'ok', '503 临时不可用不应清空已验证 online 缓存');

  // 4) 触发 403：立即清空缓存并进入降级态
  healthResponder = async () => ({ok: false, status: 403, json: async () => ({})});
  await deck.syncOnlineStatus({silent: true});
  assert.equal(deck.telemetryCache.online, null, '403 时必须清空 telemetryCache.online');
  assert.equal(onlineNode.getAttribute('data-gw-degradation'), 'forbidden');

  // 5) 重新建立缓存后再触发 401：立即清空缓存并进入未认证态
  healthResponder = async () => ({
    ok: true,
    status: 200,
    json: async () => ({status: 'ok', data_status: 'ok', checks: [{name: 'hardware_telemetry', status: 'ok', metrics: {cpu_percent: 10, memory_percent: 20}}]}),
  });
  await deck.syncOnlineStatus({silent: true});
  assert.equal(deck.telemetryCache.online?.kind, 'ok');
  healthResponder = async () => ({ok: false, status: 401, json: async () => ({})});
  await deck.syncOnlineStatus({silent: true});
  assert.equal(deck.telemetryCache.online, null, '401 时必须清空 telemetryCache.online');
  assert.equal(onlineNode.getAttribute('data-gw-degradation'), 'unauthorized');
});

test('AC3 真实整文件加载 collab-controller.js：正常与 503 降级均保持纯中文标题「协作审阅」并写入契约属性', async () => {
  const collabSrc = read('web/js/controllers/collab-controller.js');
  const makeStubEl = (id, initialText = '') => {
    const attrs = new Map();
    return {
      id,
      textContent: initialText,
      innerHTML: '',
      title: '',
      value: '',
      hidden: false,
      disabled: false,
      src: '',
      dataset: {},
      style: {},
      classList: {add() {}, remove() {}, toggle() {}, contains: () => false},
      addEventListener() {},
      removeEventListener() {},
      setAttribute(k, v) { attrs.set(k, String(v)); },
      getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
      removeAttribute(k) { attrs.delete(k); },
      replaceChildren() {},
      appendChild() {},
      querySelector: () => null,
      querySelectorAll: () => [],
    };
  };
  const elements = new Map();
  const deckStatus = makeStubEl('collabDeckStatus', '协作审阅');
  elements.set('collabDeckStatus', deckStatus);
  const getEl = id => {
    if (!elements.has(id)) elements.set(id, makeStubEl(id));
    return elements.get(id);
  };

  let mode = 'ready';
  const ctx = createContext({
    URL,
    URLSearchParams,
    AbortController,
    AbortSignal: {timeout: () => new AbortController().signal},
    setTimeout: () => 1,
    clearTimeout() {},
    console,
    localStorage: {getItem: () => null, setItem() {}, removeItem() {}},
    location: {href: 'https://workbench.local/static/pages/collab.html', origin: 'https://workbench.local', pathname: '/static/pages/collab.html', search: '', hash: ''},
    history: {replaceState() {}},
    document: {
      readyState: 'loading',
      hidden: false,
      getElementById: getEl,
      querySelector: () => null,
      querySelectorAll: () => [],
      addEventListener() {},
      removeEventListener() {},
      createElement: tag => makeStubEl(tag),
    },
    fetch: async url => {
      const u = String(url);
      if (mode === 'service_unavailable' && u.includes('/api/asset-auth/users')) {
        return {ok: false, status: 503, json: async () => ({detail: {message: '服务不可用'}})};
      }
      if (u.includes('/api/asset-auth/users')) return {ok: true, status: 200, json: async () => ({users: []})};
      if (u.includes('/api/asset-auth/teams')) return {ok: true, status: 200, json: async () => ({teams: []})};
      if (u.includes('/api/asset-auth/operation-approvals')) return {ok: true, status: 200, json: async () => ({approvals: []})};
      if (u.includes('/api/observability/events')) return {ok: true, status: 200, json: async () => ({items: [], next_cursor: ''})};
      return {ok: true, status: 200, json: async () => ({items: [], teams: [], users: [], bound: false})};
    },
  });
  ctx.window = ctx;
  ctx.window.addEventListener = () => {};
  ctx.window.removeEventListener = () => {};
  ctx.window.GWAuthGate = {wait: async () => ({authenticated: true}), isAuthenticated: () => true, canRead: () => true, revision: 1};

  runInContext(collabSrc, ctx);
  assert.ok(ctx.window.WorkbenchCollab && typeof ctx.window.WorkbenchCollab.rebind === 'function', '须导出 WorkbenchCollab.rebind');

  // 1) 正常 ready 态
  await ctx.window.WorkbenchCollab.rebind();
  await new Promise(r => setImmediate(r));
  assert.equal(deckStatus.textContent, '协作审阅', '正常态协作页标题须保持「协作审阅」且无「· 读取中…」');
  assert.equal(deckStatus.getAttribute('data-gw-degradation'), null, '正常态不应残留降级标记');

  // 2) 503 service_unavailable 态
  mode = 'service_unavailable';
  await ctx.window.WorkbenchCollab.rebind();
  await new Promise(r => setImmediate(r));
  assert.equal(deckStatus.textContent, '协作审阅', '503 降级时标题仍须保持纯中文「协作审阅」');
  assert.equal(deckStatus.getAttribute('data-gw-degradation'), 'service_unavailable', '503 时须写入 data-gw-degradation');
  assert.ok(deckStatus.title, '503 时降级说明须写入 title 属性');
  ctx.window.WorkbenchCollab.dispose();
});

test('AC4 消息总线升级：4 语义色、durationMs、悬停/聚焦暂停续计、动作按钮确定性收口与 showWorkbenchToast', async () => {
  const {bus, showWorkbenchToast} = await loadShellRuntime();
  assert.equal(typeof showWorkbenchToast, 'function', '须导出 window.showWorkbenchToast');

  const clock = createVirtualClock();
  const engine = bus.createEngine({
    render: () => {},
    now: clock.now,
    timers: clock.timers,
  });

  // 4 语义色与自定义 durationMs
  for (const tone of ['info', 'success', 'warning', 'danger']) {
    engine.announce(`测试-${tone}`, {phase: 'done', tone, durationMs: 2500});
    assert.equal(engine.snapshot().tone, tone);
  }
  clock.advanceBy(2400);
  assert.equal(engine.snapshot().phase, 'done', 'durationMs 到点前保持 done');
  clock.advanceBy(150);
  assert.equal(engine.snapshot().phase, 'idle', 'durationMs 到点后回到 idle');

  // 悬停/聚焦暂停计时，离开后续计剩余时长
  engine.announce('悬停暂停测试', {phase: 'done', tone: 'success', durationMs: 3000});
  clock.advanceBy(1000);
  engine.setPaused(true);
  clock.advanceBy(10000);
  assert.equal(engine.snapshot().phase, 'done', '暂停期间不得提前回空闲');
  assert.equal(engine.snapshot().text, '悬停暂停测试');
  engine.setPaused(false);
  clock.advanceBy(1800);
  assert.equal(engine.snapshot().phase, 'done', '续计剩余 2000ms 内仍保持 done');
  clock.advanceBy(300);
  assert.equal(engine.snapshot().phase, 'idle', '剩余时长耗尽后回 idle');

  // 动作按钮确定性收口：回调未发新消息 -> 回空闲；回调发新消息 -> 保留新消息
  let clicked = 0;
  engine.announce('已删除 1 条草稿', {
    phase: 'done',
    tone: 'warning',
    durationMs: 5000,
    action: {label: '撤销', onClick: () => { clicked += 1; }},
  });
  assert.equal(engine.snapshot().action?.label, '撤销');
  engine.triggerAction();
  assert.equal(clicked, 1);
  assert.equal(engine.snapshot().phase, 'idle', '动作回调未发新消息时须确定性回空闲');

  engine.announce('已归档素材', {
    phase: 'done',
    tone: 'info',
    action: {
      label: '撤销',
      onClick: () => engine.announce('已撤销归档', {phase: 'done', tone: 'success'}),
    },
  });
  engine.triggerAction();
  assert.equal(engine.snapshot().text, '已撤销归档', '动作回调发出新消息时不得被旧关闭逻辑冲掉');
  assert.equal(engine.snapshot().tone, 'success');

  // 4.3 反向证伪：乱序过期 settle 必须被拒绝
  const stale = engine.announce('任务 A 进行中', {phase: 'progress'});
  engine.announce('任务 B 进行中', {phase: 'progress'});
  assert.equal(engine.settle(stale, '任务 A 迟到完成'), false);
  assert.equal(engine.snapshot().text, '任务 B 进行中');

  // 真实调用 window.showWorkbenchToast（杀 B4：验证 isError 语义色映射与动作按钮回调收口）
  const toastStatusEl = {
    dataset: {},
    classList: {add() {}, remove() {}, toggle() {}, contains: () => false},
    style: {setProperty() {}, removeProperty() {}, getPropertyValue: () => ''},
    getAttribute: k => (k === 'data-gw-idle-text' ? '准备就绪' : null),
    setAttribute() {},
    removeAttribute() {},
    hasAttribute: () => false,
    querySelector: () => null,
    closest: () => null,
    addEventListener() {},
    removeEventListener() {},
  };
  bus.bind({
    querySelector: () => null,
    querySelectorAll: sel => (sel === '[data-gw-topbar-status]' ? [toastStatusEl] : []),
  });
  showWorkbenchToast('保存失败', true);
  assert.equal(bus.snapshot().text, '保存失败', 'showWorkbenchToast 须写入消息文本');
  assert.equal(bus.snapshot().tone, 'danger', 'isError=true 时 showWorkbenchToast 必须映射为 danger 语义色');
  let undoCalls = 0;
  showWorkbenchToast('完成', false, '撤销', () => { undoCalls += 1; });
  assert.equal(bus.snapshot().tone, 'info', 'isError=false 时 showWorkbenchToast 必须映射为 info 语义色');
  assert.equal(bus.snapshot().action?.label, '撤销', 'showWorkbenchToast 须挂载动作按钮标签');
  bus.snapshot().action.onClick();
  assert.equal(undoCalls, 1, '动作按钮回调必须真实执行');
  bus.clear();
});

test('AC5 跨 iframe postMessage 桥接：同源接受、跨源拒绝（4.3 反向证伪）', async () => {
  const {bus, messageListeners: listeners} = await loadShellRuntime();
  const statusEl = {
    dataset: {},
    classList: {add() {}, remove() {}, toggle() {}, contains: () => false},
    style: {setProperty() {}, removeProperty() {}, getPropertyValue: () => ''},
    getAttribute: k => (k === 'data-gw-idle-text' ? '准备就绪' : null),
    setAttribute() {},
    removeAttribute() {},
    hasAttribute: () => false,
    querySelector: () => null,
    closest: () => null,
    addEventListener() {},
    removeEventListener() {},
  };
  bus.bind({
    querySelector: () => null,
    querySelectorAll: sel => (sel === '[data-gw-topbar-status]' ? [statusEl] : []),
  });
  assert.ok(listeners.length > 0, 'workbench-shell.js 须注册 window message 监听');
  bus.clear();

  // 跨源消息必须被静默拒绝
  for (const fn of listeners) {
    fn({
      origin: 'https://evil.invalid',
      data: {type: 'gw-topbar-status', op: 'announce', message: '跨源伪造消息', options: {tone: 'danger'}},
    });
  }
  assert.notEqual(bus.snapshot().text, '跨源伪造消息', '跨源 postMessage 不得写入顶栏消息总线');

  // 同源消息正常进入总线
  for (const fn of listeners) {
    fn({
      origin: 'https://workbench.local',
      data: {type: 'gw-topbar-status', op: 'announce', message: '同源子帧同步成功', options: {phase: 'done', tone: 'success'}},
    });
  }
  assert.equal(bus.snapshot().text, '同源子帧同步成功');
  assert.equal(bus.snapshot().tone, 'success');
  bus.clear();
});

test('B1 assets-controller setVaultStatus/mirrorFrameDegradation 优先走消息总线，降级双层兜底不破坏 DOM 与 c10-t3 极简桩', () => {
  const src = read('web/js/controllers/assets-controller.js');

  function runAssets({withBus, statusEl, frameDegradation = null}) {
    const announced = [];
    let cleared = 0;
    const frameEl = {
      src: '',
      dataset: {},
      style: {},
      classList: {add() {}, remove() {}, toggle() {}, contains: () => false},
      getAttribute: () => '',
      setAttribute() {},
      addEventListener() {},
      contentDocument: frameDegradation ? {
        querySelector: sel => (sel === '[data-gw-degradation]' ? {
          getAttribute: k => (k === 'data-gw-degradation' ? frameDegradation.kind : null),
          textContent: frameDegradation.text,
        } : null),
      } : null,
      contentWindow: null,
    };
    const ctx = createContext({
      window: {
        addEventListener() {},
        removeEventListener() {},
        location: {search: '', href: 'https://workbench.local/static/pages/assets.html', origin: 'https://workbench.local'},
        GWTopbarStatus: withBus ? {
          announce: (text, opts) => { announced.push({text, opts}); return 1; },
          clear: () => { cleared += 1; },
          snapshot: () => ({phase: 'idle'}),
        } : undefined,
      },
      document: {
        getElementById: id => {
          if (id === 'assetVaultStatus') return statusEl;
          if (id === 'assetVaultFrame') return frameEl;
          return null;
        },
        querySelector: () => null,
        querySelectorAll: () => [],
        addEventListener() {},
        body: {appendChild() {}},
        createElement: tag => ({
          tagName: tag.toUpperCase(),
          attrs: new Map(),
          textContent: '',
          setAttribute(k, v) { this.attrs.set(k, String(v)); },
          getAttribute(k) { return this.attrs.get(k) ?? null; },
        }),
      },
      MutationObserver: class { observe() {} disconnect() {} },
      CSS: {escape: v => v},
      URL,
      URLSearchParams,
      localStorage: {getItem: () => null, setItem() {}, removeItem() {}},
      fetch: async () => ({ok: true, status: 200, json: async () => ({assets: [], total: 0})}),
      setTimeout: () => 1,
      clearTimeout() {},
      console,
    });
    ctx.location = ctx.window.location;
    ctx.window.window = ctx.window;
    runInContext(src, ctx);
    return {assets: ctx.window.WorkbenchAssets, announced, getCleared: () => cleared};
  }

  // 1) 总线可用：走 GWTopbarStatus.announce 并保留降级属性
  const attrs1 = new Map();
  const el1 = {
    textContent: '准备就绪',
    title: '',
    dataset: {},
    setAttribute: (k, v) => attrs1.set(k, String(v)),
    removeAttribute: k => attrs1.delete(k),
  };
  const r1 = runAssets({withBus: true, statusEl: el1});
  r1.assets.setVaultStatus({message: '资产索引受限', kind: 'degraded', nextAction: '检查目录权限'});
  assert.equal(r1.announced.length, 1);
  assert.equal(r1.announced[0].text, '资产索引受限');
  assert.equal(attrs1.get('data-gw-degradation'), 'degraded');
  assert.equal(el1.dataset.nextAction, '检查目录权限');

  // 2) 无总线 + 真实 DOM 节点含 runner：只更新 runner，不覆盖子节点
  const runner2 = {textContent: '准备就绪'};
  let rawTextSet = false;
  const el2 = {
    querySelector: sel => (sel === '[data-gw-topbar-runner]' ? runner2 : null),
    set textContent(_v) { rawTextSet = true; },
    get textContent() { return runner2.textContent; },
    setAttribute() {},
    removeAttribute() {},
  };
  const r2 = runAssets({withBus: false, statusEl: el2});
  r2.assets.setVaultStatus('本地索引降级', 'degraded');
  assert.equal(runner2.textContent, '本地索引降级');
  assert.equal(rawTextSet, false, '存在 runner 时不得覆写 status.textContent');

  // 2b) 杀 B3：无总线 + 无现成 runner + 可挂载 DOM（appendChild 可调用）→ 须创建并挂载 runner，严禁直写 status.textContent
  const appendedChildren = [];
  let rawTextSet2b = false;
  const el2b = {
    querySelector: () => null,
    appendChild(child) { appendedChildren.push(child); return child; },
    set textContent(_v) { rawTextSet2b = true; },
    get textContent() { return ''; },
    setAttribute() {},
    removeAttribute() {},
  };
  const r2b = runAssets({withBus: false, statusEl: el2b});
  r2b.assets.setVaultStatus('重建 runner 降级', 'degraded');
  assert.equal(appendedChildren.length, 1, '可挂载 DOM 缺少 runner 时须通过 appendChild 创建 runner 子节点');
  assert.equal(appendedChildren[0].getAttribute('data-gw-topbar-runner'), '');
  assert.equal(appendedChildren[0].textContent, '重建 runner 降级');
  assert.equal(rawTextSet2b, false, '可挂载 DOM 创建 runner 分支严禁直写 status.textContent');

  // 3) 无总线 + c10-t3 极简非 DOM 桩（无 querySelector/appendChild）：直接回写 textContent 不报错
  const el3 = {textContent: '', setAttribute() {}, removeAttribute() {}};
  const r3 = runAssets({withBus: false, statusEl: el3});
  r3.assets.setVaultStatus('极简桩降级', 'degraded');
  assert.equal(el3.textContent, '极简桩降级');

  // 4) 杀 B7/B8：整文件加载后经真实 init() 触发 mirrorFrameDegradation，断言走总线且 tone==='warning' + 写降级属性
  const attrs4 = new Map();
  const el4 = {
    textContent: '准备就绪',
    title: '',
    dataset: {},
    setAttribute: (k, v) => attrs4.set(k, String(v)),
    removeAttribute: k => attrs4.delete(k),
  };
  const r4 = runAssets({
    withBus: true,
    statusEl: el4,
    frameDegradation: {kind: 'not_integrated', text: '素材索引暂未接入'},
  });
  assert.equal(r4.announced.length, 1, 'mirrorFrameDegradation 必须经 GWTopbarStatus.announce 播报');
  assert.equal(r4.announced[0].text, '素材索引暂未接入');
  assert.equal(r4.announced[0].opts?.tone, 'warning', 'mirrorFrameDegradation 语义色必须为 warning');
  assert.equal(r4.announced[0].opts?.phase, 'done');
  assert.equal(attrs4.get('data-gw-degradation'), 'not_integrated');
  assert.equal(el4.title, '素材索引暂未接入');
});

test('C1 真实运行行为：workflow-controller 书名号去重（杀 B1）与 workbench-shell workshop 路由标题兜底（杀 B2）', async () => {
  // 1) 杀 B1：整文件加载 workflow-controller.js，真实触发 WorkbenchWorkshop.nextProject() 处理已带《》的项目名
  const wfSrc = [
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
  const wfTitleEl = {id: 'workshopProjectTitle', textContent: '《神谕之地》· 工作流', style: {}, dataset: {}, classList: {add() {}, remove() {}, toggle() {}, contains: () => false}};
  const wfLoc = new URL('https://workbench.local/static/pages/workflow.html?project_id=proj-a');
  const wfStore = new Map([['workspace_project_id', 'proj-a'], ['workspace_project_name', '神谕之地']]);
  const wfCtx = createContext({
    URL,
    URLSearchParams,
    AbortController,
    AbortSignal: {timeout: () => new AbortController().signal},
    setTimeout: () => 1,
    clearTimeout() {},
    setInterval: () => 1,
    clearInterval() {},
    requestAnimationFrame: () => 1,
    cancelAnimationFrame() {},
    console,
    localStorage: {
      getItem: k => (wfStore.has(k) ? wfStore.get(k) : null),
      setItem: (k, v) => wfStore.set(k, String(v)),
      removeItem: k => wfStore.delete(k),
    },
    location: {
      get href() { return wfLoc.toString(); },
      get search() { return wfLoc.search; },
      get pathname() { return wfLoc.pathname; },
      get origin() { return wfLoc.origin; },
    },
    history: {
      replaceState(_s, _t, u) {
        const next = new URL(u, wfLoc);
        wfLoc.pathname = next.pathname;
        wfLoc.search = next.search;
      },
    },
    document: {
      readyState: 'loading',
      body: {appendChild() {}, classList: {add() {}, remove() {}, toggle() {}, contains: () => false}},
      getElementById: id => (id === 'workshopProjectTitle' ? wfTitleEl : null),
      querySelector: () => null,
      querySelectorAll: () => [],
      addEventListener() {},
      removeEventListener() {},
      createElement: () => ({style: {}, dataset: {}, classList: {add() {}, remove() {}, toggle() {}, contains: () => false}, setAttribute() {}, appendChild() {}}),
    },
    fetch: async url => {
      if (String(url).includes('/api/asset-registry/projects')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            projects: [
              {project_id: 'proj-a', name: '神谕之地'},
              {project_id: 'proj-star', name: '《星海》'},
            ],
          }),
        };
      }
      return {ok: true, status: 200, json: async () => ({workflows: [], items: [], jobs: []})};
    },
  });
  wfCtx.window = wfCtx;
  wfCtx.window.addEventListener = () => {};
  wfCtx.window.removeEventListener = () => {};
  wfCtx.window.dispatchEvent = () => true;
  runInContext(wfSrc, wfCtx);
  assert.ok(wfCtx.window.WorkbenchWorkshop && typeof wfCtx.window.WorkbenchWorkshop.nextProject === 'function');
  await wfCtx.window.WorkbenchWorkshop.nextProject();
  assert.equal(wfTitleEl.textContent, '《星海》· 工作流', '项目名自带书名号时必须去重，不得出现双层《《星海》》');

  // 2) 杀 B2：整文件加载 workbench-shell.js，经 popstate 触发 workshop.html 真实路由同步分支
  const shellSrc = read('web/js/core/workbench-shell.js');
  const workshopTitleEl = {id: 'workshopProjectTitle', textContent: '初始占位'};
  const popListeners = [];
  const store2 = new Map();
  const makeShellNode = (tag = 'div', attrs = {}) => {
    const attrMap = new Map(Object.entries(attrs));
    return {
      tagName: tag.toUpperCase(),
      id: attrs.id || '',
      innerHTML: '',
      textContent: '',
      style: {setProperty() {}, removeProperty() {}, getPropertyValue: () => ''},
      dataset: {},
      children: [],
      classList: {add() {}, remove() {}, toggle() {}, contains: () => false},
      getAttribute: k => (attrMap.has(k) ? attrMap.get(k) : null),
      setAttribute: (k, v) => attrMap.set(k, String(v)),
      removeAttribute: k => attrMap.delete(k),
      hasAttribute: k => attrMap.has(k),
      querySelector: () => null,
      querySelectorAll: () => [],
      closest: () => null,
      replaceWith() {},
      appendChild() {},
      addEventListener() {},
      removeEventListener() {},
      matches: () => false,
    };
  };
  const currentWorkspace = makeShellNode('main', {id: 'homeWorkspace', class: 'app-shell-workspace'});
  currentWorkspace.parentNode = {lastElementChild: currentWorkspace};
  currentWorkspace.nextSibling = null;
  const parsedWorkspace = makeShellNode('main', {id: 'workshopWorkspace', class: 'app-shell-workspace'});
  parsedWorkspace.parentNode = {lastElementChild: parsedWorkspace};
  parsedWorkspace.nextSibling = null;
  const parsedDoc = {
    title: '工作流',
    head: makeShellNode('head'),
    body: {
      attributes: [],
      children: [parsedWorkspace],
      setAttribute() {},
      removeAttribute() {},
      querySelector: sel => (sel.includes('app-shell-workspace') ? parsedWorkspace : null),
      querySelectorAll: () => [],
    },
    querySelector: sel => (sel.includes('app-shell-workspace') ? parsedWorkspace : null),
    querySelectorAll: () => [],
  };
  const shellCtx = createContext({
    URL,
    URLSearchParams,
    CustomEvent: class CustomEvent { constructor(type, init = {}) { this.type = type; this.detail = init.detail; } },
    DOMParser: class DOMParser { parseFromString() { return parsedDoc; } },
    MutationObserver: class { observe() {} disconnect() {} },
    setTimeout: () => 1,
    clearTimeout() {},
    setInterval: () => 1,
    clearInterval() {},
    requestAnimationFrame: () => 1,
    cancelAnimationFrame() {},
    console,
    innerWidth: 1440,
    localStorage: {
      getItem: k => (store2.has(k) ? store2.get(k) : null),
      setItem: (k, v) => store2.set(k, String(v)),
      removeItem: k => store2.delete(k),
    },
    location: {
      href: 'https://workbench.local/static/pages/workshop.html',
      origin: 'https://workbench.local',
      pathname: '/static/pages/workshop.html',
      search: '',
      hash: '',
    },
    history: {pushState() {}, replaceState() {}},
    document: {
      readyState: 'complete',
      title: '总控中心',
      head: makeShellNode('head'),
      body: {
        attributes: [],
        children: [currentWorkspace],
        setAttribute() {},
        removeAttribute() {},
        appendChild() {},
        querySelector: sel => (sel.includes('app-shell-workspace') ? currentWorkspace : null),
        querySelectorAll: () => [],
      },
      getElementById: id => (id === 'workshopProjectTitle' ? workshopTitleEl : null),
      querySelector: sel => (sel.includes('app-shell-workspace') ? currentWorkspace : null),
      querySelectorAll: () => [],
      addEventListener() {},
      removeEventListener() {},
      createElement: tag => makeShellNode(tag),
      importNode: node => node,
    },
    fetch: async () => ({ok: true, status: 200, text: async () => '<html><body><main data-gw-shell-workspace></main></body></html>'}),
  });
  shellCtx.window = shellCtx;
  shellCtx.window.addEventListener = (type, fn) => {
    if (type === 'popstate' && typeof fn === 'function') popListeners.push(fn);
  };
  shellCtx.window.removeEventListener = () => {};
  shellCtx.window.dispatchEvent = () => true;
  runInContext(shellSrc, shellCtx);
  assert.ok(popListeners.length > 0, 'workbench-shell.js 须注册 popstate 监听');

  // 空值兜底必须为「工作流」而非「工作台」
  store2.delete('workspace_project_name');
  await popListeners[0]();
  await new Promise(r => setImmediate(r));
  assert.equal(workshopTitleEl.textContent, '工作流', 'workshop.html 无项目名时必须兜底为「工作流」');

  // 带书名号项目名必须去重并输出「《星海》· 工作流」
  store2.set('workspace_project_name', '《星海》');
  await popListeners[0]();
  await new Promise(r => setImmediate(r));
  assert.equal(workshopTitleEl.textContent, '《星海》· 工作流', 'workshop.html 已带书名号项目名必须去重为「《星海》· 工作流」');
});
