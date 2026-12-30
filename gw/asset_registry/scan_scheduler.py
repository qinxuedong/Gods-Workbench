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

"""资产库定时增量扫描调度器与调度配置持久化。"""

from __future__ import annotations

import re
import threading
import time
from datetime import datetime, timedelta
from typing import Any

from gw.asset_registry.index_state_store import (
    _LIFECYCLE_LOG,
    MAX_FILES,
    SCAN_SCHEDULE_ACTOR_MODE,
    SCAN_SCHEDULE_ACTOR_SUBJECT,
    TERMINAL,
    _error,
)
from gw.core import storage
from gw.core.auth import AuthContext
from gw.core.errors import CleanroomException


def _index_service() -> Any:
    from gw.asset_registry import index_jobs

    return index_jobs.service()


SCAN_SCHEDULE_NAMESPACE = "index_scan_schedule"
SCAN_SCHEDULE_MODES = ("off", "daily", "interval")
SCAN_SCHEDULE_DEFAULT_DAILY_TIME = "02:30"
SCAN_SCHEDULE_DEFAULT_INTERVAL_MINUTES = 60
SCAN_SCHEDULE_INTERVAL_MIN_MINUTES = 5
SCAN_SCHEDULE_INTERVAL_MAX_MINUTES = 10080
_SCAN_SCHEDULE_TIME_RE = re.compile(r"^([01]\d|2[0-3]):([0-5]\d)$")


def _default_scan_schedule_state() -> dict[str, Any]:
    return {
        "schema_version": 1,
        "revision": 1,
        "mode": "off",
        "daily_time": SCAN_SCHEDULE_DEFAULT_DAILY_TIME,
        "interval_minutes": SCAN_SCHEDULE_DEFAULT_INTERVAL_MINUTES,
        "next_run_epoch": None,
        "last_triggered_at": None,
        "last_job_id": None,
        "last_outcome": "",
        "last_message": "",
    }


def _epoch_to_iso(value: Any) -> str | None:
    try:
        epoch = float(value)
    except (TypeError, ValueError):
        return None
    if epoch <= 0:
        return None
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(epoch))


def _scan_schedule_next_epoch(
    mode: str,
    daily_time: str,
    interval_minutes: int,
    now_ts: float,
) -> float | None:
    """计算下一次触发时刻（本地时区固定时段或自定义间隔）。"""
    if mode == "daily":
        match = _SCAN_SCHEDULE_TIME_RE.match(daily_time)
        if not match:
            return None
        hour, minute = int(match.group(1)), int(match.group(2))
        local_now = datetime.fromtimestamp(now_ts).astimezone()
        candidate = local_now.replace(hour=hour, minute=minute, second=0, microsecond=0)
        if candidate.timestamp() <= now_ts:
            candidate = candidate + timedelta(days=1)
        return float(candidate.timestamp())
    if mode == "interval":
        return float(now_ts) + interval_minutes * 60.0
    return None


