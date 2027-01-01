// MVP2-T8（issue #383）资产详情 provenance 链展示 node 测试：
// AC1 完整链按序渲染且节点经 mock 回调可导航；
// AC2 字段缺失显示「未知」、异常输入不抛未捕获异常；
// AC3 动态文本全部转义防 XSS、不产生可跳转 URL；
// AC4 纯原生实现，无框架/CDN/外部 URL 依赖。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import {
  PROVENANCE_UNKNOWN_TEXT,
  normalizeProvenance,
  provenanceNodes,
  renderProvenanceChain,
  isProvenanceNodeNavigable,
  setProvenanceNavigateHandler,
  getProvenanceNavigateHandler,
  handleProvenanceNodeClick,
} from '../../web/js/modules/asset-manager/provenance.js';

const repoRoot = process.cwd();
const read = relativePath => readFileSync(path.join(repoRoot, relativePath), 'utf8');

const fullItem = {
  asset_id: 'out-1',
  provenance: { version: 'v1', task_id: 't-1', shot_id: 's-1', reference_asset_ids: ['a-1', 'a-2'] },
};

// node:test 环境无 DOM，用最小 stub 模拟事件委托的 target.closest 链路。
function fakeEvent(kind, id) {
  const node = { getAttribute: name => (name === 'data-prov-kind' ? kind : id) };
  return { target: { closest: selector => (selector === '[data-prov-kind]' ? node : null) } };
}

test('AC1 完整链按序渲染五环（成片→版本→任务→镜头→参考素材）', () => {
  const html = renderProvenanceChain(fullItem);
  assert.ok(html.includes('来源链'), '应渲染来源链区块');
  let last = -1;
  for (const kind of ['asset', 'version', 'task', 'shot', 'reference']) {
    const idx = html.indexOf(`data-prov-kind="${kind}"`);
    assert.ok(idx > last, `节点 ${kind} 应按链序出现`);
    last = idx;
  }
  for (const id of ['out-1', 'v1', 't-1', 's-1', 'a-1', 'a-2']) {
    assert.ok(html.includes(id), `应展示节点 ID ${id}`);
  }
});

test('AC1 已知节点带 data-prov-id 可导航，未知节点不可导航', () => {
  const html = renderProvenanceChain(fullItem);
  assert.ok(html.includes('data-prov-kind="task" data-prov-id="t-1"'));
  const partial = renderProvenanceChain({ asset_id: 'out-1', provenance: { version: 'v1', reference_asset_ids: [] } });
  assert.ok(partial.includes('data-prov-kind="task"'), '未知环保留 kind 标记');
  assert.ok(!partial.includes('data-prov-kind="task" data-prov-id='), '未知节点不得携带可导航 id');
});

test('AC1 mock 回调：点击已知节点分发 (kind, id)', () => {
  const calls = [];
  setProvenanceNavigateHandler((kind, id) => calls.push([kind, id]));
  try {
    assert.equal(getProvenanceNavigateHandler() !== null, true);
    assert.equal(handleProvenanceNodeClick(fakeEvent('task', 't-1')), true);
    assert.equal(handleProvenanceNodeClick(fakeEvent('reference', 'a-2')), true);
    assert.deepEqual(calls, [['task', 't-1'], ['reference', 'a-2']]);
  } finally {
    setProvenanceNavigateHandler(null);
  }
});

test('AC1 未命中/未知节点/异常事件/未注册回调时不分发且不抛异常', () => {
  const calls = [];
  setProvenanceNavigateHandler((kind, id) => calls.push([kind, id]));
  try {
    assert.equal(handleProvenanceNodeClick({ target: { closest: () => null } }), false);
    assert.equal(handleProvenanceNodeClick(fakeEvent('shot', '')), false);
    assert.equal(handleProvenanceNodeClick({}), false);
    assert.equal(handleProvenanceNodeClick(null), false);
    assert.deepEqual(calls, []);
  } finally {
    setProvenanceNavigateHandler(null);
  }
  assert.equal(getProvenanceNavigateHandler(), null);
  assert.equal(handleProvenanceNodeClick(fakeEvent('task', 't-1')), false);
  assert.deepEqual(calls, []);
});

test('AC2 缺失字段各环显示「未知」且不计入可导航节点', () => {
  const html = renderProvenanceChain({ asset_id: 'out-1', provenance: { version: 'v1', reference_asset_ids: [] } });
  assert.equal((html.match(/prov-node-unknown/g) || []).length, 3, '任务/镜头/参考素材三环未知');
  for (const label of ['任务', '镜头', '参考素材']) {
    assert.ok(html.includes(`${label}：${PROVENANCE_UNKNOWN_TEXT}`), `${label} 环应显示未知`);
  }
  assert.ok(html.includes('成片：out-1'));
  assert.ok(html.includes('版本：v1'));
});

test('AC2 异常输入不抛异常：链缺失或非法时返回空串', () => {
  for (const bad of [null, undefined, {}, { asset_id: 'x' }, { asset_id: 'x', provenance: null }, { asset_id: 'x', provenance: '链' }, { asset_id: 'x', provenance: [] }, { asset_id: 'x', provenance: 42 }]) {
    assert.equal(renderProvenanceChain(bad), '');
  }
  assert.equal(normalizeProvenance(null), null);
  assert.deepEqual(provenanceNodes(undefined), []);
});

