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

"""媒体子模块：thumbnail_render。"""

from __future__ import annotations

import contextlib
import hashlib
from pathlib import Path
from typing import Any, Literal

from gw.core import storage
from gw.core.errors import CleanroomException



def _repo() -> Any:
    from gw.media import repository as _r

    return _r


ThumbnailFormat = Literal["jxl", "webp"]

MAX_THUMBNAIL_BYTES = 15 * 1024

_AUDIO_SUFFIXES = frozenset({".mp3", ".wav", ".flac", ".aac", ".ogg", ".m4a"})

_FONT_SUFFIXES = frozenset({".ttf", ".otf", ".ttc", ".otc", ".woff", ".woff2"})

_DOCUMENT_SUFFIXES = frozenset(
    {
        ".pdf", ".doc", ".docx", ".xls", ".xlsx", ".ppt", ".pptx",
        ".txt", ".md", ".json", ".csv", ".rtf", ".epub", ".srt", ".ass",
    }
)

_MODEL_SUFFIXES = frozenset(
    {".obj", ".fbx", ".glb", ".gltf", ".stl", ".blend", ".usd", ".usdz"}
)

_RENDER_KIND_LABELS = {
    "audio": "音频",
    "font": "字体",
    "model": "3D",
    "document": "文档",
    "other": "文件",
}

_PLACEHOLDER_BG = (20, 16, 12)

_PLACEHOLDER_FG = (232, 226, 214)

_PLACEHOLDER_ACCENT = (201, 162, 39)

_PLACEHOLDER_MUTED = (138, 130, 118)

def _preview_render_kind(path: Path) -> str:
    """判定缩略图渲染路径；未知后缀仍按位图尝试，失败时由调用方降级占位图。"""
    suffix = path.suffix.lower()
    if suffix in _repo()._VIDEO_SUFFIXES:
        return "video"
    if suffix in _AUDIO_SUFFIXES:
        return "audio"
    if suffix in _FONT_SUFFIXES:
        return "font"
    if suffix in _MODEL_SUFFIXES:
        return "model"
    if suffix in _DOCUMENT_SUFFIXES:
        return "document"
    return "image"

def _vendor_font(size: int):
    """加载仓库白名单中文字体；缺失或加载失败返回 None，由调用方回落默认字体。"""
    try:
        from PIL import ImageFont  # type: ignore
    except Exception:
        return None

    root = Path(__file__).resolve().parents[2]
    for name in ("SourceHanSansCN-Medium.otf", "SourceHanSansCN-Normal.otf"):
        candidate = root / "web" / "vendor" / "fonts" / name
        if not candidate.is_file():
            continue
        with contextlib.suppress(Exception):  # 字体加载失败则尝试下一候选字体
            return ImageFont.truetype(str(candidate), size)
    return None

def _image_font(size: int):
    """优先白名单中文字体，缺失时用 Pillow 默认字体，保证占位图永远能画出来。"""
    from PIL import ImageFont  # type: ignore

    font = _vendor_font(size)
    if font is not None:
        return font
    try:
        return ImageFont.load_default(size)
    except TypeError:
        return ImageFont.load_default()

def _encode_derived_image(image, image_format: str) -> bytes:
    """把派生预览图编码为目标缓存格式，沿用位图缩略图的体积上限策略。"""
    import io as _io

    if image_format == "webp":
        buffer = _io.BytesIO()
        for quality in (72, 60, 48, 36, 28, 24):
            buffer = _io.BytesIO()
            image.save(buffer, format="WEBP", quality=quality, method=6)
            if buffer.tell() <= MAX_THUMBNAIL_BYTES or quality == 24:
                break
        return buffer.getvalue()
    buffer = _io.BytesIO()
    image.save(buffer, format="PNG")
    if image_format == "jxl":
        return _repo()._encode_jxl_thumbnail(buffer.getvalue())
    return buffer.getvalue()

def _draw_centered_text(draw, text: str, font, fill, center_x: float, top: float) -> float:
    """按中心线绘制一行文本，返回该行底部坐标；不依赖字体的固定行高。"""
    try:
        left, top_box, right, bottom_box = draw.textbbox((0, 0), text, font=font)
    except Exception:
        return top
    draw.text(
        (center_x - (right - left) / 2 - left, top - top_box),
        text,
        font=font,
        fill=fill,
    )
    return top + (bottom_box - top_box)

