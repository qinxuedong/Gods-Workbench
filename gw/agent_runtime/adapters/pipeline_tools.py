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

"""MVP2 生产能力以 Agent 工具形式注册（剧本、分镜、样片、I2V、时间线与母带）。

边界约束：
- 生产服务一律注入；剧本/分镜工具按 stage 映射到唯一 ``script``/``storyboard``
  门禁，复用 ``require_gate_for_tool``，无批准状态时 fail closed；
- ``animatic_generate``（QIN-734 / #1018）为本地零算力动态样片组装入口，
  成本 ``free``，必须声明独立权限 ``animatic.generate`` 并经唯一的
  ``GateKind.animatic`` 门禁 approved；无批准状态一律 fail closed；
- I2V 只有唯一的 ``i2v_submit`` 门禁获批后才可调用；
- 非免费时间线工具复用 ``require_gate_for_tool``，无批准状态时 fail closed；
- ``master_render``（MVP2-T5c，QIN-462）虽为本地 free 成本但产物不可逆，
  必须经唯一的 ``master_output`` 门禁 approved；无批准状态一律 fail closed；
- 本模块导出 ``PIPELINE_TOOL_GATE_KINDS`` 映射表供上游编排层对接；
- 本模块不选择 provider、不读取凭据，真实凭据由服务端视频任务服务管理；
- 同一 ``run_id`` 与 ``idempotency_key`` 的重复调用只触发一次底层调用
  （进程内有界 LRU 备忘；已有持久 run 时双写 ``agent_tool_memo``，重启后仍可命中）；
- 返回值经 ``sanitize_tool_result`` 清洗：绝对路径（POSIX / Windows 盘符 /
  UNC 三种风格，含嵌在普通文本中的路径）一律脱敏，凭据类字段整体剔除；
  底层异常消息同样脱敏后以 ``from None`` 抛出。
"""

from __future__ import annotations

import hashlib
import inspect
import json
import re
from collections import OrderedDict
from collections.abc import Callable, Mapping
from dataclasses import dataclass
from typing import Any, Protocol, runtime_checkable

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
from gw.core.errors import CleanroomException, VersionConflictException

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

_ANIMATIC_SHOT_SCHEMA: dict[str, Any] = {
    "type": "object",
    "additionalProperties": False,
    "required": ["shot_id", "visual_asset_id"],
    "properties": {
        "shot_id": {"type": "string", "minLength": 1, "maxLength": 128},
        "visual_asset_id": {"type": "string", "minLength": 1, "maxLength": 128},
        "audio_asset_id": {"type": "string", "minLength": 1, "maxLength": 128},
        "audio_duration": {"type": "number", "exclusiveMinimum": 0},
        "pad": {"type": "number", "minimum": 0},
        "word_timestamps": {"type": "array", "items": {"type": "object"}},
        "subtitle_vtt": {"type": "string", "minLength": 1, "maxLength": 20000},
        "fallback_duration": {"type": "number", "exclusiveMinimum": 0},
    },
}

