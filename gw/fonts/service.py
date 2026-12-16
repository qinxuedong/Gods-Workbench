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

"""QIN-707：本地字体家族目录聚合（只读、进程内缓存、同 key 并发单飞）。

数据来源：``gw.asset_registry.repository`` 的 ``category=font`` 资产分页列表 +
``media_files`` 解析出的允许根内真实文件路径。不新增落盘状态、不改索引结构。
"""

from __future__ import annotations

import hashlib
import threading
from collections import OrderedDict
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

from gw.asset_registry import repository as repo
from gw.fonts import sfnt

#: 分类枚举（顺序即筛选栏展示顺序）
CATEGORY_ORDER: Tuple[str, ...] = ("sans-serif", "serif", "display", "handwriting", "monospace")

#: 来源枚举（local 优先，其次 Google Fonts、Noto、国内开源中文字体）
SOURCE_ORDER: Tuple[str, ...] = ("local", "google-fonts", "noto", "cn-fonts")

#: 语言代码 → 中英文展示名（确定性内置映射，不编造；未收录 code 原样显示）
LANGUAGE_LABELS: Dict[str, Dict[str, str]] = {
    "en": {"zh": "英文", "en": "English"},
    "zh": {"zh": "中文（未细分）", "en": "Chinese (undetermined)"},
    "zh_Hans": {"zh": "简体中文", "en": "Simplified Chinese"},
    "zh_Hant": {"zh": "繁体中文", "en": "Traditional Chinese"},
    "ja": {"zh": "日文", "en": "Japanese"},
    "ko": {"zh": "韩文", "en": "Korean"},
    "ru": {"zh": "俄文", "en": "Russian"},
    "el": {"zh": "希腊文", "en": "Greek"},
    "ar": {"zh": "阿拉伯文", "en": "Arabic"},
    "he": {"zh": "希伯来文", "en": "Hebrew"},
    "hi": {"zh": "印地文", "en": "Hindi"},
    "th": {"zh": "泰文", "en": "Thai"},
}

CACHE_LIMIT = 512
PAGE_SIZE = 1500
INFLIGHT_WAIT_SECONDS = 30.0

_cache_lock = threading.Lock()
_cache: OrderedDict[Tuple[str, int, int], List[Dict[str, Any]]] = OrderedDict()
_inflight: Dict[Tuple[str, int, int], threading.Event] = {}


def reset_cache() -> None:
    """测试辅助：清空进程内解析缓存与在途登记。"""
    with _cache_lock:
        _cache.clear()
        _inflight.clear()


def _language_label(code: str) -> Dict[str, str]:
    return dict(LANGUAGE_LABELS.get(code, {"zh": code, "en": code}))


def unified_local_face(face: Dict[str, Any]) -> Dict[str, Any]:
    """把本地解析结果转换为三源统一 face 模型（QIN-708 §2.2.1）。"""
    asset_id = str(face.get("asset_id") or "")
    face_index = int(face.get("face_index") or 0)
    return {
        "face_key": f"local:{asset_id}#{face_index}",
        "origin": "local",
        "asset_id": asset_id,
        "face_index": face_index,
        "subfamily": face.get("subfamily"),
        "weight_class": face.get("weight_class"),
        "width_class": face.get("width_class"),
        "style": "italic" if face.get("italic") else "normal",
        "italic": bool(face.get("italic")),
        "postscript_name": face.get("postscript_name"),
        "format": face.get("format") or "",
        "variable": bool(face.get("variable")),
        "parsed": bool(face.get("parsed")),
        "parse_error": face.get("parse_error"),
        "url": f"/api/asset-registry/assets/{asset_id}/media",
        "size": 0,
        "sha256": None,
        "entry_id": None,
        "cached": True,
        "installed": True,
        "system": False,
    }


def _family_identity(name: str) -> Tuple[str, str]:
    collapsed = " ".join(str(name or "").split())
    # 仅作稳定内容标识（非安全用途），按设计表口径取 sha1 前 16 位。
    digest = hashlib.sha1(
        collapsed.casefold().encode("utf-8"), usedforsecurity=False
    ).hexdigest()[:16]
    return digest, collapsed


