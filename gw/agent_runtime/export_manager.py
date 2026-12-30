"""Agent 已批准产物导出、发布证据校验与事件查询。"""


from __future__ import annotations

import hashlib
from collections.abc import Mapping
from decimal import Decimal, InvalidOperation
from typing import Any

from gw.agent_runtime.errors import DomainError
from gw.agent_runtime.events import make_event
from gw.agent_runtime.models import (
    AgentRun,
    ArtifactRef,
    AttemptKind,
    AttemptStatus,
    ErrorCode,
    Identifier,
    ReviewConclusion,
    ReviewRecord,
    RunEvent,
    RunStatus,
    StageAttempt,
    StageId,
    TextExportFormat,
)
from gw.agent_runtime.ports import (
    ExportPayload,
    ExportRejected,
)
from gw.agent_runtime.runtime_helpers import (
    _LeaseSession,
    _ReleasedReviewEvidence,
)


class ExportManagerMixin:
    async def export_approved_artifact(
        self, run_id: Identifier, review_id: Identifier, artifact_version_id: Identifier
    ) -> bytes:
        state = await self._state(run_id)
        reviews = await self.repository.get_reviews(run_id)
        review = next(
            (
                item
                for item in reversed(reviews)
                if item.review_id.root == review_id.root
                and item.artifact.version_id.root == artifact_version_id.root
            ),
            None,
        )
        if review is None or not review.program_validation_passed:
            raise DomainError(
                ErrorCode.ARTIFACT_STALE,
                "Only a current program-valid reviewed artifact can be exported.",
                request_id=run_id.root,
            )
        current_artifact = await self._matching_artifact(review)
        if current_artifact is None:
            raise DomainError(
                ErrorCode.ARTIFACT_STALE,
                "The reviewed artifact lifecycle or revision is stale.",
                request_id=run_id.root,
            )
        current = self._active_config(state)
        is_current = (
            artifact_version_id.root
            in state.get("current_artifacts_by_stage", {}).values()
        )
        exact_score = Decimal(review.overall_score_decimal or str(review.overall_score))
        if (
            self.policy.registered_rule_version is not None
            and review.rule_version.root != current.scoring_rule_version.root
        ):
            raise DomainError(
                ErrorCode.ARTIFACT_STALE,
                "The review used a scoring rule that is not current for this run.",
                request_id=run_id.root,
            )
        if not is_current:
            raise DomainError(
                ErrorCode.ARTIFACT_STALE,
                "The reviewed artifact is historical or no longer current.",
                request_id=run_id.root,
            )
        if state.get("mode") == "automatic":
            if (
                review.conclusion is not ReviewConclusion.pass_
                or exact_score < Decimal(str(current.pass_score))
                or artifact_version_id.root not in state.get("released_versions", [])
            ):
                raise DomainError(
                    ErrorCode.MANUAL_REVIEW_REQUIRED,
                    "The exact artifact version has not passed its current automatic release gate.",
                    request_id=run_id.root,
                )
        elif not await self.repository.is_approved(
            run_id, review_id, artifact_version_id
        ):
            raise DomainError(
                ErrorCode.MANUAL_REVIEW_REQUIRED,
                "The exact review and artifact version do not have an effective approval.",
                request_id=run_id.root,
            )
        content = await self.artifacts.read_content(
            review.artifact.artifact_id, review.artifact.version_id
        )
        if content is None:
            raise DomainError(
                ErrorCode.ARTIFACT_STALE,
                "The artifact body is no longer available.",
                request_id=run_id.root,
            )
        return content.encode("utf-8")

    async def export_reviewed_artifact(
        self,
        run_id: Identifier,
        review_id: Identifier,
        artifact_version_id: Identifier,
        format: TextExportFormat,
    ) -> ExportPayload:
        """Build a domain export only after the runtime proves exact release authority."""
        if self.artifact_exporter is None:
            raise DomainError(
                ErrorCode.CAPABILITY_UNSUPPORTED,
                "No business export capability is registered.",
                request_id=run_id.root,
            )
        evidence = await self._resolve_released_review_evidence(
            run_id, review_id, artifact_version_id
        )
        payload = await self.artifact_exporter.export(
            evidence.artifact,
            evidence.content,
            evidence.review,
            is_current=True,
            release=True,
            approval=evidence.approval,
            format=format,
        )
        if (
            payload.artifact_version_id.root != artifact_version_id.root
            or payload.review_id.root != review_id.root
        ):
            raise DomainError(
                ErrorCode.VALIDATION_FAILED,
                "The export capability returned a payload bound to a different artifact or review.",
                request_id=run_id.root,
            )
        return payload

    async def export_formats_for_review(
        self,
        run_id: Identifier,
        review_id: Identifier,
        artifact_version_id: Identifier,
    ) -> tuple[TextExportFormat, ...]:
        """Report formats without invoking the serializer or weakening its gate."""
        resolver = getattr(
            self.artifact_exporter, "supported_formats_for_content", None
        )
        if resolver is None:
            return ()

        try:
            evidence = await self._resolve_released_review_evidence(
                run_id, review_id, artifact_version_id
            )
        except DomainError:
            return ()

        matching_attempts = [
            attempt
            for attempt in await self.repository.get_attempts(run_id)
            if attempt.run_id.root == run_id.root
            and attempt.status is AttemptStatus.succeeded
            and attempt.review_id is not None
            and attempt.review_id.root == review_id.root
            and attempt.output_artifact_version_id is not None
            and attempt.output_artifact_version_id.root == artifact_version_id.root
        ]
        if len(matching_attempts) != 1:
            return ()
        try:
            return tuple(
                resolver(
                    evidence.content,
                    expected_stage=matching_attempts[0].stage,
                )
            )
        except ExportRejected:
            return ()

    @staticmethod
    def _validate_review_exact_score(review: ReviewRecord, run_id: Identifier) -> Decimal:
        if not review.program_validation_passed or review.overall_score_decimal is None:
            raise DomainError(
                ErrorCode.ARTIFACT_STALE,
                "Only a program-valid review with an exact persisted score can be exported.",
                request_id=run_id.root,
            )
        try:
            exact_score = Decimal(review.overall_score_decimal)
        except (InvalidOperation, ValueError, TypeError) as exc:
            raise DomainError(
                ErrorCode.ARTIFACT_STALE,
                "The exact persisted review score is invalid.",
                request_id=run_id.root,
            ) from exc
        if not exact_score.is_finite() or exact_score < 0 or exact_score > 10:
            raise DomainError(
                ErrorCode.ARTIFACT_STALE,
                "The exact persisted review score is outside the supported range.",
                request_id=run_id.root,
            )
        return exact_score

    async def _verify_released_approval_and_content(
        self,
        *,
        run_id: Identifier,
        review_id: Identifier,
        artifact_version_id: Identifier,
        review: ReviewRecord,
        exact_score: Decimal,
        current_artifact: ArtifactRef,
        state: dict[str, Any],
    ) -> _ReleasedReviewEvidence:
        approval = await self.repository.get_approval_for_artifact(
            run_id, review_id, artifact_version_id
        )
        active_config = self._active_config(state)
        if (
            self.policy.registered_rule_version is not None
            and review.rule_version.root != active_config.scoring_rule_version.root
        ):
            raise DomainError(
                ErrorCode.ARTIFACT_STALE,
                "The review used a scoring rule that is not current for this run.",
                request_id=run_id.root,
            )
        if artifact_version_id.root not in state.get("current_artifacts_by_stage", {}).values():
            raise DomainError(
                ErrorCode.ARTIFACT_STALE,
                "The reviewed artifact is historical or no longer current.",
                request_id=run_id.root,
            )
        approval_matches = bool(
            approval is not None
            and approval.run_id.root == run_id.root
            and approval.review_id.root == review_id.root
            and approval.artifact_version_id.root == artifact_version_id.root
            and approval.decision.value in {"approve", "override"}
        )
        if state.get("mode") == "automatic":
            released = (
                artifact_version_id.root in state.get("released_versions", [])
                and review.conclusion is ReviewConclusion.pass_
                and exact_score >= Decimal(str(active_config.pass_score))
            )
            approval = None
        else:
            released = state.get("mode") == "approval" and approval_matches
        if not released:
            raise DomainError(
                ErrorCode.MANUAL_REVIEW_REQUIRED,
                "The exact review and artifact version have not been released.",
                request_id=run_id.root,
            )
        content = await self.artifacts.read_content(
            current_artifact.artifact_id, current_artifact.version_id
        )
        if (
            content is None
            or hashlib.sha256(content.encode("utf-8")).hexdigest()
            != current_artifact.content_hash.root
        ):
            raise DomainError(
                ErrorCode.ARTIFACT_STALE,
                "The exact artifact body is unavailable or failed its immutable hash check.",
                request_id=run_id.root,
            )
        return _ReleasedReviewEvidence(
            review=review, artifact=current_artifact, approval=approval, content=content
        )

    async def _resolve_released_review_evidence(
        self,
        run_id: Identifier,
        review_id: Identifier,
        artifact_version_id: Identifier,
    ) -> _ReleasedReviewEvidence:
        """Resolve the shared exact-version gate used by export and capability reads."""
        reviews = await self.repository.get_reviews(run_id)
        review = next(
            (
                item
                for item in reversed(reviews)
                if item.run_id.root == run_id.root
                and item.review_id.root == review_id.root
                and item.artifact.version_id.root == artifact_version_id.root
            ),
            None,
        )
        if review is None:
            raise DomainError(
                ErrorCode.ARTIFACT_STALE,
                "The requested review does not bind to this artifact version.",
                request_id=run_id.root,
            )
        exact_score = self._validate_review_exact_score(review, run_id)
        current_artifact = await self._matching_artifact(review)
        if current_artifact is None:
            raise DomainError(
                ErrorCode.ARTIFACT_STALE,
                "The reviewed artifact lifecycle or revision is stale.",
                request_id=run_id.root,
            )
        state = await self._state(run_id)
        return await self._verify_released_approval_and_content(
            run_id=run_id,
            review_id=review_id,
            artifact_version_id=artifact_version_id,
            review=review,
            exact_score=exact_score,
            current_artifact=current_artifact,
            state=state,
        )

    async def list_events(
        self, run_id: Identifier, cursor: Identifier | None = None, limit: int = 100
    ):
        return await self.repository.read_events(run_id, cursor, limit)

    def _evaluate_stage_gate_outcome(
        self,
        *,
        run: AgentRun,
        state: dict[str, Any],
        stage: StageId,
        attempt: StageAttempt,
        attempts: list[StageAttempt],
        artifact: ArtifactRef,
        review: Any,
        gate: Any,
    ) -> tuple[dict[str, Any], RunStatus, StageId | None, str | None, list[StageAttempt], list[RunEvent]]:
        run_id = run.run_id
        completed_attempt = attempt.model_copy(
            update={
                "status": AttemptStatus.succeeded,
                "output_artifact_version_id": artifact.version_id,
                "review_id": review.review_id,
            }
        )
        state.pop("pending_attempt_id", None)
        state.pop("pending_attempt_fingerprint", None)
        self._clear_plan(state)
        records: list[StageAttempt] = [completed_attempt]
        events: list[RunEvent] = [
            make_event(
                run_id, run.version.root + 1, "review.completed",
                "Exact artifact version received a program-computed review.",
                stage=stage, stage_attempt_id=attempt.stage_attempt_id,
                artifact_version_ids=[artifact.version_id], review_id=review.review_id,
            )
        ]
        mode = state.get("mode", "automatic")
        if gate.gate.value == "pass":
            next_status, next_stage, extra = self._evaluate_stage_pass_outcome(
                run=run, state=state, stage=stage, attempt=attempt,
                artifact=artifact, review=review, mode=mode,
            )
            events.append(extra)
            return state, next_status, next_stage, None, records, events
        state, next_status, paused_reason, extra_attempt, extra_event = (
            self._evaluate_stage_fail_outcome(
                run=run, state=state, stage=stage, attempt=attempt,
                attempts=attempts, artifact=artifact, review=review, gate=gate, mode=mode,
            )
        )
        if extra_attempt is not None:
            records.append(extra_attempt)
        events.append(extra_event)
        return state, next_status, stage, paused_reason, records, events

    def _evaluate_stage_pass_outcome(
        self,
        *,
        run: AgentRun,
        state: dict[str, Any],
        stage: StageId,
        attempt: StageAttempt,
        artifact: ArtifactRef,
        review: Any,
        mode: str,
    ) -> tuple[RunStatus, StageId | None, RunEvent]:
        if mode == "approval":
            state["pending_review"] = {
                "stage": stage.value,
                "review_id": review.review_id.root,
                "artifact_version_id": artifact.version_id.root,
                "stage_attempt_id": attempt.stage_attempt_id.root,
            }
            next_status, next_stage = RunStatus.waiting_review, stage
            event_type = "run.waiting_review"
            summary = "A passing artifact is waiting for exact-version human approval."
        else:
            state.setdefault("current_artifacts_by_stage", {})[stage.value] = (
                artifact.version_id.root
            )
            state.setdefault("released_versions", []).append(artifact.version_id.root)
            next_stage = self.policy.next_stage(stage)
            next_status = RunStatus.succeeded if next_stage is None else RunStatus.running
            event_type = "stage.gate.passed"
            summary = "Program validation and score gate passed for this exact artifact version."
        return (
            next_status,
            next_stage,
            make_event(
                run.run_id, run.version.root + 1, event_type, summary,
                stage=stage, stage_attempt_id=attempt.stage_attempt_id,
                artifact_version_ids=[artifact.version_id], review_id=review.review_id,
            ),
        )

    def _evaluate_stage_fail_outcome(
        self,
        *,
        run: AgentRun,
        state: dict[str, Any],
        stage: StageId,
        attempt: StageAttempt,
        attempts: list[StageAttempt],
        artifact: ArtifactRef,
        review: Any,
        gate: Any,
        mode: str,
    ) -> tuple[dict[str, Any], RunStatus, str | None, StageAttempt | None, RunEvent]:
        run_id = run.run_id
        if mode == "approval" and gate.program_validation_passed:
            state["pending_review"] = {
                "stage": stage.value,
                "review_id": review.review_id.root,
                "artifact_version_id": artifact.version_id.root,
                "stage_attempt_id": attempt.stage_attempt_id.root,
            }
            return (
                state, RunStatus.waiting_review, None, None,
                make_event(
                    run_id, run.version.root + 1, "run.waiting_review",
                    "Program checks passed but the low score requires a human revision or override decision.",
                    stage=stage, stage_attempt_id=attempt.stage_attempt_id,
                    artifact_version_ids=[artifact.version_id], review_id=review.review_id,
                ),
            )
        if self.policy.allow_revision(state, stage):
            state = self.policy.add_revision(state, stage)
            revision_attempt = self._queued_attempt(
                run_id, stage, attempts, state,
                kind=AttemptKind.revision, input_ids=self._input_version_ids(state),
            )
            state["pending_attempt_id"] = revision_attempt.stage_attempt_id.root
            return (
                state, RunStatus.running, None, revision_attempt,
                make_event(
                    run_id, run.version.root + 1, "attempt.queued.revision",
                    "A bounded revision attempt was queued after a failed gate; its counter was consumed atomically.",
                    stage=stage, stage_attempt_id=revision_attempt.stage_attempt_id,
                    artifact_version_ids=[artifact.version_id], review_id=review.review_id,
                ),
            )
        state["resume_status"] = RunStatus.running.value
        return (
            state, RunStatus.paused,
            "Stage revision limit exhausted; human action is required.", None,
            make_event(
                run_id, run.version.root + 1, "run.paused.quota",
                "Revision limit exhausted; no further attempt or artifact was created.",
                stage=stage, stage_attempt_id=attempt.stage_attempt_id,
                artifact_version_ids=[artifact.version_id], review_id=review.review_id,
            ),
        )

    async def _finalize_stage_review_commit(
        self,
        *,
        project_id: Identifier,
        run: AgentRun,
        state: dict[str, Any],
        stage: StageId,
        attempt: StageAttempt,
        attempts: list[StageAttempt],
        actor_id: Identifier,
        writer_role: str,
        reviewer_role: str,
        plan_identity: Identifier | None,
        runtime_context: Mapping[str, Any],
        artifact: ArtifactRef,
        review: Any,
        gate: Any,
        idempotency_key: Identifier,
        result_key: Identifier,
        operation_fingerprint: str,
        lease_session: _LeaseSession,
    ) -> AgentRun:
        run_id = run.run_id
        state, next_status, next_stage, paused_reason, records, events = (
            self._evaluate_stage_gate_outcome(
                run=run, state=state, stage=stage, attempt=attempt, attempts=attempts,
                artifact=artifact, review=review, gate=gate,
            )
        )
        await self._revalidate_stage_review_commit(
            run_id=run_id, attempt=attempt, artifact=artifact, review=review,
            runtime_context=runtime_context, writer_role=writer_role,
            reviewer_role=reviewer_role, plan_identity=plan_identity,
        )
        state.pop("human_revision_feedback", None)
        state.pop("human_revision_feedback_stage", None)
        next_run = self._next_run(
            run, status=next_status, current_stage=next_stage, paused_reason=paused_reason
        )
        stage_released = (
            gate.gate.value == "pass"
            and next_status in {RunStatus.running, RunStatus.succeeded}
            and isinstance(state.get("current_artifacts_by_stage"), Mapping)
            and state["current_artifacts_by_stage"].get(stage.value) == artifact.version_id.root
        )
        result = await self.repository.commit_transition(
            run_id, run.version.root, next_run, events, {},
            lease=lease_session.lease, idempotency_key=result_key,
            request_fingerprint=operation_fingerprint, runtime_state=state,
            attempts=records, reviews=[review],
        )
        if stage_released:
            result = await self._record_released_stage_capabilities(
                project_id=project_id, run_id=run_id, stage=stage, attempt=attempt,
                actor_id=actor_id, artifact=artifact, review=review, gate=gate,
                result=result, idempotency_key=idempotency_key, lease_session=lease_session,
            )
        if self.checkpoints is not None:
            await self.checkpoints.save(
                run_id,
                {
                    "run_version": result.version.root,
                    "status": result.status.value,
                    "stage": result.current_stage.value if result.current_stage else None,
                    "attempt_id": attempt.stage_attempt_id.root,
                    "artifact_version_id": artifact.version_id.root,
                    "review_id": review.review_id.root,
                    "gate": gate.gate.value,
                },
                lease=lease_session.lease,
            )
        return result
