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

"""观测服务层实现（Phase 10B）。

数据来源（全部为**进程内真实状态**，无任何伪造）
------------------------------------------------
- 项目计数：``ProjectsService.list_projects`` 当前内存项目表；
- 任务计数与清单：``GodCanvasService`` 当前内存任务表（仅 ``list_jobs`` 只读投影）；
- 素材库可用性：``AssetLibraryService.get_snapshot`` 快照探测；
- 事件：``core.audit.list_auth_events`` 的**已脱敏**认证审计环形缓冲。

Phase 12 A4 已真实接入的数据源（硬件遥测 / 指标采样 / 数据源注册表 / 素材体积扫描）
------------------------------------------------------------------
按真实求值返回数据；仅当数据源本身不可求值（未配置根目录、psutil 缺失、采样存储不可读）时，
才返回**空集合** + ``data_status: "not_integrated"``，并在 ``data_gaps`` 中说明原因；
绝不使用 ``random``、常量曲线或任何演示数据伪造波形、任务或事件。

过滤语义（关键取舍）
--------------------
无法求值的过滤条件**不得静默忽略**：命中该情形时返回空集合、
``data_status="degraded"`` 并在 ``data_gaps`` 中写明「某某条件无法求值」。
例如审计事件不携带 ``project_id`` 关联，按 ``project_id`` 过滤即返回空而不是返回全部。

证据边界：本服务是**进程内内存**读取层，重启即丢失、多 worker 不共享；
不宣称满足任何合规留存要求，也不等于发布授权。
"""

from __future__ import annotations

import base64
import binascii
import contextlib
import hashlib
import json
import logging
import re
import sqlite3
import time
from collections.abc import Callable, Mapping, Sequence
from datetime import UTC, datetime
from typing import Any

from gw.asset_library.service import default_asset_library_service
from gw.core import audit as audit_log
from gw.core.errors import CleanroomException
from gw.god_canvas.service import default_god_canvas_service
from gw.observability import telemetry
from gw.observability.models import (
    DEFAULT_LIMIT,
    MAX_LIMIT,
    AppliedFilters,
    DataStatus,
    HealthCheck,
    JobCounts,
    ObservabilityEvent,
    ObservabilityHealth,
    ObservabilityIndex,
    ObservabilityListResponse,
    ObservabilityOverview,
    ObservabilitySeries,
    ObservabilityTask,
    OverviewSummary,
    ProjectCounts,
    ResourceDescriptor,
    SeriesMetric,
)
from gw.projects_hub.service import default_projects_service
from gw.core.runtime_paths import resolve_runtime_paths

CONTRACT_VERSION = "p12-a4-1"
SERVICE_NAME = "observability"
AUDIT_SOURCE = "core.audit"
CURSOR_PREFIX = "obs1:"
TASK_SOURCES = frozenset({"god_canvas", "asset_registry", "video_tasks", "agent_runtime"})
_AGENT_RUNTIME_TASK_LIMIT = 100
_AGENT_RUNTIME_STATUS_MAP = {
    "queued": "queued",
    "running": "running",
    "waiting_review": "waiting_review",
    "paused": "paused",
    "succeeded": "completed",
    "completed": "completed",
    "failed": "failed",
    "cancelled": "cancelled",
    "canceled": "cancelled",
}
_AGENT_RUNTIME_CANCELLABLE_STATUSES = frozenset(
    {"queued", "running", "waiting_review", "paused"}
)
_AGENT_RUNTIME_TERMINAL_STATUSES = frozenset({"completed", "failed", "cancelled"})

# 事件结果 → 对外状态口径（封闭映射，不引入自由文本）。
_OUTCOME_STATUS = {
    audit_log.OUTCOME_STARTED: "running",
    audit_log.OUTCOME_SUCCEEDED: "succeeded",
    audit_log.OUTCOME_DENIED: "denied",
    audit_log.OUTCOME_REJECTED: "rejected",
}
_WARN_STATUSES = frozenset({"denied", "rejected"})

# Phase 12 A4：hardware_telemetry / metrics_series / source_registry / asset_volume_index
# 均已真实接入。健康检查按下述**真实**口径逐项求值；无法求值时才标 not_integrated。
# 上列 GAP_* 文案仅描述「无法求值」成因，不再声称端点未接入。
_GAP_METRICS_EMPTY = "指标采样存储可读但当前无采样点，序列为空（真实空，非未接入）"
_GAP_METRICS_UNAVAILABLE = "指标采样存储不可读，时间序列能力降级"
_GAP_VOLUMES_UNCONFIGURED = "未配置 GW_ALLOWED_ROOTS，素材体积索引无可扫目录"

GAP_HARDWARE = "psutil 不可用，宿主机硬件遥测（CPU/内存/磁盘）无法求值"
GAP_GPU = "nvidia-smi 不可用或无 NVIDIA 设备，GPU 利用率/显存遥测无法求值"
GAP_SERIES = "指标采样存储不可读，时间序列无法求值"
GAP_SOURCES = "可观测性数据源注册表登记为空，无可列来源"
GAP_ASSET_VOLUMES = "未配置 GW_ALLOWED_ROOTS，素材体积索引无可扫目录"
GAP_AUDIT_UNAVAILABLE = "审计缓冲不可读，认证事件不可观测（如实降级，不伪装为空）"
GAP_LATENCY = "延迟直方图数据源未接入，p95 延迟不可计算，故为 null"

_ID_SCOPE_LABELS = (
    ("stable_id", "stable_id"),
    ("project_id", "project_id"),
    ("entity_id", "entity_id"),
    ("asset_id", "asset_id"),
    ("canvas_id", "canvas_id"),
)


_SENSITIVE_PATTERNS = (
    re.compile(r"Bearer\s+[A-Za-z0-9._\-]+", re.IGNORECASE),
    re.compile(r"\bsk-[A-Za-z0-9_\-]{8,}"),
    re.compile(r"\b(?:api[_-]?key|token|secret|password)\s*[:=]\s*[^\s,;]+", re.IGNORECASE),
    re.compile(r"[A-Za-z]:\\[^\s\"']+"),
    re.compile(r"\\\\[^\s\"']+"),
    re.compile(r"/(?:Users|home|var|tmp|opt|etc)/[^\s\"']+"),
)


def _sanitize_runtime_message(raw: Any, *, fallback: str = "运行事件") -> str:
    """对运行事件摘要做路径与凭据脱敏并限制长度。"""
    text = str(raw or "").strip()
    if not text:
        return fallback
    for pattern in _SENSITIVE_PATTERNS:
        text = pattern.sub("[REDACTED]", text)
    return text[:512]


def _now_ms() -> int:
    """当前时间（毫秒，UTC）。"""
    return int(time.time() * 1000)


def _now_iso() -> str:
    """当前时间（ISO 8601 UTC）。"""
    return datetime.now(UTC).isoformat()


def _iso_from_epoch(seconds: float) -> str:
    """把审计记录的 epoch 秒转成 ISO 8601 UTC 字符串。"""
    return datetime.fromtimestamp(float(seconds), tz=UTC).isoformat()


def _coerce_int(value: Any | None, field: str) -> int | None:
    """把查询串里的整数值解析为 int；非法取值失败关闭（400），不静默忽略。"""
    if value is None or value == "":
        return None
    if isinstance(value, bool):
        raise CleanroomException(
            status_code=400, code="INVALID_REQUEST", message=f"{field} 取值非法"
        )
    if isinstance(value, int):
        return value
    text = str(value).strip()
    if not text:
        return None
    try:
        return int(text)
    except ValueError as exc:
        raise CleanroomException(
            status_code=400,
            code="INVALID_REQUEST",
            message=f"{field} 必须是整数，实际收到：{text}",
        ) from exc


def _split_csv(value: str | None) -> list[str]:
    """把逗号分隔的指标名解析为去重列表。"""
    if not value:
        return []
    seen: list[str] = []
    for item in str(value).split(","):
        token = item.strip()
        if token and token not in seen:
            seen.append(token)
    return seen


