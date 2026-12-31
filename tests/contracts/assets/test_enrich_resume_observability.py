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
import threading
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
        "failed": 1,
        "skipped": 0,
        "reused": 0,
        "computed": 0,
        "pending": 6,
    }
    carry = {"done": 2, "failed": 1}
    # 两次复用命中落在上一趟水位内：只抵扣 carry，不重复累加 done。
    jobs._enrich_record_reused(summary, carry, skipped=True)
    assert (summary["done"], summary["reused"], summary["skipped"]) == (3, 1, 1)
    assert carry == {"done": 1, "failed": 1}
    jobs._enrich_record_reused(summary, carry, skipped=True)
    assert (summary["done"], summary["reused"], summary["skipped"]) == (3, 2, 2)
    assert carry == {"done": 0, "failed": 1}
    # 第三次复用先回收上一趟失败名额，再计入新增完成（done 不重复抵扣）。
    jobs._enrich_record_reused(summary, carry, skipped=False)
    assert (
        summary["done"],
        summary["failed"],
        summary["reused"],
        summary["skipped"],
    ) == (4, 0, 3, 2)
    assert summary["pending"] == 6
    assert carry == {"done": 0, "failed": 0}
    assert summary["done"] + summary["failed"] + summary["pending"] == 10


def test_ac1_r1_failed_quota_is_bounded_and_reclaimed_by_retry_success():
    # R1（B3）：同一单元连续失败不会把 failed 顶破 total。
    summary = {"total": 2, "done": 0, "failed": 0, "skipped": 0, "pending": 2}
    for _ in range(4):
        jobs._enrich_note_failure(summary)
    assert (summary["failed"], summary["pending"]) == (2, 0)
    assert summary["done"] + summary["failed"] + summary["pending"] == 2
    # 重试全部成功：逐次回收上一趟失败名额并计入 done。
    carry = {"done": 0, "failed": 2}
    jobs._enrich_record_computed(summary, carry)
    jobs._enrich_record_computed(summary, carry)
    assert (summary["done"], summary["failed"], summary["pending"]) == (2, 0, 0)
    assert summary["computed"] == 2
    assert carry == {"done": 0, "failed": 0}
    assert summary["done"] + summary["failed"] + summary["pending"] == 2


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
        assert resumed["resume"]["carried_failed"] == 1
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


def test_ac1_r2_corrupted_watermark_degrades_with_restart_reason(index_runtime):
    """R2（N3）：旧 enrich 水位损坏/不可解析时安全归零并留可读降级原因。"""
    svc = jobs.IndexJobs()
    try:
        job_id = "job_qin781_corrupt"
        cases = [
            ("bad_done", {"watermark": {"done": "bad"}}, "watermark_invalid"),
            ("state_corrupted", "corrupt", "state_corrupted"),
            ("negative", {"watermark": {"done": 3, "failed": -1}}, "watermark_invalid"),
            ("non_dict_wm", {"watermark": "oops"}, "watermark_invalid"),
            ("no_progress_keys", {"total": 8, "pending": 8}, "watermark_invalid"),
        ]
        for label, enrich, expected in cases:
            assert jobs._enrich_watermark_from(enrich) is None, label
            svc.store.mutate(
                lambda raw, label=label, enrich=enrich: raw.setdefault("jobs", {}).__setitem__(
                    job_id,
                    {
                        "job_id": job_id,
                        "attempt": 2,
                        "status": "interrupted",
                        "_fingerprint": "fp-a",
                        "enrich": enrich,
                    },
                )
            )
            summary = svc._build_enrich_summary(job_id, 8, 3)
            assert summary["done"] == 0, (label, summary)
            assert summary["failed"] == 0 and summary["pending"] == 8, (label, summary)
            assert summary["resume"]["mode"] == "reset", (label, summary)
            assert summary["resume"]["reason"] == expected, (label, summary["resume"])
            assert summary["restart_reason"] == expected, (label, summary)
            assert summary["watermark"]["done"] == 0
            assert summary["watermark"]["attempt"] == 3
        # 正常旧 enrich（合法零进展）仍是 first_pass，不误标损坏。
        svc.store.mutate(
            lambda raw: raw["jobs"][job_id].__setitem__(
                "enrich", {"total": 8, "done": 0, "failed": 0, "skipped": 0, "pending": 8}
            )
        )
        normal = svc._build_enrich_summary(job_id, 8, 4)
        assert normal["resume"]["mode"] == "fresh"
        assert normal["resume"]["reason"] == "first_pass"
        assert normal["restart_reason"] is None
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
        # R1（B2）：停滞秒数必须是检测当刻的值，不能被收尾 worker 的
        # heartbeat.beat() 覆盖为 0；与注入的阻塞时长（1.2s）一致。
        assert (
            jobs.ENRICH_STALL_SECONDS
            <= interrupt["heartbeat_age_seconds"]
            <= 1.2
        ), interrupt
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
            # R1（S2）：同 attempt 先前留下的是 exception 现场，恢复时应以
            # process_exit 重算，保证 interrupt_reason 与 detail.reason 一致。
            "interrupt_detail": {
                "reason": "exception",
                "raw_reason": "exception",
                "phase": "enriching",
                "attempt": 2,
                "last_progress_at": "2026-12-15T00:10:00Z",
                "heartbeat_age_seconds": 0.0,
                "done_at_exit": 1,
            },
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
        assert enrich["interrupt_reason"] == interrupt["reason"]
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


