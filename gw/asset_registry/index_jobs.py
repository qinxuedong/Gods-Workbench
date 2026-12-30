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

"""真实素材索引后台任务兼容门面；单实例、有限队列、持续授权及提交收据。"""

from __future__ import annotations

import contextlib
import logging
import sys
import threading
from types import ModuleType
from typing import Any

from gw.asset_registry import (
    enrich_runner,
    enrich_state,
    index_ai_tasks,
    index_attempt_runner,
    index_commit_items,
    index_concurrency,
    index_enrich_commit,
    index_lifecycle,
    index_media_reuse,
    index_operations,
    index_roots,
    index_scan_walk,
    index_state_store,
    index_submit,
    root_facets,
    scan_commit,
    scan_scheduler,
)
from gw.asset_registry.enrich_runner import _IndexEnrichRunnerMixin
from gw.asset_registry.index_ai_tasks import _IndexAiTasksMixin
from gw.asset_registry.index_attempt_runner import _IndexAttemptRunnerMixin
from gw.asset_registry.index_commit_items import _IndexCommitItemsMixin
from gw.asset_registry.index_enrich_commit import _IndexEnrichCommitMixin
from gw.asset_registry.index_lifecycle import _IndexLifecycleMixin
from gw.asset_registry.index_operations import _IndexOperationsMixin
from gw.asset_registry.index_scan_walk import _IndexScanWalkMixin
from gw.asset_registry.index_submit import _IndexSubmitMixin
from gw.asset_registry.scan_commit import _IndexScanCommitMixin
from gw.asset_registry.scan_scheduler import (
    _shutdown_scan_schedule,
    scan_schedule_service,
)
from gw.core import storage

_LIFECYCLE_LOG = logging.getLogger("gw.asset_registry.index_jobs")

_SUBMODULES: tuple[ModuleType, ...] = (
    index_state_store,
    index_concurrency,
    enrich_state,
    scan_scheduler,
    index_roots,
    root_facets,
    index_media_reuse,
    index_scan_walk,
    index_commit_items,
    scan_commit,
    index_enrich_commit,
    enrich_runner,
    index_ai_tasks,
    index_lifecycle,
    index_operations,
    index_submit,
    index_attempt_runner,
)

_LIVE_BINDING_OWNERS: dict[str, ModuleType] = {
    "_ROOT_FACETS_CACHE": root_facets,
    "_ROOT_FACETS_PATH_STATE_CACHE": root_facets,
    "_ROOT_FACETS_RESULT_CACHE": root_facets,
    "_ROOT_FACETS_RESULT_INFLIGHT": root_facets,
    "_ROOT_FACETS_CACHE_GENERATION": root_facets,
    "_DEVICE_PROBE_CACHE": index_concurrency,
    "_scan_schedule_default": scan_scheduler,
    "_ENRICH_GATES": enrich_state,
}

_BROADCAST_MODULE_NAMES: frozenset[str] = frozenset(
    {
        "os",
        "shutil",
        "subprocess",
        "time",
        "json",
        "sys",
        "storage",
        "workspace_context",
        "generation_metadata",
    }
)

_FACADE_OWNED_NAMES: frozenset[str] = frozenset(
    {
        "_LIFECYCLE_LOG",
        "_SUBMODULES",
        "_LIVE_BINDING_OWNERS",
        "_BROADCAST_MODULE_NAMES",
        "_FACADE_OWNED_NAMES",
        "_SYMBOL_MODULES",
        "_bind_facade_exports",
        "_IndexJobsFacadeModule",
        "IndexJobs",
        "_default",
        "_default_lock",
        "service",
        "shutdown",
        "_active_job_count",
        "_quiesce_asset_index_writes",
        "_register_write_window_host",
        "__all__",
    }
)

_SYMBOL_MODULES: dict[str, tuple[ModuleType, ...]] = {}


class IndexJobs(
    _IndexLifecycleMixin,
    _IndexOperationsMixin,
    _IndexSubmitMixin,
    _IndexAttemptRunnerMixin,
    _IndexScanWalkMixin,
    _IndexScanCommitMixin,
    _IndexCommitItemsMixin,
    _IndexEnrichCommitMixin,
    _IndexEnrichRunnerMixin,
    _IndexAiTasksMixin,
):
    """真实素材索引后台任务服务（单实例、有限队列、持续授权及提交收据）。"""


_default: IndexJobs | None = None
_default_lock = threading.Lock()


