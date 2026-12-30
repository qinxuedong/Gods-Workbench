"""QIN-725：跨类型 content_labels 模型、人工审校、CAS 与行级存储契约。"""

from __future__ import annotations

import json
import sqlite3
from pathlib import Path
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

from gw.api.app import create_app
from gw.asset_registry import repository as repo
from gw.asset_registry import store as registry_store
from gw.asset_registry import video_descriptions
from gw.core import storage
from gw.core.errors import CleanroomException

EDITOR = {"Authorization": "Bearer cleanroom-test", "X-User-Role": "editor"}
READONLY = {"Authorization": "Bearer cleanroom-test", "X-User-Role": "readonly"}
SECRET = "sk-qin725-secret-value-do-not-leak"  # noqa: S105  # 测试用例固定占位凭据或常量，非真实密钥


@pytest.fixture(autouse=True)
def registry_runtime():
    repo._REGISTRY_SNAPSHOT_CACHE = None
    repo._SNAPSHOT_PATHS_CACHE = None
    repo._REMOVED_ROOTS_CACHE = None
    registry_store.close_cached_writers()
    yield
    registry_store.close_cached_writers()
    repo._REGISTRY_SNAPSHOT_CACHE = None
    repo._SNAPSHOT_PATHS_CACHE = None
    repo._REMOVED_ROOTS_CACHE = None


def _fake_provider_service():
    snapshot = SimpleNamespace(
        providers=[
            {
                "provider_id": "provider-local",
                "enabled": True,
                "chat_models": ["vision-model"],
                "api_key": SECRET,
            },
            {
                "provider_id": "provider-off",
                "enabled": False,
                "chat_models": ["vision-model"],
            },
        ]
    )
    return SimpleNamespace(get_snapshot=lambda: snapshot)


@pytest.fixture()
def provider_whitelist(monkeypatch):
    monkeypatch.setattr("gw.settings.default_provider_service", _fake_provider_service())
    monkeypatch.setattr(
        "gw.settings.chat.complete_messages",
        lambda *_args, **_kwargs: pytest.fail("内容标签链路不得发起模型外呼"),
    )


@pytest.fixture()
def client(provider_whitelist):
    with TestClient(create_app()) as test_client:
        yield test_client


def _asset(asset_id: str, *, version: int = 1, metadata=None, **extra):
    record = {
        "asset_id": asset_id,
        "root_id": "root_a",
        "storage_root_id": "root_a",
        "canonical_relpath": f"clips/{asset_id}.mp4",
        "display_path": f"clips/{asset_id}.mp4",
        "name": f"{asset_id}.mp4",
        "kind": "indexed",
        "size_bytes": 100,
        "modified_at": "2026-01-01T00:00:00Z",
        "metadata": metadata if metadata is not None else {},
        "tags": [],
        "version": version,
        "created_at": "2026-01-01T00:00:00Z",
        "updated_at": "2026-01-01T00:00:00Z",
    }
    record.update(extra)
    return record


def _seed(assets: dict, *, revision: int = 7):
    raw = repo._blank()
    raw["revision"] = revision
    raw["assets"] = assets
    storage.save(repo.NS_REGISTRY, raw)
    repo._REGISTRY_SNAPSHOT_CACHE = None
    repo._SNAPSHOT_PATHS_CACHE = None
    repo._REMOVED_ROOTS_CACHE = None
    return raw


def _labels_url(asset_id: str) -> str:
    return f"/api/asset-registry/assets/{asset_id}/content-labels"


def _db_path() -> Path:
    return storage.data_root() / registry_store.REGISTRY_DB_FILENAME


def _sqlite_asset_payload(asset_id: str) -> dict:
    conn = sqlite3.connect(str(_db_path()))
    try:
        row = conn.execute(
            "SELECT payload FROM registry_assets WHERE asset_id=?", (asset_id,)
        ).fetchone()
    finally:
        conn.close()
    assert row is not None
    return json.loads(row[0])


