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

"""全局智能体分场景工具闭环与写入/付费确认计划卡（Plan Card）兼容门面。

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
import uuid
from collections.abc import Awaitable, Callable, Mapping
from typing import Any

from gw.agent_runtime.adapters.global_tools_enrichment import (
    _enrich_write_plan_arguments,
    _resolve_asset_ids,
    _resolve_default_video_provider_and_model,
    _resolve_pipeline_id,
    _resolve_plan_baseline_state,
    _resolve_plan_card_inputs,
)
from gw.agent_runtime.adapters.global_tools_plan_store import GlobalPlanStore
from gw.agent_runtime.adapters.global_tools_read_handlers import register_read_handlers
from gw.agent_runtime.adapters.global_tools_specs import (
    _HELP_ENTRIES,
    _PERSONA_LABELS,
    DEFAULT_PLAN_TTL_SECONDS,
    GLOBAL_TOOL_SPECS,
    GlobalToolSpec,
    _iso,
    _normalize_context,
    _parse_iso,
    _utc_now,
    enforce_read_only_direct_execution,
    sanitize_text,
    select_global_tool,
)
from gw.agent_runtime.adapters.global_tools_write_handlers import (
    register_write_executors,
)
from gw.agent_runtime.persona_router import PersonaRouter, PersonaRouteResult
from gw.core.errors import CleanroomException


def _build_plan_card_summary(
    tool_spec: GlobalToolSpec,
    *,
    message: str,
    args: Mapping[str, Any],
    selected_assets: list[str],
    project_id: str,
    episode_id: str,
    pipeline_id: str,
    stage: str,
    target_version: int | None,
) -> tuple[int, str, dict[str, Any], str]:
    if tool_spec.name in {"asset_batch_tag_plan", "asset_batch_organize_plan"}:
        affected_count = max(len(selected_assets), int(args.get("affected_count") or 1))
        summary = f"{tool_spec.title}：将影响 {affected_count} 项素材（{message[:60]}）"
        target_summary = {
            "scope": "assets",
            "asset_ids": selected_assets,
            "project_id": project_id or None,
            "expected_version": target_version,
        }
        return affected_count, summary, target_summary, "/static/pages/assets.html"
    if tool_spec.name in {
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
        trace_href = f"/static/pages/production.html?project_id={project_id}" if project_id else "/static/pages/production.html"
        return affected_count, summary, target_summary, trace_href
    affected_count = int(args.get("affected_count") or 1)
    summary = f"{tool_spec.title}：{message[:60]}"
    target_summary = {"scope": "settings", "expected_version": target_version}
    return affected_count, summary, target_summary, "/static/pages/settings.html#section=general"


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

    @staticmethod
    def _build_chat_response(
        *,
        reply: str,
        route: PersonaRouteResult,
        persona_id: str,
        persona_label: str,
        tool_name: str,
        mode: str,
        result_cards: list[dict[str, Any]],
        plan_card: dict[str, Any] | None,
    ) -> dict[str, Any]:
        return {
            "reply": reply,
            "persona": {
                "id": persona_id,
                "label": persona_label,
                "confidence": route.sniff.confidence,
                "signals": list(route.sniff.signals),
            },
            "scoped_tools": list(route.scoped_tools),
            "always_on_tools": list(route.always_on_tools),
            "mounted_tools": list(route.mounted_tools),
            "selected_tool": tool_name,
            "mode": mode,
            "result_cards": result_cards,
            "plan_card": plan_card,
        }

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
                tool_spec.name, message=message, context=norm_ctx, args=args
            )
        if direct_execute and tool_spec.requires_plan_card:
            enforce_read_only_direct_execution(
                tool_spec.name, plan_store=self.plan_store, actor_id=actor_id
            )
        if not tool_spec.requires_plan_card:
            result_card = self._execute_read_tool(
                tool_spec, message, norm_ctx, args,
                owner_key=owner_key, actor_id=actor_id, auth=auth,
            )
            return self._build_chat_response(
                reply=result_card["summary"],
                route=route,
                persona_id=persona_id,
                persona_label=persona_label,
                tool_name=tool_spec.name,
                mode="read_only",
                result_cards=[result_card],
                plan_card=None,
            )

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
        return self._build_chat_response(
            reply=f"已生成确认计划卡（{tool_spec.title}），点击「确认执行」前不会产生任何落盘或付费调用。",
            route=route,
            persona_id=persona_id,
            persona_label=persona_label,
            tool_name=tool_spec.name,
            mode="plan_confirmation_required",
            result_cards=[],
            plan_card=plan_card,
        )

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
        call_ctx = {**context, **args, "_owner_key": owner_key, "_actor_id": actor_id, "_auth": auth}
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
        (
            selected_assets,
            project_id,
            episode_id,
            pipeline_id,
            stage,
            target_version,
            resolved_args,
        ) = _resolve_plan_card_inputs(tool_spec, message, context, args)
        affected_count, summary, target_summary, trace_href = _build_plan_card_summary(
            tool_spec,
            message=message,
            args=resolved_args,
            selected_assets=selected_assets,
            project_id=project_id,
            episode_id=episode_id,
            pipeline_id=pipeline_id,
            stage=stage,
            target_version=target_version,
        )
        estimated_calls = int(resolved_args.get("estimated_model_calls", tool_spec.estimated_model_calls))
        payload = {
            "message": message,
            "context": dict(context),
            "arguments": dict(resolved_args),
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


def register_default_global_tool_handlers(
    service: GlobalScopedToolService,
    *,
    integration: Any,
) -> None:
    """为全局智能体注册全部真实只读查询与确认写入/付费执行器（零占位回执）。"""
    register_read_handlers(service, integration=integration)
    register_write_executors(service, integration=integration)


__all__ = [
    "DEFAULT_PLAN_TTL_SECONDS",
    "GLOBAL_TOOL_SPECS",
    "GlobalPlanStore",
    "GlobalScopedToolService",
    "GlobalToolSpec",
    "_HELP_ENTRIES",
    "_PERSONA_LABELS",
    "_enrich_write_plan_arguments",
    "_iso",
    "_normalize_context",
    "_parse_iso",
    "_resolve_asset_ids",
    "_resolve_default_video_provider_and_model",
    "_resolve_pipeline_id",
    "_resolve_plan_baseline_state",
    "_utc_now",
    "enforce_read_only_direct_execution",
    "register_default_global_tool_handlers",
    "sanitize_text",
    "select_global_tool",
]
