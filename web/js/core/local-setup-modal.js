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

(function initLocalSetupModal(globalScope) {
  'use strict';

  function isLoopbackHost(hostname) {
    const host = String(hostname || '').trim().toLowerCase();
    return host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]';
  }

  function needsBootstrapCode(authState, hostname) {
    if (!authState || !authState.setup_required) return false;
    return !isLoopbackHost(hostname) || Boolean(authState.setup_bootstrap_available);
  }

  function escapeHtml(value) {
    return String(value ?? '').replace(/[&<>"']/g, ch => (
      { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]
    ));
  }

  function buildBootstrapFieldHtml(required) {
    const label = required ? '初始化引导码' : '初始化引导码（控制台输出）';
    return `
      <div class="space-y-1">
        <label class="block gw-type-body-md text-slate-300" for="localBootstrapCode">${label}</label>
        <input id="localBootstrapCode" name="bootstrap_code" type="text"
          class="w-full bg-black/40 border border-white/20 rounded-lg p-2 font-mono text-slate-100"
          autocomplete="off" spellcheck="false" maxlength="128"
          ${required ? 'required' : ''}
          placeholder="请输入容器或服务端控制台日志中的 GWS-... 引导码">
        <p class="gw-type-body-sm text-slate-400">查看容器日志获取一次性引导码（仅显示一次、用后即废），无需 SSH 登录。</p>
      </div>`;
  }

  function render(deck, dialog, noticeMessage = '') {
    if (!deck || !dialog) return;
    const state = deck.authState || {};
    const setup = Boolean(state.setup_required);
    const hostname = globalScope.location ? globalScope.location.hostname : 'localhost';
    const showBootstrap = needsBootstrapCode(state, hostname);
    const requireBootstrap = setup && !isLoopbackHost(hostname);
    const trustedNotice = typeof deck.renderTrustedLocalNotice === 'function'
      ? deck.renderTrustedLocalNotice()
      : '';
    const statusBanner = noticeMessage
      ? `<p id="localAccountStatusBanner" role="status" class="mb-3 bay-inset p-2.5 rounded-lg border border-amber-400/30 gw-type-body-sm text-amber-200">${escapeHtml(noticeMessage)}</p>`
      : '';
    const subtitle = setup
      ? (showBootstrap
        ? '首次使用请创建管理员账户并输入服务端控制台日志中的一次性引导码；账户保存在持久化数据库，重启后长期有效。'
        : '请设置你自己的管理员账户。没有默认密码；账户保存在本机数据库，重启后仍然有效。')
      : '使用本机数据库中的账号密码登录，无需外部认证服务。';
    const pwAuto = setup ? 'new-password' : 'current-password';
    const pwPattern = setup ? 'pattern="(?=.*[A-Za-z])(?=.*[0-9]).{8,128}"' : '';
    const confirmField = setup
      ? '<label class="block gw-type-body-md text-slate-300" for="localPasswordConfirm">确认密码</label><input id="localPasswordConfirm" type="password" class="w-full bg-black/40 border border-white/20 rounded-lg p-2 text-slate-100" autocomplete="new-password" required minlength="8" maxlength="128">'
      : '';
    const bootstrapField = showBootstrap ? buildBootstrapFieldHtml(requireBootstrap) : '';
    const recoveryBtn = setup
      ? ''
      : '<button id="showLocalRecoveryReset" type="button" class="mt-3 gw-type-body-sm text-[#dfc384] hover:underline" onclick="HardwareDeck.showLocalRecoveryReset()">用恢复码重置密码</button>';

    dialog.innerHTML = `
      <div class="flex items-center justify-between gap-2 pb-3 mb-3 border-b border-white/10">
        <h3 class="gw-type-section font-bold text-slate-100">${setup ? '首次设置 · 创建管理员' : '本地账户登录'}</h3>
        <button type="button" aria-label="关闭登录" class="hw-btn text-slate-400 shrink-0" onclick="HardwareDeck.closeModal('accountModal')">关闭</button>
      </div>
      ${trustedNotice}
      ${statusBanner}
      <p class="mb-3 gw-type-body-sm text-slate-400">${subtitle}</p>
      <form id="localAccountForm" class="space-y-3" data-gw-setup-mode="${setup ? '1' : '0'}" onsubmit="HardwareDeck.handleLocalAccountSubmit(event)">
        <label class="block gw-type-body-md text-slate-300" for="localUsername">账号</label>
        <input id="localUsername" name="username" class="w-full bg-black/40 border border-white/20 rounded-lg p-2 text-slate-100" autocomplete="username" required minlength="3" maxlength="64" pattern="[A-Za-z0-9_.\\-]{3,64}" placeholder="${setup ? '3–64位字母、数字、点、短横线或下划线' : '请输入账号'}">
        <label class="block gw-type-body-md text-slate-300" for="localPassword">密码</label>
        <input id="localPassword" name="password" type="password" class="w-full bg-black/40 border border-white/20 rounded-lg p-2 text-slate-100" autocomplete="${pwAuto}" required minlength="8" maxlength="128" ${pwPattern} placeholder="${setup ? '至少8位，包含字母和数字' : '请输入密码'}">
        ${confirmField}
        ${bootstrapField}
        <p id="localLoginError" role="alert" class="gw-type-body-sm text-red-300 hidden"></p>
        <button id="localLoginSubmit" type="submit" class="hw-btn hw-btn-gold w-full">${setup ? '创建管理员并登录' : '登录'}</button>
      </form>
      ${recoveryBtn}`;
  }

  function setBusy(form, button, busy) {
    if (form && form.dataset) form.dataset.gwSubmitting = busy ? '1' : '0';
    if (button) {
      button.disabled = busy;
      button.setAttribute('aria-busy', busy ? 'true' : 'false');
    }
  }

  async function handleAccountExists(deck, message) {
    if (deck.authState) {
      deck.authState.setup_required = false;
      deck.authState.setup_bootstrap_available = false;
    }
    try {
      if (typeof deck.syncAuth === 'function') await deck.syncAuth({ quiet: true });
    } catch (_) {
      // 同步失败仍保持已建号标记，避免停留在空库引导态。
    }
    if (deck.authState) {
      deck.authState.setup_required = false;
      deck.authState.setup_bootstrap_available = false;
    }
    const dialog = globalScope.document?.getElementById?.('accountModalDialog');
    if (dialog) render(deck, dialog, message || '管理员已创建，请使用账号密码登录。');
  }

  async function submit(deck, event) {
    event.preventDefault();
    const form = event.target;
    const button = form.querySelector('#localLoginSubmit');
    const error = form.querySelector('#localLoginError');
    if (form.dataset?.gwSubmitting === '1' || button?.disabled) return;

    const secretField = form.querySelector('#localPassword');
    const secretVal = secretField ? secretField.value : '';
    const confirmation = form.querySelector('#localPasswordConfirm');
    if (error) error.classList.add('hidden');
    if (confirmation && confirmation.value !== secretVal) {
      if (error) {
        error.textContent = '两次输入的密码不一致。';
        error.classList.remove('hidden');
      }
      return;
    }

    setBusy(form, button, true);
    try {
      const setup = Boolean(deck.authState?.setup_required);
      const payload = {
        username: form.querySelector('#localUsername').value.trim(),
        password: secretVal,
      };
      const codeInput = form.querySelector('#localBootstrapCode');
      const bootstrapCode = codeInput ? codeInput.value.trim() : '';
      if (setup && bootstrapCode) payload.bootstrap_code = bootstrapCode;

      const response = await deck.requestLocalAccount(
        setup ? 'setupLocalAccount' : 'loginLocalAccount',
        setup ? '/api/asset-auth/local/setup' : '/api/asset-auth/local/login',
        payload
      );
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        const detailCode = data.detail?.code || '';
        const detailMsg = data.detail?.message || (setup ? '创建管理员失败，请核对引导码与输入信息。' : '登录失败，请稍后重试。');
        if (setup && (response.status === 409 || detailCode === 'LOCAL_ACCOUNT_EXISTS')) {
          await handleAccountExists(deck, detailMsg);
          return;
        }
        throw new Error(detailMsg);
      }
      form.reset();
      if (deck.authState && setup) {
        deck.authState.setup_required = false;
        deck.authState.setup_bootstrap_available = false;
      }
      if (Array.isArray(data.recovery_codes) && data.recovery_codes.length) {
        deck.renderLocalRecoveryCodes(data.recovery_codes);
        return;
      }
      globalScope.location.reload();
    } catch (failure) {
      if (error) {
        error.textContent = failure.message || '无法连接本地登录服务。';
        error.classList.remove('hidden');
      }
      setBusy(form, button, false);
    }
  }

  globalScope.GWLocalSetupModal = Object.freeze({
    isLoopbackHost,
    needsBootstrapCode,
    render,
    submit,
  });
})(typeof window !== 'undefined' ? window : globalThis);
