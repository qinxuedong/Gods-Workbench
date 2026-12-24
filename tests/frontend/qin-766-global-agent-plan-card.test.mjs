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
 * QIN-766 (#1082): 全局智能体抽屉只读结果卡与写入/付费确认计划卡（Plan Card）真实脚本交互回归测试。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const ROOT = path.resolve(import.meta.dirname, '..', '..');
const DRAWER_SRC = fs.readFileSync(
  path.join(ROOT, 'web/js/modules/global-agent-drawer.js'),
  'utf8',
);

class FakeEvent {
  constructor(type, init = {}) {
    this.type = type;
    this.detail = init.detail;
    this.bubbles = Boolean(init.bubbles);
    this.cancelable = Boolean(init.cancelable);
    this.defaultPrevented = false;
  }
  preventDefault() {
    this.defaultPrevented = true;
  }
  stopPropagation() {}
}

class FakeElement {
  constructor(tagName, ownerDocument) {
    this.tagName = String(tagName || 'DIV').toUpperCase();
    this.ownerDocument = ownerDocument;
    this.children = [];
    this.parentNode = null;
    this.attrs = new Map();
    this.listeners = new Map();
    this.classList = {
      add: (...cls) => {
        const set = new Set((this.className || '').split(/\s+/).filter(Boolean));
        cls.forEach(c => set.add(c));
        this.className = [...set].join(' ');
      },
      remove: (...cls) => {
        const set = new Set((this.className || '').split(/\s+/).filter(Boolean));
        cls.forEach(c => set.delete(c));
        this.className = [...set].join(' ');
      },
      contains: cls => (this.className || '').split(/\s+/).includes(cls),
    };
    this.id = '';
    this.className = '';
    this._textContent = '';
    this.value = '';
    this.hidden = false;
    this.disabled = false;
    this.scrollTop = 0;
    this.scrollHeight = 100;
  }
  get firstChild() {
    return this.children[0] || null;
  }
  get textContent() {
    if (this.children.length === 0) return this._textContent;
    return this._textContent + this.children.map(c => c.textContent).join('');
  }
  set textContent(v) {
    this._textContent = String(v ?? '');
    this.children = [];
  }
  appendChild(child) {
    child.parentNode = this;
    this.children.push(child);
    return child;
  }
  removeChild(child) {
    const idx = this.children.indexOf(child);
    if (idx >= 0) {
      this.children.splice(idx, 1);
      child.parentNode = null;
    }
    return child;
  }
  remove() {
    if (this.parentNode) this.parentNode.removeChild(this);
  }
  setAttribute(k, v) {
    if (k === 'id') this.id = String(v);
    else if (k === 'class') this.className = String(v);
    else this.attrs.set(k, String(v));
  }
  getAttribute(k) {
    if (k === 'id') return this.id || null;
    if (k === 'class') return this.className || null;
    return this.attrs.has(k) ? this.attrs.get(k) : null;
  }
  removeAttribute(k) {
    this.attrs.delete(k);
  }
  addEventListener(type, fn) {
    if (!this.listeners.has(type)) this.listeners.set(type, []);
    this.listeners.get(type).push(fn);
  }
  removeEventListener(type, fn) {
    const list = this.listeners.get(type) || [];
    const idx = list.indexOf(fn);
    if (idx >= 0) list.splice(idx, 1);
  }
  dispatchEvent(ev) {
    const list = this.listeners.get(ev.type) || [];
    list.forEach(fn => fn.call(this, ev));
    return !ev.defaultPrevented;
  }
  click() {
    if (this.disabled) return;
    this.dispatchEvent(new FakeEvent('click', { bubbles: true, cancelable: true }));
  }
  focus() {}
  matches(selector) {
    const parts = selector.trim().split(/\s+/);
    const leaf = parts[parts.length - 1];
    if (leaf.startsWith('#')) return this.id === leaf.slice(1);
    const attrMatch = leaf.match(/^([^[]*)\[([^=\]]+)(?:="([^"]*)")?\]$/);
    if (attrMatch) {
      const [, base, attrName, attrVal] = attrMatch;
      if (base && !this.matches(base)) return false;
      const actual = this.getAttribute(attrName);
      return attrVal === undefined ? actual !== null : actual === attrVal;
    }
    if (leaf.startsWith('.')) {
      return leaf.slice(1).split('.').every(cls => this.classList.contains(cls));
    }
    return this.tagName === leaf.toUpperCase();
  }
  querySelectorAll(selector) {
    const out = [];
    const walk = node => {
      for (const child of node.children) {
        if (child.matches(selector)) out.push(child);
        walk(child);
      }
    };
    walk(this);
    return out;
  }
  querySelector(selector) {
    return this.querySelectorAll(selector)[0] || null;
  }
}

function createHost(fetchHandler) {
  const doc = {
    head: null,
    body: null,
    documentElement: null,
    createElement(tag) {
      return new FakeElement(tag, doc);
    },
    getElementById(id) {
      return doc.documentElement.querySelector(`#${id}`);
    },
    querySelector(sel) {
      return doc.documentElement.querySelector(sel);
    },
    querySelectorAll(sel) {
      return doc.documentElement.querySelectorAll(sel);
    },
    addEventListener() {},
    removeEventListener() {},
  };
  doc.documentElement = new FakeElement('html', doc);
  doc.head = new FakeElement('head', doc);
  doc.body = new FakeElement('body', doc);
  doc.documentElement.appendChild(doc.head);
  doc.documentElement.appendChild(doc.body);

  const storage = new Map();
  const requests = [];
  const dispatchedEvents = [];
  const navigations = [];

  const win = {
    document: doc,
    CustomEvent: FakeEvent,
    Event: FakeEvent,
    AbortController: globalThis.AbortController,
    crypto: { randomUUID: () => 'qin-766-uuid-0001' },
    sessionStorage: {
      getItem: k => (storage.has(k) ? storage.get(k) : null),
      setItem: (k, v) => storage.set(k, String(v)),
    },
    location: {
      href: 'http://127.0.0.1:2077/static/pages/assets.html',
      assign: url => navigations.push(url),
    },
    GWContextProvider: {
      getSnapshot: () => ({
        page: '资产库',
        projectId: 'proj-alpha',
        episodeId: 'EP01',
        stage: 'S2',
        selectedAssetIds: ['ast-1', 'ast-2'],
        selectedNodeIds: [],
        activeTaskIds: ['job-9'],
        filters: { tab: 'registry' },
      }),
    },
    _listeners: new Map(),
    addEventListener(type, fn) {
      if (!this._listeners.has(type)) this._listeners.set(type, new Set());
      this._listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      this._listeners.get(type)?.delete(fn);
    },
    dispatchEvent(ev) {
      dispatchedEvents.push(ev);
      for (const fn of [...(this._listeners.get(ev.type) || [])]) {
        fn(ev);
      }
      return true;
    },
    fetch: async (url, init = {}) => {
      requests.push({ url, init });
      return fetchHandler(url, init);
    },
  };
  win.window = win;
  win.self = win;

  const ctx = vm.createContext({
    window: win,
    document: doc,
    console,
    setTimeout,
    clearTimeout,
    Promise,
    CustomEvent: FakeEvent,
    AbortController: globalThis.AbortController,
  });
  vm.runInContext(DRAWER_SRC, ctx);
  return { win, doc, requests, dispatchedEvents, navigations };
}

test('QIN-766 AC3: 只读结果卡渲染跳转与预览按钮，且请求携带结构化 context', async () => {
  const host = createHost(async url => {
    if (url === '/api/chat/agent') {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          reply: '已检索到 2 项相关素材',
          mode: 'read_only',
          result_cards: [
            {
              card_id: 'rc-1',
              tool_name: 'asset_search',
              title: '素材检索结果',
              summary: '共命中 2 项立绘素材',
              items: [{ id: 'ast-1', label: '角色立绘 A', meta: '1080p' }],
              actions: [
                { label: '打开资产库', href: '/static/pages/assets.html', action_type: 'navigate' },
                { label: '一键预览', href: '/static/pages/assets.html?asset_id=ast-1', action_type: 'preview' },
              ],
            },
          ],
          plan_card: null,
        }),
      };
    }
    throw new Error(`unexpected url: ${url}`);
  });

  host.win.GlobalAgentDrawer.open();
  const input = host.doc.querySelector('.gw-gad-input');
  input.value = '搜素材立绘';
  await host.win.GlobalAgentDrawer.sendMessage();

  assert.equal(host.requests.length, 1);
  const reqBody = JSON.parse(host.requests[0].init.body);
  assert.equal(reqBody.context.page, '资产库');
  assert.deepEqual(reqBody.context.selectedAssetIds, ['ast-1', 'ast-2']);
  assert.ok(reqBody.session_id);

  const resultCard = host.doc.querySelector('.gw-gad-result-card');
  assert.ok(resultCard, '应渲染只读结果卡');
  const buttons = resultCard.querySelectorAll('.gw-gad-card-btn');
  assert.equal(buttons.length, 2);
  buttons[0].click();
  assert.deepEqual(host.navigations, ['/static/pages/assets.html']);
  buttons[1].click();
  assert.equal(host.dispatchedEvents.at(-1)?.type, 'gw:agent-result-preview');
});

