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

"""全局智能体工具规格、意图路由选择与只读直执门禁。"""

from __future__ import annotations

import re
from collections.abc import Mapping
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any

from gw.agent_runtime.persona_router import PersonaRouteResult
from gw.core.errors import CleanroomException

DEFAULT_PLAN_TTL_SECONDS = 900

_ABS_PATH_RE = re.compile(
    r"(?:[A-Za-z]:[\\/][^\s\"'<>|,;)\]}]*|[/\\]{2}[^/\\\s]+[/\\][^\s\"'<>|,;)\]}]*|(?<![A-Za-z0-9_~:])/(?!/)[^\s\"'<>|,;)\]}]+)"
)
_CREDENTIAL_RE = re.compile(
    r"(?i)\b(?:api[-_ ]?key|access[-_ ]?(?:key|token)|token|secret|password|passwd|authorization|credential|cookie)\b\s*[:=]\s*\S+|\bbearer\s+\S+|\bsk-[A-Za-z0-9_-]{8,}"
)


def _utc_now() -> datetime:
    return datetime.now(UTC)


def _iso(dt: datetime) -> str:
    return dt.astimezone(UTC).isoformat()


def _parse_iso(value: str) -> datetime:
    dt = datetime.fromisoformat(value)
    if dt.tzinfo is None:
        return dt.replace(tzinfo=UTC)
    return dt.astimezone(UTC)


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

_ORGANIZE_KEYWORDS = (
    "批量删除", "删除素材", "删除资产", "删除选中", "删除已选", "删除这些",
    "移入回收站", "放入回收站", "批量移动", "移动素材", "移动到项目",
    "移至项目", "归入项目", "清理素材", "移除素材", "归档素材", "批量归档",
)
_DIALOGUE_KEYWORDS = (
    "改台词", "把台词改", "台词改成", "台词改为", "修改剧本", "按批注改",
    "按批注把", "重写台词", "写入剧本", "更新正式版", "保存正式",
)
_SETTINGS_KEYWORDS = (
    "修改配置", "改设置", "更新设置", "切换默认模型", "修改预算", "调用上限", "输出预算",
)


def _match_write_tool(text: str, mounted: set[str]) -> GlobalToolSpec | None:
    if "i2v_submit_plan" in mounted and any(
        k in text for k in ("i2v", "图生视频", "生成视频", "提交视频")
    ):
        return GLOBAL_TOOL_SPECS["i2v_submit_plan"]
    if "episode_start_orchestration_plan" in mounted and any(
        k in text for k in ("托管", "自动跑", "跨阶段", "单阶段自动", "stage_auto", "cross_stage_auto")
    ):
        return GLOBAL_TOOL_SPECS["episode_start_orchestration_plan"]
    if "episode_patch_dialogue_plan" in mounted and any(k in text for k in _DIALOGUE_KEYWORDS):
        return GLOBAL_TOOL_SPECS["episode_patch_dialogue_plan"]
    if "asset_batch_organize_plan" in mounted and (
        any(k in text for k in _ORGANIZE_KEYWORDS)
        or ("删除" in text and ("素材" in text or "资产" in text) and "标签" not in text)
    ):
        return GLOBAL_TOOL_SPECS["asset_batch_organize_plan"]
    if "asset_batch_tag_plan" in mounted and (
        any(k in text for k in ("打标", "批量标签", "分类素材", "批量分类", "加标签", "整理已选素材"))
        or ("标签" in text and any(v in text for v in ("打上", "加上", "添加", "新增", "标记")))
    ):
        return GLOBAL_TOOL_SPECS["asset_batch_tag_plan"]
    if "settings_update_plan" in mounted and any(k in text for k in _SETTINGS_KEYWORDS):
        return GLOBAL_TOOL_SPECS["settings_update_plan"]
    return None


def _match_read_tool(text: str, mounted: set[str]) -> GlobalToolSpec | None:
    if "task_status_inspect" in mounted and any(
        k in text for k in ("任务进度", "后台任务", "报错", "失败原因", "盯任务", "运行状态", "卡住")
    ):
        return GLOBAL_TOOL_SPECS["task_status_inspect"]
    if "workbench_help_and_settings" in mounted and any(
        k in text for k in ("怎么用", "用法", "帮助", "快捷键", "当前设置", "配置状态", "在哪", "跳转")
    ):
        return GLOBAL_TOOL_SPECS["workbench_help_and_settings"]
    if "asset_inspect_metadata" in mounted and any(
        k in text for k in ("元数据", "详情", "分辨率", "编码", "参数", "属性")
    ):
        return GLOBAL_TOOL_SPECS["asset_inspect_metadata"]
    if "asset_search" in mounted and any(
        k in text for k in ("搜素材", "找素材", "搜索", "筛选", "查找", "立绘", "素材")
    ):
        return GLOBAL_TOOL_SPECS["asset_search"]
    if "episode_review_script" in mounted and any(
        k in text for k in ("审剧本", "审查", "检查剧本", "评估剧本", "节奏问题")
    ):
        return GLOBAL_TOOL_SPECS["episode_review_script"]
    if "episode_suggest_plan" in mounted and any(
        k in text for k in ("给方案", "建议", "分镜方案", "机位", "推镜", "怎么改")
    ):
        return GLOBAL_TOOL_SPECS["episode_suggest_plan"]
    return None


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
    matched = _match_write_tool(text, mounted) or _match_read_tool(text, mounted)
    if matched is not None:
        return matched, None

    if route.sniff.persona_id == "asset_steward" and "asset_search" in mounted:
        return GLOBAL_TOOL_SPECS["asset_search"], None
    if route.sniff.persona_id in {"director", "screenwriter"} and "episode_suggest_plan" in mounted:
        return GLOBAL_TOOL_SPECS["episode_suggest_plan"], None
    if context.get("activeTaskIds") and "task_status_inspect" in mounted:
        return GLOBAL_TOOL_SPECS["task_status_inspect"], None
    return GLOBAL_TOOL_SPECS["workbench_help_and_settings"], None


def enforce_read_only_direct_execution(
    tool_name: str,
    *,
    plan_store: Any | None = None,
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
