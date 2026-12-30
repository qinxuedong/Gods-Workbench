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

"""资产导入、更新、重命名、归档、删除、回收站恢复与桥接登记。"""

from __future__ import annotations

import re
from typing import Any

from gw.asset_registry import audit_sink
from gw.asset_registry.repo.image_vectors import _upsert_asset_search_documents
from gw.asset_registry.repo.project_manifests import (
    _collect_asset_project_ids,
    _sync_project_manifests_best_effort,
)
from gw.asset_registry.repo.store import (
    DATA_STATUS_OK,
    _bump,
    _cas,
    _is_builtin_record,
    _plain_asset,
    _require,
    _seq,
    _storage_source_for_location,
    state,
)
from gw.core import storage
from gw.core.errors import CleanroomException

_IMPORT_HASH_MODES = frozenset({"full", "sampled"})
_SHA256_HEX_PATTERN = re.compile(r"^[0-9a-f]{64}$")

def _import_content_hash(entry: dict[str, Any]) -> tuple[str | None, str | None]:
    """校验并归一导入条目携带的 `sha256` / `hash_mode`。

    往返保真：导出记录回灌时哈希身份与降级标记必须原样落盘，否则素材会
    静默退化成「无指纹」——查重建议消失、`shot_source_key` 回落到
    `asset:<id>`，且无法区分「本来没有哈希」与「哈希被丢弃」。

    字段缺失保持既有行为（不落哈希）。一旦出现就必须成对自洽：仅给合法
    `sha256` 视为全量哈希（`full`）；`sampled` 不得脱离 `sha256` 单独出现。
    """
    raw_digest = entry.get("sha256")
    digest = str(raw_digest).strip().lower() if raw_digest is not None else ""
    if digest and not _SHA256_HEX_PATTERN.match(digest):
        raise CleanroomException(
            400, "INVALID_REQUEST", "素材 sha256 必须是 64 位十六进制字符串"
        )
    raw_mode = entry.get("hash_mode")
    mode = str(raw_mode).strip().lower() if raw_mode is not None else ""
    if mode and mode not in _IMPORT_HASH_MODES:
        raise CleanroomException(
            400, "INVALID_REQUEST", "hash_mode 仅支持 full 或 sampled"
        )
    if mode and not digest:
        raise CleanroomException(
            400, "INVALID_REQUEST", "hash_mode 必须与 sha256 同时提供"
        )
    if digest and not mode:
        mode = "full"
    return (digest or None), (mode or None)


def import_assets(items: list[dict[str, Any]], source_kind: str, expected_version: int | None) -> dict[str, Any]:
    """真实创建资产登记；稳定 asset_id 由确定性序号生成。"""
    def mutate(raw: dict[str, Any]) -> Any:
        _cas(raw, expected_version)
        created = []
        for entry in items:
            name = str(entry.get("name") or "").strip()
            if not name:
                raise CleanroomException(400, "INVALID_REQUEST", "资产名称不能为空")
            sha256, hash_mode = _import_content_hash(entry)
            asset_id = _seq(raw, "ast_", raw["assets"].keys())
            metadata = dict(entry.get("metadata") or {})
            if "video_segments" in entry:
                metadata["video_segments"] = entry["video_segments"]
            tags = list(entry.get("tags") or [])
            extra: dict[str, Any] = {
                "size_bytes": entry.get("size_bytes"),
                "tags": tags,
                "metadata": metadata,
            }
            if sha256:
                extra["sha256"] = sha256
                extra["hash_mode"] = hash_mode
            if entry.get("modified_at"):
                extra["modified_at"] = str(entry["modified_at"])
            if entry.get("frame_rate") is not None:
                extra["frame_rate"] = entry["frame_rate"]
            if entry.get("duration") is not None:
                extra["duration"] = entry["duration"]
            if entry.get("project_id") is not None:
                extra["project_id"] = entry["project_id"]
            if entry.get("project_ids") is not None:
                extra["project_ids"] = list(entry["project_ids"])
            record = _plain_asset(asset_id, name, str(entry.get("kind") or source_kind or "unknown"),
                                  **extra)
            # 禁止导入 JSON 伪造或直接注入已验真完整 SHA 确认缓存。
            record.pop("full_sha256_cache", None)
            raw["assets"][asset_id] = record
            raw["sequences"][asset_id] = True
            created.append(dict(record))
        _upsert_asset_search_documents(created)
        revision = _bump(raw)
        return {"assets": created, "asset_ids": [a["asset_id"] for a in created],
                "revision": revision, "data_status": DATA_STATUS_OK, "data_gaps": []}
    result = state().mutate(mutate)
    affected_pids = _collect_asset_project_ids(result.get("assets") or [])
    if affected_pids:
        _sync_project_manifests_best_effort(affected_pids)
    return result