def test_content_labels_default_and_manual_review_roundtrip(client):
    segments = [
        {"start_sec": 0.0, "end_sec": 2.0, "summary": "旧摘要", "tags": ["旧标签"]}
    ]
    _seed({"asset_labels": _asset("asset_labels", version=2, metadata={"video_segments": segments})})

    response = client.get(_labels_url("asset_labels"), headers=EDITOR)
    assert response.status_code == 200, response.text
    body = response.json()
    assert body == {
        "asset_id": "asset_labels",
        "version": 2,
        "content_labels": [],
        "data_status": "ok",
    }
    # 只读缺省不改写旧记录
    assert "content_labels" not in repo.get_asset("asset_labels")

    response = client.put(
        _labels_url("asset_labels"),
        headers=EDITOR,
        json={"expected_version": 2, "labels": [{"label": " 海边 ", "status": "confirmed"}]},
    )
    assert response.status_code == 200, response.text
    created = response.json()
    assert created["asset_id"] == "asset_labels"
    assert created["version"] == 3
    assert created["revision"] == 8
    assert created["updated"] is True
    assert created["data_status"] == "ok"
    labels = created["content_labels"]
    assert len(labels) == 1
    assert labels[0]["label"] == "海边"
    assert labels[0]["source"] == "manual"
    assert labels[0]["confidence"] is None
    assert labels[0]["status"] == "confirmed"
    assert labels[0]["model"] is None
    assert isinstance(labels[0]["updated_at"], str) and labels[0]["updated_at"]
    assert set(labels[0]) == {"label", "source", "confidence", "status", "model", "updated_at"}

    # GET 与资产详情读回一致；既有 video_segments 兼容读路径保持原样
    get_body = client.get(_labels_url("asset_labels"), headers=READONLY).json()
    assert get_body["version"] == 3
    assert get_body["content_labels"] == labels
    detail = client.get("/api/asset-registry/assets/asset_labels", headers=EDITOR).json()
    assert detail["asset"]["content_labels"] == labels
    assert detail["asset"]["metadata"]["video_segments"] == segments

    # 同值重复 PUT 幂等：不递增版本与 revision
    repeated = client.put(
        _labels_url("asset_labels"),
        headers=EDITOR,
        json={"expected_version": 3, "labels": [{"label": "海边", "status": "confirmed"}]},
    )
    assert repeated.status_code == 200, repeated.text
    assert repeated.json()["updated"] is False
    assert repeated.json()["version"] == 3
    assert repeated.json()["revision"] == 8

    # 对不存在的标签人工 rejected 写入持久占位
    rejected = client.put(
        _labels_url("asset_labels"),
        headers=EDITOR,
        json={"expected_version": 3, "labels": [{"label": "夜景", "status": "rejected"}]},
    )
    assert rejected.status_code == 200, rejected.text
    assert rejected.json()["version"] == 4
    by_label = {item["label"]: item for item in rejected.json()["content_labels"]}
    assert by_label["夜景"]["source"] == "manual"
    assert by_label["夜景"]["status"] == "rejected"
    assert by_label["夜景"]["confidence"] is None
    assert by_label["夜景"]["model"] is None

    # 人工改判既有标签：状态切换但保留原标签拼写
    toggled = client.put(
        _labels_url("asset_labels"),
        headers=EDITOR,
        json={
            "expected_version": 4,
            "labels": [{"label": "海边", "status": "rejected"}],
        },
    )
    assert toggled.status_code == 200, toggled.text
    by_label = {item["label"]: item for item in toggled.json()["content_labels"]}
    assert by_label["海边"]["status"] == "rejected"
    assert by_label["海边"]["source"] == "manual"
    assert toggled.json()["version"] == 5

    # 既有 PATCH 资产更新与 video_segments 写路径不触碰 content_labels
    current = repo.get_asset("asset_labels")
    repo.update_asset(
        "asset_labels",
        {"expected_version": toggled.json()["revision"], "tags": ["t1"], "name": "renamed.mp4"},
    )
    assert repo.get_content_labels("asset_labels")["content_labels"] == current["content_labels"]
    assert repo.get_asset("asset_labels")["metadata"]["video_segments"] == segments


