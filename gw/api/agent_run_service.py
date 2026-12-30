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

"""Agent 运行幂等创建与剧集托管运行编排创建服务。"""

from __future__ import annotations

import json
from collections.abc import Callable, Mapping
from typing import Any

from gw.agent_runtime.errors import DomainError
from gw.agent_runtime.models import (
    CreateRunRequest,
    ErrorCode,
    Identifier,
    Mode,
    NonEmptyText,
)
from gw.core.errors import CleanroomException


def _validate_prior_create_key(
    integration: Any,
    prior: Mapping[str, Any],
    *,
    auth: Any,
    project_id: str,
    user_goal: str,
    provider_id: str | None,
    model: str | None,
    selected_mode: Mode,
    config_snapshot_id: str,
    idempotency_key: str,
    request_id: str,
    decode_model_ref: Callable[[Identifier], tuple[str, str]],
) -> tuple[CreateRunRequest, str]:
    request_model = CreateRunRequest.model_validate_json(prior["request_json"])
    profile_id = request_model.config_snapshot_id.root
    profile = integration._load_profile(profile_id)
    if profile is None:
        raise CleanroomException(
            503,
            "AGENT_NOT_INTEGRATED",
            "已受理任务的配置快照不可恢复，未重复排队",
        )
    try:
        selected_provider, selected_model = decode_model_ref(profile.model_ref)
    except (ValueError, TypeError, json.JSONDecodeError):
        raise CleanroomException(
            503,
            "AGENT_NOT_INTEGRATED",
            "已受理任务的配置快照不可恢复，未重复排队",
        ) from None
    if (
        request_model.project_id.root != project_id
        or request_model.user_goal.root != user_goal
        or request_model.mode is not selected_mode
        or request_model.config_snapshot_id.root != config_snapshot_id
        or request_model.idempotency_key.root != idempotency_key
        or request_model.input_artifact_refs
        or profile.mode is not selected_mode
        or (provider_id is not None and provider_id != selected_provider)
        or (model is not None and model != selected_model)
    ):
        raise DomainError(
            ErrorCode.IDEMPOTENCY_CONFLICT,
            "创建幂等键已用于不同请求",
            request_id=request_id,
        )
    request_fingerprint = integration._create_request_fingerprint(
        project_id=request_model.project_id.root,
        user_goal=request_model.user_goal.root,
        provider_id=selected_provider,
        model=selected_model,
        mode=request_model.mode,
        config_snapshot_id=profile_id,
        input_artifact_refs=[],
        auth=auth,
    )
    legacy_fingerprint = integration._legacy_create_request_fingerprint(
        project_id=request_model.project_id.root,
        user_goal=request_model.user_goal.root,
        provider_id=selected_provider,
        model=selected_model,
        mode=request_model.mode,
        auth=auth,
    )
    if prior["request_fingerprint"] not in {request_fingerprint, legacy_fingerprint}:
        raise DomainError(
            ErrorCode.IDEMPOTENCY_CONFLICT,
            "创建幂等键已用于不同请求",
            request_id=request_id,
        )
    return request_model, profile_id


def _prepare_and_reserve_new_create_key(
    integration: Any,
    *,
    auth: Any,
    key: tuple[str, str, str, str],
    project_id: str,
    user_goal: str,
    provider_id: str | None,
    model: str | None,
    selected_mode: Mode,
    config_snapshot_id: str,
    input_artifact_refs: list[str],
    idempotency_key: str,
    request_id: str,
) -> tuple[CreateRunRequest, str]:
    summary = integration.config_summary()
    if not summary["ready"]:
        raise CleanroomException(
            503, "AGENT_NOT_INTEGRATED", "没有可用的服务端模型配置，任务未排队"
        )
    selected_profile = next(
        (
            item
            for item in summary["profiles"]
            if item["config_snapshot_id"] == config_snapshot_id
        ),
        None,
    )
    if selected_profile is None:
        raise CleanroomException(
            400, "AGENT_CONFIG_PROFILE_UNAVAILABLE", "配置快照未知或已过期，任务未排队"
        )
    profile = integration.persist_current_profile(config_snapshot_id, summary=summary)
    if profile is None:
        raise CleanroomException(
            400, "AGENT_CONFIG_PROFILE_UNAVAILABLE", "配置快照未知或已过期，任务未排队"
        )
    selected_provider = selected_profile["provider_id"]
    selected_model = selected_profile["model"]
    if (
        selected_profile["mode"] != selected_mode.value
        or (provider_id is not None and provider_id != selected_provider)
        or (model is not None and model != selected_model)
    ):
        raise CleanroomException(
            400,
            "AGENT_CONFIG_PROFILE_MISMATCH",
            "所选配置快照与 provider、model 或 mode 不一致",
        )
    request_fingerprint = integration._create_request_fingerprint(
        project_id=project_id,
        user_goal=user_goal,
        provider_id=selected_provider,
        model=selected_model,
        mode=selected_mode,
        config_snapshot_id=config_snapshot_id,
        input_artifact_refs=input_artifact_refs,
        auth=auth,
    )
    request_model = CreateRunRequest(
        contract_version="1",
        request_id=Identifier(request_id),
        project_id=Identifier(project_id),
        user_goal=NonEmptyText(user_goal),
        input_artifact_refs=input_artifact_refs,
        mode=selected_mode,
        idempotency_key=Identifier(idempotency_key),
        config_snapshot_id=Identifier(config_snapshot_id),
    )
    return _persist_create_key_row(
        integration,
        key=key,
        request_fingerprint=request_fingerprint,
        request_model=request_model,
        request_id=request_id,
    )


