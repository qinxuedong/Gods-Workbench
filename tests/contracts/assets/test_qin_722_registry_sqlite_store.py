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

"""QIN-722：资产注册表 SQLite 行级增量存储与富化热路径契约。"""

from __future__ import annotations

import copy
import json
import os
import sqlite3
import threading
import time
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


def _asset(
    asset_id: str,
    *,
    root_id: str = "root_a",
    relpath: str | None = None,
    **extra: Any,
) -> dict[str, Any]:
    rel = relpath or f"clips/{asset_id}.mp4"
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


def _scanner(runtime: dict[str, Path], monkeypatch: pytest.MonkeyPatch, check=None):
    scanner = object.__new__(jobs.IndexJobs)
    scanner.condition = threading.Condition(threading.RLock())
    scanner.closed = False
    scanner._enrich_search_engine_lock = threading.Lock()
    scanner._enrich_search_engine = None
    scanner._enrich_search_engine_key = None
    scanner.root = runtime["data_dir"]
    scanner._check = check or (lambda job, refresh_roots=False: None)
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


def _job(*, request: dict | None = None) -> dict[str, Any]:
    request_meta = {
        "kind": "reindex",
        "roots": [],
        "scopes": [],
        "hash_files": False,
        "legacy_identity_scan_complete": False,
    }
    request_meta.update(request or {})
    return {"job_id": "job_qin722", "attempt": 1, "_request": request_meta}


def _flush(scanner, job: dict[str, Any], items: list[dict], monkeypatch) -> dict:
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


def _storage_bytes(db_path: Path) -> int:
    total = 0
    for suffix in ("", "-wal", "-shm"):
        try:
            total += os.stat(str(db_path) + suffix).st_size
        except OSError:
            continue
    return total


# ---------------------------------------------------------------------------
# AC3：迁移等价 / 迁移失败回滚 / 旧 JSON 冷备不变
# ---------------------------------------------------------------------------


def test_legacy_json_first_write_migrates_rows_and_sections_equivalent(
    registry_runtime: dict[str, Path],
) -> None:
    raw = _legacy_payload(
        registry_runtime,
        {
            "ast_0001": _asset("ast_0001", root_id="root_a"),
            "ast_0002": _asset(
                "ast_0002",
                root_id="root_b",
                metadata={"video_metadata": {"width": 1920, "height": 1080}},
            ),
            "ast_0003": _asset("ast_0003", root_id="root_a", kind="lut"),
        },
        revision=9,
        relations=[{"id": "rel_1", "source": "ast_0001", "target": "ast_0002"}],
        tags={"ast_0001": ["夜景"]},
        purging_roots={"root_gone": {"target_ids": ["root_gone_2"], "target_paths": []}},
        index_job_receipts={"job_old:1": {"indexed": 1, "updated": 0, "scanned": 1, "revision": 8}},
        root_aliases={"alias": "root_a"},
    )
    json_path = _seed_legacy(registry_runtime, raw)
    db_path = _db_path(registry_runtime)
    before = os.stat(json_path)
    assert not db_path.exists(), "只读种子阶段不应创建 SQLite 库"
    assert repo.registry_sqlite_active() is False

    snapshot = repo.readonly_registry_snapshot()
    assert snapshot["revision"] == 9
    assert "ast_0001" in snapshot["assets"]
    assert not db_path.exists(), "只读快照不应触发迁移建库"

    def mutator(state: dict[str, Any]) -> None:
        state["assets"]["ast_0004"] = _asset("ast_0004", root_id="root_b")
        state["revision"] = int(state["revision"]) + 1

    repo.state().mutate(mutator)

    assert registry_store.db_is_active(db_path)
    expected = copy.deepcopy(raw)
    expected["assets"]["ast_0004"] = _asset("ast_0004", root_id="root_b")
    expected["revision"] = 10
    assert repo.state().read() == expected

    # 冷读全新连接：schema、行数、section 与 meta 全部一致。
    conn = sqlite3.connect(str(db_path))
    try:
        assert conn.execute("PRAGMA integrity_check").fetchone()[0] == "ok"
        journal_mode = conn.execute("PRAGMA journal_mode").fetchone()[0]
        assert str(journal_mode).lower() == "wal"
        count = conn.execute("SELECT COUNT(*) FROM registry_assets").fetchone()[0]
        assert count == 4
        section_names = {
            row[0] for row in conn.execute("SELECT name FROM registry_sections")
        }
        assert section_names == set(expected.keys()) - {"assets"}
        meta = dict(conn.execute("SELECT key, value FROM registry_meta"))
        assert json.loads(meta["schema_version"]) == registry_store.SCHEMA_VERSION
        assert json.loads(meta["change_seq"]) == 1
        assert tuple(json.loads(meta["legacy_json_signature"])) == (
            registry_store.file_signature(json_path)
        )
    finally:
        conn.close()

    after = os.stat(json_path)
    assert before.st_mtime_ns == after.st_mtime_ns
    assert before.st_size == after.st_size
    assert json.loads(json_path.read_text(encoding="utf-8")) == raw, "旧 JSON 必须保持只读冷备"


