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

"""Space Hotbox 空格热盒持久化配置服务。"""

from __future__ import annotations

import json
from typing import Any

from gw.core import storage
from gw.core.errors import CleanroomException
from gw.settings.providers import _check_regular_state_files, _conflict

SPACE_HOTBOX_SETTINGS_NAMESPACE = "space_hotbox_settings"
SPACE_HOTBOX_SETTINGS_FILE_NAME = f"{SPACE_HOTBOX_SETTINGS_NAMESPACE}.json"
SPACE_HOTBOX_DEFAULT_ENABLED = True
SPACE_HOTBOX_DEFAULT_THRESHOLD_MS = 220
SPACE_HOTBOX_MIN_THRESHOLD_MS = 100
SPACE_HOTBOX_MAX_THRESHOLD_MS = 1000

SPACE_HOTBOX_DEFAULT_SCENES: dict[str, tuple[tuple[str, str], ...]] = {
    "canvas": (
        ("run_node", "运行节点"),
        ("duplicate_node", "复制节点"),
        ("toggle_group", "打组 / 解组"),
        ("view_output", "查看输出资产"),
        ("send_to_agent", "交给 F1 智能体分析"),
        ("delete_node", "删除节点"),
    ),
    "asset": (
        ("quick_preview", "快速预览"),
        ("batch_tag", "批量打标 / 分类"),
        ("send_to_canvas", "发送到当前项目画布"),
        ("send_to_agent", "交给 F1 智能体处理"),
        ("locate_or_trash", "定位 / 移入回收站"),
    ),
}


def _default_space_hotbox_scene_items(scene_key: str) -> list[dict[str, Any]]:
    return [
        {"id": action_id, "label": label, "enabled": True, "order": idx}
        for idx, (action_id, label) in enumerate(SPACE_HOTBOX_DEFAULT_SCENES[scene_key])
    ]


