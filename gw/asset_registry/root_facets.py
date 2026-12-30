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

"""根目录路径状态缓存、快照缓存与 Facet 三级代际缓存。"""

from __future__ import annotations

import copy
import json
import os
import threading
import time
from concurrent.futures import Future
from pathlib import Path

from gw.asset_registry.index_roots import (
    _normalize_relative_folder_parts,
    _path_key_within_any,
    _root_group_path_keys,
    _roots,
)
from gw.core import storage
from gw.core.errors import CleanroomException

ROOT_FACETS_CACHE_TTL_SECONDS = 2.0
_ROOT_FACETS_CACHE_LOCK = threading.Lock()
_ROOT_FACETS_CACHE = {"key": None, "value": None, "expires_at": 0.0}
ROOT_FACETS_PATH_STATE_CACHE_TTL_SECONDS = ROOT_FACETS_CACHE_TTL_SECONDS
ROOT_FACETS_PATH_STATE_SLOW_PROBE_THRESHOLD_SECONDS = 0.005
_ROOT_FACETS_PATH_STATE_CACHE_LOCK = threading.Lock()
_ROOT_FACETS_PATH_STATE_CACHE = {}
ROOT_FACETS_RESULT_CACHE_TTL_SECONDS = 5.0
ROOT_FACETS_RESULT_CACHE_MAX_ENTRIES = 64
_ROOT_FACETS_RESULT_CACHE_LOCK = threading.Lock()
_ROOT_FACETS_RESULT_CACHE = {}
_ROOT_FACETS_RESULT_INFLIGHT = {}
_ROOT_FACETS_CACHE_GENERATION = 0


class _RootFacetsCacheInvalidated(Exception):
    """通知旧代际的 single-flight 等待者重新读取当前快照。"""


def invalidate_root_facets_cache() -> None:
    """在移出、恢复、注销来源或清除后主动失效来源根缓存。"""
    with _ROOT_FACETS_CACHE_LOCK:
        _ROOT_FACETS_CACHE["key"] = None
        _ROOT_FACETS_CACHE["value"] = None
        _ROOT_FACETS_CACHE["expires_at"] = 0.0
    with _ROOT_FACETS_PATH_STATE_CACHE_LOCK:
        _ROOT_FACETS_PATH_STATE_CACHE.clear()
    with _ROOT_FACETS_RESULT_CACHE_LOCK:
        global _ROOT_FACETS_CACHE_GENERATION
        _ROOT_FACETS_CACHE_GENERATION += 1
        _ROOT_FACETS_RESULT_CACHE.clear()
        flights = tuple(_ROOT_FACETS_RESULT_INFLIGHT.values())
        _ROOT_FACETS_RESULT_INFLIGHT.clear()
        for flight in flights:
            if not flight.done():
                flight.set_exception(_RootFacetsCacheInvalidated())


def _path_stat_signature(raw_path: str):
    """目录出现/消失或内容变化时的轻量签名；只 stat，不做有界挂载探测。"""
    try:
        info = Path(raw_path).stat()
    except OSError:
        return None
    return (info.st_mtime_ns, info.st_size)


def _is_remote_root_path(raw_path: str) -> bool:
    """识别 UNC 与 Windows 映射网络盘；其它平台由慢 stat 检测远程挂载。"""
    if raw_path.startswith(("\\\\", "//")):
        return True
    if os.name != "nt":
        return False
    drive, _ = os.path.splitdrive(raw_path)
    if len(drive) != 2 or drive[1] != ":":
        return False
    try:
        import ctypes

        return ctypes.windll.kernel32.GetDriveTypeW(f"{drive}\\") == 4
    except (AttributeError, OSError, ValueError):
        return False


