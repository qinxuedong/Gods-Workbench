# Copyright 2026 qinxuedong (Gods-Workbench Authors)
# SPDX-License-Identifier: FSL-1.1-Apache-2.0
#
# Licensed under the Functional Source License, Version 1.1, Apache 2.0
# Future License (the "License"); you may not use this file except in
# compliance with the License. You may obtain a copy of the License at
#     https://fsl.software/
#
# Unless required by applicable law or agreed to in writing, software
# distributed under the License is distributed on an "AS IS" BASIS,
# WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
# See the License for the specific language governing permissions and
# limitations under the License.

"""QIN-729：资产 PATCH 编辑与治理归档恢复强制 expected_version CAS 契约。

真实验收口径：后端全部走真实路由与真实落盘，不 mock 业务 CAS；内部后台回写仅在
无法安全拉起 ffmpeg 的帧抽取边界做最小替身；前端行为由真实浏览器加载产品页面与
真实模块驱动（详情改名连续两次写入、治理恢复缺失/冲突/成功三态），不做源码子串断言。
"""

from __future__ import annotations

import json
import threading
from urllib.parse import urlsplit

import pytest
from fastapi.testclient import TestClient

from gw.api.app import create_app
from gw.asset_registry import media_probe
from gw.asset_registry import repository as repo
from gw.core.errors import CleanroomException
from gw.media import repository as media_repo

AUTH = {"Authorization": "Bearer cleanroom-test", "X-User-Role": "editor"}
GOV = {**AUTH, "X-User-Role": "governor"}
READONLY = {"Authorization": "Bearer cleanroom-test", "X-User-Role": "readonly"}
ADMIN = {"Authorization": "Bearer cleanroom-test", "X-User-Role": "admin"}

BASE = "/api/asset-registry"
ASSETS = BASE + "/assets"


def _revision(client, headers=AUTH) -> int:
    response = client.get(BASE + "/status", headers=headers)
    assert response.status_code == 200, response.text
    return response.json()["revision"]


def _import_asset(
    client,
    name: str = "资产.png",
    *,
    kind: str = "image",
    headers=AUTH,
    **extra,
) -> tuple[str, int]:
    item = {"name": name, "kind": kind, **extra}
    response = client.post(
        ASSETS + "/import", headers=headers, json={"items": [item]}
    )
    assert response.status_code == 200, response.text
    body = response.json()
    return body["asset_ids"][0], body["revision"]


def _archive(client, asset_id: str, revision: int) -> int:
    response = client.patch(
        f"{ASSETS}/{asset_id}",
        headers=AUTH,
        json={"archived": True, "expected_version": revision},
    )
    assert response.status_code == 200, response.text
    return response.json()["revision"]


# ---------------------------------------------------------------------------
# AC1：PATCH /api/asset-registry/assets/{asset_id} 强制 expected_version CAS
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("bad_version", [None, "1", True, 0, -3, 1.5, [1]])
def test_patch_asset_rejects_missing_or_invalid_expected_version(bad_version):
    with TestClient(create_app()) as client:
        asset_id, revision = _import_asset(client)
        payload = {"name": "不应写入.png"}
        if bad_version is not None:
            payload["expected_version"] = bad_version
        response = client.patch(
            f"{ASSETS}/{asset_id}", headers=AUTH, json=payload
        )
        assert response.status_code == 400, response.text
        assert response.json()["detail"]["code"] == "INVALID_REQUEST"
        asset = client.get(f"{ASSETS}/{asset_id}", headers=AUTH).json()["asset"]
        assert asset["name"] == "资产.png"
        assert asset["version"] == 1
        assert _revision(client) == revision


def test_patch_asset_stale_version_conflict_leaves_data_unchanged():
    with TestClient(create_app()) as client:
        asset_id, revision = _import_asset(client)
        ok = client.patch(
            f"{ASSETS}/{asset_id}",
            headers=AUTH,
            json={"name": "第一次改名.png", "expected_version": revision},
        )
        assert ok.status_code == 200, ok.text
        assert ok.json()["asset"]["version"] == 2
        assert ok.json()["revision"] == revision + 1

        conflict = client.patch(
            f"{ASSETS}/{asset_id}",
            headers=AUTH,
            json={"name": "过期覆盖.png", "expected_version": revision},
        )
        assert conflict.status_code == 409, conflict.text
        detail = conflict.json()["detail"]
        assert detail["code"] == "VERSION_CONFLICT"
        assert detail["expected_version"] == revision
        assert detail["current_version"] == revision + 1
        asset = client.get(f"{ASSETS}/{asset_id}", headers=AUTH).json()["asset"]
        assert asset["name"] == "第一次改名.png"
        assert asset["version"] == 2
        assert _revision(client) == revision + 1


