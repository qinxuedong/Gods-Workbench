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

"""剧集生成输出预算档位持久化配置服务。"""

from __future__ import annotations

import sys
from typing import Any

from gw.core import storage
from gw.core.errors import CleanroomException
from gw.settings import execution_config
from gw.settings.providers import _check_regular_state_files, _conflict


class ChatGenerationSettingsService:
    """剧集生成输出预算档位单快照原子落盘；各实例共享命名空间 CAS 锁。"""

    _STATE_KEYS = frozenset(
        {"schema_version", "revision", "max_output_tokens", "updated_at"}
    )

    def __init__(self) -> None:
        self._state = storage.JsonState(
            execution_config.CHAT_GENERATION_SETTINGS_NAMESPACE, self._empty_state
        )

    @staticmethod
    def _empty_state() -> dict[str, Any]:
        # 通用 JSON 读器对损坏文件返回默认值；配置快照必须拒绝该降级，避免下一次保存覆盖原文件。
        if (
            storage.data_root() / execution_config.CHAT_GENERATION_SETTINGS_FILE_NAME
        ).exists():
            raise CleanroomException(
                503,
                "CHAT_GENERATION_SETTINGS_UNAVAILABLE",
                "剧集生成输出预算配置文件无法读取，未覆盖已有配置",
            )
        return {
            "schema_version": 1,
            "revision": 1,
            "max_output_tokens": None,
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
                503,
                "CHAT_GENERATION_SETTINGS_UNAVAILABLE",
                "剧集生成输出预算配置快照格式无效",
            )
        value = state.get("max_output_tokens")
        if value is not None and (
            type(value) is not int
            or value not in execution_config.CHAT_OUTPUT_TOKEN_TIERS
        ):
            raise CleanroomException(
                503,
                "CHAT_GENERATION_SETTINGS_UNAVAILABLE",
                "剧集生成输出预算配置快照格式无效",
            )
        return state

    @staticmethod
    def _check_files() -> None:
        """读取与写入前拒绝目标/临时文件链接，避免通用 JSON 读器跟随链接。"""
        _check_regular_state_files(
            execution_config.CHAT_GENERATION_SETTINGS_FILE_NAME,
            "CHAT_GENERATION_SETTINGS_UNAVAILABLE",
            "剧集生成输出预算配置文件不允许链接或异常类型",
        )

    def read_persisted_value(self) -> int | None:
        """只读当前保存档位；未保存过返回 None。"""
        self._check_files()
        state = self._checked_state(self._state.read())
        return state["max_output_tokens"]

    def get_snapshot(self) -> dict[str, Any]:
        self._check_files()
        state = self._checked_state(self._state.read())
        return self._snapshot(state)

    @staticmethod
    def _snapshot(state: dict[str, Any]) -> dict[str, Any]:
        saved = state["max_output_tokens"]
        effective = (
            saved
            if saved is not None
            else execution_config.CHAT_OUTPUT_TOKENS_DEFAULT
        )
        return {
            "revision": state["revision"],
            "max_output_tokens": effective,
            "saved_max_output_tokens": saved,
            "allowed_max_output_tokens": list(
                execution_config.CHAT_OUTPUT_TOKEN_TIERS
            ),
            "source": "settings" if saved is not None else "default",
            "timeout_seconds": execution_config.resolve_chat_timeout_seconds(effective),
            "updated_at": state["updated_at"],
        }

    def update(self, payload: Any) -> dict[str, Any]:
        """CAS 保存输出预算档位；仅接受 8192 / 16384 / 32768。"""
        if not isinstance(payload, dict):
            raise CleanroomException(
                400,
                "INVALID_CHAT_OUTPUT_BUDGET",
                "剧集生成输出预算请求体必须为对象",
            )
        if set(payload) - {"max_output_tokens", "expected_version"}:
            raise CleanroomException(
                400,
                "INVALID_CHAT_OUTPUT_BUDGET",
                "剧集生成输出预算请求包含不支持的字段",
            )
        expected_version = payload.get("expected_version")
        if (
            isinstance(expected_version, bool)
            or not isinstance(expected_version, int)
            or expected_version < 1
        ):
            raise CleanroomException(
                400,
                "EXPECTED_VERSION_REQUIRED",
                "更新剧集生成输出预算必须携带正整数期望版本",
            )
        value = payload.get("max_output_tokens")
        try:
            value = execution_config.normalize_chat_output_tokens(value)
        except ValueError:
            raise CleanroomException(
                400,
                "INVALID_CHAT_OUTPUT_BUDGET",
                "剧集生成输出预算必须为 8192、16384 或 32768 之一",
            ) from None

        def commit(state: dict[str, Any]) -> dict[str, Any]:
            current = self._checked_state(state)
            current_revision = current["revision"]
            if expected_version != current_revision:
                raise _conflict(
                    "VERSION_CONFLICT",
                    expected_version,
                    current_revision,
                    "剧集生成输出预算配置已被修改，请重新读取后重试",
                )
            state.clear()
            state.update(
                {
                    "schema_version": 1,
                    "revision": current_revision + 1,
                    "max_output_tokens": value,
                    "updated_at": storage.now_iso(),
                }
            )
            return self._snapshot(dict(state))

        try:
            self._check_files()
            return self._state.mutate(commit)
        except OSError:
            raise CleanroomException(
                503,
                "CHAT_GENERATION_SETTINGS_UNAVAILABLE",
                "剧集生成输出预算配置未能落盘，原配置保持不变",
            ) from None


default_chat_generation_settings_service = ChatGenerationSettingsService()


def read_persisted_chat_generation_tokens() -> int | None:
    """供运行时热读取；配置损坏时抛 503，由调用方 fail-closed，不静默放宽。"""
    facade = sys.modules.get("gw.settings.service")
    svc = getattr(
        facade,
        "default_chat_generation_settings_service",
        default_chat_generation_settings_service,
    )
    return svc.read_persisted_value()
