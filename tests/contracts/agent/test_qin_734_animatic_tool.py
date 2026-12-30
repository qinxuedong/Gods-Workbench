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

"""QIN-734（#1018）动态样片工具（animatic_generate）生成入口、门禁与脱敏契约。

所有工具调用均经 ``CapabilityRegistry.invoke_tool`` 走完整策略链路（权限、
schema、门禁与按 ``(run_id, idempotency_key)`` 隔离的有界幂等），
不绕过策略层直调 ``handler``。
"""

from __future__ import annotations

import asyncio
import json
from collections.abc import Mapping, Sequence
from pathlib import Path
from typing import Any

import pytest
import yaml
from jsonschema import Draft202012Validator

from gw.agent_episode.gates import GateKind, GateState, GateStore
from gw.agent_runtime.adapters.pipeline_tools import (
    PIPELINE_TOOL_GATE_KINDS,
    PipelineToolServices,
    is_absolute_path_string,
    register_pipeline_tools,
)
from gw.agent_runtime.errors import DomainError
from gw.agent_runtime.models import ErrorCode, Identifier, ToolCostState, ToolRiskLevel
from gw.agent_runtime.policy import CapabilityRegistry
from gw.agent_runtime.storage.sqlite import SQLiteDatabase
from gw.episode_pipeline.service import build_animatic_manifest, generate_animatic

_ACTOR = Identifier("actor-001")
_REPO_ROOT = Path(__file__).resolve().parents[3]


async def _allow_animatic_permission(
    actor_id: Identifier, required_permissions: Sequence[Identifier]
) -> bool:
    del actor_id
    return all(perm.root == "animatic.generate" for perm in required_permissions)


async def _deny_all_permissions(
    actor_id: Identifier, required_permissions: Sequence[Identifier]
) -> bool:
    del actor_id, required_permissions
    return False


class UnusedStageService:
    """占位注入；本票测试不调用剧本/分镜服务。"""

    async def generate_stage_candidate(self, **arguments: Any) -> Mapping[str, Any]:
        raise AssertionError("animatic tool must not call the stage service")


class DomainAnimaticService:
    """委托真实领域入口 ``generate_animatic`` 并记录调用次数与参数。"""

    def __init__(
        self,
        *,
        result_override: dict[str, Any] | None = None,
        error_to_raise: Exception | None = None,
    ) -> None:
        self.calls: list[dict[str, Any]] = []
        self.result_override = result_override
        self.error_to_raise = error_to_raise

    async def generate_animatic(
        self,
        *,
        run_id: str,
        project_id: str,
        pipeline_id: str,
        shots: list[dict[str, Any]],
        idempotency_key: str,
        audio_fallback_policy: str = "fail_closed",
        persist_timeline: bool = False,
        expected_version: int | None = None,
    ) -> Mapping[str, Any]:
        self.calls.append(
            {
                "run_id": run_id,
                "project_id": project_id,
                "pipeline_id": pipeline_id,
                "shots": shots,
                "idempotency_key": idempotency_key,
                "audio_fallback_policy": audio_fallback_policy,
                "persist_timeline": persist_timeline,
                "expected_version": expected_version,
            }
        )
        if self.error_to_raise is not None:
            raise self.error_to_raise
        if self.result_override is not None:
            return dict(self.result_override)
        return generate_animatic(
            project_id=project_id,
            pipeline_id=pipeline_id,
            shots=shots,
            audio_fallback_policy=audio_fallback_policy,
            persist_timeline=persist_timeline,
            expected_version=expected_version,
            run_id=run_id,
            idempotency_key=idempotency_key,
        )


@pytest.fixture()
def gate_store(tmp_path: Path) -> GateStore:
    return GateStore(
        SQLiteDatabase(tmp_path / "gates.sqlite3", trusted_root=tmp_path)
    )


def _create_gate(
    store: GateStore,
    *,
    run_id: str = "run-001",
    gate_id: str = "gate-animatic-001",
    kind: GateKind = GateKind.animatic,
    state: GateState = GateState.pending,
) -> None:
    store.create(
        gate_id=Identifier(gate_id),
        run_id=Identifier(run_id),
        kind=kind,
        request_id="animatic-tool-test",
    )
    if state is not GateState.pending:
        store.transition(
            gate_id=Identifier(gate_id),
            target=state,
            actor_id=Identifier("user-001"),
            reason="animatic tool test setup",
            expected_version=0,
            request_id="animatic-tool-test",
        )


