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

"""QIN-627 数据位置指针、迁移、锁与恢复矩阵契约测试。"""

from __future__ import annotations

import errno
import hashlib
import json
import os
import sqlite3
import subprocess
import sys
import threading
import time
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from gw.core import local_accounts, storage
from gw.core.errors import CleanroomException
from gw.core.runtime_paths import (
    PROD_DATA_LOCATION_INVALID,
    RuntimePathError,
    data_location_pointer_path,
    read_data_location_pointer,
    resolve_runtime_paths,
)
from gw.core.write_window import (
    STATE_OPEN,
    STATE_READ_ONLY,
    get_write_window,
    reset_write_window,
)
from gw.settings import data_location as service

REPO_ROOT = Path(__file__).resolve().parents[3]


@pytest.fixture
def prod_home(tmp_path, monkeypatch):
    """把生产态 LOCALAPPDATA 指向 tmp，并重置写窗口与迁移单例。"""
    local = tmp_path / "localappdata"
    runtime_root = local / "GodsWorkbench"
    for sub in ("data", "auth", "video"):
        (runtime_root / sub).mkdir(parents=True, exist_ok=True)
    monkeypatch.setenv("GW_RUNTIME_MODE", "prod")
    monkeypatch.setenv("LOCALAPPDATA", str(local))
    for name in ("GW_DATA_DIR", "GW_LOCAL_AUTH_DB", "GW_VIDEO_DATA_DIR"):
        monkeypatch.delenv(name, raising=False)
    reset_write_window()
    with service._STATE_LOCK:
        service._ACTIVE.update({"record": None, "cancel": None, "thread": None})
    yield {"local": local, "runtime_root": runtime_root}
    reset_write_window()
    with service._STATE_LOCK:
        service._ACTIVE.update({"record": None, "cancel": None, "thread": None})


def _seed(runtime_root: Path, *, models: bool = True) -> dict[str, Path]:
    data = runtime_root / "data"
    (data / "agent").mkdir(parents=True, exist_ok=True)
    (data / "projects.json").write_text('{"projects": []}', encoding="utf-8")
    agent_db = data / "agent" / "runtime.sqlite3"
    connection = sqlite3.connect(agent_db)
    connection.execute("CREATE TABLE runs (run_id TEXT PRIMARY KEY)")
    connection.execute("INSERT INTO runs VALUES ('r1')")
    connection.commit()
    connection.close()
    auth = runtime_root / "auth" / "auth.sqlite3"
    connection = sqlite3.connect(auth)
    connection.execute("CREATE TABLE local_users (user_id TEXT PRIMARY KEY)")
    connection.commit()
    connection.close()
    artifacts = runtime_root / "video" / "artifacts"
    artifacts.mkdir(parents=True, exist_ok=True)
    (artifacts / "a.bin").write_bytes(b"artifact-bytes")
    work = runtime_root / "video" / "work"
    work.mkdir(parents=True, exist_ok=True)
    (work / "temp.bin").write_bytes(b"temp")
    models_dir = data / "models"
    if models:
        models_dir.mkdir(parents=True, exist_ok=True)
        (models_dir / "model.bin").write_bytes(b"model-bytes")
    return {
        "projects": data / "projects.json",
        "agent_db": agent_db,
        "artifacts": artifacts / "a.bin",
        "work": work / "temp.bin",
        "models": models_dir / "model.bin",
    }


def _wait_status(migration_id: str, timeout: float = 15.0) -> dict:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        record = service.migration_status(migration_id)
        if record.get("status") in {"completed", "failed", "cancelled", "rolled_back"}:
            return record
        time.sleep(0.05)
    raise AssertionError(f"迁移未在 {timeout}s 内结束: {record}")


def _start(target: Path, *, expected: int = 1) -> dict:
    return service.start_migration(str(target), expected_version=expected)


# ---------------------------------------------------------------------------
# 指针解析与失败关闭
# ---------------------------------------------------------------------------


def test_pointer_missing_keeps_default_layout(prod_home):
    paths = resolve_runtime_paths()
    assert paths.data_location is None
    default_root = prod_home["local"] / "Gods Workbench" / "user data"
    assert paths.data_root == default_root / "data"
    assert paths.auth_db == default_root / "auth" / "auth.sqlite3"
    assert paths.video_root == default_root / "video"


def test_pointer_redirects_three_roots(prod_home, tmp_path):
    location = tmp_path / "external" / "gwdata"
    location.mkdir(parents=True)
    service._write_pointer(
        data_location=location,
        revision=2,
        previous_location=prod_home["runtime_root"],
        last_migration={"id": "m1", "status": "completed"},
    )
    paths = resolve_runtime_paths()
    assert paths.data_location == location
    assert paths.data_root == location / "data"
    assert paths.auth_db == location / "auth" / "auth.sqlite3"
    assert paths.video_root == location / "video"


def test_corrupted_pointer_fails_closed(prod_home):
    pointer = data_location_pointer_path(prod_home["runtime_root"])
    pointer.write_text("{not-json", encoding="utf-8")
    with pytest.raises(RuntimePathError) as exc:
        resolve_runtime_paths()
    assert exc.value.code == PROD_DATA_LOCATION_INVALID
    with pytest.raises(RuntimePathError):
        read_data_location_pointer(prod_home["runtime_root"])


def test_pointer_inside_repository_is_rejected(prod_home):
    location = REPO_ROOT / "temp" / "qin627-pointer"
    location.mkdir(parents=True, exist_ok=True)
    service._write_pointer(
        data_location=location,
        revision=2,
        previous_location=prod_home["runtime_root"],
        last_migration=None,
    )
    with pytest.raises(RuntimePathError) as exc:
        resolve_runtime_paths()
    assert exc.value.code == "PROD_PATH_IN_REPOSITORY"


def test_broken_pointer_symlink_is_rejected(prod_home, tmp_path):
    pointer = data_location_pointer_path(prod_home["runtime_root"])
    target = tmp_path / "pointer.json"
    target.write_text(json.dumps({"schema_version": 1, "revision": 2, "data_location": str(tmp_path / "x")}), encoding="utf-8")
    try:
        pointer.symlink_to(target)
    except (OSError, NotImplementedError):
        pytest.skip("当前环境不允许创建符号链接")
    with pytest.raises(RuntimePathError) as exc:
        read_data_location_pointer(prod_home["runtime_root"])
    assert exc.value.code == PROD_DATA_LOCATION_INVALID


# ---------------------------------------------------------------------------
# 预检
# ---------------------------------------------------------------------------


def test_check_target_rejects_relative_nonempty_and_overlap(prod_home, tmp_path):
    _seed(prod_home["runtime_root"])
    with pytest.raises(CleanroomException) as exc:
        service.check_target("relative/path")
    assert exc.value.code == "DATA_LOCATION_NOT_ABSOLUTE"

    occupied = tmp_path / "occupied"
    occupied.mkdir()
    (occupied / "keep.txt").write_text("x", encoding="utf-8")
    with pytest.raises(CleanroomException) as exc:
        service.check_target(str(occupied))
    assert exc.value.code == "TARGET_NOT_EMPTY"

    inside = prod_home["runtime_root"] / "nested"
    inside.mkdir()
    with pytest.raises(CleanroomException) as exc:
        service.check_target(str(inside))
    assert exc.value.code == "TARGET_OVERLAP"


def test_check_target_reports_insufficient_space(prod_home, tmp_path, monkeypatch):
    _seed(prod_home["runtime_root"])
    monkeypatch.setattr(service, "_anchored_free_bytes", lambda target: 1)
    with pytest.raises(CleanroomException) as exc:
        service.check_target(str(tmp_path / "target"))
    assert exc.value.code == "INSUFFICIENT_SPACE"


def test_check_target_rejects_non_writable(prod_home, tmp_path, monkeypatch):
    _seed(prod_home["runtime_root"])

    def boom(target):
        raise CleanroomException(400, "NOT_WRITABLE", "目标目录不可写")

    monkeypatch.setattr(service, "_write_probe", boom)
    with pytest.raises(CleanroomException) as exc:
        service.check_target(str(tmp_path / "target"))
    assert exc.value.code == "NOT_WRITABLE"


# ---------------------------------------------------------------------------
# 迁移主路径与模型 prune
# ---------------------------------------------------------------------------


