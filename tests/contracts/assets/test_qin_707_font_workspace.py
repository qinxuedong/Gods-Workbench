"""QIN-707：字体库独立工作区后端契约（SFNT 解析 / 家族聚合 / 只读 API / MIME）。

覆盖 AC4：
- 白名单 OTF 真实解析；
- 测试内 struct 合成 TTF / OTF / WOFF（含 fvar）/ 多 face TTC 字节；
- WOFF2 降级、畸形表拒绝；
- 并发同 key 单飞、LRU 缓存；
- /api/fonts/library 与 /api/fonts/families/{id} 的 401/404 与字段口径；
- 字体媒体 MIME 映射。
"""

from __future__ import annotations

import shutil
import struct
import threading
import time
import zlib
from pathlib import Path
from typing import Any, Dict, Iterable, List, Optional, Tuple

import pytest
from fastapi.testclient import TestClient

from gw.api import routes_asset_registry
from gw.api.app import create_app
from gw.asset_registry import repository as asset_repo
from gw.core import storage
from gw.fonts import service as fonts_service
from gw.fonts import sfnt

ROOT = Path(__file__).resolve().parents[3]
VENDOR_FONTS = ROOT / "web" / "vendor" / "fonts"
AUTH = {"Authorization": "Bearer cleanroom-test", "X-User-Role": "editor"}


# ---------------------------------------------------------------------------
# 合成字体字节（不依赖二进制夹具）
# ---------------------------------------------------------------------------


def _pad4(data: bytes) -> bytes:
    return data + b"\x00" * ((4 - len(data) % 4) % 4)


def _name_table(records: Iterable[Tuple[int, str]]) -> bytes:
    entries: List[bytes] = []
    strings = b""
    for name_id, text in records:
        raw = text.encode("utf-16-be")
        entries.append(
            struct.pack(">HHHHHH", 3, 1, 0x409, name_id, len(raw), len(strings))
        )
        strings += raw
    header = struct.pack(">HHH", 0, len(entries), 6 + 12 * len(entries))
    return header + b"".join(entries) + strings


def _os2_table(
    weight: int = 400,
    width: int = 5,
    italic: bool = False,
    panose: Tuple[int, int] = (2, 2),
) -> bytes:
    data = bytearray(78)
    struct.pack_into(">H", data, 0, 4)
    struct.pack_into(">H", data, 4, weight)
    struct.pack_into(">H", data, 6, width)
    data[32] = panose[0]
    data[33] = panose[1]
    struct.pack_into(">H", data, 62, 1 if italic else 0)
    return bytes(data)


def _head_table(italic: bool = False) -> bytes:
    data = bytearray(54)
    struct.pack_into(">H", data, 18, 1000)
    struct.pack_into(">H", data, 44, 2 if italic else 0)
    return bytes(data)


def _post_table(is_fixed_pitch: bool = False) -> bytes:
    data = bytearray(32)
    struct.pack_into(">i", data, 4, 0)
    struct.pack_into(">I", data, 12, 1 if is_fixed_pitch else 0)
    return bytes(data)


def _fvar_table(axes: Iterable[Tuple[str, float, float, float]]) -> bytes:
    axis_list = list(axes)
    header = struct.pack(">HHHHHHHH", 1, 0, 16, 2, len(axis_list), 20, 0, 0)
    body = b""
    for tag, minimum, default, maximum in axis_list:
        body += tag.encode("ascii")
        body += struct.pack(
            ">iii",
            int(round(minimum * 65536)),
            int(round(default * 65536)),
            int(round(maximum * 65536)),
        )
        body += struct.pack(">HH", 0, 0)
    return header + body


def _cmap_table(codepoints: Iterable[int]) -> bytes:
    points = sorted(set(int(value) for value in codepoints))
    groups: List[Tuple[int, int]] = []
    for point in points:
        if groups and point == groups[-1][1] + 1:
            groups[-1] = (groups[-1][0], point)
        else:
            groups.append((point, point))
    sub_length = 16 + 12 * len(groups)
    sub = struct.pack(">HHIII", 12, 0, sub_length, 0, len(groups))
    for start, end in groups:
        sub += struct.pack(">III", start, end, start)
    return struct.pack(">HHHHI", 0, 1, 3, 10, 12) + sub


