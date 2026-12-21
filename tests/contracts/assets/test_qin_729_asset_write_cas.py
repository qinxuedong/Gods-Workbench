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

真实验收口径：全部走真实路由与真实落盘，不 mock 业务 CAS；内部后台回写仅
在无法安全拉起 ffmpeg 的帧抽取边界做最小替身，以验证内部入口的版本绑定语义。
"""

from __future__ import annotations

import threading
from pathlib import Path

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
            barrier.wait(timeout=10)
            try:
                result = repo.update_asset(
                    asset_id, {"name": name, "expected_version": revision}
                )
                with lock:
                    outcomes.append(("ok", result))
            except CleanroomException as exc:
                with lock:
                    outcomes.append(("err", exc))

        threads = [
            threading.Thread(target=worker, args=(f"并发写入-{index}.png",))
            for index in (1, 2)
        ]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join(timeout=30)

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


def test_frontend_patch_and_restore_pass_expected_version():
    root = Path(__file__).resolve().parents[3]
    settings = (root / "web/js/modules/asset-manager/settings.js").read_text(
        encoding="utf-8"
    )
    assert "requireExpectedVersion(registryStatus?.revision" in settings
    assert "expected_version" in settings
    governance = (root / "web/js/modules/governance.js").read_text(encoding="utf-8")
    assert "expected_version: expectedVersion" in governance
    assert "currentOverview?.revision" in governance
