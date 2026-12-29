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

"""配置驱动的 Chat Completions 调用与端到端输出吞吐计量。"""

from __future__ import annotations

import base64
import binascii
import contextlib
import json
import math
import os
import re
import threading
import time
from collections import deque
from collections.abc import Iterator
from typing import Any

from gw.core.errors import CleanroomException
from gw.settings import execution_config

TIMEOUT_SECONDS = 30.0
MAX_OUTPUT_TOKENS = 512
MIN_REQUESTED_OUTPUT_TOKENS = 64
MAX_REQUESTED_OUTPUT_TOKENS = 32768
FOREGROUND_POOL = "foreground"
BACKGROUND_POOL = "background"
MAX_CONCURRENT_FOREGROUND = 4
MAX_CONCURRENT_BACKGROUND = 2
# 兼容既有测试/调用方对 MAX_CONCURRENT_REQUESTS 与 _CHAT_SLOTS 的引用：指向默认前台池。
MAX_CONCURRENT_REQUESTS = MAX_CONCURRENT_FOREGROUND
FOREGROUND_POOL_LIMIT_ENV = "GW_CHAT_MAX_CONCURRENT_FOREGROUND"
BACKGROUND_POOL_LIMIT_ENV = "GW_CHAT_MAX_CONCURRENT_BACKGROUND"
_POOL_LIMIT_ENVS = {
    FOREGROUND_POOL: FOREGROUND_POOL_LIMIT_ENV,
    BACKGROUND_POOL: BACKGROUND_POOL_LIMIT_ENV,
}
_POOL_DEFAULT_LIMITS = {
    FOREGROUND_POOL: MAX_CONCURRENT_FOREGROUND,
    BACKGROUND_POOL: MAX_CONCURRENT_BACKGROUND,
}
# 安全上下界：防止误配 0 导致全站不可用，或过大上限打爆本机/上游连接。
_POOL_LIMIT_BOUNDS = {
    FOREGROUND_POOL: (1, 32),
    BACKGROUND_POOL: (1, 16),
}
_USAGE_SOURCE = "chat_completions.usage.completion_tokens"


class _ChatPoolSemaphore(threading.BoundedSemaphore):
    """独立命名信号量：记录真实占用数与最早占用时间，支持旧式直接 acquire/release。"""

    def __init__(self, pool: str, limit: int) -> None:
        super().__init__(limit)
        self.pool = pool
        self.limit = limit
        # BoundedSemaphore._cond 是非重入 Lock，元数据必须用独立锁，禁止跨 super() 调用持锁。
        self._meta_lock = threading.Lock()
        self._started_at: deque[float] = deque()

    def acquire(self, blocking: bool = True, timeout: float | None = None) -> bool:
        acquired = super().acquire(blocking, timeout)
        if acquired:
            with self._meta_lock:
                self._started_at.append(_POOL_CLOCK())
        return acquired

    def release(self) -> None:
        with self._meta_lock:
            if self._started_at:
                self._started_at.popleft()
        super().release()

    def is_idle(self) -> bool:
        return self._value == self.limit

    def summary(self) -> dict[str, Any]:
        """返回受控占用摘要，不泄露请求体、Provider 或任何敏感内容。"""
        active_count = max(0, int(self.limit) - int(self._value))
        with self._meta_lock:
            oldest_age = (
                max(0.0, _POOL_CLOCK() - self._started_at[0])
                if self._started_at
                else 0.0
            )
            return {
                "pool": self.pool,
                "limit": int(self.limit),
                "active_count": active_count,
                "oldest_age_seconds": round(oldest_age, 3),
            }


# 池槽位计时不占用 chat.time 指标时钟（既有测试会以仅含 monotonic 的假时钟替换 chat.time）。
_POOL_CLOCK = time.monotonic
_POOLS_LOCK = threading.Lock()
_POOLS: dict[str, _ChatPoolSemaphore] = {
    FOREGROUND_POOL: _ChatPoolSemaphore(
        FOREGROUND_POOL, MAX_CONCURRENT_FOREGROUND
    ),
    BACKGROUND_POOL: _ChatPoolSemaphore(
        BACKGROUND_POOL, MAX_CONCURRENT_BACKGROUND
    ),
}
# _CHAT_SLOTS 保留为前台池信号量别名（默认上限 4），兼容既有调用方与测试。
_CHAT_SLOTS = _POOLS[FOREGROUND_POOL]
_INLINE_IMAGE_MAX_BYTES = 1_500_000
_INLINE_JPEG_RE = re.compile(r"^data:image/jpeg;base64,([A-Za-z0-9+/]+={0,2})$")
_STREAM_THINKING_HEARTBEAT_SECONDS = 1.0
_STREAM_ERROR_MESSAGE = (
    "连接对话上游失败或超时，未返回任何回复；不会自动重试付费请求"
)


def _metric(
    *,
    provider_id: str | None,
    model: str | None,
    output_tokens: int | None = None,
    elapsed_seconds: float | None = None,
    tokens_per_second: float | None = None,
    unavailable_reason: str | None = None,
) -> dict[str, Any]:
    """仅构造受控字段，不携带上游 raw 或凭据。"""
    return {
        "kind": "end_to_end_output_tokens_per_second",
        "provider_id": provider_id,
        "model": model,
        "output_tokens": output_tokens,
        "elapsed_seconds": elapsed_seconds,
        "tokens_per_second": tokens_per_second,
        "usage_source": _USAGE_SOURCE,
        "unavailable_reason": unavailable_reason,
    }


