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

"""媒体子模块：thumbnail_cache。"""

from __future__ import annotations

import re
import shutil
from collections.abc import Iterable
from pathlib import Path
from typing import Any, Literal

from gw.core import storage
from gw.core.errors import CleanroomException
from gw.media.thumbnail_render import ThumbnailFormat


def _repo() -> Any:
    from gw.media import repository as _r

    return _r


def _cache_folder_name(settings: dict[str, Any]) -> str:
    """解析设置里的缓存子目录名；非法即失败关闭，不静默回退。"""
    raw = str((settings or {}).get("cache_folder") or "").strip() or _repo().DEFAULT_CACHE_FOLDER
    if not _repo()._CACHE_FOLDER_PATTERN.fullmatch(raw):
        raise CleanroomException(
            400,
            "INVALID_CACHE_FOLDER",
            "缓存目录名只接受字母、数字、点、下划线与连字符，且不超过 64 个字符",
        )
    return raw

def _cache_directory_not_allowed(exc: CleanroomException) -> CleanroomException:
    """把通用路径准入错误翻译成缓存场景专用码。

    不回显调用方原始路径；前端用自己手上的目录文案说清「写哪里失败、为什么」。
    """
    if exc.code == "LOCAL_FILE_ACCESS_NOT_ADMITTED":
        message = "尚未配置允许根目录，缓存无法写入所选目录；请管理员先在 设置 › 允许根 登记该目录"
    else:
        message = "所选缓存目录不在允许根目录内，缓存无法写入；请管理员把该目录加入允许根后重试"
    translated = CleanroomException(403, "CACHE_DIRECTORY_NOT_ALLOWED", message)
    translated.__cause__ = exc
    return translated

def _custom_cache_directory(settings: dict[str, Any], folder: str) -> tuple[str, Path]:
    """指定目录模式的真实落盘位置：``<所选目录>/<cache_folder>``（必须在允许根内）。"""
    directory = str((settings or {}).get("directory") or "").strip()
    if not directory:
        raise CleanroomException(
            400, "INVALID_CACHE_DIRECTORY", "指定缓存目录模式必须提供目录"
        )
    try:
        root = storage.resolve_within_roots(directory)
    except CleanroomException as exc:
        raise _cache_directory_not_allowed(exc) from exc
    if not root.is_dir():
        raise CleanroomException(
            404, "CACHE_DIRECTORY_NOT_FOUND", "指定缓存目录不存在或不是目录"
        )
    try:
        # cache_folder 已通过单段 ASCII 校验，拼接后仍是根内固定一层子目录。
        target = storage.resolve_cache_write_directory(str(root / folder))
    except CleanroomException as exc:
        if exc.code in ("PATH_OUTSIDE_ALLOWED_ROOTS", "LOCAL_FILE_ACCESS_NOT_ADMITTED"):
            raise _cache_directory_not_allowed(exc) from exc
        raise
    return storage.relative_display(target), target

def resolve_cache_directory(
    settings: dict[str, Any], source: Path
) -> tuple[str, Path]:
    """缓存目录唯一解析入口（生成 / 预览 / 删除共用，单一口径）。

    - ``mode=source``：受管数据目录 ``media_output/<cache_folder>/<源目录分桶>``；
    - ``mode=custom``：用户所选允许根内 ``<所选目录>/<cache_folder>``，真实写入。

    返回 ``(脱敏展示路径, 真实目录)``；越界一律失败关闭，磁盘零写入。
    解析与建目录在进程内串行，避免并发首次访问同一分桶时的目录创建竞态。
    """
    with _repo()._CACHE_DIRECTORY_LOCK:
        return _resolve_cache_directory_locked(settings, source)

def _resolve_cache_directory_locked(
    settings: dict[str, Any], source: Path
) -> tuple[str, Path]:
    folder = _cache_folder_name(settings)
    mode = str((settings or {}).get("mode") or "source")
    if mode == "custom":
        return _custom_cache_directory(settings, folder)
    relative = f"{cache_root_relative()}/{storage.root_identity_id(source.parent)}"
    directory = storage.resolve_output_directory(relative, must_exist=False)
    directory.mkdir(parents=True, exist_ok=True)
    return relative, storage.resolve_output_directory(relative)

def cache_root_relative() -> str:
    """受管缓存根相对路径（``media_output/<cache_folder>``）。

    缩略图、预览与视频分镜共用同一口径：换缓存目录名时全部产物一起换根，
    不允许各模块自行推导缓存位置。
    """
    return "media_output/" + _cache_folder_name(_repo().get_thumbnail_settings())

