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

"""资产关系、标签、图片版本、派生文件、预设与目录模板。"""

from __future__ import annotations

from pathlib import Path
from typing import Any

from gw.asset_registry.repo.store import (
    DATA_STATUS_OK,
    _bump,
    _cas,
    _require,
    _seq,
    _unavailable,
    state,
)
from gw.core import storage
from gw.core.errors import CleanroomException


def create_relation(from_asset_id: str, to_asset_id: str, kind: str, expected_version: int | None) -> dict[str, Any]:
    def mutate(raw: dict[str, Any]) -> Any:
        _require(raw, from_asset_id)
        _require(raw, to_asset_id)
        _cas(raw, expected_version)
        relation_id = _seq(raw, "rel_", [r["relation_id"] for r in raw["relations"]])
        relation = {"relation_id": relation_id, "from_asset_id": from_asset_id,
                    "to_asset_id": to_asset_id, "kind": kind or "related",
                    "created_at": storage.now_iso()}
        raw["relations"].append(relation)
        raw["assets"][from_asset_id].setdefault("relations", []).append(relation_id)
        revision = _bump(raw)
        return {"relation": relation, "revision": revision, "data_status": DATA_STATUS_OK}
    return state().mutate(mutate)


def delete_relation(asset_id: str, related_asset_id: str) -> dict[str, Any]:
    def mutate(raw: dict[str, Any]) -> Any:
        _require(raw, asset_id)
        _require(raw, related_asset_id)
        before = len(raw["relations"])
        raw["relations"] = [r for r in raw["relations"]
                            if not (r["from_asset_id"] == asset_id and r["to_asset_id"] == related_asset_id)]
        removed = before - len(raw["relations"])
        if removed == 0:
            raise CleanroomException(404, "RELATION_NOT_FOUND", "关系不存在")
        item = raw["assets"].get(asset_id)
        if item is not None:
            remaining = {r["relation_id"] for r in raw["relations"]}
            item["relations"] = [rid for rid in item.get("relations", []) if rid in remaining]
        revision = _bump(raw)
        return {"removed": removed, "revision": revision, "data_status": DATA_STATUS_OK}
    return state().mutate(mutate)


def add_tags(asset_ids: list[str], names: list[str], expected_version: int | None) -> dict[str, Any]:
    def mutate(raw: dict[str, Any]) -> Any:
        for asset_id in asset_ids:
            if asset_id in raw['assets']:
                _require(raw, asset_id)
        _cas(raw, expected_version)
        added = []
        for name in names:
            clean = str(name).strip()
            if not clean:
                continue
            tag_id = None
            for existing_id, tag in raw["tags"].items():
                if tag["name"].casefold() == clean.casefold():
                    tag_id = existing_id
                    break
            if tag_id is None:
                tag_id = _seq(raw, "tag_", raw["tags"].keys())
                raw["tags"][tag_id] = {"tag_id": tag_id, "name": clean, "created_at": storage.now_iso()}
            for asset_id in asset_ids:
                item = raw["assets"].get(asset_id)
                if item is not None and tag_id not in item.setdefault("tags", []):
                    item["tags"].append(tag_id)
            added.append({"tag_id": tag_id, "name": clean})
        revision = _bump(raw)
        return {"tags": added, "revision": revision, "data_status": DATA_STATUS_OK}
    return state().mutate(mutate)


def delete_tag(asset_id: str, tag_id: str) -> dict[str, Any]:
    def mutate(raw: dict[str, Any]) -> Any:
        item = _require(raw, asset_id)
        tags = item.setdefault("tags", [])
        if tag_id not in tags:
            raise CleanroomException(404, "TAG_NOT_FOUND", "资产未绑定该标签")
        tags.remove(tag_id)
        revision = _bump(raw)
        return {"asset_id": asset_id, "tag_id": tag_id, "removed": True,
                "revision": revision, "data_status": DATA_STATUS_OK}
    return state().mutate(mutate)


def resolve_reference(reference: str) -> dict[str, Any]:
    """真实解析已存在的 asset_id 引用；未登记即 404。"""
    item = state().read()["assets"].get(reference)
    if item is None:
        raise CleanroomException(404, "ASSET_NOT_FOUND", f"引用 {reference} 未登记")
    return {"reference": reference, "resolved": True, "asset": dict(item), "data_status": DATA_STATUS_OK}


