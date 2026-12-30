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

"""通用 HTTP API 图片生成服务端代理领域服务（Zero-Credentials）。"""

from __future__ import annotations

import base64
import binascii
import uuid
from typing import Any

from gw.core.errors import CleanroomException

IMAGE_GEN_UPSTREAM_TIMEOUT_SECONDS = 60.0
SUPPORTED_HTTP_IMAGE_PROTOCOLS = frozenset({"openai", "apimart", "grok"})
SUPPORTED_HTTP_IMAGE_REQUEST_MODES = frozenset(
    {"", "openai", "openai-json", "newapi-sync-image"}
)
ASPECT_RATIO_TO_SIZE = {
    "1:1": "1024x1024",
    "16:9": "1344x768",
    "9:16": "768x1344",
    "4:3": "1152x896",
    "3:4": "896x1152",
    "3:2": "1248x832",
    "2:3": "832x1248",
}


def resolve_image_size(size: str | None, aspect_ratio: str | None) -> str:
    if size:
        return size
    ratio = str(aspect_ratio or "").strip()
    return ASPECT_RATIO_TO_SIZE.get(ratio, "1024x1024")


def validate_custom_image_endpoint(raw_endpoint: str) -> str:
    endpoint = str(raw_endpoint or "").strip()
    if not endpoint:
        return "/v1/images/generations"
    if (
        not endpoint.startswith("/")
        or ".." in endpoint
        or any(ch in endpoint for ch in ("?", "#", "\\"))
        or any(ord(ch) <= 32 for ch in endpoint)
    ):
        raise CleanroomException(
            503, "IMAGE_PROVIDER_MISCONFIGURED", "图片生成端点配置不合法"
        )
    return endpoint