def _pool_limit(pool: str) -> int:
    """按环境变量冷读池上限并钳制在安全上下界内；非法值回落默认。"""
    minimum, maximum = _POOL_LIMIT_BOUNDS[pool]
    default = _POOL_DEFAULT_LIMITS[pool]
    raw = os.environ.get(_POOL_LIMIT_ENVS[pool])
    if raw is None or not raw.strip():
        return default
    try:
        value = int(raw.strip(), 10)
    except ValueError:
        return default
    return min(maximum, max(minimum, value))


def _normalize_pool(pool: str, endpoint: str) -> str:
    if pool not in (FOREGROUND_POOL, BACKGROUND_POOL):
        _fail(
            400,
            "INVALID_REQUEST",
            "pool 必须为 foreground 或 background",
            endpoint,
            reason="invalid_pool",
        )
    return pool


def _pool_semaphore(pool: str) -> _ChatPoolSemaphore:
    """读取池信号量；仅当池空闲时按最新环境变量上限重建，避免并发中换锁丢许可。"""
    global _CHAT_SLOTS
    desired_limit = _pool_limit(pool)
    with _POOLS_LOCK:
        slots = _POOLS.get(pool)
        if slots is None or (slots.limit != desired_limit and slots.is_idle()):
            slots = _ChatPoolSemaphore(pool, desired_limit)
            _POOLS[pool] = slots
            if pool == FOREGROUND_POOL:
                _CHAT_SLOTS = slots
        return slots


def _acquire_pool_slot(pool: str) -> _ChatPoolSemaphore | None:
    """在池锁内完成上限同步与非阻塞获取，避免换锁与并发获取之间的竞态。"""
    global _CHAT_SLOTS
    desired_limit = _pool_limit(pool)
    with _POOLS_LOCK:
        slots = _POOLS.get(pool)
        if slots is None or (slots.limit != desired_limit and slots.is_idle()):
            slots = _ChatPoolSemaphore(pool, desired_limit)
            _POOLS[pool] = slots
            if pool == FOREGROUND_POOL:
                _CHAT_SLOTS = slots
        return slots if slots.acquire(blocking=False) else None


def _pool_summary(pool: str) -> dict[str, Any]:
    return _pool_semaphore(pool).summary()


def _fail(
    status_code: int,
    code: str,
    message: str,
    endpoint: str,
    *,
    reason: str,
    provider_id: str | None = None,
    model: str | None = None,
    extra_detail: dict[str, Any] | None = None,
) -> None:
    """发出不含上游内容的标准错误，并为吞吐空值给出明确原因。"""
    metric = _metric(
        provider_id=provider_id,
        model=model,
        unavailable_reason=reason,
    )
    extra = {
        "endpoint": endpoint,
        "unavailable": status_code >= 500,
        "data_status": "not_integrated" if status_code >= 500 else "invalid_request",
        "metrics": metric,
    }
    exposed = {"endpoint", "unavailable", "data_status"}
    if extra_detail:
        # 仅接收本模块显式构造的占用摘要字段，不透传任意异常内容。
        allowed_detail = {
            key: extra_detail[key]
            for key in ("pool", "limit", "active_count", "oldest_age_seconds")
            if key in extra_detail
        }
        extra.update(allowed_detail)
        exposed.update(allowed_detail)
    raise CleanroomException(
        status_code=status_code,
        code=code,
        message=message,
        extra=extra,
        expose_extra_fields=exposed,
    )


def error_response(error: CleanroomException):
    """回送标准错误包并仅附带本模块构造的指标/池占用摘要，不暴露任意异常内容。"""
    from fastapi.responses import JSONResponse

    payload = error.to_envelope().model_dump(exclude_none=True)
    extra = error.extra if isinstance(error.extra, dict) else {}
    metrics = extra.get("metrics")
    if isinstance(metrics, dict) and set(metrics) == {
        "kind",
        "provider_id",
        "model",
        "output_tokens",
        "elapsed_seconds",
        "tokens_per_second",
        "usage_source",
        "unavailable_reason",
    }:
        payload["detail"]["metrics"] = metrics
    # ErrorDetail 模型只声明固定字段，池占用摘要在此显式并入 detail。
    for field in ("pool", "limit", "active_count", "oldest_age_seconds"):
        if field in extra:
            payload["detail"][field] = extra[field]
    return JSONResponse(status_code=error.status_code, content=payload)


def public_configuration() -> dict:
    """只返回服务端 Provider 配置摘要，不探测网络、不泄露 URL/key 环境变量名。"""
    return execution_config.public_configuration()


def resolve_agent_model(provider_id: str | None, model: str | None) -> dict[str, str]:
    """Resolve an allowlisted, credential-ready model without exposing URL or secret."""
    from gw.settings.probes import guard_provider_url

    config = _resolve_config(
        {"provider_id": provider_id, "model": model},
        "/api/agent/runs",
    )
    guard_provider_url(config["base_url"], allow_lan=True)
    return {"provider_id": config["provider_id"], "model": config["model"]}


