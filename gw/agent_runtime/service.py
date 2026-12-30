"""Framework-neutral run orchestration, approvals, quota transitions, and recovery-safe execution."""

from __future__ import annotations

import uuid
from collections.abc import Mapping
from typing import Any

from gw.agent_runtime.errors import DomainError
from gw.agent_runtime.events import make_event
from gw.agent_runtime.export_manager import ExportManagerMixin
from gw.agent_runtime.gate_manager import GateManagerMixin
from gw.agent_runtime.gates import GateStore
from gw.agent_runtime.graph import LangGraphRuntimeExecutor
from gw.agent_runtime.models import (
    AgentRun,
    ConfigSnapshot,
    CreateRunRequest,
    ErrorCode,
    Identifier,
    RunStatus,
)
from gw.agent_runtime.policy import STAGE_ORDER, CapabilityRegistry, RuntimePolicy
from gw.agent_runtime.ports import (
    ArtifactExportPort,
    BudgetPort,
    CheckpointBackend,
    ConfigurationPort,
    InvocationDispatcherPort,
)
from gw.agent_runtime.proposal_manager import ProposalManagerMixin
from gw.agent_runtime.repository import (
    RuntimeArtifactRepository,
    RuntimeRunRepository,
    _fingerprint,
)
from gw.agent_runtime.review_rollback import ReviewRollbackMixin
from gw.agent_runtime.run_lifecycle import RunLifecycleMixin
from gw.agent_runtime.runtime_context import RuntimeContextMixin
from gw.agent_runtime.runtime_helpers import (
    _KEEP,
    _PROPOSAL_ABSOLUTE_PATH,
    _PROPOSAL_CREDENTIAL_VALUE,
    _STAGE_CAPABILITY_TOOLS,
    _STAGE_TOOL_BUDGET_REASON,
    MUTATION_ALLOWED_STATES,
    TOOL_TO_GATE_KIND,
    ArtifactWritebackPort,
    GateDecisionRequest,
    GateDecisionResult,
    GateDecisionSignal,
    ProposedAction,
    RuntimeHelpersMixin,
    _authorizer_accepts_run_id,
    _LeaseSession,
    _ReleasedReviewEvidence,
    _stage_string_list,
    _stage_writeback_asset_id,
)
from gw.agent_runtime.stage_capabilities import StageCapabilitiesMixin
from gw.agent_runtime.stage_executor import StageExecutorMixin
from gw.agent_runtime.storage.sqlite import SQLiteDatabase

__all__ = [
    "MUTATION_ALLOWED_STATES",
    "TOOL_TO_GATE_KIND",
    "AgentRuntimeService",
    "ArtifactWritebackPort",
    "GateDecisionRequest",
    "GateDecisionResult",
    "GateDecisionSignal",
    "ProposedAction",
    "_KEEP",
    "_LeaseSession",
    "_PROPOSAL_ABSOLUTE_PATH",
    "_PROPOSAL_CREDENTIAL_VALUE",
    "_ReleasedReviewEvidence",
    "_STAGE_CAPABILITY_TOOLS",
    "_STAGE_TOOL_BUDGET_REASON",
    "_authorizer_accepts_run_id",
    "_stage_string_list",
    "_stage_writeback_asset_id",
]


