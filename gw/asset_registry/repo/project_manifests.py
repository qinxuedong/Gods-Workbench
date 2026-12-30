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

"""项目资产清单同步、共享引用收集与清单导入。"""

from __future__ import annotations

import contextlib
import json
from collections.abc import Iterable
from pathlib import Path
from typing import Any

from gw.asset_registry.repo.image_vectors import _upsert_asset_search_documents
from gw.asset_registry.repo.media_paths import _media_file_in_state
from gw.asset_registry.repo.snapshots import readonly_registry_snapshot
from gw.asset_registry.repo.store import (
    _bump,
    _plain_asset,
    _seq,
    state,
)
from gw.core import storage
from gw.core.errors import CleanroomException

STORAGE_DOMAIN_PROJECT_OWNED = "project_owned"
STORAGE_DOMAIN_SHARED_POOL = "shared_pool"

def _collect_asset_project_ids(records: Iterable[dict[str, Any]]) -> list[str]:
    """收集资产记录关联的所有去重 project_id（清单同步用）。"""
    pids: list[str] = []
    seen: set[str] = set()
    for record in records:
        if not isinstance(record, dict):
            continue
        primary = str(record.get("project_id") or "").strip()
        if primary and primary not in seen:
            seen.add(primary)
            pids.append(primary)
        for pid in record.get("project_ids") or []:
            clean = str(pid or "").strip()
            if clean and clean not in seen:
                seen.add(clean)
                pids.append(clean)
    return pids


