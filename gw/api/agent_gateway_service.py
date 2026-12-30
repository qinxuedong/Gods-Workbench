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

"""Agent 宿主模型调用、未知成本预算预留与集成装配服务。"""

from __future__ import annotations

import asyncio
import contextlib
import json
from collections.abc import Callable, Mapping
from dataclasses import replace
from pathlib import Path
from typing import Any

from gw.agent_episode.gates import GateKind, GateState, GateStore
from gw.agent_episode.scoring import SCORING_RULE_VERSION, STAGE_WEIGHTS
from gw.agent_runtime.adapters.artifacts import SQLiteArtifactRepository
from gw.agent_runtime.adapters.pipeline_tools import (
    PipelineToolServices,
    register_pipeline_tools,
)
from gw.agent_runtime.application import RuntimeAgentUseCase
from gw.agent_runtime.errors import DomainError
from gw.agent_runtime.models import (
    BudgetDecision,
    BudgetReservationRequest,
    BudgetState,
    DispatchState,
    ErrorCode,
    FinishReason,
    Identifier,
    ModelInvocationRequest,
    ModelInvocationResult,
    Usage,
    UsageUnavailableReason,
)
from gw.agent_runtime.policy import (
    CapabilityRegistry,
    RoleRegistration,
    RuntimePolicy,
)
from gw.agent_runtime.repository import SQLiteRunRepository, utc_now
from gw.agent_runtime.storage.checkpoints import SQLiteCheckpointBackend
from gw.agent_runtime.storage.sqlite import SQLiteDatabase
from gw.core.errors import CleanroomException

_PREFLIGHT_ERROR_CODES = frozenset(
    {
        "CHAT_NOT_INTEGRATED",
        "CHAT_PROVIDER_NOT_CONFIGURED",
        "CHAT_MODEL_NOT_CONFIGURED",
        "CHAT_PROVIDER_SELECTION_REQUIRED",
        "INVALID_REQUEST",
    }
)


def _parse_invocation_response(response: Mapping[str, Any]) -> ModelInvocationResult:
    raw_usage = response.get("agent_usage")
    usage = (
        Usage.model_validate(raw_usage) if isinstance(raw_usage, Mapping) else None
    )
    unavailable = response.get("agent_usage_unavailable_reason")
    usage_reason = (
        UsageUnavailableReason(unavailable)
        if isinstance(unavailable, str) and unavailable
        else None
    )
    raw_upstream_id = response.get("agent_upstream_request_id")
    upstream_id = None
    if (
        isinstance(raw_upstream_id, str)
        and raw_upstream_id.strip()
        and len(raw_upstream_id) <= 256
        and not any(c.isspace() for c in raw_upstream_id)
    ):
        upstream_id = Identifier(raw_upstream_id)
    finish = str(response.get("agent_finish_reason") or "unknown")
    try:
        finish_reason = FinishReason(finish)
    except ValueError:
        finish_reason = FinishReason.unknown
    return ModelInvocationResult(
        content=response.get("reply")
        if isinstance(response.get("reply"), str)
        else None,
        tool_calls=[],
        finish_reason=finish_reason,
        upstream_request_id=upstream_id,
        usage=usage,
        usage_unavailable_reason=usage_reason,
    )


