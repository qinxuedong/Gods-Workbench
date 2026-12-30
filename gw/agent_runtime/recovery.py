"""Crash recovery driven by business state and the durable invocation ledger."""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass
from typing import Any

from gw.agent_episode.gates import GateRecord, GateStore
from gw.agent_runtime.events import make_event
from gw.agent_runtime.models import (
    AgentRun,
    Identifier,
    InvocationRecord,
    PausedReason,
    RunStatus,
    StageId,
    UtcDateTime,
)
from gw.agent_runtime.repository import RuntimeRunRepository, utc_now
from gw.agent_runtime.storage.sqlite import SQLiteDatabase


@dataclass(frozen=True, slots=True)
class RecoveryItem:
    run_id: Identifier
    status: RunStatus
    action: str
    unresolved_invocation_ids: tuple[Identifier, ...] = ()
    reason: str | None = None
    current_stage: StageId | None = None
    stage_attempt_id: Identifier | None = None
    gates: tuple[GateRecord, ...] = ()
    artifact_version_ids: tuple[Identifier, ...] = ()


class RecoveryCoordinator:
    """Reconcile durable ledgers without treating LangGraph checkpoints as truth."""

    def __init__(
        self,
        repository: RuntimeRunRepository,
        owner_id: Identifier,
        *,
        lease_seconds: int = 60,
        gate_store: GateStore | None = None,
        artifacts: Any | None = None,
    ) -> None:
        self.repository = repository
        self.owner_id = owner_id
        self.lease_seconds = lease_seconds
        if gate_store is None:
            database = getattr(repository, "database", None)
            if isinstance(database, SQLiteDatabase):
                gate_store = GateStore(database)
        self.gate_store = gate_store
        self.artifacts = artifacts

    async def reconcile(self, *, limit: int = 100) -> list[RecoveryItem]:
        runs, _cursor = await self.repository.scan_recoverable(None, limit)
        results: list[RecoveryItem] = []
        for run in runs:
            unresolved = await self.repository.incomplete_invocations(run.run_id)
            unresolved_ids = tuple(item.invocation_id for item in unresolved)
            context = await self._recovered_context(run)
            if run.status is RunStatus.waiting_review:
                results.append(
                    RecoveryItem(
                        run.run_id,
                        run.status,
                        "preserve_manual_wait",
                        unresolved_ids,
                        **context,
                    )
                )
                continue
            if run.status is RunStatus.paused:
                results.append(
                    RecoveryItem(
                        run.run_id,
                        run.status,
                        "preserve_pause",
                        unresolved_ids,
                        run.paused_reason.root if run.paused_reason else None,
                        **context,
                    )
                )
                continue
            if unresolved_ids:
                paused = await self._pause_unknown(run, unresolved)
                results.append(
                    RecoveryItem(
                        run.run_id,
                        paused.status,
                        "pause_unknown_outcome",
                        unresolved_ids,
                        "External result is unresolved; automatic resend is forbidden.",
                        **context,
                    )
                )
                continue
            if run.status in {RunStatus.queued, RunStatus.running}:
                results.append(
                    RecoveryItem(
                        run.run_id,
                        run.status,
                        "resume_from_business_state",
                        **context,
                    )
                )
        return results

    async def _recovered_context(self, run: AgentRun) -> dict[str, Any]:
        """从同一 SQLite 真源汇总当前尝试、门禁台账与已完成产物引用。"""
        state = await self.repository.read_runtime_state(run.run_id) or {}
        pending_attempt_raw = state.get("pending_attempt_id")
        stage_attempt_id: Identifier | None = None
        if isinstance(pending_attempt_raw, str) and pending_attempt_raw:
            try:
                stage_attempt_id = Identifier(pending_attempt_raw)
            except Exception:
                stage_attempt_id = None
        if stage_attempt_id is None:
            attempts = await self.repository.get_attempts(run.run_id)
            candidates = [
                item
                for item in attempts
                if run.current_stage is not None and item.stage is run.current_stage
            ]
            if candidates:
                latest = max(candidates, key=lambda item: item.attempt_number)
                stage_attempt_id = latest.stage_attempt_id
        gates = (
            self.gate_store.list_for_run(run.run_id)
            if self.gate_store is not None
            else ()
        )
        artifact_ids: list[Identifier] = []
        seen: set[str] = set()

        def add_artifact(raw: Any) -> None:
            if not isinstance(raw, str) or not raw or raw in seen:
                return
            try:
                identifier = Identifier(raw)
            except Exception:
                return
            seen.add(raw)
            artifact_ids.append(identifier)

        current = state.get("current_artifacts_by_stage")
        if isinstance(current, Mapping):
            for raw in current.values():
                add_artifact(raw)
        released = state.get("released_versions")
        if isinstance(released, (list, tuple)):
            for raw in released:
                add_artifact(raw)
        if self.artifacts is not None and hasattr(self.artifacts, "list_run_artifacts"):
            try:
                refs = await self.artifacts.list_run_artifacts(run.run_id)
            except Exception:
                refs = []
            for ref in refs:
                add_artifact(getattr(ref, "version_id", None))
                version_id = getattr(ref, "version_id", None)
                root = getattr(version_id, "root", version_id)
                if isinstance(root, str):
                    add_artifact(root)
        return {
            "current_stage": run.current_stage,
            "stage_attempt_id": stage_attempt_id,
            "gates": gates,
            "artifact_version_ids": tuple(artifact_ids),
        }

    async def _pause_unknown(
        self, run: AgentRun, unresolved: list[InvocationRecord]
    ) -> AgentRun:
        lease = await self.repository.claim_lease(
            run.run_id, self.owner_id, self.lease_seconds
        )
        if lease is None:
            current = await self.repository.read_run_by_id(run.run_id)
            return current or run
        latest = await self.repository.read_run_by_id(run.run_id)
        if latest is None or latest.version.root != run.version.root:
            await self.repository.release_lease(lease)
            return latest or run
        now = utc_now()
        paused = latest.model_copy(
            update={
                "status": RunStatus.paused,
                "paused_reason": PausedReason(
                    "Invocation outcome unknown; reconcile externally before retrying."
                ),
                "version": latest.version.__class__(latest.version.root + 1),
                "updated_at": UtcDateTime(now),
            }
        )
        event = make_event(
            latest.run_id,
            paused.version.root,
            "run.paused.unknown_outcome",
            "An already-dispatched call has no durable result; no automatic retry was sent.",
            stage=latest.current_stage,
        )
        fingerprint = "unknown-outcome:" + ",".join(
            sorted(item.invocation_id.root for item in unresolved)
        )
        try:
            return await self.repository.commit_transition(
                latest.run_id,
                latest.version.root,
                paused,
                [event],
                {},
                lease=lease,
                idempotency_key=Identifier(f"recovery:{fingerprint}"),
                request_fingerprint=fingerprint,
            )
        finally:
            await self.repository.release_lease(lease)
