"""Agent 运行态共享数据模型、租约会话与低层存储辅助方法。"""


from __future__ import annotations

import asyncio
import hashlib
import inspect
import re
import uuid
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass
from enum import StrEnum
from typing import Any

from gw.agent_runtime.gates import (
    GateKind,
    GateRecord,
    GateState,
)
from gw.agent_runtime.errors import DomainError
from gw.agent_runtime.events import make_event
from gw.agent_runtime.models import (
    AgentRun,
    ApprovalRecord,
    ArtifactRef,
    AttemptKind,
    AttemptStatus,
    ErrorCode,
    Identifier,
    LeaseGrant,
    PausedReason,
    ReviewRecord,
    RunStatus,
    StageAttempt,
    StageId,
    UtcDateTime,
)
from gw.agent_runtime.policy import (
    STAGE_INDEX,
    STAGE_ORDER,
)
from gw.agent_runtime.repository import (
    RuntimeRunRepository,
    _fingerprint,
    utc_now,
)



_KEEP = object()
_PROPOSAL_ABSOLUTE_PATH = re.compile(
    r"(?<![A-Za-z0-9])(?:[A-Za-z]:[\\/]|\\\\[^\\/\s]+\\[^\\/\s]+)"
    r"|(?<![A-Za-z0-9:/])/(?!/)(?:[^/\s]+/)*[^/\s]+"
)
_PROPOSAL_CREDENTIAL_VALUE = re.compile(
    r"(?i)\b(?:api[-_ ]?key|access[-_ ]?token|credential|password|secret|authorization)"
    r"\b\s*[:=]\s*\S+|\bbearer\s+\S+|\bsk-[A-Za-z0-9_-]{8,}"
)

# 阶段执行放行后需要接线的已注册生产能力工具（T4/T5 的稳定工具名）。
# 工具未注册、入参不足以满足其登记 schema、门禁未批准或预算未放行时一律
# 跳过（fail closed），既不伪造调用，也不把跳过当作失败。
_STAGE_CAPABILITY_TOOLS: dict[str, tuple[str, ...]] = {
    StageId.full_script.value: ("script_generate",),
    StageId.scene_script.value: ("script_generate",),
    StageId.storyboard_text.value: (
        "storyboard_generate",
        "animatic_generate",
        "i2v_generate",
    ),
    StageId.delivery_check.value: ("timeline_compose", "master_render"),
}

# 已注册生产能力工具名 → 门禁种类的显式唯一映射。工具名与 GateKind 取值并不同名，
# 禁止按枚举做隐式强转；未登记的非免费/关键工具一律 fail closed。
# 样片工具尚未在公开代码注册，仍显式登记 animatic 门禁映射，待工具落地即受门禁约束。
TOOL_TO_GATE_KIND: dict[str, GateKind] = {
    "script_generate": GateKind.script,
    "storyboard_generate": GateKind.storyboard,
    "animatic_generate": GateKind.animatic,
    "i2v_generate": GateKind.i2v_submit,
    "timeline_compose": GateKind.master_output,
    "master_render": GateKind.master_output,
}

# 门禁批准后金额仍未确定，按运行时契约以显式原因登记未知成本。
_STAGE_TOOL_BUDGET_REASON = (
    "The approved stage gate explicitly authorizes one unknown-cost capability call."
)

# 产物写回契约端口：上游实现负责真正的素材注册表写入，此处只负责接线。
ArtifactWritebackPort = Callable[[Mapping[str, Any]], Any]


def _stage_writeback_asset_id(artifact_id: str, version_id: str) -> str:
    """生成符合素材注册表安全规则、且随产物版本唯一变化的稳定 asset_id。"""
    prefix = re.sub(r"[^A-Za-z0-9._-]+", "-", artifact_id).strip("._-")[:80]
    if not prefix or not prefix[0].isalnum():
        prefix = "artifact"
    digest = hashlib.sha256(f"{artifact_id}:{version_id}".encode()).hexdigest()[:24]
    return f"{prefix}-{digest}"