def test_manual_label_validation_cas_conflict_and_limits(client):
    _seed({"asset_validate": _asset("asset_validate", version=1)})

    invalid_bodies = [
        {"expected_version": 1, "labels": [{"label": "x", "status": "confirmed"}], "api_key": SECRET},
        {"expected_version": 1, "labels": [{"label": "x", "status": "confirmed", "api_key": SECRET}]},
        {"expected_version": 1, "labels": [{"label": "x", "status": "auto"}]},
        {"expected_version": 1, "labels": [{"label": "   ", "status": "confirmed"}]},
        {"expected_version": 1, "labels": [{"label": "a" * 81, "status": "confirmed"}]},
        {
            "expected_version": 1,
            "labels": [{"label": "Tag", "status": "confirmed"}, {"label": "tag", "status": "rejected"}],
        },
        {"expected_version": 1, "labels": []},
        {"expected_version": 0, "labels": [{"label": "x", "status": "confirmed"}]},
        {"expected_version": "1", "labels": [{"label": "x", "status": "confirmed"}]},
        {"expected_version": True, "labels": [{"label": "x", "status": "confirmed"}]},
        {"labels": [{"label": "x", "status": "confirmed"}]},
        {"expected_version": 1},
    ]
    for body in invalid_bodies:
        response = client.put(_labels_url("asset_validate"), headers=EDITOR, json=body)
        assert response.status_code == 400, (body, response.text)
        detail = response.json()["detail"]
        assert detail["code"] == "INVALID_REQUEST"
        assert SECRET not in json.dumps(response.json())
    assert repo.get_content_labels("asset_validate")["content_labels"] == []

    # 超过上限：整笔拒绝且不落盘
    too_many = [
        {"label": f"label-{index}", "status": "confirmed"} for index in range(201)
    ]
    response = client.put(
        _labels_url("asset_validate"),
        headers=EDITOR,
        json={"expected_version": 1, "labels": too_many},
    )
    assert response.status_code == 400, response.text
    assert response.json()["detail"]["code"] == "CONTENT_LABELS_LIMIT_EXCEEDED"
    assert repo.get_content_labels("asset_validate")["content_labels"] == []
    assert repo.get_asset("asset_validate")["version"] == 1

    # 版本冲突 409：附 expected_version / current_version / asset_id，数据未变
    conflict = client.put(
        _labels_url("asset_validate"),
        headers=EDITOR,
        json={"expected_version": 99, "labels": [{"label": "x", "status": "confirmed"}]},
    )
    assert conflict.status_code == 409, conflict.text
    detail = conflict.json()["detail"]
    assert detail["code"] == "VERSION_CONFLICT"
    assert detail["expected_version"] == 99
    assert detail["current_version"] == 1
    assert detail["asset_id"] == "asset_validate"
    assert repo.get_content_labels("asset_validate")["content_labels"] == []

    assert client.get(_labels_url("asset_missing"), headers=EDITOR).status_code == 404
    assert (
        client.put(
            _labels_url("asset_missing"),
            headers=EDITOR,
            json={"expected_version": 1, "labels": [{"label": "x", "status": "confirmed"}]},
        ).status_code
        == 404
    )


def test_manual_label_auth_and_project_write_scope(client):
    _seed(
        {
            "asset_auth": _asset("asset_auth", version=1),
            "asset_project": _asset("asset_project", version=1, project_id="project_missing"),
        }
    )
    assert client.get(_labels_url("asset_auth")).status_code == 401
    assert (
        client.put(
            _labels_url("asset_auth"),
            json={"expected_version": 1, "labels": [{"label": "x", "status": "confirmed"}]},
        ).status_code
        == 401
    )

    forbidden = client.put(
        _labels_url("asset_auth"),
        headers=READONLY,
        json={"expected_version": 1, "labels": [{"label": "x", "status": "confirmed"}]},
    )
    assert forbidden.status_code == 403, forbidden.text
    assert repo.get_content_labels("asset_auth")["content_labels"] == []

    # 项目上下文不可写时 fail closed（与 PATCH /assets/{asset_id} 同口径 404）
    project_denied = client.put(
        _labels_url("asset_project"),
        headers=EDITOR,
        json={"expected_version": 1, "labels": [{"label": "x", "status": "confirmed"}]},
    )
    assert project_denied.status_code == 404, project_denied.text
    assert project_denied.json()["detail"]["code"] == "ASSET_NOT_FOUND"
    assert repo.get_content_labels("asset_project")["content_labels"] == []