def _resolve_config(payload: dict[str, Any], endpoint: str) -> dict[str, str]:
    raw = payload or {}
    # 客户端提供 URL/密钥不得成为执行配置来源，即使这些字段是空值也拒绝。
    forbidden = {
        "base_url",
        "api_key",
        "apikey",
        "api_keys",
        "key",
        "token",
        "authorization",
        "access_token",
        "client_secret",
        "password",
        "credential",
        "credentials",
    }
    if any(str(key).strip().casefold().replace("-", "_") in forbidden for key in raw):
        _fail(
            400,
            "INVALID_REQUEST",
            "Provider 地址与凭据必须由服务端运行配置引用，不能随请求提交",
            endpoint,
            reason="client_provider_configuration_rejected",
        )

    raw_provider_id = raw.get("provider_id")
    if raw_provider_id is not None and not isinstance(raw_provider_id, str):
        _fail(
            400,
            "INVALID_REQUEST",
            "provider_id 必须是字符串",
            endpoint,
            reason="invalid_provider_selection",
        )
    provider_id = raw_provider_id.strip() if isinstance(raw_provider_id, str) else None
    if provider_id == "":
        provider_id = None

    try:
        provider = execution_config.resolve_provider(provider_id, capability="chat")
    except execution_config.ProviderSelectionRequired:
        _fail(
            400,
            "CHAT_PROVIDER_SELECTION_REQUIRED",
            "当前有多个服务端 Chat Provider，请明确选择一个配置项",
            endpoint,
            reason="provider_selection_required",
        )
    except execution_config.RuntimeConfigError:
        _fail(
            503,
            "CHAT_NOT_INTEGRATED",
            "服务端 Provider 运行配置无效，未向外部发送消息",
            endpoint,
            reason="runtime_configuration_invalid",
        )
    if provider is None:
        if provider_id:
            _fail(
                400,
                "CHAT_PROVIDER_NOT_CONFIGURED",
                "所选 Provider 未配置 Chat Completions 运行参数",
                endpoint,
                reason="provider_not_configured",
            )
        _fail(
            503,
            "CHAT_NOT_INTEGRATED",
            "没有可用的服务端 Chat Provider 配置，未向外部发送消息",
            endpoint,
            reason="provider_not_configured",
        )

    api_key = execution_config.provider_api_key(provider)
    if not api_key:
        _fail(
            503,
            "CHAT_NOT_INTEGRATED",
            "所选 Provider 的服务端凭据引用尚未配置，未向外部发送消息",
            endpoint,
            reason="provider_credential_unavailable",
            provider_id=provider.provider_id,
            model=provider.default_model,
        )

    requested_model = raw.get("model")
    if requested_model is not None and not isinstance(requested_model, str):
        _fail(
            400,
            "INVALID_REQUEST",
            "model 必须是字符串",
            endpoint,
            reason="invalid_model_selection",
            provider_id=provider.provider_id,
            model=provider.default_model,
        )
    requested_model = (
        requested_model.strip() if isinstance(requested_model, str) else ""
    )
    if not requested_model:
        model = provider.default_model
    elif requested_model in provider.models:
        model = requested_model
    elif len(provider.models) == 1:
        # 单模型服务端配置是权威值；忽略旧前端遗留的展示模型标签，不按其路由。
        model = provider.default_model
    else:
        _fail(
            400,
            "CHAT_MODEL_NOT_CONFIGURED",
            "请求模型不属于该 Provider 的服务端允许列表",
            endpoint,
            reason="model_not_configured",
            provider_id=provider.provider_id,
            model=provider.default_model,
        )

    return {
        "provider_id": provider.provider_id,
        "base_url": provider.base_url,
        "api_key": api_key,
        "model": model,
    }


def _completion_url(base_url: str) -> str:
    return execution_config.api_endpoint_url(base_url, "/v1/chat/completions")


def _httpx(endpoint: str, config: dict[str, str]):
    try:
        import httpx  # type: ignore
    except Exception:
        _fail(
            503,
            "CHAT_NOT_INTEGRATED",
            "未安装 httpx，对话 Provider 调用能力不可用",
            endpoint,
            reason="http_client_unavailable",
            provider_id=config["provider_id"],
            model=config["model"],
        )
    return httpx


def _extract_reply(raw: Any) -> tuple[str, str | None]:
    """只提取 Chat Completions 标准 choices 内容；不透传上游原始响应。"""
    if not isinstance(raw, dict):
        return "", None
    choices = raw.get("choices")
    if not isinstance(choices, list) or not choices or not isinstance(choices[0], dict):
        return "", None
    message = choices[0].get("message")
    if not isinstance(message, dict):
        return "", None
    content = message.get("content")
    if isinstance(content, str):
        return content, raw.get("model") if isinstance(raw.get("model"), str) else None
    # 仅请求纯文本对话；若上游返回多段内容，只提取明确标记的文本块。
    if isinstance(content, list):
        text_parts = [
            part.get("text")
            for part in content
            if isinstance(part, dict)
            and part.get("type") == "text"
            and isinstance(part.get("text"), str)
        ]
        if text_parts:
            return "".join(text_parts), raw.get("model") if isinstance(
                raw.get("model"), str
            ) else None
    return "", raw.get("model") if isinstance(raw.get("model"), str) else None


