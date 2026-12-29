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

"""剧集动态样片镜头派生辅助函数（从时间线、流水线镜头或 S4 骨干提取）。"""

from __future__ import annotations

import json
import re
from typing import Any

from gw.core.errors import CleanroomException
from gw.episode_pipeline import repository as repo


def _safe_ascii_shot_id(raw_id: Any, index: int) -> str:
    text = str(raw_id or "").strip()
    if text:
        cleaned = re.sub(r"[^A-Za-z0-9_.-]+", "_", text).strip("_.-")
        if cleaned:
            return cleaned
    return f"SH{index + 1:03d}"


def _locate_s4_stage(pipeline: dict[str, Any]) -> dict[str, Any] | None:
    backbone = pipeline.get("backbone_stages")
    if isinstance(backbone, dict):
        cand = backbone.get("S4") or backbone.get("s4")
        return cand if isinstance(cand, dict) else None
    if isinstance(backbone, list):
        for entry in backbone:
            if not isinstance(entry, dict):
                continue
            code = str(entry.get("stage_code") or entry.get("stage_key") or "").strip().upper()
            if code == "S4":
                return entry
    return None


def _extract_shots_from_text(text: str) -> list[dict[str, Any]]:
    found_ids = re.findall(r"\b(?:SC\d+_SH\d+|SH\d+)\b", text, flags=re.IGNORECASE)
    if not found_ids:
        return []
    seen: set[str] = set()
    items: list[dict[str, Any]] = []
    for idx, sid in enumerate(found_ids):
        norm = _safe_ascii_shot_id(sid.upper(), idx)
        if norm in seen:
            continue
        seen.add(norm)
        items.append(
            {
                "shot_id": norm,
                "visual_asset_id": f"s4-placeholder-{norm}",
                "fallback_duration": 3.0,
            }
        )
    return items


def _normalize_backbone_shot(shot: dict[str, Any], index: int) -> dict[str, Any]:
    shot_id = _safe_ascii_shot_id(
        shot.get("shot_id") or shot.get("id") or shot.get("code"), index
    )
    visual_asset_id = str(
        shot.get("visual_asset_id")
        or shot.get("asset_id")
        or shot.get("image_asset_id")
        or shot.get("canvas_id")
        or f"s4-placeholder-{shot_id}"
    ).strip()
    item: dict[str, Any] = {"shot_id": shot_id, "visual_asset_id": visual_asset_id}
    if shot.get("audio_asset_id"):
        item["audio_asset_id"] = str(shot["audio_asset_id"]).strip()
    if shot.get("audio_duration") is not None:
        item["audio_duration"] = shot["audio_duration"]
    elif shot.get("fallback_duration") is not None:
        item["fallback_duration"] = shot["fallback_duration"]
    elif shot.get("duration") is not None:
        item["fallback_duration"] = shot["duration"]
    else:
        item["fallback_duration"] = 3.0
    if shot.get("subtitle_vtt"):
        item["subtitle_vtt"] = str(shot["subtitle_vtt"])
    return item


def extract_s4_shots_from_backbone(pipeline: dict[str, Any]) -> list[dict[str, Any]]:
    """当尚无 timeline_manifest 与顶层 shots 时，从已保存的 S4 backbone_stages.current_content 派生样片镜头。"""
    s4 = _locate_s4_stage(pipeline)
    if s4 is None:
        return []
    content = s4.get("current_content")
    if content is None:
        return []

    raw_list: list[Any] = []
    if isinstance(content, str):
        text = content.strip()
        if not text:
            return []
        try:
            content = json.loads(text)
        except (ValueError, TypeError):
            return _extract_shots_from_text(text)

    if isinstance(content, list):
        raw_list = content
    elif isinstance(content, dict):
        for key in ("shots", "storyboard_shots", "items"):
            candidate = content.get(key)
            if isinstance(candidate, list) and candidate:
                raw_list = candidate
                break
        if not raw_list:
            for text_key in ("text", "raw_text", "markdown"):
                raw_text = content.get(text_key)
                if isinstance(raw_text, str) and raw_text.strip():
                    return extract_s4_shots_from_backbone(
                        {"backbone_stages": {"S4": {"current_content": raw_text}}}
                    )

    return [
        _normalize_backbone_shot(shot, idx)
        for idx, shot in enumerate(raw_list)
        if isinstance(shot, dict)
    ]


def _normalize_clip_or_shot(entry: dict[str, Any]) -> dict[str, Any] | None:
    shot_id = str(entry.get("shot_id") or entry.get("id") or "").strip()
    visual_asset_id = str(
        entry.get("asset_id") or entry.get("visual_asset_id") or ""
    ).strip()
    if not shot_id or not visual_asset_id:
        return None
    item: dict[str, Any] = {"shot_id": shot_id, "visual_asset_id": visual_asset_id}
    if entry.get("audio_asset_id"):
        item["audio_asset_id"] = str(entry["audio_asset_id"]).strip()
    if entry.get("audio_duration") is not None:
        item["audio_duration"] = entry["audio_duration"]
    elif entry.get("duration") is not None:
        item["fallback_duration"] = entry["duration"]
    if entry.get("subtitle_vtt"):
        item["subtitle_vtt"] = str(entry["subtitle_vtt"])
    return item


def derive_animatic_shots_from_pipeline(
    pipeline_id: str, pipeline: dict[str, Any]
) -> list[dict[str, Any]]:
    """当请求体未显式传入 shots 时，从已持久化时间线或流水线镜头快照派生样片输入。"""
    derived: list[dict[str, Any]] = []
    try:
        stored = repo.get_timeline_manifest(pipeline_id)
        manifest = stored.get("timeline_manifest") if isinstance(stored, dict) else None
    except CleanroomException:
        manifest = None
    if isinstance(manifest, dict):
        for track in manifest.get("tracks") or []:
            if not isinstance(track, dict):
                continue
            if str(track.get("kind") or "video").lower() != "video":
                continue
            for clip in track.get("clips") or []:
                if not isinstance(clip, dict):
                    continue
                item = _normalize_clip_or_shot(clip)
                if item is not None:
                    derived.append(item)
    if derived:
        return derived

    raw_shots = pipeline.get("shots")
    shot_items = (
        list(raw_shots.values())
        if isinstance(raw_shots, dict)
        else (list(raw_shots) if isinstance(raw_shots, list) else [])
    )
    for shot in shot_items:
        if not isinstance(shot, dict):
            continue
        item = _normalize_clip_or_shot(shot)
        if item is not None:
            derived.append(item)
    if derived:
        return derived

    return extract_s4_shots_from_backbone(pipeline)
