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

"""允许根目录枚举、配置指纹、离线别名恢复与路径显隐身份键。"""

from __future__ import annotations

from contextlib import suppress
from pathlib import Path

from gw.asset_registry.index_state_store import TERMINAL, _digest, _error
from gw.core import storage
from gw.core.errors import CleanroomException


def _root_configuration_fingerprint(aliases):
    """只对来源身份配置做指纹；挂载可达性属于运行时状态。"""
    volatile = {"availability", "availability_reason", "availability_message", "alias_candidates"}
    stable = {
        source_id: str(
            {key: value for key, value in alias.items() if key not in volatile}
        )
        for source_id, alias in sorted(aliases.items())
    }
    return _digest(stable)


def _legacy_root_configuration_fingerprint(aliases):
    """读取升级前已入队任务使用的指纹格式。"""
    return _digest({key: str(value) for key, value in sorted(aliases.items())})


def _normalize_root_snapshot(value):
    """兼容历史三元组缓存值，统一成 (指纹, 旧指纹, 根别名, 阻断 ID) 四元组。"""
    if len(value) == 4:
        return value
    fingerprint, legacy_fingerprint, canonical = value
    return fingerprint, legacy_fingerprint, canonical, set()


def _restore_matching_removed_root(candidate_path: str) -> bool:
    """若目标目录命中已移除允许根（active=False），自动调用 restore_root 恢复。"""
    from gw.settings.models import StorageAllowedRootDeleteRequest
    from gw.settings.service import default_storage_allowed_roots_service

    root_state = default_storage_allowed_roots_service._state.read()
    candidate = Path(candidate_path)
    matched = None
    matched_depth = -1
    for record in root_state.get("roots", []):
        if record.get("active") or not record.get("path"):
            continue
        try:
            candidate.relative_to(Path(record["path"]))
        except ValueError:
            continue
        depth = len(Path(record["path"]).parts)
        if depth > matched_depth:
            matched = record
            matched_depth = depth
    if matched is None:
        return False
    root_snapshot = default_storage_allowed_roots_service.get_snapshot()
    default_storage_allowed_roots_service.restore_root(
        str(matched.get("id") or ""),
        StorageAllowedRootDeleteRequest(expected_version=root_snapshot.revision),
    )
    return True


def _is_builtin_invalid_local_alias(source_id: str, alias: dict) -> bool:
    """判断是否为未配置绝对目录路径的内置 local 占位别名。"""
    return (
        source_id == "local"
        and alias.get("storage_root_id") == "local"
        and alias.get("root") is None
        and alias.get("availability") == "invalid"
        and alias.get("availability_reason") == "MOUNT_NOT_FOUND"
    )


def _probe_allowed_roots(roots: list[Path]):
    canonical: dict[str, Path] = {}
    root_statuses: dict[str, dict] = {}
    root_resolutions: dict[str, Path | None] = {}
    for root in roots:
        root_id = storage.root_identity_id(root)
        status = storage.probe_mount(str(root))
        resolved_root = storage.resolve_mount_path(str(root)) if status["available"] else None
        if status["available"] and resolved_root is None:
            status = {
                "available": False,
                "reason": "MOUNT_OFFLINE",
                "message": "允许根路径解析检查超时，目录暂时离线",
            }
        path_key = storage.directory_path_key(str(root))
        root_statuses[path_key] = status
        root_resolutions[path_key] = resolved_root
        if root_id not in canonical or (
            not root_statuses[storage.directory_path_key(str(canonical[root_id]))]["available"]
            and status["available"]
        ):
            canonical[root_id] = root
    aliases: dict[str, dict] = {}
    for root_id, root in canonical.items():
        status = root_statuses[storage.directory_path_key(str(root))]
        aliases[root_id] = {
            "root_id": root_id,
            "root": root,
            "prefix": "",
            "storage_root_id": root_id,
            "name": root.name or root_id,
            "availability": "available" if status["available"] else "offline",
            "availability_reason": str(status["reason"] or ""),
            "availability_message": str(status["message"] or ""),
        }
    return canonical, aliases, root_resolutions