def create_image_version(asset_id: str, source_path: str, expected_version: int | None,
                         edit: dict[str, Any] | None = None,
                         canvas_id: str | None = None,
                         root_id: str | None = None) -> dict[str, Any]:
    """创建图片版本；edit 为前端序列化的非破坏性编辑参数（原样落盘，不做推测）。"""
    def mutate(raw: dict[str, Any]) -> Any:
        _require(raw, asset_id)
        _cas(raw, expected_version)
        display = None
        size = None
        location_root_id = None
        canonical_relpath = None
        if source_path:
            path = storage.resolve_within_roots(source_path, root_id=root_id)
            if not path.is_file():
                raise CleanroomException(404, "FILE_NOT_FOUND", "源图片不存在")
            display = storage.relative_display(path)
            size = path.stat().st_size
            location_root_id, canonical_relpath = storage.location_identity(path)
            if root_id and location_root_id != root_id:
                raise CleanroomException(409, "ROOT_ID_MISMATCH", "素材路径与来源根身份不匹配")
        version_id = _seq(raw, "imgv_", raw["image_versions"].get(asset_id, {}).keys())
        existing = len(raw["image_versions"].setdefault(asset_id, {}))
        record = {"id": version_id, "version_id": version_id, "asset_id": asset_id,
                  "version_number": existing + 1, "is_hidden": False, "hidden": False,
                  "edit": dict(edit) if isinstance(edit, dict) else None,
                  "canvas_id": canvas_id or None, "display_path": display,
                  "root_id": location_root_id, "canonical_relpath": canonical_relpath,
                  "size_bytes": size, "created_at": storage.now_iso(), "label": None}
        raw["image_versions"].setdefault(asset_id, {})[version_id] = record
        revision = _bump(raw)
        return {"version": dict(record), "revision": revision, "data_status": DATA_STATUS_OK}
    return state().mutate(mutate)


def update_image_version(asset_id: str, version_id: str, label: str | None = None,
                         expected_version: int | None = None,
                         hidden: bool | None = None) -> dict[str, Any]:
    def mutate(raw: dict[str, Any]) -> Any:
        _require(raw, asset_id)
        _cas(raw, expected_version)
        record = raw["image_versions"].get(asset_id, {}).get(version_id)
        if record is None:
            raise CleanroomException(404, "VERSION_NOT_FOUND", "图片版本不存在")
        if label is not None:
            record["label"] = str(label).strip() or None
        if hidden is not None:
            record["hidden"] = bool(hidden)
            record["is_hidden"] = bool(hidden)
        record["updated_at"] = storage.now_iso()
        revision = _bump(raw)
        return {"version": dict(record), "revision": revision, "data_status": DATA_STATUS_OK}
    return state().mutate(mutate)


def delete_image_version(asset_id: str, version_id: str) -> dict[str, Any]:
    def mutate(raw: dict[str, Any]) -> Any:
        _require(raw, asset_id)
        versions = raw["image_versions"].get(asset_id, {})
        if version_id not in versions:
            raise CleanroomException(404, "VERSION_NOT_FOUND", "图片版本不存在")
        del versions[version_id]
        revision = _bump(raw)
        return {"version_id": version_id, "deleted": True, "revision": revision, "data_status": DATA_STATUS_OK}
    return state().mutate(mutate)


def list_image_versions(asset_id: str) -> dict[str, Any]:
    raw = state().read()
    _require(raw, asset_id)
    items = [dict(v) for v in sorted(raw["image_versions"].get(asset_id, {}).values(),
                                      key=lambda x: x["version_id"])]
    return {"versions": items, "asset_id": asset_id, "revision": raw["revision"],
            "data_status": DATA_STATUS_OK, "data_gaps": []}


def get_image_version_media(asset_id: str, version_id: str) -> dict[str, Any]:
    raw = state().read()
    _require(raw, asset_id)
    record = raw["image_versions"].get(asset_id, {}).get(version_id)
    if record is None:
        raise CleanroomException(404, "VERSION_NOT_FOUND", "图片版本不存在")
    if not record.get("display_path") and not record.get("edit"):
        _unavailable("/api/asset-registry/assets/{asset_id}/image-versions/{version_id}/media",
                     "MEDIA_NOT_AVAILABLE", "该版本没有可读取的媒体文件")
    return {"version": dict(record), "data_status": DATA_STATUS_OK}


