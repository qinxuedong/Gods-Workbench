"""QIN-757: 六阶段智能体任务必须把输出 Schema 注入模型可见消息。

回归背景：部分 OpenAI 兼容 Provider 不执行 ``response_format`` 的
``json_schema`` 约束，若模型可见消息里没有 Schema，模型会臆造字段名，
导致简报创作者输出在 ``BriefContent`` 校验处失败并永久暂停。
"""

from __future__ import annotations

import json
import socket
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from gw.agent_episode.scoring import STAGE_WEIGHTS
from gw.agent_runtime.models import (
    FinishReason,
    Identifier,
    MessageRole,
    ModelCapabilities,
    ModelInvocationRequest,
    ModelInvocationResult,
    StageId,
    Usage,
)

_PASSWORD = "Test2026"  # noqa: S105  # 测试用例固定占位凭据或常量，非真实密钥
_ORIGIN_HEADERS = {"Origin": "http://localhost"}


class MessageSchemaOnlyGateway:
    """模拟忽略 response_format 的 Provider：只从 messages 读取 Schema 并产出。

    该替身故意不读取 ``request.output_schema``；若模型可见消息缺少 Schema，
    它会直接失败，从而真实复现生产故障。
    """

    def __init__(self, *, fail_brief_creator: bool = False) -> None:
        self.calls: list[ModelInvocationRequest] = []
        self.fail_brief_creator = fail_brief_creator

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
            usage_reporting=True,
            max_context_tokens=None,
        )

    async def invoke(self, request: ModelInvocationRequest) -> ModelInvocationResult:
        self.calls.append(request)
        context = json.loads(request.messages[-1].content)
        schema = context.get("output_schema")
        assert isinstance(schema, dict), "模型可见消息缺少 output_schema"
        properties = schema.get("properties", {})
        if "action" in properties:
            payload: dict[str, Any] = {
                "action": "create",
                "capability": None,
                "target_stage": None,
                "question": None,
            }
        elif "artifact_content" in properties:
            stage = StageId(context["stage"])
            if self.fail_brief_creator and stage is StageId.brief:
                payload = {
                    "artifact_content": {
                        "title": "模型臆造的简报",
                        "objective": "未按 Schema 输出字段",
                    },
                    "revision_responses": [],
                }
            else:
                payload = {
                    "artifact_content": _creator_payload(stage, context),
                    "revision_responses": [],
                }
        elif "dimension_scores" in properties:
            stage = StageId(context["stage"])
            payload = {
                "dimension_scores": {
                    dimension: {
                        "score": 10,
                        "evidence": [f"合成证据：{dimension} 已按阶段契约核对。"],
                    }
                    for dimension in STAGE_WEIGHTS[stage]
                },
                "findings": [],
                "summary": "合成评审判定该阶段产物通过全部确定性检查。",
                "rollback_proposal": None,
            }
        else:
            raise AssertionError("模型可见 Schema 无法识别输出结构。")
        return ModelInvocationResult(
            content=json.dumps(payload, ensure_ascii=False),
            tool_calls=[],
            finish_reason=FinishReason.stop,
            upstream_request_id=Identifier(f"fake-upstream-{len(self.calls)}"),
            usage=Usage(input_tokens=1, output_tokens=1, total_tokens=2),
            usage_unavailable_reason=None,
        )


