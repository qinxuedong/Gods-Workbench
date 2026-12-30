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

"""资产注册表底层存储、事务序列、CAS 校验与冻结容器。"""

from __future__ import annotations

import copy
import json
import logging
import os
from pathlib import Path
from typing import Any

from gw.asset_registry import store as registry_store
from gw.core import runtime_paths, storage
from gw.core.errors import CleanroomException
from gw.workspaces import context as workspace_context
from gw.workspaces.model import MODE_NAS
from gw.workspaces.service import default_workspace_service

NS_REGISTRY = "asset_registry"
ASSET_SEARCH_INDEX_FILENAME = "asset_registry_search.sqlite3"
DATA_STATUS_OK = "ok"
_LOGGER = logging.getLogger(__name__)

def _blank() -> dict[str, Any]:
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
    """注册表状态门面：SQLite 行级主存储 + 旧 JSON 兼容读写。"""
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

    def mutate(raw: dict[str, Any]) -> Any:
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
        result: dict[str, Any] = {}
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
        result: list[Any] = []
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


def _seq(raw: dict[str, Any], prefix: str, taken: Any = None) -> str:
    """生成确定性序号 ID；同时参考 sequences 与目标集合已有键，避免跨集合冲突。

    注意：必须传入目标集合的现有键（如 raw["tags"].keys()），否则不同集合会
    各自从 0001 开始并互相覆盖。
    """
    keys = list(raw.setdefault("sequences", {}).keys())
    if taken is not None:
        keys.extend(list(taken))
    return storage.next_sequence(prefix, keys)


def _asset_sequence_start(raw: dict[str, Any]) -> int:
    """一次读取现有资产 ID 高水位，避免扫描时每新增一条都重扫完整集合。"""
    next_id = storage.next_sequence(
        "ast_", [*raw.get("sequences", {}).keys(), *raw.get("assets", {}).keys()]
    )
    return int(next_id[len("ast_"):])


def allocate_asset_sequence_in_tx(
    tx: Any,
    count: int,
    *,
    cache: dict[str, Any] | None = None,
) -> int:
    """在 SQLite 注册表行级事务内按数值口径分配连续 ast_XXXX 序号。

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


def _bump(raw: dict[str, Any]) -> int:
    raw["revision"] = int(raw.get("revision", 1)) + 1
    return raw["revision"]


def _collection_revision(raw: dict[str, Any]) -> int:
    """列表分页游标版本：排除仅回写技术元数据的 enrich-only 递增。"""
    revision = int(raw.get("revision", 1))
    enrich_only = int(raw.get("enrich_only_revisions", 0) or 0)
    return max(1, revision - max(0, enrich_only))


def _cas(raw: dict[str, Any], expected: int | None, *, required: bool = False) -> None:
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


def _visible(record: dict[str, Any]) -> bool:
    """asset_visible 的旧数据容错：metadata 为 None 或非 dict 时按空 metadata 判定。"""
    from gw.core.asset_visibility import asset_visible
    if not isinstance(record.get("metadata"), dict):
        record = {**record, "metadata": {}}
    return asset_visible(record)


def _is_builtin_record(record: dict[str, Any]) -> bool:
    """判断是否为内置分发资产（以 metadata.builtin=True 标记）。"""
    metadata = record.get("metadata")
    return isinstance(metadata, dict) and metadata.get("builtin") is True


def _hidden_builtin(record: dict[str, Any]) -> bool:
    """所有未删内置条目一律可见，所有未删内置条目一律可见。"""
    del record
    return False


def _require(raw: dict[str, Any], asset_id: str) -> dict[str, Any]:
    item = raw["assets"].get(asset_id)
    if item is None or not _visible(item):
        raise CleanroomException(404, "ASSET_NOT_FOUND", f"素材 {asset_id} 不存在")
    return item


def _plain_asset(asset_id: str, name: str, kind: str, **extra: Any) -> dict[str, Any]:
    payload = {
        "id": asset_id, "asset_id": asset_id, "name": name, "kind": kind, "archived": False,
        "hidden": False, "version": 1, "created_at": storage.now_iso(), "updated_at": storage.now_iso(),
        "tags": [], "relations": [], "display_path": None, "metadata": {},
    }
    payload.update({k: v for k, v in extra.items() if v is not None})
    return payload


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


def _asset_has_index_excluded_path_component(asset: dict[str, Any]) -> bool:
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
    return Path(__file__).resolve().parents[3] / ".local" / "runtime-dev" / "data"


def _index_scan_read_state(
    data_root: Path, namespace: str, default: dict[str, Any]
) -> dict[str, Any]:
    """在命名空间锁内读取快照，避免 JsonState 每次重新解析运行路径。"""
    try:
        with (
            storage.namespace_lock(namespace),
            (data_root / f"{namespace}.json").open(encoding="utf-8") as handle,
        ):
            value = json.load(handle)
    except (OSError, json.JSONDecodeError):
        return default
    return value if isinstance(value, dict) else default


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


def _recover_user_lut_import(data_root: Path | None = None) -> None:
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
        # SQLite 激活时只读 lut_import_commit section，不加载全量旧 JSON。
        # 此处位于 state() 之前，直接探测库/读 section，避免递归调用 state()。
        db_path = registry_store.db_path_for_registry(
            storage.file_for(NS_REGISTRY)
        )
        if registry_store.read_change_seq(db_path) is not None:
            sections = registry_store.read_sections(db_path, ("lut_import_commit",))
            registry: dict[str, Any] | None = {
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