def _extract_finish_reason(raw: Any) -> str | None:
    """仅提取标准 choices[0].finish_reason 字符串，便于调用方诊断长度截断。"""
    if not isinstance(raw, dict):
        return None
    choices = raw.get("choices")
    if not isinstance(choices, list) or not choices or not isinstance(choices[0], dict):
        return None
    reason = choices[0].get("finish_reason")
    return reason if isinstance(reason, str) else None


def _build_metrics(
    raw: Any, started_at: float, completed_at: float, provider_id: str, model: str
) -> dict:
    elapsed_raw = completed_at - started_at
    elapsed_seconds = (
        elapsed_raw
        if isinstance(elapsed_raw, (int, float))
        and math.isfinite(elapsed_raw)
        and elapsed_raw > 0
        else None
    )

    usage = raw.get("usage") if isinstance(raw, dict) else None
    if not isinstance(usage, dict) or "completion_tokens" not in usage:
        output_tokens = None
        usage_reason = "usage_missing"
    else:
        count = usage.get("completion_tokens")
        if type(count) is int and count >= 0:
            output_tokens = count
            usage_reason = None
        else:
            output_tokens = None
            usage_reason = "usage_invalid"

    if usage_reason:
        unavailable_reason = usage_reason
        tokens_per_second = None
    elif elapsed_seconds is None:
        unavailable_reason = "elapsed_invalid"
        tokens_per_second = None
    else:
        try:
            rate = output_tokens / elapsed_seconds
        except OverflowError:
            rate = math.inf
        if not math.isfinite(rate) or rate < 0:
            unavailable_reason = "rate_invalid"
            tokens_per_second = None
        else:
            unavailable_reason = None
            tokens_per_second = rate

    return _metric(
        provider_id=provider_id,
        model=model,
        output_tokens=output_tokens,
        elapsed_seconds=elapsed_seconds,
        tokens_per_second=tokens_per_second,
        unavailable_reason=unavailable_reason,
    )


