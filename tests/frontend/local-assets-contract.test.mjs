/** QIN-548：上传、目录树与文件夹改名的前后端调用契约。 */
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';

const MANAGER = [
    '../../web/js/modules/asset-manager.js',
    '../../web/js/modules/asset-manager/upload.js',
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

function functionSource(name){
    let start = MANAGER.indexOf(`function ${name}(`);
    if(start < 0) start = MANAGER.indexOf(`async function ${name}(`);
    assert.ok(start >= 0, `缺少函数：${name}`);
    const open = MANAGER.indexOf('{', MANAGER.indexOf(')', start));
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

test('AC1 multipart 上传携带来源路径、文件夹、类型与文件', () => {
    const source = functionSource('uploadLocalAssets');
    assert.match(source, /form\.append\('path',\s*activeLocalLibraryPath\(\)\)/);
    // QIN-693：画布粘贴已改走注册表导入，全库只剩 uploadLocalAssets 这一处旧上传表单。
    assert.equal(MANAGER.match(/form\.append\('path',\s*activeLocalLibraryPath\(\)\)/g)?.length, 1);
    assert.match(source, /form\.append\('folder',\s*activeLocalUploadFolder\s*\|\|\s*''\)/);
    assert.match(source, /form\.append\('kind',\s*activeLocalLibraryKind\(\)\)/);
    assert.match(source, /form\.append\('files',\s*file\)/);
    assert.match(source, /assetManagerApi\.uploadLocalAssets\(form\)/);
});

test('AC2 页面从列表响应读取并渲染目录树', () => {
    const loader = functionSource('loadLocalAssets');
    const renderer = functionSource('renderLocalUploadFolderBranch');
    assert.match(loader, /setLocalUploadTree\(data\.tree/);
    assert.match(renderer, /folder\.children/);
    assert.match(renderer, /folder\.path/);
});

test('AC3 文件夹改名发送后端接收的旧名与新名字段', () => {
    const source = functionSource('renameLocalUploadFolder');
    assert.match(source, /root_path:\s*activeLocalLibraryPath\(\)/);
    assert.match(source, /name:\s*currentFolderPath/);
    assert.match(source, /currentFolderPath\s*=\s*String\(activeLocalUploadFolder\)/);
    assert.match(source, /new_name:\s*name/);
    assert.match(source, /updateLocalAssetFolder\(/);
});

function escapeMarkup(value=''){
    return String(value).replace(/[&<>"']/g, character => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[character]));
}

function renderLocalManagerMarkup({tree, activeFolder='', classFilter=''}={}){
    const renderFolderPanel = new Function(
        'localUploadTree',
        'activeLocalUploadFolder',
        'activeLocalUploadClassFilter',
        'escapeAttr',
        'escapeHtml',
        `${functionSource('renderLocalUploadFolderBranch')}\n${functionSource('localUploadFolderContainsActive')}\n${functionSource('renderLocalUploadFolderPanel')}\nreturn renderLocalUploadFolderPanel;`
    )(tree, activeFolder, classFilter, escapeMarkup, escapeMarkup);
    const renderAssetTree = new Function(
        'activeTab',
        'assetTreeTab',
        'renderLocalUploadFolderPanel',
        'renderAssetTreeMineTree',
        'renderAssetTreeSystemTree',
        'document',
        `${functionSource('renderAssetTreePanel')}\nreturn renderAssetTreePanel;`
    )('local', 'system', renderFolderPanel, () => '', () => '', {documentElement:{classList:{contains:() => false}}});
    const context = {
        root: {innerHTML: ''},
        normalizeLocalCaptionSettings: () => {},
        localUploadItems: () => [],
        selectedLocalUploadId: '',
        findLocalUpload: () => null,
        selectedLocalUploadImageItems: () => [],
        localAssetsTotal: 0,
        localAssets: [],
        localUploadFolderTitle: () => '根目录',
        localUploadViewSubtitle: () => '',
        localUploadQuery: '',
        localUploadManageMode: false,
        selectedLocalUploadIds: new Set(),
        renderAssetTreePanel: renderAssetTree,
        renderLocalCaptionTools: () => '',
        renderLocalUploadClipboardBar: () => '',
        renderLocalUploadAddCard: () => '',
        renderLocalUploadCard: () => '',
        renderLocalAssetsPagination: () => '',
        renderLocalUploadDetail: () => '',
        escapeHtml: escapeMarkup,
        escapeAttr: escapeMarkup,
    };
    new Function(...Object.keys(context), `${functionSource('renderLocalManager')}\nreturn renderLocalManager;`)(...Object.values(context))();
    return context.root.innerHTML;
}

test('AC2 上传资源页面实际渲染来源目录树及新建、重命名入口', () => {
    const tree = {
        id: '__root__', path: '', name: '根目录', count: 1, children: [{
            path: 'incoming', name: 'incoming', count: 1, children: [{
                path: 'incoming/nested', name: 'nested', count: 1, children: [],
            }],
        }],
    };
    const markup = renderLocalManagerMarkup({tree, activeFolder: 'incoming/nested'});
    const renameButton = markup.match(/<button\b(?=[^>]*data-localup-folder-rename)[^>]*>/)?.[0];

    assert.match(markup, /aria-label="上传文件夹树"/);
    assert.match(markup, /data-localup-folder="incoming"/);
    assert.match(markup, /data-localup-folder="incoming\/nested"/);
    assert.match(markup, /class="asset-tree-node is-selected is-path"/);
    assert.match(markup, /data-localup-folder-new/);
    assert.match(markup, /data-localup-back-to-tree/);
    assert.match(markup, /role="heading" aria-level="2">上传资源/);
    assert.ok(renameButton, '应渲染文件夹重命名按钮');
    assert.doesNotMatch(renameButton, /\bdisabled\b/);
    assert.doesNotMatch(markup, /<\/aside>}\s*<section/);
    assert.doesNotMatch(markup, /系统资源/);
    assert.doesNotMatch(markup, /data-asset-tree-tab/);
});

test('AC2 根目录和智能分类状态下禁用文件夹重命名', () => {
    const tree = {id: '__root__', path: '', name: '根目录', count: 0, children: []};
    for(const state of [{}, {classFilter: 'dimension:tag'}]){
        const markup = renderLocalManagerMarkup({tree, ...state});
        const renameButton = markup.match(/<button\b(?=[^>]*data-localup-folder-rename)[^>]*>/)?.[0];
        assert.ok(renameButton, '应渲染文件夹重命名按钮');
        assert.match(renameButton, /\bdisabled\b/);
    }
});