def test_patch_asset_success_bumps_asset_version_and_revision_with_readback():
    with TestClient(create_app()) as client:
        asset_id, revision = _import_asset(client)
        response = client.patch(
            f"{ASSETS}/{asset_id}",
            headers=AUTH,
            json={
                "name": "新名字.png",
                "tags": ["角色参考"],
                "expected_version": revision,
            },
        )
        assert response.status_code == 200, response.text
        body = response.json()
        assert body["asset"]["name"] == "新名字.png"
        assert body["asset"]["version"] == 2
        assert body["revision"] == revision + 1
        readback = client.get(f"{ASSETS}/{asset_id}", headers=AUTH).json()["asset"]
        assert readback["name"] == "新名字.png"
        assert readback["tags"] == ["角色参考"]
        assert readback["version"] == 2
        assert _revision(client) == revision + 1


def test_patch_asset_auth_and_role_gate_still_precede_cas():
    """鉴权/角色门禁先于 CAS：未认证返回 401、只读角色返回 404，而不是版本缺失 400。"""
    with TestClient(create_app()) as client:
        asset_id, revision = _import_asset(client)
        anonymous = client.patch(
            f"{ASSETS}/{asset_id}", json={"name": "匿名改名.png"}
        )
        assert anonymous.status_code == 401, anonymous.text
        readonly = client.patch(
            f"{ASSETS}/{asset_id}", headers=READONLY, json={"name": "只读改名.png"}
        )
        assert readonly.status_code == 404, readonly.text
        assert readonly.json()["detail"]["code"] == "ASSET_NOT_FOUND"
        asset = client.get(f"{ASSETS}/{asset_id}", headers=AUTH).json()["asset"]
        assert asset["name"] == "资产.png"
        assert _revision(client) == revision


# ---------------------------------------------------------------------------
# AC2：POST /api/asset-registry/governance/assets/{asset_id}/restore 强制 CAS
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("bad_version", [None, "1", True, 0, -2])
def test_restore_asset_rejects_missing_or_invalid_expected_version(bad_version):
    with TestClient(create_app()) as client:
        asset_id, revision = _import_asset(client)
        archived_revision = _archive(client, asset_id, revision)
        payload = {} if bad_version is None else {"expected_version": bad_version}
        response = client.post(
            f"{BASE}/governance/assets/{asset_id}/restore",
            headers=GOV,
            json=payload,
        )
        assert response.status_code == 400, response.text
        assert response.json()["detail"]["code"] == "INVALID_REQUEST"
        asset = client.get(f"{ASSETS}/{asset_id}", headers=AUTH).json()["asset"]
        assert asset["archived"] is True
        assert asset["version"] == 2
        assert _revision(client, GOV) == archived_revision


def test_restore_asset_stale_version_conflict_keeps_archived():
    with TestClient(create_app()) as client:
        asset_id, revision = _import_asset(client)
        archived_revision = _archive(client, asset_id, revision)
        conflict = client.post(
            f"{BASE}/governance/assets/{asset_id}/restore",
            headers=GOV,
            json={"expected_version": revision},
        )
        assert conflict.status_code == 409, conflict.text
        detail = conflict.json()["detail"]
        assert detail["code"] == "VERSION_CONFLICT"
        assert detail["expected_version"] == revision
        assert detail["current_version"] == archived_revision
        asset = client.get(f"{ASSETS}/{asset_id}", headers=AUTH).json()["asset"]
        assert asset["archived"] is True
        assert asset["version"] == 2
        assert _revision(client, GOV) == archived_revision


