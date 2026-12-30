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

"""全局智能体写入、批量与付费计划卡确认后的真实执行器。"""

from __future__ import annotations

import contextlib
import re
from collections.abc import Mapping
from typing import Any

from gw.agent_runtime.adapters.global_tools_enrichment import (
    _resolve_asset_ids,
    _resolve_default_video_provider_and_model,
    _resolve_pipeline_id,
)
from gw.core.errors import CleanroomException


def _exec_asset_batch_tag(plan: dict[str, Any]) -> dict[str, Any]:
    from gw.asset_registry import repository as asset_repo
    from gw.core import asset_visibility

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


def _exec_batch_delete_assets(
    asset_ids: list[str], expected_version: Any, auth: Any
) -> tuple[str, Any]:
    from gw.asset_registry import repository as asset_repo

    if expected_version is None:
        raise CleanroomException(400, "EXPECTED_VERSION_REQUIRED", "批量删除素材必须提供 expected_version")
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
        rollback_errors: list[str] = []
        for entry_id in reversed(deleted_entries):
            try:
                live_rev = int(asset_repo.state().read().get("revision", current_rev))
                asset_repo.restore_from_recycle(entry_id, context=auth, expected_version=live_rev)
            except Exception as rb_exc:
                rollback_errors.append(f"{entry_id}:{rb_exc}")
        if rollback_errors:
            raise CleanroomException(
                500,
                "BATCH_DELETE_ROLLBACK_FAILED",
                f"批量删除中途失败且回滚未完全成功（{'; '.join(rollback_errors)}）；原始错误：{exc}",
                extra={"rollback_errors": rollback_errors, "original_error": str(exc)},
                expose_extra_fields={"rollback_errors", "original_error"},
            ) from exc
        raise
    new_ver = results[-1].get("revision") if results and isinstance(results[-1], Mapping) else current_rev
    return "移入回收站", new_ver


def _preflight_move_assets(
    asset_ids: list[str],
    args: Mapping[str, Any],
    plan: Mapping[str, Any],
    expected_version: Any,
) -> tuple[dict[str, int], list[dict[str, Any]]]:
    from gw.asset_registry import repository as asset_repo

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
        rollback_snapshots.append({
            "asset_id": aid,
            "project_id": item.get("project_id"),
            "project_ids": list(item.get("project_ids") or []),
            "version": cur_av,
            "had_owner": "workflow_owner" in meta,
            "workflow_owner": meta.get("workflow_owner"),
        })
    return per_asset_expected, rollback_snapshots


def _exec_batch_move_assets(
    asset_ids: list[str],
    args: Mapping[str, Any],
    plan: Mapping[str, Any],
    expected_version: Any,
    auth: Any,
) -> tuple[str, Any]:
    from gw.asset_registry import repository as asset_repo

    target_project = str(args.get("target_project_id") or "").strip()
    if not target_project:
        raise CleanroomException(400, "TARGET_PROJECT_REQUIRED", "移动素材必须指定 target_project_id")
    per_asset_expected, rollback_snapshots = _preflight_move_assets(
        asset_ids, args, plan, expected_version
    )
    role = str(getattr(auth, "role", "editor") or "editor")
    moved_snapshots: list[dict[str, Any]] = []
    results: list[dict[str, Any]] = []
    try:
        for snap_info in rollback_snapshots:
            aid = snap_info["asset_id"]
            res = asset_repo.move_asset_to_project(
                aid, target_project, per_asset_expected[aid], str(plan.get("owner_key") or ""), role=role
            )
            results.append(res)
            moved_snapshots.append(snap_info)
    except Exception:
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

            with contextlib.suppress(Exception):
                asset_repo.state().mutate(_rollback_moved)
        raise
    new_ver = results[-1].get("revision") if results and isinstance(results[-1], Mapping) else None
    return f"移动至项目 {target_project}", new_ver


