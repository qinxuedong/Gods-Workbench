"""QIN-750: 六阶段规划器 capability enum 约束、提示词一致性与 fail-closed 契约测试。"""

from __future__ import annotations

import json
from dataclasses import dataclass, field
from datetime import UTC, datetime
from hashlib import sha256
from pathlib import Path
from typing import Any

import pytest

from gw.agent_episode.prompts import (
    ORCHESTRATOR_BODY,
    ORCHESTRATOR_TEMPLATE,
)
from gw.agent_episode.runtime_bridge import (
    EpisodeOrchestrator,
    EpisodePromptRepository,
)
from gw.agent_runtime.models import (
    CallLimits,
    ConfigSnapshot,
    FinishReason,
    Identifier,
    MessageRole,
    Mode,
    ModelCapabilities,
    ModelInvocationRequest,
    ModelInvocationResult,
    StageId,
)


def _make_config_snapshot() -> ConfigSnapshot:
    return ConfigSnapshot(
        schema_version=1,
        config_snapshot_id=Identifier("cfg-qin-750"),
        mode=Mode.approval,
        scoring_rule_version=Identifier("1"),
        model_ref=Identifier("provider:test-model"),
        prompt_refs=[],
        call_limits=CallLimits(max_output_tokens=1024, timeout_seconds=30),
        effective_from_version=1,
        created_at=datetime.now(UTC),
    )


def _build_runtime_context(
    response_content: str,
    captured: list[ModelInvocationRequest],
) -> dict[str, Any]:
    config = _make_config_snapshot()

    async def dispatch_model(
        role: str,
        request: ModelInvocationRequest,
        format_repair: bool = False,
    ) -> ModelInvocationResult:
        captured.append(request)
        return ModelInvocationResult(
            content=response_content,
            tool_calls=[],
            finish_reason=FinishReason.stop,
            upstream_request_id=None,
            usage=None,
            usage_unavailable_reason=None,
        )

    async def assert_dispatch_allowed(role: str) -> None:
        return None

    return {
        "config_snapshot": config,
        "call_limits": config.call_limits,
        "dispatch_model": dispatch_model,
        "assert_dispatch_allowed": assert_dispatch_allowed,
    }


@pytest.mark.anyio
async def test_qin_750_planner_schema_constrains_capability_enum_and_accepts_valid_role() -> None:
    """AC1 + AC3: available_roles 非空时 output_schema 约束 capability enum，合法 role 放行。"""
    orchestrator = EpisodeOrchestrator()
    captured: list[ModelInvocationRequest] = []
    ctx = _build_runtime_context(
        json.dumps(
            {
                "action": "create",
                "capability": "writer",
                "target_stage": "brief",
                "question": None,
            }
        ),
        captured,
    )

    proposal = await orchestrator(
        stage="brief",
        input={
            "registered_capabilities": [
                {"role": "writer", "description": "Registered stage-writing capability"},
                {"role": "reviewer", "description": "Registered stage-reviewing capability"},
            ]
        },
        runtime_context=ctx,
    )

    assert len(captured) == 1
    schema = captured[0].output_schema
    assert schema is not None
    assert schema["additionalProperties"] is False
    assert schema["properties"]["capability"] == {
        "type": ["string", "null"],
        "enum": ["reviewer", "writer", None],
    }
    assert schema["properties"]["action"]["enum"] == [
        "clarify",
        "select_capability",
        "create",
        "review",
        "revise",
        "rollback",
    ]
    assert schema["properties"]["target_stage"]["enum"] == [
        item.value for item in StageId
    ] + [None]
    assert captured[0].messages[0].content == ORCHESTRATOR_TEMPLATE.body

    assert proposal.action == "create"
    assert proposal.capability == "writer"
    assert proposal.target_stage is StageId.brief
    assert proposal.question is None


@pytest.mark.anyio
async def test_qin_750_planner_schema_omits_capability_enum_when_roles_empty_and_accepts_null() -> None:
    """AC1 + AC3: available_roles 为空时不加空 enum，且 capability=None 合法放行。"""
    orchestrator = EpisodeOrchestrator()
    captured: list[ModelInvocationRequest] = []
    ctx = _build_runtime_context(
        json.dumps(
            {
                "action": "clarify",
                "capability": None,
                "target_stage": "brief",
                "question": "请确认本集的目标时长范围。",
            }
        ),
        captured,
    )

    proposal = await orchestrator(
        stage="brief",
        input={"registered_capabilities": []},
        runtime_context=ctx,
    )

    assert len(captured) == 1
    schema = captured[0].output_schema
    assert schema is not None
    assert schema["properties"]["capability"] == {"type": ["string", "null"]}
    assert "enum" not in schema["properties"]["capability"]
    assert proposal.action == "clarify"
    assert proposal.capability is None
    assert proposal.question == "请确认本集的目标时长范围。"


