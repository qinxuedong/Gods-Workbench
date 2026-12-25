// Copyright 2026 qinxuedong (Gods-Workbench Authors)
// SPDX-License-Identifier: FSL-1.1-Apache-2.0
//
// Licensed under the Functional Source License, Version 1.1, Apache 2.0
// Future License (the "License"); you may not use this file except in
// compliance with the License. You may obtain a copy of the License at
//     https://fsl.software/
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

/**
 * QIN-793（GitHub #1137）详情右栏元数据修复回归测试：
 * - AC1：稳定 ID 不再 slice(0,8) 撞车、超长首尾可区分缩略、一键复制完整 ID/路径与瞬时已复制态、
 *        图片/视频/音频统一基础元数据块、当前版本至少 v001、无派生溯源明确显示「当前为原始导入文件」。
 * - AC2：冷读首帧直接呈现已入库宽高/帧率/时长；<video> loadedmetadata（含 300ms / 2000ms 延迟）
 *        与 <img> load 局部回填真实宽高且不重绘整棵 DOM；无帧率或加载失败收敛为「—」；
 *        快速切换 ←/→ 后旧视频迟到 loadedmetadata 禁止串写到新视频右栏。
 * 本测试只加载真实产品模块（整棵 web/js 复制到临时目录后原生 import），不用源码切片替身。
 */

import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import path from 'node:path';
import test from 'node:test';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {createAssetViewHost} from './qin-602-asset-view-harness.mjs';

const ROOTS = [
    {id: 'root_qin793', name: '主素材库', path: '/mnt/media/library'},
];

async function loadModules(host) {
    const mainUrl = pathToFileURL(path.join(host.tree, 'web/js/modules/asset-manager.js')).href;
    const previewUrl = pathToFileURL(path.join(host.tree, 'web/js/modules/asset-manager/preview.js')).href;
    const main = await import(mainUrl);
    const preview = await import(previewUrl);
    return {main, preview};
}

function makeAsset(overrides = {}) {
    return {
        id: 'ast_10570',
        asset_id: 'ast_10570',
        name: 'shot_01.png',
        kind: 'image',
        size: 4096,
        storage_root_id: 'root_qin793',
        storage_root_name: '主素材库',
        canonical_relpath: 'scene01/shot_01.png',
        versions: [],
        version_count: 0,
        metadata: {},
        ...overrides,
    };
}

test('QIN-793 AC1：ast_10570~ast_10579 与超长 ID 展示两两不同，绝不再 slice(0,8) 撞车', async () => {
    const host = await createAssetViewHost({tab: null});
    try {
        const {main, preview} = await loadModules(host);
        const adjacentIds = Array.from({length: 10}, (_, i) => `ast_1057${i}`);
        const registryShown = new Set();
        const videoShown = new Set();
        const viewerShown = new Set();

        for (const id of adjacentIds) {
            const imgItem = makeAsset({id, asset_id: id, name: `${id}.png`, kind: 'image'});
            main.setRegistryAssets([imgItem]);
            main.setSelectedRegistryAssetId(id);
            main.setRegistryDetail(imgItem);
            const sideHtml = main.renderRegistryDetail();
            const sideMatch = sideHtml.match(/data-detail-meta-field="asset_id"[^>]*>([^<]+)</);
            assert.ok(sideMatch, `${id} 主视图右栏缺少稳定 ID 节点`);
            assert.equal(sideMatch[1], id, `${id} 应完整显示，不得截断`);
            registryShown.add(sideMatch[1]);

            const vidItem = makeAsset({id, asset_id: id, name: `${id}.mp4`, kind: 'video'});
            const vidHtml = main.renderDetailVideoSummary(vidItem, 'registry');
            const vidMatch = vidHtml.match(/data-detail-meta-field="asset_id"[^>]*>([^<]+)</);
            assert.ok(vidMatch, `${id} 视频摘要缺少稳定 ID 节点`);
            assert.equal(vidMatch[1], id, `${id} 视频摘要应完整显示`);
            videoShown.add(vidMatch[1]);

            const rows = preview.detailViewerMetaRows('registry', imgItem, 'image', ROOTS);
            const viewerHtml = preview.renderDetailViewerInspectorContent(imgItem, 'image', [], rows, '/media', '', 'registry');
            const viewerMatch = viewerHtml.match(/data-detail-meta-field="asset_id"[^>]*>([^<]+)</);
            assert.ok(viewerMatch, `${id} 详情抽屉缺少稳定 ID 节点`);
            assert.equal(viewerMatch[1], id);
            viewerShown.add(viewerMatch[1]);
        }

        assert.equal(registryShown.size, 10, '主视图右栏 10 个相邻 ID 必须两两不同');
        assert.equal(videoShown.size, 10, '视频摘要 10 个相邻 ID 必须两两不同');
        assert.equal(viewerShown.size, 10, '详情抽屉 10 个相邻 ID 必须两两不同');

        // 超长 ID 首尾可区分缩略，且完整 ID 保留在 title 与复制按钮中
        const longIds = Array.from({length: 10}, (_, i) => `ast_10000000000000000000000057${i}`);
        const longDisplays = new Set(longIds.map(id => main.formatStableAssetIdDisplay(id)));
        assert.equal(longDisplays.size, 10, '超长相邻 ID 首尾缩略后仍须两两不同');
        for (const shown of longDisplays) {
            assert.match(shown, /…/, '超长 ID 应采用首尾省略号缩略');
        }
    } finally {
        host.dispose();
    }
});

