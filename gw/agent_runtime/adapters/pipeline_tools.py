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

"""MVP2 生产能力以 Agent 工具形式注册（剧本、分镜、I2V 及注入的时间线能力）。

核查结论（截至基线 ``origin/master`` 4c207e4 / 5b21de3，QIN-446 票面要求）：
- ``gw/`` 内除 ``gw/agent_runtime/policy.py`` 的 ``CapabilityRegistry.register_tool``
  定义处外没有任何 ``register_tool(`` / ``ToolRegistration(`` 调用点，
  剧本/分镜/样片均未注册为工具 → 本模块按票面新注册；
- ``animatic``（样片/动态预览）在 ``gw/`` 内检索（``animatic``、``样片``）无
  任何生成入口 → 按票面**不注册** ``animatic_generate``，待样片能力落地后另行登记。

边界约束：
- 生产服务一律注入；剧本/分镜工具按 stage 映射到唯一 ``script``/``storyboard``
  门禁，复用 ``require_gate_for_tool``，无批准状态时 fail closed；
- I2V 只有唯一的 ``i2v_submit`` 门禁获批后才可调用；
- 非免费时间线工具复用 ``require_gate_for_tool``，无批准状态时 fail closed；
- ``master_render``（MVP2-T5c，QIN-462）虽为本地 free 成本但产物不可逆，
  必须经唯一的 ``master_output`` 门禁 approved；无批准状态一律 fail closed；
- 本模块不选择 provider、不读取凭据，真实凭据由服务端视频任务服务管理；
- 同一 ``run_id`` 与 ``idempotency_key`` 的重复调用只触发一次底层调用
  （按 ``(run_id, idempotency_key)`` 隔离的有界进程内 LRU 备忘）；
- 返回值经 ``sanitize_tool_result`` 清洗：绝对路径（POSIX / Windows 盘符 /
  UNC 三种风格，含嵌在普通文本中的路径）一律脱敏，凭据类字段整体剔除。
"""

from __future__ import annotations

import re
from collections import OrderedDict
from dataclasses import dataclass
from typing import Any, Callable, Mapping, Protocol, runtime_checkable

from jsonschema import Draft202012Validator
from pydantic import ValidationError

from gw.agent_episode.gates import (
    GateKind,
    GateState,
    GateStore,
    require_gate_for_tool,
)
from gw.agent_runtime.errors import DomainError
from gw.agent_runtime.models import ErrorCode, Identifier, ToolCostState, ToolRiskLevel
from gw.agent_runtime.policy import CapabilityRegistry, ToolRegistration

# 与票面 schema 样例一致：run_id + stage + idempotency_key 必填，
# instructions 为受限长度的可选自然语言补充。
_TOOL_INPUT_SCHEMA: dict[str, Any] = {
    "type": "object",
    "additionalProperties": False,
    "required": ["run_id", "stage", "idempotency_key"],
    "properties": {
        "run_id": {"type": "string", "minLength": 1},
        "stage": {"type": "string", "enum": ["full_script", "scene_script"]},
        "idempotency_key": {"type": "string", "minLength": 8},
        "instructions": {"type": "string", "maxLength": 4000},
    },
}
_STORYBOARD_INPUT_SCHEMA: dict[str, Any] = {
    "type": "object",
    "additionalProperties": False,
    "required": ["run_id", "stage", "idempotency_key"],
    "properties": {
        "run_id": {"type": "string", "minLength": 1},
        "stage": {"type": "string", "enum": ["storyboard_text"]},
        "idempotency_key": {"type": "string", "minLength": 8},
        "instructions": {"type": "string", "maxLength": 4000},
    },
}
_I2V_INPUT_SCHEMA: dict[str, Any] = {
    "type": "object",
    "additionalProperties": False,
    "required": [
        "run_id",
        "idempotency_key",
        "provider_id",
        "model",
        "prompt",
        "duration",
        "aspect_ratio",
        "production_context",
    ],
    "properties": {
        "run_id": {"type": "string", "minLength": 1},
        "idempotency_key": {"type": "string", "minLength": 8},
        "provider_id": {"type": "string", "minLength": 1, "maxLength": 128},
        "model": {"type": "string", "minLength": 1, "maxLength": 256},
        "prompt": {"type": "string", "minLength": 1, "maxLength": 20000},
        "duration": {"type": "number", "exclusiveMinimum": 0, "maximum": 120},
        "aspect_ratio": {"type": "string", "enum": ["16:9", "9:16", "1:1"]},
        "production_context": {
            "type": "object",
            "additionalProperties": False,
            "required": ["project_id", "canvas_id", "entity_id"],
            "properties": {
                "project_id": {"type": "string", "minLength": 1, "maxLength": 128},
                "canvas_id": {"type": "string", "minLength": 1, "maxLength": 128},
                "entity_id": {"type": "string", "minLength": 1, "maxLength": 128},
            },
        },
    },
}
_TIMELINE_COMPOSE_INPUT_SCHEMA: dict[str, Any] = {
    "type": "object",
    "additionalProperties": False,
    "required": [
        "run_id",
        "project_id",
        "pipeline_id",
        "timeline_manifest",
        "idempotency_key",
    ],
    "properties": {
        "run_id": {"type": "string", "minLength": 1},
        "project_id": {"type": "string", "minLength": 1},
        "pipeline_id": {"type": "string", "minLength": 1},
        "timeline_manifest": {"type": "object"},
        "idempotency_key": {"type": "string", "minLength": 8},
    },
}