def encode_cursor(offset: int) -> str:
    """把分页偏移编码为不透明游标（不暴露内部结构）。"""
    raw = json.dumps({"offset": int(offset)}, separators=(",", ":")).encode("utf-8")
    return CURSOR_PREFIX + base64.urlsafe_b64encode(raw).decode("ascii").rstrip("=")


def decode_cursor(cursor: str | None) -> int:
    """还原游标偏移；非法游标失败关闭（400），不静默从头分页。"""
    if not cursor:
        return 0
    text = str(cursor).strip()
    if not text.startswith(CURSOR_PREFIX):
        raise CleanroomException(
            status_code=400, code="INVALID_REQUEST", message="cursor 非法或已失效"
        )
    payload = text[len(CURSOR_PREFIX) :]
    padding = "=" * (-len(payload) % 4)
    try:
        decoded = base64.urlsafe_b64decode(payload + padding).decode("utf-8")
        offset = int(json.loads(decoded)["offset"])
    except (binascii.Error, ValueError, KeyError, TypeError, UnicodeDecodeError) as exc:
        raise CleanroomException(
            status_code=400, code="INVALID_REQUEST", message="cursor 非法或已失效"
        ) from exc
    if offset < 0:
        raise CleanroomException(
            status_code=400, code="INVALID_REQUEST", message="cursor 非法或已失效"
        )
    return offset


def _validate_limit(limit: Any | None) -> int:
    """校验分页条数；超出允许区间一律 400。"""
    if limit is None or limit == "":
        return DEFAULT_LIMIT
    value = _coerce_int(limit, "limit")
    assert value is not None
    if value < 1 or value > MAX_LIMIT:
        raise CleanroomException(
            status_code=400,
            code="INVALID_REQUEST",
            message=f"limit 必须在 1..{MAX_LIMIT} 之间，实际收到：{value}",
        )
    return value


def parse_filters(params: Mapping[str, Any]) -> AppliedFilters:
    """把查询映射解析为强类型过滤条件；未识别参数被忽略但仍如实回显已知项。"""

    def pick(*names: str) -> str | None:
        for name in names:
            value = params.get(name)
            if value is None:
                continue
            text = str(value).strip()
            if text:
                return text
        return None

    return AppliedFilters(
        range=pick("range"),
        limit=_validate_limit(params.get("limit")),
        status=pick("status"),
        source=pick("source"),
        level=pick("level"),
        project_id=pick("project_id"),
        job_id=pick("job_id"),
        entity_id=pick("entity_id"),
        asset_id=pick("asset_id"),
        canvas_id=pick("canvas_id"),
        stable_id=pick("stable_id"),
        cursor=pick("cursor"),
        start_ms=_coerce_int(params.get("start_ms"), "start_ms"),
        end_ms=_coerce_int(params.get("end_ms"), "end_ms"),
        metrics=_split_csv(params.get("metrics")),
        event_id=pick("event_id"),
    )