def _apply_asset_update(
    raw: dict[str, Any],
    asset_id: str,
    payload: dict[str, Any],
    *,
    expected_version: int | None,
) -> dict[str, Any]:
    """资产登记写入共享体：外部与内部入口都必须执行 CAS（注册表 revision 口径）。"""
    item = _require(raw, asset_id)
    _cas(raw, expected_version, required=True)
    builtin = _is_builtin_record(item)
    if "hidden" in payload and payload["hidden"] is not None:
        raise CleanroomException(400, "INVALID_REQUEST", "隐藏功能已取消")
    if payload.get("name"):
        item["name"] = str(payload["name"]).strip()
    for key in ("kind", "display_path", "archived"):
        if key in payload and payload[key] is not None:
            if builtin:
                raise CleanroomException(403, "BUILTIN_ASSET_PROTECTED",
                                         "内置资产不允许改类型、路径或归档")
            item[key] = payload[key]
    if "tags" in payload and isinstance(payload["tags"], list):
        item["tags"] = payload["tags"]
    if "metadata" in payload and isinstance(payload["metadata"], dict):
        item.setdefault("metadata", {}).update(payload["metadata"])
    if "video_segments" in payload and isinstance(payload["video_segments"], list):
        item.setdefault("metadata", {})["video_segments"] = payload["video_segments"]
    if "frame_rate" in payload and payload["frame_rate"] is not None:
        item["frame_rate"] = payload["frame_rate"]
    if "duration" in payload and payload["duration"] is not None:
        item["duration"] = payload["duration"]
    if payload.get("display_path") is not None:
        requested_root_id = str(payload.get("root_id") or item.get("root_id") or "")
        path = storage.resolve_request_path(
            str(payload["display_path"]),
            root_id=requested_root_id or None,
        )
        root_id, canonical_relpath = storage.location_identity(path)
        if requested_root_id and root_id != requested_root_id:
            raise CleanroomException(409, "ROOT_ID_MISMATCH", "素材路径与来源根身份不匹配")
        prior_source_id = str(item.get("storage_root_id") or "")
        item["root_id"] = root_id
        item["storage_root_id"] = _storage_source_for_location(
            root_id, canonical_relpath, prior_source_id
        )
        item["canonical_relpath"] = canonical_relpath
        item.pop("full_sha256_cache", None)
    for cache_key in ("size_bytes", "modified_at", "sha256", "hash_mode"):
        if cache_key in payload and payload[cache_key] is not None and item.get(cache_key) != payload[cache_key]:
            item[cache_key] = payload[cache_key]
            item.pop("full_sha256_cache", None)
    item["version"] = int(item.get("version", 1)) + 1
    item["updated_at"] = storage.now_iso()
    revision = _bump(raw)
    return {"asset": dict(item), "revision": revision, "data_status": DATA_STATUS_OK}


def update_asset(asset_id: str, payload: dict[str, Any]) -> dict[str, Any]:
    """外部/显式写入口：强制携带 expected_version 执行 CAS。"""
    def mutate(raw: dict[str, Any]) -> Any:
        return _apply_asset_update(
            raw, asset_id, payload, expected_version=payload.get("expected_version")
        )
    return state().mutate(mutate)


def update_asset_internal(
    asset_id: str,
    payload: dict[str, Any],
    *,
    expected_version: int | None = None,
) -> dict[str, Any]:
    """后台受控内部写入口：缺省时在写事务内绑定当前 revision，仍走同一 CAS 语义。"""
    def mutate(raw: dict[str, Any]) -> Any:
        bound = int(raw.get("revision", 1)) if expected_version is None else expected_version
        return _apply_asset_update(raw, asset_id, payload, expected_version=bound)
    return state().mutate(mutate)