def get_asset_media(asset_id: str) -> dict[str, Any]:
    """读取资产媒体描述；无可用媒体时显式 503，不伪造 URL。"""
    raw = state().read()
    _require(raw, asset_id)
    readable = [dict(v) for v in raw["image_versions"].get(asset_id, {}).values() if v.get("display_path")]
    if not readable:
        _unavailable("/api/asset-registry/assets/{asset_id}/media",
                     "MEDIA_NOT_AVAILABLE", "该素材没有可读取的媒体文件")
    return {"asset_id": asset_id, "versions": readable, "data_status": DATA_STATUS_OK}


def derived_files(asset_id: str, *, cache_root: str | None = None) -> dict[str, Path]:
    """返回已登记派生物的稳定名称到产物路径映射。

    分镜产物位于媒体缓存根内，缓存根由调用方注入；未注入时只列旧版固定根，
    本模块不反向依赖 gw.media（避免领域循环导入）。
    """
    result: dict[str, Path] = {}
    raw = state().read()
    item = raw["assets"].get(asset_id)
    metadata = item.get("metadata") if item else None
    if isinstance(metadata, dict):
        for name, record in metadata.get("derived_assets", {}).items():
            try:
                root_id = record.get("root_id") or (item or {}).get("root_id")
                path = storage.resolve_within_roots(
                    str(record.get("path") or ""),
                    root_id=str(root_id) if root_id else None,
                )
            except CleanroomException:
                continue
            if path.is_file():
                result[str(name)] = path
    probe = _media_probe()
    storyboard_dirs = [probe.legacy_storyboard_directory(asset_id)]
    if cache_root:
        storyboard_dirs.insert(
            0, probe.storyboard_directory(asset_id, cache_root=cache_root)
        )
    for storyboard_dir in storyboard_dirs:
        try:
            if not storyboard_dir.exists():
                continue
            for path in sorted(storyboard_dir.iterdir()):
                if path.is_file() and probe.is_storyboard_cache_name(path.name):
                    result[path.name] = path
        except (CleanroomException, OSError):
            continue
    return result


media_probe: Any = None


def _media_probe() -> Any:
    if media_probe is not None:
        return media_probe
    from gw.asset_registry import media_probe as _mp

    return _mp


def register_derived_asset(asset_id: str, name: str, raw_path: str) -> dict[str, Any]:
    """登记已存在的产物文件；文件必须在允许根内且真实存在。"""
    clean_name = "".join(ch for ch in (name or "") if ch.isalnum() or ch in "-_. ").strip()
    if not clean_name or not raw_path:
        raise CleanroomException(400, "INVALID_REQUEST", "缺少派生物名称或路径")
    item_snapshot = _require(state().read(), asset_id)
    previous_root_id = str(item_snapshot.get("root_id") or "")
    path = storage.resolve_within_roots(raw_path, root_id=previous_root_id or None)
    if not path.is_file():
        raise CleanroomException(404, "FILE_NOT_FOUND", "派生物文件不存在")
    root_id, canonical_relpath = storage.location_identity(path)

    def mutate(raw: dict[str, Any]) -> Any:
        item = _require(raw, asset_id)
        records = item.setdefault("metadata", {}).setdefault("derived_assets", {})
        records[clean_name] = {
            "path": storage.relative_display(path),
            "root_id": root_id,
            "canonical_relpath": canonical_relpath,
            "registered_at": storage.now_iso(),
        }
        revision = _bump(raw)
        return {"asset_id": asset_id, "name": clean_name, "registered": True,
                "revision": revision, "data_status": DATA_STATUS_OK}
    return state().mutate(mutate)


def open_local(asset_id: str) -> dict[str, Any]:
    """只做路径准入校验，不启动任何外部程序。"""
    item = _require(state().read(), asset_id)
    display = item.get("display_path")
    if not display:
        raise CleanroomException(409, "NO_LOCAL_PATH", "该素材未登记本地路径")
    root_id = str(item.get("root_id") or "")
    path = storage.resolve_within_roots(str(display), root_id=root_id or None)
    return {"asset_id": asset_id, "display_path": storage.relative_display(path),
            "exists": path.exists(), "opened": False,
            "reason": "未启动外部文件管理器；仅完成路径准入校验", "data_status": DATA_STATUS_OK}


