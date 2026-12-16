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

"""QIN-708：字体预览缓存（内容寻址、mtime LRU、配额淘汰、.part 清理）。

所有文件只落在 ``<data>/fonts/preview/``，不写用户素材目录，也不进资产注册表。
"""

from __future__ import annotations

import os
import threading
from pathlib import Path
from typing import Any, Dict, Optional

from gw.core import storage
from gw.core.errors import CleanroomException

DEFAULT_LIMIT_BYTES = 256 * 1024 * 1024
_LOCK = threading.Lock()


def fonts_root() -> Path:
    return storage.data_root() / "fonts"


def preview_dir(*, create: bool = True) -> Path:
    path = fonts_root() / "preview"
    if create:
        path.mkdir(parents=True, exist_ok=True)
    return path


def installed_dir(*, create: bool = True) -> Path:
    path = fonts_root() / "installed"
    if create:
        path.mkdir(parents=True, exist_ok=True)
    return path


def licenses_dir(*, create: bool = True) -> Path:
    path = fonts_root() / "licenses"
    if create:
        path.mkdir(parents=True, exist_ok=True)
    return path


def file_name(sha256: str, fmt: str) -> str:
    suffix = "".join(ch for ch in str(fmt or "").lower() if ch.isalnum())
    return f"{sha256}.{suffix}" if suffix else str(sha256)


def cache_path(sha256: str, fmt: str) -> Path:
    return preview_dir() / file_name(sha256, fmt)


def cache_exists(sha256: str, fmt: str, size: int = 0) -> bool:
    path = cache_path(sha256, fmt)
    try:
        if not path.is_file():
            return False
        if size and path.stat().st_size != int(size):
            return False
        return True
    except OSError:
        return False


def _entries() -> list[tuple[float, int, Path]]:
    directory = preview_dir()
    result: list[tuple[float, int, Path]] = []
    for path in directory.glob("*"):
        if not path.is_file() or path.suffix == ".part":
            continue
        try:
            info = path.stat()
        except OSError:
            continue
        result.append((info.st_mtime, info.st_size, path))
    return result


def total_bytes() -> int:
    return sum(size for _, size, _ in _entries())


def evict(limit_bytes: int) -> int:
    """按 mtime 从旧到新淘汰，返回删除文件数；``.part`` 不计入配额。"""
    removed = 0
    with _LOCK:
        entries = sorted(_entries(), key=lambda item: item[0])
        current = sum(size for _, size, _ in entries)
        for _, size, path in entries:
            if current <= int(limit_bytes):
                break
            try:
                path.unlink()
            except OSError:
                continue
            current -= size
            removed += 1
    return removed


def _safe_unlink(path: Path) -> None:
    try:
        if path.exists():
            path.unlink()
    except OSError:
        pass


def admit(source: Path, sha256: str, fmt: str, limit_bytes: int) -> Path:
    """把已校验文件纳入缓存：先算大小与配额，再淘汰他人后原子移入。

    新文件自身超过配额时直接 ``507 FONT_DISK_SPACE``，绝不先写入再把自己淘汰掉。
    """
    target = preview_dir() / file_name(sha256, fmt)
    limit = int(limit_bytes)
    try:
        size = source.stat().st_size
    except OSError as exc:
        _safe_unlink(source)
        raise CleanroomException(503, "FONT_CACHE_WRITE_FAILED", "预览缓存暂存文件不可读") from exc
    with _LOCK:
        if target.is_file():
            # 已缓存：刷新 mtime 视为最近使用，丢弃本次临时副本。
            _safe_unlink(source)
            try:
                os.utime(target, None)
            except OSError:
                pass
            return target
        if size > limit:
            _safe_unlink(source)
            raise CleanroomException(507, "FONT_DISK_SPACE", "预览缓存配额不足，请调大配额")
        entries = sorted(
            (item for item in _entries() if item[2] != target), key=lambda item: item[0]
        )
        current = sum(item[1] for item in entries)
        for _, entry_size, path in entries:
            if current + size <= limit:
                break
            try:
                path.unlink()
            except OSError:
                continue
            current -= entry_size
        if current + size > limit:
            _safe_unlink(source)
            raise CleanroomException(507, "FONT_DISK_SPACE", "预览缓存配额不足，请调大配额")
        try:
            os.replace(source, target)
        except OSError:
            try:
                target.write_bytes(source.read_bytes())
            except OSError as exc:
                _safe_unlink(target)
                _safe_unlink(source)
                raise CleanroomException(
                    503, "FONT_CACHE_WRITE_FAILED", "写入预览缓存失败"
                ) from exc
            _safe_unlink(source)
    return target


def store(data: bytes, sha256: str, fmt: str, limit_bytes: int) -> Path:
    """字节写入：先落 ``.part`` 暂存，再经 :func:`admit` 统一做配额判定。"""
    target = preview_dir() / file_name(sha256, fmt)
    part = target.with_name(target.name + ".part")
    try:
        part.write_bytes(data)
    except OSError as exc:
        _safe_unlink(part)
        raise CleanroomException(503, "FONT_CACHE_WRITE_FAILED", "写入预览缓存失败") from exc
    return admit(part, sha256, fmt, limit_bytes)


def store_from_path(source: Path, sha256: str, fmt: str, limit_bytes: int) -> Path:
    """把已校验的临时文件移入缓存（配额判定与原子移入由 :func:`admit` 承担）。"""
    return admit(source, sha256, fmt, limit_bytes)


def cleanup_partials() -> int:
    """清理缓存目录及字体根下所有残留 ``.part``，返回删除数量。"""
    removed = 0
    root = fonts_root()
    if not root.is_dir():
        return 0
    for path in root.rglob("*.part"):
        try:
            path.unlink()
            removed += 1
        except OSError:
            continue
    return removed


def stats(limit_bytes: Optional[int] = None) -> Dict[str, Any]:
    entries = _entries()
    used = sum(size for _, size, _ in entries)
    return {
        "path": str(preview_dir(create=False)),
        "files": len(entries),
        "used_bytes": used,
        "limit_bytes": int(limit_bytes if limit_bytes is not None else DEFAULT_LIMIT_BYTES),
    }