def rename_asset_file(
    asset_id: str, expected_version: int, new_name: str, display_path: str
) -> dict[str, Any]:
    """物理重命名已在事务内完成；本函数在同一注册表事务内记账并做 CAS。"""
    def mutate(raw: dict[str, Any]) -> Any:
        item = _require(raw, asset_id)
        current = int(item.get("version", 1))
        if expected_version != current:
            raise CleanroomException(
                409,
                "VERSION_CONFLICT",
                "素材版本冲突，请重新读取后重试",
                extra={
                    "expected_version": expected_version,
                    "current_version": current,
                },
                expose_extra_fields={"expected_version", "current_version"},
            )
        item["name"] = new_name
        item["display_path"] = display_path
        item["canonical_relpath"] = storage.canonical_relpath(display_path)
        if item.get("path_root_type") == storage.PATH_ROOT_TYPE_PROJECT_WORKSPACE:
            new_rel = storage.extract_project_workspace_relpath(display_path)
            if new_rel:
                item["workspace_relpath"] = new_rel
                meta = item.get("metadata")
                if isinstance(meta, dict):
                    meta["workspace_relpath"] = new_rel
        item.pop("full_sha256_cache", None)
        item["version"] = int(item.get("version", 1)) + 1
        item["updated_at"] = storage.now_iso()
        revision = _bump(raw)
        return {"asset": dict(item), "revision": revision, "data_status": DATA_STATUS_OK}
    result = state().mutate(mutate)
    _sync_project_manifests_best_effort(_collect_asset_project_ids(result["asset"]))
    return result


def archive_assets(asset_ids: list[str], expected_version: int | None) -> dict[str, Any]:
    """归档资产（不是删除）：移出活跃集合，可被 restore 恢复。"""
    def mutate(raw: dict[str, Any]) -> Any:
        _cas(raw, expected_version)
        archived = []
        for asset_id in asset_ids:
            item = raw["assets"].get(asset_id)
            if item is None:
                continue
            item = _require(raw, asset_id)
            if _is_builtin_record(item):
                raise CleanroomException(403, "BUILTIN_ASSET_PROTECTED",
                                         "内置资产不允许归档，如需移除请删除至回收站")
            item["archived"] = True
            item["archived_at"] = storage.now_iso()
            item["version"] = int(item.get("version", 1)) + 1
            archived.append(asset_id)
        revision = _bump(raw)
        return {"archived": archived, "count": len(archived),
                "assets": [dict(raw["assets"][aid]) for aid in archived],
                "revision": revision, "data_status": DATA_STATUS_OK}
    return state().mutate(mutate)


def delete_asset(asset_id: str, expected_version: int | None, context=None) -> dict[str, Any]:
    """删除资产：移入回收站并保留可恢复副本。

    同进同出不变量：资产注册表是资产存在性的唯一真源。工作流产物与
    工作流文档经 asset_hub_bridge 以同一 asset_id 同时登记在本注册表和素材库
    （AssetLibraryService），两份记录必须随删除/恢复同进同出：

    - 删除时把同 asset_id 的素材库条目一并移除，完整记录暂存进回收站条目
      payload["library_item"]；素材库没有同名条目时不做任何素材库改动。
    - 原子顺序：先移除素材库条目，素材库更新失败则整个删除失败（注册表未动）；
      素材库成功后注册表写入失败则回滚素材库移除，不留半程状态。
    - 恢复见 restore_from_recycle：暂存条目原样放回（同 id/同库/同分类/同字段，幂等）。
    """
    from gw.asset_library.service import default_asset_library_service
    snapshot = state().read()
    existing_item = _require(snapshot, asset_id)
    _cas(snapshot, expected_version, required=True)
    affected_pids = _collect_asset_project_ids([existing_item])
    library_item = default_asset_library_service.remove_item_snapshot(asset_id)
    try:
        def mutate(raw: dict[str, Any]) -> Any:
            item = _require(raw, asset_id)
            _cas(raw, expected_version, required=True)
            is_builtin = _is_builtin_record(item)
            del raw["assets"][asset_id]
            if is_builtin:
                deleted_builtins = raw.setdefault("deleted_builtin_luts", [])
                if asset_id not in deleted_builtins:
                    deleted_builtins.append(asset_id)
            payload = dict(item)
            if library_item is not None:
                payload["library_item"] = library_item
            entry_id = _seq(raw, "rcy_", raw["recycle_bin"].keys())
            raw["recycle_bin"][entry_id] = {"entry_id": entry_id, "kind": "asset", "asset_id": asset_id,
                                            "payload": payload, "deleted_at": storage.now_iso()}
            event_id = audit_sink.append_event(raw, "asset.deleted", asset_id, context)
            revision = _bump(raw)
            return {"event_id": event_id, "asset_id": asset_id, "deleted": True, "recycle_entry_id": entry_id,
                    "recycled": {"entry_id": entry_id, "asset_id": asset_id, "removed_previews": 0},
                    "revision": revision, "data_status": DATA_STATUS_OK}
        result = state().mutate(mutate)
        if affected_pids:
            _sync_project_manifests_best_effort(affected_pids)
        return result
    except Exception:
        if library_item is not None:
            default_asset_library_service.insert_item_snapshot(library_item)
        raise


