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

"""资产内容标签管理与视频分段描述更新。"""

from __future__ import annotations

import math
from typing import Any

from gw.asset_registry.repo.shots_content import (
    CONTENT_LABEL_SOURCE_MANUAL,
    CONTENT_LABEL_SOURCE_VLM,
    CONTENT_LABEL_STATUS_AUTO,
    CONTENT_LABEL_STATUS_CONFIRMED,
    CONTENT_LABEL_STATUS_REJECTED,
    MAX_CONTENT_LABEL_LENGTH,
    MAX_CONTENT_LABEL_MODEL_LENGTH,
    MAX_CONTENT_LABELS,
    _asset_search_document,
    _asset_shot_rows,
    _configure_search_index_engine,
)
from gw.asset_registry.repo.snapshots import (
    mounted_asset_hidden_filter,
    visible_asset_from_snapshot,
)
from gw.asset_registry.repo.store import (
    ASSET_SEARCH_INDEX_FILENAME,
    _bump,
    _require,
    state,
)
from gw.asset_registry.repo.vector_settings import _asset_local_video_path
from gw.core import storage
from gw.core.errors import CleanroomException


def _content_label_text(value: Any) -> str:
    if not isinstance(value, str):
        raise CleanroomException(400, "INVALID_REQUEST", "content_labels.label 必须为字符串")
    text = value.strip()
    if not text or len(text) > MAX_CONTENT_LABEL_LENGTH:
        raise CleanroomException(400, "INVALID_REQUEST", "content_labels.label 长度无效")
    return text


def _normalize_manual_content_labels(labels: Any) -> list[tuple[str, str]]:
    if not isinstance(labels, list) or not labels:
        raise CleanroomException(400, "INVALID_REQUEST", "labels 必须为非空数组")
    normalized: list[tuple[str, str]] = []
    seen: set[str] = set()
    for entry in labels:
        if not isinstance(entry, dict) or set(entry) != {"label", "status"}:
            raise CleanroomException(400, "INVALID_REQUEST", "人工标签条目仅接受 label 与 status")
        label = _content_label_text(entry.get("label"))
        status = entry.get("status")
        if status not in {CONTENT_LABEL_STATUS_CONFIRMED, CONTENT_LABEL_STATUS_REJECTED}:
            raise CleanroomException(400, "INVALID_REQUEST", "人工标签 status 仅支持 confirmed 或 rejected")
        key = label.casefold()
        if key in seen:
            raise CleanroomException(400, "INVALID_REQUEST", "同一请求内标签重复")
        seen.add(key)
        normalized.append((label, status))
    return normalized


def _normalize_auto_content_labels(labels: Any) -> list[tuple[str, float]]:
    if not isinstance(labels, list) or not labels:
        raise CleanroomException(400, "INVALID_REQUEST", "labels 必须为非空数组")
    normalized: list[tuple[str, float]] = []
    seen: set[str] = set()
    for entry in labels:
        if not isinstance(entry, dict) or set(entry) != {"label", "confidence"}:
            raise CleanroomException(400, "INVALID_REQUEST", "自动标签条目仅接受 label 与 confidence")
        label = _content_label_text(entry.get("label"))
        confidence = entry.get("confidence")
        if (
            isinstance(confidence, bool)
            or not isinstance(confidence, (int, float))
            or not math.isfinite(float(confidence))
            or not 0.0 <= float(confidence) <= 1.0
        ):
            raise CleanroomException(400, "INVALID_REQUEST", "content_labels.confidence 必须为 0 到 1 的数值")
        key = label.casefold()
        if key in seen:
            raise CleanroomException(400, "INVALID_REQUEST", "同一请求内标签重复")
        seen.add(key)
        normalized.append((label, float(confidence)))
    return normalized


def _stored_content_labels(asset: dict[str, Any]) -> list[Any]:
    raw = asset.get("content_labels")
    if not isinstance(raw, list):
        return []
    return [dict(entry) if isinstance(entry, dict) else entry for entry in raw]


def _content_label_index(entries: list[Any]) -> dict[str, int]:
    index: dict[str, int] = {}
    for position, entry in enumerate(entries):
        if not isinstance(entry, dict):
            continue
        label = entry.get("label")
        if isinstance(label, str) and label.strip():
            key = label.strip().casefold()
            if key not in index:
                index[key] = position
    return index


def _content_label_entry(
    label: str,
    *,
    source: str,
    confidence: float | None,
    status: str,
    model: str | None,
    updated_at: str,
) -> dict[str, Any]:
    return {
        "label": label,
        "source": source,
        "confidence": confidence,
        "status": status,
        "model": model,
        "updated_at": updated_at,
    }


