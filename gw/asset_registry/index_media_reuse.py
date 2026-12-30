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

"""文件版本判定、音视频与图片元数据投影、重索引字段合并与跨根内容复用。"""

from __future__ import annotations

import hashlib
import importlib
import json
import math
import re
from pathlib import Path

from gw.asset_registry.enrich_state import _enrich_note_failure
from gw.asset_registry.index_state_store import (
    _CONTENT_FINGERPRINT_SAMPLE_BYTES,
    CONTENT_FINGERPRINT_FIELD,
    HASH_MODE_FULL,
)
from gw.core.errors import CleanroomException

FILE_VERSION_FIELDS = ("size_bytes", "mtime_ns", "ino", "dev")


def _file_version(info) -> dict:
    """由 stat 结果构造版本指纹（扫描与富化同一口径）。"""
    return {
        "size_bytes": int(getattr(info, "st_size", 0) or 0),
        "mtime_ns": int(getattr(info, "st_mtime_ns", 0) or 0),
        "ino": int(getattr(info, "st_ino", 0) or 0),
        "dev": int(getattr(info, "st_dev", 0) or 0),
    }


def _same_file_version(left: object, right: object) -> bool:
    """两个版本指纹是否逐字段相同；任一侧缺失/畸形一律判「不同」。

    缺失即未知（既有登记建于本改动之前），按不同处理让富化重新计算并补写
    指纹，宁可多算一次也不复用可能过期的旧结果。
    """
    if not isinstance(left, dict) or not isinstance(right, dict):
        return False
    for field in FILE_VERSION_FIELDS:
        if field not in left or field not in right:
            return False
        try:
            if int(left[field]) != int(right[field]):
                return False
        except (TypeError, ValueError):
            return False
    return True


_CACHE_BREAKING_FIELDS = {
    "storage_root_id",
    "canonical_relpath",
    "size_bytes",
    "sha256",
    "hash_mode",
    "modified_at",
}


def _video_frame_rate(path: Path) -> float | None:
    """读取真实帧率，供详情面板显示；探测失败返回 None（不阻断入库）。

    复用 ``gw.asset_registry.media_probe.probe`` 既有 ffprobe 口径，不新增
    ``gw/media/*`` 依赖，也不整片解码。
    """
    try:
        media_probe = importlib.import_module("gw.asset_registry.media_probe")
        probed = media_probe.probe(path)
    except Exception:  # noqa: BLE001 - 任何探测失败都不影响该条目入库
        return None
    try:
        value = float((probed or {}).get("fps") or 0)
    except (TypeError, ValueError):
        return None
    return value if math.isfinite(value) and value > 0 else None


def video_detail_fields(metadata: dict | None) -> dict:
    """把 ``metadata.video_metadata`` 的技术字段投影成详情面板读的扁平字段。

    前端详情面板读取的是资产顶层 ``width``/``height``/``frame_rate``（与
    ``import_assets`` 既有口径一致），而索引把技术元数据写在
    ``metadata.video_metadata``。这里给出唯一的投影口径，扫描与富化共用。
    """
    video = (metadata or {}).get("video_metadata")
    if not isinstance(video, dict):
        return {}
    fields: dict[str, float | int] = {}
    try:
        width = int(video.get("width") or 0)
        height = int(video.get("height") or 0)
    except (TypeError, ValueError):
        width = height = 0
    if width > 0 and height > 0:
        fields["width"] = width
        fields["height"] = height
    try:
        frame_rate = float(video.get("frame_rate") or 0)
    except (TypeError, ValueError):
        frame_rate = 0.0
    if math.isfinite(frame_rate) and frame_rate > 0:
        fields["frame_rate"] = round(frame_rate, 6)
    return fields


def image_detail_fields(metadata: dict | None) -> dict:
    """把 ``metadata.image_metadata`` 的技术字段投影成资产顶层扁平字段。"""
    image = (metadata or {}).get("image_metadata")
    if not isinstance(image, dict) or image.get("status") != "complete":
        return {}
    fields: dict[str, int | str] = {}
    try:
        width = int(image.get("width") or 0)
        height = int(image.get("height") or 0)
    except (TypeError, ValueError):
        width = height = 0
    if width > 0 and height > 0:
        fields["width"] = width
        fields["height"] = height
    codec = str(image.get("codec") or "").strip()
    if codec:
        fields["codec"] = codec
    return fields


