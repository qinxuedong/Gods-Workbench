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

"""QIN-708：字体文件下载器（多源回退、超时、SHA-256 校验、同摘要单飞）。

唯一外网出口；客户端零外链。默认超时 connect=5s / read=20s / total=30s，
可用 ``GW_FONT_CONNECT_TIMEOUT`` / ``GW_FONT_READ_TIMEOUT`` / ``GW_FONT_TOTAL_TIMEOUT``
覆写（仅测试与本地排障）。
"""

from __future__ import annotations

import contextlib
import hashlib
import os
import threading
import time
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any
from urllib.parse import urlparse

from gw.core import storage
from gw.core.errors import CleanroomException

CONNECT_TIMEOUT_SECONDS = 5.0
READ_TIMEOUT_SECONDS = 20.0
TOTAL_TIMEOUT_SECONDS = 30.0
MAX_FILE_BYTES = 40 * 1024 * 1024
CHUNK_BYTES = 256 * 1024

MIN_CACHE_LIMIT_BYTES = 16 * 1024 * 1024
MAX_CACHE_LIMIT_BYTES = 10 * 1024 * 1024 * 1024

SETTINGS_NAMESPACE = "asset_fonts_settings"
SOURCE_ORDER_ALLOWED = ("jsdelivr", "mirror", "direct")

_SETTINGS_LOCK = threading.Lock()
_inflight_lock = threading.Lock()
_inflight: dict[str, threading.Event] = {}
_offline = False


def reset_runtime_state() -> None:
    """测试辅助：清空在途登记与离线标记。"""
    global _offline
    with _inflight_lock:
        _inflight.clear()
    _offline = False


def is_offline() -> bool:
    return bool(_offline)


def _mark_offline(value: bool) -> None:
    global _offline
    _offline = bool(value)


def _env_float(name: str, default: float) -> float:
    raw = os.environ.get(name, "").strip()
    if not raw:
        return default
    try:
        value = float(raw)
    except ValueError:
        return default
    return value if value > 0 else default


def connect_timeout() -> float:
    return _env_float("GW_FONT_CONNECT_TIMEOUT", CONNECT_TIMEOUT_SECONDS)


def read_timeout() -> float:
    return _env_float("GW_FONT_READ_TIMEOUT", READ_TIMEOUT_SECONDS)


def total_timeout() -> float:
    return _env_float("GW_FONT_TOTAL_TIMEOUT", TOTAL_TIMEOUT_SECONDS)


def default_settings() -> dict[str, Any]:
    return {
        "revision": 1,
        "source_order": list(SOURCE_ORDER_ALLOWED),
        "mirror_base_url": "",
        "proxy_url": "",
        "preview_cache_limit_bytes": 256 * 1024 * 1024,
        "system_install_default": False,
    }


def _state() -> storage.JsonState:
    return storage.JsonState(SETTINGS_NAMESPACE, default_settings)


def get_settings() -> dict[str, Any]:
    with _SETTINGS_LOCK:
        payload = _state().read()
    merged = default_settings()
    if isinstance(payload, dict):
        merged.update({key: payload[key] for key in merged if key in payload})
    return merged


def _validate_url(value: str, label: str) -> str:
    text = str(value or "").strip()
    if not text:
        return ""
    parsed = urlparse(text)
    if parsed.scheme not in ("http", "https") or not parsed.netloc:
        raise CleanroomException(400, "FONT_SETTINGS_INVALID", f"{label}必须是 http(s) 地址")
    return text


def update_settings(patch: dict[str, Any]) -> dict[str, Any]:
    if not isinstance(patch, dict):
        raise CleanroomException(400, "FONT_SETTINGS_INVALID", "设置必须是对象")
    current = get_settings()
    if "source_order" in patch:
        order = patch.get("source_order")
        if not isinstance(order, list) or not order:
            raise CleanroomException(400, "FONT_SETTINGS_INVALID", "下载源顺序不合法")
        normalized: list[str] = []
        for item in order:
            value = str(item or "")
            if value not in SOURCE_ORDER_ALLOWED or value in normalized:
                raise CleanroomException(400, "FONT_SETTINGS_INVALID", "下载源顺序不合法")
            normalized.append(value)
        current["source_order"] = normalized
    if "mirror_base_url" in patch:
        current["mirror_base_url"] = _validate_url(patch.get("mirror_base_url"), "镜像地址")
    if "proxy_url" in patch:
        current["proxy_url"] = _validate_url(patch.get("proxy_url"), "代理地址")
    if "preview_cache_limit_bytes" in patch:
        raw = patch.get("preview_cache_limit_bytes")
        if not isinstance(raw, int) or isinstance(raw, bool):
            raise CleanroomException(400, "FONT_SETTINGS_INVALID", "缓存配额必须是整数")
        if raw < MIN_CACHE_LIMIT_BYTES or raw > MAX_CACHE_LIMIT_BYTES:
            raise CleanroomException(400, "FONT_SETTINGS_INVALID", "缓存配额超出允许范围")
        current["preview_cache_limit_bytes"] = raw
    if "system_install_default" in patch:
        value = patch.get("system_install_default")
        if not isinstance(value, bool):
            raise CleanroomException(400, "FONT_SETTINGS_INVALID", "系统开关默认值必须是布尔")
        current["system_install_default"] = value
    current["revision"] = int(current.get("revision") or 1) + 1

    def mutator(state: dict[str, Any]) -> dict[str, Any]:
        state.clear()
        state.update(current)
        return state

    with _SETTINGS_LOCK:
        _state().mutate(mutator)
    return dict(current)