def _placeholder_thumbnail_bytes(
    path: Path, width: int, image_format: str, render_kind: str
) -> bytes:
    """绘制类型占位图：扩展名徽标 + 文件名 + 类型标签，离线也能辨认素材。"""
    Image = _repo()._pil()
    if Image is None:
        _repo()._unavailable("/api/media", "PIL_NOT_AVAILABLE", "未安装 PIL，缩略图能力不可用")
    from PIL import ImageDraw  # type: ignore

    side = max(64, min(2048, int(width)))
    image = Image.new("RGB", (side, side), _PLACEHOLDER_BG)
    draw = ImageDraw.Draw(image)
    inset = max(3, side // 28)
    draw.rectangle(
        (inset, inset, side - inset, side - inset),
        outline=_PLACEHOLDER_ACCENT,
        width=max(1, side // 160),
    )

    extension = path.suffix.lower().lstrip(".").upper()
    badge = extension if extension and len(extension) <= 6 else _RENDER_KIND_LABELS.get(
        render_kind, "文件"
    )
    badge_font = _repo()._image_font(max(16, int(side * 0.24)))
    label_font = _repo()._image_font(max(9, side // 22))
    caption_font = _repo()._image_font(max(8, side // 26))

    center_x = side / 2
    badge_bottom = _repo()._draw_centered_text(
        draw, badge, badge_font, _PLACEHOLDER_ACCENT, center_x, side * 0.32
    )
    kind_label = _RENDER_KIND_LABELS.get(render_kind, "文件")
    label_bottom = _repo()._draw_centered_text(
        draw, kind_label, label_font, _PLACEHOLDER_FG, center_x, badge_bottom + side * 0.04
    )

    name = path.name or path.stem
    if len(name) > 24:
        name = name[:23] + "…"
    _repo()._draw_centered_text(
        draw, name, caption_font, _PLACEHOLDER_MUTED, center_x, label_bottom + side * 0.05
    )
    return _encode_derived_image(image.convert("RGBA"), image_format)

def _font_sample_thumbnail_bytes(path: Path, width: int, image_format: str) -> bytes:
    """渲染字体样张：用被预览字体本身绘制字形，加载失败时降级占位图。"""
    Image = _repo()._pil()
    if Image is None:
        _repo()._unavailable("/api/media", "PIL_NOT_AVAILABLE", "未安装 PIL，缩略图能力不可用")
    from PIL import ImageDraw, ImageFont  # type: ignore

    side = max(64, min(2048, int(width)))
    try:
        sample_font = ImageFont.truetype(str(path), int(side * 0.3))
    except Exception:
        return _placeholder_thumbnail_bytes(path, width, image_format, "font")

    image = Image.new("RGB", (side, side), _PLACEHOLDER_BG)
    draw = ImageDraw.Draw(image)
    inset = max(3, side // 28)
    draw.rectangle(
        (inset, inset, side - inset, side - inset),
        outline=_PLACEHOLDER_ACCENT,
        width=max(1, side // 160),
    )
    caption_font = _repo()._image_font(max(8, side // 26))
    center_x = side / 2
    # Pillow 缺字时绘制 .notdef；只展示字体真实支持的样例。
    try:
        missing = sample_font.getmask("\U0010ffff")
        missing_signature = (missing.size, bytes(missing))
    except (OSError, ValueError):
        return _placeholder_thumbnail_bytes(path, width, image_format, "font")

    def supported(text: str) -> bool:
        return all(
            (lambda mask: (mask.size, bytes(mask)) != missing_signature)(sample_font.getmask(char))
            for char in text
        )

    lines = [text for text in ("Aa", "永字八法") if supported(text)]
    if not lines:
        lines = [char for char in "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789" if supported(char)][:4]
        lines = ["".join(lines)] if lines else []
    if not lines:
        return _placeholder_thumbnail_bytes(path, width, image_format, "font")
    sample_bottom = side * 0.2
    for line in lines:
        # 横向字样按卡片宽度缩小，避免四个中文字被两边裁切。
        line_width = sample_font.getlength(line)
        line_font = sample_font
        if line_width > side * 0.82:
            size = max(1, int(sample_font.size * side * 0.82 / line_width))
            line_font = sample_font.font_variant(size=size)
        sample_bottom = _repo()._draw_centered_text(
            draw, line, line_font, _PLACEHOLDER_FG, center_x, sample_bottom
        ) + side * 0.02
    name = path.stem
    if len(name) > 22:
        name = name[:21] + "…"
    _repo()._draw_centered_text(
        draw, name, caption_font, _PLACEHOLDER_MUTED, center_x, sample_bottom + side * 0.05
    )
    return _encode_derived_image(image.convert("RGBA"), image_format)

def _audio_waveform_thumbnail_bytes(path: Path, width: int, image_format: str) -> bytes:
    """把真实 PCM 包络画成波形缩略图；解码失败时由调用方降级占位图。"""
    Image = _repo()._pil()
    if Image is None:
        _repo()._unavailable("/api/media", "PIL_NOT_AVAILABLE", "未安装 PIL，缩略图能力不可用")
    from PIL import ImageDraw  # type: ignore

    buckets, _duration = _repo()._pcm_envelope(path)
    side = max(64, min(2048, int(width)))
    image = Image.new("RGB", (side, side), _PLACEHOLDER_BG)
    draw = ImageDraw.Draw(image)
    center_y = side / 2
    draw.line((0, center_y, side, center_y), fill=_PLACEHOLDER_MUTED, width=1)

    count = len(buckets)
    if count:
        step = side / float(count)
        half = side * 0.36
        for index, (minimum, maximum) in enumerate(buckets):
            x = int(index * step)
            draw.line(
                (x, center_y - maximum * half, x, center_y - minimum * half),
                fill=_PLACEHOLDER_ACCENT,
                width=max(1, int(step)),
            )

    caption_font = _repo()._image_font(max(8, side // 26))
    name = path.name
    if len(name) > 24:
        name = name[:23] + "…"
    _repo()._draw_centered_text(
        draw, name, caption_font, _PLACEHOLDER_MUTED, side / 2, side * 0.88
    )
    return _encode_derived_image(image.convert("RGBA"), image_format)

def _derived_thumbnail_bytes(
    path: Path, width: int, image_format: str, render_kind: str
) -> bytes:
    """非位图素材的派生预览：音频波形 / 字体样张 / 其余类型占位图。"""
    if render_kind == "audio":
        with contextlib.suppress(Exception):  # 音频波形生成失败时回退通用占位图
            return _audio_waveform_thumbnail_bytes(path, width, image_format)
    if render_kind == "font":
        return _font_sample_thumbnail_bytes(path, width, image_format)
    return _placeholder_thumbnail_bytes(path, width, image_format, render_kind)

def _compress_thumbnail_to_limit(
    resized: Any,
    result_bytes: bytes,
    image_format: Literal["png", "jxl", "webp"],
) -> bytes:
    import io as _io

    while len(result_bytes) > MAX_THUMBNAIL_BYTES:
        scale = min(
            0.9,
            (MAX_THUMBNAIL_BYTES / len(result_bytes)) ** 0.5 * 0.9,
        )
        reduced_width = max(1, int(resized.width * scale))
        reduced_height = max(1, int(resized.height * scale))
        if (reduced_width, reduced_height) == resized.size:
            if resized.width >= resized.height and resized.width > 1:
                reduced_width -= 1
            elif resized.height > 1:
                reduced_height -= 1
            else:
                _repo()._unavailable(
                    "/api/media",
                    "THUMBNAIL_SIZE_LIMIT",
                    "缩略图无法压缩至 15 KiB 以内",
                )
        resized = resized.resize((reduced_width, reduced_height))
        buffer = _io.BytesIO()
        if image_format == "webp":
            resized.save(buffer, format="WEBP", quality=24, method=2)
            result_bytes = buffer.getvalue()
        else:
            resized.save(buffer, format="PNG")
            result_bytes = _repo()._encode_jxl_thumbnail(buffer.getvalue())
    return result_bytes


def _thumbnail_bytes(
    path: Path, width: int, image_format: Literal["png", "jxl", "webp"] = "png"
) -> bytes:
    render_kind = _preview_render_kind(path)
    if render_kind != "image":
        return _derived_thumbnail_bytes(path, width, image_format, render_kind)
    Image = _repo()._pil()
    if Image is None:
        _repo()._unavailable("/api/media", "PIL_NOT_AVAILABLE", "未安装 PIL，缩略图能力不可用")
    import io as _io

    try:
        try:
            image_source = Image.open(path)
        except Exception:
            if path.suffix.lower() != ".jxl":
                raise
            image_source = Image.open(_io.BytesIO(_repo()._decode_jxl_source(path)))
        with image_source as image:
            with contextlib.suppress(Exception):
                image.draft("RGB", (max(1, int(width)), max(1, int(width))))
            keep_alpha = image.mode in ("RGBA", "LA", "PA") or (
                image.mode == "P" and "transparency" in image.info
            )
            target_mode = "RGBA" if keep_alpha else "RGB"
            if image.mode != target_mode:
                image = image.convert(target_mode)
            ratio = max(1, int(width)) / float(image.width or 1)
            height = max(1, int(round(image.height * ratio)))
            resized = image.resize((max(1, int(width)), height))
            buffer = _io.BytesIO()
            if image_format == "webp":
                for quality in (68, 48, 32, 24):
                    buffer = _io.BytesIO()
                    resized.save(buffer, format="WEBP", quality=quality, method=2)
                    if buffer.tell() <= MAX_THUMBNAIL_BYTES or quality == 24:
                        result_bytes = buffer.getvalue()
                        break
            elif image_format == "jxl":
                resized.save(buffer, format="PNG")
                result_bytes = _repo()._encode_jxl_thumbnail(buffer.getvalue())
            else:
                resized.save(buffer, format="PNG")
                return buffer.getvalue()
            return _compress_thumbnail_to_limit(resized, result_bytes, image_format)
    except CleanroomException:
        raise
    except Exception:
        try:
            return _placeholder_thumbnail_bytes(path, width, image_format, "other")
        except CleanroomException:
            raise
        except Exception:
            _repo()._unavailable("/api/media", "THUMBNAIL_FAILED", "无法把该文件解码为图片")

def _thumbnail_key(asset_id: str, path: Path) -> str:
    """派生文件名 key：有 asset_id 用其身份，否则退化为源文件身份摘要。"""
    key = str(asset_id or "").strip()
    if key:
        return key
    stat = path.stat()
    identity = "|".join(
        (storage.relative_display(path), str(stat.st_size), str(stat.st_mtime_ns))
    )
    return "media-" + hashlib.sha256(identity.encode("utf-8")).hexdigest()[:16]

def _generate_one_thumbnail(
    asset_id: str,
    payload: dict[str, Any],
    settings: dict[str, Any],
    *,
    width: int,
    replace_existing: bool,
) -> dict[str, Any]:
    """生成或复用单个缩略图，返回真实状态项（不抛批量级异常）。"""
    path = _repo()._registry_path(asset_id) if asset_id else _repo()._resolve_input(payload)
    key = _thumbnail_key(asset_id, path)
    cache_label, directory = _repo().resolve_cache_directory(settings, path)
    image_format = _repo()._thumbnail_format(settings)
    name = _repo()._thumbnail_filename(
        key,
        width=width if key.startswith("media-") else None,
        image_format=image_format,
    )
    relative = cache_label + "/" + name
    # 目录已由唯一解析入口校验（source 走受管产物根，custom 走允许根内真实目录）。
    target = directory / name
    item: dict[str, Any] = {
        "asset_id": asset_id,
        "source": storage.relative_display(path),
        "output": relative,
        "width": width,
        "format": image_format,
    }
    if not replace_existing and _repo()._cache_is_fresh(target, path):
        item.update({"status": "cached", "bytes": target.stat().st_size})
        return item
    data = _repo()._thumbnail_bytes(path, width, image_format=image_format)
    _repo()._atomic_write_bytes(target, data, durable=False)
    item.update({"status": "generated", "bytes": len(data)})
    return item

def _resolved_thumbnail_width(payload: dict[str, Any]) -> int:
    width = int((payload or {}).get("width") or 256)
    return max(64, min(2048, width))

def _thumbnail_error_item(asset_id: str, exc: CleanroomException) -> dict[str, Any]:
    return {
        "asset_id": asset_id,
        "status": "failed",
        "error": {"code": exc.code, "message": exc.message},
    }

def _transcode_thumbnail_videos(
    asset_ids: list[str],
    items: list[dict[str, Any]],
    payload: dict[str, Any],
    settings: dict[str, Any],
    *,
    replace_existing: bool,
) -> tuple[int, int, int, int, list[str], list[dict[str, str]]]:
    transcoded = transcode_cached = transcode_failed = video_candidates = 0
    transcode_outputs: list[str] = []
    transcode_errors: list[dict[str, str]] = []
    for asset_id, item in zip(asset_ids or [""], items, strict=True):
        try:
            path = _repo()._registry_path(asset_id) if asset_id else _repo()._resolve_input(payload)
        except CleanroomException:
            continue
        if path.suffix.lower() not in _repo()._VIDEO_SUFFIXES:
            continue
        video_candidates += 1
        try:
            converted = _repo()._transcode_thumbnail_video(
                path, settings, replace_existing=replace_existing
            )
        except CleanroomException as exc:
            code, message = exc.code, exc.message
        except Exception:
            code, message = "MEDIA_PROCESS_FAILED", "媒体转码失败"
        else:
            item["transcode_status"] = converted["status"]
            item["transcode_output"] = converted["output"]
            item["transcode_bytes"] = converted["bytes"]
            transcode_outputs.append(converted["output"])
            if converted["status"] == "generated":
                transcoded += 1
            else:
                transcode_cached += 1
            continue
        transcode_failed += 1
        error = {"code": code, "message": message}
        item["transcode_status"] = "failed"
        item["transcode_error"] = error
        transcode_errors.append({"asset_id": asset_id, **error})
    return (
        video_candidates,
        transcoded,
        transcode_cached,
        transcode_failed,
        transcode_outputs,
        transcode_errors,
    )


def generate_thumbnail(payload: dict[str, Any]) -> dict[str, Any]:
    """真实生成缩略图并落盘，支持单条与批量（asset_ids）。"""
    settings = _repo().get_thumbnail_settings()
    width = _resolved_thumbnail_width(payload)
    replace_existing = bool((payload or {}).get("replace_existing"))
    transcode_videos = bool((payload or {}).get("transcode_videos"))
    asset_ids = _repo()._asset_ids(payload)
    items: list[dict[str, Any]] = []
    first_error: CleanroomException | None = None
    for asset_id in asset_ids or [""]:
        try:
            items.append(
                _generate_one_thumbnail(
                    asset_id,
                    payload,
                    settings,
                    width=width,
                    replace_existing=replace_existing,
                )
            )
        except CleanroomException as exc:
            if first_error is None:
                first_error = exc
            items.append(_thumbnail_error_item(asset_id, exc))

    video_candidates = transcoded = transcode_cached = transcode_failed = 0
    transcode_outputs: list[str] = []
    transcode_errors: list[dict[str, str]] = []
    if transcode_videos:
        (
            video_candidates,
            transcoded,
            transcode_cached,
            transcode_failed,
            transcode_outputs,
            transcode_errors,
        ) = _transcode_thumbnail_videos(
            asset_ids, items, payload, settings, replace_existing=replace_existing
        )

    if (
        len(items) == 1
        and items[0].get("status") == "failed"
        and first_error is not None
        and video_candidates == 0
    ):
        raise first_error
    generated = sum(1 for item in items if item.get("status") == "generated")
    cached = sum(1 for item in items if item.get("status") == "cached")
    failed = sum(1 for item in items if item.get("status") == "failed")
    outputs = [item["output"] for item in items if item.get("output")]
    successful = [item for item in items if item.get("status") != "failed"]
    head = successful[0] if successful else (items[0] if items else {})
    data_gaps = []
    if failed:
        data_gaps.append("thumbnail_failures_present")
    if transcode_failed:
        data_gaps.append("video_transcode_failures_present")
    return {
        "asset_id": str((payload or {}).get("asset_id") or "") or head.get("asset_id", ""),
        "source": head.get("source", ""),
        "output": head.get("output", ""),
        "outputs": outputs,
        "items": items,
        "width": width,
        "format": _repo()._thumbnail_format(settings),
        "generated": generated,
        "cached": cached,
        "failed": failed,
        "skipped": 0,
        "transcoded": transcoded,
        "transcode_cached": transcode_cached,
        "transcode_failed": transcode_failed,
        "transcode_outputs": transcode_outputs,
        "transcode_errors": transcode_errors,
        "data_status": "partial" if data_gaps else "ok",
        "data_gaps": data_gaps,
    }
