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

"""QIN-766 (#1082) 全局智能体分场景工具闭环与写入/付费 Plan Card 真实服务契约测试。

全量端到端测试均直接调用生产注册的真实读写处理器（不注入假 executor/handler 掩盖生产缺失）：
1. AC1 + P1-2：按页面场景自动切换身份与工具白名单，只读工具真实查询资产库/剧集流水线/运行期数据库/系统设置，
   对不存在/无数据返回真实 404 或空态，越界工具调用严格返回 403 TOOL_OUT_OF_SCOPE；
2. AC2 + P1-1：写入/批量/付费操作严禁直接执行（含 direct_execute=true 拦截），生成 pending 计划卡；
   确认后真实落盘（资产打标/归档、剧集 CAS 改稿、系统设置 CAS 落盘、I2V 门禁校验），重放幂等且写审计；
3. 安全与风险项：跨主体 403 归属隔离、取消后拒绝确认（409）、真实 CAS 409 版本冲突标 failed 且支持安全重试、
   并发确认仅执行一次、`executing` 异常重启自愈为 failed（PLAN_INTERRUPTED_ON_RESTART）且绝不静默重放。
"""

from __future__ import annotations

import asyncio
import json
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from gw.agent_runtime.adapters.global_scoped_tools import (
    GlobalPlanStore,
    GlobalScopedToolService,
)
from gw.agent_runtime.storage.sqlite import SQLiteDatabase
from gw.api.agent_integration import build_agent_integration
from gw.api.app import create_app
from gw.core.errors import CleanroomException


def _build_isolated_app(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    *,
    with_model_resolver: bool = False,
):
    data_root = tmp_path / "data"
    auth_db = tmp_path / "auth" / "auth.sqlite3"
    video_root = tmp_path / "video"
    data_root.mkdir(parents=True, exist_ok=True)
    monkeypatch.setenv("GW_RUNTIME_MODE", "test")
    monkeypatch.setenv("GW_DATA_DIR", str(data_root))
    monkeypatch.setenv("GW_LOCAL_AUTH_DB", str(auth_db))
    monkeypatch.setenv("GW_VIDEO_DATA_DIR", str(video_root))
    monkeypatch.setenv("GW_AUTH_MODE", "local_account")
    monkeypatch.setenv("GW_DISABLE_AGENT_INTEGRATION", "0")

    from gw.core import local_accounts, session

    session.reset_stores()
    _principal_a, token_a = local_accounts.create_first_admin(
        "globalagent_a", "GlobalAgentPass2026!"
    )
    with local_accounts.database() as auth_conn:
        salt = b"0123456789abcdef"
        auth_conn.execute(
            """INSERT INTO local_users (user_id, username, salt, password_hash, role)
               VALUES (?, ?, ?, ?, ?)""",
            (
                "local-editor-b",
                "globalagent_b",
                salt,
                local_accounts.password_hash("GlobalAgentPass2026!", salt),
                "editor",
            ),
        )
        _principal_b, token_b = local_accounts.issue_session_for_user(
            auth_conn, "local-editor-b"
        )

    db = SQLiteDatabase(Path("agent/runtime.sqlite3"), trusted_root=data_root)

    def _factory():
        kwargs: dict[str, object] = {
            "database": db,
            "start_worker": False,
        }
        if with_model_resolver:
            kwargs["model_resolver"] = lambda provider_id=None, model=None: {
                "provider_id": provider_id or "test-provider",
                "model": model or "test-model",
            }
            kwargs["configuration_provider"] = lambda: {
                "configured": True,
                "configuration_status": "configured",
                "ready": True,
                "default_provider_id": "test-provider",
                "default_model": "test-model",
                "providers": [
                    {
                        "provider_id": "test-provider",
                        "configured": True,
                        "models": ["test-model"],
                    }
                ],
            }
        return build_agent_integration(**kwargs)

    app = create_app(agent_integration_factory=_factory)
    tokens = {"editor-a": token_a, "editor-b": token_b}
    return app, db, tokens


def _headers(tokens: dict[str, str], actor: str = "editor-a") -> dict[str, str]:
    from gw.core.session import SESSION_COOKIE_NAME

    return {
        "Cookie": f"{SESSION_COOKIE_NAME}={tokens[actor]}",
        "Origin": "http://testserver",
    }


def _create_real_project(client: TestClient, tokens: dict[str, str], title: str = "QIN766测试剧") -> str:
    resp = client.post(
        "/api/asset-registry/projects",
        headers=_headers(tokens, "editor-a"),
        json={"name": title, "project_type": "series"},
    )
    assert resp.status_code in (200, 201), resp.text
    body = resp.json()
    proj = body.get("project") or {}
    pid = str(body.get("project_id") or proj.get("project_id") or proj.get("id") or body.get("id") or "")
    assert pid and pid != "None", f"unexpected project response: {body}"
    return pid