def cache_root_path(settings: dict[str, Any]) -> Path:
    """缓存根目录（不按素材源分桶），用于整棵缓存树的迁移与清理。

    - ``mode=source`` → 受管 ``media_output/<cache_folder>``；
    - ``mode=custom`` → ``<所选目录>/<cache_folder>``（必须仍在允许根内）。
    """
    folder = _cache_folder_name(settings)
    if str((settings or {}).get("mode") or "source") == "custom":
        return _custom_cache_directory(settings, folder)[1]
    return storage.resolve_output_directory(
        "media_output/" + folder, must_exist=False
    )

def is_cache_artifact_name(name: str) -> bool:
    """缓存产物文件名判定：迁移与清理只碰这些，绝不动素材、代理与转码产物。"""
    from gw.asset_registry import media_probe

    if media_probe.is_storyboard_cache_name(name):
        return True
    # 扩展名随 format 设置变化：png(.jpg.png) / jxl / webp，视频预览为 .frame.jpg。
    return name.endswith((".jpg.png", ".jxl", ".webp", ".frame.jpg"))

def cache_artifact_category(name: str) -> str:
    """把缓存产物文件名归到删除弹窗的四个类别；未知产物归 ``other``。"""
    from gw.asset_registry import media_probe

    if media_probe.is_storyboard_cache_name(name):
        return "storyboard"
    if name.endswith(".frame.jpg"):
        return "video"
    if name.endswith((".jpg.png", ".jxl", ".webp")):
        return "image"
    return "other"

def _cache_artifact_key(name: str) -> str:
    """从缓存文件名还原素材标识，用于「已缓存素材数」去重。

    预览缓存为 ``<key>-w0256-<identity>.<ext>``，预生成缩略图为
    ``<asset_id>-w0256.<ext>``；两者都以 ``-w####`` 分界，取前缀即可。
    """
    match = re.match(r"^(?P<key>.+?)-w\d{4}", name)
    if match:
        return match.group("key")
    return name.split(".", 1)[0]

def _iter_cache_artifacts(root: Path) -> list[Path]:
    if not root.is_dir():
        return []
    return sorted(
        child
        for child in root.rglob("*")
        if child.is_file() and is_cache_artifact_name(child.name)
    )

def _prune_empty_dirs(root: Path) -> None:
    """自底向上清理空目录；非空或权限不足一律跳过，不误删内容。"""
    if not root.is_dir():
        return
    for child in sorted(
        (item for item in root.rglob("*") if item.is_dir()),
        key=lambda item: len(item.parts),
        reverse=True,
    ):
        try:
            child.rmdir()
        except OSError:
            continue
    try:
        root.rmdir()
    except OSError:
        return

def _move_cache_artifacts(old_root: Path, new_root: Path) -> tuple[int, int]:
    """把旧缓存树按相对路径搬到新根；目标已存在则保留目标，返回 (迁移, 跳过)。"""
    moved = skipped = 0
    for path in _iter_cache_artifacts(old_root):
        target = new_root / path.relative_to(old_root)
        if target.exists():
            skipped += 1
            continue
        try:
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.move(str(path), str(target))
            moved += 1
        except OSError:
            skipped += 1
    return moved, skipped

def _delete_cache_artifacts(old_root: Path) -> int:
    removed = 0
    for path in _iter_cache_artifacts(old_root):
        try:
            path.unlink()
            removed += 1
        except OSError:
            continue
    return removed

def _cache_roots_overlap(old_root: Path, new_root: Path) -> bool:
    try:
        old = old_root.resolve()
        new = new_root.resolve()
    except OSError:
        return False
    return old in new.parents or new in old.parents