def _cached_root_path_state(paths):
    """仅缓存远程或慢路径状态，本地目录变化继续在每次读取时检查。"""
    with _ROOT_FACETS_PATH_STATE_CACHE_LOCK:
        now = time.monotonic()
        cached = _ROOT_FACETS_PATH_STATE_CACHE
        remote_paths = {item for item in paths if _is_remote_root_path(item)}
        path_signatures = {}
        paths_to_probe = []
        for item in paths:
            cached_item = cached.get(item)
            if cached_item is not None and now < cached_item[1]:
                path_signatures[item] = cached_item[0]
            else:
                cached.pop(item, None)
                paths_to_probe.append(item)

        if paths_to_probe:
            def probe_paths():
                probed = []
                for item in paths_to_probe:
                    started_at = time.perf_counter()
                    signature = _path_stat_signature(item)
                    elapsed = time.perf_counter() - started_at
                    probed.append((item, signature, elapsed))
                return tuple(probed)

            probed_paths = storage._run_bounded_mount_call(
                probe_paths, storage.MOUNT_PROBE_TIMEOUT_SECONDS
            )
            if probed_paths is None:
                for item in paths_to_probe:
                    path_signatures[item] = "unknown"
                    if item in remote_paths:
                        cached[item] = (
                            "unknown",
                            time.monotonic() + ROOT_FACETS_PATH_STATE_CACHE_TTL_SECONDS,
                        )
            else:
                cache_expires_at = (
                    time.monotonic() + ROOT_FACETS_PATH_STATE_CACHE_TTL_SECONDS
                )
                for item, signature, elapsed in probed_paths:
                    path_signatures[item] = signature
                    if (
                        item in remote_paths
                        or elapsed >= ROOT_FACETS_PATH_STATE_SLOW_PROBE_THRESHOLD_SECONDS
                    ):
                        cached[item] = (signature, cache_expires_at)

        while len(cached) > 128:
            cached.pop(next(iter(cached)))
        return tuple((item, path_signatures[item]) for item in paths)


def _root_facets_cache_key():
    """缓存失效键：配置 revision、运行时数据根与目录状态任一变化即失效。

    目录被外部 rename / mkdir 不会改动任何配置 revision，但会改变来源可用性。
    因此把所有相关路径的 stat 签名放进键；用一次有界调用收口，避免不可达网络盘
    把 facet 请求卡死。超时或探测槽占满时退化为 ``unknown``，由短 TTL 兜底。
    """
    from gw.asset_registry import repository as repo
    from gw.settings.service import default_storage_settings_service

    roots_state = storage._allowed_roots_state()
    settings_state = default_storage_settings_service._state.read()
    registry_snapshot = repo.readonly_registry_snapshot()
    bound_aliases = registry_snapshot.get("root_aliases", {})
    purging_roots = registry_snapshot.get("purging_roots", {})

    paths = [str(record.get("path") or "") for record in roots_state.get("roots", [])]
    paths.extend(
        str(entry.get("path") or "")
        for entry in (settings_state.get("extra_local_entries") or [])
    )
    paths.extend(
        str(value or "") for value in (settings_state.get("dirs") or {}).values()
    )
    if isinstance(bound_aliases, dict):
        for bound in bound_aliases.values():
            if isinstance(bound, dict):
                paths.extend(str(item) for item in (bound.get("aliases") or []))
    paths.extend(
        item
        for item in (os.environ.get("GW_ALLOWED_ROOTS") or "").split(os.pathsep)
        if item
    )
    unique_paths = sorted({item for item in paths if item})
    path_state = _cached_root_path_state(tuple(unique_paths))

    return (
        str(storage.data_root()),
        int(roots_state.get("revision", 1)),
        json.dumps(
            [
                (str(item.get("id") or ""), str(item.get("path") or ""), bool(item.get("active")))
                for item in roots_state.get("roots", [])
            ],
            ensure_ascii=False,
        ),
        int(settings_state.get("revision", 1)),
        json.dumps(settings_state, sort_keys=True, ensure_ascii=False, default=str),
        json.dumps(bound_aliases, sort_keys=True, ensure_ascii=False, default=str),
        json.dumps(purging_roots, sort_keys=True, ensure_ascii=False, default=str),
        path_state,
    )


