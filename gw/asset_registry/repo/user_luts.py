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

"""用户自定义 LUT 持久化导入入口。"""

from __future__ import annotations

import hashlib
import json
import os
import uuid
from pathlib import Path
from typing import Any

from gw.asset_registry.repo.media_paths import get_asset
from gw.asset_registry.repo.store import (
    DATA_STATUS_OK,
    NS_REGISTRY,
    _bump,
    _durable_lut_write,
    _recover_user_lut_import,
    _safe_user_lut_disk_name,
    _seq,
    state,
)
from gw.core import storage
from gw.core.errors import CleanroomException


def import_user_lut_bytes(
    filename: str,
    data: bytes,
    *,
    conflict_resolution: str = "ask",
    client_request_id: str | None = None,
) -> dict[str, Any]:
    # 名称选择、文件发布与注册表提交共用注册表锁。
    with storage.namespace_lock(NS_REGISTRY):
        return _import_user_lut_bytes_locked(
            filename, data, conflict_resolution=conflict_resolution,
            client_request_id=client_request_id,
        )


def _validate_user_lut_upload(filename: str, data: bytes, conflict_resolution: str) -> tuple[str, dict[str, Any], str]:
    from gw.asset_registry.lut_cube import LutCubeError, parse_lut_cube_bytes

    raw_name = str(filename or "").strip()
    if not raw_name or "/" in raw_name or "\\" in raw_name or ".." in raw_name or any(ord(ch) < 32 for ch in raw_name):
        raise CleanroomException(400, "INVALID_LUT_PATH", "LUT 文件名非法")
    if not raw_name.lower().endswith(".cube"):
        raise CleanroomException(400, "INVALID_LUT_FORMAT", "仅支持导入 .cube 格式 LUT")
    if not data:
        raise CleanroomException(400, "INVALID_REQUEST", "上传文件为空")
    try:
        lut_meta = parse_lut_cube_bytes(data)
    except LutCubeError as exc:
        raise CleanroomException(413 if exc.code == "LUT_CUBE_TOO_LARGE" else 400, exc.code, str(exc)) from exc
    resolution = str(conflict_resolution or "ask").strip().lower()
    if resolution not in {"ask", "reject", "rename", "overwrite"}:
        raise CleanroomException(400, "INVALID_REQUEST", "不支持的冲突处理策略")
    return raw_name, lut_meta, resolution


def _check_lut_idempotency(
    snapshot: dict[str, Any], token: str, raw_name: str, fingerprint: str, lut_dir: Path
) -> dict[str, Any] | None:
    if not token:
        return None
    existing_id = (snapshot.get("lut_import_tokens") or {}).get(token)
    if not existing_id:
        return None
    saved = (snapshot.get("lut_import_fingerprints") or {}).get(token)
    if saved != {"filename": raw_name, "sha256": fingerprint}:
        raise CleanroomException(409, "LUT_REQUEST_ID_CONFLICT", "请求 ID 已用于不同的导入")
    if existing_id not in (snapshot.get("assets") or {}):
        raise CleanroomException(409, "LUT_REQUEST_ID_STALE", "原导入资产已不存在")
    asset = get_asset(existing_id)
    current_path = lut_dir / str(asset.get("display_path") or "").rsplit("/", 1)[-1]
    if not current_path.is_file() or hashlib.sha256(current_path.read_bytes()).hexdigest() != fingerprint:
        raise CleanroomException(409, "LUT_REQUEST_ID_STALE", "原导入文件已变更或不存在")
    return {
        "asset": asset, "assets": [asset], "asset_ids": [existing_id],
        "deduplicated": True, "revision": snapshot["revision"],
        "data_status": DATA_STATUS_OK, "data_gaps": [],
    }


def _resolve_lut_name_conflict(
    snapshot: dict[str, Any], raw_name: str, resolution: str, lut_dir: Path
) -> tuple[str, str, dict[str, Any] | None]:
    from gw.asset_registry import builtin_luts

    display_name = raw_name
    stem = display_name[:-5]
    active_user_luts = [
        item for item in (snapshot.get("assets") or {}).values()
        if isinstance(item, dict) and builtin_luts.is_user_lut_display_path(item.get("display_path"))
    ]
    conflict_item = next(
        (item for item in active_user_luts if str(item.get("name") or "").casefold() == display_name.casefold()),
        None,
    )
    disk_name = _safe_user_lut_disk_name(display_name)
    disk_conflict = (lut_dir / disk_name).exists() and conflict_item is None
    if conflict_item is not None or disk_conflict:
        if disk_conflict and resolution == "overwrite":
            raise CleanroomException(409, "LUT_NAME_CONFLICT", "目标文件未登记，不能覆盖")
        if resolution in {"ask", "reject"}:
            raise CleanroomException(
                409, "LUT_NAME_CONFLICT", f"已存在同名 LUT：{display_name}",
                extra={"filename": display_name, "existing_asset_id": conflict_item.get("asset_id") if conflict_item else None},
                expose_extra_fields={"filename", "existing_asset_id"},
            )
        if resolution == "rename":
            existing_names = {str(item.get("name") or "").casefold() for item in active_user_luts}
            idx = 1
            while True:
                candidate_name = f"{stem} ({idx}).cube"
                candidate_disk = _safe_user_lut_disk_name(display_name, suffix_num=idx)
                if candidate_name.casefold() not in existing_names and not (lut_dir / candidate_disk).exists():
                    return candidate_name, candidate_disk, None
                idx += 1
        elif resolution == "overwrite" and conflict_item is not None:
            existing_display = str(conflict_item.get("display_path") or "")
            if existing_display.startswith(f"registry_uploads/{builtin_luts.USER_LUT_UPLOAD_SUBDIR}/"):
                disk_name = existing_display.rsplit("/", 1)[-1]
    return display_name, disk_name, conflict_item


