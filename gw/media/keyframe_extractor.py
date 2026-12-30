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

"""从场景区间真实抽取 WebP 缩略图并生成联系雪碧图。"""

from __future__ import annotations

import io
import json
import math
import os
import shutil
import subprocess
import uuid
from collections.abc import Iterable, Mapping
from pathlib import Path
from typing import Any

from PIL import Image

from gw.core.errors import CleanroomException
from gw.core.ffmpeg_resolver import resolve_ffmpeg_tool
from gw.media.scene_detector import ffmpeg_hwaccel_args, ffmpeg_hwaccel_mode

_PROCESS_TIMEOUT_SECONDS = 120
_THUMBNAIL_WIDTH = 320
_THUMBNAIL_HEIGHT = 180


def _fail(status: int, code: str, message: str) -> None:
    raise CleanroomException(status, code, message)


def _tool(name: str) -> str:
    path = resolve_ffmpeg_tool(name).path
    if not path:
        _fail(503, "FFMPEG_NOT_AVAILABLE", "本地媒体处理依赖不可用")
    return path


def _run(args: list[str]) -> subprocess.CompletedProcess[str]:
    try:
        return subprocess.run(  # noqa: S603  # 仅以参数列表调用受控本地工具，不启用 shell 解析
            args,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=_PROCESS_TIMEOUT_SECONDS,
            check=False,
        )
    except (OSError, subprocess.TimeoutExpired):
        _fail(503, "MEDIA_PROCESS_FAILED", "本地媒体处理进程失败")


def _validate_scenes(scenes: Iterable[Mapping[str, Any]]) -> list[dict[str, Any]]:
    if isinstance(scenes, (str, bytes)) or not isinstance(scenes, Iterable):
        _fail(400, "INVALID_SCENE_METADATA", "场景区间必须是非空对象序列")
    normalized: list[dict[str, Any]] = []
    previous_end_ms = 0
    for scene in scenes:
        if not isinstance(scene, Mapping):
            _fail(400, "INVALID_SCENE_METADATA", "场景区间结构无效")
        try:
            start = float(scene["start_sec"])
            end = float(scene["end_sec"])
        except (KeyError, TypeError, ValueError, OverflowError):
            _fail(400, "INVALID_SCENE_METADATA", "场景区间缺少有效起止时间")
        if (
            not math.isfinite(start)
            or not math.isfinite(end)
            or start < 0
            or end <= start
        ):
            _fail(400, "INVALID_SCENE_METADATA", "场景区间起止时间无效")
        start_ms = int(round(start * 1000))
        end_ms = int(round(end * 1000))
        if start_ms != previous_end_ms or end_ms <= start_ms:
            _fail(400, "INVALID_SCENE_METADATA", "场景区间必须连续且至少持续 1 毫秒")
        tags = scene.get("tags", [])
        if not isinstance(tags, list) or any(not isinstance(tag, str) for tag in tags):
            _fail(400, "INVALID_SCENE_METADATA", "场景 tags 必须是字符串列表")
        normalized.append(
            {
                "start_sec": round(start_ms / 1000, 3),
                "end_sec": round(end_ms / 1000, 3),
                "tags": list(tags),
            }
        )
        previous_end_ms = end_ms
    if not normalized:
        _fail(400, "INVALID_SCENE_METADATA", "场景区间必须是非空对象序列")
    return normalized


