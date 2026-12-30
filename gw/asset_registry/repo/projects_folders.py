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

"""未归属收件箱、项目计数、分面统计与文件夹树。"""

from __future__ import annotations

import re
from collections import Counter
from collections.abc import Iterable
from pathlib import Path
from typing import Any

from gw.asset_registry.repo.list_filters import _asset_category
from gw.asset_registry.repo.media_paths import annotate_asset_provenance
from gw.asset_registry.repo.snapshots import (
    _is_removed_asset,
    _related_assets_for,
    _relation_target_index,
    _removed_root_ids,
    mounted_asset_hidden_filter,
    readonly_registry_snapshot,
)
from gw.asset_registry.repo.store import (
    DATA_STATUS_OK,
    _bump,
    _cas,
    _hidden_builtin,
    _index_scan_read_state,
    _index_scan_runtime_data_root,
    _is_builtin_record,
    _require,
    _seq,
    _visible,
    state,
)
from gw.core import storage
from gw.core.errors import CleanroomException


def _record_owner(record: dict[str, Any]) -> str | None:
    """读取资产可证明的归属键；只有工作流桥接写入的 workflow_owner 算归属。

    与 gw/core/asset_visibility.py 同口径：先取顶层 workflow_owner，缺失时再取
    metadata.workflow_owner；metadata 非字典（含 None）时忽略，不视为有主。
    """
    metadata = record.get("metadata")
    owner = record.get("workflow_owner") or (metadata.get("workflow_owner") if isinstance(metadata, dict) else None)
    return str(owner) if owner else None


def asset_is_unassigned(record: dict[str, Any]) -> bool:
    """未归属 = 没有 project_id 投影，也没有任何 project_ids 关联。"""
    if record.get("project_id"):
        return False
    project_ids = record.get("project_ids")
    return not (isinstance(project_ids, list) and project_ids)

SOURCE_UNKNOWN_LABEL = "来源未知"

def _annotate_inbox_asset(item: dict[str, Any]) -> dict[str, Any]:
    """收件箱视图字段：无主资产标记来源未知，有主资产显式为否。

    asset_version 复用资产自身的 version 计数（保留原 version 字段），
    是移动接口 expected_asset_version 的比对基准。
    """
    unknown = _record_owner(item) is None
    item["source_unknown"] = unknown
    item["origin_label"] = SOURCE_UNKNOWN_LABEL if unknown else None
    item["asset_version"] = int(item.get("version", 1))
    return item


def list_unassigned_assets(owner_key: str, limit: int = 100, offset: int = 0, *,
                           role: str = "") -> dict[str, Any]:
    """未归属收件箱：返回可证明属于该主体、且未归属任何项目的资产。

    无 workflow_owner 的登记资产只进入本地实例管理员（role == 'admin'）的收件箱，
    标记 source_unknown=true / origin_label='来源未知'；其他账户永远看不到无主资产。
    有主资产只在所有者自己的收件箱出现（source_unknown=false / origin_label=null）。
    每项附带 asset_version（资产自身 version，移动接口 expected_asset_version 的比对基准）；
    顶层 revision 仍为注册表库级版本。
    本接口只读取，绝不自动归属或猜测项目。
    """
    admin_inbox = role == "admin"
    raw = state().read()

    def inbox_member(record: dict[str, Any]) -> bool:
        owner = _record_owner(record)
        return owner == owner_key if owner is not None else admin_inbox

    removed_ids = _removed_root_ids()
    items = [_annotate_inbox_asset(dict(a)) for a in raw["assets"].values()
             if _visible(a) and not _is_builtin_record(a)
             and not _is_removed_asset(a, removed_ids) and asset_is_unassigned(a) and inbox_member(a)]
    items.sort(key=lambda a: a["asset_id"])
    total = len(items)
    page = items[offset:offset + limit]
    page = annotate_asset_provenance(page, raw=raw)
    relation_index = _relation_target_index(raw)
    page = [
        {**asset, "related_assets": _related_assets_for(raw, asset, relation_index)}
        for asset in page
    ]
    return {"assets": page, "items": page, "total": total, "total_known": True,
            "limit": limit, "offset": offset, "has_more": offset + len(page) < total,
            "revision": raw["revision"], "data_status": DATA_STATUS_OK, "data_gaps": []}


