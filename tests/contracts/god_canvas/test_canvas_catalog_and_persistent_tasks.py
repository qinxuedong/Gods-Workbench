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

"""QIN-767 (#1083)：智能画布 15 节点目录、SQLite 持久任务表与真实执行器契约测试。"""

from __future__ import annotations

import threading
import time
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from gw.api import routes_god_canvas
from gw.api.app import app
from gw.asset_registry import repository as asset_repo
from gw.core.auth import require_authenticated
from gw.core.storage import data_root, resolve_project_media_path
from gw.episode_pipeline import repository as ep_repo
from gw.god_canvas.executor import CanvasNodeAdapters, NodeExecutionError
from gw.god_canvas.models import (
    CanvasConnection,
    CanvasCreateRequest,
    CanvasNode,
    CanvasTopologyUpdateRequest,
    PortDataType,
)
from gw.god_canvas.service import GodCanvasService
from gw.projects_hub import service as projects
from gw.projects_hub.models import ProjectCreateRequest

AUTH_HEADERS = {"Authorization": "Bearer cleanroom-test", "X-User-Role": "editor"}
PNG_BYTES = b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x00\x00\x01\x00\x00\x00\x01"
EXPECTED_15_KINDS = {
    "text_prompt",
    "image_asset",
    "video_asset",
    "audio_asset",
    "llm_generate",
    "shot_frame",
    "camera_radar",
    "image_generate",
    "video_i2v",
    "audio_tts",
    "workflow_tool",
    "gate",
    "contact_sheet",
    "scene_swimlane",
    "project_export",
}


def _make_stub_adapters(
    *,
    delay_sec: float = 0.0,
    fail_on_kind: str | None = None,
    fail_write: bool = False,
    calls: list[str] | None = None,
    writeback_log: list[dict[str, Any]] | None = None,
) -> CanvasNodeAdapters:
    log = calls if calls is not None else []
    wb_log = writeback_log if writeback_log is not None else []

    def _sleep_if_needed() -> None:
        if delay_sec > 0:
            time.sleep(delay_sec)

    def llm_complete(payload: dict[str, Any]) -> dict[str, Any]:
        log.append("llm_generate")
        _sleep_if_needed()
        if fail_on_kind == "llm_generate":
            raise NodeExecutionError("LLM_UPSTREAM_FAILED", "模拟大模型节点失败")
        return {"content": "扩写后的分镜提示词", "model": "stub-llm"}

    def image_generate(payload: dict[str, Any]) -> dict[str, Any]:
        log.append("image_generate")
        _sleep_if_needed()
        if fail_on_kind == "image_generate":
            raise NodeExecutionError("IMAGE_UPSTREAM_FAILED", "模拟生图节点失败")
        return {"content_bytes": b"\x89PNG\r\n\x1a\nSTUB_IMAGE", "provider": "stub-jimeng"}

    def video_i2v(payload: dict[str, Any]) -> dict[str, Any]:
        log.append("video_i2v")
        _sleep_if_needed()
        if fail_on_kind == "video_i2v":
            raise NodeExecutionError("VIDEO_UPSTREAM_FAILED", "模拟图生视频失败")
        return {"content_bytes": b"FTYPMP4_STUB_VIDEO", "provider": "stub-jimeng"}

    def audio_tts(payload: dict[str, Any]) -> dict[str, Any]:
        log.append("audio_tts")
        _sleep_if_needed()
        return {"content_bytes": b"RIFF_STUB_WAV", "provider": "stub-tts"}

    def workflow_tool(payload: dict[str, Any]) -> dict[str, Any]:
        log.append("workflow_tool")
        _sleep_if_needed()
        return {"content_bytes": b"WF_STUB_OUTPUT", "workflow_id": payload.get("workflow_id")}

    adapters = CanvasNodeAdapters(
        llm_complete=llm_complete,
        image_generate=image_generate,
        video_i2v=video_i2v,
        audio_tts=audio_tts,
        workflow_tool=workflow_tool,
    )
    if fail_write:
        def broken_write(**kwargs):
            raise NodeExecutionError("ARTIFACT_WRITE_FAILED", "模拟磁盘写盘失败")

        adapters.write_artifact = broken_write

    if writeback_log is not None:
        orig_wb = adapters.episode_writeback

        def tracked_wb(**kwargs):
            res = orig_wb(**kwargs)
            wb_log.append({"kwargs": kwargs, "result": res})
            return res

        adapters.episode_writeback = tracked_wb
    return adapters


@pytest.fixture
def env(monkeypatch, tmp_path):
    """隔离 data_root、ProjectsRoot、ProjectsService 与持久化 GodCanvasService。"""
    data_dir = tmp_path / "data"
    projects_root = tmp_path / "projects_root"
    data_dir.mkdir(parents=True, exist_ok=True)
    projects_root.mkdir(parents=True, exist_ok=True)
    monkeypatch.setenv("GW_DATA_DIR", str(data_dir))
    monkeypatch.setenv("GW_PROJECTS_ROOT", str(projects_root))

    proj_svc = projects.ProjectsService(seed_golden_fixture=False, persistent=True)
    monkeypatch.setattr(projects, "default_projects_service", proj_svc)

    ctx = require_authenticated("Bearer cleanroom-test", "editor")
    owner_key = projects.owner_key_for_context(ctx)
    created_proj = proj_svc.create_project(
        ProjectCreateRequest(name="QIN767测试项目", project_type="other"),
        owner_key=owner_key,
    )

    calls: list[str] = []
    wb_log: list[dict[str, Any]] = []
    adapters = _make_stub_adapters(calls=calls, writeback_log=wb_log)
    canvas_svc = GodCanvasService(
        seed_golden_fixture=False, persistent=True, adapters=adapters
    )
    monkeypatch.setattr(routes_god_canvas, "default_god_canvas_service", canvas_svc)

    with TestClient(app) as client:
        yield {
            "client": client,
            "canvas_svc": canvas_svc,
            "proj_svc": proj_svc,
            "project_id": created_proj.project_id,
            "owner_key": owner_key,
            "calls": calls,
            "wb_log": wb_log,
            "tmp_path": tmp_path,
        }