class AgentRuntimeService(
    ExportManagerMixin,
    RunLifecycleMixin,
    ReviewRollbackMixin,
    StageExecutorMixin,
    StageCapabilitiesMixin,
    GateManagerMixin,
    ProposalManagerMixin,
    RuntimeContextMixin,
    RuntimeHelpersMixin,
):
    """Run service using only injected generic roles/tools and storage ports.

    ``models.py`` and ``ports.py`` stay the sole public contract. SQLite adapters
    are development/test implementations; production adapters can implement the
    same ports without changing orchestration.
    """

    def __init__(
        self,
        repository: RuntimeRunRepository,
        artifacts: RuntimeArtifactRepository,
        registry: CapabilityRegistry,
        *,
        policy: RuntimePolicy | None = None,
        checkpoints: CheckpointBackend | None = None,
        configuration_port: ConfigurationPort | None = None,
        config_profiles: Mapping[str, ConfigSnapshot] | None = None,
        invocation_dispatcher: InvocationDispatcherPort | None = None,
        artifact_exporter: ArtifactExportPort | None = None,
        gate_store: GateStore | None = None,
        orchestrator_role: str | None = None,
        execution_authorizer: Any | None = None,
        artifact_writeback: ArtifactWritebackPort | None = None,
        budget_port: BudgetPort | None = None,
        owner_id: Identifier | None = None,
        lease_seconds: int = 120,
    ) -> None:
        self.repository = repository
        self.artifacts = artifacts
        self.registry = registry
        self.policy = policy or RuntimePolicy()
        self.checkpoints = checkpoints
        self.configuration_port = configuration_port
        self.config_profiles = dict(config_profiles or {})
        self.invocation_dispatcher = invocation_dispatcher
        self.artifact_exporter = artifact_exporter
        database = getattr(repository, "database", None)
        self.gate_store = gate_store or (
            GateStore(database) if isinstance(database, SQLiteDatabase) else None
        )
        self.orchestrator_role = orchestrator_role
        self.execution_authorizer = execution_authorizer
        self.artifact_writeback = artifact_writeback
        self.budget_port = budget_port
        self._execution_authorizer_has_run_id = (
            _authorizer_accepts_run_id(execution_authorizer)
            if execution_authorizer is not None
            else False
        )
        self.owner_id = owner_id or Identifier(f"runtime:{uuid.uuid4().hex}")
        self.lease_seconds = lease_seconds
        self.graph = LangGraphRuntimeExecutor(registry, self.policy)

    async def create_run(self, request: CreateRunRequest) -> AgentRun:
        profile = None
        if self.configuration_port is not None:
            profile = await self.configuration_port.get_profile(
                request.config_snapshot_id
            )
        else:
            profile = self.config_profiles.get(request.config_snapshot_id.root)
        if profile is None:
            raise DomainError(
                ErrorCode.CAPABILITY_UNSUPPORTED,
                "The requested immutable configuration snapshot is unavailable.",
                request_id=request.request_id.root,
            )
        self.policy.validate_config(profile)
        if (
            profile.config_snapshot_id.root != request.config_snapshot_id.root
            or profile.mode is not request.mode
        ):
            raise DomainError(
                ErrorCode.VALIDATION_FAILED,
                "The configuration snapshot does not match the requested run mode/id.",
                request_id=request.request_id.root,
            )
        return await self.repository.create_run(
            request, config_snapshot=self.policy.resolve_config(profile)
        )

    async def start_run(
        self,
        project_id: Identifier,
        run_id: Identifier,
        *,
        expected_version: int,
        idempotency_key: Identifier,
    ) -> AgentRun:
        fingerprint = _fingerprint(
            {
                "op": "start",
                "project_id": project_id.root,
                "run_id": run_id.root,
                "expected_version": expected_version,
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
            if run.status not in MUTATION_ALLOWED_STATES["start"]:
                raise DomainError(
                    ErrorCode.REVISION_CONFLICT,
                    "Only a queued run can be started.",
                    request_id=idempotency_key.root,
                )
            next_run = self._next_run(
                run,
                status=RunStatus.running,
                current_stage=STAGE_ORDER[0],
                paused_reason=None,
            )
            state = await self._state(run_id)
            state["resume_status"] = RunStatus.running.value
            event = make_event(
                run_id,
                next_run.version.root,
                "run.started",
                "Run execution started under the captured configuration.",
                stage=STAGE_ORDER[0],
            )
            return await self.repository.commit_transition(
                run_id,
                run.version.root,
                next_run,
                [event],
                {},
                lease=lease,
                idempotency_key=idempotency_key,
                request_fingerprint=fingerprint,
                runtime_state=state,
            )
        finally:
            await self.repository.release_lease(lease)

    async def cancel_run(
        self,
        project_id: Identifier,
        run_id: Identifier,
        *,
        expected_version: int,
        idempotency_key: Identifier,
    ) -> AgentRun:
        fingerprint = _fingerprint(
            {
                "op": "cancel",
                "run_id": run_id.root,
                "expected_version": expected_version,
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
            if run.status not in MUTATION_ALLOWED_STATES["cancel"]:
                raise DomainError(
                    ErrorCode.REVISION_CONFLICT,
                    "The run is already terminal.",
                    request_id=idempotency_key.root,
                )
            cancelled = self._next_run(
                run,
                status=RunStatus.cancelled,
                current_stage=run.current_stage,
                paused_reason=None,
            )
            event = make_event(
                run_id,
                cancelled.version.root,
                "run.cancelled",
                "Run cancelled; no further stage dispatch is allowed.",
                stage=run.current_stage,
            )
            return await self.repository.commit_transition(
                run_id,
                run.version.root,
                cancelled,
                [event],
                {},
                lease=lease,
                idempotency_key=idempotency_key,
                request_fingerprint=fingerprint,
            )
        finally:
            await self.repository.release_lease(lease)
