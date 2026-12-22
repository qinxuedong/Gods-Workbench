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

"""剧集时间线服务层。"""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from copy import deepcopy
import math
from typing import Any

from gw.core.errors import CleanroomException, VersionConflictException
from gw.episode_pipeline import repository
from gw.media import audio_timing

ANIMATIC_ARTIFACT_KIND = "animatic"
ANIMATIC_MEDIA_TYPE = "animatic_frame"
ANIMATIC_AUDIO_FALLBACK_POLICIES = frozenset({"fail_closed", "degrade_silent"})


def _require_ascii_identifier(value: Any, *, field: str, code: str) -> str:
    """校验非空 ASCII 稳定标识，拒绝空白与路径分隔符。"""
    if not isinstance(value, str):
        raise CleanroomException(400, code, f"{field} 必须是字符串")
    cleaned = value.strip()
    if (
        not cleaned
        or len(cleaned) > 128
        or not cleaned.isascii()
        or any(ch.isspace() for ch in cleaned)
        or "/" in cleaned
        or "\\" in cleaned
        or ":" in cleaned
    ):
        raise CleanroomException(400, code, f"{field} 必须是非空 ASCII 稳定标识")
    return cleaned


def _require_positive_finite(value: Any, *, field: str, code: str) -> float:
    """校验有限正数时长（秒），拒绝布尔值、NaN、Inf 与非正数。"""
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise CleanroomException(400, code, f"{field} 必须是有限正数")
    number = float(value)
    if not math.isfinite(number) or number <= 0:
        raise CleanroomException(400, code, f"{field} 必须大于 0")
    return round(number, 6)


