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

"""资产查询、内容文件定位、别名路径与媒体路径解析。"""

from __future__ import annotations

import math
from collections.abc import Iterable
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from gw.asset_registry.repo.snapshots import (
    _is_removed_asset,
    _related_assets_for,
    _removed_root_ids,
    _removed_root_ids_for_search,
    readonly_registry_snapshot,
)
from gw.asset_registry.repo.store import (
    _hidden_builtin,
    _require,
    state,
)
from gw.core import storage
from gw.core.errors import CleanroomException
from gw.workspaces import context as workspace_context
from gw.workspaces.model import MODE_NAS
from gw.workspaces.service import default_workspace_service


def _iso_from_epoch(seconds: Any) -> str:
    """把文件系统时间戳转成与 ``storage.now_iso()`` 同口径的 ISO 8601 UTC 字符串。"""
    try:
        value = float(seconds)
    except (TypeError, ValueError, OverflowError):
        return ""
    if not math.isfinite(value) or value <= 0:
        return ""
    return datetime.fromtimestamp(value, UTC).strftime("%Y-%m-%dT%H:%M:%SZ")


def _source_display_names(
    facets: Iterable[dict[str, Any]] | None = None,
) -> dict[str, str]:
    """来源 ID 到显示名映射：与左栏资产库同源（``root_facets``），不另存副本。

    调用方可传入同一请求内已算好的 ``root_facets`` 结果（请求内复用），
    避免为取显示名再跑一遍探测链；未传入时才自行取一次。异常时按空表处理——
    宁可显示名缺失，也不能让一次探测失败把整个列表请求打成 500。
    """
    from gw.asset_registry import index_jobs

    names: dict[str, str] = {}
    try:
        resolved = list(facets) if facets is not None else index_jobs.root_facets()
    except Exception:
        return names
    for facet in resolved:
        source_id = str(facet.get("id") or "")
        name = str(facet.get("name") or "").strip()
        if source_id and name and source_id not in names:
            names[source_id] = name
    return names


def _asset_source_names(asset: dict[str, Any], names: dict[str, str]) -> list[str]:
    """返回素材登记所在来源库的显示名；来源登记不可解析时退回物理根名。"""
    for key in ("storage_root_id", "root_id"):
        name = names.get(str(asset.get(key) or ""), "")
        if name:
            return [name]
    return []


def _asset_modified_at(asset: dict[str, Any], raw: dict[str, Any]) -> str:
    """按素材登记位置读取真实文件修改时间；读不到就返回空串，不伪造时间。"""
    asset_id = str(asset.get("asset_id") or asset.get("id") or "")
    if not asset_id:
        return ""
    try:
        path = _media_file_in_state(raw, asset_id)
    except CleanroomException:
        return ""
    if path is None:
        return ""
    try:
        return _iso_from_epoch(path.stat().st_mtime)
    except OSError:
        return ""