def _stage_string_list(value: Any) -> list[str]:
    """只保留显式提供的非空字符串列表，避免把任意运行态对象塞进 provenance。"""
    if not isinstance(value, Sequence) or isinstance(value, (str, bytes)):
        return []
    items: list[str] = []
    for item in value:
        if isinstance(item, str) and item.strip():
            items.append(item.strip())
    return list(dict.fromkeys(items))


def _authorizer_accepts_run_id(authorizer: Any) -> bool:
    """Detect the durable run-context callback without breaking legacy 2-arg hooks."""
    try:
        signature = inspect.signature(authorizer)
    except (TypeError, ValueError):
        # Unknown callables use the current 3-argument contract. A failed secure
        # authorization is preferable to silently dropping the run binding.
        return True
    try:
        signature.bind(None, None, None)
    except TypeError:
        return False
    return True


# Explicit lifecycle guards for user-visible mutations. Terminal states are
# deliberately absent from resume/review/rollback/configuration operations.
MUTATION_ALLOWED_STATES = {
    "start": frozenset({RunStatus.queued}),
    "execute_stage": frozenset({RunStatus.running}),
    "pause": frozenset({RunStatus.queued, RunStatus.running, RunStatus.waiting_review}),
    "resume": frozenset({RunStatus.paused}),
    "cancel": frozenset(
        {
            RunStatus.queued,
            RunStatus.running,
            RunStatus.waiting_review,
            RunStatus.paused,
        }
    ),
    "apply_configuration": frozenset({RunStatus.paused}),
    "rollback": frozenset(
        {RunStatus.running, RunStatus.waiting_review, RunStatus.paused}
    ),
    "review_decision": frozenset({RunStatus.waiting_review}),
    "gate_decision": frozenset(
        {
            RunStatus.queued,
            RunStatus.running,
            RunStatus.waiting_review,
            RunStatus.paused,
        }
    ),
}


@dataclass(frozen=True, slots=True)
class ProposedAction:
    """Untrusted orchestrator proposal; policy/registry owns authorization."""

    kind: str
    capability: str
    arguments: Mapping[str, Any]


@dataclass(frozen=True, slots=True)
class GateDecisionRequest:
    """通过运行时审核决策服务提交的门禁决定。"""

    request_id: str
    run_id: Identifier
    gate_id: Identifier
    target: GateState
    reason: str
    expected_version: int
    idempotency_key: Identifier


class GateDecisionSignal(StrEnum):
    """门禁状态变更后交给调用方的可观察流程信号。"""

    await_user_decision = "await_user_decision"
    continue_execution = "continue_execution"
    return_for_rework = "return_for_rework"
    stop_at_previous_stable_point = "stop_at_previous_stable_point"


@dataclass(frozen=True, slots=True)
class GateDecisionResult:
    """持久门禁状态与对应的后续流程信号。"""

    record: GateRecord
    signal: GateDecisionSignal


@dataclass(frozen=True, slots=True)
class _ReleasedReviewEvidence:
    review: ReviewRecord
    artifact: ArtifactRef
    approval: ApprovalRecord | None
    content: str


class _LeaseSession:
    """Renew a stage lease while a model/capability call is waiting."""

    def __init__(
        self, repository: RuntimeRunRepository, lease: LeaseGrant, duration: int
    ) -> None:
        self.repository = repository
        self.lease = lease
        self.duration = duration
        self.lost = False
        self._stopping = asyncio.Event()
        self._renew_lock = asyncio.Lock()
        self._task: asyncio.Task[None] | None = None

    async def start(self) -> None:
        self._task = asyncio.create_task(self._heartbeat())

    async def assert_valid(self) -> LeaseGrant:
        async with self._renew_lock:
            if self.lost:
                raise DomainError(
                    ErrorCode.REVISION_CONFLICT,
                    "The execution lease was lost; no further side effect is allowed.",
                    request_id=self.lease.run_id.root,
                )
            renewed = await self.repository.renew_lease(self.lease, self.duration)
            if renewed is None:
                self.lost = True
                raise DomainError(
                    ErrorCode.REVISION_CONFLICT,
                    "The execution lease expired or was fenced; no further side effect is allowed.",
                    request_id=self.lease.run_id.root,
                )
            self.lease = renewed
            return renewed

    async def stop(self) -> None:
        self._stopping.set()
        if self._task is not None:
            self._task.cancel()
            try:
                await self._task
            except asyncio.CancelledError:
                pass

    async def _heartbeat(self) -> None:
        try:
            while not self._stopping.is_set():
                await asyncio.sleep(max(0.1, self.duration / 3))
                if self._stopping.is_set():
                    return
                await self.assert_valid()
        except asyncio.CancelledError:
            raise
        except Exception:
            self.lost = True


