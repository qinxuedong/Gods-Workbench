"""QIN-455（MVP2-T6c，复审返工）：执行当前阶段时接线真实流水线工具与写回契约。

覆盖票面 AC 与 2026-12-20 复审阻塞项：
- AC1 已批准门禁（或 free 工具）时，放行并提交后调用真实注册的流水线工具并记录入参；
- AC2 产物写回契约调用点存在，按阶段累计且未注入时明确 skip；provenance 对齐
  ``ProducedAssetProvenance``；
- AC3 工具失败时不丢已批准的产物引用：产物版本仍可读、门禁台账仍为 approved；
- AC4 全链路返回值与运行时状态不含绝对路径与凭据，且测试不连外网；
- 复审项：非放行状态/提交失败前零副作用；真实 pipeline_tools schema 入参
  （timeline_compose / master_render 必填 pipeline_id 与 timeline_manifest）；
  i2v/animatic 门禁映射；master_render critical/free 仍受门禁约束；未知成本
  台账登记；生产宿主注册工具并注入写回端口。
"""

from __future__ import annotations

import json
import re
import socket
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from gw.agent_episode.gates import GateKind, GateState
from gw.agent_episode.scoring import STAGE_WEIGHTS
from gw.agent_runtime.adapters.pipeline_tools import PipelineToolServices
from gw.agent_runtime.errors import DomainError
from gw.agent_runtime.models import (
    ErrorCode,
    FinishReason,
    Identifier,
    MessageRole,
    ModelCapabilities,
    ModelInvocationRequest,
    ModelInvocationResult,
    StageId,
    Usage,
)
from gw.asset_registry.models import ProducedAssetProvenance

_PASSWORD = "Test2026"  # noqa: S105  # 测试用例固定占位凭据或常量，非真实密钥
_ORIGIN_HEADERS = {"Origin": "http://localhost"}


class RecordingStageCandidateService:
    """真实 register_pipeline_tools() 的前段候选服务替身，记录透传入参。"""

    def __init__(self, error: Exception | None = None) -> None:
        self.calls: list[dict[str, Any]] = []
        self.error = error

    async def generate_stage_candidate(
        self,
        *,
        run_id: str,
        stage: str,
        idempotency_key: str,
        instructions: str | None,
    ) -> dict[str, Any]:
        self.calls.append(
            {
                "run_id": run_id,
                "stage": stage,
                "idempotency_key": idempotency_key,
                "instructions": instructions,
            }
        )
        if self.error is not None:
            raise self.error
        return {"status": "accepted"}


class RecordingTimelineService:
    def __init__(self) -> None:
        self.calls: list[dict[str, Any]] = []

    async def compose_timeline(
        self,
        *,
        run_id: str,
        project_id: str,
        pipeline_id: str,
        timeline_manifest: dict[str, Any],
        idempotency_key: str,
    ) -> dict[str, Any]:
        self.calls.append(
            {
                "run_id": run_id,
                "project_id": project_id,
                "pipeline_id": pipeline_id,
                "timeline_manifest": dict(timeline_manifest),
                "idempotency_key": idempotency_key,
            }
        )
        return {"status": "composed", "message": "timeline composed"}


class RecordingMasterRenderService:
    def __init__(self) -> None:
        self.calls: list[dict[str, Any]] = []

    async def render_master(
        self,
        *,
        run_id: str,
        project_id: str,
        timeline_manifest: dict[str, Any],
        idempotency_key: str,
    ) -> dict[str, Any]:
        self.calls.append(
            {
                "run_id": run_id,
                "project_id": project_id,
                "timeline_manifest": dict(timeline_manifest),
                "idempotency_key": idempotency_key,
            }
        )
        return {"status": "rendered", "message": "master rendered"}


