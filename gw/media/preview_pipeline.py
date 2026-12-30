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

"""媒体子模块：preview_pipeline。"""

from __future__ import annotations

import hashlib
import os
import threading
import traceback
from pathlib import Path
from typing import Any, Literal

from gw.core import storage
from gw.core.errors import CleanroomException
from gw.media.thumbnail_render import ThumbnailFormat



def _repo() -> Any:
    from gw.media import repository as _r

    return _r


def _preview_source_identity_from_stat(stat: os.stat_result, path: Path | None = None) -> str:
    """从已取的 stat 结果算源身份摘要，保证 ETag 键与缓存键看到同一份源状态。"""
    raw = "%d:%d" % (stat.st_size, stat.st_mtime_ns)
    if path is not None and path.suffix.lower() in _repo()._FONT_SUFFIXES:
        raw += ":font-sample-v2"
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()[:12]

def _preview_source_identity(path: Path) -> str:
    """预览缓存键的源身份摘要：源文件 size + mtime_ns。

    源文件被替换（哪怕时间戳回拨）都会产生不同摘要，旧缓存不再命中，
    避免把过期图当成本次结果返回。
    """
    return _preview_source_identity_from_stat(path.stat(), path)

def _preview_cache_stem(key: str, width: int) -> str:
    """预览缓存文件名主干：``<key>-w<宽度>``，顺带复用安全字符校验。"""
    return _repo()._thumbnail_filename(key, width=width)[: -len(".jpg.png")]

def _preview_cache_name(
    key: str,
    width: int,
    identity: str,
    *,
    video: bool,
    image_format: Literal["png", "jxl", "webp"] = "png",
) -> str:
    """预览缓存文件名包含格式；视频帧预览继续使用 ``.frame.jpg``。

    宽度进入文件名，保证 256 / 512 各自独立命中互不覆盖。
    """
    stem = _preview_cache_stem(key, width)
    if video:
        return "%s-%s.frame.jpg" % (stem, identity)
    extension = {"png": ".jpg.png", "jxl": ".jxl", "webp": ".webp"}.get(
        image_format
    )
    if extension is None:
        raise CleanroomException(400, "INVALID_REQUEST", "缩略图格式不受支持")
    return "%s-%s%s" % (stem, identity, extension)

def _cached_preview_bytes(target: Path) -> bytes | None:
    """读取并校验缓存文件可解码；截断 / 非图片返回 None，由调用方清理重算。"""
    try:
        data = target.read_bytes()
    except OSError:
        return None
    if not data:
        return None
    suffix = target.suffix.lower()
    if suffix == ".jxl":
        if data.startswith(b"\x00\x00\x00\x0cJXL \r\n\x87\n") or data.startswith(
            b"\xff\x0a"
        ):
            return data
        return None
    if suffix == ".webp":
        # 原子写落盘已保证写入完整，按 RIFF 容器声明长度与头标记快速验真，免去整图 PIL 解码。
        if len(data) < 12 or data[:4] != b"RIFF" or data[8:12] != b"WEBP":
            return None
        declared_size = int.from_bytes(data[4:8], "little") + 8
        return data if len(data) >= declared_size else None
    if suffix == ".png":
        if len(data) >= 24 and data[:8] == b"\x89PNG\r\n\x1a\n" and b"IEND" in data[-12:]:
            return data
        return None
    if suffix in (".jpg", ".jpeg"):
        if len(data) >= 4 and data[:2] == b"\xff\xd8" and data[-2:] == b"\xff\xd9":
            return data
        return None
    Image = _repo()._pil()
    if Image is None:
        return None
    import io as _io

    try:
        with Image.open(_io.BytesIO(data)) as image:
            image.verify()
    except Exception:
        return None
    return data

def _image_pixel_width(target: Path) -> int | None:
    """只读图片头取像素宽度；解不出图片返回 None（不整图解码）。"""
    Image = _repo()._pil()
    if Image is None:
        return None
    try:
        with Image.open(target) as image:
            return int(image.size[0])
    except Exception:
        if target.suffix.lower() == ".jxl":
            import io as _io

            try:
                with Image.open(_io.BytesIO(_repo()._decode_jxl_source(target))) as image:
                    return int(image.size[0])
            except Exception:
                return None
        return None

def _resolve_effective_preview_format(
    settings: dict[str, Any], payload: dict[str, Any] | None = None
) -> tuple[ThumbnailFormat, bool]:
    """按请求显式回退参数与 Accept 协商当次响应格式，绝不改写用户设置。"""
    configured = _repo()._thumbnail_format(settings)
    if configured != "jxl":
        return configured, False
    fallback = str((payload or {}).get("fallback") or "").strip().lower()
    if fallback == "webp":
        return "webp", True
    accept = str((payload or {}).get("_accept") or "").strip().lower()
    if "image/webp" in accept and "image/jxl" not in accept:
        return "webp", True
    return configured, False