def test_migration_commit_failure_leaves_legacy_json_and_retry_succeeds(
    registry_runtime: dict[str, Path], monkeypatch: pytest.MonkeyPatch
) -> None:
    raw = _legacy_payload(
        registry_runtime,
        {"ast_0001": _asset("ast_0001")},
        revision=3,
    )
    json_path = _seed_legacy(registry_runtime, raw)
    db_path = _db_path(registry_runtime)
    before_bytes = json_path.read_bytes()
    before_stat = os.stat(json_path)
    original_commit = registry_store.commit_registry_transaction
    fired: list[bool] = []

    def broken_commit(conn):
        fired.append(True)
        raise OSError("injected migration commit failure")

    with monkeypatch.context() as patch:
        patch.setattr(registry_store, "commit_registry_transaction", broken_commit)
        with pytest.raises(OSError):
            repo.state().mutate(
                lambda state: state["assets"].update(
                    {"ast_0002": _asset("ast_0002")}
                )
            )
    assert fired, "必须命中迁移提交失败点"
    assert not registry_store.db_is_active(db_path), "失败后不得留下可误用的半库"
    assert json_path.read_bytes() == before_bytes
    assert os.stat(json_path).st_mtime_ns == before_stat.st_mtime_ns
    assert repo.registry_sqlite_active() is False
    legacy = repo.readonly_registry_snapshot()
    assert set(legacy["assets"]) == {"ast_0001"}
    assert legacy["revision"] == 3

    monkeypatch.setattr(
        registry_store, "commit_registry_transaction", original_commit
    )
    repo.state().mutate(
        lambda state: state["assets"].update({"ast_0002": _asset("ast_0002")})
    )
    assert registry_store.db_is_active(db_path)
    saved = repo.state().read()
    assert set(saved["assets"]) == {"ast_0001", "ast_0002"}
    assert saved["revision"] == 3
    assert json_path.read_bytes() == before_bytes


# ---------------------------------------------------------------------------
# AC2：20 万级大库富化批次行级增量性能与写字节
# ---------------------------------------------------------------------------