def _cached_root_snapshot():
    """返回 ``(aliases, alias_status)``；命中缓存时不做任何磁盘探测。"""
    with _ROOT_FACETS_CACHE_LOCK:
        # 键计算也收在锁内：并发下只算一次，避免多条请求因探测槽争用得到
        # 不一致的路径状态签名而同时 miss（惊群）。
        key = _root_facets_cache_key()
        now = time.monotonic()
        cached = _ROOT_FACETS_CACHE
        if (
            cached["value"] is not None
            and cached["key"] == key
            and now < cached["expires_at"]
        ):
            return cached["value"]
        # single-flight：miss 时只算一次，并发请求复用同一份结果，避免抢光探测槽。
        _, aliases = _roots()
        alias_status = {}
        for source_id, alias in sorted(aliases.items()):
            if (
                str(alias.get("availability") or "available") == "invalid"
                or alias.get("root") is None
            ):
                continue
            path = (
                Path(alias["scan_path"])
                if alias.get("scan_path") is not None
                else alias["root"].joinpath(*Path(alias.get("prefix") or ".").parts)
            )
            status = storage.probe_mount(str(path))
            alias_status[source_id] = {
                "availability": "available" if status["available"] else "offline",
                "availability_reason": str(status["reason"] or ""),
                "availability_message": str(status["message"] or ""),
            }
        value = (aliases, alias_status)
        _ROOT_FACETS_CACHE.update(
            key=key,
            value=value,
            expires_at=time.monotonic() + ROOT_FACETS_CACHE_TTL_SECONDS,
        )
        return value


def root_identity_path_keys(root_id: str) -> list[str]:
    """返回指定挂载根及 别名身份组的路径键；未知身份失败关闭。"""
    identity = str(root_id or "").strip()
    if not identity:
        raise CleanroomException(400, "INVALID_REQUEST", "挂载根身份不能为空")
    aliases, _ = _cached_root_snapshot()
    facet = next(
        (
            item for item in root_facets()
            if identity in {str(item.get("id") or ""), *(str(v) for v in item.get("aliases") or [])}
        ),
        None,
    )
    if facet is None:
        raise CleanroomException(404, "ROOT_NOT_FOUND", "素材来源根不存在")
    member_ids = {str(facet.get("id") or ""), *(str(v) for v in facet.get("aliases") or [])}
    keys = sorted(_root_group_path_keys(member_ids, aliases))
    if not keys:
        raise CleanroomException(409, "MOUNT_ROOT_PATH_UNAVAILABLE", "素材来源根没有可用的保存路径")
    return keys


def folder_identity_path_keys(root_id: str, folder_path: str | None = None) -> list[str]:
    """返回指定挂载根或根内子文件夹及 别名身份组的规范路径键。"""
    parts = _normalize_relative_folder_parts(folder_path)
    if not parts:
        return root_identity_path_keys(root_id)
    identity = str(root_id or "").strip()
    if not identity:
        raise CleanroomException(400, "INVALID_REQUEST", "挂载根身份不能为空")
    aliases, _ = _cached_root_snapshot()
    facet = next(
        (
            item for item in root_facets()
            if identity in {str(item.get("id") or ""), *(str(v) for v in item.get("aliases") or [])}
        ),
        None,
    )
    if facet is None:
        raise CleanroomException(404, "ROOT_NOT_FOUND", "素材来源根不存在")
    member_ids = {str(facet.get("id") or ""), *(str(v) for v in facet.get("aliases") or [])}
    keys: set[str] = set()
    for member_id in member_ids:
        alias = aliases.get(member_id) if isinstance(aliases, dict) else None
        physical_root = alias.get("root") if isinstance(alias, dict) else None
        if physical_root is None:
            continue
        prefix = str(alias.get("prefix") or "")
        base = physical_root.joinpath(*Path(prefix).parts) if prefix else physical_root
        target = base.joinpath(*parts)
        try:
            keys.add(storage.directory_path_key(str(target)))
        except CleanroomException:
            continue
    if not keys:
        raise CleanroomException(409, "MOUNT_ROOT_PATH_UNAVAILABLE", "素材来源根没有可用的保存路径")
    return sorted(keys)