_MASTER_RENDER_INPUT_SCHEMA: dict[str, Any] = {
    "type": "object",
    "additionalProperties": False,
    "required": ["run_id", "project_id", "timeline_manifest", "idempotency_key"],
    "properties": {
        "run_id": {"type": "string", "minLength": 1},
        "project_id": {"type": "string", "minLength": 1},
        "timeline_manifest": {"type": "object"},
        "idempotency_key": {"type": "string", "minLength": 8},
    },
}

# 三类绝对路径风格的检测（QIN-446 返工项 1：不得只依赖 POSIX 的 os.path.isabs，
# 且须覆盖嵌在普通文本中的路径，如 "failed reading /home/.../a.mp4"）。
_PATH_DELIMITERS = r"\s\"'(\[{=,;<>|"
_WINDOWS_DRIVE_PATTERN = re.compile(
    rf"(?:^|[{_PATH_DELIMITERS}])[A-Za-z]:[\\/]"
)
_UNC_PATH_PATTERN = re.compile(
    rf"(?:^|[{_PATH_DELIMITERS}])[/\\]{{2}}[^/\\\s]+[/\\]"
)
_POSIX_PATH_PATTERN = re.compile(
    rf"(?:^|[{_PATH_DELIMITERS}])/(?!/)[^\s/]"
)
_WINDOWS_DRIVE_ONLY_PATTERN = re.compile(r"^[A-Za-z]:$")

# 文本内嵌路径的替换规则；先长后短，避免 UNC/盘符路径被拆分误伤。
_UNC_REDACT_PATTERN = re.compile(
    r"[/\\]{2}[^/\\\s]+[/\\][^\s\"'<>|,;)\]}]*"
)
_WINDOWS_REDACT_PATTERN = re.compile(
    r"[A-Za-z]:[\\/][^\s\"'<>|,;)\]}]*"
)
_POSIX_REDACT_PATTERN = re.compile(
    r"(?<![A-Za-z0-9_~:])(?<![/\\])/(?!/)[^\s\"'<>|,;)\]}]+"
)

_CREDENTIAL_KEY_PATTERN = re.compile(
    r"(?:api[-_]?key|access[-_]?key|token|secret|password|passwd|authorization|credential|cookie)",
    re.IGNORECASE,
)
_REDACTED_PATH = "<redacted-absolute-path>"
_MISSING = object()
_MEMO_MAX_ENTRIES = 256


@runtime_checkable
class StageCandidateService(Protocol):
    """注入的前段候选生成服务边界；实现方负责构造领域请求与持久化。"""

    async def generate_stage_candidate(
        self,
        *,
        run_id: str,
        stage: str,
        idempotency_key: str,
        instructions: str | None,
    ) -> Mapping[str, Any]: ...


