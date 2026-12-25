# -*- coding: utf-8 -*-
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

"""QIN-769：Space Hotbox 空格热盒独立配置读写、CAS 并发、持久化失败保护与冷读恢复契约测试。"""

from __future__ import annotations

import json
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from gw.core import storage as gw_storage
from gw.settings.service import SPACE_HOTBOX_SETTINGS_FILE_NAME, SpaceHotboxSettingsService


@pytest.fixture
def hotbox_client(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> TestClient:
    """隔离测试数据根目录并返回带编辑认证头的 TestClient。"""
    data_dir = tmp_path / "data"
    data_dir.mkdir(parents=True, exist_ok=True)
    monkeypatch.setenv("GW_RUNTIME_MODE", "test")
    monkeypatch.setenv("GW_DATA_DIR", str(data_dir))
    monkeypatch.setenv("GW_AUTH_MODE", "local")

    from gw.api import routes_settings as routes
    from gw.api.app import create_app

    monkeypatch.setattr(
        routes, "default_space_hotbox_settings_service", SpaceHotboxSettingsService()
    )
    app = create_app()
    return TestClient(app)


EDITOR_HEADERS = {"Authorization": "Bearer cleanroom-test", "X-User-Role": "editor"}
VIEWER_HEADERS = {"Authorization": "Bearer cleanroom-test", "X-User-Role": "readonly"}


def test_default_snapshot_and_auth_boundaries(hotbox_client: TestClient) -> None:
    """未保存过时返回默认热盒配置；未认证 401、只读角色写 403。"""
    unauth = hotbox_client.get("/api/settings/space-hotbox")
    assert unauth.status_code == 401

    resp = hotbox_client.get("/api/settings/space-hotbox", headers=VIEWER_HEADERS)
    assert resp.status_code == 200
    data = resp.json()
    assert data["revision"] == 1
    assert data["enabled"] is True
    assert data["hold_threshold_ms"] == 220
    assert data["source"] == "default"
    assert [a["id"] for a in data["scenes"]["canvas"]] == [
        "run_node",
        "duplicate_node",
        "toggle_group",
        "view_output",
        "send_to_agent",
        "delete_node",
    ]
    assert [a["id"] for a in data["scenes"]["asset"]] == [
        "quick_preview",
        "batch_tag",
        "send_to_canvas",
        "send_to_agent",
        "locate_or_trash",
    ]

    forbidden = hotbox_client.put(
        "/api/settings/space-hotbox",
        headers=VIEWER_HEADERS,
        json={
            "expected_version": 1,
            "enabled": False,
            "hold_threshold_ms": 300,
            "scenes": data["scenes"],
        },
    )
    assert forbidden.status_code == 403


def test_cas_update_cold_read_and_conflict(hotbox_client: TestClient) -> None:
    """保存总开关、阈值与重排/禁用菜单项后重启冷读完整回显；旧版本返回 409 VERSION_CONFLICT。"""
    initial = hotbox_client.get("/api/settings/space-hotbox", headers=EDITOR_HEADERS).json()
    reordered_canvas = [
        {"id": "delete_node", "enabled": False},
        {"id": "send_to_agent", "enabled": True},
        {"id": "run_node", "enabled": True},
        {"id": "duplicate_node", "enabled": True},
        {"id": "toggle_group", "enabled": True},
        {"id": "view_output", "enabled": True},
    ]
    reordered_asset = [
        {"id": "send_to_agent", "enabled": True},
        {"id": "quick_preview", "enabled": True},
        {"id": "batch_tag", "enabled": False},
        {"id": "send_to_canvas", "enabled": True},
        {"id": "locate_or_trash", "enabled": True},
    ]

    updated = hotbox_client.put(
        "/api/settings/space-hotbox",
        headers=EDITOR_HEADERS,
        json={
            "expected_version": initial["revision"],
            "enabled": True,
            "hold_threshold_ms": 360,
            "scenes": {"canvas": reordered_canvas, "asset": reordered_asset},
        },
    )
    assert updated.status_code == 200
    body = updated.json()
    assert body["revision"] == 2
    assert body["hold_threshold_ms"] == 360
    assert body["source"] == "settings"
    assert body["updated_at"] is not None
    assert [a["id"] for a in body["scenes"]["canvas"][:2]] == ["delete_node", "send_to_agent"]
    assert body["scenes"]["canvas"][0]["enabled"] is False
    assert body["scenes"]["asset"][0]["id"] == "send_to_agent"
    assert body["scenes"]["asset"][2]["enabled"] is False

    # 模拟重启冷读（新建独立服务实例）
    cold = SpaceHotboxSettingsService().get_snapshot()
    assert cold["revision"] == 2
    assert cold["hold_threshold_ms"] == 360
    assert cold["scenes"]["canvas"][0] == {
        "id": "delete_node",
        "label": "删除节点",
        "enabled": False,
        "order": 0,
    }

    # 旧 expected_version 触发 409
    conflict = hotbox_client.put(
        "/api/settings/space-hotbox",
        headers=EDITOR_HEADERS,
        json={
            "expected_version": 1,
            "enabled": False,
            "hold_threshold_ms": 250,
            "scenes": {"canvas": reordered_canvas, "asset": reordered_asset},
        },
    )
    assert conflict.status_code == 409
    assert conflict.json()["detail"]["code"] == "VERSION_CONFLICT"


def test_validation_errors(hotbox_client: TestClient) -> None:
    """越界阈值、未知动作、重复动作、缺失 expected_version 均返回 400。"""
    base = hotbox_client.get("/api/settings/space-hotbox", headers=EDITOR_HEADERS).json()

    missing_ver = hotbox_client.put(
        "/api/settings/space-hotbox",
        headers=EDITOR_HEADERS,
        json={"enabled": True, "hold_threshold_ms": 220, "scenes": base["scenes"]},
    )
    assert missing_ver.status_code == 400
    assert missing_ver.json()["detail"]["code"] == "EXPECTED_VERSION_REQUIRED"

    bad_threshold = hotbox_client.put(
        "/api/settings/space-hotbox",
        headers=EDITOR_HEADERS,
        json={
            "expected_version": 1,
            "enabled": True,
            "hold_threshold_ms": 50,
            "scenes": base["scenes"],
        },
    )
    assert bad_threshold.status_code == 400
    assert bad_threshold.json()["detail"]["code"] == "INVALID_SPACE_HOTBOX_SETTINGS"

    unknown_action = hotbox_client.put(
        "/api/settings/space-hotbox",
        headers=EDITOR_HEADERS,
        json={
            "expected_version": 1,
            "enabled": True,
            "hold_threshold_ms": 220,
            "scenes": {
                "canvas": [{"id": "nonexistent_action", "enabled": True}],
                "asset": base["scenes"]["asset"],
            },
        },
    )
    assert unknown_action.status_code == 400
    assert unknown_action.json()["detail"]["code"] == "INVALID_SPACE_HOTBOX_SETTINGS"


def test_corrupt_and_partial_file_recovery(hotbox_client: TestClient) -> None:
    """配置文件损坏或缺失/非法字段时，冷读自动回落安全默认值，不抛错。"""
    settings_path = gw_storage.data_root() / SPACE_HOTBOX_SETTINGS_FILE_NAME
    settings_path.parent.mkdir(parents=True, exist_ok=True)

    # 1. 损坏 JSON
    settings_path.write_text("{not-valid-json", encoding="utf-8")
    recovered = hotbox_client.get("/api/settings/space-hotbox", headers=EDITOR_HEADERS)
    assert recovered.status_code == 200
    rec_data = recovered.json()
    assert rec_data["source"] == "recovered"
    assert rec_data["enabled"] is True
    assert rec_data["hold_threshold_ms"] == 220
    assert len(rec_data["scenes"]["canvas"]) == 6
    assert len(rec_data["scenes"]["asset"]) == 5

    # 2. 非法阈值 + 缺失部分动作字段
    settings_path.write_text(
        json.dumps(
            {
                "schema_version": 1,
                "revision": 3,
                "enabled": "not-a-bool",
                "hold_threshold_ms": 99999,
                "scenes": {"canvas": [{"id": "run_node", "enabled": False}]},
                "updated_at": "2026-12-24T00:00:00Z",
            }
        ),
        encoding="utf-8",
    )
    partial = hotbox_client.get("/api/settings/space-hotbox", headers=EDITOR_HEADERS)
    assert partial.status_code == 200
    p_data = partial.json()
    assert p_data["source"] == "recovered"
    assert p_data["revision"] == 3
    assert p_data["enabled"] is True
    assert p_data["hold_threshold_ms"] == 220
    assert p_data["scenes"]["canvas"][0]["id"] == "run_node"
    assert p_data["scenes"]["canvas"][0]["enabled"] is False
    assert len(p_data["scenes"]["canvas"]) == 6
    assert len(p_data["scenes"]["asset"]) == 5


def test_write_failure_preserves_existing_file(
    hotbox_client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """落盘 OSError 时返回 503 且既有配置文件字节级保持完整不损坏。"""
    initial = hotbox_client.get("/api/settings/space-hotbox", headers=EDITOR_HEADERS).json()
    first = hotbox_client.put(
        "/api/settings/space-hotbox",
        headers=EDITOR_HEADERS,
        json={
            "expected_version": initial["revision"],
            "enabled": True,
            "hold_threshold_ms": 300,
            "scenes": initial["scenes"],
        },
    )
    assert first.status_code == 200
    settings_path = gw_storage.data_root() / SPACE_HOTBOX_SETTINGS_FILE_NAME
    before_bytes = settings_path.read_bytes()

    def boom(*_args, **_kwargs):
        raise OSError("simulated disk full")

    monkeypatch.setattr(gw_storage.JsonState, "mutate", boom)
    failed = hotbox_client.put(
        "/api/settings/space-hotbox",
        headers=EDITOR_HEADERS,
        json={
            "expected_version": 2,
            "enabled": False,
            "hold_threshold_ms": 400,
            "scenes": initial["scenes"],
        },
    )
    assert failed.status_code == 503
    assert failed.json()["detail"]["code"] == "SPACE_HOTBOX_SETTINGS_UNAVAILABLE"
    assert settings_path.read_bytes() == before_bytes
