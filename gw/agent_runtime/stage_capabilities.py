"""Agent 阶段放行后的能力工具分发与产物写回接线。"""


from __future__ import annotations

import contextlib
import hashlib
import inspect
from collections.abc import Mapping, Sequence
from typing import Any

from gw.agent_runtime.gates import (
    GateState,
)
from gw.agent_runtime.errors import DomainError
from gw.agent_runtime.events import make_event
from gw.agent_runtime.models import (
    AgentRun,
    ArtifactRef,
    AttemptKind,
    BudgetDecision,
    BudgetOutcomeState,
    BudgetReservationRequest,
    BudgetSettlement,
    BudgetState,
    ErrorCode,
    Identifier,
    NonEmptyText,
    ReviewRecord,
    StageAttempt,
    StageId,
    ToolCostState,
    ToolRiskLevel,
)


from gw.agent_runtime.repository import _fingerprint
from gw.agent_runtime.runtime_helpers import (
    _STAGE_CAPABILITY_TOOLS,
    _STAGE_TOOL_BUDGET_REASON,
    TOOL_TO_GATE_KIND,
    _LeaseSession,
    _stage_string_list,
    _stage_writeback_asset_id,
)

class StageCapabilitiesMixin:
    @staticmethod
    def _stage_pipeline_id(state: Mapping[str, Any], run_id: Identifier) -> str:
        raw = state.get("pipeline_id")
        if isinstance(raw, str) and raw.strip():
            return raw.strip()
        return f"agent-run-{run_id.root}"

    @staticmethod
    def _stage_timeline_manifest(
        *,
        run_id: Identifier,
        project_id: Identifier,
        attempt: StageAttempt,
        state: Mapping[str, Any],
    ) -> dict[str, Any]:
        pipeline_id = StageCapabilitiesMixin._stage_pipeline_id(state, run_id)
        provided = state.get("timeline_manifest")
        if isinstance(provided, Mapping):
            manifest = dict(provided)
            manifest.setdefault("pipeline_id", pipeline_id)
            manifest.setdefault("project_id", project_id.root)
            return manifest
        manifest_id = f"agent-manifest-{attempt.stage_attempt_id.root}"
        if len(manifest_id) > 128:
            digest = hashlib.sha256(manifest_id.encode()).hexdigest()[:32]
            manifest_id = f"agent-manifest-{digest}"
        return {
            "manifest_id": manifest_id,
            "pipeline_id": pipeline_id,
            "project_id": project_id.root,
            "schema_version": "openfilm.timeline_manifest.v1",
            "version": 1,
            "tracks": [{"track_id": "track-01", "kind": "video", "clips": []}],
        }

    @staticmethod
    def _stage_tool_arguments(
        registration: Any,
        *,
        run_id: Identifier,
        project_id: Identifier,
        stage: StageId,
        attempt: StageAttempt,
        state: Mapping[str, Any],
    ) -> dict[str, Any] | None:
        """按工具登记 schema 构造真实入参；必填仍无法满足时返回 None（fail closed）。"""
        schema = getattr(registration, "input_schema", None)
        properties = schema.get("properties") if isinstance(schema, Mapping) else None
        if not isinstance(properties, Mapping):
            properties = {}
        values: dict[str, Any] = {
            "run_id": run_id.root,
            "project_id": project_id.root,
            "stage": stage.value,
            "idempotency_key": (
                f"stage-tool:{attempt.stage_attempt_id.root}:{registration.name}"
            ),
            "pipeline_id": StageCapabilitiesMixin._stage_pipeline_id(state, run_id),
            "timeline_manifest": StageCapabilitiesMixin._stage_timeline_manifest(
                run_id=run_id,
                project_id=project_id,
                attempt=attempt,
                state=state,
            ),
        }
        identity_keys = {"run_id", "project_id", "stage", "idempotency_key"}
        for source_name in ("stage_tool_inputs", "capability_tool_inputs"):
            source = state.get(source_name)
            if not isinstance(source, Mapping):
                continue
            provided = source.get(registration.name)
            if not isinstance(provided, Mapping):
                continue
            for key, value in provided.items():
                if key in properties and key not in identity_keys:
                    values[key] = value
        arguments = {key: value for key, value in values.items() if key in properties}
        stage_property = properties.get("stage")
        if isinstance(stage_property, Mapping):
            allowed_stages = stage_property.get("enum")
            if isinstance(allowed_stages, Sequence) and stage.value not in allowed_stages:
                return None
        required = schema.get("required") or ()
        if any(name not in arguments for name in required):
            return None
        return arguments

    async def _reserve_stage_tool_budget(
        self,
        *,
        name: str,
        operation_id: Identifier,
        record: dict[str, Any],
    ) -> tuple[bool, BudgetDecision | None]:
        if self.budget_port is None:
            record["skipped"].append({"tool": name, "reason": "budget_port_not_configured"})
            return False, None
        try:
            budget = await self.budget_port.reserve(
                BudgetReservationRequest(
                    operation_id=operation_id,
                    upper_bound_amount=None,
                    currency=None,
                    unknown_reason=NonEmptyText(_STAGE_TOOL_BUDGET_REASON),
                )
            )
        except DomainError as exc:
            record["failed"].append({"tool": name, "code": exc.code.value})
            return False, None
        except Exception:
            record["failed"].append({"tool": name, "code": ErrorCode.UPSTREAM_UNAVAILABLE.value})
            return False, None
        if budget.state is not BudgetState.allowed:
            record["skipped"].append({"tool": name, "reason": "budget_denied"})
            return False, None
        return True, budget

    async def _dispatch_single_stage_tool(
        self,
        *,
        name: str,
        project_id: Identifier,
        run_id: Identifier,
        stage: StageId,
        attempt: StageAttempt,
        actor_id: Identifier,
        state: Mapping[str, Any],
        record: dict[str, Any],
    ) -> None:
        try:
            registration = self.registry.get_tool(name)
        except DomainError:
            record["skipped"].append({"tool": name, "reason": "tool_not_registered"})
            return
        requires_gate = (
            registration.cost_state is not ToolCostState.free
            or registration.risk_level is ToolRiskLevel.critical
        )
        if requires_gate:
            gate_kind = TOOL_TO_GATE_KIND.get(name)
            if gate_kind is None:
                record["skipped"].append({"tool": name, "reason": "gate_kind_unmapped"})
                return
            gate_state = self._stage_capability_gate_state(
                run_id,
                gate_kind,
                stage_attempt_id=attempt.stage_attempt_id,
                allow_legacy_fallback=(
                    attempt.kind is AttemptKind.initial and int(state.get("rollback_count", 0)) == 0
                ),
            )
            if gate_state is not GateState.approved:
                record["skipped"].append({"tool": name, "reason": "gate_not_approved"})
                return
        arguments = self._stage_tool_arguments(
            registration,
            run_id=run_id, project_id=project_id, stage=stage, attempt=attempt, state=state,
        )
        if arguments is None:
            record["skipped"].append({"tool": name, "reason": "arguments_unavailable"})
            return
        budget: BudgetDecision | None = None
        operation_id = Identifier(
            f"episode:{run_id.root}:stage-tool:{attempt.stage_attempt_id.root}:{name}"
        )
        if requires_gate:
            allowed, budget = await self._reserve_stage_tool_budget(
                name=name, operation_id=operation_id, record=record
            )
            if not allowed:
                return
        invoked = False
        try:
            await self.registry.invoke_tool(name, actor_id, arguments, budget=budget)
            invoked = True
        except DomainError as exc:
            record["failed"].append({"tool": name, "code": exc.code.value})
        except Exception:
            record["failed"].append({"tool": name, "code": ErrorCode.UPSTREAM_UNAVAILABLE.value})
        finally:
            if requires_gate and self.budget_port is not None:
                with contextlib.suppress(Exception):
                    await self.budget_port.settle(
                        BudgetSettlement(
                            operation_id=operation_id,
                            outcome_state=BudgetOutcomeState.unknown,
                            actual_amount=None,
                            currency=None,
                            unknown_reason=NonEmptyText(_STAGE_TOOL_BUDGET_REASON),
                        )
                    )
        if invoked:
            record["invoked"].append(
                {"tool": name, "stage": stage.value, "idempotency_key": arguments["idempotency_key"]}
            )

    async def _dispatch_stage_capabilities(
        self,
        *,
        project_id: Identifier,
        run_id: Identifier,
        stage: StageId,
        attempt: StageAttempt,
        actor_id: Identifier,
        state: Mapping[str, Any],
    ) -> dict[str, Any]:
        """接线该阶段已注册的生产能力工具；失败只登记，不回滚已批准产物引用。"""
        record: dict[str, Any] = {
            "stage": stage.value,
            "invoked": [],
            "skipped": [],
            "failed": [],
        }
        tool_names = _STAGE_CAPABILITY_TOOLS.get(stage.value, ())
        if not tool_names:
            record["skipped"].append({"tool": None, "reason": "stage_has_no_capability_tool"})
            return record
        for name in tool_names:
            await self._dispatch_single_stage_tool(
                name=name,
                project_id=project_id,
                run_id=run_id,
                stage=stage,
                attempt=attempt,
                actor_id=actor_id,
                state=state,
                record=record,
            )
        return record

    async def _write_back_stage_artifact(
        self,
        *,
        project_id: Identifier,
        run_id: Identifier,
        stage: StageId,
        attempt: StageAttempt,
        artifact: ArtifactRef,
        review: ReviewRecord,
        gate: Any,
        state: Mapping[str, Any],
    ) -> dict[str, Any]:
        """调用上游产物写回契约；未注入端口时明确 skip，不伪造成功。"""
        port = self.artifact_writeback
        if port is None:
            return {"status": "skipped", "reason": "writeback_port_not_configured"}
        # provenance 严格对齐 ``ProducedAssetProvenance`` 注册契约（extra=forbid）。
        provenance = {
            "project_id": project_id.root,
            "task_id": attempt.stage_attempt_id.root,
            "artifact_version_id": artifact.version_id.root,
            "reference_asset_ids": _stage_string_list(
                state.get("reference_asset_ids")
            ),
            "shot_ids": _stage_string_list(state.get("shot_ids")),
            "produced_by": "agent_pipeline",
        }
        metadata = {
            "run_id": run_id.root,
            "stage": stage.value,
            "task_id": attempt.stage_attempt_id.root,
            "artifact_id": artifact.artifact_id.root,
            "content_hash": artifact.content_hash.root,
            "review_id": review.review_id.root,
            "gate": gate.gate.value,
        }
        payload = {
            "asset_id": _stage_writeback_asset_id(
                artifact.artifact_id.root, artifact.version_id.root
            ),
            "provenance": provenance,
            "metadata": metadata,
        }
        try:
            written = port(payload)
            if inspect.isawaitable(written):
                await written
        except DomainError as exc:
            return {"status": "failed", "code": exc.code.value}
        except Exception:  # 写回契约失败同样不得回滚已批准的产物引用
            return {"status": "failed", "code": ErrorCode.UPSTREAM_UNAVAILABLE.value}
        return {
            "status": "written",
            "artifact_version_id": artifact.version_id.root,
            "asset_id": payload["asset_id"],
        }

    async def _record_released_stage_capabilities(
        self,
        *,
        project_id: Identifier,
        run_id: Identifier,
        stage: StageId,
        attempt: StageAttempt,
        actor_id: Identifier,
        artifact: ArtifactRef,
        review: ReviewRecord,
        gate: Any,
        result: AgentRun,
        idempotency_key: Identifier,
        lease_session: _LeaseSession,
    ) -> AgentRun:
        capability_state = await self._state(run_id)
        stage_capabilities = await self._dispatch_stage_capabilities(
            project_id=project_id,
            run_id=run_id,
            stage=stage,
            attempt=attempt,
            actor_id=actor_id,
            state=capability_state,
        )
        writeback_result = await self._write_back_stage_artifact(
            project_id=project_id,
            run_id=run_id,
            stage=stage,
            attempt=attempt,
            artifact=artifact,
            review=review,
            gate=gate,
            state=capability_state,
        )
        capability_state.setdefault("stage_capabilities", {})[stage.value] = stage_capabilities
        writebacks = capability_state.get("stage_artifact_writeback")
        if not isinstance(writebacks, dict) or "status" in writebacks:
            writebacks = {}
        writebacks[stage.value] = writeback_result
        capability_state["stage_artifact_writeback"] = writebacks
        capability_event = make_event(
            run_id,
            result.version.root + 1,
            "stage.capability.recorded",
            "Stage capability tools and the artifact write-back contract were wired after durable approval evidence.",
            stage=stage,
            stage_attempt_id=attempt.stage_attempt_id,
            artifact_version_ids=[artifact.version_id],
        )
        capability_key = Identifier(
            "stage-capability:"
            + hashlib.sha256(
                f"{idempotency_key.root}:{attempt.stage_attempt_id.root}".encode()
            ).hexdigest()[:32]
        )
        return await self.repository.commit_transition(
            run_id,
            result.version.root,
            self._next_run(result),
            [capability_event],
            {},
            lease=lease_session.lease,
            idempotency_key=capability_key,
            request_fingerprint=_fingerprint(
                {
                    "op": "stage-capability",
                    "run_id": run_id.root,
                    "stage": stage.value,
                    "attempt_id": attempt.stage_attempt_id.root,
                    "artifact_version_id": artifact.version_id.root,
                }
            ),
            runtime_state=capability_state,
        )
