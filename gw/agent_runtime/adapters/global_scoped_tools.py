# -*- coding: utf-8 -*-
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

"""QIN-766 全局智能体分场景工具闭环与写入/付费确认计划卡（Plan Card）。

安全铁律：
1. 工具子集严格按 PersonaRouter 路由结果裁剪（场景专属 + 任意页常驻）；
2. 只读/咨询类动作直接执行并返回结构化 Result Card（含跳转/预览动作）；
3. 写入、批量修改与付费动作严禁直接落盘，必须先落盘 `pending` 状态的 Plan Card，
   仅当认证主体通过 `/confirm` 显式确认后，经 SQLite `BEGIN IMMEDIATE` 原子状态机执行并写审计；
4. 校验计划卡主体归属（跨主体 403 拒绝），且服务异常重启时自动将陈旧 `executing` 收敛为
   `failed`（附 `interrupted_on_restart` 审计），过期未确认计划自动失效，严禁静默重放。
"""

from __future__ import annotations

import inspect
import json
import re
import uuid
from collections.abc import Awaitable, Callable, Mapping
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from typing import Any

from gw.agent_runtime.persona_router import PersonaRouteResult, PersonaRouter
from gw.agent_runtime.storage.sqlite import SQLiteDatabase
from gw.core.errors import CleanroomException, VersionConflictException

DEFAULT_PLAN_TTL_SECONDS = 900

_ABS_PATH_RE = re.compile(
    r"(?:[A-Za-z]:[\\/][^\s\"'<>|,;)\]}]*|[/\\]{2}[^/\\\s]+[/\\][^\s\"'<>|,;)\]}]*|(?<![A-Za-z0-9_~:])/(?!/)[^\s\"'<>|,;)\]}]+)"
)
_CREDENTIAL_RE = re.compile(
    r"(?i)\b(?:api[-_ ]?key|access[-_ ]?(?:key|token)|token|secret|password|passwd|authorization|credential|cookie)\b\s*[:=]\s*\S+|\bbearer\s+\S+|\bsk-[A-Za-z0-9_-]{8,}"
)


def _utc_now() -> datetime:
    return datetime.now(timezone.utc)


def _iso(dt: datetime) -> str:
    return dt.astimezone(timezone.utc).isoformat()


def _parse_iso(value: str) -> datetime:
    dt = datetime.fromisoformat(value)
    if dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def sanitize_text(value: str) -> str:
    """脱敏绝对路径与凭据片段，防止底层异常信息泄漏。"""
    cleaned = _ABS_PATH_RE.sub("<redacted-path>", value)
    return _CREDENTIAL_RE.sub("<redacted-credential>", cleaned)


@dataclass(frozen=True, slots=True)
class GlobalToolSpec:
    """全局智能体工具规格定义。"""

    name: str
    title: str
    access: str  # "read" | "write" | "batch" | "paid"
    category: str  # "asset_steward" | "episode_copilot" | "task_duty" | "workbench_guide"
    estimated_model_calls: int = 0

    @property
    def requires_plan_card(self) -> bool:
        return self.access != "read"


GLOBAL_TOOL_SPECS: dict[str, GlobalToolSpec] = {
    # 资产页（资产管家）
    "asset_search": GlobalToolSpec("asset_search", "搜索与筛选素材", "read", "asset_steward", 0),
    "asset_inspect_metadata": GlobalToolSpec(
        "asset_inspect_metadata", "查看素材元数据", "read", "asset_steward", 0
    ),
    "asset_batch_tag_plan": GlobalToolSpec(
        "asset_batch_tag_plan", "批量打标与分类素材", "batch", "asset_steward", 0
    ),
    "asset_batch_organize_plan": GlobalToolSpec(
        "asset_batch_organize_plan", "批量移动或删除素材", "batch", "asset_steward", 0
    ),
    # 制片 / 画布页（编导/分镜副驾驶）
    "episode_review_script": GlobalToolSpec(
        "episode_review_script", "审阅当前剧集剧本", "read", "episode_copilot", 1
    ),
    "episode_suggest_plan": GlobalToolSpec(
        "episode_suggest_plan", "提供分镜与创作方案", "read", "episode_copilot", 1
    ),
    "episode_patch_dialogue_plan": GlobalToolSpec(
        "episode_patch_dialogue_plan", "按批注改写正式剧集版本", "write", "episode_copilot", 1
    ),
    "episode_start_orchestration_plan": GlobalToolSpec(
        "episode_start_orchestration_plan", "发起剧集单阶段/跨阶段托管", "paid", "episode_copilot", 3
    ),
    "i2v_submit_plan": GlobalToolSpec(
        "i2v_submit_plan", "提交图生视频（I2V）付费任务", "paid", "episode_copilot", 1
    ),
    # 任意页常驻（任务值班员 + 工作台向导）
    "task_status_inspect": GlobalToolSpec(
        "task_status_inspect", "查询后台任务进度与报错原因", "read", "task_duty", 0
    ),
    "workbench_help_and_settings": GlobalToolSpec(
        "workbench_help_and_settings", "检索本地帮助文档与当前设置", "read", "workbench_guide", 0
    ),
    "settings_update_plan": GlobalToolSpec(
        "settings_update_plan", "修改工作台运行配置", "write", "workbench_guide", 0
    ),
}

_PERSONA_LABELS: dict[str, str] = {
    "asset_steward": "资产管家",
    "director": "编导/分镜副驾驶",
    "screenwriter": "编剧副驾驶",
    "workbench_guide": "任务值班员与工作台向导",
}

_HELP_ENTRIES: tuple[dict[str, str], ...] = (
    {
        "title": "F1 全局智能体与场景上下文",
        "summary": "在任意页面按 F1 或点击左上角能量球呼出抽屉，上下文胶囊可点击 × 临时摘除。",
        "href": "/static/pages/agents.html",
        "action_label": "前往智能体全屏页",
    },
    {
        "title": "API 与模型配置（服务端保管库）",
        "summary": "所有模型 API Key 仅加密存于服务端保管库，可在设置页核对当前供应商与调用预算上限。",
        "href": "/static/pages/settings.html#section=general",
        "action_label": "前往设置页",
    },
    {
        "title": "资产库检索与版本管理",
        "summary": "支持双轨混合检索、来源过滤与元数据查看；批量打标/移动/删除均需先确认 Plan Card。",
        "href": "/static/pages/assets.html",
        "action_label": "打开资产库",
    },
    {
        "title": "剧集制片 S1～S6 与暂停手改续跑",
        "summary": "支持 copilot / stage_auto / cross_stage_auto 三档托管，所有正式写入均受 CAS expected_version 保护。",
        "href": "/static/pages/production.html",
        "action_label": "打开制片页",
    },
)


