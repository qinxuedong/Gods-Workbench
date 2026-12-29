/**
 * Copyright 2026 qinxuedong (Gods-Workbench Authors)
 * SPDX-License-Identifier: FSL-1.1-Apache-2.0
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const TELEMETRY_MODULE = require.resolve('../../web/js/core/hardware-telemetry.js');
const MODAL_MODULE = require.resolve('../../web/js/core/local-setup-modal.js');

function requireFresh(modulePath) {
  delete require.cache[modulePath];
  return require(modulePath);
}

function createClassList(initial = []) {
  const set = new Set(initial);
  return {
    add(name) { set.add(name); },
    remove(name) { set.delete(name); },
    contains(name) { return set.has(name); },
  };
}

function createScriptElement(onRemove) {
  const listeners = new Map();
  const el = {
    src: '',
    async: false,
    dataset: {},
    onload: null,
    onerror: null,
    addEventListener(type, fn) {
      const list = listeners.get(type) || [];
      list.push(fn);
      listeners.set(type, list);
    },
    remove() { if (typeof onRemove === 'function') onRemove(el); },
    _emit(type) {
      if (type === 'load' && typeof this.onload === 'function') this.onload();
      if (type === 'error' && typeof this.onerror === 'function') this.onerror();
      for (const fn of listeners.get(type) || []) fn();
    },
  };
  return el;
}

function makeForm({ username = 'nasadmin', password = 'Password123', confirm = 'Password123', code = '' } = {}) {
  const errorEl = { textContent: '', classList: createClassList(['hidden']) };
  const buttonAttrs = new Map();
  const buttonEl = {
    disabled: false,
    setAttribute(k, v) { buttonAttrs.set(k, String(v)); },
    getAttribute(k) { return buttonAttrs.get(k); },
  };
  let resetCalled = false;
  const fields = {
    '#localUsername': { value: username },
    '#localPassword': { value: password },
    '#localPasswordConfirm': confirm === null ? null : { value: confirm },
    '#localBootstrapCode': code === null ? null : { value: code },
    '#localLoginSubmit': buttonEl,
    '#localLoginError': errorEl,
  };
  return {
    dataset: {},
    querySelector(sel) { return fields[sel] ?? null; },
    reset() { resetCalled = true; },
    _error: errorEl,
    _button: buttonEl,
    _wasReset: () => resetCalled,
  };
}

async function loadRealDeckHarness({ hostname = '192.168.1.88', failModalScript = false, activeForm = null } = {}) {
  const dialog = {
    innerHTML: '',
    insertAdjacentHTML(position, html) {
      if (position === 'afterbegin') this.innerHTML = html + this.innerHTML;
      else this.innerHTML += html;
    },
  };
  const modalEl = { classList: createClassList(['open']), querySelector() { return null; }, setAttribute() {} };
  const appendedScripts = [];
  let reloaded = false;
  let fetchHandler = async () => ({ ok: true, status: 200, json: async () => ({}) });

  const doc = {
    readyState: 'loading',
    addEventListener() {},
    getElementById(id) {
      if (id === 'accountModalDialog') return dialog;
      if (id === 'accountModal') return modalEl;
      if (id === 'localAccountForm') return activeForm;
      return null;
    },
    querySelector(sel) {
      if (sel === 'script[data-gw-local-setup-modal]') {
        return appendedScripts.find(s => s.dataset.gwLocalSetupModal === '1') || null;
      }
      return null;
    },
    querySelectorAll() { return []; },
    createElement(tag) {
      if (tag === 'script') {
        return createScriptElement(el => {
          const idx = appendedScripts.indexOf(el);
          if (idx >= 0) appendedScripts.splice(idx, 1);
        });
      }
      return { innerHTML: '', textContent: '', style: {}, classList: createClassList(), setAttribute() {}, remove() {} };
    },
    head: {
      appendChild(script) {
        appendedScripts.push(script);
        queueMicrotask(() => {
          if (failModalScript) {
            script._emit('error');
            return;
          }
          requireFresh(MODAL_MODULE);
          script._emit('load');
        });
      },
    },
    body: { style: {}, appendChild() {} },
  };

  const win = {
    location: {
      hostname,
      pathname: '/static/pages/index.html',
      search: '',
      hash: '',
      reload() { reloaded = true; },
    },
    document: doc,
    navigator: {},
    console,
    addEventListener() {},
    dispatchEvent() {},
    CustomEvent: class CustomEvent { constructor(type, init = {}) { this.type = type; this.detail = init.detail; } },
    confirm() { return false; },
    setTimeout,
    clearTimeout,
    fetch: (url, init) => fetchHandler(url, init),
  };
  win.window = win;

  globalThis.window = win;
  globalThis.document = doc;
  globalThis.location = win.location;
  globalThis.fetch = win.fetch;

  requireFresh(TELEMETRY_MODULE);
  const deck = win.HardwareDeck;
  assert.ok(deck, '真实加载 hardware-telemetry.js 后必须挂载 window.HardwareDeck');

  return {
    win,
    doc,
    deck,
    dialog,
    appendedScripts,
    wasReloaded: () => reloaded,
    setFetchHandler(fn) { fetchHandler = fn; },
  };
}

test('真实加载 hardware-telemetry.js：syncAuth 同步 setup_bootstrap_available 并单飞按需加载 local-setup-modal.js', async () => {
  const h = await loadRealDeckHarness({ hostname: '192.168.1.88' });
  assert.equal(h.deck.authState.setup_bootstrap_available, false);

  h.setFetchHandler(async url => {
    assert.equal(url, '/api/asset-auth/status');
    return {
      ok: true,
      status: 200,
      json: async () => ({
        auth_mode: 'local_account',
        authenticated: false,
        setup_required: true,
        setup_bootstrap_available: true,
        degradation: 'ok',
      }),
    };
  });

  await h.deck.syncAuth({ quiet: true });
  assert.equal(h.deck.authState.setup_required, true);
  assert.equal(h.deck.authState.setup_bootstrap_available, true);

  // 首次打开弹窗：先渲染降级表单，同时单飞加载真实 local-setup-modal.js
  h.deck.renderLocalAccountForm(h.dialog);
  const [m1, m2] = await Promise.all([h.deck.loadLocalSetupModal(), h.deck.loadLocalSetupModal()]);
  assert.equal(h.appendedScripts.length, 1);
  assert.equal(h.appendedScripts[0].src, '/static/js/core/local-setup-modal.js');
  assert.ok(m1 && m1 === m2 && m1 === h.win.GWLocalSetupModal);

  // 真实模块 API 判定本机与局域网差异
  assert.equal(m1.isLoopbackHost('localhost'), true);
  assert.equal(m1.isLoopbackHost('127.0.0.1'), true);
  assert.equal(m1.isLoopbackHost('::1'), true);
  assert.equal(m1.isLoopbackHost('192.168.1.88'), false);
  assert.equal(m1.needsBootstrapCode({ setup_required: true, setup_bootstrap_available: false }, '192.168.1.88'), true);
  assert.equal(m1.needsBootstrapCode({ setup_required: true, setup_bootstrap_available: false }, '127.0.0.1'), false);

  // 局域网首次建号渲染必填引导码，切为登录态后隐藏引导码
  h.deck.renderLocalAccountForm(h.dialog);
  assert.match(h.dialog.innerHTML, /id="localBootstrapCode"/);
  assert.match(h.dialog.innerHTML, /name="bootstrap_code"/);
  assert.match(h.dialog.innerHTML, /\brequired\b/);

  h.deck.authState.setup_required = false;
  h.deck.renderLocalAccountForm(h.dialog);
  assert.doesNotMatch(h.dialog.innerHTML, /id="localBootstrapCode"/);
});

test('主模块慢网提交防重入锁定（300ms / 2000ms），期间重复提交被忽略', async () => {
  for (const delayMs of [300, 2000]) {
    const h = await loadRealDeckHarness({ hostname: '192.168.1.88' });
    await h.deck.loadLocalSetupModal();
    h.deck.authState.auth_mode = 'local_account';
    h.deck.authState.setup_required = true;
    h.deck.authState.setup_bootstrap_available = true;

    let calls = 0;
    let capturedBody = null;
    let recoveryShown = null;
    h.setFetchHandler(async (url, init) => {
      assert.equal(url, '/api/asset-auth/local/setup');
      calls += 1;
      capturedBody = JSON.parse(init.body);
      await new Promise(resolve => setTimeout(resolve, delayMs));
      return {
        ok: true,
        status: 201,
        json: async () => ({ recovery_codes: ['AAAA-1111', 'BBBB-2222'] }),
      };
    });
    h.deck.renderLocalRecoveryCodes = codes => { recoveryShown = codes; };

    const form = makeForm({ code: 'GWS-testbootstrapcode123456' });
    const event = { target: form, preventDefault() {} };

    const first = h.deck.handleLocalAccountSubmit(event);
    assert.equal(form._button.disabled, true);
    assert.equal(form._button.getAttribute('aria-busy'), 'true');
    assert.equal(form.dataset.gwSubmitting, '1');

    // 在途期间再次触发 submit 必须被防重入守卫吞掉
    await h.deck.handleLocalAccountSubmit(event);
    await first;

    assert.equal(calls, 1);
    assert.equal(capturedBody.bootstrap_code, 'GWS-testbootstrapcode123456');
    assert.deepEqual(recoveryShown, ['AAAA-1111', 'BBBB-2222']);
    assert.equal(h.deck.authState.setup_required, false);
    assert.equal(h.deck.authState.setup_bootstrap_available, false);
    assert.equal(form._wasReset(), true);
  }
});

test('主模块处理 403 / 410 / 429 原位报错恢复按钮，409 同步状态并切登录视图与横幅', async () => {
  for (const [status, code, msg] of [
    [403, 'SETUP_BOOTSTRAP_INVALID', '初始化引导码错误或已使用'],
    [410, 'SETUP_BOOTSTRAP_EXPIRED', '初始化引导码已过期'],
    [429, 'SETUP_BOOTSTRAP_RATE_LIMITED', '引导码尝试过于频繁'],
  ]) {
    const h = await loadRealDeckHarness({ hostname: '192.168.1.88' });
    await h.deck.loadLocalSetupModal();
    h.deck.authState.auth_mode = 'local_account';
    h.deck.authState.setup_required = true;
    h.deck.authState.setup_bootstrap_available = true;
    h.setFetchHandler(async () => ({
      ok: false,
      status,
      json: async () => ({ detail: { code, message: msg } }),
    }));

    const form = makeForm({ code: 'GWS-wrongcode0000000000' });
    await h.deck.handleLocalAccountSubmit({ target: form, preventDefault() {} });

    assert.equal(form._error.classList.contains('hidden'), false);
    assert.match(form._error.textContent, new RegExp(msg));
    assert.equal(form._button.disabled, false);
    assert.equal(form._button.getAttribute('aria-busy'), 'false');
    assert.equal(form.dataset.gwSubmitting, '0');
    assert.equal(h.deck.authState.setup_required, true);
    assert.equal(h.wasReloaded(), false);
  }

  // 409 LOCAL_ACCOUNT_EXISTS
  const h409 = await loadRealDeckHarness({ hostname: '192.168.1.88' });
  await h409.deck.loadLocalSetupModal();
  h409.deck.authState.auth_mode = 'local_account';
  h409.deck.authState.setup_required = true;
  h409.deck.authState.setup_bootstrap_available = true;

  let statusSyncCalls = 0;
  h409.setFetchHandler(async url => {
    if (url === '/api/asset-auth/status') {
      statusSyncCalls += 1;
      return {
        ok: true,
        status: 200,
        json: async () => ({
          auth_mode: 'local_account',
          authenticated: false,
          setup_required: false,
          setup_bootstrap_available: false,
          degradation: 'ok',
        }),
      };
    }
    return {
      ok: false,
      status: 409,
      json: async () => ({ detail: { code: 'LOCAL_ACCOUNT_EXISTS', message: '管理员已经创建，请直接登录' } }),
    };
  });

  const form409 = makeForm({ code: 'GWS-testbootstrapcode123456' });
  await h409.deck.handleLocalAccountSubmit({ target: form409, preventDefault() {} });

  assert.equal(statusSyncCalls, 1);
  assert.equal(h409.deck.authState.setup_required, false);
  assert.equal(h409.deck.authState.setup_bootstrap_available, false);
  assert.match(h409.dialog.innerHTML, /id="localAccountStatusBanner"/);
  assert.match(h409.dialog.innerHTML, /管理员已经创建，请直接登录/);
  assert.match(h409.dialog.innerHTML, /本地账户登录/);
  assert.doesNotMatch(h409.dialog.innerHTML, /id="localBootstrapCode"/);
});

test('降级路径（脚本加载失败）：onerror 允许重试、降级提交防重入、409 切登录带横幅、201 收尾清状态', async () => {
  const h = await loadRealDeckHarness({ hostname: '192.168.1.88', failModalScript: true });
  h.deck.authState.auth_mode = 'local_account';
  h.deck.authState.setup_required = true;
  h.deck.authState.setup_bootstrap_available = true;

  // 脚本加载失败后 _localSetupModalPromise 必须清空，允许后续重试
  const mod = await h.deck.loadLocalSetupModal();
  assert.equal(mod, null);
  assert.equal(h.deck._localSetupModalPromise, null);

  // 降级提交：慢网防重入 + 201 成功后清空 setup_required / setup_bootstrap_available
  let calls = 0;
  let recoveryShown = null;
  h.deck.renderLocalRecoveryCodes = codes => { recoveryShown = codes; };
  h.setFetchHandler(async () => {
    calls += 1;
    await new Promise(resolve => setTimeout(resolve, 300));
    return { ok: true, status: 201, json: async () => ({ recovery_codes: ['CCCC-3333'] }) };
  });

  const form201 = makeForm({ code: 'GWS-fallbackcode12345678' });
  const ev201 = { target: form201, preventDefault() {} };
  const pending = h.deck.handleLocalAccountSubmit(ev201);
  // 等待 loadLocalSetupModal 失败返回 null 并进入降级提交持锁态
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.equal(form201.dataset.gwSubmitting, '1');
  assert.equal(form201._button.disabled, true);
  await h.deck.handleLocalAccountSubmit(ev201);
  await pending;

  assert.equal(calls, 1);
  assert.deepEqual(recoveryShown, ['CCCC-3333']);
  assert.equal(h.deck.authState.setup_required, false);
  assert.equal(h.deck.authState.setup_bootstrap_available, false);

  // 降级提交 409：切登录视图并插入横幅
  h.deck.authState.setup_required = true;
  h.deck.authState.setup_bootstrap_available = true;
  h.setFetchHandler(async url => {
    if (url === '/api/asset-auth/status') {
      return {
        ok: true,
        status: 200,
        json: async () => ({ auth_mode: 'local_account', authenticated: false, setup_required: false, setup_bootstrap_available: false, degradation: 'ok' }),
      };
    }
    return {
      ok: false,
      status: 409,
      json: async () => ({ detail: { code: 'LOCAL_ACCOUNT_EXISTS', message: '管理员已经创建，请直接登录' } }),
    };
  });

  const form409 = makeForm({ code: 'GWS-fallbackcode12345678' });
  await h.deck.handleLocalAccountSubmit({ target: form409, preventDefault() {} });
  assert.equal(h.deck.authState.setup_required, false);
  assert.equal(h.deck.authState.setup_bootstrap_available, false);
  assert.match(h.dialog.innerHTML, /id="localAccountStatusBanner"/);
  assert.match(h.dialog.innerHTML, /管理员已经创建，请直接登录/);
  assert.doesNotMatch(h.dialog.innerHTML, /id="localBootstrapCode"/);
});