class WritingGateway:
    """确定性模型替身：为六个阶段给出合法合成产物。"""

    def __init__(self) -> None:
        self.invocations: list[ModelInvocationRequest] = []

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
        self.invocations.append(request)
        properties = (request.output_schema or {}).get("properties", {})
        if "action" in properties:
            payload: dict[str, Any] = {
                "action": "create",
                "capability": None,
                "target_stage": None,
                "question": None,
            }
        elif "artifact_content" in properties:
            context = json.loads(request.messages[-1].content)
            payload = {
                "artifact_content": _creator_payload(
                    StageId(context["stage"]), context
                ),
                "revision_responses": [],
            }
        elif "dimension_scores" in properties:
            context = json.loads(request.messages[-1].content)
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
            raise AssertionError("未知的模型输出 schema，测试替身拒绝猜测。")
        return ModelInvocationResult(
            content=json.dumps(payload, ensure_ascii=False),
            tool_calls=[],
            finish_reason=FinishReason.stop,
            upstream_request_id=Identifier(
                f"fake-upstream-{len(self.invocations)}"
            ),
            usage=Usage(input_tokens=1, output_tokens=1, total_tokens=2),
            usage_unavailable_reason=None,
        )


def _creator_payload(stage: StageId, context: dict[str, Any]) -> dict[str, Any]:
    input_refs = context["input_refs"]
    if stage is StageId.brief:
        return {
            "creative_goal": "验证阶段能力工具与产物写回契约的接线。",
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
                    "causal_purpose": "建立阶段接线所需的因果链。",
                }
            ],
            "characters": [
                {
                    "character_id": "CH01",
                    "name": "合成主角",
                    "motivation": "完成一次可验证的阶段接线。",
                    "description": "仅存在于合同测试中的角色。",
                    "arc": "从不确定到验证通过。",
                }
            ],
            "relationships": [],
        }
    if stage is StageId.full_script:
        return {
            "source_brief_version_id": input_refs["brief"]["version_id"],
            "source_outline_version_id": input_refs["outline_characters"][
                "version_id"
            ],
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
            "source_full_script_version_id": input_refs["full_script"][
                "version_id"
            ],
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
            "source_full_script_version_id": input_refs["full_script"][
                "version_id"
            ],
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


def _new_app(
    tmp_path,
    monkeypatch,
    gateway: WritingGateway,
    *,
    pipeline_services: PipelineToolServices | None = None,
    artifact_writeback: Any | None = None,
):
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
            pipeline_services=pipeline_services,
            artifact_writeback=artifact_writeback,
            start_worker=False,
        )
    )


def _deny_network(monkeypatch: pytest.MonkeyPatch) -> None:
    def blocked(*_args: Any, **_kwargs: Any) -> Any:
        raise AssertionError("阶段接线测试禁止任何网络连接。")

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
    mode: str = "automatic",
    idempotency_key: str = "stage-wiring-create-1",
) -> tuple[str, str]:
    setup = client.post(
        "/api/asset-auth/local/setup",
        json={"username": "stage-wiring-owner", "password": _PASSWORD},
    )
    assert setup.status_code == 201, setup.text
    created = client.post(
        "/api/asset-registry/projects",
        json={"name": "Stage wiring fixture", "project_type": "film"},
    )
    assert created.status_code == 201, created.text
    project_id = created.json()["project"]["project_id"]

    profiles = client.get("/api/agent/config").json()["profiles"]
    profile_id = next(
        item["config_snapshot_id"] for item in profiles if item["mode"] == mode
    )
    response = client.post(
        "/api/agent/runs",
        json={
            "project_id": project_id,
            "user_goal": "完成一次合成简报并验证阶段能力工具接线。",
            "provider_id": "fake",
            "model": "fake-model",
            "mode": mode,
            "config_snapshot_id": profile_id,
            "input_artifact_refs": [],
            "idempotency_key": idempotency_key,
            "request_id": f"request:{idempotency_key}",
        },
    )
    assert response.status_code == 202, response.text
    return project_id, response.json()["run_id"]


def _advance_stages(client: TestClient, run_id: str, stages: int) -> None:
    """每次 worker 推进一个阶段；自动模式通过后进入下一阶段。"""
    integration = client.app.state.agent_integration
    for _ in range(stages):
        client.portal.call(integration.worker.run_once)


def _approved_gate(
    client: TestClient,
    run_id: str,
    *,
    gate_id: str = "gate:script",
    kind: GateKind = GateKind.script,
):
    service = client.app.state.agent_integration.service
    gate = service.gate_store.create(
        gate_id=Identifier(gate_id),
        run_id=Identifier(run_id),
        kind=kind,
        request_id="request:stage-wiring-gate",
    )
    return service.gate_store.transition(
        gate_id=gate.gate_id,
        target=GateState.approved,
        actor_id=Identifier("actor:stage-wiring-owner"),
        reason="用户批准阶段门禁。",
        expected_version=0,
        request_id=f"request:stage-wiring-gate-approve:{kind.value}",
    )


