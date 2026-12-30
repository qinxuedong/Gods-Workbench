"""ComfyUI host control, local environment probe, and comparison helpers."""

from __future__ import annotations

import json
import os
import re
from typing import Any
from urllib.parse import urlsplit

import httpx

from gw.core.errors import CleanroomException
from gw.god_workflow import registry

#: Explicit, bounded local-ComfyUI probe boundary.
_COMFY_PROBE_TIMEOUT = 5.0
_COMFY_PROBE_MAX_BYTES = 8 * 1024 * 1024

#: ComfyUI 地址配置入口的真实前端路径。
COMFY_SETTINGS_PATH = "/static/pages/workflow.html"

_PENDING_COMFY_COMMAND: dict[str, dict[str, Any]] = {}

_MODEL_SUFFIX = re.compile(r"\.(safetensors|ckpt|pt|pth|bin)$", re.IGNORECASE)


def _require_comfy_admin(context):
    if context.role != "admin":
        raise CleanroomException(403, "FORBIDDEN", "CF 启动配置及启停仅限管理员")


def _comfy_operation(context, action, token=None):
    from .comfy_control import service

    settings = registry.read_settings(context)
    url = str(settings.get("comfy_url") or os.getenv("GW_COMFYUI_URL") or "").strip()
    root = str(settings.get("comfy_root_dir") or os.getenv("GW_COMFYUI_ROOT_DIR") or "")
    principal = registry.principal_digest(context.identity_domain, context.subject)
    if not url:
        return {
            "ok": False,
            "status": "unconfigured",
            "highlight": False,
            "managed": False,
            "can_stop": False,
            "code": "COMFY_HOST_NOT_CONFIGURED",
            "message": "本地 ComfyUI 服务地址未配置",
            "settings_path": COMFY_SETTINGS_PATH,
        }
    return service.operate(action, url, root, principal, token)


def _node_class_ids(document: dict[str, Any]) -> list[str]:
    seen: list[str] = []
    for node in document.get("nodes", []):
        kind = node.get("kind") or node.get("class_type")
        if kind is None:
            continue
        text = str(kind)
        if text not in seen:
            seen.append(text)
    return seen


def _referenced_models(document: dict[str, Any]) -> list[tuple[str, str]]:
    """提取输入、widgets_values 与原始载荷中的模型文件名。"""
    models: list[tuple[str, str]] = []
    seen: set[tuple[str, str]] = set()

    def visit(value: Any, field_name: str) -> None:
        if isinstance(value, str) and _MODEL_SUFFIX.search(value):
            pair = (field_name, value)
            if pair not in seen:
                seen.add(pair)
                models.append(pair)
        elif isinstance(value, (list, tuple)):
            for item in value:
                visit(item, field_name)
        elif isinstance(value, dict):
            for key, item in value.items():
                visit(item, str(key))

    for node in document.get("nodes", []):
        visit(node.get("inputs"), "input")
        visit(node.get("widgets_values"), "widget")
        visit(node.get("raw_payload"), "raw")
    return models


def _comfy_probe_message(
    *,
    missing_nodes: list[str],
    missing_models: list[str],
    local_online: bool,
    unreachable: bool,
) -> str:
    if unreachable:
        return "本地 ComfyUI 未配置或不可达，无法对比本地节点与模型"
    if not missing_nodes and not missing_models:
        return "本地环境已具备该工作流所需的全部节点与模型"
    return "本地环境缺少部分节点或模型，建议改用 RunningHub 云端运行"


def _iter_object_info_options(value: Any):
    """Yield candidate filename strings from one ``/object_info`` input spec."""
    if isinstance(value, str):
        yield value
        return
    if not isinstance(value, (list, tuple)):
        return
    for item in value:
        if isinstance(item, str):
            yield item
        elif isinstance(item, (list, tuple)):
            for nested in item:
                if isinstance(nested, str):
                    yield nested


def _model_present(object_info: dict[str, Any], filename: str) -> bool:
    """True when ``/object_info`` advertises ``filename`` in any enum option."""
    needle = filename.replace("\\", "/").rsplit("/", 1)[-1].casefold()
    for spec in object_info.values():
        if not isinstance(spec, dict):
            continue
        inputs = spec.get("input")
        if not isinstance(inputs, dict):
            continue
        for group in inputs.values():
            if not isinstance(group, dict):
                continue
            for value in group.values():
                for option in _iter_object_info_options(value):
                    if (
                        option.replace("\\", "/").rsplit("/", 1)[-1].casefold()
                        == needle
                    ):
                        return True
    return False


