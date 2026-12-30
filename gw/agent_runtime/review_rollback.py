"""Agent 人工审阅裁决、回滚执行与未知终态暂停。"""


from __future__ import annotations

import sqlite3
import uuid
from collections.abc import Mapping, Sequence
from decimal import Decimal
from typing import Any

from gw.agent_runtime.errors import DomainError
from gw.agent_runtime.events import make_event
from gw.agent_runtime.gates import (
    GateState,
)
from gw.agent_runtime.models import (
    AgentRun,
    ApprovalDecision,
    ApprovalRecord,
    ArtifactLifecycle,
    ArtifactRef,
    AttemptKind,
    AttemptStatus,
    ErrorCode,
    Identifier,
    InvocationRecord,
    LeaseGrant,
    ReviewConclusion,
    ReviewDecisionRequest,
    RunEvent,
    RunStatus,
    StageAttempt,
    StageId,
)
from gw.agent_runtime.policy import (
    STAGE_INDEX,
)
from gw.agent_runtime.repository import (
    _fingerprint,
    utc_now,
)
from gw.agent_runtime.runtime_helpers import (
    MUTATION_ALLOWED_STATES,
    GateDecisionRequest,
    GateDecisionResult,
)


class ReviewRollbackMixin:
    async def _resolve_pending_review_for_decision(
        self, request: ReviewDecisionRequest
    ) -> tuple[AgentRun, dict[str, Any], Mapping[str, Any], Any, ArtifactRef]:
        run = await self.repository.read_run_by_id(request.run_id)
        if run is None or run.version.root != request.expected_version.root:
            raise self._revision_conflict(request.request_id)
        if (
            run.status not in MUTATION_ALLOWED_STATES["review_decision"]
            or run.current_stage is None
        ):
            raise DomainError(
                ErrorCode.MANUAL_REVIEW_REQUIRED,
                "The run has no pending human review.",
                request_id=request.request_id.root,
            )
        state = await self._state(request.run_id)
        pending = state.get("pending_review")
        if (
            not isinstance(pending, Mapping)
            or pending.get("review_id") != request.review_id.root
            or pending.get("artifact_version_id") != request.artifact_version_id.root
            or pending.get("stage") != run.current_stage.value
        ):
            raise DomainError(
                ErrorCode.ARTIFACT_STALE,
                "The decision does not match the current review and artifact versions.",
                request_id=request.request_id.root,
            )
        reviews = await self.repository.get_reviews(request.run_id)
        review = next(
            (item for item in reversed(reviews) if item.review_id.root == request.review_id.root),
            None,
        )
        if review is None or review.artifact.version_id.root != request.artifact_version_id.root:
            raise DomainError(
                ErrorCode.ARTIFACT_STALE,
                "The referenced review is unavailable or belongs to another artifact version.",
                request_id=request.request_id.root,
            )
        artifact = await self._matching_artifact(review)
        if artifact is None:
            raise DomainError(
                ErrorCode.ARTIFACT_STALE,
                "The exact reviewed artifact version or revision is no longer current.",
                request_id=request.request_id.root,
            )
        return run, state, pending, review, artifact

    def _apply_review_approval_outcome(
        self,
        *,
        request: ReviewDecisionRequest,
        run: AgentRun,
        state: dict[str, Any],
        pending: Mapping[str, Any],
        review: Any,
        artifact: ArtifactRef,
        approval: ApprovalRecord,
    ) -> tuple[dict[str, Any], list[RunEvent], list[StageAttempt], RunStatus, StageId | None, str | None]:
        if run.current_stage is None:
            raise RuntimeError("Run has no active stage for review approval.")
        state.pop("human_revision_feedback", None)
        state.pop("human_revision_feedback_stage", None)
        pass_score = self._active_config(state).pass_score
        exact_score = Decimal(review.overall_score_decimal or str(review.overall_score))
        if request.decision is ApprovalDecision.override:
            self.policy.validate_override(review, artifact, pass_score=pass_score)
        elif not (
            review.program_validation_passed
            and review.conclusion is ReviewConclusion.pass_
            and exact_score >= Decimal(str(pass_score))
        ):
            raise DomainError(
                ErrorCode.VALIDATION_FAILED,
                "Approval cannot bypass the program or score gate; low scores require a valid override.",
                request_id=request.request_id.root,
            )
        state.setdefault("current_artifacts_by_stage", {})[
            run.current_stage.value
        ] = artifact.version_id.root
        state.setdefault("released_versions", []).append(artifact.version_id.root)
        state.pop("pending_review", None)
        next_stage = self.policy.next_stage(run.current_stage)
        next_status = RunStatus.succeeded if next_stage is None else RunStatus.running
        event = make_event(
            request.run_id, run.version.root + 1, "approval.accepted",
            "Authorized approval is bound to the exact reviewed artifact version.",
            stage=run.current_stage, stage_attempt_id=Identifier(pending["stage_attempt_id"]),
            artifact_version_ids=[artifact.version_id], review_id=review.review_id,
            approval_id=approval.approval_id,
        )
        return state, [event], [], next_status, next_stage, None

    async def _apply_review_decision_outcome(
        self,
        *,
        request: ReviewDecisionRequest,
        actor_id: Identifier,
        pause_on_exhaustion: bool,
        run: AgentRun,
        state: dict[str, Any],
        pending: Mapping[str, Any],
        review: Any,
        artifact: ArtifactRef,
        approval: ApprovalRecord,
    ) -> tuple[dict[str, Any], list[RunEvent], list[StageAttempt], RunStatus, StageId | None, str | None]:
        if run.current_stage is None:
            raise RuntimeError("Run has no active stage for review decision.")
        if request.decision in {ApprovalDecision.approve, ApprovalDecision.override}:
            return self._apply_review_approval_outcome(
                request=request, run=run, state=state, pending=pending,
                review=review, artifact=artifact, approval=approval,
            )
        state["human_revision_feedback"] = {
            "approval_id": approval.approval_id.root,
            "review_id": review.review_id.root,
            "artifact_version_id": artifact.version_id.root,
            "actor_id": actor_id.root,
            "reason": approval.reason.root,
        }
        state["human_revision_feedback_stage"] = run.current_stage.value
        if not self.policy.allow_revision(state, run.current_stage):
            if not pause_on_exhaustion:
                raise DomainError(
                    ErrorCode.QUOTA_EXCEEDED,
                    "The stage revision limit is exhausted; request was rejected without state changes.",
                    request_id=request.request_id.root,
                )
            state["resume_status"] = RunStatus.running.value
            for key in ("pending_review", "pending_attempt_id", "pending_attempt_fingerprint"):
                state.pop(key, None)
            event = make_event(
                request.run_id, run.version.root + 1, "run.paused.quota",
                "Review rejection could not queue a revision; state-only pause committed.",
                stage=run.current_stage, review_id=review.review_id, approval_id=approval.approval_id,
            )
            return (
                state, [event], [], RunStatus.paused, run.current_stage,
                "Stage revision limit exhausted after review rejection.",
            )
        state = self.policy.add_revision(state, run.current_stage)
        revision_attempt = self._queued_attempt(
            request.run_id, run.current_stage,
            await self.repository.get_attempts(request.run_id),
            state, kind=AttemptKind.revision, input_ids=self._input_version_ids(state),
        )
        state["pending_attempt_id"] = revision_attempt.stage_attempt_id.root
        state.pop("pending_review", None)
        event = make_event(
            request.run_id, run.version.root + 1, "approval.rejected.revision_queued",
            "Authorized rejection queued a bounded revision attempt.",
            stage=run.current_stage, stage_attempt_id=revision_attempt.stage_attempt_id,
            artifact_version_ids=[artifact.version_id], review_id=review.review_id,
            approval_id=approval.approval_id,
        )
        return state, [event], [revision_attempt], RunStatus.running, run.current_stage, None

    async def submit_review_decision(
        self,
        request: ReviewDecisionRequest | GateDecisionRequest,
        *,
        actor_id: Identifier,
        pause_on_exhaustion: bool = True,
    ) -> ApprovalRecord | AgentRun | GateDecisionResult:
        if isinstance(request, GateDecisionRequest):
            return await self._submit_gate_decision(actor_id=actor_id, request=request)
        fingerprint = _fingerprint(
            {
                "request": request.model_dump(mode="json"),
                "actor_id": actor_id.root,
                "pause_on_exhaustion": pause_on_exhaustion,
            }
        )
        replay = await self.repository.read_idempotent_result(
            request.run_id, request.idempotency_key, fingerprint
        )
        if replay is not None:
            return replay
        lease = await self._claim(request.run_id)
        try:
            run, state, pending, review, artifact = (
                await self._resolve_pending_review_for_decision(request)
            )
            approval = ApprovalRecord(
                schema_version=1,
                approval_id=uuid.uuid4().hex,
                run_id=request.run_id,
                review_id=request.review_id,
                artifact_version_id=request.artifact_version_id,
                decision=request.decision,
                actor_id=actor_id,
                reason=request.reason,
                expected_version=request.expected_version,
                created_at=utc_now(),
            )
            state, events, attempts, next_status, next_stage, paused_reason = (
                await self._apply_review_decision_outcome(
                    request=request,
                    actor_id=actor_id,
                    pause_on_exhaustion=pause_on_exhaustion,
                    run=run,
                    state=state,
                    pending=pending,
                    review=review,
                    artifact=artifact,
                    approval=approval,
                )
            )
            next_run = self._next_run(
                run, status=next_status, current_stage=next_stage, paused_reason=paused_reason
            )
            committed = await self.repository.commit_transition(
                request.run_id,
                run.version.root,
                next_run,
                events,
                {},
                lease=lease,
                idempotency_key=request.idempotency_key,
                request_fingerprint=fingerprint,
                runtime_state=state,
                attempts=attempts,
                approvals=[approval],
                idempotency_response=approval if next_status is not RunStatus.paused else None,
            )
            return (
                approval
                if committed == next_run and next_status is not RunStatus.paused
                else committed
            )
        finally:
            await self.repository.release_lease(lease)

    async def _prepare_manual_rollback_state(
        self,
        *,
        run_id: Identifier,
        state: dict[str, Any],
        target_stage: StageId,
    ) -> tuple[dict[str, Any], list[StageAttempt], StageAttempt, list[ArtifactRef]]:
        state = self.policy.add_rollback(state, target_stage)
        affected = await self.artifacts.get_downstream_artifacts(
            run_id, STAGE_INDEX, target_stage.value
        )
        all_attempts = await self.repository.get_attempts(run_id)
        attempts_to_update = [
            item.model_copy(update={"status": AttemptStatus.cancelled})
            for item in all_attempts
            if item.status
            in {
                AttemptStatus.queued,
                AttemptStatus.running,
                AttemptStatus.waiting_review,
                AttemptStatus.paused,
            }
            and STAGE_INDEX[item.stage.value] >= STAGE_INDEX[target_stage.value]
        ]
        attempt = self._queued_attempt(
            run_id, target_stage, all_attempts, state,
            kind=AttemptKind.rollback,
            input_ids=self._input_version_ids_before(state, target_stage),
        )
        state["pending_attempt_id"] = attempt.stage_attempt_id.root
        for key in (
            "pending_attempt_fingerprint", "pending_review",
            "human_revision_feedback", "human_revision_feedback_stage",
            "blocked_plan_id", "blocked_operation",
        ):
            state.pop(key, None)
        self._clear_plan(state)
        state["resume_status"] = RunStatus.running.value
        state["current_artifacts_by_stage"] = {
            stage: version
            for stage, version in state.get("current_artifacts_by_stage", {}).items()
            if stage in STAGE_INDEX and STAGE_INDEX[stage] < STAGE_INDEX[target_stage.value]
        }
        affected_set = {item.version_id.root for item in affected}
        state["released_versions"] = [
            version for version in state.get("released_versions", []) if version not in affected_set
        ]
        return state, attempts_to_update, attempt, affected

    async def _commit_manual_rollback_transition(
        self,
        *,
        run: AgentRun,
        state: dict[str, Any],
        target_stage: StageId,
        lease: LeaseGrant,
        idempotency_key: Identifier,
        fingerprint: str,
    ) -> AgentRun:
        run_id = run.run_id
        state, attempts_to_update, attempt, affected = (
            await self._prepare_manual_rollback_state(
                run_id=run_id, state=state, target_stage=target_stage
            )
        )
        next_run = self._next_run(
            run, status=RunStatus.running, current_stage=target_stage, paused_reason=None
        )
        event = make_event(
            run_id, next_run.version.root, "run.rollback.accepted",
            "Rollback counters, target attempt, and all affected artifact invalidations were committed atomically.",
            stage=target_stage, stage_attempt_id=attempt.stage_attempt_id,
            artifact_version_ids=[item.version_id for item in affected],
        )
        pending_gates = (
            tuple(
                gate for gate in self.gate_store.list_for_run(run_id)
                if gate.state is GateState.pending
            )
            if self.gate_store is not None
            else ()
        )

        def apply_rollback_gate_transitions(connection: sqlite3.Connection) -> None:
            for gate in pending_gates:
                self.gate_store.transition_in_transaction(
                    connection, gate_id=gate.gate_id, target=GateState.rolled_back,
                    actor_id=Identifier("actor:runtime-rollback"),
                    reason="Run rollback closed an active pending gate.",
                    expected_version=gate.version.root, request_id=idempotency_key.root,
                )

        return await self.repository.commit_transition(
            run_id, run.version.root, next_run, [event], {},
            lease=lease, idempotency_key=idempotency_key, request_fingerprint=fingerprint,
            runtime_state=state, attempts=[*attempts_to_update, attempt],
            stale_version_ids=[item.version_id for item in affected],
            gate_transition=apply_rollback_gate_transitions,
        )

    async def request_rollback(
        self,
        project_id: Identifier,
        run_id: Identifier,
        *,
        target_stage: StageId,
        expected_version: int,
        idempotency_key: Identifier,
        pause_on_exhaustion: bool = True,
    ) -> AgentRun:
        fingerprint = _fingerprint(
            {
                "op": "rollback", "run_id": run_id.root, "target_stage": target_stage.value,
                "expected_version": expected_version, "pause_on_exhaustion": pause_on_exhaustion,
            }
        )
        replay = await self.repository.read_idempotent_result(run_id, idempotency_key, fingerprint)
        if replay is not None:
            return replay
        lease = await self._claim(run_id)
        try:
            run = await self._read_project_run(project_id, run_id)
            if run.version.root != expected_version:
                raise self._revision_conflict(idempotency_key)
            if run.status not in MUTATION_ALLOWED_STATES["rollback"]:
                raise DomainError(
                    ErrorCode.REVISION_CONFLICT, "Rollback is not allowed from this run state.",
                    request_id=idempotency_key.root,
                )
            if (
                run.current_stage is None
                or STAGE_INDEX[target_stage.value] >= STAGE_INDEX[run.current_stage.value]
            ):
                raise DomainError(
                    ErrorCode.VALIDATION_FAILED, "Rollback must target a strictly earlier stage.",
                    request_id=idempotency_key.root,
                )
            state = await self._state(run_id)
            if not self.policy.allow_rollback(state, target_stage):
                if not pause_on_exhaustion:
                    raise DomainError(
                        ErrorCode.QUOTA_EXCEEDED,
                        "Rollback or target-stage revision limit exhausted; no state was changed.",
                        request_id=idempotency_key.root,
                    )
                state["resume_status"] = RunStatus.running.value
                paused = self._next_run(
                    run, status=RunStatus.paused, current_stage=run.current_stage,
                    paused_reason="Rollback or target-stage revision limit exhausted.",
                )
                event = make_event(
                    run_id, paused.version.root, "run.paused.quota",
                    "Rollback quota exhausted; state and event committed without counters or artifacts.",
                    stage=run.current_stage,
                )
                return await self.repository.commit_transition(
                    run_id, run.version.root, paused, [event], {}, lease=lease,
                    idempotency_key=idempotency_key, request_fingerprint=fingerprint,
                    runtime_state=state,
                )
            return await self._commit_manual_rollback_transition(
                run=run, state=state, target_stage=target_stage, lease=lease,
                idempotency_key=idempotency_key, fingerprint=fingerprint,
            )
        finally:
            await self.repository.release_lease(lease)

    async def _matching_artifact(self, review) -> ArtifactRef | None:
        """Resolve persisted lifecycle/revision, not the immutable review-time snapshot alone."""
        snapshot = review.artifact
        stored = await self.artifacts.get_version(
            snapshot.artifact_id, snapshot.version_id
        )
        if stored is None or stored.lifecycle is not ArtifactLifecycle.valid:
            return None
        if (
            stored.revision.root != snapshot.revision.root
            or stored.content_hash.root != snapshot.content_hash.root
        ):
            return None
        return stored

    async def _has_current_pending_review(
        self, run: AgentRun, state: Mapping[str, Any]
    ) -> bool:
        """Only restore waiting_review when its exact review, attempt, and artifact remain durable."""
        pending = state.get("pending_review")
        if run.current_stage is None or not isinstance(pending, Mapping):
            return False
        if pending.get("stage") != run.current_stage.value:
            return False
        review_id = pending.get("review_id")
        artifact_version_id = pending.get("artifact_version_id")
        attempt_id = pending.get("stage_attempt_id")
        if not all(
            isinstance(value, str) and value
            for value in (review_id, artifact_version_id, attempt_id)
        ):
            return False
        attempts = await self.repository.get_attempts(run.run_id)
        attempt = next(
            (item for item in attempts if item.stage_attempt_id.root == attempt_id),
            None,
        )
        if (
            attempt is None
            or attempt.stage is not run.current_stage
            or attempt.status is not AttemptStatus.succeeded
            or attempt.review_id is None
            or attempt.review_id.root != review_id
            or attempt.output_artifact_version_id is None
            or attempt.output_artifact_version_id.root != artifact_version_id
        ):
            return False
        reviews = await self.repository.get_reviews(run.run_id)
        review = next(
            (item for item in reversed(reviews) if item.review_id.root == review_id),
            None,
        )
        if review is None or review.artifact.version_id.root != artifact_version_id:
            return False
        return await self._matching_artifact(review) is not None

    async def _pause_unknown(
        self,
        run: AgentRun,
        state: dict[str, Any],
        lease: LeaseGrant,
        pending: Sequence[InvocationRecord],
        idempotency_key: Identifier,
        fingerprint: str,
    ) -> AgentRun:
        paused = self._next_run(
            run,
            status=RunStatus.paused,
            current_stage=run.current_stage,
            paused_reason="Invocation result unknown; reconcile the provider before any retry.",
        )
        state["resume_status"] = run.status.value
        state["dispatch_unknown"] = sorted(
            {record.invocation_id.root for record in pending}
        )
        event = make_event(
            run.run_id,
            paused.version.root,
            "run.paused.unknown_outcome",
            "A sent call has no durable result; no duplicate dispatch was attempted.",
            stage=run.current_stage,
        )
        return await self.repository.commit_transition(
            run.run_id,
            run.version.root,
            paused,
            [event],
            {},
            lease=lease,
            idempotency_key=idempotency_key,
            request_fingerprint=fingerprint,
            runtime_state=state,
        )
