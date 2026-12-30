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

"""QIN-707：纯标准库 SFNT 字体元数据解析（TTF / OTF / TTC / OTC / WOFF）。

解析口径：
- 仅按表目录 seek 读取所需表（``name`` / ``OS/2`` / ``head`` / ``post`` / ``fvar`` /
  ``cmap`` / ``maxp``），单表长度设上限，畸形长度一律拒绝，不把整文件读入内存；
- WOFF 用标准库 ``zlib`` 解压；WOFF2 需 Brotli（不在 ``requirements.lock`` 内），
  不新增依赖，明确返回 ``WOFF2_BROTLI_UNAVAILABLE`` 降级；
- 解析失败统一抛 ``FontParseError(code)``，由调用方降级为 ``parsed=false`` 的条目，
  绝不伪造元数据。
"""

from __future__ import annotations

import struct
import zlib
from bisect import bisect_right
from pathlib import Path
from typing import Any

MAX_TABLES = 512
MAX_TABLE_BYTES = 16 * 1024 * 1024
MAX_COLLECTION_FACES = 64

#: 文字系统代表码点探测表（按展示顺序）。只要任一码点在 cmap 中命中即认为支持该系统。
SCRIPT_PROBES: tuple[tuple[str, tuple[int, ...]], ...] = (
    ("latin", (0x0041, 0x0061)),
    ("cyrillic", (0x0410,)),
    ("greek", (0x0391,)),
    ("arabic", (0x0627,)),
    ("hebrew", (0x05D0,)),
    ("devanagari", (0x0915,)),
    ("thai", (0x0E01,)),
    ("han", (0x4E2D,)),
    ("japanese", (0x3042, 0x30A2)),
    ("korean", (0xD55C,)),
)

#: 文字系统 → 语言代码的确定性映射（不编造，仅由已探测到的 scripts 推导）。
SCRIPT_LANGUAGES: dict[str, tuple[str, ...]] = {
    "latin": ("en",),
    "cyrillic": ("ru",),
    "greek": ("el",),
    "arabic": ("ar",),
    "hebrew": ("he",),
    "devanagari": ("hi",),
    "thai": ("th",),
    "han": ("zh",),
    "japanese": ("ja",),
    "korean": ("ko",),
}

#: 错误码（与接口契约一致）
ERROR_UNSUPPORTED_FORMAT = "UNSUPPORTED_FORMAT"
ERROR_WOFF2_BROTLI_UNAVAILABLE = "WOFF2_BROTLI_UNAVAILABLE"
ERROR_INVALID_SFNT = "INVALID_SFNT"
ERROR_TRUNCATED_TABLE = "TRUNCATED_TABLE"
ERROR_FILE_UNREADABLE = "FILE_UNREADABLE"


class FontParseError(Exception):
    """带稳定错误码的字体解析失败。"""

    def __init__(self, code: str, message: str = ""):
        super().__init__(message or code)
        self.code = code


class _FileReader:
    """带边界校验的只读文件访问器（按 offset/length 读取，不整文件载入）。"""

    def __init__(self, handle: Any, size: int):
        self.handle = handle
        self.size = size

    def read_at(self, offset: int, length: int) -> bytes:
        if offset < 0 or length < 0 or offset + length > self.size:
            raise FontParseError(ERROR_TRUNCATED_TABLE)
        self.handle.seek(offset)
        data = self.handle.read(length)
        if len(data) != length:
            raise FontParseError(ERROR_TRUNCATED_TABLE)
        return data


def detect_format(path: Path) -> str:
    """按文件魔数返回格式标签；读不到时返回空串。"""
    try:
        with open(path, "rb") as handle:
            signature = handle.read(4)
    except OSError:
        return ""
    if signature == b"wOF2":
        return "woff2"
    if signature == b"wOFF":
        return "woff"
    if signature == b"ttcf":
        return "collection"
    if signature == b"OTTO":
        return "otf"
    if signature in (b"\x00\x01\x00\x00", b"true", b"typ1"):
        return "ttf"
    return ""