test('QIN-766 AC3 & 风险项: 计划卡四态、300ms 慢确认锁按钮防重与写后派发宿主刷新事件', async () => {
  let confirmCalls = 0;
  let resolveSlowConfirm;
  const host = createHost(async (url, init) => {
    if (url === '/api/chat/agent') {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          reply: '已生成确认计划卡',
          mode: 'plan_confirmation_required',
          result_cards: [],
          plan_card: {
            plan_id: 'plan-slow-001',
            tool_name: 'asset_batch_tag_plan',
            action_kind: 'batch',
            status: 'pending',
            summary: '批量打标：将影响 2 项素材',
            affected_count: 2,
            target_version: 4,
            estimated_model_calls: 0,
            target_summary: { scope: 'assets', asset_ids: ['ast-1', 'ast-2'] },
          },
        }),
      };
    }
    if (url === '/api/agent/global/plans/plan-slow-001/confirm') {
      confirmCalls += 1;
      assert.equal(init.method, 'POST');
      await new Promise(resolve => {
        resolveSlowConfirm = resolve;
      });
      return {
        ok: true,
        status: 200,
        json: async () => ({
          plan_id: 'plan-slow-001',
          status: 'executed',
          receipt: {
            summary: '已完成 2 项素材批量打标',
            trace_href: '/static/pages/assets.html?plan=plan-slow-001',
            refresh_scope: 'assets',
            affected_ids: ['ast-1', 'ast-2'],
          },
        }),
      };
    }
    throw new Error(`unexpected url: ${url}`);
  });

  host.win.GlobalAgentDrawer.open();
  host.doc.querySelector('.gw-gad-input').value = '给已选素材批量打标';
  await host.win.GlobalAgentDrawer.sendMessage();

  const cardBefore = host.doc.querySelector('.gw-gad-plan-card');
  assert.equal(cardBefore.getAttribute('data-plan-status'), 'pending');
  const confirmBtn = cardBefore.querySelector('.gw-gad-plan-confirm');
  const cancelBtn = cardBefore.querySelector('.gw-gad-plan-cancel');
  assert.equal(confirmBtn.disabled, false);
  assert.equal(cancelBtn.disabled, false);

  // 点击确认：进入 executing 状态，按钮立即锁定，连点二次不得发重放请求
  const pConfirm = host.win.GlobalAgentDrawer.confirmPlan('plan-slow-001');
  const cardBusy = host.doc.querySelector('.gw-gad-plan-card');
  assert.equal(cardBusy.getAttribute('data-plan-status'), 'executing');
  assert.equal(cardBusy.querySelector('.gw-gad-plan-confirm').disabled, true);
  assert.equal(cardBusy.querySelector('.gw-gad-plan-cancel').disabled, true);

  // 模拟慢确认（300ms）期间二次触发
  const second = await host.win.GlobalAgentDrawer.confirmPlan('plan-slow-001');
  assert.equal(second, false);
  assert.equal(confirmCalls, 1);

  resolveSlowConfirm();
  assert.equal(await pConfirm, true);

  const cardDone = host.doc.querySelector('.gw-gad-plan-card');
  assert.equal(cardDone.getAttribute('data-plan-status'), 'executed');
  assert.ok(cardDone.querySelector('.gw-gad-plan-receipt'), '应显示执行结果回执');
  assert.ok(cardDone.querySelector('.gw-gad-plan-trace'), '应显示回溯链接');

  const refreshEv = host.dispatchedEvents.find(e => e.type === 'gw:agent-plan-executed');
  assert.ok(refreshEv, '确认写入后必须派发 gw:agent-plan-executed 刷新宿主视图');
  assert.equal(refreshEv.detail.plan_id, 'plan-slow-001');
  assert.equal(refreshEv.detail.refresh_scope, 'assets');
});

