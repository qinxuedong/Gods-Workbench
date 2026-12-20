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

"""QIN-730：SQLite 写连接缓存线程归属校验与富化批重试契约。"""

from __future__ import annotations

import copy
import json
import sqlite3
import threading
from contextlib import contextmanager
from pathlib import Path
from typing import Any

import pytest

from gw.asset_registry import index_jobs as jobs
from gw.asset_registry import repository as repo
from gw.asset_registry import store as registry_store
from gw.core import storage
from gw.core import write_window
from gw.core.errors import CleanroomException


_OPEN_SCANNERS: list[Any] = []


@pytest.fixture(autouse=True)
def registry_runtime(tmp_path, monkeypatch):
    admitted = tmp_path / "admitted"
    admitted.mkdir()
    (admitted / "seed.txt").write_text("allowed", encoding="utf-8")
    data_dir = tmp_path / "gw-data"
    data_dir.mkdir()
    monkeypatch.setenv("GW_AUTH_MODE", "local")
    monkeypatch.setenv("GW_DATA_DIR", str(data_dir))
    monkeypatch.setenv("GW_ALLOWED_ROOTS", str(admitted))
    monkeypatch.delenv("GW_INDEX_ENRICH_CONCURRENCY", raising=False)
    repo._REGISTRY_SNAPSHOT_CACHE = None
    repo._SNAPSHOT_PATHS_CACHE = None
    repo._REMOVED_ROOTS_CACHE = None
    write_window.reset_write_window()
    if jobs._default:
        jobs._default.shutdown()
    jobs._default = None
    yield {"data_dir": data_dir, "admitted": admitted}
    for scanner in _OPEN_SCANNERS:
        scanner._close_enrich_search_engine()
    _OPEN_SCANNERS.clear()
    registry_store.close_cached_writers()
    write_window.reset_write_window()
    repo._REGISTRY_SNAPSHOT_CACHE = None
    repo._SNAPSHOT_PATHS_CACHE = None
    repo._REMOVED_ROOTS_CACHE = None
    if jobs._default:
        jobs._default.shutdown()
    jobs._default = None


def _json_path(runtime: dict[str, Path]) -> Path:
    return runtime["data_dir"] / "asset_registry.json"


def _db_path(runtime: dict[str, Path]) -> Path:
    return registry_store.db_path_for_registry(_json_path(runtime))


def _asset(asset_id: str, *, root_id: str = "root_a", **extra: Any) -> dict[str, Any]:
    rel = f"clips/{asset_id}.mp4"
    size = int(extra.pop("size_bytes", 100))
    version = extra.pop(
        "scan_version",
        {"size_bytes": size, "mtime_ns": 1_000_000 + size, "ino": 1, "dev": 1},
    )
    record: dict[str, Any] = {
        "asset_id": asset_id,
        "root_id": root_id,
        "storage_root_id": root_id,
        "canonical_relpath": rel,
        "display_path": rel,
        "name": rel.rsplit("/", 1)[-1],
        "kind": "indexed",
        "size_bytes": size,
        "modified_at": "2026-01-01T00:00:00Z",
        "scan_version": version,
        "metadata": {},
        "tags": [],
    }
    record.update(extra)
    return record


def _legacy_payload(runtime: dict[str, Path], assets: dict[str, dict], **extra: Any):
    raw = repo._blank()
    raw["revision"] = int(extra.pop("revision", 7))
    raw["assets"] = assets
    raw.update(extra)
    return raw


def _seed_legacy(runtime: dict[str, Path], raw: dict[str, Any]) -> Path:
    path = _json_path(runtime)
    storage.save(repo.NS_REGISTRY, raw)
    repo._REGISTRY_SNAPSHOT_CACHE = None
    return path


