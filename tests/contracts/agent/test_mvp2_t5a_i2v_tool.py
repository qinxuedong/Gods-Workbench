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

"""QIN-460（MVP2-T5a）I2V 工具注册、付费门禁与幂等契约。

所有工具调用均经 ``CapabilityRegistry.invoke_tool`` 走完整策略链路（权限、
schema、预算、门禁与有界幂等），不再绕过注册表直调 ``handler``。
"""

from __future__ import annotations

import asyncio
from collections.abc import Sequence
from pathlib import Path
from typing import Any

import pytest
import yaml
from jsonschema import Draft202012Validator

from gw.agent_episode.gates import GateKind, GateState, GateStore
from gw.agent_runtime.adapters.pipeline_tools import (
    _MEMO_MAX_ENTRIES,
    PipelineToolServices,
    register_pipeline_tools,
)
from gw.agent_runtime.errors import DomainError
from gw.agent_runtime.models import (
    BudgetDecision,
    BudgetState,
    ErrorCode,
    Identifier,
    Reason,
    ToolCostState,
    ToolRiskLevel,
)
from gw.agent_runtime.policy import CapabilityRegistry
from gw.agent_runtime.storage.sqlite import SQLiteDatabase

# 伪造的服务返回值标记（仅用于断言清洗器剔除了凭据类字段，非真实凭据）。
_FAKE_KEY_MARKER = "fake-key-marker"
_FAKE_TOKEN_MARKER = "fake-token-marker"  # noqa: S105  # 测试用例固定占位凭据或常量，非真实密钥
_FAKE_AUTH_MARKER = "fake-auth-marker"
_ACTOR = Identifier("actor-001")


async def _allow_video_generate(
    actor_id: Identifier, required_permissions: Sequence[Identifier]
) -> bool:
    del actor_id
    granted = {"video.generate"}
    return {perm.root for perm in required_permissions}.issubset(granted)


async def _deny_all_permissions(
    actor_id: Identifier, required_permissions: Sequence[Identifier]
) -> bool:
    del actor_id, required_permissions
    return False


class RecordingStageService:
    async def generate_stage_candidate(self, **kwargs: Any) -> dict[str, Any]:
        return dict(kwargs)


class RecordingVideoTaskService:
    def __init__(self, extra_result: dict[str, Any] | None = None) -> None:
        self.calls: list[dict[str, Any]] = []
        self._extra_result = dict(extra_result or {})

    def create_generation(
        self, payload: dict[str, Any], key_value: str | None, context: Any
    ) -> dict[str, Any]:
        self.calls.append(
            {"payload": payload, "key_value": key_value, "context": context}
        )
        base = {
            "job_id": f"job_{len(self.calls):03d}",
            "artifact_path": "/<asset-path>/generated.mp4",
            "summary": (
                "encoded from /home/creator/frame.png and "
                r"C:\Users\creator\shot.png via \\nas-host\share\clip.mp4"
            ),
            "relative_ref": "assets/clips/shot01.mp4",
            "status_url": "https://example.invalid/jobs/job_001",
            "provider_api_key": _FAKE_KEY_MARKER,
            "access_token": _FAKE_TOKEN_MARKER,
            "authorization": _FAKE_AUTH_MARKER,
        }
        base.update(self._extra_result)
        return base


@pytest.fixture
def registry() -> CapabilityRegistry:
    return CapabilityRegistry(authorizer=_allow_video_generate)


@pytest.fixture
def gate_store(tmp_path: Path) -> GateStore:
    return GateStore(
        SQLiteDatabase(tmp_path / "gates.sqlite3", trusted_root=tmp_path)
    )


def _budget() -> BudgetDecision:
    return BudgetDecision(
        state=BudgetState.allowed,
        amount=None,
        currency=None,
        reason=Reason("test-approved-i2v-budget"),
    )


def _payload(**overrides: Any) -> dict[str, Any]:
    payload: dict[str, Any] = {
        "run_id": "run-001",
        "idempotency_key": "idem-0001",
        "provider_id": "provider-test",
        "model": "video-model-test",
        "prompt": "A short test scene.",
        "duration": 5,
        "aspect_ratio": "16:9",
        "production_context": {
            "project_id": "project-001",
            "canvas_id": "canvas-001",
            "entity_id": "entity-001",
        },
    }
    payload.update(overrides)
    return payload


