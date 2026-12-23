# Copyright 2026 qinxuedong (Gods-Workbench Authors)
# SPDX-License-Identifier: FSL-1.1-Apache-2.0
#
# Licensed under the Functional Source License, Version 1.1, Apache 2.0
# Future License (the "License"); you may not use this file except in
# compliance with the License. You may obtain a copy of the License at
#     https://fsl.software/
#
# Unless required by applicable law or agreed to in writing, software
# distributed under the License is distributed on an "AS IS" BASIS,
# WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
# See the License for the specific language governing permissions and
# limitations under the License.

"""智能画布 SQLite 持久任务表（摘除内存原型存储）。

数据文件严格遵循三态隔离：落盘于 ``data_root() / "canvas_tasks.sqlite3"``，
测试态自动隔离在 ``tmp_path``；开启 WAL 与外键约束，损坏或不可写时 fail-closed。
"""

from __future__ import annotations

import json
import sqlite3
import threading
from contextlib import contextmanager
from pathlib import Path
from typing import Any

from gw.core.errors import CleanroomException
from gw.core.storage import data_root, now_iso
from gw.god_canvas.tasks import SmartCanvasTaskResponse, TaskStatus

TERMINAL_TASK_STATES = frozenset(
    {
        TaskStatus.COMPLETED.value,
        TaskStatus.FAILED.value,
        TaskStatus.CANCELLED.value,
    }
)

ALLOWED_STATE_TRANSITIONS: dict[str, set[str]] = {
    TaskStatus.ACCEPTED.value: {
        TaskStatus.RUNNING.value,
        TaskStatus.CANCELLED.value,
        TaskStatus.FAILED.value,
    },
    TaskStatus.RUNNING.value: {
        TaskStatus.WAITING_REVIEW.value,
        TaskStatus.PAUSED.value,
        TaskStatus.COMPLETED.value,
        TaskStatus.FAILED.value,
        TaskStatus.CANCELLED.value,
    },
    TaskStatus.WAITING_REVIEW.value: {
        TaskStatus.RUNNING.value,
        TaskStatus.PAUSED.value,
        TaskStatus.COMPLETED.value,
        TaskStatus.FAILED.value,
        TaskStatus.CANCELLED.value,
    },
    TaskStatus.PAUSED.value: {
        TaskStatus.RUNNING.value,
        TaskStatus.FAILED.value,
        TaskStatus.CANCELLED.value,
    },
}

_SCHEMA_SQL = """
CREATE TABLE IF NOT EXISTS canvas_job_seq (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    seq INTEGER NOT NULL
);

INSERT OR IGNORE INTO canvas_job_seq (id, seq) VALUES (1, 0);

CREATE TABLE IF NOT EXISTS canvas_jobs (
    job_id TEXT PRIMARY KEY,
    canvas_id TEXT NOT NULL,
    project_id TEXT NOT NULL,
    owner_key TEXT NOT NULL,
    run_mode TEXT NOT NULL,
    state TEXT NOT NULL,
    expected_version INTEGER,
    entry_nodes_json TEXT NOT NULL,
    inputs_json TEXT NOT NULL,
    poll_hint TEXT,
    result_json TEXT,
    error TEXT,
    error_code TEXT,
    episode_code TEXT,
    pipeline_id TEXT,
    interrupted_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    finished_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_canvas_jobs_canvas_id
    ON canvas_jobs (canvas_id);

CREATE INDEX IF NOT EXISTS idx_canvas_jobs_owner_state
    ON canvas_jobs (owner_key, state);

CREATE TABLE IF NOT EXISTS canvas_job_nodes (
    job_id TEXT NOT NULL,
    entity_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    topo_order INTEGER NOT NULL DEFAULT 0,
    state TEXT NOT NULL,
    inputs_json TEXT,
    output_json TEXT,
    output_asset_ids_json TEXT NOT NULL DEFAULT '[]',
    error_code TEXT,
    error_message TEXT,
    started_at TEXT,
    finished_at TEXT,
    PRIMARY KEY (job_id, entity_id),
    FOREIGN KEY (job_id) REFERENCES canvas_jobs(job_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_canvas_job_nodes_order
    ON canvas_job_nodes (job_id, topo_order);
"""