def _seed_sqlite(runtime: dict[str, Path]) -> Path:
    """写入旧 JSON 并触发首次迁移，返回已激活的 SQLite 库路径。"""
    raw = _legacy_payload(
        runtime, {"ast_0001": _asset("ast_0001")}, revision=4
    )
    _seed_legacy(runtime, raw)
    repo.state().mutate(lambda state: state.setdefault("outbox", {}))
    db_path = _db_path(runtime)
    assert registry_store.db_is_active(db_path)
    return db_path


def _scanner(runtime: dict[str, Path], monkeypatch: pytest.MonkeyPatch):
    scanner = object.__new__(jobs.IndexJobs)
    scanner.condition = threading.Condition(threading.RLock())
    scanner.closed = False
    scanner._enrich_search_engine_lock = threading.Lock()
    scanner._enrich_search_engine = None
    scanner._enrich_search_engine_key = None
    scanner.root = runtime["data_dir"]
    scanner._check = lambda job, refresh_roots=False: None
    monkeypatch.setattr(
        scanner,
        "_reverify_workspace_context",
        lambda job: {
            "workspace_mode": "local",
            "result_root": str(runtime["data_dir"]),
            "workspace_id": "workspace_local",
        },
        raising=False,
    )
    _OPEN_SCANNERS.append(scanner)
    return scanner


def _job() -> dict[str, Any]:
    return {
        "job_id": "job_qin730",
        "attempt": 1,
        "_request": {
            "kind": "reindex",
            "roots": [],
            "scopes": [],
            "hash_files": False,
            "legacy_identity_scan_complete": False,
        },
    }


def _enrich_item(record: dict, **updates: Any) -> dict:
    item = {
        "asset_id": record["asset_id"],
        "root_id": record["root_id"],
        "storage_root_id": record["storage_root_id"],
        "canonical_relpath": record["canonical_relpath"],
        "display_path": record["display_path"],
        "name": record["name"],
        "size_bytes": record["size_bytes"],
        "scan_version": copy.deepcopy(record["scan_version"]),
    }
    item.update(updates)
    return item


def _flush(scanner, job: dict[str, Any], items: list[dict]) -> dict:
    return scanner._commit_items(
        job, items, None, {"receipt_mode": "skip", "update_only": True}
    )


def _read_asset_row(db_path: Path, asset_id: str) -> dict[str, Any] | None:
    conn = sqlite3.connect(str(db_path))
    try:
        row = conn.execute(
            "SELECT payload FROM registry_assets WHERE asset_id=?", (asset_id,)
        ).fetchone()
    finally:
        conn.close()
    return json.loads(row[0]) if row else None


def _run_in_thread(fn) -> list[BaseException]:
    errors: list[BaseException] = []
    finished: list[bool] = []

    def target() -> None:
        try:
            fn()
        except BaseException as exc:  # pragma: no cover - 失败路径用于断言
            errors.append(exc)
        finally:
            finished.append(True)

    thread = threading.Thread(target=target)
    thread.start()
    thread.join()
    assert finished == [True]
    return errors


# ---------------------------------------------------------------------------
# AC1 / AC3：缓存写连接线程归属、跨线程重建与句柄释放
# ---------------------------------------------------------------------------