def test_migration_executes_and_models_are_pruned(prod_home, tmp_path):
    paths = _seed(prod_home["runtime_root"])
    target = tmp_path / "target" / "gwdata"
    record = _start(target)
    finished = _wait_status(record["migration_id"])
    assert finished["status"] == "completed"
    assert finished["verified_files"] > 0
    assert finished["cache_models_default_skip"] is True

    window = get_write_window()
    assert window.state == STATE_READ_ONLY

    pointer = service.pointer_state()
    assert pointer["present"] is True
    assert pointer["revision"] == 2
    assert Path(pointer["data_location"]) == target
    assert Path(pointer["previous_location"]) == prod_home["runtime_root"]

    assert (target / "data" / "projects.json").is_file()
    assert not (target / "data" / "models").exists()
    assert not (target / "video" / "work").exists()
    assert (target / "auth" / "auth.sqlite3").is_file()
    assert (target / "video" / "artifacts" / "a.bin").is_file()
    manifest = json.loads((target / "manifest.json").read_text(encoding="utf-8"))
    assert manifest["format"] == service.MIGRATION_FORMAT
    reasons = {item["reason"] for item in manifest["excluded"]}
    assert "MODEL_CACHE_NOT_SELECTED" in reasons
    assert "VIDEO_WORKDIR_NOT_MIGRATED" in reasons

    # 旧位置必须原样保留，素材与模型不被静默移动。
    assert paths["models"].read_bytes() == b"model-bytes"
    assert paths["artifacts"].read_bytes() == b"artifact-bytes"
    assert paths["work"].read_bytes() == b"temp"


def test_migration_can_include_models_when_selected(prod_home, tmp_path):
    _seed(prod_home["runtime_root"])
    target = tmp_path / "target-models"
    record = service.start_migration(
        str(target), expected_version=1, categories=["user_data", "cache", "models"]
    )
    finished = _wait_status(record["migration_id"])
    assert finished["status"] == "completed"
    assert (target / "data" / "models" / "model.bin").is_file()


def test_read_only_window_blocks_json_and_sqlite_writes(prod_home, tmp_path):
    _seed(prod_home["runtime_root"])
    record = _start(tmp_path / "target-ro")
    _wait_status(record["migration_id"])
    assert get_write_window().state == STATE_READ_ONLY
    from gw.core.write_window import WriteWindowClosed

    with pytest.raises(WriteWindowClosed) as exc:
        storage.save("qin627_ro_probe", {"x": 1})
    assert exc.value.code == "DATA_LOCATION_RESTART_REQUIRED"
    # 只读窗口内以只读连接读取旧库仍可用。
    old_db = prod_home["runtime_root"] / "data" / "agent" / "runtime.sqlite3"
    from gw.core.write_window import open_sqlite

    connection = open_sqlite(old_db, timeout=10)
    try:
        assert connection.execute("SELECT COUNT(*) FROM runs").fetchone()[0] == 1
    finally:
        connection.close()


def test_cold_start_reads_new_location(prod_home, tmp_path):
    _seed(prod_home["runtime_root"])
    target = tmp_path / "target-cold"
    record = _start(target)
    _wait_status(record["migration_id"])
    env = dict(os.environ)
    env["GW_RUNTIME_MODE"] = "prod"
    env["LOCALAPPDATA"] = str(prod_home["local"])
    code = (
        "from gw.core.runtime_paths import resolve_runtime_paths;"
        "p=resolve_runtime_paths();print(p.data_root)"
    )
    result = subprocess.run(  # noqa: S603  # 测试以参数列表调用本地隔离进程，不启用 shell
        [sys.executable, "-c", code],
        cwd=str(REPO_ROOT),
        env=env,
        capture_output=True,
        text=True,
        timeout=60,
    )
    assert result.returncode == 0, result.stderr
    assert Path(result.stdout.strip()) == target / "data"


def test_inflight_write_is_drained_before_copy(prod_home, tmp_path):
    paths = _seed(prod_home["runtime_root"])
    target = tmp_path / "target-drain"
    window = get_write_window()
    entered = threading.Event()
    release = threading.Event()
    finished = threading.Event()

    def writer():
        with window.request_write():
            entered.set()
            release.wait(10)
            paths["projects"].write_text('{"projects": [{"id": "p-new"}]}', encoding="utf-8")
        finished.set()

    thread = threading.Thread(target=writer, daemon=True)
    thread.start()
    assert entered.wait(5)
    record = _start(target)
    deadline = time.monotonic() + 5
    while time.monotonic() < deadline:
        status = service.migration_status(record["migration_id"])
        if status["status"] in {"quiescing", "checking_space"}:
            break
        time.sleep(0.02)
    # 排空未完成前不得进入复制；写入完成后才允许继续。
    time.sleep(0.2)
    assert finished.is_set() is False
    assert service.migration_status(record["migration_id"])["status"] in {
        "quiescing",
        "checking_space",
    }
    release.set()
    assert finished.wait(5)
    finished_record = _wait_status(record["migration_id"], timeout=20)
    assert finished_record["status"] == "completed"
    copied = json.loads((target / "data" / "projects.json").read_text(encoding="utf-8"))
    assert copied == {"projects": [{"id": "p-new"}]}


def test_cancel_keeps_pointer_and_cleans_stage(prod_home, tmp_path, monkeypatch):
    _seed(prod_home["runtime_root"])
    target = tmp_path / "target-cancel"
    started = {"record": None}

    def slow_copy(files, stage, record, cancel):
        started["record"] = record
        while not cancel.is_set():
            time.sleep(0.02)
        raise service._Cancelled()

    monkeypatch.setattr(service, "_copy_files", slow_copy)
    record = _start(target)
    deadline = time.monotonic() + 5
    while started["record"] is None and time.monotonic() < deadline:
        time.sleep(0.02)
    service.cancel_migration(record["migration_id"])
    finished = _wait_status(record["migration_id"])
    assert finished["status"] == "cancelled"
    assert get_write_window().state == STATE_OPEN
    assert service.pointer_state()["revision"] == 1
    assert not any(target.glob(service.STAGE_PREFIX + "*")) if target.exists() else True


def test_verify_failure_rolls_back_without_pointer_change(prod_home, tmp_path, monkeypatch):
    _seed(prod_home["runtime_root"])
    target = tmp_path / "target-fail"

    def corrupt(files, stage, manifest, cancel):
        raise CleanroomException(409, "VERIFY_FAILED", "复制文件校验和不一致")

    monkeypatch.setattr(service, "_verify", corrupt)
    record = _start(target)
    finished = _wait_status(record["migration_id"])
    assert finished["status"] == "failed"
    assert finished["error_code"] == "VERIFY_FAILED"
    assert get_write_window().state == STATE_OPEN
    assert service.pointer_state()["revision"] == 1
    assert not any(target.glob(service.STAGE_PREFIX + "*")) if target.exists() else True


def test_source_instability_fails_after_attempts(prod_home, tmp_path, monkeypatch):
    _seed(prod_home["runtime_root"])
    monkeypatch.setattr(service, "_source_changed", lambda files: True)
    record = _start(tmp_path / "target-unstable")
    finished = _wait_status(record["migration_id"], timeout=20)
    assert finished["status"] == "failed"
    assert finished["error_code"] == "SOURCE_UNSTABLE"
    assert get_write_window().state == STATE_OPEN


def test_migration_busy_when_background_job_active(prod_home, tmp_path):
    _seed(prod_home["runtime_root"])
    window = get_write_window()
    window.register_host("fake-busy", lambda: 1)
    try:
        with pytest.raises(CleanroomException) as exc:
            service.start_migration(str(tmp_path / "target-busy"), expected_version=1)
        assert exc.value.code == "MIGRATION_BUSY"
        assert window.state == STATE_OPEN
    finally:
        window.unregister_host("fake-busy")


def test_version_conflict_is_rejected(prod_home, tmp_path):
    _seed(prod_home["runtime_root"])
    with pytest.raises(CleanroomException) as exc:
        service.start_migration(str(tmp_path / "target-version"), expected_version=9)
    assert exc.value.code == "DATA_LOCATION_VERSION_CONFLICT"


def test_rollback_returns_pointer_to_previous_location(prod_home, tmp_path):
    _seed(prod_home["runtime_root"])
    target = tmp_path / "target-rollback"
    record = _start(target)
    _wait_status(record["migration_id"])
    result = service.rollback()
    assert result["status"] == "rolled_back"
    pointer = service.pointer_state()
    assert Path(pointer["data_location"]) == prod_home["runtime_root"]
    assert Path(pointer["previous_location"]) == target
    assert get_write_window().state == STATE_READ_ONLY


# ---------------------------------------------------------------------------
# 恢复矩阵
# ---------------------------------------------------------------------------


