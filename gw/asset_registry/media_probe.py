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

"""Phase 12 视频帧/分镜/剪辑的真实媒体探测。

真实数据源：允许根目录内的真实视频文件 + ffmpeg/ffprobe 子进程。
失败关闭：未配置允许根目录、素材无本地视频、ffmpeg 缺失或执行失败一律 503，
**禁止**返回伪造帧或伪造剪辑结果。
"""

from __future__ import annotations

import hashlib
import json
import math
import re
import struct
import subprocess
from pathlib import Path
from typing import Any

from gw.asset_registry import repository as repo
from gw.core import storage
from gw.core.errors import CleanroomException
from gw.core.ffmpeg_resolver import resolve_ffmpeg_tool

VIDEO_SUFFIXES = frozenset([".mp4", ".mov", ".mkv", ".avi", ".webm", ".m4v", ".flv", ".wmv"])
IMAGE_PROBE_SUFFIXES = frozenset(
    [".jpg", ".jpeg", ".png", ".gif", ".webp", ".bmp", ".tif", ".tiff", ".heic", ".heif", ".avif", ".jxl", ".psd", ".hdr", ".exr", ".ico"]
)
AUDIO_PROBE_SUFFIXES = frozenset(
    [".mp3", ".wav", ".flac", ".aac", ".ogg", ".m4a", ".aiff", ".aif", ".wma", ".opus"]
)
IMAGE_HEADER_READ_BYTES = 64 * 1024
_JPEG_MAX_MARKERS = 256
_JPEG_MAX_SCAN_BYTES = 4 * 1024 * 1024
_WAV_MAX_CHUNKS = 64
_WAV_PCM_CODECS = {
    (1, 8): "pcm_u8",
    (1, 16): "pcm_s16le",
    (1, 24): "pcm_s24le",
    (1, 32): "pcm_s32le",
    (3, 32): "pcm_f32le",
    (3, 64): "pcm_f64le",
}
FFPROBE_TIMEOUT = 20
FFMPEG_TIMEOUT = 120
#: 旧版分镜根（QIN-510 前固定目录）；只读与删除兼容，新人不再写入。
LEGACY_STORYBOARD_ROOT = "media_output/storyboards"
#: 分镜产物在受管缓存根内的固定子目录名。
STORYBOARD_NAMESPACE = "storyboards"
#: 九宫格固定 9 帧：首帧、尾帧与 7 个逐级二分的中间帧。
STORYBOARD_FRAME_COUNT = 9
#: 九宫格合成单图：3 列 × 3 行，按素材原画幅正常拼接（不补边、不拉伸），
#: 单格宽度上限 720。适配前端固定 16:9 小窗是展示层用 object-fit:contain 完成的。
STORYBOARD_COLUMNS = 3
STORYBOARD_MAX_WIDTH = 2160
STORYBOARD_TILE_WIDTH = STORYBOARD_MAX_WIDTH // STORYBOARD_COLUMNS
STORYBOARD_IMAGE_NAME = "storyboard.jpg"
STORYBOARD_IMAGE_QUALITY = 88
#: 中间帧精确定名规则：合成完成后按此规则删除，不误删片段缩略图以外的文件。
_STORYBOARD_FRAME_PATTERN = re.compile(r"frame_[0-9]+_[0-9]{3}\.png")
#: 尾帧留出的短尾窗，避免 ``-ss`` 落在 EOF 上抽不到帧。
STORYBOARD_TAIL_WINDOW_MIN_SEC = 0.04
STORYBOARD_TAIL_WINDOW_RATIO = 0.02
STORYBOARD_TAIL_WINDOW_MAX_SEC = 1.0


def _ffmpeg(name: str) -> str:
    """定位 ffmpeg/ffprobe；缺失即失败关闭（不静默降级）。"""
    path = resolve_ffmpeg_tool(name).path
    if not path:
        repo._unavailable(
            "/api/asset-registry",
            "FFMPEG_NOT_AVAILABLE",
            f"未找到 {name}，媒体处理能力不可用",
        )
    return path


def _local_video(asset_id: str) -> Path:
    """取素材登记的本地视频路径；无本地视频即失败关闭。"""
    item = repo._require(repo.state().read(), asset_id)
    display = item.get("display_path")
    if not display:
        repo._unavailable(
            "/api/asset-registry", "MEDIA_NOT_AVAILABLE", "该素材未登记本地视频路径"
        )
    root_id = item.get("root_id")
    path = storage.resolve_within_roots(
        str(display), root_id=str(root_id) if root_id else None
    )
    if not path.is_file() or path.suffix.lower() not in VIDEO_SUFFIXES:
        repo._unavailable(
            "/api/asset-registry", "MEDIA_NOT_AVAILABLE", "该素材没有可读取的本地视频"
        )
    return path


def _run(args: list[str]) -> subprocess.CompletedProcess:
    """执行媒体子进程；失败一律转 503，不泄漏原始命令输出到响应体。"""
    try:
        return subprocess.run(  # noqa: S603  # 仅以参数列表调用受控本地工具，不启用 shell 解析
            args, capture_output=True, timeout=FFMPEG_TIMEOUT, check=False
        )
    except (OSError, subprocess.TimeoutExpired):
        repo._unavailable(
            "/api/asset-registry", "MEDIA_PROCESS_FAILED", "媒体处理进程执行失败"
        )


def _output_dir(asset_id: str) -> Path:
    relative = "media_output/" + asset_id
    out = storage.resolve_output_directory(relative, must_exist=False)
    out.mkdir(parents=True, exist_ok=True)
    return storage.resolve_output_directory(relative)


def probe(video: Path) -> dict[str, Any]:
    """用 ffprobe 读真实媒体元数据；解析失败即失败关闭。"""
    ffprobe = _ffmpeg("ffprobe")
    completed = _run(
        [
            ffprobe,
            "-v",
            "error",
            "-select_streams",
            "v:0",
            "-show_entries",
            "stream=width,height,duration,r_frame_rate",
            "-of",
            "default=noprint_wrappers=1",
            str(video),
        ]
    )
    if completed.returncode != 0:
        repo._unavailable(
            "/api/asset-registry", "MEDIA_PROBE_FAILED", "无法解析该视频文件"
        )
    width = height = None
    duration = None
    fps = None
    for line in completed.stdout.decode("utf-8", "replace").splitlines():
        if "=" not in line:
            continue
        key, _, value = line.partition("=")
        if key == "width" and value.isdigit():
            width = int(value)
        elif key == "height" and value.isdigit():
            height = int(value)
        elif key == "duration":
            try:
                duration = float(value)
            except ValueError:
                duration = None
        elif key == "r_frame_rate":
            fps = _parse_rate(value)
    return {
        "width": width,
        "height": height,
        "duration_seconds": duration,
        "fps": fps,
    }


def _parse_rate(raw: str) -> float | None:
    """解析 ffprobe 的分数式帧率（如 30000/1001）；无法解析返回 None。"""
    text = str(raw or "").strip()
    if not text:
        return None
    numerator, _, denominator = text.partition("/")
    try:
        top = float(numerator)
        bottom = float(denominator) if denominator else 1.0
    except (TypeError, ValueError):
        return None
    if top <= 0 or bottom <= 0 or not math.isfinite(top / bottom):
        return None
    return top / bottom


JXL_HEADER_READ_BYTES = 64 * 1024
JXL_CONTAINER_SIGNATURE = b"\x00\x00\x00\x0cJXL \r\n\x87\n"
_JXL_COLOR_SPACES = {0: "RGB", 1: "GRAY", 2: "XYB", 255: "UNKNOWN"}
_JXL_ASPECT_RATIOS = ((1, 1), (12, 10), (4, 3), (3, 2), (16, 9), (5, 4), (2, 1))


