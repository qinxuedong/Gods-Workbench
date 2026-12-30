"""生产链关键步骤的用户确认门禁状态机。

门禁以持久台账为真源：``GateRecord`` 存 SQLite，进程重启后状态与操作
历史完整恢复。与 ``agent_runtime`` 的 run 级恢复（recovery）和预算门禁
（policy）互补，不重复其职责；也未改动 lifecycle 的产物版本语义。
"""

from __future__ import annotations

import json
import sqlite3
from enum import StrEnum
from typing import Protocol

from pydantic import BaseModel, ConfigDict, Field

from gw.agent_runtime.errors import DomainError
from gw.agent_runtime.models import (
    ErrorCode,
    Identifier,
    ToolCostState,
    UtcDateTime,
    Version,
)
from gw.agent_runtime.repository import utc_now
from gw.agent_runtime.storage.sqlite import SQLiteDatabase, ensure_agent_gates_schema

_HISTORY_MAX_REASON = 512


class GateKind(StrEnum):
    """需要用户确认的生产链关键步骤。"""

    script = "script"
    storyboard = "storyboard"
    animatic = "animatic"
    i2v_submit = "i2v_submit"
    master_output = "master_output"


class GateState(StrEnum):
    pending = "pending"
    approved = "approved"
    changes_requested = "changes_requested"
    rolled_back = "rolled_back"


# 显式白名单：pending 可确认/要求修改/退回；changes_requested 重做后回到
# pending 再次请求；approved 与 rolled_back 为终态，无任何出边。
# 多轮约束：终态记录保留作历史，新阶段尝试以 stage_attempt_id 绑定新门禁，
# 统一经 GateStore.resolve_active() 解析，不新增终态出边。
_ALLOWED_TRANSITIONS: dict[GateState, frozenset[GateState]] = {
    GateState.pending: frozenset(
        {GateState.approved, GateState.changes_requested, GateState.rolled_back}
    ),
    GateState.changes_requested: frozenset({GateState.pending}),
    GateState.approved: frozenset(),
    GateState.rolled_back: frozenset(),
}


def is_transition_allowed(current: GateState, target: GateState) -> bool:
    """判断一次状态转移是否命中显式白名单；终态恒为 ``False``。"""
    return target in _ALLOWED_TRANSITIONS[current]


class GateTransitionRecord(BaseModel):
    """一次状态转移的不可变操作日志条目。"""

    model_config = ConfigDict(extra="forbid")

    from_state: GateState
    to_state: GateState
    actor_id: Identifier
    reason: str = Field(min_length=1, max_length=_HISTORY_MAX_REASON)
    at: UtcDateTime


class GateRecord(BaseModel):
    """单个门禁的持久状态；``version`` 供乐观锁 CAS 使用。"""

    model_config = ConfigDict(extra="forbid")

    gate_id: Identifier
    run_id: Identifier
    kind: GateKind
    state: GateState
    version: Version
    history: tuple[GateTransitionRecord, ...] = ()
    stage_attempt_id: Identifier | None = None
    artifact_version_id: Identifier | None = None


class GateCostRegistration(Protocol):
    """工具注册的最小结构化视图：仅依赖 ``cost_state`` 判定是否受门禁约束。"""

    cost_state: ToolCostState


def require_gate_for_tool(
    registration: GateCostRegistration,
    gate_state: GateState | None,
    *,
    request_id: str,
) -> None:
    """工具执行前的门禁校验：metered/unknown 成本未批准即拒绝（fail closed）。

    ``free`` 工具不受门禁限制；``gate_state`` 为 ``None`` 表示尚未建立门禁，
    对非 free 工具一律视为未批准。对象缺失 ``cost_state`` 属性或取值非法时
    按 ``ToolCostState.unknown`` 处理并 fail closed，不默认放行。
    """
    cost_state = getattr(registration, "cost_state", ToolCostState.unknown)
    if not isinstance(cost_state, ToolCostState):
        cost_state = ToolCostState.unknown
    if cost_state is ToolCostState.free:
        return
    if gate_state is not GateState.approved:
        raise DomainError(
            ErrorCode.MANUAL_REVIEW_REQUIRED,
            "A metered or unknown-cost tool requires an approved gate before execution.",
            request_id=request_id,
        )


def _history_json(history: tuple[GateTransitionRecord, ...]) -> str:
    return json.dumps(
        [entry.model_dump(mode="json") for entry in history],
        sort_keys=True,
        separators=(",", ":"),
        ensure_ascii=False,
    )


def _record_from_row(row: sqlite3.Row) -> GateRecord:
    history = tuple(
        GateTransitionRecord.model_validate(entry)
        for entry in json.loads(row["history_json"])
    )
    keys = set(row.keys())
    stage_attempt_raw = row["stage_attempt_id"] if "stage_attempt_id" in keys else None
    artifact_version_raw = (
        row["artifact_version_id"] if "artifact_version_id" in keys else None
    )
    return GateRecord(
        gate_id=Identifier(row["gate_id"]),
        run_id=Identifier(row["run_id"]),
        kind=GateKind(row["kind"]),
        state=GateState(row["state"]),
        version=Version(row["version"]),
        history=history,
        stage_attempt_id=Identifier(stage_attempt_raw)
        if isinstance(stage_attempt_raw, str) and stage_attempt_raw
        else None,
        artifact_version_id=Identifier(artifact_version_raw)
        if isinstance(artifact_version_raw, str) and artifact_version_raw
        else None,
    )


