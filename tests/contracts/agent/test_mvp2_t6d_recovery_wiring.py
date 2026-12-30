"""QIN-456（MVP2-T6d）：失败恢复与退回接线契约测试。

覆盖 AC1~AC4：门禁暂停/恢复与非法转移、工具失败重试与退回不丢已批准产物、
同一 SQLite 文件重建后的 run/门禁/产物引用/绑定/幂等恢复，以及 T3 状态机、
脱敏与禁外网约束。
"""

from __future__ import annotations

import hashlib
import json
import re
import socket
import sqlite3
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from gw.agent_episode.gates import (
    GateKind,
    GateState,
    GateStore,
    is_transition_allowed,
)
from gw.agent_episode.scoring import STAGE_WEIGHTS
from gw.agent_runtime.adapters.pipeline_tools import (
    PipelineToolServices,
    ToolCostState,
    register_pipeline_tools,
)
from gw.agent_runtime.errors import DomainError
from gw.agent_runtime.models import (
    AttemptKind,
    BudgetDecision,
    BudgetState,
    ErrorCode,
    FinishReason,
    Identifier,
    MessageRole,
    ModelCapabilities,
    ModelInvocationRequest,
    ModelInvocationResult,
    Reason,
    RunStatus,
    StageId,
    Usage,
)
from gw.agent_runtime.policy import CapabilityRegistry
from gw.agent_runtime.service import (
    GateDecisionRequest,
    GateDecisionSignal,
)
from gw.agent_runtime.storage.sqlite import SQLiteDatabase
from gw.core.write_window import get_write_window, reset_write_window

_PASSWORD = "Test2026"  # noqa: S105  # 测试用例固定占位凭据或常量，非真实密钥
_ORIGIN_HEADERS = {"Origin": "http://localhost"}


class RecordingStageCandidateService:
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
        return {"status": "accepted", "stage": stage, "call_index": len(self.calls)}


class FailOnceStageCandidateService(RecordingStageCandidateService):
    async def generate_stage_candidate(
        self,
        *,
        run_id: str,
        stage: str,
        idempotency_key: str,
        instructions: str | None,
    ) -> dict[str, Any]:
        if not self.calls:
            self.calls.append(
                {
                    "run_id": run_id,
                    "stage": stage,
                    "idempotency_key": idempotency_key,
                    "instructions": instructions,
                }
            )
            raise RuntimeError("synthetic stage tool failure")
        return await super().generate_stage_candidate(
            run_id=run_id,
            stage=stage,
            idempotency_key=idempotency_key,
            instructions=instructions,
        )


class RecordingTimelineComposeService:
    """时间线能力替身：记录真实调用次数，验证门禁与持久幂等护栏。"""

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
                "timeline_manifest": timeline_manifest,
                "idempotency_key": idempotency_key,
            }
        )
        return {
            "run_id": run_id,
            "pipeline_id": pipeline_id,
            "timeline_manifest": timeline_manifest,
            "status": "accepted",
            "call_index": len(self.calls),
        }


class WritingGateway:
    """确定性模型替身：为六个阶段给出合法合成产物。"""

    def __init__(self, *, unknown_first: bool = False) -> None:
        self.invocations: list[ModelInvocationRequest] = []
        self.unknown_first = unknown_first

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
        if self.unknown_first and len(self.invocations) == 1:
            raise RuntimeError("synthetic unknown provider outcome")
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
            upstream_request_id=Identifier(f"fake-upstream-{len(self.invocations)}"),
            usage=Usage(input_tokens=1, output_tokens=1, total_tokens=2),
            usage_unavailable_reason=None,
        )


def _creator_payload(stage: StageId, context: dict[str, Any]) -> dict[str, Any]:
    input_refs = context["input_refs"]
    if stage is StageId.brief:
        return {
            "creative_goal": "验证失败恢复与退回接线。",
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
            "source_scene_script_version_id": input_refs["scene_script"]["version_id"],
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
    gateway,
    *,
    pipeline_services: PipelineToolServices | None = None,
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

    from gw.api.agent_integration import build_agent_integration
    from gw.api.app import create_app
    from gw.core.runtime_paths import resolve_runtime_paths

    paths = resolve_runtime_paths()
    runtime_db = SQLiteDatabase(
        Path("agent/runtime.sqlite3"), trusted_root=paths.data_root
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
            artifact_writeback=lambda _payload: None,
            start_worker=False,
        )
    )


def _deny_network(monkeypatch: pytest.MonkeyPatch) -> None:
    loopback = {"127.0.0.1", "::1", "localhost"}

    def is_loopback(address: Any) -> bool:
        if isinstance(address, tuple) and address:
            return str(address[0]) in loopback
        return str(address) in loopback

    def blocked(*_args: Any, **_kwargs: Any) -> Any:
        raise AssertionError("T6d 测试禁止任何外部网络连接。")

    original_socket = socket.socket
    original_create_connection = socket.create_connection

    class NoNetworkSocket(original_socket):
        def connect(self, address: Any) -> None:
            if is_loopback(address):
                return super().connect(address)
            blocked(address)
            return None

        def connect_ex(self, address: Any) -> int:
            if is_loopback(address):
                return super().connect_ex(address)
            blocked(address)
            raise AssertionError("unreachable")

    def guarded_create_connection(address: Any, *args: Any, **kwargs: Any):
        if is_loopback(address):
            return original_create_connection(address, *args, **kwargs)
        blocked(address)
        raise AssertionError("unreachable")

    monkeypatch.setattr(socket, "socket", NoNetworkSocket)
    monkeypatch.setattr(socket, "create_connection", guarded_create_connection)