class _JxlBitReader:
    """按 JPEG XL 规范的低位优先顺序读取小段头部位流。"""

    def __init__(self, data: bytes):
        self._data = data
        self._position = 0

    def read(self, count: int) -> int:
        if count < 0 or self._position + count > len(self._data) * 8:
            raise ValueError("JXL header ended early")
        value = 0
        for bit_index in range(count):
            byte_index, bit_offset = divmod(self._position, 8)
            value |= ((self._data[byte_index] >> bit_offset) & 1) << bit_index
            self._position += 1
        return value

    def read_u32(self, distributions: tuple[int | tuple[int, int], ...]) -> int:
        selector = self.read(2)
        distribution = distributions[selector]
        if isinstance(distribution, int):
            return distribution
        offset, extra_bits = distribution
        return offset + self.read(extra_bits)


def _jxl_codestream_prefix(data: bytes) -> bytes | None:
    """从裸流或 ISO-BMFF 容器前缀定位首段 codestream。"""
    if data.startswith(b"\xff\x0a"):
        return data
    if not data.startswith(JXL_CONTAINER_SIGNATURE):
        return None

    offset = len(JXL_CONTAINER_SIGNATURE)
    for _ in range(64):
        if offset + 8 > len(data):
            return None
        box_size = int.from_bytes(data[offset : offset + 4], "big")
        box_type = data[offset + 4 : offset + 8]
        header_size = 8
        if box_size == 1:
            if offset + 16 > len(data):
                return None
            box_size = int.from_bytes(data[offset + 8 : offset + 16], "big")
            header_size = 16
        content_offset = offset + header_size
        if box_type == b"jxlc":
            return data[content_offset:]
        if box_type == b"jxlp":
            if content_offset + 4 > len(data):
                return None
            sequence = int.from_bytes(data[content_offset : content_offset + 4], "big")
            if sequence & 0x7FFFFFFF:
                return None
            return data[content_offset + 4 :]
        if box_size == 0 or box_size < header_size:
            return None
        next_offset = offset + box_size
        if next_offset <= offset or next_offset > len(data):
            return None
        offset = next_offset
    return None


def _parse_jxl_header(data: bytes) -> dict[str, Any] | None:
    """只解析 JXL 主头；无法安全跳过的变体交给 ffprobe。"""
    codestream = _jxl_codestream_prefix(data)
    if codestream is None or not codestream.startswith(b"\xff\x0a"):
        return None
    reader = _JxlBitReader(codestream[2:])
    try:
        small = bool(reader.read(1))
        if small:
            height = (reader.read(5) + 1) * 8
        else:
            height = reader.read_u32(((1, 9), (1, 13), (1, 18), (1, 30))) + 1
        ratio = reader.read(3)
        if ratio == 0:
            if small:
                width = (reader.read(5) + 1) * 8
            else:
                width = reader.read_u32(((1, 9), (1, 13), (1, 18), (1, 30))) + 1
        else:
            numerator, denominator = _JXL_ASPECT_RATIOS[ratio - 1]
            width = height * numerator // denominator
        if not width or not height or width > 0xFFFFFFFF or height > 0xFFFFFFFF:
            return None

        if reader.read(1):  # ImageMetadata 的全默认快捷编码
            bit_depth = 8
            xyb_encoded = True
            extra_channels = 0
            alpha_channels = 0
            color_space_code = 0
        else:
            if reader.read(1):  # extra_fields: 预览/动画/内在尺寸/色调映射
                return None
            floating_point = bool(reader.read(1))
            if floating_point:
                bit_depth = reader.read_u32((32, 16, 24, (1, 6)))
                exponent_bits = reader.read(4) + 1
                if exponent_bits < 2 or exponent_bits > 8:
                    return None
            else:
                bit_depth = reader.read_u32((8, 10, 12, (1, 6)))
            reader.read(1)  # modular_16_bit_buffer_sufficient
            extra_channels = reader.read_u32((0, 1, (2, 4), (1, 12)))
            if extra_channels > 32:
                return None
            alpha_channels = 0
            for _ in range(extra_channels):
                if not reader.read(1):  # 仅支持可安全跳过的默认 alpha 信息
                    return None
                alpha_channels += 1
            xyb_encoded = bool(reader.read(1))
            if reader.read(1):  # ColorEncoding 全默认即 RGB
                color_space_code = 0
            else:
                reader.read(1)  # want_icc
                color_space_code = reader.read_u32((0, 1, (2, 4), (18, 6)))

        profile_color_space = _JXL_COLOR_SPACES.get(
            color_space_code, f"UNKNOWN:{color_space_code}"
        )
        color_space = "XYB" if xyb_encoded else profile_color_space
        color_channels = 1 if profile_color_space == "GRAY" else 3
        return {
            "width": width,
            "height": height,
            "bit_depth": bit_depth,
            "color_space_identifier": color_space,
            "profile_color_space": profile_color_space,
            "xyb_encoded": xyb_encoded,
            "color_channels": color_channels,
            "extra_channels": extra_channels,
            "alpha_channels": alpha_channels,
            "channels": color_channels + extra_channels,
            "metadata_source": "jxl_header",
        }
    except (IndexError, ValueError):
        return None


def _probe_jxl_ffprobe(path: Path) -> dict[str, Any] | None:
    """头部格式超出轻量解析范围时，尝试复用已安装的 ffprobe（软探测点）。"""
    # 软探测点（QIN-607）：ffprobe 不可用（含 GW_FFMPEG 无效）时走既有保守回退
    # （轻量头解析），不回退 PATH；硬失败点已失败关闭。
    ffprobe = resolve_ffmpeg_tool("ffprobe").path
    if not ffprobe:
        return None
    try:
        completed = subprocess.run(  # noqa: S603  # 仅以参数列表调用受控本地工具，不启用 shell 解析
            [
                ffprobe,
                "-v",
                "error",
                "-select_streams",
                "v:0",
                "-show_entries",
                "stream=width,height,bits_per_raw_sample,bits_per_sample,pix_fmt,color_space,color_primaries,color_transfer,channels",
                "-of",
                "json",
                str(path),
            ],
            capture_output=True,
            timeout=FFPROBE_TIMEOUT,
            check=False,
        )
    except (OSError, subprocess.TimeoutExpired):
        return None
    if completed.returncode != 0:
        return None
    try:
        streams = json.loads(completed.stdout.decode("utf-8", "replace")).get(
            "streams", []
        )
        stream = next(item for item in streams if isinstance(item, dict))
    except (ValueError, StopIteration, TypeError):
        return None

    result: dict[str, Any] = {"metadata_source": "ffprobe"}
    for key in ("width", "height", "channels"):
        value = stream.get(key)
        if isinstance(value, int) and value > 0:
            result[key] = value
    for key in ("bits_per_raw_sample", "bits_per_sample"):
        value = stream.get(key)
        if isinstance(value, str) and value.isdigit():
            result["bit_depth"] = int(value)
            break
        if isinstance(value, int) and value > 0:
            result["bit_depth"] = value
            break
    color_space = stream.get("color_space") or stream.get("pix_fmt")
    if isinstance(color_space, str) and color_space:
        result["color_space_identifier"] = color_space
    return result if {"width", "height"}.issubset(result) else None


def probe_jxl_metadata(path: Path) -> dict[str, Any] | None:
    """读取有限头部并提取 JXL 元数据；无法解析时使用 ffprobe 后备。"""
    try:
        with path.open("rb") as image_file:
            prefix = image_file.read(JXL_HEADER_READ_BYTES)
    except OSError:
        return None
    metadata = _parse_jxl_header(prefix)
    return metadata if metadata is not None else _probe_jxl_ffprobe(path)


