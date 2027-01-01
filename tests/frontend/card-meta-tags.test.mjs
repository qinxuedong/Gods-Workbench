import {after} from 'node:test';
import {openAssetModuleHost} from './asset-view-harness.mjs';
/**
 * QIN-558（GitHub #626）：素材库卡片信息区两行布局 + 可配置元数据标签。
 *
 * 覆盖：
 * - 标准模式（registryAspect === 'original'）：移除独立 .registry-card-format 角标，
 *   第一行「名称 · 格式」（[data-registry-card-name] 保持纯文件名），第二行按当前分类展示有值元数据标签；
 * - 方形 / 简洁 / 列表模式保持 QIN-541 AC7 既有布局不变；
 * - syncRegistryCardsInPlace() 局部原地更新与 renderRegistryCard() 共享同一格式与标签渲染逻辑；
 * - localStorage 持久化（asset_registry_card_meta_tags_v1）：按分类默认集、显式空数组 [] 保留、
 *   损坏 JSON/非法字段静默回退、写入抛错不伪装已保存并提示失败；
 * - QIN-600/QIN-601 字段映射（metadata.generation.comfyui / metadata.generation.prompt）；
 * - 顶栏「标签显示」控件、虚拟滚动 cacheMode 签名、测试登记与卫生分片自证。
 */
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import test from 'node:test';
import { readCssAggregate } from './css-aggregate.mjs';

