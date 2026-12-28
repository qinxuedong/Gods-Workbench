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

"""Provider 真实探测服务（Phase 12 A4）。

真实数据源与边界：
- `fetch-models` 按声明协议读取真实模型目录，兼容版本路径与Gemini分页；
- `test-connection` 真实往返并记录**实测**延迟（毫秒），绝不伪造数字；
- `probe-async` 保留兼容地址，同步请求结束后登记可回读的终态历史记录；
- 凭据（api key / token / password 一类）**只用不存**：不进落盘快照、不进响应；
- 出网安全：公网要求HTTPS；Provider明确配置的局域网字面IP允许HTTP，域名内网/链路本地/保留网段仍拒绝；
- 失败关闭：httpx 缺失 → 503 `PROVIDER_PROBE_NOT_INTEGRATED`；网络/上游失败 → 503
  `PROVIDER_PROBE_FAILED`，不返回任何伪造模型列表、连通性结论或延迟数字。
"""

from __future__ import annotations

import ipaddress
import re
import socket
import time
from collections.abc import Sequence
from typing import Any
from urllib.parse import urlencode, urlparse

from gw.core import storage
from gw.core.errors import CleanroomException

NS_PROBES = "provider_probes"
PROBE_TIMEOUT_SECONDS = 20.0

#: 本机联调主机；局域网字面IP仅由Provider调用方显式准入。
LOOPBACK_HOSTS = frozenset({"127.0.0.1", "localhost", "::1"})
LAN_NETWORKS = tuple(
    ipaddress.ip_network(value)
    for value in ("10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16", "fc00::/7")
)


def is_lan_provider_url(url: str) -> bool:
    """仅字面局域网IP；不把域名解析结果当成用户明确选择的内网目标。"""
    try:
        host = urlparse(url).hostname or ""
        if "%" in host:
            return False
        address = ipaddress.ip_address(host)
    except ValueError:
        return False
    return any(
        address.version == network.version and address in network
        for network in LAN_NETWORKS
    )


#: 凭据类字段（小写、去分隔符后比对），只用不存。
_CREDENTIAL_MARKERS = (
    "api_keys",
    "apikeys",
    "api_key",
    "apikey",
    "access_key",
    "secret",
    "token",
    "password",
    "credential",
    "authorization",
    "auth",
    "wallet",
    "private_key",
)

#: 模型分类关键字；分类由上游返回的真实模型 ID 推导，不凭空生成条目。
_IMAGE_MARKERS = (
    "image",
    "imagen",
    "dall",
    "flux",
    "seedream",
    "nano-banana",
    "stable-diffusion",
    "sdxl",
    "midjourney",
    "wanx",
    "kolors",
)
_VIDEO_MARKERS = (
    "video",
    "veo",
    "sora",
    "kling",
    "seedance",
    "runway",
    "pika",
    "luma",
    "minimax-hailuo",
    "wan2",
)
_AUDIO_MARKERS = (
    "audio",
    "tts",
    "whisper",
    "speech",
    "transcribe",
    "transcription",
    "music",
    "suno",
    "udio",
    "eleven",
    "fish-speech",
    "cosyvoice",
    "lyria",
    "bark",
    "voice",
)
_CHAT_MARKERS = (
    "gpt",
    "chat",
    "claude",
    "gemini",
    "qwen",
    "deepseek",
    "glm",
    "llama",
    "mistral",
    "grok",
    "moonshot",
    "ernie",
)


def _is_credential_key(key: str) -> bool:
    normalized = str(key or "").strip().casefold().replace("-", "_").replace(" ", "_")
    if not normalized:
        return False
    return (
        normalized in {"key", "keys"}
        or normalized.replace("_", "").endswith(("key", "keys"))
        or any(marker in normalized for marker in _CREDENTIAL_MARKERS)
    )


def strip_credentials(value: Any) -> Any:
    """递归剥离凭据字段；返回新对象，绝不修改入参。"""
    if isinstance(value, dict):
        return {
            k: strip_credentials(v)
            for k, v in value.items()
            if not _is_credential_key(k)
        }
    if isinstance(value, list):
        return [strip_credentials(item) for item in value]
    return value