def test_ac1_r2_recover_keeps_newer_top_level_progress_over_snapshot_receipt(
    index_runtime,
):
    """R2（N1）：进程退出恢复不得让收据初始摘要覆盖顶层最新水位。"""
    job_id = "job_qin781_recover_newer"
    svc = jobs.IndexJobs()
    job = {
        "job_id": job_id,
        "attempt": 2,
        "status": "running",
        "phase": "enriching",
        "version": 7,
        "created_at": "2026-12-15T00:00:00Z",
        "updated_at": "2026-12-15T00:15:30Z",
        "_owner": "qin781-owner",
        "scanned": 10,
        "error_count": 0,
        "result": None,
        "error_code": None,
        "enrich": {
            "total": 10,
            "done": 8,
            "failed": 0,
            "skipped": 0,
            "reused": 4,
            "computed": 4,
            "pending": 2,
            "attempt": 2,
            "roots_fingerprint": "fp-a",
            "last_progress_at": "2026-12-15T00:15:00Z",
            "watermark": {
                "done": 8,
                "failed": 0,
                "skipped": 0,
                "attempt": 2,
                "total": 10,
                "updated_at": "2026-12-15T00:15:00Z",
            },
        },
    }
    receipt = {
        "indexed": 10,
        "updated": 0,
        "scanned": 10,
        "revision": 1,
        "enrich_pending": True,
        "enrich": {
            "total": 10,
            "done": 5,
            "failed": 0,
            "skipped": 0,
            "pending": 5,
            "attempt": 2,
            "roots_fingerprint": "fp-a",
            "last_progress_at": "2026-12-15T00:05:00Z",
            "watermark": {
                "done": 5,
                "failed": 0,
                "skipped": 0,
                "attempt": 2,
                "total": 10,
                "updated_at": "2026-12-15T00:05:00Z",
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
        enrich = restored["enrich"]
        assert (enrich["total"], enrich["done"], enrich["failed"], enrich["pending"]) == (
            10,
            8,
            0,
            2,
        ), enrich
        assert enrich["watermark"]["done"] == 8
        assert enrich["watermark"]["attempt"] == 2
        assert enrich["last_progress_at"] == "2026-12-15T00:15:00Z"
        interrupt = enrich["interrupt_detail"]
        assert interrupt["reason"] == "process_exit"
        assert interrupt["done_at_exit"] == 8, interrupt
        assert interrupt["last_progress_at"] == "2026-12-15T00:15:00Z"
        # result.enrich 同步为最新现场，且收据快照标记已摘除。
        result_enrich = restored["result"]["enrich"]
        assert result_enrich["done"] == 8 and result_enrich["pending"] == 2
        assert result_enrich["watermark"]["done"] == 8
        assert result_enrich["interrupt_detail"]["done_at_exit"] == 8
        assert "enrich_pending" not in restored["result"]
        # 下一次续跑从最新水位继续，不得退回收据初始值。
        resumed = svc._build_enrich_summary(job_id, 10, 3)
        assert resumed["resume"]["mode"] == "resumed"
        assert resumed["resume"]["carried_done"] == 8
        assert resumed["done"] == 8 and resumed["pending"] == 2
    finally:
        svc.shutdown()


def test_ac1_r2_recover_corrupted_top_enrich_degrades_with_restart_reason(
    index_runtime,
):
    """R2（N3）：进程退出恢复遇顶层 enrich 损坏时清空水位并保留降级原因。"""
    job_id = "job_qin781_recover_corrupt"
    svc = jobs.IndexJobs()
    job = {
        "job_id": job_id,
        "attempt": 2,
        "status": "running",
        "phase": "enriching",
        "version": 4,
        "created_at": "2026-12-15T00:00:00Z",
        "updated_at": "2026-12-15T00:10:00Z",
        "_owner": "qin781-owner",
        "scanned": 6,
        "error_count": 0,
        "result": None,
        "error_code": None,
        "enrich": "corrupt",
    }
    receipt = {
        "indexed": 6,
        "updated": 0,
        "scanned": 6,
        "revision": 1,
        "enrich_pending": True,
        "enrich": {
            "total": 6,
            "attempt": 2,
            "roots_fingerprint": "fp-a",
            "done": 3,
            "failed": 0,
            "skipped": 0,
            "pending": 3,
            "watermark": {
                "done": 3,
                "failed": 0,
                "skipped": 0,
                "attempt": 2,
                "total": 6,
                "updated_at": "2026-12-15T00:05:00Z",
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
        enrich = restored["enrich"]
        assert enrich["restart_reason"] == "state_corrupted", enrich
        assert enrich["done"] == 0 and enrich["pending"] == 6, enrich
        assert enrich["interrupt_detail"]["reason"] == "process_exit"
        assert enrich["interrupt_detail"]["done_at_exit"] == 0
        assert restored["result"]["enrich"]["restart_reason"] == "state_corrupted"
        resumed = svc._build_enrich_summary(job_id, 6, 3)
        assert resumed["resume"]["mode"] == "reset"
        assert resumed["resume"]["reason"] == "state_corrupted"
        assert resumed["restart_reason"] == "state_corrupted"
        assert resumed["done"] == 0 and resumed["pending"] == 6
    finally:
        svc.shutdown()


def test_ac3_r1_cancelled_persists_interrupt_detail_and_logs(index_runtime, monkeypatch):
    """R1（B1）：取消（cancelled）路径也必须落盘中断现场并输出生命周期日志。"""
    _make_files(index_runtime, ["cancel-a.bin", "cancel-b.bin"])
    entered = threading.Event()
    gate = threading.Event()
    original = jobs.IndexJobs._enrich_hash_value

    def blocked(self, task, job_id, attempt):
        entered.set()
        assert gate.wait(10), "测试闸门未放行"
        return original(self, task, job_id, attempt)

    monkeypatch.setattr(jobs.IndexJobs, "_enrich_hash_value", blocked)
    logged = []
    original_log = jobs._log_enrich_interrupt

    def spy_log(job_id, detail):
        logged.append(detail)
        original_log(job_id, detail)

    monkeypatch.setattr(jobs, "_log_enrich_interrupt", spy_log)
    try:
        with TestClient(create_app()) as client:
            created = _submit(client, "qin-781-cancel", hash_files=True)
            assert created.status_code == 202, created.text
            job_id = created.json()["job_id"]
            assert entered.wait(10), "富化未进入 worker"
            running = _read_detail(client, job_id)["job"]
            cancelled = client.post(
                f"{BASE}/workspace-jobs/{job_id}/cancel",
                headers=AUTH,
                json={"expected_version": running["version"]},
            )
            assert cancelled.status_code == 200, cancelled.text
            gate.set()
            deadline = time.monotonic() + 15
            job = None
            while time.monotonic() < deadline:
                job = _read_detail(client, job_id)["job"]
                enrich = job.get("enrich") or {}
                if isinstance(enrich.get("interrupt_detail"), dict):
                    break
                time.sleep(0.02)
            else:
                pytest.fail("取消后 enrich.interrupt_detail 未落盘")
            # 跨过收尾窗口再读，确认现场稳定留在 cancelled 任务上。
            time.sleep(0.3)
            final = _read_detail(client, job_id)["job"]
            assert final["status"] == "cancelled", final
            assert isinstance((final.get("enrich") or {}).get("interrupt_detail"), dict)
            job = final
    finally:
        gate.set()

    enrich = job["enrich"]
    assert enrich["interrupt_reason"] == "cancelled", enrich
    interrupt = enrich["interrupt_detail"]
    assert interrupt["reason"] == "cancelled", interrupt
    assert interrupt["raw_reason"] == "cancelled"
    assert interrupt["phase"] == "enriching"
    assert interrupt["attempt"] == 1
    assert interrupt["done_at_exit"] == enrich["done"]
    assert interrupt["last_progress_at"]
    assert isinstance(interrupt["heartbeat_age_seconds"], float)
    assert interrupt["heartbeat_age_seconds"] >= 0
    assert enrich["watermark"]["attempt"] == 1
    assert logged and logged[-1]["reason"] == "cancelled", logged


def test_ac3_r2_cancel_during_stalled_shutdown_uses_cancelled_reason(
    index_runtime, monkeypatch
):
    """R2（N2）：看门狗已判 stalled 的停池等待窗口内取消，原因必须为 cancelled。"""
    monkeypatch.setattr(jobs, "ENRICH_STALL_SECONDS", 0.5)
    _make_files(index_runtime, ["race-a.bin"])
    entered = threading.Event()
    original = jobs.IndexJobs._enrich_hash_value

    def blocked(self, task, job_id, attempt):
        entered.set()
        # 阻塞超过看门狗阈值，让看门狗先判 stalled 并进入停池等待窗口。
        time.sleep(2.8)
        return original(self, task, job_id, attempt)

    monkeypatch.setattr(jobs.IndexJobs, "_enrich_hash_value", blocked)
    logged = []
    original_log = jobs._log_enrich_interrupt
    monkeypatch.setattr(
        jobs,
        "_log_enrich_interrupt",
        lambda job_id, detail: (logged.append(detail), original_log(job_id, detail)),
    )

    with TestClient(create_app()) as client:
        created = _submit(client, "qin-781-stalled-cancel", hash_files=True)
        assert created.status_code == 202, created.text
        job_id = created.json()["job_id"]
        assert entered.wait(10), "富化未进入 worker"
        # 超过阈值 + 轮询周期，确保看门狗已判定 stalled 并正在 shutdown(wait)。
        time.sleep(1.3)
        running = _read_detail(client, job_id)["job"]
        assert running["status"] == "running", running
        cancelled = client.post(
            f"{BASE}/workspace-jobs/{job_id}/cancel",
            headers=AUTH,
            json={"expected_version": running["version"]},
        )
        assert cancelled.status_code == 200, cancelled.text
        deadline = time.monotonic() + 15
        job = None
        while time.monotonic() < deadline:
            job = _read_detail(client, job_id)["job"]
            enrich = job.get("enrich") or {}
            if job["status"] == "cancelled" and isinstance(
                enrich.get("interrupt_detail"), dict
            ):
                break
            time.sleep(0.05)
        else:
            pytest.fail("取消后中断现场未落盘")
        time.sleep(0.2)
        job = _read_detail(client, job_id)["job"]

    assert job["status"] == "cancelled", job
    enrich = job["enrich"]
    assert enrich["interrupt_reason"] == "cancelled", enrich
    interrupt = enrich["interrupt_detail"]
    assert interrupt["reason"] == "cancelled", interrupt
    assert interrupt["raw_reason"] == "cancelled"
    assert interrupt["phase"] == "enriching"
    assert interrupt["attempt"] == 1
    assert interrupt["done_at_exit"] == enrich["done"]
    assert logged and logged[-1]["reason"] == "cancelled", logged
    assert all(detail.get("reason") != "stalled" for detail in logged if detail)


def test_ac1_ac2_ac3_r1_failed_then_stalled_retry_success_reclaims_failed(
    index_runtime, monkeypatch
):
    """R1（B3）：上一趟失败+停滞，retry 全部成功后 failed 回收、done 补齐。"""
    monkeypatch.setattr(jobs, "ENRICH_STALL_SECONDS", 0.5)
    _make_files(index_runtime, ["fail.bin", "slow.bin"])
    state = {"fail": True, "slow": True}
    original = jobs.IndexJobs._enrich_hash_value

    def gated(self, task, job_id, attempt):
        name = Path(task["path"]).name
        if state["fail"] and name == "fail.bin":
            raise RuntimeError("qin-781 enrich item failure")
        if state["slow"] and name == "slow.bin":
            # 阻塞超过看门狗阈值：第 1 趟以 failed=1 + stalled 收场。
            time.sleep(1.2)
        return original(self, task, job_id, attempt)

    monkeypatch.setattr(jobs.IndexJobs, "_enrich_hash_value", gated)

    with TestClient(create_app()) as client:
        created = _submit(client, "qin-781-failed-stalled", hash_files=True)
        assert created.status_code == 202, created.text
        job_id = created.json()["job_id"]
        detail = _wait_detail(client, job_id)
        job = detail["job"]
        assert job["status"] == "interrupted", job
        enrich = job["enrich"]
        assert (
            enrich["total"],
            enrich["done"],
            enrich["failed"],
            enrich["pending"],
            enrich["computed"],
            enrich["reused"],
        ) == (2, 0, 1, 1, 0, 0), enrich
        assert enrich["done"] + enrich["failed"] + enrich["pending"] == 2
        assert enrich["interrupt_detail"]["reason"] == "stalled"
        assert enrich["interrupt_detail"]["done_at_exit"] == 0
        # 停滞检测当刻的秒数（1.2s 阻塞，检测阈值 0.5s），不少于阈值。
        assert (
            jobs.ENRICH_STALL_SECONDS
            <= enrich["interrupt_detail"]["heartbeat_age_seconds"]
            <= 1.2
        ), enrich["interrupt_detail"]

        state["fail"] = False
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
    assert enrich["resume"]["mode"] == "resumed", enrich["resume"]
    assert enrich["resume"]["from_attempt"] == 1
    assert enrich["resume"]["carried_done"] == 0
    assert enrich["resume"]["carried_failed"] == 1
    assert (
        enrich["total"],
        enrich["done"],
        enrich["failed"],
        enrich["pending"],
        enrich["computed"],
        enrich["reused"],
        enrich["skipped"],
    ) == (2, 2, 0, 0, 2, 0, 0), enrich
    assert enrich["done"] + enrich["failed"] + enrich["pending"] == 2
    assert enrich["watermark"]["done"] == 2
    assert enrich["watermark"]["failed"] == 0
    assert enrich["watermark"]["attempt"] == 2
    assert enrich.get("interrupt_detail") is None


def test_ac3_r1_internal_enrich_exception_persists_partial_progress(
    index_runtime, monkeypatch
):
    """R1（S3）：_enrich 内部异常（已有部分进展）也要落盘现场与部分水位。"""
    _make_files(index_runtime, ["part-a.bin", "part-b.bin"])
    calls = {"n": 0}
    original_add_done = jobs._enrich_add_done

    def boom_add_done(summary, units=1):
        original_add_done(summary, units)
        calls["n"] += 1
        if calls["n"] == 1:
            raise RuntimeError("qin-781 partial progress boom")

    monkeypatch.setattr(jobs, "_enrich_add_done", boom_add_done)
    logged = []
    original_log = jobs._log_enrich_interrupt
    monkeypatch.setattr(
        jobs,
        "_log_enrich_interrupt",
        lambda job_id, detail: (logged.append(detail), original_log(job_id, detail)),
    )

    with TestClient(create_app()) as client:
        created = _submit(client, "qin-781-partial-exception", hash_files=True)
        assert created.status_code == 202, created.text
        job_id = created.json()["job_id"]
        detail = _wait_detail(client, job_id)

    job = detail["job"]
    assert job["status"] == "interrupted", job
    assert job["error_code"] == "INDEX_ENRICH_INTERRUPTED"
    enrich = job["enrich"]
    assert (enrich["done"], enrich["computed"], enrich["pending"]) == (1, 1, 1), enrich
    assert enrich["done"] + enrich["failed"] + enrich["pending"] == 2
    assert enrich["watermark"]["done"] == 1
    assert enrich["watermark"]["attempt"] == 1
    interrupt = enrich["interrupt_detail"]
    assert interrupt["reason"] == "exception", interrupt
    assert interrupt["phase"] == "enriching"
    assert interrupt["attempt"] == 1
    assert interrupt["done_at_exit"] == 1
    assert logged and logged[-1]["reason"] == "exception", logged
    assert job["result"]["enrich"]["interrupt_detail"]["reason"] == "exception"


def test_ac3_r2_internal_exception_with_progress_persist_failure_keeps_partial_summary(
    index_runtime, monkeypatch
):
    """R2（S2）：内部异常 + 进度落盘失败叠加时，仍保留内存 summary 的部分进展。"""
    _make_files(index_runtime, ["combo-a.bin", "combo-b.bin"])
    calls = {"n": 0}
    original_add_done = jobs._enrich_add_done

    def boom_add_done(summary, units=1):
        original_add_done(summary, units)
        calls["n"] += 1
        if calls["n"] == 1:
            raise RuntimeError("qin-781 combo boom")

    def disk_broken(self, job):
        raise OSError("disk full: qin781-combo-secret")

    monkeypatch.setattr(jobs, "_enrich_add_done", boom_add_done)
    monkeypatch.setattr(jobs.IndexJobs, "_save_progress", disk_broken)

    with TestClient(create_app()) as client:
        created = _submit(client, "qin-781-combo-exception", hash_files=True)
        assert created.status_code == 202, created.text
        job_id = created.json()["job_id"]
        detail = _wait_detail(client, job_id)

    job = detail["job"]
    assert job["status"] == "interrupted", job
    assert job["error_code"] == "INDEX_ENRICH_INTERRUPTED"
    enrich = job["enrich"]
    assert (enrich["done"], enrich["computed"], enrich["pending"]) == (1, 1, 1), enrich
    assert enrich["watermark"]["done"] == 1
    assert enrich["watermark"]["attempt"] == 1
    interrupt = enrich["interrupt_detail"]
    assert interrupt["reason"] == "exception", interrupt
    assert interrupt["done_at_exit"] == 1
    assert interrupt["phase"] == "enriching"
    assert interrupt["attempt"] == 1
    assert job["result"]["enrich"]["interrupt_detail"]["reason"] == "exception"


def test_ac3_r1_progress_persist_failure_does_not_block_enrichment(
    index_runtime, monkeypatch
):
    """R1（B4）：水位/进度落盘失败只记不含本地路径的日志，富化继续跑完。"""
    _make_files(index_runtime, ["persist-a.bin", "persist-b.bin"])
    secret_path = "qin781-secret/b2-progress.json"  # noqa: S105  # 测试用例固定占位凭据或常量，非真实密钥

    def disk_broken(self, job):
        raise OSError(f"[Errno 28] No space left on device: {secret_path}")

    monkeypatch.setattr(jobs.IndexJobs, "_save_progress", disk_broken)
    records = []

    class _Capture(logging.Handler):
        def emit(self, record):
            records.append(record.getMessage())

    handler = _Capture()
    jobs._LIFECYCLE_LOG.addHandler(handler)
    try:
        with TestClient(create_app()) as client:
            created = _submit(client, "qin-781-persist-failure", hash_files=True)
            assert created.status_code == 202, created.text
            job_id = created.json()["job_id"]
            _wait_detail(client, job_id)
            # 终态收据投影与 job 落盘存在短暂窗口（本用例进度落盘被注入失败，
            # job.enrich 只在收尾时一次性写入），回读到最终 job.enrich 再断言。
            deadline = time.monotonic() + 5
            while time.monotonic() < deadline:
                detail = _read_detail(client, job_id)
                job = detail["job"]
                if job["status"] == "succeeded" and job["enrich"].get("done") == 2:
                    break
                time.sleep(0.02)
    finally:
        jobs._LIFECYCLE_LOG.removeHandler(handler)

    job = detail["job"]
    assert job["status"] == "succeeded", job
    enrich = job["enrich"]
    assert (
        enrich["total"],
        enrich["done"],
        enrich["failed"],
        enrich["pending"],
        enrich["computed"],
    ) == (2, 2, 0, 0, 2), enrich
    assert any("落盘失败" in message and "进度" in message for message in records), records
    blob = "\n".join(records)
    assert "OSError" in blob
    assert "qin781-secret" not in blob, records
    assert str(index_runtime) not in blob, records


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
    # R1（S1）：attempts_remaining 取数与 retry_eligible 同源，旧任务不再分裂。
    assert jobs._retry_failure_usage(legacy_block) == (5, 5)
    assert jobs._retry_failure_usage(legacy_allow) == (4, 5)
    assert jobs._retry_failure_usage(failed_low) == (4, 5)
    assert jobs._retry_failure_usage(interrupted) == (0, 5)
    # R2（S1）：旧中断/取消任务缺 consecutive_failures 时按 used=0，避免
    # 「retry_eligible=true 但 attempts_remaining=0」的矛盾读数。
    legacy_interrupted = {
        "status": "interrupted",
        "attempt": 10,
        "max_attempts": 5,
        "error_code": "INDEX_PROCESS_INTERRUPTED",
    }
    legacy_cancelled = {"status": "cancelled", "attempt": 10, "max_attempts": 5}
    assert jobs.evaluate_retry_quota(legacy_interrupted) == (True, None, None)
    assert jobs._retry_failure_usage(legacy_interrupted) == (0, 5)
    assert jobs._retry_failure_usage(legacy_cancelled) == (0, 5)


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