def _probe_comfy_url(object_info_url: str) -> dict[str, Any] | None:
    """GET the configured ``/object_info``; ``None`` when unreachable/invalid."""
    try:
        with httpx.Client(
            timeout=httpx.Timeout(_COMFY_PROBE_TIMEOUT),
            follow_redirects=False,
            trust_env=False,
        ) as client, client.stream(
            "GET", object_info_url, headers={"Accept": "application/json"}
        ) as response:
            if response.status_code != 200:
                return None
            content = bytearray()
            for chunk in response.iter_bytes():
                content.extend(chunk)
                if len(content) > _COMFY_PROBE_MAX_BYTES:
                    return None
            payload = json.loads(content)
    except (httpx.HTTPError, ValueError, UnicodeDecodeError, json.JSONDecodeError):
        return None
    return payload if isinstance(payload, dict) else None


def _offline_compare_result(
    class_ids: list[str],
    models: list[tuple[str, str]],
    *,
    local_configured: bool,
    status_code: str,
    diagnostic_message: str,
) -> dict[str, Any]:
    return {
        "local_online": False,
        "local_configured": local_configured,
        "missing_nodes": class_ids,
        "missing_models": [
            {"model_type": kind, "filename": name} for kind, name in models
        ],
        "installed_nodes_count": 0,
        "required_nodes_count": len(class_ids),
        "installed_models_count": 0,
        "required_models_count": len(models),
        "recommended_target": "rh_cloud",
        "device_name": None,
        "vram_summary": None,
        "status": status_code,
        "diagnostic_message": diagnostic_message,
    }


def _compare_online_payload(
    class_ids: list[str],
    models: list[tuple[str, str]],
    payload: dict[str, Any],
) -> dict[str, Any]:
    if not payload or not class_ids:
        return {
            "local_online": bool(payload),
            "local_configured": True,
            "status": "unknown",
            "missing_nodes": [],
            "missing_models": [],
            "required_nodes_count": len(class_ids),
            "required_models_count": len(models),
            "installed_nodes_count": None,
            "installed_models_count": None,
            "recommended_target": None,
            "diagnostic_message": "节点清单或工作流为空，无法确认环境就绪",
        }
    available = set(payload.keys())
    missing_nodes = [class_id for class_id in class_ids if class_id not in available]
    missing_models = [
        {"model_type": kind, "filename": name}
        for kind, name in models
        if not _model_present(payload, name)
    ]
    return {
        "local_online": True,
        "local_configured": True,
        "missing_nodes": missing_nodes,
        "missing_models": missing_models,
        "installed_nodes_count": len(class_ids) - len(missing_nodes),
        "required_nodes_count": len(class_ids),
        "installed_models_count": len(models) - len(missing_models),
        "required_models_count": len(models),
        "recommended_target": "local_comfy"
        if not missing_nodes and not missing_models
        else "rh_cloud",
        "device_name": None,
        "vram_summary": None,
        "status": "compared",
        "diagnostic_message": _comfy_probe_message(
            missing_nodes=missing_nodes,
            missing_models=[item["filename"] for item in missing_models],
            local_online=True,
            unreachable=False,
        ),
    }


def _compare_local_document(
    document: dict[str, Any], configured_url: str | None = None
) -> dict[str, Any]:
    """Standardized local-comparison shape; ``local_online`` is never guessed."""
    class_ids = _node_class_ids(document)
    models = _referenced_models(document)
    configured = (
        configured_url
        if configured_url is not None
        else os.getenv("GW_COMFYUI_URL", "")
    ).strip()
    unreachable_msg = _comfy_probe_message(
        missing_nodes=class_ids,
        missing_models=[name for _, name in models],
        local_online=False,
        unreachable=True,
    )
    if not configured:
        return _offline_compare_result(
            class_ids,
            models,
            local_configured=False,
            status_code="unconfigured",
            diagnostic_message=unreachable_msg,
        )
    parts = urlsplit(configured)
    if (
        parts.scheme not in ("http", "https")
        or not parts.hostname
        or parts.username
        or parts.password
    ):
        return _offline_compare_result(
            class_ids,
            models,
            local_configured=False,
            status_code="invalid_configuration",
            diagnostic_message="GW_COMFYUI_URL 配置不合法，无法对比本地环境",
        )
    payload = _probe_comfy_url(f"{configured.rstrip('/')}/object_info")
    if payload is None:
        return _offline_compare_result(
            class_ids,
            models,
            local_configured=True,
            status_code="unreachable",
            diagnostic_message=unreachable_msg,
        )
    return _compare_online_payload(class_ids, models, payload)
