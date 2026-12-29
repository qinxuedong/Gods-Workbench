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

"""QIN-722：资产注册表 SQLite 行级增量存储与兼容门面。

设计要点（见 #974 开工前设计表）：

- 数据落盘于 ``asset_registry.sqlite3``（与旧 ``asset_registry.json`` 同目录，
  WAL 模式）：资产主记录逐行存储于 ``registry_assets``（稳定 ``asset_id`` 为键），
  其他顶层键按 section 单行存储于 ``registry_sections``；``registry_meta`` 保存
  ``schema_version``、``change_seq``（提交序号，用于快照/根缓存签名）与
  ``legacy_json_signature``（导入时旧 JSON 的签名）。
- 旧版模式（无 SQLite 库）完全走既有 ``storage.load/save`` JSON 路径，读路径
  不建库；首次写入在单事务内把旧 JSON 全量导入并应用本次变更；旧 JSON 保留为
  只读冷备，不再被运行时重写。
- SQLite 激活后，通用 ``mutate()`` 读全量但只写差分资产行/差分 section；富化
  热路径通过 ``asset_batch_transaction()`` 只查询/更新本批 ≤20 条既有记录，不
  加载全库。
- 外部再次写入 ``asset_registry.json`` 且签名变化时，在锁内把 JSON 作为新真源
  整库重导入；JSON 损坏时不覆盖已有 SQLite 数据。
- 文件探测一律使用 ``os.stat``，避免在治理建议等路径上触发被 QIN-675 契约禁止的
  ``Path.is_file`` / ``Path.lstat`` 调用。
"""

from __future__ import annotations

import contextlib
import json
import os
import sqlite3
import threading
from contextlib import contextmanager
from pathlib import Path
from typing import Any, Callable, Dict, Iterable, Iterator, List, Optional, Tuple

from gw.core import storage

REGISTRY_DB_FILENAME = "asset_registry.sqlite3"
SCHEMA_VERSION = 1
_BUSY_TIMEOUT_SECONDS = 5.0

#: QIN-775：根配置版本键。只在根相关 section 变更时自增，供索引任务计算根快照
#: 缓存键使用；与整库内容序列 ``change_seq`` 解耦，避免 enrich 每次 flush 都
#: 击穿根快照缓存并在全局锁内重建全库只读快照。
ROOTS_REVISION_KEY = "roots_revision"
#: 根配置相关 section：任何一个被写入/删除都视为根配置变更。
ROOT_SECTIONS = frozenset({"roots", "removed_roots", "purging_roots"})


# ---------------------------------------------------------------------------
# 序列化、路径与签名
# ---------------------------------------------------------------------------


def _dumps(value: Any) -> str:
    """注册表规范化 JSON 序列化（紧凑、键排序、保 Unicode）。"""
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"), sort_keys=True)


def _loads(payload: str) -> Any:
    return json.loads(payload)


def _safe_namespace_filename(namespace: str) -> str:
    safe = "".join(ch for ch in namespace if ch.isalnum() or ch in "-_.")
    if not safe:
        raise ValueError("存储命名空间不合法")
    return safe + ".json"


def db_path_for_registry(registry_path: Path) -> Path:
    """与旧 ``asset_registry.json`` 同目录的 SQLite 主存储路径。"""
    return Path(registry_path).parent / REGISTRY_DB_FILENAME


def file_signature(path: Path) -> Tuple[str, int, int, int]:
    """与 ``repository._registry_snapshot_signature`` 同口径；只经 ``os.stat``。"""
    try:
        info = os.stat(path)
    except OSError:
        return ("", 0, 0, 0)
    return (
        os.path.normcase(os.path.abspath(path)),
        int(info.st_mtime_ns),
        int(info.st_size),
        int(getattr(info, "st_ino", 0)),
    )


def _signature_is_absent(signature: Tuple[str, int, int, int]) -> bool:
    return not signature[0] and not signature[1] and not signature[2]


def _signature_to_meta(signature: Tuple[str, int, int, int]) -> List[Any]:
    return [signature[0], int(signature[1]), int(signature[2]), int(signature[3])]


def _signature_from_meta(value: Any) -> Optional[Tuple[str, int, int, int]]:
    if not isinstance(value, (list, tuple)) or len(value) != 4:
        return None
    try:
        return (str(value[0]), int(value[1]), int(value[2]), int(value[3]))
    except (TypeError, ValueError):
        return None


def _asset_identity_columns(record: Any) -> Tuple[Optional[str], Optional[str]]:
    """资产行的身份索引列：root_id 与 canonical_relpath（缺失时由 display_path 推导）。"""
    if not isinstance(record, dict):
        return None, None
    root_id = str(record.get("root_id") or "") or None
    canonical = record.get("canonical_relpath")
    if not canonical:
        display_path = record.get("display_path")
        if display_path:
            try:
                canonical = storage.canonical_relpath(str(display_path))
            except Exception:
                canonical = None
    if not canonical:
        canonical = None
    return root_id, (str(canonical) if canonical else None)