def _runtime_state(client: TestClient, run_id: str) -> dict[str, Any]:
    return client.portal.call(
        client.app.state.agent_integration.repository.read_runtime_state,
        Identifier(run_id),
    )


def _assert_no_paths_or_credentials(payload: Any) -> None:
    serialized = json.dumps(payload, ensure_ascii=False, default=str)
    assert not re.search(r"[A-Za-z]:[\\/]", serialized)
    assert "\\\\" not in serialized.replace("\\\\n", "")
    assert not re.search(
        r"(?i)api[-_ ]?key|access[-_ ]?token|credential|password|secret|bearer\s+\S+",
        serialized,
    )


def _stage_tool_ledger_rows(client: TestClient, run_id: str) -> list[Any]:
    database = client.app.state.agent_integration.database
    with database.connect() as db:
        return db.execute(
            "SELECT operation_id,state,reason FROM host_agent_budget_ledger "
            "WHERE run_id=? AND operation_id LIKE '%:stage-tool:%' ORDER BY operation_id",
            (run_id,),
        ).fetchall()


def test_host_wires_pipeline_tools_and_artifact_writeback(tmp_path, monkeypatch) -> None:
    app = _new_app(tmp_path, monkeypatch, WritingGateway())
    with _open_client(app) as client:
        _deny_network(monkeypatch)
        integration = client.app.state.agent_integration
        service = integration.service
        assert callable(service.artifact_writeback)
        assert service.budget_port is not None
        for tool_name in ("script_generate", "storyboard_generate", "i2v_generate"):
            registration = service.registry.get_tool(tool_name)
            assert registration.input_schema.get("type") == "object"


def test_execute_stage_invokes_real_pipeline_tool_and_per_stage_writeback(
    tmp_path, monkeypatch
) -> None:
    gateway = WritingGateway()
    candidate = RecordingStageCandidateService()
    timeline = RecordingTimelineService()
    master = RecordingMasterRenderService()
    services = PipelineToolServices(
        stage_candidate=candidate,
        timeline_compose=timeline,
        master_render=master,
    )
    app = _new_app(tmp_path, monkeypatch, gateway, pipeline_services=services)
    with _open_client(app) as client:
        _deny_network(monkeypatch)
        _, run_id = _create_run(client)
        service = client.app.state.agent_integration.service
        writebacks: list[dict[str, Any]] = []
        service.artifact_writeback = writebacks.append
        gate = _approved_gate(client, run_id)

        _advance_stages(client, run_id, 3)

        # AC1：真实 script_generate schema 入参下只调用一次，且拒绝自造宽 schema。
        assert [call["stage"] for call in candidate.calls] == ["full_script"]
        assert candidate.calls[0]["run_id"] == run_id
        assert candidate.calls[0]["idempotency_key"].startswith("stage-tool:")
        assert "script_generate" in candidate.calls[0]["idempotency_key"]

        # AC2：每次阶段尝试恰好写回一次，provenance 严格匹配资产注册契约，状态按阶段累计。
        assert len(writebacks) == 3
        assert len({item["provenance"]["task_id"] for item in writebacks}) == 3
        assert [item["metadata"]["stage"] for item in writebacks] == [
            "brief",
            "outline_characters",
            "full_script",
        ]
        for item in writebacks:
            provenance = ProducedAssetProvenance.model_validate(
                item["provenance"]
            )
            assert provenance.produced_by == "agent_pipeline"
            assert provenance.project_id
            assert provenance.artifact_version_id
            assert item["asset_id"]
            assert item["metadata"]["gate"] == "pass"

        state = _runtime_state(client, run_id)
        assert state["stage_capabilities"]["full_script"]["invoked"] == [
            {
                "tool": "script_generate",
                "stage": "full_script",
                "idempotency_key": candidate.calls[0]["idempotency_key"],
            }
        ]
        assert set(state["stage_artifact_writeback"]) >= {
            "brief",
            "outline_characters",
            "full_script",
        }
        assert (
            state["stage_artifact_writeback"]["full_script"]["status"] == "written"
        )
        assert service.gate_store.get(gate.gate_id) == gate

        ledger_rows = _stage_tool_ledger_rows(client, run_id)
        assert len(ledger_rows) == 1
        assert ledger_rows[0]["state"] == "unknown"
        assert "script_generate" in ledger_rows[0]["operation_id"]

        page = client.portal.call(service.list_events, Identifier(run_id), None, 200)
        assert "stage.capability.recorded" in {item.event_type for item in page.events}

        run = client.portal.call(
            client.app.state.agent_integration.repository.read_run_by_id,
            Identifier(run_id),
        )
        _assert_no_paths_or_credentials(run.model_dump(mode="json"))
        _assert_no_paths_or_credentials(state)
        _assert_no_paths_or_credentials(
            [item.model_dump(mode="json") for item in page.events]
        )


