"""Workflow discovery, upload, canvas, assets, clipboard, settings, and capability routes."""

from __future__ import annotations

import asyncio
import logging
import os
import uuid

from fastapi import APIRouter, Header, Request, status
from fastapi.responses import FileResponse

from gw.core.errors import CleanroomException
from gw.god_workflow import asset_hub_bridge, registry
from gw.god_workflow.clients import PROVIDERS, get_provider
from gw.god_workflow.models import WorkflowSource
from gw.god_workflow.parser import (
    MAX_UPLOAD_BYTES,
    WorkflowParseError,
    parse_upload,
    png_available,
)
from gw.god_workflow.workflow_bundle_service import (
    PROVIDER_ADAPTERS,
    _document_from_bundle,
    _fetch_provider_bundle,
)
from gw.god_workflow.workflow_comfy_service import _require_comfy_admin
from gw.god_workflow.workflow_definition_service import _comfy_endpoint
from gw.god_workflow.workflow_storage_service import (
    _WORKFLOW_MEDIA_TYPES,
    _auth,
    _authorize_workflow_bridge,
    _is_rh_like,
    _json_body,
    _parse_payload,
    _workflow_write_auth,
)

logger = logging.getLogger(__name__)

router = APIRouter()


@router.get("/sources")
def sources(
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    _auth(authorization, x_user_role, False)
    return {
        "sources": [source.value for source in WorkflowSource],
        "data_status": "ok",
        "data_gaps": [],
    }


@router.post("/parse", status_code=status.HTTP_200_OK)
async def parse(
    request: Request,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    _auth(authorization, x_user_role, True)
    payload = await _json_body(request)
    document = _parse_payload(
        payload,
        request.query_params.get("source", "comfyui"),
        request.query_params.get("name", "workflow"),
    )
    return {"workflow": document.as_dict(), "data_status": "ok", "data_gaps": []}


@router.post("/upload", status_code=status.HTTP_200_OK)
async def upload(
    request: Request,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    _auth(authorization, x_user_role, True)
    content_type = request.headers.get("content-type", "").split(";", 1)[0].lower()
    raw = await request.body()
    if content_type == "multipart/form-data":
        try:
            form = await request.form()
            upload_file = form.get("file")
            if upload_file is None or not hasattr(upload_file, "read"):
                raise CleanroomException(
                    400, "INVALID_WORKFLOW_UPLOAD", "multipart 请求缺少 file 字段"
                )
            raw = await upload_file.read()
            content_type = (
                str(
                    getattr(upload_file, "content_type", "")
                    or "application/octet-stream"
                )
                .split(";", 1)[0]
                .lower()
            )
            name = str(getattr(upload_file, "filename", "workflow") or "workflow")
        except CleanroomException:
            raise
        except Exception as exc:
            raise CleanroomException(
                400, "INVALID_WORKFLOW_UPLOAD", "multipart 上传不可读取"
            ) from exc
    else:
        name = request.query_params.get("name", "workflow")
    if len(raw) > MAX_UPLOAD_BYTES:
        raise CleanroomException(
            413, "WORKFLOW_UPLOAD_TOO_LARGE", "上传文件超过大小限制"
        )
    try:
        document = parse_upload(
            raw,
            content_type,
            source=request.query_params.get("source", "comfyui"),
            name=name,
        )
    except WorkflowParseError as exc:
        raise CleanroomException(400, "INVALID_WORKFLOW_UPLOAD", str(exc)) from None
    return {"workflow": document.as_dict(), "data_status": "ok", "data_gaps": []}


@router.post("/providers/{provider}/fetch", status_code=status.HTTP_200_OK)
async def provider_fetch(
    provider: str,
    request: Request,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    """按真实平台协议抓取工作流。

    凭据来自当前主体设置或环境变量回退，解析请求不携带密钥。
    """
    context = _auth(authorization, x_user_role, True)
    if provider not in PROVIDER_ADAPTERS:
        raise CleanroomException(400, "INVALID_PROVIDER", "不支持的工作流平台")
    body = await _json_body(request, allow_empty=True)
    body = body if isinstance(body, dict) else {}
    reference = body.get("workflow_id", body.get("url_or_text"))
    if not isinstance(reference, str) or not reference.strip():
        raise CleanroomException(
            400, "INVALID_PROVIDER_REFERENCE", "必须提供工作流链接或 ID"
        )
    bundle = await _fetch_provider_bundle(provider, reference.strip(), context)
    document = _document_from_bundle(bundle, body.get("name"))
    return {
        "workflow": document.as_dict(),
        "workflow_id": bundle.get("workflow_id"),
        "source_url": bundle.get("source_url"),
        "data_status": "ok",
        "data_gaps": [],
    }


@router.get("/canvas/contract")
def canvas_contract(
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    _auth(authorization, x_user_role, False)
    return {
        "contract": {
            "version": 1,
            "workflow": "normalized WorkflowDocument",
            "export_formats": ["json"],
        },
        "data_status": "ok",
        "data_gaps": [],
    }


@router.post("/canvas/export")
async def canvas_export(
    request: Request,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    _auth(authorization, x_user_role, True)
    body = await _json_body(request)
    payload = body.get("workflow", body) if isinstance(body, dict) else body
    document = _parse_payload(
        payload,
        "canvas",
        body.get("name", "workflow") if isinstance(body, dict) else "workflow",
    )
    exported = document.as_dict()
    return {
        "format": "json",
        "workflow": exported,
        "data_status": "ok",
        "data_gaps": [],
    }


@router.get("/diagnostics")
def diagnostics(
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    _auth(authorization, x_user_role, False)
    providers = {
        provider: {
            "configured": get_provider(provider).configured,
            "status": "available"
            if get_provider(provider).configured
            else "unavailable",
        }
        for provider in PROVIDERS
    }
    return {
        "data_status": "partial",
        "diagnostics": {
            "providers": providers,
            "executor": {
                "status": "unavailable",
                "code": "WORKFLOW_EXECUTOR_UNAVAILABLE",
            },
            "storage": {"status": "available"},
        },
        "data_gaps": ["executor not configured"],
    }


@router.post("/asset-hub/reconcile")
def reconcile_asset_hub(
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    context = _workflow_write_auth(authorization, x_user_role)
    _authorize_workflow_bridge(context)
    return asset_hub_bridge.reconcile_pending(context)


@router.get("/assets")
def workflow_assets(
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    return workflow_assets_compat(authorization, x_user_role)


@router.get("/assets/list")
def workflow_assets_compat(
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    context = _auth(authorization, x_user_role, False)
    items = registry.list_assets(context)
    return {"items": items, "data_status": "ok" if items else "empty", "data_gaps": []}


@router.post("/assets/upload", status_code=status.HTTP_201_CREATED)
async def workflow_asset_upload(
    request: Request,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    context = _auth(authorization, x_user_role, True)
    asset = await registry.store_upload(context, request)
    registration = asset_hub_bridge.register_output_to_asset_hub(asset, context=context)
    return {**asset, **asset_hub_bridge.registration_health(registration)}


@router.get("/assets/{asset_id}/content")
def workflow_asset_content(
    asset_id: str,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    context = _auth(authorization, x_user_role, False)
    try:
        parsed = uuid.UUID(asset_id)
    except (ValueError, AttributeError):
        raise CleanroomException(404, "ASSET_NOT_FOUND", "素材不存在") from None
    resolved = registry.resolve_asset_file(context, str(parsed))
    if resolved is None:
        raise CleanroomException(404, "ASSET_NOT_FOUND", "素材不存在")
    path, item = resolved
    media_type = str(item.get("content_type") or "application/octet-stream")
    if media_type not in _WORKFLOW_MEDIA_TYPES:
        media_type = "application/octet-stream"
    return FileResponse(
        path,
        media_type=media_type,
        filename=item.get("filename") if item.get("media_type") == "document" else None,
        headers={"Cache-Control": "private, no-store"},
    )


@router.get("/clipboard")
def workflow_clipboard(
    request: Request,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    """Per-principal clipboard history.

    ``?text=`` records the caller's current clipboard snapshot so the server keeps
    a real recent list instead of a static empty one; a plain GET only reads.
    """
    context = _auth(authorization, x_user_role, False)
    latest_text = (request.query_params.get("text") or "").strip()
    if latest_text:
        registry.record_clipboard(
            context, [{"text": latest_text, "is_rh_link": _is_rh_like(latest_text)}]
        )
    body = registry.read_clipboard(context)
    body.update({"data_status": "ok" if body["items"] else "empty", "data_gaps": []})
    return body


@router.get("/settings")
def workflow_settings(
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    """Per-principal settings probe; secrets are returned masked only."""
    context = _auth(authorization, x_user_role, False)
    return registry.read_settings(context)


@router.post("/settings")
async def update_workflow_settings(
    request: Request,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    context = _auth(authorization, x_user_role, True)
    body = await _json_body(request)
    if not isinstance(body, dict):
        raise CleanroomException(400, "INVALID_REQUEST", "请求体必须是 JSON 对象")
    if any(key in body for key in ("comfy_root_dir", "comfy_url")):
        _require_comfy_admin(context)
    registry.update_settings(context, body)
    return registry.read_settings(context)


@router.get("/capabilities")
def capabilities(
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    context = _auth(authorization, x_user_role, False)
    providers = {
        provider: ("configured" if get_provider(provider).configured else "unavailable")
        for provider in PROVIDERS
    }
    comfy_configured = bool(_comfy_endpoint(context).base_url)
    executors = {
        "local_comfy": "configured" if comfy_configured else "unavailable",
        "rh_cloud": "configured"
        if registry.credential_value("rh_api_key", context)
        else "unavailable",
    }
    gaps = ["native_host_acceptance_pending", "supplier_acceptance_pending"]
    gaps += [
        name + "_not_configured"
        for name, value in executors.items()
        if value == "unavailable"
    ]
    if not png_available():
        gaps.append("image_metadata_parser_unavailable")
    return {
        "providers": providers,
        "executors": executors,
        "comfy_host": "configured" if comfy_configured else "not_configured",
        "implemented": [
            "parse",
            "upload-json",
            "upload-png-text",
            "upload-webp-exif",
            "provider-fetch-gateway",
            "task-contract",
            "canvas-contract",
            "canvas-export",
            "runtime-isolated-storage",
            "workflow execution and polling",
            "input-upload",
            "asset-registration-recovery",
            "psd-original-download",
            "legacy-rh-link-slot-reparse",
        ],
        "partial": [
            "provider-fetch-gateway",
            "native-comfy-bridge",
            "native-schema-conversion",
        ],
        "todo": [
            "native ComfyUI host acceptance",
            "real supplier acceptance",
            "canvas binary export",
        ],
        "data_status": "partial",
        "data_gaps": gaps,
    }


@router.post("/browse_directory")
async def browse_directory(
    request: Request,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    """调用本地系统对话框选取目录（支持 Windows 原生对话框并返回绝对路径）。"""
    _auth(authorization, x_user_role, False)
    body = {}
    try:
        body = await request.json()
    except Exception:
        body = {}
    initial_dir = body.get("initial_dir", "") if isinstance(body, dict) else ""
    title = (
        body.get("title", "选择本地 ComfyUI 目录")
        if isinstance(body, dict)
        else "选择本地 ComfyUI 目录"
    )

    selected = ""
    try:
        import tkinter
        from tkinter import filedialog

        root = tkinter.Tk()
        root.withdraw()
        root.attributes("-topmost", True)
        raw_res = filedialog.askdirectory(
            initialdir=initial_dir or None, title=title, parent=root
        )
        root.destroy()
        if raw_res:
            selected = str(raw_res).replace("/", "\\")
    except Exception as exc:
        logger.debug("tkinter 目录选择器不可用，尝试降级: %s", exc)

    if not selected and os.name == "nt":

        def _pick_folder_ps() -> str:
            import subprocess

            escaped_title = str(title).replace("'", "''")
            ps_script = (
                "Add-Type -AssemblyName System.Windows.Forms; "
                "$f = New-Object System.Windows.Forms.FolderBrowserDialog; "
                f"$f.Description = '{escaped_title}'; "
            )
            if initial_dir and os.path.exists(initial_dir):
                escaped_init = str(initial_dir).replace("'", "''")
                ps_script += f"$f.SelectedPath = '{escaped_init}'; "
            ps_script += (
                "if ($f.ShowDialog() -eq 'OK') { [Console]::Write($f.SelectedPath) }"
            )
            res = subprocess.run(  # noqa: S603,S607  # 仅在 Windows 本地调用固定系统 powershell 目录选择器
                ["powershell", "-Sta", "-Command", ps_script],  # noqa: S607  # 调用系统 PATH 中的受控本地工具，不启用 shell 解析
                capture_output=True,
                text=True,
                encoding="utf-8",
                errors="replace",
                timeout=30,
            )
            return res.stdout.strip() if res.returncode == 0 and res.stdout.strip() else ""

        try:
            selected = await asyncio.to_thread(_pick_folder_ps)
        except Exception as exc:
            logger.debug("PowerShell 目录选择器执行失败: %s", exc)

    return {"status": "ok", "selected_dir": selected}
