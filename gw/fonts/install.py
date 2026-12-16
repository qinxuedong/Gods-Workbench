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

"""QIN-708：托管字体安装、账本、许可证与系统字体开关。

落盘边界（AC4）：只写 ``<data>/fonts/installed``、``<data>/fonts/licenses`` 与
``asset_fonts_installed`` / ``asset_fonts_os_ledger`` 两个 ``JsonState`` 命名空间；
不写用户素材目录，不新增 ``asset_registry`` 资产。
"""

from __future__ import annotations

import threading
from pathlib import Path
from typing import Any, Dict, Iterable, List, Optional, Tuple

from gw.asset_registry import repository as repo
from gw.core import storage
from gw.core.errors import CleanroomException
from gw.fonts import cache as font_cache
from gw.fonts import downloader as font_downloader
from gw.fonts import os_fonts

INSTALLED_NAMESPACE = "asset_fonts_installed"
OS_LEDGER_NAMESPACE = "asset_fonts_os_ledger"

_LOCK = threading.Lock()
_reconcile_state: Dict[str, bool] = {}


def reset_reconcile_state() -> None:
    with _LOCK:
        _reconcile_state.clear()


def _installed_state() -> storage.JsonState:
    return storage.JsonState(
        INSTALLED_NAMESPACE, lambda: {"revision": 1, "entries": []}
    )


def _os_state() -> storage.JsonState:
    return storage.JsonState(OS_LEDGER_NAMESPACE, lambda: {"revision": 1, "entries": []})


def _ledger() -> Dict[str, Any]:
    payload = _installed_state().read()
    if not isinstance(payload, dict) or not isinstance(payload.get("entries"), list):
        return {"revision": 1, "entries": []}
    return payload


def _os_ledger() -> Dict[str, Any]:
    payload = _os_state().read()
    if not isinstance(payload, dict) or not isinstance(payload.get("entries"), list):
        return {"revision": 1, "entries": []}
    return payload


def entry_id_for(sha256: str) -> str:
    return f"sha256:{str(sha256 or '').lower()}"


def managed_path(sha256: str, fmt: str) -> Path:
    return font_cache.installed_dir() / font_cache.file_name(sha256, fmt)


def _license_path(sha256: str) -> Path:
    return font_cache.licenses_dir() / f"{str(sha256 or '').lower()}.txt"


def reconcile(*, force: bool = False) -> Dict[str, Any]:
    """进程内只执行一次的崩溃恢复对账；返回概要。"""
    root = str(font_cache.fonts_root())
    with _LOCK:
        if not force and _reconcile_state.get(root):
            return {"cleaned_parts": 0, "skipped": True}
    cleaned = font_cache.cleanup_partials()
    ledger = _ledger()
    missing: List[str] = []
    for entry in ledger["entries"]:
        path = managed_path(str(entry.get("sha256") or ""), str(entry.get("format") or ""))
        try:
            ok = path.is_file() and path.stat().st_size == int(entry.get("size") or 0)
        except OSError:
            ok = False
        if not ok:
            missing.append(str(entry.get("entry_id") or ""))
    os_ledger = _os_ledger()
    installed_ids = {str(entry.get("entry_id") or "") for entry in ledger["entries"]}
    orphaned: List[str] = []
    partial: List[str] = []
    for entry in os_ledger["entries"]:
        entry_id = str(entry.get("entry_id") or "")
        if entry_id not in installed_ids:
            # 「OS 账本有、托管账本无」＝上次安装未提交的孤儿，必须先清掉不可见副作用。
            orphaned.append(entry_id)
            try:
                os_fonts.remove_file(
                    os_file_name=str(entry.get("os_file_name") or ""),
                    registry_value_name=str(entry.get("registry_value_name") or ""),
                )
            except CleanroomException:
                pass
            continue
        state = os_fonts.inspect(
            os_file_name=str(entry.get("os_file_name") or ""),
            registry_value_name=str(entry.get("registry_value_name") or ""),
        )
        if state != "ok":
            partial.append(entry_id)
    if orphaned:
        drop = set(orphaned)

        def drop_mutator(state: Dict[str, Any]) -> Dict[str, Any]:
            state["entries"] = [
                item
                for item in state.get("entries", [])
                if str(item.get("entry_id") or "") not in drop
            ]
            state["revision"] = int(state.get("revision") or 1) + 1
            return state

        _os_state().mutate(drop_mutator)
    with _LOCK:
        _reconcile_state[root] = True
    return {
        "cleaned_parts": cleaned,
        "missing_entries": missing,
        "partial_system_entries": partial,
        "orphaned_system_entries": orphaned,
        "skipped": False,
    }


