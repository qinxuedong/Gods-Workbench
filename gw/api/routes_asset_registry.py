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

"""素材注册表 API 聚合入口与兼容门面。

真实数据源：`gw.asset_registry.repository`（core.storage.JsonState 命名空间
`asset_registry`）+ 允许根目录内的真实本机文件 + ffmpeg/ffprobe 真实媒体处理。

子路由下沉至 `gw.asset_registry.router.*`，本模块负责统一挂载 `router`
（`/api/asset-registry`）与 `unassigned_router`（`/api/assets`），并保持既有导出符号
（含 `_encode_shot_query`）与测试 monkeypatch 透明广播兼容。
"""

from __future__ import annotations

import atexit
import contextlib
import sys
import types
from typing import Any

from fastapi import APIRouter, Depends, Header, status

from gw.asset_registry import dedup_confirm, governance, index_jobs, media_probe
from gw.asset_registry import repository as repo
from gw.asset_registry.router import (
    assets as _assets_mod,
)
from gw.asset_registry.router import (
    common as _common_mod,
)
from gw.asset_registry.router import (
    folders_prefs as _folders_prefs_mod,
)
from gw.asset_registry.router import (
    jobs as _jobs_mod,
)
from gw.asset_registry.router import (
    model_downloads as _model_downloads_mod,
)
from gw.asset_registry.router import (
    root_aliases as _root_aliases_mod,
)
from gw.asset_registry.router import (
    shot_search as _shot_search_mod,
)
from gw.asset_registry.router import (
    unassigned as _unassigned_mod,
)
from gw.asset_registry.router import (
    vector_runtime as _vector_runtime_mod,
)
from gw.asset_registry.router import (
    vectors_labels as _vectors_labels_mod,
)
from gw.asset_registry.router import (
    versions as _versions_mod,
)
from gw.asset_registry.router.common import (
    _annotate_has_provenance,
    _media_type,
    _read_auth,
    configure_cross_domain_hooks,
)
from gw.asset_registry.router.model_downloads import (
    _MODEL_DOWNLOAD_CANCEL_EVENTS,
    _MODEL_DOWNLOAD_ERROR_MESSAGES,
    _MODEL_DOWNLOAD_LOCK,
    _MODEL_DOWNLOAD_RECOVERED,
    _MODEL_DOWNLOAD_SHUTDOWN_ROOTS,
    _MODEL_DOWNLOAD_TERMINAL,
    _MODEL_DOWNLOAD_THREADS,
    _recover_model_download_state,
    shutdown_model_downloads,
)
from gw.asset_registry.router.vector_runtime import (
    _QUERY_EMBED_CACHE,
    _QUERY_EMBED_CACHE_LOCK,
    _QUERY_EMBED_CACHE_MAX_ENTRIES,
    _QUERY_EMBED_CACHE_STATS,
    _SHOT_VECTOR_EMBEDDER,
    _SHOT_VECTOR_EMBEDDER_KEY,
    _SHOT_VECTOR_EMBEDDER_LOCK,
    _encode_shot_query,
)
from gw.asset_registry.router.versions import _render_lut_asset
from gw.asset_registry.service import DATA_STATUS_OK, default_asset_registry_service
from gw.core import storage
from gw.core.asset_visibility import asset_request_scope
from gw.projects_hub.service import default_projects_service
from gw.settings.service import (
    default_storage_allowed_roots_service,
    default_storage_settings_service,
)

router = APIRouter(
    prefix="/api/asset-registry",
    tags=["asset-registry"],
    dependencies=[Depends(asset_request_scope)],
)
unassigned_router = APIRouter(
    prefix="/api/assets",
    tags=["asset-registry"],
    dependencies=[Depends(asset_request_scope)],
)