test('QIN-793 AC1：一键复制完整 ID / 完整路径反馈「已复制」态，失败时不假报成功', async () => {
    const host = await createAssetViewHost({tab: null});
    try {
        const {main, preview} = await loadModules(host);
        const copied = [];
        let shouldFail = false;
        const origNavigator = globalThis.navigator;
        Object.defineProperty(globalThis, 'navigator', {
            configurable: true,
            value: {
                clipboard: {
                    writeText: async text => {
                        if (shouldFail) throw new Error('clipboard denied');
                        copied.push(text);
                    },
                },
            },
        });

        const fullId = 'ast_100000000000000000000000572';
        const item = makeAsset({
            id: fullId,
            asset_id: fullId,
            name: 'hero_frame.png',
            absolute_path: '/mnt/media/library/scene01/very/deep/nested/folder/hero_frame.png',
        });
        const rows = preview.detailViewerMetaRows('registry', item, 'image', ROOTS);
        const html = preview.renderDetailViewerInspectorContent(item, 'image', [], rows, '/media', '', 'registry');
        const container = host.document.createElement('div');
        container.innerHTML = html;
        host.document.body.appendChild(container);

        const idBtn = container.querySelector('[data-detail-copy-kind="id"]');
        const pathBtn = container.querySelector('[data-detail-copy-kind="path"]');
        assert.ok(idBtn, '缺少一键复制完整 ID 按钮');
        assert.ok(pathBtn, '缺少一键复制完整路径按钮');
        assert.equal(idBtn.dataset.detailCopyValue, fullId);
        assert.equal(pathBtn.dataset.detailCopyValue, item.absolute_path);

        assert.equal(await main.handleDetailCopyButtonClick(idBtn), true);
        assert.equal(copied[0], fullId);
        assert.equal(idBtn.dataset.copied, '1');
        assert.equal(idBtn.classList.contains('is-copied'), true);
        assert.equal(idBtn.querySelector('[data-detail-copy-label]').textContent, '已复制');

        assert.equal(await main.handleDetailCopyButtonClick(pathBtn), true);
        assert.equal(copied[1], item.absolute_path);
        assert.equal(pathBtn.dataset.copied, '1');
        assert.equal(pathBtn.querySelector('[data-detail-copy-label]').textContent, '已复制');

        // 失败分支：不得假报已复制
        shouldFail = true;
        const origExecCommand = host.document.execCommand;
        host.document.execCommand = () => false;
        assert.equal(await main.handleDetailCopyButtonClick(idBtn), false);
        assert.equal(idBtn.dataset.copied, 'error');
        assert.equal(idBtn.classList.contains('is-copied'), false);
        host.document.execCommand = origExecCommand;
        Object.defineProperty(globalThis, 'navigator', {configurable: true, value: origNavigator});
    } finally {
        host.dispose();
    }
});