def list_installed() -> Dict[str, Any]:
    reconcile()
    ledger = _ledger()
    os_entries = {
        str(item.get("entry_id") or ""): item for item in _os_ledger()["entries"]
    }
    entries: List[Dict[str, Any]] = []
    for entry in ledger["entries"]:
        sha256 = str(entry.get("sha256") or "")
        path = managed_path(sha256, str(entry.get("format") or ""))
        try:
            exists = path.is_file() and path.stat().st_size == int(entry.get("size") or 0)
        except OSError:
            exists = False
        os_entry = os_entries.get(str(entry.get("entry_id") or ""), {})
        system_state = os_fonts.inspect(
            os_file_name=str(os_entry.get("os_file_name") or ""),
            registry_value_name=str(os_entry.get("registry_value_name") or ""),
        ) if os_entry else "off"
        entries.append(
            {
                **entry,
                "status": "ok" if exists else "missing",
                "system_state": system_state,
            }
        )
    return {
        "data_status": "ok",
        "total": len(entries),
        "face_total": len(entries),
        "entries": entries,
    }


def installed_families() -> List[Dict[str, Any]]:
    """把账本条目按家族聚合为统一 family 结构（供 /library 与 /catalog 合并）。"""
    reconcile()
    ledger = _ledger()
    os_entries = {
        str(item.get("entry_id") or ""): item for item in _os_ledger()["entries"]
    }
    grouped: Dict[str, Dict[str, Any]] = {}
    for entry in ledger["entries"]:
        sha256 = str(entry.get("sha256") or "")
        fmt = str(entry.get("format") or "")
        path = managed_path(sha256, fmt)
        try:
            if not path.is_file():
                continue
        except OSError:
            continue
        family_id = str(entry.get("family_id") or "")
        if not family_id:
            continue
        family = grouped.get(family_id)
        if family is None:
            family = {
                "family_id": family_id,
                "family_name": str(entry.get("family_name") or ""),
                "category": str(entry.get("category") or "sans-serif"),
                "source": str(entry.get("source") or "local"),
                "origin": "installed",
                "installed": True,
                "system": False,
                "preview": {"available": False, "cached": True},
                "faces": [],
                "variable_axes": [],
                "scripts": [],
                "languages": [],
                "language_labels": {},
                "designer": entry.get("designer"),
                "manufacturer": None,
                "license": entry.get("license"),
                "license_url": None,
                "copyright": None,
                "entry_ids": [],
                "sample_script": "",
            }
            grouped[family_id] = family
        os_entry = os_entries.get(str(entry.get("entry_id") or ""), {})
        os_state = os_fonts.inspect(
            os_file_name=str(os_entry.get("os_file_name") or ""),
            registry_value_name=str(os_entry.get("registry_value_name") or ""),
        ) if os_entry else "off"
        system_on = os_state == "ok"
        family["system"] = bool(family["system"] or system_on)
        family["entry_ids"].append(str(entry.get("entry_id") or ""))
        family["faces"].append(
            {
                "face_key": f"installed:{entry_id_for(sha256)}#0",
                "origin": "installed",
                "entry_id": entry_id_for(sha256),
                "sha256": sha256,
                "face_index": 0,
                "subfamily": entry.get("subfamily") or "Regular",
                "weight_class": int(entry.get("weight") or 400),
                "width_class": 5,
                "style": "italic" if entry.get("italic") else "normal",
                "italic": bool(entry.get("italic")),
                "postscript_name": entry.get("postscript_name"),
                "format": fmt,
                "variable": False,
                "parsed": True,
                "parse_error": None,
                "url": f"/api/fonts/installed/{entry_id_for(sha256)}/file",
                "size": int(entry.get("size") or 0),
                "cached": True,
                "installed": True,
                "system": system_on,
                "system_state": os_state,
            }
        )
    families = list(grouped.values())
    for family in families:
        family["faces"].sort(key=lambda face: (face.get("weight_class") or 0, face.get("face_key") or ""))
    families.sort(key=lambda item: item["family_name"].casefold())
    return families