test('QIN-766 风险项: 取消作废、409 冲突报错与安全重试、暗/亮双主题与不折行样式', async () => {
  let confirmAttempts = 0;
  const host = createHost(async (url, init) => {
    if (url === '/api/chat/agent') {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          reply: '已生成改稿计划卡',
          plan_card: {
            plan_id: 'plan-cas-002',
            tool_name: 'episode_patch_dialogue_plan',
            action_kind: 'write',
            status: 'pending',
            summary: '按批注改写正式剧集版本',
            affected_count: 1,
            target_version: 2,
            estimated_model_calls: 1,
          },
        }),
      };
    }
    if (url === '/api/agent/global/plans/plan-cas-002/confirm') {
      confirmAttempts += 1;
      const body = JSON.parse(init.body || '{}');
      if (confirmAttempts === 1) {
        return {
          ok: false,
          status: 409,
          json: async () => ({
            detail: { code: 'VERSION_CONFLICT', message: '目标版本已更新，请重试' },
          }),
        };
      }
      assert.equal(body.retry, true);
      return {
        ok: true,
        status: 200,
        json: async () => ({
          plan_id: 'plan-cas-002',
          status: 'executed',
          receipt: { summary: '安全重试写入成功', trace_href: '/static/pages/production.html' },
        }),
      };
    }
    if (url === '/api/agent/global/plans/plan-cancel-003/cancel') {
      return {
        ok: true,
        status: 200,
        json: async () => ({ plan_id: 'plan-cancel-003', status: 'cancelled' }),
      };
    }
    throw new Error(`unexpected url: ${url}`);
  });

  host.win.GlobalAgentDrawer.open();
  const styleText = host.doc.querySelector('style[data-gw-global-agent-drawer]')?.textContent || '';
  assert.ok(styleText.includes('.gw-gad-plan-card'), '应包含计划卡样式');
  const cardStyleLine = styleText.split('\n').find(l => l.startsWith('.gw-gad-result-card,.gw-gad-plan-card')) || '';
  assert.ok(cardStyleLine.includes('var(--gw-surface-panel'), '卡片应绑定 --gw-surface-panel 语义 Token');
  assert.ok(!cardStyleLine.includes('--sf-raised'), '卡片不得残留冷蓝灰 --sf-raised 旧底色');
  assert.ok(styleText.includes('data-theme="light"') && styleText.includes('.gw-gad-result-card'), '应包含结果卡与计划卡 light 主题对比度样式');
  assert.ok(styleText.includes('flex-wrap:nowrap'), '操作按钮行不得折行截断');

  const refreshed = [];
  const off = host.win.GlobalAgentDrawer.registerPlanRefreshHandler('workbench', detail => {
    refreshed.push(detail);
  });

  host.doc.querySelector('.gw-gad-input').value = '改台词';
  await host.win.GlobalAgentDrawer.sendMessage();

  // 首次确认触发 409 VERSION_CONFLICT -> 进入 failed 且提供安全重试按钮
  assert.equal(await host.win.GlobalAgentDrawer.confirmPlan('plan-cas-002'), false);
  const failedCard = host.doc.querySelector('.gw-gad-plan-card');
  assert.equal(failedCard.getAttribute('data-plan-status'), 'failed');
  assert.match(failedCard.querySelector('.gw-gad-plan-error').textContent, /VERSION_CONFLICT/);
  const retryBtn = failedCard.querySelector('.gw-gad-plan-retry');
  assert.ok(retryBtn && !retryBtn.disabled, '失败后应提供安全重试按钮');

  // 点击安全重试成功，且内置监听器触发宿主刷新回调
  assert.equal(await host.win.GlobalAgentDrawer.confirmPlan('plan-cas-002', { retry: true }), true);
  assert.equal(host.doc.querySelector('.gw-gad-plan-card').getAttribute('data-plan-status'), 'executed');
  assert.equal(refreshed.length, 1, '计划确认执行完成后应经内置监听触发宿主视图刷新回调');
  assert.equal(refreshed[0].plan_id, 'plan-cas-002');
  off();
});

