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

"""Phase 12 素材注册表的真实落盘数据源。

真实数据源：
- 注册表主体（资产/关系/标签/图片版本/预设/目录模板/项目实体/项目门/回收站/远程素材）
  落到 `core.storage.JsonState` 单实例 JSON，重启可恢复；
- 索引类操作真实遍历 `GW_ALLOWED_ROOTS`（未配置即失败关闭）；
- 远程素材用 `httpx` 做真实 HTTP 探测；网络失败如实降级，不编造元数据。

零伪造：稳定 ID 由 `storage.next_sequence()` 确定性生成，禁止随机/uuid；
写操作要求 `expected_version`（CAS），冲突 409。
证据边界：单实例 JSON；多 worker 并发写属部署方职责，未闭环。
"""

from __future__ import annotations

import contextlib
import io
import base64
import copy
import hashlib
import importlib.util
import json
import uuid
import logging
import math
import os
import re
import sqlite3
import struct
import threading
from collections import Counter
from datetime import datetime, timedelta, timezone
import zipfile
from pathlib import Path
from typing import Any, Dict, Iterable, List, Optional, Tuple

from pydantic import ValidationError

from gw.core import runtime_paths, storage
from gw.cinematography.schema import MasterEntityType
from gw.asset_registry import audit_sink
from gw.asset_registry import media_probe
from gw.asset_registry import store as registry_store
from gw.asset_registry.models import CinematographyAssetFilters
from gw.asset_registry.service import normalize_asset_query, parse_utc_datetime
from gw.core.errors import CleanroomException
from gw.workspaces import context as workspace_context
from gw.workspaces.model import MODE_NAS
from gw.workspaces.service import default_workspace_service

NS_REGISTRY = "asset_registry"
ASSET_SEARCH_INDEX_FILENAME = "asset_registry_search.sqlite3"
_SHOT_VECTOR_SETTINGS_NAMESPACE = "asset_shot_vector_settings"
DATA_STATUS_OK = "ok"
_ENTITY_FILTER_INDEX_CACHE_KEY: Optional[Tuple[str, str]] = None
_ENTITY_FILTER_INDEX_CACHE_VALUE: Tuple[
    Dict[str, Tuple[str, str]], Dict[str, set[str]], Dict[Tuple[str, str], set[str]]
] = ({}, {}, {})
_ENTITY_FILTER_INDEX_CACHE_LOCK = threading.RLock()
_LOGGER = logging.getLogger(__name__)


def _blank() -> Dict[str, Any]:
    return {
        "revision": 1,
        "assets": {},
        "relations": [],
        "tags": {},
        "image_versions": {},
        "presets": {},
        "directory_templates": {},
        "project_entities": {},
        "project_gates": {},
        "recycle_bin": {},
        "remote_assets": {},
        "outbox": {},
        "operations": [],
        "folders": {},
        "workspace_jobs": {},
        "team_preferences": {"team_id": None, "default_library_id": None, "default_folder_id": None,
                             "view": "grid", "sort": "newest", "version": 1},
        "features": {"thumbnail": True, "video_storyboard": False, "metadata": True,
                     "fulltext": True, "font": True, "model": True,
                     "index_automation": False},
        "index_automation": {"enabled": False, "interval_minutes": 60, "version": 1},
        "sequences": {},
    }


def state() -> registry_store.RegistryState:
    """注册表状态门面（QIN-722）：SQLite 行级主存储 + 旧 JSON 兼容读写。"""
    data_root = storage.data_root()
    _recover_user_lut_import(data_root)
    context = workspace_context.current_execution_context()
    if context is None:
        context = default_workspace_service.build_execution_context()
    if context.get("workspace_mode") == MODE_NAS and context.get("result_root"):
        # NAS 工作区的注册表写入落到映射后的结果根；本机工作区保持既有单一数据根。
        root = Path(str(context["result_root"]))
        legacy = workspace_context.json_state(root, NS_REGISTRY, _blank)
        return registry_store.RegistryState(
            root, NS_REGISTRY, _blank, legacy_state=legacy, global_storage=False
        )
    return registry_store.RegistryState(
        data_root,
        NS_REGISTRY,
        _blank,
        legacy_state=storage.JsonState(NS_REGISTRY, _blank),
        global_storage=True,
    )


def registry_sqlite_active() -> bool:
    """注册表 SQLite 主存储是否已激活（不触发惰性迁移）。"""
    checker = getattr(state(), "sqlite_active", None)
    if not callable(checker):
        return False
    try:
        return bool(checker())
    except Exception:
        return False


def read_registry_section(name: str, default: Any = None) -> Any:
    """只读单个注册表顶层 section；SQLite 激活时只读该 section 行，不加载全库。"""
    current = state()
    checker = getattr(current, "sqlite_active", None)
    reader = getattr(current, "read_section", None)
    if callable(checker) and callable(reader):
        try:
            active = bool(checker())
        except Exception:
            active = False
        if active:
            return reader(name, default)
    raw = current.read()
    if isinstance(raw, dict):
        return raw.get(name, default)
    return default


def update_registry_section(name: str, updater: Any) -> Any:
    """单 section 级读改写；SQLite 激活时只写该 section 行，否则走旧 mutate 语义。"""
    current = state()
    checker = getattr(current, "sqlite_active", None)
    updater_method = getattr(current, "update_section", None)
    if callable(checker) and callable(updater_method):
        try:
            active = bool(checker())
        except Exception:
            active = False
        if active:
            return updater_method(name, updater)

    def mutate(raw: Dict[str, Any]) -> Any:
        base = raw.get(name)
        if base is None:
            base = {}
        result = updater(base)
        raw[name] = base if result is None else result
        return result

    return current.mutate(mutate)


def resource_folder_registration_receipt(snapshot: dict[str, Any], receipt_id: str) -> dict[str, Any] | None:
    """冷读登记任务与索引收据同事务写入的专用确认记录。"""
    receipts = snapshot.get("resource_folder_registration_receipts", {})
    receipt = receipts.get(receipt_id) if isinstance(receipts, dict) else None
    return dict(receipt) if isinstance(receipt, dict) else None


def write_resource_folder_registration_receipt(
    raw: dict[str, Any], job: dict[str, Any]
) -> None:
    """仅供索引提交事务使用；登记归属与索引结果同一次原子落盘。"""
    registration = job.get("_resource_folder_registration")
    if not isinstance(registration, dict):
        return
    receipt_id = f"{job['job_id']}:{job['attempt']}"
    receipts = raw.setdefault("resource_folder_registration_receipts", {})
    receipts[receipt_id] = {
        "operation_id": str(registration.get("operation_id") or ""),
        "source_id": str(registration.get("source_id") or ""),
        "root_id": str(registration.get("root_id") or ""),
    }


# ---------------------------------------------------------------------------
# QIN-604：类型兼容的只读快照视图
# ---------------------------------------------------------------------------
# 不用 MappingProxyType 深冻结：镜头检索与来源根 facet 有 isinstance(x, dict)
# 判定（routes_asset_registry.py 的 metadata、index_jobs.py 的 bound_aliases），
# 代理类型会被判 False 而静默丢业务数据。dict / list 子类保持类型与所有读口径
# （dict(item) / {**item} / json.dumps / sorted / .values()）完全不变。
_FROZEN_MESSAGE = "只读注册表快照禁止原地修改（QIN-604）"


def _deny_mutation(*_args, **_kwargs):
    raise TypeError(_FROZEN_MESSAGE)


class _FrozenDict(dict):
    """dict 子类：只开放构造与读取，任何原地写一律 TypeError。"""

    __slots__ = ()
    __setitem__ = _deny_mutation
    __delitem__ = _deny_mutation
    __ior__ = _deny_mutation
    clear = _deny_mutation
    pop = _deny_mutation
    popitem = _deny_mutation
    setdefault = _deny_mutation
    update = _deny_mutation

    def __copy__(self):
        return _plain_snapshot_container(self)

    def __deepcopy__(self, memo):
        result: Dict[str, Any] = {}
        memo[id(self)] = result
        for key, value in self.items():
            result[copy.deepcopy(key, memo)] = copy.deepcopy(value, memo)
        return result

    def __reduce__(self):
        # copy.copy / pickle 重建时必须落到普通 dict，不能走被禁用的 __setitem__。
        return (dict, (list(self.items()),))


class _FrozenList(list):
    """list 子类：只开放构造与读取，任何原地写一律 TypeError。"""

    __slots__ = ()
    __setitem__ = _deny_mutation
    __delitem__ = _deny_mutation
    __iadd__ = _deny_mutation
    __imul__ = _deny_mutation
    append = _deny_mutation
    extend = _deny_mutation
    insert = _deny_mutation
    remove = _deny_mutation
    pop = _deny_mutation
    clear = _deny_mutation
    sort = _deny_mutation
    reverse = _deny_mutation

    def __copy__(self):
        return _plain_snapshot_container(self)

    def __deepcopy__(self, memo):
        result: List[Any] = []
        memo[id(self)] = result
        for value in self:
            result.append(copy.deepcopy(value, memo))
        return result

    def __reduce__(self):
        return (list, (list(self),))


def _plain_snapshot_container(value: Any) -> Any:
    """递归剥离冻结类型：copy.copy 等浅拷贝也返回完全普通的容器。"""
    if isinstance(value, dict):
        return {key: _plain_snapshot_container(item) for key, item in value.items()}
    if isinstance(value, list):
        return [_plain_snapshot_container(item) for item in value]
    if isinstance(value, tuple):
        return tuple(_plain_snapshot_container(item) for item in value)
    return value


def _freeze_snapshot(value: Any) -> Any:
    """把一次 json.load 的结果递归构造成只读视图（与解析同量级，只做一次）。"""
    if isinstance(value, dict):
        frozen = _FrozenDict()
        # 显式用基类方法填充：绕过子类被禁用的 __setitem__。
        dict.update(frozen, {key: _freeze_snapshot(item) for key, item in value.items()})
        return frozen
    if isinstance(value, list):
        return _FrozenList(_freeze_snapshot(item) for item in value)
    return value


#: 只读注册表快照缓存：键为注册表文件的 (规范路径, mtime_ns, 字节数) 签名。
#: 写操作经 storage.save 原子替换文件，签名随之变化，缓存自然失效；外部进程
#: 改写同样会被签名识别。缓存值只允许只读，调用方不得原地修改（QIN-565）。
_REGISTRY_SNAPSHOT_CACHE: Optional[Tuple[Tuple[str, int, int, int], Dict[str, Any]]] = None
_REGISTRY_SNAPSHOT_LOCK = threading.Lock()


#: 快照文件路径缓存：``storage.file_for`` 每次都会重跑三态路径校验（含逐级
#: lstat），在检索热路径上按运行时环境变量组合复用即可，环境切换自动失效。
_SNAPSHOT_PATHS_CACHE: Optional[Tuple[Tuple[Any, ...], Path, Path]] = None
_SNAPSHOT_PATHS_CACHE_LOCK = threading.Lock()


def _snapshot_paths() -> Tuple[Path, Path]:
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


def _registry_snapshot_signature(path: Path) -> Tuple[str, int, int, int]:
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


def _registry_storage_signature(registry_path: Path) -> Tuple[Any, ...]:
    """注册表存储签名（QIN-722）：SQLite 激活时纳入 change_seq，否则沿用 JSON 文件签名。"""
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


def readonly_registry_snapshot() -> Dict[str, Any]:
    """返回只读注册表快照，同一文件版本内复用已解析的 JSON 对象。

    ``JsonState.read`` 每次都重新反序列化整份注册表；镜头检索单请求原本要
    读取十几次（每个候选资产详情各一次），5,000+ 资产规模下成为主要延迟。
    这里只缓存「同一文件版本」的解析结果，不改变读取内容的可见性与顺序；
    文件签名在读前/读后不一致时不缓存，避免把并发写入的半新数据钉死。

    QIN-604：缓存值改为类型兼容的冻结视图，调用方原地改写会抛 TypeError 而
    不是污染缓存；读失败/文件损坏（ok=False）与文件不存在（合法空态）都返回
    与 ``JsonState.read`` 相同的空表且**不写缓存**，下一次请求继续读盘。
    读盘仍只经 ``storage.load`` 一次（``load_with_status`` 委托），因此
    ``storage.load`` 的调用次数即可精确代表注册表解析次数。

    QIN-722：SQLite 主存储激活时改走单只读事务读取并按 ``change_seq`` 缓存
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
    raw: Dict[str, Any],
    asset_id: str,
    *,
    hidden_filter=None,
    removed_root_ids: Optional[set[str]] = None,
) -> Optional[Dict[str, Any]]:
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


#: 词面召回索引缓存：与某个只读注册表快照对象绑定，文件改写后快照对象随之更换，
#: 缓存自动失效。只保留最近一份，不累积历史版本。
_SHOT_LEXICAL_CACHE: Optional[
    Tuple[Dict[str, Any], Tuple[Tuple[Any, str, Tuple[str, ...], bool, bool, str, str, bool], ...]]
] = None
_SHOT_LEXICAL_CACHE_LOCK = threading.Lock()


def _resolved_asset_tag_names(
    asset: Dict[str, Any], tags_map: Optional[Dict[str, Any]] = None
) -> List[str]:
    """解析资产标签文本：同时保留原始标签值及经 tags 表映射后的中文标签名。"""
    raw_tags = asset.get("tags")
    if not isinstance(raw_tags, list):
        return []
    resolved: List[str] = []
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
    asset: Dict[str, Any], tags_map: Optional[Dict[str, Any]] = None
) -> Tuple[str, ...]:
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


def _shot_lexical_rows(raw: Dict[str, Any]) -> Tuple[
    Tuple[str, Tuple[Tuple[Any, str, Tuple[str, ...], str, str], ...]], ...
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
    rows: List[Tuple[Any, str, Tuple[str, ...], str, str]] = []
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
    chunks: List[Tuple[str, Tuple[Tuple[Any, str, Tuple[str, ...], str, str], ...]]] = []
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


#: 已停用来源根集合的签名缓存：键为（允许根文件, 注册表文件, 存储设置文件）签名。
_REMOVED_ROOTS_CACHE: Optional[Tuple[Tuple[Any, ...], set[str]]] = None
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


def keyword_recalled_asset_ids(
    raw: Dict[str, Any], query: str, limit: int
) -> List[str]:
    """镜头检索的词面候选 id：与 ``list_assets`` 旧口径逐项等价，仅去掉无关开销。

    等价口径：可见性 / 隐藏内置 / 已移除来源根过滤，名称、稳定 ID、资产标签、
    镜头标签与摘要的子串匹配，按 ``asset_id`` 升序取前 ``min(limit*3, 100)`` 条
    并去重。详情装饰（来源名、文件 stat、关联摘要）与挂载探测不参与候选 id 的
    产生，故按文件签名缓存复用；召回集合与顺序不变（QIN-565 / AC2）。
    """
    candidate_limit = min(max(limit * 3, limit), 100)
    needle = query.casefold()
    removed_ids = _removed_root_ids_for_search()
    hidden_filter = mounted_asset_hidden_filter()
    assets_by_id = raw.get("assets", {}) if isinstance(raw, dict) else {}
    matched: List[Tuple[Any, str]] = []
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
    asset_ids: List[str] = []
    for _, asset_id in matched[:candidate_limit]:
        if asset_id and asset_id not in asset_ids:
            asset_ids.append(asset_id)
    return asset_ids


def _seq(raw: Dict[str, Any], prefix: str, taken: Any = None) -> str:
    """生成确定性序号 ID；同时参考 sequences 与目标集合已有键，避免跨集合冲突。

    注意：必须传入目标集合的现有键（如 raw["tags"].keys()），否则不同集合会
    各自从 0001 开始并互相覆盖。
    """
    keys = list(raw.setdefault("sequences", {}).keys())
    if taken is not None:
        keys.extend(list(taken))
    return storage.next_sequence(prefix, keys)


def _asset_sequence_start(raw: Dict[str, Any]) -> int:
    """一次读取现有资产 ID 高水位，避免扫描时每新增一条都重扫完整集合。"""
    next_id = storage.next_sequence(
        "ast_", [*raw.get("sequences", {}).keys(), *raw.get("assets", {}).keys()]
    )
    return int(next_id[len("ast_"):])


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
) -> Optional[Tuple[Tuple[str, str], Dict[str, Any]]]:
    if not isinstance(asset, dict):
        return None
    root_id = str(asset.get("root_id") or "")
    canonical_relpath = str(asset.get("canonical_relpath") or "")
    if not root_id or not canonical_relpath:
        return None
    projected: Dict[str, Any] = {}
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


def read_scan_baseline(
    root_ids: Optional[Iterable[str]] = None,
    *,
    data_root: Optional[Path] = None,
) -> Dict[Tuple[str, str], Dict[str, Any]]:
    """QIN-723：扫描与续跑轻量基线只读投影。

    SQLite 激活时通过单只读连接按目标 root_id 投影最小字段集合，避免加载无关根
    与冗余字段；JSON 模式下回退 readonly_registry_snapshot() 并按同一字段集投影。
    """
    scoped_roots: Optional[List[str]] = None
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
        with contextlib.suppress(Exception):  # 外部 JSON 同步失败时回退既有 SQLite 快照
            if registry_store.external_json_changed(registry_path):
                with storage.namespace_lock(NS_REGISTRY):
                    registry_store.sync_external_json_locked(
                        registry_path,
                        NS_REGISTRY,
                        strict=False,
                        global_storage=(data_root is None),
                    )
        if registry_store.read_change_seq(db_path) is not None:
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
                baseline: Dict[Tuple[str, str], Dict[str, Any]] = {}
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
                pass
            finally:
                conn.close()

    snapshot = readonly_registry_snapshot()
    assets = snapshot.get("assets", {}) if isinstance(snapshot, dict) else {}
    scoped_set = set(scoped_roots) if scoped_roots is not None else None
    baseline = {}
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


def allocate_asset_sequence_in_tx(
    tx: Any,
    count: int,
    *,
    cache: Optional[Dict[str, Any]] = None,
) -> int:
    """QIN-723：在 SQLite 注册表行级事务内按数值口径分配连续 ast_XXXX 序号。

    在 repository.py 模块边界内隔离对 ``tx._conn`` 的访问；仅在首次或检测到
    ``change_seq`` 被外部写者推进时查询主键覆盖索引 ``asset_id``，并将本次分配的
    最高键写回 ``sequences`` section。调用方在 ``tx.bump_change_seq()`` 且事务提交
    成功后将 ``cache["expected_change_seq"]`` 同步为新序号，后续批次即可 O(1) 递增。
    """
    if count <= 0:
        return 0
    current_change_seq = tx.get_meta("change_seq", 0)
    if (
        isinstance(cache, dict)
        and isinstance(cache.get("next_seq"), int)
        and int(cache["next_seq"]) >= 1
        and cache.get("expected_change_seq") == current_change_seq
    ):
        start = int(cache["next_seq"])
    else:
        sequences_raw = tx.get_section("sequences", {})
        seq_keys = list(sequences_raw.keys()) if isinstance(sequences_raw, dict) else []
        rows = tx._conn.execute(
            "SELECT asset_id FROM registry_assets WHERE asset_id LIKE 'ast_%'"
        ).fetchall()
        asset_keys = [str(row[0]) for row in rows if row and row[0]]
        next_id = storage.next_sequence("ast_", [*seq_keys, *asset_keys])
        start = int(next_id[len("ast_"):])
    highest_key = f"ast_{start + count - 1:04d}"
    sequences = tx.get_section("sequences", {})
    if not isinstance(sequences, dict):
        sequences = {}
    sequences[highest_key] = True
    tx.set_section("sequences", sequences)
    if isinstance(cache, dict):
        cache["pending_next_seq"] = start + count
    return start


def _bump(raw: Dict[str, Any]) -> int:
    raw["revision"] = int(raw.get("revision", 1)) + 1
    return raw["revision"]


def _collection_revision(raw: Dict[str, Any]) -> int:
    """列表分页游标版本：排除仅回写技术元数据的 enrich-only 递增（QIN-735）。"""
    revision = int(raw.get("revision", 1))
    enrich_only = int(raw.get("enrich_only_revisions", 0) or 0)
    return max(1, revision - max(0, enrich_only))


def _cas(raw: Dict[str, Any], expected: Optional[int], *, required: bool = False) -> None:
    """CAS：需要版本的写操作拒绝缺失值，过期版本返回 409。"""
    current = int(raw.get("revision", 1))
    if expected is None and not required:
        return
    if type(expected) is not int or expected < 1:
        raise CleanroomException(400, "INVALID_REQUEST", "expected_version 必须为正整数")
    if expected != current:
        raise CleanroomException(
            409, "VERSION_CONFLICT", "注册表版本冲突，请重新读取后重试",
            extra={"expected_version": expected, "current_version": current},
            expose_extra_fields={"expected_version", "current_version"},
        )


def _visible(record: Dict[str, Any]) -> bool:
    """asset_visible 的旧数据容错：metadata 为 None 或非 dict 时按空 metadata 判定。"""
    from gw.core.asset_visibility import asset_visible
    if not isinstance(record.get("metadata"), dict):
        record = {**record, "metadata": {}}
    return asset_visible(record)


def _is_builtin_record(record: Dict[str, Any]) -> bool:
    """QIN-553：内置分发资产（QIN-553 内置 LUT 包以 metadata.builtin=True 标记）。"""
    metadata = record.get("metadata")
    return isinstance(metadata, dict) and metadata.get("builtin") is True


def _hidden_builtin(record: Dict[str, Any]) -> bool:
    """QIN-621：已取消内置 LUT 隐藏功能，所有未删内置条目一律可见。"""
    del record
    return False


def _read_json_snapshot_no_lock(path: Path) -> Dict[str, Any]:
    """无锁读取由 os.replace 原子落盘的 JSON 快照，避免与并发写锁相互阻塞。"""
    try:
        with path.open(encoding="utf-8") as handle:
            value = json.load(handle)
    except (OSError, json.JSONDecodeError):
        return {}
    return value if isinstance(value, dict) else {}


def _extract_removed_root_ids(
    allowed_state: Dict[str, Any],
    settings_state: Dict[str, Any],
    reg_state: Dict[str, Any],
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


def _removed_root_ids(data_root: Optional[Path] = None) -> set[str]:
    """停用/正在清除的来源根 ID；覆盖允许根、已移出登记来源与清除墓碑。

    QIN-598：除 `allowed_roots.json` 中 `active=False` 的允许根 ID 外，同步读取
    `storage_settings.json` 中的 `removed_extra_local_entries`（覆盖仅挂
    `local_extra_*` 的资产）及 `asset_registry.json` 中的 `purging_roots` 墓碑。
    """
    if data_root is not None:
        # QIN-722：SQLite 激活时只读 purging_roots section，不加载旧 JSON 全量。
        db_path = registry_store.db_path_for_registry(Path(data_root) / "asset_registry.json")
        if registry_store.read_change_seq(db_path) is not None:
            sections = registry_store.read_sections(db_path, ("purging_roots",))
            reg_state: Dict[str, Any] = {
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
    registry_path: Optional[Path] = None
    try:
        registry_path, _ = _snapshot_paths()
        settings_state = _read_json_snapshot_no_lock(
            registry_path.parent / "storage_settings.json"
        )
    except Exception:
        settings_state = {}
    reg_state: Dict[str, Any] = {}
    try:
        # QIN-775：SQLite 激活时只读根相关 section，既不反序列化也不冻结全库资产；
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


def _is_removed_asset(asset: Dict[str, Any], removed_root_ids: set[str]) -> bool:
    if asset.get("root_availability") == "removed":
        return True
    root_id = str(asset.get("root_id") or "")
    if root_id and root_id in removed_root_ids:
        return True
    storage_root_id = str(asset.get("storage_root_id") or "")
    if storage_root_id and storage_root_id in removed_root_ids:
        return True
    return False


def _iso_from_epoch(seconds: Any) -> str:
    """把文件系统时间戳转成与 ``storage.now_iso()`` 同口径的 ISO 8601 UTC 字符串。"""
    try:
        value = float(seconds)
    except (TypeError, ValueError, OverflowError):
        return ""
    if not math.isfinite(value) or value <= 0:
        return ""
    return datetime.fromtimestamp(value, timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _source_display_names(
    facets: Optional[Iterable[Dict[str, Any]]] = None,
) -> Dict[str, str]:
    """来源 ID 到显示名映射：与左栏资产库同源（``root_facets``），不另存副本。

    调用方可传入同一请求内已算好的 ``root_facets`` 结果（QIN-582 请求内复用），
    避免为取显示名再跑一遍探测链；未传入时才自行取一次。异常时按空表处理——
    宁可显示名缺失，也不能让一次探测失败把整个列表请求打成 500。
    """
    from gw.asset_registry import index_jobs

    names: Dict[str, str] = {}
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


def _asset_source_names(asset: Dict[str, Any], names: Dict[str, str]) -> List[str]:
    """返回素材登记所在来源库的显示名；来源登记不可解析时退回物理根名。"""
    for key in ("storage_root_id", "root_id"):
        name = names.get(str(asset.get(key) or ""), "")
        if name:
            return [name]
    return []


def _asset_modified_at(asset: Dict[str, Any], raw: Dict[str, Any]) -> str:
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
    items: Iterable[Dict[str, Any]],
    *,
    raw: Optional[Dict[str, Any]] = None,
    resolve_modified: bool = True,
    root_facets: Optional[Iterable[Dict[str, Any]]] = None,
) -> List[Dict[str, Any]]:
    """补下发真实来源库名与文件修改时间（QIN-539 / GitHub #592）。

    - ``source_names``：素材登记所在来源库的显示名（与左栏一致）；前端在多来源
      条目上沿用既有「N 库」渲染。
    - ``storage_root_name``：``source_names`` 首位，供只取单值的旧渲染复用。
    - ``modified_at``：文件修改时间（ISO 8601 UTC）。索引期已落盘则直接取用；
      历史条目仅在缺失时兜底 stat 一次，取不到就留空，不编造时间。

    只装饰调用方给到的条目（分页后的当前页），不对全库逐条 stat。
    """
    snapshot = raw if raw is not None else state().read()
    names = _source_display_names(root_facets)
    decorated: List[Dict[str, Any]] = []
    # QIN-604：同一展示路径在当前页出现多次时（重复登记、批量造数），只解析
    # 一次真实文件与 stat；键含版本标记，带图片版本的条目仍逐条按原口径解析。
    modified_cache: Dict[str, str] = {}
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
        # 【QIN-793 AC2】确保列表与详情响应稳定序列化已入库的宽高/帧率/时长/码率，
        # 避免仅存放在 metadata（含 QIN-787 的 metadata.audio_metadata.bit_rate）时前端首帧漏读。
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


def _require(raw: Dict[str, Any], asset_id: str) -> Dict[str, Any]:
    item = raw["assets"].get(asset_id)
    if item is None or not _visible(item):
        raise CleanroomException(404, "ASSET_NOT_FOUND", "素材 %s 不存在" % asset_id)
    return item


def _plain_asset(asset_id: str, name: str, kind: str, **extra: Any) -> Dict[str, Any]:
    payload = {
        "id": asset_id, "asset_id": asset_id, "name": name, "kind": kind, "archived": False,
        "hidden": False, "version": 1, "created_at": storage.now_iso(), "updated_at": storage.now_iso(),
        "tags": [], "relations": [], "display_path": None, "metadata": {},
    }
    payload.update({k: v for k, v in extra.items() if v is not None})
    return payload


# 关联素材投影字段：只暴露前端渲染关联卡片所需的最小子集。
# 不外泄磁盘绝对路径、存储根真实位置与内部元数据；缩略图 URL 由前端按 asset_id 拼接。
_RELATED_ASSET_FIELDS = (
    "id", "asset_id", "name", "kind", "status", "size", "size_bytes",
    "mime_type", "storage_root_id", "public_url", "is_remote", "created_at",
)


def _relation_target_index(raw: Dict[str, Any]) -> Dict[str, List[str]]:
    """按来源素材聚合出向关系的目标 id，保持登记顺序且去重。"""
    index: Dict[str, List[str]] = {}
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
    raw: Dict[str, Any],
    asset: Dict[str, Any],
    index: Optional[Dict[str, List[str]]] = None,
) -> List[Dict[str, Any]]:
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
    related: List[Dict[str, Any]] = []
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


def _asset_shot_text(asset: Dict[str, Any]) -> List[str]:
    """收集资产登记镜头的标签与摘要，供检索文档收录镜头文本（MVP1-T7/F2）。

    镜头索引行只存起止时间戳与内容哈希，不含可检索文本；若资产文档也不收
    镜头文本，仅出现在镜头标签或摘要里的检索词会整条漏召回，镜头级检索因此
    永远 0 命中。这里只读取登记内容，不派生新字段。
    """
    metadata = asset.get("metadata")
    segments = metadata.get("video_segments") if isinstance(metadata, dict) else None
    if not isinstance(segments, list):
        return []
    values: List[str] = []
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


def _asset_content_label_text(asset: Dict[str, Any]) -> List[str]:
    """提取未屏蔽（auto / confirmed）的内容级标签文本，供 FTS5 检索投影。"""
    raw = asset.get("content_labels")
    if not isinstance(raw, list):
        return []
    values: List[str] = []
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
    asset: Dict[str, Any], tags_map: Optional[Dict[str, Any]] = None
) -> Optional[Dict[str, str]]:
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


def shot_source_key(asset: Dict[str, Any]) -> str:
    """素材侧内容指纹：镜头 hash 的「来源素材」维度（QIN-468）。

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


def shot_content_hash(segment: Dict[str, Any], source_key: str) -> str:
    """按登记内容稳定计算镜头内容哈希（MVP1-AC2/AC10 幂等与重建键）。

    哈希输入为来源素材指纹 + 注册表中登记的镜头内容字段（起止时间戳、
    标签、摘要），不含派生缩略图等可再生产物；同输入必得同哈希，重建
    前后一致。`source_key` 由 `shot_source_key()` 给出且必填：QIN-468 的
    事故根因正是「只按区间/标签/摘要算哈希」，缺省来源会让不同素材的
    镜头再次塌缩成同一 hash。

    迁移说明（QIN-468 / AC3）：`content_hash` 只存在于可重建的 SQLite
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


def _asset_shot_rows(asset: Dict[str, Any]) -> Tuple[List[Dict[str, Any]], int]:
    """把资产登记的 video_segments 转成镜头级索引行（MVP1-T1 契约）。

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
    rows: List[Dict[str, Any]] = []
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


def _sync_asset_shot_rows(
    engine: Any,
    asset: Dict[str, Any],
    *,
    embedder: Any = None,
    frame_decoder: Any = None,
    vector_ready: bool | None = None,
) -> int:
    """按资产整组刷新镜头行；返回写入行数。

    只处理声明了 ``video_segments`` 的资产（图片等零额外写入）；先删后写保证
    重扫与重切分都不残留旧镜头行，写入内容与 ``rebuild_search_index`` 完全一致。
    """
    metadata = asset.get("metadata")
    if not isinstance(metadata, dict):
        return 0
    if not isinstance(metadata.get("video_segments"), list):
        return 0
    asset_id = str(asset.get("asset_id") or asset.get("id") or "").strip()
    if not asset_id:
        return 0
    rows, _skipped = _asset_shot_rows(asset)
    engine.replace_asset_shots(asset_id, rows)
    if vector_ready is None:
        vector_ready = shot_vector_enabled() and shot_vector_model_status()["ready"]
    if rows and vector_ready and frame_decoder is not None:
        try:
            refresh_asset_shot_vectors(
                engine, asset, embedder=embedder, frame_decoder=frame_decoder
            )
        except Exception as exc:
            _LOGGER.warning(
                "镜头向量生成降级，基础索引已保留：%s", type(exc).__name__
            )
    return len(rows)


def _sync_asset_shot_rows_batch(
    engine: Any,
    assets: Iterable[Dict[str, Any]],
    *,
    embedder: Any = None,
    frame_decoder: Any = None,
    vector_ready: bool = False,
) -> int:
    """批量刷新多个资产的镜头行；无旧镜头残留时合并为单事务写入。

    QIN-722：富化批次逐资产调用 ``replace_asset_shots`` 会触发每资产一次
    独立提交；这里先探测各资产既有镜头序号，无残留时收集到
    ``batch_upsert_shots`` 一次提交，仅在确实需要删除旧镜头或超出探测上限
    时回退逐资产原子替换，语义与 ``_sync_asset_shot_rows`` 保持一致。
    """
    pending_rows: List[Dict[str, Any]] = []
    vector_jobs: List[Tuple[Dict[str, Any], List[Dict[str, Any]]]] = []
    total_rows = 0
    for asset in assets:
        metadata = asset.get("metadata")
        if not isinstance(metadata, dict):
            continue
        if not isinstance(metadata.get("video_segments"), list):
            continue
        asset_id = str(asset.get("asset_id") or asset.get("id") or "").strip()
        if not asset_id:
            continue
        rows, _skipped = _asset_shot_rows(asset)
        total_rows += len(rows)
        if not rows:
            engine.replace_asset_shots(asset_id, [])
            continue
        probe_limit = 1000
        existing = engine.list_shots(asset_id=asset_id, limit=probe_limit)
        existing_indexes = {int(record.shot_index) for record in existing}
        new_indexes = {int(row["shot_index"]) for row in rows}
        if existing_indexes - new_indexes or len(existing) >= probe_limit:
            engine.replace_asset_shots(asset_id, rows)
        else:
            pending_rows.extend(rows)
        if vector_ready and frame_decoder is not None:
            vector_jobs.append((asset, rows))
    if pending_rows:
        engine.batch_upsert_shots(pending_rows)
    for asset, _rows in vector_jobs:
        try:
            refresh_asset_shot_vectors(
                engine, asset, embedder=embedder, frame_decoder=frame_decoder
            )
        except Exception as exc:
            _LOGGER.warning(
                "镜头向量生成降级，基础索引已保留：%s", type(exc).__name__
            )
    return total_rows


def shot_vector_enabled() -> bool:
    """读取镜头向量开关；缺少设置时默认关闭。"""
    value = storage.load(_SHOT_VECTOR_SETTINGS_NAMESPACE, {})
    return isinstance(value, dict) and value.get("enabled") is True


def set_shot_vector_enabled(enabled: bool) -> bool:
    """持久化镜头向量开关，关闭时保留已有向量。"""
    if not isinstance(enabled, bool):
        raise ValueError("enabled 必须是布尔值")
    state = storage.JsonState(_SHOT_VECTOR_SETTINGS_NAMESPACE, lambda: {"enabled": False})
    state.mutate(lambda value: value.update(enabled=enabled))
    return enabled


def shot_vector_model_status() -> Dict[str, Any]:
    """检测本地轻量 ONNX（FP16）或可选 PyTorch 嵌入依赖、权重缓存与真实探针状态。"""
    from gw.asset_registry.embedder import (
        DEFAULT_MODEL_ID,
        onnx_model_status,
        probe_onnx_runtime,
    )

    onnx_missing = []
    for name in ("onnxruntime", "numpy"):
        try:
            available = importlib.util.find_spec(name) is not None
        except (ImportError, ValueError):
            available = False
        if not available:
            onnx_missing.append(name)
    onnx_info = onnx_model_status(storage.data_root())
    onnx_deps_ready = not onnx_missing
    onnx_cached = bool(onnx_info.get("weights_cached"))
    probe = (
        probe_onnx_runtime(storage.data_root())
        if onnx_deps_ready and onnx_cached
        else None
    )
    probe_ok = bool(probe and probe.get("ok"))
    onnx_ready = onnx_deps_ready and onnx_cached and probe_ok
    onnx_error_code = (
        probe.get("error_code") if isinstance(probe, dict) else None
    )
    if onnx_deps_ready and onnx_cached and onnx_error_code is None and not probe_ok:
        onnx_error_code = "ONNX_PROBE_FAILED"

    torch_dependencies = ("torch", "transformers", "huggingface_hub")
    torch_missing = []
    for name in torch_dependencies:
        try:
            available = importlib.util.find_spec(name) is not None
        except (ImportError, ValueError):
            available = False
        if not available:
            torch_missing.append(name)
    model_dir = storage.data_root() / "models" / "embeddings" / (
        "models--" + DEFAULT_MODEL_ID.replace("/", "--")
    )
    torch_cached = False
    try:
        for snapshot in (model_dir / "snapshots").iterdir():
            if not snapshot.is_dir():
                continue
            has_config = (snapshot / "config.json").is_file()
            has_processor = (snapshot / "preprocessor_config.json").is_file()
            has_weights = any(
                (snapshot / filename).is_file()
                for filename in ("model.safetensors", "pytorch_model.bin")
            )
            has_sharded_weights = (
                (snapshot / "model.safetensors.index.json").is_file()
                and any(snapshot.glob("*.safetensors"))
            ) or (
                (snapshot / "pytorch_model.bin.index.json").is_file()
                and any(snapshot.glob("pytorch_model-*.bin"))
            )
            if has_config and has_processor and (has_weights or has_sharded_weights):
                torch_cached = True
                break
    except OSError:
        torch_cached = False
    torch_deps_ready = not torch_missing
    torch_ready = torch_deps_ready and torch_cached

    dependencies_ready = onnx_deps_ready or torch_deps_ready
    weights_cached = onnx_cached or torch_cached
    ready = onnx_ready or torch_ready
    runtime_backend = "onnx" if onnx_ready else "torch" if torch_ready else "none"
    device = "cpu" if onnx_ready else ("cpu" if torch_ready else None)
    missing_dependencies = [] if dependencies_ready else torch_missing
    return {
        "model_id": DEFAULT_MODEL_ID,
        "dependencies_ready": dependencies_ready,
        "missing_dependencies": missing_dependencies,
        "weights_cached": weights_cached,
        "ready": ready,
        "runtime_backend": runtime_backend,
        "device": device,
        "onnx_dependencies_ready": onnx_deps_ready,
        "onnx_missing_dependencies": onnx_missing,
        "onnx_weights_cached": onnx_cached,
        "onnx_ready": onnx_ready,
        "onnx_error_code": onnx_error_code,
        "model_precision": onnx_info.get("precision") if onnx_cached else None,
        "model_version": onnx_info.get("version") if onnx_cached else None,
    }


def _asset_local_video_path(asset: Dict[str, Any]) -> Optional[Path]:
    """只从当前允许根解析资产相对路径，并拒绝符号链接越界。"""
    root_id = str(asset.get("root_id") or "")
    relpath = str(asset.get("canonical_relpath") or "")
    if not root_id or not relpath:
        return None
    try:
        canonical = storage.canonical_relpath(relpath)
    except CleanroomException:
        return None
    for root in storage.allowed_roots():
        if storage.root_identity_id(root) != root_id:
            continue
        resolved_root = storage.resolve_mount_path(str(root))
        if resolved_root is None:
            return None
        try:
            resolved_root = Path(resolved_root).resolve(strict=True)
            source = resolved_root.joinpath(*canonical.split("/")).resolve(strict=True)
            source.relative_to(resolved_root)
        except (OSError, RuntimeError, ValueError):
            return None
        return source if source.is_file() else None
    return None


class EmbeddingModelChangedMidBatchError(RuntimeError):
    """向量批次执行期间检测到模型版本变化，必须中止且不得清表。"""


def _shot_embedding_model_compatible(
    metadata: Any,
    *,
    model_id: str | None = None,
    model_version: str | None = None,
    dimensions: int | None = None,
) -> bool:
    """判断已有镜头/图片向量索引元数据是否与当前目标模型兼容。

    - 旧 PyTorch 路径 ``model_version="main"`` 保留通配语义；
    - ONNX 等真实版本按严格相等比较（缺失版本视为不兼容）。
    """
    if metadata is None:
        return model_id is None and model_version is None and dimensions is None
    if model_id is not None:
        current_model_id = getattr(metadata, "model_id", None)
        if current_model_id is None or current_model_id != model_id:
            return False
    if dimensions is not None:
        try:
            if int(getattr(metadata, "dimensions", 0) or 0) != int(dimensions):
                return False
        except (TypeError, ValueError):
            return False
    if model_version is not None:
        if model_version == "main":
            return True
        current_version = getattr(metadata, "model_version", None)
        if current_version is None:
            return False
        return str(current_version) == str(model_version)
    return True