def _write_recovery_files(root: Path, files: dict[str, bytes]) -> None:
    for relative, data in files.items():
        path = root / relative
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(data)


def _recovery_manifest(migration_id: str, files: dict[str, bytes]) -> dict:
    entries = []
    for relative, data in sorted(files.items()):
        entries.append(
            {
                "path": relative,
                "size": len(data),
                "sha256": hashlib.sha256(data).hexdigest(),
                "category": "cache" if relative.startswith("video/") else "user_data",
            }
        )
    return {
        "format": service.MIGRATION_FORMAT,
        "migration_id": migration_id,
        "created_at": service._now(),
        "freeze_token": "recovery-token",
        "total_bytes": sum(len(data) for data in files.values()),
        "files": entries,
        "excluded": [],
        "verified_bytes": sum(len(data) for data in files.values()),
    }


def _receipt_entry(root: Path, relative: str, kind: str) -> dict:
    info = (root / relative).lstat()
    entry = {
        "kind": kind,
        "path": relative,
        "dev": int(info.st_dev),
        "ino": int(info.st_ino),
        "ctime_ns": int(info.st_ctime_ns),
    }
    if kind == "file":
        entry["mtime_ns"] = int(info.st_mtime_ns)
        entry["size"] = int(info.st_size)
    return entry


def _write_promotion_receipt(
    root: Path,
    migration_id: str,
    files: list[str],
    *,
    extra_entries: list[dict] | None = None,
) -> Path:
    parents: set[str] = set()
    for relative in files:
        parts = relative.split("/")
        for index in range(1, len(parts)):
            parents.add("/".join(parts[:index]))
    entries = [_receipt_entry(root, relative, "dir") for relative in sorted(parents)]
    entries.extend(_receipt_entry(root, relative, "file") for relative in sorted(files))
    if extra_entries:
        entries.extend(extra_entries)
    path = root / service._receipt_name(migration_id)
    lines = [
        json.dumps(
            {
                "format": service.PROMOTION_RECEIPT_FORMAT,
                "migration_id": migration_id,
                "created_at": service._now(),
            },
            ensure_ascii=False,
            sort_keys=True,
        )
    ]
    lines.extend(
        json.dumps(entry, ensure_ascii=False, sort_keys=True) for entry in entries
    )
    path.write_text("\n".join(lines) + "\n", encoding="utf-8")
    return path


def _write_promoting_journal(target: Path, migration_id: str) -> None:
    service._write_journal(
        {
            "schema_version": service.JOURNAL_SCHEMA_VERSION,
            "migration_id": migration_id,
            "status": "promoting",
            "phase": "promoting",
            "target": str(target),
            "base_revision": 1,
            "created_at": service._now(),
        }
    )


def test_recovery_cleans_stage_for_copying_journal(prod_home, tmp_path):
    target = tmp_path / "target-recover"
    stage = target / (service.STAGE_PREFIX + "abc123")
    stage.mkdir(parents=True)
    (stage / "partial.bin").write_bytes(b"partial")
    service._write_journal(
        {
            "schema_version": service.JOURNAL_SCHEMA_VERSION,
            "migration_id": "abc123",
            "status": "copying",
            "phase": "copying",
            "target": str(target),
            "base_revision": 1,
            "created_at": service._now(),
        }
    )
    result = service.recover_on_startup()
    assert result["action"] == "cleaned_stage"
    assert not stage.exists()
    assert service.read_journal()["status"] == "failed"


def test_recovery_marks_completed_when_pointer_advanced(prod_home, tmp_path):
    migration_id = "promo1"
    target = tmp_path / "target-promoted"
    target.mkdir()
    payload = b'{"projects": []}'
    files = {"data/projects.json": payload}
    _write_recovery_files(target, files)
    manifest = _recovery_manifest(migration_id, files)
    service._atomic_write_json(target / "manifest.json", manifest)
    _write_promotion_receipt(target, migration_id, ["data/projects.json"])
    service._write_pointer(
        data_location=target,
        revision=2,
        previous_location=prod_home["runtime_root"],
        last_migration={"id": migration_id, "status": "completed"},
    )
    service._write_journal(
        {
            "schema_version": service.JOURNAL_SCHEMA_VERSION,
            "migration_id": migration_id,
            "status": "promoting",
            "phase": "promoting",
            "target": str(target),
            "base_revision": 1,
            "created_at": service._now(),
        }
    )
    result = service.recover_on_startup()
    assert result["action"] == "marked_completed"
    assert service.read_journal()["status"] == "completed"
    assert (target / "data" / "projects.json").read_bytes() == payload
    assert not (target / service._receipt_name(migration_id)).exists()


def test_recovery_removes_only_owned_files_and_preserves_target_user_file(prod_home, tmp_path):
    migration_id = "promo-preserve"
    target = tmp_path / "target-preserve"
    target.mkdir()
    stage = target / (service.STAGE_PREFIX + migration_id)
    stage.mkdir()
    files = {
        "data/projects.json": b'{"projects": []}',
        "auth/auth.sqlite3": b"auth-store",
    }
    _write_recovery_files(target, {"data/projects.json": files["data/projects.json"]})
    _write_recovery_files(stage, {"auth/auth.sqlite3": files["auth/auth.sqlite3"]})
    manifest = _recovery_manifest(migration_id, files)
    service._atomic_write_json(target / "manifest.json", manifest)
    service._atomic_write_json(stage / "manifest.json", manifest)
    _write_promotion_receipt(target, migration_id, ["data/projects.json"])
    user_file = target / "user-file.txt"
    user_file.write_text("user-owned", encoding="utf-8")
    _write_promoting_journal(target, migration_id)

    result = service.recover_on_startup()

    assert result["action"] == "removed_owned_preserved_unrelated"
    assert result["preserved"] == 1
    assert not (target / "data" / "projects.json").exists()
    assert user_file.read_text(encoding="utf-8") == "user-owned"
    assert not stage.exists()
    assert not (target / "manifest.json").exists()
    journal = service.read_journal()
    assert journal["status"] == "failed"
    assert journal["error_code"] == "SWITCH_FAILED"
    assert "保留" in journal["message"]


def test_recovery_preserves_unrelated_file_inside_promoted_directory(prod_home, tmp_path):
    migration_id = "promo-nested"
    target = tmp_path / "target-nested"
    target.mkdir()
    stage = target / (service.STAGE_PREFIX + migration_id)
    stage.mkdir()
    files = {
        "data/projects.json": b'{"projects": []}',
        "auth/auth.sqlite3": b"auth-store",
    }
    _write_recovery_files(target, {"data/projects.json": files["data/projects.json"]})
    _write_recovery_files(stage, {"auth/auth.sqlite3": files["auth/auth.sqlite3"]})
    manifest = _recovery_manifest(migration_id, files)
    service._atomic_write_json(target / "manifest.json", manifest)
    service._atomic_write_json(stage / "manifest.json", manifest)
    _write_promotion_receipt(target, migration_id, ["data/projects.json"])
    nested_user_file = target / "data" / "notes.txt"
    nested_user_file.write_text("do not delete", encoding="utf-8")
    _write_promoting_journal(target, migration_id)

    result = service.recover_on_startup()

    assert result["action"] == "removed_owned_preserved_unrelated"
    assert not (target / "data" / "projects.json").exists()
    assert nested_user_file.read_text(encoding="utf-8") == "do not delete"
    assert (target / "data").is_dir()
    assert not stage.exists()


def test_recovery_preserves_modified_manifest_path_when_hash_does_not_match(prod_home, tmp_path):
    migration_id = "promo-modified"
    target = tmp_path / "target-modified"
    target.mkdir()
    stage = target / (service.STAGE_PREFIX + migration_id)
    stage.mkdir()
    files = {
        "data/projects.json": b'{"projects": []}',
        "auth/auth.sqlite3": b"auth-store",
    }
    _write_recovery_files(target, {"data/projects.json": b'{"projects": ["user-edit"]}'})
    _write_recovery_files(stage, {"auth/auth.sqlite3": files["auth/auth.sqlite3"]})
    manifest = _recovery_manifest(migration_id, files)
    service._atomic_write_json(target / "manifest.json", manifest)
    service._atomic_write_json(stage / "manifest.json", manifest)
    _write_promotion_receipt(target, migration_id, ["data/projects.json"])
    _write_promoting_journal(target, migration_id)

    result = service.recover_on_startup()

    assert result["action"] == "preserved_unverified"
    assert result["reason"] == "no_verified_target_items"
    assert (target / "data" / "projects.json").read_text(encoding="utf-8") == '{"projects": ["user-edit"]}'
    assert not (target / "auth").exists()
    assert not stage.exists()