def _font_tables(
    family: str,
    subfamily: str = "Regular",
    *,
    weight: int = 400,
    width: int = 5,
    italic: bool = False,
    codepoints: Iterable[int] = (0x41, 0x61, 0x4E2D),
    variable_axes: Optional[Iterable[Tuple[str, float, float, float]]] = None,
    is_fixed_pitch: bool = False,
    extra_names: Optional[Dict[int, str]] = None,
    panose: Tuple[int, int] = (2, 2),
) -> Dict[str, bytes]:
    records: List[Tuple[int, str]] = [
        (0, f"Copyright {family}"),
        (1, family),
        (2, subfamily),
        (4, f"{family} {subfamily}"),
        (6, f"{family.replace(' ', '')}-{subfamily}"),
        (8, f"Foundry {family}"),
        (9, f"Designer {family}"),
        (13, "SIL Open Font License 1.1"),
        (14, "https://openfontlicense.org"),
    ]
    for name_id, text in (extra_names or {}).items():
        records.append((name_id, text))
    tables: Dict[str, bytes] = {
        "name": _name_table(records),
        "OS/2": _os2_table(weight=weight, width=width, italic=italic, panose=panose),
        "head": _head_table(italic=italic),
        "post": _post_table(is_fixed_pitch=is_fixed_pitch),
        "cmap": _cmap_table(codepoints),
        "maxp": struct.pack(">I", 0x00005000) + struct.pack(">H", 1),
    }
    if variable_axes:
        tables["fvar"] = _fvar_table(variable_axes)
    return tables


def _build_sfnt(
    tables: Dict[str, bytes],
    flavor: bytes = b"\x00\x01\x00\x00",
    base_offset: int = 0,
) -> bytes:
    tags = sorted(tables)
    header_len = 12 + 16 * len(tags)
    directory = b""
    body = b""
    for tag in tags:
        data = tables[tag]
        offset = base_offset + header_len + len(body)
        directory += struct.pack(">4sIII", tag.encode("ascii"), 0, offset, len(data))
        body += _pad4(data)
    return flavor + struct.pack(">HHHH", len(tags), 0, 0, 0) + directory + body


def _build_ttc(faces: List[Dict[str, bytes]], flavor: bytes = b"\x00\x01\x00\x00") -> bytes:
    count = len(faces)
    header_len = 12 + 4 * count
    offsets: List[int] = []
    blobs: List[bytes] = []
    cursor = header_len
    for tables in faces:
        blob = _build_sfnt(tables, flavor=flavor, base_offset=cursor)
        offsets.append(cursor)
        blobs.append(blob)
        cursor += len(blob)
    header = b"ttcf" + struct.pack(">HHI", 1, 0, count)
    header += b"".join(struct.pack(">I", offset) for offset in offsets)
    return header + b"".join(blobs)


def _build_woff(tables: Dict[str, bytes], flavor: bytes = b"\x00\x01\x00\x00") -> bytes:
    tags = sorted(tables)
    count = len(tags)
    header_len = 44 + 20 * count
    records = b""
    body = b""
    for tag in tags:
        raw = tables[tag]
        compressed = zlib.compress(raw)
        stored = compressed if len(compressed) < len(raw) else raw
        offset = header_len + len(body)
        records += struct.pack(">4sIIII", tag.encode("ascii"), offset, len(stored), len(raw), 0)
        body += _pad4(stored)
    total_length = header_len + len(body)
    total_sfnt = 12 + 16 * count + sum(len(_pad4(data)) for data in tables.values())
    header = struct.pack(
        ">4s4sIHHIHHIIIII",
        b"wOFF",
        flavor,
        total_length,
        count,
        0,
        total_sfnt,
        1,
        0,
        0,
        0,
        0,
        0,
        0,
    )
    return header + records + body


# ---------------------------------------------------------------------------
# 解析器
# ---------------------------------------------------------------------------