_ANIMATIC_GENERATE_INPUT_SCHEMA: dict[str, Any] = {
    "type": "object",
    "additionalProperties": False,
    "required": ["run_id", "project_id", "pipeline_id", "shots", "idempotency_key"],
    "properties": {
        "run_id": {"type": "string", "minLength": 1},
        "project_id": {"type": "string", "minLength": 1, "maxLength": 128},
        "pipeline_id": {"type": "string", "minLength": 1, "maxLength": 128},
        "shots": {
            "type": "array",
            "minItems": 1,
            "maxItems": 500,
            "items": _ANIMATIC_SHOT_SCHEMA,
        },
        "idempotency_key": {"type": "string", "minLength": 8},
        "audio_fallback_policy": {
            "type": "string",
            "enum": ["fail_closed", "degrade_silent"],
        },
        "persist_timeline": {"type": "boolean"},
        "expected_version": {"type": "integer", "minimum": 1},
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
_CREDENTIAL_VALUE_PATTERN = re.compile(
    r"(?i)\b(?:api[-_ ]?key|access[-_ ]?(?:key|token)|token|secret|password|passwd|authorization|credential|cookie)"
    r"\b\s*[:=]\s*\S+|\bbearer\s+\S+|\bsk-[A-Za-z0-9_-]{8,}"
)
_REDACTED_PATH = "<redacted-absolute-path>"
_REDACTED_CREDENTIAL = "<redacted-credential>"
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


@runtime_checkable
class AnimaticGenerateService(Protocol):
    """注入的动态样片生成边界；实现方负责分镜时长锁定与可选时间线持久化。"""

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
    ) -> Mapping[str, Any]: ...


# 兼容旧单参回调；新回调可额外接受关键字参数 ``stage_attempt_id`` 以按尝试作用域解析。
GateLookup = Callable[..., GateState | None]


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
    animatic_generate: AnimaticGenerateService | None = None


@dataclass(frozen=True, slots=True)
class _GateCostRegistration:
    """门禁策略读取所需的最小工具注册视图。"""

    cost_state: ToolCostState


_I2V_GATE_REGISTRATION = _GateCostRegistration(ToolCostState.metered)
_STAGE_GATE_REGISTRATION = _GateCostRegistration(ToolCostState.metered)

# master_render 虽为本地 free 成本但不可逆；门禁校验固定以 metered 视图执行，
# 使 ``require_gate_for_tool`` 不因 cost=free 而放行。
_MASTER_GATE_REGISTRATION = _GateCostRegistration(ToolCostState.metered)

# animatic_generate 同样为本地 free 成本，但须经唯一的 GateKind.animatic 门禁放行。
_ANIMATIC_GATE_REGISTRATION = _GateCostRegistration(ToolCostState.metered)

# 剧本/分镜阶段到生产链门禁类型的显式映射；未列出的 stage 由 schema 拒绝。
_STAGE_GATE_KINDS: dict[str, GateKind] = {
    "full_script": GateKind.script,
    "scene_script": GateKind.script,
    "storyboard_text": GateKind.storyboard,
}

# 工具名到生产链门禁类型的公开映射表（对接 #412 / #413 编排层）。
PIPELINE_TOOL_GATE_KINDS: dict[str, GateKind] = {
    "script_generate": GateKind.script,
    "storyboard_generate": GateKind.storyboard,
    "animatic_generate": GateKind.animatic,
    "i2v_generate": GateKind.i2v_submit,
    "master_render": GateKind.master_output,
}


class _BoundedMemo:
    """按 ``(run_id, idempotency_key)`` 隔离的有界 LRU 备忘。

    内存层受条目上限约束；当存在真实持久 run 时叠加 ``agent_tool_memo``
    SQLite 幂等表（请求指纹校验），进程重启后仍命中原结果且不重复外部调用。
    """

    def __init__(
        self,
        max_entries: int = _MEMO_MAX_ENTRIES,
        *,
        database: Any | None = None,
        tool_name: str = "",
    ) -> None:
        self._entries: OrderedDict[tuple[str, str], tuple[str | None, Any]] = (
            OrderedDict()
        )
        self._max_entries = max_entries
        self._database = database
        self._tool_name = tool_name

    @staticmethod
    def _conflict(run_id: str, fingerprint: str | None) -> DomainError:
        return DomainError(
            ErrorCode.IDEMPOTENCY_CONFLICT,
            "The idempotency key was reused with a different tool request.",
            request_id=run_id,
        )

    def _run_persisted(self, run_id: str) -> bool:
        if self._database is None:
            return False
        with self._database.connect() as connection:
            row = connection.execute(
                "SELECT 1 FROM runs WHERE run_id=?", (run_id,)
            ).fetchone()
        return row is not None

    def _remember(self, key: tuple[str, str], fp: str | None, value: Any) -> None:
        self._entries[key] = (fp, value)
        self._entries.move_to_end(key)
        while len(self._entries) > self._max_entries:
            self._entries.popitem(last=False)

    def get(
        self, key: tuple[str, str], *, request_fingerprint: str | None = None
    ) -> Any:
        if key in self._entries:
            stored_fp, value = self._entries[key]
            if (
                request_fingerprint is not None
                and stored_fp is not None
                and stored_fp != request_fingerprint
            ):
                raise self._conflict(key[0], request_fingerprint)
            self._entries.move_to_end(key)
            return value
        if self._database is None or not self._run_persisted(key[0]):
            return _MISSING
        with self._database.connect() as connection:
            row = connection.execute(
                "SELECT request_fingerprint, result_json FROM agent_tool_memo"
                " WHERE run_id=? AND idempotency_key=?",
                key,
            ).fetchone()
        if row is None:
            return _MISSING
        if (
            request_fingerprint is not None
            and row["request_fingerprint"] != request_fingerprint
        ):
            raise self._conflict(key[0], request_fingerprint)
        value = json.loads(row["result_json"])
        self._remember(key, row["request_fingerprint"], value)
        return value

    def put(
        self,
        key: tuple[str, str],
        value: Any,
        *,
        request_fingerprint: str | None = None,
    ) -> None:
        self._remember(key, request_fingerprint, value)
        if self._database is None or not self._run_persisted(key[0]):
            return
        from gw.core.write_window import writes_blocked

        if writes_blocked():
            return
        serialized = json.dumps(
            value, sort_keys=True, separators=(",", ":"), ensure_ascii=False
        )
        connection = self._database.transaction()
        try:
            connection.execute(
                "INSERT INTO agent_tool_memo("
                "run_id, idempotency_key, request_fingerprint, result_json"
                ") VALUES(?, ?, ?, ?)"
                " ON CONFLICT(run_id, idempotency_key) DO NOTHING",
                (
                    key[0],
                    key[1],
                    request_fingerprint or "",
                    serialized,
                ),
            )
            self._database.close_commit(connection)
        except Exception:
            self._database.close_rollback(connection)
            raise


def _request_fingerprint(tool_name: str, payload: Mapping[str, Any]) -> str:
    raw = json.dumps(
        {"tool": tool_name, "payload": payload},
        sort_keys=True,
        separators=(",", ":"),
        ensure_ascii=False,
        default=str,
    )
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()


def _stage_attempt_id_from_key(idempotency_key: str | None) -> Identifier | None:
    prefix = "stage-tool:"
    if not idempotency_key or not idempotency_key.startswith(prefix):
        return None
    rest = idempotency_key[len(prefix) :]
    attempt_raw, separator, tool_name = rest.rpartition(":")
    if not separator or not attempt_raw or not tool_name:
        return None
    try:
        return Identifier(attempt_raw)
    except (ValidationError, ValueError):
        return None


def _memo_database(services: PipelineToolServices) -> Any | None:
    if services.gate_store is None:
        return None
    return getattr(services.gate_store, "database", None)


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
    gate_store: GateStore | None,
    run_identifier: Identifier,
    kind: GateKind,
    *,
    idempotency_key: str | None = None,
) -> GateState | None:
    """按当前尝试作用域解析门禁；无作用域旧记录仅在唯一时兼容。"""
    if gate_store is None:
        return None
    record = gate_store.resolve_active(
        run_identifier,
        kind,
        stage_attempt_id=_stage_attempt_id_from_key(idempotency_key),
    )
    return record.state if record is not None else None