def test_recovery_uses_stage_manifest_when_target_manifest_is_missing(prod_home, tmp_path):
    migration_id = "promo-stage-manifest"
    target = tmp_path / "target-stage-manifest"
    target.mkdir()
    stage = target / (service.STAGE_PREFIX + migration_id)
    stage.mkdir()
    files = {
        "data/projects.json": b'{"projects": []}',
        "auth/auth.sqlite3": b"auth-store",
    }
    _write_recovery_files(target, {"data/projects.json": files["data/projects.json"]})
    _write_recovery_files(stage, {"auth/auth.sqlite3": files["auth/auth.sqlite3"]})
    manifest = _recovery_manifest(migration_id, files)
    service._atomic_write_json(stage / "manifest.json", manifest)
    _write_promotion_receipt(target, migration_id, ["data/projects.json"])
    user_file = target / "user-file.txt"
    user_file.write_text("user-owned", encoding="utf-8")
    _write_promoting_journal(target, migration_id)

    result = service.recover_on_startup()

    assert result["action"] == "removed_owned_preserved_unrelated"
    assert not (target / "data" / "projects.json").exists()
    assert user_file.read_text(encoding="utf-8") == "user-owned"
    assert not stage.exists()


def test_recovery_cleans_partial_promote_and_removes_empty_target(prod_home, tmp_path):
    migration_id = "promo-partial"
    target = tmp_path / "target-partial"
    target.mkdir()
    stage = target / (service.STAGE_PREFIX + migration_id)
    stage.mkdir()
    files = {
        "data/projects.json": b'{"projects": []}',
        "auth/auth.sqlite3": b"auth-store",
    }
    _write_recovery_files(target, {"data/projects.json": files["data/projects.json"]})
    _write_recovery_files(stage, {"auth/auth.sqlite3": files["auth/auth.sqlite3"]})
    manifest = _recovery_manifest(migration_id, files)
    service._atomic_write_json(target / "manifest.json", manifest)
    service._atomic_write_json(stage / "manifest.json", manifest)
    _write_promotion_receipt(target, migration_id, ["data/projects.json"])
    _write_promoting_journal(target, migration_id)

    result = service.recover_on_startup()

    assert result["action"] == "removed_final"
    assert result["preserved"] == 0
    assert not stage.exists()
    assert not any(target.iterdir())


def test_recovery_without_manifest_preserves_target_and_is_idempotent(prod_home, tmp_path):
    migration_id = "promo-unknown"
    target = tmp_path / "target-unknown"
    target.mkdir()
    (target / "data").mkdir()
    owned_looking = target / "data" / "projects.json"
    owned_looking.write_text("{}", encoding="utf-8")
    _write_promoting_journal(target, migration_id)

    result = service.recover_on_startup()

    assert result["action"] == "preserved_unverified"
    assert owned_looking.is_file()
    journal = service.read_journal()
    assert journal["status"] == "failed"
    assert journal["error_code"] == "RECOVERY_OWNERSHIP_UNKNOWN"

    second = service.recover_on_startup()

    assert second["action"] == "none"
    assert owned_looking.is_file()


def test_promote_refuses_to_overwrite_concurrent_target_file(prod_home, tmp_path):
    migration_id = "promo-concurrent"
    target = tmp_path / "target-concurrent"
    target.mkdir()
    stage = target / (service.STAGE_PREFIX + migration_id)
    (stage / "data").mkdir(parents=True)
    payload = b'{"projects": []}'
    (stage / "data" / "projects.json").write_bytes(payload)
    manifest = _recovery_manifest(migration_id, {"data/projects.json": payload})
    (target / "data").mkdir()
    user_file = target / "data" / "projects.json"
    user_file.write_text("concurrent user content", encoding="utf-8")

    with pytest.raises(CleanroomException) as exc:
        service._promote(stage, target, manifest)

    assert exc.value.code == "SWITCH_FAILED"
    assert user_file.read_text(encoding="utf-8") == "concurrent user content"


def test_promoted_target_scan_rejects_concurrent_new_file(prod_home, tmp_path):
    migration_id = "promo-scan"
    target = tmp_path / "target-scan"
    target.mkdir()
    stage = target / (service.STAGE_PREFIX + migration_id)
    stage.mkdir()
    files = {"data/projects.json": b'{"projects": []}'}
    _write_recovery_files(target, files)
    manifest = _recovery_manifest(migration_id, files)
    service._atomic_write_json(target / "manifest.json", manifest)
    receipt = _write_promotion_receipt(target, migration_id, ["data/projects.json"])
    (target / "user-file.txt").write_text("concurrent", encoding="utf-8")

    with pytest.raises(CleanroomException) as exc:
        service._verify_promoted_target(target, stage, manifest, receipt.name)

    assert exc.value.code == "SWITCH_FAILED"
    assert (target / "user-file.txt").read_text(encoding="utf-8") == "concurrent"


def test_promoted_target_scan_rejects_same_size_content_change(prod_home, tmp_path):
    migration_id = "promo-same-size"
    target = tmp_path / "target-same-size"
    target.mkdir()
    stage = target / (service.STAGE_PREFIX + migration_id)
    stage.mkdir()
    original = b"ORIGINAL"
    corrupted = b"CORRUPT!"
    assert len(original) == len(corrupted)
    manifest = _recovery_manifest(migration_id, {"data/record.bin": original})
    _write_recovery_files(target, {"data/record.bin": original})
    service._atomic_write_json(target / "manifest.json", manifest)
    receipt = _write_promotion_receipt(target, migration_id, ["data/record.bin"])
    (target / "data" / "record.bin").write_bytes(corrupted)

    with pytest.raises(CleanroomException) as exc:
        service._verify_promoted_target(target, stage, manifest, receipt.name)

    assert exc.value.code == "SWITCH_FAILED"
    assert "内容不一致" in exc.value.message
    assert (target / "data" / "record.bin").read_bytes() == corrupted


def test_promoted_target_scan_rejects_replaced_file_identity(prod_home, tmp_path):
    migration_id = "promo-replaced"
    target = tmp_path / "target-replaced"
    target.mkdir()
    stage = target / (service.STAGE_PREFIX + migration_id)
    stage.mkdir()
    payload = b"ORIGINAL"
    manifest = _recovery_manifest(migration_id, {"data/record.bin": payload})
    _write_recovery_files(target, {"data/record.bin": payload})
    service._atomic_write_json(target / "manifest.json", manifest)
    receipt = _write_promotion_receipt(target, migration_id, ["data/record.bin"])
    replacement = target / "data" / "record.bin.new"
    replacement.write_bytes(payload)
    os.replace(replacement, target / "data" / "record.bin")

    with pytest.raises(CleanroomException) as exc:
        service._verify_promoted_target(target, stage, manifest, receipt.name)

    assert exc.value.code == "SWITCH_FAILED"
    assert "创建身份不一致" in exc.value.message


def test_restore_pointer_snapshot_restores_previous_pointer(prod_home, tmp_path):
    old_location = tmp_path / "old-location"
    old_location.mkdir()
    service._write_pointer(
        data_location=old_location,
        revision=5,
        previous_location=None,
        last_migration=None,
    )
    snapshot = service._read_json(service.data_location_pointer_path(service.bootstrap_root()))
    service._write_pointer(
        data_location=tmp_path / "new-location",
        revision=6,
        previous_location=old_location,
        last_migration={"id": "x", "status": "completed"},
    )
    service._restore_pointer_snapshot(snapshot)

    pointer = service.pointer_state()
    assert pointer["data_location"] == str(old_location)
    assert pointer["revision"] == 5
    assert pointer["last_migration"] is None


def test_same_size_change_after_final_verify_rolls_back_pointer(
    prod_home, tmp_path, monkeypatch
):
    _seed(prod_home["runtime_root"])
    target = tmp_path / "target-post-verify"
    original_verify = service._verify_promoted_target

    def verify_then_corrupt(target_path, stage, manifest, receipt_name):
        original_verify(target_path, stage, manifest, receipt_name)
        file_path = target_path / "data" / "projects.json"
        if file_path.read_bytes() == b'{"projects": []}':
            file_path.write_bytes(b'{"projects": [x}')

    monkeypatch.setattr(service, "_verify_promoted_target", verify_then_corrupt)
    record = _start(target)
    finished = _wait_status(record["migration_id"])

    assert finished["status"] == "failed"
    assert finished["error_code"] == "SWITCH_FAILED"
    assert "回滚旧位置" in finished["message"]
    assert service.pointer_state()["present"] is False
    assert service.current_location() == prod_home["runtime_root"]
    assert (prod_home["runtime_root"] / "data" / "projects.json").read_text(
        encoding="utf-8"
    ) == '{"projects": []}'
    assert (target / "data" / "projects.json").read_bytes() == b'{"projects": [x}'
    assert not (target / "auth").exists()
    assert not (target / "manifest.json").exists()
    assert get_write_window().state == STATE_OPEN