def _persist_create_key_row(
    integration: Any,
    *,
    key: tuple[str, str, str, str],
    request_fingerprint: str,
    request_model: CreateRunRequest,
    request_id: str,
) -> tuple[CreateRunRequest, str]:
    db = integration.database.transaction()
    try:
        reserved_job_id = integration._next_agent_job_id(db)
        db.execute(
            "INSERT INTO host_agent_create_keys(project_id,actor_id,identity_domain,idempotency_key,request_fingerprint,request_json,run_id,job_id) "
            "VALUES(?,?,?,?,?,?,NULL,?) ON CONFLICT DO NOTHING",
            (*key, request_fingerprint, request_model.model_dump_json(), reserved_job_id),
        )
        current = db.execute(
            "SELECT request_fingerprint,request_json,job_id FROM host_agent_create_keys "
            "WHERE project_id=? AND actor_id=? AND identity_domain=? AND idempotency_key=?",
            key,
        ).fetchone()
        integration.database.close_commit(db)
    except Exception:
        integration.database.close_rollback(db)
        raise
    if current is None or not isinstance(current["job_id"], str):
        raise CleanroomException(
            503, "AGENT_JOB_MAPPING_UNAVAILABLE", "任务稳定标识映射不可用"
        )
    if current["request_fingerprint"] != request_fingerprint:
        raise DomainError(
            ErrorCode.IDEMPOTENCY_CONFLICT,
            "创建幂等键已用于不同请求",
            request_id=request_id,
        )
    resolved_model = CreateRunRequest.model_validate_json(current["request_json"])
    profile_id = resolved_model.config_snapshot_id.root
    if integration._load_profile(profile_id) is None:
        raise CleanroomException(
            503, "AGENT_NOT_INTEGRATED", "服务端配置快照不可恢复，任务未排队"
        )
    return resolved_model, profile_id


def _bind_created_run_to_key(
    integration: Any, key: tuple[str, str, str, str], run_id: str
) -> None:
    db = integration.database.transaction()
    try:
        db.execute(
            "UPDATE host_agent_create_keys SET run_id=? WHERE project_id=? AND actor_id=? "
            "AND identity_domain=? AND idempotency_key=? AND (run_id IS NULL OR run_id=?)",
            (run_id, *key, run_id),
        )
        current = db.execute(
            "SELECT run_id,job_id FROM host_agent_create_keys WHERE project_id=? AND actor_id=? "
            "AND identity_domain=? AND idempotency_key=?",
            key,
        ).fetchone()
        if current is None or current["run_id"] != run_id or not current["job_id"]:
            raise CleanroomException(
                503, "AGENT_JOB_MAPPING_UNAVAILABLE", "任务稳定标识映射不可用"
            )
        integration.database.close_commit(db)
    except Exception:
        integration.database.close_rollback(db)
        raise