def _resolve_encoder_target(
    embedder: Any = None, *, model_id: str | None = None
) -> tuple[str, str | None, int]:
    """解析编码器的真实目标模型 id/版本/维度（不触发后端加载）。"""
    from gw.asset_registry.embedder import DEFAULT_MODEL_ID, MODEL_SPECS

    target_model_id = (
        getattr(embedder, "model_id", None) or model_id or DEFAULT_MODEL_ID
    )
    version = getattr(embedder, "resolved_model_version", None)
    if not version:
        version = getattr(embedder, "model_version", None)
    dims = getattr(embedder, "resolved_dimensions", None)
    if not isinstance(dims, int) or dims <= 0:
        dims = getattr(embedder, "dimensions", None)
    if not isinstance(dims, int) or dims <= 0:
        dims = MODEL_SPECS.get(target_model_id, 512)
    return str(target_model_id), (str(version) if version else None), int(dims)


def prepare_embedding_model(
    engine: Any,
    *,
    model_id: str,
    model_version: str,
    dimensions: int,
    quantization: str = "float32",
    verify: Any = None,
) -> str:
    """批首统一模型准备入口：返回 unchanged / migrated / unavailable。

    在任何 covered/skipped/复用/写入前完成校验；需要迁移时先通过 ``verify``
    验证至少一次真实编码成功，随后由 ``switch_embedding_model`` 单事务原子迁移。
    验证失败时不清表，返回 ``unavailable``。
    """
    metadata_reader = getattr(engine, "index_metadata", None)
    metadata = metadata_reader() if callable(metadata_reader) else None
    stored_quantization = (
        str(metadata.quantization or "float32") if metadata is not None else None
    )
    if (
        metadata is not None
        and metadata.model_id == model_id
        and metadata.model_version == model_version
        and int(getattr(metadata, "dimensions", 0) or 0) == int(dimensions)
        and stored_quantization == quantization
    ):
        return "unchanged"
    if verify is not None:
        try:
            verify()
        except Exception:
            return "unavailable"
    engine.switch_embedding_model(
        model_id=model_id,
        model_version=model_version,
        dimensions=dimensions,
        quantization=quantization,
    )
    return "migrated"


def _covered_shot_hashes(
    engine: Any,
    asset_id: str,
    *,
    model_id: str | None = None,
    model_version: str | None = None,
    dimensions: int | None = None,
) -> set[tuple[int, str]]:
    """返回指定资产在 SQLite 中已拥有匹配模型向量的 (shot_index, content_hash) 集合。"""
    db = getattr(engine, "_db", None)
    lock = getattr(engine, "_lock", None)
    if db is None or lock is None or not getattr(engine, "vector_enabled", False):
        return set()
    index_meta_fn = getattr(engine, "index_metadata", None)
    if callable(index_meta_fn):
        metadata = index_meta_fn()
        if not _shot_embedding_model_compatible(
            metadata,
            model_id=model_id,
            model_version=model_version,
            dimensions=dimensions,
        ):
            return set()
    try:
        with lock:
            rows = db.execute(
                """SELECT s.shot_index, s.content_hash
                   FROM mvp1_shots s
                   JOIN mvp1_shot_embedding_rows er
                     ON er.shot_row_id = s.row_id AND er.content_hash = s.content_hash
                   WHERE s.asset_id = ?
                   GROUP BY s.row_id, s.shot_index, s.content_hash
                   HAVING COUNT(er.embedding_id) > 0""",
                (asset_id,),
            ).fetchall()
    except sqlite3.Error:
        return set()
    return {(int(row[0]), str(row[1])) for row in rows}


def _reuse_shot_embeddings_by_content_hash(
    engine: Any,
    asset_id: str,
    pending_rows: List[Dict[str, Any]],
    *,
    model_id: str | None = None,
    model_version: str | None = None,
    dimensions: int | None = None,
) -> tuple[List[Dict[str, Any]], int, int]:
    """QIN-721：按镜头内容哈希复刻其他资产既有向量，零抽帧零编码。

    同一检索索引中模型元数据兼容时，直接从其他资产同 ``content_hash`` 的
    向量行复制到当前资产待补齐镜头；查不到或读取异常原样返回待处理行，
    由调用方回退正常抽帧与编码，不改变既有语义。
    """
    if not pending_rows:
        return pending_rows, 0, 0
    db = getattr(engine, "_db", None)
    lock = getattr(engine, "_lock", None)
    if db is None or lock is None or not getattr(engine, "vector_enabled", False):
        return pending_rows, 0, 0
    index_meta_fn = getattr(engine, "index_metadata", None)
    if not callable(index_meta_fn):
        return pending_rows, 0, 0
    try:
        metadata = index_meta_fn()
    except Exception:
        return pending_rows, 0, 0
    if metadata is None or getattr(metadata, "model_id", None) is None:
        return pending_rows, 0, 0
    if not _shot_embedding_model_compatible(
        metadata,
        model_id=model_id,
        model_version=model_version,
        dimensions=dimensions,
    ):
        return pending_rows, 0, 0
    dimensions = int(getattr(metadata, "dimensions", 0) or 0)
    if dimensions <= 0:
        dimensions = int(getattr(engine, "dimensions", 0) or 0)
    if dimensions <= 0:
        return pending_rows, 0, 0
    hashes: List[str] = []
    seen: set[str] = set()
    for row in pending_rows:
        content_hash = str(row.get("content_hash") or "")
        if content_hash and content_hash not in seen:
            seen.add(content_hash)
            hashes.append(content_hash)
    if not hashes:
        return pending_rows, 0, 0
    expected_bytes = dimensions * 4
    fmt = f"<{dimensions}f"
    reusable: Dict[str, List[Dict[str, Any]]] = {}
    try:
        for start in range(0, len(hashes), 400):
            chunk_hashes = hashes[start:start + 400]
            placeholders = ",".join("?" for _ in chunk_hashes)
            with lock:
                rows = db.execute(
                    f"""SELECT s.asset_id, er.content_hash, er.sample_index,
                               er.sample_sec, v.embedding
                        FROM mvp1_shot_embedding_rows er
                        JOIN mvp1_shots s
                          ON s.row_id = er.shot_row_id
                         AND s.content_hash = er.content_hash
                        JOIN mvp1_shot_vectors v ON v.rowid = er.embedding_id
                        WHERE er.content_hash IN ({placeholders})
                          AND s.asset_id != ?
                        ORDER BY s.asset_id ASC, er.sample_index ASC""",  # noqa: S608 - 仅由参数化占位符拼接
                    (*chunk_hashes, asset_id),
                ).fetchall()
            source_by_hash: Dict[str, str] = {}
            for source_asset, content_hash, sample_index, sample_sec, blob in rows:
                content_hash = str(content_hash)
                source_asset = str(source_asset)
                owner = source_by_hash.setdefault(content_hash, source_asset)
                if owner != source_asset:
                    continue
                if (
                    not isinstance(blob, (bytes, bytearray, memoryview))
                    or len(blob) != expected_bytes
                ):
                    continue
                reusable.setdefault(content_hash, []).append(
                    {
                        "sample_index": int(sample_index),
                        "sample_sec": float(sample_sec),
                        "embedding": list(struct.unpack(fmt, blob)),
                    }
                )
    except Exception:
        return pending_rows, 0, 0
    if not reusable:
        return pending_rows, 0, 0
    remaining: List[Dict[str, Any]] = []
    copied_shots = 0
    copied_frames = 0
    for row in pending_rows:
        samples = reusable.get(str(row.get("content_hash") or ""))
        if samples:
            try:
                copied = engine.replace_shot_embeddings(
                    asset_id=asset_id,
                    shot_index=int(row["shot_index"]),
                    content_hash=str(row["content_hash"]),
                    samples=samples,
                )
            except Exception:
                copied = False
            if copied:
                copied_shots += 1
                copied_frames += len(samples)
                continue
        remaining.append(row)
    return remaining, copied_shots, copied_frames


def search_index_presence(
    *, expected_model_id: str | None = None, data_root: Optional[Path] = None
) -> tuple[
    set[str],
    Dict[str, set[Tuple[int, str]]],
    Dict[str, set[Tuple[int, str]]],
]:
    """只读返回 SQLite 已落盘文档资产集合、及按资产聚合的镜头/已覆盖向量 `(shot_index, content_hash)` 映射。"""
    base_root = Path(data_root) if data_root is not None else storage.data_root()
    db_path = base_root / ASSET_SEARCH_INDEX_FILENAME
    if not db_path.is_file():
        return set(), {}, {}
    try:
        conn = sqlite3.connect(db_path)
        try:
            docs = {
                str(row[0])
                for row in conn.execute("SELECT asset_id FROM c18_documents").fetchall()
            }
            meta = conn.execute(
                "SELECT model_id FROM mvp1_index_metadata WHERE id=1"
            ).fetchone()
            meta_model = None if meta is None else meta[0]
            model_compatible = not (
                expected_model_id is not None
                and meta_model is not None
                and meta_model != expected_model_id
            )
            shot_pairs: Dict[str, set[Tuple[int, str]]] = {}
            vector_pairs: Dict[str, set[Tuple[int, str]]] = {}
            for row in conn.execute(
                """SELECT s.asset_id, s.shot_index, s.content_hash,
                          EXISTS(
                              SELECT 1 FROM mvp1_shot_embedding_rows er
                              WHERE er.shot_row_id = s.row_id
                                AND er.content_hash = s.content_hash
                          ) AS has_vec
                   FROM mvp1_shots s"""
            ).fetchall():
                aid = str(row[0])
                pair = (int(row[1]), str(row[2]))
                shot_pairs.setdefault(aid, set()).add(pair)
                if model_compatible and bool(row[3]):
                    vector_pairs.setdefault(aid, set()).add(pair)
        finally:
            conn.close()
    except sqlite3.Error:
        return set(), {}, {}
    return docs, shot_pairs, vector_pairs


def count_shots_missing_vectors() -> int:
    """只读统计当前检索索引中尚缺少对应内容哈希帧向量的镜头数。"""
    db_path = storage.data_root() / ASSET_SEARCH_INDEX_FILENAME
    if not db_path.is_file():
        return 0
    try:
        conn = sqlite3.connect(db_path)
        try:
            row = conn.execute(
                """SELECT COUNT(*)
                   FROM mvp1_shots s
                   WHERE NOT EXISTS (
                       SELECT 1 FROM mvp1_shot_embedding_rows er
                       WHERE er.shot_row_id = s.row_id AND er.content_hash = s.content_hash
                   )"""
            ).fetchone()
        finally:
            conn.close()
    except sqlite3.Error:
        return 0
    return int(row[0]) if row else 0


def refresh_asset_shot_vectors(
    engine: Any,
    asset: Dict[str, Any],
    *,
    embedder: Any = None,
    frame_decoder: Any = None,
    checkpoint: Any = None,
) -> Dict[str, int]:
    """内存抽帧、像素去重并逐镜头原子写入向量；已存在匹配向量的镜头直接跳过，支持镜头级取消检查。"""
    if not _visible(asset):
        return {"shots": 0, "frames": 0, "failed": 0}
    if not getattr(engine, "vector_enabled", False):
        return {"shots": 0, "frames": 0, "failed": 1}
    metadata = asset.get("metadata")
    segments = metadata.get("video_segments") if isinstance(metadata, dict) else None
    if not isinstance(segments, list):
        return {"shots": 0, "frames": 0, "failed": 0}
    if embedder is None and not shot_vector_model_status()["ready"]:
        return {"shots": 0, "frames": 0, "failed": len(segments)}
    if frame_decoder is None:
        return {"shots": 0, "frames": 0, "failed": len(segments)}

    from gw.asset_registry.embedder import (
        DEFAULT_MODEL_ID,
        LocalMultimodalEmbedder,
        resolve_image_batch_size,
    )

    asset_id = str(asset.get("asset_id") or asset.get("id") or "")
    rows, _skipped = _asset_shot_rows(asset)
    resolver = embedder or LocalMultimodalEmbedder(
        DEFAULT_MODEL_ID, data_root=storage.data_root()
    )
    target_model_id, target_model_version, target_dimensions = _resolve_encoder_target(
        resolver
    )
    covered = _covered_shot_hashes(
        engine,
        asset_id,
        model_id=target_model_id,
        model_version=target_model_version,
        dimensions=target_dimensions,
    )
    pending_rows = [
        row for row in rows if (row["shot_index"], row["content_hash"]) not in covered
    ]
    if not pending_rows:
        return {"shots": 0, "frames": 0, "failed": 0}

    # QIN-721：同一镜头内容哈希已有其他资产的向量时直接复刻，不抽帧不编码。
    pending_rows, reused_shots, reused_frames = (
        _reuse_shot_embeddings_by_content_hash(
            engine,
            asset_id,
            pending_rows,
            model_id=target_model_id,
            model_version=target_model_version,
            dimensions=target_dimensions,
        )
    )
    if not pending_rows:
        return {"shots": reused_shots, "frames": reused_frames, "failed": 0}

    source = _asset_local_video_path(asset)
    if source is None:
        return {
            "shots": reused_shots,
            "frames": reused_frames,
            "failed": len(pending_rows),
        }

    from PIL import Image

    encoder = embedder or resolver
    result = {"shots": reused_shots, "frames": reused_frames, "failed": 0}
    model_prepared = False
    # QIN-716：镜头帧先按窗口缓冲、再批量编码（同尺寸分组在 embedder 内完成），
    # 批量不可用或失败时逐帧回退，保持单帧失败隔离与既有输出语义。
    batch_encoder = getattr(encoder, "encode_images", None)
    window_limit = resolve_image_batch_size(getattr(encoder, "batch_size", None))
    pending: list[dict[str, Any]] = []
    buffered_frames = 0

    def ensure_model_metadata() -> None:
        nonlocal model_prepared
        metadata_reader = getattr(engine, "index_metadata", None)
        current_meta = metadata_reader() if callable(metadata_reader) else None
        if model_prepared:
            if (
                current_meta is not None
                and target_model_version is not None
                and str(current_meta.model_version or "") != str(target_model_version)
            ):
                raise EmbeddingModelChangedMidBatchError(
                    "模型版本在批次中途发生变化"
                )
            return
        switch_version = target_model_version or getattr(
            encoder, "model_version", None
        )
        prepare_embedding_model(
            engine,
            model_id=target_model_id,
            model_version=str(switch_version),
            dimensions=target_dimensions,
            quantization="float32",
        )
        model_prepared = True

    def flush_pending() -> None:
        nonlocal buffered_frames
        if not pending:
            return
        frames = [
            frame
            for entry in pending
            for _sample_index, _sample_sec, frame in entry["frames"]
        ]
        embeddings: list[Any] | None = None
        if frames and callable(batch_encoder):
            try:
                embeddings = list(batch_encoder(frames))
            except Exception:  # noqa: BLE001 - 批量失败降级逐帧，不丢整窗结果
                embeddings = None
            if embeddings is not None and len(embeddings) != len(frames):
                embeddings = None
        if frames and embeddings is None:
            embeddings = []
            for frame in frames:
                try:
                    embeddings.append(encoder.encode_image(frame))
                except Exception:  # noqa: BLE001 - 单帧失败只记该帧
                    embeddings.append(None)
        cursor = 0
        for entry in pending:
            row = entry["row"]
            entry_embeddings: list[tuple[int, float, Any]] = []
            for sample_index, sample_sec, _frame in entry["frames"]:
                embedding = (
                    embeddings[cursor]
                    if embeddings is not None and cursor < len(embeddings)
                    else None
                )
                cursor += 1
                entry_embeddings.append((sample_index, sample_sec, embedding))
            try:
                samples = []
                for sample_index, sample_sec, embedding in entry_embeddings:
                    if embedding is None:
                        result["failed"] += 1
                        continue
                    ensure_model_metadata()
                    samples.append(
                        {
                            "sample_index": sample_index,
                            "sample_sec": sample_sec,
                            "embedding": embedding,
                        }
                    )
                if samples and engine.replace_shot_embeddings(
                    asset_id=asset_id,
                    shot_index=row["shot_index"],
                    content_hash=row["content_hash"],
                    samples=samples,
                ):
                    result["shots"] += 1
                    result["frames"] += len(samples)
            except EmbeddingModelChangedMidBatchError:
                raise
            except Exception:  # noqa: BLE001 - 单镜头写失败只记一次
                result["failed"] += 1
        pending.clear()
        buffered_frames = 0

    for row in pending_rows:
        if checkpoint is not None:
            checkpoint()
        duration = row["end_sec"] - row["start_sec"]
        fractions = (0.2, 0.5, 0.8) if duration > 3.0 else (0.5,)
        seen_pixels: set[str] = set()
        frames: list[tuple[int, float, Any]] = []
        try:
            for sample_index, fraction in enumerate(fractions):
                sample_sec = row["start_sec"] + duration * fraction
                try:
                    encoded = frame_decoder(source, sample_sec)
                    with Image.open(io.BytesIO(encoded)) as decoded:
                        frame = decoded.convert("RGB")
                    pixel_hash = hashlib.sha256(
                        f"{frame.width}x{frame.height}:".encode("ascii")
                        + frame.tobytes()
                    ).hexdigest()
                    if pixel_hash in seen_pixels:
                        continue
                    seen_pixels.add(pixel_hash)
                    frames.append((sample_index, sample_sec, frame))
                except Exception:
                    result["failed"] += 1
                    continue
        except Exception:
            result["failed"] += 1
            continue
        pending.append({"row": row, "frames": frames})
        buffered_frames += len(frames)
        if buffered_frames >= window_limit:
            flush_pending()
    flush_pending()
    if embedder is None:
        closer = getattr(encoder, "close", None)
        if callable(closer):
            closer()
    return result


def refresh_missing_shot_vectors(
    assets: Iterable[Dict[str, Any]],
    *,
    frame_decoder: Any = None,
    checkpoint: Any = None,
) -> Dict[str, int]:
    """锁外批量补齐缺失或已变更的镜头帧向量；全部命中已有内容哈希则零推理直接返回。"""
    summary = {"assets": 0, "shots": 0, "frames": 0, "failed": 0}
    if frame_decoder is None or not shot_vector_enabled():
        return summary
    if not shot_vector_model_status()["ready"]:
        return summary
    candidates: List[Dict[str, Any]] = []
    for asset in assets:
        if not isinstance(asset, dict) or not _visible(asset):
            continue
        metadata = asset.get("metadata")
        segments = metadata.get("video_segments") if isinstance(metadata, dict) else None
        if isinstance(segments, list) and segments:
            candidates.append(asset)
    if not candidates:
        return summary

    from gw.asset_registry.embedder import DEFAULT_MODEL_ID, LocalMultimodalEmbedder
    from gw.core.sqlite_vec_engine import SQLiteVecEngine

    db_path = storage.data_root() / ASSET_SEARCH_INDEX_FILENAME
    if not db_path.is_file():
        return summary

    with SQLiteVecEngine(db_path) as engine:
        if not engine.vector_enabled:
            return summary
        encoder = LocalMultimodalEmbedder(
            DEFAULT_MODEL_ID, data_root=storage.data_root()
        )
        try:
            for asset in candidates:
                if checkpoint is not None:
                    checkpoint()
                res = refresh_asset_shot_vectors(
                    engine,
                    asset,
                    embedder=encoder,
                    frame_decoder=frame_decoder,
                    checkpoint=checkpoint,
                )
                summary["assets"] += 1
                summary["shots"] += int(res.get("shots") or 0)
                summary["frames"] += int(res.get("frames") or 0)
                summary["failed"] += int(res.get("failed") or 0)
        finally:
            closer = getattr(encoder, "close", None)
            if callable(closer):
                closer()
    return summary


# QIN-822：PIL 原生可安全解码并编码为视觉向量的静态图片扩展名集合
IMAGE_VECTOR_EXTENSIONS = frozenset(
    {".jpg", ".jpeg", ".png", ".webp", ".bmp", ".tif", ".tiff", ".gif"}
)
_IMAGE_VECTOR_DECODE_MAX_SIDE = 512


def is_vectorizable_image_asset(asset: Dict[str, Any]) -> bool:
    """判断资产是否为可建立静态图片视觉向量的本地图片。"""
    if not isinstance(asset, dict) or not _visible(asset):
        return False
    if asset.get("is_remote") is True:
        return False
    if _asset_category(asset) != "image":
        return False
    name = str(asset.get("canonical_relpath") or asset.get("name") or "")
    ext = Path(name).suffix.lower()
    return ext in IMAGE_VECTOR_EXTENSIONS


def _asset_local_image_path(asset: Dict[str, Any]) -> Optional[Path]:
    """从允许根解析本地图片路径，复用符号链接越界防护。"""
    return _asset_local_video_path(asset)


def _image_content_hash(asset: Dict[str, Any], source: Optional[Path] = None) -> str:
    """生成稳定的图片内容哈希，优先使用扫描期 sha256 或内容指纹。"""
    for field in ("sha256", "content_fingerprint"):
        value = asset.get(field)
        if isinstance(value, str) and value.strip():
            return f"{field}:{value.strip()}"
    asset_id = str(asset.get("asset_id") or asset.get("id") or "").strip()
    size_bytes = asset.get("size_bytes")
    modified = str(asset.get("modified_at") or "")
    if source is not None:
        try:
            st = source.stat()
            size_bytes = st.st_size
            modified = str(int(st.st_mtime_ns))
        except OSError:
            pass
    return f"meta:{asset_id}:{size_bytes}:{modified}"


def _load_image_for_embedding(source: Path) -> Any:
    """以受控分辨率（最长边 ≤512px）加载静态图片为 RGB PIL.Image，避免超大图占满内存。"""
    from PIL import Image

    with Image.open(source) as raw:
        with contextlib.suppress(Exception):  # 单帧格式不支持 seek(0) 时直接按当前帧解码
            raw.seek(0)
        image = raw.convert("RGB")
        if max(image.size) > _IMAGE_VECTOR_DECODE_MAX_SIDE:
            image.thumbnail(
                (_IMAGE_VECTOR_DECODE_MAX_SIDE, _IMAGE_VECTOR_DECODE_MAX_SIDE)
            )
        return image


def refresh_asset_image_vectors(
    engine: Any,
    assets: Iterable[Dict[str, Any]],
    *,
    embedder: Any = None,
    checkpoint: Any = None,
    tags_map: Optional[Dict[str, Any]] = None,
) -> Dict[str, int]:
    """批量补跑静态图片视觉向量并原子写入 c18_vectors（float32 存储）。

    - 批前解析真实目标模型版本并做单次兼容性判定，不在任何 skipped/复用前
      以占位版本误判；版本不一致时仅在首次真实编码成功后才单事务迁移；
    - 已存在匹配内容哈希的资产直接跳过；跨资产同哈希复用向量；
    - 单张图片损坏或缺失仅记为 failed，不中断整批任务；
    - 结束时释放后台临时视觉会话资源。
    """
    asset_list = list(assets)
    result = {"images": 0, "reused": 0, "skipped": 0, "failed": 0}
    if not asset_list or not getattr(engine, "vector_enabled", False):
        return result
    if embedder is None and not shot_vector_model_status()["ready"]:
        return {"images": 0, "reused": 0, "skipped": 0, "failed": len(asset_list)}

    from gw.asset_registry.embedder import (
        DEFAULT_MODEL_ID,
        LocalMultimodalEmbedder,
        resolve_image_batch_size,
    )

    candidates = [a for a in asset_list if is_vectorizable_image_asset(a)]
    if not candidates:
        return result

    encoder = embedder or LocalMultimodalEmbedder(
        DEFAULT_MODEL_ID, data_root=storage.data_root()
    )
    target_model_id, target_model_version, target_dimensions = _resolve_encoder_target(
        encoder
    )
    metadata_reader = getattr(engine, "index_metadata", None)
    meta = metadata_reader() if callable(metadata_reader) else None
    model_compatible = _shot_embedding_model_compatible(
        meta,
        model_id=target_model_id,
        model_version=target_model_version,
        dimensions=target_dimensions,
    )
    asset_ids = [str(a.get("asset_id") or a.get("id") or "") for a in candidates]
    covered: Dict[str, str] = {}
    if (
        model_compatible
        and meta is not None
        and hasattr(engine, "covered_image_hashes")
    ):
        try:
            covered = engine.covered_image_hashes(
                asset_ids,
                expected_model_id=target_model_id,
                expected_model_version=target_model_version,
                expected_dimensions=target_dimensions,
            )
        except TypeError:
            covered = engine.covered_image_hashes(asset_ids)
    batch_size = resolve_image_batch_size(getattr(encoder, "batch_size", None))
    model_prepared = False
    pending_batch: List[Dict[str, Any]] = []
    pending_by_hash: Dict[str, List[Dict[str, Any]]] = {}
    batch_hash_cache: Dict[str, Any] = {}

    def ensure_model_metadata() -> None:
        nonlocal model_prepared
        metadata_reader_local = getattr(engine, "index_metadata", None)
        current_meta = (
            metadata_reader_local() if callable(metadata_reader_local) else None
        )
        if model_prepared:
            if (
                current_meta is not None
                and target_model_version is not None
                and str(current_meta.model_version or "") != str(target_model_version)
            ):
                raise EmbeddingModelChangedMidBatchError(
                    "模型版本在批次中途发生变化"
                )
            return
        prepare_embedding_model(
            engine,
            model_id=target_model_id,
            model_version=str(target_model_version or "main"),
            dimensions=target_dimensions,
            quantization="float32",
        )
        model_prepared = True

    def _expand_batch_rows(
        entry: Dict[str, Any], vec: Any
    ) -> Tuple[List[Dict[str, Any]], int]:
        chash = entry["content_hash"]
        batch_hash_cache[chash] = vec
        rows = [
            {
                "asset_id": entry["asset_id"],
                "title": entry["doc"]["title"],
                "content": entry["doc"]["content"],
                "content_hash": chash,
                "embedding": vec,
            }
        ]
        dups = pending_by_hash.pop(chash, [])
        for dup in dups:
            rows.append(
                {
                    "asset_id": dup["asset_id"],
                    "title": dup["doc"]["title"],
                    "content": dup["doc"]["content"],
                    "content_hash": chash,
                    "embedding": vec,
                }
            )
        return rows, len(dups)

    def flush_batch() -> None:
        if not pending_batch:
            return
        if checkpoint is not None:
            checkpoint()
        pil_images = [entry["image"] for entry in pending_batch]
        vectors: Optional[List[Any]] = None
        try:
            vectors = list(encoder.encode_images(pil_images, batch_size=batch_size))
        except Exception:
            vectors = None
        if vectors is not None and len(vectors) == len(pending_batch):
            ensure_model_metadata()
            rows_to_write: List[Dict[str, Any]] = []
            reused_in_batch = 0
            for entry, vec in zip(pending_batch, vectors, strict=True):
                expanded, dup_cnt = _expand_batch_rows(entry, vec)
                rows_to_write.extend(expanded)
                reused_in_batch += dup_cnt
            written = engine.upsert_image_embeddings(rows_to_write)
            result["images"] += written
            result["reused"] += min(reused_in_batch, written)
            result["failed"] += max(0, len(rows_to_write) - written)
        else:
            # 批量失败时逐张回退，保证单图异常不拖垮整批
            for entry in pending_batch:
                if checkpoint is not None:
                    checkpoint()
                try:
                    vec = encoder.encode_image(entry["image"])
                    ensure_model_metadata()
                    expanded, dup_cnt = _expand_batch_rows(entry, vec)
                    written = engine.upsert_image_embeddings(expanded)
                    result["images"] += written
                    result["reused"] += min(dup_cnt, written)
                    result["failed"] += max(0, len(expanded) - written)
                except EmbeddingModelChangedMidBatchError:
                    raise
                except Exception:
                    dups = pending_by_hash.pop(entry["content_hash"], [])
                    result["failed"] += 1 + len(dups)
        pending_batch.clear()
        pending_by_hash.clear()

    try:
        for asset in candidates:
            if checkpoint is not None:
                checkpoint()
            asset_id = str(asset.get("asset_id") or asset.get("id") or "").strip()
            doc = _asset_search_document(asset, tags_map)
            if not asset_id or doc is None:
                continue
            source = _asset_local_image_path(asset)
            if source is None:
                result["failed"] += 1
                continue
            content_hash = _image_content_hash(asset, source)
            if covered.get(asset_id) == content_hash:
                result["skipped"] += 1
                continue
            reused_vec = batch_hash_cache.get(content_hash)
            if (
                reused_vec is None
                and model_compatible
                and meta is not None
                and hasattr(engine, "find_reusable_image_embedding")
            ):
                try:
                    reused_vec = engine.find_reusable_image_embedding(
                        content_hash,
                        expected_model_id=target_model_id,
                        expected_model_version=target_model_version,
                        expected_dimensions=target_dimensions,
                    )
                except TypeError:
                    reused_vec = engine.find_reusable_image_embedding(content_hash)
            if reused_vec is not None:
                batch_hash_cache[content_hash] = reused_vec
                written = engine.upsert_image_embeddings(
                    [
                        {
                            "asset_id": asset_id,
                            "title": doc["title"],
                            "content": doc["content"],
                            "content_hash": content_hash,
                            "embedding": reused_vec,
                        }
                    ]
                )
                if written:
                    result["images"] += 1
                    result["reused"] += 1
                else:
                    result["failed"] += 1
                continue
            if any(item["content_hash"] == content_hash for item in pending_batch):
                pending_by_hash.setdefault(content_hash, []).append(
                    {"asset_id": asset_id, "doc": doc, "content_hash": content_hash}
                )
                continue
            try:
                pil_img = _load_image_for_embedding(source)
            except Exception:
                result["failed"] += 1
                continue
            pending_batch.append(
                {
                    "asset_id": asset_id,
                    "doc": doc,
                    "content_hash": content_hash,
                    "image": pil_img,
                }
            )
            if len(pending_batch) >= batch_size:
                flush_batch()
        flush_batch()
    finally:
        if embedder is None:
            closer = getattr(encoder, "close", None)
            if callable(closer):
                closer()
        else:
            releaser = getattr(encoder, "release_vision_session", None)
            if callable(releaser):
                releaser()
    return result


def refresh_missing_image_vectors(
    assets: Iterable[Dict[str, Any]],
    *,
    checkpoint: Any = None,
    tags_map: Optional[Dict[str, Any]] = None,
) -> Dict[str, int]:
    """锁外批量补齐缺失或已变更的静态图片视觉向量。"""
    summary = {"images": 0, "reused": 0, "skipped": 0, "failed": 0}
    if not shot_vector_enabled() or not shot_vector_model_status()["ready"]:
        return summary
    candidates = [a for a in assets if is_vectorizable_image_asset(a)]
    if not candidates:
        return summary
    if tags_map is None:
        try:
            snapshot = readonly_registry_snapshot()
            if isinstance(snapshot, dict) and isinstance(snapshot.get("tags"), dict):
                tags_map = snapshot["tags"]
        except Exception:
            tags_map = None

    from gw.core.sqlite_vec_engine import SQLiteVecEngine

    db_path = storage.data_root() / ASSET_SEARCH_INDEX_FILENAME
    if not db_path.is_file():
        return summary
    with SQLiteVecEngine(db_path) as engine:
        if not engine.vector_enabled:
            return summary
        return refresh_asset_image_vectors(
            engine,
            candidates,
            checkpoint=checkpoint,
            tags_map=tags_map,
        )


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


def _write_asset_search_documents_with_engine(
    engine: Any,
    documents: Dict[str, Dict[str, str]],
    records: List[Dict[str, Any]],
    *,
    frame_decoder: Any = None,
    base_root: Path,
) -> List[bool]:
    """用已打开的检索索引连接写入文档、镜头行与索引元数据。"""
    _configure_search_index_engine(engine)
    image_hashes: Dict[str, str] = {}
    for asset in records:
        if not is_vectorizable_image_asset(asset):
            continue
        aid = str(asset.get("asset_id") or asset.get("id") or "").strip()
        if not aid:
            continue
        try:
            source = _asset_local_image_path(asset)
            image_hashes[aid] = _image_content_hash(asset, source)
        except Exception as exc:
            _LOGGER.debug("跳过无法计算图片哈希的资产 %s: %s", aid, exc)
            continue
    results = engine.batch_upsert_documents(
        list(documents.values()), image_hashes=image_hashes or None
    )
    vector_ready = (
        frame_decoder is not None
        and shot_vector_enabled()
        and shot_vector_model_status()["ready"]
    )
    shot_embedder = None
    if vector_ready:
        from gw.asset_registry.embedder import (
            DEFAULT_MODEL_ID,
            LocalMultimodalEmbedder,
        )

        shot_embedder = LocalMultimodalEmbedder(
            DEFAULT_MODEL_ID, data_root=base_root
        )
    _sync_asset_shot_rows_batch(
        engine,
        records,
        embedder=shot_embedder,
        frame_decoder=frame_decoder,
        vector_ready=vector_ready,
    )
    if engine.index_metadata() is None:
        engine.set_index_metadata(
            model_id=None,
            model_version=None,
            dimensions=engine.dimensions,
            quantization="float32" if engine.vector_enabled else None,
        )
    return results


def _upsert_asset_search_documents(
    assets: Any,
    *,
    frame_decoder: Any = None,
    data_root: Optional[Path] = None,
    engine: Any = None,
) -> List[bool]:
    """把资产文档、镜头行与索引元数据写入本地检索索引。

    这是入库（JSON 批量登记、后台索引任务提交）的产品化写入入口（MVP1-T7/F2）：
    此前只写资产文档，镜头行与索引元数据永远为空，导致 `/search/shots` 对已入库
    素材 0 命中、查重候选无数据。镜头行只写入声明了 ``video_segments`` 的资产，
    并按资产整组替换；索引元数据仅在缺失时补写诚实值（无嵌入模型则模型字段为
    空），不覆盖已登记嵌入模型的既有元数据。

    ``engine`` 可由长生命周期批处理调用方复用；不传时按单次写入打开并关闭连接。
    写入失败一律抛 ``CleanroomException``：调用方的 ``state().mutate()`` 随之放弃
    提交，不产生「注册表已入库、检索索引缺失」的半成功状态。
    """
    documents: Dict[str, Dict[str, str]] = {}
    records: List[Dict[str, Any]] = []
    for asset in assets:
        document = _asset_search_document(asset)
        if document is None:
            continue
        documents[document["asset_id"]] = document
        records.append(asset)
    if not documents:
        return []

    from gw.core.sqlite_vec_engine import SQLiteVecEngine

    base_root = Path(data_root) if data_root is not None else storage.data_root()
    db_path = base_root / ASSET_SEARCH_INDEX_FILENAME
    try:
        db_path.parent.mkdir(parents=True, exist_ok=True)
        if engine is not None:
            return _write_asset_search_documents_with_engine(
                engine,
                documents,
                records,
                frame_decoder=frame_decoder,
                base_root=base_root,
            )
        with SQLiteVecEngine(db_path) as owned_engine:
            return _write_asset_search_documents_with_engine(
                owned_engine,
                documents,
                records,
                frame_decoder=frame_decoder,
                base_root=base_root,
            )
    except CleanroomException:
        raise
    except Exception as exc:
        raise CleanroomException(
            500, "SEARCH_INDEX_WRITE_FAILED", "本地检索索引写入失败，入库已中止"
        ) from exc


def _storage_source_for_location(
    root_id: str, canonical_relpath: str, prior_source_id: str = ""
) -> str:
    """根据新位置匹配最长的已登记素材库前缀。"""
    from gw.asset_registry import index_jobs

    _, aliases = index_jobs._roots()
    matches = []
    for alias_id, alias in aliases.items():
        if str(alias.get("root_id") or "") != root_id:
            continue
        raw_prefix = str(alias.get("prefix") or "")
        prefix = storage.canonical_relpath(raw_prefix) if raw_prefix else ""
        if prefix and (
            canonical_relpath != prefix
            and not canonical_relpath.startswith(prefix + "/")
        ):
            continue
        matches.append((len(prefix), str(alias.get("storage_root_id") or alias_id)))
    if not matches:
        return root_id

    longest_prefix = max(length for length, _ in matches)
    source_ids = sorted(
        source_id for length, source_id in matches if length == longest_prefix
    )
    if prior_source_id in source_ids:
        return prior_source_id
    if len(source_ids) > 1:
        raise CleanroomException(
            409,
            "ASSET_SOURCE_AMBIGUOUS",
            "素材路径匹配多个相同优先级的已登记来源",
        )
    return source_ids[0]


def _unavailable(endpoint: str, code: str, message: str) -> None:
    raise CleanroomException(
        503, code, message,
        extra={"endpoint": endpoint, "unavailable": True, "data_status": "not_integrated"},
        expose_extra_fields={"endpoint", "unavailable", "data_status"},
    )

# ---------------------------------------------------------------------------
# 资产 CRUD
# ---------------------------------------------------------------------------

# 导入侧允许的内容哈希模式（QIN-577）。取值与 index_jobs.HASH_MODE_* 一致，
# 但不从该模块导入：index_jobs 反向依赖本模块，模块级互相导入会成环。
# 契约测试 test_qin_577_import_hash_fidelity.py 钉住两处取值不得漂移。
_IMPORT_HASH_MODES = frozenset({"full", "sampled"})
_SHA256_HEX_PATTERN = re.compile(r"^[0-9a-f]{64}$")


def _import_content_hash(entry: Dict[str, Any]) -> Tuple[Optional[str], Optional[str]]:
    """校验并归一导入条目携带的 `sha256` / `hash_mode`（QIN-577）。

    往返保真：导出记录回灌时哈希身份与降级标记必须原样落盘，否则素材会
    静默退化成「无指纹」——查重建议消失、`shot_source_key` 回落到
    `asset:<id>`，且无法区分「本来没有哈希」与「哈希被丢弃」。

    字段缺失保持既有行为（不落哈希）。一旦出现就必须成对自洽：仅给合法
    `sha256` 视为全量哈希（`full`）；`sampled` 不得脱离 `sha256` 单独出现。
    """
    raw_digest = entry.get("sha256")
    digest = str(raw_digest).strip().lower() if raw_digest is not None else ""
    if digest and not _SHA256_HEX_PATTERN.match(digest):
        raise CleanroomException(
            400, "INVALID_REQUEST", "素材 sha256 必须是 64 位十六进制字符串"
        )
    raw_mode = entry.get("hash_mode")
    mode = str(raw_mode).strip().lower() if raw_mode is not None else ""
    if mode and mode not in _IMPORT_HASH_MODES:
        raise CleanroomException(
            400, "INVALID_REQUEST", "hash_mode 仅支持 full 或 sampled"
        )
    if mode and not digest:
        raise CleanroomException(
            400, "INVALID_REQUEST", "hash_mode 必须与 sha256 同时提供"
        )
    if digest and not mode:
        mode = "full"
    return (digest or None), (mode or None)


