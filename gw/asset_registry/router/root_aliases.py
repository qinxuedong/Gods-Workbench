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

"""素材注册表存储来源路径别名路由。"""

from __future__ import annotations

import logging
import os
import threading
from pathlib import Path
from typing import Any

from fastapi import APIRouter, Body, Header

from gw.asset_registry import index_jobs
from gw.asset_registry import repository as repo
from gw.asset_registry.router.common import _edit_auth, _payload, _version
from gw.core import storage
from gw.core.errors import CleanroomException
from gw.settings.service import (
    default_storage_allowed_roots_service,
    default_storage_settings_service,
)

router = APIRouter()


_LOGGER = logging.getLogger(__name__)


_ROOT_ALIAS_CONFIRM_LOCK = threading.RLock()


def _resolve_root_identity_for_path(raw_path: str) -> tuple[str, str, bool] | None:
    """为任意历史/活跃来源路径解析其真实归属物理根 (root_id, canonical_relpath, root_active)。

    严禁用子目录路径自身生成顶层 root_id；若未命中任何已登记允许根/历史物理根则返回 None。
    """
    text = str(raw_path or "").strip()
    if not text:
        return None
    try:
        normalized = storage.normalize_directory_path(text)
    except CleanroomException:
        return None

    try:
        root, prefix = storage.resolve_asset_registration_root(normalized)
        canonical = storage.canonical_relpath(prefix) if prefix else ""
        return storage.root_identity_id(root), canonical, True
    except CleanroomException:
        pass

    target_path = Path(normalized)
    try:
        resolved_target = target_path.resolve(strict=False)
    except (OSError, RuntimeError, ValueError):
        resolved_target = target_path

    matches: list[tuple[int, str, str, bool]] = []
    for root_rec in storage.storage_roots(allow_removed=True):
        rid = str(root_rec.get("root_id") or "").strip()
        if not rid:
            continue
        is_active = bool(root_rec.get("active"))
        candidates = [str(root_rec.get("path") or ""), *(str(a) for a in (root_rec.get("aliases") or []))]
        for raw_root in candidates:
            if not raw_root:
                continue
            try:
                norm_root = storage.normalize_directory_path(raw_root)
            except CleanroomException:
                continue
            root_path = Path(norm_root)
            rel_obj = None
            for cand_t, cand_r in ((target_path, root_path), (resolved_target, root_path.resolve(strict=False))):
                try:
                    rel_obj = cand_t.relative_to(cand_r)
                    break
                except (OSError, RuntimeError, ValueError):
                    continue
            if rel_obj is None:
                # 兼容 Windows 大小写/分隔符差异
                try:
                    t_key = storage.directory_path_key(normalized)
                    r_key = storage.directory_path_key(norm_root)
                    if t_key == r_key:
                        rel_str = ""
                    else:
                        sep = "\\" if "\\" in r_key else "/"
                        prefix_key = r_key.rstrip("\\/") + sep
                        if t_key.startswith(prefix_key):
                            rel_raw = normalized[len(norm_root.rstrip("\\/")) :].lstrip("\\/")
                            rel_str = storage.canonical_relpath(rel_raw.replace("\\", "/")) if rel_raw else ""
                        else:
                            continue
                except CleanroomException:
                    continue
            else:
                rel_posix = "" if str(rel_obj) == "." else rel_obj.as_posix()
                try:
                    rel_str = storage.canonical_relpath(rel_posix) if rel_posix else ""
                except CleanroomException:
                    continue
            matches.append((len(root_path.parts), rid, rel_str, is_active))
    if not matches:
        return None
    _depth, rid, rel_str, is_active = max(matches, key=lambda item: item[0])
    return rid, rel_str, is_active