def asset_path_key(asset, aliases=None):
    """由已索引资产的根身份和规范相对路径还原比较键，不依赖在线文件。"""
    if not isinstance(asset, dict):
        return ""
    explicit = str(asset.get("path") or "")
    if explicit:
        try:
            return storage.directory_path_key(explicit)
        except CleanroomException:
            pass
    if aliases is None:
        aliases, _ = _cached_root_snapshot()
    root_id = str(asset.get("root_id") or "")
    alias = aliases.get(root_id) if isinstance(aliases, dict) else None
    root = alias.get("root") if isinstance(alias, dict) else None
    if root is None:
        return ""
    relative = str(asset.get("canonical_relpath") or asset.get("relative_path") or "")
    if not relative:
        return ""
    try:
        physical = Path(root).joinpath(*Path(relative.replace("\\", "/")).parts)
        return storage.directory_path_key(str(physical))
    except (CleanroomException, OSError, ValueError):
        return ""


def asset_hidden_by_mounted_root(asset, hidden_root_keys, aliases=None):
    """按规范物理路径判断资产是否落在隐藏挂载根或其后代中。"""
    if not hidden_root_keys:
        return False
    path_key = asset_path_key(asset, aliases)
    return bool(path_key and _path_key_within_any(path_key, hidden_root_keys))


def _root_facets_result_cache_key(raw=None):
    """构造不探测挂载点的完整 facet 缓存键；授权版本未知时关闭结果缓存。"""
    from gw.asset_registry import repository as repo
    from gw.core.asset_visibility import asset_owner_key, current_auth_context
    from gw.projects_hub.service import default_projects_service
    from gw.settings.service import default_storage_settings_service

    context = current_auth_context.get()
    if context is None:
        return None
    try:
        owner_key = asset_owner_key(context)
        role = str(getattr(context, "role", "") or "")
        if not owner_key or not role:
            return None
        registry = raw if raw is not None else repo.readonly_registry_snapshot()
        registry_revision = registry.get("revision")
        storage_snapshot = default_storage_settings_service.get_snapshot()
        storage_revision = getattr(storage_snapshot, "revision", None)
        roots_state = storage._allowed_roots_state()
        roots_revision = roots_state.get("revision")
        with default_projects_service._operation() as (_, project_state, __):
            authorization_revision = project_state.get("revision")
        revisions = (registry_revision, storage_revision, roots_revision, authorization_revision)
        if any(type(value) is not int or value < 0 for value in revisions):
            return None
        return (registry_revision, storage_revision, roots_revision, owner_key, role, authorization_revision)
    except Exception:
        # 未能证明主体、配置或项目授权版本时，逐请求计算以保持权限新鲜度。
        return None


def _root_facets_complete_cache_key(raw=None):
    """附加现有来源快照键，隔离外部路径变化与相同 revision 的测试沙盒。"""
    result_key = _root_facets_result_cache_key(raw)
    if result_key is None:
        return None
    # GW_ALLOWED_ROOTS、运行数据根以及根目录 stat 状态不一定递增业务 revision；
    # 复用已有有界来源键，避免跨沙盒复用旧 roots / availability 快照。
    return (*result_key, _root_facets_cache_key())