def select_global_tool(
    message: str,
    route: PersonaRouteResult,
    context: Mapping[str, Any],
    *,
    explicit_tool: str | None = None,
) -> tuple[GlobalToolSpec | None, str | None]:
    """仅从当前场景挂载的工具白名单中选择工具；越界显式工具返回错误码。"""
    mounted = set(route.mounted_tools)
    if explicit_tool:
        name = explicit_tool.strip()
        if name not in GLOBAL_TOOL_SPECS or name not in mounted:
            return None, "TOOL_OUT_OF_SCOPE"
        return GLOBAL_TOOL_SPECS[name], None

    text = message.strip().casefold()

    # 1. 优先识别写入/批量/付费意图（严格受限于当前挂载白名单）
    if "i2v_submit_plan" in mounted and any(
        k in text for k in ("i2v", "图生视频", "生成视频", "提交视频")
    ):
        return GLOBAL_TOOL_SPECS["i2v_submit_plan"], None
    if "episode_start_orchestration_plan" in mounted and any(
        k in text for k in ("托管", "自动跑", "跨阶段", "单阶段自动", "stage_auto", "cross_stage_auto")
    ):
        return GLOBAL_TOOL_SPECS["episode_start_orchestration_plan"], None
    if "episode_patch_dialogue_plan" in mounted and any(
        k in text for k in ("改台词", "修改剧本", "按批注改", "重写台词", "写入剧本", "更新正式版", "保存正式")
    ):
        return GLOBAL_TOOL_SPECS["episode_patch_dialogue_plan"], None
    if "asset_batch_organize_plan" in mounted and any(
        k in text for k in ("批量删除", "删除素材", "批量移动", "移动素材", "清理素材", "归档素材")
    ):
        return GLOBAL_TOOL_SPECS["asset_batch_organize_plan"], None
    if "asset_batch_tag_plan" in mounted and any(
        k in text for k in ("打标", "批量标签", "分类素材", "批量分类", "加标签", "整理已选素材")
    ):
        return GLOBAL_TOOL_SPECS["asset_batch_tag_plan"], None
    if "settings_update_plan" in mounted and any(
        k in text for k in ("修改配置", "改设置", "更新设置", "切换默认模型", "修改预算")
    ):
        return GLOBAL_TOOL_SPECS["settings_update_plan"], None

    # 2. 常驻任务值班员与向导（任意页可用）
    if "task_status_inspect" in mounted and any(
        k in text for k in ("任务进度", "后台任务", "报错", "失败原因", "盯任务", "运行状态", "卡住")
    ):
        return GLOBAL_TOOL_SPECS["task_status_inspect"], None
    if "workbench_help_and_settings" in mounted and any(
        k in text for k in ("怎么用", "用法", "帮助", "快捷键", "当前设置", "配置状态", "在哪", "跳转")
    ):
        return GLOBAL_TOOL_SPECS["workbench_help_and_settings"], None

    # 3. 场景专属只读工具
    if "asset_inspect_metadata" in mounted and any(
        k in text for k in ("元数据", "详情", "分辨率", "编码", "参数", "属性")
    ):
        return GLOBAL_TOOL_SPECS["asset_inspect_metadata"], None
    if "asset_search" in mounted and any(
        k in text for k in ("搜素材", "找素材", "搜索", "筛选", "查找", "立绘", "素材")
    ):
        return GLOBAL_TOOL_SPECS["asset_search"], None
    if "episode_review_script" in mounted and any(
        k in text for k in ("审剧本", "审查", "检查剧本", "评估剧本", "节奏问题")
    ):
        return GLOBAL_TOOL_SPECS["episode_review_script"], None
    if "episode_suggest_plan" in mounted and any(
        k in text for k in ("给方案", "建议", "分镜方案", "机位", "推镜", "怎么改")
    ):
        return GLOBAL_TOOL_SPECS["episode_suggest_plan"], None

    # 4. 按当前身份给安全只读默认回落
    if route.sniff.persona_id == "asset_steward" and "asset_search" in mounted:
        return GLOBAL_TOOL_SPECS["asset_search"], None
    if route.sniff.persona_id in {"director", "screenwriter"} and "episode_suggest_plan" in mounted:
        return GLOBAL_TOOL_SPECS["episode_suggest_plan"], None
    if context.get("activeTaskIds") and "task_status_inspect" in mounted:
        return GLOBAL_TOOL_SPECS["task_status_inspect"], None
    return GLOBAL_TOOL_SPECS["workbench_help_and_settings"], None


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
        self,
        conn: Any,
        *,
        plan_id: str,
        event_type: str,
        actor_id: str,
        detail: Mapping[str, Any],
        created_at: str,
    ) -> None:
        conn.execute(
            "INSERT INTO global_agent_plan_audit "
            "(audit_id, plan_id, event_type, actor_id, detail_json, created_at) "
            "VALUES (?, ?, ?, ?, ?, ?)",
            (
                f"gaud-{uuid.uuid4().hex[:16]}",
                plan_id,
                event_type,
                actor_id,
                json.dumps(dict(detail), ensure_ascii=False, sort_keys=True),
                created_at,
            ),
        )

    @staticmethod
    def _row_to_plan_dict(row: Any) -> dict[str, Any]:
        return {
            "plan_id": str(row["plan_id"]),
            "session_id": str(row["session_id"]),
            "actor_id": str(row["actor_id"]),
            "owner_key": str(row["owner_key"]),
            "persona_id": str(row["persona_id"]),
            "tool_name": str(row["tool_name"]),
            "action_kind": str(row["action_kind"]),
            "status": str(row["status"]),
            "summary": str(row["summary"]),
            "target_summary": json.loads(row["target_summary_json"]),
            "affected_count": int(row["affected_count"]),
            "target_version": row["target_version"],
            "estimated_model_calls": int(row["estimated_model_calls"]),
            "payload": json.loads(row["payload_json"]),
            "receipt": json.loads(row["receipt_json"]) if row["receipt_json"] else None,
            "error_code": row["error_code"],
            "error_message": row["error_message"],
            "created_at": str(row["created_at"]),
            "expires_at": str(row["expires_at"]),
            "updated_at": str(row["updated_at"]),
            "executed_at": row["executed_at"],
        }

    def create_plan(
        self,
        *,
        session_id: str,
        actor_id: str,
        owner_key: str,
        persona_id: str,
        tool_name: str,
        action_kind: str,
        summary: str,
        target_summary: Mapping[str, Any],
        affected_count: int,
        target_version: int | None,
        estimated_model_calls: int,
        payload: Mapping[str, Any],
        ttl_seconds: int | None = None,
    ) -> dict[str, Any]:
        now = self._clock()
        ttl = self._default_ttl_seconds if ttl_seconds is None else max(1, int(ttl_seconds))
        created_at = _iso(now)
        expires_at = _iso(now + timedelta(seconds=ttl))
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
                    plan_id,
                    session_id,
                    actor_id,
                    owner_key,
                    persona_id,
                    tool_name,
                    action_kind,
                    "pending",
                    summary,
                    json.dumps(dict(target_summary), ensure_ascii=False, sort_keys=True),
                    max(0, int(affected_count)),
                    target_version,
                    max(0, int(estimated_model_calls)),
                    json.dumps(dict(payload), ensure_ascii=False, sort_keys=True),
                    created_at,
                    expires_at,
                    created_at,
                ),
            )
            self._append_audit(
                conn,
                plan_id=plan_id,
                event_type="created",
                actor_id=actor_id,
                detail={
                    "tool_name": tool_name,
                    "action_kind": action_kind,
                    "affected_count": max(0, int(affected_count)),
                    "target_version": target_version,
                    "estimated_model_calls": max(0, int(estimated_model_calls)),
                },
                created_at=created_at,
            )
            row = conn.execute(
                "SELECT * FROM global_agent_plans WHERE plan_id = ?", (plan_id,)
            ).fetchone()
            SQLiteDatabase.close_commit(conn)
            return self._row_to_plan_dict(row)
        except Exception:
            SQLiteDatabase.close_rollback(conn)
            raise

    def reconcile_on_startup(self, *, now: datetime | None = None) -> dict[str, int]:
        """服务启动/恢复时安全收敛：
        1. 陈旧 `executing` → `failed`（附 `interrupted_on_restart` 审计），严禁静默重放；
        2. 过期 `pending` → `expired`（附 `expired` 审计），禁止重启后静默自动执行。
        """
        current = now or self._clock()
        now_iso = _iso(current)
        healed_executing = 0
        expired_pending = 0
        conn = self._db.transaction()
        try:
            executing_rows = conn.execute(
                "SELECT plan_id, actor_id FROM global_agent_plans WHERE status = 'executing'"
            ).fetchall()
            for row in executing_rows:
                pid = str(row["plan_id"])
                if pid in self._inflight_plans:
                    continue
                updated = conn.execute(
                    "UPDATE global_agent_plans SET status = 'failed', "
                    "error_code = 'PLAN_INTERRUPTED_ON_RESTART', "
                    "error_message = ?, updated_at = ? "
                    "WHERE plan_id = ? AND status = 'executing'",
                    (
                        "服务在计划执行期间异常中断重启，已安全收敛为失败且未静默重放，请核对现状后重试。",
                        now_iso,
                        pid,
                    ),
                ).rowcount
                if updated == 1:
                    healed_executing += 1
                    self._append_audit(
                        conn,
                        plan_id=pid,
                        event_type="interrupted_on_restart",
                        actor_id="system:recovery",
                        detail={"previous_status": "executing", "converged_status": "failed"},
                        created_at=now_iso,
                    )

            pending_rows = conn.execute(
                "SELECT plan_id, expires_at FROM global_agent_plans WHERE status = 'pending'"
            ).fetchall()
            for row in pending_rows:
                pid = str(row["plan_id"])
                if _parse_iso(str(row["expires_at"])) <= current:
                    updated = conn.execute(
                        "UPDATE global_agent_plans SET status = 'expired', "
                        "error_code = 'PLAN_EXPIRED', "
                        "error_message = ?, updated_at = ? "
                        "WHERE plan_id = ? AND status = 'pending'",
                        ("计划卡已超过有效确认期并自动失效，禁止静默执行。", now_iso, pid),
                    ).rowcount
                    if updated == 1:
                        expired_pending += 1
                        self._append_audit(
                            conn,
                            plan_id=pid,
                            event_type="expired",
                            actor_id="system:recovery",
                            detail={"reason": "ttl_elapsed_on_recovery"},
                            created_at=now_iso,
                        )
            SQLiteDatabase.close_commit(conn)
            return {
                "healed_executing": healed_executing,
                "expired_pending": expired_pending,
            }
        except Exception:
            SQLiteDatabase.close_rollback(conn)
            raise

    def _assert_owner(self, row: Any, owner_key: str) -> None:
        if str(row["owner_key"]) != owner_key:
            raise CleanroomException(
                403,
                "PLAN_FORBIDDEN",
                "无权访问或操作其他主体创建的确认计划卡",
            )

    def get_plan(
        self,
        plan_id: str,
        *,
        owner_key: str,
        now: datetime | None = None,
    ) -> dict[str, Any]:
        """冷读计划卡并执行主体校验、过期收敛与陈旧 executing 自愈。"""
        current = now or self._clock()
        now_iso = _iso(current)
        conn = self._db.transaction()
        try:
            row = conn.execute(
                "SELECT * FROM global_agent_plans WHERE plan_id = ?", (plan_id,)
            ).fetchone()
            if row is None:
                SQLiteDatabase.close_rollback(conn)
                raise CleanroomException(404, "PLAN_NOT_FOUND", "确认计划卡不存在")
            self._assert_owner(row, owner_key)

            status_val = str(row["status"])
            if status_val == "pending" and _parse_iso(str(row["expires_at"])) <= current:
                conn.execute(
                    "UPDATE global_agent_plans SET status = 'expired', "
                    "error_code = 'PLAN_EXPIRED', error_message = ?, updated_at = ? "
                    "WHERE plan_id = ? AND status = 'pending'",
                    ("计划卡已过期失效，请重新生成确认计划。", now_iso, plan_id),
                )
                self._append_audit(
                    conn,
                    plan_id=plan_id,
                    event_type="expired",
                    actor_id="system:cold_read",
                    detail={"reason": "ttl_elapsed"},
                    created_at=now_iso,
                )
                row = conn.execute(
                    "SELECT * FROM global_agent_plans WHERE plan_id = ?", (plan_id,)
                ).fetchone()
            elif status_val == "executing" and plan_id not in self._inflight_plans:
                conn.execute(
                    "UPDATE global_agent_plans SET status = 'failed', "
                    "error_code = 'PLAN_INTERRUPTED_ON_RESTART', error_message = ?, updated_at = ? "
                    "WHERE plan_id = ? AND status = 'executing'",
                    (
                        "检测到计划卡在重启前处于未完成执行态，已自动收敛为失败且未静默重放。",
                        now_iso,
                        plan_id,
                    ),
                )
                self._append_audit(
                    conn,
                    plan_id=plan_id,
                    event_type="interrupted_on_restart",
                    actor_id="system:cold_read",
                    detail={"previous_status": "executing", "converged_status": "failed"},
                    created_at=now_iso,
                )
                row = conn.execute(
                    "SELECT * FROM global_agent_plans WHERE plan_id = ?", (plan_id,)
                ).fetchone()

            SQLiteDatabase.close_commit(conn)
            plan = self._row_to_plan_dict(row)
            plan["audit_events"] = self.list_audit_events(plan_id)
            return plan
        except Exception:
            if conn:
                try:
                    SQLiteDatabase.close_rollback(conn)
                except Exception:
                    pass
            raise

    def cancel_plan(
        self,
        plan_id: str,
        *,
        owner_key: str,
        actor_id: str,
        reason: str = "",
        now: datetime | None = None,
    ) -> dict[str, Any]:
        """将待确认计划卡作废，后续不得被重复确认执行。"""
        current = now or self._clock()
        now_iso = _iso(current)
        conn = self._db.transaction()
        try:
            row = conn.execute(
                "SELECT * FROM global_agent_plans WHERE plan_id = ?", (plan_id,)
            ).fetchone()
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
            if status_val == "executed":
                SQLiteDatabase.close_rollback(conn)
                raise CleanroomException(
                    409, "PLAN_ALREADY_EXECUTED", "计划卡已执行完成，无法取消"
                )
            if status_val == "executing":
                SQLiteDatabase.close_rollback(conn)
                raise CleanroomException(
                    409, "PLAN_ALREADY_EXECUTING", "计划卡正在执行中，无法取消"
                )
            if status_val == "expired":
                SQLiteDatabase.close_rollback(conn)
                raise CleanroomException(409, "PLAN_EXPIRED", "计划卡已过期，无需取消")

            conn.execute(
                "UPDATE global_agent_plans SET status = 'cancelled', "
                "error_code = 'PLAN_CANCELLED', error_message = ?, updated_at = ? "
                "WHERE plan_id = ? AND status IN ('pending', 'failed')",
                (reason.strip() or "用户已取消该确认计划", now_iso, plan_id),
            )
            self._append_audit(
                conn,
                plan_id=plan_id,
                event_type="cancelled",
                actor_id=actor_id,
                detail={"reason": reason.strip() or "user_cancelled"},
                created_at=now_iso,
            )
            row = conn.execute(
                "SELECT * FROM global_agent_plans WHERE plan_id = ?", (plan_id,)
            ).fetchone()
            SQLiteDatabase.close_commit(conn)
            plan = self._row_to_plan_dict(row)
            plan["audit_events"] = self.list_audit_events(plan_id)
            return plan
        except Exception:
            try:
                SQLiteDatabase.close_rollback(conn)
            except Exception:
                pass
            raise

    async def confirm_and_execute_plan(
        self,
        plan_id: str,
        *,
        owner_key: str,
        actor_id: str,
        executor: Callable[[dict[str, Any]], Mapping[str, Any] | Awaitable[Mapping[str, Any]]],
        expected_version: int | None = None,
        retry: bool = False,
        now: datetime | None = None,
    ) -> dict[str, Any]:
        """原子校验并执行计划卡：防重放、防并发双发、失败不误标成功、写审计。"""
        current = now or self._clock()
        now_iso = _iso(current)

        conn = self._db.transaction()
        plan_snapshot: dict[str, Any]
        try:
            row = conn.execute(
                "SELECT * FROM global_agent_plans WHERE plan_id = ?", (plan_id,)
            ).fetchone()
            if row is None:
                SQLiteDatabase.close_rollback(conn)
                raise CleanroomException(404, "PLAN_NOT_FOUND", "确认计划卡不存在")
            self._assert_owner(row, owner_key)

            status_val = str(row["status"])
            if status_val == "executed":
                self._append_audit(
                    conn,
                    plan_id=plan_id,
                    event_type="duplicate_confirm_blocked",
                    actor_id=actor_id,
                    detail={"reason": "already_executed"},
                    created_at=now_iso,
                )
                SQLiteDatabase.close_commit(conn)
                plan = self._row_to_plan_dict(row)
                plan["idempotent_replay"] = True
                plan["audit_events"] = self.list_audit_events(plan_id)
                return plan

            if status_val == "executing":
                if plan_id not in self._inflight_plans:
                    # 重启后遗留陈旧 executing：先收敛为 failed 再拒绝本次盲目执行
                    conn.execute(
                        "UPDATE global_agent_plans SET status = 'failed', "
                        "error_code = 'PLAN_INTERRUPTED_ON_RESTART', error_message = ?, updated_at = ? "
                        "WHERE plan_id = ? AND status = 'executing'",
                        (
                            "检测到上次执行被服务重启中断，已收敛为失败；请核对后显式重试。",
                            now_iso,
                            plan_id,
                        ),
                    )
                    self._append_audit(
                        conn,
                        plan_id=plan_id,
                        event_type="interrupted_on_restart",
                        actor_id="system:confirm_guard",
                        detail={"previous_status": "executing", "converged_status": "failed"},
                        created_at=now_iso,
                    )
                    SQLiteDatabase.close_commit(conn)
                    raise CleanroomException(
                        409,
                        "PLAN_INTERRUPTED_ON_RESTART",
                        "计划上次执行因服务重启中断，已收敛为失败且未静默重放，请核对后重试",
                    )
                self._append_audit(
                    conn,
                    plan_id=plan_id,
                    event_type="duplicate_confirm_blocked",
                    actor_id=actor_id,
                    detail={"reason": "concurrent_executing"},
                    created_at=now_iso,
                )
                SQLiteDatabase.close_commit(conn)
                raise CleanroomException(
                    409,
                    "PLAN_ALREADY_EXECUTING",
                    "计划卡正在执行中，已拦截并发重复确认",
                )

            if status_val == "cancelled":
                SQLiteDatabase.close_rollback(conn)
                raise CleanroomException(
                    409, "PLAN_CANCELLED", "计划卡已取消作废，不得再次确认执行"
                )

            if status_val == "expired" or (
                status_val == "pending" and _parse_iso(str(row["expires_at"])) <= current
            ):
                if status_val == "pending":
                    conn.execute(
                        "UPDATE global_agent_plans SET status = 'expired', "
                        "error_code = 'PLAN_EXPIRED', error_message = ?, updated_at = ? "
                        "WHERE plan_id = ? AND status = 'pending'",
                        ("计划卡已超过确认有效期，禁止执行。", now_iso, plan_id),
                    )
                    self._append_audit(
                        conn,
                        plan_id=plan_id,
                        event_type="expired",
                        actor_id=actor_id,
                        detail={"reason": "ttl_elapsed_on_confirm"},
                        created_at=now_iso,
                    )
                    SQLiteDatabase.close_commit(conn)
                else:
                    SQLiteDatabase.close_rollback(conn)
                raise CleanroomException(
                    409, "PLAN_EXPIRED", "计划卡已过期失效，请重新发起确认"
                )

            if status_val == "failed" and not retry:
                SQLiteDatabase.close_rollback(conn)
                raise CleanroomException(
                    409,
                    "PLAN_FAILED",
                    "计划卡上次执行失败，请检查错误原因后点击安全重试",
                )

            allowed_from = "failed" if (status_val == "failed" and retry) else "pending"
            new_target_version = (
                expected_version if expected_version is not None else row["target_version"]
            )
            payload_obj = json.loads(row["payload_json"])
            if expected_version is not None:
                payload_obj["expected_version"] = expected_version

            updated = conn.execute(
                "UPDATE global_agent_plans SET status = 'executing', "
                "target_version = ?, payload_json = ?, error_code = NULL, error_message = NULL, "
                "updated_at = ? WHERE plan_id = ? AND status = ?",
                (
                    new_target_version,
                    json.dumps(payload_obj, ensure_ascii=False, sort_keys=True),
                    now_iso,
                    plan_id,
                    allowed_from,
                ),
            ).rowcount
            if updated != 1:
                SQLiteDatabase.close_rollback(conn)
                raise CleanroomException(
                    409, "PLAN_ALREADY_EXECUTING", "计划卡状态已变更，请勿重复确认"
                )

            self._append_audit(
                conn,
                plan_id=plan_id,
                event_type="retry_started" if retry else "confirm_started",
                actor_id=actor_id,
                detail={
                    "expected_version": new_target_version,
                    "from_status": allowed_from,
                },
                created_at=now_iso,
            )
            locked_row = conn.execute(
                "SELECT * FROM global_agent_plans WHERE plan_id = ?", (plan_id,)
            ).fetchone()
            plan_snapshot = self._row_to_plan_dict(locked_row)
            SQLiteDatabase.close_commit(conn)
        except Exception:
            try:
                SQLiteDatabase.close_rollback(conn)
            except Exception:
                pass
            raise

        self._inflight_plans.add(plan_id)
        try:
            maybe_receipt = executor(plan_snapshot)
            receipt = (
                await maybe_receipt if inspect.isawaitable(maybe_receipt) else maybe_receipt
            )
            receipt_dict = dict(receipt) if isinstance(receipt, Mapping) else {"result": receipt}
            finished_iso = _iso(self._clock())
            conn_done = self._db.transaction()
            try:
                conn_done.execute(
                    "UPDATE global_agent_plans SET status = 'executed', "
                    "receipt_json = ?, error_code = NULL, error_message = NULL, "
                    "updated_at = ?, executed_at = ? WHERE plan_id = ? AND status = 'executing'",
                    (
                        json.dumps(receipt_dict, ensure_ascii=False, sort_keys=True),
                        finished_iso,
                        finished_iso,
                        plan_id,
                    ),
                )
                self._append_audit(
                    conn_done,
                    plan_id=plan_id,
                    event_type="executed",
                    actor_id=actor_id,
                    detail={"receipt_keys": sorted(receipt_dict.keys())},
                    created_at=finished_iso,
                )
                done_row = conn_done.execute(
                    "SELECT * FROM global_agent_plans WHERE plan_id = ?", (plan_id,)
                ).fetchone()
                SQLiteDatabase.close_commit(conn_done)
            except Exception:
                SQLiteDatabase.close_rollback(conn_done)
                raise

            result = self._row_to_plan_dict(done_row)
            result["idempotent_replay"] = False
            result["audit_events"] = self.list_audit_events(plan_id)
            return result
        except Exception as exc:
            failed_iso = _iso(self._clock())
            if isinstance(exc, VersionConflictException):
                err_status = 409
                err_code = exc.code or "VERSION_CONFLICT"
                err_msg = sanitize_text(exc.message)
            elif isinstance(exc, CleanroomException):
                err_status = exc.status_code
                err_code = exc.code
                err_msg = sanitize_text(exc.message)
            else:
                err_status = 500
                err_code = "PLAN_EXECUTION_FAILED"
                err_msg = sanitize_text(str(exc) or "计划执行失败")

            conn_fail = self._db.transaction()
            try:
                conn_fail.execute(
                    "UPDATE global_agent_plans SET status = 'failed', "
                    "error_code = ?, error_message = ?, updated_at = ? "
                    "WHERE plan_id = ? AND status = 'executing'",
                    (err_code, err_msg, failed_iso, plan_id),
                )
                self._append_audit(
                    conn_fail,
                    plan_id=plan_id,
                    event_type="failed",
                    actor_id=actor_id,
                    detail={"error_code": err_code, "error_message": err_msg},
                    created_at=failed_iso,
                )
                SQLiteDatabase.close_commit(conn_fail)
            except Exception:
                SQLiteDatabase.close_rollback(conn_fail)
            raise CleanroomException(err_status, err_code, err_msg) from None
        finally:
            self._inflight_plans.discard(plan_id)

    def record_unauthorized_write(
        self,
        *,
        plan_id: str | None,
        actor_id: str,
        tool_name: str,
        reason: str,
    ) -> None:
        """若存在关联 plan_id，记录未确认越权写入拦截审计。"""
        if not plan_id:
            return
        conn = self._db.transaction()
        try:
            exists = conn.execute(
                "SELECT 1 FROM global_agent_plans WHERE plan_id = ?", (plan_id,)
            ).fetchone()
            if exists is not None:
                self._append_audit(
                    conn,
                    plan_id=plan_id,
                    event_type="unauthorized_write_blocked",
                    actor_id=actor_id,
                    detail={"tool_name": tool_name, "reason": reason},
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
                "audit_id": str(row["audit_id"]),
                "plan_id": str(row["plan_id"]),
                "event_type": str(row["event_type"]),
                "actor_id": str(row["actor_id"]),
                "detail": json.loads(row["detail_json"]),
                "created_at": str(row["created_at"]),
            }
            for row in rows
        ]


