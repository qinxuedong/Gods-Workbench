/**
 * QIN-681 (#869) 资产总览树：有子文件夹行只留 chevron、无子文件夹行只留短线
 *
 * 产品口径（2026-11-29 用户订正）：有子文件夹的行 -> 可展开箭头（收起 ›、展开 ˅）；
 * 无子文件夹的行 -> 短横线。冗余的是父行同时画了外部短横与卡内箭头，故标记互斥、二选一。
 *
 * 覆盖 AC1–AC6：标记互斥且父行箭头可识别、点标记只展开/收起、点名称只选中、
 * 无子文件夹不可展开、卡片内箭头列让给名称且计数完整、灰态仍保留可点标记。
 *
 * 分工（PR #873 r2 审核意见后）：本文件是**快速结构回归**（vm 假宿主 + 源码正则），
 * 只守住分支结构与文案，**不作为 AC 行为证据**；真实 DOM、计算样式与几何证据见
 * `tests/contracts/assets/test_qin_681_asset_overview_tree_browser.py`
 * （真实 Chrome 加载 assets.html，断言 querySelector / getComputedStyle / getBoundingClientRect）。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const ROOT = path.resolve(import.meta.dirname, '../..');
const readText = rel => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const pageHtml = readText('web/pages/assets.html');
const controllerSource = readText('web/js/controllers/assets-controller.js');

const ARROW_COLUMN_WIDTH = 26; // 票面：原箭头列约占名称轨道 26px（14px 槽 + 4px 右距 + 8px 间隙）

function createControllerSandbox() {
  const storage = new Map();
  const calls = { toggleExpand: [], activate: [], snapshots: 0 };

  function makeNode(tagName = 'div') {
    const el = {
      tagName: String(tagName).toUpperCase(),
      id: '',
      className: '',
      textContent: '',
      title: '',
      type: '',
      disabled: false,
      style: {},
      dataset: {},
      attributes: {},
      children: [],
      listeners: {},
      classList: {
        add(...cls) {
          const set = new Set(el.className.split(/\s+/).filter(Boolean));
          cls.forEach(c => set.add(c));
          el.className = Array.from(set).join(' ');
        },
        remove(...cls) {
          const set = new Set(el.className.split(/\s+/).filter(Boolean));
          cls.forEach(c => set.delete(c));
          el.className = Array.from(set).join(' ');
        },
        toggle(c, force) {
          const set = new Set(el.className.split(/\s+/).filter(Boolean));
          const has = set.has(c);
          const next = force === undefined ? !has : Boolean(force);
          if (next) set.add(c);
          else set.delete(c);
          el.className = Array.from(set).join(' ');
          return next;
        },
        contains(c) {
          return el.className.split(/\s+/).filter(Boolean).includes(c);
        },
      },
      setAttribute(k, v) { el.attributes[k] = String(v); },
      getAttribute(k) { return el.attributes[k] ?? null; },
      removeAttribute(k) { delete el.attributes[k]; },
      append(...nodes) {
        nodes.filter(Boolean).forEach(n => { n.parentNode = el; el.children.push(n); });
      },
      appendChild(node) {
        if (node) { node.parentNode = el; el.children.push(node); }
        return node;
      },
      replaceChildren(...nodes) {
        el.children = nodes.filter(Boolean).map(n => { n.parentNode = el; return n; });
      },
      insertBefore(node, ref) {
        if (node) node.parentNode = el;
        const idx = el.children.indexOf(ref);
        if (idx >= 0) el.children.splice(idx, 0, node);
        else el.children.push(node);
        return node;
      },
      remove() {
        if (el.parentNode && Array.isArray(el.parentNode.children)) {
          el.parentNode.children = el.parentNode.children.filter(c => c !== el);
        }
      },
      contains(target) {
        if (target === el) return true;
        return el.children.some(child => typeof child?.contains === 'function' && child.contains(target));
      },
      addEventListener(type, fn) {
        el.listeners[type] = el.listeners[type] || [];
        el.listeners[type].push(fn);
      },
      removeEventListener(type, fn) {
        if (!el.listeners[type]) return;
        el.listeners[type] = el.listeners[type].filter(f => f !== fn);
      },
      closest() { return null; },
      focus() {},
      querySelector(selector) {
        return el.querySelectorAll(selector)[0] || null;
      },
      querySelectorAll(selector) {
        const out = [];
        const walk = (node) => {
          for (const child of node.children || []) {
            if (!child || typeof child !== 'object') continue;
            if (matchesSelector(child, selector)) out.push(child);
            walk(child);
          }
        };
        walk(el);
        return out;
      },
      set innerHTML(html) {
        el._innerHTML = String(html || '');
      },
      get innerHTML() {
        return el._innerHTML || '';
      },
    };
    return el;
  }

  function matchesSelector(node, selector) {
    if (selector.startsWith('#')) {
      return node.id === selector.slice(1);
    }
    const attrMatch = selector.match(/^\[data-asset-tree-entry="([^"]+)"\]$/);
    if (attrMatch) {
      return node.dataset?.assetTreeEntry === attrMatch[1].replace(/\\(.)/g, '$1');
    }
    if (selector.startsWith('.')) {
      const classes = selector.slice(1).split(/,\s*\./);
      return classes.some(c => node.classList?.contains(c));
    }
    if (selector.includes('[')) {
      const m = selector.match(/^\[([^\]]+)\]$/);
      if (m) return Object.hasOwn(node.attributes || {}, m[1]);
    }
    return false;
  }

  const categoriesEl = makeNode('nav');
  categoriesEl.id = 'assetCategories';
  const bodyEl = makeNode('body');
  const frameEl = {
    dataset: {},
    src: '',
    contentWindow: {
      GWAssetOrganizeBridge: {
        canOrganize: () => true,
        canManageResourceFolders: () => true,
        toggleExpand: key => { calls.toggleExpand.push(key); },
      },
      GWAssetTreeBridge: {
        activate: key => { calls.activate.push(key); },
        snapshot: () => null,
      },
    },
    addEventListener() {},
    removeEventListener() {},
  };
  const docEl = {
    body: bodyEl,
    activeElement: null,
    createElement: tag => makeNode(tag),
    createDocumentFragment: () => makeNode('fragment'),
    getElementById(id) {
      if (id === 'assetCategories') return categoriesEl;
      if (id === 'assetVaultFrame') return frameEl;
      if (id === 'assetOrganizeMenu') return bodyEl.children.find(c => c.id === 'assetOrganizeMenu') || null;
      return null;
    },
    addEventListener() {},
    removeEventListener() {},
  };

  const windowObj = {
    innerWidth: 1280,
    innerHeight: 800,
    location: { origin: 'http://localhost:2077', search: '' },
    localStorage: {
      getItem: k => (storage.has(k) ? storage.get(k) : null),
      setItem: (k, v) => { storage.set(k, String(v)); },
      removeItem: k => { storage.delete(k); },
    },
    addEventListener() {},
    dispatchEvent: () => true,
    lucide: { createIcons() {} },
  };
  windowObj.window = windowObj;

  const context = {
    window: windowObj,
    location: windowObj.location,
    document: docEl,
    CSS: { escape: s => String(s) },
    CustomEvent: class CustomEvent {
      constructor(type, init = {}) {
        this.type = type;
        this.detail = init.detail;
      }
    },
    URL,
    URLSearchParams,
    setTimeout: () => 0,
    clearTimeout: () => {},
    console,
  };
  vm.createContext(context);
  vm.runInContext(controllerSource, context);

  return { windowObj, categoriesEl, calls };
}

function collectButtons(node, out = []) {
  if (!node || typeof node !== 'object') return out;
  if (node.tagName === 'BUTTON' && node.dataset?.assetTreeEntry) out.push(node);
  for (const child of node.children || []) collectButtons(child, out);
  return out;
}

function collectDescendants(node, out = []) {
  for (const child of node.children || []) {
    if (!child || typeof child !== 'object') continue;
    out.push(child);
    collectDescendants(child, out);
  }
  return out;
}

/** 由内向外模拟真实点击冒泡；stopPropagation() 之后不再向上触发。 */
function dispatchClick(target) {
  const event = {
    type: 'click',
    detail: 1,
    bubbles: true,
    stopped: false,
    defaultPrevented: false,
    stopPropagation() { event.stopped = true; },
    preventDefault() { event.defaultPrevented = true; },
  };
  let node = target;
  while (node) {
    for (const fn of node.listeners?.click || []) fn(event);
    if (event.stopped) break;
    node = node.parentNode;
  }
  return event;
}

