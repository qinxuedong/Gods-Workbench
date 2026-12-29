"""Host composition bridge between the text episode plugin and AgentRuntime."""

from __future__ import annotations

import contextlib
import json
from collections.abc import Mapping
from typing import Any

from gw.agent_episode.exports import EpisodeArtifactExporter
from gw.agent_episode.models import (
    AGENT_STAGE_TO_BACKBONE,
    STAGE_INPUTS,
    EpisodeInputArtifact,
    EpisodeStageRequest,
    EpisodeStageWritebackPayload,
    HumanRevisionFeedback,
    ReviewFinding,
    RevisionResponse,
)
from gw.agent_episode.prompts import ORCHESTRATOR_TEMPLATE, PROMPT_CATALOG
from gw.agent_episode.workflow import EpisodeTextPlugin
from gw.agent_runtime.models import (
    ArtifactRef,
    ArtifactVersionInput,
    ConfigSnapshot,
    FinishReason,
    Identifier,
    InvocationLimits,
    MessageRole,
    ModelCapabilities,
    ModelInvocationRequest,
    ModelInvocationResult,
    ModelMessage,
    PromptTemplate,
    PromptTemplateRef,
    StageId,
)
from gw.agent_runtime.policy import OrchestrationProposal, ReviewDraft
from gw.agent_runtime.ports import ModelGateway, PromptRepository
from gw.agent_runtime.repository import RuntimeArtifactRepository, RuntimeRunRepository


class EpisodePromptRepository(PromptRepository):
    """Resolve only the repository-owned, versioned text episode prompt pack."""

    async def resolve_template_ref(
        self,
        project_id: Identifier,
        stage: StageId,
        purpose: Identifier,
    ) -> PromptTemplateRef | None:
        role = purpose.root.rsplit(".", 1)[-1]
        spec = PROMPT_CATALOG.get((stage, role))
        return spec.ref if spec else None

    async def get_template(
        self, template_id: Identifier, version: Identifier
    ) -> PromptTemplate | None:
        if (
            template_id == ORCHESTRATOR_TEMPLATE.ref.template_id
            and version == ORCHESTRATOR_TEMPLATE.ref.version
        ):
            return ORCHESTRATOR_TEMPLATE
        for spec in PROMPT_CATALOG.values():
            if spec.ref.template_id == template_id and spec.ref.version == version:
                return spec
        return None