def complete_messages(
    payload: dict[str, Any],
    messages: list[dict[str, Any]],
    *,
    timeout_seconds: int = int(TIMEOUT_SECONDS),
    max_output_tokens: int = MAX_OUTPUT_TOKENS,
    output_schema: dict[str, Any] | None = None,
    endpoint: str = "/api/agent/model-invocation",
    include_agent_usage: bool = False,
    pool: str = FOREGROUND_POOL,
    _allow_derived_timeout: bool = False,
) -> dict[str, Any]:
    """按服务端 Provider 配置发送完整 typed messages，供受信任的后台Agent使用。

    与旧单轮 chat 共用 provider选择、secret引用、URL guard、独立并发池限制和错误脱敏；
    调用方不能提交 URL、凭据或超出硬上限的生成限制。
    """
    from gw.settings.probes import guard_provider_url

    pool_name = _normalize_pool(pool, endpoint)

    if _allow_derived_timeout:
        # 仅单轮 Chat 路径传入：超时必须精确等于按预算档位派生的受控值。
        try:
            derived_timeout = execution_config.resolve_chat_timeout_seconds(
                max_output_tokens
            )
        except ValueError:
            derived_timeout = None
        timeout_valid = (
            type(timeout_seconds) is int and timeout_seconds == derived_timeout
        )
    else:
        timeout_valid = (
            type(timeout_seconds) is int
            and 1 <= timeout_seconds <= int(TIMEOUT_SECONDS)
        )
    if not timeout_valid:
        _fail(
            400,
            "INVALID_REQUEST",
            "timeout_seconds 超出Agent调用边界",
            endpoint,
            reason="invalid_timeout",
        )
    if (
        type(max_output_tokens) is not int
        or not 1 <= max_output_tokens <= MAX_REQUESTED_OUTPUT_TOKENS
    ):
        _fail(
            400,
            "INVALID_REQUEST",
            "max_output_tokens 超出Agent调用边界",
            endpoint,
            reason="invalid_output_limit",
        )
    if not isinstance(messages, list) or not messages or len(messages) > 64:
        _fail(
            400,
            "INVALID_REQUEST",
            "messages 数量不符合Agent调用边界",
            endpoint,
            reason="invalid_messages",
        )
    normalized_messages: list[dict[str, Any]] = []
    allowed_roles = {"system", "developer", "user", "assistant", "tool"}
    for message in messages:
        if not isinstance(message, dict) or set(message) - {"role", "content", "name"}:
            _fail(
                400,
                "INVALID_REQUEST",
                "messages 结构不符合Agent调用边界",
                endpoint,
                reason="invalid_messages",
            )
        role = message.get("role")
        content = message.get("content")
        if not isinstance(role, str) or role not in allowed_roles:
            _fail(
                400,
                "INVALID_REQUEST",
                "messages 内容不符合Agent调用边界",
                endpoint,
                reason="invalid_messages",
            )
        if isinstance(content, str):
            normalized_content: str | list[dict[str, Any]] = content
        elif (
            role == "user"
            and isinstance(content, list)
            and len(content) == 2
            and isinstance(content[0], dict)
            and set(content[0]) == {"type", "text"}
            and content[0].get("type") == "text"
            and isinstance(content[0].get("text"), str)
            and isinstance(content[1], dict)
            and set(content[1]) == {"type", "image_url"}
            and content[1].get("type") == "image_url"
            and isinstance(content[1].get("image_url"), dict)
            and set(content[1]["image_url"]) == {"url"}
            and isinstance(content[1]["image_url"].get("url"), str)
        ):
            match = _INLINE_JPEG_RE.fullmatch(content[1]["image_url"]["url"])
            if not match:
                _fail(
                    400,
                    "INVALID_REQUEST",
                    "多模态消息仅允许受限的内存 JPEG 数据",
                    endpoint,
                    reason="invalid_inline_image",
                )
            try:
                image_bytes = base64.b64decode(match.group(1), validate=True)
            except (ValueError, binascii.Error):
                _fail(
                    400,
                    "INVALID_REQUEST",
                    "多模态 JPEG 编码无效",
                    endpoint,
                    reason="invalid_inline_image",
                )
            if (
                not image_bytes
                or len(image_bytes) > _INLINE_IMAGE_MAX_BYTES
                or not image_bytes.startswith(b"\xff\xd8\xff")
            ):
                _fail(
                    400,
                    "INVALID_REQUEST",
                    "多模态 JPEG 超出大小或格式边界",
                    endpoint,
                    reason="invalid_inline_image",
                )
            normalized_content = [
                {"type": "text", "text": content[0]["text"]},
                {"type": "image_url", "image_url": {"url": content[1]["image_url"]["url"]}},
            ]
        else:
            _fail(
                400,
                "INVALID_REQUEST",
                "messages 内容不符合Agent调用边界",
                endpoint,
                reason="invalid_messages",
            )
        item = {"role": role, "content": normalized_content}
        name = message.get("name")
        if name is not None:
            if not isinstance(name, str) or len(name) > 64:
                _fail(
                    400,
                    "INVALID_REQUEST",
                    "messages name 不符合Agent调用边界",
                    endpoint,
                    reason="invalid_messages",
                )
            item["name"] = name
        normalized_messages.append(item)
    if output_schema is not None and not isinstance(output_schema, dict):
        _fail(
            400,
            "INVALID_REQUEST",
            "output_schema 必须是对象",
            endpoint,
            reason="invalid_output_schema",
        )

    config = _resolve_config(payload or {}, endpoint)
    try:
        base_url = guard_provider_url(config["base_url"], allow_lan=True)
    except CleanroomException as exc:
        metric = _metric(
            provider_id=config["provider_id"],
            model=config["model"],
            unavailable_reason="provider_url_rejected",
        )
        raise CleanroomException(
            exc.status_code,
            exc.code,
            exc.message,
            extra={"endpoint": endpoint, "metrics": metric},
            expose_extra_fields={"endpoint"},
        ) from None

    slots = _acquire_pool_slot(pool_name)
    if slots is None:
        _fail(
            503,
            "CHAT_CAPACITY_EXCEEDED",
            "对话并发已达服务端上限，请稍后由用户重新发起；未自动重试",
            endpoint,
            reason="concurrency_limit",
            provider_id=config["provider_id"],
            model=config["model"],
            extra_detail=_pool_summary(pool_name),
        )

    try:
        httpx = _httpx(endpoint, config)
        body: dict[str, Any] = {
            "model": config["model"],
            "messages": normalized_messages,
            "max_completion_tokens": max_output_tokens,
            "stream": False,
        }
        if output_schema is not None:
            body["response_format"] = {
                "type": "json_schema",
                "json_schema": {
                    "name": "agent_response",
                    "strict": True,
                    "schema": output_schema,
                },
            }
        headers = {
            "Accept": "application/json",
            "Content-Type": "application/json",
            "User-Agent": "Gods-Workbench/cleanroom",
            "Authorization": f"Bearer {config['api_key']}",
        }
        started_at = time.monotonic()
        try:
            from gw.settings.probes import is_lan_provider_url

            client_options = {
                "timeout": float(timeout_seconds),
                "follow_redirects": False,
            }
            if is_lan_provider_url(base_url):
                client_options["trust_env"] = False
            with httpx.Client(**client_options) as client:
                response = client.post(
                    _completion_url(base_url), json=body, headers=headers
                )
            # httpx 非流式 post 在此返回时已经读完响应体；立即采样单调时钟。
            completed_at = time.monotonic()
        except Exception:
            _fail(
                503,
                "CHAT_PROVIDER_FAILED",
                "连接对话上游失败或超时，未返回任何回复；不会自动重试付费请求",
                endpoint,
                reason="upstream_error",
                provider_id=config["provider_id"],
                model=config["model"],
            )

        if response.status_code >= 400:
            _fail(
                503,
                "CHAT_PROVIDER_FAILED",
                f"上游返回错误状态 {response.status_code}，未返回任何回复；不会自动重试付费请求",
                endpoint,
                reason="upstream_error",
                provider_id=config["provider_id"],
                model=config["model"],
            )
        try:
            raw = response.json()
        except Exception:
            _fail(
                503,
                "CHAT_PROVIDER_FAILED",
                "上游返回无法解析的响应，未返回任何回复；不会自动重试付费请求",
                endpoint,
                reason="provider_response_invalid",
                provider_id=config["provider_id"],
                model=config["model"],
            )

        reply, _model_echo = _extract_reply(raw)
        metrics = _build_metrics(
            raw, started_at, completed_at, config["provider_id"], config["model"]
        )
        result = {
            "reply": reply,
            "provider_id": config["provider_id"],
            "model": config["model"],
            "status_code": response.status_code,
            "finish_reason": _extract_finish_reason(raw),
            "metrics": metrics,
            "data_status": "ok",
            "data_gaps": []
            if metrics["unavailable_reason"] is None
            else [metrics["unavailable_reason"]],
        }
        if include_agent_usage:
            choices = raw.get("choices") if isinstance(raw, dict) else None
            choice = (
                choices[0]
                if isinstance(choices, list)
                and choices
                and isinstance(choices[0], dict)
                else {}
            )
            message = (
                choice.get("message") if isinstance(choice.get("message"), dict) else {}
            )
            provider_usage = raw.get("usage") if isinstance(raw, dict) else None
            if not isinstance(provider_usage, dict):
                provider_usage = {}
            prompt_tokens = provider_usage.get(
                "prompt_tokens", provider_usage.get("input_tokens")
            )
            completion_tokens = provider_usage.get(
                "completion_tokens", provider_usage.get("output_tokens")
            )
            total_tokens = provider_usage.get("total_tokens")
            token_values = (prompt_tokens, completion_tokens)
            valid_pair = all(
                type(value) is int and value >= 0 for value in token_values
            )
            if valid_pair and total_tokens is None:
                total_tokens = prompt_tokens + completion_tokens
            if valid_pair and type(total_tokens) is int and total_tokens >= 0:
                result["agent_usage"] = {
                    "input_tokens": prompt_tokens,
                    "output_tokens": completion_tokens,
                    "total_tokens": total_tokens,
                }
                result["agent_usage_unavailable_reason"] = None
            else:
                result["agent_usage"] = None
                result["agent_usage_unavailable_reason"] = (
                    "Provider did not report valid input, output, and total token counts."
                )
            raw_id = raw.get("id") if isinstance(raw, dict) else None
            result["agent_upstream_request_id"] = (
                raw_id if isinstance(raw_id, str) else None
            )
            finish_reason = (
                choice.get("finish_reason") if isinstance(choice, dict) else None
            )
            if message.get("tool_calls"):
                finish_reason = "tool_calls"
            result["agent_finish_reason"] = (
                finish_reason if isinstance(finish_reason, str) else "unknown"
            )
        return result
    finally:
        slots.release()