def annotate_asset_provenance(
    items: Iterable[dict[str, Any]],
    *,
    raw: dict[str, Any] | None = None,
    resolve_modified: bool = True,
    root_facets: Iterable[dict[str, Any]] | None = None,
) -> list[dict[str, Any]]:
    """补下发真实来源库名与文件修改时间。

    - ``source_names``：素材登记所在来源库的显示名（与左栏一致）；前端在多来源
      条目上沿用既有「N 库」渲染。
    - ``storage_root_name``：``source_names`` 首位，供只取单值的旧渲染复用。
    - ``modified_at``：文件修改时间（ISO 8601 UTC）。索引期已落盘则直接取用；
      历史条目仅在缺失时兜底 stat 一次，取不到就留空，不编造时间。

    只装饰调用方给到的条目（分页后的当前页），不对全库逐条 stat。
    """
    snapshot = raw if raw is not None else state().read()
    names = _source_display_names(root_facets)
    decorated: list[dict[str, Any]] = []
    # 同一展示路径在当前页出现多次时（重复登记、批量造数），只解析
    # 一次真实文件与 stat；键含版本标记，带图片版本的条目仍逐条按原口径解析。
    modified_cache: dict[str, str] = {}
    for item in items:
        entry = dict(item)
        source_names = _asset_source_names(entry, names)
        if source_names:
            entry["source_names"] = source_names
            entry["storage_root_name"] = source_names[0]
        else:
            entry.pop("source_names", None)
        if not str(entry.get("modified_at") or "") and resolve_modified:
            asset_id = str(entry.get("asset_id") or entry.get("id") or "")
            versioned = bool((snapshot.get("image_versions") or {}).get(asset_id))
            display = str(entry.get("display_path") or "")
            cache_key = (
                "|".join(
                    (
                        display,
                        str(entry.get("root_id") or ""),
                        str(entry.get("storage_root_id") or ""),
                        str(entry.get("canonical_relpath") or ""),
                    )
                )
                if display and not versioned
                else ""
            )
            if cache_key and cache_key in modified_cache:
                modified_at = modified_cache[cache_key]
            else:
                modified_at = _asset_modified_at(entry, snapshot)
                if cache_key:
                    modified_cache[cache_key] = modified_at
            if modified_at:
                entry["modified_at"] = modified_at
        # 确保列表与详情响应稳定序列化已入库的宽高/帧率/时长/码率，
        # 避免仅存放在 metadata（含 metadata.audio_metadata.bit_rate）时前端首帧漏读。
        meta = entry.get("metadata")
        meta_dict = meta if isinstance(meta, dict) else {}
        for media_key in ("width", "height", "frame_rate", "duration", "bitrate", "bit_rate"):
            if entry.get(media_key) is None and meta_dict.get(media_key) is not None:
                entry[media_key] = meta_dict[media_key]
        audio_meta = meta_dict.get("audio_metadata")
        if isinstance(audio_meta, dict):
            audio_bitrate = audio_meta.get("bit_rate")
            if audio_bitrate is None:
                audio_bitrate = audio_meta.get("bitrate")
            if audio_bitrate is not None:
                if entry.get("bit_rate") is None:
                    entry["bit_rate"] = audio_bitrate
                if entry.get("bitrate") is None:
                    entry["bitrate"] = audio_bitrate
            if entry.get("duration") is None and audio_meta.get("duration") is not None:
                entry["duration"] = audio_meta["duration"]
        decorated.append(entry)
    return decorated


def get_asset(asset_id: str) -> dict[str, Any]:
    from gw.asset_registry import builtin_luts
    raw = state().read()
    item = annotate_asset_provenance([_require(raw, asset_id)], raw=raw)[0]
    if builtin_luts.is_managed_lut_display_path(item.get("display_path")):
        item["can_recycle"] = True
    # 详情同时回填已关联素材，前端据此渲染关联列表与「解除关联」入口。
    return {**item, "related_assets": _related_assets_for(raw, item)}


def _content_registry_snapshot() -> dict[str, Any]:
    """按当前执行上下文选择正文读取用的注册表快照（NAS 读实时状态，本机复用只读快照）。"""
    context = workspace_context.current_execution_context()
    if context is None:
        context = default_workspace_service.build_execution_context()
    if context.get("workspace_mode") == MODE_NAS and context.get("result_root"):
        return state().read()
    return readonly_registry_snapshot()


def get_asset_for_content(asset_id: str) -> dict[str, Any]:
    """读取正文所需的登记信息，不构造详情投影。"""
    return dict(_require(_content_registry_snapshot(), asset_id))


def _resolve_content_display_fields(
    raw: dict[str, Any],
    item: dict[str, Any],
    asset_id: str,
) -> tuple[Any, Any, str, str]:
    """提取正文解析所需的展示路径、根标识与规范相对路径。"""
    display = item.get("display_path") or item.get("relative_path")
    root_id = item.get("root_id")
    storage_root_id = item.get("storage_root_id") or ""
    canonical_relpath = item.get("canonical_relpath") or ""
    if not display:
        versions = sorted(
            raw["image_versions"].get(asset_id, {}).values(),
            key=lambda x: x["version_id"],
            reverse=True,
        )
        version = next((v for v in versions if v.get("display_path")), None)
        display = version.get("display_path") if version else None
        root_id = (version or {}).get("root_id") or root_id
        storage_root_id = (version or {}).get("storage_root_id") or storage_root_id
        canonical_relpath = (version or {}).get("canonical_relpath") or canonical_relpath
    return display, root_id, str(storage_root_id or ""), str(canonical_relpath or "")