def _create_gate(
    store: GateStore,
    *,
    run_id: str = "run-001",
    kind: GateKind = GateKind.i2v_submit,
    gate_id: str = "gate-001",
    state: GateState = GateState.pending,
) -> None:
    record = store.create(
        gate_id=Identifier(gate_id),
        run_id=Identifier(run_id),
        kind=kind,
        request_id="create-gate",
    )
    if state is not GateState.pending:
        store.transition(
            gate_id=record.gate_id,
            target=state,
            actor_id=Identifier("user-001"),
            reason=f"transition gate to {state.value}",
            expected_version=0,
            request_id=f"transition-{state.value}",
        )


def _register_i2v(
    registry: CapabilityRegistry,
    *,
    gate_store: GateStore | None,
    video_service: RecordingVideoTaskService | None = None,
    context: Any | None = None,
    pass_video_service: bool = True,
    pass_context: bool = True,
) -> RecordingVideoTaskService | None:
    service = (
        (video_service or RecordingVideoTaskService())
        if pass_video_service
        else None
    )
    video_context = (
        (context if context is not None else object()) if pass_context else None
    )
    register_pipeline_tools(
        registry,
        services=PipelineToolServices(
            stage_candidate=RecordingStageService(),
            video_task=service,
            gate_store=gate_store,
            video_context=video_context,
        ),
    )
    return service


def _invoke_i2v(
    registry: CapabilityRegistry,
    arguments: dict[str, Any] | None = None,
    *,
    budget: BudgetDecision | None = None,
    omit_budget: bool = False,
) -> Any:
    effective_budget = None if omit_budget else (budget or _budget())
    return asyncio.run(
        registry.invoke_tool(
            "i2v_generate",
            _ACTOR,
            _payload() if arguments is None else arguments,
            budget=effective_budget,
        )
    )


def test_i2v_tool_is_registered_with_schema_risk_cost_and_permission(registry):
    _register_i2v(registry, gate_store=None)

    tool = registry.get_tool("i2v_generate")
    Draft202012Validator.check_schema(dict(tool.input_schema))
    assert Draft202012Validator(dict(tool.input_schema)).is_valid(_payload())
    assert tool.input_schema["additionalProperties"] is False
    assert tool.risk_level is ToolRiskLevel.high
    assert tool.cost_state is ToolCostState.metered
    assert tool.idempotency_supported is True
    assert tool.required_permissions == (Identifier("video.generate"),)


def test_i2v_requires_video_generate_permission_through_registry(gate_store):
    """未授 video.generate 权限时（含默认 deny_by_default），invoke_tool 必须拒绝。"""
    _create_gate(gate_store, state=GateState.approved)
    for unauthorized_registry in (
        CapabilityRegistry(),
        CapabilityRegistry(authorizer=_deny_all_permissions),
    ):
        service = _register_i2v(unauthorized_registry, gate_store=gate_store)
        with pytest.raises(DomainError) as excinfo:
            _invoke_i2v(unauthorized_registry)
        assert excinfo.value.code is ErrorCode.NOT_AUTHORIZED
        assert service is not None
        assert service.calls == []


def test_i2v_requires_explicit_allowed_budget_through_registry(registry, gate_store):
    """metered 工具经 invoke_tool 调用必须携带已批准预算。"""
    service = _register_i2v(registry, gate_store=gate_store)
    _create_gate(gate_store, state=GateState.approved)

    with pytest.raises(DomainError) as missing_budget:
        _invoke_i2v(registry, omit_budget=True)
    assert missing_budget.value.code is ErrorCode.QUOTA_EXCEEDED

    denied = BudgetDecision(
        state=BudgetState.denied,
        amount=None,
        currency=None,
        reason=Reason("budget-denied"),
    )
    with pytest.raises(DomainError) as denied_budget:
        _invoke_i2v(registry, budget=denied)
    assert denied_budget.value.code is ErrorCode.QUOTA_EXCEEDED
    assert service is not None
    assert service.calls == []