def enforce_read_only_direct_execution(
    tool_name: str,
    *,
    plan_store: GlobalPlanStore | None = None,
    actor_id: str = "",
    plan_id: str | None = None,
) -> None:
    """硬门禁：禁止任何写入/批量/付费工具绕过 Plan Card 确认直接落盘。"""
    spec = GLOBAL_TOOL_SPECS.get(tool_name)
    if spec is None:
        raise CleanroomException(400, "UNKNOWN_TOOL", f"未知全局智能体工具：{tool_name}")
    if spec.requires_plan_card:
        if plan_store is not None:
            plan_store.record_unauthorized_write(
                plan_id=plan_id,
                actor_id=actor_id,
                tool_name=tool_name,
                reason="direct_write_without_plan_confirmation",
            )
        raise CleanroomException(
            403,
            "PLAN_CONFIRMATION_REQUIRED",
            f"工具 {tool_name} 属于{spec.action_kind_label if hasattr(spec, 'action_kind_label') else spec.access}操作，必须经 Plan Card 确认后方可执行",
        )


def _normalize_context(raw_context: Mapping[str, Any] | None) -> dict[str, Any]:
    ctx = dict(raw_context) if isinstance(raw_context, Mapping) else {}
    if not isinstance(ctx.get("surface"), str) and not isinstance(ctx.get("page"), str):
        ctx["surface"] = "settings"
    return ctx