def _record_unavailable_library(
    source_id, item, path, status, roots, canonical, aliases, registered_locations
):
    matches = []
    for allowed_root in roots:
        try:
            relative = path.relative_to(allowed_root)
        except ValueError:
            continue
        matches.append((allowed_root, relative))
    if matches:
        root_path, relative = max(matches, key=lambda match: len(match[0].parts))
        root_id = storage.root_identity_id(root_path)
        prefix = "" if str(relative) == "." else relative.as_posix()
        aliases[source_id] = {
            "root_id": root_id,
            "root": canonical[root_id],
            "prefix": prefix,
            "storage_root_id": source_id,
            "name": str(item.get("name") or source_id),
            "availability": "offline",
            "availability_reason": str(status["reason"] or "MOUNT_OFFLINE"),
            "availability_message": str(status["message"] or "目录暂时不可访问"),
        }
        registered_locations[source_id] = {"root_id": root_id, "prefix": prefix, "available": False}
        return
    aliases[source_id] = {
        "root_id": source_id,
        "root": None,
        "prefix": "",
        "storage_root_id": source_id,
        "name": str(item.get("name") or source_id),
        "availability": "offline",
        "availability_reason": str(status["reason"] or "MOUNT_OFFLINE"),
        "availability_message": str(status["message"] or "目录暂时不可访问"),
    }


def _find_removed_root_match(path: Path, removed_roots: list[dict]):
    for record in removed_roots:
        try:
            relative = path.relative_to(Path(record["path"]))
        except (OSError, RuntimeError, ValueError):
            continue
        return record, relative
    return None


def _register_local_library_alias(
    item, roots, canonical, root_resolutions, removed_roots, aliases, registered_locations
):
    source_id = str(item.get("id") or "")
    raw_path = str(item.get("path") or "")
    path = Path(raw_path)
    if not source_id:
        return
    if not raw_path or not path.is_absolute():
        aliases[source_id] = {
            "root_id": source_id, "root": None, "prefix": "", "storage_root_id": source_id,
            "name": str(item.get("name") or source_id), "availability": "invalid",
            "availability_reason": "MOUNT_NOT_FOUND", "availability_message": "素材来源没有有效的绝对目录路径",
        }
        return
    removed = _find_removed_root_match(path, removed_roots)
    if removed is not None:
        record, relative = removed
        root_id = str(record.get("id") or source_id)
        prefix = "" if str(relative) == "." else relative.as_posix()
        aliases[source_id] = {
            "root_id": root_id, "root": None, "prefix": prefix, "storage_root_id": source_id,
            "name": str(item.get("name") or source_id), "availability": "removed",
            "availability_reason": "MOUNT_ROOT_REMOVED", "availability_message": "允许根已移除；已有索引与源文件保留",
        }
        registered_locations[source_id] = {"root_id": root_id, "prefix": prefix, "available": False}
        return
    status = storage.probe_mount(raw_path)
    if not status["available"]:
        _record_unavailable_library(source_id, item, path, status, roots, canonical, aliases, registered_locations)
        return
    resolved = storage.resolve_mount_path(raw_path)
    if resolved is None:
        _record_unavailable_library(
            source_id, item, path,
            {"reason": "MOUNT_OFFLINE", "message": "素材目录路径解析检查超时，目录暂时离线"},
            roots, canonical, aliases, registered_locations,
        )
        return
    matches = []
    for allowed_root in roots:
        root_resolved = root_resolutions.get(storage.directory_path_key(str(allowed_root)))
        if root_resolved is None:
            continue
        try:
            relative = resolved.relative_to(root_resolved)
        except ValueError:
            continue
        matches.append((allowed_root, relative))
    if not matches:
        suggestions = storage.mount_alias_candidates(raw_path, roots)
        aliases[source_id] = {
            "root_id": source_id, "root": None, "prefix": "", "storage_root_id": source_id,
            "name": str(item.get("name") or source_id), "availability": "invalid",
            "availability_reason": "MOUNT_ALIAS_UNCONFIRMED" if suggestions else "MOUNT_OUTSIDE_ALLOWED_ROOTS",
            "availability_message": "该路径可能是允许根的映射盘或 UNC 别名，尚未确认" if suggestions else "该素材来源不在已授权的允许根内",
            "alias_candidates": suggestions,
        }
        return
    root_path, relative = max(matches, key=lambda match: len(match[0].parts))
    root_id = storage.root_identity_id(root_path)
    root = canonical[root_id]
    prefix = "" if str(relative) == "." else relative.as_posix()
    alias_record = {
        "root_id": root_id, "root": root, "prefix": prefix, "storage_root_id": source_id,
        "name": str(item.get("name") or source_id),
        "availability": "available" if status["available"] else "offline",
        "availability_reason": str(status["reason"] or ""),
        "availability_message": str(status["message"] or ""),
    }
    if storage.directory_path_key(str(root_path)) != storage.directory_path_key(str(root)):
        alias_record["scan_path"] = resolved
    aliases[source_id] = alias_record
    registered_locations[source_id] = {"root_id": root_id, "prefix": prefix, "available": bool(status["available"])}


