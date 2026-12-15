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


def store(data: bytes, sha256: str, fmt: str, limit_bytes: int) -> Path:
    """先淘汰后写；写入原子化（``.part`` → replace）。"""
    directory = preview_dir()
    target = directory / file_name(sha256, fmt)
    part = target.with_name(target.name + ".part")
    with _LOCK:
        try:
            part.write_bytes(data)
            os.replace(part, target)
        finally:
            if part.exists():
                try:
                    part.unlink()
                except OSError:
                    pass
    evict(limit_bytes)
    return target


def store_from_path(source: Path, sha256: str, fmt: str, limit_bytes: int) -> Path:
    """把已校验的临时文件移入缓存（同分区优先 replace）。"""
    target = preview_dir() / file_name(sha256, fmt)
    with _LOCK:
        try:
            os.replace(source, target)
        except OSError:
            target.write_bytes(source.read_bytes())
            try:
                source.unlink()
            except OSError:
                pass
    evict(limit_bytes)
    return target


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
