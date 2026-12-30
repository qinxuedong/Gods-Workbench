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

"""资产分类判定与列表元数据投影。"""

from __future__ import annotations

import base64
import copy
import json
from typing import Any

from gw.core.errors import CleanroomException

_ASSET_CATEGORY_EXTENSIONS = {
    "image": frozenset({
        "jpg", "jpeg", "png", "gif", "webp", "bmp", "tif", "tiff", "heic", "heif",
        "avif", "raw", "svg", "eps", "psd", "ai", "cdr", "hdr", "exr",
    }),
    "video": frozenset({"mp4", "mov", "mkv", "avi", "webm", "m4v", "flv", "wmv", "ts"}),
    "audio": frozenset({"mp3", "wav", "flac", "aac", "ogg", "m4a", "aiff", "aif", "wma", "opus"}),
    "document": frozenset({
        "txt", "csv", "tsv", "json", "xml", "html", "htm", "md", "markdown", "rtf", "doc", "docx",
        "odt", "ppt", "pptx", "odp", "xls", "xlsx", "ods", "pdf", "srt", "vtt", "yaml", "yml",
        "ass", "ssa",
    }),
    "model": frozenset({
        "stl", "3mf", "obj", "fbx", "gltf", "glb", "usd", "usdz", "step", "stp", "iges", "igs",
        "dxf", "ply", "3ds", "dae", "ifc", "wrl", "vrml", "blend", "c4d", "max", "ma", "mb",
        "ckpt", "safetensors", "pt", "pth", "onnx", "gguf",
    }),
    "font": frozenset({"ttf", "otf", "ttc", "otc", "woff", "woff2"}),
    "lut": frozenset({"cube"}),
}
_ASSET_CATEGORY_BY_EXTENSION = {
    extension: category
    for category, extensions in _ASSET_CATEGORY_EXTENSIONS.items()
    for extension in extensions
}

def _asset_extension(asset: dict[str, Any]) -> str:
    metadata = asset.get("metadata")
    metadata = metadata if isinstance(metadata, dict) else {}
    values = [
        asset.get("name"), asset.get("display_path"), asset.get("relative_path"), asset.get("file_name"),
        asset.get("filename"), metadata.get("name"), metadata.get("file_name"),
        metadata.get("filename"), metadata.get("original_filename"),
    ]
    direct_extension = str(metadata.get("extension") or metadata.get("file_extension") or "")
    values.append(direct_extension)
    for value in values:
        text = str(value or "").split("?", 1)[0].split("#", 1)[0].replace("\\", "/")
        name = text.rsplit("/", 1)[-1].strip().lower()
        extension = name.rsplit(".", 1)[-1] if "." in name else name.lstrip(".")
        if extension in _ASSET_CATEGORY_BY_EXTENSION:
            return extension
    return ""


def _asset_category(asset: dict[str, Any]) -> str:
    extension_category = _ASSET_CATEGORY_BY_EXTENSION.get(_asset_extension(asset))
    if extension_category:
        return extension_category
    kind = str(asset.get("kind") or asset.get("media_type") or asset.get("type") or "").lower()
    if kind == "text":
        return "document"
    return kind if kind in _ASSET_CATEGORY_EXTENSIONS else "other"

_ASSET_LIST_METADATA_FIELDS = (
    "source_id",
    "classification",
    "collect_sources",
    "preview_url",
    "width",
    "height",
    "frame_rate",
    "duration",
    "bitrate",
    "bit_rate",
    "audio_bitrate",
    "original_filename",
    "file_name",
    "filename",
    "extension",
    "file_extension",
    "workflow_id",
    "job_id",
)
_ASSET_LIST_VIDEO_SEGMENT_FIELDS = ("start_sec", "end_sec", "tags", "summary")
_ASSET_LIST_SOURCE_CONTEXT_FIELDS = ("project_id", "canvas_id")
_ASSET_LIST_COMFYUI_FIELDS = ("source", "has_workflow", "has_prompt_graph")

