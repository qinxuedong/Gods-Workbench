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

"""素材注册表路由共享辅助函数。"""

from __future__ import annotations

import re
from datetime import UTC, datetime
from typing import Any

from fastapi import Request, Response
from fastapi.responses import FileResponse, StreamingResponse

from gw.asset_registry import repository as repo
from gw.asset_registry.service import (
    default_asset_registry_service,
)
from gw.core.auth import (
    require_authenticated,
    require_edit_access,
    require_governance_access,
)
from gw.core.errors import CleanroomException
from gw.projects_hub.service import (
    default_projects_service,
    owner_key_for_context,
)

MAX_IMPORT_BYTES = 64 * 1024 * 1024

_CROSS_DOMAIN_HOOKS: dict[str, Any] = {}


def configure_cross_domain_hooks(**hooks: Any) -> None:
    """由 API 组合层注入跨域适配钩子，避免 asset_registry 反向依赖 media/god_workflow。"""
    _CROSS_DOMAIN_HOOKS.update(hooks)


def get_cross_domain_hook(name: str) -> Any:
    hook = _CROSS_DOMAIN_HOOKS.get(name)
    if hook is None:
        raise RuntimeError(f"Missing cross-domain hook: {name}")
    return hook


FEATURE_NAMES = {
    "thumbnail": "自动缩略图",
    "video_storyboard": "视频九宫格缩略图",
    "metadata": "元数据解析",
    "fulltext": "全文检索",
    "font": "字体识别",
    "model": "模型识别",
    "index_automation": "索引自动化",
}


def _read_auth(authorization: str | None, x_user_role: str):
    """统一读取权限检查。"""
    return require_authenticated(authorization, x_user_role)


def _edit_auth(authorization: str | None, x_user_role: str):
    """统一编辑权限检查。"""
    return require_edit_access(authorization, x_user_role)


def _governance_auth(authorization: str | None, x_user_role: str):
    """统一治理权限检查。"""
    return require_governance_access(authorization, x_user_role)


def _payload(payload: dict[str, Any] | None) -> dict[str, Any]:
    return payload if isinstance(payload, dict) else {}


def _ids(payload: dict[str, Any], key: str = "asset_ids") -> list[str]:
    value = payload.get(key) or []
    return [str(item) for item in value] if isinstance(value, list) else []


def _version(payload: dict[str, Any], *, required: bool = False) -> int | None:
    raw = payload.get("expected_version")
    if raw is None and not required:
        return None
    if type(raw) is not int or raw < 1:
        raise CleanroomException(400, "INVALID_REQUEST", "expected_version 必须为正整数")
    return raw


def _closure_now() -> str:
    return datetime.now(UTC).isoformat().replace("+00:00", "Z")


def _asset_closure_projection(
    result: dict[str, Any], *, asset_id: str | None = None, operation: str,
    next_action: str | None = None, closure_status: str, version_id: str | None = None,
    failed_scopes: list[str] | None = None,
) -> dict[str, Any]:
    """把既有注册表结果补成 C9 收口投影，不改变原有字段。"""
    entry_id = str(result.get("recycle_entry_id") or result.get("entry_id") or "")
    subject: dict[str, str] = {}
    if asset_id:
        subject["asset_id"] = str(asset_id)
    if version_id:
        subject["version_id"] = str(version_id)
    recovery = {
        "operation": operation,
        "recycle_entry_id": entry_id,
        "state": "completed" if closure_status == "closed" else closure_status,
        "preserved_subjects": [subject] if subject else [],
        "failed_scopes": list(failed_scopes or []),
        "idempotency_key": f"{operation}:{entry_id}" if entry_id else None,
        "occurred_at": _closure_now(),
    }
    return {
        **result,
        "closure_status": closure_status,
        "blocker": None,
        "recovery": recovery,
        "next_action": next_action,
    }


def _recycle_entry_projection(entry: dict[str, Any]) -> dict[str, Any]:
    """为回收站读模型补充稳定资产引用和恢复动作。"""
    if entry.get("closure_status") or entry.get("kind") != "asset":
        return entry
    payload = entry.get("payload") if isinstance(entry.get("payload"), dict) else {}
    asset_id = entry.get("asset_id") or payload.get("asset_id")
    return _asset_closure_projection(
        entry,
        asset_id=str(asset_id) if asset_id else None,
        version_id=payload.get("version_id"),
        operation="recycle",
        closure_status="recovery_required",
        next_action="restore_reference",
    )


