"""Agent 单阶段执行循环与产物/门禁/检查点提交。"""

from __future__ import annotations

import hashlib
from collections.abc import Mapping
from typing import Any

from gw.agent_runtime.errors import DomainError
from gw.agent_runtime.events import make_event
from gw.agent_runtime.models import (
    AgentRun,
    ArtifactRef,
    ArtifactVersionInput,
    AttemptKind,
    AttemptStatus,
    ErrorCode,
    Identifier,
    RunStatus,
    StageAttempt,
    StageId,
)
from gw.agent_runtime.policy import OrchestrationProposal
from gw.agent_runtime.repository import _fingerprint, utc_now
from gw.agent_runtime.runtime_helpers import MUTATION_ALLOWED_STATES, _LeaseSession


class StageExecutorMixin:
    async def _resolve_stage_orchestration(
        self,
        *,
        project_id: Identifier,
        run: AgentRun,
        state: dict[str, Any],
        attempt: StageAttempt | None,
        attempts: list[StageAttempt],
        actor_id: Identifier,
        writer_role: str,
        reviewer_role: str,
        idempotency_key: Identifier,
        lease_session: _LeaseSession,
    ) -> tuple[AgentRun, dict[str, Any], str, Identifier | None, AgentRun | None]:
        if run.current_stage is None:
            raise RuntimeError("Run has no active stage for orchestration.")
        if self.orchestrator_role is None:
            if isinstance(state.get("selected_writer_role"), str):
                writer_role = state["selected_writer_role"]
            return run, state, writer_role, None, None
        run, state, proposal, plan_identity = await self._get_or_create_plan(
            project_id=project_id, run=run, state=state, stage=run.current_stage,
            attempt=attempt, actor_id=actor_id, lease_session=lease_session,
            writer_role=writer_role, reviewer_role=reviewer_role,
        )
        if proposal.action == "clarify":
            early = await self._pause_for_clarification(
                run, state, proposal, plan_identity, lease_session
            )
            return run, state, writer_role, plan_identity, early
        if proposal.action == "rollback":
            early = await self._accept_proposed_rollback(
                project_id=project_id, run=run, state=state, stage=run.current_stage,
                attempt=attempt, proposal=proposal, plan_identity=plan_identity,
                idempotency_key=idempotency_key, lease_session=lease_session,
            )
            return run, state, writer_role, plan_identity, early
        writer_role = await self._apply_non_terminal_proposal(
            proposal=proposal, plan_identity=plan_identity, project_id=project_id,
            run=run, state=state, attempt=attempt, attempts=attempts,
            actor_id=actor_id, writer_role=writer_role, lease_session=lease_session,
        )
        return run, state, writer_role, plan_identity, None

    async def _apply_non_terminal_proposal(
        self,
        *,
        proposal: OrchestrationProposal,
        plan_identity: Identifier,
        project_id: Identifier,
        run: AgentRun,
        state: dict[str, Any],
        attempt: StageAttempt | None,
        attempts: list[StageAttempt],
        actor_id: Identifier,
        writer_role: str,
        lease_session: _LeaseSession,
    ) -> str:
        if run.current_stage is None:
            raise RuntimeError("Run has no active stage for proposal.")
        if proposal.action == "select_capability":
            proposed_action = self._proposed_action_from_proposal(proposal)
            writer_role = await self._validate_selected_writer(
                proposed_action.capability if proposed_action is not None else None,
                actor_id, project_id, run.run_id, run.current_stage,
                self._active_config(state), lease_session,
            )
            state["selected_writer_role"] = writer_role
            return writer_role
        if proposal.action == "review" and (
            attempt is None or attempt.output_artifact_version_id is None
        ):
            raise DomainError(
                ErrorCode.VALIDATION_FAILED,
                "The planner requested review without a durable candidate artifact.",
                request_id=plan_identity.root,
            )
        if (
            proposal.action == "revise"
            and attempt is None
            and not any(item.stage is run.current_stage and item.review_id for item in attempts)
        ):
            raise DomainError(
                ErrorCode.VALIDATION_FAILED,
                "The planner requested revision without a prior stage review.",
                request_id=plan_identity.root,
            )
        if proposal.action not in {"select_capability", "create", "review", "revise"}:
            raise DomainError(
                ErrorCode.VALIDATION_FAILED,
                "The planner action is not valid for this stage transition.",
                request_id=plan_identity.root,
            )
        if isinstance(state.get("selected_writer_role"), str):
            writer_role = await self._validate_selected_writer(
                state["selected_writer_role"],
                actor_id, project_id, run.run_id, run.current_stage,
                self._active_config(state), lease_session,
            )
        return writer_role

    async def _create_and_queue_stage_attempt(
        self,
        *,
        run: AgentRun,
        state: dict[str, Any],
        attempts: list[StageAttempt],
        writer_role: str,
        idempotency_key: Identifier,
        operation_fingerprint: str,
        queue_key: Identifier,
        queue_fingerprint: str,
        lease_session: _LeaseSession,
    ) -> tuple[AgentRun, dict[str, Any], StageAttempt]:
        if run.current_stage is None:
            raise RuntimeError("Run has no active stage to queue attempt.")
        run_id = run.run_id
        attempt_number = 1 + sum(1 for item in attempts if item.stage is run.current_stage)
        kind = AttemptKind.initial if attempt_number == 1 else AttemptKind.revision
        if kind is AttemptKind.revision and not self.policy.allow_revision(state, run.current_stage):
            raise DomainError(
                ErrorCode.QUOTA_EXCEEDED,
                "The stage revision limit in the captured snapshot is exhausted.",
                request_id=idempotency_key.root,
            )
        if kind is AttemptKind.revision:
            state = self.policy.add_revision(state, run.current_stage)
        attempt_id = Identifier(
            f"attempt:{hashlib.sha256((run_id.root + ':' + idempotency_key.root).encode()).hexdigest()}"
        )
        existing = next(
            (item for item in attempts if item.stage_attempt_id.root == attempt_id.root), None
        )
        if existing is not None:
            return run, state, existing
        attempt = StageAttempt(
            schema_version=1,
            stage_attempt_id=attempt_id,
            run_id=run_id,
            stage=run.current_stage,
            kind=kind,
            attempt_number=attempt_number,
            input_artifact_version_ids=self._input_version_ids(state),
            status=AttemptStatus.queued,
            invocation_ids=[],
            output_artifact_version_id=None,
            review_id=None,
            created_at=utc_now(),
        )
        state["pending_attempt_id"] = attempt_id.root
        state["pending_attempt_fingerprint"] = operation_fingerprint
        state["selected_writer_role"] = writer_role
        queued_run = self._next_run(run)
        queued_event = make_event(
            run_id, queued_run.version.root, "attempt.queued",
            "A stage attempt was accepted before capability dispatch.",
            stage=run.current_stage, stage_attempt_id=attempt_id,
        )
        run = await self.repository.commit_transition(
            run_id, run.version.root, queued_run, [queued_event], {},
            lease=lease_session.lease, idempotency_key=queue_key,
            request_fingerprint=queue_fingerprint, runtime_state=state, attempts=[attempt],
        )
        return run, state, attempt

    async def _ensure_pending_stage_attempt(
        self,
        *,
        run: AgentRun,
        state: dict[str, Any],
        attempt: StageAttempt | None,
        attempts: list[StageAttempt],
        writer_role: str,
        expected_version: int,
        idempotency_key: Identifier,
        operation_fingerprint: str,
        queue_key: Identifier,
        queue_fingerprint: str,
        queued_replay: Any,
        lease_session: _LeaseSession,
    ) -> tuple[AgentRun, dict[str, Any], StageAttempt]:
        if run.current_stage is None:
            raise RuntimeError("Run has no active stage for pending attempt.")
        if attempt is None:
            if queued_replay is not None:
                raise RuntimeError("Queued idempotency record has no matching queued attempt.")
            run, state, attempt = await self._create_and_queue_stage_attempt(
                run=run, state=state, attempts=attempts, writer_role=writer_role,
                idempotency_key=idempotency_key, operation_fingerprint=operation_fingerprint,
                queue_key=queue_key, queue_fingerprint=queue_fingerprint,
                lease_session=lease_session,
            )
        elif (
            state.get("pending_attempt_fingerprint") not in (None, operation_fingerprint)
            and queued_replay is None
            and expected_version != run.version.root
        ):
            raise self._revision_conflict(idempotency_key)
        if attempt.stage is not run.current_stage or attempt.status not in {
            AttemptStatus.queued, AttemptStatus.running,
        }:
            raise DomainError(
                ErrorCode.REVISION_CONFLICT,
                "The pending stage attempt no longer matches the run.",
                request_id=idempotency_key.root,
            )
        return run, state, attempt

    async def _persist_stage_candidate(
        self,
        *,
        run_id: Identifier,
        stage: StageId,
        attempt: StageAttempt,
        lease_session: _LeaseSession,
        candidate: ArtifactVersionInput,
    ) -> tuple[ArtifactRef, str]:
        metadata = dict(candidate.metadata)
        metadata.update(
            {
                "run_id": run_id.root,
                "runtime_stage": stage.value,
                "stage_attempt_id": attempt.stage_attempt_id.root,
            }
        )
        candidate_payload = candidate.model_dump(mode="json")
        candidate_payload["metadata"] = metadata
        candidate_payload["idempotency_key"] = f"artifact:{attempt.stage_attempt_id.root}"
        artifact = await self.artifacts.create_version(
            ArtifactVersionInput.model_validate(candidate_payload)
        )
        content = await self.artifacts.read_content(artifact.artifact_id, artifact.version_id)
        if content is None:
            raise RuntimeError("The exact candidate content was not persisted.")
        latest = await self.repository.read_run_by_id(run_id)
        latest_state = await self._state(run_id)
        if (
            latest is None
            or latest.status is not RunStatus.running
            or latest_state.get("pending_attempt_id") != attempt.stage_attempt_id.root
        ):
            raise DomainError(
                ErrorCode.REVISION_CONFLICT,
                "The run changed before the candidate reference could be checkpointed.",
                request_id=attempt.stage_attempt_id.root,
            )
        current_attempt = next(
            (
                item
                for item in await self.repository.get_attempts(run_id)
                if item.stage_attempt_id.root == attempt.stage_attempt_id.root
            ),
            None,
        )
        if current_attempt is None:
            raise DomainError(
                ErrorCode.REVISION_CONFLICT,
                "The candidate has no durable stage-attempt owner.",
                request_id=attempt.stage_attempt_id.root,
            )
        if current_attempt.output_artifact_version_id is None:
            persisted_attempt = current_attempt.model_copy(
                update={
                    "status": AttemptStatus.running,
                    "output_artifact_version_id": artifact.version_id,
                }
            )
            advanced_run = self._next_run(latest)
            persisted_event = make_event(
                run_id, advanced_run.version.root, "artifact.candidate.persisted",
                "Candidate content and its owning attempt reference are durable before reviewer dispatch.",
                stage=stage, stage_attempt_id=attempt.stage_attempt_id,
                artifact_version_ids=[artifact.version_id],
            )
            await self.repository.commit_transition(
                run_id, latest.version.root, advanced_run, [persisted_event], {},
                lease=lease_session.lease, runtime_state=latest_state,
                attempts=[persisted_attempt],
            )
        return artifact, content

    async def _build_stage_execution_context(
        self,
        *,
        run: AgentRun,
        state: dict[str, Any],
        stage: StageId,
        attempt: StageAttempt,
        attempts: list[StageAttempt],
    ) -> dict[str, Any]:
        previous_reviews = await self.repository.get_reviews(run.run_id)
        stage_version_ids = {
            x.output_artifact_version_id.root
            for x in attempts
            if x.stage is stage and x.output_artifact_version_id
        }
        latest_review = next(
            (
                item
                for item in reversed(previous_reviews)
                if item.artifact.version_id.root in stage_version_ids
            ),
            None,
        )
        return {
            "run_id": run.run_id.root,
            "stage": stage.value,
            "stage_attempt_id": attempt.stage_attempt_id.root,
            "user_goal": state.get("user_goal", ""),
            "input_artifact_version_ids": self._input_version_ids(state),
            "config_snapshot_id": run.config_snapshot_id.root,
            "config_snapshot": state.get("config_snapshot"),
            "revision_count": self.policy.revision_count(state, stage),
            "previous_review": latest_review.model_dump(mode="json") if latest_review else None,
            "human_revision_feedback": self._current_human_revision_feedback(
                state, latest_review, stage
            ),
        }

    async def _run_stage_attempt_and_commit(
        self,
        *,
        project_id: Identifier,
        run: AgentRun,
        state: dict[str, Any],
        attempt: StageAttempt,
        attempts: list[StageAttempt],
        actor_id: Identifier,
        writer_role: str,
        reviewer_role: str,
        plan_identity: Identifier | None,
        idempotency_key: Identifier,
        result_key: Identifier,
        operation_fingerprint: str,
        lease_session: _LeaseSession,
    ) -> AgentRun:
        if run.current_stage is None:
            raise RuntimeError("Run has no active stage to execute.")
        run_id, stage = run.run_id, run.current_stage
        context = await self._build_stage_execution_context(
            run=run, state=state, stage=stage, attempt=attempt, attempts=attempts
        )

        async def artifact_factory(candidate: ArtifactVersionInput) -> tuple[ArtifactRef, str]:
            return await self._persist_stage_candidate(
                run_id=run_id, stage=stage, attempt=attempt,
                lease_session=lease_session, candidate=candidate,
            )

        config_snapshot = self._active_config(state)
        runtime_context = self._runtime_context(
            project_id=project_id, run_id=run_id, stage=stage, attempt=attempt,
            plan_identity=plan_identity, actor_id=actor_id, state=state,
            config=config_snapshot, lease_session=lease_session,
        )
        graph_state = await self.graph.execute_stage_once(
            stage=stage.value, actor_id=actor_id, writer_role=writer_role,
            reviewer_role=reviewer_role, execution_input=context,
            artifact_factory=artifact_factory, runtime_context=runtime_context,
            score_config=config_snapshot,
            existing_candidate=await self._existing_attempt_candidate(attempt),
        )
        latest = await self.repository.read_run_by_id(run_id)
        if latest is None or latest.status is not RunStatus.running:
            raise DomainError(
                ErrorCode.REVISION_CONFLICT,
                "The run changed while its capability graph was executing.",
                request_id=idempotency_key.root,
            )
        run, state = latest, await self._state(run_id)
        artifact, review, gate = graph_state["artifact"], graph_state["review"], graph_state["gate"]
        return await self._finalize_stage_review_commit(
            project_id=project_id, run=run, state=state, stage=stage, attempt=attempt,
            attempts=attempts, actor_id=actor_id, writer_role=writer_role,
            reviewer_role=reviewer_role, plan_identity=plan_identity,
            runtime_context=runtime_context, artifact=artifact, review=review, gate=gate,
            idempotency_key=idempotency_key, result_key=result_key,
            operation_fingerprint=operation_fingerprint, lease_session=lease_session,
        )

    async def _revalidate_stage_review_commit(
        self,
        *,
        run_id: Identifier,
        attempt: StageAttempt,
        artifact: ArtifactRef,
        review: Any,
        runtime_context: Mapping[str, Any],
        writer_role: str,
        reviewer_role: str,
        plan_identity: Identifier | None,
    ) -> None:
        durable_attempt = next(
            (
                item
                for item in await self.repository.get_attempts(run_id)
                if item.stage_attempt_id.root == attempt.stage_attempt_id.root
            ),
            None,
        )
        if (
            durable_attempt is None
            or durable_attempt.output_artifact_version_id is None
            or durable_attempt.output_artifact_version_id.root != artifact.version_id.root
        ):
            raise DomainError(
                ErrorCode.ARTIFACT_STALE,
                "The review result no longer matches its durable stage candidate.",
                request_id=attempt.stage_attempt_id.root,
            )
        current_candidate = await self._existing_attempt_candidate(durable_attempt)
        if (
            current_candidate is None
            or current_candidate[0].artifact_id.root != artifact.artifact_id.root
            or current_candidate[0].version_id.root != artifact.version_id.root
            or current_candidate[0].revision.root != artifact.revision.root
            or current_candidate[0].content_hash.root != artifact.content_hash.root
            or review.artifact.artifact_id.root != artifact.artifact_id.root
            or review.artifact.version_id.root != artifact.version_id.root
            or review.artifact.revision.root != artifact.revision.root
            or review.artifact.content_hash.root != artifact.content_hash.root
        ):
            raise DomainError(
                ErrorCode.ARTIFACT_STALE,
                "The reviewed artifact or its source versions are no longer the exact durable candidate.",
                request_id=artifact.version_id.root,
            )
        dispatch_guard = runtime_context.get("assert_dispatch_allowed")
        if not callable(dispatch_guard):
            raise DomainError(
                ErrorCode.CAPABILITY_UNSUPPORTED,
                "A final runtime authorization guard is required before review commit.",
                request_id=run_id.root,
            )
        roles_to_revalidate = [writer_role, reviewer_role]
        if plan_identity is not None and self.orchestrator_role is not None:
            roles_to_revalidate.append(self.orchestrator_role)
        for role_name in dict.fromkeys(roles_to_revalidate):
            await dispatch_guard(role_name)

    async def execute_current_stage(
        self,
        project_id: Identifier,
        run_id: Identifier,
        *,
        expected_version: int,
        idempotency_key: Identifier,
        actor_id: Identifier,
        writer_role: str = "writer",
        reviewer_role: str = "reviewer",
    ) -> AgentRun:
        """Execute one bounded stage attempt through the compiled LangGraph."""
        operation_fingerprint = _fingerprint(
            {
                "op": "execute-stage", "run_id": run_id.root, "expected_version": expected_version,
                "actor_id": actor_id.root, "writer_role": writer_role, "reviewer_role": reviewer_role,
            }
        )
        result_key = Identifier(f"finish:{idempotency_key.root}")
        replay = await self.repository.read_idempotent_result(run_id, result_key, operation_fingerprint)
        if replay is not None:
            return replay
        queue_key = Identifier(f"queue:{idempotency_key.root}")
        queue_fingerprint = _fingerprint({"op": "queue-stage", "request": operation_fingerprint})
        queued_replay = await self.repository.read_idempotent_result(run_id, queue_key, queue_fingerprint)
        lease = await self._claim(run_id)
        lease_session = _LeaseSession(self.repository, lease, self.lease_seconds)
        await lease_session.start()
        try:
            run, state = await self._read_project_run(project_id, run_id), await self._state(run_id)
            if queued_replay is None and run.version.root != expected_version:
                raise self._revision_conflict(idempotency_key)
            if run.status not in MUTATION_ALLOWED_STATES["execute_stage"] or run.current_stage is None:
                raise DomainError(
                    ErrorCode.REVISION_CONFLICT, "The run is not ready to execute a stage.",
                    request_id=idempotency_key.root,
                )
            pending = await self.repository.incomplete_invocations(run_id)
            if pending:
                return await self._pause_unknown(
                    run, state, lease_session.lease, pending, result_key, operation_fingerprint
                )
            attempts = await self.repository.get_attempts(run_id)
            attempt = self._pending_attempt(attempts, state, run.current_stage)
            run, state, writer_role, plan_identity, early = await self._resolve_stage_orchestration(
                project_id=project_id, run=run, state=state, attempt=attempt, attempts=attempts,
                actor_id=actor_id, writer_role=writer_role, reviewer_role=reviewer_role,
                idempotency_key=idempotency_key, lease_session=lease_session,
            )
            if early is not None:
                return early
            run, state, attempt = await self._ensure_pending_stage_attempt(
                run=run, state=state, attempt=attempt, attempts=attempts, writer_role=writer_role,
                expected_version=expected_version, idempotency_key=idempotency_key,
                operation_fingerprint=operation_fingerprint, queue_key=queue_key,
                queue_fingerprint=queue_fingerprint, queued_replay=queued_replay,
                lease_session=lease_session,
            )
            return await self._run_stage_attempt_and_commit(
                project_id=project_id, run=run, state=state, attempt=attempt, attempts=attempts,
                actor_id=actor_id, writer_role=writer_role, reviewer_role=reviewer_role,
                plan_identity=plan_identity, idempotency_key=idempotency_key, result_key=result_key,
                operation_fingerprint=operation_fingerprint, lease_session=lease_session,
            )
        except DomainError as exc:
            return await self._handle_stage_execution_error(
                exc, run_id=run_id, idempotency_key=idempotency_key, result_key=result_key,
                operation_fingerprint=operation_fingerprint, lease_session=lease_session,
            )
        finally:
            await lease_session.stop()
            await self.repository.release_lease(lease_session.lease)
