"""Agent 运行态生命周期管理、澄清交互与配置变更。"""


from __future__ import annotations

import hashlib
from collections.abc import Mapping
from decimal import Decimal
from typing import Any

from gw.agent_runtime.gates import (
    GateState,
)
from gw.agent_runtime.errors import DomainError
from gw.agent_runtime.events import make_event
from gw.agent_runtime.models import (
    AgentRun,
    ArtifactLifecycle,
    AttemptStatus,
    ClarificationQuestion,
    ClarificationRead,
    ConfigSnapshot,
    ErrorCode,
    Identifier,
    RunEvent,
    RunStatus,
    StageAttempt,
    StageId,
)
from gw.agent_runtime.policy import (
    STAGE_INDEX,
    OrchestrationProposal,
)
from gw.agent_runtime.repository import (
    _fingerprint,
)


from gw.agent_runtime.runtime_helpers import (
    MUTATION_ALLOWED_STATES,
    _LeaseSession,
)

class RunLifecycleMixin:
    async def _pause_for_clarification(
        self,
        run: AgentRun,
        state: dict[str, Any],
        proposal: OrchestrationProposal,
        plan_identity: Identifier,
        lease_session: _LeaseSession,
    ) -> AgentRun:
        question = (
            proposal.question.strip() if isinstance(proposal.question, str) else ""
        )
        if not question or len(question) > 2000:
            raise DomainError(
                ErrorCode.VALIDATION_FAILED,
                "A clarification proposal must contain a question of 1–2000 characters.",
                request_id=plan_identity.root,
            )
        question_id = (
            "question:"
            + hashlib.sha256(f"{plan_identity.root}:{question}".encode()).hexdigest()
        )
        question_dto = ClarificationQuestion(question_id=question_id, text=question)
        state["clarification_record"] = {
            "questions": [question_dto.model_dump(mode="json")],
            "answers": {},
            "is_pending": True,
        }
        state["pending_clarification"] = True
        state["resume_status"] = RunStatus.running.value
        self._clear_plan(state)
        paused = self._next_run(
            run,
            status=RunStatus.paused,
            current_stage=run.current_stage,
            paused_reason="The orchestrator needs an authorized user clarification.",
        )
        event = make_event(
            run.run_id,
            paused.version.root,
            "orchestration.clarification.requested",
            "The run paused with a persisted question; an authorized answer resumes the same goal.",
            stage=run.current_stage,
        )
        return await self.repository.commit_transition(
            run.run_id,
            run.version.root,
            paused,
            [event],
            {},
            lease=lease_session.lease,
            idempotency_key=Identifier("clarification-request:" + plan_identity.root),
            request_fingerprint=_fingerprint(
                {
                    "op": "clarification-request",
                    "plan_id": plan_identity.root,
                    "question": question,
                }
            ),
            runtime_state=state,
        )

    async def pause_run(
        self,
        project_id: Identifier,
        run_id: Identifier,
        *,
        expected_version: int,
        idempotency_key: Identifier,
        reason: str = "Paused by an authorized user.",
    ) -> AgentRun:
        fingerprint = _fingerprint(
            {
                "op": "pause",
                "run_id": run_id.root,
                "expected_version": expected_version,
                "reason": reason,
            }
        )
        replay = await self.repository.read_idempotent_result(
            run_id, idempotency_key, fingerprint
        )
        if replay is not None:
            return replay
        lease = await self._claim(run_id)
        try:
            run = await self._read_project_run(project_id, run_id)
            if run.version.root != expected_version:
                raise self._revision_conflict(idempotency_key)
            if run.status not in MUTATION_ALLOWED_STATES["pause"]:
                raise DomainError(
                    ErrorCode.REVISION_CONFLICT,
                    "This run cannot be paused from its current state.",
                    request_id=idempotency_key.root,
                )
            state = await self._state(run_id)
            state["resume_status"] = run.status.value
            paused = self._next_run(
                run,
                status=RunStatus.paused,
                current_stage=run.current_stage,
                paused_reason=reason,
            )
            event = make_event(
                run_id,
                paused.version.root,
                "run.paused",
                "Run pause state and event committed atomically.",
                stage=run.current_stage,
            )
            return await self.repository.commit_transition(
                run_id,
                run.version.root,
                paused,
                [event],
                {},
                lease=lease,
                idempotency_key=idempotency_key,
                request_fingerprint=fingerprint,
                runtime_state=state,
            )
        finally:
            await self.repository.release_lease(lease)

    async def _resolve_resume_target(
        self, run: AgentRun, state: dict[str, Any], idempotency_key: Identifier
    ) -> RunStatus:
        if state.get("pending_clarification"):
            raise DomainError(
                ErrorCode.REVISION_CONFLICT,
                "This run is waiting for the requested clarification; submit answers before resuming.",
                request_id=idempotency_key.root,
            )
        blocked = state.get("blocked_operation")
        if (
            isinstance(blocked, Mapping)
            and blocked.get("code") != ErrorCode.NOT_AUTHORIZED.value
        ):
            raise DomainError(
                ErrorCode.MANUAL_REVIEW_REQUIRED,
                "A failed runtime operation needs a changed configuration or an explicit operator decision before resumption.",
                request_id=idempotency_key.root,
            )
        attempts = await self.repository.get_attempts(run.run_id)
        pending_review_is_current = await self._has_current_pending_review(run, state)
        active_attempt = (
            self._pending_attempt(attempts, state, run.current_stage)
            if run.current_stage
            else None
        )
        prior_stage_attempts = (
            sum(1 for item in attempts if item.stage is run.current_stage)
            if run.current_stage
            else 0
        )
        if (
            run.current_stage is not None
            and active_attempt is None
            and not pending_review_is_current
            and prior_stage_attempts > 0
            and not self.policy.allow_revision(state, run.current_stage)
        ):
            raise DomainError(
                ErrorCode.QUOTA_EXCEEDED,
                "No attempt can be resumed until the captured revision limit is explicitly increased.",
                request_id=idempotency_key.root,
            )
        target = (
            RunStatus.waiting_review
            if pending_review_is_current
            else RunStatus(state.get("resume_status", RunStatus.running.value))
        )
        if target not in {RunStatus.queued, RunStatus.running, RunStatus.waiting_review}:
            target = RunStatus.running
        if target is RunStatus.waiting_review and not pending_review_is_current:
            target = RunStatus.running
        pending_attempt_raw = state.get("pending_attempt_id")
        if not (isinstance(pending_attempt_raw, str) and pending_attempt_raw):
            pending_review_raw = state.get("pending_review")
            if isinstance(pending_review_raw, Mapping):
                pending_attempt_raw = pending_review_raw.get("stage_attempt_id")
        pending_attempt_id = (
            Identifier(pending_attempt_raw)
            if isinstance(pending_attempt_raw, str) and pending_attempt_raw
            else None
        )
        if self.gate_store is not None and pending_attempt_id is not None:
            active_gates = [
                gate
                for gate in self.gate_store.list_for_run(run.run_id)
                if gate.stage_attempt_id == pending_attempt_id
                and gate.state in {GateState.pending, GateState.rolled_back}
            ]
            if active_gates:
                raise DomainError(
                    ErrorCode.MANUAL_REVIEW_REQUIRED,
                    "An active gate requires a decision before this run can resume.",
                    request_id=idempotency_key.root,
                )
        return target

    async def resume_run(
        self,
        project_id: Identifier,
        run_id: Identifier,
        *,
        expected_version: int,
        idempotency_key: Identifier,
    ) -> AgentRun:
        fingerprint = _fingerprint(
            {"op": "resume", "run_id": run_id.root, "expected_version": expected_version}
        )
        replay = await self.repository.read_idempotent_result(run_id, idempotency_key, fingerprint)
        if replay is not None:
            return replay
        lease = await self._claim(run_id)
        try:
            run = await self._read_project_run(project_id, run_id)
            if run.version.root != expected_version:
                raise self._revision_conflict(idempotency_key)
            if run.status not in MUTATION_ALLOWED_STATES["resume"]:
                raise DomainError(
                    ErrorCode.REVISION_CONFLICT,
                    "Only a paused run can be resumed.",
                    request_id=idempotency_key.root,
                )
            if await self.repository.incomplete_invocations(run_id):
                raise DomainError(
                    ErrorCode.OUTCOME_UNKNOWN,
                    "An already-sent invocation remains unresolved; resumption will not resend it.",
                    request_id=idempotency_key.root,
                )
            state = await self._state(run_id)
            target = await self._resolve_resume_target(run, state, idempotency_key)
            resumed = self._next_run(
                run, status=target, current_stage=run.current_stage, paused_reason=None
            )
            state["resume_status"] = target.value
            event = make_event(
                run_id,
                resumed.version.root,
                "run.resumed",
                "Run resumed from durable business state without resetting counters or configuration.",
                stage=run.current_stage,
            )
            return await self.repository.commit_transition(
                run_id,
                run.version.root,
                resumed,
                [event],
                {},
                lease=lease,
                idempotency_key=idempotency_key,
                request_fingerprint=fingerprint,
                runtime_state=state,
            )
        finally:
            await self.repository.release_lease(lease)

    async def read_clarifications(self, run_id: Identifier) -> ClarificationRead:
        state = await self._state(run_id)
        record = state.get("clarification_record")
        if not isinstance(record, Mapping):
            return ClarificationRead(questions=[], answers={}, is_pending=False)
        return ClarificationRead(
            questions=[
                ClarificationQuestion.model_validate(item)
                for item in record.get("questions", [])
            ],
            answers=dict(record.get("answers", {})),
            is_pending=bool(record.get("is_pending", False)),
        )

    @staticmethod
    def _validate_clarification_answers(
        state: dict[str, Any], answers: Mapping[str, str], idempotency_key: Identifier
    ) -> tuple[list[ClarificationQuestion], dict[str, str]]:
        record = state.get("clarification_record")
        if (
            not state.get("pending_clarification")
            or not isinstance(record, Mapping)
            or not record.get("is_pending")
        ):
            raise DomainError(
                ErrorCode.REVISION_CONFLICT,
                "The run has no pending clarification question.",
                request_id=idempotency_key.root,
            )
        questions = [
            ClarificationQuestion.model_validate(item) for item in record.get("questions", [])
        ]
        expected_ids = {item.question_id for item in questions}
        if set(answers) != expected_ids or any(
            not isinstance(value, str) or not value.strip() for value in answers.values()
        ):
            raise DomainError(
                ErrorCode.VALIDATION_FAILED,
                "Answer every pending clarification exactly once with non-empty text.",
                request_id=idempotency_key.root,
            )
        return questions, {key: value.strip() for key, value in answers.items()}

    async def submit_clarification(
        self,
        project_id: Identifier,
        run_id: Identifier,
        *,
        expected_version: int,
        idempotency_key: Identifier,
        actor_id: Identifier,
        answers: Mapping[str, str],
    ) -> AgentRun:
        fingerprint = _fingerprint(
            {
                "op": "submit-clarification",
                "project_id": project_id.root,
                "run_id": run_id.root,
                "expected_version": expected_version,
                "actor_id": actor_id.root,
                "answers": dict(sorted(answers.items())),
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
            if run.status is not RunStatus.paused:
                raise DomainError(
                    ErrorCode.REVISION_CONFLICT,
                    "Clarification answers are accepted only while the run is paused for clarification.",
                    request_id=idempotency_key.root,
                )
            state = await self._state(run_id)
            questions, saved_answers = self._validate_clarification_answers(
                state, answers, idempotency_key
            )
            state["clarification_record"] = {
                "questions": [item.model_dump(mode="json") for item in questions],
                "answers": saved_answers,
                "is_pending": False,
            }
            state["last_clarification"] = state["clarification_record"]
            state["clarification_answers"] = {
                **state.get("clarification_answers", {}),
                **saved_answers,
            }
            state.pop("pending_clarification", None)
            self._clear_plan(state)
            state["resume_status"] = RunStatus.running.value
            resumed = self._next_run(
                run, status=RunStatus.running, current_stage=run.current_stage, paused_reason=None
            )
            event = make_event(
                run_id,
                resumed.version.root,
                "clarification.answered",
                "Authorized answers were persisted with the run transition; orchestration can continue from the same goal.",
                stage=run.current_stage,
            )
            return await self.repository.commit_transition(
                run_id,
                run.version.root,
                resumed,
                [event],
                {},
                lease=lease,
                idempotency_key=idempotency_key,
                request_fingerprint=fingerprint,
                runtime_state=state,
            )
        finally:
            await self.repository.release_lease(lease)

    async def _reset_state_for_revalidation(
        self,
        *,
        run: AgentRun,
        state: dict[str, Any],
        profile: ConfigSnapshot,
        applied_payload: dict[str, Any],
    ) -> tuple[AgentRun, list[StageAttempt], list[Identifier], RunEvent]:
        run_id = run.run_id
        all_attempts = await self.repository.get_attempts(run_id)
        generated_versions = {
            item.output_artifact_version_id.root
            for item in all_attempts
            if item.output_artifact_version_id is not None and item.stage.value in STAGE_INDEX
        }
        generated_versions.update(state.get("current_artifacts_by_stage", {}).values())
        generated_versions.update(state.get("released_versions", []))
        stored_artifacts = {
            item.version_id.root: item for item in await self.artifacts.list_run_artifacts(run_id)
        }
        stale_refs = [
            stored_artifacts[version].version_id
            for version in sorted(generated_versions)
            if version in stored_artifacts
            and stored_artifacts[version].lifecycle is ArtifactLifecycle.valid
        ]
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
        ]
        state["current_artifacts_by_stage"] = {}
        state["released_versions"] = []
        state["resume_status"] = RunStatus.running.value
        for key in (
            "pending_review",
            "human_revision_feedback",
            "human_revision_feedback_stage",
            "pending_attempt_id",
            "pending_attempt_fingerprint",
            "pending_plan_id",
            "pending_plan_input",
            "pending_plan_scope_hash",
            "pending_plan_proposal",
            "pending_plan_fingerprint",
            "blocked_plan_id",
            "blocked_operation",
        ):
            state.pop(key, None)
        next_run = self._next_run(
            run,
            status=RunStatus.paused,
            current_stage=StageId.brief,
            paused_reason=run.paused_reason,
            config_snapshot_id=profile.config_snapshot_id,
        )
        applied_payload["effective_from_version"] = next_run.version.root
        applied = ConfigSnapshot.model_validate(applied_payload)
        state["config_snapshot_id"] = applied.config_snapshot_id.root
        state["config_snapshot"] = applied.model_dump(mode="json")
        event = make_event(
            run_id,
            next_run.version.root,
            "config.revalidation.required",
            "Scoring or generation rules changed; old artifacts were staled and work restarts at brief under the new snapshot.",
            stage=StageId.brief,
            artifact_version_ids=stale_refs,
        )
        return next_run, attempts_to_update, stale_refs, event

    async def _validate_apply_configuration_target(
        self,
        *,
        project_id: Identifier,
        run_id: Identifier,
        expected_version: int,
        idempotency_key: Identifier,
        profile: ConfigSnapshot,
    ) -> tuple[AgentRun, dict[str, Any], bool, bool]:
        run = await self._read_project_run(project_id, run_id)
        if run.version.root != expected_version:
            raise self._revision_conflict(idempotency_key)
        if run.status not in MUTATION_ALLOWED_STATES["apply_configuration"]:
            raise DomainError(
                ErrorCode.REVISION_CONFLICT,
                "Configuration can only be explicitly applied to a paused run.",
                request_id=idempotency_key.root,
            )
        state = await self._state(run_id)
        if await self.repository.incomplete_invocations(run_id):
            raise DomainError(
                ErrorCode.OUTCOME_UNKNOWN,
                "Configuration cannot supersede an invocation with an unresolved provider outcome.",
                request_id=idempotency_key.root,
            )
        current = self._active_config(state)
        if profile.config_snapshot_id.root == run.config_snapshot_id.root and profile != current:
            raise DomainError(
                ErrorCode.VALIDATION_FAILED,
                "A changed configuration must use a new immutable snapshot id.",
                request_id=idempotency_key.root,
            )
        scoring_changed = (
            current.scoring_rule_version.root != profile.scoring_rule_version.root
            or Decimal(str(current.pass_score)) != Decimal(str(profile.pass_score))
            or current.stage_score_weights != profile.stage_score_weights
        )
        generation_changed = (
            current.model_ref != profile.model_ref or current.prompt_refs != profile.prompt_refs
        )
        return run, state, scoring_changed, generation_changed

    async def apply_configuration(
        self,
        project_id: Identifier,
        run_id: Identifier,
        *,
        expected_version: int,
        idempotency_key: Identifier,
        profile: ConfigSnapshot,
    ) -> AgentRun:
        fingerprint = _fingerprint(
            {
                "op": "apply-config", "run_id": run_id.root,
                "expected_version": expected_version, "profile": profile.model_dump(mode="json"),
            }
        )
        replay = await self.repository.read_idempotent_result(run_id, idempotency_key, fingerprint)
        if replay is not None:
            return replay
        profile = self.policy.resolve_config(profile)
        lease = await self._claim(run_id)
        try:
            run, state, scoring_changed, generation_changed = (
                await self._validate_apply_configuration_target(
                    project_id=project_id, run_id=run_id, expected_version=expected_version,
                    idempotency_key=idempotency_key, profile=profile,
                )
            )
            next_run = self._next_run(run, config_snapshot_id=profile.config_snapshot_id)
            applied_payload = profile.model_dump(mode="json")
            applied_payload["effective_from_version"] = next_run.version.root
            applied = ConfigSnapshot.model_validate(applied_payload)
            state["config_snapshot_id"] = applied.config_snapshot_id.root
            state["config_snapshot"] = applied.model_dump(mode="json")
            state["mode"] = applied.mode.value
            self._clear_plan(state)
            state.pop("blocked_plan_id", None)
            state.pop("blocked_operation", None)
            events = [
                make_event(
                    run_id, next_run.version.root, "config.applied",
                    "A validated immutable configuration snapshot was explicitly applied while paused.",
                    stage=run.current_stage,
                )
            ]
            attempts_to_update: list[StageAttempt] = []
            stale_refs: list[Identifier] = []
            if scoring_changed or generation_changed:
                next_run, attempts_to_update, stale_refs, reval_event = (
                    await self._reset_state_for_revalidation(
                        run=run, state=state, profile=profile, applied_payload=applied_payload
                    )
                )
                events.append(reval_event)
            return await self.repository.commit_transition(
                run_id, run.version.root, next_run, events, {}, lease=lease,
                idempotency_key=idempotency_key, request_fingerprint=fingerprint,
                runtime_state=state, attempts=attempts_to_update, stale_version_ids=stale_refs,
            )
        finally:
            await self.repository.release_lease(lease)
