import {after} from 'node:test';
import {openAssetModuleHost} from './asset-view-harness.mjs';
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

// QIN-628 R1：页头不能只回显工作区快照；索引任务返回的执行端与结果落点
// 必须覆盖到指示器，并按任务 job_id 可回读。

import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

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

function sliceFunction(source, name){
    const match = new RegExp(`^(?:async )?function ${name}\\(`, 'm').exec(source);
    assert.ok(match, `未找到顶层函数：${name}`);
    const start = match.index;
    const end = source.indexOf('\n}', start);
    assert.ok(end > start, `顶层函数 ${name} 缺少行首闭合括号`);
    return source.slice(start, end + 2);
}

const wsHost = await openAssetModuleHost({
    fetchImpl: async () => ({ok: true, status: 200, headers: {get: () => 'application/json'}, json: async () => ({items: [], assets: [], total: 0})}),
});
after(() => wsHost.dispose());
const wsSetContext = await wsHost.get('setWorkspaceContext');
const wsSetTaskContext = await wsHost.get('setWorkspaceTaskContext');
const wsSetTaskContextValue = await wsHost.get('setWorkspaceTaskContextValue');

function createHarness(){
    wsSetTaskContextValue(null);
    wsSetContext(null);
    wsHost.document.body.innerHTML = '<div data-workspace-indicator></div><button type="button" data-transfer-open></button>';
    const host = wsHost.document.querySelector('[data-workspace-indicator]');
    const transfer = wsHost.document.querySelector('[data-transfer-open]');
    return {setWorkspaceContext: wsSetContext, setWorkspaceTaskContext: wsSetTaskContext, host, transfer};
}
test('页头先显示工作区快照，再由任务上下文覆盖执行端与结果落点', () => {
    const api = createHarness();
    api.setWorkspaceContext({
        active_workspace_id:'ws_local_01',
        compatibility:{status:'compatible'},
        execution_machine_id:'machine_local_01',
        result_root_label:'独立本机工作区',
    });
    assert.equal(api.host.hidden, false);
    assert.match(api.host.innerHTML, /执行：machine_local_01/);
    assert.match(api.host.innerHTML, /结果：独立本机工作区/);

    api.setWorkspaceTaskContext({
        workspace_id:'ws_nas_01',
        job_id:'job_index_00000001',
        execution_machine_id:'machine_nas_exec_01',
        result_root_label:'连接 NAS 工作区 · machine_nas_exec_01',
    });
    assert.match(api.host.innerHTML, /连接 NAS 工作区/);
    assert.match(api.host.innerHTML, /执行：machine_nas_exec_01/);
    assert.match(api.host.innerHTML, /结果：连接 NAS 工作区 · machine_nas_exec_01/);
    assert.match(api.host.innerHTML, /任务 job_index_00000001/);
    assert.doesNotMatch(api.host.innerHTML, /执行：machine_local_01/);
});

test('传输入口随当前工作区切换，未知状态及本机隐藏', () => {
    const api = createHarness();
    api.setWorkspaceContext(null);
    assert.equal(api.transfer.hidden, true);
    api.setWorkspaceContext({active_workspace_id:'ws_nas_01'});
    assert.equal(api.transfer.hidden, false);
    api.setWorkspaceTaskContext({workspace_id:'ws_nas_01'});
    api.setWorkspaceContext({active_workspace_id:'ws_local_01'});
    assert.equal(api.transfer.hidden, true);
});

test('切换工作区后丢弃旧任务上下文，避免旧执行端串到新工作区', () => {
    const api = createHarness();
    api.setWorkspaceContext({
        active_workspace_id:'ws_nas_01',
        compatibility:{status:'compatible'},
        execution_machine_id:'machine_local_01',
        result_root_label:'连接 NAS 工作区',
    });
    api.setWorkspaceTaskContext({
        workspace_id:'ws_nas_01',
        job_id:'job_index_00000002',
        execution_machine_id:'machine_nas_exec_01',
        result_root_label:'连接 NAS 工作区 · machine_nas_exec_01',
    });
    assert.match(api.host.innerHTML, /任务 job_index_00000002/);

    api.setWorkspaceContext({
        active_workspace_id:'ws_local_01',
        compatibility:{status:'compatible'},
        execution_machine_id:'machine_local_01',
        result_root_label:'独立本机工作区',
    });
    assert.doesNotMatch(api.host.innerHTML, /任务 job_index_00000002/);
    assert.match(api.host.innerHTML, /执行：machine_local_01/);
});
