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

"""QIN-774 契约测试：任务中心统一接入 agent_runtime 并修复任务列表 degraded 误报。"""

from __future__ import annotations

import json
import sqlite3
import threading
from datetime import UTC, datetime, timedelta
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from gw.api import routes_observability as obs_routes
from gw.api.app import app
from gw.core.auth import AuthContext
from gw.observability.models import AppliedFilters
from gw.observability.service import ObservabilityService

AUTH_OWNER = {"Authorization": "Bearer owner-tok", "X-User-Role": "editor"}
AUTH_OTHER = {"Authorization": "Bearer other-tok", "X-User-Role": "editor"}


def _seed_runtime_db(
    data_root: Path,
    rows: list[tuple[str, str, int, dict, dict]],
    *,
    wal_mode: bool = True,
) -> Path:
    db_path = data_root / "agent" / "runtime.sqlite3"
    db_path.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(db_path)
    try:
        if wal_mode:
            conn.execute("PRAGMA journal_mode = WAL")
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS runs (
                run_id TEXT PRIMARY KEY,
                project_id TEXT NOT NULL,
                version INTEGER NOT NULL CHECK(version >= 0),
                run_json TEXT NOT NULL,
                state_json TEXT NOT NULL
            )
            """
        )
        for run_id, project_id, version, run_payload, state_payload in rows:
            conn.execute(
                "INSERT OR REPLACE INTO runs(run_id, project_id, version, run_json, state_json) "
                "VALUES (?, ?, ?, ?, ?)",
                (
                    run_id,
                    project_id,
                    version,
                    json.dumps(run_payload, ensure_ascii=False),
                    json.dumps(state_payload, ensure_ascii=False),
                ),
            )
        conn.commit()
    finally:
        conn.close()
    return db_path


@pytest.fixture()
def isolated_env(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    """隔离运行时数据目录与服务单例，避免受宿主目录或其它用例状态干扰。"""
    data_root = tmp_path / "data"
    data_root.mkdir(parents=True, exist_ok=True)
    monkeypatch.setenv("GW_RUNTIME_MODE", "test")
    monkeypatch.setenv("GW_DATA_DIR", str(data_root))
    monkeypatch.setenv("GW_LOCAL_AUTH_DB", str(data_root / "auth.sqlite3"))
    monkeypatch.setenv("GW_VIDEO_DATA_DIR", str(data_root / "video_tasks"))
    monkeypatch.setenv("GW_AUTH_MODE", "dev")
    monkeypatch.setenv("GW_TRUSTED_LOCAL", "0")

    from gw.asset_registry import dedup_confirm, index_jobs
    from gw.god_canvas.service import default_god_canvas_service
    from gw.observability import service as obs_service_mod
    from gw.projects_hub.service import default_projects_service, owner_key_for_context

    # 清理内存任务，构造干净冷启动基线
    monkeypatch.setattr(default_god_canvas_service, "list_jobs", lambda *_a, **_k: [])
    monkeypatch.setattr(default_god_canvas_service, "list_owned_jobs", lambda *_a, **_k: [])
    monkeypatch.setattr(index_jobs, "_default", None)
    monkeypatch.setattr(dedup_confirm, "_default", None)
    monkeypatch.setattr(
        obs_routes, "default_observability_service", ObservabilityService()
    )

    owner_auth = AuthContext(
        subject="owner-user", role="editor", mode="bearer", identity_domain="local"
    )
    owner_key_expected = owner_key_for_context(owner_auth)

    # 仅允许 owner 访问 prj-owned，拒绝 other 访问
    def _can_read(project_id: str, *, owner_key: str | None = None, role: str = "") -> bool:
        if project_id == "prj-owned":
            return owner_key is None or owner_key == owner_key_expected
        if project_id == "prj-private":
            return False
        return True

    monkeypatch.setattr(default_projects_service, "can_read_project", _can_read)
    monkeypatch.setattr(obs_service_mod.default_projects_service, "can_read_project", _can_read)

    def _fake_require_auth(authorization: str | None = None, x_user_role: str = "editor"):
        token = str(authorization or "")
        subject = "owner-user" if "owner" in token else "other-user"
        return AuthContext(
            subject=subject,
            role=x_user_role or "editor",
            mode="bearer",
            identity_domain="local",
        )

    monkeypatch.setattr(obs_routes, "require_authenticated", _fake_require_auth)
    client = TestClient(app, base_url="http://127.0.0.1")
    return client, data_root


def test_clean_cold_start_tasks_returns_ok_not_degraded(isolated_env):
    """AC2: 干净冷启动 / 空库携带默认 range=15m 时，不得误报 data_status=degraded。"""
    client, _ = isolated_env
    res = client.get("/api/observability/tasks?range=15m", headers=AUTH_OWNER)
    assert res.status_code == 200
    body = res.json()
    assert body["data_status"] == "ok", body
    assert body["degraded_sources"] == []
    assert body["data_gaps"] == []
    assert body["items"] == []
    assert body["source_counts"]["agent_runtime"] == 0
    assert body["source_counts"]["video_tasks"] == 0


def test_missing_identity_domain_does_not_degrade_video_tasks(isolated_env):
    """AC2: auth_context 缺少 identity_domain 时，video_tasks 视为空源而非 SOURCE_UNAVAILABLE。"""
    svc = ObservabilityService()
    auth_no_domain = AuthContext(
        subject="guest-user", role="editor", mode="dev", identity_domain=""
    )
    resp = svc.tasks(AppliedFilters(range="15m", limit=50), auth_context=auth_no_domain)
    assert resp.data_status.value == "ok", (resp.degraded_sources, resp.data_gaps)
    assert "video_tasks" not in resp.degraded_sources
    assert resp.source_counts.get("video_tasks") == 0


def test_agent_runtime_runs_projection_mapping_filter_and_acl(isolated_env):
    """AC1: 投影活跃与历史 agent_runtime 运行任务，状态映射、脱敏、source/project_id 过滤与 ACL 生效。"""
    client, data_root = isolated_env
    now = datetime.now(UTC)
    iso = lambda delta_sec: (now - timedelta(seconds=delta_sec)).isoformat().replace("+00:00", "Z")

    _seed_runtime_db(
        data_root,
        [
            (
                "run-queued-1",
                "prj-owned",
                1,
                {
                    "run_id": "run-queued-1",
                    "project_id": "prj-owned",
                    "status": "queued",
                    "current_stage": "intake",
                    "created_at": iso(60),
                    "updated_at": iso(50),
                },
                {"current_stage": "intake"},
            ),
            (
                "run-running-2",
                "prj-owned",
                3,
                {
                    "run_id": "run-running-2",
                    "project_id": "prj-owned",
                    "status": "running",
                    "current_stage": "script",
                    "created_at": iso(40),
                    "updated_at": iso(10),
                },
                {"current_stage": "script"},
            ),
            (
                "run-review-3",
                "prj-owned",
                4,
                {
                    "run_id": "run-review-3",
                    "project_id": "prj-owned",
                    "status": "waiting_review",
                    "current_stage": "storyboard",
                    "created_at": iso(35),
                    "updated_at": iso(20),
                },
                {"current_stage": "storyboard"},
            ),
            (
                "run-succeeded-4",
                "prj-owned",
                5,
                {
                    "run_id": "run-succeeded-4",
                    "project_id": "prj-owned",
                    "status": "succeeded",
                    "current_stage": "delivery",
                    "created_at": iso(120),
                    "updated_at": iso(30),
                },
                {"current_stage": "delivery"},
            ),
            (
                "run-failed-5",
                "prj-owned",
                2,
                {
                    "run_id": "run-failed-5",
                    "project_id": "prj-owned",
                    "status": "failed",
                    "current_stage": "render",
                    "created_at": iso(90),
                    "updated_at": iso(25),
                    "error": "failed at /Users/demo/secret.txt with Bearer tok_secret_999",
                },
                {"current_stage": "render"},
            ),
            (
                "run-private-6",
                "prj-private",
                1,
                {
                    "run_id": "run-private-6",
                    "project_id": "prj-private",
                    "status": "running",
                    "current_stage": "script",
                    "created_at": iso(15),
                    "updated_at": iso(5),
                },
                {"current_stage": "script"},
            ),
        ],
    )

    # 1. 全量查询（默认 range=15m）健康且包含已授权运行任务，排除无权访问项目
    res = client.get("/api/observability/tasks?range=15m&limit=50", headers=AUTH_OWNER)
    assert res.status_code == 200
    body = res.json()
    assert body["data_status"] == "ok", body
    ids = [item["job_id"] for item in body["items"]]
    assert "run-running-2" in ids, body
    assert "run-review-3" in ids
    assert "run-succeeded-4" in ids
    assert "run-private-6" not in ids
    # 稳定排序：updated_at 降序（run-running-2 最新）
    assert ids[0] == "run-running-2"

    by_id = {item["job_id"]: item for item in body["items"]}
    assert by_id["run-running-2"]["source"] == "agent_runtime"
    assert by_id["run-running-2"]["run_id"] == "run-running-2"
    assert by_id["run-running-2"]["stage"] == "script"
    assert by_id["run-running-2"]["cancellable"] is True
    assert by_id["run-running-2"]["version"] == 3

    # succeeded 统一映射为 completed，不可取消
    assert by_id["run-succeeded-4"]["status"] == "completed"
    assert by_id["run-succeeded-4"]["cancellable"] is False
    assert by_id["run-succeeded-4"]["finished_at"] is not None

    # 失败错误摘要已脱敏（不含敏感路径或 Bearer token）
    failed_err = by_id["run-failed-5"]["error_safe"] or ""
    assert "/Users/demo" not in failed_err
    assert "tok_secret_999" not in failed_err

    # 2. source=agent_runtime + project_id 精确过滤，不触发 god_canvas 作用域降级
    res_scoped = client.get(
        "/api/observability/tasks?source=agent_runtime&project_id=prj-owned&range=15m",
        headers=AUTH_OWNER,
    )
    assert res_scoped.status_code == 200
    scoped_body = res_scoped.json()
    assert scoped_body["data_status"] == "ok", scoped_body
    assert len(scoped_body["items"]) == 5
    assert all(item["source"] == "agent_runtime" for item in scoped_body["items"])

    # 3. 状态过滤：completed 与 succeeded 双向匹配
    res_done = client.get(
        "/api/observability/tasks?source=agent_runtime&status=succeeded&range=15m",
        headers=AUTH_OWNER,
    )
    assert res_done.status_code == 200
    assert [i["job_id"] for i in res_done.json()["items"]] == ["run-succeeded-4"]

    # 4. 非法 source 保持 fail-closed 降级
    res_bad = client.get(
        "/api/observability/tasks?source=core.audit", headers=AUTH_OWNER
    )
    assert res_bad.status_code == 200
    assert res_bad.json()["data_status"] == "degraded"
    assert res_bad.json()["items"] == []


def test_agent_runtime_wal_concurrent_write_and_ro_read(isolated_env):
    """AC1/AC2: WAL 模式下并发写入期间只读 URI 查询仍可稳定读取，不锁库。"""
    client, data_root = isolated_env
    now_iso = datetime.now(UTC).isoformat().replace("+00:00", "Z")
    db_path = _seed_runtime_db(
        data_root,
        [
            (
                "run-wal-base",
                "prj-owned",
                1,
                {
                    "run_id": "run-wal-base",
                    "project_id": "prj-owned",
                    "status": "running",
                    "current_stage": "script",
                    "created_at": now_iso,
                    "updated_at": now_iso,
                },
                {},
            )
        ],
        wal_mode=True,
    )

    writer_ready = threading.Event()
    release_writer = threading.Event()

    def _writer():
        conn = sqlite3.connect(db_path, timeout=10.0)
        try:
            conn.execute("BEGIN IMMEDIATE")
            conn.execute(
                "UPDATE runs SET version = version + 1 WHERE run_id = ?",
                ("run-wal-base",),
            )
            writer_ready.set()
            release_writer.wait(timeout=5.0)
            conn.commit()
        finally:
            conn.close()

    t = threading.Thread(target=_writer, daemon=True)
    t.start()
    assert writer_ready.wait(timeout=3.0)
    try:
        res = client.get(
            "/api/observability/tasks?source=agent_runtime&range=15m",
            headers=AUTH_OWNER,
        )
        assert res.status_code == 200
        body = res.json()
        assert body["data_status"] == "ok", body
        assert any(item["job_id"] == "run-wal-base" for item in body["items"])
    finally:
        release_writer.set()
        t.join(timeout=5.0)


def test_corrupted_runtime_sqlite_reports_honest_degraded(isolated_env):
    """AC2: runtime.sqlite3 真实损坏时诚实返回 degraded 与 SOURCE_UNAVAILABLE:agent_runtime。"""
    client, data_root = isolated_env
    corrupt_db = data_root / "agent" / "runtime.sqlite3"
    corrupt_db.parent.mkdir(parents=True, exist_ok=True)
    corrupt_db.write_bytes(b"NOT_A_VALID_SQLITE_DATABASE_HEADER_QIN_774")

    res = client.get("/api/observability/tasks?range=15m", headers=AUTH_OWNER)
    assert res.status_code == 200
    body = res.json()
    assert body["data_status"] == "degraded"
    assert "agent_runtime" in body["degraded_sources"]
    assert "SOURCE_UNAVAILABLE:agent_runtime" in body["data_gaps"]
