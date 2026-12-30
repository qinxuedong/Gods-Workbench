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

"""素材版本/组结构（stable structure_id）的内存存储与 CAS 版本服务。"""

from __future__ import annotations

import copy
import threading
from collections.abc import Iterable, Sequence
from datetime import datetime, timezone
from typing import Any

from gw.core.errors import CleanroomException
from gw.settings.models import (
    DATA_STATUS_OK,
    GAP_MEMBER_ASSET_METADATA,
    AssetStructureCreateRequest,
    AssetStructureCurrentRequest,
    AssetStructureItem,
    AssetStructureListResponse,
    AssetStructureMember,
    AssetStructureUpdateRequest,
)
from gw.settings.providers import _conflict, _require_positive_version

#: 结构类型白名单；其余取值一律 400 失败关闭。
ALLOWED_STRUCTURE_KINDS = frozenset({"version", "group"})


def _now_iso() -> str:
    """生成标准 ISO 8601 UTC 时间戳字符串。"""
    return datetime.now(timezone.utc).isoformat()


def _normalize_asset_ids(raw: Any, label: str) -> list[str]:
    """校验并规范化 asset_ids：至少 2 个、去重后不得为空、禁止重复项。"""
    if not isinstance(raw, (list, tuple)):
        raise CleanroomException(
            status_code=400,
            code="INVALID_REQUEST",
            message=f"{label} 必须为数组",
        )
    ids = [str(item or "").strip() for item in raw]
    if any(not item for item in ids):
        raise CleanroomException(
            status_code=400,
            code="INVALID_REQUEST",
            message=f"{label} 不能包含空标识",
        )
    if len(ids) != len(set(ids)):
        raise CleanroomException(
            status_code=400,
            code="INVALID_REQUEST",
            message=f"{label} 不能包含重复项",
        )
    if len(ids) < 2:
        raise CleanroomException(
            status_code=400,
            code="INVALID_REQUEST",
            message=f"{label} 至少需要 2 个成员",
        )
    return ids


