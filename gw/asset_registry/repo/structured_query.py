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

"""影视工业元数据筛选、实体过滤索引缓存与结构化游标查询。"""

from __future__ import annotations

import base64
import hashlib
import json
import threading
from collections import Counter
from typing import Any

from pydantic import ValidationError

from gw.asset_registry.models import CinematographyAssetFilters
from gw.asset_registry.repo.list_filters import _asset_category
from gw.asset_registry.repo.media_paths import annotate_asset_provenance
from gw.asset_registry.repo.snapshots import (
    _is_removed_asset,
    _related_assets_for,
    _removed_root_ids,
    mounted_asset_hidden_filter,
    readonly_registry_snapshot,
)
from gw.asset_registry.repo.store import (
    _collection_revision,
    _hidden_builtin,
)
from gw.asset_registry.service import normalize_asset_query, parse_utc_datetime
from gw.cinematography.schema import MasterEntityType
from gw.core import storage
from gw.core.errors import CleanroomException

_ENTITY_FILTER_INDEX_CACHE_KEY: tuple[str, str] | None = None
_ENTITY_FILTER_INDEX_CACHE_VALUE: tuple[
    dict[str, tuple[str, str]], dict[str, set[str]], dict[tuple[str, str], set[str]]
] = ({}, {}, {})
_ENTITY_FILTER_INDEX_CACHE_LOCK = threading.RLock()