@pytest.mark.parametrize(
    "gate_state",
    [None, GateState.pending, GateState.changes_requested, GateState.rolled_back],
)
def test_i2v_requires_a_unique_approved_gate_before_calling_service(
    registry, gate_store, gate_state
):
    service = _register_i2v(registry, gate_store=gate_store)
    if gate_state is not None:
        _create_gate(gate_store, state=gate_state)

    with pytest.raises(DomainError) as excinfo:
        _invoke_i2v(registry)

    assert excinfo.value.code is ErrorCode.MANUAL_REVIEW_REQUIRED
    assert service is not None
    assert service.calls == []


def test_i2v_rejects_missing_gate_store_and_wrong_gate_kind(registry, gate_store):
    """无 gate_store 或仅存在其他类型已批准门禁时一律 fail closed。"""
    no_store_registry = CapabilityRegistry(authorizer=_allow_video_generate)
    no_store_service = _register_i2v(no_store_registry, gate_store=None)
    with pytest.raises(DomainError) as no_store_exc:
        _invoke_i2v(no_store_registry)
    assert no_store_exc.value.code is ErrorCode.MANUAL_REVIEW_REQUIRED
    assert no_store_service is not None
    assert no_store_service.calls == []

    service = _register_i2v(registry, gate_store=gate_store)
    _create_gate(gate_store, kind=GateKind.script, state=GateState.approved)
    with pytest.raises(DomainError) as wrong_kind_exc:
        _invoke_i2v(registry)
    assert wrong_kind_exc.value.code is ErrorCode.MANUAL_REVIEW_REQUIRED
    assert service is not None
    assert service.calls == []


def test_missing_or_ambiguous_i2v_gate_fails_closed(registry, gate_store):
    service = _register_i2v(registry, gate_store=gate_store)
    _create_gate(gate_store, gate_id="gate-001", state=GateState.approved)
    _create_gate(gate_store, gate_id="gate-002")

    with pytest.raises(DomainError) as excinfo:
        _invoke_i2v(registry)

    assert excinfo.value.code is ErrorCode.MANUAL_REVIEW_REQUIRED
    assert service is not None
    assert service.calls == []


def test_approved_gate_calls_only_injected_service_and_sanitizes_result(
    registry, gate_store
):
    context = object()
    service = RecordingVideoTaskService()
    _register_i2v(
        registry,
        gate_store=gate_store,
        video_service=service,
        context=context,
    )
    _create_gate(gate_store, state=GateState.approved)

    result = _invoke_i2v(registry)

    assert service.calls == [
        {
            "payload": {
                "provider_id": "provider-test",
                "model": "video-model-test",
                "prompt": "A short test scene.",
                "duration": 5,
                "aspect_ratio": "16:9",
                "production_context": {
                    "project_id": "project-001",
                    "canvas_id": "canvas-001",
                    "entity_id": "entity-001",
                },
            },
            "key_value": "idem-0001",
            "context": context,
        }
    ]
    assert result["job_id"] == "job_001"
    assert result["artifact_path"] == "<redacted-absolute-path>"
    assert "/home/creator/frame.png" not in result["summary"]
    assert r"C:\Users\creator\shot.png" not in result["summary"]
    assert r"\\nas-host\share\clip.mp4" not in result["summary"]
    assert result["summary"].count("<redacted-absolute-path>") == 3
    assert result["relative_ref"] == "assets/clips/shot01.mp4"
    assert result["status_url"] == "https://example.invalid/jobs/job_001"
    assert "provider_api_key" not in result
    assert "access_token" not in result
    assert "authorization" not in result
    assert _FAKE_KEY_MARKER not in str(result)
    assert _FAKE_TOKEN_MARKER not in str(result)
    assert _FAKE_AUTH_MARKER not in str(result)


def test_same_run_and_idempotency_key_calls_injected_service_once(
    registry, gate_store
):
    service = RecordingVideoTaskService()
    _register_i2v(registry, gate_store=gate_store, video_service=service)
    _create_gate(gate_store, state=GateState.approved)

    first = _invoke_i2v(registry)
    first["job_id"] = "mutated-by-caller"
    second = _invoke_i2v(registry)

    assert len(service.calls) == 1
    assert second["job_id"] == "job_001"


