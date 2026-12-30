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

import contextlib
import inspect
import json
import logging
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
        k in text
        for k in (
            "改台词",
            "把台词改",
            "台词改成",
            "台词改为",
            "修改剧本",
            "按批注改",
            "按批注把",
            "重写台词",
            "写入剧本",
            "更新正式版",
            "保存正式",
        )
    ):
        return GLOBAL_TOOL_SPECS["episode_patch_dialogue_plan"], None
    if "asset_batch_organize_plan" in mounted and (
        any(
            k in text
            for k in (
                "批量删除",
                "删除素材",
                "删除资产",
                "删除选中",
                "删除已选",
                "删除这些",
                "移入回收站",
                "放入回收站",
                "批量移动",
                "移动素材",
                "移动到项目",
                "移至项目",
                "归入项目",
                "清理素材",
                "移除素材",
                "归档素材",
                "批量归档",
            )
        )
        or ("删除" in text and ("素材" in text or "资产" in text) and "标签" not in text)
    ):
        return GLOBAL_TOOL_SPECS["asset_batch_organize_plan"], None
    if "asset_batch_tag_plan" in mounted and (
        any(k in text for k in ("打标", "批量标签", "分类素材", "批量分类", "加标签", "整理已选素材"))
        or ("标签" in text and any(v in text for v in ("打上", "加上", "添加", "新增", "标记")))
    ):
        return GLOBAL_TOOL_SPECS["asset_batch_tag_plan"], None
    if "settings_update_plan" in mounted and any(
        k in text
        for k in (
            "修改配置",
            "改设置",
            "更新设置",
            "切换默认模型",
            "修改预算",
            "调用上限",
            "输出预算",
        )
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
                with contextlib.suppress(Exception):  # 回滚失败不掩盖原始异常
                    SQLiteDatabase.close_rollback(conn)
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
            with contextlib.suppress(Exception):  # 回滚失败不掩盖原始异常
                SQLiteDatabase.close_rollback(conn)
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
            with contextlib.suppress(Exception):  # 回滚失败不掩盖原始异常
                SQLiteDatabase.close_rollback(conn)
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
        auth: Any | None = None,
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
        if tool_spec.requires_plan_card:
            args = _enrich_write_plan_arguments(
                tool_spec.name,
                message=message,
                context=norm_ctx,
                args=args,
            )

        # 若调用方显式试图绕过 Plan Card 直接执行写入/批量/付费工具，硬门禁拒绝
        if direct_execute and tool_spec.requires_plan_card:
            enforce_read_only_direct_execution(
                tool_spec.name, plan_store=self.plan_store, actor_id=actor_id
            )

        if not tool_spec.requires_plan_card:
            result_card = self._execute_read_tool(
                tool_spec,
                message,
                norm_ctx,
                args,
                owner_key=owner_key,
                actor_id=actor_id,
                auth=auth,
            )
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
        auth: Any | None = None,
        fingerprint: str = "",
        expected_version: int | None = None,
        retry: bool = False,
    ) -> dict[str, Any]:
        async def _executor(plan: dict[str, Any]) -> Mapping[str, Any]:
            enriched = dict(plan)
            enriched["_auth"] = auth
            enriched["_fingerprint"] = fingerprint
            enriched["_retry"] = bool(retry)
            enriched["_retry_expected_version"] = expected_version
            return await self._dispatch_confirmed_plan(enriched)

        return await self.plan_store.confirm_and_execute_plan(
            plan_id,
            owner_key=owner_key,
            actor_id=actor_id,
            executor=_executor,
            expected_version=expected_version,
            retry=retry,
        )

    def _execute_read_tool(
        self,
        spec: GlobalToolSpec,
        message: str,
        context: Mapping[str, Any],
        args: Mapping[str, Any],
        *,
        owner_key: str = "",
        actor_id: str = "",
        auth: Any | None = None,
    ) -> dict[str, Any]:
        handler = self._read_handlers.get(spec.name)
        if handler is None:
            raise CleanroomException(
                501,
                "READ_HANDLER_NOT_CONFIGURED",
                f"只读工具 {spec.name} 未注册真实读处理器，已按 fail-closed 拒绝返回占位结果",
            )
        call_ctx = {
            **context,
            **args,
            "_owner_key": owner_key,
            "_actor_id": actor_id,
            "_auth": auth,
        }
        raw = dict(handler(message, call_ctx))
        raw.setdefault("card_id", f"rc-{uuid.uuid4().hex[:12]}")
        raw.setdefault("tool_name", spec.name)
        raw.setdefault("kind", spec.category)
        raw.setdefault("title", spec.title)
        raw.setdefault("summary", f"{spec.title}已完成。")
        raw.setdefault("items", [])
        raw.setdefault("actions", [])
        return raw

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
        selected_assets = _resolve_asset_ids(args, context)
        project_id = str(context.get("projectId") or args.get("project_id") or "").strip()
        episode_id = str(context.get("episodeId") or args.get("episode_id") or "").strip()
        pipeline_id = str(args.get("pipeline_id") or "").strip()
        stage = str(
            args.get("target_stage")
            or args.get("from_stage")
            or args.get("stage")
            or context.get("stage")
            or ("S1" if tool_spec.name == "episode_start_orchestration_plan" else "S2")
        ).strip()
        raw_version = args.get("expected_version", context.get("expectedVersion"))
        target_version = (
            int(raw_version)
            if isinstance(raw_version, int) and not isinstance(raw_version, bool)
            else None
        )
        # 真实前端抽屉不携带 expectedVersion 时，按真实后端数据源回填基线版本（与逐素材版本表 / 默认视频配置）
        resolved_ver, resolved_pid, extra_args = _resolve_plan_baseline_state(
            tool_spec.name,
            message=message,
            context=context,
            args=args,
            selected_assets=selected_assets,
            stage=stage,
            explicit_version=target_version,
        )
        if resolved_ver is not None and target_version is None:
            target_version = resolved_ver
        if resolved_pid and not pipeline_id:
            pipeline_id = resolved_pid
        if extra_args:
            args = {**args, **extra_args}
        if not pipeline_id:
            pipeline_id = episode_id

        if tool_spec.name in {"asset_batch_tag_plan", "asset_batch_organize_plan"}:
            affected_count = max(len(selected_assets), int(args.get("affected_count") or 1))
            summary = f"{tool_spec.title}：将影响 {affected_count} 项素材（{message[:60]}）"
            target_summary = {
                "scope": "assets",
                "asset_ids": selected_assets,
                "project_id": project_id or None,
                "expected_version": target_version,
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
        executor = self._write_executors.get(tool_name)
        if executor is None:
            raise CleanroomException(
                501,
                "PLAN_EXECUTOR_NOT_CONFIGURED",
                f"工具 {tool_name} 未注册真实执行器，已按 fail-closed 拒绝返回占位回执",
            )
        res = executor(plan)
        return await res if inspect.isawaitable(res) else res


def _enrich_write_plan_arguments(
    tool_name: str,
    *,
    message: str,
    context: Mapping[str, Any],
    args: Mapping[str, Any],
) -> dict[str, Any]:
    """当真实前端抽屉仅发送自然语言与上下文快照（未传 tool_arguments）时，解析结构化执行参数。"""
    out = dict(args)
    msg = str(message or "").strip()
    lower = msg.casefold()

    if tool_name == "asset_batch_tag_plan":
        if not out.get("tags") and not out.get("names"):
            tags: list[str] = []
            # 1. 优先提取引号包裹的标签名
            for pattern in (r"「([^」]{1,32})」", r"“([^”]{1,32})”", r'"([^"]{1,32})"', r"'([^']{1,32})'"):
                for m in re.findall(pattern, msg):
                    for part in re.split(r"[,，、/\s]+", m):
                        p = part.strip()
                        if p and p not in tags:
                            tags.append(p)
            # 2. 匹配「打标签：xxx」或「打上 xxx 标签」
            if not tags:
                m_after = re.search(r"(?:标签|tag)[：:\s]+([^\n。！？；]+)", msg, flags=re.IGNORECASE)
                if m_after:
                    for part in re.split(r"[,，、/\s]+", m_after.group(1)):
                        p = part.strip("「」“”\"' ")
                        if p and p not in tags:
                            tags.append(p)
            if not tags:
                m_before = re.search(r"(?:打上|加上|添加|新增|标记为)\s*([^\s，。；！？「」“”\"']{1,24})\s*标签", msg)
                if m_before:
                    p = m_before.group(1).strip()
                    if p:
                        tags.append(p)
            if tags:
                out["tags"] = tags

    elif tool_name == "asset_batch_organize_plan":
        if not out.get("operation") and not out.get("action"):
            if any(k in msg for k in ("删除", "移入回收站", "回收站", "移除")):
                out["operation"] = "delete"
            elif any(k in msg for k in ("移动", "移至", "移到", "归入", "挪到")):
                out["operation"] = "move_to_project"
            else:
                out["operation"] = "archive"
        if str(out.get("operation") or out.get("action") or "").strip().lower() == "move_to_project":
            if not out.get("target_project_id"):
                m_proj = re.search(r"\b(proj[_-][A-Za-z0-9_-]+)\b", msg)
                if not m_proj:
                    m_proj = re.search(r"(?:项目|project)[：:\s「“\"]*([A-Za-z0-9][A-Za-z0-9_-]{2,63})", msg, flags=re.IGNORECASE)
                if m_proj:
                    out["target_project_id"] = m_proj.group(1).strip()

    elif tool_name == "episode_patch_dialogue_plan":
        if out.get("dialogue") is None and out.get("content") is None and out.get("patch") is None and msg:
            m_quote = re.search(r"[「“\"]([^」”\"]{2,500})[」”\"]", msg)
            if m_quote:
                out["dialogue"] = m_quote.group(1).strip()
            else:
                m_to = re.search(r"(?:改为|改成|替换为|修改为)[：:\s]*(.+)", msg)
                out["dialogue"] = m_to.group(1).strip() if m_to else msg

    elif tool_name == "episode_start_orchestration_plan":
        if not out.get("mode"):
            if "副驾驶" in msg or "copilot" in lower:
                out["mode"] = "copilot"
            elif (
                any(k in msg for k in ("跨阶段", "全流程"))
                or "cross_stage" in lower
                or re.search(r"S[1-6]\s*(?:到|至|-|~|—|->)\s*S[1-6]", msg, flags=re.IGNORECASE)
            ):
                out["mode"] = "cross_stage_auto"
            else:
                out["mode"] = "stage_auto"
        if not out.get("action"):
            if any(k in msg for k in ("送审", "审查")) or "review" in lower:
                out["action"] = "review"
            elif any(k in msg for k in ("修改", "改稿")) or "revise" in lower:
                out["action"] = "revise"
            else:
                out["action"] = "generate"
        m_range = re.search(r"(S[1-6])\s*(?:到|至|-|~|—|->)\s*(S[1-6])", msg, flags=re.IGNORECASE)
        if m_range and not out.get("stage_range") and not out.get("from_stage"):
            out["from_stage"] = m_range.group(1).upper()
            out["to_stage"] = m_range.group(2).upper()
        elif not out.get("target_stage") and not out.get("stage") and not out.get("stage_range"):
            m_single = re.search(r"\b(S[1-6])\b", msg, flags=re.IGNORECASE)
            if m_single:
                out["target_stage"] = m_single.group(1).upper()
            elif context.get("stage"):
                out["target_stage"] = str(context.get("stage")).strip()

    elif tool_name == "settings_update_plan":
        if "max_model_calls_per_run" not in out and "max_output_tokens" not in out:
            if any(k in lower for k in ("输出预算", "token", "max_output")) or re.search(
                r"\b(8192|16384|32768)\b", msg
            ):
                m_tok = re.search(r"\b(8192|16384|32768)\b", msg)
                if m_tok:
                    out["max_output_tokens"] = int(m_tok.group(1))
            elif any(k in lower for k in ("调用上限", "模型调用", "max_model_calls", "上限")):
                m_num = re.search(r"(\d{1,4})", msg)
                if m_num:
                    out["max_model_calls_per_run"] = int(m_num.group(1))

    elif tool_name == "i2v_submit_plan":
        if not out.get("prompt") and msg:
            out["prompt"] = msg
        if not isinstance(out.get("production_context"), Mapping):
            pid = str(out.get("project_id") or context.get("projectId") or "").strip()
            eid = str(
                out.get("entity_id")
                or (context.get("selectedNodeIds") or [None])[0]
                or context.get("episodeId")
                or ""
            ).strip()
            if pid and eid:
                out["production_context"] = {
                    "project_id": pid,
                    "canvas_id": str(out.get("canvas_id") or "default").strip(),
                    "entity_id": eid,
                }
    return out


def _resolve_default_video_provider_and_model(
    message: str = "",
) -> tuple[str | None, str | None]:
    """从已配置的视频生成 Provider 运行配置解析默认可用（或消息显式提及）的 provider_id 与 model。"""
    from gw.settings import execution_config

    try:
        providers = execution_config.load_provider_runtime()
    except Exception:
        return None, None

    candidates: list[Any] = []
    for pid in providers:
        with contextlib.suppress(Exception):  # 跳过不可用或配置损坏的 Provider
            resolved = execution_config.resolve_provider(pid, capability="video")
            if resolved is not None and resolved.models:
                candidates.append(resolved)

    if not candidates:
        return None, None

    lower_msg = str(message or "").casefold()

    def _pick_model(prov: Any) -> str:
        for m in prov.models:
            if m and m.casefold() in lower_msg:
                return str(m)
        return str(prov.default_model or prov.models[0])

    # 1. 若用户自然语言显式点名了已配置的 provider_id 或模型名，优先命中
    if lower_msg:
        for prov in candidates:
            if prov.provider_id.casefold() in lower_msg or any(
                m.casefold() in lower_msg for m in prov.models
            ):
                return str(prov.provider_id), _pick_model(prov)

    # 2. 优先选取凭据/CLI 已就绪的视频 Provider
    for prov in candidates:
        try:
            if prov.video_protocol == "jimeng_cli":
                from gw.core import cli_runtime

                ready, _ = cli_runtime.jimeng_cli_ready()
                if ready:
                    return str(prov.provider_id), _pick_model(prov)
            elif prov.video_protocol == "kling_cli":
                from gw.core import cli_adapters, cli_kling, cli_runtime

                if cli_runtime.cli_execution_enabled() or bool(
                    cli_adapters.read_config().get("enabled")
                ):
                    ready, _ = cli_kling.kling_cli_ready(prov.cli_profile_id)
                    if ready:
                        return str(prov.provider_id), _pick_model(prov)
            elif prov.video_protocol == "libtv_cli":
                from gw.core import cli_adapters, cli_libtv, cli_runtime

                if not (
                    cli_runtime.cli_execution_enabled()
                    or bool(cli_adapters.read_config().get("enabled"))
                ):
                    continue
                status = cli_libtv.probe_login_status(prov.cli_profile_id)
                if isinstance(status, dict) and status.get("logged_in") is True:
                    return str(prov.provider_id), _pick_model(prov)
            elif execution_config.provider_api_key(prov):
                return str(prov.provider_id), _pick_model(prov)
        except Exception as exc:
            logging.getLogger(__name__).debug("跳过视频 Provider %s 探活失败: %s", getattr(prov, "provider_id", ""), exc)
            continue

    # 3. 退回首个已配置的视频 Provider（确认时仍由 video_service 做凭据门禁）
    first = candidates[0]
    return str(first.provider_id), _pick_model(first)


def _resolve_plan_baseline_state(
    tool_name: str,
    *,
    message: str = "",
    context: Mapping[str, Any],
    args: Mapping[str, Any],
    selected_assets: list[str],
    stage: str,
    explicit_version: int | None,
) -> tuple[int | None, str | None, dict[str, Any]]:
    """从真实后端存储解析基线版本号与辅助标识，供真实前端抽屉直接生成可执行计划卡。"""
    extra: dict[str, Any] = {}
    resolved_ver = explicit_version
    resolved_pid: str | None = None
    try:
        if tool_name in {"asset_batch_tag_plan", "asset_batch_organize_plan"}:
            from gw.asset_registry import repository as asset_repo

            snap = asset_repo.state().read()
            if resolved_ver is None:
                resolved_ver = int(snap.get("revision", 1))
            if tool_name == "asset_batch_organize_plan" and selected_assets and "asset_versions" not in args:
                assets_map = snap.get("assets") if isinstance(snap, Mapping) else {}
                if isinstance(assets_map, Mapping):
                    per_asset = {
                        aid: int(assets_map[aid].get("version", 1))
                        for aid in selected_assets
                        if aid in assets_map and isinstance(assets_map[aid], Mapping)
                    }
                    if per_asset:
                        extra["asset_versions"] = per_asset

        elif tool_name in {"episode_patch_dialogue_plan", "episode_start_orchestration_plan"}:
            from gw.episode_pipeline import repository as ep_repo

            resolved_pid = _resolve_pipeline_id(args=args, context=context)
            if resolved_pid:
                extra["pipeline_id"] = resolved_pid
                if resolved_ver is None:
                    stage_code = ep_repo.normalize_stage_code(stage or "S2")
                    stage_resp = ep_repo.get_backbone_stage(resolved_pid, stage_code)
                    stage_obj = (
                        stage_resp.get("stage")
                        if isinstance(stage_resp, Mapping) and isinstance(stage_resp.get("stage"), Mapping)
                        else stage_resp
                    )
                    if isinstance(stage_obj, Mapping) and stage_obj.get("version") is not None:
                        resolved_ver = int(stage_obj["version"])

        elif tool_name == "i2v_submit_plan":
            if not str(args.get("provider_id") or "").strip() or not str(args.get("model") or "").strip():
                def_provider, def_model = _resolve_default_video_provider_and_model(message)
                if def_provider and not str(args.get("provider_id") or "").strip():
                    extra["provider_id"] = def_provider
                if def_model and not str(args.get("model") or "").strip():
                    extra["model"] = def_model
            prod_ctx = (
                dict(args["production_context"])
                if isinstance(args.get("production_context"), Mapping)
                else {}
            )
            pid = str(prod_ctx.get("project_id") or args.get("project_id") or context.get("projectId") or "").strip()
            if pid:
                canvas_id = str(prod_ctx.get("canvas_id") or args.get("canvas_id") or "").strip()
                entity_id = str(prod_ctx.get("entity_id") or args.get("entity_id") or "").strip()
                if not canvas_id or canvas_id == "default" or not entity_id:
                    from gw.god_canvas.service import default_god_canvas_service

                    canvases = default_god_canvas_service.list_canvases(project_id=pid)
                    if canvases:
                        first_canvas = canvases[0]
                        real_cid = str(getattr(first_canvas, "id", "") or getattr(first_canvas, "canvas_id", "") or "").strip()
                        if real_cid and (not canvas_id or canvas_id == "default"):
                            canvas_id = real_cid
                        if real_cid and not entity_id:
                            topo = default_god_canvas_service.get_topology(real_cid)
                            nodes = getattr(topo, "nodes", None) or []
                            if nodes:
                                entity_id = str(getattr(nodes[0], "entity_id", "") or "").strip()
                if pid and entity_id:
                    prod_ctx["project_id"] = pid
                    prod_ctx["canvas_id"] = canvas_id or "default"
                    prod_ctx["entity_id"] = entity_id
                    extra["production_context"] = prod_ctx

        elif tool_name == "settings_update_plan":
            if resolved_ver is None:
                from gw.settings.service import (
                    AgentExecutionSettingsService,
                    ChatGenerationSettingsService,
                )

                if "max_output_tokens" in args:
                    snap = ChatGenerationSettingsService().get_snapshot()
                else:
                    snap = AgentExecutionSettingsService().get_snapshot()
                if isinstance(snap, Mapping) and snap.get("revision") is not None:
                    resolved_ver = int(snap["revision"])
    except Exception as exc:
        # 独立单测（未初始化后端数据目录）保持优雅回退，真实执行时仍会 fail-closed
        logging.getLogger(__name__).debug("计划基线状态回退默认: %s", exc)
    return resolved_ver, resolved_pid, extra


def _resolve_pipeline_id(
    *,
    args: Mapping[str, Any],
    context: Mapping[str, Any],
) -> str | None:
    """从显式参数或当前项目/分集上下文解析真实 episode_pipeline ID。"""
    from gw.episode_pipeline import repository as ep_repo

    explicit = str(args.get("pipeline_id") or context.get("pipelineId") or "").strip()
    if explicit:
        return explicit

    project_id = str(args.get("project_id") or context.get("projectId") or "").strip() or None
    episode_id = str(args.get("episode_id") or context.get("episodeId") or "").strip()
    listed = ep_repo.list_pipelines(project_id)
    items = (
        listed.get("pipelines") or listed.get("items")
        if isinstance(listed, Mapping)
        else []
    )
    if not isinstance(items, list) or not items:
        return None
    if episode_id:
        ep_lower = episode_id.casefold()
        for item in items:
            if not isinstance(item, Mapping):
                continue
            cand_ids = (
                str(item.get("pipeline_id") or ""),
                str(item.get("episode_id") or ""),
                str(item.get("episode_code") or ""),
                str(item.get("title") or ""),
            )
            if any(c.casefold() == ep_lower for c in cand_ids if c):
                return str(item.get("pipeline_id") or "")
    first = items[0]
    return str(first.get("pipeline_id") or "") if isinstance(first, Mapping) else None


def _resolve_asset_ids(
    args: Mapping[str, Any],
    context: Mapping[str, Any],
    target_summary: Mapping[str, Any] | None = None,
) -> list[str]:
    raw = (
        args.get("asset_ids")
        or (target_summary.get("asset_ids") if isinstance(target_summary, Mapping) else None)
        or context.get("selectedAssetIds")
        or []
    )
    if isinstance(raw, str):
        raw = [raw]
    if not isinstance(raw, (list, tuple)):
        return []
    seen: set[str] = set()
    out: list[str] = []
    for item in raw:
        s = str(item or "").strip()
        if s and s not in seen:
            seen.add(s)
            out.append(s)
    return out


def register_default_global_tool_handlers(
    service: GlobalScopedToolService,
    *,
    integration: Any,
) -> None:
    """为全局智能体注册全部真实只读查询与确认写入/付费执行器（零占位回执）。"""
    from gw.agent_runtime.gates import GateKind, GateState, require_gate_for_tool
    from gw.agent_runtime.adapters.pipeline_tools import sanitize_tool_result
    from gw.agent_runtime.models import ToolCostState
    from gw.asset_registry import repository as asset_repo
    from gw.core import asset_visibility
    from gw.episode_pipeline import repository as ep_repo
    from gw.episode_pipeline import service as ep_svc
    from gw.settings.service import (
        AgentExecutionSettingsService,
        ChatGenerationSettingsService,
        strip_credential_fields,
    )
    from gw.video_tasks.service import get_video_service

    # ── 只读处理器（全部查询真实数据源） ──────────────────────────────────────

    def _read_asset_search(message: str, ctx: Mapping[str, Any]) -> dict[str, Any]:
        query = str(ctx.get("query") or "").strip() or None
        kind = str(ctx.get("kind") or "").strip() or None
        project_id = str(ctx.get("project_id") or ctx.get("projectId") or "").strip() or None
        limit = int(ctx.get("limit") or 10)
        limit = max(1, min(limit, 50))
        res = asset_repo.list_assets(
            limit=limit,
            offset=0,
            query=query,
            kind=kind,
            archived=False,
            project_id=project_id,
        )
        raw_items = list(res.get("items") or []) if isinstance(res, Mapping) else []
        visible_items = [
            item
            for item in raw_items
            if isinstance(item, Mapping) and asset_visibility.asset_visible(dict(item))
        ]
        cards_items = []
        for item in visible_items[:limit]:
            aid = str(item.get("asset_id") or item.get("id") or "")
            name = sanitize_text(str(item.get("name") or aid))
            tag_names = [
                str(t.get("name") if isinstance(t, Mapping) else t)
                for t in (item.get("tags") or [])
                if t
            ]
            meta_parts = [f"类型：{item.get('kind') or 'unknown'}"]
            if item.get("version") is not None:
                meta_parts.append(f"v{item.get('version')}")
            if tag_names:
                meta_parts.append(f"标签：{', '.join(tag_names[:5])}")
            cards_items.append(
                {
                    "id": aid,
                    "label": name,
                    "meta": " · ".join(meta_parts),
                    "preview_url": f"/static/pages/assets.html?asset_id={aid}",
                    "kind": item.get("kind"),
                    "tags": tag_names,
                }
            )
        found = len(cards_items) > 0
        actions = [
            {
                "label": "打开资产库",
                "href": "/static/pages/assets.html",
                "action_type": "navigate",
            }
        ]
        if found:
            first_id = cards_items[0]["id"]
            actions.append(
                {
                    "label": "预览首个素材",
                    "href": f"/static/pages/assets.html?asset_id={first_id}",
                    "action_type": "preview",
                }
            )
        return {
            "found": found,
            "total": len(visible_items),
            "title": "素材检索结果",
            "summary": (
                f"在资产库中检出 {len(visible_items)} 条真实素材记录（已展示前 {len(cards_items)} 条）。"
                if found
                else "未在资产库检索到匹配素材（请检查关键词或项目范围）。"
            ),
            "items": cards_items,
            "actions": actions,
        }

    def _read_asset_inspect_metadata(message: str, ctx: Mapping[str, Any]) -> dict[str, Any]:
        explicit_id = str(ctx.get("asset_id") or "").strip()
        asset_ids = [explicit_id] if explicit_id else _resolve_asset_ids(ctx, ctx)
        if not asset_ids:
            raise CleanroomException(
                400, "ASSET_ID_REQUIRED", "请先选择或提供要查询元数据的素材 ID"
            )
        aid = asset_ids[0]
        record = asset_repo.get_asset(aid)
        if not asset_visibility.asset_visible(record):
            raise CleanroomException(403, "ASSET_FORBIDDEN", "当前主体无权查看该素材元数据")
        sanitized = sanitize_tool_result(record)
        name = sanitize_text(str(sanitized.get("name") or aid))
        tags = [
            str(t.get("name") if isinstance(t, Mapping) else t)
            for t in (sanitized.get("tags") or [])
            if t
        ]
        meta_parts = [
            f"类型：{sanitized.get('kind') or 'unknown'}",
            f"版本：v{sanitized.get('version', 1)}",
            f"归档：{'是' if sanitized.get('archived') else '否'}",
        ]
        if tags:
            meta_parts.append(f"标签：{', '.join(tags)}")
        return {
            "found": True,
            "title": "素材元数据摘要",
            "summary": f"已读取素材「{name}」（{aid}）的真实元数据（v{sanitized.get('version', 1)}）。",
            "metadata": sanitized,
            "items": [
                {
                    "id": aid,
                    "label": name,
                    "meta": " · ".join(meta_parts),
                    "preview_url": f"/static/pages/assets.html?asset_id={aid}",
                }
            ],
            "actions": [
                {
                    "label": "在资产库查看详情",
                    "href": f"/static/pages/assets.html?asset_id={aid}",
                    "action_type": "navigate",
                },
                {
                    "label": "预览素材",
                    "href": f"/static/pages/assets.html?asset_id={aid}",
                    "action_type": "preview",
                },
            ],
        }

    def _read_episode_stage(
        tool_name: str, message: str, ctx: Mapping[str, Any]
    ) -> dict[str, Any]:
        project_id = str(ctx.get("project_id") or ctx.get("projectId") or "").strip()
        episode_id = str(ctx.get("episode_id") or ctx.get("episodeId") or "").strip()
        pipeline_id = _resolve_pipeline_id(args=ctx, context=ctx)
        target_href = "/static/pages/production.html"
        if project_id:
            target_href += f"?project_id={project_id}"
            if episode_id:
                target_href += f"&episode_id={episode_id}"
        if not pipeline_id:
            return {
                "found": False,
                "title": "剧本审阅结果" if tool_name == "episode_review_script" else "编导/分镜方案建议",
                "summary": "未找到当前项目/分集对应的剧集流水线记录，请先在制片中心创建或选择分集。",
                "items": [],
                "actions": [
                    {"label": "前往制片中心", "href": target_href, "action_type": "navigate"}
                ],
            }
        detail = ep_repo.get_pipeline(pipeline_id)
        pipeline = detail.get("pipeline") if isinstance(detail, Mapping) and isinstance(detail.get("pipeline"), Mapping) else detail
        raw_stage = str(ctx.get("stage") or "S2").strip() or "S2"
        stage_code = ep_repo.normalize_stage_code(raw_stage)
        stage_resp = ep_repo.get_backbone_stage(pipeline_id, stage_code)
        stage_data = stage_resp.get("stage") if isinstance(stage_resp, Mapping) and isinstance(stage_resp.get("stage"), Mapping) else stage_resp
        content = (
            stage_data.get("current_content") or stage_data.get("content")
            if isinstance(stage_data, Mapping)
            else {}
        )
        content_dict = dict(content) if isinstance(content, Mapping) else {}
        stage_status = str(stage_data.get("status") or "pending")
        version = int(stage_data.get("version") or pipeline.get("version") or 1)
        drafts = list(stage_data.get("pending_drafts") or stage_data.get("drafts") or [])
        preview_text = sanitize_text(
            json.dumps(content_dict, ensure_ascii=False)[:180]
            if content_dict
            else "当前阶段尚无已落盘正文内容"
        )
        items = [
            {
                "id": f"{pipeline_id}:{stage_code}",
                "label": f"{pipeline.get('title') or pipeline_id} · {stage_code}（{stage_status} / v{version}）",
                "meta": preview_text,
            }
        ]
        if drafts:
            items.append(
                {
                    "id": f"{pipeline_id}:{stage_code}:drafts",
                    "label": f"待审草稿：{len(drafts)} 份",
                    "meta": f"最新草稿 ID：{drafts[-1].get('draft_id', '-')}",
                }
            )
        return {
            "found": True,
            "pipeline_id": pipeline_id,
            "stage_code": stage_code,
            "version": version,
            "stage_status": stage_status,
            "content": sanitize_tool_result(content_dict),
            "title": "剧本审阅结果" if tool_name == "episode_review_script" else "编导/分镜方案建议",
            "summary": (
                f"已读取剧集流水线 {pipeline_id} 的 {stage_code} 阶段真源（状态：{stage_status}，当前版本 v{version}，草稿 {len(drafts)} 份），未改动正式版本。"
            ),
            "items": items,
            "actions": [
                {"label": "前往制片页查看", "href": target_href, "action_type": "navigate"}
            ],
        }

    def _read_task_status_inspect(message: str, ctx: Mapping[str, Any]) -> dict[str, Any]:
        owner_key = str(ctx.get("_owner_key") or "")
        project_id = str(ctx.get("project_id") or ctx.get("projectId") or "").strip()
        wanted_ids = {
            str(tid).strip()
            for tid in (ctx.get("activeTaskIds") or ctx.get("task_ids") or [])
            if str(tid).strip()
        }
        explicit_run = str(ctx.get("run_id") or ctx.get("task_id") or "").strip()
        if explicit_run:
            wanted_ids.add(explicit_run)

        items: list[dict[str, Any]] = []
        failed_count = 0

        # 1. 查询 runtime.sqlite3 中真实的 runs 与最新报错 events
        with integration.database.connect() as conn:
            if project_id:
                run_rows = conn.execute(
                    "SELECT run_id, project_id, version, run_json FROM runs WHERE project_id = ? "
                    "ORDER BY rowid DESC LIMIT 20",
                    (project_id,),
                ).fetchall()
            else:
                run_rows = conn.execute(
                    "SELECT run_id, project_id, version, run_json FROM runs ORDER BY rowid DESC LIMIT 20"
                ).fetchall()

            for r in run_rows:
                rid = str(r["run_id"])
                if wanted_ids and rid not in wanted_ids:
                    continue
                try:
                    run_obj = json.loads(r["run_json"])
                except Exception:
                    run_obj = {}
                run_status = str(run_obj.get("status") or "unknown")
                err_reason = ""
                ev_rows = conn.execute(
                    "SELECT event_json FROM events WHERE run_id = ? ORDER BY event_seq DESC LIMIT 10",
                    (rid,),
                ).fetchall()
                for ev in ev_rows:
                    try:
                        ev_obj = json.loads(ev["event_json"])
                    except Exception as exc:
                        logging.getLogger(__name__).debug("跳过损坏事件 JSON: %s", exc)
                        continue
                    payload = ev_obj.get("payload") if isinstance(ev_obj, Mapping) else None
                    if isinstance(payload, Mapping) and (
                        payload.get("error") or payload.get("error_message") or payload.get("reason")
                    ):
                        err_reason = sanitize_text(
                            str(
                                payload.get("error_message")
                                or payload.get("error")
                                or payload.get("reason")
                            )
                        )
                        break
                if run_status in {"failed", "error", "aborted"} or err_reason:
                    failed_count += 1
                meta = f"状态：{run_status} · 项目：{r['project_id']} · v{r['version']}"
                if err_reason:
                    meta += f" · 原因：{err_reason}"
                items.append(
                    {
                        "id": rid,
                        "label": f"运行任务 {rid}",
                        "status": run_status,
                        "error_reason": err_reason or None,
                        "meta": meta,
                    }
                )

            # 2. 查询当前主体归属的近期 Plan Card 执行/失败记录
            plan_rows = conn.execute(
                "SELECT plan_id, tool_name, status, error_code, error_message, updated_at "
                "FROM global_agent_plans WHERE owner_key = ? ORDER BY updated_at DESC LIMIT 10",
                (owner_key,),
            ).fetchall()
            for pr in plan_rows:
                pid = str(pr["plan_id"])
                if wanted_ids and pid not in wanted_ids:
                    continue
                p_status = str(pr["status"] or "")
                err_msg = sanitize_text(str(pr["error_message"] or ""))
                if p_status == "failed":
                    failed_count += 1
                meta = f"工具：{pr['tool_name']} · 状态：{p_status}"
                if pr["error_code"] or err_msg:
                    meta += f" · 原因：{pr['error_code'] or ''} {err_msg}".strip()
                items.append(
                    {
                        "id": pid,
                        "label": f"计划卡 {pid}",
                        "status": p_status,
                        "error_reason": err_msg or None,
                        "meta": meta,
                    }
                )

        found = len(items) > 0
        summary = (
            f"已从运行期数据库检出 {len(items)} 条真实任务/计划记录（其中异常或失败 {failed_count} 条）。"
            if found
            else "当前没有查到关联的后台运行任务或报错记录。"
        )
        return {
            "found": found,
            "total": len(items),
            "failed_count": failed_count,
            "title": "后台任务值班报告",
            "summary": summary,
            "items": items[:15],
            "actions": [
                {
                    "label": "前往任务中心",
                    "href": "/static/pages/collab.html",
                    "action_type": "navigate",
                }
            ],
        }

    def _read_workbench_help_and_settings(message: str, ctx: Mapping[str, Any]) -> dict[str, Any]:
        agent_cfg = strip_credential_fields(AgentExecutionSettingsService().get_snapshot())
        chat_cfg = strip_credential_fields(ChatGenerationSettingsService().get_snapshot())
        agent_ver = agent_cfg.get("revision", agent_cfg.get("version", 1))
        chat_ver = chat_cfg.get("revision", chat_cfg.get("version", 1))
        agent_source = (
            agent_cfg.get("effective", {}).get("source")
            if isinstance(agent_cfg.get("effective"), Mapping)
            else agent_cfg.get("effective_source")
        ) or "default"
        chat_source = chat_cfg.get("source") or chat_cfg.get("effective_source") or "default"
        items = [
            {
                "id": "settings-agent-execution",
                "label": f"当前智能体调用上限：{agent_cfg.get('max_model_calls_per_run')} 次/轮（v{agent_ver}）",
                "meta": f"生效来源：{agent_source}",
                "href": "/static/pages/settings.html#section=general",
            },
            {
                "id": "settings-chat-generation",
                "label": f"当前剧集输出预算：{chat_cfg.get('max_output_tokens')} tokens（v{chat_ver}）",
                "meta": f"生效来源：{chat_source}",
                "href": "/static/pages/settings.html#section=general",
            },
            *[
                {
                    "id": f"help-{idx}",
                    "label": entry["title"],
                    "meta": entry["summary"],
                    "href": entry["href"],
                }
                for idx, entry in enumerate(_HELP_ENTRIES, start=1)
            ],
        ]
        return {
            "found": True,
            "title": "工作台向导与当前设置快照",
            "summary": (
                f"已读取当前真实设置快照（调用上限 {agent_cfg.get('max_model_calls_per_run')} 次/轮，"
                f"输出预算 {chat_cfg.get('max_output_tokens')} tokens）与本地帮助入口。"
            ),
            "settings_snapshot": {
                "agent_execution": agent_cfg,
                "chat_generation": chat_cfg,
            },
            "items": items,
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

    # ── 写入/批量/付费真实执行器（确认后调用真实服务） ─────────────────────────

    def _exec_asset_batch_tag(plan: dict[str, Any]) -> dict[str, Any]:
        payload = plan.get("payload") or {}
        args = payload.get("arguments") or {}
        context = payload.get("context") or {}
        target = plan.get("target_summary") or {}
        asset_ids = _resolve_asset_ids(args, context, target)
        if not asset_ids:
            raise CleanroomException(400, "ASSET_IDS_REQUIRED", "批量打标必须指定至少一个素材 ID")
        raw_tags = args.get("tags") or args.get("names") or []
        if isinstance(raw_tags, str):
            raw_tags = [t.strip() for t in re.split(r"[,，\s]+", raw_tags) if t.strip()]
        tags = [str(t).strip() for t in raw_tags if str(t).strip()]
        if not tags:
            raise CleanroomException(400, "ASSET_TAGS_REQUIRED", "批量打标必须指定至少一个标签名")
        # 先逐项确认素材存在且当前主体可见，避免对不存在 ID 静默成功
        for aid in asset_ids:
            rec = asset_repo.get_asset(aid)
            if not asset_visibility.asset_visible(rec):
                raise CleanroomException(403, "ASSET_FORBIDDEN", f"无权修改素材 {aid}")
        expected_version = plan.get("target_version")
        result = asset_repo.add_tags(asset_ids, tags, expected_version)
        return {
            "plan_id": plan["plan_id"],
            "tool_name": plan["tool_name"],
            "affected_count": len(asset_ids),
            "affected_ids": asset_ids,
            "tags": tags,
            "version": result.get("version") if isinstance(result, Mapping) else None,
            "summary": f"已为 {len(asset_ids)} 项素材写入标签（{', '.join(tags)}）并落盘。",
            "refresh_scope": "assets",
            "trace_href": "/static/pages/assets.html",
        }

    def _exec_asset_batch_organize(plan: dict[str, Any]) -> dict[str, Any]:
        payload = plan.get("payload") or {}
        args = payload.get("arguments") or {}
        context = payload.get("context") or {}
        target = plan.get("target_summary") or {}
        auth = plan.get("_auth")
        asset_ids = _resolve_asset_ids(args, context, target)
        if not asset_ids:
            raise CleanroomException(400, "ASSET_IDS_REQUIRED", "批量整理必须指定至少一个素材 ID")
        for aid in asset_ids:
            rec = asset_repo.get_asset(aid)
            if not asset_visibility.asset_visible(rec):
                raise CleanroomException(403, "ASSET_FORBIDDEN", f"无权整理素材 {aid}")
        operation = str(args.get("operation") or args.get("action") or "archive").strip().lower()
        expected_version = plan.get("target_version")
        if operation == "delete":
            if expected_version is None:
                raise CleanroomException(
                    400, "EXPECTED_VERSION_REQUIRED", "批量删除素材必须提供 expected_version"
                )
            snap = asset_repo.state().read()
            current_rev = int(snap.get("revision", 1))
            if current_rev != int(expected_version):
                raise CleanroomException(
                    409,
                    "VERSION_CONFLICT",
                    f"素材库版本已变更为 v{current_rev}（计划版本 v{expected_version}），请刷新后重试",
                    extra={"expected_version": int(expected_version), "current_version": current_rev},
                    expose_extra_fields={"expected_version", "current_version"},
                )
            deleted_entries: list[str] = []
            results: list[dict[str, Any]] = []
            try:
                for aid in asset_ids:
                    res = asset_repo.delete_asset(aid, current_rev, context=auth)
                    results.append(res)
                    entry_id = str(res.get("recycle_entry_id") or "").strip()
                    if entry_id:
                        deleted_entries.append(entry_id)
                    if res.get("revision") is not None:
                        current_rev = int(res["revision"])
            except Exception as exc:
                # 整批原子语义：任一素材删除失败时按实时注册表 revision 逆序从回收站完整回滚已删项
                rollback_errors: list[str] = []
                for entry_id in reversed(deleted_entries):
                    try:
                        live_rev = int(asset_repo.state().read().get("revision", current_rev))
                        asset_repo.restore_from_recycle(
                            entry_id,
                            context=auth,
                            expected_version=live_rev,
                        )
                    except Exception as rb_exc:
                        rollback_errors.append(f"{entry_id}:{rb_exc}")
                if rollback_errors:
                    raise CleanroomException(
                        500,
                        "BATCH_DELETE_ROLLBACK_FAILED",
                        f"批量删除中途失败且回滚未完全成功（{'; '.join(rollback_errors)}）；原始错误：{exc}",
                        extra={
                            "rollback_errors": rollback_errors,
                            "original_error": str(exc),
                        },
                        expose_extra_fields={"rollback_errors", "original_error"},
                    ) from exc
                raise
            op_label = "移入回收站"
            new_ver = results[-1].get("revision") if results and isinstance(results[-1], Mapping) else current_rev
        elif operation == "move_to_project":
            target_project = str(args.get("target_project_id") or "").strip()
            if not target_project:
                raise CleanroomException(400, "TARGET_PROJECT_REQUIRED", "移动素材必须指定 target_project_id")
            raw_ver_map = args.get("asset_versions")
            ver_map = dict(raw_ver_map) if isinstance(raw_ver_map, Mapping) else {}
            per_asset_expected: dict[str, int] = {}
            for aid in asset_ids:
                ev = ver_map.get(aid, expected_version)
                if ev is None or isinstance(ev, bool):
                    raise CleanroomException(
                        400, "EXPECTED_VERSION_REQUIRED", f"移动素材 {aid} 必须提供逐素材 expected_version"
                    )
                per_asset_expected[aid] = int(ev)

            # 预检：在移动任何素材前，逐项校验存在性、未归属与独立资产 version，避免半程落盘
            snap = asset_repo.state().read()
            assets_map = snap.get("assets") if isinstance(snap, Mapping) else {}
            is_retry = bool(plan.get("_retry"))
            retry_ev = plan.get("_retry_expected_version")
            rollback_snapshots: list[dict[str, Any]] = []
            for aid in asset_ids:
                item = assets_map.get(aid) if isinstance(assets_map, Mapping) else None
                if not isinstance(item, Mapping):
                    raise CleanroomException(404, "ASSET_NOT_FOUND", f"素材 {aid} 不存在")
                cur_av = int(item.get("version", 1))
                exp_av = per_asset_expected[aid]
                if (
                    cur_av != exp_av
                    and is_retry
                    and retry_ev is not None
                    and not isinstance(retry_ev, bool)
                    and int(retry_ev) == cur_av
                ):
                    # 409 安全重试携带最新 current_version 时，仅对匹配最新版本的冲突项刷新预检基线
                    exp_av = int(retry_ev)
                    per_asset_expected[aid] = exp_av
                if cur_av != exp_av:
                    raise CleanroomException(
                        409,
                        "VERSION_CONFLICT",
                        f"素材 {aid} 版本已变更为 v{cur_av}（计划版本 v{exp_av}），整批移动已取消",
                        extra={"asset_id": aid, "expected_version": exp_av, "current_version": cur_av},
                        expose_extra_fields={"asset_id", "expected_version", "current_version"},
                    )
                meta = item.get("metadata") if isinstance(item.get("metadata"), Mapping) else {}
                rollback_snapshots.append(
                    {
                        "asset_id": aid,
                        "project_id": item.get("project_id"),
                        "project_ids": list(item.get("project_ids") or []),
                        "version": cur_av,
                        "had_owner": "workflow_owner" in meta,
                        "workflow_owner": meta.get("workflow_owner"),
                    }
                )

            role = str(getattr(auth, "role", "editor") or "editor")
            moved_snapshots: list[dict[str, Any]] = []
            results = []
            try:
                for snap_info in rollback_snapshots:
                    aid = snap_info["asset_id"]
                    res = asset_repo.move_asset_to_project(
                        aid,
                        target_project,
                        per_asset_expected[aid],
                        str(plan.get("owner_key") or ""),
                        role=role,
                    )
                    results.append(res)
                    moved_snapshots.append(snap_info)
            except Exception:
                # 若中途并发失败，回滚已移动的素材至原始归属与版本
                if moved_snapshots:
                    def _rollback_moved(raw: dict[str, Any]) -> None:
                        raw_assets = raw.get("assets") or {}
                        for info in reversed(moved_snapshots):
                            rec = raw_assets.get(info["asset_id"])
                            if not isinstance(rec, dict):
                                continue
                            rec["project_id"] = info["project_id"]
                            rec["project_ids"] = list(info["project_ids"])
                            rec["version"] = info["version"]
                            if isinstance(rec.get("metadata"), dict):
                                if info["had_owner"]:
                                    rec["metadata"]["workflow_owner"] = info["workflow_owner"]
                                else:
                                    rec["metadata"].pop("workflow_owner", None)
                    with contextlib.suppress(Exception):  # 补偿回滚失败不掩盖原始异常
                        asset_repo.state().mutate(_rollback_moved)
                raise
            op_label = f"移动至项目 {target_project}"
            new_ver = results[-1].get("revision") if results and isinstance(results[-1], Mapping) else None
        else:
            res = asset_repo.archive_assets(asset_ids, expected_version)
            op_label = "批量归档"
            new_ver = res.get("revision") or res.get("version") if isinstance(res, Mapping) else None
        return {
            "plan_id": plan["plan_id"],
            "tool_name": plan["tool_name"],
            "operation": operation,
            "affected_count": len(asset_ids),
            "affected_ids": asset_ids,
            "version": new_ver,
            "summary": f"已完成 {len(asset_ids)} 项素材的{op_label}并落盘。",
            "refresh_scope": "assets",
            "trace_href": "/static/pages/assets.html",
        }

    def _exec_episode_patch_dialogue(plan: dict[str, Any]) -> dict[str, Any]:
        payload = plan.get("payload") or {}
        args = payload.get("arguments") or {}
        context = payload.get("context") or {}
        auth = plan.get("_auth")
        pipeline_id = _resolve_pipeline_id(args=args, context=context)
        if not pipeline_id:
            raise CleanroomException(404, "PIPELINE_NOT_FOUND", "未找到目标剧集流水线")
        expected_version = plan.get("target_version")
        if expected_version is None:
            raise CleanroomException(
                400, "EXPECTED_VERSION_REQUIRED", "修改剧集正式内容必须提供 expected_version"
            )
        stage_code = ep_repo.normalize_stage_code(
            str(args.get("stage") or context.get("stage") or "S2")
        )
        raw_content = args.get("content")
        if isinstance(raw_content, Mapping):
            content_dict = dict(raw_content)
        else:
            existing_resp = ep_repo.get_backbone_stage(pipeline_id, stage_code)
            existing_stage = (
                existing_resp.get("stage")
                if isinstance(existing_resp, Mapping) and isinstance(existing_resp.get("stage"), Mapping)
                else existing_resp
            )
            raw_existing = (
                existing_stage.get("current_content") or existing_stage.get("content")
                if isinstance(existing_stage, Mapping)
                else None
            )
            existing_content = (
                dict(raw_existing) if isinstance(raw_existing, Mapping) else {}
            )
            if isinstance(args.get("patch"), Mapping):
                existing_content.update(args["patch"])
            elif args.get("dialogue") is not None:
                existing_content["dialogue"] = str(args["dialogue"])
            else:
                existing_content["revision_note"] = str(payload.get("message") or "").strip()
            content_dict = existing_content
        updated = ep_svc.update_stage_content(
            pipeline_id,
            stage_code,
            content=content_dict,
            expected_version=int(expected_version),
            summary=str(args.get("summary") or plan.get("summary") or "全局智能体计划卡确认改稿"),
            auth=auth,
        )
        updated_stage = updated.get("stage") if isinstance(updated, Mapping) and isinstance(updated.get("stage"), Mapping) else {}
        new_version = updated_stage.get("version") if isinstance(updated_stage, Mapping) else updated.get("version")
        project_id = str(context.get("projectId") or "")
        trace_href = f"/static/pages/production.html?project_id={project_id}" if project_id else "/static/pages/production.html"
        return {
            "plan_id": plan["plan_id"],
            "tool_name": plan["tool_name"],
            "pipeline_id": pipeline_id,
            "stage_code": stage_code,
            "version": new_version,
            "project_id": project_id or None,
            "episode_id": context.get("episodeId"),
            "summary": f"已按 CAS 校验写入剧集 {pipeline_id}（{stage_code}），最新正式版本 v{new_version}。",
            "refresh_scope": "production",
            "trace_href": trace_href,
        }

    async def _exec_episode_start_orchestration(plan: dict[str, Any]) -> dict[str, Any]:
        payload = plan.get("payload") or {}
        args = payload.get("arguments") or {}
        context = payload.get("context") or {}
        auth = plan.get("_auth")
        pipeline_id = _resolve_pipeline_id(args=args, context=context)
        if not pipeline_id:
            raise CleanroomException(404, "PIPELINE_NOT_FOUND", "未找到目标剧集流水线")
        mode = str(args.get("mode") or "stage_auto").strip()
        action = str(args.get("action") or "generate").strip()
        orch_payload: dict[str, Any] = {
            "mode": mode,
            "action": action,
            "idempotency_key": f"global-plan:{plan['plan_id']}",
        }
        if mode in {"copilot", "stage_auto"}:
            target_stage = ep_repo.normalize_stage_code(
                str(
                    args.get("target_stage")
                    or args.get("stage_code")
                    or args.get("stage")
                    or context.get("stage")
                    or "S1"
                )
            )
            orch_payload["target_stage"] = target_stage
            cas_stage = target_stage
        else:
            raw_range = args.get("stage_range")
            if isinstance(raw_range, list) and raw_range:
                codes = [ep_repo.normalize_stage_code(str(s)) for s in raw_range]
                orch_payload["stage_range"] = codes
                cas_stage = codes[0]
            else:
                from_s = ep_repo.normalize_stage_code(
                    str(
                        args.get("from_stage")
                        or args.get("target_stage")
                        or args.get("stage")
                        or context.get("stage")
                        or "S1"
                    )
                )
                to_s = ep_repo.normalize_stage_code(str(args.get("to_stage") or from_s))
                orch_payload["from_stage"] = from_s
                orch_payload["to_stage"] = to_s
                cas_stage = from_s

        if args.get("stop_gates") is not None:
            orch_payload["stop_gates"] = list(args["stop_gates"])
        if args.get("max_model_calls") is not None:
            orch_payload["max_model_calls"] = int(args["max_model_calls"])

        # 启动托管前强制校验目标阶段 CAS 版本，防止陈旧版本盲目发起付费托管
        expected_version = plan.get("target_version")
        if expected_version is not None:
            live_resp = ep_repo.get_backbone_stage(pipeline_id, cas_stage)
            live_stage = (
                live_resp.get("stage")
                if isinstance(live_resp, Mapping) and isinstance(live_resp.get("stage"), Mapping)
                else live_resp
            )
            live_ver = int(live_stage.get("version") or 1) if isinstance(live_stage, Mapping) else 1
            if int(expected_version) != live_ver:
                raise CleanroomException(
                    409,
                    "VERSION_CONFLICT",
                    f"剧集阶段 {cas_stage} 版本已变更为 v{live_ver}（计划版本 v{expected_version}），请重新确认后再启动托管",
                    extra={
                        "expected_version": int(expected_version),
                        "current_version": live_ver,
                        "stage_code": cas_stage,
                    },
                    expose_extra_fields={"expected_version", "current_version", "stage_code"},
                )

        started = await ep_svc.start_episode_orchestration(
            pipeline_id,
            integration=integration,
            auth=auth,
            fingerprint=str(plan.get("_fingerprint") or ""),
            payload=orch_payload,
        )
        orch = (
            started.get("orchestration")
            if isinstance(started, Mapping) and isinstance(started.get("orchestration"), Mapping)
            else {}
        )
        run_id = (started.get("run_id") if isinstance(started, Mapping) else None) or orch.get("run_id")
        job_id = (started.get("job_id") if isinstance(started, Mapping) else None) or orch.get("job_id")
        resolved_stages = (
            (started.get("stage_range") if isinstance(started, Mapping) else None)
            or orch.get("stage_range")
            or [cas_stage]
        )
        project_id = str(
            (started.get("project_id") if isinstance(started, Mapping) else None)
            or context.get("projectId")
            or ""
        )
        trace_href = f"/static/pages/production.html?project_id={project_id}" if project_id else "/static/pages/production.html"
        return {
            "plan_id": plan["plan_id"],
            "tool_name": plan["tool_name"],
            "pipeline_id": pipeline_id,
            "mode": mode,
            "action": action,
            "stage_range": list(resolved_stages),
            "run_id": run_id,
            "job_id": job_id,
            "project_id": project_id or None,
            "summary": f"已启动剧集托管（pipeline={pipeline_id}，阶段={'→'.join(resolved_stages)}，run={run_id or '-'}）。",
            "refresh_scope": "production",
            "trace_href": trace_href,
        }

    def _exec_i2v_submit(plan: dict[str, Any]) -> dict[str, Any]:
        payload = plan.get("payload") or {}
        args = payload.get("arguments") or {}
        context = payload.get("context") or {}
        auth = plan.get("_auth")

        # 复用 pipeline_tools.py 统一付费门禁：仅当计划卡处于已确认执行态时放行
        class _I2VGateReg:
            tool_name = "i2v_generate"
            gate_kind = GateKind.i2v_submit
            cost_state = ToolCostState.metered

        gate_state = GateState.approved if plan.get("status") == "executing" else None
        require_gate_for_tool(
            _I2VGateReg(),  # type: ignore[arg-type]
            gate_state,
            request_id=str(plan["plan_id"]),
        )

        prod_ctx = args.get("production_context")
        if not isinstance(prod_ctx, Mapping):
            prod_ctx = {
                "project_id": str(args.get("project_id") or context.get("projectId") or "").strip(),
                "canvas_id": str(args.get("canvas_id") or "default").strip(),
                "entity_id": str(args.get("entity_id") or context.get("episodeId") or "").strip(),
            }
        if not prod_ctx.get("project_id") or not prod_ctx.get("entity_id"):
            raise CleanroomException(
                400,
                "I2V_PRODUCTION_CONTEXT_REQUIRED",
                "提交图生视频必须提供完整的 production_context（project_id / canvas_id / entity_id）",
            )
        provider_id = str(args.get("provider_id") or "").strip()
        model_name = str(args.get("model") or "").strip()
        prompt_text = str(args.get("prompt") or payload.get("message") or "").strip()
        if not provider_id or not model_name:
            def_provider, def_model = _resolve_default_video_provider_and_model(prompt_text)
            if not provider_id and def_provider:
                provider_id = def_provider
            if not model_name and def_model:
                model_name = def_model
        if not provider_id or not model_name or not prompt_text:
            raise CleanroomException(
                400,
                "I2V_PARAMETERS_REQUIRED",
                "提交图生视频必须指定已配置的 provider_id、model 与 prompt",
            )
        video_payload = {
            "provider_id": provider_id,
            "model": model_name,
            "prompt": prompt_text,
            "duration": float(args.get("duration") or 5),
            "aspect_ratio": str(args.get("aspect_ratio") or "16:9"),
            "production_context": dict(prod_ctx),
        }
        idem_key = f"global-plan:{plan['plan_id']}"
        created = get_video_service().create_generation(
            video_payload, key_value=idem_key, context=auth
        )
        sanitized = sanitize_tool_result(created)
        job_id = sanitized.get("job_id") or sanitized.get("id")
        return {
            "plan_id": plan["plan_id"],
            "tool_name": plan["tool_name"],
            "job_id": job_id,
            "idempotency_key": idem_key,
            "project_id": prod_ctx.get("project_id"),
            "summary": f"已通过 I2V 门禁并按幂等键提交视频生成任务（job={job_id or '-'}）。",
            "refresh_scope": "production",
            "trace_href": "/static/pages/collab.html",
        }

    def _exec_settings_update(plan: dict[str, Any]) -> dict[str, Any]:
        payload = plan.get("payload") or {}
        args = payload.get("arguments") or {}
        expected_version = plan.get("target_version")
        if expected_version is None:
            raise CleanroomException(
                400, "EXPECTED_VERSION_REQUIRED", "修改系统设置必须携带 expected_version"
            )
        if "max_model_calls_per_run" in args:
            updated = AgentExecutionSettingsService().update(
                {
                    "max_model_calls_per_run": args["max_model_calls_per_run"],
                    "expected_version": int(expected_version),
                }
            )
            field_desc = f"智能体调用上限 -> {updated.get('max_model_calls_per_run')}"
        elif "max_output_tokens" in args:
            updated = ChatGenerationSettingsService().update(
                {
                    "max_output_tokens": args["max_output_tokens"],
                    "expected_version": int(expected_version),
                }
            )
            field_desc = f"剧集输出预算 -> {updated.get('max_output_tokens')}"
        else:
            raise CleanroomException(
                400,
                "SETTINGS_UPDATE_FIELD_REQUIRED",
                "请指定受控设置项（max_model_calls_per_run 或 max_output_tokens）",
            )
        sanitized = strip_credential_fields(updated)
        new_ver = sanitized.get("revision", sanitized.get("version"))
        return {
            "plan_id": plan["plan_id"],
            "tool_name": plan["tool_name"],
            "version": new_ver,
            "snapshot": sanitized,
            "summary": f"已通过版本校验并落盘设置变更（{field_desc}，v{new_ver}）。",
            "refresh_scope": "settings",
            "trace_href": "/static/pages/settings.html#section=general",
        }

    # 注册 6 个只读处理器
    service.register_read_handler("asset_search", _read_asset_search)
    service.register_read_handler("asset_inspect_metadata", _read_asset_inspect_metadata)
    service.register_read_handler(
        "episode_review_script",
        lambda m, c: _read_episode_stage("episode_review_script", m, c),
    )
    service.register_read_handler(
        "episode_suggest_plan",
        lambda m, c: _read_episode_stage("episode_suggest_plan", m, c),
    )
    service.register_read_handler("task_status_inspect", _read_task_status_inspect)
    service.register_read_handler("workbench_help_and_settings", _read_workbench_help_and_settings)

    # 注册 6 个写入/批量/付费真实执行器
    service.register_write_executor("asset_batch_tag_plan", _exec_asset_batch_tag)
    service.register_write_executor("asset_batch_organize_plan", _exec_asset_batch_organize)
    service.register_write_executor("episode_patch_dialogue_plan", _exec_episode_patch_dialogue)
    service.register_write_executor(
        "episode_start_orchestration_plan", _exec_episode_start_orchestration
    )
    service.register_write_executor("i2v_submit_plan", _exec_i2v_submit)
    service.register_write_executor("settings_update_plan", _exec_settings_update)


__all__ = [
    "DEFAULT_PLAN_TTL_SECONDS",
    "GLOBAL_TOOL_SPECS",
    "GlobalPlanStore",
    "GlobalScopedToolService",
    "GlobalToolSpec",
    "enforce_read_only_direct_execution",
    "register_default_global_tool_handlers",
    "sanitize_text",
    "select_global_tool",
]