test('AC2 宽松容错：数值标量转文本、参考素材只保留非空字符串', () => {
  const nodes = provenanceNodes({
    asset_id: 'out-1',
    provenance: { version: 'v1', task_id: 123, shot_id: '  s-9  ', reference_asset_ids: ['a-1', '', '   ', 42, null] },
  });
  assert.equal(nodes.find(n => n.kind === 'task').id, '123');
  assert.equal(nodes.find(n => n.kind === 'shot').id, 's-9');
  assert.deepEqual(nodes.filter(n => n.kind === 'reference').map(n => n.id), ['a-1']);
});

test('AC2 version 兼容 QIN-440 契约字段 artifact_version_id', () => {
  const nodes = provenanceNodes({
    asset_id: 'out-1',
    provenance: { artifact_version_id: 'ver-9', task_id: 't-1', shot_id: 's-1', reference_asset_ids: ['a-1'] },
  });
  assert.equal(nodes.find(n => n.kind === 'version').id, 'ver-9');
  const nodesWithBoth = provenanceNodes({
    asset_id: 'out-1',
    provenance: { version: 'v2', artifact_version_id: 'ver-9', task_id: 't-1', shot_id: 's-1', reference_asset_ids: [] },
  });
  assert.equal(nodesWithBoth.find(n => n.kind === 'version').id, 'v2');
});

test('AC3 动态文本全部转义：无原始 script/img 注入', () => {
  const html = renderProvenanceChain({
    asset_id: 'out-1',
    provenance: { version: 'v1', task_id: '<script>alert(1)</script>', shot_id: '"><img src=x onerror=alert(2)>', reference_asset_ids: ['a-1'] },
  });
  assert.ok(!html.includes('<script'), '不得出现原始 <script');
  assert.ok(html.includes('&lt;script&gt;'), 'script 标签应被转义为纯文本');
  assert.ok(!html.includes('<img'), '不得出现原始 <img');
  assert.ok(html.includes('&lt;img'), 'img 标签应被转义为纯文本');
});

test('AC3 不产生任何可跳转链接：无 href，伪协议仅纯文本展示', () => {
  const html = renderProvenanceChain({
    asset_id: 'out-1',
    provenance: { version: 'v1', task_id: 't-1', shot_id: 's-1', reference_asset_ids: ['javascript:alert(3)'] },
  });
  assert.ok(!/href=/i.test(html), '来源链不得输出 href 属性');
  assert.ok(html.includes('javascript:alert(3)'), '伪协议 ID 仅作为纯文本展示');
  const node = { getAttribute: name => (name === 'data-prov-kind' ? 'reference' : 'javascript:alert(3)') };
  const calls = [];
  setProvenanceNavigateHandler((kind, id) => calls.push([kind, id]));
  try {
    assert.equal(handleProvenanceNodeClick({ target: { closest: () => node } }), true);
    assert.deepEqual(calls, [['reference', 'javascript:alert(3)']], '点击只分发文本，不执行 URL');
  } finally {
    setProvenanceNavigateHandler(null);
  }
});