def restore_from_recycle(entry_id: str, context=None, expected_version: int | None = None) -> dict[str, Any]:
    """从回收站恢复条目（同进同出：见 delete_asset docstring 的裁定）。

    回收站条目 payload["library_item"] 暂存过素材库条目时，恢复会把该条目原样放回
    素材库（同 id/同库/同分类/同字段；同 asset_id 已存在则幂等跳过），并从恢复的
    注册表记录中剥掉暂存键。原子顺序与删除对称：先回插素材库（失败即整体失败，
    注册表未动）；注册表恢复失败（404/409）则回滚刚插入的素材库条目。
    """
    from gw.asset_library.service import default_asset_library_service
    peek = state().read()
    _cas(peek, expected_version, required=True)
    existing = peek["recycle_bin"].get(entry_id)
    if existing is None:
        raise CleanroomException(404, "RECYCLE_ENTRY_NOT_FOUND", "回收站条目不存在")
    stashed = dict(existing.get("payload") or {}).get("library_item")
    inserted = False
    if existing["kind"] == "asset" and stashed is not None:
        from gw.core.asset_visibility import asset_visible
        if not asset_visible(existing.get("payload", {})):
            raise CleanroomException(404, "RECYCLE_ENTRY_NOT_FOUND", "回收站条目不存在")
        if existing["asset_id"] in peek["assets"]:
            raise CleanroomException(409, "ASSET_RESTORE_CONFLICT", "恢复目标资产已经存在")
        inserted = default_asset_library_service.insert_item_snapshot(stashed)
    try:
        def mutate(raw: dict[str, Any]) -> Any:
            _cas(raw, expected_version, required=True)
            entry = raw["recycle_bin"].get(entry_id)
            if entry is None:
                raise CleanroomException(404, "RECYCLE_ENTRY_NOT_FOUND", "回收站条目不存在")
            if entry["kind"] == "asset":
                from gw.core.asset_visibility import asset_visible
                if not asset_visible(entry.get('payload', {})):
                    raise CleanroomException(404, 'RECYCLE_ENTRY_NOT_FOUND', '回收站条目不存在')
                if entry["asset_id"] in raw["assets"]:
                    raise CleanroomException(409, "ASSET_RESTORE_CONFLICT", "恢复目标资产已经存在")
                payload = dict(entry["payload"])
                payload.pop("library_item", None)
                payload.pop("full_sha256_cache", None)
                if _is_builtin_record(payload):
                    payload["hidden"] = False
                raw["assets"][entry["asset_id"]] = payload
                deleted_builtins = raw.get("deleted_builtin_luts")
                if isinstance(deleted_builtins, list) and entry["asset_id"] in deleted_builtins:
                    raw["deleted_builtin_luts"] = [
                        aid for aid in deleted_builtins if aid != entry["asset_id"]
                    ]
                audit_sink.append_event(raw, "asset.recycle_restored", entry["asset_id"], context)
            del raw["recycle_bin"][entry_id]
            revision = _bump(raw)
            return {"entry_id": entry_id, "restored": True, "kind": entry["kind"],
                    "revision": revision, "data_status": DATA_STATUS_OK}
        result = state().mutate(mutate)
        restored_pids = _collect_asset_project_ids([existing.get("payload") or {}])
        if restored_pids:
            _sync_project_manifests_best_effort(restored_pids)
        return result
    except Exception:
        if inserted and isinstance(stashed, dict):
            default_asset_library_service.remove_item_snapshot(str(stashed.get("asset_id") or ""))
        raise