def _recycle_asset_subject(entry_id: str) -> tuple[str | None, str | None]:
    """在删除回收条目真正消费前读取其中的稳定资产/版本引用。"""
    entry = repo.state().read().get("recycle_bin", {}).get(entry_id) or {}
    payload = entry.get("payload") if isinstance(entry.get("payload"), dict) else {}
    asset_id = entry.get("asset_id") or payload.get("asset_id")
    return (str(asset_id) if asset_id else None, payload.get("version_id"))


async def _json_body(request: Request) -> dict[str, Any]:
    """宽容读取 JSON 请求体；空体或非对象等价于空字典。"""
    try:
        payload = await request.json()
    except Exception:
        return {}
    return payload if isinstance(payload, dict) else {}


def _ascii_filename(name: str, fallback: str = "export") -> str:
    """HTTP 头只能承载 latin-1；中文名降级为 ASCII 回退名，原始名走 filename*。"""
    clean = "".join(ch for ch in (name or "") if ch not in '\\/:*?"<>|\r\n').strip()
    ascii_only = clean.encode("ascii", "ignore").decode("ascii").strip(" ._-")
    return ascii_only or fallback


def _content_disposition(name: str, fallback: str, suffix: str) -> str:
    """RFC 5987 编码附件名，避免中文名触发 latin-1 头编码错误。"""
    from urllib.parse import quote
    clean = "".join(ch for ch in (name or "") if ch not in '\\/:*?"<>|\r\n').strip() or fallback
    return "attachment; filename=\"{}{}\"; filename*=UTF-8''{}{}".format(
        _ascii_filename(clean, fallback), suffix, quote(clean, safe=""), suffix)


def _pdf_response(asset_ids: list[str], name: str) -> Response:
    """把素材清单导出为合法 PDF 字节流。"""
    content, exported = repo.export_pdf_bundle(asset_ids)
    return Response(
        content=content,
        media_type="application/pdf",
        headers={
            "Content-Disposition": _content_disposition(name, "export", ".pdf"),
            "X-PDF-Exported": str(exported),
            "X-PDF-Skipped": "0",
        },
    )


def _asset_has_provenance(item: dict[str, Any]) -> bool:
    """判定资产是否具备来源链登记（不触发磁盘 sidecar 读取，仅核对内存/主库快照）。"""
    prov = item.get("provenance")
    if isinstance(prov, dict) and prov:
        return True
    asset_id = str(item.get("asset_id") or item.get("id") or "").strip()
    if not asset_id:
        return False
    in_mem = default_asset_registry_service._assets.get(asset_id)
    if isinstance(in_mem, dict):
        mem_prov = in_mem.get("provenance")
        if isinstance(mem_prov, dict) and mem_prov:
            return True
    return False


def _annotate_has_provenance(item: Any) -> Any:
    """为响应中的素材条目附加只读 has_provenance 标记（前端按需请求 /provenance）。"""
    if not isinstance(item, dict):
        return item
    out = dict(item)
    out["has_provenance"] = _asset_has_provenance(out)
    return out


def _annotate_list_has_provenance(payload: Any) -> Any:
    if not isinstance(payload, dict):
        return payload
    out = dict(payload)
    for key in ("items", "assets"):
        if isinstance(out.get(key), list):
            out[key] = [_annotate_has_provenance(entry) for entry in out[key]]
    return out


def _require_asset_project_read_access(
    asset_id: str,
    context: Any,
    requested_project_id: str | None = None,
) -> None:
    """校验项目归属资产的读权限与跨项目边界，拦截未授权与跨项目越权读取。"""
    try:
        record = repo.get_asset(asset_id)
    except CleanroomException as exc:
        if exc.code == "ASSET_NOT_FOUND":
            return
        raise
    bound_projects: list[str] = []
    primary_pid = str(record.get("project_id") or "").strip()
    if primary_pid:
        bound_projects.append(primary_pid)
    for pid in record.get("project_ids") or []:
        clean = str(pid or "").strip()
        if clean and clean not in bound_projects:
            bound_projects.append(clean)
    req_pid = str(requested_project_id or "").strip()
    if req_pid and bound_projects and req_pid not in bound_projects:
        raise CleanroomException(
            403,
            "CROSS_PROJECT_ACCESS_DENIED",
            "禁止跨项目读取其他项目的受管资产",
        )
    if not bound_projects:
        return
    owner_key = None
    role = str(getattr(context, "role", "") or "")
    try:
        owner_key = owner_key_for_context(context)
    except CleanroomException:
        owner_key = None
    for pid in bound_projects:
        try:
            default_projects_service.get_project(pid)
        except CleanroomException:
            continue
        if not default_projects_service.can_read_project(pid, owner_key=owner_key, role=role):
            raise CleanroomException(
                403,
                "PROJECT_ACCESS_DENIED",
                "无权读取该项目下的受管资产",
            )