def _decode_name_records(data: bytes) -> dict[int, str]:
    """解析 ``name`` 表：优先英文 Windows(3,1,0x409)，回退任意平台可解码记录。"""
    if len(data) < 6:
        return {}
    _fmt, count, string_offset = struct.unpack(">HHH", data[:6])
    best: dict[int, tuple[int, str]] = {}
    for index in range(min(count, 512)):
        base = 6 + index * 12
        if base + 12 > len(data):
            break
        platform, _encoding, language, name_id, length, offset = struct.unpack(
            ">HHHHHH", data[base:base + 12]
        )
        start = string_offset + offset
        if length <= 0 or start + length > len(data):
            continue
        raw = data[start:start + length]
        if platform in (0, 3):
            text = raw.decode("utf-16-be", errors="ignore")
            priority = 0 if (platform == 3 and language == 0x409) else 1
        elif platform == 1:
            text = raw.decode("mac_roman", errors="ignore")
            priority = 2
        else:
            text = raw.decode("latin-1", errors="ignore")
            priority = 3
        text = text.replace("\x00", "").strip()
        if not text:
            continue
        previous = best.get(name_id)
        if previous is None or priority < previous[0]:
            best[name_id] = (priority, text)
    return {name_id: value[1] for name_id, value in best.items()}


def _parse_os2(data: bytes | None) -> dict[str, Any]:
    out: dict[str, Any] = {}
    if not data:
        return out
    if len(data) >= 8:
        out["weight_class"], out["width_class"] = struct.unpack(">HH", data[4:8])
    if len(data) >= 64:
        out["panose"] = list(data[32:42])
        out["fs_selection"] = struct.unpack(">H", data[62:64])[0]
    return out


def _parse_head(data: bytes | None) -> dict[str, Any]:
    out: dict[str, Any] = {}
    if not data:
        return out
    if len(data) >= 20:
        out["units_per_em"] = struct.unpack(">H", data[18:20])[0]
    if len(data) >= 46:
        out["mac_style"] = struct.unpack(">H", data[44:46])[0]
    return out


def _parse_post(data: bytes | None) -> dict[str, Any]:
    if not data or len(data) < 16:
        return {}
    angle_raw = struct.unpack(">i", data[4:8])[0]
    fixed_pitch = struct.unpack(">I", data[12:16])[0] != 0
    return {"italic_angle": angle_raw / 65536.0, "is_fixed_pitch": fixed_pitch}


def _parse_fvar(data: bytes | None) -> list[dict[str, Any]]:
    """解析 ``fvar`` 可变轴；结构不完整时返回空列表（不报错、不编造轴）。"""
    if not data or len(data) < 16:
        return []
    (
        _major, _minor, axes_offset, _reserved,
        axis_count, axis_size, _instance_count, _instance_size,
    ) = struct.unpack(">HHHHHHHH", data[:16])
    if axis_size < 20 or axis_count <= 0 or axis_count > 64:
        return []
    axes: list[dict[str, Any]] = []
    for index in range(axis_count):
        offset = axes_offset + index * axis_size
        if offset + 20 > len(data):
            break
        tag = data[offset:offset + 4].decode("latin-1").strip()
        min_raw, default_raw, max_raw = struct.unpack(">iii", data[offset + 4:offset + 16])
        if not tag:
            continue
        axes.append({
            "tag": tag,
            "min": round(min_raw / 65536.0, 3),
            "default": round(default_raw / 65536.0, 3),
            "max": round(max_raw / 65536.0, 3),
        })
    return axes


