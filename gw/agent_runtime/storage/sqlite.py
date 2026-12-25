"""Workspace-confined SQLite connection factory for development/test adapters.

This is deliberately not a production database selection. Each operation opens an
independent connection so separate processes exercise the same durable file.
"""

from __future__ import annotations

import sqlite3
from pathlib import Path

from gw.agent_runtime.config import (
    PathIsolationError,
    resolve_trusted_path,
    resolve_workspace_path,
    workspace_root,
)

_DEFAULT_RELATIVE = Path(".local/runtime-dev/data/runtime.sqlite3")


def ensure_agent_gates_schema(connection: sqlite3.Connection) -> None:
    """幂等创建/迁移 ``agent_gates``（方案 A：无外键，仅加列与索引）。

    调用方负责事务边界；本函数不删旧行、不重建表，重复执行无副作用。
    """
    connection.execute(
        """
        CREATE TABLE IF NOT EXISTS agent_gates (
            gate_id TEXT PRIMARY KEY,
            run_id TEXT NOT NULL,
            kind TEXT NOT NULL,
            state TEXT NOT NULL,
            version INTEGER NOT NULL CHECK(version >= 0),
            history_json TEXT NOT NULL,
            stage_attempt_id TEXT,
            artifact_version_id TEXT
        )
        """
    )
    columns = {
        row["name"] for row in connection.execute("PRAGMA table_info(agent_gates)")
    }
    if "stage_attempt_id" not in columns:
        connection.execute(
            "ALTER TABLE agent_gates ADD COLUMN stage_attempt_id TEXT"
        )
    if "artifact_version_id" not in columns:
        connection.execute(
            "ALTER TABLE agent_gates ADD COLUMN artifact_version_id TEXT"
        )
    connection.execute(
        "CREATE INDEX IF NOT EXISTS ix_agent_gates_run "
        "ON agent_gates(run_id, gate_id)"
    )
    connection.execute(
        "CREATE INDEX IF NOT EXISTS ix_agent_gates_scope "
        "ON agent_gates(run_id, kind, stage_attempt_id)"
    )


class _ClosingConnection(sqlite3.Connection):
    """Connection context manager that also closes its file handle on exit."""

    def __exit__(self, exc_type, exc_value, traceback):
        try:
            return super().__exit__(exc_type, exc_value, traceback)
        finally:
            self.close()