class GateStore:
    """``GateRecord`` 的 SQLite 持久台账。

    结构由共享 ``sqlite.py`` 的 ``ensure_agent_gates_schema`` 幂等创建/迁移；
    同一文件重建实例即可恢复全部状态与历史。只读窗口内避开 DDL 与写入。
    """

    def __init__(self, database: SQLiteDatabase | str | None = None) -> None:
        self.database = (
            database if isinstance(database, SQLiteDatabase) else SQLiteDatabase(database)
        )
        # 对齐 SQLiteDatabase.__init__：只读窗口内避开建表 DDL，读取既有台账仍可用。
        from gw.core.write_window import writes_blocked

        if not writes_blocked():
            self._initialize()

    @staticmethod
    def _require_writable(request_id: str) -> None:
        from gw.core.write_window import writes_blocked

        if writes_blocked():
            raise DomainError(
                ErrorCode.CAPABILITY_UNSUPPORTED,
                "The durable gate ledger is read-only.",
                request_id=request_id,
            )

    def _initialize(self) -> None:
        with self.database.connect() as connection:
            connection.execute("BEGIN IMMEDIATE")
            try:
                ensure_agent_gates_schema(connection)
                connection.commit()
            except Exception:
                connection.rollback()
                raise

    def create(
        self,
        *,
        gate_id: Identifier,
        run_id: Identifier,
        kind: GateKind,
        request_id: str,
        stage_attempt_id: Identifier | None = None,
        artifact_version_id: Identifier | None = None,
    ) -> GateRecord:
        """新建门禁，初始 ``pending``/version 0/空历史；重复 id 拒绝。"""
        self._require_writable(request_id)
        record = GateRecord(
            gate_id=gate_id,
            run_id=run_id,
            kind=kind,
            state=GateState.pending,
            version=Version(0),
            stage_attempt_id=stage_attempt_id,
            artifact_version_id=artifact_version_id,
        )
        connection = self.database.transaction()
        try:
            connection.execute(
                "INSERT INTO agent_gates("
                "gate_id, run_id, kind, state, version, history_json,"
                " stage_attempt_id, artifact_version_id"
                ") VALUES(?, ?, ?, ?, ?, ?, ?, ?)",
                (
                    record.gate_id.root,
                    record.run_id.root,
                    record.kind.value,
                    record.state.value,
                    record.version.root,
                    _history_json(record.history),
                    record.stage_attempt_id.root
                    if record.stage_attempt_id is not None
                    else None,
                    record.artifact_version_id.root
                    if record.artifact_version_id is not None
                    else None,
                ),
            )
            self.database.close_commit(connection)
            return record
        except sqlite3.IntegrityError as exc:
            self.database.close_rollback(connection)
            raise DomainError(
                ErrorCode.VALIDATION_FAILED,
                "A gate with this id already exists.",
                request_id=request_id,
            ) from exc
        except Exception:
            self.database.close_rollback(connection)
            raise

    def get(self, gate_id: Identifier) -> GateRecord | None:
        with self.database.connect() as connection:
            row = connection.execute(
                "SELECT * FROM agent_gates WHERE gate_id=?",
                (gate_id.root,),
            ).fetchone()
        return _record_from_row(row) if row is not None else None

    def list_for_run(self, run_id: Identifier) -> tuple[GateRecord, ...]:
        with self.database.connect() as connection:
            rows = connection.execute(
                "SELECT * FROM agent_gates WHERE run_id=? ORDER BY gate_id",
                (run_id.root,),
            ).fetchall()
        return tuple(_record_from_row(row) for row in rows)

    def resolve_active(
        self,
        run_id: Identifier,
        kind: GateKind,
        *,
        stage_attempt_id: Identifier | None = None,
        artifact_version_id: Identifier | None = None,
        allow_legacy_fallback: bool = True,
    ) -> GateRecord | None:
        """解析当前有效门禁：优先精确作用域，历史无作用域记录仅唯一时兼容。"""
        records = [item for item in self.list_for_run(run_id) if item.kind is kind]
        if stage_attempt_id is not None:
            scoped = [
                item for item in records if item.stage_attempt_id == stage_attempt_id
            ]
            if len(scoped) == 1:
                return scoped[0]
            if len(scoped) > 1:
                return None
            if not allow_legacy_fallback:
                return None
            legacy = [item for item in records if item.stage_attempt_id is None]
            return legacy[0] if len(legacy) == 1 else None
        if artifact_version_id is not None:
            matched = [
                item
                for item in records
                if item.artifact_version_id == artifact_version_id
            ]
            return matched[0] if len(matched) == 1 else None
        return records[0] if len(records) == 1 else None

    def transition(
        self,
        *,
        gate_id: Identifier,
        target: GateState,
        actor_id: Identifier,
        reason: str,
        expected_version: int,
        request_id: str,
        stage_attempt_id: Identifier | None = None,
        artifact_version_id: Identifier | None = None,
    ) -> GateRecord:
        """在写事务内执行 CAS 状态转移；每次转移追加一条历史记录。"""
        self._require_writable(request_id)
        connection = self.database.transaction()
        try:
            updated = self.transition_in_transaction(
                connection,
                gate_id=gate_id,
                target=target,
                actor_id=actor_id,
                reason=reason,
                expected_version=expected_version,
                request_id=request_id,
                stage_attempt_id=stage_attempt_id,
                artifact_version_id=artifact_version_id,
            )
            self.database.close_commit(connection)
            return updated
        except Exception:
            self.database.close_rollback(connection)
            raise

    @staticmethod
    def _build_transitioned_record(
        current: GateRecord,
        *,
        target: GateState,
        actor_id: Identifier,
        reason: str,
        expected_version: int,
        request_id: str,
        stage_attempt_id: Identifier | None,
        artifact_version_id: Identifier | None,
    ) -> GateRecord:
        if expected_version != current.version.root:
            raise DomainError(
                ErrorCode.REVISION_CONFLICT,
                "The gate version changed; reload state before deciding again.",
                request_id=request_id,
            )
        if not is_transition_allowed(current.state, target):
            raise DomainError(
                ErrorCode.VALIDATION_FAILED,
                "Gate transition "
                f"{current.state.value} -> {target.value} is not allowed.",
                request_id=request_id,
            )
        changes: dict[str, object] = {}
        if stage_attempt_id is not None:
            if (
                current.stage_attempt_id is not None
                and current.stage_attempt_id != stage_attempt_id
                and not (
                    current.state is GateState.changes_requested
                    and target is GateState.pending
                )
            ):
                raise DomainError(
                    ErrorCode.REVISION_CONFLICT,
                    "The gate is bound to another stage attempt; reload state before deciding again.",
                    request_id=request_id,
                )
            changes["stage_attempt_id"] = stage_attempt_id
        if artifact_version_id is not None:
            changes["artifact_version_id"] = artifact_version_id
        entry = GateTransitionRecord(
            from_state=current.state,
            to_state=target,
            actor_id=actor_id,
            reason=reason,
            at=UtcDateTime(utc_now()),
        )
        return current.model_copy(
            update={
                "state": target,
                "version": Version(current.version.root + 1),
                "history": (*current.history, entry),
                **changes,
            }
        )

    @staticmethod
    def _persist_gate_update(
        connection: sqlite3.Connection,
        *,
        current: GateRecord,
        updated: GateRecord,
        request_id: str,
    ) -> None:
        cursor = connection.execute(
            "UPDATE agent_gates SET state=?, version=?, history_json=?,"
            " stage_attempt_id=?, artifact_version_id=?"
            " WHERE gate_id=? AND version=?",
            (
                updated.state.value,
                updated.version.root,
                _history_json(updated.history),
                updated.stage_attempt_id.root
                if updated.stage_attempt_id is not None
                else None,
                updated.artifact_version_id.root
                if updated.artifact_version_id is not None
                else None,
                current.gate_id.root,
                current.version.root,
            ),
        )
        if cursor.rowcount != 1:
            raise DomainError(
                ErrorCode.REVISION_CONFLICT,
                "The gate version changed; reload state before deciding again.",
                request_id=request_id,
            )

    def transition_in_transaction(
        self,
        connection: sqlite3.Connection,
        *,
        gate_id: Identifier,
        target: GateState,
        actor_id: Identifier,
        reason: str,
        expected_version: int,
        request_id: str,
        stage_attempt_id: Identifier | None = None,
        artifact_version_id: Identifier | None = None,
    ) -> GateRecord:
        """在调用方开启的 SQLite 事务内执行同一 CAS 状态转移，不提交也不回滚。

        供 ``repository.commit_transition`` 把门禁推进与 run/events/idempotency
        放进同一事务原子提交；调用方负责在失败时回滚共享连接。
        """
        self._require_writable(request_id)
        row = connection.execute(
            "SELECT * FROM agent_gates WHERE gate_id=?",
            (gate_id.root,),
        ).fetchone()
        if row is None:
            raise DomainError(
                ErrorCode.VALIDATION_FAILED,
                "The gate does not exist.",
                request_id=request_id,
            )
        current = _record_from_row(row)
        updated = self._build_transitioned_record(
            current,
            target=target,
            actor_id=actor_id,
            reason=reason,
            expected_version=expected_version,
            request_id=request_id,
            stage_attempt_id=stage_attempt_id,
            artifact_version_id=artifact_version_id,
        )
        self._persist_gate_update(
            connection,
            current=current,
            updated=updated,
            request_id=request_id,
        )
        return updated


__all__ = [
    "GateCostRegistration",
    "GateKind",
    "GateRecord",
    "GateState",
    "GateStore",
    "GateTransitionRecord",
    "is_transition_allowed",
    "require_gate_for_tool",
]