def _create_canvas_with_graph(
    canvas_svc: GodCanvasService,
    project_id: str,
    owner_key: str,
    nodes: list[CanvasNode],
    connections: list[CanvasConnection],
) -> tuple[str, int]:
    created = canvas_svc.create_canvas(
        CanvasCreateRequest(project_id=project_id, title="测试执行画布"),
        owner_key=owner_key,
    )
    updated = canvas_svc.update_topology(
        created.canvas_id,
        CanvasTopologyUpdateRequest(
            expected_version=created.version,
            nodes=nodes,
            connections=connections,
        ),
    )
    return created.canvas_id, updated.version


def test_ac1_node_catalog_endpoint_returns_5_categories_and_15_nodes(env):
    """AC1：GET /api/canvases/node-catalog 返回 5 大类精确 15 节点及端口/Schema，且不被 {canvas_id} 吞并。"""
    client = env["client"]
    resp = client.get("/api/canvases/node-catalog", headers=AUTH_HEADERS)
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["total"] == 15
    assert len(body["categories"]) == 5
    kinds = {item["kind"] for item in body["nodes"]}
    assert kinds == EXPECTED_15_KINDS
    valid_port_types = {pt.value for pt in PortDataType}
    for item in body["nodes"]:
        assert item["label_zh"]
        assert item["icon_key"]
        assert isinstance(item["params_schema"], dict)
        assert isinstance(item["default_params"], dict)
        for port in [*item["inputs"], *item["outputs"]]:
            assert port["data_type"] in valid_port_types
    # Gate 节点使用 CONDITION 端口类型
    gate_spec = next(item for item in body["nodes"] if item["kind"] == "gate")
    assert all(p["data_type"] == "CONDITION" for p in gate_spec["outputs"])


def test_ac2_ac3_cascade_execution_sqlite_cold_read_bucket_and_episode_writeback(env):
    """AC2/AC3：CASCADE 真实执行、SQLite 持久冷读、Wave A 分桶落盘、统一资产台账登记与剧集 S3~S5 回写。"""
    client = env["client"]
    canvas_svc: GodCanvasService = env["canvas_svc"]
    project_id = env["project_id"]
    owner_key = env["owner_key"]

    pipeline = ep_repo.create_pipeline(
        {"project_id": project_id, "title": "第01集流水线", "episode_number": 1}
    )
    pipeline_id = pipeline["pipeline_id"]
    video_stage_id = next(
        st["stage_id"]
        for st in pipeline["stages"]
        if (st.get("stage") or st.get("stage_key") or st.get("key")) == "video"
    )

    cid, ver = _create_canvas_with_graph(
        canvas_svc,
        project_id,
        owner_key,
        nodes=[
            CanvasNode(
                entity_id="n1",
                kind="text_prompt",
                params={"text": "雨夜赛博街景特写"},
            ),
            CanvasNode(entity_id="n2", kind="llm_generate"),
            CanvasNode(entity_id="n3", kind="image_generate"),
            CanvasNode(entity_id="n4", kind="video_i2v"),
            CanvasNode(entity_id="n5", kind="project_export", params={"export_name": "ep01_cut"}),
        ],
        connections=[
            CanvasConnection(connection_id="c1", from_node="n1", to_node="n2"),
            CanvasConnection(connection_id="c2", from_node="n2", to_node="n3"),
            CanvasConnection(connection_id="c3", from_node="n3", to_node="n4"),
            CanvasConnection(connection_id="c4", from_node="n4", to_node="n5"),
        ],
    )

    # CAS 过期版本必须返回 409 CANVAS_VERSION_CONFLICT
    stale = client.post(
        f"/api/canvases/{cid}/tasks",
        headers=AUTH_HEADERS,
        json={"expected_version": ver + 9, "entry_nodes": ["n1"], "run_mode": "cascade"},
    )
    assert stale.status_code == 409
    assert stale.json()["detail"]["code"] == "CANVAS_VERSION_CONFLICT"

    # 正常提交返回 202 + job_id + poll_hint
    accepted = client.post(
        f"/api/canvases/{cid}/tasks",
        headers=AUTH_HEADERS,
        json={
            "expected_version": ver,
            "entry_nodes": ["n1"],
            "run_mode": "cascade",
            "inputs": {
                "episode_code": "EP01",
                "pipeline_id": pipeline_id,
                "stage_id": video_stage_id,
            },
        },
    )
    assert accepted.status_code == 202, accepted.text
    job_id = accepted.json()["job_id"]
    assert accepted.json()["state"] == "accepted"
    assert accepted.json()["poll_hint"] == f"/api/jobs/{job_id}"

    assert canvas_svc.wait_for_job(job_id, timeout=5.0)
    detail_resp = client.get(f"/api/jobs/{job_id}", headers=AUTH_HEADERS)
    assert detail_resp.status_code == 200, detail_resp.text
    detail = detail_resp.json()
    assert detail["state"] == "completed"
    assert detail["poll_hint"] is None
    assert detail.get("prototype") is not True
    assert detail["durability"] == "sqlite"
    assert detail["execution_enabled"] is True
    assert env["calls"] == ["llm_generate", "image_generate", "video_i2v"]
    assert len(detail["output_asset_ids"]) == 3

    # 验证 Wave A 分桶物理落盘与统一资产台账可查（写后刷新）
    for node_id, expected_bucket in (
        ("n3", "02_references"),
        ("n4", "04_clips"),
        ("n5", "05_exports"),
    ):
        node_out = detail["node_states"][node_id]["output"]
        display_path = node_out["display_path"]
        assert f"/{expected_bucket}/" in display_path
        resolved = resolve_project_media_path(
            display_path, must_exist=True, expected_project_id=project_id
        )
        assert resolved.is_file()
        asset_id = node_out["asset_id"]
        listed = asset_repo.list_assets(
            limit=50, offset=0, query="", kind="", archived=False, project_id=project_id
        )
        assert any(a["asset_id"] == asset_id for a in listed["items"])

    # 验证剧集阶段回写成功
    updated_pipe = ep_repo.get_pipeline(pipeline_id)["pipeline"]
    v_stage = next(st for st in updated_pipe["stages"] if st["stage_id"] == video_stage_id)
    assert v_stage["status"] == "completed"
    assert v_stage["result"]["source_job_id"] == job_id
    assert len(v_stage["result"]["output_asset_ids"]) == 3

    # 验证 SQLite 文件落在测试态 data_root() 且新建服务实例冷读一致
    assert (data_root() / "canvas_tasks.sqlite3").is_file()
    fresh_svc = GodCanvasService(seed_golden_fixture=False, persistent=True)
    cold_job = fresh_svc.get_job(job_id)
    assert cold_job.state == "completed"
    assert cold_job.poll_hint is None
    assert cold_job.output_asset_ids == detail["output_asset_ids"]
    assert set(cold_job.node_states.keys()) == {"n1", "n2", "n3", "n4", "n5"}