def test_sfnt_parses_whitelisted_otf(tmp_path: Path) -> None:
    normal = VENDOR_FONTS / "SourceHanSansCN-Normal.otf"
    bold = VENDOR_FONTS / "SourceHanSansCN-Bold.otf"
    assert normal.is_file() and bold.is_file()

    faces = sfnt.parse_font_file(normal, "ast_normal")
    assert len(faces) == 1
    face = faces[0]
    assert face["family_name"] == "Source Han Sans CN"
    assert face["subfamily"] == "Normal"
    assert face["weight_class"] == 350
    assert face["format"] == "otf"
    assert face["variable"] is False
    assert face["parsed"] is True and face["parse_error"] is None
    assert face["category"] == "sans-serif"
    assert {"latin", "han"}.issubset(set(face["scripts"]))
    assert {"en", "zh"}.issubset(set(face["languages"]))
    assert face["license"] and "SIL Open Font License" in face["license"]
    assert face["manufacturer"] == "Adobe"

    bold_face = sfnt.parse_font_file(bold, "ast_bold")[0]
    assert bold_face["weight_class"] == 700
    assert bold_face["subfamily"] == "Bold"
    assert bold_face["postscript_name"] == "SourceHanSansCN-Bold"


def test_sfnt_parses_synthetic_ttf_otf_woff_and_ttc(tmp_path: Path) -> None:
    tables = _font_tables("Test Sans", "Bold", weight=700, width=6, italic=True)
    ttf = tmp_path / "test-sans.ttf"
    ttf.write_bytes(_build_sfnt(tables))
    face = sfnt.parse_font_file(ttf, "ast_ttf")[0]
    assert face["family_name"] == "Test Sans"
    assert face["subfamily"] == "Bold"
    assert face["weight_class"] == 700
    assert face["width_class"] == 6
    assert face["italic"] is True
    assert face["format"] == "ttf"
    assert face["parsed"] is True
    assert face["scripts"] == ["latin", "han"]
    assert face["languages"] == ["en", "zh"]
    assert face["designer"] == "Designer Test Sans"
    assert face["manufacturer"] == "Foundry Test Sans"
    assert face["license_url"] == "https://openfontlicense.org"

    otf = tmp_path / "test-serif.otf"
    serif_tables = _font_tables(
        "Test Serif",
        "Regular",
        codepoints=(0x41, 0x0410),
        panose=(2, 3),
    )
    otf.write_bytes(_build_sfnt(serif_tables, flavor=b"OTTO"))
    serif_face = sfnt.parse_font_file(otf, "ast_otf")[0]
    assert serif_face["format"] == "otf"
    assert serif_face["category"] == "serif"
    assert serif_face["scripts"] == ["latin", "cyrillic"]
    assert serif_face["languages"] == ["en", "ru"]

    woff = tmp_path / "test-sans.woff"
    woff.write_bytes(_build_woff(_font_tables("Test Sans", "Regular")))
    woff_face = sfnt.parse_font_file(woff, "ast_woff")[0]
    assert woff_face["format"] == "woff"
    assert woff_face["family_name"] == "Test Sans"
    assert woff_face["parsed"] is True

    ttc = tmp_path / "test-collection.ttc"
    ttc.write_bytes(
        _build_ttc(
            [
                _font_tables("Collection One", "Regular"),
                _font_tables("Collection Two", "Bold", weight=700),
            ]
        )
    )
    collection = sfnt.parse_font_file(ttc, "ast_ttc")
    assert len(collection) == 2
    assert [item["family_name"] for item in collection] == ["Collection One", "Collection Two"]
    assert [item["face_index"] for item in collection] == [0, 1]
    assert all(item["format"] == "ttc" for item in collection)
    assert all(item["asset_id"] == "ast_ttc" for item in collection)


def test_sfnt_parses_variable_axes_and_typographic_names(tmp_path: Path) -> None:
    tables = _font_tables(
        "Legacy Name",
        "Regular",
        variable_axes=[("wght", 100.0, 400.0, 900.0), ("wdth", 75.0, 100.0, 125.0)],
        extra_names={16: "Variable Family", 17: "Variable Regular"},
    )
    path = tmp_path / "variable.ttf"
    path.write_bytes(_build_sfnt(tables))
    face = sfnt.parse_font_file(path, "ast_var")[0]
    assert face["family_name"] == "Variable Family"
    assert face["subfamily"] == "Variable Regular"
    assert face["variable"] is True
    assert face["variable_axes"] == [
        {"tag": "wght", "min": 100.0, "default": 400.0, "max": 900.0},
        {"tag": "wdth", "min": 75.0, "default": 100.0, "max": 125.0},
    ]