def test_auto_merge_respects_manual_priority_whitelist_and_cas(provider_whitelist):
    _seed({"asset_auto": _asset("asset_auto", version=3)})

    created = repo.merge_auto_content_labels(
        "asset_auto",
        expected_version=3,
        provider_id="provider-local",
        model="vision-model",
        labels=[{"label": "白天", "confidence": 0.9}],
    )
    assert created["updated"] is True
    assert created["version"] == 4
    assert created["revision"] == 8
    labels = created["content_labels"]
    assert len(labels) == 1
    assert labels[0]["label"] == "白天"
    assert labels[0]["source"] == "vlm"
    assert labels[0]["status"] == "auto"
    assert labels[0]["confidence"] == 0.9
    assert labels[0]["model"] == "vision-model"
    assert SECRET not in json.dumps(created)

    # 自动重跑仅更新既有 auto 条目的 confidence/model
    refreshed = repo.merge_auto_content_labels(
        "asset_auto",
        expected_version=4,
        provider_id="provider-local",
        model="vision-model",
        labels=[{"label": "白天", "confidence": 0.8}],
    )
    assert refreshed["updated"] is True
    assert refreshed["version"] == 5
    assert refreshed["revision"] == 9
    assert refreshed["content_labels"][0]["confidence"] == 0.8
    assert refreshed["content_labels"][0]["status"] == "auto"

    # 完全相同数值的自动重跑幂等：不递增版本
    unchanged = repo.merge_auto_content_labels(
        "asset_auto",
        expected_version=5,
        provider_id="provider-local",
        model="vision-model",
        labels=[{"label": "白天", "confidence": 0.8}],
    )
    assert unchanged["updated"] is False
    assert unchanged["version"] == 5
    assert unchanged["revision"] == 9

    # 人工确认既有 vlm 标签：保留 source/model/confidence，仅改 status/updated_at
    confirmed = repo.update_content_labels(
        "asset_auto", expected_version=5, labels=[{"label": "白天", "status": "confirmed"}]
    )
    assert confirmed["version"] == 6
    entry = confirmed["content_labels"][0]
    assert entry["status"] == "confirmed"
    assert entry["source"] == "vlm"
    assert entry["confidence"] == 0.8
    assert entry["model"] == "vision-model"

    # 后续自动重跑不得覆盖 confirmed
    blocked_confirm = repo.merge_auto_content_labels(
        "asset_auto",
        expected_version=6,
        provider_id="provider-local",
        model="vision-model",
        labels=[{"label": "白天", "confidence": 0.1}],
    )
    assert blocked_confirm["updated"] is False
    assert blocked_confirm["version"] == 6
    assert blocked_confirm["content_labels"][0]["status"] == "confirmed"
    assert blocked_confirm["content_labels"][0]["confidence"] == 0.8

    # 人工 rejected 占位（标签不存在时也持久化），自动重跑不得复活
    rejected = repo.update_content_labels(
        "asset_auto", expected_version=6, labels=[{"label": "夜景", "status": "rejected"}]
    )
    assert rejected["version"] == 7
    revived = repo.merge_auto_content_labels(
        "asset_auto",
        expected_version=7,
        provider_id="provider-local",
        model="vision-model",
        labels=[{"label": "夜景", "confidence": 0.95}],
    )
    assert revived["updated"] is False
    assert revived["version"] == 7
    entries = {item["label"]: item for item in revived["content_labels"]}
    assert entries["夜景"]["status"] == "rejected"
    assert entries["夜景"]["source"] == "manual"
    assert entries["夜景"]["confidence"] is None
    assert len(revived["content_labels"]) == 2

    # 新增自动标签不会删除/覆盖未出现在本次结果中的既有标签
    added = repo.merge_auto_content_labels(
        "asset_auto",
        expected_version=7,
        provider_id="provider-local",
        model="vision-model",
        labels=[{"label": "山", "confidence": 0.3}],
    )
    assert added["updated"] is True
    assert added["version"] == 8
    entries = {item["label"]: item for item in added["content_labels"]}
    assert set(entries) == {"白天", "夜景", "山"}
    assert entries["白天"]["status"] == "confirmed"
    assert entries["夜景"]["status"] == "rejected"
    assert entries["山"]["status"] == "auto"

    # 平台白名单校验（复用 video_descriptions 口径）
    with pytest.raises(CleanroomException) as exc:
        repo.merge_auto_content_labels(
            "asset_auto",
            expected_version=8,
            provider_id="provider-off",
            model="vision-model",
            labels=[{"label": "x", "confidence": 0.5}],
        )
    assert exc.value.code == "VLM_PROVIDER_UNAVAILABLE"
    with pytest.raises(CleanroomException) as exc:
        repo.merge_auto_content_labels(
            "asset_auto",
            expected_version=8,
            provider_id="provider-local",
            model="unknown-model",
            labels=[{"label": "x", "confidence": 0.5}],
        )
    assert exc.value.code == "VLM_MODEL_UNAVAILABLE"
    assert video_descriptions.validate_provider_selection("provider-local", "vision-model") is None
    with pytest.raises(CleanroomException) as exc:
        video_descriptions.validate_provider_selection("provider-off", "vision-model")
    assert exc.value.code == "VLM_PROVIDER_UNAVAILABLE"
    for kwargs in (
        {"provider_id": "", "model": "vision-model"},
        {"provider_id": "provider-local", "model": " "},
    ):
        with pytest.raises(CleanroomException) as exc:
            repo.merge_auto_content_labels(
                "asset_auto",
                expected_version=8,
                labels=[{"label": "x", "confidence": 0.5}],
                **kwargs,
            )
        assert exc.value.code == "INVALID_REQUEST"
    for labels in (
        [{"label": "x", "confidence": 1.2}],
        [{"label": "x", "confidence": -0.1}],
        [{"label": "x", "confidence": float("nan")}],
        [{"label": "x", "confidence": True}],
        [{"label": "x", "confidence": 0.5, "api_key": SECRET}],
        [{"label": "Dup", "confidence": 0.1}, {"label": "dup", "confidence": 0.2}],
    ):
        with pytest.raises(CleanroomException) as exc:
            repo.merge_auto_content_labels(
                "asset_auto",
                expected_version=8,
                provider_id="provider-local",
                model="vision-model",
                labels=labels,
            )
        assert exc.value.code == "INVALID_REQUEST"

    # 自动写 CAS 冲突 409
    with pytest.raises(CleanroomException) as exc:
        repo.merge_auto_content_labels(
            "asset_auto",
            expected_version=3,
            provider_id="provider-local",
            model="vision-model",
            labels=[{"label": "x", "confidence": 0.5}],
        )
    assert exc.value.status_code == 409
    assert exc.value.code == "VERSION_CONFLICT"
    envelope = exc.value.to_envelope().detail.model_dump(exclude_none=True)
    assert envelope["expected_version"] == 3
    assert envelope["current_version"] == 8
    assert envelope["asset_id"] == "asset_auto"
    assert repo.get_content_labels("asset_auto")["version"] == 8


