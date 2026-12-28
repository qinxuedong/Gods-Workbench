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

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../..');
const read = rel => readFileSync(path.join(ROOT, rel), 'utf8');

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

test('AC1 全站 9 页顶栏中心槽结构统一、纯中文标题一致、项目槽对称且无残留英文标题', () => {
  for (const [page, expectedTitle] of Object.entries(PAGE_TITLES)) {
    const html = read(`web/pages/${page}.html`);
    assert.match(html, /gw-topbar-msg-slot/, `${page} 必须包含 .gw-topbar-msg-slot`);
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

test('AC3 遥测缓存静默回放无「探测中…」闪烁，协作页不覆盖纯中文标题', () => {
  const telemetry = read('web/js/core/hardware-telemetry.js');
  assert.match(telemetry, /telemetryCache/, '遥测模块须具备内存缓存');
  assert.match(telemetry, /clearTelemetryCache/, '鉴权失效时须清理遥测缓存');
  assert.match(telemetry, /syncOnlineStatus\(\{\s*silent:\s*true\s*\}\)/, 'SPA 切页须静默刷新在线状态');
  assert.doesNotMatch(telemetry, /applyHeaderTelemetryLabels/, '不得再由遥测覆写顶栏标题');

  const collab = read('web/js/controllers/collab-controller.js');
  const titleNode = {
    textContent: '协作审阅',
    attrs: new Map(),
    setAttribute(k, v) { this.attrs.set(k, String(v)); },
    removeAttribute(k) { this.attrs.delete(k); },
    getAttribute(k) { return this.attrs.get(k) ?? null; },
  };
  const start = collab.indexOf('function updateDeckStatus(');
  assert.ok(start >= 0, 'collab-controller.js 须包含 updateDeckStatus');
  let depth = 0;
  let end = -1;
  for (let i = collab.indexOf('{', start); i < collab.length; i += 1) {
    if (collab[i] === '{') depth += 1;
    else if (collab[i] === '}') {
      depth -= 1;
      if (depth === 0) { end = i + 1; break; }
    }
  }
  assert.ok(end > start, '应能提取完整 updateDeckStatus 函数体');
  const ctx = createContext({
    document: {getElementById: id => (id === 'collabDeckStatus' ? titleNode : null)},
    el: id => (id === 'collabDeckStatus' ? titleNode : null),
    statusText: s => s,
    state: {
      members: {status: 'service_unavailable'},
      teams: {status: 'ready'},
      audit: {status: 'ready'},
      approvals: {status: 'ready'},
    },
  });
  runInContext(`${collab.slice(start, end)}\nupdateDeckStatus();`, ctx);
  assert.equal(titleNode.textContent, '协作审阅', '协作页顶栏标题必须始终保持纯中文「协作审阅」');
  assert.equal(titleNode.getAttribute('data-gw-degradation'), 'service_unavailable', '必须保留 data-gw-degradation 契约属性');
  assert.ok(titleNode.title || titleNode.getAttribute('title'), '降级说明写入 title 属性');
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
  assert.match(src, /function mirrorFrameDegradation\(\)[\s\S]{0,600}?GWTopbarStatus/,
    'mirrorFrameDegradation 须优先通过 GWTopbarStatus 播报降级状态');

  function runAssets({withBus, statusEl}) {
    const announced = [];
    let cleared = 0;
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
        getElementById: id => (id === 'assetVaultStatus' ? statusEl : null),
        querySelector: () => null,
        querySelectorAll: () => [],
        addEventListener() {},
        body: {appendChild() {}},
        createElement: tag => ({
          tagName: tag.toUpperCase(),
          attrs: new Map(),
          textContent: '',
          setAttribute(k, v) { this.attrs.set(k, String(v)); },
        }),
      },
      MutationObserver: class { observe() {} disconnect() {} },
      CSS: {escape: v => v},
      URL,
      URLSearchParams,
      localStorage: {getItem: () => null, setItem() {}, removeItem() {}},
      fetch: async () => ({ok: true, status: 200, json: async () => ({assets: [], total: 0})}),
      setTimeout,
      clearTimeout,
      console,
    });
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

  // 3) 无总线 + c10-t3 极简非 DOM 桩（无 querySelector/appendChild）：直接回写 textContent 不报错
  const el3 = {textContent: '', setAttribute() {}, removeAttribute() {}};
  const r3 = runAssets({withBus: false, statusEl: el3});
  r3.assets.setVaultStatus('极简桩降级', 'degraded');
  assert.equal(el3.textContent, '极简桩降级');
});

test('C1 工作流标题与 workshop.html 兼容分支统一为「《项目名》· 工作流」（去重书名号、ID/空值兜底）', () => {
  const wf = read('web/js/controllers/workflow-controller.js');
  const shell = read('web/js/core/workbench-shell.js');
  assert.match(wf, /replace\(\/\^《\+\|》\+\$\/g,\s*["']["']\)/, 'workflow-controller 须对已有书名号去重');
  assert.match(wf, /`《\$\{cleanLabel\}》· 工作流`/, 'workflow-controller 须统一为「《项目名》· 工作流」');
  assert.match(wf, /:\s*["']工作流["']/, 'workflow-controller 空项目时兜底为「工作流」');
  assert.match(shell, /cleanName\s*\?\s*`《\$\{cleanName\}》· 工作流`\s*:\s*'工作流'/,
    'workbench-shell.js workshop.html 兼容分支须同步为 C1 口径');
});