def test_restore_asset_success_flips_archived_and_bumps_versions():
    with TestClient(create_app()) as client:
        asset_id, revision = _import_asset(client)
        archived_revision = _archive(client, asset_id, revision)
        restored = client.post(
            f"{BASE}/governance/assets/{asset_id}/restore",
            headers=GOV,
            json={"expected_version": archived_revision},
        )
        assert restored.status_code == 200, restored.text
        body = restored.json()
        assert body["restored"] is True
        assert body["revision"] == archived_revision + 1
        asset = client.get(f"{ASSETS}/{asset_id}", headers=AUTH).json()["asset"]
        assert asset["archived"] is False
        assert "archived_at" not in asset
        assert asset["version"] == 3
        assert _revision(client, GOV) == archived_revision + 1


def test_restore_asset_missing_asset_returns_404():
    with TestClient(create_app()) as client:
        revision = _revision(client, GOV)
        response = client.post(
            f"{BASE}/governance/assets/ast_missing_restore/restore",
            headers=GOV,
            json={"expected_version": revision},
        )
        assert response.status_code == 404, response.text
        assert response.json()["detail"]["code"] == "ASSET_NOT_FOUND"


# ---------------------------------------------------------------------------
# AC3：内部受控入口、并发 CAS 与前端透传
# ---------------------------------------------------------------------------


def test_internal_update_binds_revision_inside_write_transaction():
    with TestClient(create_app()) as client:
        asset_id, revision = _import_asset(client)
        external = client.patch(
            f"{ASSETS}/{asset_id}",
            headers=AUTH,
            json={"name": "外部并发改名.png", "expected_version": revision},
        )
        assert external.status_code == 200, external.text
        bumped_revision = external.json()["revision"]

        result = repo.update_asset_internal(
            asset_id,
            {
                "video_segments": [
                    {"start_sec": 0, "end_sec": 1.0, "summary": "开场"}
                ]
            },
        )
        assert result["revision"] == bumped_revision + 1
        assert result["asset"]["version"] == 3
        segments = result["asset"]["metadata"]["video_segments"]
        assert segments[0]["summary"] == "开场"

        with pytest.raises(CleanroomException) as excinfo:
            repo.update_asset_internal(
                asset_id,
                {"name": "显式过期不应写入.png"},
                expected_version=revision,
            )
        assert excinfo.value.status_code == 409
        assert excinfo.value.code == "VERSION_CONFLICT"
        readback = client.get(f"{ASSETS}/{asset_id}", headers=AUTH).json()["asset"]
        assert readback["name"] == "外部并发改名.png"
        assert readback["version"] == 3
        assert _revision(client) == bumped_revision + 1


def test_media_probe_storyboard_writeback_survives_concurrent_patch(
    monkeypatch, tmp_path
):
    with TestClient(create_app()) as client:
        asset_id, revision = _import_asset(
            client,
            "分镜视频.mp4",
            kind="video",
            video_segments=[{"start_sec": 0, "end_sec": 2.0, "summary": "开场"}],
        )
        grid = {
            "count": 9,
            "generated": 1,
            "cached": 0,
            "duration_seconds": 4.0,
            "fps": 25.0,
        }
        monkeypatch.setattr(media_probe, "storyboard", lambda *a, **k: grid)
        monkeypatch.setattr(
            media_probe, "_local_video", lambda _asset_id: tmp_path / "video.mp4"
        )
        monkeypatch.setattr(media_probe, "_reusable_frame", lambda *a, **k: None)
        bumped: dict[str, int] = {}

        def fake_extract(_asset_id, _at, **_kwargs):
            if not bumped:
                # 抽帧期间外部 PATCH 推进 revision：内部回写不得被旧版本误伤。
                response = client.patch(
                    f"{ASSETS}/{asset_id}",
                    headers=AUTH,
                    json={
                        "name": "分镜视频-外部改名.mp4",
                        "expected_version": revision,
                    },
                )
                assert response.status_code == 200, response.text
                bumped["revision"] = response.json()["revision"]
            return {"output_name": "/storyboards/ast_0001/frame_001.png"}

        monkeypatch.setattr(media_probe, "_extract_frame", fake_extract)

        result = media_probe.storyboard_thumbnails(
            asset_id, cache_root=str(tmp_path / "cache")
        )
        assert result["segment_generated"] == 1
        assert result["segments_updated"] == 1
        asset = client.get(f"{ASSETS}/{asset_id}", headers=AUTH).json()["asset"]
        segments = asset["metadata"]["video_segments"]
        assert segments[0]["thumbnail"] == "/storyboards/ast_0001/frame_001.png"
        assert asset["version"] == 3
        assert _revision(client) == bumped["revision"] + 1