def switch_thumbnail_cache(payload: dict[str, Any]) -> dict[str, Any]:
    """切换缩略图缓存目录，并按 ``cache_action`` 处理旧缓存。

    ``migrate`` 迁移、``delete`` 删除、``keep`` 保留；新目录越界或不存在时
    失败关闭且不改动设置（磁盘零写入）。旧目录已不可准入时只切换不清理，
    用 ``cache_retained`` 告知调用方旧缓存仍在原处。
    """
    action = str(payload.get("cache_action") or "keep")
    if action not in _repo().CACHE_SWITCH_ACTIONS:
        raise CleanroomException(
            400,
            "INVALID_CACHE_ACTION",
            "cache_action 只接受 migrate / delete / keep",
        )
    current = _repo().get_thumbnail_settings()
    target = dict(current)
    for key in ("mode", "directory", "cache_folder"):
        if payload.get(key) is not None:
            target[key] = str(payload.get(key))
    if str(target.get("mode")) not in ("source", "custom"):
        raise CleanroomException(400, "INVALID_REQUEST", "mode 只接受 source/custom")

    # 先解析新根：越界/不存在在这里失败关闭，设置与磁盘都不会被改动。
    new_root = cache_root_path(target)
    try:
        old_root: Path | None = cache_root_path(current)
    except CleanroomException:
        # 旧目录已移出允许根：不越界清理，只切换并如实回报。
        old_root = None

    moved = deleted = skipped = 0
    retained = False
    if action != "keep" and old_root is not None and old_root != new_root:
        if _cache_roots_overlap(old_root, new_root):
            raise CleanroomException(
                400,
                "CACHE_DIRECTORY_OVERLAP",
                "新旧缓存目录互相包含，无法迁移或清理；请选择互不包含的目录",
            )
        if action == "migrate":
            moved, skipped = _move_cache_artifacts(old_root, new_root)
        else:
            deleted = _delete_cache_artifacts(old_root)
        _prune_empty_dirs(old_root)
    elif action != "keep" and old_root is None:
        retained = True

    data = _repo().patch_thumbnail_settings(
        {
            "mode": target.get("mode"),
            "directory": target.get("directory") or "",
            "cache_folder": target.get("cache_folder"),
        }
    )
    return {
        **data,
        "cache_action": action,
        "cache_moved": moved,
        "cache_deleted": deleted,
        "cache_skipped": skipped,
        "cache_retained": retained,
    }

def _cache_is_fresh(target: Path, source: Path) -> bool:
    """缓存是否可直接复用：存在且不早于源文件修改时间。

    asset_id 命名不含源身份（既有契约按 id 唯一），因此用 mtime 判定过期，
    源文件被替换后自动重算，不返回过期图。
    """
    try:
        return target.is_file() and target.stat().st_mtime_ns >= source.stat().st_mtime_ns
    except OSError:
        return False

def cache_statistics() -> dict[str, Any]:
    """预览缓存统计：分类文件数、占用字节与已缓存素材数（供设置面板展示）。

    只枚举并 stat 缓存树，不解码、不写盘；缓存根不可解析时返回
    ``available=False``，前端据此显示「缓存目录不可用」而不是复述旧数字。
    """
    try:
        settings = _repo().get_thumbnail_settings()
        root = cache_root_path(settings)
    except (CleanroomException, OSError):
        return {
            "available": False,
            "total_assets": 0,
            "cached_assets": 0,
            "bytes": 0,
            "categories": [
                {"id": key, "files": 0, "bytes": 0}
                for key in _repo().PREVIEW_CACHE_CATEGORIES
            ],
        }

    counts: dict[str, int] = {key: 0 for key in _repo().PREVIEW_CACHE_CATEGORIES}
    sizes: dict[str, int] = {key: 0 for key in _repo().PREVIEW_CACHE_CATEGORIES}
    keys: set[str] = set()
    total_bytes = 0
    for path in _iter_cache_artifacts(root):
        category = cache_artifact_category(path.name)
        counts[category] += 1
        try:
            size = path.stat().st_size
        except OSError:
            size = 0
        sizes[category] += size
        total_bytes += size
        if category in ("image", "video"):
            keys.add(_cache_artifact_key(path.name))
    return {
        "available": True,
        "total_assets": len(_repo()._preview_all_asset_ids()),
        "cached_assets": len(keys),
        "bytes": total_bytes,
        "categories": [
            {"id": key, "files": counts[key], "bytes": sizes[key]}
            for key in _repo().PREVIEW_CACHE_CATEGORIES
        ],
    }

def _thumbnail_format(settings: dict[str, Any]) -> ThumbnailFormat:
    image_format = (settings or {}).get("format")
    return image_format if image_format in ("jxl", "webp") else _repo().DEFAULT_THUMBNAIL_FORMAT

