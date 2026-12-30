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

"""资产列表综合查询、排序与分页编排。"""

from __future__ import annotations

import hashlib
import json
import sqlite3
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

from pydantic import ValidationError

from gw.asset_registry.models import CinematographyAssetFilters
from gw.asset_registry.repo.list_filters import (
    _attach_page_search_matches,
    _decode_list_cursor,
    _encode_list_cursor,
    _filter_items_by_attributes,
    _filter_items_by_board_and_location,
    _parse_board_sources_scope,
    _project_asset_list_response,
    _sort_asset_list_items,
)
from gw.asset_registry.repo.media_paths import annotate_asset_provenance
from gw.asset_registry.repo.projects_folders import _root_identity_groups
from gw.asset_registry.repo.shots_content import (
    _asset_content_label_text,
    _resolved_asset_tag_names,
)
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
    _collection_revision,
    _hidden_builtin,
    _is_builtin_record,
)
from gw.asset_registry.repo.structured_query import (
    _apply_cinematography_filters,
    _list_structured_assets,
)
from gw.asset_registry.repo.vector_settings import _semantic_visual_recall_for_assets
from gw.core.errors import CleanroomException


def _validate_legacy_cinematography(
    entity_type: str | None,
    entity_id: str | None,
    shot_size: str | None,
    camera_movement: str | None,
    focal_length: str | None,
    lighting_phase: str | None,
    aspect_ratio: str | None,
) -> dict[str, Any]:
    cinematography_input = {
        key: val
        for key, val in (
            ("entity_type", entity_type), ("entity_id", entity_id), ("shot_size", shot_size),
            ("camera_movement", camera_movement), ("focal_length", focal_length),
            ("lighting_phase", lighting_phase), ("aspect_ratio", aspect_ratio),
        )
        if val is not None
    }
    if not cinematography_input:
        return {}
    try:
        return CinematographyAssetFilters.model_validate(cinematography_input).model_dump(mode="json", exclude_unset=True)
    except ValidationError as exc:
        paths = sorted({".".join(str(part) for part in error.get("loc", ())) for error in exc.errors()})
        raise CleanroomException(400, "UNSUPPORTED_FILTER_VALUE", f"摄制或实体母库过滤字段无效：{', '.join(paths) or 'filters'}") from None


def _annotate_and_filter_root_availability(
    items: list[dict[str, Any]],
    root_id: str | None,
    include_removed: bool,
) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    root_facets: list[dict[str, Any]] = []
    if root_id or any(not item.get("is_remote") and (item.get("storage_root_id") or item.get("root_id")) for item in items):
        from gw.asset_registry import index_jobs

        root_facets = index_jobs.root_facets()
    root_availability = {str(r.get("id") or ""): str(r.get("availability") or "offline") for r in root_facets}
    root_reason = {str(r.get("id") or ""): str(r.get("availability_reason") or "") for r in root_facets}
    from gw.asset_registry import builtin_luts
    from gw.settings.service import default_storage_settings_service

    source_read_only = default_storage_settings_service.get_snapshot().local_library_read_only
    for item in items:
        source_id = str(item.get("storage_root_id") or "")
        asset_root_id = str(item.get("root_id") or "")
        item["can_recycle"] = builtin_luts.is_managed_lut_display_path(item.get("display_path"))
        if not item.get("is_remote") and (source_id or asset_root_id):
            avail_id = source_id or asset_root_id
            item["can_recycle"] = not source_read_only.get(avail_id, False) and root_availability.get(avail_id) == "available"
            item["root_availability"] = root_availability.get(avail_id, "offline")
            item["root_availability_reason"] = root_reason.get(avail_id, "MOUNT_ROOT_REMOVED")
    if root_id:
        group = _root_identity_groups(root_facets).get(str(root_id))
        if group is None:
            raise CleanroomException(404, "ROOT_NOT_FOUND", "素材来源根不存在")
        members = group["members"]
        items = [a for a in items if str(a.get("storage_root_id") or a.get("root_id") or "") in members]
    elif not include_removed:
        items = [a for a in items if a.get("root_availability") != "removed"]
    return items, root_facets


