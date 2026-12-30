"""ComfyUI endpoint resolution, native node schema cache, and binding migration."""

from __future__ import annotations

import hashlib
import json
import time
from copy import deepcopy
from pathlib import Path

from gw.core.auth import AuthContext
from gw.core.errors import CleanroomException
from gw.god_workflow import comfy_executor, registry
from gw.god_workflow.compiler import compile_prompt
from gw.god_workflow.workflow_comfy_service import _comfy_operation, _node_class_ids
from gw.god_workflow.workflow_storage_service import (
    _STORAGE_LOCK,
    _atomic_write,
    _principal_root,
)


def _comfy_endpoint(context: AuthContext, task: dict | None = None):
    snapshot = (task or {}).get("executor_snapshot")
    fallback = comfy_executor.get_endpoint()
    if isinstance(snapshot, dict) and "base_url" in snapshot:
        return comfy_executor.ComfyEndpoint(
            snapshot["base_url"], snapshot.get("timeout", fallback.timeout)
        )
    settings = registry.read_settings(context)
    return comfy_executor.ComfyEndpoint(
        str(settings.get("comfy_url") or fallback.base_url).strip(), fallback.timeout
    )


async def _comfy_call(context: AuthContext, method, *args, task=None, **kwargs):
    with comfy_executor.using_endpoint(_comfy_endpoint(context, task)):
        return await method(*args, **kwargs)


async def _native_schemas(
    context: AuthContext, document: dict, *, for_bindings: bool = False
) -> dict:
    """只有缺少 API 图字段映射时才读取当前主体配置的真实节点 Schema。"""
    schemas = deepcopy(document.get("metadata", {}).get("node_schemas") or {})
    missing = {
        node.get("kind") or node.get("class_type")
        for node in document.get("nodes", [])
        if (
            (
                not isinstance((node.get("raw_payload") or {}).get("inputs"), list)
                and any(
                    not isinstance(value, (list, tuple))
                    for value in (node.get("inputs") or {}).values()
                )
            )
            or (
                for_bindings
                and node.get("metadata", {}).get("input_assets")
                and node.get("widgets")
            )
        )
        and not isinstance(
            schemas.get(node.get("kind") or node.get("class_type")), dict
        )
    }
    if missing:
        if not _comfy_endpoint(context).configured:
            raise CleanroomException(
                422,
                "NODE_SCHEMA_REQUIRED",
                "API 图转原生图需要真实节点 Schema，请先配置并连接 ComfyUI",
            )
        probe = await _comfy_call(context, comfy_executor.probe)
        schemas.update(probe.get("object_info") or {})
        if any(not isinstance(schemas.get(kind), dict) for kind in missing):
            raise CleanroomException(
                422,
                "NODE_SCHEMA_REQUIRED",
                "未取得所需节点的真实 Schema，原文档及素材绑定保持不变",
            )
    return schemas


def _native_definition_gaps(document: dict) -> list[str]:
    """原生参数值可以原样读取；参数定义仅认文件已有真实 Schema 或宿主定义。"""
    schemas = document.get("metadata", {}).get("node_schemas") or {}
    return sorted(
        {
            node.get("kind") or node.get("class_type")
            for node in document.get("nodes", [])
            if (node.get("kind") or node.get("class_type"))
            not in {"Note", "MarkdownNote"}
            and isinstance((node.get("raw_payload") or {}).get("inputs"), list)
            and isinstance(node.get("widgets"), list)
            and node["widgets"]
            and not isinstance(
                schemas.get(node.get("kind") or node.get("class_type")), dict
            )
        }
    )


def _definition_cache_path(context: AuthContext) -> Path:
    endpoint = _comfy_endpoint(context).base_url
    return (
        _principal_root(context)
        / "node-definitions"
        / (hashlib.sha256(endpoint.encode()).hexdigest() + ".json")
    )


