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

"""模型平台（Provider）凭据安全存储服务与设置层共享 CAS / 校验工具。"""

from __future__ import annotations

import copy
import stat
from typing import Any

from pydantic import ValidationError

from gw.core import storage
from gw.core.errors import CleanroomException
from gw.settings import credentials
from gw.settings.models import (
    DATA_STATUS_NOT_CONFIGURED,
    DATA_STATUS_OK,
    GAP_PROVIDER_REGISTRY_SOURCE,
    PROVIDER_PROBE_NOT_INTEGRATED,
    ProviderEntryRequest,
    ProviderSnapshot,
)

#: 凭据类字段名（小写比对）；命中即剥离，绝不落库或回显。
_CREDENTIAL_KEY_MARKERS = (
    "api_key",
    "apikey",
    "access_key",
    "secret",
    "token",
    "password",
    "credential",
    "wallet",
    "private_key",
)

#: provider 条目中允许对外回显的字段白名单形状之外，其余原样保留但先剥离凭据字段。
_CREDENTIAL_EXACT_KEYS = frozenset({"key", "keys", "auth", "authorization"})


def _is_credential_key(key: str) -> bool:
    """判断字段名是否为凭据类字段（小写、去除分隔符后比对）。"""
    normalized = str(key or "").strip().casefold().replace("-", "_").replace(" ", "_")
    if not normalized:
        return False
    if normalized in _CREDENTIAL_EXACT_KEYS:
        return True
    return any(marker in normalized for marker in _CREDENTIAL_KEY_MARKERS)


def strip_credential_fields(value: Any) -> Any:
    """递归剥离凭据类字段；返回新对象，绝不修改入参。

    零凭据口径：任何形如 ``api_key`` / ``access_key`` / ``token`` / ``secret`` /
    ``password`` 的字段都不落库、不进入响应。
    """
    if isinstance(value, dict):
        return {
            key: strip_credential_fields(item)
            for key, item in value.items()
            if not _is_credential_key(key)
        }
    if isinstance(value, list):
        return [strip_credential_fields(item) for item in value]
    return copy.deepcopy(value)


def _require_positive_version(expected_version: int | None, label: str) -> None:
    """写请求必须提供正整数 expected_version；缺失与非法值分别返回 400。"""
    if expected_version is None:
        raise CleanroomException(
            status_code=400,
            code="EXPECTED_VERSION_REQUIRED",
            message=f"{label}写入必须携带 expected_version",
        )
    if (
        not isinstance(expected_version, int)
        or isinstance(expected_version, bool)
        or expected_version < 1
    ):
        raise CleanroomException(
            status_code=400,
            code="INVALID_REQUEST",
            message=f"{label} expected_version 必须为正整数",
        )


def _resolve_expected_version(payload: Any) -> int | None:
    """读取写请求的 CAS 期望版本。"""
    return getattr(payload, "expected_version", None)


def _conflict(
    code: str,
    expected_version: int,
    current_version: int,
    message: str,
) -> CleanroomException:
    """构造标准 409 冲突错误包（含 expected/current 版本便于调用方自愈）。"""
    return CleanroomException(
        status_code=409,
        code=code,
        message=message,
        extra={"expected_version": expected_version, "current_version": current_version},
    )


def _check_regular_state_files(file_name: str, error_code: str, message: str) -> None:
    """读取与写入前拒绝目标/临时文件链接或异常类型，避免通用 JSON 读器跟随链接。"""
    base = storage.data_root()
    for name in (file_name, f"{file_name}.tmp"):
        path = base / name
        try:
            info = path.lstat()
        except FileNotFoundError:
            continue
        if (
            not stat.S_ISREG(info.st_mode)
            or stat.S_ISLNK(info.st_mode)
            or getattr(info, "st_file_attributes", 0) & 0x400
        ):
            raise CleanroomException(503, error_code, message)