def _positive_int(raw: Any) -> int | None:
    if isinstance(raw, bool):
        return None
    try:
        value = int(raw)
    except (TypeError, ValueError):
        return None
    return value if value > 0 else None


def _positive_float(raw: Any) -> float | None:
    if isinstance(raw, bool):
        return None
    try:
        value = float(raw)
    except (TypeError, ValueError):
        return None
    return value if math.isfinite(value) and value > 0 else None


_JPEG_DCT_SOF_MARKERS = frozenset(
    {0xC0, 0xC1, 0xC2, 0xC5, 0xC6, 0xC9, 0xCA, 0xCD, 0xCE}
)
_JPEG_LOSSLESS_SOF_MARKERS = frozenset({0xC3, 0xC7, 0xCB, 0xCF})
_JPEG_SOF_MARKERS = _JPEG_DCT_SOF_MARKERS | _JPEG_LOSSLESS_SOF_MARKERS
_JPEG_SCAN_CHUNK_BYTES = 8192


def _parse_jpeg_dimensions(path: Path) -> tuple[int, int] | None:
    """按段长跳转读取 JPEG SOF 尺寸，严格校验段结构与扫描上限，绝不解码像素或全文件读取。"""
    bytes_read = 0

    def _read_bounded(fp, size: int) -> bytes:
        nonlocal bytes_read
        if size <= 0:
            return b""
        remaining = _JPEG_MAX_SCAN_BYTES - bytes_read
        if remaining <= 0:
            return b""
        chunk = fp.read(min(size, remaining))
        bytes_read += len(chunk)
        return chunk

    def _skip_until_ff(fp) -> bool:
        while bytes_read < _JPEG_MAX_SCAN_BYTES:
            pos = fp.tell()
            if pos >= _JPEG_MAX_SCAN_BYTES:
                return False
            chunk = _read_bounded(fp, _JPEG_SCAN_CHUNK_BYTES)
            if not chunk:
                return False
            idx = chunk.find(b"\xff")
            if idx != -1:
                fp.seek(pos + idx + 1)
                return True
        return False

    def _next_marker_byte(fp) -> int | None:
        while bytes_read < _JPEG_MAX_SCAN_BYTES:
            if fp.tell() >= _JPEG_MAX_SCAN_BYTES:
                return None
            byte = _read_bounded(fp, 1)
            if not byte:
                return None
            if byte != b"\xff":
                return byte[0]
        return None

    try:
        with path.open("rb") as fp:
            if _read_bounded(fp, 2) != b"\xff\xd8":
                return None
            for _ in range(_JPEG_MAX_MARKERS):
                if bytes_read >= _JPEG_MAX_SCAN_BYTES or fp.tell() >= _JPEG_MAX_SCAN_BYTES:
                    return None
                if not _skip_until_ff(fp):
                    return None
                marker = _next_marker_byte(fp)
                if marker is None:
                    return None
                if marker == 0x00 or marker in (0xD8, 0x01) or 0xD0 <= marker <= 0xD7:
                    continue
                if marker in (0xD9, 0xDA):  # EOI / SOS：进入扫描数据前停止
                    return None
                length_bytes = _read_bounded(fp, 2)
                if len(length_bytes) != 2:
                    return None
                seg_len = struct.unpack(">H", length_bytes)[0]
                if seg_len < 2:
                    return None
                payload_len = seg_len - 2
                if marker in _JPEG_SOF_MARKERS:
                    # ITU-T T.81：SOF 段长度至少 11 字节，且严格满足 seg_len == 8 + 3 * Nf。
                    if seg_len < 11 or (seg_len - 8) % 3 != 0:
                        return None
                    sof_payload = _read_bounded(fp, payload_len)
                    if len(sof_payload) != payload_len:
                        return None
                    precision = sof_payload[0]
                    if marker in _JPEG_DCT_SOF_MARKERS:
                        if precision not in (8, 12):
                            return None
                    elif not (2 <= precision <= 16):
                        return None
                    height, width = struct.unpack(">HH", sof_payload[1:5])
                    num_components = sof_payload[5]
                    if (
                        width <= 0
                        or height <= 0
                        or num_components < 1
                        or seg_len != 8 + 3 * num_components
                    ):
                        return None
                    comp_ids: set[int] = set()
                    for idx in range(num_components):
                        offset = 6 + idx * 3
                        comp_id = sof_payload[offset]
                        hv = sof_payload[offset + 1]
                        h_factor = (hv >> 4) & 0x0F
                        v_factor = hv & 0x0F
                        if (
                            comp_id in comp_ids
                            or not (1 <= h_factor <= 4)
                            or not (1 <= v_factor <= 4)
                        ):
                            return None
                        comp_ids.add(comp_id)
                    return width, height
                target_pos = fp.tell() + payload_len
                if target_pos > _JPEG_MAX_SCAN_BYTES:
                    return None
                fp.seek(payload_len, 1)
    except OSError:
        return None
    return None


def _parse_image_header_prefix(data: bytes) -> dict[str, Any] | None:
    """纯标准库解析常见栅格图固定头部，单次小块读取即可拿到宽高。"""
    if len(data) >= 24 and data[:8] == b"\x89PNG\r\n\x1a\n" and data[12:16] == b"IHDR":
        width, height = struct.unpack(">II", data[16:24])
        if width > 0 and height > 0:
            return {
                "width": width,
                "height": height,
                "format": "png",
                "codec": "png",
                "metadata_source": "header",
            }
    if len(data) >= 10 and data[:6] in (b"GIF87a", b"GIF89a"):
        width, height = struct.unpack("<HH", data[6:10])
        if width > 0 and height > 0:
            return {
                "width": width,
                "height": height,
                "format": "gif",
                "codec": "gif",
                "metadata_source": "header",
            }
    if len(data) >= 26 and data[:2] == b"BM":
        dib_size = struct.unpack("<I", data[14:18])[0]
        if dib_size == 12 and len(data) >= 22:
            width, height = struct.unpack("<HH", data[18:22])
        elif dib_size >= 40:
            width, raw_height = struct.unpack("<ii", data[18:26])
            height = abs(raw_height)
        else:
            width = height = 0
        if width > 0 and height > 0:
            return {
                "width": width,
                "height": height,
                "format": "bmp",
                "codec": "bmp",
                "metadata_source": "header",
            }
    if len(data) >= 30 and data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        chunk = data[12:16]
        width = height = 0
        if chunk == b"VP8 " and data[23:26] == b"\x9d\x01\x2a":
            width = struct.unpack("<H", data[26:28])[0] & 0x3FFF
            height = struct.unpack("<H", data[28:30])[0] & 0x3FFF
        elif chunk == b"VP8L" and data[20] == 0x2F:
            bits = struct.unpack("<I", data[21:25])[0]
            width = (bits & 0x3FFF) + 1
            height = ((bits >> 14) & 0x3FFF) + 1
        elif chunk == b"VP8X":
            width = int.from_bytes(data[24:27], "little") + 1
            height = int.from_bytes(data[27:30], "little") + 1
        if width > 0 and height > 0:
            return {
                "width": width,
                "height": height,
                "format": "webp",
                "codec": "webp",
                "metadata_source": "header",
            }
    return None