def test_ac1_real_read_handlers_and_tool_scoping(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """AC1 + P1-2：分场景自动切换身份与工具白名单，只读工具真实查库且空态/404 诚实返回，越界工具被 403 拦截。"""
    app, db, tokens = _build_isolated_app(tmp_path, monkeypatch)

    with TestClient(app) as client:
        from gw.asset_registry import repository as asset_repo
        from gw.episode_pipeline import repository as ep_repo

        # 1) 真实登记一条资产
        asset_repo.register_asset_record(
            "ast-real-01",
            "夜雨长街参考图",
            "image",
            metadata={"source": "test"},
        )

        # 资产页只读检索：命中真实资产记录
        r_assets = client.post(
            "/api/chat/agent",
            headers=_headers(tokens, "editor-a"),
            json={
                "message": "帮我搜一下夜雨长街参考素材",
                "stream": False,
                "context": {"page": "资产库", "selectedAssetIds": ["ast-real-01"]},
                "tool_arguments": {"query": "夜雨长街"},
            },
        )
        assert r_assets.status_code == 200
        body_assets = r_assets.json()
        assert body_assets["persona"]["id"] == "asset_steward"
        assert body_assets["mode"] == "read_only"
        assert body_assets["selected_tool"] == "asset_search"
        assert body_assets["plan_card"] is None
        assert "asset_search" in body_assets["scoped_tools"]
        assert "task_status_inspect" in body_assets["always_on_tools"]
        assert body_assets["result_cards"][0]["found"] is True
        assert any(
            item["id"] == "ast-real-01" and "夜雨长街" in item["label"]
            for item in body_assets["result_cards"][0]["items"]
        )

        # 资产页检索不存在关键词：必须返回真实空态 found=False
        r_assets_empty = client.post(
            "/api/chat/agent",
            headers=_headers(tokens, "editor-a"),
            json={
                "message": "搜一下不存在的素材",
                "stream": False,
                "context": {"page": "资产库"},
                "explicit_tool": "asset_search",
                "tool_arguments": {"query": "绝无此素材XYZ999"},
            },
        )
        assert r_assets_empty.status_code == 200
        assert r_assets_empty.json()["result_cards"][0]["found"] is False
        assert r_assets_empty.json()["result_cards"][0]["items"] == []

        # 资产元数据查看：真实存在的素材返回真实元数据；不存在的素材必须返回 404
        r_meta_ok = client.post(
            "/api/chat/agent",
            headers=_headers(tokens, "editor-a"),
            json={
                "message": "查看素材元数据",
                "stream": False,
                "context": {"page": "资产库", "selectedAssetIds": ["ast-real-01"]},
                "explicit_tool": "asset_inspect_metadata",
            },
        )
        assert r_meta_ok.status_code == 200
        assert r_meta_ok.json()["result_cards"][0]["metadata"]["name"] == "夜雨长街参考图"

        r_meta_404 = client.post(
            "/api/chat/agent",
            headers=_headers(tokens, "editor-a"),
            json={
                "message": "查看不存在素材元数据",
                "stream": False,
                "context": {"page": "资产库"},
                "explicit_tool": "asset_inspect_metadata",
                "tool_arguments": {"asset_id": "ast-missing-404"},
            },
        )
        assert r_meta_404.status_code == 404

        # 资产页越界请求制片/剧集工具 -> 403 TOOL_OUT_OF_SCOPE
        r_oos = client.post(
            "/api/chat/agent",
            headers=_headers(tokens, "editor-a"),
            json={
                "message": "帮我执行这个操作",
                "stream": False,
                "context": {"page": "资产库"},
                "explicit_tool": "episode_start_orchestration_plan",
            },
        )
        assert r_oos.status_code == 403
        assert r_oos.json()["detail"]["code"] == "TOOL_OUT_OF_SCOPE"

        # 2) 创建真实项目与剧集流水线 -> 制片页只读审阅读到真实流水线版本与内容
        project_id = _create_real_project(client, tokens)
        created_ep = ep_repo.create_pipeline(
            {"project_id": project_id, "title": "第一集·雨夜", "episode_code": "EP01"}
        )
        pipeline_id = str(created_ep.get("pipeline_id") or (created_ep.get("pipeline") or {}).get("pipeline_id"))

        r_prod = client.post(
            "/api/chat/agent",
            headers=_headers(tokens, "editor-a"),
            json={
                "message": "帮我审阅当前剧本节奏并给建议",
                "stream": False,
                "context": {
                    "page": "制片中心",
                    "projectId": project_id,
                    "episodeId": "EP01",
                    "stage": "S2",
                },
            },
        )
        assert r_prod.status_code == 200
        body_prod = r_prod.json()
        assert body_prod["persona"]["id"] in {"director", "screenwriter"}
        assert body_prod["mode"] == "read_only"
        assert body_prod["result_cards"][0]["found"] is True
        assert body_prod["result_cards"][0]["pipeline_id"] == pipeline_id
        assert body_prod["result_cards"][0]["stage_code"] == "S2"

        # 不存在的项目查询剧集审阅 -> 真实空态 found=False
        r_prod_empty = client.post(
            "/api/chat/agent",
            headers=_headers(tokens, "editor-a"),
            json={
                "message": "审阅剧本",
                "stream": False,
                "context": {"page": "制片中心", "projectId": "proj-nonexistent"},
                "explicit_tool": "episode_review_script",
            },
        )
        assert r_prod_empty.status_code == 200
        assert r_prod_empty.json()["result_cards"][0]["found"] is False

        # 3) 在 runtime.sqlite3 写入真实失败 run 与报错 event -> 任意页常驻 task_status_inspect 检出真实错误原因
        with db.connect() as conn:
            conn.execute(
                "INSERT INTO runs (run_id, project_id, version, run_json, state_json) VALUES (?, ?, ?, ?, ?)",
                (
                    "run-real-fail-01",
                    project_id,
                    1,
                    json.dumps({"run_id": "run-real-fail-01", "status": "failed"}),
                    "{}",
                ),
            )
            conn.execute(
                "INSERT INTO events (run_id, event_seq, event_id, event_json) VALUES (?, ?, ?, ?)",
                (
                    "run-real-fail-01",
                    1,
                    "ev-fail-01",
                    json.dumps(
                        {
                            "event_type": "run.failed",
                            "payload": {
                                "error_message": "模型额度不足，路径 C:\\secret\\key.txt 已拦截"
                            },
                        }
                    ),
                ),
            )

        r_task = client.post(
            "/api/chat/agent",
            headers=_headers(tokens, "editor-a"),
            json={
                "message": "查询后台任务进度并解释报错原因",
                "stream": False,
                "context": {"page": "项目中心", "projectId": project_id},
            },
        )
        assert r_task.status_code == 200
        task_card = r_task.json()["result_cards"][0]
        assert task_card["found"] is True
        assert task_card["failed_count"] >= 1
        matched_run = next(i for i in task_card["items"] if i["id"] == "run-real-fail-01")
        assert matched_run["status"] == "failed"
        assert "模型额度不足" in (matched_run["error_reason"] or "")
        assert "C:\\secret" not in (matched_run["error_reason"] or "")

        # 4) 全局帮助与设置只读查询返回真实设置快照
        r_help = client.post(
            "/api/chat/agent",
            headers=_headers(tokens, "editor-a"),
            json={
                "message": "工作台设置在哪里",
                "stream": False,
                "context": {"page": "项目中心"},
                "explicit_tool": "workbench_help_and_settings",
            },
        )
        assert r_help.status_code == 200
        help_card = r_help.json()["result_cards"][0]
        assert "agent_execution" in help_card["settings_snapshot"]
        assert "chat_generation" in help_card["settings_snapshot"]


def test_ac2_real_write_executors_and_idempotent_confirm_with_audit(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """AC2 + P1-1：不注入任何假 executor，验证资产打标/归档与系统设置确认后真实落盘、重放幂等与审计留痕。"""
    app, _, tokens = _build_isolated_app(tmp_path, monkeypatch)

    with TestClient(app) as client:
        from gw.asset_registry import repository as asset_repo
        from gw.settings.service import AgentExecutionSettingsService

        # 登记两条真实资产
        asset_repo.register_asset_record("ast-tag-1", "角色立绘A", "image")
        asset_repo.register_asset_record("ast-tag-2", "场景原画B", "image")

        # 1) 显式绕过计划卡 direct_execute=true 必须被 403 PLAN_CONFIRMATION_REQUIRED 拦下，真实资产无任何标签写入
        r_direct = client.post(
            "/api/chat/agent",
            headers=_headers(tokens, "editor-a"),
            json={
                "message": "给已选素材批量打标签",
                "stream": False,
                "direct_execute": True,
                "context": {"page": "资产库", "selectedAssetIds": ["ast-tag-1", "ast-tag-2"]},
                "tool_arguments": {"tags": ["未确认标签"]},
            },
        )
        assert r_direct.status_code == 403
        assert r_direct.json()["detail"]["code"] == "PLAN_CONFIRMATION_REQUIRED"
        assert asset_repo.get_asset("ast-tag-1").get("tags") == []

        # 2) 正常发起批量打标 -> 生成 pending 计划卡，此时真实资产库仍零写入
        r_plan = client.post(
            "/api/chat/agent",
            headers=_headers(tokens, "editor-a"),
            json={
                "message": "给当前已选素材批量打标签",
                "stream": False,
                "context": {"page": "资产库", "selectedAssetIds": ["ast-tag-1", "ast-tag-2"]},
                "tool_arguments": {"tags": ["主角", "夜戏"]},
            },
        )
        assert r_plan.status_code == 200
        plan = r_plan.json()["plan_card"]
        plan_id = plan["plan_id"]
        assert plan["status"] == "pending"
        assert plan["affected_count"] == 2
        assert asset_repo.get_asset("ast-tag-1").get("tags") == []

        # 3) 点击「确认执行」-> 真实调用 asset_repo.add_tags 落盘
        r_confirm_1 = client.post(
            f"/api/agent/global/plans/{plan_id}/confirm",
            headers=_headers(tokens, "editor-a"),
            json={},
        )
        assert r_confirm_1.status_code == 200
        c1 = r_confirm_1.json()
        assert c1["status"] == "executed"
        assert c1["idempotent_replay"] is False
        assert c1["receipt"]["refresh_scope"] == "assets"

        # 复查真实资产库：两条资产均已真正写入「主角」「夜戏」标签
        raw_reg = asset_repo.state().read()
        tag_id_to_name = {tid: t["name"] for tid, t in raw_reg.get("tags", {}).items()}
        for aid in ("ast-tag-1", "ast-tag-2"):
            rec = asset_repo.get_asset(aid)
            tag_names = {
                t["name"] if isinstance(t, dict) else tag_id_to_name.get(str(t), str(t))
                for t in rec.get("tags", [])
            }
            assert {"主角", "夜戏"}.issubset(tag_names)

        # 4) 重复点击确认 -> 幂等返回原回执并记录 duplicate_confirm_blocked 审计
        r_confirm_2 = client.post(
            f"/api/agent/global/plans/{plan_id}/confirm",
            headers=_headers(tokens, "editor-a"),
            json={},
        )
        assert r_confirm_2.status_code == 200
        assert r_confirm_2.json()["idempotent_replay"] is True
        event_types = [ev["event_type"] for ev in r_confirm_2.json()["audit_events"]]
        assert "created" in event_types
        assert "confirm_started" in event_types
        assert "executed" in event_types
        assert "duplicate_confirm_blocked" in event_types

        # 5) 批量归档真实落盘
        r_org_plan = client.post(
            "/api/chat/agent",
            headers=_headers(tokens, "editor-a"),
            json={
                "message": "归档已选素材",
                "stream": False,
                "context": {"page": "资产库", "selectedAssetIds": ["ast-tag-2"]},
                "explicit_tool": "asset_batch_organize_plan",
                "tool_arguments": {"operation": "archive"},
            },
        )
        assert r_org_plan.status_code == 200
        org_plan_id = r_org_plan.json()["plan_card"]["plan_id"]
        assert asset_repo.get_asset("ast-tag-2")["archived"] is False

        r_org_confirm = client.post(
            f"/api/agent/global/plans/{org_plan_id}/confirm",
            headers=_headers(tokens, "editor-a"),
            json={},
        )
        assert r_org_confirm.status_code == 200
        assert asset_repo.get_asset("ast-tag-2")["archived"] is True

        # 6) 系统设置修改真实 CAS 落盘
        set_svc = AgentExecutionSettingsService()
        before_cfg = set_svc.get_snapshot()
        before_ver = int(before_cfg["revision"])
        r_set_plan = client.post(
            "/api/chat/agent",
            headers=_headers(tokens, "editor-a"),
            json={
                "message": "把智能体调用上限调整到 42",
                "stream": False,
                "context": {"page": "设置", "expectedVersion": before_ver},
                "explicit_tool": "settings_update_plan",
                "tool_arguments": {"max_model_calls_per_run": 42},
            },
        )
        assert r_set_plan.status_code == 200
        set_plan_id = r_set_plan.json()["plan_card"]["plan_id"]
        r_set_confirm = client.post(
            f"/api/agent/global/plans/{set_plan_id}/confirm",
            headers=_headers(tokens, "editor-a"),
            json={},
        )
        assert r_set_confirm.status_code == 200
        after_cfg = set_svc.get_snapshot()
        assert after_cfg["max_model_calls_per_run"] == 42
        assert after_cfg["revision"] == before_ver + 1


def test_real_episode_cas_409_safe_retry_ownership_cancel_and_i2v_gate(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """不注入假 executor：验证真实剧集 CAS 409 冲突与安全重试、跨主体 403、取消作废及 I2V 门禁 fail-closed。"""
    app, _, tokens = _build_isolated_app(tmp_path, monkeypatch)

    with TestClient(app) as client:
        from gw.episode_pipeline import repository as ep_repo
        from gw.episode_pipeline import service as ep_svc

        project_id = _create_real_project(client, tokens, title="CAS真实测试剧")
        created = ep_repo.create_pipeline(
            {"project_id": project_id, "title": "第二集·对峙", "episode_code": "EP02"}
        )
        pipeline_id = str(created.get("pipeline_id") or (created.get("pipeline") or {}).get("pipeline_id"))
        initial_stage = ep_repo.get_backbone_stage(pipeline_id, "S2")["stage"]
        v0 = int(initial_stage["version"])

        # 先外部推进一次正式版本（v0 -> v1），使计划卡携带的 v0 成为陈旧版本
        bumped = ep_svc.update_stage_content(
            pipeline_id,
            "S2",
            content={"dialogue": "外部已保存的新版台词"},
            expected_version=v0,
            summary="外部并发编辑",
        )
        latest_ver = int(bumped["stage"]["version"])
        assert latest_ver == v0 + 1

        # 创建改台词计划卡（携带旧版本 v0）
        r1 = client.post(
            "/api/chat/agent",
            headers=_headers(tokens, "editor-a"),
            json={
                "message": "按批注改台词并保存正式版",
                "stream": False,
                "context": {
                    "page": "制片中心",
                    "projectId": project_id,
                    "episodeId": "EP02",
                    "stage": "S2",
                    "expectedVersion": v0,
                },
                "tool_arguments": {
                    "pipeline_id": pipeline_id,
                    "dialogue": "计划卡确认后的终版台词",
                },
            },
        )
        assert r1.status_code == 200
        plan_id = r1.json()["plan_card"]["plan_id"]

        # PM 安全补强 1：跨主体 GET / confirm / cancel 一律 403 拒绝
        assert (
            client.get(
                f"/api/agent/global/plans/{plan_id}", headers=_headers(tokens, "editor-b")
            ).status_code
            == 403
        )
        assert (
            client.post(
                f"/api/agent/global/plans/{plan_id}/confirm",
                headers=_headers(tokens, "editor-b"),
                json={},
            ).status_code
            == 403
        )
        assert (
            client.post(
                f"/api/agent/global/plans/{plan_id}/cancel",
                headers=_headers(tokens, "editor-b"),
                json={},
            ).status_code
            == 403
        )

        # 确认触发真实 ep_svc.update_stage_content 的 409 VERSION_CONFLICT -> 必须标为 failed，不得误标 executed
        r_conflict = client.post(
            f"/api/agent/global/plans/{plan_id}/confirm",
            headers=_headers(tokens, "editor-a"),
            json={},
        )
        assert r_conflict.status_code == 409, r_conflict.text
        assert r_conflict.json()["detail"]["code"] == "VERSION_CONFLICT"

        r_read_failed = client.get(
            f"/api/agent/global/plans/{plan_id}", headers=_headers(tokens, "editor-a")
        )
        assert r_read_failed.status_code == 200
        assert r_read_failed.json()["status"] == "failed"

        # 携带最新 expected_version 安全重试 -> 成功落盘到真实剧集 S2
        r_retry = client.post(
            f"/api/agent/global/plans/{plan_id}/confirm",
            headers=_headers(tokens, "editor-a"),
            json={"retry": True, "expected_version": latest_ver},
        )
        assert r_retry.status_code == 200
        assert r_retry.json()["status"] == "executed"
        persisted_stage = ep_repo.get_backbone_stage(pipeline_id, "S2")["stage"]
        assert persisted_stage["version"] == latest_ver + 1
        assert persisted_stage["current_content"]["dialogue"] == "计划卡确认后的终版台词"

        # I2V 付费计划卡：未配置视频 Provider 时经真实 pipeline_tools 门禁与 video_tasks 校验 fail-closed（绝不返回伪造成功回执）
        r_i2v_plan = client.post(
            "/api/chat/agent",
            headers=_headers(tokens, "editor-a"),
            json={
                "message": "提交图生视频渲染",
                "stream": False,
                "context": {
                    "page": "制片中心",
                    "projectId": project_id,
                    "episodeId": "EP02",
                },
                "explicit_tool": "i2v_submit_plan",
                "tool_arguments": {
                    "provider_id": "unconfigured-video-provider",
                    "model": "seedance-1",
                    "prompt": "雨夜长镜头推进",
                    "duration": 5,
                    "aspect_ratio": "16:9",
                    "production_context": {
                        "project_id": project_id,
                        "canvas_id": "canvas-1",
                        "entity_id": "shot-1",
                    },
                },
            },
        )
        assert r_i2v_plan.status_code == 200
        i2v_plan_id = r_i2v_plan.json()["plan_card"]["plan_id"]
        r_i2v_confirm = client.post(
            f"/api/agent/global/plans/{i2v_plan_id}/confirm",
            headers=_headers(tokens, "editor-a"),
            json={},
        )
        assert r_i2v_confirm.status_code >= 400
        r_i2v_state = client.get(
            f"/api/agent/global/plans/{i2v_plan_id}", headers=_headers(tokens, "editor-a")
        )
        assert r_i2v_state.json()["status"] == "failed"

        # 取消作废后再次确认必须返回 409 PLAN_CANCELLED
        r_cancel_plan = client.post(
            "/api/chat/agent",
            headers=_headers(tokens, "editor-a"),
            json={
                "message": "批量整理已选素材",
                "stream": False,
                "context": {"page": "资产库", "selectedAssetIds": ["ast-9"]},
            },
        )
        cancel_plan_id = r_cancel_plan.json()["plan_card"]["plan_id"]
        r_cancel = client.post(
            f"/api/agent/global/plans/{cancel_plan_id}/cancel",
            headers=_headers(tokens, "editor-a"),
            json={"reason": "用户主动取消"},
        )
        assert r_cancel.status_code == 200
        assert r_cancel.json()["status"] == "cancelled"

        r_after_cancel = client.post(
            f"/api/agent/global/plans/{cancel_plan_id}/confirm",
            headers=_headers(tokens, "editor-a"),
            json={},
        )
        assert r_after_cancel.status_code == 409
        assert r_after_cancel.json()["detail"]["code"] == "PLAN_CANCELLED"


def test_concurrency_single_execution_unregistered_fail_closed_and_restart_recovery(
    tmp_path: Path,
) -> None:
    """并发确认仅执行一次、未注册执行器 fail-closed、过期拒绝、以及 executing 异常重启自愈（PM 安全补强 2）。"""
    db = SQLiteDatabase(Path("agent/runtime.sqlite3"), trusted_root=tmp_path)
    now_box = {"now": datetime(2026, 12, 24, 12, 0, 0, tzinfo=timezone.utc)}

    store = GlobalPlanStore(db, clock=lambda: now_box["now"])
    bare_service = GlobalScopedToolService(store)

    # 1) 未注册真实执行器/读处理器时必须 fail-closed（501），绝不返回占位成功回执
    with pytest.raises(CleanroomException) as read_exc:
        bare_service.handle_chat(
            message="搜素材",
            context={"page": "资产库"},
            session_id="sess-bare",
            actor_id="editor-a",
            owner_key="owner-a",
            explicit_tool="asset_search",
        )
    assert read_exc.value.status_code == 501
    assert read_exc.value.code == "READ_HANDLER_NOT_CONFIGURED"

    bare_plan = store.create_plan(
        session_id="sess-bare",
        actor_id="editor-a",
        owner_key="owner-a",
        persona_id="asset_steward",
        tool_name="asset_batch_tag_plan",
        action_kind="batch",
        summary="未注册执行器测试",
        target_summary={"scope": "assets"},
        affected_count=1,
        target_version=1,
        estimated_model_calls=0,
        payload={},
    )
    with pytest.raises(CleanroomException) as exec_exc:
        asyncio.run(
            bare_service.confirm_plan(
                bare_plan["plan_id"], owner_key="owner-a", actor_id="editor-a"
            )
        )
    assert exec_exc.value.status_code == 501
    assert exec_exc.value.code == "PLAN_EXECUTOR_NOT_CONFIGURED"

    # 2) 并发确认仅执行一次（第二路获 409 PLAN_ALREADY_EXECUTING）
    plan_concurrent = store.create_plan(
        session_id="sess-1",
        actor_id="editor-a",
        owner_key="owner-a",
        persona_id="asset_steward",
        tool_name="asset_batch_tag_plan",
        action_kind="batch",
        summary="并发确认防重测试",
        target_summary={"scope": "assets", "asset_ids": ["a1"]},
        affected_count=1,
        target_version=1,
        estimated_model_calls=0,
        payload={},
    )

    exec_count = {"n": 0}

    async def _slow_executor(_plan: dict[str, Any]) -> dict[str, Any]:
        exec_count["n"] += 1
        await asyncio.sleep(0.08)
        return {"summary": "并发执行完成"}

    async def _run_race():
        t1 = asyncio.create_task(
            store.confirm_and_execute_plan(
                plan_concurrent["plan_id"],
                owner_key="owner-a",
                actor_id="editor-a",
                executor=_slow_executor,
            )
        )
        await asyncio.sleep(0.01)
        t2 = asyncio.create_task(
            store.confirm_and_execute_plan(
                plan_concurrent["plan_id"],
                owner_key="owner-a",
                actor_id="editor-a",
                executor=_slow_executor,
            )
        )
        return await asyncio.gather(t1, t2, return_exceptions=True)

    r1, r2 = asyncio.run(_run_race())
    assert exec_count["n"] == 1
    assert isinstance(r1, dict) and r1["status"] == "executed"
    assert isinstance(r2, CleanroomException) and r2.status_code == 409
    assert r2.code == "PLAN_ALREADY_EXECUTING"

    # 3) 超时过期计划卡拒绝确认（409 PLAN_EXPIRED）
    plan_exp = store.create_plan(
        session_id="sess-2",
        actor_id="editor-a",
        owner_key="owner-a",
        persona_id="director",
        tool_name="i2v_submit_plan",
        action_kind="paid",
        summary="超时过期计划测试",
        target_summary={"scope": "production"},
        affected_count=1,
        target_version=1,
        estimated_model_calls=1,
        payload={},
        ttl_seconds=60,
    )
    now_box["now"] = now_box["now"] + timedelta(seconds=120)
    with pytest.raises(CleanroomException) as exc_exp:
        asyncio.run(
            store.confirm_and_execute_plan(
                plan_exp["plan_id"],
                owner_key="owner-a",
                actor_id="editor-a",
                executor=_slow_executor,
            )
        )
    assert exc_exp.value.status_code == 409
    assert exc_exp.value.code == "PLAN_EXPIRED"

    # 4) PM 安全补强 2：executing 异常重启自愈（不静默重放、不永久卡死）
    plan_stuck = store.create_plan(
        session_id="sess-3",
        actor_id="editor-a",
        owner_key="owner-a",
        persona_id="director",
        tool_name="episode_patch_dialogue_plan",
        action_kind="write",
        summary="模拟进程崩溃残留 executing",
        target_summary={"scope": "production"},
        affected_count=1,
        target_version=2,
        estimated_model_calls=1,
        payload={},
    )
    with db.connect() as conn:
        conn.execute(
            "UPDATE global_agent_plans SET status = 'executing' WHERE plan_id = ?",
            (plan_stuck["plan_id"],),
        )

    store_restarted = GlobalPlanStore(db, clock=lambda: now_box["now"])
    reconciled = store_restarted.reconcile_on_startup()
    assert reconciled["healed_executing"] == 1

    recovered = store_restarted.get_plan(plan_stuck["plan_id"], owner_key="owner-a")
    assert recovered["status"] == "failed"
    assert recovered["error_code"] == "PLAN_INTERRUPTED_ON_RESTART"
    assert any(
        ev["event_type"] == "interrupted_on_restart" for ev in recovered["audit_events"]
    )


def test_r2_p1_1_real_drawer_payload_without_tool_arguments_or_expected_version(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """R2 P1-1：严格模拟真实前端抽屉请求体（不传 tool_arguments、不传 explicit_tool、不传 expectedVersion）。"""
    app, _, tokens = _build_isolated_app(tmp_path, monkeypatch)

    with TestClient(app) as client:
        from gw.asset_registry import repository as asset_repo
        from gw.episode_pipeline import repository as ep_repo
        from gw.settings.service import AgentExecutionSettingsService

        # 1) 资产批量打标：仅传自然语言 + selectedAssetIds，自动提取标签与注册表 revision 并真实落盘
        asset_repo.register_asset_record(
            asset_id="ast-nl-1",
            name="赛博立绘",
            kind="image",
        )
        r_tag = client.post(
            "/api/chat/agent",
            headers=_headers(tokens, "editor-a"),
            json={
                "message": "给选中素材打上「赛博夜雨」标签",
                "stream": False,
                "session_id": "sess-drawer-nl-1",
                "context": {"page": "资产页", "selectedAssetIds": ["ast-nl-1"]},
            },
        )
        assert r_tag.status_code == 200, r_tag.text
        tag_plan = r_tag.json()["plan_card"]
        assert tag_plan["tool_name"] == "asset_batch_tag_plan"
        assert isinstance(tag_plan["target_version"], int) and tag_plan["target_version"] >= 1
        r_tag_confirm = client.post(
            f"/api/agent/global/plans/{tag_plan['plan_id']}/confirm",
            headers=_headers(tokens, "editor-a"),
            json={},
        )
        assert r_tag_confirm.status_code == 200, r_tag_confirm.text
        assert r_tag_confirm.json()["status"] == "executed"
        snap = asset_repo.state().read()
        tag_map = snap.get("tags") or {}
        resolved_names = [
            (tag_map.get(t) or {}).get("name", t) if isinstance(tag_map.get(t), dict) else t
            for t in (asset_repo.get_asset("ast-nl-1").get("tags") or [])
        ]
        assert "赛博夜雨" in resolved_names

        # 2) 系统设置修改：仅传自然语言 + 设置页上下文，自动回填 revision 并落盘
        set_svc = AgentExecutionSettingsService()
        before_rev = int(set_svc.get_snapshot()["revision"])
        r_set = client.post(
            "/api/chat/agent",
            headers=_headers(tokens, "editor-a"),
            json={
                "message": "把智能体调用上限调整到 55",
                "stream": False,
                "session_id": "sess-drawer-nl-2",
                "context": {"page": "设置页"},
            },
        )
        assert r_set.status_code == 200, r_set.text
        set_plan = r_set.json()["plan_card"]
        assert set_plan["tool_name"] == "settings_update_plan"
        assert set_plan["target_version"] == before_rev
        r_set_confirm = client.post(
            f"/api/agent/global/plans/{set_plan['plan_id']}/confirm",
            headers=_headers(tokens, "editor-a"),
            json={},
        )
        assert r_set_confirm.status_code == 200, r_set_confirm.text
        after_cfg = set_svc.get_snapshot()
        assert after_cfg["max_model_calls_per_run"] == 55
        assert after_cfg["revision"] == before_rev + 1

        # 3) 剧集改台词：仅传自然语言 + 制片页上下文（无 expectedVersion / pipeline_id），自动解析并 CAS 落盘
        project_id = _create_real_project(client, tokens, title="真实抽屉改稿测试剧")
        created_ep = ep_repo.create_pipeline(
            {"project_id": project_id, "title": "第三集·启程", "episode_code": "EP03"}
        )
        pipeline_id = str(created_ep["pipeline_id"])
        s2_v0 = int(ep_repo.get_backbone_stage(pipeline_id, "S2")["stage"]["version"])

        r_ep = client.post(
            "/api/chat/agent",
            headers=_headers(tokens, "editor-a"),
            json={
                "message": "按批注把台词改成「雨停之后再出发」",
                "stream": False,
                "session_id": "sess-drawer-nl-3",
                "context": {
                    "page": "制片页",
                    "projectId": project_id,
                    "episodeId": "EP03",
                    "stage": "S2",
                },
            },
        )
        assert r_ep.status_code == 200, r_ep.text
        ep_plan = r_ep.json()["plan_card"]
        assert ep_plan["tool_name"] == "episode_patch_dialogue_plan"
        assert ep_plan["target_version"] == s2_v0
        r_ep_confirm = client.post(
            f"/api/agent/global/plans/{ep_plan['plan_id']}/confirm",
            headers=_headers(tokens, "editor-a"),
            json={},
        )
        assert r_ep_confirm.status_code == 200, r_ep_confirm.text
        s2_after = ep_repo.get_backbone_stage(pipeline_id, "S2")["stage"]
        assert s2_after["version"] == s2_v0 + 1
        assert s2_after["current_content"]["dialogue"] == "雨停之后再出发"


def test_r2_p1_2_episode_start_orchestration_stage_mapping_cas_and_flat_receipt(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """R2 P1-2：验证 episode_start_orchestration_plan 的 S3 阶段映射、CAS 409 冲突阻断与平铺 run_id/job_id 回执。"""
    app, db, tokens = _build_isolated_app(tmp_path, monkeypatch, with_model_resolver=True)

    with TestClient(app) as client:
        from gw.episode_pipeline import repository as ep_repo
        from gw.episode_pipeline import service as ep_svc

        project_id = _create_real_project(client, tokens, title="托管阶段与CAS测试剧")
        created_ep = ep_repo.create_pipeline(
            {"project_id": project_id, "title": "第四集·追击", "episode_code": "EP04"}
        )
        pipeline_id = str(created_ep["pipeline_id"])
        s3_v0 = int(ep_repo.get_backbone_stage(pipeline_id, "S3")["stage"]["version"])

        # 真实抽屉请求（无 tool_arguments、无 expectedVersion），上下文 stage=S3
        r_plan = client.post(
            "/api/chat/agent",
            headers=_headers(tokens, "editor-a"),
            json={
                "message": "发起 S3 单阶段托管",
                "stream": False,
                "session_id": "sess-orch-s3",
                "context": {
                    "page": "制片页",
                    "projectId": project_id,
                    "episodeId": "EP04",
                    "stage": "S3",
                },
            },
        )
        assert r_plan.status_code == 200, r_plan.text
        plan_card = r_plan.json()["plan_card"]
        assert plan_card["tool_name"] == "episode_start_orchestration_plan"
        assert plan_card["target_version"] == s3_v0
        assert plan_card["target_summary"]["stage"] == "S3"
        plan_id = plan_card["plan_id"]

        # 外部推进 S3 版本（s3_v0 -> s3_v0 + 1），旧计划确认必须 409 VERSION_CONFLICT 且不得启动托管
        bumped = ep_svc.update_stage_content(
            pipeline_id,
            "S3",
            content={"storyboard_note": "外部已更新分镜"},
            expected_version=s3_v0,
            summary="外部并发推进 S3",
        )
        s3_v1 = int(bumped["stage"]["version"])
        assert s3_v1 == s3_v0 + 1

        r_conflict = client.post(
            f"/api/agent/global/plans/{plan_id}/confirm",
            headers=_headers(tokens, "editor-a"),
            json={},
        )
        assert r_conflict.status_code == 409, r_conflict.text
        assert r_conflict.json()["detail"]["code"] == "VERSION_CONFLICT"

        # 携带最新 expected_version 安全重试 -> 真正调用 start_episode_orchestration，stage_range=['S3'] 且回执含非空 run_id/job_id
        r_retry = client.post(
            f"/api/agent/global/plans/{plan_id}/confirm",
            headers=_headers(tokens, "editor-a"),
            json={"retry": True, "expected_version": s3_v1},
        )
        assert r_retry.status_code == 200, r_retry.text
        body = r_retry.json()
        assert body["status"] == "executed"
        receipt = body["receipt"]
        assert receipt["stage_range"] == ["S3"]
        assert isinstance(receipt["run_id"], str) and len(receipt["run_id"]) > 0
        assert isinstance(receipt["job_id"], str) and len(receipt["job_id"]) > 0
        assert "run=-" not in receipt["summary"]
        assert "S3" in receipt["summary"]

        # 验证 run_id 真实写入 runtime.sqlite3
        with db.connect() as conn:
            run_row = conn.execute(
                "SELECT run_id FROM runs WHERE run_id = ?", (receipt["run_id"],)
            ).fetchone()
        assert run_row is not None


def test_r2_p1_3_batch_delete_and_batch_move_atomic_cas_and_rollback(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """R2 P1-3：验证多素材批量删除推进 revision 无自冲突、陈旧版本 409 零部分删除、逐素材独立 version 批量移动与冲突零部分移动。"""
    app, _, tokens = _build_isolated_app(tmp_path, monkeypatch)

    with TestClient(app) as client:
        from gw.asset_registry import repository as asset_repo

        target_project_id = _create_real_project(client, tokens, title="批量移动目标剧")

        # 1) 多素材批量删除：两个素材连续移入回收站成功（不会在第二个素材自触发 409）
        for aid in ("ast-del-1", "ast-del-2"):
            asset_repo.register_asset_record(asset_id=aid, name=f"待删素材{aid}", kind="image")
        r_del_plan = client.post(
            "/api/chat/agent",
            headers=_headers(tokens, "editor-a"),
            json={
                "message": "批量删除选中素材移入回收站",
                "stream": False,
                "session_id": "sess-batch-del",
                "context": {"page": "资产页", "selectedAssetIds": ["ast-del-1", "ast-del-2"]},
            },
        )
        assert r_del_plan.status_code == 200, r_del_plan.text
        del_plan_id = r_del_plan.json()["plan_card"]["plan_id"]
        r_del_confirm = client.post(
            f"/api/agent/global/plans/{del_plan_id}/confirm",
            headers=_headers(tokens, "editor-a"),
            json={},
        )
        assert r_del_confirm.status_code == 200, r_del_confirm.text
        assert r_del_confirm.json()["status"] == "executed"
        snap_after_del = asset_repo.state().read()
        assert "ast-del-1" not in snap_after_del["assets"]
        assert "ast-del-2" not in snap_after_del["assets"]

        # 2) 陈旧版本批量删除：外部推进注册表 revision 后确认 -> 409 VERSION_CONFLICT 且零部分删除
        for aid in ("ast-del-3", "ast-del-4"):
            asset_repo.register_asset_record(asset_id=aid, name=f"保底素材{aid}", kind="image")
        r_del_stale_plan = client.post(
            "/api/chat/agent",
            headers=_headers(tokens, "editor-a"),
            json={
                "message": "删除这两个素材",
                "stream": False,
                "session_id": "sess-batch-del-stale",
                "context": {"page": "资产页", "selectedAssetIds": ["ast-del-3", "ast-del-4"]},
            },
        )
        stale_del_id = r_del_stale_plan.json()["plan_card"]["plan_id"]
        # 外部注册一个无关素材，推进注册表 revision
        asset_repo.register_asset_record(asset_id="ast-bump-rev", name="推进版本", kind="image")
        r_del_stale_confirm = client.post(
            f"/api/agent/global/plans/{stale_del_id}/confirm",
            headers=_headers(tokens, "editor-a"),
            json={},
        )
        assert r_del_stale_confirm.status_code == 409, r_del_stale_confirm.text
        snap_still = asset_repo.state().read()
        assert "ast-del-3" in snap_still["assets"]
        assert "ast-del-4" in snap_still["assets"]

        # 3) 多素材批量移动（两个素材各自 version 不同：v1 vs v2）：计划卡自动收集逐素材 version 并整批成功
        for aid in ("ast-mv-1", "ast-mv-2"):
            asset_repo.register_asset_record(asset_id=aid, name=f"待移素材{aid}", kind="image")

        def _bump_mv2(raw: dict) -> None:
            raw["assets"]["ast-mv-2"]["version"] = 2

        asset_repo.state().mutate(_bump_mv2)

        r_mv_plan = client.post(
            "/api/chat/agent",
            headers=_headers(tokens, "editor-a"),
            json={
                "message": f"把选中素材移动到项目 {target_project_id}",
                "stream": False,
                "session_id": "sess-batch-mv",
                "context": {"page": "资产页", "selectedAssetIds": ["ast-mv-1", "ast-mv-2"]},
            },
        )
        assert r_mv_plan.status_code == 200, r_mv_plan.text
        mv_plan_id = r_mv_plan.json()["plan_card"]["plan_id"]
        r_mv_confirm = client.post(
            f"/api/agent/global/plans/{mv_plan_id}/confirm",
            headers=_headers(tokens, "editor-a"),
            json={},
        )
        assert r_mv_confirm.status_code == 200, r_mv_confirm.text
        assert r_mv_confirm.json()["receipt"]["operation"] == "move_to_project", r_mv_confirm.json()
        snap_after_mv = asset_repo.state().read()["assets"]
        assert snap_after_mv["ast-mv-1"]["project_id"] == target_project_id
        assert snap_after_mv["ast-mv-2"]["project_id"] == target_project_id

        # 4) 批量移动版本冲突：仅第二个素材被外部修改 -> 409 VERSION_CONFLICT 且第一个素材零部分移动
        for aid in ("ast-mv-3", "ast-mv-4"):
            asset_repo.register_asset_record(asset_id=aid, name=f"冲突素材{aid}", kind="image")
        r_mv_conflict_plan = client.post(
            "/api/chat/agent",
            headers=_headers(tokens, "editor-a"),
            json={
                "message": f"把选中素材归入项目 {target_project_id}",
                "stream": False,
                "session_id": "sess-batch-mv-conflict",
                "context": {"page": "资产页", "selectedAssetIds": ["ast-mv-3", "ast-mv-4"]},
            },
        )
        mv_conflict_id = r_mv_conflict_plan.json()["plan_card"]["plan_id"]

        def _bump_mv4(raw: dict) -> None:
            raw["assets"]["ast-mv-4"]["version"] = 3

        asset_repo.state().mutate(_bump_mv4)

        r_mv_conflict_confirm = client.post(
            f"/api/agent/global/plans/{mv_conflict_id}/confirm",
            headers=_headers(tokens, "editor-a"),
            json={},
        )
        assert r_mv_conflict_confirm.status_code == 409, r_mv_conflict_confirm.text
        assert not asset_repo.get_asset("ast-mv-3").get("project_id")
        assert not asset_repo.get_asset("ast-mv-4").get("project_id")

        # 5) R3 P2-1：409 冲突后携带最新 current_version=3 安全重试，整批移动成功
        r_mv_retry = client.post(
            f"/api/agent/global/plans/{mv_conflict_id}/confirm",
            headers=_headers(tokens, "editor-a"),
            json={"retry": True, "expected_version": 3},
        )
        assert r_mv_retry.status_code == 200, r_mv_retry.text
        snap_after_retry = asset_repo.state().read()["assets"]
        assert snap_after_retry["ast-mv-3"]["project_id"] == target_project_id
        assert snap_after_retry["ast-mv-4"]["project_id"] == target_project_id


def test_r3_p1_1_batch_delete_mid_flight_failure_rollback_and_routing_guard(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """R3 P1-1 & P2-2：批量删除第 2 项中途失败时，按实时 revision 完整回滚第 1 项；「删除标签」不误路由到删除素材。"""
    app, _, tokens = _build_isolated_app(tmp_path, monkeypatch)
    from gw.asset_registry import repository as asset_repo

    with TestClient(app) as client:
        for aid in ("ast-rb-1", "ast-rb-2"):
            asset_repo.register_asset_record(asset_id=aid, name=f"回滚素材{aid}", kind="image")

        r_plan = client.post(
            "/api/chat/agent",
            headers=_headers(tokens, "editor-a"),
            json={
                "message": "批量删除选中素材移入回收站",
                "stream": False,
                "session_id": "sess-r3-rb",
                "context": {"page": "资产页", "selectedAssetIds": ["ast-rb-1", "ast-rb-2"]},
            },
        )
        assert r_plan.status_code == 200, r_plan.text
        plan_id = r_plan.json()["plan_card"]["plan_id"]

        # 模拟第 1 个素材真实删除成功后，第 2 个素材中途抛出异常
        real_delete = asset_repo.delete_asset

        def _fail_on_second(asset_id: str, expected_version=None, *, context=None):
            if asset_id == "ast-rb-2":
                raise CleanroomException(500, "SIMULATED_SECOND_DELETE_FAIL", "模拟第二个素材删除中断")
            return real_delete(asset_id, expected_version, context=context)

        monkeypatch.setattr(asset_repo, "delete_asset", _fail_on_second)

        r_confirm = client.post(
            f"/api/agent/global/plans/{plan_id}/confirm",
            headers=_headers(tokens, "editor-a"),
            json={},
        )
        assert r_confirm.status_code == 500, r_confirm.text

        # 计划状态为 failed，且第 1 个素材已从回收站按实时 revision 完整恢复，零残留删除
        r_state = client.get(
            f"/api/agent/global/plans/{plan_id}", headers=_headers(tokens, "editor-a")
        )
        assert r_state.status_code == 200
        assert r_state.json()["status"] == "failed"

        snap = asset_repo.state().read()
        assert "ast-rb-1" in snap["assets"], "第 1 个已删素材必须被完整回滚恢复到 assets"
        assert "ast-rb-2" in snap["assets"], "第 2 个素材必须仍在 assets"
        remaining_recycle = [
            e for e in snap.get("recycle_bin", {}).values() if e.get("asset_id") in {"ast-rb-1", "ast-rb-2"}
        ]
        assert remaining_recycle == [], f"回收站不得残留已回滚条目：{remaining_recycle}"

        # R3 P2-2 反例：资产页输入「删除标签」不得误路由到素材删除计划 asset_batch_organize_plan
        r_tag_del = client.post(
            "/api/chat/agent",
            headers=_headers(tokens, "editor-a"),
            json={
                "message": "帮我删除标签「旧草稿」",
                "stream": False,
                "session_id": "sess-r3-tag-guard",
                "context": {"page": "资产页", "selectedAssetIds": ["ast-rb-1"]},
            },
        )
        assert r_tag_del.status_code == 200, r_tag_del.text
        plan_card = r_tag_del.json().get("plan_card")
        assert not (
            isinstance(plan_card, dict) and plan_card.get("tool_name") == "asset_batch_organize_plan"
        ), f"「删除标签」不得误命中素材删除计划：{plan_card}"


def test_r3_p1_2_i2v_real_drawer_payload_auto_resolves_provider_and_confirms(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """R3 P1-2：真实抽屉 I2V 请求（不传 tool_arguments / provider_id / model）自动解析已配置视频 Provider 并确认成功。"""
    monkeypatch.setenv("GW_VIDEO_TEST_KEY", "test-video-secret-do-not-log")
    monkeypatch.setenv(
        "GW_PROVIDER_RUNTIME_JSON",
        json.dumps(
            {
                "video-test": {
                    "base_url": "https://video.example.invalid/v1",
                    "api_key_env": "GW_VIDEO_TEST_KEY",
                    "models": ["video-test-model"],
                    "default_model": "video-test-model",
                    "video_protocol": "newapi_video",
                }
            }
        ),
    )

    app, _, tokens = _build_isolated_app(tmp_path, monkeypatch)
    from gw.asset_registry import repository as asset_repo
    from gw.god_canvas.models import CanvasCreateRequest
    from gw.god_canvas.service import default_god_canvas_service
    from gw.video_tasks.service import get_video_service

    with TestClient(app) as client:
        # 1) 创建真实项目、画布、实体并绑定视频项目归属，屏蔽后台外部网络调度
        project_id = _create_real_project(client, tokens, title="R3 I2V 真实抽屉项目")

        entity_id = "ent-r3-i2v-shot-1"

        def _seed_entity(raw: dict) -> None:
            raw.setdefault("project_entities", {})[entity_id] = {
                "entity_id": entity_id,
                "project_id": project_id,
                "kind": "shot",
            }

        asset_repo.state().mutate(_seed_entity)
        canvas = default_god_canvas_service.create_canvas(
            CanvasCreateRequest(project_id=project_id, name="主画布"),
            owner_key="editor-a",
        )
        video_svc = get_video_service()
        # 绑定视频服务项目归属（匹配 editor-a 的真实 owner_key）
        source_owner = video_svc._project_source_owner_key(project_id)
        video_svc.store.register_project_owner(project_id, source_owner, source_owner)
        monkeypatch.setattr(video_svc, "schedule", lambda _job_id: None)

        # 2) 严格模拟真实抽屉载荷：仅 message / stream / session_id / context，不传 tool_arguments / explicit_tool
        r_plan = client.post(
            "/api/chat/agent",
            headers=_headers(tokens, "editor-a"),
            json={
                "message": "帮我用图生视频生成这段雨夜霓虹追逐镜头",
                "stream": False,
                "session_id": "sess-r3-i2v-real",
                "context": {
                    "page": "制片页",
                    "route": "/static/pages/production.html",
                    "projectId": project_id,
                    "episodeId": "ep-01",
                    "selectedNodeIds": [entity_id],
                },
            },
        )
        assert r_plan.status_code == 200, r_plan.text
        plan_card = r_plan.json()["plan_card"]
        assert plan_card["tool_name"] == "i2v_submit_plan"
        plan_args = plan_card["payload"]["arguments"]
        assert plan_args["provider_id"] == "video-test"
        assert plan_args["model"] == "video-test-model"
        assert plan_args["production_context"]["project_id"] == project_id
        assert plan_args["production_context"]["canvas_id"] == canvas.canvas_id
        assert plan_args["production_context"]["entity_id"] == entity_id

        # 3) 点击确认 -> 真实进入 VideoTaskService.create_generation 并落库返回 job_id
        r_confirm = client.post(
            f"/api/agent/global/plans/{plan_card['plan_id']}/confirm",
            headers=_headers(tokens, "editor-a"),
            json={},
        )
        assert r_confirm.status_code == 200, r_confirm.text
        confirmed = r_confirm.json()
        assert confirmed["status"] == "executed"
        job_id = confirmed["receipt"]["job_id"]
        assert job_id
        stored_job = video_svc.store.get_by_id(job_id)
        assert stored_job is not None
        assert stored_job["provider_id"] == "video-test"
        assert stored_job["model"] == "video-test-model"