def _single_turn_messages(raw_payload: dict[str, Any]) -> list[dict[str, Any]]:
    """构造单轮对话 messages：可选 system_prompt + 用户消息，保持既有清洗口径。"""
    message = str(raw_payload.get("message") or "")
    messages: list[dict[str, Any]] = []
    system_prompt = raw_payload.get("system_prompt")
    if isinstance(system_prompt, str) and system_prompt.strip():
        messages.append({"role": "system", "content": system_prompt.strip()})
    messages.append({"role": "user", "content": message})
    return messages


def _resolve_single_turn_output_tokens(
    raw_payload: dict[str, Any], endpoint: str
) -> int:
    """未显式传 max_output_tokens 时保留历史 512 默认值；显式值受 64..32768 约束。"""
    max_output_tokens = MAX_OUTPUT_TOKENS
    requested_output_tokens = raw_payload.get("max_output_tokens")
    if requested_output_tokens is not None:
        if (
            type(requested_output_tokens) is not int
            or not MIN_REQUESTED_OUTPUT_TOKENS
            <= requested_output_tokens
            <= MAX_REQUESTED_OUTPUT_TOKENS
        ):
            _fail(
                400,
                "INVALID_REQUEST",
                "max_output_tokens 必须是 64-32768 的整数",
                endpoint,
                reason="invalid_output_limit",
            )
        max_output_tokens = requested_output_tokens
    return max_output_tokens


def complete(payload: dict[str, Any], *, agent: bool = False) -> dict[str, Any]:
    """调用单轮真实 Chat Completions；维持已有 `/api/chat` 兼容行为。"""
    endpoint = "/api/chat/agent" if agent else "/api/chat"
    raw_payload = payload or {}
    messages = _single_turn_messages(raw_payload)
    max_output_tokens = _resolve_single_turn_output_tokens(raw_payload, endpoint)
    result = complete_messages(
        raw_payload,
        messages,
        timeout_seconds=execution_config.resolve_chat_timeout_seconds(
            max_output_tokens
        ),
        max_output_tokens=max_output_tokens,
        endpoint=endpoint,
        pool=FOREGROUND_POOL,
        _allow_derived_timeout=True,
    )
    result["agent"] = bool(agent)
    return result


