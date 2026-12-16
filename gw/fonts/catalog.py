# -*- coding: utf-8 -*-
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

"""QIN-708：Google Fonts / Noto 纯 JSON 字库索引加载、三源合并与分页。

索引来自固定上游提交（``storytold/craft-font-index``），逐字节校验后才解析；
本模块只读索引，不改写、不联网、不落盘字体文件。路由仍由
``gw.api.routes_asset_registry.fonts_router`` 承载（结构护栏禁止平行路由载体）。
"""

from __future__ import annotations

import hashlib
import json
import os
import shutil
import tempfile
import threading
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Tuple

from gw.core.errors import CleanroomException
from gw.fonts import cache as font_cache
from gw.fonts import downloader as font_downloader
from gw.fonts import install as font_install
from gw.fonts import service as fonts_service

#: 索引目录（默认包内），测试与排障可用 ``GW_FONT_INDEX_DIR`` 覆写为绝对路径。
DEFAULT_INDEX_DIR = Path(__file__).resolve().parent / "indexes"

#: ``sources.json`` 冻结 size / sha256（QIN-709 追加 ``cn-fonts`` 索引后为 1,204 字节）。
SOURCES_JSON_SIZE = 1204
SOURCES_JSON_SHA256 = "fe75e354c0983297373bce922319ca26f3eadbb4018d1df434ef68c05fc3b548"

#: 三个索引的冻结 size / sha256（与 ``sources.json`` 登记值一致）。
EXPECTED_INDEXES: Dict[str, Dict[str, Any]] = {
    "google-fonts": {
        "file": "google-fonts.json",
        "size": 5_672_345,
        "sha256": "89ec33d9c7644963f24c9d749787af85c347b94c3586a5f3a5bd22fe6ae6f8eb",
    },
    "noto": {
        "file": "noto.json",
        "size": 123_691,
        "sha256": "3c9a615d287f9a4e5a745ce94748dd10dbbcf4eb75370e98456e47534629da55",
    },
    "cn-fonts": {
        "file": "cn-fonts.json",
        "size": 21_888,
        "sha256": "72dc06eab432749ea9da15b4f9d454d434527620e67bf249b8181118426b13f0",
    },
}

#: 上游 source id → 对外来源枚举。
SOURCE_ID_MAP = {"google/fonts": "google-fonts", "notofonts": "noto", "cn-fonts": "cn-fonts"}

#: 来源展示顺序（local 优先，其次 Google Fonts、Noto，最后国内开源中文字体）。
SOURCE_ORDER: Tuple[str, ...] = ("local", "google-fonts", "noto", "cn-fonts")

#: 语言筛选置顶顺序（中文简/繁与未细分在前），其余按计数降序。
LANGUAGE_PINNED_ORDER: Tuple[str, ...] = ("zh_Hans", "zh_Hant", "zh", "en", "ja", "ko")

#: 中文地区变体的连字符/大小写变体 → 索引原生死下划线 ID。
_LANGUAGE_CANONICAL = {
    "zh-hans": "zh_Hans",
    "zh_hans": "zh_Hans",
    "zh-hant": "zh_Hant",
    "zh_hant": "zh_Hant",
    "zh-cn": "zh_Hans",
    "zh-sg": "zh_Hans",
    "zh-tw": "zh_Hant",
    "zh-hk": "zh_Hant",
    "zh-mo": "zh_Hant",
}

#: 地区变体归一到基码，用于 facets 计数与本地字体兼容。
_LANGUAGE_BASE_OF_VARIANT = {"zh_Hans": "zh", "zh_Hant": "zh"}

CATEGORY_MAP = {
    "SANS_SERIF": "sans-serif",
    "SERIF": "serif",
    "DISPLAY": "display",
    "HANDWRITING": "handwriting",
    "MONOSPACE": "monospace",
}

#: ISO 15924 → 前端既有小写词汇（与 ``fonts.js`` 的脚本标签对齐）。
SCRIPT_MAP = {
    "Latn": "latin",
    "Hani": "han",
    "Jpan": "japanese",
    "Kore": "korean",
    "Cyrl": "cyrillic",
    "Grek": "greek",
    "Arab": "arabic",
    "Hebr": "hebrew",
    "Deva": "devanagari",
    "Thai": "thai",
}

_WEIGHT_LABELS = {
    100: "Thin",
    200: "ExtraLight",
    300: "Light",
    400: "Regular",
    500: "Medium",
    600: "SemiBold",
    700: "Bold",
    800: "ExtraBold",
    900: "Black",
}