class EpisodeRuntimeBridge:
    """Adapt the episode plugin to durable runtime repositories and a typed gateway."""

    def __init__(
        self,
        artifacts: RuntimeArtifactRepository,
        run_repository: RuntimeRunRepository,
        gateway: ModelGateway,
        prompts: PromptRepository | None = None,
    ) -> None:
        self.artifacts = artifacts
        self.run_repository = run_repository
        self.gateway = gateway
        self.prompts = prompts or EpisodePromptRepository()
        self.orchestrator = EpisodeOrchestrator()

    async def describe_capabilities(self, model_ref: Identifier) -> ModelCapabilities:
        return await self.gateway.describe_capabilities(model_ref)

    async def invoke(self, request: ModelInvocationRequest) -> ModelInvocationResult:
        return await self.gateway.invoke(request)

    async def write(
        self,
        *,
        stage: str,
        input: Mapping[str, Any],
        runtime_context: Mapping[str, Any],
    ) -> ArtifactVersionInput:
        request = await self._stage_request(
            stage, input, runtime_context=runtime_context
        )
        profile = ConfigSnapshot.model_validate(input["config_snapshot"])
        candidate = await self._plugin(profile).create_candidate(
            request, runtime_context=runtime_context
        )
        # QIN-763 M3：若当前运行绑定了剧集 S1～S6 托管，自动按模式与 epoch 围栏回写 S1/S2/S4。
        run_id = Identifier(input["run_id"])
        binding = self._load_episode_orchestration_binding(run_id)
        if binding is not None:
            parsed_content: dict[str, Any]
            raw_content = getattr(candidate, "content", "")
            if isinstance(raw_content, Mapping):
                parsed_content = dict(raw_content)
            elif isinstance(raw_content, str):
                try:
                    decoded = json.loads(raw_content)
                    parsed_content = (
                        dict(decoded)
                        if isinstance(decoded, Mapping)
                        else {"text": raw_content}
                    )
                except Exception:
                    parsed_content = {"text": raw_content}
            else:
                parsed_content = {"text": str(raw_content)}
            wb = self.sync_stage_writeback(
                pipeline_id=binding["pipeline_id"],
                run_id=run_id.root,
                agent_stage=StageId(stage),
                content=parsed_content,
                mode=binding["mode"],
                orchestration_epoch=int(binding["orchestration_epoch"]),
                summary=f"agent_episode:{stage}",
            )
            if wb.get("written"):
                from gw.episode_pipeline import repository as episode_repo

                with contextlib.suppress(Exception):  # 编排状态回写失败不阻断当前阶段产物交付
                    episode_repo.update_orchestration_state(
                        binding["pipeline_id"],
                        expected_epoch=int(binding["orchestration_epoch"]),
                        current_stage=wb["stage_code"],
                        active_agent_stage=stage,
                    )
        return candidate

    async def review(
        self,
        *,
        stage: str,
        artifact: ArtifactRef,
        content: str,
        input: Mapping[str, Any],
        runtime_context: Mapping[str, Any],
    ) -> ReviewDraft:
        request = await self._stage_request(
            stage, input, runtime_context=runtime_context
        )
        profile = ConfigSnapshot.model_validate(input["config_snapshot"])
        draft = await self._plugin(profile).review_candidate(
            request,
            artifact,
            content,
            runtime_context=runtime_context,
        )
        # QIN-763 M3：阶段自审完成后若命中 stop_gates 或处于 stage_auto，则停在审阅门禁。
        run_id = Identifier(input["run_id"])
        binding = self._load_episode_orchestration_binding(run_id)
        if binding is not None:
            stage_code = AGENT_STAGE_TO_BACKBONE.get(StageId(stage))
            if stage_code and (
                binding["mode"] == "stage_auto"
                or stage_code in (binding.get("stop_gates") or [])
            ):
                from gw.episode_pipeline import repository as episode_repo

                with contextlib.suppress(Exception):  # 编排状态回写失败不阻断草稿交付
                    episode_repo.update_orchestration_state(
                        binding["pipeline_id"],
                        expected_epoch=int(binding["orchestration_epoch"]),
                        status="waiting_review",
                        current_stage=stage_code,
                        waiting_gate_stage=stage_code,
                        active_agent_stage=stage,
                    )
        return draft

    def _plugin(self, profile: ConfigSnapshot) -> EpisodeTextPlugin:
        return EpisodeTextPlugin(
            model_gateway=self,
            prompt_repository=self.prompts,
            artifact_repository=self.artifacts,
            config_snapshot=profile,
        )

    async def _stage_request(
        self,
        stage: str,
        input: Mapping[str, Any],
        *,
        runtime_context: Mapping[str, Any],
    ) -> EpisodeStageRequest:
        run_id = Identifier(input["run_id"])
        stage_id = StageId(stage)
        state = await self.run_repository.read_runtime_state(run_id)
        if state is None:
            raise ValueError("Durable AgentRun state is unavailable.")
        stored = await self.artifacts.list_run_artifacts(run_id)
        by_version = {ref.version_id.root: ref for ref in stored}
        current = state.get("current_artifacts_by_stage", {})
        selected: dict[StageId, ArtifactRef] = {}
        for required in STAGE_INPUTS[stage_id]:
            version_id = current.get(required.value)
            ref = by_version.get(version_id) if isinstance(version_id, str) else None
            if ref is None:
                raise ValueError(
                    f"Required effective {required.value} artifact is unavailable."
                )
            selected[required] = ref

        attempt_id = Identifier(input["stage_attempt_id"])
        attempts = await self.run_repository.get_attempts(run_id)
        attempt = next(
            (item for item in attempts if item.stage_attempt_id == attempt_id), None
        )
        if attempt is None:
            raise ValueError("Durable stage attempt is unavailable.")
        previous_review = input.get("previous_review")
        parent_version = None
        if isinstance(previous_review, Mapping):
            artifact = previous_review.get("artifact")
            if isinstance(artifact, Mapping) and isinstance(
                artifact.get("version_id"), str
            ):
                parent_version = artifact["version_id"]

        run = await self.run_repository.read_run_by_id(run_id)
        if run is None:
            raise ValueError("Durable AgentRun record is unavailable.")
        previous_findings: list[ReviewFinding] = []
        previous_responses: list[RevisionResponse] = []
        if isinstance(previous_review, Mapping):
            previous_findings = [
                ReviewFinding.model_validate(item)
                for item in previous_review.get("findings", [])
            ]
            previous_responses = [
                RevisionResponse.model_validate(item)
                for item in previous_review.get("revision_responses", [])
            ]
        answers = dict(
            runtime_context.get(
                "clarification_answers", input.get("clarification_answers", {})
            )
            or {}
        )
        # 若运行绑定了剧集 S1～S6 单一真源（QIN-763），将最新阶段快照（含暂停手改内容）注入下游输入。
        pipeline_id = self._resolve_bound_pipeline_id(run_id, state, runtime_context)
        if pipeline_id:
            snapshot_payload = self._load_episode_backbone_snapshot(pipeline_id)
            if snapshot_payload:
                answers.setdefault(
                    "episode_backbone_snapshot",
                    json.dumps(snapshot_payload, ensure_ascii=False, sort_keys=True),
                )
        raw_feedback = input.get("human_revision_feedback")
        human_feedback = (
            HumanRevisionFeedback.model_validate(raw_feedback)
            if isinstance(raw_feedback, Mapping)
            else None
        )
        return EpisodeStageRequest(
            run_id=run_id.root,
            project_id=run.project_id.root,
            request_id=f"agent:{attempt_id.root}",
            stage_attempt_id=attempt_id.root,
            stage=stage_id,
            attempt_kind=attempt.kind,
            attempt_number=attempt.attempt_number,
            artifact_id=f"agent:{run_id.root}:{stage_id.value}",
            parent_version_id=parent_version,
            user_goal=state.get("user_goal") if stage_id is StageId.brief else None,
            inputs=[
                EpisodeInputArtifact(stage=source_stage, artifact=ref)
                for source_stage, ref in selected.items()
            ],
            revision_findings=previous_findings,
            revision_responses=previous_responses,
            human_revision_feedback=human_feedback,
            clarification_answers=answers,
        )

    def _load_episode_orchestration_binding(
        self, run_id: Identifier
    ) -> dict[str, Any] | None:
        database = getattr(self.run_repository, "database", None)
        if database is None:
            return None
        try:
            with database.connect() as db:
                row = db.execute(
                    "SELECT run_id,pipeline_id,project_id,mode,action,stage_range_json,"
                    "stop_gates_json,max_model_calls,orchestration_epoch,stage_snapshots_json "
                    "FROM host_episode_orchestrations WHERE run_id=?",
                    (run_id.root,),
                ).fetchone()
            if row is None or not row["pipeline_id"]:
                return None
            return {
                "run_id": str(row["run_id"]),
                "pipeline_id": str(row["pipeline_id"]),
                "project_id": str(row["project_id"]),
                "mode": str(row["mode"]),
                "action": str(row["action"]),
                "stage_range": json.loads(row["stage_range_json"] or "[]"),
                "stop_gates": json.loads(row["stop_gates_json"] or "[]"),
                "max_model_calls": row["max_model_calls"],
                "orchestration_epoch": int(row["orchestration_epoch"] or 0),
                "stage_snapshots": json.loads(row["stage_snapshots_json"] or "{}"),
            }
        except Exception:
            return None

    def _resolve_bound_pipeline_id(
        self,
        run_id: Identifier,
        state: Mapping[str, Any],
        runtime_context: Mapping[str, Any],
    ) -> str | None:
        raw_id = runtime_context.get("episode_pipeline_id") or state.get("episode_pipeline_id")
        if isinstance(raw_id, str) and raw_id.strip():
            return raw_id.strip()
        database = getattr(self.run_repository, "database", None)
        if database is None:
            return None
        try:
            with database.connect() as db:
                row = db.execute(
                    "SELECT pipeline_id FROM host_episode_orchestrations WHERE run_id=?",
                    (run_id.root,),
                ).fetchone()
            if row is not None and row["pipeline_id"]:
                return str(row["pipeline_id"])
        except Exception:
            return None
        return None

    @staticmethod
    def _load_episode_backbone_snapshot(pipeline_id: str) -> dict[str, Any]:
        from gw.episode_pipeline import repository as episode_repo

        try:
            detail = episode_repo.get_pipeline(pipeline_id)
        except Exception:
            return {}
        pipeline = detail.get("pipeline") or {}
        stages = pipeline.get("backbone_stages") or []
        return {
            "pipeline_id": pipeline_id,
            "episode_code": pipeline.get("episode_code") or "EP01",
            "stages": {
                item["stage_code"]: {
                    "version": item.get("version"),
                    "status": item.get("status"),
                    "stale": bool(item.get("stale")),
                    "current_content": dict(item.get("current_content") or {}),
                }
                for item in stages
                if isinstance(item, Mapping) and item.get("stage_code")
            },
        }

    def sync_stage_writeback(
        self,
        *,
        pipeline_id: str,
        run_id: str,
        agent_stage: StageId | str,
        content: Mapping[str, Any],
        mode: str,
        orchestration_epoch: int,
        expected_stage_version: int | None = None,
        summary: str = "",
        diff_summary: str = "",
        artifact_refs: list[str] | None = None,
        review_status: str | None = None,
    ) -> dict[str, Any]:
        """将 agent_episode 阶段产物按单一真源与 CAS/围栏规则回写至剧集 S1～S6。"""
        from gw.core.errors import CleanroomException
        from gw.episode_pipeline import repository as episode_repo

        resolved_agent_stage = (
            agent_stage if isinstance(agent_stage, StageId) else StageId(str(agent_stage))
        )
        stage_code = AGENT_STAGE_TO_BACKBONE[resolved_agent_stage]
        payload = EpisodeStageWritebackPayload(
            pipeline_id=pipeline_id,
            stage_code=stage_code,
            agent_stage=resolved_agent_stage,
            run_id=run_id,
            mode=mode,  # type: ignore[arg-type]
            orchestration_epoch=orchestration_epoch,
            expected_stage_version=expected_stage_version,
            content=dict(content),
            summary=summary,
            diff_summary=diff_summary,
            review_status=review_status,
        )
        try:
            if payload.mode == "copilot":
                draft_res = episode_repo.record_stage_draft(
                    payload.pipeline_id,
                    payload.stage_code,
                    content=payload.content,
                    diff_summary=payload.diff_summary or payload.summary,
                    run_id=payload.run_id,
                    agent_stage=payload.agent_stage.value,
                    expected_epoch=payload.orchestration_epoch,
                    artifact_refs=artifact_refs,
                )
                return {
                    "written": True,
                    "writeback_kind": "copilot_draft",
                    "stage_code": payload.stage_code,
                    "draft_id": draft_res["draft"]["draft_id"],
                    "stage_version": draft_res["stage"]["version"],
                }

            target_version = payload.expected_stage_version
            if target_version is None:
                current_stage = episode_repo.get_backbone_stage(
                    payload.pipeline_id, payload.stage_code
                )["stage"]
                target_version = int(current_stage.get("version") or 1)
            commit_res = episode_repo.commit_stage_version(
                payload.pipeline_id,
                payload.stage_code,
                content=payload.content,
                expected_version=target_version,
                source="agent_writeback",
                summary=payload.summary or f"agent_episode:{payload.agent_stage.value}",
                run_id=payload.run_id,
                artifact_refs=artifact_refs,
                allow_while_active=True,
                expected_epoch=payload.orchestration_epoch,
            )
            return {
                "written": True,
                "writeback_kind": "stage_commit",
                "stage_code": payload.stage_code,
                "stage_version": commit_res["stage"]["version"],
                "stale_downstream_stages": commit_res["stale_downstream_stages"],
            }
        except CleanroomException as exc:
            if exc.code in {"ORCHESTRATION_EPOCH_STALE", "VERSION_CONFLICT"}:
                return {
                    "written": False,
                    "stage_code": payload.stage_code,
                    "rejected_reason": exc.code,
                    "message": exc.message,
                }
            raise

    async def orchestrate(
        self,
        *,
        stage: str,
        input: Mapping[str, Any],
        runtime_context: Mapping[str, Any],
    ) -> OrchestrationProposal:
        return await self.orchestrator(
            stage=stage, input=input, runtime_context=runtime_context
        )