function buttonByKey(categoriesEl, key) {
  return collectButtons(categoriesEl).find(b => b.dataset.assetTreeEntry === key) || null;
}

/** 只读解析外壳页里某条 CSS 规则的声明体。 */
function cssRuleBody(selectorRegex) {
  const match = pageHtml.match(selectorRegex);
  assert.ok(match, `外壳页应存在规则 ${selectorRegex}`);
  return match[1];
}

function declaration(body, prop) {
  const match = body.match(new RegExp(`(?:^|;)\\s*${prop}\\s*:\\s*([^;]+)`));
  assert.ok(match, `规则缺少声明 ${prop}`);
  return match[1].trim();
}

function px(value) {
  const match = String(value).match(/(-?\d+(?:\.\d+)?)px/);
  assert.ok(match, `无法解析像素值 ${value}`);
  return Number(match[1]);
}

const SNAPSHOT = {
  selected_key: 'mine:root:root_a',
  inbox_badge: 0,
  roots: [
    {
      id: 'root_a',
      name: '这是一个名字很长很长会被截断的素材盘A',
      count: 12,
      isRoot: true,
      expanded: true,
      hasChildren: true,
      children: [
        {
          key: 'mine:root:root_a::with_children',
          name: '有子文件夹的子目录',
          count: 3,
          isRoot: false,
          expanded: false,
          hasChildren: true,
          children: [],
        },
        {
          key: 'mine:root:root_a::leaf',
          name: '没有子文件夹的子目录',
          count: 4,
          isRoot: false,
          hasChildren: false,
          children: [],
        },
        {
          key: 'mine:root:root_a::hidden_parent',
          name: '灰态但有子文件夹',
          count: 2,
          isRoot: false,
          expanded: false,
          hasChildren: true,
          assets_hidden: true,
          children: [],
        },
        {
          key: 'mine:root:root_a::loading_leaf',
          name: '计数加载中',
          count: '',
          loading: true,
          isRoot: false,
          hasChildren: false,
          children: [],
        },
      ],
    },
    {
      id: 'root_collapsed',
      name: '收起的根',
      count: 1,
      isRoot: true,
      expanded: false,
      hasChildren: true,
      children: [],
    },
  ],
  boards: [],
};

