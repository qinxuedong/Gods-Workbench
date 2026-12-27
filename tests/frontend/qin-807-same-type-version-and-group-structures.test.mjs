/**
 * Copyright 2026 qinxuedong (Gods-Workbench Authors)
 * SPDX-License-Identifier: FSL-1.1-Apache-2.0
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const REPO_ROOT = path.resolve(import.meta.dirname, '..', '..');
const ASSET_MANAGER_SOURCE = fs.readFileSync(
    path.join(REPO_ROOT, 'web/js/modules/asset-manager.js'),
    'utf8',
);
const COVERFLOW_SOURCE = fs.readFileSync(
    path.join(REPO_ROOT, 'web/js/modules/asset-manager/coverflow.js'),
    'utf8',
);

function extractFunction(source, name) {
    const patterns = [`async function ${name}(`, `function ${name}(`];
    let start = -1;
    for (const pattern of patterns) {
        start = source.indexOf(pattern);
        if (start >= 0) break;
    }
    assert.ok(start >= 0, `未找到函数：${name}`);
    const parenOpen = source.indexOf('(', start);
    assert.ok(parenOpen > start, `函数缺少参数括号：${name}`);
    let parenDepth = 0;
    let parenEnd = -1;
    let pQuote = '';
    let pEsc = false;
    for (let i = parenOpen; i < source.length; i += 1) {
        const ch = source[i];
        if (pQuote) {
            if (pEsc) { pEsc = false; continue; }
            if (ch === '\\') { pEsc = true; continue; }
            if (ch === pQuote) pQuote = '';
            continue;
        }
        if (ch === '\'' || ch === '"' || ch === '`') { pQuote = ch; continue; }
        if (ch === '(') parenDepth += 1;
        else if (ch === ')') {
            parenDepth -= 1;
            if (parenDepth === 0) { parenEnd = i; break; }
        }
    }
    assert.ok(parenEnd > parenOpen, `函数参数括号未闭合：${name}`);
    const open = source.indexOf('{', parenEnd);
    assert.ok(open > parenEnd, `函数缺少花括号：${name}`);
    let depth = 0;
    let quote = '';
    let escaped = false;
    for (let i = open; i < source.length; i += 1) {
        const ch = source[i];
        if (quote) {
            if (escaped) { escaped = false; continue; }
            if (ch === '\\') { escaped = true; continue; }
            if (ch === quote) quote = '';
            continue;
        }
        if (ch === '\'' || ch === '"' || ch === '`') { quote = ch; continue; }
        if (ch === '{') depth += 1;
        else if (ch === '}') {
            depth -= 1;
            if (depth === 0) return source.slice(start, i + 1);
        }
    }
    assert.fail(`函数未闭合：${name}`);
}

const STRUCTURE_FUNCTIONS = [
    'registryStructureAssetType',
    'isRegistryStructureActiveAsset',
    'areRegistryStructureSameTypeAssets',
    'registryStructureTypeDisplayName',
    'registryStructureMemberAsset',
    'registryStructureIsRenderable',
    'registryVersionStructuresForItems',
    'registryGroupStructuresForItems',
    'registryVersionStructureProjection',
    'registryGroupStructureProjection',
    'registryProjectedAssetItems',
    'refreshRegistryAssetStructures',
    'registryRelatedAssetIds',
    'registrySelectedAssetMap',
    'registrySelectionRelationState',
    'registryOwningStructures',
    'releaseRegistryStructureMembers',
    'renderRegistryStructureContextMenu',
    'createRegistryVersionStructure',
    'createRegistryGroupStructure',
    'runRegistryStructureAction',
    'registryGroupStructureMembers',
    'registryStructureCoverflowAsset',
    'registryStructureCoverflowAssets',
    'openRegistryStructureCoverflow',
    'openRegistryStructureReferenceCanvas',
    'openRegistryStructureReferenceCanvasDetail',
    'setRegistryVersionStructureCurrent',
    'registryVersionStructureMemberControl',
    'renderRegistryVersionStructureRemoveButton',
    'renderRegistryGroupStructureRemoveButton',
    'renderRegistryStructureCoverflowButton',
    'renderRegistryGroupStructureStack',
    'renderRegistryVersionStructureCard',
    'renderRegistryGroupStructureCard',
    'renderRegistryVersionStructureListRow',
    'renderRegistryGroupStructureListRow',
    'renderRegistrySelectionBar',
    'openRegistryStructureNonImageFallback',
].map(name => extractFunction(ASSET_MANAGER_SOURCE, name)).join('\n');

function buildRegistryContext(overrides = {}) {
    const statuses = [];
    const gwCalls = [];
    const dispatched = [];
    let renderCount = 0;
    const context = {
        registryAssets: [],
        registryAssetStructures: new Map(),
        registryAssetStructuresRevision: 1,
        registryAssetStructureRequestSeq: 0,
        registryRequestSeq: 1,
        REGISTRY_STRUCTURE_QUERY_CHUNK_SIZE: 50,
        registryStructureMutationId: '',
        registryStructureRemoveState: {open: false, structureId: '', busy: false, error: '', trigger: null},
        registrySelectedIds: new Set(),
        selectedRegistryAssetId: '',
        registryDetail: null,
        registrySelectionAnchorId: '',
        registryManageMode: false,
        registryBulkPanel: '',
        registryArchiveBusy: false,
        registryPdfBusy: false,
        detailViewerState: {open: false, source: 'registry'},
        registryVisualType(item = {}) {
            const raw = String(item?.visual_type || item?.category || item?.kind || '').trim().toLowerCase();
            if (raw === 'document') return 'text';
            if (['image', 'video', 'text', 'audio', 'model', 'font', 'other'].includes(raw)) return raw;
            const ext = String(item?.name || '').split('.').pop().toLowerCase();
            if (['png', 'jpg', 'jpeg', 'webp'].includes(ext)) return 'image';
            if (['mp4', 'mov', 'webm'].includes(ext)) return 'video';
            if (['md', 'txt', 'pdf', 'docx'].includes(ext)) return 'text';
            if (['mp3', 'wav', 'flac'].includes(ext)) return 'audio';
            if (['glb', 'obj', 'fbx'].includes(ext)) return 'model';
            if (['ttf', 'otf', 'woff2'].includes(ext)) return 'font';
            return 'other';
        },
        normalizeRegistryAsset: item => ({...item}),
        normalizeRegistryAssetStructure: (value = {}) => ({
            id: String(value.id || ''),
            structure_type: String(value.structure_type || value.kind || ''),
            current_asset_id: String(value.current_asset_id || ''),
            version: Number(value.version || 1),
            updated_at: String(value.updated_at || ''),
            members: Array.isArray(value.members) ? value.members.map((m, idx) => ({
                asset_id: String(m.asset_id || ''),
                sort_order: Number(m.sort_order ?? idx),
                asset: m.asset || {},
            })) : [],
        }),
        registryStructurePresentationKey: map => JSON.stringify([...map.keys()].sort()),
        registryCoverflowAsset: item => {
            const vt = context.registryVisualType(item);
            if (!['image', 'video'].includes(vt)) return null;
            return {id: item.id, kind: vt, mediaKind: vt, url: item.url || `/api/asset-registry/assets/${item.id}/media`, mediaSrc: item.url || `/api/asset-registry/assets/${item.id}/media`, backdropSrc: '', name: item.name};
        },
        registryAssetTypeLabel: item => ({image: '图片', video: 'MP4 视频', text: 'Markdown 文档', audio: 'WAV 音频', model: 'GLB 模型', font: 'OTF 字体'}[context.registryVisualType(item)] || '文件'),
        assetFileExtension: item => String(item?.name || '').includes('.') ? String(item.name).split('.').pop().toLowerCase() : '',
        registryAssetTypeIcon: item => ({image: 'image', video: 'film', text: 'file-text', audio: 'file-audio', model: 'box', font: 'type'}[context.registryVisualType(item)] || 'file'),
        registryMediaAspectStyle: () => '',
        registrySourceNames: () => ['默认库'],
        registryRootIsOffline: () => false,
        assetThumb: item => `<span data-thumb-kind="${context.registryVisualType(item)}">${item.name || ''}</span>`,
        deferRegistryPreviewThumb: html => html,
        escapeHtml: value => String(value ?? ''),
        escapeAttr: value => String(value ?? ''),
        formatFileSize: bytes => `${Number(bytes || 0)} B`,
        formatDate: () => '2026-12-27',
        renderRegistryBulkPanel: () => '',
        registrySelectedAssets: () => context.registryAssets.filter(item => context.registrySelectedIds.has(item.id)),
        selectedRegistryCustomGroupIds: () => [],
        captureRegistrySessionSelection() {},
        closeRegistryStructureMenu() {},
        reloadRegistryAssetStructure: async () => null,
        apiJsonResponse: async value => value,
        assetManagerApi: {},
        gwCall(mod, fn, ...args) { gwCalls.push({mod, fn, args}); },
        setStatus(msg) { statuses.push(String(msg || '')); },
        render() { renderCount += 1; },
        window: {
            dispatchEvent(ev) { dispatched.push(ev); },
        },
        CustomEvent: class { constructor(type, init = {}) { this.type = type; this.detail = init.detail; } },
        document: {
            activeElement: null,
            querySelector: () => null,
        },
        requestAnimationFrame: fn => fn(),
        statuses,
        gwCalls,
        dispatched,
        getRenderCount: () => renderCount,
        ...overrides,
    };
    vm.createContext(context);
    vm.runInContext(STRUCTURE_FUNCTIONS, context, {filename: 'asset-manager.structure-slice.js'});
    return context;
}

test('AC1: 所有同类型活跃素材（视频/文档/音频/模型/字体/图片/其他）可合并，混选或含非活跃成员被拒绝', () => {
    const ctx = buildRegistryContext();
    const types = [
        [{id: 'i1', kind: 'image', status: 'active'}, {id: 'i2', kind: 'image'}],
        [{id: 'v1', kind: 'video', status: 'active'}, {id: 'v2', kind: 'video'}],
        [{id: 'd1', kind: 'document', status: 'active'}, {id: 'd2', kind: 'text', status: 'active'}],
        [{id: 'a1', kind: 'audio', status: 'active'}, {id: 'a2', kind: 'audio'}],
        [{id: 'm1', kind: 'model', status: 'active'}, {id: 'm2', kind: 'model'}],
        [{id: 'f1', kind: 'font', status: 'active'}, {id: 'f2', kind: 'font'}],
        [{id: 'o1', kind: 'other', status: 'active'}, {id: 'o2', kind: 'other'}],
    ];
    for (const pair of types) {
        assert.equal(ctx.areRegistryStructureSameTypeAssets(pair), true, `同类型 ${pair[0].kind} 应允许合并`);
    }
    // 混选不同类型禁用
    assert.equal(ctx.areRegistryStructureSameTypeAssets([{id: 'i1', kind: 'image'}, {id: 'v1', kind: 'video'}]), false);
    assert.equal(ctx.areRegistryStructureSameTypeAssets([{id: 'v1', kind: 'video'}, {id: 'a1', kind: 'audio'}]), false);
    // 单选与非活跃成员禁用
    assert.equal(ctx.areRegistryStructureSameTypeAssets([{id: 'v1', kind: 'video'}]), false);
    assert.equal(ctx.areRegistryStructureSameTypeAssets([{id: 'v1', kind: 'video'}, {id: 'v2', kind: 'video', archived: true}]), false);
    assert.equal(ctx.areRegistryStructureSameTypeAssets([{id: 'v1', kind: 'video'}, {id: 'v2', kind: 'video', hidden: true}]), false);
});

test('AC1/AC2: 创建入口对混选直接抛错不发请求，同类型视频/文档可创建且文案去图片硬编码', async () => {
    const calls = [];
    const ctx = buildRegistryContext({
        registryAssets: [
            {id: 'v1', kind: 'video', name: 'shot1.mp4', size: 1024},
            {id: 'v2', kind: 'video', name: 'shot2.mp4', size: 2048},
            {id: 'd1', kind: 'document', name: 'script_v1.md', size: 512},
            {id: 'd2', kind: 'document', name: 'script_v2.md', size: 640},
            {id: 'i1', kind: 'image', name: 'frame.png', size: 800},
        ],
        assetManagerApi: {
            createAssetStructure: async payload => {
                calls.push(payload);
                return {
                    structure: {
                        id: `strc_${payload.kind}_${calls.length}`,
                        structure_type: payload.kind,
                        current_asset_id: payload.current_asset_id,
                        version: 1,
                        members: payload.asset_ids.map((asset_id, sort_order) => ({
                            asset_id,
                            sort_order,
                            asset: ctx.registryAssets.find(item => item.id === asset_id),
                        })),
                    },
                };
            },
        },
    });

    // 混选直接调用抛错且不发 API 请求
    await assert.rejects(() => ctx.createRegistryVersionStructure(['i1', 'v1']), /仅支持至少两项同类型素材/);
    await assert.rejects(() => ctx.createRegistryGroupStructure(['i1', 'd1']), /仅支持至少两项同类型素材/);
    assert.equal(calls.length, 0);

    // 同类型视频合并为版本结构
    await ctx.createRegistryVersionStructure(['v1', 'v2']);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].kind, 'version');
    assert.match(ctx.statuses.at(-1), /已合并 2 项视频素材为版本结构/);

    // 同类型文档合并为组结构
    await ctx.createRegistryGroupStructure(['d1', 'd2']);
    assert.equal(calls.length, 2);
    assert.equal(calls[1].kind, 'group');
    assert.match(ctx.statuses.at(-1), /已合并 2 项文档素材为组结构/);
});

test('AC2: 右键菜单与底部批量栏混选禁用提示「仅支持至少两项同类型素材」，关联结构仍支持混选', () => {
    const ctx = buildRegistryContext({
        registryAssets: [
            {id: 'i1', kind: 'image', name: 'a.png', size: 100},
            {id: 'v1', kind: 'video', name: 'b.mp4', size: 200},
            {id: 'v2', kind: 'video', name: 'c.mp4', size: 300},
        ],
    });
    // 混选：图片 + 视频
    ctx.registrySelectedIds.add('i1');
    ctx.registrySelectedIds.add('v1');
    const mixedBar = ctx.renderRegistrySelectionBar(null);
    assert.match(mixedBar, /data-registry-structure-merge="version"[^>]*disabled[^>]*title="仅支持至少两项同类型素材"/);
    assert.match(mixedBar, /data-registry-structure-merge="group"[^>]*disabled[^>]*title="仅支持至少两项同类型素材"/);
    assert.doesNotMatch(mixedBar, /data-registry-relate="relation"[^>]*disabled/);
    assert.doesNotMatch(mixedBar, /仅支持至少两张已选图片/);

    const mixedMenu = ctx.renderRegistryStructureContextMenu(['i1', 'v1'], {sameTypeMergeable: false});
    assert.match(mixedMenu, /仅支持至少两项同类型素材/);
    assert.doesNotMatch(mixedMenu, /仅支持图片素材/);

    // 同类型视频：版本/组均启用
    ctx.registrySelectedIds.clear();
    ctx.registrySelectedIds.add('v1');
    ctx.registrySelectedIds.add('v2');
    const videoBar = ctx.renderRegistrySelectionBar(null);
    assert.doesNotMatch(videoBar, /data-registry-structure-merge="version"[^>]*disabled/);
    assert.doesNotMatch(videoBar, /data-registry-structure-merge="group"[^>]*disabled/);
});

test('AC3: 非图片结构冷读拉取、卡片/列表渲染与成员归档降级，以及参考画布双入口安全降级', async () => {
    const queriedIds = [];
    const v1 = {id: 'v1', kind: 'video', name: 'cut_a.mp4', status: 'active', size: 2048};
    const v2 = {id: 'v2', kind: 'video', name: 'cut_b.mp4', status: 'active', size: 4096};
    const d1 = {id: 'd1', kind: 'document', name: 'outline_1.md', status: 'active', size: 512};
    const d2 = {id: 'd2', kind: 'document', name: 'outline_2.md', status: 'active', size: 768};
    const ctx = buildRegistryContext({
        registryAssets: [v1, v2, d1, d2],
        assetManagerApi: {
            listAssetStructures: async ids => {
                queriedIds.push(...ids);
                return {
                    revision: 5,
                    items: [
                        {id: 'strc_v', structure_type: 'version', current_asset_id: 'v1', version: 2, members: [{asset_id: 'v1', sort_order: 0, asset: v1}, {asset_id: 'v2', sort_order: 1, asset: v2}]},
                        {id: 'strc_d', structure_type: 'group', current_asset_id: 'd1', version: 3, members: [{asset_id: 'd1', sort_order: 0, asset: d1}, {asset_id: 'd2', sort_order: 1, asset: d2}]},
                        // 脏混型结构必须被 registryStructureIsRenderable 拦截
                        {id: 'strc_bad', structure_type: 'group', current_asset_id: 'v1', version: 1, members: [{asset_id: 'v1', sort_order: 0, asset: v1}, {asset_id: 'd1', sort_order: 1, asset: d1}]},
                    ],
                };
            },
        },
    });

    const changed = await ctx.refreshRegistryAssetStructures({requestId: 1});
    assert.equal(changed, true);
    assert.deepEqual(queriedIds.sort(), ['d1', 'd2', 'v1', 'v2']);
    assert.equal(ctx.registryAssetStructures.has('strc_v'), true);
    assert.equal(ctx.registryAssetStructures.has('strc_d'), true);
    assert.equal(ctx.registryAssetStructures.has('strc_bad'), false);

    // 卡片与列表行渲染必须携带实际 asset-type-<visualType>，且无图片硬编码
    const projected = ctx.registryProjectedAssetItems(ctx.registryAssets);
    assert.equal(projected.length, 2);
    const vCard = ctx.renderRegistryVersionStructureCard(projected[0]);
    const dCard = ctx.renderRegistryGroupStructureCard(projected[1]);
    assert.match(vCard, /asset-type-video/);
    assert.doesNotMatch(vCard, /asset-type-image/);
    assert.match(dCard, /asset-type-text/);
    assert.match(dCard, /文档组/);
    assert.match(dCard, /2 项/);
    assert.doesNotMatch(dCard, /图片组|张图片/);

    // 双击非图片版本结构与直接派发底层参考画布入口均降级为普通详情预览，不传 referenceCanvasMode: true
    ctx.openRegistryStructureReferenceCanvas('strc_v', null);
    assert.equal(ctx.dispatched.length, 0);
    assert.equal(ctx.gwCalls.length, 1);
    assert.equal(ctx.gwCalls[0].fn, 'showDetailPreview');
    assert.equal(ctx.gwCalls[0].args[2]?.referenceCanvasMode, undefined);

    ctx.openRegistryStructureReferenceCanvasDetail({structureId: 'strc_v', assetIds: ['v1', 'v2'], currentAssetId: 'v1'});
    assert.equal(ctx.gwCalls.length, 2);
    assert.equal(ctx.gwCalls[1].fn, 'showDetailPreview');
    assert.equal(ctx.gwCalls[1].args[2]?.referenceCanvasMode, undefined);

    // 成员归档后结构自动降级不渲染
    const archivedStructure = {
        ...ctx.registryAssetStructures.get('strc_v'),
        members: [
            {asset_id: 'v1', sort_order: 0, asset: v1},
            {asset_id: 'v2', sort_order: 1, asset: {...v2, status: 'archived'}},
        ],
    };
    assert.equal(ctx.registryStructureIsRenderable(archivedStructure), false);
});

test('AC3: 真实加载 coverflow.js 验证非图片组占位渲染、单图编辑器拦截与无障碍标签去硬编码', () => {
    function createEl(tag) {
        const el = {
            tagName: tag.toUpperCase(),
            className: '',
            dataset: {},
            style: {
                _props: {},
                setProperty(k, v) { this._props[k] = v; },
                removeProperty(k) { delete this._props[k]; },
            },
            attrs: {},
            children: [],
            listeners: {},
            hidden: false,
            disabled: false,
            tabIndex: 0,
            textContent: '',
            clientWidth: 800,
            clientHeight: 600,
            isConnected: true,
            classList: {
                _set: new Set(),
                add(...cls) { cls.forEach(c => this._set.add(c)); },
                remove(...cls) { cls.forEach(c => this._set.delete(c)); },
                toggle(c, f) { if (f === undefined) { this._set.has(c) ? this._set.delete(c) : this._set.add(c); } else if (f) this._set.add(c); else this._set.delete(c); },
                contains(c) { return this._set.has(c); },
            },
            setAttribute(k, v) { this.attrs[k] = String(v); if (k === 'hidden') this.hidden = true; },
            removeAttribute(k) { delete this.attrs[k]; if (k === 'hidden') this.hidden = false; },
            getAttribute(k) { return this.attrs[k] ?? null; },
            append(...nodes) {
                nodes.forEach(node => {
                    if (node && typeof node === 'object') {
                        node.parentNode = this;
                        this.children.push(node);
                    }
                });
            },
            replaceChildren(...nodes) { this.children = []; this.append(...nodes); },
            remove() {
                if (this.parentNode) {
                    this.parentNode.children = this.parentNode.children.filter(c => c !== this);
                }
            },
            addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); },
            removeEventListener(type, fn) { this.listeners[type] = (this.listeners[type] || []).filter(f => f !== fn); },
            closest(sel) {
                if (sel === '[data-gw-coverflow-slide]' && this.dataset.gwCoverflowSlide !== undefined) return this;
                return this.parentNode?.closest?.(sel) || null;
            },
            querySelector(sel) {
                for (const child of this.children) {
                    if (sel === '[data-gw-coverflow-action="close"]' && child.dataset.gwCoverflowAction === 'close') return child;
                    const nested = child.querySelector?.(sel);
                    if (nested) return nested;
                }
                return null;
            },
            focus() {},
            get childElementCount() { return this.children.length; },
        };
        return el;
    }

    const windowListeners = {};
    const emittedEvents = [];
    const body = createEl('body');
    const doc = {
        body,
        activeElement: null,
        createElement: tag => createEl(tag),
        createElementNS: (_ns, tag) => createEl(tag),
        addEventListener() {},
        removeEventListener() {},
        elementFromPoint: () => null,
    };
    const sandbox = {
        window: {
            location: {href: 'http://127.0.0.1:2077/static/pages/asset-manager.html'},
            addEventListener(type, fn) { (windowListeners[type] ||= []).push(fn); },
            removeEventListener(type, fn) { windowListeners[type] = (windowListeners[type] || []).filter(f => f !== fn); },
            dispatchEvent(ev) {
                emittedEvents.push(ev);
                (windowListeners[ev.type] || []).forEach(fn => fn(ev));
            },
        },
        document: doc,
        Element: class {},
        CustomEvent: class { constructor(type, init = {}) { this.type = type; this.detail = init.detail; } },
        ResizeObserver: class { observe() {} disconnect() {} },
        requestAnimationFrame: fn => fn(),
        cancelAnimationFrame() {},
        URL,
        Date,
        Math,
        Number,
        String,
        Boolean,
        Array,
        Object,
        Set,
        Map,
        console,
    };
    vm.createContext(sandbox);
    vm.runInContext(COVERFLOW_SOURCE, sandbox, {filename: 'coverflow.js'});

    // 1. 通用看板（不带 allowNonVisual）仍过滤非视觉素材
    sandbox.window.dispatchEvent(new sandbox.CustomEvent('gw:asset-coverflow-open', {
        detail: {
            mode: 'fullscreen',
            source: 'registry',
            scope: 'board',
            assets: [{id: 'doc-raw', kind: 'text', name: 'note.md', url: '/api/asset-registry/assets/doc-raw/media'}],
        },
    }));
    const boardEmptyStatus = emittedEvents.find(ev => ev.type === 'gw:asset-coverflow-status');
    assert.match(boardEmptyStatus?.detail?.message || '', /当前素材范围没有可展示的素材/);

    // 2. 非图片组结构（带 allowNonVisual: true）正常渲染占位卡与音频播放器，且拦截单图编辑器事件
    emittedEvents.length = 0;
    sandbox.window.dispatchEvent(new sandbox.CustomEvent('gw:asset-coverflow-open', {
        detail: {
            mode: 'fullscreen',
            source: 'registry',
            scope: 'group',
            structureId: 'strc_audio',
            assets: [
                {id: 'a1', kind: 'audio', visualType: 'audio', allowNonVisual: true, typeLabel: 'WAV 音频', fileExt: 'WAV', iconName: 'file-audio', sizeLabel: '2 MB', name: 'bgm_1.wav', url: '/api/asset-registry/assets/a1/media'},
                {id: 'a2', kind: 'audio', visualType: 'audio', allowNonVisual: true, typeLabel: 'WAV 音频', fileExt: 'WAV', iconName: 'file-audio', sizeLabel: '3 MB', name: 'bgm_2.wav', url: '/api/asset-registry/assets/a2/media'},
            ],
            currentAssetId: 'a1',
        },
    }));
    const overlay = body.children.at(-1);
    assert.ok(overlay, '应挂载 Coverflow 全屏浮层');
    const surface = overlay.children[0];
    assert.equal(surface.getAttribute('aria-label'), 'Coverflow 素材查看器');

    // 遍历查找占位卡、audio 播放器、前后翻页无障碍标签及工具栏隐藏态
    const flat = [];
    const walk = node => { flat.push(node); (node.children || []).forEach(walk); };
    walk(surface);
    assert.ok(flat.some(n => n.className.includes('gw-coverflow-file-card')), '非图片组应渲染类型占位卡片');
    assert.ok(flat.some(n => n.tagName === 'AUDIO'), '音频组占位卡应包含原生 audio 播放器');
    assert.ok(flat.some(n => n.className.includes('gw-coverflow-filmstrip-placeholder')), '胶片条应渲染非图片占位图标');
    assert.equal(flat.find(n => n.className.includes('gw-coverflow-previous'))?.getAttribute('aria-label'), '上一项素材');
    assert.equal(flat.find(n => n.className.includes('gw-coverflow-next'))?.getAttribute('aria-label'), '下一项素材');
    assert.equal(flat.find(n => n.className.includes('gw-coverflow-tools'))?.hidden, true);

    // 触发双击：必须拦截单图编辑器事件派发，不把非图片资产送入 coverflow-bridge
    const stage = flat.find(n => n.className === 'gw-coverflow-stage');
    const slide = flat.find(n => n.dataset?.gwCoverflowSlide !== undefined);
    (stage.listeners.dblclick || []).forEach(fn => fn({detail: 2, target: slide, clientX: 0, clientY: 0}));
    assert.equal(emittedEvents.some(ev => ev.type === 'gw:asset-coverflow-request-edit'), false);
    assert.ok(emittedEvents.some(ev => ev.type === 'gw:asset-coverflow-status' && /不能进入单图编辑器/.test(ev.detail?.message || '')));
});