@pytest.mark.anyio
async def test_qin_750_orchestrator_prompt_version_hash_and_instructions_consistent() -> None:
    """AC2: 规划器提示词明确 role/description 与 question 约束，版本与 content_hash 自洽。"""
    assert ORCHESTRATOR_TEMPLATE.body == ORCHESTRATOR_BODY
    assert ORCHESTRATOR_TEMPLATE.ref.version.root == "1.2.0"
    assert f"version={ORCHESTRATOR_TEMPLATE.ref.version.root}" in ORCHESTRATOR_BODY
    expected_hash = sha256(ORCHESTRATOR_BODY.encode("utf-8")).hexdigest()
    assert ORCHESTRATOR_TEMPLATE.ref.content_hash.root == expected_hash

    assert "registered_capabilities[].role" in ORCHESTRATOR_BODY
    assert "description" in ORCHESTRATOR_BODY
    assert "clarify" in ORCHESTRATOR_BODY
    assert "question" in ORCHESTRATOR_BODY

    repo = EpisodePromptRepository()
    resolved = await repo.get_template(
        ORCHESTRATOR_TEMPLATE.ref.template_id,
        ORCHESTRATOR_TEMPLATE.ref.version,
    )
    assert resolved == ORCHESTRATOR_TEMPLATE


@pytest.mark.anyio
@pytest.mark.parametrize(
    "bad_capability",
    [
        "Registered stage-writing capability",
        "unauthorized_admin",
        "/etc/passwd",
        r"C:\Windows\System32\cmd.exe",
        "sk-1234567890abcdef1234567890",
    ],
)
@pytest.mark.parametrize("action", ["create", "select_capability", "revise", "review", "clarify"])
async def test_qin_750_unregistered_capability_fail_closed(
    bad_capability: str,
    action: str,
) -> None:
    """AC3: 未注册能力字符串（含 description、未授权角色、绝对路径、凭据样式）全部 fail-closed 拒绝。"""
    orchestrator = EpisodeOrchestrator()
    captured: list[ModelInvocationRequest] = []
    ctx = _build_runtime_context(
        json.dumps(
            {
                "action": action,
                "capability": bad_capability,
                "target_stage": "brief",
                "question": "需要补充什么？" if action == "clarify" else None,
            }
        ),
        captured,
    )

    with pytest.raises(ValueError, match="episode action contract"):
        await orchestrator(
            stage="brief",
            input={
                "registered_capabilities": [
                    {"role": "writer", "description": "Registered stage-writing capability"}
                ]
            },
            runtime_context=ctx,
        )


@pytest.mark.anyio
async def test_qin_750_malformed_json_fail_closed() -> None:
    """风险项（异步/失败）：模型返回残缺 JSON 时稳定抛校验失败，不静默继续。"""
    orchestrator = EpisodeOrchestrator()
    captured: list[ModelInvocationRequest] = []
    ctx = _build_runtime_context('{"action": "create", "capability": ', captured)

    with pytest.raises(ValueError, match="episode action contract"):
        await orchestrator(
            stage="brief",
            input={
                "registered_capabilities": [
                    {"role": "writer", "description": "Registered stage-writing capability"}
                ]
            },
            runtime_context=ctx,
        )


@dataclass
class _ScriptedGateway:
    """面向真实宿主运行入口的脚本化模型网关，记录每次请求的 output_schema。"""

    responses: list[str]
    calls: list[ModelInvocationRequest] = field(default_factory=list)

    async def describe_capabilities(self, model_ref: Identifier) -> ModelCapabilities:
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

    async def invoke(self, request: ModelInvocationRequest) -> ModelInvocationResult:
        self.calls.append(request)
        idx = min(len(self.calls) - 1, len(self.responses) - 1)
        return ModelInvocationResult(
            content=self.responses[idx],
            tool_calls=[],
            finish_reason=FinishReason.stop,
            upstream_request_id=None,
            usage=None,
            usage_unavailable_reason=None,
        )


