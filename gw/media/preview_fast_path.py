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

"""媒体子模块：preview_fast_path。"""

from __future__ import annotations

import hashlib
import re
import stat
from pathlib import Path
from typing import Any

from gw.core import storage
from gw.core.errors import CleanroomException


def _repo() -> Any:
    from gw.media import repository as _r

    return _r


def preview_fast_cache(payload: dict[str, Any]) -> dict[str, Any] | None:
    """普通 asset_id 请求的只读新键快命中；不触碰源/NAS 路径。"""
    asset_id = str((payload or {}).get("asset_id") or "").strip()
    if not asset_id or any((payload or {}).get(key) for key in ("url", "path", "version_id", "image_version")):
        return None
    context = _repo()._registry_preview_context(asset_id)
    if context is None or context["scan_version"] is None:
        return None
    settings = _repo().get_thumbnail_settings()
    if str(settings.get("mode") or "source") != "source" or _repo()._cache_folder_name(settings) != _repo().DEFAULT_CACHE_FOLDER:
        return None
    try:
        width = max(64, min(2048, int((payload or {}).get("w") or 256)))
        image_format, format_overridden = _repo()._resolve_effective_preview_format(settings, payload)
        source = context["source_path"]
        parent = str(Path(source).parent)
        bucket_id = _repo()._preview_bucket_id(parent, context["allowed_state"])
        if not bucket_id or not re.fullmatch(r"[A-Za-z0-9_-]{1,128}", bucket_id):
            return None
        cache_root = _repo().cache_root_path(settings)
        bucket = cache_root / bucket_id
        video = Path(source).suffix.lower() in _repo()._VIDEO_SUFFIXES
        digest = _repo()._preview_cache_digest(context["asset"], context["scan_version"])
        formats = [image_format]
        # JXL 编码失败时既有路径会回退为 WebP；按实际已生成格式命中，
        # 即使 Accept 显式为 image/jxl，也要与该回退响应的 ETag 保持一致。
        if not video and image_format == "jxl":
            formats.append("webp")
        data = None
        cached_format = image_format
        for candidate_format in formats:
            target = bucket / _repo()._preview_cache_name(
                asset_id,
                width,
                digest,
                video=video,
                image_format=candidate_format,
            )
            if target.parent != bucket or not _repo()._cache_target_is_safe(cache_root, bucket, target):
                continue
            data = _repo()._cached_preview_bytes(target)
            if data is not None:
                cached_format = candidate_format
                break
        if data is None:
            return None
        media_type = "image/jpeg" if video else _repo().MIME_BY_SUFFIX["." + cached_format]
        etag = _repo()._preview_fast_etag(
            asset_id,
            context["asset"],
            width,
            cached_format,
            media_type,
            video,
            digest,
        )
        cacheable = bool(context["fingerprint"] and str((payload or {}).get("v") or "") == context["fingerprint"])
        result = {
            "bytes": data,
            "media_type": media_type,
            "etag": etag,
            "cacheable": cacheable,
        }
        if format_overridden or cached_format != image_format:
            result["fallback"] = "webp"
        return result
    except (CleanroomException, OSError, ValueError, TypeError, KeyError):
        return None

def _preview_cache_digest(asset: dict[str, Any], version: tuple[int, int, int, int]) -> str:
    canonical = storage.canonical_relpath(str(asset.get("canonical_relpath") or ""))
    identity = "|".join(
        (
            "qin-689-preview-v1-font-v2" if Path(canonical).suffix.lower() in _repo()._FONT_SUFFIXES else "qin-689-preview-v1",
            str(asset.get("root_id") or ""),
            canonical,
            *(str(value) for value in version),
        )
    )
    return hashlib.sha256(identity.encode("utf-8")).hexdigest()[:12]


def _preview_fast_etag(
    asset_id: str,
    asset: dict[str, Any],
    width: int,
    image_format: str,
    media_type: str,
    video: bool,
    digest: str,
) -> str:
    canonical = storage.canonical_relpath(str(asset.get("canonical_relpath") or ""))
    seed = "|".join(
        (
            "qin-689-etag-v1",
            asset_id,
            str(asset.get("root_id") or ""),
            canonical,
            str(width),
            image_format,
            media_type,
            "video" if video else "image",
            digest,
        )
    )
    return '"{}"'.format(hashlib.sha256(seed.encode("utf-8")).hexdigest()[:32])


def _cache_target_is_safe(root: Path, bucket: Path, target: Path) -> bool:
    try:
        root_info = root.lstat()
        bucket_info = bucket.lstat()
        target_info = target.lstat()
    except OSError:
        return False
    return (
        stat.S_ISDIR(root_info.st_mode)
        and not storage._is_reparse_point_info(root_info)
        and stat.S_ISDIR(bucket_info.st_mode)
        and not storage._is_reparse_point_info(bucket_info)
        and stat.S_ISREG(target_info.st_mode)
        and not storage._is_reparse_point_info(target_info)
    )