def create_preset(name: str, payload: dict[str, Any], expected_version: int | None) -> dict[str, Any]:
    def mutate(raw: dict[str, Any]) -> Any:
        _cas(raw, expected_version)
        clean = (name or "").strip()
        if not clean:
            raise CleanroomException(400, "INVALID_REQUEST", "预设名称不能为空")
        preset_id = _seq(raw, "pre_", raw["presets"].keys())
        record = {"preset_id": preset_id, "name": clean, "payload": payload or {},
                  "created_at": storage.now_iso()}
        raw["presets"][preset_id] = record
        revision = _bump(raw)
        return {"preset": record, "revision": revision, "data_status": DATA_STATUS_OK}
    return state().mutate(mutate)


def list_presets() -> dict[str, Any]:
    raw = state().read()
    items = [dict(v) for v in sorted(raw["presets"].values(), key=lambda x: x["preset_id"])]
    return {"presets": items, "revision": raw["revision"],
            "data_status": DATA_STATUS_OK if items else "empty", "data_gaps": []}


def delete_preset(preset_id: str) -> dict[str, Any]:
    def mutate(raw: dict[str, Any]) -> Any:
        if preset_id not in raw["presets"]:
            raise CleanroomException(404, "PRESET_NOT_FOUND", "预设不存在")
        del raw["presets"][preset_id]
        revision = _bump(raw)
        return {"preset_id": preset_id, "deleted": True, "revision": revision, "data_status": DATA_STATUS_OK}
    return state().mutate(mutate)


def _template_fields(payload: dict[str, Any], prior: dict[str, Any] | None = None) -> dict[str, Any]:
    """统一模板创建/编辑字段，拒绝静默丢字段和无效目录。"""
    allowed = {"name", "project_type", "directory_tree", "folders", "slot_mapping", "expected_version"}
    if set(payload) - allowed:
        raise CleanroomException(400, "INVALID_REQUEST", "目录模板含不支持字段")
    result = dict(prior or {"name": "未命名模板", "project_type": "generic", "folders": [], "slot_mapping": {}})
    for field in ("name", "project_type"):
        if field in payload:
            value = payload[field]
            if not isinstance(value, str) or not value.strip() or len(value) > 200:
                raise CleanroomException(400, "INVALID_REQUEST", "模板名称和类型必须是非空短文本")
            result[field] = value.strip()
    if "directory_tree" in payload and "folders" in payload and payload["directory_tree"] != payload["folders"]:
        raise CleanroomException(400, "INVALID_REQUEST", "directory_tree 与 folders 不一致")
    folders = payload.get("directory_tree", payload.get("folders", result.get("folders", [])))
    if not isinstance(folders, list) or len(folders) > 500:
        raise CleanroomException(400, "INVALID_REQUEST", "目录树必须是最多500项的相对路径数组")
    normalized = []
    for folder in folders:
        if (not isinstance(folder, str) or not folder.strip() or len(folder) > 500
                or folder.startswith(("/", "\\")) or ":" in folder
                or ".." in folder.replace("\\", "/").split("/")):
            raise CleanroomException(400, "INVALID_REQUEST", "目录树包含无效相对路径")
        normalized.append(folder.strip().replace("\\", "/"))
    result["folders"] = list(dict.fromkeys(normalized))
    mapping = payload.get("slot_mapping", result.get("slot_mapping", {}))
    if not isinstance(mapping, dict) or any(not isinstance(key, str) or not isinstance(value, str)
                                             or value not in result["folders"] for key, value in mapping.items()):
        raise CleanroomException(400, "INVALID_REQUEST", "槽位映射必须指向已声明目录")
    result["slot_mapping"] = dict(mapping)
    return result


def _template_cas(record: dict[str, Any], expected: Any) -> None:
    current = int(record.get("version", 1))
    if type(expected) is not int or expected < 1:
        raise CleanroomException(400, "INVALID_REQUEST", "目录模板编辑必须提供正整数 expected_version")
    if expected != current:
        raise CleanroomException(409, "VERSION_CONFLICT", "目录模板版本冲突，请重新读取后重试",
                                 extra={"expected_version": expected, "current_version": current},
                                 expose_extra_fields={"expected_version", "current_version"})


