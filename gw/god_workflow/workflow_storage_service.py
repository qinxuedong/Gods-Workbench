"""Workflow storage, authorization, folder tree, and document parsing helpers."""

from __future__ import annotations

import json
import os
import re
import tempfile
import uuid
from copy import deepcopy
from pathlib import Path
from typing import Any

from fastapi import Request

from gw.core.auth import (
    EDIT_ROLES,
    AuthContext,
    require_authenticated,
    require_edit_access,
)
from gw.core.errors import CleanroomException, VersionConflictException
from gw.core.runtime_paths import RuntimePathError, resolve_runtime_paths
from gw.god_workflow import registry
from gw.god_workflow.layout import compute_layout
from gw.god_workflow.legacy_reparse import legacy_reparse_state
from gw.god_workflow.parser import WorkflowParseError, _api_link, parse_workflow

_PRIVATE_METADATA_NAMES = frozenset({"settings", "clipboard", "assets"})

#: Media types the asset boundary is willing to serve back.
_WORKFLOW_MEDIA_TYPES = {
    "image/png",
    "image/jpeg",
    "image/jpg",
    "image/webp",
    "image/gif",
    "image/bmp",
    "video/mp4",
    "video/quicktime",
    "video/webm",
    "video/x-matroska",
}

_STORAGE_LOCK = registry._STORAGE_LOCK


def _workflow_root() -> Path:
    try:
        root = resolve_runtime_paths().data_root / "workflow"
    except RuntimePathError as exc:
        raise CleanroomException(400, exc.code, str(exc)) from None
    root.mkdir(parents=True, exist_ok=True)
    return root


def _auth(authorization: str | None, role: str, write: bool) -> AuthContext:
    return (
        require_edit_access(authorization, role)
        if write
        else require_authenticated(authorization, role)
    )


def _workflow_write_auth(authorization: str | None, role: str) -> AuthContext:
    """认证工作流写入，并把只读项目资源按隐藏资源处理。"""
    context = require_authenticated(authorization, role)
    if context.role not in EDIT_ROLES:
        raise CleanroomException(404, "WORKFLOW_NOT_FOUND", "工作流不存在")
    return context


def _principal_root(context: AuthContext) -> Path:
    root = _workflow_root() / registry.principal_digest(
        context.identity_domain, context.subject
    )
    root.mkdir(parents=True, exist_ok=True)
    return root


def _path(context: AuthContext, workflow_id: str) -> Path:
    return _principal_root(context) / _workflow_filename(workflow_id)


def _workflow_filename(workflow_id: str) -> str:
    """生成规范存储文件名，不创建主体目录。"""
    try:
        parsed = uuid.UUID(workflow_id)
        filename = f"{parsed}.json"
    except (ValueError, AttributeError):
        cleaned = re.sub(r"[^a-zA-Z0-9_\-]", "", str(workflow_id or ""))
        if not cleaned or cleaned.casefold() in _PRIVATE_METADATA_NAMES:
            raise CleanroomException(
                404, "WORKFLOW_NOT_FOUND", "工作流不存在"
            ) from None
        filename = f"{cleaned}.json"
    return filename


def _folder_root(context: AuthContext) -> Path:
    root = _principal_root(context) / "folders"
    root.mkdir(parents=True, exist_ok=True)
    return root


def _folder_path(context: AuthContext, folder_id: str) -> Path:
    try:
        parsed = uuid.UUID(folder_id)
    except (ValueError, AttributeError):
        raise CleanroomException(404, "FOLDER_NOT_FOUND", "目录不存在") from None
    return _folder_root(context) / f"{parsed}.json"


def _load_folder(context: AuthContext, folder_id: str) -> dict[str, Any]:
    path = _folder_path(context, folder_id)
    if not path.is_file():
        raise CleanroomException(404, "FOLDER_NOT_FOUND", "目录不存在")
    return _load(path)


