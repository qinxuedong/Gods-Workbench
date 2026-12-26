// Copyright 2026 qinxuedong (Gods-Workbench Authors)
// SPDX-License-Identifier: FSL-1.1-Apache-2.0

import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';

const hardwareSource = readFileSync(
    new URL('../../web/js/core/hardware-telemetry.js', import.meta.url),
    'utf8',
);

function element() {
    const values = new Set(['hidden']);
    return {
        innerHTML: '',
        textContent: '',
        value: '',
        disabled: false,
        style: {},
        classList: {
            add(value) { values.add(value); },
            remove(value) { values.delete(value); },
            contains(value) { values.has(value); },
        },
        setAttribute() {},
        focus() {},
        select() {},
        remove() {},
    };
}

function deckHarness() {
    const elements = new Map();
    const dialog = element();
    elements.set('accountModalDialog', dialog);
    const document = {
        readyState: 'loading',
        addEventListener() {},
        getElementById(id) { return elements.get(id) || null; },
        createElement() { return element(); },
        createRange() { return {selectNodeContents() {}}; },
        body: {appendChild() {}},
        execCommand() { return false; },
    };
    const window = {
        addEventListener() {},
        confirm() { return false; },
        getSelection() { return {removeAllRanges() {}, addRange() {}}; },
        setTimeout() { return 1; },
    };
    runInNewContext(hardwareSource, {window, document, navigator: {}, console, setTimeout() { return 1; }});
    return {dialog, deck: window.HardwareDeck};
}

test('QIN-802 AC2: 登录态（setup === false）展示直观 placeholder，不展示注册复杂度规则', () => {
    const {dialog, deck} = deckHarness();
    deck.authState.degradation = 'ok';
    deck.authState.auth_mode = 'local_account';
    deck.authState.authenticated = false;
    deck.authState.setup_required = false;
    deck.authState.trusted_local = {
        enabled: true,
        established: false,
        needs_manual_claim: false,
        mode: 'trusted_local',
        bootstrap_state: 'idle',
    };

    deck.renderLocalAccountForm(dialog);

    assert.match(dialog.innerHTML, /id="localUsername"[^>]*placeholder="请输入账号"/);
    assert.match(dialog.innerHTML, /id="localPassword"[^>]*placeholder="请输入密码"/);
    assert.doesNotMatch(dialog.innerHTML, /3–64位字母、数字、点、短横线或下划线/);
    assert.doesNotMatch(dialog.innerHTML, /至少8位，包含字母和数字/);
});

test('QIN-802 AC2: 首次设置态（setup === true）保留账号格式与密码复杂度规则 placeholder', () => {
    const {dialog, deck} = deckHarness();
    deck.authState.degradation = 'ok';
    deck.authState.auth_mode = 'local_account';
    deck.authState.authenticated = false;
    deck.authState.setup_required = true;
    deck.authState.trusted_local = {
        enabled: true,
        established: false,
        needs_manual_claim: false,
        mode: 'trusted_local',
        bootstrap_state: 'idle',
    };

    deck.renderLocalAccountForm(dialog);

    assert.match(dialog.innerHTML, /id="localUsername"[^>]*placeholder="3–64位字母、数字、点、短横线或下划线"/);
    assert.match(dialog.innerHTML, /id="localPassword"[^>]*placeholder="至少8位，包含字母和数字"/);
    assert.doesNotMatch(dialog.innerHTML, /placeholder="请输入账号"/);
    assert.doesNotMatch(dialog.innerHTML, /placeholder="请输入密码"/);
});

test('QIN-802 AC2: trusted.established 提示保留既有语义并补充无痕/新浏览器启动器与 reset-password 指引', () => {
    const {dialog, deck} = deckHarness();
    deck.authState.degradation = 'ok';
    deck.authState.auth_mode = 'local_account';
    deck.authState.authenticated = false;
    deck.authState.setup_required = false;
    deck.authState.trusted_local = {
        enabled: true,
        established: true,
        needs_manual_claim: false,
        mode: 'trusted_local',
        bootstrap_state: 'idle',
    };

    deck.renderLocalAccountForm(dialog);

    assert.match(dialog.innerHTML, /data-gw-trusted-local="established"/);
    assert.match(dialog.innerHTML, /本机所有者已建立/);
    assert.match(dialog.innerHTML, /权限仍按既有角色判定，未新增任何权限/);
    assert.match(dialog.innerHTML, /自动免登账户无手设密码/);
    assert.match(dialog.innerHTML, /重新运行启动器/);
    assert.match(dialog.innerHTML, /reset-password/);
});