def test_metered_tool_is_skipped_until_stage_gate_is_approved(
    tmp_path, monkeypatch
) -> None:
    candidate = RecordingStageCandidateService()
    services = PipelineToolServices(stage_candidate=candidate)
    app = _new_app(tmp_path, monkeypatch, WritingGateway(), pipeline_services=services)
    with _open_client(app) as client:
        _deny_network(monkeypatch)
        _, run_id = _create_run(client)
        service = client.app.state.agent_integration.service
        service.artifact_writeback = lambda _payload: None

        _advance_stages(client, run_id, 3)

        assert candidate.calls == []
        state = _runtime_state(client, run_id)
        assert {
            "tool": "script_generate",
            "reason": "gate_not_approved",
        } in state["stage_capabilities"]["full_script"]["skipped"]
        assert state["stage_capabilities"]["full_script"]["invoked"] == []
        assert _stage_tool_ledger_rows(client, run_id) == []


def test_approved_stage_gate_authorizes_one_metered_tool_call_with_ledger(
    tmp_path, monkeypatch
) -> None:
    candidate = RecordingStageCandidateService()
    services = PipelineToolServices(stage_candidate=candidate)
    app = _new_app(tmp_path, monkeypatch, WritingGateway(), pipeline_services=services)
    with _open_client(app) as client:
        _deny_network(monkeypatch)
        _, run_id = _create_run(client)
        service = client.app.state.agent_integration.service
        service.artifact_writeback = lambda _payload: None
        gate = _approved_gate(client, run_id)

        _advance_stages(client, run_id, 3)

        assert [call["stage"] for call in candidate.calls] == ["full_script"]
        state = _runtime_state(client, run_id)
        assert len(state["stage_capabilities"]["full_script"]["invoked"]) == 1
        assert service.gate_store.get(gate.gate_id) == gate
        ledger_rows = _stage_tool_ledger_rows(client, run_id)
        assert [(row["state"], row["reason"]) for row in ledger_rows] == [
            (
                "unknown",
                "The approved stage gate explicitly authorizes one unknown-cost capability call.",
            )
        ]


def test_tool_failure_keeps_approved_artifact_reference_and_gate_ledger(
    tmp_path, monkeypatch
) -> None:
    candidate = RecordingStageCandidateService(error=RuntimeError("合成工具故障"))
    services = PipelineToolServices(stage_candidate=candidate)
    app = _new_app(tmp_path, monkeypatch, WritingGateway(), pipeline_services=services)
    with _open_client(app) as client:
        _deny_network(monkeypatch)
        _, run_id = _create_run(client)
        integration = client.app.state.agent_integration
        service = integration.service
        writebacks: list[dict[str, Any]] = []
        service.artifact_writeback = writebacks.append
        gate = _approved_gate(client, run_id)

        _advance_stages(client, run_id, 3)

        state = _runtime_state(client, run_id)
        assert state["stage_capabilities"]["full_script"]["failed"] == [
            {"tool": "script_generate", "code": "UPSTREAM_UNAVAILABLE"}
        ]
        assert state["stage_capabilities"]["full_script"]["invoked"] == []
        assert (
            state["stage_artifact_writeback"]["full_script"]["status"] == "written"
        )

        # AC3：已批准产物引用与门禁台账都不因工具失败而丢失。
        script_version_id = state["current_artifacts_by_stage"]["full_script"]
        script_writeback = next(
            item
            for item in writebacks
            if item["metadata"]["stage"] == "full_script"
        )
        artifact = client.portal.call(
            service.artifacts.get_version,
            Identifier(script_writeback["metadata"]["artifact_id"]),
            Identifier(script_version_id),
        )
        assert artifact is not None
        assert artifact.version_id.root == script_version_id
        assert client.portal.call(
            service.artifacts.read_content,
            artifact.artifact_id,
            artifact.version_id,
        )
        stored_gate = service.gate_store.get(gate.gate_id)
        assert stored_gate is not None
        assert stored_gate.state is GateState.approved
        assert stored_gate.version.root == 1

        run = client.portal.call(
            integration.repository.read_run_by_id, Identifier(run_id)
        )
        assert run.status.value != "failed"