# ---------------------------------------------------------------------------
# SQLite 连接与事务
# ---------------------------------------------------------------------------


def _connect(db_path: Path, *, check_same_thread: bool = True) -> sqlite3.Connection:
    """建立写连接。

    QIN-730：缓存写连接需要跨线程驱逐/关闭以释放 Windows 文件句柄，仅在
    缓存写连接路径显式传 ``check_same_thread=False``；线程归属由
    ``_WRITER_CACHE`` 的 owner 校验保证，其余路径保持默认同线程校验。
    """
    conn = sqlite3.connect(
        str(db_path),
        timeout=_BUSY_TIMEOUT_SECONDS,
        isolation_level=None,
        check_same_thread=check_same_thread,
    )
    conn.execute("PRAGMA busy_timeout=%d" % int(_BUSY_TIMEOUT_SECONDS * 1000))
    conn.execute("PRAGMA synchronous=NORMAL")
    return conn


def _connect_reader(db_path: Path) -> sqlite3.Connection:
    """只读连接。

    使用 ``mode=ro`` URI：除不取写锁外，只读连接关闭时不会删除 WAL/SHM
    边车文件，避免每次只读快照都改动所在目录的 mtime（来源根缓存键包含
    目录 stat 签名，否则会误判路径持续变化并在 root_facets 中反复重试）。
    """
    try:
        uri = Path(db_path).resolve().as_uri() + "?mode=ro"
    except ValueError:
        conn = _connect(db_path)
    else:
        conn = sqlite3.connect(
            uri, uri=True, timeout=_BUSY_TIMEOUT_SECONDS, isolation_level=None
        )
    conn.execute("PRAGMA busy_timeout=%d" % int(_BUSY_TIMEOUT_SECONDS * 1000))
    conn.execute("PRAGMA query_only=ON")
    return conn


def _ensure_schema(conn: sqlite3.Connection) -> None:
    conn.execute(
        "CREATE TABLE IF NOT EXISTS registry_meta ("
        "key TEXT PRIMARY KEY, value TEXT NOT NULL)"
    )
    conn.execute(
        "CREATE TABLE IF NOT EXISTS registry_sections ("
        "name TEXT PRIMARY KEY, payload TEXT NOT NULL)"
    )
    conn.execute(
        "CREATE TABLE IF NOT EXISTS registry_assets ("
        "asset_id TEXT PRIMARY KEY, "
        "root_id TEXT, "
        "canonical_relpath TEXT, "
        "payload TEXT NOT NULL)"
    )
    conn.execute(
        "CREATE INDEX IF NOT EXISTS idx_registry_assets_identity "
        "ON registry_assets(root_id, canonical_relpath)"
    )


def commit_registry_transaction(conn: sqlite3.Connection) -> None:
    """提交注册表写事务。

    独立成函数作为唯一提交边界：测试可替换本函数模拟注册表提交失败
    （QIN-581 的失败注入语义与旧 ``storage.save`` 对齐）。
    """
    conn.execute("COMMIT")


def _rollback_quietly(conn: Optional[sqlite3.Connection]) -> None:
    if conn is None:
        return
    try:
        conn.execute("ROLLBACK")
    except sqlite3.Error:
        pass


def _remove_inactive_db_files(db_path: Path) -> None:
    """迁移失败后清理刚创建且未激活的库文件，避免留下半截磁盘文件。"""
    if db_is_active(db_path):
        return
    evict_cached_writer(db_path)
    for candidate in (
        db_path,
        Path(str(db_path) + "-wal"),
        Path(str(db_path) + "-shm"),
    ):
        try:
            candidate.unlink()
        except OSError:
            continue


def _read_conn_meta(conn: sqlite3.Connection) -> Optional[Dict[str, Any]]:
    try:
        rows = conn.execute("SELECT key, value FROM registry_meta").fetchall()
    except sqlite3.ProgrammingError:
        # QIN-730：线程误用等编程错误必须显式暴露，不得静默转成 tx=None。
        raise
    except sqlite3.Error:
        return None
    result: Dict[str, Any] = {}
    for key, value in rows:
        try:
            result[str(key)] = json.loads(value)
        except (TypeError, ValueError):
            result[str(key)] = None
    return result


_WRITER_CACHE_LOCK = threading.Lock()
# QIN-730：缓存写连接记录创建线程归属 (owner_thread_id, conn)，禁止跨线程复用。
_WRITER_CACHE: Dict[str, Tuple[int, sqlite3.Connection]] = {}
_WRITER_CACHE_ORDER: List[str] = []
_MAX_CACHED_WRITERS = 8


def _writer_cache_key(db_path: Path) -> str:
    return os.path.normcase(os.path.abspath(str(db_path)))


