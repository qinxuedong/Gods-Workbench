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

"""资产注册表只读快照缓存、移除根过滤与扫描基线投影。"""

from __future__ import annotations

import contextlib
import json
import os
import threading
from collections.abc import Iterable
from pathlib import Path
from typing import Any

from gw.asset_registry import store as registry_store
from gw.asset_registry.repo.store import (
    NS_REGISTRY,
    _asset_has_index_excluded_path_component,
    _blank,
    _freeze_snapshot,
    _recover_user_lut_import,
    _visible,
)
from gw.core import runtime_paths, storage
from gw.core.errors import CleanroomException

_REGISTRY_SNAPSHOT_CACHE: tuple[tuple[str, int, int, int], dict[str, Any]] | None = None
_REGISTRY_SNAPSHOT_LOCK = threading.Lock()
_SNAPSHOT_PATHS_CACHE: tuple[tuple[Any, ...], Path, Path] | None = None
_SNAPSHOT_PATHS_CACHE_LOCK = threading.Lock()

def _snapshot_paths() -> tuple[Path, Path]:
    global _SNAPSHOT_PATHS_CACHE

    configuration = tuple(
        (name, os.environ.get(name)) for name in runtime_paths.RUNTIME_PATH_ENV_NAMES
    )
    with _SNAPSHOT_PATHS_CACHE_LOCK:
        cached = _SNAPSHOT_PATHS_CACHE
    if cached is not None and cached[0] == configuration:
        return cached[1], cached[2]
    registry_path = storage.file_for(NS_REGISTRY)
    allowed_roots_path = storage.file_for("allowed_roots")
    with _SNAPSHOT_PATHS_CACHE_LOCK:
        _SNAPSHOT_PATHS_CACHE = (configuration, registry_path, allowed_roots_path)
    return registry_path, allowed_roots_path


def _registry_snapshot_signature(path: Path) -> tuple[str, int, int, int]:
    try:
        info = path.stat()
    except OSError:
        return ("", 0, 0, 0)
    return (
        os.path.normcase(os.path.abspath(path)),
        info.st_mtime_ns,
        info.st_size,
        getattr(info, "st_ino", 0),
    )


def _registry_storage_signature(registry_path: Path) -> tuple[Any, ...]:
    """注册表存储签名：SQLite 激活时纳入 change_seq，否则沿用 JSON 文件签名。"""
    db_path = registry_store.db_path_for_registry(registry_path)
    seq = registry_store.read_change_seq(db_path)
    json_signature = _registry_snapshot_signature(registry_path)
    if seq is not None:
        return (
            "sqlite",
            os.path.normcase(os.path.abspath(db_path)),
            int(seq),
            json_signature,
        )
    return ("json", json_signature)


