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
 * Gods' Workbench - 付费模型发送确认弹窗 (chat-confirm-modal.js)
 *
 * QIN-748：以黑金硬件浮窗（.hw-modal-backdrop / .hw-modal-dialog，GW-UI-FW-01）
 * 替代浏览器原生 window.confirm，并在弹窗内提供「不再弹窗（后续直接发送）」偏好：
 * - 勾选后点击确认才持久化到 localStorage 独立键 gw_chat_send_skip_confirm_v1；
 * - 仅勾选但取消 / Esc / 点击遮罩绝不写入偏好，也不触发发送；
 * - localStorage 不可用时降级为每次弹窗，不阻断本次发送；
 * - 已启用偏好时，计费提示旁通过 [data-gw-confirm-skip-recovery] 按钮提供恢复入口。
 */

window.WorkbenchChatConfirm = (function () {
  'use strict';

  const STORAGE_KEY = 'gw_chat_send_skip_confirm_v1';
  const DIALOG_ID = 'gwChatConfirmModal';
  const RECOVERY_SELECTOR = '[data-gw-confirm-skip-recovery]';
  const STATUS_SELECTOR = '[data-gw-confirm-skip-status]';
  const DEFAULT_MESSAGE = '即将向服务端配置的真实模型发送此消息，可能产生费用；本次不会自动重试。是否继续？';

  let activeDialog = null;

  function queryAll(selector) {
    try {
      if (typeof document.querySelectorAll !== 'function') return [];
      return Array.from(document.querySelectorAll(selector) || []);
    } catch (_) {
      return [];
    }
  }

  function getStorage() {
    try { return window.localStorage || null; } catch (_) { return null; }
  }

  function isSkipEnabled() {
    try {
      const storage = getStorage();
      return Boolean(storage) && storage.getItem(STORAGE_KEY) === '1';
    } catch (_) {
      return false;
    }
  }

  function persistSkipEnabled() {
    try {
      const storage = getStorage();
      if (!storage || typeof storage.setItem !== 'function') return false;
      storage.setItem(STORAGE_KEY, '1');
      return storage.getItem(STORAGE_KEY) === '1';
    } catch (_) {
      // 隐私模式 / 存储被禁用：降级为每次弹窗，不阻断本次发送。
      return false;
    }
  }

  function clearSkipPreference() {
    try {
      const storage = getStorage();
      if (storage && typeof storage.removeItem === 'function') storage.removeItem(STORAGE_KEY);
    } catch (_) {}
  }

  function setStatusText(text) {
    queryAll(STATUS_SELECTOR).forEach(node => { node.textContent = text; });
  }

  // 计费提示旁的低干扰恢复入口：仅当「不再弹窗」已启用时显示。
  function syncRecoveryControls() {
    const enabled = isSkipEnabled();
    queryAll(RECOVERY_SELECTOR).forEach(button => {
      if (!button.__gwConfirmSkipBound && typeof button.addEventListener === 'function') {
        button.__gwConfirmSkipBound = true;
        button.addEventListener('click', event => {
          if (event && typeof event.preventDefault === 'function') event.preventDefault();
          restorePrompt();
        });
      }
      button.hidden = !enabled;
      // .hw-btn 自带 display:flex 会压过 UA 的 [hidden] 规则，必须同步内联 display 才能真正隐藏。
      if (button.style) {
        button.style.display = enabled ? '' : 'none';
      }
      if (typeof button.setAttribute === 'function') {
        button.setAttribute('aria-hidden', enabled ? 'false' : 'true');
      }
    });
    return enabled;
  }

  function restorePrompt() {
    clearSkipPreference();
    syncRecoveryControls();
    setStatusText('已恢复发送前确认');
    return true;
  }

  function makeNode(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function focusElement(node) {
    if (!node || typeof node.focus !== 'function') return;
    try { node.focus({ preventScroll: true }); } catch (_) {
      try { node.focus(); } catch (_) {}
    }
  }

  function buildDialog(message) {
    const backdrop = makeNode('div', 'hw-modal-backdrop');
    backdrop.id = DIALOG_ID;
    backdrop.setAttribute('data-gw-chat-confirm-modal', 'true');

    const dialog = makeNode('div', 'hw-modal-dialog w-[480px] max-w-[calc(100vw-24px)] p-4 text-slate-200');
    dialog.setAttribute('role', 'alertdialog');
    dialog.setAttribute('aria-modal', 'true');
    dialog.setAttribute('aria-labelledby', 'gwChatConfirmTitle');
    dialog.setAttribute('aria-describedby', 'gwChatConfirmDesc');
    dialog.setAttribute('tabindex', '-1');
    backdrop.appendChild(dialog);

    const header = makeNode('div', 'flex items-center justify-between pb-2 mb-3 border-b border-white/10');
    const titleWrap = makeNode('div', 'flex items-center space-x-2');
    const titleIcon = makeNode('i', 'w-4 h-4 text-[#dfc384]');
    titleIcon.setAttribute('data-lucide', 'triangle-alert');
    titleIcon.setAttribute('aria-hidden', 'true');
    const title = makeNode('h3', 'text-slate-100 gw-type-title', '确认发送到真实模型');
    title.id = 'gwChatConfirmTitle';
    titleWrap.appendChild(titleIcon);
    titleWrap.appendChild(title);

    const closeBtn = makeNode('button', 'btn-hw-round');
    closeBtn.type = 'button';
    closeBtn.setAttribute('aria-label', '关闭并取消发送');
    closeBtn.setAttribute('data-gw-chat-confirm-cancel', 'true');
    closeBtn.setAttribute('data-floating-close', '');
    const closeInner = makeNode('span', 'btn-hw-round-inner', '×');
    closeInner.setAttribute('aria-hidden', 'true');
    closeBtn.appendChild(closeInner);
    header.appendChild(titleWrap);
    header.appendChild(closeBtn);
    dialog.appendChild(header);

    const description = makeNode('p', 'gw-type-body-md text-amber-200/90 leading-relaxed', message);
    description.id = 'gwChatConfirmDesc';
    dialog.appendChild(description);

    const skipLabel = makeNode('label', 'mt-3 flex items-center gap-2 gw-type-body-md text-slate-200 cursor-pointer select-none');
    const skipCheckbox = makeNode('input', 'w-4 h-4 shrink-0');
    skipCheckbox.type = 'checkbox';
    skipCheckbox.id = 'gwChatConfirmSkipCheckbox';
    skipCheckbox.checked = false;
    skipCheckbox.setAttribute('data-gw-chat-confirm-skip', 'true');
    if (skipCheckbox.style) {
      const checkboxStyle = skipCheckbox.style;
      checkboxStyle.accentColor = 'var(--gold-primary, #dfc384)';
      checkboxStyle.borderColor = 'rgba(223, 195, 132, 0.55)';
      checkboxStyle.borderRadius = '3px';
      checkboxStyle.cursor = 'pointer';
    }
    // Tailwind preflight 把原生 checkbox 设成 appearance:none + currentColor 勾选底色，这里用内联样式统一成黑金选中态。
    const paintSkipCheckbox = () => {
      if (!skipCheckbox.style) return;
      const checkboxStyle = skipCheckbox.style;
      checkboxStyle.backgroundColor = skipCheckbox.checked ? 'var(--gold-primary, #dfc384)' : '#0d1017';
      checkboxStyle.backgroundImage = skipCheckbox.checked
        ? "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16'%3E%3Cpath d='M3.2 8.4l3 3 6.6-6.8' fill='none' stroke='%230b0d12' stroke-width='2.2' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E\")"
        : 'none';
      checkboxStyle.backgroundSize = '100% 100%';
      checkboxStyle.backgroundPosition = 'center';
      checkboxStyle.backgroundRepeat = 'no-repeat';
    };
    if (typeof skipCheckbox.addEventListener === 'function') {
      skipCheckbox.addEventListener('change', paintSkipCheckbox);
    }
    paintSkipCheckbox();
    const skipText = makeNode('span', '', '不再弹窗（后续直接发送）');
    skipLabel.appendChild(skipCheckbox);
    skipLabel.appendChild(skipText);
    dialog.appendChild(skipLabel);

    const footer = makeNode('div', 'mt-4 pt-3 border-t border-white/10 flex justify-end space-x-2');
    const cancelBtn = makeNode('button', 'hw-btn gw-type-body-md', '取消');
    cancelBtn.type = 'button';
    cancelBtn.setAttribute('data-gw-chat-confirm-cancel', 'true');
    cancelBtn.setAttribute('data-floating-close', '');
    const confirmBtn = makeNode('button', 'hw-btn hw-btn-gold gw-type-body-md', '确认发送');
    confirmBtn.type = 'button';
    confirmBtn.setAttribute('data-gw-chat-confirm-accept', 'true');
    footer.appendChild(cancelBtn);
    footer.appendChild(confirmBtn);
    dialog.appendChild(footer);

    return { backdrop, dialog, closeBtn, skipCheckbox, cancelBtn, confirmBtn };
  }

  function openDialog(message, resolve) {
    const previousFocus = document.activeElement || null;
    const { backdrop, dialog, closeBtn, skipCheckbox, cancelBtn, confirmBtn } = buildDialog(message);

    function finalize(accepted) {
      if (!activeDialog) return;
      const current = activeDialog;
      activeDialog = null;
      if (current.keydownHandler && typeof document.removeEventListener === 'function') {
        document.removeEventListener('keydown', current.keydownHandler);
      }
      if (current.unregister) { try { current.unregister(); } catch (_) {} }
      backdrop.classList.remove('open');
      if (backdrop.parentNode && typeof backdrop.parentNode.removeChild === 'function') {
        backdrop.parentNode.removeChild(backdrop);
      } else if (typeof backdrop.remove === 'function') {
        backdrop.remove();
      }
      if (previousFocus && typeof previousFocus.focus === 'function' && previousFocus.isConnected !== false) {
        focusElement(previousFocus);
      }
      resolve(Boolean(accepted));
    }

    function trapFocus(event) {
      const focusables = [closeBtn, skipCheckbox, cancelBtn, confirmBtn].filter(node => node && !node.disabled);
      if (!focusables.length) return;
      const index = focusables.indexOf(document.activeElement || null);
      if (event.shiftKey) {
        if (index <= 0) {
          if (typeof event.preventDefault === 'function') event.preventDefault();
          focusElement(focusables[focusables.length - 1]);
        }
      } else if (index === -1 || index === focusables.length - 1) {
        if (typeof event.preventDefault === 'function') event.preventDefault();
        focusElement(focusables[0]);
      }
    }

    function keydownHandler(event) {
      if (!activeDialog) return;
      const key = event.key || '';
      if (key === 'Escape' || key === 'Esc') {
        if (typeof event.preventDefault === 'function') event.preventDefault();
        finalize(false);
        return;
      }
      if (key === 'Tab') trapFocus(event);
    }

    closeBtn.addEventListener('click', () => finalize(false));
    cancelBtn.addEventListener('click', () => finalize(false));
    confirmBtn.addEventListener('click', () => {
      if (skipCheckbox.checked) {
        persistSkipEnabled();
        setStatusText('');
        syncRecoveryControls();
      }
      finalize(true);
    });
    backdrop.addEventListener('click', event => {
      if (event && event.target === backdrop) finalize(false);
    });
    document.addEventListener('keydown', keydownHandler);
    document.body.appendChild(backdrop);

    activeDialog = {
      backdrop, dialog, skipCheckbox, cancelBtn, confirmBtn, closeBtn,
      keydownHandler, unregister: null
    };

    backdrop.classList.add('open');
    if (window.lucide && typeof window.lucide.createIcons === 'function') {
      try { window.lucide.createIcons(); } catch (_) {}
    }
    focusElement(cancelBtn);

    // 已加载 FloatingDismissal 时走统一浮窗治理：Esc / 点击遮罩 / 关闭控件均回调 finalize(false)。
    const floating = window.FloatingDismissal;
    if (floating && typeof floating.register === 'function') {
      const unregister = floating.register(backdrop, {
        kind: 'modal',
        content: dialog,
        close: () => finalize(false)
      });
      activeDialog.unregister = typeof unregister === 'function' ? unregister : null;
    }
  }

  function confirmSend(options) {
    if (isSkipEnabled()) return Promise.resolve(true);
    if (activeDialog) return Promise.resolve(false);
    const message = options && typeof options.message === 'string' && options.message.trim()
      ? options.message
      : DEFAULT_MESSAGE;
    return new Promise(resolve => openDialog(message, resolve));
  }

  function initRecoveryUi() {
    syncRecoveryControls();
  }

  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading' && typeof document.addEventListener === 'function') {
      document.addEventListener('DOMContentLoaded', initRecoveryUi);
    } else {
      initRecoveryUi();
    }
  }

  return {
    STORAGE_KEY,
    DEFAULT_MESSAGE,
    isSkipEnabled,
    confirmSend,
    restorePrompt,
    syncRecoveryControls,
    isDialogOpen: () => Boolean(activeDialog)
  };
})();