def test_recovery_rolls_back_pointer_when_committed_target_is_corrupt(
    prod_home, tmp_path
):
    _seed(prod_home["runtime_root"])
    migration_id = "promo-corrupt-recovery"
    target = tmp_path / "target-corrupt-recovery"
    target.mkdir()
    stage = target / (service.STAGE_PREFIX + migration_id)
    stage.mkdir()
    original = b'{"projects": []}'
    corrupted = b'{"projects": [x}'
    assert len(original) == len(corrupted)
    files = {"data/projects.json": original}
    _write_recovery_files(target, files)
    manifest = _recovery_manifest(migration_id, files)
    service._atomic_write_json(target / "manifest.json", manifest)
    _write_promotion_receipt(target, migration_id, ["data/projects.json"])
    service._write_pointer(
        data_location=target,
        revision=2,
        previous_location=prod_home["runtime_root"],
        last_migration={"id": migration_id, "status": "complete"},
    )
    _write_promoting_journal(target, migration_id)
    (target / "data" / "projects.json").write_bytes(corrupted)

    result = service.recover_on_startup()

    assert result["action"] == "rolled_back_corrupt_target"
    assert service.pointer_state()["data_location"] == str(prod_home["runtime_root"])
    assert service.current_location() == prod_home["runtime_root"]
    assert service.read_journal()["status"] == "failed"
    assert (target / "data" / "projects.json").read_bytes() == corrupted
    assert (prod_home["runtime_root"] / "data" / "projects.json").read_text(
        encoding="utf-8"
    ) == original.decode()


def test_restore_pointer_failure_fails_closed_then_recovery_rolls_back(
    prod_home, tmp_path, monkeypatch
):
    _seed(prod_home["runtime_root"])
    target = tmp_path / "target-restore-failed"
    original_verify = service._verify_promoted_target

    def verify_then_corrupt(target_path, stage, manifest, receipt_name):
        original_verify(target_path, stage, manifest, receipt_name)
        file_path = target_path / "data" / "projects.json"
        if file_path.read_bytes() == b'{"projects": []}':
            file_path.write_bytes(b'{"projects": [x}')

    def fail_restore(_snapshot):
        raise service.CleanroomException(500, "SWITCH_FAILED", "旧指针无法恢复")

    monkeypatch.setattr(service, "_verify_promoted_target", verify_then_corrupt)
    monkeypatch.setattr(service, "_restore_pointer_snapshot", fail_restore)
    record = _start(target)
    finished = _wait_status(record["migration_id"])

    assert finished["status"] == "failed"
    assert finished["restart_required"] is True
    assert "旧指针无法恢复" in finished["message"]
    assert service.pointer_state()["data_location"] == str(target)
    assert get_write_window().state == STATE_READ_ONLY
    assert service.read_journal()["status"] == "failed"

    result = service.recover_on_startup()

    assert result["action"] == "rolled_back_corrupt_target"
    assert service.pointer_state()["data_location"] == str(prod_home["runtime_root"])
    assert (target / "data" / "projects.json").read_bytes() == b'{"projects": [x}'
    assert (prod_home["runtime_root"] / "data" / "projects.json").read_text(
        encoding="utf-8"
    ) == '{"projects": []}'


def test_concurrent_target_file_aborts_switch_and_is_preserved(
    prod_home, tmp_path, monkeypatch
):
    _seed(prod_home["runtime_root"])
    target = tmp_path / "target-concurrent-live"
    original_promote = service._promote

    def promote_then_user_file(stage, destination, manifest):
        original_promote(stage, destination, manifest)
        (destination / "user-file.txt").write_text("concurrent", encoding="utf-8")

    monkeypatch.setattr(service, "_promote", promote_then_user_file)
    record = _start(target)
    finished = _wait_status(record["migration_id"])

    assert finished["status"] == "failed"
    assert finished["error_code"] == "SWITCH_FAILED"
    assert "保留" in finished["message"]
    assert (target / "user-file.txt").read_text(encoding="utf-8") == "concurrent"
    assert not (target / "data" / "projects.json").exists()
    assert not (target / "manifest.json").exists()
    assert service.pointer_state()["revision"] == 1
    assert get_write_window().state == STATE_OPEN


def test_recovery_preserves_identical_file_without_creation_record(prod_home, tmp_path):
    """文件已创建但收据未记录的中断窗口：同名同内容也必须保留。"""
    migration_id = "promo-unrecorded-identical"
    target = tmp_path / "target-unrecorded"
    target.mkdir()
    stage = target / (service.STAGE_PREFIX + migration_id)
    stage.mkdir()
    payload = b'{"record": "user-created"}'
    _write_recovery_files(target, {"data/record.json": payload})
    manifest = _recovery_manifest(migration_id, {"data/record.json": payload})
    service._atomic_write_json(target / "manifest.json", manifest)
    service._atomic_write_json(stage / "manifest.json", manifest)
    receipt_path = target / service._receipt_name(migration_id)
    receipt_path.write_text(
        json.dumps(
            {
                "format": service.PROMOTION_RECEIPT_FORMAT,
                "migration_id": migration_id,
                "created_at": service._now(),
            },
            ensure_ascii=False,
            sort_keys=True,
        )
        + "\n",
        encoding="utf-8",
    )
    _write_promoting_journal(target, migration_id)

    result = service.recover_on_startup()

    assert result["action"] == "preserved_unverified"
    assert result["reason"] == "no_recorded_target_items"
    assert (target / "data" / "record.json").read_bytes() == payload
    assert not (target / "manifest.json").exists()
    assert not receipt_path.exists()
    journal = service.read_journal()
    assert journal["status"] == "failed"
    assert journal["error_code"] == "RECOVERY_OWNERSHIP_UNKNOWN"

    second = service.recover_on_startup()
    assert second["action"] == "none"
    assert (target / "data" / "record.json").read_bytes() == payload


def test_recovery_preserves_same_bytes_after_file_identity_changed(prod_home, tmp_path):
    """内容相同但文件身份已变：收据无法证明归属，必须保留。"""
    migration_id = "promo-identity-changed"
    target = tmp_path / "target-identity"
    target.mkdir()
    stage = target / (service.STAGE_PREFIX + migration_id)
    stage.mkdir()
    payload = b'{"projects": []}'
    _write_recovery_files(target, {"data/projects.json": payload})
    manifest = _recovery_manifest(migration_id, {"data/projects.json": payload})
    service._atomic_write_json(target / "manifest.json", manifest)
    service._atomic_write_json(stage / "manifest.json", manifest)
    _write_promotion_receipt(target, migration_id, ["data/projects.json"])
    replacement = target / "data" / "projects.json.new"
    replacement.write_bytes(payload)
    os.replace(replacement, target / "data" / "projects.json")
    _write_promoting_journal(target, migration_id)

    result = service.recover_on_startup()

    assert result["action"] == "preserved_unverified"
    assert result["reason"] == "no_verified_target_items"
    assert (target / "data" / "projects.json").read_bytes() == payload
    assert not stage.exists()


def test_promote_refuses_directory_file_conflict_without_overwrite(prod_home, tmp_path):
    """目标同名位置是用户目录时，切换失败且目录内容原样保留。"""
    migration_id = "promo-dir-conflict"
    target = tmp_path / "target-dir-conflict"
    target.mkdir()
    stage = target / (service.STAGE_PREFIX + migration_id)
    (stage / "data").mkdir(parents=True)
    payload = b'{"projects": []}'
    (stage / "data" / "projects.json").write_bytes(payload)
    manifest = _recovery_manifest(migration_id, {"data/projects.json": payload})
    (target / "data").mkdir()
    conflict = target / "data" / "projects.json"
    conflict.mkdir()
    (conflict / "user.txt").write_text("keep", encoding="utf-8")

    with pytest.raises(CleanroomException) as exc:
        service._promote(stage, target, manifest)

    assert exc.value.code == "SWITCH_FAILED"
    assert conflict.is_dir()
    assert (conflict / "user.txt").read_text(encoding="utf-8") == "keep"