class ObservabilityService:
    """观测服务：只读取真实进程内状态，未接入的如实降级。"""

    def __init__(
        self,
        projects_service: Any = None,
        canvas_service: Any = None,
        asset_library_service: Any = None,
    ) -> None:
        # 允许注入以便测试隔离；默认指向与路由一致的全局单例。
        self._projects = (
            projects_service
            if projects_service is not None
            else default_projects_service
        )
        self._canvas = (
            canvas_service if canvas_service is not None else default_god_canvas_service
        )
        self._asset_library = (
            asset_library_service
            if asset_library_service is not None
            else default_asset_library_service
        )

    # ------------------------------------------------------------------
    # 资源索引
    # ------------------------------------------------------------------
    def build_index(self, filters: AppliedFilters) -> ObservabilityIndex:
        """返回本阶段已实现的观测资源索引（不含任何未实现端点声明）。"""
        resources = [
            ResourceDescriptor(
                name="overview",
                path="/api/observability/overview",
                data_status=DataStatus.OK,
                description="进程内项目与任务计数总览（未接入指标为 null）",
            ),
            ResourceDescriptor(
                name="series",
                path="/api/observability/series",
                data_status=DataStatus.DEGRADED,
                description="指标采样序列（observability_samples，按真实采样求值）",
            ),
            ResourceDescriptor(
                name="events",
                path="/api/observability/events",
                data_status=DataStatus.OK,
                description="已脱敏认证审计事件（core.audit 环形缓冲）",
            ),
            ResourceDescriptor(
                name="tasks",
                path="/api/observability/tasks",
                data_status=DataStatus.OK,
                description="god-canvas 进程内任务清单",
            ),
            ResourceDescriptor(
                name="health",
                path="/api/observability/health",
                data_status=DataStatus.DEGRADED,
                description="本进程组件可用性（含 psutil 硬件读数与采样存储）",
            ),
            ResourceDescriptor(
                name="sources",
                path="/api/observability/sources",
                data_status=DataStatus.OK,
                description="数据源注册表（真实登记本进程来源路径）",
            ),
            ResourceDescriptor(
                name="asset-volumes",
                path="/api/observability/asset-volumes",
                data_status=DataStatus.DEGRADED,
                description="素材体积索引（真实遍历 GW_ALLOWED_ROOTS；未配置为空 + not_integrated）",
            ),
        ]
        return ObservabilityIndex(
            service=SERVICE_NAME,
            contract_version=CONTRACT_VERSION,
            generated_at=_now_iso(),
            data_status=DataStatus.DEGRADED,
            data_gaps=[GAP_LATENCY],
            resources=resources,
            applied_filters=filters,
        )

    # ------------------------------------------------------------------
    # 总览
    # ------------------------------------------------------------------
    def overview(
        self, filters: AppliedFilters, auth_context=None
    ) -> ObservabilityOverview:
        """总览计数严格来自真实服务实例当前内存状态。"""
        project_counts, project_gap = self._project_counts()
        job_counts, job_gap = self._job_counts(auth_context)

        gaps: list[str] = [GAP_LATENCY]
        if project_gap:
            gaps.append(project_gap)
        if job_gap:
            gaps.append(job_gap)

        failed = job_counts.by_status.get("failed", 0) + job_counts.by_status.get(
            "interrupted", 0
        )
        summary = OverviewSummary(
            total=job_counts.total,
            failed=failed,
            queue_depth=job_counts.queue_depth,
            p95_latency_ms=None,
        )
        status = DataStatus.OK
        if project_gap or job_gap:
            status = DataStatus.DEGRADED
        return ObservabilityOverview(
            data_status=status,
            generated_at=_now_iso(),
            summary=summary,
            projects=project_counts,
            jobs=job_counts,
            data_gaps=gaps,
            applied_filters=filters,
        )

    def _project_counts(self) -> tuple[ProjectCounts, str | None]:
        """按公开读取接口统计项目；服务不可用时返回零计数 + 说明。"""
        try:
            active = self._projects.list_projects(archived=False, deleted=False)
            archived = self._projects.list_projects(archived=True, deleted=False)
            trashed = self._projects.list_projects(deleted=True)
        except Exception:
            return (
                ProjectCounts(total=0, active=0, archived=0, trashed=0),
                "ProjectsService 不可用，项目计数降级为 0（不代表真实为 0）",
            )
        return (
            ProjectCounts(
                total=len(active) + len(archived) + len(trashed),
                active=len(active),
                archived=len(archived),
                trashed=len(trashed),
            ),
            None,
        )

    def _job_snapshot(self, auth_context=None) -> tuple[list[Any], str | None]:
        """读取 god-canvas 内存任务快照；不可用时返回空清单 + 说明。"""
        reader = getattr(self._canvas, "list_jobs", None)
        if reader is None:
            return (
                [],
                "GodCanvasService 未提供只读任务快照能力，任务计数降级为 0（不代表真实为 0）",
            )
        try:
            if auth_context is not None:
                if not (
                    getattr(auth_context, "subject", None)
                    and getattr(auth_context, "identity_domain", None)
                ):
                    return [], None
                return list(self._canvas.list_owned_jobs(auth_context)), None
            return list(reader()), None
        except CleanroomException as exc:
            if getattr(exc, "code", "") == "IDENTITY_REQUIRED":
                return [], None
            return (
                [],
                "GodCanvasService 任务快照读取失败，任务计数降级为 0（不代表真实为 0）",
            )
        except Exception:
            return (
                [],
                "GodCanvasService 任务快照读取失败，任务计数降级为 0（不代表真实为 0）",
            )

    def _job_counts(self, auth_context=None) -> tuple[JobCounts, str | None]:
        """按状态统计真实内存任务。"""
        jobs, gap = self._job_snapshot(auth_context)
        by_status: dict[str, int] = {}
        for job in jobs:
            state = str(getattr(job, "state", "") or "unknown")
            by_status[state] = by_status.get(state, 0) + 1
        return (
            JobCounts(
                total=len(jobs),
                by_status=by_status,
                queue_depth=by_status.get("accepted", 0),
            ),
            gap,
        )

    # ------------------------------------------------------------------
    # 指标序列（真实采样存储）
    # ------------------------------------------------------------------
    def series(self, filters: AppliedFilters) -> ObservabilitySeries:
        """读取真实采样存储；读取前落盘一次真实硬件采样，不足 2 点返回 degraded，绝不插值。"""
        # 未显式指定 metrics 时，默认返回全部真实白名单指标，避免「无参数=未接入」的误导。
        requested = list(filters.metrics) or list(telemetry.KNOWN_METRICS)
        # 观测系统自身即真实采样源：每次读取先写入一次真实 psutil 读数（psutil 缺失时不写）。
        if any(name in telemetry.KNOWN_METRICS for name in requested):
            with contextlib.suppress(Exception):  # 即时采样失败不阻断历史指标查询
                telemetry.record_sample()
        start_ms, end_ms = filters.resolve_window(_now_ms())
        metrics: list[SeriesMetric] = []
        series: dict[str, list[Any]] = {}
        gaps: list[str] = []
        unknown = [name for name in requested if name not in telemetry.KNOWN_METRICS]
        for name in unknown:
            gaps.append("指标 %s 不在真实采样白名单内，未返回任何点" % name)
        for name in requested:
            if name not in telemetry.KNOWN_METRICS:
                metrics.append(
                    SeriesMetric(
                        metric=name, data_status=DataStatus.NOT_INTEGRATED, points=[]
                    )
                )
                continue
            points = telemetry.load_series(name, start_ms, end_ms)
            if len(points) < 2:
                metrics.append(
                    SeriesMetric(
                        metric=name, data_status=DataStatus.DEGRADED, points=points
                    )
                )
                gaps.append("指标 %s 真实采样不足 2 点，未渲染曲线（禁止插值）" % name)
            else:
                metrics.append(
                    SeriesMetric(metric=name, data_status=DataStatus.OK, points=points)
                )
                series[name] = points
        if (
            not gaps
            and metrics
            and all(item.data_status == DataStatus.OK for item in metrics)
        ):
            overall = DataStatus.OK
        elif any(item.data_status == DataStatus.OK for item in metrics) or metrics:
            overall = DataStatus.DEGRADED
        else:
            overall = DataStatus.NOT_INTEGRATED
        if not gaps:
            gaps = []
        return ObservabilitySeries(
            data_status=overall,
            series=series,
            metrics=metrics,
            requested_metrics=requested,
            data_gap=("" if not gaps else gaps[0]),
            start_ms=start_ms,
            end_ms=end_ms,
            data_gaps=gaps,
            applied_filters=filters,
        )

    # ------------------------------------------------------------------
    # 事件（真实审计缓冲）
    # ------------------------------------------------------------------
    def events(self, filters: AppliedFilters, auth_context=None) -> ObservabilityListResponse:
        """投影认证审计事件（core.audit）或工作区/智能体运行事件（runtime/agent_runtime）。"""
        normalized_source = (filters.source or "").strip().lower()
        if normalized_source in {"agent_runtime", "runtime", "asset_registry", "video_tasks"}:
            return self._runtime_events(filters, auth_context)
        start_ms, end_ms = filters.resolve_window(_now_ms())
        gaps: list[str] = []
        blocked = self._id_scope_gaps(filters, subject="认证审计事件")
        if blocked:
            return ObservabilityListResponse(
                data_status=DataStatus.DEGRADED,
                items=[],
                total=0,
                limit=filters.limit,
                has_more=False,
                next_cursor=None,
                start_ms=start_ms,
                end_ms=end_ms,
                data_gaps=blocked,
                applied_filters=filters,
            )
        records = self._read_audit_records()
        if records is None:
            return ObservabilityListResponse(
                data_status=DataStatus.DEGRADED,
                items=[],
                total=0,
                limit=filters.limit,
                has_more=False,
                next_cursor=None,
                start_ms=start_ms,
                end_ms=end_ms,
                data_gaps=[GAP_AUDIT_UNAVAILABLE],
                applied_filters=filters,
            )
        projected = [
            self._project_event(index, record) for index, record in enumerate(records)
        ]
        selected: list[ObservabilityEvent] = []
        for event, record in zip(projected, records, strict=False):
            if filters.event_id and event.event_id != filters.event_id:
                continue
            if filters.status and event.status != filters.status.strip().lower():
                continue
            if filters.level and event.level != filters.level.strip().lower():
                continue
            if filters.source and event.source != filters.source.strip().lower():
                continue
            if start_ms is not None and float(record.get("at") or 0) * 1000 < start_ms:
                continue
            if end_ms is not None and float(record.get("at") or 0) * 1000 > end_ms:
                continue
            selected.append(event)
        page, has_more, next_cursor = self._paginate(selected, filters)
        return ObservabilityListResponse(
            data_status=DataStatus.OK,
            items=page,
            total=len(selected),
            limit=filters.limit,
            has_more=has_more,
            next_cursor=next_cursor,
            start_ms=start_ms,
            end_ms=end_ms,
            data_gaps=gaps,
            applied_filters=filters,
        )

    def _runtime_events(self, filters: AppliedFilters, auth_context=None) -> ObservabilityListResponse:
        """读取 Agent Runtime 与已落盘工作区作业的持久脱敏运行事件；认证审计不作为运行事件回退。"""
        start_ms, end_ms = filters.resolve_window(_now_ms())
        gaps: list[str] = []
        degraded_sources: list[str] = []
        requested_source = (filters.source or "").strip().lower()
        try:
            from gw.projects_hub.service import owner_key_for_context

            owner_key = owner_key_for_context(auth_context)
        except Exception:
            owner_key = None

        candidates: list[tuple[ObservabilityEvent, dict[str, str | None]]] = []

        # 1. Agent Runtime 持久事件（runtime.sqlite3 尚未创建或无表时视为空运行源）
        if requested_source in {"", "runtime", "agent_runtime"}:
            database = resolve_runtime_paths().data_root / "agent" / "runtime.sqlite3"
            if database.is_file():
                try:
                    with sqlite3.connect(database) as connection:
                        connection.row_factory = sqlite3.Row
                        has_tables = connection.execute(
                            "SELECT name FROM sqlite_master WHERE type='table' AND name IN ('runs', 'events')"
                        ).fetchall()
                        if len({r["name"] for r in has_tables}) == 2:
                            if filters.event_id:
                                rows = connection.execute(
                                    "SELECT r.project_id, r.run_id, e.event_id, e.event_json "
                                    "FROM runs r JOIN events e ON e.run_id = r.run_id "
                                    "WHERE e.event_id=? ORDER BY e.event_seq DESC LIMIT 1",
                                    (filters.event_id,),
                                ).fetchall()
                            else:
                                rows = connection.execute(
                                    "SELECT r.project_id, r.run_id, e.event_id, e.event_json "
                                    "FROM runs r JOIN events e ON e.run_id = r.run_id "
                                    "ORDER BY e.event_seq DESC LIMIT ?",
                                    (min(filters.limit + 1, 1001),),
                                ).fetchall()
                        else:
                            rows = []
                except Exception:
                    rows = []
                    degraded_sources.append("agent_runtime")
                    gaps.append("SOURCE_UNAVAILABLE:agent_runtime")
                for row in rows:
                    try:
                        if owner_key is not None and not default_projects_service.can_read_project(
                            row["project_id"],
                            owner_key=owner_key,
                            role=getattr(auth_context, "role", ""),
                        ):
                            continue
                        payload = json.loads(row["event_json"])
                    except Exception:
                        gaps.append("EVENT_RECORD_INVALID")
                        continue
                    timestamp = payload.get("occurred_at") or payload.get("timestamp")
                    event_type = str(payload.get("event_type") or "runtime.event")
                    event = ObservabilityEvent(
                        event_id=str(row["event_id"]),
                        event_name=event_type,
                        level="error" if "fail" in event_type.lower() else "info",
                        status="failed" if "fail" in event_type.lower() else "running",
                        source="agent_runtime",
                        message_safe=_sanitize_runtime_message(payload.get("summary"), fallback="运行事件"),
                        timestamp=str(timestamp or ""),
                        job_id=str(payload.get("job_id") or row["run_id"]),
                        run_id=str(row["run_id"]),
                    )
                    candidates.append((event, {"project_id": row["project_id"]}))

        # 2. 已落盘工作区作业运行事件（asset_registry）
        if auth_context is not None and requested_source in {"", "runtime", "agent_runtime", "asset_registry"}:
            try:
                from gw.asset_registry import dedup_confirm, index_jobs

                ws_items = list(index_jobs.service().listing(auth_context))
                with contextlib.suppress(Exception):  # 去重任务列表不可用时保留已读索引任务
                    ws_items.extend(dedup_confirm.service().listing(auth_context))
                for item in ws_items:
                    job_id = str(item.get("job_id") or "")
                    if not job_id:
                        continue
                    scope = {
                        "project_id": item.get("project_id"),
                        "entity_id": item.get("entity_id"),
                        "asset_id": item.get("asset_id"),
                        "canvas_id": item.get("canvas_id"),
                    }
                    raw_events = item.get("events") if isinstance(item.get("events"), list) else []
                    if raw_events:
                        for idx, ev in enumerate(raw_events):
                            if not isinstance(ev, Mapping):
                                continue
                            ev_type = str(ev.get("type") or ev.get("event_type") or item.get("status") or "updated")
                            ev_status = str(ev.get("status") or item.get("status") or "running").lower()
                            ev_level = "error" if ev_status in {"failed", "interrupted"} or "fail" in ev_type.lower() else "info"
                            ts = str(ev.get("at") or ev.get("timestamp") or item.get("updated_at") or item.get("created_at") or "")
                            summary = str(ev.get("message") or item.get("kind") or item.get("operation") or "工作区任务")
                            candidates.append((
                                ObservabilityEvent(
                                    event_id=str(ev.get("event_id") or f"wsjob:{job_id}:{idx}"),
                                    event_name=ev_type if "." in ev_type else f"job.{ev_type}",
                                    level=ev_level,
                                    status=ev_status,
                                    source="asset_registry",
                                    message_safe=_sanitize_runtime_message(summary, fallback="工作区任务"),
                                    timestamp=ts,
                                    job_id=job_id,
                                ),
                                scope,
                            ))
                    else:
                        job_status = str(item.get("status") or "unknown").lower()
                        ev_level = "error" if job_status in {"failed", "interrupted"} else "info"
                        ts = str(item.get("updated_at") or item.get("created_at") or "")
                        kind = str(item.get("kind") or item.get("operation") or "index")
                        candidates.append((
                            ObservabilityEvent(
                                event_id=f"wsjob:{job_id}:{job_status}",
                                event_name=f"job.{job_status}",
                                level=ev_level,
                                status=job_status,
                                source="asset_registry",
                                message_safe=_sanitize_runtime_message(f"{kind} · {job_status}", fallback="工作区任务"),
                                timestamp=ts,
                                job_id=job_id,
                            ),
                            scope,
                        ))
            except Exception:
                degraded_sources.append("asset_registry")
                gaps.append("SOURCE_UNAVAILABLE:asset_registry")

        # 3. 已落盘视频任务运行事件（video_tasks）
        if auth_context is not None and requested_source in {"", "runtime", "agent_runtime", "video_tasks"}:
            try:
                from gw.video_tasks.service import get_video_service

                video_items = get_video_service().list_jobs(auth_context, 50)
                for item in video_items.get("items") or []:
                    job_id = str(item.get("job_id") or "")
                    if not job_id:
                        continue
                    job_status = str(item.get("status") or "unknown").lower()
                    ev_level = "error" if job_status in {"failed", "interrupted"} else "info"
                    ts = str(item.get("updated_at") or item.get("created_at") or "")
                    operation = str(item.get("operation") or "video")
                    scope = {
                        "project_id": item.get("project_id"),
                        "entity_id": item.get("entity_id"),
                        "asset_id": item.get("asset_id"),
                        "canvas_id": item.get("canvas_id"),
                    }
                    candidates.append((
                        ObservabilityEvent(
                            event_id=f"vtask:{job_id}:{job_status}",
                            event_name=f"job.{job_status}",
                            level=ev_level,
                            status=job_status,
                            source="video_tasks",
                            message_safe=_sanitize_runtime_message(f"{operation} · {job_status}", fallback="视频任务"),
                            timestamp=ts,
                            job_id=job_id,
                        ),
                        scope,
                    ))
            except Exception:
                degraded_sources.append("video_tasks")
                gaps.append("SOURCE_UNAVAILABLE:video_tasks")

        selected: list[ObservabilityEvent] = []
        for event, scope in candidates:
            if filters.event_id and event.event_id != filters.event_id:
                continue
            if filters.job_id and filters.job_id not in {event.job_id, event.run_id}:
                continue
            if filters.project_id and scope.get("project_id") != filters.project_id:
                continue
            if filters.entity_id and scope.get("entity_id") != filters.entity_id:
                continue
            if filters.asset_id and scope.get("asset_id") != filters.asset_id:
                continue
            if filters.canvas_id and scope.get("canvas_id") != filters.canvas_id:
                continue
            if filters.stable_id and filters.stable_id not in {
                event.event_id,
                event.job_id,
                event.run_id,
                scope.get("project_id"),
                scope.get("entity_id"),
                scope.get("asset_id"),
                scope.get("canvas_id"),
            }:
                continue
            if filters.status and event.status != filters.status.strip().lower():
                continue
            if filters.level and event.level != filters.level.strip().lower():
                continue
            if event.timestamp and (start_ms is not None or end_ms is not None):
                try:
                    event_ms = int(
                        datetime.fromisoformat(
                            str(event.timestamp).replace("Z", "+00:00")
                        ).timestamp()
                        * 1000
                    )
                except (TypeError, ValueError):
                    event_ms = None
                if event_ms is not None and (
                    (start_ms is not None and event_ms < start_ms)
                    or (end_ms is not None and event_ms > end_ms)
                ):
                    continue
            selected.append(event)

        selected.sort(key=lambda item: (str(item.timestamp or ""), str(item.event_id)), reverse=True)
        page, has_more, next_cursor = self._paginate(selected, filters)
        return ObservabilityListResponse(
            data_status=DataStatus.DEGRADED if gaps or degraded_sources else DataStatus.OK,
            items=page,
            total=len(selected),
            limit=filters.limit,
            has_more=has_more,
            next_cursor=next_cursor,
            start_ms=start_ms,
            end_ms=end_ms,
            data_gaps=gaps,
            degraded_sources=degraded_sources,
            applied_filters=filters,
        )

    def _read_audit_records(self) -> list[dict[str, Any]] | None:
        """读取审计缓冲。

        返回 ``None`` 表示**读取失败**，与「读取成功但确实为空」严格区分：
        调用方必须把 ``None`` 映射为 degraded + data_gap，绝不静默当作 ok 返回空列表，
        否则会把「源不可用」伪造成「确实没有事件」。
        """
        try:
            return list(audit_log.list_auth_events())
        except Exception:
            return None

    def _project_event(
        self, index: int, record: Mapping[str, Any]
    ) -> ObservabilityEvent:
        """把白名单审计记录投影为对外事件；事件标识为内容派生的稳定哈希。"""
        outcome = str(record.get("outcome") or "")
        status = _OUTCOME_STATUS.get(outcome, "unknown")
        seed = json.dumps(
            {
                "event": record.get("event"),
                "outcome": outcome,
                "reason": record.get("reason"),
                "subject": record.get("subject"),
                "role": record.get("role"),
                "auth_mode": record.get("auth_mode"),
                "at": record.get("at"),
            },
            ensure_ascii=False,
            sort_keys=True,
        )
        digest = hashlib.sha256(seed.encode("utf-8")).hexdigest()[:16]
        return ObservabilityEvent(
            event_id=f"evt-{digest}",
            event_name=str(record.get("event") or "unknown"),
            level="warn" if status in _WARN_STATUSES else "info",
            status=status,
            source=AUDIT_SOURCE,
            message_safe=str(record.get("reason") or "") or "认证事件",
            timestamp=_iso_from_epoch(record.get("at") or 0),
            subject=str(record.get("subject") or "") or None,
            role=str(record.get("role") or "") or None,
            auth_mode=str(record.get("auth_mode") or "") or None,
        )

    # ------------------------------------------------------------------
    # 任务（多源统一只读投影：agent_runtime / god_canvas / asset_registry / video_tasks）
    # ------------------------------------------------------------------
    def tasks(
        self, filters: AppliedFilters, auth_context=None
    ) -> ObservabilityListResponse:
        """返回已授权的多源持久任务窗口及内存任务投影。

        过滤口径（**分档处理，绝不静默忽略**）：

        1. **来源与不支持维度过滤**：``source`` 支持白名单
           （``god_canvas`` / ``asset_registry`` / ``video_tasks`` / ``agent_runtime`` / ``all``）；
           传入非任务来源（如 ``core.audit``）或任务投影不记录的 ``level`` 维度时，
           无法求值 → 返回**空集合** + ``data_status=degraded`` 并显式披露。
        2. **作用域 ID 过滤**（project_id/entity_id/asset_id/canvas_id/stable_id）：
           持久源（agent_runtime/asset_registry/video_tasks）按真实字段精确求值；
           仅当本次查询包含 ``god_canvas`` 且内存中存在无作用域字段的 ``god_canvas`` 任务时，
           跳过 ``god_canvas`` 并披露 ``scope_gaps`` + ``degraded``。
        3. **时间窗过滤**（range/start_ms/end_ms）：带时间戳的持久任务按 ``[start_ms, end_ms]``
           精确过滤；仅当本次查询包含 ``god_canvas`` 且内存中存在无时间戳的 ``god_canvas`` 任务时，
           保留当前状态快照并披露时间条件未生效 + ``degraded``。
        """
        raw_source = (filters.source or "").strip().lower()
        dimension_gaps: list[str] = []
        if raw_source and raw_source != "all" and raw_source not in TASK_SOURCES:
            dimension_gaps.append(
                f"任务投影不支持 source={filters.source}，仅支持 "
                "agent_runtime/god_canvas/asset_registry/video_tasks；返回空结果而非忽略该过滤条件"
            )
        if filters.level:
            dimension_gaps.append(
                "god-canvas 任务投影不记录 level 维度，按 level 过滤无法求值；"
                "返回空结果而非忽略该过滤条件"
            )
        if dimension_gaps:
            return ObservabilityListResponse(
                data_status=DataStatus.DEGRADED,
                items=[],
                total=0,
                limit=filters.limit,
                has_more=False,
                next_cursor=None,
                start_ms=filters.start_ms,
                end_ms=filters.end_ms,
                data_gaps=dimension_gaps,
                applied_filters=filters,
            )

        active_sources = (
            frozenset({raw_source})
            if raw_source and raw_source != "all"
            else TASK_SOURCES
        )
        scope_gaps = self._id_scope_gaps(
            filters, subject="god-canvas 任务", allow_job_id=True
        )
        window_requested = any(
            value is not None for value in (filters.start_ms, filters.end_ms)
        ) or bool(filters.range and filters.range.strip() != "all")
        win_start_ms, win_end_ms = (
            filters.resolve_window(_now_ms()) if window_requested else (None, None)
        )

        tasks: list[ObservabilityTask] = []
        reader_gap: str | None = None
        source_limits: dict[str, int] = {}
        source_counts: dict[str, int] = {}
        degraded_sources: list[str] = []
        truncated_sources: list[str] = []
        persistent_gaps: list[str] = []
        effective_scope_gaps: list[str] = []
        has_untimestamped_god_canvas = False

        if "god_canvas" in active_sources:
            jobs, reader_gap = self._job_snapshot(auth_context)
            source_limits["god_canvas"] = 200
            if scope_gaps:
                # 仅当本次查询包含 god_canvas 时披露内存任务不支持作用域过滤
                effective_scope_gaps.extend(scope_gaps)
                source_counts["god_canvas"] = 0
            else:
                gc_tasks = [self._project_task(job) for job in jobs]
                has_untimestamped_god_canvas = any(
                    not (t.updated_at or t.created_at) for t in gc_tasks
                )
                tasks.extend(gc_tasks)
                source_counts["god_canvas"] = len(gc_tasks)

        if auth_context is not None:
            if "asset_registry" in active_sources:
                try:
                    from gw.asset_registry import dedup_confirm, index_jobs

                    index_items = index_jobs.service().listing(auth_context)
                    dedup_items = dedup_confirm.service().listing(auth_context)
                    index_tasks = [
                        self._project_index_task(item)
                        for item in (index_items + dedup_items)
                    ]
                    tasks.extend(index_tasks)
                    source_limits["asset_registry"] = 100
                    source_counts["asset_registry"] = len(index_tasks)
                    if len(index_items) >= 100 or len(dedup_items) >= 100:
                        truncated_sources.append("asset_registry")
                        persistent_gaps.append("SOURCE_WINDOW_TRUNCATED:asset_registry")
                except CleanroomException as exc:
                    if getattr(exc, "code", "") == "IDENTITY_REQUIRED":
                        source_limits["asset_registry"] = 100
                        source_counts["asset_registry"] = 0
                    else:
                        degraded_sources.append("asset_registry")
                        persistent_gaps.append("SOURCE_UNAVAILABLE:asset_registry")
                except Exception:
                    degraded_sources.append("asset_registry")
                    persistent_gaps.append("SOURCE_UNAVAILABLE:asset_registry")

            if "video_tasks" in active_sources:
                has_video_identity = bool(
                    getattr(auth_context, "subject", None)
                    and getattr(auth_context, "identity_domain", None)
                )
                if not has_video_identity:
                    source_limits["video_tasks"] = 50
                    source_counts["video_tasks"] = 0
                else:
                    try:
                        from gw.video_tasks.service import get_video_service

                        video_items = get_video_service().list_jobs(auth_context, 50)
                        video_tasks = [
                            self._project_video_task(item)
                            for item in video_items["items"]
                        ]
                        tasks.extend(video_tasks)
                        source_limits["video_tasks"] = 50
                        source_counts["video_tasks"] = len(video_tasks)
                        if len(video_tasks) >= 50:
                            truncated_sources.append("video_tasks")
                            persistent_gaps.append("SOURCE_WINDOW_TRUNCATED:video_tasks")
                    except CleanroomException as exc:
                        if getattr(exc, "code", "") == "IDENTITY_REQUIRED":
                            source_limits["video_tasks"] = 50
                            source_counts["video_tasks"] = 0
                        else:
                            degraded_sources.append("video_tasks")
                            persistent_gaps.append("SOURCE_UNAVAILABLE:video_tasks")
                    except Exception:
                        degraded_sources.append("video_tasks")
                        persistent_gaps.append("SOURCE_UNAVAILABLE:video_tasks")

        def _task_status_matches(filter_status: str | None, task_status: str) -> bool:
            if not filter_status:
                return True
            wanted = filter_status.strip().lower()
            actual = str(task_status or "").strip().lower()
            if wanted in {"canceled", "cancelled"}:
                return actual in {"canceled", "cancelled"}
            if wanted in {"completed", "succeeded"}:
                return actual in {"completed", "succeeded"}
            return actual == wanted

        def _task_in_window(task: ObservabilityTask) -> bool:
            if not window_requested:
                return True
            raw_ts = task.updated_at or task.created_at or task.started_at
            if not raw_ts:
                return True
            try:
                ts_ms = int(
                    datetime.fromisoformat(
                        str(raw_ts).replace("Z", "+00:00")
                    ).timestamp()
                    * 1000
                )
            except (TypeError, ValueError):
                return True
            if win_start_ms is not None and ts_ms < win_start_ms:
                return False
            if win_end_ms is not None and ts_ms > win_end_ms:
                return False
            return True

        def _task_matches_filters(task: ObservabilityTask) -> bool:
            return (
                _task_status_matches(filters.status, task.status)
                and _task_in_window(task)
                and (
                    not filters.job_id
                    or filters.job_id in {task.job_id, task.run_id}
                )
                and (not filters.project_id or task.project_id == filters.project_id)
                and (not filters.entity_id or task.entity_id == filters.entity_id)
                and (not filters.asset_id or task.asset_id == filters.asset_id)
                and (not filters.canvas_id or task.canvas_id == filters.canvas_id)
                and (
                    not filters.stable_id
                    or filters.stable_id
                    in {
                        task.job_id,
                        task.run_id,
                        task.project_id,
                        task.entity_id,
                        task.asset_id,
                        task.canvas_id,
                    }
                )
            )

        if auth_context is not None and "agent_runtime" in active_sources:
            agent_tasks, agent_truncated, agent_error = (
                self._read_agent_runtime_tasks(
                    auth_context,
                    filters=filters,
                    task_matches=_task_matches_filters,
                )
            )
            if agent_error:
                degraded_sources.append("agent_runtime")
                persistent_gaps.append(agent_error)
            else:
                tasks.extend(agent_tasks)
                source_limits["agent_runtime"] = _AGENT_RUNTIME_TASK_LIMIT
                source_counts["agent_runtime"] = len(agent_tasks)
                if agent_truncated:
                    truncated_sources.append("agent_runtime")
                    persistent_gaps.append("SOURCE_WINDOW_TRUNCATED:agent_runtime")

        selected = [task for task in tasks if _task_matches_filters(task)]
        gaps: list[str] = []
        if reader_gap:
            gaps.append(reader_gap)
        gaps.extend(effective_scope_gaps)
        gaps.extend(persistent_gaps)
        if window_requested and has_untimestamped_god_canvas:
            gaps.append(
                "god-canvas 任务不记录时间戳，range/start_ms/end_ms 未生效；"
                "本次返回的是当前状态快照（显式披露，非静默忽略时间条件）"
            )
        # This endpoint exposes the existing source windows; it does not invent a
        # cross-source cursor for stores that do not provide one.
        page = sorted(
            selected,
            key=lambda item: (
                str(item.updated_at or item.created_at or ""),
                str(item.source),
                str(item.job_id),
            ),
            reverse=True,
        )[: filters.limit]
        has_more = False
        next_cursor = None
        return ObservabilityListResponse(
            data_status=DataStatus.DEGRADED if gaps or degraded_sources or truncated_sources else DataStatus.OK,
            items=page,
            total=len(selected),
            limit=filters.limit,
            has_more=has_more,
            next_cursor=next_cursor,
            start_ms=filters.start_ms,
            end_ms=filters.end_ms,
            data_gaps=gaps,
            degraded_sources=degraded_sources,
            source_limits=source_limits,
            source_counts=source_counts,
            truncated_sources=truncated_sources,
            applied_filters=filters,
        )

    def _read_agent_runtime_tasks(
        self,
        auth_context: Any,
        *,
        filters: AppliedFilters | None = None,
        task_matches: Callable[[ObservabilityTask], bool] | None = None,
    ) -> tuple[list[ObservabilityTask], bool, str | None]:
        """以只读 URI 方式从 runtime.sqlite3 投影已授权的 agent_runtime 运行任务。

        严格 fail-closed：无身份或 owner_key 解析失败时绝不跳过 ACL；先按 updated_at/created_at
        排序并应用 SQL/ACL/业务过滤条件，再在已授权结果集上截断到窗口上限。
        """
        if filters is not None and (
            filters.entity_id or filters.asset_id or filters.canvas_id
        ):
            return [], False, None

        database = resolve_runtime_paths().data_root / "agent" / "runtime.sqlite3"
        if not database.is_file():
            return [], False, None

        has_identity = bool(
            getattr(auth_context, "subject", None)
            and getattr(auth_context, "identity_domain", None)
        )
        if not has_identity:
            return [], False, None

        try:
            from gw.projects_hub.service import owner_key_for_context

            owner_key = owner_key_for_context(auth_context)
        except CleanroomException as exc:
            if getattr(exc, "code", "") == "IDENTITY_REQUIRED":
                return [], False, None
            return [], False, "SOURCE_UNAVAILABLE:agent_runtime"
        except Exception:
            return [], False, "SOURCE_UNAVAILABLE:agent_runtime"

        if not owner_key:
            return [], False, "SOURCE_UNAVAILABLE:agent_runtime"

        where_clauses: list[str] = ["TRIM(COALESCE(r.project_id, '')) != ''"]
        params: list[Any] = []
        if filters is not None and filters.job_id:
            where_clauses.append("r.run_id = ?")
            params.append(filters.job_id)
        if filters is not None and filters.project_id:
            where_clauses.append("r.project_id = ?")
            params.append(filters.project_id)
        where_sql = " AND ".join(where_clauses)
        order_sql = (
            "ORDER BY CASE WHEN json_valid(r.run_json) "
            "THEN COALESCE(json_extract(r.run_json, '$.updated_at'), json_extract(r.run_json, '$.created_at'), '') "
            "ELSE '' END DESC, r.run_id DESC"
        )

        role = getattr(auth_context, "role", "")
        readable_projects: dict[str, bool] = {}
        projected: list[ObservabilityTask] = []
        truncated = False
        connection: sqlite3.Connection | None = None
        try:
            ro_uri = f"{database.resolve().as_uri()}?mode=ro"
            connection = sqlite3.connect(ro_uri, uri=True, timeout=5.0)
            connection.row_factory = sqlite3.Row
            connection.execute("PRAGMA busy_timeout = 5000")
            has_runs = connection.execute(
                "SELECT name FROM sqlite_master WHERE type='table' AND name='runs'"
            ).fetchone()
            if has_runs is None:
                return [], False, None

            has_orchestrations = (
                connection.execute(
                    "SELECT name FROM sqlite_master WHERE type='table' AND name='host_episode_orchestrations'"
                ).fetchone()
                is not None
            )
            pipeline_select = (
                "(SELECT h.pipeline_id FROM host_episode_orchestrations h "
                "WHERE h.run_id = r.run_id ORDER BY h.updated_at DESC LIMIT 1) AS pipeline_id"
                if has_orchestrations
                else "NULL AS pipeline_id"
            )
            query_sql = (
                f"SELECT r.run_id, r.project_id, r.version, r.run_json, r.state_json, {pipeline_select} "  # noqa: S608 - 仅由静态白名单 SQL 子句拼接，参数均走绑定
                f"FROM runs r WHERE {where_sql} {order_sql}"
            )

            cursor = connection.execute(query_sql, params)
            for row in cursor:
                project_id = str(row["project_id"] or "").strip()
                if not project_id:
                    continue
                can_read = readable_projects.get(project_id)
                if can_read is None:
                    can_read = bool(
                        default_projects_service.can_read_project(
                            project_id,
                            owner_key=owner_key,
                            role=role,
                        )
                    )
                    readable_projects[project_id] = can_read
                if not can_read:
                    continue
                try:
                    run_payload = json.loads(row["run_json"]) if row["run_json"] else {}
                    state_payload = json.loads(row["state_json"]) if row["state_json"] else {}
                except Exception as exc:
                    logging.getLogger(__name__).debug("跳过损坏的 Agent run 记录: %s", exc)
                    continue
                if not isinstance(run_payload, Mapping):
                    run_payload = {}
                if not isinstance(state_payload, Mapping):
                    state_payload = {}
                pipeline_id = (
                    str(
                        row["pipeline_id"]
                        or run_payload.get("pipeline_id")
                        or state_payload.get("pipeline_id")
                        or ""
                    ).strip()
                    or None
                )
                task = self._project_agent_runtime_task(
                    run_id=str(row["run_id"] or ""),
                    project_id=project_id,
                    pipeline_id=pipeline_id,
                    version=int(row["version"]) if row["version"] is not None else None,
                    run_payload=run_payload,
                    state_payload=state_payload,
                )
                if task_matches is not None and not task_matches(task):
                    continue
                if len(projected) >= _AGENT_RUNTIME_TASK_LIMIT:
                    truncated = True
                    break
                projected.append(task)
        except Exception:
            return [], False, "SOURCE_UNAVAILABLE:agent_runtime"
        finally:
            if connection is not None:
                with contextlib.suppress(Exception):  # 只读连接关闭异常忽略
                    connection.close()

        return projected, truncated, None

    @staticmethod
    def _project_agent_runtime_task(
        *,
        run_id: str,
        project_id: str | None,
        pipeline_id: str | None = None,
        version: int | None,
        run_payload: Mapping[str, Any],
        state_payload: Mapping[str, Any],
    ) -> ObservabilityTask:
        raw_status = str(run_payload.get("status") or "unknown").strip().lower()
        unified_status = _AGENT_RUNTIME_STATUS_MAP.get(raw_status, raw_status or "unknown")
        stage = (
            str(
                run_payload.get("current_stage")
                or state_payload.get("current_stage")
                or ""
            ).strip()
            or None
        )
        created_at = str(run_payload.get("created_at") or "") or None
        updated_at = str(run_payload.get("updated_at") or "") or None
        started_at = str(run_payload.get("started_at") or created_at or "") or None
        finished_at = (
            str(run_payload.get("finished_at") or "")
            or (updated_at if unified_status in _AGENT_RUNTIME_TERMINAL_STATUSES else None)
        )
        raw_error = (
            run_payload.get("error")
            or run_payload.get("last_error")
            or run_payload.get("failure_reason")
            or state_payload.get("error")
            or state_payload.get("last_error")
        )
        if isinstance(raw_error, Mapping):
            raw_error_text = str(
                raw_error.get("message") or raw_error.get("code") or ""
            ).strip()
        else:
            raw_error_text = str(raw_error or "").strip()
        error_safe = (
            _sanitize_runtime_message(raw_error_text, fallback="")
            if raw_error_text
            else None
        ) or None
        return ObservabilityTask(
            job_id=run_id,
            run_id=run_id,
            pipeline_id=pipeline_id,
            status=unified_status,
            poll_hint=f"/api/agent/runs/{run_id}",
            has_result=unified_status == "completed",
            error_safe=error_safe,
            source="agent_runtime",
            job_type="agent_run",
            stage=stage,
            created_at=created_at,
            updated_at=updated_at,
            started_at=started_at,
            finished_at=finished_at,
            cancellable=unified_status in _AGENT_RUNTIME_CANCELLABLE_STATUSES,
            version=version,
            project_id=project_id,
        )

    def _project_task(self, job: Any) -> ObservabilityTask:
        """把内存任务投影为对外结构；结果载荷只暴露「是否存在」。"""
        return ObservabilityTask(
            job_id=str(getattr(job, "job_id", "") or ""),
            status=str(getattr(job, "state", "") or "unknown"),
            poll_hint=getattr(job, "poll_hint", None),
            has_result=getattr(job, "result", None) is not None,
            error_safe=str(getattr(job, "error", "") or "") or None,
        )

    @staticmethod
    def _project_index_task(item: Mapping[str, Any]) -> ObservabilityTask:
        raw_status = item.get("data_status") or DataStatus.OK
        data_status = (
            raw_status
            if isinstance(raw_status, DataStatus)
            else DataStatus(str(raw_status).lower())
        )
        return ObservabilityTask(
            job_id=str(item.get("job_id") or ""),
            status=str(item.get("status") or "unknown"),
            poll_hint=f"/api/asset-registry/workspace-jobs/{item.get('job_id')}",
            has_result=bool(item.get("result_unknown") is False and item.get("status") in {"completed", "succeeded"}),
            error_safe=str(item.get("error_code") or "") or None,
            source="asset_registry",
            job_type=str(item.get("job_type") or item.get("kind") or item.get("operation") or "index"),
            created_at=item.get("created_at"),
            updated_at=item.get("updated_at"),
            project_id=item.get("project_id"),
            entity_id=item.get("entity_id"),
            asset_id=item.get("asset_id"),
            canvas_id=item.get("canvas_id"),
            data_status=data_status,
            data_gaps=list(item.get("data_gaps") or []),
        )

    @staticmethod
    def _project_video_task(item: Mapping[str, Any]) -> ObservabilityTask:
        return ObservabilityTask(
            job_id=str(item.get("job_id") or ""),
            status=str(item.get("status") or "unknown"),
            poll_hint=f"/api/video-tasks/{item.get('job_id')}",
            has_result=bool(item.get("status") == "succeeded"),
            error_safe=str((item.get("error") or {}).get("code") if isinstance(item.get("error"), Mapping) else "") or None,
            source="video_tasks",
            job_type=str(item.get("operation") or "video"),
            created_at=item.get("created_at"),
            updated_at=item.get("updated_at"),
            project_id=item.get("project_id"),
            entity_id=item.get("entity_id"),
            asset_id=item.get("asset_id"),
            canvas_id=item.get("canvas_id"),
        )

    # ------------------------------------------------------------------
    # 健康
    # ------------------------------------------------------------------
    def health(self, filters: AppliedFilters, auth_context=None) -> ObservabilityHealth:
        """如实反映组件可用性；未接入组件必须是 not_integrated，绝不无条件返回 ok。"""
        checks: list[HealthCheck] = []
        gaps: list[str] = []

        project_counts, project_gap = self._project_counts()
        if project_gap:
            checks.append(
                HealthCheck(name="projects", status="failed", message_safe=project_gap)
            )
            gaps.append(project_gap)
        else:
            checks.append(
                HealthCheck(
                    name="projects",
                    status="ok",
                    message_safe=f"ProjectsService 可用，当前 {project_counts.total} 个项目（进程内内存）",
                )
            )

        jobs, job_gap = self._job_snapshot(auth_context)
        if job_gap:
            checks.append(
                HealthCheck(name="canvas", status="failed", message_safe=job_gap)
            )
            gaps.append(job_gap)
        else:
            checks.append(
                HealthCheck(
                    name="canvas",
                    status="ok",
                    message_safe=f"GodCanvasService 可用，当前 {len(jobs)} 个任务（{'单进程持久快照' if getattr(self._canvas, 'persistent', False) else '内存夹具'}）",
                )
            )

        try:
            snapshot = self._asset_library.get_snapshot()
            library_count = len(getattr(snapshot, "libraries", []) or [])
            checks.append(
                HealthCheck(
                    name="asset_library",
                    status="ok",
                    message_safe=f"AssetLibraryService 可用，当前 {library_count} 个素材库（进程内内存）",
                )
            )
        except Exception:
            message = "AssetLibraryService 不可用，素材库能力降级"
            checks.append(
                HealthCheck(name="asset_library", status="failed", message_safe=message)
            )
            gaps.append(message)

        records = self._read_audit_records()
        if records is None:
            checks.append(
                HealthCheck(
                    name="audit_buffer",
                    status="failed",
                    message_safe="审计缓冲不可读，认证事件不可观测",
                )
            )
            gaps.append(GAP_AUDIT_UNAVAILABLE)
        else:
            checks.append(
                HealthCheck(
                    name="audit_buffer",
                    status="ok",
                    message_safe=f"审计缓冲可读，当前缓存 {len(records)} 条已脱敏认证事件",
                )
            )

        if getattr(self._canvas, "_jobs", None) is None:
            checks.append(
                HealthCheck(
                    name="job_store",
                    status="unknown",
                    message_safe="未发现可读的任务存储引用",
                )
            )

        reading = telemetry.hardware_telemetry()
        if reading is None:
            checks.append(
                HealthCheck(
                    name="hardware_telemetry",
                    status="not_integrated",
                    message_safe=GAP_HARDWARE,
                )
            )
            gaps.append(GAP_HARDWARE)
        else:
            checks.append(
                HealthCheck(
                    name="hardware_telemetry",
                    status="ok",
                    message_safe="psutil 真实读数（CPU/内存/磁盘）",
                    metrics=dict(reading),
                )
            )

        # GPU 遥测为可选真实来源：nvidia-smi 可用即接入，不可用才如实标未接入。
        gpu = telemetry.gpu_telemetry()
        if gpu is None:
            checks.append(
                HealthCheck(
                    name="gpu_telemetry", status="not_integrated", message_safe=GAP_GPU
                )
            )
            gaps.append(GAP_GPU)
        else:
            checks.append(
                HealthCheck(
                    name="gpu_telemetry",
                    status="ok",
                    message_safe="nvidia-smi 真实读数（设备清单/利用率/显存）",
                    metrics=dict(gpu),
                )
            )

        # metrics_series：先落盘一次真实采样（观测系统自身即采样源），再读存储；
        # 无点=degraded（真实为空），存储不可读=not_integrated。
        with contextlib.suppress(Exception):  # 即时采样失败不阻断诊断汇总
            telemetry.record_sample()
        try:
            metric_names = list(telemetry.KNOWN_METRICS)
            sample_total = sum(
                len(telemetry.load_series(name, None, None)) for name in metric_names
            )
        except Exception:
            checks.append(
                HealthCheck(
                    name="metrics_series",
                    status="not_integrated",
                    message_safe=_GAP_METRICS_UNAVAILABLE,
                )
            )
            gaps.append(_GAP_METRICS_UNAVAILABLE)
        else:
            if sample_total > 0:
                checks.append(
                    HealthCheck(
                        name="metrics_series",
                        status="ok",
                        message_safe="指标采样存储可读，当前共 %d 个真实采样点"
                        % sample_total,
                    )
                )
            else:
                checks.append(
                    HealthCheck(
                        name="metrics_series",
                        status="degraded",
                        message_safe=_GAP_METRICS_EMPTY,
                    )
                )
                gaps.append(_GAP_METRICS_EMPTY)

        # source_registry：真实登记本进程数据源。
        try:
            registered = telemetry.source_registry()
        except Exception:
            registered = []
        if registered:
            checks.append(
                HealthCheck(
                    name="source_registry",
                    status="ok",
                    message_safe="已真实登记 %d 个数据源" % len(registered),
                )
            )
        else:
            checks.append(
                HealthCheck(
                    name="source_registry",
                    status="not_integrated",
                    message_safe="数据源注册表为空",
                )
            )
            gaps.append("数据源注册表为空")

        # asset_volume_index：遍历真实允许根目录；未配置=not_integrated（fail-closed）。
        try:
            volume = telemetry.scan_asset_volumes(limit=1)
        except Exception:
            volume = {
                "data_status": "not_integrated",
                "data_gaps": [_GAP_VOLUMES_UNCONFIGURED],
            }
        if volume.get("data_status") == "ok":
            checks.append(
                HealthCheck(
                    name="asset_volume_index",
                    status="ok",
                    message_safe="素材体积索引可读（GW_ALLOWED_ROOTS）",
                )
            )
        elif volume.get("data_status") == "degraded":
            checks.append(
                HealthCheck(
                    name="asset_volume_index",
                    status="degraded",
                    message_safe="素材体积扫描部分失败，结果可能不完整",
                )
            )
            gaps.extend(volume.get("data_gaps") or [])
        else:
            checks.append(
                HealthCheck(
                    name="asset_volume_index",
                    status="not_integrated",
                    message_safe=_GAP_VOLUMES_UNCONFIGURED,
                )
            )
            gaps.append(_GAP_VOLUMES_UNCONFIGURED)

        if any(check.status == "failed" for check in checks):
            overall = "degraded"
            data_status = DataStatus.DEGRADED
        elif any(
            check.status in {"degraded", "not_integrated", "unknown"}
            for check in checks
        ):
            overall = "partial"
            data_status = DataStatus.DEGRADED
        else:
            overall = "ok"
            data_status = DataStatus.OK

        return ObservabilityHealth(
            status=overall,
            data_status=data_status,
            checks=checks,
            buffered_audit_events=0 if records is None else len(records),
            checked_at=_now_iso(),
            data_gaps=gaps,
            applied_filters=filters,
        )

    # ------------------------------------------------------------------
    # 真实数据源注册表
    # ------------------------------------------------------------------
    def sources(self, filters: AppliedFilters) -> ObservabilityListResponse:
        """返回真实登记的数据源清单（与实现路径一一对应）。"""
        start_ms, end_ms = filters.resolve_window(_now_ms())
        items = telemetry.source_registry()
        return ObservabilityListResponse(
            data_status=DataStatus.OK,
            items=items,
            total=len(items),
            limit=filters.limit,
            has_more=False,
            next_cursor=None,
            start_ms=start_ms,
            end_ms=end_ms,
            data_gaps=[],
            applied_filters=filters,
        )

    def asset_volumes(self, filters: AppliedFilters) -> ObservabilityListResponse:
        """真实遍历允许根目录统计素材体积；未配置根目录为空 + not_integrated。"""
        start_ms, end_ms = filters.resolve_window(_now_ms())
        scan = telemetry.scan_asset_volumes(limit=filters.limit)
        items = scan["items"]
        status = (
            DataStatus.OK
            if scan["data_status"] == "ok"
            else (
                DataStatus.NOT_INTEGRATED
                if scan["data_status"] == "not_integrated"
                else DataStatus.DEGRADED
            )
        )
        return ObservabilityListResponse(
            data_status=status,
            items=items,
            total=len(items),
            limit=filters.limit,
            has_more=False,
            next_cursor=None,
            start_ms=start_ms,
            end_ms=end_ms,
            data_gaps=list(scan["data_gaps"]),
            applied_filters=filters,
        )

    def _empty_response(
        self, filters: AppliedFilters, gap: str
    ) -> ObservabilityListResponse:
        start_ms, end_ms = filters.resolve_window(_now_ms())
        return ObservabilityListResponse(
            data_status=DataStatus.NOT_INTEGRATED,
            items=[],
            total=0,
            limit=filters.limit,
            has_more=False,
            next_cursor=None,
            start_ms=start_ms,
            end_ms=end_ms,
            data_gaps=[gap],
            applied_filters=filters,
        )

    # ------------------------------------------------------------------
    # 内部工具
    # ------------------------------------------------------------------
    @staticmethod
    def _id_scope_gaps(
        filters: AppliedFilters,
        *,
        subject: str,
        allow_job_id: bool = False,
    ) -> list[str]:
        """返回无法求值的稳定 ID 过滤条件说明；命中即应返回空集合。"""
        gaps: list[str] = []
        for attribute, label in _ID_SCOPE_LABELS:
            if getattr(filters, attribute):
                gaps.append(
                    f"{subject}不携带 {label} 关联，按 {label} 过滤无法求值；返回空结果而非全部"
                )
        if not allow_job_id and filters.job_id:
            gaps.append(
                f"{subject}不携带 job_id 关联，按 job_id 过滤无法求值；返回空结果而非全部"
            )
        return gaps

    @staticmethod
    def _paginate(
        items: Sequence[Any],
        filters: AppliedFilters,
    ) -> tuple[list[Any], bool, str | None]:
        """基于不透明游标做真实分页，返回 (当前页, 是否还有更多, 下一页游标)。"""
        offset = decode_cursor(filters.cursor)
        page = list(items[offset : offset + filters.limit])
        next_offset = offset + len(page)
        has_more = next_offset < len(items)
        return page, has_more, encode_cursor(next_offset) if has_more else None


# 与既有领域服务同口径的全局单例。
default_observability_service = ObservabilityService()