async def invoke_host_chat_model(
    request: ModelInvocationRequest,
    *,
    decode_model_ref: Callable[[Identifier], tuple[str, str]],
    chat_runtime_mod: Any,
) -> ModelInvocationResult:
    """将 Agent 模型调用请求路由到宿主聊天运行时并转换结果与错误语义。"""
    try:
        provider_id, model = decode_model_ref(request.model_ref)
    except (ValueError, TypeError, json.JSONDecodeError) as exc:
        raise DomainError(
            code=ErrorCode.VALIDATION_FAILED,
            message="The captured host model reference is invalid.",
            request_id=request.invocation_id.root,
        ) from exc

    messages = [
        {
            "role": message.role.value,
            "content": message.content,
            **({"name": message.name.root} if message.name is not None else {}),
        }
        for message in request.messages
    ]
    try:
        response = await asyncio.to_thread(
            chat_runtime_mod.complete_messages,
            {"provider_id": provider_id, "model": model},
            messages,
            timeout_seconds=request.limits.timeout_seconds,
            max_output_tokens=request.limits.max_output_tokens,
            output_schema=request.output_schema,
            endpoint="/api/agent/model-invocation",
            include_agent_usage=True,
        )
    except CleanroomException as exc:
        if exc.code in _PREFLIGHT_ERROR_CODES:
            raise DomainError(
                ErrorCode.UPSTREAM_UNAVAILABLE,
                "The captured host model is no longer dispatchable; no upstream call was sent.",
                request_id=request.invocation_id.root,
                retryable=True,
                dispatch_state=DispatchState.not_sent,
            ) from None
        raise DomainError(
            ErrorCode.OUTCOME_UNKNOWN,
            "The host provider outcome could not be confirmed; automatic resend is forbidden.",
            request_id=request.invocation_id.root,
            dispatch_state=DispatchState.unknown,
        ) from None
    return _parse_invocation_response(response)


def _resolve_effective_run_limit(
    budget: Any,
    run_id: str | None,
) -> int | None:
    limit = budget.current_model_call_limit()
    if run_id is not None:
        with contextlib.suppress(Exception):  # 编排表未建或读取失败时沿用默认预算上限
            with budget.database.connect() as ep_db:
                ep_row = ep_db.execute(
                    "SELECT max_model_calls FROM host_episode_orchestrations WHERE run_id=?",
                    (run_id,),
                ).fetchone()
            if ep_row is not None and ep_row["max_model_calls"] is not None:
                ep_limit = int(ep_row["max_model_calls"])
                limit = ep_limit if limit is None else min(limit, ep_limit)
    return limit


def _commit_budget_reservation(
    budget: Any,
    request: BudgetReservationRequest,
    *,
    run_id: str,
    embedded_run_id: str | None,
    limit: int,
) -> BudgetDecision:
    db = budget.database.transaction()
    try:
        ledger_operation_id = budget._ledger_operation_id(
            db,
            request.operation_id.root,
            run_id,
            embedded_run_id=embedded_run_id,
        )
        existing = db.execute(
            "SELECT run_id,state FROM host_agent_budget_ledger WHERE operation_id=?",
            (ledger_operation_id,),
        ).fetchone()
        if existing is not None and existing["run_id"] not in (None, run_id):
            budget.database.close_rollback(db)
            return budget._decision(
                BudgetState.denied,
                "The model operation is already bound to another run.",
            )

        active_count = int(
            db.execute(
                "SELECT COUNT(*) FROM host_agent_budget_ledger "
                "WHERE state IN ('reserved_unknown','unknown') AND (run_id=? OR run_id IS NULL)",
                (run_id,),
            ).fetchone()[0]
        )
        is_active = (
            existing is not None and existing["state"] in budget._ACTIVE_STATES
        )
        if active_count > limit or (active_count >= limit and not is_active):
            budget.database.close_rollback(db)
            return budget._decision(
                BudgetState.denied,
                "The server-side per-run model call limit has been reached; monetary cost remains unknown.",
            )

        now = utc_now().isoformat()
        db.execute(
            "INSERT INTO host_agent_budget_ledger(operation_id, run_id, state, reason, updated_at) "
            "VALUES(?, ?, 'reserved_unknown', ?, ?) "
            "ON CONFLICT(operation_id) DO UPDATE SET run_id=excluded.run_id, state='reserved_unknown', reason=excluded.reason, updated_at=excluded.updated_at",
            (ledger_operation_id, run_id, request.unknown_reason.root, now),
        )
        budget.database.close_commit(db)
    except Exception:
        budget.database.close_rollback(db)
        raise
    return budget._decision(
        BudgetState.allowed,
        "Provider pricing is not configured; the monetary amount is unknown.",
    )