class SQLiteDatabase:
    """SQLite file constrained to a non-symlink path beneath this checkout's .local."""

    def __init__(
        self, path: str | Path | None = None, *, trusted_root: str | Path | None = None
    ) -> None:
        if trusted_root is None:
            root = workspace_root()
            candidate = Path(path) if path is not None else root / _DEFAULT_RELATIVE
            safe = resolve_workspace_path(candidate)
            local_root = resolve_workspace_path(".local")
            try:
                safe.relative_to(local_root)
            except ValueError as exc:
                raise PathIsolationError(
                    "Runtime SQLite data must remain below workspace .local."
                ) from exc
        else:
            candidate = (
                Path(path) if path is not None else Path("agent/runtime.sqlite3")
            )
            safe = resolve_trusted_path(candidate, trusted_root=trusted_root)
        if safe.suffix not in {".sqlite3", ".sqlite", ".db"}:
            raise ValueError("SQLite database path must use .sqlite3, .sqlite, or .db.")
        if safe.exists() and not safe.is_file():
            raise PathIsolationError("Runtime SQLite database path must be a file.")
        self.path = safe
        self.path.parent.mkdir(parents=True, exist_ok=True)
        from gw.core.write_window import writes_blocked

        if not writes_blocked():
            self._initialize()

    def connect(self) -> sqlite3.Connection:
        # QIN-627 L3：只读窗口内以 mode=ro 打开，运行记录查询仍可用。
        from gw.core.write_window import open_sqlite, writes_blocked

        connection = open_sqlite(
            self.path,
            write=not writes_blocked(),
            timeout=30,
            isolation_level=None,
            factory=_ClosingConnection,
        )
        connection.row_factory = sqlite3.Row
        connection.execute("PRAGMA foreign_keys = ON")
        connection.execute("PRAGMA busy_timeout = 30000")
        return connection

    def _initialize(self) -> None:
        with self.connect() as connection:
            connection.execute("PRAGMA journal_mode = WAL")
            connection.executescript(
                """
                CREATE TABLE IF NOT EXISTS runs (
                    run_id TEXT PRIMARY KEY,
                    project_id TEXT NOT NULL,
                    version INTEGER NOT NULL CHECK(version >= 0),
                    run_json TEXT NOT NULL,
                    state_json TEXT NOT NULL
                );
                CREATE INDEX IF NOT EXISTS ix_runs_project ON runs(project_id, run_id);
                CREATE TABLE IF NOT EXISTS events (
                    run_id TEXT NOT NULL REFERENCES runs(run_id) ON DELETE CASCADE,
                    event_seq INTEGER NOT NULL CHECK(event_seq >= 1),
                    event_id TEXT NOT NULL,
                    event_json TEXT NOT NULL,
                    PRIMARY KEY(run_id, event_seq),
                    UNIQUE(run_id, event_id)
                );
                CREATE TABLE IF NOT EXISTS leases (
                    run_id TEXT PRIMARY KEY REFERENCES runs(run_id) ON DELETE CASCADE,
                    owner_id TEXT NOT NULL,
                    generation INTEGER NOT NULL CHECK(generation >= 1),
                    expires_at TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS invocations (
                    invocation_id TEXT PRIMARY KEY,
                    run_id TEXT NOT NULL REFERENCES runs(run_id) ON DELETE CASCADE,
                    idempotency_key TEXT NOT NULL,
                    request_fingerprint TEXT NOT NULL,
                    record_json TEXT NOT NULL,
                    result_json TEXT,
                    UNIQUE(run_id, idempotency_key)
                );
                CREATE TABLE IF NOT EXISTS artifacts (
                    version_id TEXT PRIMARY KEY,
                    artifact_id TEXT NOT NULL,
                    run_id TEXT,
                    stage TEXT,
                    idempotency_key TEXT NOT NULL UNIQUE,
                    artifact_json TEXT NOT NULL,
                    content TEXT NOT NULL
                );
                CREATE INDEX IF NOT EXISTS ix_artifacts_run ON artifacts(run_id, stage);
                CREATE TABLE IF NOT EXISTS artifact_idempotency_fingerprints (
                    idempotency_key TEXT PRIMARY KEY REFERENCES artifacts(idempotency_key) ON DELETE CASCADE,
                    request_fingerprint TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS attempts (
                    stage_attempt_id TEXT PRIMARY KEY,
                    run_id TEXT NOT NULL REFERENCES runs(run_id) ON DELETE CASCADE,
                    stage TEXT NOT NULL,
                    attempt_json TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS reviews (
                    review_id TEXT PRIMARY KEY,
                    run_id TEXT NOT NULL REFERENCES runs(run_id) ON DELETE CASCADE,
                    artifact_version_id TEXT NOT NULL,
                    review_json TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS approvals (
                    approval_id TEXT PRIMARY KEY,
                    run_id TEXT NOT NULL REFERENCES runs(run_id) ON DELETE CASCADE,
                    artifact_version_id TEXT NOT NULL,
                    approval_json TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS idempotency (
                    run_id TEXT NOT NULL REFERENCES runs(run_id) ON DELETE CASCADE,
                    idempotency_key TEXT NOT NULL,
                    request_fingerprint TEXT NOT NULL,
                    response_json TEXT NOT NULL,
                    response_kind TEXT NOT NULL DEFAULT 'AgentRun',
                    PRIMARY KEY(run_id, idempotency_key)
                );
                CREATE TABLE IF NOT EXISTS create_keys (
                    project_id TEXT NOT NULL,
                    idempotency_key TEXT NOT NULL,
                    request_fingerprint TEXT NOT NULL,
                    run_id TEXT NOT NULL REFERENCES runs(run_id) ON DELETE CASCADE,
                    PRIMARY KEY(project_id, idempotency_key)
                );
                CREATE TABLE IF NOT EXISTS invocation_operations (
                    run_id TEXT NOT NULL REFERENCES runs(run_id) ON DELETE CASCADE,
                    operation_id TEXT NOT NULL,
                    invocation_id TEXT NOT NULL,
                    result_json TEXT NOT NULL,
                    PRIMARY KEY(run_id, operation_id)
                );
                CREATE TABLE IF NOT EXISTS retry_reservations (
                    run_id TEXT NOT NULL REFERENCES runs(run_id) ON DELETE CASCADE,
                    reservation_id TEXT NOT NULL,
                    operation_id TEXT NOT NULL,
                    request_fingerprint TEXT NOT NULL,
                    response_json TEXT NOT NULL,
                    PRIMARY KEY(run_id, reservation_id)
                );
                CREATE TABLE IF NOT EXISTS checkpoints (
                    checkpoint_ref TEXT PRIMARY KEY,
                    run_id TEXT NOT NULL REFERENCES runs(run_id) ON DELETE CASCADE,
                    lease_generation INTEGER NOT NULL,
                    checkpoint_json TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS agent_gates (
                    gate_id TEXT PRIMARY KEY,
                    run_id TEXT NOT NULL,
                    kind TEXT NOT NULL,
                    state TEXT NOT NULL,
                    version INTEGER NOT NULL CHECK(version >= 0),
                    history_json TEXT NOT NULL,
                    stage_attempt_id TEXT,
                    artifact_version_id TEXT
                );
                CREATE INDEX IF NOT EXISTS ix_agent_gates_run
                    ON agent_gates(run_id, gate_id);
                CREATE TABLE IF NOT EXISTS agent_tool_memo (
                    run_id TEXT NOT NULL,
                    idempotency_key TEXT NOT NULL,
                    request_fingerprint TEXT NOT NULL,
                    result_json TEXT NOT NULL,
                    PRIMARY KEY(run_id, idempotency_key)
                );
                CREATE TABLE IF NOT EXISTS global_agent_plans (
                    plan_id TEXT PRIMARY KEY,
                    session_id TEXT NOT NULL,
                    actor_id TEXT NOT NULL,
                    owner_key TEXT NOT NULL,
                    persona_id TEXT NOT NULL,
                    tool_name TEXT NOT NULL,
                    action_kind TEXT NOT NULL,
                    status TEXT NOT NULL,
                    summary TEXT NOT NULL,
                    target_summary_json TEXT NOT NULL,
                    affected_count INTEGER NOT NULL CHECK(affected_count >= 0),
                    target_version INTEGER,
                    estimated_model_calls INTEGER NOT NULL CHECK(estimated_model_calls >= 0),
                    payload_json TEXT NOT NULL,
                    receipt_json TEXT,
                    error_code TEXT,
                    error_message TEXT,
                    created_at TEXT NOT NULL,
                    expires_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL,
                    executed_at TEXT
                );
                CREATE INDEX IF NOT EXISTS ix_global_agent_plans_owner_status
                    ON global_agent_plans(owner_key, status, created_at);
                CREATE INDEX IF NOT EXISTS ix_global_agent_plans_session
                    ON global_agent_plans(session_id, created_at);
                CREATE TABLE IF NOT EXISTS global_agent_plan_audit (
                    audit_id TEXT PRIMARY KEY,
                    plan_id TEXT NOT NULL REFERENCES global_agent_plans(plan_id) ON DELETE CASCADE,
                    event_type TEXT NOT NULL,
                    actor_id TEXT NOT NULL,
                    detail_json TEXT NOT NULL,
                    created_at TEXT NOT NULL
                );
                CREATE INDEX IF NOT EXISTS ix_global_agent_plan_audit_plan
                    ON global_agent_plan_audit(plan_id, created_at);
                """
            )
            # 存量库可能缺少 T6d 作用域列；幂等加列/补索引，不重建表不删旧行。
            connection.execute("BEGIN IMMEDIATE")
            try:
                ensure_agent_gates_schema(connection)
                connection.commit()
            except Exception:
                connection.rollback()
                raise

    def transaction(self) -> sqlite3.Connection:
        """Return a connection with an immediate write transaction begun."""
        connection = self.connect()
        connection.execute("BEGIN IMMEDIATE")
        return connection

    @staticmethod
    def close_rollback(connection: sqlite3.Connection) -> None:
        try:
            if connection.in_transaction:
                connection.rollback()
        finally:
            connection.close()

    @staticmethod
    def close_commit(connection: sqlite3.Connection) -> None:
        try:
            connection.commit()
        finally:
            connection.close()