def _unavailable(code: str, endpoint: str, message: str) -> None:
    raise CleanroomException(
        status_code=503,
        code=code,
        message=message,
        extra={
            "endpoint": endpoint,
            "unavailable": True,
            "data_status": "not_integrated",
        },
        expose_extra_fields={"endpoint", "unavailable", "data_status"},
    )


def _httpx():
    try:
        import httpx  # type: ignore
    except Exception:
        _unavailable(
            "PROVIDER_PROBE_NOT_INTEGRATED",
            "/api/providers",
            "未安装 httpx，Provider 探测能力不可用",
        )
    return httpx


def _credentials(payload: dict[str, Any]) -> str | None:
    """从请求体取凭据（`api_keys` / token / authorization）；只用不存，不落盘不回显。"""
    for key in ("api_keys", "apikey", "api_key", "key", "token", "authorization"):
        value = (payload or {}).get(key)
        if isinstance(value, str) and value.strip():
            return value.strip()
        if isinstance(value, (list, tuple)):
            for item in value:
                if isinstance(item, str) and item.strip():
                    return item.strip()
    return None


def guard_provider_url(url: str, *, allow_lan: bool = False) -> str:
    """默认拒绝内网；配置与探测可明确准入局域网字面IP，资产下载保持原边界。"""
    clean = str(url or "").strip()
    if not clean:
        raise CleanroomException(400, "INVALID_REQUEST", "缺少 base_url")
    try:
        parsed = urlparse(clean)
        port = parsed.port
        if (
            parsed.username is not None
            or parsed.password is not None
            or parsed.query
            or parsed.fragment
        ):
            raise ValueError()
    except ValueError:
        raise CleanroomException(
            400, "INVALID_URL", "地址不能包含账户、查询参数、片段或无效端口"
        ) from None
    if parsed.scheme not in ("http", "https") or not parsed.hostname:
        raise CleanroomException(
            400, "INVALID_URL", "base_url 必须是 http/https 绝对地址"
        )
    host = parsed.hostname.strip().lower()
    if host in LOOPBACK_HOSTS:
        # 仅本机联调允许明文 http。
        return clean
    if allow_lan and is_lan_provider_url(clean):
        return clean
    port = port or (443 if parsed.scheme == "https" else 80)
    try:
        infos = socket.getaddrinfo(host, port)
    except socket.gaierror as e:
        raise CleanroomException(400, "INVALID_URL", "base_url 主机名无法解析") from e
    for info in infos:
        try:
            ip = ipaddress.ip_address(info[4][0])
        except ValueError as e:
            raise CleanroomException(400, "INVALID_URL", "解析出的地址不合法") from e
        if (
            ip.is_private
            or ip.is_loopback
            or ip.is_link_local
            or ip.is_reserved
            or ip.is_multicast
        ):
            raise CleanroomException(
                403, "SSRF_BLOCKED", "该地址属于受限网段，已拒绝请求"
            )
    if parsed.scheme == "http":
        raise CleanroomException(
            403, "URL_NOT_ALLOWED", "公网 Provider 地址必须使用 https"
        )
    return clean


def _models_url(base_url: str, protocol: str = "openai") -> str:
    """根地址补版本段；已含版本段的地址只补models。"""
    base = base_url.rstrip("/")
    if base.endswith("/models"):
        return base
    path = urlparse(base).path.rstrip("/")
    versions = ("/v1beta", "/v1alpha", "/v1") if protocol == "gemini" else ("/v1",)
    if not any(path.endswith(version) for version in versions):
        base += "/v1beta" if protocol == "gemini" else "/v1"
    return base + "/models"


def _headers(token: str | None, protocol: str = "openai") -> dict[str, str]:
    headers = {"Accept": "application/json", "User-Agent": "Gods-Workbench/cleanroom"}
    if token:
        if protocol == "gemini":
            headers["x-goog-api-key"] = token
        else:
            headers["Authorization"] = "Bearer %s" % token
    return headers