def _exec_asset_batch_organize(plan: dict[str, Any]) -> dict[str, Any]:
    from gw.asset_registry import repository as asset_repo
    from gw.core import asset_visibility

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
        op_label, new_ver = _exec_batch_delete_assets(asset_ids, expected_version, auth)
    elif operation == "move_to_project":
        op_label, new_ver = _exec_batch_move_assets(asset_ids, args, plan, expected_version, auth)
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
    from gw.episode_pipeline import repository as ep_repo
    from gw.episode_pipeline import service as ep_svc

    payload = plan.get("payload") or {}
    args = payload.get("arguments") or {}
    context = payload.get("context") or {}
    auth = plan.get("_auth")
    pipeline_id = _resolve_pipeline_id(args=args, context=context)
    if not pipeline_id:
        raise CleanroomException(404, "PIPELINE_NOT_FOUND", "未找到目标剧集流水线")
    expected_version = plan.get("target_version")
    if expected_version is None:
        raise CleanroomException(400, "EXPECTED_VERSION_REQUIRED", "修改剧集正式内容必须提供 expected_version")
    stage_code = ep_repo.normalize_stage_code(str(args.get("stage") or context.get("stage") or "S2"))
    raw_content = args.get("content")
    if isinstance(raw_content, Mapping):
        content_dict = dict(raw_content)
    else:
        existing_resp = ep_repo.get_backbone_stage(pipeline_id, stage_code)
        existing_stage = existing_resp.get("stage") if isinstance(existing_resp, Mapping) and isinstance(existing_resp.get("stage"), Mapping) else existing_resp
        raw_existing = (existing_stage.get("current_content") or existing_stage.get("content")) if isinstance(existing_stage, Mapping) else None
        existing_content = dict(raw_existing) if isinstance(raw_existing, Mapping) else {}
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


def _build_orchestration_payload(
    plan: Mapping[str, Any], args: Mapping[str, Any], context: Mapping[str, Any]
) -> tuple[dict[str, Any], str, str, str]:
    from gw.episode_pipeline import repository as ep_repo

    mode = str(args.get("mode") or "stage_auto").strip()
    action = str(args.get("action") or "generate").strip()
    orch_payload: dict[str, Any] = {
        "mode": mode,
        "action": action,
        "idempotency_key": f"global-plan:{plan['plan_id']}",
    }
    if mode in {"copilot", "stage_auto"}:
        target_stage = ep_repo.normalize_stage_code(
            str(args.get("target_stage") or args.get("stage_code") or args.get("stage") or context.get("stage") or "S1")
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
                str(args.get("from_stage") or args.get("target_stage") or args.get("stage") or context.get("stage") or "S1")
            )
            to_s = ep_repo.normalize_stage_code(str(args.get("to_stage") or from_s))
            orch_payload["from_stage"] = from_s
            orch_payload["to_stage"] = to_s
            cas_stage = from_s
    if args.get("stop_gates") is not None:
        orch_payload["stop_gates"] = list(args["stop_gates"])
    if args.get("max_model_calls") is not None:
        orch_payload["max_model_calls"] = int(args["max_model_calls"])
    return orch_payload, cas_stage, mode, action