def test_media_clear_storyboard_metadata_survives_concurrent_patch(monkeypatch):
    with TestClient(create_app()) as client:
        asset_id, revision = _import_asset(
            client,
            "分镜清理.mp4",
            kind="video",
            video_segments=[
                {
                    "start_sec": 0,
                    "end_sec": 1.0,
                    "thumbnail": "/storyboards/ast_0001/frame_001.png",
                }
            ],
        )
        original_get_asset = repo.get_asset
        bumped: dict[str, int] = {}
        racing = {"armed": True}

        def racing_get_asset(target):
            record = original_get_asset(target)
            if target == asset_id and racing["armed"]:
                # 先解除武装再走 HTTP：PATCH 路由自身也会调用 repo.get_asset，避免递归。
                racing["armed"] = False
                response = client.patch(
                    f"{ASSETS}/{asset_id}",
                    headers=AUTH,
                    json={
                        "name": "分镜清理-外部改名.mp4",
                        "expected_version": revision,
                    },
                )
                assert response.status_code == 200, response.text
                bumped["revision"] = response.json()["revision"]
            return record

        monkeypatch.setattr(repo, "get_asset", racing_get_asset)
        cleared = media_repo._clear_storyboard_metadata([asset_id], {}, set())
        assert cleared == 1
        asset = client.get(f"{ASSETS}/{asset_id}", headers=AUTH).json()["asset"]
        segments = asset["metadata"]["video_segments"]
        assert segments[0]["thumbnail"] is None
        assert asset["version"] == 3
        assert _revision(client) == bumped["revision"] + 1


def test_concurrent_same_version_patch_has_single_winner():
    with TestClient(create_app()) as client:
        asset_id, revision = _import_asset(client)
        barrier = threading.Barrier(2)
        outcomes: list[tuple[str, object]] = []
        lock = threading.Lock()

        def worker(name: str):
            try:
                barrier.wait(timeout=10)
                result = repo.update_asset(
                    asset_id, {"name": name, "expected_version": revision}
                )
                with lock:
                    outcomes.append(("ok", result))
            except threading.BrokenBarrierError:
                return
            except CleanroomException as exc:
                with lock:
                    outcomes.append(("err", exc))
            finally:
                if barrier.n_waiting:
                    barrier.abort()

        threads = [
            threading.Thread(target=worker, args=(f"并发写入-{index}.png",))
            for index in (1, 2)
        ]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join(timeout=30)
        assert not any(thread.is_alive() for thread in threads), "并发线程未在超时内退出"

        assert len(outcomes) == 2
        wins = [value for kind, value in outcomes if kind == "ok"]
        conflicts = [value for kind, value in outcomes if kind == "err"]
        assert len(wins) == 1 and len(conflicts) == 1
        assert conflicts[0].status_code == 409
        assert conflicts[0].code == "VERSION_CONFLICT"
        final_asset = client.get(f"{ASSETS}/{asset_id}", headers=AUTH).json()["asset"]
        assert final_asset["version"] == 2
        assert final_asset["name"] == wins[0]["asset"]["name"]
        assert _revision(client) == revision + 1


@pytest.fixture(scope="module")
def chrome_browser():
    """真实浏览器：按失败关闭原则，缺浏览器时显式 skip，不伪造前端行为证据。"""
    from playwright_support import (
        browser_channel_available,
        launch_chromium,
        open_playwright,
    )

    if not browser_channel_available():
        pytest.skip("系统 Chrome 与 Playwright 自带内核均不可用；未取得真实浏览器证据")
    browser_api = pytest.importorskip("playwright.sync_api")
    with open_playwright(browser_api) as playwright:
        try:
            instance = launch_chromium(playwright)
        except browser_api.Error as exc:
            pytest.skip(f"系统 Chrome 与 Playwright 自带内核均无法启动：{exc}")
        try:
            yield instance
        finally:
            instance.close()