def readonly_registry_snapshot() -> dict[str, Any]:
    """返回只读注册表快照，同一文件版本内复用已解析的 JSON 对象。

    ``JsonState.read`` 每次都重新反序列化整份注册表；镜头检索单请求原本要
    读取十几次（每个候选资产详情各一次），5,000+ 资产规模下成为主要延迟。
    这里只缓存「同一文件版本」的解析结果，不改变读取内容的可见性与顺序；
    文件签名在读前/读后不一致时不缓存，避免把并发写入的半新数据钉死。

    缓存值采用类型兼容的冻结视图，调用方原地改写会抛 TypeError 而
    不是污染缓存；读失败/文件损坏（ok=False）与文件不存在（合法空态）都返回
    与 ``JsonState.read`` 相同的空表且**不写缓存**，下一次请求继续读盘。
    读盘仍只经 ``storage.load`` 一次（``load_with_status`` 委托），因此
    ``storage.load`` 的调用次数即可精确代表注册表解析次数。

    SQLite 主存储激活时改走单只读事务读取并按 ``change_seq`` 缓存
    （任何提交都会推进变更号令缓存失效）；SQLite 未激活时完全保留上述旧路径。
    """
    global _REGISTRY_SNAPSHOT_CACHE
    _recover_user_lut_import()
    path, _ = _snapshot_paths()
    db_path = registry_store.db_path_for_registry(path)
    if registry_store.read_change_seq(db_path) is not None:
        # 常见路径（无外部新 JSON）不取注册表写锁：WAL 读事务与写事务互不阻塞；
        # 仅在确实检测到外部新 JSON 时才进锁做整库重导入。
        with contextlib.suppress(Exception):  # 外部 JSON 同步失败时回退既有 SQLite 快照
            if registry_store.external_json_changed(path):
                with storage.namespace_lock(NS_REGISTRY):
                    registry_store.sync_external_json_locked(
                        path, NS_REGISTRY, strict=False, global_storage=True
                    )
        seq = registry_store.read_change_seq(db_path)
        if seq is not None:
            db_key = os.path.normcase(os.path.abspath(db_path))
            signature = ("sqlite", db_key, int(seq))
            with _REGISTRY_SNAPSHOT_LOCK:
                cached = _REGISTRY_SNAPSHOT_CACHE
            if cached is not None and cached[0] == signature:
                return cached[1]
            pair = registry_store.read_full_with_seq(db_path)
            if pair is not None:
                raw, seq_after = pair
                after = ("sqlite", db_key, int(seq_after))
                frozen = _freeze_snapshot(raw)
                if after == signature:
                    with _REGISTRY_SNAPSHOT_LOCK:
                        _REGISTRY_SNAPSHOT_CACHE = (after, frozen)
                return frozen
    before = _registry_snapshot_signature(path)
    with _REGISTRY_SNAPSHOT_LOCK:
        cached = _REGISTRY_SNAPSHOT_CACHE
    if cached is not None and cached[0] == before:
        return cached[1]
    raw, ok = storage.load_with_status(NS_REGISTRY, None)
    after = _registry_snapshot_signature(path)
    if raw is None or not ok:
        return _blank()
    frozen = _freeze_snapshot(raw)
    if after == before:
        with _REGISTRY_SNAPSHOT_LOCK:
            _REGISTRY_SNAPSHOT_CACHE = (after, frozen)
    return frozen


def removed_root_ids_for_search() -> set[str]:
    """停用来源根公共入口（QIN-616f）：与 ``_removed_root_ids_for_search`` 同口径，
    复用其按文件签名缓存的结果。镜头检索 handler 据此按请求计算一次后透传给
    各 ``visible_asset_from_snapshot`` 调用，避免热路径逐项重算三文件签名。
    """
    return _removed_root_ids_for_search()


def visible_asset_from_snapshot(
    raw: dict[str, Any],
    asset_id: str,
    *,
    hidden_filter=None,
    removed_root_ids: set[str] | None = None,
) -> dict[str, Any] | None:
    """从只读快照取镜头搜索可见登记；缺失、不可见、来源根移除或扫描排除返回 ``None``。

    供镜头检索下钻及最终输出复核使用：除 ``_visible`` 权限判定外，还沿用
    已移除来源根与索引扫描排除规则；跳过来源名、文件 stat、关联摘要等详情装饰。

    QIN-616f（Issue #935）：``removed_root_ids`` 允许调用方传入已算好的停用
    来源根集合，检索热路径按请求提升一次后复用（旧实现每次调用都重算三文件
    签名并随签名缓存放大 registry_snapshot 读取）；不传时行为与旧版相同。
    """
    assets = raw.get("assets") if isinstance(raw, dict) else None
    record = assets.get(asset_id) if isinstance(assets, dict) else None
    if hidden_filter is None:
        hidden_filter = mounted_asset_hidden_filter()
    if not isinstance(record, dict) or not _visible(record) or hidden_filter(record):
        return None
    if removed_root_ids is None:
        removed_root_ids = _removed_root_ids_for_search()
    if _is_removed_asset(record, removed_root_ids):
        return None
    if _asset_has_index_excluded_path_component(record):
        return None
    return record


def mounted_asset_hidden_filter():
    """构造单次读取共用的挂载目录隐藏判断器。"""
    from gw.settings.service import default_storage_settings_service

    hidden_keys = tuple(default_storage_settings_service.get_snapshot().hidden_asset_root_keys)
    if not hidden_keys:
        return lambda _asset: False
    from gw.asset_registry import index_jobs

    try:
        aliases, _ = index_jobs._cached_root_snapshot()
    except CleanroomException:
        # 身份映射暂时不可用时，对本地挂载资产失败关闭，避免隐藏配置失效泄漏。
        return lambda asset: bool(
            isinstance(asset, dict)
            and not asset.get("is_remote")
            and (asset.get("root_id") or asset.get("storage_root_id"))
        )
    return lambda asset: index_jobs.asset_hidden_by_mounted_root(asset, hidden_keys, aliases)