def _require_asset_version(item: dict[str, Any], asset_id: str, expected_version: Any) -> int:
    if type(expected_version) is not int or expected_version < 1:
        raise CleanroomException(400, "INVALID_REQUEST", "expected_version 必须为正整数")
    current = int(item.get("version", 1))
    if current != expected_version:
        raise CleanroomException(
            409,
            "VERSION_CONFLICT",
            "资产版本冲突，请重新读取后重试",
            extra={"expected_version": expected_version, "current_version": current, "asset_id": asset_id},
            expose_extra_fields={"expected_version", "current_version", "asset_id"},
        )
    return current


def _refresh_asset_fts_document_only(asset: dict[str, Any]) -> bool:
    """仅增量刷新单条资产的 FTS5 检索文档，保留既有向量行与 vector_hash，不触发向量重编码。"""
    document = _asset_search_document(asset)
    if document is None:
        return False
    db_path = storage.data_root() / ASSET_SEARCH_INDEX_FILENAME
    if not db_path.is_file():
        return False

    from gw.core.sqlite_vec_engine import SQLiteVecEngine, _fts_index_text

    with SQLiteVecEngine(db_path) as engine:
        _configure_search_index_engine(engine)
        connection = engine._db
        with engine._lock:
            connection.execute("BEGIN IMMEDIATE")
            try:
                row = connection.execute(
                    f"SELECT row_id FROM {engine._DOCUMENTS} WHERE asset_id=?",  # noqa: S608
                    (document["asset_id"],),
                ).fetchone()
                if row:
                    row_id = int(row["row_id"])
                    connection.execute(
                        f"UPDATE {engine._DOCUMENTS} SET title=?,content=? WHERE row_id=?",  # noqa: S608
                        (document["title"], document["content"], row_id),
                    )
                else:
                    cursor = connection.execute(
                        f"INSERT INTO {engine._DOCUMENTS}(asset_id,title,content,vector_hash) VALUES(?,?,?,NULL)",  # noqa: S608
                        (document["asset_id"], document["title"], document["content"]),
                    )
                    row_id = int(cursor.lastrowid)
                connection.execute(
                    f"DELETE FROM {engine._FTS} WHERE rowid=?",  # noqa: S608
                    (row_id,),
                )
                connection.execute(
                    f"INSERT INTO {engine._FTS}(rowid,asset_id,title,content) VALUES(?,?,?,?)",  # noqa: S608
                    (
                        row_id,
                        document["asset_id"],
                        _fts_index_text(document["title"]),
                        _fts_index_text(document["content"]),
                    ),
                )
                connection.commit()
            except Exception:
                connection.rollback()
                raise
    return True


def _content_label_result(
    asset_id: str,
    *,
    version: int,
    entries: list[Any],
    updated: bool,
    revision: int,
) -> dict[str, Any]:
    return {
        "asset_id": asset_id,
        "version": version,
        "content_labels": [dict(entry) if isinstance(entry, dict) else entry for entry in entries],
        "updated": updated,
        "revision": revision,
    }


def get_content_labels(asset_id: str) -> dict[str, Any]:
    """读取素材内容级标签；旧记录缺字段与空列表同义，不写盘。"""
    raw = state().read()
    item = _require(raw, asset_id)
    return {
        "asset_id": asset_id,
        "version": int(item.get("version", 1)),
        "content_labels": _stored_content_labels(item),
    }


def update_content_labels(asset_id: str, *, expected_version: int, labels: Any) -> dict[str, Any]:
    """人工审校/录入内容标签：资产级 version CAS，人工结论优先于自动结论。"""
    if type(expected_version) is not int or expected_version < 1:
        raise CleanroomException(400, "INVALID_REQUEST", "expected_version 必须为正整数")
    requests = _normalize_manual_content_labels(labels)

    def mutate(raw: dict[str, Any]) -> Any:
        item = _require(raw, asset_id)
        current = _require_asset_version(item, asset_id, expected_version)
        entries = _stored_content_labels(item)
        index = _content_label_index(entries)
        now = storage.now_iso()
        changed = False
        for label, status in requests:
            key = label.casefold()
            position = index.get(key)
            if position is None:
                if len(entries) >= MAX_CONTENT_LABELS:
                    raise CleanroomException(
                        400, "CONTENT_LABELS_LIMIT_EXCEEDED", "单个素材内容标签数量超出上限"
                    )
                entries.append(
                    _content_label_entry(
                        label,
                        source=CONTENT_LABEL_SOURCE_MANUAL,
                        confidence=None,
                        status=status,
                        model=None,
                        updated_at=now,
                    )
                )
                index[key] = len(entries) - 1
                changed = True
                continue
            existing = entries[position]
            if not isinstance(existing, dict):
                entries[position] = _content_label_entry(
                    label,
                    source=CONTENT_LABEL_SOURCE_MANUAL,
                    confidence=None,
                    status=status,
                    model=None,
                    updated_at=now,
                )
                changed = True
                continue
            if existing.get("status") == status:
                continue
            existing["status"] = status
            existing["updated_at"] = now
            changed = True
        revision = int(raw.get("revision", 1))
        if not changed:
            return _content_label_result(
                asset_id, version=current, entries=entries, updated=False, revision=revision
            )
        item["content_labels"] = entries
        item["version"] = current + 1
        item["updated_at"] = now
        _refresh_asset_fts_document_only(item)
        revision = _bump(raw)
        return _content_label_result(
            asset_id, version=current + 1, entries=entries, updated=True, revision=revision
        )

    return state().mutate(mutate)


