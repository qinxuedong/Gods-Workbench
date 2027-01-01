/**
 * QIN-525：全库预览缓存的并发提速与「暂停 / 继续 / 取消」控制契约。
 *
 * 断言面：
 * - 运行中只显示【暂停】【取消】，不再把主按钮当进度展示；
 * - 暂停态同一按钮变【继续】，且轮询必须继续（否则点继续后拿不到后续进度）；
 * - 控制请求打到 /jobs/{id}/control 并带 action；
 * - 取消终态给出「已取消」提示并刷新缓存统计。
 */
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';

const MANAGER = [        '../../web/js/modules/asset-manager/registry-render.js', '../../web/js/modules/asset-manager/registry-state.js', '../../web/js/modules/asset-manager/registry-events-structure.js',
        '../../web/js/modules/asset-manager/registry-filters-detail.js', '../../web/js/modules/asset-manager/registry-filters-font.js', '../../web/js/modules/asset-manager/registry-filters-list.js',
        '../../web/js/modules/asset-manager/detail-drawer.js', '../../web/js/modules/asset-manager/registry-filters-board.js', '../../web/js/modules/asset-manager/registry-filters-folder.js',
        '../../web/js/modules/asset-manager/registry-filters-version.js', '../../web/js/modules/asset-manager/registry-filters.js', '../../web/js/modules/asset-manager/registry-grid-source.js',
        '../../web/js/modules/asset-manager/registry-remote-actions.js', '../../web/js/modules/asset-manager/registry-tree-board.js', '../../web/js/modules/asset-manager/registry-tree-structure.js',
        '../../web/js/modules/asset-manager/registry-directory-settings.js', '../../web/js/modules/asset-manager/registry-grid-tree.js', '../../web/js/modules/asset-manager/registry-filters-group.js',
        '../../web/js/modules/asset-manager/registry-helpers.js', '../../web/js/modules/asset-manager/registry-filters-query.js', '../../web/js/modules/asset-manager/registry-filters-virtual.js',
        '../../web/js/modules/asset-manager/registry-filters-rack.js', '../../web/js/modules/asset-manager/registry-filters-structure.js', '../../web/js/modules/asset-manager/registry-grid-board.js',
        '../../web/js/modules/asset-manager/registry-grid-group.js', '../../web/js/modules/asset-manager/registry-tree-tree.js', '../../web/js/modules/asset-manager/registry-tree.js',
        '../../web/js/modules/asset-manager/domain-gate.js', '../../web/js/modules/asset-manager/registry-events-source.js', '../../web/js/modules/asset-manager/registry-filters-facet.js',
        '../../web/js/modules/asset-manager/registry-grid-query.js', '../../web/js/modules/asset-manager/registry-tree-folder.js', '../../web/js/modules/asset-manager/registry-tree-group.js',
        '../../web/js/modules/asset-manager/registry-grid-folder.js', '../../web/js/modules/asset-manager/registry-filters-tree.js', '../../web/js/modules/asset-manager/registry-grid.js',
        '../../web/js/modules/asset-manager/registry-grid-structure.js', '../../web/js/modules/asset-manager/registry-filters-filter.js', '../../web/js/modules/asset-manager/registry-events-board.js', '../../web/js/modules/asset-manager/settings.js', '../../web/js/modules/asset-manager/settings-data-location.js', '../../web/js/modules/asset-manager/settings-directory-browser.js', '../../web/js/modules/asset-manager/settings-index-jobs-render.js', '../../web/js/modules/asset-manager/settings-index-jobs.js', '../../web/js/modules/asset-manager/settings-preferences.js', '../../web/js/modules/asset-manager/settings-roots-actions.js', '../../web/js/modules/asset-manager/settings-roots-render.js', '../../web/js/modules/asset-manager/settings-roots.js', '../../web/js/modules/asset-manager/settings-state.js', '../../web/js/modules/asset-manager/settings-storage.js', '../../web/js/modules/asset-manager/settings-templates.js', '../../web/js/modules/asset-manager/settings-thumbnails-render.js', '../../web/js/modules/asset-manager/settings-thumbnails.js', '../../web/js/modules/asset-manager/preview.js', '../../web/js/modules/asset-manager/preview-audio.js', '../../web/js/modules/asset-manager/preview-batch-jobs.js', '../../web/js/modules/asset-manager/preview-comfy.js', '../../web/js/modules/asset-manager/preview-document-render.js', '../../web/js/modules/asset-manager/preview-document.js', '../../web/js/modules/asset-manager/preview-events-actions.js', '../../web/js/modules/asset-manager/preview-events-render.js', '../../web/js/modules/asset-manager/preview-events.js', '../../web/js/modules/asset-manager/preview-image-editor-render.js', '../../web/js/modules/asset-manager/preview-image-editor.js', '../../web/js/modules/asset-manager/preview-image.js', '../../web/js/modules/asset-manager/preview-inspector-actions.js', '../../web/js/modules/asset-manager/preview-inspector-controls.js', '../../web/js/modules/asset-manager/preview-inspector-render.js', '../../web/js/modules/asset-manager/preview-inspector.js', '../../web/js/modules/asset-manager/preview-lightbox.js', '../../web/js/modules/asset-manager/preview-state.js', '../../web/js/modules/asset-manager/preview-video-actions.js', '../../web/js/modules/asset-manager/preview-video-render.js', '../../web/js/modules/asset-manager/preview-video-storyboard-render.js', '../../web/js/modules/asset-manager/preview-video-storyboard.js', '../../web/js/modules/asset-manager/preview-video.js'].map((rel) => readFileSync(new URL(rel, import.meta.url), 'utf8')).join('\n');