def test_ac2_200k_assets_enrich_batches_are_incremental_and_fast(
    registry_runtime: dict[str, Path], monkeypatch: pytest.MonkeyPatch
) -> None:
    data_dir = registry_runtime["data_dir"]
    json_path = _json_path(registry_runtime)
    db_path = _db_path(registry_runtime)
    json_path.write_text('{"revision": 1, "assets": {}}', encoding="utf-8")
    assets: dict[str, dict] = {}
    total = 200_000
    for index in range(total):
        aid = f"ast_{index:06d}"
        rel = f"clips/f{index:06d}.mp4"
        size = 1000 + index
        assets[aid] = {
            "asset_id": aid,
            "root_id": "root_a",
            "storage_root_id": "root_a",
            "canonical_relpath": rel,
            "display_path": rel,
            "name": f"f{index:06d}.mp4",
            "kind": "indexed",
            "size_bytes": size,
            "modified_at": "2026-01-01T00:00:00Z",
            "scan_version": {
                "size_bytes": size,
                "mtime_ns": 2_000_000 + index,
                "ino": 1,
                "dev": 1,
            },
        }
    registry_store.replace_full(
        db_path,
        {"revision": 1, "assets": assets},
        legacy_signature=registry_store.file_signature(json_path),
    )
    del assets
    scanner = _scanner(registry_runtime, monkeypatch)
    job = _job()

    def enriched_item(
        batch: int, offset: int, *, index: int | None = None
    ) -> dict[str, Any]:
        index = batch * 20 + offset if index is None else index
        aid = f"ast_{index:06d}"
        rel = f"clips/f{index:06d}.mp4"
        size = 1000 + index
        return {
            "asset_id": aid,
            "root_id": "root_a",
            "storage_root_id": "root_a",
            "canonical_relpath": rel,
            "display_path": rel,
            "name": f"f{index:06d}.mp4",
            "size_bytes": size,
            "scan_version": {
                "size_bytes": size,
                "mtime_ns": 2_000_000 + index,
                "ino": 1,
                "dev": 1,
            },
            "sha256": f"{batch:02d}{offset:02d}" + "0" * 60,
            "hash_mode": "full",
            "duration": 2.5,
            "metadata": {
                "video_metadata": {
                    "width": 1920,
                    "height": 1080,
                    "frame_rate": 25.0,
                    "duration_sec": 2.5,
                    "scene_detection_status": "complete",
                },
                "video_segments": [
                    {
                        "start_sec": 0.0,
                        "end_sec": 2.5,
                        "duration_sec": 2.5,
                        "tags": ["镜头"],
                        "summary": f"batch {batch}",
                    }
                ],
            },
        }

    # 预热一次同路径富化落盘，覆盖首次检索索引建表/WAL 初始化等一次性成本；
    # 预热对象取末尾未参与后续批次的资产，避免污染前 10 批的变更计数。
    warmup = _flush(
        scanner, job, [enriched_item(0, 0, index=199_999)], monkeypatch
    )
    assert warmup["updated"] == 1
    assert warmup["revision"] == 2
    assert registry_store.read_change_seq(db_path) == 2
    json_before = os.stat(json_path)
    db_before = _storage_bytes(db_path)

    calls = {"load": 0, "save": 0, "full_load": 0, "full_seq_load": 0}
    original_load = storage.load
    original_save = storage.save

    def counting_load(namespace, default=None):
        if namespace == repo.NS_REGISTRY:
            calls["load"] += 1
        return original_load(namespace, default)

    def counting_save(namespace, payload):
        if namespace == repo.NS_REGISTRY:
            calls["save"] += 1
        return original_save(namespace, payload)

    original_load_full = registry_store.load_full

    def counting_load_full(path):
        calls["full_load"] += 1
        return original_load_full(path)

    original_read_full_with_seq = registry_store.read_full_with_seq

    def counting_read_full_with_seq(path):
        calls["full_seq_load"] += 1
        return original_read_full_with_seq(path)

    upserted: list[str] = []
    original_upsert_asset = registry_store.RegistryTransaction.upsert_asset

    def counting_upsert_asset(self, asset_id, record):
        upserted.append(str(asset_id))
        return original_upsert_asset(self, asset_id, record)

    monkeypatch.setattr(storage, "load", counting_load)
    monkeypatch.setattr(storage, "save", counting_save)
    monkeypatch.setattr(registry_store, "load_full", counting_load_full)
    monkeypatch.setattr(
        registry_store, "read_full_with_seq", counting_read_full_with_seq
    )
    monkeypatch.setattr(
        registry_store.RegistryTransaction, "upsert_asset", counting_upsert_asset
    )

    timings: list[float] = []
    batch_rows_written: list[int] = []
    for batch in range(10):
        items = [enriched_item(batch, offset) for offset in range(20)]
        started = time.perf_counter()
        result = _flush(scanner, job, items, monkeypatch)
        elapsed = time.perf_counter() - started
        timings.append(elapsed)
        assert result["indexed"] == 0
        assert result["updated"] == 20
        assert result["scanned"] == 20
        assert result["revision"] == 3 + batch
        batch_rows_written.append(len(upserted) - (batch * 20))
        assert elapsed <= 0.05, (
            "20 万资产规模下单批富化落盘超过 50ms：batch=%d elapsed=%.1fms timings=%s"
            % (
                batch,
                elapsed * 1000,
                [round(t * 1000, 1) for t in timings],
            )
        )

    assert batch_rows_written == [20] * 10
    assert calls == {"load": 0, "save": 0, "full_load": 0, "full_seq_load": 0}, calls
    assert len(upserted) == 200
    assert len(set(upserted)) == 200
    assert upserted[:2] == ["ast_000000", "ast_000001"]
    assert registry_store.read_change_seq(db_path) == 12
    assert json_path.stat().st_size == json_before.st_size
    assert json_path.stat().st_mtime_ns == json_before.st_mtime_ns

    db_after = _storage_bytes(db_path)
    growth = db_after - db_before
    assert growth < 2_000_000, (
        "10 批 200 条变更的写盘增长应远小于全库大小：before=%d after=%d"
        % (db_before, db_after)
    )

    # 冷读新连接确认变更行与未变更行。
    conn = sqlite3.connect(str(db_path))
    try:
        revision_payload = conn.execute(
            "SELECT payload FROM registry_sections WHERE name='revision'"
        ).fetchone()[0]
        assert json.loads(revision_payload) == 12
    finally:
        conn.close()
    enriched = _read_asset_row(db_path, "ast_000000")
    assert enriched is not None
    assert enriched["sha256"].startswith("0000")
    assert enriched["width"] == 1920
    assert enriched["duration"] == 2.5
    assert enriched["metadata"]["video_segments"][0]["summary"] == "batch 0"
    untouched = _read_asset_row(db_path, "ast_100000")
    assert "sha256" not in untouched
    assert untouched["name"] == "f100000.mp4"