class SpaceHotboxSettingsService:
    """Space Hotbox 空格热盒设置单快照原子落盘；支持 CAS 与冷读安全回落。"""

    def __init__(self) -> None:
        self._state = storage.JsonState(
            SPACE_HOTBOX_SETTINGS_NAMESPACE, self._empty_state
        )

    @staticmethod
    def _empty_state() -> dict[str, Any]:
        return {
            "schema_version": 1,
            "revision": 1,
            "enabled": SPACE_HOTBOX_DEFAULT_ENABLED,
            "hold_threshold_ms": SPACE_HOTBOX_DEFAULT_THRESHOLD_MS,
            "scenes": {
                scene_key: _default_space_hotbox_scene_items(scene_key)
                for scene_key in SPACE_HOTBOX_DEFAULT_SCENES
            },
            "updated_at": None,
        }

    @staticmethod
    def _check_files() -> None:
        """读取与写入前拒绝目标/临时文件符号链接或异常类型。"""
        _check_regular_state_files(
            SPACE_HOTBOX_SETTINGS_FILE_NAME,
            "SPACE_HOTBOX_SETTINGS_UNAVAILABLE",
            "空格热盒配置文件不允许链接或异常类型",
        )

    @classmethod
    def _normalize_scene_for_read(
        cls, scene_key: str, raw_items: Any
    ) -> tuple[list[dict[str, Any]], bool]:
        """冷读容错归一化：缺失或非法动作字段自动回落默认，保证完整返回已知动作集。"""
        defaults = SPACE_HOTBOX_DEFAULT_SCENES[scene_key]
        label_by_id = dict(defaults)
        if not isinstance(raw_items, list):
            return _default_space_hotbox_scene_items(scene_key), True

        recovered = False
        ordered: list[dict[str, Any]] = []
        seen: set[str] = set()
        for entry in raw_items:
            if not isinstance(entry, dict):
                recovered = True
                continue
            action_id = entry.get("id")
            if (
                not isinstance(action_id, str)
                or action_id not in label_by_id
                or action_id in seen
            ):
                recovered = True
                continue
            enabled = entry.get("enabled")
            if not isinstance(enabled, bool):
                enabled = True
                recovered = True
            seen.add(action_id)
            ordered.append(
                {
                    "id": action_id,
                    "label": label_by_id[action_id],
                    "enabled": enabled,
                    "order": len(ordered),
                }
            )
        for action_id, label in defaults:
            if action_id not in seen:
                recovered = True
                ordered.append(
                    {
                        "id": action_id,
                        "label": label,
                        "enabled": True,
                        "order": len(ordered),
                    }
                )
        return ordered, recovered

    @classmethod
    def _normalize_state_for_read(cls, raw_state: Any) -> tuple[dict[str, Any], bool]:
        """冷读状态归一化：字段缺失或非法时回落安全默认值，绝不抛异常阻断快捷键。"""
        if not isinstance(raw_state, dict):
            return cls._empty_state(), True

        recovered = False
        revision = raw_state.get("revision")
        if type(revision) is not int or revision < 1:
            revision = 1
            recovered = True

        enabled = raw_state.get("enabled")
        if not isinstance(enabled, bool):
            enabled = SPACE_HOTBOX_DEFAULT_ENABLED
            recovered = True

        threshold = raw_state.get("hold_threshold_ms")
        if (
            type(threshold) is not int
            or threshold < SPACE_HOTBOX_MIN_THRESHOLD_MS
            or threshold > SPACE_HOTBOX_MAX_THRESHOLD_MS
        ):
            threshold = SPACE_HOTBOX_DEFAULT_THRESHOLD_MS
            recovered = True

        raw_scenes = raw_state.get("scenes")
        if not isinstance(raw_scenes, dict):
            raw_scenes = {}
            recovered = True

        normalized_scenes: dict[str, list[dict[str, Any]]] = {}
        for scene_key in SPACE_HOTBOX_DEFAULT_SCENES:
            scene_items, scene_recovered = cls._normalize_scene_for_read(
                scene_key, raw_scenes.get(scene_key)
            )
            normalized_scenes[scene_key] = scene_items
            recovered = recovered or scene_recovered

        updated_at = raw_state.get("updated_at")
        if updated_at is not None and not isinstance(updated_at, str):
            updated_at = None
            recovered = True

        return (
            {
                "schema_version": 1,
                "revision": revision,
                "enabled": enabled,
                "hold_threshold_ms": threshold,
                "scenes": normalized_scenes,
                "updated_at": updated_at,
            },
            recovered,
        )

    @classmethod
    def _validate_scene_payload(
        cls, scene_key: str, raw_items: Any
    ) -> list[dict[str, Any]]:
        defaults = SPACE_HOTBOX_DEFAULT_SCENES[scene_key]
        label_by_id = dict(defaults)
        if not isinstance(raw_items, list) or not raw_items:
            raise CleanroomException(
                400,
                "INVALID_SPACE_HOTBOX_SETTINGS",
                f"场景 {scene_key} 的动作配置必须为非空列表",
            )
        normalized: list[dict[str, Any]] = []
        seen: set[str] = set()
        for entry in raw_items:
            if not isinstance(entry, dict):
                raise CleanroomException(
                    400,
                    "INVALID_SPACE_HOTBOX_SETTINGS",
                    f"场景 {scene_key} 包含无效的动作条目",
                )
            action_id = entry.get("id")
            if not isinstance(action_id, str) or action_id not in label_by_id:
                raise CleanroomException(
                    400,
                    "INVALID_SPACE_HOTBOX_SETTINGS",
                    f"场景 {scene_key} 包含未知动作标识：{action_id}",
                )
            if action_id in seen:
                raise CleanroomException(
                    400,
                    "INVALID_SPACE_HOTBOX_SETTINGS",
                    f"场景 {scene_key} 动作标识重复：{action_id}",
                )
            enabled = entry.get("enabled")
            if not isinstance(enabled, bool):
                raise CleanroomException(
                    400,
                    "INVALID_SPACE_HOTBOX_SETTINGS",
                    f"场景 {scene_key} 动作 {action_id} 的 enabled 必须为布尔值",
                )
            seen.add(action_id)
            normalized.append(
                {
                    "id": action_id,
                    "label": label_by_id[action_id],
                    "enabled": enabled,
                    "order": len(normalized),
                }
            )
        for action_id, label in defaults:
            if action_id not in seen:
                normalized.append(
                    {
                        "id": action_id,
                        "label": label,
                        "enabled": True,
                        "order": len(normalized),
                    }
                )
        return normalized

    @staticmethod
    def _snapshot(state: dict[str, Any], *, recovered: bool = False) -> dict[str, Any]:
        if recovered:
            source = "recovered"
        elif state.get("updated_at") is not None:
            source = "settings"
        else:
            source = "default"
        return {
            "revision": state["revision"],
            "enabled": state["enabled"],
            "hold_threshold_ms": state["hold_threshold_ms"],
            "min_hold_threshold_ms": SPACE_HOTBOX_MIN_THRESHOLD_MS,
            "max_hold_threshold_ms": SPACE_HOTBOX_MAX_THRESHOLD_MS,
            "default_hold_threshold_ms": SPACE_HOTBOX_DEFAULT_THRESHOLD_MS,
            "scenes": state["scenes"],
            "source": source,
            "updated_at": state["updated_at"],
        }

    def get_snapshot(self) -> dict[str, Any]:
        self._check_files()
        path = storage.data_root() / SPACE_HOTBOX_SETTINGS_FILE_NAME
        if not path.exists():
            return self._snapshot(self._empty_state(), recovered=False)
        raw = self._state.read()
        try:
            text = path.read_text(encoding="utf-8")
            parsed = json.loads(text)
        except (OSError, ValueError):
            return self._snapshot(self._empty_state(), recovered=True)
        normalized, recovered = self._normalize_state_for_read(
            parsed if isinstance(parsed, dict) else raw
        )
        return self._snapshot(normalized, recovered=recovered)

    @classmethod
    def _validate_update_payload(
        cls, payload: Any
    ) -> tuple[int, bool, int, dict[str, list[dict[str, Any]]]]:
        if not isinstance(payload, dict):
            raise CleanroomException(
                400, "INVALID_SPACE_HOTBOX_SETTINGS", "空格热盒设置请求体必须为对象"
            )
        allowed_keys = {"enabled", "hold_threshold_ms", "scenes", "expected_version"}
        if set(payload) - allowed_keys:
            raise CleanroomException(
                400, "INVALID_SPACE_HOTBOX_SETTINGS", "空格热盒设置请求包含不支持的字段"
            )
        expected_version = payload.get("expected_version")
        if type(expected_version) is not int or expected_version < 1:
            raise CleanroomException(
                400, "EXPECTED_VERSION_REQUIRED", "更新空格热盒设置必须携带正整数期望版本"
            )
        enabled = payload.get("enabled")
        if not isinstance(enabled, bool):
            raise CleanroomException(
                400, "INVALID_SPACE_HOTBOX_SETTINGS", "enabled 必须为布尔值"
            )
        threshold = payload.get("hold_threshold_ms")
        if (
            type(threshold) is not int
            or threshold < SPACE_HOTBOX_MIN_THRESHOLD_MS
            or threshold > SPACE_HOTBOX_MAX_THRESHOLD_MS
        ):
            raise CleanroomException(
                400,
                "INVALID_SPACE_HOTBOX_SETTINGS",
                f"长按触发阈值必须在 {SPACE_HOTBOX_MIN_THRESHOLD_MS} 至 {SPACE_HOTBOX_MAX_THRESHOLD_MS} 毫秒之间",
            )
        raw_scenes = payload.get("scenes")
        if not isinstance(raw_scenes, dict):
            raise CleanroomException(
                400, "INVALID_SPACE_HOTBOX_SETTINGS", "scenes 必须为包含 canvas 与 asset 的对象"
            )
        if set(raw_scenes) - set(SPACE_HOTBOX_DEFAULT_SCENES):
            raise CleanroomException(
                400, "INVALID_SPACE_HOTBOX_SETTINGS", "scenes 包含不支持的场景键"
            )
        validated_scenes = {
            scene_key: cls._validate_scene_payload(scene_key, raw_scenes.get(scene_key))
            for scene_key in SPACE_HOTBOX_DEFAULT_SCENES
        }
        return expected_version, enabled, threshold, validated_scenes

    def update(self, payload: Any) -> dict[str, Any]:
        """CAS 保存空格热盒配置；写入失败返回 503 且原配置文件字节级保留。"""
        expected_version, enabled, threshold, validated_scenes = (
            self._validate_update_payload(payload)
        )

        def commit(state: dict[str, Any]) -> dict[str, Any]:
            current, _ = self._normalize_state_for_read(state)
            current_revision = current["revision"]
            if expected_version != current_revision:
                raise _conflict(
                    "VERSION_CONFLICT",
                    expected_version,
                    current_revision,
                    "空格热盒配置已被其他会话修改，请刷新后重试",
                )
            state.clear()
            state.update(
                {
                    "schema_version": 1,
                    "revision": current_revision + 1,
                    "enabled": enabled,
                    "hold_threshold_ms": threshold,
                    "scenes": validated_scenes,
                    "updated_at": storage.now_iso(),
                }
            )
            return self._snapshot(dict(state), recovered=False)

        try:
            self._check_files()
            return self._state.mutate(commit)
        except OSError:
            raise CleanroomException(
                503,
                "SPACE_HOTBOX_SETTINGS_UNAVAILABLE",
                "空格热盒配置未能落盘，原配置保持不变",
            ) from None


default_space_hotbox_settings_service = SpaceHotboxSettingsService()