def _payload(**overrides: Any) -> dict[str, Any]:
    payload: dict[str, Any] = {
        "run_id": "run-001",
        "project_id": "proj-001",
        "pipeline_id": "pipe-001",
        "shots": [
            {
                "shot_id": "SC01_SH001",
                "visual_asset_id": "asset-frame-001",
                "audio_asset_id": "asset-tts-001",
                "audio_duration": 2.4,
                "pad": 0.25,
                "subtitle_vtt": "WEBVTT\n\n00:00:00.000 --> 00:00:02.400\n第一镜对白",
                "word_timestamps": [
                    {"word": "第一镜", "start": 0.0, "end": 1.2},
                    {"word": "对白", "start": 1.2, "end": 2.4},
                ],
            },
            {
                "shot_id": "SC01_SH002",
                "visual_asset_id": "asset-frame-002",
                "audio_asset_id": "asset-tts-002",
                "audio_duration": 3.0,
            },
        ],
        "idempotency_key": "animatic-idem-0001",
    }
    payload.update(overrides)
    return payload


def _registered_tool(
    gate_store: GateStore | None,
    *,
    result_override: dict[str, Any] | None = None,
    error_to_raise: Exception | None = None,
    authorizer: Any = _allow_animatic_permission,
) -> tuple[CapabilityRegistry, DomainAnimaticService]:
    registry = CapabilityRegistry(authorizer=authorizer)
    service = DomainAnimaticService(
        result_override=result_override, error_to_raise=error_to_raise
    )
    register_pipeline_tools(
        registry,
        services=PipelineToolServices(
            stage_candidate=UnusedStageService(),
            gate_store=gate_store,
            animatic_generate=service,
        ),
    )
    return registry, service


def test_animatic_tool_registration_permissions_and_gate_mapping(
    gate_store: GateStore,
) -> None:
    registry, _ = _registered_tool(gate_store)
    tool = registry.get_tool("animatic_generate")

    assert tool.required_permissions == (Identifier("animatic.generate"),)
    assert tool.risk_level is ToolRiskLevel.medium
    assert tool.cost_state is ToolCostState.free
    assert tool.idempotency_supported is True
    assert PIPELINE_TOOL_GATE_KINDS["animatic_generate"] is GateKind.animatic


def test_animatic_tool_omitted_when_service_not_injected(
    gate_store: GateStore,
) -> None:
    registry = CapabilityRegistry(authorizer=_allow_animatic_permission)
    register_pipeline_tools(
        registry,
        services=PipelineToolServices(
            stage_candidate=UnusedStageService(),
            gate_store=gate_store,
        ),
    )
    with pytest.raises(DomainError) as exc_info:
        registry.get_tool("animatic_generate")
    assert exc_info.value.code is ErrorCode.CAPABILITY_UNSUPPORTED


def test_animatic_tool_denies_without_permission(gate_store: GateStore) -> None:
    _create_gate(gate_store, state=GateState.approved)
    registry, service = _registered_tool(
        gate_store, authorizer=_deny_all_permissions
    )
    with pytest.raises(DomainError) as exc_info:
        asyncio.run(registry.invoke_tool("animatic_generate", _ACTOR, _payload()))
    assert exc_info.value.code is ErrorCode.NOT_AUTHORIZED
    assert service.calls == []


@pytest.mark.parametrize(
    "state",
    [None, GateState.pending, GateState.changes_requested, GateState.rolled_back],
)
def test_animatic_tool_gate_fail_closed_unless_approved(
    gate_store: GateStore, state: GateState | None
) -> None:
    if state is not None:
        _create_gate(gate_store, state=state)
    registry, service = _registered_tool(gate_store)

    with pytest.raises(DomainError) as exc_info:
        asyncio.run(registry.invoke_tool("animatic_generate", _ACTOR, _payload()))
    assert exc_info.value.code is ErrorCode.MANUAL_REVIEW_REQUIRED
    assert service.calls == []


def test_animatic_tool_gate_fail_closed_when_duplicate_or_wrong_kind(
    gate_store: GateStore,
) -> None:
    _create_gate(
        gate_store,
        gate_id="gate-other-001",
        kind=GateKind.storyboard,
        state=GateState.approved,
    )
    registry, service = _registered_tool(gate_store)
    with pytest.raises(DomainError) as exc_info:
        asyncio.run(registry.invoke_tool("animatic_generate", _ACTOR, _payload()))
    assert exc_info.value.code is ErrorCode.MANUAL_REVIEW_REQUIRED

    _create_gate(gate_store, gate_id="gate-a1", state=GateState.approved)
    _create_gate(gate_store, gate_id="gate-a2", state=GateState.approved)
    with pytest.raises(DomainError) as exc_info2:
        asyncio.run(registry.invoke_tool("animatic_generate", _ACTOR, _payload()))
    assert exc_info2.value.code is ErrorCode.MANUAL_REVIEW_REQUIRED
    assert service.calls == []