def _portal_call(portal: Any, function: Any, *args: Any, **kwargs: Any) -> Any:
    async def invoke() -> Any:
        return await function(*args, **kwargs)

    return portal.call(invoke)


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
    idempotency_key: str = "t6d-create-1",
) -> tuple[str, str]:
    setup = client.post(
        "/api/asset-auth/local/setup",
        json={"username": "t6d-owner", "password": _PASSWORD},
    )
    assert setup.status_code == 201, setup.text
    created = client.post(
        "/api/asset-registry/projects",
        json={"name": "T6d recovery fixture", "project_type": "film"},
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
            "user_goal": "验证失败恢复与退回接线。",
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


def _advance_stages(client: TestClient, stages: int) -> None:
    integration = client.app.state.agent_integration
    for _ in range(stages):
        _portal_call(client.portal,integration.worker.run_once)


def _runtime_state(client: TestClient, run_id: str) -> dict[str, Any]:
    return _portal_call(client.portal,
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


def _approved_gate(
    store: GateStore,
    *,
    run_id: str,
    gate_id: str,
    kind: GateKind,
    stage_attempt_id: Identifier,
    artifact_version_id: Identifier | None = None,
):
    record = store.create(
        gate_id=Identifier(gate_id),
        run_id=Identifier(run_id),
        kind=kind,
        request_id="request:t6d-gate",
        stage_attempt_id=stage_attempt_id,
    )
    return store.transition(
        gate_id=record.gate_id,
        target=GateState.approved,
        actor_id=Identifier("actor:t6d-owner"),
        reason="用户批准阶段门禁。",
        expected_version=0,
        request_id=f"request:t6d-gate-approve:{gate_id}",
        stage_attempt_id=stage_attempt_id,
        artifact_version_id=artifact_version_id,
    )


def _budget() -> BudgetDecision:
    return BudgetDecision(
        state=BudgetState.allowed,
        amount=None,
        currency=None,
        reason=Reason("t6d-approved-budget"),
    )


def test_ac1_gate_pause_resume_preserves_scope_and_rejects_illegal_transitions(
    tmp_path, monkeypatch
) -> None:
    app = _new_app(
        tmp_path,
        monkeypatch,
        WritingGateway(),
        pipeline_services=PipelineToolServices(
            stage_candidate=RecordingStageCandidateService()
        ),
    )
    with _open_client(app) as client:
        _deny_network(monkeypatch)
        project_id, run_id = _create_run(
            client, mode="approval", idempotency_key="t6d-ac1-create"
        )
        _advance_stages(client, 1)
        integration = client.app.state.agent_integration
        service = integration.service
        state = _runtime_state(client, run_id)
        review = state["pending_review"]
        stage_attempt_id = Identifier(review["stage_attempt_id"])
        artifact_version_id = Identifier(review["artifact_version_id"])
        gate = service.gate_store.create(
            gate_id=Identifier("gate:t6d-ac1"),
            run_id=Identifier(run_id),
            kind=GateKind.script,
            request_id="request:t6d-ac1-gate",
            stage_attempt_id=stage_attempt_id,
        )
        run = _portal_call(client.portal,
            integration.repository.read_run_by_id, Identifier(run_id)
        )
        assert run.status is RunStatus.waiting_review

        paused = _portal_call(client.portal,
            service.pause_run,
            Identifier(project_id),
            Identifier(run_id),
            expected_version=run.version.root,
            idempotency_key=Identifier("t6d-ac1-pause"),
            reason="等待门禁确认前先暂停。",
        )
        assert paused.status is RunStatus.paused
        assert service.gate_store.get(gate.gate_id) == gate
        paused_state = _runtime_state(client, run_id)
        assert paused_state["resume_status"] == "waiting_review"
        assert paused_state["pending_review"] == review

        with pytest.raises(DomainError) as repeat_pause:
            _portal_call(client.portal,
                service.pause_run,
                Identifier(project_id),
                Identifier(run_id),
                expected_version=paused.version.root,
                idempotency_key=Identifier("t6d-ac1-pause-again"),
            )
        assert repeat_pause.value.code is ErrorCode.REVISION_CONFLICT

        events_before = _portal_call(client.portal,
            service.list_events, Identifier(run_id), None, 200
        )
        with pytest.raises(DomainError) as blocked_resume:
            _portal_call(client.portal,
                service.resume_run,
                Identifier(project_id),
                Identifier(run_id),
                expected_version=paused.version.root,
                idempotency_key=Identifier("t6d-ac1-resume-blocked"),
            )
        assert blocked_resume.value.code is ErrorCode.MANUAL_REVIEW_REQUIRED
        after_blocked = _portal_call(client.portal,
            integration.repository.read_run_by_id, Identifier(run_id)
        )
        assert after_blocked.version.root == paused.version.root
        assert _runtime_state(client, run_id)["pending_review"] == review
        assert service.gate_store.get(gate.gate_id) == gate
        events_after = _portal_call(client.portal,
            service.list_events, Identifier(run_id), None, 200
        )
        assert events_after == events_before

        actor_id = Identifier(integration.get_binding(run_id)["actor_id"])
        decided = _portal_call(client.portal,
            service.submit_review_decision,
            GateDecisionRequest(
                request_id="request:t6d-ac1-decision",
                run_id=Identifier(run_id),
                gate_id=gate.gate_id,
                target=GateState.approved,
                reason="确认门禁批准。",
                expected_version=0,
                idempotency_key=Identifier("t6d-ac1-decision-key"),
            ),
            actor_id=actor_id,
        )
        assert decided.signal is GateDecisionSignal.continue_execution
        assert decided.record.state is GateState.approved
        assert decided.record.stage_attempt_id == stage_attempt_id
        assert decided.record.artifact_version_id == artifact_version_id

        after_decision = _portal_call(client.portal,
            integration.repository.read_run_by_id, Identifier(run_id)
        )
        assert after_decision.version.root > paused.version.root
        with pytest.raises(DomainError) as stale_resume:
            _portal_call(client.portal,
                service.resume_run,
                Identifier(project_id),
                Identifier(run_id),
                expected_version=after_decision.version.root - 1,
                idempotency_key=Identifier("t6d-ac1-resume-stale"),
            )
        assert stale_resume.value.code is ErrorCode.REVISION_CONFLICT

        resumed = _portal_call(client.portal,
            service.resume_run,
            Identifier(project_id),
            Identifier(run_id),
            expected_version=after_decision.version.root,
            idempotency_key=Identifier("t6d-ac1-resume-ok"),
        )
        assert resumed.status is RunStatus.waiting_review
        resumed_state = _runtime_state(client, run_id)
        assert resumed_state["pending_review"] == review
        assert resumed_state["resume_status"] == "waiting_review"
        assert service.gate_store.get(gate.gate_id) == decided.record

        with pytest.raises(DomainError) as illegal_resume:
            _portal_call(client.portal,
                service.resume_run,
                Identifier(project_id),
                Identifier(run_id),
                expected_version=resumed.version.root,
                idempotency_key=Identifier("t6d-ac1-resume-illegal"),
            )
        assert illegal_resume.value.code is ErrorCode.REVISION_CONFLICT
        _assert_no_paths_or_credentials(resumed.model_dump(mode="json"))
        _assert_no_paths_or_credentials(resumed_state)
        _assert_no_paths_or_credentials(
            [item.model_dump(mode="json") for item in events_before.events]
        )


def test_ac2_tool_failure_retry_keeps_approved_artifact_and_durable_memo(
    tmp_path, monkeypatch
) -> None:
    candidate = FailOnceStageCandidateService()
    app = _new_app(
        tmp_path,
        monkeypatch,
        WritingGateway(),
        pipeline_services=PipelineToolServices(stage_candidate=candidate),
    )
    with _open_client(app) as client:
        _deny_network(monkeypatch)
        _, run_id = _create_run(client, idempotency_key="t6d-ac2-retry")
        integration = client.app.state.agent_integration
        service = integration.service
        writebacks: list[dict[str, Any]] = []
        service.artifact_writeback = writebacks.append
        _advance_stages(client, 1)
        state = _runtime_state(client, run_id)
        brief_version = state["current_artifacts_by_stage"]["brief"]
        brief_writeback = writebacks[0]
        artifact = _portal_call(client.portal,
            service.artifacts.get_version,
            Identifier(brief_writeback["metadata"]["artifact_id"]),
            Identifier(brief_version),
        )
        assert artifact is not None
        attempts = _portal_call(client.portal,
            integration.repository.get_attempts, Identifier(run_id)
        )
        brief_attempt = next(item for item in attempts if item.stage is StageId.brief)
        old_gate = _approved_gate(
            service.gate_store,
            run_id=run_id,
            gate_id="gate:t6d-ac2-script-old",
            kind=GateKind.script,
            stage_attempt_id=Identifier("attempt:historical"),
            artifact_version_id=Identifier(brief_version),
        )
        gate = _approved_gate(
            service.gate_store,
            run_id=run_id,
            gate_id="gate:t6d-ac2-script",
            kind=GateKind.script,
            stage_attempt_id=brief_attempt.stage_attempt_id,
            artifact_version_id=Identifier(brief_version),
        )
        actor_id = Identifier(integration.get_binding(run_id)["actor_id"])
        key = f"stage-tool:{brief_attempt.stage_attempt_id.root}:script_generate"
        payload = {
            "run_id": run_id,
            "stage": "full_script",
            "idempotency_key": key,
        }
        with pytest.raises(DomainError) as wrong_scope:
            _portal_call(
                client.portal,
                service.registry.invoke_tool,
                "script_generate",
                actor_id,
                {
                    "run_id": run_id,
                    "stage": "full_script",
                    "idempotency_key": "stage-tool:attempt:unbound:script_generate",
                },
                budget=_budget(),
            )
        assert wrong_scope.value.code is ErrorCode.MANUAL_REVIEW_REQUIRED
        assert candidate.calls == []
        assert service.gate_store.get(old_gate.gate_id) == old_gate
        with pytest.raises(RuntimeError):
            _portal_call(client.portal,
                service.registry.invoke_tool,
                "script_generate",
                actor_id,
                payload,
                budget=_budget(),
            )
        assert len(candidate.calls) == 1
        assert service.gate_store.get(gate.gate_id) == gate
        assert (
            _portal_call(client.portal,
                service.artifacts.get_version,
                Identifier(brief_writeback["metadata"]["artifact_id"]),
                Identifier(brief_version),
            )
            is not None
        )

        second = _portal_call(client.portal,
            service.registry.invoke_tool,
            "script_generate",
            actor_id,
            payload,
            budget=_budget(),
        )
        assert len(candidate.calls) == 2
        assert second["call_index"] == 2
        third = _portal_call(client.portal,
            service.registry.invoke_tool,
            "script_generate",
            actor_id,
            payload,
            budget=_budget(),
        )
        assert third == second
        assert len(candidate.calls) == 2

        database_path = Path(tmp_path / "data" / "agent" / "runtime.sqlite3")
        reopened_store = GateStore(
            SQLiteDatabase(database_path, trusted_root=tmp_path)
        )
        reopened_registry = CapabilityRegistry()
        register_pipeline_tools(
            reopened_registry,
            services=PipelineToolServices(
                stage_candidate=candidate, gate_store=reopened_store
            ),
        )
        restarted = _portal_call(client.portal,
            reopened_registry.invoke_tool,
            "script_generate",
            actor_id,
            payload,
            budget=_budget(),
        )
        assert restarted == second
        assert len(candidate.calls) == 2
        assert reopened_store.get(gate.gate_id) == gate


def test_m1_same_idempotency_key_with_changed_payload_conflicts_in_both_paths(
    tmp_path, monkeypatch
) -> None:
    """M1：进程内缓存与 SQLite 冷读均拒绝指纹冲突且不覆写既有 memo 行。"""
    candidate = RecordingStageCandidateService()
    timeline = RecordingTimelineComposeService()
    app = _new_app(
        tmp_path,
        monkeypatch,
        WritingGateway(),
        pipeline_services=PipelineToolServices(
            stage_candidate=candidate,
            timeline_compose=timeline,
            timeline_cost_state=ToolCostState.free,
        ),
    )
    with _open_client(app) as client:
        _deny_network(monkeypatch)
        project_id, run_id = _create_run(client, idempotency_key="t6d-m1-conflict")
        integration = client.app.state.agent_integration
        service = integration.service
        actor_id = Identifier(integration.get_binding(run_id)["actor_id"])
        idempotency_key = "timeline-idem-conflict-0001"
        payload = {
            "run_id": run_id,
            "project_id": project_id,
            "pipeline_id": "pipeline-t6d-m1",
            "timeline_manifest": {"tracks": [{"track_id": "track-01", "clips": []}]},
            "idempotency_key": idempotency_key,
        }
        first = _portal_call(
            client.portal,
            service.registry.invoke_tool,
            "timeline_compose",
            actor_id,
            payload,
            budget=_budget(),
        )
        assert first["call_index"] == 1
        assert len(timeline.calls) == 1

        database_path = Path(tmp_path / "data" / "agent" / "runtime.sqlite3")
        memo_query = (
            "SELECT request_fingerprint, result_json FROM agent_tool_memo"
            " WHERE run_id=? AND idempotency_key=?"
        )
        with sqlite3.connect(database_path) as connection:
            row_before = connection.execute(
                memo_query, (run_id, idempotency_key)
            ).fetchone()
        assert row_before is not None

        changed = dict(payload)
        changed["timeline_manifest"] = {
            "tracks": [{"track_id": "track-02", "clips": [{"clip_id": "c-01"}]}]
        }
        with pytest.raises(DomainError) as memory_conflict:
            _portal_call(
                client.portal,
                service.registry.invoke_tool,
                "timeline_compose",
                actor_id,
                changed,
                budget=_budget(),
            )
        assert memory_conflict.value.code is ErrorCode.IDEMPOTENCY_CONFLICT
        assert len(timeline.calls) == 1
        with sqlite3.connect(database_path) as connection:
            row_after_memory = connection.execute(
                memo_query, (run_id, idempotency_key)
            ).fetchone()
        assert row_after_memory == row_before

        reopened_db = SQLiteDatabase(database_path, trusted_root=tmp_path)
        reopened_store = GateStore(reopened_db)
        reopened_registry = CapabilityRegistry()
        register_pipeline_tools(
            reopened_registry,
            services=PipelineToolServices(
                stage_candidate=candidate,
                timeline_compose=timeline,
                timeline_cost_state=ToolCostState.free,
                gate_store=reopened_store,
            ),
        )
        with pytest.raises(DomainError) as cold_conflict:
            _portal_call(
                client.portal,
                reopened_registry.invoke_tool,
                "timeline_compose",
                actor_id,
                changed,
                budget=_budget(),
            )
        assert cold_conflict.value.code is ErrorCode.IDEMPOTENCY_CONFLICT
        assert len(timeline.calls) == 1
        with sqlite3.connect(database_path) as connection:
            row_after_cold = connection.execute(
                memo_query, (run_id, idempotency_key)
            ).fetchone()
        assert row_after_cold == row_before


def test_m2_timeline_gate_lookup_uses_attempt_scope_across_rollbacks(
    tmp_path, monkeypatch
) -> None:
    """M2：多轮退回后按新尝试作用域解析 master_output，旧批准不授权新尝试。"""
    candidate = RecordingStageCandidateService()
    timeline = RecordingTimelineComposeService()
    app = _new_app(
        tmp_path,
        monkeypatch,
        WritingGateway(),
        pipeline_services=PipelineToolServices(
            stage_candidate=candidate,
            timeline_compose=timeline,
            timeline_cost_state=ToolCostState.metered,
        ),
    )
    with _open_client(app) as client:
        _deny_network(monkeypatch)
        project_id, run_id = _create_run(client, idempotency_key="t6d-m2-scope")
        integration = client.app.state.agent_integration
        service = integration.service
        _advance_stages(client, 3)
        attempts = _portal_call(
            client.portal, integration.repository.get_attempts, Identifier(run_id)
        )
        old_attempt = next(
            item for item in attempts if item.stage is StageId.full_script
        )
        old_gate = _approved_gate(
            service.gate_store,
            run_id=run_id,
            gate_id="gate:t6d-m2-old-master",
            kind=GateKind.master_output,
            stage_attempt_id=old_attempt.stage_attempt_id,
        )
        run = _portal_call(
            client.portal, integration.repository.read_run_by_id, Identifier(run_id)
        )
        rolled = _portal_call(
            client.portal,
            service.request_rollback,
            Identifier(project_id),
            Identifier(run_id),
            target_stage=StageId.full_script,
            expected_version=run.version.root,
            idempotency_key=Identifier("t6d-m2-rollback-key"),
        )
        assert rolled.status is RunStatus.running
        assert rolled.current_stage is StageId.full_script
        attempts_after = _portal_call(
            client.portal, integration.repository.get_attempts, Identifier(run_id)
        )
        new_attempt = next(
            item
            for item in attempts_after
            if item.stage is StageId.full_script
            and item.kind is AttemptKind.rollback
        )
        actor_id = Identifier(integration.get_binding(run_id)["actor_id"])
        payload = {
            "run_id": run_id,
            "project_id": project_id,
            "pipeline_id": "pipeline-t6d-m2",
            "timeline_manifest": {"tracks": [{"track_id": "track-01", "clips": []}]},
            "idempotency_key": (
                f"stage-tool:{new_attempt.stage_attempt_id.root}:timeline_compose"
            ),
        }

        with pytest.raises(DomainError) as old_approval:
            _portal_call(
                client.portal,
                service.registry.invoke_tool,
                "timeline_compose",
                actor_id,
                payload,
                budget=_budget(),
            )
        assert old_approval.value.code is ErrorCode.MANUAL_REVIEW_REQUIRED
        assert timeline.calls == []
        assert service.gate_store.get(old_gate.gate_id) == old_gate

        new_gate = _approved_gate(
            service.gate_store,
            run_id=run_id,
            gate_id="gate:t6d-m2-new-master",
            kind=GateKind.master_output,
            stage_attempt_id=new_attempt.stage_attempt_id,
        )
        assert new_gate.state is GateState.approved
        allowed = _portal_call(
            client.portal,
            service.registry.invoke_tool,
            "timeline_compose",
            actor_id,
            payload,
            budget=_budget(),
        )
        assert allowed["call_index"] == 1
        assert len(timeline.calls) == 1

        unbound_payload = dict(payload)
        unbound_payload["idempotency_key"] = (
            "stage-tool:attempt:t6d-unbound:timeline_compose"
        )
        with pytest.raises(DomainError) as unbound_scope:
            _portal_call(
                client.portal,
                service.registry.invoke_tool,
                "timeline_compose",
                actor_id,
                unbound_payload,
                budget=_budget(),
            )
        assert unbound_scope.value.code is ErrorCode.MANUAL_REVIEW_REQUIRED
        assert len(timeline.calls) == 1

        legacy_registry = CapabilityRegistry()
        register_pipeline_tools(
            legacy_registry,
            services=PipelineToolServices(
                stage_candidate=candidate,
                timeline_compose=timeline,
                timeline_cost_state=ToolCostState.metered,
                gate_store=service.gate_store,
            ),
            gate_lookup=lambda _run_id: GateState.approved,
        )
        legacy_payload = dict(payload)
        legacy_payload["idempotency_key"] = (
            "stage-tool:attempt:t6d-legacy:timeline_compose"
        )
        legacy_result = _portal_call(
            client.portal,
            legacy_registry.invoke_tool,
            "timeline_compose",
            actor_id,
            legacy_payload,
            budget=_budget(),
        )
        assert legacy_result["call_index"] == 2
        assert len(timeline.calls) == 2


def test_ac2_rollback_closes_pending_gates_and_old_approval_cannot_authorize_new_attempt(
    tmp_path, monkeypatch
) -> None:
    candidate = RecordingStageCandidateService()
    app = _new_app(
        tmp_path,
        monkeypatch,
        WritingGateway(),
        pipeline_services=PipelineToolServices(stage_candidate=candidate),
    )
    with _open_client(app) as client:
        _deny_network(monkeypatch)
        project_id, run_id = _create_run(client, idempotency_key="t6d-ac2-rollback")
        integration = client.app.state.agent_integration
        service = integration.service
        _advance_stages(client, 3)
        state_before = _runtime_state(client, run_id)
        upstream_before = dict(state_before["current_artifacts_by_stage"])
        assert set(upstream_before) >= {"brief", "outline_characters", "full_script"}
        attempts = _portal_call(client.portal,
            integration.repository.get_attempts, Identifier(run_id)
        )
        full_attempt = next(
            item for item in attempts if item.stage is StageId.full_script
        )
        old_attempt_id = full_attempt.stage_attempt_id
        old_approved = _approved_gate(
            service.gate_store,
            run_id=run_id,
            gate_id="gate:t6d-ac2-old-approved",
            kind=GateKind.script,
            stage_attempt_id=old_attempt_id,
            artifact_version_id=Identifier(upstream_before["full_script"]),
        )
        pending = service.gate_store.create(
            gate_id=Identifier("gate:t6d-ac2-pending"),
            run_id=Identifier(run_id),
            kind=GateKind.storyboard,
            request_id="request:t6d-ac2-pending",
            stage_attempt_id=old_attempt_id,
        )
        run = _portal_call(client.portal,
            integration.repository.read_run_by_id, Identifier(run_id)
        )
        rolled = _portal_call(client.portal,
            service.request_rollback,
            Identifier(project_id),
            Identifier(run_id),
            target_stage=StageId.full_script,
            expected_version=run.version.root,
            idempotency_key=Identifier("t6d-ac2-rollback-key"),
        )
        assert rolled.status is RunStatus.running
        assert rolled.current_stage is StageId.full_script
        state_after = _runtime_state(client, run_id)
        assert state_after["current_artifacts_by_stage"] == {
            "brief": upstream_before["brief"],
            "outline_characters": upstream_before["outline_characters"],
        }
        assert upstream_before["full_script"] not in state_after["released_versions"]
        for version_id in (
            upstream_before["brief"],
            upstream_before["outline_characters"],
        ):
            assert version_id in state_after["released_versions"]

        stored_pending = service.gate_store.get(pending.gate_id)
        assert stored_pending is not None
        assert stored_pending.state is GateState.rolled_back
        assert stored_pending.history[-1].to_state is GateState.rolled_back
        stored_old = service.gate_store.get(old_approved.gate_id)
        assert stored_old == old_approved
        assert stored_old.state is GateState.approved

        attempts_after = _portal_call(client.portal,
            integration.repository.get_attempts, Identifier(run_id)
        )
        new_attempt = next(
            item
            for item in attempts_after
            if item.stage is StageId.full_script
            and item.kind is AttemptKind.rollback
        )
        assert state_after["pending_attempt_id"] == new_attempt.stage_attempt_id.root
        recovered = _portal_call(client.portal, integration.reconcile_recovery)
        recovered_item = next(
            entry for entry in recovered if entry.run_id.root == run_id
        )
        assert recovered_item.stage_attempt_id == new_attempt.stage_attempt_id
        assert (
            service._stage_capability_gate_state(
                Identifier(run_id),
                GateKind.script,
                stage_attempt_id=new_attempt.stage_attempt_id,
                allow_legacy_fallback=False,
            )
            is None
        )
        assert service.gate_store.resolve_active(
            Identifier(run_id),
            GateKind.script,
            stage_attempt_id=new_attempt.stage_attempt_id,
            allow_legacy_fallback=False,
        ) is None

        fresh = service._request_gate(
            actor_id=Identifier("actor:t6d-owner"),
            run_id=Identifier(run_id),
            kind=GateKind.script,
            stage_attempt_id=new_attempt.stage_attempt_id,
            allow_legacy_fallback=False,
        )
        assert fresh.gate_id != old_approved.gate_id
        assert fresh.state is GateState.pending
        assert fresh.stage_attempt_id == new_attempt.stage_attempt_id
        assert (
            service._stage_capability_gate_state(
                Identifier(run_id),
                GateKind.script,
                stage_attempt_id=new_attempt.stage_attempt_id,
                allow_legacy_fallback=False,
            )
            is GateState.pending
        )

        with pytest.raises(DomainError) as illegal_target:
            _portal_call(client.portal,
                service.request_rollback,
                Identifier(project_id),
                Identifier(run_id),
                target_stage=StageId.full_script,
                expected_version=rolled.version.root,
                idempotency_key=Identifier("t6d-ac2-illegal-rollback"),
            )
        assert illegal_target.value.code is ErrorCode.VALIDATION_FAILED

        with pytest.raises(DomainError) as terminal_edit:
            service.gate_store.transition(
                gate_id=old_approved.gate_id,
                target=GateState.pending,
                actor_id=Identifier("actor:t6d-owner"),
                reason="终态门禁不得被重开。",
                expected_version=old_approved.version.root,
                request_id="request:t6d-ac2-terminal",
            )
        assert terminal_edit.value.code is ErrorCode.VALIDATION_FAILED
        assert not is_transition_allowed(GateState.approved, GateState.pending)
        assert not is_transition_allowed(GateState.rolled_back, GateState.pending)
        _assert_no_paths_or_credentials(state_after)


def test_ac3_restart_restores_run_gates_artifacts_and_worker_binding(
    tmp_path, monkeypatch
) -> None:
    candidate = RecordingStageCandidateService()
    services = PipelineToolServices(stage_candidate=candidate)
    app = _new_app(tmp_path, monkeypatch, WritingGateway(), pipeline_services=services)
    with _open_client(app) as client:
        _deny_network(monkeypatch)
        _, run_id = _create_run(client, idempotency_key="t6d-ac3-restart")
        integration = client.app.state.agent_integration
        service = integration.service
        writebacks: list[dict[str, Any]] = []
        service.artifact_writeback = writebacks.append
        _advance_stages(client, 2)
        state_before = _runtime_state(client, run_id)
        run_before = _portal_call(client.portal,
            integration.repository.read_run_by_id, Identifier(run_id)
        )
        attempts = _portal_call(client.portal,
            integration.repository.get_attempts, Identifier(run_id)
        )
        outline_attempt = next(
            item for item in attempts if item.stage is StageId.outline_characters
        )
        outline_version = state_before["current_artifacts_by_stage"][
            "outline_characters"
        ]
        gate = _approved_gate(
            service.gate_store,
            run_id=run_id,
            gate_id="gate:t6d-ac3-outline",
            kind=GateKind.script,
            stage_attempt_id=outline_attempt.stage_attempt_id,
            artifact_version_id=Identifier(outline_version),
        )
        binding_before = integration.get_binding(run_id)
        assert binding_before is not None
        session_cookie = client.cookies.get("gw_session")
        assert session_cookie
        brief_writeback = writebacks[0]
        assert hashlib.sha256(session_cookie.encode("utf-8")).hexdigest() == (
            binding_before["session_fingerprint"]
        )

    reopened_gateway = WritingGateway()
    reopened_app = _new_app(
        tmp_path, monkeypatch, reopened_gateway, pipeline_services=services
    )
    with _open_client(reopened_app) as reopened:
        reopened.cookies.set("gw_session", session_cookie)
        _deny_network(monkeypatch)
        integration = reopened.app.state.agent_integration
        service = integration.service
        assert integration.get_binding(run_id) == binding_before
        assert service.gate_store.get(gate.gate_id) == gate
        state_after = _runtime_state(reopened, run_id)
        assert state_after["current_artifacts_by_stage"] == state_before[
            "current_artifacts_by_stage"
        ]
        assert state_after["stage_capabilities"] == state_before[
            "stage_capabilities"
        ]
        assert state_after["stage_artifact_writeback"] == state_before[
            "stage_artifact_writeback"
        ]
        artifact = _portal_call(reopened.portal,
            service.artifacts.get_version,
            Identifier(brief_writeback["metadata"]["artifact_id"]),
            Identifier(brief_writeback["provenance"]["artifact_version_id"]),
        )
        assert artifact is not None

        items = _portal_call(reopened.portal,integration.reconcile_recovery)
        item = next(entry for entry in items if entry.run_id.root == run_id)
        assert item.action == "resume_from_business_state"
        assert item.current_stage is run_before.current_stage
        assert item.stage_attempt_id is None
        assert any(saved.gate_id == gate.gate_id for saved in item.gates)
        assert set(state_before["current_artifacts_by_stage"].values()) <= {
            version_id.root for version_id in item.artifact_version_ids
        }

        _portal_call(reopened.portal,integration.worker.run_once)
        run_after = _portal_call(reopened.portal,
            integration.repository.read_run_by_id, Identifier(run_id)
        )
        assert run_after.status is RunStatus.running
        assert run_after.version.root > run_before.version.root
        assert run_after.current_stage is not run_before.current_stage
        assert run_after.paused_reason is None
        _assert_no_paths_or_credentials(run_after.model_dump(mode="json"))
        _assert_no_paths_or_credentials(state_after)
        page = _portal_call(reopened.portal,
            service.list_events, Identifier(run_id), None, 200
        )
        _assert_no_paths_or_credentials(
            [entry.model_dump(mode="json") for entry in page.events]
        )


def test_ac3_unknown_invocation_pauses_and_is_not_replayed_after_restart(
    tmp_path, monkeypatch
) -> None:
    gateway = WritingGateway(unknown_first=True)
    app = _new_app(tmp_path, monkeypatch, gateway)
    with _open_client(app) as client:
        _deny_network(monkeypatch)
        project_id, run_id = _create_run(
            client, mode="approval", idempotency_key="t6d-ac3-unknown"
        )
        integration = client.app.state.agent_integration
        _portal_call(client.portal,integration.worker.run_once)
        run = _portal_call(client.portal,
            integration.repository.read_run_by_id, Identifier(run_id)
        )
        assert run.status is RunStatus.paused
        assert len(gateway.invocations) == 1
        session_cookie = client.cookies.get("gw_session")
        assert session_cookie

    reopened_gateway = WritingGateway()
    reopened_app = _new_app(tmp_path, monkeypatch, reopened_gateway)
    with _open_client(reopened_app) as reopened:
        reopened.cookies.set("gw_session", session_cookie)
        _deny_network(monkeypatch)
        integration = reopened.app.state.agent_integration
        items = _portal_call(reopened.portal,integration.reconcile_recovery)
        item = next(entry for entry in items if entry.run_id.root == run_id)
        assert item.action == "preserve_pause"
        assert len(item.unresolved_invocation_ids) == 1
        service = integration.service
        paused_before = _portal_call(
            reopened.portal,
            integration.repository.read_run_by_id,
            Identifier(run_id),
        )
        with pytest.raises(DomainError) as unresolved_resume:
            _portal_call(
                reopened.portal,
                service.resume_run,
                Identifier(project_id),
                Identifier(run_id),
                expected_version=paused_before.version.root,
                idempotency_key=Identifier("t6d-ac3-unknown-resume"),
            )
        assert unresolved_resume.value.code is ErrorCode.OUTCOME_UNKNOWN
        paused_after = _portal_call(
            reopened.portal,
            integration.repository.read_run_by_id,
            Identifier(run_id),
        )
        assert paused_after.version.root == paused_before.version.root
        _portal_call(reopened.portal,integration.worker.run_once)
        run = _portal_call(reopened.portal,
            integration.repository.read_run_by_id, Identifier(run_id)
        )
        assert run.status is RunStatus.paused
        assert reopened_gateway.invocations == []


def test_gate_store_read_only_blocks_writes_and_legacy_schema_migrates(tmp_path):
    legacy_path = tmp_path / "legacy-gates.sqlite3"
    with sqlite3.connect(legacy_path) as connection:
        connection.executescript(
            """
            CREATE TABLE agent_gates (
                gate_id TEXT PRIMARY KEY,
                run_id TEXT NOT NULL,
                kind TEXT NOT NULL,
                state TEXT NOT NULL,
                version INTEGER NOT NULL CHECK(version >= 0),
                history_json TEXT NOT NULL
            );
            INSERT INTO agent_gates VALUES('legacy-gate','legacy-run','script','pending',0,'[]');
            """
        )
    database = SQLiteDatabase(legacy_path, trusted_root=tmp_path)
    store = GateStore(database)
    columns = {
        row["name"]
        for row in database.connect().execute("PRAGMA table_info(agent_gates)")
    }
    assert {"stage_attempt_id", "artifact_version_id"} <= columns
    legacy = store.get(Identifier("legacy-gate"))
    assert legacy is not None
    assert legacy.stage_attempt_id is None
    assert legacy.artifact_version_id is None
    created = store.create(
        gate_id=Identifier("gate:no-run-row"),
        run_id=Identifier("missing-run-row"),
        kind=GateKind.script,
        request_id="request:t6d-no-fk",
        stage_attempt_id=Identifier("attempt:1"),
        artifact_version_id=Identifier("version:1"),
    )
    assert store.get(created.gate_id) == created
    assert GateStore(database).list_for_run(created.run_id) == (created,)

    record = store.create(
        gate_id=Identifier("gate:readonly"),
        run_id=Identifier("run:readonly"),
        kind=GateKind.script,
        request_id="request:t6d-readonly-create",
    )
    reset_write_window()
    window = get_write_window()
    token = window.begin_quiescing(reason="t6d-read-only-test")
    assert token
    window.mark_frozen()
    window.mark_switching()
    window.mark_read_only(reason="t6d-read-only-test")
    try:
        reopened = GateStore(SQLiteDatabase(legacy_path, trusted_root=tmp_path))
        assert reopened.get(record.gate_id) == record
        with pytest.raises(DomainError) as create_blocked:
            reopened.create(
                gate_id=Identifier("gate:blocked"),
                run_id=Identifier("run:readonly"),
                kind=GateKind.script,
                request_id="request:t6d-readonly-blocked",
            )
        assert create_blocked.value.code is ErrorCode.CAPABILITY_UNSUPPORTED
        with pytest.raises(DomainError) as transition_blocked:
            reopened.transition(
                gate_id=record.gate_id,
                target=GateState.approved,
                actor_id=Identifier("actor:t6d-owner"),
                reason="只读窗口不得写入。",
                expected_version=0,
                request_id="request:t6d-readonly-transition",
            )
        assert transition_blocked.value.code is ErrorCode.CAPABILITY_UNSUPPORTED
        assert reopened.get(record.gate_id) == record
    finally:
        reset_write_window()