def restore_asset(asset_id: str, context=None, expected_version: int | None = None) -> dict[str, Any]:
    """从归档状态恢复资产：强制 expected_version CAS（注册表 revision 口径）。"""
    def mutate(raw: dict[str, Any]) -> Any:
        item = _require(raw, asset_id)
        _cas(raw, expected_version, required=True)
        was_archived = bool(item.get("archived"))
        item["archived"] = False
        item.pop("archived_at", None)
        if was_archived:
            audit_sink.append_event(raw, "asset.unarchived", asset_id, context)
        item["version"] = int(item.get("version", 1)) + 1
        revision = _bump(raw)
        return {"asset_id": asset_id, "restored": True, "revision": revision, "data_status": DATA_STATUS_OK}
    return state().mutate(mutate)


def assets_snapshot(asset_ids: list[str]) -> list[dict[str, Any]]:
    """回读一批资产；未登记的忽略（调用方负责 404 判定）。"""
    raw = state().read()
    from gw.core.asset_visibility import asset_visible
    return [dict(raw["assets"][a]) for a in asset_ids if a in raw["assets"] and asset_visible(raw['assets'][a])]


def remove_bridge_asset(asset_id: str, owner: str):
    """桥接清理只作用于已证明归属的记录，保留原始素材和其他主体。"""
    affected_pids: list[str] = []

    def mutate(raw):
        record = raw.get("assets", {}).get(asset_id)
        if record and record.get("metadata", {}).get("workflow_owner") == owner:
            affected_pids.extend(_collect_asset_project_ids([record]))
            del raw["assets"][asset_id]
            _bump(raw)

    result = state().mutate(mutate)
    if affected_pids:
        _sync_project_manifests_best_effort(affected_pids)
    return result


def register_asset_record(
    asset_id: str,
    name: str,
    kind: str,
    *,
    url: str | None = None,
    task_id: str | None = None,
    metadata: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """在底层注册表中登记或更新资产，保证 asset_id 稳定绑定。"""
    source_context = (metadata or {}).get("source_context", {})
    source_project_id = source_context.get("project_id") if isinstance(source_context, dict) else None
    has_workflow_owner = bool((metadata or {}).get("workflow_owner"))
    def mutate(raw: dict[str, Any]) -> Any:
        assets = raw.setdefault("assets", {})
        if asset_id in assets:
            record = assets[asset_id]
            old_owner = record.get("metadata", {}).get("workflow_owner")
            if old_owner != (metadata or {}).get("workflow_owner") and (old_owner or (metadata or {}).get("workflow_owner")):
                raise CleanroomException(409, "ASSET_OWNER_CONFLICT", "资产归属冲突")
            if (not has_workflow_owner or record.get("project_id") == source_project_id) and record.get("name") == name and record.get("kind") == kind and (not url or record.get("url") == url) and (not task_id or record.get("task_id") == task_id) and all(record.get("metadata", {}).get(key) == value for key, value in (metadata or {}).items()):
                return record
            record["name"] = name
            record["kind"] = kind
            record["updated_at"] = storage.now_iso()
            if url:
                record["url"] = url
            if task_id:
                record["task_id"] = task_id
            if metadata:
                record.setdefault("metadata", {}).update(metadata)
        else:
            record = _plain_asset(
                asset_id,
                name,
                kind,
                url=url,
                task_id=task_id,
                metadata=metadata or {},
            )
            assets[asset_id] = record
            raw.setdefault("sequences", {})[asset_id] = True
        # 来源由工作流入口按主体/生命周期校验；项目投影与该不可变来源同步。
        if has_workflow_owner:
            if source_project_id:
                record["project_id"] = source_project_id
            else:
                record.pop("project_id", None)
        _bump(raw)
        return record

    return state().mutate(mutate)