def _resolve_local_source(face: Dict[str, Any]) -> Optional[Path]:
    asset_id = str(face.get("asset_id") or "")
    if not asset_id:
        return None
    resolved = repo.media_files([asset_id])
    path = resolved.get(asset_id)
    return Path(path) if path else None


def _ensure_license(family: Dict[str, Any], bases: Dict[str, str]) -> Tuple[str, Optional[Path]]:
    """下载并校验许可证原文；声明存在但获取失败时直接拒绝安装，绝不静默放行。"""
    license_file = family.get("license_file")
    if not isinstance(license_file, dict):
        return "", None
    sha256 = str(license_file.get("sha256") or "")
    path_in_repo = str(license_file.get("path") or "")
    if not sha256 or not path_in_repo:
        return "", None
    target = _license_path(sha256)
    if target.is_file():
        return sha256, None
    try:
        downloaded = font_downloader.download_verified(
            path_in_repo=path_in_repo,
            bases=bases,
            expected_sha256=sha256,
            expected_size=int(license_file.get("size") or 0),
            fmt="txt",
            dest_dir=font_cache.licenses_dir(),
        )
    except CleanroomException as exc:
        raise CleanroomException(
            503, "FONT_LICENSE_UNAVAILABLE", "字体许可证获取失败，已拒绝安装"
        ) from exc
    return sha256, downloaded


def _rollback(files: Iterable[Path], os_entry_ids: Iterable[str], license_path: Optional[Path]) -> None:
    """撤销本轮已写入的系统副本、OS 账本条目与新建托管文件（尽力而为，不掩盖原始异常）。"""
    for entry_id in reversed(list(os_entry_ids)):
        existing = next(
            (
                item
                for item in _os_ledger()["entries"]
                if str(item.get("entry_id") or "") == entry_id
            ),
            None,
        )
        if existing:
            try:
                os_fonts.remove_file(
                    os_file_name=str(existing.get("os_file_name") or ""),
                    registry_value_name=str(existing.get("registry_value_name") or ""),
                )
            except CleanroomException:
                pass
        try:
            _remove_os_entry(entry_id)
        except Exception:  # noqa: BLE001 - 回滚阶段不得再抛
            pass
    for path in files:
        try:
            if path.is_file():
                path.unlink()
        except OSError:
            continue
    if license_path is not None:
        try:
            if license_path.is_file():
                license_path.unlink()
        except OSError:
            pass


