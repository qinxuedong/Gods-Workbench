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

"""镜头词法检索、FTS 搜索文档装配与检索文档删除。"""

from __future__ import annotations

import hashlib
import json
import math
import sqlite3
import threading
from typing import Any

from gw.asset_registry.repo.snapshots import (
    _removed_root_ids_for_search,
    mounted_asset_hidden_filter,
)
from gw.asset_registry.repo.store import (
    _LOGGER,
    ASSET_SEARCH_INDEX_FILENAME,
    _hidden_builtin,
)
from gw.core import storage

_SHOT_LEXICAL_CACHE: tuple[dict[str, Any], tuple[tuple[Any, str, tuple[str, ...], bool, bool, str, str, bool], ...]] | None = None
_SHOT_LEXICAL_CACHE_LOCK = threading.Lock()

def _resolved_asset_tag_names(
    asset: dict[str, Any], tags_map: dict[str, Any] | None = None
) -> list[str]:
    """解析资产标签文本：同时保留原始标签值及经 tags 表映射后的中文标签名。"""
    raw_tags = asset.get("tags")
    if not isinstance(raw_tags, list):
        return []
    resolved: list[str] = []
    seen: set[str] = set()
    for tag_value in raw_tags:
        if not isinstance(tag_value, str):
            continue
        clean = tag_value.strip()
        if clean and clean not in seen:
            seen.add(clean)
            resolved.append(clean)
        if isinstance(tags_map, dict):
            entry = tags_map.get(clean)
            if isinstance(entry, dict):
                mapped = str(entry.get("name") or "").strip()
                if mapped and mapped not in seen:
                    seen.add(mapped)
                    resolved.append(mapped)
    return resolved


def _shot_lexical_fields(
    asset: dict[str, Any], tags_map: dict[str, Any] | None = None
) -> tuple[str, ...]:
    """按 ``list_assets`` 的 ``_matches_query`` 逐字段口径预收敛词面文本。

    字段分别保留、不做拼接，避免跨字段边界拼出原本不存在的子串命中；每项提前
    casefold，查询时只剩 C 层子串判断。
    """
    fields = [
        str(asset.get("name", "")).casefold(),
        str(asset.get("asset_id", "")).casefold(),
    ]
    for tag_text in _resolved_asset_tag_names(asset, tags_map):
        fields.append(tag_text.casefold())
    for content_label in _asset_content_label_text(asset):
        fields.append(content_label.casefold())
    metadata = asset.get("metadata") or {}
    segments = metadata.get("video_segments") or [] if isinstance(metadata, dict) else []
    for segment in segments:
        if not isinstance(segment, dict):
            continue
        for shot_tag in segment.get("tags") or []:
            fields.append(str(shot_tag).casefold())
        fields.append(str(segment.get("summary") or "").casefold())
    return tuple(fields)

_SHOT_LEXICAL_CHUNK_SIZE = 512