async def create_run_locked(
    integration: Any,
    auth: Any,
    fingerprint: str,
    *,
    project_id: str,
    user_goal: str,
    provider_id: str | None,
    model: str | None,
    mode: str,
    config_snapshot_id: str,
    input_artifact_refs: list[str],
    idempotency_key: str,
    request_id: str,
    decode_model_ref: Callable[[Identifier], tuple[str, str]],
) -> Any:
    """在运行锁内执行幂等校验、写窗口检查、运行创建与绑定落盘。"""
    integration._verify_auth_for_project(auth, fingerprint, project_id)
    if input_artifact_refs:
        raise CleanroomException(
            400,
            "AGENT_INPUT_ARTIFACT_REFS_UNSUPPORTED",
            "输入产物引用尚未接入同项目权限校验与消费链路；请传空列表",
        )
    try:
        selected_mode = Mode(mode)
    except ValueError:
        raise CleanroomException(400, "INVALID_REQUEST", "任务模式不合法") from None

    key = (project_id, auth.subject, auth.identity_domain, idempotency_key)
    with integration.database.connect() as db:
        prior = db.execute(
            "SELECT request_fingerprint,request_json,run_id FROM host_agent_create_keys "
            "WHERE project_id=? AND actor_id=? AND identity_domain=? AND idempotency_key=?",
            key,
        ).fetchone()
    common_kwargs = {
        "auth": auth,
        "project_id": project_id,
        "user_goal": user_goal,
        "provider_id": provider_id,
        "model": model,
        "selected_mode": selected_mode,
        "config_snapshot_id": config_snapshot_id,
        "idempotency_key": idempotency_key,
        "request_id": request_id,
    }
    if prior is not None:
        request_model, profile_id = _validate_prior_create_key(
            integration, prior, decode_model_ref=decode_model_ref, **common_kwargs
        )
    else:
        request_model, profile_id = _prepare_and_reserve_new_create_key(
            integration, key=key, input_artifact_refs=input_artifact_refs, **common_kwargs
        )

    # 数据位置切换窗口内禁止创建新的 Agent 运行。
    from gw.core.write_window import guard_write

    guard_write()
    run = await integration.service.create_run(request_model)
    integration._write_binding(
        run_id=run.run_id.root,
        project_id=project_id,
        auth=auth,
        fingerprint=fingerprint,
        profile_id=profile_id,
    )
    _bind_created_run_to_key(integration, key, run.run_id.root)
    return run


def _select_episode_profile(
    summary: Mapping[str, Any],
    *,
    runtime_mode: Mode,
    provider_id: str | None,
    model: str | None,
) -> Mapping[str, Any]:
    if not summary.get("ready"):
        raise CleanroomException(
            503, "AGENT_NOT_INTEGRATED", "没有可用的服务端模型配置，剧集托管未排队"
        )
    profiles = summary.get("profiles") or []
    selected = next(
        (
            item
            for item in profiles
            if item.get("mode") == runtime_mode.value
            and (provider_id is None or item.get("provider_id") == provider_id)
            and (model is None or item.get("model") == model)
        ),
        None,
    )
    if selected is None:
        selected = next(
            (item for item in profiles if item.get("mode") == runtime_mode.value),
            profiles[0] if profiles else None,
        )
    if selected is None:
        raise CleanroomException(
            503, "AGENT_NOT_INTEGRATED", "没有匹配模式的 Agent 配置快照"
        )
    return selected


async def create_episode_run(
    integration: Any,
    auth: Any,
    fingerprint: str,
    *,
    project_id: str,
    pipeline_id: str,
    mode: str,
    action: str,
    stage_range: list[str],
    stop_gates: list[str],
    orchestration_epoch: int,
    stage_snapshots: Mapping[str, Any],
    user_goal: str,
    max_model_calls: int | None = None,
    provider_id: str | None = None,
    model: str | None = None,
    idempotency_key: str | None = None,
    request_id: str | None = None,
) -> dict[str, Any]:
    """将剧集生成/送审/按意见修改收敛经 agent_runtime 创建并持久化至 runtime.sqlite3。"""
    runtime_mode = Mode.automatic if mode == "cross_stage_auto" else Mode.approval
    selected = _select_episode_profile(
        integration.config_summary(),
        runtime_mode=runtime_mode,
        provider_id=provider_id,
        model=model,
    )
    resolved_mode = str(selected.get("mode") or runtime_mode.value)
    resolved_idem = (
        str(idempotency_key).strip()
        if idempotency_key and str(idempotency_key).strip()
        else f"ep:{pipeline_id}:e{orchestration_epoch}:{action}"
    )
    resolved_req_id = (
        str(request_id).strip()
        if request_id and str(request_id).strip()
        else f"req:ep:{pipeline_id}:e{orchestration_epoch}"
    )
    async with integration.run_lock:
        run = await integration._create_run_locked(
            auth,
            fingerprint,
            project_id=project_id,
            user_goal=user_goal or f"剧集 {pipeline_id} {action} ({','.join(stage_range)})",
            provider_id=selected.get("provider_id"),
            model=selected.get("model"),
            mode=resolved_mode,
            config_snapshot_id=str(selected["config_snapshot_id"]),
            input_artifact_refs=[],
            idempotency_key=resolved_idem,
            request_id=resolved_req_id,
        )
        job_id = integration.job_id_for_run(run.run_id.root)
        integration._upsert_episode_orchestration_binding(
            run_id=run.run_id.root,
            pipeline_id=pipeline_id,
            project_id=project_id,
            mode=mode,
            action=action,
            stage_range=stage_range,
            stop_gates=stop_gates,
            max_model_calls=max_model_calls,
            orchestration_epoch=orchestration_epoch,
            stage_snapshots=stage_snapshots,
        )
    return {
        "run_id": run.run_id.root,
        "job_id": job_id,
        "run_status": run.status.value,
        "run_version": run.version.root,
    }