@router.get("", summary="读取素材注册表总览", status_code=status.HTTP_200_OK)
def get_registry_root(
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    _read_auth(authorization, x_user_role)
    raw = repo.state().read()
    from gw.core.asset_visibility import asset_visible

    hidden_filter = repo.mounted_asset_hidden_filter()
    return {
        "registry": "asset-registry",
        "revision": raw["revision"],
        "assets": [
            _annotate_has_provenance(item)
            for item in repo.annotate_asset_provenance(
                [a for a in raw["assets"].values() if asset_visible(a) and not hidden_filter(a)],
                raw=raw,
            )
        ],
        "features": repo.features_snapshot()["features"],
        "backend": "json-state",
        "data_status": DATA_STATUS_OK,
        "data_gaps": [],
    }


def _resolve_workflow_asset_file(context: Any, asset_id: str) -> Any:
    from gw.god_workflow import registry as workflow_registry

    return workflow_registry.resolve_asset_file(context, asset_id)


def _media_cache_root_relative() -> Any:
    from gw.media import repository as media_repo

    return media_repo.cache_root_relative()


def _decode_keyframe_to_memory(source: Any, sample_sec: float) -> bytes:
    from gw.media.keyframe_extractor import decode_keyframe_to_memory

    return decode_keyframe_to_memory(source, sample_sec)


def _lut_render_module() -> Any:
    from gw.media import lut_render

    return lut_render


configure_cross_domain_hooks(
    resolve_workflow_asset_file=_resolve_workflow_asset_file,
    media_cache_root_relative=_media_cache_root_relative,
    decode_keyframe_to_memory=_decode_keyframe_to_memory,
    lut_render_module=_lut_render_module,
)

router.include_router(_jobs_mod.router)
router.include_router(_assets_mod.router)
router.include_router(_vectors_labels_mod.router)
router.include_router(_shot_search_mod.router)
router.include_router(_versions_mod.router)
router.include_router(_root_aliases_mod.router)
router.include_router(_folders_prefs_mod.router)
unassigned_router.include_router(_unassigned_mod.router)

atexit.register(shutdown_model_downloads)
with contextlib.suppress(Exception):  # 兼容不支持路由生命周期事件的精简路由器
    router.add_event_handler("startup", lambda: _recover_model_download_state(storage.data_root()))
    router.add_event_handler("shutdown", shutdown_model_downloads)

_DELEGATE_MODULES: tuple[types.ModuleType, ...] = (
    _common_mod,
    _vector_runtime_mod,
    _model_downloads_mod,
    _vectors_labels_mod,
    _shot_search_mod,
    _assets_mod,
    _versions_mod,
    _jobs_mod,
    _root_aliases_mod,
    _folders_prefs_mod,
    _unassigned_mod,
)


class _AssetRegistryRoutesFacadeModule(types.ModuleType):
    """兼容门面：同步 monkeypatch 到各领域路由子模块，并支持按需读取子模块符号。"""

    def __getattr__(self, name: str) -> Any:
        for mod in _DELEGATE_MODULES:
            if name in mod.__dict__:
                return mod.__dict__[name]
        raise AttributeError(f"module {__name__!r} has no attribute {name!r}")

    def __setattr__(self, name: str, value: Any) -> None:
        super().__setattr__(name, value)
        if name.startswith("__") and name.endswith("__"):
            return
        for mod in _DELEGATE_MODULES:
            if name in mod.__dict__:
                setattr(mod, name, value)

    def __delattr__(self, name: str) -> None:
        was_in_facade = name in self.__dict__
        if was_in_facade:
            super().__delattr__(name)
        if name in _FACADE_INITIAL_ATTRS:
            for mod in _DELEGATE_MODULES:
                if name in mod.__dict__:
                    delattr(mod, name)
        elif not was_in_facade:
            raise AttributeError(f"module {__name__!r} has no attribute {name!r}")


_FACADE_INITIAL_ATTRS: frozenset[str] = frozenset(sys.modules[__name__].__dict__.keys())
sys.modules[__name__].__class__ = _AssetRegistryRoutesFacadeModule

__all__ = [
    "router",
    "unassigned_router",
    "_encode_shot_query",
    "_media_type",
    "_render_lut_asset",
    "shutdown_model_downloads",
    "repo",
    "index_jobs",
    "dedup_confirm",
    "governance",
    "media_probe",
    "default_asset_registry_service",
    "default_projects_service",
    "default_storage_settings_service",
    "default_storage_allowed_roots_service",
    "_SHOT_VECTOR_EMBEDDER",
    "_SHOT_VECTOR_EMBEDDER_KEY",
    "_SHOT_VECTOR_EMBEDDER_LOCK",
    "_QUERY_EMBED_CACHE",
    "_QUERY_EMBED_CACHE_LOCK",
    "_QUERY_EMBED_CACHE_MAX_ENTRIES",
    "_QUERY_EMBED_CACHE_STATS",
    "_MODEL_DOWNLOAD_LOCK",
    "_MODEL_DOWNLOAD_THREADS",
    "_MODEL_DOWNLOAD_CANCEL_EVENTS",
    "_MODEL_DOWNLOAD_RECOVERED",
    "_MODEL_DOWNLOAD_SHUTDOWN_ROOTS",
    "_MODEL_DOWNLOAD_TERMINAL",
    "_MODEL_DOWNLOAD_ERROR_MESSAGES",
]