def _classify(model_id: str) -> str:
    text = str(model_id or "").lower()
    if any(marker in text for marker in _VIDEO_MARKERS):
        return "video"
    if any(marker in text for marker in _IMAGE_MARKERS):
        return "image"
    if any(marker in text for marker in _AUDIO_MARKERS):
        return "audio"
    if any(marker in text for marker in _CHAT_MARKERS):
        return "chat"
    return "other"


_VERSION_TOKEN_RE = re.compile(r"(?<![a-z0-9])(?:v)?(\d{1,2})(?:[._-](\d{1,2}))?(?![0-9])", re.I)
_DATE_YMD_RE = re.compile(r"(20[2-9]\d)[-._]?([01]\d)[-._]?([0-3]\d)")
_DATE_MD_RE = re.compile(r"(?<![0-9])([01]\d)-([0-3]\d)(?![0-9])")
_TIER_VIP_RE = re.compile(r"(?<![a-z])vip(?![a-z])", re.I)
_TIER_ULTRA_RE = re.compile(r"(?<![a-z])(ultra|opus|max)(?![a-z])", re.I)
_TIER_PRO_RE = re.compile(r"(?<![a-z])(pro|sonnet|hd|high|plus)(?![a-z])", re.I)
_TIER_FAST_RE = re.compile(r"(?<![a-z])(fast|turbo|flash)(?![a-z])", re.I)
_TIER_MINI_RE = re.compile(r"(?<![a-z])(mini|lite|nano|haiku)(?![a-z])", re.I)


def sort_models_newest_first(models: Sequence[str], kind: str = "") -> list[str]:
    """通用最新模型优先排序，适用于所有 HTTP 与 CLI 平台的模型列表。"""

    def _sort_key(model_id: str) -> tuple[Any, ...]:
        raw = str(model_id or "").strip()
        lower = raw.lower()
        # 旗舰代际优先级（例如 Seedance 2.0 高于旧版数字 3.5pro/3.0）
        family_boost = 1 if (kind == "video" and "seedance" in lower) else 0
        # 去掉日期串后再提取版本号，避免 2025/2026 被当成版本号
        date_val = 0
        without_date = lower
        ymd = _DATE_YMD_RE.search(lower)
        if ymd:
            date_val = int(f"{ymd.group(1)}{ymd.group(2)}{ymd.group(3)}")
            without_date = lower[: ymd.start()] + " " + lower[ymd.end() :]
        else:
            md = _DATE_MD_RE.search(lower)
            if md:
                date_val = int(f"2025{md.group(1)}{md.group(2)}")
                without_date = lower[: md.start()] + " " + lower[md.end() :]

        major, minor = 0, 0
        for match in _VERSION_TOKEN_RE.finditer(without_date):
            cand_major = int(match.group(1))
            cand_minor = int(match.group(2)) if match.group(2) is not None else 0
            if (cand_major, cand_minor) > (major, minor):
                major, minor = cand_major, cand_minor

        is_vip = 1 if _TIER_VIP_RE.search(lower) else 0
        if _TIER_ULTRA_RE.search(lower):
            tier = 4
        elif _TIER_PRO_RE.search(lower):
            tier = 3
        elif _TIER_FAST_RE.search(lower):
            tier = 2
        elif _TIER_MINI_RE.search(lower):
            tier = 0
        else:
            tier = 1
        return (-family_boost, -major, -minor, -date_val, -is_vip, -tier, lower)

    return sorted(list(dict.fromkeys(models)), key=_sort_key)


