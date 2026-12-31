# Copyright 2026 qinxuedong (Gods-Workbench Authors)
# SPDX-License-Identifier: FSL-1.1-Apache-2.0
"""QIN-789 (#1133) 同一物理 NAS 目录换盘符/UNC 挂载复用旧根与 asset_id 契约测试。"""

from __future__ import annotations

import contextlib
import json
import os
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from gw.api.app import create_app
from gw.asset_registry import index_jobs
from gw.asset_registry import repository as registry_repo
from gw.core import storage
from gw.core.errors import CleanroomException
from gw.settings.service import (
    default_storage_allowed_roots_service,
    default_storage_settings_service,
)

BASE = "/api/asset-registry"
ADMIN_AUTH = {"Authorization": "Bearer cleanroom-test", "X-User-Role": "admin"}
EDITOR_AUTH = {"Authorization": "Bearer cleanroom-test", "X-User-Role": "editor"}


def _wait_job(client: TestClient, job_id: str, timeout: float = 15.0) -> dict:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        resp = client.get(f"{BASE}/workspace-jobs/{job_id}", headers=ADMIN_AUTH)
        assert resp.status_code == 200, resp.text
        job = resp.json()["job"]
        if job["status"] in ("succeeded", "failed", "cancelled", "interrupted"):
            return job
        time.sleep(0.05)
    raise AssertionError(f"job {job_id} did not finish within {timeout}s")


