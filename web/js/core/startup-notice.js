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
 * QIN-814：
 * - 对齐根目录 LICENSE（FSL-1.1-Apache-2.0，Change Date 2028-11-26 转 Apache 2.0）
 *   与 README.md 官方赞助/商业授权信息真源，零二进制入仓；
 * - 遵守 GW-UI-FW-01（右上角 ×、Escape 仅关顶层、遮罩关闭、焦点捕获与返还、FloatingDismissal）
 *   及 GW-UI-THM-01（dark / light 双主题）；
 * - 仅当主动勾选「本次版本不再提示」并点击底部「关闭公告」主按钮且版本号来自 /api/app-info
 *   时才持久化到 localStorage['gw_startup_notice_ack_v1']（<app_version>:<notice_rev>）；
 * - 严格区分 /api/app-info 401（触发 GWAuthGate.invalidate 并中止自动弹出）与非 401 降级。
 */

(function initGWStartupNotice(global, doc) {
  'use strict';

  const STORAGE_KEY = 'gw_startup_notice_ack_v1';
  const NOTICE_REVISION = '2026-12-29-r1';
  const FALLBACK_VERSION = '0.2.0';
  const MODAL_ID = 'gwStartupNoticeModal';
  const AFDIAN_URL = 'https://ifdian.net/a/godsworkbench';
  const COMMERCIAL_EMAILS = Object.freeze([
    '343996519@qq.com',
    'qinxuedong321@gmail.com',
  ]);
  const FOCUSABLE_SELECTOR = [
    'a[href]',
    'button:not([disabled])',
    'input:not([disabled])',
    'select:not([disabled])',
    'textarea:not([disabled])',
    '[tabindex]:not([tabindex="-1"])',
  ].join(',');

  const NOTICE_SECTIONS = Object.freeze([
    Object.freeze({
      heading: '01 · 免费使用与授权边界（FSL-1.1）',
      body: '本项目主代码采用 FSL-1.1-Apache-2.0 协议（Effective Date 2026-11-26，Change Date 2028-11-26 届满后自动转为 Apache 2.0）。允许个人与团队免费用于学习、研究及日常创作；在 2028-11-26 前，未经书面商业授权禁止竞争性商业用途（如转卖、出租、收费分发、竞品打包或托管 SaaS）。如需商业授权，请联系 343996519@qq.com 或 qinxuedong321@gmail.com。',
    }),
    Object.freeze({
      heading: '02 · 禁止侵权转卖与篡改署名',
      body: '严禁收费倒卖整合包、所谓「赞助版」或代装包，严禁冒用官方名义对外分发，严禁移除、隐藏或篡改仓库中的 LICENSE 与 NOTICE 版权及商标保留声明。',
    }),
    Object.freeze({
      heading: '03 · 自愿赞助与支持作者',
      body: '如果神工坊为您的创作带来帮助，欢迎通过官方爱发电（https://ifdian.net/a/godsworkbench）自愿支持作者持续开发与维护。赞助属自愿支持，不包含商业授权或额外功能解锁；您的早期支持记录将被长期保留，用于鸣谢与作者自愿性质的感恩回馈。',
    }),
    Object.freeze({
      heading: '04 · 本地隐私与合法使用说明',
      body: '神工坊坚持本地优先与 Zero-Credentials 架构：您的工程素材与商业模型 API Key 仅保存于本地或您自托管的服务端安全保管库，不会上传至作者服务器。请依法合规使用本软件，并遵守所接入第三方组件及模型各自的独立许可协议。关闭公告仅关闭提示，不代表购买、赞助或获得额外授权。',
    }),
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

  function normalizeVersion(raw) {
    const text = String(raw ?? '').trim().replace(/^[vV]+/, '');
    return text || '';
  }

  function makeAckValue(version, rev = NOTICE_REVISION) {
    const ver = normalizeVersion(version);
    if (!ver) return '';
    return `${ver}:${String(rev || NOTICE_REVISION)}`;
  }

  function getStorage() {
    try {
      return global.localStorage || null;
    } catch (_) {
      return null;
    }
  }

  function readAcknowledgedValue() {
    try {
      const storage = getStorage();
      if (!storage || typeof storage.getItem !== 'function') return '';
      return String(storage.getItem(STORAGE_KEY) || '');
    } catch (_) {
      return '';
    }
  }

  function writeAcknowledgedValue(version) {
    const value = makeAckValue(version);
    if (!value) return false;
    try {
      const storage = getStorage();
      if (!storage || typeof storage.setItem !== 'function') return false;
      storage.setItem(STORAGE_KEY, value);
      return true;
    } catch (_) {
      // 隐私模式或存储受限：安全降级为会话内存态，绝不抛未捕获错误。
      return false;
    }
  }

  function currentLocation() {
    try {
      return global.location || null;
    } catch (_) {
      return null;
    }
  }

  function parseQueryParam(name) {
    try {
      const loc = currentLocation();
      if (!loc || typeof loc.search !== 'string' || typeof global.URLSearchParams !== 'function') return '';
      return String(new global.URLSearchParams(loc.search).get(name) || '').trim().toLowerCase();
    } catch (_) {
      return '';
    }
  }

  function isTruthyParam(value) {
    return value === '1' || value === 'true' || value === 'yes';
  }

  function isSubframeWindow() {
    try {
      return Boolean(global.top && global.self && global.self !== global.top);
    } catch (_) {
      // 跨域访问 window.top 抛异常时按子 iframe 保守拦截。
      return true;
    }
  }

  function isEmbedOrSharePage() {
    if (isTruthyParam(parseQueryParam('embed')) || isTruthyParam(parseQueryParam('embedded'))) {
      return true;
    }
    try {
      const loc = currentLocation();
      const pathname = String(loc?.pathname || '').toLowerCase();
      if (
        pathname.includes('/embeds/') ||
        pathname.includes('/share/') ||
        pathname.endsWith('/asset-share.html') ||
        pathname === 'asset-share.html'
      ) {
        return true;
      }
    } catch (_) {}
    try {
      if (doc?.body?.classList?.contains?.('share-page')) return true;
    } catch (_) {}
    return false;
  }

  function isWebdriverSuppressed() {
    try {
      const nav = global.navigator;
      if (!nav || nav.webdriver !== true) return false;
      return !isTruthyParam(parseQueryParam('show_startup_notice'));
    } catch (_) {
      return false;
    }
  }

  function isAuthenticated() {
    try {
      return Boolean(global.GWAuthGate && typeof global.GWAuthGate.isAuthenticated === 'function' && global.GWAuthGate.isAuthenticated());
    } catch (_) {
      return false;
    }
  }

  function isTrustedLocalBootstrapping() {
    try {
      return Boolean(global.GWTrustedLocal && global.GWTrustedLocal.state === 'bootstrapping');
    } catch (_) {
      return false;
    }
  }

  function hasBlockingModalOpen() {
    try {
      const accountModal = doc?.getElementById?.('accountModal');
      if (accountModal?.classList?.contains?.('open')) return true;
      if (doc?.getElementById?.('localRecoveryCodes')) return true;
      const floating = global.FloatingDismissal;
      if (floating && typeof floating.hasOpen === 'function' && floating.hasOpen()) {
        // 若唯一打开的是本弹窗自身，不视为外部冲突弹窗。
        if (!isOpen) return true;
      }
    } catch (_) {}
    return false;
  }

  function evaluateAutoOpenBlockReason() {
    if (isSubframeWindow()) return 'subframe';
    if (isEmbedOrSharePage()) return 'embed_or_share';
    if (isWebdriverSuppressed()) return 'webdriver';
    if (!isAuthenticated()) return 'unauthenticated';
    if (isTrustedLocalBootstrapping()) return 'bootstrapping';
    if (hasBlockingModalOpen()) return 'modal_open';
    if (sessionDismissed) return 'session_dismissed';
    return '';
  }

  function abortInFlightFetch() {
    if (activeAbortController) {
      try {
        activeAbortController.abort();
      } catch (_) {}
      activeAbortController = null;
    }
  }

  async function fetchAppVersion(gen, { requireAuthForAuto = false } = {}) {
    abortInFlightFetch();
    const authRevision = global.GWAuthGate ? global.GWAuthGate.revision : undefined;
    const controller = typeof global.AbortController === 'function' ? new global.AbortController() : null;
    activeAbortController = controller;
    const fetchFn = typeof global.fetch === 'function' ? global.fetch.bind(global) : null;

    if (!fetchFn) {
      return { status: 'fallback', version: FALLBACK_VERSION, versionSource: 'fallback', reason: 'no_fetch' };
    }

    try {
      const options = {
        method: 'GET',
        credentials: 'same-origin',
        cache: 'no-store',
      };
      if (controller) options.signal = controller.signal;
      const response = await fetchFn('/api/app-info', options);

      if (gen !== requestGen) {
        return { status: 'cancelled', reason: 'stale_generation' };
      }

      if (response && response.status === 401) {
        try {
          global.GWAuthGate?.invalidate?.(401, authRevision, '/api/app-info');
        } catch (_) {}
        return { status: 'unauthorized', reason: 'http_401' };
      }

      if (requireAuthForAuto) {
        const currentRev = global.GWAuthGate ? global.GWAuthGate.revision : undefined;
        if (currentRev !== authRevision || !isAuthenticated()) {
          return { status: 'unauthorized', reason: 'auth_changed' };
        }
      }

      if (!response || !response.ok) {
        return {
          status: 'fallback',
          version: FALLBACK_VERSION,
          versionSource: 'fallback',
          reason: `http_${response ? response.status : 'error'}`,
        };
      }

      const payload = await response.json().catch(() => null);
      if (gen !== requestGen) {
        return { status: 'cancelled', reason: 'stale_generation' };
      }

      if (requireAuthForAuto) {
        const currentRev = global.GWAuthGate ? global.GWAuthGate.revision : undefined;
        if (currentRev !== authRevision || !isAuthenticated()) {
          return { status: 'unauthorized', reason: 'auth_changed' };
        }
      }

      const normalized = normalizeVersion(payload && payload.version);
      if (!normalized) {
        return { status: 'fallback', version: FALLBACK_VERSION, versionSource: 'fallback', reason: 'missing_version' };
      }
      return { status: 'ok', version: normalized, versionSource: 'api', reason: 'ok' };
    } catch (error) {
      if (gen !== requestGen || (error && error.name === 'AbortError')) {
        return { status: 'cancelled', reason: 'aborted' };
      }
      return { status: 'fallback', version: FALLBACK_VERSION, versionSource: 'fallback', reason: 'network_error' };
    } finally {
      if (activeAbortController === controller) {
        activeAbortController = null;
      }
    }
  }

  function makeNode(tag, className, text) {
    const node = doc.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function focusElement(node) {
    if (!node || typeof node.focus !== 'function') return;
    try {
      node.focus({ preventScroll: true });
    } catch (_) {
      try {
        node.focus();
      } catch (_) {}
    }
  }

  function isElementVisibleForFocus(element) {
    if (!element || element.disabled || element.hidden) return false;
    if (typeof element.closest === 'function' && element.closest('[hidden], [inert], [aria-hidden="true"]')) {
      return false;
    }
    if (element.style && (element.style.display === 'none' || element.style.visibility === 'hidden')) {
      return false;
    }
    return true;
  }

  function getFocusableNodes(dialog) {
    if (!dialog || typeof dialog.querySelectorAll !== 'function') return [];
    const list = Array.from(dialog.querySelectorAll(FOCUSABLE_SELECTOR) || []);
    return list.filter(isElementVisibleForFocus);
  }

  async function copyEmailText(email) {
    const target = String(email || '').trim();
    if (!target) return { ok: false, reason: 'empty' };

    const clipboard = global.navigator && global.navigator.clipboard;
    if (clipboard && typeof clipboard.writeText === 'function') {
      try {
        await clipboard.writeText(target);
        return { ok: true, method: 'clipboard' };
      } catch (_) {
        // 权限拒绝或非安全上下文，降级尝试 execCommand('copy')。
      }
    }

    if (doc && typeof doc.execCommand === 'function' && typeof doc.createElement === 'function' && doc.body) {
      let textarea = null;
      try {
        textarea = doc.createElement('textarea');
        textarea.value = target;
        textarea.setAttribute('readonly', '');
        textarea.setAttribute('aria-hidden', 'true');
        if (textarea.style) {
          textarea.style.position = 'fixed';
          textarea.style.opacity = '0';
          textarea.style.pointerEvents = 'none';
        }
        doc.body.appendChild(textarea);
        if (typeof textarea.focus === 'function') textarea.focus();
        if (typeof textarea.select === 'function') textarea.select();
        const copied = doc.execCommand('copy') === true;
        if (copied) return { ok: true, method: 'execCommand' };
      } catch (_) {
        // 降级同样失败，返回可见错误态。
      } finally {
        if (textarea) {
          try {
            if (textarea.parentNode && typeof textarea.parentNode.removeChild === 'function') {
              textarea.parentNode.removeChild(textarea);
            } else if (typeof textarea.remove === 'function') {
              textarea.remove();
            }
          } catch (_) {}
        }
      }
    }

    return { ok: false, reason: 'permission_denied' };
  }

  function removeStaleModalNodes() {
    if (!doc || typeof doc.querySelectorAll !== 'function') return;
    const nodes = Array.from(doc.querySelectorAll(`#${MODAL_ID}, [data-gw-startup-notice="true"]`) || []);
    for (const node of nodes) {
      if (activeModal && node === activeModal.backdrop) continue;
      try {
        if (node.parentNode && typeof node.parentNode.removeChild === 'function') {
          node.parentNode.removeChild(node);
        } else if (typeof node.remove === 'function') {
          node.remove();
        }
      } catch (_) {}
    }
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

  function buildModal(previousFocus) {
    const backdrop = makeNode('div', 'hw-modal-backdrop gw-startup-notice-backdrop');
    backdrop.id = MODAL_ID;
    backdrop.setAttribute('data-gw-startup-notice', 'true');
    backdrop.setAttribute('data-gw-startup-notice-tab', activeTab);
    backdrop.setAttribute('data-floating-surface', 'startup-notice');
    backdrop.setAttribute('data-floating-kind', 'modal');
    backdrop.setAttribute('data-floating-dismiss', 'outside');
    backdrop.setAttribute('data-floating-escape', 'close-only');

    const dialog = makeNode('div', 'hw-modal-dialog gw-startup-notice-dialog');
    dialog.setAttribute('role', 'dialog');
    dialog.setAttribute('aria-modal', 'true');
    dialog.setAttribute('aria-labelledby', 'gwStartupNoticeTitle');
    dialog.setAttribute('aria-describedby', 'gwStartupNoticeDesc');
    dialog.setAttribute('data-floating-content', '');
    dialog.setAttribute('tabindex', '-1');
    backdrop.appendChild(dialog);

    // Header
    const header = makeNode('header', 'gw-startup-notice-header');
    const headingWrap = makeNode('div', 'gw-startup-notice-heading');
    const kicker = makeNode('p', 'gw-startup-notice-kicker', '');
    kicker.id = 'gwStartupNoticeKicker';
    kicker.setAttribute('data-gw-startup-notice-kicker', 'true');
    const title = makeNode('h2', 'gw-startup-notice-title', '本地优先，尊重创作');
    title.id = 'gwStartupNoticeTitle';
    headingWrap.appendChild(kicker);
    headingWrap.appendChild(title);

    // 仅右上角 × 按钮带 data-floating-close，走不持久化关闭。
    const closeBtn = makeNode('button', 'btn-hw-round gw-startup-notice-close');
    closeBtn.type = 'button';
    closeBtn.setAttribute('aria-label', '关闭使用公告');
    closeBtn.setAttribute('data-gw-startup-notice-close', 'x');
    closeBtn.setAttribute('data-floating-close', '');
    const closeInner = makeNode('span', 'btn-hw-round-inner', '×');
    closeInner.setAttribute('aria-hidden', 'true');
    closeBtn.appendChild(closeInner);

    header.appendChild(headingWrap);
    header.appendChild(closeBtn);
    dialog.appendChild(header);

    // Body
    const body = makeNode('div', 'gw-startup-notice-body');
    body.id = 'gwStartupNoticeDesc';

    const versionNote = makeNode('p', 'gw-startup-notice-version-note', '');
    versionNote.hidden = true;
    versionNote.setAttribute('role', 'status');
    versionNote.setAttribute('aria-live', 'polite');
    versionNote.setAttribute('data-gw-startup-notice-version-note', 'true');
    body.appendChild(versionNote);

    // Panel 1: 使用公告
    const noticePanel = makeNode('div', 'gw-startup-notice-panel');
    noticePanel.setAttribute('data-gw-startup-notice-panel', 'notice');
    for (const item of NOTICE_SECTIONS) {
      const section = makeNode('section', 'gw-startup-notice-section');
      const secTitle = makeNode('h3', 'gw-startup-notice-section-title', item.heading);
      const secBody = makeNode('p', 'gw-startup-notice-section-body', item.body);
      section.appendChild(secTitle);
      section.appendChild(secBody);
      noticePanel.appendChild(section);
    }
    body.appendChild(noticePanel);

    // Panel 2: 赞助与商业授权（零二维码、零图片二进制）
    const sponsorPanel = makeNode('div', 'gw-startup-notice-panel');
    sponsorPanel.setAttribute('data-gw-startup-notice-panel', 'sponsor');
    sponsorPanel.hidden = true;

    const afdianCard = makeNode('section', 'gw-startup-notice-sponsor-hero');
    const afdianCopy = makeNode('div', 'gw-startup-notice-sponsor-copy');
    const afdianTitle = makeNode('h3', 'gw-startup-notice-section-title', '官方爱发电自愿赞助');
    const afdianDesc = makeNode(
      'p',
      'gw-startup-notice-section-body',
      '所有赞助均用于日常研发、多模型兼容性测试与基础设施维护。赞助属自愿支持，不包含商业授权或任何付费功能解锁。'
    );
    afdianCopy.appendChild(afdianTitle);
    afdianCopy.appendChild(afdianDesc);

    const afdianLink = makeNode('a', 'hw-btn hw-btn-gold btn-size-sm gw-startup-notice-sponsor-link', '前往爱发电支持');
    afdianLink.href = AFDIAN_URL;
    afdianLink.target = '_blank';
    afdianLink.rel = 'noopener noreferrer';
    afdianLink.setAttribute('data-gw-startup-notice-afdian', 'true');
    afdianCard.appendChild(afdianCopy);
    afdianCard.appendChild(afdianLink);
    sponsorPanel.appendChild(afdianCard);

    const licenseSection = makeNode('section', 'gw-startup-notice-section');
    const licenseTitle = makeNode('h3', 'gw-startup-notice-section-title', '商业授权联系邮箱（FSL-1.1 竞争性商业用途）');
    const licenseDesc = makeNode(
      'p',
      'gw-startup-notice-section-body',
      '如需在 2028-11-26 前将神工坊用于竞争性商业产品、付费分发或托管 SaaS 服务，请通过以下官方邮箱洽谈书面商业授权：'
    );
    licenseSection.appendChild(licenseTitle);
    licenseSection.appendChild(licenseDesc);

    const emailList = makeNode('div', 'gw-startup-notice-email-list');
    const copyStatus = makeNode('p', 'gw-startup-notice-copy-status', '');
    copyStatus.setAttribute('role', 'status');
    copyStatus.setAttribute('aria-live', 'polite');
    copyStatus.setAttribute('data-gw-copy-status', 'true');
    copyStatus.setAttribute('data-copy-state', 'idle');

    for (const email of COMMERCIAL_EMAILS) {
      const row = makeNode('div', 'gw-startup-notice-email-row');
      const addr = makeNode('span', 'gw-startup-notice-email-addr', email);
      addr.setAttribute('data-gw-email-text', email);
      const copyBtn = makeNode('button', 'hw-btn btn-size-sm', '复制邮箱');
      copyBtn.type = 'button';
      copyBtn.setAttribute('data-gw-copy-email', email);
      copyBtn.setAttribute('aria-label', `复制商业授权邮箱 ${email}`);
      copyBtn.addEventListener('click', async () => {
        const result = await copyEmailText(email);
        if (!activeModal || activeModal.copyStatus !== copyStatus) return;
        if (result.ok) {
          copyStatus.setAttribute('data-copy-state', 'ok');
          copyStatus.textContent = `已复制商业授权邮箱：${email}`;
        } else {
          copyStatus.setAttribute('data-copy-state', 'error');
          copyStatus.textContent = `复制失败（剪贴板权限受限或不可用），请手动选中邮箱复制：${email}`;
        }
      });
      row.appendChild(addr);
      row.appendChild(copyBtn);
      emailList.appendChild(row);
    }

    licenseSection.appendChild(emailList);
    licenseSection.appendChild(copyStatus);
    sponsorPanel.appendChild(licenseSection);

    const thanksSection = makeNode('section', 'gw-startup-notice-section');
    const thanksTitle = makeNode('h3', 'gw-startup-notice-section-title', '早期支持者鸣谢与非投资说明');
    const thanksDesc = makeNode(
      'p',
      'gw-startup-notice-section-body',
      '赞助时可在备注留下您的 GitHub ID 或希望展示的署名，名单将定期同步至项目致谢区。您的爱发电支持记录将被长期保留，若项目未来推出增值服务或实现商业化收益，将作为作者自愿性质的「早期支持者感恩回馈」依据；该说明不构成任何投资、分红或收益承诺。'
    );
    thanksSection.appendChild(thanksTitle);
    thanksSection.appendChild(thanksDesc);
    sponsorPanel.appendChild(thanksSection);

    body.appendChild(sponsorPanel);
    dialog.appendChild(body);

    // Footer
    const footer = makeNode('footer', 'gw-startup-notice-footer');
    const ackWrap = makeNode('div', 'gw-startup-notice-ack-wrap');
    const ackLabel = makeNode('label', 'gw-startup-notice-ack-label');
    ackLabel.setAttribute('for', 'gwStartupNoticeAckCheckbox');

    const ackCheckbox = makeNode('input', 'gw-startup-notice-ack-checkbox');
    ackCheckbox.type = 'checkbox';
    ackCheckbox.id = 'gwStartupNoticeAckCheckbox';
    ackCheckbox.checked = false; // AC2：强制默认不勾选
    ackCheckbox.setAttribute('data-gw-startup-notice-ack', 'true');

    const ackText = makeNode('span', '', '本次版本不再提示');
    ackLabel.appendChild(ackCheckbox);
    ackLabel.appendChild(ackText);

    const ackHint = makeNode('p', 'gw-startup-notice-ack-hint', '版本更新或公告修订后会再次显示');
    ackWrap.appendChild(ackLabel);
    ackWrap.appendChild(ackHint);

    const actions = makeNode('div', 'gw-startup-notice-actions');
    const toSponsorBtn = makeNode('button', 'hw-btn btn-size-sm', '赞助作者');
    toSponsorBtn.type = 'button';
    toSponsorBtn.setAttribute('data-gw-startup-notice-action', 'to-sponsor');

    const toNoticeBtn = makeNode('button', 'hw-btn btn-size-sm', '返回公告');
    toNoticeBtn.type = 'button';
    toNoticeBtn.hidden = true;
    toNoticeBtn.setAttribute('data-gw-startup-notice-action', 'to-notice');

    // R2 定稿：底部主按钮严禁携带 data-floating-close，避免 FloatingDismissal 捕获阶段拦截勾选持久化。
    const primaryCloseBtn = makeNode('button', 'hw-btn hw-btn-gold btn-size-sm', '关闭公告');
    primaryCloseBtn.type = 'button';
    primaryCloseBtn.setAttribute('data-gw-startup-notice-action', 'primary-close');

    actions.appendChild(toSponsorBtn);
    actions.appendChild(toNoticeBtn);
    actions.appendChild(primaryCloseBtn);

    footer.appendChild(ackWrap);
    footer.appendChild(actions);
    dialog.appendChild(footer);

    return {
      backdrop,
      dialog,
      kicker,
      title,
      closeBtn,
      body,
      versionNote,
      noticePanel,
      sponsorPanel,
      afdianLink,
      copyStatus,
      ackCheckbox,
      toSponsorBtn,
      toNoticeBtn,
      primaryCloseBtn,
      previousFocus,
      keydownHandler: null,
      unregisterFloating: null,
    };
  }

  function focusCurrentPanel() {
    if (!activeModal) return;
    if (activeTab === 'sponsor') {
      focusElement(activeModal.afdianLink || activeModal.toNoticeBtn || activeModal.dialog);
      return;
    }
    const focusables = getFocusableNodes(activeModal.dialog);
    focusElement(activeModal.primaryCloseBtn || focusables[0] || activeModal.dialog);
  }

  function switchTab(nextTab) {
    activeTab = nextTab === 'sponsor' ? 'sponsor' : 'notice';
    if (!activeModal) return;
    updateModalHeaderAndVersion();
    if (activeModal.body) activeModal.body.scrollTop = 0;
    focusCurrentPanel();
  }

  function mountAndShowModal(previousFocus) {
    removeStaleModalNodes();
    if (activeModal && activeModal.backdrop && activeModal.backdrop.isConnected !== false) {
      updateModalHeaderAndVersion();
      activeModal.backdrop.classList.add('open');
      focusCurrentPanel();
      return;
    }

    const modal = buildModal(previousFocus);
    activeModal = modal;
    isOpen = true;
    status = 'open';

    modal.closeBtn.addEventListener('click', () => {
      close({ persist: false, reason: 'close-button-x' });
    });

    modal.primaryCloseBtn.addEventListener('click', () => {
      close({ persist: Boolean(modal.ackCheckbox.checked), reason: 'primary-close' });
    });

    modal.toSponsorBtn.addEventListener('click', () => {
      switchTab('sponsor');
    });

    modal.toNoticeBtn.addEventListener('click', () => {
      switchTab('notice');
    });

    modal.backdrop.addEventListener('click', event => {
      if (event && event.target === modal.backdrop) {
        close({ persist: false, reason: 'backdrop' });
      }
    });

    // 组件内 keydown 兜底：若 FloatingDismissal 未加载或处于独立单测环境，仍保障 Esc 与 Tab 焦点循环。
    const keydownHandler = event => {
      if (!activeModal || activeModal !== modal) return;
      const key = event && event.key ? event.key : '';
      if (key === 'Escape' || key === 'Esc') {
        if (typeof event.preventDefault === 'function') event.preventDefault();
        if (typeof event.stopPropagation === 'function') event.stopPropagation();
        close({ persist: false, reason: 'escape' });
        return;
      }
      if (key === 'Tab') {
        const focusables = getFocusableNodes(modal.dialog);
        if (!focusables.length) {
          if (typeof event.preventDefault === 'function') event.preventDefault();
          focusElement(modal.dialog);
          return;
        }
        const active = doc ? doc.activeElement : null;
        const index = focusables.indexOf(active);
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
    };
    modal.keydownHandler = keydownHandler;

    updateModalHeaderAndVersion();

    if (doc && doc.body && typeof doc.body.appendChild === 'function') {
      doc.body.appendChild(modal.backdrop);
    }
    if (doc && typeof doc.addEventListener === 'function') {
      doc.addEventListener('keydown', keydownHandler);
    }

    modal.backdrop.classList.add('open');

    const floating = global.FloatingDismissal;
    if (floating && typeof floating.register === 'function') {
      try {
        modal.unregisterFloating = floating.register(modal.backdrop, {
          surface: 'startup-notice',
          kind: 'modal',
          content: modal.dialog,
          trigger: previousFocus || null,
          close: () => close({ persist: false, reason: 'floating-dismissal' }),
        });
      } catch (_) {
        modal.unregisterFloating = null;
      }
    }

    focusCurrentPanel();
  }

  function close(options = {}) {
    const opts = options && typeof options === 'object' ? options : {};
    const persist = Boolean(opts.persist);
    requestGen += 1;
    abortInFlightFetch();

    const modal = activeModal;
    if (!modal && !isOpen) {
      return false;
    }

    const shouldPersist = Boolean(
      persist &&
      modal &&
      modal.ackCheckbox &&
      modal.ackCheckbox.checked &&
      versionSource === 'api' &&
      currentVersion
    );

    if (shouldPersist) {
      writeAcknowledgedValue(currentVersion);
    }

    sessionDismissed = true;
    isOpen = false;
    status = 'closed';
    activeModal = null;

    if (modal) {
      if (modal.keydownHandler && doc && typeof doc.removeEventListener === 'function') {
        try {
          doc.removeEventListener('keydown', modal.keydownHandler);
        } catch (_) {}
      }
      if (typeof modal.unregisterFloating === 'function') {
        try {
          modal.unregisterFloating();
        } catch (_) {}
      }
      try {
        modal.backdrop.classList.remove('open');
      } catch (_) {}
      try {
        if (modal.backdrop.parentNode && typeof modal.backdrop.parentNode.removeChild === 'function') {
          modal.backdrop.parentNode.removeChild(modal.backdrop);
        } else if (typeof modal.backdrop.remove === 'function') {
          modal.backdrop.remove();
        }
      } catch (_) {}

      const returnTarget = modal.previousFocus;
      if (
        returnTarget &&
        typeof returnTarget.focus === 'function' &&
        returnTarget.isConnected !== false &&
        !returnTarget.hidden &&
        !returnTarget.disabled
      ) {
        focusElement(returnTarget);
      }
    }

    return true;
  }

  async function open(options = {}) {
    const opts = options && typeof options === 'object' ? options : {};
    const targetTab = opts.tab === 'sponsor' ? 'sponsor' : 'notice';
    const explicitVersion = normalizeVersion(opts.version);
    const trigger = opts.trigger || (doc && doc.activeElement ? doc.activeElement : null);

    // 显式打开始终推进代际并取消旧请求，避免并发返回错乱。
    const gen = ++requestGen;
    abortInFlightFetch();

    if (explicitVersion) {
      currentVersion = explicitVersion;
      versionSource = opts.versionSource === 'fallback' ? 'fallback' : 'api';
    }

    if (isOpen && activeModal) {
      switchTab(targetTab);
      if (!explicitVersion && versionSource === 'none') {
        const fetched = await fetchAppVersion(gen, { requireAuthForAuto: false });
        if (gen !== requestGen || !isOpen || !activeModal) return false;
        if (fetched.status === 'ok') {
          currentVersion = fetched.version;
          versionSource = 'api';
        } else if (fetched.status === 'fallback' || fetched.status === 'unauthorized') {
          currentVersion = FALLBACK_VERSION;
          versionSource = 'fallback';
        }
        updateModalHeaderAndVersion();
      }
      return true;
    }

    activeTab = targetTab;
    if (!currentVersion) {
      currentVersion = explicitVersion || FALLBACK_VERSION;
      if (!explicitVersion && versionSource === 'none') {
        versionSource = 'none';
      }
    }

    mountAndShowModal(trigger);

    if (!explicitVersion && versionSource !== 'api') {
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
    }

    return true;
  }

  function maybeAutoOpen() {
    if (isOpen && activeModal) {
      return Promise.resolve({ outcome: 'opened', reason: 'already_open' });
    }
    if (autoOpenInFlight) {
      return autoOpenInFlight;
    }

    const blockReason = evaluateAutoOpenBlockReason();
    if (blockReason) {
      status = 'suppressed';
      return Promise.resolve({ outcome: 'suppressed', reason: blockReason });
    }

    const gen = ++requestGen;
    status = 'checking';

    const task = (async () => {
      const fetched = await fetchAppVersion(gen, { requireAuthForAuto: true });

      if (gen !== requestGen) {
        if (!isOpen) status = 'cancelled';
        return { outcome: 'cancelled', reason: 'stale_generation' };
      }

      if (fetched.status === 'cancelled') {
        if (!isOpen) status = 'cancelled';
        return { outcome: 'cancelled', reason: fetched.reason || 'aborted' };
      }

      if (fetched.status === 'unauthorized') {
        status = 'suppressed';
        return { outcome: 'unauthorized', reason: fetched.reason || 'http_401' };
      }

      // 异步拉取期间再次复查避让守卫（防止期间弹出登录/其他浮窗或已关闭）。
      const postBlock = evaluateAutoOpenBlockReason();
      if (postBlock) {
        status = 'suppressed';
        return { outcome: 'suppressed', reason: postBlock };
      }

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
      const trigger = doc && doc.activeElement ? doc.activeElement : null;
      mountAndShowModal(trigger);
      return { outcome: 'opened', reason: 'auto' };
    })();

    autoOpenInFlight = task;
    task.finally(() => {
      if (autoOpenInFlight === task) {
        autoOpenInFlight = null;
      }
    });
    return task;
  }

  function getState() {
    return Object.freeze({
      status,
      open: isOpen,
      tab: activeTab,
      version: currentVersion,
      versionSource,
      noticeRevision: NOTICE_REVISION,
      sessionDismissed,
      acknowledgedValue: readAcknowledgedValue(),
    });
  }

  global.GWStartupNotice = Object.freeze({
    STORAGE_KEY,
    NOTICE_REVISION,
    FALLBACK_VERSION,
    AFDIAN_URL,
    COMMERCIAL_EMAILS,
    open,
    close,
    maybeAutoOpen,
    getState,
  });
})(window, document);