async def _exec_episode_start_orchestration(
    integration: Any, plan: dict[str, Any]
) -> dict[str, Any]:
    from gw.episode_pipeline import repository as ep_repo
    from gw.episode_pipeline import service as ep_svc

    payload = plan.get("payload") or {}
    args = payload.get("arguments") or {}
    context = payload.get("context") or {}
    pipeline_id = _resolve_pipeline_id(args=args, context=context)
    if not pipeline_id:
        raise CleanroomException(404, "PIPELINE_NOT_FOUND", "未找到目标剧集流水线")
    orch_payload, cas_stage, mode, action = _build_orchestration_payload(plan, args, context)

    expected_version = plan.get("target_version")
    if expected_version is not None:
        live_resp = ep_repo.get_backbone_stage(pipeline_id, cas_stage)
        live_stage = live_resp.get("stage") if isinstance(live_resp, Mapping) and isinstance(live_resp.get("stage"), Mapping) else live_resp
        live_ver = int(live_stage.get("version") or 1) if isinstance(live_stage, Mapping) else 1
        if int(expected_version) != live_ver:
            raise CleanroomException(
                409,
                "VERSION_CONFLICT",
                f"剧集阶段 {cas_stage} 版本已变更为 v{live_ver}（计划版本 v{expected_version}），请重新确认后再启动托管",
                extra={"expected_version": int(expected_version), "current_version": live_ver, "stage_code": cas_stage},
                expose_extra_fields={"expected_version", "current_version", "stage_code"},
            )

    started = await ep_svc.start_episode_orchestration(
        pipeline_id,
        integration=integration,
        auth=plan.get("_auth"),
        fingerprint=str(plan.get("_fingerprint") or ""),
        payload=orch_payload,
    )
    orch = started.get("orchestration") if isinstance(started, Mapping) and isinstance(started.get("orchestration"), Mapping) else {}
    run_id = (started.get("run_id") if isinstance(started, Mapping) else None) or orch.get("run_id")
    job_id = (started.get("job_id") if isinstance(started, Mapping) else None) or orch.get("job_id")
    resolved_stages = (started.get("stage_range") if isinstance(started, Mapping) else None) or orch.get("stage_range") or [cas_stage]
    project_id = str((started.get("project_id") if isinstance(started, Mapping) else None) or context.get("projectId") or "")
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
    from gw.agent_runtime.adapters.pipeline_tools import sanitize_tool_result
    from gw.agent_runtime.gates import GateKind, GateState, require_gate_for_tool
    from gw.agent_runtime.models import ToolCostState
    from gw.video_tasks.service import get_video_service

    payload = plan.get("payload") or {}
    args = payload.get("arguments") or {}
    context = payload.get("context") or {}
    auth = plan.get("_auth")

    class _I2VGateReg:
        tool_name = "i2v_generate"
        gate_kind = GateKind.i2v_submit
        cost_state = ToolCostState.metered

    gate_state = GateState.approved if plan.get("status") == "executing" else None
    require_gate_for_tool(_I2VGateReg(), gate_state, request_id=str(plan["plan_id"]))  # type: ignore[arg-type]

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
        provider_id = provider_id or (def_provider or "")
        model_name = model_name or (def_model or "")
    if not provider_id or not model_name or not prompt_text:
        raise CleanroomException(
            400, "I2V_PARAMETERS_REQUIRED", "提交图生视频必须指定已配置的 provider_id、model 与 prompt"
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
    created = get_video_service().create_generation(video_payload, key_value=idem_key, context=auth)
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
    from gw.settings.service import (
        AgentExecutionSettingsService,
        ChatGenerationSettingsService,
        strip_credential_fields,
    )

    payload = plan.get("payload") or {}
    args = payload.get("arguments") or {}
    expected_version = plan.get("target_version")
    if expected_version is None:
        raise CleanroomException(400, "EXPECTED_VERSION_REQUIRED", "修改系统设置必须携带 expected_version")
    if "max_model_calls_per_run" in args:
        updated = AgentExecutionSettingsService().update({
            "max_model_calls_per_run": args["max_model_calls_per_run"],
            "expected_version": int(expected_version),
        })
        field_desc = f"智能体调用上限 -> {updated.get('max_model_calls_per_run')}"
    elif "max_output_tokens" in args:
        updated = ChatGenerationSettingsService().update({
            "max_output_tokens": args["max_output_tokens"],
            "expected_version": int(expected_version),
        })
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


def register_write_executors(service: Any, *, integration: Any) -> None:
    """注册 6 个写入/批量/付费真实执行器。"""
    service.register_write_executor("asset_batch_tag_plan", _exec_asset_batch_tag)
    service.register_write_executor("asset_batch_organize_plan", _exec_asset_batch_organize)
    service.register_write_executor("episode_patch_dialogue_plan", _exec_episode_patch_dialogue)
    service.register_write_executor(
        "episode_start_orchestration_plan",
        lambda plan: _exec_episode_start_orchestration(integration, plan),
    )
    service.register_write_executor("i2v_submit_plan", _exec_i2v_submit)
    service.register_write_executor("settings_update_plan", _exec_settings_update)