def create_directory_template(payload: dict[str, Any]) -> dict[str, Any]:
    fields = _template_fields(payload)
    def mutate(raw: dict[str, Any]) -> Any:
        _cas(raw, payload.get("expected_version"))
        template_id = _seq(raw, "dtpl_", raw["directory_templates"].keys())
        record = {**fields, "template_id": template_id, "is_default": False, "version": 1,
                  "archived": False, "created_at": storage.now_iso()}
        raw["directory_templates"][template_id] = record
        return {"template": dict(record), "revision": _bump(raw), "data_status": DATA_STATUS_OK}
    return state().mutate(mutate)


def list_directory_templates(project_type: str | None) -> dict[str, Any]:
    raw = state().read()
    items = [{**v, "version": int(v.get("version", 1))} for v in raw["directory_templates"].values()]
    if project_type:
        items = [i for i in items if i["project_type"] == project_type]
    items.sort(key=lambda x: x["template_id"])
    return {"templates": items, "project_type": project_type, "revision": raw["revision"],
            "data_status": DATA_STATUS_OK if items else "empty", "data_gaps": []}


def update_directory_template(template_id: str, payload: dict[str, Any]) -> dict[str, Any]:
    def mutate(raw: dict[str, Any]) -> Any:
        record = raw["directory_templates"].get(template_id)
        if record is None:
            raise CleanroomException(404, "TEMPLATE_NOT_FOUND", "目录模板不存在")
        _template_cas(record, payload.get("expected_version"))
        updated = _template_fields(payload, record)
        updated.update(version=int(record.get("version", 1)) + 1, updated_at=storage.now_iso())
        raw["directory_templates"][template_id] = updated
        return {"template": dict(updated), "revision": _bump(raw), "data_status": DATA_STATUS_OK}
    return state().mutate(mutate)


def archive_directory_template(template_id: str, archived: bool, expected_version: Any) -> dict[str, Any]:
    if type(archived) is not bool:
        raise CleanroomException(400, "INVALID_REQUEST", "archived 必须是布尔值")
    def mutate(raw: dict[str, Any]) -> Any:
        record = raw["directory_templates"].get(template_id)
        if record is None:
            raise CleanroomException(404, "TEMPLATE_NOT_FOUND", "目录模板不存在")
        _template_cas(record, expected_version)
        record.update(archived=archived, version=int(record.get("version", 1)) + 1, updated_at=storage.now_iso())
        return {"template": dict(record), "revision": _bump(raw), "data_status": DATA_STATUS_OK}
    return state().mutate(mutate)


def set_default_directory_template(template_id: str, expected_version: Any) -> dict[str, Any]:
    """集合内默认唯一；所有被实际修改的记录均递增自身版本。"""
    def mutate(raw: dict[str, Any]) -> Any:
        record = raw["directory_templates"].get(template_id)
        if record is None:
            raise CleanroomException(404, "TEMPLATE_NOT_FOUND", "目录模板不存在")
        _template_cas(record, expected_version)
        for other in raw["directory_templates"].values():
            target = other["template_id"] == template_id
            if target or bool(other.get("is_default")) != target:
                other.update(is_default=target, version=int(other.get("version", 1)) + 1, updated_at=storage.now_iso())
        return {"template": dict(record), "revision": _bump(raw), "data_status": DATA_STATUS_OK}
    return state().mutate(mutate)


def related_assets(asset_ids: list[str], kind: str, expected_version: int | None) -> dict[str, Any]:
    """按前端批量语义建立资产间关系：首个资产分别指向其余资产。"""
    clean = [str(a) for a in asset_ids if str(a).strip()]
    if len(clean) < 2:
        raise CleanroomException(400, "INVALID_REQUEST", "至少需要两个 asset_id")
    anchor, others = clean[0], clean[1:]
    created = []
    for other in others:
        created.append(create_relation(anchor, other, kind or "related", expected_version))
    raw = state().read()
    return {"relations": [r for r in raw["relations"] if r["from_asset_id"] == anchor],
            "count": len(created), "revision": raw["revision"],
            "data_status": DATA_STATUS_OK, "data_gaps": []}
