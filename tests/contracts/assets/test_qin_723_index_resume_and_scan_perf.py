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

"""QIN-723：扫描热路径性能、扫描断点续扫与 retry 连续失败上限契约测试。

票面 AC：
- AC1（扫描热路径性能）：SQLite 后端下消除每文件重复读库/写放大，read_change_seq
  调用次数受控而非 O(N)，_JobState 缓存提供深拷贝隔离且写失败时失效。
- AC2（扫描断点续扫）：支持按批次增量落盘与基线复用，中途 cancel 后 retry 不归零且
  跳过已入库未变更文件的指纹/LUT 重复计算；仅变更文件重算；资源目录注册禁用中途落盘；
  已有批次提交时文件错误文案如实告知；序列号分配跨越 ast_9999 -> ast_10000 数值递增。
- AC3（可解释/可配置 retry 上限）：同因连续失败达上限返回 HTTP 409 INDEX_RETRY_EXHAUSTED
  并在 detail().action_reasons.retry 暴露已用/上限/错误码；不同错误码重置计数；
  人工取消/进程重启/富化中断不消耗次数；GW_INDEX_JOB_MAX_RETRY_FAILURES 随任务快照生效，
  旧任务 JSON 无新字段时兼容冷读。
"""

import json
import os
import threading
import time

import pytest
from fastapi.testclient import TestClient

from gw.api.app import create_app
from gw.asset_registry import generation_metadata
from gw.asset_registry import index_jobs as jobs
from gw.asset_registry import repository as repo
from gw.asset_registry import store as registry_store
from gw.core import storage

BASE = "/api/asset-registry"
AUTH = {"Authorization": "Bearer qin723-owner", "X-User-Role": "editor"}


@pytest.fixture(autouse=True)
def index_runtime(tmp_path, monkeypatch):
    root = tmp_path / "sources"
    root.mkdir()
    data_dir = tmp_path / "gw-data"
    data_dir.mkdir()
    monkeypatch.setenv("GW_AUTH_MODE", "local")
    monkeypatch.setenv("GW_DATA_DIR", str(data_dir))
    monkeypatch.setenv("GW_ALLOWED_ROOTS", str(root))
    monkeypatch.delenv("GW_INDEX_JOB_MAX_RETRY_FAILURES", raising=False)
    monkeypatch.delenv("GW_INDEX_SCAN_BATCH_SIZE", raising=False)
    monkeypatch.delenv("GW_INDEX_ENRICH_CONCURRENCY", raising=False)
    repo._REGISTRY_SNAPSHOT_CACHE = None
    repo._SNAPSHOT_PATHS_CACHE = None
    repo._REMOVED_ROOTS_CACHE = None
    if jobs._default:
        jobs._default.shutdown()
    jobs._default = None
    # Activate SQLite primary store before scan (matches normal initialized workspace)
    repo.state().mutate(lambda current: current)
    assert repo.registry_sqlite_active()
    yield root
    registry_store.close_cached_writers()
    repo._REGISTRY_SNAPSHOT_CACHE = None
    repo._SNAPSHOT_PATHS_CACHE = None
    repo._REMOVED_ROOTS_CACHE = None
    if jobs._default:
        jobs._default.shutdown()
    jobs._default = None


def _read_detail(client, job_id):
    return client.get(f"{BASE}/workspace-jobs/{job_id}", headers=AUTH).json()


def _wait_detail(client, job_id, deadline_seconds=25):
    deadline = time.monotonic() + deadline_seconds
    while time.monotonic() < deadline:
        detail = _read_detail(client, job_id)
        if detail["job"]["status"] in jobs.TERMINAL:
            return detail
        time.sleep(0.02)
    pytest.fail("后台索引任务未及时结束")


def _submit(client, key, **payload):
    return client.post(
        BASE + "/reindex",
        headers={**AUTH, "Idempotency-Key": key},
        json={"background": True, **payload},
    )


def _operate(client, job_id, action):
    detail = _read_detail(client, job_id)
    version = detail["job"]["version"]
    return client.post(
        f"{BASE}/workspace-jobs/{job_id}/{action}",
        headers=AUTH,
        json={"expected_version": version},
    )


def _write_png(path, tag: str):
    path.write_bytes(b"\x89PNG\r\n\x1a\n" + tag.encode("utf-8") * 64)


def _write_cube(path, title: str):
    path.write_text(
        f'TITLE "{title}"\n'
        "LUT_3D_SIZE 2\n"
        "0.0 0.0 0.0\n"
        "1.0 0.0 0.0\n"
        "0.0 1.0 0.0\n"
        "1.0 1.0 0.0\n"
        "0.0 0.0 1.0\n"
        "1.0 0.0 1.0\n"
        "0.0 1.0 1.0\n"
        "1.0 1.0 1.0\n",
        encoding="utf-8",
    )


# ---------------------------------------------------------------------------
# AC1: SQLite scan hot-path performance & _JobState cache safety
# ---------------------------------------------------------------------------


def test_ac1_sqlite_scan_change_seq_bounded_not_per_file(index_runtime, monkeypatch):
    """AC1：SQLite 扫描阶段 read_change_seq 受 stat 缓存与采样窗口控制，不随文件数线性放大。"""
    for idx in range(40):
        _write_png(index_runtime / f"img_{idx:03d}.png", f"p{idx}")

    in_scan = False
    scan_calls = 0
    orig_read_change_seq = registry_store.read_change_seq
    orig_scan = jobs.IndexJobs._scan

    def counted_read_change_seq(*args, **kwargs):
        nonlocal scan_calls
        if in_scan:
            scan_calls += 1
        return orig_read_change_seq(*args, **kwargs)

    def wrapped_scan(self, *args, **kwargs):
        nonlocal in_scan
        in_scan = True
        try:
            return orig_scan(self, *args, **kwargs)
        finally:
            in_scan = False

    monkeypatch.setattr(registry_store, "read_change_seq", counted_read_change_seq)
    monkeypatch.setattr(jobs.IndexJobs, "_scan", wrapped_scan)

    with TestClient(create_app()) as client:
        created = _submit(client, "qin723-ac1-seq", hash_files=True)
        assert created.status_code == 202, created.text
        detail = _wait_detail(client, created.json()["job_id"])

    job = detail["job"]
    assert job["status"] == "succeeded", job
    assert job["result"]["scanned"] == 40
    assert job["result"]["indexed"] == 40
    # Pre-fix called read_change_seq ~5x per file (~200+ for 40 files); now O(1)/bounded.
    assert scan_calls <= 10, f"read_change_seq during _scan called too many times: {scan_calls}"


