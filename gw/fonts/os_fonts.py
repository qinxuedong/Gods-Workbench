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

"""QIN-708：系统字体目录安装适配（冲突不覆盖、仅删自家条目、可对账）。

测试通过 ``GW_OS_FONT_DIR`` 注入 ``tmp_path``，此时不写宿主注册表，
只以账本 + 目录文件判定 ``system_state``；生产环境在 Windows 写 HKCU 注册项。
"""

from __future__ import annotations

import os
import shutil
import sys
import threading
from pathlib import Path
from typing import Any, Dict, List, Set, Tuple

from gw.core.errors import CleanroomException

_ENV_OVERRIDE = "GW_OS_FONT_DIR"

#: 冲突扫描识别这些字体后缀，目录内其余文件直接跳过；不设数量上限，杜绝绕过。
_FONT_SUFFIXES = (".ttf", ".otf", ".ttc", ".otc", ".woff", ".woff2")

#: 本产品自建副本统一加 ``gw-`` 前缀，扫描时据此区分「本账本副本」与用户字体。
_OWN_PREFIX = "gw-"

#: 按 (mtime, size) 缓存解析结果，避免多字面安装重复解析同一目录。
_IDENTITY_LOCK = threading.Lock()
_IDENTITY_CACHE: Dict[str, Tuple[int, int, Tuple[Set[str], Set[str]]]] = {}


def os_font_dir() -> Path:
    """返回用户级系统字体目录（测试可完全注入）。"""
    override = os.environ.get(_ENV_OVERRIDE, "").strip()
    if override:
        path = Path(override)
        path.mkdir(parents=True, exist_ok=True)
        return path
    if sys.platform.startswith("win"):
        base = os.environ.get("LOCALAPPDATA") or str(Path.home() / "AppData" / "Local")
        path = Path(base) / "Microsoft" / "Windows" / "Fonts"
    elif sys.platform == "darwin":
        path = Path.home() / "Library" / "Fonts"
    else:
        path = Path.home() / ".local" / "share" / "fonts"
    path.mkdir(parents=True, exist_ok=True)
    return path


def uses_registry() -> bool:
    return not os.environ.get(_ENV_OVERRIDE, "").strip()


def os_file_name(sha256: str, fmt: str) -> str:
    suffix = "".join(ch for ch in str(fmt or "").lower() if ch.isalnum())
    return f"gw-{sha256[:16]}.{suffix}" if suffix else f"gw-{sha256[:16]}"


def _font_names(path: Path) -> Tuple[Set[str], Set[str]]:
    """解析字体文件内的家族名与 PostScript 名（小写）；不可解析时返回空集。"""
    from gw.fonts import sfnt

    try:
        stat = path.stat()
    except OSError:
        return set(), set()
    key = str(path)
    signature = (int(stat.st_mtime_ns), int(stat.st_size))
    with _IDENTITY_LOCK:
        hit = _IDENTITY_CACHE.get(key)
    if hit is not None and hit[0] == signature[0] and hit[1] == signature[1]:
        families, postscripts = hit[2]
        return set(families), set(postscripts)
    try:
        faces = sfnt.parse_font_file(path, "os-font-conflict-scan")
    except Exception:  # noqa: BLE001 - 非 sfnt / 损坏文件不参与冲突判定
        return set(), set()
    families = {
        str(face.get("family_name") or "").strip().casefold()
        for face in faces
        if str(face.get("family_name") or "").strip()
    }
    postscripts = {
        str(face.get("postscript_name") or "").strip().casefold()
        for face in faces
        if str(face.get("postscript_name") or "").strip()
    }
    with _IDENTITY_LOCK:
        _IDENTITY_CACHE[key] = (signature[0], signature[1], (families, postscripts))
    return families, postscripts


def _scan_dir_conflict(target: Path, families: Set[str], postscripts: Set[str]) -> None:
    """扫描系统字体目录中「非本账本」字体，家族名或 PostScript 名命中即拒绝覆盖。"""
    if not families and not postscripts:
        return
    try:
        candidates = list(os_font_dir().iterdir())
    except OSError:
        return
    for path in candidates:
        if path == target or not path.is_file():
            continue
        if path.name.startswith(_OWN_PREFIX) or path.suffix.lower() not in _FONT_SUFFIXES:
            continue
        other_families, other_postscripts = _font_names(path)
        if (postscripts & other_postscripts) or (families & other_families):
            raise CleanroomException(409, "OS_FONT_CONFLICT", "系统字体目录已存在同名字体")


def _registry_conflict(families: Set[str], postscripts: Set[str]) -> bool:  # pragma: no cover - 仅 Windows
    winreg, root, subkey = _registry_key()
    try:
        with winreg.OpenKey(root, subkey) as key:
            _name, value_count, _modified = winreg.QueryInfoKey(key)
            names: List[str] = []
            for index in range(value_count):
                try:
                    names.append(str(winreg.EnumValue(key, index)[0]))
                except OSError:
                    continue
    except FileNotFoundError:
        return False
    for value_name in names:
        stem = value_name.split(" (", 1)[0].strip().casefold()
        if not stem or stem.startswith(_OWN_PREFIX):
            continue
        if stem in postscripts or stem in families:
            return True
    return False


