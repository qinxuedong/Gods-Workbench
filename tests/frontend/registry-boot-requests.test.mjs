/**
 * QIN-582（GitHub #674）：资产库启动期项目计数延后与 5s 轮询时序。
 *
 * 票面 AC5：首屏就绪前不再逐个发 getRegistryAssets('project_id=…&limit=1')，
 * 计数最终仍刷新到 UI；5s 自动索引轮询只在首屏就绪后启动。
 * AC6：测试登记 node-files.txt 与洁净室分片。
 */
import assert from 'node:assert/strict';
import {existsSync, readFileSync} from 'node:fs';
import test from 'node:test';

const MANAGER = [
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
].map((p) => readFileSync(new URL(p, import.meta.url), 'utf8')).join('\n');
const NODE_FILES = readFileSync(new URL('./node-files.txt', import.meta.url), 'utf8');

test('AC5: 首屏关键路径不再 await 项目计数请求', () => {
    assert.doesNotMatch(
        MANAGER,
        /await refreshRegistryProjectCounts\(false\);/,
        'bootstrap 与列表刷新不得在首屏关键路径上等待 count 请求'
    );
    // 2 处：bootstrap 与列表刷新改为非阻塞调度；另 1 处在就绪标记内部放行排队任务。
    // 3 处：bootstrap、列表刷新两处改为非阻塞调度，加就绪标记内部放行排队任务。
    const scheduled = MANAGER.match(/scheduleRegistryProjectCounts\(\);/g) || [];
    assert.equal(scheduled.length, 3, '两处项目计数刷新都应改为非阻塞调度');
});

test('AC5: 未就绪只标脏；就绪后在空闲时段刷新一次', () => {
    const schedule = /function scheduleRegistryProjectCounts\(\)\s*\{([\s\S]*?)\n\}/.exec(MANAGER);
    assert.ok(schedule, '缺少 scheduleRegistryProjectCounts');
    assert.match(schedule[1], /setRegistryProjectCountsDirty\(true\);/);
    assert.match(
        schedule[1],
        /if\(!registryFirstScreenReady \|\| registryProjectCountsScheduled\) return;/,
        '首屏未就绪或已有排队任务时不得发请求'
    );
    assert.match(schedule[1], /window\.requestIdleCallback\(run, \{timeout:2000\}\)/);
    assert.match(schedule[1], /window\.setTimeout\(run, 0\)/, '无 requestIdleCallback 时要有兜底');
    // 【QIN-603 AC5】计数到达后必须 render；唯一的例外是「列表刷新在途」——那一刻页面就是
    // 加载态，计数写进 Map 后由这次刷新的终态渲染带出去（否则慢响应下会多画一帧）。
    // 「被调用时要 render」这一条仍由下一个用例（函数体里的 if(renderNow) render();）钉住。
    assert.match(
        schedule[1],
        /refreshRegistryProjectCounts\(!registryLoading\)/,
        '计数到达后必须 render（列表刷新在途时只取数，由终态渲染带出）'
    );
    assert.match(
        MANAGER,
        /function markRegistryFirstScreenReady\(\)\s*\{\s*setRegistryFirstScreenReady\(true\);\s*if\(registryProjectCountsDirty\) scheduleRegistryProjectCounts\(\);\s*\}/,
        '就绪标记只放行已排队的计数刷新'
    );
});

test('AC5: 就绪标记在会话保存之后，5s 轮询仍只在其后启动', () => {
    assert.match(
        MANAGER,
        /saveRegistryBrowseSession\(\);\s*markRegistryFirstScreenReady\(\);\s*startRegistryAutomaticIndexPolling\(\);/,
        '保持 QIN-532 的「还原滚动 → 保存会话」序列，轮询仍在首屏收尾后启动'
    );
    assert.match(
        MANAGER,
        /function scheduleNextRegistryAutoPoll\(\)\{[\s\S]*?window\.setTimeout\(/,
        'QIN-790：自动索引轮询改为 single-flight 递归 setTimeout 调度，且仍在 markRegistryFirstScreenReady() 后由 startRegistryAutomaticIndexPolling() 启动'
    );
    assert.match(
        MANAGER,
        /\.catch\(err => \{\s*markRegistryFirstScreenReady\(\);\s*setStatus\(err\.message \|\| '加载失败'\);\s*\}\);/,
        'loadAll 失败也要兜底标记，避免项目计数永久为 0'
    );
    const bootStart = MANAGER.indexOf('loadAll().then(async () =>');
    assert.ok(bootStart > 0, '引导入口必须存在');
    assert.equal(
        (MANAGER.slice(bootStart, MANAGER.indexOf('.catch(err => {', bootStart)).match(/startRegistryAutomaticIndexPolling\(\);/g) || []).length,
        1,
        '轮询只在引导收尾处启动一次'
    );
});

test('AC5: 项目计数仍写入 Map 并触发渲染', () => {
    const refresh = /async function refreshRegistryProjectCounts\(renderNow = true\)\s*\{([\s\S]*?)\n\}/.exec(MANAGER);
    assert.ok(refresh, '缺少 refreshRegistryProjectCounts');
    assert.match(refresh[1], /registryProjectAssetCounts\.set\(proj\.id, total\)/);
    assert.match(refresh[1], /if\(renderNow\) render\(\);/);
});

test('AC6: 本票测试与洁净室分片已登记', () => {
    assert.match(
        NODE_FILES,
        /tests\/frontend\/registry-boot-requests\.test\.mjs/,
        '新增前端测试必须登记 node-files.txt'
    );
    assert.ok(
        existsSync(new URL('../hygiene/fixtures/admissions/issue-674.json', import.meta.url)),
        '新增测试必须完成洁净室准入分片登记'
    );
});