class AssetStructureService:
    """素材版本/组结构（stable structure_id）的内存存储与 CAS 版本服务。"""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._revision = 1
        self._sequence = 0
        self._structures: dict[str, AssetStructureItem] = {}

    def list_structures(
        self, asset_ids: Sequence[str] | None = None
    ) -> AssetStructureListResponse:
        """返回结构集合；给定 asset_ids 时按成员做真实过滤。"""
        wanted = {
            str(item or "").strip()
            for item in (asset_ids or [])
            if str(item or "").strip()
        }
        with self._lock:
            items = [copy.deepcopy(item) for item in self._sorted_structures_locked()]
        if wanted:
            items = [
                item
                for item in items
                if any(member.asset_id in wanted for member in item.members)
            ]
        return AssetStructureListResponse(
            items=items,
            total=len(items),
            revision=self._revision,
            data_status=DATA_STATUS_OK,
            data_gaps=[GAP_MEMBER_ASSET_METADATA],
        )

    def get_structure(self, structure_id: str) -> AssetStructureItem:
        """读取单个结构；不存在必须 404 FAIL-CLOSED。"""
        with self._lock:
            item = self._structures.get(str(structure_id or ""))
            if item is None:
                raise self._not_found(structure_id)
            return copy.deepcopy(item)

    def _sorted_structures_locked(self) -> list[AssetStructureItem]:
        return [self._structures[key] for key in sorted(self._structures)]

    @staticmethod
    def _not_found(structure_id: str) -> CleanroomException:
        return CleanroomException(
            status_code=404,
            code="STRUCTURE_NOT_FOUND",
            message=f"结构 {structure_id} 不存在",
        )

    @staticmethod
    def _next_id(sequence: int) -> str:
        return f"strc_{sequence:04d}"

    def create_structure(
        self, payload: AssetStructureCreateRequest
    ) -> AssetStructureItem:
        """创建结构；集合 CAS 冲突失败关闭，成功则集合 revision 递增。"""
        kind = str(payload.kind or "").strip().lower()
        if kind not in ALLOWED_STRUCTURE_KINDS:
            raise CleanroomException(
                status_code=400,
                code="INVALID_REQUEST",
                message=f"结构类型不合法：{payload.kind}",
            )
        asset_ids = _normalize_asset_ids(payload.asset_ids, "asset_ids")
        current_asset_id = self._resolve_current(payload.current_asset_id, asset_ids)
        _require_positive_version(payload.expected_version, "结构集合")

        with self._lock:
            if (
                payload.expected_version is not None
                and payload.expected_version != self._revision
            ):
                raise _conflict(
                    "STRUCTURE_VERSION_CONFLICT",
                    payload.expected_version,
                    self._revision,
                    f"结构集合版本冲突（期望 {payload.expected_version}，当前 {self._revision}），请重新读取后重试",
                )
            self._sequence += 1
            now = _now_iso()
            structure = AssetStructureItem(
                structure_id=self._next_id(self._sequence),
                kind=kind,
                current_asset_id=current_asset_id,
                version=1,
                created_at=now,
                updated_at=now,
                members=self._build_members(asset_ids),
            )
            self._structures[structure.structure_id] = structure
            self._revision += 1
            return copy.deepcopy(structure)

    def update_structure(
        self, structure_id: str, payload: AssetStructureUpdateRequest
    ) -> AssetStructureItem:
        """更新结构；结构级 CAS 冲突失败关闭，成功则结构 version 递增。"""
        if payload.asset_ids is None and payload.current_asset_id is None:
            raise CleanroomException(
                status_code=400,
                code="INVALID_REQUEST",
                message="更新结构至少需要 asset_ids 或 current_asset_id 之一",
            )
        expected = payload.expected_version
        _require_positive_version(expected, "结构")
        with self._lock:
            item = self._structures.get(str(structure_id or ""))
            if item is None:
                raise self._not_found(structure_id)
            if expected is not None and expected != item.version:
                raise _conflict(
                    "STRUCTURE_VERSION_CONFLICT",
                    expected,
                    item.version,
                    f"结构 {item.structure_id} 版本冲突（期望 {expected}，当前 {item.version}），请重新读取后重试",
                )
            asset_ids = (
                _normalize_asset_ids(payload.asset_ids, "asset_ids")
                if payload.asset_ids is not None
                else [member.asset_id for member in item.members]
            )
            requested_current = (
                payload.current_asset_id
                if payload.current_asset_id is not None
                else item.current_asset_id
            )
            current_asset_id = self._resolve_current(requested_current, asset_ids)
            updated = item.model_copy(
                update={
                    "current_asset_id": current_asset_id,
                    "version": item.version + 1,
                    "updated_at": _now_iso(),
                    "members": self._build_members(asset_ids),
                }
            )
            self._structures[item.structure_id] = updated
            return copy.deepcopy(updated)

    def set_current(
        self, structure_id: str, payload: AssetStructureCurrentRequest
    ) -> AssetStructureItem:
        """切换当前代表素材；结构级 CAS 冲突失败关闭。"""
        expected = payload.expected_version
        _require_positive_version(expected, "结构")
        with self._lock:
            item = self._structures.get(str(structure_id or ""))
            if item is None:
                raise self._not_found(structure_id)
            if expected is not None and expected != item.version:
                raise _conflict(
                    "STRUCTURE_VERSION_CONFLICT",
                    expected,
                    item.version,
                    f"结构 {item.structure_id} 版本冲突（期望 {expected}，当前 {item.version}），请重新读取后重试",
                )
            member_ids = [member.asset_id for member in item.members]
            current_asset_id = self._resolve_current(
                payload.current_asset_id, member_ids
            )
            updated = item.model_copy(
                update={
                    "current_asset_id": current_asset_id,
                    "version": item.version + 1,
                    "updated_at": _now_iso(),
                }
            )
            self._structures[item.structure_id] = updated
            return copy.deepcopy(updated)

    def delete_structure(
        self, structure_id: str, expected_version: int | None
    ) -> tuple[str, int]:
        """删除结构；结构级 CAS 冲突失败关闭，成功则集合 revision 递增。"""
        _require_positive_version(expected_version, "结构")
        with self._lock:
            item = self._structures.get(str(structure_id or ""))
            if item is None:
                raise self._not_found(structure_id)
            if expected_version is not None and expected_version != item.version:
                raise _conflict(
                    "STRUCTURE_VERSION_CONFLICT",
                    expected_version,
                    item.version,
                    f"结构 {item.structure_id} 版本冲突（期望 {expected_version}，当前 {item.version}），请重新读取后重试",
                )
            del self._structures[item.structure_id]
            self._revision += 1
            return item.structure_id, self._revision

    @staticmethod
    def _build_members(asset_ids: Iterable[str]) -> list[AssetStructureMember]:
        """按调用方给定顺序建立成员；不编造任何素材元数据。"""
        return [
            AssetStructureMember(asset_id=asset_id, sort_order=index)
            for index, asset_id in enumerate(asset_ids)
        ]

    @staticmethod
    def _resolve_current(raw_current: str | None, asset_ids: Sequence[str]) -> str:
        """解析当前代表素材；缺省取首个成员，非成员一律 400。"""
        requested = str(raw_current or "").strip()
        if not requested:
            return asset_ids[0]
        if requested not in set(asset_ids):
            raise CleanroomException(
                status_code=400,
                code="INVALID_REQUEST",
                message=f"current_asset_id 必须属于成员：{requested}",
            )
        return requested


default_asset_structure_service = AssetStructureService()