def test_same_idempotency_key_across_runs_does_not_share_results(registry, gate_store):
    """跨 run 使用相同 idempotency_key 时必须隔离，不得串返回另一 run 结果。"""
    service = RecordingVideoTaskService()
    _register_i2v(registry, gate_store=gate_store, video_service=service)
    _create_gate(gate_store, run_id="run-001", gate_id="gate-r1", state=GateState.approved)
    _create_gate(gate_store, run_id="run-002", gate_id="gate-r2", state=GateState.approved)

    first = _invoke_i2v(registry, _payload(run_id="run-001"))
    second = _invoke_i2v(registry, _payload(run_id="run-002"))

    assert len(service.calls) == 2
    assert first["job_id"] == "job_001"
    assert second["job_id"] == "job_002"


def test_i2v_idempotency_memo_is_bounded_lru(registry, gate_store):
    """进程内幂等备忘受 _MEMO_MAX_ENTRIES 上限约束，超限后淘汰最久未用项。"""
    service = RecordingVideoTaskService()
    _register_i2v(registry, gate_store=gate_store, video_service=service)
    _create_gate(gate_store, state=GateState.approved)

    for index in range(_MEMO_MAX_ENTRIES + 1):
        _invoke_i2v(registry, _payload(idempotency_key=f"idem-lru-{index:04d}"))
    assert len(service.calls) == _MEMO_MAX_ENTRIES + 1

    # 最早写入的 idem-lru-0000 已被 LRU 淘汰，再次调用应重新触发底层服务。
    _invoke_i2v(registry, _payload(idempotency_key="idem-lru-0000"))
    assert len(service.calls) == _MEMO_MAX_ENTRIES + 2


def test_i2v_schema_rejects_credentials_and_unknown_fields(registry, gate_store):
    service = _register_i2v(registry, gate_store=gate_store)
    _create_gate(gate_store, state=GateState.approved)

    with pytest.raises(DomainError) as excinfo:
        _invoke_i2v(registry, _payload(provider_api_key=_FAKE_KEY_MARKER))

    assert excinfo.value.code is ErrorCode.VALIDATION_FAILED
    assert service is not None
    assert service.calls == []


@pytest.mark.parametrize("bad_run_id", [" run-001 ", "\t\n", "r" * 257])
def test_i2v_rejects_invalid_run_id_with_domain_error(registry, gate_store, bad_run_id):
    """含首尾空白或超长 run_id 必须收口为 DomainError(VALIDATION_FAILED)，不抛 ValidationError。"""
    service = _register_i2v(registry, gate_store=gate_store)
    _create_gate(gate_store, state=GateState.approved)

    with pytest.raises(DomainError) as excinfo:
        _invoke_i2v(registry, _payload(run_id=bad_run_id))

    assert excinfo.value.code is ErrorCode.VALIDATION_FAILED
    assert service is not None
    assert service.calls == []


def test_i2v_fails_closed_when_video_service_or_context_missing(gate_store):
    _create_gate(gate_store, state=GateState.approved)
    for pass_service, pass_context in ((False, True), (True, False)):
        reg = CapabilityRegistry(authorizer=_allow_video_generate)
        _register_i2v(
            reg,
            gate_store=gate_store,
            pass_video_service=pass_service,
            pass_context=pass_context,
        )
        with pytest.raises(DomainError) as excinfo:
            _invoke_i2v(reg)
        assert excinfo.value.code is ErrorCode.CAPABILITY_UNSUPPORTED


def test_i2v_tool_is_documented_in_interface_catalog(registry):
    _register_i2v(registry, gate_store=None)
    tool = registry.get_tool("i2v_generate")
    catalog_path = (
        Path(__file__).resolve().parents[3]
        / "docs/contracts/AGENT-WORKBENCH-INTERFACE-CATALOG.yaml"
    )
    catalog = yaml.safe_load(catalog_path.read_text(encoding="utf-8"))
    entries = {item["name"]: item for item in catalog["tools"]}
    entry = entries["i2v_generate"]

    assert entry["risk_level"] == "high"
    assert entry["cost_state"] == "metered"
    assert entry["idempotency_supported"] is True
    assert entry["required_permissions"] == ["video.generate"]
    assert entry["input_schema"] == dict(tool.input_schema)
