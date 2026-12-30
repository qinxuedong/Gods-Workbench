"""Agent 阶段门禁申请、查询与裁决提交。"""


from __future__ import annotations

import sqlite3
import uuid
from collections.abc import Mapping
from typing import Any

from gw.agent_runtime.errors import DomainError
from gw.agent_runtime.events import make_event
from gw.agent_runtime.gates import (
    GateKind,
    GateRecord,
    GateState,
    is_transition_allowed,
)
from gw.agent_runtime.models import (
    AgentRun,
    AttemptKind,
    AttemptStatus,
    BudgetDecision,
    ErrorCode,
    Identifier,
    RunStatus,
    StageAttempt,
    StageId,
    ToolCostState,
    ToolRiskLevel,
)
from gw.agent_runtime.repository import (
    _fingerprint,
)
from gw.agent_runtime.runtime_helpers import (
    _KEEP,
    _PROPOSAL_ABSOLUTE_PATH,
    _PROPOSAL_CREDENTIAL_VALUE,
    MUTATION_ALLOWED_STATES,
    TOOL_TO_GATE_KIND,
    GateDecisionRequest,
    GateDecisionResult,
    GateDecisionSignal,
    ProposedAction,
)
from gw.agent_runtime.storage.sqlite import SQLiteDatabase