def test_same_path_same_content_concurrent_file_survives_failed_switch(
    prod_home, tmp_path, monkeypatch
):
    """复审场景：用户先建同名同内容文件，迁移失败后恢复不得删除。"""
    _seed(prod_home["runtime_root"])
    source = prod_home["runtime_root"] / "data" / "projects.json"
    target = tmp_path / "target-same-content"
    original_promote = service._promote

    def promote_with_identical_user_file(stage, destination, manifest):
        user_data = destination / "data"
        user_data.mkdir(parents=True)
        (user_data / "projects.json").write_bytes(source.read_bytes())
        return original_promote(stage, destination, manifest)

    monkeypatch.setattr(service, "_promote", promote_with_identical_user_file)
    record = _start(target)
    finished = _wait_status(record["migration_id"])

    assert finished["status"] == "failed"
    assert finished["error_code"] == "SWITCH_FAILED"
    assert "保留" in finished["message"]
    assert (target / "data" / "projects.json").read_bytes() == source.read_bytes()
    assert not (target / "auth").exists()
    assert not (target / "manifest.json").exists()
    assert not list(target.glob(service.RECEIPT_PREFIX + "*.jsonl"))
    assert service.pointer_state()["revision"] == 1
    assert service.current_location() == prod_home["runtime_root"]
    assert source.is_file()
    assert get_write_window().state == STATE_OPEN


# ---------------------------------------------------------------------------
# 双层锁
# ---------------------------------------------------------------------------


def test_stale_lock_with_dead_pid_is_recovered(prod_home):
    root = prod_home["runtime_root"] / "data"
    lock_path = root / ".gw-data.lock"
    lock_path.write_text(
        json.dumps({"host": "some-host", "pid": 99999999, "pid_start_time": 1}),
        encoding="utf-8",
    )
    lock = storage.acquire_data_dir_lock(root)
    identity = storage.read_lock_identity(lock_path)
    assert identity["pid"] == os.getpid()
    lock.release()
    storage._HELD_DATA_LOCKS.clear()


def test_lock_unsupported_filesystem_maps_error(prod_home, monkeypatch):
    root = prod_home["runtime_root"] / "data"
    storage._HELD_DATA_LOCKS.clear()

    def unsupported(handle):
        raise OSError(errno.ENOLCK, "no locks")

    monkeypatch.setattr(storage, "_lock_handle", unsupported)
    with pytest.raises(storage.DataDirLockedError) as exc:
        storage.acquire_data_dir_lock(root)
    assert exc.value.code == "LOCK_UNSUPPORTED"


@pytest.mark.parametrize("preheld", [False, True])
def test_app_startup_relocks_recovered_data_root(prod_home, tmp_path, preheld):
    _seed(prod_home["runtime_root"])
    migration_id = f"lifespan-relock-{preheld}"
    target = tmp_path / f"target-lifespan-{preheld}"
    stage = target / (service.STAGE_PREFIX + migration_id)
    stage.mkdir(parents=True)
    original = b'{"projects": []}'
    corrupted = b'{"projects": [x}'
    assert len(original) == len(corrupted)
    files = {"data/projects.json": original}
    _write_recovery_files(target, files)
    manifest = _recovery_manifest(migration_id, files)
    service._atomic_write_json(target / "manifest.json", manifest)
    _write_promotion_receipt(target, migration_id, ["data/projects.json"])
    service._write_pointer(
        data_location=target,
        revision=2,
        previous_location=prod_home["runtime_root"],
        last_migration={"id": migration_id, "status": "complete"},
    )
    _write_promoting_journal(target, migration_id)
    (target / "data" / "projects.json").write_bytes(corrupted)

    storage._HELD_DATA_LOCKS.clear()
    initial_data_root = target / "data"
    held_target = (
        storage.acquire_data_dir_lock(initial_data_root) if preheld else None
    )

    from gw.api.app import create_app

    reset_write_window()
    try:
        with TestClient(create_app()):
            assert service.current_location() == prod_home["runtime_root"]
            current_data_root = prod_home["runtime_root"] / "data"
            assert storage.is_data_dir_lock_held(current_data_root) is True, (
                f"locks={list(storage._HELD_DATA_LOCKS)} current={current_data_root.resolve()} "
                f"target={initial_data_root.resolve()}"
            )
            script = (
                "import sys\n"
                f"sys.path.insert(0, r'{str(REPO_ROOT)}')\n"
                "from pathlib import Path\n"
                "from gw.core.storage import acquire_data_dir_lock, DataDirLockedError\n"
                "try:\n"
                "    acquire_data_dir_lock(Path(sys.argv[1]))\n"
                "except DataDirLockedError:\n"
                "    print('blocked')\n"
                "    sys.exit(0)\n"
                "else:\n"
                "    print('acquired')\n"
                "    sys.exit(2)\n"
            )
            probe = subprocess.run(  # noqa: S603  # 测试以参数列表调用本地隔离进程，不启用 shell
                [sys.executable, "-c", script, str(current_data_root)],
                cwd=str(REPO_ROOT),
                capture_output=True,
                text=True,
                timeout=10,
            )
            assert probe.returncode == 0, probe.stderr
            assert probe.stdout.strip() == "blocked"
        assert storage.is_data_dir_lock_held(current_data_root) is False
    finally:
        if held_target is not None:
            held_target.release()
        storage._HELD_DATA_LOCKS.clear()
        reset_write_window()


def test_app_startup_refuses_when_recovery_target_root_is_occupied(
    prod_home, tmp_path
):
    _seed(prod_home["runtime_root"])
    migration_id = "lifespan-old-root-occupied"
    target = tmp_path / "target-old-root-occupied"
    stage = target / (service.STAGE_PREFIX + migration_id)
    stage.mkdir(parents=True)
    original = b'{"projects": []}'
    corrupted = b'{"projects": [x}'
    assert len(original) == len(corrupted)
    files = {"data/projects.json": original}
    _write_recovery_files(target, files)
    manifest = _recovery_manifest(migration_id, files)
    service._atomic_write_json(target / "manifest.json", manifest)
    _write_promotion_receipt(target, migration_id, ["data/projects.json"])
    service._write_pointer(
        data_location=target,
        revision=2,
        previous_location=prod_home["runtime_root"],
        last_migration={"id": migration_id, "status": "complete"},
    )
    _write_promoting_journal(target, migration_id)
    (target / "data" / "projects.json").write_bytes(corrupted)

    old_data_root = prod_home["runtime_root"] / "data"
    script = (
        "import sys,time\n"
        f"sys.path.insert(0, r'{str(REPO_ROOT)}')\n"
        "from pathlib import Path\n"
        "from gw.core.storage import acquire_data_dir_lock\n"
        "lock = acquire_data_dir_lock(Path(sys.argv[1]))\n"
        "print('ready', flush=True)\n"
        "time.sleep(5)\n"
    )
    holder = subprocess.Popen(  # noqa: S603  # 测试以参数列表调用本地隔离进程，不启用 shell
        [sys.executable, "-c", script, str(old_data_root)],
        cwd=str(REPO_ROOT),
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
    )
    storage._HELD_DATA_LOCKS.clear()
    try:
        assert holder.stdout.readline().strip() == "ready"
        from gw.api.app import create_app

        reset_write_window()
        with (
            pytest.raises(storage.DataDirLockedError) as exc,
            TestClient(create_app()),
        ):
            pass
        assert exc.value.code == "LOCK_HELD"
        assert service.current_location() == prod_home["runtime_root"]
        assert storage.is_data_dir_lock_held(old_data_root) is False
        assert storage.is_data_dir_lock_held(target / "data") is False
    finally:
        holder.terminate()
        holder.wait(timeout=10)
        storage._HELD_DATA_LOCKS.clear()
        reset_write_window()