_REMOVED_ROOTS_CACHE: tuple[tuple[Any, ...], set[str]] | None = None
_REMOVED_ROOTS_CACHE_LOCK = threading.Lock()

def invalidate_removed_roots_cache() -> None:
    """在允许根、已移出登记来源或清除墓碑变化后主动失效停用根缓存。"""
    global _REMOVED_ROOTS_CACHE
    with _REMOVED_ROOTS_CACHE_LOCK:
        _REMOVED_ROOTS_CACHE = None


def _removed_root_ids_for_search() -> set[str]:
    """与 ``_removed_root_ids`` 完全同口径，但按文件签名复用结果。

    原实现每次调用都会经 ``root_facets`` 做来源挂载探测并反序列化整份注册表；
    镜头检索每请求都要判定停用根，逐次重算既慢又可能把离线盘的 0.75s 超时
    带进检索路径。这里在允许根、注册表或存储设置文件变化时重算一次，结果仍由
    ``_removed_root_ids`` 给出，不另造一套判定规则。
    """
    global _REMOVED_ROOTS_CACHE
    registry_path, allowed_roots_path = _snapshot_paths()
    storage_settings_path = registry_path.parent / "storage_settings.json"
    signature = (
        _registry_snapshot_signature(allowed_roots_path),
        _registry_storage_signature(registry_path),
        _registry_snapshot_signature(storage_settings_path),
    )
    with _REMOVED_ROOTS_CACHE_LOCK:
        cached = _REMOVED_ROOTS_CACHE
    if cached is not None and cached[0] == signature:
        return cached[1]
    result = _removed_root_ids()
    with _REMOVED_ROOTS_CACHE_LOCK:
        _REMOVED_ROOTS_CACHE = (signature, result)
    return result

_SCAN_BASELINE_TOP_FIELDS = (
    "asset_id",
    "root_id",
    "storage_root_id",
    "canonical_relpath",
    "size_bytes",
    "modified_at",
    "scan_version",
    "content_fingerprint",
    "sha256",
    "hash_mode",
    "full_sha256_cache",
    "duration",
    "width",
    "height",
    "codec",
)
_SCAN_BASELINE_META_FIELDS = (
    "generation",
    "video_metadata",
    "video_segments",
    "image_metadata",
    "audio_metadata",
    "lut",
)

def _project_scan_baseline_record(
    asset: Any, *, fallback_asset_id: str = ""
) -> tuple[tuple[str, str], dict[str, Any]] | None:
    if not isinstance(asset, dict):
        return None
    root_id = str(asset.get("root_id") or "")
    canonical_relpath = str(asset.get("canonical_relpath") or "")
    if not root_id or not canonical_relpath:
        return None
    projected: dict[str, Any] = {}
    for field in _SCAN_BASELINE_TOP_FIELDS:
        if field in asset:
            projected[field] = asset[field]
    if not projected.get("asset_id") and fallback_asset_id:
        projected["asset_id"] = fallback_asset_id
    source_meta = asset.get("metadata")
    if isinstance(source_meta, dict):
        meta_proj = {
            field: source_meta[field]
            for field in _SCAN_BASELINE_META_FIELDS
            if field in source_meta
        }
        if meta_proj:
            projected["metadata"] = meta_proj
    return (root_id, canonical_relpath), projected


def _read_scan_baseline_from_sqlite(
    db_path: Path,
    scoped_roots: list[str] | None,
) -> dict[tuple[str, str], dict[str, Any]] | None:
    """从只读 SQLite 连接投影扫描基线；连接异常时返回 None 以回退快照。"""
    import sqlite3

    uri = f"file:{Path(db_path).resolve().as_posix()}?mode=ro"
    conn = sqlite3.connect(uri, uri=True, timeout=5.0)
    try:
        conn.execute("PRAGMA query_only = ON")
        conn.execute("PRAGMA busy_timeout = 5000")
        if scoped_roots is not None:
            placeholders = ",".join("?" for _ in scoped_roots)
            rows = conn.execute(
                "SELECT asset_id, payload FROM registry_assets "  # noqa: S608 - 仅由参数化占位符拼接
                f"WHERE root_id IN ({placeholders}) ORDER BY rowid",
                tuple(scoped_roots),
            ).fetchall()
        else:
            rows = conn.execute(
                "SELECT asset_id, payload FROM registry_assets ORDER BY rowid"
            ).fetchall()
        baseline: dict[tuple[str, str], dict[str, Any]] = {}
        for asset_id, payload in rows:
            try:
                asset = json.loads(payload)
            except (TypeError, ValueError):
                continue
            pair = _project_scan_baseline_record(
                asset, fallback_asset_id=str(asset_id or "")
            )
            if pair is not None:
                baseline[pair[0]] = pair[1]
        return baseline
    except sqlite3.Error:
        return None
    finally:
        conn.close()


