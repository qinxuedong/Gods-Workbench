"""QIN-719（#967）目录设置收口：定时/夜间增量扫描配置、持久化与单进程调度器契约。"""

from __future__ import annotations

import json
import threading
import time
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from gw.api.app import create_app
from gw.asset_registry import index_jobs as jobs
from gw.core import storage

ADMIN = {"Authorization": "Bearer qin719-owner", "X-User-Role": "admin"}
EDITOR = {"Authorization": "Bearer qin719-owner", "X-User-Role": "editor"}
BASE = "/api/asset-registry"


@pytest.fixture(autouse=True)
def isolated_runtime(tmp_path, monkeypatch):
    monkeypatch.setenv("GW_AUTH_MODE", "local")
    roots = tmp_path / "allowed-root"
    roots.mkdir()
    (roots / "clip.txt").write_text("QIN-719 测试素材", encoding="utf-8")
    monkeypatch.setenv("GW_ALLOWED_ROOTS", str(roots))
    jobs._shutdown_scan_schedule()
    if jobs._default:
        jobs._default.shutdown()
    jobs._default = None
    yield roots
    jobs._shutdown_scan_schedule()
    if jobs._default:
        jobs._default.shutdown()
    jobs._default = None


def wait_job(client, job_id: str, timeout: float = 10.0) -> dict:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        response = client.get(BASE + "/workspace-jobs/" + job_id, headers=ADMIN)
        assert response.status_code == 200, response.text
        job = response.json()["job"]
        if job["status"] in jobs.TERMINAL:
            return job
        time.sleep(0.03)
    pytest.fail("QIN-719 定时扫描触发的索引任务未按时终结")


def test_scan_schedule_requires_auth_and_defaults_off():
    with TestClient(create_app()) as client:
        assert client.get(BASE + "/scan-schedule").status_code == 401
        assert client.put(BASE + "/scan-schedule", json={}).status_code == 401
        response = client.get(BASE + "/scan-schedule", headers=EDITOR)
        assert response.status_code == 200, response.text
        snapshot = response.json()
        assert snapshot["revision"] == 1
        assert snapshot["mode"] == "off"
        assert snapshot["daily_time"] == "02:30"
        assert snapshot["interval_minutes"] == 60
        assert snapshot["next_run_at"] is None
        assert snapshot["last_outcome"] == ""
        assert snapshot["has_active_index_job"] is False


def test_scan_schedule_put_validates_and_enforces_cas(tmp_path):
    with TestClient(create_app()) as client:
        invalid_mode = client.put(
            BASE + "/scan-schedule",
            headers=EDITOR,
            json={"expected_version": 1, "mode": "weekly"},
        )
        assert invalid_mode.status_code == 400
        assert invalid_mode.json()["detail"]["code"] == "INVALID_SCAN_SCHEDULE"

        invalid_time = client.put(
            BASE + "/scan-schedule",
            headers=EDITOR,
            json={"expected_version": 1, "mode": "daily", "daily_time": "25:61"},
        )
        assert invalid_time.status_code == 400
        assert invalid_time.json()["detail"]["code"] == "INVALID_SCAN_SCHEDULE"

        invalid_interval = client.put(
            BASE + "/scan-schedule",
            headers=EDITOR,
            json={"expected_version": 1, "mode": "interval", "interval_minutes": 4},
        )
        assert invalid_interval.status_code == 400
        assert invalid_interval.json()["detail"]["code"] == "INVALID_SCAN_SCHEDULE"

        invalid_interval_upper = client.put(
            BASE + "/scan-schedule",
            headers=EDITOR,
            json={"expected_version": 1, "mode": "interval", "interval_minutes": 10081},
        )
        assert invalid_interval_upper.status_code == 400
        assert invalid_interval_upper.json()["detail"]["code"] == "INVALID_SCAN_SCHEDULE"

        missing_version = client.put(
            BASE + "/scan-schedule",
            headers=EDITOR,
            json={"mode": "daily", "daily_time": "03:15"},
        )
        assert missing_version.status_code == 400
        assert missing_version.json()["detail"]["code"] == "EXPECTED_VERSION_REQUIRED"

        saved = client.put(
            BASE + "/scan-schedule",
            headers=EDITOR,
            json={"expected_version": 1, "mode": "daily", "daily_time": "03:15"},
        )
        assert saved.status_code == 200, saved.text
        snapshot = saved.json()
        assert snapshot["revision"] == 2
        assert snapshot["mode"] == "daily"
        assert snapshot["daily_time"] == "03:15"
        assert snapshot["next_run_at"] is not None

        persisted_path = tmp_path / "gw-data" / "index_scan_schedule.json"
        assert persisted_path.is_file(), "定时扫描配置必须落盘持久化"
        persisted = json.loads(persisted_path.read_text(encoding="utf-8"))
        assert persisted["revision"] == 2
        assert persisted["mode"] == "daily"
        assert persisted["daily_time"] == "03:15"

        stale = client.put(
            BASE + "/scan-schedule",
            headers=EDITOR,
            json={"expected_version": 1, "mode": "off"},
        )
        assert stale.status_code == 409
        assert stale.json()["detail"]["code"] == "VERSION_CONFLICT"

        reread = client.get(BASE + "/scan-schedule", headers=EDITOR).json()
        assert reread["revision"] == 2
        assert reread["mode"] == "daily"

        disabled = client.put(
            BASE + "/scan-schedule",
            headers=EDITOR,
            json={"expected_version": 2, "mode": "off"},
        )
        assert disabled.status_code == 200, disabled.text
        assert disabled.json()["mode"] == "off"
        assert disabled.json()["next_run_at"] is None


