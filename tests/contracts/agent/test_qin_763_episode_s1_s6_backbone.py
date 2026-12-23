"""Contract tests for QIN-763: Episode S1-S6 single source of truth & orchestration bridge."""

from __future__ import annotations

import asyncio
from collections.abc import Mapping
from dataclasses import dataclass
import json
import os
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient


@dataclass
class FakeGateway:
    calls: list[Any]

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
    integration: Any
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

    from gw.api.agent_integration import build_agent_integration
    from gw.api.app import create_app
    from gw.core import local_accounts, session
    from gw.core.auth import AuthContext
    from gw.core.runtime_paths import resolve_runtime_paths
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
            integration=integration,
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