def _parse_with_cache(asset_id: str, path: Path) -> List[Dict[str, Any]]:
    """带进程内 LRU 与同 key 单飞的解析入口。"""
    try:
        stat = path.stat()
    except OSError:
        return [sfnt.fallback_face(asset_id, 0, path.stem, "", sfnt.ERROR_FILE_UNREADABLE)]
    key = (asset_id, int(stat.st_size), int(stat.st_mtime_ns))
    while True:
        with _cache_lock:
            hit = _cache.get(key)
            if hit is not None:
                _cache.move_to_end(key)
                return hit
            event = _inflight.get(key)
            if event is None:
                event = threading.Event()
                _inflight[key] = event
                owner = True
            else:
                owner = False
        if owner:
            try:
                faces = sfnt.parse_font_file(path, asset_id)
            except sfnt.FontParseError as exc:
                faces = [sfnt.fallback_face(asset_id, 0, path.stem, sfnt.detect_format(path), exc.code)]
            except Exception:  # noqa: BLE001 - 任何解析异常统一降级，不透传 500
                faces = [sfnt.fallback_face(asset_id, 0, path.stem, sfnt.detect_format(path), sfnt.ERROR_INVALID_SFNT)]
            with _cache_lock:
                _cache[key] = faces
                while len(_cache) > CACHE_LIMIT:
                    _cache.popitem(last=False)
                _inflight.pop(key, None)
                event.set()
            return faces
        event.wait(INFLIGHT_WAIT_SECONDS)


def _collect_font_assets() -> List[Dict[str, Any]]:
    """按既有可见性口径分页收齐全部 ``category=font`` 未删除资产。"""
    items: List[Dict[str, Any]] = []
    offset = 0
    while True:
        result = repo.list_assets(PAGE_SIZE, offset, None, None, None, category="font")
        page = result.get("assets") or []
        items.extend(page)
        if not result.get("has_more") or not page:
            break
        next_offset = result.get("next_offset")
        if next_offset is not None:
            offset = int(next_offset)
        else:
            offset += len(page)
        if offset <= 0:
            break
    return items


def _asset_id_of(asset: Dict[str, Any]) -> str:
    return str(asset.get("id") or asset.get("asset_id") or "").strip()


def _asset_display_name(asset: Dict[str, Any]) -> str:
    name = str(asset.get("name") or "").strip()
    if name:
        return Path(name).stem or name
    display = str(asset.get("display_path") or asset.get("canonical_relpath") or "").strip()
    return Path(display).stem if display else ""


def _installed_families() -> List[Dict[str, Any]]:
    """已安装托管家族（账本为空时无额外条目）。"""
    from gw.fonts import install as font_install

    return font_install.installed_families()


