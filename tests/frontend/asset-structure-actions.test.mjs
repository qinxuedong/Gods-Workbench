import {after} from 'node:test';
import {openAssetModuleHost} from './asset-view-harness.mjs';
/**
 * QIN-534（GitHub #583）：统一资产库多选交互 —— 右键菜单与底部批量栏按素材状态切换「合并 / 解除」。
 *
 * 断言面覆盖第四轮反馈：
 * - 菜单三项在「已存在版本结构 / 组结构 / 已关联」时切换为对应解除入口；
 * - 结构解除只把选中素材移出结构，其余成员保留；剩余不足两个时整体删除；
 * - 关联解除按单向关系逐条删除，本就没有关联的对（404）不影响整体操作；
 * - 底部批量栏与右键菜单同口径切换，且用独立属性避免重复触发。
 */
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {runInNewContext} from 'node:vm';

const MANAGER = [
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

function functionSource(name){
    // async 定义必须整体取走：只匹配 "function name(" 会丢掉 async 关键字，
    // 抽出的函数体再用 vm 执行时会因 await 语法报错。
    let start = -1;
    for(const candidate of [`async function ${name}(`, `function ${name}(`]){
        const index = MANAGER.indexOf(candidate);
        if(index >= 0){ start = index; break; }
    }
    assert.ok(start >= 0, `缺少函数：${name}`);
    const parenStart = MANAGER.indexOf('(', start);
    let parenDepth = 0;
    let bodyStart = -1;
    for(let index = parenStart; index < MANAGER.length; index += 1){
        const ch = MANAGER[index];
        if(ch === '(') parenDepth += 1;
        else if(ch === ')'){
            parenDepth -= 1;
            if(parenDepth === 0){ bodyStart = MANAGER.indexOf('{', index); break; }
        }
    }
    assert.ok(bodyStart > 0, `未定位函数体：${name}`);
    let depth = 0;
    for(let index = bodyStart; index < MANAGER.length; index += 1){
        if(MANAGER[index] === '{') depth += 1;
        else if(MANAGER[index] === '}'){
            depth -= 1;
            if(depth === 0) return MANAGER.slice(start, index + 1);
        }
    }
    assert.fail(`函数未闭合：${name}`);
}

const SLICES = [
    'registryStructureAssetType',
    'isRegistryStructureActiveAsset',
    'areRegistryStructureSameTypeAssets',
    'registryRelatedAssetIds',
    'registrySelectedAssetMap',
    'registrySelectionRelationState',
    'registryOwningStructures',
    'renderRegistryStructureContextMenu',
    'releaseRegistryStructureMembers',
    'releaseRegistryRelations',
].map(functionSource).join('\n');

function buildContext(overrides = {}){
    const context = {
        registryAssets: [],
        registryAssetStructures: new Map(),
        registryStructureMutationId: '',
        registryVisualType: (item = {}) => String(item?.visual_type || item?.kind || 'image').trim().toLowerCase(),
        detailViewerState: {open: false, source: 'registry'},
        renderDetailViewer(){},
        setStatus(){},
        render(){},
        closeRegistryStructureMenu(){},
        reloadRegistryAssetStructure: async () => null,
        normalizeRegistryAssetStructure: (value = {}) => ({
            ...value,
            id: String(value.id || ''),
            members: Array.isArray(value.members) ? value.members : [],
        }),
        apiJsonResponse: async (response) => {
            const res = await response;
            const data = await res.json().catch(() => ({}));
            if(!res.ok){
                const detail = data?.detail;
                const error = new Error(detail?.message || '操作失败');
                error.status = res.status;
                error.code = detail?.code || null;
                throw error;
            }
            return data;
        },
        assetManagerApi: {
            deleteAssetStructure: async () => ({ok: true, status: 200, json: async () => ({revision: 2})}),
            removeRegistryAssetRelation: async () => ({ok: true, status: 200, json: async () => ({revision: 2})}),
        },
        assetManagerHttp: {
            request: async () => ({ok: true, status: 200, json: async () => ({})}),
        },
        ...overrides,
    };
    runInNewContext(SLICES, context);
    return context;
}

test('AC2-反馈 4: 未建立结构与关联时，菜单三项都是合并入口', () => {
    const context = buildContext();
    const menu = context.renderRegistryStructureContextMenu(
        ['a1', 'a2'],
        {imageOnly: true, owning: {version: null, group: null}, related: false}
    );
    assert.match(menu, /data-registry-structure-create="version"/);
    assert.match(menu, /合并为版本结构/);
    assert.match(menu, /data-registry-structure-create="relation"/);
    assert.match(menu, /合并为关联结构/);
    assert.match(menu, /data-registry-structure-create="group"/);
    assert.match(menu, /合并为组结构/);
    assert.doesNotMatch(menu, /data-registry-structure-release/);
});

test('AC2-反馈 4: 已存在版本结构时，版本项切换为解除入口', () => {
    const context = buildContext();
    const menu = context.renderRegistryStructureContextMenu(
        ['a1', 'a2'],
        {imageOnly: true, owning: {version: {id: 'strc_0001'}, group: null}, related: false}
    );
    assert.match(menu, /data-registry-structure-release="version"/);
    assert.match(menu, /解除版本结构/);
    assert.doesNotMatch(menu, /data-registry-structure-create="version"/);
    // 关联与组结构不受版本状态影响
    assert.match(menu, /data-registry-structure-create="relation"/);
    assert.match(menu, /data-registry-structure-create="group"/);
});

test('AC2-反馈 4: 已存在组结构时，组项切换为解除入口', () => {
    const context = buildContext();
    const menu = context.renderRegistryStructureContextMenu(
        ['a1', 'a2'],
        {imageOnly: true, owning: {version: null, group: {id: 'strc_0002'}}, related: false}
    );
    assert.match(menu, /data-registry-structure-release="group"/);
    assert.match(menu, /解除组结构/);
    assert.doesNotMatch(menu, /data-registry-structure-create="group"/);
});

test('AC2-反馈 4: 已关联时，关联项切换为解除入口', () => {
    const context = buildContext();
    const menu = context.renderRegistryStructureContextMenu(
        ['a1', 'a2'],
        {imageOnly: true, owning: {version: null, group: null}, related: true}
    );
    assert.match(menu, /data-registry-structure-release="relation"/);
    assert.match(menu, /解除关联结构/);
    assert.doesNotMatch(menu, /data-registry-structure-create="relation"/);
});

test('AC2-反馈 4: 混选不同类型时版本与组入口禁用并提示同类型约束，解除态不受合并限制', () => {
    const context = buildContext();
    const disabled = context.renderRegistryStructureContextMenu(
        ['i1', 'v1'],
        {sameTypeMergeable: false, owning: {version: null, group: null}, related: false}
    );
    assert.match(disabled, /data-registry-structure-create="version"[^>]*disabled/);
    assert.match(disabled, /仅支持至少两项同类型素材/);

    const releasing = context.renderRegistryStructureContextMenu(
        ['v1', 'v2'],
        {sameTypeMergeable: false, owning: {version: {id: 'strc_0001'}, group: {id: 'strc_0002'}}, related: true}
    );
    assert.doesNotMatch(releasing, /data-registry-structure-release="version"[^>]*disabled/);
    assert.doesNotMatch(releasing, /data-registry-structure-release="group"[^>]*disabled/);
});

test('AC2-反馈 4: 只有成员覆盖全部选中项的结构才算可解除', () => {
    const context = buildContext({
        registryAssetStructures: new Map([
            ['strc_0001', {
                id: 'strc_0001',
                structure_type: 'version',
                members: [{asset_id: 'a1'}, {asset_id: 'a2'}],
            }],
            ['strc_0002', {
                id: 'strc_0002',
                structure_type: 'group',
                members: [{asset_id: 'a1'}, {asset_id: 'a3'}],
            }],
        ]),
    });
    assert.equal(context.registryOwningStructures(['a1', 'a2']).version.id, 'strc_0001');
    assert.equal(context.registryOwningStructures(['a1', 'a3']).group.id, 'strc_0002');
    // 选中项分属不同结构时没有可整体解除的结构
    assert.equal(context.registryOwningStructures(['a2', 'a3']).version, null);
    assert.equal(context.registryOwningStructures(['a2', 'a3']).group, null);
    // 部分选中结构成员（3 项中选 2 项）时亦能正确识别归属结构以支持移出
    context.registryAssetStructures.set('strc_0003', {
        id: 'strc_0003',
        structure_type: 'version',
        members: [{asset_id: 'm1'}, {asset_id: 'm2'}, {asset_id: 'm3'}],
    });
    assert.equal(context.registryOwningStructures(['m1', 'm2']).version.id, 'strc_0003');
});

test('AC2-反馈 6: 普通本地未归档同类型素材缺失 status 字段时仍正确识别为活跃可合并素材', () => {
    const context = buildContext();
    // 显式 active
    assert.equal(context.isRegistryStructureActiveAsset({kind: 'image', status: 'active'}), true);
    // 本地索引素材 status 缺失，但未归档、未隐藏
    assert.equal(context.isRegistryStructureActiveAsset({kind: 'image'}), true);
    assert.equal(context.isRegistryStructureActiveAsset({kind: 'image', archived: false, hidden: false}), true);
    // 已归档或已隐藏的素材不能作为结构有效活跃素材
    assert.equal(context.isRegistryStructureActiveAsset({kind: 'image', archived: true}), false);
    assert.equal(context.isRegistryStructureActiveAsset({kind: 'image', hidden: true}), false);
    assert.equal(context.isRegistryStructureActiveAsset({kind: 'image', status: 'archived'}), false);
    // 非图片活跃素材同样放行，混选不同类型则拦截
    assert.equal(context.isRegistryStructureActiveAsset({kind: 'video', status: 'active'}), true);
    assert.equal(context.areRegistryStructureSameTypeAssets([{kind: 'video', status: 'active'}, {kind: 'video'}]), true);
    assert.equal(context.areRegistryStructureSameTypeAssets([{kind: 'image', status: 'active'}, {kind: 'video', status: 'active'}]), false);
});

test('AC2-反馈 4: 关联状态由素材的 related_assets 判定', () => {
    const context = buildContext({
        registryAssets: [
            {id: 'a1', related_assets: [{id: 'a2'}]},
            {id: 'a2', related_assets: []},
            {id: 'a3', related_assets: []},
        ],
    });
    assert.equal(context.registrySelectionRelationState(['a1', 'a2']), true);
    assert.equal(context.registrySelectionRelationState(['a2', 'a3']), false);
    assert.equal(context.registrySelectionRelationState(['a1']), false);
});

let structHostPromise = null;
let structFetchHandler = null;
after(async () => { if (structHostPromise) (await structHostPromise).dispose(); });
function jsonStructRes(data, status = 200) {
    return {ok: status >= 200 && status < 300, status, headers: {get: () => 'application/json'}, json: async () => data, text: async () => JSON.stringify(data)};
}
async function getStructHost() {
    if (!structHostPromise) {
        structHostPromise = openAssetModuleHost({
            fetchImpl: async (url, init) => {
                if (structFetchHandler) return structFetchHandler(url, init || {});
                return jsonStructRes({items: [], assets: [], total: 0});
            },
        });
    }
    const h = await structHostPromise;
    const rel = await h.get('releaseRegistryStructureMembers');
    return {h, rel};
}

test('AC2-反馈 4: 解除结构只移出选中素材，其余成员保留', async () => {
    const requests = [];
    const {h, rel} = await getStructHost();
    structFetchHandler = async (url, init = {}) => {
        requests.push({url, init});
        return jsonStructRes({
            structure: {
                id: 'strc_0001',
                kind: 'version',
                structure_type: 'version',
                version: 4,
                current_asset_id: 'a2',
                members: [{asset_id: 'a2'}, {asset_id: 'a3'}],
            },
        });
    };
    const m = new Map([
        ['strc_0001', {
            id: 'strc_0001',
            structure_type: 'version',
            version: 3,
            current_asset_id: 'a1',
            members: [{asset_id: 'a1'}, {asset_id: 'a2'}, {asset_id: 'a3'}],
        }],
    ]);
    await h.setState('registryAssetStructures', m);
    const context = {registryAssetStructures: await h.state('registryAssetStructures'), releaseRegistryStructureMembers: rel};

    await context.releaseRegistryStructureMembers(
        context.registryAssetStructures.get('strc_0001'),
        ['a1']
    );

    assert.equal(requests.length, 1);
    const [request] = requests;
    assert.equal(request.url, '/api/asset-registry/asset-structures/strc_0001');
    assert.equal(request.init.method, 'PATCH');
    const payload = JSON.parse(request.init.body);
    assert.deepEqual(payload.asset_ids, ['a2', 'a3']);
    assert.equal(payload.expected_version, 3);
    // 当前代表素材被移出后必须改指剩余成员，否则服务端按非法成员拒绝
    assert.equal(payload.current_asset_id, 'a2');
});

test('AC2-反馈 4: 剩余成员不足两个时整体删除结构', async () => {
    const deletes = [];
    const {h, rel} = await getStructHost();
    structFetchHandler = async (url, init = {}) => {
        const u = String(url);
        const method = String(init.method || 'GET').toUpperCase();
        if (method === 'DELETE' && u.includes('/api/asset-registry/asset-structures/')) {
            const id = decodeURIComponent(u.split('/api/asset-registry/asset-structures/')[1].split('?')[0]);
            const expectedVersion = Number(new URL(u, 'http://127.0.0.1').searchParams.get('expected_version'));
            deletes.push({id, expectedVersion});
            return jsonStructRes({deleted_structure_id: id, revision: 7});
        }
        return jsonStructRes({items: [], assets: [], total: 0});
    };
    const m = new Map([
        ['strc_0001', {
            id: 'strc_0001',
            structure_type: 'group',
            version: 5,
            current_asset_id: 'a1',
            members: [{asset_id: 'a1'}, {asset_id: 'a2'}],
        }],
    ]);
    await h.setState('registryAssetStructures', m);
    const context = {registryAssetStructures: await h.state('registryAssetStructures'), releaseRegistryStructureMembers: rel};

    await context.releaseRegistryStructureMembers(
        context.registryAssetStructures.get('strc_0001'),
        ['a1']
    );

    assert.equal(deletes.length, 1);
    assert.deepEqual(deletes[0], {id: 'strc_0001', expectedVersion: 5});
    assert.equal(context.registryAssetStructures.has('strc_0001'), false);
});

test('AC2-反馈 4: 解除关联逐条删除，没有关联的对返回 404 时跳过', async () => {
    const attempted = [];
    const context = buildContext({
        registryAssets: [
            {id: 'a1', related_assets: [{id: 'a2'}]},
            {id: 'a2', related_assets: []},
        ],
        assetManagerApi: {
            deleteAssetStructure: async () => ({ok: true, status: 200, json: async () => ({revision: 2})}),
            removeRegistryAssetRelation: async (from, to) => {
                attempted.push(`${from}->${to}`);
                if(from === 'a1' && to === 'a2') return {ok: true, status: 200, json: async () => ({revision: 3})};
                const error = new Error('关系不存在');
                error.status = 404;
                error.code = 'RELATION_NOT_FOUND';
                throw error;
            },
        },
    });

    await context.releaseRegistryRelations(['a1', 'a2']);

    assert.deepEqual(attempted.sort(), ['a1->a2', 'a2->a1']);
    // 已解除的对端从本地状态移除
    assert.deepEqual(context.registryAssets[0].related_assets, []);
});

test('AC2-反馈 4: 解除关联遇到非 404 错误必须上抛', async () => {
    const context = buildContext({
        assetManagerApi: {
            deleteAssetStructure: async () => ({ok: true, status: 200, json: async () => ({revision: 2})}),
            removeRegistryAssetRelation: async () => {
                const error = new Error('权限不足');
                error.status = 403;
                error.code = 'FORBIDDEN';
                throw error;
            },
        },
    });
    await assert.rejects(
        () => context.releaseRegistryRelations(['a1', 'a2']),
        /权限不足/
    );
});

test('AC2-反馈 4: 只有 RELATION_NOT_FOUND 可跳过，其它 404 必须上抛', async () => {
    const context = buildContext({
        assetManagerApi: {
            deleteAssetStructure: async () => ({ok: true, status: 200, json: async () => ({revision: 2})}),
            removeRegistryAssetRelation: async () => {
                // 素材本身已不存在：同样是 404，但不能被当成「本来就没关联」吞掉。
                const error = new Error('素材不存在');
                error.status = 404;
                error.code = 'ASSET_NOT_FOUND';
                throw error;
            },
        },
    });
    await assert.rejects(
        () => context.releaseRegistryRelations(['a1', 'a2']),
        /素材不存在/
    );
});

test('AC2-反馈 4: 底部批量栏与右键菜单同口径切换且用独立属性', () => {
    const bar = functionSource('renderRegistrySelectionBar');
    assert.match(bar, /registryOwningStructures\(selectedIds\)/);
    assert.match(bar, /registrySelectionRelationState\(selectedIds\)/);
    // 解除态走 data-registry-bulk-release，与菜单的 data-registry-structure-release 互不命中
    assert.match(bar, /data-registry-\$\{owning\.version \? 'bulk-release' : 'structure-merge'\}/);
    assert.match(bar, /data-registry-\$\{related \? 'bulk-release' : 'relate'\}/);
    assert.match(bar, /解除版本/);
    assert.match(bar, /解除组/);
    assert.match(bar, /解除关联/);
});

test('AC2-反馈 4: 解除入口在点击分发中独占处理，不与合并入口混用', () => {
    assert.match(MANAGER, /data-registry-structure-release\]/);
    assert.match(MANAGER, /data-registry-bulk-release\]/);
    // 底部栏解除走根级处理，菜单解除走 document 级处理，避免同一次点击重复触发
    assert.match(MANAGER, /runRegistryStructureAction\(`release-\$\{type\}`, ids\)/);
    assert.match(MANAGER, /runRegistryStructureAction\(`release-\$\{releaseBtn\.dataset\.registryBulkRelease/);
});

test('AC2-反馈 4: 建立关联后把服务端返回的关系对端写回本地状态', () => {
    const source = functionSource('relateSelectedRegistryAssets');
    assert.match(source, /data\.relations/);
    assert.match(source, /from_asset_id/);
    assert.match(source, /related_assets/);
});

test('AC2-反馈 7: 解开版本和解开组弹窗确认按钮采用退出登录黑金质感，去除浅粉红实底', () => {
    const css = readFileSync(
        new URL('../../web/css/pages/asset-manager.css', import.meta.url),
        'utf8'
    );
    // 弹窗确认按钮不得再出现浅粉色珊瑚色覆盖
    assert.doesNotMatch(css, /\.registry-structure-remove-confirm[^{]*\{[^}]*--sf-coral/);
    // 必须具备退出登录危险按钮的标准黑金质感（黑曜石暗黑渐变底 + 暗红边界 + 胭脂红字）
    assert.match(css, /\.registry-structure-remove-confirm\s*\{[^}]*linear-gradient\(180deg,\s*#181113/);
    assert.match(css, /\.registry-structure-remove-confirm\s*\{[^}]*rgb\(140 0 0/);
    assert.match(css, /\.registry-structure-remove-confirm\s*\{[^}]*rgb\(229 163 163\)/);
});

test('AC2-反馈 8: 素材卡片悬浮删除按钮图标与暗底绝对居中', () => {
    const managerCss = readFileSync(
        new URL('../../web/css/pages/asset-manager.css', import.meta.url),
        'utf8'
    );
    const vaultCss = readFileSync(
        new URL('../../web/css/pages/asset-vault.css', import.meta.url),
        'utf8'
    );
    // asset-manager.css 中删除按钮重置原生 padding，inline-flex 居中
    assert.match(managerCss, /\.registry-card-recycle\s*\{[^}]*padding:\s*0\s*!important/);
    assert.match(managerCss, /\.registry-card-recycle\s*\{[^}]*display:\s*inline-flex\s*!important/);
    assert.match(managerCss, /\.registry-card-recycle\s*svg[^{]*\{[^}]*margin:\s*auto\s*!important/);

    // asset-vault.css 在 24px 微尺寸下同样强制重置 padding 与 inline-flex 居中
    assert.match(vaultCss, /\.registry-card\s+\.registry-card-recycle\s*\{[^}]*padding:\s*0\s*!important/);
    assert.match(vaultCss, /\.registry-card\s+\.registry-card-recycle\s*\{[^}]*display:\s*inline-flex\s*!important/);
    assert.match(vaultCss, /\.registry-card\s+\.registry-card-recycle\s+svg[^{]*\{[^}]*margin:\s*auto\s*!important/);
});

test('AC2-反馈 9: 删除卡片弹窗与硬件滑动开关按黑金设计规范对齐', () => {
    const css = readFileSync(
        new URL('../../web/css/pages/asset-manager.css', import.meta.url),
        'utf8'
    );
    // 弹窗机箱圆角 10px，暗金微透发光边框，深黑底
    assert.match(css, /\.registry-recycle-dialog\s*\{[^}]*border-radius:\s*10px/);
    assert.match(css, /\.registry-recycle-dialog\s*\{[^}]*background:\s*#0d0f14/);
    assert.match(css, /\.registry-recycle-dialog\s*\{[^}]*border:\s*1px solid rgba\(223,\s*195,\s*132/);

    // 提示条废除原黄色土底（rgba(230,170,34,.1)），改暗金微透
    assert.doesNotMatch(css, /\.registry-recycle-note\s*\{[^}]*rgba\(230,\s*170,\s*34/);
    assert.match(css, /\.registry-recycle-note\s*\{[^}]*background:\s*rgba\(223,\s*195,\s*132,\s*0\.06\)/);

    // 确认移入回收站按钮对齐退出登录黑曜石危险按钮质感
    assert.match(css, /\.registry-recycle-confirm\s*\{[^}]*linear-gradient\(180deg,\s*#181113/);
    assert.match(css, /\.registry-recycle-confirm\s*\{[^}]*rgb\(140 0 0/);

    // 开关升级为黑金硬件滑动开关（Slide Toggle），废除旧墨绿色方块
    assert.doesNotMatch(css, /\.theme-dark\s+\.registry-feature-switch\s*\{[^}]*#3b463d/);
    assert.match(css, /\.registry-feature-switch\s*\{[^}]*border-radius:\s*9999px/);
    assert.match(css, /\.registry-feature-switch\s+i\s*\{[^}]*border-radius:\s*50%/);
    assert.match(css, /\.registry-feature-switch\.is-on\s+i[^{]*\{[^}]*translateX\(20px\)/);
});

test('AC2-反馈 10: 版本与组结构卡片对齐普通卡片设计（去badge、缩略图左下角缩小30%、按钮互换、标准信息栏）', () => {
    const managerCss = readFileSync(
        new URL('../../web/css/pages/asset-manager.css', import.meta.url),
        'utf8'
    );
    const vaultCss = readFileSync(
        new URL('../../web/css/pages/asset-vault.css', import.meta.url),
        'utf8'
    );

    // 1. 版本卡片：删除左上角“最终版本”badge，组结构卡片：删除“组结构”badge
    const versionCardFn = functionSource('renderRegistryVersionStructureCard');
    const groupStackFn = functionSource('renderRegistryGroupStructureStack');
    assert.doesNotMatch(versionCardFn, /registry-structure-badge/);
    assert.doesNotMatch(groupStackFn, /registry-structure-badge/);
    assert.doesNotMatch(versionCardFn, /最终版本/);
    assert.doesNotMatch(groupStackFn, /组结构/);

    // 2. 版本缩略图：缩小约 30%（由 42px 降至 29px），位置置于图像内左下角，彻底去除黑底
    assert.match(managerCss, /\.registry-structure-version\s+\.registry-structure-member-strip\s*\{[^}]*position:\s*absolute/);
    assert.match(managerCss, /\.registry-structure-version\s+\.registry-structure-member-strip\s*\{[^}]*left:\s*8px/);
    assert.match(managerCss, /\.registry-structure-version\s+\.registry-structure-member-strip\s*\{[^}]*bottom:\s*8px/);
    assert.match(managerCss, /\.registry-structure-version\s+\.registry-structure-member-strip\s*\{[^}]*background:\s*transparent/);
    assert.match(managerCss, /\.registry-structure-version\s+\.registry-structure-member-control\s*\{[^}]*width:\s*29px/);

    // 3. 组结构卡片：右上角解组和 Coverflow 按钮位置互换（最右为解组，左侧为 Coverflow）
    assert.match(managerCss, /\.registry-structure-card\.registry-structure-group\s*>\s*\.registry-structure-coverflow\s*\{[^}]*right:\s*42px/);
    assert.match(vaultCss, /\.registry-structure-card\.registry-structure-group\s*>\s*\.registry-structure-coverflow\s*\{[^}]*right:\s*42px/);

    // 4. 底部采用标准 asset-card-body 结构，方格与简洁模式同普通图片一致收起或展示
    assert.match(MANAGER, /renderRegistryVersionStructureCard[\s\S]*?<div class="asset-card-body">/);
    assert.match(MANAGER, /renderRegistryGroupStructureCard[\s\S]*?<div class="asset-card-body">/);
    assert.doesNotMatch(MANAGER, /renderRegistryVersionStructureCard[\s\S]*?<span class="registry-structure-copy">/);
    assert.doesNotMatch(MANAGER, /renderRegistryGroupStructureCard[\s\S]*?<div class="registry-structure-copy">/);
});