function functionSource(name){
    const start = MANAGER.indexOf(`function ${name}(`);
    assert.ok(start >= 0, `缺少函数：${name}`);
    const open = MANAGER.indexOf('{', start);
    let depth = 0;
    for(let index = open; index < MANAGER.length; index += 1){
        if(MANAGER[index] === '{') depth += 1;
        else if(MANAGER[index] === '}'){
            depth -= 1;
            if(depth === 0) return MANAGER.slice(start, index + 1);
        }
    }
    assert.fail(`函数未闭合：${name}`);
}

test('AC6: 运行中显示暂停与取消，主按钮让位', () => {
    const body = functionSource('renderAssetPreviewSettingsBody');
    assert.match(body, /data-preview-all-pause/, '运行中必须提供暂停按钮');
    assert.match(body, /data-preview-all-stop/, '运行中必须提供取消按钮');
    assert.match(body, /const running = Boolean\(job && \['queued','running','paused'\]\.includes\(job\.status\)\)/,
        '暂停也属于运行中，删除缓存等互斥操作要保持禁用');
    assert.match(body, /const paused = job\?\.status === 'paused'/);
    assert.match(body, /paused \? '继续' : '暂停'/, '暂停态同一按钮必须变「继续」');
    // 运行中不再渲染主按钮：进度改由 status 行与进度条表达。
    assert.match(body, /running\s*\n\s*\? `/, '运行中分支必须先于主按钮分支');
});

test('AC6: 控制请求走 /control 并带 action', () => {
    const control = functionSource('controlPreviewAllJob');
    assert.match(control, /\/api\/asset-thumbnails\/jobs\/\$\{encodeURIComponent\(jobId\)\}\/control/,
        '必须调用任务控制端点');
    assert.match(control, /body:JSON\.stringify\(\{action\}\)/, '必须把 action 传给后端');
    assert.match(control, /action === 'cancel'/, '取消要有独立提示');
    assert.match(control, /controlling:false/, '请求结束后必须清掉控制中状态');
});

test('AC6: 暂停态继续轮询，取消后刷新统计', () => {
    const poll = functionSource('pollPreviewAllJob');
    assert.match(poll, /\['queued','running','paused'\]\.includes\(task\.status\)/,
        '暂停态必须继续轮询，否则点继续后收不到进度');
    assert.match(poll, /task\.status === 'cancelled'/, '必须处理取消终态');
    assert.match(poll, /已取消/, '取消终态要有明确文案');
    assert.match(poll, /refreshThumbnailCacheStats\(\)/, '取消后要刷新缓存覆盖统计');
});

test('AC6: 点击派发把暂停/继续语义接到当前任务状态', () => {
    const dispatch = MANAGER.slice(MANAGER.indexOf('[data-preview-all-pause]'));
    assert.match(dispatch, /assetPreviewAllState\.job\?\.status === 'paused' \? 'resume' : 'pause'/,
        '同一按钮按当前状态在暂停/继续之间切换');
    assert.match(dispatch, /data-preview-all-stop/, '取消按钮必须接入统一委托');
});