def _thumbnail_filename(
    asset_id: str,
    *,
    width: int | None = None,
    image_format: Literal["png", "jxl", "webp"] = "png",
) -> str:
    if (
        not asset_id
        or len(asset_id) > 128
        or not all(ch.isalnum() or ch in "_-" for ch in asset_id)
    ):
        raise CleanroomException(400, "INVALID_ASSET_ID", "素材标识不是安全单段")
    suffix = f"-w{width:04d}" if width else ""
    extension = {"png": ".jpg.png", "jxl": ".jxl", "webp": ".webp"}.get(
        image_format
    )
    if extension is None:
        raise CleanroomException(400, "INVALID_REQUEST", "缩略图格式不受支持")
    return f"{asset_id}{suffix}{extension}"

def _thumbnail_cache_names(asset_id: str, names: Iterable[str]) -> list[str]:
    """按资产匹配缩略图产物名（精确名 + 预览派生前缀；不误命中其他素材）。"""
    extensions = (".jpg.png", ".jxl", ".webp")
    hits = [asset_id + extension for extension in extensions if asset_id + extension in names]
    # 预览派生缓存：<asset_id>-w<宽度>-<源身份>.<格式> / .frame.jpg。
    # 素材 id 不含 "-w"，因此该前缀只会命中同一素材的预览产物。
    hits.extend(
        name
        for name in names
        if name.startswith(asset_id + "-w")
        and name.endswith((".jpg.png", ".jxl", ".webp", ".frame.jpg"))
    )
    return hits

def _thumbnail_cache_index() -> dict[str, list[tuple[str, str | None, Path | None]]]:
    """按当前缓存模式建立「文件名 → 候选位置」索引。

    自定义根模式只覆盖所选目录本身，切换模式后不会误删受管根下的同名产物；
    受管根模式沿用全量扫描，历史 cache_folder 遗留产物也能清理。
    """
    settings = _repo().get_thumbnail_settings()
    mode = str((settings or {}).get("mode") or "source")
    index: dict[str, list[tuple[str, str | None, Path | None]]] = {}
    if mode == "custom":
        label, directory = _custom_cache_directory(settings, _cache_folder_name(settings))
        try:
            entries = sorted(entry for entry in directory.iterdir() if entry.is_file())
        except OSError:
            entries = []
        for entry in entries:
            index.setdefault(entry.name, []).append(
                (label + "/" + entry.name, None, entry)
            )
        return index
    for relative, path in storage.iter_output_paths("media_output"):
        index.setdefault(path.name, []).append((relative, relative, None))
    return index

def _verified_cache_file(path: Path) -> Path:
    """自定义根内文件删除前的再校验：仍必须落在允许根内，链接逃逸即拒绝。"""
    return storage.resolve_within_roots(str(path))

def _resolve_cache_delete_target(path: Path) -> Path:
    """删除缓存前的再校验入口。

    受管缓存根位于数据根内，走产物路径准入（``resolve_output_path``）；
    自定义缓存根位于允许根内，走 ``resolve_within_roots``。链接逃逸一律拒绝。
    """
    try:
        relative = path.resolve().relative_to(storage.data_root().resolve()).as_posix()
    except (ValueError, OSError):
        return storage.resolve_within_roots(str(path))
    return storage.resolve_output_path(relative)

def _delete_cache_categories(payload: dict[str, Any]) -> set[str]:
    """解析删除弹窗勾选的缓存分类；``all`` 展开为四类并集。"""
    raw = (payload or {}).get("categories")
    if raw is None:
        return set(_repo().PREVIEW_CACHE_CATEGORIES)
    if isinstance(raw, str):
        raw = [raw]
    if not isinstance(raw, (list, tuple, set)):
        raise CleanroomException(400, "INVALID_REQUEST", "categories 必须是数组")
    requested = {str(item).strip().lower() for item in raw if str(item).strip()}
    if "all" in requested:
        return set(_repo().PREVIEW_CACHE_CATEGORIES)
    unknown = requested - set(_repo().PREVIEW_CACHE_CATEGORIES)
    if unknown:
        raise CleanroomException(
            400,
            "INVALID_CACHE_CATEGORY",
            "categories 只接受 image / video / storyboard / other / all",
        )
    if not requested:
        raise CleanroomException(400, "INVALID_REQUEST", "categories 不能为空")
    return requested