def _project_asset_metadata_for_list(metadata: Any) -> dict[str, Any]:
    """为列表视图保留轻量卡片字段，丢弃工作流、提示词与任意原始载荷。"""
    if not isinstance(metadata, dict):
        return {}
    result = {
        key: metadata[key]
        for key in _ASSET_LIST_METADATA_FIELDS
        if key in metadata
    }

    source_context = metadata.get("source_context")
    if isinstance(source_context, dict):
        projected_source = {
            key: source_context[key]
            for key in _ASSET_LIST_SOURCE_CONTEXT_FIELDS
            if key in source_context
        }
        if projected_source:
            result["source_context"] = projected_source

    lut = metadata.get("lut")
    if isinstance(lut, dict) and "preview_url" in lut:
        result["lut"] = {"preview_url": lut["preview_url"]}

    video_segments = metadata.get("video_segments")
    if isinstance(video_segments, list):
        result["video_segments"] = [
            {
                key: segment[key]
                for key in _ASSET_LIST_VIDEO_SEGMENT_FIELDS
                if key in segment
            }
            for segment in video_segments
            if isinstance(segment, dict)
        ]

    generation = metadata.get("generation")
    if isinstance(generation, dict):
        projected_generation: dict[str, Any] = {}
        comfyui = generation.get("comfyui")
        if isinstance(comfyui, dict):
            projected_comfyui = {
                key: comfyui[key]
                for key in _ASSET_LIST_COMFYUI_FIELDS
                if key in comfyui
            }
            if projected_comfyui:
                projected_generation["comfyui"] = projected_comfyui
        # 卡片列表仅投影提示词存在性标记，避免下发原始 prompt 长文本。
        prompt = generation.get("prompt")
        if (isinstance(prompt, str) and prompt.strip()) or generation.get("has_prompt") is True:
            projected_generation["has_prompt"] = True
        if projected_generation:
            result["generation"] = projected_generation
    return result


def _project_asset_list_response(payload: dict[str, Any], view: str | None) -> dict[str, Any]:
    """只投影显式卡片视图的分页结果，不改变存储记录或分页元数据。"""
    if view not in {"card", "grid", "list"}:
        return payload
    assets = payload.get("assets")
    if not isinstance(assets, list):
        return payload
    projected = []
    for asset in assets:
        if not isinstance(asset, dict):
            projected.append(asset)
            continue
        item = {**asset}
        if "metadata" in asset:
            item["metadata"] = _project_asset_metadata_for_list(asset.get("metadata"))
        projected.append(item)
    return {**payload, "assets": projected, "items": projected}


def _parse_board_sources_scope(board_sources: str | None) -> dict[str, Any] | None:
    if board_sources is None:
        return None
    try:
        board_scope = json.loads(board_sources)
        if (
            not isinstance(board_scope, dict)
            or set(board_scope) != {"visible", "known", "automatic", "automatic_only"}
            or any(
                not isinstance(board_scope[key], list)
                or any(not isinstance(value, str) or len(value) > 128 for value in board_scope[key])
                or len(board_scope[key]) > 500
                for key in ("visible", "known")
            )
            or any(type(board_scope[key]) is not bool for key in ("automatic", "automatic_only"))
        ):
            raise ValueError()
        return board_scope
    except (ValueError, TypeError):
        raise CleanroomException(400, "INVALID_REQUEST", "看板来源过滤无效") from None


def _decode_list_cursor(cursor: str, offset: int, fingerprint: str, current_collection_rev: int) -> int:
    try:
        if len(cursor) > 2048:
            raise ValueError()
        decoded = json.loads(base64.b64decode(cursor + "=" * (-len(cursor) % 4), altchars=b"-_", validate=True))
        cursor_keys = set(decoded) if isinstance(decoded, dict) else set()
        if (
            not isinstance(decoded, dict)
            or cursor_keys not in ({"offset", "revision", "query"}, {"offset", "revision", "query", "last_location"})
            or type(decoded["offset"]) is not int or decoded["offset"] < 0
            or type(decoded["revision"]) is not int or decoded["query"] != fingerprint
            or (offset and offset != decoded["offset"])
        ):
            raise ValueError()
        if "last_location" in decoded and (
            not isinstance(decoded["last_location"], dict)
            or set(decoded["last_location"]) != {"root_id", "canonical_relpath"}
            or not all(isinstance(value, str) for value in decoded["last_location"].values())
        ):
            raise ValueError()
    except (ValueError, TypeError, KeyError, UnicodeError):
        raise CleanroomException(400, "INVALID_CURSOR", "分页游标无效或不属于当前查询") from None
    if decoded["revision"] != current_collection_rev:
        raise CleanroomException(
            409, "VERSION_CONFLICT", "资产列表已变化，请从第一页重新读取",
            extra={"expected_version": decoded["revision"], "current_version": current_collection_rev},
            expose_extra_fields={"expected_version", "current_version"},
        )
    return decoded["offset"]