def _save_sprite(thumbnails: list[Path], target: Path, columns: int) -> None:
    rows = (len(thumbnails) + columns - 1) // columns
    sprite = Image.new(
        "RGB",
        (columns * _THUMBNAIL_WIDTH, rows * _THUMBNAIL_HEIGHT),
        (16, 16, 16),
    )
    try:
        for index, path in enumerate(thumbnails):
            with Image.open(path) as source:
                tile = source.convert("RGB")
            tile.thumbnail(
                (_THUMBNAIL_WIDTH, _THUMBNAIL_HEIGHT), Image.Resampling.LANCZOS
            )
            x = (index % columns) * _THUMBNAIL_WIDTH
            y = (index // columns) * _THUMBNAIL_HEIGHT
            sprite.paste(tile, (x, y))
        buffer = io.BytesIO()
        sprite.save(buffer, format="WEBP", quality=75, method=6)
        partial = target.parent / (target.stem + ".part" + target.suffix)
        with partial.open("xb") as output:
            output.write(buffer.getvalue())
            output.flush()
            os.fsync(output.fileno())
        os.replace(partial, target)
    finally:
        sprite.close()


def extract_keyframes(
    video_path: str | Path,
    scenes: Iterable[Mapping[str, Any]],
    output_dir: str | Path,
    *,
    columns: int = 4,
) -> dict[str, Any]:
    """在每个镜头起点抽取 WebP 缩略图，并合成为 WebP 雪碧图。

    元数据仅含输出目录内的文件名，不泄露本机绝对路径；已有同名输出会失败，
    不覆盖用户文件。``tags`` 逐字保留，语义标签需由其他获准能力生成。
    """
    try:
        path = Path(video_path)
        destination = Path(output_dir)
    except (TypeError, ValueError):
        _fail(400, "INVALID_OUTPUT_PATH", "视频或输出目录路径无效")
    if not path.is_file():
        _fail(400, "VIDEO_NOT_AVAILABLE", "视频文件不存在")
    if (
        isinstance(columns, bool)
        or not isinstance(columns, int)
        or columns < 1
        or columns > 12
    ):
        _fail(400, "INVALID_SPRITE_COLUMNS", "雪碧图列数必须在 1 到 12 之间")

    metadata = _validate_scenes(scenes)
    ffmpeg = _tool("ffmpeg")
    try:
        destination.mkdir(parents=True, exist_ok=True)
    except OSError:
        _fail(503, "OUTPUT_DIRECTORY_UNAVAILABLE", "无法创建媒体输出目录")

    thumbnail_paths = [
        destination / f"scene_{index:03d}.webp" for index in range(1, len(metadata) + 1)
    ]
    sprite_name = "scene_sprite.webp"
    sprite_path = destination / sprite_name
    metadata_path = destination / "metadata.json"
    if (
        metadata_path.exists()
        or sprite_path.exists()
        or any(item.exists() for item in thumbnail_paths)
    ):
        _fail(409, "MEDIA_OUTPUT_EXISTS", "媒体输出文件已存在，拒绝覆盖")

    created: list[Path] = []
    stage_dir = destination / f"frames_{uuid.uuid4().hex}"
    try:
        stage_dir.mkdir()
        filter_script = stage_dir / "filter.txt"
        expressions = []
        for scene in metadata:
            start = f"{scene['start_sec']:.3f}"
            end = f"{scene['end_sec']:.3f}"
            expressions.append(
                f"gte(t\\,{start})*lt(t\\,{end})*"
                f"(isnan(prev_selected_t)+lt(prev_selected_t\\,{start}))"
            )
        filter_chain = (
            "select='" + "+".join(expressions) + "',"
            f"scale={_THUMBNAIL_WIDTH}:{_THUMBNAIL_HEIGHT}:"
            "force_original_aspect_ratio=decrease,"
            f"pad={_THUMBNAIL_WIDTH}:{_THUMBNAIL_HEIGHT}:(ow-iw)/2:(oh-ih)/2"
        )
        with filter_script.open("x", encoding="utf-8", newline="\n") as output:
            output.write(filter_chain)

        def _expected_paths(frames_dir: Path) -> list[Path]:
            return [
                frames_dir / f"scene_{index:03d}.webp"
                for index in range(1, len(metadata) + 1)
            ]

        def _extract_args(frames_dir: Path, filter_option: str) -> list[str]:
            return [
                ffmpeg,
                "-hide_banner",
                "-loglevel",
                "error",
                "-n",
                "-threads",
                "2",
                "-filter_threads",
                "2",
                "-i",
                str(path),
                filter_option,
                str(filter_script),
                "-fps_mode",
                "passthrough",
                "-start_number",
                "1",
                "-c:v",
                "libwebp",
                "-quality",
                "75",
                "-f",
                "image2",
                str(frames_dir / "scene_%03d.webp"),
            ]

        def _attempt(
            frames_dir: Path, mode: str | None
        ) -> subprocess.CompletedProcess[str] | None:
            """在独立帧目录运行一次抽取；超时/进程异常返回 None 以便回退软解。"""
            frames_dir.mkdir(exist_ok=True)
            args = _extract_args(frames_dir, "-/filter:v")
            if mode:
                args = ffmpeg_hwaccel_args(args, mode)
            try:
                result = _run(args)
                if result.returncode != 0 and "Unrecognized option '/filter:v'" in (
                    result.stderr or ""
                ):
                    args = _extract_args(frames_dir, "-filter_script:v")
                    if mode:
                        args = ffmpeg_hwaccel_args(args, mode)
                    result = _run(args)
            except CleanroomException:
                return None
            return result

        def _attempt_succeeded(
            frames_dir: Path, result: subprocess.CompletedProcess[str] | None
        ) -> bool:
            if result is None or result.returncode != 0:
                return False
            actual = sorted(
                frames_dir.glob("scene_*.webp"),
                key=lambda item: int(item.stem.removeprefix("scene_")),
            )
            return actual == _expected_paths(frames_dir)

        # QIN-716：硬解与软解各用独立帧目录。硬解半成品失败或超时后，软解在
        # 干净目录重试，不会被残留帧与 ``-n``（不覆盖）语义阻断。
        hw_dir = stage_dir / "hw"
        sw_dir = stage_dir / "sw"
        hwaccel_mode = ffmpeg_hwaccel_mode()
        result = None
        frames_dir = sw_dir
        if hwaccel_mode:
            hw_result = _attempt(hw_dir, hwaccel_mode)
            if _attempt_succeeded(hw_dir, hw_result):
                result = hw_result
                frames_dir = hw_dir
        if result is None:
            result = _attempt(sw_dir, None)
            frames_dir = sw_dir
        if result is None:
            _fail(503, "MEDIA_PROCESS_FAILED", "本地媒体处理进程失败")
        staged_paths = _expected_paths(frames_dir)
        actual_paths = sorted(
            frames_dir.glob("scene_*.webp"),
            key=lambda item: int(item.stem.removeprefix("scene_")),
        )
        if (
            result.returncode != 0
            or len(actual_paths) != len(metadata)
            or actual_paths != staged_paths
        ):
            _fail(503, "KEYFRAME_EXTRACTION_FAILED", "FFmpeg 无法为每个场景抽取对应关键帧")
        for staged in staged_paths:
            if not staged.is_file() or staged.stat().st_size <= 0:
                _fail(503, "KEYFRAME_EXTRACTION_FAILED", "FFmpeg 无法抽取场景关键帧")
            with Image.open(staged) as frame:
                frame.load()

        for staged, target in zip(staged_paths, thumbnail_paths, strict=True):
            staged.replace(target)
            created.append(target)

        _save_sprite(thumbnail_paths, sprite_path, columns)
        created.append(sprite_path)

        segments = [
            {
                **scene,
                "thumbnail": target.name,
            }
            for scene, target in zip(metadata, thumbnail_paths, strict=False)
        ]
        registry_metadata = {"video_segments": segments}
        partial_metadata = metadata_path.parent / (metadata_path.stem + ".part" + metadata_path.suffix)
        with partial_metadata.open("x", encoding="utf-8", newline="\n") as output:
            created.append(partial_metadata)
            json.dump(
                {"metadata": registry_metadata},
                output,
                ensure_ascii=False,
                indent=2,
            )
            output.write("\n")
        os.replace(partial_metadata, metadata_path)
    except CleanroomException:
        for item in created:
            item.unlink(missing_ok=True)
        raise
    except Exception:
        for item in created:
            item.unlink(missing_ok=True)
        _fail(503, "MEDIA_OUTPUT_GENERATION_FAILED", "无法生成媒体输出或结构化元数据")
    finally:
        if stage_dir.exists() and stage_dir.parent.resolve() == destination.resolve():
            shutil.rmtree(stage_dir)

    return {"metadata": registry_metadata, "sprite": sprite_name}


def _decode_frame_once(args: list[str]) -> subprocess.CompletedProcess[bytes]:
    """执行一次单帧解码；超时/启动失败统一按媒体进程失败收口。"""
    try:
        return subprocess.run(  # noqa: S603  # 仅以参数列表调用受控本地工具，不启用 shell 解析
            args,
            capture_output=True,
            timeout=_PROCESS_TIMEOUT_SECONDS,
            check=False,
        )
    except (OSError, subprocess.TimeoutExpired):
        _fail(503, "MEDIA_PROCESS_FAILED", "本地媒体处理进程失败")


def decode_keyframe_to_memory(video_path: str | Path, at_sec: float) -> bytes:
    """经 ``ffmpeg -f image2pipe`` 把指定时刻单帧解码为内存 PNG bytes。

    供镜头级纯提取复用：全程走 stdout 管道，不写任何落盘路径。时刻必须是
    有限非负秒数；进程失败或产物不是可解码图像时失败关闭，不伪造帧内容。
    """
    try:
        path = Path(video_path)
    except (TypeError, ValueError):
        _fail(400, "INVALID_VIDEO_PATH", "视频路径无效")
    if not path.is_file():
        _fail(400, "VIDEO_NOT_AVAILABLE", "视频文件不存在")
    if (
        isinstance(at_sec, bool)
        or not isinstance(at_sec, (int, float))
        or not math.isfinite(float(at_sec))
        or at_sec < 0
    ):
        _fail(400, "INVALID_KEYFRAME_TIMESTAMP", "关键帧时刻必须是有限非负秒数")

    ffmpeg = _tool("ffmpeg")
    base_args = [
        ffmpeg,
        "-hide_banner",
        "-loglevel",
        "error",
        "-ss",
        f"{float(at_sec):.3f}",
        "-i",
        str(path),
        "-frames:v",
        "1",
        "-f",
        "image2pipe",
        "-vcodec",
        "png",
        "-",
    ]
    hwaccel_mode = ffmpeg_hwaccel_mode()
    result = None
    if hwaccel_mode:
        try:
            result = _decode_frame_once(ffmpeg_hwaccel_args(base_args, hwaccel_mode))
        except CleanroomException:
            # 硬解超时/启动失败同样回退软解，避免单次硬解故障直接失败。
            result = None
    if result is None or result.returncode != 0 or not result.stdout:
        result = _decode_frame_once(base_args)
    if result.returncode != 0 or not result.stdout:
        _fail(503, "KEYFRAME_EXTRACTION_FAILED", "FFmpeg 无法解码关键帧到内存")
    try:
        with Image.open(io.BytesIO(result.stdout)) as frame:
            frame.load()
    except Exception:
        _fail(503, "KEYFRAME_EXTRACTION_FAILED", "内存关键帧解码失败")
    return result.stdout


__all__ = ["decode_keyframe_to_memory", "extract_keyframes"]