def _delete_cache_scope(payload: dict[str, Any]) -> dict[str, Any]:
    """按分类清空预览缓存树。

    只处理 ``is_cache_artifact_name()`` 命中的缓存产物；每个文件删除前重新做
    允许根与链接逃逸校验，失败逐条记录，绝不虚报整批成功。
    """
    categories = _delete_cache_categories(payload)
    settings = _repo().get_thumbnail_settings()
    root = cache_root_path(settings)
    removed: list[str] = []
    failed: list[dict[str, str]] = []
    for path in _iter_cache_artifacts(root):
        if cache_artifact_category(path.name) not in categories:
            continue
        display = storage.relative_display(path)
        try:
            _resolve_cache_delete_target(path).unlink()
            removed.append(display)
        except CleanroomException:
            failed.append({"name": display, "code": "CACHE_PATH_CHANGED"})
        except OSError:
            failed.append({"name": display, "code": "CACHE_DELETE_FAILED"})
    _prune_empty_dirs(root)
    return {
        "kind": "cache",
        "scope": "all",
        "categories": sorted(categories),
        "removed": len(removed),
        # 全库可能上千项：只回传前 100 条明细，避免响应体撑爆。
        "removed_files": removed[:100],
        "failed": failed[:100],
        "metadata_cleared": 0,
        "data_status": "partial" if failed else "ok",
        "data_gaps": [],
    }

def delete_outputs(kind: str, payload: dict[str, Any]) -> dict[str, Any]:
    """仅删除本模块精确生成的缓存；所有候选先预检，失败不虚报整批完成。"""
    if kind not in ("thumbnails", "storyboards"):
        raise CleanroomException(
            400, "INVALID_REQUEST", "kind只接受thumbnails/storyboards"
        )
    if str((payload or {}).get("scope") or "").strip() == "all":
        return _delete_cache_scope(payload)
    ids = _repo()._asset_ids(payload)
    if not ids:
        raise CleanroomException(400, "INVALID_REQUEST", "缺少asset_ids")
    from gw.asset_registry import media_probe

    candidates: list[tuple[str, str | None, Path | None]] = []
    owners: dict[str, str] = {}
    # 缓存按 cache_folder/分桶分层存储，位置随设置变化；删除按精确文件名索引，
    # 不假设固定目录层级，也不触碰代理与分镜产物。
    thumbnail_index: dict[str, list[tuple[str, str | None, Path | None]]] | None = None
    for asset_id in dict.fromkeys(ids):
        if kind == "thumbnails":
            if thumbnail_index is None:
                thumbnail_index = _thumbnail_cache_index()
            for name in _thumbnail_cache_names(asset_id, thumbnail_index.keys()):
                candidates.extend(thumbnail_index.get(name, []))
        else:
            # 新缓存根（cache_folder 口径）与旧固定根一并扫描：历史产物不留孤儿，
            # 同时保留「先解析目录准入、再匹配精确文件名」的链接拒绝语义。
            for directory in (
                media_probe.storyboard_directory(
                    asset_id, cache_root=cache_root_relative()
                ),
                media_probe.legacy_storyboard_directory(asset_id),
            ):
                if not directory.exists():
                    continue
                # 版本桶与默认桶一并清理；逐文件准入校验，不跟随链接。
                for child in sorted(directory.rglob("*")):
                    if not child.is_file():
                        continue
                    relative = child.relative_to(
                        storage.data_root().resolve()
                    ).as_posix()
                    storage.resolve_output_path(relative)
                    if media_probe.is_storyboard_cache_name(child.name):
                        candidates.append((relative, relative, None))
                        owners.setdefault(relative, asset_id)
    removed, failed = [], []
    for display, relative, absolute in candidates:
        try:
            target = (
                storage.resolve_output_path(relative)
                if relative is not None
                else _verified_cache_file(absolute)
            )
            target.unlink()
            removed.append(display)
        except CleanroomException:
            failed.append({"name": display, "code": "CACHE_PATH_CHANGED"})
        except OSError:
            failed.append({"name": display, "code": "CACHE_DELETE_FAILED"})
    metadata_cleared = 0
    if kind == "storyboards":
        metadata_cleared = _repo()._clear_storyboard_metadata(
            ids, owners, {item["name"] for item in failed}
        )
        _repo()._sync_storyboard_feature()
    return {
        "kind": kind,
        "asset_ids": ids,
        "removed": len(removed),
        "removed_files": removed,
        "failed": failed,
        "metadata_cleared": metadata_cleared,
        "data_status": "partial" if failed else "ok",
        "data_gaps": ["legacy_shared_frames_preserved"]
        if kind == "storyboards"
        else [],
    }