def test_gate_pause_waiting_review_and_resume_branch_pruning(env):
    """AC3：CASCADE 遇到 gate 暂停进入 waiting_review，人工提交决策后仅执行命中分支，未命中分支 skipped。"""
    client = env["client"]
    canvas_svc: GodCanvasService = env["canvas_svc"]
    cid, ver = _create_canvas_with_graph(
        canvas_svc,
        env["project_id"],
        env["owner_key"],
        nodes=[
            CanvasNode(entity_id="n1", kind="text_prompt", params={"text": "分支测试"}),
            CanvasNode(
                entity_id="g1",
                kind="gate",
                condition={"decision_type": "boolean"},
            ),
            CanvasNode(entity_id="n_true", kind="image_generate"),
            CanvasNode(entity_id="n_false", kind="video_i2v"),
        ],
        connections=[
            CanvasConnection(connection_id="c1", from_node="n1", to_node="g1"),
            CanvasConnection(
                connection_id="c_t", from_node="g1", to_node="n_true", from_port="true"
            ),
            CanvasConnection(
                connection_id="c_f", from_node="g1", to_node="n_false", from_port="false"
            ),
        ],
    )

    resp = client.post(
        f"/api/canvases/{cid}/tasks",
        headers=AUTH_HEADERS,
        json={"expected_version": ver, "entry_nodes": ["n1"], "run_mode": "cascade"},
    )
    assert resp.status_code == 202
    job_id = resp.json()["job_id"]
    assert canvas_svc.wait_for_job(job_id, timeout=5.0)

    paused = client.get(f"/api/jobs/{job_id}", headers=AUTH_HEADERS).json()
    assert paused["state"] == "waiting_review"
    assert paused["poll_hint"] == f"/api/jobs/{job_id}"
    assert paused["node_states"]["g1"]["state"] == "waiting_review"
    assert env["calls"] == []

    # 非画布前缀不得被 resume/cancel 劫持
    assert (
        client.post(
            "/api/jobs/job_agent_999/resume",
            headers=AUTH_HEADERS,
            json={"decision": {"decision_type": "boolean", "result": {"value": True}}},
        ).status_code
        == 404
    )
    assert (
        client.post("/api/jobs/wf-999/cancel", headers=AUTH_HEADERS).status_code == 404
    )

    # 提交人工审批决策：放行 true 分支
    resumed = client.post(
        f"/api/jobs/{job_id}/resume",
        headers=AUTH_HEADERS,
        json={"decision": {"decision_type": "boolean", "result": {"value": True}}},
    )
    assert resumed.status_code == 200, resumed.text
    assert canvas_svc.wait_for_job(job_id, timeout=5.0)

    final = client.get(f"/api/jobs/{job_id}", headers=AUTH_HEADERS).json()
    assert final["state"] == "completed"
    assert final["poll_hint"] is None
    assert final["node_states"]["g1"]["state"] == "completed"
    assert final["node_states"]["n_true"]["state"] == "completed"
    assert final["node_states"]["n_false"]["state"] == "skipped"
    assert env["calls"] == ["image_generate"]