def build_animatic_manifest(
    *,
    project_id: str,
    pipeline_id: str,
    shots: Sequence[Mapping[str, Any]],
    audio_fallback_policy: str = "fail_closed",
    manifest_id: str | None = None,
) -> dict[str, Any]:
    """基于分镜与已登记素材/音频/字幕构建动态样片清单并锁定 target_duration。

    行为约束：
    - 镜头提供有效 ``audio_duration`` 时，即使同时传入 ``fallback_duration``，
      也严格以 ``audio_duration + pad``（复用 ``gw.media.audio_timing``）锁定
      ``target_duration``；
    - 缺少 TTS/音频时按 ``audio_fallback_policy`` 决策：默认 ``fail_closed``
      直接拒绝，显式 ``degrade_silent`` 且给出有效正数 ``fallback_duration``
      才降级记录；
    - 片段固定标注 ``media_type="animatic_frame"``，顶层固定
      ``artifact_kind="animatic"`` 与 ``is_final_video=False``，绝不伪造视频成片。
    """
    clean_project_id = _require_ascii_identifier(
        project_id, field="project_id", code="INVALID_ANIMATIC_REQUEST"
    )
    clean_pipeline_id = _require_ascii_identifier(
        pipeline_id, field="pipeline_id", code="INVALID_ANIMATIC_REQUEST"
    )
    policy = str(audio_fallback_policy or "").strip()
    if policy not in ANIMATIC_AUDIO_FALLBACK_POLICIES:
        raise CleanroomException(
            400,
            "INVALID_AUDIO_FALLBACK_POLICY",
            "audio_fallback_policy 仅支持 fail_closed 或 degrade_silent",
        )
    if isinstance(shots, (str, bytes)) or not isinstance(shots, Sequence) or not shots:
        raise CleanroomException(
            400, "INVALID_ANIMATIC_SHOTS", "shots 必须是非空分镜列表"
        )

    clips: list[dict[str, Any]] = []
    seen_shots: set[str] = set()
    locked_durations: dict[str, float] = {}
    degraded_shots: list[dict[str, Any]] = []
    auto_timing_map: dict[str, dict[str, Any]] = {}
    cursor = 0.0

    for shot in shots:
        if not isinstance(shot, Mapping):
            raise CleanroomException(
                400, "INVALID_ANIMATIC_SHOTS", "每个分镜项必须是对象"
            )
        shot_id = _require_ascii_identifier(
            shot.get("shot_id"), field="shot_id", code="INVALID_SHOT_ID"
        )
        if shot_id in seen_shots:
            raise CleanroomException(
                400, "DUPLICATE_SHOT_ID", f"shot_id {shot_id} 在样片分镜中必须唯一"
            )
        seen_shots.add(shot_id)

        visual_asset_id = _require_ascii_identifier(
            shot.get("visual_asset_id"),
            field="visual_asset_id",
            code="INVALID_VISUAL_ASSET_ID",
        )
        raw_audio_asset_id = shot.get("audio_asset_id")
        audio_asset_id = (
            _require_ascii_identifier(
                raw_audio_asset_id,
                field="audio_asset_id",
                code="INVALID_AUDIO_ASSET_ID",
            )
            if raw_audio_asset_id is not None
            else None
        )
        raw_subtitle_vtt = shot.get("subtitle_vtt")
        subtitle_vtt: str | None = None
        if raw_subtitle_vtt is not None:
            if not isinstance(raw_subtitle_vtt, str) or not raw_subtitle_vtt.strip():
                raise CleanroomException(
                    400, "INVALID_SUBTITLE_VTT", "subtitle_vtt 必须是非空字符串"
                )
            subtitle_vtt = raw_subtitle_vtt.strip()

        raw_audio_duration = shot.get("audio_duration")
        if raw_audio_duration is not None:
            pad_value = (
                audio_timing.DEFAULT_PAD_SECONDS
                if shot.get("pad") is None
                else shot.get("pad")
            )
            raw_words = shot.get("word_timestamps")
            if raw_words is not None:
                timing_record = audio_timing.calculate_timing(
                    shot_id=shot_id,
                    audio_duration=raw_audio_duration,
                    pad=pad_value,
                    word_timestamps=raw_words,
                    audio_asset_id=audio_asset_id,
                )
            else:
                audio_sec = audio_timing.extract_audio_duration(raw_audio_duration)
                target_sec = audio_timing.calculate_shot_duration(
                    audio_sec, pad=pad_value
                )
                timing_record = {
                    "shot_id": shot_id,
                    "audio_duration": audio_sec,
                    "pad": round(float(pad_value), 6),
                    "target_duration": target_sec,
                    "duration": target_sec,
                    "word_timestamps": [],
                }
                if audio_asset_id is not None:
                    timing_record["audio_asset_id"] = audio_asset_id
            target_duration = float(timing_record["target_duration"])
            auto_timing_map[shot_id] = timing_record
            audio_degraded = False
        else:
            if policy != "degrade_silent":
                raise CleanroomException(
                    400,
                    "ANIMATIC_AUDIO_MISSING",
                    f"镜头 {shot_id} 缺少音频时长且未启用静音降级",
                )
            if shot.get("fallback_duration") is None:
                raise CleanroomException(
                    400,
                    "ANIMATIC_AUDIO_MISSING",
                    f"镜头 {shot_id} 缺少音频时长且未提供有效 fallback_duration",
                )
            target_duration = _require_positive_finite(
                shot.get("fallback_duration"),
                field="fallback_duration",
                code="INVALID_FALLBACK_DURATION",
            )
            audio_degraded = True
            degraded_shots.append(
                {
                    "shot_id": shot_id,
                    "reason": "missing_tts_audio",
                    "fallback_duration": target_duration,
                }
            )

        clip: dict[str, Any] = {
            "shot_id": shot_id,
            "asset_id": visual_asset_id,
            "media_type": ANIMATIC_MEDIA_TYPE,
            "at": cursor,
            "duration": target_duration,
            "target_duration": target_duration,
            "duration_locked": True,
            "audio_degraded": audio_degraded,
            "overrides": {},
        }
        if audio_asset_id is not None:
            clip["audio_asset_id"] = audio_asset_id
        if subtitle_vtt is not None:
            clip["subtitle_vtt"] = subtitle_vtt
        clips.append(clip)
        locked_durations[shot_id] = target_duration
        cursor = round(cursor + target_duration, 6)

    if not degraded_shots:
        audio_mode = "full_audio"
    elif len(degraded_shots) == len(clips):
        audio_mode = "silent_degraded"
    else:
        audio_mode = "partial_degraded"

    resolved_manifest_id = (
        _require_ascii_identifier(
            manifest_id, field="manifest_id", code="INVALID_ANIMATIC_REQUEST"
        )
        if manifest_id is not None
        else f"animatic-{clean_pipeline_id}"
    )
    timeline_manifest: dict[str, Any] = {
        "manifest_id": resolved_manifest_id,
        "pipeline_id": clean_pipeline_id,
        "project_id": clean_project_id,
        "schema_version": "openfilm.timeline_manifest.v1",
        "version": 1,
        "tracks": [
            {
                "track_id": "animatic-video-01",
                "kind": "video",
                "clips": clips,
            }
        ],
        "metadata": {
            "animatic": {
                "artifact_kind": ANIMATIC_ARTIFACT_KIND,
                "is_final_video": False,
                "audio_mode": audio_mode,
                "audio_fallback_policy": policy,
                "total_duration": cursor,
                "locked_durations": dict(locked_durations),
                "degraded_shots": deepcopy(degraded_shots),
            },
            "auto_timing": auto_timing_map,
        },
    }
    return {
        "project_id": clean_project_id,
        "pipeline_id": clean_pipeline_id,
        "artifact_kind": ANIMATIC_ARTIFACT_KIND,
        "is_final_video": False,
        "audio_mode": audio_mode,
        "total_duration": cursor,
        "locked_durations": locked_durations,
        "degraded_shots": degraded_shots,
        "timeline_manifest": timeline_manifest,
    }