def _root_alias_candidate(
    path: Path,
    source: dict[str, Any],
    bound: Any,
    *,
    root_status: str = "active",
    extra_known_paths: list[str] | None = None,
) -> dict[str, Any] | None:
    """为已登记（活跃或历史 removed）且经物理等价核验的来源生成别名候选。"""
    source_id = str(source.get("id") or "").strip()
    if not source_id:
        return None
    known_paths = [str(source.get("path") or "")]
    if isinstance(bound, dict) and isinstance(bound.get("aliases"), list):
        known_paths.extend(str(value) for value in bound["aliases"] if value)
    if extra_known_paths:
        known_paths.extend(str(value) for value in extra_known_paths if value)
    same_source = False
    path_text = str(path)
    for raw_known in known_paths:
        if not raw_known:
            continue
        if storage.paths_physically_equivalent(path_text, raw_known):
            same_source = True
            break
        try:
            known_path = Path(storage.normalize_directory_path(raw_known)).resolve(strict=True)
            if os.path.samefile(path, known_path):
                same_source = True
                break
        except (OSError, RuntimeError, ValueError, CleanroomException):
            continue
    if not same_source:
        return None
    root_id = str(source.get("root_id") or "").strip()
    if not root_id and isinstance(bound, dict):
        root_id = str(bound.get("root_id") or "").strip()
    has_explicit_relpath = "canonical_relpath" in source and source.get("canonical_relpath") is not None
    if has_explicit_relpath:
        canonical_relpath = str(source.get("canonical_relpath") or "")
    elif isinstance(bound, dict) and bound.get("canonical_relpath") is not None:
        canonical_relpath = str(bound.get("canonical_relpath") or "")
    else:
        canonical_relpath = ""
    if not root_id:
        resolved = _resolve_root_identity_for_path(str(source.get("path") or ""))
        if resolved is None:
            return None
        root_id, canonical_relpath, _ = resolved
    return {
        "storage_root_id": source_id,
        "name": str(source.get("name") or source_id),
        "root_id": root_id,
        "canonical_relpath": canonical_relpath,
        "root_status": root_status,
        "asset_count": repo.count_assets_for_storage_root(source_id, root_id),
    }


def _match_removed_lib_for_root(
    rid: str,
    rpath: str,
    root_keys: set[str],
    removed_libs: list[dict[str, Any]],
    state_aliases: Any,
    active_ids: set[str],
) -> dict[str, Any] | None:
    for lib in removed_libs:
        lid = str(lib.get("id") or "")
        lpath = str(lib.get("path") or "")
        bound = state_aliases.get(lid) if isinstance(state_aliases, dict) else None
        bound_rid = str(bound.get("root_id") or "") if isinstance(bound, dict) else ""
        if lid == rid or (bound_rid == rid and not str((bound or {}).get("canonical_relpath") or "")):
            return lib
        if lpath:
            try:
                if storage.directory_path_key(lpath) in root_keys:
                    return lib
            except CleanroomException:
                pass
    if isinstance(state_aliases, dict):
        for sid, bound in state_aliases.items():
            if (
                isinstance(bound, dict)
                and str(bound.get("root_id") or "") == rid
                and not str(bound.get("canonical_relpath") or "")
                and sid not in active_ids
            ):
                return {"id": sid, "name": Path(rpath).name or sid, "path": rpath}
    return None


