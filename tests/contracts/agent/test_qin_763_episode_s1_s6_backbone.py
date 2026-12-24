"""Contract tests for QIN-763: Episode S1-S6 single source of truth & orchestration bridge."""

from __future__ import annotations

import asyncio
from collections.abc import Mapping
from dataclasses import dataclass
import json
import os
from pathlib import Path
import time
from typing import Any

import pytest
from fastapi.testclient import TestClient


@dataclass
class FakeGateway:
    calls: list[Any]
    fail_model_ref: str | None = None

    async def describe_capabilities(self, model_ref):
        from gw.agent_runtime.models import MessageRole, ModelCapabilities

        return ModelCapabilities(
            model_ref=model_ref,
            supported_roles=list(MessageRole),
            structured_output=True,
            tool_calls=False,
            streaming=False,
            multimodal=False,
            lookup=False,
            cancellation=False,
            usage_reporting=False,
            max_context_tokens=None,
        )

    async def invoke(self, request):
        from gw.agent_runtime.models import FinishReason, ModelInvocationResult

        self.calls.append(request)
        if self.fail_model_ref and request.model_ref.root == self.fail_model_ref:
            raise RuntimeError(f"simulated upstream failure for {self.fail_model_ref}")
        return ModelInvocationResult(
            content="synthetic test response",
            tool_calls=[],
            finish_reason=FinishReason.stop,
            upstream_request_id=None,
            usage=None,
            usage_unavailable_reason=None,
        )


@dataclass
class EpisodeHarness:
    client: TestClient
    app: Any
    integration: Any
    projects: Any
    project_id: str
    project_name: str
    gateway: FakeGateway
    data_root: Path