async def reserve_unknown_cost_budget(
    budget: Any, request: BudgetReservationRequest
) -> BudgetDecision:
    """在服务端单次运行调用次数上限内原子预留未知成本预算。"""
    if request.upper_bound_amount is not None or not request.unknown_reason:
        raise DomainError(
            ErrorCode.VALIDATION_FAILED,
            "Host pricing is unavailable; only an explicit unknown-cost reservation is allowed.",
            request_id=request.operation_id.root,
        )
    embedded_run_id = budget._run_id_for_operation(request.operation_id.root)
    active_run_id = budget._active_run_id.get()
    if (
        embedded_run_id is not None
        and active_run_id is not None
        and embedded_run_id != active_run_id
    ):
        return budget._decision(
            BudgetState.denied,
            "The model operation run identity does not match its dispatch context.",
        )
    run_id = embedded_run_id or active_run_id
    limit = _resolve_effective_run_limit(budget, run_id)
    if limit is None or run_id is None:
        return budget._decision(
            BudgetState.denied,
            "A valid server-side per-run model call limit and run identity are required.",
        )
    return _commit_budget_reservation(
        budget,
        request,
        run_id=run_id,
        embedded_run_id=embedded_run_id,
        limit=limit,
    )


def _build_capability_registry(
    bridge: Any,
    resolved_gate_store: GateStore,
    pipeline_services: PipelineToolServices | None,
    unavailable_stage_cls: type[Any],
) -> CapabilityRegistry:
    async def capability_authorizer(_actor_id: Identifier, _permissions: Any) -> bool:
        return True

    registry = CapabilityRegistry(authorizer=capability_authorizer)
    registry.register_role(
        RoleRegistration(name="writer", handler=bridge.write, stage_writer=True)
    )
    registry.register_role(RoleRegistration(name="reviewer", handler=bridge.review))
    registry.register_role(
        RoleRegistration(
            name="orchestrator", handler=bridge.orchestrate, proposal_safe=True
        )
    )
    services = (
        pipeline_services
        if pipeline_services is not None
        else PipelineToolServices(
            stage_candidate=unavailable_stage_cls(),
            gate_store=resolved_gate_store,
        )
    )
    if services.gate_store is None:
        services = replace(services, gate_store=resolved_gate_store)

    def pipeline_gate_lookup(
        run_id: str, *, stage_attempt_id: Identifier | None = None
    ) -> GateState | None:
        try:
            run_identifier = Identifier(run_id)
        except Exception:
            return None
        record = resolved_gate_store.resolve_active(
            run_identifier,
            GateKind.master_output,
            stage_attempt_id=stage_attempt_id,
        )
        return record.state if record is not None else None

    register_pipeline_tools(
        registry, services=services, gate_lookup=pipeline_gate_lookup
    )
    return registry