def test_ac1_job_state_cache_deepcopy_isolation_and_write_failure_invalidation(
    tmp_path, monkeypatch
):
    """AC1：_JobState.read 返回深拷贝隔离外部修改；write 落盘失败时清除缓存避免脏读。"""
    st = jobs._JobState(
        "qin723_test_job_state", lambda: {"sequence": 0, "jobs": {}, "keys": {}}
    )
    st.write(
        {"sequence": 1, "jobs": {"j1": {"status": "queued", "nested": {"v": 1}}}, "keys": {}}
    )

    snap1 = st.read()
    snap1["jobs"]["j1"]["nested"]["v"] = 999
    snap2 = st.read()
    assert snap2["jobs"]["j1"]["nested"]["v"] == 1

    # Simulate atomic write failure and verify cache is invalidated
    def boom(*_args, **_kwargs):
        raise OSError("disk full")

    monkeypatch.setattr(os, "replace", boom)
    with pytest.raises(OSError, match="disk full"):
        st.write({"sequence": 2, "jobs": {"j1": {"status": "corrupted"}}, "keys": {}})

    snap3 = st.read()
    assert snap3["jobs"]["j1"]["status"] == "queued"
    assert snap3["jobs"]["j1"]["nested"]["v"] == 1


# ---------------------------------------------------------------------------
# AC2: Resumable scan progress, incremental batch flush & baseline reuse
# ---------------------------------------------------------------------------


def test_ac2_incremental_batch_flush_cancel_and_retry_resumes_without_recomputing(
    index_runtime, monkeypatch
):
    """AC2：中途取消保留已提交批次与进度；retry 续扫跳过已入库文件指纹与 LUT 重算。"""
    monkeypatch.setenv("GW_INDEX_SCAN_BATCH_SIZE", "5")
    for idx in range(12):
        _write_png(index_runtime / f"shot_{idx:03d}.png", f"shot-{idx}")
    _write_cube(index_runtime / "aaa_look.cube", "Look A")
    _write_cube(index_runtime / "zzz_look.cube", "Look Z")

    first_batch_committed = threading.Event()
    cancel_sent = threading.Event()
    orig_commit_batch = jobs.IndexJobs._commit_scan_batch_incremental
    batch_commit_count = 0

    def hooked_commit_batch(self, *args, **kwargs):
        nonlocal batch_commit_count
        result = orig_commit_batch(self, *args, **kwargs)
        batch_commit_count += 1
        if batch_commit_count == 1:
            first_batch_committed.set()
            cancel_sent.wait(timeout=10)
        return result

    monkeypatch.setattr(jobs.IndexJobs, "_commit_scan_batch_incremental", hooked_commit_batch)

    with TestClient(create_app()) as client:
        created = _submit(client, "qin723-ac2-resume", hash_files=True)
        assert created.status_code == 202, created.text
        job_id = created.json()["job_id"]

        assert first_batch_committed.wait(timeout=10), "首个增量批次未及时提交"
        cancelled = _operate(client, job_id, "cancel")
        assert cancelled.status_code in (200, 202), cancelled.text
        cancel_sent.set()

        detail_after_cancel = _wait_detail(client, job_id)
        job_cancelled = detail_after_cancel["job"]
        assert job_cancelled["status"] == "cancelled", job_cancelled
        scanned_at_cancel = int(job_cancelled["progress"]["scanned"])
        assert scanned_at_cancel >= 5

        # Committed batch is already visible in SQLite with revision >= 1 and no final receipt.
        snapshot = repo.readonly_registry_snapshot()
        committed_assets = list((snapshot.get("assets") or {}).values())
        assert len(committed_assets) >= 5
        assert int(snapshot.get("revision") or 0) >= 1
        assert len(snapshot.get("receipts") or []) == 0

        # Restore original batch commit hook and count fingerprint calls on retry.
        monkeypatch.setattr(jobs.IndexJobs, "_commit_scan_batch_incremental", orig_commit_batch)
        fp_calls = 0
        orig_fp = jobs.IndexJobs._content_fingerprint

        def counted_fp(self, *args, **kwargs):
            nonlocal fp_calls
            fp_calls += 1
            return orig_fp(self, *args, **kwargs)

        monkeypatch.setattr(jobs.IndexJobs, "_content_fingerprint", counted_fp)

        retried = _operate(client, job_id, "retry")
        assert retried.status_code in (200, 202), retried.text
        # Progress floor must not reset to 0 on retry
        assert int(retried.json()["job"]["progress"]["scanned"]) >= scanned_at_cancel

        detail_after_retry = _wait_detail(client, job_id)
        job_done = detail_after_retry["job"]
        assert job_done["status"] == "succeeded", job_done
        assert job_done["result"]["scanned"] == 14
        assert job_done["result"]["indexed"] == 14
        # Already-committed files (>=5) skipped _content_fingerprint
        assert fp_calls <= 14 - len(committed_assets), (
            f"expected <= {14 - len(committed_assets)} fingerprint calls, got {fp_calls}"
        )

        # Second full reindex on unchanged corpus should skip all fingerprints & LUT parses.
        fp_calls = 0
        lut_calls = 0
        from gw.asset_registry import lut_cube

        orig_lut = lut_cube.parse_lut_cube_file

        def counted_lut(*args, **kwargs):
            nonlocal lut_calls
            lut_calls += 1
            return orig_lut(*args, **kwargs)

        monkeypatch.setattr(lut_cube, "parse_lut_cube_file", counted_lut)

        created2 = _submit(client, "qin723-ac2-reuse-all", hash_files=True)
        assert created2.status_code == 202, created2.text
        detail2 = _wait_detail(client, created2.json()["job_id"])
        assert detail2["job"]["status"] == "succeeded", detail2
        assert detail2["job"]["result"]["scanned"] == 14
        assert fp_calls == 0
        assert lut_calls == 0