def merge_auto_content_labels(
    asset_id: str,
    *,
    expected_version: int,
    provider_id: str,
    model: str,
    labels: Any,
) -> dict[str, Any]:
    """自动写内容标签（仅服务端受控任务调用）：平台白名单校验、CAS 与人工优先。

    本方法不发起任何网络调用、不读取或返回凭据；模型调用仍由服务端安全网关负责。
    """
    if type(expected_version) is not int or expected_version < 1:
        raise CleanroomException(400, "INVALID_REQUEST", "expected_version 必须为正整数")
    if not isinstance(provider_id, str) or len(provider_id.strip()) > 128 or not provider_id.strip():
        raise CleanroomException(400, "INVALID_REQUEST", "provider_id 无效")
    if not isinstance(model, str) or len(model.strip()) > MAX_CONTENT_LABEL_MODEL_LENGTH or not model.strip():
        raise CleanroomException(400, "INVALID_REQUEST", "model 无效")
    requests = _normalize_auto_content_labels(labels)
    provider_name = provider_id.strip()
    model_name = model.strip()
    from gw.asset_registry import video_descriptions

    video_descriptions.validate_whitelisted_model(provider_name, model_name)

    def mutate(raw: dict[str, Any]) -> Any:
        item = _require(raw, asset_id)
        current = _require_asset_version(item, asset_id, expected_version)
        entries = _stored_content_labels(item)
        index = _content_label_index(entries)
        now = storage.now_iso()
        changed = False
        for label, confidence in requests:
            key = label.casefold()
            position = index.get(key)
            if position is None:
                if len(entries) >= MAX_CONTENT_LABELS:
                    raise CleanroomException(
                        400, "CONTENT_LABELS_LIMIT_EXCEEDED", "单个素材内容标签数量超出上限"
                    )
                entries.append(
                    _content_label_entry(
                        label,
                        source=CONTENT_LABEL_SOURCE_VLM,
                        confidence=confidence,
                        status=CONTENT_LABEL_STATUS_AUTO,
                        model=model_name,
                        updated_at=now,
                    )
                )
                index[key] = len(entries) - 1
                changed = True
                continue
            existing = entries[position]
            if not isinstance(existing, dict):
                continue
            # 人工结论（confirmed/rejected）与未知状态一律不可被自动重跑覆盖或复活。
            if existing.get("status") != CONTENT_LABEL_STATUS_AUTO:
                continue
            if existing.get("confidence") == confidence and existing.get("model") == model_name:
                continue
            existing["confidence"] = confidence
            existing["model"] = model_name
            existing["updated_at"] = now
            changed = True
        revision = int(raw.get("revision", 1))
        if not changed:
            return _content_label_result(
                asset_id, version=current, entries=entries, updated=False, revision=revision
            )
        item["content_labels"] = entries
        item["version"] = current + 1
        item["updated_at"] = now
        _refresh_asset_fts_document_only(item)
        revision = _bump(raw)
        return _content_label_result(
            asset_id, version=current + 1, entries=entries, updated=True, revision=revision
        )

    return state().mutate(mutate)


def _same_scan_version(left: Any, right: Any) -> bool:
    if not isinstance(left, dict) or not isinstance(right, dict):
        return False
    try:
        return all(int(left[key]) == int(right[key]) for key in ("size_bytes", "mtime_ns", "ino", "dev"))
    except (KeyError, TypeError, ValueError):
        return False