def move_asset_to_project(asset_id: str, project_id: str, expected_asset_version: int,
                          owner_key: str, *, role: str = "") -> dict[str, Any]:
    """未归属资产移入项目：资产所有者可执行；无主资产仅本地实例管理员（role == 'admin'）
    可执行，且在同一次 CAS 写入内把 metadata.workflow_owner 回填为管理员归属键。
    CAS 按资产自身版本（item 的 version，即收件箱 asset_version）比对，而非库级 revision：
    其他资产变动推高库 revision 不影响本资产的移动；比对先于任何变更，
    冲突 409 即整笔不落盘、不回填；成功后资产 version 与库 revision 各自 +1；
    已归属资产拒绝改归属；非管理员对无主资产与不存在同形 404。
    """
    if type(expected_asset_version) is not int or expected_asset_version < 1:
        raise CleanroomException(400, "INVALID_REQUEST", "必须提供正整数expected_asset_version")
    clean_project = str(project_id or "").strip()
    if not clean_project:
        raise CleanroomException(400, "INVALID_REQUEST", "缺少 project_id")
    admin_may_claim = role == "admin"

    def mutate(raw: dict[str, Any]) -> Any:
        item = _require(raw, asset_id)
        owner = _record_owner(item)
        if owner != owner_key and not (owner is None and admin_may_claim):
            raise CleanroomException(404, "ASSET_NOT_FOUND", f"素材 {asset_id} 不存在")
        if not asset_is_unassigned(item):
            raise CleanroomException(409, "ASSET_ALREADY_ASSIGNED",
                                     "素材已归属项目，未归属收件箱接口不能更改归属")
        # 按资产 CAS：先于任何变更比对，owner 回填与项目归属才能在同一版本快照内原子生效。
        current_asset_version = int(item.get("version", 1))
        if current_asset_version != expected_asset_version:
            raise CleanroomException(
                409, "VERSION_CONFLICT", "资产版本冲突，请重新读取后重试",
                extra={"expected_version": expected_asset_version,
                       "current_version": current_asset_version, "asset_id": asset_id},
                expose_extra_fields={"expected_version", "current_version", "asset_id"},
            )
        if owner is None:
            # 无主资产：回填与项目归属在同一次 CAS 写入内原子生效。
            # metadata 可能缺失、为 None 或非 dict（旧数据形态），先归一成 dict 再回填。
            if not isinstance(item.get("metadata"), dict):
                item["metadata"] = {}
            item["metadata"]["workflow_owner"] = owner_key
        item["project_id"] = clean_project
        item.setdefault("project_ids", [])
        if clean_project not in item["project_ids"]:
            item["project_ids"].append(clean_project)
        item["version"] = int(item.get("version", 1)) + 1
        item["updated_at"] = storage.now_iso()
        revision = _bump(raw)
        return {"asset": _annotate_inbox_asset(dict(item)), "asset_id": asset_id,
                "project_id": clean_project,
                "moved": True, "revision": revision,
                "data_status": DATA_STATUS_OK, "data_gaps": []}
    return state().mutate(mutate)


def project_asset_counts() -> dict[str, int]:
    """统计各可见项目关联的资产总数。"""
    raw = state().read()
    from gw.core.asset_visibility import asset_visible
    removed_ids = _removed_root_ids()
    hidden_filter = mounted_asset_hidden_filter()
    counts: Counter[str] = Counter()
    for a in raw["assets"].values():
        if (
            not asset_visible(a)
            or _hidden_builtin(a)
            or hidden_filter(a)
            or _is_removed_asset(a, removed_ids)
            or bool(a.get("archived"))
            or bool(a.get("deleted_at"))
        ):
            continue
        pids = set(a.get("project_ids") or [])
        if a.get("project_id"):
            pids.add(a.get("project_id"))
        for pid in pids:
            if pid:
                counts[pid] += 1
    return dict(counts)


def facets() -> dict[str, Any]:
    raw = state().read()
    from gw.core.asset_visibility import asset_visible
    removed_ids = _removed_root_ids()
    hidden_filter = mounted_asset_hidden_filter()
    assets = [
        a for a in raw["assets"].values()
        if asset_visible(a) and not _hidden_builtin(a)
        and not hidden_filter(a) and not _is_removed_asset(a, removed_ids)
    ]
    kinds = Counter(_asset_category(asset) for asset in assets)
    categories = Counter(_asset_category(asset) for asset in assets)
    tag_counts = Counter(tag for asset in assets for tag in set(asset.get("tags", [])))
    tags = [{**value, "count": tag_counts.get(value["tag_id"], 0)}
            for value in sorted(raw["tags"].values(), key=lambda item: item["tag_id"])]
    from gw.asset_registry import index_jobs
    return {"kinds": [{"name": name, "count": count} for name, count in sorted(kinds.items())],
            "categories": [{"name": name, "count": count} for name, count in sorted(categories.items())],
            "tags": tags, "collections": [], "roots": index_jobs.root_facets(), "revision": raw["revision"],
            "data_status": DATA_STATUS_OK, "data_gaps": []}