def test_sqlite_row_level_write_and_reload(provider_whitelist):
    _seed(
        {
            "asset_target": _asset("asset_target", version=1),
            "asset_bystander": _asset("asset_bystander", version=1),
        }
    )
    json_path = storage.data_root() / "asset_registry.json"
    json_bytes_before = json_path.read_bytes()
    json_mtime_before = json_path.stat().st_mtime_ns

    first = repo.merge_auto_content_labels(
        "asset_target",
        expected_version=1,
        provider_id="provider-local",
        model="vision-model",
        labels=[{"label": "夜景", "confidence": 0.7}],
    )
    assert first["updated"] is True
    assert first["version"] == 2
    assert _db_path().is_file()
    json_bytes_after_first = json_path.read_bytes()
    json_mtime_after_first = json_path.stat().st_mtime_ns
    assert json_bytes_after_first == json_bytes_before
    assert json_mtime_after_first == json_mtime_before

    bystander_before = _sqlite_asset_payload("asset_bystander")
    target_before = _sqlite_asset_payload("asset_target")
    assert target_before["content_labels"][0]["label"] == "夜景"

    second = repo.update_content_labels(
        "asset_target", expected_version=2, labels=[{"label": "夜景", "status": "confirmed"}]
    )
    assert second["updated"] is True
    assert second["version"] == 3
    target_after = _sqlite_asset_payload("asset_target")
    assert target_after["version"] == 3
    assert target_after["content_labels"][0]["status"] == "confirmed"
    assert _sqlite_asset_payload("asset_bystander") == bystander_before
    assert json_path.read_bytes() == json_bytes_before
    assert json_path.stat().st_mtime_ns == json_mtime_before

    # 仅目标资产行发生变化：其余资产行数不变
    conn = sqlite3.connect(str(_db_path()))
    try:
        asset_ids = [
            row[0] for row in conn.execute("SELECT asset_id FROM registry_assets ORDER BY asset_id")
        ]
    finally:
        conn.close()
    assert asset_ids == ["asset_bystander", "asset_target"]

    # 模拟重启：清空进程缓存后重新从 SQLite 恢复
    registry_store.close_cached_writers()
    repo._REGISTRY_SNAPSHOT_CACHE = None
    repo._SNAPSHOT_PATHS_CACHE = None
    repo._REMOVED_ROOTS_CACHE = None
    restored = repo.get_content_labels("asset_target")
    assert restored["version"] == 3
    assert restored["content_labels"] == second["content_labels"]
    assert repo.get_asset("asset_target")["content_labels"] == second["content_labels"]
    assert repo.get_content_labels("asset_bystander")["content_labels"] == []