def cache_limit_bytes() -> int:
    return int(get_settings().get("preview_cache_limit_bytes") or 256 * 1024 * 1024)


def _override_bases() -> list[str] | None:
    """测试专用：``GW_FONT_SOURCE_BASES`` 直接给出按顺序尝试的完整基础地址。"""
    raw = os.environ.get("GW_FONT_SOURCE_BASES", "").strip()
    if not raw:
        return None
    bases = [item.strip().rstrip("/") for item in raw.split(",") if item.strip()]
    return bases or None


def source_urls(path_in_repo: str, bases: dict[str, str]) -> list[str]:
    """按设置顺序返回候选 URL（jsdelivr → mirror → direct）。

    ``bases["release"]`` 存在时为 GitHub Releases 附件：jsDelivr 不代理
    Release 附件，故该段自动跳过，镜像以「代理完整 URL」形态出现。
    """
    relative = str(path_in_repo or "").lstrip("/")
    if not relative:
        return []
    override = _override_bases()
    if override is not None:
        return [f"{base}/{relative}" for base in override]
    settings = get_settings()
    order = settings.get("source_order") or list(SOURCE_ORDER_ALLOWED)
    mirror_base = str(settings.get("mirror_base_url") or "").rstrip("/")
    candidates: list[str] = []
    release_base = str(bases.get("release") or "").rstrip("/")
    if release_base:
        for source in order:
            if source == "mirror" and mirror_base:
                candidates.append(f"{mirror_base}/{release_base}/{relative}")
            elif source == "direct":
                candidates.append(f"{release_base}/{relative}")
        return candidates
    for source in order:
        if source == "jsdelivr" and bases.get("jsdelivr"):
            candidates.append(f"{bases['jsdelivr'].rstrip('/')}/{relative}")
        elif source == "mirror" and mirror_base:
            candidates.append(f"{mirror_base}/{relative}")
        elif source == "direct" and bases.get("direct"):
            candidates.append(f"{bases['direct'].rstrip('/')}/{relative}")
    return candidates


class _FetchFailure(Exception):
    def __init__(self, code: str, message: str) -> None:
        self.code = code
        super().__init__(message)


def _opener(proxy_url: str) -> urllib.request.OpenerDirector:
    if proxy_url:
        handler = urllib.request.ProxyHandler({"http": proxy_url, "https": proxy_url})
        return urllib.request.build_opener(handler)
    return urllib.request.build_opener(urllib.request.ProxyHandler({}))


def _download_once(url: str, part: Path, expected_size: int, proxy_url: str) -> bytes:
    started = time.monotonic()
    deadline = started + total_timeout()
    digest = hashlib.sha256()
    written = 0
    request = urllib.request.Request(url, headers={"User-Agent": "Gods-Workbench-font/1.0"})  # noqa: S310  # 字体下载链接已通过受信任 HTTPS 白名单校验
    try:
        response = _opener(proxy_url).open(request, timeout=connect_timeout())
    except urllib.error.HTTPError as exc:
        raise _FetchFailure("FONT_UPSTREAM_UNAVAILABLE", f"上游返回 {exc.code}") from None
    except (urllib.error.URLError, TimeoutError, OSError) as exc:
        reason = getattr(exc, "reason", exc)
        raise _FetchFailure("FONT_OFFLINE", f"上游不可达：{reason}") from None
    # 连接已建立：把套接字超时切到读超时，连接超时只约束建连与首包。
    with contextlib.suppress(AttributeError, OSError, ValueError):
        response.fp.raw._sock.settimeout(read_timeout())
    length = response.headers.get("content-length")
    if length and str(length).isdigit() and int(length) > MAX_FILE_BYTES:
        response.close()
        raise _FetchFailure("FONT_SIZE_MISMATCH", "字库文件超过单文件大小上限")
    try:
        with open(part, "wb") as handle:
            while True:
                if time.monotonic() > deadline:
                    raise _FetchFailure("FONT_UPSTREAM_TIMEOUT", "字库下载超过总超时")
                chunk = response.read(CHUNK_BYTES)
                if not chunk:
                    break
                written += len(chunk)
                if written > MAX_FILE_BYTES:
                    raise _FetchFailure("FONT_SIZE_MISMATCH", "字库文件超过单文件大小上限")
                digest.update(chunk)
                handle.write(chunk)
            handle.flush()
            os.fsync(handle.fileno())
    except _FetchFailure:
        raise
    except (TimeoutError, OSError) as exc:
        raise _FetchFailure("FONT_UPSTREAM_TIMEOUT", f"字库下载中断：{exc}") from None
    finally:
        response.close()
    if time.monotonic() > deadline:
        raise _FetchFailure("FONT_UPSTREAM_TIMEOUT", "字库下载超过总超时")
    if expected_size and written != int(expected_size):
        raise _FetchFailure("FONT_SIZE_MISMATCH", "字库文件大小与索引不一致")
    return digest.digest()