def preview_asset_ids() -> list[str]:
    """全库可预热素材 id：与 ``facets()`` 同一口径（可见 + 未移除 + 未归档）。

    预热范围覆盖全部素材类型，**不按顶层 ``kind`` 过滤**——索引素材的
    ``kind`` 是 ``indexed``，按 ``image`` / ``video`` 白名单过滤会让整个任务空跑
    （防止界面出现空预热）。
    类型判定统一交给渲染层按扩展名分派：位图与视频走真实预览，音频画包络，
    字体渲染样张，文档 / Office / 3D / 未知后缀绘制类型占位图。
    """
    raw = state().read()
    from gw.core.asset_visibility import asset_visible

    removed_ids = _removed_root_ids()
    asset_ids: list[str] = []
    for asset_id, record in sorted(raw["assets"].items()):
        if record.get("archived"):
            continue
        if not asset_visible(record) or _hidden_builtin(record) \
                or _is_removed_asset(record, removed_ids):
            continue
        asset_ids.append(str(asset_id))
    return asset_ids


def _root_identity_groups(facets: Iterable[dict[str, Any]]) -> dict[str, dict[str, Any]]:
    """从 root_facets 结果构建 身份 → {primary, members} 映射。

    合并 facet 携带 aliases；主 ID 与任一 alias 身份请求都展开为同一组，
    使旧身份（root_xxx）与主 ID（登记来源 local_extra_*）请求同结果。
    """
    groups: dict[str, dict[str, Any]] = {}
    for facet in facets:
        facet_id = str(facet.get("id") or "")
        if not facet_id:
            continue
        members = {facet_id}
        for alias in facet.get("aliases") or []:
            alias_id = str(alias or "")
            if alias_id:
                members.add(alias_id)
        entry = {"primary": facet_id, "members": members}
        for member in members:
            groups[member] = entry
    return groups


def _folders_excluded_directory_names() -> frozenset[str]:
    """返回目录树展示须排除的系统内部目录名集合（含当前 cache_folder）。"""
    excluded = {"god-recycler", "god-cache", ".gods-workbench"}
    data_root = _index_scan_runtime_data_root()
    if data_root is not None:
        thumbnail_state = _index_scan_read_state(data_root, "media_settings", {})
        thumbnail_settings = dict(thumbnail_state.get("thumbnails") or {})
        cache_folder = str(thumbnail_settings.get("cache_folder") or "").strip()
        if cache_folder and re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]{0,63}", cache_folder):
            excluded.add(cache_folder.casefold())
    return frozenset(excluded)


def _folder_path_is_system_excluded(folder_path: str, excluded_names: frozenset[str]) -> bool:
    """按路径段大小写不敏感精确匹配系统目录，不误伤普通子串目录。"""
    segments = [seg for seg in str(folder_path or "").replace("\\", "/").split("/") if seg]
    return any(seg.casefold() in excluded_names for seg in segments)


def _resolve_root_hidden_paths(members: set[str]) -> tuple[list[str], bool]:
    """解析目标根身份组下的隐藏子目录列表与根级隐藏标记。"""
    from gw.asset_registry import index_jobs
    from gw.settings.service import default_storage_settings_service

    hidden_root_keys = list(
        getattr(default_storage_settings_service.get_snapshot(), "hidden_asset_root_keys", []) or []
    )
    if not hidden_root_keys:
        return [], False
    try:
        aliases, _ = index_jobs._cached_root_snapshot()
    except CleanroomException:
        aliases = {}
    root_assets_hidden = False
    hidden_rel_set: set[str] = set()
    for sid in members:
        alias = aliases.get(sid) if isinstance(aliases, dict) else None
        physical_root = alias.get("root") if isinstance(alias, dict) else None
        if physical_root is None:
            continue
        prefix = str(alias.get("prefix") or "")
        physical = physical_root.joinpath(*Path(prefix).parts) if prefix else physical_root
        try:
            root_key = storage.directory_path_key(str(physical))
        except CleanroomException:
            continue
        self_h, inherited_h = index_jobs.path_key_is_self_or_inherited_hidden(root_key, hidden_root_keys)
        if self_h or inherited_h:
            root_assets_hidden = True
        sep = "\\" if "\\" in root_key else "/"
        root_prefix = root_key.rstrip("\\/") + sep
        for raw_hkey in hidden_root_keys:
            hkey = str(raw_hkey or "").rstrip("\\/")
            if hkey.startswith(root_prefix):
                rel = hkey[len(root_prefix):].replace("\\", "/").strip("/")
                if rel:
                    hidden_rel_set.add(rel)
    return sorted(hidden_rel_set), root_assets_hidden