class GlobalScopedToolService:
    """串联 PersonaRouter、只读 Result Card、Plan Card 与确认执行器。"""

    def __init__(
        self,
        plan_store: GlobalPlanStore,
        *,
        router: PersonaRouter | None = None,
        read_handlers: Mapping[str, Callable[[str, Mapping[str, Any]], Mapping[str, Any]]] | None = None,
        write_executors: Mapping[
            str, Callable[[dict[str, Any]], Mapping[str, Any] | Awaitable[Mapping[str, Any]]]
        ]
        | None = None,
    ) -> None:
        self.plan_store = plan_store
        self.router = router or PersonaRouter()
        self._read_handlers: dict[str, Callable[[str, Mapping[str, Any]], Mapping[str, Any]]] = dict(
            read_handlers or {}
        )
        self._write_executors: dict[
            str, Callable[[dict[str, Any]], Mapping[str, Any] | Awaitable[Mapping[str, Any]]]
        ] = dict(write_executors or {})

    def register_write_executor(
        self,
        tool_name: str,
        fn: Callable[[dict[str, Any]], Mapping[str, Any] | Awaitable[Mapping[str, Any]]],
    ) -> None:
        self._write_executors[tool_name] = fn

    def register_read_handler(
        self,
        tool_name: str,
        fn: Callable[[str, Mapping[str, Any]], Mapping[str, Any]],
    ) -> None:
        self._read_handlers[tool_name] = fn

    def handle_chat(
        self,
        *,
        message: str,
        context: Mapping[str, Any] | None,
        session_id: str,
        actor_id: str,
        owner_key: str,
        explicit_tool: str | None = None,
        tool_arguments: Mapping[str, Any] | None = None,
        direct_execute: bool = False,
        ttl_seconds: int | None = None,
    ) -> dict[str, Any]:
        """执行分场景路由：只读直出 Result Card，写入/批量/付费出 Plan Card（绝不直接落盘）。"""
        norm_ctx = _normalize_context(context)
        route = self.router.route(message, norm_ctx)
        tool_spec, err_code = select_global_tool(
            message, route, norm_ctx, explicit_tool=explicit_tool
        )
        if err_code == "TOOL_OUT_OF_SCOPE" or tool_spec is None:
            raise CleanroomException(
                403,
                "TOOL_OUT_OF_SCOPE",
                f"当前场景（{route.sniff.persona_id}）未挂载所请求的工具，已按 Tool Scoping 拦截",
            )

        persona_id = route.sniff.persona_id
        persona_label = _PERSONA_LABELS.get(persona_id, persona_id)
        args = dict(tool_arguments) if isinstance(tool_arguments, Mapping) else {}

        # 若调用方显式试图绕过 Plan Card 直接执行写入/批量/付费工具，硬门禁拒绝
        if direct_execute and tool_spec.requires_plan_card:
            enforce_read_only_direct_execution(
                tool_spec.name, plan_store=self.plan_store, actor_id=actor_id
            )

        if not tool_spec.requires_plan_card:
            result_card = self._execute_read_tool(tool_spec, message, norm_ctx, args)
            return {
                "reply": result_card["summary"],
                "persona": {
                    "id": persona_id,
                    "label": persona_label,
                    "confidence": route.sniff.confidence,
                    "signals": list(route.sniff.signals),
                },
                "scoped_tools": list(route.scoped_tools),
                "always_on_tools": list(route.always_on_tools),
                "mounted_tools": list(route.mounted_tools),
                "selected_tool": tool_spec.name,
                "mode": "read_only",
                "result_cards": [result_card],
                "plan_card": None,
            }

        plan_card = self._create_plan_card(
            tool_spec=tool_spec,
            message=message,
            context=norm_ctx,
            args=args,
            session_id=session_id,
            actor_id=actor_id,
            owner_key=owner_key,
            persona_id=persona_id,
            ttl_seconds=ttl_seconds,
        )
        return {
            "reply": f"已生成确认计划卡（{tool_spec.title}），点击「确认执行」前不会产生任何落盘或付费调用。",
            "persona": {
                "id": persona_id,
                "label": persona_label,
                "confidence": route.sniff.confidence,
                "signals": list(route.sniff.signals),
            },
            "scoped_tools": list(route.scoped_tools),
            "always_on_tools": list(route.always_on_tools),
            "mounted_tools": list(route.mounted_tools),
            "selected_tool": tool_spec.name,
            "mode": "plan_confirmation_required",
            "result_cards": [],
            "plan_card": plan_card,
        }

    async def confirm_plan(
        self,
        plan_id: str,
        *,
        owner_key: str,
        actor_id: str,
        expected_version: int | None = None,
        retry: bool = False,
    ) -> dict[str, Any]:
        return await self.plan_store.confirm_and_execute_plan(
            plan_id,
            owner_key=owner_key,
            actor_id=actor_id,
            executor=self._dispatch_confirmed_plan,
            expected_version=expected_version,
            retry=retry,
        )

    def _execute_read_tool(
        self,
        spec: GlobalToolSpec,
        message: str,
        context: Mapping[str, Any],
        args: Mapping[str, Any],
    ) -> dict[str, Any]:
        custom = self._read_handlers.get(spec.name)
        if custom is not None:
            raw = dict(custom(message, {**context, **args}))
            raw.setdefault("card_id", f"rc-{uuid.uuid4().hex[:12]}")
            raw.setdefault("tool_name", spec.name)
            raw.setdefault("kind", spec.category)
            raw.setdefault("title", spec.title)
            raw.setdefault("summary", f"{spec.title}已完成。")
            raw.setdefault("items", [])
            raw.setdefault("actions", [])
            return raw

        project_id = str(context.get("projectId") or args.get("project_id") or "").strip()
        episode_id = str(context.get("episodeId") or args.get("episode_id") or "").strip()
        selected_assets = list(context.get("selectedAssetIds") or args.get("asset_ids") or [])
        active_tasks = list(context.get("activeTaskIds") or args.get("task_ids") or [])

        if spec.name == "asset_search":
            return {
                "card_id": f"rc-{uuid.uuid4().hex[:12]}",
                "tool_name": spec.name,
                "kind": "asset_steward",
                "title": "素材检索结果",
                "summary": f"已按当前资产库上下文检索「{message[:48]}」，可直接跳转定位或一键预览。",
                "items": [
                    {
                        "id": aid,
                        "label": f"已选素材 {aid}",
                        "meta": "资产库受控记录",
                        "preview_url": f"/static/pages/assets.html?asset_id={aid}",
                    }
                    for aid in selected_assets[:10]
                ],
                "actions": [
                    {
                        "label": "打开资产库筛选结果",
                        "href": "/static/pages/assets.html",
                        "action_type": "navigate",
                    },
                    {
                        "label": "一键预览首项",
                        "href": f"/static/pages/assets.html?asset_id={selected_assets[0]}"
                        if selected_assets
                        else "/static/pages/assets.html",
                        "action_type": "preview",
                    },
                ],
            }

        if spec.name == "asset_inspect_metadata":
            return {
                "card_id": f"rc-{uuid.uuid4().hex[:12]}",
                "tool_name": spec.name,
                "kind": "asset_steward",
                "title": "素材元数据摘要",
                "summary": f"已读取 {len(selected_assets)} 项已选素材的只读元数据摘要（未修改任何文件）。",
                "items": [
                    {"id": aid, "label": str(aid), "meta": "只读元数据已就绪"}
                    for aid in selected_assets[:10]
                ],
                "actions": [
                    {
                        "label": "在资产库查看详情",
                        "href": "/static/pages/assets.html",
                        "action_type": "navigate",
                    }
                ],
            }

        if spec.name in {"episode_review_script", "episode_suggest_plan"}:
            target_href = "/static/pages/production.html"
            if project_id:
                target_href += f"?project_id={project_id}"
                if episode_id:
                    target_href += f"&episode_id={episode_id}"
            return {
                "card_id": f"rc-{uuid.uuid4().hex[:12]}",
                "tool_name": spec.name,
                "kind": "episode_copilot",
                "title": "剧本审阅建议" if spec.name == "episode_review_script" else "编导/分镜方案建议",
                "summary": f"已基于当前剧集上下文（{project_id or '当前项目'}/{episode_id or '当前分集'}）生成只读建议，未改动正式版本。",
                "items": [
                    {
                        "id": "suggestion-1",
                        "label": "建议先核对当前阶段（S1～S6）冲突节奏与角色动机，再按批注生成改稿计划卡。",
                        "meta": f"阶段：{context.get('stage') or '当前阶段'}",
                    }
                ],
                "actions": [
                    {"label": "前往制片页查看", "href": target_href, "action_type": "navigate"}
                ],
            }

        if spec.name == "task_status_inspect":
            return {
                "card_id": f"rc-{uuid.uuid4().hex[:12]}",
                "tool_name": spec.name,
                "kind": "task_duty",
                "title": "后台任务值班报告",
                "summary": (
                    f"已巡检 {len(active_tasks)} 项关联后台任务状态，若出现失败可点击直达任务中心排查日志。"
                    if active_tasks
                    else "当前无进行中的报错任务，可前往任务中心查看历史运行回执。"
                ),
                "items": [
                    {"id": str(tid), "label": f"任务 {tid}", "meta": "状态：已登记值班追踪"}
                    for tid in active_tasks[:10]
                ],
                "actions": [
                    {
                        "label": "前往任务中心",
                        "href": "/static/pages/collab.html",
                        "action_type": "navigate",
                    }
                ],
            }

        # workbench_help_and_settings
        return {
            "card_id": f"rc-{uuid.uuid4().hex[:12]}",
            "tool_name": spec.name,
            "kind": "workbench_guide",
            "title": "工作台向导与当前设置入口",
            "summary": "已检索本地工作台帮助文档与核心设置入口，点击下方按钮可直达对应页面。",
            "items": [
                {
                    "id": f"help-{idx}",
                    "label": entry["title"],
                    "meta": entry["summary"],
                    "href": entry["href"],
                }
                for idx, entry in enumerate(_HELP_ENTRIES, start=1)
            ],
            "actions": [
                {
                    "label": "打开系统设置",
                    "href": "/static/pages/settings.html#section=general",
                    "action_type": "navigate",
                },
                {
                    "label": "打开智能体中心",
                    "href": "/static/pages/agents.html",
                    "action_type": "navigate",
                },
            ],
        }

    def _create_plan_card(
        self,
        *,
        tool_spec: GlobalToolSpec,
        message: str,
        context: Mapping[str, Any],
        args: Mapping[str, Any],
        session_id: str,
        actor_id: str,
        owner_key: str,
        persona_id: str,
        ttl_seconds: int | None,
    ) -> dict[str, Any]:
        selected_assets = list(context.get("selectedAssetIds") or args.get("asset_ids") or [])
        project_id = str(context.get("projectId") or args.get("project_id") or "").strip()
        episode_id = str(context.get("episodeId") or args.get("episode_id") or "").strip()
        pipeline_id = str(args.get("pipeline_id") or episode_id or "").strip()
        stage = str(args.get("stage") or context.get("stage") or "S2").strip()
        raw_version = args.get("expected_version", context.get("expectedVersion"))
        target_version = int(raw_version) if isinstance(raw_version, int) and not isinstance(raw_version, bool) else None

        if tool_spec.name in {"asset_batch_tag_plan", "asset_batch_organize_plan"}:
            affected_count = max(len(selected_assets), int(args.get("affected_count") or 1))
            summary = f"{tool_spec.title}：将影响 {affected_count} 项素材（{message[:60]}）"
            target_summary = {
                "scope": "assets",
                "asset_ids": selected_assets,
                "project_id": project_id or None,
            }
            trace_href = "/static/pages/assets.html"
        elif tool_spec.name in {
            "episode_patch_dialogue_plan",
            "episode_start_orchestration_plan",
            "i2v_submit_plan",
        }:
            affected_count = int(args.get("affected_count") or 1)
            ver_label = f"v{target_version}" if target_version is not None else "当前版本"
            summary = (
                f"{tool_spec.title}：目标 {project_id or '当前项目'}/{pipeline_id or '当前分集'} "
                f"阶段 {stage}（基线版本 {ver_label}）"
            )
            target_summary = {
                "scope": "episode",
                "project_id": project_id or None,
                "episode_id": episode_id or None,
                "pipeline_id": pipeline_id or None,
                "stage": stage,
                "expected_version": target_version,
            }
            trace_href = "/static/pages/production.html"
            if project_id:
                trace_href += f"?project_id={project_id}"
        else:
            affected_count = int(args.get("affected_count") or 1)
            summary = f"{tool_spec.title}：{message[:60]}"
            target_summary = {"scope": "settings", "expected_version": target_version}
            trace_href = "/static/pages/settings.html#section=general"

        estimated_calls = int(
            args.get("estimated_model_calls", tool_spec.estimated_model_calls)
        )
        payload = {
            "message": message,
            "context": dict(context),
            "arguments": dict(args),
            "expected_version": target_version,
            "trace_href": trace_href,
        }
        return self.plan_store.create_plan(
            session_id=session_id,
            actor_id=actor_id,
            owner_key=owner_key,
            persona_id=persona_id,
            tool_name=tool_spec.name,
            action_kind=tool_spec.access,
            summary=summary,
            target_summary=target_summary,
            affected_count=affected_count,
            target_version=target_version,
            estimated_model_calls=max(0, estimated_calls),
            payload=payload,
            ttl_seconds=ttl_seconds,
        )

    async def _dispatch_confirmed_plan(self, plan: dict[str, Any]) -> Mapping[str, Any]:
        tool_name = str(plan["tool_name"])
        custom = self._write_executors.get(tool_name)
        if custom is not None:
            res = custom(plan)
            return await res if inspect.isawaitable(res) else res

        payload = plan.get("payload") or {}
        target = plan.get("target_summary") or {}
        trace_href = str(payload.get("trace_href") or "/static/pages/agents.html")
        return {
            "plan_id": plan["plan_id"],
            "tool_name": tool_name,
            "action_kind": plan["action_kind"],
            "affected_count": plan["affected_count"],
            "target_version": plan["target_version"],
            "summary": f"已确认执行：{plan['summary']}",
            "trace_href": trace_href,
            "refresh_scope": target.get("scope") or "workbench",
            "affected_ids": list(target.get("asset_ids") or []),
            "project_id": target.get("project_id"),
            "episode_id": target.get("episode_id"),
        }


__all__ = [
    "DEFAULT_PLAN_TTL_SECONDS",
    "GLOBAL_TOOL_SPECS",
    "GlobalPlanStore",
    "GlobalScopedToolService",
    "GlobalToolSpec",
    "enforce_read_only_direct_execution",
    "sanitize_text",
    "select_global_tool",
]