def root_facets():
    """返回完整来源 facet 快照；5 秒内按版本与主体隔离并 single-flight。"""
    from gw.asset_registry import repository as repo

    while True:
        with _ROOT_FACETS_RESULT_CACHE_LOCK:
            generation = _ROOT_FACETS_CACHE_GENERATION
        raw = repo.readonly_registry_snapshot()
        cache_key = _root_facets_complete_cache_key(raw)
        if cache_key is None:
            with _ROOT_FACETS_RESULT_CACHE_LOCK:
                if generation != _ROOT_FACETS_CACHE_GENERATION:
                    continue
            return _root_facets_uncached(raw)

        flight_key = (generation, cache_key)
        now = time.monotonic()
        with _ROOT_FACETS_RESULT_CACHE_LOCK:
            if generation != _ROOT_FACETS_CACHE_GENERATION:
                continue
            cached = _ROOT_FACETS_RESULT_CACHE.get(cache_key)
            if cached is not None:
                if now < cached[0]:
                    return copy.deepcopy(cached[1])
                _ROOT_FACETS_RESULT_CACHE.pop(cache_key, None)
            flight = _ROOT_FACETS_RESULT_INFLIGHT.get(flight_key)
            owner = flight is None
            if owner:
                flight = Future()
                _ROOT_FACETS_RESULT_INFLIGHT[flight_key] = flight

        if not owner:
            try:
                value = flight.result()
            except _RootFacetsCacheInvalidated:
                continue
            with _ROOT_FACETS_RESULT_CACHE_LOCK:
                if generation != _ROOT_FACETS_CACHE_GENERATION:
                    continue
            return copy.deepcopy(value)

        try:
            value = _root_facets_uncached(raw)
            verified_raw = repo.readonly_registry_snapshot()
            verified_key = _root_facets_complete_cache_key(verified_raw)
            with _ROOT_FACETS_RESULT_CACHE_LOCK:
                if generation != _ROOT_FACETS_CACHE_GENERATION or verified_key != cache_key:
                    if _ROOT_FACETS_RESULT_INFLIGHT.get(flight_key) is flight:
                        _ROOT_FACETS_RESULT_INFLIGHT.pop(flight_key, None)
                    if not flight.done():
                        flight.set_exception(_RootFacetsCacheInvalidated())
                    continue
                _ROOT_FACETS_RESULT_CACHE[cache_key] = (
                    time.monotonic() + ROOT_FACETS_RESULT_CACHE_TTL_SECONDS,
                    copy.deepcopy(value),
                )
                while len(_ROOT_FACETS_RESULT_CACHE) > ROOT_FACETS_RESULT_CACHE_MAX_ENTRIES:
                    _ROOT_FACETS_RESULT_CACHE.pop(next(iter(_ROOT_FACETS_RESULT_CACHE)))
                if _ROOT_FACETS_RESULT_INFLIGHT.get(flight_key) is flight:
                    _ROOT_FACETS_RESULT_INFLIGHT.pop(flight_key, None)
                if not flight.done():
                    flight.set_result(value)
            return copy.deepcopy(value)
        except BaseException as exc:
            with _ROOT_FACETS_RESULT_CACHE_LOCK:
                if _ROOT_FACETS_RESULT_INFLIGHT.get(flight_key) is flight:
                    _ROOT_FACETS_RESULT_INFLIGHT.pop(flight_key, None)
                if not flight.done():
                    flight.set_exception(exc)
            raise


def _group_root_aliases(aliases: dict) -> tuple[dict[tuple, dict], dict[str, tuple]]:
    groups: dict[tuple, dict] = {}
    identity_group: dict[str, tuple] = {}
    for source_id, alias in sorted(aliases.items()):
        physical_root = alias.get("root")
        group_key = None
        if physical_root is not None:
            prefix = str(alias.get("prefix") or "")
            physical = physical_root.joinpath(*Path(prefix).parts) if prefix else physical_root
            try:
                group_key = ("p", storage.physical_path_key(str(physical)))
            except CleanroomException:
                group_key = None
        if group_key is None:
            group_key = ("i", source_id)
        group = groups.setdefault(group_key, {"ids": []})
        group["ids"].append(source_id)
        identity_group[source_id] = group_key
    return groups, identity_group


