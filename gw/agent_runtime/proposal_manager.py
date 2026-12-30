"""Agent 编排提案校验、能力选择与回滚提案分发。"""


from __future__ import annotations

import hashlib
from collections.abc import Mapping
from typing import Any

from gw.agent_runtime.errors import DomainError
from gw.agent_runtime.events import make_event
from gw.agent_runtime.models import (
    AgentRun,
    ArtifactLifecycle,
    ArtifactRef,
    AttemptKind,
    AttemptStatus,
    ConfigSnapshot,
    ErrorCode,
    Identifier,
    RunStatus,
    StageAttempt,
    StageId,
)
from gw.agent_runtime.policy import (
    ORCHESTRATION_ACTIONS,
    STAGE_INDEX,
    OrchestrationProposal,
)
from gw.agent_runtime.repository import (
    _fingerprint,
)
from gw.agent_runtime.runtime_helpers import (
    _PROPOSAL_ABSOLUTE_PATH,
    _PROPOSAL_CREDENTIAL_VALUE,
    ProposedAction,
    _LeaseSession,
)


class ProposalManagerMixin:
    @staticmethod
    def _validate_orchestration_proposal(
        proposal: Any, run_id: Identifier
    ) -> OrchestrationProposal:
        """持久化前再次校验不可信规划结果的类型与字段。"""
        if (
            not isinstance(proposal, OrchestrationProposal)
            or not isinstance(proposal.action, str)
            or proposal.action not in ORCHESTRATION_ACTIONS
            or (
                proposal.capability is not None
                and not isinstance(proposal.capability, str)
            )
            or (
                proposal.target_stage is not None
                and not isinstance(proposal.target_stage, StageId)
            )
            or (
                proposal.question is not None
                and not isinstance(proposal.question, str)
            )
            or any(
                _PROPOSAL_ABSOLUTE_PATH.search(value)
                or _PROPOSAL_CREDENTIAL_VALUE.search(value)
                for value in (proposal.capability, proposal.question)
                if isinstance(value, str)
            )
            or (
                proposal.action == "clarify"
                and (proposal.question is None or not proposal.question.strip())
            )
        ):
            raise DomainError(
                ErrorCode.VALIDATION_FAILED,
                "The planner output did not match the registered action contract.",
                request_id=run_id.root,
            )
        return proposal

    @staticmethod
    def _proposal_payload(proposal: OrchestrationProposal) -> dict[str, Any]:
        return {
            "action": proposal.action,
            "capability": proposal.capability,
            "target_stage": proposal.target_stage.value
            if proposal.target_stage is not None
            else None,
            "question": proposal.question,
        }

    @staticmethod
    def _proposal_from_payload(
        payload: Mapping[str, Any], run_id: Identifier
    ) -> OrchestrationProposal:
        action = payload.get("action")
        if not isinstance(action, str) or action not in ORCHESTRATION_ACTIONS:
            raise DomainError(
                ErrorCode.VALIDATION_FAILED,
                "The persisted planner action is invalid.",
                request_id=run_id.root,
            )
        target = payload.get("target_stage")
        target_stage: StageId | None = None
        if target is not None:
            # 持久态可能损坏或残留旧枚举值：一律收口为 DomainError，不抛裸 ValueError。
            if not isinstance(target, str):
                raise DomainError(
                    ErrorCode.VALIDATION_FAILED,
                    "The persisted planner target stage is invalid.",
                    request_id=run_id.root,
                )
            try:
                target_stage = StageId(target)
            except ValueError as exc:
                raise DomainError(
                    ErrorCode.VALIDATION_FAILED,
                    "The persisted planner target stage is invalid.",
                    request_id=run_id.root,
                ) from exc
        capability = payload.get("capability")
        if capability is not None and not isinstance(capability, str):
            raise DomainError(
                ErrorCode.VALIDATION_FAILED,
                "The persisted planner capability is invalid.",
                request_id=run_id.root,
            )
        question = payload.get("question")
        if question is not None and not isinstance(question, str):
            raise DomainError(
                ErrorCode.VALIDATION_FAILED,
                "The persisted planner question is invalid.",
                request_id=run_id.root,
            )
        proposal = OrchestrationProposal(
            action=action,
            capability=capability,
            target_stage=target_stage,
            question=question,
        )
        return ProposalManagerMixin._validate_orchestration_proposal(proposal, run_id)

    @staticmethod
    def _proposed_action_from_proposal(
        proposal: OrchestrationProposal,
    ) -> ProposedAction | None:
        """T6a 规划提案进入 T6b 分发层的唯一转化边界。

        只有 ``select_capability`` 会转化为可分发的能力提案（角色提案）；
        ``clarify`` / ``create`` / ``review`` / ``revise`` / ``rollback`` 均属阶段图
        动作，显式返回 ``None``，不得进入 ``dispatch_proposal``。工具与角色的门禁
        派发统一在 T6 收口时经此边界接入。
        """
        if proposal.action != "select_capability" or not proposal.capability:
            return None
        return ProposedAction(
            kind="role",
            capability=proposal.capability,
            arguments={},
        )

    @staticmethod
    def _clear_plan(state: dict[str, Any]) -> None:
        for key in (
            "pending_plan_id",
            "pending_plan_input",
            "pending_plan_source_ids",
            "pending_plan_scope_hash",
            "pending_plan_proposal",
            "pending_plan_fingerprint",
        ):
            state.pop(key, None)

    async def _existing_attempt_candidate(
        self, attempt: StageAttempt
    ) -> tuple[ArtifactRef, str] | None:
        version_id = attempt.output_artifact_version_id
        if version_id is None:
            return None
        artifact = next(
            (
                item
                for item in await self.artifacts.list_run_artifacts(attempt.run_id)
                if item.version_id.root == version_id.root
            ),
            None,
        )
        if artifact is None or artifact.lifecycle is not ArtifactLifecycle.valid:
            raise DomainError(
                ErrorCode.ARTIFACT_STALE,
                "The pending attempt's saved candidate is no longer valid.",
                request_id=attempt.stage_attempt_id.root,
            )
        if any(
            ref.version_id.root
            not in {item.root for item in attempt.input_artifact_version_ids}
            for ref in artifact.source_refs
        ):
            raise DomainError(
                ErrorCode.ARTIFACT_STALE,
                "The candidate source references do not match its owning attempt.",
                request_id=version_id.root,
            )
        content = await self.artifacts.read_content(
            artifact.artifact_id, artifact.version_id
        )
        if (
            content is None
            or hashlib.sha256(content.encode("utf-8")).hexdigest()
            != artifact.content_hash.root
        ):
            raise DomainError(
                ErrorCode.ARTIFACT_STALE,
                "The pending candidate content failed its durable hash check.",
                request_id=version_id.root,
            )
        return artifact, content

    async def _validate_selected_writer(
        self,
        capability: str | None,
        actor_id: Identifier,
        project_id: Identifier,
        run_id: Identifier,
        stage: StageId,
        config: ConfigSnapshot,
        lease_session: _LeaseSession,
    ) -> str:
        if not capability:
            raise DomainError(
                ErrorCode.VALIDATION_FAILED,
                "A select_capability proposal must name a writer capability.",
                request_id=run_id.root,
            )
        registration = self.registry.get_role(capability)
        if not registration.stage_writer:
            raise DomainError(
                ErrorCode.CAPABILITY_UNSUPPORTED,
                "The selected capability is not registered as a stage writer.",
                request_id=capability,
            )
        if not await self._execution_is_authorized(project_id, actor_id, run_id):
            raise DomainError(
                ErrorCode.NOT_AUTHORIZED,
                "The trusted identity adapter revoked this run's execute permission.",
                request_id=actor_id.root,
            )
        if not await self.registry.authorizer(
            actor_id, registration.required_permissions
        ):
            raise DomainError(
                ErrorCode.NOT_AUTHORIZED,
                "The actor is no longer authorized for the selected writer capability.",
                request_id=actor_id.root,
            )
        await lease_session.assert_valid()
        run = await self.repository.read_run_by_id(run_id)
        if (
            run is None
            or run.status is not RunStatus.running
            or run.current_stage is not stage
            or run.config_snapshot_id.root != config.config_snapshot_id.root
        ):
            raise DomainError(
                ErrorCode.REVISION_CONFLICT,
                "The run changed while the selected capability was being authorized.",
                request_id=run_id.root,
            )
        return capability

    async def _resolve_rollback_review(
        self,
        *,
        run: AgentRun,
        stage: StageId,
        proposal: OrchestrationProposal,
        plan_identity: Identifier,
    ) -> tuple[list[StageAttempt], Any]:
        if (
            proposal.target_stage is None
            or STAGE_INDEX[proposal.target_stage.value] >= STAGE_INDEX[stage.value]
        ):
            raise DomainError(
                ErrorCode.VALIDATION_FAILED,
                "Automatic rollback must target a strictly earlier stage.",
                request_id=plan_identity.root,
            )
        attempts = await self.repository.get_attempts(run.run_id)
        stage_attempts = [
            item for item in attempts if item.stage is stage and item.review_id is not None
        ]
        prior_review_id = stage_attempts[-1].review_id if stage_attempts else None
        reviews = await self.repository.get_reviews(run.run_id)
        review = next(
            (
                item
                for item in reversed(reviews)
                if prior_review_id and item.review_id.root == prior_review_id.root
            ),
            None,
        )
        if review is None or not isinstance(review.rollback_proposal, Mapping):
            raise DomainError(
                ErrorCode.VALIDATION_FAILED,
                "Automatic rollback requires a persisted proposal attached to the latest exact review.",
                request_id=plan_identity.root,
            )
        self._validate_rollback_evidence(
            review, review.rollback_proposal, stage, proposal.target_stage, plan_identity
        )
        if await self._matching_artifact(review) is None:
            raise DomainError(
                ErrorCode.ARTIFACT_STALE,
                "The automatic rollback evidence is based on a stale reviewed artifact.",
                request_id=review.review_id.root,
            )
        return attempts, review

    async def _commit_rollback_quota_pause(
        self,
        *,
        run: AgentRun,
        state: dict[str, Any],
        stage: StageId,
        review: Any,
        plan_identity: Identifier,
        lease_session: _LeaseSession,
    ) -> AgentRun:
        state["resume_status"] = RunStatus.running.value
        state["blocked_operation"] = {
            "code": ErrorCode.QUOTA_EXCEEDED.value,
            "plan_id": plan_identity.root,
        }
        self._clear_plan(state)
        paused = self._next_run(
            run,
            status=RunStatus.paused,
            current_stage=stage,
            paused_reason="Automatic rollback quota exhausted; increase the captured limit or choose another action.",
        )
        event = make_event(
            run.run_id,
            paused.version.root,
            "run.paused.rollback_quota",
            "Rollback limits prevented the proposed mutation; no counter, attempt, or artifact changed.",
            stage=stage,
            review_id=review.review_id,
        )
        return await self.repository.commit_transition(
            run.run_id,
            run.version.root,
            paused,
            [event],
            {},
            lease=lease_session.lease,
            idempotency_key=Identifier("rollback-quota:" + plan_identity.root),
            request_fingerprint=_fingerprint(
                {"op": "auto-rollback-quota", "plan_id": plan_identity.root}
            ),
            runtime_state=state,
        )

    def _prepare_auto_rollback_state(
        self,
        *,
        run: AgentRun,
        state: dict[str, Any],
        target_stage: StageId,
        attempt: StageAttempt | None,
        attempts: list[StageAttempt],
        affected_ids: list[Identifier],
    ) -> tuple[dict[str, Any], StageAttempt, list[StageAttempt]]:
        state = self.policy.add_rollback(state, target_stage)
        attempts_to_write: list[StageAttempt] = []
        if attempt is not None and attempt.status in {
            AttemptStatus.queued,
            AttemptStatus.running,
            AttemptStatus.paused,
        }:
            attempts_to_write.append(attempt.model_copy(update={"status": AttemptStatus.cancelled}))
        next_attempt = self._queued_attempt(
            run.run_id,
            target_stage,
            attempts,
            state,
            kind=AttemptKind.rollback,
            input_ids=self._input_version_ids_before(state, target_stage),
        )
        attempts_to_write.append(next_attempt)
        state.pop("pending_attempt_fingerprint", None)
        state["pending_attempt_id"] = next_attempt.stage_attempt_id.root
        state["current_artifacts_by_stage"] = {
            current_stage: version
            for current_stage, version in state.get("current_artifacts_by_stage", {}).items()
            if current_stage in STAGE_INDEX
            and STAGE_INDEX[current_stage] < STAGE_INDEX[target_stage.value]
        }
        affected_set = {item.root for item in affected_ids}
        state["released_versions"] = [
            item for item in state.get("released_versions", []) if item not in affected_set
        ]
        state.pop("human_revision_feedback", None)
        state.pop("human_revision_feedback_stage", None)
        pending_review = state.get("pending_review")
        if (
            isinstance(pending_review, Mapping)
            and pending_review.get("artifact_version_id") in affected_set
        ):
            state.pop("pending_review", None)
        self._clear_plan(state)
        return state, next_attempt, attempts_to_write

    async def _accept_proposed_rollback(
        self,
        *,
        project_id: Identifier,
        run: AgentRun,
        state: dict[str, Any],
        stage: StageId,
        attempt: StageAttempt | None,
        proposal: OrchestrationProposal,
        plan_identity: Identifier,
        idempotency_key: Identifier,
        lease_session: _LeaseSession,
    ) -> AgentRun:
        attempts, review = await self._resolve_rollback_review(
            run=run, stage=stage, proposal=proposal, plan_identity=plan_identity
        )
        if proposal.target_stage is None:
            raise RuntimeError("Rollback proposal is missing target_stage.")
        if not self.policy.allow_rollback(state, proposal.target_stage):
            return await self._commit_rollback_quota_pause(
                run=run, state=state, stage=stage, review=review,
                plan_identity=plan_identity, lease_session=lease_session,
            )
        affected = await self.artifacts.get_downstream_artifacts(
            run.run_id, STAGE_INDEX, proposal.target_stage.value
        )
        affected_ids = [item.version_id for item in affected]
        state, next_attempt, attempts_to_write = self._prepare_auto_rollback_state(
            run=run, state=state, target_stage=proposal.target_stage,
            attempt=attempt, attempts=attempts, affected_ids=affected_ids,
        )
        next_run = self._next_run(
            run, status=RunStatus.running, current_stage=proposal.target_stage, paused_reason=None
        )
        event = make_event(
            run.run_id,
            next_run.version.root,
            "run.rollback.accepted",
            "A review-bound evidence proposal passed runtime validation; its limits, pending attempt, and invalidations committed atomically.",
            stage=proposal.target_stage,
            stage_attempt_id=next_attempt.stage_attempt_id,
            artifact_version_ids=affected_ids,
            review_id=review.review_id,
        )
        return await self.repository.commit_transition(
            run.run_id, run.version.root, next_run, [event], {},
            lease=lease_session.lease,
            idempotency_key=Identifier("auto-rollback:" + plan_identity.root),
            request_fingerprint=_fingerprint(
                {"op": "auto-rollback", "plan_id": plan_identity.root, "target": proposal.target_stage.value}
            ),
            runtime_state=state,
            attempts=attempts_to_write,
            stale_version_ids=affected_ids,
        )

    @staticmethod
    def _validate_rollback_evidence(
        review,
        payload: Mapping[str, Any],
        current_stage: StageId,
        target_stage: StageId,
        request_id: Identifier,
    ) -> None:
        try:
            from_stage = StageId(payload["from_stage"])
            to_stage = StageId(payload["to_stage"])
            reviewed_ref = payload["reviewed_artifact_ref"]
            evidence = payload["evidence"]
            source_refs = payload["source_refs"]
            if (
                from_stage is not current_stage
                or to_stage is not target_stage
                or STAGE_INDEX[to_stage.value] >= STAGE_INDEX[from_stage.value]
            ):
                raise ValueError("stage binding mismatch")
            if (
                not isinstance(reviewed_ref, Mapping)
                or reviewed_ref.get("artifact_id") != review.artifact.artifact_id.root
                or reviewed_ref.get("version_id") != review.artifact.version_id.root
            ):
                raise ValueError("reviewed artifact mismatch")
            if (
                not isinstance(evidence, list)
                or not evidence
                or not isinstance(source_refs, list)
                or not source_refs
            ):
                raise ValueError("evidence or source references are missing")
            findings = {
                str(item.get("finding_id")): item
                for item in review.findings
                if isinstance(item, Mapping) and item.get("finding_id")
            }
            for entry in evidence:
                if not isinstance(entry, Mapping):
                    raise ValueError("malformed finding evidence")
                finding = findings.get(str(entry.get("finding_id")))
                if (
                    finding is None
                    or entry.get("location") != finding.get("location")
                    or entry.get("description") != finding.get("description")
                ):
                    raise ValueError("finding evidence does not match the exact review")
                source = entry.get("source_artifact_ref")
                if (
                    not isinstance(source, Mapping)
                    or source.get("artifact_id") != review.artifact.artifact_id.root
                    or source.get("version_id") != review.artifact.version_id.root
                ):
                    raise ValueError(
                        "finding evidence does not bind the reviewed artifact"
                    )
            proposed_sources = {
                (item.get("artifact_id"), item.get("version_id"))
                for item in source_refs
                if isinstance(item, Mapping)
            }
            actual_sources = {
                (item.artifact_id.root, item.version_id.root)
                for item in review.artifact.source_refs
            }
            if not proposed_sources or proposed_sources != actual_sources:
                raise ValueError(
                    "proposal sources do not match the reviewed artifact provenance"
                )
        except (KeyError, TypeError, ValueError) as exc:
            raise DomainError(
                ErrorCode.VALIDATION_FAILED,
                "Automatic rollback evidence did not bind to the exact persisted review and artifact.",
                request_id=request_id.root,
            ) from exc