def _shot_lexical_rows(raw: dict[str, Any]) -> tuple[
    tuple[str, tuple[tuple[Any, str, tuple[str, ...], str, str], ...]], ...
]:
    """构造（或复用）只读快照的分块词面召回行，保持与 ``list_assets`` 相同的过滤维度。

    预过滤不可见/隐藏内置/已移除标记资产，并按 512 行构建 ``\\x00`` 拼接块摘要用于
    C 层快速跳过未命中块；块内仍逐字段验证 ``any(needle in field ...)``，保证零假阳性
    与零假阴性，结果与逐行扫描完全等价。
    """
    global _SHOT_LEXICAL_CACHE
    with _SHOT_LEXICAL_CACHE_LOCK:
        cached = _SHOT_LEXICAL_CACHE
    if cached is not None and cached[0] is raw:
        return cached[1]
    from gw.core.asset_visibility import asset_visible

    assets = raw.get("assets") if isinstance(raw, dict) else None
    tags_map = raw.get("tags") if isinstance(raw, dict) and isinstance(raw.get("tags"), dict) else None
    records = assets.values() if isinstance(assets, dict) else ()
    rows: list[tuple[Any, str, tuple[str, ...], str, str]] = []
    for asset in records:
        if not isinstance(asset, dict):
            continue
        if (
            not asset_visible(asset)
            or _hidden_builtin(asset)
            or asset.get("root_availability") == "removed"
        ):
            continue
        rows.append(
            (
                asset.get("asset_id", ""),
                str(asset.get("asset_id") or asset.get("id") or ""),
                _shot_lexical_fields(asset, tags_map),
                str(asset.get("root_id") or ""),
                str(asset.get("storage_root_id") or ""),
            )
        )
    chunks: list[tuple[str, tuple[tuple[Any, str, tuple[str, ...], str, str], ...]]] = []
    for start in range(0, len(rows), _SHOT_LEXICAL_CHUNK_SIZE):
        chunk_rows = tuple(rows[start : start + _SHOT_LEXICAL_CHUNK_SIZE])
        chunk_blob = "\x00".join(
            field for _, _, fields, _, _ in chunk_rows for field in fields if field
        )
        chunks.append((chunk_blob, chunk_rows))
    result = tuple(chunks)
    with _SHOT_LEXICAL_CACHE_LOCK:
        _SHOT_LEXICAL_CACHE = (raw, result)
    return result


def keyword_recalled_asset_ids(
    raw: dict[str, Any], query: str, limit: int
) -> list[str]:
    """镜头检索的词面候选 id：与 ``list_assets`` 旧口径逐项等价，仅去掉无关开销。

    等价口径：可见性 / 隐藏内置 / 已移除来源根过滤，名称、稳定 ID、资产标签、
    镜头标签与摘要的子串匹配，按 ``asset_id`` 升序取前 ``min(limit*3, 100)`` 条
    并去重。详情装饰（来源名、文件 stat、关联摘要）与挂载探测不参与候选 id 的
    产生，故按文件签名缓存复用；召回集合与顺序不变。
    """
    candidate_limit = min(max(limit * 3, limit), 100)
    needle = query.casefold()
    removed_ids = _removed_root_ids_for_search()
    hidden_filter = mounted_asset_hidden_filter()
    assets_by_id = raw.get("assets", {}) if isinstance(raw, dict) else {}
    matched: list[tuple[Any, str]] = []
    can_block_skip = bool(needle) and "\x00" not in needle
    for chunk_blob, chunk_rows in _shot_lexical_rows(raw):
        if can_block_skip and needle not in chunk_blob:
            continue
        for sort_key, asset_id, fields, root_id, storage_root_id in chunk_rows:
            if (root_id and root_id in removed_ids) or (
                storage_root_id and storage_root_id in removed_ids
            ):
                continue
            if any(needle in field for field in fields) and not hidden_filter(
                assets_by_id.get(asset_id)
            ):
                matched.append((sort_key, asset_id))
    matched.sort(key=lambda row: str(row[0]))
    asset_ids: list[str] = []
    for _, asset_id in matched[:candidate_limit]:
        if asset_id and asset_id not in asset_ids:
            asset_ids.append(asset_id)
    return asset_ids


def _asset_shot_text(asset: dict[str, Any]) -> list[str]:
    """收集资产登记镜头的标签与摘要，供检索文档收录镜头文本。

    镜头索引行只存起止时间戳与内容哈希，不含可检索文本；若资产文档也不收
    镜头文本，仅出现在镜头标签或摘要里的检索词会整条漏召回，镜头级检索因此
    永远 0 命中。这里只读取登记内容，不派生新字段。
    """
    metadata = asset.get("metadata")
    segments = metadata.get("video_segments") if isinstance(metadata, dict) else None
    if not isinstance(segments, list):
        return []
    values: list[str] = []
    for segment in segments:
        if not isinstance(segment, dict):
            continue
        tags = segment.get("tags")
        if isinstance(tags, list):
            values.extend(
                tag.strip() for tag in tags if isinstance(tag, str) and tag.strip()
            )
        summary = segment.get("summary")
        if isinstance(summary, str) and summary.strip():
            values.append(summary.strip())
    return values