def generate_animatic(
    *,
    project_id: str,
    pipeline_id: str,
    shots: Sequence[Mapping[str, Any]],
    audio_fallback_policy: str = "fail_closed",
    persist_timeline: bool = False,
    expected_version: int | None = None,
    run_id: str | None = None,
    idempotency_key: str | None = None,
) -> dict[str, Any]:
    """动态样片最小可用生成入口；可选通过仓库 CAS 持久化 timeline_manifest。"""
    del idempotency_key
    built = build_animatic_manifest(
        project_id=project_id,
        pipeline_id=pipeline_id,
        shots=shots,
        audio_fallback_policy=audio_fallback_policy,
    )
    if run_id is not None:
        built["run_id"] = str(run_id)
    if not persist_timeline:
        built["persisted"] = False
        built["manifest_version"] = None
        return built

    manifest = built["timeline_manifest"]
    if expected_version is None:
        saved = repository.create_timeline_manifest(
            built["pipeline_id"],
            {"timeline_manifest": manifest},
        )
    else:
        if (
            isinstance(expected_version, bool)
            or not isinstance(expected_version, int)
            or expected_version < 1
        ):
            raise CleanroomException(
                400, "INVALID_VERSION", "expected_version 必须为正整数"
            )
        saved = repository.update_timeline_manifest(
            built["pipeline_id"],
            {"timeline_manifest": manifest, "expected_version": expected_version},
        )
    saved_manifest = saved["timeline_manifest"]
    built["timeline_manifest"] = saved_manifest
    built["persisted"] = True
    built["manifest_version"] = int(saved_manifest.get("version") or 1)
    return built


def replace_timeline_clip_with_video(
    manifest: Mapping[str, Any],
    *,
    shot_id: str,
    video_asset_id: str,
    video_src: str,
) -> dict[str, Any]:
    """原位升级一个时间线镜头，并保留剪辑师配置的所有 overrides。"""
    if not isinstance(manifest, Mapping):
        raise CleanroomException(
            400, "INVALID_TIMELINE_MANIFEST", "timeline_manifest 必须是对象"
        )
    shot = str(shot_id or "").strip()
    asset = str(video_asset_id or "").strip()
    source = str(video_src or "").strip()
    if not shot or not asset or not source:
        raise CleanroomException(
            400,
            "INVALID_TIMELINE_RELINK",
            "shot_id、video_asset_id 与 video_src 均不能为空",
        )

    updated = deepcopy(dict(manifest))
    tracks = updated.get("tracks")
    if not isinstance(tracks, list):
        raise CleanroomException(
            400, "INVALID_TIMELINE_MANIFEST", "timeline_manifest.tracks 必须是数组"
        )

    matches = []
    for track in tracks:
        if not isinstance(track, dict) or not isinstance(track.get("clips"), list):
            continue
        matches.extend(
            clip
            for clip in track["clips"]
            if isinstance(clip, dict) and clip.get("shot_id") == shot
        )
    if not matches:
        raise CleanroomException(
            404, "TIMELINE_CLIP_NOT_FOUND", "时间线中不存在指定 shot_id"
        )
    if len(matches) != 1:
        raise CleanroomException(
            409, "TIMELINE_CLIP_AMBIGUOUS", "时间线中指定 shot_id 不唯一"
        )

    clip = matches[0]
    overrides = clip.get("overrides")
    if overrides is None:
        overrides = {}
    if not isinstance(overrides, dict):
        raise CleanroomException(
            400, "INVALID_TIMELINE_MANIFEST", "片段 overrides 必须是对象"
        )

    clip["asset_id"] = asset
    clip["media_type"] = "video"
    clip["overrides"] = {**overrides, "src": source}
    return updated