def _apply_query_search_filter(
    items: list[dict[str, Any]],
    query: str,
    raw: dict[str, Any],
) -> tuple[list[dict[str, Any]], str, str | None, str, dict[str, dict[str, Any]], dict[str, int], dict[str, list[dict[str, Any]]]]:
    transcript_matches: dict[str, list[dict[str, Any]]] = {}
    transcript_asset_ids: set[str] = set()
    try:
        from gw.asset_registry import asr_transcription
        from gw.asset_registry.transcript_index import search_transcripts

        if asr_transcription.settings()["enabled"]:
            for match in search_transcripts(query, limit=200):
                asset_key = str(match.get("asset_id") or "")
                transcript_asset_ids.add(asset_key)
                transcript_matches.setdefault(asset_key, []).append(match)
    except (OSError, RuntimeError, ValueError, sqlite3.Error):
        transcript_matches = {}
        transcript_asset_ids = set()

    search_mode, semantic_reason, retrieval_strategy, semantic_hits = _semantic_visual_recall_for_assets(query)
    needle = query.casefold()
    tags_map = raw.get("tags") if isinstance(raw.get("tags"), dict) else None
    lexical_tiers: dict[str, int] = {}

    def _classify_lexical_tier(a: dict[str, Any]) -> int | None:
        name_cf = str(a.get("name", "")).casefold()
        stem_cf = Path(str(a.get("name", ""))).stem.casefold() if a.get("name") else ""
        aid_cf = str(a.get("asset_id", "")).casefold()
        tag_names = [t.casefold() for t in _resolved_asset_tag_names(a, tags_map)]
        content_labels = [c.casefold() for c in _asset_content_label_text(a)]
        if needle in (name_cf, aid_cf) or (stem_cf and needle == stem_cf) or needle in tag_names or needle in content_labels:
            return 0
        if needle in name_cf or needle in aid_cf or any(needle in t for t in tag_names) or any(needle in c for c in content_labels):
            return 1
        if str(a.get("asset_id") or "") in transcript_asset_ids:
            return 2
        for seg in (a.get("metadata") or {}).get("video_segments") or []:
            if isinstance(seg, dict) and (any(needle in str(st).casefold() for st in (seg.get("tags") or [])) or needle in str(seg.get("summary") or "").casefold()):
                return 2
        return None

    matched_items: list[dict[str, Any]] = []
    for a in items:
        aid = str(a.get("asset_id") or "")
        tier = _classify_lexical_tier(a)
        if tier is not None:
            lexical_tiers[aid] = tier
        if tier is not None or aid in semantic_hits:
            matched_items.append(a)
    return matched_items, search_mode, semantic_reason, retrieval_strategy, semantic_hits, lexical_tiers, transcript_matches