def _parse_models_with_names(
    body: Any, token: str | None = None, protocol: str = "openai"
) -> tuple[list[str], dict[str, str]]:
    """从上游真实响应解析模型 ID 列表及官方完整名称映射；结构不符时返回空。"""
    items = None
    if protocol == "gemini":
        items = body.get("models") if isinstance(body, dict) else None
        if not isinstance(items, list):
            return [], {}
    elif isinstance(body, dict):
        for key in ("data", "models", "result", "items"):
            if isinstance(body.get(key), list):
                items = body[key]
                break
    elif isinstance(body, list):
        items = body
    if items is None:
        return [], {}
    models: list[str] = []
    names: dict[str, str] = {}
    for item in items:
        if isinstance(item, str) and item.strip():
            models.append(item.strip())
        elif isinstance(item, dict):
            model_id = ""
            id_source_key = ""
            for key in ("id", "model", "name"):
                value = item.get(key)
                if isinstance(value, str) and value.strip():
                    model_id = value.strip()
                    id_source_key = key
                    break
            if not model_id:
                continue
            models.append(model_id)
            norm_id = (
                model_id.removeprefix("models/")
                if protocol == "gemini" and model_id.startswith("models/")
                else model_id
            )
            for name_key in ("displayName", "display_name", "title", "name"):
                if name_key == id_source_key:
                    continue
                display = item.get(name_key)
                if isinstance(display, str) and display.strip():
                    clean_name = display.strip()
                    if clean_name != norm_id and not (token and token in clean_name):
                        names[norm_id] = clean_name
                    break
    # 去重且保持上游顺序。
    seen = set()
    ordered = []
    for model in models:
        if protocol == "gemini" and model.startswith("models/"):
            model = model.removeprefix("models/")
        if model not in seen and not (token and token in model):
            seen.add(model)
            ordered.append(model)
    filtered_names = {m: names[m] for m in ordered if m in names}
    return ordered, filtered_names


def _parse_models(
    body: Any, token: str | None = None, protocol: str = "openai"
) -> list[str]:
    """从上游真实响应解析模型 ID 列表；结构不符时返回空列表，不编造。"""
    models, _ = _parse_models_with_names(body, token, protocol)
    return models


def _probe_payload(payload: dict[str, Any]) -> tuple[str, str, str | None]:
    protocol = str((payload or {}).get("protocol") or "openai").strip().lower()
    if protocol == "ai platform":
        protocol = "openai"
    if protocol in {"volcengine", "codex", "gemini-cli", "jimeng", "kling"}:
        _unavailable(
            "PROVIDER_MODEL_DISCOVERY_NOT_INTEGRATED",
            "/api/providers",
            "该协议未接入HTTP模型目录发现；请手动配置模型，CLI状态由专用面板查询",
        )
    if protocol not in {"openai", "apimart", "grok", "gemini"}:
        raise CleanroomException(
            400, "UNSUPPORTED_PROVIDER_PROTOCOL", "不支持的模型目录协议"
        )
    from gw.settings.execution_config import normalize_provider_base_url

    base_url = normalize_provider_base_url(
        str((payload or {}).get("base_url") or ""), protocol
    )
    token = _credentials(payload)
    guarded = guard_provider_url(base_url, allow_lan=True)
    if not token and isinstance((payload or {}).get("provider_id"), str):
        from gw.settings.service import ProviderService

        service = ProviderService()
        provider_id = payload["provider_id"]
        snapshot = service.get_snapshot()
        saved = next(
            (item for item in snapshot.providers if item["provider_id"] == provider_id),
            None,
        )
        if saved is not None:
            # 已存秘密只能发到其所属平台的已存地址；编辑地址后必须保存或输入新凭据。
            if (
                guarded.rstrip("/")
                != normalize_provider_base_url(saved["base_url"], saved["protocol"])
                or not saved["enabled"]
            ):
                raise CleanroomException(
                    400,
                    "PROVIDER_CONFIG_MISMATCH",
                    "地址或启用状态与已保存配置不一致，未发送已有密钥",
                )
            token = service.credential(provider_id, expected_version=snapshot.revision)
    return guarded, protocol, token