def _prepare_segment_description_update(
    asset: Any,
    expected_version: int,
    expected_scan_version: dict[str, Any],
    updates: dict[int, dict[str, Any]],
) -> tuple[dict[str, Any], dict[str, Any]] | None:
    if not isinstance(asset, dict) or asset.get("version") != expected_version:
        return None
    if not _same_scan_version(asset.get("scan_version"), expected_scan_version):
        return None
    source = _asset_local_video_path(asset)
    if source is None:
        return None
    try:
        info = source.stat()
    except OSError:
        return None
    current_scan = {"size_bytes": int(info.st_size), "mtime_ns": int(info.st_mtime_ns), "ino": int(info.st_ino), "dev": int(info.st_dev)}
    if not _same_scan_version(current_scan, expected_scan_version):
        return None
    metadata = asset.get("metadata")
    current_segments = metadata.get("video_segments") if isinstance(metadata, dict) else None
    if not isinstance(current_segments, list):
        return None
    applicable = []
    for shot_index, description in updates.items():
        if type(shot_index) is not int or not 0 <= shot_index < len(current_segments) or not isinstance(current_segments[shot_index], dict):
            return None
        if (
            not isinstance(description, dict)
            or not isinstance(description.get("summary"), str)
            or not isinstance(description.get("tags"), list)
            or any(not isinstance(tag, str) for tag in description["tags"])
        ):
            return None
        applicable.append((shot_index, description))
    if not applicable:
        return None
    updated_asset = dict(asset)
    updated_metadata = dict(metadata)
    updated_segments = list(current_segments)
    for shot_index, description in applicable:
        seg = dict(current_segments[shot_index])
        seg["summary"] = description["summary"]
        seg["tags"] = list(description["tags"])
        updated_segments[shot_index] = seg
    updated_metadata["video_segments"] = updated_segments
    updated_asset["metadata"] = updated_metadata
    updated_asset["version"] = expected_version + 1
    updated_asset["updated_at"] = storage.now_iso()
    document = _asset_search_document(updated_asset)
    return (updated_asset, document) if document is not None else None


def _write_segment_descriptions_fts(document: dict[str, Any], updated_asset: dict[str, Any]) -> None:
    from gw.core.sqlite_vec_engine import SQLiteVecEngine, _fts_index_text

    db_path = storage.data_root() / ASSET_SEARCH_INDEX_FILENAME
    if not db_path.is_file():
        raise CleanroomException(503, "SEARCH_INDEX_NOT_READY", "本地检索索引尚未建立，请先重建素材索引")
    with SQLiteVecEngine(db_path) as engine:
        connection = engine._db
        with engine._lock:
            connection.execute("BEGIN IMMEDIATE")
            try:
                row = connection.execute(
                    f"SELECT row_id FROM {engine._DOCUMENTS} WHERE asset_id=?",  # noqa: S608
                    (document["asset_id"],),
                ).fetchone()
                if row:
                    row_id = int(row["row_id"])
                    connection.execute(
                        f"UPDATE {engine._DOCUMENTS} SET title=?,content=? WHERE row_id=?",  # noqa: S608
                        (document["title"], document["content"], row_id),
                    )
                else:
                    cursor = connection.execute(
                        f"INSERT INTO {engine._DOCUMENTS}(asset_id,title,content,vector_hash) VALUES(?,?,?,NULL)",  # noqa: S608
                        (document["asset_id"], document["title"], document["content"]),
                    )
                    row_id = int(cursor.lastrowid)
                connection.execute(f"DELETE FROM {engine._FTS} WHERE rowid=?", (row_id,))  # noqa: S608
                connection.execute(
                    f"INSERT INTO {engine._FTS}(rowid,asset_id,title,content) VALUES(?,?,?,?)",  # noqa: S608
                    (row_id, document["asset_id"], _fts_index_text(document["title"]), _fts_index_text(document["content"])),
                )
                for shot in _asset_shot_rows(updated_asset)[0]:
                    connection.execute(
                        "UPDATE mvp1_shots SET content_hash=? WHERE asset_id=? AND shot_index=?",
                        (shot["content_hash"], shot["asset_id"], shot["shot_index"]),
                    )
                connection.commit()
            except Exception:
                connection.rollback()
                raise


def update_video_segment_descriptions(
    asset_id: str,
    *,
    expected_version: int,
    expected_scan_version: dict[str, Any],
    updates: dict[int, dict[str, Any]],
) -> bool:
    """以资产版本 CAS 写入 VLM 文本，并只更新 FTS 文档，不重建镜头向量。"""
    if type(expected_version) is not int or expected_version < 1 or not updates:
        return False
    hidden_filter = mounted_asset_hidden_filter()

    def mutate(raw):
        asset = visible_asset_from_snapshot(raw, asset_id, hidden_filter=hidden_filter)
        prepared = _prepare_segment_description_update(asset, expected_version, expected_scan_version, updates)
        if prepared is None:
            return False
        updated_asset, document = prepared
        _write_segment_descriptions_fts(document, updated_asset)
        asset.update(updated_asset)
        return True

    return bool(state().mutate(mutate))
