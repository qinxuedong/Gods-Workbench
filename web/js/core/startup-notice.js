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
 * Gods' Workbench - 程序启动使用公告与赞助支持弹窗 (startup-notice.js)
 *
 * 契约要点：
 * - 对齐根目录 LICENSE（FSL-1.1-Apache-2.0，2028-11-26 转 Apache 2.0）与 README.md 官方信息，零二进制；
 * - 接入 FloatingDismissal 浮层栈（Esc 仅关顶层、外点关闭、焦点捕获与返还）与双主题 Token；
 * - 仅勾选「本次版本不再提示」+ 点击底部「关闭公告」且版本来自 /api/app-info 时写入 localStorage；
 * - 区分 /api/app-info 401（触发 GWAuthGate.invalidate 并中止自动弹）与非 401 兜底降级。
 */

(function initGWStartupNotice(global, doc) {
  'use strict';

  const STORAGE_KEY = 'gw_startup_notice_ack_v1';
  const NOTICE_REVISION = '2026-12-29-r1';
  const FALLBACK_VERSION = '0.2.0';
  const MODAL_ID = 'gwStartupNoticeModal';
  const AFDIAN_URL = 'https://ifdian.net/a/godsworkbench';
  const COMMERCIAL_EMAILS = Object.freeze(['343996519@qq.com', 'qinxuedong321@gmail.com']);
  const FOCUSABLE_SELECTOR = 'a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])';

  const NOTICE_SECTIONS = Object.freeze([
    {
      heading: '01 · 免费使用与授权边界（FSL-1.1）',
      body: '本项目主代码采用 FSL-1.1-Apache-2.0 协议（Effective Date 2026-11-26，Change Date 2028-11-26 届满后自动转为 Apache 2.0）。允许个人与团队免费用于学习、研究及日常创作；在 2028-11-26 前，未经书面商业授权禁止竞争性商业用途（如转卖、出租、收费分发、竞品打包或托管 SaaS）。如需商业授权，请联系 343996519@qq.com 或 qinxuedong321@gmail.com。',
    },
    {
      heading: '02 · 禁止侵权转卖与篡改署名',
      body: '严禁收费倒卖整合包、所谓「赞助版」或代装包，严禁冒用官方名义对外分发，严禁移除、隐藏或篡改仓库中的 LICENSE 与 NOTICE 版权及商标保留声明。',
    },
    {
      heading: '03 · 自愿赞助与支持作者',
      body: '如果神工坊为您的创作带来帮助，欢迎通过官方爱发电（https://ifdian.net/a/godsworkbench）自愿支持作者持续开发与维护。赞助属自愿支持，不包含商业授权或额外功能解锁；您的早期支持记录将被长期保留，用于鸣谢与作者自愿性质的感恩回馈。',
    },
    {
      heading: '04 · 本地隐私与合法使用说明',
      body: '神工坊坚持本地优先与 Zero-Credentials 架构：您的工程素材与商业模型 API Key 仅保存于本地或您自托管的服务端安全保管库，不会上传至作者服务器。请依法合规使用本软件，并遵守所接入第三方组件及模型各自的独立许可协议。关闭公告仅关闭提示，不代表购买、赞助或获得额外授权。',
    },
  ]);

  let status = 'idle';
  let isOpen = false;
  let activeTab = 'notice';
  let currentVersion = '';
  let versionSource = 'none'; // 'none' | 'api' | 'fallback' | 'explicit'
  let sessionDismissed = false;
  let requestGen = 0;
  let autoOpenInFlight = null;
  let activeAbortController = null;
  let activeModal = null;

  const normalizeVersion = raw => String(raw ?? '').trim().replace(/^[vV]+/, '') || '';
  const makeAckValue = (version, rev = NOTICE_REVISION) => {
    const ver = normalizeVersion(version);
    return ver ? `${ver}:${String(rev || NOTICE_REVISION)}` : '';
  };
  const isTruthy = value => value === '1' || value === 'true' || value === 'yes';

  function readAcknowledgedValue() {
    try {
      const storage = global.localStorage;
      return storage && typeof storage.getItem === 'function' ? String(storage.getItem(STORAGE_KEY) || '') : '';
    } catch (_) { return ''; }
  }

  function writeAcknowledgedValue(version) {
    const value = makeAckValue(version);
    if (!value) return false;
    try {
      const storage = global.localStorage;
      if (!storage || typeof storage.setItem !== 'function') return false;
      storage.setItem(STORAGE_KEY, value);
      return true;
    } catch (_) {
      // 隐私模式或存储受限时静默降级为会话内存态，绝不抛未捕获错误。
      return false;
    }
  }

  function parseQueryParam(name) {
    try {
      const search = global.location?.search;
      if (typeof search !== 'string' || typeof global.URLSearchParams !== 'function') return '';
      return String(new global.URLSearchParams(search).get(name) || '').trim().toLowerCase();
    } catch (_) { return ''; }
  }

  function evaluateAutoOpenBlockReason() {
    try {
      if (global.top && global.self && global.self !== global.top) return 'subframe';
    } catch (_) { return 'subframe'; }
    if (isTruthy(parseQueryParam('embed')) || isTruthy(parseQueryParam('embedded'))) return 'embed_or_share';
    try {
      const p = String(global.location?.pathname || '').toLowerCase();
      if (p.includes('/embeds/') || p.includes('/share/') || p.endsWith('/asset-share.html') || p === 'asset-share.html' || doc?.body?.classList?.contains?.('share-page')) {
        return 'embed_or_share';
      }
    } catch (_) {}
    try {
      if (global.navigator?.webdriver === true && !isTruthy(parseQueryParam('show_startup_notice'))) return 'webdriver';
    } catch (_) {}
    try {
      if (!global.GWAuthGate?.isAuthenticated?.()) return 'unauthenticated';
    } catch (_) { return 'unauthenticated'; }
    try {
      if (global.GWTrustedLocal?.state === 'bootstrapping') return 'bootstrapping';
    } catch (_) {}
    try {
      if (doc?.getElementById?.('accountModal')?.classList?.contains?.('open') || doc?.getElementById?.('localRecoveryCodes') || (global.FloatingDismissal?.hasOpen?.() && !isOpen)) {
        return 'modal_open';
      }
    } catch (_) {}
    return sessionDismissed ? 'session_dismissed' : '';
  }

  function abortInFlightFetch() {
    if (!activeAbortController) return;
    try { activeAbortController.abort(); } catch (_) {}
    activeAbortController = null;
  }

  function isAuthStillValid(authRevision) {
    try {
      return (global.GWAuthGate ? global.GWAuthGate.revision : undefined) === authRevision && Boolean(global.GWAuthGate?.isAuthenticated?.());
    } catch (_) { return false; }
  }

  async function fetchAppVersion(gen, { requireAuthForAuto = false } = {}) {
    abortInFlightFetch();
    const authRevision = global.GWAuthGate ? global.GWAuthGate.revision : undefined;
    const controller = typeof global.AbortController === 'function' ? new global.AbortController() : null;
    activeAbortController = controller;
    const fetchFn = typeof global.fetch === 'function' ? global.fetch.bind(global) : null;
    const fallback = reason => ({ status: 'fallback', version: FALLBACK_VERSION, versionSource: 'fallback', reason });
    if (!fetchFn) return fallback('no_fetch');

    try {
      const options = { method: 'GET', credentials: 'same-origin', cache: 'no-store' };
      if (controller) options.signal = controller.signal;
      const response = await fetchFn('/api/app-info', options);
      if (gen !== requestGen) return { status: 'cancelled', reason: 'stale_generation' };
      if (response && response.status === 401) {
        try { global.GWAuthGate?.invalidate?.(401, authRevision, '/api/app-info'); } catch (_) {}
        return { status: 'unauthorized', reason: 'http_401' };
      }
      if (requireAuthForAuto && !isAuthStillValid(authRevision)) return { status: 'unauthorized', reason: 'auth_changed' };
      if (!response || !response.ok) return fallback(`http_${response ? response.status : 'error'}`);

      const payload = await response.json().catch(() => null);
      if (gen !== requestGen) return { status: 'cancelled', reason: 'stale_generation' };
      if (requireAuthForAuto && !isAuthStillValid(authRevision)) return { status: 'unauthorized', reason: 'auth_changed' };

      const normalized = normalizeVersion(payload && payload.version);
      return normalized ? { status: 'ok', version: normalized, versionSource: 'api', reason: 'ok' } : fallback('missing_version');
    } catch (error) {
      if (gen !== requestGen || (error && error.name === 'AbortError')) return { status: 'cancelled', reason: 'aborted' };
      return fallback('network_error');
    } finally {
      if (activeAbortController === controller) activeAbortController = null;
    }
  }

  function makeNode(tag, className, text, attrs, children) {
    const node = doc.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    if (attrs) {
      for (const [key, value] of Object.entries(attrs)) {
        if (value !== undefined && value !== null) node.setAttribute(key, String(value));
      }
    }
    if (children) {
      for (const child of children) if (child) node.appendChild(child);
    }
    return node;
  }

  function removeNode(node) {
    if (!node) return;
    try {
      if (node.parentNode?.removeChild) node.parentNode.removeChild(node);
      else node.remove?.();
    } catch (_) {}
  }

  function focusElement(node) {
    if (!node || typeof node.focus !== 'function') return;
    try { node.focus({ preventScroll: true }); }
    catch (_) { try { node.focus(); } catch (__) {} }
  }

  function getFocusableNodes(dialog) {
    if (!dialog || typeof dialog.querySelectorAll !== 'function') return [];
    return Array.from(dialog.querySelectorAll(FOCUSABLE_SELECTOR) || []).filter(el => (
      Boolean(el) && !el.disabled && !el.hidden &&
      !el.closest?.('[hidden], [inert], [aria-hidden="true"]') &&
      !(el.style && (el.style.display === 'none' || el.style.visibility === 'hidden'))
    ));
  }

  async function copyEmailText(email) {
    const target = String(email || '').trim();
    if (!target) return { ok: false, reason: 'empty' };
    const clipboard = global.navigator?.clipboard;
    if (clipboard && typeof clipboard.writeText === 'function') {
      try {
        await clipboard.writeText(target);
        return { ok: true, method: 'clipboard' };
      } catch (_) {}
    }
    if (doc && typeof doc.execCommand === 'function' && typeof doc.createElement === 'function' && doc.body) {
      let textarea = null;
      try {
        textarea = makeNode('textarea', '', '', { readonly: '', 'aria-hidden': 'true' });
        textarea.value = target;
        if (textarea.style) Object.assign(textarea.style, { position: 'fixed', opacity: '0', pointerEvents: 'none' });
        doc.body.appendChild(textarea);
        textarea.focus?.();
        textarea.select?.();
        if (doc.execCommand('copy') === true) return { ok: true, method: 'execCommand' };
      } catch (_) {}
      finally { removeNode(textarea); }
    }
    return { ok: false, reason: 'permission_denied' };
  }

  function updateModalHeaderAndVersion() {
    if (!activeModal) return;
    const displayVer = currentVersion || FALLBACK_VERSION;
    const isSponsor = activeTab === 'sponsor';
    activeModal.kicker.textContent = isSponsor
      ? `GODS' WORKBENCH · 赞助与商业授权 · v${displayVer}`
      : `GODS' WORKBENCH · 使用公告 · v${displayVer}`;
    activeModal.title.textContent = isSponsor ? '赞助与商业授权' : '本地优先，尊重创作';
    activeModal.backdrop.setAttribute('data-gw-startup-notice-tab', activeTab);
    activeModal.noticePanel.hidden = isSponsor;
    activeModal.sponsorPanel.hidden = !isSponsor;
    activeModal.toSponsorBtn.hidden = isSponsor;
    activeModal.toNoticeBtn.hidden = !isSponsor;
    if (activeModal.toSponsorBtn.style) activeModal.toSponsorBtn.style.display = isSponsor ? 'none' : '';
    if (activeModal.toNoticeBtn.style) activeModal.toNoticeBtn.style.display = isSponsor ? '' : 'none';

    const isFallback = versionSource === 'fallback';
    activeModal.versionNote.hidden = !isFallback;
    if (activeModal.versionNote.style) activeModal.versionNote.style.display = isFallback ? '' : 'none';
    activeModal.versionNote.textContent = isFallback
      ? `版本信息读取失败，当前显示兜底版本 v${displayVer}；本次关闭不会写入「本次版本不再提示」记录，接口恢复后将按真实版本重新确认。`
      : '';
  }

  function buildEmailRow(email, copyStatus) {
    const copyBtn = makeNode('button', 'hw-btn btn-size-sm', '复制邮箱', {
      'data-gw-copy-email': email, 'aria-label': `复制商业授权邮箱 ${email}`,
    });
    copyBtn.type = 'button';
    copyBtn.addEventListener('click', async () => {
      const result = await copyEmailText(email);
      if (!activeModal || activeModal.copyStatus !== copyStatus) return;
      copyStatus.setAttribute('data-copy-state', result.ok ? 'ok' : 'error');
      copyStatus.textContent = result.ok
        ? `已复制商业授权邮箱：${email}`
        : `复制失败（剪贴板权限受限或不可用），请手动选中邮箱复制：${email}`;
    });
    return makeNode('div', 'gw-startup-notice-email-row', null, null, [
      makeNode('span', 'gw-startup-notice-email-addr', email, { 'data-gw-email-text': email }),
      copyBtn,
    ]);
  }

  function buildSponsorPanel() {
    const afdianLink = makeNode('a', 'hw-btn hw-btn-gold btn-size-sm gw-startup-notice-sponsor-link', '前往爱发电支持', {
      'data-gw-startup-notice-afdian': 'true',
    });
    afdianLink.href = AFDIAN_URL;
    afdianLink.target = '_blank';
    afdianLink.rel = 'noopener noreferrer';

    const copyStatus = makeNode('p', 'gw-startup-notice-copy-status', '', {
      role: 'status', 'aria-live': 'polite', 'data-gw-copy-status': 'true', 'data-copy-state': 'idle',
    });
    const sponsorPanel = makeNode('div', 'gw-startup-notice-panel', null, { 'data-gw-startup-notice-panel': 'sponsor' }, [
      makeNode('section', 'gw-startup-notice-sponsor-hero', null, null, [
        makeNode('div', 'gw-startup-notice-sponsor-copy', null, null, [
          makeNode('h3', 'gw-startup-notice-section-title', '官方爱发电自愿赞助'),
          makeNode('p', 'gw-startup-notice-section-body', '所有赞助均用于日常研发、多模型兼容性测试与基础设施维护。赞助属自愿支持，不包含商业授权或任何付费功能解锁。'),
        ]),
        afdianLink,
      ]),
      makeNode('section', 'gw-startup-notice-section', null, null, [
        makeNode('h3', 'gw-startup-notice-section-title', '商业授权联系邮箱（FSL-1.1 竞争性商业用途）'),
        makeNode('p', 'gw-startup-notice-section-body', '如需在 2028-11-26 前将神工坊用于竞争性商业产品、付费分发或托管 SaaS 服务，请通过以下官方邮箱洽谈书面商业授权：'),
        makeNode('div', 'gw-startup-notice-email-list', null, null, COMMERCIAL_EMAILS.map(email => buildEmailRow(email, copyStatus))),
        copyStatus,
      ]),
      makeNode('section', 'gw-startup-notice-section', null, null, [
        makeNode('h3', 'gw-startup-notice-section-title', '早期支持者鸣谢与非投资说明'),
        makeNode('p', 'gw-startup-notice-section-body', '赞助时可在备注留下您的 GitHub ID 或希望展示的署名，名单将定期同步至项目致谢区。您的爱发电支持记录将被长期保留，若项目未来推出增值服务或实现商业化收益，将作为作者自愿性质的「早期支持者感恩回馈」依据；该说明不构成任何投资、分红或收益承诺。'),
      ]),
    ]);
    sponsorPanel.hidden = true;
    return { sponsorPanel, afdianLink, copyStatus };
  }

  function buildFooter() {
    const ackCheckbox = makeNode('input', 'gw-startup-notice-ack-checkbox', null, { 'data-gw-startup-notice-ack': 'true' });
    ackCheckbox.type = 'checkbox';
    ackCheckbox.id = 'gwStartupNoticeAckCheckbox';
    ackCheckbox.checked = false;

    const toSponsorBtn = makeNode('button', 'hw-btn btn-size-sm', '赞助作者', { 'data-gw-startup-notice-action': 'to-sponsor' });
    toSponsorBtn.type = 'button';
    const toNoticeBtn = makeNode('button', 'hw-btn btn-size-sm', '返回公告', { 'data-gw-startup-notice-action': 'to-notice' });
    toNoticeBtn.type = 'button';
    toNoticeBtn.hidden = true;

    // 底部主按钮严禁携带 data-floating-close，避免 FloatingDismissal 捕获阶段拦截勾选持久化。
    const primaryCloseBtn = makeNode('button', 'hw-btn hw-btn-gold btn-size-sm', '关闭公告', { 'data-gw-startup-notice-action': 'primary-close' });
    primaryCloseBtn.type = 'button';

    const footer = makeNode('footer', 'gw-startup-notice-footer', null, null, [
      makeNode('div', 'gw-startup-notice-ack-wrap', null, null, [
        makeNode('label', 'gw-startup-notice-ack-label', null, { for: 'gwStartupNoticeAckCheckbox' }, [
          ackCheckbox, makeNode('span', '', '本次版本不再提示'),
        ]),
        makeNode('p', 'gw-startup-notice-ack-hint', '版本更新或公告修订后会再次显示'),
      ]),
      makeNode('div', 'gw-startup-notice-actions', null, null, [toSponsorBtn, toNoticeBtn, primaryCloseBtn]),
    ]);
    return { footer, ackCheckbox, toSponsorBtn, toNoticeBtn, primaryCloseBtn };
  }

  function buildModal(previousFocus) {
    const kicker = makeNode('p', 'gw-startup-notice-kicker', '', { 'data-gw-startup-notice-kicker': 'true' });
    kicker.id = 'gwStartupNoticeKicker';
    const title = makeNode('h2', 'gw-startup-notice-title', '本地优先，尊重创作');
    title.id = 'gwStartupNoticeTitle';
    // 仅右上角 × 按钮带 data-floating-close，走不持久化关闭。
    const closeBtn = makeNode('button', 'btn-hw-round gw-startup-notice-close', null, {
      'aria-label': '关闭使用公告', 'data-gw-startup-notice-close': 'x', 'data-floating-close': '',
    }, [makeNode('span', 'btn-hw-round-inner', '×', { 'aria-hidden': 'true' })]);
    closeBtn.type = 'button';
    const header = makeNode('header', 'gw-startup-notice-header', null, null, [
      makeNode('div', 'gw-startup-notice-heading', null, null, [kicker, title]),
      closeBtn,
    ]);

    const versionNote = makeNode('p', 'gw-startup-notice-version-note', '', {
      role: 'status', 'aria-live': 'polite', 'data-gw-startup-notice-version-note': 'true',
    });
    versionNote.hidden = true;
    const noticePanel = makeNode('div', 'gw-startup-notice-panel', null, { 'data-gw-startup-notice-panel': 'notice' },
      NOTICE_SECTIONS.map(item => makeNode('section', 'gw-startup-notice-section', null, null, [
        makeNode('h3', 'gw-startup-notice-section-title', item.heading),
        makeNode('p', 'gw-startup-notice-section-body', item.body),
      ]))
    );
    const { sponsorPanel, afdianLink, copyStatus } = buildSponsorPanel();
    const { footer, ackCheckbox, toSponsorBtn, toNoticeBtn, primaryCloseBtn } = buildFooter();

    const body = makeNode('div', 'gw-startup-notice-body', null, null, [versionNote, noticePanel, sponsorPanel]);
    body.id = 'gwStartupNoticeDesc';
    const dialog = makeNode('div', 'hw-modal-dialog gw-startup-notice-dialog', null, {
      role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'gwStartupNoticeTitle',
      'aria-describedby': 'gwStartupNoticeDesc', 'data-floating-content': '', tabindex: '-1',
    }, [header, body, footer]);
    const backdrop = makeNode('div', 'hw-modal-backdrop gw-startup-notice-backdrop', null, {
      'data-gw-startup-notice': 'true', 'data-gw-startup-notice-tab': activeTab,
      'data-floating-surface': 'startup-notice', 'data-floating-kind': 'modal',
      'data-floating-dismiss': 'outside', 'data-floating-escape': 'close-only',
    }, [dialog]);
    backdrop.id = MODAL_ID;

    return {
      backdrop, dialog, kicker, title, closeBtn, body, versionNote,
      noticePanel, sponsorPanel, afdianLink, copyStatus,
      ackCheckbox, toSponsorBtn, toNoticeBtn, primaryCloseBtn,
      previousFocus, keydownHandler: null, unregisterFloating: null,
    };
  }

  function focusCurrentPanel() {
    if (!activeModal) return;
    focusElement(activeTab === 'sponsor'
      ? (activeModal.afdianLink || activeModal.toNoticeBtn || activeModal.dialog)
      : (activeModal.primaryCloseBtn || getFocusableNodes(activeModal.dialog)[0] || activeModal.dialog));
  }

  function switchTab(nextTab) {
    activeTab = nextTab === 'sponsor' ? 'sponsor' : 'notice';
    if (!activeModal) return;
    updateModalHeaderAndVersion();
    if (activeModal.body) activeModal.body.scrollTop = 0;
    focusCurrentPanel();
  }

  function createModalKeydownHandler(modal) {
    // 兜底保障 Esc 与 Tab 焦点循环，即便 FloatingDismissal 未加载或处于独立单测环境。
    return event => {
      if (!activeModal || activeModal !== modal) return;
      const key = event?.key || '';
      if (key === 'Escape' || key === 'Esc') {
        event.preventDefault?.();
        event.stopPropagation?.();
        close({ persist: false, reason: 'escape' });
        return;
      }
      if (key !== 'Tab') return;
      const focusables = getFocusableNodes(modal.dialog);
      if (!focusables.length) { event.preventDefault?.(); focusElement(modal.dialog); return; }
      const index = focusables.indexOf(doc ? doc.activeElement : null);
      if (event.shiftKey && index <= 0) {
        event.preventDefault?.();
        focusElement(focusables[focusables.length - 1]);
      } else if (!event.shiftKey && (index === -1 || index === focusables.length - 1)) {
        event.preventDefault?.();
        focusElement(focusables[0]);
      }
    };
  }

  function mountAndShowModal(previousFocus) {
    if (doc?.querySelectorAll) {
      for (const node of Array.from(doc.querySelectorAll(`#${MODAL_ID}, [data-gw-startup-notice="true"]`) || [])) {
        if (!activeModal || node !== activeModal.backdrop) removeNode(node);
      }
    }
    if (activeModal?.backdrop && activeModal.backdrop.isConnected !== false) {
      updateModalHeaderAndVersion();
      activeModal.backdrop.classList.add('open');
      focusCurrentPanel();
      return;
    }

    const modal = buildModal(previousFocus);
    activeModal = modal;
    isOpen = true;
    status = 'open';
    modal.closeBtn.addEventListener('click', () => close({ persist: false, reason: 'close-button-x' }));
    modal.primaryCloseBtn.addEventListener('click', () => close({ persist: Boolean(modal.ackCheckbox.checked), reason: 'primary-close' }));
    modal.toSponsorBtn.addEventListener('click', () => switchTab('sponsor'));
    modal.toNoticeBtn.addEventListener('click', () => switchTab('notice'));
    modal.backdrop.addEventListener('click', event => {
      if (event && event.target === modal.backdrop) close({ persist: false, reason: 'backdrop' });
    });

    modal.keydownHandler = createModalKeydownHandler(modal);
    updateModalHeaderAndVersion();
    doc?.body?.appendChild?.(modal.backdrop);
    doc?.addEventListener?.('keydown', modal.keydownHandler);
    modal.backdrop.classList.add('open');

    if (typeof global.FloatingDismissal?.register === 'function') {
      try {
        modal.unregisterFloating = global.FloatingDismissal.register(modal.backdrop, {
          surface: 'startup-notice', kind: 'modal', content: modal.dialog, trigger: previousFocus || null,
          close: () => close({ persist: false, reason: 'floating-dismissal' }),
        });
      } catch (_) { modal.unregisterFloating = null; }
    }
    focusCurrentPanel();
  }

  function close(options = {}) {
    const persist = Boolean(options && typeof options === 'object' && options.persist);
    requestGen += 1;
    abortInFlightFetch();
    const modal = activeModal;
    if (!modal && !isOpen) return false;
    if (persist && modal?.ackCheckbox?.checked && versionSource === 'api' && currentVersion) {
      writeAcknowledgedValue(currentVersion);
    }
    sessionDismissed = true;
    isOpen = false;
    status = 'closed';
    activeModal = null;
    if (modal) {
      if (modal.keydownHandler) { try { doc?.removeEventListener?.('keydown', modal.keydownHandler); } catch (_) {} }
      try { modal.unregisterFloating?.(); } catch (_) {}
      try { modal.backdrop.classList.remove('open'); } catch (_) {}
      removeNode(modal.backdrop);
      const target = modal.previousFocus;
      if (target && typeof target.focus === 'function' && target.isConnected !== false && !target.hidden && !target.disabled) {
        focusElement(target);
      }
    }
    return true;
  }

  async function refreshOpenVersion(gen) {
    const fetched = await fetchAppVersion(gen, { requireAuthForAuto: false });
    if (gen !== requestGen || !isOpen || !activeModal) return false;
    if (fetched.status === 'ok') {
      currentVersion = fetched.version;
      versionSource = 'api';
      updateModalHeaderAndVersion();
    } else if (fetched.status === 'fallback' || fetched.status === 'unauthorized') {
      currentVersion = FALLBACK_VERSION;
      versionSource = 'fallback';
      updateModalHeaderAndVersion();
    }
    return true;
  }

  async function open(options = {}) {
    const opts = options && typeof options === 'object' ? options : {};
    const targetTab = opts.tab === 'sponsor' ? 'sponsor' : 'notice';
    const explicitVersion = normalizeVersion(opts.version);
    const trigger = opts.trigger || doc?.activeElement || null;
    // 显式打开始终推进代际并取消旧请求，避免并发返回错乱。
    const gen = ++requestGen;
    abortInFlightFetch();
    if (explicitVersion) {
      currentVersion = explicitVersion;
      versionSource = opts.versionSource === 'fallback' ? 'fallback' : 'api';
    }
    if (isOpen && activeModal) {
      switchTab(targetTab);
      return !explicitVersion && versionSource === 'none' ? refreshOpenVersion(gen) : true;
    }
    activeTab = targetTab;
    if (!currentVersion) currentVersion = explicitVersion || FALLBACK_VERSION;
    mountAndShowModal(trigger);
    return !explicitVersion && versionSource !== 'api' ? refreshOpenVersion(gen) : true;
  }

  async function runAutoOpenCheck(gen) {
    const fetched = await fetchAppVersion(gen, { requireAuthForAuto: true });
    if (gen !== requestGen) { if (!isOpen) status = 'cancelled'; return { outcome: 'cancelled', reason: 'stale_generation' }; }
    if (fetched.status === 'cancelled') { if (!isOpen) status = 'cancelled'; return { outcome: 'cancelled', reason: fetched.reason || 'aborted' }; }
    if (fetched.status === 'unauthorized') { status = 'suppressed'; return { outcome: 'unauthorized', reason: fetched.reason || 'http_401' }; }
    // 异步拉取期间再次复查避让守卫（防止期间弹出登录/其他浮窗或已关闭）。
    const postBlock = evaluateAutoOpenBlockReason();
    if (postBlock) { status = 'suppressed'; return { outcome: 'suppressed', reason: postBlock }; }
    if (fetched.status === 'ok') {
      currentVersion = fetched.version;
      versionSource = 'api';
      const acked = readAcknowledgedValue();
      const expectedAck = makeAckValue(currentVersion, NOTICE_REVISION);
      if (acked && expectedAck && acked === expectedAck) {
        status = 'suppressed';
        return { outcome: 'suppressed', reason: 'already_acknowledged' };
      }
    } else {
      // 非 401 异常降级：使用兜底版本展示，但不写 localStorage 也不覆盖既有记录。
      currentVersion = FALLBACK_VERSION;
      versionSource = 'fallback';
    }
    activeTab = 'notice';
    mountAndShowModal(doc?.activeElement || null);
    return { outcome: 'opened', reason: 'auto' };
  }

  function maybeAutoOpen() {
    if (isOpen && activeModal) return Promise.resolve({ outcome: 'opened', reason: 'already_open' });
    if (autoOpenInFlight) return autoOpenInFlight;
    const blockReason = evaluateAutoOpenBlockReason();
    if (blockReason) { status = 'suppressed'; return Promise.resolve({ outcome: 'suppressed', reason: blockReason }); }
    const gen = ++requestGen;
    status = 'checking';
    const task = runAutoOpenCheck(gen);
    autoOpenInFlight = task;
    task.finally(() => { if (autoOpenInFlight === task) autoOpenInFlight = null; });
    return task;
  }

  function getState() {
    return Object.freeze({
      status, open: isOpen, tab: activeTab, version: currentVersion,
      versionSource, noticeRevision: NOTICE_REVISION, sessionDismissed,
      acknowledgedValue: readAcknowledgedValue(),
    });
  }

  global.GWStartupNotice = Object.freeze({
    STORAGE_KEY, NOTICE_REVISION, FALLBACK_VERSION, AFDIAN_URL, COMMERCIAL_EMAILS,
    open, close, maybeAutoOpen, getState,
  });
})(window, document);