def resolve_content_file(asset_id: str) -> tuple[dict[str, Any], Path]:
    """单一受管入口：基于注册表记录的 (relative_path/display_path, root_id) 单次解析正文原文件。

    安全口径：不对已展开的绝对路径/UNC 做二次无 root_id 校验；对移除根、未授权根、
    重解析点逃逸与路径穿越严格 403 失败关闭；缺失返回 404，远程素材返回 403。
    """
    raw = _content_registry_snapshot()
    item = _require(raw, asset_id)
    record = dict(item)
    if _is_removed_asset(item, _removed_root_ids_for_search()):
        raise CleanroomException(403, "PATH_OUTSIDE_ALLOWED_ROOTS", "素材来源根已移除或未授权")

    expected_project_id = str(item.get("project_id") or "").strip() or None
    meta_obj = item.get("metadata") if isinstance(item.get("metadata"), dict) else {}
    path_root_type = str(item.get("path_root_type") or meta_obj.get("path_root_type") or "").strip()
    workspace_relpath = str(item.get("workspace_relpath") or meta_obj.get("workspace_relpath") or "").strip()
    if expected_project_id and path_root_type == storage.PATH_ROOT_TYPE_PROJECT_WORKSPACE and workspace_relpath:
        resolved = storage.resolve_project_workspace_relative_path(
            expected_project_id, workspace_relpath, must_exist=True
        )
        if not resolved.is_file():
            raise CleanroomException(404, "FILE_NOT_FOUND", "素材原文件不存在或不可读取")
        return record, resolved

    display, root_id, storage_root_id, canonical_relpath = _resolve_content_display_fields(
        raw, item, asset_id
    )
    if not display:
        stored_path = _stored_name_media_path(str(item.get("stored_name") or ""))
        if stored_path is not None:
            return record, stored_path
        if record.get("is_remote"):
            raise CleanroomException(403, "REMOTE_ASSET_READ_ONLY", "远程素材没有可读取的本地正文")
        raise CleanroomException(404, "FILE_NOT_FOUND", "素材原文件不存在或不可读取")

    try:
        resolved = _resolve_display(
            str(display),
            root_id=str(root_id) if root_id else None,
            expected_project_id=expected_project_id,
        )
    except CleanroomException as exc:
        if exc.code == "ROOT_NOT_FOUND":
            alias_path = _confirmed_alias_media_path(storage_root_id, str(root_id or ""), canonical_relpath)
            if alias_path is not None:
                return record, alias_path
            raise CleanroomException(403, "PATH_OUTSIDE_ALLOWED_ROOTS", "素材来源根未挂载或未授权") from None
        raise

    if resolved.is_file():
        return record, resolved
    alias_path = _confirmed_alias_media_path(storage_root_id, str(root_id or ""), canonical_relpath)
    if alias_path is not None:
        return record, alias_path
    if record.get("is_remote"):
        raise CleanroomException(403, "REMOTE_ASSET_READ_ONLY", "远程素材没有可读取的本地正文")
    raise CleanroomException(404, "FILE_NOT_FOUND", "素材原文件不存在或不可读取")


def _resolve_display(
    display: str,
    *,
    root_id: str | None = None,
    expected_project_dir: str | None = None,
    expected_project_id: str | None = None,
) -> Path:
    """把相对展示路径解析回允许根目录内的真实文件；越界或缺失一律失败关闭。"""
    normalized = str(display or "").replace("\\", "/")
    if normalized.startswith(f"{storage.PROJECT_MEDIA_PREFIX}/"):
        return storage.resolve_project_media_path(
            normalized,
            must_exist=True,
            expected_project_dir=expected_project_dir,
            expected_project_id=expected_project_id,
        )
    if normalized.startswith(("registry_uploads/", "media_output/")):
        # 上传素材与受管产物（如 LUT 渲染结果）都落在产物命名空间。
        return storage.resolve_output_path(normalized)
    roots = storage.allowed_roots()
    if not roots:
        raise CleanroomException(403, "LOCAL_FILE_ACCESS_NOT_ADMITTED",
                                 "本机文件访问未获准入（未配置允许根目录）")
    candidate = Path(display)
    return storage.resolve_within_roots(str(candidate), root_id=root_id)