def _match_bound_offline_alias(source_id, item, registered, bound, roots, canonical, aliases):
    bound_root_id = str(bound.get("root_id") or "") if isinstance(bound, dict) else ""
    paths = bound.get("aliases", []) if isinstance(bound, dict) else []
    if not bound_root_id or not isinstance(paths, list):
        return
    for raw_alias_path in sorted(str(value) for value in paths if value):
        try:
            alias_path = Path(raw_alias_path).resolve(strict=True)
        except (OSError, RuntimeError, ValueError):
            continue
        if not storage.probe_mount(str(alias_path))["available"]:
            continue
        if registered is not None:
            if bound_root_id != registered["root_id"] or not isinstance(bound.get("canonical_relpath"), str):
                continue
            try:
                raw_expected = registered["prefix"]
                expected_prefix = (
                    storage.canonical_relpath(raw_expected) if raw_expected else ""
                )
                raw_confirmed = bound["canonical_relpath"]
                confirmed_prefix = (
                    storage.canonical_relpath(raw_confirmed) if raw_confirmed else ""
                )
            except CleanroomException:
                continue
            root = canonical.get(bound_root_id)
            if confirmed_prefix != expected_prefix or root is None:
                continue
            aliases[source_id] = {
                "root_id": bound_root_id, "root": root, "prefix": registered["prefix"],
                "scan_path": alias_path, "storage_root_id": source_id, "name": str(item.get("name") or source_id),
            }
            return
        matches = []
        for allowed_root in roots:
            try:
                relative = alias_path.relative_to(allowed_root.resolve())
            except (OSError, RuntimeError, ValueError):
                continue
            matches.append((allowed_root, relative))
        if not matches:
            continue
        root, relative = max(matches, key=lambda match: len(match[0].parts))
        existing_root = canonical.get(bound_root_id)
        if existing_root is None or not existing_root.is_dir():
            canonical[bound_root_id] = root
        aliases[source_id] = {
            "root_id": bound_root_id, "root": root,
            "prefix": "" if str(relative) == "." else relative.as_posix(),
            "storage_root_id": source_id, "name": str(item.get("name") or source_id),
        }
        return


def _roots():
    """解析允许根与来源别名；每个别名保存其根 ID、相对前缀和筛选 ID。"""
    from gw.asset_registry import repository as repo
    from gw.settings.service import default_storage_settings_service

    purging_ids, purging_keys = repo._purging_root_ids_and_keys()
    roots = [
        root
        for root in storage.allowed_roots()
        if storage.root_identity_id(root) not in purging_ids
        and not repo._path_within_any_key(root, purging_keys)
    ]
    canonical, aliases, root_resolutions = _probe_allowed_roots(roots)
    registered_locations: dict[str, dict] = {}
    local_libraries = default_storage_settings_service.get_snapshot().local_libraries
    removed_roots = [
        record
        for record in storage._allowed_roots_state().get("roots", [])
        if not record.get("active") and record.get("path")
    ]
    for item in local_libraries:
        _register_local_library_alias(
            item, roots, canonical, root_resolutions, removed_roots, aliases, registered_locations
        )
    if not roots and not local_libraries:
        _error(503, "INDEX_SOURCE_NOT_AVAILABLE", "未配置允许根目录", data_status="not_integrated", unavailable=True)
    bound_aliases = repo.readonly_registry_snapshot().get("root_aliases", {})
    for item in local_libraries:
        source_id = str(item.get("id") or "")
        if not source_id:
            continue
        registered = registered_locations.get(source_id)
        if source_id in aliases and (registered is None or registered["available"]):
            continue
        _match_bound_offline_alias(source_id, item, registered, bound_aliases.get(source_id), roots, canonical, aliases)
    return canonical, aliases