def test_sfnt_degrades_woff2_and_rejects_malformed(tmp_path: Path) -> None:
    woff2 = tmp_path / "unsupported.woff2"
    woff2.write_bytes(b"wOF2" + b"\x00" * 60)
    with pytest.raises(sfnt.FontParseError) as woff2_error:
        sfnt.parse_font_file(woff2, "ast_woff2")
    assert woff2_error.value.code == sfnt.ERROR_WOFF2_BROTLI_UNAVAILABLE

    unknown = tmp_path / "unknown.bin"
    unknown.write_bytes(b"XXXX" + b"\x00" * 60)
    with pytest.raises(sfnt.FontParseError) as unknown_error:
        sfnt.parse_font_file(unknown, "ast_unknown")
    assert unknown_error.value.code == sfnt.ERROR_UNSUPPORTED_FORMAT

    tiny = tmp_path / "tiny.ttf"
    tiny.write_bytes(b"\x00\x01\x00\x00")
    with pytest.raises(sfnt.FontParseError) as tiny_error:
        sfnt.parse_font_file(tiny, "ast_tiny")
    assert tiny_error.value.code == sfnt.ERROR_INVALID_SFNT

    # 畸形表目录：声明的表长度超过单表上限，必须拒绝而不是尝试分配/读取。
    tables = _font_tables("Bad Length")
    tables["name"] = b"\x00" * 16
    blob = bytearray(_build_sfnt(tables))
    directory_offset = 12
    for index in range(struct.unpack(">H", blob[4:6])[0]):
        base = directory_offset + index * 16
        tag = bytes(blob[base:base + 4])
        if tag == b"name":
            struct.pack_into(">I", blob, base + 12, sfnt.MAX_TABLE_BYTES + 1)
            break
    oversized = tmp_path / "oversized.ttf"
    oversized.write_bytes(bytes(blob))
    with pytest.raises(sfnt.FontParseError) as oversized_error:
        sfnt.parse_font_file(oversized, "ast_oversized")
    assert oversized_error.value.code == sfnt.ERROR_TRUNCATED_TABLE

    missing = tmp_path / "missing.ttf"
    with pytest.raises(sfnt.FontParseError) as missing_error:
        sfnt.parse_font_file(missing, "ast_missing")
    assert missing_error.value.code == sfnt.ERROR_FILE_UNREADABLE


# ---------------------------------------------------------------------------
# 服务聚合与并发单飞
# ---------------------------------------------------------------------------


def _fake_repo(
    monkeypatch: pytest.MonkeyPatch,
    assets: List[Dict[str, Any]],
    files: Dict[str, Path],
) -> None:
    def fake_list_assets(
        limit: int,
        offset: int,
        query: Optional[str],
        kind: Optional[str],
        archived: Optional[bool],
        *,
        category: Optional[str] = None,
        **_kwargs: Any,
    ) -> Dict[str, Any]:
        assert category == "font"
        page = assets[offset:offset + limit]
        return {
            "assets": page,
            "items": page,
            "total": len(assets),
            "has_more": offset + len(page) < len(assets),
            "next_offset": offset + len(page) if offset + len(page) < len(assets) else None,
        }

    monkeypatch.setattr(fonts_service.repo, "list_assets", fake_list_assets)
    monkeypatch.setattr(fonts_service.repo, "media_files", lambda ids: {
        str(asset_id): files[str(asset_id)]
        for asset_id in ids
        if str(asset_id) in files
    })


