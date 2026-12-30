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
 * QIN-769：Space Hotbox 空格热盒多场景通用引擎。
 *
 * - 单一上下文真源：消费 `WorkbenchContextProvider.getSnapshot()` 判定当前场景（canvas / asset）。
 * - 安全仲裁：可编辑焦点、组合键、输入法组合态及阻塞模态弹窗内严格放行原生空格；
 *   长按（默认 220ms，可配置）在光标附近呼出黑金热盒，短按保留既有快速预览。
 * - 浮层治理：接入 `FloatingDismissal`（Esc / 外部点击不穿透 / 窗口失焦立即取消），
 *   视口四边防溢出回弹，样式使用语义 Token 兼容 dark / light 双主题。
 */
(function spaceHotboxModule(global, document) {
  'use strict';

  if (global.GWSpaceHotbox && global.GWSpaceHotbox.__gwInitialized) return;

  const SETTINGS_ENDPOINT = '/api/settings/space-hotbox';
  const STORAGE_SYNC_KEY = 'gw:space-hotbox-settings-sync-v1';
  const STYLE_ID = 'gw-space-hotbox-style';
  const MENU_ID = 'gwSpaceHotboxMenu';
  const MIN_THRESHOLD_MS = 100;
  const MAX_THRESHOLD_MS = 1000;
  const DEFAULT_THRESHOLD_MS = 220;
  const VIEWPORT_MARGIN = 12;

  const DEFAULT_SCENES = Object.freeze({
    canvas: Object.freeze([
      Object.freeze({ id: 'run_node', label: '运行节点', enabled: true, order: 0 }),
      Object.freeze({ id: 'duplicate_node', label: '复制节点', enabled: true, order: 1 }),
      Object.freeze({ id: 'toggle_group', label: '打组 / 解组', enabled: true, order: 2 }),
      Object.freeze({ id: 'view_output', label: '查看输出资产', enabled: true, order: 3 }),
      Object.freeze({ id: 'send_to_agent', label: '交给 F1 智能体分析', enabled: true, order: 4 }),
      Object.freeze({ id: 'delete_node', label: '删除节点', enabled: true, order: 5 }),
    ]),
    asset: Object.freeze([
      Object.freeze({ id: 'quick_preview', label: '快速预览', enabled: true, order: 0 }),
      Object.freeze({ id: 'batch_tag', label: '批量打标 / 分类', enabled: true, order: 1 }),
      Object.freeze({ id: 'send_to_canvas', label: '发送到当前项目画布', enabled: true, order: 2 }),
      Object.freeze({ id: 'send_to_agent', label: '交给 F1 智能体处理', enabled: true, order: 3 }),
      Object.freeze({ id: 'locate_or_trash', label: '定位 / 移入回收站', enabled: true, order: 4 }),
    ]),
  });

  const SCENE_TITLES = Object.freeze({
    canvas: '画布卡片热盒',
    asset: '素材库热盒',
  });

  function cloneDefaultSettings() {
    return {
      revision: 1,
      enabled: true,
      hold_threshold_ms: DEFAULT_THRESHOLD_MS,
      scenes: {
        canvas: DEFAULT_SCENES.canvas.map((item) => ({ ...item })),
        asset: DEFAULT_SCENES.asset.map((item) => ({ ...item })),
      },
      source: 'default',
      updated_at: null,
    };
  }

  function normalizeSceneList(sceneKey, rawList) {
    const defaults = DEFAULT_SCENES[sceneKey] || [];
    const labelMap = new Map(defaults.map((item) => [item.id, item.label]));
    if (!Array.isArray(rawList)) return defaults.map((item) => ({ ...item }));
    const seen = new Set();
    const out = [];
    for (const item of rawList) {
      if (!item || typeof item !== 'object') continue;
      const id = String(item.id || '');
      if (!labelMap.has(id) || seen.has(id)) continue;
      seen.add(id);
      out.push({
        id,
        label: labelMap.get(id),
        enabled: typeof item.enabled === 'boolean' ? item.enabled : true,
        order: out.length,
      });
    }
    for (const def of defaults) {
      if (!seen.has(def.id)) {
        out.push({ id: def.id, label: def.label, enabled: true, order: out.length });
      }
    }
    return out;
  }

  function normalizeSettings(raw) {
    const fallback = cloneDefaultSettings();
    if (!raw || typeof raw !== 'object') return fallback;
    const threshold = Number(raw.hold_threshold_ms);
    const validThreshold =
      Number.isInteger(threshold) && threshold >= MIN_THRESHOLD_MS && threshold <= MAX_THRESHOLD_MS
        ? threshold
        : DEFAULT_THRESHOLD_MS;
    const rawScenes = raw.scenes && typeof raw.scenes === 'object' ? raw.scenes : {};
    return {
      revision: Number.isInteger(raw.revision) && raw.revision >= 1 ? raw.revision : 1,
      enabled: typeof raw.enabled === 'boolean' ? raw.enabled : true,
      hold_threshold_ms: validThreshold,
      scenes: {
        canvas: normalizeSceneList('canvas', rawScenes.canvas),
        asset: normalizeSceneList('asset', rawScenes.asset),
      },
      source: typeof raw.source === 'string' ? raw.source : 'settings',
      updated_at: typeof raw.updated_at === 'string' ? raw.updated_at : null,
    };
  }

  const sceneProviders = new Map();
  let settings = cloneDefaultSettings();
  let settingsLoaded = false;
  let settingsFetchPromise = null;
  let bound = false;

  // 状态机：idle -> pressing -> open -> idle
  let state = 'idle';
  let holdTimer = null;
  let pendingShortPress = null;
  let pendingTriggerEl = null;
  let activeSceneKey = null;
  let activeSnapshot = null;
  let activeActions = [];
  let activeIndex = -1;
  let lastPointer = { x: null, y: null };
  let menuEl = null;
  let dismissalHandle = null;

  function ensureStyles() {
    if (!document.head || document.querySelector(`style[data-gw-space-hotbox]`)) return;
    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.setAttribute('data-gw-space-hotbox', '1');
    style.textContent = `
      .gw-shb-menu {
        position: fixed;
        z-index: 10050;
        min-width: 220px;
        max-width: min(320px, calc(100vw - 24px));
        padding: 6px;
        border-radius: 10px;
        border: 1px solid var(--sf-border-gold, rgb(212 181 108 / 0.42));
        background: var(--gw-surface-overlay, var(--sf-surface-elevated, rgb(22 25 32 / 0.96)));
        color: var(--text-main, var(--sf-text-primary, rgb(238 240 244)));
        box-shadow: 0 12px 28px rgb(0 0 0 / 0.34);
        backdrop-filter: blur(10px);
        font-family: var(--font-sans, "Source Han Sans CN", sans-serif);
        user-select: none;
        outline: none;
      }
      html[data-theme="light"] .gw-shb-menu {
        background: var(--gw-surface-overlay, rgb(255 255 255));
        color: var(--text-main, rgb(30 32 36));
        border-color: var(--gold-primary, rgb(117 85 28 / 0.45));
        box-shadow: 0 8px 20px rgb(45 42 34 / 0.16);
      }
      .gw-shb-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        padding: 4px 8px 6px;
        margin-bottom: 4px;
        border-bottom: 1px solid var(--gw-border-subtle, rgb(148 163 184 / 0.2));
        font-size: var(--gw-type-body-sm);
        line-height: var(--gw-leading-body-sm);
        font-weight: 500;
        color: var(--gold-primary, var(--gw-warning, rgb(212 181 108)));
      }
      .gw-shb-hint {
        font-size: var(--gw-type-label-md);
        line-height: var(--gw-leading-label-md);
        color: var(--text-muted, rgb(148 163 184));
        font-weight: 400;
      }
      html[data-theme="light"] .gw-shb-hint {
        color: var(--text-muted, rgb(94 99 108));
      }
      .gw-shb-list {
        display: flex;
        flex-direction: column;
        gap: 2px;
        margin: 0;
        padding: 0;
        list-style: none;
      }
      .gw-shb-item {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
        width: 100%;
        padding: 7px 10px;
        border: 1px solid transparent;
        border-radius: 7px;
        background: transparent;
        color: inherit;
        font-size: var(--gw-type-label-lg);
        line-height: var(--gw-leading-label-lg);
        text-align: left;
        cursor: pointer;
        transition: background-color 120ms ease, border-color 120ms ease, color 120ms ease;
      }
      .gw-shb-item.is-active,
      .gw-shb-item:hover:not(:disabled) {
        background: rgb(223 195 132 / 0.18);
        border-color: rgb(212 181 108 / 0.5);
        color: var(--gold-primary, var(--gw-warning, rgb(223 195 132)));
      }
      html[data-theme="light"] .gw-shb-item.is-active,
      html[data-theme="light"] .gw-shb-item:hover:not(:disabled) {
        background: rgb(212 181 108 / 0.22);
        border-color: rgb(117 85 28 / 0.45);
        color: var(--gold-primary, rgb(117 85 28));
      }
      .gw-shb-item:focus-visible {
        outline: 2px solid var(--gold-primary, rgb(212 181 108));
        outline-offset: 1px;
      }
      .gw-shb-item:disabled {
        opacity: 0.45;
        cursor: not-allowed;
      }
      .gw-shb-item-danger.is-active,
      .gw-shb-item-danger:hover:not(:disabled) {
        background: rgb(220 38 38 / 0.16);
        border-color: rgb(239 68 68 / 0.5);
        color: var(--gw-danger, rgb(248 113 113));
      }
      html[data-theme="light"] .gw-shb-item-danger.is-active,
      html[data-theme="light"] .gw-shb-item-danger:hover:not(:disabled) {
        color: rgb(185 28 28);
      }
      .gw-shb-badge {
        font-size: var(--gw-type-label-md);
        line-height: var(--gw-leading-label-md);
        opacity: 0.75;
        white-space: nowrap;
      }
      @media (prefers-reduced-motion: reduce) {
        .gw-shb-item { transition: none; }
      }
    `;
    document.head.appendChild(style);
  }

  const TEXT_INPUT_TYPES = new Set(['', 'text', 'search', 'url', 'tel', 'email', 'password', 'number']);

  function isEditableElement(target) {
    if (!target) return false;
    const tag = String(target.tagName || '').toUpperCase();
    if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
    if (tag === 'INPUT') {
      const type = String(target.getAttribute?.('type') ?? target.type ?? '').trim().toLowerCase();
      return TEXT_INPUT_TYPES.has(type);
    }
    if (target.isContentEditable) return true;
    if (typeof target.closest === 'function') {
      if (target.closest('[contenteditable="true"], [contenteditable=""], [role="textbox"], [role="combobox"], .gw-select-menu')) {
        return true;
      }
    }
    return false;
  }

  function isCardSelectionControl(control) {
    if (!control) return false;
    const tag = String(control.tagName || '').toUpperCase();
    if (tag !== 'INPUT') return false;
    const type = String(control.getAttribute?.('type') ?? control.type ?? '').trim().toLowerCase();
    if (type !== 'checkbox' && type !== 'radio') return false;
    return Boolean(control.closest?.('[data-registry-card], [data-asset-card], [data-node-id], [data-canvas-node]'));
  }

  function isInteractiveControl(target) {
    if (!target) return false;
    const selector = 'button, a[href], input, textarea, select, summary, [role="button"], [role="link"], [role="menuitem"], [role="tab"], [role="checkbox"], [role="switch"]';
    const control = typeof target.closest === 'function' ? target.closest(selector) : null;
    if (!control) {
      const tag = String(target.tagName || '').toUpperCase();
      if (tag === 'BUTTON' || tag === 'A' || tag === 'SUMMARY') return true;
      const role = typeof target.getAttribute === 'function' ? String(target.getAttribute('role') || '').toLowerCase() : '';
      return ['button', 'link', 'menuitem', 'tab', 'checkbox', 'switch'].includes(role);
    }
    if (control.id === MENU_ID || control.closest?.(`#${MENU_ID}`)) return false;
    // 素材卡片或画布节点内的复选框/单选框允许进入热盒长按仲裁（避免勾选后按 Space 误取消勾选）
    if (isCardSelectionControl(control)) return false;
    // 若焦点本身就是素材卡片或画布节点容器（而非其内部按钮/链接），允许进入热盒仲裁
    if (typeof control.matches === 'function' && control.matches('[data-registry-card], [data-asset-card], [data-node-id], [data-canvas-node]')) {
      return false;
    }
    return true;
  }

  function isElementVisible(el) {
    if (!el || el.hidden) return false;
    if (typeof el.getAttribute === 'function' && el.getAttribute('aria-hidden') === 'true') return false;
    try {
      const style = global.getComputedStyle?.(el);
      if (style && (style.display === 'none' || style.visibility === 'hidden')) return false;
    } catch (_) {}
    return true;
  }

  function hasBlockingModalOpen() {
    if (global.FloatingDismissal?.hasOpen?.()) {
      // 如果唯一打开的是热盒自身，不算阻塞模态
      if (state !== 'open') return true;
    }
    if (typeof document.querySelectorAll !== 'function') return false;
    const modals = document.querySelectorAll(
      'dialog[open], [role="dialog"][aria-modal="true"], [role="alertdialog"], .detail-modal.open, .modal.open, [data-gw-modal-open="true"]'
    );
    for (const modal of modals) {
      if (modal.id === MENU_ID) continue;
      if (isElementVisible(modal)) return true;
    }
    return false;
  }

  function getContextSnapshot() {
    if (global.GWContextProvider?.getSnapshot) {
      try {
        return global.GWContextProvider.getSnapshot();
      } catch (_) {}
    }
    if (global.WorkbenchContextProvider?.getSnapshot) {
      try {
        return global.WorkbenchContextProvider.getSnapshot();
      } catch (_) {}
    }
    return {
      page: '',
      projectId: null,
      episodeId: null,
      stage: null,
      selectedAssetIds: [],
      selectedNodeIds: [],
      activeTaskIds: [],
      filters: {},
    };
  }

  function resolveActiveScene(snapshot) {
    const snap = snapshot || getContextSnapshot();
    const candidates = [];

    // 优先按上下文快照推断场景
    const isCanvas = snap.stage === 'canvas' || (Array.isArray(snap.selectedNodeIds) && snap.selectedNodeIds.length > 0);
    const isAsset = snap.page === '资产库' || snap.stage === 'assets' || (Array.isArray(snap.selectedAssetIds) && snap.selectedAssetIds.length > 0);
    if (isCanvas && sceneProviders.has('canvas')) candidates.push('canvas');
    if (isAsset && sceneProviders.has('asset')) candidates.push('asset');
    for (const key of sceneProviders.keys()) {
      if (!candidates.includes(key)) candidates.push(key);
    }

    for (const sceneKey of candidates) {
      const provider = sceneProviders.get(sceneKey);
      if (!provider) continue;
      if (typeof provider.isApplicable === 'function') {
        try {
          if (!provider.isApplicable(snap)) continue;
        } catch (_) {
          continue;
        }
      }
      const configItems = settings.scenes?.[sceneKey] || [];
      const enabledItems = configItems.filter((item) => item.enabled !== false);
      if (!enabledItems.length) continue;
      const runtimeActions = [];
      for (const cfg of enabledItems) {
        const meta = typeof provider.describeAction === 'function'
          ? provider.describeAction(cfg.id, snap)
          : null;
        if (meta && meta.hidden) continue;
        runtimeActions.push({
          id: cfg.id,
          label: meta?.label || cfg.label,
          disabled: Boolean(meta?.disabled),
          danger: Boolean(meta?.danger || cfg.id === 'delete_node' || cfg.id === 'locate_or_trash'),
          badge: meta?.badge || '',
        });
      }
      if (runtimeActions.length > 0) {
        return { sceneKey, provider, snapshot: snap, actions: runtimeActions };
      }
    }
    return null;
  }

  function clampPosition(x, y, width, height, viewportW, viewportH) {
    const vw = Math.max(320, Number(viewportW) || 1280);
    const vh = Math.max(240, Number(viewportH) || 720);
    const w = Math.max(160, Number(width) || 240);
    const h = Math.max(80, Number(height) || 220);
    const left = Math.max(VIEWPORT_MARGIN, Math.min(x, vw - w - VIEWPORT_MARGIN));
    const top = Math.max(VIEWPORT_MARGIN, Math.min(y, vh - h - VIEWPORT_MARGIN));
    return { left: Math.round(left), top: Math.round(top) };
  }

  function ensureMenuElement() {
    if (menuEl && menuEl.isConnected) return menuEl;
    ensureStyles();
    const el = document.createElement('div');
    el.id = MENU_ID;
    el.className = 'gw-shb-menu';
    el.setAttribute('role', 'menu');
    el.setAttribute('aria-label', 'Space Hotbox 空格热盒');
    el.setAttribute('data-gw-space-hotbox-menu', '1');
    el.hidden = true;
    el.tabIndex = -1;
    el.addEventListener('pointerdown', (e) => {
      e.stopPropagation();
    });
    (document.body || document.documentElement).appendChild(el);
    menuEl = el;
    return el;
  }

  function setActiveIndex(nextIndex) {
    if (!activeActions.length) {
      activeIndex = -1;
      return;
    }
    if (nextIndex < 0 || nextIndex >= activeActions.length || activeActions[nextIndex].disabled) {
      activeIndex = -1;
    } else {
      activeIndex = nextIndex;
    }
    if (!menuEl) return;
    const buttons = menuEl.querySelectorAll('.gw-shb-item');
    buttons.forEach((btn, idx) => {
      const active = idx === activeIndex;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-selected', active ? 'true' : 'false');
    });
    if (activeIndex >= 0 && buttons[activeIndex]) {
      menuEl.setAttribute('aria-activedescendant', buttons[activeIndex].id);
    } else {
      menuEl.removeAttribute('aria-activedescendant');
    }
  }

  function moveActiveIndex(delta) {
    if (!activeActions.length) return;
    const total = activeActions.length;
    let idx = activeIndex;
    for (let step = 0; step < total; step += 1) {
      idx = idx < 0 ? (delta > 0 ? 0 : total - 1) : (idx + delta + total) % total;
      if (!activeActions[idx].disabled) {
        setActiveIndex(idx);
        return;
      }
    }
  }

  function renderMenu(sceneKey, actions) {
    const el = ensureMenuElement();
    el.dataset.scene = sceneKey;
    el.innerHTML = '';

    const header = document.createElement('div');
    header.className = 'gw-shb-header';
    const titleSpan = document.createElement('span');
    titleSpan.textContent = SCENE_TITLES[sceneKey] || 'Space Hotbox';
    const hintSpan = document.createElement('span');
    hintSpan.className = 'gw-shb-hint';
    hintSpan.textContent = '松手或点击执行 · Esc 取消';
    header.appendChild(titleSpan);
    header.appendChild(hintSpan);
    el.appendChild(header);

    const list = document.createElement('div');
    list.className = 'gw-shb-list';
    actions.forEach((action, index) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.id = `gw-shb-action-${sceneKey}-${action.id}`;
      btn.className = `gw-shb-item${action.danger ? ' gw-shb-item-danger' : ''}`;
      btn.setAttribute('role', 'menuitem');
      btn.dataset.actionId = action.id;
      btn.disabled = Boolean(action.disabled);

      const labelEl = document.createElement('span');
      labelEl.textContent = action.label;
      btn.appendChild(labelEl);

      if (action.badge) {
        const badgeEl = document.createElement('span');
        badgeEl.className = 'gw-shb-badge';
        badgeEl.textContent = action.badge;
        btn.appendChild(badgeEl);
      }

      btn.addEventListener('pointerenter', () => {
        if (!action.disabled) setActiveIndex(index);
      });
      btn.addEventListener('pointerleave', () => {
        if (activeIndex === index) setActiveIndex(-1);
      });
      btn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (action.disabled) return;
        executeAction(action.id);
      });
      list.appendChild(btn);
    });
    el.appendChild(list);
  }

  function clearHoldTimer() {
    if (holdTimer !== null) {
      global.clearTimeout(holdTimer);
      holdTimer = null;
    }
  }

  function restoreFocus() {
    const trigger = pendingTriggerEl;
    pendingTriggerEl = null;
    if (trigger && trigger.isConnected && typeof trigger.focus === 'function') {
      try {
        trigger.focus({ preventScroll: true });
      } catch (_) {
        try { trigger.focus(); } catch (__) {}
      }
    }
  }

  function close({ restore = true } = {}) {
    clearHoldTimer();
    pendingShortPress = null;
    const wasOpen = state === 'open';
    state = 'idle';
    activeSceneKey = null;
    activeSnapshot = null;
    activeActions = [];
    activeIndex = -1;

    if (dismissalHandle) {
      const handle = dismissalHandle;
      dismissalHandle = null;
      try {
        if (typeof handle === 'function') handle();
        else handle.unregister?.();
      } catch (_) {}
    }
    if (menuEl) {
      menuEl.hidden = true;
      menuEl.setAttribute('aria-hidden', 'true');
    }
    if (wasOpen && restore) restoreFocus();
    return wasOpen;
  }

  function executeAction(actionId) {
    const sceneKey = activeSceneKey;
    const snapshot = activeSnapshot;
    const provider = sceneKey ? sceneProviders.get(sceneKey) : null;
    close({ restore: false });
    if (!provider || typeof provider.execute !== 'function') return false;
    try {
      const result = provider.execute(actionId, snapshot);
      if (result && typeof result.catch === 'function') {
        result.catch((err) => {
          console.warn('[SpaceHotbox] 动作执行失败:', actionId, err);
        });
      }
      return true;
    } catch (err) {
      console.warn('[SpaceHotbox] 动作执行异常:', actionId, err);
      return false;
    }
  }

  function resolveAnchorPoint() {
    if (typeof lastPointer.x === 'number' && typeof lastPointer.y === 'number') {
      return { x: lastPointer.x, y: lastPointer.y };
    }
    const vw = Number(global.innerWidth) || 1280;
    const vh = Number(global.innerHeight) || 720;
    return { x: Math.round(vw / 2 - 120), y: Math.round(vh / 2 - 100) };
  }

  function openForResolved(resolved, anchor) {
    if (!resolved) return false;
    state = 'open';
    activeSceneKey = resolved.sceneKey;
    activeSnapshot = resolved.snapshot;
    activeActions = resolved.actions;
    activeIndex = -1;

    renderMenu(resolved.sceneKey, resolved.actions);
    const el = ensureMenuElement();
    el.hidden = false;
    el.setAttribute('aria-hidden', 'false');

    const rect = typeof el.getBoundingClientRect === 'function'
      ? el.getBoundingClientRect()
      : { width: 240, height: 220 };
    const pt = anchor || resolveAnchorPoint();
    const pos = clampPosition(
      pt.x,
      pt.y,
      rect.width || 240,
      rect.height || 220,
      global.innerWidth,
      global.innerHeight
    );
    el.style.left = `${pos.left}px`;
    el.style.top = `${pos.top}px`;

    if (global.FloatingDismissal?.register) {
      try {
        dismissalHandle = global.FloatingDismissal.register(el, {
          kind: 'popover',
          content: 'self',
          dismiss: 'outside',
          close: () => {
            dismissalHandle = null;
            close({ restore: true });
          },
        });
      } catch (_) {
        dismissalHandle = null;
      }
    }
    return true;
  }

  function handleKeyDown(event, options = {}) {
    if (!event) return false;
    const isSpace = event.code === 'Space' || event.key === ' ';

    if (state === 'open') {
      if (event.key === 'Escape') {
        event.preventDefault?.();
        event.stopImmediatePropagation?.();
        close({ restore: true });
        return true;
      }
      if (event.key === 'ArrowDown' || event.key === 'j') {
        event.preventDefault?.();
        event.stopImmediatePropagation?.();
        moveActiveIndex(1);
        return true;
      }
      if (event.key === 'ArrowUp' || event.key === 'k') {
        event.preventDefault?.();
        event.stopImmediatePropagation?.();
        moveActiveIndex(-1);
        return true;
      }
      if (event.key === 'Enter' && activeIndex >= 0) {
        event.preventDefault?.();
        event.stopImmediatePropagation?.();
        executeAction(activeActions[activeIndex].id);
        return true;
      }
      if (isSpace) {
        event.preventDefault?.();
        event.stopImmediatePropagation?.();
        return true;
      }
      // 热盒打开期间作为键盘仲裁层消费所有非导航按键，防止穿透触发底层删除/菜单/保存等全局快捷键
      event.preventDefault?.();
      event.stopImmediatePropagation?.();
      return true;
    }

    if (!isSpace) {
      if (state === 'pressing') {
        clearHoldTimer();
        pendingShortPress = null;
        pendingTriggerEl = null;
        state = 'idle';
        if (event.key === 'Escape') {
          event.preventDefault?.();
          event.stopImmediatePropagation?.();
          return true;
        }
      }
      return false;
    }

    if (!settings.enabled) return false;
    if (event.ctrlKey || event.metaKey || event.altKey || event.isComposing) return false;
    if (isEditableElement(event.target) || isEditableElement(document.activeElement)) return false;
    if (isInteractiveControl(event.target) || isInteractiveControl(document.activeElement)) return false;
    if (hasBlockingModalOpen()) return false;

    if (event.repeat) {
      if (state === 'pressing') {
        event.preventDefault?.();
        event.stopImmediatePropagation?.();
        return true;
      }
      return false;
    }

    const resolved = resolveActiveScene();
    if (!resolved) return false;

    event.preventDefault?.();
    event.stopImmediatePropagation?.();
    state = 'pressing';
    pendingTriggerEl = document.activeElement || event.target || null;
    pendingShortPress = typeof options.onShortPress === 'function' ? options.onShortPress : null;

    clearHoldTimer();
    const delay = settings.hold_threshold_ms || DEFAULT_THRESHOLD_MS;
    holdTimer = global.setTimeout(() => {
      holdTimer = null;
      if (state !== 'pressing') return;
      pendingShortPress = null;
      const fresh = resolveActiveScene();
      if (!fresh) {
        state = 'idle';
        return;
      }
      openForResolved(fresh);
    }, delay);
    return true;
  }

  function handleKeyUp(event) {
    if (!event) return false;
    const isSpace = event.code === 'Space' || event.key === ' ';
    if (!isSpace) return false;

    if (state === 'pressing') {
      clearHoldTimer();
      const shortPress = pendingShortPress;
      pendingShortPress = null;
      state = 'idle';
      if (typeof shortPress === 'function') {
        try { shortPress(); } catch (_) {}
      }
      event.preventDefault?.();
      return true;
    }

    if (state === 'open') {
      event.preventDefault?.();
      if (activeIndex >= 0 && activeActions[activeIndex] && !activeActions[activeIndex].disabled) {
        executeAction(activeActions[activeIndex].id);
      } else {
        close({ restore: true });
      }
      return true;
    }

    return false;
  }

  function handlePointerMove(event) {
    if (event && typeof event.clientX === 'number' && typeof event.clientY === 'number') {
      lastPointer = { x: event.clientX, y: event.clientY };
    }
  }

  function handleOutsideClick(event) {
    if (state !== 'open' || !menuEl || dismissalHandle) return;
    if (event.target && menuEl.contains(event.target)) return;
    // 仅在无 FloatingDismissal 的轻量宿主中兜底：在 click 捕获阶段关闭并吞掉本次点击
    event.preventDefault?.();
    event.stopPropagation?.();
    event.stopImmediatePropagation?.();
    close({ restore: true });
  }

  function handleWindowBlur() {
    if (state !== 'idle') close({ restore: false });
  }

  function applySettings(nextSettings) {
    settings = normalizeSettings(nextSettings);
    settingsLoaded = true;
    if (!settings.enabled && state !== 'idle') {
      close({ restore: false });
    }
    return getSettings();
  }

  function getSettings() {
    return normalizeSettings(settings);
  }

  async function refreshSettings(force = false) {
    if (!force && settingsFetchPromise) return settingsFetchPromise;
    if (typeof global.fetch !== 'function') return getSettings();
    settingsFetchPromise = (async () => {
      try {
        const res = await (global.GW?.apiFetch || global.fetch)(SETTINGS_ENDPOINT, {
          method: 'GET',
          credentials: 'same-origin',
          headers: { Accept: 'application/json' },
        });
        if (!res || !res.ok) return getSettings();
        const data = await res.json();
        return applySettings(data);
      } catch (_) {
        return getSettings();
      } finally {
        settingsFetchPromise = null;
      }
    })();
    return settingsFetchPromise;
  }

  function handleSettingsUpdatedEvent(event) {
    const detail = event?.detail;
    if (detail && typeof detail === 'object') {
      applySettings(detail);
    } else {
      refreshSettings(true);
    }
  }

  function handleStorageSync(event) {
    if (!event || event.key !== STORAGE_SYNC_KEY) return;
    if (event.newValue) {
      try {
        const parsed = JSON.parse(event.newValue);
        if (parsed && typeof parsed === 'object' && parsed.settings) {
          applySettings(parsed.settings);
          return;
        }
      } catch (_) {}
    }
    refreshSettings(true);
  }

  function registerScene(sceneKey, provider) {
    if (!sceneKey || !provider || typeof provider !== 'object') return false;
    sceneProviders.set(String(sceneKey), provider);
    return true;
  }

  function unregisterScene(sceneKey) {
    return sceneProviders.delete(String(sceneKey));
  }

  function bind() {
    if (bound) return api;
    bound = true;
    document.addEventListener('keyup', handleKeyUp, true);
    document.addEventListener('pointermove', handlePointerMove, { passive: true, capture: true });
    document.addEventListener('click', handleOutsideClick, true);
    global.addEventListener?.('blur', handleWindowBlur);
    global.addEventListener?.('gw:space-hotbox-settings-updated', handleSettingsUpdatedEvent);
    global.addEventListener?.('storage', handleStorageSync);
    if (!settingsLoaded) refreshSettings(false);
    return api;
  }

  function unbind() {
    if (!bound) return api;
    bound = false;
    close({ restore: false });
    document.removeEventListener?.('keyup', handleKeyUp, true);
    document.removeEventListener?.('pointermove', handlePointerMove, true);
    document.removeEventListener?.('click', handleOutsideClick, true);
    global.removeEventListener?.('blur', handleWindowBlur);
    global.removeEventListener?.('gw:space-hotbox-settings-updated', handleSettingsUpdatedEvent);
    global.removeEventListener?.('storage', handleStorageSync);
    return api;
  }

  const api = Object.freeze({
    __gwInitialized: true,
    SETTINGS_ENDPOINT,
    STORAGE_SYNC_KEY,
    DEFAULT_SCENES,
    bind,
    unbind,
    close,
    registerScene,
    unregisterScene,
    handleKeyDown,
    handleKeyUp,
    applySettings,
    getSettings,
    refreshSettings,
    clampPosition,
    isEditableElement,
    getState: () => state,
    getActiveScene: () => activeSceneKey,
    getActiveActions: () => activeActions.slice(),
    getMenuElement: () => menuEl,
    setPointerForTest: (x, y) => { lastPointer = { x, y }; },
    openForSceneForTest: (sceneKey, anchor) => {
      const resolved = resolveActiveScene();
      if (!resolved || (sceneKey && resolved.sceneKey !== sceneKey)) return false;
      return openForResolved(resolved, anchor);
    },
  });

  global.GWSpaceHotbox = api;
  const hotboxQueue = global.GW?.internal?.spaceHotboxQueue || global.__gwSpaceHotboxQueue; if (Array.isArray(hotboxQueue)) {
    const queued = hotboxQueue.splice(0);
    for (const [sceneKey, provider] of queued) {
      registerScene(sceneKey, provider);
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bind, { once: true });
  } else {
    bind();
  }
})(window, document);