_LOCK = threading.Lock()
_BUNDLE_CACHE: Dict[str, Dict[str, Any]] = {}


def reset_cache() -> None:
    """测试辅助：丢弃已加载索引缓存。"""
    with _LOCK:
        _BUNDLE_CACHE.clear()


def index_dir() -> Path:
    """返回索引目录；环境变量覆写必须是存在的绝对路径。"""
    raw = os.environ.get("GW_FONT_INDEX_DIR", "").strip()
    if not raw:
        return DEFAULT_INDEX_DIR
    path = Path(raw)
    if not path.is_absolute() or not path.is_dir():
        raise CleanroomException(503, "FONT_INDEX_UNAVAILABLE", "字体索引目录不可用")
    return path


def _sha256_of(path: Path) -> str:
    digest = hashlib.sha256()
    with open(path, "rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def _verify_file(path: Path, *, size: int, sha256: str) -> None:
    if not path.is_file():
        raise CleanroomException(503, "FONT_INDEX_UNAVAILABLE", "字体索引文件缺失")
    if path.stat().st_size != int(size):
        raise CleanroomException(503, "FONT_INDEX_INTEGRITY", "字体索引大小校验失败")
    if _sha256_of(path) != sha256:
        raise CleanroomException(503, "FONT_INDEX_INTEGRITY", "字体索引摘要校验失败")


def _read_json(path: Path) -> Dict[str, Any]:
    try:
        with open(path, encoding="utf-8") as handle:
            payload = json.load(handle)
    except (OSError, json.JSONDecodeError) as exc:
        raise CleanroomException(503, "FONT_INDEX_INTEGRITY", "字体索引解析失败") from exc
    if not isinstance(payload, dict):
        raise CleanroomException(503, "FONT_INDEX_INTEGRITY", "字体索引结构不合法")
    return payload


def _decode_json(raw: bytes) -> Dict[str, Any]:
    try:
        payload = json.loads(raw.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise CleanroomException(503, "FONT_INDEX_INTEGRITY", "字体索引解析失败") from exc
    if not isinstance(payload, dict):
        raise CleanroomException(503, "FONT_INDEX_INTEGRITY", "字体索引结构不合法")
    return payload


def _source_meta(payload: Dict[str, Any]) -> Dict[str, Any]:
    """提取下载模板与默认仓库/引用；``url_templates`` 优先于 ``file_urls``。

    ``url_templates`` 区分 ``repo``（仓库文件树）与 ``release``（GitHub Releases
    附件）两类地址；``file_urls`` / ``base_url`` 的既有语义完全保留。
    """
    info = payload.get("source_info") if isinstance(payload.get("source_info"), dict) else {}
    kinds: Dict[str, List[str]] = {}
    templates_raw = info.get("url_templates")
    if isinstance(templates_raw, dict):
        for kind in ("repo", "release"):
            items = [
                str(item or "").strip()
                for item in templates_raw.get(kind) or []
                if "{path}" in str(item or "")
            ]
            if items:
                kinds[kind] = items
    default_templates: List[str] = []
    for item in info.get("file_urls") or []:
        text = str(item or "").strip()
        if text and "{path}" in text:
            default_templates.append(text)
    if not default_templates:
        for key in ("base_url", "fallback_base_url"):
            base = str(payload.get(key) or "").strip().rstrip("/")
            if base:
                default_templates.append(f"{base}/{{path}}")
    if default_templates:
        kinds.setdefault("repo", default_templates)
    return {
        "templates": kinds.get("repo") or [],
        "templates_by_kind": kinds,
        "repo": str(payload.get("repo") or info.get("repo") or ""),
        "ref": str(payload.get("ref") or payload.get("commit") or ""),
    }


def _render_bases(
    meta: Dict[str, Any], repo: str, ref: str, kind: str = "repo"
) -> Dict[str, str]:
    """把模板渲染为候选基础地址。

    ``repo`` 类首个模板为 jsdelivr、其余为 direct；``release`` 类只产出 direct，
    绝不把 Releases 附件伪装成 jsdelivr 源。
    """
    by_kind = meta.get("templates_by_kind") or {}
    templates = by_kind.get(kind) or (meta.get("templates") or [] if kind == "repo" else [])
    bases: Dict[str, str] = {}
    for index, template in enumerate(templates):
        raw_template = str(template)
        # 模板需要 repo/ref 但调用方没给时跳过，避免渲染出 ``gh/@`` 这类空段地址。
        if ("{repo}" in raw_template and not repo) or ("{ref}" in raw_template and not ref):
            continue
        text = (
            raw_template.replace("{repo}", repo)
            .replace("{ref}", ref)
            .replace("{path}", "")
            .rstrip("/")
        )
        if not text:
            continue
        key = "jsdelivr" if (kind == "repo" and index == 0) else "direct"
        bases.setdefault(key, text)
    return bases


def load_indexes() -> Dict[str, Any]:
    """加载并校验三份索引，返回合并视图（进程内缓存）。"""
    directory = index_dir()
    key = str(directory)
    with _LOCK:
        hit = _BUNDLE_CACHE.get(key)
    if hit is not None:
        return hit

    sources_path = directory / "sources.json"
    if not sources_path.is_file():
        raise CleanroomException(503, "FONT_INDEX_UNAVAILABLE", "字体索引清单缺失")
    sources_bytes = sources_path.read_bytes()
    # 默认包内索引必须匹配冻结大小与摘要；测试/排障覆写目录只校验清单内部一致性。
    if directory == DEFAULT_INDEX_DIR:
        if len(sources_bytes) != SOURCES_JSON_SIZE:
            raise CleanroomException(503, "FONT_INDEX_INTEGRITY", "字体索引清单大小校验失败")
        if hashlib.sha256(sources_bytes).hexdigest() != SOURCES_JSON_SHA256:
            raise CleanroomException(503, "FONT_INDEX_INTEGRITY", "字体索引清单摘要校验失败")
    sources = _decode_json(sources_bytes)

    families: List[Dict[str, Any]] = []
    commits: Dict[str, str] = {}
    bases: Dict[str, Dict[str, str]] = {}
    sources_meta: Dict[str, Dict[str, Any]] = {}
    seen: set[str] = set()
    for entry in sources.get("indexes") or []:
        if not isinstance(entry, dict):
            continue
        raw_source = str(entry.get("source") or "")
        source_key = SOURCE_ID_MAP.get(raw_source)
        if not source_key or source_key in seen:
            continue
        seen.add(source_key)
        expected = EXPECTED_INDEXES.get(source_key)
        if expected is None:
            continue
        path = directory / str(expected["file"])
        size = int(entry.get("size") or expected["size"])
        sha256 = str(entry.get("sha256") or expected["sha256"])
        _verify_file(path, size=size, sha256=sha256)
        payload = _read_json(path)
        commits[source_key] = str(payload.get("commit") or entry.get("commit") or "")
        meta = _source_meta(payload)
        sources_meta[source_key] = meta
        bases[source_key] = _render_bases(meta, meta["repo"], meta["ref"])
        families.extend(
            _normalize_index_families(payload, source_key, str(payload.get("commit") or ""))
        )

    families.sort(key=lambda item: (item["family_name"].casefold(), item["source"]))
    bundle = {
        "version": str(sources.get("version") or ""),
        "commits": commits,
        "bases": bases,
        "sources": sources_meta,
        "families": families,
        "family_count": len(families),
    }
    with _LOCK:
        _BUNDLE_CACHE[key] = bundle
    return bundle


def _normalize_script(code: Any) -> str:
    text = str(code or "").strip()
    if not text:
        return ""
    return SCRIPT_MAP.get(text, text)


def _language_base(language_id: Any) -> str:
    text = str(language_id or "").strip()
    if not text:
        return ""
    return text.split("_", 1)[0]


def _canonical_language(code: Any) -> str:
    """语言入参归一：连字符/大小写变体统一到索引原生的下划线 ID。"""
    text = str(code or "").strip()
    if not text:
        return ""
    return _LANGUAGE_CANONICAL.get(text.casefold(), text)


def _language_facet_ids(family: Dict[str, Any]) -> List[str]:
    """家族在「语言」筛选里的归属。

    中文按地区变体拆分；仅解析出基码 ``zh``（典型为本地 sfnt 字体）时单独归入
    ``zh``「未细分」，不并入简体/繁体，避免凭空推断字形归属。
    """
    bases = [str(item) for item in family.get("languages") or [] if item]
    variants = [
        str(item)
        for item in family.get("language_ids") or []
        if str(item) in _LANGUAGE_BASE_OF_VARIANT
    ]
    result: List[str] = []
    if variants:
        result.extend(sorted(set(variants)))
    elif "zh" in bases:
        result.append("zh")
    for base in bases:
        if base == "zh":
            continue
        if base not in result:
            result.append(base)
    return result


def _language_matches(family: Dict[str, Any], language: str) -> bool:
    """筛选命中规则：中文变体按全码、未细分按「仅有基码」、其余按基码/全码。"""
    if not language:
        return True
    bases = [str(item) for item in family.get("languages") or []]
    ids = [str(item) for item in family.get("language_ids") or []]
    if language in _LANGUAGE_BASE_OF_VARIANT:
        return language in ids
    if language == "zh":
        return "zh" in bases and not any(item in _LANGUAGE_BASE_OF_VARIANT for item in ids)
    return language in bases or language in ids


def _ext_format(path: str) -> str:
    suffix = Path(path).suffix.lower().lstrip(".")
    return suffix or ""


def _weight_label(weight: Any, italic: bool) -> str:
    try:
        value = int(weight)
    except (TypeError, ValueError):
        value = 400
    label = _WEIGHT_LABELS.get(value, str(value))
    return f"{label} Italic" if italic else label


def _normalize_index_families(
    payload: Dict[str, Any], source_key: str, commit: str
) -> List[Dict[str, Any]]:
    languages = payload.get("languages") if isinstance(payload.get("languages"), list) else []
    result: List[Dict[str, Any]] = []
    for raw in payload.get("families") or []:
        if not isinstance(raw, dict):
            continue
        family_name = " ".join(str(raw.get("family") or "").split())
        if not family_name:
            continue
        family_id, normalized_name = fonts_service._family_identity(family_name)
        language_ids = []
        for item in raw.get("languages") or []:
            try:
                language = languages[int(item)]
            except (TypeError, ValueError, IndexError):
                continue
            if isinstance(language, dict):
                language_id = str(language.get("id") or "")
                if language_id:
                    language_ids.append(language_id)
        base_languages = sorted({_language_base(item) for item in language_ids if item})
        scripts = sorted({_normalize_script(item) for item in raw.get("scripts") or [] if item})
        categories = [
            CATEGORY_MAP.get(str(item), "")
            for item in raw.get("categories") or []
            if CATEGORY_MAP.get(str(item))
        ]
        category = categories[0] if categories else "sans-serif"
        distribution = _distribution(raw)
        faces: List[Dict[str, Any]] = []
        for index, file_entry in enumerate(raw.get("files") or []):
            face = _index_face(file_entry, source_key, index, normalized_name)
            if face is not None:
                faces.append(face)
        # QIN-709：guide 家族仅登记官方获取信息，允许空 faces 进入目录；
        # 其余来源（无 distribution 字段）保持「无字面即跳过」的既有行为。
        if not faces and distribution != "guide":
            continue
        result.append(
            {
                "family_id": family_id,
                "family_name": normalized_name,
                "category": category,
                "source": source_key,
                "origin": "catalog",
                "installed": False,
                "system": False,
                "preview": {
                    "available": distribution != "guide",
                    "cached": any(face["cached"] for face in faces),
                },
                "faces": faces,
                "variable_axes": [axis for face in faces for axis in face.pop("_axes", [])],
                "scripts": scripts,
                "languages": base_languages,
                "language_labels": {
                    code: fonts_service._language_label(code) for code in base_languages
                },
                "language_ids": sorted(set(language_ids)),
                "license": raw.get("license"),
                "license_path": raw.get("license_path"),
                "license_file": raw.get("license_file") or None,
                "license_url": None,
                "designer": raw.get("designer"),
                "designer_zh": raw.get("designer_zh"),
                "manufacturer": None,
                "copyright": raw.get("copyright"),
                "sample_script": _normalize_script(raw.get("sample_script")),
                "sample_text_zh": raw.get("sample_text_zh"),
                "tags": list(raw.get("tags") or []),
                "distribution": distribution,
                "distribution_note": raw.get("distribution_note"),
                "official_url": str(raw.get("official_url") or ""),
                "archive": raw.get("archive") if isinstance(raw.get("archive"), dict) else None,
                "url_kind": str(raw.get("url_kind") or "repo"),
                "index_commit": commit,
                "repo": str(raw.get("repo") or ""),
                "ref": str(raw.get("ref") or ""),
            }
        )
    return result


def _distribution(raw: Dict[str, Any]) -> str:
    """家族分发级别；缺省 ``direct`` 以兼容 google / noto 既有索引。"""
    value = str(raw.get("distribution") or "direct").strip().lower()
    return "guide" if value == "guide" else "direct"


def _index_face(
    file_entry: Dict[str, Any], source_key: str, index: int, family_name: str
) -> Optional[Dict[str, Any]]:
    if not isinstance(file_entry, dict):
        return None
    sha256 = str(file_entry.get("sha256") or "")
    path = str(file_entry.get("path") or "")
    if not sha256 or not path:
        return None
    fmt = _ext_format(path)
    weight = file_entry.get("weight")
    style = str(file_entry.get("style") or "normal")
    italic = style == "italic"
    axes = []
    for axis in file_entry.get("axes") or []:
        if not isinstance(axis, dict):
            continue
        tag = str(axis.get("tag") or "")
        if not tag:
            continue
        axes.append(
            {
                "tag": tag,
                "min": float(axis.get("min") or 0.0),
                "default": float(axis.get("max") or axis.get("min") or 0.0),
                "max": float(axis.get("max") or 0.0),
            }
        )
    postscripts = file_entry.get("postscript") or []
    postscript_name = str(postscripts[0]) if postscripts else None
    size = int(file_entry.get("size") or 0)
    return {
        "face_key": f"catalog:{source_key}:sha256:{sha256}#{index}",
        "origin": "catalog",
        "sha256": sha256,
        "source_path": path,
        "source": source_key,
        "face_index": index,
        "subfamily": _weight_label(weight, italic),
        "weight_class": int(weight) if str(weight or "").isdigit() else 400,
        "width_class": 5,
        "style": "italic" if italic else "normal",
        "italic": italic,
        "postscript_name": postscript_name,
        "format": fmt,
        "role": str(file_entry.get("role") or "font"),
        "variable": bool(axes),
        "parsed": True,
        "parse_error": None,
        "url": f"/api/fonts/cache/{sha256}.{fmt}" if fmt else f"/api/fonts/cache/{sha256}",
        "size": size,
        "cached": False,
        "installed": False,
        "system": False,
        "_axes": axes,
    }


def _installed_overlay() -> Dict[str, Dict[str, Any]]:
    overlay: Dict[str, Dict[str, Any]] = {}
    for family in font_install.installed_families():
        overlay[str(family.get("family_id") or "")] = family
    return overlay


def _local_families() -> List[Dict[str, Any]]:
    return list(fonts_service.build_library()["families"])


def _merge_installed_faces(
    family: Dict[str, Any], overlay: Dict[str, Any]
) -> Dict[str, Any]:
    """在线家族叠加已安装字面：按 sha256 逐面合并，未安装字面继续可见可装。"""
    installed_by_sha = {
        str(face.get("sha256") or ""): face
        for face in overlay.get("faces") or []
        if str(face.get("sha256") or "")
    }
    faces: List[Dict[str, Any]] = []
    seen: set[str] = set()
    for face in family.get("faces") or []:
        item = dict(face)
        sha256 = str(item.get("sha256") or "")
        installed_face = installed_by_sha.get(sha256)
        if installed_face is not None:
            seen.add(sha256)
            item["installed"] = True
            item["system"] = bool(installed_face.get("system"))
            item["entry_id"] = installed_face.get("entry_id")
            item["cached"] = True
            item["parsed"] = True
            if installed_face.get("url"):
                item["url"] = str(installed_face["url"])
        faces.append(item)
    for sha256, installed_face in installed_by_sha.items():
        if sha256 in seen:
            continue
        faces.append(dict(installed_face))
    merged = dict(family)
    merged["faces"] = faces
    merged["origin"] = "catalog"
    merged["installed"] = True
    merged["system"] = bool(overlay.get("system"))
    merged["entry_ids"] = list(overlay.get("entry_ids") or [])
    return merged


def _merge_families() -> List[Dict[str, Any]]:
    """三源按 family_id 去重合并：local > installed+catalog > catalog。"""
    merged: Dict[str, Dict[str, Any]] = {}
    for family in load_indexes()["families"]:
        # 同一家族在多个上游出现时保留先出现者（sources.json 顺序：google 优先于 noto）。
        merged.setdefault(family["family_id"], family)
    for overlay in _installed_overlay().values():
        family_id = str(overlay.get("family_id") or "")
        base = merged.get(family_id)
        merged[family_id] = _merge_installed_faces(base, overlay) if base else overlay
    for family in _local_families():
        if family.get("origin") == "installed":
            # 安装态已由 overlay 逐面合并，不能再让 library 的仅已安装视图覆盖在线字面。
            continue
        merged[family["family_id"]] = family
    return sorted(merged.values(), key=lambda item: item["family_name"].casefold())


def _matches_query(family: Dict[str, Any], needle: str) -> bool:
    if not needle:
        return True
    haystack = [
        family.get("family_name") or "",
        family.get("category") or "",
        family.get("source") or "",
    ]
    haystack.extend(family.get("languages") or [])
    haystack.extend(family.get("scripts") or [])
    for labels in (family.get("language_labels") or {}).values():
        if isinstance(labels, dict):
            haystack.extend(value for value in labels.values() if value)
    for face in family.get("faces") or []:
        haystack.extend(
            [
                str(face.get("postscript_name") or ""),
                str(face.get("subfamily") or ""),
                str(face.get("weight_class") or ""),
            ]
        )
    return needle in " ".join(str(item) for item in haystack if item).casefold()


def _filtered(
    families: Sequence[Dict[str, Any]],
    *,
    source: str = "",
    category: str = "",
    language: str = "",
    script: str = "",
    query: str = "",
    show: str = "all",
) -> List[Dict[str, Any]]:
    needle = str(query or "").strip().casefold()
    result: List[Dict[str, Any]] = []
    for family in families:
        if source and family.get("source") != source:
            continue
        if category and family.get("category") != category:
            continue
        if language and not _language_matches(family, _canonical_language(language)):
            continue
        if script and script not in (family.get("scripts") or []):
            continue
        if not _matches_query(family, needle):
            continue
        if show == "installed" and family.get("installed") is not True:
            continue
        if show == "not-installed" and family.get("installed") is True:
            continue
        result.append(family)
    return result


def _facets(families: Sequence[Dict[str, Any]]) -> Dict[str, Any]:
    category_counts = {category: 0 for category in fonts_service.CATEGORY_ORDER}
    script_counts: Dict[str, int] = {}
    language_counts: Dict[str, int] = {}
    source_counts = {source: 0 for source in SOURCE_ORDER}
    for family in families:
        category = family.get("category")
        if category in category_counts:
            category_counts[category] += 1
        for script in family.get("scripts") or []:
            script_counts[script] = script_counts.get(script, 0) + 1
        for language in _language_facet_ids(family):
            language_counts[language] = language_counts.get(language, 0) + 1
        source = family.get("source")
        if source in source_counts:
            source_counts[source] += 1

    def language_sort_key(item: Tuple[str, int]) -> Tuple[int, int, str]:
        language, count = item
        try:
            pinned = LANGUAGE_PINNED_ORDER.index(language)
        except ValueError:
            pinned = len(LANGUAGE_PINNED_ORDER)
        return (pinned, -count, language)

    return {
        "categories": [
            {"id": category, "count": category_counts.get(category, 0)}
            for category in fonts_service.CATEGORY_ORDER
        ],
        "scripts": [
            {"id": script, "count": count}
            for script, count in sorted(script_counts.items(), key=lambda item: (-item[1], item[0]))
        ],
        "languages": [
            {
                "id": language,
                "count": count,
                "label_zh": fonts_service._language_label(language)["zh"],
                "label_en": fonts_service._language_label(language)["en"],
            }
            for language, count in sorted(language_counts.items(), key=language_sort_key)
        ],
        "sources": [
            {"id": source, "count": source_counts.get(source, 0)} for source in SOURCE_ORDER
        ],
    }


def _refresh_family(family: Dict[str, Any]) -> Dict[str, Any]:
    """返回页面副本并刷新缓存标记，避免污染进程内静态索引缓存。"""
    faces: List[Dict[str, Any]] = []
    any_cached = False
    for face in family.get("faces") or []:
        item = dict(face)
        if (
            item.get("origin") == "catalog"
            and item.get("sha256")
            and item.get("installed") is not True
        ):
            item["cached"] = font_cache.cache_exists(
                str(item["sha256"]), str(item.get("format") or ""), int(item.get("size") or 0)
            )
        any_cached = bool(any_cached or item.get("cached"))
        faces.append(item)
    result = dict(family)
    result["faces"] = faces
    preview = dict(family.get("preview") or {})
    preview["cached"] = any_cached
    result["preview"] = preview
    return result


def download_bases(source_key: str, family: Optional[Dict[str, Any]] = None) -> Dict[str, str]:
    """返回指定来源（可带家族级 repo/ref 与 ``url_kind`` 覆盖）的下载基础地址。"""
    bundle = load_indexes()
    meta = (bundle.get("sources") or {}).get(str(source_key))
    if not meta:
        return {}
    payload = family if isinstance(family, dict) else {}
    if str(payload.get("distribution") or "direct") == "guide":
        # guide 家族只登记官方获取信息，不渲染任何下载基址。
        return {}
    repo = str(payload.get("repo") or meta.get("repo") or "")
    ref = str(payload.get("ref") or meta.get("ref") or "")
    kind = "release" if str(payload.get("url_kind") or "repo") == "release" else "repo"
    bases = _render_bases(meta, repo, ref, kind)
    if kind == "release" and bases.get("direct"):
        # Releases 附件用独立键表达，不与仓库树的 jsdelivr/direct 混淆。
        return {"release": bases["direct"]}
    return bases


def license_bases(source_key: str, family: Dict[str, Any]) -> Dict[str, str]:
    """许可证文件通常仍在仓库树；``license_file.url_kind`` 可显式改为 Releases 附件。"""
    bundle = load_indexes()
    meta = (bundle.get("sources") or {}).get(str(source_key))
    if not meta:
        return {}
    family = family if isinstance(family, dict) else {}
    if str(family.get("distribution") or "direct") == "guide":
        return {}
    license_file = family.get("license_file") if isinstance(family.get("license_file"), dict) else {}
    repo = str(license_file.get("repo") or family.get("repo") or meta.get("repo") or "")
    ref = str(license_file.get("ref") or family.get("ref") or meta.get("ref") or "")
    kind = "release" if str(license_file.get("url_kind") or "repo") == "release" else "repo"
    bases = _render_bases(meta, repo, ref, kind)
    if kind == "release" and bases.get("direct"):
        return {"release": bases["direct"]}
    return bases


def build_catalog(    *,
    source: str = "",
    category: str = "",
    language: str = "",
    script: str = "",
    query: str = "",
    show: str = "all",
    offset: int = 0,
    limit: int = 60,
) -> Dict[str, Any]:
    """合并三源并分页返回；``total``/``facets`` 为去重后的单一真源。"""
    from gw.fonts import downloader as font_downloader

    bundle = load_indexes()
    families = _merge_families()
    filtered = _filtered(
        families,
        source=source,
        category=category,
        language=language,
        script=script,
        query=query,
        show=show,
    )
    installed_filtered = _filtered(
        families,
        source=source,
        category=category,
        language=language,
        script=script,
        query=query,
        show="all",
    )
    installed_total = sum(1 for family in installed_filtered if family.get("installed") is True)
    safe_limit = max(1, min(int(limit or 60), 120))
    safe_offset = max(0, int(offset or 0))
    page = filtered[safe_offset : safe_offset + safe_limit]
    return {
        "data_status": "ok",
        "total": len(filtered),
        "installed_total": installed_total,
        "face_total": sum(len(family.get("faces") or []) for family in filtered),
        "offset": safe_offset,
        "limit": safe_limit,
        "families": [_refresh_family(family) for family in page],
        "facets": _facets(families),
        "index_version": bundle["version"],
        "index_commit": bundle["commits"].get("google-fonts", ""),
        "index_commits": dict(bundle["commits"]),
        "offline": font_downloader.is_offline(),
    }


def get_family_detail(family_id: str) -> Optional[Dict[str, Any]]:
    """按 family_id 依次在 local → catalog+installed 合并 → installed 查找。"""
    local = fonts_service.get_family(family_id)
    if local is not None and local.get("origin") != "installed":
        return local
    overlay = _installed_overlay().get(family_id)
    online = catalog_family(family_id)
    if online is not None:
        return _merge_installed_faces(online, overlay) if overlay is not None else dict(online)
    if overlay is not None:
        return overlay
    return None


def catalog_family(family_id: str) -> Optional[Dict[str, Any]]:
    """只查在线索引（供安装/预览解析上游路径）。"""
    for family in load_indexes()["families"]:
        if family["family_id"] == family_id:
            return family
    return None


def _find_face(family: Dict[str, Any], face_key: str) -> Optional[Dict[str, Any]]:
    for face in family.get("faces") or []:
        if str(face.get("face_key") or "") == face_key:
            return face
    return None


def _require_previewable(family: Dict[str, Any]) -> None:
    """guide 家族在查 face 之前前置拦截：授权不允许程序化下载。"""
    if str(family.get("distribution") or "direct") == "guide":
        raise CleanroomException(
            409,
            "FONT_NOT_DISTRIBUTABLE",
            "该字体授权不允许程序化下载，请按官方指引获取后在本地导入",
        )


def _select_preview_face(family: Dict[str, Any], face: Dict[str, Any]) -> Dict[str, Any]:
    """同字重优先取 ``role=preview`` 的轻量字面（如 woff2），否则回退完整字体。"""
    if str(face.get("role") or "font") == "preview":
        return face
    weight = face.get("weight_class")
    style = str(face.get("style") or "normal")
    for candidate in family.get("faces") or []:
        if str(candidate.get("role") or "font") != "preview":
            continue
        if candidate.get("weight_class") == weight and str(candidate.get("style") or "normal") == style:
            return candidate
    return face


def ensure_preview(family_id: str, face_key: str) -> Dict[str, Any]:
    """确保单个字面可预览：命中缓存直接返回，否则按源顺序下载并校验。"""
    family = get_family_detail(family_id)
    if family is None:
        raise CleanroomException(404, "FONT_FAMILY_NOT_FOUND", "字体家族不存在")
    _require_previewable(family)
    face = _find_face(family, face_key)
    if face is None:
        raise CleanroomException(400, "FONT_FACE_NOT_FOUND", "字面不存在")
    origin = str(face.get("origin") or "")
    if origin in ("local", "installed"):
        return {
            "family_id": family_id,
            "face_key": face_key,
            "sha256": face.get("sha256"),
            "size": int(face.get("size") or 0),
            "format": str(face.get("format") or ""),
            "url": str(face.get("url") or ""),
            "cached": True,
            "preview_kind": "full",
            "source": str(family.get("source") or origin),
        }
    face = _select_preview_face(family, face)
    sha256 = str(face.get("sha256") or "")
    fmt = str(face.get("format") or "")
    size = int(face.get("size") or 0)
    rel_path = str(face.get("source_path") or "")
    preview_kind = "woff2" if fmt == "woff2" else "full"
    if font_cache.cache_exists(sha256, fmt, size):
        return {
            "family_id": family_id,
            "face_key": face_key,
            "sha256": sha256,
            "size": size,
            "format": fmt,
            "url": f"/api/fonts/cache/{sha256}.{fmt}",
            "cached": True,
            "preview_kind": preview_kind,
            "source": str(face.get("source") or ""),
        }
    staging = Path(tempfile.mkdtemp(prefix="gw-font-preview-"))
    try:
        downloaded = font_downloader.download_verified(
            path_in_repo=rel_path,
            bases=download_bases(str(face.get("source") or ""), family),
            expected_sha256=sha256,
            expected_size=size,
            fmt=fmt,
            dest_dir=staging,
        )
        # 先判定配额再移入：超配额直接 507，绝不留下「返回 cached 但文件已被删」的坏 URL。
        font_cache.admit(downloaded, sha256, fmt, font_downloader.cache_limit_bytes())
    finally:
        shutil.rmtree(staging, ignore_errors=True)
    return {
        "family_id": family_id,
        "face_key": face_key,
        "sha256": sha256,
        "size": size,
        "format": fmt,
        "url": f"/api/fonts/cache/{sha256}.{fmt}",
        "cached": True,
        "preview_kind": preview_kind,
        "source": str(face.get("source") or ""),
    }


def install_family(family_id: str, face_keys: Sequence[str], *, system: bool = False) -> Dict[str, Any]:
    """安装家族（可只装选中字面）；返回本次落盘条目。"""
    family = get_family_detail(family_id)
    if family is None:
        raise CleanroomException(404, "FONT_FAMILY_NOT_FOUND", "字体家族不存在")
    _require_previewable(family)
    faces = list(family.get("faces") or [])
    if face_keys:
        wanted = set(face_keys)
        faces = [face for face in faces if str(face.get("face_key") or "") in wanted]
        if len(faces) != len(wanted):
            raise CleanroomException(400, "FONT_FACE_NOT_FOUND", "字面不存在")
    result = font_install.install_faces(
        family,
        faces,
        system=bool(system),
        bases=download_bases(str(family.get("source") or ""), family),
        license_bases=license_bases(str(family.get("source") or ""), family),
    )
    result["family_id"] = family_id
    result["installed_total"] = sum(
        1 for item in _merge_families() if item.get("installed") is True
    )
    return result