def install_faces(
    family: Dict[str, Any],
    faces: Iterable[Dict[str, Any]],
    *,
    system: bool,
    bases: Dict[str, str],
    license_bases: Optional[Dict[str, str]] = None,
) -> Dict[str, Any]:
    """全或无安装：逐面下载/复制 + 校验后落盘，任一失败回滚本轮副作用。"""
    selected = [face for face in faces if isinstance(face, dict)]
    if not selected:
        raise CleanroomException(400, "FONT_FACE_NOT_FOUND", "未选择任何字面")
    created: List[Dict[str, Any]] = []
    created_files: List[Path] = []
    os_entry_ids: List[str] = []
    license_sha = ""
    license_path: Optional[Path] = None
    try:
        if family.get("origin") == "catalog":
            license_sha, license_path = _ensure_license(family, license_bases or bases)
        for face in selected:
            sha256 = str(face.get("sha256") or "")
            fmt = str(face.get("format") or "")
            if not sha256:
                raise CleanroomException(400, "FONT_FACE_NOT_FOUND", "字面缺少摘要")
            target = managed_path(sha256, fmt)
            if not target.is_file():
                origin = str(face.get("origin") or "")
                if origin == "local":
                    source = _resolve_local_source(face)
                    if source is None or not source.is_file():
                        raise CleanroomException(400, "FONT_FACE_NOT_FOUND", "本地字面文件不可读")
                    os_fonts.copy_into_managed(
                        source, font_cache.installed_dir(), sha256=sha256, fmt=fmt
                    )
                else:
                    font_downloader.download_verified(
                        path_in_repo=str(face.get("source_path") or ""),
                        bases=bases,
                        expected_sha256=sha256,
                        expected_size=int(face.get("size") or 0),
                        fmt=fmt,
                        dest_dir=font_cache.installed_dir(),
                    )
                created_files.append(target)
            entry_id = entry_id_for(sha256)
            os_entry: Dict[str, Any] = {}
            os_new = False
            if system:
                # 仅本轮新写入的 OS 副本才纳入回滚：既有系统副本不得被失败回滚误删。
                os_new = not any(
                    str(item.get("entry_id") or "") == entry_id
                    for item in _os_ledger()["entries"]
                )
                os_entry = os_fonts.install_file(target, sha256=sha256, fmt=fmt)
            entry = {
                "entry_id": entry_id,
                "family_id": str(family.get("family_id") or ""),
                "family_name": str(family.get("family_name") or ""),
                "category": str(family.get("category") or "sans-serif"),
                "source": str(family.get("source") or ""),
                "designer": family.get("designer"),
                "license": family.get("license"),
                "file_name": target.name,
                "sha256": sha256,
                "size": int(face.get("size") or (target.stat().st_size if target.is_file() else 0)),
                "format": fmt,
                "subfamily": face.get("subfamily"),
                "weight": face.get("weight_class"),
                "italic": bool(face.get("italic")),
                "postscript_name": face.get("postscript_name"),
                "system": bool(system),
                "installed_at": storage.now_iso(),
                "license_sha256": license_sha,
            }
            created.append(entry)
            if os_entry:
                _upsert_os_entry(entry_id, entry, os_entry)
                if os_new:
                    os_entry_ids.append(entry_id)

        def mutator(state: Dict[str, Any]) -> Dict[str, Any]:
            entries = state.setdefault("entries", [])
            by_id = {str(item.get("entry_id") or ""): item for item in entries if isinstance(item, dict)}
            for entry in created:
                by_id[entry["entry_id"]] = entry
            state["entries"] = list(by_id.values())
            state["revision"] = int(state.get("revision") or 1) + 1
            return state

        _installed_state().mutate(mutator)
    except BaseException:
        _rollback(created_files, os_entry_ids, license_path)
        raise
    return {"data_status": "ok", "entries": created, "total": len(created)}


def _upsert_os_entry(entry_id: str, entry: Dict[str, Any], os_entry: Dict[str, Any]) -> None:
    def mutator(state: Dict[str, Any]) -> Dict[str, Any]:
        entries = [
            item
            for item in state.get("entries", [])
            if str(item.get("entry_id") or "") != entry_id
        ]
        entries.append(
            {
                "entry_id": entry_id,
                "os_file_name": os_entry.get("os_file_name") or "",
                "registry_value_name": os_entry.get("registry_value_name") or "",
                "sha256": entry.get("sha256") or "",
                "family_name": entry.get("family_name") or "",
                "postscript_name": entry.get("postscript_name"),
                "added_at": storage.now_iso(),
            }
        )
        state["entries"] = entries
        state["revision"] = int(state.get("revision") or 1) + 1
        return state

    _os_state().mutate(mutator)


