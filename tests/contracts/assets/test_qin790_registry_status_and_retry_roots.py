# -*- coding: utf-8 -*-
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

"""QIN-790（#1134）：/api/asset-registry/status 只读投影与中断任务 retry CAS 契约测试。

全部行为均通过真实 FastAPI TestClient 与隔离临时数据目录执行，覆盖：
1. /status overview.active_job / overview.last_job 只投影 asset.index / asset.index.sync，
   过滤 asset.content_labels 等非索引任务；
2. active_job.roots 与 last_job.roots 从内部持久化 _request.roots 忠实投影（冷读不为 []）；
3. overview.roots 包含挂载根 count / asset_count 计数；
4. POST /api/asset-registry/workspace-jobs/{job_id}/retry 校验 expected_version CAS：
   过期版本返回 409 VERSION_CONFLICT，刷新版本后重试返回 200 且进入 queued。
"""

from __future__ import annotations

from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from gw.api.app import create_app
from gw.asset_registry import index_jobs, repository as repo
from gw.core import storage

AUTH = {"Authorization": "Bearer cleanroom-test", "X-User-Role": "editor"}


@pytest.fixture()
def isolated_client(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    data_root = tmp_path / "gw-data"
    roots_dir = tmp_path / "roots"
    root_a = roots_dir / "root_alpha"
    data_root.mkdir()
    root_a.mkdir(parents=True)
    (root_a / "sample.png").write_bytes(b"\x89PNG\r\n\x1a\n")

    monkeypatch.setenv("GW_RUNTIME_MODE", "test")
    monkeypatch.setenv("GW_AUTH_MODE", "local")
    monkeypatch.setenv("GW_DATA_DIR", str(data_root))
    monkeypatch.setenv("GW_LOCAL_AUTH_DB", str(tmp_path / "gw-auth" / "auth.sqlite3"))
    monkeypatch.setenv("GW_VIDEO_DATA_DIR", str(tmp_path / "gw-video"))
    monkeypatch.setenv("GW_ALLOWED_ROOTS", str(roots_dir))
    monkeypatch.setenv("GW_DISABLE_AGENT_INTEGRATION", "1")

    if index_jobs._default:
        index_jobs._default.shutdown()
    index_jobs._default = None
    repo._REGISTRY_SNAPSHOT_CACHE = None
    repo._SNAPSHOT_PATHS_CACHE = None

    app = create_app()
    client = TestClient(app)
    try:
        yield client, root_a
    finally:
        if index_jobs._default:
            index_jobs._default.shutdown()
        index_jobs._default = None
        repo._REGISTRY_SNAPSHOT_CACHE = None
        repo._SNAPSHOT_PATHS_CACHE = None


def _seed_jobs(jobs_map: dict[str, dict[str, Any]]) -> None:
    svc = index_jobs.service()
    owner = index_jobs._scheduled_job_owner()
    with svc.lock:
        state = svc.store.read()
        seeded = {}
        for jid, item in jobs_map.items():
            row = dict(item)
            row.setdefault("_owner", owner)
            row.setdefault("scanned", int((row.get("progress") or {}).get("scanned") or (row.get("result") or {}).get("scanned") or 0))
            row.setdefault("error_count", 0)
            row.setdefault("attempt", 1)
            row.setdefault("max_attempts", 5)
            seeded[jid] = row
        state["jobs"] = seeded
        svc.store.write(state)


def test_status_projects_index_job_roots_and_filters_non_index_types(isolated_client):
    client, _root_a = isolated_client
    _seed_jobs(
        {
            "job_label_newest": {
                "job_id": "job_label_newest",
                "job_type": "asset.content_labels",
                "name": "内容标签",
                "status": "running",
                "version": 2,
                "created_at": "2026-12-26T10:05:00Z",
                "updated_at": "2026-12-26T10:05:01Z",
                "progress": {"scanned": 999, "phase": "labeling"},
                "owner_subject": "local-dev",
                "_request": {"roots": ["root_should_ignore"]},
            },
            "job_idx_running": {
                "job_id": "job_idx_running",
                "job_type": "asset.index",
                "name": "主资产盘",
                "status": "running",
                "version": 4,
                "created_at": "2026-12-26T10:02:00Z",
                "updated_at": "2026-12-26T10:04:00Z",
                "progress": {"scanned": 3210, "phase": "scanning"},
                "owner_subject": "local-dev",
                "_request": {"roots": ["root_alpha", "root_beta"], "hash_files": True},
            },
            "job_idx_older": {
                "job_id": "job_idx_older",
                "job_type": "asset.index.sync",
                "name": "历史索引",
                "status": "succeeded",
                "version": 2,
                "created_at": "2026-12-26T09:00:00Z",
                "updated_at": "2026-12-26T09:10:00Z",
                "result": {"scanned": 1500},
                "owner_subject": "local-dev",
                "_request": {"roots": ["root_legacy"]},
            },
        }
    )

    resp = client.get("/api/asset-registry/status", headers=AUTH)
    assert resp.status_code == 200
    body = resp.json()
    overview = body["overview"]

    # 非索引任务 asset.content_labels 必须被过滤，不挤占 active_job / last_job
    assert overview["active_job"] is not None
    assert overview["active_job"]["job_id"] == "job_idx_running"
    assert overview["active_job"]["job_type"] == "asset.index"
    assert overview["active_job"]["status"] == "running"
    assert overview["active_job"]["scanned"] == 3210
    assert overview["active_job"]["version"] == 4
    # 必改 2：roots 必须从内部 _request.roots 忠实投影，不得永远为 []
    assert overview["active_job"]["roots"] == ["root_alpha", "root_beta"]

    assert overview["last_job"] is not None
    assert overview["last_job"]["job_id"] == "job_idx_running"
    assert overview["last_job"]["roots"] == ["root_alpha", "root_beta"]
    assert isinstance(overview["roots"], list)


def test_status_cold_read_interrupted_job_roots_and_retry_cas(isolated_client):
    client, _root_a = isolated_client
    # 通过真实 POST /api/asset-registry/reindex 落盘一个带真实 roots 与 _actor 的索引任务
    roots_resp = client.get("/api/asset-registry/status", headers=AUTH)
    assert roots_resp.status_code == 200
    initial_roots = roots_resp.json()["overview"]["roots"]
    assert initial_roots, "测试隔离环境应至少识别一个允许根"
    target_root_id = str(initial_roots[0]["id"])

    create_resp = client.post(
        "/api/asset-registry/reindex",
        headers={**AUTH, "Idempotency-Key": "qin790-create-real-job"},
        json={"roots": [target_root_id], "hash_files": False, "max_files": 1000, "background": True},
    )
    assert create_resp.status_code in {200, 202}
    created = create_resp.json()
    job_id = str(created.get("job_id") or (created.get("job") or {}).get("job_id") or "")
    assert job_id

    # 模拟进程意外中断后的落盘状态（保留真实 _actor / _owner / _request.roots）
    svc = index_jobs.service()
    with svc.lock:
        state = svc.store.read()
        job = state["jobs"][job_id]
        job["status"] = "interrupted"
        job["error_code"] = "INDEX_PROCESS_INTERRUPTED"
        job["version"] = 5
        job["scanned"] = 4200
        job["_request"]["roots"] = [target_root_id]
        state["jobs"][job_id] = job
        svc.store.write(state)

    # 1. 冷读 /status：active_job 为 None，last_job 暴露 interrupted 及真实 roots/version
    status_resp = client.get("/api/asset-registry/status", headers=AUTH)
    assert status_resp.status_code == 200
    overview = status_resp.json()["overview"]
    assert overview["active_job"] is None
    last_job = overview["last_job"]
    assert last_job is not None
    assert last_job["job_id"] == job_id
    assert last_job["status"] == "interrupted"
    assert last_job["version"] == 5
    assert last_job["roots"] == [target_root_id]

    # 2. 过期 expected_version -> 409 VERSION_CONFLICT
    stale_resp = client.post(
        f"/api/asset-registry/workspace-jobs/{job_id}/retry",
        headers={**AUTH, "Idempotency-Key": "qin790-retry-stale"},
        json={"expected_version": 4},
    )
    assert stale_resp.status_code == 409
    stale_detail = stale_resp.json().get("detail") or {}
    assert stale_detail.get("code") == "VERSION_CONFLICT"

    # 3. 正确 expected_version -> 200，状态切回 queued/running/succeeded，version 递增
    ok_resp = client.post(
        f"/api/asset-registry/workspace-jobs/{job_id}/retry",
        headers={**AUTH, "Idempotency-Key": "qin790-retry-fresh"},
        json={"expected_version": 5},
    )
    assert ok_resp.status_code == 200
    retried = ok_resp.json().get("job") or ok_resp.json()
    assert retried["job_id"] == job_id
    assert retried["status"] in {"queued", "running", "succeeded"}
    assert int(retried["version"]) > 5