def test_service_aggregates_families_facets_and_degrades(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    fonts_service.reset_cache()
    regular = tmp_path / "source-regular.otf"
    regular.write_bytes(_build_sfnt(_font_tables("Source Sans", "Regular"), flavor=b"OTTO"))
    bold = tmp_path / "source-bold.otf"
    bold.write_bytes(_build_sfnt(_font_tables("Source Sans", "Bold", weight=700), flavor=b"OTTO"))
    collection = tmp_path / "pair.ttc"
    collection.write_bytes(
        _build_ttc([_font_tables("Alpha One", "Regular"), _font_tables("Beta Two", "Bold", weight=700)])
    )
    variable = tmp_path / "var.ttf"
    variable.write_bytes(
        _build_sfnt(
            _font_tables(
                "Variable Sans",
                "Regular",
                variable_axes=[("wght", 100.0, 400.0, 900.0)],
            )
        )
    )
    broken = tmp_path / "broken.woff2"
    broken.write_bytes(b"wOF2" + b"\x00" * 60)
    assets = [
        {"id": "ast_regular", "name": "source-regular.otf", "kind": "font"},
        {"id": "ast_bold", "name": "source-bold.otf", "kind": "font"},
        {"id": "ast_pair", "name": "pair.ttc", "kind": "font"},
        {"id": "ast_var", "name": "var.ttf", "kind": "font"},
        {"id": "ast_broken", "name": "broken.woff2", "kind": "font"},
        {"id": "ast_missing", "name": "missing-font.ttf", "kind": "font"},
    ]
    files = {
        "ast_regular": regular,
        "ast_bold": bold,
        "ast_pair": collection,
        "ast_var": variable,
        "ast_broken": broken,
    }
    _fake_repo(monkeypatch, assets, files)

    library = fonts_service.build_library()
    assert library["data_status"] == "ok"
    assert library["total"] == len(library["families"]) == 6
    assert library["face_total"] == 7

    by_name = {family["family_name"]: family for family in library["families"]}
    assert set(by_name) == {
        "Alpha One",
        "Beta Two",
        "Source Sans",
        "Variable Sans",
        "broken",
        "missing-font",
    }

    source = by_name["Source Sans"]
    assert source["source"] == "local" and source["installed"] is True
    assert [face["subfamily"] for face in source["faces"]] == ["Regular", "Bold"]
    assert [face["weight_class"] for face in source["faces"]] == [400, 700]
    assert source["category"] == "sans-serif"
    assert {"en", "zh"}.issubset(set(source["languages"]))
    assert source["language_labels"]["zh"] == {"zh": "中文（未细分）", "en": "Chinese (undetermined)"}
    assert source["language_labels"]["en"] == {"zh": "英文", "en": "English"}

    pair = by_name["Alpha One"]
    assert pair["faces"][0]["asset_id"] == "ast_pair"
    assert pair["faces"][0]["face_index"] == 0
    assert pair["faces"][0]["format"] == "ttc"
    assert by_name["Beta Two"]["faces"][0]["face_index"] == 1

    variable_family = by_name["Variable Sans"]
    assert variable_family["variable_axes"] == [
        {"tag": "wght", "min": 100.0, "default": 400.0, "max": 900.0}
    ]
    assert variable_family["faces"][0]["variable"] is True

    broken_family = by_name["broken"]
    broken_face = broken_family["faces"][0]
    assert broken_face["parsed"] is False
    assert broken_face["parse_error"] == sfnt.ERROR_WOFF2_BROTLI_UNAVAILABLE
    assert broken_family["installed"] is True

    missing_family = by_name["missing-font"]
    assert missing_family["faces"][0]["parsed"] is False
    assert missing_family["faces"][0]["parse_error"] == sfnt.ERROR_FILE_UNREADABLE
    assert missing_family["designer"] is None
    assert missing_family["language_labels"] == {}

    facets = library["facets"]
    assert facets["categories"] == [
        {"id": "sans-serif", "count": 4},
        {"id": "serif", "count": 2},
        {"id": "display", "count": 0},
        {"id": "handwriting", "count": 0},
        {"id": "monospace", "count": 0},
    ]
    source_facet = {item["id"]: item["count"] for item in facets["sources"]}
    assert source_facet["local"] == 6
    assert source_facet.get("google-fonts", 0) == 0
    assert source_facet.get("noto", 0) == 0
    language_facet = {item["id"]: item for item in facets["languages"]}
    assert language_facet["zh"]["label_zh"] == "中文（未细分）"
    assert language_facet["zh"]["label_en"] == "Chinese (undetermined)"
    assert language_facet["zh"]["count"] >= 4

    family = fonts_service.get_family(source["family_id"])
    assert family is not None and family["family_name"] == "Source Sans"
    assert fonts_service.get_family("not-a-real-family") is None
    fonts_service.reset_cache()


def test_service_singleflight_and_cache_reuse(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    fonts_service.reset_cache()
    font_file = tmp_path / "single.ttf"
    font_file.write_bytes(_build_sfnt(_font_tables("Single Flight Sans")))
    assets = [{"id": "ast_single", "name": "single.ttf", "kind": "font"}]
    _fake_repo(monkeypatch, assets, {"ast_single": font_file})

    calls = {"count": 0}
    original_parse = fonts_service.sfnt.parse_font_file
    lock = threading.Lock()

    def counting_parse(path: Path, asset_id: str) -> List[Dict[str, Any]]:
        with lock:
            calls["count"] += 1
        time.sleep(0.08)
        return original_parse(path, asset_id)

    monkeypatch.setattr(fonts_service.sfnt, "parse_font_file", counting_parse)

    results: List[Dict[str, Any]] = []
    errors: List[BaseException] = []

    def worker() -> None:
        try:
            results.append(fonts_service.build_library())
        except BaseException as exc:  # pragma: no cover - 失败时给出明确原因
            errors.append(exc)

    threads = [threading.Thread(target=worker) for _ in range(4)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()

    assert not errors, errors
    assert len(results) == 4
    assert all(result["total"] == 1 for result in results)
    assert calls["count"] == 1, "同 key 并发必须单飞，只解析一次"

    # 缓存命中：同文件再次构建不再解析。
    again = fonts_service.build_library()
    assert again["total"] == 1
    assert calls["count"] == 1
    fonts_service.reset_cache()


# ---------------------------------------------------------------------------
# HTTP 接口与 MIME
# ---------------------------------------------------------------------------


def _runtime_env(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Dict[str, Path]:
    data = tmp_path / "data"
    roots = tmp_path / "roots"
    data.mkdir()
    roots.mkdir()
    monkeypatch.setenv("GW_RUNTIME_MODE", "test")
    monkeypatch.setenv("GW_AUTH_MODE", "local")
    monkeypatch.setenv("GW_DATA_DIR", str(data))
    monkeypatch.setenv("GW_LOCAL_AUTH_DB", str(tmp_path / "auth" / "auth.sqlite3"))
    monkeypatch.setenv("GW_VIDEO_DATA_DIR", str(tmp_path / "video"))
    monkeypatch.setenv("GW_ALLOWED_ROOTS", str(roots))
    monkeypatch.setenv("GW_DISABLE_AGENT_INTEGRATION", "1")
    return {"data": data, "roots": roots}


def _register_asset(asset_id: str, source: Path, kind: str) -> Dict[str, Any]:
    root_id, canonical = storage.location_identity(source)
    info = source.stat()
    return {
        "id": asset_id,
        "asset_id": asset_id,
        "name": source.name,
        "kind": kind,
        "display_path": str(source),
        "root_id": root_id,
        "storage_root_id": root_id,
        "canonical_relpath": canonical,
        "size_bytes": int(info.st_size),
        "scan_version": {
            "size_bytes": int(info.st_size),
            "mtime_ns": int(info.st_mtime_ns),
            "ino": int(getattr(info, "st_ino", 0) or 0),
            "dev": int(getattr(info, "st_dev", 0) or 0),
        },
        "version": 1,
        "created_at": "2026-12-01T00:00:00Z",
        "updated_at": "2026-12-02T00:00:00Z",
        "hidden": False,
        "archived": False,
        "is_remote": False,
        "metadata": {},
        "tags": [],
        "relations": [],
    }


def _seed_real_fonts(runtime: Dict[str, Path]) -> Tuple[str, str]:
    roots = runtime["roots"]
    normal = roots / "SourceHanSansCN-Normal.otf"
    bold = roots / "SourceHanSansCN-Bold.otf"
    shutil.copyfile(VENDOR_FONTS / "SourceHanSansCN-Normal.otf", normal)
    shutil.copyfile(VENDOR_FONTS / "SourceHanSansCN-Bold.otf", bold)
    raw = asset_repo._blank()
    raw["assets"] = {
        "ast_font_normal": _register_asset("ast_font_normal", normal, "font"),
        "ast_font_bold": _register_asset("ast_font_bold", bold, "font"),
    }
    storage.save(asset_repo.NS_REGISTRY, raw)
    asset_repo._REGISTRY_SNAPSHOT_CACHE = None
    asset_repo._SNAPSHOT_PATHS_CACHE = None
    fonts_service.reset_cache()
    return "ast_font_normal", "ast_font_bold"


def test_fonts_api_requires_auth_and_returns_404(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    _runtime_env(tmp_path, monkeypatch)
    fonts_service.reset_cache()
    with TestClient(create_app()) as client:
        assert client.get("/api/fonts/library").status_code == 401
        assert client.get("/api/fonts/families/anything").status_code == 401

        missing = client.get("/api/fonts/families/does-not-exist", headers=AUTH)
        assert missing.status_code == 404
        detail = missing.json()["detail"]
        assert detail["code"] == "FONT_FAMILY_NOT_FOUND"
        assert detail["message"]
    fonts_service.reset_cache()


def test_fonts_api_library_family_and_media_mime(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    runtime = _runtime_env(tmp_path, monkeypatch)
    normal_id, bold_id = _seed_real_fonts(runtime)

    with TestClient(create_app()) as client:
        library_response = client.get("/api/fonts/library", headers=AUTH)
        assert library_response.status_code == 200, library_response.text
        library = library_response.json()
        assert library["data_status"] == "ok"
        assert library["total"] == 1
        assert library["face_total"] == 2
        assert len(library["families"]) == 1
        family = library["families"][0]
        assert family["family_name"] == "Source Han Sans CN"
        assert family["source"] == "local"
        assert family["installed"] is True
        assert family["category"] == "sans-serif"
        assert family["family_id"] and len(family["family_id"]) == 16
        assert [face["asset_id"] for face in family["faces"]] == [normal_id, bold_id]
        assert [face["weight_class"] for face in family["faces"]] == [350, 700]
        assert family["language_labels"]["zh"] == {"zh": "中文（未细分）", "en": "Chinese (undetermined)"}
        facets = library["facets"]
        assert facets["categories"][0] == {"id": "sans-serif", "count": 1}
        source_facet = {item["id"]: item["count"] for item in facets["sources"]}
        assert source_facet["local"] == 1
        assert source_facet.get("google-fonts", 0) == 0
        assert source_facet.get("noto", 0) == 0
        language_facet = {item["id"]: item for item in facets["languages"]}
        assert language_facet["zh"]["label_zh"] == "中文（未细分）"
        assert language_facet["zh"]["label_en"] == "Chinese (undetermined)"

        detail_response = client.get(f"/api/fonts/families/{family['family_id']}", headers=AUTH)
        assert detail_response.status_code == 200, detail_response.text
        detail = detail_response.json()
        assert detail["data_status"] == "ok"
        assert detail["family"]["family_id"] == family["family_id"]
        assert detail["family"]["faces"] == family["faces"]

        media = client.get(f"/api/asset-registry/assets/{normal_id}/media", headers=AUTH)
        assert media.status_code == 200
        assert media.headers["content-type"].startswith("font/otf")
        assert len(media.content) > 1000

    fonts_service.reset_cache()


def test_font_media_type_mapping() -> None:
    mapping = {
        "a.ttf": "font/ttf",
        "a.otf": "font/otf",
        "a.woff": "font/woff",
        "a.woff2": "font/woff2",
        "a.ttc": "font/collection",
        "a.otc": "font/collection",
    }
    for name, expected in mapping.items():
        assert routes_asset_registry._media_type(Path(name)) == expected
    assert routes_asset_registry._media_type(Path("a.png")) == "image/png"