def test_ac2_modified_file_inside_unchanged_dir_recomputes_only_modified(
    index_runtime, monkeypatch
):
    """AC2：目录未改但单个文件变更时，仅对变更文件重算指纹并更新记录。"""
    p1 = index_runtime / "a.png"
    p2 = index_runtime / "b.png"
    p3 = index_runtime / "c.png"
    _write_png(p1, "one")
    _write_png(p2, "two")
    _write_png(p3, "three")

    with TestClient(create_app()) as client:
        r1 = _submit(client, "qin723-ac2-mod-1", hash_files=True)
        assert r1.status_code == 202
        d1 = _wait_detail(client, r1.json()["job_id"])
        assert d1["job"]["status"] == "succeeded"

        # Modify only p2 (different size & mtime)
        p2.write_bytes(b"\x89PNG\r\n\x1a\n" + b"updated-content-payload" * 120)

        fp_paths = []
        orig_fp = jobs.IndexJobs._content_fingerprint

        def tracked_fp(self, job_id, attempt, path, expected):
            fp_paths.append(os.path.basename(str(path)))
            return orig_fp(self, job_id, attempt, path, expected)

        monkeypatch.setattr(jobs.IndexJobs, "_content_fingerprint", tracked_fp)

        r2 = _submit(client, "qin723-ac2-mod-2", hash_files=True)
        assert r2.status_code == 202
        d2 = _wait_detail(client, r2.json()["job_id"])
        assert d2["job"]["status"] == "succeeded"
        assert d2["job"]["result"]["scanned"] == 3
        assert fp_paths == ["b.png"]


def test_ac2_resource_folder_registration_disables_incremental_batch_flush(
    index_runtime, monkeypatch
):
    """AC2：_resource_folder_registration 场景禁用中途增量落盘，取消后不留半成品资产。"""
    monkeypatch.setenv("GW_INDEX_SCAN_BATCH_SIZE", "2")
    sub = index_runtime / "pack"
    sub.mkdir()
    for idx in range(6):
        _write_png(sub / f"r_{idx}.png", f"reg-{idx}")

    hit_third = threading.Event()
    cancel_done = threading.Event()
    seen = 0
    orig_fp = jobs.IndexJobs._content_fingerprint

    def slow_fp(self, *args, **kwargs):
        nonlocal seen
        seen += 1
        if seen == 3:
            hit_third.set()
            cancel_done.wait(timeout=10)
        return orig_fp(self, *args, **kwargs)

    monkeypatch.setattr(jobs.IndexJobs, "_content_fingerprint", slow_fp)

    with TestClient(create_app()) as client:
        client.get(f"{BASE}/workspace-jobs", headers=AUTH)
        mgr = jobs._default
        assert mgr is not None
        auth = jobs.AuthContext(role="editor", subject="qin723-owner", mode="local")
        created = mgr.submit(
            "reindex",
            {
                "root_ids": [],
                "hash_files": True,
            },
            auth,
            "qin723-ac2-rf-reg",
            _registration_context={"operation_id": "op_rf_test_1", "folder_id": "rf_test_1"},
        )
        job_id = created["job_id"]
        assert hit_third.wait(timeout=10)
        ver = mgr.detail(job_id, auth)["job"]["version"]
        mgr.operate(job_id, "cancel", dict(expected_version=ver), auth)
        cancel_done.set()

        deadline = time.monotonic() + 10
        while time.monotonic() < deadline:
            if mgr.detail(job_id, auth)["job"]["status"] in jobs.TERMINAL:
                break
            time.sleep(0.02)
        assert mgr.detail(job_id, auth)["job"]["status"] == "cancelled"

        snapshot = repo.readonly_registry_snapshot()
        assert len(snapshot.get("assets") or {}) == 0


def test_ac2_file_errors_honest_message_after_committed_batches(index_runtime, monkeypatch):
    """AC2：已有增量批次提交后发生文件读取错误，INDEX_FILE_ERRORS 文案如实说明已提交批次。"""
    monkeypatch.setenv("GW_INDEX_SCAN_BATCH_SIZE", "2")
    for idx in range(5):
        _write_png(index_runtime / f"f_{idx:02d}.png", f"file-{idx}")

    orig_extract = generation_metadata.extract_generation
    count = 0

    def fail_on_fourth(path, *args, **kwargs):
        nonlocal count
        count += 1
        if count == 4:
            raise PermissionError("simulated unreadable file")
        return orig_extract(path, *args, **kwargs)

    monkeypatch.setattr(generation_metadata, "extract_generation", fail_on_fourth)

    captured_errors = []
    orig_error = jobs._error

    def capture_error(status, code, message, **extra):
        captured_errors.append((code, message))
        return orig_error(status, code, message, **extra)

    monkeypatch.setattr(jobs, "_error", capture_error)

    with TestClient(create_app()) as client:
        created = _submit(client, "qin723-ac2-file-err", hash_files=True)
        assert created.status_code == 202
        detail = _wait_detail(client, created.json()["job_id"])

    job = detail["job"]
    assert job["status"] == "failed", job
    assert job["error_code"] == "INDEX_FILE_ERRORS"
    file_err_msgs = [msg for code, msg in captured_errors if code == "INDEX_FILE_ERRORS"]
    assert file_err_msgs, captured_errors
    assert "未提交不完整索引" not in file_err_msgs[-1]
    assert "已安全落盘" in file_err_msgs[-1]


def test_ac2_numeric_sequence_allocation_past_ast_9999(index_runtime):
    """AC2：数值序水位分配跨越 ast_9999 时正确递增至 ast_10000，避免字典序回绕。"""
    with repo.state().asset_batch_transaction() as tx:
        assert tx is not None
        tx.upsert_asset(
            "ast_9999",
            {
                "asset_id": "ast_9999",
                "root_id": "root_test",
                "relpath": "x.png",
                "canonical_relpath": "x.png",
                "status": "active",
            },
        )
        tx.set_section("sequences", {"asset": "ast_9999"})

    with repo.state().asset_batch_transaction() as tx:
        assert tx is not None
        start_seq = repo.allocate_asset_sequence_in_tx(tx, 3)
        seq_section = tx.get_section("sequences", {})

    assert start_seq == 10000
    assert [f"ast_{start_seq + i:04d}" for i in range(3)] == [
        "ast_10000",
        "ast_10001",
        "ast_10002",
    ]
    assert seq_section.get("ast_10002") is True