test('QIN-793 AC1：图片/视频/音频共享统一基础元数据块、版本至少 v001、无溯源明确显示「当前为原始导入文件」', async () => {
    const host = await createAssetViewHost({tab: null});
    try {
        const {main, preview} = await loadModules(host);
        const cases = [
            {
                type: 'image',
                item: makeAsset({
                    id: 'ast_img_01', asset_id: 'ast_img_01', name: 'still.png', kind: 'image',
                    width: 1920, height: 1080, version_count: 0, versions: [{id: 'v0', version_number: 0, created_at: 0}],
                }),
                expectText: ['ast_img_01', '1920 × 1080', 'PNG', '主素材库', 'v001', '当前为原始导入文件'],
            },
            {
                type: 'video',
                item: makeAsset({
                    id: 'ast_vid_01', asset_id: 'ast_vid_01', name: 'clip.mp4', kind: 'video',
                    width: 1920, height: 1080, frame_rate: 24, duration: 15, version_count: 0, versions: [],
                }),
                expectText: ['ast_vid_01', '1920 × 1080', '24 fps', 'MP4', '主素材库', 'v001', '当前为原始导入文件'],
            },
            {
                type: 'audio',
                item: makeAsset({
                    id: 'ast_aud_01', asset_id: 'ast_aud_01', name: 'bgm.mp3', kind: 'audio',
                    duration: 95, codec: 'mp3', metadata: {audio_metadata: {bit_rate: 320000}}, version_count: 0, versions: [],
                }),
                expectText: ['ast_aud_01', '1:35', '320 kbps', 'MP3', '主素材库', 'v001', '当前为原始导入文件'],
            },
        ];

        for (const {type, item, expectText} of cases) {
            main.setRegistryAssets([item]);
            main.setSelectedRegistryAssetId(item.id);
            main.setRegistryDetail(item);
            const sideHtml = main.renderRegistryDetail();
            const rows = preview.detailViewerMetaRows('registry', item, type, ROOTS);
            const viewerHtml = preview.renderDetailViewerInspectorContent(item, type, [], rows, '/media', '', 'registry');

            for (const token of expectText) {
                assert.ok(sideHtml.includes(token), `${type} 主视图右栏缺少 ${token}`);
                assert.ok(viewerHtml.includes(token), `${type} 详情抽屉右栏缺少 ${token}`);
            }
            assert.doesNotMatch(sideHtml, /当前版本<\/span><strong>0|版本<\/span><strong>0/, `${type} 版本不得显示 0`);
            assert.doesNotMatch(sideHtml, /原始素材<\/b><small>未知/, `${type} 不得显示「原始素材 未知」`);
            assert.doesNotMatch(viewerHtml, /原始素材<\/b><small>未知/, `${type} 详情抽屉不得显示「原始素材 未知」`);
        }
    } finally {
        host.dispose();
    }
});