def _proxy_to_testclient(client, request, route, *, headers=AUTH, on_response=None) -> None:
    """把浏览器请求转发到真实后端 TestClient；仅放行 testserver 同源请求。"""
    parsed = urlsplit(request.url)
    if parsed.hostname != "testserver":
        route.abort()
        return
    path = parsed.path + ("?" + parsed.query if parsed.query else "")
    proxy_headers = dict(headers)
    content_type = request.headers.get("content-type")
    if content_type:
        proxy_headers["content-type"] = content_type
    response = client.request(
        request.method, path, headers=proxy_headers, content=request.post_data
    )
    if on_response is not None:
        on_response(request, parsed, response)
    route.fulfill(
        status=response.status_code,
        body=response.content,
        headers={
            "content-type": response.headers.get("content-type", "text/plain")
        },
    )


@pytest.mark.browser
def test_settings_detail_rename_refreshes_registry_revision_between_writes(
    chrome_browser,
):
    """真实详情页改名连续两次：首次成功后推进 registryStatus.revision，第二次用新版本成功。"""
    patch_requests: list[dict] = []
    patch_statuses: list[int] = []
    with TestClient(create_app()) as client:
        asset_id, revision = _import_asset(
            client, "配音样音.mp3", kind="audio", headers=ADMIN
        )
        page = chrome_browser.new_page(viewport={"width": 1440, "height": 900})

        def record_patch(request, parsed, response):
            if parsed.path == f"{ASSETS}/{asset_id}" and request.method == "PATCH":
                patch_requests.append(json.loads(request.post_data or "{}"))
                patch_statuses.append(response.status_code)

        page.route(
            "**/*",
            lambda route: _proxy_to_testclient(
                client,
                route.request,
                route,
                headers=ADMIN,
                on_response=record_patch,
            ),
        )
        try:
            page.goto(
                "http://testserver/static/embeds/asset-manager.html",
                wait_until="domcontentloaded",
            )
            page.wait_for_function(
                "() => Boolean(document.querySelector('#assetManagerRoot'))",
                timeout=30000,
            )
            outcome = page.evaluate(
                """async (assetId) => {
                    const app = await import('/static/js/modules/asset-manager.js');
                    await app.gwLoad('settings');
                    const detail = await fetch(`/api/asset-registry/assets/${assetId}`).then(r => r.json());
                    await app.gwCall('preview', 'showDetailPreview', 'registry', assetId, {items: [detail.asset]});
                    const input = document.querySelector('.asset-detail-viewer [data-detail-name-input]');
                    if (!input) throw new Error('详情页未渲染文件名编辑器');
                    const before = Number(app.registryStatus?.revision);
                    input.value = '配音样音-改名一.mp3';
                    await app.gwCall('settings', 'saveDetailViewerName');
                    const afterFirst = Number(app.registryStatus?.revision);
                    const secondInput = document.querySelector('.asset-detail-viewer [data-detail-name-input]') || input;
                    secondInput.value = '配音样音-改名二.mp3';
                    await app.gwCall('settings', 'saveDetailViewerName');
                    const afterSecond = Number(app.registryStatus?.revision);
                    return {before, afterFirst, afterSecond};
                }""",
                asset_id,
            )
        finally:
            page.close()

        assert patch_statuses == [200, 200]
        assert [body["name"] for body in patch_requests] == [
            "配音样音-改名一.mp3",
            "配音样音-改名二.mp3",
        ]
        assert [body["expected_version"] for body in patch_requests] == [
            revision,
            revision + 1,
        ]
        assert outcome == {
            "before": revision,
            "afterFirst": revision + 1,
            "afterSecond": revision + 2,
        }
        readback = client.get(f"{ASSETS}/{asset_id}", headers=AUTH).json()["asset"]
        assert readback["name"] == "配音样音-改名二.mp3"
        assert readback["version"] == 3
        assert _revision(client) == revision + 2