def _canonical_generated_hit(
    settings: dict[str, Any],
    source: Path,
    key: str,
    width: int,
    *,
    directory: Path | None = None,
    image_format: ThumbnailFormat | None = None,
) -> Path | None:
    """预生成缩略图是否可直接供预览复用。

    ``asset_id`` 命名的产物不含宽度，必须核对真实像素宽度，避免把其它宽度的图
    当成本次请求的宽度返回；``media-`` 命名的产物已带宽度，直接以新鲜度判定。
    """
    if directory is None:
        _, directory = _repo().resolve_cache_directory(settings, source)
    target_format = image_format or _repo()._thumbnail_format(settings)
    name = _repo()._thumbnail_filename(
        key,
        width=width if key.startswith("media-") else None,
        image_format=target_format,
    )
    target = directory / name
    if not _repo()._cache_is_fresh(target, source):
        return None
    if not key.startswith("media-") and _image_pixel_width(target) != width:
        return None
    return target

def _prune_stale_preview_cache(
    directory: Path,
    name_prefix: str,
    keep: Path,
    *,
    same_suffix_only: bool = False,
) -> None:
    """清理同素材同宽度的旧预览缓存（源身份变化后残留的孤儿文件）。"""
    try:
        entries = list(directory.glob(name_prefix + "*"))
    except OSError:
        return
    keep_suffix = keep.suffix.lower()
    for entry in entries:
        if entry == keep:
            continue
        if same_suffix_only and entry.suffix.lower() != keep_suffix:
            continue
        try:
            if entry.is_file():
                entry.unlink()
        except OSError:
            continue