def _request_listing(payload: dict[str, Any], endpoint: str):
    """一次同步目录观察；Gemini分页使用同源URL，不跟随重定向。"""
    base_url, protocol, token = _probe_payload(payload)
    httpx = _httpx()
    url = _models_url(base_url, protocol)
    started = time.perf_counter()
    all_models: list[str] = []
    all_model_names: dict[str, str] = {}
    seen_pages = set()
    client_options = {"timeout": PROBE_TIMEOUT_SECONDS, "follow_redirects": False}
    if is_lan_provider_url(base_url):
        client_options["trust_env"] = False
    with httpx.Client(**client_options) as client:
        next_url = url
        for page in range(8):
            try:
                response = client.get(next_url, headers=_headers(token, protocol))
            except Exception:
                _unavailable(
                    "PROVIDER_PROBE_FAILED",
                    endpoint,
                    "连接上游模型接口失败，未确认目录或生成能力",
                )
            try:
                body = response.json()
            except Exception:
                body = None
            if not 200 <= response.status_code < 300:
                all_models = []
                all_model_names = {}
                break
            models, names = _parse_models_with_names(body, token, protocol)
            if not models:
                all_models = []
                all_model_names = {}
                break
            all_models.extend(models)
            all_model_names.update(names)
            next_page = (
                body.get("nextPageToken")
                if protocol == "gemini" and isinstance(body, dict)
                else None
            )
            if not next_page:
                break
            if (
                not isinstance(next_page, str)
                or len(next_page) > 4096
                or next_page in seen_pages
                or (token and token in next_page)
                or page == 7
            ):
                _unavailable(
                    "PROVIDER_PROBE_FAILED",
                    endpoint,
                    "上游分页结果异常或超出限制，未返回不完整的模型目录",
                )
            seen_pages.add(next_page)
            next_url = url + "?" + urlencode({"pageToken": next_page})
    latency = int(round((time.perf_counter() - started) * 1000))
    models = list(dict.fromkeys(all_models))
    model_names = {m: all_model_names[m] for m in models if m in all_model_names}
    message = (
        "模型目录已可见；分类为建议，生成权限和接口尚未验证。"
        if models
        else "上游模型目录返回HTTP %d；没有可解析模型，未确认配置可用。"
        % response.status_code
    )
    return protocol, response.status_code, models, latency, message, model_names


def _listing_fields(protocol: str, models: list[str]) -> dict[str, Any]:
    image_models = sort_models_newest_first(
        [m for m in models if _classify(m) == "image"], "image"
    )
    video_models = sort_models_newest_first(
        [m for m in models if _classify(m) == "video"], "video"
    )
    audio_models = sort_models_newest_first(
        [m for m in models if _classify(m) == "audio"], "audio"
    )
    chat_models = sort_models_newest_first(
        [m for m in models if _classify(m) == "chat"], "chat"
    )
    return {
        "protocol": protocol,
        "all": models,
        "total": len(models),
        "image_models": image_models,
        "video_models": video_models,
        "audio_models": audio_models,
        "chat_models": chat_models,
        "generation_verified": False,
        "protocol_verified": False,
        "classification_source": "model_id_hint",
    }


_CLI_CATALOG_MODELS: dict[str, dict[str, Any]] = {
    "codex": {
        "image_models": ["gpt-image-2"],
        "video_models": [],
        "audio_models": [],
        "chat_models": ["gpt-5.5"],
        "model_names": {
            "gpt-image-2": "GPT Image 2",
            "gpt-5.5": "GPT-5.5",
        },
    },
    "gemini-cli": {
        "image_models": ["auto"],
        "video_models": [],
        "audio_models": [],
        "chat_models": ["auto"],
        "model_names": {
            "auto": "Gemini CLI Auto",
        },
    },
}