def test_upstream_failure_blocks_downstream_and_supports_retry_from_failed_node(env, monkeypatch):
    """风险项-异步失败：上游失败标记准确错误码并阻断下游误执行，支持从失败节点重跑。"""
    client = env["client"]
    calls: list[str] = []
    failing_svc = GodCanvasService(
        seed_golden_fixture=False,
        persistent=True,
        adapters=_make_stub_adapters(fail_on_kind="image_generate", calls=calls),
    )
    monkeypatch.setattr(routes_god_canvas, "default_god_canvas_service", failing_svc)

    cid, ver = _create_canvas_with_graph(
        failing_svc,
        env["project_id"],
        env["owner_key"],
        nodes=[
            CanvasNode(entity_id="n1", kind="text_prompt", params={"text": "重跑测试"}),
            CanvasNode(entity_id="n2", kind="image_generate"),
            CanvasNode(entity_id="n3", kind="video_i2v"),
        ],
        connections=[
            CanvasConnection(connection_id="c1", from_node="n1", to_node="n2"),
            CanvasConnection(connection_id="c2", from_node="n2", to_node="n3"),
        ],
    )

    r1 = client.post(
        f"/api/canvases/{cid}/tasks",
        headers=AUTH_HEADERS,
        json={"expected_version": ver, "entry_nodes": ["n1"], "run_mode": "cascade"},
    )
    assert r1.status_code == 202
    jid1 = r1.json()["job_id"]
    assert failing_svc.wait_for_job(jid1, timeout=5.0)
    d1 = client.get(f"/api/jobs/{jid1}", headers=AUTH_HEADERS).json()
    assert d1["state"] == "failed"
    assert d1["error_code"] == "IMAGE_UPSTREAM_FAILED"
    assert d1["poll_hint"] is None
    assert d1["node_states"]["n2"]["state"] == "failed"
    assert d1["node_states"]["n3"]["state"] == "skipped"
    assert calls == ["image_generate"]

    # 修复适配器后从失败节点 n2 重跑
    failing_svc._executor.adapters = _make_stub_adapters(calls=calls)
    r2 = client.post(
        f"/api/canvases/{cid}/tasks",
        headers=AUTH_HEADERS,
        json={"expected_version": ver, "entry_nodes": ["n2"], "run_mode": "cascade"},
    )
    assert r2.status_code == 202
    jid2 = r2.json()["job_id"]
    assert failing_svc.wait_for_job(jid2, timeout=5.0)
    d2 = client.get(f"/api/jobs/{jid2}", headers=AUTH_HEADERS).json()
    assert d2["state"] == "completed"
    assert d2["node_states"]["n2"]["state"] == "completed"
    assert d2["node_states"]["n3"]["state"] == "completed"