def folders(root_id: str | None) -> dict[str, Any]:
    raw = readonly_registry_snapshot()
    # 请求身份展开为身份组并把返回身份归一到主 ID；未知身份保持
    # 现状（无 404，返回空），静态目录与索引目录混布旧 alias 时树不重复不断链。
    group_entry = None
    if root_id:
        from gw.asset_registry import index_jobs

        group_entry = _root_identity_groups(index_jobs.root_facets()).get(str(root_id))
    members = group_entry["members"] if group_entry else {str(root_id)} if root_id else set()
    primary = group_entry["primary"] if group_entry else (str(root_id) if root_id else "")
    excluded_names = _folders_excluded_directory_names()
    items = [
        dict(f)
        for f in sorted(raw["folders"].values(), key=lambda x: x["folder_id"])
        if not _folder_path_is_system_excluded(str(f.get("path") or f.get("name") or ""), excluded_names)
    ]
    if root_id:
        items = [f for f in items if f.get("parent_id") in members]
        for f in items:
            f["parent_id"] = primary
    indexed: dict[tuple[str, str], dict[str, Any]] = {}
    removed_ids = _removed_root_ids()
    for asset in raw["assets"].values():
        if not _visible(asset) or _is_removed_asset(asset, removed_ids):
            continue
        source_id = str(asset.get("storage_root_id") or asset.get("root_id") or "")
        if not source_id or (root_id and source_id not in members):
            continue
        relative = str(asset.get("relative_path") or asset.get("canonical_relpath") or "").replace("\\", "/").strip("/")
        folder = relative.rpartition("/")[0]
        if folder and not _folder_path_is_system_excluded(folder, excluded_names):
            key_source = primary if root_id else source_id
            summary = indexed.setdefault((key_source, folder), {"count": 0, "categories": {}})
            summary["count"] += 1
            category = _asset_category(asset)
            summary["categories"][category] = summary["categories"].get(category, 0) + 1
    # 自底向上把每层直接文件数累加到全部祖先目录，得到含子目录的递归 totals
    totals: dict[tuple[str, str], int] = {}
    for (source, path), summary in indexed.items():
        direct = int(summary["count"])
        segments = path.split("/")
        for depth in range(1, len(segments) + 1):
            key = (source, "/".join(segments[:depth]))
            totals[key] = totals.get(key, 0) + direct
    indexed_folders = [
        {
            "root_id": source,
            "path": path,
            "count": summary["count"],
            "total_count": totals.get((source, path), int(summary["count"])),
            "categories": summary["categories"],
        }
        for (source, path), summary in sorted(indexed.items())
    ]
    folder_totals = [
        {"root_id": source, "path": path, "total_count": total}
        for (source, path), total in sorted(totals.items())
    ]
    self_hidden_paths, root_assets_hidden = (
        _resolve_root_hidden_paths(members) if root_id else ([], False)
    )
    return {
        "folders": items,
        "indexed_folders": indexed_folders,
        "folder_totals": folder_totals,
        "self_hidden_paths": self_hidden_paths,
        "root_assets_hidden": root_assets_hidden,
        "root_id": root_id,
        "revision": raw["revision"],
        "data_status": DATA_STATUS_OK,
        "data_gaps": [],
    }


def create_folder(name: str, parent_id: str | None, expected_version: int | None) -> dict[str, Any]:
    def mutate(raw: dict[str, Any]) -> Any:
        _cas(raw, expected_version)
        clean = (name or "").strip()
        if not clean:
            raise CleanroomException(400, "INVALID_REQUEST", "文件夹名称不能为空")
        folder_id = _seq(raw, "fld_", raw["folders"].keys())
        record = {"folder_id": folder_id, "name": clean, "parent_id": parent_id,
                  "created_at": storage.now_iso()}
        raw["folders"][folder_id] = record
        revision = _bump(raw)
        return {"folder": record, "revision": revision, "data_status": DATA_STATUS_OK}
    return state().mutate(mutate)