def _collect_removed_root_sources(registry_state: dict[str, Any]) -> list[dict[str, Any]]:
    """收集历史已移除（active=False）物理根与 removed_extra_local_entries 对应的候选来源。"""
    purging_roots = registry_state.get("purging_roots") or {}
    purging_ids = {str(k) for k in purging_roots} if isinstance(purging_roots, dict) else set()
    state_aliases = registry_state.get("root_aliases") or {}
    removed_libs = default_storage_settings_service.list_removed_local_libraries()
    active_ids = {str(item.get("id") or "") for item in default_storage_settings_service.get_snapshot().local_libraries}
    all_roots_by_id = {
        str(item.get("root_id") or ""): item
        for item in storage.storage_roots(allow_removed=True)
        if str(item.get("root_id") or "")
    }
    sources: list[dict[str, Any]] = []
    consumed_lib_ids: set[str] = set()
    for root_rec in storage.storage_roots(allow_removed=True):
        if root_rec.get("active"):
            continue
        rid = str(root_rec.get("root_id") or "").strip()
        rpath = str(root_rec.get("path") or "").strip()
        if not rid or not rpath or rid in purging_ids:
            continue
        raliases = [str(item) for item in (root_rec.get("aliases") or []) if str(item).strip()]
        root_keys: set[str] = set()
        for raw in [rpath, *raliases]:
            try:
                root_keys.add(storage.directory_path_key(raw))
            except CleanroomException:
                continue
        matched_lib = _match_removed_lib_for_root(rid, rpath, root_keys, removed_libs, state_aliases, active_ids)
        if matched_lib is not None:
            sid = str(matched_lib.get("id") or rid).strip()
            sname = str(matched_lib.get("name") or Path(rpath).name or sid).strip()
            spath = str(matched_lib.get("path") or rpath).strip()
            consumed_lib_ids.add(sid)
        else:
            sid, sname, spath = rid, Path(rpath).name or rid, rpath
        sources.append({
            "id": sid, "name": sname, "path": spath, "root_id": rid,
            "canonical_relpath": "", "root_active": False, "extra_known_paths": [rpath, *raliases],
        })
    for lib in removed_libs:
        sid = str(lib.get("id") or "").strip()
        spath = str(lib.get("path") or "").strip()
        if not sid or not spath or sid in consumed_lib_ids or sid in active_ids or sid in purging_ids:
            continue
        bound = state_aliases.get(sid) if isinstance(state_aliases, dict) else None
        resolved = _resolve_root_identity_for_path(spath)
        if resolved is not None:
            rid, relpath, root_active = resolved
        elif isinstance(bound, dict) and str(bound.get("root_id") or "").strip():
            rid = str(bound.get("root_id") or "").strip()
            if rid not in all_roots_by_id:
                continue
            relpath = str(bound.get("canonical_relpath") or "")
            root_active = bool(all_roots_by_id[rid].get("active"))
        else:
            continue
        if rid in purging_ids:
            continue
        sources.append({
            "id": sid, "name": str(lib.get("name") or Path(spath).name or sid), "path": spath,
            "root_id": rid, "canonical_relpath": relpath, "root_active": root_active, "extra_known_paths": [],
        })
    return sources


def _root_alias_path(raw_path: Any) -> tuple[str, Path, str, str]:
    if not isinstance(raw_path, str) or not raw_path.strip():
        raise CleanroomException(400, "INVALID_PATH", "路径参数不合法")
    rejection = storage.describe_resource_folder_rejection(raw_path)
    if rejection:
        raise CleanroomException(403, "RESOURCE_FOLDER_NOT_PERMITTED", rejection)
    normalized = storage.normalize_directory_path(raw_path)
    normalized_rejection = storage.describe_resource_folder_rejection(normalized)
    if normalized_rejection:
        raise CleanroomException(403, "RESOURCE_FOLDER_NOT_PERMITTED", normalized_rejection)
    try:
        path = Path(normalized).resolve(strict=True)
    except (OSError, RuntimeError, ValueError):
        raise CleanroomException(400, "INVALID_PATH", "目录不存在或不可访问") from None
    if not path.is_dir():
        raise CleanroomException(400, "INVALID_PATH", "目录不存在或不可访问")
    try:
        root, prefix = storage.resolve_asset_registration_root(normalized)
    except CleanroomException as exc:
        if exc.code not in ("PATH_OUTSIDE_ALLOWED_ROOTS", "LOCAL_FILE_ACCESS_NOT_ADMITTED"):
            raise
        # 外部 alias 仅在后续与已准入来源通过物理等价验证后才可建议/绑定；
        # 不把候选路径本身加入允许根或用于文件读取。
        return normalized, path, "", ""
    canonical = storage.canonical_relpath(prefix) if prefix else ""
    return normalized, path, storage.root_identity_id(root), canonical