# ---------------------------------------------------------------------------
# AC3：富化批次正确性（字段合并、版本跳过、无 identity、Pass 2 幂等、409）
# ---------------------------------------------------------------------------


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


def test_enrich_batch_merges_fields_and_skips_stale_or_unknown_items(
    registry_runtime: dict[str, Path], monkeypatch: pytest.MonkeyPatch
) -> None:
    video = _asset(
        "ast_0001",
        root_id="root_a",
        scan_version={"size_bytes": 100, "mtime_ns": 111, "ino": 1, "dev": 1},
        metadata={"existing": "keep"},
    )
    stale = _asset(
        "ast_0002",
        root_id="root_a",
        scan_version={"size_bytes": 200, "mtime_ns": 222, "ino": 1, "dev": 1},
    )
    lut = _asset(
        "ast_0003",
        root_id="root_b",
        kind="lut",
        metadata={"lut": {"title": "Warm"}},
    )
    raw = _legacy_payload(
        registry_runtime,
        {"ast_0001": video, "ast_0002": stale, "ast_0003": lut},
        revision=5,
    )
    _seed_legacy(registry_runtime, raw)
    # 首次写入触发迁移并保持 revision 5。
    repo.state().mutate(lambda state: state.setdefault("outbox", {}))
    db_path = _db_path(registry_runtime)
    assert registry_store.db_is_active(db_path)
    seq_before = registry_store.read_change_seq(db_path)
    assert seq_before == 1

    scanner = _scanner(registry_runtime, monkeypatch)
    job = _job()
    items = [
        _enrich_item(
            video,
            sha256="a" * 64,
            hash_mode="full",
            full_sha256_cache={
                "sha256": "a" * 64,
                "size_bytes": 100,
                "mtime_ns": 111,
                "ino": 1,
                "dev": 1,
                "verified": True,
            },
            duration=12.5,
            metadata={
                "video_metadata": {
                    "width": 1920,
                    "height": 1080,
                    "frame_rate": 24.0,
                    "scene_detection_status": "complete",
                },
                "video_segments": [{"start_sec": 0.0, "summary": "首镜"}],
                "generation": {"source": "embedded", "prompt": "prompt"},
                "lut": {"title": "Warm"},
            },
        ),
        # 版本不符：整条跳过，不能覆盖新版本信息。
        _enrich_item(
            stale,
            scan_version={"size_bytes": 200, "mtime_ns": 999, "ino": 1, "dev": 1},
            sha256="b" * 64,
            hash_mode="full",
            metadata={"video_metadata": {"scene_detection_status": "complete"}},
        ),
        # 无既有 identity：update_only 绝不新增。
        _enrich_item(
            _asset("ast_new", root_id="root_a", relpath="clips/new.mp4"),
            sha256="c" * 64,
            hash_mode="full",
        ),
    ]
    result = _flush(scanner, job, items, monkeypatch)
    assert result["indexed"] == 0
    assert result["updated"] == 1
    assert result["revision"] == 6
    assert registry_store.read_change_seq(db_path) == 2
    assert "ast_new" not in repo.state().read()["assets"]

    state = repo.state().read()
    merged = state["assets"]["ast_0001"]
    assert merged["sha256"] == "a" * 64
    assert merged["hash_mode"] == "full"
    assert merged["duration"] == 12.5
    assert merged["width"] == 1920 and merged["height"] == 1080
    assert merged["frame_rate"] == 24.0
    assert merged["metadata"]["existing"] == "keep"
    assert merged["metadata"]["video_segments"][0]["summary"] == "首镜"
    assert merged["metadata"]["generation"]["source"] == "embedded"
    assert merged["updated_at"] != "2026-01-01T00:00:00Z"
    assert merged["full_sha256_cache"]["verified"] is True

    untouched_stale = state["assets"]["ast_0002"]
    assert "sha256" not in untouched_stale
    assert untouched_stale["scan_version"]["mtime_ns"] == 222

    # Pass 2：同一批内容重放幂等，不改 revision/change_seq，不再写行。
    upserted: list[str] = []
    original_upsert_asset = registry_store.RegistryTransaction.upsert_asset

    def counting_upsert_asset(self, asset_id, record):
        upserted.append(str(asset_id))
        return original_upsert_asset(self, asset_id, record)

    monkeypatch.setattr(
        registry_store.RegistryTransaction, "upsert_asset", counting_upsert_asset
    )
    replay = _flush(scanner, job, copy.deepcopy(items), monkeypatch)
    assert replay["indexed"] == 0
    assert replay["updated"] == 0
    assert replay["revision"] == 6
    assert registry_store.read_change_seq(db_path) == 2
    assert upserted == []