def _single_flight(key: str):
    with _inflight_lock:
        event = _inflight.get(key)
        if event is None:
            event = threading.Event()
            _inflight[key] = event
            return event, True
    return event, False


_LOOPBACK_HOSTS = ("127.0.0.1", "::1", "localhost")


def _guard_test_mode(urls: list[str]) -> None:
    """测试态未注入镜像时只放行回环地址，绝不触达真实字体上游。"""
    if os.environ.get("GW_RUNTIME_MODE", "").strip() != "test":
        return
    if _override_bases() is not None:
        return
    for url in urls:
        host = urlparse(url).hostname or ""
        if host not in _LOOPBACK_HOSTS:
            raise CleanroomException(503, "FONT_OFFLINE", "测试态禁止访问真实字体上游")


def download_verified(
    *,
    path_in_repo: str,
    bases: dict[str, str],
    expected_sha256: str,
    expected_size: int,
    fmt: str,
    dest_dir: Path,
) -> Path:
    """按源顺序下载并校验；成功返回最终文件，失败抛结构化错误。"""
    sha256 = str(expected_sha256 or "").lower()
    if len(sha256) != 64:
        raise CleanroomException(500, "FONT_INTEGRITY_MISMATCH", "字库摘要缺失")
    dest_dir.mkdir(parents=True, exist_ok=True)
    suffix = "".join(ch for ch in str(fmt or "").lower() if ch.isalnum())
    final_name = f"{sha256}.{suffix}" if suffix else sha256
    final = dest_dir / final_name
    if final.is_file() and (not expected_size or final.stat().st_size == int(expected_size)):
        return final

    urls = source_urls(path_in_repo, bases)
    if not urls:
        raise CleanroomException(503, "FONT_OFFLINE", "没有可用的字体下载源")
    _guard_test_mode(urls)

    key = sha256
    event, owner = _single_flight(key)
    if not owner:
        event.wait(total_timeout() + 5.0)
        if final.is_file() and (not expected_size or final.stat().st_size == int(expected_size)):
            return final
        raise CleanroomException(503, "FONT_UPSTREAM_UNAVAILABLE", "并发的字库下载未完成")

    part = final.with_name(final.name + ".part")
    failures: list[_FetchFailure] = []
    try:
        for url in urls:
            try:
                digest = _download_once(url, part, expected_size, get_settings().get("proxy_url") or "")
            except _FetchFailure as exc:
                failures.append(exc)
                _safe_unlink(part)
                continue
            if digest.hex() != sha256:
                _safe_unlink(part)
                failures.append(_FetchFailure("FONT_INTEGRITY_MISMATCH", "字库摘要校验失败"))
                continue
            os.replace(part, final)
            _mark_offline(False)
            return final
        if not failures:
            raise _FetchFailure("FONT_UPSTREAM_UNAVAILABLE", "字体上游不可用")
        codes = {failure.code for failure in failures}
        if codes == {"FONT_OFFLINE"}:
            _mark_offline(True)
            raise CleanroomException(503, "FONT_OFFLINE", "当前离线，无法下载字体")
        if "FONT_INTEGRITY_MISMATCH" in codes:
            raise CleanroomException(502, "FONT_INTEGRITY_MISMATCH", "字库摘要校验失败")
        if "FONT_SIZE_MISMATCH" in codes and len(codes) == 1:
            raise CleanroomException(502, "FONT_SIZE_MISMATCH", "字库文件大小校验失败")
        if codes == {"FONT_UPSTREAM_TIMEOUT"}:
            raise CleanroomException(504, "FONT_UPSTREAM_TIMEOUT", "字库下载超时")
        raise CleanroomException(503, "FONT_UPSTREAM_UNAVAILABLE", "字体上游不可用")
    finally:
        _safe_unlink(part)
        with _inflight_lock:
            _inflight.pop(key, None)
        event.set()


def _safe_unlink(path: Path) -> None:
    try:
        if path.exists():
            path.unlink()
    except OSError:
        pass