def _validate_fast_cache_source(
    payload: dict[str, Any], descriptor: dict[str, Any]
) -> tuple[str, Path, Path, dict[str, Any]] | None:
    asset_id = str((payload or {}).get("asset_id") or "").strip()
    if not asset_id or any((payload or {}).get(key) for key in ("url", "path", "version_id", "image_version")):
        return None
    path = descriptor.get("path")
    directory = descriptor.get("cache_dir")
    if not isinstance(path, Path) or not isinstance(directory, Path):
        return None
    try:
        settings = _repo().get_thumbnail_settings()
        if (
            str(settings.get("mode") or "source") != "source"
            or _repo()._cache_folder_name(settings) != _repo().DEFAULT_CACHE_FOLDER
        ):
            return None
    except CleanroomException:
        return None
    context = _repo()._registry_asset_identity(asset_id)
    if context is None:
        return None
    try:
        source_version = path.stat()
    except OSError:
        return None
    observed = (
        int(source_version.st_size),
        int(source_version.st_mtime_ns),
        int(getattr(source_version, "st_ino", 0) or 0),
        int(getattr(source_version, "st_dev", 0) or 0),
    )
    if observed != context["scan_version"]:
        return None
    if descriptor.get("identity") != _repo()._preview_source_identity_from_stat(source_version, path):
        return None
    return asset_id, path, directory, context


def write_preview_fast_cache(
    payload: dict[str, Any], descriptor: dict[str, Any], result: dict[str, Any]
) -> tuple[str, bool] | None:
    """Fallback 后把当前已校验字节写入 descriptor 的现网缓存目录。"""
    validated = _validate_fast_cache_source(payload, descriptor)
    if validated is None:
        return None
    asset_id, path, directory, context = validated
    try:
        width = max(64, min(2048, int((payload or {}).get("w") or 256)))
        video = path.suffix.lower() in _repo()._VIDEO_SUFFIXES
        image_format = str(
            descriptor.get("effective_format") or _repo().DEFAULT_THUMBNAIL_FORMAT
        )
        if result.get("fallback") == "webp" or result.get("media_type") == "image/webp":
            image_format = "webp"
        if image_format not in {"png", "jxl", "webp"}:
            return None
        media_type = str(result.get("media_type") or "")
        if video:
            media_type = "image/jpeg"
        elif media_type not in {"image/png", "image/jxl", "image/webp"}:
            return None
        elif _repo().MIME_BY_SUFFIX["." + image_format] != media_type:
            # descriptor 缺省/声明格式与回传 MIME 矛盾时拒绝写缓存，避免扩展名与内容不一致。
            return None
        digest = _repo()._preview_cache_digest(context["asset"], context["scan_version"])
        target = directory / _repo()._preview_cache_name(
            asset_id, width, digest, video=video, image_format=image_format
        )
        if target.parent != directory or not isinstance(result.get("bytes"), bytes):
            return None
        _repo()._atomic_write_bytes(target, result["bytes"], durable=False)
        info = target.lstat()
        if not stat.S_ISREG(info.st_mode) or storage._is_reparse_point_info(info):
            return None
        etag = _repo()._preview_fast_etag(
            asset_id, context["asset"], width, image_format, media_type, video, digest
        )
        cacheable = bool(
            context["fingerprint"]
            and str((payload or {}).get("v") or "") == context["fingerprint"]
        )
        return etag, cacheable
    except (CleanroomException, OSError, ValueError, TypeError):
        return None


def _decode_jxl_source(path: Path) -> bytes:
    ffmpeg = _repo().resolve_ffmpeg_tool("ffmpeg").path
    if ffmpeg:
        try:
            result = _repo().subprocess.run(
                [
                    ffmpeg,
                    "-hide_banner",
                    "-loglevel",
                    "error",
                    "-threads",
                    "1",
                    "-i",
                    str(path),
                    "-frames:v",
                    "1",
                    "-f",
                    "image2pipe",
                    "-vcodec",
                    "png",
                    "pipe:1",
                ],
                capture_output=True,
                timeout=_repo().FFMPEG_TIMEOUT,
                check=False,
            )
            if result.returncode == 0 and result.stdout:
                return result.stdout
        except (OSError, _repo().subprocess.TimeoutExpired):
            pass

    import tempfile

    from gw.core import jxl_tool

    djxl, _ = jxl_tool._find_tool("djxl")
    if djxl:
        try:
            with tempfile.TemporaryDirectory() as tmp:
                out_png = Path(tmp) / "decoded.png"
                result = _repo().subprocess.run(
                    [djxl, str(path), str(out_png)],
                    capture_output=True,
                    timeout=_repo().FFMPEG_TIMEOUT,
                    check=False,
                )
                if result.returncode == 0 and out_png.is_file():
                    decoded = out_png.read_bytes()
                    if decoded:
                        return decoded
        except (OSError, _repo().subprocess.TimeoutExpired):
            pass

    _repo()._unavailable("/api/media", "JXL_DECODE_FAILED", "JXL 素材解码失败")
    raise RuntimeError("JXL decode failed")