def read_scan_baseline(
    root_ids: Iterable[str] | None = None,
    *,
    data_root: Path | None = None,
) -> dict[tuple[str, str], dict[str, Any]]:
    """扫描与续跑轻量基线只读投影。

    SQLite 激活时通过单只读连接按目标 root_id 投影最小字段集合，避免加载无关根
    与冗余字段；JSON 模式下回退 readonly_registry_snapshot() 并按同一字段集投影。
    """
    scoped_roots: list[str] | None = None
    if root_ids is not None:
        scoped_roots = sorted({str(r) for r in root_ids if str(r or "")})
        if not scoped_roots:
            return {}

    if data_root is not None:
        registry_path = Path(data_root) / f"{NS_REGISTRY}.json"
    else:
        registry_path, _ = _snapshot_paths()
    db_path = registry_store.db_path_for_registry(registry_path)

    if registry_store.read_change_seq(db_path) is not None:
        with contextlib.suppress(Exception):
            if registry_store.external_json_changed(registry_path):
                with storage.namespace_lock(NS_REGISTRY):
                    registry_store.sync_external_json_locked(
                        registry_path,
                        NS_REGISTRY,
                        strict=False,
                        global_storage=(data_root is None),
                    )
        if registry_store.read_change_seq(db_path) is not None:
            sqlite_result = _read_scan_baseline_from_sqlite(db_path, scoped_roots)
            if sqlite_result is not None:
                return sqlite_result

    snapshot = readonly_registry_snapshot()
    assets = snapshot.get("assets", {}) if isinstance(snapshot, dict) else {}
    scoped_set = set(scoped_roots) if scoped_roots is not None else None
    baseline: dict[tuple[str, str], dict[str, Any]] = {}
    for asset_id, asset in assets.items():
        if not isinstance(asset, dict):
            continue
        if scoped_set is not None and str(asset.get("root_id") or "") not in scoped_set:
            continue
        pair = _project_scan_baseline_record(
            asset, fallback_asset_id=str(asset_id or "")
        )
        if pair is not None:
            baseline[pair[0]] = pair[1]
    return baseline


def _read_json_snapshot_no_lock(path: Path) -> dict[str, Any]:
    """无锁读取由 os.replace 原子落盘的 JSON 快照，避免与并发写锁相互阻塞。"""
    try:
        with path.open(encoding="utf-8") as handle:
            value = json.load(handle)
    except (OSError, json.JSONDecodeError):
        return {}
    return value if isinstance(value, dict) else {}


def _extract_removed_root_ids(
    allowed_state: dict[str, Any],
    settings_state: dict[str, Any],
    reg_state: dict[str, Any],
) -> set[str]:
    removed: set[str] = set()
    for record in allowed_state.get("roots") or []:
        if isinstance(record, dict) and not record.get("active"):
            root_id = str(record.get("id") or "")
            if root_id:
                removed.add(root_id)
    for entry in settings_state.get("removed_extra_local_entries") or []:
        if not isinstance(entry, dict):
            continue
        for key in ("id", "kind"):
            sid = str(entry.get(key) or "").strip()
            if sid:
                removed.add(sid)
    purging = reg_state.get("purging_roots") or {}
    if isinstance(purging, dict):
        for pid, meta in purging.items():
            if pid:
                removed.add(str(pid))
            if isinstance(meta, dict):
                for tid in meta.get("target_ids") or []:
                    if tid:
                        removed.add(str(tid))
    return removed


