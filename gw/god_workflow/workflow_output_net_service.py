"""Pinned output download, SSRF guards, and output collection message helpers."""

from __future__ import annotations

import asyncio
import ipaddress
import os
import re
import socket
from typing import Any
from urllib.parse import urljoin, urlsplit

import httpx

from gw.asset_registry import generation_metadata
from gw.core.errors import CleanroomException
from gw.god_workflow import registry

_COLLECTION_LINE = re.compile(
    r"^(?:OUTPUT_COLLECTION_INCOMPLETE: \d+/\d+ registered|OUTPUT_LIST_EMPTY|[A-Z][A-Z0-9_]*(?: (?:host|file)=\S+)?)$"
)

#: Clash fake-ip 保留网段（RFC 2544 基准测试）：非全局地址，仅白名单产物主机可借道。
_FAKE_IP_NETWORK = ipaddress.ip_network("198.18.0.0/15")

#: RunningHub 官方产物主机默认白名单：仅当 GW_WORKFLOW_OUTPUT_HOSTS 未配置（或空白）时生效。
RH_DEFAULT_OUTPUT_HOSTS = frozenset(
    {"rh-images-tos.xiaoyaoyou.com", "rh-images.xiaoyaoyou.com"}
)

#: 产物下载手动跟随的重定向步数上限（1 次初始请求 + 3 次 30x）。
_OUTPUT_MAX_REDIRECTS = 3

#: 重定向上需要重新校验并重新钉定的跳转状态码。
_OUTPUT_REDIRECT_CODES = frozenset({301, 302, 303, 307, 308})


def _is_collection_line(message: object) -> bool:
    """回收诊断行，用于完成后清掉过期提示、失败重试时去重。"""
    return isinstance(message, str) and bool(_COLLECTION_LINE.fullmatch(message))


def _collection_messages(outputs: list[dict[str, Any]]) -> list[str]:
    """回收未完成时的任务消息。只带错误码和主机名或文件名，不带查询串或完整 URL。"""
    items = outputs if isinstance(outputs, list) else []
    registered = sum(
        1 for item in items if isinstance(item, dict) and item.get("registered")
    )
    messages = [f"OUTPUT_COLLECTION_INCOMPLETE: {registered}/{len(items)} registered"]
    if not items:
        messages.append("OUTPUT_LIST_EMPTY")
        return messages
    seen: set[str] = set()
    for item in items:
        if not isinstance(item, dict) or item.get("registered"):
            continue
        code = str(item.get("code") or "OUTPUT_COLLECTION_FAILED")
        host = item.get("host")
        filename = item.get("filename")
        if isinstance(host, str) and host and "?" not in host and "/" not in host:
            line = f"{code} host={host}"
        elif isinstance(filename, str) and filename and "?" not in filename:
            line = f"{code} file={filename}"
        else:
            line = code
        if line in seen:
            continue
        seen.add(line)
        messages.append(line)
        if len(messages) >= 10:
            break
    return messages


def _execution_error_lines(summary_messages: list[Any]) -> list[str]:
    """从 ComfyUI status.messages 摘出 execution_error 摘要行：白名单字段、限长、去重。"""
    lines: list[str] = []
    for message in summary_messages:
        if not (
            isinstance(message, (list, tuple))
            and len(message) == 2
            and message[0] == "execution_error"
            and isinstance(message[1], dict)
        ):
            continue
        data = message[1]
        parts = ["execution_error"]
        for key in ("node_type", "node_id", "exception_type", "exception_message"):
            value = data.get(key)
            if isinstance(value, str) and value.strip():
                parts.append(f"{key}={' '.join(value.split())[:200]}")
        line = " ".join(parts)
        if line != "execution_error" and line not in lines:
            lines.append(line)
        if len(lines) >= 10:
            break
    return lines


def _task_generation(task: dict[str, Any] | None) -> dict[str, Any] | None:
    """从任务账本的执行图快照取 GW 产物生成元数据。"""
    if not isinstance(task, dict):
        return None
    return generation_metadata.gw_task_generation(task.get("prompt_snapshot"))


def _output_address_allowed(
    host: str, address: str, allowed_hosts: frozenset[str]
) -> bool:
    """纯判定：单个解析地址是否可用于产物下载连接，不发起任何网络请求。"""
    try:
        parsed = ipaddress.ip_address(address)
    except ValueError:
        return False
    if isinstance(parsed, ipaddress.IPv6Address) and parsed.ipv4_mapped is not None:
        parsed = parsed.ipv4_mapped
    if parsed.is_multicast:
        return False
    if parsed.is_global:
        return True
    if isinstance(parsed, ipaddress.IPv4Address) and parsed in _FAKE_IP_NETWORK:
        return host.lower().rstrip(".") in allowed_hosts
    return False