def test_cross_thread_batch_transactions_rebuild_writer_without_none(
    registry_runtime: dict[str, Path],
) -> None:
    """跨线程连续事务必须重建写连接，不得因 ProgrammingError 静默拿到 tx=None。"""
    db_path = _seed_sqlite(registry_runtime)
    key = registry_store._writer_cache_key(db_path)
    state_obj = repo.state()
    main_tid = threading.get_ident()

    with state_obj.asset_batch_transaction() as tx:
        assert tx is not None
        tx.set_section("probe_main", {"round": 0})
    entry = registry_store._WRITER_CACHE.get(key)
    assert entry is not None
    owner_tid, first_conn = entry
    assert owner_tid == main_tid

    worker_errors: list[str] = []
    worker_ok: list[bool] = []

    def worker() -> None:
        try:
            for round_index in range(3):
                with state_obj.asset_batch_transaction() as tx:
                    worker_ok.append(tx is not None)
                    if tx is None:
                        return
                    tx.set_section(
                        f"probe_worker_{round_index}", {"round": round_index}
                    )
                cached = registry_store._WRITER_CACHE.get(key)
                if cached is None or cached[0] != threading.get_ident():
                    worker_errors.append(f"owner mismatch: {cached!r}")
                    return
        except BaseException as exc:  # pragma: no cover - 失败路径用于断言
            worker_errors.append(repr(exc))

    for round_index in range(3):
        thread = threading.Thread(target=worker)
        thread.start()
        thread.join()
        assert worker_errors == []
        assert worker_ok and all(worker_ok)
        with state_obj.asset_batch_transaction() as tx:
            assert tx is not None
            tx.set_section(f"probe_main_{round_index}", {"round": round_index})

    # 跨线程取用时旧连接必须被安全关闭，而非继续持有文件句柄。
    with pytest.raises(sqlite3.ProgrammingError):
        first_conn.execute("SELECT 1")

    with state_obj.asset_batch_transaction() as tx:
        assert tx is not None
        assert tx.get_section("probe_worker_0") == {"round": 0}
        assert tx.get_section("probe_main_2") == {"round": 2}
    entry = registry_store._WRITER_CACHE.get(key)
    assert entry is not None and entry[0] == main_tid


def test_cross_thread_evict_and_close_release_database_handles(
    registry_runtime: dict[str, Path],
) -> None:
    """跨线程 evict/close 必须真正关闭空闲写连接并释放 Windows 文件句柄。"""
    db_path = _seed_sqlite(registry_runtime)
    key = registry_store._writer_cache_key(db_path)
    state_obj = repo.state()

    with state_obj.asset_batch_transaction() as tx:
        assert tx is not None
        tx.set_section("probe_evict", {"ok": True})
    entry = registry_store._WRITER_CACHE.get(key)
    assert entry is not None
    conn_a = entry[1]

    errors = _run_in_thread(lambda: registry_store.evict_cached_writer(db_path))
    assert errors == []
    assert key not in registry_store._WRITER_CACHE
    with pytest.raises(sqlite3.ProgrammingError):
        conn_a.execute("SELECT 1")

    with state_obj.asset_batch_transaction() as tx:
        assert tx is not None
        tx.set_section("probe_close", {"ok": True})
    entry = registry_store._WRITER_CACHE.get(key)
    assert entry is not None
    conn_b = entry[1]

    errors = _run_in_thread(registry_store.close_cached_writers)
    assert errors == []
    assert key not in registry_store._WRITER_CACHE
    with pytest.raises(sqlite3.ProgrammingError):
        conn_b.execute("SELECT 1")

    for suffix in ("", "-wal", "-shm"):
        candidate = Path(str(db_path) + suffix)
        candidate.unlink(missing_ok=True)
        assert not candidate.exists()


def test_read_conn_meta_propagates_programming_error_across_threads(
    registry_runtime: dict[str, Path],
) -> None:
    """线程误用属编程错误，不得被静默吞成 meta=None / tx=None。"""
    db_path = _seed_sqlite(registry_runtime)
    conn = registry_store._connect(db_path)
    captured: list[BaseException] = []

    def worker() -> None:
        try:
            registry_store._read_conn_meta(conn)
        except BaseException as exc:  # pragma: no cover - 断言目标
            captured.append(exc)

    thread = threading.Thread(target=worker)
    thread.start()
    thread.join()
    conn.close()

    assert len(captured) == 1
    assert isinstance(captured[0], sqlite3.ProgrammingError)


# ---------------------------------------------------------------------------
# AC2：富化批与扫描批对称的有限重试与 503 明确失败语义
# ---------------------------------------------------------------------------


def _video_record() -> dict[str, Any]:
    return _asset("ast_0001", root_id="root_a", metadata={})