def audio_detail_fields(metadata: dict | None) -> dict:
    """把 ``metadata.audio_metadata`` 的技术字段投影成资产顶层扁平字段。"""
    audio = (metadata or {}).get("audio_metadata")
    if not isinstance(audio, dict) or audio.get("status") != "complete":
        return {}
    fields: dict[str, float | str] = {}
    try:
        duration = float(audio.get("duration_sec") or 0)
    except (TypeError, ValueError):
        duration = 0.0
    if math.isfinite(duration) and duration > 0:
        fields["duration"] = round(duration, 6)
    codec = str(audio.get("codec") or "").strip()
    if codec:
        fields["codec"] = codec
    return fields


def _image_index_data(path: Path) -> dict:
    """为本地图片提取技术元数据；解析失败优雅降级，不阻断入库。"""
    try:
        media_probe = importlib.import_module("gw.asset_registry.media_probe")
        probed = media_probe.probe_image_metadata(path)
    except Exception:  # noqa: BLE001 - 任何探针异常均降级为 unavailable
        probed = {"status": "unavailable", "reason_code": "IMAGE_PROBE_FAILED"}
    if not isinstance(probed, dict):
        probed = {"status": "unavailable", "reason_code": "IMAGE_PROBE_FAILED"}
    return {"metadata": {"image_metadata": probed}, "duration": None}


def _audio_index_data(path: Path) -> dict:
    """为本地音频提取技术元数据；解析失败优雅降级，不阻断入库。"""
    try:
        media_probe = importlib.import_module("gw.asset_registry.media_probe")
        probed = media_probe.probe_audio_metadata(path)
    except Exception:  # noqa: BLE001 - 任何探针异常均降级为 unavailable
        probed = {"status": "unavailable", "reason_code": "AUDIO_PROBE_FAILED"}
    if not isinstance(probed, dict):
        probed = {"status": "unavailable", "reason_code": "AUDIO_PROBE_FAILED"}
    duration = None
    if probed.get("status") == "complete":
        try:
            raw_duration = float(probed.get("duration_sec") or 0)
        except (TypeError, ValueError):
            raw_duration = 0.0
        if math.isfinite(raw_duration) and raw_duration > 0:
            duration = round(raw_duration, 6)
    return {"metadata": {"audio_metadata": probed}, "duration": duration}


def _record_media_metadata_warning(summary: dict, metadata: dict | None) -> bool:
    """记录图片/音频探针降级原因分布，不计入 enrich.failed、不中断任务。"""
    if not isinstance(metadata, dict):
        return False
    for key in ("image_metadata", "audio_metadata"):
        meta = metadata.get(key)
        if isinstance(meta, dict) and meta.get("status") == "unavailable":
            reasons = dict(summary.get("media_metadata_failure_reasons", {}))
            reason = str(meta.get("reason_code") or "MEDIA_PROBE_FAILED")
            reasons[reason] = reasons.get(reason, 0) + 1
            summary["media_metadata_failure_reasons"] = reasons
            return True
    return False


def _video_index_data(path: Path) -> tuple[dict, float | None]:
    """为本地视频登记镜头与技术元数据，缩略图由后续按需提取。"""
    detect_scenes = importlib.import_module("gw.media.scene_detector").detect_scenes

    scenes = []
    try:
        scenes = detect_scenes(path)
    except CleanroomException as exc:
        return (
            {
                "video_segments": [],
                "video_metadata": {
                    "scene_detection_status": "unavailable",
                    "keyframe_status": "unavailable",
                    "reason_code": exc.code,
                    "source_url": None,
                },
            },
            None,
        )

    if not scenes:
        return (
            {
                "video_segments": [],
                "video_metadata": {
                    "scene_detection_status": "unavailable",
                    "keyframe_status": "unavailable",
                    "reason_code": "SCENE_DETECTION_FAILED",
                    "source_url": None,
                },
            },
            None,
        )

    first = scenes[0]
    duration = scenes[-1]["end_sec"]
    video_metadata = {
        "width": first["width"],
        "height": first["height"],
        "duration_sec": duration,
        "codec": first["codec"],
        "bit_rate": first.get("bit_rate"),
        "container": first.get("container") or path.suffix.lower().lstrip("."),
        "source_url": first.get("source_url"),
        "scene_detection_status": "complete",
        "keyframe_status": "pending",
    }
    # 详情面板要显示分辨率与帧率：帧率只能由 ffprobe 拿到，探测失败按缺省处理。
    frame_rate = _video_frame_rate(path)
    if frame_rate is not None:
        video_metadata["frame_rate"] = frame_rate
    return {"video_segments": scenes, "video_metadata": video_metadata}, duration