def service() -> IndexJobs:
    global _default
    created = False
    with _default_lock:
        root = storage.data_root().resolve()
        if _default is None or _default.root != root or _default.closed:
            if _default is not None:
                _default.shutdown()
            _default = IndexJobs()
            created = True
        current = _default
    if created:
        try:
            scan_schedule_service()
        except Exception:  # noqa: BLE001 - 调度器启动失败不得阻断索引服务
            _LIFECYCLE_LOG.exception("定时增量扫描调度器启动失败")
    return current


def shutdown() -> None:
    """应用关闭只停止自身索引线程，不清理任务、资产和用户文件。"""
    _shutdown_scan_schedule()
    if _default is not None:
        _default.shutdown()
    from gw.asset_registry import store as registry_store

    registry_store.close_cached_writers()
    with contextlib.suppress(Exception):
        from gw.asset_registry.dedup_confirm import shutdown as shutdown_dedup_confirm

        shutdown_dedup_confirm()


def _active_job_count() -> int:
    if _default is None:
        return 0
    return _default.active_job_count()


def _quiesce_asset_index_writes() -> None:
    """写窗口静默时释放富化缓存的 SQLite 写连接，避免迁移/清理被句柄阻塞。"""
    from gw.asset_registry import store as registry_store

    registry_store.close_cached_writers()


def _register_write_window_host() -> None:
    from gw.core.write_window import get_write_window

    get_write_window().register_host(
        "asset_index", _active_job_count, quiesce=_quiesce_asset_index_writes
    )


def _bind_facade_exports() -> list[str]:
    """将 17 个深模块的符号绑定到门面命名空间，并建立 monkeypatch 同步索引。"""
    facade_globals = globals()
    symbol_targets: dict[str, list[ModuleType]] = {
        name: [] for name in _BROADCAST_MODULE_NAMES
    }
    exported: set[str] = {
        "IndexJobs",
        "service",
        "shutdown",
    }

    for mod in _SUBMODULES:
        mod_dict = mod.__dict__
        for name, value in mod_dict.items():
            if name.startswith("__") and name.endswith("__"):
                continue
            if name in _FACADE_OWNED_NAMES:
                continue
            if isinstance(value, ModuleType) and name not in _BROADCAST_MODULE_NAMES:
                continue
            symbol_targets.setdefault(name, []).append(mod)
            if name in _LIVE_BINDING_OWNERS:
                continue
            owner_match = getattr(value, "__module__", None) == mod.__name__
            if name not in facade_globals or owner_match:
                facade_globals[name] = value
            if (
                not name.startswith("_")
                and name != "annotations"
                and getattr(value, "__module__", None)
                not in {"typing", "collections.abc", "__future__"}
            ):
                exported.add(name)

    for name, mods in symbol_targets.items():
        _SYMBOL_MODULES[name] = tuple(mods)
    return sorted(exported)


__all__ = _bind_facade_exports()


class _IndexJobsFacadeModule(ModuleType):
    """门面模块代理：将 setattr/delattr 透明同步至相关深模块。"""

    def __getattr__(self, name: str) -> Any:
        owner = _LIVE_BINDING_OWNERS.get(name)
        if owner is not None:
            return getattr(owner, name)
        raise AttributeError(f"module {self.__name__!r} has no attribute {name!r}")

    def __setattr__(self, name: str, value: Any) -> None:
        owner = _LIVE_BINDING_OWNERS.get(name)
        if owner is not None:
            setattr(owner, name, value)
            for mod in _SYMBOL_MODULES.get(name, ()):
                if mod is not owner:
                    setattr(mod, name, value)
            return
        super().__setattr__(name, value)
        if name not in _FACADE_OWNED_NAMES:
            for mod in _SYMBOL_MODULES.get(name, ()):
                setattr(mod, name, value)

    def __delattr__(self, name: str) -> None:
        owner = _LIVE_BINDING_OWNERS.get(name)
        if owner is not None:
            delattr(owner, name)
            for mod in _SYMBOL_MODULES.get(name, ()):
                if mod is not owner and hasattr(mod, name):
                    delattr(mod, name)
            return
        super().__delattr__(name)
        if name not in _FACADE_OWNED_NAMES:
            for mod in _SYMBOL_MODULES.get(name, ()):
                if hasattr(mod, name):
                    delattr(mod, name)


sys.modules[__name__].__class__ = _IndexJobsFacadeModule
_register_write_window_host()