def _creator_payload(stage: StageId, context: dict[str, Any]) -> dict[str, Any]:
    input_refs = context["input_refs"]
    if stage is StageId.brief:
        return {
            "creative_goal": "验证六阶段任务在模型只读取消息内 Schema 时可自动推进。",
            "intended_audience": "内部合同测试读者",
            "format_description": "一段简洁的合成文本简报。",
            "constraints": ["只使用合成测试内容。"],
            "acceptance_criteria": ["阶段产物通过确定性程序检查。"],
            "duration_request": None,
            "clarifying_questions": [],
        }
    if stage is StageId.outline_characters:
        return {
            "source_brief_version_id": input_refs["brief"]["version_id"],
            "logline": "合成主角在单一场景内完成一次验证任务。",
            "sections": [
                {
                    "section_id": "S01",
                    "title": "开场",
                    "summary": "合成主角进入场景并说明任务目标。",
                    "causal_purpose": "建立阶段推进所需的因果链。",
                }
            ],
            "characters": [
                {
                    "character_id": "CH01",
                    "name": "合成主角",
                    "motivation": "完成一次可验证的阶段推进。",
                    "description": "仅存在于合同测试中的角色。",
                    "arc": "从不确定到验证通过。",
                }
            ],
            "relationships": [],
        }
    if stage is StageId.full_script:
        return {
            "source_brief_version_id": input_refs["brief"]["version_id"],
            "source_outline_version_id": input_refs["outline_characters"]["version_id"],
            "title": "合成测试剧本",
            "scenes": [
                {
                    "scene_id": "SC01",
                    "title": "开场",
                    "time": "日",
                    "location": "室内",
                    "content": "合成主角说明本次验证的目标并确认结果。",
                    "character_ids": ["CH01"],
                    "outline_section_ids": ["S01"],
                }
            ],
        }
    if stage is StageId.scene_script:
        return {
            "source_full_script_version_id": input_refs["full_script"]["version_id"],
            "scenes": [
                {
                    "scene_id": "SC01",
                    "title": "开场",
                    "time": "日",
                    "location": "室内",
                    "content": "合成主角说明本次验证的目标并确认结果。",
                    "character_ids": ["CH01"],
                }
            ],
        }
    if stage is StageId.storyboard_text:
        return {
            "source_full_script_version_id": input_refs["full_script"]["version_id"],
            "source_scene_script_version_id": input_refs["scene_script"][
                "version_id"
            ],
            "shots": [
                {
                    "shot_id": "SC01_SH001",
                    "scene_id": "SC01",
                    "description": "合成主角在室内完成验证的固定镜头。",
                    "camera": "固定机位",
                    "movement": "静止",
                    "duration_seconds": 5.0,
                    "character_ids": ["CH01"],
                }
            ],
        }
    if stage is StageId.delivery_check:
        checked = [
            {
                "stage": source_stage,
                "artifact_id": ref["artifact_id"],
                "version_id": ref["version_id"],
            }
            for source_stage, ref in input_refs.items()
        ]
        return {
            "checked_artifacts": checked,
            "verified_requirements": ["合成交付检查覆盖全部既有阶段产物版本。"],
            "findings": [],
            "summary": "合成交付检查通过。",
        }
    raise AssertionError(f"测试替身不覆盖阶段 {stage.value}。")


def _new_app(tmp_path, monkeypatch, gateway: MessageSchemaOnlyGateway):
    data_root = tmp_path / "data"
    auth_db = tmp_path / "auth" / "auth.sqlite3"
    video_root = tmp_path / "video"
    for path in (data_root, auth_db.parent, video_root):
        path.mkdir(parents=True, exist_ok=True)

    monkeypatch.setenv("GW_RUNTIME_MODE", "test")
    monkeypatch.setenv("GW_DATA_DIR", str(data_root))
    monkeypatch.setenv("GW_LOCAL_AUTH_DB", str(auth_db))
    monkeypatch.setenv("GW_VIDEO_DATA_DIR", str(video_root))
    monkeypatch.setenv("GW_AUTH_MODE", "local_account")
    monkeypatch.setenv("GW_DISABLE_AGENT_INTEGRATION", "0")
    monkeypatch.setenv("GW_AGENT_MAX_MODEL_CALLS_PER_RUN", "64")

    from gw.agent_runtime.storage.sqlite import SQLiteDatabase
    from gw.api.agent_integration import build_agent_integration
    from gw.api.app import create_app
    from gw.core.runtime_paths import resolve_runtime_paths

    paths = resolve_runtime_paths()
    runtime_db = SQLiteDatabase(
        Path("agent/runtime.sqlite3"),
        trusted_root=paths.data_root,
    )

    def model_resolver(provider_id: str | None, model: str | None) -> dict[str, str]:
        return {"provider_id": provider_id or "fake", "model": model or "fake-model"}

    def configuration_provider() -> dict[str, Any]:
        return {
            "default_provider_id": "fake",
            "providers": [
                {"provider_id": "fake", "configured": True, "models": ["fake-model"]}
            ],
        }

    return create_app(
        agent_integration_factory=lambda: build_agent_integration(
            gateway=gateway,
            database=runtime_db,
            runtime_paths=paths,
            model_resolver=model_resolver,
            configuration_provider=configuration_provider,
            start_worker=False,
        )
    )


def _deny_network(monkeypatch: pytest.MonkeyPatch) -> None:
    def blocked(*_args: Any, **_kwargs: Any) -> Any:
        raise AssertionError("QIN-757 测试禁止任何网络连接。")

    original_socket = socket.socket

    class NoNetworkSocket(original_socket):
        def connect(self, address: Any) -> None:
            blocked(address)

        def connect_ex(self, address: Any) -> int:
            blocked(address)

    monkeypatch.setattr(socket, "socket", NoNetworkSocket)
    monkeypatch.setattr(socket, "create_connection", blocked)
    monkeypatch.setattr(socket, "getaddrinfo", blocked)