def _take_cached_writer(db_path: Path) -> Optional[sqlite3.Connection]:
    key = _writer_cache_key(db_path)
    with _WRITER_CACHE_LOCK:
        entry = _WRITER_CACHE.pop(key, None)
        if entry is not None:
            try:
                _WRITER_CACHE_ORDER.remove(key)
            except ValueError:
                pass
    if entry is None:
        return None
    owner_tid, conn = entry
    if owner_tid != threading.get_ident():
        # QIN-730：跨线程取用不得复用旧连接；立即关闭释放句柄，由调用方按当前线程重建。
        _discard_writer(conn)
        return None
    return conn


def evict_cached_writer(db_path: Path) -> None:
    """关闭并移除指定注册表库的缓存写连接。

    整库替换、清理、关闭与写窗口静默前调用，避免 Windows 下残留
    ``.sqlite3``/``-wal``/``-shm`` 文件句柄，也避免删除重建后复用旧连接。
    """
    _discard_writer(_take_cached_writer(db_path))


def _store_cached_writer(db_path: Path, conn: sqlite3.Connection) -> None:
    key = _writer_cache_key(db_path)
    entry = (threading.get_ident(), conn)
    evicted: List[sqlite3.Connection] = []
    with _WRITER_CACHE_LOCK:
        if key in _WRITER_CACHE:
            evicted.append(_WRITER_CACHE.pop(key)[1])
            try:
                _WRITER_CACHE_ORDER.remove(key)
            except ValueError:
                pass
        _WRITER_CACHE[key] = entry
        _WRITER_CACHE_ORDER.append(key)
        while len(_WRITER_CACHE_ORDER) > _MAX_CACHED_WRITERS:
            old_key = _WRITER_CACHE_ORDER.pop(0)
            old_entry = _WRITER_CACHE.pop(old_key, None)
            if old_entry is not None:
                evicted.append(old_entry[1])
    for old_conn in evicted:
        _discard_writer(old_conn)


def _discard_writer(conn: Optional[sqlite3.Connection]) -> None:
    if conn is None:
        return
    try:
        conn.close()
    except sqlite3.Error:
        pass


def close_cached_writers() -> None:
    """关闭所有缓存的 SQLite 写连接，释放关停、写窗口静默与整库替换前的文件句柄。"""
    with _WRITER_CACHE_LOCK:
        conns = [conn for _owner_tid, conn in _WRITER_CACHE.values()]
        _WRITER_CACHE.clear()
        _WRITER_CACHE_ORDER.clear()
    for conn in conns:
        _discard_writer(conn)


def _read_meta_rows(db_path: Path) -> Optional[Dict[str, Any]]:
    try:
        os.stat(db_path)
    except OSError:
        return None
    conn: Optional[sqlite3.Connection] = None
    try:
        conn = _connect_reader(db_path)
        rows = conn.execute("SELECT key, value FROM registry_meta").fetchall()
    except sqlite3.Error:
        return None
    finally:
        if conn is not None:
            conn.close()
    result: Dict[str, Any] = {}
    for key, value in rows:
        try:
            result[str(key)] = json.loads(value)
        except (TypeError, ValueError):
            result[str(key)] = None
    return result


def _meta_is_active(meta: Optional[Dict[str, Any]]) -> bool:
    return bool(meta) and meta.get("schema_version") == SCHEMA_VERSION and isinstance(
        meta.get("change_seq"), int
    )


def db_is_active(db_path: Path) -> bool:
    """SQLite 主存储是否已完整初始化（有 schema_version 与整数 change_seq）。"""
    return _meta_is_active(_read_meta_rows(db_path))


def read_change_seq(db_path: Path) -> Optional[int]:
    meta = _read_meta_rows(db_path)
    if not meta or meta.get("schema_version") != SCHEMA_VERSION:
        return None
    seq = meta.get("change_seq")
    return seq if isinstance(seq, int) else None


def read_roots_revision(db_path: Path) -> Optional[int]:
    """QIN-775：读取根配置版本；库未激活返回 None（回退旧 JSON 语义）。

    库已激活但从未写过根配置时返回 ``0``——此时根配置确实没变，缓存键稳定
    正是期望行为。
    """
    meta = _read_meta_rows(db_path)
    if not meta or meta.get("schema_version") != SCHEMA_VERSION:
        return None
    revision = meta.get(ROOTS_REVISION_KEY)
    return revision if isinstance(revision, int) else 0


def read_roots_sections(
    db_path: Path, names: Optional[Iterable[str]] = None
) -> Dict[str, Any]:
    """QIN-775：轻量只读根相关 section，不加载、不冻结任何资产行。"""
    return read_sections(db_path, ROOT_SECTIONS if names is None else names)


# ---------------------------------------------------------------------------
# 事务内读写原语
# ---------------------------------------------------------------------------


