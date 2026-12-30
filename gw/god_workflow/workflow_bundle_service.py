"""Provider bundle normalization, promoted parameters, and widget update helpers."""

from __future__ import annotations

import re
from typing import Any

from gw.core.auth import AuthContext
from gw.core.errors import CleanroomException
from gw.god_workflow import platforms, registry
from gw.god_workflow.compiler import compile_prompt
from gw.god_workflow.layout import compute_layout
from gw.god_workflow.parser import (
    build_topology_from_public_detail,
    extract_source_graph,
)
from gw.god_workflow.workflow_storage_service import _parse_payload

#: 可执行真实抓取的平台适配器；其余 provider 仍走通用网关或返回不可用。
PROVIDER_ADAPTERS = ("runninghub", "liblib")


async def _fetch_provider_bundle(
    provider: str, reference: str, context: AuthContext
) -> dict[str, Any]:
    """按平台调用真实抓取通道；读取当前主体的有效凭据。"""
    if provider == "runninghub":
        bundle = await platforms.fetch_runninghub_bundle(
            reference,
            access_token=registry.credential_value("rh_access_token", context),
            api_key=registry.credential_value("rh_api_key", context),
        )
    elif provider == "liblib":
        bundle = await platforms.fetch_liblib_bundle(reference)
    else:
        raise CleanroomException(400, "INVALID_PROVIDER", "不支持的工作流平台")
    return {**bundle, "provider": provider}


class _DocumentView:
    """轻量视图：让调用方继续使用 ``.as_dict()`` 语义而不必改变既有代码。"""

    def __init__(self, payload: dict[str, Any]) -> None:
        self._payload = payload

    def as_dict(self) -> dict[str, Any]:
        return self._payload


def _document_from_bundle(bundle: dict[str, Any], name: str | None = None):
    """把平台 bundle 规范化为 WorkflowDocument。"""
    canvas_json = bundle.get("canvas_json")
    api_json = bundle.get("api_json")
    detail = bundle.get("detail") or {}
    resolved_name = str(name or bundle.get("name") or detail.get("name") or "workflow")

    if isinstance(canvas_json, dict) and canvas_json:
        document = _parse_payload(canvas_json, "canvas", resolved_name)
    elif isinstance(api_json, dict) and api_json:
        document = _parse_payload(api_json, "comfyui", resolved_name)
    elif isinstance(detail, dict) and detail:
        try:
            source_graph = extract_source_graph(detail)
            synthesized = (
                source_graph
                if source_graph is not None
                else build_topology_from_public_detail(detail)
            )
            document = _parse_payload(
                synthesized,
                "canvas" if isinstance(synthesized.get("nodes"), list) else "comfyui",
                resolved_name,
            )
        except Exception as exc:
            raise CleanroomException(
                502,
                "WORKFLOW_PROVIDER_INVALID_RESPONSE",
                f"从公开元数据重建工作流失败：{exc}",
            ) from None
    else:
        raise CleanroomException(
            502, "WORKFLOW_PROVIDER_INVALID_RESPONSE", "平台未返回可解析的工作流数据"
        )

    document_as_dict = document.as_dict()
    nodes = document_as_dict.get("nodes", [])
    has_meaningful_positions = any(
        isinstance(n.get("position"), dict)
        and (n["position"].get("x", 0) != 0 or n["position"].get("y", 0) != 0)
        for n in nodes
    )
    if not has_meaningful_positions and nodes:
        positions = compute_layout(nodes, document_as_dict.get("connections", []))
        for n in nodes:
            nid = str(n.get("id"))
            if nid in positions:
                coord = positions[nid]
                pos = n.get("position")
                if not isinstance(pos, dict):
                    pos = {}
                pos["x"] = coord[0]
                pos["y"] = coord[1]
                n["position"] = pos

    source_url = bundle.get("source_url")
    if isinstance(source_url, str) and source_url:
        metadata = dict(document_as_dict.get("metadata") or {})
        metadata["source_url"] = source_url
        document_as_dict["metadata"] = metadata
    if bundle.get("workflow_id"):
        document_as_dict["external_workflow_id"] = str(bundle["workflow_id"])
        if bundle.get("provider"):
            document_as_dict["external_provider"] = bundle["provider"]
    return _DocumentView(document_as_dict)