def test_animatic_tool_approved_locks_target_duration_and_never_fakes_video(
    gate_store: GateStore,
) -> None:
    _create_gate(gate_store, state=GateState.approved)
    registry, service = _registered_tool(gate_store)
    payload = _payload(
        shots=[
            {
                "shot_id": "SC01_SH001",
                "visual_asset_id": "asset-frame-001",
                "audio_asset_id": "asset-tts-001",
                "audio_duration": 2.4,
                "pad": 0.25,
                # 同时传 fallback_duration 时，仍以 audio_duration + pad 锁定 target_duration
                "fallback_duration": 9.0,
                "subtitle_vtt": "WEBVTT\n\n00:00:00.000 --> 00:00:02.400\n对白",
            },
            {
                "shot_id": "SC01_SH002",
                "visual_asset_id": "asset-frame-002",
                "audio_duration": 3.0,
            },
        ]
    )

    result = asyncio.run(registry.invoke_tool("animatic_generate", _ACTOR, payload))

    assert len(service.calls) == 1
    assert result["artifact_kind"] == "animatic"
    assert result["is_final_video"] is False
    assert result["audio_mode"] == "full_audio"
    assert result["degraded_shots"] == []
    assert result["locked_durations"] == {"SC01_SH001": 2.65, "SC01_SH002": 3.2}
    assert result["total_duration"] == pytest.approx(5.85)
    clips = result["timeline_manifest"]["tracks"][0]["clips"]
    assert [clip["at"] for clip in clips] == [0.0, 2.65]
    assert all(clip["media_type"] == "animatic_frame" for clip in clips)
    assert all(clip["duration_locked"] is True for clip in clips)


def test_animatic_missing_tts_fail_closed_by_default_and_explicit_degrade(
    gate_store: GateStore,
) -> None:
    _create_gate(gate_store, state=GateState.approved)
    registry, service = _registered_tool(gate_store)

    missing_tts_shots = [
        {"shot_id": "SC01_SH001", "visual_asset_id": "asset-frame-001"},
    ]
    with pytest.raises(DomainError) as exc_info:
        asyncio.run(
            registry.invoke_tool(
                "animatic_generate",
                _ACTOR,
                _payload(shots=missing_tts_shots, idempotency_key="animatic-fail-001"),
            )
        )
    assert exc_info.value.code is ErrorCode.VALIDATION_FAILED
    assert exc_info.value.__cause__ is None

    # 显式 degrade_silent 但未给 fallback_duration 仍 fail closed
    with pytest.raises(DomainError) as exc_info2:
        asyncio.run(
            registry.invoke_tool(
                "animatic_generate",
                _ACTOR,
                _payload(
                    shots=missing_tts_shots,
                    audio_fallback_policy="degrade_silent",
                    idempotency_key="animatic-fail-002",
                ),
            )
        )
    assert exc_info2.value.code is ErrorCode.VALIDATION_FAILED

    # 显式 degrade_silent 且提供有效 fallback_duration 才允许降级
    degraded_result = asyncio.run(
        registry.invoke_tool(
            "animatic_generate",
            _ACTOR,
            _payload(
                shots=[
                    {
                        "shot_id": "SC01_SH001",
                        "visual_asset_id": "asset-frame-001",
                        "audio_duration": 2.0,
                        "pad": 0.5,
                    },
                    {
                        "shot_id": "SC01_SH002",
                        "visual_asset_id": "asset-frame-002",
                        "fallback_duration": 4.0,
                    },
                ],
                audio_fallback_policy="degrade_silent",
                idempotency_key="animatic-degrade-001",
            ),
        )
    )
    assert degraded_result["audio_mode"] == "partial_degraded"
    assert degraded_result["locked_durations"] == {
        "SC01_SH001": 2.5,
        "SC01_SH002": 4.0,
    }
    assert degraded_result["degraded_shots"] == [
        {
            "shot_id": "SC01_SH002",
            "reason": "missing_tts_audio",
            "fallback_duration": 4.0,
        }
    ]
    assert len(service.calls) == 3