def _asset_content_label_text(asset: dict[str, Any]) -> list[str]:
    """提取未屏蔽（auto / confirmed）的内容级标签文本，供 FTS5 检索投影。"""
    raw = asset.get("content_labels")
    if not isinstance(raw, list):
        return []
    values: list[str] = []
    for entry in raw:
        if not isinstance(entry, dict):
            continue
        if entry.get("status") not in {
            CONTENT_LABEL_STATUS_AUTO,
            CONTENT_LABEL_STATUS_CONFIRMED,
        }:
            continue
        label = entry.get("label")
        if isinstance(label, str) and label.strip():
            values.append(label.strip())
    return values


def _asset_search_document(
    asset: dict[str, Any], tags_map: dict[str, Any] | None = None
) -> dict[str, str] | None:
    """从资产记录提取可检索文档；缺 id 或名称的记录不进入索引。"""
    if not isinstance(asset, dict):
        return None
    asset_id = str(asset.get("asset_id") or asset.get("id") or "").strip()
    title = str(asset.get("name") or "").strip()
    if not asset_id or not title:
        return None
    tag_text = _resolved_asset_tag_names(asset, tags_map)
    content = " ".join(
        value for value in (
            str(asset.get("kind") or "").strip(),
            str(asset.get("display_path") or "").strip(),
            *tag_text,
            *_asset_content_label_text(asset),
            *_asset_shot_text(asset),
        ) if value
    )
    return {"asset_id": asset_id, "title": title, "content": content}


def shot_source_key(asset: dict[str, Any]) -> str:
    """素材侧内容指纹：镜头 hash 的「来源素材」维度。

    优先使用扫描期写入的真实文件 `sha256`，让同一素材的字节副本（不同
    `asset_id`、不同路径）仍能命中同一镜头哈希，保住跨资产查重能力；
    素材尚无真实指纹时退回稳定 `asset_id`，宁可漏报跨资产重复，也不
    再把不同素材折叠成同一 hash。
    """
    digest = str(asset.get("sha256") or "").strip().lower()
    if digest:
        return "sha256:" + digest
    asset_id = str(asset.get("asset_id") or asset.get("id") or "").strip()
    return "asset:" + asset_id


def shot_content_hash(segment: dict[str, Any], source_key: str) -> str:
    """按登记内容稳定计算镜头内容哈希（幂等与重建键）。

    哈希输入为来源素材指纹 + 注册表中登记的镜头内容字段（起止时间戳、
    标签、摘要），不含派生缩略图等可再生产物；同输入必得同哈希，重建
    前后一致。`source_key` 由 `shot_source_key()` 给出且必填：多源隔离的
    事故根因正是「只按区间/标签/摘要算哈希」，缺省来源会让不同素材的
    镜头再次塌缩成同一 hash。

    迁移说明：`content_hash` 只存在于可重建的 SQLite
    检索索引 `mvp1_shots`，JSON 注册表真源不落该字段，因此语义升级无需
    数据迁移脚本，升级后执行一次检索索引重建即可得到新哈希。
    """
    payload = {
        "source": str(source_key),
        "start_sec": float(segment["start_sec"]),
        "end_sec": float(segment["end_sec"]),
        "tags": list(segment.get("tags") or []),
        "summary": str(segment.get("summary") or ""),
    }
    canonical = json.dumps(
        payload, ensure_ascii=False, sort_keys=True, separators=(",", ":")
    )
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