def test_slow_execution_cancel_and_concurrent_jobs_isolation(env, monkeypatch):
    """风险项-慢(300ms)/取消/并发：提交立即返回 202，取消阻断下游并清空 poll_hint，并发 job 隔离。"""
    client = env["client"]
    calls: list[str] = []
    slow_svc = GodCanvasService(
        seed_golden_fixture=False,
        persistent=True,
        adapters=_make_stub_adapters(delay_sec=0.3, calls=calls),
    )
    monkeypatch.setattr(routes_god_canvas, "default_god_canvas_service", slow_svc)

    cid, ver = _create_canvas_with_graph(
        slow_svc,
        env["project_id"],
        env["owner_key"],
        nodes=[
            CanvasNode(entity_id="n1", kind="image_generate"),
            CanvasNode(entity_id="n2", kind="video_i2v"),
        ],
        connections=[CanvasConnection(connection_id="c1", from_node="n1", to_node="n2")],
    )

    t0 = time.perf_counter()
    r = client.post(
        f"/api/canvases/{cid}/tasks",
        headers=AUTH_HEADERS,
        json={"expected_version": ver, "entry_nodes": ["n1"], "run_mode": "cascade"},
    )
    elapsed_ms = (time.perf_counter() - t0) * 1000.0
    assert r.status_code == 202
    assert elapsed_ms < 250.0  # 立即异步受理，不阻塞等待 300ms 节点执行
    jid = r.json()["job_id"]

    # 在 n1 运行期间取消，确保 n2 不被调度且 poll_hint 清空
    time.sleep(0.05)
    c_resp = client.post(f"/api/jobs/{jid}/cancel", headers=AUTH_HEADERS)
    assert c_resp.status_code == 200
    assert c_resp.json()["state"] == "cancelled"
    assert c_resp.json()["poll_hint"] is None
    assert slow_svc.wait_for_job(jid, timeout=5.0)
    assert "video_i2v" not in calls

    # 并发触发两个任务按 job_id 隔离追踪
    fast_svc = GodCanvasService(
        seed_golden_fixture=False,
        persistent=True,
        adapters=_make_stub_adapters(delay_sec=0.05),
    )
    monkeypatch.setattr(routes_god_canvas, "default_god_canvas_service", fast_svc)
    jids: list[str] = []

    def _submit():
        res = client.post(
            f"/api/canvases/{cid}/tasks",
            headers=AUTH_HEADERS,
            json={"expected_version": ver, "entry_nodes": ["n1"], "run_mode": "single"},
        )
        assert res.status_code == 202
        jids.append(res.json()["job_id"])

    threads = [threading.Thread(target=_submit) for _ in range(2)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    assert len(set(jids)) == 2
    for item_jid in jids:
        assert fast_svc.wait_for_job(item_jid, timeout=5.0)
        assert fast_svc.get_job(item_jid).state == "completed"


def test_disk_write_failure_writes_no_fake_asset_and_restart_recovery(env, monkeypatch):
    """风险项-持久化失败点与恢复：写盘失败不写入假资产引用；重启将残留 running 收敛为中断终态。"""
    client = env["client"]
    broken_svc = GodCanvasService(
        seed_golden_fixture=False,
        persistent=True,
        adapters=_make_stub_adapters(fail_write=True),
    )
    monkeypatch.setattr(routes_god_canvas, "default_god_canvas_service", broken_svc)

    cid, ver = _create_canvas_with_graph(
        broken_svc,
        env["project_id"],
        env["owner_key"],
        nodes=[CanvasNode(entity_id="n1", kind="image_generate")],
        connections=[],
    )

    before_assets = len(
        asset_repo.list_assets(
            limit=50, offset=0, query="", kind="", archived=False, project_id=env["project_id"]
        )["items"]
    )
    r = client.post(
        f"/api/canvases/{cid}/tasks",
        headers=AUTH_HEADERS,
        json={"expected_version": ver, "entry_nodes": ["n1"], "run_mode": "single"},
    )
    assert r.status_code == 202
    jid = r.json()["job_id"]
    assert broken_svc.wait_for_job(jid, timeout=5.0)
    detail = broken_svc.get_job(jid)
    assert detail.state == "failed"
    assert detail.error_code == "ARTIFACT_WRITE_FAILED"
    assert detail.output_asset_ids == []
    after_assets = len(
        asset_repo.list_assets(
            limit=50, offset=0, query="", kind="", archived=False, project_id=env["project_id"]
        )["items"]
    )
    assert after_assets == before_assets

    # 模拟进程重启恢复：构造一个残留 running 任务后用新实例调用 recover_interrupted_jobs
    from gw.god_canvas.tasks import SmartCanvasTaskRequest

    stuck = broken_svc.submit_smart_task(
        cid,
        SmartCanvasTaskRequest(expected_version=ver, entry_nodes=["n1"]),
        authorization="Bearer cleanroom-test",
        auto_execute=False,
    )
    broken_svc.update_job_state(stuck.job_id, "running")
    restarted = GodCanvasService(seed_golden_fixture=False, persistent=True)
    recovered = restarted.recover_interrupted_jobs()
    assert stuck.job_id in recovered
    rec_job = restarted.get_job(stuck.job_id)
    assert rec_job.state == "failed"
    assert rec_job.error == "CANVAS_TASK_INTERRUPTED"
    assert rec_job.poll_hint is None
    assert rec_job.interrupted_at
    assert restarted.recover_interrupted_jobs() == []


def test_m1_n1_default_adapters_real_backend_contracts_and_no_fake_media_asset(
    env, monkeypatch
):
    """M1/N1：验证默认生产适配器与仓库真实后端签名对齐、即梦轮询下载真实产物、绝不把回执写成假媒体资产。"""
    from gw.core import cli_runtime
    from gw.episode_pipeline import service as ep_service
    from gw.god_canvas import executor as canvas_executor
    from gw.god_workflow import comfy_executor
    from gw.settings import chat as chat_runtime

    # 1. llm_generate 默认适配器：调用 gw.settings.chat.complete（而非不存在的 gw.ai）
    captured_chat: dict[str, object] = {}

    def fake_chat_complete(payload, *, agent=False):
        captured_chat["payload"] = dict(payload)
        captured_chat["agent"] = agent
        return {"reply": "第一幕：雨夜霓虹", "model": "mock-chat"}

    monkeypatch.setattr(chat_runtime, "complete", fake_chat_complete)
    llm_res = canvas_executor._default_llm_complete(
        {
            "messages": [
                {"role": "system", "content": "你是编剧"},
                {"role": "user", "content": "写一段开场"},
            ],
            "max_tokens": 512,
            "model": "gpt-test",
        }
    )
    assert llm_res["reply"] == "第一幕：雨夜霓虹"
    assert captured_chat["agent"] is False
    assert captured_chat["payload"]["message"] == "写一段开场"
    assert captured_chat["payload"]["system_prompt"] == "你是编剧"
    assert captured_chat["payload"]["max_output_tokens"] == 512
    assert captured_chat["payload"]["model"] == "gpt-test"

    # 2. image_generate + video_i2v 默认适配器：提交 + jimeng_query_result 轮询下载真实二进制
    img_submit_calls: list[dict[str, object]] = []
    vid_submit_calls: list[dict[str, object]] = []
    query_calls: list[dict[str, object]] = []

    def fake_submit_image(**kwargs):
        img_submit_calls.append(dict(kwargs))
        return {"submit_id": "sub_img_01", "status": "queued", "urls": []}

    def fake_submit_video(**kwargs):
        vid_submit_calls.append(dict(kwargs))
        return {"submit_id": "sub_vid_01", "status": "queued"}

    def fake_query_result(submit_id, *, download_dir=None, endpoint="/api/jimeng/tasks"):
        query_calls.append({"submit_id": submit_id, "endpoint": endpoint})
        assert download_dir is not None
        if submit_id == "sub_img_01":
            out = download_dir / "frame_01.png"
            out.write_bytes(PNG_BYTES)
            return {
                "submit_id": submit_id,
                "status": "completed",
                "files": [str(out)],
                "urls": ["https://example.invalid/frame_01.png"],
            }
        if submit_id == "sub_vid_01":
            out = download_dir / "clip_01.mp4"
            out.write_bytes(b"\x00\x00\x00\x18ftypmp42")
            return {
                "submit_id": submit_id,
                "status": "completed",
                "files": [str(out)],
                "urls": ["https://example.invalid/clip_01.mp4"],
            }
        # 模拟无下载文件的异常回执
        return {"submit_id": submit_id, "status": "completed", "files": [], "urls": []}

    monkeypatch.setattr(cli_runtime, "jimeng_submit_image", fake_submit_image)
    monkeypatch.setattr(cli_runtime, "jimeng_submit_video", fake_submit_video)
    monkeypatch.setattr(cli_runtime, "jimeng_query_result", fake_query_result)

    # 通过真实默认执行器（不注入 stub）跑 image_generate -> video_i2v
    default_svc = GodCanvasService(seed_golden_fixture=False, persistent=True)
    monkeypatch.setattr(routes_god_canvas, "default_god_canvas_service", default_svc)

    cid, ver = _create_canvas_with_graph(
        default_svc,
        env["project_id"],
        env["owner_key"],
        nodes=[
            CanvasNode(
                entity_id="n_img",
                kind="image_generate",
                params={"prompt": "赛博雨夜", "aspect_ratio": "16:9"},
            ),
            CanvasNode(
                entity_id="n_vid",
                kind="video_i2v",
                params={"prompt": "推镜头", "duration_sec": 6, "aspect_ratio": "16:9"},
            ),
        ],
        connections=[CanvasConnection(connection_id="c1", from_node="n_img", to_node="n_vid")],
    )
    r = env["client"].post(
        f"/api/canvases/{cid}/tasks",
        headers=AUTH_HEADERS,
        json={
            "expected_version": ver,
            "entry_nodes": ["n_img"],
            "run_mode": "cascade",
            "inputs": {"episode_code": "EP02"},
        },
    )
    assert r.status_code == 202
    jid = r.json()["job_id"]
    assert default_svc.wait_for_job(jid, timeout=5.0)
    detail = default_svc.get_job(jid)
    assert detail.state == "completed"
    assert len(img_submit_calls) == 1
    assert len(vid_submit_calls) == 1
    # video_i2v 必须按真实关键字签名传 duration、image_path（解析自上游 n_img 资产）与 video_resolution
    assert vid_submit_calls[0]["duration"] == 6.0
    assert vid_submit_calls[0]["video_resolution"] == "720p"
    assert "images" not in vid_submit_calls[0]
    assert isinstance(vid_submit_calls[0]["image_path"], str)
    assert vid_submit_calls[0]["image_path"].endswith(".png")

    # 若即梦任务完成但未下载到文件，必须失败且绝不落盘登记假 .png 资产
    monkeypatch.setattr(
        cli_runtime,
        "jimeng_submit_image",
        lambda **kw: {"submit_id": "sub_empty", "status": "queued"},
    )
    before_count = len(
        asset_repo.list_assets(
            limit=100, offset=0, query="", kind="", archived=False, project_id=env["project_id"]
        )["items"]
    )
    r_fail = env["client"].post(
        f"/api/canvases/{cid}/tasks",
        headers=AUTH_HEADERS,
        json={"expected_version": ver, "entry_nodes": ["n_img"], "run_mode": "single"},
    )
    assert r_fail.status_code == 202
    jid_fail = r_fail.json()["job_id"]
    assert default_svc.wait_for_job(jid_fail, timeout=5.0)
    fail_detail = default_svc.get_job(jid_fail)
    assert fail_detail.state == "failed"
    assert fail_detail.error_code == "JIMENG_NO_ARTIFACT_DOWNLOADED"
    assert fail_detail.output_asset_ids == []
    after_count = len(
        asset_repo.list_assets(
            limit=100, offset=0, query="", kind="", archived=False, project_id=env["project_id"]
        )["items"]
    )
    assert after_count == before_count

    # 3. audio_tts 默认适配器：按 keyword-only 签名调用 ep_service.generate_animatic
    animatic_calls: list[dict[str, object]] = []

    def fake_generate_animatic(**kwargs):
        animatic_calls.append(dict(kwargs))
        return {"pipeline_id": kwargs["pipeline_id"], "timeline_manifest": {"clips": []}}

    monkeypatch.setattr(ep_service, "generate_animatic", fake_generate_animatic)
    tts_res = canvas_executor._default_audio_tts(
        {
            "project_id": env["project_id"],
            "job_inputs": {
                "pipeline_id": "ep_001",
                "shots": [{"shot_id": "S1", "asset_id": "ast_1", "fallback_duration": 3.0}],
            },
            "audio_fallback_policy": "degrade_silent",
        }
    )
    assert len(animatic_calls) == 1
    assert animatic_calls[0]["project_id"] == env["project_id"]
    assert animatic_calls[0]["pipeline_id"] == "ep_001"
    assert tts_res["filename"].endswith(".json")
    assert tts_res["media_kind"] == "document"

    # 4. workflow_tool 默认桥接：正确 await 异步 comfy_executor.submit
    comfy_calls: list[dict[str, object]] = []

    def fake_require_endpoint():
        return "http://127.0.0.1:8188"

    async def fake_comfy_submit(prompt, *, client_id=None):
        comfy_calls.append({"prompt": dict(prompt), "client_id": client_id})
        return {"prompt_id": "comfy_p_01", "number": 1, "node_errors": {}}

    monkeypatch.setattr(comfy_executor, "require_endpoint", fake_require_endpoint)
    monkeypatch.setattr(comfy_executor, "submit", fake_comfy_submit)
    wf_res = canvas_executor._default_workflow_tool(
        {
            "workflow_id": "wf_01",
            "platform": "comfyui",
            "prompt_graph": {"1": {"class_type": "KSampler"}},
        }
    )
    assert wf_res["prompt_id"] == "comfy_p_01"
    assert wf_res["workflow_id"] == "wf_01"
    assert len(comfy_calls) == 1


def test_m2_cancel_inflight_node_converges_and_leaves_no_orphan_assets(env, monkeypatch):
    """M2：运行中任务被取消后，在途节点收敛为 cancelled、无 running 残留、资产台账无孤儿。"""
    import sqlite3
    import threading

    started_evt = threading.Event()
    release_evt = threading.Event()

    def slow_image_generate(_payload):
        started_evt.set()
        release_evt.wait(timeout=3.0)
        return {"content_bytes": PNG_BYTES, "filename": "should_not_persist.png"}

    adapters = _make_stub_adapters()
    adapters.image_generate = slow_image_generate
    svc = GodCanvasService(seed_golden_fixture=False, persistent=True, adapters=adapters)
    monkeypatch.setattr(routes_god_canvas, "default_god_canvas_service", svc)

    cid, ver = _create_canvas_with_graph(
        svc,
        env["project_id"],
        env["owner_key"],
        nodes=[
            CanvasNode(entity_id="n1", kind="image_generate", params={"prompt": "慢图"}),
            CanvasNode(entity_id="n2", kind="video_i2v", params={"prompt": "下游视频"}),
        ],
        connections=[CanvasConnection(connection_id="c1", from_node="n1", to_node="n2")],
    )
    before_assets = len(
        asset_repo.list_assets(
            limit=100, offset=0, query="", kind="", archived=False, project_id=env["project_id"]
        )["items"]
    )
    r = env["client"].post(
        f"/api/canvases/{cid}/tasks",
        headers=AUTH_HEADERS,
        json={"expected_version": ver, "entry_nodes": ["n1"], "run_mode": "cascade"},
    )
    assert r.status_code == 202
    jid = r.json()["job_id"]
    assert started_evt.wait(timeout=3.0)

    r_cancel = env["client"].post(f"/api/jobs/{jid}/cancel", headers=AUTH_HEADERS)
    assert r_cancel.status_code == 200
    assert r_cancel.json()["state"] == "cancelled"
    assert r_cancel.json()["poll_hint"] is None
    # 取消接口返回当下即不应存在 running 节点
    assert all(
        st["state"] != "running" for st in r_cancel.json()["node_states"].values()
    )

    release_evt.set()
    assert svc.wait_for_job(jid, timeout=5.0)

    final_job = svc.get_job(jid)
    assert final_job.state == "cancelled"
    assert final_job.poll_hint is None
    assert final_job.output_asset_ids == []
    assert final_job.node_states["n1"]["state"] == "cancelled"
    assert final_job.node_states["n1"]["finished_at"] is not None
    assert final_job.node_states["n2"]["state"] == "cancelled"
    assert all(st["state"] != "running" for st in final_job.node_states.values())

    after_assets = len(
        asset_repo.list_assets(
            limit=100, offset=0, query="", kind="", archived=False, project_id=env["project_id"]
        )["items"]
    )
    assert after_assets == before_assets

    # 兜底恢复验证：模拟数据库中终态 cancelled 任务残留 running 节点，recover_interrupted 必须收敛
    db_path = data_root() / "canvas_tasks.sqlite3"
    with sqlite3.connect(db_path) as conn:
        conn.execute(
            "UPDATE canvas_job_nodes SET state = 'running', finished_at = NULL WHERE job_id = ? AND entity_id = 'n1'",
            (jid,),
        )
        conn.commit()
    restarted = GodCanvasService(seed_golden_fixture=False, persistent=True)
    recovered = restarted.recover_interrupted_jobs()
    assert jid in recovered
    after_rec = restarted.get_job(jid)
    assert after_rec.node_states["n1"]["state"] == "cancelled"
    assert after_rec.node_states["n1"]["finished_at"] is not None


def test_n2_n3_n4_param_validation_filename_sanitization_and_register_rollback(
    env, monkeypatch
):
    """N2/N3/N4：严格必填校验、适配器越界文件名清洗、资产登记失败时回删已写盘文件。"""
    from gw.core.errors import CleanroomException
    from gw.god_canvas.catalog import validate_node_params

    # N2：strict=True 校验必填参数（workflow_tool 要求 workflow_id）
    with pytest.raises(CleanroomException) as exc_info:
        validate_node_params("workflow_tool", {"workflow_id": ""}, strict=True)
    assert exc_info.value.status_code == 400
    assert exc_info.value.code == "INVALID_NODE_PARAMS"

    # N3：适配器返回包含路径穿越的文件名必须被清洗到目标分桶内
    adapters = _make_stub_adapters()
    adapters.image_generate = lambda _p: {
        "content_bytes": PNG_BYTES,
        "filename": "../../evil_escape.png",
    }
    svc = GodCanvasService(seed_golden_fixture=False, persistent=True, adapters=adapters)
    monkeypatch.setattr(routes_god_canvas, "default_god_canvas_service", svc)
    cid, ver = _create_canvas_with_graph(
        svc,
        env["project_id"],
        env["owner_key"],
        nodes=[CanvasNode(entity_id="n1", kind="image_generate", params={"prompt": "test"})],
        connections=[],
    )
    r = env["client"].post(
        f"/api/canvases/{cid}/tasks",
        headers=AUTH_HEADERS,
        json={"expected_version": ver, "entry_nodes": ["n1"], "run_mode": "single"},
    )
    assert r.status_code == 202
    jid = r.json()["job_id"]
    assert svc.wait_for_job(jid, timeout=5.0)
    detail = svc.get_job(jid)
    assert detail.state == "completed"
    display_path = detail.node_states["n1"]["output"]["display_path"]
    assert ".." not in display_path
    assert "02_references/" in display_path

    # N4：写盘成功但 register_asset 失败时，已写盘文件必须被自动回删不留孤儿
    written_files: list[Path] = []
    orig_write = adapters.write_artifact

    def tracking_write(**kwargs):
        path, dpath = orig_write(**kwargs)
        written_files.append(path)
        return path, dpath

    def failing_register(**_kwargs):
        raise RuntimeError("mock register failure")

    adapters_n4 = _make_stub_adapters()
    adapters_n4.write_artifact = tracking_write
    adapters_n4.register_asset = failing_register
    svc_n4 = GodCanvasService(seed_golden_fixture=False, persistent=True, adapters=adapters_n4)
    monkeypatch.setattr(routes_god_canvas, "default_god_canvas_service", svc_n4)
    r2 = env["client"].post(
        f"/api/canvases/{cid}/tasks",
        headers=AUTH_HEADERS,
        json={"expected_version": ver, "entry_nodes": ["n1"], "run_mode": "single"},
    )
    assert r2.status_code == 202
    jid2 = r2.json()["job_id"]
    assert svc_n4.wait_for_job(jid2, timeout=5.0)
    assert svc_n4.get_job(jid2).state == "failed"
    assert len(written_files) == 1
    assert not written_files[0].exists()


def test_m3_cancel_after_register_race_rolls_back_registry_and_file_consistently(
    env, monkeypatch
):
    """M3/N1：资产登记完成后节点返回前的取消竞态必须 CAS 删除台账并删除磁盘文件（不留悬空资产）；执行期严格校验必填参数。"""
    from gw.god_canvas.executor import CanvasWorkflowExecutor

    # 1. 竞态窗口复现：register_asset 刚返回成功即触发 cancel_owned_job，触发外层 _rollback_cancelled_assets
    adapters = _make_stub_adapters()
    orig_write = adapters.write_artifact
    orig_register = adapters.register_asset
    written_paths: list[Path] = []
    registered_ids: list[str] = []
    active_job_id: list[str] = []
    job_id_ready = threading.Event()

    def tracking_write(**kwargs):
        path, dpath = orig_write(**kwargs)
        written_paths.append(path)
        return path, dpath

    def race_cancel_on_register(**kwargs):
        res = orig_register(**kwargs)
        registered_ids.append(res["asset_id"])
        # 等待主线程拿到 job_id 后，在 _execute_single_node 返回前并发触发取消
        assert job_id_ready.wait(timeout=3.0)
        svc.cancel_owned_job(
            active_job_id[0],
            require_authenticated("Bearer cleanroom-test", "editor"),
        )
        return res

    adapters.write_artifact = tracking_write
    adapters.register_asset = race_cancel_on_register
    svc = GodCanvasService(seed_golden_fixture=False, persistent=True, adapters=adapters)
    monkeypatch.setattr(routes_god_canvas, "default_god_canvas_service", svc)

    cid, ver = _create_canvas_with_graph(
        svc,
        env["project_id"],
        env["owner_key"],
        nodes=[
            CanvasNode(entity_id="n1", kind="image_generate", params={"prompt": "竞态图"}),
            CanvasNode(entity_id="n2", kind="video_i2v", params={"prompt": "下游视频"}),
        ],
        connections=[CanvasConnection(connection_id="c1", from_node="n1", to_node="n2")],
    )
    before_items = asset_repo.list_assets(
        limit=100, offset=0, query="", kind="", archived=False, project_id=env["project_id"]
    )["items"]
    before_ids = {item["asset_id"] for item in before_items}

    r = env["client"].post(
        f"/api/canvases/{cid}/tasks",
        headers=AUTH_HEADERS,
        json={"expected_version": ver, "entry_nodes": ["n1"], "run_mode": "cascade"},
    )
    assert r.status_code == 202
    jid = r.json()["job_id"]
    active_job_id.append(jid)
    job_id_ready.set()
    assert svc.wait_for_job(jid, timeout=5.0)

    final_job = svc.get_job(jid)
    assert final_job.state == "cancelled"
    assert final_job.poll_hint is None
    assert final_job.output_asset_ids == []
    assert final_job.node_states["n1"]["state"] == "cancelled"
    assert final_job.node_states["n2"]["state"] == "cancelled"
    assert len(registered_ids) == 1
    assert len(written_paths) == 1

    # 关键断言：回滚后资产台账中不存在该资产，且磁盘媒体文件同步删除（绝无悬空资产）
    after_items = asset_repo.list_assets(
        limit=100, offset=0, query="", kind="", archived=False, project_id=env["project_id"]
    )["items"]
    after_ids = {item["asset_id"] for item in after_items}
    assert registered_ids[0] not in after_ids
    assert after_ids == before_ids
    assert not written_paths[0].exists()

    # 2. 若 delete_asset 失败，绝不可单边删除磁盘文件（保持“台账在 + 文件在”成对一致）
    p2, d2 = orig_write(
        project_id=env["project_id"],
        project_name="画布契约测试项目",
        bucket="02_references",
        filename="keep_pair.png",
        content=PNG_BYTES,
        episode_code=None,
    )
    reg2 = orig_register(
        project_id=env["project_id"],
        bucket="02_references",
        display_path=d2,
        name=p2.name,
        kind="image",
        sha256="deadbeef" * 8,
        episode_code=None,
        metadata={"source": "test"},
    )
    aid2 = reg2["asset_id"]
    assert p2.is_file()
    monkeypatch.setattr(
        asset_repo,
        "delete_asset",
        lambda *_a, **_kw: (_ for _ in ()).throw(RuntimeError("forced delete failure")),
    )
    CanvasWorkflowExecutor._rollback_cancelled_assets([aid2])
    assert p2.is_file()
    still_items = asset_repo.list_assets(
        limit=100, offset=0, query="", kind="", archived=False, project_id=env["project_id"]
    )["items"]
    assert any(item["asset_id"] == aid2 for item in still_items)

    # 3. N1：运行路径严格校验必填参数（workflow_tool 缺 workflow_id 在执行前直接拒绝）
    svc_strict = GodCanvasService(
        seed_golden_fixture=False, persistent=True, adapters=_make_stub_adapters()
    )
    monkeypatch.setattr(routes_god_canvas, "default_god_canvas_service", svc_strict)
    cid_wf, ver_wf = _create_canvas_with_graph(
        svc_strict,
        env["project_id"],
        env["owner_key"],
        nodes=[CanvasNode(entity_id="wf1", kind="workflow_tool", params={})],
        connections=[],
    )
    r_wf = env["client"].post(
        f"/api/canvases/{cid_wf}/tasks",
        headers=AUTH_HEADERS,
        json={"expected_version": ver_wf, "entry_nodes": ["wf1"], "run_mode": "single"},
    )
    assert r_wf.status_code == 202
    jid_wf = r_wf.json()["job_id"]
    assert svc_strict.wait_for_job(jid_wf, timeout=5.0)
    wf_job = svc_strict.get_job(jid_wf)
    assert wf_job.state == "failed"
    assert wf_job.error_code == "INVALID_NODE_PARAMS"
