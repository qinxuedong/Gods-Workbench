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

"""QIN-781：B2 enrich 断点续跑与中断可观测性回归。

票面 AC：
- AC1：同一任务续跑带入上一趟水位，``done`` 不倒退、``pending`` 不回升；
  指纹或总数变化时显式归零并在 ``resume.reason`` 标注原因；
- AC2：``reused`` / ``computed`` 拆分记录，``reuse_ratio`` 可观测；
- AC3：中断现场 ``interrupt_detail``（原因、最后进展时间、心跳停滞秒数、
  退出时水位）在 stalled / exception / process_exit 路径都必须落盘，
  并输出一行不含本地路径的生命周期日志；
- AC4：retry 额度统一走 ``evaluate_retry_quota``：中断/取消不消耗失败额度，
  ``attempt`` 高于 ``max_attempts`` 仍可续跑；``detail()`` 暴露
  ``retry_eligible`` 与 ``attempts_remaining``；查重任务共用同一判定。
"""

import logging
import time
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from gw.api.app import create_app
from gw.asset_registry import dedup_confirm
from gw.asset_registry import index_jobs as jobs
from gw.asset_registry import repository as repo

BASE = "/api/asset-registry"
AUTH = {"Authorization": "Bearer qin781-owner", "X-User-Role": "editor"}


@pytest.fixture(autouse=True)
def index_runtime(tmp_path, monkeypatch):
    root = tmp_path / "sources"
    root.mkdir()
    monkeypatch.setenv("GW_AUTH_MODE", "local")
    monkeypatch.setenv("GW_DATA_DIR", str(tmp_path / "gw-data"))
    monkeypatch.setenv("GW_ALLOWED_ROOTS", str(root))
    monkeypatch.delenv("GW_INDEX_ENRICH_CONCURRENCY", raising=False)
    if jobs._default:
        jobs._default.shutdown()
    jobs._default = None
    yield root
    if jobs._default:
        jobs._default.shutdown()
    jobs._default = None


def _read_detail(client, job_id):
    return client.get(f"{BASE}/workspace-jobs/{job_id}", headers=AUTH).json()


def _wait_detail(client, job_id, deadline_seconds=30):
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


def _make_files(root, names):
    for index, name in enumerate(names):
        (root / name).write_bytes(f"qin-781 payload {index}".encode())


# ---------------------------------------------------------------------------
# AC1 / AC2：水位线与复用/计算拆分（纯函数 + 摘要构造）
# ---------------------------------------------------------------------------
def test_ac1_ac2_reused_units_deduct_carry_before_counting_done():
    summary = {
        "total": 10,
        "done": 3,
        "failed": 0,
        "skipped": 0,
        "reused": 0,
        "computed": 0,
        "pending": 7,
    }
    carry = 2
    # 两次复用命中落在上一趟水位内：只抵扣 carry，不重复累加 done。
    carry = jobs._enrich_record_reused(summary, carry, skipped=True)
    assert (summary["done"], summary["reused"], summary["skipped"], carry) == (3, 1, 1, 1)
    carry = jobs._enrich_record_reused(summary, carry, skipped=True)
    assert (summary["done"], summary["reused"], summary["skipped"], carry) == (3, 2, 2, 0)
    # 第三次复用超出水位：按新增完成累加 done。
    carry = jobs._enrich_record_reused(summary, carry, skipped=False)
    assert (summary["done"], summary["reused"], summary["skipped"], carry) == (4, 3, 2, 0)
    assert summary["pending"] == 6