def _output_allowed_hosts(platform: str) -> frozenset[str]:
    """按平台解析产物主机白名单：环境变量显式配置时完全覆盖，否则仅 RunningHub 有内置默认。"""
    configured = frozenset(
        host.strip().lower()
        for host in os.getenv("GW_WORKFLOW_OUTPUT_HOSTS", "").split(",")
        if host.strip()
    )
    if configured:
        return configured
    if platform in ("runninghub", "rh_cloud"):
        return RH_DEFAULT_OUTPUT_HOSTS
    return frozenset()


async def _getaddrinfo(host: str, port: int) -> list[tuple]:
    """产物下载专用 DNS 解析入口；独立模块级函数便于测试按跳替换与计数。"""
    return await asyncio.get_running_loop().getaddrinfo(
        host, port, type=socket.SOCK_STREAM
    )


async def _resolve_pinned(host: str, port: int, allowed_hosts: frozenset[str]) -> str:
    """解析一次、全部结果校验、钉住首个获准地址，阻止 DNS 重绑定与部分记录污染。"""
    infos = await _getaddrinfo(host, port)
    addresses = [info[4][0] for info in infos]
    if not addresses or any(
        not _output_address_allowed(host, address, allowed_hosts)
        for address in addresses
    ):
        raise CleanroomException(
            400, "OUTPUT_ADDRESS_NOT_ALLOWED", "输出地址不是获准公网地址"
        )
    return addresses[0]


def _output_transport(
    allowed_hosts: frozenset[str] | None = None, verify: bool = True
) -> httpx.AsyncHTTPTransport:
    """产物下载传输层：默认开启证书校验，不读取代理环境。"""
    return httpx.AsyncHTTPTransport(retries=0, trust_env=False, verify=verify)


def _output_url_allowed(parts, allowed_hosts: frozenset[str]) -> bool:
    """URL 层校验：仅接受获准主机的 HTTPS 默认端口或 443，禁止 userinfo 与 fragment。"""
    return (
        parts.scheme == "https"
        and parts.hostname in allowed_hosts
        and not parts.username
        and not parts.password
        and parts.port in (None, 443)
        and not parts.fragment
    )


def _pinned_target(url: str, pinned_ip: str) -> str:
    """把已获准 URL 重写为指向钉住地址的请求 URL（IPv6 加方括号），路径与查询串原样保留。"""
    parts = urlsplit(url)
    host = f"[{pinned_ip}]" if ":" in pinned_ip else pinned_ip
    return f"https://{host}{parts.path or '/'}" + (
        f"?{parts.query}" if parts.query else ""
    )


async def _download_pinned_output(
    url: str, allowed_hosts: frozenset[str]
) -> tuple[bytes, str]:
    """逐跳校验、解析并钉住地址后下载，手动跟随至多 3 次 30x 重定向。"""
    current = url
    async with httpx.AsyncClient(
        timeout=30.0,
        follow_redirects=False,
        trust_env=False,
        transport=_output_transport(allowed_hosts),
    ) as client:
        for hop in range(_OUTPUT_MAX_REDIRECTS + 1):
            parts = urlsplit(current)
            if not _output_url_allowed(parts, allowed_hosts):
                raise CleanroomException(
                    400, "OUTPUT_URL_NOT_ALLOWED", "输出来源未获准"
                )
            hostname = parts.hostname or ""
            pinned_ip = await _resolve_pinned(
                hostname, parts.port or 443, allowed_hosts
            )
            async with client.stream(
                "GET",
                _pinned_target(current, pinned_ip),
                headers={"Host": hostname},
                extensions={"sni_hostname": hostname},
            ) as resp:
                if resp.status_code in _OUTPUT_REDIRECT_CODES:
                    location = resp.headers.get("location")
                    if hop >= _OUTPUT_MAX_REDIRECTS or not location:
                        raise CleanroomException(
                            502, "DOWNLOAD_FAILED", "输出下载失败或发生重定向"
                        )
                    current = urljoin(current, location)
                    continue
                if resp.status_code != 200:
                    raise CleanroomException(
                        502, "DOWNLOAD_FAILED", "输出下载失败或发生重定向"
                    )
                content_buffer = bytearray()
                async for chunk in resp.aiter_bytes():
                    content_buffer.extend(chunk)
                    if len(content_buffer) > registry.MAX_ASSET_BYTES:
                        raise CleanroomException(
                            502, "OUTPUT_TOO_LARGE", "输出超过大小限制"
                        )
                return bytes(content_buffer), resp.headers.get(
                    "content-type"
                ) or "application/octet-stream"
    raise CleanroomException(502, "DOWNLOAD_FAILED", "输出下载失败或发生重定向")