def relink_timeline_video(
    pipeline_id: str,
    *,
    shot_id: str,
    video_asset_id: str,
    video_src: str,
    expected_version: int,
) -> dict[str, Any]:
    """在 timeline_manifest 上应用原位视频替换并通过仓库 CAS 持久化。"""
    if (
        isinstance(expected_version, bool)
        or not isinstance(expected_version, int)
        or expected_version < 1
    ):
        raise CleanroomException(
            400, "INVALID_VERSION", "expected_version 必须为正整数"
        )

    current = repository.get_timeline_manifest(pipeline_id)["timeline_manifest"]
    current_version = int(current.get("version") or 1)
    if expected_version != current_version:
        raise VersionConflictException(
            expected_version,
            current_version,
            "timeline_manifest 版本冲突，请重新读取后重试",
        )

    updated = replace_timeline_clip_with_video(
        current,
        shot_id=shot_id,
        video_asset_id=video_asset_id,
        video_src=video_src,
    )
    return repository.update_timeline_manifest(
        pipeline_id,
        {"timeline_manifest": updated, "expected_version": expected_version},
    )


def set_timeline_clip_lut(
    manifest: Mapping[str, Any],
    *,
    shot_id: str,
    lut_asset_id: str | None,
    intensity: float = 1.0,
) -> dict[str, Any]:
    """原位设置、调节或清除时间线单个片段的 ``overrides.lut``（纯变换，不修改入参）。

    - ``lut_asset_id`` 为 ``None`` 时清除片段的 ``overrides.lut``；
    - 否则经 ``repository.validate_timeline_clip_lut`` 校验资产存在且类型为 ``lut``。
    """
    if not isinstance(manifest, Mapping):
        raise CleanroomException(
            400, "INVALID_TIMELINE_MANIFEST", "timeline_manifest 必须是对象"
        )
    shot = str(shot_id or "").strip()
    if not shot:
        raise CleanroomException(400, "INVALID_TIMELINE_LUT", "shot_id 不能为空")

    updated = deepcopy(dict(manifest))
    tracks = updated.get("tracks")
    if not isinstance(tracks, list):
        raise CleanroomException(
            400, "INVALID_TIMELINE_MANIFEST", "timeline_manifest.tracks 必须是数组"
        )

    matches = []
    for track in tracks:
        if not isinstance(track, dict) or not isinstance(track.get("clips"), list):
            continue
        matches.extend(
            clip
            for clip in track["clips"]
            if isinstance(clip, dict) and clip.get("shot_id") == shot
        )
    if not matches:
        raise CleanroomException(
            404, "TIMELINE_CLIP_NOT_FOUND", "时间线中不存在指定 shot_id"
        )
    if len(matches) != 1:
        raise CleanroomException(
            409, "TIMELINE_CLIP_AMBIGUOUS", "时间线中指定 shot_id 不唯一"
        )

    clip = matches[0]
    overrides = clip.get("overrides")
    if overrides is None:
        overrides = {}
    if not isinstance(overrides, dict):
        raise CleanroomException(
            400, "INVALID_TIMELINE_MANIFEST", "片段 overrides 必须是对象"
        )

    next_overrides = dict(overrides)
    if lut_asset_id is None:
        next_overrides.pop("lut", None)
    else:
        normalized = repository.validate_timeline_clip_lut(
            {"lut_asset_id": lut_asset_id, "intensity": intensity}
        )
        next_overrides["lut"] = normalized
    clip["overrides"] = next_overrides
    return updated