class RegistryTransaction:
    """注册表 SQLite 写事务内的行级读写原语（由事务上下文提供）。"""

    def __init__(self, conn: sqlite3.Connection) -> None:
        self._conn = conn

    # meta ----------------------------------------------------------------
    def get_meta(self, key: str, default: Any = None) -> Any:
        row = self._conn.execute(
            "SELECT value FROM registry_meta WHERE key=?", (str(key),)
        ).fetchone()
        if row is None:
            return default
        try:
            return json.loads(row[0])
        except (TypeError, ValueError):
            return default

    def set_meta(self, key: str, value: Any) -> None:
        self._conn.execute(
            "INSERT INTO registry_meta(key, value) VALUES(?, ?) "
            "ON CONFLICT(key) DO UPDATE SET value=excluded.value",
            (str(key), _dumps(value)),
        )

    def bump_change_seq(self) -> int:
        seq = self.get_meta("change_seq", 0)
        if not isinstance(seq, int):
            seq = 0
        seq += 1
        self.set_meta("change_seq", seq)
        return seq

    def bump_roots_revision(self) -> int:
        """QIN-775：根配置版本自增（只应由根相关 section 的写原语调用）。"""
        revision = self.get_meta(ROOTS_REVISION_KEY, 0)
        if not isinstance(revision, int):
            revision = 0
        revision += 1
        self.set_meta(ROOTS_REVISION_KEY, revision)
        return revision

    # sections ------------------------------------------------------------
    def get_section(self, name: str, default: Any = None) -> Any:
        row = self._conn.execute(
            "SELECT payload FROM registry_sections WHERE name=?", (str(name),)
        ).fetchone()
        if row is None:
            return default
        return _loads(row[0])

    def has_section(self, name: str) -> bool:
        row = self._conn.execute(
            "SELECT 1 FROM registry_sections WHERE name=?", (str(name),)
        ).fetchone()
        return row is not None

    def set_section(self, name: str, value: Any) -> None:
        self.set_section_payload(name, _dumps(value))

    def set_section_payload(
        self, name: str, payload: str, *, bump_roots: bool = True
    ) -> None:
        self._conn.execute(
            "INSERT INTO registry_sections(name, payload) VALUES(?, ?) "
            "ON CONFLICT(name) DO UPDATE SET payload=excluded.payload",
            (str(name), payload),
        )
        # QIN-775：根相关 section 的写入自动推进根配置版本，业务入口无需记得调用，
        # 从根上杜绝漏 bump 导致运行中任务感知不到根配置变化。
        if bump_roots and str(name) in ROOT_SECTIONS:
            self.bump_roots_revision()

    def delete_section(self, name: str, *, bump_roots: bool = True) -> None:
        self._conn.execute(
            "DELETE FROM registry_sections WHERE name=?", (str(name),)
        )
        if bump_roots and str(name) in ROOT_SECTIONS:
            self.bump_roots_revision()

    def iter_section_payloads(self) -> List[Tuple[str, str]]:
        return [
            (str(name), payload)
            for name, payload in self._conn.execute(
                "SELECT name, payload FROM registry_sections"
            )
        ]

    # assets --------------------------------------------------------------
    def get_asset(self, asset_id: str) -> Optional[Dict[str, Any]]:
        row = self._conn.execute(
            "SELECT payload FROM registry_assets WHERE asset_id=?",
            (str(asset_id),),
        ).fetchone()
        if row is None:
            return None
        return _loads(row[0])

    def find_asset_by_identity(
        self, root_id: Optional[str], canonical_relpath: Optional[str]
    ) -> Optional[Tuple[str, Dict[str, Any]]]:
        """按 (root_id, canonical_relpath) 定位既有资产；同身份多行时取插入序最后一条（与旧 dict 覆盖语义一致）。"""
        if not root_id or not canonical_relpath:
            return None
        row = self._conn.execute(
            "SELECT asset_id, payload FROM registry_assets "
            "WHERE root_id=? AND canonical_relpath=? ORDER BY rowid DESC LIMIT 1",
            (str(root_id), str(canonical_relpath)),
        ).fetchone()
        if row is None:
            return None
        return str(row[0]), _loads(row[1])

    def find_assets_by_relpath(
        self, canonical_relpath: Optional[str]
    ) -> List[Tuple[str, Dict[str, Any]]]:
        if not canonical_relpath:
            return []
        rows = self._conn.execute(
            "SELECT asset_id, payload FROM registry_assets "
            "WHERE canonical_relpath=? ORDER BY rowid",
            (str(canonical_relpath),),
        ).fetchall()
        return [(str(asset_id), _loads(payload)) for asset_id, payload in rows]

    def find_unidentified_asset_by_relpath(
        self, canonical_relpath: Optional[str]
    ) -> Optional[Tuple[str, Dict[str, Any]]]:
        """查找缺少 root_id 的旧资产（同 relpath 多行时取插入序最后一条）。"""
        if not canonical_relpath:
            return None
        row = self._conn.execute(
            "SELECT asset_id, payload FROM registry_assets "
            "WHERE canonical_relpath=? AND (root_id IS NULL OR root_id='') "
            "ORDER BY rowid DESC LIMIT 1",
            (str(canonical_relpath),),
        ).fetchone()
        if row is None:
            return None
        return str(row[0]), _loads(row[1])

    def upsert_asset(self, asset_id: str, record: Any) -> None:
        self.upsert_asset_payload(str(asset_id), _dumps(record), record)

    def upsert_asset_payload(self, asset_id: str, payload: str, record: Any) -> None:
        root_id, canonical = _asset_identity_columns(record)
        self._conn.execute(
            "INSERT INTO registry_assets(asset_id, root_id, canonical_relpath, payload) "
            "VALUES(?, ?, ?, ?) "
            "ON CONFLICT(asset_id) DO UPDATE SET "
            "root_id=excluded.root_id, "
            "canonical_relpath=excluded.canonical_relpath, "
            "payload=excluded.payload",
            (str(asset_id), root_id, canonical, payload),
        )

    def delete_asset(self, asset_id: str) -> None:
        self._conn.execute(
            "DELETE FROM registry_assets WHERE asset_id=?", (str(asset_id),)
        )

    def iter_asset_payloads(self) -> List[Tuple[str, str]]:
        return [
            (str(asset_id), payload)
            for asset_id, payload in self._conn.execute(
                "SELECT asset_id, payload FROM registry_assets ORDER BY rowid"
            )
        ]

    def clear_all(self) -> None:
        self._conn.execute("DELETE FROM registry_assets")
        self._conn.execute("DELETE FROM registry_sections")


