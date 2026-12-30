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

"""资产注册表领域仓储无环深模块包。"""

from __future__ import annotations

from types import ModuleType

from gw.asset_registry.repo import assets_crud as _assets_crud
from gw.asset_registry.repo import content_labels as _content_labels
from gw.asset_registry.repo import governance_purge as _governance_purge
from gw.asset_registry.repo import image_vectors as _image_vectors
from gw.asset_registry.repo import import_export as _import_export
from gw.asset_registry.repo import index_rebuild as _index_rebuild
from gw.asset_registry.repo import index_scan as _index_scan
from gw.asset_registry.repo import list_filters as _list_filters
from gw.asset_registry.repo import list_query as _list_query
from gw.asset_registry.repo import lut_renders as _lut_renders
from gw.asset_registry.repo import media_paths as _media_paths
from gw.asset_registry.repo import project_entities as _project_entities
from gw.asset_registry.repo import project_manifests as _project_manifests
from gw.asset_registry.repo import project_media as _project_media
from gw.asset_registry.repo import projects_folders as _projects_folders
from gw.asset_registry.repo import relations_tags as _relations_tags
from gw.asset_registry.repo import shot_vectors as _shot_vectors
from gw.asset_registry.repo import shots_content as _shots_content
from gw.asset_registry.repo import snapshots as _snapshots
from gw.asset_registry.repo import store as _store
from gw.asset_registry.repo import structured_query as _structured_query
from gw.asset_registry.repo import user_luts as _user_luts
from gw.asset_registry.repo import vector_settings as _vector_settings

SUBMODULES: tuple[ModuleType, ...] = (
    _list_filters,
    _store,
    _relations_tags,
    _snapshots,
    _vector_settings,
    _media_paths,
    _shots_content,
    _import_export,
    _project_entities,
    _projects_folders,
    _structured_query,
    _user_luts,
    _content_labels,
    _shot_vectors,
    _list_query,
    _image_vectors,
    _index_rebuild,
    _index_scan,
    _lut_renders,
    _project_manifests,
    _assets_crud,
    _project_media,
    _governance_purge,
)

LIVE_BINDING_OWNERS: dict[str, ModuleType] = {
    "_REGISTRY_SNAPSHOT_CACHE": _snapshots,
    "_SNAPSHOT_PATHS_CACHE": _snapshots,
    "_REMOVED_ROOTS_CACHE": _snapshots,
    "_SHOT_LEXICAL_CACHE": _shots_content,
    "_ENTITY_FILTER_INDEX_CACHE_KEY": _structured_query,
    "_ENTITY_FILTER_INDEX_CACHE_VALUE": _structured_query,
}

__all__ = ["LIVE_BINDING_OWNERS", "SUBMODULES"]