def test_scan_schedule_next_epoch_for_daily_and_interval():
    now = 1_700_000_000.0
    daily_next = jobs._scan_schedule_next_epoch("daily", "02:30", 60, now)
    assert daily_next is not None and daily_next > now
    assert daily_next - now <= 24 * 3600
    interval_next = jobs._scan_schedule_next_epoch("interval", "02:30", 30, now)
    assert interval_next == now + 30 * 60
    assert jobs._scan_schedule_next_epoch("off", "02:30", 30, now) is None


def test_scan_schedule_interval_accepts_declared_upper_bound():
    with TestClient(create_app()) as client:
        saved = client.put(
            BASE + "/scan-schedule",
            headers=EDITOR,
            json={"expected_version": 1, "mode": "interval", "interval_minutes": 10080},
        )
        assert saved.status_code == 200, saved.text
        assert saved.json()["interval_minutes"] == 10080
        assert saved.json()["next_run_at"] is not None


def _prepare_due_scheduler(due: float, *, interval_minutes: int = 5):
    scheduler = jobs.ScanScheduleScheduler()
    scheduler._state.mutate(
        lambda state: state.update(
            mode="interval",
            interval_minutes=interval_minutes,
            next_run_epoch=due,
            revision=2,
        )
    )
    return scheduler


def test_scheduler_triggers_incremental_reindex_and_persists_outcome():
    with TestClient(create_app()) as client:
        due = time.time() + 60.0
        scheduler = _prepare_due_scheduler(due)
        delay = scheduler.tick(now=due + 1.0)
        assert isinstance(delay, float)
        snapshot = client.get(BASE + "/scan-schedule", headers=ADMIN).json()
        assert snapshot["mode"] == "interval"
        assert snapshot["last_outcome"] == "submitted"
        job_id = snapshot["last_job_id"]
        assert job_id and job_id.startswith("job_index_")
        assert snapshot["last_triggered_at"] is not None
        assert snapshot["last_message"].startswith("已提交定时增量扫描任务")

        job = wait_job(client, job_id)
        assert job["status"] == "succeeded", job
        raw = jobs.service().store.read()
        stored = raw["jobs"][job_id]
        assert stored["_request"]["kind"] == "reindex"
        assert stored["_request"]["hash_files"] is True
        assert stored["_request"]["max_files"] == jobs.MAX_FILES
        assert stored["_request"]["legacy_identity_scan_complete"] is True
        assert stored["_actor"]["mode"] == jobs.SCAN_SCHEDULE_ACTOR_MODE
        assert client.get(BASE + "/scan-schedule", headers=ADMIN).json()["has_active_index_job"] is False


def test_scheduler_skips_safely_when_an_index_job_is_active(monkeypatch):
    entered, release = threading.Event(), threading.Event()
    original_scan = jobs.IndexJobs._scan

    def held_scan(self, *args):
        entered.set()
        assert release.wait(5)
        return original_scan(self, *args)

    monkeypatch.setattr(jobs.IndexJobs, "_scan", held_scan)
    with TestClient(create_app()) as client:
        accepted = client.post(
            BASE + "/reindex",
            headers={**ADMIN, "Idempotency-Key": "qin719-manual-active"},
            json={"background": True, "hash_files": True, "max_files": 250000},
        )
        assert accepted.status_code == 202, accepted.text
        active_job_id = accepted.json()["job_id"]
        assert entered.wait(3), "手动索引任务未进入执行"

        due = time.time() + 60.0
        scheduler = _prepare_due_scheduler(due)
        scheduler.tick(now=due + 1.0)
        snapshot = client.get(BASE + "/scan-schedule", headers=ADMIN).json()
        assert snapshot["last_outcome"] == "skipped_active_job"
        assert snapshot["has_active_index_job"] is True
        assert active_job_id in snapshot["last_message"]
        assert snapshot["last_job_id"] is None, "跳过时不得生成新的定时扫描任务"
        jobs_before = len(jobs.service().store.read()["jobs"])
        assert jobs_before == 1, "已有在途索引任务时不得重复入队"

        release.set()
        job = wait_job(client, active_job_id)
        assert job["status"] == "succeeded", job


def test_scan_schedule_state_file_lives_under_data_root():
    with TestClient(create_app()) as client:
        response = client.get(BASE + "/scan-schedule", headers=ADMIN)
        assert response.status_code == 200
        path = storage.file_for(jobs.SCAN_SCHEDULE_NAMESPACE)
        assert path.name == "index_scan_schedule.json"
        assert str(path).lower().startswith(str(storage.data_root().resolve()).lower())