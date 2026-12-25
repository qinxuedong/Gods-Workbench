/**
 * Gods' Workbench - 公共文本表面与 Shift+滚轮缩放控制器 (GWTextSurface)
 * 设计标准：GW-UI-TXT-01（对齐资产库 QIN-688 正文控制台）
 * 工单：QIN-779 / GitHub #1108
 *
 * 核心契约：
 * 1. 严禁直接写裸 element.style.fontSize，统一通过 CSS 自定义属性 --gw-text-zoom（0.75~2.00，步进 0.05）驱动缩放；
 * 2. Shift + 滚轮（不含 Ctrl/Meta/Alt）缩放标准多行 <textarea> 与 [data-gw-text-surface] / .gw-text-surface 预览区；
 * 3. 严格作用域仲裁：
 *    - 主动避让资产库正文控制台（[data-detail-text-stage] / .asset-detail-console-editor-shell / [data-gw-text-zoom-owner="custom"]），杜绝双倍缩放；
 *    - 不抢占资产库网格（[data-registry-zoom-area] 非文本区域）、概览条（.registry-overview-shell）、媒体视口与非文本横向滚动容器；
 *    - 命中标准文本容器时在 capture 阶段同时调用 preventDefault() 与 stopPropagation()，防止画布卡片内文本框与画布舞台缩放双触发；
 * 4. 缩放偏好按 data-gw-text-zoom-key 或全局键持久化到 localStorage，存储异常安全降级回内存 Map，零未捕获异常。
 */