def _apply_user_lut_import_tx(
    raw: dict[str, Any],
    *,
    resolution: str,
    conflict_item: dict[str, Any] | None,
    display_name: str,
    disk_name: str,
    data_len: int,
    metadata_payload: dict[str, Any],
    now: str,
    token: str,
    raw_name: str,
    fingerprint: str,
    transaction_id: str,
    upload_subdir: str,
) -> dict[str, Any]:
    assets = raw.setdefault("assets", {})
    if resolution == "overwrite" and conflict_item is not None and conflict_item.get("asset_id") in assets:
        aid = str(conflict_item["asset_id"])
        item = assets[aid]
        item["name"] = display_name
        item["display_path"] = f"registry_uploads/{upload_subdir}/{disk_name}"
        item["size_bytes"] = data_len
        metadata = item.get("metadata") or {}
        item["metadata"] = {**metadata, **metadata_payload, "lut": {**(metadata.get("lut") or {}), **metadata_payload["lut"]}}
        item["version"] = int(item.get("version", 1)) + 1
        item["updated_at"] = now
    else:
        aid = _seq(raw, "ast_", assets.keys())
        assets[aid] = {
            "id": aid, "asset_id": aid, "name": display_name, "kind": "lut", "archived": False,
            "version": 1, "created_at": now, "updated_at": now, "tags": [], "relations": [],
            "display_path": f"registry_uploads/{upload_subdir}/{disk_name}",
            "size_bytes": data_len, "metadata": metadata_payload,
        }
    if token:
        raw.setdefault("lut_import_tokens", {})[token] = aid
        raw.setdefault("lut_import_fingerprints", {})[token] = {"filename": raw_name, "sha256": fingerprint}
    raw["lut_import_commit"] = transaction_id
    return {"asset_id": aid, "revision": _bump(raw), "deduplicated": False}


def _import_user_lut_bytes_locked(
    filename: str,
    data: bytes,
    *,
    conflict_resolution: str = "ask",
    client_request_id: str | None = None,
) -> dict[str, Any]:
    """把合法 .cube 上传并登记到系统默认 LUT 目录下的 user-lut 子目录。"""
    from gw.asset_registry import builtin_luts

    raw_name, lut_meta, resolution = _validate_user_lut_upload(filename, data, conflict_resolution)
    lut_dir = builtin_luts.user_lut_dir()
    lut_dir.mkdir(parents=True, exist_ok=True)
    registry = state()
    snapshot = registry.read()
    token = str(client_request_id or "").strip()
    fingerprint = hashlib.sha256(data).hexdigest()
    cached = _check_lut_idempotency(snapshot, token, raw_name, fingerprint, lut_dir)
    if cached is not None:
        return cached
    display_name, disk_name, conflict_item = _resolve_lut_name_conflict(snapshot, raw_name, resolution, lut_dir)

    target = lut_dir / disk_name
    tmp_path = lut_dir / ".lut-import.tmp"
    backup = lut_dir / ".lut-import.backup"
    journal = lut_dir / ".lut-import.json"
    journal_stage = lut_dir / ".lut-import-journal.tmp"
    transaction_id = uuid.uuid4().hex
    now = storage.now_iso()
    metadata_payload = {
        "extension": "cube",
        "user_lut": True,
        "lut": {
            "title": lut_meta.get("title"),
            "lut_3d_size": lut_meta.get("lut_3d_size"),
            "lut_1d_size": lut_meta.get("lut_1d_size"),
            "sample_count": lut_meta.get("sample_count"),
        },
    }
    try:
        had_target = target.exists()
        if had_target:
            _durable_lut_write(backup, target.read_bytes())
        _durable_lut_write(tmp_path, data)
        _durable_lut_write(journal_stage, json.dumps({"id": transaction_id, "target": disk_name, "had_target": had_target}).encode("utf-8"))
        os.replace(journal_stage, journal)
        os.replace(tmp_path, target)
        tx = registry.mutate(lambda raw: _apply_user_lut_import_tx(
            raw, resolution=resolution, conflict_item=conflict_item, display_name=display_name,
            disk_name=disk_name, data_len=len(data), metadata_payload=metadata_payload, now=now,
            token=token, raw_name=raw_name, fingerprint=fingerprint, transaction_id=transaction_id,
            upload_subdir=builtin_luts.USER_LUT_UPLOAD_SUBDIR,
        ))
    finally:
        _recover_user_lut_import()
        if not journal.exists():
            for path in (tmp_path, backup, journal_stage):
                path.unlink(missing_ok=True)
    asset = get_asset(tx["asset_id"])
    return {
        "asset": asset, "assets": [asset], "asset_ids": [tx["asset_id"]],
        "deduplicated": bool(tx.get("deduplicated")), "revision": tx["revision"],
        "data_status": DATA_STATUS_OK, "data_gaps": [],
    }
