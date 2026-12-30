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

"""全局智能体写入计划参数补齐、默认视频供应商解析与基线版本回填。"""

from __future__ import annotations

import contextlib
import logging
import re
from collections.abc import Mapping
from typing import Any

from gw.agent_runtime.adapters.global_tools_specs import GlobalToolSpec


def _extract_batch_tags(msg: str) -> list[str]:
    tags: list[str] = []
    for pattern in (r"「([^」]{1,32})」", r"“([^”]{1,32})”", r'"([^"]{1,32})"', r"'([^']{1,32})'"):
        for m in re.findall(pattern, msg):
            for part in re.split(r"[,，、/\s]+", m):
                p = part.strip()
                if p and p not in tags:
                    tags.append(p)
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
    return tags


def _enrich_organize_args(msg: str, out: dict[str, Any]) -> None:
    if not out.get("operation") and not out.get("action"):
        if any(k in msg for k in ("删除", "移入回收站", "回收站", "移除")):
            out["operation"] = "delete"
        elif any(k in msg for k in ("移动", "移至", "移到", "归入", "挪到")):
            out["operation"] = "move_to_project"
        else:
            out["operation"] = "archive"
    if (
        str(out.get("operation") or out.get("action") or "").strip().lower() == "move_to_project"
        and not out.get("target_project_id")
    ):
        m_proj = re.search(r"\b(proj[_-][A-Za-z0-9_-]+)\b", msg)
        if not m_proj:
            m_proj = re.search(
                r"(?:项目|project)[：:\s「“\"]*([A-Za-z0-9][A-Za-z0-9_-]{2,63})",
                msg,
                flags=re.IGNORECASE,
            )
        if m_proj:
            out["target_project_id"] = m_proj.group(1).strip()


def _enrich_orchestration_args(
    msg: str, lower: str, context: Mapping[str, Any], out: dict[str, Any]
) -> None:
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
            tags = _extract_batch_tags(msg)
            if tags:
                out["tags"] = tags
    elif tool_name == "asset_batch_organize_plan":
        _enrich_organize_args(msg, out)
    elif tool_name == "episode_patch_dialogue_plan":
        if out.get("dialogue") is None and out.get("content") is None and out.get("patch") is None and msg:
            m_quote = re.search(r"[「“\"]([^」”\"]{2,500})[」”\"]", msg)
            if m_quote:
                out["dialogue"] = m_quote.group(1).strip()
            else:
                m_to = re.search(r"(?:改为|改成|替换为|修改为)[：:\s]*(.+)", msg)
                out["dialogue"] = m_to.group(1).strip() if m_to else msg
    elif tool_name == "episode_start_orchestration_plan":
        _enrich_orchestration_args(msg, lower, context, out)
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
        with contextlib.suppress(Exception):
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

    if lower_msg:
        for prov in candidates:
            if prov.provider_id.casefold() in lower_msg or any(
                m.casefold() in lower_msg for m in prov.models
            ):
                return str(prov.provider_id), _pick_model(prov)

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
            logging.getLogger(__name__).debug(
                "跳过视频 Provider %s 探活失败: %s", getattr(prov, "provider_id", ""), exc
            )
            continue

    first = candidates[0]
    return str(first.provider_id), _pick_model(first)


def _resolve_i2v_baseline_extra(
    message: str, context: Mapping[str, Any], args: Mapping[str, Any]
) -> dict[str, Any]:
    extra: dict[str, Any] = {}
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
    return extra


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
            extra.update(_resolve_i2v_baseline_extra(message, context, args))
        elif tool_name == "settings_update_plan" and resolved_ver is None:
            from gw.settings.service import (
                AgentExecutionSettingsService,
                ChatGenerationSettingsService,
            )

            snap = (
                ChatGenerationSettingsService().get_snapshot()
                if "max_output_tokens" in args
                else AgentExecutionSettingsService().get_snapshot()
            )
            if isinstance(snap, Mapping) and snap.get("revision") is not None:
                resolved_ver = int(snap["revision"])
    except Exception as exc:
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


def _resolve_plan_card_inputs(
    tool_spec: GlobalToolSpec,
    message: str,
    context: Mapping[str, Any],
    args: Mapping[str, Any],
) -> tuple[list[str], str, str, str, str, int | None, Mapping[str, Any]]:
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
    return selected_assets, project_id, episode_id, pipeline_id, stage, target_version, args