_PREVIEW_DECODE_CONCURRENCY = max(4, min(8, (os.cpu_count() or 4) // 2 or 2))

_PREVIEW_DECODE_SEMAPHORE = threading.BoundedSemaphore(_PREVIEW_DECODE_CONCURRENCY)

_PREVIEW_DECODE_ACQUIRE_TIMEOUT = 1.5

_PREVIEW_BUSY_RETRY_AFTER = 1

def _live_preview_bytes(
    path: Path,
    width: int,
    *,
    video: bool,
    image_format: Literal["png", "jxl", "webp"] = "png",
) -> tuple[bytes, str]:
    """实时生成预览（缓存不可用时唯一出路），不写盘。

    仅在缓存未命中、需要实际解码/抽帧时获取全局并发信号量，防止冷加载
    瞬间并发拉起过多解码线程或 ffmpeg 子进程打满 CPU。
    槽位有界等待：并发饱和时快速返回结构化 503 PREVIEW_DECODE_BUSY
    与 Retry-After，避免请求线程无限堆积引发滚动雪崩。
    """
    acquired = _repo()._PREVIEW_DECODE_SEMAPHORE.acquire(timeout=_repo()._PREVIEW_DECODE_ACQUIRE_TIMEOUT)
    if not acquired:
        raise CleanroomException(
            503,
            "PREVIEW_DECODE_BUSY",
            "预览解码并发已饱和，请稍后重试",
            extra={
                "endpoint": "/api/media-preview",
                "unavailable": True,
                "retryable": True,
                "retry_after": _repo()._PREVIEW_BUSY_RETRY_AFTER,
            },
            expose_extra_fields={"endpoint", "unavailable", "retryable", "retry_after"},
        )
    try:
        if video:
            return _repo()._video_frame_bytes(path, width), "image/jpeg"
        extension = {"png": ".png", "jxl": ".jxl", "webp": ".webp"}[image_format]
        return (
            _repo()._thumbnail_bytes(path, width, image_format=image_format),
            _repo().MIME_BY_SUFFIX[extension],
        )
    finally:
        _repo()._PREVIEW_DECODE_SEMAPHORE.release()

def preview_etag(payload: dict[str, Any]) -> dict[str, Any] | None:
    """算 ``/api/media-preview`` 的强 ETag 及本次解析出的只读派生参数。

    键含素材身份、版本、源文件相对展示路径、源文件 size / mtime_ns、
    宽度、输出格式、MIME 与视频标记。源文件被替换、缩略图格式切换、宽度变化、
    切换素材版本都会得到不同 ETag，不会用 304 把旧图返回给调用方。

    该函数在 ``preview_bytes`` 之前调用：命中 If-None-Match 时直接 304，不触发
    PIL / ffmpeg，也不写缩略图磁盘缓存。输入无法解析时返回 ``None``，由
    ``preview_bytes`` 原样抛出既有的 403 / 404 / 503，不改变错误语义。
    """
    try:
        path = _repo()._resolve_input(payload)
        width = int((payload or {}).get("w") or 256)
        width = max(64, min(2048, width))
        video = path.suffix.lower() in _repo()._VIDEO_SUFFIXES
        settings = _repo().get_thumbnail_settings()
        image_format, format_overridden = _resolve_effective_preview_format(
            settings, payload
        )
        media_type = "image/jpeg" if video else _repo().MIME_BY_SUFFIX["." + image_format]
        _, cache_dir = _repo()._preview_cache_dir(settings, path)
        # 一次 stat 同时喂给 ETag 键与缩略图缓存键：两次 stat 之间源文件若被替换，
        # ETag 与缓存名会来自不同状态；同请求内复用也省掉一次 Windows 文件状态查询。
        stat = path.stat()
        identity = _preview_source_identity_from_stat(stat, path)
        source = storage.relative_display(path)
        key = "|".join(
            (
                str((payload or {}).get("asset_id") or "").strip(),
                str((payload or {}).get("version_id") or "").strip(),
                source,
                str(width),
                str(stat.st_size),
                str(stat.st_mtime_ns),
                identity,
                media_type,
                image_format,
                "video" if video else "image",
            )
        )
        return {
            "etag": '"%s"' % hashlib.sha256(key.encode("utf-8")).hexdigest()[:32],
            "path": path,
            "settings": settings,
            "cache_dir": cache_dir,
            "source": source,
            "identity": identity,
            "effective_format": image_format,
            "fallback": "webp" if format_overridden else None,
        }
    except (CleanroomException, OSError, ValueError, TypeError, KeyError):
        return None

def _preview_bytes_degraded(
    path: Path,
    width: int,
    *,
    video: bool,
    image_format: Literal["png", "jxl", "webp"],
    source: str,
    fallback_reason: str | None,
) -> dict[str, Any]:
    _repo()._count_preview_cache("degraded")
    try:
        data, media_type = _repo()._live_preview_bytes(
            path, width, video=video, image_format=image_format
        )
    except CleanroomException as live_exc:
        if (
            not video
            and image_format == "jxl"
            and path.suffix.lower() != ".jxl"
            and live_exc.code in ("FFMPEG_NOT_AVAILABLE", "JXL_ENCODING_FAILED")
        ):
            data, media_type = _repo()._live_preview_bytes(
                path, width, video=False, image_format="webp"
            )
            fallback_reason = "webp"
        else:
            raise
    res: dict[str, Any] = {"bytes": data, "media_type": media_type, "source": source}
    if fallback_reason:
        res["fallback"] = fallback_reason
    return res


def _try_preview_cache_hits(
    directory: Path,
    target: Path,
    path: Path,
    key: str,
    width: int,
    settings: dict[str, Any],
    *,
    video: bool,
    image_format: Literal["png", "jxl", "webp"],
    media_type: str,
    source: str,
    fallback_reason: str | None,
    same_suffix_prune: bool,
) -> dict[str, Any] | None:
    if _repo()._cache_is_fresh(target, path):
        cached = _cached_preview_bytes(target)
        if cached is not None:
            _repo()._count_preview_cache("hit")
            _prune_stale_preview_cache(
                directory,
                _preview_cache_stem(key, width) + "-",
                target,
                same_suffix_only=same_suffix_prune,
            )
            res: dict[str, Any] = {"bytes": cached, "media_type": media_type, "source": source}
            if fallback_reason:
                res["fallback"] = fallback_reason
            return res
        try:
            target.unlink()
        except OSError:
            pass
    if not video and path.suffix.lower() not in _repo()._FONT_SUFFIXES:
        try:
            canonical = _canonical_generated_hit(
                settings,
                path,
                key,
                width,
                directory=directory,
                image_format=image_format,
            )
        except (CleanroomException, OSError):
            canonical = None
        if canonical is not None:
            cached = _cached_preview_bytes(canonical)
            if cached is not None:
                _repo()._count_preview_cache("hit")
                _prune_stale_preview_cache(
                    directory,
                    _preview_cache_stem(key, width) + "-",
                    canonical,
                    same_suffix_only=same_suffix_prune,
                )
                hit_type = _repo().MIME_BY_SUFFIX.get(canonical.suffix.lower(), media_type)
                res = {"bytes": cached, "media_type": hit_type, "source": source}
                if fallback_reason:
                    res["fallback"] = fallback_reason
                return res
    return None


def _render_and_store_preview(
    directory: Path,
    target: Path,
    path: Path,
    key: str,
    width: int,
    identity: str,
    payload: dict[str, Any],
    *,
    video: bool,
    image_format: Literal["png", "jxl", "webp"],
    source: str,
    fallback_reason: str | None,
    same_suffix_prune: bool,
) -> dict[str, Any]:
    _repo()._count_preview_cache("miss")
    try:
        data, media_type = _repo()._live_preview_bytes(
            path, width, video=video, image_format=image_format
        )
    except CleanroomException as live_exc:
        if (
            not video
            and image_format == "jxl"
            and path.suffix.lower() != ".jxl"
            and live_exc.code in ("FFMPEG_NOT_AVAILABLE", "JXL_ENCODING_FAILED")
        ):
            fallback_reason = "webp"
            same_suffix_prune = True
            target = directory / _preview_cache_name(
                key, width, identity, video=False, image_format="webp"
            )
            data, media_type = _repo()._live_preview_bytes(
                path, width, video=False, image_format="webp"
            )
        else:
            raise
    try:
        _repo()._atomic_write_bytes(target, data, durable=False)
        if not (payload or {}).get("_skip_prune"):
            _prune_stale_preview_cache(
                directory,
                _preview_cache_stem(key, width) + "-",
                target,
                same_suffix_only=same_suffix_prune,
            )
    except (CleanroomException, OSError):
        _repo()._count_preview_cache("degraded")
    res: dict[str, Any] = {"bytes": data, "media_type": media_type, "source": source}
    if fallback_reason:
        res["fallback"] = fallback_reason
    return res


def preview_bytes(payload: dict[str, Any]) -> dict[str, Any]:
    """给图片/BMP 等返回真实重采样缩略字节；视频走 ffmpeg 抽帧。"""
    path = _repo()._resolve_input(payload)
    width = max(64, min(2048, int((payload or {}).get("w") or 256)))
    video = path.suffix.lower() in _repo()._VIDEO_SUFFIXES
    image_format: Literal["png", "jxl", "webp"] = _repo().DEFAULT_THUMBNAIL_FORMAT
    media_type = (
        "image/jpeg" if video else _repo().MIME_BY_SUFFIX["." + _repo().DEFAULT_THUMBNAIL_FORMAT]
    )
    asset_id = str((payload or {}).get("asset_id") or "").strip()
    key = _repo()._thumbnail_key(asset_id, path)
    prepared_source = (payload or {}).get("_source")
    source = prepared_source if isinstance(prepared_source, str) else storage.relative_display(path)
    fallback_reason: str | None = None
    same_suffix_prune = False
    try:
        prepared_identity = (payload or {}).get("_identity")
        identity = prepared_identity if isinstance(prepared_identity, str) else _preview_source_identity(path)
        prepared_settings = (payload or {}).get("_settings")
        settings = prepared_settings if isinstance(prepared_settings, dict) else _repo().get_thumbnail_settings()
        image_format, format_overridden = _resolve_effective_preview_format(settings, payload)
        if format_overridden and not video:
            fallback_reason = "webp"
            same_suffix_prune = True
        media_type = "image/jpeg" if video else _repo().MIME_BY_SUFFIX["." + image_format]
        prepared_dir = (payload or {}).get("_cache_dir")
        directory = prepared_dir if isinstance(prepared_dir, Path) else _repo().resolve_cache_directory(settings, path)[1]
        target = directory / _preview_cache_name(key, width, identity, video=video, image_format=image_format)
    except (CleanroomException, OSError) as exc:
        traceback.print_exception(type(exc), exc, exc.__traceback__)
        return _preview_bytes_degraded(
            path, width, video=video, image_format=image_format,
            source=source, fallback_reason=fallback_reason,
        )
    hit = _try_preview_cache_hits(
        directory, target, path, key, width, settings,
        video=video, image_format=image_format, media_type=media_type,
        source=source, fallback_reason=fallback_reason, same_suffix_prune=same_suffix_prune,
    )
    if hit is not None:
        return hit
    return _render_and_store_preview(
        directory, target, path, key, width, identity, payload,
        video=video, image_format=image_format, source=source,
        fallback_reason=fallback_reason, same_suffix_prune=same_suffix_prune,
    )

def _video_frame_bytes(path: Path, width: int) -> bytes:
    ffmpeg = _repo()._tool("ffmpeg")
    import tempfile

    with tempfile.TemporaryDirectory() as tmp:
        target = Path(tmp) / "frame.jpg"
        completed = _repo()._run(
            [
                ffmpeg,
                "-y",
                "-threads",
                "1",
                "-i",
                str(path),
                "-frames:v",
                "1",
                "-vf",
                "scale=%d:-1" % width,
                str(target),
            ]
        )
        if completed.returncode != 0 or not target.is_file():
            _repo()._unavailable("/api/media", "MEDIA_PROCESS_FAILED", "视频抽帧失败")
        return target.read_bytes()