def raise_probe_not_integrated(endpoint: str) -> None:
    """探测端点统一 fail-closed：无真实出网能力时如实返回未接入错误包。"""
    raise CleanroomException(
        status_code=503,
        code=PROVIDER_PROBE_NOT_INTEGRATED,
        message=(
            f"{endpoint} 在本阶段无真实外网探测能力，已按洁净室口径拒绝执行；"
            "未返回任何模型列表 / 连通性结论 / 延迟数字。"
        ),
        extra={"endpoint": endpoint, "unavailable": True},
    )


class ProviderService:
    """平台与密文单快照原子落盘；各实例共享命名空间CAS锁。"""

    _secrets = {
        "api_key": ("clear_key", "has_key"),
        "wallet_api_key": ("clear_wallet_key", "has_wallet_key"),
        "volcengine_access_key_id": (
            "clear_volcengine_access_key_id",
            "has_volcengine_access_key",
        ),
        "volcengine_secret_access_key": (
            "clear_volcengine_secret_access_key",
            "has_volcengine_secret_key",
        ),
        "liblib_access_key": ("clear_liblib_access_key", "has_liblib_access_key"),
        "liblib_secret_key": ("clear_liblib_secret_key", "has_liblib_secret_key"),
    }

    def __init__(self) -> None:
        self._state = storage.JsonState("providers", self._empty_state)

    @staticmethod
    def _empty_state() -> dict[str, Any]:
        # 通用 JSON 读器对损坏文件返回默认值；配置集合必须拒绝该降级，避免下一次保存清空。
        if (storage.data_root() / "providers.json").exists():
            raise CleanroomException(
                503, "PROVIDER_STORAGE_UNAVAILABLE", "平台配置文件无法读取，未覆盖已有配置"
            )
        return {"schema_version": 1, "revision": 1, "providers": [], "credentials": {}}

    def _checked_state(self, state: Any) -> dict[str, Any]:
        if (
            not isinstance(state, dict)
            or state.get("schema_version") != 1
            or set(state) != {"schema_version", "revision", "providers", "credentials"}
            or type(state.get("revision")) is not int
            or state["revision"] < 1
            or not isinstance(state.get("providers"), list)
            or not isinstance(state.get("credentials"), dict)
        ):
            raise CleanroomException(503, "PROVIDER_STORAGE_UNAVAILABLE", "平台配置快照格式无效")
        try:
            seen: set[str] = set()
            for item in state["providers"]:
                model = ProviderEntryRequest.model_validate(item)
                provider_id = model.provider_id or model.id
                if provider_id in seen or any(key in item for key in self._secrets):
                    raise ValueError()
                seen.add(provider_id)
            if set(state["credentials"]) - seen:
                raise ValueError()
            for fields in state["credentials"].values():
                if not isinstance(fields, dict) or set(fields) - set(self._secrets):
                    raise ValueError()
                if any(not isinstance(value, str) or not value for value in fields.values()):
                    raise ValueError()
        except (ValidationError, ValueError, TypeError):
            raise CleanroomException(
                503, "PROVIDER_STORAGE_UNAVAILABLE", "平台配置快照格式无效"
            ) from None
        return state

    @staticmethod
    def _check_files() -> None:
        """读取与写入前拒绝目标/临时文件链接，避免通用 JSON 读器跟随链接。"""
        _check_regular_state_files(
            "providers.json",
            "PROVIDER_STORAGE_UNAVAILABLE",
            "平台配置文件不允许链接或异常类型",
        )

    def get_snapshot(self) -> ProviderSnapshot:
        self._check_files()
        return self._snapshot(self._checked_state(self._state.read()))

    def _snapshot(self, state: dict[str, Any]) -> ProviderSnapshot:
        public = copy.deepcopy(state["providers"])
        for item in public:
            provider_id = item["provider_id"]
            item["source"] = "settings"
            if not item.get("cli_profile_id"):
                item["cli_profile_id"] = "default"
            for field, (_, flag) in self._secrets.items():
                encrypted = state["credentials"].get(provider_id, {}).get(field)
                item[flag] = bool(encrypted and credentials.reveal(provider_id, field, encrypted))
        configured = bool(public)
        return ProviderSnapshot(
            providers=public,
            revision=state["revision"],
            configured=configured,
            data_status=DATA_STATUS_OK if configured else DATA_STATUS_NOT_CONFIGURED,
            data_gaps=[] if configured else [GAP_PROVIDER_REGISTRY_SOURCE],
        )

    @staticmethod
    def _validate_raw_providers(raw_providers: Any) -> list[ProviderEntryRequest]:
        if not isinstance(raw_providers, list) or len(raw_providers) > 128:
            raise CleanroomException(
                status_code=400, code="INVALID_REQUEST", message="provider 请求体必须为数组"
            )
        normalized: list[ProviderEntryRequest] = []
        seen: set[str] = set()
        for index, item in enumerate(raw_providers):
            if not isinstance(item, dict):
                raise CleanroomException(
                    status_code=400,
                    code="INVALID_REQUEST",
                    message=f"provider 第 {index + 1} 项必须为对象",
                )
            try:
                model = ProviderEntryRequest.model_validate(item)
            except ValidationError:
                # Pydantic 异常包含 input；不可把原文或字段值写入响应与日志。
                raise CleanroomException(
                    400, "INVALID_REQUEST", f"平台第{index + 1}项字段或更新意图不合法"
                ) from None
            provider_id = model.provider_id or model.id
            if provider_id in seen:
                raise CleanroomException(
                    status_code=400,
                    code="INVALID_REQUEST",
                    message=f"provider_id 重复：{provider_id}",
                )
            seen.add(provider_id)
            normalized.append(model)
        return normalized

    def replace(self, raw_providers: Any, expected_version: int | None) -> ProviderSnapshot:
        """整体验证后持锁提交；空密钥保持、clear显式删除、非空密钥替换。"""
        _require_positive_version(expected_version, "provider 集合")
        if expected_version is None:
            raise CleanroomException(
                400, "EXPECTED_VERSION_REQUIRED", "保存平台配置必须携带expected_version"
            )
        normalized = self._validate_raw_providers(raw_providers)

        def commit(state: dict[str, Any]) -> ProviderSnapshot:
            self._checked_state(state)
            if expected_version != state["revision"]:
                raise _conflict(
                    "VERSION_CONFLICT",
                    expected_version,
                    state["revision"],
                    "平台集合已被修改，请保留编辑内容并重新读取后重试",
                )
            public, encrypted = [], {}
            excluded = set(self._secrets) | {value[0] for value in self._secrets.values()}
            for model in normalized:
                provider_id = model.provider_id or model.id
                fields = copy.deepcopy(state["credentials"].get(provider_id, {}))
                for field, (clear, _) in self._secrets.items():
                    if getattr(model, clear):
                        fields.pop(field, None)
                    elif (getattr(model, field) or "").strip():
                        fields[field] = credentials.protect(
                            provider_id, field, getattr(model, field).strip()
                        )
                item = model.model_dump(exclude=excluded)
                item["id"] = item["provider_id"] = provider_id
                public.append(item)
                if fields:
                    encrypted[provider_id] = fields
            state.update(providers=public, credentials=encrypted, revision=state["revision"] + 1)
            return self._snapshot(state)

        try:
            self._check_files()
            return self._state.mutate(commit)
        except OSError:
            raise CleanroomException(
                503, "PROVIDER_STORAGE_UNAVAILABLE", "平台配置未能落盘，原配置保持不变"
            ) from None

    def credential(
        self, provider_id: str, field: str = "api_key", *, expected_version: int | None = None
    ) -> str:
        """仅供执行服务按稳定ID读取；HTTP响应不得调用后回显原文。"""
        if field not in self._secrets:
            raise ValueError("凭据字段不受支持")
        self._check_files()
        state = self._checked_state(self._state.read())
        if expected_version is not None and state["revision"] != expected_version:
            raise _conflict(
                "VERSION_CONFLICT",
                expected_version,
                state["revision"],
                "平台配置已变化，未使用新密钥执行旧请求，请重新开始操作",
            )
        encrypted = state["credentials"].get(provider_id, {}).get(field)
        return credentials.reveal(provider_id, field, encrypted) if encrypted else ""


default_provider_service = ProviderService()
