"""项目详情前端方法契约：真实执行请求包装器，防止 GET 落入仅写路由。"""
import json
import shutil
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]


def _result_payload(stdout: str):
    line = next(ln for ln in stdout.splitlines() if ln.startswith("RESULT_JSON:"))
    return json.loads(line.split(":", 1)[1])


def test_asset_manager_project_detail_uses_frozen_get_route():
    node = shutil.which("node")
    assert node, "项目详情前端守卫需要 Node.js，不能静默跳过"
    script = r"""
import path from 'node:path';
import { pathToFileURL } from 'node:url';
const rootDir = process.argv[1];
const apiUrl = pathToFileURL(path.join(rootDir, 'web/js/modules/asset-manager/api.js')).href;
const { createAssetManagerApi } = await import(apiUrl);
const calls = [];
const api = createAssetManagerApi({
    request(url, init) {
        calls.push({url, init: {...init}});
        return Promise.resolve({ok: true, status: 200, json: async () => ({})});
    },
});
await api.getRegistryProject('prj-0001');
await api.updateRegistryProject('prj-0001', {expected_version: 1, name: '更新'});
process.stdout.write('RESULT_JSON:' + JSON.stringify(calls) + '\n');
"""
    result = subprocess.run([node, "--input-type=module", "-e", script, str(ROOT)], capture_output=True, text=True,  # noqa: S603  # 测试以参数列表调用本地隔离进程，不启用 shell
                            encoding="utf-8", timeout=20)
    assert result.returncode == 0, result.stderr
    calls = _result_payload(result.stdout)
    assert calls[0]["url"] == "/api/projects/prj-0001"
    assert calls[0]["init"].get("method", "GET") == "GET"
    assert calls[0]["init"]["credentials"] == "same-origin"
    assert calls[1]["url"] == "/api/asset-registry/projects/prj-0001"
    assert calls[1]["init"]["method"] == "PATCH"


def test_project_detail_read_contract_is_available_to_authenticated_client(client):
    response = client.get(
        "/api/projects/definitely-not-a-project",
        headers={"Authorization": "Bearer test-project-detail"},
    )
    assert response.status_code == 404
    assert response.json()["detail"]["code"] == "PROJECT_NOT_FOUND"


def test_template_default_action_sends_selected_template_version():
    node = shutil.which("node")
    assert node
    script = r"""
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
const rootDir = process.argv[1];
if (!globalThis.CSS) globalThis.CSS = {escape: value => String(value).replace(/[^a-zA-Z0-9_-]/g, '\\$&')};
const harnessUrl = pathToFileURL(path.join(rootDir, 'tests/frontend/asset-view-harness.mjs')).href;
const { createAssetViewHost } = await import(harnessUrl);
const templateRequests = [];
const jsonRes = payload => ({
    ok: true, status: 200, headers: {get: () => 'application/json'},
    json: async () => payload, text: async () => JSON.stringify(payload), clone() { return this; },
});
const fetchImpl = (url, init = {}) => {
    const u = String(url);
    const m = u.match(/\/api\/asset-registry\/project-directory-templates\/([^/?]+)\/default/);
    if (m && String(init.method || 'GET').toUpperCase() === 'POST') {
        const id = decodeURIComponent(m[1]);
        const body = typeof init.body === 'string' ? JSON.parse(init.body) : init.body;
        templateRequests.push({id, body});
        return Promise.resolve(jsonRes({id, version: body?.expected_version || 4}));
    }
    return Promise.resolve(jsonRes({
        items: [{id: 'dtpl_1', name: '目录模板', version: 4}],
        templates: [{id: 'dtpl_1', name: '目录模板', version: 4}],
        total: 1,
    }));
};
let requestsOut = [];
try {
    const host = await createAssetViewHost({fetchImpl});
    try {
        const state = host.main.projectDirectoryTemplateManagerState;
        assert.ok(state && Array.isArray(state.templates));
        state.templates = [{id: 'dtpl_1', name: '目录模板', version: 4, default_revision: 99}];
        state.saving = false;
        const modUrl = pathToFileURL(path.join(host.tree, 'web/js/modules/asset-manager/settings-templates.js')).href;
        const templatesMod = await import(modUrl);
        await templatesMod.setProjectDirectoryTemplateDefault('dtpl_1');
        requestsOut = templateRequests;
    } finally {
        host.dispose();
    }
} catch (err) {
    console.error(err && err.stack ? err.stack : String(err));
    process.exit(1);
}
process.stdout.write('RESULT_JSON:' + JSON.stringify(requestsOut) + '\n');
process.exit(0);
"""
    result = subprocess.run([node, "--input-type=module", "-e", script, str(ROOT)],  # noqa: S603  # 测试以参数列表调用本地隔离进程，不启用 shell
                            capture_output=True, text=True, encoding="utf-8", timeout=40)
    assert result.returncode == 0, result.stderr
    assert _result_payload(result.stdout) == [{"id": "dtpl_1", "body": {"expected_version": 4}}]