def _build_runtime_service(
    host_mod: Any,
    *,
    runtime_db: SQLiteDatabase,
    bridge: Any,
    registry: CapabilityRegistry,
    resolved_gate_store: GateStore,
    integration_ref: dict[str, Any],
    artifact_writeback: Callable[[Mapping[str, Any]], Any] | None,
    artifact_writeback_target_root_id: str | None,
) -> Any:
    repo = SQLiteRunRepository(runtime_db)
    artifacts = SQLiteArtifactRepository(runtime_db)
    checkpoints = SQLiteCheckpointBackend(runtime_db)

    async def execution_authorizer(
        project_id: Identifier, actor_id: Identifier, run_id: Identifier | None = None
    ) -> bool:
        integration = integration_ref.get("value")
        return bool(
            integration
            and await integration.authorize_background(project_id, actor_id, run_id)
        )

    policy = RuntimePolicy(
        default_stage_score_weights={
            stage.value: weights for stage, weights in STAGE_WEIGHTS.items()
        },
        registered_rule_version=Identifier(SCORING_RULE_VERSION),
    )

    def _resolve_budget_limit() -> int | None:
        return host_mod.resolve_effective_model_call_limit().value

    budget = host_mod.UnknownCostBudget(runtime_db, limit_resolver=_resolve_budget_limit)
    dispatcher = host_mod._HostSafeInvocationDispatcher(repo, bridge, budget)
    writeback_port = (
        artifact_writeback
        if artifact_writeback is not None
        else host_mod._build_host_artifact_writeback(artifact_writeback_target_root_id)
    )
    from gw.agent_episode.exports import EpisodeArtifactExporter
    from gw.agent_runtime.service import AgentRuntimeService

    return AgentRuntimeService(
        repo,
        artifacts,
        registry,
        policy=policy,
        checkpoints=checkpoints,
        invocation_dispatcher=dispatcher,
        artifact_exporter=EpisodeArtifactExporter(),
        gate_store=resolved_gate_store,
        orchestrator_role="orchestrator",
        execution_authorizer=execution_authorizer,
        artifact_writeback=writeback_port,
        budget_port=budget,
    )


def build_integration_instance(
    host_mod: Any,
    *,
    gateway: Any | None = None,
    database: SQLiteDatabase | None = None,
    runtime_paths: Any | None = None,
    projects: Any | None = None,
    model_resolver: Callable[[str | None, str | None], Mapping[str, str]] | None = None,
    configuration_provider: Callable[[], Mapping[str, Any]] | None = None,
    pipeline_services: PipelineToolServices | None = None,
    artifact_writeback: Callable[[Mapping[str, Any]], Any] | None = None,
    artifact_writeback_target_root_id: str | None = None,
    gate_store: GateStore | None = None,
    start_worker: bool = True,
) -> Any:
    """装配同进程 AgentIntegration，保留测试桩与宿主运行时注入点。"""
    paths = runtime_paths or host_mod.resolve_runtime_paths()
    runtime_db = database or SQLiteDatabase(
        Path("agent/runtime.sqlite3"), trusted_root=paths.data_root
    )
    repo = SQLiteRunRepository(runtime_db)
    artifacts = SQLiteArtifactRepository(runtime_db)
    model_gateway = gateway or host_mod.HostChatModelGateway()
    bridge = host_mod.EpisodeRuntimeBridge(artifacts, repo, model_gateway)
    resolved_gate_store = gate_store or GateStore(runtime_db)
    registry = _build_capability_registry(
        bridge,
        resolved_gate_store,
        pipeline_services,
        host_mod._UnavailableStageCandidateService,
    )
    project_service = (
        projects or host_mod.projects_service_module.default_projects_service
    )
    integration_ref: dict[str, Any] = {}
    service = _build_runtime_service(
        host_mod,
        runtime_db=runtime_db,
        bridge=bridge,
        registry=registry,
        resolved_gate_store=resolved_gate_store,
        integration_ref=integration_ref,
        artifact_writeback=artifact_writeback,
        artifact_writeback_target_root_id=artifact_writeback_target_root_id,
    )
    identity = host_mod.HostIdentityProjectAdapter(project_service)
    use_case = RuntimeAgentUseCase(service, identity, service.config_profiles)
    integration = host_mod.AgentIntegration(
        database=runtime_db,
        service=service,
        use_case=use_case,
        projects=project_service,
        gateway=model_gateway,
        model_resolver=model_resolver or host_mod.chat_runtime.resolve_agent_model,
        configuration_provider=configuration_provider
        or host_mod.chat_runtime.public_configuration,
        model_call_limit_resolver=host_mod.resolve_effective_model_call_limit,
        start_worker=start_worker,
    )
    integration.bridge = bridge
    integration_ref["value"] = integration
    return integration