def import_assets(items: List[Dict[str, Any]], source_kind: str, expected_version: Optional[int]) -> Dict[str, Any]:
    """真实创建资产登记；稳定 asset_id 由确定性序号生成。"""
    def mutate(raw: Dict[str, Any]) -> Any:
        _cas(raw, expected_version)
        created = []
        for entry in items:
            name = str(entry.get("name") or "").strip()
            if not name:
                raise CleanroomException(400, "INVALID_REQUEST", "资产名称不能为空")
            sha256, hash_mode = _import_content_hash(entry)
            asset_id = _seq(raw, "ast_", raw["assets"].keys())
            metadata = dict(entry.get("metadata") or {})
            if "video_segments" in entry:
                metadata["video_segments"] = entry["video_segments"]
            tags = list(entry.get("tags") or [])
            extra: Dict[str, Any] = {
                "size_bytes": entry.get("size_bytes"),
                "tags": tags,
                "metadata": metadata,
            }
            if sha256:
                extra["sha256"] = sha256
                extra["hash_mode"] = hash_mode
            if entry.get("modified_at"):
                extra["modified_at"] = str(entry["modified_at"])
            if entry.get("frame_rate") is not None:
                extra["frame_rate"] = entry["frame_rate"]
            if entry.get("duration") is not None:
                extra["duration"] = entry["duration"]
            if entry.get("project_id") is not None:
                extra["project_id"] = entry["project_id"]
            if entry.get("project_ids") is not None:
                extra["project_ids"] = list(entry["project_ids"])
            record = _plain_asset(asset_id, name, str(entry.get("kind") or source_kind or "unknown"),
                                  **extra)
            # QIN-619：禁止导入 JSON 伪造或直接注入已验真完整 SHA 确认缓存。
            record.pop("full_sha256_cache", None)
            raw["assets"][asset_id] = record
            raw["sequences"][asset_id] = True
            created.append(dict(record))
        _upsert_asset_search_documents(created)
        revision = _bump(raw)
        return {"assets": created, "asset_ids": [a["asset_id"] for a in created],
                "revision": revision, "data_status": DATA_STATUS_OK, "data_gaps": []}
    result = state().mutate(mutate)
    affected_pids = _collect_asset_project_ids(result.get("assets") or [])
    if affected_pids:
        _sync_project_manifests_best_effort(affected_pids)
    return result


def _apply_asset_update(
    raw: Dict[str, Any],
    asset_id: str,
    payload: Dict[str, Any],
    *,
    expected_version: Optional[int],
) -> Dict[str, Any]:
    """资产登记写入共享体：外部与内部入口都必须执行 CAS（注册表 revision 口径）。"""
    item = _require(raw, asset_id)
    _cas(raw, expected_version, required=True)
    builtin = _is_builtin_record(item)
    if "hidden" in payload and payload["hidden"] is not None:
        raise CleanroomException(400, "INVALID_REQUEST", "隐藏功能已取消")
    if payload.get("name"):
        item["name"] = str(payload["name"]).strip()
    for key in ("kind", "display_path", "archived"):
        if key in payload and payload[key] is not None:
            if builtin:
                raise CleanroomException(403, "BUILTIN_ASSET_PROTECTED",
                                         "内置资产不允许改类型、路径或归档")
            item[key] = payload[key]
    if "tags" in payload and isinstance(payload["tags"], list):
        item["tags"] = payload["tags"]
    if "metadata" in payload and isinstance(payload["metadata"], dict):
        item.setdefault("metadata", {}).update(payload["metadata"])
    if "video_segments" in payload and isinstance(payload["video_segments"], list):
        item.setdefault("metadata", {})["video_segments"] = payload["video_segments"]
    if "frame_rate" in payload and payload["frame_rate"] is not None:
        item["frame_rate"] = payload["frame_rate"]
    if "duration" in payload and payload["duration"] is not None:
        item["duration"] = payload["duration"]
    if payload.get("display_path") is not None:
        requested_root_id = str(payload.get("root_id") or item.get("root_id") or "")
        path = storage.resolve_request_path(
            str(payload["display_path"]),
            root_id=requested_root_id or None,
        )
        root_id, canonical_relpath = storage.location_identity(path)
        if requested_root_id and root_id != requested_root_id:
            raise CleanroomException(409, "ROOT_ID_MISMATCH", "素材路径与来源根身份不匹配")
        prior_source_id = str(item.get("storage_root_id") or "")
        item["root_id"] = root_id
        item["storage_root_id"] = _storage_source_for_location(
            root_id, canonical_relpath, prior_source_id
        )
        item["canonical_relpath"] = canonical_relpath
        item.pop("full_sha256_cache", None)
    for cache_key in ("size_bytes", "modified_at", "sha256", "hash_mode"):
        if cache_key in payload and payload[cache_key] is not None and item.get(cache_key) != payload[cache_key]:
            item[cache_key] = payload[cache_key]
            item.pop("full_sha256_cache", None)
    item["version"] = int(item.get("version", 1)) + 1
    item["updated_at"] = storage.now_iso()
    revision = _bump(raw)
    return {"asset": dict(item), "revision": revision, "data_status": DATA_STATUS_OK}


def update_asset(asset_id: str, payload: Dict[str, Any]) -> Dict[str, Any]:
    """外部/显式写入口：强制携带 expected_version 执行 CAS。"""
    def mutate(raw: Dict[str, Any]) -> Any:
        return _apply_asset_update(
            raw, asset_id, payload, expected_version=payload.get("expected_version")
        )
    return state().mutate(mutate)


def update_asset_internal(
    asset_id: str,
    payload: Dict[str, Any],
    *,
    expected_version: Optional[int] = None,
) -> Dict[str, Any]:
    """后台受控内部写入口：缺省时在写事务内绑定当前 revision，仍走同一 CAS 语义。"""
    def mutate(raw: Dict[str, Any]) -> Any:
        bound = int(raw.get("revision", 1)) if expected_version is None else expected_version
        return _apply_asset_update(raw, asset_id, payload, expected_version=bound)
    return state().mutate(mutate)


# ---------------------------------------------------------------------------
# QIN-725：跨类型内容级标签 content_labels（人工审校 + 自动写 CAS 契约）
# ---------------------------------------------------------------------------

CONTENT_LABEL_SOURCE_MANUAL = "manual"
CONTENT_LABEL_SOURCE_VLM = "vlm"
CONTENT_LABEL_STATUS_AUTO = "auto"
CONTENT_LABEL_STATUS_CONFIRMED = "confirmed"
CONTENT_LABEL_STATUS_REJECTED = "rejected"
MAX_CONTENT_LABELS = 200
MAX_CONTENT_LABEL_LENGTH = 80
MAX_CONTENT_LABEL_MODEL_LENGTH = 256


def _content_label_text(value: Any) -> str:
    if not isinstance(value, str):
        raise CleanroomException(400, "INVALID_REQUEST", "content_labels.label 必须为字符串")
    text = value.strip()
    if not text or len(text) > MAX_CONTENT_LABEL_LENGTH:
        raise CleanroomException(400, "INVALID_REQUEST", "content_labels.label 长度无效")
    return text


def _normalize_manual_content_labels(labels: Any) -> List[Tuple[str, str]]:
    if not isinstance(labels, list) or not labels:
        raise CleanroomException(400, "INVALID_REQUEST", "labels 必须为非空数组")
    normalized: List[Tuple[str, str]] = []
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


def _normalize_auto_content_labels(labels: Any) -> List[Tuple[str, float]]:
    if not isinstance(labels, list) or not labels:
        raise CleanroomException(400, "INVALID_REQUEST", "labels 必须为非空数组")
    normalized: List[Tuple[str, float]] = []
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


def _stored_content_labels(asset: Dict[str, Any]) -> List[Any]:
    raw = asset.get("content_labels")
    if not isinstance(raw, list):
        return []
    return [dict(entry) if isinstance(entry, dict) else entry for entry in raw]


def _content_label_index(entries: List[Any]) -> Dict[str, int]:
    index: Dict[str, int] = {}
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
    confidence: Optional[float],
    status: str,
    model: Optional[str],
    updated_at: str,
) -> Dict[str, Any]:
    return {
        "label": label,
        "source": source,
        "confidence": confidence,
        "status": status,
        "model": model,
        "updated_at": updated_at,
    }


def _require_asset_version(item: Dict[str, Any], asset_id: str, expected_version: Any) -> int:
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


def _refresh_asset_fts_document_only(asset: Dict[str, Any]) -> bool:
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
    entries: List[Any],
    updated: bool,
    revision: int,
) -> Dict[str, Any]:
    return {
        "asset_id": asset_id,
        "version": version,
        "content_labels": [dict(entry) if isinstance(entry, dict) else entry for entry in entries],
        "updated": updated,
        "revision": revision,
    }


def get_content_labels(asset_id: str) -> Dict[str, Any]:
    """读取素材内容级标签；旧记录缺字段与空列表同义，不写盘。"""
    raw = state().read()
    item = _require(raw, asset_id)
    return {
        "asset_id": asset_id,
        "version": int(item.get("version", 1)),
        "content_labels": _stored_content_labels(item),
    }


def update_content_labels(asset_id: str, *, expected_version: int, labels: Any) -> Dict[str, Any]:
    """人工审校/录入内容标签：资产级 version CAS，人工结论优先于自动结论。"""
    if type(expected_version) is not int or expected_version < 1:
        raise CleanroomException(400, "INVALID_REQUEST", "expected_version 必须为正整数")
    requests = _normalize_manual_content_labels(labels)

    def mutate(raw: Dict[str, Any]) -> Any:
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
) -> Dict[str, Any]:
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

    def mutate(raw: Dict[str, Any]) -> Any:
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


def update_video_segment_descriptions(
    asset_id: str,
    *,
    expected_version: int,
    expected_scan_version: Dict[str, Any],
    updates: Dict[int, Dict[str, Any]],
) -> bool:
    """以资产版本 CAS 写入 VLM 文本，并只更新 FTS 文档，不重建镜头向量。"""
    if type(expected_version) is not int or expected_version < 1 or not updates:
        return False
    hidden_filter = mounted_asset_hidden_filter()

    def same_version(left, right):
        fields = ("size_bytes", "mtime_ns", "ino", "dev")
        if not isinstance(left, dict) or not isinstance(right, dict):
            return False
        try:
            return all(int(left[key]) == int(right[key]) for key in fields)
        except (KeyError, TypeError, ValueError):
            return False

    def mutate(raw):
        asset = visible_asset_from_snapshot(raw, asset_id, hidden_filter=hidden_filter)
        if not isinstance(asset, dict) or asset.get("version") != expected_version:
            return False
        if not same_version(asset.get("scan_version"), expected_scan_version):
            return False
        source = _asset_local_video_path(asset)
        if source is None:
            return False
        try:
            info = source.stat()
        except OSError:
            return False
        current_scan_version = {
            "size_bytes": int(info.st_size),
            "mtime_ns": int(info.st_mtime_ns),
            "ino": int(info.st_ino),
            "dev": int(info.st_dev),
        }
        if not same_version(current_scan_version, expected_scan_version):
            return False
        metadata = asset.get("metadata")
        if not isinstance(metadata, dict):
            return False
        current_segments = metadata.get("video_segments")
        if not isinstance(current_segments, list):
            return False
        applicable = []
        for shot_index, description in updates.items():
            if type(shot_index) is not int or not 0 <= shot_index < len(current_segments):
                return False
            if not isinstance(current_segments[shot_index], dict):
                return False
            if (
                not isinstance(description, dict)
                or not isinstance(description.get("summary"), str)
                or not isinstance(description.get("tags"), list)
                or any(not isinstance(tag, str) for tag in description["tags"])
            ):
                return False
            applicable.append((shot_index, description))
        if not applicable:
            return False

        updated_asset = dict(asset)
        updated_metadata = dict(metadata)
        updated_segments = list(current_segments)
        for shot_index, description in applicable:
            updated_segment = dict(current_segments[shot_index])
            updated_segment["summary"] = description["summary"]
            updated_segment["tags"] = list(description["tags"])
            updated_segments[shot_index] = updated_segment
        updated_metadata["video_segments"] = updated_segments
        updated_asset["metadata"] = updated_metadata
        updated_asset["version"] = expected_version + 1
        updated_asset["updated_at"] = storage.now_iso()
        document = _asset_search_document(updated_asset)
        if document is None:
            return False

        from gw.core.sqlite_vec_engine import SQLiteVecEngine, _fts_index_text

        db_path = storage.data_root() / ASSET_SEARCH_INDEX_FILENAME
        if not db_path.is_file():
            raise CleanroomException(503, "SEARCH_INDEX_NOT_READY", "本地检索索引尚未建立，请先重建素材索引")
        with SQLiteVecEngine(db_path) as engine:
            # 只刷新全文文本和镜头内容哈希，保留资产/镜头既有视觉向量。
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
                    for shot in _asset_shot_rows(updated_asset)[0]:
                        connection.execute(
                            "UPDATE mvp1_shots SET content_hash=? WHERE asset_id=? AND shot_index=?",
                            (shot["content_hash"], shot["asset_id"], shot["shot_index"]),
                        )
                    connection.commit()
                except Exception:
                    connection.rollback()
                    raise
        asset.update(updated_asset)
        return True

    return bool(state().mutate(mutate))


def rename_asset_file(
    asset_id: str, expected_version: int, new_name: str, display_path: str
) -> Dict[str, Any]:
    """物理重命名已在事务内完成；本函数在同一注册表事务内记账并做 CAS。"""
    def mutate(raw: Dict[str, Any]) -> Any:
        item = _require(raw, asset_id)
        current = int(item.get("version", 1))
        if expected_version != current:
            raise CleanroomException(
                409,
                "VERSION_CONFLICT",
                "素材版本冲突，请重新读取后重试",
                extra={
                    "expected_version": expected_version,
                    "current_version": current,
                },
                expose_extra_fields={"expected_version", "current_version"},
            )
        item["name"] = new_name
        item["display_path"] = display_path
        item["canonical_relpath"] = storage.canonical_relpath(display_path)
        if item.get("path_root_type") == storage.PATH_ROOT_TYPE_PROJECT_WORKSPACE:
            new_rel = storage.extract_project_workspace_relpath(display_path)
            if new_rel:
                item["workspace_relpath"] = new_rel
                meta = item.get("metadata")
                if isinstance(meta, dict):
                    meta["workspace_relpath"] = new_rel
        item.pop("full_sha256_cache", None)
        item["version"] = int(item.get("version", 1)) + 1
        item["updated_at"] = storage.now_iso()
        revision = _bump(raw)
        return {"asset": dict(item), "revision": revision, "data_status": DATA_STATUS_OK}
    result = state().mutate(mutate)
    _sync_project_manifests_best_effort(_collect_asset_project_ids(result["asset"]))
    return result


def archive_assets(asset_ids: List[str], expected_version: Optional[int]) -> Dict[str, Any]:
    """归档资产（不是删除）：移出活跃集合，可被 restore 恢复。"""
    def mutate(raw: Dict[str, Any]) -> Any:
        _cas(raw, expected_version)
        archived = []
        for asset_id in asset_ids:
            item = raw["assets"].get(asset_id)
            if item is None:
                continue
            item = _require(raw, asset_id)
            if _is_builtin_record(item):
                raise CleanroomException(403, "BUILTIN_ASSET_PROTECTED",
                                         "内置资产不允许归档，如需移除请删除至回收站")
            item["archived"] = True
            item["archived_at"] = storage.now_iso()
            item["version"] = int(item.get("version", 1)) + 1
            archived.append(asset_id)
        revision = _bump(raw)
        return {"archived": archived, "count": len(archived),
                "assets": [dict(raw["assets"][aid]) for aid in archived],
                "revision": revision, "data_status": DATA_STATUS_OK}
    return state().mutate(mutate)


def delete_asset(asset_id: str, expected_version: Optional[int], context=None) -> Dict[str, Any]:
    """删除资产：移入回收站并保留可恢复副本。

    同进同出裁定（C4-AC6 / issue #12）：资产注册表是资产存在性的唯一真源。工作流产物与
    工作流文档经 asset_hub_bridge 以同一 asset_id 同时登记在本注册表和素材库
    （AssetLibraryService），两份记录必须随删除/恢复同进同出：

    - 删除时把同 asset_id 的素材库条目一并移除，完整记录暂存进回收站条目
      payload["library_item"]；素材库没有同名条目时不做任何素材库改动。
    - 原子顺序：先移除素材库条目，素材库更新失败则整个删除失败（注册表未动）；
      素材库成功后注册表写入失败则回滚素材库移除，不留半程状态。
    - 恢复见 restore_from_recycle：暂存条目原样放回（同 id/同库/同分类/同字段，幂等）。
    """
    from gw.asset_library.service import default_asset_library_service
    snapshot = state().read()
    existing_item = _require(snapshot, asset_id)
    _cas(snapshot, expected_version, required=True)
    affected_pids = _collect_asset_project_ids([existing_item])
    library_item = default_asset_library_service.remove_item_snapshot(asset_id)
    try:
        def mutate(raw: Dict[str, Any]) -> Any:
            item = _require(raw, asset_id)
            _cas(raw, expected_version, required=True)
            is_builtin = _is_builtin_record(item)
            del raw["assets"][asset_id]
            if is_builtin:
                deleted_builtins = raw.setdefault("deleted_builtin_luts", [])
                if asset_id not in deleted_builtins:
                    deleted_builtins.append(asset_id)
            payload = dict(item)
            if library_item is not None:
                payload["library_item"] = library_item
            entry_id = _seq(raw, "rcy_", raw["recycle_bin"].keys())
            raw["recycle_bin"][entry_id] = {"entry_id": entry_id, "kind": "asset", "asset_id": asset_id,
                                            "payload": payload, "deleted_at": storage.now_iso()}
            event_id = audit_sink.append_event(raw, "asset.deleted", asset_id, context)
            revision = _bump(raw)
            return {"event_id": event_id, "asset_id": asset_id, "deleted": True, "recycle_entry_id": entry_id,
                    "recycled": {"entry_id": entry_id, "asset_id": asset_id, "removed_previews": 0},
                    "revision": revision, "data_status": DATA_STATUS_OK}
        result = state().mutate(mutate)
        if affected_pids:
            _sync_project_manifests_best_effort(affected_pids)
        return result
    except Exception:
        if library_item is not None:
            default_asset_library_service.insert_item_snapshot(library_item)
        raise


def restore_from_recycle(entry_id: str, context=None, expected_version: Optional[int] = None) -> Dict[str, Any]:
    """从回收站恢复条目（同进同出：见 delete_asset docstring 的裁定）。

    回收站条目 payload["library_item"] 暂存过素材库条目时，恢复会把该条目原样放回
    素材库（同 id/同库/同分类/同字段；同 asset_id 已存在则幂等跳过），并从恢复的
    注册表记录中剥掉暂存键。原子顺序与删除对称：先回插素材库（失败即整体失败，
    注册表未动）；注册表恢复失败（404/409）则回滚刚插入的素材库条目。
    """
    from gw.asset_library.service import default_asset_library_service
    peek = state().read()
    _cas(peek, expected_version, required=True)
    existing = peek["recycle_bin"].get(entry_id)
    if existing is None:
        raise CleanroomException(404, "RECYCLE_ENTRY_NOT_FOUND", "回收站条目不存在")
    stashed = dict(existing.get("payload") or {}).get("library_item")
    inserted = False
    if existing["kind"] == "asset" and stashed is not None:
        from gw.core.asset_visibility import asset_visible
        if not asset_visible(existing.get("payload", {})):
            raise CleanroomException(404, "RECYCLE_ENTRY_NOT_FOUND", "回收站条目不存在")
        if existing["asset_id"] in peek["assets"]:
            raise CleanroomException(409, "ASSET_RESTORE_CONFLICT", "恢复目标资产已经存在")
        inserted = default_asset_library_service.insert_item_snapshot(stashed)
    try:
        def mutate(raw: Dict[str, Any]) -> Any:
            _cas(raw, expected_version, required=True)
            entry = raw["recycle_bin"].get(entry_id)
            if entry is None:
                raise CleanroomException(404, "RECYCLE_ENTRY_NOT_FOUND", "回收站条目不存在")
            if entry["kind"] == "asset":
                from gw.core.asset_visibility import asset_visible
                if not asset_visible(entry.get('payload', {})):
                    raise CleanroomException(404, 'RECYCLE_ENTRY_NOT_FOUND', '回收站条目不存在')
                if entry["asset_id"] in raw["assets"]:
                    raise CleanroomException(409, "ASSET_RESTORE_CONFLICT", "恢复目标资产已经存在")
                payload = dict(entry["payload"])
                payload.pop("library_item", None)
                payload.pop("full_sha256_cache", None)
                if _is_builtin_record(payload):
                    payload["hidden"] = False
                raw["assets"][entry["asset_id"]] = payload
                deleted_builtins = raw.get("deleted_builtin_luts")
                if isinstance(deleted_builtins, list) and entry["asset_id"] in deleted_builtins:
                    raw["deleted_builtin_luts"] = [
                        aid for aid in deleted_builtins if aid != entry["asset_id"]
                    ]
                audit_sink.append_event(raw, "asset.recycle_restored", entry["asset_id"], context)
            del raw["recycle_bin"][entry_id]
            revision = _bump(raw)
            return {"entry_id": entry_id, "restored": True, "kind": entry["kind"],
                    "revision": revision, "data_status": DATA_STATUS_OK}
        result = state().mutate(mutate)
        restored_pids = _collect_asset_project_ids([existing.get("payload") or {}])
        if restored_pids:
            _sync_project_manifests_best_effort(restored_pids)
        return result
    except Exception:
        if inserted and isinstance(stashed, dict):
            default_asset_library_service.remove_item_snapshot(str(stashed.get("asset_id") or ""))
        raise


def restore_asset(asset_id: str, context=None, expected_version: Optional[int] = None) -> Dict[str, Any]:
    """从归档状态恢复资产：强制 expected_version CAS（注册表 revision 口径）。"""
    def mutate(raw: Dict[str, Any]) -> Any:
        item = _require(raw, asset_id)
        _cas(raw, expected_version, required=True)
        was_archived = bool(item.get("archived"))
        item["archived"] = False
        item.pop("archived_at", None)
        if was_archived:
            audit_sink.append_event(raw, "asset.unarchived", asset_id, context)
        item["version"] = int(item.get("version", 1)) + 1
        revision = _bump(raw)
        return {"asset_id": asset_id, "restored": True, "revision": revision, "data_status": DATA_STATUS_OK}
    return state().mutate(mutate)


def get_asset(asset_id: str) -> Dict[str, Any]:
    from gw.asset_registry import builtin_luts
    raw = state().read()
    item = annotate_asset_provenance([_require(raw, asset_id)], raw=raw)[0]
    if builtin_luts.is_managed_lut_display_path(item.get("display_path")):
        item["can_recycle"] = True
    # 详情同时回填已关联素材，前端据此渲染关联列表与「解除关联」入口。
    return {**item, "related_assets": _related_assets_for(raw, item)}


def _content_registry_snapshot() -> Dict[str, Any]:
    """按当前执行上下文选择正文读取用的注册表快照（NAS 读实时状态，本机复用只读快照）。"""
    context = workspace_context.current_execution_context()
    if context is None:
        context = default_workspace_service.build_execution_context()
    if context.get("workspace_mode") == MODE_NAS and context.get("result_root"):
        return state().read()
    return readonly_registry_snapshot()


def get_asset_for_content(asset_id: str) -> Dict[str, Any]:
    """读取正文所需的登记信息，不构造详情投影。"""
    return dict(_require(_content_registry_snapshot(), asset_id))


def resolve_content_file(asset_id: str) -> Tuple[Dict[str, Any], Path]:
    """单一受管入口：基于注册表记录的 (relative_path/display_path, root_id) 单次解析正文原文件。

    安全口径（QIN-788）：
    - 不对已 ``.resolve()`` 展开的绝对路径/UNC 字符串做二次无 ``root_id`` 的
      ``resolve_within_roots``，避免 Windows 映射盘展开为 UNC 后因命名空间差异误报 403；
    - 对已移除（``removed``）来源根、未挂载/未授权来源根、符号链接/重解析点逃逸、
      ``../`` 路径穿越保持严格 403 失败关闭；
    - 文件不存在或不是普通文件时返回 404 ``FILE_NOT_FOUND``（远程素材返回 403
      ``REMOTE_ASSET_READ_ONLY``）。
    """
    raw = _content_registry_snapshot()
    item = _require(raw, asset_id)
    record = dict(item)

    if _is_removed_asset(item, _removed_root_ids_for_search()):
        raise CleanroomException(
            403,
            "PATH_OUTSIDE_ALLOWED_ROOTS",
            "素材来源根已移除或未授权",
        )

    expected_project_id = str(item.get("project_id") or "").strip() or None
    meta_obj = item.get("metadata") if isinstance(item.get("metadata"), dict) else {}
    path_root_type = str(
        item.get("path_root_type") or meta_obj.get("path_root_type") or ""
    ).strip()
    workspace_relpath = str(
        item.get("workspace_relpath") or meta_obj.get("workspace_relpath") or ""
    ).strip()
    if (
        expected_project_id
        and path_root_type == storage.PATH_ROOT_TYPE_PROJECT_WORKSPACE
        and workspace_relpath
    ):
        resolved = storage.resolve_project_workspace_relative_path(
            expected_project_id,
            workspace_relpath,
            must_exist=True,
        )
        if not resolved.is_file():
            raise CleanroomException(404, "FILE_NOT_FOUND", "素材原文件不存在或不可读取")
        return record, resolved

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
            alias_path = _confirmed_alias_media_path(
                str(storage_root_id or ""),
                str(root_id or ""),
                str(canonical_relpath or ""),
            )
            if alias_path is not None:
                return record, alias_path
            raise CleanroomException(
                403,
                "PATH_OUTSIDE_ALLOWED_ROOTS",
                "素材来源根未挂载或未授权",
            ) from None
        raise

    if resolved.is_file():
        return record, resolved

    alias_path = _confirmed_alias_media_path(
        str(storage_root_id or ""),
        str(root_id or ""),
        str(canonical_relpath or ""),
    )
    if alias_path is not None:
        return record, alias_path

    if record.get("is_remote"):
        raise CleanroomException(403, "REMOTE_ASSET_READ_ONLY", "远程素材没有可读取的本地正文")
    raise CleanroomException(404, "FILE_NOT_FOUND", "素材原文件不存在或不可读取")


_ASSET_CATEGORY_EXTENSIONS = {
    "image": frozenset({
        "jpg", "jpeg", "png", "gif", "webp", "bmp", "tif", "tiff", "heic", "heif",
        "avif", "raw", "svg", "eps", "psd", "ai", "cdr", "hdr", "exr",
    }),
    "video": frozenset({"mp4", "mov", "mkv", "avi", "webm", "m4v", "flv", "wmv", "ts"}),
    "audio": frozenset({"mp3", "wav", "flac", "aac", "ogg", "m4a", "aiff", "aif", "wma", "opus"}),
    "document": frozenset({
        "txt", "csv", "tsv", "json", "xml", "html", "htm", "md", "markdown", "rtf", "doc", "docx",
        "odt", "ppt", "pptx", "odp", "xls", "xlsx", "ods", "pdf", "srt", "vtt", "yaml", "yml",
        "ass", "ssa",
    }),
    "model": frozenset({
        "stl", "3mf", "obj", "fbx", "gltf", "glb", "usd", "usdz", "step", "stp", "iges", "igs",
        "dxf", "ply", "3ds", "dae", "ifc", "wrl", "vrml", "blend", "c4d", "max", "ma", "mb",
        "ckpt", "safetensors", "pt", "pth", "onnx", "gguf",
    }),
    "font": frozenset({"ttf", "otf", "ttc", "otc", "woff", "woff2"}),
    "lut": frozenset({"cube"}),
}
_ASSET_CATEGORY_BY_EXTENSION = {
    extension: category
    for category, extensions in _ASSET_CATEGORY_EXTENSIONS.items()
    for extension in extensions
}


def _asset_extension(asset: Dict[str, Any]) -> str:
    metadata = asset.get("metadata")
    metadata = metadata if isinstance(metadata, dict) else {}
    values = [
        asset.get("name"), asset.get("display_path"), asset.get("relative_path"), asset.get("file_name"),
        asset.get("filename"), metadata.get("name"), metadata.get("file_name"),
        metadata.get("filename"), metadata.get("original_filename"),
    ]
    direct_extension = str(metadata.get("extension") or metadata.get("file_extension") or "")
    values.append(direct_extension)
    for value in values:
        text = str(value or "").split("?", 1)[0].split("#", 1)[0].replace("\\", "/")
        name = text.rsplit("/", 1)[-1].strip().lower()
        extension = name.rsplit(".", 1)[-1] if "." in name else name.lstrip(".")
        if extension in _ASSET_CATEGORY_BY_EXTENSION:
            return extension
    return ""


def _asset_category(asset: Dict[str, Any]) -> str:
    extension_category = _ASSET_CATEGORY_BY_EXTENSION.get(_asset_extension(asset))
    if extension_category:
        return extension_category
    kind = str(asset.get("kind") or asset.get("media_type") or asset.get("type") or "").lower()
    if kind == "text":
        return "document"
    return kind if kind in _ASSET_CATEGORY_EXTENSIONS else "other"


_ASSET_LIST_METADATA_FIELDS = (
    "source_id",
    "classification",
    "collect_sources",
    "preview_url",
    "width",
    "height",
    "frame_rate",
    "duration",
    "bitrate",
    "bit_rate",
    "audio_bitrate",
    "original_filename",
    "file_name",
    "filename",
    "extension",
    "file_extension",
    "workflow_id",
    "job_id",
)
_ASSET_LIST_VIDEO_SEGMENT_FIELDS = ("start_sec", "end_sec", "tags", "summary")
_ASSET_LIST_SOURCE_CONTEXT_FIELDS = ("project_id", "canvas_id")
_ASSET_LIST_COMFYUI_FIELDS = ("source", "has_workflow", "has_prompt_graph")


def _project_asset_metadata_for_list(metadata: Any) -> Dict[str, Any]:
    """为列表视图保留轻量卡片字段，丢弃工作流、提示词与任意原始载荷。"""
    if not isinstance(metadata, dict):
        return {}
    result = {
        key: metadata[key]
        for key in _ASSET_LIST_METADATA_FIELDS
        if key in metadata
    }

    source_context = metadata.get("source_context")
    if isinstance(source_context, dict):
        projected_source = {
            key: source_context[key]
            for key in _ASSET_LIST_SOURCE_CONTEXT_FIELDS
            if key in source_context
        }
        if projected_source:
            result["source_context"] = projected_source

    lut = metadata.get("lut")
    if isinstance(lut, dict) and "preview_url" in lut:
        result["lut"] = {"preview_url": lut["preview_url"]}

    video_segments = metadata.get("video_segments")
    if isinstance(video_segments, list):
        result["video_segments"] = [
            {
                key: segment[key]
                for key in _ASSET_LIST_VIDEO_SEGMENT_FIELDS
                if key in segment
            }
            for segment in video_segments
            if isinstance(segment, dict)
        ]

    generation = metadata.get("generation")
    if isinstance(generation, dict):
        projected_generation: Dict[str, Any] = {}
        comfyui = generation.get("comfyui")
        if isinstance(comfyui, dict):
            projected_comfyui = {
                key: comfyui[key]
                for key in _ASSET_LIST_COMFYUI_FIELDS
                if key in comfyui
            }
            if projected_comfyui:
                projected_generation["comfyui"] = projected_comfyui
        # 【QIN-558】卡片列表仅投影提示词存在性标记，避免下发原始 prompt 长文本。
        prompt = generation.get("prompt")
        if (isinstance(prompt, str) and prompt.strip()) or generation.get("has_prompt") is True:
            projected_generation["has_prompt"] = True
        if projected_generation:
            result["generation"] = projected_generation
    return result


def _project_asset_list_response(payload: Dict[str, Any], view: Optional[str]) -> Dict[str, Any]:
    """只投影显式卡片视图的分页结果，不改变存储记录或分页元数据。"""
    if view not in {"card", "grid", "list"}:
        return payload
    assets = payload.get("assets")
    if not isinstance(assets, list):
        return payload
    projected = []
    for asset in assets:
        if not isinstance(asset, dict):
            projected.append(asset)
            continue
        item = {**asset}
        if "metadata" in asset:
            item["metadata"] = _project_asset_metadata_for_list(asset.get("metadata"))
        projected.append(item)
    return {**payload, "assets": projected, "items": projected}


def _resolve_visual_max_distance() -> float:
    from gw.asset_registry.hybrid_search import (
        DEFAULT_VISUAL_SEMANTIC_MAX_DISTANCE,
        VISUAL_SEMANTIC_MAX_DISTANCE_ENV,
    )

    raw = os.environ.get(VISUAL_SEMANTIC_MAX_DISTANCE_ENV, "").strip()
    if raw:
        try:
            value = float(raw)
            if 0.0 < value <= 2.0:
                return value
        except ValueError:
            pass
    return DEFAULT_VISUAL_SEMANTIC_MAX_DISTANCE


def _encode_visual_search_query(
    query: str, *, expected_model_version: Optional[str]
) -> Optional[Tuple[float, ...]]:
    """委托 routes_asset_registry 的共享编码器单例与 _QUERY_EMBED_CACHE（按调用期动态导入防循环引用）。"""
    from gw.api import routes_asset_registry

    result = routes_asset_registry._encode_shot_query(
        query, expected_model_version=expected_model_version
    )
    if result is None:
        return None
    return tuple(result)


def _semantic_visual_recall_for_assets(
    query: str,
) -> Tuple[str, Optional[str], str, Dict[str, Dict[str, Any]]]:
    """素材库顶部搜索框的视觉语义召回轨（覆盖 c18_vectors 图片 + mvp1_shot_vectors 视频镜头）。

    任一前置条件未满足时诚实降级为 ``("lexical_only", reason, strategy, {})``。
    三段独立异常捕获：
    - Stage 1（打开索引/读元数据/计数）：``index_storage_error``（仅作用于 /assets）
    - Stage 2（共享查询编码）：``query_vector_encode_error``
    - Stage 3（向量查询）：``engine_vector_search_degraded``
    """
    from gw.asset_registry.embedder import DEFAULT_MODEL_ID
    from gw.asset_registry.hybrid_search import (
        ASSET_HYBRID_RRF_K,
        ASSET_VISUAL_RRF_WEIGHT,
        resolve_visual_retrieval_strategy,
    )
    from gw.core.sqlite_vec_engine import MAX_QUERY_LENGTH, MAX_SEARCH_LIMIT, SQLiteVecEngine

    clean = (query or "").strip()
    if not clean or len(clean) > MAX_QUERY_LENGTH:
        return "lexical_only", "invalid_query", "exact_float32", {}
    if not shot_vector_enabled():
        return "lexical_only", "feature_disabled", "exact_float32", {}
    model_status = shot_vector_model_status()
    if not model_status.get("ready"):
        return "lexical_only", "model_not_ready", "exact_float32", {}
    db_path = storage.data_root() / ASSET_SEARCH_INDEX_FILENAME
    if not db_path.is_file():
        return "lexical_only", "index_missing", "exact_float32", {}

    # Stage 1：打开索引、校验元数据与统计向量规模（存储/IO 故障归因 index_storage_error）
    try:
        engine = SQLiteVecEngine(db_path)
    except (sqlite3.Error, OSError):
        return "lexical_only", "index_storage_error", "exact_float32", {}

    with engine:
        try:
            if not engine.vector_enabled:
                return "lexical_only", "engine_vector_disabled", "exact_float32", {}
            meta = engine.index_metadata()
            if meta is None or not meta.model_id:
                return "lexical_only", "index_metadata_missing", "exact_float32", {}
            if meta.model_id != DEFAULT_MODEL_ID:
                return "lexical_only", "index_model_mismatch", "exact_float32", {}
            if meta.dimensions != engine.dimensions:
                return "lexical_only", "index_dimension_mismatch", "exact_float32", {}

            total_vectors = engine.image_vector_count() + engine.shot_vector_count()
            strategy = resolve_visual_retrieval_strategy(total_vectors)
            if total_vectors <= 0:
                return "lexical_only", "no_visual_vectors", strategy, {}
        except (sqlite3.Error, OSError):
            return "lexical_only", "index_storage_error", "exact_float32", {}

        # Stage 2：共享查询文本编码（复用 _QUERY_EMBED_CACHE 与 _SHOT_VECTOR_EMBEDDER）
        try:
            query_vector = _encode_visual_search_query(
                clean, expected_model_version=meta.model_version
            )
        except Exception:
            return "lexical_only", "query_vector_encode_error", strategy, {}
        if query_vector is None:
            return "lexical_only", "query_vector_unavailable", strategy, {}

        # Stage 3：双索引向量召回（镜头轨扩窗至 MAX_SEARCH_LIMIT=1000 后按 asset_id 去重聚合）
        max_dist = _resolve_visual_max_distance()
        try:
            img_matches = engine.search_vectors(query_vector, limit=200)
            shot_matches = engine.search_shot_vectors(query_vector, limit=MAX_SEARCH_LIMIT)
        except (sqlite3.Error, OSError):
            return "lexical_only", "engine_vector_search_degraded", strategy, {}
        if engine.last_vector_search_degraded and engine.last_shot_vector_search_degraded:
            return "lexical_only", "engine_vector_search_degraded", strategy, {}

        best_by_asset: Dict[str, Tuple[float, str]] = {}
        for m in img_matches:
            dist = float(m.distance)
            if dist <= max_dist:
                aid = str(m.asset_id)
                prev = best_by_asset.get(aid)
                if prev is None or dist < prev[0]:
                    best_by_asset[aid] = (dist, "image")
        for m in shot_matches:
            dist = float(m.distance)
            if dist <= max_dist:
                aid = str(m.asset_id)
                prev = best_by_asset.get(aid)
                if prev is None or dist < prev[0]:
                    best_by_asset[aid] = (dist, "shot")
        if not best_by_asset:
            return "hybrid", None, strategy, {}

        ordered = sorted(best_by_asset.items(), key=lambda pair: (pair[1][0], pair[0]))
        best_dist = ordered[0][1][0]
        cutoff_dist = min(max_dist, best_dist + 0.16)
        hits: Dict[str, Dict[str, Any]] = {}
        rank = 0
        for aid, (dist, source) in ordered:
            if dist > cutoff_dist:
                continue
            rank += 1
            similarity = max(-1.0, min(1.0, 1.0 - (dist * dist) / 2.0))
            hits[aid] = {
                "rank": rank,
                "rrf": ASSET_VISUAL_RRF_WEIGHT / (ASSET_HYBRID_RRF_K + rank),
                "distance": dist,
                "similarity": similarity,
                "source": source,
            }
        return "hybrid", None, strategy, hits