def _write_full_payload_in_tx(
    tx: RegistryTransaction, payload: Dict[str, Any], *, bump_roots: bool = True
) -> None:
    tx.clear_all()
    for name, value in payload.items():
        if name == "assets":
            continue
        # 整库写回时逐 section 自动 bump 会重复自增，由调用方统一 bump 一次。
        tx.set_section_payload(
            str(name), _dumps(value), bump_roots=bump_roots
        )
    assets = payload.get("assets")
    if isinstance(assets, dict):
        for asset_id, record in assets.items():
            tx.upsert_asset_payload(str(asset_id), _dumps(record), record)


# ---------------------------------------------------------------------------
# 全量读 / 整库替换（迁移与外部 JSON 重导入）
# ---------------------------------------------------------------------------


def read_full_with_seq(db_path: Path) -> Optional[Tuple[Dict[str, Any], int]]:
    """单个只读事务内同取 ``change_seq`` 与全量状态，保证签名与内容一致。"""
    if not db_is_active(db_path):
        return None
    conn: Optional[sqlite3.Connection] = None
    try:
        conn = _connect_reader(db_path)
        conn.execute("BEGIN")
        try:
            meta_rows = dict(
                conn.execute("SELECT key, value FROM registry_meta").fetchall()
            )
            seq_raw = meta_rows.get("change_seq")
            if seq_raw is None:
                _rollback_quietly(conn)
                return None
            seq = int(json.loads(seq_raw))
            sections: Dict[str, Any] = {}
            for name, payload in conn.execute(
                "SELECT name, payload FROM registry_sections"
            ):
                sections[str(name)] = _loads(payload)
            assets: Dict[str, Any] = {}
            for asset_id, payload in conn.execute(
                "SELECT asset_id, payload FROM registry_assets ORDER BY rowid"
            ):
                assets[str(asset_id)] = _loads(payload)
            conn.execute("COMMIT")
        except BaseException:
            _rollback_quietly(conn)
            raise
    except (sqlite3.Error, ValueError, TypeError):
        return None
    finally:
        if conn is not None:
            conn.close()
    sections["assets"] = assets
    return sections, seq


def load_full(db_path: Path) -> Optional[Dict[str, Any]]:
    pair = read_full_with_seq(db_path)
    return pair[0] if pair is not None else None


def read_sections(db_path: Path, names: Iterable[str]) -> Dict[str, Any]:
    """只读指定顶层 section；库不存在/未激活/读取失败返回空表。"""
    name_list = [str(name) for name in names]
    if not name_list:
        return {}
    conn: Optional[sqlite3.Connection] = None
    try:
        conn = _connect_reader(db_path)
        placeholders = ",".join("?" for _ in name_list)
        rows = conn.execute(
            "SELECT name, payload FROM registry_sections WHERE name IN (%s)"  # noqa: S608 - 仅由参数化占位符拼接
            % placeholders,
            name_list,
        ).fetchall()
    except sqlite3.Error:
        return {}
    finally:
        if conn is not None:
            conn.close()
    result: Dict[str, Any] = {}
    for name, payload in rows:
        try:
            result[str(name)] = _loads(payload)
        except (TypeError, ValueError):
            continue
    return result


def has_section(db_path: Path, name: str) -> bool:
    conn: Optional[sqlite3.Connection] = None
    try:
        conn = _connect_reader(db_path)
        row = conn.execute(
            "SELECT 1 FROM registry_sections WHERE name=?", (str(name),)
        ).fetchone()
    except sqlite3.Error:
        return False
    finally:
        if conn is not None:
            conn.close()
    return row is not None


