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

"""基于 SQLite 的全局智能体确认计划卡一次性状态机与审计存储。"""

from __future__ import annotations

import contextlib
import inspect
import json
import uuid
from collections.abc import Awaitable, Callable, Mapping
from datetime import datetime, timedelta
from typing import Any

from gw.agent_runtime.adapters.global_tools_specs import (
    DEFAULT_PLAN_TTL_SECONDS,
    _iso,
    _parse_iso,
    _utc_now,
    sanitize_text,
)
from gw.agent_runtime.storage.sqlite import SQLiteDatabase
from gw.core.errors import CleanroomException, VersionConflictException


def _dumps(obj: Mapping[str, Any]) -> str:
    return json.dumps(dict(obj), ensure_ascii=False, sort_keys=True)


class GlobalPlanStore:
    """基于 runtime.sqlite3 的计划卡一次性状态机与审计存储。"""

    def __init__(
        self,
        database: SQLiteDatabase,
        *,
        default_ttl_seconds: int = DEFAULT_PLAN_TTL_SECONDS,
        clock: Callable[[], datetime] = _utc_now,
    ) -> None:
        self._db = database
        self._default_ttl_seconds = max(1, int(default_ttl_seconds))
        self._clock = clock
        self._inflight_plans: set[str] = set()

    def _append_audit(
        self, conn: Any, *, plan_id: str, event_type: str, actor_id: str,
        detail: Mapping[str, Any], created_at: str,
    ) -> None:
        conn.execute(
            "INSERT INTO global_agent_plan_audit "
            "(audit_id, plan_id, event_type, actor_id, detail_json, created_at) "
            "VALUES (?, ?, ?, ?, ?, ?)",
            (f"gaud-{uuid.uuid4().hex[:16]}", plan_id, event_type, actor_id, _dumps(detail), created_at),
        )

    @staticmethod
    def _row_to_plan_dict(row: Any) -> dict[str, Any]:
        return {
            "plan_id": str(row["plan_id"]), "session_id": str(row["session_id"]),
            "actor_id": str(row["actor_id"]), "owner_key": str(row["owner_key"]),
            "persona_id": str(row["persona_id"]), "tool_name": str(row["tool_name"]),
            "action_kind": str(row["action_kind"]), "status": str(row["status"]),
            "summary": str(row["summary"]), "target_summary": json.loads(row["target_summary_json"]),
            "affected_count": int(row["affected_count"]), "target_version": row["target_version"],
            "estimated_model_calls": int(row["estimated_model_calls"]),
            "payload": json.loads(row["payload_json"]),
            "receipt": json.loads(row["receipt_json"]) if row["receipt_json"] else None,
            "error_code": row["error_code"], "error_message": row["error_message"],
            "created_at": str(row["created_at"]), "expires_at": str(row["expires_at"]),
            "updated_at": str(row["updated_at"]), "executed_at": row["executed_at"],
        }

    def _mark_plan_status(
        self, conn: Any, *, plan_id: str, from_status: str, to_status: str,
        error_code: str, error_message: str, event_type: str, actor_id: str,
        detail: Mapping[str, Any], now_iso: str,
    ) -> int:
        updated = conn.execute(
            "UPDATE global_agent_plans SET status = ?, error_code = ?, error_message = ?, "
            "updated_at = ? WHERE plan_id = ? AND status = ?",
            (to_status, error_code, error_message, now_iso, plan_id, from_status),
        ).rowcount
        if updated == 1:
            self._append_audit(
                conn, plan_id=plan_id, event_type=event_type,
                actor_id=actor_id, detail=detail, created_at=now_iso,
            )
        return int(updated)

    def _fetch_plan_row(self, conn: Any, plan_id: str) -> Any:
        return conn.execute(
            "SELECT * FROM global_agent_plans WHERE plan_id = ?", (plan_id,)
        ).fetchone()

    def create_plan(
        self, *, session_id: str, actor_id: str, owner_key: str, persona_id: str,
        tool_name: str, action_kind: str, summary: str, target_summary: Mapping[str, Any],
        affected_count: int, target_version: int | None, estimated_model_calls: int,
        payload: Mapping[str, Any], ttl_seconds: int | None = None,
    ) -> dict[str, Any]:
        now = self._clock()
        ttl = self._default_ttl_seconds if ttl_seconds is None else max(1, int(ttl_seconds))
        created_at, expires_at = _iso(now), _iso(now + timedelta(seconds=ttl))
        plan_id = f"plan-{uuid.uuid4().hex[:16]}"
        conn = self._db.transaction()
        try:
            conn.execute(
                "INSERT INTO global_agent_plans ("
                "plan_id, session_id, actor_id, owner_key, persona_id, tool_name, action_kind, "
                "status, summary, target_summary_json, affected_count, target_version, "
                "estimated_model_calls, payload_json, receipt_json, error_code, error_message, "
                "created_at, expires_at, updated_at, executed_at"
                ") VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, ?, ?, ?, NULL)",
                (
                    plan_id, session_id, actor_id, owner_key, persona_id, tool_name, action_kind,
                    "pending", summary, _dumps(target_summary), max(0, int(affected_count)),
                    target_version, max(0, int(estimated_model_calls)), _dumps(payload),
                    created_at, expires_at, created_at,
                ),
            )
            self._append_audit(
                conn, plan_id=plan_id, event_type="created", actor_id=actor_id,
                detail={
                    "tool_name": tool_name, "action_kind": action_kind,
                    "affected_count": max(0, int(affected_count)),
                    "target_version": target_version,
                    "estimated_model_calls": max(0, int(estimated_model_calls)),
                },
                created_at=created_at,
            )
            row = self._fetch_plan_row(conn, plan_id)
            SQLiteDatabase.close_commit(conn)
            return self._row_to_plan_dict(row)
        except Exception:
            SQLiteDatabase.close_rollback(conn)
            raise

    def reconcile_on_startup(self, *, now: datetime | None = None) -> dict[str, int]:
        """服务启动/恢复时收敛陈旧 executing 为 failed，并将过期 pending 置为 expired。"""
        current = now or self._clock()
        now_iso = _iso(current)
        healed_executing = 0
        expired_pending = 0
        conn = self._db.transaction()
        try:
            for row in conn.execute(
                "SELECT plan_id, actor_id FROM global_agent_plans WHERE status = 'executing'"
            ).fetchall():
                pid = str(row["plan_id"])
                if pid in self._inflight_plans:
                    continue
                healed_executing += self._mark_plan_status(
                    conn, plan_id=pid, from_status="executing", to_status="failed",
                    error_code="PLAN_INTERRUPTED_ON_RESTART",
                    error_message="服务在计划执行期间异常中断重启，已安全收敛为失败且未静默重放，请核对现状后重试。",
                    event_type="interrupted_on_restart", actor_id="system:recovery",
                    detail={"previous_status": "executing", "converged_status": "failed"},
                    now_iso=now_iso,
                )
            for row in conn.execute(
                "SELECT plan_id, expires_at FROM global_agent_plans WHERE status = 'pending'"
            ).fetchall():
                pid = str(row["plan_id"])
                if _parse_iso(str(row["expires_at"])) <= current:
                    expired_pending += self._mark_plan_status(
                        conn, plan_id=pid, from_status="pending", to_status="expired",
                        error_code="PLAN_EXPIRED",
                        error_message="计划卡已超过有效确认期并自动失效，禁止静默执行。",
                        event_type="expired", actor_id="system:recovery",
                        detail={"reason": "ttl_elapsed_on_recovery"}, now_iso=now_iso,
                    )
            SQLiteDatabase.close_commit(conn)
            return {"healed_executing": healed_executing, "expired_pending": expired_pending}
        except Exception:
            SQLiteDatabase.close_rollback(conn)
            raise

    def _assert_owner(self, row: Any, owner_key: str) -> None:
        if str(row["owner_key"]) != owner_key:
            raise CleanroomException(403, "PLAN_FORBIDDEN", "无权访问或操作其他主体创建的确认计划卡")

    def get_plan(
        self, plan_id: str, *, owner_key: str, now: datetime | None = None
    ) -> dict[str, Any]:
        """冷读计划卡并执行主体校验、过期收敛与陈旧 executing 自愈。"""
        current = now or self._clock()
        now_iso = _iso(current)
        conn = self._db.transaction()
        try:
            row = self._fetch_plan_row(conn, plan_id)
            if row is None:
                SQLiteDatabase.close_rollback(conn)
                raise CleanroomException(404, "PLAN_NOT_FOUND", "确认计划卡不存在")
            self._assert_owner(row, owner_key)
            status_val = str(row["status"])
            if status_val == "pending" and _parse_iso(str(row["expires_at"])) <= current:
                self._mark_plan_status(
                    conn, plan_id=plan_id, from_status="pending", to_status="expired",
                    error_code="PLAN_EXPIRED", error_message="计划卡已过期失效，请重新生成确认计划。",
                    event_type="expired", actor_id="system:cold_read",
                    detail={"reason": "ttl_elapsed"}, now_iso=now_iso,
                )
                row = self._fetch_plan_row(conn, plan_id)
            elif status_val == "executing" and plan_id not in self._inflight_plans:
                self._mark_plan_status(
                    conn, plan_id=plan_id, from_status="executing", to_status="failed",
                    error_code="PLAN_INTERRUPTED_ON_RESTART",
                    error_message="检测到计划卡在重启前处于未完成执行态，已自动收敛为失败且未静默重放。",
                    event_type="interrupted_on_restart", actor_id="system:cold_read",
                    detail={"previous_status": "executing", "converged_status": "failed"},
                    now_iso=now_iso,
                )
                row = self._fetch_plan_row(conn, plan_id)
            SQLiteDatabase.close_commit(conn)
            plan = self._row_to_plan_dict(row)
            plan["audit_events"] = self.list_audit_events(plan_id)
            return plan
        except Exception:
            if conn:
                with contextlib.suppress(Exception):
                    SQLiteDatabase.close_rollback(conn)
            raise

    def cancel_plan(
        self, plan_id: str, *, owner_key: str, actor_id: str,
        reason: str = "", now: datetime | None = None,
    ) -> dict[str, Any]:
        """将待确认计划卡作废，后续不得被重复确认执行。"""
        now_iso = _iso(now or self._clock())
        conn = self._db.transaction()
        try:
            row = self._fetch_plan_row(conn, plan_id)
            if row is None:
                SQLiteDatabase.close_rollback(conn)
                raise CleanroomException(404, "PLAN_NOT_FOUND", "确认计划卡不存在")
            self._assert_owner(row, owner_key)
            status_val = str(row["status"])
            if status_val == "cancelled":
                SQLiteDatabase.close_commit(conn)
                plan = self._row_to_plan_dict(row)
                plan["audit_events"] = self.list_audit_events(plan_id)
                return plan
            conflict = {
                "executed": ("PLAN_ALREADY_EXECUTED", "计划卡已执行完成，无法取消"),
                "executing": ("PLAN_ALREADY_EXECUTING", "计划卡正在执行中，无法取消"),
                "expired": ("PLAN_EXPIRED", "计划卡已过期，无需取消"),
            }.get(status_val)
            if conflict is not None:
                SQLiteDatabase.close_rollback(conn)
                raise CleanroomException(409, conflict[0], conflict[1])
            conn.execute(
                "UPDATE global_agent_plans SET status = 'cancelled', "
                "error_code = 'PLAN_CANCELLED', error_message = ?, updated_at = ? "
                "WHERE plan_id = ? AND status IN ('pending', 'failed')",
                (reason.strip() or "用户已取消该确认计划", now_iso, plan_id),
            )
            self._append_audit(
                conn, plan_id=plan_id, event_type="cancelled", actor_id=actor_id,
                detail={"reason": reason.strip() or "user_cancelled"}, created_at=now_iso,
            )
            row = self._fetch_plan_row(conn, plan_id)
            SQLiteDatabase.close_commit(conn)
            plan = self._row_to_plan_dict(row)
            plan["audit_events"] = self.list_audit_events(plan_id)
            return plan
        except Exception:
            with contextlib.suppress(Exception):
                SQLiteDatabase.close_rollback(conn)
            raise

    def _reject_non_runnable_plan(
        self, conn: Any, row: Any, *, plan_id: str, actor_id: str,
        retry: bool, current: datetime, now_iso: str,
    ) -> dict[str, Any] | None:
        status_val = str(row["status"])
        if status_val == "executed":
            self._append_audit(
                conn, plan_id=plan_id, event_type="duplicate_confirm_blocked",
                actor_id=actor_id, detail={"reason": "already_executed"}, created_at=now_iso,
            )
            SQLiteDatabase.close_commit(conn)
            plan = self._row_to_plan_dict(row)
            plan["idempotent_replay"] = True
            plan["audit_events"] = self.list_audit_events(plan_id)
            return plan
        if status_val == "executing":
            if plan_id not in self._inflight_plans:
                self._mark_plan_status(
                    conn, plan_id=plan_id, from_status="executing", to_status="failed",
                    error_code="PLAN_INTERRUPTED_ON_RESTART",
                    error_message="检测到上次执行被服务重启中断，已收敛为失败；请核对后显式重试。",
                    event_type="interrupted_on_restart", actor_id="system:confirm_guard",
                    detail={"previous_status": "executing", "converged_status": "failed"},
                    now_iso=now_iso,
                )
                SQLiteDatabase.close_commit(conn)
                raise CleanroomException(
                    409, "PLAN_INTERRUPTED_ON_RESTART",
                    "计划上次执行因服务重启中断，已收敛为失败且未静默重放，请核对后重试",
                )
            self._append_audit(
                conn, plan_id=plan_id, event_type="duplicate_confirm_blocked",
                actor_id=actor_id, detail={"reason": "concurrent_executing"}, created_at=now_iso,
            )
            SQLiteDatabase.close_commit(conn)
            raise CleanroomException(409, "PLAN_ALREADY_EXECUTING", "计划卡正在执行中，已拦截并发重复确认")
        if status_val == "cancelled":
            SQLiteDatabase.close_rollback(conn)
            raise CleanroomException(409, "PLAN_CANCELLED", "计划卡已取消作废，不得再次确认执行")
        if status_val == "expired" or (
            status_val == "pending" and _parse_iso(str(row["expires_at"])) <= current
        ):
            if status_val == "pending":
                self._mark_plan_status(
                    conn, plan_id=plan_id, from_status="pending", to_status="expired",
                    error_code="PLAN_EXPIRED", error_message="计划卡已超过确认有效期，禁止执行。",
                    event_type="expired", actor_id=actor_id,
                    detail={"reason": "ttl_elapsed_on_confirm"}, now_iso=now_iso,
                )
                SQLiteDatabase.close_commit(conn)
            else:
                SQLiteDatabase.close_rollback(conn)
            raise CleanroomException(409, "PLAN_EXPIRED", "计划卡已过期失效，请重新发起确认")
        if status_val == "failed" and not retry:
            SQLiteDatabase.close_rollback(conn)
            raise CleanroomException(409, "PLAN_FAILED", "计划卡上次执行失败，请检查错误原因后点击安全重试")
        return None

    def _acquire_executing_plan(
        self, plan_id: str, *, owner_key: str, actor_id: str,
        expected_version: int | None, retry: bool, current: datetime, now_iso: str,
    ) -> tuple[dict[str, Any] | None, dict[str, Any] | None]:
        conn = self._db.transaction()
        try:
            row = self._fetch_plan_row(conn, plan_id)
            if row is None:
                SQLiteDatabase.close_rollback(conn)
                raise CleanroomException(404, "PLAN_NOT_FOUND", "确认计划卡不存在")
            self._assert_owner(row, owner_key)
            replay = self._reject_non_runnable_plan(
                conn, row, plan_id=plan_id, actor_id=actor_id,
                retry=retry, current=current, now_iso=now_iso,
            )
            if replay is not None:
                return replay, None
            allowed_from = "failed" if (str(row["status"]) == "failed" and retry) else "pending"
            new_target_version = expected_version if expected_version is not None else row["target_version"]
            payload_obj = json.loads(row["payload_json"])
            if expected_version is not None:
                payload_obj["expected_version"] = expected_version
            updated = conn.execute(
                "UPDATE global_agent_plans SET status = 'executing', "
                "target_version = ?, payload_json = ?, error_code = NULL, error_message = NULL, "
                "updated_at = ? WHERE plan_id = ? AND status = ?",
                (new_target_version, _dumps(payload_obj), now_iso, plan_id, allowed_from),
            ).rowcount
            if updated != 1:
                SQLiteDatabase.close_rollback(conn)
                raise CleanroomException(409, "PLAN_ALREADY_EXECUTING", "计划卡状态已变更，请勿重复确认")
            self._append_audit(
                conn, plan_id=plan_id, event_type="retry_started" if retry else "confirm_started",
                actor_id=actor_id, detail={"expected_version": new_target_version, "from_status": allowed_from},
                created_at=now_iso,
            )
            plan_snapshot = self._row_to_plan_dict(self._fetch_plan_row(conn, plan_id))
            SQLiteDatabase.close_commit(conn)
            return None, plan_snapshot
        except Exception:
            with contextlib.suppress(Exception):
                SQLiteDatabase.close_rollback(conn)
            raise

    def _record_plan_success(
        self, plan_id: str, actor_id: str, receipt_dict: dict[str, Any]
    ) -> dict[str, Any]:
        finished_iso = _iso(self._clock())
        conn_done = self._db.transaction()
        try:
            conn_done.execute(
                "UPDATE global_agent_plans SET status = 'executed', "
                "receipt_json = ?, error_code = NULL, error_message = NULL, "
                "updated_at = ?, executed_at = ? WHERE plan_id = ? AND status = 'executing'",
                (_dumps(receipt_dict), finished_iso, finished_iso, plan_id),
            )
            self._append_audit(
                conn_done, plan_id=plan_id, event_type="executed", actor_id=actor_id,
                detail={"receipt_keys": sorted(receipt_dict.keys())}, created_at=finished_iso,
            )
            done_row = self._fetch_plan_row(conn_done, plan_id)
            SQLiteDatabase.close_commit(conn_done)
        except Exception:
            SQLiteDatabase.close_rollback(conn_done)
            raise
        result = self._row_to_plan_dict(done_row)
        result["idempotent_replay"] = False
        result["audit_events"] = self.list_audit_events(plan_id)
        return result

    def _record_plan_failure(self, plan_id: str, actor_id: str, exc: Exception) -> None:
        failed_iso = _iso(self._clock())
        if isinstance(exc, VersionConflictException):
            err_status, err_code, err_msg = 409, exc.code or "VERSION_CONFLICT", sanitize_text(exc.message)
        elif isinstance(exc, CleanroomException):
            err_status, err_code, err_msg = exc.status_code, exc.code, sanitize_text(exc.message)
        else:
            err_status, err_code, err_msg = 500, "PLAN_EXECUTION_FAILED", sanitize_text(str(exc) or "计划执行失败")
        conn_fail = self._db.transaction()
        try:
            self._mark_plan_status(
                conn_fail, plan_id=plan_id, from_status="executing", to_status="failed",
                error_code=err_code, error_message=err_msg, event_type="failed",
                actor_id=actor_id, detail={"error_code": err_code, "error_message": err_msg},
                now_iso=failed_iso,
            )
            SQLiteDatabase.close_commit(conn_fail)
        except Exception:
            SQLiteDatabase.close_rollback(conn_fail)
        raise CleanroomException(err_status, err_code, err_msg) from None

    async def confirm_and_execute_plan(
        self, plan_id: str, *, owner_key: str, actor_id: str,
        executor: Callable[[dict[str, Any]], Mapping[str, Any] | Awaitable[Mapping[str, Any]]],
        expected_version: int | None = None, retry: bool = False, now: datetime | None = None,
    ) -> dict[str, Any]:
        """原子校验并执行计划卡：防重放、防并发双发、失败不误标成功、写审计。"""
        current = now or self._clock()
        replay, plan_snapshot = self._acquire_executing_plan(
            plan_id, owner_key=owner_key, actor_id=actor_id,
            expected_version=expected_version, retry=retry, current=current, now_iso=_iso(current),
        )
        if replay is not None:
            return replay
        if plan_snapshot is None:
            raise RuntimeError("Missing executing plan snapshot.")
        self._inflight_plans.add(plan_id)
        try:
            maybe_receipt = executor(plan_snapshot)
            receipt = await maybe_receipt if inspect.isawaitable(maybe_receipt) else maybe_receipt
            receipt_dict = dict(receipt) if isinstance(receipt, Mapping) else {"result": receipt}
            return self._record_plan_success(plan_id, actor_id, receipt_dict)
        except Exception as exc:
            self._record_plan_failure(plan_id, actor_id, exc)
            raise  # unreachable
        finally:
            self._inflight_plans.discard(plan_id)

    def record_unauthorized_write(
        self, *, plan_id: str | None, actor_id: str, tool_name: str, reason: str,
    ) -> None:
        """若存在关联 plan_id，记录未确认越权写入拦截审计。"""
        if not plan_id:
            return
        conn = self._db.transaction()
        try:
            if self._fetch_plan_row(conn, plan_id) is not None:
                self._append_audit(
                    conn, plan_id=plan_id, event_type="unauthorized_write_blocked",
                    actor_id=actor_id, detail={"tool_name": tool_name, "reason": reason},
                    created_at=_iso(self._clock()),
                )
                SQLiteDatabase.close_commit(conn)
            else:
                SQLiteDatabase.close_rollback(conn)
        except Exception:
            SQLiteDatabase.close_rollback(conn)

    def list_audit_events(self, plan_id: str) -> list[dict[str, Any]]:
        with self._db.connect() as conn:
            rows = conn.execute(
                "SELECT audit_id, plan_id, event_type, actor_id, detail_json, created_at "
                "FROM global_agent_plan_audit WHERE plan_id = ? ORDER BY rowid ASC",
                (plan_id,),
            ).fetchall()
        return [
            {
                "audit_id": str(r["audit_id"]), "plan_id": str(r["plan_id"]),
                "event_type": str(r["event_type"]), "actor_id": str(r["actor_id"]),
                "detail": json.loads(r["detail_json"]), "created_at": str(r["created_at"]),
            }
            for r in rows
        ]