def _header_safe(value: str) -> str:
    """把展示串降级为 HTTP 头可承载的 latin-1 内容。"""
    return (value or "").encode("ascii", "replace").decode("ascii")


def _media_file_response(path, media_type: str, range_header: str | None, extra_headers=None):
    """流式返回本地媒体，支持单段 Range 且不把完整文件载入内存。"""
    size = path.stat().st_size
    base_headers = {
        "Accept-Ranges": "bytes",
        "Cache-Control": "private",
        "Content-Length": str(size),
        **(extra_headers or {}),
    }
    if range_header is None:
        return FileResponse(path, media_type=media_type, headers=base_headers)

    match = re.fullmatch(r"bytes=(\d*)-(\d*)", range_header.strip(), re.IGNORECASE)
    if (
        not match
        or size == 0
        or (not match.group(1) and not match.group(2))
        or len(match.group(1)) > 20
        or len(match.group(2)) > 20
    ):
        return Response(
            status_code=416,
            headers={
                "Accept-Ranges": "bytes",
                "Cache-Control": "private",
                "Content-Range": f"bytes */{size}",
                **(extra_headers or {}),
            },
        )

    first, last = match.groups()
    if first:
        start = int(first)
        end = min(int(last), size - 1) if last else size - 1
        if start >= size or end < start:
            start = end = -1
    else:
        suffix_length = int(last)
        if suffix_length <= 0:
            start = end = -1
        else:
            start = max(0, size - suffix_length)
            end = size - 1
    if start < 0:
        return Response(
            status_code=416,
            headers={
                "Accept-Ranges": "bytes",
                "Cache-Control": "private",
                "Content-Range": f"bytes */{size}",
                **(extra_headers or {}),
            },
        )

    length = end - start + 1

    def stream_range():
        with path.open("rb") as media_file:
            media_file.seek(start)
            remaining = length
            while remaining:
                chunk = media_file.read(min(256 * 1024, remaining))
                if not chunk:
                    break
                remaining -= len(chunk)
                yield chunk

    return StreamingResponse(
        stream_range(),
        status_code=206,
        media_type=media_type,
        headers={
            "Accept-Ranges": "bytes",
            "Cache-Control": "private",
            "Content-Length": str(length),
            "Content-Range": f"bytes {start}-{end}/{size}",
            **(extra_headers or {}),
        },
    )


def _media_type(path) -> str:
    suffix = path.suffix.lower()
    return {
        ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg",
        ".jxl": "image/jxl",
        ".gif": "image/gif", ".webp": "image/webp", ".bmp": "image/bmp",
        ".svg": "image/svg+xml", ".mp4": "video/mp4", ".webm": "video/webm",
        ".mov": "video/quicktime", ".mp3": "audio/mpeg", ".wav": "audio/wav",
        ".pdf": "application/pdf", ".txt": "text/plain; charset=utf-8",
        # Cube LUT 是纯文本查找表，按文本下发便于预览直接解析。
        ".cube": "text/plain; charset=utf-8",
        # 字体文件按标准字体 MIME 下发，浏览器 FontFace 按同源 URL 加载。
        ".ttf": "font/ttf", ".otf": "font/otf", ".woff": "font/woff",
        ".woff2": "font/woff2", ".ttc": "font/collection", ".otc": "font/collection",
    }.get(suffix, "application/octet-stream")


def _kind_from_name(name: str) -> str:
    """按扩展名判定素材种类；未命中即为 unknown，不猜测。"""
    suffix = "." + name.rsplit(".", 1)[-1].lower() if "." in name else ""
    # 上传的 .cube 与索引扫描同口径登记为 lut，用户 LUT 才能进 LUT 库与预览侧栏。
    if suffix == ".cube":
        return "lut"
    if suffix in {".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp", ".svg", ".tif", ".tiff"}:
        return "image"
    if suffix in {".mp4", ".mov", ".mkv", ".avi", ".webm", ".m4v", ".flv", ".wmv"}:
        return "video"
    if suffix in {".mp3", ".wav", ".flac", ".aac", ".ogg", ".m4a"}:
        return "audio"
    if suffix in {".txt", ".md", ".pdf", ".doc", ".docx", ".xls", ".xlsx", ".csv"}:
        return "document"
    return "unknown"