def install_file(source: Path, *, sha256: str, fmt: str) -> Dict[str, Any]:
    """把已校验副本写入系统字体目录；同名或同名字体（非本账本）一律冲突拒绝。"""
    target = os_font_dir() / os_file_name(sha256, fmt)
    part = target.with_name(target.name + ".part")
    try:
        data = source.read_bytes()
    except OSError as exc:
        raise CleanroomException(503, "OS_FONT_WRITE_FAILED", "读取字库副本失败") from exc
    if target.exists():
        try:
            same = target.read_bytes() == data
        except OSError:
            same = False
        if not same:
            raise CleanroomException(409, "OS_FONT_CONFLICT", "系统字体目录存在同名文件")
    families, postscripts = _font_names(source)
    _scan_dir_conflict(target, families, postscripts)
    if uses_registry() and sys.platform.startswith("win") and _registry_conflict(families, postscripts):
        raise CleanroomException(409, "OS_FONT_CONFLICT", "系统字体注册表已存在同名字体")
    try:
        part.write_bytes(data)
        os.replace(part, target)
    except OSError as exc:
        _safe_unlink(part)
        raise CleanroomException(503, "OS_FONT_WRITE_FAILED", "写入系统字体目录失败") from exc
    registry_name = ""
    if uses_registry() and sys.platform.startswith("win"):
        registry_name = f"{Path(target.name).stem} (TrueType)"
        try:
            _write_registry(registry_name, target)
        except OSError as exc:
            _safe_unlink(target)
            raise CleanroomException(503, "OS_FONT_WRITE_FAILED", "写入系统字体注册表失败") from exc
    return {"os_file_name": target.name, "registry_value_name": registry_name}


def remove_file(*, os_file_name: str, registry_value_name: str = "") -> None:
    if not os_file_name:
        return
    target = os_font_dir() / Path(os_file_name).name
    if registry_value_name and uses_registry() and sys.platform.startswith("win"):
        try:
            _delete_registry(registry_value_name)
        except OSError as exc:
            raise CleanroomException(503, "OS_FONT_REMOVE_FAILED", "删除系统字体注册项失败") from exc
    try:
        if target.exists():
            target.unlink()
    except OSError as exc:
        raise CleanroomException(503, "OS_FONT_REMOVE_FAILED", "删除系统字体副本失败") from exc


def inspect(*, os_file_name: str, registry_value_name: str = "") -> str:
    """返回 ``ok`` / ``partial`` / ``missing``；用于崩溃恢复对账。"""
    if not os_file_name:
        return "missing"
    target = os_font_dir() / Path(os_file_name).name
    file_state = target.is_file()
    if not uses_registry() or not sys.platform.startswith("win"):
        return "ok" if file_state else "missing"
    if not registry_value_name:
        return "partial" if file_state else "missing"
    try:
        registered = _registry_exists(registry_value_name)
    except OSError:
        registered = False
    if file_state and registered:
        return "ok"
    if file_state or registered:
        return "partial"
    return "missing"


def _registry_key():
    import winreg  # pragma: no cover - 仅 Windows 生产路径

    return winreg, winreg.HKEY_CURRENT_USER, r"Software\Microsoft\Windows NT\CurrentVersion\Fonts"


def _write_registry(value_name: str, target: Path) -> None:  # pragma: no cover - Windows
    winreg, root, subkey = _registry_key()
    with winreg.CreateKey(root, subkey) as key:
        winreg.SetValueEx(key, value_name, 0, winreg.REG_SZ, str(target))


def _delete_registry(value_name: str) -> None:  # pragma: no cover - Windows
    winreg, root, subkey = _registry_key()
    try:
        with winreg.OpenKey(root, subkey, 0, winreg.KEY_SET_VALUE) as key:
            winreg.DeleteValue(key, value_name)
    except FileNotFoundError:
        return


def _registry_exists(value_name: str) -> bool:  # pragma: no cover - Windows
    winreg, root, subkey = _registry_key()
    try:
        with winreg.OpenKey(root, subkey) as key:
            winreg.QueryValueEx(key, value_name)
        return True
    except FileNotFoundError:
        return False


def _safe_unlink(path: Path) -> None:
    try:
        if path.exists():
            path.unlink()
    except OSError:
        pass


def copy_into_managed(source: Path, dest_dir: Path, *, sha256: str, fmt: str) -> Path:
    """把本机已登记字体复制为托管副本（内容寻址），供系统安装与卸载共用。"""
    suffix = "".join(ch for ch in str(fmt or "").lower() if ch.isalnum())
    name = f"{sha256}.{suffix}" if suffix else sha256
    target = dest_dir / name
    if target.is_file():
        return target
    dest_dir.mkdir(parents=True, exist_ok=True)
    part = target.with_name(target.name + ".part")
    try:
        shutil.copyfile(source, part)
        os.replace(part, target)
    except OSError as exc:
        _safe_unlink(part)
        raise CleanroomException(503, "OS_FONT_WRITE_FAILED", "复制字库到托管目录失败") from exc
    return target