def test_generic_mutate_only_writes_changed_rows_and_sections(
    registry_runtime: dict[str, Path], monkeypatch: pytest.MonkeyPatch
) -> None:
    raw = _legacy_payload(
        registry_runtime,
        {f"ast_{i:04d}": _asset(f"ast_{i:04d}") for i in range(30)},
        revision=2,
    )
    _seed_legacy(registry_runtime, raw)
    repo.state().mutate(lambda state: state["assets"]["ast_0000"].update(tags=["seed"]))
    db_path = _db_path(registry_runtime)
    seq_before = registry_store.read_change_seq(db_path)
    asset_payload_writes: list[str] = []
    section_writes: list[str] = []
    deletes: list[str] = []
    original_payload = registry_store.RegistryTransaction.upsert_asset_payload
    original_section = registry_store.RegistryTransaction.set_section_payload
    original_delete = registry_store.RegistryTransaction.delete_asset

    def counting_payload(self, asset_id, payload, record):
        asset_payload_writes.append(str(asset_id))
        return original_payload(self, asset_id, payload, record)

    def counting_section(self, name, payload):
        section_writes.append(str(name))
        return original_section(self, name, payload)

    def counting_delete(self, asset_id):
        deletes.append(str(asset_id))
        return original_delete(self, asset_id)

    monkeypatch.setattr(
        registry_store.RegistryTransaction, "upsert_asset_payload", counting_payload
    )
    monkeypatch.setattr(
        registry_store.RegistryTransaction, "set_section_payload", counting_section
    )
    monkeypatch.setattr(
        registry_store.RegistryTransaction, "delete_asset", counting_delete
    )

    def mutator(state: dict[str, Any]) -> None:
        state["assets"]["ast_0000"]["name"] = "renamed.mp4"
        del state["assets"]["ast_0029"]
        state["assets"]["ast_0030"] = _asset("ast_0030")
        state["revision"] = int(state["revision"]) + 1

    repo.state().mutate(mutator)
    assert sorted(asset_payload_writes) == ["ast_0000", "ast_0030"]
    assert deletes == ["ast_0029"]
    assert section_writes == ["revision"]
    assert registry_store.read_change_seq(db_path) == seq_before + 1
    state = repo.state().read()
    assert len(state["assets"]) == 30
    assert state["assets"]["ast_0000"]["name"] == "renamed.mp4"


def test_cas_conflict_and_write_window_closed_do_not_persist(
    registry_runtime: dict[str, Path],
) -> None:
    raw = _legacy_payload(
        registry_runtime,
        {"ast_0001": _asset("ast_0001")},
        revision=4,
    )
    _seed_legacy(registry_runtime, raw)
    repo.state().mutate(lambda state: state.setdefault("outbox", {}))
    db_path = _db_path(registry_runtime)
    before = repo.state().read()
    seq_before = registry_store.read_change_seq(db_path)

    def stale_mutation(state: dict[str, Any]) -> None:
        repo._cas(state, 3, required=True)
        state["assets"]["ast_0001"]["name"] = "should-not-write.mp4"

    with pytest.raises(CleanroomException) as excinfo:
        repo.state().mutate(stale_mutation)
    assert excinfo.value.status_code == 409
    assert repo.state().read() == before
    assert registry_store.read_change_seq(db_path) == seq_before

    window = write_window.get_write_window()
    token = window.begin_quiescing(reason="qin722-test")
    assert token
    try:
        with pytest.raises(write_window.WriteWindowClosed):
            repo.state().mutate(
                lambda state: state["assets"].update({"ast_0002": _asset("ast_0002")})
            )
        with pytest.raises(write_window.WriteWindowClosed):
            repo.update_registry_section(
                "index_job_receipts", lambda base: {"job:1": {"indexed": 1}}
            )
    finally:
        window.reset_open(reason="qin722-test-done")
    assert repo.state().read() == before
    assert registry_store.read_change_seq(db_path) == seq_before


