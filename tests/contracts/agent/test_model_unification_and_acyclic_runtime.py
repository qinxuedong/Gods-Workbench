"""跨包唯一真源模型、错误基类继承、门禁下沉冷读与导出端口纯 DI 契约测试。"""

from __future__ import annotations

import asyncio
from pathlib import Path

import pytest

from gw.agent_episode import exports as episode_exports
from gw.agent_episode import gates as episode_gates
from gw.agent_runtime import gates as runtime_gates
from gw.agent_runtime import models as runtime_models
from gw.agent_runtime import ports as runtime_ports
from gw.agent_runtime.adapters.artifacts import SQLiteArtifactRepository
from gw.agent_runtime.application import RuntimeAgentUseCase
from gw.agent_runtime.errors import DomainError
from gw.agent_runtime.policy import CapabilityRegistry
from gw.agent_runtime.repository import SQLiteRunRepository
from gw.agent_runtime.service import AgentRuntimeService
from gw.agent_runtime.storage.sqlite import SQLiteDatabase
from gw.cinematography import schema as cinema_schema
from gw.core.errors import (
    BaseErrorDetail,
    BaseErrorEnvelope,
    VersionConflictException,
)
from gw.core.errors import (
    ErrorDetail as CoreErrorDetail,
)
from gw.core.errors import (
    ErrorEnvelope as CoreErrorEnvelope,
)


def test_cinematography_models_share_single_source_of_truth() -> None:
    symbol_names = (
        "BreakdownCategory",
        "CameraAngle",
        "CameraMovement",
        "CinematographyMetadata",
        "CompositionRule",
        "FocalLengthTier",
        "LightingPhase",
        "SceneSettingType",
        "ShotSize",
        "WeatherAtmosphere",
    )
    for name in symbol_names:
        assert getattr(episode_exports, name) is getattr(cinema_schema, name)

    five_field = cinema_schema.CinematographyMetadata(
        shot_size=cinema_schema.ShotSize.CU,
        camera_angle=cinema_schema.CameraAngle.LOW_ANGLE,
        camera_movement=cinema_schema.CameraMovement.DOLLY_IN,
        focal_length=cinema_schema.FocalLengthTier.PORTRAIT,
        composition=cinema_schema.CompositionRule.LOOK_ROOM,
    )
    assert five_field.lighting_phase is None
    assert five_field.weather is None

    schema = episode_exports.structured_breakdown_schema()
    required = set(schema["$defs"]["CinematographyMetadata"]["required"])
    assert {"shot_size", "camera_angle", "camera_movement", "focal_length"} <= required

    broken_payload = {
        "schema_version": 1,
        "template_id": episode_exports.BREAKDOWN_TEMPLATE_ID,
        "template_version": episode_exports.BREAKDOWN_TEMPLATE_VERSION,
        "source_full_script_version_id": "ver_full_1",
        "source_scene_script_version_id": "ver_scene_1",
        "scenes": [
            {
                "scene_id": "SC01",
                "title": "Opening",
                "slugline": "INT. STUDIO - DAY",
                "setting_type": "INT",
                "lighting_phase": "DAY",
                "location": "Studio",
                "elements": {cat.value: [] for cat in cinema_schema.BreakdownCategory},
                "shots": [
                    {
                        "shot_id": "SC01_SH001",
                        "scene_id": "SC01",
                        "description": "Hero enters",
                        "metadata": {"composition": "RULE_OF_THIRDS"},
                    }
                ],
            }
        ],
    }
    with pytest.raises(episode_exports.ExportRejected):
        episode_exports.parse_agent_breakdown(broken_payload)


def test_error_detail_and_envelope_inherit_shared_core_base() -> None:
    assert issubclass(CoreErrorDetail, BaseErrorDetail)
    assert issubclass(CoreErrorEnvelope, BaseErrorEnvelope)
    assert issubclass(runtime_models.ErrorDetail, BaseErrorDetail)
    assert issubclass(runtime_models.ErrorEnvelope, BaseErrorEnvelope)

    core_envelope = VersionConflictException(1, 2).to_envelope()
    assert isinstance(core_envelope, BaseErrorEnvelope)
    assert isinstance(core_envelope.detail, BaseErrorDetail)
    assert core_envelope.model_dump(exclude_none=True) == {
        "detail": {
            "code": "VERSION_CONFLICT",
            "message": "expected_version 与当前版本不一致",
            "expected_version": 1,
            "current_version": 2,
        }
    }

    rt_envelope = runtime_models.ErrorEnvelope(
        detail=runtime_models.ErrorDetail(
            code=runtime_models.ErrorCode.VALIDATION_FAILED,
            message="invalid payload",
            retryable=False,
            retry_after=None,
            dispatch_state=None,
            request_id=runtime_models.Identifier("req_err_1"),
        )
    )
    assert isinstance(rt_envelope, BaseErrorEnvelope)
    assert isinstance(rt_envelope.detail, BaseErrorDetail)
    assert rt_envelope.model_dump(mode="json") == {
        "detail": {
            "code": "VALIDATION_FAILED",
            "message": "invalid payload",
            "retryable": False,
            "retry_after": None,
            "dispatch_state": None,
            "request_id": "req_err_1",
        }
    }