def _lookup_gate_state(
    gate_lookup: GateLookup,
    run_id: str,
    *,
    idempotency_key: str | None,
) -> GateState | None:
    """向门禁回调透传尝试作用域，同时兼容仅接受单个 ``run_id`` 的旧回调。"""
    stage_attempt_id = _stage_attempt_id_from_key(idempotency_key)
    try:
        parameters = inspect.signature(gate_lookup).parameters
    except (TypeError, ValueError):
        return gate_lookup(run_id)
    scope_parameter = parameters.get("stage_attempt_id")
    supports_scope = (
        scope_parameter is not None
        and scope_parameter.kind
        in {inspect.Parameter.POSITIONAL_OR_KEYWORD, inspect.Parameter.KEYWORD_ONLY}
    ) or any(
        parameter.kind is inspect.Parameter.VAR_KEYWORD
        for parameter in parameters.values()
    )
    if supports_scope:
        return gate_lookup(run_id, stage_attempt_id=stage_attempt_id)
    return gate_lookup(run_id)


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


def _sanitize_error_message(message: str) -> str:
    """脱敏异常文本中的绝对路径与内嵌凭据，防止通过错误消息外泄。"""
    redacted = _redact_embedded_paths(str(message or ""))
    return _CREDENTIAL_VALUE_PATTERN.sub(_REDACTED_CREDENTIAL, redacted)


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
    if isinstance(value, str):
        redacted = _redact_embedded_paths(value)
        return _CREDENTIAL_VALUE_PATTERN.sub(_REDACTED_CREDENTIAL, redacted)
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
        idempotency_key = str(payload["idempotency_key"])
        gate_state = _unique_gate_state(
            services.gate_store,
            run_identifier,
            _STAGE_GATE_KINDS[stage],
            idempotency_key=idempotency_key,
        )
        require_gate_for_tool(
            _STAGE_GATE_REGISTRATION,
            gate_state,
            request_id=run_id,
        )

        memo_key = (run_id, idempotency_key)
        fingerprint = _request_fingerprint(memo._tool_name or "stage_generate", payload)
        cached = memo.get(memo_key, request_fingerprint=fingerprint)
        if cached is not _MISSING:
            return sanitize_tool_result(cached)
        result = await services.stage_candidate.generate_stage_candidate(
            run_id=run_id,
            stage=stage,
            idempotency_key=idempotency_key,
            instructions=payload.get("instructions"),
        )
        sanitized = sanitize_tool_result(result)
        memo.put(memo_key, sanitized, request_fingerprint=fingerprint)
        return sanitize_tool_result(sanitized)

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
        idempotency_key = str(payload["idempotency_key"])
        gate_state = _unique_gate_state(
            services.gate_store,
            run_identifier,
            GateKind.i2v_submit,
            idempotency_key=idempotency_key,
        )
        require_gate_for_tool(
            _I2V_GATE_REGISTRATION,
            gate_state,
            request_id=run_id,
        )

        memo_key = (run_id, idempotency_key)
        fingerprint = _request_fingerprint("i2v_generate", payload)
        cached = memo.get(memo_key, request_fingerprint=fingerprint)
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
        memo.put(memo_key, sanitized, request_fingerprint=fingerprint)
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
        idempotency_key = str(payload["idempotency_key"])
        gate_state = (
            _lookup_gate_state(
                gate_lookup, run_id, idempotency_key=idempotency_key
            )
            if cost_state is not ToolCostState.free and gate_lookup is not None
            else None
        )
        require_gate_for_tool(
            _GateCostRegistration(cost_state), gate_state, request_id=run_id
        )

        memo_key = (run_id, idempotency_key)
        fingerprint = _request_fingerprint("timeline_compose", payload)
        cached = memo.get(memo_key, request_fingerprint=fingerprint)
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
        memo.put(memo_key, sanitized, request_fingerprint=fingerprint)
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
        idempotency_key = str(payload["idempotency_key"])
        gate_state = _unique_gate_state(
            gate_store,
            run_identifier,
            GateKind.master_output,
            idempotency_key=idempotency_key,
        )
        require_gate_for_tool(
            _MASTER_GATE_REGISTRATION,
            gate_state,
            request_id=run_id,
        )

        memo_key = (run_id, idempotency_key)
        fingerprint = _request_fingerprint("master_render", payload)
        cached = memo.get(memo_key, request_fingerprint=fingerprint)
        if cached is not _MISSING:
            return sanitize_tool_result(cached)
        result = await services.render_master(
            run_id=run_id,
            project_id=str(payload["project_id"]),
            timeline_manifest=dict(payload["timeline_manifest"]),
            idempotency_key=idempotency_key,
        )
        sanitized = sanitize_tool_result(result)
        memo.put(memo_key, sanitized, request_fingerprint=fingerprint)
        return sanitize_tool_result(sanitized)

    return handler