def list_assets(limit: int, offset: int, query: Optional[str], kind: Optional[str],
                archived: Optional[bool], *, cursor: Optional[str] = None, sort: Optional[str] = None,
                view: Optional[str] = None, category: Optional[str] = None, tag: Optional[str] = None,
                project_id: Optional[str] = None, include_tags: Optional[str] = None,
                exclude_tags: Optional[str] = None, root_id: Optional[str] = None,
                collection_id: Optional[str] = None, recent_days: Optional[int] = None,
                structured: bool = False, scope: Any = None, text: Optional[str] = None,
                filters: Any = None, include: Any = None,
                entity_type: Optional[str] = None,
                entity_id: Optional[str] = None,
                shot_size: Optional[str] = None,
                camera_movement: Optional[str] = None,
                focal_length: Optional[str] = None,
                lighting_phase: Optional[str] = None,
                aspect_ratio: Optional[str] = None,
                include_removed: bool = False,
                dynamic_limit: Optional[int] = None,
                folder_path: Optional[str] = None,
                board_sources: Optional[str] = None) -> Dict[str, Any]:
    if structured:
        if (
            root_id
            or folder_path
            or board_sources
            or collection_id
            or any(
                value is not None
                for value in (
                    kind,
                    archived,
                    category,
                    tag,
                    project_id,
                    include_tags,
                    exclude_tags,
                    recent_days,
                    entity_type,
                    entity_id,
                    shot_size,
                    camera_movement,
                    focal_length,
                    lighting_phase,
                    aspect_ratio,
                )
            )
        ):
            raise CleanroomException(400, "UNSUPPORTED_FILTER_VALUE",
                                     "结构化查询不能混用旧版过滤参数")
        result = _list_structured_assets(
            limit=limit,
            offset=offset,
            cursor=cursor,
            scope=scope,
            text=text,
            filters=filters,
            sort=sort,
            include=include,
            include_removed=include_removed,
        )
        return _project_asset_list_response(result, view)
    cutoff = None
    if recent_days is not None:
        if type(recent_days) is not int or not 1 <= recent_days <= 36500:
            raise CleanroomException(400, "INVALID_REQUEST", "recent_days必须是1到36500的整数")
        cutoff = (datetime.now(timezone.utc).replace(hour=0, minute=0, second=0, microsecond=0)
                  - timedelta(days=recent_days)).strftime("%Y-%m-%dT%H:%M:%SZ")
    raw = readonly_registry_snapshot()
    explicit_sort = sort
    ordering = sort or "asset_id"
    if ordering not in {"asset_id", "newest", "oldest", "name", "size_desc", "relevance"}:
        raise CleanroomException(400, "UNSUPPORTED_OPTION", "不支持的资产排序")
    if view and view not in {"card", "grid", "list"}:
        raise CleanroomException(400, "UNSUPPORTED_OPTION", "不支持的资产显示方式")

    cinematography_input: Dict[str, Any] = {}
    for key, val in (
        ("entity_type", entity_type),
        ("entity_id", entity_id),
        ("shot_size", shot_size),
        ("camera_movement", camera_movement),
        ("focal_length", focal_length),
        ("lighting_phase", lighting_phase),
        ("aspect_ratio", aspect_ratio),
    ):
        if val is not None:
            cinematography_input[key] = val

    normalized_cinematography: Dict[str, Any] = {}
    if cinematography_input:
        try:
            validated = CinematographyAssetFilters.model_validate(cinematography_input)
            normalized_cinematography = validated.model_dump(
                mode="json", exclude_unset=True
            )
        except ValidationError as exc:
            paths = sorted(
                {
                    ".".join(str(part) for part in error.get("loc", ()))
                    for error in exc.errors()
                }
            )
            field_paths = ", ".join(paths) or "filters"
            raise CleanroomException(
                400,
                "UNSUPPORTED_FILTER_VALUE",
                f"摄制或实体母库过滤字段无效：{field_paths}",
            ) from None

    includes = sorted({part.strip() for part in (include_tags or "").split(",") if part.strip()})
    excludes = sorted({part.strip() for part in (exclude_tags or "").split(",") if part.strip()})
    cinematography_tokens = sorted(
        (key, tuple(val) if isinstance(val, list) else val)
        for key, val in normalized_cinematography.items()
    )
    board_scope = None
    if board_sources is not None:
        try:
            board_scope = json.loads(board_sources)
            if (not isinstance(board_scope, dict)
                    or set(board_scope) != {"visible", "known", "automatic", "automatic_only"}
                    or any(not isinstance(board_scope[key], list)
                           or any(not isinstance(value, str) or len(value) > 128 for value in board_scope[key])
                           or len(board_scope[key]) > 500 for key in ("visible", "known"))
                    or any(type(board_scope[key]) is not bool for key in ("automatic", "automatic_only"))):
                raise ValueError()
        except (ValueError, TypeError):
            raise CleanroomException(400, "INVALID_REQUEST", "看板来源过滤无效") from None
    filters = [query or "", kind or "", archived, ordering, category or "", tag or "", project_id or "",
               includes, excludes, cutoff, root_id or "", collection_id or "",
               cinematography_tokens, folder_path or "", board_scope]
    fingerprint = hashlib.sha256(json.dumps(filters, ensure_ascii=False, sort_keys=True).encode("utf-8")).hexdigest()
    if cursor:
        try:
            if len(cursor) > 2048:
                raise ValueError()
            decoded = json.loads(base64.b64decode(cursor + "=" * (-len(cursor) % 4), altchars=b"-_", validate=True))
            cursor_keys = set(decoded) if isinstance(decoded, dict) else set()
            if (not isinstance(decoded, dict)
                    or cursor_keys not in ({"offset", "revision", "query"},
                                           {"offset", "revision", "query", "last_location"})
                    or type(decoded["offset"]) is not int or decoded["offset"] < 0
                    or type(decoded["revision"]) is not int or decoded["query"] != fingerprint
                    or (offset and offset != decoded["offset"])):
                raise ValueError()
            if "last_location" in decoded and (
                not isinstance(decoded["last_location"], dict)
                or set(decoded["last_location"]) != {"root_id", "canonical_relpath"}
                or not all(isinstance(value, str) for value in decoded["last_location"].values())
            ):
                raise ValueError()
        except (ValueError, TypeError, KeyError, UnicodeError):
            raise CleanroomException(400, "INVALID_CURSOR", "分页游标无效或不属于当前查询") from None
        current_collection_rev = _collection_revision(raw)
        if decoded["revision"] != current_collection_rev:
            raise CleanroomException(409, "VERSION_CONFLICT", "资产列表已变化，请从第一页重新读取",
                                     extra={"expected_version": decoded["revision"], "current_version": current_collection_rev},
                                     expose_extra_fields={"expected_version", "current_version"})
        offset = decoded["offset"]
    from gw.core.asset_visibility import asset_visible
    removed_ids = set() if include_removed else _removed_root_ids()
    hidden_filter = mounted_asset_hidden_filter()
    items = [
        dict(a) for a in raw["assets"].values()
        if asset_visible(a) and not _hidden_builtin(a) and not hidden_filter(a)
        and (include_removed or not _is_removed_asset(a, removed_ids))
    ]
    root_facets = []
    if root_id or any(
        not item.get("is_remote") and (item.get("storage_root_id") or item.get("root_id"))
        for item in items
    ):
        from gw.asset_registry import index_jobs

        root_facets = index_jobs.root_facets()
    root_availability = {
        str(root.get("id") or ""): str(root.get("availability") or "offline")
        for root in root_facets
    }
    root_availability_reason = {
        str(root.get("id") or ""): str(root.get("availability_reason") or "")
        for root in root_facets
    }
    from gw.asset_registry import builtin_luts
    from gw.settings.service import default_storage_settings_service
    source_read_only = default_storage_settings_service.get_snapshot().local_library_read_only
    for item in items:
        source_id = str(item.get("storage_root_id") or "")
        asset_root_id = str(item.get("root_id") or "")
        item["can_recycle"] = builtin_luts.is_managed_lut_display_path(item.get("display_path"))
        if not item.get("is_remote") and (source_id or asset_root_id):
            availability_id = source_id or asset_root_id
            item["can_recycle"] = not source_read_only.get(availability_id, False) and root_availability.get(availability_id) == "available"
            item["root_availability"] = root_availability.get(
                availability_id, "offline"
            )
            item["root_availability_reason"] = root_availability_reason.get(
                availability_id, "MOUNT_ROOT_REMOVED"
            )
    if root_id:
        # QIN-596：facets 合并后主 ID 与任一 alias 身份均可作 root_id 输入；
        # 请求身份先展开为其所属身份组再过滤，旧身份请求与主 ID 请求同结果。
        identity_groups = _root_identity_groups(root_facets)
        group = identity_groups.get(str(root_id))
        if group is None:
            raise CleanroomException(404, "ROOT_NOT_FOUND", "素材来源根不存在")
        members = group["members"]
        items = [
            a for a in items
            if str(a.get("storage_root_id") or a.get("root_id") or "") in members
        ]
    elif not include_removed:
        items = [a for a in items if a.get("root_availability") != "removed"]
    if board_scope is not None:
        visible_sources = set(board_scope["visible"])
        known_sources = set(board_scope["known"])
        def belongs_to_board(asset: Dict[str, Any]) -> bool:
            # QIN-553：内置分发资产无用户来源根，放行到看板后由前端
            # customAssetLibraryBaseItems 按 kinds/extensions 收敛，只在
            # 匹配类型的看板（如 LUT 库）显示，不混入其他看板。
            if _is_builtin_record(asset):
                return True
            source = str(asset.get("storage_root_id") or "")
            if board_scope["automatic_only"]:
                return bool(visible_sources and board_scope["automatic"] and source not in known_sources)
            if source in known_sources:
                return source in visible_sources
            return bool(visible_sources and board_scope["automatic"])
        items = [item for item in items if belongs_to_board(item)]
    if folder_path:
        selected_folder = folder_path.replace("\\", "/").strip("/")
        def in_folder(asset: Dict[str, Any]) -> bool:
            relative = str(asset.get("relative_path") or asset.get("canonical_relpath") or "").replace("\\", "/").strip("/")
            folder = relative.rpartition("/")[0]
            if selected_folder == "__root__":
                return not folder
            return folder == selected_folder or folder.startswith(selected_folder + "/")
        items = [item for item in items if in_folder(item)]
    if collection_id:
        def belongs_to_collection(asset: Dict[str, Any]) -> bool:
            value = asset.get("collection_id")
            if value is None:
                value = asset.get("folder_id")
            if isinstance(value, (list, tuple, set)):
                return collection_id in {str(item) for item in value}
            return str(value or "") == collection_id
        items = [a for a in items if belongs_to_collection(a)]
    if archived is not None:
        items = [a for a in items if bool(a.get("archived")) == bool(archived)]
    if kind:
        normalized_kind = str(kind).lower()
        if normalized_kind in {*_ASSET_CATEGORY_EXTENSIONS, "other"}:
            items = [a for a in items if _asset_category(a) == normalized_kind]
        else:
            items = [a for a in items if str(a.get("kind") or "") == kind]
    transcript_matches: dict[str, list[Dict[str, Any]]] = {}
    transcript_asset_ids: set[str] = set()
    search_mode = "lexical_only"
    semantic_reason: Optional[str] = None
    retrieval_strategy = "exact_float32"
    semantic_hits: Dict[str, Dict[str, Any]] = {}
    lexical_hit_ids: set[str] = set()
    if query:
        try:
            from gw.asset_registry import asr_transcription
            from gw.asset_registry.transcript_index import search_transcripts

            if asr_transcription.settings()["enabled"]:
                for match in search_transcripts(query, limit=200):
                    asset_key = str(match.get("asset_id") or "")
                    transcript_asset_ids.add(asset_key)
                    transcript_matches.setdefault(asset_key, []).append(match)
        except (OSError, RuntimeError, ValueError, sqlite3.Error):
            # ASR FTS 不可用时按原有资产搜索继续工作。
            transcript_matches = {}
            transcript_asset_ids = set()

        (
            search_mode,
            semantic_reason,
            retrieval_strategy,
            semantic_hits,
        ) = _semantic_visual_recall_for_assets(query)

        needle = query.casefold()
        tags_map = raw.get("tags") if isinstance(raw.get("tags"), dict) else None
        lexical_tiers: Dict[str, int] = {}

        def _classify_lexical_tier(a: Dict[str, Any]) -> Optional[int]:
            name_cf = str(a.get("name", "")).casefold()
            stem_cf = Path(str(a.get("name", ""))).stem.casefold() if a.get("name") else ""
            aid_cf = str(a.get("asset_id", "")).casefold()
            tag_names = [t.casefold() for t in _resolved_asset_tag_names(a, tags_map)]
            content_labels = [c.casefold() for c in _asset_content_label_text(a)]
            # Tier 0：精确文件名 / 去扩展名精确匹配 / 精确 ID / 精确标签 / 精确内容标签
            if (
                needle in (name_cf, aid_cf)
                or (stem_cf and needle == stem_cf)
                or needle in tag_names
                or needle in content_labels
            ):
                return 0
            # Tier 1：文件名 / ID / 标签 / 内容标签强子串命中
            if (
                needle in name_cf
                or needle in aid_cf
                or any(needle in t for t in tag_names)
                or any(needle in c for c in content_labels)
            ):
                return 1
            # Tier 2：镜头标签 / 摘要 / 台词（ASR）弱子串命中
            if str(a.get("asset_id") or "") in transcript_asset_ids:
                return 2
            metadata = a.get("metadata") or {}
            for seg in metadata.get("video_segments") or []:
                if isinstance(seg, dict):
                    for st in seg.get("tags") or []:
                        if needle in str(st).casefold():
                            return 2
                    if needle in str(seg.get("summary") or "").casefold():
                        return 2
            return None

        matched_items: List[Dict[str, Any]] = []
        for a in items:
            aid = str(a.get("asset_id") or "")
            tier = _classify_lexical_tier(a)
            if tier is not None:
                lexical_hit_ids.add(aid)
                lexical_tiers[aid] = tier
            if tier is not None or aid in semantic_hits:
                matched_items.append(a)
        items = matched_items
    if cutoff:
        items = [a for a in items if str(a.get("created_at") or "") >= cutoff]
    if category:
        if "," in str(category):
            categories = [part.strip().lower() for part in str(category).split(",") if part.strip()]
            valid_categories = {*_ASSET_CATEGORY_EXTENSIONS, "other"}
            if not categories or any(part not in valid_categories for part in categories):
                raise CleanroomException(400, "UNSUPPORTED_FILTER_VALUE", "不支持的资产分类筛选")
            category_set = set(categories)
            items = [a for a in items if _asset_category(a) in category_set]
        else:
            items = [a for a in items if _asset_category(a) == category]
    if project_id:
        if project_id == "__all__":
            items = [a for a in items if a.get("project_ids") or a.get("project_id")]
        else:
            items = [a for a in items if project_id in a.get("project_ids", []) or a.get("project_id") == project_id]
    def tagged(asset, selected):
        return selected in asset.get("tags", []) or any(
            str(raw["tags"].get(value, {}).get("name", "")).casefold() == selected.casefold()
            for value in asset.get("tags", []))
    if tag:
        includes.append(tag)
    if includes:
        items = [a for a in items if all(tagged(a, selected) for selected in includes)]
    if excludes:
        items = [a for a in items if not any(tagged(a, selected) for selected in excludes)]
    if normalized_cinematography:
        active_cinematography = dict(normalized_cinematography)
        if project_id and project_id != "__all__" and "project_id" not in active_cinematography:
            active_cinematography["project_id"] = [project_id]
        items = _apply_cinematography_filters(items, active_cinematography)
    # 先以稳定ID排序，再稳定按所选字段排序，保证同值分页不重复/丢项。
    items.sort(key=lambda a: a["asset_id"])
    if (
        query
        and search_mode == "hybrid"
        and (explicit_sort is None or explicit_sort == "relevance")
    ):
        from gw.asset_registry.hybrid_search import compute_asset_hybrid_rrf_scores

        visible_ids = {str(a.get("asset_id") or "") for a in items}
        created_at_by_id = {
            str(a.get("asset_id") or ""): str(a.get("created_at") or "")
            for a in items
        }
        visible_lex_tiers = {
            aid: tier for aid, tier in lexical_tiers.items() if aid in visible_ids
        }
        visible_sem_hits = {
            aid: sem for aid, sem in semantic_hits.items() if aid in visible_ids
        }
        rrf_scores = compute_asset_hybrid_rrf_scores(
            visible_lex_tiers, created_at_by_id, visible_sem_hits
        )
        # 稳定多轮破平：asset_id 升序（已排）→ created_at 降序 → RRF 总分降序
        items.sort(key=lambda a: str(a.get("created_at") or ""), reverse=True)
        items.sort(
            key=lambda a: round(rrf_scores.get(str(a.get("asset_id") or ""), 0.0), 12),
            reverse=True,
        )
    elif ordering in {"newest", "oldest"}:
        items.sort(key=lambda a: str(a.get("created_at") or ""), reverse=ordering == "newest")
    elif ordering == "name":
        items.sort(key=lambda a: str(a.get("name") or "").casefold())
    elif ordering == "size_desc":
        items.sort(key=lambda a: a.get("size_bytes") if type(a.get("size_bytes")) in {int, float} else -1, reverse=True)
    total = len(items)
    # QIN-584：动态上限对所有库规模生效。旧逻辑只在 total > 1500 时收窄，
    # 千级库配 limit=1500 等于一次下发全库，首屏被整库列表拖住。
    if dynamic_limit is not None:
        limit = min(limit, dynamic_limit)
    page = items[offset:offset + limit]
    # 只装饰当前页：来源名与文件修改时间按页下发，避免为全库逐条 stat。
    # QIN-582：复用本请求已算好的 root_facets；QIN-604：空列表也原样传入（表示
    # 本请求已判定无需来源探测），否则 root_facets or None 会让显示名装饰再跑
    # 一遍挂载探测链，24 并发下成为 /assets 的主要串行开销。
    page = annotate_asset_provenance(page, raw=raw, root_facets=root_facets)
    # 分页副本上补关联素材摘要：只读路径不回写状态，副本避免污染后续 mutate 的原始记录。
    relation_index = _relation_target_index(raw)
    page = [
        {**asset, "related_assets": _related_assets_for(raw, asset, relation_index)}
        for asset in page
    ]
    for asset in page:
        aid = str(asset.get("asset_id") or "")
        sem = semantic_hits.get(aid)
        if sem is not None:
            asset["semantic_match"] = {
                "source": sem["source"],
                "distance": round(float(sem["distance"]), 4),
                "similarity": round(float(sem["similarity"]), 4),
            }
        matches = transcript_matches.get(aid)
        if matches:
            metadata = copy.deepcopy(asset.get("metadata") if isinstance(asset.get("metadata"), dict) else {})
            segments = metadata.get("video_segments")
            first = matches[0]
            segment_index = int(first["segment_idx"])
            if isinstance(segments, list) and 0 <= segment_index < len(segments) and isinstance(segments[segment_index], dict):
                segment = segments[segment_index]
                tags = list(segment.get("tags") or [])
                marker = f"[台词] {str(first.get('text') or '').strip()}"
                if marker not in tags:
                    segment["tags"] = [*tags, marker]
                # 该搜索响应是只读投影：卡片命中徽标定位到说话片段绝对时间，
                # 真源中的 video_segments 镜头边界不变。
                segment["start_sec"] = float(first["start_sec"])
                segment["end_sec"] = float(first["end_sec"])
            asset["metadata"] = metadata
            asset["transcript_search_match"] = {
                "label": "[台词]",
                "segment_idx": segment_index,
                "start_sec": float(first["start_sec"]),
                "end_sec": float(first["end_sec"]),
                "text": str(first.get("text") or ""),
            }
    has_more = offset + len(page) < total
    next_offset = offset + len(page) if has_more else None
    next_cursor = None
    if has_more:
        last_asset = page[-1]
        next_cursor = base64.urlsafe_b64encode(json.dumps({
            "offset": next_offset,
            "revision": _collection_revision(raw),
            "query": fingerprint,
            "last_location": {
                "root_id": str(last_asset.get("root_id") or ""),
                "canonical_relpath": str(last_asset.get("canonical_relpath") or ""),
            },
        }, separators=(",", ":")).encode()).decode().rstrip("=")
    return _project_asset_list_response(
        {"assets": page, "items": page, "total": total, "total_known": True,
         "limit": limit, "offset": offset, "has_more": has_more, "next_offset": next_offset,
         "next_cursor": next_cursor, "revision": raw["revision"],
         "search_mode": search_mode,
         "semantic_reason": semantic_reason,
         "retrieval_strategy": retrieval_strategy,
         "data_status": DATA_STATUS_OK, "data_gaps": []},
        view,
    )


def _structured_cursor_fingerprint(normalized: Dict[str, Any]) -> str:
    """游标只绑定规范化查询和当前认证主体的不可逆归属键。"""
    from gw.core.asset_visibility import asset_owner_key, current_auth_context

    context = current_auth_context.get()
    principal = asset_owner_key(context) if context is not None else "anonymous"
    payload = {"query": normalized, "principal": principal}
    return hashlib.sha256(
        json.dumps(payload, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode("utf-8")
    ).hexdigest()


def _structured_asset_facets(items: List[Dict[str, Any]], raw: Dict[str, Any]) -> Dict[str, Any]:
    kinds = Counter(str(asset.get("kind") or "unknown") for asset in items)
    categories = Counter(_asset_category(asset) for asset in items)
    tag_counts = Counter(tag for asset in items for tag in set(asset.get("tags", [])))
    tags = [
        {**value, "count": tag_counts.get(value["tag_id"], 0)}
        for value in sorted(raw["tags"].values(), key=lambda item: item["tag_id"])
        if tag_counts.get(value["tag_id"], 0)
    ]
    return {
        "kinds": [{"name": name, "count": count} for name, count in sorted(kinds.items())],
        "categories": [{"name": name, "count": count} for name, count in sorted(categories.items())],
        "tags": tags,
        "collections": [],
        "roots": [],
        "revision": raw["revision"],
    }


def _structured_asset_projection(asset: Dict[str, Any], *, include_preview: bool) -> Dict[str, Any]:
    """把旧资产记录投影为 C11 稳定实体字段，不改变落盘记录。"""
    item = dict(asset)
    item.pop("id", None)
    item["entity_type"] = "asset"
    item["tag_id"] = list(asset.get("tags") or [])
    if not item.get("project_id") and asset.get("project_ids"):
        item["project_id"] = asset["project_ids"][0]
    item["status"] = "archived" if bool(asset.get("archived")) else "active"
    if include_preview:
        item["preview"] = {
            "availability": "not_integrated",
            "reason_code": "MEDIA_PROXY_NOT_INTEGRATED",
            "next_action": "use_asset_media_endpoint",
        }
    return item


def _separate_cinematography_filters(filters: Any) -> Tuple[Dict[str, Any], Any]:
    """把新摄制筛选从旧过滤器中分出，其余字段仍交给 C11 校验器。"""
    parsed = filters
    if isinstance(filters, str):
        stripped = filters.strip()
        if not stripped.startswith("{"):
            return {}, filters
        try:
            parsed = json.loads(stripped)
        except (TypeError, ValueError):
            return {}, filters
    if not isinstance(parsed, dict):
        return {}, filters

    fields = set(CinematographyAssetFilters.model_fields)
    selected = {key: value for key, value in parsed.items() if key in fields}
    if not selected:
        return {}, filters
    legacy = {key: value for key, value in parsed.items() if key not in fields}
    try:
        normalized = CinematographyAssetFilters.model_validate(selected)
    except ValidationError as exc:
        paths = sorted(
            {
                ".".join(str(part) for part in error.get("loc", ()))
                for error in exc.errors()
            }
        )
        field_paths = ", ".join(
            f"filters.{path}" if path else "filters" for path in paths
        ) or "filters"
        raise CleanroomException(
            400,
            "UNSUPPORTED_FILTER_VALUE",
            f"摄制或实体母库过滤字段无效：{field_paths}",
        ) from None
    return normalized.model_dump(mode="json", exclude_unset=True), legacy


def _asset_metadata_value(asset: Dict[str, Any], field: str) -> Any:
    metadata = asset.get("metadata")
    if not isinstance(metadata, dict):
        metadata = {}
    for source in (
        metadata.get("cinematography"),
        asset.get("cinematography"),
        metadata,
        asset,
    ):
        if isinstance(source, dict) and source.get(field) is not None:
            return source[field]
    return None


def _matches_metadata_values(
    asset: Dict[str, Any], field: str, expected: set[str]
) -> bool:
    value = _asset_metadata_value(asset, field)
    values = value if isinstance(value, (list, tuple, set)) else (value,)
    return any(
        str(getattr(item, "value", item)) in expected
        for item in values
        if item is not None
    )


def _asset_master_entity_ids(asset: Dict[str, Any]) -> set[str]:
    metadata = asset.get("metadata")
    if not isinstance(metadata, dict):
        metadata = {}
    values = metadata.get("entity_ids", asset.get("entity_ids", []))
    if isinstance(values, str):
        values = [values]
    if not isinstance(values, (list, tuple, set)):
        return set()
    return {
        value.strip()
        for value in values
        if isinstance(value, str) and value.strip() and value.isascii()
    }


def _entity_filter_index() -> Tuple[
    Tuple[
        Dict[str, Tuple[str, str]],
        Dict[str, set[str]],
        Dict[Tuple[str, str], set[str]],
    ],
    int,
]:
    """按本次读取的母库内容缓存实体 ID、类型及项目/类型组合索引。"""
    global _ENTITY_FILTER_INDEX_CACHE_KEY, _ENTITY_FILTER_INDEX_CACHE_VALUE

    from gw.entities import repository as entities_repository

    raw, _, entity_bytes = entities_repository.read_entities_snapshot()
    content_bytes = entity_bytes if entity_bytes is not None else b""
    revision = raw["revision"]
    records = raw["entities"]

    cache_key = (
        str(storage.data_root()),
        hashlib.sha256(content_bytes).hexdigest(),
    )
    with _ENTITY_FILTER_INDEX_CACHE_LOCK:
        if _ENTITY_FILTER_INDEX_CACHE_KEY == cache_key:
            return _ENTITY_FILTER_INDEX_CACHE_VALUE, revision

    by_id: Dict[str, Tuple[str, str]] = {}
    by_type: Dict[str, set[str]] = {}
    by_project_type: Dict[Tuple[str, str], set[str]] = {}
    for key, record in records.items():
        if not isinstance(record, dict) or record.get("archived"):
            continue
        entity_id = record.get("entity_id")
        project_id = record.get("project_id")
        entity_type = record.get("entity_type")
        if (
            not isinstance(entity_id, str)
            or entity_id != str(key)
            or entity_id != entity_id.strip()
            or not entity_id
            or not entity_id.isascii()
            or any(char.isspace() for char in entity_id)
            or not isinstance(project_id, str)
            or project_id != project_id.strip()
            or not project_id
            or not project_id.isascii()
            or any(char.isspace() for char in project_id)
        ):
            continue
        try:
            normalized_type = MasterEntityType(entity_type).value
        except (TypeError, ValueError):
            continue
        by_id[entity_id] = (normalized_type, project_id)
        by_type.setdefault(normalized_type, set()).add(entity_id)
        by_project_type.setdefault(
            (project_id, normalized_type), set()
        ).add(entity_id)

    index = (by_id, by_type, by_project_type)
    with _ENTITY_FILTER_INDEX_CACHE_LOCK:
        if _ENTITY_FILTER_INDEX_CACHE_KEY != cache_key:
            _ENTITY_FILTER_INDEX_CACHE_KEY = cache_key
            _ENTITY_FILTER_INDEX_CACHE_VALUE = index
        return _ENTITY_FILTER_INDEX_CACHE_VALUE, revision


def _apply_cinematography_filters(
    items: List[Dict[str, Any]],
    filters: Dict[str, Any],
    *,
    entity_indexes: Optional[
        Tuple[
            Dict[str, Tuple[str, str]],
            Dict[str, set[str]],
            Dict[Tuple[str, str], set[str]],
        ]
    ] = None,
) -> List[Dict[str, Any]]:
    for field in (
        "shot_size",
        "camera_movement",
        "focal_length",
        "lighting_phase",
        "aspect_ratio",
    ):
        expected = set(filters.get(field) or [])
        if not expected:
            continue
        items = [
            asset
            for asset in items
            if _matches_metadata_values(asset, field, expected)
        ]

    selected_entity_ids = set(filters.get("entity_id") or [])
    selected_entity_types = set(filters.get("entity_type") or [])
    if selected_entity_ids or selected_entity_types:
        if entity_indexes is None:
            entity_indexes, _ = _entity_filter_index()
        by_id, by_type, by_project_type = entity_indexes
        raw_project_scope = filters.get("project_id") or []
        if isinstance(raw_project_scope, str):
            raw_project_scope = [raw_project_scope]
        project_scope = set(raw_project_scope)
        if selected_entity_ids:
            # 精确 ID 过滤直接查映射，避免随母库规模增长而扫描全部实体。
            eligible_ids = set()
            for entity_id in selected_entity_ids:
                record = by_id.get(entity_id)
                if record is None:
                    continue
                entity_type, entity_project_id = record
                if selected_entity_types and entity_type not in selected_entity_types:
                    continue
                if project_scope and entity_project_id not in project_scope:
                    continue
                eligible_ids.add(entity_id)
        elif project_scope:
            eligible_ids = set().union(
                *(
                    by_project_type.get((proj_id, entity_type), set())
                    for proj_id in project_scope
                    for entity_type in selected_entity_types
                )
            )
        else:
            eligible_ids = set().union(
                *(by_type.get(entity_type, set()) for entity_type in selected_entity_types)
            )
        items = [
            asset
            for asset in items
            if _asset_master_entity_ids(asset).intersection(eligible_ids)
        ]
    return items


def _list_structured_assets(
    *,
    limit: int,
    offset: int,
    cursor: Optional[str],
    scope: Any,
    text: Any,
    filters: Any,
    sort: Optional[str],
    include: Any,
    include_removed: bool = False,
) -> Dict[str, Any]:
    cinematography_filters, legacy_filters = _separate_cinematography_filters(filters)
    normalized = normalize_asset_query(
        scope=scope,
        text=text,
        filters=legacy_filters,
        sort=sort,
        limit=limit,
        include=include,
    )
    normalized["filters"].update(cinematography_filters)
    raw = readonly_registry_snapshot()
    filter_values = normalized["filters"]
    has_entity_filter = bool(
        filter_values.get("entity_id") or filter_values.get("entity_type")
    )
    entity_indexes: Optional[
        Tuple[
            Dict[str, Tuple[str, str]],
            Dict[str, set[str]],
            Dict[Tuple[str, str], set[str]],
        ]
    ] = None
    entity_revision: Optional[int] = None
    if has_entity_filter:
        entity_indexes, entity_revision = _entity_filter_index()
    fingerprint = _structured_cursor_fingerprint(normalized)
    cursor_last_id: Optional[str] = None
    if cursor:
        try:
            if len(cursor) > 2048:
                raise ValueError()
            decoded = json.loads(
                base64.b64decode(cursor + "=" * (-len(cursor) % 4), altchars=b"-_", validate=True)
            )
            expected_cursor_keys = {"offset", "revision", "query", "last_id"}
            if has_entity_filter:
                expected_cursor_keys.add("entity_revision")
            if (
                not isinstance(decoded, dict)
                or set(decoded) != expected_cursor_keys
                or type(decoded["offset"]) is not int
                or decoded["offset"] < 0
                or type(decoded["revision"]) is not int
                or (
                    has_entity_filter
                    and (
                        type(decoded["entity_revision"]) is not int
                        or decoded["entity_revision"] < 1
                    )
                )
                or decoded["query"] != fingerprint
                or (offset and offset != decoded["offset"])
                or not isinstance(decoded["last_id"], str)
            ):
                raise ValueError()
        except (ValueError, TypeError, KeyError, UnicodeError):
            raise CleanroomException(400, "INVALID_CURSOR", "分页游标无效或不属于当前查询") from None
        current_collection_rev = _collection_revision(raw)
        if decoded["revision"] != current_collection_rev:
            raise CleanroomException(
                409,
                "VERSION_CONFLICT",
                "资产列表已变化，请从第一页重新读取",
                extra={"expected_version": decoded["revision"], "current_version": current_collection_rev},
                expose_extra_fields={"expected_version", "current_version"},
            )
        if has_entity_filter and decoded["entity_revision"] != entity_revision:
            raise CleanroomException(
                409,
                "VERSION_CONFLICT",
                "实体母库已变化，请从第一页重新读取",
                extra={
                    "expected_version": decoded["entity_revision"],
                    "current_version": entity_revision,
                },
                expose_extra_fields={"expected_version", "current_version"},
            )
        offset = decoded["offset"]
        cursor_last_id = decoded["last_id"]

    from gw.core.asset_visibility import asset_visible

    removed_ids = set() if include_removed else _removed_root_ids()
    hidden_filter = mounted_asset_hidden_filter()
    items = [
        dict(asset)
        for asset in raw["assets"].values()
        if asset_visible(asset) and not _hidden_builtin(asset) and not hidden_filter(asset)
        and (include_removed or not _is_removed_asset(asset, removed_ids))
    ]
    needle = normalized["text"].casefold()
    if needle:
        def _matches_text(asset: Dict[str, Any]) -> bool:
            if needle in str(asset.get("name") or "").casefold():
                return True
            if needle in str(asset.get("asset_id") or "").casefold():
                return True
            for tag_val in asset.get("tags") or []:
                if needle in str(tag_val).casefold():
                    return True
            metadata = asset.get("metadata") or {}
            for seg in metadata.get("video_segments") or []:
                if isinstance(seg, dict):
                    for st in seg.get("tags") or []:
                        if needle in str(st).casefold():
                            return True
                    if needle in str(seg.get("summary") or "").casefold():
                        return True
            return False

        items = [asset for asset in items if _matches_text(asset)]
    if filter_values.get("kind"):
        kinds = set(filter_values["kind"])
        items = [asset for asset in items if _asset_category(asset) in kinds]
    if filter_values.get("project_id"):
        projects = set(filter_values["project_id"])
        items = [
            asset
            for asset in items
            if projects.intersection(set(asset.get("project_ids") or [])
                                     | ({asset["project_id"]} if asset.get("project_id") else set()))
        ]
    if filter_values.get("tag_id"):
        tags = set(filter_values["tag_id"])
        items = [asset for asset in items if tags.intersection(set(asset.get("tags") or []))]
    if filter_values.get("status", {}).get("asset"):
        statuses = set(filter_values["status"]["asset"])
        items = [
            asset
            for asset in items
            if ("archived" if bool(asset.get("archived")) else "active") in statuses
        ]
    if "created_at" in filter_values:
        window = filter_values["created_at"]
        start = parse_utc_datetime(window["from"]) if window.get("from") else None
        end = parse_utc_datetime(window["to"]) if window.get("to") else None
        filtered: List[Dict[str, Any]] = []
        for asset in items:
            try:
                created = parse_utc_datetime(asset.get("created_at"))
            except CleanroomException:
                continue
            if start is not None and created < start:
                continue
            if end is not None and created >= end:
                continue
            filtered.append(asset)
        items = filtered

    items = _apply_cinematography_filters(
        items, filter_values, entity_indexes=entity_indexes
    )

    # 先按稳定 ID，再按主排序键，保证同值时 ID 升序且跨页不重不漏。
    items.sort(key=lambda asset: str(asset.get("asset_id") or ""))
    if normalized["sort"] in {"newest", "oldest"}:
        items.sort(
            key=lambda asset: str(asset.get("created_at") or ""),
            reverse=normalized["sort"] == "newest",
        )
    elif normalized["sort"] == "name":
        items.sort(key=lambda asset: str(asset.get("name") or "").casefold())

    if cursor is not None and (offset == 0 or offset > len(items)
                               or items[offset - 1].get("asset_id") != cursor_last_id):
        raise CleanroomException(400, "INVALID_CURSOR", "分页游标无效或不属于当前查询")

    total = len(items)
    page = items[offset:offset + limit]
    page = annotate_asset_provenance(page, raw=raw)
    has_more = offset + len(page) < total
    next_offset = offset + len(page) if has_more else None
    next_cursor = None
    if has_more:
        cursor_payload = {
            "offset": next_offset,
            "revision": _collection_revision(raw),
            "query": fingerprint,
            "last_id": page[-1]["asset_id"],
        }
        if has_entity_filter:
            cursor_payload["entity_revision"] = entity_revision
        next_cursor = base64.urlsafe_b64encode(
            json.dumps(cursor_payload, separators=(",", ":")).encode("utf-8")
        ).decode("ascii").rstrip("=")

    include_values = set(normalized["include"])
    projected = [
        {
            **_structured_asset_projection(asset, include_preview="preview" in include_values),
            "related_assets": _related_assets_for(raw, asset),
        }
        for asset in page
    ]
    applied_filters: Dict[str, Any] = {"scope": normalized["scope"], "sort": normalized["sort"]}
    if normalized["text"]:
        applied_filters["text"] = normalized["text"]
    applied_filters.update(filter_values)
    gaps = ["media_proxy_not_integrated"] if "preview" in include_values else []
    return {
        "assets": projected,
        "items": projected,
        "total": total,
        "total_known": True,
        "limit": limit,
        "offset": offset,
        "has_more": has_more,
        "next_offset": next_offset,
        "next_cursor": next_cursor,
        "revision": raw["revision"],
        "page": {
            "limit": limit,
            "has_more": has_more,
            "next_cursor": next_cursor,
            "collection_revision": _collection_revision(raw),
        },
        "applied_filters": applied_filters,
        "facets": _structured_asset_facets(items, raw) if "facets" in include_values else None,
        "data_status": "degraded" if gaps else "complete",
        "data_gaps": gaps,
    }


def _record_owner(record: Dict[str, Any]) -> Optional[str]:
    """读取资产可证明的归属键；只有工作流桥接写入的 workflow_owner 算归属。

    与 gw/core/asset_visibility.py 同口径：先取顶层 workflow_owner，缺失时再取
    metadata.workflow_owner；metadata 非字典（含 None）时忽略，不视为有主。
    """
    metadata = record.get("metadata")
    owner = record.get("workflow_owner") or (metadata.get("workflow_owner") if isinstance(metadata, dict) else None)
    return str(owner) if owner else None


def asset_is_unassigned(record: Dict[str, Any]) -> bool:
    """未归属 = 没有 project_id 投影，也没有任何 project_ids 关联。"""
    if record.get("project_id"):
        return False
    project_ids = record.get("project_ids")
    return not (isinstance(project_ids, list) and project_ids)


SOURCE_UNKNOWN_LABEL = "来源未知"


def _annotate_inbox_asset(item: Dict[str, Any]) -> Dict[str, Any]:
    """收件箱视图字段：无主资产标记来源未知，有主资产显式为否。

    asset_version 复用资产自身的 version 计数（保留原 version 字段），
    是移动接口 expected_asset_version 的比对基准。
    """
    unknown = _record_owner(item) is None
    item["source_unknown"] = unknown
    item["origin_label"] = SOURCE_UNKNOWN_LABEL if unknown else None
    item["asset_version"] = int(item.get("version", 1))
    return item


def list_unassigned_assets(owner_key: str, limit: int = 100, offset: int = 0, *,
                           role: str = "") -> Dict[str, Any]:
    """未归属收件箱：返回可证明属于该主体、且未归属任何项目的资产。

    无 workflow_owner 的登记资产只进入本地实例管理员（role == 'admin'）的收件箱，
    标记 source_unknown=true / origin_label='来源未知'；其他账户永远看不到无主资产。
    有主资产只在所有者自己的收件箱出现（source_unknown=false / origin_label=null）。
    每项附带 asset_version（资产自身 version，移动接口 expected_asset_version 的比对基准）；
    顶层 revision 仍为注册表库级版本。
    本接口只读取，绝不自动归属或猜测项目。
    """
    admin_inbox = role == "admin"
    raw = state().read()

    def inbox_member(record: Dict[str, Any]) -> bool:
        owner = _record_owner(record)
        return owner == owner_key if owner is not None else admin_inbox

    removed_ids = _removed_root_ids()
    items = [_annotate_inbox_asset(dict(a)) for a in raw["assets"].values()
             if _visible(a) and not _is_builtin_record(a)
             and not _is_removed_asset(a, removed_ids) and asset_is_unassigned(a) and inbox_member(a)]
    items.sort(key=lambda a: a["asset_id"])
    total = len(items)
    page = items[offset:offset + limit]
    page = annotate_asset_provenance(page, raw=raw)
    relation_index = _relation_target_index(raw)
    page = [
        {**asset, "related_assets": _related_assets_for(raw, asset, relation_index)}
        for asset in page
    ]
    return {"assets": page, "items": page, "total": total, "total_known": True,
            "limit": limit, "offset": offset, "has_more": offset + len(page) < total,
            "revision": raw["revision"], "data_status": DATA_STATUS_OK, "data_gaps": []}


def move_asset_to_project(asset_id: str, project_id: str, expected_asset_version: int,
                          owner_key: str, *, role: str = "") -> Dict[str, Any]:
    """未归属资产移入项目：资产所有者可执行；无主资产仅本地实例管理员（role == 'admin'）
    可执行，且在同一次 CAS 写入内把 metadata.workflow_owner 回填为管理员归属键。
    CAS 按资产自身版本（item 的 version，即收件箱 asset_version）比对，而非库级 revision：
    其他资产变动推高库 revision 不影响本资产的移动；比对先于任何变更，
    冲突 409 即整笔不落盘、不回填；成功后资产 version 与库 revision 各自 +1；
    已归属资产拒绝改归属；非管理员对无主资产与不存在同形 404。
    """
    if type(expected_asset_version) is not int or expected_asset_version < 1:
        raise CleanroomException(400, "INVALID_REQUEST", "必须提供正整数expected_asset_version")
    clean_project = str(project_id or "").strip()
    if not clean_project:
        raise CleanroomException(400, "INVALID_REQUEST", "缺少 project_id")
    admin_may_claim = role == "admin"

    def mutate(raw: Dict[str, Any]) -> Any:
        item = _require(raw, asset_id)
        owner = _record_owner(item)
        if owner != owner_key and not (owner is None and admin_may_claim):
            raise CleanroomException(404, "ASSET_NOT_FOUND", "素材 %s 不存在" % asset_id)
        if not asset_is_unassigned(item):
            raise CleanroomException(409, "ASSET_ALREADY_ASSIGNED",
                                     "素材已归属项目，未归属收件箱接口不能更改归属")
        # 按资产 CAS：先于任何变更比对，owner 回填与项目归属才能在同一版本快照内原子生效。
        current_asset_version = int(item.get("version", 1))
        if current_asset_version != expected_asset_version:
            raise CleanroomException(
                409, "VERSION_CONFLICT", "资产版本冲突，请重新读取后重试",
                extra={"expected_version": expected_asset_version,
                       "current_version": current_asset_version, "asset_id": asset_id},
                expose_extra_fields={"expected_version", "current_version", "asset_id"},
            )
        if owner is None:
            # 无主资产：回填与项目归属在同一次 CAS 写入内原子生效。
            # metadata 可能缺失、为 None 或非 dict（旧数据形态），先归一成 dict 再回填。
            if not isinstance(item.get("metadata"), dict):
                item["metadata"] = {}
            item["metadata"]["workflow_owner"] = owner_key
        item["project_id"] = clean_project
        item.setdefault("project_ids", [])
        if clean_project not in item["project_ids"]:
            item["project_ids"].append(clean_project)
        item["version"] = int(item.get("version", 1)) + 1
        item["updated_at"] = storage.now_iso()
        revision = _bump(raw)
        return {"asset": _annotate_inbox_asset(dict(item)), "asset_id": asset_id,
                "project_id": clean_project,
                "moved": True, "revision": revision,
                "data_status": DATA_STATUS_OK, "data_gaps": []}
    return state().mutate(mutate)


def project_asset_counts() -> Dict[str, int]:
    """统计各可见项目关联的资产总数。"""
    raw = state().read()
    from gw.core.asset_visibility import asset_visible
    removed_ids = _removed_root_ids()
    hidden_filter = mounted_asset_hidden_filter()
    counts: Counter[str] = Counter()
    for a in raw["assets"].values():
        if (
            not asset_visible(a)
            or _hidden_builtin(a)
            or hidden_filter(a)
            or _is_removed_asset(a, removed_ids)
            or bool(a.get("archived"))
            or bool(a.get("deleted_at"))
        ):
            continue
        pids = set(a.get("project_ids") or [])
        if a.get("project_id"):
            pids.add(a.get("project_id"))
        for pid in pids:
            if pid:
                counts[pid] += 1
    return dict(counts)


def facets() -> Dict[str, Any]:
    raw = state().read()
    from gw.core.asset_visibility import asset_visible
    removed_ids = _removed_root_ids()
    hidden_filter = mounted_asset_hidden_filter()
    assets = [
        a for a in raw["assets"].values()
        if asset_visible(a) and not _hidden_builtin(a)
        and not hidden_filter(a) and not _is_removed_asset(a, removed_ids)
    ]
    kinds = Counter(_asset_category(asset) for asset in assets)
    categories = Counter(_asset_category(asset) for asset in assets)
    tag_counts = Counter(tag for asset in assets for tag in set(asset.get("tags", [])))
    tags = [{**value, "count": tag_counts.get(value["tag_id"], 0)}
            for value in sorted(raw["tags"].values(), key=lambda item: item["tag_id"])]
    from gw.asset_registry import index_jobs
    return {"kinds": [{"name": name, "count": count} for name, count in sorted(kinds.items())],
            "categories": [{"name": name, "count": count} for name, count in sorted(categories.items())],
            "tags": tags, "collections": [], "roots": index_jobs.root_facets(), "revision": raw["revision"],
            "data_status": DATA_STATUS_OK, "data_gaps": []}


def preview_asset_ids() -> List[str]:
    """全库可预热素材 id：与 ``facets()`` 同一口径（可见 + 未移除 + 未归档）。

    QIN-525：预热范围覆盖全部素材类型，**不按顶层 ``kind`` 过滤**——索引素材的
    ``kind`` 是 ``indexed``，按 ``image`` / ``video`` 白名单过滤会让整个任务空跑
    （QIN-519 的实测缺陷：界面显示「新增 0 · 跳过 0 · 失败 0 · 耗时 0 秒」）。
    类型判定统一交给渲染层按扩展名分派：位图与视频走真实预览，音频画包络，
    字体渲染样张，文档 / Office / 3D / 未知后缀绘制类型占位图。
    """
    raw = state().read()
    from gw.core.asset_visibility import asset_visible

    removed_ids = _removed_root_ids()
    asset_ids: List[str] = []
    for asset_id, record in sorted(raw["assets"].items()):
        if record.get("archived"):
            continue
        if not asset_visible(record) or _hidden_builtin(record) \
                or _is_removed_asset(record, removed_ids):
            continue
        asset_ids.append(str(asset_id))
    return asset_ids


def _root_identity_groups(facets: Iterable[Dict[str, Any]]) -> Dict[str, Dict[str, Any]]:
    """QIN-596：从 root_facets 结果构建 身份 → {primary, members} 映射。

    合并 facet 携带 aliases；主 ID 与任一 alias 身份请求都展开为同一组，
    使旧身份（root_xxx）与主 ID（登记来源 local_extra_*）请求同结果。
    """
    groups: Dict[str, Dict[str, Any]] = {}
    for facet in facets:
        facet_id = str(facet.get("id") or "")
        if not facet_id:
            continue
        members = {facet_id}
        for alias in facet.get("aliases") or []:
            alias_id = str(alias or "")
            if alias_id:
                members.add(alias_id)
        entry = {"primary": facet_id, "members": members}
        for member in members:
            groups[member] = entry
    return groups


def _folders_excluded_directory_names() -> frozenset[str]:
    """返回目录树展示须排除的系统内部目录名集合（含当前 cache_folder）。"""
    excluded = {"god-recycler", "god-cache", ".gods-workbench"}
    data_root = _index_scan_runtime_data_root()
    if data_root is not None:
        thumbnail_state = _index_scan_read_state(data_root, "media_settings", {})
        thumbnail_settings = dict(thumbnail_state.get("thumbnails") or {})
        cache_folder = str(thumbnail_settings.get("cache_folder") or "").strip()
        if cache_folder and re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]{0,63}", cache_folder):
            excluded.add(cache_folder.casefold())
    return frozenset(excluded)