test('AC4 模块与挂载均为纯原生：无框架/CDN/外部 URL', () => {
  // 许可证头注释中的 apache.org 链接不属于运行时资源，剥除后再断言。
  const stripLicenseHeader = source => source.replace(/^\/\*[\s\S]*?\*\//, '');
  const provenanceSource = stripLicenseHeader(read('web/js/modules/asset-manager/provenance.js'));
  assert.ok(!/https?:\/\//.test(provenanceSource), 'provenance 模块不得包含外部 URL');
  assert.ok(!/\brequire\s*\(/.test(provenanceSource), '不得使用 CommonJS');
  const managerSource = [
    '../../web/js/modules/asset-manager.js',
    '../../web/js/modules/asset-manager/preview.js',
    '../../web/js/modules/asset-manager/preview-audio.js',
    '../../web/js/modules/asset-manager/preview-batch-jobs.js',
    '../../web/js/modules/asset-manager/preview-comfy.js',
    '../../web/js/modules/asset-manager/preview-document-render.js',
    '../../web/js/modules/asset-manager/preview-document.js',
    '../../web/js/modules/asset-manager/preview-events-actions.js',
    '../../web/js/modules/asset-manager/preview-events-render.js',
    '../../web/js/modules/asset-manager/preview-events.js',
    '../../web/js/modules/asset-manager/preview-image-editor-render.js',
    '../../web/js/modules/asset-manager/preview-image-editor.js',
    '../../web/js/modules/asset-manager/preview-image.js',
    '../../web/js/modules/asset-manager/preview-inspector-actions.js',
    '../../web/js/modules/asset-manager/preview-inspector-controls.js',
    '../../web/js/modules/asset-manager/preview-inspector-render.js',
    '../../web/js/modules/asset-manager/preview-inspector.js',
    '../../web/js/modules/asset-manager/preview-lightbox.js',
    '../../web/js/modules/asset-manager/preview-state.js',
    '../../web/js/modules/asset-manager/preview-video-actions.js',
    '../../web/js/modules/asset-manager/preview-video-render.js',
    '../../web/js/modules/asset-manager/preview-video-storyboard-render.js',
    '../../web/js/modules/asset-manager/preview-video-storyboard.js',
    '../../web/js/modules/asset-manager/preview-video.js',
    '../../web/js/modules/asset-manager/detail-drawer.js',
    '../../web/js/modules/asset-manager/domain-gate.js',
    '../../web/js/modules/asset-manager/image-codec-fallback.js',
    '../../web/js/modules/asset-manager/registry-constants.js',
    '../../web/js/modules/asset-manager/registry-directory-settings.js',
    '../../web/js/modules/asset-manager/registry-events-board.js',
    '../../web/js/modules/asset-manager/registry-events-click.js',
    '../../web/js/modules/asset-manager/registry-events-folder.js',
    '../../web/js/modules/asset-manager/registry-events-group.js',
    '../../web/js/modules/asset-manager/registry-events-preview.js',
    '../../web/js/modules/asset-manager/registry-events-query.js',
    '../../web/js/modules/asset-manager/registry-events-selection.js',
    '../../web/js/modules/asset-manager/registry-events-source.js',
    '../../web/js/modules/asset-manager/registry-events-structure.js',
    '../../web/js/modules/asset-manager/registry-events-tag.js',
    '../../web/js/modules/asset-manager/registry-events-tree.js',
    '../../web/js/modules/asset-manager/registry-events.js',
    '../../web/js/modules/asset-manager/registry-filters-board.js',
    '../../web/js/modules/asset-manager/registry-filters-detail.js',
    '../../web/js/modules/asset-manager/registry-filters-facet.js',
    '../../web/js/modules/asset-manager/registry-filters-filter.js',
    '../../web/js/modules/asset-manager/registry-filters-folder.js',
    '../../web/js/modules/asset-manager/registry-filters-font.js',
    '../../web/js/modules/asset-manager/registry-filters-group.js',
    '../../web/js/modules/asset-manager/registry-filters-list.js',
    '../../web/js/modules/asset-manager/registry-filters-preview.js',
    '../../web/js/modules/asset-manager/registry-filters-query.js',
    '../../web/js/modules/asset-manager/registry-filters-rack.js',
    '../../web/js/modules/asset-manager/registry-filters-source.js',
    '../../web/js/modules/asset-manager/registry-filters-structure.js',
    '../../web/js/modules/asset-manager/registry-filters-tree.js',
    '../../web/js/modules/asset-manager/registry-filters-version.js',
    '../../web/js/modules/asset-manager/registry-filters-virtual.js',
    '../../web/js/modules/asset-manager/registry-filters.js',
    '../../web/js/modules/asset-manager/registry-grid-board.js',
    '../../web/js/modules/asset-manager/registry-grid-folder.js',
    '../../web/js/modules/asset-manager/registry-grid-group.js',
    '../../web/js/modules/asset-manager/registry-grid-query.js',
    '../../web/js/modules/asset-manager/registry-grid-source.js',
    '../../web/js/modules/asset-manager/registry-grid-structure.js',
    '../../web/js/modules/asset-manager/registry-grid-tree.js',
    '../../web/js/modules/asset-manager/registry-grid.js',
    '../../web/js/modules/asset-manager/registry-helpers.js',
    '../../web/js/modules/asset-manager/registry-index-jobs.js',
    '../../web/js/modules/asset-manager/registry-remote-actions.js',
    '../../web/js/modules/asset-manager/registry-render.js',
    '../../web/js/modules/asset-manager/registry-selection-board.js',
    '../../web/js/modules/asset-manager/registry-selection-group.js',
    '../../web/js/modules/asset-manager/registry-selection.js',
    '../../web/js/modules/asset-manager/registry-session.js',
    '../../web/js/modules/asset-manager/registry-state-group.js',
    '../../web/js/modules/asset-manager/registry-state-structure.js',
    '../../web/js/modules/asset-manager/registry-state.js',
    '../../web/js/modules/asset-manager/registry-structure-menu.js',
    '../../web/js/modules/asset-manager/registry-tree-board.js',
    '../../web/js/modules/asset-manager/registry-tree-folder.js',
    '../../web/js/modules/asset-manager/registry-tree-group.js',
    '../../web/js/modules/asset-manager/registry-tree-query.js',
    '../../web/js/modules/asset-manager/registry-tree-rack.js',
    '../../web/js/modules/asset-manager/registry-tree-structure.js',
    '../../web/js/modules/asset-manager/registry-tree-tree.js',
    '../../web/js/modules/asset-manager/registry-tree.js',
].map((rel) => readFileSync(new URL(rel, import.meta.url), 'utf8')).join('\n');
  // 静态 import 独立成行；动态 import 单独匹配，均须为仓库内相对模块。
  const imports = [
    ...[...managerSource.matchAll(/^\s*import\s[^'"]*['"]([^'"]+)['"];?\s*$/gm)].map(m => m[1]),
    ...[...managerSource.matchAll(/\bimport\s*\(\s*['"]([^'"]+)['"]/g)].map(m => m[1]),
  ];
  assert.ok(imports.length > 0, '应能解析 import 清单');
  for (const specifier of imports) {
    assert.ok(specifier.startsWith('.'), `import 必须为仓库内相对模块: ${specifier}`);
  }
});

test('挂载接线：统一资产详情渲染来源链，事件委托接入导航分发', () => {
  const managerSource = [
    '../../web/js/modules/asset-manager.js',
    '../../web/js/modules/asset-manager/preview.js',
    '../../web/js/modules/asset-manager/preview-audio.js',
    '../../web/js/modules/asset-manager/preview-batch-jobs.js',
    '../../web/js/modules/asset-manager/preview-comfy.js',
    '../../web/js/modules/asset-manager/preview-document-render.js',
    '../../web/js/modules/asset-manager/preview-document.js',
    '../../web/js/modules/asset-manager/preview-events-actions.js',
    '../../web/js/modules/asset-manager/preview-events-render.js',
    '../../web/js/modules/asset-manager/preview-events.js',
    '../../web/js/modules/asset-manager/preview-image-editor-render.js',
    '../../web/js/modules/asset-manager/preview-image-editor.js',
    '../../web/js/modules/asset-manager/preview-image.js',
    '../../web/js/modules/asset-manager/preview-inspector-actions.js',
    '../../web/js/modules/asset-manager/preview-inspector-controls.js',
    '../../web/js/modules/asset-manager/preview-inspector-render.js',
    '../../web/js/modules/asset-manager/preview-inspector.js',
    '../../web/js/modules/asset-manager/preview-lightbox.js',
    '../../web/js/modules/asset-manager/preview-state.js',
    '../../web/js/modules/asset-manager/preview-video-actions.js',
    '../../web/js/modules/asset-manager/preview-video-render.js',
    '../../web/js/modules/asset-manager/preview-video-storyboard-render.js',
    '../../web/js/modules/asset-manager/preview-video-storyboard.js',
    '../../web/js/modules/asset-manager/preview-video.js',
    '../../web/js/modules/asset-manager/detail-drawer.js',
    '../../web/js/modules/asset-manager/domain-gate.js',
    '../../web/js/modules/asset-manager/image-codec-fallback.js',
    '../../web/js/modules/asset-manager/registry-constants.js',
    '../../web/js/modules/asset-manager/registry-directory-settings.js',
    '../../web/js/modules/asset-manager/registry-events-board.js',
    '../../web/js/modules/asset-manager/registry-events-click.js',
    '../../web/js/modules/asset-manager/registry-events-folder.js',
    '../../web/js/modules/asset-manager/registry-events-group.js',
    '../../web/js/modules/asset-manager/registry-events-preview.js',
    '../../web/js/modules/asset-manager/registry-events-query.js',
    '../../web/js/modules/asset-manager/registry-events-selection.js',
    '../../web/js/modules/asset-manager/registry-events-source.js',
    '../../web/js/modules/asset-manager/registry-events-structure.js',
    '../../web/js/modules/asset-manager/registry-events-tag.js',
    '../../web/js/modules/asset-manager/registry-events-tree.js',
    '../../web/js/modules/asset-manager/registry-events.js',
    '../../web/js/modules/asset-manager/registry-filters-board.js',
    '../../web/js/modules/asset-manager/registry-filters-detail.js',
    '../../web/js/modules/asset-manager/registry-filters-facet.js',
    '../../web/js/modules/asset-manager/registry-filters-filter.js',
    '../../web/js/modules/asset-manager/registry-filters-folder.js',
    '../../web/js/modules/asset-manager/registry-filters-font.js',
    '../../web/js/modules/asset-manager/registry-filters-group.js',
    '../../web/js/modules/asset-manager/registry-filters-list.js',
    '../../web/js/modules/asset-manager/registry-filters-preview.js',
    '../../web/js/modules/asset-manager/registry-filters-query.js',
    '../../web/js/modules/asset-manager/registry-filters-rack.js',
    '../../web/js/modules/asset-manager/registry-filters-source.js',
    '../../web/js/modules/asset-manager/registry-filters-structure.js',
    '../../web/js/modules/asset-manager/registry-filters-tree.js',
    '../../web/js/modules/asset-manager/registry-filters-version.js',
    '../../web/js/modules/asset-manager/registry-filters-virtual.js',
    '../../web/js/modules/asset-manager/registry-filters.js',
    '../../web/js/modules/asset-manager/registry-grid-board.js',
    '../../web/js/modules/asset-manager/registry-grid-folder.js',
    '../../web/js/modules/asset-manager/registry-grid-group.js',
    '../../web/js/modules/asset-manager/registry-grid-query.js',
    '../../web/js/modules/asset-manager/registry-grid-source.js',
    '../../web/js/modules/asset-manager/registry-grid-structure.js',
    '../../web/js/modules/asset-manager/registry-grid-tree.js',
    '../../web/js/modules/asset-manager/registry-grid.js',
    '../../web/js/modules/asset-manager/registry-helpers.js',
    '../../web/js/modules/asset-manager/registry-index-jobs.js',
    '../../web/js/modules/asset-manager/registry-remote-actions.js',
    '../../web/js/modules/asset-manager/registry-render.js',
    '../../web/js/modules/asset-manager/registry-selection-board.js',
    '../../web/js/modules/asset-manager/registry-selection-group.js',
    '../../web/js/modules/asset-manager/registry-selection.js',
    '../../web/js/modules/asset-manager/registry-session.js',
    '../../web/js/modules/asset-manager/registry-state-group.js',
    '../../web/js/modules/asset-manager/registry-state-structure.js',
    '../../web/js/modules/asset-manager/registry-state.js',
    '../../web/js/modules/asset-manager/registry-structure-menu.js',
    '../../web/js/modules/asset-manager/registry-tree-board.js',
    '../../web/js/modules/asset-manager/registry-tree-folder.js',
    '../../web/js/modules/asset-manager/registry-tree-group.js',
    '../../web/js/modules/asset-manager/registry-tree-query.js',
    '../../web/js/modules/asset-manager/registry-tree-rack.js',
    '../../web/js/modules/asset-manager/registry-tree-structure.js',
    '../../web/js/modules/asset-manager/registry-tree-tree.js',
    '../../web/js/modules/asset-manager/registry-tree.js',
].map((rel) => readFileSync(new URL(rel, import.meta.url), 'utf8')).join('\n');
  assert.ok(managerSource.includes("from './provenance.js'"), '应导入 provenance 模块');
  const fnStart = managerSource.indexOf('function renderAssetDetail(item)');
  assert.ok(fnStart > 0, '应存在 renderAssetDetail');
  const fnEnd = (() => { const m = /\n\s*(?:export\s+)?function\s+[A-Za-z_$][\w$]*\s*\(/.exec(managerSource.slice(fnStart + 30)); return m ? fnStart + 30 + m.index : managerSource.length; })();
  const detailFn = managerSource.slice(fnStart, fnEnd);
  assert.ok(detailFn.includes('${renderProvenanceChain(item)}'), '资产详情应挂载来源链区块');
  assert.ok(managerSource.includes('if(handleProvenanceNodeClick(event)) return true;'), '点击委托应接入 provenance 分发');
});

test('AC2 后端契约 shot_ids 数组兼容（QIN-440 ProducedAssetProvenance）', () => {
  const realPayload = {
    asset_id: 'out-prod-1',
    provenance: {
      project_id: 'proj-1',
      task_id: 'task-9',
      artifact_version_id: 'ver-3',
      shot_ids: ['shot-01', '  shot-02  ', '', '   '],
      reference_asset_ids: ['ref-1'],
      produced_by: 'agent_pipeline',
    },
  };
  const norm = normalizeProvenance(realPayload);
  assert.deepEqual(norm.shotIds, ['shot-01', 'shot-02']);
  assert.equal(norm.shotId, 'shot-01');
  const html = renderProvenanceChain(realPayload);
  assert.ok(html.includes('镜头：shot-01'), '应渲染首个镜头');
  assert.ok(html.includes('镜头：shot-02'), '应渲染多个镜头');
  assert.ok(!html.includes(`镜头：${PROVENANCE_UNKNOWN_TEXT}`), '有 shot_ids 时不得退化为未知');

  const emptyShotsHtml = renderProvenanceChain({
    asset_id: 'out-prod-2',
    provenance: { artifact_version_id: 'ver-4', task_id: 'task-10', shot_ids: [], reference_asset_ids: [] },
  });
  assert.ok(emptyShotsHtml.includes(`镜头：${PROVENANCE_UNKNOWN_TEXT}`), '空 shot_ids 应显示镜头未知');
});

test('AC1 生产可导航类型约束：无目标路由节点渲染为不可点静态元素且不触发回调', () => {
  const calls = [];
  setProvenanceNavigateHandler((kind, id) => calls.push([kind, id]), {
    navigableKinds: ['asset', 'task', 'reference'],
  });
  try {
    assert.equal(isProvenanceNodeNavigable('asset'), true);
    assert.equal(isProvenanceNodeNavigable('task'), true);
    assert.equal(isProvenanceNodeNavigable('reference'), true);
    assert.equal(isProvenanceNodeNavigable('version'), false);
    assert.equal(isProvenanceNodeNavigable('shot'), false);

    const html = renderProvenanceChain(fullItem);
    assert.ok(html.includes('<button class="prov-node" type="button" data-prov-kind="asset" data-prov-id="out-1"'));
    assert.ok(html.includes('<button class="prov-node" type="button" data-prov-kind="task" data-prov-id="t-1"'));
    assert.ok(html.includes('<button class="prov-node" type="button" data-prov-kind="reference" data-prov-id="a-1"'));
    assert.ok(html.includes('<span class="prov-node prov-node-static" data-prov-kind="version" data-prov-static="1" aria-disabled="true"'));
    assert.ok(html.includes('<span class="prov-node prov-node-static" data-prov-kind="shot" data-prov-static="1" aria-disabled="true"'));
    assert.ok(!html.includes('data-prov-kind="version" data-prov-id='));
    assert.ok(!html.includes('data-prov-kind="shot" data-prov-id='));

    assert.equal(handleProvenanceNodeClick(fakeEvent('version', 'v1')), false);
    assert.equal(handleProvenanceNodeClick(fakeEvent('shot', 's-1')), false);
    assert.equal(handleProvenanceNodeClick(fakeEvent('reference', 'a-1')), true);
    assert.deepEqual(calls, [['reference', 'a-1']]);
  } finally {
    setProvenanceNavigateHandler(null);
  }
});

test('主路径详情栏、全屏查看器、生产回调与 provenance API 补查接线', () => {
  const managerSource = [
    'web/js/modules/asset-manager.js',
    'web/js/modules/asset-manager/detail-drawer.js',
    'web/js/modules/asset-manager/domain-gate.js',
    'web/js/modules/asset-manager/image-codec-fallback.js',
    'web/js/modules/asset-manager/registry-constants.js',
    'web/js/modules/asset-manager/registry-directory-settings.js',
    'web/js/modules/asset-manager/registry-events-board.js',
    'web/js/modules/asset-manager/registry-events-click.js',
    'web/js/modules/asset-manager/registry-events-folder.js',
    'web/js/modules/asset-manager/registry-events-group.js',
    'web/js/modules/asset-manager/registry-events-preview.js',
    'web/js/modules/asset-manager/registry-events-query.js',
    'web/js/modules/asset-manager/registry-events-selection.js',
    'web/js/modules/asset-manager/registry-events-source.js',
    'web/js/modules/asset-manager/registry-events-structure.js',
    'web/js/modules/asset-manager/registry-events-tag.js',
    'web/js/modules/asset-manager/registry-events-tree.js',
    'web/js/modules/asset-manager/registry-events.js',
    'web/js/modules/asset-manager/registry-filters-board.js',
    'web/js/modules/asset-manager/registry-filters-detail.js',
    'web/js/modules/asset-manager/registry-filters-facet.js',
    'web/js/modules/asset-manager/registry-filters-filter.js',
    'web/js/modules/asset-manager/registry-filters-folder.js',
    'web/js/modules/asset-manager/registry-filters-font.js',
    'web/js/modules/asset-manager/registry-filters-group.js',
    'web/js/modules/asset-manager/registry-filters-list.js',
    'web/js/modules/asset-manager/registry-filters-preview.js',
    'web/js/modules/asset-manager/registry-filters-query.js',
    'web/js/modules/asset-manager/registry-filters-rack.js',
    'web/js/modules/asset-manager/registry-filters-source.js',
    'web/js/modules/asset-manager/registry-filters-structure.js',
    'web/js/modules/asset-manager/registry-filters-tree.js',
    'web/js/modules/asset-manager/registry-filters-version.js',
    'web/js/modules/asset-manager/registry-filters-virtual.js',
    'web/js/modules/asset-manager/registry-filters.js',
    'web/js/modules/asset-manager/registry-grid-board.js',
    'web/js/modules/asset-manager/registry-grid-folder.js',
    'web/js/modules/asset-manager/registry-grid-group.js',
    'web/js/modules/asset-manager/registry-grid-query.js',
    'web/js/modules/asset-manager/registry-grid-source.js',
    'web/js/modules/asset-manager/registry-grid-structure.js',
    'web/js/modules/asset-manager/registry-grid-tree.js',
    'web/js/modules/asset-manager/registry-grid.js',
    'web/js/modules/asset-manager/registry-helpers.js',
    'web/js/modules/asset-manager/registry-index-jobs.js',
    'web/js/modules/asset-manager/registry-remote-actions.js',
    'web/js/modules/asset-manager/registry-render.js',
    'web/js/modules/asset-manager/registry-selection-board.js',
    'web/js/modules/asset-manager/registry-selection-group.js',
    'web/js/modules/asset-manager/registry-selection.js',
    'web/js/modules/asset-manager/registry-session.js',
    'web/js/modules/asset-manager/registry-state-group.js',
    'web/js/modules/asset-manager/registry-state-structure.js',
    'web/js/modules/asset-manager/registry-state.js',
    'web/js/modules/asset-manager/registry-structure-menu.js',
    'web/js/modules/asset-manager/registry-tree-board.js',
    'web/js/modules/asset-manager/registry-tree-folder.js',
    'web/js/modules/asset-manager/registry-tree-group.js',
    'web/js/modules/asset-manager/registry-tree-query.js',
    'web/js/modules/asset-manager/registry-tree-rack.js',
    'web/js/modules/asset-manager/registry-tree-structure.js',
    'web/js/modules/asset-manager/registry-tree-tree.js',
    'web/js/modules/asset-manager/registry-tree.js',
].map(p => read(p)).join('\n');
  const previewSource = [
    'web/js/modules/asset-manager/preview.js',
    'web/js/modules/asset-manager/preview-audio.js',
    'web/js/modules/asset-manager/preview-batch-jobs.js',
    'web/js/modules/asset-manager/preview-comfy.js',
    'web/js/modules/asset-manager/preview-document-render.js',
    'web/js/modules/asset-manager/preview-document.js',
    'web/js/modules/asset-manager/preview-events-actions.js',
    'web/js/modules/asset-manager/preview-events-render.js',
    'web/js/modules/asset-manager/preview-events.js',
    'web/js/modules/asset-manager/preview-image-editor-render.js',
    'web/js/modules/asset-manager/preview-image-editor.js',
    'web/js/modules/asset-manager/preview-image.js',
    'web/js/modules/asset-manager/preview-inspector-actions.js',
    'web/js/modules/asset-manager/preview-inspector-controls.js',
    'web/js/modules/asset-manager/preview-inspector-render.js',
    'web/js/modules/asset-manager/preview-inspector.js',
    'web/js/modules/asset-manager/preview-lightbox.js',
    'web/js/modules/asset-manager/preview-state.js',
    'web/js/modules/asset-manager/preview-video-actions.js',
    'web/js/modules/asset-manager/preview-video-render.js',
    'web/js/modules/asset-manager/preview-video-storyboard-render.js',
    'web/js/modules/asset-manager/preview-video-storyboard.js',
    'web/js/modules/asset-manager/preview-video.js',
    'web/js/modules/asset-manager/detail-drawer.js',
    'web/js/modules/asset-manager/domain-gate.js',
    'web/js/modules/asset-manager/image-codec-fallback.js',
    'web/js/modules/asset-manager/registry-constants.js',
    'web/js/modules/asset-manager/registry-directory-settings.js',
    'web/js/modules/asset-manager/registry-events-board.js',
    'web/js/modules/asset-manager/registry-events-click.js',
    'web/js/modules/asset-manager/registry-events-folder.js',
    'web/js/modules/asset-manager/registry-events-group.js',
    'web/js/modules/asset-manager/registry-events-preview.js',
    'web/js/modules/asset-manager/registry-events-query.js',
    'web/js/modules/asset-manager/registry-events-selection.js',
    'web/js/modules/asset-manager/registry-events-source.js',
    'web/js/modules/asset-manager/registry-events-structure.js',
    'web/js/modules/asset-manager/registry-events-tag.js',
    'web/js/modules/asset-manager/registry-events-tree.js',
    'web/js/modules/asset-manager/registry-events.js',
    'web/js/modules/asset-manager/registry-filters-board.js',
    'web/js/modules/asset-manager/registry-filters-detail.js',
    'web/js/modules/asset-manager/registry-filters-facet.js',
    'web/js/modules/asset-manager/registry-filters-filter.js',
    'web/js/modules/asset-manager/registry-filters-folder.js',
    'web/js/modules/asset-manager/registry-filters-font.js',
    'web/js/modules/asset-manager/registry-filters-group.js',
    'web/js/modules/asset-manager/registry-filters-list.js',
    'web/js/modules/asset-manager/registry-filters-preview.js',
    'web/js/modules/asset-manager/registry-filters-query.js',
    'web/js/modules/asset-manager/registry-filters-rack.js',
    'web/js/modules/asset-manager/registry-filters-source.js',
    'web/js/modules/asset-manager/registry-filters-structure.js',
    'web/js/modules/asset-manager/registry-filters-tree.js',
    'web/js/modules/asset-manager/registry-filters-version.js',
    'web/js/modules/asset-manager/registry-filters-virtual.js',
    'web/js/modules/asset-manager/registry-filters.js',
    'web/js/modules/asset-manager/registry-grid-board.js',
    'web/js/modules/asset-manager/registry-grid-folder.js',
    'web/js/modules/asset-manager/registry-grid-group.js',
    'web/js/modules/asset-manager/registry-grid-query.js',
    'web/js/modules/asset-manager/registry-grid-source.js',
    'web/js/modules/asset-manager/registry-grid-structure.js',
    'web/js/modules/asset-manager/registry-grid-tree.js',
    'web/js/modules/asset-manager/registry-grid.js',
    'web/js/modules/asset-manager/registry-helpers.js',
    'web/js/modules/asset-manager/registry-index-jobs.js',
    'web/js/modules/asset-manager/registry-remote-actions.js',
    'web/js/modules/asset-manager/registry-render.js',
    'web/js/modules/asset-manager/registry-selection-board.js',
    'web/js/modules/asset-manager/registry-selection-group.js',
    'web/js/modules/asset-manager/registry-selection.js',
    'web/js/modules/asset-manager/registry-session.js',
    'web/js/modules/asset-manager/registry-state-group.js',
    'web/js/modules/asset-manager/registry-state-structure.js',
    'web/js/modules/asset-manager/registry-state.js',
    'web/js/modules/asset-manager/registry-structure-menu.js',
    'web/js/modules/asset-manager/registry-tree-board.js',
    'web/js/modules/asset-manager/registry-tree-folder.js',
    'web/js/modules/asset-manager/registry-tree-group.js',
    'web/js/modules/asset-manager/registry-tree-query.js',
    'web/js/modules/asset-manager/registry-tree-rack.js',
    'web/js/modules/asset-manager/registry-tree-structure.js',
    'web/js/modules/asset-manager/registry-tree-tree.js',
    'web/js/modules/asset-manager/registry-tree.js',
].map((rel) => read(rel)).join('\n');
  const apiSource = read('web/js/modules/asset-manager/api.js');

  const regStart = managerSource.indexOf('function renderRegistryDetail()');
  assert.ok(regStart > 0, '应存在主路径 renderRegistryDetail');
  const regEnd = (() => { const m = /\n\s*(?:export\s+)?function\s+[A-Za-z_$][\w$]*\s*\(/.exec(managerSource.slice(regStart + 30)); return m ? regStart + 30 + m.index : managerSource.length; })();
  const regBody = managerSource.slice(regStart, regEnd);
  assert.ok(regBody.includes('${renderProvenanceChain(item)}'), '主路径资产详情栏应挂载 renderProvenanceChain(item)');

  assert.ok(
    managerSource.includes("setProvenanceNavigateHandler(navigateProvenanceNode, {navigableKinds:['asset', 'task', 'reference']})"),
    '生产初始化应注册 provenance 跳转回调并标注无目标路由节点不可点',
  );

  const modelStart = previewSource.indexOf('function renderDetailModelInspector(');
  const contentStart = previewSource.indexOf('function renderDetailViewerInspectorContent(');
  const headerStart = previewSource.indexOf('function renderDetailInspectorHeader(');
  assert.ok(modelStart > 0 && contentStart > modelStart && headerStart > contentStart);
  assert.ok(
    previewSource.slice(modelStart, contentStart).includes('${renderProvenanceChain(item)}'),
    '全屏模型详情查看器应挂载 renderProvenanceChain(item)',
  );
  assert.ok(
    previewSource.slice(contentStart, headerStart).includes('${renderProvenanceChain(item)}'),
    '全屏常规详情查看器应挂载 renderProvenanceChain(item)',
  );
  assert.ok(previewSource.includes('if(handleProvenanceNodeClick(event)) return true;'), '全屏查看器点击委托应接入 provenance 跳转');
  assert.ok(apiSource.includes('/api/asset-registry/assets/${encodeURIComponent(assetId)}/provenance'), 'api.js 应提供 provenance 反查接口');
  assert.ok(previewSource.includes('hydrateRegistryAssetProvenance('), 'preview.js 应在详情缺失 provenance 时补查来源链');

  // QA 阻断 1 回归：全屏查看器点击 reference 节点切换关联资产时，必须同步 mediaCanvasItems 与活动检查器项
  const relatedStart = previewSource.indexOf('async function openRegistryRelatedAsset(');
  const relatedEnd = previewSource.indexOf('async function openRegistryAssetInBoard(', relatedStart);
  assert.ok(relatedStart > 0 && relatedEnd > relatedStart);
  assert.ok(
    previewSource.slice(relatedStart, relatedEnd).includes('syncRelatedAssetIntoDetailViewer(item)'),
    'openRegistryRelatedAsset 应调用 syncRelatedAssetIntoDetailViewer 同步参考画布与检查器',
  );
  const syncStart = previewSource.indexOf('function syncRelatedAssetIntoDetailViewer(');
  const syncEnd = previewSource.indexOf('async function hydrateRegistryAssetProvenance(', syncStart);
  assert.ok(syncStart > 0 && syncEnd > syncStart);
  const syncBody = previewSource.slice(syncStart, syncEnd);
  assert.ok(syncBody.includes('detailViewerState.mediaCanvasItems ='), '切换关联资产应更新 mediaCanvasItems');
  assert.ok(syncBody.includes('detailViewerState.mediaCanvasActiveId ='), '切换关联资产应更新 mediaCanvasActiveId');
  assert.ok(syncBody.includes('detailViewerState.mediaCanvasLayout = initialDetailMediaCanvasLayout('), '切换关联资产应重算画布布局');
  assert.ok(syncBody.includes('detailViewerState.mediaCanvasFitted = false'), '切换关联资产应重置画布自适应缩放');

  // QA 阻断 2 回归：双击卡片进入全屏查看器经 hydrateDetailRegistryAsset 必须补查 provenance 并同步 mediaCanvasItems
  const hydrateDetailStart = previewSource.indexOf('async function hydrateDetailRegistryAsset(');
  const hydrateDetailEnd = previewSource.indexOf('async function openDetailOfficeAsset(', hydrateDetailStart);
  assert.ok(hydrateDetailStart > 0 && hydrateDetailEnd > hydrateDetailStart);
  assert.ok(
    previewSource.slice(hydrateDetailStart, hydrateDetailEnd).includes('hydrateRegistryAssetProvenance(updated.id)'),
    'hydrateDetailRegistryAsset 应在缺失 provenance 时触发补查',
  );
  const hydrateProvBody = previewSource.slice(syncEnd);
  assert.ok(
    hydrateProvBody.includes('detailViewerState.mediaCanvasItems = (detailViewerState.mediaCanvasItems || []).map(patchProvenance)'),
    'hydrateRegistryAssetProvenance 应同步更新 mediaCanvasItems 以驱动参考画布检查器重绘',
  );
});

test('测试文件已登记 tests/frontend/node-files.txt（缺失则 CI 红）', () => {
  const listed = read('tests/frontend/node-files.txt');
  assert.ok(listed.includes('tests/frontend/provenance.test.mjs'), 'node-files.txt 应登记本测试');
});
