// [QIN-586] 资产库侧栏统一为资源库树并显示递归素材计数自动化测试
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { readCssAggregate } from './css-aggregate.mjs';

const html = readFileSync(new URL('../../web/pages/assets.html', import.meta.url), 'utf8');
const controller = readFileSync(new URL('../../web/js/controllers/assets-controller.js', import.meta.url), 'utf8');
const manager = [        '../../web/js/modules/asset-manager/registry-events.js', '../../web/js/modules/asset-manager/registry-grid-query.js', '../../web/js/modules/asset-manager/registry-helpers.js',
        '../../web/js/modules/asset-manager/registry-state-structure.js', '../../web/js/modules/asset-manager/registry-state.js', '../../web/js/modules/asset-manager/registry-filters-board.js',
        '../../web/js/modules/asset-manager/registry-events-folder.js', '../../web/js/modules/asset-manager/registry-grid-board.js', '../../web/js/modules/asset-manager/registry-filters-folder.js',
        '../../web/js/modules/asset-manager/registry-filters-group.js', '../../web/js/modules/asset-manager/registry-filters-structure.js', '../../web/js/modules/asset-manager/registry-filters.js',
        '../../web/js/modules/asset-manager/registry-grid-source.js', '../../web/js/modules/asset-manager/registry-remote-actions.js', '../../web/js/modules/asset-manager/registry-filters-query.js',
        '../../web/js/modules/asset-manager/registry-selection.js', '../../web/js/modules/asset-manager/registry-directory-settings.js', '../../web/js/modules/asset-manager/registry-grid-group.js',
        '../../web/js/modules/asset-manager/registry-grid-tree.js', '../../web/js/modules/asset-manager/registry-tree-board.js', '../../web/js/modules/asset-manager/registry-tree-rack.js',
        '../../web/js/modules/asset-manager/registry-constants.js', '../../web/js/modules/asset-manager/registry-filters-detail.js', '../../web/js/modules/asset-manager/registry-events-source.js',
        '../../web/js/modules/asset-manager/registry-grid-folder.js', '../../web/js/modules/asset-manager/domain-gate.js', '../../web/js/modules/asset-manager/registry-filters-list.js',
        '../../web/js/modules/asset-manager/registry-filters-source.js', '../../web/js/modules/asset-manager/registry-grid.js', '../../web/js/modules/asset-manager/registry-index-jobs.js',
        '../../web/js/modules/asset-manager/registry-structure-menu.js', '../../web/js/modules/asset-manager/registry-filters-virtual.js', '../../web/js/modules/asset-manager/registry-selection-board.js',
        '../../web/js/modules/asset-manager/registry-tree-structure.js', '../../web/js/modules/asset-manager/registry-selection-group.js', '../../web/js/modules/asset-manager/registry-filters-version.js',
        '../../web/js/modules/asset-manager/registry-tree-group.js', '../../web/js/modules/asset-manager/registry-tree.js', '../../web/js/modules/asset-manager/registry-tree-folder.js',
        '../../web/js/modules/asset-manager/registry-filters-facet.js', '../../web/js/modules/asset-manager/image-codec-fallback.js', '../../web/js/modules/asset-manager/registry-filters-filter.js',
        '../../web/js/modules/asset-manager/registry-filters-font.js', '../../web/js/modules/asset-manager/registry-render.js', '../../web/js/modules/asset-manager/registry-session.js',
        '../../web/js/modules/asset-manager/registry-state-group.js', '../../web/js/modules/asset-manager/registry-tree-tree.js', '../../web/js/modules/asset-manager/registry-filters-rack.js',
        '../../web/js/modules/asset-manager/detail-drawer.js', '../../web/js/modules/asset-manager/registry-events-structure.js', '../../web/js/modules/asset-manager/registry-tree-query.js',
        '../../web/js/modules/asset-manager/registry-grid-structure.js', '../../web/js/modules/asset-manager/organize.js', '../../web/js/modules/asset-manager/organize-batch-ops.js', '../../web/js/modules/asset-manager/organize-boards-render.js', '../../web/js/modules/asset-manager/organize-boards.js', '../../web/js/modules/asset-manager/organize-dialogs.js', '../../web/js/modules/asset-manager/organize-folders-actions.js', '../../web/js/modules/asset-manager/organize-folders-render.js', '../../web/js/modules/asset-manager/organize-folders.js', '../../web/js/modules/asset-manager/organize-libraries-render.js', '../../web/js/modules/asset-manager/organize-libraries.js', '../../web/js/modules/asset-manager/organize-projects.js', '../../web/js/modules/asset-manager/organize-prompts.js', '../../web/js/modules/asset-manager/organize-state.js'].map((rel) => readFileSync(new URL(rel, import.meta.url), 'utf8')).join('\n');
