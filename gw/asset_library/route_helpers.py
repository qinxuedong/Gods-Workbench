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

"""素材库路由请求体与查询参数校验辅助函数（不依赖资产注册表，保持无领域环）。"""

from __future__ import annotations

from typing import Any

from fastapi import Request

from gw.core.errors import CleanroomException


async def read_json_body(request: Request) -> dict[str, Any]:
    """宽容读取 JSON 请求体；空体或非对象等价于空字典。"""
    try:
        payload = await request.json()
    except Exception:
        return {}
    return payload if isinstance(payload, dict) else {}


def required_query_param(request: Request, name: str) -> str:
    """从查询串读取必填参数；缺失或有空白一律 400 INVALID_REQUEST。"""
    value = request.query_params.get(name)
    if value is None or not value.strip():
        raise CleanroomException(400, "INVALID_REQUEST", "缺少必填参数：%s" % name)
    return value


def optional_positive_int(request: Request, name: str) -> int | None:
    """从查询串读取可选正整数参数；非法一律 400。"""
    raw = request.query_params.get(name)
    if raw is None or not raw.strip():
        return None
    try:
        value = int(raw)
    except ValueError as err:
        raise CleanroomException(
            400, "INVALID_REQUEST", "参数 %s 必须是整数" % name
        ) from err
    if value < 1:
        raise CleanroomException(400, "INVALID_REQUEST", "参数 %s 必须为正整数" % name)
    return value


def content_asset_id(request: Request, payload: dict[str, Any] | None = None) -> str:
    """从请求体或查询串提取必填 asset_id。"""
    value = (payload or {}).get("asset_id") or request.query_params.get("asset_id")
    if not isinstance(value, str) or not value.strip():
        raise CleanroomException(400, "INVALID_REQUEST", "缺少必填参数：asset_id")
    return value.strip()


def required_payload_version(payload: dict[str, Any]) -> int:
    """读取必填正整数 expected_version（请求体）。"""
    value = payload.get("expected_version")
    if type(value) is not int or value < 1:
        raise CleanroomException(
            400, "INVALID_REQUEST", "expected_version 必须为正整数"
        )
    return value


def optional_expected_versions(payload: dict[str, Any]) -> dict[str, int] | None:
    """读取可选素材库版本映射 expected_versions。"""
    value = payload.get("expected_versions")
    if value is not None and not isinstance(value, dict):
        raise CleanroomException(
            400, "INVALID_REQUEST", "expected_versions 必须是素材库版本映射"
        )
    return value


def required_query_version(request: Request) -> int:
    """读取必填正整数 expected_version（查询串）。"""
    value = optional_positive_int(request, "expected_version")
    if value is None:
        raise CleanroomException(400, "INVALID_REQUEST", "缺少必填参数：expected_version")
    return value


def extract_string_ids(payload: dict[str, Any], key: str = "asset_ids") -> list[str]:
    """从请求体提取字符串 ID 列表。"""
    value = payload.get(key) or []
    return [str(item) for item in value] if isinstance(value, list) else []