def _check_no_symlink(path: Path) -> None:
    if path.is_symlink() or (
        path.exists() and getattr(path.lstat(), "st_file_attributes", 0) & 0x400
    ):
        raise ValueError("画布任务库路径不接受符号链接或重解析点")


def _json_dumps(value: Any) -> str:
    return json.dumps(value, ensure_ascii=False, sort_keys=True)


def _json_loads(raw: str | None, default: Any = None) -> Any:
    if raw is None or raw == "":
        return default
    return json.loads(raw)


class CanvasTaskStore:
    """SQLite 画布任务与节点执行持久化存储。"""

    def __init__(self, db_path: Path | None = None) -> None:
        self._explicit_db_path = db_path
        self._lock = threading.RLock()

    def db_path(self) -> Path:
        if self._explicit_db_path is not None:
            return self._explicit_db_path
        return data_root() / "canvas_tasks.sqlite3"

    @contextmanager
    def _connect(self):
        with self._lock:
            path = self.db_path()
            try:
                _check_no_symlink(path.parent)
                path.parent.mkdir(parents=True, exist_ok=True)
                _check_no_symlink(path)
                for suffix in ("-wal", "-shm"):
                    _check_no_symlink(path.with_name(path.name + suffix))
                conn = sqlite3.connect(str(path), timeout=5.0)
                conn.row_factory = sqlite3.Row
                conn.execute("PRAGMA journal_mode=WAL")
                conn.execute("PRAGMA foreign_keys=ON")
                conn.execute("PRAGMA busy_timeout=5000")
                conn.executescript(_SCHEMA_SQL)
            except (OSError, ValueError, sqlite3.Error):
                raise CleanroomException(
                    503,
                    "CANVAS_STORAGE_UNAVAILABLE",
                    "画布任务持久化存储不可用，未覆盖原状态",
                ) from None
            try:
                yield conn
                conn.commit()
            except CleanroomException:
                conn.rollback()
                raise
            except (OSError, ValueError, TypeError, sqlite3.Error):
                conn.rollback()
                raise CleanroomException(
                    503,
                    "CANVAS_STORAGE_UNAVAILABLE",
                    "画布任务持久化写入失败，未覆盖原状态",
                ) from None
            finally:
                conn.close()

    def sync_min_sequence(self, min_seq: int) -> None:
        """兼容历史 canvases_registry.json 序号，保证新 job_id 单调不回退。"""
        if min_seq <= 0:
            return
        with self._connect() as conn:
            conn.execute(
                "UPDATE canvas_job_seq SET seq = MAX(seq, ?) WHERE id = 1",
                (int(min_seq),),
            )

    def import_legacy_jobs(
        self,
        legacy_jobs: dict[str, SmartCanvasTaskResponse],
        legacy_owners: dict[str, dict[str, str]],
        legacy_seq: int,
    ) -> None:
        """单向兼容导入旧注册表中的残留任务记录（幂等 INSERT OR IGNORE）。"""
        if not legacy_jobs and legacy_seq <= 0:
            return
        stamp = now_iso()
        with self._connect() as conn:
            if legacy_seq > 0:
                conn.execute(
                    "UPDATE canvas_job_seq SET seq = MAX(seq, ?) WHERE id = 1",
                    (int(legacy_seq),),
                )
            for job_id, job in legacy_jobs.items():
                owner = legacy_owners.get(job_id) or {}
                dumped = job.model_dump(mode="json")
                conn.execute(
                    """
                    INSERT OR IGNORE INTO canvas_jobs (
                        job_id, canvas_id, project_id, owner_key, run_mode, state,
                        expected_version, entry_nodes_json, inputs_json, poll_hint,
                        result_json, error, error_code, episode_code, pipeline_id,
                        interrupted_at, created_at, updated_at, finished_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        job_id,
                        str(owner.get("canvas_id") or dumped.get("canvas_id") or ""),
                        str(owner.get("project_id") or dumped.get("project_id") or ""),
                        str(owner.get("owner_key") or ""),
                        str(dumped.get("run_mode") or "single"),
                        str(job.state),
                        None,
                        "[]",
                        "{}",
                        job.poll_hint,
                        _json_dumps(job.result) if job.result is not None else None,
                        job.error,
                        dumped.get("error_code"),
                        None,
                        None,
                        dumped.get("interrupted_at"),
                        str(dumped.get("created_at") or stamp),
                        str(dumped.get("updated_at") or stamp),
                        dumped.get("finished_at"),
                    ),
                )

    def create_job(
        self,
        *,
        canvas_id: str,
        project_id: str,
        owner_key: str,
        run_mode: str,
        expected_version: int | None,
        entry_nodes: list[str],
        inputs: dict[str, Any],
        planned_nodes: list[tuple[str, str, int]],
        episode_code: str | None = None,
        pipeline_id: str | None = None,
    ) -> SmartCanvasTaskResponse:
        """在单事务中分配递增 job_id、写入主任务行与计划节点行。"""
        stamp = now_iso()
        with self._connect() as conn:
            conn.execute("UPDATE canvas_job_seq SET seq = seq + 1 WHERE id = 1")
            seq_row = conn.execute("SELECT seq FROM canvas_job_seq WHERE id = 1").fetchone()
            job_seq = int(seq_row["seq"])
            job_id = f"job-{job_seq:04d}"
            poll_hint = f"/api/jobs/{job_id}"
            conn.execute(
                """
                INSERT INTO canvas_jobs (
                    job_id, canvas_id, project_id, owner_key, run_mode, state,
                    expected_version, entry_nodes_json, inputs_json, poll_hint,
                    result_json, error, error_code, episode_code, pipeline_id,
                    interrupted_at, created_at, updated_at, finished_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, ?, ?, NULL, ?, ?, NULL)
                """,
                (
                    job_id,
                    canvas_id,
                    project_id,
                    owner_key,
                    run_mode,
                    TaskStatus.ACCEPTED.value,
                    expected_version,
                    _json_dumps(entry_nodes),
                    _json_dumps(inputs),
                    poll_hint,
                    episode_code,
                    pipeline_id,
                    stamp,
                    stamp,
                ),
            )
            for entity_id, kind, topo_order in planned_nodes:
                conn.execute(
                    """
                    INSERT INTO canvas_job_nodes (
                        job_id, entity_id, kind, topo_order, state,
                        inputs_json, output_json, output_asset_ids_json,
                        error_code, error_message, started_at, finished_at
                    ) VALUES (?, ?, ?, ?, 'pending', NULL, NULL, '[]', NULL, NULL, NULL, NULL)
                    """,
                    (job_id, entity_id, kind, topo_order),
                )
            return self._load_job_response(conn, job_id)

    def get_job_record(self, job_id: str) -> dict[str, Any] | None:
        """读取含归属与输入载荷的完整内部任务记录。"""
        with self._connect() as conn:
            row = conn.execute(
                "SELECT * FROM canvas_jobs WHERE job_id = ?", (job_id,)
            ).fetchone()
            if row is None:
                return None
            nodes = self._load_node_rows(conn, job_id)
            return {
                "job_id": row["job_id"],
                "canvas_id": row["canvas_id"],
                "project_id": row["project_id"],
                "owner_key": row["owner_key"],
                "run_mode": row["run_mode"],
                "state": row["state"],
                "expected_version": row["expected_version"],
                "entry_nodes": _json_loads(row["entry_nodes_json"], []),
                "inputs": _json_loads(row["inputs_json"], {}),
                "poll_hint": row["poll_hint"],
                "result": _json_loads(row["result_json"], None),
                "error": row["error"],
                "error_code": row["error_code"],
                "episode_code": row["episode_code"],
                "pipeline_id": row["pipeline_id"],
                "interrupted_at": row["interrupted_at"],
                "created_at": row["created_at"],
                "updated_at": row["updated_at"],
                "finished_at": row["finished_at"],
                "nodes": nodes,
            }

    def get_job(self, job_id: str) -> SmartCanvasTaskResponse | None:
        with self._connect() as conn:
            return self._load_job_response_or_none(conn, job_id)

    def get_job_binding(self, job_id: str) -> dict[str, str] | None:
        with self._connect() as conn:
            row = conn.execute(
                "SELECT owner_key, canvas_id, project_id FROM canvas_jobs WHERE job_id = ?",
                (job_id,),
            ).fetchone()
            if row is None:
                return None
            return {
                "owner_key": str(row["owner_key"]),
                "canvas_id": str(row["canvas_id"]),
                "project_id": str(row["project_id"]),
            }

    def list_jobs(self) -> list[SmartCanvasTaskResponse]:
        with self._connect() as conn:
            rows = conn.execute(
                "SELECT job_id FROM canvas_jobs ORDER BY created_at ASC, job_id ASC"
            ).fetchall()
            return [self._load_job_response(conn, str(r["job_id"])) for r in rows]

    def list_job_ids(self) -> list[str]:
        with self._connect() as conn:
            rows = conn.execute(
                "SELECT job_id FROM canvas_jobs ORDER BY created_at ASC, job_id ASC"
            ).fetchall()
            return [str(r["job_id"]) for r in rows]

    def update_job_state(
        self,
        job_id: str,
        state: str,
        *,
        result: dict[str, Any] | None = None,
        error: str | None = None,
        error_code: str | None = None,
        preserve_result: bool = False,
    ) -> SmartCanvasTaskResponse:
        """按状态机约束原子推进任务状态；终态强制清空 poll_hint。"""
        stamp = now_iso()
        with self._connect() as conn:
            row = conn.execute(
                "SELECT state, result_json FROM canvas_jobs WHERE job_id = ?",
                (job_id,),
            ).fetchone()
            if row is None:
                raise CleanroomException(
                    status_code=404,
                    code="JOB_NOT_FOUND",
                    message=f"任务 {job_id} 不存在",
                )
            current = str(row["state"])
            if current in TERMINAL_TASK_STATES:
                raise CleanroomException(
                    status_code=400,
                    code="ILLEGAL_STATE_TRANSITION",
                    message=f"任务 {job_id} 当前已处于终端状态 {current}，不可流转至 {state}",
                )
            if state not in ALLOWED_STATE_TRANSITIONS.get(current, set()):
                raise CleanroomException(
                    status_code=400,
                    code="ILLEGAL_STATE_TRANSITION",
                    message=f"任务 {job_id} 不允许从 {current} 流转至 {state}",
                )
            poll_hint = None if state in TERMINAL_TASK_STATES else f"/api/jobs/{job_id}"
            finished_at = stamp if state in TERMINAL_TASK_STATES else None
            result_json = (
                row["result_json"]
                if preserve_result and result is None
                else (_json_dumps(result) if result is not None else None)
            )
            conn.execute(
                """
                UPDATE canvas_jobs
                SET state = ?, poll_hint = ?, result_json = ?, error = ?,
                    error_code = ?, updated_at = ?, finished_at = ?
                WHERE job_id = ?
                """,
                (
                    state,
                    poll_hint,
                    result_json,
                    error,
                    error_code,
                    stamp,
                    finished_at,
                    job_id,
                ),
            )
            if state == TaskStatus.CANCELLED.value:
                conn.execute(
                    """
                    UPDATE canvas_job_nodes
                    SET state = 'cancelled',
                        error_code = COALESCE(error_code, 'CANVAS_TASK_CANCELLED'),
                        error_message = COALESCE(error_message, '任务已取消'),
                        finished_at = COALESCE(finished_at, ?)
                    WHERE job_id = ? AND state IN ('pending', 'running', 'waiting_review')
                    """,
                    (stamp, job_id),
                )
            return self._load_job_response(conn, job_id)

    def update_node_state(
        self,
        job_id: str,
        entity_id: str,
        *,
        state: str,
        kind: str | None = None,
        topo_order: int | None = None,
        inputs: dict[str, Any] | None = None,
        output: dict[str, Any] | None = None,
        output_asset_ids: list[str] | None = None,
        error_code: str | None = None,
        error_message: str | None = None,
        mark_started: bool = False,
        mark_finished: bool = False,
    ) -> None:
        """持久化更新单个节点的执行状态、产出与资产引用。"""
        stamp = now_iso()
        with self._connect() as conn:
            existing = conn.execute(
                "SELECT * FROM canvas_job_nodes WHERE job_id = ? AND entity_id = ?",
                (job_id, entity_id),
            ).fetchone()
            if existing is None:
                conn.execute(
                    """
                    INSERT INTO canvas_job_nodes (
                        job_id, entity_id, kind, topo_order, state,
                        inputs_json, output_json, output_asset_ids_json,
                        error_code, error_message, started_at, finished_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        job_id,
                        entity_id,
                        kind or "unknown",
                        topo_order if topo_order is not None else 0,
                        state,
                        _json_dumps(inputs) if inputs is not None else None,
                        _json_dumps(output) if output is not None else None,
                        _json_dumps(output_asset_ids or []),
                        error_code,
                        error_message,
                        stamp if mark_started else None,
                        stamp if mark_finished else None,
                    ),
                )
            else:
                started_at = (
                    existing["started_at"]
                    or (stamp if mark_started else None)
                )
                finished_at = (
                    stamp if mark_finished else existing["finished_at"]
                )
                conn.execute(
                    """
                    UPDATE canvas_job_nodes
                    SET state = ?,
                        inputs_json = COALESCE(?, inputs_json),
                        output_json = COALESCE(?, output_json),
                        output_asset_ids_json = COALESCE(?, output_asset_ids_json),
                        error_code = ?,
                        error_message = ?,
                        started_at = ?,
                        finished_at = ?
                    WHERE job_id = ? AND entity_id = ?
                    """,
                    (
                        state,
                        _json_dumps(inputs) if inputs is not None else None,
                        _json_dumps(output) if output is not None else None,
                        _json_dumps(output_asset_ids)
                        if output_asset_ids is not None
                        else None,
                        error_code,
                        error_message,
                        started_at,
                        finished_at,
                        job_id,
                        entity_id,
                    ),
                )
            conn.execute(
                "UPDATE canvas_jobs SET updated_at = ? WHERE job_id = ?",
                (stamp, job_id),
            )

    def recover_interrupted(self) -> list[str]:
        """启动恢复：将残留 accepted/running 任务与 running 节点安全收敛为中断终态。"""
        stamp = now_iso()
        interrupted: list[str] = []
        with self._connect() as conn:
            rows = conn.execute(
                "SELECT job_id FROM canvas_jobs WHERE state IN (?, ?)",
                (TaskStatus.ACCEPTED.value, TaskStatus.RUNNING.value),
            ).fetchall()
            for row in rows:
                job_id = str(row["job_id"])
                conn.execute(
                    """
                    UPDATE canvas_jobs
                    SET state = ?, error = ?, error_code = ?, poll_hint = NULL,
                        interrupted_at = ?, updated_at = ?, finished_at = ?
                    WHERE job_id = ?
                    """,
                    (
                        TaskStatus.FAILED.value,
                        "CANVAS_TASK_INTERRUPTED",
                        "CANVAS_TASK_INTERRUPTED",
                        stamp,
                        stamp,
                        stamp,
                        job_id,
                    ),
                )
                conn.execute(
                    """
                    UPDATE canvas_job_nodes
                    SET state = 'failed', error_code = 'CANVAS_TASK_INTERRUPTED',
                        error_message = '进程重启导致节点执行中断', finished_at = ?
                    WHERE job_id = ? AND state = 'running'
                    """,
                    (stamp, job_id),
                )
                interrupted.append(job_id)

            # 兜底收敛：终态任务中若存在异常残留的 running 节点，一并安全收敛
            stale_rows = conn.execute(
                """
                SELECT DISTINCT j.job_id, j.state
                FROM canvas_jobs j
                JOIN canvas_job_nodes n ON n.job_id = j.job_id
                WHERE j.state IN (?, ?, ?) AND n.state = 'running'
                """,
                (
                    TaskStatus.CANCELLED.value,
                    TaskStatus.FAILED.value,
                    TaskStatus.COMPLETED.value,
                ),
            ).fetchall()
            for row in stale_rows:
                stale_job_id = str(row["job_id"])
                job_state = str(row["state"])
                node_state = (
                    "cancelled"
                    if job_state == TaskStatus.CANCELLED.value
                    else "failed"
                )
                node_err_code = (
                    "CANVAS_TASK_CANCELLED"
                    if job_state == TaskStatus.CANCELLED.value
                    else "CANVAS_TASK_INTERRUPTED"
                )
                node_err_msg = (
                    "任务已取消，收敛残留运行中节点"
                    if job_state == TaskStatus.CANCELLED.value
                    else "进程重启导致残留运行中节点中断"
                )
                conn.execute(
                    """
                    UPDATE canvas_job_nodes
                    SET state = ?, error_code = COALESCE(error_code, ?),
                        error_message = COALESCE(error_message, ?),
                        finished_at = COALESCE(finished_at, ?)
                    WHERE job_id = ? AND state = 'running'
                    """,
                    (node_state, node_err_code, node_err_msg, stamp, stale_job_id),
                )
                if stale_job_id not in interrupted:
                    interrupted.append(stale_job_id)
        return interrupted

    def _load_node_rows(
        self, conn: sqlite3.Connection, job_id: str
    ) -> dict[str, dict[str, Any]]:
        rows = conn.execute(
            """
            SELECT * FROM canvas_job_nodes
            WHERE job_id = ?
            ORDER BY topo_order ASC, entity_id ASC
            """,
            (job_id,),
        ).fetchall()
        node_states: dict[str, dict[str, Any]] = {}
        for row in rows:
            node_states[str(row["entity_id"])] = {
                "entity_id": str(row["entity_id"]),
                "kind": str(row["kind"]),
                "topo_order": int(row["topo_order"]),
                "state": str(row["state"]),
                "output": _json_loads(row["output_json"], None),
                "output_asset_ids": _json_loads(row["output_asset_ids_json"], []),
                "error_code": row["error_code"],
                "error_message": row["error_message"],
                "started_at": row["started_at"],
                "finished_at": row["finished_at"],
            }
        return node_states

    def _load_job_response_or_none(
        self, conn: sqlite3.Connection, job_id: str
    ) -> SmartCanvasTaskResponse | None:
        row = conn.execute(
            "SELECT * FROM canvas_jobs WHERE job_id = ?", (job_id,)
        ).fetchone()
        if row is None:
            return None
        node_states = self._load_node_rows(conn, job_id)
        asset_ids: list[str] = []
        seen_assets: set[str] = set()
        for info in node_states.values():
            for aid in info.get("output_asset_ids") or []:
                if aid and aid not in seen_assets:
                    seen_assets.add(aid)
                    asset_ids.append(aid)
        payload: dict[str, Any] = {
            "job_id": str(row["job_id"]),
            "state": str(row["state"]),
            "poll_hint": row["poll_hint"],
            "result": _json_loads(row["result_json"], None),
            "error": row["error"],
            "canvas_id": str(row["canvas_id"]),
            "project_id": str(row["project_id"]),
            "run_mode": str(row["run_mode"]),
            "durability": "sqlite",
            "execution_enabled": True,
            "node_states": node_states,
            "output_asset_ids": asset_ids,
            "error_code": row["error_code"],
            "interrupted_at": row["interrupted_at"],
            "created_at": row["created_at"],
            "updated_at": row["updated_at"],
            "finished_at": row["finished_at"],
        }
        return SmartCanvasTaskResponse.model_validate(payload)

    def _load_job_response(
        self, conn: sqlite3.Connection, job_id: str
    ) -> SmartCanvasTaskResponse:
        resp = self._load_job_response_or_none(conn, job_id)
        if resp is None:
            raise CleanroomException(404, "JOB_NOT_FOUND", f"任务 {job_id} 不存在")
        return resp


__all__ = [
    "ALLOWED_STATE_TRANSITIONS",
    "CanvasTaskStore",
    "TERMINAL_TASK_STATES",
]