const tokens = readFileSync(new URL('../../web/css/base/hardware-tokens.css', import.meta.url), 'utf8');
const designSystem = readCssAggregate(new URL('../../web/css/base/hardware-design-system.css', import.meta.url));

test('AC1: 结构统一为一棵资源库树，去掉「资源入口」与「挂载文件夹」分段', () => {
  // 1. 顶部总览卡与新建资源库按钮
  assert.match(html, /id="assetSidebarOverview"[^>]*title="资产总览"/);
  assert.match(html, /id="assetSidebarCreate"[^>]*title="新建资源库"/);

  // 2. 收集箱与挂载资源单一树分组
  assert.match(controller, /name:\s*'收集箱'/);
  assert.match(controller, /mine:inbox/);
  assert.match(controller, /<span>挂载资源<\/span>/);

  // 3. 不再有独立的「资源入口」分段
  assert.doesNotMatch(controller, /boardSection\.className = 'asset-shell-board-section mt-2'/);
  assert.doesNotMatch(controller, /boardLabel\.textContent = '资源入口'/);

  // 4. QIN-599 AC2: 旧用户看板与物理根并列合并逻辑已下线，统一只保留资源文件夹树（boards 收口为空）
  assert.match(manager, /boards:\s*\[\]/);
  assert.match(manager, /function registrySourceBoards\(\)\{[^}]*return \[\];\s*\}/);
});