@router.post("/root-aliases/suggestions", summary="建议已登记素材来源的路径别名")
def suggest_root_aliases(
    payload: dict[str, Any] | None = Body(None),
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    actor = _edit_auth(authorization, x_user_role)
    is_admin = str(getattr(actor, "role", "") or "").lower() == "admin"
    normalized, path, candidate_root_id, _canonical = _root_alias_path(
        _payload(payload).get("path")
    )
    registry_state = repo.state().read()
    state_aliases = registry_state.get("root_aliases", {})
    candidates: list[dict[str, Any]] = []
    seen_storage_ids: set[str] = set()

    for source in default_storage_settings_service.get_snapshot().local_libraries:
        source_id = str(source.get("id") or "")
        candidate = _root_alias_candidate(
            path, source, state_aliases.get(source_id, {}), root_status="active"
        )
        if candidate and candidate["storage_root_id"] not in seen_storage_ids:
            seen_storage_ids.add(candidate["storage_root_id"])
            candidates.append(candidate)

    # 非管理员无权探测/恢复不在当前允许根目录内的历史 removed 根（与 _require_storage_admin 口径一致）
    if is_admin or candidate_root_id:
        for removed_source in _collect_removed_root_sources(registry_state):
            source_id = str(removed_source.get("id") or "")
            if source_id in seen_storage_ids:
                continue
            candidate = _root_alias_candidate(
                path,
                removed_source,
                state_aliases.get(source_id, {}),
                root_status="removed",
                extra_known_paths=removed_source.get("extra_known_paths"),
            )
            if candidate and candidate["storage_root_id"] not in seen_storage_ids:
                seen_storage_ids.add(candidate["storage_root_id"])
                candidates.append(candidate)

    if not candidates and not candidate_root_id and not is_admin:
        raise CleanroomException(
            403, "PATH_OUTSIDE_ALLOWED_ROOTS", "目标路径不在允许根目录内"
        )
    return {
        "path": normalized,
        "candidates": candidates,
        "revision": registry_state["revision"],
    }


def _resolve_confirm_root_alias_plan(
    *,
    registry_state: dict[str, Any],
    source_id: str,
    path: Path,
    candidate_root_id: str,
    is_admin: bool,
    expected_version: int | None,
) -> tuple[dict[str, Any], str, str, str, str, bool]:
    state_aliases = registry_state.get("root_aliases", {})
    root_status = "active"
    extra_known_paths: list[str] | None = None
    source = next(
        (
            item
            for item in default_storage_settings_service.get_snapshot().local_libraries
            if str(item.get("id") or "") == source_id
        ),
        None,
    )
    if source is None:
        removed_source = next(
            (
                item
                for item in _collect_removed_root_sources(registry_state)
                if str(item.get("id") or "") == source_id or str(item.get("root_id") or "") == source_id
            ),
            None,
        )
        if removed_source is not None:
            source = removed_source
            source_id = str(removed_source.get("id") or source_id)
            root_status = "removed"
            extra_known_paths = removed_source.get("extra_known_paths")
    if source is None:
        raise CleanroomException(404, "ROOT_NOT_FOUND", "素材来源根不存在")
    if root_status == "removed" and not is_admin:
        raise CleanroomException(403, "FORBIDDEN", "仅管理员可恢复已移除的素材来源根")
    candidate = _root_alias_candidate(
        path, source, state_aliases.get(source_id, {}), root_status=root_status, extra_known_paths=extra_known_paths
    )
    if candidate is None:
        if not candidate_root_id:
            raise CleanroomException(403, "PATH_OUTSIDE_ALLOWED_ROOTS", "目标路径不在允许根目录内")
        raise CleanroomException(409, "ROOT_ALIAS_MISMATCH", "该路径未指向所选的已登记来源")
    bound_root_id = candidate["root_id"] or candidate_root_id
    bound_relpath = candidate["canonical_relpath"]
    all_roots = {
        str(item.get("root_id") or ""): item
        for item in storage.storage_roots(allow_removed=True)
        if str(item.get("root_id") or "")
    }
    root_rec = all_roots.get(bound_root_id)
    if root_rec is None:
        raise CleanroomException(404, "ROOT_NOT_FOUND", "归属允许根不存在")
    root_is_persistent = root_rec.get("source") == "persistent"
    root_currently_active = bool(root_rec.get("active"))
    needs_allowed_roots_write = bool(
        root_is_persistent and (not root_currently_active or (not bound_relpath and is_admin))
    )
    if (not root_currently_active) and not is_admin:
        raise CleanroomException(403, "FORBIDDEN", "仅管理员可恢复已移除的允许根目录")
    if (not bound_relpath) and (not candidate_root_id) and (not is_admin) and root_is_persistent:
        raise CleanroomException(403, "FORBIDDEN", "仅管理员可为允许根目录绑定外部路径别名")
    repo._cas(registry_state, expected_version, required=True)
    return source, source_id, root_status, bound_root_id, bound_relpath, needs_allowed_roots_write


def _rollback_root_alias_confirm(
    settings_token: dict[str, Any] | None,
    allowed_token: dict[str, Any] | None,
    primary_exc: Exception,
) -> None:
    rollback_errors: list[str] = []
    if settings_token is not None:
        try:
            default_storage_settings_service.rollback_restored_entry(settings_token)
        except Exception as rb_exc:
            _LOGGER.exception("storage_settings 回滚失败")
            rollback_errors.append(f"storage_settings: {rb_exc}")
    if allowed_token is not None:
        try:
            default_storage_allowed_roots_service.rollback_restore_and_bind_alias(allowed_token)
        except Exception as rb_exc:
            _LOGGER.exception("allowed_roots 回滚失败")
            rollback_errors.append(f"allowed_roots: {rb_exc}")
    repo.invalidate_removed_roots_cache()
    index_jobs.invalidate_root_facets_cache()
    if rollback_errors:
        raise CleanroomException(
            500,
            "ROOT_ALIAS_ROLLBACK_FAILED",
            f"别名恢复/绑定失败且回滚未完全成功：{'; '.join(rollback_errors)}",
        ) from primary_exc


@router.post("/root-aliases/confirm", summary="确认素材来源路径别名")
def confirm_root_alias(
    payload: dict[str, Any] | None = Body(None),
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    actor = _edit_auth(authorization, x_user_role)
    is_admin = str(getattr(actor, "role", "") or "").lower() == "admin"
    body = _payload(payload)
    expected_version = _version(body, required=True)
    normalized, path, candidate_root_id, _ = _root_alias_path(body.get("path"))
    source_id = str(body.get("storage_root_id") or "").strip()

    with _ROOT_ALIAS_CONFIRM_LOCK:
        registry_state = repo.state().read()
        (
            source, source_id, root_status, bound_root_id, bound_relpath, needs_allowed_roots_write
        ) = _resolve_confirm_root_alias_plan(
            registry_state=registry_state, source_id=source_id, path=path,
            candidate_root_id=candidate_root_id, is_admin=is_admin, expected_version=expected_version,
        )
        allowed_token: dict[str, Any] | None = None
        settings_token: dict[str, Any] | None = None
        actual_source_id = source_id
        actual_name = str(source.get("name") or source_id)
        try:
            if needs_allowed_roots_write:
                allowed_token = default_storage_allowed_roots_service.restore_and_bind_alias(
                    bound_root_id, normalized, bind_alias=not bool(bound_relpath)
                )
            if root_status == "removed":
                settings_token = default_storage_settings_service.restore_or_recreate_removed_entry(
                    source_id=source_id, root_id=bound_root_id, name=actual_name,
                    primary_path=str(source.get("path") or normalized), alias_path=normalized,
                )
                actual_source_id = str(settings_token.get("source_id") or source_id)
                actual_name = str(settings_token.get("name") or actual_name)
            active_root_ids = {
                str(item.get("root_id") or "")
                for item in storage.storage_roots(allow_removed=False)
                if item.get("active")
            }
            if bound_root_id not in active_root_ids:
                raise CleanroomException(500, "ALLOWED_ROOT_RESTORE_INCONSISTENT", "允许根未处于活跃状态，已中止别名绑定")

            def bind(raw: dict[str, Any]) -> dict[str, Any]:
                repo._cas(raw, expected_version, required=True)
                aliases = raw.setdefault("root_aliases", {})
                record = aliases.get(actual_source_id)
                if not isinstance(record, dict):
                    record = {"root_id": bound_root_id, "canonical_relpath": bound_relpath, "aliases": []}
                    aliases[actual_source_id] = record
                elif record.get("root_id") != bound_root_id:
                    raise CleanroomException(409, "ROOT_ALIAS_IDENTITY_CONFLICT", "素材来源根身份已改变")
                values = record.setdefault("aliases", [])
                if normalized not in values:
                    values.append(normalized)
                    record["canonical_relpath"] = bound_relpath
                    repo._bump(raw)
                elif root_status == "removed":
                    repo._bump(raw)
                return {
                    "bound": True, "restored": root_status == "removed",
                    "storage_root_id": actual_source_id, "name": actual_name,
                    "path": normalized, "root_id": bound_root_id,
                    "canonical_relpath": bound_relpath, "root_status": "active",
                    "revision": raw["revision"],
                }

            result = repo.state().mutate(bind)
        except Exception as primary_exc:
            _rollback_root_alias_confirm(settings_token, allowed_token, primary_exc)
            raise
        repo.invalidate_removed_roots_cache()
        index_jobs.invalidate_root_facets_cache()
        return result

