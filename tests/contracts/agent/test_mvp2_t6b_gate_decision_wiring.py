"""QIN-454：非免费/关键工具 Gate 请求、HTTP 决策入口与运行信号接线。"""

from __future__ import annotations

import json
import re
import socket
from collections.abc import Mapping
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from gw.agent_episode.gates import GateKind, GateState
from gw.agent_runtime.errors import DomainError
from gw.agent_runtime.models import (
    AttemptKind,
    AttemptStatus,
    ErrorCode,
    Identifier,
    MessageRole,
    ModelCapabilities,
    ModelInvocationRequest,
    ModelInvocationResult,
    RunStatus,
    ToolCostState,
    ToolRiskLevel,
)
from gw.agent_runtime.policy import ToolRegistration
from gw.agent_runtime.service import (
    TOOL_TO_GATE_KIND,
    GateDecisionRequest,
    GateDecisionSignal,
    ProposedAction,
)

_PASSWORD = "Test2026"  # noqa: S105  # 测试用例固定占位凭据或常量，非真实密钥
_ORIGIN_HEADERS = {"Origin": "http://localhost"}


def _install_or_replace_tool(registry, registration: ToolRegistration) -> None:
    """宿主默认已注册同名流水线工具时显式替换测试替身。"""
    registry.replace_tool(registration)


class FakeGateway:
    """拒绝外部模型调用的测试替身。"""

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
        raise AssertionError("本测试禁止调用模型网关。")


def _new_app(tmp_path: Path, monkeypatch: pytest.MonkeyPatch, gateway: FakeGateway):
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
    monkeypatch.setenv("GW_AGENT_MAX_MODEL_CALLS_PER_RUN", "16")

    from gw.agent_runtime.storage.sqlite import SQLiteDatabase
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
            start_worker=False,
        )
    )


def _deny_network(monkeypatch: pytest.MonkeyPatch) -> None:
    def blocked(*_args: Any, **_kwargs: Any) -> Any:
        raise AssertionError("Gate 接线测试禁止任何网络连接。")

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


def _setup_run(client: TestClient) -> tuple[str, str]:
    setup = client.post(
        "/api/asset-auth/local/setup",
        json={"username": "gate-owner", "password": _PASSWORD},
    )
    assert setup.status_code == 201, setup.text
    created = client.post(
        "/api/asset-registry/projects",
        json={"name": "Gate decision fixture", "project_type": "film"},
    )
    assert created.status_code == 201, created.text
    project_id = created.json()["project"]["project_id"]

    profiles = client.get("/api/agent/config").json()["profiles"]
    profile_id = next(
        item["config_snapshot_id"] for item in profiles if item["mode"] == "approval"
    )
    response = client.post(
        "/api/agent/runs",
        json={
            "project_id": project_id,
            "user_goal": "验证门禁请求和决策接线。",
            "provider_id": "fake",
            "model": "fake-model",
            "mode": "approval",
            "config_snapshot_id": profile_id,
            "input_artifact_refs": [],
            "idempotency_key": "gate-decision-create-1",
            "request_id": "request:gate-decision-create-1",
        },
    )
    assert response.status_code == 202, response.text
    return project_id, response.json()["run_id"]


def _portal_call(portal: Any, function: Any, *args: Any, **kwargs: Any) -> Any:
    async def invoke() -> Any:
        return await function(*args, **kwargs)

    return portal.call(invoke)


def _start_run(client: TestClient, project_id: str, run_id: str) -> Any:
    service = client.app.state.agent_integration.service
    return _portal_call(
        client.portal,
        service.start_run,
        Identifier(project_id),
        Identifier(run_id),
        expected_version=0,
        idempotency_key=Identifier("gate-start-key-1"),
    )