@runtime_checkable
class VideoGenerationService(Protocol):
    """注入的 I2V 服务边界；真实凭据仅由服务端 VideoTaskService 处理。"""

    def create_generation(
        self, payload: dict[str, Any], key_value: str | None, context: Any
    ) -> Mapping[str, Any]: ...


@runtime_checkable
class TimelineComposeService(Protocol):
    """注入的现有时间线能力；本模块不实现或重写时间线引擎。"""

    async def compose_timeline(
        self,
        *,
        run_id: str,
        project_id: str,
        pipeline_id: str,
        timeline_manifest: Mapping[str, Any],
        idempotency_key: str,
    ) -> Mapping[str, Any]: ...


@runtime_checkable
class MasterRenderService(Protocol):
    """注入的本地母带渲染边界；真实 ffmpeg 进程与落盘路径由实现方管理。

    对接 ``gw/media/ffmpeg_master.py`` 的 ``render_master_mp4``；本模块不
    直接执行 ffmpeg，也不感知素材绝对路径。
    """

    async def render_master(
        self,
        *,
        run_id: str,
        project_id: str,
        timeline_manifest: Mapping[str, Any],
        idempotency_key: str,
    ) -> Mapping[str, Any]: ...


GateLookup = Callable[[str], GateState | None]


@dataclass
class PipelineToolServices:
    """注册时注入的服务集合；测试以 fake 记录调用参数替换真实实现。"""

    stage_candidate: StageCandidateService
    video_task: VideoGenerationService | None = None
    gate_store: GateStore | None = None
    video_context: Any | None = None
    timeline_compose: TimelineComposeService | None = None
    timeline_cost_state: ToolCostState = ToolCostState.free
    master_render: MasterRenderService | None = None


@dataclass(frozen=True, slots=True)
class _GateCostRegistration:
    """门禁策略读取所需的最小工具注册视图。"""

    cost_state: ToolCostState


_I2V_GATE_REGISTRATION = _GateCostRegistration(ToolCostState.metered)
_STAGE_GATE_REGISTRATION = _GateCostRegistration(ToolCostState.metered)

# master_render 虽为本地 free 成本但不可逆；门禁校验固定以 metered 视图执行，
# 使 ``require_gate_for_tool`` 不因 cost=free 而放行。
_MASTER_GATE_REGISTRATION = _GateCostRegistration(ToolCostState.metered)

# 剧本/分镜阶段到生产链门禁类型的显式映射；未列出的 stage 由 schema 拒绝。
_STAGE_GATE_KINDS: dict[str, GateKind] = {
    "full_script": GateKind.script,
    "scene_script": GateKind.script,
    "storyboard_text": GateKind.storyboard,
}


class _BoundedMemo:
    """按 ``(run_id, idempotency_key)`` 隔离的有界 LRU 备忘。

    仅保存在进程内，条目数超过上限时淘汰最久未使用项，避免长时间运行后
    无界增长；跨 run 的同名幂等键互不串结果。
    """

    def __init__(self, max_entries: int = _MEMO_MAX_ENTRIES) -> None:
        self._entries: OrderedDict[tuple[str, str], Any] = OrderedDict()
        self._max_entries = max_entries

    def get(self, key: tuple[str, str]) -> Any:
        if key not in self._entries:
            return _MISSING
        self._entries.move_to_end(key)
        return self._entries[key]

    def put(self, key: tuple[str, str], value: Any) -> None:
        self._entries[key] = value
        self._entries.move_to_end(key)
        while len(self._entries) > self._max_entries:
            self._entries.popitem(last=False)


def _require_identifier(value: str, *, request_id: str) -> Identifier:
    """把入参 run_id 收敛为稳定标识符；非法值转标准 DomainError。"""
    try:
        return Identifier(value)
    except ValidationError as exc:
        raise DomainError(
            ErrorCode.VALIDATION_FAILED,
            "工具入参包含非法标识符。",
            request_id=request_id,
        ) from exc


def _unique_gate_state(
    gate_store: GateStore | None, run_identifier: Identifier, kind: GateKind
) -> GateState | None:
    """仅当同 run 存在唯一一条指定 kind 的门禁时返回其状态，否则视为无门禁。"""
    records = gate_store.list_for_run(run_identifier) if gate_store is not None else ()
    matching = [record for record in records if record.kind is kind]
    return matching[0].state if len(matching) == 1 else None