def test_ac1_build_summary_resumes_watermark_and_resets_when_scope_changes(index_runtime):
    svc = jobs.IndexJobs()
    try:
        job_id = "job_qin781_watermark"
        base_job = {
            "job_id": job_id,
            "attempt": 1,
            "status": "interrupted",
            "phase": "interrupted",
            "_fingerprint": "fp-a",
            "enrich": {
                "total": 10,
                "done": 5,
                "failed": 1,
                "skipped": 2,
                "attempt": 1,
                "roots_fingerprint": "fp-a",
                "last_progress_at": "2026-12-24T00:00:00Z",
                "watermark": {
                    "done": 5,
                    "failed": 1,
                    "skipped": 2,
                    "attempt": 1,
                    "total": 10,
                    "updated_at": "2026-12-24T00:00:00Z",
                },
            },
        }
        svc.store.mutate(
            lambda raw: raw.setdefault("jobs", {}).__setitem__(job_id, dict(base_job))
        )

        resumed = svc._build_enrich_summary(job_id, 10, 2)
        assert resumed["resume"]["mode"] == "resumed"
        assert resumed["resume"]["from_attempt"] == 1
        assert resumed["resume"]["carried_done"] == 5
        assert resumed["resume"]["reason"] == "retry_resume"
        assert (resumed["done"], resumed["failed"], resumed["pending"]) == (5, 1, 4)
        assert resumed["attempt"] == 2
        assert resumed["watermark"]["attempt"] == 2
        assert resumed["watermark"]["done"] == 5
        # carried 是水位余量，与 done 独立记账。
        assert resumed["reused"] == 0 and resumed["computed"] == 0

        # 扫根指纹变化：明确归零，不携带旧水位。
        svc.store.mutate(
            lambda raw: raw["jobs"][job_id].__setitem__("_fingerprint", "fp-b")
        )
        changed_roots = svc._build_enrich_summary(job_id, 10, 3)
        assert changed_roots["resume"]["mode"] == "reset"
        assert changed_roots["resume"]["reason"] == "roots_changed"
        assert changed_roots["resume"]["carried_done"] == 0
        assert changed_roots["done"] == 0 and changed_roots["pending"] == 10

        # 单位总数变化：同样归零。
        svc.store.mutate(
            lambda raw: raw["jobs"][job_id].__setitem__("_fingerprint", "fp-a")
        )
        changed_total = svc._build_enrich_summary(job_id, 12, 4)
        assert changed_total["resume"]["mode"] == "reset"
        assert changed_total["resume"]["reason"] == "total_changed"
        assert changed_total["done"] == 0 and changed_total["pending"] == 12

        # 没有历史水位：首次富化。
        svc.store.mutate(lambda raw: raw["jobs"][job_id].pop("enrich", None))
        fresh = svc._build_enrich_summary(job_id, 10, 5)
        assert fresh["resume"]["mode"] == "fresh"
        assert fresh["resume"]["reason"] == "first_pass"
        assert fresh["done"] == 0 and fresh["pending"] == 10
        assert fresh["watermark"]["attempt"] == 5
    finally:
        svc.shutdown()