# ---------------------------------------------------------------------------
# AC3：外部 JSON 重导入 / 损坏 JSON 不覆盖 DB / 旧版无 DB 回归
# ---------------------------------------------------------------------------


def test_external_json_rewrite_reimports_and_corrupt_json_keeps_db(
    registry_runtime: dict[str, Path],
) -> None:
    raw = _legacy_payload(
        registry_runtime,
        {"ast_0001": _asset("ast_0001")},
        revision=2,
    )
    json_path = _seed_legacy(registry_runtime, raw)
    repo.state().mutate(lambda state: state["assets"].update({"ast_0002": _asset("ast_0002")}))
    db_path = _db_path(registry_runtime)
    seq_after_migrate = registry_store.read_change_seq(db_path)

    external = _legacy_payload(
        registry_runtime,
        {
            "ast_0001": _asset("ast_0001", name="external.mp4"),
            "ast_0009": _asset("ast_0009", root_id="root_b"),
        },
        revision=6,
    )
    storage.save(repo.NS_REGISTRY, external)
    saved_stat = os.stat(json_path)
    repo._REGISTRY_SNAPSHOT_CACHE = None

    snapshot = repo.readonly_registry_snapshot()
    assert snapshot["revision"] == 6
    assert set(snapshot["assets"]) == {"ast_0001", "ast_0009"}
    assert snapshot["assets"]["ast_0001"]["name"] == "external.mp4"
    assert registry_store.read_change_seq(db_path) == seq_after_migrate + 1
    after_sync = os.stat(json_path)
    assert after_sync.st_mtime_ns == saved_stat.st_mtime_ns
    assert after_sync.st_size == saved_stat.st_size
    assert repo.state().read()["revision"] == 6

    # 外部损坏 JSON：只读路径继续服务 SQLite，写路径 fail closed 且不覆盖 DB。
    json_path.write_text("{broken json", encoding="utf-8")
    repo._REGISTRY_SNAPSHOT_CACHE = None
    corrupt_snapshot = repo.readonly_registry_snapshot()
    assert corrupt_snapshot["revision"] == 6
    assert set(corrupt_snapshot["assets"]) == {"ast_0001", "ast_0009"}
    seq_before_write = registry_store.read_change_seq(db_path)
    with pytest.raises(OSError):
        repo.state().mutate(
            lambda state: state["assets"].update({"ast_0010": _asset("ast_0010")})
        )
    assert registry_store.read_change_seq(db_path) == seq_before_write
    assert "ast_0010" not in repo.state().read()["assets"]


def test_legacy_readonly_snapshot_keeps_single_load_and_no_migration(
    registry_runtime: dict[str, Path], monkeypatch: pytest.MonkeyPatch
) -> None:
    raw = _legacy_payload(
        registry_runtime,
        {"ast_0001": _asset("ast_0001")},
        revision=8,
    )
    json_path = _seed_legacy(registry_runtime, raw)
    db_path = _db_path(registry_runtime)
    calls = {"load": 0}
    original_load = storage.load

    def counting_load(namespace, default=None):
        if namespace == repo.NS_REGISTRY:
            calls["load"] += 1
        return original_load(namespace, default)

    monkeypatch.setattr(storage, "load", counting_load)
    repo._REGISTRY_SNAPSHOT_CACHE = None
    first = repo.readonly_registry_snapshot()
    second = repo.readonly_registry_snapshot()
    assert first["revision"] == 8 and second["revision"] == 8
    assert calls["load"] == 1, "同文件版本只应解析一次旧 JSON"
    assert not db_path.exists(), "只读路径不得迁移建库"

    # 损坏 JSON：返回空表且不写缓存（与 QIN-604 旧口径一致）。
    json_path.write_text("{corrupt", encoding="utf-8")
    repo._REGISTRY_SNAPSHOT_CACHE = None
    blank = repo.readonly_registry_snapshot()
    assert blank["revision"] == 1
    assert blank["assets"] == {}
    assert repo._REGISTRY_SNAPSHOT_CACHE is None
    again = repo.readonly_registry_snapshot()
    assert again["assets"] == {}
    assert calls["load"] == 3


