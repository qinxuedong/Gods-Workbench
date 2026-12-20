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

"""MVP2-T4 前段工具注册契约：注册、门禁、幂等、注入调用与返回值清洗（issue #368）。

所有工具调用均经 ``CapabilityRegistry.invoke_tool`` 走完整策略链路（权限、
schema、预算与幂等），不再绕过注册表直调 ``handler``。
"""

from __future__ import annotations

import asyncio
from pathlib import Path
from typing import Any

import pytest
import yaml
from jsonschema import Draft202012Validator

from gw.agent_episode.gates import GateKind, GateState, GateStore
from gw.agent_runtime.adapters.pipeline_tools import (
    PipelineToolServices,
    is_absolute_path_string,
    register_pipeline_tools,
    sanitize_tool_result,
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
_FAKE_KEY_VALUE = "sanitizer-marker-value-should-not-appear"
_FAKE_AUTH_VALUE = "test-auth-header-value-should-not-appear"
_ACTOR = Identifier("actor-001")


class RecordingStageService:
    """fake 注入服务：记录调用参数并返回带路径与凭据字段的原始结果。"""

    def __init__(self, result: dict[str, Any] | None = None) -> None:
        self.calls: list[dict[str, Any]] = []
        self.result = result or {
            "stage": "full_script",
            "artifact_id": "art_001",
            "content_path": "/home/user/secret/output.md",
            "message": "failed reading /home/user/secret/output.md while parsing",
            "provider_api_key": _FAKE_KEY_VALUE,
        }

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
        return {**self.result, "run_id": run_id, "call_index": len(self.calls)}


@pytest.fixture
def registry() -> CapabilityRegistry:
    return CapabilityRegistry()


@pytest.fixture
def gate_store(tmp_path: Path) -> GateStore:
    return GateStore(SQLiteDatabase(tmp_path / "gates.sqlite3", trusted_root=tmp_path))


def _budget() -> BudgetDecision:
    return BudgetDecision(
        state=BudgetState.allowed,
        amount=None,
        currency=None,
        reason=Reason("test-approved-budget"),
    )


def _approve_gate(
    store: GateStore,
    *,
    run_id: str = "run-001",
    kind: GateKind = GateKind.script,
    gate_id: str | None = None,
) -> None:
    record = store.create(
        gate_id=Identifier(gate_id or f"gate-{run_id}-{kind.value}"),
        run_id=Identifier(run_id),
        kind=kind,
        request_id="t4-tool-test",
    )
    store.transition(
        gate_id=record.gate_id,
        target=GateState.approved,
        actor_id=Identifier("user-001"),
        reason="approved for t4 tool test",
        expected_version=0,
        request_id="t4-tool-test",
    )


def _services(
    gate_store: GateStore | None,
    *result: dict[str, Any],
) -> tuple[PipelineToolServices, RecordingStageService]:
    service = RecordingStageService(*result)
    return (
        PipelineToolServices(stage_candidate=service, gate_store=gate_store),
        service,
    )


def _payload(**overrides: Any) -> dict[str, Any]:
    payload: dict[str, Any] = {
        "run_id": "run-001",
        "stage": "full_script",
        "idempotency_key": "idem-0001",
    }
    payload.update(overrides)
    return payload


def _invoke(
    registry: CapabilityRegistry,
    tool_name: str,
    arguments: dict[str, Any],
    *,
    budget: BudgetDecision | None = None,
) -> Any:
    return asyncio.run(
        registry.invoke_tool(
            tool_name,
            _ACTOR,
            arguments,
            budget=_budget() if budget is None else budget,
        )
    )


def test_register_pipeline_tools_registers_script_and_storyboard_with_annotations(
    registry, gate_store
):
    """AC1：工具按票面注册且 schema 通过 Draft 2020-12 校验；标注与票面一致。"""
    services, _ = _services(gate_store)
    register_pipeline_tools(registry, services=services)

    script = registry.get_tool("script_generate")
    storyboard = registry.get_tool("storyboard_generate")
    for tool in (script, storyboard):
        Draft202012Validator.check_schema(dict(tool.input_schema))
        assert tool.risk_level is ToolRiskLevel.medium
        assert tool.cost_state is ToolCostState.metered
        assert tool.idempotency_supported is True
    assert script.input_schema["properties"]["stage"]["enum"] == [
        "full_script",
        "scene_script",
    ]
    assert storyboard.input_schema["properties"]["stage"]["enum"] == ["storyboard_text"]


def test_animatic_generate_is_not_registered_without_public_entry(registry, gate_store):
    """票面返工项 4：master 无样片生成入口 → animatic_generate 不得注册。"""
    services, _ = _services(gate_store)
    register_pipeline_tools(registry, services=services)
    with pytest.raises(DomainError) as excinfo:
        registry.get_tool("animatic_generate")
    assert excinfo.value.code is ErrorCode.CAPABILITY_UNSUPPORTED


def test_handler_invokes_injected_service_with_recorded_arguments(registry, gate_store):
    """AC2：经 invoke_tool 调用注入服务并透传参数，不触发真实 provider。"""
    _approve_gate(gate_store)
    services, fake = _services(gate_store)
    register_pipeline_tools(registry, services=services)

    result = _invoke(
        registry,
        "script_generate",
        _payload(instructions="更紧凑的节奏"),
    )
    assert fake.calls == [
        {
            "run_id": "run-001",
            "stage": "full_script",
            "idempotency_key": "idem-0001",
            "instructions": "更紧凑的节奏",
        }
    ]
    assert result["artifact_id"] == "art_001"


def test_metered_stage_tools_require_explicit_budget_through_registry(
    registry, gate_store
):
    """策略校验不可绕过：无预算或拒绝预算时 invoke_tool 拒绝且不触底层服务。"""
    _approve_gate(gate_store)
    services, fake = _services(gate_store)
    register_pipeline_tools(registry, services=services)

    with pytest.raises(DomainError) as missing_budget:
        asyncio.run(
            registry.invoke_tool("script_generate", _ACTOR, _payload(), budget=None)
        )
    assert missing_budget.value.code is ErrorCode.QUOTA_EXCEEDED

    denied = BudgetDecision(
        state=BudgetState.denied,
        amount=None,
        currency=None,
        reason=Reason("denied budget"),
    )
    with pytest.raises(DomainError) as denied_budget:
        _invoke(registry, "script_generate", _payload(), budget=denied)
    assert denied_budget.value.code is ErrorCode.QUOTA_EXCEEDED
    assert fake.calls == []


@pytest.mark.parametrize(
    "gate_state",
    [None, GateState.pending, GateState.changes_requested, GateState.rolled_back],
)
def test_stage_tools_fail_closed_without_approved_matching_gate(
    registry, gate_store, gate_state
):
    """付费工具 handler 强制校验对应门禁：缺失/未批准一律 fail closed。"""
    if gate_state is not None:
        record = gate_store.create(
            gate_id=Identifier("gate-script-unapproved"),
            run_id=Identifier("run-001"),
            kind=GateKind.script,
            request_id="t4-tool-test",
        )
        if gate_state is GateState.changes_requested:
            gate_store.transition(
                gate_id=record.gate_id,
                target=GateState.changes_requested,
                actor_id=Identifier("user-001"),
                reason="needs rework",
                expected_version=0,
                request_id="t4-tool-test",
            )
        elif gate_state is GateState.rolled_back:
            gate_store.transition(
                gate_id=record.gate_id,
                target=GateState.rolled_back,
                actor_id=Identifier("user-001"),
                reason="rolled back",
                expected_version=0,
                request_id="t4-tool-test",
            )
    services, fake = _services(gate_store)
    register_pipeline_tools(registry, services=services)

    with pytest.raises(DomainError) as excinfo:
        _invoke(registry, "script_generate", _payload())

    assert excinfo.value.code is ErrorCode.MANUAL_REVIEW_REQUIRED
    assert fake.calls == []


def test_stage_tool_rejects_missing_gate_store(registry):
    """无门禁台账时不得放行付费工具，也不触底层服务。"""
    services, fake = _services(None)
    register_pipeline_tools(registry, services=services)

    with pytest.raises(DomainError) as excinfo:
        _invoke(registry, "script_generate", _payload())

    assert excinfo.value.code is ErrorCode.MANUAL_REVIEW_REQUIRED
    assert fake.calls == []


def test_stage_tool_requires_matching_gate_kind(registry, gate_store):
    """门禁类型必须匹配：storyboard 门禁不能放行 script_generate，反之亦然。"""
    _approve_gate(gate_store, kind=GateKind.storyboard)
    services, fake = _services(gate_store)
    register_pipeline_tools(registry, services=services)

    with pytest.raises(DomainError) as wrong_kind:
        _invoke(registry, "script_generate", _payload())
    assert wrong_kind.value.code is ErrorCode.MANUAL_REVIEW_REQUIRED

    story = _invoke(
        registry,
        "storyboard_generate",
        _payload(stage="storyboard_text", idempotency_key="idem-story-1"),
    )
    assert story["artifact_id"] == "art_001"
    assert len(fake.calls) == 1


def test_stage_tool_fails_closed_with_ambiguous_matching_gates(registry, gate_store):
    """同 run 存在多条同 kind 门禁时视为未批准，fail closed。"""
    _approve_gate(gate_store, gate_id="gate-ambiguous-a")
    _approve_gate(gate_store, gate_id="gate-ambiguous-b")
    services, fake = _services(gate_store)
    register_pipeline_tools(registry, services=services)

    with pytest.raises(DomainError) as excinfo:
        _invoke(registry, "script_generate", _payload())

    assert excinfo.value.code is ErrorCode.MANUAL_REVIEW_REQUIRED
    assert fake.calls == []


def test_scene_script_stage_also_requires_script_gate(registry, gate_store):
    """scene_script 与 full_script 共用 script 门禁映射。"""
    services, fake = _services(gate_store)
    register_pipeline_tools(registry, services=services)
    with pytest.raises(DomainError) as missing:
        _invoke(
            registry,
            "script_generate",
            _payload(stage="scene_script", idempotency_key="idem-scene-1"),
        )
    assert missing.value.code is ErrorCode.MANUAL_REVIEW_REQUIRED
    assert fake.calls == []

    _approve_gate(gate_store, kind=GateKind.script)
    result = _invoke(
        registry,
        "script_generate",
        _payload(stage="scene_script", idempotency_key="idem-scene-1"),
    )
    assert result["artifact_id"] == "art_001"
    assert len(fake.calls) == 1


def test_duplicate_idempotency_key_triggers_single_underlying_call(registry, gate_store):
    """AC3：同一 run 内同一 idempotency_key 重复调用只触发一次底层服务调用。"""
    _approve_gate(gate_store)
    services, fake = _services(gate_store)
    register_pipeline_tools(registry, services=services)

    first = _invoke(registry, "script_generate", _payload())
    second = _invoke(registry, "script_generate", _payload())
    assert len(fake.calls) == 1
    assert first == second


def test_same_idempotency_key_across_runs_does_not_share_results(registry, gate_store):
    """跨 run 使用相同 idempotency_key 时不得串返回另一 run 的结果。"""
    _approve_gate(gate_store, run_id="run-001")
    _approve_gate(gate_store, run_id="run-002")
    services, fake = _services(gate_store)
    register_pipeline_tools(registry, services=services)

    first = _invoke(registry, "script_generate", _payload(run_id="run-001"))
    second = _invoke(registry, "script_generate", _payload(run_id="run-002"))

    assert len(fake.calls) == 2
    assert first["run_id"] == "run-001"
    assert second["run_id"] == "run-002"
    assert first["call_index"] == 1
    assert second["call_index"] == 2


def test_storyboard_and_script_do_not_share_idempotency_memo(registry, gate_store):
    """AC3（边界）：同名幂等键在两个工具之间互不吞调用。"""
    _approve_gate(gate_store, kind=GateKind.script)
    _approve_gate(gate_store, kind=GateKind.storyboard)
    services, fake = _services(gate_store)
    register_pipeline_tools(registry, services=services)

    _invoke(registry, "script_generate", _payload(stage="full_script"))
    _invoke(
        registry,
        "storyboard_generate",
        _payload(stage="storyboard_text"),
    )
    assert len(fake.calls) == 2


def test_in_memory_memo_is_bounded(registry, gate_store):
    """进程内幂等备忘有界：超过上限后最旧条目被淘汰并重新触发底层调用。"""
    _approve_gate(gate_store)
    services, fake = _services(gate_store)
    register_pipeline_tools(registry, services=services)

    first_key = "idem-0001"
    _invoke(registry, "script_generate", _payload(idempotency_key=first_key))
    for index in range(256):
        _invoke(
            registry,
            "script_generate",
            _payload(idempotency_key=f"idem-{index + 2:04d}"),
        )
    assert len(fake.calls) == 257

    _invoke(registry, "script_generate", _payload(idempotency_key=first_key))
    assert len(fake.calls) == 258


def test_invalid_tool_arguments_are_rejected(registry, gate_store):
    """票面 schema：缺必填/超限 instructions 一律 VALIDATION_FAILED。"""
    _approve_gate(gate_store)
    services, fake = _services(gate_store)
    register_pipeline_tools(registry, services=services)

    with pytest.raises(DomainError) as excinfo:
        _invoke(
            registry,
            "script_generate",
            {"run_id": "run-001", "stage": "full_script"},
        )
    assert excinfo.value.code is ErrorCode.VALIDATION_FAILED
    with pytest.raises(DomainError) as too_long:
        _invoke(registry, "script_generate", _payload(instructions="x" * 4001))
    assert too_long.value.code is ErrorCode.VALIDATION_FAILED
    with pytest.raises(DomainError) as extra_field:
        _invoke(registry, "script_generate", _payload(unexpected="value"))
    assert extra_field.value.code is ErrorCode.VALIDATION_FAILED
    assert fake.calls == []


@pytest.mark.parametrize("bad_run_id", ["   ", "x" * 257])
def test_invalid_run_id_is_rejected_as_domain_error(registry, gate_store, bad_run_id):
    """空白或超长 run_id 不得抛出裸 ValidationError，应收口为 VALIDATION_FAILED。"""
    _approve_gate(gate_store)
    services, fake = _services(gate_store)
    register_pipeline_tools(registry, services=services)

    with pytest.raises(DomainError) as excinfo:
        _invoke(registry, "script_generate", _payload(run_id=bad_run_id))
    assert excinfo.value.code is ErrorCode.VALIDATION_FAILED
    assert fake.calls == []


def test_unknown_tool_raises_capability_unsupported(registry):
    """AC4：未注册工具抛 CAPABILITY_UNSUPPORTED。"""
    with pytest.raises(DomainError) as excinfo:
        registry.get_tool("unknown")
    assert excinfo.value.code is ErrorCode.CAPABILITY_UNSUPPORTED


@pytest.mark.parametrize(
    "candidate",
    [
        "/home/user/private/output.md",
        "C:\\Users\\someone\\output.md",
        "C:/Users/someone/output.md",
        "\\\\server\\share\\output.md",
        "//server/share/output.md",
        "failed reading /home/user/private/output.md",
        "cannot open C:\\Users\\someone\\output.md",
        "cannot open C:/Users/someone/output.md",
        "cannot reach \\\\server\\share\\output.md",
        "cannot reach //server/share/output.md",
    ],
)
def test_path_sanitizer_rejects_posix_drive_and_unc_styles(candidate: str):
    """AC5 负例：纯路径与内嵌路径的 POSIX/盘符/UNC 风格全部被识别脱敏。"""
    assert is_absolute_path_string(candidate) is True
    cleaned = sanitize_tool_result({"content_path": candidate})
    assert "<redacted-absolute-path>" in cleaned["content_path"]
    for leaked in ("/home", "C:", "server", "share"):
        assert leaked not in cleaned["content_path"]


def test_sanitize_tool_result_strips_credentials_and_keeps_safe_fields():
    """AC5：凭据类字段与变体键名整体剔除，安全字段、相对路径与 URL 保留。"""
    cleaned = sanitize_tool_result(
        {
            "stage": "full_script",
            "display_path": "relative/output.md",
            "url": "https://example.com/assets/preview.png",
            "provider_api_key": _FAKE_KEY_VALUE,
            "authorization": _FAKE_AUTH_VALUE,
            "access_token": _FAKE_AUTH_VALUE,
            "client_secret": _FAKE_KEY_VALUE,
            "password": _FAKE_KEY_VALUE,
            "credential_id": "marker-credential",
            "cookie": "marker-cookie",
            "notes": ["plain text", "C:\\Windows\\temp"],
        }
    )
    for key in (
        "provider_api_key",
        "authorization",
        "access_token",
        "client_secret",
        "password",
        "credential_id",
        "cookie",
    ):
        assert key not in cleaned
    assert cleaned["display_path"] == "relative/output.md"
    assert cleaned["url"] == "https://example.com/assets/preview.png"
    assert cleaned["stage"] == "full_script"
    assert cleaned["notes"] == ["plain text", "<redacted-absolute-path>"]
    assert _FAKE_KEY_VALUE not in str(cleaned)
    assert _FAKE_AUTH_VALUE not in str(cleaned)


def test_handler_output_never_contains_absolute_paths_or_credentials(
    registry, gate_store
):
    """AC5 端到端：经 invoke_tool 输出已清洗纯路径、内嵌路径与凭据字段。"""
    _approve_gate(gate_store)
    services, _ = _services(gate_store)
    register_pipeline_tools(registry, services=services)

    result = _invoke(registry, "script_generate", _payload())
    assert result["content_path"] == "<redacted-absolute-path>"
    assert result["message"] == "failed reading <redacted-absolute-path> while parsing"
    assert "provider_api_key" not in result
    assert _FAKE_KEY_VALUE not in str(result)
    for leaked in ("/home", "secret"):
        assert leaked not in str(result)


def test_catalog_tools_section_matches_tool_registrations():
    """接口目录：本票工具字段统一为 risk_level / cost_state / input_schema。"""
    catalog_path = (
        Path(__file__).resolve().parents[3]
        / "docs/contracts/AGENT-WORKBENCH-INTERFACE-CATALOG.yaml"
    )
    catalog = yaml.safe_load(catalog_path.read_text(encoding="utf-8"))
    entries = {item["name"]: item for item in catalog["tools"]}
    required = {"script_generate", "storyboard_generate"}
    assert required <= set(entries)
    for name in required:
        entry = entries[name]
        assert entry["risk_level"] == "medium"
        assert entry["cost_state"] == "metered"
        assert entry["idempotency_supported"] is True
        assert entry["input_schema"]["type"] == "object"
    assert entries["script_generate"]["input_schema"]["properties"]["stage"]["enum"] == [
        "full_script",
        "scene_script",
    ]
    assert entries["storyboard_generate"]["input_schema"]["properties"]["stage"][
        "enum"
    ] == ["storyboard_text"]
