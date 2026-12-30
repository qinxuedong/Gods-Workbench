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

"""本地持久化与路径安全兼容门面。

将底层存储职责拆分为 12 个无环深模块后，本门面保留全部既有公开与内部符号重导出，
并通过 `_StorageFacadeModule` 同步桥确保外部 `monkeypatch.setattr` 与可变缓存
真源 100% 行为等价。
"""

from __future__ import annotations

import os as os
import sys
from types import ModuleType
from typing import Any

from gw.core import (
    file_locks as _file_locks,
)
from gw.core import (
    json_state as _json_state,
)
from gw.core import (
    mount_probe as _mount_probe,
)
from gw.core import (
    output_paths as _output_paths,
)
from gw.core import (
    path_security as _path_security,
)
from gw.core import (
    project_archive as _project_archive,
)
from gw.core import (
    project_manifest as _project_manifest,
)
from gw.core import (
    project_media_paths as _project_media_paths,
)
from gw.core import (
    project_workspace_cleanup as _project_workspace_cleanup,
)
from gw.core import (
    project_workspace_paths as _project_workspace_paths,
)
from gw.core import (
    runtime_backup as _runtime_backup,
)
from gw.core import (
    storage_paths as _storage_paths,
)

_SUBMODULES: tuple[ModuleType, ...] = (
    _json_state,
    _path_security,
    _file_locks,
    _runtime_backup,
    _storage_paths,
    _mount_probe,
    _project_workspace_paths,
    _project_media_paths,
    _project_workspace_cleanup,
    _output_paths,
    _project_manifest,
    _project_archive,
)

# 在子模块内部会被重新赋值的缓存真源：始终经 __getattr__/__setattr__ 直通 storage_paths。
_LIVE_BINDING_OWNERS: dict[str, ModuleType] = {
    "_ALLOWED_ROOTS_STATE_CACHE": _storage_paths,
    "_ALLOWED_ROOTS_STATE_PATH_CACHE": _storage_paths,
}

_FACADE_OWNED_NAMES: frozenset[str] = frozenset(
    {
        "_SUBMODULES",
        "_LIVE_BINDING_OWNERS",
        "_FACADE_OWNED_NAMES",
        "_SYMBOL_MODULES",
        "_StorageFacadeModule",
        "_bind_facade_exports",
    }
)

_SYMBOL_MODULES: dict[str, tuple[ModuleType, ...]] = {}


def _bind_facade_exports() -> list[str]:
    """将 12 个深模块的符号绑定到门面命名空间，并建立双向同步索引。"""
    facade_globals = globals()
    symbol_targets: dict[str, list[ModuleType]] = {"os": []}
    exported: set[str] = set()

    for mod in _SUBMODULES:
        mod_dict = mod.__dict__
        if "os" in mod_dict:
            symbol_targets["os"].append(mod)
        for name, value in mod_dict.items():
            if name.startswith("__") and name.endswith("__"):
                continue
            if name in _FACADE_OWNED_NAMES:
                continue
            if isinstance(value, ModuleType) and name != "os":
                continue
            symbol_targets.setdefault(name, []).append(mod)
            if name in _LIVE_BINDING_OWNERS:
                continue
            # 以定义者模块（__module__ 匹配）或首次出现为准绑定到门面。
            owner_match = getattr(value, "__module__", None) == mod.__name__
            if name not in facade_globals or owner_match:
                facade_globals[name] = value
            if (
                not name.startswith("_")
                and name != "annotations"
                and getattr(value, "__module__", None) not in {"typing", "collections.abc", "__future__"}
            ):
                exported.add(name)

    for name, mods in symbol_targets.items():
        _SYMBOL_MODULES[name] = tuple(mods)
    return sorted(exported)


__all__ = _bind_facade_exports()


class _StorageFacadeModule(ModuleType):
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


sys.modules[__name__].__class__ = _StorageFacadeModule