def _folder_path_is_system_excluded(folder_path: str, excluded_names: frozenset[str]) -> bool:
    """按路径段大小写不敏感精确匹配系统目录，不误伤普通子串目录。"""
    segments = [seg for seg in str(folder_path or "").replace("\\", "/").split("/") if seg]
    return any(seg.casefold() in excluded_names for seg in segments)


def folders(root_id: Optional[str]) -> Dict[str, Any]:
    raw = readonly_registry_snapshot()
    # QIN-596：请求身份展开为身份组并把返回身份归一到主 ID；未知身份保持
    # 现状（无 404，返回空），静态目录与索引目录混布旧 alias 时树不重复不断链。
    group_entry = None
    if root_id:
        from gw.asset_registry import index_jobs

        group_entry = _root_identity_groups(index_jobs.root_facets()).get(str(root_id))
    members = group_entry["members"] if group_entry else {str(root_id)} if root_id else set()
    primary = group_entry["primary"] if group_entry else (str(root_id) if root_id else "")
    excluded_names = _folders_excluded_directory_names()
    items = [
        dict(f)
        for f in sorted(raw["folders"].values(), key=lambda x: x["folder_id"])
        if not _folder_path_is_system_excluded(str(f.get("path") or f.get("name") or ""), excluded_names)
    ]
    if root_id:
        items = [f for f in items if f.get("parent_id") in members]
        for f in items:
            f["parent_id"] = primary
    indexed: dict[tuple[str, str], dict[str, Any]] = {}
    removed_ids = _removed_root_ids()
    for asset in raw["assets"].values():
        if not _visible(asset) or _is_removed_asset(asset, removed_ids):
            continue
        source_id = str(asset.get("storage_root_id") or asset.get("root_id") or "")
        if not source_id or (root_id and source_id not in members):
            continue
        relative = str(asset.get("relative_path") or asset.get("canonical_relpath") or "").replace("\\", "/").strip("/")
        folder = relative.rpartition("/")[0]
        if folder and not _folder_path_is_system_excluded(folder, excluded_names):
            key_source = primary if root_id else source_id
            summary = indexed.setdefault((key_source, folder), {"count": 0, "categories": {}})
            summary["count"] += 1
            category = _asset_category(asset)
            summary["categories"][category] = summary["categories"].get(category, 0) + 1
    # QIN-542 AC3：自底向上把每层直接文件数累加到全部祖先目录，得到含子目录的递归 totals
    totals: dict[tuple[str, str], int] = {}
    for (source, path), summary in indexed.items():
        direct = int(summary["count"])
        segments = path.split("/")
        for depth in range(1, len(segments) + 1):
            key = (source, "/".join(segments[:depth]))
            totals[key] = totals.get(key, 0) + direct
    indexed_folders = []
    for (source, path), summary in sorted(indexed.items()):
        # QIN-542 AC3：count 保持「仅本层直接文件」口径；total_count 为含子目录的递归总数
        indexed_folders.append({
            "root_id": source,
            "path": path,
            "count": summary["count"],
            "total_count": totals.get((source, path), int(summary["count"])),
            "categories": summary["categories"],
        })
    folder_totals = [
        {"root_id": source, "path": path, "total_count": total}
        for (source, path), total in sorted(totals.items())
    ]
    self_hidden_paths: list[str] = []
    root_assets_hidden = False
    if root_id:
        from gw.asset_registry import index_jobs
        from gw.settings.service import default_storage_settings_service

        hidden_root_keys = list(
            getattr(default_storage_settings_service.get_snapshot(), "hidden_asset_root_keys", []) or []
        )
        if hidden_root_keys:
            try:
                aliases, _ = index_jobs._cached_root_snapshot()
            except CleanroomException:
                aliases = {}
            hidden_rel_set: set[str] = set()
            for sid in members:
                alias = aliases.get(sid) if isinstance(aliases, dict) else None
                physical_root = alias.get("root") if isinstance(alias, dict) else None
                if physical_root is None:
                    continue
                prefix = str(alias.get("prefix") or "")
                physical = physical_root.joinpath(*Path(prefix).parts) if prefix else physical_root
                try:
                    root_key = storage.directory_path_key(str(physical))
                except CleanroomException:
                    continue
                self_h, inherited_h = index_jobs.path_key_is_self_or_inherited_hidden(root_key, hidden_root_keys)
                if self_h or inherited_h:
                    root_assets_hidden = True
                sep = "\\" if "\\" in root_key else "/"
                root_prefix = root_key.rstrip("\\/") + sep
                for raw_hkey in hidden_root_keys:
                    hkey = str(raw_hkey or "").rstrip("\\/")
                    if hkey.startswith(root_prefix):
                        rel = hkey[len(root_prefix):].replace("\\", "/").strip("/")
                        if rel:
                            hidden_rel_set.add(rel)
            self_hidden_paths = sorted(hidden_rel_set)
    return {"folders": items, "indexed_folders": indexed_folders, "folder_totals": folder_totals,
            "self_hidden_paths": self_hidden_paths, "root_assets_hidden": root_assets_hidden,
            "root_id": root_id, "revision": raw["revision"],
            "data_status": DATA_STATUS_OK, "data_gaps": []}


def create_folder(name: str, parent_id: Optional[str], expected_version: Optional[int]) -> Dict[str, Any]:
    def mutate(raw: Dict[str, Any]) -> Any:
        _cas(raw, expected_version)
        clean = (name or "").strip()
        if not clean:
            raise CleanroomException(400, "INVALID_REQUEST", "文件夹名称不能为空")
        folder_id = _seq(raw, "fld_", raw["folders"].keys())
        record = {"folder_id": folder_id, "name": clean, "parent_id": parent_id,
                  "created_at": storage.now_iso()}
        raw["folders"][folder_id] = record
        revision = _bump(raw)
        return {"folder": record, "revision": revision, "data_status": DATA_STATUS_OK}
    return state().mutate(mutate)

# ---------------------------------------------------------------------------
# 关系与标签
# ---------------------------------------------------------------------------

def create_relation(from_asset_id: str, to_asset_id: str, kind: str, expected_version: Optional[int]) -> Dict[str, Any]:
    def mutate(raw: Dict[str, Any]) -> Any:
        _require(raw, from_asset_id)
        _require(raw, to_asset_id)
        _cas(raw, expected_version)
        relation_id = _seq(raw, "rel_", [r["relation_id"] for r in raw["relations"]])
        relation = {"relation_id": relation_id, "from_asset_id": from_asset_id,
                    "to_asset_id": to_asset_id, "kind": kind or "related",
                    "created_at": storage.now_iso()}
        raw["relations"].append(relation)
        raw["assets"][from_asset_id].setdefault("relations", []).append(relation_id)
        revision = _bump(raw)
        return {"relation": relation, "revision": revision, "data_status": DATA_STATUS_OK}
    return state().mutate(mutate)


def delete_relation(asset_id: str, related_asset_id: str) -> Dict[str, Any]:
    def mutate(raw: Dict[str, Any]) -> Any:
        _require(raw, asset_id)
        _require(raw, related_asset_id)
        before = len(raw["relations"])
        raw["relations"] = [r for r in raw["relations"]
                            if not (r["from_asset_id"] == asset_id and r["to_asset_id"] == related_asset_id)]
        removed = before - len(raw["relations"])
        if removed == 0:
            raise CleanroomException(404, "RELATION_NOT_FOUND", "关系不存在")
        item = raw["assets"].get(asset_id)
        if item is not None:
            remaining = {r["relation_id"] for r in raw["relations"]}
            item["relations"] = [rid for rid in item.get("relations", []) if rid in remaining]
        revision = _bump(raw)
        return {"removed": removed, "revision": revision, "data_status": DATA_STATUS_OK}
    return state().mutate(mutate)


def add_tags(asset_ids: List[str], names: List[str], expected_version: Optional[int]) -> Dict[str, Any]:
    def mutate(raw: Dict[str, Any]) -> Any:
        for asset_id in asset_ids:
            if asset_id in raw['assets']:
                _require(raw, asset_id)
        _cas(raw, expected_version)
        added = []
        for name in names:
            clean = str(name).strip()
            if not clean:
                continue
            tag_id = None
            for existing_id, tag in raw["tags"].items():
                if tag["name"].casefold() == clean.casefold():
                    tag_id = existing_id
                    break
            if tag_id is None:
                tag_id = _seq(raw, "tag_", raw["tags"].keys())
                raw["tags"][tag_id] = {"tag_id": tag_id, "name": clean, "created_at": storage.now_iso()}
            for asset_id in asset_ids:
                item = raw["assets"].get(asset_id)
                if item is not None and tag_id not in item.setdefault("tags", []):
                    item["tags"].append(tag_id)
            added.append({"tag_id": tag_id, "name": clean})
        revision = _bump(raw)
        return {"tags": added, "revision": revision, "data_status": DATA_STATUS_OK}
    return state().mutate(mutate)


def delete_tag(asset_id: str, tag_id: str) -> Dict[str, Any]:
    def mutate(raw: Dict[str, Any]) -> Any:
        item = _require(raw, asset_id)
        tags = item.setdefault("tags", [])
        if tag_id not in tags:
            raise CleanroomException(404, "TAG_NOT_FOUND", "资产未绑定该标签")
        tags.remove(tag_id)
        revision = _bump(raw)
        return {"asset_id": asset_id, "tag_id": tag_id, "removed": True,
                "revision": revision, "data_status": DATA_STATUS_OK}
    return state().mutate(mutate)


def resolve_reference(reference: str) -> Dict[str, Any]:
    """真实解析已存在的 asset_id 引用；未登记即 404。"""
    item = state().read()["assets"].get(reference)
    if item is None:
        raise CleanroomException(404, "ASSET_NOT_FOUND", "引用 %s 未登记" % reference)
    return {"reference": reference, "resolved": True, "asset": dict(item), "data_status": DATA_STATUS_OK}


# ---------------------------------------------------------------------------
# 图片版本
# ---------------------------------------------------------------------------

def create_image_version(asset_id: str, source_path: str, expected_version: Optional[int],
                         edit: Optional[Dict[str, Any]] = None,
                         canvas_id: Optional[str] = None,
                         root_id: Optional[str] = None) -> Dict[str, Any]:
    """创建图片版本；edit 为前端序列化的非破坏性编辑参数（原样落盘，不做推测）。"""
    def mutate(raw: Dict[str, Any]) -> Any:
        _require(raw, asset_id)
        _cas(raw, expected_version)
        display = None
        size = None
        location_root_id = None
        canonical_relpath = None
        if source_path:
            path = storage.resolve_within_roots(source_path, root_id=root_id)
            if not path.is_file():
                raise CleanroomException(404, "FILE_NOT_FOUND", "源图片不存在")
            display = storage.relative_display(path)
            size = path.stat().st_size
            location_root_id, canonical_relpath = storage.location_identity(path)
            if root_id and location_root_id != root_id:
                raise CleanroomException(409, "ROOT_ID_MISMATCH", "素材路径与来源根身份不匹配")
        version_id = _seq(raw, "imgv_", raw["image_versions"].get(asset_id, {}).keys())
        existing = len(raw["image_versions"].setdefault(asset_id, {}))
        record = {"id": version_id, "version_id": version_id, "asset_id": asset_id,
                  "version_number": existing + 1, "is_hidden": False, "hidden": False,
                  "edit": dict(edit) if isinstance(edit, dict) else None,
                  "canvas_id": canvas_id or None, "display_path": display,
                  "root_id": location_root_id, "canonical_relpath": canonical_relpath,
                  "size_bytes": size, "created_at": storage.now_iso(), "label": None}
        raw["image_versions"].setdefault(asset_id, {})[version_id] = record
        revision = _bump(raw)
        return {"version": dict(record), "revision": revision, "data_status": DATA_STATUS_OK}
    return state().mutate(mutate)


def update_image_version(asset_id: str, version_id: str, label: Optional[str] = None,
                         expected_version: Optional[int] = None,
                         hidden: Optional[bool] = None) -> Dict[str, Any]:
    def mutate(raw: Dict[str, Any]) -> Any:
        _require(raw, asset_id)
        _cas(raw, expected_version)
        record = raw["image_versions"].get(asset_id, {}).get(version_id)
        if record is None:
            raise CleanroomException(404, "VERSION_NOT_FOUND", "图片版本不存在")
        if label is not None:
            record["label"] = str(label).strip() or None
        if hidden is not None:
            record["hidden"] = bool(hidden)
            record["is_hidden"] = bool(hidden)
        record["updated_at"] = storage.now_iso()
        revision = _bump(raw)
        return {"version": dict(record), "revision": revision, "data_status": DATA_STATUS_OK}
    return state().mutate(mutate)


def delete_image_version(asset_id: str, version_id: str) -> Dict[str, Any]:
    def mutate(raw: Dict[str, Any]) -> Any:
        _require(raw, asset_id)
        versions = raw["image_versions"].get(asset_id, {})
        if version_id not in versions:
            raise CleanroomException(404, "VERSION_NOT_FOUND", "图片版本不存在")
        del versions[version_id]
        revision = _bump(raw)
        return {"version_id": version_id, "deleted": True, "revision": revision, "data_status": DATA_STATUS_OK}
    return state().mutate(mutate)


def list_image_versions(asset_id: str) -> Dict[str, Any]:
    raw = state().read()
    _require(raw, asset_id)
    items = [dict(v) for v in sorted(raw["image_versions"].get(asset_id, {}).values(),
                                      key=lambda x: x["version_id"])]
    return {"versions": items, "asset_id": asset_id, "revision": raw["revision"],
            "data_status": DATA_STATUS_OK, "data_gaps": []}


def get_image_version_media(asset_id: str, version_id: str) -> Dict[str, Any]:
    raw = state().read()
    _require(raw, asset_id)
    record = raw["image_versions"].get(asset_id, {}).get(version_id)
    if record is None:
        raise CleanroomException(404, "VERSION_NOT_FOUND", "图片版本不存在")
    if not record.get("display_path") and not record.get("edit"):
        _unavailable("/api/asset-registry/assets/{asset_id}/image-versions/{version_id}/media",
                     "MEDIA_NOT_AVAILABLE", "该版本没有可读取的媒体文件")
    return {"version": dict(record), "data_status": DATA_STATUS_OK}


def get_asset_media(asset_id: str) -> Dict[str, Any]:
    """读取资产媒体描述；无可用媒体时显式 503，不伪造 URL。"""
    raw = state().read()
    _require(raw, asset_id)
    readable = [dict(v) for v in raw["image_versions"].get(asset_id, {}).values() if v.get("display_path")]
    if not readable:
        _unavailable("/api/asset-registry/assets/{asset_id}/media",
                     "MEDIA_NOT_AVAILABLE", "该素材没有可读取的媒体文件")
    return {"asset_id": asset_id, "versions": readable, "data_status": DATA_STATUS_OK}


def derived_files(asset_id: str, *, cache_root: str | None = None) -> Dict[str, Path]:
    """返回已登记派生物的稳定名称到产物路径映射。

    分镜产物位于媒体缓存根内，缓存根由调用方注入；未注入时只列旧版固定根，
    本模块不反向依赖 gw.media（避免领域循环导入）。
    """
    result: Dict[str, Path] = {}
    raw = state().read()
    item = raw["assets"].get(asset_id)
    metadata = item.get("metadata") if item else None
    if isinstance(metadata, dict):
        for name, record in metadata.get("derived_assets", {}).items():
            try:
                root_id = record.get("root_id") or (item or {}).get("root_id")
                path = storage.resolve_within_roots(
                    str(record.get("path") or ""),
                    root_id=str(root_id) if root_id else None,
                )
            except CleanroomException:
                continue
            if path.is_file():
                result[str(name)] = path
    storyboard_dirs = [media_probe.legacy_storyboard_directory(asset_id)]
    if cache_root:
        storyboard_dirs.insert(
            0, media_probe.storyboard_directory(asset_id, cache_root=cache_root)
        )
    for storyboard_dir in storyboard_dirs:
        try:
            if not storyboard_dir.exists():
                continue
            for path in sorted(storyboard_dir.iterdir()):
                if path.is_file() and media_probe.is_storyboard_cache_name(path.name):
                    result[path.name] = path
        except (CleanroomException, OSError):
            continue
    return result


def register_derived_asset(asset_id: str, name: str, raw_path: str) -> Dict[str, Any]:
    """登记已存在的产物文件；文件必须在允许根内且真实存在。"""
    clean_name = "".join(ch for ch in (name or "") if ch.isalnum() or ch in "-_. ").strip()
    if not clean_name or not raw_path:
        raise CleanroomException(400, "INVALID_REQUEST", "缺少派生物名称或路径")
    item_snapshot = _require(state().read(), asset_id)
    previous_root_id = str(item_snapshot.get("root_id") or "")
    path = storage.resolve_within_roots(raw_path, root_id=previous_root_id or None)
    if not path.is_file():
        raise CleanroomException(404, "FILE_NOT_FOUND", "派生物文件不存在")
    root_id, canonical_relpath = storage.location_identity(path)

    def mutate(raw: Dict[str, Any]) -> Any:
        item = _require(raw, asset_id)
        records = item.setdefault("metadata", {}).setdefault("derived_assets", {})
        records[clean_name] = {
            "path": storage.relative_display(path),
            "root_id": root_id,
            "canonical_relpath": canonical_relpath,
            "registered_at": storage.now_iso(),
        }
        revision = _bump(raw)
        return {"asset_id": asset_id, "name": clean_name, "registered": True,
                "revision": revision, "data_status": DATA_STATUS_OK}
    return state().mutate(mutate)


LUT_RENDER_VERSION = "v001"
#: 只有图片与视频能套 LUT；其余类型明确拒绝，不猜测。
_LUT_RENDER_FORMATS = {"image": ".png", "video": ".mp4"}


def _lut_render_display_name(source_name: str, lut_name: str, extension: str) -> str:
    """展示名 ``<源素材主名>_<LUT 主名>_v001.<ext>``，符合 GNS 主体描述_版本号模板。"""
    def stem(value: str) -> str:
        name = str(value or "").strip()
        base = name.rsplit(".", 1)[0] if "." in name else name
        cleaned = "".join(ch for ch in base if ch.isalnum() or ch in "-_ ").strip()
        return cleaned[:80] or "asset"

    return f"{stem(source_name)}_{stem(lut_name)}_{LUT_RENDER_VERSION}{extension}"


def _project_scope(record: Dict[str, Any]) -> set:
    """记录上声明的项目范围（``project_id`` 与 ``project_ids`` 并集）。"""
    ids = {str(pid) for pid in (record.get("project_ids") or []) if pid}
    if record.get("project_id"):
        ids.add(str(record["project_id"]))
    return ids


def _inherited_scope(source: Dict[str, Any], lut_asset: Dict[str, Any]) -> Dict[str, Any]:
    """派生资产的可视范围：取两个输入的交集，绝不扩大其中任一方。

    ``asset_visible`` 的判定顺序是「有归属只看归属，否则看项目成员，都没有就是
    公共资源」。因此只把源素材的归属抄给派生件还不够：公共素材 + 私有 LUT 的
    产物会退化成公共资源，任何已认证主体都能读它的详情、媒体与列表项，
    ``derived_from`` 还会把私有 LUT 的 asset_id 一并带出去。
    """
    owners = {
        owner for owner in (_record_owner(source), _record_owner(lut_asset)) if owner
    }
    if len(owners) > 1:
        # 请求方能同时读到两个输入，正常路径下两者归属必然相同；不同说明入参在
        # 事务内被并发改写，此时没有「不扩大范围」的归属可继承，失败关闭。
        raise CleanroomException(
            403, "LUT_SCOPE_MISMATCH", "原素材与 LUT 的归属不一致，无法生成派生版本"
        )

    scope: Dict[str, Any] = {}
    if owners:
        scope["workflow_owner"] = next(iter(owners))

    local = _project_scope(source)
    foreign = _project_scope(lut_asset)
    if local and foreign:
        common = local & foreign
        if not common:
            # 两个项目范围不相交：交集为空意味着「谁都不可见」，但空列表在
            # ``asset_visible`` 里的语义恰好相反（公共资源），所以只能拒绝。
            raise CleanroomException(
                403, "LUT_SCOPE_MISMATCH", "原素材与 LUT 的项目范围不相交，无法生成派生版本"
            )
    else:
        # 一侧没有项目范围（对所有人开放），交集就是另一侧。
        common = local | foreign
    if common:
        scope["project_ids"] = sorted(common)
        if str(source.get("project_id") or "") in common:
            scope["project_id"] = source["project_id"]
    return scope


def _normalized_display(value: Any) -> str:
    return str(value or "").replace("\\", "/").strip()


def _discard_rendered_file(path: Path) -> Optional[str]:
    """删除单个半成品产物；失败返回错误描述而不抛出。

    补偿阶段 ``unlink`` 失败（只读、被占用、权限）不能覆盖调用方原本的错误码，
    所以这里把错误转成返回值，交给调用方汇总成可观测记录。
    """
    try:
        path.unlink(missing_ok=True)
    except OSError as exc:
        _LOGGER.error("LUT 派生产物清理失败: %s (%s: %s)", path, type(exc).__name__, exc)
        return f"{type(exc).__name__}: {exc}"
    try:
        path.parent.rmdir()  # 只有目录空时才成功，不会误删同源的其他产物
    except OSError:
        pass
    return None


def _delete_search_documents_with_retry(asset_ids: List[str], attempts: int = 2) -> Optional[str]:
    """撤销检索文档；允许有限重试，仍失败时返回错误描述。

    只在 ``compensate_lut_render_outputs`` 内使用：那里的 ID 归属已经在同一把锁内
    按注册表判定过，重试的对象确定是「没有记录引用的孤儿文档」。**不要**把本函数
    当独立的重放入口——锁外拿一批裸 ID 再删，遇到被复用（同 ID 已被别的写入提交）
    的情况会把复用方的文档删掉。事后恢复请走 ``compensate_lut_render_outputs``。
    """
    last: Optional[str] = None
    for _ in range(max(1, attempts)):
        try:
            delete_asset_search_documents(asset_ids, strict=True)
            return None
        except Exception as exc:  # noqa: BLE001 - 任何故障都要留痕，不能静默
            last = f"{type(exc).__name__}: {exc}"
    return last


def _lut_render_recovery_payload(
    written: List[Tuple[str, str, Path]], created_ids: List[str]
) -> Dict[str, Any]:
    """把失败派生的完整补偿清单序列化成可重建的恢复参数。

    ``written`` 的每一项都是真实的 ``(asset_id, relative, absolute_path)`` 三元组：
    没有 relative 与绝对路径，就无法判断「盘上这个文件是不是本笔的孤儿」，也就不能
    安全地清媒体。只给 asset_id 的恢复参数**只能补检索文档**，媒体文件仍会留在盘上。
    """
    return {
        "written": [
            [str(asset_id), str(relative), str(path)]
            for asset_id, relative, path in written
        ],
        "created_ids": [str(aid) for aid in created_ids],
    }


def _lut_render_recovery_call(payload: Dict[str, Any]) -> str:
    """按真实清单生成可直接复制执行的重放调用（媒体三元组必须是真值）。"""
    outputs = ", ".join(
        f"({aid!r}, {relative!r}, Path({path!r}))"
        for aid, relative, path in payload["written"]
    )
    return (
        "compensate_lut_render_outputs("
        f"written=[{outputs}], created_ids={payload['created_ids']!r})"
    )


def _note_compensation_failure(
    exc: BaseException,
    failures: List[Dict[str, Any]],
    *,
    written: List[Tuple[str, str, Path]],
    created_ids: List[str],
) -> None:
    """把补偿失败挂到原异常上：原错误码保留，另附**可重建**的恢复清单与调用。

    note 里必须有 ``LUT_RENDER_RECOVERY`` 那一行 JSON：运维（或重放脚本）据此重建
    written 三元组与 created_ids，解除故障后原样重放即可补完，不必猜 asset_id。
    """
    payload = _lut_render_recovery_payload(written, created_ids)
    summary = "; ".join(f"{item['stage']}={item.get('error')}" for item in failures)
    note = "\n".join(
        [
            f"LUT 派生补偿未完成（原错误已保留）: {summary}",
            "LUT_RENDER_RECOVERY " + json.dumps(payload, ensure_ascii=False),
            "重放（必须用完整 written 三元组清媒体；created_ids 只补检索文档）: "
            + _lut_render_recovery_call(payload),
            "只传 compensate_lut_render_outputs([], [asset_id]) 不会清媒体文件："
            "没有真实路径无法判定文件归属；也不要按裸 ID 直删检索文档。",
        ]
    )
    add_note = getattr(exc, "add_note", None)
    if callable(add_note):
        add_note(note)


def _record_owns_output(record: Dict[str, Any], relative: str, path: Path) -> bool:
    """已提交记录是否正引用这一个产物文件（用于区分「已提交」与「同 ID 孤儿」）。"""
    display = str(record.get("display_path") or "")
    if not display:
        return False
    if _normalized_display(display) == _normalized_display(relative):
        return True
    # 展示串可能因运行根不同而形态不同（例如只剩文件名）；能解析回同一文件也算。
    try:
        resolved = _resolve_display(
            display, root_id=str(record.get("root_id") or "") or None
        )
        return resolved.resolve() == path.resolve()
    except (CleanroomException, OSError, RuntimeError):
        return False


def compensate_lut_render_outputs(
    written: Optional[List[Tuple[str, str, Path]]] = None,
    created_ids: Optional[List[str]] = None,
) -> List[Dict[str, Any]]:
    """LUT 派生补偿的**唯一入口**：事务失败回滚与事后重放都走这里。

    事后恢复**不要**改成 ``delete_asset_search_documents(asset_ids)`` 直接按键删：
    ``asset_id`` 会被别的写入复用（并发同 revision、或序列回绕），裸删会把复用方
    的检索文档删掉，而它的注册表记录与媒体文件都还在，形成跨存储不一致。本函数在
    注册表命名空间锁内先读当前状态，只有确认「没有记录引用这个 ID / 这个文件」才
    动手，因此重放对复用方无害，可以反复调用（幂等）。

    用法：

    * 事务失败：``compensate_lut_render_outputs(written, created_ids)``；
    * 事后恢复：把日志 / 异常 note 里 ``LUT_RENDER_RECOVERY`` 的**完整 written 三元组**
      与 ``created_ids`` 原样传回，例如
      ``compensate_lut_render_outputs([(aid, relative, Path(path))], [aid])``。

    只传 ``compensate_lut_render_outputs([], [asset_id])`` **不会清媒体文件**：没有真实
    相对/绝对路径，就无法判定盘上哪个文件属于这一笔，也不能排除它已被另一笔复用；
    这个形状只补检索文档。同理不要按裸 ID 直删检索文档。

    归属判定分两套，不能混用：

    * **文件按路径判**：注册表里有同 ID 记录、但该记录指向另一个文件时，本笔
      写下的这个文件仍是孤儿，必须删；记录正指向这个文件才是「已提交」，不能删。
    * **检索文档按 ID 判**：文档以 asset_id 为键，同 ID 已被提交时文档属于那一笔，
      即使本笔文件是孤儿也不能删文档。

    ``created_ids`` 在「记录登记之前就失败」时为空（例如可见范围推导抛
    ``LUT_SCOPE_MISMATCH``、或登记前被打断），所以不能拿它当「已提交集合」的
    唯一来源，必须直接查注册表当前记录。
    """
    failures: List[Dict[str, Any]] = []
    outputs = list(written or [])
    ids = list(created_ids or [])
    with storage.namespace_lock(state().namespace):
        raw = state().read()
        assets = raw.get("assets") or {}
        for asset_id, relative, path in outputs:
            record = assets.get(asset_id)
            if record is not None and _record_owns_output(record, relative, path):
                continue
            error = _discard_rendered_file(path)
            if error:
                failures.append(
                    {
                        "stage": "media",
                        "asset_id": asset_id,
                        "relative": relative,
                        "path": str(path),
                        "error": error,
                    }
                )
        # 检索索引是另一个存储：JSON 写失败时它可能已经落库，必须一并撤销，
        # 否则冷读仍能查到一条没有对应资产的孤儿文档。
        orphan_ids = [aid for aid in ids if not assets.get(aid)]
        if orphan_ids:
            error = _delete_search_documents_with_retry(orphan_ids)
            if error:
                failures.append(
                    {"stage": "search_index", "asset_ids": list(orphan_ids), "error": error}
                )
    if failures:
        # 可观测：稳定标记 + 失败明细 + **可重建的完整恢复清单**。运维解除故障后
        # 按 LUT_RENDER_RECOVERY 那行 JSON 原样重放即可补完；只给 asset_id 清不掉
        # 媒体文件（没有真实三元组就无法判归属），也不能按裸 ID 直删检索文档。
        payload = _lut_render_recovery_payload(outputs, ids)
        _LOGGER.error(
            "LUT_RENDER_COMPENSATION_INCOMPLETE failures=%s\nLUT_RENDER_RECOVERY %s\n"
            "重放=%s（必须带完整 written 三元组，幂等且会跳过已被复用的 ID/文件）",
            failures,
            json.dumps(payload, ensure_ascii=False),
            _lut_render_recovery_call(payload),
        )
    return failures