def _encode_list_cursor(next_offset: int, collection_revision: int, fingerprint: str, last_asset: dict[str, Any]) -> str:
    payload = {
        "offset": next_offset,
        "revision": collection_revision,
        "query": fingerprint,
        "last_location": {
            "root_id": str(last_asset.get("root_id") or ""),
            "canonical_relpath": str(last_asset.get("canonical_relpath") or ""),
        },
    }
    return base64.urlsafe_b64encode(json.dumps(payload, separators=(",", ":")).encode()).decode().rstrip("=")


def _filter_items_by_board_and_location(
    items: list[dict[str, Any]],
    board_scope: dict[str, Any] | None,
    folder_path: str | None,
    collection_id: str | None,
    is_builtin_fn: Any,
) -> list[dict[str, Any]]:
    if board_scope is not None:
        visible_sources = set(board_scope["visible"])
        known_sources = set(board_scope["known"])

        def _belongs_to_board(asset: dict[str, Any]) -> bool:
            if is_builtin_fn(asset):
                return True
            source = str(asset.get("storage_root_id") or "")
            if board_scope["automatic_only"]:
                return bool(visible_sources and board_scope["automatic"] and source not in known_sources)
            if source in known_sources:
                return source in visible_sources
            return bool(visible_sources and board_scope["automatic"])

        items = [item for item in items if _belongs_to_board(item)]
    if folder_path:
        selected_folder = folder_path.replace("\\", "/").strip("/")

        def _in_folder(asset: dict[str, Any]) -> bool:
            relative = str(asset.get("relative_path") or asset.get("canonical_relpath") or "").replace("\\", "/").strip("/")
            folder = relative.rpartition("/")[0]
            if selected_folder == "__root__":
                return not folder
            return folder == selected_folder or folder.startswith(selected_folder + "/")

        items = [item for item in items if _in_folder(item)]
    if collection_id:
        def _in_collection(asset: dict[str, Any]) -> bool:
            value = asset.get("collection_id")
            if value is None:
                value = asset.get("folder_id")
            if isinstance(value, (list, tuple, set)):
                return collection_id in {str(item) for item in value}
            return str(value or "") == collection_id

        items = [a for a in items if _in_collection(a)]
    return items


def _filter_items_by_attributes(
    items: list[dict[str, Any]],
    *,
    archived: bool | None,
    kind: str | None,
    cutoff: str | None,
    category: str | None,
    project_id: str | None,
    includes: list[str],
    excludes: list[str],
    tags_map: dict[str, Any],
) -> list[dict[str, Any]]:
    if archived is not None:
        items = [a for a in items if bool(a.get("archived")) == bool(archived)]
    if kind:
        normalized_kind = str(kind).lower()
        if normalized_kind in {*_ASSET_CATEGORY_EXTENSIONS, "other"}:
            items = [a for a in items if _asset_category(a) == normalized_kind]
        else:
            items = [a for a in items if str(a.get("kind") or "") == kind]
    if cutoff:
        items = [a for a in items if str(a.get("created_at") or "") >= cutoff]
    if category:
        if "," in str(category):
            categories = [part.strip().lower() for part in str(category).split(",") if part.strip()]
            valid_categories = {*_ASSET_CATEGORY_EXTENSIONS, "other"}
            if not categories or any(part not in valid_categories for part in categories):
                raise CleanroomException(400, "UNSUPPORTED_FILTER_VALUE", "不支持的资产分类筛选")
            category_set = set(categories)
            items = [a for a in items if _asset_category(a) in category_set]
        else:
            items = [a for a in items if _asset_category(a) == category]
    if project_id:
        if project_id == "__all__":
            items = [a for a in items if a.get("project_ids") or a.get("project_id")]
        else:
            items = [a for a in items if project_id in a.get("project_ids", []) or a.get("project_id") == project_id]

    def _tagged(asset: dict[str, Any], selected: str) -> bool:
        return selected in asset.get("tags", []) or any(
            str(tags_map.get(value, {}).get("name", "")).casefold() == selected.casefold()
            for value in asset.get("tags", [])
        )

    if includes:
        items = [a for a in items if all(_tagged(a, selected) for selected in includes)]
    if excludes:
        items = [a for a in items if not any(_tagged(a, selected) for selected in excludes)]
    return items