def list_assets(limit: int, offset: int, query: str | None, kind: str | None,
                archived: bool | None, *, cursor: str | None = None, sort: str | None = None,
                view: str | None = None, category: str | None = None, tag: str | None = None,
                project_id: str | None = None, include_tags: str | None = None,
                exclude_tags: str | None = None, root_id: str | None = None,
                collection_id: str | None = None, recent_days: int | None = None,
                structured: bool = False, scope: Any = None, text: str | None = None,
                filters: Any = None, include: Any = None,
                entity_type: str | None = None, entity_id: str | None = None,
                shot_size: str | None = None, camera_movement: str | None = None,
                focal_length: str | None = None, lighting_phase: str | None = None,
                aspect_ratio: str | None = None, include_removed: bool = False,
                dynamic_limit: int | None = None, folder_path: str | None = None,
                board_sources: str | None = None) -> dict[str, Any]:
    if structured:
        if root_id or folder_path or board_sources or collection_id or any(
            v is not None for v in (kind, archived, category, tag, project_id, include_tags, exclude_tags, recent_days, entity_type, entity_id, shot_size, camera_movement, focal_length, lighting_phase, aspect_ratio)
        ):
            raise CleanroomException(400, "UNSUPPORTED_FILTER_VALUE", "结构化查询不能混用旧版过滤参数")
        return _project_asset_list_response(_list_structured_assets(limit=limit, offset=offset, cursor=cursor, scope=scope, text=text, filters=filters, sort=sort, include=include, include_removed=include_removed), view)
    cutoff = None
    if recent_days is not None:
        if type(recent_days) is not int or not 1 <= recent_days <= 36500:
            raise CleanroomException(400, "INVALID_REQUEST", "recent_days必须是1到36500的整数")
        cutoff = (datetime.now(UTC).replace(hour=0, minute=0, second=0, microsecond=0) - timedelta(days=recent_days)).strftime("%Y-%m-%dT%H:%M:%SZ")
    raw = readonly_registry_snapshot()
    ordering = sort or "asset_id"
    if ordering not in {"asset_id", "newest", "oldest", "name", "size_desc", "relevance"}:
        raise CleanroomException(400, "UNSUPPORTED_OPTION", "不支持的资产排序")
    if view and view not in {"card", "grid", "list"}:
        raise CleanroomException(400, "UNSUPPORTED_OPTION", "不支持的资产显示方式")
    normalized_cinematography = _validate_legacy_cinematography(entity_type, entity_id, shot_size, camera_movement, focal_length, lighting_phase, aspect_ratio)
    includes = sorted({part.strip() for part in (include_tags or "").split(",") if part.strip()})
    excludes = sorted({part.strip() for part in (exclude_tags or "").split(",") if part.strip()})
    cinematography_tokens = sorted((k, tuple(v) if isinstance(v, list) else v) for k, v in normalized_cinematography.items())
    board_scope = _parse_board_sources_scope(board_sources)
    fingerprint = hashlib.sha256(json.dumps([query or "", kind or "", archived, ordering, category or "", tag or "", project_id or "", includes, excludes, cutoff, root_id or "", collection_id or "", cinematography_tokens, folder_path or "", board_scope], ensure_ascii=False, sort_keys=True).encode("utf-8")).hexdigest()
    if cursor:
        offset = _decode_list_cursor(cursor, offset, fingerprint, _collection_revision(raw))
    from gw.core.asset_visibility import asset_visible
    removed_ids = set() if include_removed else _removed_root_ids()
    hidden_filter = mounted_asset_hidden_filter()
    items = [dict(a) for a in raw["assets"].values() if asset_visible(a) and not _hidden_builtin(a) and not hidden_filter(a) and (include_removed or not _is_removed_asset(a, removed_ids))]
    items, root_facets = _annotate_and_filter_root_availability(items, root_id, include_removed)
    items = _filter_items_by_board_and_location(items, board_scope, folder_path, collection_id, _is_builtin_record)
    items = _filter_items_by_attributes(items, archived=archived, kind=kind, cutoff=None, category=None, project_id=None, includes=[], excludes=[], tags_map=raw["tags"])
    search_mode, semantic_reason, retrieval_strategy = "lexical_only", None, "exact_float32"
    semantic_hits, lexical_tiers, transcript_matches = {}, {}, {}
    if query:
        items, search_mode, semantic_reason, retrieval_strategy, semantic_hits, lexical_tiers, transcript_matches = _apply_query_search_filter(items, query, raw)
    if tag:
        includes.append(tag)
    items = _filter_items_by_attributes(items, archived=None, kind=None, cutoff=cutoff, category=category, project_id=project_id, includes=includes, excludes=excludes, tags_map=raw["tags"])
    if normalized_cinematography:
        active_cine = dict(normalized_cinematography)
        if project_id and project_id != "__all__" and "project_id" not in active_cine:
            active_cine["project_id"] = [project_id]
        items = _apply_cinematography_filters(items, active_cine)
    _sort_asset_list_items(items, ordering=ordering, query=query, search_mode=search_mode, explicit_sort=sort, lexical_tiers=lexical_tiers, semantic_hits=semantic_hits)
    total = len(items)
    if dynamic_limit is not None:
        limit = min(limit, dynamic_limit)
    page = annotate_asset_provenance(items[offset:offset + limit], raw=raw, root_facets=root_facets)
    relation_index = _relation_target_index(raw)
    page = [{**asset, "related_assets": _related_assets_for(raw, asset, relation_index)} for asset in page]
    _attach_page_search_matches(page, semantic_hits, transcript_matches)
    has_more = offset + len(page) < total
    next_offset = offset + len(page) if has_more else None
    next_cursor = _encode_list_cursor(next_offset, _collection_revision(raw), fingerprint, page[-1]) if has_more and next_offset is not None else None
    return _project_asset_list_response({"assets": page, "items": page, "total": total, "total_known": True, "limit": limit, "offset": offset, "has_more": has_more, "next_offset": next_offset, "next_cursor": next_cursor, "revision": raw["revision"], "search_mode": search_mode, "semantic_reason": semantic_reason, "retrieval_strategy": retrieval_strategy, "data_status": DATA_STATUS_OK, "data_gaps": []}, view)