def test_registry_stale_cursor_reloads_first_page_and_preserves_error_details():
    node = shutil.which("node")
    assert node
    script = r"""
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
const rootDir = process.argv[1];
if (!globalThis.CSS) globalThis.CSS = {escape: value => String(value).replace(/[^a-zA-Z0-9_-]/g, '\\$&')};
const harnessUrl = pathToFileURL(path.join(rootDir, 'tests/frontend/asset-view-harness.mjs')).href;
const { createAssetViewHost } = await import(harnessUrl);
const pageOneItems = [
    {id: 'asset-first-1', name: '第一页甲', kind: 'image', version: 1},
    {id: 'asset-first-2', name: '第一页乙', kind: 'image', version: 1},
];
const assetPageCalls = [];
let conflictAppendCount = 0;
const jsonRes = (payload, status = 200) => ({
    ok: status >= 200 && status < 300, status,
    headers: {get: () => 'application/json'},
    json: async () => payload, text: async () => JSON.stringify(payload), clone() { return this; },
});
const fetchImpl = url => {
    const u = String(url);
    if (u.includes('/api/asset-registry/assets?') || u.endsWith('/api/asset-registry/assets')) {
        const parsed = new URL(u, 'http://127.0.0.1:2077');
        const offset = parsed.searchParams.get('offset') || '0';
        const cursor = parsed.searchParams.get('cursor') || '';
        assetPageCalls.push({offset, cursor});
        if (offset !== '0') {
            conflictAppendCount += 1;
            return Promise.resolve(jsonRes({detail: {code: 'VERSION_CONFLICT', message: '列表变化'}}, 409));
        }
        return Promise.resolve(jsonRes({
            items: pageOneItems, offset: 0, limit: 1500, total: 500,
            has_more: true, next_offset: 100, next_cursor: 'cursor-from-first-page',
        }));
    }
    return Promise.resolve(jsonRes({items: [], structures: [], libraries: [], total: 0}));
};
try {
    const host = await createAssetViewHost({fetchImpl});
    try {
        const main = host.main;
        await main.refreshRegistryAssets();
        assert.equal(main.registryHasMoreAssets(), true);

        const callsBefore = assetPageCalls.length;
        await main.loadMoreRegistryAssets();
        const after = assetPageCalls.slice(callsBefore);

        // 409 VERSION_CONFLICT 必须触发恰好 1 次首页重载（offset=0、cursor 清空），且追加写入 0 条旧分页数据
        const firstPageReloads = after.filter(call => call.offset === '0').length;
        const appendedIds = main.registryAssets
            .map(item => item.id)
            .filter(id => !pageOneItems.some(first => first.id === id));
        const lastReload = after.filter(call => call.offset === '0').at(-1);
        assert.equal(conflictAppendCount, 1);
        assert.equal(firstPageReloads, 1);
        assert.deepEqual(main.registryAssets.map(item => item.id), ['asset-first-1', 'asset-first-2']);
        assert.equal(lastReload.cursor, '');

        process.stdout.write('RESULT_JSON:' + JSON.stringify({
            reloads: firstPageReloads,
            applied: appendedIds.length,
            cursor: lastReload.cursor,
            offset: Number(lastReload.offset),
        }) + '\n');
    } finally {
        host.dispose();
    }
} catch (err) {
    console.error(err && err.stack ? err.stack : String(err));
    process.exit(1);
}
process.exit(0);
"""
    result = subprocess.run([node, "--input-type=module", "-e", script, str(ROOT)],  # noqa: S603  # 测试以参数列表调用本地隔离进程，不启用 shell
                            capture_output=True, text=True, encoding="utf-8", timeout=40)
    assert result.returncode == 0, result.stderr
    assert _result_payload(result.stdout) == {"reloads": 1, "applied": 0, "cursor": "", "offset": 0}