# ---------------------------------------------------------------------------
# AC3: Explainable/configurable retry cap (INDEX_RETRY_EXHAUSTED)
# ---------------------------------------------------------------------------


def test_ac3_retry_cap_same_reason_returns_409_and_detail_reason(index_runtime, monkeypatch):
    """AC3：同因连续失败达上限返回 HTTP 409 INDEX_RETRY_EXHAUSTED，detail 返回明确禁用原因。"""
    monkeypatch.setenv("GW_INDEX_JOB_MAX_RETRY_FAILURES", "2")
    _write_png(index_runtime / "one.png", "one")

    def always_boom(self, *args, **kwargs):
        raise RuntimeError("simulated scan crash")

    monkeypatch.setattr(jobs.IndexJobs, "_scan", always_boom)

    with TestClient(create_app()) as client:
        created = _submit(client, "qin723-ac3-cap")
        assert created.status_code == 202
        job_id = created.json()["job_id"]

        d1 = _wait_detail(client, job_id)
        assert d1["job"]["status"] == "failed"
        assert d1["job"]["consecutive_failures"] == 1
        assert d1["job"]["max_attempts"] == 2
        assert d1["actions"]["retry"] is True

        # Retry #1 -> fails with same error -> reaches cap (2/2)
        r1 = _operate(client, job_id, "retry")
        assert r1.status_code in (200, 202), r1.text
        d2 = _wait_detail(client, job_id)
        assert d2["job"]["status"] == "failed"
        assert d2["job"]["consecutive_failures"] == 2
        assert d2["actions"]["retry"] is False
        reason = d2["action_reasons"]["retry"]
        assert "2/2" in reason
        assert "INDEX_EXECUTION_FAILED" in reason

        # Retry #2 -> rejected with HTTP 409 INDEX_RETRY_EXHAUSTED
        r2 = _operate(client, job_id, "retry")
        assert r2.status_code == 409, r2.text
        body = r2.json()
        detail_err = body.get("detail") or body.get("error") or {}
        assert detail_err.get("code") == "INDEX_RETRY_EXHAUSTED"
        assert "2/2" in str(detail_err.get("message") or "")


def test_ac3_different_error_code_resets_consecutive_failures(index_runtime, monkeypatch):
    """AC3：不同错误码重置同因连续失败计数，成功后归零。"""
    monkeypatch.setenv("GW_INDEX_JOB_MAX_RETRY_FAILURES", "2")
    _write_png(index_runtime / "two.png", "two")

    orig_scan = jobs.IndexJobs._scan
    stage = {"n": 0}

    def staged_scan(self, *args, **kwargs):
        stage["n"] += 1
        if stage["n"] == 1:
            jobs._error(503, "INDEX_ERR_A", "err a")
        if stage["n"] == 2:
            jobs._error(503, "INDEX_ERR_B", "err b")
        return orig_scan(self, *args, **kwargs)

    monkeypatch.setattr(jobs.IndexJobs, "_scan", staged_scan)

    with TestClient(create_app()) as client:
        created = _submit(client, "qin723-ac3-diff")
        assert created.status_code == 202
        job_id = created.json()["job_id"]

        d1 = _wait_detail(client, job_id)
        assert d1["job"]["status"] == "failed"
        assert d1["job"]["consecutive_failures"] == 1
        assert d1["job"]["last_failure_code"] == "INDEX_ERR_A"

        r1 = _operate(client, job_id, "retry")
        assert r1.status_code in (200, 202), r1.text
        d2 = _wait_detail(client, job_id)
        assert d2["job"]["status"] == "failed"
        assert d2["job"]["consecutive_failures"] == 1
        assert d2["job"]["last_failure_code"] == "INDEX_ERR_B"
        assert d2["actions"]["retry"] is True

        r2 = _operate(client, job_id, "retry")
        assert r2.status_code in (200, 202), r2.text
        d3 = _wait_detail(client, job_id)
        assert d3["job"]["status"] == "succeeded"
        assert d3["job"]["consecutive_failures"] == 0
        assert d3["job"]["last_failure_code"] is None


def test_ac3_cancel_and_interrupted_do_not_consume_retry_cap(index_runtime, monkeypatch):
    """AC3：人工取消与服务重启/富化中断不消耗 retry 次数，可连续重试超过上限。"""
    monkeypatch.setenv("GW_INDEX_JOB_MAX_RETRY_FAILURES", "2")
    _write_png(index_runtime / "three.png", "three")

    entered = threading.Event()
    release = threading.Event()
    orig_scan = jobs.IndexJobs._scan

    def blocking_scan(self, *args, **kwargs):
        entered.set()
        release.wait(timeout=10)
        return orig_scan(self, *args, **kwargs)

    monkeypatch.setattr(jobs.IndexJobs, "_scan", blocking_scan)

    with TestClient(create_app()) as client:
        created = _submit(client, "qin723-ac3-cancel-loop")
        assert created.status_code == 202
        job_id = created.json()["job_id"]

        # Cancel & retry 3 consecutive times (> cap of 2)
        for _ in range(3):
            assert entered.wait(timeout=10)
            c = _operate(client, job_id, "cancel")
            assert c.status_code in (200, 202), c.text
            release.set()
            d = _wait_detail(client, job_id)
            assert d["job"]["status"] == "cancelled"
            assert d["actions"]["retry"] is True
            assert int(d["job"].get("consecutive_failures") or 0) == 0

            entered.clear()
            release.clear()
            r = _operate(client, job_id, "retry")
            assert r.status_code in (200, 202), r.text

        # Let final attempt succeed
        release.set()
        d_final = _wait_detail(client, job_id)
        assert d_final["job"]["status"] == "succeeded"

        # Also verify interrupted job with consecutive_failures >= limit is still retryable
        mgr = jobs._default
        assert mgr is not None
        ok, reason, code = mgr._retry_eligibility(
            {
                "status": "interrupted",
                "error_code": "INDEX_PROCESS_INTERRUPTED",
                "max_attempts": 2,
                "consecutive_failures": 5,
                "last_failure_code": "INDEX_EXECUTION_FAILED",
            }
        )
        assert ok is True
        assert reason is None
        assert code is None