@pytest.mark.browser
def test_governance_restore_asset_sends_expected_version_and_refreshes(
    chrome_browser,
):
    """真实治理页恢复：版本缺失/非法不发请求并刷新；合法带版本；409 后刷新版本再重试成功。"""
    overview_revisions: list[object] = []
    restore_requests: list[dict] = []
    state: dict[str, object] = {"revision": None, "restore_mode": "ok"}
    with TestClient(create_app()) as client:
        page = chrome_browser.new_page(viewport={"width": 1440, "height": 900})

        def handle(route):
            request = route.request
            parsed = urlsplit(request.url)
            if parsed.hostname != "testserver":
                route.abort()
                return
            if (
                parsed.path == f"{BASE}/governance/overview"
                and request.method == "GET"
            ):
                overview_revisions.append(state["revision"])
                route.fulfill(
                    status=200,
                    headers={"content-type": "application/json"},
                    body=json.dumps(
                        {
                            "assets": [
                                {
                                    "asset_id": "ast_ui_restore",
                                    "id": "rcy_ui_restore",
                                    "original_filename": "归档素材.png",
                                }
                            ],
                            "projects": [],
                            "canvases": [],
                            "outbox": {},
                            "revision": state["revision"],
                        },
                        ensure_ascii=False,
                    ),
                )
                return
            if (
                parsed.path
                == f"{BASE}/governance/assets/ast_ui_restore/restore"
                and request.method == "POST"
            ):
                restore_requests.append(json.loads(request.post_data or "{}"))
                if state["restore_mode"] == "conflict":
                    state["restore_mode"] = "ok"
                    state["revision"] = 8
                    route.fulfill(
                        status=409,
                        headers={"content-type": "application/json"},
                        body=json.dumps(
                            {
                                "detail": {
                                    "code": "VERSION_CONFLICT",
                                    "message": "注册表版本冲突，请重新读取后重试",
                                }
                            },
                            ensure_ascii=False,
                        ),
                    )
                    return
                state["revision"] = 9
                route.fulfill(
                    status=200,
                    headers={"content-type": "application/json"},
                    body=json.dumps(
                        {
                            "asset_id": "ast_ui_restore",
                            "restored": True,
                            "revision": 9,
                            "data_status": "ok",
                        }
                    ),
                )
                return
            _proxy_to_testclient(client, request, route)

        page.route("**/*", handle)
        try:
            page.goto(
                "http://testserver/static/embeds/governance.html",
                wait_until="domcontentloaded",
            )
            button = page.locator(".btn-restore-asset")
            button.wait_for(state="visible", timeout=30000)

            # 场景 1：revision 缺失（null）与非法（字符串）均不发恢复请求，仅提示并刷新。
            for invalid_revision in (None, "not-a-number"):
                state["revision"] = invalid_revision
                page.reload(wait_until="domcontentloaded")
                button.wait_for(state="visible", timeout=30000)
                before = len(overview_revisions)
                with page.expect_response(
                    f"**{BASE}/governance/overview"
                ) as refresh_info:
                    button.click()
                assert refresh_info.value.status == 200
                assert len(overview_revisions) == before + 1
                assert restore_requests == []
                assert "visible" in (
                    page.locator("#govToast").get_attribute("class") or ""
                )

            # 场景 2：合法 revision=7 → 请求体携带 expected_version=7；409 后刷新为 8。
            state["revision"] = 7
            state["restore_mode"] = "conflict"
            page.reload(wait_until="domcontentloaded")
            button.wait_for(state="visible", timeout=30000)
            with (
                page.expect_response(f"**{BASE}/governance/overview") as refresh_info,
                page.expect_response(
                    f"**{BASE}/governance/assets/ast_ui_restore/restore"
                ) as conflict_info,
            ):
                button.click()
            assert conflict_info.value.status == 409
            assert refresh_info.value.status == 200
            assert restore_requests[-1] == {
                "recycle_entry_id": "rcy_ui_restore",
                "expected_version": 7,
            }

            # 场景 3：刷新后当前版本为 8 → 再次点击使用 8 并成功。
            button.wait_for(state="visible", timeout=15000)
            with (
                page.expect_response(f"**{BASE}/governance/overview") as success_refresh,
                page.expect_response(
                    f"**{BASE}/governance/assets/ast_ui_restore/restore"
                ) as success_info,
            ):
                button.click()
            assert success_info.value.status == 200
            assert success_refresh.value.status == 200
            assert restore_requests[-1] == {
                "recycle_entry_id": "rcy_ui_restore",
                "expected_version": 8,
            }
        finally:
            page.close()