test('QIN-793 AC2：视频 loadedmetadata（含 300ms 与 2000ms 延迟）局部回填 1920 × 1080 且无帧率落「—」，不重绘 DOM', async () => {
    const host = await createAssetViewHost({tab: null});
    try {
        const {main, preview} = await loadModules(host);
        for (const delayMs of [300, 2000]) {
            const videoItem = makeAsset({
                id: `ast_vid_live_${delayMs}`,
                asset_id: `ast_vid_live_${delayMs}`,
                name: `render_take_${delayMs}.mp4`,
                kind: 'video',
                metadata: {},
            });
            Object.assign(main.detailViewerState, {
                open: true,
                source: 'registry',
                originTab: 'registry',
                id: videoItem.id,
                index: 0,
                items: [videoItem],
                mediaCanvasItems: [],
            });
            preview.renderDetailViewer();

            const overlay = host.document.querySelector('.asset-detail-viewer');
            assert.ok(overlay, '应渲染详情查看器');
            const resNode = overlay.querySelector('[data-detail-meta-field="resolution"]');
            const fpsNode = overlay.querySelector('[data-detail-meta-field="frame_rate"]');
            const durNode = overlay.querySelector('[data-detail-meta-field="duration"]');
            const videoEl = overlay.querySelector('video.asset-detail-player');
            assert.ok(resNode && fpsNode && durNode && videoEl, '应渲染视频播放器与分辨率/帧率/时长占位');
            assert.equal(resNode.textContent, '读取中');
            assert.equal(fpsNode.textContent, '读取中');

            // 模拟 300ms / 2000ms 慢加载后主播放器就绪并触发 loadedmetadata
            await new Promise(resolve => setTimeout(resolve, delayMs));
            Object.defineProperties(videoEl, {
                readyState: {value: 4, configurable: true},
                videoWidth: {value: 1920, configurable: true},
                videoHeight: {value: 1080, configurable: true},
                duration: {value: 12, configurable: true},
            });
            videoEl.dispatchEvent(new globalThis.Event('loadedmetadata', {bubbles: false}));

            // 验证原节点被局部更新（未重绘整棵 DOM）
            assert.equal(overlay.querySelector('[data-detail-meta-field="resolution"]'), resNode, `${delayMs}ms 后不得重绘整棵 DOM`);
            assert.equal(resNode.textContent, '1920 × 1080');
            assert.equal(fpsNode.textContent, '—', '无帧率数据时就绪后必须收敛为「—」而非永久「读取中」');
            assert.match(durNode.textContent, /^0?0:12$/);
        }
    } finally {
        host.dispose();
    }
});

test('QIN-793 AC2：视频加载失败收敛为「—」；图片 onload 回填真实宽高', async () => {
    const host = await createAssetViewHost({tab: null});
    try {
        const {main, preview} = await loadModules(host);
        const brokenVideo = makeAsset({id: 'ast_vid_err', asset_id: 'ast_vid_err', name: 'broken.mp4', kind: 'video'});
        Object.assign(main.detailViewerState, {
            open: true, source: 'registry', originTab: 'registry', id: brokenVideo.id, index: 0,
            items: [brokenVideo], mediaCanvasItems: [],
        });
        preview.renderDetailViewer();
        const overlay = host.document.querySelector('.asset-detail-viewer');
        const videoEl = overlay.querySelector('video.asset-detail-player');
        videoEl.dispatchEvent(new globalThis.Event('error', {bubbles: false}));
        assert.equal(overlay.querySelector('[data-detail-meta-field="resolution"]').textContent, '—');
        assert.equal(overlay.querySelector('[data-detail-meta-field="frame_rate"]').textContent, '—');

        // 图片 onload 自动回填宽高
        const imgItem = makeAsset({id: 'ast_img_live', asset_id: 'ast_img_live', name: 'poster.png', kind: 'image'});
        Object.assign(main.detailViewerState, {
            open: true, source: 'registry', originTab: 'registry', id: imgItem.id, index: 0,
            items: [imgItem], mediaCanvasItems: [],
        });
        preview.renderDetailViewer();
        const imgResNode = overlay.querySelector('[data-detail-meta-field="resolution"]');
        const imgEl = overlay.querySelector('img.asset-lightbox-image');
        assert.equal(imgResNode.textContent, '读取中');
        Object.defineProperties(imgEl, {
            complete: {value: true, configurable: true},
            naturalWidth: {value: 2560, configurable: true},
            naturalHeight: {value: 1440, configurable: true},
        });
        imgEl.dispatchEvent(new globalThis.Event('load', {bubbles: false}));
        assert.equal(overlay.querySelector('[data-detail-meta-field="resolution"]'), imgResNode, '图片回填不得重绘整棵 DOM');
        assert.equal(imgResNode.textContent, '2560 × 1440');
    } finally {
        host.dispose();
    }
});