def test_writeback_port_absence_is_an_explicit_skip(tmp_path, monkeypatch) -> None:
    services = PipelineToolServices(stage_candidate=RecordingStageCandidateService())
    app = _new_app(tmp_path, monkeypatch, WritingGateway(), pipeline_services=services)
    with _open_client(app) as client:
        _deny_network(monkeypatch)
        _, run_id = _create_run(client)
        client.app.state.agent_integration.service.artifact_writeback = None

        _advance_stages(client, run_id, 1)

        state = _runtime_state(client, run_id)
        assert state["stage_artifact_writeback"]["brief"] == {
            "status": "skipped",
            "reason": "writeback_port_not_configured",
        }


def test_delivery_check_real_tools_receive_pipeline_id_and_timeline_manifest(
    tmp_path, monkeypatch
) -> None:
    candidate = RecordingStageCandidateService()
    timeline = RecordingTimelineService()
    master = RecordingMasterRenderService()
    services = PipelineToolServices(
        stage_candidate=candidate,
        timeline_compose=timeline,
        master_render=master,
    )
    app = _new_app(tmp_path, monkeypatch, WritingGateway(), pipeline_services=services)
    with _open_client(app) as client:
        _deny_network(monkeypatch)
        _, run_id = _create_run(client)
        service = client.app.state.agent_integration.service
        writebacks: list[dict[str, Any]] = []
        service.artifact_writeback = writebacks.append
        _approved_gate(client, run_id, gate_id="gate:script", kind=GateKind.script)
        _approved_gate(
            client,
            run_id,
            gate_id="gate:master",
            kind=GateKind.master_output,
        )

        _advance_stages(client, run_id, 6)

        assert len(timeline.calls) == 1
        assert len(master.calls) == 1
        for call in (timeline.calls[0], master.calls[0]):
            assert call["run_id"] == run_id
            if "pipeline_id" in call:
                assert call["pipeline_id"]
            manifest = call["timeline_manifest"]
            assert isinstance(manifest, dict)
            assert manifest["tracks"]
            assert manifest["pipeline_id"]
            if "pipeline_id" in call:
                assert manifest["pipeline_id"] == call["pipeline_id"]
            assert call["idempotency_key"].startswith("stage-tool:")

        state = _runtime_state(client, run_id)
        assert set(state["stage_artifact_writeback"]) == {
            "brief",
            "outline_characters",
            "full_script",
            "scene_script",
            "storyboard_text",
            "delivery_check",
        }
        storyboard_record = state["stage_capabilities"]["storyboard_text"]
        assert {
            "tool": "storyboard_generate",
            "reason": "gate_not_approved",
        } in storyboard_record["skipped"]
        assert {
            "tool": "animatic_generate",
            "reason": "tool_not_registered",
        } in storyboard_record["skipped"]
        assert {
            "tool": "i2v_generate",
            "reason": "gate_not_approved",
        } in storyboard_record["skipped"]
        delivery_record = state["stage_capabilities"]["delivery_check"]
        assert [item["tool"] for item in delivery_record["invoked"]] == [
            "timeline_compose",
            "master_render",
        ]
        assert delivery_record["failed"] == []
        ledger_operations = [
            row["operation_id"]
            for row in _stage_tool_ledger_rows(client, run_id)
        ]
        assert any("master_render" in item for item in ledger_operations)