def _confirmed_alias_media_path(
    storage_root_id: str, root_id: str, canonical_relpath: str
) -> Path | None:
    """仅通过与资产来源及位置身份匹配的已确认离线 alias 回读媒体。"""
    if not storage_root_id or not root_id or not canonical_relpath:
        return None
    try:
        canonical = storage.canonical_relpath(canonical_relpath)
        from gw.asset_registry import index_jobs

        _, aliases = index_jobs._roots()
        alias = aliases.get(storage_root_id)
        if (
            not isinstance(alias, dict)
            or str(alias.get("root_id") or "") != root_id
            or str(alias.get("storage_root_id") or "") != storage_root_id
            or alias.get("scan_path") is None
        ):
            return None
        prefix = str(alias.get("prefix") or "")
        prefix = storage.canonical_relpath(prefix) if prefix else ""
        if prefix:
            if canonical == prefix or not canonical.startswith(prefix + "/"):
                return None
            relative = canonical[len(prefix) + 1 :]
        else:
            relative = canonical
        if not relative:
            return None

        boundary = Path(alias["scan_path"])
        target = boundary.joinpath(*relative.split("/"))
        resolved_boundary = boundary.resolve(strict=True)
        resolved_target = target.resolve(strict=True)
        # 与 index_jobs 的扫描与哈希分支一致：映射盘上 resolve() 返回 UNC 而
        # absolute() 保留盘符，形态差本身不代表路径被篡改，故网络路径不按形态判失败。
        # 真实越界仍由下方 is_relative_to 与 is_file 失败关闭。
        network_alias = storage._is_network_path(str(boundary))
    except (CleanroomException, OSError, RuntimeError, TypeError, ValueError):
        return None
    if (
        (resolved_boundary != boundary.absolute() and not network_alias)
        or (resolved_target != target.absolute() and not network_alias)
        or not resolved_target.is_relative_to(resolved_boundary)
        or not resolved_target.is_file()
    ):
        return None
    return resolved_target


def _stored_name_media_path(stored_name: str) -> Path | None:
    """上传素材（仅登记 stored_name）的受管回读路径。

    multipart 上传链路把文件落盘在数据根 ``registry_uploads/`` 且只记
    ``stored_name``；读取侧此前只认 ``display_path``，导致上传素材永远
    「暂无预览」。这里按单段文件名回读受管目录，失败关闭：名称含路径
    分隔符、解析后越出受管目录、或文件不存在，一律返回 None，不伪造。
    """
    name = str(stored_name or "").strip()
    if not name or "/" in name or "\\" in name or name in {".", ".."}:
        return None
    try:
        directory = (storage.data_root() / "registry_uploads").resolve()
        candidate = (directory / name).resolve()
    except (OSError, RuntimeError):
        return None
    if candidate.parent != directory or not candidate.is_file():
        return None
    return candidate


def _media_file_in_state(raw: dict, asset_id: str, version_id: str | None = None) -> Path | None:
    """在已加载的注册表快照里解析素材文件路径（批量入口复用同一口径）。"""
    root_id = None
    asset_record = raw["assets"].get(asset_id, {})
    if version_id:
        asset_record = _require(raw, asset_id)
        record = raw["image_versions"].get(asset_id, {}).get(version_id)
        if record is None:
            raise CleanroomException(404, "VERSION_NOT_FOUND", "图片版本不存在")
        display = record.get("display_path")
        root_id = record.get("root_id")
        if not root_id:
            root_id = asset_record.get("root_id")
        storage_root_id = record.get("storage_root_id") or asset_record.get("storage_root_id")
        canonical_relpath = record.get("canonical_relpath") or asset_record.get(
            "canonical_relpath"
        )
        if not display and record.get("edit"):
            return _media_file_in_state(raw, asset_id, None)
    else:
        item = _require(raw, asset_id)
        display = item.get("display_path")
        root_id = item.get("root_id")
        storage_root_id = item.get("storage_root_id") or ""
        canonical_relpath = item.get("canonical_relpath") or ""
        if not display:
            versions = sorted(raw["image_versions"].get(asset_id, {}).values(),
                              key=lambda x: x["version_id"], reverse=True)
            version = next((v for v in versions if v.get("display_path")), None)
            display = version.get("display_path") if version else None
            root_id = (version or {}).get("root_id") or root_id
            storage_root_id = (version or {}).get("storage_root_id") or storage_root_id
            canonical_relpath = (version or {}).get("canonical_relpath") or canonical_relpath
    expected_project_id = str(asset_record.get("project_id") or "").strip() or None
    if not version_id and expected_project_id:
        meta_obj = asset_record.get("metadata") if isinstance(asset_record.get("metadata"), dict) else {}
        path_root_type = str(
            asset_record.get("path_root_type") or meta_obj.get("path_root_type") or ""
        ).strip()
        workspace_relpath = str(
            asset_record.get("workspace_relpath") or meta_obj.get("workspace_relpath") or ""
        ).strip()
        if path_root_type == storage.PATH_ROOT_TYPE_PROJECT_WORKSPACE and workspace_relpath:
            try:
                rel_resolved = storage.resolve_project_workspace_relative_path(
                    expected_project_id,
                    workspace_relpath,
                    must_exist=True,
                )
            except CleanroomException:
                return None
            if rel_resolved.is_file():
                return rel_resolved
            return None
    if not display:
        # 上传素材：display_path 为空时回退受管 registry_uploads 内的
        # stored_name 文件；失败关闭返回 None，不伪造可读性。
        return _stored_name_media_path(str(asset_record.get("stored_name") or ""))
    try:
        path = _resolve_display(
            str(display),
            root_id=str(root_id) if root_id else None,
            expected_project_id=expected_project_id,
        )
    except CleanroomException as exc:
        if exc.code == "ROOT_ID_REQUIRED":
            raise
        path = None
    if path is not None and path.is_file():
        return path
    return _confirmed_alias_media_path(
        str(storage_root_id or ""),
        str(root_id or ""),
        str(canonical_relpath or ""),
    )