class ScanScheduleScheduler:
    """单进程定时增量扫描调度器：配置持久化、CAS 更新、按期满触发并在途跳过。"""

    def __init__(self) -> None:
        self.root = storage.data_root().resolve()
        self._state = storage.JsonState(
            SCAN_SCHEDULE_NAMESPACE, _default_scan_schedule_state
        )
        self._lifecycle_lock = threading.RLock()
        self._tick_lock = threading.Lock()
        self._stop = threading.Event()
        self._wake = threading.Event()
        self._thread: threading.Thread | None = None
        self.closed = False

    def ensure_started(self) -> None:
        with self._lifecycle_lock:
            if self.closed:
                return
            if self._thread is not None and self._thread.is_alive():
                self._wake.set()
                return
            state = self._state.read()
            if str(state.get("mode") or "off") == "off":
                return
            self._stop.clear()
            self._thread = threading.Thread(
                target=self._run, name="gw-scan-schedule", daemon=True
            )
            self._thread.start()

    def shutdown(self) -> None:
        with self._lifecycle_lock:
            self.closed = True
            self._stop.set()
            self._wake.set()
            thread = self._thread
            self._thread = None
        if thread is not None and thread is not threading.current_thread():
            thread.join(timeout=2.0)

    def snapshot(self) -> dict[str, Any]:
        state = self._state.read()
        next_run = _epoch_to_iso(state.get("next_run_epoch"))
        active_job_id = self._active_index_job_id()
        return {
            "revision": int(state.get("revision", 1)),
            "mode": str(state.get("mode") or "off"),
            "daily_time": str(
                state.get("daily_time") or SCAN_SCHEDULE_DEFAULT_DAILY_TIME
            ),
            "interval_minutes": int(
                state.get("interval_minutes")
                or SCAN_SCHEDULE_DEFAULT_INTERVAL_MINUTES
            ),
            "next_run_at": next_run,
            "last_triggered_at": state.get("last_triggered_at"),
            "last_job_id": state.get("last_job_id"),
            "last_outcome": str(state.get("last_outcome") or ""),
            "last_message": str(state.get("last_message") or ""),
            "has_active_index_job": active_job_id is not None,
        }

    def update(self, payload: Any, *, now: float | None = None) -> dict[str, Any]:
        if not isinstance(payload, dict):
            _error(400, "INVALID_REQUEST", "定时扫描配置请求体必须为对象")
        expected_version = payload.get("expected_version")
        if type(expected_version) is not int or expected_version < 1:
            _error(
                400,
                "EXPECTED_VERSION_REQUIRED",
                "更新定时扫描配置必须携带期望版本",
            )
        now_ts = time.time() if now is None else float(now)
        current = self._state.read()
        mode = str(current.get("mode") or "off")
        daily_time = str(
            current.get("daily_time") or SCAN_SCHEDULE_DEFAULT_DAILY_TIME
        )
        interval_minutes = int(
            current.get("interval_minutes") or SCAN_SCHEDULE_DEFAULT_INTERVAL_MINUTES
        )
        if "mode" in payload:
            raw_mode = payload.get("mode")
            if not isinstance(raw_mode, str) or raw_mode not in SCAN_SCHEDULE_MODES:
                _error(
                    400,
                    "INVALID_SCAN_SCHEDULE",
                    "定时扫描模式必须为 off、daily 或 interval",
                )
            mode = raw_mode
        if "daily_time" in payload:
            raw_time = payload.get("daily_time")
            if not isinstance(raw_time, str) or not _SCAN_SCHEDULE_TIME_RE.match(
                raw_time
            ):
                _error(400, "INVALID_SCAN_SCHEDULE", "每日扫描时间必须为 HH:MM 格式")
            daily_time = raw_time
        if "interval_minutes" in payload:
            raw_interval = payload.get("interval_minutes")
            if (
                type(raw_interval) is not int
                or not SCAN_SCHEDULE_INTERVAL_MIN_MINUTES
                <= raw_interval
                <= SCAN_SCHEDULE_INTERVAL_MAX_MINUTES
            ):
                _error(
                    400,
                    "INVALID_SCAN_SCHEDULE",
                    "自定义扫描间隔必须为 5 到 10080 分钟",
                )
            interval_minutes = raw_interval
        next_epoch = _scan_schedule_next_epoch(
            mode, daily_time, interval_minutes, now_ts
        )

        def apply(state: dict[str, Any]) -> None:
            current_revision = int(state.get("revision", 1))
            if expected_version != current_revision:
                _error(
                    409,
                    "VERSION_CONFLICT",
                    f"定时扫描配置版本冲突（期望 {expected_version}，当前 {current_revision}），请重新读取后重试",
                )
            state.update(
                mode=mode,
                daily_time=daily_time,
                interval_minutes=interval_minutes,
                next_run_epoch=next_epoch,
            )
            state["revision"] = current_revision + 1

        self._state.mutate(apply)
        if mode != "off":
            self.ensure_started()
        else:
            self._wake.set()
        return self.snapshot()

    def tick(self, now: float | None = None) -> float | None:
        """调度器单步：未启用返回 None；否则返回距离下次检查的建议等待秒数。"""
        if self.closed:
            return None
        if not self._tick_lock.acquire(blocking=False):
            return 1.0
        try:
            now_ts = time.time() if now is None else float(now)
            state = self._state.read()
            if str(state.get("mode") or "off") == "off":
                return None
            due_raw = state.get("next_run_epoch")
            try:
                due = float(due_raw)
            except (TypeError, ValueError):
                due = 0.0
            if due <= 0:
                mode = str(state.get("mode") or "off")
                daily_time = str(
                    state.get("daily_time") or SCAN_SCHEDULE_DEFAULT_DAILY_TIME
                )
                interval_minutes = int(
                    state.get("interval_minutes")
                    or SCAN_SCHEDULE_DEFAULT_INTERVAL_MINUTES
                )
                next_epoch = _scan_schedule_next_epoch(
                    mode, daily_time, interval_minutes, now_ts
                )
                self._record_runtime(next_epoch=next_epoch)
                return 30.0
            if now_ts < due:
                return max(1.0, min(30.0, due - now_ts))
            return self._trigger_due(now_ts, due)
        finally:
            self._tick_lock.release()

    def _active_index_job_id(self) -> str | None:
        try:
            raw = _index_service().store.read()
        except Exception:  # noqa: BLE001 - 状态不可读时按存在在途任务保守跳过
            return "unknown"
        for job_id, job in (raw.get("jobs") or {}).items():
            if not isinstance(job, dict):
                continue
            if str(job.get("status") or "") in TERMINAL:
                continue
            if str(job.get("job_type") or "") in {"asset.index", "asset.index.sync"}:
                return str(job.get("job_id") or job_id)
        return None

    def _trigger_due(self, now_ts: float, due: float) -> float:
        active_job_id = self._active_index_job_id()
        job_id: str | None = None
        if active_job_id is not None:
            outcome = "skipped_active_job"
            message = f"已有在途索引任务 {active_job_id}，已跳过本次定时增量扫描"
        else:
            slot = int(due)
            try:
                auth = AuthContext(
                    role="admin",
                    subject=SCAN_SCHEDULE_ACTOR_SUBJECT,
                    mode=SCAN_SCHEDULE_ACTOR_MODE,
                    identity_domain="system",
                )
                accepted = _index_service().submit(
                    "reindex",
                    {"background": True, "hash_files": True, "max_files": MAX_FILES},
                    auth,
                    f"scheduled-scan:{slot}",
                )
                job_id = str(accepted.get("job_id") or "")
                outcome = "submitted"
                message = f"已提交定时增量扫描任务 {job_id}"
                _LIFECYCLE_LOG.info("定时增量扫描已提交：%s", job_id)
            except CleanroomException as exc:
                outcome = "failed"
                message = f"定时扫描未触发（{exc.code}）：{exc.message}"
                _LIFECYCLE_LOG.warning("%s", message)
            except Exception as exc:  # noqa: BLE001 - 调度器不得因单次失败退出
                outcome = "failed"
                message = f"定时扫描未触发：{exc}"
                _LIFECYCLE_LOG.exception("定时增量扫描提交失败")
        state = self._state.read()
        mode = str(state.get("mode") or "off")
        daily_time = str(state.get("daily_time") or SCAN_SCHEDULE_DEFAULT_DAILY_TIME)
        interval_minutes = int(
            state.get("interval_minutes") or SCAN_SCHEDULE_DEFAULT_INTERVAL_MINUTES
        )
        next_epoch = _scan_schedule_next_epoch(
            mode, daily_time, interval_minutes, now_ts
        )
        self._record_runtime(
            next_epoch=next_epoch,
            triggered_at=_epoch_to_iso(now_ts),
            job_id=job_id,
            outcome=outcome,
            message=message,
        )
        if next_epoch is None:
            return 30.0
        return max(1.0, min(30.0, next_epoch - now_ts))

    def _record_runtime(
        self,
        *,
        next_epoch: float | None,
        triggered_at: str | None = None,
        job_id: str | None = None,
        outcome: str | None = None,
        message: str | None = None,
    ) -> None:
        def apply(state: dict[str, Any]) -> None:
            state["next_run_epoch"] = next_epoch
            if triggered_at is not None:
                state["last_triggered_at"] = triggered_at
            if job_id is not None:
                state["last_job_id"] = job_id
            if outcome is not None:
                state["last_outcome"] = outcome
            if message is not None:
                state["last_message"] = message

        self._state.mutate(apply)

    def _run(self) -> None:
        while not self._stop.is_set():
            try:
                delay = self.tick()
            except Exception:  # noqa: BLE001 - 调度线程必须自愈不退出
                _LIFECYCLE_LOG.exception("定时增量扫描调度异常")
                delay = 30.0
            timeout = None if delay is None else max(1.0, min(float(delay), 30.0))
            self._wake.wait(timeout=timeout)
            self._wake.clear()


_scan_schedule_default: ScanScheduleScheduler | None = None
_scan_schedule_lock = threading.Lock()


def scan_schedule_service() -> ScanScheduleScheduler:
    global _scan_schedule_default
    with _scan_schedule_lock:
        root = storage.data_root().resolve()
        if (
            _scan_schedule_default is None
            or _scan_schedule_default.root != root
            or _scan_schedule_default.closed
        ):
            if _scan_schedule_default is not None:
                _scan_schedule_default.shutdown()
            _scan_schedule_default = ScanScheduleScheduler()
        scheduler = _scan_schedule_default
    scheduler.ensure_started()
    return scheduler


def scan_schedule_snapshot() -> dict[str, Any]:
    return scan_schedule_service().snapshot()


def update_scan_schedule(
    payload: Any, *, now: float | None = None
) -> dict[str, Any]:
    return scan_schedule_service().update(payload, now=now)


def _shutdown_scan_schedule() -> None:
    global _scan_schedule_default
    with _scan_schedule_lock:
        scheduler = _scan_schedule_default
        _scan_schedule_default = None
    if scheduler is not None:
        scheduler.shutdown()
