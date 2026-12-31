import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';

const manager = [
    '../../web/js/modules/asset-manager.js',
    '../../web/js/modules/asset-manager/organize.js',
    '../../web/js/modules/asset-manager/organize-batch-ops.js',
    '../../web/js/modules/asset-manager/organize-boards-render.js',
    '../../web/js/modules/asset-manager/organize-boards.js',
    '../../web/js/modules/asset-manager/organize-dialogs.js',
    '../../web/js/modules/asset-manager/organize-folders-actions.js',
    '../../web/js/modules/asset-manager/organize-folders-render.js',
    '../../web/js/modules/asset-manager/organize-folders.js',
    '../../web/js/modules/asset-manager/organize-libraries-render.js',
    '../../web/js/modules/asset-manager/organize-libraries.js',
    '../../web/js/modules/asset-manager/organize-projects.js',
    '../../web/js/modules/asset-manager/organize-prompts.js',
    '../../web/js/modules/asset-manager/organize-state.js',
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
const api = readFileSync(new URL('../../web/js/modules/asset-manager/api.js', import.meta.url), 'utf8');

test('QIN-553 / QIN-621：内置 LUT 登记走服务端幂等接口，已取消隐藏态集合', () => {
    assert.match(api, /ensureBuiltinLuts\(reveal = false, init = \{\}\)/);
    assert.match(api, /\/api\/asset-registry\/builtin-luts\/ensure\$\{suffix\}/);
    assert.match(api, /method: 'POST'/);
    assert.match(manager, /async function ensureBuiltinLutsRegistered\(options=\{\}\)/);
    assert.doesNotMatch(manager, /registryBuiltinHiddenIds/);
});

test('QIN-553：首次进入 LUT 库（统计胶囊与 lut 预设看板）触发内置登记', () => {
    assert.match(manager, /if\(category === 'lut'\)\{[\s\S]{0,160}await ensureBuiltinLutsRegistered\(\)/);
    assert.match(manager, /if\(board\.preset === 'lut' \|\| \(board\.kinds \|\| \[\]\)\.includes\('lut'\)\)\{[\s\S]{0,160}await ensureBuiltinLutsRegistered\(\)/);
});

test('QIN-621：全部 LUT 卡片（含内置）右上角统一渲染删除按钮，不再提供隐藏开关', () => {
    assert.doesNotMatch(manager, /registry-card-builtin-hide/);
    assert.doesNotMatch(manager, /data-registry-builtin-hidden/);
    assert.doesNotMatch(manager, /toggleRegistryBuiltinHidden/);
    assert.doesNotMatch(manager, /data-registry-reveal-builtin/);
    assert.match(manager, /data-registry-recycle="\$\{escapeAttr\(item\.id \|\| ''\)\}"/);
});