def extract_upstream_image_bytes(
    body: Any, *, timeout: float
) -> tuple[bytes, str, str]:
    from gw.media import repository as media_repo

    entry: dict[str, Any] | None = None
    if isinstance(body, dict):
        data_field = body.get("data")
        if isinstance(data_field, list) and data_field and isinstance(data_field[0], dict):
            entry = data_field[0]
        elif "b64_json" in body or "url" in body:
            entry = body
    if not entry:
        raise CleanroomException(
            502, "UPSTREAM_INVALID_IMAGE", "上游生图响应缺少图像数据"
        )

    raw_b64 = entry.get("b64_json")
    raw_url = entry.get("url")
    if isinstance(raw_b64, str) and raw_b64.strip():
        encoded = raw_b64.strip()
        if encoded.startswith("data:") and "," in encoded:
            encoded = encoded.split(",", 1)[1].strip()
        if len(encoded) > (media_repo.MAX_REMOTE_BYTES * 4 // 3) + 64:
            raise CleanroomException(
                413, "PAYLOAD_TOO_LARGE", "上游返回图片超过16MB上限"
            )
        try:
            image_bytes = base64.b64decode(encoded, validate=True)
        except (binascii.Error, ValueError):
            raise CleanroomException(
                502, "UPSTREAM_INVALID_IMAGE", "上游返回了非法的 Base64 图像数据"
            ) from None
        if len(image_bytes) > media_repo.MAX_REMOTE_BYTES:
            raise CleanroomException(
                413, "PAYLOAD_TOO_LARGE", "上游返回图片超过16MB上限"
            )
    elif isinstance(raw_url, str) and raw_url.strip():
        image_bytes, _ = media_repo.download_remote_image_bytes(
            raw_url.strip(), timeout=timeout
        )
    else:
        raise CleanroomException(
            502, "UPSTREAM_INVALID_IMAGE", "上游生图响应未包含 b64_json 或 url"
        )

    detected = media_repo.detect_image_format(image_bytes)
    if detected is None:
        raise CleanroomException(
            502, "UPSTREAM_INVALID_IMAGE", "上游返回内容不是有效的图片格式"
        )
    ext, content_type = detected
    return image_bytes, ext, content_type


def _resolve_image_provider(payload: Any) -> tuple[Any, str]:
    from gw.settings import execution_config
    from gw.settings.service import ProviderService

    try:
        provider = execution_config.resolve_provider(
            payload.provider_id, capability="image"
        )
    except execution_config.RuntimeConfigError:
        raise CleanroomException(
            503, "IMAGE_PROVIDER_MISCONFIGURED", "生图 Provider 配置无效"
        ) from None

    if not provider:
        try:
            snapshot = ProviderService().get_snapshot()
            matched = next(
                (
                    item
                    for item in snapshot.providers
                    if item.get("provider_id") == payload.provider_id
                    and item.get("enabled")
                ),
                None,
            )
        except CleanroomException:
            matched = None
        if matched is not None:
            matched_proto = str(matched.get("protocol") or "").strip().lower()
            if matched_proto and matched_proto not in SUPPORTED_HTTP_IMAGE_PROTOCOLS:
                raise CleanroomException(
                    422,
                    "IMAGE_PROTOCOL_UNSUPPORTED",
                    "当前图片模型协议暂未接入通用 HTTP 服务端生图代理",
                )
        raise CleanroomException(
            503, "IMAGE_PROVIDER_NOT_CONFIGURED", "未启用对应的生图平台配置"
        )

    if provider.protocol not in SUPPORTED_HTTP_IMAGE_PROTOCOLS:
        raise CleanroomException(
            422,
            "IMAGE_PROTOCOL_UNSUPPORTED",
            "当前图片模型协议暂未接入通用 HTTP 服务端生图代理",
        )
    image_mode = str(
        getattr(provider, "image_request_mode", "openai") or "openai"
    ).strip().lower()
    if image_mode not in SUPPORTED_HTTP_IMAGE_REQUEST_MODES:
        raise CleanroomException(
            422,
            "IMAGE_PROTOCOL_UNSUPPORTED",
            "当前图片请求模式暂未接入服务端生图",
        )
    if payload.model not in provider.models:
        raise CleanroomException(
            422, "IMAGE_MODEL_UNSUPPORTED", "所选生图模型未在平台配置中启用"
        )

    api_key = execution_config.provider_api_key(provider)
    if not api_key:
        raise CleanroomException(
            503, "IMAGE_PROVIDER_NOT_CONFIGURED", "所选生图平台未配置可用凭据"
        )
    return provider, api_key


def _request_upstream_image(
    target_url: str,
    headers: dict[str, str],
    request_body: dict[str, Any],
    timeout_sec: float,
) -> Any:
    try:
        import httpx
    except Exception:
        raise CleanroomException(
            503, "HTTPX_NOT_AVAILABLE", "未安装 httpx，无法发起上游生图请求"
        ) from None

    try:
        with httpx.Client(
            timeout=httpx.Timeout(timeout_sec, connect=min(10.0, timeout_sec)),
            follow_redirects=False,
            trust_env=False,
        ) as client:
            upstream_resp = client.post(target_url, json=request_body, headers=headers)
    except httpx.TimeoutException:
        raise CleanroomException(
            504, "UPSTREAM_TIMEOUT", "上游图片生成请求超时，请稍后重试"
        ) from None
    except httpx.RequestError:
        raise CleanroomException(
            502, "UPSTREAM_CONNECTION_FAILED", "连接上游图片生成服务失败"
        ) from None

    if upstream_resp.status_code in (401, 403):
        raise CleanroomException(
            502, "UPSTREAM_AUTH_FAILED", "上游图片生成服务鉴权失败，请检查平台凭据配置"
        )
    if upstream_resp.status_code == 429:
        raise CleanroomException(
            502, "UPSTREAM_RATE_LIMITED", "上游图片生成服务触发限流，请稍后重试"
        )
    if 300 <= upstream_resp.status_code < 400:
        raise CleanroomException(
            502, "UPSTREAM_INVALID_IMAGE", "上游图片生成接口返回未授权重定向"
        )
    if not 200 <= upstream_resp.status_code < 300:
        raise CleanroomException(
            502,
            "UPSTREAM_IMAGE_GENERATION_FAILED",
            f"上游图片生成失败（HTTP {upstream_resp.status_code}）",
        )
    try:
        return upstream_resp.json()
    except Exception:
        raise CleanroomException(
            502, "UPSTREAM_INVALID_IMAGE", "上游图片生成响应不是有效 JSON"
        ) from None


def generate_and_persist_image(
    payload: Any, *, timeout_sec: float = IMAGE_GEN_UPSTREAM_TIMEOUT_SECONDS
) -> dict[str, Any]:
    """解密托管凭据、代发上游生图请求，并按项目分桶原子落盘登记资产。"""
    from gw.media import repository as media_repo
    from gw.settings import execution_config
    from gw.settings.probes import guard_provider_url

    provider, api_key = _resolve_image_provider(payload)
    base_url = guard_provider_url(provider.base_url, allow_lan=True)
    endpoint_path = validate_custom_image_endpoint(
        getattr(provider, "image_generation_endpoint", "")
    )
    target_url = execution_config.api_endpoint_url(base_url, endpoint_path)
    resolved_size = resolve_image_size(payload.size, payload.aspect_ratio)
    request_body = {
        "model": payload.model,
        "prompt": payload.prompt,
        "n": 1,
        "size": resolved_size,
    }
    headers = {
        "Authorization": f"Bearer {api_key}",
        "Content-Type": "application/json",
        "Accept": "application/json",
        "User-Agent": "Gods-Workbench/cleanroom",
    }
    upstream_body = _request_upstream_image(
        target_url, headers, request_body, timeout_sec
    )
    image_bytes, ext, content_type = extract_upstream_image_bytes(
        upstream_body, timeout=timeout_sec
    )
    persisted = media_repo.persist_project_media_output(
        payload.project_id,
        payload.bucket,
        data=image_bytes,
        prefix="ai-img",
        ext=ext,
        filename_hint=f"gen_{uuid.uuid4().hex[:12]}{ext}",
        kind="image",
        name=(payload.name or "").strip() or None,
        episode_code=(payload.episode_code or "").strip() or None,
        metadata={
            "source": "ai_image_proxy",
            "provider_id": provider.provider_id,
            "protocol": provider.protocol,
            "model": payload.model,
            "content_type": content_type,
        },
    )
    asset_id = persisted["asset_id"]
    return {
        "asset_id": asset_id,
        "preview_url": f"/api/asset-registry/assets/{asset_id}/media",
        "output": persisted["output"],
        "project_id": payload.project_id,
        "bucket": persisted["bucket"],
        "bytes": persisted["bytes"],
        "content_type": content_type,
        "sha256": persisted["sha256"],
        "provider_id": provider.provider_id,
        "model": payload.model,
        "storage_domain": persisted["storage_domain"],
        "data_status": "ok",
        "data_gaps": [],
    }