(function initGWTextSurfaceModule(global) {
  'use strict';

  const MIN_ZOOM = 0.75;
  const MAX_ZOOM = 2.0;
  const STEP_ZOOM = 0.05;
  const DEFAULT_ZOOM = 1.0;
  const DEFAULT_THROTTLE_MS = 60;
  const DEFAULT_STORAGE_KEY = 'gw:text-surface:zoom:v1';
  const PILL_HIDE_DELAY_MS = 1800;

  // 主动避让的专属滚轮区域：资产库文档正文控制台（QIN-688）、资产库网格缩放区、媒体/图片编辑器、显式禁用或自定义接管区
  const EXCLUDED_ANCESTOR_SELECTOR = [
    '[data-detail-text-stage]',
    '.asset-detail-console-editor-shell',
    '.asset-detail-text-console-stage',
    '[data-gw-text-zoom-owner="custom"]',
    '[data-gw-text-zoom="off"]',
    '[data-registry-zoom-area]',
    '.registry-content.registry-layout-grid',
    '.asset-image-editor-stage',
    '[data-detail-media-canvas-viewport]',
    '.registry-overview-shell',
  ].join(',');

  // 标准可缩放文本目标选择器
  const TEXT_SURFACE_SELECTOR = 'textarea, [data-gw-text-surface], .gw-text-surface';

  // localStorage 不可用或抛错时的安全内存降级仓
  const memoryStore = new Map();

  let initializedDoc = null;
  let globalObserver = null;
  let lastWheelAt = 0;
  let throttleMs = DEFAULT_THROTTLE_MS;
  let nowFn = () => Date.now();
  let pillElement = null;
  let pillHideTimer = 0;
  let lastPillTarget = null;

  function normalizeZoom(value) {
    const parsed = typeof value === 'number' ? value : Number.parseFloat(String(value ?? ''));
    if (!Number.isFinite(parsed) || parsed <= 0) {
      return DEFAULT_ZOOM;
    }
    const stepped = Math.round(parsed * 20) / 20;
    return Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, stepped));
  }

  function storageKeyFor(element) {
    const customKey = element?.getAttribute?.('data-gw-text-zoom-key');
    if (customKey && String(customKey).trim()) {
      return String(customKey).trim();
    }
    return DEFAULT_STORAGE_KEY;
  }

  function readStoredZoom(key) {
    const resolvedKey = key || DEFAULT_STORAGE_KEY;
    try {
      if (global.localStorage && typeof global.localStorage.getItem === 'function') {
        const raw = global.localStorage.getItem(resolvedKey);
        if (raw !== null && raw !== undefined && raw !== '') {
          return normalizeZoom(raw);
        }
      }
    } catch (_) {
      // localStorage 受限时静默降级至内存态
    }
    if (memoryStore.has(resolvedKey)) {
      return normalizeZoom(memoryStore.get(resolvedKey));
    }
    return DEFAULT_ZOOM;
  }

  function writeStoredZoom(key, value) {
    const resolvedKey = key || DEFAULT_STORAGE_KEY;
    const zoom = normalizeZoom(value);
    memoryStore.set(resolvedKey, zoom);
    try {
      if (global.localStorage && typeof global.localStorage.setItem === 'function') {
        global.localStorage.setItem(resolvedKey, String(zoom));
        return true;
      }
    } catch (_) {
      // localStorage 配额满或隐私模式受限时安全降级内存态，不抛异常
    }
    return false;
  }

  function toElement(node) {
    if (!node) return null;
    if (node.nodeType === 1) return node;
    return node.parentElement || null;
  }

  function isHiddenOrDisabledTarget(el) {
    if (!el) return true;
    if (el.hidden || el.getAttribute?.('aria-hidden') === 'true') return true;
    if (el.hasAttribute?.('data-gw-no-enhance')) return true;
    return false;
  }

  function isExcludedByAncestor(el) {
    if (!el || typeof el.closest !== 'function') return true;
    return Boolean(el.closest(EXCLUDED_ANCESTOR_SELECTOR));
  }

  /**
   * 作用域仲裁：判断事件起点是否命中应由 GWTextSurface 处理的标准文本表面。
   * - 资产库正文台（[data-detail-text-stage]）等专属区一律避让；
   * - 资产库网格卡片、画布空白区、非文本横向滚动容器一律返回 null。
   */
  function resolveZoomTarget(rawTarget) {
    const startEl = toElement(rawTarget);
    if (!startEl || isExcludedByAncestor(startEl)) {
      return null;
    }
    const candidate = typeof startEl.closest === 'function'
      ? startEl.closest(TEXT_SURFACE_SELECTOR)
      : null;
    if (!candidate) {
      return null;
    }
    if (isExcludedByAncestor(candidate) || isHiddenOrDisabledTarget(candidate)) {
      return null;
    }
    return candidate;
  }

  function getZoom(element) {
    if (!element) return readStoredZoom(DEFAULT_STORAGE_KEY);
    const inlineVar = element.style?.getPropertyValue?.('--gw-text-zoom');
    if (inlineVar && String(inlineVar).trim()) {
      return normalizeZoom(inlineVar);
    }
    if (element.dataset?.gwTextZoomValue) {
      return normalizeZoom(element.dataset.gwTextZoomValue);
    }
    return readStoredZoom(storageKeyFor(element));
  }

  function applyZoomToElement(element, zoom) {
    if (!element || !element.style) return;
    // 严格遵守仓内排版治理：只写 --gw-text-zoom CSS 自定义属性，绝不写裸 style.fontSize
    element.style.setProperty('--gw-text-zoom', String(zoom));
    if (element.dataset) {
      element.dataset.gwTextZoomValue = String(zoom);
      if (element.tagName === 'TEXTAREA') {
        element.dataset.gwTextSurfaceEnhanced = 'true';
      }
    }
  }

  function syncSameKeyTargets(doc, key, zoom, originElement) {
    if (!doc || typeof doc.querySelectorAll !== 'function') return;
    const nodes = doc.querySelectorAll(TEXT_SURFACE_SELECTOR);
    for (let i = 0; i < nodes.length; i += 1) {
      const node = nodes[i];
      if (node === originElement) continue;
      if (isExcludedByAncestor(node) || isHiddenOrDisabledTarget(node)) continue;
      if (storageKeyFor(node) === key) {
        applyZoomToElement(node, zoom);
      }
    }
  }

  function setZoom(element, value, options) {
    const opts = options || {};
    const target = resolveZoomTarget(element) || toElement(element);
    if (!target) return DEFAULT_ZOOM;

    const raw = typeof value === 'number' ? value : Number.parseFloat(String(value ?? ''));
    const zoom = normalizeZoom(raw);
    const clamped = Number.isFinite(raw)
      ? (raw < MIN_ZOOM - 1e-9 ? 'min' : raw > MAX_ZOOM + 1e-9 ? 'max' : null)
      : null;

    const key = storageKeyFor(target);
    applyZoomToElement(target, zoom);

    if (opts.persist !== false) {
      writeStoredZoom(key, zoom);
    }
    if (opts.syncPeers !== false) {
      syncSameKeyTargets(target.ownerDocument || initializedDoc, key, zoom, target);
    }

    if (typeof global.CustomEvent === 'function' && typeof target.dispatchEvent === 'function') {
      try {
        target.dispatchEvent(new global.CustomEvent('gw:text-zoom-change', {
          bubbles: true,
          detail: {
            zoom,
            percent: Math.round(zoom * 100),
            clamped,
            storageKey: key,
          },
        }));
      } catch (_) {
        // 非完整 DOM 环境下忽略事件派发异常
      }
    }

    if (opts.showPill) {
      showZoomPill(target, zoom, clamped);
    }
    return zoom;
  }

  function resetZoom(element, options) {
    const opts = Object.assign({ persist: true, syncPeers: true, showPill: true }, options || {});
    return setZoom(element, DEFAULT_ZOOM, opts);
  }

  function ensureZoomPill(doc) {
    if (!doc || !doc.body || typeof doc.createElement !== 'function') return null;
    if (pillElement && pillElement.ownerDocument === doc && doc.body.contains(pillElement)) {
      return pillElement;
    }
    const existing = doc.querySelector?.('[data-gw-text-zoom-pill]');
    if (existing) {
      pillElement = existing;
      return pillElement;
    }

    const pill = doc.createElement('div');
    pill.className = 'gw-text-surface-zoom-pill';
    pill.setAttribute('data-gw-text-zoom-pill', 'true');
    pill.setAttribute('role', 'status');
    pill.setAttribute('aria-live', 'polite');
    pill.title = '双击或点击重置按钮恢复 100% 字号';

    const valueEl = doc.createElement('span');
    valueEl.className = 'gw-text-surface-zoom-pill__value';
    valueEl.setAttribute('data-gw-text-zoom-pill-value', 'true');
    valueEl.textContent = '100%';

    const hintEl = doc.createElement('span');
    hintEl.className = 'gw-text-surface-zoom-pill__hint';
    hintEl.setAttribute('data-gw-text-zoom-pill-hint', 'true');
    hintEl.textContent = 'Shift+滚轮 · 双击重置';

    const resetBtn = doc.createElement('button');
    resetBtn.type = 'button';
    resetBtn.className = 'gw-text-surface-zoom-pill__reset';
    resetBtn.setAttribute('data-gw-text-zoom-reset', 'true');
    resetBtn.setAttribute('aria-label', '重置文本字号为 100%');
    resetBtn.textContent = '100%';

    pill.appendChild(valueEl);
    pill.appendChild(hintEl);
    pill.appendChild(resetBtn);

    pill.addEventListener('dblclick', function onPillDblClick(event) {
      event.preventDefault();
      if (lastPillTarget) {
        resetZoom(lastPillTarget, { persist: true, syncPeers: true, showPill: true });
      }
    });

    resetBtn.addEventListener('click', function onResetBtnClick(event) {
      event.preventDefault();
      event.stopPropagation();
      if (lastPillTarget) {
        resetZoom(lastPillTarget, { persist: true, syncPeers: true, showPill: true });
      }
    });

    doc.body.appendChild(pill);
    pillElement = pill;
    return pillElement;
  }

  function showZoomPill(target, zoom, clamped) {
    const doc = target?.ownerDocument || initializedDoc;
    const pill = ensureZoomPill(doc);
    if (!pill) return;

    lastPillTarget = target;
    const percent = Math.round(zoom * 100);
    const valueEl = pill.querySelector?.('[data-gw-text-zoom-pill-value]');
    const hintEl = pill.querySelector?.('[data-gw-text-zoom-pill-hint]');
    if (valueEl) valueEl.textContent = percent + '%';
    if (hintEl) {
      if (clamped === 'min') {
        hintEl.textContent = '已达最小 75% · 双击重置';
      } else if (clamped === 'max') {
        hintEl.textContent = '已达最大 200% · 双击重置';
      } else {
        hintEl.textContent = 'Shift+滚轮 · 双击重置';
      }
    }

    pill.classList.toggle('is-clamped', Boolean(clamped));
    pill.classList.add('is-visible');

    if (pillHideTimer && typeof global.clearTimeout === 'function') {
      global.clearTimeout(pillHideTimer);
    }
    if (typeof global.setTimeout === 'function') {
      pillHideTimer = global.setTimeout(function hideZoomPill() {
        pill.classList.remove('is-visible');
        pillHideTimer = 0;
      }, PILL_HIDE_DELAY_MS);
    }
  }

  function handleWheel(event) {
    if (!event || !event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) {
      return;
    }
    const deltaY = Number(event.deltaY);
    if (!Number.isFinite(deltaY) || Math.abs(deltaY) < 1) {
      return;
    }
    const target = resolveZoomTarget(event.target);
    if (!target) {
      return;
    }

    // PM 硬修正：同时阻止默认滚动与事件冒泡，避免画布卡片内文本框与画布视口缩放双触发
    if (typeof event.preventDefault === 'function') event.preventDefault();
    if (typeof event.stopPropagation === 'function') event.stopPropagation();

    const now = nowFn();
    if (throttleMs > 0 && now - lastWheelAt < throttleMs) {
      return;
    }
    lastWheelAt = now;

    const current = getZoom(target);
    const rawNext = current + (deltaY < 0 ? STEP_ZOOM : -STEP_ZOOM);
    setZoom(target, rawNext, { persist: true, syncPeers: true, showPill: true });
  }

  function enhance(element) {
    const target = resolveZoomTarget(element);
    if (!target) return null;
    const stored = readStoredZoom(storageKeyFor(target));
    applyZoomToElement(target, stored);
    return target;
  }

  function enhanceAll(root) {
    const container = root || initializedDoc || (typeof document !== 'undefined' ? document : null);
    if (!container || typeof container.querySelectorAll !== 'function') return 0;
    const nodes = container.querySelectorAll(TEXT_SURFACE_SELECTOR);
    let count = 0;
    for (let i = 0; i < nodes.length; i += 1) {
      if (enhance(nodes[i])) {
        count += 1;
      }
    }
    return count;
  }

  function startObserver(doc) {
    if (!doc || typeof global.MutationObserver !== 'function') return;
    if (globalObserver) {
      globalObserver.disconnect();
      globalObserver = null;
    }
    const root = doc.documentElement || doc.body || doc;
    if (!root) return;

    globalObserver = new global.MutationObserver(function onMutations(mutations) {
      for (let i = 0; i < mutations.length; i += 1) {
        const added = mutations[i].addedNodes;
        if (!added || !added.length) continue;
        for (let j = 0; j < added.length; j += 1) {
          const node = added[j];
          if (!node || node.nodeType !== 1) continue;
          if (typeof node.matches === 'function' && node.matches(TEXT_SURFACE_SELECTOR)) {
            enhance(node);
          }
          if (typeof node.querySelectorAll === 'function') {
            const nested = node.querySelectorAll(TEXT_SURFACE_SELECTOR);
            for (let k = 0; k < nested.length; k += 1) {
              enhance(nested[k]);
            }
          }
        }
      }
    });

    try {
      globalObserver.observe(root, { childList: true, subtree: true });
    } catch (_) {
      // 忽略受限宿主环境的 MutationObserver 异常
    }
  }

  function init(options) {
    const opts = options || {};
    const doc = opts.document || (typeof document !== 'undefined' ? document : null);
    if (typeof opts.throttleMs === 'number' && opts.throttleMs >= 0) {
      throttleMs = opts.throttleMs;
    }
    if (typeof opts.now === 'function') {
      nowFn = opts.now;
    }
    if (!doc) return api;

    if (initializedDoc && initializedDoc !== doc) {
      destroy();
    }
    if (initializedDoc !== doc) {
      initializedDoc = doc;
      // 使用 capture 阶段监听，确保在画布/容器冒泡前优先截获标准文本表面内的 Shift+滚轮
      doc.addEventListener('wheel', handleWheel, { passive: false, capture: true });
      startObserver(doc);
    }
    enhanceAll(doc);
    return api;
  }

  function destroy() {
    if (initializedDoc && typeof initializedDoc.removeEventListener === 'function') {
      initializedDoc.removeEventListener('wheel', handleWheel, { capture: true });
    }
    if (globalObserver) {
      globalObserver.disconnect();
      globalObserver = null;
    }
    if (pillHideTimer && typeof global.clearTimeout === 'function') {
      global.clearTimeout(pillHideTimer);
      pillHideTimer = 0;
    }
    if (pillElement && pillElement.parentNode) {
      pillElement.parentNode.removeChild(pillElement);
    }
    pillElement = null;
    lastPillTarget = null;
    initializedDoc = null;
    lastWheelAt = 0;
  }

  const api = {
    CONSTANTS: Object.freeze({
      MIN_ZOOM,
      MAX_ZOOM,
      STEP_ZOOM,
      DEFAULT_ZOOM,
      DEFAULT_THROTTLE_MS,
      DEFAULT_STORAGE_KEY,
      EXCLUDED_ANCESTOR_SELECTOR,
    }),
    normalizeZoom,
    readStoredZoom,
    writeStoredZoom,
    resolveZoomTarget,
    isZoomTarget: function isZoomTarget(el) {
      return Boolean(resolveZoomTarget(el));
    },
    getZoom,
    setZoom,
    resetZoom,
    enhance,
    enhanceAll,
    init,
    destroy,
  };

  global.GWTextSurface = api;

  if (typeof document !== 'undefined') {
    const boot = function bootGWTextSurface() {
      init({ document });
    };
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', boot, { once: true });
    } else {
      boot();
    }
  }
})(typeof window !== 'undefined' ? window : globalThis);