class GateManagerMixin:
    def _request_gate(
        self,
        *,
        actor_id: Identifier,
        run_id: Identifier,
        kind: GateKind,
        stage_attempt_id: Identifier | None = None,
        allow_legacy_fallback: bool = True,
    ) -> GateRecord:
        """按当前阶段尝试作用域复用/新建门禁；历史终态记录不授权新尝试。"""
        if self.gate_store is None:
            raise DomainError(
                ErrorCode.CAPABILITY_UNSUPPORTED,
                "The durable gate ledger is unavailable.",
                request_id=actor_id.root,
            )
        record = self.gate_store.resolve_active(
            run_id,
            kind,
            stage_attempt_id=stage_attempt_id,
            allow_legacy_fallback=allow_legacy_fallback,
        )
        if record is None:
            # 一轮重做/退回的新尝试需要新的 pending 门禁；旧 approved/rolled_back
            # 终态记录保留作审计历史，不再授权任何后续尝试。
            reopened = None
            if stage_attempt_id is not None and allow_legacy_fallback:
                candidates = [
                    item
                    for item in self.gate_store.list_for_run(run_id)
                    if item.kind is kind
                    and item.state is GateState.changes_requested
                ]
                if len(candidates) == 1:
                    reopened = candidates[0]
            if reopened is not None:
                return self.gate_store.transition(
                    gate_id=reopened.gate_id,
                    target=GateState.pending,
                    actor_id=actor_id,
                    reason="A new tool proposal reopened the gate after requested changes.",
                    expected_version=reopened.version.root,
                    request_id=actor_id.root,
                    stage_attempt_id=stage_attempt_id,
                )
            return self.gate_store.create(
                gate_id=Identifier(f"gate:{uuid.uuid4().hex}"),
                run_id=run_id,
                kind=kind,
                request_id=actor_id.root,
                stage_attempt_id=stage_attempt_id,
            )
        if record.state is GateState.changes_requested:
            # 仅门禁台账记录重开历史；并入 run.events 审计需 run 租约与版本推进，
            # 本票保持提案分发无运行副作用，留待后续统一审计收口。
            return self.gate_store.transition(
                gate_id=record.gate_id,
                target=GateState.pending,
                actor_id=actor_id,
                reason="A new tool proposal reopened the gate after requested changes.",
                expected_version=record.version.root,
                request_id=actor_id.root,
                stage_attempt_id=stage_attempt_id,
            )
        return record

    def list_gates(self, run_id: Identifier) -> tuple[GateRecord, ...]:
        """返回该运行全部门禁记录；台账不可用时 fail closed。"""
        if self.gate_store is None:
            raise DomainError(
                ErrorCode.CAPABILITY_UNSUPPORTED,
                "The durable gate ledger is unavailable.",
                request_id=run_id.root,
            )
        return self.gate_store.list_for_run(run_id)

    @staticmethod
    def _gate_decision_signal(state: GateState) -> GateDecisionSignal:
        return {
            GateState.pending: GateDecisionSignal.await_user_decision,
            GateState.approved: GateDecisionSignal.continue_execution,
            GateState.changes_requested: GateDecisionSignal.return_for_rework,
            GateState.rolled_back: GateDecisionSignal.stop_at_previous_stable_point,
        }[state]

    def _validate_gate_decision_request(self, request: GateDecisionRequest) -> GateState:
        request_id = request.request_id
        if self.gate_store is None:
            raise DomainError(
                ErrorCode.CAPABILITY_UNSUPPORTED,
                "The durable gate ledger is unavailable.",
                request_id=request_id,
            )
        try:
            target = GateState(request.target)
        except (TypeError, ValueError) as exc:
            raise DomainError(
                ErrorCode.VALIDATION_FAILED,
                "The requested gate decision is invalid.",
                request_id=request_id,
            ) from exc
        if (
            not isinstance(request.reason, str)
            or not request.reason.strip()
            or len(request.reason) > 512
            or _PROPOSAL_ABSOLUTE_PATH.search(request.reason)
            or _PROPOSAL_CREDENTIAL_VALUE.search(request.reason)
        ):
            raise DomainError(
                ErrorCode.VALIDATION_FAILED,
                "The gate decision reason contains invalid or sensitive data.",
                request_id=request_id,
            )
        database = getattr(self.repository, "database", None)
        if not isinstance(database, SQLiteDatabase) or self.gate_store.database is not database:
            raise DomainError(
                ErrorCode.CAPABILITY_UNSUPPORTED,
                "Durable gate decisions require the gate ledger and run repository "
                "to share one SQLite database.",
                request_id=request_id,
            )
        return target

    async def _build_gate_rework_transition(
        self,
        *,
        run: AgentRun,
        state: dict[str, Any],
        request: GateDecisionRequest,
    ) -> tuple[dict[str, Any], list[StageAttempt], RunStatus, StageId | None, Any, Identifier | None, str, str]:
        if run.current_stage is None:
            raise DomainError(
                ErrorCode.VALIDATION_FAILED,
                "The run has no active stage to return for rework.",
                request_id=request.request_id,
            )
        if not self.policy.allow_revision(state, run.current_stage):
            raise DomainError(
                ErrorCode.QUOTA_EXCEEDED,
                "The stage revision limit is exhausted; the gate was not changed.",
                request_id=request.request_id,
            )
        state = self.policy.add_revision(state, run.current_stage)
        all_attempts = await self.repository.get_attempts(request.run_id)
        attempts = [
            item.model_copy(update={"status": AttemptStatus.cancelled})
            for item in all_attempts
            if item.stage is run.current_stage
            and item.status in {AttemptStatus.queued, AttemptStatus.running}
        ]
        revision_attempt = self._queued_attempt(
            request.run_id,
            run.current_stage,
            all_attempts,
            state,
            kind=AttemptKind.revision,
            input_ids=self._input_version_ids(state),
        )
        attempts.append(revision_attempt)
        state["pending_attempt_id"] = revision_attempt.stage_attempt_id.root
        state.pop("pending_attempt_fingerprint", None)
        state.pop("pending_review", None)
        state["resume_status"] = RunStatus.running.value
        return (
            state,
            attempts,
            RunStatus.running,
            run.current_stage,
            None,
            revision_attempt.stage_attempt_id,
            "gate.decision.changes_requested",
            "Gate changes requested; a bounded revision attempt was queued for the current stage.",
        )

    async def _build_gate_signal_transition(
        self,
        *,
        run: AgentRun,
        state: dict[str, Any],
        signal: GateDecisionSignal,
        request: GateDecisionRequest,
    ) -> tuple[dict[str, Any], list[StageAttempt], RunStatus, StageId | None, Any, Identifier | None, str, str]:
        if signal is GateDecisionSignal.continue_execution:
            return (
                state, [], run.status, run.current_stage, _KEEP, None,
                "gate.decision.approved",
                "Gate approval recorded in the durable ledger; the run may continue.",
            )
        if signal is GateDecisionSignal.return_for_rework:
            return await self._build_gate_rework_transition(run=run, state=state, request=request)
        if signal is GateDecisionSignal.await_user_decision:
            return (
                state, [], run.status, run.current_stage, _KEEP, None,
                "gate.decision.reopened",
                "Gate reopened for a fresh user decision.",
            )
        if run.status in {RunStatus.queued, RunStatus.running, RunStatus.waiting_review}:
            state["resume_status"] = run.status.value
        elif not state.get("resume_status"):
            state["resume_status"] = RunStatus.running.value
        attempts = [
            item.model_copy(update={"status": AttemptStatus.cancelled})
            for item in await self.repository.get_attempts(request.run_id)
            if item.status in {AttemptStatus.queued, AttemptStatus.running}
        ]
        state.pop("pending_attempt_id", None)
        state.pop("pending_attempt_fingerprint", None)
        state.pop("pending_review", None)
        return (
            state, attempts, RunStatus.paused, run.current_stage,
            "Gate rolled back; the run stopped at the previous stable point.", None,
            "gate.decision.rolled_back",
            "Gate rolled back; the run stopped at the previous stable point without discarding approved versions.",
        )

    async def _load_gate_for_decision(
        self,
        *,
        actor_id: Identifier,
        request: GateDecisionRequest,
        target: GateState,
        fingerprint: str,
    ) -> tuple[AgentRun | None, GateDecisionResult | None]:
        if self.gate_store is None:
            raise RuntimeError("Gate store is not configured.")
        request_id = request.request_id
        run = await self.repository.read_run_by_id(request.run_id)
        if run is None or not await self._execution_is_authorized(
            run.project_id, actor_id, request.run_id
        ):
            raise DomainError(
                ErrorCode.NOT_AUTHORIZED,
                "The actor is not authorized to decide this run gate.",
                request_id=request_id,
            )
        replay = await self.repository.read_idempotent_result(
            request.run_id, request.idempotency_key, fingerprint
        )
        if replay is not None:
            record = self.gate_store.get(request.gate_id)
            if record is None or record.run_id != request.run_id:
                raise DomainError(
                    ErrorCode.VALIDATION_FAILED,
                    "The gate does not belong to this run.",
                    request_id=request_id,
                )
            return None, GateDecisionResult(record=record, signal=self._gate_decision_signal(target))
        if run.status not in MUTATION_ALLOWED_STATES["gate_decision"]:
            raise DomainError(
                ErrorCode.REVISION_CONFLICT,
                "This run cannot decide a gate from its current state.",
                request_id=request_id,
            )
        record = self.gate_store.get(request.gate_id)
        if record is None or record.run_id != request.run_id:
            raise DomainError(
                ErrorCode.VALIDATION_FAILED,
                "The gate does not belong to this run.",
                request_id=request_id,
            )
        if record.version.root != request.expected_version:
            raise DomainError(
                ErrorCode.REVISION_CONFLICT,
                "The gate version changed; reload state before deciding again.",
                request_id=request_id,
            )
        if not is_transition_allowed(record.state, target):
            raise DomainError(
                ErrorCode.VALIDATION_FAILED,
                f"Gate transition {record.state.value} -> {target.value} is not allowed.",
                request_id=request_id,
            )
        return run, None

    async def _submit_gate_decision(
        self,
        *,
        actor_id: Identifier,
        request: GateDecisionRequest,
    ) -> GateDecisionResult:
        request_id = request.request_id
        target = self._validate_gate_decision_request(request)
        if self.gate_store is None:
            raise RuntimeError("Gate store is not configured.")
        fingerprint = _fingerprint(
            {
                "op": "gate-decision", "run_id": request.run_id.root,
                "gate_id": request.gate_id.root, "target": target.value,
                "reason": request.reason, "expected_version": request.expected_version,
                "actor_id": actor_id.root,
            }
        )
        lease = await self._claim(request.run_id)
        try:
            run, replay_result = await self._load_gate_for_decision(
                actor_id=actor_id, request=request, target=target, fingerprint=fingerprint
            )
            if replay_result is not None:
                return replay_result
            if run is None:
                raise RuntimeError("Loaded run is unexpectedly missing.")
            signal = self._gate_decision_signal(target)
            state = await self._state(request.run_id)
            pre_pending_attempt_raw = state.get("pending_attempt_id")
            decision_pending_attempt = (
                Identifier(pre_pending_attempt_raw)
                if isinstance(pre_pending_attempt_raw, str) and pre_pending_attempt_raw
                else None
            )
            pre_pending_review = state.get("pending_review")
            pre_artifact_raw = (
                pre_pending_review.get("artifact_version_id")
                if isinstance(pre_pending_review, Mapping)
                else None
            )
            decision_artifact_version = (
                Identifier(pre_artifact_raw)
                if isinstance(pre_artifact_raw, str) and pre_artifact_raw
                else None
            )
            (
                state, attempts, next_status, next_stage,
                paused_reason, stage_attempt_id, event_type, summary,
            ) = await self._build_gate_signal_transition(
                run=run, state=state, signal=signal, request=request
            )
            next_run = self._next_run(
                run, status=next_status, current_stage=next_stage, paused_reason=paused_reason
            )
            event = make_event(
                request.run_id, next_run.version.root, event_type, summary,
                stage=run.current_stage, stage_attempt_id=stage_attempt_id,
            )
            updated_records: list[GateRecord] = []

            def apply_gate_transition(connection: sqlite3.Connection) -> None:
                updated_records.append(
                    self.gate_store.transition_in_transaction(
                        connection, gate_id=request.gate_id, target=target,
                        actor_id=actor_id, reason=request.reason,
                        expected_version=request.expected_version, request_id=request_id,
                        stage_attempt_id=decision_pending_attempt,
                        artifact_version_id=decision_artifact_version,
                    )
                )

            await self.repository.commit_transition(
                request.run_id, run.version.root, next_run, [event], {},
                lease=lease, idempotency_key=request.idempotency_key,
                request_fingerprint=fingerprint, runtime_state=state,
                attempts=attempts, gate_transition=apply_gate_transition,
            )
            return GateDecisionResult(record=updated_records[0], signal=signal)
        finally:
            await self.repository.release_lease(lease)

    def _stage_capability_gate_state(
        self,
        run_id: Identifier,
        kind: GateKind | None,
        *,
        stage_attempt_id: Identifier | None = None,
        allow_legacy_fallback: bool = True,
    ) -> GateState | None:
        """读取当前尝试作用域的门禁状态；缺失、多条歧义或台账不可用按未批准处理。"""
        if self.gate_store is None or kind is None:
            return None
        record = self.gate_store.resolve_active(
            run_id,
            kind,
            stage_attempt_id=stage_attempt_id,
            allow_legacy_fallback=allow_legacy_fallback,
        )
        return record.state if record is not None else None

    async def _request_gated_tool_proposal(
        self,
        *,
        actor_id: Identifier,
        proposal: ProposedAction,
        run_id: Identifier | None,
    ) -> Any:
        if self.gate_store is None:
            raise DomainError(
                ErrorCode.CAPABILITY_UNSUPPORTED,
                "A durable gate ledger is required before a gated tool can be proposed.",
                request_id=actor_id.root,
            )
        if run_id is None:
            raise DomainError(
                ErrorCode.VALIDATION_FAILED,
                "A run id is required to request a gate for a gated tool.",
                request_id=actor_id.root,
            )
        resolved_kind = TOOL_TO_GATE_KIND.get(proposal.capability)
        if resolved_kind is None:
            raise DomainError(
                ErrorCode.VALIDATION_FAILED,
                "A metered or critical tool must map to a registered gate kind.",
                request_id=actor_id.root,
            )
        run = await self.repository.read_run_by_id(run_id)
        if run is None or not await self._execution_is_authorized(run.project_id, actor_id, run_id):
            raise DomainError(
                ErrorCode.NOT_AUTHORIZED,
                "The actor is not authorized for this run gate.",
                request_id=actor_id.root,
            )
        await self.registry.validate_tool_call(proposal.capability, actor_id, proposal.arguments)
        proposal_state = await self._state(run_id)
        pending_attempt_raw = proposal_state.get("pending_attempt_id")
        pending_attempt_id = (
            Identifier(pending_attempt_raw)
            if isinstance(pending_attempt_raw, str) and pending_attempt_raw
            else None
        )
        return self._request_gate(
            actor_id=actor_id,
            run_id=run_id,
            kind=resolved_kind,
            stage_attempt_id=pending_attempt_id,
            allow_legacy_fallback=int(proposal_state.get("rollback_count", 0)) == 0,
        )

    async def dispatch_proposal(
        self,
        actor_id: Identifier,
        proposal: ProposedAction,
        *,
        budget: BudgetDecision | None = None,
        run_id: Identifier | None = None,
    ) -> Any:
        """分发已注册提案；非免费或关键风险工具先持久化 Gate，不执行工具。"""
        if proposal.kind == "tool":
            registration = self.registry.get_tool(proposal.capability)
            requires_gate = (
                registration.cost_state is not ToolCostState.free
                or registration.risk_level is ToolRiskLevel.critical
            )
            if requires_gate:
                return await self._request_gated_tool_proposal(
                    actor_id=actor_id, proposal=proposal, run_id=run_id
                )
            return await self.registry.invoke_tool(
                proposal.capability, actor_id, proposal.arguments, budget=budget
            )
        if proposal.kind == "role":
            role = self.registry.get_role(proposal.capability)
            if not role.proposal_safe:
                raise DomainError(
                    ErrorCode.CAPABILITY_UNSUPPORTED,
                    "This role can run only through the fenced stage graph.",
                    request_id=actor_id.root,
                )
            if not await self.registry.authorizer(actor_id, role.required_permissions):
                raise DomainError(
                    ErrorCode.NOT_AUTHORIZED,
                    "The actor is not authorized for this role.",
                    request_id=actor_id.root,
                )
            return await role.handler(**dict(proposal.arguments))
        raise DomainError(
            ErrorCode.VALIDATION_FAILED,
            "The proposed action kind is not allowed.",
            request_id=actor_id.root,
        )