def _folder_revision(body: dict[str, Any], request: Request) -> int:
    expected = body.get(
        "expected_revision", request.query_params.get("expected_revision")
    )
    return _expected_version(expected)


def _check_folder_revision(folder: dict[str, Any], expected: int) -> None:
    current = int(folder.get("revision", 1))
    if expected != current:
        raise VersionConflictException(
            expected, current, "expected_revision 与当前目录 revision 不一致"
        )


def _folder_tree(context: AuthContext) -> list[dict[str, Any]]:
    folders = []
    for path in sorted(_folder_root(context).glob("*.json")):
        try:
            folders.append(_load(path))
        except CleanroomException:
            continue
    by_parent: dict[str | None, list[dict[str, Any]]] = {}
    for item in folders:
        by_parent.setdefault(item.get("parent_id"), []).append({**item, "children": []})

    def build(parent: str | None) -> list[dict[str, Any]]:
        result = by_parent.get(parent, [])
        for item in result:
            item["children"] = build(item["folder_id"])
        return result

    return build(None)


def _folder_has_document(context: AuthContext, folder_id: str) -> bool:
    return any(
        document.get("folder_id") == folder_id
        for _, document in _stored_document_items(context)
    )


def _atomic_write(path: Path, payload: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, temp_name = tempfile.mkstemp(
        prefix=f".{path.stem}.", suffix=".tmp", dir=path.parent
    )
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as stream:
            json.dump(payload, stream, ensure_ascii=False, indent=2)
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(temp_name, path)
    finally:
        if os.path.exists(temp_name):
            os.unlink(temp_name)


def _load(path: Path) -> dict[str, Any]:
    if not path.is_file():
        raise CleanroomException(404, "WORKFLOW_NOT_FOUND", "工作流不存在")
    try:
        document = json.loads(path.read_text(encoding="utf-8"))
        # 旧本地导入把原生格式0.4转成CAS 0；只兼容这一已确证形状，读取不落盘。
        if (
            isinstance(document, dict)
            and type(document.get("version")) is int
            and document["version"] == 0
            and document.get("source_type") == "local_file"
            and document.get("source") == "canvas"
            and isinstance(document.get("metadata"), dict)
            and document["metadata"].get("version") == 0.4
            and isinstance(document.get("raw_payload"), dict)
            and document["raw_payload"].get("version") == 0.4
            and isinstance(document["raw_payload"].get("nodes"), list)
        ):
            document["version"] = 1
        return document
    except (OSError, json.JSONDecodeError) as exc:
        raise CleanroomException(
            500, "WORKFLOW_STORAGE_ERROR", "工作流存储内容不可读取"
        ) from exc


def _workflow_project_id(document: dict[str, Any]) -> str | None:
    if not isinstance(document, dict):
        return None
    metadata = document.get("metadata")
    source_context = (
        metadata.get("source_context") if isinstance(metadata, dict) else None
    )
    project_id = (
        source_context.get("project_id") if isinstance(source_context, dict) else None
    )
    return project_id if isinstance(project_id, str) and project_id else None


def _workflow_not_found() -> CleanroomException:
    return CleanroomException(404, "WORKFLOW_NOT_FOUND", "工作流不存在")


def _authorize_workflow_document(
    context: AuthContext, path: Path, document: dict[str, Any], *, write: bool
) -> None:
    """定位工作流后应用项目权限。

    无项目上下文的旧文档仍只对所属主体可见；绑定项目后统一遵守项目读写策略。
    """
    project_id = _workflow_project_id(document)
    own_root = registry.principal_digest(context.identity_domain, context.subject)
    if write and context.role not in EDIT_ROLES:
        raise _workflow_not_found()
    if project_id is None:
        if path.parent.name != own_root:
            raise _workflow_not_found()
        return

    from gw.projects_hub import service as projects

    if write:
        projects.require_project_write_context(project_id, context)
        return
    try:
        projects.default_projects_service.get_readable_project(project_id, context)
    except CleanroomException as exc:
        # Resource visibility is fail-closed: an inaccessible project-bound
        # workflow must not reveal whether the workflow or project exists.
        if exc.status_code in (403, 404):
            raise _workflow_not_found() from None
        raise


def _resolve_workflow(
    context: AuthContext, workflow_id: str, *, write: bool
) -> tuple[Path, dict[str, Any]]:
    """在所属主体目录或可读项目目录中解析工作流。"""
    filename = _workflow_filename(workflow_id)
    own_root = _principal_root(context)
    candidates = [own_root / filename]
    workflow_root = _workflow_root()
    if workflow_root.is_dir():
        for principal_root in sorted(
            workflow_root.iterdir(), key=lambda item: item.name
        ):
            if not principal_root.is_dir() or principal_root == own_root:
                continue
            candidate = principal_root / filename
            if candidate.is_file():
                candidates.append(candidate)

    for path in candidates:
        if not path.is_file():
            continue
        try:
            document = _load(path)
            _authorize_workflow_document(context, path, document, write=write)
        except CleanroomException as exc:
            if exc.status_code == 403 and write and exc.code == "PROJECT_READ_ONLY":
                raise
            if exc.status_code in (403, 404) and exc.code in {
                "WORKFLOW_NOT_FOUND",
                "PROJECT_NOT_FOUND",
                "PROJECT_READ_FORBIDDEN",
            }:
                continue
            raise
        return path, document
    raise _workflow_not_found()


def _authorize_workflow_bridge(context: AuthContext) -> None:
    """要求至少存在一个当前主体可写的项目绑定工作流。"""
    workflow_root = _workflow_root()
    if not workflow_root.is_dir():
        raise _workflow_not_found()
    for principal_root in sorted(workflow_root.iterdir(), key=lambda item: item.name):
        if not principal_root.is_dir():
            continue
        for path in sorted(principal_root.glob("*.json")):
            if path.stem.casefold() in _PRIVATE_METADATA_NAMES:
                continue
            try:
                document = _load(path)
            except CleanroomException:
                continue
            if _workflow_project_id(document) is None:
                continue
            try:
                _authorize_workflow_document(context, path, document, write=True)
            except CleanroomException as exc:
                if exc.status_code == 403 and exc.code == "PROJECT_READ_ONLY":
                    raise
                if exc.status_code in (403, 404):
                    continue
                raise
            return
    # 旧版无项目上下文的文档只允许当前主体通过待处理回执重试桥接；
    # 没有回执时仍按项目资源隐藏规则返回 404。
    pending_root = _principal_root(context) / "asset-hub-pending"
    if any(pending_root.glob("*.json")):
        return
    raise _workflow_not_found()


def _stored_document_items(context: AuthContext):
    """遍历当前主体及其可读项目中的真实工作流文档。"""
    workflow_root = _workflow_root()
    if not workflow_root.is_dir():
        return
    for principal_root in sorted(workflow_root.iterdir(), key=lambda item: item.name):
        if not principal_root.is_dir():
            continue
        for path in sorted(principal_root.glob("*.json")):
            if path.stem.casefold() in _PRIVATE_METADATA_NAMES:
                continue
            try:
                document = _load(path)
                _authorize_workflow_document(context, path, document, write=False)
            except CleanroomException as exc:
                if exc.status_code in (403, 404):
                    continue
                raise
            if isinstance(document, dict) and isinstance(document.get("nodes"), list):
                yield path, document


def _reparse_flags(document: dict[str, Any]) -> dict[str, Any]:
    """读取时动态判定过期标记；只随响应透出，绝不写回存储。"""
    needs, reason = legacy_reparse_state(document)
    return {"needs_reparse": needs, "reparse_reason": reason}


def _summary(document: dict[str, Any], workflow_id: str) -> dict[str, Any]:
    st = document.get("source_type") or document.get("source")
    return {
        "workflow_id": workflow_id,
        "name": document.get("name", "workflow"),
        "source": document.get("source"),
        "source_type": st,
        "source_url": document.get("source_url"),
        "folder_id": document.get("folder_id") or "parsed_default",
        "version": document.get("version", 1),
        "node_count": len(document.get("nodes", [])),
        "connection_count": len(document.get("connections", [])),
        "can_run_locally": bool(
            document.get("env_diff", {}).get("can_run_locally", False)
        ),
        **_reparse_flags(document),
        "document": {
            "workflow_id": workflow_id,
            "name": document.get("name", "workflow"),
            "source": document.get("source"),
            "source_type": st,
            "source_url": document.get("source_url"),
            "folder_id": document.get("folder_id") or "parsed_default",
            "version": document.get("version", 1),
            "node_count": len(document.get("nodes", [])),
            "connection_count": len(document.get("connections", [])),
            **_reparse_flags(document),
        },
    }


def _expected_version(value):
    if type(value) is int and value > 0:
        return value
    if (
        isinstance(value, str)
        and value.isascii()
        and value.isdecimal()
        and int(value) > 0
    ):
        return int(value)
    raise CleanroomException(400, "INVALID_VERSION", "expected_version 必须为正整数")


def _source_context(context, value):
    """只引用当前主体仍有权访问的项目/画布，并记录实际版本。"""
    if not isinstance(value, dict):
        raise CleanroomException(400, "INVALID_REQUEST", "来源上下文必须为对象")
    project_id, canvas_id = value.get("project_id"), value.get("canvas_id")
    if project_id is None and canvas_id is None:
        return {}
    if not isinstance(project_id, str) or not project_id:
        raise CleanroomException(
            400, "INVALID_REQUEST", "画布来源必须同时指定 project_id"
        )
    from gw.projects_hub import service as projects

    try:
        project = projects.require_project_write_context(project_id, context)
    except CleanroomException as exc:
        if exc.status_code == 403 and canvas_id is None:
            raise CleanroomException(
                404, "PROJECT_NOT_FOUND", "来源项目不可访问"
            ) from None
        raise
    if (
        value.get("project_version") is not None
        and _expected_version(value["project_version"]) != project.version
    ):
        raise VersionConflictException(value["project_version"], project.version)
    result = {"project_id": project_id, "project_version": project.version}
    if canvas_id is not None:
        if not isinstance(canvas_id, str) or not canvas_id:
            raise CleanroomException(400, "INVALID_REQUEST", "canvas_id 无效")
        from gw.god_canvas.service import default_god_canvas_service

        canvas = default_god_canvas_service.get_canvas(canvas_id)
        if (
            canvas.project_id != project_id
            or getattr(canvas, "archived_at", None)
            or getattr(canvas, "deleted_at", None)
        ):
            raise CleanroomException(404, "CANVAS_NOT_FOUND", "来源画布不可访问")
        if (
            value.get("canvas_version") is not None
            and _expected_version(value["canvas_version"]) != canvas.version
        ):
            raise VersionConflictException(value["canvas_version"], canvas.version)
        result.update({"canvas_id": canvas_id, "canvas_version": canvas.version})
    return result


async def _json_body(request: Request, *, allow_empty: bool = False) -> Any:
    try:
        raw = await request.body()
        if allow_empty and not raw.strip():
            return {}
        return json.loads(raw)
    except (json.JSONDecodeError, UnicodeDecodeError, ValueError):
        raise CleanroomException(
            400, "INVALID_REQUEST", "请求体必须是有效 JSON"
        ) from None


def _parse_payload(request_payload: Any, source: str, name: str):
    try:
        parsed = parse_workflow(request_payload, source=source, name=name)
        if isinstance(parsed.metadata, dict):
            parsed.metadata.pop("resolved_api", None)
        return parsed
    except WorkflowParseError as exc:
        raise CleanroomException(400, "INVALID_WORKFLOW", str(exc)) from None


def _workflow_versions_root(
    context: AuthContext, workflow_id: str, *, document_path: Path | None = None
) -> Path:
    """历史版本目录：与文档同主体隔离；子目录不参与文档枚举（仅遍历顶层 *.json）。"""
    base = (
        document_path.parent if document_path is not None else _principal_root(context)
    )
    return (
        base
        / "workflow_versions"
        / _workflow_filename(workflow_id).removesuffix(".json")
    )


def _merge_user_node_data(nodes: Any, previous_nodes: Any) -> None:
    """把旧文档的用户态数据按 (id, kind) 合并回重解析出的新节点。"""
    if not isinstance(nodes, list) or not isinstance(previous_nodes, list):
        return
    previous: dict[tuple[str, str], dict[str, Any]] = {}
    for old in previous_nodes:
        if isinstance(old, dict):
            previous.setdefault((str(old.get("id")), str(old.get("kind"))), old)
    for node in nodes:
        if not isinstance(node, dict):
            continue
        old = previous.get((str(node.get("id")), str(node.get("kind"))))
        if old is None:
            continue
        old_position = old.get("position")
        if isinstance(old_position, dict):
            node["position"] = deepcopy(old_position)
        new_inputs, old_inputs = node.get("inputs"), old.get("inputs")
        if isinstance(new_inputs, dict) and isinstance(old_inputs, dict):
            for name, value in old_inputs.items():
                if _api_link(value) is not None or name not in new_inputs:
                    continue
                if _api_link(new_inputs[name]) is None:
                    new_inputs[name] = deepcopy(value)
        old_widgets = old.get("widgets")
        if isinstance(old_widgets, list):
            if not isinstance(node.get("widgets"), list):
                node["widgets"] = deepcopy(old_widgets)
            else:
                named = {
                    widget.get("name"): widget
                    for widget in old_widgets
                    if isinstance(widget, dict) and isinstance(widget.get("name"), str)
                }
                for widget in node["widgets"]:
                    old_widget = (
                        named.get(widget.get("name"))
                        if isinstance(widget, dict)
                        else None
                    )
                    if old_widget is None:
                        continue
                    if "value" in old_widget:
                        widget["value"] = deepcopy(old_widget["value"])
                    if "promoted" in old_widget:
                        widget["promoted"] = bool(old_widget["promoted"])
        old_metadata = old.get("metadata")
        if isinstance(old_metadata, dict):
            new_metadata = node.get("metadata")
            if not isinstance(new_metadata, dict):
                new_metadata = {}
                node["metadata"] = new_metadata
            for key in ("input_assets", "widget_promotions"):
                if key in old_metadata:
                    new_metadata[key] = deepcopy(old_metadata[key])


def _positions_all_at_origin(nodes: Any) -> bool:
    """所有节点都缺位置或停在 (0,0) 时需要整体重排。"""
    if not isinstance(nodes, list) or not nodes:
        return False
    for node in nodes:
        position = node.get("position") if isinstance(node, dict) else None
        if isinstance(position, dict) and (position.get("x") or position.get("y")):
            return False
    return True


def _assign_layout_positions(nodes: list[Any], connections: Any) -> None:
    """按分层布局落位，沿用文档其余位置的 {x, y} 字典格式。"""
    coordinates = compute_layout(
        nodes, connections if isinstance(connections, list) else []
    )
    for node in nodes:
        coord = coordinates.get(str(node.get("id")))
        if coord is None:
            continue
        position = (
            dict(node["position"]) if isinstance(node.get("position"), dict) else {}
        )
        position["x"], position["y"] = coord[0], coord[1]
        node["position"] = position


def _is_rh_like(text: str) -> bool:
    candidate = (text or "").strip()
    if not candidate:
        return False
    if re.search(r"runninghub\.(cn|ai)", candidate, re.IGNORECASE):
        return True
    if re.search(r"liblib\.(art|tv|ai)", candidate, re.IGNORECASE):
        return True
    if candidate.startswith("{") and (
        '"nodes"' in candidate or '"class_type"' in candidate
    ):
        return True
    return bool(re.fullmatch(r"\d{15,22}", candidate))