test('QIN-766 R2 P2-1: 计划执行完成真实触发资产 asset-refresh、制片 WorkbenchProduction.reloadBus 与设置区块重载', async () => {
  const host = createHost(async () => ({ ok: true, status: 200, json: async () => ({}) }));
  const windowMessages = [];
  const iframeMessages = [];
  let prodReloadCalls = 0;
  let settingsSectionClicks = 0;

  // 1) 模拟资产页主窗口与嵌入 iframe 监听 postMessage('asset-refresh')（与 asset-manager.js:13241 一致）
  host.win.postMessage = (msg, origin) => {
    windowMessages.push({ msg, origin });
  };
  const fakeIframe = host.doc.createElement('iframe');
  fakeIframe.contentWindow = {
    postMessage(msg, origin) {
      iframeMessages.push({ msg, origin });
    },
  };
  host.doc.body.appendChild(fakeIframe);

  // 2) 模拟制片页导出的真实 WorkbenchProduction.reloadBus（与 production-controller.js:1939 一致）
  host.win.WorkbenchProduction = {
    reloadBus() {
      prodReloadCalls += 1;
    },
  };

  // 3) 模拟设置页已绑定的 [data-section="general"] 按钮点击重载（与 settings.js:532 一致）
  const settingsBtn = host.doc.createElement('button');
  settingsBtn.setAttribute('data-section', 'general');
  settingsBtn.classList.add('active');
  settingsBtn.addEventListener('click', () => {
    settingsSectionClicks += 1;
  });
  host.doc.body.appendChild(settingsBtn);

  // 触发资产域计划完成事件
  host.win.dispatchEvent(
    new host.win.CustomEvent('gw:agent-plan-executed', {
      detail: { plan_id: 'p-ast', tool_name: 'asset_batch_tag_plan', refresh_scope: 'assets' },
    })
  );
  assert.ok(
    windowMessages.some(m => m.msg?.type === 'asset-refresh'),
    '资产域写后应向当前窗口派发 asset-refresh'
  );
  assert.ok(
    iframeMessages.some(m => m.msg?.type === 'asset-refresh'),
    '资产域写后应向同源 iframe 派发 asset-refresh'
  );

  // 触发制片域计划完成事件
  host.win.dispatchEvent(
    new host.win.CustomEvent('gw:agent-plan-executed', {
      detail: { plan_id: 'p-ep', tool_name: 'episode_patch_dialogue_plan', refresh_scope: 'production' },
    })
  );
  assert.equal(prodReloadCalls, 1, '制片域写后应调用 WorkbenchProduction.reloadBus()');

  // 触发设置域计划完成事件
  host.win.dispatchEvent(
    new host.win.CustomEvent('gw:agent-plan-executed', {
      detail: { plan_id: 'p-set', tool_name: 'settings_update_plan', refresh_scope: 'settings' },
    })
  );
  assert.equal(settingsSectionClicks, 1, '设置域写后应触发当前 [data-section] 按钮重载设置快照');
});