def is_absolute_path_string(value: str) -> bool:
    """检测字符串是否含绝对路径：POSIX、Windows 盘符或 UNC 风格（含内嵌）。"""
    if not isinstance(value, str) or not value:
        return False
    if _WINDOWS_DRIVE_ONLY_PATTERN.match(value):
        return True
    return bool(
        _WINDOWS_DRIVE_PATTERN.search(value)
        or _UNC_PATH_PATTERN.search(value)
        or _POSIX_PATH_PATTERN.search(value)
    )


def _starts_with_absolute_path(value: str) -> bool:
    """字符串本身是否以绝对路径开头（纯路径值整体脱敏为占位符）。"""
    if _WINDOWS_DRIVE_ONLY_PATTERN.match(value):
        return True
    if value.startswith(("/", "\\", "//")):
        return len(value) > 1
    return bool(re.match(r"^[A-Za-z]:[\\/]", value))


def _redact_embedded_paths(value: str) -> str:
    """把字符串内的绝对路径片段替换为脱敏占位符，保留其余文本。"""
    if not is_absolute_path_string(value):
        return value
    if _starts_with_absolute_path(value):
        return _REDACTED_PATH
    redacted = _UNC_REDACT_PATTERN.sub(_REDACTED_PATH, value)
    redacted = _WINDOWS_REDACT_PATTERN.sub(_REDACTED_PATH, redacted)
    return _POSIX_REDACT_PATTERN.sub(_REDACTED_PATH, redacted)


def sanitize_tool_result(value: Any) -> Any:
    """递归清洗工具返回值：绝对路径脱敏、凭据字段剔除，供 AC5 断言。"""
    if isinstance(value, Mapping):
        cleaned: dict[str, Any] = {}
        for key, item in value.items():
            key_text = str(key)
            if _CREDENTIAL_KEY_PATTERN.search(key_text):
                continue
            cleaned[key_text] = sanitize_tool_result(item)
        return cleaned
    if isinstance(value, (list, tuple)):
        return [sanitize_tool_result(item) for item in value]
    if isinstance(value, str) and is_absolute_path_string(value):
        return _redact_embedded_paths(value)
    return value


def _make_stage_handler(
    services: PipelineToolServices, schema: Mapping[str, Any], memo: _BoundedMemo
) -> Any:
    """构造阶段候选 handler：schema 校验 → 门禁 fail closed → 有界幂等 → 注入服务。"""

    async def handler(arguments: Mapping[str, Any]) -> Any:
        payload = dict(arguments or {})
        errors = sorted(
            error.message for error in Draft202012Validator(schema).iter_errors(payload)
        )
        if errors:
            raise DomainError(
                ErrorCode.VALIDATION_FAILED,
                "工具入参未通过 schema 校验",
                request_id=str(payload.get("run_id") or "pipeline-tool"),
            )
        run_id = str(payload["run_id"])
        run_identifier = _require_identifier(run_id, request_id="pipeline-tool")
        stage = str(payload["stage"])
        gate_state = _unique_gate_state(
            services.gate_store, run_identifier, _STAGE_GATE_KINDS[stage]
        )
        require_gate_for_tool(
            _STAGE_GATE_REGISTRATION,
            gate_state,
            request_id=run_id,
        )

        idempotency_key = str(payload["idempotency_key"])
        memo_key = (run_id, idempotency_key)
        cached = memo.get(memo_key)
        if cached is not _MISSING:
            return sanitize_tool_result(cached)
        result = await services.stage_candidate.generate_stage_candidate(
            run_id=run_id,
            stage=stage,
            idempotency_key=idempotency_key,
            instructions=payload.get("instructions"),
        )
        memo.put(memo_key, result)
        return sanitize_tool_result(result)

    return handler