def _open_client(app) -> TestClient:
    return TestClient(
        app,
        base_url="http://localhost",
        headers=_ORIGIN_HEADERS,
        client=("127.0.0.1", 50000),
    )


def _create_run(
    client: TestClient,
    *,
    idempotency_key: str = "qin-757-create-1",
) -> tuple[str, str]:
    setup = client.post(
        "/api/asset-auth/local/setup",
        json={"username": "qin-757-owner", "password": _PASSWORD},
    )
    assert setup.status_code == 201, setup.text
    created = client.post(
        "/api/asset-registry/projects",
        json={"name": "QIN-757 fixture", "project_type": "film"},
    )
    assert created.status_code == 201, created.text
    project_id = created.json()["project"]["project_id"]

    profiles = client.get("/api/agent/config").json()["profiles"]
    profile_id = next(
        item["config_snapshot_id"]
        for item in profiles
        if item["mode"] == "automatic"
    )
    response = client.post(
        "/api/agent/runs",
        json={
            "project_id": project_id,
            "user_goal": "完成一次合成简报并验证六阶段自动推进。",
            "provider_id": "fake",
            "model": "fake-model",
            "mode": "automatic",
            "config_snapshot_id": profile_id,
            "input_artifact_refs": [],
            "idempotency_key": idempotency_key,
            "request_id": f"request:{idempotency_key}",
        },
    )
    assert response.status_code == 202, response.text
    return project_id, response.json()["run_id"]


def test_qin_757_six_stages_advance_when_provider_only_reads_message_schema(
    tmp_path, monkeypatch
) -> None:
    """AC1 + AC2：Provider 忽略 response_format 时，六阶段仍可自动推进到 succeeded。"""
    gateway = MessageSchemaOnlyGateway()
    app = _new_app(tmp_path, monkeypatch, gateway)
    with _open_client(app) as client:
        _deny_network(monkeypatch)
        _, run_id = _create_run(client)
        integration = client.app.state.agent_integration
        for _ in range(6):
            client.portal.call(integration.worker.run_once)

        run = client.portal.call(
            integration.repository.read_run_by_id, Identifier(run_id)
        )
        assert run is not None
        assert run.status.value == "succeeded", run.model_dump(mode="json")

        state = client.portal.call(
            integration.repository.read_runtime_state, Identifier(run_id)
        )
        assert set(state["current_artifacts_by_stage"]) == {
            stage.value for stage in StageId
        }

        # 每次调用的模型可见消息都携带 output_schema，而非只依赖 response_format。
        planner_calls = []
        creator_calls = []
        reviewer_calls = []
        for request in gateway.calls:
            context = json.loads(request.messages[-1].content)
            schema = context["output_schema"]
            properties = schema["properties"]
            if "action" in properties:
                planner_calls.append(schema)
                assert "create" in properties["action"]["enum"]
            elif "artifact_content" in properties:
                creator_calls.append(context)
                content_schema = schema["$defs"]["BriefContent"] if (
                    context["stage"] == "brief"
                ) else None
                if content_schema is not None:
                    assert "creative_goal" in content_schema["properties"]
                    assert "clarifying_questions" in content_schema["properties"]
            elif "dimension_scores" in properties:
                reviewer_calls.append(schema)
                assert "findings" in properties
                assert "summary" in properties
        assert planner_calls
        assert len(creator_calls) == 6
        assert len(reviewer_calls) == 6


def test_qin_757_invalid_model_output_still_pauses_fail_closed(
    tmp_path, monkeypatch
) -> None:
    """AC3：模型仍返回非法结构时保持 VALIDATION_FAILED 暂停，不静默继续。"""
    gateway = MessageSchemaOnlyGateway(fail_brief_creator=True)
    app = _new_app(tmp_path, monkeypatch, gateway)
    with _open_client(app) as client:
        _deny_network(monkeypatch)
        _, run_id = _create_run(client, idempotency_key="qin-757-fail-1")
        integration = client.app.state.agent_integration
        client.portal.call(integration.worker.run_once)

        run = client.portal.call(
            integration.repository.read_run_by_id, Identifier(run_id)
        )
        assert run is not None
        assert run.status.value == "paused"
        state = client.portal.call(
            integration.repository.read_runtime_state, Identifier(run_id)
        )
        assert state["blocked_operation"]["code"] == "VALIDATION_FAILED"