def test_local_account_reset_is_blocked_by_foreign_data_lock(prod_home):
    storage._HELD_DATA_LOCKS.clear()
    local_accounts.create_first_admin("admin", "OldPassw0rd")
    auth_db = resolve_runtime_paths().auth_db
    connection = sqlite3.connect(auth_db)
    hash_before = connection.execute(
        "SELECT password_hash FROM local_users WHERE username='admin'"
    ).fetchone()[0]
    connection.close()

    from gw.api.app import create_app

    reset_write_window()
    try:
        with TestClient(create_app()):
            window = get_write_window()
            window.begin_quiescing(reason="qin-627-cli-probe")
            script = (
                "import sys\n"
                f"sys.path.insert(0, r'{str(REPO_ROOT)}')\n"
                "from gw.core.errors import CleanroomException\n"
                "from gw.core.local_accounts import reset_password_local\n"
                "try:\n"
                "    reset_password_local('admin', 'NewPassw0rd')\n"
                "except CleanroomException as exc:\n"
                "    print(exc.code)\n"
                "    sys.exit(7)\n"
                "print('written')\n"
                "sys.exit(0)\n"
            )
            probe = subprocess.run(  # noqa: S603  # 测试以参数列表调用本地隔离进程，不启用 shell
                [sys.executable, "-c", script],
                cwd=str(REPO_ROOT),
                capture_output=True,
                text=True,
                timeout=15,
            )
            assert probe.returncode == 7, probe.stderr
            assert probe.stdout.strip() == "DATA_LOCATION_QUIESCING"
            cli_probe = subprocess.run(
                [sys.executable, "-m", "gw.core.local_accounts_cli", "reset-password"],
                cwd=str(REPO_ROOT),
                input="",
                capture_output=True,
                text=True,
                timeout=15,
            )
            assert cli_probe.returncode == 1, cli_probe.stderr
            assert "数据位置迁移" in cli_probe.stdout
        connection = sqlite3.connect(auth_db)
        hash_after = connection.execute(
            "SELECT password_hash FROM local_users WHERE username='admin'"
        ).fetchone()[0]
        connection.close()
        assert hash_after == hash_before
    finally:
        reset_write_window()
        storage._HELD_DATA_LOCKS.clear()


def test_foreign_data_lock_with_corrupt_identity_fails_closed(tmp_path):
    root = tmp_path / "lock-holder"
    root.mkdir()
    lock_path = root / ".gw-data.lock"
    script = (
        "import sys,time;"
        f"sys.path.insert(0, r'{str(REPO_ROOT)}');"
        "from pathlib import Path;"
        "from gw.core.storage import _acquire_lock_file;"
        "_lock = _acquire_lock_file(Path(sys.argv[1]), label='holder');"
        "print('ready', flush=True);"
        "time.sleep(8)"
    )
    process = subprocess.Popen(  # noqa: S603  # 测试以参数列表调用本地隔离进程，不启用 shell
        [sys.executable, "-c", script, str(lock_path)],
        cwd=str(REPO_ROOT),
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
    )
    try:
        assert process.stdout.readline().strip() == "ready"
        owner = Path(str(lock_path) + ".owner.json")
        owner.write_text("{broken", encoding="utf-8")
        with lock_path.open("r+", encoding="utf-8") as handle:
            handle.seek(0)
            handle.write("{broken" + " " * 48)
        assert storage.read_lock_identity(lock_path) is None
        assert storage.data_dir_lock_held_by_foreign_process(root) is True
    finally:
        process.terminate()
        try:
            process.wait(timeout=5)
        except subprocess.TimeoutExpired:  # pragma: no cover
            process.kill()


def test_owner_identity_claiming_current_pid_does_not_bypass_foreign_lock(tmp_path):
    root = tmp_path / "lock-holder"
    root.mkdir()
    lock_path = root / ".gw-data.lock"
    script = (
        "import sys,time;"
        f"sys.path.insert(0, r'{str(REPO_ROOT)}');"
        "from pathlib import Path;"
        "from gw.core.storage import _acquire_lock_file;"
        "_lock = _acquire_lock_file(Path(sys.argv[1]), label='holder');"
        "print('ready', flush=True);"
        "time.sleep(8)"
    )
    process = subprocess.Popen(  # noqa: S603  # 测试以参数列表调用本地隔离进程，不启用 shell
        [sys.executable, "-c", script, str(lock_path)],
        cwd=str(REPO_ROOT),
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
    )
    try:
        assert process.stdout.readline().strip() == "ready"
        owner = Path(str(lock_path) + ".owner.json")
        owner.write_text(
            json.dumps(
                {
                    "host": storage._host_name(),
                    "pid": os.getpid(),
                    "pid_start_time": None,
                    "boot_id": "",
                    "started_at": "forged",
                    "app_version": "0.1.0",
                }
            ),
            encoding="utf-8",
        )
        assert storage.read_lock_identity(lock_path)["pid"] == os.getpid()
        assert storage.data_dir_lock_held_by_foreign_process(root) is True
    finally:
        process.terminate()
        try:
            process.wait(timeout=5)
        except subprocess.TimeoutExpired:  # pragma: no cover
            process.kill()


def test_local_account_reset_rejects_foreign_lock_with_owner_claiming_current_pid(
    prod_home,
):
    storage._HELD_DATA_LOCKS.clear()
    local_accounts.create_first_admin("admin", "OldPassw0rd")
    auth_db = resolve_runtime_paths().auth_db
    connection = sqlite3.connect(auth_db)
    hash_before = connection.execute(
        "SELECT password_hash FROM local_users WHERE username='admin'"
    ).fetchone()[0]
    connection.close()

    root = resolve_runtime_paths().data_root
    lock_path = root / ".gw-data.lock"
    holder_script = (
        "import sys,time;"
        f"sys.path.insert(0, r'{str(REPO_ROOT)}');"
        "from pathlib import Path;"
        "from gw.core.storage import _acquire_lock_file;"
        "_lock = _acquire_lock_file(Path(sys.argv[1]), label='holder');"
        "print('ready', flush=True);"
        "time.sleep(8)"
    )
    holder = subprocess.Popen(  # noqa: S603  # 测试以参数列表调用本地隔离进程，不启用 shell
        [sys.executable, "-c", holder_script, str(lock_path)],
        cwd=str(REPO_ROOT),
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
    )
    try:
        assert holder.stdout.readline().strip() == "ready"
        script = (
            "import json, os, sys\n"
            f"sys.path.insert(0, r'{str(REPO_ROOT)}')\n"
            "from pathlib import Path\n"
            "from gw.core.storage import _host_name\n"
            "from gw.core.errors import CleanroomException\n"
            "from gw.core.local_accounts import reset_password_local\n"
            "owner = Path(sys.argv[1] + '.owner.json')\n"
            "owner.write_text(json.dumps({'host': _host_name(), 'pid': os.getpid(), "
            "'pid_start_time': None, 'started_at': 'forged'}), encoding='utf-8')\n"
            "try:\n"
            "    reset_password_local('admin', 'NewPassw0rd')\n"
            "except CleanroomException as exc:\n"
            "    print(exc.code)\n"
            "    sys.exit(7)\n"
            "print('written')\n"
            "sys.exit(0)\n"
        )
        probe = subprocess.run(  # noqa: S603  # 测试以参数列表调用本地隔离进程，不启用 shell
            [sys.executable, "-c", script, str(lock_path)],
            cwd=str(REPO_ROOT),
            capture_output=True,
            text=True,
            timeout=15,
        )
        assert probe.returncode == 7, probe.stderr
        assert probe.stdout.strip() == "DATA_LOCATION_QUIESCING"
    finally:
        holder.terminate()
        try:
            holder.wait(timeout=5)
        except subprocess.TimeoutExpired:  # pragma: no cover
            holder.kill()

    connection = sqlite3.connect(auth_db)
    hash_after = connection.execute(
        "SELECT password_hash FROM local_users WHERE username='admin'"
    ).fetchone()[0]
    connection.close()
    assert hash_after == hash_before