test('QIN-793 AC2 取消/乱序：快速切换视频后，旧视频迟到 loadedmetadata 禁止回填到新视频右栏', async () => {
    const host = await createAssetViewHost({tab: null});
    try {
        const {main, preview} = await loadModules(host);
        const videoA = makeAsset({id: 'ast_10570', asset_id: 'ast_10570', name: 'a.mp4', kind: 'video'});
        const videoB = makeAsset({id: 'ast_10571', asset_id: 'ast_10571', name: 'b.mp4', kind: 'video'});
        Object.assign(main.detailViewerState, {
            open: true, source: 'registry', originTab: 'registry', id: videoA.id, index: 0,
            items: [videoA, videoB], mediaCanvasItems: [],
        });
        preview.renderDetailViewer();
        const overlay = host.document.querySelector('.asset-detail-viewer');
        const staleVideoA = overlay.querySelector('video.asset-detail-player');
        assert.equal(staleVideoA.dataset.detailMediaAssetId, 'ast_10570');

        // 用户按 → 切换到视频 B
        main.detailViewerState.index = 1;
        main.detailViewerState.id = videoB.id;
        preview.renderDetailViewer();
        const resNodeB = overlay.querySelector('[data-detail-meta-field="resolution"]');
        assert.equal(resNodeB.dataset.detailMetaAssetId, 'ast_10571');
        assert.equal(resNodeB.textContent, '读取中');

        // 旧视频 A 迟到触发 loadedmetadata（即使直接调用或派发事件），绝不能串写到视频 B
        Object.defineProperties(staleVideoA, {
            readyState: {value: 4, configurable: true},
            videoWidth: {value: 3840, configurable: true},
            videoHeight: {value: 2160, configurable: true},
            duration: {value: 60, configurable: true},
        });
        const mutated = preview.syncDetailMediaMetadataToInspector(staleVideoA, {eventType: 'loadedmetadata'});
        assert.equal(mutated, false, '旧视频事件必须被活跃 asset_id 守卫拦截');
        assert.equal(resNodeB.textContent, '读取中', '新视频右栏不得被旧视频宽高污染');

        // 新视频 B 自身就绪后正常回填
        const videoBEl = overlay.querySelector('video.asset-detail-player');
        Object.defineProperties(videoBEl, {
            readyState: {value: 4, configurable: true},
            videoWidth: {value: 1280, configurable: true},
            videoHeight: {value: 720, configurable: true},
            duration: {value: 8, configurable: true},
        });
        videoBEl.dispatchEvent(new globalThis.Event('loadedmetadata', {bubbles: false}));
        assert.equal(resNodeB.textContent, '1280 × 720');
    } finally {
        host.dispose();
    }
});