# ---------------------------------------------------------------------------
# AC1 / AC2 / AC3：stalled 中断现场 + retry 续跑水位与复用拆分
# ---------------------------------------------------------------------------
def test_ac1_ac2_ac3_stalled_then_retry_keeps_watermark_and_records_split(
    index_runtime, monkeypatch
):
    monkeypatch.setattr(jobs, "ENRICH_STALL_SECONDS", 0.5)
    _make_files(index_runtime, ["fast.bin", "slow.bin"])
    state = {"slow": True}
    original = jobs.IndexJobs._enrich_hash_value
    logged = []
    original_log = jobs._log_enrich_interrupt

    def spy_log(job_id, detail):
        logged.append(detail)
        original_log(job_id, detail)

    monkeypatch.setattr(jobs, "_log_enrich_interrupt", spy_log)

    def gated(self, task, job_id, attempt):
        if state["slow"] and Path(task["path"]).name == "slow.bin":
            # 真卡死：单条目超过看门狗阈值且完全不上报心跳。
            time.sleep(1.2)
        return original(self, task, job_id, attempt)

    monkeypatch.setattr(jobs.IndexJobs, "_enrich_hash_value", gated)

    with TestClient(create_app()) as client:
        created = _submit(client, "qin-781-stalled", hash_files=True)
        assert created.status_code == 202, created.text
        job_id = created.json()["job_id"]
        detail = _wait_detail(client, job_id)

        job = detail["job"]
        assert job["status"] == "interrupted", job
        assert job["error_code"] == "INDEX_ENRICH_INTERRUPTED"
        enrich = job["enrich"]
        # AC1：中断落水位（done >= 1 且带 attempt/total）。
        assert enrich["watermark"]["done"] == enrich["done"] >= 1, enrich
        assert enrich["watermark"]["attempt"] == 1
        assert enrich["watermark"]["total"] == 2
        assert enrich["last_progress_at"]
        assert enrich["pending"] == 2 - enrich["done"] - enrich["failed"]
        # AC3：中断现场。
        interrupt = enrich["interrupt_detail"]
        assert interrupt["reason"] == "stalled", interrupt
        assert interrupt["raw_reason"] == "stalled"
        assert interrupt["phase"] == "enriching"
        assert interrupt["attempt"] == 1
        assert interrupt["done_at_exit"] == enrich["done"]
        assert interrupt["last_progress_at"]
        assert isinstance(interrupt["heartbeat_age_seconds"], float)
        assert interrupt["heartbeat_age_seconds"] >= 0
        assert logged and logged[-1]["reason"] == "stalled", logged
        assert "fast.bin" not in str(logged[-1])
        # AC4：detail 暴露重试资格与剩余额度。
        assert detail["actions"]["retry"] is True
        assert detail["retry_eligible"] is True
        assert detail["attempts_remaining"] == 5
        done_at_interrupt = enrich["done"]
        pending_at_interrupt = enrich["pending"]

        state["slow"] = False
        retried = client.post(
            f"{BASE}/workspace-jobs/{job_id}/retry",
            headers=AUTH,
            json={"expected_version": job["version"]},
        )
        assert retried.status_code == 200, retried.text
        resumed_detail = _wait_detail(client, job_id)
        resumed = resumed_detail["job"]

    assert resumed["status"] == "succeeded", resumed
    enrich = resumed["enrich"]
    assert resumed_detail["retry_eligible"] is False
    assert resumed_detail["attempts_remaining"] == 5
    # AC1：水位带入本趟，done 不倒退、pending 不回升。
    assert enrich["resume"]["mode"] == "resumed", enrich["resume"]
    assert enrich["resume"]["from_attempt"] == 1
    assert enrich["resume"]["carried_done"] == done_at_interrupt
    assert enrich["done"] == 2
    assert enrich["done"] >= done_at_interrupt
    assert enrich["pending"] == 0
    assert enrich["pending"] <= pending_at_interrupt
    assert enrich["watermark"]["done"] == 2
    assert enrich["watermark"]["attempt"] == 2
    # AC2：reused / computed 拆分。
    assert enrich["skipped"] >= 1, enrich
    assert enrich["reused"] >= 1, enrich
    assert enrich["computed"] == 1, enrich
    assert enrich["reuse_ratio"] == round(
        enrich["reused"] / (enrich["reused"] + enrich["computed"]), 4
    )
    assert enrich["reuse_ratio"] > 0
    assert all(asset.get("sha256") for asset in repo.state().read()["assets"].values())


# ---------------------------------------------------------------------------
# AC3：异常中断与进程退出的现场
# ---------------------------------------------------------------------------
def test_ac3_enrich_exception_records_interrupt_detail(index_runtime, monkeypatch):
    _make_files(index_runtime, ["boom.bin"])
    logged = []
    original_log = jobs._log_enrich_interrupt
    monkeypatch.setattr(
        jobs,
        "_log_enrich_interrupt",
        lambda job_id, detail: (logged.append(detail), original_log(job_id, detail)),
    )

    def boom(self, *_args, **_kwargs):
        raise RuntimeError("qin-781 enrich boom")

    monkeypatch.setattr(jobs.IndexJobs, "_enrich", boom)

    with TestClient(create_app()) as client:
        created = _submit(client, "qin-781-exception", hash_files=True)
        assert created.status_code == 202, created.text
        job_id = created.json()["job_id"]
        detail = _wait_detail(client, job_id)

    job = detail["job"]
    assert job["status"] == "interrupted", job
    assert job["error_code"] == "INDEX_ENRICH_INTERRUPTED"
    assert detail["actions"]["retry"] is True
    interrupt = job["enrich"]["interrupt_detail"]
    assert interrupt["reason"] == "exception", interrupt
    assert interrupt["raw_reason"] == "exception"
    assert interrupt["phase"] == "enriching"
    assert interrupt["attempt"] == 1
    assert interrupt["done_at_exit"] == 0
    assert logged and logged[-1]["reason"] == "exception", logged
    assert job["result"]["enrich"]["interrupt_detail"]["reason"] == "exception"
    assert job["enrich"]["interrupt_detail"]["reason"] == "exception"