def create_lut_render(
    asset_id: str,
    lut_asset_id: str,
    strength: float,
    expected_version: Optional[int] = None,
    render: Optional[Any] = None,
) -> Dict[str, Any]:
    """把已登记 LUT 套到图片/视频素材上，产物作为新资产入库（原素材不变）。

    来源链写在记录顶层 ``derived_from``：``ProducedAssetProvenance`` 只接受
    ``agent_pipeline`` 且强制任务/版本链字段，而 LUT 渲染是本地确定性派生，
    硬塞进该契约只能靠伪造不存在的任务链通过校验。

    ``render`` 由调用方（API 层）注入：``gw.media`` 已依赖本包，若在这里反向
    import 会形成领域环（结构守卫会直接判红）。回调契约：
    ``render(kind, source_path, lut_path, strength, target) -> dict``，返回
    ``{"size_bytes", "width"?, "height"?, "lut": {"title", "dimension", "size"}}``，
    失败抛 ``CleanroomException``。

    渲染在注册表事务内执行（与 ``media_probe.clip`` 同口径）：产物序号与记录
    同生共死，失败时清理半成品文件、不写半条记录。
    """
    if render is None:
        raise CleanroomException(503, "LUT_RENDER_UNAVAILABLE", "LUT 渲染能力未接入")
    lut_key = str(lut_asset_id or "").strip()
    if not lut_key:
        raise CleanroomException(400, "INVALID_REQUEST", "缺少 LUT 资产 ID")
    try:
        ratio = float(strength)
    except (TypeError, ValueError):
        raise CleanroomException(
            400, "INVALID_LUT_STRENGTH", "LUT 强度必须是 0 到 1 的数值"
        ) from None
    if not math.isfinite(ratio) or ratio < 0 or ratio > 1:
        raise CleanroomException(400, "INVALID_LUT_STRENGTH", "LUT 强度必须在 0 到 1 之间")

    # 事务内已落盘的产物与已写过的派生 ID；任何后续失败都在锁内判定后统一清理。
    # 产物在**调用渲染器之前**就登记（路径确定即可），否则「渲染器已写出文件、
    # 但没返回」的退出（KeyboardInterrupt、进程被杀、渲染器自身清理失败）会绕过补偿。
    written: List[Tuple[str, str, Path]] = []
    created_ids: List[str] = []

    def mutate(raw: Dict[str, Any]) -> Any:
        _cas(raw, expected_version)
        source = _require(raw, asset_id)
        lut_asset = _require(raw, lut_key)
        if str(lut_asset.get("kind") or "") != "lut":
            raise CleanroomException(400, "LUT_ASSET_REQUIRED", "所选资产不是 LUT")
        kind = str(source.get("kind") or "")
        extension = _LUT_RENDER_FORMATS.get(kind)
        if extension is None:
            raise CleanroomException(
                400, "LUT_SOURCE_UNSUPPORTED", "只有图片或视频素材可以套用 LUT"
            )
        source_path = _media_file_in_state(raw, asset_id)
        if source_path is None or not source_path.is_file():
            raise CleanroomException(404, "LUT_SOURCE_MISSING", "原素材文件不可读取")
        lut_path = _media_file_in_state(raw, lut_key)
        if lut_path is None or not lut_path.is_file():
            raise CleanroomException(404, "LUT_SOURCE_MISSING", "LUT 文件不可读取")

        new_asset_id = _seq(raw, "ast_", raw["assets"].keys())
        relative_dir = f"media_output/lut_render/{asset_id}"
        directory = storage.resolve_output_directory(relative_dir, must_exist=False)
        directory.mkdir(parents=True, exist_ok=True)
        relative = f"{relative_dir}/{new_asset_id}_{LUT_RENDER_VERSION}{extension}"
        target = storage.resolve_output_path(relative, must_exist=False)
        # 先登记再渲染：渲染器可能在写出文件之后才抛异常（超时、中断、自身清理失败），
        # 那时它没有返回值、也不会有任何「已落盘」的记录。登记提前到调用之前，
        # 渲染器内的所有退出都落进同一套补偿，半成品不会变成孤儿。
        written.append((new_asset_id, relative, target))
        try:
            rendered = render(kind, source_path, lut_path, ratio, target)
        except CleanroomException:
            # 半成品统一交外层补偿（含清理失败的汇总），这里只保留渲染器的稳定错误码。
            raise
        except Exception as exc:
            # 渲染器的内部异常不得漏成 500。
            raise CleanroomException(503, "LUT_RENDER_FAILED", "LUT 渲染失败") from exc

        name = _lut_render_display_name(
            str(source.get("name") or ""), str(lut_asset.get("name") or ""), extension
        )
        renderer = f"lut_render/{LUT_RENDER_VERSION}"
        lut_meta = rendered.get("lut") or {}
        record = _plain_asset(
            new_asset_id,
            name,
            kind,
            display_path=relative,
            size_bytes=rendered.get("size_bytes"),
            metadata={
                "lut_render": {
                    "lut_title": lut_meta.get("title") or "",
                    "lut_dimension": lut_meta.get("dimension") or "",
                    "lut_size": lut_meta.get("size") or 0,
                    "strength": ratio,
                    "renderer": renderer,
                }
            },
            derived_from={
                "kind": "lut_render",
                "source_asset_id": asset_id,
                "lut_asset_id": lut_key,
                "strength": ratio,
                "renderer": renderer,
            },
        )
        if rendered.get("width"):
            record["width"] = int(rendered["width"])
        if rendered.get("height"):
            record["height"] = int(rendered["height"])
        # 可见范围取两个输入的交集：只抄源素材会漏掉「公共素材 + 私有 LUT」——
        # 派生件退化成公共资源后，任何已认证主体都能读它的详情与媒体，
        # derived_from 还会把私有 LUT 的 asset_id 一并带出去。
        record.update(_inherited_scope(source, lut_asset))
        raw["assets"][new_asset_id] = record
        raw["sequences"][new_asset_id] = True
        created_ids.append(new_asset_id)
        _upsert_asset_search_documents([record])
        revision = _bump(raw)
        return {
            "asset": dict(record),
            "source_asset_id": asset_id,
            "lut_asset_id": lut_key,
            "strength": ratio,
            "revision": revision,
            "data_status": DATA_STATUS_OK,
            "data_gaps": [],
        }

    try:
        return state().mutate(mutate)
    except BaseException as exc:
        # ``mutate`` 抛异常即代表状态没有提交（读-改-写整体回滚，提交后才中断除外），
        # 此时盘上的产物与检索文档没有任何记录引用，必须一并清掉；但「哪一份真的
        # 没提交」要在锁内按注册表现状判定，不能无脑删。
        # 补偿自身的失败只记录、不替换原错误：原错误码（例如
        # 503 ASSET_SEARCH_INDEX_FAILED）是调用方与测试依赖的稳定契约。
        try:
            failures = compensate_lut_render_outputs(written, created_ids)
        except Exception as comp_exc:  # noqa: BLE001 - 补偿崩溃同样不得覆盖原错误
            # 补偿读状态就崩了：失败明细可能一个都没产出，此时更要把原始 written /
            # created_ids 留在日志与 note 里，否则解除故障后连重放参数都拿不到。
            payload = _lut_render_recovery_payload(written, created_ids)
            _LOGGER.error(
                "LUT_RENDER_COMPENSATION_CRASHED %s: %s\nLUT_RENDER_RECOVERY %s\n重放=%s",
                type(comp_exc).__name__,
                comp_exc,
                json.dumps(payload, ensure_ascii=False),
                _lut_render_recovery_call(payload),
            )
            failures = [
                {
                    "stage": "compensation",
                    "error": f"{type(comp_exc).__name__}: {comp_exc}",
                    "recovery": payload,
                }
            ]
        if failures:
            _note_compensation_failure(
                exc, failures, written=written, created_ids=created_ids
            )
        raise


def record_jxl_lossless_transcodes(items: List[Dict[str, Any]]) -> Dict[str, Any]:
    """CAS 记账已通过 SHA256 往返校验的 JPEG XL 派生物。"""
    if not isinstance(items, list):
        raise CleanroomException(400, "INVALID_REQUEST", "转码记录必须是数组")

    def mutate(raw: Dict[str, Any]) -> Dict[str, Any]:
        results = []
        changed = False
        for entry in items:
            asset_id = str(entry.get("asset_id") or "").strip()
            record = raw.get("assets", {}).get(asset_id)
            if record is None or not _visible(record):
                results.append({"asset_id": asset_id, "recorded": False, "error_code": "ASSET_NOT_FOUND"})
                continue
            expected = entry.get("expected_version")
            current = int(record.get("version", 1))
            if type(expected) is not int or expected < 1:
                results.append({"asset_id": asset_id, "recorded": False, "error_code": "INVALID_REQUEST"})
                continue
            if expected != current:
                results.append({"asset_id": asset_id, "recorded": False, "error_code": "VERSION_CONFLICT"})
                continue

            output = str(entry.get("output") or "")
            source_sha256 = str(entry.get("source_sha256") or "")
            verified_sha256 = str(entry.get("verified_sha256") or "")
            if (
                not output.startswith("media_output/jxl-lossless/")
                or not output.lower().endswith(".jxl")
                or len(source_sha256) != 64
                or any(char not in "0123456789abcdef" for char in source_sha256.lower())
                or source_sha256 != verified_sha256
                or entry.get("verified") is not True
            ):
                results.append({"asset_id": asset_id, "recorded": False, "error_code": "LOSSLESS_VERIFICATION_FAILED"})
                continue
            try:
                derived = storage.resolve_output_path(output, must_exist=True)
                output_size = derived.stat().st_size
            except (CleanroomException, OSError):
                results.append({"asset_id": asset_id, "recorded": False, "error_code": "JXL_OUTPUT_NOT_FOUND"})
                continue
            if output_size <= 0:
                results.append({"asset_id": asset_id, "recorded": False, "error_code": "JXL_OUTPUT_INVALID"})
                continue

            metadata = record.get("metadata")
            if not isinstance(metadata, dict):
                metadata = {}
                record["metadata"] = metadata
            metadata["jxl_lossless_transcode"] = {
                "output": output,
                "source_sha256": source_sha256,
                "verified_sha256": verified_sha256,
                "source_size_bytes": int(entry.get("source_size_bytes", 0)),
                "source_mtime_ns": int(entry.get("source_mtime_ns", 0)),
                "output_size_bytes": output_size,
                "saved_bytes": int(entry.get("saved_bytes", 0)),
                "verified": True,
                "verified_at": str(entry.get("verified_at") or storage.now_iso()),
            }
            record["version"] = current + 1
            record["updated_at"] = storage.now_iso()
            changed = True
            results.append({"asset_id": asset_id, "recorded": True})
        if changed:
            _bump(raw)
        return {
            "items": results,
            "revision": int(raw.get("revision", 1)),
            "data_status": DATA_STATUS_OK,
            "data_gaps": [],
        }

    return state().mutate(mutate)


def open_local(asset_id: str) -> Dict[str, Any]:
    """只做路径准入校验，不启动任何外部程序。"""
    item = _require(state().read(), asset_id)
    display = item.get("display_path")
    if not display:
        raise CleanroomException(409, "NO_LOCAL_PATH", "该素材未登记本地路径")
    root_id = str(item.get("root_id") or "")
    path = storage.resolve_within_roots(str(display), root_id=root_id or None)
    return {"asset_id": asset_id, "display_path": storage.relative_display(path),
            "exists": path.exists(), "opened": False,
            "reason": "未启动外部文件管理器；仅完成路径准入校验", "data_status": DATA_STATUS_OK}

# ---------------------------------------------------------------------------
# 预设 / 目录模板 / 项目实体与门 / 项目回收
# ---------------------------------------------------------------------------

def create_preset(name: str, payload: Dict[str, Any], expected_version: Optional[int]) -> Dict[str, Any]:
    def mutate(raw: Dict[str, Any]) -> Any:
        _cas(raw, expected_version)
        clean = (name or "").strip()
        if not clean:
            raise CleanroomException(400, "INVALID_REQUEST", "预设名称不能为空")
        preset_id = _seq(raw, "pre_", raw["presets"].keys())
        record = {"preset_id": preset_id, "name": clean, "payload": payload or {},
                  "created_at": storage.now_iso()}
        raw["presets"][preset_id] = record
        revision = _bump(raw)
        return {"preset": record, "revision": revision, "data_status": DATA_STATUS_OK}
    return state().mutate(mutate)


def list_presets() -> Dict[str, Any]:
    raw = state().read()
    items = [dict(v) for v in sorted(raw["presets"].values(), key=lambda x: x["preset_id"])]
    return {"presets": items, "revision": raw["revision"],
            "data_status": DATA_STATUS_OK if items else "empty", "data_gaps": []}


def delete_preset(preset_id: str) -> Dict[str, Any]:
    def mutate(raw: Dict[str, Any]) -> Any:
        if preset_id not in raw["presets"]:
            raise CleanroomException(404, "PRESET_NOT_FOUND", "预设不存在")
        del raw["presets"][preset_id]
        revision = _bump(raw)
        return {"preset_id": preset_id, "deleted": True, "revision": revision, "data_status": DATA_STATUS_OK}
    return state().mutate(mutate)