def media_file(asset_id: str, version_id: str | None = None) -> Path | None:
    """返回素材/版本对应的真实本地文件；没有登记或文件缺失时返回 None。"""
    return _media_file_in_state(readonly_registry_snapshot(), asset_id, version_id)


def media_files(asset_ids: Iterable[str]) -> dict[str, Path]:
    """批量解析素材文件：只加载一次注册表快照。

    全库预览预热是「几百上千项、每项都要源文件路径」的场景，逐项调
    ``media_file`` 会把 800KB 的 asset_registry.json 反复解析，成为并发出图的
    唯一    串行瓶颈。解析口径完全复用 ``_media_file_in_state``，不另写一套。
    """
    raw = readonly_registry_snapshot()
    resolved: dict[str, Path] = {}
    for asset_id in asset_ids:
        key = str(asset_id or "").strip()
        if not key:
            continue
        try:
            path = _media_file_in_state(raw, key)
        except CleanroomException:
            continue
        if path is not None:
            resolved[key] = path
    return resolved


def preview_asset_paths() -> dict[str, Path]:
    """预热范围的素材文件：一次读注册表同时产出枚举与路径。

    全库预热原先要读两遍 800KB 的 ``asset_registry.json``（先枚举 ``preview_asset_ids``
    再批量解析 ``media_files``），合并后省掉一次完整解析；口径与 ``preview_asset_ids``
    完全一致（可见、未归档、非 removed），不另设一套过滤。
    """
    raw = readonly_registry_snapshot()
    from gw.core.asset_visibility import asset_visible

    removed_ids = _removed_root_ids()
    resolved: dict[str, Path] = {}
    for asset_id, record in sorted(raw["assets"].items()):
        if record.get("archived"):
            continue
        if not asset_visible(record) or _hidden_builtin(record) or _is_removed_asset(record, removed_ids):
            continue
        try:
            path = _media_file_in_state(raw, str(asset_id))
        except CleanroomException:
            continue
        if path is not None:
            resolved[str(asset_id)] = path
    return resolved


def stored_upload_path(asset_id: str, filename: str) -> Path:
    """导入素材在数据目录内的落盘位置（服务端自生成路径，不暴露给调用方）。

    落盘名一律 ASCII 且无空格（物理落盘零非 ASCII）：stem
    只保留 ASCII 字母数字与 ``-_``，扩展名只保留字母数字，中文名回退 ``upload``，
    超长截断保留扩展名；业务展示名不受影响。
    """
    name = str(filename or "").strip()
    stem, dot, ext = name.rpartition(".")
    if not dot:
        stem, ext = name, ""

    def _clean_segment(value: str) -> str:
        return "".join(
            ch for ch in value if ch.isascii() and (ch.isalnum() or ch in "-_")
        )

    clean_stem = _clean_segment(stem).strip("-_") or "upload"
    clean_ext = _clean_segment(ext)
    if len(clean_stem) + len(clean_ext) + (1 if clean_ext else 0) > 96:
        clean_stem = clean_stem[: 96 - len(clean_ext) - 1] if clean_ext else clean_stem[:96]
    safe = f"{clean_stem}.{clean_ext}" if clean_ext else clean_stem
    target_dir = storage.data_root() / "registry_uploads"
    target_dir.mkdir(parents=True, exist_ok=True)
    return target_dir / (f"{asset_id}_{safe}")