def _fetch_cli_models(protocol: str, endpoint: str) -> dict[str, Any]:
    """为 CLI 协议提供模型目录发现：jimeng 读取真实模型目录，其余返回受控 CLI 清单。"""
    if protocol == "jimeng":
        from gw.core import cli_runtime

        discovered = cli_runtime.jimeng_discover_models(endpoint)
        image_models = list(discovered.get("image_models") or [])
        video_models = list(discovered.get("video_models") or [])
        audio_models = list(discovered.get("audio_models") or [])
        chat_models = list(discovered.get("chat_models") or [])
        model_names = dict(discovered.get("model_names") or {})
        model_names_by_kind = dict(discovered.get("model_names_by_kind") or {})
        model_descriptions = dict(discovered.get("model_descriptions") or {})
        model_descriptions_by_kind = dict(
            discovered.get("model_descriptions_by_kind") or {}
        )
        source = str(discovered.get("source") or "cli_catalog")
        all_models = list(
            dict.fromkeys((*image_models, *video_models, *audio_models, *chat_models))
        )
        if not all_models:
            _unavailable(
                "PROVIDER_PROBE_FAILED",
                endpoint,
                "即梦 CLI 模型目录中未解析到可用模型列表。",
            )
        return {
            "ok": True,
            "protocol": protocol,
            "all": all_models,
            "total": len(all_models),
            "image_models": image_models,
            "video_models": video_models,
            "audio_models": audio_models,
            "chat_models": chat_models,
            "generation_verified": False,
            "protocol_verified": True,
            "classification_source": source,
            "image_request_mode": "",
            "status_code": 200,
            "message": "已从本机即梦 CLI 读取真实全量模型目录（含音频）；请选择需要使用的模型并保存。",
            "model_names": model_names,
            "model_names_by_kind": model_names_by_kind,
            "model_descriptions": model_descriptions,
            "model_descriptions_by_kind": model_descriptions_by_kind,
            "data_status": "ok",
            "data_gaps": ["generation_not_verified"],
        }

    catalog = _CLI_CATALOG_MODELS.get(protocol)
    if not catalog:
        _unavailable(
            "PROVIDER_MODEL_DISCOVERY_NOT_INTEGRATED",
            endpoint,
            "该协议未接入模型目录发现；请手动配置模型",
        )
    image_models = sort_models_newest_first(list(catalog["image_models"]), "image")
    video_models = sort_models_newest_first(list(catalog["video_models"]), "video")
    audio_models = sort_models_newest_first(list(catalog.get("audio_models") or []), "audio")
    chat_models = sort_models_newest_first(list(catalog["chat_models"]), "chat")
    model_names = dict(catalog.get("model_names") or {})
    all_models = list(
        dict.fromkeys((*image_models, *video_models, *audio_models, *chat_models))
    )
    return {
        "ok": True,
        "protocol": protocol,
        "all": all_models,
        "total": len(all_models),
        "image_models": image_models,
        "video_models": video_models,
        "audio_models": audio_models,
        "chat_models": chat_models,
        "generation_verified": False,
        "protocol_verified": False,
        "classification_source": "cli_catalog",
        "image_request_mode": "",
        "status_code": 200,
        "message": "已获取该 CLI 支持的默认模型类别；请选择需要使用的模型并保存，生成能力需另行验证。",
        "model_names": model_names,
        "data_status": "ok",
        "data_gaps": ["generation_not_verified"],
    }


def fetch_models(payload: dict[str, Any]) -> dict[str, Any]:
    """真实拉取上游模型列表（含受控 CLI 模型发现）；网络/CLI 失败 503，绝不返回伪造列表。"""
    raw_protocol = str((payload or {}).get("protocol") or "openai").strip().lower()
    if raw_protocol == "kling":
        _unavailable(
            "PROVIDER_MODEL_DISCOVERY_NOT_INTEGRATED",
            "/api/providers/fetch-models",
            "可灵 CLI 未接入 HTTP 模型目录发现；请使用可灵专用模型接口查询",
        )
    if raw_protocol in {"jimeng", "codex", "gemini-cli"}:
        return _fetch_cli_models(raw_protocol, "/api/providers/fetch-models")
    protocol, status_code, models, latency, message, model_names = _request_listing(
        payload, "/api/providers/fetch-models"
    )
    if not models:
        _unavailable("PROVIDER_PROBE_FAILED", "/api/providers/fetch-models", message)
    return {
        "ok": True,
        **_listing_fields(protocol, models),
        "image_request_mode": str((payload or {}).get("image_request_mode") or ""),
        "status_code": status_code,
        "message": message,
        "model_names": model_names,
        "data_status": "ok",
        "data_gaps": ["generation_not_verified"],
    }