def test_ac3_legacy_job_json_cold_read_and_max_attempts_snapshot(index_runtime, monkeypatch):
    """AC3：max_attempts 在提交时快照；旧任务 JSON 缺新字段时冷读兼容默认上限 5。"""
    monkeypatch.setenv("GW_INDEX_JOB_MAX_RETRY_FAILURES", "3")
    _write_png(index_runtime / "four.png", "four")

    def boom(self, *args, **kwargs):
        raise RuntimeError("boom")

    monkeypatch.setattr(jobs.IndexJobs, "_scan", boom)

    with TestClient(create_app()) as client:
        created = _submit(client, "qin723-ac3-snap")
        assert created.status_code == 202
        job_id = created.json()["job_id"]
        d1 = _wait_detail(client, job_id)
        assert d1["job"]["max_attempts"] == 3

        # Change env after submission; existing job keeps snapshot 3
        monkeypatch.setenv("GW_INDEX_JOB_MAX_RETRY_FAILURES", "1")
        d2 = _read_detail(client, job_id)
        assert d2["job"]["max_attempts"] == 3
        assert d2["actions"]["retry"] is True

        # Strip new fields from persisted job JSON on disk to simulate pre-QIN-723 legacy state
        mgr = jobs._default
        assert mgr is not None
        state_path = storage.file_for(mgr.store.namespace)
        raw = json.loads(state_path.read_text(encoding="utf-8"))
        for key in ("max_attempts", "consecutive_failures", "last_failure_code", "_scan_checkpoint"):
            raw["jobs"][job_id].pop(key, None)
        state_path.write_text(json.dumps(raw), encoding="utf-8")
        # Reset cache to force cold read
        mgr.store.invalidate_cache()

        d3 = _read_detail(client, job_id)
        assert d3["job"]["status"] == "failed"
        assert d3["actions"]["retry"] is True


def test_ac3_dispatch_executor_unavailable_counts_failure(index_runtime, monkeypatch):
    """AC3：_dispatch 执行器不可用导致的失败同样计入同因连续失败计数。"""
    monkeypatch.setenv("GW_INDEX_JOB_MAX_RETRY_FAILURES", "2")
    _write_png(index_runtime / "five.png", "five")

    with TestClient(create_app()) as client:
        # Ensure manager is initialized
        client.get(f"{BASE}/workspace-jobs", headers=AUTH)
        mgr = jobs._default
        assert mgr is not None

        def broken_submit(*_args, **_kwargs):
            raise RuntimeError("executor closed")

        monkeypatch.setattr(mgr.executor, "submit", broken_submit)

        created = _submit(client, "qin723-ac3-dispatch")
        assert created.status_code == 202
        job_id = created.json()["job_id"]

        d1 = _read_detail(client, job_id)
        assert d1["job"]["status"] == "failed"
        assert d1["job"]["error_code"] == "INDEX_EXECUTOR_UNAVAILABLE"
        assert d1["job"]["consecutive_failures"] == 1
        assert d1["job"]["last_failure_code"] == "INDEX_EXECUTOR_UNAVAILABLE"
def test_b1_enrich_cancel_immediate_retry_cross_thread_keeps_counts_and_no_fallback(
    index_runtime, monkeypatch
):
    """B1：取消富化后立即 retry（跨线程写连接缓存），保留前序 indexed 基数且不静默回退 _commit_items。"""
    _write_png(index_runtime / "a.png", "a")
    _write_png(index_runtime / "b.png", "b")

    enrich_entered = threading.Event()
    release_attempt1 = threading.Event()
    orig_enrich = jobs.IndexJobs._enrich
    orig_commit_items = jobs.IndexJobs._commit_items
    non_update_commit_items_calls = 0

    def wrapped_enrich(self, job, *args, **kwargs):
        if job.get("attempt") == 1:
            enrich_entered.set()
            release_attempt1.wait(timeout=5.0)
        return orig_enrich(self, job, *args, **kwargs)

    def spy_commit_items(self, job, files, generation_stats=None, options=None, **kwargs):
        nonlocal non_update_commit_items_calls
        if not (isinstance(options, dict) and options.get("update_only")):
            non_update_commit_items_calls += 1
        return orig_commit_items(
            self, job, files, generation_stats, options, **kwargs
        )

    monkeypatch.setattr(jobs.IndexJobs, "_enrich", wrapped_enrich)
    monkeypatch.setattr(jobs.IndexJobs, "_commit_items", spy_commit_items)

    with TestClient(create_app()) as client:
        created = _submit(client, "qin723-b1-cross-thread", hash_files=True)
        assert created.status_code == 202
        job_id = created.json()["job_id"]
        assert enrich_entered.wait(timeout=10.0)

        cancel_res = _operate(client, job_id, "cancel")
        assert cancel_res.status_code == 200
        d_cancelled = _wait_detail(client, job_id)
        assert d_cancelled["job"]["status"] == "cancelled"

        # 不等 attempt 1 线程退出，立即发起 retry，迫使另一线程接单触发跨线程写连接缓存场景
        retry_res = _operate(client, job_id, "retry")
        assert retry_res.status_code == 200
        try:
            d_final = _wait_detail(client, job_id)
        finally:
            release_attempt1.set()

        assert d_final["job"]["status"] == "succeeded"
        assert d_final["job"]["result"]["indexed"] == 2
        assert d_final["job"]["result"]["scanned"] == 2
        assert non_update_commit_items_calls == 0