def test_gate_store_reexports_and_cold_reads_from_sqlite(tmp_path: Path) -> None:
    for name in runtime_gates.__all__:
        assert getattr(episode_gates, name) is getattr(runtime_gates, name)

    db_path = tmp_path / "gates.sqlite3"
    store = runtime_gates.GateStore(SQLiteDatabase(db_path, trusted_root=tmp_path))
    gate_id = runtime_models.Identifier("gate_cold_1")
    run_id = runtime_models.Identifier("run_cold_1")
    attempt_id = runtime_models.Identifier("attempt_1")

    created = store.create(
        gate_id=gate_id,
        run_id=run_id,
        kind=runtime_gates.GateKind.script,
        request_id="req_create",
        stage_attempt_id=attempt_id,
    )
    assert created.state is runtime_gates.GateState.pending
    assert created.version.root == 0

    approved = store.transition(
        gate_id=gate_id,
        target=runtime_gates.GateState.approved,
        actor_id=runtime_models.Identifier("actor_1"),
        reason="approved for cold read",
        expected_version=0,
        request_id="req_approve",
        stage_attempt_id=attempt_id,
    )
    assert approved.state is runtime_gates.GateState.approved
    assert approved.version.root == 1

    with pytest.raises(DomainError) as conflict:
        store.transition(
            gate_id=gate_id,
            target=runtime_gates.GateState.rolled_back,
            actor_id=runtime_models.Identifier("actor_1"),
            reason="stale version",
            expected_version=0,
            request_id="req_stale",
        )
    assert conflict.value.code is runtime_models.ErrorCode.REVISION_CONFLICT

    reopened = episode_gates.GateStore(SQLiteDatabase(db_path, trusted_root=tmp_path))
    cold = reopened.get(gate_id)
    assert cold is not None
    assert cold.state is runtime_gates.GateState.approved
    assert cold.version.root == 1
    assert cold.stage_attempt_id == attempt_id
    assert len(cold.history) == 1
    assert cold.history[0].reason == "approved for cold read"


def test_export_port_pure_di_and_legacy_mock_fail_closed(tmp_path: Path) -> None:
    assert episode_exports.ExportRejected is runtime_ports.ExportRejected
    assert episode_exports.ExportFormatMismatch is runtime_ports.ExportFormatMismatch

    exporter = episode_exports.EpisodeArtifactExporter()
    assert exporter.supported_formats(runtime_models.StageId.full_script) == (
        runtime_models.TextExportFormat.markdown,
    )
    assert exporter.supported_formats(runtime_models.StageId.brief) == ()

    with pytest.raises(runtime_ports.ExportRejected):
        exporter.supported_formats_for_content(
            "not-json",
            expected_stage=runtime_models.StageId.full_script,
        )

    class _LegacyMockExporter:
        async def export(self, *args, **kwargs):
            raise AssertionError("export should not be invoked for capability check")

    db = SQLiteDatabase(tmp_path / "runtime.sqlite3", trusted_root=tmp_path)
    service = AgentRuntimeService(
        repository=SQLiteRunRepository(db),
        artifacts=SQLiteArtifactRepository(db),
        registry=CapabilityRegistry(),
        artifact_exporter=_LegacyMockExporter(),
    )
    formats = asyncio.run(
        service.export_formats_for_review(
            runtime_models.Identifier("run_x"),
            runtime_models.Identifier("rev_x"),
            runtime_models.Identifier("ver_x"),
        )
    )
    assert formats == ()

    class _StubIdentity:
        async def resolve_context(self, credential_ref):
            raise AssertionError("not used")

        async def authorize(self, context, action, resource_refs):
            return True

        async def project_is_available(self, context):
            return True

    app = RuntimeAgentUseCase(
        service=service,
        identity=_StubIdentity(),
        profiles=None,
    )
    assert getattr(app.service.artifact_exporter, "supported_formats", None) is None