def _alias_mount_path(alias, source_id, local_paths, allowed_paths):
    """从来源别名或持久登记中取路径；离线时仍保留其已保存目录。"""
    if isinstance(alias, dict) and alias.get("root") is not None:
        root = Path(alias["root"])
        prefix = str(alias.get("prefix") or "")
        return root.joinpath(*Path(prefix).parts) if prefix else root
    if source_id in local_paths:
        return Path(local_paths[source_id])
    if source_id in allowed_paths:
        return Path(allowed_paths[source_id])
    return None


def _root_group_path_keys(member_ids, aliases):
    """归一化身份组的挂载路径，包含离线登记和已确认路径别名。"""
    from gw.settings.service import default_storage_settings_service

    settings = default_storage_settings_service.get_snapshot()
    local_paths = {
        str(item.get("id") or ""): str(item.get("path") or "")
        for item in settings.local_libraries
        if item.get("id") and item.get("path")
    }
    allowed_paths = {}
    for record in storage._allowed_roots_state().get("roots", []):
        path = str(record.get("path") or "")
        if not path:
            continue
        for identity in {str(record.get("id") or ""), *(str(v) for v in record.get("aliases") or [])}:
            if identity:
                allowed_paths[identity] = path
    keys = set()
    for member_id in member_ids:
        alias = aliases.get(str(member_id)) if isinstance(aliases, dict) else None
        path = _alias_mount_path(alias, str(member_id), local_paths, allowed_paths)
        if path is None:
            continue
        try:
            keys.add(storage.directory_path_key(str(path)))
        except CleanroomException:
            continue
        # Confirmed mount aliases are physical paths in the same identity group.
        if isinstance(alias, dict):
            scan_path = alias.get("scan_path")
            if scan_path:
                with suppress(CleanroomException):
                    keys.add(storage.directory_path_key(str(scan_path)))
    return keys


def _normalize_relative_folder_parts(folder_path: str | None) -> tuple[str, ...]:
    """校验并拆解挂载根内的相对文件夹路径，拒绝绝对路径与 .. 越界段。"""
    raw = str(folder_path or "").strip()
    if not raw or raw == "__root__":
        return ()
    normalized = raw.replace("\\", "/").strip("/")
    if not normalized:
        return ()
    if normalized.startswith("/") or (len(normalized) >= 2 and normalized[1] == ":"):
        raise CleanroomException(400, "INVALID_PATH", "文件夹路径必须是根内相对路径")
    parts = [part for part in normalized.split("/") if part and part != "."]
    if any(part == ".." for part in parts):
        raise CleanroomException(400, "INVALID_PATH", "文件夹路径包含非法上级目录段")
    return tuple(parts)


def has_strict_hidden_ancestor(candidate_keys, hidden_keys) -> bool:
    """判断候选目录是否存在处于隐藏态的严格祖先目录（不含自身）。"""
    normalized_hidden = [str(k or "").rstrip("\\/") for k in (hidden_keys or []) if str(k or "").strip()]
    for raw_cand in candidate_keys or []:
        cand = str(raw_cand or "").rstrip("\\/")
        if not cand:
            continue
        for parent in normalized_hidden:
            if cand != parent and _path_key_within_any(cand, [parent]):
                return True
    return False


def path_key_is_self_or_inherited_hidden(path_key: str, hidden_keys) -> tuple[bool, bool]:
    """返回单个目录路径键的 (self_hidden, inherited_hidden) 二元组。"""
    cand = str(path_key or "").rstrip("\\/")
    if not cand or not hidden_keys:
        return (False, False)
    normalized_hidden = [str(k or "").rstrip("\\/") for k in hidden_keys if str(k or "").strip()]
    self_hidden = cand in normalized_hidden
    inherited_hidden = any(
        cand != parent and _path_key_within_any(cand, [parent])
        for parent in normalized_hidden
    )
    return (self_hidden, inherited_hidden)