def test_b2_baseline_hit_backfills_missing_fingerprint_and_lut(
    index_runtime, monkeypatch
):
    """B2：基线命中但旧记录缺 content_fingerprint / metadata.lut 时，重扫补齐落盘且二次重扫零重算。"""
    _write_png(index_runtime / "pic.png", "pic")
    _write_cube(index_runtime / "look.cube", "Look")

    with TestClient(create_app()) as client:
        c1 = _submit(client, "qin723-b2-init", hash_files=True)
        assert c1.status_code == 202
        d1 = _wait_detail(client, c1.json()["job_id"])
        assert d1["job"]["status"] == "succeeded"
        assert d1["job"]["result"]["indexed"] == 2

        # 模拟旧库记录：保留相同 scan_version，删除 PNG 的 content_fingerprint 与 .cube 的 metadata.lut
        def _strip_fields(state):
            for rec in (state.get("assets") or {}).values():
                if not isinstance(rec, dict):
                    continue
                rel = str(rec.get("canonical_relpath") or "")
                if rel.endswith("pic.png"):
                    rec.pop(jobs.CONTENT_FINGERPRINT_FIELD, None)
                elif rel.endswith("look.cube"):
                    meta = rec.get("metadata")
                    if isinstance(meta, dict):
                        meta.pop("lut", None)

        repo.state().mutate(_strip_fields)

        fp_paths: list[str] = []
        lut_calls = 0
        orig_fp = jobs.IndexJobs._content_fingerprint
        from gw.asset_registry import lut_cube

        orig_lut = lut_cube.parse_lut_cube_file

        def spy_fp(self, job_id, attempt, path, info):
            fp_paths.append(path.name)
            return orig_fp(self, job_id, attempt, path, info)

        def spy_lut(path):
            nonlocal lut_calls
            lut_calls += 1
            return orig_lut(path)

        monkeypatch.setattr(jobs.IndexJobs, "_content_fingerprint", spy_fp)
        monkeypatch.setattr(lut_cube, "parse_lut_cube_file", spy_lut)

        # 第一次重扫：应补齐落盘且 updated == 2
        c2 = _submit(client, "qin723-b2-backfill", hash_files=True)
        assert c2.status_code == 202
        d2 = _wait_detail(client, c2.json()["job_id"])
        assert d2["job"]["status"] == "succeeded"
        assert d2["job"]["result"]["updated"] == 2
        assert fp_paths == ["pic.png"]
        assert lut_calls == 1

        snap = repo.readonly_registry_snapshot()
        assets_by_rel = {
            str(r.get("canonical_relpath") or ""): r
            for r in (snap.get("assets") or {}).values()
            if isinstance(r, dict)
        }
        assert assets_by_rel["pic.png"].get(jobs.CONTENT_FINGERPRINT_FIELD)
        assert isinstance(
            (assets_by_rel["look.cube"].get("metadata") or {}).get("lut"), dict
        )

        # 第二次重扫：已补齐，应零重算、零更新
        fp_paths.clear()
        lut_calls = 0
        c3 = _submit(client, "qin723-b2-steady", hash_files=True)
        assert c3.status_code == 202
        d3 = _wait_detail(client, c3.json()["job_id"])
        assert d3["job"]["status"] == "succeeded"
        assert d3["job"]["result"]["updated"] == 0
        assert fp_paths == []
        assert lut_calls == 0


def test_qin735_ac1_same_root_reindex_reuses_active_job(index_runtime, monkeypatch):
    """QIN-735 AC1：同 owner 同 request_digest 已有在途 reindex 时，新幂等键直接复用。"""
    source_root = index_runtime
    _write_png(source_root / "a.png", "a")
    gate = threading.Event()
    entered = threading.Event()
    orig_scan = jobs.IndexJobs._scan

    def blocked_scan(self, *args, **kwargs):
        entered.set()
        gate.wait(timeout=10)
        return orig_scan(self, *args, **kwargs)

    monkeypatch.setattr(jobs.IndexJobs, "_scan", blocked_scan)
    with TestClient(create_app()) as client:
        first = _submit(client, "qin735-dup-1", hash_files=True)
        assert first.status_code == 202, first.text
        assert entered.wait(timeout=10)
        second = _submit(client, "qin735-dup-2", hash_files=True)
        assert second.status_code == 202, second.text
        assert second.json()["job_id"] == first.json()["job_id"]
        # 不同 request_digest（如 max_files 不同）仍独立入队
        third = _submit(client, "qin735-dup-3", hash_files=True, max_files=249999)
        assert third.status_code == 202, third.text
        assert third.json()["job_id"] != first.json()["job_id"]
        gate.set()
        done = _wait_detail(client, first.json()["job_id"])
        assert done["job"]["status"] == "succeeded"
        done3 = _wait_detail(client, third.json()["job_id"])
        assert done3["job"]["status"] == "succeeded"


def test_qin735_ac2_enrich_only_revision_keeps_list_cursor_valid(index_runtime):
    """QIN-735 AC2：enrich-only 递增不使列表分页游标失效，常规改动仍触发 409。"""
    raw = repo.state().read()
    raw["revision"] = 10
    raw["enrich_only_revisions"] = 0
    raw["assets"] = {
        f"ast_{i:04d}": {
            "asset_id": f"ast_{i:04d}",
            "id": f"ast_{i:04d}",
            "name": f"img_{i:02d}.png",
            "kind": "image",
            "root_id": "root_test",
            "canonical_relpath": f"img_{i:02d}.png",
            "display_path": f"img_{i:02d}.png",
            "modified_at": f"2026-12-22T00:00:{i:02d}Z",
            "created_at": f"2026-12-22T00:00:{i:02d}Z",
            "updated_at": f"2026-12-22T00:00:{i:02d}Z",
        }
        for i in range(1, 5)
    }
    repo.state().write(raw)
    page1 = repo.list_assets(
        limit=2, offset=0, query=None, kind=None, archived=False, sort="newest"
    )
    cursor = page1["next_cursor"]
    assert cursor

    # 模拟后台 enrich-only 写回：revision + 1 且 enrich_only_revisions + 1
    def enrich_update(state):
        repo._bump(state)
        state["enrich_only_revisions"] = int(state.get("enrich_only_revisions", 0) or 0) + 1

    repo.state().mutate(enrich_update)
    page2 = repo.list_assets(
        limit=2,
        offset=0,
        query=None,
        kind=None,
        archived=False,
        sort="newest",
        cursor=cursor,
    )
    assert len(page2["items"]) == 2
    assert page2["revision"] == 11

    # 模拟常规集合改动：仅 revision + 1，应返回 409 VERSION_CONFLICT
    repo.state().mutate(lambda state: repo._bump(state))
    with pytest.raises(repo.CleanroomException) as exc_info:
        repo.list_assets(
            limit=2,
            offset=0,
            query=None,
            kind=None,
            archived=False,
            sort="newest",
            cursor=cursor,
        )
    assert exc_info.value.status_code == 409
    assert exc_info.value.code == "VERSION_CONFLICT"