def _content_fingerprint_layout(size: int) -> list[tuple[int, int]]:
    """头/中/尾三块采样区间（offset, length），只依赖文件大小。"""
    size = max(0, int(size))
    sample = _CONTENT_FINGERPRINT_SAMPLE_BYTES
    if size == 0:
        return [(0, 0), (0, 0), (0, 0)]
    middle_offset = max(0, size // 2 - sample // 2)
    tail_offset = max(0, size - sample)
    return [
        (0, min(sample, size)),
        (middle_offset, min(sample, size - middle_offset)),
        (tail_offset, min(sample, size - tail_offset)),
    ]


def _empty_reuse_stats(fingerprint_unavailable: int = 0) -> dict:
    """ 跨根复用统计口径（条目级，仅统计本次富化任务条目）。"""
    return {
        "reused": 0,
        "pending_compute": 0,
        "partial_reused": 0,
        "skipped": 0,
        "ambiguous": 0,
        "hash_reused": 0,
        "video_reused": 0,
        "fingerprint_unavailable": int(fingerprint_unavailable or 0),
    }


def _reuse_scope_ids(job: dict) -> dict:
    """把任务作用域根/来源 ID 带进 result.reuse，供目录设置按资源文件夹展示。"""
    request = job.get("_request") if isinstance(job, dict) else None
    root_ids: set[str] = set()
    storage_root_ids: set[str] = set()
    scopes = request.get("scopes") if isinstance(request, dict) else None
    if isinstance(scopes, list):
        for scope in scopes:
            if not isinstance(scope, dict):
                continue
            if scope.get("root_id"):
                root_ids.add(str(scope["root_id"]))
            if scope.get("storage_root_id"):
                storage_root_ids.add(str(scope["storage_root_id"]))
    if isinstance(request, dict):
        for root_id in request.get("roots") or []:
            if root_id:
                root_ids.add(str(root_id))
    return {
        "root_ids": sorted(root_ids),
        "storage_root_ids": sorted(storage_root_ids),
    }


_REUSABLE_MEDIA_META_FAILURE_CODES = frozenset(
    {"IMAGE_PROBE_FAILED", "AUDIO_PROBE_FAILED"}
)


def _positive_int_value(value) -> bool:
    return not isinstance(value, bool) and isinstance(value, int) and value > 0


def _positive_float_value(value) -> bool:
    return (
        not isinstance(value, bool)
        and isinstance(value, (int, float))
        and math.isfinite(float(value))
        and float(value) > 0
    )


def _media_meta_complete(
    media_kind: str, record: dict | None, meta: dict | None
) -> bool:
    """判定图片/音频技术元数据是否完整（含顶层投影字段），防止残缺记录被增量跳过或复用。"""
    if not isinstance(meta, dict) or meta.get("status") != "complete":
        return False
    top = record if isinstance(record, dict) else {}
    if media_kind == "image":
        return (
            _positive_int_value(meta.get("width"))
            and _positive_int_value(meta.get("height"))
            and _positive_int_value(top.get("width"))
            and _positive_int_value(top.get("height"))
        )
    if media_kind == "audio":
        meta_codec = str(meta.get("codec") or "").strip()
        top_codec = str(top.get("codec") or "").strip()
        return (
            _positive_float_value(meta.get("duration_sec"))
            and bool(meta_codec)
            and _positive_float_value(top.get("duration"))
            and bool(top_codec)
        )
    return False


def _extract_reusable_video_payload(asset: dict, metadata: dict) -> tuple[str | None, str | None]:
    video_meta = metadata.get("video_metadata")
    segments = metadata.get("video_segments")
    if not (
        isinstance(video_meta, dict)
        and video_meta.get("scene_detection_status") == "complete"
        and isinstance(segments, list)
        and segments
    ):
        return None, None
    try:
        plain_segments = json.loads(json.dumps(segments, ensure_ascii=False))
        plain_video_meta = json.loads(json.dumps(video_meta, ensure_ascii=False))
        timing = []
        for segment in plain_segments:
            if not isinstance(segment, dict):
                raise ValueError("invalid segment")
            start = float(segment["start_sec"])
            end = float(segment["end_sec"])
            if not math.isfinite(start) or not math.isfinite(end) or end <= start:
                raise ValueError("invalid segment range")
            timing.append((round(start, 3), round(end, 3)))
        duration = asset.get("duration")
        if isinstance(duration, bool) or not isinstance(duration, (int, float)):
            duration = plain_video_meta.get("duration_sec")
        if (
            isinstance(duration, bool)
            or not isinstance(duration, (int, float))
            or not math.isfinite(float(duration))
        ):
            duration = None
        detail = video_detail_fields({"video_metadata": plain_video_meta})
        sig_payload = json.dumps(
            {"timing": timing, "duration": duration, "detail": detail},
            sort_keys=True,
            separators=(",", ":"),
        )
        sig = hashlib.sha256(sig_payload.encode("utf-8")).hexdigest()
        payload = json.dumps(
            {"video_segments": plain_segments, "video_metadata": plain_video_meta, "duration": duration},
            ensure_ascii=False, separators=(",", ":"),
        )
        return sig, payload
    except (KeyError, TypeError, ValueError):
        return None, None


def _extract_reusable_media_meta_payload(asset: dict, metadata: dict) -> tuple[str | None, str | None]:
    for media_kind, meta_key in (("image", "image_metadata"), ("audio", "audio_metadata")):
        raw_media_meta = metadata.get(meta_key)
        if not isinstance(raw_media_meta, dict):
            continue
        reusable = _media_meta_complete(media_kind, asset, raw_media_meta) or (
            raw_media_meta.get("status") == "unavailable"
            and raw_media_meta.get("reason_code") in _REUSABLE_MEDIA_META_FAILURE_CODES
        )
        if not reusable:
            continue
        try:
            plain_media_meta = json.loads(json.dumps(raw_media_meta, ensure_ascii=False))
            media_duration = None
            if media_kind == "audio":
                d_val = asset.get("duration")
                if isinstance(d_val, bool) or not isinstance(d_val, (int, float)):
                    d_val = plain_media_meta.get("duration_sec")
                if (
                    not isinstance(d_val, bool)
                    and isinstance(d_val, (int, float))
                    and math.isfinite(float(d_val))
                    and float(d_val) > 0
                ):
                    media_duration = round(float(d_val), 3)
            media_payload = {
                "kind": media_kind,
                "metadata": plain_media_meta,
                "duration": media_duration,
            }
            encoded_sig = json.dumps(
                media_payload, sort_keys=True, separators=(",", ":")
            ).encode("utf-8")
            sig = hashlib.sha256(encoded_sig).hexdigest()
            return sig, json.dumps(media_payload, ensure_ascii=False, separators=(",", ":"))
        except (KeyError, TypeError, ValueError):
            continue
    return None, None


def _reuse_entry_from_asset(asset: dict) -> dict | None:
    """从注册表资产抽出用于跨根复用的紧凑条目；只收有指纹且可继承的字段。"""
    fingerprint = str(asset.get(CONTENT_FINGERPRINT_FIELD) or "").strip().lower()
    size_bytes = asset.get("size_bytes")
    if not fingerprint or isinstance(size_bytes, bool) or not isinstance(size_bytes, int):
        return None
    raw_sha = str(asset.get("sha256") or "").strip().lower()
    is_full_sha = (
        asset.get("hash_mode") == HASH_MODE_FULL
        and bool(re.fullmatch(r"[0-9a-f]{64}", raw_sha))
    )
    full_sha256 = raw_sha if is_full_sha else None
    video_signature = video_payload_json = media_meta_signature = media_meta_payload_json = None
    metadata = asset.get("metadata")
    if isinstance(metadata, dict):
        video_signature, video_payload_json = _extract_reusable_video_payload(asset, metadata)
        media_meta_signature, media_meta_payload_json = _extract_reusable_media_meta_payload(asset, metadata)
    if not full_sha256 and not video_payload_json and not media_meta_payload_json:
        return None
    return {
        "fingerprint": fingerprint,
        "asset_id": str(asset.get("asset_id") or asset.get("id") or ""),
        "root_id": str(asset.get("root_id") or ""),
        "canonical_relpath": str(asset.get("canonical_relpath") or ""),
        "size_bytes": size_bytes,
        "full_sha256": full_sha256,
        "video_signature": video_signature,
        "video_payload_json": video_payload_json,
        "media_meta_signature": media_meta_signature,
        "media_meta_payload_json": media_meta_payload_json,
    }


def _resolve_consistent_payload(eligible: list[dict], sig_key: str, payload_key: str) -> tuple[dict | None, bool]:
    items = [c for c in eligible if c.get(sig_key) and c.get(payload_key)]
    if not items:
        return None, False
    if len({c[sig_key] for c in items}) > 1:
        return None, True
    chosen = sorted(
        items,
        key=lambda c: (c.get("asset_id") or "", c.get("root_id") or "", c.get("canonical_relpath") or ""),
    )[0]
    try:
        return json.loads(chosen[payload_key]), False
    except (TypeError, ValueError):
        return None, False


def _resolve_reuse_match(candidates: list[dict], *, size_bytes: int, identity: tuple[str, str]) -> dict | None:
    """按同大小 + 同采样指纹从候选中裁决唯一一致内容实体。"""
    eligible = [
        c for c in candidates
        if c.get("size_bytes") == size_bytes
        and ((c.get("root_id") or ""), (c.get("canonical_relpath") or "")) != identity
    ]
    if not eligible:
        return None
    full_hashes = {c["full_sha256"] for c in eligible if c.get("full_sha256")}
    if len(full_hashes) > 1:
        return {"full_sha256": None, "video": None, "ambiguous": True, "video_ambiguous": False}
    chosen_hash = next(iter(full_hashes)) if full_hashes else None
    video, video_ambiguous = _resolve_consistent_payload(
        eligible, "video_signature", "video_payload_json"
    )
    media_meta, media_meta_ambiguous = _resolve_consistent_payload(
        eligible, "media_meta_signature", "media_meta_payload_json"
    )
    if (
        not chosen_hash
        and video is None
        and not video_ambiguous
        and media_meta is None
        and not media_meta_ambiguous
    ):
        return None
    return {
        "full_sha256": chosen_hash,
        "video": video,
        "media_meta": media_meta,
        "ambiguous": False,
        "video_ambiguous": video_ambiguous,
        "media_meta_ambiguous": media_meta_ambiguous,
    }


def _merge_generation_metadata(current: object, scanned: object) -> object:
    """合并 reindex 扫描到的 ``generation``，保留 gw-workflow 来源与提示词。"""
    if not isinstance(scanned, dict):
        return current
    if not isinstance(current, dict):
        return scanned
    current_marker = current.get("comfyui")
    if not isinstance(current_marker, dict) or current_marker.get("source") != "gw-workflow":
        return scanned
    merged = dict(current)
    merged.update({key: value for key, value in scanned.items() if key != "comfyui"})
    scanned_marker = scanned.get("comfyui")
    marker = dict(current_marker)
    if isinstance(scanned_marker, dict):
        marker["has_workflow"] = bool(current_marker.get("has_workflow")) or bool(
            scanned_marker.get("has_workflow")
        )
        marker["has_prompt_graph"] = bool(
            current_marker.get("has_prompt_graph")
        ) or bool(scanned_marker.get("has_prompt_graph"))
    marker["source"] = "gw-workflow"
    merged["comfyui"] = marker
    return merged


def _invalidate_stale_version_fields(existing: dict, item_version: object) -> None:
    for stale in (
        "sha256",
        "hash_mode",
        "full_sha256_cache",
        "content_fingerprint",
        "duration",
        "width",
        "height",
        "frame_rate",
        "codec",
    ):
        existing.pop(stale, None)
    stale_metadata = existing.get("metadata")
    if isinstance(stale_metadata, dict):
        stale_metadata.pop("video_segments", None)
        stale_metadata.pop("video_metadata", None)
        stale_metadata.pop("image_metadata", None)
        stale_metadata.pop("audio_metadata", None)
    existing["scan_version"] = item_version


def _decode_shot_vector_frame(source: Path, sample_sec: float) -> bytes:
    """在索引任务运行时延迟加载媒体解码器，避免领域包循环依赖。"""
    decoder = importlib.import_module(
        "gw.media.keyframe_extractor"
    ).decode_keyframe_to_memory
    return decoder(source, sample_sec)


def _record_scene_detection_failure(summary, metadata):
    """汇总资产的检测失败，保留来源 reason_code 和已生成的元数据。"""
    video_meta = (metadata or {}).get("video_metadata") or {}
    if video_meta.get("scene_detection_status") != "unavailable":
        return False
    # R1（B3）：失败计数受 total 名额约束，与 enrich 主循环同一口径。
    _enrich_note_failure(summary)
    summary["warning"] = True
    # 进度与收据使用浅拷贝；新分布避免修改已发布的进度快照。
    reasons = dict(summary.get("scene_detection_failure_reasons", {}))
    reason = video_meta["reason_code"]
    reasons[reason] = reasons.get(reason, 0) + 1
    summary["scene_detection_failure_reasons"] = reasons
    return True
