/**
 * Gods' Workbench - 公共下拉组件控制器 (GWNativeSelect)
 * 设计标准：GW-UI-SEL-01（统一自绘 listbox，视觉对齐素材库「分组」下拉菜单）
 * 规范文档：docs/design/DESIGN-SYSTEM-GUIDE.md
 * 工单：QIN-631 / GitHub #771、QIN-771 / GitHub #1089
 *
 * 设计要点：
 * 1. 底层保留原生 select 元素（透明覆盖于触发器下方、pointer-events: none），完整保留 value、表单提交、
 *    change 事件与自动化 select_option() 兼容；
 * 2. 鼠标/键盘交互全部走自绘触发器（role="combobox"）与自绘 role="listbox" 菜单，杜绝操作系统原生蓝底弹层；
 * 3. 菜单挂载到 document.body 并以 fixed 定位（兼容 body 缩放），避免被卡片/表格 overflow 裁切；
 *    通过 FloatingDismissal 注册为 popover，遵循 GW-UI-FW-01（外部点击不穿透、Escape 只关顶层、失焦关闭）；
 * 4. MutationObserver 自动增强运行时动态插入的 select 元素并同步 option/disabled 变化，同时拦截 value 写入以同步文案。
 */

(function (global) {
  'use strict';

  // 全局跟踪非公共下拉控件的活动元素，为无 relatedTarget 或异步环境提供兜底
  let lastActiveInteractiveElement = null;
  let menuSeq = 0;
  const openStates = new Set();
  const docObserverRoots = typeof WeakSet === 'function' ? new WeakSet() : null;
  const keyHookWindows = typeof WeakSet === 'function' ? new WeakSet() : null;

  if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
    document.addEventListener('focusin', function (e) {
      const target = e.target;
      if (target && target.nodeType === 1 && target.tagName !== 'SELECT' &&
          !(target.classList && typeof target.classList.contains === 'function' && target.classList.contains('gw-native-select-input'))) {
        lastActiveInteractiveElement = target;
      }
    }, true);
  }

  function ownerDoc(el) {
    return (el && el.ownerDocument) || (typeof document !== 'undefined' ? document : null);
  }

  function optionLabel(option) {
    if (!option) return '';
    return String(option.label || option.text || option.value || '');
  }

  function isOptgroupDisabled(option) {
    const parent = option && (option.parentElement || option.parentNode);
    return Boolean(parent && String(parent.tagName || '').toUpperCase() === 'OPTGROUP' && parent.disabled);
  }

  function isOptionEnabled(option) {
    return Boolean(option && !option.disabled && !isOptgroupDisabled(option));
  }

  function enabledOptionIndices(selectEl) {
    const result = [];
    const options = selectEl && selectEl.options ? selectEl.options : [];
    for (let i = 0; i < options.length; i++) {
      if (isOptionEnabled(options[i])) result.push(i);
    }
    return result;
  }

  function optionsSignature(selectEl) {
    const options = selectEl && selectEl.options ? selectEl.options : [];
    const parts = [];
    for (let i = 0; i < options.length; i++) {
      const o = options[i];
      const parent = o.parentElement || o.parentNode;
      const groupLabel = parent && String(parent.tagName || '').toUpperCase() === 'OPTGROUP' ? String(parent.label || '') : '';
      parts.push([o.value, optionLabel(o), o.disabled ? 1 : 0, groupLabel].join('\u0001'));
    }
    return parts.join('\u0002');
  }

  function computeOptionsContentNodes(selectEl) {
    // 按子节点顺序保留 optgroup 分组标题与 option 的对应关系；非真实 DOM 时退回扁平 options
    const nodes = [];
    const children = selectEl && selectEl.children ? Array.from(selectEl.children) : null;
    if (children && children.length) {
      children.forEach(child => {
        const tag = String(child.tagName || '').toUpperCase();
        if (tag === 'OPTGROUP') {
          nodes.push({ group: String(child.label || ''), items: Array.from(child.children || []).filter(c => String(c.tagName || '').toUpperCase() === 'OPTION') });
        } else if (tag === 'OPTION') {
          nodes.push({ group: null, items: [child] });
        }
      });
      // 若 children 中覆盖了全部 option 则直接使用，否则退回扁平列表（防非标准嵌套）
      const flatCount = nodes.reduce((sum, entry) => sum + entry.items.length, 0);
      if (flatCount === (selectEl.options ? selectEl.options.length : 0)) return nodes;
    }
    return [{ group: null, items: Array.from((selectEl && selectEl.options) || []) }];
  }

  function findValueSetter(selectEl) {
    let proto = selectEl;
    while (proto) {
      const desc = Object.getOwnPropertyDescriptor(proto, 'value');
      if (desc && typeof desc.set === 'function') return { set: desc.set, get: desc.get };
      proto = Object.getPrototypeOf(proto);
    }
    return null;
  }

  function installValueSyncHook(state) {
    const selectEl = state.select;
    if (state.valueHookInstalled) return;
    const valueDesc = findValueSetter(selectEl);
    if (!valueDesc || typeof Object.defineProperty !== 'function') return;
    try {
      Object.defineProperty(selectEl, 'value', {
        configurable: true,
        enumerable: true,
        get() {
          return valueDesc.get ? valueDesc.get.call(this) : '';
        },
        set(v) {
          valueDesc.set.call(this, v);
          syncCustomUi(state);
        }
      });
      state.valueHookInstalled = true;
    } catch (_) {
      // 某些非原生宿主对象不允许重定义 value：仍依赖 change 与 MutationObserver 同步
    }
  }

  function renderMenuOptions(state) {
    const doc = ownerDoc(state.select);
    const menu = state.menu;
    if (!doc || typeof doc.createElement !== 'function') return;
    menu.textContent = '';

    const groups = computeOptionsContentNodes(state.select);
    let optionIndex = 0;
    groups.forEach(entry => {
      if (entry.group) {
        const labelEl = doc.createElement('div');
        labelEl.className = 'gw-select-group-label';
        labelEl.setAttribute('role', 'presentation');
        labelEl.textContent = entry.group;
        menu.appendChild(labelEl);
      }
      entry.items.forEach(optionNode => {
        // 用真实索引（与 select.options 顺序一致）
        const options = state.select.options;
        let idx = optionIndex;
        while (idx < options.length && options[idx] !== optionNode) idx++;
        if (idx >= options.length) idx = optionIndex;
        optionIndex = idx + 1;

        const btn = doc.createElement('button');
        btn.type = 'button';
        btn.tabIndex = -1;
        btn.setAttribute('tabindex', '-1');
        btn.className = 'gw-select-option';
        btn.setAttribute('role', 'option');
        btn.id = state.menu.id + '-opt-' + idx;
        btn.dataset.optionIndex = String(idx);
        const label = optionLabel(optionNode);
        btn.textContent = label;
        const enabled = isOptionEnabled(optionNode);
        btn.disabled = !enabled;
        if (!enabled) {
          btn.classList.add('is-disabled');
          btn.setAttribute('aria-disabled', 'true');
        }
        menu.appendChild(btn);
      });
    });

    state.optionsSignature = optionsSignature(state.select);
    syncCustomUi(state, true);
  }

  function cleanLabelNodeText(node) {
    if (!node || typeof node.cloneNode !== 'function') return '';
    const clone = node.cloneNode(true);
    if (typeof clone.querySelectorAll === 'function') {
      Array.from(clone.querySelectorAll('select, input, textarea, button, .gw-select-shell, .gw-select-menu, .gw-select-trigger, script, style, svg')).forEach(el => {
        if (el.parentNode) el.parentNode.removeChild(el);
      });
    }
    return String(clone.textContent || '').replace(/\s+/g, ' ').replace(/[：:\s]+$/, '').trim();
  }

  function isFollowedBy(refEl, targetEl) {
    if (!refEl || !targetEl || typeof refEl.compareDocumentPosition !== 'function') return false;
    return Boolean(refEl.compareDocumentPosition(targetEl) & 4);
  }

  function textFromSiblingBlock(sib) {
    if (!sib || !sib.tagName) return '';
    const tag = sib.tagName.toUpperCase();
    if (tag === 'LABEL' || tag === 'STRONG' || tag === 'B' || tag === 'SPAN' || /^H[1-6]$/.test(tag)) {
      return cleanLabelNodeText(sib);
    }
    if (tag === 'DIV' || tag === 'SECTION' || tag === 'HEADER' || tag === 'FIELDSET') {
      // 优先取块内标题元素（如 settings 的 <strong>标题</strong><p>说明</p>，忽略 p 描述）
      const titleEl = typeof sib.querySelector === 'function'
        ? sib.querySelector('strong, b, h1, h2, h3, h4, h5, .gw-select-label, [data-gw-label]')
        : null;
      if (titleEl) return cleanLabelNodeText(titleEl);
      if (sib.querySelector && !sib.querySelector('div, select, .gw-select-shell')) {
        const plain = cleanLabelNodeText(sib);
        if (plain && plain.length <= 30) return plain;
      }
    }
    return '';
  }

  function resolveSelectAccessibleLabel(selectEl, wrapper) {
    if (!selectEl) return { mode: 'label', text: '' };
    const getAttr = (name) => (typeof selectEl.getAttribute === 'function' ? (selectEl.getAttribute(name) || '').trim() : '');

    const labelledby = getAttr('aria-labelledby');
    if (labelledby) {
      const doc = ownerDoc(selectEl);
      let refText = '';
      if (doc && typeof doc.getElementById === 'function') {
        refText = labelledby.split(/\s+/).map(id => {
          const el = doc.getElementById(id);
          return el ? cleanLabelNodeText(el) : '';
        }).filter(Boolean).join(' ');
      }
      return { mode: 'labelledby', labelledby: labelledby, text: refText };
    }

    const explicit = getAttr('aria-label');
    if (explicit) return { mode: 'label', text: explicit };

    // 1. 标准 label[for] 或包裹 <label>
    const labels = selectEl.labels;
    if (labels && labels.length) {
      for (let i = 0; i < labels.length; i++) {
        const t = cleanLabelNodeText(labels[i]);
        if (t) return { mode: 'label', text: t };
      }
    }

    // 2. 相邻/同级未关联 <label>（如项目弹窗 <label>标题</label> 后直接放 select）与相邻标题块
    let node = wrapper || selectEl;
    for (let depth = 0; depth < 3 && node && node.parentElement; depth++) {
      const container = node.parentElement;
      const ctag = String(container.tagName || '').toUpperCase();
      if (ctag === 'BODY' || ctag === 'HTML' || ctag === 'FORM') break;

      let sib = node.previousElementSibling;
      for (let s = 0; sib && s < 3; s++, sib = sib.previousElementSibling) {
        if (sib.classList && sib.classList.contains('gw-select-shell')) continue;
        const st = textFromSiblingBlock(sib);
        if (st) return { mode: 'label', text: st };
      }

      // 嵌套一层 div 的 label（位于当前 select 之前且不包裹其他控件）兜底
      if (typeof container.querySelectorAll === 'function') {
        const candLabels = Array.from(container.querySelectorAll('label')).filter(l =>
          !l.contains(selectEl) && !(wrapper && l.contains(wrapper)) && isFollowedBy(l, node)
        );
        for (let i = 0; i < candLabels.length; i++) {
          const t = cleanLabelNodeText(candLabels[i]);
          if (t) return { mode: 'label', text: t };
        }
      }

      node = container;
    }

    // 3. 兜底保证可访问名称非空
    return { mode: 'label', text: getAttr('title') || getAttr('name') || getAttr('id') || '下拉选择' };
  }

  function syncCustomUi(state, skipRebuild) {
    const selectEl = state.select;
    if (!state || !selectEl || !state.trigger) return;

    state.trigger.disabled = Boolean(selectEl.disabled);
    if (selectEl.disabled) {
      if (state.open) closeMenu(selectEl, { restoreFocus: false });
    }

    const options = selectEl.options || [];
    let selected = null;
    for (let i = 0; i < options.length; i++) {
      if (options[i].selected) { selected = options[i]; break; }
    }
    if (!selected) {
      const idx = typeof selectEl.selectedIndex === 'number' ? selectEl.selectedIndex : 0;
      selected = options[idx] || options[0] || null;
    }
    const label = selected ? optionLabel(selected) : '';
    if (state.textEl) state.textEl.textContent = label;
    if (label) {
      state.trigger.setAttribute('title', label);
    } else {
      state.trigger.removeAttribute('title');
    }

    // combobox 的 nameFrom=author：写纯标签名称，选中值由控件自身 value/文本表达；aria-labelledby 优先
    const labelInfo = resolveSelectAccessibleLabel(selectEl, state.wrapper);
    if (labelInfo.mode === 'labelledby') {
      state.trigger.setAttribute('aria-labelledby', labelInfo.labelledby);
      state.trigger.removeAttribute('aria-label');
    } else {
      state.trigger.removeAttribute('aria-labelledby');
      if (labelInfo.text) state.trigger.setAttribute('aria-label', labelInfo.text);
      else state.trigger.removeAttribute('aria-label');
    }
    if (labelInfo.text && state.menu) state.menu.setAttribute('aria-label', labelInfo.text);

    if (!skipRebuild && optionsSignature(selectEl) !== state.optionsSignature) {
      renderMenuOptions(state);
      return;
    }

    if (state.menu && typeof state.menu.querySelectorAll === 'function') {
      const items = state.menu.querySelectorAll('.gw-select-option');
      for (let i = 0; i < items.length; i++) {
        const idx = Number(items[i].dataset.optionIndex);
        const isSel = Boolean(options[idx] && options[idx].selected);
        items[i].classList.toggle('is-selected', isSel);
        items[i].setAttribute('aria-selected', isSel ? 'true' : 'false');
      }
    }
  }

  function updateHighlight(state, optionIndex) {
    state.highlightIndex = optionIndex;
    const items = state.menu.querySelectorAll('.gw-select-option');
    let activeId = null;
    let activeBtn = null;
    for (let i = 0; i < items.length; i++) {
      const isActive = Number(items[i].dataset.optionIndex) === optionIndex;
      items[i].classList.toggle('is-highlighted', isActive);
      if (isActive) {
        activeId = items[i].id;
        activeBtn = items[i];
      }
    }
    if (activeId) {
      state.trigger.setAttribute('aria-activedescendant', activeId);
    } else {
      state.trigger.removeAttribute('aria-activedescendant');
    }
    if (activeBtn && typeof activeBtn.scrollIntoView === 'function') {
      activeBtn.scrollIntoView({ block: 'nearest' });
    }
  }

  function moveHighlight(state, step) {
    const indices = enabledOptionIndices(state.select);
    if (!indices.length) return;
    const pos = indices.indexOf(state.highlightIndex);
    let nextPos;
    if (pos < 0) {
      nextPos = step > 0 ? 0 : indices.length - 1;
    } else {
      nextPos = (pos + step + indices.length) % indices.length;
    }
    updateHighlight(state, indices[nextPos]);
  }

  function positionMenu(state) {
    const doc = ownerDoc(state.select);
    const win = (doc && doc.defaultView) || global;
    const menu = state.menu;
    if (!menu || menu.hidden || !state.trigger.getBoundingClientRect) return;

    const rect = state.trigger.getBoundingClientRect();
    if (!rect || (!rect.width && !rect.height)) return;

    const viewportW = Number(win.innerWidth) || 1024;
    const viewportH = Number(win.innerHeight) || 768;
    const gapPx = 6;

    // 以 menu 自身 left=0/top=0 时的实测屏幕坐标为基准反推 origin 与 scale，
    // 同时兼容普通 body（fixed 相对视口）与带 transform: scale 的 body（fixed 相对变换后 body）。
    menu.style.left = '0px';
    menu.style.top = '0px';
    menu.style.minWidth = '0px';
    menu.style.width = 'max-content';
    const zeroRect = menu.getBoundingClientRect();
    const originX = zeroRect.left;
    const originY = zeroRect.top;
    const scaleX = (zeroRect.width / (menu.offsetWidth || 1)) || 1;
    const scaleY = (zeroRect.height / (menu.offsetHeight || 1)) || 1;

    const minLocalWidth = rect.width / scaleX;
    menu.style.minWidth = minLocalWidth + 'px';
    const naturalLocalWidth = menu.offsetWidth || minLocalWidth;
    const maxLocalWidth = Math.min(420, Math.max(160, (viewportW - 16) / scaleX));
    const localWidth = Math.max(minLocalWidth, Math.min(naturalLocalWidth, maxLocalWidth));
    menu.style.width = localWidth + 'px';

    const visualWidth = localWidth * scaleX;
    const menuVisualHeight = (menu.offsetHeight || 0) * scaleY;
    const spaceBelow = viewportH - rect.bottom - 8;
    const spaceAbove = rect.top - 8;
    const openAbove = spaceBelow < (menuVisualHeight || 120) && spaceAbove > spaceBelow;

    let screenLeft = rect.left;
    if (screenLeft + visualWidth > viewportW - 8) screenLeft = Math.max(8, viewportW - visualWidth - 8);
    screenLeft = Math.max(8, screenLeft);
    const screenTop = Math.max(8, openAbove ? (rect.top - gapPx - menuVisualHeight) : (rect.bottom + gapPx));

    menu.style.left = ((screenLeft - originX) / scaleX) + 'px';
    menu.style.top = ((screenTop - originY) / scaleY) + 'px';
  }

  function findParentFloatingSurface(trigger) {
    if (!trigger || typeof trigger.closest !== 'function') return null;
    return trigger.closest('[data-floating-surface]');
  }

  function registerFloatingPopover(state) {
    const fd = global.FloatingDismissal;
    if (!fd || typeof fd.register !== 'function') return;
    const parentSurface = findParentFloatingSurface(state.trigger);
    fd.register(state.menu, {
      kind: 'popover',
      content: 'self',
      trigger: state.trigger,
      parent: parentSurface || undefined,
      close: function () {
        closeMenu(state.select, { restoreFocus: false });
        return true;
      }
    });
  }

  function attachOpenListeners(state) {
    const doc = ownerDoc(state.select);
    const win = (doc && doc.defaultView) || global;
    state.repositionHandler = function () {
      if (!state.select.isConnected || !state.trigger.isConnected) {
        closeMenu(state.select, { restoreFocus: false });
        return;
      }
      positionMenu(state);
    };
    if (win && typeof win.addEventListener === 'function') {
      win.addEventListener('resize', state.repositionHandler);
      win.addEventListener('scroll', state.repositionHandler, true);
    }
  }

  function detachOpenListeners(state) {
    const doc = ownerDoc(state.select);
    const win = (doc && doc.defaultView) || global;
    if (!state.repositionHandler) return;
    if (win && typeof win.removeEventListener === 'function') {
      win.removeEventListener('resize', state.repositionHandler);
      win.removeEventListener('scroll', state.repositionHandler, true);
    }
    state.repositionHandler = null;
  }

  function openMenu(selectEl) {
    const state = selectEl && selectEl._gwCustomState;
    if (!state || selectEl.disabled || state.open) return;

    // 同时最多只保留一个公共下拉展开
    Array.from(openStates).forEach(other => {
      if (other !== state) closeMenu(other.select, { restoreFocus: false });
    });

    if (state.menu.parentNode !== ownerDoc(selectEl).body && ownerDoc(selectEl).body) {
      ownerDoc(selectEl).body.appendChild(state.menu);
    }
    renderMenuOptions(state);
    state.menu.hidden = false;
    state.open = true;
    openStates.add(state);
    state.wrapper.classList.add('is-open');
    state.trigger.setAttribute('aria-expanded', 'true');
    positionMenu(state);

    registerFloatingPopover(state);
    attachOpenListeners(state);

    // 初始高亮定位在当前选中项（若禁用则落到首个可选项）
    const options = selectEl.options || [];
    let initial = typeof selectEl.selectedIndex === 'number' ? selectEl.selectedIndex : 0;
    if (!options[initial] || !isOptionEnabled(options[initial])) {
      const indices = enabledOptionIndices(selectEl);
      initial = indices.length ? indices[0] : -1;
    }
    updateHighlight(state, initial);
  }

  function closeMenu(target, options) {
    const opts = options || {};
    const selectEl = typeof target === 'string' ? null : target;
    const state = selectEl ? selectEl._gwCustomState : null;
    if (!state || !state.open) return;

    state.open = false;
    openStates.delete(state);
    detachOpenListeners(state);
    if (state.menu) {
      state.menu.hidden = true;
      state.highlightIndex = -1;
    }
    state.wrapper.classList.remove('is-open');
    state.trigger.setAttribute('aria-expanded', 'false');
    state.trigger.removeAttribute('aria-activedescendant');
    if (opts.restoreFocus && !selectEl.disabled && typeof state.trigger.focus === 'function') {
      state.trigger.focus({ preventScroll: true });
    }
  }

  function closeAllMenus() {
    Array.from(openStates).forEach(state => closeMenu(state.select, { restoreFocus: false }));
  }

  function chooseOptionAtIndex(state, optionIndex) {
    const selectEl = state.select;
    const options = selectEl.options || [];
    const option = options[optionIndex];
    if (!option || !isOptionEnabled(option) || selectEl.disabled) return;

    const prevValue = selectEl.value;
    const prevIndex = selectEl.selectedIndex;
    // 先改原生选中项，再触发原生 input/change 事件，保证业务控制器读到最新 value
    selectEl.value = option.value;
    if (selectEl.selectedIndex !== optionIndex) {
      try { option.selected = true; } catch (_) { selectEl.selectedIndex = optionIndex; }
    }
    closeMenu(selectEl, { restoreFocus: true });

    const changed = selectEl.value !== prevValue || selectEl.selectedIndex !== prevIndex;
    if (changed && typeof selectEl.dispatchEvent === 'function') {
      const doc = ownerDoc(selectEl);
      const view = (doc && doc.defaultView) || global;
      const EventCtor = view.Event || global.Event;
      if (typeof EventCtor === 'function') {
        selectEl.dispatchEvent(new EventCtor('input', { bubbles: true }));
        selectEl.dispatchEvent(new EventCtor('change', { bubbles: true }));
      }
    }
    sync(selectEl);
  }

  function buildCustomUi(selectEl, wrapper, opts) {
    const doc = ownerDoc(selectEl);
    if (!doc || typeof doc.createElement !== 'function' || typeof wrapper.appendChild !== 'function') return null;

    const trigger = doc.createElement('button');
    trigger.type = 'button';
    trigger.className = 'gw-select-trigger';
    trigger.setAttribute('role', 'combobox');
    trigger.setAttribute('aria-haspopup', 'listbox');
    trigger.setAttribute('aria-expanded', 'false');

    const baseAriaLabel = resolveSelectAccessibleLabel(selectEl, wrapper).text;
    const menuId = 'gw-select-menu-' + (++menuSeq);

    trigger.innerHTML = '<span class="gw-select-trigger-text"></span><svg class="gw-select-trigger-arrow" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><polyline points="6 9 12 15 18 9"></polyline></svg>';
    const textEl = trigger.querySelector('.gw-select-trigger-text');

    const menu = doc.createElement('div');
    menu.className = 'gw-select-menu';
    menu.id = menuId;
    menu.setAttribute('role', 'listbox');
    menu.hidden = true;
    if (baseAriaLabel) menu.setAttribute('aria-label', baseAriaLabel);

    trigger.setAttribute('aria-controls', menuId);

    // 原生 select 不再进入 Tab 序或无障碍树，由自绘 combobox 承担交互
    if (typeof selectEl.setAttribute === 'function') {
      selectEl.setAttribute('tabindex', '-1');
      selectEl.setAttribute('aria-hidden', 'true');
    }

    wrapper.appendChild(trigger);
    if (doc.body) doc.body.appendChild(menu);

    const state = {
      select: selectEl,
      wrapper: wrapper,
      trigger: trigger,
      textEl: textEl,
      menu: menu,
      baseAriaLabel: baseAriaLabel,
      optionsSignature: '',
      highlightIndex: -1,
      open: false,
      repositionHandler: null,
      valueHookInstalled: false,
      typeaheadBuffer: '',
      typeaheadTimer: null
    };

    trigger.addEventListener('click', function (e) {
      if (e && e.stopPropagation) e.stopPropagation();
      if (selectEl.disabled) return;
      if (state.open) closeMenu(selectEl, { restoreFocus: false });
      else openMenu(selectEl);
    });

    state.trigger._gwSelectState = state;
    state.menu._gwSelectState = state;
    ensureWindowKeyCapture(doc);

    trigger.addEventListener('keydown', function (e) {
      handleComponentKey(state, e, false);
    });

    menu.addEventListener('keydown', function (e) {
      handleComponentKey(state, e, false);
      if (e && typeof e.stopPropagation === 'function') e.stopPropagation();
    });

    menu.addEventListener('click', function (e) {
      const target = e.target;
      const item = target && typeof target.closest === 'function' ? target.closest('.gw-select-option') : null;
      if (!item || !state.menu.contains(item)) return;
      if (e.stopPropagation) e.stopPropagation();
      chooseOptionAtIndex(state, Number(item.dataset.optionIndex));
    });

    // 菜单获得鼠标按下时阻止焦点从触发器移走（保持 aria-activedescendant 键盘模型）
    menu.addEventListener('mousedown', function (e) {
      if (e && typeof e.preventDefault === 'function') e.preventDefault();
    });

    selectEl._gwCustomState = state;
    installValueSyncHook(state);
    state.typeaheadBuffer = '';

    // 无 FloatingDismissal 的页面（如独立 assets 页）启用非穿透外部点击/Escape/失焦兜底
    if (!global.FloatingDismissal || typeof global.FloatingDismissal.register !== 'function') {
      setupFallbackDismissal(state);
    }
    return state;
  }

  function handleComponentKey(state, e, fromWindow) {
    const selectEl = state.select;
    if (!selectEl || selectEl.disabled || !e) return false;
    if (e.__gwSelectHandled) return true;
    const key = e.key || '';
    const stop = function () {
      e.preventDefault();
      if (e.stopPropagation) e.stopPropagation();
    };

    if (key === 'Tab') {
      if (!state.open) return false;
      closeMenu(selectEl, { restoreFocus: false });
      e.preventDefault();
      if (e.stopPropagation) e.stopPropagation();
      const shift = Boolean(e.shiftKey);
      // 在宏任务中移动焦点，确保排在 FloatingDismissal 异步（microtask 二次调度）的自动焦点恢复之后
      const runMove = function () { moveFocusAfterTab(state, shift); };
      if (typeof global.setTimeout === 'function') global.setTimeout(runMove, 0);
      else runMove();
      e.__gwSelectHandled = true;
      return true;
    }

    if (key === 'Escape' || key === 'Esc') {
      if (!state.open) return false;
      const fd = global.FloatingDismissal;
      if (fd && typeof fd.register === 'function' && fromWindow) {
        // 由 FloatingDismissal 在 document capture 关闭最顶层菜单，避免外层模态连带关闭
        return false;
      }
      stop();
      closeMenu(selectEl, { restoreFocus: true });
      e.__gwSelectHandled = true;
      return true;
    }

    if (key === 'ArrowDown' || key === 'Down') {
      stop();
      if (!state.open) openMenu(selectEl); else moveHighlight(state, 1);
      e.__gwSelectHandled = true;
      return true;
    }
    if (key === 'ArrowUp' || key === 'Up') {
      stop();
      if (!state.open) openMenu(selectEl); else moveHighlight(state, -1);
      e.__gwSelectHandled = true;
      return true;
    }
    if (key === 'Enter' || key === ' ' || key === 'Spacebar') {
      // 统一拦截 Space/Enter 默认按钮 click，由组件自行开关或选定
      stop();
      if (!state.open) openMenu(selectEl);
      else if (state.highlightIndex >= 0) chooseOptionAtIndex(state, state.highlightIndex);
      else closeMenu(selectEl, { restoreFocus: true });
      e.__gwSelectHandled = true;
      return true;
    }
    if (state.open && key === 'Home') {
      stop();
      const indices = enabledOptionIndices(selectEl);
      if (indices.length) updateHighlight(state, indices[0]);
      e.__gwSelectHandled = true;
      return true;
    }
    if (state.open && key === 'End') {
      stop();
      const indices = enabledOptionIndices(selectEl);
      if (indices.length) updateHighlight(state, indices[indices.length - 1]);
      e.__gwSelectHandled = true;
      return true;
    }
    if (state.open && (key === 'Backspace' || key === 'Delete')) {
      // 展开期间拦截删除键，防止泄漏触发画布/列表全局删除快捷键
      stop();
      e.__gwSelectHandled = true;
      return true;
    }

    // 单字符 typeahead 与物理 Backquote：无论是否匹配到选项都必须收口事件传播，
    // 防止业务模块只认 SELECT 标签的全局热键（` / q / e / 数字 / f 等）被触发。
    const printable = !e.ctrlKey && !e.metaKey && !e.altKey && key.length === 1;
    const isBackquoteKey = key === '`' || key === '~' || key === '·' || e.code === 'Backquote';
    if ((printable || isBackquoteKey) && !e.ctrlKey && !e.metaKey && !e.altKey) {
      stop();
      e.__gwSelectHandled = true;
      if (printable) {
        state.typeaheadBuffer = (state.typeaheadBuffer + key).toLowerCase();
        if (state.typeaheadTimer && global.clearTimeout) global.clearTimeout(state.typeaheadTimer);
        if (global.setTimeout) {
          state.typeaheadTimer = global.setTimeout(function () { state.typeaheadBuffer = ''; }, 600);
        }
        const options = selectEl.options || [];
        for (let i = 0; i < options.length; i++) {
          if (isOptionEnabled(options[i]) && optionLabel(options[i]).toLowerCase().indexOf(state.typeaheadBuffer) === 0) {
            if (state.open) updateHighlight(state, i);
            else chooseOptionAtIndex(state, i);
            break;
          }
        }
      }
      return true;
    }
    return false;
  }

  function isFocusableVisible(el) {
    if (!el || el.disabled || typeof el.getClientRects !== 'function' || !el.getClientRects().length) return false;
    if (typeof el.closest === 'function' && el.closest('.gw-select-menu, [hidden], [inert], [aria-hidden="true"]')) return false;
    const doc = ownerDoc(el);
    const win = (doc && doc.defaultView) || global;
    const style = win && typeof win.getComputedStyle === 'function' ? win.getComputedStyle(el) : null;
    return !style || (style.display !== 'none' && style.visibility !== 'hidden');
  }

  function findEnclosingModalScope(trigger) {
    if (!trigger || typeof trigger.closest !== 'function') return null;
    const candidates = [
      trigger.closest('[data-floating-kind="modal"]'),
      trigger.closest('.hw-modal-dialog'),
      trigger.closest('dialog[open]'),
      trigger.closest('[role="dialog"], [role="alertdialog"]')
    ].filter(Boolean);
    for (let i = 0; i < candidates.length; i++) {
      const el = candidates[i];
      if (el.classList && el.classList.contains('gw-select-menu')) continue;
      if (isFocusableVisible(el)) return el;
    }
    return null;
  }

  function moveFocusAfterTab(state, shiftKey) {
    const doc = ownerDoc(state.select);
    if (!doc || typeof doc.querySelectorAll !== 'function') return;
    const modalScope = findEnclosingModalScope(state.trigger);
    const root = modalScope || doc;
    const selector = 'a[href], button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]):not([data-gw-enhanced="true"]), [contenteditable="true"], [tabindex]:not([tabindex="-1"])';
    const list = Array.from(root.querySelectorAll(selector)).filter(isFocusableVisible);
    if (!list.length) {
      if (typeof state.trigger.focus === 'function') state.trigger.focus({ preventScroll: true });
      return;
    }
    const anchorIdx = list.indexOf(state.trigger);
    let nextIdx;
    if (anchorIdx >= 0) {
      nextIdx = shiftKey ? (anchorIdx - 1 + list.length) % list.length : (anchorIdx + 1) % list.length;
    } else {
      nextIdx = shiftKey ? list.length - 1 : 0;
    }
    const targetEl = list[nextIdx];
    if (targetEl && typeof targetEl.focus === 'function') targetEl.focus({ preventScroll: true });
  }

  function ensureWindowKeyCapture(doc) {
    const win = (doc && doc.defaultView) || global;
    if (!win || typeof win.addEventListener !== 'function' || (keyHookWindows && keyHookWindows.has(win))) return;
    win.addEventListener('keydown', function (e) {
      let node = e.target;
      let state = null;
      while (node && node.nodeType === 1) {
        if (node._gwSelectState) { state = node._gwSelectState; break; }
        node = node.parentElement;
      }
      if (!state) return;
      handleComponentKey(state, e, true);
    }, true);
    if (keyHookWindows) keyHookWindows.add(win);
  }

  function setupFallbackDismissal(state) {
    const doc = ownerDoc(state.select);
    const win = (doc && doc.defaultView) || global;
    if (!doc || state.fallbackInstalled) return;
    state.fallbackInstalled = true;

    doc.addEventListener('pointerdown', function (e) {
      if (!state.open || (global.FloatingDismissal && typeof global.FloatingDismissal.register === 'function')) return;
      const target = e.target;
      if (state.menu.contains(target) || state.trigger.contains(target)) return;
      closeMenu(state.select, { restoreFocus: false });
      if (e.preventDefault) e.preventDefault();
      // GW-UI-FW-01：吞掉本次外部点击事件，避免关闭弹层的同时触发底层按钮
      const swallow = function (ev) {
        doc.removeEventListener('click', swallow, true);
        if (ev.preventDefault) ev.preventDefault();
        if (ev.stopImmediatePropagation) ev.stopImmediatePropagation();
      };
      doc.addEventListener('click', swallow, true);
      global.setTimeout(function () { doc.removeEventListener('click', swallow, true); }, 0);
    }, true);

    if (win && typeof win.addEventListener === 'function') {
      win.addEventListener('blur', function () {
        if (state.open) closeMenu(state.select, { restoreFocus: false });
      });
    }
  }

  function canBuildCustomUi(selectEl, wrapper) {
    const doc = ownerDoc(selectEl);
    if (!doc || typeof doc.createElement !== 'function' || typeof wrapper.appendChild !== 'function') return false;
    // 排除纯 JS mock（无真实 setAttribute / focus 的测试桩）
    return typeof selectEl.setAttribute === 'function' && typeof wrapper.classList.remove === 'function';
  }

  /**
   * 增强指定的原生 select 元素
   * @param {HTMLSelectElement|string} target 目标 select 或选择器
   * @param {Object} [options] 配置参数
   * @returns {HTMLElement|null} 外层 wrapper 容器元素
   */
  function enhance(target, options) {
    const opts = options || {};
    let selectEl = null;

    if (typeof target === 'string') {
      selectEl = document.querySelector(target);
    } else if (target && target.nodeType === 1 && target.tagName === 'SELECT') {
      selectEl = target;
    }

    if (!selectEl) {
      return null;
    }

    // 显式退出或原生多选控件保留原生行为
    if (selectEl.multiple || (selectEl.dataset && selectEl.dataset.gwNoEnhance === 'true') ||
        (typeof selectEl.hasAttribute === 'function' && selectEl.hasAttribute('data-gw-no-enhance'))) {
      return null;
    }

    // 确保内部 select 具备标准类
    selectEl.classList.add('gw-native-select-input');

    // 检查父级是否已经是 wrapper
    let wrapper = selectEl.parentElement;
    if (!wrapper || (!wrapper.classList.contains('gw-select-shell') && !wrapper.classList.contains('select-shell'))) {
      const doc = ownerDoc(selectEl) || opts.document || null;
      if (!doc || typeof doc.createElement !== 'function') {
        return null;
      }
      wrapper = doc.createElement('div');
      wrapper.className = 'gw-select-shell';
      if (opts.wrapperClass) {
        wrapper.className += ' ' + opts.wrapperClass;
      }
      if (selectEl.parentNode && typeof selectEl.parentNode.insertBefore === 'function') {
        selectEl.parentNode.insertBefore(wrapper, selectEl);
      }
      if (typeof wrapper.appendChild === 'function') {
        wrapper.appendChild(selectEl);
      }
    } else {
      wrapper.classList.add('gw-select-shell');
    }

    // 若原 select 声明了内联宽度（如工具栏小胶囊 48px），同步到外层 shell 避免被拉满父容器
    if (selectEl.style && selectEl.style.width && wrapper.style) {
      wrapper.style.width = selectEl.style.width;
    }

    if (wrapper.dataset) {
      wrapper.dataset.gwSelectShell = 'true';
    }
    if (typeof wrapper.setAttribute === 'function') {
      wrapper.setAttribute('data-gw-select-shell', 'true');
    }

    // 幂等事件绑定：仅当未初始化增强时绑定键盘与变更事件
    const isEnhanced = (selectEl.dataset && selectEl.dataset.gwEnhanced === 'true') ||
      (typeof selectEl.getAttribute === 'function' && selectEl.getAttribute('data-gw-enhanced') === 'true');

    if (!isEnhanced) {
      function resolveTrigger(el, customOpts) {
        if (customOpts) {
          if (customOpts.triggerElement) {
            if (typeof customOpts.triggerElement === 'string') {
              const doc = ownerDoc(el);
              if (doc && typeof doc.querySelector === 'function') {
                try {
                  const found = doc.querySelector(customOpts.triggerElement) || doc.getElementById(customOpts.triggerElement);
                  if (found) return found;
                } catch (_) {}
              }
            } else if (customOpts.triggerElement.nodeType === 1 || typeof customOpts.triggerElement.focus === 'function') {
              return customOpts.triggerElement;
            }
          }
          if (typeof customOpts.getTriggerElement === 'function') {
            const found = customOpts.getTriggerElement();
            if (found) return found;
          }
        }

        const triggerSelector = (typeof el.getAttribute === 'function' && (el.getAttribute('data-gw-trigger') || el.getAttribute('data-trigger'))) ||
          (el.dataset && (el.dataset.gwTrigger || el.dataset.trigger));
        if (triggerSelector && typeof triggerSelector === 'string') {
          const doc = ownerDoc(el);
          if (doc && typeof doc.querySelector === 'function') {
            try {
              const found = doc.querySelector(triggerSelector) || doc.getElementById(triggerSelector);
              if (found && typeof found.focus === 'function') return found;
            } catch (_) {}
          }
        }

        if (el._gwPreviousFocus && el._gwPreviousFocus.isConnected && typeof el._gwPreviousFocus.focus === 'function') {
          return el._gwPreviousFocus;
        }

        if (lastActiveInteractiveElement && lastActiveInteractiveElement.isConnected &&
            typeof lastActiveInteractiveElement.focus === 'function' && lastActiveInteractiveElement !== el) {
          return lastActiveInteractiveElement;
        }

        return null;
      }

      function capturePreviousFocus(candidate) {
        const doc = ownerDoc(selectEl);
        const body = doc ? doc.body : null;
        if (candidate && candidate !== selectEl && candidate !== body &&
            candidate.nodeType === 1 && candidate.isConnected && typeof candidate.focus === 'function') {
          selectEl._gwPreviousFocus = candidate;
        }
      }

      selectEl.addEventListener('focusin', function (e) {
        if (e && e.relatedTarget) {
          capturePreviousFocus(e.relatedTarget);
        } else if (lastActiveInteractiveElement && lastActiveInteractiveElement.isConnected) {
          capturePreviousFocus(lastActiveInteractiveElement);
        }
      });

      selectEl.addEventListener('focus', function (e) {
        if (e && e.relatedTarget) {
          capturePreviousFocus(e.relatedTarget);
        } else if (lastActiveInteractiveElement && lastActiveInteractiveElement.isConnected) {
          capturePreviousFocus(lastActiveInteractiveElement);
        }
      });

      selectEl.addEventListener('mousedown', function () {
        const doc = ownerDoc(selectEl);
        if (doc && doc.activeElement && doc.activeElement !== selectEl) {
          capturePreviousFocus(doc.activeElement);
        }
      });

      selectEl.addEventListener('keydown', function (e) {
        if (e.key === 'Escape' || e.key === 'Esc') {
          const trigger = resolveTrigger(selectEl, opts);
          const doc = ownerDoc(selectEl);
          const body = doc ? doc.body : null;
          if (trigger && typeof trigger.focus === 'function' && trigger !== selectEl && trigger !== body) {
            selectEl.blur();
            trigger.focus();
          }
        }
      });

      selectEl.addEventListener('change', function () {
        sync(selectEl);
        if (typeof opts.onChange === 'function') {
          opts.onChange(selectEl.value, selectEl);
        }
      });

      if (selectEl.dataset) {
        selectEl.dataset.gwEnhanced = 'true';
      }
      if (typeof selectEl.setAttribute === 'function') {
        selectEl.setAttribute('data-gw-enhanced', 'true');
      }
      if (wrapper.dataset) {
        wrapper.dataset.gwSelectShell = 'true';
      }
      if (wrapper && typeof wrapper.setAttribute === 'function') {
        wrapper.setAttribute('data-gw-select-shell', 'true');
      }
    }

    if (!selectEl._gwCustomState && canBuildCustomUi(selectEl, wrapper)) {
      buildCustomUi(selectEl, wrapper, opts);
    }

    sync(selectEl);
    return wrapper;
  }

  /**
   * 同步 select 状态至外层容器与自绘 UI（如 disabled/loading/value/options）
   * @param {HTMLSelectElement} selectEl
   */
  function sync(selectEl) {
    if (!selectEl || !selectEl.parentElement) return;
    const wrapper = selectEl.parentElement;
    if (!wrapper.classList.contains('gw-select-shell') && !wrapper.classList.contains('select-shell')) return;

    if (selectEl.disabled) {
      wrapper.classList.add('is-disabled');
    } else {
      wrapper.classList.remove('is-disabled');
    }

    // 若 options 首项提示加载中，设置 loading 视觉提示
    if (selectEl.options && selectEl.options.length === 1 && /读取中|加载中|等待/.test(selectEl.options[0].text)) {
      wrapper.classList.add('is-loading');
    } else {
      wrapper.classList.remove('is-loading');
    }

    if (selectEl._gwCustomState) {
      syncCustomUi(selectEl._gwCustomState, false);
    }
  }

  function cleanupDetachedStates(doc) {
    if (!doc || typeof doc.querySelectorAll !== 'function') return;
    // openStates 中已脱离文档的组件立即关闭并清理挂载在 body 下的菜单
    Array.from(openStates).forEach(state => {
      if (!state.select.isConnected || !state.trigger.isConnected) {
        closeMenu(state.select, { restoreFocus: false });
      }
    });
  }

  /**
   * 批量增强指定根节点下的全部原生 select 元素（默认全量增强，支持 data-gw-no-enhance 显式豁免）
   * @param {HTMLElement|Document} [root]
   */
  function enhanceAll(root) {
    const container = root || (typeof document !== 'undefined' ? document : null);
    if (!container || typeof container.querySelectorAll !== 'function') return;

    const targets = [];
    if (String(container.tagName || '').toUpperCase() === 'SELECT') targets.push(container);
    container.querySelectorAll('select').forEach(el => targets.push(el));

    for (let i = 0; i < targets.length; i++) {
      enhance(targets[i]);
    }
  }

  function startGlobalObserver(doc) {
    if (!doc || typeof global.MutationObserver !== 'function') return;
    const root = doc.documentElement || doc;
    if (!root || (docObserverRoots && docObserverRoots.has(root))) return;

    let scheduled = false;
    const dirtySelects = new Set();

    function flush() {
      scheduled = false;
      if (!root.isConnected && root !== doc) return;
      // 1. 增强新插入的 select；2. 同步 options/label 变化的既有 select；3. 清理已移除组件菜单
      enhanceAll(doc);
      dirtySelects.forEach(sel => {
        if (sel.isConnected) sync(sel);
        else if (sel._gwCustomState) {
          closeMenu(sel, { restoreFocus: false });
          if (sel._gwCustomState.menu && sel._gwCustomState.menu.parentNode) {
            sel._gwCustomState.menu.parentNode.removeChild(sel._gwCustomState.menu);
          }
          sel._gwCustomState = null;
        }
      });
      dirtySelects.clear();
      cleanupDetachedStates(doc);
    }

    function schedule() {
      if (scheduled) return;
      scheduled = true;
      if (typeof global.queueMicrotask === 'function') global.queueMicrotask(flush);
      else global.Promise.resolve().then(flush);
    }

    const observer = new global.MutationObserver(function (mutations) {
      let relevant = false;
      for (let i = 0; i < mutations.length; i++) {
        const m = mutations[i];
        const target = m.target;
        if (target && target.nodeType === 1 && typeof target.closest === 'function' &&
            target.closest('.gw-select-menu, .gw-select-trigger')) {
          continue;
        }
        if (m.type === 'characterData') {
          const parent = target && target.parentElement;
          const sel = parent && typeof parent.closest === 'function' ? parent.closest('select') : null;
          if (sel) dirtySelects.add(sel);
          relevant = true;
          continue;
        }
        if (m.type === 'attributes') {
          if (target && target.nodeType === 1) {
            const tag = String(target.tagName || '').toUpperCase();
            if (tag === 'OPTION' || tag === 'OPTGROUP') {
              const sel = typeof target.closest === 'function' ? target.closest('select') : null;
              if (sel) dirtySelects.add(sel);
              relevant = true;
            } else if (tag === 'SELECT') {
              dirtySelects.add(target);
              relevant = true;
            }
          }
          continue;
        }
        if (m.type === 'childList') {
          // 菜单自身的重绘已在上面跳过
          relevant = true;
          if (m.target && m.target.nodeType === 1 && typeof m.target.closest === 'function') {
            const hostSel = m.target.closest('select');
            if (hostSel) dirtySelects.add(hostSel);
          }
          m.addedNodes.forEach(node => {
            if (node.nodeType === 1 && typeof node.querySelectorAll === 'function' &&
                !(node.classList && node.classList.contains('gw-select-menu'))) {
              node.querySelectorAll('select').forEach(sel => dirtySelects.add(sel));
            }
          });
        }
      }
      if (relevant) schedule();
    });

    observer.observe(root, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeFilter: ['disabled', 'label', 'value', 'selected']
    });
    if (docObserverRoots) docObserverRoots.add(root);
  }

  const GWNativeSelect = {
    enhance: enhance,
    enhanceAll: enhanceAll,
    sync: sync,
    closeMenu: closeMenu,
    closeAll: closeAllMenus
  };

  if (typeof global !== 'undefined') {
    global.GWNativeSelect = GWNativeSelect;
  }

  if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
    const boot = function () {
      enhanceAll(document);
      startGlobalObserver(document);
    };
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', boot, { once: true });
    } else {
      boot();
    }
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = GWNativeSelect;
  }
})(typeof window !== 'undefined' ? window : globalThis);