def test_local_account_write_transaction_holds_data_lock(prod_home):
    storage._HELD_DATA_LOCKS.clear()
    local_accounts.create_first_admin("admin", "OldPassw0rd")
    auth_db = resolve_runtime_paths().auth_db
    connection = sqlite3.connect(auth_db)
    hash_before = connection.execute(
        "SELECT password_hash FROM local_users WHERE username='admin'"
    ).fetchone()[0]
    connection.close()
    root = resolve_runtime_paths().data_root

    script = (
        "import sys\n"
        f"sys.path.insert(0, r'{str(REPO_ROOT)}')\n"
        "import gw.core.storage as storage\n"
        "import gw.core.write_window as write_window\n"
        "from gw.core.local_accounts import reset_password_local\n"
        "original = write_window.open_sqlite\n"
        "def delayed_open(path, **kwargs):\n"
        "    print('before_open', flush=True)\n"
        "    sys.stdin.readline()\n"
        "    return original(path, **kwargs)\n"
        "write_window.open_sqlite = delayed_open\n"
        "reset_password_local('admin', 'NewPassw0rd')\n"
        "print('RESET_SUCCEEDED', flush=True)\n"
    )
    process = subprocess.Popen(  # noqa: S603  # 测试以参数列表调用本地隔离进程，不启用 shell
        [sys.executable, "-c", script, str(root)],
        cwd=str(REPO_ROOT),
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
    )
    try:
        assert process.stdout.readline().strip() == "before_open"
        # 账户进程在 open_sqlite() 窗口仍持有数据锁，外部进程不能抢锁。
        with pytest.raises(storage.DataDirLockedError) as exc:
            storage.acquire_data_dir_lock(root)
        assert exc.value.code == "LOCK_HELD"
        process.stdin.write("go\n")
        process.stdin.flush()
        stdout, stderr = process.communicate(timeout=15)
        assert process.returncode == 0, stderr
        assert "RESET_SUCCEEDED" in stdout
    finally:
        if process.poll() is None:
            process.terminate()
            process.wait(timeout=5)

    connection = sqlite3.connect(auth_db)
    hash_after = connection.execute(
        "SELECT password_hash FROM local_users WHERE username='admin'"
    ).fetchone()[0]
    connection.close()
    assert hash_after != hash_before

    # 反方向：外部先持锁时，账户写入必须在取得锁阶段被拒绝，哈希不变。
    storage.acquire_data_dir_lock(root)
    rejected_script = (
        "import sys\n"
        f"sys.path.insert(0, r'{str(REPO_ROOT)}')\n"
        "from gw.core.errors import CleanroomException\n"
        "from gw.core.local_accounts import reset_password_local\n"
        "try:\n"
        "    reset_password_local('admin', 'ThirdPassw0rd')\n"
        "except CleanroomException as exc:\n"
        "    print(exc.code)\n"
        "    sys.exit(7)\n"
        "print('written')\n"
        "sys.exit(0)\n"
    )
    try:
        probe = subprocess.run(  # noqa: S603  # 测试以参数列表调用本地隔离进程，不启用 shell
            [sys.executable, "-c", rejected_script],
            cwd=str(REPO_ROOT),
            capture_output=True,
            text=True,
            timeout=15,
        )
    finally:
        storage.release_data_dir_lock(root)
    assert probe.returncode == 7, probe.stderr
    assert probe.stdout.strip() == "DATA_LOCATION_QUIESCING"
    connection = sqlite3.connect(auth_db)
    hash_rejected = connection.execute(
        "SELECT password_hash FROM local_users WHERE username='admin'"
    ).fetchone()[0]
    connection.close()
    assert hash_rejected == hash_after


def test_local_account_reset_fails_closed_when_lock_identity_is_corrupt(prod_home):
    storage._HELD_DATA_LOCKS.clear()
    local_accounts.create_first_admin("admin", "OldPassw0rd")
    auth_db = resolve_runtime_paths().auth_db
    connection = sqlite3.connect(auth_db)
    hash_before = connection.execute(
        "SELECT password_hash FROM local_users WHERE username='admin'"
    ).fetchone()[0]
    connection.close()

    from gw.api.app import create_app

    reset_write_window()
    try:
        with TestClient(create_app()):
            root = resolve_runtime_paths().data_root
            lock_path = root / ".gw-data.lock"
            owner = Path(str(lock_path) + ".owner.json")
            assert owner.exists()
            owner.write_text("{broken", encoding="utf-8")
            with lock_path.open("r+", encoding="utf-8") as handle:
                handle.seek(0)
                handle.write("{broken" + " " * 48)
            assert storage.read_lock_identity(lock_path) is None

            script = (
                "import sys\n"
                f"sys.path.insert(0, r'{str(REPO_ROOT)}')\n"
                "from gw.core.errors import CleanroomException\n"
                "from gw.core.local_accounts import reset_password_local\n"
                "try:\n"
                "    reset_password_local('admin', 'NewPassw0rd')\n"
                "except CleanroomException as exc:\n"
                "    print(exc.code)\n"
                "    sys.exit(7)\n"
                "print('written')\n"
                "sys.exit(0)\n"
            )
            probe = subprocess.run(  # noqa: S603  # 测试以参数列表调用本地隔离进程，不启用 shell
                [sys.executable, "-c", script],
                cwd=str(REPO_ROOT),
                capture_output=True,
                text=True,
                timeout=15,
            )
            assert probe.returncode == 7, probe.stderr
            assert probe.stdout.strip() == "DATA_LOCATION_QUIESCING"
        connection = sqlite3.connect(auth_db)
        hash_after = connection.execute(
            "SELECT password_hash FROM local_users WHERE username='admin'"
        ).fetchone()[0]
        connection.close()
        assert hash_after == hash_before
    finally:
        reset_write_window()
        storage._HELD_DATA_LOCKS.clear()


def test_live_holder_is_not_taken_over(prod_home, tmp_path):
    root = tmp_path / "lock-holder"
    root.mkdir()
    lock_path = root / ".gw-data.lock"
    script = (
        "import sys,time;"
        f"sys.path.insert(0, r'{str(REPO_ROOT)}');"
        "from pathlib import Path;"
        "from gw.core.storage import _acquire_lock_file;"
        "_lock = _acquire_lock_file(Path(sys.argv[1]), label='holder');"
        "print('ready', flush=True);"
        "time.sleep(8)"
    )
    process = subprocess.Popen(  # noqa: S603  # 测试以参数列表调用本地隔离进程，不启用 shell
        [sys.executable, "-c", script, str(lock_path)],
        cwd=str(REPO_ROOT),
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
    )
    try:
        assert process.stdout.readline().strip() == "ready"
        storage._HELD_DATA_LOCKS.clear()
        with pytest.raises(storage.DataDirLockedError) as exc:
            storage.acquire_data_dir_lock(root)
        assert exc.value.code == "LOCK_HELD"
        # 失败不得删除或改写对方的锁文件。
        assert storage.read_lock_identity(lock_path)["pid"] == process.pid
    finally:
        process.terminate()
        try:
            process.wait(timeout=5)
        except subprocess.TimeoutExpired:  # pragma: no cover
            process.kill()
ADMIN = {"X-User-Role": "admin", "Authorization": "Bearer cleanroom-test"}


@pytest.fixture()
def api_client(tmp_path, monkeypatch):
    from gw.api.app import create_app
    from gw.core.runtime_paths import resolve_runtime_paths

    reset_write_window()
    runtime_root = resolve_runtime_paths().runtime_root
    for name in ("runtime-root.json", "data-location-journal.json"):
        (runtime_root / name).unlink(missing_ok=True)
    with TestClient(create_app()) as client:
        yield client
    reset_write_window()


def test_data_location_api_reports_four_categories(api_client):
    response = api_client.get("/api/data-location", headers=ADMIN)
    assert response.status_code == 200, response.text
    payload = response.json()
    assert payload["pointer"]["revision"] == 1
    assert payload["keep_user_data"] is True
    assert [item["key"] for item in payload["categories"]] == [
        "user_data",
        "cache",
        "models",
        "asset_originals",
    ]
    assert payload["categories"][2]["default_migrated"] is False
    assert payload["write_window"]["state"] == STATE_OPEN


def test_data_location_api_check_does_not_write_pointer(api_client, tmp_path):
    target = tmp_path / "api-target"
    response = api_client.post(
        "/api/data-location/check", headers=ADMIN, json={"target": str(target)}
    )
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["models_default_skip"] is True
    assert body["writable"] is True
    # 预检不是迁移：指针版本保持不变，也不创建目标目录。
    assert api_client.get("/api/data-location", headers=ADMIN).json()["pointer"]["revision"] == 1
    assert not target.exists()


def test_upgrade_preserves_existing_pointer_and_legacy_data(prod_home, tmp_path):
    """QIN-638 回归：已有指针或旧生产数据时，引导发现与升级初始化不得静默覆盖。"""
    legacy_root = prod_home["runtime_root"]
    localappdata = legacy_root.parent
    (legacy_root / "data").mkdir(parents=True, exist_ok=True)
    (legacy_root / "data" / "projects.json").write_text('{"projects": []}', encoding="utf-8")
    snapshot = service.inspect_existing_data_location(localappdata=localappdata)
    assert snapshot["has_existing"] is True
    assert snapshot["legacy_data_present"] is True
    assert Path(snapshot["effective_data_location"]) == legacy_root.resolve(strict=False)

    new_target = tmp_path / "Gods Workbench data"
    with pytest.raises(CleanroomException) as exc:
        service.installer_init_data_location(
            str(new_target),
            localappdata=localappdata,
        )
    assert exc.value.code == "EXISTING_DATA_PRESERVED"
    assert not (legacy_root / "runtime-root.json").exists()