def test_ac3_recover_process_exit_records_interrupt_detail(index_runtime):
    job_id = "job_qin781_recover"
    svc = jobs.IndexJobs()
    job = {
        "job_id": job_id,
        "attempt": 2,
        "status": "running",
        "phase": "enriching",
        "version": 3,
        "created_at": "2026-12-15T00:00:00Z",
        "updated_at": "2026-12-15T00:10:00Z",
        "_owner": "qin781-owner",
        "scanned": 1,
        "error_count": 0,
        "result": None,
        "error_code": None,
        "enrich": {"total": 3, "done": 1, "failed": 0, "skipped": 0, "pending": 2},
    }
    receipt = {
        "indexed": 1,
        "updated": 0,
        "scanned": 1,
        "revision": 1,
        "enrich_pending": True,
        "enrich": {
            "total": 3,
            "done": 1,
            "failed": 0,
            "skipped": 0,
            "pending": 2,
            "attempt": 2,
            "last_progress_at": "2026-12-15T00:10:00Z",
            "watermark": {
                "done": 1,
                "failed": 0,
                "skipped": 0,
                "attempt": 2,
                "total": 3,
                "updated_at": "2026-12-15T00:10:00Z",
            },
        },
    }
    try:
        svc.store.mutate(lambda raw: raw["jobs"].__setitem__(job_id, job))
        repo.state().mutate(
            lambda raw: raw.setdefault("index_job_receipts", {}).__setitem__(
                f"{job_id}:2", receipt
            )
        )

        svc._recover()

        restored = svc.store.read()["jobs"][job_id]
        assert restored["status"] == "interrupted", restored
        assert restored["error_code"] == "INDEX_ENRICH_INTERRUPTED"
        assert restored["status"] in jobs.ACTIONS["retry"]
        enrich = restored["result"]["enrich"]
        assert enrich["interrupted"] is True
        assert enrich["interrupt_reason"] == "process_exit"
        interrupt = enrich["interrupt_detail"]
        assert interrupt["reason"] == "process_exit", interrupt
        assert interrupt["raw_reason"] == "process_exit"
        assert interrupt["phase"] == "enriching"
        assert interrupt["attempt"] == 2
        assert interrupt["done_at_exit"] == 1
        assert interrupt["last_progress_at"] == "2026-12-15T00:10:00Z"
        # 心跳已随进程消失：按最后进展时间折算停滞秒数。
        assert isinstance(interrupt["heartbeat_age_seconds"], float)
        assert interrupt["heartbeat_age_seconds"] >= 0
        # 水位保留，供下次 retry 续跑。
        assert enrich["watermark"]["done"] == 1
        assert enrich["watermark"]["attempt"] == 2
        assert restored["enrich"]["interrupt_detail"]["reason"] == "process_exit"
    finally:
        svc.shutdown()


# ---------------------------------------------------------------------------
# AC4：retry 额度统一口径
# ---------------------------------------------------------------------------
def test_ac4_evaluate_retry_quota_shared_semantics():
    # 中断/取消不是同一原因连续失败：attempt 超过 max_attempts 仍允许续跑。
    interrupted = {
        "status": "interrupted",
        "attempt": 9,
        "max_attempts": 5,
        "consecutive_failures": 0,
        "error_code": "INDEX_ENRICH_INTERRUPTED",
    }
    assert jobs.evaluate_retry_quota(interrupted) == (True, None, None)
    cancelled = {"status": "cancelled", "attempt": 12, "max_attempts": 5}
    assert jobs.evaluate_retry_quota(cancelled) == (True, None, None)
    legacy_interrupt = {
        "status": "failed",
        "attempt": 7,
        "max_attempts": 5,
        "consecutive_failures": 0,
        "error_code": "INDEX_PROCESS_INTERRUPTED",
    }
    assert jobs.evaluate_retry_quota(legacy_interrupt) == (True, None, None)

    # 同因连续失败未达上限：仍可重试。
    failed_low = {
        "status": "failed",
        "attempt": 7,
        "max_attempts": 5,
        "consecutive_failures": 4,
        "error_code": "INDEX_EXECUTION_FAILED",
        "last_failure_code": "INDEX_EXECUTION_FAILED",
    }
    assert jobs.evaluate_retry_quota(failed_low) == (True, None, None)

    # 达到上限：拦截并返回统一错误码与原因。
    failed_full = dict(failed_low, consecutive_failures=5)
    ok, reason, code = jobs.evaluate_retry_quota(failed_full)
    assert ok is False and code == "INDEX_RETRY_EXHAUSTED"
    assert "5/5" in reason and "INDEX_EXECUTION_FAILED" in reason
    ok, _, code = jobs.evaluate_retry_quota(
        failed_full, exhausted_code="DEDUP_ACTION_CONFLICT"
    )
    assert ok is False and code == "DEDUP_ACTION_CONFLICT"

    # 未记录 consecutive_failures 的旧任务：回退 attempt 口径（兼容旧门禁）。
    legacy_block = {"status": "failed", "attempt": 5, "max_attempts": 5}
    assert jobs.evaluate_retry_quota(legacy_block)[0] is False
    legacy_allow = {"status": "failed", "attempt": 4, "max_attempts": 5}
    assert jobs.evaluate_retry_quota(legacy_allow)[0] is True