const MANAGER = [
    '../../web/js/modules/asset-manager.js',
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
const CARD_CSS = readCssAggregate(new URL('../../web/css/pages/asset-manager.css', import.meta.url));
const VAULT_CSS = readCssAggregate(new URL('../../web/css/pages/asset-vault.css', import.meta.url));
const NODE_FILES = readFileSync(new URL('./node-files.txt', import.meta.url), 'utf8');
const SHARD = new URL('../hygiene/fixtures/admissions/issue-626.json', import.meta.url);

function functionSource(name) {
    let start = MANAGER.indexOf(`function ${name}(`);
    if (start < 0) start = MANAGER.indexOf(`async function ${name}(`);
    assert.ok(start >= 0, `缺少函数：${name}`);
    const parenOpen = MANAGER.indexOf('(', start);
    let parenDepth = 0;
    let cursor = parenOpen;
    for (; cursor < MANAGER.length; cursor += 1) {
        if (MANAGER[cursor] === '(') parenDepth += 1;
        else if (MANAGER[cursor] === ')') {
            parenDepth -= 1;
            if (parenDepth === 0) break;
        }
    }
    const open = MANAGER.indexOf('{', cursor);
    let depth = 0;
    for (let index = open; index < MANAGER.length; index += 1) {
        if (MANAGER[index] === '{') depth += 1;
        else if (MANAGER[index] === '}') {
            depth -= 1;
            if (depth === 0) return MANAGER.slice(start, index + 1);
        }
    }
    assert.fail(`函数未闭合：${name}`);
}

function createMemoryStorage(initial = {}, { failWrite = false } = {}) {
    const map = new Map(Object.entries(initial));
    return {
        getItem(key) { return map.has(key) ? map.get(key) : null; },
        setItem(key, value) {
            if (failWrite) throw new Error('QuotaExceededError');
            map.set(key, String(value));
        },
        raw() { return Object.fromEntries(map.entries()); },
    };
}

let cardHostPromise = null;
after(async () => { if (cardHostPromise) (await cardHostPromise).dispose(); });

function jsonCardRes(data, status = 200) {
    return {ok: status >= 200 && status < 300, status, headers: {get: () => 'application/json'}, json: async () => data, text: async () => JSON.stringify(data)};
}

async function createSandbox({ aspect = 'original', simple = false, layout = 'grid', category = '', storage = createMemoryStorage() } = {}) {
    if (!cardHostPromise) cardHostPromise = openAssetModuleHost({fetchImpl: async () => jsonCardRes({items: [], assets: [], total: 0})});
    const h = await cardHostPromise;
    h.patchGlobal('localStorage', storage);
    await h.setState('registryAspect', aspect);
    await h.setState('registrySimple', simple);
    await h.setState('registryLayout', layout);
    await h.setState('registryStatCategory', category);
    await h.setState('registryCardMetaTagsPrefs', null);
    await h.setState('registryMetaTagsSaveError', '');
    await h.setState('registryMetaTagsPanelOpen', false);
    const virtualCache = await h.state('registryVirtualHeightCache');
    virtualCache.clear();
    virtualCache.set('k1', 200);
    const nsState = await h.importRel('registry-state.js');
    const nsStruct = await h.importRel('registry-state-structure.js');
    const getIds = await h.get('getRegistryCardMetaTagIds');
    const setIds = await h.get('setRegistryCardMetaTagIds');
    const toggleTag = await h.get('toggleRegistryCardMetaTag');
    const itemsFn = await h.get('registryCardMetaTagItems');
    const renderCard = await h.get('renderRegistryCard');
    const renderCtrl = await h.get('renderRegistryMetaTagsControl');
    const setCategoryFn = await h.get('setRegistryStatCategory');
    const setAspectFn = await h.get('setRegistryAspect');
    const setSimpleFn = await h.get('setRegistrySimple');
    const setLayoutFn = await h.get('setRegistryLayout');
    const setPanelOpenFn = await h.get('setRegistryMetaTagsPanelOpen').catch(() => null);
    const api = {
        getRegistryCardMetaTagIds: cat => getIds(cat, storage),
        setRegistryCardMetaTagIds: (cat, ids) => setIds(cat, ids, storage),
        toggleRegistryCardMetaTag: (id, checked) => toggleTag(id, checked, undefined, storage),
        registryCardMetaTagItems: item => itemsFn(item),
        renderRegistryCard: item => renderCard(item),
        renderRegistryMetaTagsControl: () => renderCtrl(),
        setCategory(next) { setCategoryFn(next); },
        setAspect(next) { setAspectFn(next); },
        setSimple(next) { setSimpleFn(next); },
        setLayout(next) { setLayoutFn(next); },
        setPanelOpen(next) { if (setPanelOpenFn) setPanelOpenFn(next); },
        getSaveError() { return nsState.registryMetaTagsSaveError; },
        getCacheSize() { return virtualCache.size; },
    };
    const statuses = { includes: msg => nsStruct.currentStatusText === msg || api.getSaveError() === msg };
    return { api, statuses, storage };
}
test('标准模式卡片：无独立格式角标，第一行名称·格式且纯文件名节点不变，第二行展示已勾选有值元数据标签', async () => {
    const { api } = await createSandbox({ aspect: 'original', category: 'image' });
    const html = api.renderRegistryCard({
        id: 'img-1',
        name: 'hero_shot.png',
        kind: 'image',
        width: 1920,
        height: 1080,
        size: 2048,
        metadata: {
            generation: {
                comfyui: { origin: 'gw-workflow', workflow_id: 'wf-1' },
                prompt: 'cinematic lighting',
            },
        },
    });
    assert.ok(!html.includes('class="registry-card-format"'), '标准模式移除独立左上角格式角标');
    assert.ok(html.includes('data-registry-card-name title="hero_shot.png">hero_shot.png</div>'), '纯文件名节点不掺杂格式后缀');
    assert.ok(html.includes('data-registry-card-format-inline aria-label="文件格式 PNG">· PNG</span>'), '第一行内联显示格式');
    assert.ok(html.includes('data-registry-meta-tag="resolution">1920×1080</span>'));
    assert.ok(html.includes('data-registry-meta-tag="size">2.0 KB</span>'));
    assert.ok(html.includes('data-registry-meta-tag="comfyui">ComfyUI</span>'));
    assert.ok(html.includes('data-registry-meta-tag="prompt">提示词</span>'));
});

test('QIN-600/QIN-601 字段映射：仅认 metadata.generation.comfyui 对象，无值字段不占位', async () => {
    const { api } = await createSandbox({ aspect: 'original', category: 'image' });
    const legacyOnly = api.registryCardMetaTagItems({
        id: 'img-2',
        name: 'legacy.png',
        kind: 'image',
        metadata: { workflow_id: 'old-wf', generation: { prompt: '   ' } },
    });
    assert.deepEqual(legacyOnly, [], '不直接以 metadata.workflow_id 判定 ComfyUI，空白 prompt 不占位');

    api.setCategory('video');
    const videoTags = api.registryCardMetaTagItems({
        id: 'vid-1',
        name: 'clip.mp4',
        kind: 'video',
        width: 3840,
        height: 2160,
        duration: 12.5,
        frame_rate: 24.0,
        size: 4096,
    });
    assert.deepEqual(
        videoTags.map(t => `${t.id}:${t.text}`),
        ['resolution:3840×2160', 'duration:0:12', 'fps:24 fps', 'size:4.0 KB'],
        '视频分类默认集按白名单顺序渲染并去除 fps 多余尾零'
    );
});

test('localStorage 持久化：按分类读写、保留显式空数组 []、损坏 JSON 回退默认集、写入失败不伪装已保存', async () => {
    const store = createMemoryStorage();
    const { api } = await createSandbox({ category: 'image', storage: store });
    assert.deepEqual(api.getRegistryCardMetaTagIds('image'), ['resolution', 'size', 'comfyui', 'prompt']);
    assert.deepEqual(api.getRegistryCardMetaTagIds('audio'), ['duration', 'size']);

    // 显式清空图片分类所有标签，应持久保存 []
    const resEmpty = api.setRegistryCardMetaTagIds('image', []);
    assert.equal(resEmpty.ok, true);
    assert.equal(api.getCacheSize(), 0, '偏好变更后失效虚拟滚动高度缓存');
    assert.deepEqual(api.getRegistryCardMetaTagIds('image'), []);
    const { api: reloaded } = await createSandbox({ category: 'image', storage: store });
    assert.deepEqual(reloaded.getRegistryCardMetaTagIds('image'), [], '重开后保留用户全不选的空数组 []');

    // 损坏 JSON 与非法值静默回退默认集
    const broken = await createSandbox({
        category: 'image',
        storage: createMemoryStorage({ asset_registry_card_meta_tags_v1: '{broken-json' }),
    });
    assert.deepEqual(broken.api.getRegistryCardMetaTagIds('image'), ['resolution', 'size', 'comfyui', 'prompt']);

    const invalidList = await createSandbox({
        category: 'image',
        storage: createMemoryStorage({
            asset_registry_card_meta_tags_v1: JSON.stringify({
                version: 1,
                categories: { image: ['unknown_tag'], video: 'not-an-array' },
            }),
        }),
    });
    assert.deepEqual(invalidList.api.getRegistryCardMetaTagIds('image'), ['resolution', 'size', 'comfyui', 'prompt']);
    assert.deepEqual(invalidList.api.getRegistryCardMetaTagIds('video'), ['resolution', 'duration', 'fps', 'size']);

    // 写入失败不伪装已保存，保留原内存态并报错
    const failBox = await createSandbox({
        category: 'image',
        storage: createMemoryStorage({}, { failWrite: true }),
    });
    const failed = failBox.api.toggleRegistryCardMetaTag('resolution', false);
    assert.equal(failed.ok, false);
    assert.equal(failBox.api.getSaveError(), '本地偏好保存失败');
    assert.ok(failBox.statuses.includes('本地偏好保存失败'));
    assert.deepEqual(
        failBox.api.getRegistryCardMetaTagIds('image'),
        ['resolution', 'size', 'comfyui', 'prompt'],
        '写入失败后内存态保持原值'
    );
});

test('方形/简洁/列表模式不回归，顶栏「标签显示」仅标准网格模式显示', async () => {
    const { api } = await createSandbox({ aspect: 'square', layout: 'grid', simple: false });
    const squareHtml = api.renderRegistryCard({
        id: 'sq-1', name: 'sq.png', kind: 'image', size: 512, created_at: '2026-12-01',
    });
    assert.ok(squareHtml.includes('class="registry-card-format"'), '方形模式保留独立格式角标');
    assert.ok(!squareHtml.includes('data-registry-card-format-inline'), '方形模式不注入标准模式行内格式');
    assert.equal(api.renderRegistryMetaTagsControl(), '', '方形模式隐藏标签显示控件');

    api.setAspect('original');
    const controlHtml = api.renderRegistryMetaTagsControl();
    assert.ok(controlHtml.includes('data-registry-meta-tags-toggle'), '标准网格模式渲染标签显示按钮');
    assert.ok(!controlHtml.includes('role="dialog"'), '标签面板不得使用 role="dialog"，避免被 floating-dismissal 捕获吞掉勾选点击');
    assert.ok(controlHtml.includes('role="region"'), '标签面板使用非模态 role="region" 语义');
    api.setLayout('list');
    assert.equal(api.renderRegistryMetaTagsControl(), '', '列表模式隐藏标签显示控件');
    api.setLayout('grid');
    api.setSimple(true);
    assert.equal(api.renderRegistryMetaTagsControl(), '', '简洁模式隐藏标签显示控件');
    const simpleHtml = api.renderRegistryCard({
        id: 'sp-1', name: 'sp.mp4', kind: 'video', size: 1024, created_at: '2026-12-01',
    });
    assert.ok(simpleHtml.includes('class="registry-card-format"'), '简洁模式保留独立格式角标');
    api.setSimple(false);
    const projectedPromptTags = api.registryCardMetaTagItems({
        id: 'pr-1',
        name: 'pr.png',
        kind: 'image',
        metadata: { generation: { has_prompt: true, comfyui: { source: 'gw-workflow' } } },
    }, 'image');
    assert.deepEqual(
        projectedPromptTags.map(tag => tag.text),
        ['ComfyUI', '提示词'],
        'view=card 仅投影 has_prompt:true 时仍显示「提示词」标签'
    );
});

test('共享入口与样式自证：syncRegistryCardsInPlace、虚拟滚动 cacheMode、深浅主题样式、node-files 与卫生分片', () => {
    const syncSrc = functionSource('syncRegistryCardsInPlace');
    const stdSyncSrc = functionSource('syncRegistryStandardCardInPlace');
    assert.ok(syncSrc.includes('registryCardFormatLabel(item)'), '局部更新复用统一格式判定（含 LUT）');
    assert.ok(syncSrc.includes('syncRegistryStandardCardInPlace(card, item)'), '局部更新调用标准模式卡片同步辅助函数');
    assert.ok(stdSyncSrc.includes('[data-registry-card-format-inline]'), '局部更新同步标准模式行内格式');
    assert.ok(stdSyncSrc.includes('renderRegistryCardMetaTagsHtml(item)'), '局部更新同步标准模式第二行元数据标签');
    assert.ok(syncSrc.includes('registryVirtualHeightCache.clear()'), '局部更新标签显隐变化时失效虚拟滚动缓存');

    const virtualLayoutSrc = functionSource('registryVirtualLayout');
    assert.ok(virtualLayoutSrc.includes('registryCardMetaTagsSignature()'), '虚拟滚动 cacheMode 包含当前分类已选标签签名');
    assert.ok(MANAGER.includes('function syncRegistryMetaTagsPanelDom()'), '提供面板 DOM 同步函数避免 loading 早退导致无法开合');

    assert.ok(CARD_CSS.includes('.registry-card-meta-tags'), '深色主题定义元数据标签样式');
    assert.ok(CARD_CSS.includes('.registry-meta-tags-panel'), '深色主题定义标签显示勾选面板样式');
    assert.ok(VAULT_CSS.includes('html[data-theme="light"] body.gw-signal.gw-page--asset-manager #assetManagerRoot .registry-meta-tags-panel'), '浅色主题适配标签显示勾选面板');
    assert.ok(VAULT_CSS.includes('.registry-card-meta-tag'), '浅色主题适配元数据标签');

    assert.ok(NODE_FILES.includes('tests/frontend/card-meta-tags.test.mjs'), '已登记 node-files.txt');
    assert.ok(existsSync(SHARD), '缺少 tests/hygiene/fixtures/admissions/issue-626.json');
    const shard = JSON.parse(readFileSync(SHARD, 'utf8'));
    assert.equal(shard.issue, 626);
    assert.ok(shard.files.includes('tests/frontend/qin-558-card-meta-tags.test.mjs'));
});