class _CmapTable:
    """格式 4 / 12 的 cmap 子表，仅提供「码点是否支持」探测。"""

    def __init__(self, data: bytes, sub_offset: int, fmt: int):
        self.data = data
        self.sub_offset = sub_offset
        self.fmt = fmt
        self._groups: list[tuple[int, int]] = []
        self._starts: list[int] = []
        self._seg_count = 0
        self._end_base = self._start_base = self._delta_base = self._range_base = 0
        if fmt == 12:
            if sub_offset + 16 > len(data):
                return
            group_count = struct.unpack(">I", data[sub_offset + 12:sub_offset + 16])[0]
            base = sub_offset + 16
            groups: list[tuple[int, int]] = []
            for index in range(min(group_count, 200000)):
                offset = base + index * 12
                if offset + 12 > len(data):
                    break
                start, end, _glyph = struct.unpack(">III", data[offset:offset + 12])
                groups.append((start, end))
            groups.sort()
            self._groups = groups
            self._starts = [item[0] for item in groups]
        else:
            if sub_offset + 14 > len(data):
                return
            seg_count_x2 = struct.unpack(">H", data[sub_offset + 6:sub_offset + 8])[0]
            self._seg_count = min(seg_count_x2 // 2, 8192)
            self._end_base = sub_offset + 14
            self._start_base = self._end_base + self._seg_count * 2 + 2
            self._delta_base = self._start_base + self._seg_count * 2
            self._range_base = self._delta_base + self._seg_count * 2

    def has(self, codepoint: int) -> bool:
        if self.fmt == 12:
            index = bisect_right(self._starts, codepoint) - 1
            if index < 0:
                return False
            start, end = self._groups[index]
            return start <= codepoint <= end
        if codepoint > 0xFFFF:
            return False
        data = self.data
        for index in range(self._seg_count):
            end_offset = self._end_base + index * 2
            if end_offset + 2 > len(data):
                return False
            end = struct.unpack(">H", data[end_offset:end_offset + 2])[0]
            if codepoint > end:
                continue
            start_offset = self._start_base + index * 2
            if start_offset + 2 > len(data):
                return False
            start = struct.unpack(">H", data[start_offset:start_offset + 2])[0]
            if codepoint < start:
                return False
            delta_offset = self._delta_base + index * 2
            range_offset = self._range_base + index * 2
            if range_offset + 2 > len(data) or delta_offset + 2 > len(data):
                return False
            delta = struct.unpack(">h", data[delta_offset:delta_offset + 2])[0]
            offset_value = struct.unpack(">H", data[range_offset:range_offset + 2])[0]
            if offset_value == 0:
                return ((codepoint + delta) & 0xFFFF) != 0
            glyph_offset = range_offset + offset_value + 2 * (codepoint - start)
            if glyph_offset + 2 > len(data):
                return False
            glyph = struct.unpack(">H", data[glyph_offset:glyph_offset + 2])[0]
            if glyph == 0:
                return False
            return ((glyph + delta) & 0xFFFF) != 0
        return False


def _parse_cmap(data: bytes | None) -> _CmapTable | None:
    if not data or len(data) < 4:
        return None
    _version, table_count = struct.unpack(">HH", data[:4])
    candidates: list[tuple[int, int, int]] = []
    for index in range(min(table_count, 64)):
        base = 4 + index * 8
        if base + 8 > len(data):
            break
        platform, encoding, sub_offset = struct.unpack(">HHI", data[base:base + 8])
        if sub_offset + 4 > len(data):
            continue
        fmt = struct.unpack(">H", data[sub_offset:sub_offset + 2])[0]
        score = 0
        if fmt == 12 and platform in (0, 3):
            score = 35 if (platform == 3 and encoding == 10) else 30
        elif fmt == 4 and platform == 3 and encoding == 1:
            score = 25
        elif fmt == 4 and platform == 0:
            score = 20
        if score:
            candidates.append((score, sub_offset, fmt))
    if not candidates:
        return None
    candidates.sort(reverse=True)
    _score, sub_offset, fmt = candidates[0]
    return _CmapTable(data, sub_offset, fmt)


def _probe_scripts(cmap: _CmapTable | None) -> list[str]:
    if cmap is None:
        return []
    scripts: list[str] = []
    for script, codepoints in SCRIPT_PROBES:
        if any(cmap.has(codepoint) for codepoint in codepoints):
            scripts.append(script)
    return scripts


def _derive_languages(scripts: list[str]) -> list[str]:
    languages: list[str] = []
    for script in scripts:
        for code in SCRIPT_LANGUAGES.get(script, ()):
            if code not in languages:
                languages.append(code)
    return languages


def _classify(name: str, panose: list[int], is_fixed_pitch: bool) -> str:
    """分类启发式（仅用于筛选，详情不展示为权威元数据）。"""
    lower = (name or "").casefold()
    if is_fixed_pitch or any(token in lower for token in (
        "mono", "code", "courier", "consolas", "fixed", "等宽",
    )):
        return "monospace"
    family_type = panose[0] if len(panose) >= 2 else 0
    serif_style = panose[1] if len(panose) >= 2 else 0
    if family_type == 3 or any(token in lower for token in (
        "script", "hand", "cursive", "brush", "手写",
    )):
        return "handwriting"
    if any(token in lower for token in ("sans", "gothic", "黑", "无衬线")):
        return "sans-serif"
    if (family_type == 2 and 2 <= serif_style <= 8) or any(token in lower for token in (
        "serif", "宋", "明体", "衬线",
    )):
        return "serif"
    if family_type == 4 or any(token in lower for token in (
        "display", "deco", "banner", "headline", "展示", "艺术",
    )):
        return "display"
    return "sans-serif"


def _sfnt_directory(reader: _FileReader, base: int) -> tuple[bytes, dict[str, tuple[str, int, int, int]]]:
    header = reader.read_at(base, 12)
    sfnt_version = header[:4]
    num_tables = struct.unpack(">H", header[4:6])[0]
    if num_tables <= 0 or num_tables > MAX_TABLES:
        raise FontParseError(ERROR_INVALID_SFNT)
    records = reader.read_at(base + 12, num_tables * 16)
    tables: dict[str, tuple[str, int, int, int]] = {}
    for index in range(num_tables):
        chunk = records[index * 16:index * 16 + 16]
        tag = chunk[:4].decode("latin-1")
        offset, length = struct.unpack(">II", chunk[8:16])
        if length > MAX_TABLE_BYTES:
            raise FontParseError(ERROR_TRUNCATED_TABLE)
        tables[tag] = ("sfnt", offset, length, length)
    return sfnt_version, tables


def _woff_directory(reader: _FileReader) -> tuple[bytes, dict[str, tuple[str, int, int, int]]]:
    header = reader.read_at(0, 44)
    flavor = header[4:8]
    num_tables = struct.unpack(">H", header[12:14])[0]
    if num_tables <= 0 or num_tables > MAX_TABLES:
        raise FontParseError(ERROR_INVALID_SFNT)
    records = reader.read_at(44, num_tables * 20)
    tables: dict[str, tuple[str, int, int, int]] = {}
    for index in range(num_tables):
        chunk = records[index * 20:index * 20 + 20]
        tag = chunk[:4].decode("latin-1")
        offset, comp_length, orig_length = struct.unpack(">III", chunk[4:16])
        if orig_length > MAX_TABLE_BYTES or comp_length > MAX_TABLE_BYTES:
            raise FontParseError(ERROR_TRUNCATED_TABLE)
        tables[tag] = ("woff", offset, comp_length, orig_length)
    return flavor, tables


def _read_table(
    reader: _FileReader,
    tables: dict[str, tuple[str, int, int, int]],
    tag: str,
) -> bytes | None:
    entry = tables.get(tag)
    if entry is None:
        return None
    kind, offset, length, orig_length = entry
    raw = reader.read_at(offset, length)
    if kind == "sfnt" or length == orig_length:
        return raw
    try:
        data = zlib.decompress(raw)
    except Exception as exc:  # noqa: BLE001 - 统一收敛为字体解析错误码
        raise FontParseError(ERROR_INVALID_SFNT) from exc
    if len(data) != orig_length:
        raise FontParseError(ERROR_TRUNCATED_TABLE)
    return data


def _format_label(sfnt_version: bytes, outer: str) -> str:
    if outer == "woff":
        return "woff"
    if outer == "collection":
        return "otc" if sfnt_version == b"OTTO" else "ttc"
    if sfnt_version == b"OTTO":
        return "otf"
    if sfnt_version in (b"\x00\x01\x00\x00", b"true", b"typ1"):
        return "ttf"
    raise FontParseError(ERROR_INVALID_SFNT)


def _parse_face_tables(
    reader: _FileReader,
    sfnt_version: bytes,
    tables: dict[str, tuple[str, int, int, int]],
    outer: str,
    face_index: int,
    asset_id: str,
) -> dict[str, Any]:
    fmt = _format_label(sfnt_version, outer)
    name = _decode_name_records(_read_table(reader, tables, "name") or b"")
    os2 = _parse_os2(_read_table(reader, tables, "OS/2"))
    head = _parse_head(_read_table(reader, tables, "head"))
    post = _parse_post(_read_table(reader, tables, "post"))
    axes = _parse_fvar(_read_table(reader, tables, "fvar"))
    cmap = _parse_cmap(_read_table(reader, tables, "cmap"))

    family_name = (name.get(16) or name.get(1) or "").strip() or None
    subfamily = (name.get(17) or name.get(2) or "").strip() or None
    full_name = (name.get(4) or "").strip() or None
    postscript_name = (name.get(6) or "").strip() or None
    designer = (name.get(9) or "").strip() or None
    manufacturer = (name.get(8) or "").strip() or None
    license_text = (name.get(13) or "").strip() or None
    license_url = (name.get(14) or "").strip() or None
    copyright_text = (name.get(0) or "").strip() or None

    weight_class = os2.get("weight_class")
    width_class = os2.get("width_class")
    if weight_class is None:
        weight_class = 700 if "bold" in ((subfamily or "") + " " + (family_name or "")).casefold() else 400
    if width_class is None:
        width_class = 5

    fs_selection = os2.get("fs_selection", 0) or 0
    mac_style = head.get("mac_style", 0) or 0
    subfamily_lower = (subfamily or "").casefold()
    italic = bool(
        (fs_selection & 0x01)
        or (mac_style & 0x02)
        or ("italic" in subfamily_lower or "oblique" in subfamily_lower)
        or abs(float(post.get("italic_angle") or 0.0)) > 0.01
    )
    panose = os2.get("panose") or []
    is_fixed_pitch = bool(post.get("is_fixed_pitch"))
    category = _classify(family_name or full_name or postscript_name or "", panose, is_fixed_pitch)
    scripts = _probe_scripts(cmap)
    languages = _derive_languages(scripts)

    return {
        "asset_id": asset_id,
        "face_index": face_index,
        "family_name": family_name,
        "subfamily": subfamily,
        "full_name": full_name,
        "postscript_name": postscript_name,
        "weight_class": int(weight_class),
        "width_class": int(width_class),
        "italic": italic,
        "category": category,
        "scripts": scripts,
        "languages": languages,
        "variable": bool(axes),
        "variable_axes": axes,
        "designer": designer,
        "manufacturer": manufacturer,
        "license": license_text,
        "license_url": license_url,
        "copyright": copyright_text,
        "format": fmt,
        "parsed": True,
        "parse_error": None,
    }


def parse_font_file(path: Path, asset_id: str) -> list[dict[str, Any]]:
    """解析字体文件，返回 face 字典列表；不可解析时抛出 ``FontParseError``。"""
    try:
        size = path.stat().st_size
    except OSError as exc:
        raise FontParseError(ERROR_FILE_UNREADABLE) from exc
    if size < 12:
        raise FontParseError(ERROR_INVALID_SFNT)
    try:
        with open(path, "rb") as handle:
            reader = _FileReader(handle, size)
            signature = reader.read_at(0, 4)
            if signature == b"wOF2":
                raise FontParseError(ERROR_WOFF2_BROTLI_UNAVAILABLE)
            if signature == b"wOFF":
                flavor, tables = _woff_directory(reader)
                return [_parse_face_tables(reader, flavor, tables, "woff", 0, asset_id)]
            if signature == b"ttcf":
                header = reader.read_at(0, 12)
                num_fonts = struct.unpack(">I", header[8:12])[0]
                if num_fonts <= 0 or num_fonts > MAX_COLLECTION_FACES:
                    raise FontParseError(ERROR_INVALID_SFNT)
                offsets_raw = reader.read_at(12, num_fonts * 4)
                faces: list[dict[str, Any]] = []
                for index in range(num_fonts):
                    face_offset = struct.unpack(">I", offsets_raw[index * 4:index * 4 + 4])[0]
                    sfnt_version, tables = _sfnt_directory(reader, face_offset)
                    faces.append(
                        _parse_face_tables(reader, sfnt_version, tables, "collection", index, asset_id)
                    )
                return faces
            if signature in (b"OTTO", b"\x00\x01\x00\x00", b"true", b"typ1"):
                sfnt_version, tables = _sfnt_directory(reader, 0)
                return [_parse_face_tables(reader, sfnt_version, tables, "sfnt", 0, asset_id)]
            raise FontParseError(ERROR_UNSUPPORTED_FORMAT)
    except OSError as exc:
        raise FontParseError(ERROR_FILE_UNREADABLE) from exc


def fallback_face(
    asset_id: str,
    face_index: int,
    family_name: str,
    fmt: str,
    code: str,
) -> dict[str, Any]:
    """解析失败时的降级 face：保留条目但所有元数据为空，绝不伪造。"""
    return {
        "asset_id": asset_id,
        "face_index": face_index,
        "family_name": family_name or asset_id,
        "subfamily": None,
        "full_name": None,
        "postscript_name": None,
        "weight_class": None,
        "width_class": None,
        "italic": False,
        "category": "sans-serif",
        "scripts": [],
        "languages": [],
        "variable": False,
        "variable_axes": [],
        "designer": None,
        "manufacturer": None,
        "license": None,
        "license_url": None,
        "copyright": None,
        "format": fmt or "",
        "parsed": False,
        "parse_error": code,
    }
