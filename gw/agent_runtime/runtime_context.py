"""Agent 运行态上下文组装、配置解析与编排计划获取。"""


from __future__ import annotations

import hashlib
import inspect
import json
from collections.abc import Mapping, Sequence
from typing import Any

from gw.agent_runtime.errors import DomainError
from gw.agent_runtime.events import make_event
from gw.agent_runtime.models import (
    AgentRun,
    ArtifactLifecycle,
    ConfigSnapshot,
    ErrorCode,
    Identifier,
    LeaseGrant,
    ModelInvocationRequest,
    ModelInvocationResult,
    ReviewRecord,
    RunStatus,
    StageAttempt,
    StageId,
)
from gw.agent_runtime.policy import (
    OrchestrationProposal,
)
from gw.agent_runtime.repository import (
    _fingerprint,
)


from gw.agent_runtime.runtime_helpers import (
    _LeaseSession,
)

class RuntimeContextMixin:
    async def _execution_is_authorized(
        self,
        project_id: Identifier,
        actor_id: Identifier,
        run_id: Identifier,
    ) -> bool:
        authorizer = self.execution_authorizer
        if authorizer is None:
            return True
        if self._execution_authorizer_has_run_id:
            allowed = authorizer(project_id, actor_id, run_id)
        else:
            allowed = authorizer(project_id, actor_id)
        if inspect.isawaitable(allowed):
            allowed = await allowed
        return bool(allowed)

    @staticmethod
    def _active_config(state: Mapping[str, Any]) -> ConfigSnapshot:
        raw = state.get("config_snapshot")
        if isinstance(raw, ConfigSnapshot):
            return raw
        if not isinstance(raw, Mapping):
            raise DomainError(
                ErrorCode.VALIDATION_FAILED,
                "The durable run is missing its captured configuration snapshot.",
                request_id="config",
            )
        return ConfigSnapshot.model_validate(raw)

    async def _validate_dispatch_state(
        self,
        *,
        run_id: Identifier,
        stage: StageId,
        attempt: StageAttempt | None,
        config: ConfigSnapshot,
        expected_inputs: Sequence[Identifier],
    ) -> None:
        run = await self.repository.read_run_by_id(run_id)
        if run is None or run.status is not RunStatus.running or run.current_stage is not stage:
            raise DomainError(
                ErrorCode.REVISION_CONFLICT,
                "The run was paused, cancelled, or moved before the next side effect.",
                request_id=run_id.root,
            )
        if run.config_snapshot_id.root != config.config_snapshot_id.root:
            raise DomainError(
                ErrorCode.REVISION_CONFLICT,
                "The captured configuration changed before the next side effect.",
                request_id=run_id.root,
            )
        current_state = await self._state(run_id)
        if (
            attempt is not None
            and current_state.get("pending_attempt_id") != attempt.stage_attempt_id.root
        ):
            raise DomainError(
                ErrorCode.REVISION_CONFLICT,
                "The stage attempt is no longer the active pending attempt.",
                request_id=attempt.stage_attempt_id.root,
            )
        active_refs = set(current_state.get("current_artifacts_by_stage", {}).values())
        active_refs.update(
            item.get("version_id")
            for item in current_state.get("initial_artifact_refs", [])
            if isinstance(item, Mapping) and isinstance(item.get("version_id"), str)
        )
        artifacts_by_version = {
            item.version_id.root: item for item in await self.artifacts.list_run_artifacts(run_id)
        }
        for version_id in expected_inputs:
            current = artifacts_by_version.get(version_id.root)
            if (
                current is None
                or current.lifecycle is not ArtifactLifecycle.valid
                or version_id.root not in active_refs
            ):
                raise DomainError(
                    ErrorCode.ARTIFACT_STALE,
                    "A source artifact changed before the next side effect.",
                    request_id=version_id.root,
                )

    async def _assert_dispatch_allowed(
        self,
        *,
        project_id: Identifier,
        run_id: Identifier,
        stage: StageId,
        attempt: StageAttempt | None,
        actor_id: Identifier,
        config: ConfigSnapshot,
        lease_session: _LeaseSession,
        expected_inputs: Sequence[Identifier],
        role_name: str,
    ) -> None:
        await lease_session.assert_valid()
        await self._validate_dispatch_state(
            run_id=run_id, stage=stage, attempt=attempt, config=config, expected_inputs=expected_inputs
        )
        if not await self._execution_is_authorized(project_id, actor_id, run_id):
            raise DomainError(
                ErrorCode.NOT_AUTHORIZED,
                "The trusted identity adapter revoked this run's execute permission.",
                request_id=actor_id.root,
            )
        registration = self.registry.get_role(role_name)
        if not await self.registry.authorizer(actor_id, registration.required_permissions):
            raise DomainError(
                ErrorCode.NOT_AUTHORIZED,
                "The current actor is no longer authorized for this role.",
                request_id=actor_id.root,
            )
        await lease_session.assert_valid()
        await self._validate_dispatch_state(
            run_id=run_id, stage=stage, attempt=attempt, config=config, expected_inputs=expected_inputs
        )
        if not await self._execution_is_authorized(project_id, actor_id, run_id):
            raise DomainError(
                ErrorCode.NOT_AUTHORIZED,
                "The trusted identity adapter revoked this run's execute permission at dispatch time.",
                request_id=actor_id.root,
            )

    async def _dispatch_bounded_model(
        self,
        *,
        run_id: Identifier,
        attempt: StageAttempt | None,
        plan_identity: Identifier | None,
        config: ConfigSnapshot,
        lease_session: _LeaseSession,
        assert_dispatch_allowed: Any,
        role_name: str,
        request: ModelInvocationRequest,
        format_repair: bool = False,
    ) -> ModelInvocationResult:
        if self.invocation_dispatcher is None:
            request_id = attempt.stage_attempt_id.root if attempt is not None else run_id.root
            raise DomainError(
                ErrorCode.CAPABILITY_UNSUPPORTED,
                "A durable invocation dispatcher is required for every model call.",
                request_id=request_id,
            )
        await assert_dispatch_allowed(role_name)
        limit_values = config.call_limits
        bounded_payload = request.model_dump(mode="json")
        bounded_payload["limits"] = {
            "timeout_seconds": limit_values.timeout_seconds,
            "max_output_tokens": limit_values.max_output_tokens,
        }
        bounded = ModelInvocationRequest.model_validate(bounded_payload)
        parameters = bounded.model_dump(mode="json", exclude={"invocation_id", "idempotency_key"})
        canonical = json.dumps(parameters, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
        fingerprint = hashlib.sha256(canonical.encode("utf-8")).hexdigest()
        attempt_identity = (
            plan_identity.root
            if plan_identity is not None
            else (attempt.stage_attempt_id.root if attempt is not None else f"planner:{fingerprint}")
        )
        base_material = f"{run_id.root}:{attempt_identity}:{role_name}"
        base_operation = Identifier(
            "operation:" + hashlib.sha256(base_material.encode("utf-8")).hexdigest()
        )
        stable_id = Identifier(
            "call:" + hashlib.sha256(f"{base_material}:{fingerprint}".encode()).hexdigest()
        )
        bounded_payload = bounded.model_dump(mode="json")
        bounded_payload.update({"invocation_id": stable_id.root, "idempotency_key": stable_id.root})
        bounded = ModelInvocationRequest.model_validate(bounded_payload)
        if format_repair:
            if limit_values.max_format_repairs < 1:
                raise DomainError(
                    ErrorCode.QUOTA_EXCEEDED,
                    "The captured configuration disables format repair.",
                    request_id=base_operation.root,
                )
            repair_id = Identifier(base_operation.root + ":format:1")
            await self.invocation_dispatcher.reserve_format_repair(
                run_id, base_operation, repair_id, lease=lease_session.lease
            )
        await assert_dispatch_allowed(role_name)
        return await self.invocation_dispatcher.invoke(
            run_id,
            bounded,
            lease=lease_session.lease,
            max_retries=limit_values.max_model_retries,
            before_send=lambda: self._guard_and_return_lease(
                assert_dispatch_allowed, role_name, lease_session
            ),
        )

    def _runtime_context(
        self,
        *,
        project_id: Identifier,
        run_id: Identifier,
        stage: StageId,
        attempt: StageAttempt | None,
        plan_identity: Identifier | None = None,
        expected_source_ids: Sequence[Identifier] | None = None,
        actor_id: Identifier,
        state: Mapping[str, Any],
        config: ConfigSnapshot,
        lease_session: _LeaseSession,
    ) -> dict[str, Any]:
        expected_inputs = (
            attempt.input_artifact_version_ids
            if attempt is not None
            else (
                list(expected_source_ids)
                if expected_source_ids is not None
                else self._input_version_ids(state)
            )
        )

        async def assert_dispatch_allowed(role_name: str) -> None:
            await self._assert_dispatch_allowed(
                project_id=project_id,
                run_id=run_id,
                stage=stage,
                attempt=attempt,
                actor_id=actor_id,
                config=config,
                lease_session=lease_session,
                expected_inputs=expected_inputs,
                role_name=role_name,
            )

        async def dispatch_model(
            role_name: str,
            request: ModelInvocationRequest,
            *,
            format_repair: bool = False,
        ) -> ModelInvocationResult:
            return await self._dispatch_bounded_model(
                run_id=run_id,
                attempt=attempt,
                plan_identity=plan_identity,
                config=config,
                lease_session=lease_session,
                assert_dispatch_allowed=assert_dispatch_allowed,
                role_name=role_name,
                request=request,
                format_repair=format_repair,
            )

        return {
            "lease": lease_session.lease,
            "call_limits": config.call_limits,
            "assert_dispatch_allowed": assert_dispatch_allowed,
            "dispatch_model": dispatch_model,
            "config_snapshot": config,
            "clarification_answers": dict(state.get("clarification_answers", {})),
        }

    @staticmethod
    async def _guard_and_return_lease(
        guard, role_name: str, lease_session: _LeaseSession
    ) -> LeaseGrant:
        await guard(role_name)
        return lease_session.lease

    async def _reserve_pending_plan(
        self,
        *,
        run: AgentRun,
        state: dict[str, Any],
        stage: StageId,
        attempt: StageAttempt | None,
        actor_id: Identifier,
        lease_session: _LeaseSession,
        writer_role: str,
        reviewer_role: str,
    ) -> tuple[AgentRun, dict[str, Any], Mapping[str, Any], Identifier]:
        plan_input = await self._planner_input(
            run, state, stage, attempt, actor_id, writer_role, reviewer_role
        )
        canonical = json.dumps(plan_input, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
        sequence = int(state.get("plan_sequence", 0)) + 1
        plan_identity = Identifier(
            "plan:" + hashlib.sha256(f"{run.run_id.root}:{sequence}:{canonical}".encode()).hexdigest()
        )
        state["plan_sequence"] = sequence
        state["pending_plan_id"] = plan_identity.root
        state["pending_plan_input"] = dict(plan_input)
        state["pending_plan_source_ids"] = list(plan_input.get("source_artifact_version_ids", []))
        run = self._next_run(run)
        event = make_event(
            run.run_id,
            run.version.root,
            "orchestration.plan.reserved",
            "A stable logical planner operation was persisted before dispatch.",
            stage=stage,
            stage_attempt_id=attempt.stage_attempt_id if attempt else None,
        )
        run = await self.repository.commit_transition(
            run.run_id,
            run.version.root - 1,
            run,
            [event],
            {},
            lease=lease_session.lease,
            idempotency_key=Identifier("plan-reserve:" + plan_identity.root),
            request_fingerprint=_fingerprint(
                {"op": "plan-reserve", "plan_id": plan_identity.root, "input": plan_input}
            ),
            runtime_state=state,
        )
        return run, await self._state(run.run_id), plan_input, plan_identity

    async def _commit_plan_proposal(
        self,
        *,
        run_id: Identifier,
        stage: StageId,
        attempt: StageAttempt | None,
        proposal: OrchestrationProposal,
        plan_identity: Identifier,
        lease_session: _LeaseSession,
    ) -> tuple[AgentRun, dict[str, Any], OrchestrationProposal, Identifier]:
        latest = await self.repository.read_run_by_id(run_id)
        if latest is None or latest.status is not RunStatus.running:
            raise DomainError(
                ErrorCode.REVISION_CONFLICT,
                "The run changed before its planner decision could be recorded.",
                request_id=plan_identity.root,
            )
        state = await self._state(run_id)
        state["pending_plan_proposal"] = self._proposal_payload(proposal)
        next_run = self._next_run(latest)
        event = make_event(
            run_id,
            next_run.version.root,
            "orchestration.proposal.recorded",
            "A durable planner result was recorded before policy execution.",
            stage=stage,
            stage_attempt_id=attempt.stage_attempt_id if attempt else None,
        )
        committed = await self.repository.commit_transition(
            run_id,
            latest.version.root,
            next_run,
            [event],
            {},
            lease=lease_session.lease,
            idempotency_key=Identifier("plan-result:" + plan_identity.root),
            request_fingerprint=_fingerprint(
                {
                    "op": "plan-result",
                    "plan_id": plan_identity.root,
                    "proposal": state["pending_plan_proposal"],
                }
            ),
            runtime_state=state,
        )
        return committed, await self._state(run_id), proposal, plan_identity

    async def _get_or_create_plan(
        self,
        *,
        project_id: Identifier,
        run: AgentRun,
        state: dict[str, Any],
        stage: StageId,
        attempt: StageAttempt | None,
        actor_id: Identifier,
        lease_session: _LeaseSession,
        writer_role: str,
        reviewer_role: str,
    ) -> tuple[AgentRun, dict[str, Any], OrchestrationProposal, Identifier]:
        if self.orchestrator_role is None:
            raise DomainError(
                ErrorCode.CAPABILITY_UNSUPPORTED,
                "No orchestration role is registered.",
                request_id=run.run_id.root,
            )
        proposal_payload = state.get("pending_plan_proposal")
        if isinstance(proposal_payload, Mapping):
            proposal = self._proposal_from_payload(proposal_payload, run.run_id)
            return run, state, proposal, Identifier(state["pending_plan_id"])
        plan_input = state.get("pending_plan_input")
        plan_identity_raw = state.get("pending_plan_id")
        if not isinstance(plan_input, Mapping) or not isinstance(plan_identity_raw, str):
            run, state, plan_input, plan_identity = await self._reserve_pending_plan(
                run=run, state=state, stage=stage, attempt=attempt, actor_id=actor_id,
                lease_session=lease_session, writer_role=writer_role, reviewer_role=reviewer_role,
            )
        else:
            plan_identity = Identifier(plan_identity_raw)
        if not isinstance(plan_input, Mapping):
            plan_input = state.get("pending_plan_input")
        config = self._active_config(state)
        source_ids = [Identifier(item) for item in state.get("pending_plan_source_ids", [])]
        runtime_context = self._runtime_context(
            project_id=project_id, run_id=run.run_id, stage=stage, attempt=attempt,
            plan_identity=plan_identity, expected_source_ids=source_ids, actor_id=actor_id,
            state=state, config=config, lease_session=lease_session,
        )
        try:
            graph_result = await self.graph.propose_stage_action(
                stage=stage.value, actor_id=actor_id, orchestrator_role=self.orchestrator_role,
                execution_input=plan_input, runtime_context=runtime_context,
            )
        except DomainError:
            raise
        except Exception as exc:
            raise DomainError(
                ErrorCode.VALIDATION_FAILED,
                "The orchestrator output did not match the registered action contract.",
                request_id=plan_identity.root,
            ) from exc
        raw_proposal = (
            graph_result.get("orchestration_proposal") if isinstance(graph_result, Mapping) else None
        )
        proposal = self._validate_orchestration_proposal(raw_proposal, plan_identity)
        return await self._commit_plan_proposal(
            run_id=run.run_id, stage=stage, attempt=attempt,
            proposal=proposal, plan_identity=plan_identity, lease_session=lease_session,
        )

    @staticmethod
    def _current_human_revision_feedback(
        state: Mapping[str, Any],
        latest_review: ReviewRecord | None,
        stage: StageId,
    ) -> dict[str, str] | None:
        feedback = state.get("human_revision_feedback")
        if (
            not isinstance(feedback, Mapping)
            or state.get("human_revision_feedback_stage") != stage.value
            or latest_review is None
            or feedback.get("review_id") != latest_review.review_id.root
            or feedback.get("artifact_version_id")
            != latest_review.artifact.version_id.root
        ):
            return None
        keys = ("approval_id", "review_id", "artifact_version_id", "actor_id", "reason")
        if any(
            not isinstance(feedback.get(key), str) or not feedback[key] for key in keys
        ):
            return None
        return {key: feedback[key] for key in keys}

    async def _planner_input(
        self,
        run: AgentRun,
        state: Mapping[str, Any],
        stage: StageId,
        attempt: StageAttempt | None,
        actor_id: Identifier,
        writer_role: str,
        reviewer_role: str,
    ) -> dict[str, Any]:
        capabilities: list[dict[str, str]] = []
        for role_name in self.registry.stage_writer_names:
            registration = self.registry.get_role(role_name)
            if await self.registry.authorizer(
                actor_id, registration.required_permissions
            ):
                capabilities.append(
                    {
                        "role": role_name,
                        "description": "Registered stage-writing capability",
                    }
                )
        if not capabilities:
            for role_name in dict.fromkeys((writer_role,)):
                registration = self.registry.get_role(role_name)
                if registration.stage_writer and await self.registry.authorizer(
                    actor_id, registration.required_permissions
                ):
                    capabilities.append(
                        {
                            "role": role_name,
                            "description": "Registered stage-writing capability",
                        }
                    )
        reviews = await self.repository.get_reviews(run.run_id)
        attempts = await self.repository.get_attempts(run.run_id)
        stage_outputs = {
            item.output_artifact_version_id.root
            for item in attempts
            if item.stage is stage and item.output_artifact_version_id is not None
        }
        latest_review = next(
            (
                item
                for item in reversed(reviews)
                if item.artifact.version_id.root in stage_outputs
            ),
            None,
        )
        clarification = state.get("last_clarification") or {}
        upstream_ids = self._input_version_ids_before(state, stage)
        return {
            "user_goal": str(state.get("user_goal", "")),
            "registered_capabilities": capabilities,
            "clarification_answers": dict(state.get("clarification_answers", {})),
            "pending_question": clarification.get("questions", [])
            if isinstance(clarification, Mapping)
            else [],
            "source_artifact_version_ids": [item.root for item in upstream_ids],
            "previous_review": latest_review.model_dump(mode="json")
            if latest_review
            else None,
            "human_revision_feedback": self._current_human_revision_feedback(
                state, latest_review, stage
            ),
            "attempt_kind": attempt.kind.value if attempt else None,
            "attempt_number": attempt.attempt_number if attempt else 1,
            "revision_count": self.policy.revision_count(state, stage),
            "config_snapshot_id": run.config_snapshot_id.root,
            "reviewer_role": reviewer_role,
        }