def _lookup_project_manifest_meta(project_id: str) -> dict[str, Any]:
    """从持久化 projects.json 读取项目元数据（名称/工作区绑定），不引入循环依赖。"""
    pid = str(project_id or "").strip()
    if not pid:
        return {}
    for projects_path in storage._projects_state_file_candidates():
        try:
            if not projects_path.is_file():
                continue
            raw_data = json.loads(projects_path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            continue
        if not isinstance(raw_data, dict):
            continue
        projects = raw_data.get("projects")
        if not isinstance(projects, dict):
            continue
        record = projects.get(pid)
        if isinstance(record, dict):
            return dict(record)
    return {}


def _safe_shared_manifest_relpath(raw_rel: Any) -> str | None:
    """清洗公共资产只读引用的相对路径；若含绝对路径或越界段则置空，防止泄露宿主机路径。"""
    text = str(raw_rel or "").strip().replace("\\", "/")
    if not text:
        return None
    try:
        return storage._validate_manifest_shared_relpath(text)
    except CleanroomException:
        return None


def _asset_belongs_to_project(asset: dict[str, Any], pid: str) -> bool:
    if str(asset.get("project_id") or "").strip() == pid:
        return True
    return pid in [str(p or "").strip() for p in (asset.get("project_ids") or [])]


def _is_project_owned_asset(asset: dict[str, Any]) -> bool:
    meta = asset.get("metadata") if isinstance(asset.get("metadata"), dict) else {}
    path_root_type = str(asset.get("path_root_type") or meta.get("path_root_type") or "").strip()
    display = str(asset.get("display_path") or "").replace("\\", "/")
    return (
        path_root_type == storage.PATH_ROOT_TYPE_PROJECT_WORKSPACE
        or str(asset.get("storage_domain") or "") == STORAGE_DOMAIN_PROJECT_OWNED
        or display.startswith(f"{storage.PROJECT_MEDIA_PREFIX}/")
    )


def _build_manifest_entries(raw: dict[str, Any], pid: str) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    owned_assets: list[dict[str, Any]] = []
    shared_references: list[dict[str, Any]] = []
    for aid, asset in (raw.get("assets") or {}).items():
        if not isinstance(asset, dict) or not _asset_belongs_to_project(asset, pid):
            continue
        meta = asset.get("metadata") if isinstance(asset.get("metadata"), dict) else {}
        if _is_project_owned_asset(asset):
            rel_candidate = str(asset.get("workspace_relpath") or meta.get("workspace_relpath") or "").strip() or str(asset.get("display_path") or "").replace("\\", "/")
            try:
                normalized_rel = storage.extract_project_workspace_relpath(rel_candidate)
            except CleanroomException:
                continue
            parts = normalized_rel.split("/")
            bucket_name = parts[0]
            inferred_ep = parts[1] if len(parts) == 3 and not (bucket_name == "02_references" and parts[1] == "collected") else None
            owned_assets.append({
                "asset_id": str(asset.get("asset_id") or aid),
                "name": str(asset.get("name") or parts[-1]),
                "kind": str(asset.get("kind") or "unknown"),
                "bucket": bucket_name,
                "episode_code": str(meta.get("episode_code") or "").strip() or inferred_ep,
                "path_root_type": storage.PATH_ROOT_TYPE_PROJECT_WORKSPACE,
                "relative_path": normalized_rel,
                "size_bytes": asset.get("size_bytes"),
                "sha256": asset.get("sha256"),
                "updated_at": asset.get("updated_at") or asset.get("created_at"),
            })
        else:
            shared_references.append({
                "asset_id": str(asset.get("asset_id") or aid),
                "name": str(asset.get("name") or aid),
                "kind": str(asset.get("kind") or "unknown"),
                "storage_domain": str(asset.get("storage_domain") or STORAGE_DOMAIN_SHARED_POOL),
                "root_id": str(asset.get("root_id") or "").strip() or None,
                "canonical_relpath": _safe_shared_manifest_relpath(asset.get("canonical_relpath")),
                "sha256": asset.get("sha256"),
                "hash_mode": asset.get("hash_mode"),
                "size_bytes": asset.get("size_bytes"),
                "read_only": True,
            })
    owned_assets.sort(key=lambda item: (item["relative_path"], item["asset_id"]))
    shared_references.sort(key=lambda item: item["asset_id"])
    return owned_assets, shared_references


def sync_project_manifest(
    project_id: str,
    *,
    project_name: str | None = None,
    workspace_dir: str | None = None,
    workspace_mode: str | None = None,
    strict_missing_workspace: bool = False,
) -> Path | None:
    """在同项目命名空间锁内同步重建并原子落盘 `project.manifest.json`。"""
    pid = str(project_id or "").strip()
    if not pid:
        return None
    with storage.namespace_lock(f"project_manifest:{pid}"):
        project_meta = _lookup_project_manifest_meta(pid)
        resolved_name = str(project_name or "").strip() or str(project_meta.get("name") or "").strip() or pid
        bound_dir = workspace_dir if workspace_dir is not None else (str(project_meta.get("workspace_dir") or "").strip() or None)
        bound_mode = workspace_mode if workspace_mode is not None else (str(project_meta.get("workspace_mode") or "").strip() or None)
        try:
            workspace_root = storage.resolve_project_workspace_dir(
                pid, resolved_name, bucket=None, create=False, workspace_dir=bound_dir, workspace_mode=bound_mode
            )
        except CleanroomException:
            if strict_missing_workspace:
                raise
            return None
        if not workspace_root.is_dir():
            if strict_missing_workspace:
                raise CleanroomException(503, "PROJECT_WORKSPACE_UNAVAILABLE", "项目工作区目录不存在，无法写入项目清单")
            return None
        owned_assets, shared_references = _build_manifest_entries(readonly_registry_snapshot(), pid)
        manifest_payload: dict[str, Any] = {
            "schema_version": storage.PROJECT_MANIFEST_SCHEMA_VERSION,
            "project_id": pid,
            "name": resolved_name,
            "updated_at": storage.now_iso(),
            "buckets": dict(storage.PROJECT_MANIFEST_BUCKETS),
            "owned_assets": owned_assets,
            "shared_references": shared_references,
        }
        return storage.write_project_manifest_atomic(workspace_root, manifest_payload, project_id=pid)


def _sync_project_manifests_best_effort(project_ids: Iterable[str]) -> None:
    """对存在物理工作区的关联项目刷新 manifest；无物理目录的老项目/纯内存单测安全跳过。"""
    for pid in project_ids:
        clean = str(pid or "").strip()
        if not clean:
            continue
        sync_project_manifest(clean, strict_missing_workspace=False)


def _collect_single_shared_reference(
    raw: dict[str, Any],
    aid: str,
    asset: dict[str, Any],
    used_arc_names: set[str],
) -> dict[str, Any]:
    import hashlib as _hashlib

    resolved_src = _media_file_in_state(raw, aid)
    if resolved_src is None or not resolved_src.exists():
        raise CleanroomException(404, "EXTERNAL_REFERENCE_MISSING", f"外部公共库引用源文件缺失，无法完成收集归档：{asset.get('name') or aid}")
    storage._assert_not_symlink_or_reparse(resolved_src, code="OUTPUT_PATH_NOT_ALLOWED", message=f"外部公共库引用不允许符号链接或重解析点：{aid}")
    if not resolved_src.is_file():
        raise CleanroomException(404, "EXTERNAL_REFERENCE_MISSING", f"外部公共库引用源文件不可读取：{asset.get('name') or aid}")
    digest = _hashlib.sha256()
    total_size = 0
    with open(resolved_src, "rb") as fh:
        for chunk in iter(lambda: fh.read(1024 * 1024), b""):
            digest.update(chunk)
            total_size += len(chunk)
    raw_name = str(asset.get("name") or resolved_src.name).strip() or resolved_src.name
    ext = Path(resolved_src.name).suffix or Path(raw_name).suffix or ".bin"
    safe_base = storage.sanitize_ascii_media_filename(f"ref_{aid}_{raw_name}", default_ext=ext)
    candidate_rel = f"02_references/collected/{safe_base}"
    idx = 1
    while candidate_rel in used_arc_names:
        candidate_rel = f"02_references/collected/{Path(safe_base).stem}_{idx}{Path(safe_base).suffix}"
        idx += 1
    used_arc_names.add(candidate_rel)
    return {
        "asset_id": str(asset.get("asset_id") or aid),
        "name": raw_name,
        "kind": str(asset.get("kind") or "unknown"),
        "arc_relpath": candidate_rel,
        "source_path": resolved_src,
        "size_bytes": total_size,
        "sha256": digest.hexdigest(),
        "original_storage_domain": str(asset.get("storage_domain") or STORAGE_DOMAIN_SHARED_POOL),
    }


def collect_project_shared_reference_files(project_id: str) -> list[dict[str, Any]]:
    """枚举项目显式引用的全局公共库素材，以严格只读方式核验源文件与 SHA-256。"""
    pid = str(project_id or "").strip()
    if not pid:
        raise CleanroomException(400, "INVALID_REQUEST", "project_id 不能为空")
    raw = readonly_registry_snapshot()
    collected: list[dict[str, Any]] = []
    used_arc_names: set[str] = set()
    for aid, asset in sorted((raw.get("assets") or {}).items()):
        if not isinstance(asset, dict) or not _asset_belongs_to_project(asset, pid) or _is_project_owned_asset(asset):
            continue
        collected.append(_collect_single_shared_reference(raw, aid, asset, used_arc_names))
    return collected


def _collect_manifest_import_entries(ws_base: Path, manifest: dict[str, Any]) -> list[dict[str, Any]]:
    entries: list[dict[str, Any]] = []
    registered_rels: set[str] = set()
    for raw_entry in manifest.get("owned_assets") or []:
        rel = storage.normalize_project_workspace_relpath(str(raw_entry.get("relative_path") or ""))
        if rel in registered_rels:
            continue
        target_file = ws_base.joinpath(*rel.split("/"))
        storage._assert_not_symlink_or_reparse(target_file, code="INVALID_PROJECT_MANIFEST", message=f"导入工作区资产缺失或含符号链接：{rel}")
        if not target_file.is_file():
            raise CleanroomException(422, "INVALID_PROJECT_MANIFEST", f"导入工作区资产文件缺失：{rel}")
        registered_rels.add(rel)
        entries.append({
            "preferred_asset_id": str(raw_entry.get("asset_id") or "").strip(),
            "name": str(raw_entry.get("name") or target_file.name).strip() or target_file.name,
            "kind": str(raw_entry.get("kind") or "unknown").strip() or "unknown",
            "workspace_relpath": rel,
            "file_path": target_file,
            "sha256": raw_entry.get("sha256"),
            "episode_code": raw_entry.get("episode_code"),
            "collected_reference": rel.startswith("02_references/collected/"),
        })
    collected_dir = ws_base / "02_references" / "collected"
    if collected_dir.exists():
        storage._assert_not_symlink_or_reparse(collected_dir, code="INVALID_PROJECT_MANIFEST", message="收集引用目录不允许符号链接或重解析点")
        if collected_dir.is_dir():
            for child in sorted(collected_dir.iterdir()):
                storage._assert_not_symlink_or_reparse(child, code="INVALID_PROJECT_MANIFEST", message="收集引用文件不允许符号链接或重解析点")
                if not child.is_file():
                    continue
                rel = storage.normalize_project_workspace_relpath(f"02_references/collected/{child.name}")
                if rel in registered_rels:
                    continue
                registered_rels.add(rel)
                suf = child.suffix.lower()
                kind = "image" if suf in {".png", ".jpg", ".jpeg", ".webp", ".gif"} else ("video" if suf in {".mp4", ".mov", ".webm", ".mkv"} else ("audio" if suf in {".mp3", ".wav", ".flac", ".m4a"} else "document"))
                entries.append({"preferred_asset_id": "", "name": child.name, "kind": kind, "workspace_relpath": rel, "file_path": child, "sha256": None, "episode_code": None, "collected_reference": True})
    return entries


def _register_manifest_entries_tx(
    raw: dict[str, Any],
    entries: list[dict[str, Any]],
    pid: str,
    ws_base: Path,
    original_project_id: str | None,
) -> dict[str, Any]:
    import hashlib as _hashlib

    assets_map = raw["assets"]
    new_docs: list[dict[str, Any]] = []
    id_remapped: dict[str, str] = {}
    created_ids: list[str] = []
    for entry in entries:
        rel = entry["workspace_relpath"]
        parts = rel.split("/")
        bucket = parts[0]
        is_collected = bool(entry["collected_reference"])
        ep_code = None if is_collected else (entry["episode_code"] or (parts[1] if len(parts) == 3 and bucket in storage.EPISODE_SCOPED_BUCKETS else None))
        fpath: Path = entry["file_path"]
        sha = entry["sha256"]
        if not sha:
            digest = _hashlib.sha256()
            with open(fpath, "rb") as fh:
                for chunk in iter(lambda: fh.read(1024 * 1024), b""):
                    digest.update(chunk)
            sha = digest.hexdigest()
        preferred = entry["preferred_asset_id"]
        if preferred and preferred not in assets_map:
            asset_id = preferred
        else:
            asset_id = _seq(raw, "ast_", assets_map.keys())
            if preferred and preferred != asset_id:
                id_remapped[preferred] = asset_id
        meta: dict[str, Any] = {
            "storage_domain": STORAGE_DOMAIN_PROJECT_OWNED,
            "project_bucket": bucket,
            "path_root_type": storage.PATH_ROOT_TYPE_PROJECT_WORKSPACE,
            "workspace_relpath": rel,
        }
        if ep_code:
            meta["episode_code"] = ep_code
        if is_collected:
            meta["collected_reference"] = True
        if original_project_id and original_project_id != pid:
            meta["imported_from_project_id"] = original_project_id
        record = _plain_asset(
            asset_id, entry["name"], entry["kind"],
            size_bytes=int(fpath.stat().st_size), tags=[], metadata=meta,
            project_id=pid, project_ids=[pid],
            display_path=f"{storage.PROJECT_MEDIA_PREFIX}/{ws_base.name}/{rel}",
            path_root_type=storage.PATH_ROOT_TYPE_PROJECT_WORKSPACE,
            workspace_relpath=rel, stored_name=None,
            storage_domain=STORAGE_DOMAIN_PROJECT_OWNED, sha256=str(sha), hash_mode="full",
        )
        assets_map[asset_id] = record
        raw["sequences"][asset_id] = True
        new_docs.append(dict(record))
        created_ids.append(asset_id)
    if new_docs:
        _upsert_asset_search_documents(new_docs)
        _bump(raw)
    return {"imported_count": len(created_ids), "asset_ids": created_ids, "id_remapped": id_remapped}


def import_project_manifest_assets(
    *,
    project_id: str,
    project_name: str,
    workspace_dir: Path,
    manifest: dict[str, Any],
    original_project_id: str | None = None,
) -> dict[str, Any]:
    """将已拷入受管工作区的项目清单专有资产与收集副本重新登记到资产注册表。"""
    pid = str(project_id or "").strip()
    pname = str(project_name or pid).strip() or pid
    ws_base = Path(workspace_dir).expanduser().resolve(strict=True)
    if not pid:
        raise CleanroomException(400, "INVALID_REQUEST", "project_id 不能为空")
    entries = _collect_manifest_import_entries(ws_base, manifest)
    result = state().mutate(lambda raw: _register_manifest_entries_tx(raw, entries, pid, ws_base, original_project_id))
    try:
        sync_project_manifest(pid, project_name=pname, strict_missing_workspace=False)
    except Exception:
        created_asset_ids = list(result.get("asset_ids") or [])
        if created_asset_ids:
            def _rollback_imported_assets(raw: dict[str, Any]) -> None:
                assets_map = raw.get("assets") or {}
                seqs = raw.get("sequences") or {}
                removed = False
                for aid in created_asset_ids:
                    if aid in assets_map:
                        assets_map.pop(aid, None)
                        removed = True
                    seqs.pop(aid, None)
                if removed:
                    _bump(raw)

            with contextlib.suppress(Exception):  # 导入回滚失败不掩盖原始异常
                state().mutate(_rollback_imported_assets)
        raise
    return result