def test_animatic_tool_idempotency_replay_and_cross_run_isolation(
    gate_store: GateStore,
) -> None:
    _create_gate(gate_store, run_id="run-001", gate_id="gate-001", state=GateState.approved)
    _create_gate(gate_store, run_id="run-002", gate_id="gate-002", state=GateState.approved)
    registry, service = _registered_tool(gate_store)

    first = asyncio.run(
        registry.invoke_tool(
            "animatic_generate",
            _ACTOR,
            _payload(run_id="run-001", idempotency_key="shared-idem-0001"),
        )
    )
    replay = asyncio.run(
        registry.invoke_tool(
            "animatic_generate",
            _ACTOR,
            _payload(run_id="run-001", idempotency_key="shared-idem-0001"),
        )
    )
    other_run = asyncio.run(
        registry.invoke_tool(
            "animatic_generate",
            _ACTOR,
            _payload(run_id="run-002", idempotency_key="shared-idem-0001"),
        )
    )

    assert first == replay
    assert other_run["run_id"] == "run-002"
    assert len(service.calls) == 2


def test_animatic_tool_sanitizes_result_and_errors_from_none(
    gate_store: GateStore,
) -> None:
    _create_gate(gate_store, state=GateState.approved)
    registry, _ = _registered_tool(
        gate_store,
        result_override={
            "run_id": "run-001",
            "artifact_kind": "animatic",
            "is_final_video": False,
            "posix_path": "/var/tmp/secret/animatic.json",  # noqa: S108  # 测试脱敏脱路径样本，非真实写入临时目录
            "win_path": r"C:\Users\demo\animatic.json",
            "unc_path": r"\\fileserver\share\animatic.json",
            "note": "saved at /opt/work/out.json with bearer tok-1234567890",
            "api_key": "sk-secret-value-12345678",
            "nested": {"access_token": "tok-should-drop", "safe": "ok"},
        },
    )

    sanitized = asyncio.run(
        registry.invoke_tool("animatic_generate", _ACTOR, _payload())
    )
    serialized = json.dumps(sanitized, ensure_ascii=False)
    assert "api_key" not in sanitized
    assert "access_token" not in sanitized["nested"]
    assert "sk-secret" not in serialized
    assert "tok-1234567890" not in serialized
    assert not is_absolute_path_string(sanitized["posix_path"])
    assert not is_absolute_path_string(sanitized["win_path"])
    assert not is_absolute_path_string(sanitized["unc_path"])
    assert "<redacted-absolute-path>" in sanitized["note"]

    err_registry, _ = _registered_tool(
        gate_store,
        error_to_raise=RuntimeError(
            r"failed reading C:\Users\demo\secret.wav with api_key=sk-1234567890abcdef"
        ),
    )
    with pytest.raises(DomainError) as exc_info:
        asyncio.run(err_registry.invoke_tool("animatic_generate", _ACTOR, _payload()))
    assert exc_info.value.code is ErrorCode.UPSTREAM_UNAVAILABLE
    assert exc_info.value.__cause__ is None
    assert r"C:\Users\demo" not in exc_info.value.message
    assert "sk-1234567890abcdef" not in exc_info.value.message
    assert "<redacted-absolute-path>" in exc_info.value.message
    assert "<redacted-credential>" in exc_info.value.message


def test_animatic_catalog_entry_matches_registered_tool(
    gate_store: GateStore,
) -> None:
    catalog_path = _REPO_ROOT / "docs/contracts/AGENT-WORKBENCH-INTERFACE-CATALOG.yaml"
    catalog = yaml.safe_load(catalog_path.read_text(encoding="utf-8"))
    entries = {item["name"]: item for item in catalog["tools"]}
    assert "animatic_generate" in entries
    entry = entries["animatic_generate"]

    registry, _ = _registered_tool(gate_store)
    tool = registry.get_tool("animatic_generate")
    assert entry["risk_level"] == tool.risk_level.value
    assert entry["cost_state"] == tool.cost_state.value
    assert entry["required_permissions"] == [p.root for p in tool.required_permissions]
    assert entry["gate_kind"] == PIPELINE_TOOL_GATE_KINDS["animatic_generate"].value
    assert entry["idempotency_supported"] is tool.idempotency_supported
    Draft202012Validator.check_schema(entry["input_schema"])
    assert entry["input_schema"] == dict(tool.input_schema)


def test_build_animatic_manifest_rejects_duplicate_shot_id() -> None:
    with pytest.raises(Exception) as exc_info:
        build_animatic_manifest(
            project_id="proj-001",
            pipeline_id="pipe-001",
            shots=[
                {
                    "shot_id": "SC01_SH001",
                    "visual_asset_id": "asset-1",
                    "audio_duration": 1.5,
                },
                {
                    "shot_id": "SC01_SH001",
                    "visual_asset_id": "asset-2",
                    "audio_duration": 2.0,
                },
            ],
        )
    assert getattr(exc_info.value, "code", None) == "DUPLICATE_SHOT_ID"