def _removed_root_ids(data_root: Path | None = None) -> set[str]:
    """停用/正在清除的来源根 ID；覆盖允许根、已移出登记来源与清除墓碑。

    除 `allowed_roots.json` 中 `active=False` 的允许根 ID 外，同步读取
    `storage_settings.json` 中的 `removed_extra_local_entries`（覆盖仅挂
    `local_extra_*` 的资产）及 `asset_registry.json` 中的 `purging_roots` 墓碑。
    """
    if data_root is not None:
        # SQLite 激活时只读 purging_roots section，不加载旧 JSON 全量。
        db_path = registry_store.db_path_for_registry(Path(data_root) / "asset_registry.json")
        if registry_store.read_change_seq(db_path) is not None:
            sections = registry_store.read_sections(db_path, ("purging_roots",))
            reg_state: dict[str, Any] = {
                "purging_roots": sections.get("purging_roots") or {}
            }
        else:
            reg_state = _read_json_snapshot_no_lock(data_root / "asset_registry.json")
        return _extract_removed_root_ids(
            _read_json_snapshot_no_lock(data_root / "allowed_roots.json"),
            _read_json_snapshot_no_lock(data_root / "storage_settings.json"),
            reg_state,
        )
    try:
        allowed_state = storage._allowed_roots_state()
    except Exception:
        allowed_state = {}
    registry_path: Path | None = None
    try:
        registry_path, _ = _snapshot_paths()
        settings_state = _read_json_snapshot_no_lock(
            registry_path.parent / "storage_settings.json"
        )
    except Exception:
        settings_state = {}
    reg_state: dict[str, Any] = {}
    try:
        # SQLite 激活时只读根相关 section，既不反序列化也不冻结全库资产；
        # 旧 JSON 模式下才回退到整份只读快照。
        if registry_path is not None:
            db_path = registry_store.db_path_for_registry(registry_path)
            if registry_store.read_change_seq(db_path) is not None:
                sections = registry_store.read_roots_sections(db_path)
                reg_state = {
                    "purging_roots": sections.get("purging_roots") or {}
                }
            else:
                reg_state = readonly_registry_snapshot()
    except Exception:
        reg_state = {}
    return _extract_removed_root_ids(allowed_state, settings_state, reg_state)


def _is_removed_asset(asset: dict[str, Any], removed_root_ids: set[str]) -> bool:
    if asset.get("root_availability") == "removed":
        return True
    root_id = str(asset.get("root_id") or "")
    if root_id and root_id in removed_root_ids:
        return True
    storage_root_id = str(asset.get("storage_root_id") or "")
    return bool(storage_root_id and storage_root_id in removed_root_ids)

_RELATED_ASSET_FIELDS = (
    "id", "asset_id", "name", "kind", "status", "size", "size_bytes",
    "mime_type", "storage_root_id", "public_url", "is_remote", "created_at",
)

def _relation_target_index(raw: dict[str, Any]) -> dict[str, list[str]]:
    """按来源素材聚合出向关系的目标 id，保持登记顺序且去重。"""
    index: dict[str, list[str]] = {}
    for relation in raw.get("relations", []):
        from_id = str(relation.get("from_asset_id") or "")
        to_id = str(relation.get("to_asset_id") or "")
        if not from_id or not to_id or from_id == to_id:
            continue
        targets = index.setdefault(from_id, [])
        if to_id not in targets:
            targets.append(to_id)
    return index


def _related_assets_for(
    raw: dict[str, Any],
    asset: dict[str, Any],
    index: dict[str, list[str]] | None = None,
) -> list[dict[str, Any]]:
    """回填该素材已关联的素材摘要。

    关系是单向登记（来源 → 目标），这里只给出来源素材可见的关联对象，
    不反向补全，避免凭空造出对称关系。目标素材已被移除时跳过，不编造占位记录。
    """
    asset_id = str(asset.get("asset_id") or asset.get("id") or "")
    if not asset_id:
        return []
    targets = (index if index is not None else _relation_target_index(raw)).get(asset_id, [])
    if not targets:
        return []
    assets = raw.get("assets", {})
    related: list[dict[str, Any]] = []
    for target_id in targets:
        target = assets.get(target_id)
        if target is None:
            continue
        summary = {
            key: target.get(key)
            for key in _RELATED_ASSET_FIELDS
            if target.get(key) is not None
        }
        summary.setdefault("id", target_id)
        summary.setdefault("asset_id", target_id)
        related.append(summary)
    return related
