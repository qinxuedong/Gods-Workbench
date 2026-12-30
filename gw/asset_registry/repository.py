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

"""资产注册表兼容门面。

将底层仓储拆分为 `gw.asset_registry.repo` 下的无环领域深模块后，本门面保留全部既有公开与内部符号重导出，
并通过 `_RepositoryFacadeModule` 同步桥确保外部 `monkeypatch.setattr`（含 `os` 与子模块引用）
与进程内可变缓存真源 100% 行为等价。
"""

from __future__ import annotations

import base64 as base64
import contextlib as contextlib
import copy as copy
import hashlib as hashlib
import importlib.util  # noqa: F401
import io as io
import json as json
import logging as logging
import math as math
import os as os
import re as re
import sqlite3 as sqlite3
import struct as struct
import sys
import threading as threading
import uuid as uuid
import zipfile as zipfile
from types import ModuleType
from typing import Any

from gw.asset_registry import audit_sink as audit_sink
from gw.asset_registry import media_probe as media_probe
from gw.asset_registry import store as registry_store  # noqa: F401
from gw.asset_registry.repo import LIVE_BINDING_OWNERS as _LIVE_BINDING_OWNERS
from gw.asset_registry.repo import SUBMODULES as _SUBMODULES
from gw.core import runtime_paths as runtime_paths
from gw.core import storage as storage
from gw.workspaces import context as workspace_context  # noqa: F401

_REEXPORTED_MODULE_NAMES: frozenset[str] = frozenset({
    "base64", "contextlib", "copy", "hashlib", "importlib", "io", "json", "logging",
    "math", "os", "re", "sqlite3", "struct", "threading", "uuid", "zipfile",
    "storage", "registry_store", "audit_sink", "media_probe", "runtime_paths", "workspace_context",
})

_FACADE_OWNED_NAMES: frozenset[str] = frozenset({
    "_SUBMODULES", "_LIVE_BINDING_OWNERS", "_REEXPORTED_MODULE_NAMES",
    "_FACADE_OWNED_NAMES", "_SYMBOL_MODULES",
    "_RepositoryFacadeModule", "_bind_facade_exports",
})

_SYMBOL_MODULES: dict[str, tuple[ModuleType, ...]] = {}


def _bind_facade_exports() -> list[str]:
    """将领域深模块的全部符号绑定到门面命名空间，并建立双向同步索引。"""
    facade_globals = globals()
    symbol_targets: dict[str, list[ModuleType]] = {name: [] for name in _REEXPORTED_MODULE_NAMES}
    exported: set[str] = set(_REEXPORTED_MODULE_NAMES - {"os"})

    for mod in _SUBMODULES:
        mod_dict = mod.__dict__
        for mod_name in _REEXPORTED_MODULE_NAMES:
            if mod_name in mod_dict:
                symbol_targets[mod_name].append(mod)
        for name, value in mod_dict.items():
            if name.startswith("__") and name.endswith("__"):
                continue
            if name in _FACADE_OWNED_NAMES or name in _REEXPORTED_MODULE_NAMES:
                continue
            if isinstance(value, ModuleType):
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


class _RepositoryFacadeModule(ModuleType):
    """门面模块代理：将 setattr/delattr 与实时缓存绑定透明同步至领域深模块。"""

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


sys.modules[__name__].__class__ = _RepositoryFacadeModule