def _count_facet_assets(raw: dict, aliases: dict, identity_group: dict[str, tuple], repo) -> tuple[dict, dict]:
    root_map = {
        rid: entry["root"]
        for rid, entry in aliases.items()
        if entry.get("root") is not None and str(entry.get("root_id") or "") == rid
    }
    counts_by_identity: dict[str, int] = {}
    counts_by_group: dict[tuple, int] = {}
    seen_by_group: dict[tuple, set] = {}
    for asset in raw["assets"].values():
        if not repo._visible(asset):
            continue
        source_id = str(asset.get("storage_root_id") or asset.get("root_id") or "")
        if not source_id:
            continue
        counts_by_identity[source_id] = counts_by_identity.get(source_id, 0) + 1
        group_key = identity_group.get(source_id)
        if group_key is None:
            continue
        relpath = str(asset.get("canonical_relpath") or "")
        asset_root = root_map.get(str(asset.get("root_id") or ""))
        if asset_root is not None and relpath:
            physical = asset_root.joinpath(*Path(relpath).parts)
            try:
                dedup_key = ("p", storage.physical_path_key(str(physical)))
            except CleanroomException:
                dedup_key = ("f", str(asset.get("asset_id") or ""))
        else:
            dedup_key = ("f", str(asset.get("asset_id") or ""))
        seen = seen_by_group.setdefault(group_key, set())
        if dedup_key in seen:
            continue
        seen.add(dedup_key)
        counts_by_group[group_key] = counts_by_group.get(group_key, 0) + 1
    return counts_by_identity, counts_by_group


def _build_group_facet(group_key, group, aliases, alias_status, counts_by_group, hidden_root_keys) -> tuple[str, dict]:
    availability_rank = {"removed": 0, "invalid": 1, "offline": 2, "available": 3}
    ids = group["ids"]
    registered = [
        sid for sid in ids
        if str(aliases[sid].get("storage_root_id") or "") == sid
        and str(aliases[sid].get("root_id") or "") != sid
    ]
    primary = registered[0] if registered else ids[0]
    best_rank = None
    best = ("available", "", "")
    for sid in ids:
        alias = aliases[sid]
        status = alias_status.get(sid)
        availability = str(status["availability"]) if status else str(alias.get("availability") or "available")
        reason = str(alias.get("availability_reason") or "")
        message = str(alias.get("availability_message") or "")
        rank = availability_rank.get(availability, 1)
        if best_rank is None or rank < best_rank:
            best_rank = rank
            best = (availability, reason, message)
    name = ""
    for sid in ids:
        alias = aliases[sid]
        if str(alias.get("storage_root_id") or "") == sid and str(alias.get("root_id") or "") != sid:
            name = str(alias.get("name") or "")
            break
    if not name:
        name = str(aliases[ids[0]].get("name") or "")
    return primary, {
        "id": primary,
        "name": name,
        "count": counts_by_group.get(group_key, 0),
        "availability": best[0],
        "availability_reason": best[1],
        "availability_message": best[2],
        "aliases": list(ids),
        "assets_hidden": any(
            _path_key_within_any(path_key, hidden_root_keys)
            for path_key in _root_group_path_keys(ids, aliases)
        ),
    }


def _root_facets_uncached(raw=None):
    """返回可筛选来源及资产数，不暴露服务器绝对路径。"""
    from gw.asset_registry import repository as repo
    from gw.settings.service import default_storage_settings_service

    try:
        aliases, alias_status = _cached_root_snapshot()
    except CleanroomException:
        return []
    hidden_root_keys = getattr(default_storage_settings_service.get_snapshot(), "hidden_asset_root_keys", [])
    raw = raw if raw is not None else repo.readonly_registry_snapshot()
    groups, identity_group = _group_root_aliases(aliases)
    counts_by_identity, counts_by_group = _count_facet_assets(raw, aliases, identity_group, repo)
    facets = {}
    for group_key, group in groups.items():
        primary, facet = _build_group_facet(group_key, group, aliases, alias_status, counts_by_group, hidden_root_keys)
        facets[primary] = facet
    removed_root_ids = {
        str(record.get("id") or "")
        for record in storage._allowed_roots_state().get("roots", [])
        if not record.get("active")
    }
    for source_id, count in counts_by_identity.items():
        if source_id in removed_root_ids and source_id not in facets:
            facets[source_id] = {
                "id": source_id, "name": source_id, "count": count,
                "availability": "removed", "availability_reason": "MOUNT_ROOT_REMOVED",
                "availability_message": "允许根已移除；已有索引与源文件保留",
                "assets_hidden": any(
                    _path_key_within_any(path_key, hidden_root_keys)
                    for path_key in _root_group_path_keys({source_id}, aliases)
                ),
            }
    return sorted(facets.values(), key=lambda item: item["id"])