def _encode_jxl_thumbnail(png_bytes: bytes) -> bytes:
    ffmpeg = _repo()._tool("ffmpeg")
    result_bytes = b""
    for distance in (2.0, 3.0, 4.0, 5.0, 7.0, 10.0, 13.0, 15.0):
        try:
            result = _repo().subprocess.run(
                [
                    ffmpeg,
                    "-hide_banner",
                    "-loglevel",
                    "error",
                    "-threads",
                    "1",
                    "-f",
                    "image2pipe",
                    "-vcodec",
                    "png",
                    "-i",
                    "pipe:0",
                    "-frames:v",
                    "1",
                    "-c:v",
                    "libjxl",
                    "-distance",
                    str(distance),
                    "-effort",
                    "4",
                    "-f",
                    "image2pipe",
                    "pipe:1",
                ],
                input=png_bytes,
                capture_output=True,
                timeout=_repo().FFMPEG_TIMEOUT,
                check=False,
            )
        except (OSError, _repo().subprocess.TimeoutExpired):
            _repo()._unavailable(
                "/api/media", "JXL_ENCODING_FAILED", "JXL 缩略图编码失败"
            )
        if result.returncode != 0 or not result.stdout:
            _repo()._unavailable("/api/media", "JXL_ENCODING_FAILED", "JXL 缩略图编码失败")
        result_bytes = result.stdout
        if len(result_bytes) <= _repo().MAX_THUMBNAIL_BYTES:
            return result_bytes
    return result_bytes


def _pcm_envelope(path: Path) -> tuple[list[tuple[float, float]], float]:
    """把音频解码为 16-bit PCM 并按固定桶算真实包络，返回 (桶, 时长秒)。"""
    ffmpeg = _repo()._tool("ffmpeg")
    import array
    import tempfile

    with tempfile.TemporaryDirectory() as tmp:
        target = Path(tmp) / "audio.pcm"
        completed = _repo()._run(
            [
                ffmpeg,
                "-y",
                "-threads",
                "1",
                "-i",
                str(path),
                "-vn",
                "-f",
                "s16le",
                "-acodec",
                "pcm_s16le",
                "-ac",
                "1",
                "-ar",
                "16000",
                str(target),
            ]
        )
        if completed.returncode != 0 or not target.is_file():
            raise CleanroomException(400, "NO_AUDIO_STREAM", "该文件没有可解码的音频流")
        pcm = target.read_bytes()
    if len(pcm) < 2:
        raise CleanroomException(400, "NO_AUDIO_STREAM", "该文件没有可解码的音频流")
    samples = array.array("h")
    samples.frombytes(pcm[: len(pcm) - (len(pcm) % 2)])
    if not samples:
        raise CleanroomException(400, "NO_AUDIO_STREAM", "该文件没有可解码的音频流")
    sample_rate = 16000
    duration = len(samples) / float(sample_rate)
    bucket_count = min(_repo().WAVEFORM_BUCKETS, max(1, len(samples)))
    buckets: list[tuple[float, float]] = []
    size = len(samples) / float(bucket_count)
    for index in range(bucket_count):
        start = int(index * size)
        end = max(start + 1, int((index + 1) * size))
        chunk = samples[start:end]
        if not chunk:
            buckets.append((0.0, 0.0))
            continue
        minimum = min(chunk) / 32768.0
        maximum = max(chunk) / 32768.0
        buckets.append((round(minimum, 6), round(maximum, 6)))
    return buckets, duration


def waveform(payload: dict[str, Any]) -> dict[str, Any]:
    """用 ffmpeg 把音频解码为 16-bit PCM，再按固定桶算真实 RMS 包络。"""
    path = _repo()._resolve_input(payload)
    buckets, duration = _pcm_envelope(path)
    return {
        "duration": round(duration, 4),
        "minimum": [b[0] for b in buckets],
        "maximum": [b[1] for b in buckets],
        "bucket_count": len(buckets),
        "sample_rate": 16000,
        "data_status": "ok",
        "data_gaps": [],
    }
