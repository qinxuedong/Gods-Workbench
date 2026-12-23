# -*- coding: utf-8 -*-
# Copyright 2026 qinxuedong (Gods-Workbench Authors)
# SPDX-License-Identifier: FSL-1.1-Apache-2.0
"""QIN-775 根快照缓存契约测试。

覆盖：
- AC1/AC2：资产内容写入不再击穿根配置缓存；N 次 checkpoint 只构建一次快照；
- AC3：根相关 section 写入自动推进 ``roots_revision``，下一次 checkpoint 必须感知；
- AC4：快照构建不持全局 ``condition`` 锁，失败路径不遗留 single-flight 登记；
- single-flight：并发 checkpoint 只构建一次；构建期间键变化时只重建一次。
"""

from __future__ import annotations

import json
import sqlite3
import threading
import time
from pathlib import Path

import pytest

from gw.asset_registry import index_jobs as jobs
from gw.asset_registry import repository as repo
from gw.asset_registry import store as registry_store


@pytest.fixture()
def runtime(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> dict[str, Path]:
    data_dir = tmp_path / "gw-data"
    data_dir.mkdir()
    roots_dir = tmp_path / "roots"
    roots_dir.mkdir()
    monkeypatch.setenv("GW_DATA_DIR", str(data_dir))
    monkeypatch.setenv("GW_ALLOWED_ROOTS", str(roots_dir))
    monkeypatch.setattr(jobs, "_admission", lambda actor: None)
    repo._REGISTRY_SNAPSHOT_CACHE = None
    repo._SNAPSHOT_PATHS_CACHE = None
    repo._REMOVED_ROOTS_CACHE = None
    registry_store.close_cached_writers()
    yield {"data_dir": data_dir, "roots_dir": roots_dir}
    registry_store.close_cached_writers()
    repo._REGISTRY_SNAPSHOT_CACHE = None
    repo._SNAPSHOT_PATHS_CACHE = None
    repo._REMOVED_ROOTS_CACHE = None


def _db_path(runtime: dict[str, Path]) -> Path:
    return registry_store.db_path_for_registry(
        runtime["data_dir"] / "asset_registry.json"
    )


def _activate_db(runtime: dict[str, Path]) -> Path:
    db_path = _db_path(runtime)
    registry_store.replace_full(
        db_path, {"assets": {}, "revision": 1}, legacy_signature=None
    )
    return db_path


def _scanner(runtime: dict[str, Path], monkeypatch: pytest.MonkeyPatch):
    scanner = object.__new__(jobs.IndexJobs)
    scanner.root = runtime["data_dir"]
    scanner.closed = False
    scanner.condition = threading.Condition(threading.RLock())
    scanner._runtime_path_configuration = jobs._runtime_path_configuration()
    scanner._root_snapshot_cache = {}
    scanner._root_snapshot_inflight = {}
    scanner._sqlite_seq_cache_lock = threading.Lock()
    scanner._sqlite_seq_cache = {}
    repo._REGISTRY_SNAPSHOT_CACHE = None
    return scanner


def _job() -> dict:
    return {
        "job_id": "job_qin775",
        "attempt": 1,
        "_actor": {"mode": "local"},
        "_request": {"kind": "reindex", "roots": [], "scopes": []},
        "_fingerprint": jobs._root_configuration_fingerprint({}),
    }


def _stub_roots(monkeypatch: pytest.MonkeyPatch, calls: list[float], delay: float = 0.0):
    def _roots_stub():
        calls.append(time.monotonic())
        if delay:
            time.sleep(delay)
        return {}, {}

    monkeypatch.setattr(jobs, "_roots", _roots_stub)


def test_repeated_checkpoints_build_root_snapshot_once(
    runtime: dict[str, Path], monkeypatch: pytest.MonkeyPatch
) -> None:
    """AC2：连续 1,000 次 checkpoint 只构建 1 次根快照，且不再整库读快照。"""
    _activate_db(runtime)
    calls: list[float] = []
    _stub_roots(monkeypatch, calls)
    full_reads: list[int] = []
    real_snapshot = repo.readonly_registry_snapshot
    monkeypatch.setattr(
        repo,
        "readonly_registry_snapshot",
        lambda: full_reads.append(1) or real_snapshot(),
    )
    scanner = _scanner(runtime, monkeypatch)
    job = _job()
    for _ in range(1000):
        scanner._check(job)
    assert len(calls) == 1, f"根快照应只构建一次，实际 {len(calls)} 次"
    assert full_reads == [], "根快照构建不应读取整库快照"


def test_content_write_keeps_root_snapshot_key_stable(
    runtime: dict[str, Path], monkeypatch: pytest.MonkeyPatch
) -> None:
    """AC1：模拟 enrich flush 推进 change_seq（资产内容写入）不得改变根快照键。"""
    db_path = _activate_db(runtime)
    _stub_roots(monkeypatch, [])
    scanner = _scanner(runtime, monkeypatch)
    key_before = scanner._root_snapshot_key()
    revision_before = registry_store.read_roots_revision(db_path)

    # 模拟 enrich flush：只推进整库内容序列，不动任何根 section。
    conn = sqlite3.connect(str(db_path))
    try:
        conn.execute("BEGIN IMMEDIATE")
        tx = registry_store.RegistryTransaction(conn)
        tx.bump_change_seq()
        conn.execute("COMMIT")
    finally:
        conn.close()

    assert registry_store.read_change_seq(db_path) != 1
    assert registry_store.read_roots_revision(db_path) == revision_before
    assert scanner._root_snapshot_key() == key_before, (
        "资产内容写入不得使根快照缓存键失效"
    )


def test_root_section_write_bumps_revision_and_invalidates_key(
    runtime: dict[str, Path], monkeypatch: pytest.MonkeyPatch
) -> None:
    """AC3：根相关 section 写入由 store 底层自动 bump，缓存键必须变化。"""
    db_path = _activate_db(runtime)
    calls: list[float] = []
    _stub_roots(monkeypatch, calls)
    scanner = _scanner(runtime, monkeypatch)

    scanner._check(_job())
    key_before = scanner._root_snapshot_key()
    revision_before = registry_store.read_roots_revision(db_path)

    conn = sqlite3.connect(str(db_path))
    try:
        conn.execute("BEGIN IMMEDIATE")
        tx = registry_store.RegistryTransaction(conn)
        tx.set_section(
            "purging_roots",
            {"root_gone": {"target_ids": ["root_gone_child"], "target_paths": []}},
        )
        registry_store.commit_registry_transaction(conn)
    finally:
        conn.close()

    assert registry_store.read_roots_revision(db_path) == revision_before + 1
    assert scanner._root_snapshot_key() != key_before
    scanner._check(_job())
    assert len(calls) == 2, "根配置变更后必须重算根快照"


def test_lightweight_root_sections_skip_whole_registry(
    runtime: dict[str, Path], monkeypatch: pytest.MonkeyPatch
) -> None:
    """AC1：SQLite 激活时读根配置只走轻量 section 读取，不冻结全量资产快照。"""
    db_path = _activate_db(runtime)
    conn = sqlite3.connect(str(db_path))
    try:
        conn.execute("BEGIN IMMEDIATE")
        tx = registry_store.RegistryTransaction(conn)
        tx.set_section("purging_roots", {"root_gone": {"target_ids": ["kid"]}})
        registry_store.commit_registry_transaction(conn)
    finally:
        conn.close()

    full_reads: list[int] = []
    real_snapshot = repo.readonly_registry_snapshot
    monkeypatch.setattr(
        repo,
        "readonly_registry_snapshot",
        lambda: full_reads.append(1) or real_snapshot(),
    )
    removed = repo._removed_root_ids()
    assert {"root_gone", "kid"} <= removed
    assert full_reads == [], "SQLite 激活时不应回退到整库只读快照"


def test_snapshot_build_runs_outside_global_lock(
    runtime: dict[str, Path], monkeypatch: pytest.MonkeyPatch
) -> None:
    """AC4：构建根快照期间其他线程能立即取得全局 condition 锁。"""
    _activate_db(runtime)
    scanner = _scanner(runtime, monkeypatch)
    lock_wait: list[float] = []

    def _slow_roots():
        started = time.monotonic()
        with scanner.condition:
            lock_wait.append(time.monotonic() - started)
        time.sleep(0.3)
        return {}, {}

    monkeypatch.setattr(jobs, "_roots", _slow_roots)
    scanner._check(_job())
    assert lock_wait and lock_wait[0] < 0.2, (
        f"构建期间全局锁被占用 {lock_wait} 秒"
    )


def test_concurrent_checkpoints_share_single_build(
    runtime: dict[str, Path], monkeypatch: pytest.MonkeyPatch
) -> None:
    """single-flight：并发 checkpoint 只构建一次根快照。"""
    _activate_db(runtime)
    calls: list[float] = []
    _stub_roots(monkeypatch, calls, delay=0.2)
    scanner = _scanner(runtime, monkeypatch)
    job = _job()
    errors: list[BaseException] = []

    def _run():
        try:
            scanner._check(dict(job))
        except BaseException as exc:  # pragma: no cover - 失败即断言
            errors.append(exc)

    threads = [threading.Thread(target=_run) for _ in range(4)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join(timeout=10)
    assert not errors
    assert len(calls) == 1, f"并发构建未合并，实际 {len(calls)} 次"


def test_build_failure_releases_inflight_without_deadlock(
    runtime: dict[str, Path], monkeypatch: pytest.MonkeyPatch
) -> None:
    """AC4：构建抛异常时也要清理 in_flight，后续 checkpoint 不能挂死。"""
    _activate_db(runtime)
    scanner = _scanner(runtime, monkeypatch)

    def _boom():
        raise RuntimeError("snapshot build failed")

    monkeypatch.setattr(jobs, "_roots", _boom)
    with pytest.raises(RuntimeError):
        scanner._check(_job())
    assert scanner._root_snapshot_inflight == {}

    _stub_roots(monkeypatch, [])
    scanner._check(_job())
    assert len(scanner._root_snapshot_cache) == 1


def test_key_change_during_build_rebuilds_once(
    runtime: dict[str, Path], monkeypatch: pytest.MonkeyPatch
) -> None:
    """构建前后根快照键不一致（严禁用 change_seq 判断）时只重建一次。"""
    _activate_db(runtime)
    calls: list[float] = []
    _stub_roots(monkeypatch, calls)
    scanner = _scanner(runtime, monkeypatch)
    keys = iter(["k1", "k2", "k3", "k3"])
    monkeypatch.setattr(scanner, "_root_snapshot_key", lambda: next(keys, "k3"))
    scanner._check(_job())
    assert len(calls) == 2