def _shutdown_stream_sockets(*resources: Any) -> None:
    """close() 前先对底层 socket 做 shutdown(SHUT_RDWR)。

    Linux 内核在线程 A 阻塞 recv() 时，线程 B 仅 close() 同一 fd 不会唤醒 recv() 也不发 FIN；
    shutdown(SHUT_RDWR) 会立即发送 FIN 并让阻塞 recv 返回 EOF（Windows 同样安全幂等）。
    仅作用于真实 socket.socket，伪上游或已关闭连接异常静默忽略，不阻断后续 close()。
    """
    import socket

    queue: list[tuple[Any, int]] = [(item, 0) for item in resources if item is not None]
    seen: set[int] = set()
    index = 0
    while index < len(queue) and index < 256:
        obj, depth = queue[index]
        index += 1
        oid = id(obj)
        if oid in seen:
            continue
        seen.add(oid)
        if isinstance(obj, socket.socket):
            try:
                obj.shutdown(socket.SHUT_RDWR)
            except OSError:
                pass
            continue
        if depth >= 10 or isinstance(obj, (str, bytes, int, float, bool, dict, list, tuple, set, type(None))):
            continue
        attrs = getattr(obj, "__dict__", None)
        if isinstance(attrs, dict):
            for value in attrs.values():
                if value is not None and not callable(value):
                    queue.append((value, depth + 1))


def _close_stream_resources(response: Any, client: Any) -> None:
    _shutdown_stream_sockets(response, client)
    for resource in (response, client):
        if resource is None:
            continue
        with contextlib.suppress(Exception):  # 流式响应清理阶段忽略关闭异常
            resource.close()


class ChatStreamHandle:
    """一次已建立的上游流式调用；events() 产出 SSE 事件，close() 幂等释放连接与并发槽。"""

    def __init__(
        self,
        *,
        client: Any,
        response: Any,
        config: dict[str, str],
        endpoint: str,
        timeout_seconds: int,
        started_at: float,
        agent: bool,
        slots: threading.BoundedSemaphore,
    ) -> None:
        self._client = client
        self._response = response
        self._config = config
        self._endpoint = endpoint
        self._timeout_seconds = timeout_seconds
        self._started_at = started_at
        self._agent = bool(agent)
        self._slots = slots
        self._closed = False
        self._close_lock = threading.Lock()

    def close(self) -> None:
        with self._close_lock:
            if self._closed:
                return
            self._closed = True
        _close_stream_resources(self._response, self._client)
        self._slots.release()

    def __enter__(self) -> ChatStreamHandle:
        return self

    def __exit__(self, *_exc: object) -> bool:
        self.close()
        return False

    @staticmethod
    def _error_event() -> dict[str, Any]:
        return {
            "type": "error",
            "detail": {"code": "CHAT_PROVIDER_FAILED", "message": _STREAM_ERROR_MESSAGE},
        }

    def _done_event(
        self, reply: str, finish_reason: str | None, metrics: dict[str, Any]
    ) -> dict[str, Any]:
        return {
            "type": "done",
            "reply": reply,
            "provider_id": self._config["provider_id"],
            "model": self._config["model"],
            "status_code": int(getattr(self._response, "status_code", 200) or 200),
            "finish_reason": finish_reason,
            "metrics": metrics,
            "data_status": "ok",
            "data_gaps": (
                [] if metrics["unavailable_reason"] is None else [metrics["unavailable_reason"]]
            ),
            "agent": self._agent,
        }

    def events(self) -> Iterator[dict[str, Any]]:
        """生成事件序列；无论正常结束、异常还是 g.close() 都会释放连接与并发槽。"""
        try:
            yield from self._iter_events()
        finally:
            self.close()

    def _iter_events(self) -> Iterator[dict[str, Any]]:
        response = self._response
        config = self._config
        headers = getattr(response, "headers", None)
        content_type = (
            str(headers.get("content-type", "")).lower()
            if headers is not None and hasattr(headers, "get")
            else ""
        )
        if "text/event-stream" not in content_type:
            # 上游忽略 stream 返回普通 JSON 时兜底解析为单个 done 事件。
            try:
                raw: Any = response.json()
            except Exception:
                yield self._error_event()
                return
            reply, _model_echo = _extract_reply(raw)
            finish_reason = _extract_finish_reason(raw)
            metrics = _build_metrics(
                raw,
                self._started_at,
                max(time.monotonic(), self._started_at + 1e-6),
                config["provider_id"],
                config["model"],
            )
            yield self._done_event(reply, finish_reason, metrics)
            return

        reply_parts: list[str] = []
        finish_reason: str | None = None
        usage: dict[str, Any] | None = None
        last_heartbeat = 0.0
        try:
            for raw_line in response.iter_lines():
                if time.monotonic() - self._started_at > self._timeout_seconds:
                    yield self._error_event()
                    return
                line = (
                    raw_line.decode("utf-8", errors="ignore")
                    if isinstance(raw_line, bytes)
                    else str(raw_line)
                ).rstrip("\r")
                if not line.startswith("data:"):
                    continue
                data = line[5:].strip()
                if not data:
                    continue
                if data == "[DONE]":
                    break
                chunk = None
                with contextlib.suppress(Exception):  # 忽略非 JSON SSE 帧，交由下方类型校验跳过
                    chunk = json.loads(data)
                if not isinstance(chunk, dict):
                    continue
                chunk_usage = chunk.get("usage")
                if isinstance(chunk_usage, dict):
                    usage = chunk_usage
                choices = chunk.get("choices")
                if (
                    not isinstance(choices, list)
                    or not choices
                    or not isinstance(choices[0], dict)
                ):
                    continue
                choice = choices[0]
                if isinstance(choice.get("finish_reason"), str):
                    finish_reason = choice["finish_reason"]
                delta = choice.get("delta")
                if not isinstance(delta, dict):
                    continue
                content = delta.get("content")
                if isinstance(content, str) and content:
                    reply_parts.append(content)
                    yield {"type": "delta", "text": content}
                    continue
                # 深度思考增量：绝不把 reasoning_content 拼进正文，仅在正文前发无文本心跳。
                has_reasoning = any(
                    isinstance(delta.get(name), str) and bool(delta.get(name))
                    for name in ("reasoning_content", "reasoning")
                )
                if has_reasoning and not reply_parts:
                    now = time.monotonic()
                    if now - last_heartbeat >= _STREAM_THINKING_HEARTBEAT_SECONDS:
                        last_heartbeat = now
                        yield {"type": "thinking"}
        except Exception:
            yield self._error_event()
            return
        completed_at = time.monotonic()
        if completed_at - self._started_at > self._timeout_seconds:
            yield self._error_event()
            return
        # 极快回复可能落在同一时钟刻度；保证 elapsed 为正，避免误报 elapsed_invalid。
        completed_at = max(completed_at, self._started_at + 1e-6)
        raw_for_metrics: dict[str, Any] = {}
        if usage is not None:
            raw_for_metrics["usage"] = usage
        metrics = _build_metrics(
            raw_for_metrics,
            self._started_at,
            completed_at,
            config["provider_id"],
            config["model"],
        )
        yield self._done_event("".join(reply_parts), finish_reason, metrics)