def test_qin735_ac3_progress_flush_skips_fsync(index_runtime, monkeypatch):
    """QIN-735 AC3：进度落盘节流为 200/1.0s 且 save_ephemeral 不调用 os.fsync。"""
    assert jobs.PROGRESS_BATCH_SIZE == 200
    assert jobs.PROGRESS_MIN_INTERVAL_SECONDS == 1.0

    fsync_calls = 0
    orig_fsync = os.fsync

    def spy_fsync(fd):
        nonlocal fsync_calls
        fsync_calls += 1
        return orig_fsync(fd)

    monkeypatch.setattr(storage.os, "fsync", spy_fsync)
    storage.save_ephemeral("registry_index_jobs", {"sequence": 1, "jobs": {}, "keys": {}})
    assert fsync_calls == 0
    assert json.loads(storage.file_for("registry_index_jobs").read_text("utf-8"))["sequence"] == 1

    storage.save("registry_index_jobs", {"sequence": 2, "jobs": {}, "keys": {}})
    assert fsync_calls == 1


def test_qin813_ac1_cancel_during_inflight_batch_commit_waits_and_persists_cold_read(
    index_runtime, monkeypatch
):
    """QIN-813 AC1：SQLite 批提交退出后、检查点落盘前窗口收到 cancel 须等待落盘，冷读与续扫不倒挂。"""
    monkeypatch.setenv("GW_INDEX_SCAN_BATCH_SIZE", "5")
    for idx in range(10):
        _write_png(index_runtime / f"qin813_{idx:03d}.png", f"qin813-{idx}")

    checkpoint_entered = threading.Event()
    release_checkpoint = threading.Event()
    orig_record_cp = jobs.IndexJobs._record_incremental_batch_checkpoint
    cp_calls = 0

    def hooked_record_cp(self, *args, **kwargs):
        nonlocal cp_calls
        cp_calls += 1
        if cp_calls == 1:
            checkpoint_entered.set()
            release_checkpoint.wait(timeout=10.0)
        return orig_record_cp(self, *args, **kwargs)

    monkeypatch.setattr(
        jobs.IndexJobs, "_record_incremental_batch_checkpoint", hooked_record_cp
    )

    with TestClient(create_app()) as client:
        created = _submit(client, "qin813-ac1-inflight-cancel", hash_files=True)
        assert created.status_code == 202, created.text
        job_id = created.json()["job_id"]

        assert checkpoint_entered.wait(timeout=10.0), "首个增量批提交后未进入检查点落盘窗口"
        # SQLite 批事务已退出且释放注册表锁，此时提前读取 expected_version 并确认检查点尚未落盘。
        before_cancel = _read_detail(client, job_id)["job"]
        expected_version = before_cancel["version"]
        assert int(before_cancel["progress"]["scanned"]) == 0, before_cancel

        cancel_result: dict[str, object] = {}
        cancel_done = threading.Event()

        def _do_cancel():
            try:
                cancel_result["resp"] = client.post(
                    f"{BASE}/workspace-jobs/{job_id}/cancel",
                    headers=AUTH,
                    json={"expected_version": expected_version},
                )
            finally:
                cancel_done.set()

        cancel_thread = threading.Thread(target=_do_cancel, daemon=True)
        cancel_thread.start()
        # 在途检查点尚未释放前，operate("cancel") 必须阻塞等待，不得抢先写入 scanned=0 的取消态。
        assert not cancel_done.wait(timeout=0.25), "cancel 在检查点落盘窗口未完成前不应提前返回"

        release_checkpoint.set()
        assert cancel_done.wait(timeout=10.0), "cancel 在检查点落盘释放后未及时完成"
        cancel_thread.join(timeout=5.0)

        resp = cancel_result["resp"]
        assert resp.status_code in (200, 202), resp.text
        cancelled_job = resp.json()["job"]
        assert cancelled_job["status"] == "cancelled", cancelled_job
        assert int(cancelled_job["progress"]["scanned"]) >= 5, cancelled_job

        # 独立冷读实例验证持久化状态盘与 SQLite 真实已提交批次一致，不依赖内存残留。
        cold_mgr = jobs.IndexJobs()
        try:
            cold_raw = cold_mgr.store.read()["jobs"][job_id]
            assert cold_raw["status"] == "cancelled", cold_raw
            assert int(cold_raw["scanned"]) >= 5, cold_raw
            cp = cold_raw.get("_scan_checkpoint") or {}
            assert int(cp.get("committed_batches") or 0) >= 1, cp
            assert int(cp.get("committed_indexed") or 0) >= 5, cp

            # 乱序旧代际写入必须被拒绝，不得污染新 attempt。
            stale_res = {"indexed": 99, "updated": 0}
            assert (
                cold_mgr._record_incremental_batch_checkpoint(
                    job_id,
                    int(cold_raw["attempt"]) + 99,
                    stale_res,
                    scanned_count=999,
                )
                is False
            )
            assert int(cold_mgr.store.read()["jobs"][job_id]["scanned"]) == int(
                cold_raw["scanned"]
            )
        finally:
            cold_mgr.shutdown()


