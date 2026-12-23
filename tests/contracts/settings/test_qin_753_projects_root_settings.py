# -*- coding: utf-8 -*-
# Copyright 2026 qinxuedong (Gods-Workbench Authors)
# SPDX-License-Identifier: FSL-1.1-Apache-2.0
"""QIN-753（Issue #1063）后端契约测试：项目媒体根路径持久化配置、安全校验、并发 CAS、持久化恢复与项目目录解析器。"""

from __future__ import annotations

import hashlib
import os
import threading
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

from gw.core import storage
from gw.core.errors import CleanroomException
from gw.settings.service import StorageSettingsService

ADMIN_HEADERS = {"X-User-Role": "admin", "Authorization": "Bearer cleanroom-test"}
EDITOR_HEADERS = {"X-User-Role": "editor", "Authorization": "Bearer cleanroom-test"}
VIEWER_HEADERS = {"X-User-Role": "readonly", "Authorization": "Bearer cleanroom-test"}


@pytest.fixture()
def isolated_app(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    """每例隔离 GW_DATA_DIR 与应用实例，严禁触碰开发沙盒或生产目录。"""
    data_dir = tmp_path / "gw_data"
    data_dir.mkdir(parents=True, exist_ok=True)
    monkeypatch.setenv("GW_RUNTIME_MODE", "test")
    monkeypatch.setenv("GW_DATA_DIR", str(data_dir))
    monkeypatch.setenv("GW_AUTH_MODE", "local")

    from gw.api import routes_settings as routes
    from gw.api.app import create_app

    monkeypatch.setattr(routes, "default_storage_settings_service", StorageSettingsService())
    app = create_app()
    client = TestClient(app)
    return client, data_dir


def test_default_fallback_and_disk_usage(isolated_app):
    """AC1：未配置时默认回落 <data_root>/projects，且不破坏既有 GET /api/storage-settings 未配置口径。"""
    client, data_dir = isolated_app

    resp = client.get("/api/settings/projects-root", headers=EDITOR_HEADERS)
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["configured"] is False
    assert body["projects_root"] is None
    assert body["source"] == "default"
    assert body["status"] == "ok"
    assert body["revision"] == 1
    assert Path(body["effective_projects_root"]) == (data_dir / "projects").resolve(strict=False)
    assert Path(body["default_projects_root"]) == (data_dir / "projects").resolve(strict=False)
    assert isinstance(body["disk_free_bytes"], int) and body["disk_free_bytes"] >= 0
    assert isinstance(body["disk_total_bytes"], int) and body["disk_total_bytes"] > 0

    # 向后兼容：既有 GET /api/storage-settings 未配置时仍为 configured=False
    legacy = client.get("/api/storage-settings", headers=EDITOR_HEADERS)
    assert legacy.status_code == 200
    assert legacy.json()["configured"] is False


def test_put_create_custom_root_reset_and_cold_read(isolated_app, tmp_path: Path):
    """AC1 + 持久化冷读：允许在已存在的合法父目录下安全创建，支持恢复默认，重建服务冷读一致。"""
    client, data_dir = isolated_app
    target_root = tmp_path / "custom_projects_root"
    assert not target_root.exists()

    # 1. 保存不存在但父目录合法的新路径 -> 自动安全创建并落盘
    put_resp = client.put(
        "/api/settings/projects-root",
        headers=EDITOR_HEADERS,
        json={"projects_root": str(target_root), "expected_version": 1},
    )
    assert put_resp.status_code == 200, put_resp.text
    saved = put_resp.json()
    assert saved["configured"] is True
    assert saved["source"] == "custom"
    assert saved["revision"] == 2
    assert Path(saved["effective_projects_root"]) == target_root.resolve()
    assert target_root.is_dir()

    # 2. 冷读：重建全新 StorageSettingsService 实例从磁盘读取，结果与上次提交一致
    fresh_service = StorageSettingsService()
    cold = fresh_service.get_projects_root()
    assert cold.configured is True
    assert cold.revision == 2
    assert Path(cold.effective_projects_root) == target_root.resolve()

    # 3. 恢复默认
    reset_resp = client.put(
        "/api/settings/projects-root",
        headers=EDITOR_HEADERS,
        json={"reset_default": True, "expected_version": 2},
    )
    assert reset_resp.status_code == 200, reset_resp.text
    reset_body = reset_resp.json()
    assert reset_body["configured"] is False
    assert reset_body["projects_root"] is None
    assert reset_body["source"] == "default"
    assert reset_body["revision"] == 3
    assert Path(reset_body["effective_projects_root"]) == (data_dir / "projects").resolve(strict=False)


def test_patch_storage_settings_also_updates_projects_root(isolated_app, tmp_path: Path):
    """AC1：PATCH /api/storage-settings 同步支持读写 projects_root 并共享 revision。"""
    client, _ = isolated_app
    custom_dir = tmp_path / "patch_root"

    r1 = client.patch(
        "/api/storage-settings",
        headers=EDITOR_HEADERS,
        json={"projects_root": str(custom_dir), "expected_version": 1},
    )
    assert r1.status_code == 200, r1.text
    assert r1.json()["revision"] == 2
    assert Path(r1.json()["projects_root"]) == custom_dir.resolve()

    r2 = client.get("/api/settings/projects-root", headers=EDITOR_HEADERS)
    assert r2.status_code == 200
    assert r2.json()["revision"] == 2
    assert r2.json()["source"] == "custom"


@pytest.mark.parametrize(
    "bad_path",
    [
        "",
        "   ",
        "relative/projects",
        "./local_projects",
        "../escape_projects",
        "/",
        "C:\\",
        "C:\\Windows",
        "C:\\Windows\\System32",
        "/etc",
        "/usr",
    ],
)
def test_security_rejects_illegal_and_system_paths(isolated_app, bad_path: str):
    """AC1：相对路径、穿越段、盘符根与系统关键目录一律返回 400/422 且不落盘。"""
    client, _ = isolated_app
    resp = client.put(
        "/api/settings/projects-root",
        headers=EDITOR_HEADERS,
        json={"projects_root": bad_path, "expected_version": 1},
    )
    assert resp.status_code in (400, 422), (bad_path, resp.status_code, resp.text)

    check = client.get("/api/settings/projects-root", headers=EDITOR_HEADERS)
    assert check.json()["revision"] == 1
    assert check.json()["source"] == "default"


def test_security_rejects_nonexistent_parent_file_unwritable_and_reparse(
    isolated_app, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    """AC1：不存在的父目录、普通文件、不可写目录、符号链接/重解析点与只读角色一律拒绝。"""
    client, _ = isolated_app

    # 1. 父目录不存在
    missing_parent = tmp_path / "no_such_parent" / "child"
    r1 = client.put(
        "/api/settings/projects-root",
        headers=EDITOR_HEADERS,
        json={"projects_root": str(missing_parent), "expected_version": 1},
    )
    assert r1.status_code == 400
    assert not missing_parent.exists()

    # 2. 目标是普通文件
    regular_file = tmp_path / "not_a_dir.txt"
    regular_file.write_text("hello", encoding="utf-8")
    r2 = client.put(
        "/api/settings/projects-root",
        headers=EDITOR_HEADERS,
        json={"projects_root": str(regular_file), "expected_version": 1},
    )
    assert r2.status_code == 400

    # 3. 不可写目录
    ro_dir = tmp_path / "ro_dir"
    ro_dir.mkdir()
    orig_access = os.access
    monkeypatch.setattr(
        os,
        "access",
        lambda p, mode: False if Path(p).resolve() == ro_dir.resolve() else orig_access(p, mode),
    )
    r3 = client.put(
        "/api/settings/projects-root",
        headers=EDITOR_HEADERS,
        json={"projects_root": str(ro_dir), "expected_version": 1},
    )
    assert r3.status_code == 400
    assert r3.json()["detail"]["code"] == "PROJECTS_ROOT_NOT_WRITABLE"
    monkeypatch.setattr(os, "access", orig_access)

    # 4. 符号链接 / Windows 重解析点（模拟 reparse point 属性 0x400，跨平台必测）
    link_dir = tmp_path / "reparse_target"
    link_dir.mkdir()
    orig_lstat = os.lstat

    def fake_lstat(p):
        st = orig_lstat(p)
        if Path(p) == link_dir:
            return SimpleNamespace(st_mode=st.st_mode, st_file_attributes=0x400)
        return st

    monkeypatch.setattr(os, "lstat", fake_lstat)
    r4 = client.put(
        "/api/settings/projects-root",
        headers=EDITOR_HEADERS,
        json={"projects_root": str(link_dir), "expected_version": 1},
    )
    assert r4.status_code == 400
    monkeypatch.setattr(os, "lstat", orig_lstat)

    # 5. 只读角色禁止写入
    ok_dir = tmp_path / "valid_for_viewer"
    ok_dir.mkdir()
    r5 = client.put(
        "/api/settings/projects-root",
        headers=VIEWER_HEADERS,
        json={"projects_root": str(ok_dir), "expected_version": 1},
    )
    assert r5.status_code == 403


def test_concurrent_cas_updates_only_one_wins(isolated_app, tmp_path: Path):
    """GW-DoD-v1 进程/并发：两客户端携带相同旧 revision 并发更新，仅一个成功、另一个 409 VERSION_CONFLICT。"""
    client, _ = isolated_app
    dir_a = tmp_path / "concurrent_a"
    dir_b = tmp_path / "concurrent_b"
    dir_a.mkdir()
    dir_b.mkdir()

    barrier = threading.Barrier(2)

    def submit(target: Path):
        barrier.wait(timeout=5)
        return client.put(
            "/api/settings/projects-root",
            headers=EDITOR_HEADERS,
            json={"projects_root": str(target), "expected_version": 1},
        )

    with ThreadPoolExecutor(max_workers=2) as pool:
        f1 = pool.submit(submit, dir_a)
        f2 = pool.submit(submit, dir_b)
        responses = [f1.result(), f2.result()]

    codes = sorted(r.status_code for r in responses)
    assert codes == [200, 409], [(r.status_code, r.text) for r in responses]
    conflict_resp = next(r for r in responses if r.status_code == 409)
    assert conflict_resp.json()["detail"]["code"] == "VERSION_CONFLICT"


def test_persistence_write_failure_preserves_original_file_bytes(
    isolated_app, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    """GW-DoD-v1 持久化/失败点：模拟写盘失败时原 storage_settings.json 字节级完整保留，不留半截 .tmp。"""
    client, data_dir = isolated_app
    first_dir = tmp_path / "first_root"
    second_dir = tmp_path / "second_root"
    first_dir.mkdir()
    second_dir.mkdir()

    ok_resp = client.put(
        "/api/settings/projects-root",
        headers=EDITOR_HEADERS,
        json={"projects_root": str(first_dir), "expected_version": 1},
    )
    assert ok_resp.status_code == 200

    settings_file = data_dir / "storage_settings.json"
    original_bytes = settings_file.read_bytes()

    def failing_replace(_src, _dst):
        raise OSError("simulated disk full during atomic replace")

    monkeypatch.setattr(os, "replace", failing_replace)
    fail_resp = client.put(
        "/api/settings/projects-root",
        headers=EDITOR_HEADERS,
        json={"projects_root": str(second_dir), "expected_version": 2},
    )
    assert fail_resp.status_code == 503
    assert settings_file.read_bytes() == original_bytes
    assert not settings_file.with_name(settings_file.name + ".tmp").exists()


def test_persistence_corrupt_or_invalid_stored_root_fail_closed(
    isolated_app, tmp_path: Path
):
    """GW-DoD-v1 持久化/恢复：配置损坏或已存路径失效时 fail-closed，绝不静默越权回落系统目录。"""
    client, data_dir = isolated_app
    settings_file = data_dir / "storage_settings.json"

    # 1. 配置文件损坏 -> GET 返回 503，解析器抛 503，原损坏文件不被覆盖
    corrupt_bytes = b"{broken_json: not valid"
    settings_file.write_bytes(corrupt_bytes)

    r_corrupt = client.get("/api/settings/projects-root", headers=EDITOR_HEADERS)
    assert r_corrupt.status_code == 503
    assert r_corrupt.json()["detail"]["code"] == "STORAGE_SETTINGS_CORRUPT"
    with pytest.raises(CleanroomException) as exc_info:
        storage.resolve_project_workspace_dir("prj-1", "Demo", "01_script")
    assert exc_info.value.status_code == 503
    assert settings_file.read_bytes() == corrupt_bytes

    # 2. 已保存路径指向已失效目录 -> GET 诚实标 invalid，解析器 fail-closed 抛 503
    gone_dir = tmp_path / "vanished_drive_dir"
    settings_file.write_text(
        f'{{"revision": 4, "configured": true, "projects_root": "{str(gone_dir).replace(chr(92), chr(92)*2)}"}}',
        encoding="utf-8",
    )
    r_gone = client.get("/api/settings/projects-root", headers=EDITOR_HEADERS)
    assert r_gone.status_code == 200
    assert r_gone.json()["status"] == "invalid"
    assert r_gone.json()["source"] == "invalid"
    with pytest.raises(CleanroomException) as exc_info2:
        storage.resolve_project_workspace_dir("prj-1", "Demo", "05_exports")
    assert exc_info2.value.status_code == 503
    assert exc_info2.value.code == "PROJECTS_ROOT_UNAVAILABLE"


def test_resolve_project_workspace_dir_buckets_hashing_and_sanitization(
    isolated_app, tmp_path: Path
):
    """AC2 + PM 护栏：SHA-256 10 位 short_id 防长前缀碰撞、空名回落 project、保留名清洗与 5 标准子目录。"""
    client, _ = isolated_app
    custom_root = tmp_path / "workspace_media_root"
    custom_root.mkdir()
    r = client.put(
        "/api/settings/projects-root",
        headers=EDITOR_HEADERS,
        json={"projects_root": str(custom_root), "expected_version": 1},
    )
    assert r.status_code == 200

    # PM 护栏 1：超长公共前缀 project_id 必须通过完整 SHA-256 前 10 位区分，绝不碰撞
    prefix = "prj-p-" + "a" * 64
    pid1 = f"{prefix}-1"
    pid2 = f"{prefix}-2"
    dir1 = storage.resolve_project_workspace_dir(pid1, "漫剧项目", "04_clips", create=True)
    dir2 = storage.resolve_project_workspace_dir(pid2, "漫剧项目", "04_clips", create=True)
    assert dir1 != dir2
    assert dir1.parent.name.endswith("__" + hashlib.sha256(pid1.encode("utf-8")).hexdigest()[:10])
    assert dir2.parent.name.endswith("__" + hashlib.sha256(pid2.encode("utf-8")).hexdigest()[:10])
    assert dir1.is_dir() and dir2.is_dir()

    # 5 个标准阶段子目录全支持
    for bucket in storage.PROJECT_WORKSPACE_BUCKETS:
        bdir = storage.resolve_project_workspace_dir(pid1, "漫剧项目", bucket, create=True)
        assert bdir.name == bucket
        assert bdir.resolve().is_relative_to(custom_root.resolve())

    # 非法 bucket 拒绝
    with pytest.raises(CleanroomException) as bad_bucket:
        storage.resolve_project_workspace_dir(pid1, "漫剧项目", "../05_exports")
    assert bad_bucket.value.status_code == 400
    assert bad_bucket.value.code == "INVALID_PROJECT_BUCKET"

    # PM 护栏 2：清洗后为空串的名称（如 "..." / "???"）回落为 project__<short_id>
    for empty_like in ("...", "???", "   ", "<>:\"/\\|?*"):
        name = storage.sanitize_project_dir_name(empty_like, pid1)
        assert name == f"project__{hashlib.sha256(pid1.encode('utf-8')).hexdigest()[:10]}"

    # Windows 保留设备名规避 + 超长名称截断
    for reserved in ("CON", "nul", "COM1", "LPT9"):
        safe = storage.sanitize_project_dir_name(reserved, pid1)
        assert safe.split("__")[0].upper() not in {"CON", "NUL", "COM1", "LPT9"}
        assert safe.startswith("project_")
    long_name = storage.sanitize_project_dir_name("A" * 200, pid1)
    assert len(long_name.split("__")[0]) <= 48


def test_resolve_project_workspace_dir_blocks_reparse_escape(
    isolated_app, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    """AC2：项目目录或阶段子目录被替换为符号链接/重解析点时严格拦截（403 OUTPUT_PATH_NOT_ALLOWED）。"""
    client, _ = isolated_app
    custom_root = tmp_path / "safe_root"
    custom_root.mkdir()
    assert client.put(
        "/api/settings/projects-root",
        headers=EDITOR_HEADERS,
        json={"projects_root": str(custom_root), "expected_version": 1},
    ).status_code == 200

    pdir = storage.resolve_project_workspace_dir("prj-escape-1", "TestEscape", create=True)
    orig_lstat = Path.lstat

    def fake_path_lstat(self: Path):
        st = orig_lstat(self)
        if self == pdir:
            return SimpleNamespace(st_mode=st.st_mode, st_file_attributes=0x400)
        return st

    monkeypatch.setattr(Path, "lstat", fake_path_lstat)
    with pytest.raises(CleanroomException) as exc_info:
        storage.resolve_project_workspace_dir("prj-escape-1", "TestEscape", "05_exports", create=False)
    assert exc_info.value.status_code == 403
    assert exc_info.value.code == "OUTPUT_PATH_NOT_ALLOWED"
