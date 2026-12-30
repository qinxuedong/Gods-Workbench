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

"""智能体单任务模型调用上限持久化配置服务。"""

from __future__ import annotations

import sys
from typing import Any

from gw.core import storage
from gw.core.errors import CleanroomException
from gw.settings import execution_config
from gw.settings.providers import _check_regular_state_files, _conflict


class AgentExecutionSettingsService:
    """智能体单任务模型调用上限单快照原子落盘；各实例共享命名空间 CAS 锁。"""

    _STATE_KEYS = frozenset(
        {"schema_version", "revision", "max_model_calls_per_run", "updated_at"}
    )

    def __init__(self) -> None:
        self._state = storage.JsonState(
            execution_config.AGENT_SETTINGS_NAMESPACE, self._empty_state
        )

    @staticmethod
    def _empty_state() -> dict[str, Any]:
        # 通用 JSON 读器对损坏文件返回默认值；配置快照必须拒绝该降级，避免下一次保存覆盖原文件。
        if (
            storage.data_root() / execution_config.AGENT_SETTINGS_FILE_NAME
        ).exists():
            raise CleanroomException(
                503,
                "AGENT_SETTINGS_UNAVAILABLE",
                "智能体调用上限配置文件无法读取，未覆盖已有配置",
            )
        return {
            "schema_version": 1,
            "revision": 1,
            "max_model_calls_per_run": None,
            "updated_at": None,
        }

    def _checked_state(self, state: Any) -> dict[str, Any]:
        if (
            not isinstance(state, dict)
            or set(state) != self._STATE_KEYS
            or state.get("schema_version") != 1
            or type(state.get("revision")) is not int
            or state["revision"] < 1
            or not (
                state.get("updated_at") is None
                or isinstance(state.get("updated_at"), str)
            )
        ):
            raise CleanroomException(
                503, "AGENT_SETTINGS_UNAVAILABLE", "智能体调用上限配置快照格式无效"
            )
        value = state.get("max_model_calls_per_run")
        if value is not None and (
            type(value) is not int
            or not (
                execution_config.AGENT_MODEL_CALL_LIMIT_MIN
                <= value
                <= execution_config.AGENT_MODEL_CALL_LIMIT_MAX
            )
        ):
            raise CleanroomException(
                503, "AGENT_SETTINGS_UNAVAILABLE", "智能体调用上限配置快照格式无效"
            )
        return state

    @staticmethod
    def _check_files() -> None:
        """读取与写入前拒绝目标/临时文件链接，避免通用 JSON 读器跟随链接。"""
        _check_regular_state_files(
            execution_config.AGENT_SETTINGS_FILE_NAME,
            "AGENT_SETTINGS_UNAVAILABLE",
            "智能体调用上限配置文件不允许链接或异常类型",
        )

    def read_persisted_value(self) -> int | None:
        """只读当前保存值；未保存过返回 None（由解析层回退默认值）。"""
        self._check_files()
        state = self._checked_state(self._state.read())
        return state["max_model_calls_per_run"]

    def get_snapshot(self) -> dict[str, Any]:
        self._check_files()
        state = self._checked_state(self._state.read())
        return self._snapshot(state)

    @staticmethod
    def _snapshot(
        state: dict[str, Any],
        resolution: execution_config.ModelCallLimitResolution | None = None,
    ) -> dict[str, Any]:
        saved = state["max_model_calls_per_run"]
        if resolution is None:
            resolution = execution_config.resolve_effective_model_call_limit()
        return {
            "revision": state["revision"],
            "max_model_calls_per_run": (
                saved
                if saved is not None
                else execution_config.AGENT_MODEL_CALL_LIMIT_DEFAULT
            ),
            "saved": saved is not None,
            "default_max_model_calls_per_run": (
                execution_config.AGENT_MODEL_CALL_LIMIT_DEFAULT
            ),
            "min": execution_config.AGENT_MODEL_CALL_LIMIT_MIN,
            "max": execution_config.AGENT_MODEL_CALL_LIMIT_MAX,
            "updated_at": state["updated_at"],
            "effective": {
                "value": resolution.value,
                "source": resolution.source,
            },
            "env_override": {
                "active": resolution.env_locked,
                "valid": resolution.source == execution_config.SOURCE_ENV,
                "value": (
                    resolution.value
                    if resolution.source == execution_config.SOURCE_ENV
                    else None
                ),
            },
        }

    def update(self, payload: Any) -> dict[str, Any]:
        """CAS 保存调用上限；环境变量覆盖时不阻止保存，仅在快照中如实标记生效来源。"""
        if not isinstance(payload, dict):
            raise CleanroomException(
                400, "INVALID_AGENT_CALL_LIMIT", "智能体调用上限请求体必须为对象"
            )
        if set(payload) - {"max_model_calls_per_run", "expected_version"}:
            raise CleanroomException(
                400, "INVALID_AGENT_CALL_LIMIT", "智能体调用上限请求包含不支持的字段"
            )
        expected_version = payload.get("expected_version")
        if (
            isinstance(expected_version, bool)
            or not isinstance(expected_version, int)
            or expected_version < 1
        ):
            raise CleanroomException(
                400, "EXPECTED_VERSION_REQUIRED", "更新智能体调用上限必须携带正整数期望版本"
            )
        value = payload.get("max_model_calls_per_run")
        minimum = execution_config.AGENT_MODEL_CALL_LIMIT_MIN
        maximum = execution_config.AGENT_MODEL_CALL_LIMIT_MAX
        if (
            isinstance(value, bool)
            or not isinstance(value, int)
            or not (minimum <= value <= maximum)
        ):
            raise CleanroomException(
                400,
                "INVALID_AGENT_CALL_LIMIT",
                f"单任务模型调用上限必须为 {minimum}..{maximum} 的整数",
            )

        def commit(state: dict[str, Any]) -> dict[str, Any]:
            current = self._checked_state(state)
            current_revision = current["revision"]
            if expected_version != current_revision:
                raise _conflict(
                    "VERSION_CONFLICT",
                    expected_version,
                    current_revision,
                    "智能体调用上限配置已被修改，请重新读取后重试",
                )
            state.clear()
            state.update(
                {
                    "schema_version": 1,
                    "revision": current_revision + 1,
                    "max_model_calls_per_run": value,
                    "updated_at": storage.now_iso(),
                }
            )
            return self._snapshot(
                dict(state), execution_config.resolve_with_persisted(value)
            )

        try:
            self._check_files()
            return self._state.mutate(commit)
        except OSError:
            raise CleanroomException(
                503,
                "AGENT_SETTINGS_UNAVAILABLE",
                "智能体调用上限配置未能落盘，原配置保持不变",
            ) from None


default_agent_execution_settings_service = AgentExecutionSettingsService()


def read_persisted_agent_call_limit() -> int | None:
    """供执行配置解析层热读取；配置损坏时抛 503 由解析层转为 fail-closed。"""
    facade = sys.modules.get("gw.settings.service")
    svc = getattr(
        facade,
        "default_agent_execution_settings_service",
        default_agent_execution_settings_service,
    )
    return svc.read_persisted_value()