def test_qin813_ac1_cancel_roots_during_inflight_batch_commit_waits_and_persists_cold_read(
    index_runtime, monkeypatch
):
    """QIN-813 AC1：cancel_roots 在 SQLite 批提交完成、检查点尚未落盘窗口并发触发时须线性化等待。"""
    monkeypatch.setenv("GW_INDEX_SCAN_BATCH_SIZE", "5")
    for idx in range(10):
        _write_png(index_runtime / f"qin813_root_{idx:03d}.png", f"qin813-root-{idx}")

    checkpoint_entered = threading.Event()
    release_checkpoint = threading.Event()
    orig_record_cp = jobs.IndexJobs._record_incremental_batch_checkpoint
    cp_calls = 0

    def hooked_record_cp(self, *args, **kwargs):
        nonlocal cp_calls
        cp_calls += 1
        if cp_calls == 1:
            checkpoint_entered.set()
            release_checkpoint.wait(timeout=10.0)
        return orig_record_cp(self, *args, **kwargs)

    monkeypatch.setattr(
        jobs.IndexJobs, "_record_incremental_batch_checkpoint", hooked_record_cp
    )

    with TestClient(create_app()) as client:
        created = _submit(client, "qin813-ac1-inflight-cancel-roots", hash_files=True)
        assert created.status_code == 202, created.text
        job_id = created.json()["job_id"]

        assert checkpoint_entered.wait(timeout=10.0), "首个增量批提交后未进入检查点落盘窗口"
        mgr = jobs._default
        assert mgr is not None
        raw_before = mgr.store.read()["jobs"][job_id]
        root_ids = list((raw_before.get("_request") or {}).get("roots") or [])
        assert root_ids, raw_before

        cancel_result: dict[str, object] = {}
        cancel_done = threading.Event()

        def _do_cancel_roots():
            try:
                cancel_result["ids"] = mgr.cancel_roots(root_ids=root_ids)
            finally:
                cancel_done.set()

        cancel_thread = threading.Thread(target=_do_cancel_roots, daemon=True)
        cancel_thread.start()
        assert not cancel_done.wait(timeout=0.25), "cancel_roots 在检查点落盘窗口未完成前不应提前返回"

        release_checkpoint.set()
        assert cancel_done.wait(timeout=10.0), "cancel_roots 在检查点落盘释放后未及时完成"
        cancel_thread.join(timeout=5.0)
        assert job_id in (cancel_result.get("ids") or []), cancel_result

        cold_mgr = jobs.IndexJobs()
        try:
            cold_raw = cold_mgr.store.read()["jobs"][job_id]
            assert cold_raw["status"] == "cancelled", cold_raw
            assert cold_raw.get("error_code") == "INDEX_ROOT_REMOVED", cold_raw
            assert int(cold_raw["scanned"]) >= 5, cold_raw
            cp = cold_raw.get("_scan_checkpoint") or {}
            assert int(cp.get("committed_batches") or 0) >= 1, cp
            assert int(cp.get("committed_indexed") or 0) >= 5, cp
        finally:
            cold_mgr.shutdown()


def test_qin813_ac1_checkpoint_persistent_oserror_converges_failed_without_file_error(
    index_runtime, monkeypatch
):
    """QIN-813 AC1：增量批检查点落盘持续 OSError 重试耗尽后须以 INDEX_CHECKPOINT_SAVE_FAILED 收敛，不得误吞为文件不可读。"""
    monkeypatch.setenv("GW_INDEX_SCAN_BATCH_SIZE", "5")
    for idx in range(10):
        _write_png(index_runtime / f"qin813_fail_{idx:03d}.png", f"qin813-fail-{idx}")

    orig_save = jobs.IndexJobs._save
    cp_save_calls = 0

    def failing_cp_save(self, job_obj):
        nonlocal cp_save_calls
        if (
            isinstance(job_obj, dict)
            and isinstance(job_obj.get("_scan_checkpoint"), dict)
            and int(job_obj["_scan_checkpoint"].get("committed_batches") or 0) >= 1
            and job_obj.get("status") not in jobs.TERMINAL
        ):
            cp_save_calls += 1
            raise PermissionError("simulated persistent checkpoint save lock")
        return orig_save(self, job_obj)

    monkeypatch.setattr(jobs.IndexJobs, "_save", failing_cp_save)

    with TestClient(create_app()) as client:
        created = _submit(client, "qin813-ac1-cp-persistent-fail", hash_files=True)
        assert created.status_code == 202, created.text
        job_id = created.json()["job_id"]
        detail = _wait_detail(client, job_id)["job"]
        assert cp_save_calls == 4, cp_save_calls
        assert detail["status"] == "failed", detail
        assert detail.get("error_code") == "INDEX_CHECKPOINT_SAVE_FAILED", detail
        assert int(detail["progress"]["error_count"]) == 0, detail
        assert int(detail["progress"]["scanned"]) < 10, detail


def test_qin813_ac1_checkpoint_save_retries_transient_oserror(index_runtime, monkeypatch):
    """QIN-813 AC1：增量批检查点落盘遇瞬时 OSError 应有限重试成功，不静默丢计数。"""
    _write_png(index_runtime / "retry_save.png", "retry-save")

    with TestClient(create_app()) as client:
        created = _submit(client, "qin813-ac1-save-retry", hash_files=False)
        assert created.status_code == 202, created.text
        job_id = created.json()["job_id"]
        _wait_detail(client, job_id)

        mgr = jobs._default
        assert mgr is not None
        raw_job = mgr.store.read()["jobs"][job_id]
        attempt = int(raw_job["attempt"])
        prev_scanned = int(raw_job.get("scanned") or 0)

        orig_save = mgr._save
        save_attempts = 0

        def flaky_save(job_obj):
            nonlocal save_attempts
            save_attempts += 1
            if save_attempts == 1:
                raise PermissionError("simulated transient lock")
            return orig_save(job_obj)

        monkeypatch.setattr(mgr, "_save", flaky_save)
        batch_res = {"indexed": 3, "updated": 1}
        recorded = mgr._record_incremental_batch_checkpoint(
            job_id,
            attempt,
            batch_res,
            batch_item_count=4,
            scanned_count=prev_scanned + 4,
            roots_fingerprint="fp-retry",
        )
        assert recorded is True
        assert save_attempts == 2
        assert batch_res.get("_checkpoint_recorded") is True
        reloaded = mgr.store.read()["jobs"][job_id]
        assert int(reloaded["scanned"]) == prev_scanned + 4
        assert int(reloaded["_scan_checkpoint"]["committed_indexed"]) >= 3