class EpisodeOrchestrator:
    """Structured planner; proposed actions never mutate runtime state directly."""

    async def __call__(
        self,
        *,
        stage: str,
        input: Mapping[str, Any],
        runtime_context: Mapping[str, Any],
    ) -> OrchestrationProposal:
        config = runtime_context.get("config_snapshot")
        limits = runtime_context.get("call_limits")
        dispatch = runtime_context.get("dispatch_model")
        guard = runtime_context.get("assert_dispatch_allowed")
        if (
            not isinstance(config, ConfigSnapshot)
            or config.model_ref is None
            or limits is None
            or not callable(dispatch)
            or not callable(guard)
        ):
            raise ValueError(
                "The planner requires a captured config and runtime-owned dispatch context."
            )
        await guard("orchestrator")
        available = input.get("registered_capabilities", ["writer", "reviewer"])
        available_roles = {
            item.get("role") if isinstance(item, Mapping) else item
            for item in available
            if isinstance(item, str)
            or isinstance(item, Mapping)
            and isinstance(item.get("role"), str)
        }
        capability_schema: dict[str, Any] = {"type": ["string", "null"]}
        if available_roles:
            capability_schema["enum"] = [*sorted(available_roles), None]
        schema = {
            "type": "object",
            "properties": {
                "action": {
                    "type": "string",
                    "enum": [
                        "clarify",
                        "select_capability",
                        "create",
                        "review",
                        "revise",
                        "rollback",
                    ],
                },
                "capability": capability_schema,
                "target_stage": {
                    "type": ["string", "null"],
                    "enum": [item.value for item in StageId] + [None],
                },
                "question": {"type": ["string", "null"]},
            },
            "required": ["action", "capability", "target_stage", "question"],
            "additionalProperties": False,
        }
        context = {
            "stage": stage,
            "input": dict(input),
            "registered_capabilities": list(available),
            "clarification_answers": dict(
                runtime_context.get("clarification_answers", {})
            ),
            # 模型可见消息携带输出 Schema，避免 Provider 忽略 response_format 时臆造字段。
            "output_schema": schema,
        }
        result = await dispatch(
            "orchestrator",
            ModelInvocationRequest(
                invocation_id="episode-planner-pending",
                idempotency_key="episode-planner-pending",
                model_ref=config.model_ref,
                messages=[
                    ModelMessage(
                        role=MessageRole.system, content=ORCHESTRATOR_TEMPLATE.body
                    ),
                    ModelMessage(
                        role=MessageRole.user,
                        content=json.dumps(context, ensure_ascii=False, sort_keys=True),
                    ),
                ],
                output_schema=schema,
                tools=[],
                limits=InvocationLimits(
                    max_output_tokens=limits.max_output_tokens,
                    timeout_seconds=limits.timeout_seconds,
                ),
            ),
        )
        if (
            result.content is None
            or result.finish_reason is not FinishReason.stop
            or result.tool_calls
        ):
            raise ValueError(
                "The planner did not return a complete structured proposal."
            )
        try:
            payload = json.loads(result.content)
            if not isinstance(payload, dict) or set(payload) != {
                "action",
                "capability",
                "target_stage",
                "question",
            }:
                raise ValueError("Planner proposal has unexpected fields.")
            target = (
                StageId(payload["target_stage"])
                if payload["target_stage"] is not None
                else None
            )
            proposal = OrchestrationProposal(
                action=payload["action"],
                capability=payload["capability"],
                target_stage=target,
                question=payload["question"],
            )
            if proposal.action == "clarify" and (
                not isinstance(proposal.question, str) or not proposal.question.strip()
            ):
                raise ValueError(
                    "Clarification proposals require a non-empty question."
                )
            if (
                proposal.capability is not None
                and proposal.capability not in available_roles
            ):
                raise ValueError("Planner proposed an unregistered capability.")
            return proposal
        except (ValueError, TypeError, KeyError, json.JSONDecodeError) as exc:
            raise ValueError(
                "The planner output did not match the episode action contract."
            ) from exc


__all__ = [
    "EpisodeArtifactExporter",
    "EpisodeOrchestrator",
    "EpisodePromptRepository",
    "EpisodeRuntimeBridge",
]