def open_chat_stream(
    payload: dict[str, Any], *, agent: bool = False, pool: str = FOREGROUND_POOL
) -> ChatStreamHandle:
    """建立上游流式 Chat 调用；同步阶段失败走既有 JSON 错误（不进入 200 流）。"""
    from gw.settings.probes import guard_provider_url, is_lan_provider_url

    endpoint = "/api/chat/agent" if agent else "/api/chat"
    pool_name = _normalize_pool(pool, endpoint)
    raw_payload = payload or {}
    messages = _single_turn_messages(raw_payload)
    max_output_tokens = _resolve_single_turn_output_tokens(raw_payload, endpoint)
    timeout_seconds = execution_config.resolve_chat_timeout_seconds(max_output_tokens)
    config = _resolve_config(raw_payload, endpoint)
    try:
        base_url = guard_provider_url(config["base_url"], allow_lan=True)
    except CleanroomException as exc:
        metric = _metric(
            provider_id=config["provider_id"],
            model=config["model"],
            unavailable_reason="provider_url_rejected",
        )
        raise CleanroomException(
            exc.status_code,
            exc.code,
            exc.message,
            extra={"endpoint": endpoint, "metrics": metric},
            expose_extra_fields={"endpoint"},
        ) from None

    slots = _acquire_pool_slot(pool_name)
    if slots is None:
        _fail(
            503,
            "CHAT_CAPACITY_EXCEEDED",
            "对话并发已达服务端上限，请稍后由用户重新发起；未自动重试",
            endpoint,
            reason="concurrency_limit",
            provider_id=config["provider_id"],
            model=config["model"],
            extra_detail=_pool_summary(pool_name),
        )

    client: Any = None
    response: Any = None
    try:
        httpx = _httpx(endpoint, config)
        body: dict[str, Any] = {
            "model": config["model"],
            "messages": messages,
            "max_completion_tokens": max_output_tokens,
            "stream": True,
            "stream_options": {"include_usage": True},
        }
        headers = {
            "Accept": "text/event-stream",
            "Content-Type": "application/json",
            "User-Agent": "Gods-Workbench/cleanroom",
            "Authorization": f"Bearer {config['api_key']}",
        }
        client_options: dict[str, Any] = {
            "timeout": httpx.Timeout(float(timeout_seconds), connect=10.0),
            "follow_redirects": False,
        }
        if is_lan_provider_url(base_url):
            client_options["trust_env"] = False
        client = httpx.Client(**client_options)
        started_at = time.monotonic()
        request = client.build_request(
            "POST", _completion_url(base_url), json=body, headers=headers
        )
        response = client.send(request, stream=True)
    except CleanroomException:
        _close_stream_resources(response, client)
        slots.release()
        raise
    except Exception:
        _close_stream_resources(response, client)
        slots.release()
        _fail(
            503,
            "CHAT_PROVIDER_FAILED",
            _STREAM_ERROR_MESSAGE,
            endpoint,
            reason="upstream_error",
            provider_id=config["provider_id"],
            model=config["model"],
        )

    if response.status_code >= 400:
        status_code = response.status_code
        _close_stream_resources(response, client)
        slots.release()
        _fail(
            503,
            "CHAT_PROVIDER_FAILED",
            f"上游返回错误状态 {status_code}，未返回任何回复；不会自动重试付费请求",
            endpoint,
            reason="upstream_error",
            provider_id=config["provider_id"],
            model=config["model"],
        )

    return ChatStreamHandle(
        client=client,
        response=response,
        config=config,
        endpoint=endpoint,
        timeout_seconds=timeout_seconds,
        started_at=started_at,
        agent=agent,
        slots=slots,
    )
