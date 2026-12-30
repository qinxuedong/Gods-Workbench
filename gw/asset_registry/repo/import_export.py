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

"""资产归档打包与 PDF 导出。"""

from __future__ import annotations

import hashlib
import io
import zipfile
from pathlib import Path

from gw.asset_registry.repo.media_paths import media_file
from gw.asset_registry.repo.store import (
    _require,
    _unavailable,
    state,
)
from gw.core.errors import CleanroomException


def export_pdf_bundle(asset_ids: list[str]) -> tuple[bytes, int]:
    """使用单一快照导出，重复ID去重；未知资产使整请求404，不伪报导出数。"""
    from gw.core.text_pdf import build_text_pdf
    raw = state().read()
    selected = list(dict.fromkeys(asset_ids))
    records = [_require(raw, asset_id) for asset_id in selected]
    lines = ["{} | {} | {}".format(item["asset_id"], item["name"], item.get("kind", "-")) for item in records]
    text = "\n".join(lines) if lines else "（没有可导出的资产）"
    return build_text_pdf(text), len(records)


def export_pdf(asset_ids: list[str]) -> bytes:
    return export_pdf_bundle(asset_ids)[0]


def export_archive(asset_ids: list[str]) -> bytes:
    """把已登记的本地文件真实打包为 zip；无文件可打包时 503，不返回空假包。"""
    entries: list[tuple[str, Path, str]] = []
    unavailable_asset_ids: list[str] = []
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
            arcname = f"{path_name.stem}--{safe_id}{path_name.suffix}"
            if arcname.casefold() in used_names:
                arcname = f"{path_name.stem}--{safe_id}-{digest}{path_name.suffix}"
            suffix = 2
            while arcname.casefold() in used_names:
                arcname = f"{path_name.stem}--{safe_id}-{digest}-{suffix}{path_name.suffix}"
                suffix += 1
        used_names.add(arcname.casefold())
        entries.append((arcname, path, asset_id))
    if unavailable_asset_ids:
        first_unavailable = unavailable_asset_ids[0]
        if not entries:
            raise CleanroomException(
                503,
                "NO_LOCAL_FILES",
                f"所选素材没有可打包的本地文件（asset_id={first_unavailable}）",
                extra={"asset_id": first_unavailable, "data_status": "partial"},
                expose_extra_fields={"asset_id", "data_status"},
            )
        raise CleanroomException(
            503,
            "ARCHIVE_ITEM_UNAVAILABLE",
            f"所选素材缺少可读取的本地文件（asset_id={first_unavailable}）",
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
                    f"所选素材读取失败（asset_id={asset_id}）",
                    extra={"asset_id": asset_id, "data_status": "partial"},
                    expose_extra_fields={"asset_id", "data_status"},
                ) from None
    return buffer.getvalue()