function renderTree() {
  const sandbox = createControllerSandbox();
  sandbox.windowObj.GWAssetTreeHost.onTreeSnapshot(SNAPSHOT);
  return sandbox;
}

test('AC1: 有子文件夹的行是可展开箭头，无子文件夹的行是短线，两类标记互斥', () => {
  const { categoriesEl } = renderTree();
  const parentBtn = buttonByKey(categoriesEl, 'mine:root:root_a::with_children');
  const leafBtn = buttonByKey(categoriesEl, 'mine:root:root_a::leaf');
  assert.ok(parentBtn, '有子文件夹的行应渲染');
  assert.ok(leafBtn, '无子文件夹的行应渲染');

  // 父行：保留可点箭头，收起为 chevron-right（看着就是 >），展开为 chevron-down
  const toggle = parentBtn.querySelector('[data-asset-tree-toggle]');
  assert.ok(toggle, '有子文件夹的行须保留可点展开控件');
  assert.equal(toggle.classList.contains('asset-shell-twisty'), true, '展开控件沿用既有钩子类名');
  assert.match(toggle.innerHTML, /data-lucide="chevron-right"/, '收起态箭头是 > 形 chevron-right');
  assert.equal(parentBtn.classList.contains('has-tree-toggle'), true, '有子文件夹的行标记为可展开');

  const expandedRoot = buttonByKey(categoriesEl, 'mine:root:root_a');
  assert.match(expandedRoot.querySelector('[data-asset-tree-toggle]').innerHTML, /data-lucide="chevron-down"/, '已展开的行箭头朝下');
  const collapsedRoot = buttonByKey(categoriesEl, 'mine:root:root_collapsed');
  assert.match(collapsedRoot.querySelector('[data-asset-tree-toggle]').innerHTML, /data-lucide="chevron-right"/, '收起的根目录箭头 >');

  // 叶行：只有短线，既没有箭头图标，也没有展开控件
  assert.equal(leafBtn.classList.contains('has-tree-toggle'), false, '无子文件夹的行不做可展开标记');
  assert.equal(leafBtn.querySelector('[data-asset-tree-toggle]'), null, '无子文件夹的行不得有可点展开控件');
  const leafIcons = collectDescendants(leafBtn)
    .filter(node => /chevron|arrow-(right|down|left|up)/i.test(String(node.attributes?.['data-lucide'] || '')));
  assert.deepEqual(leafIcons, [], '无子文件夹的行不得出现箭头图标');

  // 互斥：父行不再叠加外部短线（由箭头独占标记槽），叶行的短线由 ::before 承担
  const suppress = cssRuleBody(/#assetVaultSidebar \.asset-shell-nav-button\.has-tree-toggle::before\s*\{([^}]*)\}/);
  assert.equal(declaration(suppress, 'content'), 'none !important', '父行不再同时画短线，避免箭头与短线并存');
  const guide = cssRuleBody(/#assetVaultSidebar \.asset-shell-nav-button::before\s*\{([^}]*)\}/);
  assert.equal(px(declaration(guide, 'width')), 6, '叶行短线仍是 6px');
  assert.equal(px(declaration(guide, 'height')), 1.5, '叶行短线仍是 1.5px 细线');
});

test('AC2: 点箭头只展开/收起且不改变选中，点名称/图标/计数仍只选中', () => {
  const { categoriesEl, calls } = renderTree();
  const parentBtn = buttonByKey(categoriesEl, 'mine:root:root_a::with_children');
  const toggle = parentBtn.querySelector('[data-asset-tree-toggle]');

  const classesBefore = parentBtn.className;
  dispatchClick(toggle);
  assert.deepEqual(calls.toggleExpand, ['mine:root:root_a::with_children'], '点箭头应触发该目录的展开/收起');
  assert.deepEqual(calls.activate, [], '点箭头不得选中该目录');
  assert.equal(parentBtn.className, classesBefore, '点箭头不得改变选中态 class');
  assert.equal(parentBtn.classList.contains('is-active'), false);

  // 名称、图标、计数自身不挂点击监听，真实浏览器中冒泡到按钮即为「只选中」
  const label = parentBtn.children.find(c => c.classList?.contains('asset-shell-nav-label'));
  const icon = parentBtn.children.find(c => c.attributes?.['data-lucide'] && String(c.attributes['data-lucide']) === 'folder');
  assert.ok(label, '行内应有名称节点');
  assert.equal(label.listeners?.click, undefined, '名称自身不挂点击监听，避免与展开分工冲突');
  assert.equal(icon?.listeners?.click, undefined, '图标自身不挂点击监听');

  dispatchClick(label);
  assert.deepEqual(calls.activate, ['mine:root:root_a::with_children'], '点名称只选中该目录');
  assert.deepEqual(calls.toggleExpand, ['mine:root:root_a::with_children'], '点名称不得切换展开');

  const count = parentBtn.children.find(c => c.classList?.contains('asset-shell-nav-count'));
  assert.ok(count, '行内应有计数节点');
  dispatchClick(count);
  assert.equal(calls.activate.length, 2, '点计数同样只选中');
  assert.equal(calls.toggleExpand.length, 1, '点计数不得切换展开');
});

test('AC3: 无子文件夹的行只显示短线、不能展开', () => {
  const { categoriesEl, calls } = renderTree();
  const leafBtn = buttonByKey(categoriesEl, 'mine:root:root_a::leaf');
  const loadingLeaf = buttonByKey(categoriesEl, 'mine:root:root_a::loading_leaf');
  assert.equal(leafBtn.querySelector('[data-asset-tree-toggle]'), null, '叶行没有展开控件');
  assert.equal(loadingLeaf.querySelector('[data-asset-tree-toggle]'), null, '计数加载中的叶行同样没有展开控件');

  dispatchClick(leafBtn);
  assert.deepEqual(calls.toggleExpand, [], '叶行不产生展开动作');
  assert.deepEqual(calls.activate, ['mine:root:root_a::leaf'], '叶行仍可被选中');
});

test('AC4: 卡片内箭头列让给名称，箭头热区明显小于原 26px 内槽且不压卡片', () => {
  const twisty = cssRuleBody(/#assetVaultSidebar \.asset-shell-twisty\s*\{([^}]*)\}/);
  assert.match(declaration(twisty, 'position'), /absolute/, '标记脱离名称轨道，不占行内宽度');
  assert.ok(px(declaration(twisty, 'left')) < 0, '标记落在卡片左侧外部标记槽');
  const hitWidth = px(declaration(twisty, 'width'));
  const hitHeight = px(declaration(twisty, 'height'));
  assert.ok(hitWidth >= 12 && hitHeight >= 12, `热区须可点，实测 ${hitWidth}×${hitHeight}`);
  assert.ok(hitWidth < ARROW_COLUMN_WIDTH, `热区宽度 ${hitWidth}px 应明显小于原箭头列 ${ARROW_COLUMN_WIDTH}px`);
  const hitLeft = px(declaration(twisty, 'left'));
  assert.ok(hitLeft + hitWidth <= 0, `热区右缘 ${hitLeft + hitWidth}px 不得压住卡片本体`);

  const subTwisty = cssRuleBody(/#assetVaultSidebar \.asset-shell-nav-button-sub \.asset-shell-twisty\s*\{([^}]*)\}/);
  const subGuide = cssRuleBody(/#assetVaultSidebar \.asset-shell-nav-button-sub::before\s*\{([^}]*)\}/);
  const subArrowCenter = px(declaration(subTwisty, 'left')) + hitWidth / 2;
  const subGuideCenter = px(declaration(subGuide, 'left')) + px(declaration(subGuide, 'width')) / 2;
  assert.equal(subArrowCenter, subGuideCenter, '二级目录箭头与二级短线同一水平中线');

  // 计数/徽标不受影响：原有不收缩、可读规则保持
  assert.match(pageHtml, /#assetVaultSidebar \.asset-shell-nav-button :is\(\.asset-shell-nav-count, \.asset-shell-nav-badge, \.asset-shell-nav-offline\)\s*\{[\s\S]*?flex:\s*0 0 auto !important;/);

  const { categoriesEl } = renderTree();
  const rootBtn = buttonByKey(categoriesEl, 'mine:root:root_a');
  const rootCount = rootBtn.children.find(c => c.classList?.contains('asset-shell-nav-count'));
  assert.ok(rootCount, '长名称行的计数仍完整渲染');
  assert.equal(rootCount.textContent, '12');
});

test('AC5: 左栏收起不另画标记，标记样式不随主题分支', () => {
  // 树本身位于 .gw-side-bus-list（即 #assetCategories），收起时整段不渲染
  assert.match(pageHtml, /<nav class="gw-side-bus-list[^"]*" id="assetCategories"/);
  assert.match(pageHtml, /#assetVaultSidebar\.is-collapsed \.gw-side-bus-list[\s\S]*?display:\s*none !important;/);
  // 标记沿用固定金色，不引入随主题翻转的样式，避免 light / dark 两套几何不一致
  const markerBlocks = pageHtml.match(/#assetVaultSidebar \.asset-shell-(?:twisty|nav-button)[^{]*\{[^}]*\}/g) || [];
  assert.ok(markerBlocks.length >= 1, '应存在标记样式');
  assert.equal(/data-theme|theme-light/.test(markerBlocks.join('\n')), false, '标记不写主题分支，两主题同一几何');
});

test('AC6: 灰态且有子文件夹的行仍保留可点箭头，且不改隐藏/空文件夹合同', () => {
  const { categoriesEl, calls } = renderTree();
  const hiddenParent = buttonByKey(categoriesEl, 'mine:root:root_a::hidden_parent');
  assert.ok(hiddenParent, '灰态且有子文件夹的行应渲染');
  assert.equal(hiddenParent.dataset.assetsHidden, 'true', '该行仍如实标记素材已隐藏');
  const toggle = hiddenParent.querySelector('[data-asset-tree-toggle]');
  assert.ok(toggle, '灰态行仍保留可点展开控件');
  assert.match(toggle.innerHTML, /data-lucide="chevron-right"/, '灰态行的箭头字形照常渲染');
  dispatchClick(toggle);
  assert.deepEqual(calls.toggleExpand, ['mine:root:root_a::hidden_parent'], '灰态行箭头仍可展开');
  assert.deepEqual(calls.activate, [], '灰态行点箭头仍不选中');

  // 展开/收起只走既有 bridge，不写隐藏偏好、不改空文件夹过滤
  const shellNavSrc = controllerSource.slice(
    controllerSource.indexOf('function shellNavButton('),
    controllerSource.indexOf('function syncOverviewSelection('),
  );
  assert.match(shellNavSrc, /toggleExpand\(row\.key\)/);
  assert.doesNotMatch(shellNavSrc, /hideEmptyFolders|hidden_asset|assets_hidden\s*=|self_hidden\s*=/);
});