def _seed_enrich_runtime(runtime: dict[str, Path]) -> Path:
    record = _video_record()
    raw = _legacy_payload(runtime, {"ast_0001": record}, revision=4)
    _seed_legacy(runtime, raw)
    repo.state().mutate(lambda state: state.setdefault("outbox", {}))
    db_path = _db_path(runtime)
    assert registry_store.db_is_active(db_path)
    return db_path


def _enriched_files() -> list[dict]:
    record = _video_record()
    return [
        _enrich_item(
            record,
            sha256="a" * 64,
            hash_mode="full",
            metadata={"video_metadata": {"width": 1280, "height": 720}},
        )
    ]


def test_enrich_batch_retries_once_then_succeeds_with_incremental_write(
    registry_runtime: dict[str, Path], monkeypatch: pytest.MonkeyPatch
) -> None:
    """首次 tx=None 时清缓存重试一次，第二次走行级增量提交成功。"""
    db_path = _seed_enrich_runtime(registry_runtime)
    scanner = _scanner(registry_runtime, monkeypatch)
    original_abt = registry_store.RegistryState.asset_batch_transaction
    attempts: list[int] = []

    @contextmanager
    def flaky(self):
        attempts.append(1)
        if len(attempts) == 1:
            yield None
            return
        with original_abt(self) as tx:
            yield tx

    monkeypatch.setattr(
        registry_store.RegistryState, "asset_batch_transaction", flaky
    )
    close_calls: list[bool] = []
    original_close = registry_store.close_cached_writers

    def counting_close() -> None:
        close_calls.append(True)
        original_close()

    monkeypatch.setattr(registry_store, "close_cached_writers", counting_close)

    result = _flush(scanner, _job(), _enriched_files())
    assert len(attempts) == 2
    assert len(close_calls) == 1
    assert result["updated"] == 1
    merged = _read_asset_row(db_path, "ast_0001")
    assert merged is not None and merged["sha256"] == "a" * 64


def test_enrich_batch_raises_503_when_writer_persistently_unavailable(
    registry_runtime: dict[str, Path], monkeypatch: pytest.MonkeyPatch
) -> None:
    """SQLite 已激活且连续两次不可用时抛 503，不得静默退化全量写路径。"""
    db_path = _seed_enrich_runtime(registry_runtime)
    scanner = _scanner(registry_runtime, monkeypatch)
    attempts: list[int] = []

    @contextmanager
    def always_none(self):
        attempts.append(1)
        yield None

    monkeypatch.setattr(
        registry_store.RegistryState, "asset_batch_transaction", always_none
    )
    close_calls: list[bool] = []
    original_close = registry_store.close_cached_writers

    def counting_close() -> None:
        close_calls.append(True)
        original_close()

    monkeypatch.setattr(registry_store, "close_cached_writers", counting_close)

    with pytest.raises(CleanroomException) as excinfo:
        _flush(scanner, _job(), _enriched_files())
    assert excinfo.value.status_code == 503
    assert excinfo.value.code == "INDEX_REGISTRY_BUSY"
    assert len(attempts) == 2
    assert len(close_calls) == 1
    # 未退化到全量提交：资产行未被写入富化字段。
    merged = _read_asset_row(db_path, "ast_0001")
    assert merged is not None and "sha256" not in merged


def test_enrich_batch_incremental_returns_none_when_sqlite_inactive(
    registry_runtime: dict[str, Path], monkeypatch: pytest.MonkeyPatch
) -> None:
    """旧 JSON 模式（SQLite 未激活）保持返回 None，供调用方走既有回退。"""
    record = _video_record()
    raw = _legacy_payload(registry_runtime, {"ast_0001": record}, revision=4)
    _seed_legacy(registry_runtime, raw)
    db_path = _db_path(registry_runtime)
    assert not db_path.exists()
    scanner = _scanner(registry_runtime, monkeypatch)

    result = scanner._commit_enrich_batch_incremental(
        _job(),
        _enriched_files(),
        set(),
        {},
        {},
        state_obj=repo.state(),
        vector_active=False,
        data_root=registry_runtime["data_dir"],
    )
    assert result is None