def test_free_critical_master_render_is_skipped_without_master_output_gate(
    tmp_path, monkeypatch
) -> None:
    candidate = RecordingStageCandidateService()
    timeline = RecordingTimelineService()
    master = RecordingMasterRenderService()
    services = PipelineToolServices(
        stage_candidate=candidate,
        timeline_compose=timeline,
        master_render=master,
    )
    app = _new_app(tmp_path, monkeypatch, WritingGateway(), pipeline_services=services)
    with _open_client(app) as client:
        _deny_network(monkeypatch)
        _, run_id = _create_run(client)
        service = client.app.state.agent_integration.service
        service.artifact_writeback = lambda _payload: None
        _approved_gate(client, run_id, gate_id="gate:script", kind=GateKind.script)

        _advance_stages(client, run_id, 6)

        assert len(timeline.calls) == 1
        assert master.calls == []
        delivery_record = _runtime_state(client, run_id)["stage_capabilities"][
            "delivery_check"
        ]
        assert {
            "tool": "master_render",
            "reason": "gate_not_approved",
        } in delivery_record["skipped"]
        assert delivery_record["failed"] == []


def test_approval_mode_waiting_review_has_no_capability_or_writeback_side_effect(
    tmp_path, monkeypatch
) -> None:
    candidate = RecordingStageCandidateService()
    timeline = RecordingTimelineService()
    master = RecordingMasterRenderService()
    services = PipelineToolServices(
        stage_candidate=candidate,
        timeline_compose=timeline,
        master_render=master,
    )
    app = _new_app(tmp_path, monkeypatch, WritingGateway(), pipeline_services=services)
    with _open_client(app) as client:
        _deny_network(monkeypatch)
        _, run_id = _create_run(client, mode="approval")
        service = client.app.state.agent_integration.service
        writebacks: list[dict[str, Any]] = []
        service.artifact_writeback = writebacks.append

        _advance_stages(client, run_id, 1)

        run = client.portal.call(
            client.app.state.agent_integration.repository.read_run_by_id,
            Identifier(run_id),
        )
        assert run.status.value == "waiting_review"
        assert candidate.calls == []
        assert timeline.calls == []
        assert master.calls == []
        assert writebacks == []
        state = _runtime_state(client, run_id)
        assert "brief" not in state.get("stage_capabilities", {})
        assert state.get("stage_artifact_writeback", {}) == {}


def test_commit_conflict_before_transaction_commit_triggers_no_side_effect(
    tmp_path, monkeypatch
) -> None:
    candidate = RecordingStageCandidateService()
    timeline = RecordingTimelineService()
    master = RecordingMasterRenderService()
    services = PipelineToolServices(
        stage_candidate=candidate,
        timeline_compose=timeline,
        master_render=master,
    )
    app = _new_app(tmp_path, monkeypatch, WritingGateway(), pipeline_services=services)
    with _open_client(app) as client:
        _deny_network(monkeypatch)
        project_id, run_id = _create_run(client)
        integration = client.app.state.agent_integration
        service = integration.service
        writebacks: list[dict[str, Any]] = []
        service.artifact_writeback = writebacks.append
        original_commit = service.repository.commit_transition

        async def conflicting_commit(*args, **kwargs):
            key = kwargs.get("idempotency_key")
            if key is not None and key.root.startswith("finish:"):
                raise DomainError(
                    ErrorCode.REVISION_CONFLICT,
                    "合成提交冲突：事务未提交。",
                    request_id=key.root,
                )
            return await original_commit(*args, **kwargs)

        service.repository.commit_transition = conflicting_commit

        async def execute_with_conflict() -> None:
            queued = await service.repository.read_run_by_id(Identifier(run_id))
            started = await service.start_run(
                Identifier(project_id),
                Identifier(run_id),
                expected_version=queued.version.root,
                idempotency_key=Identifier("stage-wiring-test-start"),
            )
            await service.execute_current_stage(
                Identifier(project_id),
                Identifier(run_id),
                expected_version=started.version.root,
                idempotency_key=Identifier("stage-wiring-test-execute"),
                actor_id=Identifier(
                    integration.get_binding(run_id)["actor_id"]
                ),
                writer_role="writer",
                reviewer_role="reviewer",
            )

        with pytest.raises(DomainError):
            client.portal.call(execute_with_conflict)

        assert candidate.calls == []
        assert timeline.calls == []
        assert master.calls == []
        assert writebacks == []
        state = _runtime_state(client, run_id)
        assert state.get("stage_capabilities", {}) == {}
        assert state.get("stage_artifact_writeback", {}) == {}