def _asset_shot_rows(asset: dict[str, Any]) -> tuple[list[dict[str, Any]], int]:
    """把资产登记的 video_segments 转成镜头级索引行。

    只收敛字段完整且时间戳合法的段落，序号按收敛后顺序从 0 连续编号；
    非法段落跳过并计数返回，不伪造缺省时间戳。
    """
    asset_id = str(asset.get("asset_id") or asset.get("id") or "").strip()
    if not asset_id:
        return [], 0
    metadata = asset.get("metadata")
    segments = metadata.get("video_segments") if isinstance(metadata, dict) else None
    if not isinstance(segments, list):
        return [], 0
    root_id = str(asset.get("root_id") or asset.get("storage_root_id") or "")
    source_key = shot_source_key(asset)
    rows: list[dict[str, Any]] = []
    skipped = 0
    for segment in segments:
        if not isinstance(segment, dict):
            skipped += 1
            continue
        start = segment.get("start_sec")
        end = segment.get("end_sec")
        if isinstance(start, bool) or isinstance(end, bool):
            skipped += 1
            continue
        if not isinstance(start, (int, float)) or not isinstance(end, (int, float)):
            skipped += 1
            continue
        try:
            start_sec = float(start)
            end_sec = float(end)
        except (TypeError, ValueError, OverflowError):
            skipped += 1
            continue
        if not (math.isfinite(start_sec) and math.isfinite(end_sec)):
            skipped += 1
            continue
        if start_sec < 0 or end_sec <= start_sec:
            skipped += 1
            continue
        rows.append({
            "asset_id": asset_id,
            "root_id": root_id,
            "shot_index": len(rows),
            "start_sec": start_sec,
            "end_sec": end_sec,
            "content_hash": shot_content_hash(segment, source_key),
        })
    return rows, skipped


def _configure_search_index_engine(engine: Any) -> None:
    """为检索索引连接启用 WAL + NORMAL，降低富化批次逐提交 fsync 开销。

    检索索引是可重建的派生数据；持久化档位与注册表 SQLite 保持一致。
    只通过公开属性缺失时安全跳过，兼容测试替身引擎。
    """
    connection = getattr(engine, "_db", None)
    if connection is None:
        return
    try:
        connection.execute("PRAGMA journal_mode=WAL")
        connection.execute("PRAGMA synchronous=NORMAL")
    except sqlite3.Error:
        return

CONTENT_LABEL_SOURCE_MANUAL = "manual"
CONTENT_LABEL_SOURCE_VLM = "vlm"
CONTENT_LABEL_STATUS_AUTO = "auto"
CONTENT_LABEL_STATUS_CONFIRMED = "confirmed"
CONTENT_LABEL_STATUS_REJECTED = "rejected"
MAX_CONTENT_LABELS = 200
MAX_CONTENT_LABEL_LENGTH = 80
MAX_CONTENT_LABEL_MODEL_LENGTH = 256

def delete_asset_search_documents(asset_ids: list[str], *, strict: bool = False) -> None:
    """批量删除 SQLite 全文与向量检索索引中的资产与分镜。

    按 asset_id 逐条删除，重复调用无副作用。
    ``strict=True`` 时把底层故障抛给调用方（补偿路径需要知道有没有清干净）；
    默认只记警告，保持既有调用方「删不掉也不阻断主流程」的行为。

    **不是**事后的安全恢复入口：删除只认 ID、不看注册表，而 ``asset_id`` 会被别的
    写入复用，此时删掉的是复用方的文档（它的记录与媒体文件仍在）。清理失败的补完
    请走 ``compensate_lut_render_outputs``，那里会先判定归属。
    """
    if not asset_ids:
        return
    from gw.core.sqlite_vec_engine import SQLiteVecEngine
    db_path = storage.data_root() / ASSET_SEARCH_INDEX_FILENAME
    if not db_path.exists():
        return
    try:
        with SQLiteVecEngine(db_path) as engine:
            for aid in asset_ids:
                engine.delete_document(aid)
                engine.delete_shots(aid)
    except Exception:
        if strict:
            raise
        _LOGGER.warning(
            "检索索引删除失败，可按 asset_id 重试清理: %s", asset_ids, exc_info=True
        )
