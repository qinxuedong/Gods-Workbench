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
 * QIN-727（GitHub #982）资产详情页 content_labels 展示、审校交互与 409 CAS 契约。
 *
 * 加载真实产品模块 web/js/modules/asset-manager.js，验证：
 * 1. 区分自动（auto）与已确认（confirmed）态，展示已屏蔽数量提示；
 * 2. 一键确认、拒标/屏蔽与手动补充均携带 expected_version 调用 PUT /content-labels；
 * 3. 409 VERSION_CONFLICT 时绝不静默覆盖，渲染明确冲突提示与刷新入口，点击刷新回读最新 version；
 * 4. 零外部 CDN 依赖，遵循黑金设计系统 CSS 变量。
 */

import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import {pathToFileURL} from 'node:url';
import {createAssetViewHost} from './qin-602-asset-view-harness.mjs';

function jsonResponse(body, status = 200) {
    return {
        ok: status >= 200 && status < 300,
        status,
        headers: new Map([['content-type', 'application/json']]),
        async json() { return body; },
        async text() { return JSON.stringify(body); },
    };
}

test('QIN-727 AC3：详情页区分 auto/confirmed 态、携带 expected_version 审校并处理 409 冲突刷新', async () => {
    const activeTimers = new Set();
    const origSetTimeout = globalThis.setTimeout;
    const origSetInterval = globalThis.setInterval;
    const origClearTimeout = globalThis.clearTimeout;
    const origClearInterval = globalThis.clearInterval;
    globalThis.setTimeout = (fn, ms, ...args) => {
        const handle = origSetTimeout((...a) => {
            activeTimers.delete(handle);
            return fn(...a);
        }, ms, ...args);
        handle?.unref?.();
        activeTimers.add(handle);
        return handle;
    };
    globalThis.setInterval = (fn, ms, ...args) => {
        const handle = origSetInterval(fn, ms, ...args);
        handle?.unref?.();
        activeTimers.add(handle);
        return handle;
    };

    const requests = [];
    let nextPutMode = 'ok';
    let serverVersion = 3;
    let serverLabels = [
        {label: '霓虹雨夜', source: 'vlm', confidence: 0.91, status: 'auto', model: 'vision-model', updated_at: '2026-01-01T00:00:00Z'},
        {label: '赛博天桥', source: 'manual', confidence: null, status: 'confirmed', model: null, updated_at: '2026-01-01T00:00:00Z'},
        {label: '误检杂项', source: 'vlm', confidence: 0.32, status: 'rejected', model: 'vision-model', updated_at: '2026-01-01T00:00:00Z'},
    ];

    const host = await createAssetViewHost({
        tab: null,
        fetchImpl: async (url, init = {}) => {
            const href = String(url);
            const method = String(init.method || 'GET').toUpperCase();
            if (href.includes('/api/asset-registry/assets/ast_ui_1/content-labels')) {
                const body = init.body ? JSON.parse(String(init.body)) : null;
                requests.push({url: href, method, body});
                if (method === 'GET') {
                    return jsonResponse({
                        asset_id: 'ast_ui_1',
                        version: serverVersion,
                        content_labels: serverLabels,
                        data_status: 'ok',
                    });
                }
                if (method === 'PUT') {
                    if (nextPutMode === 'conflict') {
                        return jsonResponse({
                            detail: {
                                code: 'VERSION_CONFLICT',
                                message: '资产版本冲突，请重新读取后重试',
                                expected_version: body.expected_version,
                                current_version: serverVersion,
                                asset_id: 'ast_ui_1',
                            },
                        }, 409);
                    }
                    assert.equal(body.expected_version, serverVersion);
                    serverVersion += 1;
                    for (const entry of body.labels) {
                        const existing = serverLabels.find(item => item.label.toLowerCase() === entry.label.toLowerCase());
                        if (existing) {
                            existing.status = entry.status;
                        } else {
                            serverLabels.push({
                                label: entry.label,
                                source: 'manual',
                                confidence: null,
                                status: entry.status,
                                model: null,
                                updated_at: '2026-01-02T00:00:00Z',
                            });
                        }
                    }
                    return jsonResponse({
                        asset_id: 'ast_ui_1',
                        version: serverVersion,
                        content_labels: serverLabels,
                        updated: true,
                        revision: 10,
                        data_status: 'ok',
                    });
                }
            }
            return Promise.reject(new Error('QIN-727 测试宿主仅放行 content-labels 接口'));
        },
    });

    try {
        const mod = host.main;

        const initialItem = {
            id: 'ast_ui_1',
            asset_id: 'ast_ui_1',
            name: 'demo.png',
            version: 3,
            tags: [],
            content_labels: serverLabels.map(entry => ({...entry})),
        };

        // 1. 渲染区分自动态（含确认/拒标按钮）与已确认态（含已确认徽标、不含确认按钮），隐藏 rejected 并提示计数
        const html = mod.renderRegistryEditableTags(initialItem, 'side');
        assert.match(html, /data-registry-content-labels="ast_ui_1"/);
        assert.match(html, /data-content-label-item="霓虹雨夜"[^>]*data-content-label-status="auto"/);
        assert.match(html, /自动 91%/);
        assert.match(html, /data-content-label-confirm="霓虹雨夜"/);
        assert.match(html, /data-content-label-reject="霓虹雨夜"/);
        assert.match(html, /data-content-label-item="赛博天桥"[^>]*data-content-label-status="confirmed"/);
        assert.match(html, /已确认/);
        assert.doesNotMatch(html, /data-content-label-confirm="赛博天桥"/);
        assert.doesNotMatch(html, /data-content-label-item="误检杂项"/);
        assert.match(html, /已屏蔽 1 项（不进入检索）/);
        // 零外部 CDN
        assert.doesNotMatch(html, /https?:\/\//i);

        // 2. 写入资产状态并执行一键确认、手动补充与拒标，验证每次均携带最新 expected_version
        mod.mergeRegistryAssetUpdate(initialItem);
        const okConfirm = await mod.submitRegistryContentLabels('ast_ui_1', [{label: '霓虹雨夜', status: 'confirmed'}]);
        assert.equal(okConfirm, true);
        assert.equal(requests.at(-1).method, 'PUT');
        assert.deepEqual(requests.at(-1).body, {
            expected_version: 3,
            labels: [{label: '霓虹雨夜', status: 'confirmed'}],
        });

        const okManual = await mod.submitRegistryContentLabels('ast_ui_1', [{label: '雨滴反光', status: 'confirmed'}], {closeEditor: true});
        assert.equal(okManual, true);
        assert.deepEqual(requests.at(-1).body, {
            expected_version: 4,
            labels: [{label: '雨滴反光', status: 'confirmed'}],
        });

        const okReject = await mod.submitRegistryContentLabels('ast_ui_1', [{label: '赛博天桥', status: 'rejected'}]);
        assert.equal(okReject, true);
        assert.deepEqual(requests.at(-1).body, {
            expected_version: 5,
            labels: [{label: '赛博天桥', status: 'rejected'}],
        });

        // 3. 模拟远端并发更新导致 409 VERSION_CONFLICT：绝不静默覆盖，渲染明确冲突提示与刷新入口
        serverVersion = 9;
        serverLabels = [
            {label: '远端最新标签', source: 'vlm', confidence: 0.95, status: 'auto', model: 'vision-model', updated_at: '2026-01-03T00:00:00Z'},
        ];
        nextPutMode = 'conflict';
        const conflictOk = await mod.submitRegistryContentLabels('ast_ui_1', [{label: '过时提交', status: 'confirmed'}]);
        assert.equal(conflictOk, false);

        const conflictHtml = mod.renderRegistryContentLabels({
            id: 'ast_ui_1',
            version: 6,
            content_labels: [],
        }, 'side');
        assert.match(conflictHtml, /role="alert"/);
        assert.match(conflictHtml, /data-content-label-conflict="ast_ui_1"/);
        assert.match(conflictHtml, /资产版本冲突/);
        assert.match(conflictHtml, /v9/);
        assert.match(conflictHtml, /data-content-label-refresh="ast_ui_1"/);
        assert.match(conflictHtml, /刷新最新标签/);

        // 4. 点击刷新入口调用 GET /content-labels 回读最新 version 与标签，并清除冲突提示
        const refreshed = await mod.refreshRegistryContentLabels('ast_ui_1');
        assert.equal(refreshed.version, 9);
        assert.equal(requests.at(-1).method, 'GET');

        const recoveredHtml = mod.renderRegistryContentLabels({
            id: 'ast_ui_1',
            version: refreshed.version,
            content_labels: refreshed.content_labels,
        }, 'side');
        assert.doesNotMatch(recoveredHtml, /data-content-label-conflict=/);
        assert.match(recoveredHtml, /data-content-label-item="远端最新标签"/);
    } finally {
        for (const handle of activeTimers) {
            origClearTimeout(handle);
            origClearInterval(handle);
        }
        activeTimers.clear();
        globalThis.setTimeout = origSetTimeout;
        globalThis.setInterval = origSetInterval;
        host.dispose();
    }
});