def replace_full(
    db_path: Path,
    payload: Dict[str, Any],
    *,
    legacy_signature: Optional[Tuple[str, int, int, int]],
) -> int:
    """单事务整库替换；返回新的 change_seq。

    - 新库（首次迁移）：change_seq 从 1 开始；
    - 已激活库（外部 JSON 重导入 / ``write()``）：在原 change_seq 基础上 +1。
    """
    db_path.parent.mkdir(parents=True, exist_ok=True)
    evict_cached_writer(db_path)
    conn = _connect(db_path)
    try:
        conn.execute("PRAGMA journal_mode=WAL")
        conn.execute("BEGIN IMMEDIATE")
        try:
            previous_seq = 0
            try:
                row = conn.execute(
                    "SELECT value FROM registry_meta WHERE key='change_seq'"
                ).fetchone()
                if row is not None:
                    parsed = json.loads(row[0])
                    if isinstance(parsed, int):
                        previous_seq = parsed
            except (sqlite3.Error, TypeError, ValueError):
                previous_seq = 0
            _ensure_schema(conn)
            tx = RegistryTransaction(conn)
            _write_full_payload_in_tx(tx, payload, bump_roots=False)
            # QIN-775：整库替换会清空再重写全部 section，根的增删都算变更，统一 bump 一次。
            tx.bump_roots_revision()
            next_seq = previous_seq + 1
            tx.set_meta("schema_version", SCHEMA_VERSION)
            tx.set_meta("change_seq", next_seq)
            tx.set_meta(
                "legacy_json_signature",
                _signature_to_meta(legacy_signature) if legacy_signature else None,
            )
            commit_registry_transaction(conn)
            return next_seq
        except BaseException:
            _rollback_quietly(conn)
            raise
    finally:
        conn.close()


def external_json_changed(registry_path: Path) -> bool:
    """只读探测外部是否写入了签名不同的 ``asset_registry.json``（不取写锁）。"""
    db_path = db_path_for_registry(registry_path)
    meta = _read_meta_rows(db_path)
    if not _meta_is_active(meta):
        return False
    signature = file_signature(registry_path)
    if _signature_is_absent(signature):
        return False
    recorded = _signature_from_meta(meta.get("legacy_json_signature"))
    return recorded != signature


def sync_external_json_locked(
    registry_path: Path,
    namespace: str,
    *,
    strict: bool = False,
    legacy_state: Any = None,
    global_storage: bool = True,
    _preloaded_meta: Optional[Dict[str, Any]] = None,
) -> bool:
    """检测并导入外部新写入的 ``asset_registry.json``（调用方须持有注册表锁）。

    仅当 SQLite 已激活、JSON 文件存在且签名不同于 ``legacy_json_signature``
    时整库重导入（JSON 为新真源）。JSON 损坏时绝不覆盖 SQLite：``strict=True``
    抛 ``OSError`` 拒绝写入，``strict=False``（只读路径）返回 False 继续用库。
    """
    db_path = db_path_for_registry(registry_path)
    meta = (
        _preloaded_meta
        if _preloaded_meta is not None
        else _read_meta_rows(db_path)
    )
    if not _meta_is_active(meta):
        return False
    signature = file_signature(registry_path)
    if _signature_is_absent(signature):
        return False
    recorded = _signature_from_meta(meta.get("legacy_json_signature"))
    if recorded == signature:
        return False
    try:
        if global_storage:
            value, ok = storage.load_with_status(namespace, None)
            if not ok or value is None or not isinstance(value, dict):
                raise OSError("asset_registry.json 无法解析，已拒绝覆盖 SQLite 注册表")
        else:
            value = legacy_state.read()
            if not isinstance(value, dict):
                raise OSError("asset_registry.json 无法解析，已拒绝覆盖 SQLite 注册表")
        # 解析期间若外部再次原子替换文件，以最新签名记录，避免把旧内容钉在新签名上。
        signature_after = file_signature(registry_path)
        if signature_after != signature and not _signature_is_absent(signature_after):
            signature = signature_after
        storage.guard_write()
        replace_full(db_path, value, legacy_signature=signature)
        return True
    except Exception:
        if strict:
            raise
        return False


# ---------------------------------------------------------------------------
# 兼容门面：替代 ``storage.JsonState(NS_REGISTRY, _blank)``
# ---------------------------------------------------------------------------


