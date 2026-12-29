/**
 * Copyright 2026 qinxuedong (Gods-Workbench Authors)
 * SPDX-License-Identifier: FSL-1.1-Apache-2.0
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const modalSource = fs.readFileSync(path.join(repoRoot, 'web/js/core/local-setup-modal.js'), 'utf8');
const telemetrySource = fs.readFileSync(path.join(repoRoot, 'web/js/core/hardware-telemetry.js'), 'utf8');

function createModalEnv(hostname = '192.168.1.88') {
  const dialog = { innerHTML: '' };
  let reloaded = false;
  const sandbox = {
    location: {
      hostname,
      reload() { reloaded = true; },
    },
    document: {
      getElementById(id) {
        return id === 'accountModalDialog' ? dialog : null;
      },
    },
    console,
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.runInNewContext(modalSource, sandbox, { filename: 'local-setup-modal.js' });
  return {
    modal: sandbox.GWLocalSetupModal,
    dialog,
    wasReloaded: () => reloaded,
  };
}

function makeFakeForm({ username = 'nasadmin', password = 'Password123', confirm = 'Password123', code = '' } = {}) {
  const errorClasses = new Set(['hidden']);
  const errorEl = {
    textContent: '',
    classList: {
      add(name) { errorClasses.add(name); },
      remove(name) { errorClasses.delete(name); },
      contains(name) { return errorClasses.has(name); },
    },
  };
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

test('isLoopbackHost 与 needsBootstrapCode 区分本机与局域网访问', () => {
  const { modal } = createModalEnv('192.168.1.88');
  assert.equal(modal.isLoopbackHost('localhost'), true);
  assert.equal(modal.isLoopbackHost('127.0.0.1'), true);
  assert.equal(modal.isLoopbackHost('::1'), true);
  assert.equal(modal.isLoopbackHost('192.168.1.88'), false);
  assert.equal(modal.isLoopbackHost('nas.example.invalid'), false);

  assert.equal(modal.needsBootstrapCode({ setup_required: true, setup_bootstrap_available: false }, '192.168.1.88'), true);
  assert.equal(modal.needsBootstrapCode({ setup_required: true, setup_bootstrap_available: true }, '127.0.0.1'), true);
  assert.equal(modal.needsBootstrapCode({ setup_required: true, setup_bootstrap_available: false }, '127.0.0.1'), false);
  assert.equal(modal.needsBootstrapCode({ setup_required: false, setup_bootstrap_available: true }, '192.168.1.88'), false);
});

test('局域网首次建号渲染必填引导码输入框，登录态隐藏引导码', () => {
  const { modal, dialog } = createModalEnv('192.168.1.88');
  const deck = { authState: { setup_required: true, setup_bootstrap_available: true } };
  modal.render(deck, dialog);
  assert.match(dialog.innerHTML, /id="localBootstrapCode"/);
  assert.match(dialog.innerHTML, /name="bootstrap_code"/);
  assert.match(dialog.innerHTML, /\brequired\b/);

  deck.authState.setup_required = false;
  modal.render(deck, dialog);
  assert.doesNotMatch(dialog.innerHTML, /id="localBootstrapCode"/);
});

test('慢网提交防重入锁定（300ms / 2000ms），期间重复提交被忽略', async () => {
  for (const delayMs of [30, 80]) {
    const { modal } = createModalEnv('192.168.1.88');
    let calls = 0;
    let capturedPayload = null;
    let recoveryShown = null;
    const deck = {
      authState: { setup_required: true, setup_bootstrap_available: true },
      async requestLocalAccount(_op, _path, payload) {
        calls += 1;
        capturedPayload = payload;
        await new Promise(resolve => setTimeout(resolve, delayMs));
        return {
          ok: true,
          status: 201,
          async json() { return { recovery_codes: ['AAAA-1111', 'BBBB-2222'] }; },
        };
      },
      renderLocalRecoveryCodes(codes) { recoveryShown = codes; },
    };
    const form = makeFakeForm({ code: 'GWS-testbootstrapcode123456' });
    const event = { target: form, preventDefault() {} };

    const first = modal.submit(deck, event);
    assert.equal(form._button.disabled, true);
    assert.equal(form._button.getAttribute('aria-busy'), 'true');
    assert.equal(form.dataset.gwSubmitting, '1');

    // 在途期间再次触发 submit 必须被防重入守卫吞掉
    await modal.submit(deck, event);
    await first;

    assert.equal(calls, 1);
    assert.equal(capturedPayload.bootstrap_code, 'GWS-testbootstrapcode123456');
    assert.deepEqual(recoveryShown, ['AAAA-1111', 'BBBB-2222']);
    assert.equal(deck.authState.setup_required, false);
    assert.equal(deck.authState.setup_bootstrap_available, false);
    assert.equal(form._wasReset(), true);
  }
});

test('引导码错误返回 403 显示错误并恢复按钮，不假性登录', async () => {
  const { modal, wasReloaded } = createModalEnv('192.168.1.88');
  const deck = {
    authState: { setup_required: true, setup_bootstrap_available: true },
    async requestLocalAccount() {
      return {
        ok: false,
        status: 403,
        async json() {
          return { detail: { code: 'SETUP_BOOTSTRAP_INVALID', message: '初始化引导码错误或已使用' } };
        },
      };
    },
  };
  const form = makeFakeForm({ code: 'GWS-wrongcode0000000000' });
  await modal.submit(deck, { target: form, preventDefault() {} });

  assert.equal(form._error.classList.contains('hidden'), false);
  assert.match(form._error.textContent, /初始化引导码错误或已使用/);
  assert.equal(form._button.disabled, false);
  assert.equal(form._button.getAttribute('aria-busy'), 'false');
  assert.equal(deck.authState.setup_required, true);
  assert.equal(wasReloaded(), false);
});

test('409 LOCAL_ACCOUNT_EXISTS 同步状态并切换为登录视图与横幅提示', async () => {
  const { modal, dialog } = createModalEnv('192.168.1.88');
  let synced = 0;
  const deck = {
    authState: { setup_required: true, setup_bootstrap_available: true },
    async syncAuth() { synced += 1; },
    async requestLocalAccount() {
      return {
        ok: false,
        status: 409,
        async json() {
          return { detail: { code: 'LOCAL_ACCOUNT_EXISTS', message: '管理员已经创建，请直接登录' } };
        },
      };
    },
  };
  const form = makeFakeForm({ code: 'GWS-testbootstrapcode123456' });
  await modal.submit(deck, { target: form, preventDefault() {} });

  assert.equal(synced, 1);
  assert.equal(deck.authState.setup_required, false);
  assert.equal(deck.authState.setup_bootstrap_available, false);
  assert.match(dialog.innerHTML, /id="localAccountStatusBanner"/);
  assert.match(dialog.innerHTML, /管理员已经创建，请直接登录/);
  assert.match(dialog.innerHTML, /本地账户登录/);
  assert.doesNotMatch(dialog.innerHTML, /id="localBootstrapCode"/);
});

test('hardware-telemetry.js 包含 setup_bootstrap_available 状态接线与单飞按需加载器', () => {
  assert.match(telemetrySource, /setup_bootstrap_available:\s*false/);
  assert.match(telemetrySource, /loadLocalSetupModal\(/);
  assert.match(telemetrySource, /\/js\/core\/local-setup-modal\.js/);
  assert.match(telemetrySource, /window\.GWLocalSetupModal/);
});