def _probe_image_pillow(path: Path) -> dict[str, Any] | None:
    """复用 Pillow 惰性开图读头（不调用 load/verify，不解码像素）。"""
    try:
        from PIL import Image
    except Exception:  # noqa: BLE001
        return None
    try:
        with Image.open(path) as img:
            width = _positive_int(img.size[0]) if img.size else None
            height = _positive_int(img.size[1]) if img.size else None
            if not width or not height:
                return None
            fmt = str(img.format or path.suffix.lstrip(".")).strip().lower() or None
            mode = str(img.mode or "").strip() or None
            result: dict[str, Any] = {
                "width": width,
                "height": height,
                "metadata_source": "pillow",
            }
            if fmt:
                result["format"] = fmt
                result["codec"] = fmt
            if mode:
                result["color_mode"] = mode
            return result
    except Exception:  # noqa: BLE001 - 损坏图或不支持格式走后备/降级
        return None


def _probe_image_ffprobe(path: Path) -> tuple[dict[str, Any] | None, str | None]:
    """轻量头解析与 Pillow 均无法识别时，软回退 ffprobe 读单帧流元数据。"""
    ffprobe = resolve_ffmpeg_tool("ffprobe").path
    if not ffprobe:
        return None, "FFPROBE_NOT_AVAILABLE"
    try:
        completed = subprocess.run(  # noqa: S603  # 仅以参数列表调用受控本地工具，不启用 shell 解析
            [
                ffprobe,
                "-v",
                "error",
                "-select_streams",
                "v:0",
                "-show_entries",
                "stream=width,height,codec_name,pix_fmt",
                "-of",
                "json",
                str(path),
            ],
            capture_output=True,
            timeout=FFPROBE_TIMEOUT,
            check=False,
        )
    except subprocess.TimeoutExpired:
        return None, "IMAGE_PROBE_TIMEOUT"
    except OSError:
        return None, "IMAGE_PROBE_FAILED"
    if completed.returncode != 0:
        return None, "IMAGE_PROBE_FAILED"
    try:
        payload = json.loads(completed.stdout.decode("utf-8", "replace"))
        streams = payload.get("streams") or []
        stream = next(item for item in streams if isinstance(item, dict))
    except (ValueError, StopIteration, TypeError, AttributeError):
        return None, "IMAGE_PROBE_FAILED"
    width = _positive_int(stream.get("width"))
    height = _positive_int(stream.get("height"))
    if not width or not height:
        return None, "IMAGE_PROBE_FAILED"
    codec = str(stream.get("codec_name") or "").strip().lower()
    fmt = path.suffix.lstrip(".").lower() or codec
    result: dict[str, Any] = {
        "width": width,
        "height": height,
        "metadata_source": "ffprobe",
    }
    if fmt:
        result["format"] = fmt
    if codec:
        result["codec"] = codec
    pix_fmt = str(stream.get("pix_fmt") or "").strip()
    if pix_fmt:
        result["color_mode"] = pix_fmt
    return result, None


_PILLOW_NATIVE_IMAGE_SUFFIXES = frozenset(
    [".jpg", ".jpeg", ".png", ".gif", ".webp", ".bmp", ".tif", ".tiff", ".ico"]
)


def probe_image_metadata(path: Path) -> dict[str, Any]:
    """提取图片技术元数据（width/height/format/codec），损坏或不可读时优雅降级。"""
    suffix = path.suffix.lower()
    if suffix == ".jxl":
        jxl = probe_jxl_metadata(path)
        if jxl and _positive_int(jxl.get("width")) and _positive_int(jxl.get("height")):
            return {
                "status": "complete",
                "width": int(jxl["width"]),
                "height": int(jxl["height"]),
                "format": "jxl",
                "codec": "jxl",
                "metadata_source": str(jxl.get("metadata_source") or "jxl_header"),
            }
    try:
        with path.open("rb") as image_file:
            prefix = image_file.read(IMAGE_HEADER_READ_BYTES)
    except OSError:
        return {"status": "unavailable", "reason_code": "IMAGE_READ_FAILED"}
    if not prefix:
        return {"status": "unavailable", "reason_code": "IMAGE_PROBE_FAILED"}

    parsed = _parse_image_header_prefix(prefix)
    if parsed is None and prefix[:2] == b"\xff\xd8":
        jpeg_dims = _parse_jpeg_dimensions(path)
        if jpeg_dims is not None:
            parsed = {
                "width": jpeg_dims[0],
                "height": jpeg_dims[1],
                "format": "jpeg",
                "codec": "jpeg",
                "metadata_source": "header",
            }
    if parsed is None:
        parsed = _probe_image_pillow(path)
    if parsed is None:
        parsed, reason_code = _probe_image_ffprobe(path)
        if parsed is None:
            if (
                reason_code == "FFPROBE_NOT_AVAILABLE"
                and suffix in _PILLOW_NATIVE_IMAGE_SUFFIXES
            ):
                reason_code = "IMAGE_PROBE_FAILED"
            return {
                "status": "unavailable",
                "reason_code": reason_code or "IMAGE_PROBE_FAILED",
            }
    return {"status": "complete", **parsed}