class RuntimeHelpersMixin:
    async def _claim(self, run_id: Identifier) -> LeaseGrant:
        lease = await self.repository.claim_lease(
            run_id, self.owner_id, self.lease_seconds
        )
        if lease is None:
            raise DomainError(
                ErrorCode.REVISION_CONFLICT,
                "Another runtime worker currently owns the run lease.",
                request_id=run_id.root,
            )
        return lease

    async def _read_project_run(
        self, project_id: Identifier, run_id: Identifier
    ) -> AgentRun:
        run = await self.repository.read_run(project_id, run_id)
        if run is None:
            raise DomainError(
                ErrorCode.PROJECT_UNAVAILABLE,
                "The run is unavailable in the requested project.",
                request_id=run_id.root,
            )
        return run

    async def _state(self, run_id: Identifier) -> dict[str, Any]:
        state = await self.repository.read_runtime_state(run_id)
        if state is None:
            raise DomainError(
                ErrorCode.PROJECT_UNAVAILABLE,
                "Runtime state is unavailable.",
                request_id=run_id.root,
            )
        return state

    @staticmethod
    def _revision_conflict(request_id: Identifier) -> DomainError:
        return DomainError(
            ErrorCode.REVISION_CONFLICT,
            "The run version changed; reload state before deciding again.",
            request_id=request_id.root,
        )

    @staticmethod
    def _next_run(
        run: AgentRun,
        *,
        status: RunStatus | object = _KEEP,
        current_stage: StageId | None | object = _KEEP,
        paused_reason: str | None | object = _KEEP,
        config_snapshot_id: Identifier | object = _KEEP,
    ) -> AgentRun:
        return run.model_copy(
            update={
                "status": run.status if status is _KEEP else status,
                "current_stage": run.current_stage
                if current_stage is _KEEP
                else current_stage,
                "version": run.version.__class__(run.version.root + 1),
                "paused_reason": run.paused_reason
                if paused_reason is _KEEP
                else (
                    PausedReason(paused_reason)
                    if isinstance(paused_reason, str)
                    else paused_reason
                ),
                "config_snapshot_id": run.config_snapshot_id
                if config_snapshot_id is _KEEP
                else config_snapshot_id,
                "updated_at": UtcDateTime(utc_now()),
            }
        )

    @staticmethod
    def _input_version_ids(state: Mapping[str, Any]) -> list[Identifier]:
        ids: list[Identifier] = []
        seen: set[str] = set()
        for item in state.get("initial_artifact_refs", []):
            version = item.get("version_id") if isinstance(item, Mapping) else None
            if isinstance(version, str) and version not in seen:
                ids.append(Identifier(version))
                seen.add(version)
        current = state.get("current_artifacts_by_stage", {})
        if isinstance(current, Mapping):
            for stage in STAGE_ORDER:
                version = current.get(stage.value)
                if isinstance(version, str) and version not in seen:
                    ids.append(Identifier(version))
                    seen.add(version)
        return ids

    def _input_version_ids_before(
        self, state: Mapping[str, Any], target: StageId
    ) -> list[Identifier]:
        before = dict(state)
        current = state.get("current_artifacts_by_stage", {})
        if isinstance(current, Mapping):
            before["current_artifacts_by_stage"] = {
                stage: version
                for stage, version in current.items()
                if stage in STAGE_INDEX
                and STAGE_INDEX[stage] < STAGE_INDEX[target.value]
            }
        return self._input_version_ids(before)

    @staticmethod
    def _pending_attempt(
        attempts: Sequence[StageAttempt], state: Mapping[str, Any], stage: StageId
    ) -> StageAttempt | None:
        pending_id = state.get("pending_attempt_id")
        if isinstance(pending_id, str):
            candidate = next(
                (item for item in attempts if item.stage_attempt_id.root == pending_id),
                None,
            )
            if candidate is not None:
                return candidate
        return next(
            (
                item
                for item in reversed(attempts)
                if item.stage is stage
                and item.status in {AttemptStatus.queued, AttemptStatus.running}
            ),
            None,
        )

    @staticmethod
    def _queued_attempt(
        run_id: Identifier,
        stage: StageId,
        attempts: Sequence[StageAttempt],
        state: Mapping[str, Any],
        *,
        kind: AttemptKind,
        input_ids: Sequence[Identifier],
    ) -> StageAttempt:
        same_stage = [item for item in attempts if item.stage is stage]
        return StageAttempt(
            schema_version=1,
            stage_attempt_id=uuid.uuid4().hex,
            run_id=run_id,
            stage=stage,
            kind=kind,
            attempt_number=len(same_stage) + 1,
            input_artifact_version_ids=list(input_ids),
            status=AttemptStatus.queued,
            invocation_ids=[],
            output_artifact_version_id=None,
            review_id=None,
            created_at=utc_now(),
        )

    async def _handle_stage_execution_error(
        self,
        exc: DomainError,
        *,
        run_id: Identifier,
        idempotency_key: Identifier,
        result_key: Identifier,
        operation_fingerprint: str,
        lease_session: _LeaseSession,
    ) -> AgentRun:
        if exc.code is ErrorCode.OUTCOME_UNKNOWN:
            latest = await self.repository.read_run_by_id(run_id)
            unresolved = await self.repository.incomplete_invocations(run_id)
            if latest is not None and latest.status is RunStatus.running and unresolved:
                current_state = await self._state(run_id)
                try:
                    active_lease = await lease_session.assert_valid()
                    return await self._pause_unknown(
                        latest, current_state, active_lease, unresolved, result_key, operation_fingerprint
                    )
                except DomainError as inner_exc:
                    raise exc from inner_exc
        if exc.code in {
            ErrorCode.VALIDATION_FAILED,
            ErrorCode.QUOTA_EXCEEDED,
            ErrorCode.CAPABILITY_UNSUPPORTED,
            ErrorCode.NOT_AUTHORIZED,
        }:
            latest = await self.repository.read_run_by_id(run_id)
            if latest is not None and latest.status is RunStatus.running:
                current_state = await self._state(run_id)
                current_state["resume_status"] = RunStatus.running.value
                current_state["blocked_operation"] = {
                    "code": exc.code.value,
                    "request_id": exc.request_id,
                    "plan_id": current_state.get("pending_plan_id"),
                    "attempt_id": current_state.get("pending_attempt_id"),
                }
                paused = self._next_run(
                    latest,
                    status=RunStatus.paused,
                    current_stage=latest.current_stage,
                    paused_reason="A runtime action requires a changed configuration or operator decision.",
                )
                pending_attempt = current_state.get("pending_attempt_id")
                event = make_event(
                    run_id,
                    paused.version.root,
                    "run.paused.runtime_action",
                    "An invalid, unauthorized, or exhausted operation was durably paused; automatic ticks will not mint a new operation key.",
                    stage=latest.current_stage,
                    stage_attempt_id=Identifier(pending_attempt) if isinstance(pending_attempt, str) else None,
                )
                paused_result = await self.repository.commit_transition(
                    run_id,
                    latest.version.root,
                    paused,
                    [event],
                    {},
                    lease=await lease_session.assert_valid(),
                    idempotency_key=Identifier("runtime-failure:" + idempotency_key.root),
                    request_fingerprint=_fingerprint(
                        {"op": "runtime-failure", "request": operation_fingerprint, "code": exc.code.value}
                    ),
                    runtime_state=current_state,
                )
                if exc.code is ErrorCode.NOT_AUTHORIZED:
                    raise exc
                return paused_result
        raise exc
