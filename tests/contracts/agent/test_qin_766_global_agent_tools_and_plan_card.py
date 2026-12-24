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

"""QIN-766 (#1082) 全局智能体分场景工具闭环与写入/付费确认计划卡契约测试。"""

from __future__ import annotations

import asyncio
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from gw.agent_runtime.adapters.global_scoped_tools import (
    GlobalPlanStore,
    enforce_read_only_direct_execution,
)
from gw.agent_runtime.storage.sqlite import SQLiteDatabase
from gw.api.agent_integration import build_agent_integration
from gw.api.app import create_app
from gw.core.errors import CleanroomException, VersionConflictException


def _build_isolated_app(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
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
        return build_agent_integration(
            database=db,
            start_worker=False,
        )

    app = create_app(agent_integration_factory=_factory)
    tokens = {"editor-a": token_a, "editor-b": token_b}
    return app, db, tokens


def _headers(tokens: dict[str, str], actor: str = "editor-a") -> dict[str, str]:
    from gw.core.session import SESSION_COOKIE_NAME

    return {
        "Cookie": f"{SESSION_COOKIE_NAME}={tokens[actor]}",
        "Origin": "http://testserver",
    }


def test_ac1_scene_scoping_and_read_only_result_cards(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """AC1 + AC2：按页面场景自动切换身份与工具白名单，只读直出 Result Card，越界工具被拦截。"""
    app, _, tokens = _build_isolated_app(tmp_path, monkeypatch)
    with TestClient(app) as client:
        # 1. 资产页 -> 资产管家（只读搜素材直出 Result Card）
        r_assets = client.post(
            "/api/chat/agent",
            headers=_headers(tokens),
            json={
                "message": "帮我搜索角色立绘素材",
                "stream": False,
                "session_id": "sess-qin-766-assets",
                "context": {
                    "page": "资产库",
                    "projectId": "proj-1",
                    "selectedAssetIds": ["ast-001", "ast-002"],
                },
            },
        )
        assert r_assets.status_code == 200
        body_assets = r_assets.json()
        assert body_assets["persona"]["id"] == "asset_steward"
        assert "asset_search" in body_assets["scoped_tools"]
        assert "episode_patch_dialogue_plan" not in body_assets["mounted_tools"]
        assert "task_status_inspect" in body_assets["always_on_tools"]
        assert body_assets["mode"] == "read_only"
        assert body_assets["plan_card"] is None
        assert len(body_assets["result_cards"]) == 1
        assert body_assets["result_cards"][0]["actions"]

        # 2. 制片页 -> 编导/分镜副驾驶（只读审剧本直出 Result Card）
        r_prod = client.post(
            "/api/chat/agent",
            headers=_headers(tokens),
            json={
                "message": "帮我审剧本并检查节奏问题",
                "stream": False,
                "session_id": "sess-qin-766-prod",
                "context": {
                    "page": "制片中心",
                    "projectId": "proj-1",
                    "episodeId": "EP01",
                    "stage": "S2",
                },
            },
        )
        assert r_prod.status_code == 200
        body_prod = r_prod.json()
        assert body_prod["persona"]["id"] in {"director", "screenwriter"}
        assert "episode_review_script" in body_prod["scoped_tools"]
        assert "asset_batch_tag_plan" not in body_prod["mounted_tools"]
        assert body_prod["mode"] == "read_only"
        assert len(body_prod["result_cards"]) == 1

        # 3. 任意页常驻：任务值班员与向导
        r_help = client.post(
            "/api/chat/agent",
            headers=_headers(tokens),
            json={
                "message": "后台任务进度和报错原因怎么看？",
                "stream": False,
                "session_id": "sess-qin-766-task",
                "context": {"page": "首页", "activeTaskIds": ["job-101"]},
            },
        )
        assert r_help.status_code == 200
        assert r_help.json()["selected_tool"] == "task_status_inspect"
        assert r_help.json()["result_cards"][0]["actions"][0]["href"] == "/static/pages/collab.html"

        # 4. Tool Scoping 越界显式调用被拒绝（在资产页强行请求剧集改写工具）
        r_oob = client.post(
            "/api/chat/agent",
            headers=_headers(tokens),
            json={
                "message": "强行改剧本",
                "stream": False,
                "context": {"page": "资产库"},
                "tool_name": "episode_patch_dialogue_plan",
            },
        )
        assert r_oob.status_code == 403
        assert r_oob.json()["detail"]["code"] == "TOOL_OUT_OF_SCOPE"


def test_ac2_write_requires_plan_card_and_idempotent_confirm_with_audit(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """AC2：写入/批量/付费严禁直接落盘，确认后仅执行一次并落盘审计，重放幂等。"""
    app, _, tokens = _build_isolated_app(tmp_path, monkeypatch)
    executed_calls: list[dict[str, Any]] = []

    with TestClient(app) as client:
        integration = app.state.agent_integration

        def _fake_batch_tag(plan: dict[str, Any]) -> dict[str, Any]:
            executed_calls.append(plan)
            return {
                "summary": f"已为 {plan['affected_count']} 项素材写入标签",
                "trace_href": "/static/pages/assets.html?batch=done",
                "refresh_scope": "assets",
                "affected_ids": ["ast-001", "ast-002"],
            }

        integration.global_tool_service.register_write_executor(
            "asset_batch_tag_plan", _fake_batch_tag
        )

        # 未确认直接执行必须被硬门禁拦截
        r_direct = client.post(
            "/api/chat/agent",
            headers=_headers(tokens),
            json={
                "message": "帮我给已选素材批量打标",
                "stream": False,
                "context": {"page": "资产库", "selectedAssetIds": ["ast-001", "ast-002"]},
                "direct_execute": True,
            },
        )
        assert r_direct.status_code == 403
        assert r_direct.json()["detail"]["code"] == "PLAN_CONFIRMATION_REQUIRED"
        assert len(executed_calls) == 0

        # 正常请求返回 pending Plan Card，绝不直接落盘
        r_plan = client.post(
            "/api/chat/agent",
            headers=_headers(tokens),
            json={
                "message": "帮我给已选素材批量打标",
                "stream": False,
                "session_id": "sess-plan-1",
                "context": {"page": "资产库", "selectedAssetIds": ["ast-001", "ast-002"]},
            },
        )
        assert r_plan.status_code == 200
        data = r_plan.json()
        assert data["mode"] == "plan_confirmation_required"
        plan = data["plan_card"]
        assert plan["status"] == "pending"
        assert plan["plan_id"].startswith("plan-")
        assert plan["affected_count"] == 2
        assert plan["estimated_model_calls"] == 0
        assert len(executed_calls) == 0

        plan_id = plan["plan_id"]

        # 首次确认执行
        r_confirm = client.post(
            f"/api/agent/global/plans/{plan_id}/confirm",
            headers=_headers(tokens),
            json={},
        )
        assert r_confirm.status_code == 200
        confirmed = r_confirm.json()
        assert confirmed["status"] == "executed"
        assert confirmed["idempotent_replay"] is False
        assert confirmed["receipt"]["refresh_scope"] == "assets"
        assert len(executed_calls) == 1

        # 重复确认返回幂等回执，不二次触发底层写入
        r_replay = client.post(
            f"/api/agent/global/plans/{plan_id}/confirm",
            headers=_headers(tokens),
            json={},
        )
        assert r_replay.status_code == 200
        replayed = r_replay.json()
        assert replayed["status"] == "executed"
        assert replayed["idempotent_replay"] is True
        assert len(executed_calls) == 1

        event_types = [e["event_type"] for e in replayed["audit_events"]]
        assert "created" in event_types
        assert "confirm_started" in event_types
        assert "executed" in event_types
        assert "duplicate_confirm_blocked" in event_types


def test_cancel_ownership_409_conflict_and_safe_retry(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """验证取消作废、跨主体 403 越权防护、409 版本冲突不误标成功及安全重试。"""
    app, _, tokens = _build_isolated_app(tmp_path, monkeypatch)
    attempts = {"count": 0}

    with TestClient(app) as client:
        integration = app.state.agent_integration

        def _cas_dialogue_writer(plan: dict[str, Any]) -> dict[str, Any]:
            attempts["count"] += 1
            ver = plan.get("target_version")
            if ver != 3:
                raise VersionConflictException(
                    int(ver or 0), 3, "目标剧集版本已更新，请基于 v3 重试"
                )
            return {"summary": "已按 v3 写入正式台词", "trace_href": "/static/pages/production.html"}

        integration.global_tool_service.register_write_executor(
            "episode_patch_dialogue_plan", _cas_dialogue_writer
        )

        # 创建计划卡（owner = editor-a，带旧版本 v2）
        r1 = client.post(
            "/api/chat/agent",
            headers=_headers(tokens, "editor-a"),
            json={
                "message": "按批注改台词并保存正式版",
                "stream": False,
                "context": {
                    "page": "制片中心",
                    "projectId": "proj-1",
                    "episodeId": "EP02",
                    "stage": "S2",
                    "expectedVersion": 2,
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

        # 确认触发 409 VERSION_CONFLICT -> 必须标为 failed，不得误标为 executed
        r_conflict = client.post(
            f"/api/agent/global/plans/{plan_id}/confirm",
            headers=_headers(tokens, "editor-a"),
            json={},
        )
        assert r_conflict.status_code == 409
        assert r_conflict.json()["detail"]["code"] == "VERSION_CONFLICT"

        r_read_failed = client.get(
            f"/api/agent/global/plans/{plan_id}", headers=_headers(tokens, "editor-a")
        )
        assert r_read_failed.status_code == 200
        assert r_read_failed.json()["status"] == "failed"

        # 携带最新 expected_version=3 安全重试成功
        r_retry = client.post(
            f"/api/agent/global/plans/{plan_id}/confirm",
            headers=_headers(tokens, "editor-a"),
            json={"retry": True, "expected_version": 3},
        )
        assert r_retry.status_code == 200
        assert r_retry.json()["status"] == "executed"
        assert attempts["count"] == 2

        # 另建一张计划卡测试取消作废
        r2 = client.post(
            "/api/chat/agent",
            headers=_headers(tokens, "editor-a"),
            json={
                "message": "帮我发起跨阶段托管",
                "stream": False,
                "context": {"page": "制片中心", "projectId": "proj-1", "episodeId": "EP02"},
            },
        )
        cancel_plan_id = r2.json()["plan_card"]["plan_id"]
        r_cancel = client.post(
            f"/api/agent/global/plans/{cancel_plan_id}/cancel",
            headers=_headers(tokens, "editor-a"),
            json={"reason": "暂不执行"},
        )
        assert r_cancel.status_code == 200
        assert r_cancel.json()["status"] == "cancelled"

        # 取消后再次确认必须被拒绝（409 PLAN_CANCELLED）
        r_after_cancel = client.post(
            f"/api/agent/global/plans/{cancel_plan_id}/confirm",
            headers=_headers(tokens, "editor-a"),
            json={},
        )
        assert r_after_cancel.status_code == 409
        assert r_after_cancel.json()["detail"]["code"] == "PLAN_CANCELLED"


def test_concurrency_single_execution_and_restart_recovery(tmp_path: Path) -> None:
    """验证并发确认仅执行一次、重启后 executing 自愈收敛为 failed、过期 pending 自动失效。"""
    db = SQLiteDatabase(Path("agent/runtime.sqlite3"), trusted_root=tmp_path)
    base_time = datetime(2026, 12, 24, 9, 0, 0, tzinfo=timezone.utc)
    now_ref = {"t": base_time}
    store = GlobalPlanStore(db, default_ttl_seconds=60, clock=lambda: now_ref["t"])

    # 1. 并发确认仅执行一次
    plan = store.create_plan(
        session_id="s-conc",
        actor_id="actor-1",
        owner_key="owner-1",
        persona_id="director",
        tool_name="i2v_submit_plan",
        action_kind="paid",
        summary="并发测试 I2V 付费任务",
        target_summary={"scope": "episode"},
        affected_count=1,
        target_version=1,
        estimated_model_calls=1,
        payload={"trace_href": "/static/pages/production.html"},
    )
    run_counter = {"n": 0}
    gate = asyncio.Event()

    async def _slow_exec(_p: dict[str, Any]) -> dict[str, Any]:
        run_counter["n"] += 1
        await gate.wait()
        return {"summary": "done"}

    async def _run_concurrent() -> tuple[Any, Any]:
        t1 = asyncio.create_task(
            store.confirm_and_execute_plan(
                plan["plan_id"],
                owner_key="owner-1",
                actor_id="actor-1",
                executor=_slow_exec,
            )
        )
        await asyncio.sleep(0.02)
        t2 = asyncio.create_task(
            store.confirm_and_execute_plan(
                plan["plan_id"],
                owner_key="owner-1",
                actor_id="actor-1",
                executor=_slow_exec,
            )
        )
        await asyncio.sleep(0.02)
        gate.set()
        return await asyncio.gather(t1, t2, return_exceptions=True)

    res1, res2 = asyncio.run(_run_concurrent())
    assert run_counter["n"] == 1
    assert isinstance(res1, dict) and res1["status"] == "executed"
    assert isinstance(res2, CleanroomException) and res2.status_code == 409
    assert res2.code == "PLAN_ALREADY_EXECUTING"

    # 2. PM 安全补强 2：模拟服务在 executing 期间异常重启 + 过期未确认计划
    stale_exec_plan = store.create_plan(
        session_id="s-crash",
        actor_id="actor-1",
        owner_key="owner-1",
        persona_id="director",
        tool_name="episode_start_orchestration_plan",
        action_kind="paid",
        summary="崩溃遗留 executing 测试",
        target_summary={"scope": "episode"},
        affected_count=1,
        target_version=1,
        estimated_model_calls=3,
        payload={},
    )
    expired_plan = store.create_plan(
        session_id="s-exp",
        actor_id="actor-1",
        owner_key="owner-1",
        persona_id="asset_steward",
        tool_name="asset_batch_tag_plan",
        action_kind="batch",
        summary="过期未确认测试",
        target_summary={"scope": "assets"},
        affected_count=3,
        target_version=None,
        estimated_model_calls=0,
        payload={},
        ttl_seconds=30,
    )
    with db.connect() as conn:
        conn.execute(
            "UPDATE global_agent_plans SET status = 'executing' WHERE plan_id = ?",
            (stale_exec_plan["plan_id"],),
        )
        conn.commit()

    # 模拟重启：新建 store 实例（_inflight_plans 为空）且时间推进 120 秒
    now_ref["t"] = base_time + timedelta(seconds=120)
    restarted_store = GlobalPlanStore(db, clock=lambda: now_ref["t"])
    summary = restarted_store.reconcile_on_startup()
    assert summary["healed_executing"] == 1
    assert summary["expired_pending"] == 1

    healed = restarted_store.get_plan(stale_exec_plan["plan_id"], owner_key="owner-1")
    assert healed["status"] == "failed"
    assert healed["error_code"] == "PLAN_INTERRUPTED_ON_RESTART"
    assert any(
        e["event_type"] == "interrupted_on_restart" for e in healed["audit_events"]
    )

    exp = restarted_store.get_plan(expired_plan["plan_id"], owner_key="owner-1")
    assert exp["status"] == "expired"
    assert exp["error_code"] == "PLAN_EXPIRED"
    with pytest.raises(CleanroomException) as exc_info:
        asyncio.run(
            restarted_store.confirm_and_execute_plan(
                expired_plan["plan_id"],
                owner_key="owner-1",
                actor_id="actor-1",
                executor=lambda _p: {"summary": "should-not-run"},
            )
        )
    assert exc_info.value.code == "PLAN_EXPIRED"

    # 硬门禁辅助函数同样直接拦截写入工具
    with pytest.raises(CleanroomException) as direct_exc:
        enforce_read_only_direct_execution(
            "i2v_submit_plan", plan_store=restarted_store, actor_id="actor-1"
        )
    assert direct_exc.value.code == "PLAN_CONFIRMATION_REQUIRED"