def _sort_asset_list_items(
    items: list[dict[str, Any]],
    *,
    ordering: str,
    query: str | None,
    search_mode: str,
    explicit_sort: str | None,
    lexical_tiers: dict[str, int],
    semantic_hits: dict[str, dict[str, Any]],
) -> None:
    items.sort(key=lambda a: a["asset_id"])
    if query and search_mode == "hybrid" and (explicit_sort is None or explicit_sort == "relevance"):
        from gw.asset_registry.hybrid_search import compute_asset_hybrid_rrf_scores

        visible_ids = {str(a.get("asset_id") or "") for a in items}
        created_at_by_id = {str(a.get("asset_id") or ""): str(a.get("created_at") or "") for a in items}
        rrf_scores = compute_asset_hybrid_rrf_scores(
            {aid: tier for aid, tier in lexical_tiers.items() if aid in visible_ids},
            created_at_by_id,
            {aid: sem for aid, sem in semantic_hits.items() if aid in visible_ids},
        )
        items.sort(key=lambda a: str(a.get("created_at") or ""), reverse=True)
        items.sort(key=lambda a: round(rrf_scores.get(str(a.get("asset_id") or ""), 0.0), 12), reverse=True)
    elif ordering in {"newest", "oldest"}:
        items.sort(key=lambda a: str(a.get("created_at") or ""), reverse=ordering == "newest")
    elif ordering == "name":
        items.sort(key=lambda a: str(a.get("name") or "").casefold())
    elif ordering == "size_desc":
        items.sort(key=lambda a: a.get("size_bytes") if type(a.get("size_bytes")) in {int, float} else -1, reverse=True)


def _attach_page_search_matches(
    page: list[dict[str, Any]],
    semantic_hits: dict[str, dict[str, Any]],
    transcript_matches: dict[str, list[dict[str, Any]]],
) -> None:
    for asset in page:
        aid = str(asset.get("asset_id") or "")
        sem = semantic_hits.get(aid)
        if sem is not None:
            asset["semantic_match"] = {
                "source": sem["source"],
                "distance": round(float(sem["distance"]), 4),
                "similarity": round(float(sem["similarity"]), 4),
            }
        matches = transcript_matches.get(aid)
        if matches:
            metadata = copy.deepcopy(asset.get("metadata") if isinstance(asset.get("metadata"), dict) else {})
            segments = metadata.get("video_segments")
            first = matches[0]
            segment_index = int(first["segment_idx"])
            if isinstance(segments, list) and 0 <= segment_index < len(segments) and isinstance(segments[segment_index], dict):
                segment = segments[segment_index]
                tags = list(segment.get("tags") or [])
                marker = f"[台词] {str(first.get('text') or '').strip()}"
                if marker not in tags:
                    segment["tags"] = [*tags, marker]
                segment["start_sec"] = float(first["start_sec"])
                segment["end_sec"] = float(first["end_sec"])
            asset["metadata"] = metadata
            asset["transcript_search_match"] = {
                "label": "[台词]",
                "segment_idx": segment_index,
                "start_sec": float(first["start_sec"]),
                "end_sec": float(first["end_sec"]),
                "text": str(first.get("text") or ""),
            }