async def _resolve_definitions_in_workbench(
    context: AuthContext, document: dict
) -> bool:
    """先用主体/端点隔离的已验证缓存；在线时直接查定义，不打开或启动宿主。"""
    if not _native_definition_gaps(document):
        try:
            compile_prompt(document, document.get("metadata", {}).get("node_schemas"))
            return False
        except CleanroomException:
            return True
    schemas = deepcopy(document.get("metadata", {}).get("node_schemas") or {})
    path = _definition_cache_path(context)
    try:
        cached = json.loads(path.read_text(encoding="utf-8")) if path.is_file() else {}
    except (OSError, ValueError):
        cached = {}
    if (
        isinstance(cached, dict)
        and cached.get("source") == "comfyui_object_info"
        and isinstance(cached.get("schemas"), dict)
    ):
        schemas.update(
            {
                kind: deepcopy(schema)
                for kind, schema in cached["schemas"].items()
                if isinstance(schema, dict)
            }
        )
        document.setdefault("metadata", {})["schema_source"] = "verified_cache"
    document.setdefault("metadata", {})["node_schemas"] = schemas
    if _native_definition_gaps(document) and _comfy_endpoint(context).configured:
        control = _comfy_operation(context, "status")
        if control.get("highlight"):
            try:
                probe = await _comfy_call(context, comfy_executor.probe)
            except CleanroomException:
                return True
            actual = probe.get("object_info") or {}
            if probe.get("online") and isinstance(actual, dict):
                schemas.update(
                    {
                        kind: deepcopy(schema)
                        for kind, schema in actual.items()
                        if isinstance(schema, dict)
                    }
                )
                document["metadata"]["node_schemas"] = {
                    kind: schemas[kind]
                    for kind in _node_class_ids(document)
                    if kind in schemas
                }
                document["metadata"]["schema_source"] = "comfyui_object_info"
                with _STORAGE_LOCK:
                    _atomic_write(
                        path,
                        {
                            "source": "comfyui_object_info",
                            "schemas": schemas,
                            "observed_at": time.time(),
                        },
                    )
    if _native_definition_gaps(document):
        return True
    try:
        compile_prompt(document, schemas)
    except CleanroomException:
        return True
    return False


def _preserve_native_bindings(current: dict, stored: dict, schemas: dict) -> None:
    """宿主元数据不建立素材权限；只迁移同节点、同字段且值未改变的原绑定。"""
    original_nodes = {str(node["id"]): node for node in current.get("nodes", [])}
    for node in stored.get("nodes", []):
        metadata = node.setdefault("metadata", {})
        metadata.pop("input_assets", None)
        original = original_nodes.get(str(node["id"]))
        if not original or original.get("kind") != node.get("kind"):
            continue
        bindings = original.get("metadata", {}).get("input_assets") or {}
        if not bindings:
            continue
        old_maps = {}
        new_maps = {}
        old_prompt = compile_prompt({"nodes": [original]}, schemas, field_maps=old_maps)
        new_prompt = compile_prompt({"nodes": [node]}, schemas, field_maps=new_maps)
        if str(original["id"]) not in old_prompt or str(node["id"]) not in new_prompt:
            raise CleanroomException(
                422,
                "UNSUPPORTED_WIDGET_MAPPING",
                "不能确认原生回存的素材字段，原文档保持不变",
            )
        old_inputs = old_prompt[str(original["id"])]["inputs"]
        new_inputs = new_prompt[str(node["id"])]["inputs"]
        connected_fields = set()
        for link in stored.get("connections", []):
            if str(link["target"]) != str(node["id"]):
                continue
            field = str(link.get("target_slot") or "0")
            ports = (node.get("raw_payload") or {}).get("inputs")
            if field.isdigit() and isinstance(ports, list):
                slot = int(field)
                if slot >= len(ports) or not ports[slot].get("name"):
                    raise CleanroomException(
                        422, "INVALID_WORKFLOW", "原生回存的输入槽位无效"
                    )
                field = ports[slot]["name"]
            connected_fields.add(field)
        for field, asset_id in bindings.items():
            actual_field = old_maps[str(original["id"])].get(field, field)
            if actual_field in connected_fields:
                continue
            if actual_field not in old_inputs or actual_field not in new_inputs:
                raise CleanroomException(
                    422,
                    "UNSUPPORTED_WIDGET_MAPPING",
                    "原生图遗漏已绑定素材的参数，原文档保持不变",
                )
            if old_inputs[actual_field] == new_inputs[actual_field]:
                saved_field = next(
                    (
                        name
                        for name, actual in new_maps[str(node["id"])].items()
                        if actual == actual_field
                    ),
                    actual_field,
                )
                metadata.setdefault("input_assets", {})[saved_field] = asset_id