test('QIN-793 AC1/AC2 后端序列化护栏：QIN-787 真实音频嵌套 bit_rate 与视频 metadata 在列表/详情顶层稳定返回并被右栏渲染', async () => {
    const pyBin = process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
    const pyScript = `
import ast, json, pathlib
from typing import Any, Dict, Iterable, List, Optional, Set, Tuple

try:
    from gw.asset_registry import repository as _repo
    annotate_fn = _repo.annotate_asset_provenance
    project_fn = _repo._project_asset_list_response
except ModuleNotFoundError:
    src = pathlib.Path("gw/asset_registry/repository.py").read_text(encoding="utf-8")
    tree = ast.parse(src)
    ns = {
        "Any": Any, "Dict": Dict, "Iterable": Iterable, "List": List, "Optional": Optional, "Set": Set, "Tuple": Tuple,
        "_normalize_list_mode": lambda mode: str(mode or "grid").strip().lower(),
        "_asset_modified_at": lambda entry, snapshot: None,
        "_snapshot_root_map": lambda snapshot: {},
        "_source_display_names": lambda snapshot: {},
        "_asset_source_names": lambda entry, root_map=None, names=None: [],
        "_asset_source_name": lambda entry, root_map=None, names=None: "",
        "_asset_modified_cache_key": lambda entry: None,
        "_asset_provenance_payload": lambda entry, raw: None,
        "_normalize_media_type": lambda x: str(x or ""),
        "_asset_extension": lambda x: "",
    }
    wanted_funcs = {
        "annotate_asset_provenance",
        "_project_asset_metadata_for_list",
        "_project_asset_for_list",
        "_project_asset_list_response",
    }
    wanted_vars = {
        "_ASSET_LIST_METADATA_FIELDS",
        "_ASSET_LIST_CARD_DROPPED_FIELDS",
        "_ASSET_LIST_GRID_DROPPED_FIELDS",
        "_ASSET_LIST_COMPACT_DROPPED_FIELDS",
        "_ASSET_LIST_DROPPED_FIELDS",
    }
    for node in tree.body:
        if isinstance(node, ast.FunctionDef) and node.name in wanted_funcs:
            exec(compile(ast.Module(body=[node], type_ignores=[]), "repository.py", "exec"), ns)
        elif isinstance(node, ast.Assign):
            targets = [t.id for t in node.targets if isinstance(t, ast.Name)]
            if any(t in wanted_vars for t in targets):
                exec(compile(ast.Module(body=[node], type_ignores=[]), "repository.py", "exec"), ns)
    annotate_fn = ns["annotate_asset_provenance"]
    project_fn = ns["_project_asset_list_response"]

audio_raw = {
    "id": "ast_aud_787",
    "asset_id": "ast_aud_787",
    "name": "bgm_master.mp3",
    "kind": "audio",
    "duration": 95.0,
    "codec": "mp3",
    "metadata": {"audio_metadata": {"bit_rate": 320000, "sample_rate": 48000}},
}
video_raw = {
    "id": "ast_vid_787",
    "asset_id": "ast_vid_787",
    "name": "shot_01.mp4",
    "kind": "video",
    "metadata": {"width": 1920, "height": 1080, "frame_rate": 24, "duration": 12.5},
}
annotated = annotate_fn([audio_raw, video_raw], raw={"assets": {}}, resolve_modified=False)
projected_card = project_fn({"assets": annotated}, "card")["assets"]
print(json.dumps({"detail": annotated, "list_card": projected_card}, ensure_ascii=False))
`;
    const rawOut = execFileSync(pyBin, ['-c', pyScript], {encoding: 'utf-8', cwd: process.cwd()});
    const payload = JSON.parse(rawOut.trim());
    const [detailAudio, detailVideo] = payload.detail;
    const [listAudio, listVideo] = payload.list_card;

    assert.equal(detailAudio.bit_rate, 320000, '详情接口必须把 metadata.audio_metadata.bit_rate 提升至顶层 bit_rate');
    assert.equal(detailAudio.bitrate, 320000, '详情接口必须把 metadata.audio_metadata.bit_rate 提升至顶层 bitrate');
    assert.equal(listAudio.bit_rate, 320000, '列表 card 投影在丢弃嵌套 audio_metadata 后仍须保留顶层 bit_rate');
    assert.equal(listAudio.bitrate, 320000, '列表 card 投影在丢弃嵌套 audio_metadata 后仍须保留顶层 bitrate');
    assert.equal(detailVideo.width, 1920);
    assert.equal(detailVideo.height, 1080);
    assert.equal(detailVideo.frame_rate, 24);
    assert.equal(listVideo.width, 1920);
    assert.equal(listVideo.height, 1080);
    assert.equal(listVideo.frame_rate, 24);

    // 真实列表投影后的音频对象（不含嵌套 metadata.audio_metadata）进入前端右栏仍应渲染 320 kbps
    const host = await createAssetViewHost({tab: null});
    try {
        const {main, preview} = await loadModules(host);
        const cardAudio = makeAsset({...listAudio, storage_root_id: 'root_main', storage_root_name: '主素材库', canonical_relpath: 'audio/bgm_master.mp3'});
        assert.equal(main.formatAudioBitrate(cardAudio), '320 kbps');
        main.setRegistryAssets([cardAudio]);
        main.setSelectedRegistryAssetId(cardAudio.id);
        main.setRegistryDetail(cardAudio);
        const sideHtml = main.renderRegistryDetail();
        const rows = preview.detailViewerMetaRows('registry', cardAudio, 'audio', ROOTS);
        const viewerHtml = preview.renderDetailViewerInspectorContent(cardAudio, 'audio', [], rows, '/media', '', 'registry');
        assert.ok(sideHtml.includes('320 kbps'), '真实列表投影音频在主视图右栏必须渲染 320 kbps');
        assert.ok(viewerHtml.includes('320 kbps'), '真实列表投影音频在详情抽屉右栏必须渲染 320 kbps');

        // 边界：无 asset_id 时不得渲染复制按钮复制「未关联」
        const orphanItem = makeAsset({id: '', asset_id: ''});
        const orphanRows = preview.detailViewerMetaRows('registry', orphanItem, 'image', ROOTS);
        const orphanHtml = preview.renderDetailViewerInspectorContent(orphanItem, 'image', [], orphanRows, '/media', '', 'registry');
        assert.doesNotMatch(orphanHtml, /data-detail-copy-value="未关联"/, '无稳定 ID 时不得渲染复制「未关联」按钮');
    } finally {
        host.dispose();
    }
});