def _make_animatic_handler(
    services: AnimaticGenerateService,
    schema: Mapping[str, Any],
    memo: _BoundedMemo,
    gate_store: GateStore | None,
) -> Any:
    """构造动态样片 handler：先强制 ``animatic`` 门禁，再幂等调用注入能力。

    返回值与异常均经绝对路径与凭据脱敏；底层异常一律以 ``from None`` 抛出，
    避免泄露本地路径、凭据或原始内部栈上下文。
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
                request_id=str(payload.get("run_id") or "animatic-tool"),
            ) from None

        run_id = str(payload["run_id"])
        run_identifier = _require_identifier(run_id, request_id="animatic-tool")
        idempotency_key = str(payload["idempotency_key"])
        gate_state = _unique_gate_state(
            gate_store,
            run_identifier,
            GateKind.animatic,
            idempotency_key=idempotency_key,
        )
        require_gate_for_tool(
            _ANIMATIC_GATE_REGISTRATION,
            gate_state,
            request_id=run_id,
        )

        memo_key = (run_id, idempotency_key)
        fingerprint = _request_fingerprint("animatic_generate", payload)
        cached = memo.get(memo_key, request_fingerprint=fingerprint)
        if cached is not _MISSING:
            return sanitize_tool_result(cached)

        shots = [dict(item) for item in payload["shots"]]
        audio_fallback_policy = str(payload.get("audio_fallback_policy") or "fail_closed")
        persist_timeline = bool(payload.get("persist_timeline", False))
        expected_version = payload.get("expected_version")

        try:
            result = await services.generate_animatic(
                run_id=run_id,
                project_id=str(payload["project_id"]),
                pipeline_id=str(payload["pipeline_id"]),
                shots=shots,
                idempotency_key=idempotency_key,
                audio_fallback_policy=audio_fallback_policy,
                persist_timeline=persist_timeline,
                expected_version=expected_version,
            )
        except DomainError as exc:
            raise DomainError(
                exc.code,
                _sanitize_error_message(exc.message),
                request_id=exc.request_id,
            ) from None
        except VersionConflictException as exc:
            raise DomainError(
                ErrorCode.REVISION_CONFLICT,
                _sanitize_error_message(str(exc)),
                request_id=run_id,
            ) from None
        except CleanroomException as exc:
            code = (
                ErrorCode.REVISION_CONFLICT
                if exc.status_code == 409
                else ErrorCode.VALIDATION_FAILED
                if exc.status_code in {400, 404, 422}
                else ErrorCode.UPSTREAM_UNAVAILABLE
            )
            raise DomainError(
                code,
                _sanitize_error_message(exc.message),
                request_id=run_id,
            ) from None
        except Exception as exc:
            raise DomainError(
                ErrorCode.UPSTREAM_UNAVAILABLE,
                _sanitize_error_message(str(exc) or "动态样片生成失败"),
                request_id=run_id,
            ) from None

        sanitized = sanitize_tool_result(result)
        memo.put(memo_key, sanitized, request_fingerprint=fingerprint)
        return sanitize_tool_result(sanitized)

    return handler


def _make_memo(services: PipelineToolServices, tool_name: str) -> _BoundedMemo:
    return _BoundedMemo(database=_memo_database(services), tool_name=tool_name)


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
            handler=_make_stage_handler(
                services, _TOOL_INPUT_SCHEMA, _make_memo(services, "script_generate")
            ),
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
                    _make_memo(services, "timeline_compose"),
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
            handler=_make_i2v_handler(
                services, _I2V_INPUT_SCHEMA, _make_memo(services, "i2v_generate")
            ),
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
                services,
                _STORYBOARD_INPUT_SCHEMA,
                _make_memo(services, "storyboard_generate"),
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
                    _make_memo(services, "master_render"),
                    services.gate_store,
                ),
                required_permissions=(Identifier("video.generate"),),
                input_schema=_MASTER_RENDER_INPUT_SCHEMA,
                risk_level=ToolRiskLevel.critical,
                cost_state=ToolCostState.free,
                idempotency_supported=True,
            )
        )
    if services.animatic_generate is not None:
        registry.register_tool(
            ToolRegistration(
                name="animatic_generate",
                handler=_make_animatic_handler(
                    services.animatic_generate,
                    _ANIMATIC_GENERATE_INPUT_SCHEMA,
                    _make_memo(services, "animatic_generate"),
                    services.gate_store,
                ),
                required_permissions=(Identifier("animatic.generate"),),
                input_schema=_ANIMATIC_GENERATE_INPUT_SCHEMA,
                risk_level=ToolRiskLevel.medium,
                cost_state=ToolCostState.free,
                idempotency_supported=True,
            )
        )


__all__ = [
    "AnimaticGenerateService",
    "MasterRenderService",
    "PIPELINE_TOOL_GATE_KINDS",
    "PipelineToolServices",
    "StageCandidateService",
    "VideoGenerationService",
    "TimelineComposeService",
    "GateLookup",
    "is_absolute_path_string",
    "register_pipeline_tools",
    "sanitize_tool_result",
]
