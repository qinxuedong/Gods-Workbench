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

"""三态运行目录解析、命名空间并发锁与原子 JSON 状态读写。"""

from __future__ import annotations

import contextlib
import json
import os
import threading
import time
from collections.abc import Callable, Iterator
from pathlib import Path
from typing import Any

from gw.core.errors import CleanroomException
from gw.core.runtime_paths import RuntimePathError, resolve_runtime_paths
from gw.core.write_window import guard_write


DATA_DIR_ENV = "GW_DATA_DIR"

DEFAULT_FOLDER = "GodsWorkbench"

_LOCK = threading.RLock()

_NAMESPACE_LOCKS: dict[str, threading.RLock] = {}

def data_root() -> Path:
    """返回当前运行态已通过三根路径校验的 JSON 数据根。"""
    try:
        return resolve_runtime_paths().data_root
    except RuntimePathError as exc:
        raise CleanroomException(400, exc.code, str(exc)) from None

def write_file_atomic(target: Path, data: bytes) -> int:
    """使用同目录唯一 .part 临时文件 + fsync + os.replace 原子落盘，失败时清理半文件。"""
    import uuid

    partial = target.parent / f".{target.name}.{uuid.uuid4().hex[:8]}.part"
    try:
        with partial.open("wb") as handle:
            handle.write(data)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(partial, target)
    except Exception:
        try:
            partial.unlink(missing_ok=True)
        except OSError:
            pass
        raise
    return len(data)

def namespace_lock(namespace: str) -> threading.RLock:
    """返回指定存储命名空间的进程内重入锁。"""
    with _LOCK:
        lock = _NAMESPACE_LOCKS.get(namespace)
        if lock is None:
            lock = threading.RLock()
            _NAMESPACE_LOCKS[namespace] = lock
        return lock

def file_for(namespace: str) -> Path:
    """返回指定命名空间快照落盘的绝对 JSON 路径。"""
    safe = "".join(ch for ch in namespace if ch.isalnum() or ch in "-_.")
    if not safe:
        raise CleanroomException(400, "INVALID_NAMESPACE", "存储命名空间不合法")
    return data_root() / (safe + ".json")

_file_for = file_for

def load(namespace: str, default: Any = None) -> Any:
    """读取命名空间快照；文件不存在或损坏时返回默认值，不抛出。"""
    path = _file_for(namespace)
    with namespace_lock(namespace):
        if not path.exists():
            return default
        try:
            with open(path, encoding="utf-8") as handle:
                return json.load(handle)
        except (OSError, json.JSONDecodeError):
            return default

def load_with_status(namespace: str, default: Any = None) -> tuple[Any, bool]:
    """只读辅助：返回 ``(数据, 是否成功)``，供只读快照区分「空态」与「读失败」。

    ``load`` 在文件不存在或文件损坏时都返回同一个 ``default``，调用方无法区分；
    若把损坏时的空默认按稳定文件签名钉进缓存，注册表修复前会一直返回空库
    （满足「读失败不缓存」不变量）。本函数只委托 ``load`` 一次，额外用
    「读之前文件是否存在」判定：

    - 文件不存在 → ``(default, True)``：合法空态；
    - 文件存在且解析出非 ``None`` → ``(数据, True)``；
    - 文件存在但返回 ``None``（解析失败 / 内容就是 null）→ ``(default, False)``。

    ``load`` / ``save`` 的语义与签名均不变；``save`` 仍是唯一落盘入口，
    ``load`` 仍是唯一读盘点，便于测试按调用次数精确统计解析开销。
    """
    path = _file_for(namespace)
    existed = path.exists()
    with namespace_lock(namespace):
        value = load(namespace, None)
    if value is None:
        return default, not existed
    return value, True

def save(namespace: str, payload: Any) -> None:
    """原子写入命名空间快照：先写临时文件再替换，避免半截文件。

    写窗口关闭（迁移/只读）时抛 ``WriteWindowClosed``，由路由层映射 503。
    """
    guard_write()
    path = _file_for(namespace)
    with namespace_lock(namespace):
        path.parent.mkdir(parents=True, exist_ok=True)
        tmp = path.with_name(path.name + ".tmp")
        try:
            with open(tmp, "w", encoding="utf-8", newline="\n") as handle:
                json.dump(payload, handle, ensure_ascii=False, indent=1, sort_keys=True)
                handle.flush()
                os.fsync(handle.fileno())
            os.replace(tmp, path)
        except Exception:
            with contextlib.suppress(OSError):
                tmp.unlink(missing_ok=True)
            raise

def save_ephemeral(namespace: str, payload: Any) -> None:
    """原子写入可重建的进度快照：保留 tmp+os.replace，省略高频 os.fsync。

    仅用于扫描/富化过程进度上报；入队、批提交、终态与收据仍必须走 ``save()``。
    """
    guard_write()
    path = _file_for(namespace)
    with namespace_lock(namespace):
        path.parent.mkdir(parents=True, exist_ok=True)
        tmp = path.with_name(path.name + ".tmp")
        with open(tmp, "w", encoding="utf-8", newline="\n") as handle:
            json.dump(payload, handle, ensure_ascii=False, separators=(",", ":"))
            handle.flush()
        os.replace(tmp, path)

class JsonState:
    """命名空间内的 JSON 状态容器：读改写全程持锁，写入原子落盘。"""

    def __init__(self, namespace: str, default_factory: Callable[[], Any]) -> None:
        self._namespace = namespace
        self._default_factory = default_factory

    @property
    def namespace(self) -> str:
        return self._namespace

    def read(self) -> Any:
        value = load(self._namespace, None)
        if value is None:
            return self._default_factory()
        return value

    def write(self, payload: Any) -> None:
        save(self._namespace, payload)

    def mutate(self, mutator: Callable[[Any], Any]) -> Any:
        """在命名空间锁内完成读-改-写，返回 mutator 结果。"""
        with namespace_lock(self._namespace):
            state = self.read()
            result = mutator(state)
            self.write(state)
            return result

def now_iso() -> str:
    """统一 ISO 8601 UTC 时间戳（秒精度），供审计与排序使用。"""
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())

def next_sequence(prefix: str, existing: Iterator[str]) -> str:
    """按既有稳定 ID 推导下一个确定性序号 ID，禁止随机数/uuid。"""
    max_seen = 0
    for item in existing:
        if not isinstance(item, str) or not item.startswith(prefix):
            continue
        tail = item[len(prefix):]
        if tail.isdigit():
            max_seen = max(max_seen, int(tail))
    return f"{prefix}{max_seen + 1:04d}"