def _decision_request(
    *,
    run_id: str,
    gate_id: Identifier,
    target: GateState,
    expected_version: int,
    suffix: str,
    reason: str = "确认本次门禁决定。",
    idempotency_key: str | None = None,
) -> GateDecisionRequest:
    return GateDecisionRequest(
        request_id=f"request:gate-decision-{suffix}",
        run_id=Identifier(run_id),
        gate_id=gate_id,
        target=target,
        reason=reason,
        expected_version=expected_version,
        idempotency_key=Identifier(idempotency_key or f"gate-decision-key-{suffix}"),
    )


async def _allow_all_permissions(
    _actor_id: Identifier, _permissions: Any
) -> bool:
    return True


def _runtime_state(client: TestClient, run_id: str) -> dict[str, Any]:
    return _portal_call(
        client.portal,
        client.app.state.agent_integration.repository.read_runtime_state,
        Identifier(run_id),
    )


def test_metered_tool_proposal_creates_pending_gate_without_invoking_tool(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    gateway = FakeGateway()
    app = _new_app(tmp_path, monkeypatch, gateway)
    with _open_client(app) as client:
        _deny_network(monkeypatch)
        _, run_id = _setup_run(client)
        integration = client.app.state.agent_integration
        service = integration.service
        actor_id = Identifier(integration.get_binding(run_id)["actor_id"])
        tool_calls: list[Mapping[str, object]] = []

        async def record_tool(arguments: Mapping[str, object]) -> dict[str, str]:
            tool_calls.append(arguments)
            return {"status": "submitted"}

        _install_or_replace_tool(
            service.registry,
            ToolRegistration(
                name="i2v_generate",
                handler=record_tool,
                cost_state=ToolCostState.metered,
            ),
        )
        _install_or_replace_tool(
            service.registry,
            ToolRegistration(
                name="master_render",
                handler=record_tool,
                required_permissions=(Identifier("video.generate"),),
                risk_level=ToolRiskLevel.critical,
                cost_state=ToolCostState.free,
            ),
        )
        _install_or_replace_tool(
            service.registry,
            ToolRegistration(
                name="unmapped_paid_tool",
                handler=record_tool,
                cost_state=ToolCostState.metered,
            ),
        )
        _install_or_replace_tool(
            service.registry,
            ToolRegistration(
                name="storyboard_generate",
                handler=record_tool,
                input_schema={
                    "type": "object",
                    "additionalProperties": False,
                    "properties": {},
                },
                cost_state=ToolCostState.metered,
            ),
        )
        assert TOOL_TO_GATE_KIND["i2v_generate"] is GateKind.i2v_submit
        assert TOOL_TO_GATE_KIND["master_render"] is GateKind.master_output

        record = _portal_call(
            client.portal,
            service.dispatch_proposal,
            actor_id,
            ProposedAction(kind="tool", capability="i2v_generate", arguments={}),
            run_id=Identifier(run_id),
        )

        assert record.kind is GateKind.i2v_submit
        assert record.state is GateState.pending
        assert record.version.root == 0
        assert service.gate_store.get(record.gate_id) == record
        assert tool_calls == []
        assert gateway.invocations == []

        # 重复提案按 (run_id, kind) 复用唯一门禁，不制造第二条记录。
        again = _portal_call(
            client.portal,
            service.dispatch_proposal,
            actor_id,
            ProposedAction(kind="tool", capability="i2v_generate", arguments={}),
            run_id=Identifier(run_id),
        )
        assert again.gate_id == record.gate_id
        assert len(service.list_gates(Identifier(run_id))) == 1

        # 成本 free 但风险 critical 的 master_render 同样必须先建门禁。
        service.registry.authorizer = _allow_all_permissions
        master_gate = _portal_call(
            client.portal,
            service.dispatch_proposal,
            actor_id,
            ProposedAction(kind="tool", capability="master_render", arguments={}),
            run_id=Identifier(run_id),
        )
        assert master_gate.kind is GateKind.master_output
        assert master_gate.state is GateState.pending
        assert tool_calls == []
        assert len(service.list_gates(Identifier(run_id))) == 2
        master_again = _portal_call(
            client.portal,
            service.dispatch_proposal,
            actor_id,
            ProposedAction(kind="tool", capability="master_render", arguments={}),
            run_id=Identifier(run_id),
        )
        assert master_again.gate_id == master_gate.gate_id
        assert len(service.list_gates(Identifier(run_id))) == 2

        # 未映射工具名不被隐式强转；schema 不合法在调用 handler 前被拒绝。
        with pytest.raises(DomainError) as unmapped:
            _portal_call(
                client.portal,
                service.dispatch_proposal,
                actor_id,
                ProposedAction(
                    kind="tool", capability="unmapped_paid_tool", arguments={}
                ),
                run_id=Identifier(run_id),
            )
        assert unmapped.value.code is ErrorCode.VALIDATION_FAILED
        with pytest.raises(DomainError) as invalid_schema:
            _portal_call(
                client.portal,
                service.dispatch_proposal,
                actor_id,
                ProposedAction(
                    kind="tool",
                    capability="storyboard_generate",
                    arguments={"unexpected": True},
                ),
                run_id=Identifier(run_id),
            )
        assert invalid_schema.value.code is ErrorCode.VALIDATION_FAILED
        assert len(service.list_gates(Identifier(run_id))) == 2
        assert tool_calls == []


def test_review_decisions_write_all_gate_states_and_reject_invalid_transition(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    app = _new_app(tmp_path, monkeypatch, FakeGateway())
    with _open_client(app) as client:
        _deny_network(monkeypatch)
        project_id, run_id = _setup_run(client)
        integration = client.app.state.agent_integration
        service = integration.service
        actor_id = Identifier(integration.get_binding(run_id)["actor_id"])
        started = _start_run(client, project_id, run_id)
        assert started.status is RunStatus.running
        assert started.current_stage is not None

        records = [
            service.gate_store.create(
                gate_id=Identifier(f"gate:{state}"),
                run_id=Identifier(run_id),
                kind=kind,
                request_id="request:gate-create",
            )
            for state, kind in (
                ("approved", GateKind.script),
                ("changes", GateKind.storyboard),
                ("rolled", GateKind.i2v_submit),
            )
        ]
        targets = (
            GateState.approved,
            GateState.changes_requested,
            GateState.rolled_back,
        )
        expected_signals = (
            GateDecisionSignal.continue_execution,
            GateDecisionSignal.return_for_rework,
            GateDecisionSignal.stop_at_previous_stable_point,
        )
        requests: list[GateDecisionRequest] = []
        for index, (record, target, expected_signal) in enumerate(
            zip(records, targets, expected_signals, strict=True)
        ):
            request = _decision_request(
                run_id=run_id,
                gate_id=record.gate_id,
                target=target,
                expected_version=0,
                suffix=str(index),
            )
            requests.append(request)
            updated = _portal_call(
                client.portal,
                service.submit_review_decision,
                request,
                actor_id=actor_id,
            )
            assert updated.signal is expected_signal
            assert updated.signal.value == expected_signal.value
            assert updated.record.state is target
            assert service.gate_store.get(record.gate_id) == updated.record

        run = _portal_call(
            client.portal, service.repository.read_run_by_id, Identifier(run_id)
        )
        assert run.status is RunStatus.paused
        assert run.paused_reason is not None
        assert "previous stable point" in run.paused_reason.root
        assert run.version.root == 4
        state = _runtime_state(client, run_id)
        assert state["revision_count_by_stage"]["brief"] == 1
        assert state["resume_status"] == "running"
        assert "pending_attempt_id" not in state
        attempts = _portal_call(
            client.portal, service.repository.get_attempts, Identifier(run_id)
        )
        assert len(attempts) == 1
        assert attempts[0].kind is AttemptKind.revision
        assert attempts[0].status is AttemptStatus.cancelled
        page = _portal_call(
            client.portal, service.list_events, Identifier(run_id), None, 100
        )
        event_types = [item.event_type for item in page.events]
        assert "gate.decision.approved" in event_types
        assert "gate.decision.changes_requested" in event_types
        assert "gate.decision.rolled_back" in event_types

        # 幂等重放：同 key 同请求返回原信号，不再推进 run 版本。
        replayed = _portal_call(
            client.portal,
            service.submit_review_decision,
            requests[0],
            actor_id=actor_id,
        )
        assert replayed.record.state is GateState.approved
        assert replayed.signal is GateDecisionSignal.continue_execution
        unchanged_run = _portal_call(
            client.portal, service.repository.read_run_by_id, Identifier(run_id)
        )
        assert unchanged_run.version.root == 4

        # 同 key 不同请求：幂等冲突，不改变门禁或运行。
        with pytest.raises(DomainError) as conflict:
            _portal_call(
                client.portal,
                service.submit_review_decision,
                GateDecisionRequest(
                    request_id=requests[0].request_id,
                    run_id=requests[0].run_id,
                    gate_id=requests[0].gate_id,
                    target=GateState.rolled_back,
                    reason="另一个理由。",
                    expected_version=0,
                    idempotency_key=requests[0].idempotency_key,
                ),
                actor_id=actor_id,
            )
        assert conflict.value.code is ErrorCode.IDEMPOTENCY_CONFLICT

        changed = service.gate_store.get(records[1].gate_id)
        assert changed is not None and changed.state is GateState.changes_requested
        # 过期版本：409 语义的版本冲突。
        with pytest.raises(DomainError) as stale:
            _portal_call(
                client.portal,
                service.submit_review_decision,
                _decision_request(
                    run_id=run_id,
                    gate_id=records[1].gate_id,
                    target=GateState.approved,
                    expected_version=0,
                    suffix="stale-version",
                ),
                actor_id=actor_id,
            )
        assert stale.value.code is ErrorCode.REVISION_CONFLICT
        # 非法转移：状态与版本保持不变。
        with pytest.raises(DomainError) as invalid:
            _portal_call(
                client.portal,
                service.submit_review_decision,
                _decision_request(
                    run_id=run_id,
                    gate_id=records[1].gate_id,
                    target=GateState.approved,
                    expected_version=changed.version.root,
                    suffix="invalid-transition",
                ),
                actor_id=actor_id,
            )
        assert invalid.value.code is ErrorCode.VALIDATION_FAILED
        assert service.gate_store.get(records[1].gate_id) == changed

        # 终态运行拒绝新的门禁决策。
        cancelled = _portal_call(
            client.portal,
            service.cancel_run,
            Identifier(project_id),
            Identifier(run_id),
            expected_version=4,
            idempotency_key=Identifier("gate-cancel-key-1"),
        )
        assert cancelled.status is RunStatus.cancelled
        late_gate = service.gate_store.create(
            gate_id=Identifier("gate:after-cancel"),
            run_id=Identifier(run_id),
            kind=GateKind.animatic,
            request_id="request:gate-create-late",
        )
        with pytest.raises(DomainError) as terminal:
            _portal_call(
                client.portal,
                service.submit_review_decision,
                _decision_request(
                    run_id=run_id,
                    gate_id=late_gate.gate_id,
                    target=GateState.approved,
                    expected_version=0,
                    suffix="terminal-run",
                ),
                actor_id=actor_id,
            )
        assert terminal.value.code is ErrorCode.REVISION_CONFLICT
        assert service.gate_store.get(late_gate.gate_id) == late_gate


def test_gate_decision_rejects_paths_and_credentials_without_persisting_them(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    app = _new_app(tmp_path, monkeypatch, FakeGateway())
    with _open_client(app) as client:
        _deny_network(monkeypatch)
        _, run_id = _setup_run(client)
        integration = client.app.state.agent_integration
        service = integration.service
        actor_id = Identifier(integration.get_binding(run_id)["actor_id"])
        gate = service.gate_store.create(
            gate_id=Identifier("gate:sensitive-reason"),
            run_id=Identifier(run_id),
            kind=GateKind.i2v_submit,
            request_id="request:gate-create",
        )

        for index, reason in enumerate(
            (r"素材路径 C:\<本地素材库路径>", "api_key=secret-value")
        ):
            request = GateDecisionRequest(
                request_id="request:sensitive-gate-reason",
                run_id=Identifier(run_id),
                gate_id=gate.gate_id,
                target=GateState.approved,
                reason=reason,
                expected_version=0,
                idempotency_key=Identifier(f"gate-sensitive-key-{index}"),
            )
            with pytest.raises(DomainError):
                _portal_call(
                    client.portal,
                    service.submit_review_decision,
                    request,
                    actor_id=actor_id,
                )

        stored = service.gate_store.get(gate.gate_id)
        assert stored == gate
        serialized = json.dumps(stored.model_dump(mode="json"), ensure_ascii=False)
        assert not re.search(r"[A-Za-z]:[\\/]", serialized)
        assert not re.search(
            r"(?i)api[-_ ]?key|token|secret|password|credential", serialized
        )


def test_gate_http_routes_return_frontend_contract_and_commit_audit(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    app = _new_app(tmp_path, monkeypatch, FakeGateway())
    with _open_client(app) as client:
        _deny_network(monkeypatch)
        project_id, run_id = _setup_run(client)
        integration = client.app.state.agent_integration
        service = integration.service
        _start_run(client, project_id, run_id)
        gate = service.gate_store.create(
            gate_id=Identifier("gate:http-approve"),
            run_id=Identifier(run_id),
            kind=GateKind.script,
            request_id="request:gate-http-create",
        )

        listed = client.get(f"/api/agent/runs/{run_id}/gates")
        assert listed.status_code == 200, listed.text
        gates = listed.json()["gates"]
        assert len(gates) == 1
        assert gates[0]["gate_id"] == gate.gate_id.root
        assert gates[0]["run_id"] == run_id
        assert gates[0]["kind"] == "script"
        assert gates[0]["state"] == "pending"
        assert gates[0]["version"] == 0
        assert gates[0]["summary"] == ""

        body = {
            "expected_version": 0,
            "decision": "approve",
            "reason": "确认通过",
            "idempotency_key": "http-gate-decision-1",
            "request_id": "request:http-gate-1",
        }
        decided = client.post(
            f"/api/agent/runs/{run_id}/gates/{gate.gate_id.root}/decision",
            json=body,
        )
        assert decided.status_code == 200, decided.text
        payload = decided.json()
        assert payload["signal"] == "continue_execution"
        assert payload["gate"]["state"] == "approved"
        assert payload["gate"]["version"] == 1
        assert payload["gate"]["summary"] == "确认通过"

        run_payload = client.get(f"/api/agent/runs/{run_id}").json()
        assert run_payload["status"] == "running"
        assert run_payload["version"] == 2

        # 同幂等键重放：响应稳定且不再推高 run 版本。
        replayed = client.post(
            f"/api/agent/runs/{run_id}/gates/{gate.gate_id.root}/decision",
            json=body,
        )
        assert replayed.status_code == 200, replayed.text
        assert replayed.json()["gate"]["version"] == 1
        assert client.get(f"/api/agent/runs/{run_id}").json()["version"] == 2

        # 陈旧版本：409 + 统一 detail 错误包，门禁保持不变。
        stale = client.post(
            f"/api/agent/runs/{run_id}/gates/{gate.gate_id.root}/decision",
            json={
                **body,
                "decision": "rolled_back",
                "expected_version": 0,
                "idempotency_key": "http-gate-decision-2",
                "request_id": "request:http-gate-2",
            },
        )
        assert stale.status_code == 409, stale.text
        assert stale.json()["detail"]["code"] == "REVISION_CONFLICT"
        assert service.gate_store.get(gate.gate_id).state is GateState.approved

        # 非法决策取值按统一 400 错误包拒绝。
        invalid = client.post(
            f"/api/agent/runs/{run_id}/gates/{gate.gate_id.root}/decision",
            json={**body, "decision": "not-a-decision"},
        )
        assert invalid.status_code == 400, invalid.text
        assert invalid.json()["detail"]["code"] == "INVALID_REQUEST"


def test_gate_decision_replay_requires_authorization_after_permission_revoked(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    app = _new_app(tmp_path, monkeypatch, FakeGateway())
    with _open_client(app) as client:
        _deny_network(monkeypatch)
        project_id, run_id = _setup_run(client)
        integration = client.app.state.agent_integration
        service = integration.service
        actor_id = Identifier(integration.get_binding(run_id)["actor_id"])
        _start_run(client, project_id, run_id)
        gate = service.gate_store.create(
            gate_id=Identifier("gate:replay-auth"),
            run_id=Identifier(run_id),
            kind=GateKind.script,
            request_id="request:gate-replay-auth-create",
        )
        request = _decision_request(
            run_id=run_id,
            gate_id=gate.gate_id,
            target=GateState.approved,
            expected_version=0,
            suffix="replay-auth",
        )
        decided = _portal_call(
            client.portal,
            service.submit_review_decision,
            request,
            actor_id=actor_id,
        )
        assert decided.signal is GateDecisionSignal.continue_execution
        assert service.gate_store.get(gate.gate_id) == decided.record

        # 权限撤销后，即使携带原幂等键重放也必须先拒绝，不能命中历史响应。
        service.execution_authorizer = lambda *_args: False
        with pytest.raises(DomainError) as denied:
            _portal_call(
                client.portal,
                service.submit_review_decision,
                request,
                actor_id=actor_id,
            )
        assert denied.value.code is ErrorCode.NOT_AUTHORIZED
        assert service.gate_store.get(gate.gate_id) == decided.record
        run = _portal_call(
            client.portal, service.repository.read_run_by_id, Identifier(run_id)
        )
        assert run.version.root == 2


def test_gate_decision_commit_failure_rolls_back_gate_transition(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    app = _new_app(tmp_path, monkeypatch, FakeGateway())
    with _open_client(app) as client:
        _deny_network(monkeypatch)
        project_id, run_id = _setup_run(client)
        integration = client.app.state.agent_integration
        service = integration.service
        actor_id = Identifier(integration.get_binding(run_id)["actor_id"])
        _start_run(client, project_id, run_id)
        gate = service.gate_store.create(
            gate_id=Identifier("gate:atomic-rollback"),
            run_id=Identifier(run_id),
            kind=GateKind.i2v_submit,
            request_id="request:gate-atomic-create",
        )
        request = _decision_request(
            run_id=run_id,
            gate_id=gate.gate_id,
            target=GateState.approved,
            expected_version=0,
            suffix="atomic-rollback",
        )
        original_transition = service.gate_store.transition_in_transaction

        def fail_after_gate_write(connection, **kwargs: Any) -> Any:
            original_transition(connection, **kwargs)
            raise RuntimeError("simulated commit failure after gate write")

        monkeypatch.setattr(
            service.gate_store, "transition_in_transaction", fail_after_gate_write
        )
        with pytest.raises(RuntimeError, match="simulated commit failure"):
            _portal_call(
                client.portal,
                service.submit_review_decision,
                request,
                actor_id=actor_id,
            )
        # 门禁写入与运行提交同事务：提交失败后门禁必须回滚到 pending/version 0。
        assert service.gate_store.get(gate.gate_id) == gate
        run = _portal_call(
            client.portal, service.repository.read_run_by_id, Identifier(run_id)
        )
        assert run.version.root == 1

        monkeypatch.setattr(
            service.gate_store, "transition_in_transaction", original_transition
        )
        retried = _portal_call(
            client.portal,
            service.submit_review_decision,
            request,
            actor_id=actor_id,
        )
        assert retried.record.state is GateState.approved
        assert retried.record.version.root == 1
        run_after = _portal_call(
            client.portal, service.repository.read_run_by_id, Identifier(run_id)
        )
        assert run_after.version.root == 2