def test_connection(payload: dict[str, Any]) -> dict[str, Any]:
    """真实往返并记录实测延迟；失败 503，绝不伪造连通性或延迟数字。"""
    protocol, status_code, models, latency_ms, message, model_names = _request_listing(
        payload, "/api/providers/test-connection"
    )
    if not models:
        _unavailable("PROVIDER_PROBE_FAILED", "/api/providers/test-connection", message)
    return {
        "ok": True,
        **_listing_fields(protocol, models),
        "status": status_code,
        "latency_ms": latency_ms,
        "image_request_mode": str((payload or {}).get("image_request_mode") or ""),
        "model_count": len(models),
        "model_names": model_names,
        "message": message,
        "data_status": "ok",
        "data_gaps": ["generation_not_verified"],
    }


def _probe_state() -> storage.JsonState:
    return storage.JsonState(
        NS_PROBES, lambda: {"revision": 1, "sequence": 0, "jobs": {}}
    )


def probe_async(payload: dict[str, Any]) -> dict[str, Any]:
    """兼容旧地址的同步目录探测；落盘的是已完成结果，无后台排队或轮询。"""
    protocol, status_code, models, latency, message, _ = _request_listing(
        payload, "/api/providers/probe-async"
    )
    # 兼容raw字段名，但只持久化已解析的真实模型ID；任意上游字段及嵌套秘密不透传。
    safe_raw = {"data": [{"id": model} for model in models]}
    ok = bool(models)

    def mutate(raw: dict[str, Any]) -> tuple[str, dict[str, Any]]:
        raw["sequence"] = int(raw.get("sequence", 0)) + 1
        job_id = "pjob_%04d" % raw["sequence"]
        record = {
            "job_id": job_id,
            "status": "succeeded" if ok else "failed",
            "ok": ok,
            "protocol": protocol,
            "status_code": status_code,
            "execution_mode": "synchronous",
            "completed": True,
            "generation_verified": False,
            "protocol_verified": False,
            "message": message,
            "raw": safe_raw,
            "created_at": storage.now_iso(),
            "finished_at": storage.now_iso(),
        }
        raw.setdefault("jobs", {})[job_id] = record
        raw["revision"] = int(raw.get("revision") or 1) + 1
        return job_id, dict(record)

    job_id, _ = _probe_state().mutate(mutate)
    return {
        "job_id": job_id,
        "poll_hint": "/api/providers/probe-async/jobs/%s" % job_id,
        "ok": ok,
        "protocol": protocol,
        "status_code": status_code,
        "execution_mode": "synchronous",
        "completed": True,
        "generation_verified": False,
        "protocol_verified": False,
        "message": message,
        "raw": safe_raw,
        "image_request_mode": str((payload or {}).get("image_request_mode") or ""),
        "data_status": "ok" if ok else "degraded",
        "data_gaps": ["generation_not_verified"]
        if ok
        else ["model_listing_failed", "generation_not_verified"],
    }


def get_probe_job(job_id: str) -> dict[str, Any]:
    """读取同步探测历史；不存在404，不返回伪造状态。"""
    job = _probe_state().read().get("jobs", {}).get(str(job_id))
    if not job:
        raise CleanroomException(404, "PROVIDER_PROBE_JOB_NOT_FOUND", "探测任务不存在")
    task = dict(job)
    task.setdefault("execution_mode", "synchronous")
    task.setdefault("completed", task.get("status") in {"succeeded", "failed"})
    task.setdefault("generation_verified", False)
    task.setdefault("protocol_verified", False)
    return {
        "task": task,
        "job_id": task["job_id"],
        "status": task["status"],
        "data_status": "ok",
        "data_gaps": [],
    }