def _path_key_within_any(candidate_key, parent_keys):
    candidate = str(candidate_key or "")
    for raw_parent in parent_keys:
        parent = str(raw_parent or "").rstrip("\\/")
        if not parent:
            continue
        if candidate == parent:
            return True
        separator = "\\" if "\\" in parent else "/"
        if candidate.startswith(parent + separator):
            return True
    return False


def _path_matches_target_keys(raw_path: str, target_keys: set[str]) -> bool:
    if not raw_path or not target_keys:
        return False
    try:
        cand_key = storage.directory_path_key(str(raw_path))
    except Exception:
        return False
    for tkey in target_keys:
        if cand_key == tkey:
            return True
        prefix = tkey.rstrip("\\/")
        sep = "\\" if "\\" in tkey else "/"
        if cand_key.startswith((prefix + sep) if prefix else sep):
            return True
    return False


def _collect_cancel_matched_jobs(
    raw_data: dict, target_ids: set[str], target_keys: set[str]
) -> list[str]:
    matched_list = []
    for jid, job_item in raw_data.get("jobs", {}).items():
        if not isinstance(job_item, dict) or job_item.get("status") in TERMINAL:
            continue
        req = job_item.get("_request") or {}
        req_roots = {str(x) for x in req.get("roots") or [] if x}
        scopes = req.get("scopes") or []
        scope_ids = {
            str(scope.get(key) or "")
            for scope in scopes
            if isinstance(scope, dict)
            for key in ("root_id", "storage_root_id")
            if scope.get(key)
        }
        scope_paths = [
            str(scope.get("scan_path") or "")
            for scope in scopes
            if isinstance(scope, dict) and scope.get("scan_path")
        ]
        matched = (
            bool((req_roots | scope_ids) & target_ids)
            or bool(req.get("legacy_identity_scan_complete"))
            or any(_path_matches_target_keys(p, target_keys) for p in scope_paths)
        )
        if matched:
            matched_list.append(jid)
    return matched_list


def _resolve_submit_scopes(aliases: dict, selected) -> tuple[list[dict], list[str]]:
    """根据用户选择的来源列表校验有效性并展开去重后的扫描范围。"""
    if selected is not None and (
        not isinstance(selected, list)
        or not selected
        or len(selected) > 64
        or any(not isinstance(x, str) or x not in aliases for x in selected)
    ):
        _error(400, "INDEX_ROOT_INVALID", "来源必须为已准入的根标识")
    invalid_aliases = [
        aliases[source_id]
        for source_id in (selected or aliases.keys())
        if source_id in aliases
        and aliases[source_id].get("availability") == "invalid"
        and not (
            selected is None
            and _is_builtin_invalid_local_alias(source_id, aliases[source_id])
        )
    ]
    if invalid_aliases:
        invalid = invalid_aliases[0]
        _error(
            409,
            str(invalid.get("availability_reason") or "MOUNT_INVALID"),
            str(invalid.get("availability_message") or "索引来源路径无效"),
        )
    selected_aliases = (
        [
            alias
            for alias in aliases.values()
            if alias["storage_root_id"] == alias["root_id"]
            and alias.get("availability") not in {"invalid", "removed"}
        ]
        if selected is None
        else [
            aliases[source_id]
            for source_id in selected
            if aliases[source_id].get("availability") != "removed"
        ]
    )
    if not selected_aliases:
        _error(503, "INDEX_SOURCE_NOT_AVAILABLE", "没有可用的已登记索引来源", unavailable=True)
    scopes = [
        {
            "root_id": alias["root_id"],
            "prefix": alias["prefix"],
            "storage_root_id": alias["storage_root_id"],
            **(
                {"scan_path": str(alias["scan_path"])}
                if alias.get("scan_path") is not None
                else {}
            ),
        }
        for alias in selected_aliases
    ]
    scopes = list(
        {
            (scope["root_id"], scope["prefix"], scope["storage_root_id"]): scope
            for scope in scopes
        }.values()
    )
    root_ids = sorted({scope["root_id"] for scope in scopes})
    return scopes, root_ids