@pytest.fixture
def episode_host(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    data_root = tmp_path / "data"
    auth_db = tmp_path / "auth" / "auth.sqlite3"
    video_root = tmp_path / "video"
    monkeypatch.setenv("GW_RUNTIME_MODE", "test")
    monkeypatch.setenv("GW_DATA_DIR", str(data_root))
    monkeypatch.setenv("GW_LOCAL_AUTH_DB", str(auth_db))
    monkeypatch.setenv("GW_VIDEO_DATA_DIR", str(video_root))
    monkeypatch.setenv("GW_AUTH_MODE", "local_account")
    monkeypatch.setenv("GW_DISABLE_AGENT_INTEGRATION", "0")
    monkeypatch.setenv("GW_AGENT_MAX_MODEL_CALLS_PER_RUN", "6")

    from gw.api import routes_projects
    from gw.api.agent_integration import build_agent_integration
    from gw.api.app import create_app
    from gw.core import local_accounts, session
    from gw.core.auth import AuthContext
    from gw.core.runtime_paths import resolve_runtime_paths
    from gw.projects_hub import service as projects_service_module
    from gw.projects_hub.models import ProjectCreateRequest, ProjectType
    from gw.projects_hub.service import ProjectsService, owner_key_for_context

    session.reset_stores()
    principal, session_token = local_accounts.create_first_admin(
        "episodeowner", "EpisodeTest2026"
    )
    auth = AuthContext(
        role=principal["role"],
        subject=principal["user_id"],
        mode="local_account",
        identity_domain="local_account",
    )
    projects = ProjectsService(seed_golden_fixture=False, persistent=True)
    monkeypatch.setattr(projects_service_module, "default_projects_service", projects)
    monkeypatch.setattr(routes_projects, "default_projects_service", projects)
    project_name = "星际迷航测试剧集"
    project = projects.create_project(
        ProjectCreateRequest(name=project_name, project_type=ProjectType.FILM),
        owner_key=owner_key_for_context(auth),
    )
    gateway = FakeGateway(calls=[])
    config: dict[str, Any] = {
        "configured": True,
        "default_provider_id": "fake-provider",
        "providers": [
            {
                "provider_id": "fake-provider",
                "configured": True,
                "models": ["fake-model"],
            }
        ],
    }

    def model_resolver(provider_id: str | None, model: str | None) -> Mapping[str, str]:
        selected_provider = provider_id or "fake-provider"
        selected_model = model or "fake-model"
        if selected_provider != "fake-provider" or selected_model != "fake-model":
            raise ValueError("not in test allowlist")
        return {"provider_id": selected_provider, "model": selected_model}

    integration = build_agent_integration(
        gateway=gateway,
        runtime_paths=resolve_runtime_paths(),
        projects=projects,
        model_resolver=model_resolver,
        configuration_provider=lambda: config,
        start_worker=False,
    )
    app = create_app(agent_integration_factory=integration)
    with TestClient(
        app,
        base_url="http://localhost",
        client=("127.0.0.1", 50000),
        headers={"Origin": "http://localhost"},
    ) as client:
        from gw.core.session import session_cookie_name

        client.cookies.set(session_cookie_name(), session_token)
        yield EpisodeHarness(
            client=client,
            app=app,
            integration=integration,
            projects=projects,
            project_id=project.project_id,
            project_name=project_name,
            gateway=gateway,
            data_root=data_root,
        )
    session.reset_stores()


def _create_pipeline(host: EpisodeHarness, *, episode_code: str = "EP01") -> dict[str, Any]:
    resp = host.client.post(
        "/api/episode-pipelines",
        json={
            "project_id": host.project_id,
            "episode_name": "第一集 开篇",
            "episode_code": episode_code,
        },
    )
    assert resp.status_code == 201, resp.text
    return resp.json()


def test_ac1_legacy_4stage_lossless_projection_and_backbone_cas(
    episode_host: EpisodeHarness,
):
    from gw.episode_pipeline import repository as repo

    # 模拟冷读历史 4 阶段快照（无 backbone_stages 字段）
    legacy_id = "ep-legacy-001"
    raw_state = repo.state().read()
    raw_state.setdefault("pipelines", {})[legacy_id] = {
        "pipeline_id": legacy_id,
        "project_id": episode_host.project_id,
        "episode_name": "旧版第一集",
        "status": "running",
        "created_at": "2026-12-01T00:00:00Z",
        "updated_at": "2026-12-01T00:00:00Z",
    }
    legacy_stages = [
        {
            "stage_id": "legacy-s-1",
            "pipeline_id": legacy_id,
            "stage_key": "script",
            "status": "completed",
            "version": 3,
            "output_summary": "旧剧本摘要",
            "artifact_refs": ["art-legacy-script"],
            "error_message": None,
            "started_at": "2026-12-01T00:00:01Z",
            "completed_at": "2026-12-01T00:00:02Z",
            "updated_at": "2026-12-01T00:00:02Z",
        },
        {
            "stage_id": "legacy-s-2",
            "pipeline_id": legacy_id,
            "stage_key": "assets",
            "status": "running",
            "version": 2,
            "output_summary": "旧资产摘要",
            "artifact_refs": [],
            "error_message": None,
            "started_at": "2026-12-01T00:00:03Z",
            "completed_at": None,
            "updated_at": "2026-12-01T00:00:03Z",
        },
        {
            "stage_id": "legacy-s-3",
            "pipeline_id": legacy_id,
            "stage_key": "video",
            "status": "pending",
            "version": 1,
            "output_summary": "",
            "artifact_refs": [],
            "error_message": None,
            "started_at": None,
            "completed_at": None,
            "updated_at": "2026-12-01T00:00:00Z",
        },
        {
            "stage_id": "legacy-s-4",
            "pipeline_id": legacy_id,
            "stage_key": "audio_compose",
            "status": "pending",
            "version": 1,
            "output_summary": "",
            "artifact_refs": [],
            "error_message": None,
            "started_at": None,
            "completed_at": None,
            "updated_at": "2026-12-01T00:00:00Z",
        },
    ]
    raw_state.setdefault("stages", {})
    for item in legacy_stages:
        raw_state["stages"][item["stage_id"]] = item
    repo.state().write(raw_state)

    detail_resp = episode_host.client.get(f"/api/episode-pipelines/{legacy_id}")
    assert detail_resp.status_code == 200, detail_resp.text
    pipeline = detail_resp.json()["pipeline"]
    assert pipeline["schema_version"] == "episode.s1_s6.v1"
    # 旧 4 阶段保持兼容
    assert [s["stage"] for s in pipeline["stages"]] == [
        "script",
        "assets",
        "video",
        "audio_compose",
    ]
    # 6 阶段主干无损映射
    backbone = {s["stage_code"]: s for s in pipeline["backbone_stages"]}
    assert list(backbone.keys()) == ["S1", "S2", "S3", "S4", "S5", "S6"]
    assert backbone["S2"]["status"] == "completed"
    assert backbone["S2"]["version"] == 3
    assert backbone["S3"]["status"] == "running"
    assert backbone["S3"]["version"] == 2

    # 手改 S2：错误版本报 409 VERSION_CONFLICT
    conflict_resp = episode_host.client.put(
        f"/api/episode-pipelines/{legacy_id}/stages/S2",
        json={"expected_version": 1, "content": {"text": "过期写入"}},
    )
    assert conflict_resp.status_code == 409
    assert conflict_resp.json()["detail"]["code"] == "VERSION_CONFLICT"

    # 正确版本提交：版本号递增、保留不可变历史、下游 S3..S6 标 stale
    ok_resp = episode_host.client.put(
        f"/api/episode-pipelines/{legacy_id}/stages/S2",
        json={
            "expected_version": 3,
            "content": {"text": "人工精修后的第 1 集剧本正文"},
            "summary": "手改剧本定稿",
        },
    )
    assert ok_resp.status_code == 200, ok_resp.text
    body = ok_resp.json()
    assert body["stage"]["version"] == 4
    assert len(body["stage"]["versions"]) == 1
    assert body["stage"]["versions"][-1]["source"] == "manual"
    assert body["stale_downstream_stages"] == ["S3", "S4", "S5", "S6"]

    # 再次手改验证不可变版本历史累计保留
    ok_resp2 = episode_host.client.put(
        f"/api/episode-pipelines/{legacy_id}/stages/S2",
        json={
            "expected_version": 4,
            "content": {"text": "人工精修后的第 1 集剧本正文 v5"},
            "summary": "二次精修",
        },
    )
    assert ok_resp2.status_code == 200, ok_resp2.text
    assert ok_resp2.json()["stage"]["version"] == 5
    assert len(ok_resp2.json()["stage"]["versions"]) == 2
    assert ok_resp2.json()["stage"]["versions"][0]["content"]["text"] == "人工精修后的第 1 集剧本正文"

    reloaded = episode_host.client.get(f"/api/episode-pipelines/{legacy_id}").json()[
        "pipeline"
    ]
    reloaded_map = {s["stage_code"]: s for s in reloaded["backbone_stages"]}
    for downstream in ("S3", "S4", "S5", "S6"):
        assert reloaded_map[downstream]["stale"] is True


def test_ac1_ac2_agent_episode_writeback_copilot_draft_and_adopt_cas(
    episode_host: EpisodeHarness,
):
    from gw.agent_episode.models import StageId
    from gw.agent_episode.runtime_bridge import EpisodeRuntimeBridge

    pipeline = _create_pipeline(episode_host)
    pid = pipeline["pipeline_id"]

    # 启动 copilot 模式托管（走 agent_runtime 落盘 runtime.sqlite3）
    run_resp = episode_host.client.post(
        f"/api/episode-pipelines/{pid}/orchestration/run",
        json={
            "mode": "copilot",
            "action": "generate",
            "target_stage": "S2",
            "user_goal": "生成第一集剧本候选草稿",
            "provider_id": "fake-provider",
            "model": "fake-model",
        },
    )
    assert run_resp.status_code == 202, run_resp.text
    started = run_resp.json()
    run_id = started["run_id"]
    epoch = started["orchestration_epoch"]
    assert started["mode"] == "copilot"
    assert started["job_id"]

    from gw.agent_runtime.adapters.artifacts import SQLiteArtifactRepository
    from gw.agent_runtime.repository import SQLiteRunRepository

    bridge = EpisodeRuntimeBridge(
        SQLiteArtifactRepository(episode_host.integration.database),
        SQLiteRunRepository(episode_host.integration.database),
        episode_host.gateway,
    )
    wb = bridge.sync_stage_writeback(
        pipeline_id=pid,
        run_id=run_id,
        agent_stage=StageId.full_script,
        content={"text": "Copilot 候选剧本内容"},
        mode="copilot",
        orchestration_epoch=epoch,
        diff_summary="新增开场对白",
    )
    assert wb["written"] is True
    assert wb["writeback_kind"] == "copilot_draft"
    assert wb["stage_code"] == "S2"
    draft_id = wb["draft_id"]

    # 未显式采纳前，当前阶段版本与正文保持原状
    snap = episode_host.client.get(f"/api/episode-pipelines/{pid}").json()["pipeline"]
    s2 = next(s for s in snap["backbone_stages"] if s["stage_code"] == "S2")
    assert s2["version"] == 1
    assert s2["current_content"] == {}
    assert len(s2["pending_drafts"]) == 1

    # 采纳时版本不匹配 -> 409 VERSION_CONFLICT
    bad_adopt = episode_host.client.post(
        f"/api/episode-pipelines/{pid}/stages/S2/drafts/{draft_id}/adopt",
        json={"expected_version": 99},
    )
    assert bad_adopt.status_code == 409
    assert bad_adopt.json()["detail"]["code"] == "VERSION_CONFLICT"

    # 正确 CAS 采纳 -> 写入真源版本 2
    ok_adopt = episode_host.client.post(
        f"/api/episode-pipelines/{pid}/stages/S2/drafts/{draft_id}/adopt",
        json={"expected_version": 1},
    )
    assert ok_adopt.status_code == 200, ok_adopt.text
    adopted_stage = ok_adopt.json()["stage"]
    assert adopted_stage["version"] == 2
    assert adopted_stage["current_content"]["text"] == "Copilot 候选剧本内容"
    assert adopted_stage["versions"][-1]["source"] == "copilot_adopted"

    # 校验 brief/outline -> S1、shotlist/visual_bible -> S4 映射写回
    wb_s1 = bridge.sync_stage_writeback(
        pipeline_id=pid,
        run_id=run_id,
        agent_stage=StageId.outline_characters,
        content={"text": "S1 大纲写回"},
        mode="stage_auto",
        orchestration_epoch=epoch,
    )
    assert wb_s1["written"] is True
    assert wb_s1["stage_code"] == "S1"
    wb_s4 = bridge.sync_stage_writeback(
        pipeline_id=pid,
        run_id=run_id,
        agent_stage=StageId.storyboard_text,
        content={"shots": [{"shot_id": "SH01"}]},
        mode="stage_auto",
        orchestration_epoch=epoch,
    )
    assert wb_s4["written"] is True
    assert wb_s4["stage_code"] == "S4"


def test_ac2_generate_review_revise_converge_to_runtime_sqlite_and_single_active_run(
    episode_host: EpisodeHarness,
):
    pipeline = _create_pipeline(episode_host)
    pid = pipeline["pipeline_id"]

    seen_run_ids: list[str] = []
    for action in ("generate", "review", "revise"):
        resp = episode_host.client.post(
            f"/api/episode-pipelines/{pid}/orchestration/run",
            json={
                "mode": "stage_auto",
                "action": action,
                "target_stage": "S2",
                "user_goal": f"执行剧集 {action}",
                "provider_id": "fake-provider",
                "model": "fake-model",
            },
        )
        assert resp.status_code == 202, resp.text
        body = resp.json()
        run_id = body["run_id"]
        assert body["action"] == action
        assert body["job_id"]
        seen_run_ids.append(run_id)

        # 单剧集单活跃运行约束：未取消前重复发起必须 409 EPISODE_RUN_ALREADY_ACTIVE
        dup = episode_host.client.post(
            f"/api/episode-pipelines/{pid}/orchestration/run",
            json={
                "mode": "stage_auto",
                "action": "generate",
                "target_stage": "S2",
                "provider_id": "fake-provider",
                "model": "fake-model",
            },
        )
        assert dup.status_code == 409
        assert dup.json()["detail"]["code"] == "EPISODE_RUN_ALREADY_ACTIVE"

        # 验证 runtime.sqlite3 中存在持久 runs 与 host_episode_orchestrations 绑定记录
        with episode_host.integration.database.connect() as db:
            run_row = db.execute(
                "SELECT run_id, project_id FROM runs WHERE run_id=?",
                (run_id,),
            ).fetchone()
            bind_row = db.execute(
                "SELECT pipeline_id, action, mode FROM host_episode_orchestrations WHERE run_id=?",
                (run_id,),
            ).fetchone()
        assert run_row is not None
        assert bind_row is not None
        assert bind_row["pipeline_id"] == pid
        assert bind_row["action"] == action

        # 状态查询能读取 runtime 聚合状态
        st = episode_host.client.get(
            f"/api/episode-pipelines/{pid}/orchestration/status"
        )
        assert st.status_code == 200
        st_body = st.json()
        assert st_body["orchestration"]["active_run_id"] == run_id
        assert st_body["runtime"] is not None
        assert st_body["runtime"]["run_id"] == run_id

        # 取消本次运行以便进入下一次 action 验证
        cancel_resp = episode_host.client.post(
            f"/api/episode-pipelines/{pid}/orchestration/cancel",
            json={"reason": f"finish-{action}"},
        )
        assert cancel_resp.status_code == 200
        assert cancel_resp.json()["orchestration"]["status"] == "cancelled"

    assert len(set(seen_run_ids)) == 3


def test_ac2_pause_manual_edit_cas_resume_and_delayed_writeback_fencing(
    episode_host: EpisodeHarness,
):
    from gw.agent_episode.models import StageId
    from gw.agent_episode.runtime_bridge import EpisodeRuntimeBridge

    pipeline = _create_pipeline(episode_host)
    pid = pipeline["pipeline_id"]

    # 启动跨阶段自动托管 S1..S4，自定义 stop_gates 与 max_model_calls
    run_resp = episode_host.client.post(
        f"/api/episode-pipelines/{pid}/orchestration/run",
        json={
            "mode": "cross_stage_auto",
            "action": "generate",
            "from_stage": "S1",
            "to_stage": "S4",
            "stop_gates": ["S2", "S4"],
            "max_model_calls": 5,
            "user_goal": "跨阶段自动生成 S1 到 S4",
            "provider_id": "fake-provider",
            "model": "fake-model",
        },
    )
    assert run_resp.status_code == 202, run_resp.text
    started = run_resp.json()
    run_id = started["run_id"]
    stale_epoch = started["orchestration_epoch"]
    assert started["stage_range"] == ["S1", "S2", "S3", "S4"]
    assert started["stop_gates"] == ["S2", "S4"]
    assert started["max_model_calls"] == 5

    # 运行中未经暂停直接人工手改应被 409 拒绝
    blocked_edit = episode_host.client.put(
        f"/api/episode-pipelines/{pid}/stages/S2",
        json={"expected_version": 1, "content": {"text": "运行中偷改"}},
    )
    assert blocked_edit.status_code == 409
    assert blocked_edit.json()["detail"]["code"] == "EPISODE_RUN_ACTIVE"

    # 暂停托管 -> 递增围栏代际，开放人工手改
    pause_resp = episode_host.client.post(
        f"/api/episode-pipelines/{pid}/orchestration/pause",
        json={"reason": "人工介入修改第 2 场台词"},
    )
    assert pause_resp.status_code == 200, pause_resp.text
    paused_epoch = pause_resp.json()["orchestration"]["orchestration_epoch"]
    assert paused_epoch > stale_epoch

    # 人工编辑 S2：version 1 -> 2
    edit_resp = episode_host.client.put(
        f"/api/episode-pipelines/{pid}/stages/S2",
        json={
            "expected_version": 1,
            "content": {"text": "用户暂停手改后的唯一权威剧本正文"},
            "summary": "暂停后人工精修",
        },
    )
    assert edit_resp.status_code == 200, edit_resp.text
    assert edit_resp.json()["stage"]["version"] == 2

    # 模拟 300ms / 2000ms（测试中用真实异步延迟 300ms + 过期 epoch 竞态回调）迟到在途结果回写：
    # 必须被 ORCHESTRATION_EPOCH_STALE 围栏拦截，绝不覆盖用户手改结果。
    from gw.agent_runtime.adapters.artifacts import SQLiteArtifactRepository
    from gw.agent_runtime.repository import SQLiteRunRepository

    bridge = EpisodeRuntimeBridge(
        SQLiteArtifactRepository(episode_host.integration.database),
        SQLiteRunRepository(episode_host.integration.database),
        episode_host.gateway,
    )

    async def _delayed_stale_writeback(delay_sec: float, label: str) -> dict[str, Any]:
        await asyncio.sleep(delay_sec)
        return bridge.sync_stage_writeback(
            pipeline_id=pid,
            run_id=run_id,
            agent_stage=StageId.full_script,
            content={"text": f"迟到在途结果-{label}"},
            mode="cross_stage_auto",
            orchestration_epoch=stale_epoch,
            expected_stage_version=1,
        )

    async def _run_race():
        return await asyncio.gather(
            _delayed_stale_writeback(0.05, "300ms-class"),
            _delayed_stale_writeback(0.30, "2000ms-class"),
        )

    race_results = asyncio.run(_run_race())
    for item in race_results:
        assert item["written"] is False
        assert item["rejected_reason"] == "ORCHESTRATION_EPOCH_STALE"

    # 确认用户手改内容毫发无损
    after_race = episode_host.client.get(f"/api/episode-pipelines/{pid}").json()[
        "pipeline"
    ]
    s2_after_race = next(
        s for s in after_race["backbone_stages"] if s["stage_code"] == "S2"
    )
    assert s2_after_race["version"] == 2
    assert s2_after_race["current_content"]["text"] == "用户暂停手改后的唯一权威剧本正文"

    # 续跑：携带过期 expected_version=1 必须 409 VERSION_CONFLICT
    stale_resume = episode_host.client.post(
        f"/api/episode-pipelines/{pid}/orchestration/resume",
        json={"expected_version": 1, "target_stage": "S2"},
    )
    assert stale_resume.status_code == 409
    assert stale_resume.json()["detail"]["code"] == "VERSION_CONFLICT"

    # 续跑：携带最新 expected_version=2 成功恢复，并将手改快照注入下游桥接上下文
    ok_resume = episode_host.client.post(
        f"/api/episode-pipelines/{pid}/orchestration/resume",
        json={"expected_version": 2, "target_stage": "S2"},
    )
    assert ok_resume.status_code == 200, ok_resume.text
    resumed_orch = ok_resume.json()["orchestration"]
    assert resumed_orch["status"] == "running"
    assert resumed_orch["stage_snapshots"]["S2"]["version"] == 2
    assert (
        resumed_orch["stage_snapshots"]["S2"]["content"]["text"]
        == "用户暂停手改后的唯一权威剧本正文"
    )

    # 验证 EpisodeRuntimeBridge 为下游加载的快照包含最新人工手改正文
    downstream_snapshot = bridge._load_episode_backbone_snapshot(pid)
    assert downstream_snapshot["stages"]["S2"]["version"] == 2
    assert (
        downstream_snapshot["stages"]["S2"]["current_content"]["text"]
        == "用户暂停手改后的唯一权威剧本正文"
    )


def test_ac3_qin754_bucket_export_ascii_and_atomic_disk_failure(
    episode_host: EpisodeHarness, monkeypatch: pytest.MonkeyPatch
):
    from gw.core import storage

    pipeline = _create_pipeline(episode_host, episode_code="EP02")
    pid = pipeline["pipeline_id"]

    # 先写入 S2 正文
    edit = episode_host.client.put(
        f"/api/episode-pipelines/{pid}/stages/S2",
        json={"expected_version": 1, "content": {"text": "第二集剧本导出内容"}},
    )
    assert edit.status_code == 200

    # 导出 S2 -> 01_script/EP02/ 且文件名 100% 纯 ASCII
    exp_s2 = episode_host.client.post(
        f"/api/episode-pipelines/{pid}/stages/S2/export",
        json={"project_name": episode_host.project_name, "format": "markdown"},
    )
    assert exp_s2.status_code == 201, exp_s2.text
    rec_s2 = exp_s2.json()["export"]
    assert rec_s2["bucket"] == "01_script"
    assert rec_s2["filename"].isascii()
    assert "/01_script/EP02/" in rec_s2["logical_path"]
    expected_dir_s2 = storage.resolve_project_workspace_dir(
        episode_host.project_id,
        episode_host.project_name,
        "01_script",
        episode_code="EP02",
        create=False,
    )
    disk_file_s2 = expected_dir_s2 / rec_s2["filename"]
    assert disk_file_s2.exists()
    assert "第二集剧本导出内容" in disk_file_s2.read_text(encoding="utf-8")

    # 导出 S3 -> 02_references/（项目共享桶，不按 EP 分层）
    exp_s3 = episode_host.client.post(
        f"/api/episode-pipelines/{pid}/stages/S3/export",
        json={"project_name": episode_host.project_name, "format": "json"},
    )
    assert exp_s3.status_code == 201, exp_s3.text
    rec_s3 = exp_s3.json()["export"]
    assert rec_s3["bucket"] == "02_references"
    assert rec_s3["filename"].isascii()
    assert "/02_references/" in rec_s3["logical_path"]

    # 非 ASCII 自定义文件名必须被 400 INVALID_FILENAME 拒绝
    bad_name = episode_host.client.post(
        f"/api/episode-pipelines/{pid}/stages/S2/export",
        json={
            "project_name": episode_host.project_name,
            "filename_stem": "中文非法文件名",
        },
    )
    assert bad_name.status_code == 400
    assert bad_name.json()["detail"]["code"] == "INVALID_FILENAME"

    # 模拟磁盘落盘失败：必须返回 503 且不产生脏提交、不残留 .tmp 文件
    before_exports_count = len(
        next(
            s
            for s in episode_host.client.get(f"/api/episode-pipelines/{pid}").json()[
                "pipeline"
            ]["backbone_stages"]
            if s["stage_code"] == "S2"
        )["exports"]
    )

    def _boom_replace(src, dst):
        raise OSError("simulated disk full")

    with monkeypatch.context() as mp:
        mp.setattr(os, "replace", _boom_replace)
        fail_exp = episode_host.client.post(
            f"/api/episode-pipelines/{pid}/stages/S2/export",
            json={
                "project_name": episode_host.project_name,
                "filename_stem": "EP02_S2_fail_case",
            },
        )
    assert fail_exp.status_code == 503
    assert fail_exp.json()["detail"]["code"] == "STAGE_EXPORT_WRITE_FAILED"
    assert list(expected_dir_s2.glob("*.tmp")) == []
    after_exports_count = len(
        next(
            s
            for s in episode_host.client.get(f"/api/episode-pipelines/{pid}").json()[
                "pipeline"
            ]["backbone_stages"]
            if s["stage_code"] == "S2"
        )["exports"]
    )
    assert after_exports_count == before_exports_count


def test_restart_recovery_pauses_inflight_orchestration_safely(
    episode_host: EpisodeHarness,
):
    pipeline = _create_pipeline(episode_host)
    pid = pipeline["pipeline_id"]

    run_resp = episode_host.client.post(
        f"/api/episode-pipelines/{pid}/orchestration/run",
        json={
            "mode": "cross_stage_auto",
            "action": "generate",
            "from_stage": "S1",
            "to_stage": "S3",
            "provider_id": "fake-provider",
            "model": "fake-model",
        },
    )
    assert run_resp.status_code == 202
    epoch_before = run_resp.json()["orchestration_epoch"]

    # 模拟进程重启恢复
    asyncio.run(episode_host.integration.reconcile_recovery())

    status_resp = episode_host.client.get(
        f"/api/episode-pipelines/{pid}/orchestration/status"
    )
    assert status_resp.status_code == 200
    orch = status_resp.json()["orchestration"]
    assert orch["status"] == "paused"
    assert orch["orchestration_epoch"] > epoch_before
    # 重启转 paused 后允许人工手改
    edit_resp = episode_host.client.put(
        f"/api/episode-pipelines/{pid}/stages/S1",
        json={"expected_version": 1, "content": {"text": "重启恢复后人工补全大纲"}},
    )
    assert edit_resp.status_code == 200
    assert edit_resp.json()["stage"]["version"] == 2


def test_r1_m1_cross_project_acl_rejects_all_8_endpoints_with_zero_side_effects(
    episode_host: EpisodeHarness,
):
    """R1 M1：跨项目/非写者调用全部 8 个新增端点均被 403/404 拒绝，且零写盘/零代际递增/零 runtime 副作用。"""
    from gw.core import local_accounts
    from gw.core.auth import AuthContext
    from gw.core.session import session_cookie_name
    from gw.episode_pipeline import repository as repo
    from gw.projects_hub.models import ProjectCreateRequest, ProjectType
    from gw.projects_hub.service import owner_key_for_context

    pipeline = _create_pipeline(episode_host, episode_code="EP01")
    pid = pipeline["pipeline_id"]

    # 先准备一条待采纳草稿与一条运行中托管，覆盖全部 8 个端点的真实状态
    draft_res = repo.record_stage_draft(
        pid,
        "S2",
        content={"text": "待采纳草稿"},
        diff_summary="测试草稿",
    )
    draft_id = draft_res["draft"]["draft_id"]

    start_resp = episode_host.client.post(
        f"/api/episode-pipelines/{pid}/orchestration/run",
        json={
            "mode": "copilot",
            "action": "generate",
            "target_stage": "S2",
            "user_goal": "归属者启动托管",
            "provider_id": "fake-provider",
            "model": "fake-model",
        },
    )
    assert start_resp.status_code == 202, start_resp.text

    # 记录跨项目调用前的真源快照与 runtime.sqlite3 行数
    before_state = repo.state().read()
    before_backbone = json.dumps(
        before_state.get("backbone_stages", {}), ensure_ascii=False, sort_keys=True
    )
    before_orch = json.dumps(
        before_state.get("orchestrations", {}), ensure_ascii=False, sort_keys=True
    )
    with episode_host.integration.database.connect() as db:
        before_runs_count = int(db.execute("SELECT COUNT(*) FROM runs").fetchone()[0])
        before_orch_count = int(
            db.execute("SELECT COUNT(*) FROM host_episode_orchestrations").fetchone()[0]
        )

    # 创建第二个非管理员用户（editor）及其自有项目 B
    other_salt = b"othereditor-salt"
    with local_accounts.database() as db:
        db.execute(
            "INSERT INTO local_users(user_id,username,salt,password_hash,role) VALUES(?,?,?,?,?)",
            (
                "usr-othereditor",
                "othereditor",
                other_salt,
                local_accounts.password_hash("OtherPass2026!", other_salt),
                "editor",
            ),
        )
    other_user, other_token = local_accounts.login(
        "othereditor", "OtherPass2026!", "othereditor-client"
    )
    other_auth = AuthContext(
        role=other_user["role"],
        subject=other_user["user_id"],
        mode="local_account",
        identity_domain="local_account",
    )
    episode_host.projects.create_project(
        ProjectCreateRequest(name="他人的项目B", project_type=ProjectType.FILM),
        owner_key=owner_key_for_context(other_auth),
    )

    with TestClient(
        episode_host.app,
        base_url="http://localhost",
        client=("127.0.0.1", 50001),
        headers={"Origin": "http://localhost"},
    ) as other_client:
        other_client.cookies.set(session_cookie_name(), other_token)

        calls = [
            (
                "PUT",
                f"/api/episode-pipelines/{pid}/stages/S2",
                {"expected_version": 1, "content": {"text": "越权篡改"}},
            ),
            (
                "POST",
                f"/api/episode-pipelines/{pid}/stages/S2/drafts/{draft_id}/adopt",
                {"expected_version": 1},
            ),
            (
                "POST",
                f"/api/episode-pipelines/{pid}/stages/S2/export",
                {"project_name": episode_host.project_name, "format": "markdown"},
            ),
            (
                "POST",
                f"/api/episode-pipelines/{pid}/orchestration/run",
                {
                    "mode": "stage_auto",
                    "action": "generate",
                    "target_stage": "S2",
                    "provider_id": "fake-provider",
                    "model": "fake-model",
                },
            ),
            (
                "GET",
                f"/api/episode-pipelines/{pid}/orchestration/status",
                None,
            ),
            (
                "POST",
                f"/api/episode-pipelines/{pid}/orchestration/pause",
                {"reason": "越权暂停"},
            ),
            (
                "POST",
                f"/api/episode-pipelines/{pid}/orchestration/resume",
                {"expected_version": 1, "target_stage": "S2"},
            ),
            (
                "POST",
                f"/api/episode-pipelines/{pid}/orchestration/cancel",
                {"reason": "越权取消"},
            ),
        ]
        for method, url, payload in calls:
            resp = (
                other_client.request(method, url, json=payload)
                if payload is not None
                else other_client.request(method, url)
            )
            assert resp.status_code in {403, 404}, (
                f"{method} {url} should reject cross-project caller, got {resp.status_code}: {resp.text}"
            )

    # 校验零副作用：backbone_stages、orchestrations（含 epoch）与 runtime.sqlite3 均未变化
    after_state = repo.state().read()
    assert (
        json.dumps(
            after_state.get("backbone_stages", {}), ensure_ascii=False, sort_keys=True
        )
        == before_backbone
    )
    assert (
        json.dumps(
            after_state.get("orchestrations", {}), ensure_ascii=False, sort_keys=True
        )
        == before_orch
    )
    with episode_host.integration.database.connect() as db:
        after_runs_count = int(db.execute("SELECT COUNT(*) FROM runs").fetchone()[0])
        after_orch_count = int(
            db.execute("SELECT COUNT(*) FROM host_episode_orchestrations").fetchone()[0]
        )
    assert after_runs_count == before_runs_count
    assert after_orch_count == before_orch_count


def test_r1_m2_terminal_runtime_run_self_heals_and_unlocks_single_active_run(
    episode_host: EpisodeHarness,
):
    """R1 M2：runtime run 到达终态（succeeded/failed）后无需手动 cancel，自动收敛解锁避免 409 死锁。"""
    pipeline = _create_pipeline(episode_host, episode_code="EP03")
    pid = pipeline["pipeline_id"]

    # 1) 启动托管 -> 运行中重复发起返回 409 EPISODE_RUN_ALREADY_ACTIVE
    first = episode_host.client.post(
        f"/api/episode-pipelines/{pid}/orchestration/run",
        json={
            "mode": "stage_auto",
            "action": "generate",
            "target_stage": "S2",
            "provider_id": "fake-provider",
            "model": "fake-model",
        },
    )
    assert first.status_code == 202, first.text
    run_id_1 = first.json()["run_id"]
    epoch_1 = first.json()["orchestration_epoch"]

    dup = episode_host.client.post(
        f"/api/episode-pipelines/{pid}/orchestration/run",
        json={
            "mode": "stage_auto",
            "action": "generate",
            "target_stage": "S2",
            "provider_id": "fake-provider",
            "model": "fake-model",
        },
    )
    assert dup.status_code == 409
    assert dup.json()["detail"]["code"] == "EPISODE_RUN_ALREADY_ACTIVE"

    # 2) 将 runtime.sqlite3 中的 run 状态推进为 succeeded（不调 cancel）
    with episode_host.integration.database.connect() as db:
        row = db.execute(
            "SELECT run_json FROM runs WHERE run_id=?", (run_id_1,)
        ).fetchone()
        run_obj = json.loads(row["run_json"])
        run_obj["status"] = "succeeded"
        db.execute(
            "UPDATE runs SET run_json=? WHERE run_id=?",
            (json.dumps(run_obj, ensure_ascii=False), run_id_1),
        )
        db.commit()

    # orchestration/status 必须自动收敛为 completed 并清空 active_run_id
    st = episode_host.client.get(
        f"/api/episode-pipelines/{pid}/orchestration/status"
    )
    assert st.status_code == 200, st.text
    orch = st.json()["orchestration"]
    assert orch["status"] == "completed"
    assert orch["active_run_id"] is None
    assert orch["orchestration_epoch"] > epoch_1

    # 收敛后重新发起托管必须返回 202（而非 409 死锁）
    second = episode_host.client.post(
        f"/api/episode-pipelines/{pid}/orchestration/run",
        json={
            "mode": "stage_auto",
            "action": "revise",
            "target_stage": "S2",
            "provider_id": "fake-provider",
            "model": "fake-model",
        },
    )
    assert second.status_code == 202, second.text
    run_id_2 = second.json()["run_id"]
    assert run_id_2 != run_id_1

    # 3) 将第二次 run 推进为 failed，不调 status 也不调 cancel，直接再次发起 run 也必须自动收敛并返回 202
    with episode_host.integration.database.connect() as db:
        row2 = db.execute(
            "SELECT run_json FROM runs WHERE run_id=?", (run_id_2,)
        ).fetchone()
        run_obj2 = json.loads(row2["run_json"])
        run_obj2["status"] = "failed"
        db.execute(
            "UPDATE runs SET run_json=? WHERE run_id=?",
            (json.dumps(run_obj2, ensure_ascii=False), run_id_2),
        )
        db.commit()

    third = episode_host.client.post(
        f"/api/episode-pipelines/{pid}/orchestration/run",
        json={
            "mode": "stage_auto",
            "action": "review",
            "target_stage": "S2",
            "provider_id": "fake-provider",
            "model": "fake-model",
        },
    )
    assert third.status_code == 202, third.text
    assert third.json()["run_id"] not in {run_id_1, run_id_2}


def test_r1_m3_real_orchestration_and_bridge_write_review_execution_paths(
    episode_host: EpisodeHarness, monkeypatch: pytest.MonkeyPatch
):
    """R1/R2 M3：通过真实 HTTP API + 真实 RuntimeBackgroundWorker 单驱动执行路径完成三档托管、门禁暂停、续跑终态收敛与预算上限。"""
    from gw.agent_episode.models import EpisodeStageRequest, StageId
    from gw.agent_runtime.models import (
        ArtifactRef,
        ArtifactVersionInput,
        Identifier,
    )
    from gw.agent_runtime.policy import ReviewDraft

    pipeline = _create_pipeline(episode_host, episode_code="EP04")
    pid = pipeline["pipeline_id"]

    # 单驱动器断言：剧集托管 run 绝不能同时落入通用 execute_current_stage 造成双驱动竞态
    async def _forbid_generic_stage_exec(*_args, **_kwargs):
        raise AssertionError(
            "generic execute_current_stage must not run for episode-orchestration runs"
        )

    monkeypatch.setattr(
        episode_host.integration.service,
        "execute_current_stage",
        _forbid_generic_stage_exec,
    )

    # 1) copilot 模式经 POST /orchestration/run + 真实 worker.run_once()：只写 pending_drafts，不覆写 current_content
    copilot_run = episode_host.client.post(
        f"/api/episode-pipelines/{pid}/orchestration/run",
        json={
            "mode": "copilot",
            "action": "generate",
            "target_stage": "S2",
            "user_goal": "生成 Copilot 候选剧本",
            "provider_id": "fake-provider",
            "model": "fake-model",
        },
    )
    assert copilot_run.status_code == 202, copilot_run.text
    asyncio.run(episode_host.integration.worker.run_once())
    copilot_st = episode_host.client.get(
        f"/api/episode-pipelines/{pid}/orchestration/status"
    ).json()
    assert copilot_st["orchestration"]["status"] == "waiting_review"
    assert copilot_st["orchestration"]["waiting_gate_stage"] == "S2"
    assert copilot_st["orchestration"]["model_calls_used"] == 1
    assert copilot_st["runtime"]["run_status"] == "paused"
    # 停驻后再次轮询 worker 不得空转重复调用模型
    asyncio.run(episode_host.integration.worker.run_once())
    copilot_st_again = episode_host.client.get(
        f"/api/episode-pipelines/{pid}/orchestration/status"
    ).json()
    assert copilot_st_again["orchestration"]["model_calls_used"] == 1

    snap_after_copilot = episode_host.client.get(
        f"/api/episode-pipelines/{pid}"
    ).json()["pipeline"]
    s2_copilot = next(
        s for s in snap_after_copilot["backbone_stages"] if s["stage_code"] == "S2"
    )
    assert s2_copilot["version"] == 1
    assert s2_copilot["current_content"] == {}
    assert len(s2_copilot["pending_drafts"]) == 1
    assert (
        s2_copilot["pending_drafts"][0]["content"]["text"] == "synthetic test response"
    )

    # 取消 copilot 以便验证 stage_auto
    assert (
        episode_host.client.post(
            f"/api/episode-pipelines/{pid}/orchestration/cancel",
            json={"reason": "switch-to-stage-auto"},
        ).status_code
        == 200
    )

    # 2) stage_auto 模式经 POST /orchestration/run + 真实 worker.run_once()：自动写回 S2 新版本并停在 waiting_review 门禁
    stage_auto_run = episode_host.client.post(
        f"/api/episode-pipelines/{pid}/orchestration/run",
        json={
            "mode": "stage_auto",
            "action": "generate",
            "target_stage": "S2",
            "user_goal": "单阶段自动生成 S2",
            "provider_id": "fake-provider",
            "model": "fake-model",
        },
    )
    assert stage_auto_run.status_code == 202, stage_auto_run.text
    asyncio.run(episode_host.integration.worker.run_once())
    stage_auto_st = episode_host.client.get(
        f"/api/episode-pipelines/{pid}/orchestration/status"
    ).json()
    assert stage_auto_st["orchestration"]["status"] == "waiting_review"
    assert stage_auto_st["orchestration"]["waiting_gate_stage"] == "S2"
    assert stage_auto_st["runtime"]["run_status"] == "paused"
    snap_after_stage_auto = episode_host.client.get(
        f"/api/episode-pipelines/{pid}"
    ).json()["pipeline"]
    s2_auto = next(
        s for s in snap_after_stage_auto["backbone_stages"] if s["stage_code"] == "S2"
    )
    assert s2_auto["version"] == 2
    assert s2_auto["current_content"]["text"] == "synthetic test response"

    assert (
        episode_host.client.post(
            f"/api/episode-pipelines/{pid}/orchestration/cancel",
            json={"reason": "switch-to-cross-stage"},
        ).status_code
        == 200
    )

    # 3) cross_stage_auto (S1..S4, stop_gates=["S2"]) 经真实 worker：
    #    第一轮推进 S1->S2 在 S2 门禁暂停；经 POST /orchestration/resume 续跑后由真实 worker 完成 S3->S4 并终态收敛释放锁
    cross_run = episode_host.client.post(
        f"/api/episode-pipelines/{pid}/orchestration/run",
        json={
            "mode": "cross_stage_auto",
            "action": "generate",
            "from_stage": "S1",
            "to_stage": "S4",
            "stop_gates": ["S2"],
            "max_model_calls": 8,
            "provider_id": "fake-provider",
            "model": "fake-model",
        },
    )
    assert cross_run.status_code == 202, cross_run.text
    cross_run_id = cross_run.json()["run_id"]
    asyncio.run(episode_host.integration.worker.run_once())
    cross_st = episode_host.client.get(
        f"/api/episode-pipelines/{pid}/orchestration/status"
    ).json()
    assert cross_st["orchestration"]["status"] == "waiting_review"
    assert cross_st["orchestration"]["waiting_gate_stage"] == "S2"
    assert cross_st["orchestration"]["model_calls_used"] == 3
    assert cross_st["runtime"]["run_status"] == "paused"
    assert cross_st["stage_versions"]["S1"] == 2
    assert cross_st["stage_versions"]["S2"] == 3
    assert cross_st["stage_versions"]["S3"] == 1

    # 通过真实 HTTP resume 从 S3 续跑，再由真实 worker 完成 S3->S4 并自动收敛 completed / succeeded
    resume_resp = episode_host.client.post(
        f"/api/episode-pipelines/{pid}/orchestration/resume",
        json={"expected_version": 1, "target_stage": "S3"},
    )
    assert resume_resp.status_code == 200, resume_resp.text
    assert resume_resp.json()["orchestration"]["status"] == "running"
    assert resume_resp.json()["runtime"]["run_status"] == "running"

    asyncio.run(episode_host.integration.worker.run_once())
    completed_st = episode_host.client.get(
        f"/api/episode-pipelines/{pid}/orchestration/status"
    ).json()
    assert completed_st["orchestration"]["status"] == "completed"
    assert completed_st["orchestration"]["active_run_id"] is None
    assert completed_st["stage_versions"]["S3"] == 2
    assert completed_st["stage_versions"]["S4"] == 2
    rt_row = episode_host.integration.read_episode_run_status_row(cross_run_id)
    assert rt_row is not None
    assert rt_row["run_status"] == "succeeded"

    # 4) 终态收敛已自动释放单剧集互斥锁：直接发起下一次 cross_stage_auto 预算上限 max_model_calls=1，
    #    经真实 worker 跑完 S1 后在 S2 前命中 MAX_MODEL_CALLS_REACHED 暂停
    budget_run = episode_host.client.post(
        f"/api/episode-pipelines/{pid}/orchestration/run",
        json={
            "mode": "cross_stage_auto",
            "action": "generate",
            "from_stage": "S1",
            "to_stage": "S4",
            "stop_gates": ["S4"],
            "max_model_calls": 1,
            "provider_id": "fake-provider",
            "model": "fake-model",
        },
    )
    assert budget_run.status_code == 202, budget_run.text
    asyncio.run(episode_host.integration.worker.run_once())
    budget_full = episode_host.client.get(
        f"/api/episode-pipelines/{pid}/orchestration/status"
    ).json()
    budget_status = budget_full["orchestration"]
    assert budget_status["status"] == "paused"
    assert budget_status["error"]["code"] == "MAX_MODEL_CALLS_REACHED"
    assert budget_status["model_calls_used"] == 1
    assert budget_full["runtime"]["run_status"] == "paused"

    assert (
        episode_host.client.post(
            f"/api/episode-pipelines/{pid}/orchestration/cancel",
            json={"reason": "switch-to-bridge-write-review"},
        ).status_code
        == 200
    )

    # 5) 真实 EpisodeRuntimeBridge.write() + review() 路径自动触发 sync_stage_writeback 与门禁停驻
    bridge_run = episode_host.client.post(
        f"/api/episode-pipelines/{pid}/orchestration/run",
        json={
            "mode": "stage_auto",
            "action": "generate",
            "target_stage": "S1",
            "provider_id": "fake-provider",
            "model": "fake-model",
        },
    )
    assert bridge_run.status_code == 202, bridge_run.text
    bridge_run_id = bridge_run.json()["run_id"]
    bridge = episode_host.integration.bridge
    assert bridge is not None

    class _StubPlugin:
        async def create_candidate(self, request, *, runtime_context):
            return ArtifactVersionInput(
                artifact_id=Identifier("art-s1-test"),
                parent_version_id=None,
                content='{"text": "桥接 write() 自动回写 S1 大纲"}',
                metadata={},
                source_refs=[],
                idempotency_key="idem-bridge-s1-1",
            )

        async def review_candidate(self, request, artifact, content, *, runtime_context):
            return ReviewDraft(
                dimension_scores={},
                program_checks=(),
                rule_version=Identifier("rule-v1"),
            )

    async def _fake_stage_request(stage, input_data, *, runtime_context):
        return EpisodeStageRequest(
            run_id=bridge_run_id,
            stage=StageId(stage),
            project_id=episode_host.project_id,
            request_id="req-bridge-test",
            stage_attempt_id="att-bridge-1",
            attempt_number=1,
            artifact_id="art-s1-test",
            user_goal="bridge hook test",
        )

    from gw.agent_runtime.models import CallLimits, ConfigSnapshot, Mode, Version

    real_config_snapshot = ConfigSnapshot(
        schema_version=1,
        config_snapshot_id=Identifier("cfg-test-1"),
        mode=next(iter(Mode)),
        scoring_rule_version=Identifier("rule-v1"),
        model_ref=Identifier("fake-model"),
        prompt_refs=[],
        call_limits=CallLimits(timeout_seconds=30, max_output_tokens=1024),
        effective_from_version=Version(1),
        created_at="2026-12-23T00:00:00Z",
    ).model_dump(mode="json")

    with monkeypatch.context() as mp:
        mp.setattr(bridge, "_stage_request", _fake_stage_request)
        mp.setattr(bridge, "_plugin", lambda _profile: _StubPlugin())
        run_input = {"run_id": bridge_run_id, "config_snapshot": real_config_snapshot}
        asyncio.run(
            bridge.write(
                stage=StageId.outline_characters.value,
                input=run_input,
                runtime_context={},
            )
        )
        asyncio.run(
            bridge.review(
                stage=StageId.outline_characters.value,
                artifact=ArtifactRef.model_construct(
                    artifact_id=Identifier("art-s1-test"),
                ),
                content="{}",
                input=run_input,
                runtime_context={},
            )
        )

    final_snap = episode_host.client.get(f"/api/episode-pipelines/{pid}").json()[
        "pipeline"
    ]
    s1_final = next(
        s for s in final_snap["backbone_stages"] if s["stage_code"] == "S1"
    )
    assert s1_final["current_content"]["text"] == "桥接 write() 自动回写 S1 大纲"
    bridge_orch = episode_host.client.get(
        f"/api/episode-pipelines/{pid}/orchestration/status"
    ).json()["orchestration"]
    assert bridge_orch["status"] == "waiting_review"
    assert bridge_orch["waiting_gate_stage"] == "S1"


def _build_live_worker_harness(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    data_root = tmp_path / "data"
    auth_db = tmp_path / "auth" / "auth.sqlite3"
    video_root = tmp_path / "video"
    monkeypatch.setenv("GW_RUNTIME_MODE", "test")
    monkeypatch.setenv("GW_DATA_DIR", str(data_root))
    monkeypatch.setenv("GW_LOCAL_AUTH_DB", str(auth_db))
    monkeypatch.setenv("GW_VIDEO_DATA_DIR", str(video_root))
    monkeypatch.setenv("GW_AUTH_MODE", "local_account")
    monkeypatch.setenv("GW_DISABLE_AGENT_INTEGRATION", "0")
    monkeypatch.setenv("GW_AGENT_MAX_MODEL_CALLS_PER_RUN", "8")

    from gw.api import routes_projects
    from gw.api.agent_integration import build_agent_integration
    from gw.api.app import create_app
    from gw.core import local_accounts, session
    from gw.core.auth import AuthContext
    from gw.core.runtime_paths import resolve_runtime_paths
    from gw.projects_hub import service as projects_service_module
    from gw.projects_hub.models import ProjectCreateRequest, ProjectType
    from gw.projects_hub.service import ProjectsService, owner_key_for_context

    session.reset_stores()
    principal, session_token = local_accounts.create_first_admin(
        "liveworkerowner", "EpisodeLive2026"
    )
    auth = AuthContext(
        role=principal["role"],
        subject=principal["user_id"],
        mode="local_account",
        identity_domain="local_account",
    )
    projects = ProjectsService(seed_golden_fixture=False, persistent=True)
    monkeypatch.setattr(projects_service_module, "default_projects_service", projects)
    monkeypatch.setattr(routes_projects, "default_projects_service", projects)
    project_name = "后台Worker实测剧集"
    project = projects.create_project(
        ProjectCreateRequest(name=project_name, project_type=ProjectType.FILM),
        owner_key=owner_key_for_context(auth),
    )
    gateway = FakeGateway(calls=[])
    config: dict[str, Any] = {
        "configured": True,
        "default_provider_id": "fake-provider",
        "providers": [
            {
                "provider_id": "fake-provider",
                "configured": True,
                "models": ["fake-model"],
            }
        ],
    }

    def model_resolver(provider_id: str | None, model: str | None) -> Mapping[str, str]:
        selected_provider = provider_id or "fake-provider"
        selected_model = model or "fake-model"
        if selected_provider != "fake-provider" or selected_model != "fake-model":
            raise ValueError("unsupported provider/model")
        return {"provider_id": selected_provider, "model": selected_model}

    integration = build_agent_integration(
        gateway=gateway,
        runtime_paths=resolve_runtime_paths(),
        projects=projects,
        model_resolver=model_resolver,
        configuration_provider=lambda: config,
        start_worker=True,
    )
    integration.worker.poll_seconds = 0.08
    app = create_app(agent_integration_factory=integration)
    return app, integration, projects, project.project_id, project_name, gateway, data_root, session_token


def _wait_for_orchestration_status(
    client: TestClient,
    pipeline_id: str,
    target_statuses: set[str],
    *,
    timeout_sec: float = 5.0,
) -> dict[str, Any]:
    deadline = time.monotonic() + timeout_sec
    last_body: dict[str, Any] = {}
    while time.monotonic() < deadline:
        resp = client.get(f"/api/episode-pipelines/{pipeline_id}/orchestration/status")
        assert resp.status_code == 200, resp.text
        last_body = resp.json()
        if last_body["orchestration"]["status"] in target_statuses:
            return last_body
        time.sleep(0.05)
    raise AssertionError(
        f"Timed out waiting for status in {target_statuses}; last={last_body}"
    )


def test_r3_ma_idle_pipeline_epoch_zero_bridge_writeback(
    episode_host: EpisodeHarness,
):
    """R3/QA M-a：初始 idle pipeline（orchestration_epoch=0）直接调用 sync_stage_writeback 不抛 ValidationError 且不误报过期。"""
    from gw.agent_episode.models import StageId

    pipeline = _create_pipeline(episode_host, episode_code="EP05")
    pid = pipeline["pipeline_id"]
    bridge = episode_host.integration.bridge
    assert bridge is not None

    initial_st = episode_host.client.get(
        f"/api/episode-pipelines/{pid}/orchestration/status"
    ).json()["orchestration"]
    assert initial_st["status"] == "idle"
    assert initial_st["orchestration_epoch"] == 0

    # 1) copilot 模式 epoch=0 写入待采纳草稿
    copilot_wb = bridge.sync_stage_writeback(
        pipeline_id=pid,
        run_id="run-idle-copilot-0",
        agent_stage=StageId.full_script,
        content={"text": "idle 阶段 Copilot 草稿"},
        mode="copilot",
        orchestration_epoch=0,
        diff_summary="idle epoch=0 copilot",
    )
    assert copilot_wb["written"] is True
    assert copilot_wb["writeback_kind"] == "copilot_draft"

    # 2) stage_auto 模式 epoch=0 写入正式版本
    auto_wb = bridge.sync_stage_writeback(
        pipeline_id=pid,
        run_id="run-idle-auto-0",
        agent_stage=StageId.full_script,
        content={"text": "idle 阶段自动写回剧本"},
        mode="stage_auto",
        orchestration_epoch=0,
        summary="idle epoch=0 stage_auto",
    )
    assert auto_wb["written"] is True
    assert auto_wb["writeback_kind"] == "stage_commit"
    assert auto_wb["stage_version"] == 2

    # 3) 错误代际仍必须被围栏拦截
    stale_wb = bridge.sync_stage_writeback(
        pipeline_id=pid,
        run_id="run-idle-stale-99",
        agent_stage=StageId.full_script,
        content={"text": "非法代际覆盖"},
        mode="stage_auto",
        orchestration_epoch=99,
    )
    assert stale_wb["written"] is False
    assert stale_wb["rejected_reason"] == "ORCHESTRATION_EPOCH_STALE"


def test_r3_m1_continuous_model_failure_converges_without_hot_retry_in_live_worker(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    """R3/QA M1：真实后台 worker 循环下模型持续失败必须立即收敛到 paused + error，停止热重试，故障恢复后可续跑完成。"""
    from gw.core import session
    from gw.core.session import session_cookie_name

    (
        app,
        integration,
        projects,
        project_id,
        project_name,
        gateway,
        data_root,
        session_token,
    ) = _build_live_worker_harness(tmp_path, monkeypatch)
    gateway.fail_model_ref = "episode-orchestrator"

    try:
        with TestClient(
            app,
            base_url="http://localhost",
            client=("127.0.0.1", 50000),
            headers={"Origin": "http://localhost"},
        ) as client:
            client.cookies.set(session_cookie_name(), session_token)
            host = EpisodeHarness(
                client=client,
                app=app,
                integration=integration,
                projects=projects,
                project_id=project_id,
                project_name=project_name,
                gateway=gateway,
                data_root=data_root,
            )
            pid = _create_pipeline(host, episode_code="EP06")["pipeline_id"]

            run_resp = client.post(
                f"/api/episode-pipelines/{pid}/orchestration/run",
                json={
                    "mode": "cross_stage_auto",
                    "action": "generate",
                    "from_stage": "S1",
                    "to_stage": "S2",
                    "stop_gates": [],
                    "max_model_calls": 6,
                    "provider_id": "fake-provider",
                    "model": "fake-model",
                },
            )
            assert run_resp.status_code == 202, run_resp.text
            orig_run_id = run_resp.json()["run_id"]

            # 真实后台 worker 自动收敛到 paused + MODEL_INVOCATION_FAILED
            paused_st = _wait_for_orchestration_status(client, pid, {"paused"})
            assert paused_st["orchestration"]["error"] is not None
            assert (
                paused_st["orchestration"]["error"]["code"] == "MODEL_INVOCATION_FAILED"
            )
            assert paused_st["runtime"]["run_status"] == "paused"
            assert paused_st["stage_versions"]["S1"] == 1

            # 持续观察 >6 个后台轮询周期，确认绝无热重试
            calls_at_pause = len(gateway.calls)
            assert calls_at_pause == 1
            time.sleep(0.55)
            assert len(gateway.calls) == calls_at_pause

            # 上游恢复后，调用默认 resume 接同一 run_id 自动跑完至 completed
            gateway.fail_model_ref = None
            resume_resp = client.post(
                f"/api/episode-pipelines/{pid}/orchestration/resume",
                json={"expected_version": 1},
            )
            assert resume_resp.status_code == 200, resume_resp.text
            assert resume_resp.json()["orchestration"]["active_run_id"] == orig_run_id
            assert resume_resp.json()["orchestration"]["error"] is None

            done_st = _wait_for_orchestration_status(client, pid, {"completed"})
            assert done_st["orchestration"]["active_run_id"] is None
            assert done_st["stage_versions"]["S1"] == 2
            assert done_st["stage_versions"]["S2"] == 2
    finally:
        session.reset_stores()


def test_r3_m2_default_resume_after_gate_preserves_manual_edit_and_advances_downstream_in_live_worker(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    """R3/QA M2：门禁停驻后用户手改当前阶段并调用默认 resume（不传 target_stage），必须保留手改且向下游推进。"""
    from gw.core import session
    from gw.core.session import session_cookie_name

    (
        app,
        integration,
        projects,
        project_id,
        project_name,
        gateway,
        data_root,
        session_token,
    ) = _build_live_worker_harness(tmp_path, monkeypatch)

    try:
        with TestClient(
            app,
            base_url="http://localhost",
            client=("127.0.0.1", 50000),
            headers={"Origin": "http://localhost"},
        ) as client:
            client.cookies.set(session_cookie_name(), session_token)
            host = EpisodeHarness(
                client=client,
                app=app,
                integration=integration,
                projects=projects,
                project_id=project_id,
                project_name=project_name,
                gateway=gateway,
                data_root=data_root,
            )
            pid = _create_pipeline(host, episode_code="EP07")["pipeline_id"]

            run_resp = client.post(
                f"/api/episode-pipelines/{pid}/orchestration/run",
                json={
                    "mode": "cross_stage_auto",
                    "action": "generate",
                    "from_stage": "S1",
                    "to_stage": "S4",
                    "stop_gates": ["S2"],
                    "max_model_calls": 8,
                    "provider_id": "fake-provider",
                    "model": "fake-model",
                },
            )
            assert run_resp.status_code == 202, run_resp.text
            orig_run_id = run_resp.json()["run_id"]

            # 真实后台 worker 自动推进 S1->S2 并停驻在 S2 门禁
            gate_st = _wait_for_orchestration_status(client, pid, {"waiting_review"})
            assert gate_st["orchestration"]["waiting_gate_stage"] == "S2"
            assert gate_st["stage_versions"]["S1"] == 2
            assert gate_st["stage_versions"]["S2"] == 2
            assert gate_st["stage_versions"]["S3"] == 1

            # 用户手改 S2 正文至 v3
            marker = "MANUAL_EDIT_MARKER_R3_M2"
            edit_resp = client.put(
                f"/api/episode-pipelines/{pid}/stages/S2",
                json={
                    "expected_version": 2,
                    "content": {"text": f"用户手改正文::{marker}"},
                    "summary": "门禁后人工精修",
                },
            )
            assert edit_resp.status_code == 200, edit_resp.text
            assert edit_resp.json()["stage"]["version"] == 3

            # 携带过期 expected_version=2 必须返回 409 VERSION_CONFLICT
            stale_resume = client.post(
                f"/api/episode-pipelines/{pid}/orchestration/resume",
                json={"expected_version": 2},
            )
            assert stale_resume.status_code == 409
            assert stale_resume.json()["detail"]["code"] == "VERSION_CONFLICT"

            calls_before_resume = len(gateway.calls)
            # 省略 target_stage 默认续跑：必须接同一 run_id、保留 S2 v3 并从 S3 推进至 completed
            resume_resp = client.post(
                f"/api/episode-pipelines/{pid}/orchestration/resume",
                json={"expected_version": 3},
            )
            assert resume_resp.status_code == 200, resume_resp.text
            resumed_orch = resume_resp.json()["orchestration"]
            assert resumed_orch["active_run_id"] == orig_run_id
            assert resumed_orch["current_stage"] == "S3"
            assert resumed_orch["status"] == "running"

            done_st = _wait_for_orchestration_status(client, pid, {"completed"})
            assert done_st["orchestration"]["active_run_id"] is None
            assert done_st["stage_versions"]["S2"] == 3
            assert done_st["stage_versions"]["S3"] == 2
            assert done_st["stage_versions"]["S4"] == 2

            # 验证 S2 用户手改正文未被覆盖，且下游 S3/S4 上游 prompt 均真实携带手改 marker
            pipe_detail = client.get(f"/api/episode-pipelines/{pid}").json()["pipeline"]
            s2_final = next(
                s for s in pipe_detail["backbone_stages"] if s["stage_code"] == "S2"
            )
            assert s2_final["version"] == 3
            assert marker in s2_final["current_content"]["text"]

            downstream_calls = gateway.calls[calls_before_resume:]
            assert len(downstream_calls) == 2
            for req in downstream_calls:
                payload = json.loads(req.messages[0].content)
                assert payload["stage_code"] in {"S3", "S4"}
                assert (
                    marker
                    in payload["episode_backbone_snapshot"]["stages"]["S2"][
                        "current_content"
                    ]["text"]
                )
    finally:
        session.reset_stores()


def test_r4_p1_copilot_pause_adopt_default_resume_completes_without_rerun_in_live_worker(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    """R4 P1-1：Copilot 门禁停驻 -> 暂停 -> 采纳草稿（source=copilot_adopted）-> 默认 resume 必须收敛为 completed 且不重复调模型。"""
    from gw.core import session
    from gw.core.session import session_cookie_name
    from gw.episode_pipeline import repository

    (
        app,
        integration,
        projects,
        project_id,
        project_name,
        gateway,
        data_root,
        session_token,
    ) = _build_live_worker_harness(tmp_path, monkeypatch)

    try:
        with TestClient(
            app,
            base_url="http://localhost",
            client=("127.0.0.1", 50000),
            headers={"Origin": "http://localhost"},
        ) as client:
            client.cookies.set(session_cookie_name(), session_token)
            host = EpisodeHarness(
                client=client,
                app=app,
                integration=integration,
                projects=projects,
                project_id=project_id,
                project_name=project_name,
                gateway=gateway,
                data_root=data_root,
            )
            pid = _create_pipeline(host, episode_code="EP08")["pipeline_id"]

            run_resp = client.post(
                f"/api/episode-pipelines/{pid}/orchestration/run",
                json={
                    "mode": "copilot",
                    "action": "generate",
                    "stage_code": "S1",
                    "max_model_calls": 4,
                    "provider_id": "fake-provider",
                    "model": "fake-model",
                },
            )
            assert run_resp.status_code == 202, run_resp.text
            orig_run_id = run_resp.json()["run_id"]

            gate_st = _wait_for_orchestration_status(client, pid, {"waiting_review"})
            assert gate_st["orchestration"]["waiting_gate_stage"] == "S1"
            assert gate_st["stage_versions"]["S1"] == 1
            calls_after_draft = len(gateway.calls)
            assert calls_after_draft == 1

            # 暂停后再采纳 Copilot 待采纳草稿
            pause_resp = client.post(
                f"/api/episode-pipelines/{pid}/orchestration/pause",
                json={"reason": "review_before_adopt"},
            )
            assert pause_resp.status_code == 200, pause_resp.text
            assert pause_resp.json()["orchestration"]["status"] == "paused"

            pipe_detail = client.get(f"/api/episode-pipelines/{pid}").json()["pipeline"]
            s1_stage = next(
                s for s in pipe_detail["backbone_stages"] if s["stage_code"] == "S1"
            )
            pending_drafts = [
                d for d in s1_stage["pending_drafts"] if d["status"] == "pending"
            ]
            assert len(pending_drafts) == 1
            draft_id = pending_drafts[0]["draft_id"]
            adopted_text = pending_drafts[0]["content"]["text"]

            adopt_resp = client.post(
                f"/api/episode-pipelines/{pid}/stages/S1/drafts/{draft_id}/adopt",
                json={"expected_version": 1},
            )
            assert adopt_resp.status_code == 200, adopt_resp.text
            adopted_stage = adopt_resp.json()["stage"]
            assert adopted_stage["version"] == 2
            latest_source = adopted_stage["versions"][-1]["source"]
            assert latest_source == repository.STAGE_VERSION_SOURCE_COPILOT_ADOPTED
            assert latest_source in repository.USER_CONFIRMED_EDIT_SOURCES

            # 过期版本 resume 仍返回 409 VERSION_CONFLICT
            stale_resume = client.post(
                f"/api/episode-pipelines/{pid}/orchestration/resume",
                json={"expected_version": 1},
            )
            assert stale_resume.status_code == 409
            assert stale_resume.json()["detail"]["code"] == "VERSION_CONFLICT"

            # 默认 resume（省略 target_stage）：S1 为末阶段，应直接收敛为 completed，不重复调模型
            resume_resp = client.post(
                f"/api/episode-pipelines/{pid}/orchestration/resume",
                json={"expected_version": 2},
            )
            assert resume_resp.status_code == 200, resume_resp.text
            resumed_body = resume_resp.json()
            assert resumed_body["orchestration"]["status"] == "completed"
            assert resumed_body["orchestration"]["active_run_id"] is None
            assert resumed_body["runtime"]["run_status"] == "succeeded"

            # 验证 runtime 绑定元数据中的 orchestration_epoch 也同步刷新
            binding = integration.get_episode_orchestration_binding(orig_run_id)
            assert binding is not None
            assert (
                binding["orchestration_epoch"]
                == resumed_body["orchestration"]["orchestration_epoch"]
            )

            # 持续观察多个轮询周期：不得再触发任何额外模型调用，已采纳正文完整保留
            time.sleep(0.45)
            assert len(gateway.calls) == calls_after_draft
            final_pipe = client.get(f"/api/episode-pipelines/{pid}").json()["pipeline"]
            s1_final = next(
                s for s in final_pipe["backbone_stages"] if s["stage_code"] == "S1"
            )
            assert s1_final["version"] == 2
            assert s1_final["current_content"]["text"] == adopted_text
    finally:
        session.reset_stores()


def test_r4_p1_cross_stage_pause_adopt_default_resume_advances_downstream_in_live_worker(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    """R4 P1-1：cross_stage_auto 暂停态采纳遗留 Copilot 草稿后默认 resume，必须保留已采纳内容并直接推进至下游 S2。"""
    from gw.agent_episode.models import StageId
    from gw.core import session
    from gw.core.session import session_cookie_name

    (
        app,
        integration,
        projects,
        project_id,
        project_name,
        gateway,
        data_root,
        session_token,
    ) = _build_live_worker_harness(tmp_path, monkeypatch)

    try:
        with TestClient(
            app,
            base_url="http://localhost",
            client=("127.0.0.1", 50000),
            headers={"Origin": "http://localhost"},
        ) as client:
            client.cookies.set(session_cookie_name(), session_token)
            host = EpisodeHarness(
                client=client,
                app=app,
                integration=integration,
                projects=projects,
                project_id=project_id,
                project_name=project_name,
                gateway=gateway,
                data_root=data_root,
            )
            pid = _create_pipeline(host, episode_code="EP09")["pipeline_id"]

            # 预置一个 S1 待采纳 Copilot 草稿（模拟初始/历史 Copilot 产出）
            adopted_marker = "COPILOT_ADOPTED_MARKER_R4_P1"
            assert integration.bridge is not None
            draft_wb = integration.bridge.sync_stage_writeback(
                pipeline_id=pid,
                run_id="run-pre-copilot",
                agent_stage=StageId.brief,
                content={"text": f"已采纳的 Copilot 大纲::{adopted_marker}"},
                mode="copilot",
                orchestration_epoch=0,
                diff_summary="预置 Copilot 草稿",
            )
            assert draft_wb["written"] is True
            draft_id = draft_wb["draft_id"]

            # 启动 cross_stage_auto S1..S2，首调失败令其停在 S1 paused（v1）
            gateway.fail_model_ref = "episode-orchestrator"
            run_resp = client.post(
                f"/api/episode-pipelines/{pid}/orchestration/run",
                json={
                    "mode": "cross_stage_auto",
                    "action": "generate",
                    "from_stage": "S1",
                    "to_stage": "S2",
                    "stop_gates": [],
                    "max_model_calls": 6,
                    "provider_id": "fake-provider",
                    "model": "fake-model",
                },
            )
            assert run_resp.status_code == 202, run_resp.text
            orig_run_id = run_resp.json()["run_id"]
            _wait_for_orchestration_status(client, pid, {"paused"})

            # 恢复上游并采纳 S1 的 Copilot 草稿（S1: v1 -> v2, source=copilot_adopted）
            gateway.fail_model_ref = None
            adopt_resp = client.post(
                f"/api/episode-pipelines/{pid}/stages/S1/drafts/{draft_id}/adopt",
                json={"expected_version": 1},
            )
            assert adopt_resp.status_code == 200, adopt_resp.text
            assert adopt_resp.json()["stage"]["version"] == 2

            calls_before_resume = len(gateway.calls)
            # 默认 resume（省略 target_stage）：必须保留 S1 v2 已采纳正文并直接从 S2 推进至 completed
            resume_resp = client.post(
                f"/api/episode-pipelines/{pid}/orchestration/resume",
                json={"expected_version": 2},
            )
            assert resume_resp.status_code == 200, resume_resp.text
            resumed_orch = resume_resp.json()["orchestration"]
            assert resumed_orch["active_run_id"] == orig_run_id
            assert resumed_orch["current_stage"] == "S2"
            assert resumed_orch["status"] == "running"

            done_st = _wait_for_orchestration_status(client, pid, {"completed"})
            assert done_st["orchestration"]["active_run_id"] is None
            assert done_st["stage_versions"]["S1"] == 2
            assert done_st["stage_versions"]["S2"] == 2

            # 验证 S1 未被重跑覆盖，且 S2 上游 prompt 携带已采纳的 Copilot 草稿正文
            final_pipe = client.get(f"/api/episode-pipelines/{pid}").json()["pipeline"]
            s1_final = next(
                s for s in final_pipe["backbone_stages"] if s["stage_code"] == "S1"
            )
            assert s1_final["version"] == 2
            assert adopted_marker in s1_final["current_content"]["text"]

            downstream_calls = gateway.calls[calls_before_resume:]
            assert len(downstream_calls) == 1
            s2_payload = json.loads(downstream_calls[0].messages[0].content)
            assert s2_payload["stage_code"] == "S2"
            assert (
                adopted_marker
                in s2_payload["episode_backbone_snapshot"]["stages"]["S1"][
                    "current_content"
                ]["text"]
            )
    finally:
        session.reset_stores()