def _make_i2v_handler(
    services: PipelineToolServices,
    schema: Mapping[str, Any],
    memo: _BoundedMemo,
) -> Any:
    """仅在唯一 i2v_submit 门禁批准后调用注入的 I2V 服务。"""

    async def handler(arguments: Mapping[str, Any]) -> Any:
        payload = dict(arguments or {})
        errors = sorted(
            error.message for error in Draft202012Validator(schema).iter_errors(payload)
        )
        if errors:
            raise DomainError(
                ErrorCode.VALIDATION_FAILED,
                "工具入参未通过 schema 校验",
                request_id=str(payload.get("run_id") or "i2v-tool"),
            )

        run_id = str(payload["run_id"])
        run_identifier = _require_identifier(run_id, request_id="i2v-tool")
        gate_state = _unique_gate_state(
            services.gate_store, run_identifier, GateKind.i2v_submit
        )
        require_gate_for_tool(
            _I2V_GATE_REGISTRATION,
            gate_state,
            request_id=run_id,
        )

        idempotency_key = str(payload["idempotency_key"])
        memo_key = (run_id, idempotency_key)
        cached = memo.get(memo_key)
        if cached is not _MISSING:
            return sanitize_tool_result(cached)
        if services.video_task is None or services.video_context is None:
            raise DomainError(
                ErrorCode.CAPABILITY_UNSUPPORTED,
                "I2V generation service is not configured.",
                request_id="i2v_generate",
            )

        video_payload = {
            key: value
            for key, value in payload.items()
            if key not in {"run_id", "idempotency_key"}
        }
        video_payload["production_context"] = dict(payload["production_context"])
        result = services.video_task.create_generation(
            video_payload,
            idempotency_key,
            services.video_context,
        )
        sanitized = sanitize_tool_result(result)
        memo.put(memo_key, sanitized)
        return sanitize_tool_result(sanitized)

    return handler


def _make_timeline_handler(
    services: TimelineComposeService,
    schema: Mapping[str, Any],
    memo: _BoundedMemo,
    *,
    cost_state: ToolCostState,
    gate_lookup: GateLookup | None,
) -> Any:
    """构造时间线 handler：先校验门禁，再幂等调用注入的能力。"""

    async def handler(arguments: Mapping[str, Any]) -> Any:
        payload = dict(arguments or {})
        errors = sorted(
            error.message for error in Draft202012Validator(schema).iter_errors(payload)
        )
        if errors:
            raise DomainError(
                ErrorCode.VALIDATION_FAILED,
                "工具入参未通过 schema 校验",
                request_id=str(payload.get("run_id") or "timeline-tool"),
            )

        run_id = str(payload["run_id"])
        _require_identifier(run_id, request_id="timeline-tool")
        gate_state = (
            gate_lookup(run_id)
            if cost_state is not ToolCostState.free and gate_lookup is not None
            else None
        )
        require_gate_for_tool(
            _GateCostRegistration(cost_state), gate_state, request_id=run_id
        )

        idempotency_key = str(payload["idempotency_key"])
        memo_key = (run_id, idempotency_key)
        cached = memo.get(memo_key)
        if cached is not _MISSING:
            return sanitize_tool_result(cached)
        result = await services.compose_timeline(
            run_id=run_id,
            project_id=str(payload["project_id"]),
            pipeline_id=str(payload["pipeline_id"]),
            timeline_manifest=dict(payload["timeline_manifest"]),
            idempotency_key=idempotency_key,
        )
        sanitized = sanitize_tool_result(result)
        memo.put(memo_key, sanitized)
        return sanitize_tool_result(sanitized)

    return handler