def _public_preview_from_bundle(bundle: dict[str, Any]) -> dict[str, Any] | None:
    """无原图时只展示公开清单，不生成节点实例、参数或可执行文档。"""
    if (
        bundle.get("provider") != "runninghub"
        or bundle.get("canvas_json")
        or bundle.get("api_json")
    ):
        return None
    detail = bundle.get("detail")
    if not isinstance(detail, dict) or extract_source_graph(detail) is not None:
        return None

    def names(key):
        values = detail.get(key)
        if not isinstance(values, list):
            return []
        return list(
            dict.fromkeys(
                value.strip()[:512]
                for value in values[:500]
                if isinstance(value, str) and value.strip()
            )
        )

    node_types = list(dict.fromkeys(names("primitiveNodes") + names("customNodes")))
    models = names("usedModels")
    if not node_types and not models:
        return None
    count = detail.get("nodeCount")
    return {
        "data_completeness": "public_metadata_only",
        "data_status": "preview",
        "data_gaps": ["original_workflow_graph"],
        "public_preview": {
            "workflow_id": str(bundle.get("workflow_id") or ""),
            "name": str(detail.get("name") or "RunningHub 公开信息")[:512],
            "source_url": str(bundle.get("source_url") or ""),
            "node_types": node_types,
            "models": models,
            "published_node_count": count
            if type(count) is int and count >= 0
            else None,
            "message": "公开信息预览：缺少原始拓扑、连线和参数，不能执行或导出为工作流。请配置 RH 登录 Token/API Key，或导入原始工作流 JSON。",
        },
    }


def _apply_widget_update(node: dict[str, Any], update: dict[str, Any]) -> None:
    """Apply one widget update to a stored node, mirroring frontend semantics."""
    field = str(update.get("field_name"))
    has_value = "value" in update
    value = update.get("value")
    promoted = update.get("promoted")
    widgets = node.get("widgets")
    positional = re.fullmatch(r"widget_(\d+)", field)
    old_value = (
        widgets[int(positional[1])]
        if positional
        and isinstance(widgets, list)
        and int(positional[1]) < len(widgets)
        else node.get("inputs", {}).get(field)
    )
    if update.get("asset_id"):
        node.setdefault("metadata", {}).setdefault("input_assets", {})[field] = str(
            update["asset_id"]
        )
    elif has_value and value != old_value:
        node.get("metadata", {}).get("input_assets", {}).pop(field, None)
    if positional and isinstance(widgets, list):
        index = int(positional[1])
        if index >= len(widgets):
            raise CleanroomException(400, "INVALID_REQUEST", "原生节点参数序号不存在")
        if has_value:
            widgets[index] = value
        if promoted is not None:
            node.setdefault("metadata", {}).setdefault("widget_promotions", {})[
                field
            ] = bool(promoted)
        return
    node.setdefault("inputs", {})[field] = (
        value if has_value else node.get("inputs", {}).get(field)
    )

    if isinstance(widgets, list):
        for widget in widgets:
            if not isinstance(widget, dict) or widget.get("name") != field:
                continue
            if has_value:
                widget["value"] = value
            if promoted is not None:
                widget["promoted"] = bool(promoted)
            return
        entry: dict[str, Any] = {"name": field}
        if has_value:
            entry["value"] = value
        if promoted is not None:
            entry["promoted"] = bool(promoted)
        widgets.append(entry)
        return
    if isinstance(widgets, dict) and field in widgets:
        current = widgets[field]
        if isinstance(current, dict):
            if has_value:
                current["value"] = value
            if promoted is not None:
                current["promoted"] = bool(promoted)
        elif has_value:
            widgets[field] = value
        return
    if promoted is not None or has_value:
        entry = {"name": field}
        if has_value:
            entry["value"] = value
        if promoted is not None:
            entry["promoted"] = bool(promoted)
        node["widgets"] = [entry]


def _promoted_params(document: dict[str, Any]) -> list[dict[str, Any]]:
    """Every promoted ``(node, field)`` pair, in stable document order."""
    params: list[dict[str, Any]] = []
    for node in document.get("nodes", []):
        node_id = str(node.get("id"))
        widgets = node.get("widgets")
        if not isinstance(widgets, list):
            continue
        for field, promoted in (
            node.get("metadata", {}).get("widget_promotions", {}).items()
        ):
            if promoted and re.fullmatch(r"widget_\d+", field):
                index = int(field.split("_")[1])
                if index < len(widgets):
                    params.append(
                        {
                            "node_id": node_id,
                            "field_name": field,
                            "field_value": widgets[index],
                            "class_type": node.get("kind"),
                            "node_title": node.get("title"),
                            "value_type": None,
                        }
                    )
        for widget in widgets:
            if not isinstance(widget, dict) or not widget.get("promoted"):
                continue
            params.append(
                {
                    "node_id": node_id,
                    "field_name": str(widget.get("name")),
                    "field_value": widget.get("value"),
                    "class_type": node.get("kind"),
                    "node_title": node.get("title"),
                    "value_type": widget.get("value_type", widget.get("field_type")),
                }
            )
    return params


def _node_info_list(
    document: dict[str, Any], params: list[dict[str, Any]] | None = None
) -> list[dict[str, Any]]:
    """RunningHub-style parameter list: ``nodeId``/``fieldName``/``fieldValue``."""
    selected = params if params is not None else _promoted_params(document)
    return [
        {
            "nodeId": str(item["node_id"]),
            "fieldName": str(item["field_name"]),
            "fieldValue": item.get("field_value"),
        }
        for item in selected
    ]


def _api_prompt_payload(document: dict[str, Any]) -> dict[str, Any]:
    """ComfyUI API-format prompt map: ``{node_id: {class_type, inputs}}``."""
    return compile_prompt(document, document.get("metadata", {}).get("node_schemas"))