def test_qin_750_real_runtime_service_planner_receives_enum_and_pauses_on_description(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """真实产品入口验证：HTTP /api/agent/runs -> Worker -> AgentRuntimeService -> EpisodeOrchestrator 全链路。"""
    from fastapi.testclient import TestClient

    monkeypatch.setenv("GW_RUNTIME_MODE", "test")
    monkeypatch.setenv("GW_DATA_DIR", str(tmp_path / "data"))
    monkeypatch.setenv("GW_LOCAL_AUTH_DB", str(tmp_path / "auth" / "auth.sqlite3"))
    monkeypatch.setenv("GW_VIDEO_DATA_DIR", str(tmp_path / "video"))
    monkeypatch.setenv("GW_AUTH_MODE", "local_account")
    monkeypatch.setenv("GW_DISABLE_AGENT_INTEGRATION", "0")
    monkeypatch.setenv("GW_AGENT_MAX_MODEL_CALLS_PER_RUN", "16")

    from gw.api.agent_integration import build_agent_integration
    from gw.api.app import create_app
    from gw.core import local_accounts, session
    from gw.core.auth import AuthContext
    from gw.core.runtime_paths import resolve_runtime_paths
    from gw.core.session import session_cookie_name
    from gw.projects_hub.models import ProjectCreateRequest, ProjectType
    from gw.projects_hub.service import ProjectsService, owner_key_for_context

    session.reset_stores()
    principal, session_token = local_accounts.create_first_admin(
        "qin750owner", "AgentTest2026"
    )
    auth = AuthContext(
        role=principal["role"],
        subject=principal["user_id"],
        mode="local_account",
        identity_domain="local_account",
    )
    projects = ProjectsService(seed_golden_fixture=False, persistent=True)
    project = projects.create_project(
        ProjectCreateRequest(
            name="QIN-750 规划器真链路测试", project_type=ProjectType.FILM
        ),
        owner_key=owner_key_for_context(auth),
    )

    gateway = _ScriptedGateway(
        responses=[
            # 模拟未遵循 schema 的异常响应：模型输出 description 文本
            json.dumps(
                {
                    "action": "create",
                    "capability": "Registered stage-writing capability",
                    "target_stage": "brief",
                    "question": None,
                }
            )
        ]
    )
    config = {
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
    integration = build_agent_integration(
        gateway=gateway,
        runtime_paths=resolve_runtime_paths(),
        projects=projects,
        model_resolver=lambda p, m: {
            "provider_id": p or "fake-provider",
            "model": m or "fake-model",
        },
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
        client.cookies.set(session_cookie_name(), session_token)
        profiles = client.get("/api/agent/config").json()["profiles"]
        profile_id = next(
            item["config_snapshot_id"]
            for item in profiles
            if item["mode"] == "approval"
        )
        created = client.post(
            "/api/agent/runs",
            json={
                "project_id": project.project_id,
                "user_goal": "写一集10分钟科幻短剧的创意简报",
                "provider_id": "fake-provider",
                "model": "fake-model",
                "mode": "approval",
                "config_snapshot_id": profile_id,
                "input_artifact_refs": [],
                "idempotency_key": "qin-750-run-bad-cap",
                "request_id": "request:qin-750-run-bad-cap",
            },
        )
        assert created.status_code == 202, created.text
        run_id = created.json()["run_id"]

        # 通过真实 Worker 执行一次规划 tick
        client.portal.call(integration.worker.run_once)

        # 1) 真实规划调用必须向网关下发带 enum 的 capability schema，且系统提示词与版本一致
        assert len(gateway.calls) >= 1
        planner_call = gateway.calls[0]
        assert planner_call.output_schema is not None
        cap_schema = planner_call.output_schema["properties"]["capability"]
        assert "enum" in cap_schema
        assert "writer" in cap_schema["enum"]
        assert None in cap_schema["enum"]
        assert "Registered stage-writing capability" not in cap_schema["enum"]
        assert planner_call.messages[0].content == ORCHESTRATOR_TEMPLATE.body

        # 2) 当模型仍返回 description 文本时，运行时必须 fail-closed 暂停，不得静默继续
        detail = client.get(f"/api/agent/runs/{run_id}")
        assert detail.status_code == 200, detail.text
        run_body = detail.json()
        assert run_body["status"] == "paused"
    session.reset_stores()