# ---------------------------------------------------------------------------
# AC3：快照可见性 / 停用根与根配置缓存失效 / 收据 section 读写
# ---------------------------------------------------------------------------


def test_snapshot_and_caches_invalidate_after_sqlite_commit(
    registry_runtime: dict[str, Path], monkeypatch: pytest.MonkeyPatch
) -> None:
    raw = _legacy_payload(
        registry_runtime,
        {"ast_0001": _asset("ast_0001", root_id="root_a")},
        revision=2,
    )
    _seed_legacy(registry_runtime, raw)
    repo.state().mutate(lambda state: state.setdefault("outbox", {}))
    scanner = _scanner(registry_runtime, monkeypatch)
    key_before = scanner._root_snapshot_key()
    removed_before = repo._removed_root_ids_for_search()
    assert "root_gone" not in removed_before
    snapshot_before = repo.readonly_registry_snapshot()
    assert "ast_0002" not in snapshot_before["assets"]

    repo.state().mutate(
        lambda state: (
            state["assets"].update({"ast_0002": _asset("ast_0002", root_id="root_b")}),
            state.__setitem__(
                "purging_roots",
                {"root_gone": {"target_ids": ["root_gone_child"], "target_paths": []}},
            ),
        )
    )
    snapshot_after = repo.readonly_registry_snapshot()
    assert "ast_0002" in snapshot_after["assets"]
    assert snapshot_after["revision"] == 2
    removed_after = repo._removed_root_ids_for_search()
    assert {"root_gone", "root_gone_child"} <= removed_after
    key_after = scanner._root_snapshot_key()
    # QIN-775：缓存键改为根配置版本（roots_revision），purging_roots 写入必须使其失效。
    assert key_after != key_before, "根相关 section 变化必须使根配置缓存键失效"


def test_receipt_section_read_write_never_loads_or_rewrites_whole_registry(
    registry_runtime: dict[str, Path], monkeypatch: pytest.MonkeyPatch
) -> None:
    raw = _legacy_payload(
        registry_runtime,
        {"ast_0001": _asset("ast_0001")},
        revision=4,
    )
    _seed_legacy(registry_runtime, raw)
    repo.state().mutate(lambda state: state.setdefault("outbox", {}))
    db_path = _db_path(registry_runtime)
    scanner = _scanner(registry_runtime, monkeypatch)
    job = _job()
    calls = {"full": 0}
    original_load_full = registry_store.load_full

    def counting_full(path):
        calls["full"] += 1
        return original_load_full(path)

    monkeypatch.setattr(registry_store, "load_full", counting_full)
    section_writes: list[str] = []
    original_section = registry_store.RegistryTransaction.set_section_payload

    def counting_section(self, name, payload):
        section_writes.append(str(name))
        return original_section(self, name, payload)

    monkeypatch.setattr(
        registry_store.RegistryTransaction, "set_section_payload", counting_section
    )

    receipt = {
        "indexed": 1,
        "updated": 0,
        "scanned": 1,
        "revision": 4,
        "enrich": {"pending": 0},
    }
    scanner._write_receipt_result(job, receipt)
    assert scanner._receipt_from_registry(job) == receipt
    scanner._write_receipt_result(job, {**receipt, "updated": 5})
    assert scanner._receipt_from_registry(job)["updated"] == 5
    assert calls["full"] == 0
    assert section_writes == ["index_job_receipts", "index_job_receipts"]
    state = repo.state().read()
    assert state["revision"] == 4, "收据 section 写入不得改业务 revision"
    assert state["index_job_receipts"]["job_qin722:1"]["updated"] == 5
    assert state["assets"]["ast_0001"]["name"] == "ast_0001.mp4"
    assert registry_store.read_change_seq(db_path) == 3


def test_readonly_snapshot_readers_do_not_churn_data_directory_mtime(
    registry_runtime: dict[str, Path],
) -> None:
    """只读快照不得反复增删 WAL/SHM 边车；否则来源根缓存键会因目录 mtime 抖动死循环。"""
    raw = _legacy_payload(
        registry_runtime,
        {"ast_0001": _asset("ast_0001")},
        revision=4,
    )
    _seed_legacy(registry_runtime, raw)
    repo.state().mutate(lambda state: state.setdefault("outbox", {}))
    db_path = _db_path(registry_runtime)
    registry_store.close_cached_writers()

    # 首次只读打开允许一次性建立边车文件；此后重复读取不得再改动所在目录元数据。
    assert repo.readonly_registry_snapshot()["revision"] == 4
    data_dir = registry_runtime["data_dir"]
    before = os.stat(data_dir).st_mtime_ns
    for _ in range(3):
        assert repo.readonly_registry_snapshot()["revision"] == 4
        assert registry_store.read_change_seq(db_path) == 1
    assert os.stat(data_dir).st_mtime_ns == before