@pytest.fixture
def isolated_env(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    data_dir = tmp_path / "data"
    data_dir.mkdir(parents=True, exist_ok=True)
    monkeypatch.setenv("GW_DATA_DIR", str(data_dir))
    monkeypatch.delenv("GW_ALLOWED_ROOTS", raising=False)
    monkeypatch.setattr(storage, "_ALLOWED_ROOTS_STATE_CACHE", None)
    monkeypatch.setattr(storage, "_ALLOWED_ROOTS_STATE_PATH_CACHE", None)
    if index_jobs._default:
        index_jobs._default.shutdown()
    index_jobs._default = None
    registry_repo.invalidate_removed_roots_cache()
    index_jobs.invalidate_root_facets_cache()
    yield tmp_path, data_dir
    if index_jobs._default:
        index_jobs._default.shutdown()
    index_jobs._default = None
    registry_repo.invalidate_removed_roots_cache()
    index_jobs.invalidate_root_facets_cache()


def _create_persistent_root_and_index(
    client: TestClient,
    root_dir: Path,
    source_id: str,
    source_name: str,
) -> tuple[str, str]:
    allowed_snap = client.get("/api/storage-settings/roots", headers=ADMIN_AUTH)
    assert allowed_snap.status_code == 200, allowed_snap.text
    added = client.post(
        "/api/storage-settings/roots",
        headers=ADMIN_AUTH,
        json={"path": str(root_dir), "expected_version": allowed_snap.json()["revision"]},
    )
    assert added.status_code == 200, added.text
    root_id = storage.root_identity_id(root_dir.resolve())

    settings_snap = client.get("/api/storage-settings", headers=ADMIN_AUTH)
    assert settings_snap.status_code == 200, settings_snap.text
    reg = client.post(
        BASE + "/reindex",
        headers={**ADMIN_AUTH, "Idempotency-Key": f"qin789-reg-{source_id}"},
        json={
            "background": True,
            "hash_files": False,
            "max_files": 100,
            "register_root": {
                "id": source_id,
                "name": source_name,
                "path": str(root_dir),
                "expected_version": settings_snap.json()["revision"],
            },
        },
    )
    assert reg.status_code == 202, reg.text
    job = _wait_job(client, reg.json()["job_id"])
    assert job["status"] == "succeeded", job

    assets = registry_repo.state().read()["assets"]
    matched = next(
        asset
        for asset in assets.values()
        if asset.get("root_id") == root_id and asset.get("canonical_relpath") == "clip.txt"
    )
    return root_id, str(matched["asset_id"])


def test_removed_unc_root_reused_via_mapped_drive_preserves_asset_id_and_cold_reads(
    isolated_env, monkeypatch: pytest.MonkeyPatch
):
    tmp_path, _data_dir = isolated_env
    unc_dir = tmp_path / "nas_unc_share"
    mapped_dir = tmp_path / "mapped_z_share"
    unc_dir.mkdir()
    mapped_dir.mkdir()
    (unc_dir / "clip.txt").write_text("nas-clip-v1", encoding="utf-8")
    (mapped_dir / "clip.txt").write_text("nas-clip-v1", encoding="utf-8")

    # 模拟同一物理 NAS 目录的 UNC 与映射盘等价（仅对这两目录返回 True）
    unc_key = storage.directory_path_key(str(unc_dir.resolve()))
    mapped_key = storage.directory_path_key(str(mapped_dir.resolve()))
    real_samefile = os.path.samefile

    def fake_samefile(left, right):
        with contextlib.suppress(Exception):  # 路径比较异常时回退到真实 samefile
            lk = storage.directory_path_key(str(Path(left)))
            rk = storage.directory_path_key(str(Path(right)))
            if {lk, rk} == {unc_key, mapped_key}:
                return True
        return real_samefile(left, right)

    monkeypatch.setattr(os.path, "samefile", fake_samefile)

    with TestClient(create_app()) as client:
        original_root_id, original_asset_id = _create_persistent_root_and_index(
            client, unc_dir, "local_extra_nas_unc", "NAS 原始素材"
        )

        # 移除原 UNC 允许根 -> 状态变为 removed（active=False），条目迁入 removed_extra_local_entries
        allowed_snap = client.get("/api/storage-settings/roots", headers=ADMIN_AUTH).json()
        removed = client.request(
            "DELETE",
            f"/api/storage-settings/roots/{original_root_id}",
            headers=ADMIN_AUTH,
            json={"expected_version": allowed_snap["revision"]},
        )
        assert removed.status_code == 200, removed.text
        assert any(
            item["root_id"] == original_root_id and not item["active"]
            for item in storage.storage_roots(allow_removed=True)
        )

        # 换映射盘路径调用别名建议：应识别历史 removed 根，返回 root_status="removed" 与 asset_count=1
        sugg = client.post(
            BASE + "/root-aliases/suggestions",
            headers=ADMIN_AUTH,
            json={"path": str(mapped_dir)},
        )
        assert sugg.status_code == 200, sugg.text
        body = sugg.json()
        assert len(body["candidates"]) == 1
        cand = body["candidates"][0]
        assert cand["storage_root_id"] == "local_extra_nas_unc"
        assert cand["name"] == "NAS 原始素材"
        assert cand["root_id"] == original_root_id
        assert cand["root_status"] == "removed"
        assert cand["asset_count"] == 1
        # 建议接口纯只读：不得隐式恢复或写 allowed_roots
        assert not any(
            item["root_id"] == original_root_id and item["active"]
            for item in storage.storage_roots(allow_removed=True)
        )

        # CAS 冲突校验：过期 expected_version 返回 409 且零写入
        stale = client.post(
            BASE + "/root-aliases/confirm",
            headers=ADMIN_AUTH,
            json={
                "path": str(mapped_dir),
                "storage_root_id": cand["storage_root_id"],
                "expected_version": body["revision"] + 5,
            },
        )
        assert stale.status_code == 409, stale.text
        assert stale.json()["detail"]["code"] == "VERSION_CONFLICT"

        # 正确 CAS 确认恢复并绑定映射盘别名
        confirm = client.post(
            BASE + "/root-aliases/confirm",
            headers=ADMIN_AUTH,
            json={
                "path": str(mapped_dir),
                "storage_root_id": cand["storage_root_id"],
                "expected_version": body["revision"],
            },
        )
        assert confirm.status_code == 200, confirm.text
        cdata = confirm.json()
        assert cdata["bound"] is True
        assert cdata["restored"] is True
        assert cdata["root_id"] == original_root_id
        assert cdata["storage_root_id"] == "local_extra_nas_unc"
        assert cdata["root_status"] == "active"

        # 原 UNC 路径离线，仅通过新映射盘路径触发增量重建，确认复用原 asset_id 不双发
        unc_offline = tmp_path / "nas_unc_share_offline"
        unc_dir.rename(unc_offline)
        try:
            reidx = client.post(
                BASE + "/reindex",
                headers={**ADMIN_AUTH, "Idempotency-Key": "qin789-reindex-after-restore"},
                json={
                    "background": True,
                    "hash_files": False,
                    "max_files": 100,
                    "roots": ["local_extra_nas_unc"],
                },
            )
            assert reidx.status_code == 202, reidx.text
            job = _wait_job(client, reidx.json()["job_id"])
            assert job["status"] == "succeeded", job
        finally:
            unc_offline.rename(unc_dir)

    # 冷读：新建独立应用实例验证持久化结果与原 asset_id 完整保留
    with TestClient(create_app()) as cold_client:
        assets = registry_repo.state().read()["assets"]
        assert original_asset_id in assets
        matching = [a for a in assets.values() if a.get("canonical_relpath") == "clip.txt"]
        assert [a["asset_id"] for a in matching] == [original_asset_id]
        assert matching[0]["root_id"] == original_root_id
        snap = cold_client.get("/api/storage-settings", headers=ADMIN_AUTH)
        assert snap.status_code == 200
        assert any(lib["id"] == "local_extra_nas_unc" for lib in snap.json()["local_libraries"])


def test_removed_root_without_removed_extra_local_entries_fallback(
    isolated_env, monkeypatch: pytest.MonkeyPatch
):
    tmp_path, data_dir = isolated_env
    unc_dir = tmp_path / "legacy_unc_only"
    mapped_dir = tmp_path / "legacy_mapped_only"
    unc_dir.mkdir()
    mapped_dir.mkdir()
    (unc_dir / "clip.txt").write_text("legacy-clip", encoding="utf-8")
    (mapped_dir / "clip.txt").write_text("legacy-clip", encoding="utf-8")

    unc_key = storage.directory_path_key(str(unc_dir.resolve()))
    mapped_key = storage.directory_path_key(str(mapped_dir.resolve()))
    real_samefile = os.path.samefile

    def fake_samefile(left, right):
        with contextlib.suppress(Exception):  # 路径比较异常时回退到真实 samefile
            if {
                storage.directory_path_key(str(Path(left))),
                storage.directory_path_key(str(Path(right))),
            } == {unc_key, mapped_key}:
                return True
        return real_samefile(left, right)

    monkeypatch.setattr(os.path, "samefile", fake_samefile)

    with TestClient(create_app()) as client:
        original_root_id, original_asset_id = _create_persistent_root_and_index(
            client, unc_dir, "local_extra_legacy", "旧版根"
        )
        allowed_snap = client.get("/api/storage-settings/roots", headers=ADMIN_AUTH).json()
        client.request(
            "DELETE",
            f"/api/storage-settings/roots/{original_root_id}",
            headers=ADMIN_AUTH,
            json={"expected_version": allowed_snap["revision"]},
        )

        # 清空 storage_settings.json 中的 removed_extra_local_entries 模拟早期历史数据
        settings_file = data_dir / "storage_settings.json"
        raw_settings = json.loads(settings_file.read_text(encoding="utf-8"))
        raw_settings["removed_extra_local_entries"] = []
        settings_file.write_text(json.dumps(raw_settings, ensure_ascii=False), encoding="utf-8")

        sugg = client.post(
            BASE + "/root-aliases/suggestions",
            headers=ADMIN_AUTH,
            json={"path": str(mapped_dir)},
        )
        assert sugg.status_code == 200, sugg.text
        cands = sugg.json()["candidates"]
        assert len(cands) == 1
        assert cands[0]["root_id"] == original_root_id
        assert cands[0]["root_status"] == "removed"
        assert cands[0]["asset_count"] == 1

        confirm = client.post(
            BASE + "/root-aliases/confirm",
            headers=ADMIN_AUTH,
            json={
                "path": str(mapped_dir),
                "storage_root_id": cands[0]["storage_root_id"],
                "expected_version": sugg.json()["revision"],
            },
        )
        assert confirm.status_code == 200, confirm.text
        assert confirm.json()["bound"] is True
        assert confirm.json()["restored"] is True
        assert confirm.json()["root_id"] == original_root_id
        assert original_asset_id in registry_repo.state().read()["assets"]


def test_suggestions_no_candidates_returns_200_for_legal_and_403_for_unauthorized_or_blocked(
    isolated_env,
):
    tmp_path, _data_dir = isolated_env
    legal_new_dir = tmp_path / "brand_new_media_dir"
    legal_new_dir.mkdir()

    with TestClient(create_app()) as client:
        # 管理员首次添加全新合法目录（atomicRegistration 场景）：返回 200 candidates=[] 且不隐式写 allowed_roots
        admin_resp = client.post(
            BASE + "/root-aliases/suggestions",
            headers=ADMIN_AUTH,
            json={"path": str(legal_new_dir)},
        )
        assert admin_resp.status_code == 200, admin_resp.text
        assert admin_resp.json()["candidates"] == []
        assert storage.allowed_roots() == []

        # 非管理员探测未授权目录：保持 403 PATH_OUTSIDE_ALLOWED_ROOTS
        editor_resp = client.post(
            BASE + "/root-aliases/suggestions",
            headers=EDITOR_AUTH,
            json={"path": str(legal_new_dir)},
        )
        assert editor_resp.status_code == 403, editor_resp.text
        assert editor_resp.json()["detail"]["code"] == "PATH_OUTSIDE_ALLOWED_ROOTS"

        # 系统拒绝清单目录：即使管理员也返回 403 RESOURCE_FOLDER_NOT_PERMITTED
        blocked_path = "C:\\Windows" if os.name == "nt" else "/etc"
        blocked_resp = client.post(
            BASE + "/root-aliases/suggestions",
            headers=ADMIN_AUTH,
            json={"path": blocked_path},
        )
        assert blocked_resp.status_code == 403, blocked_resp.text
        assert blocked_resp.json()["detail"]["code"] == "RESOURCE_FOLDER_NOT_PERMITTED"


def test_confirm_rollback_restores_previous_state_when_registry_mutate_fails(
    isolated_env, monkeypatch: pytest.MonkeyPatch
):
    tmp_path, _data_dir = isolated_env
    unc_dir = tmp_path / "rollback_unc"
    mapped_dir = tmp_path / "rollback_mapped"
    unc_dir.mkdir()
    mapped_dir.mkdir()
    (unc_dir / "clip.txt").write_text("rb-clip", encoding="utf-8")

    unc_key = storage.directory_path_key(str(unc_dir.resolve()))
    mapped_key = storage.directory_path_key(str(mapped_dir.resolve()))
    real_samefile = os.path.samefile

    def fake_samefile(left, right):
        with contextlib.suppress(Exception):  # 路径比较异常时回退到真实 samefile
            if {
                storage.directory_path_key(str(Path(left))),
                storage.directory_path_key(str(Path(right))),
            } == {unc_key, mapped_key}:
                return True
        return real_samefile(left, right)

    monkeypatch.setattr(os.path, "samefile", fake_samefile)

    with TestClient(create_app()) as client:
        original_root_id, _ = _create_persistent_root_and_index(
            client, unc_dir, "local_extra_rb", "回滚测试库"
        )
        allowed_snap = client.get("/api/storage-settings/roots", headers=ADMIN_AUTH).json()
        client.request(
            "DELETE",
            f"/api/storage-settings/roots/{original_root_id}",
            headers=ADMIN_AUTH,
            json={"expected_version": allowed_snap["revision"]},
        )

        sugg = client.post(
            BASE + "/root-aliases/suggestions",
            headers=ADMIN_AUTH,
            json={"path": str(mapped_dir)},
        ).json()

        # 注入 Step 3 注册表落盘失败（仅拦截 registry_repo.state().mutate，不影响允许根/设置落盘与回滚）
        real_state_fn = registry_repo.state

        class _FailingRegistryState:
            def __init__(self, inner):
                self._inner = inner

            def read(self):
                return self._inner.read()

            def mutate(self, _fn):
                raise CleanroomException(503, "DISK_FAIL", "模拟落盘失败")

        monkeypatch.setattr(registry_repo, "state", lambda: _FailingRegistryState(real_state_fn()))

        failed = client.post(
            BASE + "/root-aliases/confirm",
            headers=ADMIN_AUTH,
            json={
                "path": str(mapped_dir),
                "storage_root_id": "local_extra_rb",
                "expected_version": sugg["revision"],
            },
        )
        assert failed.status_code == 503, failed.text

        # 验证 allowed_roots.json 与 storage_settings.json 均已精确回滚
        roots_after = storage.storage_roots(allow_removed=True)
        rec = next(item for item in roots_after if item["root_id"] == original_root_id)
        assert rec["active"] is False
        assert str(mapped_dir.resolve()) not in rec["aliases"]
        assert not any(
            lib["id"] == "local_extra_rb"
            for lib in default_storage_settings_service.get_snapshot().local_libraries
        )
        assert any(
            lib["id"] == "local_extra_rb"
            for lib in default_storage_settings_service.list_removed_local_libraries()
        )
        assert default_storage_allowed_roots_service.get_snapshot(probe=False).revision >= 1


def test_active_unc_root_reused_via_mapped_drive_preserves_asset_id(
    isolated_env, monkeypatch: pytest.MonkeyPatch
):
    tmp_path, _data_dir = isolated_env
    unc_dir = tmp_path / "active_nas_unc"
    mapped_dir = tmp_path / "active_mapped_z"
    unc_dir.mkdir()
    mapped_dir.mkdir()
    (unc_dir / "clip.txt").write_text("active-nas-clip", encoding="utf-8")
    (mapped_dir / "clip.txt").write_text("active-nas-clip", encoding="utf-8")

    unc_key = storage.directory_path_key(str(unc_dir.resolve()))
    mapped_key = storage.directory_path_key(str(mapped_dir.resolve()))
    real_samefile = os.path.samefile

    def fake_samefile(left, right):
        with contextlib.suppress(Exception):  # 路径比较异常时回退到真实 samefile
            if {
                storage.directory_path_key(str(Path(left))),
                storage.directory_path_key(str(Path(right))),
            } == {unc_key, mapped_key}:
                return True
        return real_samefile(left, right)

    monkeypatch.setattr(os.path, "samefile", fake_samefile)

    with TestClient(create_app()) as client:
        original_root_id, original_asset_id = _create_persistent_root_and_index(
            client, unc_dir, "local_extra_active_nas", "活跃 NAS 库"
        )

        sugg = client.post(
            BASE + "/root-aliases/suggestions",
            headers=ADMIN_AUTH,
            json={"path": str(mapped_dir)},
        )
        assert sugg.status_code == 200, sugg.text
        body = sugg.json()
        assert len(body["candidates"]) == 1
        cand = body["candidates"][0]
        assert cand["storage_root_id"] == "local_extra_active_nas"
        assert cand["name"] == "活跃 NAS 库"
        assert cand["root_id"] == original_root_id
        assert cand["root_status"] == "active"
        assert cand["asset_count"] == 1

        confirm = client.post(
            BASE + "/root-aliases/confirm",
            headers=ADMIN_AUTH,
            json={
                "path": str(mapped_dir),
                "storage_root_id": cand["storage_root_id"],
                "expected_version": body["revision"],
            },
        )
        assert confirm.status_code == 200, confirm.text
        cdata = confirm.json()
        assert cdata["bound"] is True
        assert cdata["restored"] is False
        assert cdata["root_id"] == original_root_id
        assert cdata["root_status"] == "active"

        # 原 UNC 离线后，通过新绑定的映射盘路径增量重建，确认原 asset_id 不变且不产生双 ID
        unc_offline = tmp_path / "active_nas_unc_offline"
        unc_dir.rename(unc_offline)
        try:
            reidx = client.post(
                BASE + "/reindex",
                headers={**ADMIN_AUTH, "Idempotency-Key": "qin789-active-reindex"},
                json={
                    "background": True,
                    "hash_files": False,
                    "max_files": 100,
                    "roots": ["local_extra_active_nas"],
                },
            )
            assert reidx.status_code == 202, reidx.text
            job = _wait_job(client, reidx.json()["job_id"])
            assert job["status"] == "succeeded", job
        finally:
            unc_offline.rename(unc_dir)

        assets = registry_repo.state().read()["assets"]
        matching = [a for a in assets.values() if a.get("canonical_relpath") == "clip.txt"]
        assert [a["asset_id"] for a in matching] == [original_asset_id]
        assert matching[0]["root_id"] == original_root_id


def _make_pair_samefile(monkeypatch: pytest.MonkeyPatch, left_dir: Path, right_dir: Path) -> None:
    lk = storage.directory_path_key(str(left_dir.resolve()))
    rk = storage.directory_path_key(str(right_dir.resolve()))
    real_samefile = os.path.samefile

    def fake_samefile(a, b):
        with contextlib.suppress(Exception):  # 路径比较异常时回退到真实 samefile
            if {
                storage.directory_path_key(str(Path(a))),
                storage.directory_path_key(str(Path(b))),
            } == {lk, rk}:
                return True
        return real_samefile(a, b)

    monkeypatch.setattr(os.path, "samefile", fake_samefile)


def test_m1_non_admin_editor_cannot_probe_or_restore_removed_root_or_write_allowed_roots(
    isolated_env, monkeypatch: pytest.MonkeyPatch
):
    tmp_path, _data_dir = isolated_env
    unc_dir = tmp_path / "m1_unc"
    mapped_dir = tmp_path / "m1_mapped"
    unc_dir.mkdir()
    mapped_dir.mkdir()
    (unc_dir / "clip.txt").write_text("m1-clip", encoding="utf-8")
    _make_pair_samefile(monkeypatch, unc_dir, mapped_dir)

    with TestClient(create_app()) as client:
        original_root_id, _ = _create_persistent_root_and_index(
            client, unc_dir, "local_extra_m1", "M1 权限库"
        )
        allowed_snap = client.get("/api/storage-settings/roots", headers=ADMIN_AUTH).json()
        rm = client.request(
            "DELETE",
            f"/api/storage-settings/roots/{original_root_id}",
            headers=ADMIN_AUTH,
            json={"expected_version": allowed_snap["revision"]},
        )
        assert rm.status_code == 200, rm.text

        roots_before = storage.storage_roots(allow_removed=True)
        settings_before = default_storage_settings_service.get_snapshot().model_dump()
        reg_before = registry_repo.state().read().get("root_aliases", {})
        reg_rev = registry_repo.state().read()["revision"]

        # editor 探测不在允许根内的历史 removed 映射路径必须返回 403
        ed_sugg = client.post(
            BASE + "/root-aliases/suggestions",
            headers=EDITOR_AUTH,
            json={"path": str(mapped_dir)},
        )
        assert ed_sugg.status_code == 403, ed_sugg.text
        assert ed_sugg.json()["detail"]["code"] == "PATH_OUTSIDE_ALLOWED_ROOTS"

        # editor 直接调用 confirm 恢复 removed 根必须返回 403 FORBIDDEN
        ed_confirm = client.post(
            BASE + "/root-aliases/confirm",
            headers=EDITOR_AUTH,
            json={
                "path": str(mapped_dir),
                "storage_root_id": "local_extra_m1",
                "expected_version": reg_rev,
            },
        )
        assert ed_confirm.status_code == 403, ed_confirm.text
        ed_confirm_detail = ed_confirm.json()["detail"]
        assert ed_confirm_detail["code"] == "FORBIDDEN"
        assert "仅管理员可恢复已移除的素材来源根" in ed_confirm_detail["message"]

        # 三个存储零变更
        assert storage.storage_roots(allow_removed=True) == roots_before
        assert default_storage_settings_service.get_snapshot().model_dump() == settings_before
        assert registry_repo.state().read().get("root_aliases", {}) == reg_before


def test_m1_non_admin_editor_cannot_restore_removed_subdirectory_under_active_parent_root(
    isolated_env,
):
    """独立护栏（:3190）：持久父允许根保持 active=True、仅子目录逻辑来源移入 removed。

    该场景下 bound_root_id 指向仍活跃的父允许根且目标路径位于父允许根内，
    不触发 :3226/:3228，单独验证 :3190 非管理员恢复门禁：返回 403 FORBIDDEN 且三存储零变更。
    """
    tmp_path, _data_dir = isolated_env
    parent_dir = tmp_path / "m1_active_parent"
    sub_dir = parent_dir / "nas"
    sub_dir.mkdir(parents=True)
    (sub_dir / "clip.txt").write_text("m1-sub-clip", encoding="utf-8")

    with TestClient(create_app()) as client:
        allowed_snap = client.get("/api/storage-settings/roots", headers=ADMIN_AUTH).json()
        add_parent = client.post(
            "/api/storage-settings/roots",
            headers=ADMIN_AUTH,
            json={"path": str(parent_dir), "expected_version": allowed_snap["revision"]},
        )
        assert add_parent.status_code == 200, add_parent.text
        parent_root_id = storage.root_identity_id(parent_dir.resolve())

        settings_snap = client.get("/api/storage-settings", headers=ADMIN_AUTH).json()
        reg_sub = client.post(
            BASE + "/reindex",
            headers={**ADMIN_AUTH, "Idempotency-Key": "qin789-m1-sub-reg"},
            json={
                "background": True,
                "hash_files": False,
                "max_files": 100,
                "register_root": {
                    "id": "local_extra_m1_sub",
                    "name": "M1 子目录来源",
                    "path": str(sub_dir),
                    "expected_version": settings_snap["revision"],
                },
            },
        )
        assert reg_sub.status_code == 202, reg_sub.text
        assert _wait_job(client, reg_sub.json()["job_id"])["status"] == "succeeded"

        # 仅将子目录逻辑来源移入 removed，父允许根保持 active=True
        default_storage_settings_service.move_entries_to_removed(
            {"local_extra_m1_sub"}, [str(sub_dir)]
        )
        active_root_ids = {
            r["root_id"] for r in storage.storage_roots(allow_removed=True) if r.get("active")
        }
        assert parent_root_id in active_root_ids
        removed_ids_before = {
            item["id"] for item in default_storage_settings_service.list_removed_local_libraries()
        }
        assert "local_extra_m1_sub" in removed_ids_before

        sub_roots_before = storage.storage_roots(allow_removed=True)
        sub_settings_before = default_storage_settings_service.get_snapshot().model_dump()
        sub_reg_before = registry_repo.state().read().get("root_aliases", {})
        sub_reg_rev = registry_repo.state().read()["revision"]

        ed_sub_confirm = client.post(
            BASE + "/root-aliases/confirm",
            headers=EDITOR_AUTH,
            json={
                "path": str(sub_dir),
                "storage_root_id": "local_extra_m1_sub",
                "expected_version": sub_reg_rev,
            },
        )
        assert ed_sub_confirm.status_code == 403, ed_sub_confirm.text
        sub_detail = ed_sub_confirm.json()["detail"]
        assert sub_detail["code"] == "FORBIDDEN"
        assert "仅管理员可恢复已移除的素材来源根" in sub_detail["message"]

        # 子目录来源仍处于 removed，且三个存储零变更
        removed_ids_after = {
            item["id"] for item in default_storage_settings_service.list_removed_local_libraries()
        }
        assert "local_extra_m1_sub" in removed_ids_after
        active_lib_ids_after = {
            item["id"] for item in default_storage_settings_service.get_snapshot().local_libraries
        }
        assert "local_extra_m1_sub" not in active_lib_ids_after
        assert storage.storage_roots(allow_removed=True) == sub_roots_before
        assert default_storage_settings_service.get_snapshot().model_dump() == sub_settings_before
        assert registry_repo.state().read().get("root_aliases", {}) == sub_reg_before


def test_m2_removed_subdirectory_source_preserves_parent_root_id_and_canonical_relpath(
    isolated_env, monkeypatch: pytest.MonkeyPatch
):
    tmp_path, _data_dir = isolated_env
    parent_dir = tmp_path / "m2_parent_root"
    sub_dir = parent_dir / "nas"
    mapped_sub = tmp_path / "m2_mapped_nas"
    sub_dir.mkdir(parents=True)
    mapped_sub.mkdir()
    (sub_dir / "clip.txt").write_text("m2-sub-clip", encoding="utf-8")
    (mapped_sub / "clip.txt").write_text("m2-sub-clip", encoding="utf-8")
    _make_pair_samefile(monkeypatch, sub_dir, mapped_sub)

    with TestClient(create_app()) as client:
        # 注册顶层父允许根
        allowed_snap = client.get("/api/storage-settings/roots", headers=ADMIN_AUTH).json()
        added = client.post(
            "/api/storage-settings/roots",
            headers=ADMIN_AUTH,
            json={"path": str(parent_dir), "expected_version": allowed_snap["revision"]},
        )
        assert added.status_code == 200, added.text
        parent_root_id = storage.root_identity_id(parent_dir.resolve())

        # 注册子目录逻辑来源并索引
        settings_snap = client.get("/api/storage-settings", headers=ADMIN_AUTH).json()
        reg = client.post(
            BASE + "/reindex",
            headers={**ADMIN_AUTH, "Idempotency-Key": "qin789-m2-sub-reg"},
            json={
                "background": True,
                "hash_files": False,
                "max_files": 100,
                "register_root": {
                    "id": "local_extra_sub_nas",
                    "name": "子目录 NAS",
                    "path": str(sub_dir),
                    "expected_version": settings_snap["revision"],
                },
            },
        )
        assert reg.status_code == 202, reg.text
        assert _wait_job(client, reg.json()["job_id"])["status"] == "succeeded"

        # 仅移出子目录逻辑来源（父允许根仍活跃）
        default_storage_settings_service.move_entries_to_removed({"local_extra_sub_nas"}, [str(sub_dir)])

        sugg = client.post(
            BASE + "/root-aliases/suggestions",
            headers=ADMIN_AUTH,
            json={"path": str(mapped_sub)},
        )
        assert sugg.status_code == 200, sugg.text
        cands = sugg.json()["candidates"]
        assert len(cands) == 1
        assert cands[0]["storage_root_id"] == "local_extra_sub_nas"
        assert cands[0]["root_id"] == parent_root_id
        assert cands[0]["canonical_relpath"] == "nas"
        assert cands[0]["root_status"] == "removed"

        confirm = client.post(
            BASE + "/root-aliases/confirm",
            headers=ADMIN_AUTH,
            json={
                "path": str(mapped_sub),
                "storage_root_id": "local_extra_sub_nas",
                "expected_version": sugg.json()["revision"],
            },
        )
        assert confirm.status_code == 200, confirm.text
        cdata = confirm.json()
        assert cdata["root_id"] == parent_root_id
        assert cdata["canonical_relpath"] == "nas"
        assert cdata["restored"] is True
        binding = registry_repo.state().read()["root_aliases"]["local_extra_sub_nas"]
        assert binding["root_id"] == parent_root_id
        assert binding["canonical_relpath"] == "nas"
        active_root_ids = {r["root_id"] for r in storage.storage_roots(allow_removed=False) if r["active"]}
        assert parent_root_id in active_root_ids


def test_m3_concurrent_same_version_confirm_is_serialized_with_consistent_three_stores(
    isolated_env, monkeypatch: pytest.MonkeyPatch
):
    tmp_path, _data_dir = isolated_env
    unc_dir = tmp_path / "m3_unc"
    mapped_dir = tmp_path / "m3_mapped"
    unc_dir.mkdir()
    mapped_dir.mkdir()
    (unc_dir / "clip.txt").write_text("m3-clip", encoding="utf-8")
    _make_pair_samefile(monkeypatch, unc_dir, mapped_dir)

    with TestClient(create_app()) as client:
        original_root_id, _ = _create_persistent_root_and_index(
            client, unc_dir, "local_extra_m3", "M3 并发库"
        )
        allowed_snap = client.get("/api/storage-settings/roots", headers=ADMIN_AUTH).json()
        client.request(
            "DELETE",
            f"/api/storage-settings/roots/{original_root_id}",
            headers=ADMIN_AUTH,
            json={"expected_version": allowed_snap["revision"]},
        )
        sugg = client.post(
            BASE + "/root-aliases/suggestions",
            headers=ADMIN_AUTH,
            json={"path": str(mapped_dir)},
        ).json()
        expected_version = sugg["revision"]

        barrier = threading.Barrier(2)

        def worker():
            barrier.wait(timeout=5)
            return client.post(
                BASE + "/root-aliases/confirm",
                headers=ADMIN_AUTH,
                json={
                    "path": str(mapped_dir),
                    "storage_root_id": "local_extra_m3",
                    "expected_version": expected_version,
                },
            ).status_code

        with ThreadPoolExecutor(max_workers=2) as pool:
            f1 = pool.submit(worker)
            f2 = pool.submit(worker)
            codes = sorted([f1.result(timeout=15), f2.result(timeout=15)])

        assert codes == [200, 409], codes
        rec = next(r for r in storage.storage_roots(allow_removed=True) if r["root_id"] == original_root_id)
        assert rec["active"] is True
        assert str(mapped_dir.resolve()) in rec["aliases"]
        assert any(lib["id"] == "local_extra_m3" for lib in default_storage_settings_service.get_snapshot().local_libraries)
        assert str(mapped_dir.resolve()) in registry_repo.state().read()["root_aliases"]["local_extra_m3"]["aliases"]


def test_m5_nested_sibling_sources_isolated_on_restore_and_rollback(
    isolated_env, monkeypatch: pytest.MonkeyPatch
):
    tmp_path, _data_dir = isolated_env
    parent_dir = tmp_path / "m5_parent"
    nas_dir = parent_dir / "nas"
    keep_child = nas_dir / "keep_child"
    other_removed = nas_dir / "other_removed"
    alias_dir = tmp_path / "m5_alias_nas"
    keep_child.mkdir(parents=True)
    other_removed.mkdir(parents=True)
    alias_dir.mkdir()
    (nas_dir / "clip.txt").write_text("m5-clip", encoding="utf-8")
    _make_pair_samefile(monkeypatch, nas_dir, alias_dir)

    with TestClient(create_app()) as client:
        allowed_snap = client.get("/api/storage-settings/roots", headers=ADMIN_AUTH).json()
        added = client.post(
            "/api/storage-settings/roots",
            headers=ADMIN_AUTH,
            json={"path": str(parent_dir), "expected_version": allowed_snap["revision"]},
        )
        assert added.status_code == 200, added.text

        # 直接构造三层嵌套来源状态：src_keep_child 活跃，src_target 与 src_other_removed 处于 removed
        def seed_settings(state: dict) -> None:
            state["extra_local_entries"] = [
                {"id": "src_keep_child", "kind": "src_keep_child", "name": "保留子库", "path": str(keep_child)},
            ]
            state["removed_extra_local_entries"] = [
                {"id": "src_target", "kind": "src_target", "name": "目标库", "path": str(nas_dir)},
                {"id": "src_other_removed", "kind": "src_other_removed", "name": "未选中已移除子库", "path": str(other_removed)},
            ]
            state["dirs"] = {**(state.get("dirs") or {}), "extra_local_dirs": [str(keep_child)]}
            state["revision"] = int(state.get("revision", 1)) + 1

        default_storage_settings_service._state.mutate(seed_settings)

        sugg = client.post(
            BASE + "/root-aliases/suggestions",
            headers=ADMIN_AUTH,
            json={"path": str(alias_dir)},
        ).json()
        assert [c["storage_root_id"] for c in sugg["candidates"]] == ["src_target"]

        # 1) 注入 Step 3 失败回滚：不得把一直活跃的 src_keep_child 扫入 removed
        reg_cls = type(registry_repo.state())
        real_mutate = reg_cls.mutate
        monkeypatch.setattr(
            reg_cls,
            "mutate",
            lambda _self, _fn: (_ for _ in ()).throw(CleanroomException(503, "DISK_FAIL", "模拟落盘失败")),
        )
        fail_resp = client.post(
            BASE + "/root-aliases/confirm",
            headers=ADMIN_AUTH,
            json={
                "path": str(alias_dir),
                "storage_root_id": "src_target",
                "expected_version": sugg["revision"],
            },
        )
        assert fail_resp.status_code == 503, fail_resp.text
        active_ids_after_rb = {e["id"] for e in default_storage_settings_service.get_snapshot().extra_local_entries}
        removed_ids_after_rb = {e["id"] for e in default_storage_settings_service.list_removed_local_libraries()}
        assert active_ids_after_rb == {"src_keep_child"}
        assert removed_ids_after_rb == {"src_target", "src_other_removed"}

        # 2) 正常 confirm：仅恢复 src_target，不得误恢复未选中的 src_other_removed
        monkeypatch.setattr(reg_cls, "mutate", real_mutate)
        ok_resp = client.post(
            BASE + "/root-aliases/confirm",
            headers=ADMIN_AUTH,
            json={
                "path": str(alias_dir),
                "storage_root_id": "src_target",
                "expected_version": sugg["revision"],
            },
        )
        assert ok_resp.status_code == 200, ok_resp.text
        active_ids_after_ok = {e["id"] for e in default_storage_settings_service.get_snapshot().extra_local_entries}
        removed_ids_after_ok = {e["id"] for e in default_storage_settings_service.list_removed_local_libraries()}
        assert active_ids_after_ok == {"src_keep_child", "src_target"}
        assert removed_ids_after_ok == {"src_other_removed"}


def test_m6_rollback_failure_not_swallowed_and_network_mount_field_restored(
    isolated_env, monkeypatch: pytest.MonkeyPatch
):
    tmp_path, _data_dir = isolated_env
    local_dir = tmp_path / "m6_local"
    alias_dir = tmp_path / "m6_net_alias"
    local_dir.mkdir()
    alias_dir.mkdir()
    (local_dir / "clip.txt").write_text("m6-clip", encoding="utf-8")
    _make_pair_samefile(monkeypatch, local_dir, alias_dir)

    with TestClient(create_app()) as client:
        original_root_id, _ = _create_persistent_root_and_index(
            client, local_dir, "local_extra_m6", "M6 失败点库"
        )

        # Case B：活跃本地根（network_mount=False）绑定网络路径别名，Step 3 失败回滚后 network_mount 须恢复为 False
        orig_rec = next(r for r in storage.storage_roots(allow_removed=True) if r["root_id"] == original_root_id)
        assert orig_rec["network_mount"] is False

        sugg_active = client.post(
            BASE + "/root-aliases/suggestions",
            headers=ADMIN_AUTH,
            json={"path": str(alias_dir)},
        ).json()

        real_is_net = storage._is_network_path
        alias_key = storage.directory_path_key(str(alias_dir.resolve()))
        monkeypatch.setattr(
            storage,
            "_is_network_path",
            lambda p: True if storage.directory_path_key(str(p)) == alias_key else real_is_net(p),
        )
        reg_cls = type(registry_repo.state())
        real_mutate = reg_cls.mutate
        monkeypatch.setattr(
            reg_cls,
            "mutate",
            lambda _self, _fn: (_ for _ in ()).throw(CleanroomException(503, "STEP3_FAIL", "模拟 Step3 失败")),
        )
        rb_resp = client.post(
            BASE + "/root-aliases/confirm",
            headers=ADMIN_AUTH,
            json={
                "path": str(alias_dir),
                "storage_root_id": "local_extra_m6",
                "expected_version": sugg_active["revision"],
            },
        )
        assert rb_resp.status_code == 503, rb_resp.text
        monkeypatch.setattr(storage, "_is_network_path", real_is_net)
        monkeypatch.setattr(reg_cls, "mutate", real_mutate)

        rec_after_net_rb = next(r for r in storage.storage_roots(allow_removed=True) if r["root_id"] == original_root_id)
        assert rec_after_net_rb["network_mount"] is False
        assert str(alias_dir.resolve()) not in rec_after_net_rb["aliases"]

        # Case A：Step 2 失败且回滚自身抛 OSError 时不得被吞掉，须显式返回 500 ROOT_ALIAS_ROLLBACK_FAILED
        allowed_snap = client.get("/api/storage-settings/roots", headers=ADMIN_AUTH).json()
        client.request(
            "DELETE",
            f"/api/storage-settings/roots/{original_root_id}",
            headers=ADMIN_AUTH,
            json={"expected_version": allowed_snap["revision"]},
        )
        sugg_rem = client.post(
            BASE + "/root-aliases/suggestions",
            headers=ADMIN_AUTH,
            json={"path": str(alias_dir)},
        ).json()
        monkeypatch.setattr(
            default_storage_settings_service,
            "restore_or_recreate_removed_entry",
            lambda **_kw: (_ for _ in ()).throw(CleanroomException(500, "SETTINGS_STEP_FAIL", "模拟 Step2 失败")),
        )
        monkeypatch.setattr(
            default_storage_allowed_roots_service,
            "rollback_restore_and_bind_alias",
            lambda _tok: (_ for _ in ()).throw(OSError("模拟回滚磁盘错误")),
        )
        rb_fail = client.post(
            BASE + "/root-aliases/confirm",
            headers=ADMIN_AUTH,
            json={
                "path": str(alias_dir),
                "storage_root_id": "local_extra_m6",
                "expected_version": sugg_rem["revision"],
            },
        )
        assert rb_fail.status_code == 500, rb_fail.text
        assert rb_fail.json()["detail"]["code"] == "ROOT_ALIAS_ROLLBACK_FAILED"