def apply_timeline_clip_lut(
    pipeline_id: str,
    *,
    shot_id: str,
    lut_asset_id: str | None,
    expected_version: int,
    intensity: float = 1.0,
) -> dict[str, Any]:
    """在 timeline_manifest 上设置/清除片段 LUT 并通过仓库 CAS 持久化。"""
    if (
        isinstance(expected_version, bool)
        or not isinstance(expected_version, int)
        or expected_version < 1
    ):
        raise CleanroomException(
            400, "INVALID_VERSION", "expected_version 必须为正整数"
        )

    current = repository.get_timeline_manifest(pipeline_id)["timeline_manifest"]
    current_version = int(current.get("version") or 1)
    if expected_version != current_version:
        raise VersionConflictException(
            expected_version,
            current_version,
            "timeline_manifest 版本冲突，请重新读取后重试",
        )

    updated = set_timeline_clip_lut(
        current,
        shot_id=shot_id,
        lut_asset_id=lut_asset_id,
        intensity=intensity,
    )
    return repository.update_timeline_manifest(
        pipeline_id,
        {"timeline_manifest": updated, "expected_version": expected_version},
    )


def migrate_legacy_lut_override(
    raw_lut: Any,
    *,
    lut_assets: Sequence[Mapping[str, Any]] | None = None,
) -> dict[str, Any]:
    """将历史裸文件名 ``overrides.lut`` 显式迁移为已登记 LUT 资产引用。

    - 若已为对象结构，直接走标准校验并返回归一化结果；
    - 若为非空裸字符串，仅当在已登记 ``kind == "lut"`` 资产中按文件名唯一定位到目标时转换，
      找不到报 ``404 LUT_ASSET_NOT_FOUND``，重名冲突报 ``409 LEGACY_LUT_AMBIGUOUS``，绝不静默放行裸文件名。
    """
    if isinstance(raw_lut, Mapping):
        normalized = repository.validate_timeline_clip_lut(raw_lut)
        assert normalized is not None
        return normalized
    if not isinstance(raw_lut, str) or not raw_lut.strip():
        raise CleanroomException(
            400, "INVALID_TIMELINE_LUT", "待迁移的 overrides.lut 必须是非空裸文件名或标准对象"
        )
    target_name = raw_lut.strip().replace("\\", "/").rsplit("/", 1)[-1].lower()
    if lut_assets is None:
        from gw.asset_registry import repository as asset_registry_repository

        raw_state = asset_registry_repository.state().read()
        candidates = [
            item
            for item in (raw_state.get("assets") or {}).values()
            if isinstance(item, Mapping)
            and str(item.get("kind") or "").strip().lower() == "lut"
            and not item.get("trashed")
            and not item.get("deleted")
            and not item.get("deleted_at")
            and not item.get("hidden")
        ]
    else:
        candidates = [
            item
            for item in lut_assets
            if isinstance(item, Mapping)
            and str(item.get("kind") or "").strip().lower() == "lut"
            and not item.get("trashed")
            and not item.get("deleted")
            and not item.get("deleted_at")
        ]
    matched = [
        item
        for item in candidates
        if str(item.get("name") or "").strip().lower() == target_name
    ]
    if not matched:
        raise CleanroomException(
            404,
            "LUT_ASSET_NOT_FOUND",
            f"未在已登记 LUT 资产中找到 {target_name}",
        )
    if len(matched) > 1:
        raise CleanroomException(
            409,
            "LEGACY_LUT_AMBIGUOUS",
            f"存在多个同名 LUT 资产 {target_name}，请人工指定 lut_asset_id",
        )
    asset_id = str(matched[0].get("asset_id") or matched[0].get("id") or "").strip()
    if lut_assets is None:
        normalized = repository.validate_timeline_clip_lut(
            {"lut_asset_id": asset_id, "intensity": 1.0}
        )
        assert normalized is not None
        return normalized
    if not asset_id:
        raise CleanroomException(
            400, "INVALID_TIMELINE_LUT", "候选 LUT 资产缺少有效 asset_id"
        )
    return {"lut_asset_id": asset_id, "intensity": 1.0}