class RegistryState:
    """``asset_registry`` 状态门面：SQLite 行级主存储 + 旧 JSON 兼容读写。"""

    def __init__(
        self,
        root: Path,
        namespace: str,
        default_factory: Callable[[], Any],
        *,
        legacy_state: Any,
        global_storage: bool = True,
    ) -> None:
        self._root = Path(root)
        self._namespace = namespace
        self._default_factory = default_factory
        self._legacy_state = legacy_state
        self._global_storage = bool(global_storage)

    @property
    def namespace(self) -> str:
        return self._namespace

    @property
    def root(self) -> Path:
        return self._root

    def _json_path(self) -> Path:
        return self._root / _safe_namespace_filename(self._namespace)

    def _db_path(self) -> Path:
        return db_path_for_registry(self._json_path())

    def _lock(self):
        return storage.namespace_lock(self._namespace)

    def sqlite_active(self) -> bool:
        """SQLite 主存储是否已激活（只读探测，不触发迁移与写盘）。"""
        return db_is_active(self._db_path())

    def _legacy_read(self) -> Any:
        value = self._legacy_state.read()
        if value is None:
            return self._default_factory()
        return value

    def _read_legacy_for_migration(self) -> Dict[str, Any]:
        """迁移读：JSON 损坏/格式非法一律 fail closed，绝不覆盖旧文件。"""
        if self._global_storage:
            value, ok = storage.load_with_status(self._namespace, None)
            if not ok:
                raise OSError("无法读取 asset_registry.json，已拒绝迁移覆盖")
            if value is None:
                return self._default_factory()
        else:
            value = self._legacy_state.read()
            if value is None:
                return self._default_factory()
        if not isinstance(value, dict):
            raise OSError("asset_registry.json 内容格式无效，已拒绝迁移覆盖")
        return value

    def _sync_external_locked(
        self, *, strict: bool, _preloaded_meta: Optional[Dict[str, Any]] = None
    ) -> bool:
        return sync_external_json_locked(
            self._json_path(),
            self._namespace,
            strict=strict,
            legacy_state=None if self._global_storage else self._legacy_state,
            global_storage=self._global_storage,
            _preloaded_meta=_preloaded_meta,
        )

    # 读接口 --------------------------------------------------------------
    def read(self) -> Any:
        with self._lock():
            db_path = self._db_path()
            if db_is_active(db_path):
                with contextlib.suppress(Exception):  # 外部 JSON 同步失败时回退既有 SQLite 快照
                    self._sync_external_locked(strict=False)
                loaded = load_full(db_path)
                if loaded is not None:
                    return loaded
            return self._legacy_read()

    def read_section(self, name: str, default: Any = None) -> Any:
        """只读单个顶层 section：SQLite 激活读库，否则走既有一致性读路径。"""
        with self._lock():
            db_path = self._db_path()
            if db_is_active(db_path):
                with contextlib.suppress(Exception):  # 外部 JSON 同步失败时回退既有 SQLite 快照
                    self._sync_external_locked(strict=False)
                sections = read_sections(db_path, (name,))
                if name in sections:
                    return sections[name]
                return default
            value = self._legacy_read()
            if isinstance(value, dict) and name in value:
                return value[name]
            return default

    # 写接口 --------------------------------------------------------------
    def write(self, payload: Any) -> None:
        with self._lock():
            db_path = self._db_path()
            if db_is_active(db_path):
                storage.guard_write()
                if not isinstance(payload, dict):
                    raise TypeError("注册表状态必须为对象")
                signature = file_signature(self._json_path())
                evict_cached_writer(db_path)
                replace_full(db_path, payload, legacy_signature=signature)
                return
            self._legacy_state.write(payload)

    def mutate(self, mutator: Callable[[Any], Any]) -> Any:
        with self._lock():
            storage.guard_write()
            db_path = self._db_path()
            if db_is_active(db_path):
                return self._mutate_sqlite_locked(mutator)
            return self._migrate_and_mutate_locked(mutator)

    def update_section(self, name: str, updater: Callable[[Any], Any]) -> Any:
        """单 section 级读改写：只写该 section，不加载/重写全库。"""
        with self._lock():
            storage.guard_write()
            db_path = self._db_path()
            if not db_is_active(db_path):
                def mutate(raw: Dict[str, Any]) -> Any:
                    base = raw.get(name)
                    if base is None:
                        base = {}
                    result = updater(base)
                    raw[name] = base if result is None else result
                    return result

                return self.mutate(mutate)
            self._sync_external_locked(strict=True)
            conn = _connect(db_path)
            try:
                conn.execute("BEGIN IMMEDIATE")
                try:
                    tx = RegistryTransaction(conn)
                    current = tx.get_section(name, None)
                    base = current if current is not None else {}
                    result = updater(base)
                    new_value = base if result is None else result
                    tx.set_section(name, new_value)
                    tx.bump_change_seq()
                    commit_registry_transaction(conn)
                except BaseException:
                    _rollback_quietly(conn)
                    raise
            finally:
                conn.close()
            return result

    @contextmanager
    def asset_batch_transaction(self) -> Iterator[Optional[RegistryTransaction]]:
        """富化热路径写事务：不加载全库；SQLite 未激活时 yield None 供调用方回退。

        QIN-722：命中已激活 SQLite 后复用缓存的写连接，避免每个富化批次为
        新建/关闭连接付出 WAL 首次写与关闭检查点的磁盘同步开销；事务异常或
        只读窗口收紧时立即丢弃缓存连接，绝不跨失败复用半事务状态。

        QIN-730：缓存写连接记录创建线程归属，跨线程取用时由
        ``_take_cached_writer`` 关闭丢弃并按当前线程重建；缓存连接以
        ``check_same_thread=False`` 创建，使跨线程驱逐/关闭可真正释放文件句柄。
        """
        with self._lock():
            db_path = self._db_path()
            try:
                os.stat(db_path)
            except OSError:
                yield None
                return
            conn = _take_cached_writer(db_path)
            try:
                if conn is not None and conn.in_transaction:
                    _rollback_quietly(conn)
                if conn is None:
                    conn = _connect(db_path, check_same_thread=False)
                meta = _read_conn_meta(conn)
                if not _meta_is_active(meta):
                    _discard_writer(conn)
                    conn = None
                    yield None
                    return
                try:
                    storage.guard_write()
                except BaseException:
                    _discard_writer(conn)
                    conn = None
                    raise
                self._sync_external_locked(strict=True, _preloaded_meta=meta)
                conn.execute("BEGIN IMMEDIATE")
                tx = RegistryTransaction(conn)
                try:
                    yield tx
                    commit_registry_transaction(conn)
                except BaseException:
                    _rollback_quietly(conn)
                    _discard_writer(conn)
                    conn = None
                    raise
                _store_cached_writer(db_path, conn)
                conn = None
            finally:
                if conn is not None:
                    _discard_writer(conn)

    # 内部写路径 ----------------------------------------------------------
    def _migrate_and_mutate_locked(self, mutator: Callable[[Any], Any]) -> Any:
        db_path = self._db_path()
        json_path = self._json_path()
        legacy_signature = file_signature(json_path)
        payload = self._read_legacy_for_migration()
        result = mutator(payload)
        if not isinstance(payload, dict):
            raise TypeError("注册表状态必须为对象")
        try:
            replace_full(db_path, payload, legacy_signature=legacy_signature)
        except BaseException:
            _remove_inactive_db_files(db_path)
            raise
        return result

    def _mutate_sqlite_locked(self, mutator: Callable[[Any], Any]) -> Any:
        db_path = self._db_path()
        self._sync_external_locked(strict=True)
        if not db_is_active(db_path):
            return self._migrate_and_mutate_locked(mutator)
        # 先在只读快照上执行 mutator，再开写事务落差分：与旧 JSON 门面一致，
        # mutator 内部允许可重入再次调用 mutate() 提交并发写入，不能外层先持
        # BEGIN IMMEDIATE 把内层写连接锁死（QIN-581 并发提交回归依赖）。
        reader = _connect_reader(db_path)
        try:
            reader.execute("BEGIN")
            try:
                section_payloads = {
                    str(name): payload
                    for name, payload in reader.execute(
                        "SELECT name, payload FROM registry_sections"
                    )
                }
                asset_payloads = {
                    str(asset_id): payload
                    for asset_id, payload in reader.execute(
                        "SELECT asset_id, payload FROM registry_assets ORDER BY rowid"
                    )
                }
                reader.execute("COMMIT")
            except BaseException:
                _rollback_quietly(reader)
                raise
        finally:
            reader.close()
        raw: Dict[str, Any] = {}
        for name, payload in section_payloads.items():
            raw[name] = _loads(payload)
        assets: Dict[str, Any] = {}
        for asset_id, payload in asset_payloads.items():
            assets[asset_id] = _loads(payload)
        raw["assets"] = assets
        result = mutator(raw)
        if not isinstance(raw, dict):
            raise TypeError("注册表状态必须为对象")
        conn = _connect(db_path)
        try:
            conn.execute("BEGIN IMMEDIATE")
            try:
                tx = RegistryTransaction(conn)
                changed = self._persist_diff_in_tx(
                    tx, raw, section_payloads, asset_payloads
                )
                if changed:
                    tx.bump_change_seq()
                commit_registry_transaction(conn)
            except BaseException:
                _rollback_quietly(conn)
                raise
        finally:
            conn.close()
        return result

    @staticmethod
    def _persist_diff_in_tx(
        tx: RegistryTransaction,
        raw: Dict[str, Any],
        original_sections: Dict[str, str],
        original_assets: Dict[str, str],
    ) -> bool:
        """只写与原始行/节不同的部分；返回是否有任何变更。"""
        changed = False
        new_sections: Dict[str, str] = {}
        for name, value in raw.items():
            if name == "assets":
                continue
            new_sections[str(name)] = _dumps(value)
        for name, payload in new_sections.items():
            if original_sections.get(name) != payload:
                tx.set_section_payload(name, payload)
                changed = True
        for name in original_sections:
            if name not in new_sections:
                tx.delete_section(name)
                changed = True
        new_assets = raw.get("assets")
        if not isinstance(new_assets, dict):
            raise TypeError("注册表 assets 必须为对象")
        for asset_id, record in new_assets.items():
            key = str(asset_id)
            payload = _dumps(record)
            if original_assets.get(key) != payload:
                tx.upsert_asset_payload(key, payload, record)
                changed = True
        for asset_id in original_assets:
            if asset_id not in new_assets:
                tx.delete_asset(asset_id)
                changed = True
        return changed