def _parse_wav_header(path: Path) -> dict[str, Any] | None:
    """纯标准库解析标准 PCM/IEEE-Float WAV 头部，不读取音频数据载荷。"""
    try:
        file_size = path.stat().st_size
        with path.open("rb") as fp:
            riff = fp.read(12)
            if len(riff) != 12 or riff[:4] != b"RIFF" or riff[8:12] != b"WAVE":
                return None
            audio_format = channels = sample_rate = byte_rate = block_align = (
                bits_per_sample
            ) = 0
            data_size: int | None = None
            for _ in range(_WAV_MAX_CHUNKS):
                header = fp.read(8)
                if len(header) != 8:
                    break
                chunk_id = header[:4]
                chunk_size = struct.unpack("<I", header[4:8])[0]
                if chunk_id == b"fmt ":
                    if chunk_size < 16:
                        return None
                    fmt_data = fp.read(16)
                    if len(fmt_data) != 16:
                        return None
                    (
                        audio_format,
                        channels,
                        sample_rate,
                        byte_rate,
                        block_align,
                        bits_per_sample,
                    ) = struct.unpack("<HHIIHH", fmt_data)
                    if chunk_size > 16:
                        fp.seek(chunk_size - 16, 1)
                elif chunk_id == b"data":
                    if chunk_size == 0xFFFFFFFF:
                        return None  # RF64 / 超 4GB 交给 ffprobe
                    remaining = max(0, file_size - fp.tell())
                    data_size = min(chunk_size, remaining)
                    break
                else:
                    fp.seek(chunk_size, 1)
                if chunk_size & 1:
                    fp.seek(1, 1)
    except OSError:
        return None
    codec = _WAV_PCM_CODECS.get((audio_format, bits_per_sample))
    if (
        not codec
        or channels < 1
        or sample_rate < 1
        or bits_per_sample < 8
        or bits_per_sample % 8 != 0
        or not data_size
    ):
        return None
    expected_block_align = channels * (bits_per_sample // 8)
    expected_byte_rate = sample_rate * expected_block_align
    if (
        block_align != expected_block_align
        or byte_rate != expected_byte_rate
        or expected_byte_rate <= 0
    ):
        return None
    duration = data_size / float(expected_byte_rate)
    if not math.isfinite(duration) or duration <= 0:
        return None
    return {
        "duration_sec": round(duration, 6),
        "codec": codec,
        "sample_rate": sample_rate,
        "channels": channels,
        "bit_rate": expected_byte_rate * 8,
        "container": "wav",
        "metadata_source": "wav_header",
    }


def _probe_audio_ffprobe(path: Path) -> tuple[dict[str, Any] | None, str | None]:
    """用 ffprobe 读取音频流与容器元数据（不解码整轨，显式 UTF-8）。"""
    ffprobe = resolve_ffmpeg_tool("ffprobe").path
    if not ffprobe:
        return None, "FFPROBE_NOT_AVAILABLE"
    try:
        completed = subprocess.run(  # noqa: S603  # 仅以参数列表调用受控本地工具，不启用 shell 解析
            [
                ffprobe,
                "-v",
                "error",
                "-select_streams",
                "a:0",
                "-show_entries",
                "stream=codec_name,duration,sample_rate,channels,bit_rate:format=duration,format_name,bit_rate",
                "-of",
                "json",
                str(path),
            ],
            capture_output=True,
            timeout=FFPROBE_TIMEOUT,
            check=False,
        )
    except subprocess.TimeoutExpired:
        return None, "AUDIO_PROBE_TIMEOUT"
    except OSError:
        return None, "AUDIO_PROBE_FAILED"
    if completed.returncode != 0:
        return None, "AUDIO_PROBE_FAILED"
    try:
        payload = json.loads(completed.stdout.decode("utf-8", "replace"))
    except (ValueError, TypeError):
        return None, "AUDIO_PROBE_FAILED"
    if not isinstance(payload, dict):
        return None, "AUDIO_PROBE_FAILED"
    streams = payload.get("streams") or []
    stream = next((item for item in streams if isinstance(item, dict)), None)
    fmt = payload.get("format") if isinstance(payload.get("format"), dict) else {}
    if stream is None:
        return None, "AUDIO_PROBE_FAILED"

    codec = str(stream.get("codec_name") or "").strip().lower()
    duration = _positive_float(stream.get("duration")) or _positive_float(
        fmt.get("duration")
    )
    if duration is None or not codec:
        return None, "AUDIO_PROBE_FAILED"
    result: dict[str, Any] = {"metadata_source": "ffprobe"}
    if duration is not None:
        result["duration_sec"] = round(duration, 6)
    if codec:
        result["codec"] = codec
    sample_rate = _positive_int(stream.get("sample_rate"))
    if sample_rate is not None:
        result["sample_rate"] = sample_rate
    channels = _positive_int(stream.get("channels"))
    if channels is not None:
        result["channels"] = channels
    bit_rate = _positive_int(stream.get("bit_rate")) or _positive_int(
        fmt.get("bit_rate")
    )
    if bit_rate is not None:
        result["bit_rate"] = bit_rate
    raw_container = str(fmt.get("format_name") or path.suffix.lstrip(".")).strip()
    if raw_container:
        result["container"] = raw_container.split(",")[0].strip().lower()
    return result, None


def _is_complete_audio_metadata(meta: dict[str, Any] | None) -> bool:
    if not isinstance(meta, dict):
        return False
    return (
        _positive_float(meta.get("duration_sec")) is not None
        and bool(str(meta.get("codec") or "").strip())
    )


def probe_audio_metadata(path: Path) -> dict[str, Any]:
    """提取音频技术元数据（duration/codec/sample_rate/channels），异常优雅降级。"""
    if path.suffix.lower() == ".wav":
        wav = _parse_wav_header(path)
        if wav is not None and _is_complete_audio_metadata(wav):
            return {"status": "complete", **wav}
    parsed, reason_code = _probe_audio_ffprobe(path)
    if parsed is None or not _is_complete_audio_metadata(parsed):
        return {
            "status": "unavailable",
            "reason_code": reason_code or "AUDIO_PROBE_FAILED",
        }
    return {"status": "complete", **parsed}


def _storyboard_asset_id(asset_id: str) -> str:
    if (
        not asset_id
        or len(asset_id) > 128
        or not all(ch.isalnum() or ch in "_-" for ch in asset_id)
    ):
        raise CleanroomException(400, "INVALID_ASSET_ID", "素材标识不是安全单段")
    return asset_id


def storyboard_relative(
    asset_id: str,
    version: str | None = None,
    *,
    cache_root: str | None,
    legacy: bool = False,
) -> str:
    """分镜目录相对路径：与图片缩略图共用同一 cache_folder 受管缓存根。

    缓存根由调用方显式注入（``cache_root``），本模块不反向依赖媒体仓储，
    避免 asset_registry → media 的领域循环导入。
    旧版固定 ``media_output/storyboards`` 的缓存仍可被读取与删除（legacy=True），
    避免升级后历史产物变成无人清理的孤儿文件。
    """
    _storyboard_asset_id(asset_id)
    if legacy:
        root = LEGACY_STORYBOARD_ROOT
    elif not cache_root:
        raise CleanroomException(
            503, "CACHE_ROOT_UNAVAILABLE", "分镜缓存根未解析，无法确定落盘位置"
        )
    else:
        root = str(cache_root).strip("/") + "/" + STORYBOARD_NAMESPACE
    if version is None:
        return root + "/" + asset_id
    # 版本桶：同一资产不同版本走独立目录，避免复用旧帧。
    digest = hashlib.sha256(str(version).encode("utf-8")).hexdigest()[:12]
    return f"{root}/{asset_id}/v-{digest}"


def storyboard_directory(
    asset_id: str, version: str | None = None, *, cache_root: str | None
) -> Path:
    """专用分镜根按精确稳定ID分区，禁止路径别名及目录链接。"""
    return storage.resolve_output_directory(
        storyboard_relative(asset_id, version, cache_root=cache_root), must_exist=False
    )


def legacy_storyboard_directory(asset_id: str, version: str | None = None) -> Path:
    """旧版分镜根：仅用于清理历史缓存，不再写入。"""
    return storage.resolve_output_directory(
        storyboard_relative(asset_id, version, cache_root=None, legacy=True),
        must_exist=False,
    )


def is_storyboard_cache_name(name: str) -> bool:
    """与本模块抽帧生成命名共享精确规则，不删除任意扩展名或前缀。"""
    if _STORYBOARD_FRAME_PATTERN.fullmatch(name):
        return True
    if name == STORYBOARD_IMAGE_NAME or name == ".part-" + STORYBOARD_IMAGE_NAME:
        return True
    return name.endswith(".part.png")


def extract_frame(asset_id: str, at: float) -> dict[str, Any]:
    return _extract_frame(asset_id, at, storyboard_cache=False)


def _extract_frame(
    asset_id: str,
    at: float,
    *,
    storyboard_cache: bool,
    version: str | None = None,
    cache_root: str | None = None,
    scale_width: int | None = None,
) -> dict[str, Any]:
    """在指定时间点真实抽帧并落盘，返回真实输出文件信息。

    ``scale_width`` 仅用于分镜链路：图幅收到九宫格单格宽度，避免为合成单图
    保留 4K 级中间帧（9 帧 × 247 素材会白占几百 MB）。
    """
    video = _local_video(asset_id)
    ffmpeg = _ffmpeg("ffmpeg")
    directory = (
        storyboard_directory(asset_id, version, cache_root=cache_root)
        if storyboard_cache
        else _output_dir(asset_id)
    )
    directory.mkdir(parents=True, exist_ok=True)
    out = directory / (f"frame_{float(at):.3f}.png").replace(".", "_", 1)
    if storyboard_cache:
        if not is_storyboard_cache_name(out.name):
            raise CleanroomException(
                400, "INVALID_TIME_RANGE", "分镜时间不是有效非负数"
            )
        out = storage.resolve_output_path(
            out.relative_to(storage.data_root().resolve()).as_posix(), must_exist=False
        )
    partial = out.parent / (out.stem + ".part" + out.suffix)
    command = [
        ffmpeg,
        "-y",
        "-ss",
        f"{float(at):.3f}",
        "-i",
        str(video),
    ]
    if scale_width:
        command += ["-vf", f"scale={int(scale_width)}:-2"]
    command += ["-frames:v", "1", str(partial)]
    try:
        completed = _run(command)
        if completed.returncode != 0 or not partial.is_file():
            repo._unavailable(
                "/api/asset-registry", "MEDIA_PROCESS_FAILED", "抽帧失败"
            )
        partial.replace(out)
    finally:
        partial.unlink(missing_ok=True)
    payload = {
        "asset_id": asset_id,
        "at_seconds": float(at),
        "output_name": out.relative_to(storage.data_root().resolve()).as_posix(),
        "size_bytes": out.stat().st_size,
        "data_status": "ok",
        "data_gaps": [],
    }
    payload.update(probe(video))
    return payload


def storyboard_frame_name(at: float) -> str:
    """分镜帧文件名：与 is_storyboard_cache_name 共享同一精确规则。"""
    return (f"frame_{float(at):.3f}.png").replace(".", "_", 1)


def _reusable_frame(
    asset_id: str,
    at: float,
    video: Path,
    version: str | None,
    cache_root: str | None,
) -> dict[str, Any] | None:
    """已生成帧是否可直接复用：存在、非空且不早于源视频修改时间。"""
    directory = storyboard_directory(asset_id, version, cache_root=cache_root)
    relative = (
        directory.relative_to(storage.data_root().resolve()).as_posix()
        + "/"
        + storyboard_frame_name(at)
    )
    try:
        target = storage.resolve_output_path(relative)
        stat = target.stat()
    except (CleanroomException, OSError):
        return None
    if stat.st_size <= 0:
        return None
    try:
        if stat.st_mtime_ns < video.stat().st_mtime_ns:
            return None
    except OSError:
        return None
    return {"output_name": relative, "size_bytes": stat.st_size}


def storyboard(
    asset_id: str,
    version: str | None,
    *,
    cache_root: str | None,
    force: bool = False,
    cached_only: bool = False,
) -> dict[str, Any]:
    """按九宫格时间点生成分镜；合成图未过期即复用，不重复抽帧。

    中间帧只是合成输入：合成成功后立即删除，目录里只留一张 ``storyboard.jpg``。
    仍被 ``video_segments[].thumbnail`` 引用的帧会保留，避免元数据指向空文件。
    """
    video = _local_video(asset_id)
    if cached_only:
        cached_image = _cached_storyboard_image_readonly(
            asset_id, version, cache_root, video
        )
        if cached_image is None:
            return {
                "asset_id": asset_id,
                "version": version,
                "frames": [],
                "count": 0,
                "generated": 0,
                "cached": False,
                "image": None,
                "image_status": "missing",
                "data_status": "ok",
                "data_gaps": [],
            }
        return {
            "asset_id": asset_id,
            "version": version,
            "frames": [],
            "count": STORYBOARD_FRAME_COUNT,
            "generated": 0,
            "cached": True,
            "image": cached_image["output_name"],
            "image_width": cached_image["width"],
            "image_height": cached_image["height"],
            "image_status": "cached",
            "tile_width": cached_image["tile_width"],
            "tile_height": cached_image["tile_height"],
            "data_status": "ok",
            "data_gaps": [],
        }
    meta = probe(video)
    duration = meta.get("duration_seconds")
    if not duration or duration <= 0:
        repo._unavailable(
            "/api/asset-registry",
            "MEDIA_PROBE_FAILED",
            "无法确定视频时长，无法生成分镜",
        )
    stamps = storyboard_timestamps(duration, meta.get("fps"))
    extract_width = _storyboard_extract_width(meta.get("width"))
    if not force:
        cached_image = _reusable_storyboard_image(
            asset_id, version, cache_root, video, meta
        )
        if cached_image is not None:
            # 命中即短路：中间帧已按策略删除，不能为了回显帧清单再抽一遍。
            removed = _purge_storyboard_frames(asset_id, version, cache_root=cache_root)
            return _storyboard_payload(
                asset_id,
                version,
                meta,
                duration,
                stamps,
                cached_image,
                generated=0,
                cached=len(stamps),
                extract_width=extract_width,
                removed=removed,
            )
    frames = []
    generated = 0
    for index, at in enumerate(stamps, start=1):
        frame = _extract_frame(
            asset_id,
            at,
            storyboard_cache=True,
            version=version,
            cache_root=cache_root,
            scale_width=extract_width,
        )
        generated += 1
        frames.append(
            {
                "index": index,
                "at_seconds": round(at, 3),
                "output_name": frame["output_name"],
                "size_bytes": frame["size_bytes"],
                "status": "generated",
            }
        )
    image = _compose_storyboard(
        asset_id,
        frames,
        version=version,
        cache_root=cache_root,
        video=video,
        meta=meta,
        force=force,
    )
    removed = _purge_storyboard_frames(asset_id, version, cache_root=cache_root)
    return _storyboard_payload(
        asset_id,
        version,
        meta,
        duration,
        stamps,
        image,
        generated=generated,
        cached=0,
        extract_width=extract_width,
        removed=removed,
    )


def _cached_storyboard_image_readonly(
    asset_id: str,
    version: str | None,
    cache_root: str | None,
    video: Path,
) -> dict[str, Any] | None:
    """只读检查已有九宫格；不探测媒体、不创建目录、不生成或回写缓存。"""
    from PIL import Image, UnidentifiedImageError

    relative = storyboard_image_relative(asset_id, version, cache_root=cache_root)
    try:
        source_mtime = video.stat().st_mtime_ns
        target = storage.resolve_output_path(relative)
        stat = target.stat()
        if stat.st_size <= 0 or stat.st_mtime_ns < source_mtime:
            return None
        with Image.open(target) as image:
            width, height = image.size
    except (CleanroomException, OSError, UnidentifiedImageError):
        return None
    if width <= 0 or height <= 0:
        return None
    if width % STORYBOARD_COLUMNS or height % STORYBOARD_COLUMNS:
        return None
    return {
        "output_name": relative,
        "width": width,
        "height": height,
        "tile_width": width // STORYBOARD_COLUMNS,
        "tile_height": height // STORYBOARD_COLUMNS,
        "status": "cached",
    }


def _storyboard_payload(
    asset_id: str,
    version: str | None,
    meta: dict[str, Any],
    duration: float,
    stamps: list[float],
    image: dict[str, Any],
    *,
    generated: int,
    cached: int,
    extract_width: int,
    removed: int,
) -> dict[str, Any]:
    """统一九宫格响应：``frames`` 恒为空（中间帧不保留），只回合成单图。"""
    return {
        "asset_id": asset_id,
        "version": version,
        "duration_seconds": duration,
        "width": meta.get("width"),
        "height": meta.get("height"),
        "fps": meta.get("fps"),
        "frames": [],
        "count": len(stamps),
        "generated": generated,
        "cached": cached,
        "image": image["output_name"],
        "image_width": image["width"],
        "image_height": image["height"],
        "image_status": image["status"],
        "tile_width": image.get("tile_width", image["width"] // STORYBOARD_COLUMNS),
        "tile_height": image.get("tile_height", image["height"] // STORYBOARD_COLUMNS),
        "extract_width": extract_width,
        "frames_removed": removed,
        "data_status": "ok",
        "data_gaps": []
        if len(stamps) == STORYBOARD_FRAME_COUNT
        else ["storyboard_frames_reduced"],
    }


def _storyboard_extract_width(source_width: Any) -> int:
    """抽帧宽度：不超过单格 720，窄源不放大（拼接按原画幅，不做补边）。"""
    try:
        width = int(source_width)
    except (TypeError, ValueError):
        return STORYBOARD_TILE_WIDTH
    if width <= 0:
        return STORYBOARD_TILE_WIDTH
    return min(width, STORYBOARD_TILE_WIDTH)


def _segment_thumbnail_paths(asset_id: str) -> set[str]:
    """片段缩略图引用的帧路径：清理中间帧时必须保留，否则元数据指向空文件。"""
    try:
        record = repo.get_asset(asset_id)
    except CleanroomException:
        return set()
    metadata = record.get("metadata")
    segments = metadata.get("video_segments") if isinstance(metadata, dict) else None
    if not isinstance(segments, list):
        return set()
    return {
        str(segment.get("thumbnail")).replace("\\", "/").strip()
        for segment in segments
        if isinstance(segment, dict) and segment.get("thumbnail")
    }


def _purge_storyboard_frames(
    asset_id: str, version: str | None, *, cache_root: str | None
) -> int:
    """合成完成后删除 9 张中间帧；只按精确帧名匹配，不碰合成图与其他产物。"""
    try:
        directory = storyboard_directory(asset_id, version, cache_root=cache_root)
    except CleanroomException:
        return 0
    if not directory.is_dir():
        return 0
    keep = _segment_thumbnail_paths(asset_id)
    data_root = storage.data_root().resolve()
    removed = 0
    for child in sorted(directory.iterdir()):
        if not child.is_file() or not _STORYBOARD_FRAME_PATTERN.fullmatch(child.name):
            continue
        try:
            relative = child.relative_to(data_root).as_posix()
        except ValueError:
            continue
        if relative in keep:
            continue
        try:
            storage.resolve_output_path(relative).unlink()
        except (CleanroomException, OSError):
            continue
        removed += 1
    return removed


def storyboard_image_relative(
    asset_id: str,
    version: str | None = None,
    *,
    cache_root: str | None,
) -> str:
    """九宫格合成单图在数据根内的相对路径。"""
    return (
        storyboard_directory(asset_id, version, cache_root=cache_root)
        .relative_to(storage.data_root().resolve())
        .as_posix()
        + "/"
        + STORYBOARD_IMAGE_NAME
    )


def _reusable_storyboard_image(
    asset_id: str,
    version: str | None,
    cache_root: str | None,
    video: Path,
    meta: dict[str, Any],
) -> dict[str, Any] | None:
    """已合成的九宫格能否直接复用：新鲜、非空且画幅与源视频一致。

    画幅与源视频不一致说明是「固定横板补边」等旧口径缓存，按未命中处理重合成，
    避免升级后继续显示带黑边的旧图。
    """
    from PIL import Image, UnidentifiedImageError

    relative = storyboard_image_relative(asset_id, version, cache_root=cache_root)
    try:
        target = storage.resolve_output_path(relative)
        stat = target.stat()
        if stat.st_size <= 0 or stat.st_mtime_ns < video.stat().st_mtime_ns:
            return None
        with Image.open(target) as cached:
            size = cached.size
    except (CleanroomException, OSError, UnidentifiedImageError):
        return None
    if size[0] % STORYBOARD_COLUMNS or size[1] % STORYBOARD_COLUMNS:
        return None
    ratio = _storyboard_source_ratio(meta)
    if ratio is not None and abs(size[0] / size[1] - ratio) / ratio > 0.01:
        return None
    return {
        "output_name": relative,
        "width": size[0],
        "height": size[1],
        "tile_width": size[0] // STORYBOARD_COLUMNS,
        "tile_height": size[1] // STORYBOARD_COLUMNS,
        "status": "cached",
    }


def _storyboard_source_ratio(meta: dict[str, Any]) -> float | None:
    """源视频宽高比；拿不到就返回 None（此时不做画幅校验）。"""
    try:
        width = float(meta.get("width") or 0)
        height = float(meta.get("height") or 0)
    except (TypeError, ValueError):
        return None
    if width <= 0 or height <= 0:
        return None
    return width / height


def _compose_storyboard(
    asset_id: str,
    frames: list[dict[str, Any]],
    *,
    version: str | None,
    cache_root: str | None,
    video: Path,
    meta: dict[str, Any],
    force: bool = False,
) -> dict[str, Any]:
    """把 9 帧按素材原画幅正常拼成一张 3×3 单图；未过期则直接复用。

    拼接不做任何补边或变形：画幅就是「3 格 × 3 格」的自然尺寸，
    横屏素材出横图、竖屏素材出竖图。适配不同画幅是**展示层**的事——
    前端固定 16:9 小窗用 `object-fit:contain` 等比缩入，不裁切原图。
    """
    from PIL import Image, UnidentifiedImageError

    relative = storyboard_image_relative(asset_id, version, cache_root=cache_root)
    target = storage.resolve_output_path(relative, must_exist=False)
    if not force:
        cached = _reusable_storyboard_image(asset_id, version, cache_root, video, meta)
        if cached is not None:
            return cached
    if not frames:
        repo._unavailable(
            "/api/asset-registry", "MEDIA_PROCESS_FAILED", "没有可分镜的帧"
        )
    images = []
    try:
        for frame in frames:
            images.append(
                Image.open(storage.resolve_output_path(frame["output_name"])).convert(
                    "RGB"
                )
            )
    except (CleanroomException, OSError, UnidentifiedImageError):
        for image in images:
            image.close()
        repo._unavailable(
            "/api/asset-registry", "MEDIA_PROCESS_FAILED", "九宫格合成失败"
        )
    tile_width = max(image.width for image in images)
    tile_height = max(image.height for image in images)
    canvas = Image.new(
        "RGB",
        (tile_width * STORYBOARD_COLUMNS, tile_height * STORYBOARD_COLUMNS),
        (0, 0, 0),
    )
    for index, image in enumerate(images[: STORYBOARD_FRAME_COUNT]):
        row, column = divmod(index, STORYBOARD_COLUMNS)
        # 同一素材的帧尺寸一致；万一个别帧尺寸不同，缩小居中贴入，不拉伸不变形。
        tile = image
        if (image.width, image.height) != (tile_width, tile_height):
            tile = image.resize((tile_width, tile_height), Image.Resampling.LANCZOS)
        canvas.paste(
            tile,
            (
                column * tile_width + (tile_width - tile.width) // 2,
                row * tile_height + (tile_height - tile.height) // 2,
            ),
        )
        if tile is not image:
            tile.close()
    partial = target.parent / (".part-" + STORYBOARD_IMAGE_NAME)
    canvas_width = tile_width * STORYBOARD_COLUMNS
    canvas_height = tile_height * STORYBOARD_COLUMNS
    try:
        target.parent.mkdir(parents=True, exist_ok=True)
        partial.unlink(missing_ok=True)
        canvas.save(partial, format="JPEG", quality=STORYBOARD_IMAGE_QUALITY, optimize=True)
        partial.replace(target)
    except OSError:
        repo._unavailable(
            "/api/asset-registry", "MEDIA_PROCESS_FAILED", "九宫格保存失败"
        )
    finally:
        for image in images:
            image.close()
        canvas.close()
        partial.unlink(missing_ok=True)
    return {
        "output_name": relative,
        "width": canvas_width,
        "height": canvas_height,
        "tile_width": tile_width,
        "tile_height": tile_height,
        "status": "generated",
    }


def _storyboard_tail_window(span: float, fps: Any) -> float:
    """尾帧安全窗：``-ss`` 落在最后一帧之后（仍在容器时长内）会抽不到帧。

    有帧率时按 1.5 帧留窗，否则退回按时长比例留窗，并夹在配置上下限之间。
    """
    if isinstance(fps, (int, float)) and math.isfinite(float(fps)) and float(fps) > 0:
        tail = min(STORYBOARD_TAIL_WINDOW_MAX_SEC, 1.5 / float(fps))
    else:
        tail = min(
            STORYBOARD_TAIL_WINDOW_MAX_SEC,
            max(STORYBOARD_TAIL_WINDOW_MIN_SEC, float(span) * STORYBOARD_TAIL_WINDOW_RATIO),
        )
    return max(
        STORYBOARD_TAIL_WINDOW_MIN_SEC,
        min(STORYBOARD_TAIL_WINDOW_MAX_SEC, tail),
    )


def storyboard_timestamps(duration: float, fps: float | None = None) -> list[float]:
    """九宫格抽帧时间点：首帧、尾帧与 7 个逐级二分中间帧，共 9 个。

    等价于用户口径的递归二分：先取首/中/尾三帧，再在相邻帧之间补中间帧，
    连续补两级后正好得到 9 个等距点。

    尾部留出短尾窗：``-ss`` 落在最后一帧之后（但仍在容器时长内）会抽不到帧，
    让整批失败关闭，因此九等分的区间取 ``duration - 尾窗``。
    极短视频去重后可能少于 9 帧，此时由调用方在 ``data_gaps`` 如实标注。
    """
    span = float(duration)
    if not math.isfinite(span) or span <= 0:
        raise CleanroomException(400, "INVALID_TIME_RANGE", "视频时长不合法")
    effective = max(0.0, span - _storyboard_tail_window(span, fps))
    stamps = [
        round(effective * index / (STORYBOARD_FRAME_COUNT - 1), 3)
        for index in range(STORYBOARD_FRAME_COUNT)
    ]
    deduped: list[float] = []
    for at in stamps:
        if not deduped or at > deduped[-1]:
            deduped.append(at)
    return deduped


def _valid_segment_range(segment: Any) -> tuple[float, float] | None:
    """只接受时间戳合法的片段；非法片段保持原值，不伪造缩略图。"""
    if not isinstance(segment, dict):
        return None
    start, end = segment.get("start_sec"), segment.get("end_sec")
    if isinstance(start, bool) or isinstance(end, bool):
        return None
    if not isinstance(start, (int, float)) or not isinstance(end, (int, float)):
        return None
    try:
        start_sec, end_sec = float(start), float(end)
    except (TypeError, ValueError, OverflowError):
        return None
    if not (math.isfinite(start_sec) and math.isfinite(end_sec)):
        return None
    if start_sec < 0 or end_sec <= start_sec:
        return None
    return start_sec, end_sec


def _clamped_frame_moment(at: float, grid: dict[str, Any]) -> float:
    """把抽帧时刻夹进可解码区间。

    极短尾段（如 14.958–15.0 秒，只有一帧）的中点会落在最后一帧之后，
    ``-ss`` 抽不到帧会让整个素材失败关闭，因此向前夹到安全尾窗内。
    """
    try:
        span = float(grid.get("duration_seconds") or 0)
    except (TypeError, ValueError):
        return max(0.0, float(at))
    if span <= 0:
        return max(0.0, float(at))
    return max(0.0, min(float(at), span - _storyboard_tail_window(span, grid.get("fps"))))


def storyboard_thumbnails(
    asset_id: str, *, cache_root: str | None, force: bool = False
) -> dict[str, Any]:
    """生成九宫格与片段缩略图，并把真实落盘路径回写 ``video_segments``。

    任一片段抽帧失败即整体失败关闭：注册表保持原值，不写占位路径或假路径。
    已存在的帧按源视频 mtime 复用，重复生成不会产生新文件。
    """
    grid = storyboard(asset_id, None, cache_root=cache_root, force=force)
    video = _local_video(asset_id)
    record = repo.get_asset(asset_id)
    metadata = record.get("metadata")
    segments = metadata.get("video_segments") if isinstance(metadata, dict) else None
    result: dict[str, Any] = {
        "asset_id": asset_id,
        "storyboard": grid,
        "frames": grid["count"],
        "segment_total": 0,
        "segment_generated": 0,
        "segment_cached": 0,
        "segments_updated": 0,
        "generated": grid["generated"],
        "cached": grid["cached"],
        "data_status": "ok",
        "data_gaps": [],
    }
    if not isinstance(segments, list) or not segments:
        # 未登记片段的素材只生成九宫格，不凭空造 video_segments。
        result["data_gaps"] = ["video_segments_absent"]
        return result
    updated: list[Any] = []
    segment_generated = 0
    segment_cached = 0
    changed = False
    for segment in segments:
        window = _valid_segment_range(segment)
        if window is None:
            updated.append(segment)
            continue
        midpoint = _clamped_frame_moment((window[0] + window[1]) / 2, grid)
        reused = (
            None
            if force
            else _reusable_frame(asset_id, midpoint, video, None, cache_root)
        )
        if reused is not None:
            segment_cached += 1
            thumb = reused["output_name"]
        else:
            frame = _extract_frame(
                asset_id,
                midpoint,
                storyboard_cache=True,
                cache_root=cache_root,
                scale_width=grid.get("extract_width"),
            )
            segment_generated += 1
            thumb = frame["output_name"]
        if segment.get("thumbnail") != thumb:
            changed = True
        updated.append({**segment, "thumbnail": thumb})
    if changed:
        repo.update_asset_internal(asset_id, {"video_segments": updated})
    result.update(
        {
            "segment_total": len(segments),
            "segment_generated": segment_generated,
            "segment_cached": segment_cached,
            "segments_updated": sum(
                1
                for item in updated
                if isinstance(item, dict) and item.get("thumbnail")
            ),
            "generated": grid["generated"] + segment_generated,
            "cached": grid["cached"] + segment_cached,
        }
    )
    return result


def clip(
    asset_id: str, start: float, end: float, expected_version: int | None
) -> dict[str, Any]:
    """真实剪辑视频片段并落盘；起止时间非法一律 400。"""
    if float(end) <= float(start) or float(start) < 0:
        raise CleanroomException(
            400, "INVALID_TIME_RANGE", "结束时间必须大于开始时间且非负"
        )
    out_dir = _output_dir(asset_id)
    out = out_dir / (
        "clip_{}_{}.mp4".format(f"{float(start):.3f}", f"{float(end):.3f}")
    ).replace(".", "_", 1)
    partial = out.parent / (out.stem + ".part" + out.suffix)

    def mutate(raw: dict[str, Any]) -> Any:
        repo._cas(raw, expected_version)
        video = _local_video(asset_id)
        ffmpeg = _ffmpeg("ffmpeg")
        try:
            completed = _run(
                [
                    ffmpeg,
                    "-y",
                    "-ss",
                    f"{float(start):.3f}",
                    "-to",
                    f"{float(end):.3f}",
                    "-i",
                    str(video),
                    "-c",
                    "copy",
                    str(partial),
                ]
            )
            if completed.returncode != 0 or not partial.is_file():
                repo._unavailable(
                    "/api/asset-registry", "MEDIA_PROCESS_FAILED", "视频剪辑失败"
                )
            partial.replace(out)
        finally:
            partial.unlink(missing_ok=True)
        clip_id = repo._seq(raw, "clip_")
        record = {
            "clip_id": clip_id,
            "asset_id": asset_id,
            "start_seconds": float(start),
            "end_seconds": float(end),
            "output_name": out.relative_to(storage.data_root().resolve()).as_posix(),
            "size_bytes": out.stat().st_size,
            "created_at": storage.now_iso(),
        }
        raw.setdefault("clips", {})[clip_id] = record
        revision = repo._bump(raw)
        return {
            "clip": record,
            "revision": revision,
            "data_status": "ok",
            "data_gaps": [],
        }

    return repo.state().mutate(mutate)