def build_library() -> Dict[str, Any]:
    """构建完整字库目录响应（families + facets）。"""
    assets = _collect_font_assets()
    asset_ids = [_asset_id_of(asset) for asset in assets]
    asset_ids = [asset_id for asset_id in asset_ids if asset_id]
    resolved_files = repo.media_files(asset_ids)

    families: Dict[str, Dict[str, Any]] = {}
    for asset in assets:
        asset_id = _asset_id_of(asset)
        if not asset_id:
            continue
        path = resolved_files.get(asset_id)
        display_name = _asset_display_name(asset)
        if path is None:
            faces = [sfnt.fallback_face(asset_id, 0, display_name, "", sfnt.ERROR_FILE_UNREADABLE)]
        else:
            faces = _parse_with_cache(asset_id, Path(path))
        for face in faces:
            family_name = face.get("family_name") or display_name or asset_id
            family_id, normalized_name = _family_identity(family_name)
            entry = families.get(family_id)
            if entry is None:
                entry = {
                    "family_id": family_id,
                    "family_name": normalized_name,
                    "faces": [],
                    "axes": {},
                    "scripts": [],
                    "languages": [],
                    "designer": None,
                    "manufacturer": None,
                    "license": None,
                    "license_url": None,
                    "copyright": None,
                }
                families[family_id] = entry
            entry["faces"].append(face)
            for axis in face.get("variable_axes") or []:
                tag = str(axis.get("tag") or "")
                if tag and tag not in entry["axes"]:
                    entry["axes"][tag] = dict(axis)
            for script in face.get("scripts") or []:
                if script not in entry["scripts"]:
                    entry["scripts"].append(script)
            for language in face.get("languages") or []:
                if language not in entry["languages"]:
                    entry["languages"].append(language)
            for field in ("designer", "manufacturer", "license", "license_url", "copyright"):
                if entry[field] is None and face.get(field):
                    entry[field] = face.get(field)

    result_families: List[Dict[str, Any]] = []
    for entry in families.values():
        faces = sorted(
            entry["faces"],
            key=lambda face: (
                face.get("weight_class") if isinstance(face.get("weight_class"), int) else 0,
                str(face.get("subfamily") or "").casefold(),
                str(face.get("asset_id") or ""),
                int(face.get("face_index") or 0),
            ),
        )
        category = next(
            (
                face.get("category")
                for face in faces
                if face.get("parsed") and face.get("category") in CATEGORY_ORDER
            ),
            "sans-serif",
        )
        languages = entry["languages"]
        result_families.append({
            "family_id": entry["family_id"],
            "family_name": entry["family_name"],
            "category": category,
            "source": "local",
            "origin": "local",
            "installed": True,
            "system": False,
            "preview": {"available": True, "cached": True},
            "faces": [unified_local_face(face) for face in faces],
            "variable_axes": list(entry["axes"].values()),
            "scripts": list(entry["scripts"]),
            "languages": list(languages),
            "language_labels": {code: _language_label(code) for code in languages},
            "designer": entry["designer"],
            "manufacturer": entry["manufacturer"],
            "license": entry["license"],
            "license_url": entry["license_url"],
            "copyright": entry["copyright"],
            "entry_ids": [],
            "sample_script": "",
        })

    result_families.sort(key=lambda family: family["family_name"].casefold())
    known = {family["family_id"] for family in result_families}
    for family in _installed_families():
        if family["family_id"] in known:
            continue
        known.add(family["family_id"])
        result_families.append(family)
    result_families.sort(key=lambda family: family["family_name"].casefold())

    category_counts = {category: 0 for category in CATEGORY_ORDER}
    script_counts: Dict[str, int] = {}
    language_counts: Dict[str, int] = {}
    source_counts: Dict[str, int] = {source: 0 for source in SOURCE_ORDER}
    for family in result_families:
        category = family["category"]
        category_counts[category] = category_counts.get(category, 0) + 1
        for script in family["scripts"]:
            script_counts[script] = script_counts.get(script, 0) + 1
        for language in family["languages"]:
            language_counts[language] = language_counts.get(language, 0) + 1
        source = str(family.get("source") or "local")
        source_counts[source] = source_counts.get(source, 0) + 1

    facets = {
        "categories": [
            {"id": category, "count": category_counts.get(category, 0)}
            for category in CATEGORY_ORDER
        ],
        "scripts": [
            {"id": script, "count": count}
            for script, count in sorted(script_counts.items(), key=lambda item: (-item[1], item[0]))
        ],
        "languages": [
            {
                "id": language,
                "count": count,
                "label_zh": _language_label(language)["zh"],
                "label_en": _language_label(language)["en"],
            }
            for language, count in sorted(language_counts.items(), key=lambda item: (-item[1], item[0]))
        ],
        "sources": [
            {"id": source, "count": source_counts.get(source, 0)} for source in SOURCE_ORDER
        ],
    }
    return {
        "data_status": "ok",
        "total": len(result_families),
        "face_total": sum(len(family["faces"]) for family in result_families),
        "families": result_families,
        "facets": facets,
    }


def get_family(family_id: str) -> Optional[Dict[str, Any]]:
    """按稳定 family_id 取单个家族；不存在返回 None。"""
    for family in build_library()["families"]:
        if family["family_id"] == family_id:
            return family
    return None
