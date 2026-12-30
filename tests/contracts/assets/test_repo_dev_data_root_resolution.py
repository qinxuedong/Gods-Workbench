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

"""验证拆分后默认 dev 态数据根解析与扫描/目录树排除口径。"""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from gw.asset_registry import repository as repo
from gw.asset_registry.repo import store


def test_dev_mode_runtime_data_root_resolves_to_repo_root(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """默认 dev 态未显式配置 GW_DATA_DIR 时，数据根必须解析到仓库根 .local/runtime-dev/data。"""
    monkeypatch.setenv("GW_RUNTIME_MODE", "dev")
    monkeypatch.delenv("GW_DATA_DIR", raising=False)
    expected = Path(store.__file__).resolve().parents[3] / ".local" / "runtime-dev" / "data"
    assert store._index_scan_runtime_data_root() == expected
    assert repo._index_scan_runtime_data_root() == expected


def test_dev_mode_custom_cache_folder_honored_by_folders_and_scan_exclusions(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """隔离沙盒下默认 dev 态应读取仓库根 media_settings.json 中的自定义 cache_folder。"""
    monkeypatch.setenv("GW_RUNTIME_MODE", "dev")
    monkeypatch.delenv("GW_DATA_DIR", raising=False)
    fake_repo_root = tmp_path.resolve()
    data_dir = fake_repo_root / ".local" / "runtime-dev" / "data"
    data_dir.mkdir(parents=True)
    (data_dir / "media_settings.json").write_text(
        json.dumps({"thumbnails": {"cache_folder": "my-thumbs"}}),
        encoding="utf-8",
    )
    fake_store_file = fake_repo_root / "gw" / "asset_registry" / "repo" / "store.py"
    monkeypatch.setattr(store, "__file__", str(fake_store_file))

    assert repo._index_scan_runtime_data_root() == data_dir
    assert "my-thumbs" in repo._folders_excluded_directory_names()
    excl = repo._index_scan_exclusion_configuration()
    excl_roots = excl[0] if isinstance(excl, tuple) else excl.get("excluded_roots", ())
    assert any("my-thumbs" in str(item) for item in excl_roots)
