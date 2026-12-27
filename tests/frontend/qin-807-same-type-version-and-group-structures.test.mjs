// Copyright 2026 qinxuedong (Gods-Workbench Authors)
// SPDX-License-Identifier: FSL-1.1-Apache-2.0

/**
 * QIN-807 行为契约测试：多选素材「合并为版本结构 / 合并为组结构」放开至所有同类型活跃素材。
 *
 * 严格遵循 GW-DoD-v1 §4.2：通过 `createAssetViewHost()` 与原生动态 `import()` 真实加载
 * `web/js/modules/asset-manager.js` 与 `web/js/modules/asset-manager/coverflow.js`，
 * 不使用源码切片、`node:vm` 或核心判定替身。
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createAssetViewHost, wait } from './qin-602-asset-view-harness.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '../..');

function installTimerGuard() {
    const origSetInterval = globalThis.setInterval;
    const origSetTimeout = globalThis.setTimeout;
    const intervals = new Set();
    const timeouts = new Set();
    globalThis.setInterval = (...args) => {
        const handle = origSetInterval(...args);
        handle?.unref?.();
        intervals.add(handle);
        return handle;
    };
    globalThis.setTimeout = (fn, delay, ...rest) => {
        const handle = origSetTimeout(fn, delay, ...rest);
        if (Number(delay) >= 1000) handle?.unref?.();
        timeouts.add(handle);
        return handle;
    };
    return () => {
        for (const h of intervals) clearInterval(h);
        for (const h of timeouts) clearTimeout(h);
        globalThis.setInterval = origSetInterval;
        globalThis.setTimeout = origSetTimeout;
    };
}

function patchStubNodeForCoverflow(doc) {
    const proto = Object.getPrototypeOf(doc.body);
    if (proto && typeof proto.append !== 'function') {
        proto.append = function append(...nodes) {
            for (const node of nodes) {
                if (node == null) continue;
                if (typeof node === 'string') {
                    this.textContent = `${this.textContent || ''}${node}`;
                } else {
                    this.appendChild(node);
                }
            }
        };
    }
    if (proto && typeof proto.prepend !== 'function') {
        proto.prepend = function prepend(...nodes) {
            for (const node of nodes) {
                if (node != null && typeof node !== 'string') this.appendChild(node);
            }
        };
    }
    if (proto && typeof proto.remove !== 'function') {
        proto.remove = function remove() {
            if (this.parentNode && typeof this.parentNode.removeChild === 'function') {
                this.parentNode.removeChild(this);
            }
        };
    }
}

function makeAsset(overrides = {}) {
    const id = overrides.id || 'ast_001';
    return {
        id,
        asset_id: id,
        name: 'sample.png',
        kind: 'image',
        status: 'active',
        size_bytes: 1024,
        created_at: 1700000000,
        updated_at: 1700000000,
        storage_root_id: 'root_1',
        stored_name: overrides.name || 'sample.png',
        ...overrides,
    };
}

function makeStructureFetch(store) {
    return async (url, options = {}) => {
        const target = String(url || '');
        const method = String(options?.method || 'GET').toUpperCase();
        const jsonResponse = (data, status = 200) => ({
            status,
            ok: status >= 200 && status < 300,
            json: async () => data,
            text: async () => JSON.stringify(data),
        });
        if (target.includes('/api/asset-registry/asset-structures')) {
            if (method === 'POST') {
                const body = JSON.parse(options.body || '{}');
                store.postCount += 1;
                store.revision += 1;
                const sid = `strc_${String(store.postCount).padStart(4, '0')}`;
                const st = {
                    id: sid,
                    kind: body.kind,
                    current_asset_id: body.current_asset_id,
                    version: 1,
                    updated_at: '2026-12-27T01:00:00Z',
                    members: (body.asset_ids || []).map((assetId, idx) => ({
                        asset_id: assetId,
                        sort_order: idx,
                    })),
                };
                store.structures.set(sid, st);
                return jsonResponse({ structure: st, revision: store.revision });
            }
            if (method === 'GET') {
                return jsonResponse({
                    items: [...store.structures.values()],
                    revision: store.revision,
                });
            }
            if (method === 'DELETE') {
                const sid = target.split('/asset-structures/')[1]?.split('?')[0] || '';
                store.structures.delete(sid);
                store.revision += 1;
                return jsonResponse({ deleted: true, revision: store.revision });
            }
        }
        return jsonResponse({ items: [], total: 0, revision: 1 });
    };
}

test('QIN-807 AC1 & B1：真实模块统一同类型活跃判定，拒绝空壳/幽灵/非活跃/混选素材', async () => {
    const restoreTimers = installTimerGuard();
    const host = await createAssetViewHost({ tab: null });
    try {
        const { main } = host;

        const sameTypePairs = [
            [makeAsset({ id: 'i1', name: 'a.png', kind: 'image' }), makeAsset({ id: 'i2', name: 'b.webp', kind: 'image' })],
            [makeAsset({ id: 'v1', name: 'a.mp4', kind: 'video' }), makeAsset({ id: 'v2', name: 'b.mov', kind: 'video' })],
            [makeAsset({ id: 'd1', name: 'a.md', kind: 'document' }), makeAsset({ id: 'd2', name: 'b.txt', kind: 'text' })],
            [makeAsset({ id: 'a1', name: 'a.wav', kind: 'audio' }), makeAsset({ id: 'a2', name: 'b.mp3', kind: 'audio' })],
            [makeAsset({ id: 'm1', name: 'a.glb', kind: 'model' }), makeAsset({ id: 'm2', name: 'b.blend', kind: 'model' })],
            [makeAsset({ id: 'f1', name: 'a.otf', kind: 'font' }), makeAsset({ id: 'f2', name: 'b.ttf', kind: 'font' })],
            [makeAsset({ id: 'o1', name: 'a.zip', kind: 'other' }), makeAsset({ id: 'o2', name: 'b.zip', kind: 'other' })],
        ];
        for (const pair of sameTypePairs) {
            assert.equal(main.areRegistryStructureSameTypeAssets(pair), true, `同类型活跃素材应可合并：${pair[0].name}`);
        }

        // 缺失 status 但具备真实元数据且未归档/未隐藏的本地素材同样活跃
        assert.equal(
            main.isRegistryStructureActiveAsset({ id: 'v_nostatus', name: 'clip.mp4', kind: 'video' }),
            true,
        );

        // B1 反回归：undefined / null / 空对象 / 仅含 id 的空壳 / 合成占位对象绝不可被兜底判为 other 活跃素材
        for (const bad of [
            undefined,
            null,
            {},
            { id: 'ast_ghost_001' },
            { id: 'ast_ghost_001', asset_id: 'ast_ghost_001', __synthetic_placeholder: true },
        ]) {
            assert.equal(main.registryStructureAssetType(bad), '', `空壳或无效对象必须返回空类型: ${JSON.stringify(bad)}`);
            assert.equal(main.isRegistryStructureActiveAsset(bad), false, `空壳或无效对象必须判为非活跃: ${JSON.stringify(bad)}`);
        }

        const realZip = makeAsset({ id: 'o1', name: 'a.zip', kind: 'other' });
        assert.equal(main.areRegistryStructureSameTypeAssets([undefined, undefined]), false);
        assert.equal(main.areRegistryStructureSameTypeAssets([realZip, undefined]), false);
        assert.equal(main.areRegistryStructureSameTypeAssets([realZip, { id: 'ast_ghost' }]), false);

        // 混选、单选、归档、隐藏、非 active 状态均拒绝
        assert.equal(main.areRegistryStructureSameTypeAssets([sameTypePairs[0][0], sameTypePairs[1][0]]), false);
        assert.equal(main.areRegistryStructureSameTypeAssets([sameTypePairs[1][0]]), false);
        assert.equal(main.areRegistryStructureSameTypeAssets([
            makeAsset({ id: 'v1', name: 'a.mp4', kind: 'video' }),
            makeAsset({ id: 'v2', name: 'b.mp4', kind: 'video', archived: true }),
        ]), false);
        assert.equal(main.areRegistryStructureSameTypeAssets([
            makeAsset({ id: 'd1', name: 'a.md', kind: 'document' }),
            makeAsset({ id: 'd2', name: 'b.md', kind: 'document', hidden: true }),
        ]), false);
        assert.equal(main.areRegistryStructureSameTypeAssets([
            makeAsset({ id: 'a1', name: 'a.wav', kind: 'audio' }),
            makeAsset({ id: 'a2', name: 'b.wav', kind: 'audio', status: 'deleted' }),
        ]), false);
    } finally {
        host.dispose();
        restoreTimers();
    }
});

test('QIN-807 AC1/AC2 & B1：直接创建入口拦截幽灵/非活跃/混选且零 POST，同类型视频/文档正常创建并去图片文案', async () => {
    const restoreTimers = installTimerGuard();
    const store = { postCount: 0, revision: 1, structures: new Map() };
    const host = await createAssetViewHost({ tab: null, fetchImpl: makeStructureFetch(store) });
    try {
        const { main } = host;
        const assets = [
            makeAsset({ id: 'img_1', name: 'hero.png', kind: 'image', size_bytes: 2048 }),
            makeAsset({ id: 'vid_1', name: 'shot_01.mp4', kind: 'video', size_bytes: 102400 }),
            makeAsset({ id: 'vid_2', name: 'shot_02.mp4', kind: 'video', size_bytes: 204800 }),
            makeAsset({ id: 'vid_arch', name: 'shot_old.mp4', kind: 'video', status: 'archived' }),
            makeAsset({ id: 'doc_1', name: 'notes_v1.md', kind: 'document', size_bytes: 33 }),
            makeAsset({ id: 'doc_2', name: 'notes_v2.md', kind: 'document', size_bytes: 66 }),
            makeAsset({ id: 'doc_hidden', name: 'notes_h.md', kind: 'document', hidden: true }),
            makeAsset({ id: 'zip_1', name: 'pack.zip', kind: 'other', size_bytes: 4096 }),
        ];
        main.setRegistryAssets(assets.map(item => main.normalizeRegistryAsset(item)));

        // B1：幽灵 ID、真实 other + 幽灵 ID、混选、归档、隐藏、单选均抛错且零 POST
        for (const badIds of [
            ['ast_ghost_001', 'ast_ghost_002'],
            ['zip_1', 'ast_ghost_001'],
            ['img_1', 'vid_1'],
            ['vid_1', 'vid_arch'],
            ['doc_1', 'doc_hidden'],
            ['vid_1'],
        ]) {
            await assert.rejects(
                () => main.createRegistryVersionStructure(badIds),
                /仅支持至少两项同类型素材/,
                `版本结构创建入口应拒绝 ${JSON.stringify(badIds)}`,
            );
            await assert.rejects(
                () => main.createRegistryGroupStructure(badIds),
                /仅支持至少两项同类型素材/,
                `组结构创建入口应拒绝 ${JSON.stringify(badIds)}`,
            );
        }
        assert.equal(store.postCount, 0, '非法输入绝不能发起任何 POST /asset-structures 请求');

        // 正常同类型视频合并为版本结构
        await main.createRegistryVersionStructure(['vid_1', 'vid_2']);
        assert.equal(store.postCount, 1);
        assert.equal(main.registryAssetStructures.size, 1);

        // 正常同类型文档合并为组结构
        await main.createRegistryGroupStructure(['doc_1', 'doc_2']);
        assert.equal(store.postCount, 2);
        assert.equal(main.registryAssetStructures.size, 2);
    } finally {
        host.dispose();
        restoreTimers();
    }
});

test('QIN-807 AC2：右键菜单、底部批量栏与解除弹窗去图片硬编码，混选提示统一且保留关联跨类型能力', async () => {
    const restoreTimers = installTimerGuard();
    const host = await createAssetViewHost({ tab: null });
    try {
        const { main } = host;
        const assets = [
            makeAsset({ id: 'img_1', name: 'hero.png', kind: 'image' }),
            makeAsset({ id: 'vid_1', name: 'shot_01.mp4', kind: 'video' }),
            makeAsset({ id: 'vid_2', name: 'shot_02.mp4', kind: 'video' }),
        ].map(item => main.normalizeRegistryAsset(item));
        main.setRegistryAssets(assets);

        // 混选：版本与组均禁用并提示「仅支持至少两项同类型素材」，关联结构仍可用
        const mixedMenu = main.renderRegistryStructureContextMenu(['img_1', 'vid_1'], {
            sameTypeMergeable: false,
            owning: { version: null, group: null },
            related: false,
        });
        assert.match(mixedMenu, /data-registry-structure-create="version"[^>]*disabled/);
        assert.match(mixedMenu, /data-registry-structure-create="group"[^>]*disabled/);
        assert.match(mixedMenu, /仅支持至少两项同类型素材/);
        assert.doesNotMatch(mixedMenu, /仅支持图片素材/);
        assert.match(mixedMenu, /data-registry-structure-create="relation"/);
        assert.doesNotMatch(mixedMenu, /data-registry-structure-create="relation"[^>]*disabled/);

        main.registrySelectedIds.clear();
        main.registrySelectedIds.add('img_1');
        main.registrySelectedIds.add('vid_1');
        const mixedBar = main.renderRegistrySelectionBar();
        assert.match(mixedBar, /data-registry-structure-merge="version"[^>]*disabled[^>]*title="仅支持至少两项同类型素材"/);
        assert.match(mixedBar, /data-registry-structure-merge="group"[^>]*disabled[^>]*title="仅支持至少两项同类型素材"/);
        assert.doesNotMatch(mixedBar, /仅支持至少两张已选图片/);

        // 同类型视频多选：版本与组均启用
        main.registrySelectedIds.clear();
        main.registrySelectedIds.add('vid_1');
        main.registrySelectedIds.add('vid_2');
        const videoBar = main.renderRegistrySelectionBar();
        assert.match(videoBar, /data-registry-structure-merge="version"/);
        assert.doesNotMatch(videoBar, /data-registry-structure-merge="version"[^>]*disabled/);
        assert.match(videoBar, /data-registry-structure-merge="group"/);
        assert.doesNotMatch(videoBar, /data-registry-structure-merge="group"[^>]*disabled/);

        // 解除弹窗去「图片」硬编码
        const groupStruct = main.normalizeRegistryAssetStructure({
            id: 'strc_vid_grp',
            kind: 'group',
            current_asset_id: 'vid_1',
            version: 1,
            members: [
                { asset_id: 'vid_1', sort_order: 0 },
                { asset_id: 'vid_2', sort_order: 1 },
            ],
        });
        main.registryAssetStructures.set(groupStruct.id, groupStruct);
        main.openRegistryStructureRemoveDialog(groupStruct.id);
        const dialogHtml = host.document.getElementById('registryStructureRemoveOverlay')?.innerHTML || '';
        assert.match(dialogHtml, /共 2 项素材/);
        assert.doesNotMatch(dialogHtml, /图片/);
    } finally {
        host.dispose();
        restoreTimers();
    }
});

test('QIN-807 AC3 & B2/B3：非图片结构冷读保留真实字节大小、卡片/列表渲染正确，成员消失或归档立即降级无幽灵项', async () => {
    const restoreTimers = installTimerGuard();
    const host = await createAssetViewHost({ tab: null });
    try {
        const { main } = host;
        const zip1 = main.normalizeRegistryAsset(makeAsset({ id: 'zip_1', name: 'pack_a.zip', kind: 'other', size_bytes: 33 }));
        const zip2 = main.normalizeRegistryAsset(makeAsset({ id: 'zip_2', name: 'pack_b.zip', kind: 'other', size_bytes: 8044 }));
        const doc1 = main.normalizeRegistryAsset(makeAsset({ id: 'doc_1', name: 'script_v1.md', kind: 'document', size_bytes: 33 }));
        const doc2 = main.normalizeRegistryAsset(makeAsset({ id: 'doc_2', name: 'script_v2.md', kind: 'document', size_bytes: 8044 }));
        main.setRegistryAssets([zip1, zip2, doc1, doc2]);

        // 模拟真实后端仅返回 { asset_id, sort_order }（不含 member.asset）
        const otherGroup = main.normalizeRegistryAssetStructure({
            id: 'strc_other_grp',
            kind: 'group',
            current_asset_id: 'zip_1',
            version: 1,
            members: [
                { asset_id: 'zip_1', sort_order: 0 },
                { asset_id: 'zip_2', sort_order: 1 },
            ],
        });
        const docVersion = main.normalizeRegistryAssetStructure({
            id: 'strc_doc_ver',
            kind: 'version',
            current_asset_id: 'doc_1',
            version: 1,
            members: [
                { asset_id: 'doc_1', sort_order: 0 },
                { asset_id: 'doc_2', sort_order: 1 },
            ],
        });
        main.registryAssetStructures.set(otherGroup.id, otherGroup);
        main.registryAssetStructures.set(docVersion.id, docVersion);

        // B3：真实大小不被合成占位 size: 0 覆盖
        const resolvedDoc1 = main.registryStructureMemberAsset(docVersion, 'doc_1');
        const resolvedZip2 = main.registryStructureMemberAsset(otherGroup, 'zip_2');
        assert.equal(resolvedDoc1.size, 33);
        assert.equal(resolvedZip2.size, 8044);

        assert.equal(main.registryStructureIsRenderable(otherGroup), true);
        assert.equal(main.registryStructureIsRenderable(docVersion), true);
        assert.equal(main.registryGroupStructureMembers(otherGroup).length, 2);

        const verCardHtml = main.renderRegistryVersionStructureCard({ __registry_asset_structure: docVersion }, 0);
        const grpCardHtml = main.renderRegistryGroupStructureCard({ __registry_asset_structure: otherGroup }, 0);
        const verRowHtml = main.renderRegistryVersionStructureListRow({ __registry_asset_structure: docVersion });
        const grpRowHtml = main.renderRegistryGroupStructureListRow({ __registry_asset_structure: otherGroup });
        assert.match(verCardHtml, /asset-type-text/);
        assert.match(verCardHtml, /33 B/);
        assert.match(grpCardHtml, /asset-type-other/);
        assert.match(verRowHtml, /asset-type-text/);
        assert.match(grpRowHtml, /asset-type-other/);
        assert.doesNotMatch(verCardHtml + grpCardHtml + verRowHtml + grpRowHtml, /未命名图片|图片组/);

        // B2：从 registryAssets 移除第二个成员（模拟删除/不可见）后立即降级，成员列表不含幽灵成员
        main.setRegistryAssets([zip1, doc1, doc2]);
        assert.equal(main.registryStructureMemberAsset(otherGroup, 'zip_2'), null);
        assert.equal(main.registryStructureIsRenderable(otherGroup), false, '成员消失后剩余 < 2 必须降级');
        const remainingMembers = main.registryGroupStructureMembers(otherGroup);
        assert.equal(remainingMembers.length, 1, '成员列表不得保留已消失的幽灵成员');
        assert.equal(remainingMembers[0].asset.id, 'zip_1');

        // 成员归档同样触发降级
        main.setRegistryAssets([zip1, doc1, { ...doc2, status: 'archived' }]);
        assert.equal(main.registryStructureIsRenderable(docVersion), false, '成员归档后版本结构必须降级');
    } finally {
        host.dispose();
        restoreTimers();
    }
});

test('QIN-807 AC3 & B3：真实加载 coverflow.js 渲染非图片组占位与真实非零大小，隐藏单图工具且拦截编辑器', async () => {
    const restoreTimers = installTimerGuard();
    const host = await createAssetViewHost({ tab: null });
    try {
        const { main, document: doc } = host;
        patchStubNodeForCoverflow(doc);
        // 真实动态 import coverflow.js
        await import(pathToFileURL(path.join(host.tree, 'web/js/modules/asset-manager/coverflow.js')).href);

        const doc1 = main.normalizeRegistryAsset(makeAsset({ id: 'doc_1', name: 'notes.md', kind: 'document', size_bytes: 33 }));
        const doc2 = main.normalizeRegistryAsset(makeAsset({ id: 'doc_2', name: 'spec.md', kind: 'document', size_bytes: 2048 }));
        const aud1 = main.normalizeRegistryAsset(makeAsset({ id: 'aud_1', name: 'bgm.wav', kind: 'audio', size_bytes: 8044 }));
        const aud2 = main.normalizeRegistryAsset(makeAsset({ id: 'aud_2', name: 'sfx.wav', kind: 'audio', size_bytes: 16384 }));
        main.setRegistryAssets([doc1, doc2, aud1, aud2]);

        // 常规素材库 Coverflow 过滤仍排除非视觉项（不破坏 QIN-589）
        assert.equal(main.registryCoverflowAssetsForItems([doc1, aud1]).length, 0);

        // 结构 Coverflow 显式 allowNonVisual 放行并携带真实非零大小
        const docGroup = main.normalizeRegistryAssetStructure({
            id: 'strc_doc_cf',
            kind: 'group',
            current_asset_id: 'doc_1',
            version: 1,
            members: [
                { asset_id: 'doc_1', sort_order: 0 },
                { asset_id: 'doc_2', sort_order: 1 },
            ],
        });
        const audGroup = main.normalizeRegistryAssetStructure({
            id: 'strc_aud_cf',
            kind: 'group',
            current_asset_id: 'aud_1',
            version: 1,
            members: [
                { asset_id: 'aud_1', sort_order: 0 },
                { asset_id: 'aud_2', sort_order: 1 },
            ],
        });

        const docCfAssets = main.registryStructureCoverflowAssets(docGroup);
        assert.equal(docCfAssets.length, 2);
        assert.equal(docCfAssets[0].allowNonVisual, true);
        assert.equal(docCfAssets[0].sizeLabel, '33 B');
        assert.notEqual(docCfAssets[0].sizeLabel, '0 B');
        assert.equal(main.registryCoverflowAssetsForItems(docCfAssets).length, 2);

        // 无有效尺寸时不伪造 '0 B'
        const zeroSizeCf = main.registryStructureCoverflowAsset(makeAsset({ id: 'doc_0', name: 'empty.md', kind: 'document', size_bytes: 0, size: 0 }));
        assert.equal(zeroSizeCf.sizeLabel, '');

        // 通过真实事件驱动 coverflow.js 打开文档组
        const editRequests = [];
        const refCanvasRequests = [];
        globalThis.window.addEventListener('gw:asset-coverflow-request-edit', e => editRequests.push(e.detail));
        globalThis.window.addEventListener('gw:asset-coverflow-add-to-reference-canvas', e => refCanvasRequests.push(e.detail));

        globalThis.window.dispatchEvent(new globalThis.CustomEvent('gw:asset-coverflow-open', {
            detail: {
                mode: 'fullscreen',
                source: 'registry',
                scope: 'group',
                structureId: docGroup.id,
                assets: docCfAssets,
                currentAssetId: 'doc_1',
                total: 2,
                hasMore: false,
            },
        }));
        await wait(30);

        const overlay = doc.querySelector('.gw-coverflow-overlay');
        assert.ok(overlay, '文档组应打开真实 Coverflow 遮罩');
        const fileCard = overlay.querySelector('.gw-coverflow-file-card');
        assert.ok(fileCard, '文档组应渲染非视觉文件占位卡');
        assert.match(fileCard.textContent, /notes\.md/);
        assert.match(fileCard.textContent, /33 B/);
        assert.doesNotMatch(fileCard.textContent, /0 B/);
        assert.equal(overlay.querySelector('.gw-coverflow-tools')?.hidden, true, '非图片条目必须隐藏单图工具条');
        assert.equal(overlay.querySelector('.gw-coverflow-previous')?.getAttribute('aria-label'), '上一项素材');
        assert.equal(overlay.querySelector('.gw-coverflow-next')?.getAttribute('aria-label'), '下一项素材');

        // 打开音频组验证真实非零大小与 <audio controls>
        const audCfAssets = main.registryStructureCoverflowAssets(audGroup);
        assert.match(audCfAssets[0].sizeLabel, /7\.9 KB|8\.0 KB|8 KB/);
        globalThis.window.dispatchEvent(new globalThis.CustomEvent('gw:asset-coverflow-open', {
            detail: {
                mode: 'fullscreen',
                source: 'registry',
                scope: 'group',
                structureId: audGroup.id,
                assets: audCfAssets,
                currentAssetId: 'aud_1',
                total: 2,
                hasMore: false,
            },
        }));
        await wait(30);
        const audioEl = doc.querySelector('.gw-coverflow-overlay audio');
        assert.ok(audioEl, '音频组应渲染 <audio controls>');
        assert.equal(editRequests.length, 0);
        assert.equal(refCanvasRequests.length, 0);
    } finally {
        host.dispose();
        restoreTimers();
    }
});

test('QIN-807 AC3 & AC4：非图片版本结构参考画布双入口安全降级且门禁清单已登记', async () => {
    const restoreTimers = installTimerGuard();
    const host = await createAssetViewHost({ tab: null });
    try {
        const { main } = host;
        const vid1 = main.normalizeRegistryAsset(makeAsset({ id: 'vid_1', name: 'a.mp4', kind: 'video', size_bytes: 120000 }));
        const vid2 = main.normalizeRegistryAsset(makeAsset({ id: 'vid_2', name: 'b.mp4', kind: 'video', size_bytes: 150000 }));
        main.setRegistryAssets([vid1, vid2]);

        const verStruct = main.normalizeRegistryAssetStructure({
            id: 'strc_vid_ver',
            kind: 'version',
            current_asset_id: 'vid_1',
            version: 1,
            members: [
                { asset_id: 'vid_1', sort_order: 0 },
                { asset_id: 'vid_2', sort_order: 1 },
            ],
        });
        main.registryAssetStructures.set(verStruct.id, verStruct);

        const refEvents = [];
        globalThis.window.addEventListener('gw:asset-structure-reference-canvas-open', e => refEvents.push(e.detail));

        // 入口 1：openRegistryStructureReferenceCanvas 对非图片结构不派发参考画布事件
        main.openRegistryStructureReferenceCanvas(verStruct.id);
        assert.equal(refEvents.length, 0, '非图片版本结构不得派发参考画布打开事件');

        // 入口 2：openRegistryStructureReferenceCanvasDetail 对非图片结构不走 referenceCanvasMode
        await main.openRegistryStructureReferenceCanvasDetail({
            source: 'registry',
            structureId: verStruct.id,
            assets: [vid1, vid2],
            currentAssetId: 'vid_1',
        });
        assert.equal(refEvents.length, 0);

        // AC4：node-files.txt 与洁净室分片已登记
        const nodeFiles = fs.readFileSync(path.join(REPO_ROOT, 'tests/frontend/node-files.txt'), 'utf8');
        assert.match(nodeFiles, /tests\/frontend\/qin-807-same-type-version-and-group-structures\.test\.mjs/);
        const shardPath = path.join(REPO_ROOT, 'tests/hygiene/fixtures/admissions/issue-1165.json');
        assert.equal(fs.existsSync(shardPath), true);
    } finally {
        host.dispose();
        restoreTimers();
    }
});