def _structured_cursor_fingerprint(normalized: dict[str, Any]) -> str:
    """游标只绑定规范化查询和当前认证主体的不可逆归属键。"""
    from gw.core.asset_visibility import asset_owner_key, current_auth_context

    context = current_auth_context.get()
    principal = asset_owner_key(context) if context is not None else "anonymous"
    payload = {"query": normalized, "principal": principal}
    return hashlib.sha256(
        json.dumps(payload, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode("utf-8")
    ).hexdigest()


def _structured_asset_facets(items: list[dict[str, Any]], raw: dict[str, Any]) -> dict[str, Any]:
    kinds = Counter(str(asset.get("kind") or "unknown") for asset in items)
    categories = Counter(_asset_category(asset) for asset in items)
    tag_counts = Counter(tag for asset in items for tag in set(asset.get("tags", [])))
    tags = [
        {**value, "count": tag_counts.get(value["tag_id"], 0)}
        for value in sorted(raw["tags"].values(), key=lambda item: item["tag_id"])
        if tag_counts.get(value["tag_id"], 0)
    ]
    return {
        "kinds": [{"name": name, "count": count} for name, count in sorted(kinds.items())],
        "categories": [{"name": name, "count": count} for name, count in sorted(categories.items())],
        "tags": tags,
        "collections": [],
        "roots": [],
        "revision": raw["revision"],
    }


def _structured_asset_projection(asset: dict[str, Any], *, include_preview: bool) -> dict[str, Any]:
    """把旧资产记录投影为 C11 稳定实体字段，不改变落盘记录。"""
    item = dict(asset)
    item.pop("id", None)
    item["entity_type"] = "asset"
    item["tag_id"] = list(asset.get("tags") or [])
    if not item.get("project_id") and asset.get("project_ids"):
        item["project_id"] = asset["project_ids"][0]
    item["status"] = "archived" if bool(asset.get("archived")) else "active"
    if include_preview:
        item["preview"] = {
            "availability": "not_integrated",
            "reason_code": "MEDIA_PROXY_NOT_INTEGRATED",
            "next_action": "use_asset_media_endpoint",
        }
    return item


def _separate_cinematography_filters(filters: Any) -> tuple[dict[str, Any], Any]:
    """把新摄制筛选从旧过滤器中分出，其余字段仍交给 C11 校验器。"""
    parsed = filters
    if isinstance(filters, str):
        stripped = filters.strip()
        if not stripped.startswith("{"):
            return {}, filters
        try:
            parsed = json.loads(stripped)
        except (TypeError, ValueError):
            return {}, filters
    if not isinstance(parsed, dict):
        return {}, filters

    fields = set(CinematographyAssetFilters.model_fields)
    selected = {key: value for key, value in parsed.items() if key in fields}
    if not selected:
        return {}, filters
    legacy = {key: value for key, value in parsed.items() if key not in fields}
    try:
        normalized = CinematographyAssetFilters.model_validate(selected)
    except ValidationError as exc:
        paths = sorted(
            {
                ".".join(str(part) for part in error.get("loc", ()))
                for error in exc.errors()
            }
        )
        field_paths = ", ".join(
            f"filters.{path}" if path else "filters" for path in paths
        ) or "filters"
        raise CleanroomException(
            400,
            "UNSUPPORTED_FILTER_VALUE",
            f"摄制或实体母库过滤字段无效：{field_paths}",
        ) from None
    return normalized.model_dump(mode="json", exclude_unset=True), legacy


def _asset_metadata_value(asset: dict[str, Any], field: str) -> Any:
    metadata = asset.get("metadata")
    if not isinstance(metadata, dict):
        metadata = {}
    for source in (
        metadata.get("cinematography"),
        asset.get("cinematography"),
        metadata,
        asset,
    ):
        if isinstance(source, dict) and source.get(field) is not None:
            return source[field]
    return None


def _matches_metadata_values(
    asset: dict[str, Any], field: str, expected: set[str]
) -> bool:
    value = _asset_metadata_value(asset, field)
    values = value if isinstance(value, (list, tuple, set)) else (value,)
    return any(
        str(getattr(item, "value", item)) in expected
        for item in values
        if item is not None
    )


def _asset_master_entity_ids(asset: dict[str, Any]) -> set[str]:
    metadata = asset.get("metadata")
    if not isinstance(metadata, dict):
        metadata = {}
    values = metadata.get("entity_ids", asset.get("entity_ids", []))
    if isinstance(values, str):
        values = [values]
    if not isinstance(values, (list, tuple, set)):
        return set()
    return {
        value.strip()
        for value in values
        if isinstance(value, str) and value.strip() and value.isascii()
    }


def _entity_filter_index() -> tuple[
    tuple[
        dict[str, tuple[str, str]],
        dict[str, set[str]],
        dict[tuple[str, str], set[str]],
    ],
    int,
]:
    """按本次读取的母库内容缓存实体 ID、类型及项目/类型组合索引。"""
    global _ENTITY_FILTER_INDEX_CACHE_KEY, _ENTITY_FILTER_INDEX_CACHE_VALUE

    from gw.entities import repository as entities_repository

    raw, _, entity_bytes = entities_repository.read_entities_snapshot()
    content_bytes = entity_bytes if entity_bytes is not None else b""
    revision = raw["revision"]
    records = raw["entities"]

    cache_key = (
        str(storage.data_root()),
        hashlib.sha256(content_bytes).hexdigest(),
    )
    with _ENTITY_FILTER_INDEX_CACHE_LOCK:
        if cache_key == _ENTITY_FILTER_INDEX_CACHE_KEY:
            return _ENTITY_FILTER_INDEX_CACHE_VALUE, revision

    by_id: dict[str, tuple[str, str]] = {}
    by_type: dict[str, set[str]] = {}
    by_project_type: dict[tuple[str, str], set[str]] = {}
    for key, record in records.items():
        if not isinstance(record, dict) or record.get("archived"):
            continue
        entity_id = record.get("entity_id")
        project_id = record.get("project_id")
        entity_type = record.get("entity_type")
        if (
            not isinstance(entity_id, str)
            or entity_id != str(key)
            or entity_id != entity_id.strip()
            or not entity_id
            or not entity_id.isascii()
            or any(char.isspace() for char in entity_id)
            or not isinstance(project_id, str)
            or project_id != project_id.strip()
            or not project_id
            or not project_id.isascii()
            or any(char.isspace() for char in project_id)
        ):
            continue
        try:
            normalized_type = MasterEntityType(entity_type).value
        except (TypeError, ValueError):
            continue
        by_id[entity_id] = (normalized_type, project_id)
        by_type.setdefault(normalized_type, set()).add(entity_id)
        by_project_type.setdefault(
            (project_id, normalized_type), set()
        ).add(entity_id)

    index = (by_id, by_type, by_project_type)
    with _ENTITY_FILTER_INDEX_CACHE_LOCK:
        if cache_key != _ENTITY_FILTER_INDEX_CACHE_KEY:
            _ENTITY_FILTER_INDEX_CACHE_KEY = cache_key
            _ENTITY_FILTER_INDEX_CACHE_VALUE = index
        return _ENTITY_FILTER_INDEX_CACHE_VALUE, revision


def _apply_cinematography_filters(
    items: list[dict[str, Any]],
    filters: dict[str, Any],
    *,
    entity_indexes: tuple[dict[str, tuple[str, str]], dict[str, set[str]], dict[tuple[str, str], set[str]]] | None = None,
) -> list[dict[str, Any]]:
    for field in (
        "shot_size",
        "camera_movement",
        "focal_length",
        "lighting_phase",
        "aspect_ratio",
    ):
        expected = set(filters.get(field) or [])
        if not expected:
            continue
        items = [
            asset
            for asset in items
            if _matches_metadata_values(asset, field, expected)
        ]

    selected_entity_ids = set(filters.get("entity_id") or [])
    selected_entity_types = set(filters.get("entity_type") or [])
    if selected_entity_ids or selected_entity_types:
        if entity_indexes is None:
            entity_indexes, _ = _entity_filter_index()
        by_id, by_type, by_project_type = entity_indexes
        raw_project_scope = filters.get("project_id") or []
        if isinstance(raw_project_scope, str):
            raw_project_scope = [raw_project_scope]
        project_scope = set(raw_project_scope)
        if selected_entity_ids:
            # 精确 ID 过滤直接查映射，避免随母库规模增长而扫描全部实体。
            eligible_ids = set()
            for entity_id in selected_entity_ids:
                record = by_id.get(entity_id)
                if record is None:
                    continue
                entity_type, entity_project_id = record
                if selected_entity_types and entity_type not in selected_entity_types:
                    continue
                if project_scope and entity_project_id not in project_scope:
                    continue
                eligible_ids.add(entity_id)
        elif project_scope:
            eligible_ids = set().union(
                *(
                    by_project_type.get((proj_id, entity_type), set())
                    for proj_id in project_scope
                    for entity_type in selected_entity_types
                )
            )
        else:
            eligible_ids = set().union(
                *(by_type.get(entity_type, set()) for entity_type in selected_entity_types)
            )
        items = [
            asset
            for asset in items
            if _asset_master_entity_ids(asset).intersection(eligible_ids)
        ]
    return items


def _decode_structured_cursor(
    cursor: str,
    offset: int,
    fingerprint: str,
    raw: dict[str, Any],
    has_entity_filter: bool,
    entity_revision: int | None,
) -> tuple[int, str]:
    try:
        if len(cursor) > 2048:
            raise ValueError()
        decoded = json.loads(base64.b64decode(cursor + "=" * (-len(cursor) % 4), altchars=b"-_", validate=True))
        expected_keys = {"offset", "revision", "query", "last_id"}
        if has_entity_filter:
            expected_keys.add("entity_revision")
        if (
            not isinstance(decoded, dict)
            or set(decoded) != expected_keys
            or type(decoded["offset"]) is not int or decoded["offset"] < 0
            or type(decoded["revision"]) is not int
            or (has_entity_filter and (type(decoded["entity_revision"]) is not int or decoded["entity_revision"] < 1))
            or decoded["query"] != fingerprint
            or (offset and offset != decoded["offset"])
            or not isinstance(decoded["last_id"], str)
        ):
            raise ValueError()
    except (ValueError, TypeError, KeyError, UnicodeError):
        raise CleanroomException(400, "INVALID_CURSOR", "分页游标无效或不属于当前查询") from None
    current_collection_rev = _collection_revision(raw)
    if decoded["revision"] != current_collection_rev:
        raise CleanroomException(
            409, "VERSION_CONFLICT", "资产列表已变化，请从第一页重新读取",
            extra={"expected_version": decoded["revision"], "current_version": current_collection_rev},
            expose_extra_fields={"expected_version", "current_version"},
        )
    if has_entity_filter and decoded["entity_revision"] != entity_revision:
        raise CleanroomException(
            409, "VERSION_CONFLICT", "实体母库已变化，请从第一页重新读取",
            extra={"expected_version": decoded["entity_revision"], "current_version": entity_revision},
            expose_extra_fields={"expected_version", "current_version"},
        )
    return decoded["offset"], decoded["last_id"]


def _matches_structured_text(asset: dict[str, Any], needle: str) -> bool:
    if needle in str(asset.get("name") or "").casefold() or needle in str(asset.get("asset_id") or "").casefold():
        return True
    if any(needle in str(tag_val).casefold() for tag_val in (asset.get("tags") or [])):
        return True
    for seg in (asset.get("metadata") or {}).get("video_segments") or []:
        if isinstance(seg, dict) and (
            any(needle in str(st).casefold() for st in (seg.get("tags") or []))
            or needle in str(seg.get("summary") or "").casefold()
        ):
            return True
    return False


def _filter_structured_items(
    items: list[dict[str, Any]],
    needle: str,
    filter_values: dict[str, Any],
    entity_indexes: tuple[dict[str, tuple[str, str]], dict[str, set[str]], dict[tuple[str, str], set[str]]] | None,
) -> list[dict[str, Any]]:
    if needle:
        items = [asset for asset in items if _matches_structured_text(asset, needle)]
    if filter_values.get("kind"):
        kinds = set(filter_values["kind"])
        items = [asset for asset in items if _asset_category(asset) in kinds]
    if filter_values.get("project_id"):
        projects = set(filter_values["project_id"])
        items = [
            asset for asset in items
            if projects.intersection(set(asset.get("project_ids") or []) | ({asset["project_id"]} if asset.get("project_id") else set()))
        ]
    if filter_values.get("tag_id"):
        tags = set(filter_values["tag_id"])
        items = [asset for asset in items if tags.intersection(set(asset.get("tags") or []))]
    if filter_values.get("status", {}).get("asset"):
        statuses = set(filter_values["status"]["asset"])
        items = [asset for asset in items if ("archived" if bool(asset.get("archived")) else "active") in statuses]
    if "created_at" in filter_values:
        window = filter_values["created_at"]
        start = parse_utc_datetime(window["from"]) if window.get("from") else None
        end = parse_utc_datetime(window["to"]) if window.get("to") else None
        filtered: list[dict[str, Any]] = []
        for asset in items:
            try:
                created = parse_utc_datetime(asset.get("created_at"))
            except CleanroomException:
                continue
            if (start is None or created >= start) and (end is None or created < end):
                filtered.append(asset)
        items = filtered
    return _apply_cinematography_filters(items, filter_values, entity_indexes=entity_indexes)


def _list_structured_assets(
    *,
    limit: int,
    offset: int,
    cursor: str | None,
    scope: Any,
    text: Any,
    filters: Any,
    sort: str | None,
    include: Any,
    include_removed: bool = False,
) -> dict[str, Any]:
    cinematography_filters, legacy_filters = _separate_cinematography_filters(filters)
    normalized = normalize_asset_query(scope=scope, text=text, filters=legacy_filters, sort=sort, limit=limit, include=include)
    normalized["filters"].update(cinematography_filters)
    raw = readonly_registry_snapshot()
    filter_values = normalized["filters"]
    has_entity_filter = bool(filter_values.get("entity_id") or filter_values.get("entity_type"))
    entity_indexes, entity_revision = _entity_filter_index() if has_entity_filter else (None, None)
    fingerprint = _structured_cursor_fingerprint(normalized)
    cursor_last_id: str | None = None
    if cursor:
        offset, cursor_last_id = _decode_structured_cursor(cursor, offset, fingerprint, raw, has_entity_filter, entity_revision)

    from gw.core.asset_visibility import asset_visible

    removed_ids = set() if include_removed else _removed_root_ids()
    hidden_filter = mounted_asset_hidden_filter()
    items = [
        dict(asset) for asset in raw["assets"].values()
        if asset_visible(asset) and not _hidden_builtin(asset) and not hidden_filter(asset)
        and (include_removed or not _is_removed_asset(asset, removed_ids))
    ]
    items = _filter_structured_items(items, normalized["text"].casefold(), filter_values, entity_indexes)
    items.sort(key=lambda asset: str(asset.get("asset_id") or ""))
    if normalized["sort"] in {"newest", "oldest"}:
        items.sort(key=lambda asset: str(asset.get("created_at") or ""), reverse=normalized["sort"] == "newest")
    elif normalized["sort"] == "name":
        items.sort(key=lambda asset: str(asset.get("name") or "").casefold())
    if cursor is not None and (offset == 0 or offset > len(items) or items[offset - 1].get("asset_id") != cursor_last_id):
        raise CleanroomException(400, "INVALID_CURSOR", "分页游标无效或不属于当前查询")

    total = len(items)
    page = annotate_asset_provenance(items[offset:offset + limit], raw=raw)
    has_more = offset + len(page) < total
    next_offset = offset + len(page) if has_more else None
    next_cursor = None
    if has_more:
        cursor_payload = {"offset": next_offset, "revision": _collection_revision(raw), "query": fingerprint, "last_id": page[-1]["asset_id"]}
        if has_entity_filter:
            cursor_payload["entity_revision"] = entity_revision
        next_cursor = base64.urlsafe_b64encode(json.dumps(cursor_payload, separators=(",", ":")).encode("utf-8")).decode("ascii").rstrip("=")

    include_values = set(normalized["include"])
    projected = [
        {**_structured_asset_projection(asset, include_preview="preview" in include_values), "related_assets": _related_assets_for(raw, asset)}
        for asset in page
    ]
    applied_filters: dict[str, Any] = {"scope": normalized["scope"], "sort": normalized["sort"]}
    if normalized["text"]:
        applied_filters["text"] = normalized["text"]
    applied_filters.update(filter_values)
    gaps = ["media_proxy_not_integrated"] if "preview" in include_values else []
    return {
        "assets": projected, "items": projected, "total": total, "total_known": True,
        "limit": limit, "offset": offset, "has_more": has_more, "next_offset": next_offset,
        "next_cursor": next_cursor, "revision": raw["revision"],
        "page": {"limit": limit, "has_more": has_more, "next_cursor": next_cursor, "collection_revision": _collection_revision(raw)},
        "applied_filters": applied_filters,
        "facets": _structured_asset_facets(items, raw) if "facets" in include_values else None,
        "data_status": "degraded" if gaps else "complete", "data_gaps": gaps,
    }