def _remove_os_entry(entry_id: str) -> None:
    def mutator(state: Dict[str, Any]) -> Dict[str, Any]:
        state["entries"] = [
            item
            for item in state.get("entries", [])
            if str(item.get("entry_id") or "") != entry_id
        ]
        state["revision"] = int(state.get("revision") or 1) + 1
        return state

    _os_state().mutate(mutator)


def _find_entry(entry_id: str) -> Optional[Dict[str, Any]]:
    for entry in _ledger()["entries"]:
        if str(entry.get("entry_id") or "") == entry_id:
            return entry
    return None


def set_system(entry_id: str, system: bool) -> Dict[str, Any]:
    entry = _find_entry(entry_id)
    if entry is None:
        raise CleanroomException(404, "FONT_ENTRY_NOT_FOUND", "字体安装记录不存在")
    sha256 = str(entry.get("sha256") or "")
    fmt = str(entry.get("format") or "")
    target = managed_path(sha256, fmt)
    if not target.is_file():
        raise CleanroomException(404, "FONT_ENTRY_NOT_FOUND", "托管字体文件缺失")
    os_entries = {
        str(item.get("entry_id") or ""): item for item in _os_ledger()["entries"]
    }
    if system:
        os_info = os_fonts.install_file(target, sha256=sha256, fmt=fmt)
        _upsert_os_entry(entry_id, entry, os_info)
    else:
        existing = os_entries.get(entry_id) or {}
        if existing:
            os_fonts.remove_file(
                os_file_name=str(existing.get("os_file_name") or ""),
                registry_value_name=str(existing.get("registry_value_name") or ""),
            )
            _remove_os_entry(entry_id)

    def mutator(state: Dict[str, Any]) -> Dict[str, Any]:
        for item in state.get("entries", []):
            if str(item.get("entry_id") or "") == entry_id:
                item["system"] = bool(system)
        state["revision"] = int(state.get("revision") or 1) + 1
        return state

    _installed_state().mutate(mutator)
    return {"data_status": "ok", "entry_id": entry_id, "system": bool(system)}


def uninstall(entry_id: str) -> Dict[str, Any]:
    entry = _find_entry(entry_id)
    if entry is None:
        raise CleanroomException(404, "FONT_ENTRY_NOT_FOUND", "字体安装记录不存在")
    os_entries = {
        str(item.get("entry_id") or ""): item for item in _os_ledger()["entries"]
    }
    existing = os_entries.get(entry_id)
    if existing:
        os_fonts.remove_file(
            os_file_name=str(existing.get("os_file_name") or ""),
            registry_value_name=str(existing.get("registry_value_name") or ""),
        )
        _remove_os_entry(entry_id)
    sha256 = str(entry.get("sha256") or "")
    path = managed_path(sha256, str(entry.get("format") or ""))
    try:
        if path.is_file():
            path.unlink()
    except OSError as exc:
        raise CleanroomException(503, "FONT_UNINSTALL_FAILED", "删除托管字体失败") from exc

    def mutator(state: Dict[str, Any]) -> Dict[str, Any]:
        state["entries"] = [
            item
            for item in state.get("entries", [])
            if str(item.get("entry_id") or "") != entry_id
        ]
        state["revision"] = int(state.get("revision") or 1) + 1
        return state

    _installed_state().mutate(mutator)
    return {"data_status": "ok", "entry_id": entry_id, "removed": True}


def file_for_entry(entry_id: str) -> Path:
    entry = _find_entry(entry_id)
    if entry is None:
        raise CleanroomException(404, "FONT_ENTRY_NOT_FOUND", "字体安装记录不存在")
    path = managed_path(str(entry.get("sha256") or ""), str(entry.get("format") or ""))
    if not path.is_file():
        raise CleanroomException(404, "FONT_ENTRY_NOT_FOUND", "托管字体文件缺失")
    return path