def test_ac4_index_retry_eligibility_and_dedup_share_quota(index_runtime):
    svc = jobs.IndexJobs()
    try:
        # 状态不允许时先报 INDEX_ACTION_CONFLICT。
        assert svc._retry_eligibility({"status": "paused"})[2] == "INDEX_ACTION_CONFLICT"
        exhausted = {
            "status": "failed",
            "attempt": 9,
            "max_attempts": 5,
            "consecutive_failures": 5,
            "last_failure_code": "INDEX_EXECUTION_FAILED",
            "error_code": "INDEX_EXECUTION_FAILED",
        }
        ok, _, code = svc._retry_eligibility(exhausted)
        assert ok is False and code == "INDEX_RETRY_EXHAUSTED"
        # 中断任务即使 attempt 已超 max_attempts 也允许续跑。
        interrupted = dict(exhausted, status="interrupted", attempt=10)
        assert svc._retry_eligibility(interrupted)[0] is True
    finally:
        svc.shutdown()

    dedup = object.__new__(dedup_confirm.DedupConfirmJobs)
    # 中断的查重任务：不消耗额度。
    ok, _, code = dedup._retry_quota(
        {"status": "interrupted", "attempt": 9, "max_attempts": 5,
         "error_code": "DEDUP_PROCESS_INTERRUPTED"}
    )
    assert ok is True and code is None
    # 同因连续失败未达上限：允许。
    ok, _, code = dedup._retry_quota(
        {"status": "failed", "attempt": 8, "max_attempts": 5,
         "consecutive_failures": 2, "last_failure_code": "DEDUP_FILE_ERRORS"}
    )
    assert ok is True and code is None
    # 达上限：统一拦截码保持 DEDUP_ACTION_CONFLICT。
    ok, reason, code = dedup._retry_quota(
        {"status": "failed", "attempt": 8, "max_attempts": 5,
         "consecutive_failures": 5, "last_failure_code": "DEDUP_FILE_ERRORS"}
    )
    assert ok is False and code == "DEDUP_ACTION_CONFLICT"
    assert "5/5" in reason
    # 旧查重任务（无 consecutive_failures）沿用 attempt 门禁。
    assert dedup._retry_quota(
        {"status": "failed", "attempt": 5, "max_attempts": 5}
    )[0] is False
    assert dedup._retry_quota(
        {"status": "failed", "attempt": 4, "max_attempts": 5}
    )[0] is True


def test_ac3_lifecycle_log_line_has_no_local_path(tmp_path):
    logger = jobs._LIFECYCLE_LOG
    detail = {
        "reason": "stalled",
        "raw_reason": "stalled",
        "phase": "enriching",
        "last_progress_at": "2026-12-24T00:00:00Z",
        "heartbeat_age_seconds": 601.25,
        "done_at_exit": 12,
        "attempt": 3,
    }
    records = []

    class _Capture(logging.Handler):
        def emit(self, record):
            records.append(record.getMessage())

    handler = _Capture()
    logger.addHandler(handler)
    try:
        jobs._log_enrich_interrupt("job_qin781_log", detail)
    finally:
        logger.removeHandler(handler)

    assert records, "应输出一行中断生命周期日志"
    message = records[-1]
    assert "job_qin781_log" in message and "stalled" in message
    assert "601.25" in message and "12" in message
    assert str(tmp_path) not in message and ":\\" not in message