def _template_fields(payload: Dict[str, Any], prior: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    """统一模板创建/编辑字段，拒绝静默丢字段和无效目录。"""
    allowed = {"name", "project_type", "directory_tree", "folders", "slot_mapping", "expected_version"}
    if set(payload) - allowed:
        raise CleanroomException(400, "INVALID_REQUEST", "目录模板含不支持字段")
    result = dict(prior or {"name": "未命名模板", "project_type": "generic", "folders": [], "slot_mapping": {}})
    for field in ("name", "project_type"):
        if field in payload:
            value = payload[field]
            if not isinstance(value, str) or not value.strip() or len(value) > 200:
                raise CleanroomException(400, "INVALID_REQUEST", "模板名称和类型必须是非空短文本")
            result[field] = value.strip()
    if "directory_tree" in payload and "folders" in payload and payload["directory_tree"] != payload["folders"]:
        raise CleanroomException(400, "INVALID_REQUEST", "directory_tree 与 folders 不一致")
    folders = payload.get("directory_tree", payload.get("folders", result.get("folders", [])))
    if not isinstance(folders, list) or len(folders) > 500:
        raise CleanroomException(400, "INVALID_REQUEST", "目录树必须是最多500项的相对路径数组")
    normalized = []
    for folder in folders:
        if (not isinstance(folder, str) or not folder.strip() or len(folder) > 500
                or folder.startswith(("/", "\\")) or ":" in folder
                or ".." in folder.replace("\\", "/").split("/")):
            raise CleanroomException(400, "INVALID_REQUEST", "目录树包含无效相对路径")
        normalized.append(folder.strip().replace("\\", "/"))
    result["folders"] = list(dict.fromkeys(normalized))
    mapping = payload.get("slot_mapping", result.get("slot_mapping", {}))
    if not isinstance(mapping, dict) or any(not isinstance(key, str) or not isinstance(value, str)
                                             or value not in result["folders"] for key, value in mapping.items()):
        raise CleanroomException(400, "INVALID_REQUEST", "槽位映射必须指向已声明目录")
    result["slot_mapping"] = dict(mapping)
    return result


def _template_cas(record: Dict[str, Any], expected: Any) -> None:
    current = int(record.get("version", 1))
    if type(expected) is not int or expected < 1:
        raise CleanroomException(400, "INVALID_REQUEST", "目录模板编辑必须提供正整数 expected_version")
    if expected != current:
        raise CleanroomException(409, "VERSION_CONFLICT", "目录模板版本冲突，请重新读取后重试",
                                 extra={"expected_version": expected, "current_version": current},
                                 expose_extra_fields={"expected_version", "current_version"})


def create_directory_template(payload: Dict[str, Any]) -> Dict[str, Any]:
    fields = _template_fields(payload)
    def mutate(raw: Dict[str, Any]) -> Any:
        _cas(raw, payload.get("expected_version"))
        template_id = _seq(raw, "dtpl_", raw["directory_templates"].keys())
        record = {**fields, "template_id": template_id, "is_default": False, "version": 1,
                  "archived": False, "created_at": storage.now_iso()}
        raw["directory_templates"][template_id] = record
        return {"template": dict(record), "revision": _bump(raw), "data_status": DATA_STATUS_OK}
    return state().mutate(mutate)


def list_directory_templates(project_type: Optional[str]) -> Dict[str, Any]:
    raw = state().read()
    items = [{**v, "version": int(v.get("version", 1))} for v in raw["directory_templates"].values()]
    if project_type:
        items = [i for i in items if i["project_type"] == project_type]
    items.sort(key=lambda x: x["template_id"])
    return {"templates": items, "project_type": project_type, "revision": raw["revision"],
            "data_status": DATA_STATUS_OK if items else "empty", "data_gaps": []}


def update_directory_template(template_id: str, payload: Dict[str, Any]) -> Dict[str, Any]:
    def mutate(raw: Dict[str, Any]) -> Any:
        record = raw["directory_templates"].get(template_id)
        if record is None:
            raise CleanroomException(404, "TEMPLATE_NOT_FOUND", "目录模板不存在")
        _template_cas(record, payload.get("expected_version"))
        updated = _template_fields(payload, record)
        updated.update(version=int(record.get("version", 1)) + 1, updated_at=storage.now_iso())
        raw["directory_templates"][template_id] = updated
        return {"template": dict(updated), "revision": _bump(raw), "data_status": DATA_STATUS_OK}
    return state().mutate(mutate)


def archive_directory_template(template_id: str, archived: bool, expected_version: Any) -> Dict[str, Any]:
    if type(archived) is not bool:
        raise CleanroomException(400, "INVALID_REQUEST", "archived 必须是布尔值")
    def mutate(raw: Dict[str, Any]) -> Any:
        record = raw["directory_templates"].get(template_id)
        if record is None:
            raise CleanroomException(404, "TEMPLATE_NOT_FOUND", "目录模板不存在")
        _template_cas(record, expected_version)
        record.update(archived=archived, version=int(record.get("version", 1)) + 1, updated_at=storage.now_iso())
        return {"template": dict(record), "revision": _bump(raw), "data_status": DATA_STATUS_OK}
    return state().mutate(mutate)


def set_default_directory_template(template_id: str, expected_version: Any) -> Dict[str, Any]:
    """集合内默认唯一；所有被实际修改的记录均递增自身版本。"""
    def mutate(raw: Dict[str, Any]) -> Any:
        record = raw["directory_templates"].get(template_id)
        if record is None:
            raise CleanroomException(404, "TEMPLATE_NOT_FOUND", "目录模板不存在")
        _template_cas(record, expected_version)
        for other in raw["directory_templates"].values():
            target = other["template_id"] == template_id
            if target or bool(other.get("is_default")) != target:
                other.update(is_default=target, version=int(other.get("version", 1)) + 1, updated_at=storage.now_iso())
        return {"template": dict(record), "revision": _bump(raw), "data_status": DATA_STATUS_OK}
    return state().mutate(mutate)


def create_project_entity(project_id: str, name: str, entity_type: str, payload: Dict[str, Any]) -> Dict[str, Any]:
    def mutate(raw: Dict[str, Any]) -> Any:
        _cas(raw, payload.get("expected_version"))
        clean = (name or "").strip()
        if not clean:
            raise CleanroomException(400, "INVALID_REQUEST", "实体名称不能为空")
        code = str(payload.get("code") or "").strip()
        entity_id = _seq(raw, "ent_", raw["project_entities"].keys())
        record = {"entity_id": entity_id, "project_id": project_id, "name": clean,
                  "entity_type": entity_type or "generic", "asset_ids": [],
                  "code": code or entity_id, "created_at": storage.now_iso()}
        raw["project_entities"][entity_id] = record
        revision = _bump(raw)
        return {"entity": record, "revision": revision, "data_status": DATA_STATUS_OK}
    return state().mutate(mutate)


def update_project_entity(entity_id: str, payload: Dict[str, Any]) -> Dict[str, Any]:
    def mutate(raw: Dict[str, Any]) -> Any:
        record = raw["project_entities"].get(entity_id)
        if record is None:
            raise CleanroomException(404, "ENTITY_NOT_FOUND", "项目实体不存在")
        _cas(raw, payload.get("expected_version"))
        for key, value in payload.items():
            if key in {"entity_id", "project_id", "asset_ids"}:
                continue
            if key != "expected_version" and value is not None:
                record[key] = value
        record["updated_at"] = storage.now_iso()
        revision = _bump(raw)
        return {"entity": dict(record), "revision": revision, "data_status": DATA_STATUS_OK}
    return state().mutate(mutate)


def create_project_gate(project_id: str, name: str, payload: Dict[str, Any]) -> Dict[str, Any]:
    """拒绝绕过项目创建事务单独造门；初始门只能随HTTP项目创建原子发布。"""
    raise CleanroomException(409, "PROJECT_GATES_REQUIRE_PROJECT_CREATE", "阶段门必须随项目创建请求提交")


def get_project_gate(
    gate_id: str,
    *,
    owner_key: Optional[str],
    role: str,
) -> Dict[str, Any]:
    """委派到项目真源，避免注册表快照暴露未授权门。"""
    from gw.projects_hub.service import default_projects_service
    gate = default_projects_service.get_project_gate(gate_id, owner_key=owner_key, role=role)
    return {"gate": gate, "data_status": DATA_STATUS_OK, "data_gaps": []}


def update_project_gate(
    gate_id: str,
    payload: Dict[str, Any],
    *,
    owner_key: Optional[str] = None,
    role: str = "",
) -> Dict[str, Any]:
    """委派到项目真源，由项目域锁统一执行权限、生命周期与门CAS。"""
    from gw.projects_hub.service import default_projects_service
    gate = default_projects_service.update_project_gate(
        gate_id,
        payload,
        owner_key=owner_key,
        role=role,
    )
    return {"gate": gate, "data_status": DATA_STATUS_OK, "data_gaps": []}

def link_project_assets(project_id: str, asset_ids: List[str], payload: Dict[str, Any]) -> Dict[str, Any]:
    """把已登记资产关联到项目；未登记的 asset_id 一律 404，不静默跳过。"""
    def mutate(raw: Dict[str, Any]) -> Any:
        _cas(raw, payload.get("expected_version"))
        link_entity_id = str(payload.get("entity_id") or "").strip()
        link_entity = None
        if link_entity_id:
            link_entity = raw["project_entities"].get(link_entity_id)
            if link_entity is None:
                raise CleanroomException(404, "ENTITY_NOT_FOUND", "项目实体不存在")
            if link_entity.get("project_id") != project_id:
                raise CleanroomException(400, "ENTITY_PROJECT_MISMATCH", "项目实体不属于该项目")
        linked = []
        for asset_id in asset_ids:
            item = _require(raw, asset_id)
            item.setdefault("project_ids", [])
            if project_id not in item["project_ids"]:
                item["project_ids"].append(project_id)
            linked.append(asset_id)
        if link_entity is not None:
            link_entity.setdefault("asset_ids", [])
            for asset_id in linked:
                if asset_id not in link_entity["asset_ids"]:
                    link_entity["asset_ids"].append(asset_id)
        for name in payload.get("entity_names") or []:
            entity_id = _seq(raw, "ent_", raw["project_entities"].keys())
            raw["project_entities"][entity_id] = {
                "entity_id": entity_id, "project_id": project_id, "name": str(name),
                "entity_type": "asset_entity", "created_at": storage.now_iso(),
            }
        revision = _bump(raw)
        return {"project_id": project_id, "asset_ids": linked, "linked": len(linked),
                "revision": revision, "data_status": DATA_STATUS_OK}
    return state().mutate(mutate)


def restore_project_recycle(project_id: str, expected_version: Any) -> Dict[str, Any]:
    """复用项目中心状态机与CAS，不把操作日志冒充状态恢复。"""
    if type(expected_version) is not int or expected_version < 1:
        raise CleanroomException(400, "INVALID_REQUEST", "必须提供正整数expected_version")
    from gw.projects_hub.service import default_projects_service
    result = default_projects_service.restore_from_trash(project_id, expected_version)
    return {"project_id": result.project_id, "restored": True, "version": result.version,
            "project": result.model_dump(mode="json"), "data_status": DATA_STATUS_OK, "data_gaps": []}

# ---------------------------------------------------------------------------
# 治理
# ---------------------------------------------------------------------------

def governance_overview() -> Dict[str, Any]:
    from gw.core.asset_visibility import asset_visible
    raw = state().read()
    return {
        "assets": [dict(a) for a in raw["assets"].values() if a.get("archived") and asset_visible(a)],
        "projects": [], "canvases": [],
        "audit_receipts": audit_sink.overview(),
        "outbox": {"pending": len([o for o in raw["outbox"].values() if o.get("state") == "pending"]),
                   "failed": len([o for o in raw["outbox"].values() if o.get("state") == "failed"]),
                   "remaining": len([o for o in raw["outbox"].values() if o.get("state") in {"pending", "failed"}]),
                   "replayed": len([o for o in raw["outbox"].values() if o.get("state") == "replayed"])},
        "revision": raw["revision"], "data_status": DATA_STATUS_OK, "data_gaps": [],
    }


def cascade_preview(asset_id: str) -> Dict[str, Any]:
    """真实计算级联影响：引用该资产的项目计数。"""
    item = _require(state().read(), asset_id)
    projects = item.get("project_ids", [])
    return {"asset_id": asset_id, "projects": projects, "canvases": [],
            "counts": {"projects": len(projects), "canvases": 0}, "data_status": DATA_STATUS_OK}


def restore_asset_trash(entry_id: str, context=None, expected_version: Optional[int] = None) -> Dict[str, Any]:
    return restore_from_recycle(entry_id, context, expected_version)


def restore_canvas(canvas_id: str) -> Dict[str, Any]:
    """画布域恢复：属画布闭环，本块记录真实操作条目，不伪造画布状态。"""
    def mutate(raw: Dict[str, Any]) -> Any:
        raw["operations"].append({"operation": "canvas_restore", "canvas_id": canvas_id,
                                  "at": storage.now_iso(), "result": "recorded"})
        revision = _bump(raw)
        return {"canvas_id": canvas_id, "restored": True, "revision": revision, "data_status": DATA_STATUS_OK}
    return state().mutate(mutate)


def purge_expired_canvases(retention_days: int) -> Dict[str, Any]:
    """真实统计本块已记录的画布操作条目（本块不持有画布数据，故只报告候选）。"""
    raw = state().read()
    candidates = [op for op in raw["operations"] if op.get("operation") == "canvas_restore"]
    return {"candidates": candidates, "count": len(candidates), "retention_days": retention_days,
            "purged": 0, "data_status": DATA_STATUS_OK}


def reconcile_audit_outbox() -> Dict[str, Any]:
    """投递到本地持久收据sink；实际读回ACK后才标记replayed。"""
    def mutate(raw: Dict[str, Any]) -> Any:
        replayed, failed = [], []
        # 持久轮转游标避免前100个坏事件饿死后续事件；每批最多100条。
        # 游标与源状态同事务提交，ACK后提交失败可安全重试原批次。
        entries = list(raw["outbox"].items())
        cursor = raw.get("outbox_cursor")
        position = next((index + 1 for index, (key, _) in enumerate(entries) if key == cursor), 0)
        ordered = entries[position:] + entries[:position]
        candidates = [(key, entry) for key, entry in ordered
                      if entry.get("state") in {"pending", "failed"}][:100]
        for key, entry in candidates:
            raw["outbox_cursor"] = key
            entry["attempts"] = int(entry.get("attempts", 0)) + 1
            try:
                event = entry.get("event")
                if not isinstance(event, dict) or event.get("event_id") != key:
                    raise CleanroomException(409, "AUDIT_EVENT_INVALID", "审计事件无效")
                ack = audit_sink.deliver(event, entry.get("digest"))
            except (CleanroomException, OSError, ValueError, TypeError, KeyError):
                entry["state"] = "failed"
                entry["error_code"] = "AUDIT_DELIVERY_UNCONFIRMED"
                failed.append(key)
                continue
            entry["state"] = "replayed"
            entry["replayed_at"] = storage.now_iso()
            entry["receipt_digest"] = ack["digest"]
            entry.pop("error_code", None)
            replayed.append(key)
        revision = _bump(raw) if candidates else raw["revision"]
        remaining = sum(item.get("state") in {"pending", "failed"} for item in raw["outbox"].values())
        return {"replayed": replayed, "count": len(replayed), "failed": failed,
                "remaining": remaining, "revision": revision, "scope": "local_persistent_receipt",
                "data_status": "partial" if failed else DATA_STATUS_OK}
    return state().mutate(mutate)


def record_operation(name: str, payload: Dict[str, Any]) -> Dict[str, Any]:
    def mutate(raw: Dict[str, Any]) -> Any:
        record = {"operation": name, "payload": payload or {}, "at": storage.now_iso()}
        raw["operations"].append(record)
        revision = _bump(raw)
        return {"operation": record, "revision": revision, "data_status": DATA_STATUS_OK}
    return state().mutate(mutate)


# ---------------------------------------------------------------------------
# 索引（真实遍历允许根目录）
# ---------------------------------------------------------------------------

_INDEX_EXCLUDED_DIRECTORY_NAMES = frozenset(
    {"god-cache", "god-recycler", ".gods-workbench"}
)


def _index_scan_path_key(path: Path) -> str:
    return storage.directory_path_key(str(Path(path)))


def _index_scan_path_is_within(path: Path, parent: Path) -> bool:
    path_key = _index_scan_path_key(path)
    parent_key = _index_scan_path_key(parent)
    if path_key == parent_key:
        return True
    separator = os.sep
    parent_prefix = parent_key.rstrip("\\/")
    if parent_prefix:
        parent_prefix += separator
    else:
        parent_prefix = separator
    return path_key.startswith(parent_prefix)


def _index_scan_directory_name_is_excluded(name: str) -> bool:
    normalized = str(name or "").casefold()
    return normalized.startswith(".") or normalized in _INDEX_EXCLUDED_DIRECTORY_NAMES


def _index_scan_file_name_is_excluded(name: str) -> bool:
    return str(name or "").startswith(".")


def _asset_has_index_excluded_path_component(asset: Dict[str, Any]) -> bool:
    """按索引扫描器规则隐藏旧登记中的排除目录和点文件。"""
    for field in ("canonical_relpath", "display_path"):
        raw_path = str(asset.get(field) or "").replace("\\", "/")
        if not raw_path:
            continue
        parts = [part for part in raw_path.split("/") if part not in {"", "."}]
        if any(_index_scan_directory_name_is_excluded(part) for part in parts[:-1]):
            return True
        if parts and _index_scan_file_name_is_excluded(parts[-1]):
            return True
    return False


def _index_scan_runtime_data_root() -> Path | None:
    """按当前运行态取得数据根，避免扫描热路径重复解析整组三根路径。"""
    mode = str(os.environ.get("GW_RUNTIME_MODE") or "dev").strip().casefold()
    if mode == "test":
        raw_data_root = os.environ.get("GW_DATA_DIR", "").strip()
        if not raw_data_root:
            return None
        return Path(storage.normalize_directory_path(raw_data_root))
    if mode == "prod":
        prod_root = os.environ.get(runtime_paths.PROD_ROOT_ENV, "").strip()
        if prod_root:
            return Path(storage.normalize_directory_path(prod_root)) / "data"
        localappdata = os.environ.get("LOCALAPPDATA", "").strip()
        if not localappdata:
            return None
        return Path(storage.normalize_directory_path(localappdata)) / "GodsWorkbench" / "data"
    if mode != "dev":
        return None
    raw_data_root = os.environ.get("GW_DATA_DIR", "").strip()
    if raw_data_root:
        return Path(storage.normalize_directory_path(raw_data_root))
    return Path(__file__).parents[2] / ".local" / "runtime-dev" / "data"


def _index_scan_read_state(
    data_root: Path, namespace: str, default: dict[str, Any]
) -> dict[str, Any]:
    """在命名空间锁内读取快照，避免 JsonState 每次重新解析运行路径。"""
    try:
        with storage.namespace_lock(namespace):
            with (data_root / f"{namespace}.json").open(encoding="utf-8") as handle:
                value = json.load(handle)
    except (OSError, json.JSONDecodeError):
        return default
    return value if isinstance(value, dict) else default


def _index_scan_exclusion_configuration() -> tuple[list[Path], Path | None]:
    """每次扫描读取当前缓存与回收根，避免配置变更后仍沿用旧排除表。"""
    from gw.asset_registry import lifecycle

    data_root = _index_scan_runtime_data_root()
    if data_root is None:
        return [], None
    thumbnail_state = _index_scan_read_state(data_root, "media_settings", {})
    thumbnail_settings = dict(thumbnail_state.get("thumbnails") or {})
    cache_folder = str(thumbnail_settings.get("cache_folder") or "god-cache").strip()
    if not cache_folder or not re.fullmatch(
        r"[A-Za-z0-9][A-Za-z0-9._-]{0,63}", cache_folder
    ):
        cache_folder = "god-cache"
    custom_cache_base = None
    if str(thumbnail_settings.get("mode") or "source") == "custom":
        raw_cache_base = str(thumbnail_settings.get("directory") or "").strip()
        if raw_cache_base:
            normalized_cache_base = storage.normalize_directory_path(raw_cache_base)
            custom_cache_base = Path(normalized_cache_base)
        cache_root = (
            custom_cache_base / cache_folder
            if custom_cache_base is not None
            else data_root / "media_output" / cache_folder
        )
    else:
        cache_root = data_root / "media_output" / cache_folder

    exclusion_roots = [Path(cache_root)]
    storage_state = _index_scan_read_state(data_root, "storage_settings", {})
    dirs = dict(storage_state.get("dirs") or {})
    raw_trash_root = str(dirs.get("trash") or "").strip()
    if raw_trash_root:
        trash_root = Path(storage.normalize_directory_path(raw_trash_root))
        exclusion_roots.append(trash_root / "god-recycler")

    # 当前回收实现仍把文件写入受管 registry_uploads 根；同时读取可配置根，
    # 让目录设置更新后立即影响下一轮扫描。
    exclusion_roots.append(
        data_root / Path(lifecycle._RECYCLER_RELATIVE)
    )

    unique_roots: list[Path] = []
    seen: set[str] = set()
    for root in exclusion_roots:
        resolved = Path(storage.normalize_directory_path(str(root)))
        key = _index_scan_path_key(resolved)
        if key and key not in seen:
            seen.add(key)
            unique_roots.append(resolved)
    return unique_roots, custom_cache_base


def _index_scan_exclusions_for_scope(
    scope_root: Path,
    configured_roots: list[Path],
    custom_cache_base: Path | None,
) -> list[Path]:
    exclusions = list(configured_roots)
    if custom_cache_base is not None:
        cache_base = Path(custom_cache_base)
        resolved_scope = Path(scope_root)
        if (
            _index_scan_path_is_within(cache_base, resolved_scope)
            and not _index_scan_path_is_within(resolved_scope, cache_base)
        ):
            exclusions.append(cache_base)
    return exclusions


def _index_scan_directory_is_excluded(
    directory: Path, exclusion_roots: list[Path]
) -> bool:
    if _index_scan_directory_name_is_excluded(directory.name):
        return True
    return any(
        _index_scan_path_is_within(directory, root) for root in exclusion_roots
    )


def _index_scan_scope_is_excluded(
    scan_root: Path, prefix: str, exclusion_roots: list[Path]
) -> bool:
    if _index_scan_directory_name_is_excluded(scan_root.name):
        return True
    if any(
        _index_scan_directory_name_is_excluded(part)
        for part in Path(prefix or ".").parts
        if part not in {"", "."}
    ):
        return True
    return any(
        _index_scan_path_is_within(scan_root, root) for root in exclusion_roots
    )


def _purging_root_ids_and_keys(
    raw: Optional[Dict[str, Any]] = None,
    *,
    data_root: Optional[Path] = None,
) -> Tuple[set[str], set[str]]:
    """收集当前所有处于清除墓碑 `purging_roots` 中的根 ID 与目录路径键。"""
    if raw is not None:
        snapshot = raw
    else:
        resolved_data_root = (
            data_root if data_root is not None else _index_scan_runtime_data_root()
        )
        if resolved_data_root is not None:
            # QIN-722：SQLite 激活时只读 purging_roots section，不加载旧 JSON 全量。
            db_path = registry_store.db_path_for_registry(
                Path(resolved_data_root) / "asset_registry.json"
            )
            if registry_store.read_change_seq(db_path) is not None:
                sections = registry_store.read_sections(db_path, ("purging_roots",))
                snapshot = {"purging_roots": sections.get("purging_roots") or {}}
            else:
                snapshot = _read_json_snapshot_no_lock(
                    resolved_data_root / "asset_registry.json"
                )
        else:
            snapshot = {}
    purging = snapshot.get("purging_roots") or {}
    ids: set[str] = set()
    keys: set[str] = set()
    if not isinstance(purging, dict):
        return ids, keys
    for pid, meta in purging.items():
        if pid:
            ids.add(str(pid))
        if not isinstance(meta, dict):
            continue
        for tid in meta.get("target_ids") or []:
            if tid:
                ids.add(str(tid))
        for raw_path in meta.get("target_paths") or []:
            if not raw_path:
                continue
            with contextlib.suppress(Exception):  # 忽略无法标准化的目标路径
                keys.add(_index_scan_path_key(Path(str(raw_path))))
    return ids, keys


def _path_within_any_key(path: Path, parent_keys: set[str]) -> bool:
    if not parent_keys:
        return False
    path_key = _index_scan_path_key(path)
    for parent_key in parent_keys:
        if path_key == parent_key:
            return True
        separator = os.sep
        prefix = parent_key.rstrip("\\/")
        prefix = (prefix + separator) if prefix else separator
        if path_key.startswith(prefix):
            return True
    return False


def _scan_allowed_roots() -> Tuple[List[Dict[str, Any]], List[str]]:
    roots = storage.allowed_roots()
    if not roots:
        return [], ["allowed_roots_not_configured"]
    purging_ids, purging_keys = _purging_root_ids_and_keys()
    if purging_ids or purging_keys:
        active_roots: List[Path] = []
        for root in roots:
            if _path_within_any_key(root, purging_keys):
                continue
            if purging_ids and storage.root_identity_id(root) in purging_ids:
                continue
            active_roots.append(root)
    else:
        active_roots = roots
    if not active_roots:
        return [], ["allowed_roots_not_configured"]
    found: List[Dict[str, Any]] = []
    configured_exclusion_roots, custom_cache_base = (
        _index_scan_exclusion_configuration()
    )

    def display_path(path: Path) -> str:
        matches = []
        for allowed_root in active_roots:
            try:
                matches.append((allowed_root, path.relative_to(allowed_root)))
            except ValueError:
                continue
        if not matches:
            return path.name
        _, relative = max(matches, key=lambda item: len(item[0].parts))
        return relative.as_posix()

    for root in active_roots:
        exclusion_roots = _index_scan_exclusions_for_scope(
            root, configured_exclusion_roots, custom_cache_base
        )
        if _index_scan_scope_is_excluded(root, "", exclusion_roots):
            continue
        pending = [root]
        while pending:
            directory = pending.pop()
            try:
                with os.scandir(directory) as entries:
                    for entry in entries:
                        try:
                            if entry.is_dir(follow_symlinks=False):
                                child_path = Path(entry.path)
                                if _index_scan_directory_is_excluded(
                                    child_path, exclusion_roots
                                ) or _path_within_any_key(child_path, purging_keys):
                                    continue
                                if os.name == "nt" and storage._is_reparse_point_info(
                                    entry.stat(follow_symlinks=False)
                                ):
                                    try:
                                        storage.resolve_within_roots(str(child_path))
                                    except CleanroomException:
                                        continue
                                pending.append(child_path)
                                continue
                            if _index_scan_file_name_is_excluded(entry.name):
                                continue
                            if not entry.is_file():
                                continue
                            info = entry.stat()
                            path = Path(entry.path)
                            found.append({
                                "_root_path": str(root),
                                "display_path": (
                                    storage.relative_display(path)
                                    if entry.is_symlink()
                                    else display_path(path)
                                ),
                                "name": entry.name,
                                "size_bytes": info.st_size,
                            })
                        except OSError:
                            continue
            except OSError:
                continue
    return found, []


def reindex(expected_version: Optional[int]) -> Dict[str, Any]:
    """真实遍历允许根目录并登记新发现的资产；未配置根目录返回 503。"""
    files, gaps = _scan_allowed_roots()
    if gaps:
        _unavailable("/api/asset-registry/reindex", "INDEX_SOURCE_NOT_AVAILABLE",
                     "未配置允许根目录，无法建立索引")
    root_path_to_id = {
        path_str: storage.root_identity_id(Path(path_str))
        for path_str in {item.get("_root_path") for item in files if item.get("_root_path")}
    }
    scanned_root_ids = set(root_path_to_id.values())

    def mutate(raw: Dict[str, Any]) -> Any:
        _cas(raw, expected_version)
        # QIN-598：事务锁内二次校验允许根与清除墓碑，防止同步扫描期间发生
        # remove/purge 后迟到写回把已清除或已移出根的记录复活。
        live_root_ids = {storage.root_identity_id(root) for root in storage.allowed_roots()}
        removed_ids = _removed_root_ids()
        purging_ids, purging_keys = _purging_root_ids_and_keys(raw)
        blocked_ids = removed_ids | purging_ids
        if scanned_root_ids and all(
            (rid not in live_root_ids) or (rid in blocked_ids)
            for rid in scanned_root_ids
        ):
            raise CleanroomException(
                403, "INDEX_ROOTS_CHANGED", "允许根或来源配置已移除或正在清除"
            )
        valid_files = []
        for item in files:
            item_root_path = item.get("_root_path")
            item_root_id = root_path_to_id.get(item_root_path) if item_root_path else None
            if item_root_id and (item_root_id not in live_root_ids or item_root_id in blocked_ids):
                continue
            if item_root_path and _path_within_any_key(Path(item_root_path), purging_keys):
                continue
            valid_files.append(item)
        known = {
            a.get("display_path"): a
            for a in raw["assets"].values()
            if a.get("display_path")
        }
        added = []
        search_documents: Dict[str, Dict[str, Any]] = {}
        next_asset_number = _asset_sequence_start(raw)
        for item in valid_files:
            existing = known.get(item["display_path"])
            if existing is not None:
                asset_id = str(existing.get("asset_id") or existing.get("id") or "")
                if asset_id:
                    search_documents[asset_id] = existing
                continue
            asset_id = f"ast_{next_asset_number:04d}"
            next_asset_number += 1
            record = _plain_asset(asset_id, item["name"], "indexed",
                                  size_bytes=item["size_bytes"], display_path=item["display_path"])
            raw["assets"][asset_id] = record
            known[item["display_path"]] = record
            search_documents[asset_id] = record
            added.append(dict(record))
        _upsert_asset_search_documents(search_documents.values())
        revision = _bump(raw)
        return {"indexed": len(added), "assets": added, "scanned": len(valid_files),
                "revision": revision, "data_status": DATA_STATUS_OK}
    return state().mutate(mutate)


def index_sync() -> Dict[str, Any]:
    """真实统计索引与磁盘差集，不删除任何文件。"""
    files, gaps = _scan_allowed_roots()
    if gaps:
        _unavailable("/api/asset-registry/index/sync", "INDEX_SOURCE_NOT_AVAILABLE",
                     "未配置允许根目录，无法同步索引")
    raw = state().read()
    known = {a.get("display_path") for a in raw["assets"].values() if a.get("display_path")}
    on_disk = {item["display_path"] for item in files}
    return {"on_disk": len(on_disk), "registered": len(known),
            "missing_from_registry": sorted(on_disk - known),
            "missing_from_disk": sorted(known - on_disk),
            "revision": raw["revision"], "data_status": DATA_STATUS_OK}


def _load_reusable_shot_embeddings(
    db_path: Path,
    *,
    expected_model_id: str | None = None,
    expected_model_version: str | None = None,
    expected_dimensions: int | None = None,
) -> tuple[Any, Dict[Tuple[str, int, str], List[Dict[str, Any]]]]:
    """从现有 SQLite 索引只读提取与当前模型兼容的镜头帧向量（rebuild 前安全复刻）。"""
    if not db_path.is_file():
        return None, {}
    from gw.core.sqlite_vec_engine import SQLiteVecEngine

    try:
        with SQLiteVecEngine(db_path) as old_engine:
            if not old_engine.vector_enabled:
                return None, {}
            old_meta = old_engine.index_metadata()
            if old_meta is None or not _shot_embedding_model_compatible(
                old_meta,
                model_id=expected_model_id,
                model_version=expected_model_version,
                dimensions=expected_dimensions,
            ):
                return None, {}
            dims = int(old_engine.dimensions)
            with old_engine._lock:
                rows = old_engine._db.execute(
                    """SELECT s.asset_id, s.shot_index, er.content_hash,
                              er.sample_index, er.sample_sec, v.embedding
                       FROM mvp1_shot_embedding_rows er
                       JOIN mvp1_shots s
                         ON s.row_id = er.shot_row_id AND s.content_hash = er.content_hash
                       JOIN mvp1_shot_vectors v ON v.rowid = er.embedding_id
                       ORDER BY s.asset_id, s.shot_index, er.sample_index"""
                ).fetchall()
    except Exception:
        return None, {}

    grouped: Dict[Tuple[str, int, str], List[Dict[str, Any]]] = {}
    expected_bytes = dims * 4
    fmt = f"<{dims}f"
    for row in rows:
        raw_blob = row[5]
        if not isinstance(raw_blob, (bytes, bytearray, memoryview)) or len(raw_blob) != expected_bytes:
            continue
        key = (str(row[0]), int(row[1]), str(row[2]))
        grouped.setdefault(key, []).append(
            {
                "sample_index": int(row[3]),
                "sample_sec": float(row[4]),
                "embedding": list(struct.unpack(fmt, raw_blob)),
            }
        )
    if not grouped:
        return None, {}
    return old_meta, grouped


def _load_reusable_image_embeddings(
    db_path: Path,
    *,
    expected_model_id: str | None = None,
    expected_model_version: str | None = None,
    expected_dimensions: int | None = None,
) -> tuple[Any, Dict[str, Dict[str, Any]]]:
    """从现有 SQLite 索引只读提取与当前模型兼容的静态图片视觉向量（rebuild 前安全复刻）。"""
    if not db_path.is_file():
        return None, {}
    from gw.core.sqlite_vec_engine import SQLiteVecEngine

    try:
        with SQLiteVecEngine(db_path) as old_engine:
            if not old_engine.vector_enabled:
                return None, {}
            old_meta = old_engine.index_metadata()
            if old_meta is None or not _shot_embedding_model_compatible(
                old_meta,
                model_id=expected_model_id,
                model_version=expected_model_version,
                dimensions=expected_dimensions,
            ):
                return None, {}
            exported = old_engine.export_image_embeddings(
                expected_model_id=expected_model_id,
                expected_model_version=expected_model_version,
                expected_dimensions=expected_dimensions,
            )
    except Exception:
        return None, {}
    by_asset = {entry["asset_id"]: entry for entry in exported}
    if not by_asset:
        return None, {}
    return old_meta, by_asset


def rebuild_search_index(
    *, frame_decoder: Any = None, sync_vectors: bool = True
) -> Dict[str, Any]:
    """从 JSON 注册表真源完整重建本地检索索引（MVP1-AC10 重建钩子）。

    只读注册表，不改写、不删除任何资产或源文件；索引固定落在三态 data 根
    （MVP1-AC1），先写 .part 临时文件再原子替换，失败清理临时文件并保留旧索引。
    若旧库存在内容哈希与模型未变的镜头帧向量与图片向量，先无推理复刻进新索引；
    ``sync_vectors=False`` 时不阻塞于同期抽帧与 CLIP 推理。
    """
    raw = state().read()
    tags_map = raw.get("tags") if isinstance(raw.get("tags"), dict) else None
    assets = [a for a in raw["assets"].values() if isinstance(a, dict) and _visible(a)]
    documents = []
    docs_by_id: Dict[str, Dict[str, str]] = {}
    for asset in assets:
        document = _asset_search_document(asset, tags_map)
        if document is not None:
            documents.append(document)
            docs_by_id[document["asset_id"]] = document
    shot_rows: List[Dict[str, Any]] = []
    skipped_segments = 0
    for asset in assets:
        rows, skipped = _asset_shot_rows(asset)
        shot_rows.extend(rows)
        skipped_segments += skipped

    from gw.asset_registry.embedder import DEFAULT_MODEL_ID, LocalMultimodalEmbedder
    from gw.core.sqlite_vec_engine import SQLiteVecEngine

    db_path = storage.data_root() / ASSET_SEARCH_INDEX_FILENAME
    db_path.parent.mkdir(parents=True, exist_ok=True)
    part_path = db_path.with_name(db_path.stem + ".part" + db_path.suffix)
    if part_path.exists():
        part_path.unlink()

    vector_track_active = shot_vector_enabled() and shot_vector_model_status()["ready"]
    expected_model_id = DEFAULT_MODEL_ID if vector_track_active else None
    expected_model_version = None
    expected_dimensions = None
    if vector_track_active:
        resolver = LocalMultimodalEmbedder(
            DEFAULT_MODEL_ID, data_root=storage.data_root()
        )
        _, resolved_version, resolved_dims = _resolve_encoder_target(resolver)
        expected_model_version = resolved_version
        expected_dimensions = resolved_dims
    old_meta, reused_embeddings = _load_reusable_shot_embeddings(
        db_path,
        expected_model_id=expected_model_id,
        expected_model_version=expected_model_version,
        expected_dimensions=expected_dimensions,
    )
    old_img_meta, reused_image_embeddings = _load_reusable_image_embeddings(
        db_path,
        expected_model_id=expected_model_id,
        expected_model_version=expected_model_version,
        expected_dimensions=expected_dimensions,
    )
    effective_old_meta = old_meta or old_img_meta
    engine_kwargs: Dict[str, Any] = {}
    if (
        effective_old_meta is not None
        and (reused_embeddings or reused_image_embeddings)
        and int(effective_old_meta.dimensions) > 0
    ):
        engine_kwargs["dimensions"] = int(effective_old_meta.dimensions)

    try:
        with SQLiteVecEngine(part_path, **engine_kwargs) as engine:
            engine.batch_upsert_documents(documents)
            if shot_rows:
                engine.batch_upsert_shots(shot_rows)
            copied_shots = 0
            if reused_embeddings and engine.vector_enabled:
                for row in shot_rows:
                    key = (str(row["asset_id"]), int(row["shot_index"]), str(row["content_hash"]))
                    samples = reused_embeddings.get(key)
                    if samples and engine.replace_shot_embeddings(
                        asset_id=key[0],
                        shot_index=key[1],
                        content_hash=key[2],
                        samples=samples,
                    ):
                        copied_shots += 1
            copied_images = 0
            if reused_image_embeddings and engine.vector_enabled:
                rows_to_restore = []
                for asset_id, entry in reused_image_embeddings.items():
                    doc = docs_by_id.get(asset_id)
                    if doc is None:
                        continue
                    rows_to_restore.append(
                        {
                            "asset_id": asset_id,
                            "title": doc["title"],
                            "content": doc["content"],
                            "content_hash": entry["content_hash"],
                            "embedding": entry["embedding"],
                        }
                    )
                if rows_to_restore:
                    copied_images = engine.upsert_image_embeddings(rows_to_restore)
            if (copied_shots or copied_images) and effective_old_meta is not None:
                engine.set_index_metadata(
                    model_id=effective_old_meta.model_id,
                    model_version=effective_old_meta.model_version,
                    dimensions=engine.dimensions,
                    quantization="float32" if engine.vector_enabled else None,
                )
            else:
                engine.set_index_metadata(
                    model_id=None,
                    model_version=None,
                    dimensions=engine.dimensions,
                    quantization="float32" if engine.vector_enabled else None,
                )
            if sync_vectors and vector_track_active:
                shot_embedder = LocalMultimodalEmbedder(
                    DEFAULT_MODEL_ID, data_root=storage.data_root()
                )
                try:
                    if frame_decoder is not None:
                        for asset in assets:
                            try:
                                refresh_asset_shot_vectors(
                                    engine,
                                    asset,
                                    embedder=shot_embedder,
                                    frame_decoder=frame_decoder,
                                )
                            except Exception as exc:
                                _LOGGER.warning(
                                    "重建镜头向量降级，基础索引已保留：%s",
                                    type(exc).__name__,
                                )
                    try:
                        refresh_asset_image_vectors(
                            engine,
                            assets,
                            embedder=shot_embedder,
                            tags_map=tags_map,
                        )
                    except Exception as exc:
                        _LOGGER.warning(
                            "重建图片视觉向量降级，基础索引已保留：%s",
                            type(exc).__name__,
                        )
                finally:
                    closer = getattr(shot_embedder, "close", None)
                    if callable(closer):
                        closer()
        os.replace(part_path, db_path)
    except Exception:
        try:
            part_path.unlink()
        except OSError:
            pass
        raise
    return {
        "documents": len(documents),
        "shots": len(shot_rows),
        "skipped_segments": skipped_segments,
        "path": str(db_path),
        "data_status": DATA_STATUS_OK,
    }


def search_index_status() -> Dict[str, Any]:
    """只读检索索引状态：文件位置、文档/镜头行数与索引元数据。"""
    from gw.core.sqlite_vec_engine import SQLiteVecEngine

    db_path = storage.data_root() / ASSET_SEARCH_INDEX_FILENAME
    if not db_path.is_file():
        return {"path": str(db_path), "exists": False, "documents": 0, "shots": 0,
                "metadata": None, "data_status": DATA_STATUS_OK}
    with SQLiteVecEngine(db_path) as engine:
        metadata = engine.index_metadata()
        return {
            "path": str(db_path),
            "exists": True,
            "documents": engine.document_count(),
            "shots": engine.shot_count(),
            "metadata": None if metadata is None else {
                "model_id": metadata.model_id,
                "model_version": metadata.model_version,
                "dimensions": metadata.dimensions,
                "quantization": metadata.quantization,
            },
            "data_status": DATA_STATUS_OK,
        }


# ---------------------------------------------------------------------------
# 配置：团队偏好 / 功能开关 / 索引自动化
# ---------------------------------------------------------------------------

def team_preferences() -> Dict[str, Any]:
    raw = state().read()
    return {"preferences": dict(raw["team_preferences"]), "revision": raw["revision"],
            "data_status": DATA_STATUS_OK, "data_gaps": []}


def update_team_preferences(payload: Dict[str, Any]) -> Dict[str, Any]:
    def mutate(raw: Dict[str, Any]) -> Any:
        prefs = raw["team_preferences"]
        _cas(raw, payload.get("expected_version"))
        for key in ("team_id", "default_library_id", "default_folder_id", "view", "sort"):
            if key in payload and payload[key] is not None:
                prefs[key] = payload[key]
        prefs["version"] = int(prefs.get("version", 1)) + 1
        revision = _bump(raw)
        return {"preferences": dict(prefs), "revision": revision, "data_status": DATA_STATUS_OK}
    return state().mutate(mutate)


def update_feature(feature_id: str, enabled: bool) -> Dict[str, Any]:
    def mutate(raw: Dict[str, Any]) -> Any:
        if feature_id not in raw["features"]:
            raise CleanroomException(404, "FEATURE_NOT_FOUND", "能力 %s 不存在" % feature_id)
        raw["features"][feature_id] = bool(enabled)
        revision = _bump(raw)
        return {"feature_id": feature_id, "enabled": bool(enabled),
                "revision": revision, "data_status": DATA_STATUS_OK}
    return state().mutate(mutate)


def update_index_automation(enabled: Optional[bool], interval_minutes: Optional[int],
                            expected_version: Optional[int]) -> Dict[str, Any]:
    def mutate(raw: Dict[str, Any]) -> Any:
        cfg = raw["index_automation"]
        _cas(raw, expected_version)
        if enabled is not None:
            cfg["enabled"] = bool(enabled)
        if interval_minutes is not None:
            if int(interval_minutes) < 1:
                raise CleanroomException(400, "INVALID_REQUEST", "interval_minutes 必须为正整数")
            cfg["interval_minutes"] = int(interval_minutes)
        cfg["version"] = int(cfg.get("version", 1)) + 1
        revision = _bump(raw)
        return {"index_automation": dict(cfg), "revision": revision, "data_status": DATA_STATUS_OK}
    return state().mutate(mutate)


def features_snapshot() -> Dict[str, Any]:
    raw = readonly_registry_snapshot()
    return {"features": dict(raw["features"]), "index_automation": dict(raw["index_automation"]),
            "revision": raw["revision"], "data_status": DATA_STATUS_OK, "data_gaps": []}


# ---------------------------------------------------------------------------
# 远程素材（真实 HTTP 探测，失败如实降级，不编造）
# ---------------------------------------------------------------------------

SSRF_DENY_PREFIXES = (
    "http://169.254.", "http://10.", "http://192.168.", "http://172.16.", "http://172.17.",
    "http://172.18.", "http://172.19.", "http://172.2", "http://172.30.", "http://172.31.",
    "http://0.", "file:", "ftp:", "gopher:",
)


def _guard_url(url: str) -> str:
    """按解析后的主机与解析地址检查，禁止用字符串前缀冒充回环地址。"""
    from urllib.parse import urlsplit
    from gw.settings.probes import guard_provider_url
    try:
        parsed = urlsplit(str(url or "").strip())
        if parsed.username is not None or parsed.password is not None:
            raise CleanroomException(400, "INVALID_URL", "素材地址不得包含凭据")
        parsed.port
    except ValueError:
        raise CleanroomException(400, "INVALID_URL", "素材地址格式无效") from None
    return guard_provider_url(url)


def create_remote_asset(url: str, name: str, expected_version: Optional[int]) -> Dict[str, Any]:
    """真实 HTTP HEAD 探测远程素材；失败如实记录 degraded，不编造元数据。"""
    import httpx

    target = _guard_url(url)
    content_type = None
    size_bytes = None
    gaps: List[str] = []
    try:
        with httpx.Client(timeout=8.0, follow_redirects=False, trust_env=False) as client:
            response = client.head(target)
        if response.status_code >= 300:
            gaps.append("remote_head_status_%d" % response.status_code)
        else:
            content_type = response.headers.get("content-type")
            length = response.headers.get("content-length")
            size_bytes = int(length) if length and length.isdigit() else None
    except Exception:
        gaps.append("remote_probe_failed")

    def mutate(raw: Dict[str, Any]) -> Any:
        _cas(raw, expected_version)
        asset_id = _seq(raw, "rma_", raw["remote_assets"].keys())
        record = {"asset_id": asset_id, "name": (name or Path(target).name or "远程素材").strip(),
                  "url": target, "content_type": content_type, "size_bytes": size_bytes,
                  "created_at": storage.now_iso(),
                  "data_status": DATA_STATUS_OK if not gaps else "degraded", "data_gaps": gaps}
        raw["remote_assets"][asset_id] = record
        revision = _bump(raw)
        return {"remote_asset": dict(record), "revision": revision,
                "data_status": record["data_status"], "data_gaps": gaps}
    return state().mutate(mutate)


def list_remote_assets() -> Dict[str, Any]:
    raw = state().read()
    items = [dict(v) for v in sorted(raw["remote_assets"].values(), key=lambda x: x["asset_id"])]
    return {"remote_assets": items, "revision": raw["revision"],
            "data_status": DATA_STATUS_OK if items else "empty", "data_gaps": []}


def delete_remote_asset(asset_id: str) -> Dict[str, Any]:
    def mutate(raw: Dict[str, Any]) -> Any:
        if asset_id not in raw["remote_assets"]:
            raise CleanroomException(404, "REMOTE_ASSET_NOT_FOUND", "远程素材不存在")
        del raw["remote_assets"][asset_id]
        revision = _bump(raw)
        return {"asset_id": asset_id, "deleted": True, "revision": revision, "data_status": DATA_STATUS_OK}
    return state().mutate(mutate)


# ---------------------------------------------------------------------------
# 工作区任务
# ---------------------------------------------------------------------------

WORKSPACE_JOB_STATES = {"cancel": "cancelled", "retry": "queued", "pause": "paused", "resume": "running"}


def operate_workspace_job(job_id: str, action: str) -> Dict[str, Any]:
    """真实切换工作区任务状态；未登记的 job_id 一律 404，不伪造任务。"""
    if action not in WORKSPACE_JOB_STATES:
        raise CleanroomException(400, "INVALID_ACTION", "不支持的操作：%s" % action)
    def mutate(raw: Dict[str, Any]) -> Any:
        job = raw.setdefault("workspace_jobs", {}).get(job_id)
        if job is None:
            raise CleanroomException(404, "WORKSPACE_JOB_NOT_FOUND", "工作区任务不存在")
        job["state"] = WORKSPACE_JOB_STATES[action]
        job["updated_at"] = storage.now_iso()
        revision = _bump(raw)
        return {"job_id": job_id, "action": action, "state": job["state"],
                "revision": revision, "data_status": DATA_STATUS_OK}
    return state().mutate(mutate)


# ---------------------------------------------------------------------------
# 导出 PDF（纯标准库，合法字节流）
# ---------------------------------------------------------------------------

def export_pdf_bundle(asset_ids: List[str]) -> Tuple[bytes, int]:
    """使用单一快照导出，重复ID去重；未知资产使整请求404，不伪报导出数。"""
    from gw.core.text_pdf import build_text_pdf
    raw = state().read()
    selected = list(dict.fromkeys(asset_ids))
    records = [_require(raw, asset_id) for asset_id in selected]
    lines = ["%s | %s | %s" % (item["asset_id"], item["name"], item.get("kind", "-")) for item in records]
    text = "\n".join(lines) if lines else "（没有可导出的资产）"
    return build_text_pdf(text), len(records)


def export_pdf(asset_ids: List[str]) -> bytes:
    return export_pdf_bundle(asset_ids)[0]

# ---------------------------------------------------------------------------
# Phase 12 路由对齐补充（A2）
# ---------------------------------------------------------------------------

STORAGE_DOMAIN_PROJECT_OWNED = "project_owned"
STORAGE_DOMAIN_SHARED_POOL = "shared_pool"


def _collect_asset_project_ids(records: Iterable[Dict[str, Any]]) -> List[str]:
    """收集资产记录关联的所有去重 project_id（QIN-761 清单同步用）。"""
    pids: List[str] = []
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


def _lookup_project_manifest_meta(project_id: str) -> Dict[str, Any]:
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


def _safe_shared_manifest_relpath(raw_rel: Any) -> Optional[str]:
    """清洗公共资产只读引用的相对路径；若含绝对路径或越界段则置空，防止泄露宿主机路径。"""
    text = str(raw_rel or "").strip().replace("\\", "/")
    if not text:
        return None
    try:
        return storage._validate_manifest_shared_relpath(text)
    except CleanroomException:
        return None


def sync_project_manifest(
    project_id: str,
    *,
    project_name: Optional[str] = None,
    workspace_dir: Optional[str] = None,
    workspace_mode: Optional[str] = None,
    strict_missing_workspace: bool = False,
) -> Optional[Path]:
    """在同项目命名空间锁内同步重建并原子落盘 `project.manifest.json`（QIN-761）。"""
    pid = str(project_id or "").strip()
    if not pid:
        return None
    with storage.namespace_lock(f"project_manifest:{pid}"):
        project_meta = _lookup_project_manifest_meta(pid)
        resolved_name = (
            str(project_name or "").strip()
            or str(project_meta.get("name") or "").strip()
            or pid
        )
        bound_dir = workspace_dir if workspace_dir is not None else (
            str(project_meta.get("workspace_dir") or "").strip() or None
        )
        bound_mode = workspace_mode if workspace_mode is not None else (
            str(project_meta.get("workspace_mode") or "").strip() or None
        )
        try:
            workspace_root = storage.resolve_project_workspace_dir(
                pid,
                resolved_name,
                bucket=None,
                create=False,
                workspace_dir=bound_dir,
                workspace_mode=bound_mode,
            )
        except CleanroomException:
            if strict_missing_workspace:
                raise
            return None
        if not workspace_root.is_dir():
            if strict_missing_workspace:
                raise CleanroomException(
                    503,
                    "PROJECT_WORKSPACE_UNAVAILABLE",
                    "项目工作区目录不存在，无法写入项目清单",
                )
            return None

        raw = readonly_registry_snapshot()
        owned_assets: List[Dict[str, Any]] = []
        shared_references: List[Dict[str, Any]] = []
        for aid, asset in (raw.get("assets") or {}).items():
            if not isinstance(asset, dict):
                continue
            primary_pid = str(asset.get("project_id") or "").strip()
            pid_list = [str(p or "").strip() for p in (asset.get("project_ids") or [])]
            if primary_pid != pid and pid not in pid_list:
                continue
            meta = asset.get("metadata") if isinstance(asset.get("metadata"), dict) else {}
            path_root_type = str(
                asset.get("path_root_type") or meta.get("path_root_type") or ""
            ).strip()
            workspace_relpath = str(
                asset.get("workspace_relpath") or meta.get("workspace_relpath") or ""
            ).strip()
            display = str(asset.get("display_path") or "").replace("\\", "/")
            is_project_owned = (
                path_root_type == storage.PATH_ROOT_TYPE_PROJECT_WORKSPACE
                or str(asset.get("storage_domain") or "") == STORAGE_DOMAIN_PROJECT_OWNED
                or display.startswith(f"{storage.PROJECT_MEDIA_PREFIX}/")
            )
            if is_project_owned:
                rel_candidate = workspace_relpath or display
                try:
                    normalized_rel = storage.extract_project_workspace_relpath(rel_candidate)
                except CleanroomException:
                    continue
                bucket_name = normalized_rel.split("/")[0]
                parts = normalized_rel.split("/")
                inferred_episode = (
                    parts[1]
                    if len(parts) == 3
                    and not (bucket_name == "02_references" and parts[1] == "collected")
                    else None
                )
                episode_code = str(meta.get("episode_code") or "").strip() or inferred_episode
                owned_assets.append(
                    {
                        "asset_id": str(asset.get("asset_id") or aid),
                        "name": str(asset.get("name") or parts[-1]),
                        "kind": str(asset.get("kind") or "unknown"),
                        "bucket": bucket_name,
                        "episode_code": episode_code,
                        "path_root_type": storage.PATH_ROOT_TYPE_PROJECT_WORKSPACE,
                        "relative_path": normalized_rel,
                        "size_bytes": asset.get("size_bytes"),
                        "sha256": asset.get("sha256"),
                        "updated_at": asset.get("updated_at") or asset.get("created_at"),
                    }
                )
            else:
                shared_references.append(
                    {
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
                    }
                )

        owned_assets.sort(key=lambda item: (item["relative_path"], item["asset_id"]))
        shared_references.sort(key=lambda item: item["asset_id"])
        manifest_payload: Dict[str, Any] = {
            "schema_version": storage.PROJECT_MANIFEST_SCHEMA_VERSION,
            "project_id": pid,
            "name": resolved_name,
            "updated_at": storage.now_iso(),
            "buckets": dict(storage.PROJECT_MANIFEST_BUCKETS),
            "owned_assets": owned_assets,
            "shared_references": shared_references,
        }
        return storage.write_project_manifest_atomic(
            workspace_root,
            manifest_payload,
            project_id=pid,
        )


def _sync_project_manifests_best_effort(project_ids: Iterable[str]) -> None:
    """对存在物理工作区的关联项目刷新 manifest；无物理目录的老项目/纯内存单测安全跳过。"""
    for pid in project_ids:
        clean = str(pid or "").strip()
        if not clean:
            continue
        sync_project_manifest(clean, strict_missing_workspace=False)


def collect_project_shared_reference_files(project_id: str) -> List[Dict[str, Any]]:
    """枚举项目显式引用的全局公共库素材，以严格只读方式核验源文件与 SHA-256（QIN-762）。

    PM 裁决：任一引用源文件缺失或不可读时 fail-closed 抛 404 EXTERNAL_REFERENCE_MISSING，
    绝不静默产出残缺归档包；绝不修改或移动公共库源文件。
    """
    import hashlib as _hashlib

    pid = str(project_id or "").strip()
    if not pid:
        raise CleanroomException(400, "INVALID_REQUEST", "project_id 不能为空")
    raw = readonly_registry_snapshot()
    collected: List[Dict[str, Any]] = []
    used_arc_names: set[str] = set()

    for aid, asset in sorted((raw.get("assets") or {}).items()):
        if not isinstance(asset, dict):
            continue
        primary_pid = str(asset.get("project_id") or "").strip()
        pid_list = [str(p or "").strip() for p in (asset.get("project_ids") or [])]
        if primary_pid != pid and pid not in pid_list:
            continue
        meta = asset.get("metadata") if isinstance(asset.get("metadata"), dict) else {}
        path_root_type = str(
            asset.get("path_root_type") or meta.get("path_root_type") or ""
        ).strip()
        display = str(asset.get("display_path") or "").replace("\\", "/")
        is_project_owned = (
            path_root_type == storage.PATH_ROOT_TYPE_PROJECT_WORKSPACE
            or str(asset.get("storage_domain") or "") == STORAGE_DOMAIN_PROJECT_OWNED
            or display.startswith(f"{storage.PROJECT_MEDIA_PREFIX}/")
        )
        if is_project_owned:
            continue

        resolved_src = _media_file_in_state(raw, aid)
        if resolved_src is None or not resolved_src.exists():
            raise CleanroomException(
                404,
                "EXTERNAL_REFERENCE_MISSING",
                f"外部公共库引用源文件缺失，无法完成收集归档：{asset.get('name') or aid}",
            )
        storage._assert_not_symlink_or_reparse(
            resolved_src,
            code="OUTPUT_PATH_NOT_ALLOWED",
            message=f"外部公共库引用不允许符号链接或重解析点：{aid}",
        )
        if not resolved_src.is_file():
            raise CleanroomException(
                404,
                "EXTERNAL_REFERENCE_MISSING",
                f"外部公共库引用源文件不可读取：{asset.get('name') or aid}",
            )

        digest = _hashlib.sha256()
        total_size = 0
        with open(resolved_src, "rb") as fh:
            for chunk in iter(lambda: fh.read(1024 * 1024), b""):
                digest.update(chunk)
                total_size += len(chunk)

        raw_name = str(asset.get("name") or resolved_src.name).strip() or resolved_src.name
        ext = Path(resolved_src.name).suffix or Path(raw_name).suffix or ".bin"
        safe_base = storage.sanitize_ascii_media_filename(
            f"ref_{aid}_{raw_name}",
            default_ext=ext,
        )
        candidate_rel = f"02_references/collected/{safe_base}"
        idx = 1
        while candidate_rel in used_arc_names:
            stem = Path(safe_base).stem
            suffix = Path(safe_base).suffix
            candidate_rel = f"02_references/collected/{stem}_{idx}{suffix}"
            idx += 1
        used_arc_names.add(candidate_rel)

        collected.append(
            {
                "asset_id": str(asset.get("asset_id") or aid),
                "name": raw_name,
                "kind": str(asset.get("kind") or "unknown"),
                "arc_relpath": candidate_rel,
                "source_path": resolved_src,
                "size_bytes": total_size,
                "sha256": digest.hexdigest(),
                "original_storage_domain": str(asset.get("storage_domain") or STORAGE_DOMAIN_SHARED_POOL),
            }
        )
    return collected


def import_project_manifest_assets(
    *,
    project_id: str,
    project_name: str,
    workspace_dir: Path,
    manifest: Dict[str, Any],
    original_project_id: Optional[str] = None,
) -> Dict[str, Any]:
    """将已拷入受管工作区的项目清单专有资产与收集副本重新登记到资产注册表（QIN-762）。

    PM 补强：
    - `on_conflict="new_id"` 时所有资产必须改绑为新 `project_id`、`project_ids=[new_project_id]`
      与新 `display_path="projects_root/<new_project_dir>/<workspace_relpath>"`。
    - `02_references/collected/` 下的收集副本一律登记为 `storage_domain="project_owned"`。
    """
    import hashlib as _hashlib

    pid = str(project_id or "").strip()
    pname = str(project_name or pid).strip() or pid
    ws_base = Path(workspace_dir).expanduser().resolve(strict=True)
    if not pid:
        raise CleanroomException(400, "INVALID_REQUEST", "project_id 不能为空")

    entries_to_register: List[Dict[str, Any]] = []
    registered_rels: set[str] = set()
    for raw_entry in manifest.get("owned_assets") or []:
        rel = storage.normalize_project_workspace_relpath(str(raw_entry.get("relative_path") or ""))
        if rel in registered_rels:
            continue
        target_file = ws_base.joinpath(*rel.split("/"))
        storage._assert_not_symlink_or_reparse(
            target_file,
            code="INVALID_PROJECT_MANIFEST",
            message=f"导入工作区资产缺失或含符号链接：{rel}",
        )
        if not target_file.is_file():
            raise CleanroomException(422, "INVALID_PROJECT_MANIFEST", f"导入工作区资产文件缺失：{rel}")
        registered_rels.add(rel)
        entries_to_register.append(
            {
                "preferred_asset_id": str(raw_entry.get("asset_id") or "").strip(),
                "name": str(raw_entry.get("name") or target_file.name).strip() or target_file.name,
                "kind": str(raw_entry.get("kind") or "unknown").strip() or "unknown",
                "workspace_relpath": rel,
                "file_path": target_file,
                "sha256": raw_entry.get("sha256"),
                "episode_code": raw_entry.get("episode_code"),
                "collected_reference": rel.startswith("02_references/collected/"),
            }
        )

    collected_dir = ws_base / "02_references" / "collected"
    if collected_dir.exists():
        storage._assert_not_symlink_or_reparse(
            collected_dir,
            code="INVALID_PROJECT_MANIFEST",
            message="收集引用目录不允许符号链接或重解析点",
        )
        if collected_dir.is_dir():
            for child in sorted(collected_dir.iterdir()):
                storage._assert_not_symlink_or_reparse(
                    child,
                    code="INVALID_PROJECT_MANIFEST",
                    message="收集引用文件不允许符号链接或重解析点",
                )
                if not child.is_file():
                    continue
                rel = storage.normalize_project_workspace_relpath(f"02_references/collected/{child.name}")
                if rel in registered_rels:
                    continue
                registered_rels.add(rel)
                entries_to_register.append(
                    {
                        "preferred_asset_id": "",
                        "name": child.name,
                        "kind": "image" if child.suffix.lower() in {".png", ".jpg", ".jpeg", ".webp", ".gif"} else (
                            "video" if child.suffix.lower() in {".mp4", ".mov", ".webm", ".mkv"} else (
                                "audio" if child.suffix.lower() in {".mp3", ".wav", ".flac", ".m4a"} else "document"
                            )
                        ),
                        "workspace_relpath": rel,
                        "file_path": child,
                        "sha256": None,
                        "episode_code": None,
                        "collected_reference": True,
                    }
                )

    id_remapped: Dict[str, str] = {}
    created_ids: List[str] = []

    def mutate(raw: Dict[str, Any]) -> Dict[str, Any]:
        assets_map = raw["assets"]
        new_docs: List[Dict[str, Any]] = []
        for entry in entries_to_register:
            rel = entry["workspace_relpath"]
            parts = rel.split("/")
            bucket = parts[0]
            is_collected = bool(entry["collected_reference"])
            ep_code = (
                None
                if is_collected
                else (
                    entry["episode_code"]
                    or (parts[1] if len(parts) == 3 and bucket in storage.EPISODE_SCOPED_BUCKETS else None)
                )
            )
            project_dir_name = ws_base.name
            stored_display = f"{storage.PROJECT_MEDIA_PREFIX}/{project_dir_name}/{rel}"
            fpath: Path = entry["file_path"]
            file_size = int(fpath.stat().st_size)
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

            meta: Dict[str, Any] = {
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
                asset_id,
                entry["name"],
                entry["kind"],
                size_bytes=file_size,
                tags=[],
                metadata=meta,
                project_id=pid,
                project_ids=[pid],
                display_path=stored_display,
                path_root_type=storage.PATH_ROOT_TYPE_PROJECT_WORKSPACE,
                workspace_relpath=rel,
                stored_name=None,
                storage_domain=STORAGE_DOMAIN_PROJECT_OWNED,
                sha256=str(sha),
                hash_mode="full",
            )
            assets_map[asset_id] = record
            raw["sequences"][asset_id] = True
            new_docs.append(dict(record))
            created_ids.append(asset_id)

        if new_docs:
            _upsert_asset_search_documents(new_docs)
            _bump(raw)
        return {
            "imported_count": len(created_ids),
            "asset_ids": list(created_ids),
            "id_remapped": dict(id_remapped),
        }

    result = state().mutate(mutate)
    try:
        sync_project_manifest(pid, project_name=pname, strict_missing_workspace=False)
    except Exception:
        created_asset_ids = list(result.get("asset_ids") or [])
        if created_asset_ids:
            def _rollback_imported_assets(raw: Dict[str, Any]) -> None:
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


def register_project_media_asset(
    *,
    project_id: str,
    bucket: str,
    display_path: str,
    name: str,
    kind: str,
    size_bytes: Optional[int] = None,
    sha256: Optional[str] = None,
    duration: Optional[float] = None,
    episode_code: Optional[str] = None,
    metadata: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    """在项目分桶产物真实落盘之后登记资产，强制校验文件存在且归属当前项目。

    失败关闭：文件尚未落盘或路径越出当前项目目录时拒绝写入资产注册表，不留悬空记录。
    QIN-761：同时持久化标准化 POSIX 相对路径 `workspace_relpath` 与
    `path_root_type="project_workspace"`，并原子同步 `project.manifest.json`。
    """
    pid = str(project_id or "").strip()
    if not pid:
        raise CleanroomException(400, "INVALID_REQUEST", "project_id 不能为空")
    if bucket not in storage.PROJECT_WORKSPACE_BUCKETS:
        raise CleanroomException(400, "INVALID_PROJECT_BUCKET", f"非法的项目阶段子目录：{bucket}")
    normalized_display = str(display_path or "").replace("\\", "/")
    workspace_relpath = storage.extract_project_workspace_relpath(normalized_display)
    if workspace_relpath.split("/")[0] != bucket:
        raise CleanroomException(
            403,
            "OUTPUT_PATH_NOT_ALLOWED",
            "项目产物相对路径与声明的阶段子目录不一致",
        )
    if normalized_display.startswith(f"{storage.PROJECT_MEDIA_PREFIX}/"):
        resolved = storage.resolve_project_media_path(
            normalized_display,
            must_exist=True,
            expected_project_id=pid,
        )
        stored_display_path = normalized_display
    else:
        resolved = storage.resolve_project_workspace_relative_path(
            pid,
            workspace_relpath,
            must_exist=True,
        )
        rel_parts = workspace_relpath.split("/")
        inferred_ep = rel_parts[1] if len(rel_parts) == 3 else episode_code
        project_meta = _lookup_project_manifest_meta(pid)
        project_name = str(project_meta.get("name") or pid)
        stored_display_path = storage.format_project_media_relative_path(
            pid,
            project_name,
            bucket,
            rel_parts[-1],
            episode_code=inferred_ep,
        )
    actual_size = int(size_bytes) if size_bytes is not None else int(resolved.stat().st_size)
    safe_ep = (
        storage.sanitize_episode_subdir(episode_code)
        if (episode_code and bucket in storage.EPISODE_SCOPED_BUCKETS)
        else (workspace_relpath.split("/")[1] if len(workspace_relpath.split("/")) == 3 else None)
    )
    meta = dict(metadata or {})
    meta["storage_domain"] = STORAGE_DOMAIN_PROJECT_OWNED
    meta["project_bucket"] = bucket
    meta["path_root_type"] = storage.PATH_ROOT_TYPE_PROJECT_WORKSPACE
    meta["workspace_relpath"] = workspace_relpath
    if safe_ep:
        meta["episode_code"] = safe_ep

    def mutate(raw: Dict[str, Any]) -> Dict[str, Any]:
        asset_id = _seq(raw, "ast_", raw["assets"].keys())
        extra: Dict[str, Any] = {
            "size_bytes": actual_size,
            "tags": [],
            "metadata": meta,
            "project_id": pid,
            "project_ids": [pid],
            "display_path": stored_display_path,
            "path_root_type": storage.PATH_ROOT_TYPE_PROJECT_WORKSPACE,
            "workspace_relpath": workspace_relpath,
            "stored_name": None,
            "storage_domain": STORAGE_DOMAIN_PROJECT_OWNED,
        }
        if sha256:
            extra["sha256"] = str(sha256)
            extra["hash_mode"] = "full"
        if duration is not None:
            extra["duration"] = duration
        record = _plain_asset(asset_id, str(name or resolved.name).strip() or resolved.name, kind or "unknown", **extra)
        raw["assets"][asset_id] = record
        raw["sequences"][asset_id] = True
        _upsert_asset_search_documents([dict(record)])
        _bump(raw)
        return dict(record)

    created_record = state().mutate(mutate)
    sync_project_manifest(pid, strict_missing_workspace=False)
    return created_record


def _resolve_display(
    display: str,
    *,
    root_id: Optional[str] = None,
    expected_project_dir: Optional[str] = None,
    expected_project_id: Optional[str] = None,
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
        # 上传素材与受管产物（如 QIN-581 的 LUT 渲染结果）都落在产物命名空间。
        return storage.resolve_output_path(normalized)
    roots = storage.allowed_roots()
    if not roots:
        raise CleanroomException(403, "LOCAL_FILE_ACCESS_NOT_ADMITTED",
                                 "本机文件访问未获准入（未配置允许根目录）")
    candidate = Path(display)
    return storage.resolve_within_roots(str(candidate), root_id=root_id)


def _confirmed_alias_media_path(
    storage_root_id: str, root_id: str, canonical_relpath: str
) -> Optional[Path]:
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


def _stored_name_media_path(stored_name: str) -> Optional[Path]:
    """上传素材（仅登记 stored_name）的受管回读路径（QIN-550）。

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


def _media_file_in_state(raw: dict, asset_id: str, version_id: Optional[str] = None) -> Optional[Path]:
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
        # 上传素材（QIN-550）：display_path 为空时回退受管 registry_uploads 内的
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


def media_file(asset_id: str, version_id: Optional[str] = None) -> Optional[Path]:
    """返回素材/版本对应的真实本地文件；没有登记或文件缺失时返回 None。"""
    return _media_file_in_state(readonly_registry_snapshot(), asset_id, version_id)


def media_files(asset_ids: Iterable[str]) -> Dict[str, Path]:
    """批量解析素材文件：只加载一次注册表快照。

    全库预览预热是「几百上千项、每项都要源文件路径」的场景，逐项调
    ``media_file`` 会把 800KB 的 asset_registry.json 反复解析，成为并发出图的
    唯一    串行瓶颈。解析口径完全复用 ``_media_file_in_state``，不另写一套。
    """
    raw = readonly_registry_snapshot()
    resolved: Dict[str, Path] = {}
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


def preview_asset_paths() -> Dict[str, Path]:
    """预热范围的素材文件：一次读注册表同时产出枚举与路径。

    全库预热原先要读两遍 800KB 的 ``asset_registry.json``（先枚举 ``preview_asset_ids``
    再批量解析 ``media_files``），合并后省掉一次完整解析；口径与 ``preview_asset_ids``
    完全一致（可见、未归档、非 removed），不另设一套过滤。
    """
    raw = readonly_registry_snapshot()
    from gw.core.asset_visibility import asset_visible

    removed_ids = _removed_root_ids()
    resolved: Dict[str, Path] = {}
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

    落盘名一律 ASCII 且无空格（QIN-550 / SKILL 4.5 物理落盘零非 ASCII）：stem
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
    return target_dir / ("%s_%s" % (asset_id, safe))


def _safe_user_lut_disk_name(display_name: str, suffix_num: int = 0) -> str:
    """生成仅含 ASCII 安全字符的 user-lut 落盘文件名，保留 .cube 扩展名。"""
    stem = display_name[:-5] if display_name.lower().endswith(".cube") else display_name
    clean_stem = "".join(
        ch for ch in stem if ch.isascii() and (ch.isalnum() or ch in "-_")
    ).strip("-_") or "lut"
    if len(clean_stem) > 72:
        clean_stem = clean_stem[:72]
    if suffix_num > 0:
        return f"{clean_stem}_{suffix_num}.cube"
    return f"{clean_stem}.cube"


def _durable_lut_write(path: Path, data: bytes) -> None:
    with path.open("wb") as handle:
        handle.write(data)
        handle.flush()
        os.fsync(handle.fileno())


def _recover_user_lut_import(data_root: Optional[Path] = None) -> None:
    from gw.asset_registry import builtin_luts

    base_root = Path(data_root) if data_root is not None else storage.data_root()
    root = base_root / "registry_uploads" / builtin_luts.USER_LUT_UPLOAD_SUBDIR
    journal = root / ".lut-import.json"
    if not journal.is_file():
        return
    with storage.namespace_lock(NS_REGISTRY):
        if not journal.is_file():
            return
        intent = json.loads(journal.read_text(encoding="utf-8"))
        disk_name = intent["target"]
        if Path(disk_name).name != disk_name or not disk_name.endswith(".cube"):
            raise ValueError("LUT 导入恢复记录的目标文件名无效")
        backup = root / ".lut-import.backup"
        stage = root / ".lut-import.tmp"
        # QIN-722：SQLite 激活时只读 lut_import_commit section，不加载全量旧 JSON。
        # 此处位于 state() 之前，直接探测库/读 section，避免递归调用 state()。
        db_path = registry_store.db_path_for_registry(
            storage.file_for(NS_REGISTRY)
        )
        if registry_store.read_change_seq(db_path) is not None:
            sections = registry_store.read_sections(db_path, ("lut_import_commit",))
            registry: Optional[Dict[str, Any]] = {
                "lut_import_commit": sections.get("lut_import_commit")
            }
            ok = True
        else:
            registry, ok = storage.load_with_status(NS_REGISTRY, None)
        if not ok:
            raise OSError("无法读取注册表以恢复 LUT 导入")
        if (registry or {}).get("lut_import_commit") != intent["id"]:
            target = root / disk_name
            if intent["had_target"]:
                previous = backup.read_bytes()
                if not target.is_file() or target.read_bytes() != previous:
                    _durable_lut_write(stage, previous)
                    os.replace(stage, target)
            else:
                target.unlink(missing_ok=True)
        journal.unlink()
        stage.unlink(missing_ok=True)
        backup.unlink(missing_ok=True)


def import_user_lut_bytes(
    filename: str,
    data: bytes,
    *,
    conflict_resolution: str = "ask",
    client_request_id: Optional[str] = None,
) -> Dict[str, Any]:
    # 名称选择、文件发布与注册表提交共用注册表锁。
    with storage.namespace_lock(NS_REGISTRY):
        return _import_user_lut_bytes_locked(
            filename, data, conflict_resolution=conflict_resolution,
            client_request_id=client_request_id,
        )


def _import_user_lut_bytes_locked(
    filename: str,
    data: bytes,
    *,
    conflict_resolution: str = "ask",
    client_request_id: Optional[str] = None,
) -> Dict[str, Any]:
    """把合法 .cube 上传并登记到系统默认 LUT 目录下的 user-lut 子目录。

    支持：
    - 路径穿越与严格 .cube 校验（复用 parse_lut_cube_bytes）；
    - 同名冲突策略：ask/reject (409 LUT_NAME_CONFLICT)、rename、overwrite；
    - client_request_id 幂等去重；
    - 临时文件原子写入与失败回滚，避免半写入。
    """
    from gw.asset_registry import builtin_luts
    from gw.asset_registry.lut_cube import LutCubeError, parse_lut_cube_bytes

    raw_name = str(filename or "").strip()
    if (
        not raw_name
        or "/" in raw_name
        or "\\" in raw_name
        or ".." in raw_name
        or any(ord(ch) < 32 for ch in raw_name)
    ):
        raise CleanroomException(400, "INVALID_LUT_PATH", "LUT 文件名非法")
    if not raw_name.lower().endswith(".cube"):
        raise CleanroomException(400, "INVALID_LUT_FORMAT", "仅支持导入 .cube 格式 LUT")
    if not data:
        raise CleanroomException(400, "INVALID_REQUEST", "上传文件为空")
    try:
        lut_meta = parse_lut_cube_bytes(data)
    except LutCubeError as exc:
        status_code = 413 if exc.code == "LUT_CUBE_TOO_LARGE" else 400
        raise CleanroomException(status_code, exc.code, str(exc)) from exc

    resolution = str(conflict_resolution or "ask").strip().lower()
    if resolution not in {"ask", "reject", "rename", "overwrite"}:
        raise CleanroomException(400, "INVALID_REQUEST", "不支持的冲突处理策略")

    lut_dir = builtin_luts.user_lut_dir()
    lut_dir.mkdir(parents=True, exist_ok=True)

    registry = state()
    snapshot = registry.read()
    token = str(client_request_id or "").strip()
    fingerprint = hashlib.sha256(data).hexdigest()
    if token:
        existing_id = (snapshot.get("lut_import_tokens") or {}).get(token)
        if existing_id:
            saved = (snapshot.get("lut_import_fingerprints") or {}).get(token)
            if saved != {"filename": raw_name, "sha256": fingerprint}:
                raise CleanroomException(409, "LUT_REQUEST_ID_CONFLICT", "请求 ID 已用于不同的导入")
            if existing_id not in (snapshot.get("assets") or {}):
                raise CleanroomException(409, "LUT_REQUEST_ID_STALE", "原导入资产已不存在")
            asset = get_asset(existing_id)
            current_name = str(asset.get("display_path") or "").rsplit("/", 1)[-1]
            current_path = lut_dir / current_name
            if not current_path.is_file() or hashlib.sha256(current_path.read_bytes()).hexdigest() != fingerprint:
                raise CleanroomException(409, "LUT_REQUEST_ID_STALE", "原导入文件已变更或不存在")
            return {
                "asset": asset,
                "assets": [asset],
                "asset_ids": [existing_id],
                "deduplicated": True,
                "revision": snapshot["revision"],
                "data_status": DATA_STATUS_OK,
                "data_gaps": [],
            }

    display_name = raw_name
    stem = display_name[:-5]
    active_user_luts = [
        item for item in (snapshot.get("assets") or {}).values()
        if isinstance(item, dict)
        and builtin_luts.is_user_lut_display_path(item.get("display_path"))
    ]
    conflict_item = next(
        (
            item for item in active_user_luts
            if str(item.get("name") or "").casefold() == display_name.casefold()
        ),
        None,
    )
    disk_name = _safe_user_lut_disk_name(display_name)
    disk_conflict = (lut_dir / disk_name).exists() and conflict_item is None

    if conflict_item is not None or disk_conflict:
        if disk_conflict and resolution == "overwrite":
            raise CleanroomException(409, "LUT_NAME_CONFLICT", "目标文件未登记，不能覆盖")
        if resolution in {"ask", "reject"}:
            raise CleanroomException(
                409,
                "LUT_NAME_CONFLICT",
                f"已存在同名 LUT：{display_name}",
                extra={
                    "filename": display_name,
                    "existing_asset_id": conflict_item.get("asset_id") if conflict_item else None,
                },
                expose_extra_fields={"filename", "existing_asset_id"},
            )
        if resolution == "rename":
            existing_names = {str(item.get("name") or "").casefold() for item in active_user_luts}
            idx = 1
            while True:
                candidate_name = f"{stem} ({idx}).cube"
                candidate_disk = _safe_user_lut_disk_name(display_name, suffix_num=idx)
                if candidate_name.casefold() not in existing_names and not (lut_dir / candidate_disk).exists():
                    display_name = candidate_name
                    disk_name = candidate_disk
                    conflict_item = None
                    break
                idx += 1
        elif resolution == "overwrite" and conflict_item is not None:
            existing_display = str(conflict_item.get("display_path") or "")
            if existing_display.startswith(f"registry_uploads/{builtin_luts.USER_LUT_UPLOAD_SUBDIR}/"):
                disk_name = existing_display.rsplit("/", 1)[-1]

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

    def mutate(raw: Dict[str, Any]) -> Any:
        assets = raw.setdefault("assets", {})
        if resolution == "overwrite" and conflict_item is not None and conflict_item.get("asset_id") in assets:
            aid = str(conflict_item["asset_id"])
            item = assets[aid]
            item["name"] = display_name
            item["display_path"] = f"registry_uploads/{builtin_luts.USER_LUT_UPLOAD_SUBDIR}/{disk_name}"
            item["size_bytes"] = len(data)
            metadata = item.get("metadata") or {}
            item["metadata"] = {
                **metadata,
                **metadata_payload,
                "lut": {**(metadata.get("lut") or {}), **metadata_payload["lut"]},
            }
            item["version"] = int(item.get("version", 1)) + 1
            item["updated_at"] = now
        else:
            aid = _seq(raw, "ast_", assets.keys())
            assets[aid] = {
                "id": aid,
                "asset_id": aid,
                "name": display_name,
                "kind": "lut",
                "archived": False,
                "version": 1,
                "created_at": now,
                "updated_at": now,
                "tags": [],
                "relations": [],
                "display_path": f"registry_uploads/{builtin_luts.USER_LUT_UPLOAD_SUBDIR}/{disk_name}",
                "size_bytes": len(data),
                "metadata": metadata_payload,
            }
        if token:
            raw.setdefault("lut_import_tokens", {})[token] = aid
            raw.setdefault("lut_import_fingerprints", {})[token] = {
                "filename": raw_name, "sha256": fingerprint,
            }
        raw["lut_import_commit"] = transaction_id
        revision = _bump(raw)
        return {"asset_id": aid, "revision": revision, "deduplicated": False}

    try:
        had_target = target.exists()
        if had_target:
            _durable_lut_write(backup, target.read_bytes())
        _durable_lut_write(tmp_path, data)
        # 先持久化恢复记录，重启后根据注册表提交标记判断保留还是回滚。
        intent = {"id": transaction_id, "target": disk_name, "had_target": had_target}
        _durable_lut_write(journal_stage, json.dumps(intent).encode("utf-8"))
        os.replace(journal_stage, journal)
        os.replace(tmp_path, target)
        tx = registry.mutate(mutate)
    finally:
        # 进程中断时 finally 不会执行，读取注册表时走同一恢复入口。
        _recover_user_lut_import()
        if not journal.exists():
            for path in (tmp_path, backup, journal_stage):
                path.unlink(missing_ok=True)

    asset = get_asset(tx["asset_id"])
    return {
        "asset": asset,
        "assets": [asset],
        "asset_ids": [tx["asset_id"]],
        "deduplicated": bool(tx.get("deduplicated")),
        "revision": tx["revision"],
        "data_status": DATA_STATUS_OK,
        "data_gaps": [],
    }


def related_assets(asset_ids: List[str], kind: str, expected_version: Optional[int]) -> Dict[str, Any]:
    """按前端批量语义建立资产间关系：首个资产分别指向其余资产。"""
    clean = [str(a) for a in asset_ids if str(a).strip()]
    if len(clean) < 2:
        raise CleanroomException(400, "INVALID_REQUEST", "至少需要两个 asset_id")
    anchor, others = clean[0], clean[1:]
    created = []
    for other in others:
        created.append(create_relation(anchor, other, kind or "related", expected_version))
    raw = state().read()
    return {"relations": [r for r in raw["relations"] if r["from_asset_id"] == anchor],
            "count": len(created), "revision": raw["revision"],
            "data_status": DATA_STATUS_OK, "data_gaps": []}


def assets_snapshot(asset_ids: List[str]) -> List[Dict[str, Any]]:
    """回读一批资产；未登记的忽略（调用方负责 404 判定）。"""
    raw = state().read()
    from gw.core.asset_visibility import asset_visible
    return [dict(raw["assets"][a]) for a in asset_ids if a in raw["assets"] and asset_visible(raw['assets'][a])]


def create_workspace_job(name: str, payload: Dict[str, Any]) -> Dict[str, Any]:
    """登记一个真实的工作区任务（由索引/媒体流程产生），不伪造进度。"""
    def mutate(raw: Dict[str, Any]) -> Any:
        job_id = _seq(raw, "job_", raw["workspace_jobs"].keys())
        record = {"job_id": job_id, "name": name or "工作区任务",
                  "state": "queued", "created_at": storage.now_iso(),
                  "updated_at": storage.now_iso(), "payload": payload or {}}
        raw.setdefault("workspace_jobs", {})[job_id] = record
        revision = _bump(raw)
        return {"job": dict(record), "revision": revision, "data_status": DATA_STATUS_OK}
    return state().mutate(mutate)


def get_workspace_job(job_id: str) -> Dict[str, Any]:
    job = state().read().get("workspace_jobs", {}).get(job_id)
    if job is None:
        raise CleanroomException(404, "WORKSPACE_JOB_NOT_FOUND", "工作区任务 %s 不存在" % job_id)
    return {"job": dict(job), "data_status": DATA_STATUS_OK, "data_gaps": []}


def project_entities(project_id: Optional[str] = None) -> Dict[str, Any]:
    raw = state().read()
    items = [dict(v) for v in raw["project_entities"].values()]
    if project_id:
        items = [i for i in items if i.get("project_id") == project_id]
    items.sort(key=lambda x: x["entity_id"])
    return {"entities": items, "revision": raw["revision"], "data_status": DATA_STATUS_OK}


# 项目制片条目类型显示名：剧集/场景/镜头/角色/任务为看板默认五类；
# 数据中出现的其他类型按原值返回，保证分组诚实不丢项。
_PROJECT_ENTITY_TYPE_NAMES = {
    "episode": "剧集", "scene": "场景", "shot": "镜头", "character": "角色", "task": "任务",
}


def project_entities_view(project_id: str) -> Dict[str, Any]:
    """项目制片条目视图（QIN-543 AC1）：条目按稳定 ID 掯序并附带已关联素材摘要，
    同时返回剧集/场景/镜头/角色/任务等分组的条目数与已关联素材数。只读路径。"""
    raw = state().read()
    from gw.core.asset_visibility import asset_visible

    removed_ids = _removed_root_ids()
    groups: Dict[str, Dict[str, Any]] = {}

    def _summary(asset_id: str) -> Optional[Dict[str, Any]]:
        item = raw["assets"].get(asset_id)
        if item is None or not asset_visible(item) or _is_removed_asset(item, removed_ids):
            return None
        return dict(item)

    items = [dict(v) for v in raw["project_entities"].values() if v.get("project_id") == project_id]
    items.sort(key=lambda x: x["entity_id"])
    for record in items:
        summaries: List[Dict[str, Any]] = []
        seen: set[str] = set()
        for asset_id in record.get("asset_ids") or []:
            if asset_id in seen:
                continue
            seen.add(asset_id)
            summary = _summary(asset_id)
            if summary is not None:
                summaries.append(summary)
        record["assets"] = summaries
        record["asset_count"] = len(summaries)
        # 与 _entity_view 同口径：补前端读取所需视图键 id/status/code。
        record["id"] = record["entity_id"]
        record["status"] = record.get("status") or record.get("state") or "pending"
        record["code"] = record.get("code") or record["entity_id"]
        etype = str(record.get("entity_type") or "generic")
        group = groups.setdefault(etype, {
            "entity_type": etype,
            "name": _PROJECT_ENTITY_TYPE_NAMES.get(etype, etype),
            "entity_count": 0, "asset_count": 0,
            "entity_ids": [],
        })
        group["entity_count"] += 1
        group["asset_count"] += len(summaries)
        group["entity_ids"].append(record["entity_id"])

    # 看板默认五类恒在：无条目时给出零值分组，分组口径与前端默认模板一致。
    ordered_types = ["episode", "scene", "shot", "character", "task"]
    ordered_types += sorted(t for t in groups if t not in _PROJECT_ENTITY_TYPE_NAMES)
    group_list = []
    for etype in ordered_types:
        if etype in _PROJECT_ENTITY_TYPE_NAMES:
            group_list.append(groups.get(etype) or {
                "entity_type": etype, "name": _PROJECT_ENTITY_TYPE_NAMES[etype],
                "entity_count": 0, "asset_count": 0, "entity_ids": [],
            })
        else:
            group_list.append(groups[etype])
    return {
        "project_id": project_id, "entities": items,
        "groups": group_list, "revision": raw["revision"],
        "data_status": DATA_STATUS_OK, "data_gaps": [],
    }


def project_assets(
    project_id: str,
    entity_id: Optional[str] = None,
    *,
    limit: int = 50,
    offset: int = 0,
) -> Dict[str, Any]:
    """项目已关联素材列表（QIN-543 AC2）：支持按条目筛选；可见性与回收/移除口径
    与素材库列表一致，按稳定 ID 排序并分页，只读路径不回写状态。"""
    raw = state().read()
    from gw.core.asset_visibility import asset_visible

    removed_ids = _removed_root_ids()
    if entity_id:
        entity = raw["project_entities"].get(entity_id)
        if entity is None:
            raise CleanroomException(404, "ENTITY_NOT_FOUND", "项目实体不存在")
        if entity.get("project_id") != project_id:
            raise CleanroomException(400, "ENTITY_PROJECT_MISMATCH", "项目实体不属于该项目")
        wanted: Optional[set[str]] = set()
        for asset_id in entity.get("asset_ids") or []:
            wanted.add(str(asset_id))
    else:
        wanted = None

    def _member(asset: Dict[str, Any]) -> bool:
        pids = set(asset.get("project_ids") or [])
        if asset.get("project_id"):
            pids.add(str(asset.get("project_id")))
        return project_id in pids

    items: List[Dict[str, Any]] = []
    for a in raw["assets"].values():
        if not asset_visible(a) or _is_removed_asset(a, removed_ids):
            continue
        if wanted is None:
            if not _member(a):
                continue
        elif str(a.get("asset_id")) not in wanted:
            continue
        items.append(dict(a))
    items.sort(key=lambda a: a["asset_id"])
    total = len(items)
    page = items[offset:offset + limit]
    page = annotate_asset_provenance(page, raw=raw)
    return {
        "project_id": project_id, "entity_id": entity_id or None,
        "total": total, "assets": page,
        "data_status": DATA_STATUS_OK, "data_gaps": [],
    }


# ---------------------------------------------------------------------------
# QIN-760：删除项目专有媒体资产台账同步（严禁删除公共资产库或跨项目共享资产）
# ---------------------------------------------------------------------------


def cleanup_project_media_records(
    project_id: str,
    *,
    cleaned_relpaths: Iterable[str] = (),
    cleaned_project_relpaths: Iterable[str] = (),
    workspace_dir_name: Optional[str] = None,
    cleanup_mode: str = "keep_files",
    context: Any = None,
) -> Dict[str, int]:
    """统计并按需清理仅归属该项目的已删除专有媒体资产记录，公共资产库零触碰。

    - ``cleanup_mode == "keep_files"``：仅只读统计项目关联的外部/公共/跨项目共享引用数，不改写任何记录；
    - ``cleanup_mode == "delete_project_media"``：仅移除唯一归属本项目、非内置、无外部源根、
      且本次确实删除其物理文件的专有媒体资产记录（同步移除素材库同 ID 桥接项）；
      兼容 ``custom`` 工作区项目改名场景：除精确匹配 ``cleaned_relpaths`` 外，还按
      ``project_id`` 稳定短哈希后缀（``__<short_id>``）或绑定目录名校验桶内相对路径
      ``cleaned_project_relpaths``，绝不误匹配兄弟项目或其他锚点。
      所有公共资产库资产、外部挂载目录资产及多项目共享资产均严格保留并计入 ``skipped_external_refs``。
    """
    from gw.asset_library.service import default_asset_library_service
    from gw.core.asset_visibility import asset_visible

    cleaned_norm = {
        str(p).replace("\\", "/").strip("/")
        for p in cleaned_relpaths
        if isinstance(p, str) and p.strip()
    }
    cleaned_proj_norm = {
        str(p).replace("\\", "/").strip("/")
        for p in cleaned_project_relpaths
        if isinstance(p, str) and p.strip()
    }
    prefix = f"{storage.PROJECT_MEDIA_PREFIX}/"
    managed_bucket_prefixes = tuple(f"{b}/" for b in storage.PROJECT_WORKSPACE_BUCKETS)
    short_id_suffix = f"__{hashlib.sha256(str(project_id).encode('utf-8')).hexdigest()[:10]}"
    bound_dir_name = str(workspace_dir_name or "").strip()

    def _is_owned_project_anchor(anchor: str) -> bool:
        if not anchor:
            return False
        if anchor.endswith(short_id_suffix):
            return True
        return bool(bound_dir_name and anchor == bound_dir_name)

    def _classify_asset(asset: Dict[str, Any]) -> tuple[bool, bool, bool]:
        """返回 (is_member, is_project_exclusive_cleaned, is_external_or_shared)。"""
        pids = {str(pid) for pid in (asset.get("project_ids") or []) if pid}
        if asset.get("project_id"):
            pids.add(str(asset["project_id"]))
        if project_id not in pids:
            return False, False, False
        other_projects = pids - {project_id}
        if other_projects or _is_builtin_record(asset):
            return True, False, True
        source_root_id = str(asset.get("source_root_id") or "").strip()
        if source_root_id:
            return True, False, True
        candidates = {
            str(asset.get(field) or "").replace("\\", "/").strip("/")
            for field in ("canonical_relpath", "relative_path", "display_path", "storage_relpath")
            if asset.get(field)
        }
        is_owned_project_media = False
        matched = False
        for c in candidates:
            if c.startswith(prefix):
                if c in cleaned_norm:
                    is_owned_project_media = True
                    matched = True
                    break
                rest = c[len(prefix):]
                parts = rest.split("/", 1)
                if len(parts) == 2:
                    anchor, bucket_rel = parts
                    if _is_owned_project_anchor(anchor) and bucket_rel.startswith(managed_bucket_prefixes):
                        is_owned_project_media = True
                        if bucket_rel in cleaned_proj_norm:
                            matched = True
                            break
            elif c.startswith(managed_bucket_prefixes):
                is_owned_project_media = True
                if c in cleaned_proj_norm:
                    matched = True
                    break
        is_external_or_shared = not is_owned_project_media
        return True, matched, is_external_or_shared

    snapshot = state().read()
    removed_ids = _removed_root_ids()
    to_remove_ids: list[str] = []
    skipped_external_refs = 0

    for asset_id, asset in (snapshot.get("assets") or {}).items():
        if not asset_visible(asset) or _is_removed_asset(asset, removed_ids):
            continue
        is_member, is_exclusive_cleaned, is_external_or_shared = _classify_asset(asset)
        if not is_member:
            continue
        if cleanup_mode == "delete_project_media" and is_exclusive_cleaned:
            to_remove_ids.append(str(asset_id))
        elif is_external_or_shared:
            skipped_external_refs += 1

    if cleanup_mode != "delete_project_media" or not to_remove_ids:
        return {
            "removed_asset_records": 0,
            "skipped_external_refs": skipped_external_refs,
        }

    stashed_library_items: list[Dict[str, Any]] = []
    try:
        for asset_id in to_remove_ids:
            removed_lib = default_asset_library_service.remove_item_snapshot(asset_id)
            if removed_lib is not None:
                stashed_library_items.append(removed_lib)

        def mutate(raw: Dict[str, Any]) -> int:
            removed_ids_in_tx: list[str] = []
            remove_set = set(to_remove_ids)
            for aid in list(remove_set):
                if aid in raw.get("assets", {}):
                    del raw["assets"][aid]
                    removed_ids_in_tx.append(aid)
            for entity in (raw.get("project_entities") or {}).values():
                if isinstance(entity, dict) and entity.get("project_id") == project_id:
                    e_assets = entity.get("asset_ids")
                    if isinstance(e_assets, list):
                        entity["asset_ids"] = [a for a in e_assets if str(a) not in remove_set]
            if removed_ids_in_tx:
                for aid in removed_ids_in_tx:
                    audit_sink.append_event(raw, "asset.deleted", aid, context)
                _bump(raw)
            return len(removed_ids_in_tx)

        removed_count = state().mutate(mutate)
        return {
            "removed_asset_records": removed_count,
            "skipped_external_refs": skipped_external_refs,
        }
    except Exception:
        for stashed in stashed_library_items:
            with contextlib.suppress(Exception):  # 回滚恢复失败不掩盖原始异常
                default_asset_library_service.insert_item_snapshot(stashed)
        raise


def project_gates(
    project_id: Optional[str] = None,
    *,
    owner_key: Optional[str] = None,
    role: str = "",
) -> Dict[str, Any]:
    """只从项目快照读取门，缺少访问身份时安全返回空集合。"""
    if not project_id:
        return {"gates": [], "data_status": DATA_STATUS_OK, "data_gaps": []}
    from gw.projects_hub.service import default_projects_service
    items = default_projects_service.list_project_gates(project_id, owner_key=owner_key, role=role)
    return {"gates": items, "data_status": DATA_STATUS_OK, "data_gaps": []}


def export_archive(asset_ids: List[str]) -> bytes:
    """把已登记的本地文件真实打包为 zip；无文件可打包时 503，不返回空假包。"""
    entries: List[Tuple[str, Path, str]] = []
    unavailable_asset_ids: List[str] = []
    seen_asset_ids: set[str] = set()
    used_names: set[str] = set()
    for raw_asset_id in asset_ids:
        asset_id = str(raw_asset_id or "").strip()
        if not asset_id or asset_id in seen_asset_ids:
            continue
        seen_asset_ids.add(asset_id)
        path = media_file(asset_id)
        if path is None:
            unavailable_asset_ids.append(asset_id)
            continue
        name = path.name
        arcname = name
        if arcname.casefold() in used_names:
            path_name = Path(name)
            safe_id = "".join(
                char
                for char in asset_id
                if char.isascii() and (char.isalnum() or char in "-_")
            )
            digest = hashlib.sha256(asset_id.encode("utf-8")).hexdigest()[:10]
            if not safe_id:
                safe_id = "asset"
            if safe_id != asset_id:
                safe_id += "-" + digest
            arcname = "%s--%s%s" % (path_name.stem, safe_id, path_name.suffix)
            if arcname.casefold() in used_names:
                arcname = "%s--%s-%s%s" % (
                    path_name.stem,
                    safe_id,
                    digest,
                    path_name.suffix,
                )
            suffix = 2
            while arcname.casefold() in used_names:
                arcname = "%s--%s-%s-%d%s" % (
                    path_name.stem,
                    safe_id,
                    digest,
                    suffix,
                    path_name.suffix,
                )
                suffix += 1
        used_names.add(arcname.casefold())
        entries.append((arcname, path, asset_id))
    if unavailable_asset_ids:
        first_unavailable = unavailable_asset_ids[0]
        if not entries:
            raise CleanroomException(
                503,
                "NO_LOCAL_FILES",
                "所选素材没有可打包的本地文件（asset_id=%s）" % first_unavailable,
                extra={"asset_id": first_unavailable, "data_status": "partial"},
                expose_extra_fields={"asset_id", "data_status"},
            )
        raise CleanroomException(
            503,
            "ARCHIVE_ITEM_UNAVAILABLE",
            "所选素材缺少可读取的本地文件（asset_id=%s）" % first_unavailable,
            extra={"asset_id": first_unavailable, "data_status": "partial"},
            expose_extra_fields={"asset_id", "data_status"},
        )
    if not entries:
        _unavailable("/api/asset-registry/assets/archive", "NO_LOCAL_FILES",
                     "所选素材没有可打包的本地文件")
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w", zipfile.ZIP_DEFLATED) as archive:
        for arcname, path, asset_id in entries:
            try:
                archive.write(path, arcname=arcname)
            except Exception:
                raise CleanroomException(
                    503,
                    "ARCHIVE_ITEM_UNREADABLE",
                    "所选素材读取失败（asset_id=%s）" % asset_id,
                    extra={"asset_id": asset_id, "data_status": "partial"},
                    expose_extra_fields={"asset_id", "data_status"},
                ) from None
    return buffer.getvalue()


def remove_bridge_asset(asset_id: str, owner: str):
    """桥接清理只作用于已证明归属的记录，保留原始素材和其他主体。"""
    affected_pids: List[str] = []

    def mutate(raw):
        record = raw.get("assets", {}).get(asset_id)
        if record and record.get("metadata", {}).get("workflow_owner") == owner:
            affected_pids.extend(_collect_asset_project_ids([record]))
            del raw["assets"][asset_id]
            _bump(raw)

    result = state().mutate(mutate)
    if affected_pids:
        _sync_project_manifests_best_effort(affected_pids)
    return result


def register_asset_record(
    asset_id: str,
    name: str,
    kind: str,
    *,
    url: Optional[str] = None,
    task_id: Optional[str] = None,
    metadata: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    """在底层注册表中登记或更新资产，保证 asset_id 稳定绑定。"""
    source_context = (metadata or {}).get("source_context", {})
    source_project_id = source_context.get("project_id") if isinstance(source_context, dict) else None
    has_workflow_owner = bool((metadata or {}).get("workflow_owner"))
    def mutate(raw: Dict[str, Any]) -> Any:
        assets = raw.setdefault("assets", {})
        if asset_id in assets:
            record = assets[asset_id]
            old_owner = record.get("metadata", {}).get("workflow_owner")
            if old_owner != (metadata or {}).get("workflow_owner") and (old_owner or (metadata or {}).get("workflow_owner")):
                raise CleanroomException(409, "ASSET_OWNER_CONFLICT", "资产归属冲突")
            if (not has_workflow_owner or record.get("project_id") == source_project_id) and record.get("name") == name and record.get("kind") == kind and (not url or record.get("url") == url) and (not task_id or record.get("task_id") == task_id) and all(record.get("metadata", {}).get(key) == value for key, value in (metadata or {}).items()):
                return record
            record["name"] = name
            record["kind"] = kind
            record["updated_at"] = storage.now_iso()
            if url:
                record["url"] = url
            if task_id:
                record["task_id"] = task_id
            if metadata:
                record.setdefault("metadata", {}).update(metadata)
        else:
            record = _plain_asset(
                asset_id,
                name,
                kind,
                url=url,
                task_id=task_id,
                metadata=metadata or {},
            )
            assets[asset_id] = record
            raw.setdefault("sequences", {})[asset_id] = True
        # 来源由工作流入口按主体/生命周期校验；项目投影与该不可变来源同步。
        if has_workflow_owner:
            if source_project_id:
                record["project_id"] = source_project_id
            else:
                record.pop("project_id", None)
        _bump(raw)
        return record

    return state().mutate(mutate)


def delete_asset_search_documents(asset_ids: List[str], *, strict: bool = False) -> None:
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


def purging_root_markers() -> Dict[str, Dict[str, Any]]:
    """只读返回当前所有未完成清除的根墓碑。"""
    raw = state().read()
    purging = raw.get("purging_roots")
    return dict(purging) if isinstance(purging, dict) else {}


def mark_root_purging(
    root_id: str,
    target_ids: Iterable[str],
    target_paths: Iterable[str],
    *,
    primary_path: str = "",
) -> None:
    """Step 1：在清除缓存/资产前持久化清除墓碑，阻断并发索引写入并支持崩溃重放。"""
    clean_ids = sorted({str(item).strip() for item in target_ids if str(item).strip()} | {str(root_id)})
    clean_paths = sorted({str(item).strip() for item in target_paths if str(item).strip()})

    def mutate(raw: Dict[str, Any]) -> None:
        purging = raw.setdefault("purging_roots", {})
        if not isinstance(purging, dict):
            purging = raw["purging_roots"] = {}
        existing = purging.get(root_id) if isinstance(purging.get(root_id), dict) else {}
        merged_ids = sorted(set(existing.get("target_ids") or []) | set(clean_ids))
        merged_paths = sorted(set(existing.get("target_paths") or []) | set(clean_paths))
        purging[root_id] = {
            "root_id": root_id,
            "primary_path": primary_path or str(existing.get("primary_path") or ""),
            "target_ids": merged_ids,
            "target_paths": merged_paths,
            "started_at": str(existing.get("started_at") or storage.now_iso()),
        }
        _bump(raw)

    state().mutate(mutate)
    invalidate_removed_roots_cache()


def clear_root_purging(root_id: str) -> None:
    """Step 4 全部完成且无待删搜索文档后清理清除墓碑。"""
    def mutate(raw: Dict[str, Any]) -> None:
        purging = raw.get("purging_roots")
        if isinstance(purging, dict) and root_id in purging:
            del purging[root_id]
            _bump(raw)

    state().mutate(mutate)
    invalidate_removed_roots_cache()


def find_purge_candidate_asset_ids(
    root_id: str, alias_ids: Iterable[str] | None = None
) -> List[str]:
    """双键匹配待清除的资产 ID 列表，供清理缩略图与分镜缓存前置使用。"""
    target_ids = {str(root_id).strip()}
    if alias_ids:
        target_ids.update(str(item).strip() for item in alias_ids if str(item).strip())
    raw = state().read()
    purging_meta = (raw.get("purging_roots") or {}).get(root_id)
    if isinstance(purging_meta, dict):
        target_ids.update(
            str(item).strip()
            for item in (purging_meta.get("target_ids") or [])
            if str(item).strip()
        )
    for source_id, bound in (raw.get("root_aliases") or {}).items():
        if isinstance(bound, dict) and str(bound.get("root_id") or "") in target_ids:
            target_ids.add(str(source_id))
    matched: List[str] = []
    for asset_id, asset in (raw.get("assets") or {}).items():
        if not isinstance(asset, dict):
            continue
        rid = str(asset.get("root_id") or "")
        sid = str(asset.get("storage_root_id") or "")
        if (rid and rid in target_ids) or (sid and sid in target_ids):
            matched.append(str(asset_id))
    return matched


def count_assets_for_storage_root(storage_root_id: str, root_id: str = "") -> int:
    """按 storage_root_id 与 root_id 双键统计归属资产总数（包含历史已移除根记录）。"""
    target_ids = {str(item).strip() for item in (storage_root_id, root_id) if str(item or "").strip()}
    if not target_ids:
        return 0
    raw = readonly_registry_snapshot()
    count = 0
    for asset in (raw.get("assets") or {}).values():
        if not isinstance(asset, dict):
            continue
        rid = str(asset.get("root_id") or "").strip()
        sid = str(asset.get("storage_root_id") or "").strip()
        if (rid and rid in target_ids) or (sid and sid in target_ids):
            count += 1
    return count


def purge_root_records(
    root_id: str,
    *,
    alias_ids: Iterable[str] | None = None,
    strict_search: bool = False,
) -> Dict[str, Any]:
    """彻底清除属于指定允许根/来源的所有注册表资产与检索索引。绝对不触碰用户源文件。

    QIN-598：按 `root_id` 与 `storage_root_id` 双键匹配 `target_ids`（含全部
    `local_extra_*` 与 facets aliases），同时清理 `root_aliases`、`folders`、
    `identity_repair_queue` 与悬空 `relations`；SQLite 删除前持久化
    `pending_search_deletes` 以支撑失败重放。
    """
    target_ids = {str(root_id).strip()}
    if alias_ids:
        target_ids.update(str(item).strip() for item in alias_ids if str(item).strip())

    removed_ids: List[str] = []
    removed_project_ids: List[str] = []
    to_delete_search: List[str] = []

    def mutate(raw: Dict[str, Any]) -> None:
        nonlocal removed_ids, to_delete_search
        purging_meta = (raw.get("purging_roots") or {}).get(root_id)
        if isinstance(purging_meta, dict):
            target_ids.update(
                str(item).strip()
                for item in (purging_meta.get("target_ids") or [])
                if str(item).strip()
            )
        root_aliases = raw.get("root_aliases")
        if isinstance(root_aliases, dict):
            for source_id, bound in list(root_aliases.items()):
                bound_root_id = (
                    str(bound.get("root_id") or "") if isinstance(bound, dict) else ""
                )
                if str(source_id) in target_ids or (
                    bound_root_id and bound_root_id in target_ids
                ):
                    target_ids.add(str(source_id))
                    del root_aliases[source_id]

        mutated = False
        for asset_id, asset in list(raw.get("assets", {}).items()):
            if not isinstance(asset, dict):
                continue
            rid = str(asset.get("root_id") or "")
            sid = str(asset.get("storage_root_id") or "")
            if (rid and rid in target_ids) or (sid and sid in target_ids):
                removed_ids.append(asset_id)
                removed_project_ids.extend(_collect_asset_project_ids([asset]))
                del raw["assets"][asset_id]
                mutated = True

        folders_map = raw.get("folders")
        if isinstance(folders_map, dict):
            for fid, folder in list(folders_map.items()):
                if isinstance(folder, dict) and str(folder.get("parent_id") or "") in target_ids:
                    del folders_map[fid]
                    mutated = True

        removed_set = set(removed_ids)
        if removed_set:
            repair_queue = raw.get("identity_repair_queue")
            if isinstance(repair_queue, list):
                filtered_queue = [aid for aid in repair_queue if str(aid) not in removed_set]
                if len(filtered_queue) != len(repair_queue):
                    raw["identity_repair_queue"] = filtered_queue
                    mutated = True
            relations = raw.get("relations")
            if isinstance(relations, list):
                filtered_relations = [
                    rel for rel in relations
                    if not (
                        isinstance(rel, dict)
                        and (
                            str(rel.get("from_asset_id") or "") in removed_set
                            or str(rel.get("to_asset_id") or "") in removed_set
                        )
                    )
                ]
                if len(filtered_relations) != len(relations):
                    raw["relations"] = filtered_relations
                    mutated = True

        pending = raw.setdefault("pending_search_deletes", [])
        if not isinstance(pending, list):
            pending = raw["pending_search_deletes"] = []
        pending_set = list(dict.fromkeys([*(str(x) for x in pending if x), *removed_ids]))
        if pending_set != pending:
            raw["pending_search_deletes"] = pending_set
            mutated = True
        to_delete_search = list(pending_set)

        if mutated:
            _bump(raw)

    state().mutate(mutate)

    if to_delete_search:
        delete_asset_search_documents(to_delete_search, strict=strict_search)
        deleted_set = set(to_delete_search)

        def ack_search_deleted(raw: Dict[str, Any]) -> None:
            pending = raw.get("pending_search_deletes")
            if isinstance(pending, list):
                remaining = [aid for aid in pending if str(aid) not in deleted_set]
                if len(remaining) != len(pending):
                    raw["pending_search_deletes"] = remaining
                    _bump(raw)

        state().mutate(ack_search_deleted)

    invalidate_removed_roots_cache()
    if removed_project_ids:
        _sync_project_manifests_best_effort(list(dict.fromkeys(removed_project_ids)))
    return {
        "purged_root_id": root_id,
        "purged_asset_ids": removed_ids,
        "purged_asset_count": len(removed_ids),
        "target_ids": sorted(target_ids),
    }