def _make_master_render_handler(
    services: MasterRenderService,
    schema: Mapping[str, Any],
    memo: _BoundedMemo,
    gate_store: GateStore | None,
) -> Any:
    """构造母带渲染 handler：先强制 ``master_output`` 门禁，再幂等调用注入能力。

    成本虽为 free 但产物不可逆，与 i2v 相同以 metered 视图复用
    ``require_gate_for_tool``：无唯一的 approved ``master_output`` 门禁即拒绝。
    """

    async def handler(arguments: Mapping[str, Any]) -> Any:
        payload = dict(arguments or {})
        errors = sorted(
            error.message for error in Draft202012Validator(schema).iter_errors(payload)
        )
        if errors:
            raise DomainError(
                ErrorCode.VALIDATION_FAILED,
                "工具入参未通过 schema 校验",
                request_id=str(payload.get("run_id") or "master-tool"),
            )

        run_id = str(payload["run_id"])
        run_identifier = _require_identifier(run_id, request_id="master-tool")
        gate_state = _unique_gate_state(
            gate_store, run_identifier, GateKind.master_output
        )
        require_gate_for_tool(
            _MASTER_GATE_REGISTRATION,
            gate_state,
            request_id=run_id,
        )

        idempotency_key = str(payload["idempotency_key"])
        memo_key = (run_id, idempotency_key)
        cached = memo.get(memo_key)
        if cached is not _MISSING:
            return sanitize_tool_result(cached)
        result = await services.render_master(
            run_id=run_id,
            project_id=str(payload["project_id"]),
            timeline_manifest=dict(payload["timeline_manifest"]),
            idempotency_key=idempotency_key,
        )
        sanitized = sanitize_tool_result(result)
        memo.put(memo_key, sanitized)
        return sanitize_tool_result(sanitized)

    return handler


def register_pipeline_tools(
    registry: CapabilityRegistry,
    *,
    services: PipelineToolServices,
    gate_lookup: GateLookup | None = None,
) -> None:
    """注册已注入的前段与时间线工具；重复注册由 registry 唯一性约束拒绝。

    时间线服务未注入时不注册 ``timeline_compose``；幂等备忘按工具隔离。
    """
    registry.register_tool(
        ToolRegistration(
            name="script_generate",
            handler=_make_stage_handler(services, _TOOL_INPUT_SCHEMA, _BoundedMemo()),
            input_schema=_TOOL_INPUT_SCHEMA,
            risk_level=ToolRiskLevel.medium,
            cost_state=ToolCostState.metered,
            idempotency_supported=True,
        )
    )
    if services.timeline_compose is not None:
        registry.register_tool(
            ToolRegistration(
                name="timeline_compose",
                handler=_make_timeline_handler(
                    services.timeline_compose,
                    _TIMELINE_COMPOSE_INPUT_SCHEMA,
                    _BoundedMemo(),
                    cost_state=services.timeline_cost_state,
                    gate_lookup=gate_lookup,
                ),
                input_schema=_TIMELINE_COMPOSE_INPUT_SCHEMA,
                risk_level=ToolRiskLevel.medium,
                cost_state=services.timeline_cost_state,
                idempotency_supported=True,
            )
        )
    registry.register_tool(
        ToolRegistration(
            name="i2v_generate",
            handler=_make_i2v_handler(services, _I2V_INPUT_SCHEMA, _BoundedMemo()),
            required_permissions=(Identifier("video.generate"),),
            input_schema=_I2V_INPUT_SCHEMA,
            risk_level=ToolRiskLevel.high,
            cost_state=ToolCostState.metered,
            idempotency_supported=True,
        )
    )
    registry.register_tool(
        ToolRegistration(
            name="storyboard_generate",
            handler=_make_stage_handler(
                services, _STORYBOARD_INPUT_SCHEMA, _BoundedMemo()
            ),
            input_schema=_STORYBOARD_INPUT_SCHEMA,
            risk_level=ToolRiskLevel.medium,
            cost_state=ToolCostState.metered,
            idempotency_supported=True,
        )
    )
    if services.master_render is not None:
        registry.register_tool(
            ToolRegistration(
                name="master_render",
                handler=_make_master_render_handler(
                    services.master_render,
                    _MASTER_RENDER_INPUT_SCHEMA,
                    _BoundedMemo(),
                    services.gate_store,
                ),
                required_permissions=(Identifier("video.generate"),),
                input_schema=_MASTER_RENDER_INPUT_SCHEMA,
                risk_level=ToolRiskLevel.critical,
                cost_state=ToolCostState.free,
                idempotency_supported=True,
            )
        )


__all__ = [
    "MasterRenderService",
    "PipelineToolServices",
    "StageCandidateService",
    "VideoGenerationService",
    "TimelineComposeService",
    "GateLookup",
    "is_absolute_path_string",
    "register_pipeline_tools",
    "sanitize_tool_result",
]