test('QIN-793 AC2 B1 护栏：同 asset_id 缩略图/小地图 <img> 绝不得污染主视频或主图片分辨率（双向时序）', async () => {
    const host = await createAssetViewHost({tab: null});
    try {
        const {main, preview} = await loadModules(host);

        const mountMinimapThumb = (overlay, assetId, nw, nh) => {
            const minimap = host.document.createElement('div');
            minimap.className = 'asset-detail-media-minimap';
            const btn = host.document.createElement('button');
            btn.type = 'button';
            btn.className = 'is-active';
            btn.dataset.detailMediaCanvasNode = assetId;
            const thumb = host.document.createElement('img');
            Object.defineProperties(thumb, {
                complete: {value: true, configurable: true},
                naturalWidth: {value: nw, configurable: true},
                naturalHeight: {value: nh, configurable: true},
            });
            btn.appendChild(thumb);
            minimap.appendChild(btn);
            overlay.appendChild(minimap);
            return thumb;
        };

        // 1. 视频场景（先缩略图 load，再主 video loadedmetadata；以及先主 video，再缩略图 load）
        for (const thumbFirst of [true, false]) {
            const vid = makeAsset({
                id: `ast_vid_b1_${thumbFirst ? 'tf' : 'vf'}`,
                asset_id: `ast_vid_b1_${thumbFirst ? 'tf' : 'vf'}`,
                name: 'vid_1080p24.mp4',
                kind: 'video',
                metadata: {},
            });
            Object.assign(main.detailViewerState, {
                open: true, source: 'registry', originTab: 'registry', id: vid.id, index: 0,
                items: [vid], mediaCanvasItems: [],
            });
            preview.renderDetailViewer();
            const overlay = host.document.querySelector('.asset-detail-viewer');
            const resNode = overlay.querySelector('[data-detail-meta-field="resolution"]');
            const videoEl = overlay.querySelector('video.asset-detail-player');
            const thumbImg = mountMinimapThumb(overlay, vid.id, 320, 180);

            const fireVideoReady = () => {
                Object.defineProperties(videoEl, {
                    readyState: {value: 4, configurable: true},
                    videoWidth: {value: 1920, configurable: true},
                    videoHeight: {value: 1080, configurable: true},
                    duration: {value: 2, configurable: true},
                });
                videoEl.dispatchEvent(new globalThis.Event('loadedmetadata', {bubbles: false}));
            };

            if (thumbFirst) {
                thumbImg.dispatchEvent(new globalThis.Event('load', {bubbles: true}));
                assert.equal(preview.syncDetailMediaMetadataToInspector(thumbImg, {eventType: 'load'}), false, '同 ID 小地图缩略图必须被主媒体守卫拦截');
                assert.equal(resNode.textContent, '读取中', '慢网络下缩略图 load 绝不得提前覆盖「读取中」为 320 × 180');
                assert.equal(Number(vid.width || 0), 0, '缩略图 load 不得污染 item.width');
                assert.equal(Boolean(vid._detailMetaSettled), false, '缩略图 load 不得提前标记 _detailMetaSettled');
                fireVideoReady();
            } else {
                fireVideoReady();
                assert.equal(resNode.textContent, '1920 × 1080');
                thumbImg.dispatchEvent(new globalThis.Event('load', {bubbles: true}));
                assert.equal(preview.syncDetailMediaMetadataToInspector(thumbImg, {eventType: 'load'}), false, '视频就绪后同 ID 小地图缩略图仍不得回写覆盖');
            }

            assert.equal(resNode.textContent, '1920 × 1080', '主视频分辨率必须稳定为 1920 × 1080');
            assert.equal(vid.width, 1920);
            assert.equal(vid.height, 1080);
        }

        // 2. 画布图片场景（真实 .asset-detail-media-node img.asset-detail-media-node-content[data-detail-media-natural] + 同 ID 小地图缩略图共存）
        for (const thumbFirst of [true, false]) {
            const imgAsset = makeAsset({
                id: `ast_img_b1_${thumbFirst ? 'tf' : 'pf'}`,
                asset_id: `ast_img_b1_${thumbFirst ? 'tf' : 'pf'}`,
                name: 'batch_01.png',
                kind: 'image',
                metadata: {},
            });
            Object.assign(main.detailViewerState, {
                open: true, source: 'registry', originTab: 'registry', id: imgAsset.id, index: 0,
                items: [imgAsset], mediaCanvasItems: [imgAsset], mediaCanvasActiveId: imgAsset.id,
            });
            preview.renderDetailViewer();
            const overlay = host.document.querySelector('.asset-detail-viewer');
            const resNode = overlay.querySelector('[data-detail-meta-field="resolution"]');
            const mainCanvasImg = overlay.querySelector('.asset-detail-media-node img.asset-detail-media-node-content[data-detail-media-natural]');
            assert.ok(mainCanvasImg, '画布模式必须存在主图 img.asset-detail-media-node-content[data-detail-media-natural]');
            const thumbImg = mountMinimapThumb(overlay, imgAsset.id, 320, 238);

            const fireMainImgReady = () => {
                Object.defineProperties(mainCanvasImg, {
                    complete: {value: true, configurable: true},
                    naturalWidth: {value: 410, configurable: true},
                    naturalHeight: {value: 305, configurable: true},
                });
                mainCanvasImg.dispatchEvent(new globalThis.Event('load', {bubbles: false}));
            };

            if (thumbFirst) {
                thumbImg.dispatchEvent(new globalThis.Event('load', {bubbles: true}));
                assert.equal(preview.syncDetailMediaMetadataToInspector(thumbImg, {eventType: 'load'}), false, '同 ID 小地图缩略图必须被主图守卫拦截');
                assert.equal(resNode.textContent, '读取中', '缩略图 load 绝不得将图片分辨率提前污染为 320 × 238');
                assert.equal(Number(imgAsset.width || 0), 0, '缩略图 load 不得污染图片 item.width');
                fireMainImgReady();
            } else {
                fireMainImgReady();
                assert.equal(resNode.textContent, '410 × 305');
                thumbImg.dispatchEvent(new globalThis.Event('load', {bubbles: true}));
                assert.equal(preview.syncDetailMediaMetadataToInspector(thumbImg, {eventType: 'load'}), false, '主图就绪后同 ID 小地图缩略图仍不得回写覆盖');
            }

            assert.equal(resNode.textContent, '410 × 305', '画布主图分辨率必须稳定为 410 × 305');
            assert.equal(imgAsset.width, 410);
            assert.equal(imgAsset.height, 305);
        }
        main.detailViewerState.open = false;
        await new Promise(resolve => setTimeout(resolve, 40));
    } finally {
        host.dispose();
    }
});