def test_replace_full_evicts_cached_writer_and_releases_database_files(
    registry_runtime: dict[str, Path],
) -> None:
    """整库替换前必须驱逐缓存的写连接，保证 Windows 下库文件与边车可移动/删除。"""
    raw = _legacy_payload(
        registry_runtime,
        {"ast_0001": _asset("ast_0001")},
        revision=4,
    )
    _seed_legacy(registry_runtime, raw)
    repo.state().mutate(lambda state: state.setdefault("outbox", {}))
    db_path = _db_path(registry_runtime)
    key = registry_store._writer_cache_key(db_path)

    with repo.state().asset_batch_transaction() as tx:
        assert tx is not None
        tx.set_section("cache_probe", {"ok": True})
    assert key in registry_store._WRITER_CACHE

    payload = repo.state().read()
    payload["outbox"]["after_replace"] = True
    registry_store.replace_full(
        db_path,
        payload,
        legacy_signature=registry_store.file_signature(_json_path(registry_runtime)),
    )
    assert key not in registry_store._WRITER_CACHE

    for candidate in (
        db_path,
        Path(str(db_path) + "-wal"),
        Path(str(db_path) + "-shm"),
    ):
        candidate.unlink(missing_ok=True)
        assert not candidate.exists()


def test_enrich_cached_writer_released_on_shutdown(
    registry_runtime: dict[str, Path], monkeypatch: pytest.MonkeyPatch
) -> None:
    """富化热路径关闭索引服务后缓存写连接必须释放，库文件可立即无锁移动。"""
    record = _asset("ast_0001", metadata={})
    raw = _legacy_payload(registry_runtime, {"ast_0001": record}, revision=4)
    _seed_legacy(registry_runtime, raw)
    repo.state().mutate(lambda state: state.setdefault("outbox", {}))
    db_path = _db_path(registry_runtime)
    key = registry_store._writer_cache_key(db_path)

    scanner = _scanner(registry_runtime, monkeypatch)
    result = _flush(
        scanner,
        _job(),
        [
            _enrich_item(
                record,
                sha256="a" * 64,
                hash_mode="full",
                metadata={"video_metadata": {"width": 1280, "height": 720}},
            )
        ],
        monkeypatch,
    )
    assert result["updated"] == 1
    assert key in registry_store._WRITER_CACHE

    class _NoopExecutor:
        def shutdown(self, **kwargs):
            return None

    scanner.executor = _NoopExecutor()
    scanner.shutdown()
    assert key not in registry_store._WRITER_CACHE

    for candidate in (
        db_path,
        Path(str(db_path) + "-wal"),
        Path(str(db_path) + "-shm"),
    ):
        candidate.unlink(missing_ok=True)
        assert not candidate.exists()


def test_write_window_quiesce_releases_enrich_cached_writer(
    registry_runtime: dict[str, Path], monkeypatch: pytest.MonkeyPatch
) -> None:
    """写窗口静默宿主回调必须释放富化缓存的 SQLite 写连接。"""
    record = _asset("ast_0001", metadata={})
    raw = _legacy_payload(registry_runtime, {"ast_0001": record}, revision=4)
    _seed_legacy(registry_runtime, raw)
    repo.state().mutate(lambda state: state.setdefault("outbox", {}))
    db_path = _db_path(registry_runtime)
    key = registry_store._writer_cache_key(db_path)

    scanner = _scanner(registry_runtime, monkeypatch)
    result = _flush(
        scanner,
        _job(),
        [_enrich_item(record, sha256="b" * 64, hash_mode="full")],
        monkeypatch,
    )
    assert result["updated"] == 1
    assert key in registry_store._WRITER_CACHE

    jobs._register_write_window_host()
    window = write_window.get_write_window()
    window.begin_quiescing(reason="test_quiesce")
    try:
        assert key not in registry_store._WRITER_CACHE
        for candidate in (
            db_path,
            Path(str(db_path) + "-wal"),
            Path(str(db_path) + "-shm"),
        ):
            candidate.unlink(missing_ok=True)
            assert not candidate.exists()
    finally:
        window.reset_open(reason="test_quiesce_done")