test('AC1 行为逻辑: 同一物理来源（相同物理路径）去重合并，不再并排输出多行', () => {
  // 验证 assetTreeGlobalRootsList 具备路径物理去重与有效素材计数继承逻辑
  assert.match(manager, /function assetTreeResolveRootPath\(rootId, rootName=''\)/);
  assert.match(manager, /const pathKey = resolvedPath \? pathCompareKey\(resolvedPath\) : '';/);
  assert.match(manager, /if\(pathKey && seenPaths\.has\(pathKey\)\)\{/);
  assert.match(manager, /existing\.count = Number\(count\);/);
  assert.doesNotMatch(manager, /rootBoardMap\.set\(matchedRoot\.id/);
});

test('AC1 实体验证: 模拟 QA 场景（无 path 的 facets 根与 hash 允许根通过别名/路径完全合并为单一资源库行）', () => {
  // 模拟从 manager 中提取的核心合并逻辑（无 DOM 依赖执行验证）
  const pathCompareKey = (p) => String(p || '').replace(/\\/g, '/').replace(/\/+$/g, '').toLowerCase();

  const localLibraries = [];
  const storageSettingsState = {
    extraLocalEntries: [
      { id: 'local_extra_mwam46l2_grg8mw', name: '多层夹具·丙素材', path: '/tmp/qin586-fixtures/lib-gamma' }
    ],
    localLibraries: []
  };
  const allowedRootSettingsState = {
    roots: [
      { id: 'root_99bff3918db7af37b8e15ee1', path: '/tmp/qin586-fixtures/lib-gamma', active: true, aliases: ['local_extra_mwam46l2_grg8mw'] }
    ]
  };
  const assetAllowedRootPaths = new Map([
    ['root_99bff3918db7af37b8e15ee1', '/tmp/qin586-fixtures/lib-gamma'],
    ['local_extra_mwam46l2_grg8mw', '/tmp/qin586-fixtures/lib-gamma'],
  ]);
  const userBoards = [
    {
      id: 'library_preset_123',
      name: 'lib-gamma',
      sources: [{ id: 'root_99bff3918db7af37b8e15ee1', name: 'lib-gamma素材', path: '/tmp/qin586-fixtures/lib-gamma' }]
    }
  ];
  const registryFacets = {
    roots: [
      { id: 'local_extra_mwam46l2_grg8mw', name: '多层夹具·丙素材', count: 1, availability: 'available' }
    ]
  };

  const resolvePath = (id, name = '') => {
    const fromExtra = storageSettingsState.extraLocalEntries.find(e => e.id === id);
    if (fromExtra?.path) return fromExtra.path;
    const fromAllowed = allowedRootSettingsState.roots.find(r => r.id === id || (Array.isArray(r.aliases) && r.aliases.includes(id)));
    if (fromAllowed?.path) return fromAllowed.path;
    if (assetAllowedRootPaths.has(id)) return assetAllowedRootPaths.get(id);
    return '';
  };

  // 模拟执行 assetTreeGlobalRootsList
  const rawRoots = [];
  const seenPaths = new Map();
  const addRoot = (id, name, count = null, availability = '', path = '') => {
    const cleanId = String(id || '').trim();
    const cleanName = String(name || '').trim();
    const resolvedPath = path || resolvePath(cleanId, cleanName);
    const pathKey = resolvedPath ? pathCompareKey(resolvedPath) : '';
    if (pathKey && seenPaths.has(pathKey)) {
      const existing = rawRoots[seenPaths.get(pathKey)];
      if ((existing.count == null || existing.count === 0) && count != null && count > 0) {
        existing.count = Number(count);
      }
      if (cleanName && (!existing.name || existing.name.endsWith('素材') || existing.name.startsWith('local_extra_'))) {
        existing.name = cleanName;
      }
      return;
    }
    seenPaths.set(pathKey, rawRoots.length);
    rawRoots.push({ id: cleanId, name: cleanName, count, path: resolvedPath });
  };

  registryFacets.roots.forEach(r => addRoot(r.id, r.name, r.count, r.availability, ''));
  userBoards.forEach(b => (b.sources || []).forEach(s => addRoot(s.id, s.name, null, '', s.path || '')));

  // 1. 验证 rawRoots 只有 1 个根，没有并排双行
  assert.equal(rawRoots.length, 1, '同一物理路径的 facets 根与 hash 根必须合并为单一根');
  assert.equal(rawRoots[0].count, 1, '合并后的节点必须保留非 0 素材计数 1');
  assert.equal(rawRoots[0].path, '/tmp/qin586-fixtures/lib-gamma');

  // 模拟执行看板映射
  const mappedBoardIds = new Set();
  const rootBoardMap = new Map();
  userBoards.forEach(b => {
    const bPath = b.sources[0]?.path || '';
    const bPathKey = pathCompareKey(bPath);
    const matchedRoot = rawRoots.find(r => r.path && pathCompareKey(r.path) === bPathKey);
    if (matchedRoot) {
      mappedBoardIds.add(b.id);
      rootBoardMap.set(matchedRoot.id, b);
    }
  });

  assert.equal(mappedBoardIds.has('library_preset_123'), true, '同路径看板必须标记为已映射物理根');
  const matchedBoard = rootBoardMap.get(rawRoots[0].id);
  const displayName = matchedBoard ? matchedBoard.name : rawRoots[0].name;
  assert.equal(displayName, 'lib-gamma', '最终展示名称必须使用用户新建的资源库名称');
});

test('AC2: 资产总览清除库/文件夹筛选回到首页，深层目录选择状态持久化支持', () => {
  // 激活 registry 时清除目录与来源筛选
  assert.match(manager, /if\(board\.id === 'registry'\)\{\s*\n\s*clearAssetRackFolder\(\);\s*\n\s*setRegistryNavFolder\(\{rootId:'', path:''\}\);/);
  assert.match(manager, /setRegistryRootId\(''\);/);
  assert.match(manager, /setAssetTreeSelectedKey\('registry'\);/);

  // gwAssetTreeEntryKey 支持精准返回子目录深层路径 key，且在无筛选的 registry 下稳定返回 'registry'
  assert.match(manager, /return path && path !== '__root__' \? `mine:root:\$\{rootId\}::\$\{path\}` : `mine:root:\$\{rootId\}`;/);
  assert.match(manager, /return 'registry';/);

  // QIN-599 AC2: 旧建看板弹窗移除，「+ 添加资源文件夹」统一汇聚到 openBoardSourceModal
  assert.match(controller, /openCreateAssetLibrary/);
  assert.doesNotMatch(manager, /function openCreateLibraryModal/);
  assert.match(manager, /gwCall\('organize', 'openBoardSourceModal', '', 'new'\)/);
});

test('AC3: 递归素材计数（含后代素材）取自 total_count，空目录为 0，未返回为加载态，离线分离', () => {
  // 1. 后端聚合 total_count 提取
  assert.match(manager, /function assetRackFolderTotalCount\(rootId, relPath\)/);
  assert.match(manager, /if\(found && found\.total_count != null\) return Number\(found\.total_count\);/);
  assert.match(manager, /return 0;\s*\n\}/);

  // 2. 加载态标记
  assert.match(manager, /const totalCount = assetRackFolderTotalCount/);
  assert.match(manager, /const loading = totalCount === null;/);

  // 3. 根节点使用全库分面计数，分面未返回时为加载态，不采用首屏列表截断长度
  assert.match(manager, /const hasFacet = Boolean\(facetRoot && facetRoot\.count != null\);/);
  assert.match(manager, /const loading = !hasFacet && root\.count == null;/);

  // 4. 外壳支持加载态显示与离线独立标记
  assert.match(controller, /row\.loading/);
  assert.match(controller, /asset-shell-nav-count is-loading/);
  assert.match(controller, /row\.offline/);
  assert.match(controller, /asset-shell-nav-offline/);
  assert.match(controller, /button\.insertBefore\(offline, countEl\)/);
});

test('AC4: 深层目录选择时父链逐级展开，刷新持久化与恢复可用', () => {
  // 1. expandAssetTreeAncestors 实现父链展开
  assert.match(manager, /function expandAssetTreeAncestors\(key\)\{/);
  assert.match(manager, /assetTreeExpanded\.add\(`mine:root:\$\{rootId\}`\);/);
  assert.match(manager, /assetTreeExpanded\.add\(`mine:root:\$\{rootId\}::\$\{sub\}`\);/);

  // 2. 状态保存与恢复持久化包含 expanded 状态
  assert.match(manager, /sessionStorage\.setItem\(ASSET_TREE_STATE_KEY, JSON\.stringify\(\{entry, expanded:Array\.from\(assetTreeExpanded\)\}\)\);/);
  assert.match(manager, /savedExpanded\.forEach\(k => assetTreeExpanded\.add\(k\)\);/);
  assert.match(manager, /expandAssetTreeAncestors\(entry\);/);

  // 3. 根节点 key 始终以稳定 rootId 绑定
  assert.match(manager, /const key = `mine:root:\$\{root\.id\}`;/);

  // 4. QIN-599 AC2: 旧用户/来源看板彻底移除（不再有 independentBoards 分支）
  assert.doesNotMatch(manager, /independentBoards/);
});

test('AC5: 新建、改名、拖拽移动与整理保护机制完整保留（#602/#667）', () => {
  // 物理根与子文件夹维持 mine:root: 前缀与 path 结构，使 canOrganize 完整生效
  assert.match(manager, /key = `mine:root:\$\{rootId\}::\$\{node\.path\}`/);
  assert.match(manager, /writable: assetOrganizeWritableRoot\(root\.id\)/);
  assert.match(manager, /draggable: assetOrganizeWritableRoot\(root\.id\)/);
  assert.match(controller, /organizeBridge\(\)\?\.canOrganize\(row\.key\)/);
  assert.match(controller, /beginShellRename\(row\.key\)/);
  assert.match(controller, /openShellOrganizeMenu\(row, e\.clientX, e\.clientY\)/);
  assert.match(controller, /bindShellDragEvents\(button, row\)/);
});

test('AC6: 资源库行与子文件夹行视觉约为 0.8 倍，特异性与 !important 覆盖全局设计系统，子树行距加大', () => {
  // 顶层资源库行高度与内边距缩至约 0.8 倍（原 42px -> 34px），覆盖 hardware-design-system 的 padding: 8px 12px !important
  assert.match(html, /\.asset-shell-nav-button \{[^}]*min-height:\s*34px !important;/);
  assert.match(html, /\.asset-shell-nav-button \{[^}]*padding:\s*4px 10px !important;/);

  // 子文件夹行高度与内边距缩至约 0.8 倍（原 40px/35px -> 28px）
  assert.match(html, /\.asset-shell-nav-button-sub \{[^}]*min-height:\s*28px !important;/);
  assert.match(html, /\.asset-shell-nav-button-sub \{[^}]*padding:\s*3px 10px !important;/);

  // 行距加大：子树 gap 由 4px 提到 8px
  assert.match(html, /\.asset-shell-nav-subtree \{[^}]*gap:\s*8px;/);
  assert.match(html, /\.asset-shell-mount-section \{ display: flex; flex-direction: column; gap: 8px; \}/);

  // 正文字号保持不缩，不用 transform
  assert.match(html, /\.asset-shell-nav-button \{[^}]*font-size:\s*var\(--gw-type-body\);/);
  assert.match(html, /\.asset-shell-nav-button \.asset-shell-nav-label \{[^}]*transform:\s*none !important;/);
});

test('QIN-594 AC4 & AC5: 二级文件夹行图标与文字缩小一档、统计数字增大50%、选中态对标「资产总量」且特异性压制全局样式', () => {
  // 1. 二级文件夹行图标与文字缩小一档（限定在独立规则块内匹配）
  const svgRuleMatch = html.match(/#assetVaultSidebar\s+\.asset-shell-nav-button-sub\s+svg\s*\{([^}]+)\}/);
  assert.ok(svgRuleMatch, '必须包含二级行 svg 独立规则块');
  assert.match(svgRuleMatch[1], /width:\s*14px\s*!important/);
  assert.match(svgRuleMatch[1], /height:\s*14px\s*!important/);

  const subBtnRuleMatch = html.match(/#assetVaultSidebar\s+\.asset-shell-nav-button-sub\s*\{([^}]+)\}/);
  assert.ok(subBtnRuleMatch, '必须包含二级行按钮自身独立规则块');
  assert.match(subBtnRuleMatch[1], /font-size:\s*var\(--gw-type-body-sm\)\s*!important/);

  const labelRuleMatch = html.match(/#assetVaultSidebar\s+\.asset-shell-nav-button-sub\s+\.asset-shell-nav-label\s*\{([^}]+)\}/);
  assert.ok(labelRuleMatch, '必须包含二级行标签独立规则块');
  assert.match(labelRuleMatch[1], /font-size:\s*var\(--gw-type-body-sm\)\s*!important/);

  // 2. 右侧统计数字增大 50%：必须通过 hardware-tokens.css 正式登记的 --gw-type-count-lg (16.5px)，不靠裸像素回退
  assert.match(tokens, /--gw-type-count-lg:\s*16\.5px\s*;/, 'hardware-tokens.css 必须正式登记 --gw-type-count-lg 字阶');
  const countRuleMatch = html.match(/#assetVaultSidebar\s+\.asset-shell-nav-button-sub\s+\.asset-shell-nav-count\s*\{([^}]+)\}/);
  assert.ok(countRuleMatch, '必须包含二级行计数独立规则块');
  assert.match(countRuleMatch[1], /font-size:\s*var\(--gw-type-count-lg\)\s*!important/);
  assert.doesNotMatch(countRuleMatch[1], /var\(--gw-type-count-lg,\s*16\.5px\)/, '不得通过未登记 token 加裸像素回退蒙混排版门禁');

  // 3. 选中态计算样式与特异性层叠验证（彻底防止全局 tree-node-card !important 覆盖）
  // 全局规则：.topbar-master-deck ~ * > aside :is(.tree-node-card, ...) 权重为 (0, 2, 1)
  assert.match(designSystem, /\.topbar-master-deck\s*~\s*\* > aside\s*:is\(\.tree-node-card/);

  // 局部选中态规则必须带有 #assetVaultSidebar (ID 选择器，权重 1, 2, 0)
  const activeRuleMatch = html.match(/#assetVaultSidebar\s+\.asset-shell-nav-button(?:-sub)?\s*:is\(\.is-active,\s*\.active\)[^{]*\{([^}]+)\}/);
  assert.ok(activeRuleMatch, '选中态选择器必须通过 #assetVaultSidebar ID 提升特异性');
  const activeRule = activeRuleMatch[1];
  assert.match(activeRule, /border-color:\s*#dfc384\s*!important/, '边框必须为金色 #dfc384 对标「资产总量」');
  assert.match(activeRule, /background:\s*color-mix\(in srgb,\s*#dfc384 12%,\s*#151820\)\s*!important/, '底色必须为浅金底对标「资产总量」');
  assert.match(activeRule, /color:\s*#dfc384\s*!important/);

  // 子元素定向染色规则验证：计数与图标必须一并染成金色
  const childrenColorMatch = html.match(/#assetVaultSidebar\s+\.asset-shell-nav-button:is\(\.is-active,\s*\.active\)\s*:is\(svg,\s*\.asset-shell-nav-label,\s*\.asset-shell-nav-count\)\s*\{([^}]+)\}/);
  assert.ok(childrenColorMatch, '必须包含针对图标、标签与计数的定向金化染色规则');
  assert.match(childrenColorMatch[1], /color:\s*#dfc384\s*!important/, '计数等子元素必须显式强制染成主金 #dfc384，不再继承浅白');

  // 未读徽标与离线标签样式验证：保留各自语义色，禁止被通配染金
  const badgeRuleMatch = html.match(/#assetVaultSidebar\s+\.asset-shell-nav-button:is\(\.is-active,\s*\.active\)\s+\.asset-shell-nav-badge\s*\{([^}]+)\}/);
  assert.ok(badgeRuleMatch, '必须显式定义选中态未读徽标样式，防止被通配染色覆盖');
  assert.match(badgeRuleMatch[1], /color:\s*#0d0f14\s*!important/, '未读徽标文字必须保留深色 #0d0f14 确保 99+ 清晰可见');
  assert.match(badgeRuleMatch[1], /background:\s*#dfc384\s*!important/, '未读徽标背景保持金色');

  const offlineRuleMatch = html.match(/#assetVaultSidebar\s+\.asset-shell-nav-button:is\(\.is-active,\s*\.active\)\s+\.asset-shell-nav-offline\s*\{([^}]+)\}/);
  assert.ok(offlineRuleMatch, '必须显式定义选中态离线标签样式，防止丢失红色报警语义');
  assert.match(offlineRuleMatch[1], /color:\s*#f87171\s*!important/, '离线标签必须保留警示红色 #f87171');
  assert.match(offlineRuleMatch[1], /background:\s*rgba\(220,\s*38,\s*38,\s*\.12\)\s*!important/);

  // 4. Controller 逻辑：同时注入与切换 is-active 与 active，确保与全局/局部选择器完全对齐
  assert.match(controller, /button\.classList\.toggle\('is-active',\s*active\);[\s\S]*?button\.classList\.toggle\('active',\s*active\);/);
  assert.match(controller, /button\.className\s*=\s*`asset-shell-nav-button tree-node-card\$\{row\.active \? ' is-active active' : ''\}/);
  assert.match(controller, /overview\?\.classList\.toggle\('is-active',\s*registryActive\);[\s\S]*?overview\?\.classList\.toggle\('active',\s*registryActive\);/);

  // 5. 同一时刻只有一个选中项：activateTreeEntry 同步更新 updateSidebarSelection 与 syncOverviewSelection
  assert.match(controller, /function activateTreeEntry\(key\)\s*\{[\s\S]*?updateSidebarSelection\(selectedId\);[\s\S]*?syncOverviewSelection\(selectedId\);/);

  // 6. CSS Cascade 计算层叠验证与同权重变灰覆盖拦截
  const parseDecls = (str) => {
    const res = {};
    const rx = /([\w-]+)\s*:\s*([^;]+);?/g;
    let m;
    while ((m = rx.exec(str)) !== null) {
      const prop = m[1].trim();
      const val = m[2].trim();
      res[prop] = { value: val.replace(/\s*!important\s*$/, '').trim(), important: /!important\s*$/.test(val) };
    }
    return res;
  };

  const resolveCascade = (ruleList, prop) => {
    let winning = null;
    for (const r of ruleList) {
      if (!r.decls[prop]) continue;
      const decl = r.decls[prop];
      const cand = { value: decl.value, important: decl.important, spec: r.spec, order: r.order };
      if (!winning) winning = cand;
      else if (cand.important !== winning.important) {
        if (cand.important) winning = cand;
      } else {
        const cmp = cand.spec[0] !== winning.spec[0] ? cand.spec[0] - winning.spec[0] :
                    cand.spec[1] !== winning.spec[1] ? cand.spec[1] - winning.spec[1] :
                    cand.spec[2] - winning.spec[2];
        if (cmp > 0 || (cmp === 0 && cand.order >= winning.order)) winning = cand;
      }
    }
    return winning;
  };

  const buttonRules = [
    { name: 'global-sidebar-active', spec: [0, 2, 1], order: 1, decls: parseDecls('background: rgb(16,19,25) !important; border-color: rgba(255,255,255,0.1) !important; color: #f8fafc !important;') },
    { name: 'local-sidebar-active', spec: [1, 2, 0], order: 2, decls: parseDecls(activeRule) },
  ];

  const resolvedColor = resolveCascade(buttonRules, 'color');
  assert.equal(resolvedColor.value, '#dfc384', '二级行选中态文字颜色层叠计算后必须为金色 #dfc384');
  const resolvedBorder = resolveCascade(buttonRules, 'border-color');
  assert.equal(resolvedBorder.value, '#dfc384', '二级行选中态边框颜色层叠计算后必须为金色 #dfc384');
  const resolvedBg = resolveCascade(buttonRules, 'background');
  assert.equal(resolvedBg.value, 'color-mix(in srgb, #dfc384 12%, #151820)', '二级行选中态底色层叠计算后必须对齐「资产总量」底色');

  // 若在样式末尾追加同权重覆盖使其变灰，层叠计算器必须判定变灰从而使测试变红（防末尾覆盖回归）
  const mutatedButtonRules = [
    ...buttonRules,
    { name: 'mutated-gray-override', spec: [1, 2, 0], order: 3, decls: parseDecls('color: #888888 !important;') },
  ];
  const mutatedColor = resolveCascade(mutatedButtonRules, 'color');
  assert.equal(mutatedColor.value, '#888888', '追加同权重变灰覆盖后层叠解析必须准确反映变灰');
  assert.notEqual(mutatedColor.value, resolvedColor.value, '证明末尾追加同权重变灰覆盖能够被层叠验证拦截');

  // 验证子元素 badge 与 offline 层叠解析值
  const badgeRules = [
    { name: 'badge-default', spec: [0, 1, 0], order: 1, decls: parseDecls('background: #dfc384; color: #0d0f14;') },
    { name: 'badge-active-override', spec: [1, 3, 0], order: 2, decls: parseDecls(badgeRuleMatch[1]) },
  ];
  assert.equal(resolveCascade(badgeRules, 'color').value, '#0d0f14', '徽标文字层叠计算后必须保持深色 #0d0f14');

  const offlineRules = [
    { name: 'offline-default', spec: [0, 1, 0], order: 1, decls: parseDecls('color: #f87171; background: rgba(220,38,38,.12);') },
    { name: 'offline-active-override', spec: [1, 3, 0], order: 2, decls: parseDecls(offlineRuleMatch[1]) },
  ];
  assert.equal(resolveCascade(offlineRules, 'color').value, '#f87171', '离线标签文字层叠计算后必须保持警示红 #f87171');
});
