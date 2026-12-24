# -*- coding: utf-8 -*-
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

"""Phase 12 A3 剧集流水线的真实落盘仓库。

命名空间：``episode_pipeline``（core.storage.JsonState 原子落盘，重启可恢复）。

稳定 ID：pipeline ``ep-NNNN``、stage ``stg-NNNN``。

证据边界（必须在契约与报告中如实写明）：
- 阶段推进**只推进状态**，不触发任何真实渲染、不调用外部模型、不生成媒体；
- C8-T2 单镜头记录复用既有 ComfyUI/RunningHub 执行器，缺少真实任务或资产身份时保持等待/未知；
- 单进程/单实例一致性；多 worker 并发写属部署方职责。
"""

from __future__ import annotations

import hashlib
import json
import math
from collections.abc import Mapping
from typing import Any

from pydantic import BaseModel, ConfigDict, Field, ValidationError, field_validator

from gw.core import storage
from gw.core.errors import CleanroomException, VersionConflictException

NS = "episode_pipeline"
DATA_STATUS_OK = "ok"

STAGE_KEYS = ("script", "assets", "video", "audio_compose")
STAGE_LABELS = {
    "script": "剧本创作",
    "assets": "资产创作",
    "video": "分镜脚本",
    "audio_compose": "音频合成",
}
STAGE_STATUS = ("pending", "running", "completed", "cancelled", "failed")

SCHEMA_VERSION_S1_S6 = "episode.s1_s6.v1"
BACKBONE_STAGE_SPECS: tuple[dict[str, Any], ...] = (
    {
        "stage_code": "S1",
        "stage_key": "outline",
        "label": "策划与大纲",
        "legacy_stage_key": None,
        "default_bucket": "01_script",
    },
    {
        "stage_code": "S2",
        "stage_key": "script",
        "label": "剧本与审校",
        "legacy_stage_key": "script",
        "default_bucket": "01_script",
    },
    {
        "stage_code": "S3",
        "stage_key": "assets",
        "label": "资产与定妆",
        "legacy_stage_key": "assets",
        "default_bucket": "02_references",
    },
    {
        "stage_code": "S4",
        "stage_key": "storyboard",
        "label": "分镜设计",
        "legacy_stage_key": "video",
        "default_bucket": "01_script",
    },
    {
        "stage_code": "S5",
        "stage_key": "animatic_i2v",
        "label": "动态样片与 I2V",
        "legacy_stage_key": None,
        "default_bucket": "03_animatic",
    },
    {
        "stage_code": "S6",
        "stage_key": "timeline_export",
        "label": "时间线与母带",
        "legacy_stage_key": "audio_compose",
        "default_bucket": "05_exports",
    },
)
BACKBONE_STAGE_CODES: tuple[str, ...] = tuple(
    spec["stage_code"] for spec in BACKBONE_STAGE_SPECS
)
BACKBONE_SPEC_BY_CODE: dict[str, dict[str, Any]] = {
    spec["stage_code"]: spec for spec in BACKBONE_STAGE_SPECS
}
LEGACY_TO_BACKBONE_CODE: dict[str, str] = {
    spec["legacy_stage_key"]: spec["stage_code"]
    for spec in BACKBONE_STAGE_SPECS
    if spec["legacy_stage_key"] is not None
}
BACKBONE_TO_LEGACY_KEY: dict[str, str] = {
    spec["stage_code"]: spec["legacy_stage_key"]
    for spec in BACKBONE_STAGE_SPECS
    if spec["legacy_stage_key"] is not None
}
STAGE_ALIAS_TO_CODE: dict[str, str] = {
    **{spec["stage_code"].lower(): spec["stage_code"] for spec in BACKBONE_STAGE_SPECS},
    **{spec["stage_key"].lower(): spec["stage_code"] for spec in BACKBONE_STAGE_SPECS},
    **{
        spec["legacy_stage_key"].lower(): spec["stage_code"]
        for spec in BACKBONE_STAGE_SPECS
        if spec["legacy_stage_key"] is not None
    },
}

ORCHESTRATION_MODES = frozenset({"copilot", "stage_auto", "cross_stage_auto"})
ORCHESTRATION_ACTIONS = frozenset({"generate", "review", "revise"})
ORCHESTRATION_STATUSES = frozenset(
    {"idle", "queued", "running", "waiting_review", "paused", "completed", "failed", "cancelled"}
)
ORCHESTRATION_ACTIVE_STATUSES = frozenset({"queued", "running", "waiting_review", "paused"})
ORCHESTRATION_RUNNING_STATUSES = frozenset({"queued", "running"})
STAGE_VERSION_SOURCE_MANUAL = "manual"
STAGE_VERSION_SOURCE_COPILOT_ADOPTED = "copilot_adopted"
USER_CONFIRMED_EDIT_SOURCES = frozenset(
    {STAGE_VERSION_SOURCE_MANUAL, STAGE_VERSION_SOURCE_COPILOT_ADOPTED}
)

SHOT_STATUS = ("submitting", "queued", "running", "waiting", "completed", "failed", "unknown")
SHOT_ACTIVE_STATUS = frozenset({"submitting", "queued", "running", "waiting"})
SHOT_NEXT_ACTION = {
    "submitting": "submit_generation",
    "queued": "poll_job",
    "running": "poll_job",
    "waiting": "configure_executor",
    "completed": "review_source",
    "failed": "retry_generation",
    "unknown": "reconcile_provider",
}


def state() -> storage.JsonState:
    return storage.JsonState(NS, _blank)


def _blank() -> dict[str, Any]:
    return {
        "revision": 1,
        "pipelines": {},
        "stages": {},
        "backbone_stages": {},
        "orchestrations": {},
        "shots": {},
        "timeline_manifests": {},
        "seq": 0,
        "shot_seq": 0,
        "timeline_seq": 0,
        "draft_seq": 0,
    }


def _bump(raw: dict[str, Any]) -> int:
    raw["revision"] = int(raw.get("revision") or 1) + 1
    return raw["revision"]


def _cas(raw: dict[str, Any], expected: int | None, label: str) -> None:
    if expected is None:
        return
    if int(expected) != int(raw.get("revision") or 1):
        raise VersionConflictException(
            expected_version=int(expected),
            current_version=int(raw.get("revision") or 1),
            message="%s版本冲突，请重新读取后重试" % label,
        )


def _stage_view(item: dict[str, Any], prompt_item_ids: dict[str, str]) -> dict[str, Any]:
    key = item["stage_key"]
    return {
        "stage_id": item["stage_id"],
        "stage": key,
        "label": STAGE_LABELS.get(key, key),
        "status": item.get("status"),
        "version": item.get("version"),
        "result": dict(item.get("result") or {}),
        "production_context": dict(item.get("production_context") or {}),
        "prompt_item_id": prompt_item_ids.get(key),
        "started_at": item.get("started_at"),
        "finished_at": item.get("finished_at"),
        "updated_at": item.get("updated_at"),
    }


def _ensure_shot_state(raw: dict[str, Any]) -> None:
    """兼容 C8-T2 加入前已有的 episode_pipeline 快照。"""
    if not isinstance(raw.get("shots"), dict):
        raw["shots"] = {}
    if not isinstance(raw.get("shot_seq"), int):
        raw["shot_seq"] = 0


def _ensure_backbone_state(raw: dict[str, Any]) -> None:
    """兼容 QIN-763 升级前已有的旧 4 阶段 episode_pipeline 快照。"""
    if not isinstance(raw.get("backbone_stages"), dict):
        raw["backbone_stages"] = {}
    if not isinstance(raw.get("orchestrations"), dict):
        raw["orchestrations"] = {}
    if not isinstance(raw.get("draft_seq"), int):
        raw["draft_seq"] = 0


def _backbone_key(pipeline_id: str, stage_code: str) -> str:
    return f"{pipeline_id}:{stage_code}"


def normalize_stage_code(stage_ref: Any) -> str:
    """将 S1..S6 或阶段别名归一化为规范阶段码（S1～S6）。"""
    if not isinstance(stage_ref, str) or not stage_ref.strip():
        raise CleanroomException(400, "INVALID_STAGE_CODE", "stage_code 不能为空")
    code = STAGE_ALIAS_TO_CODE.get(stage_ref.strip().lower())
    if code is None:
        raise CleanroomException(
            400,
            "INVALID_STAGE_CODE",
            f"不支持的剧集阶段标识：{stage_ref}（合法值：S1～S6）",
        )
    return code


def _default_orchestration_record(pipeline_id: str) -> dict[str, Any]:
    return {
        "pipeline_id": pipeline_id,
        "status": "idle",
        "mode": None,
        "action": None,
        "stage_range": [],
        "stop_gates": [],
        "max_model_calls": None,
        "active_run_id": None,
        "active_job_id": None,
        "current_stage": None,
        "active_agent_stage": None,
        "waiting_gate_stage": None,
        "orchestration_epoch": 0,
        "base_stage_versions": {},
        "paused_stage_versions": {},
        "stage_snapshots": {},
        "last_event_version": 0,
        "error": None,
        "paused_at": None,
        "updated_at": None,
    }


def _orchestration_view(raw: dict[str, Any], pipeline_id: str) -> dict[str, Any]:
    _ensure_backbone_state(raw)
    item = raw["orchestrations"].get(pipeline_id)
    if not isinstance(item, dict):
        return _default_orchestration_record(pipeline_id)
    merged = _default_orchestration_record(pipeline_id)
    merged.update(item)
    merged["stage_range"] = list(merged.get("stage_range") or [])
    merged["stop_gates"] = list(merged.get("stop_gates") or [])
    merged["base_stage_versions"] = dict(merged.get("base_stage_versions") or {})
    merged["paused_stage_versions"] = dict(merged.get("paused_stage_versions") or {})
    merged["stage_snapshots"] = dict(merged.get("stage_snapshots") or {})
    return merged


def _legacy_stage_by_key(
    raw: dict[str, Any], pipeline_id: str, legacy_key: str | None
) -> dict[str, Any] | None:
    if not legacy_key:
        return None
    for item in raw.get("stages", {}).values():
        if item.get("pipeline_id") == pipeline_id and item.get("stage_key") == legacy_key:
            return item
    return None


def _build_backbone_stage_record(
    pipeline_id: str,
    spec: dict[str, Any],
    *,
    legacy_stage: dict[str, Any] | None = None,
    now: str | None = None,
) -> dict[str, Any]:
    ts = now or storage.now_iso()
    code = spec["stage_code"]
    status = "pending"
    version = 1
    current_content: dict[str, Any] = {}
    versions: list[dict[str, Any]] = []
    legacy_stage_id: str | None = None
    updated_at = ts
    if isinstance(legacy_stage, dict):
        legacy_stage_id = str(legacy_stage.get("stage_id") or "") or None
        status = str(legacy_stage.get("status") or "pending")
        version = max(1, int(legacy_stage.get("version") or 1))
        updated_at = str(legacy_stage.get("updated_at") or ts)
        legacy_result = legacy_stage.get("result")
        if isinstance(legacy_result, dict) and legacy_result:
            output_text = str(legacy_result.get("output_text") or "")
            output_assets = list(legacy_result.get("output_asset_ids") or [])
            if output_text or output_assets or legacy_result.get("message"):
                current_content = {
                    "text": output_text,
                    "output_asset_ids": output_assets,
                    "legacy_result": dict(legacy_result),
                }
                versions.append(
                    {
                        "version_id": f"{pipeline_id}-{code}-v{version:03d}",
                        "version": version,
                        "source": "legacy_migration",
                        "summary": str(legacy_result.get("message") or "兼容读取旧 4 阶段快照"),
                        "content": dict(current_content),
                        "artifact_refs": list(output_assets),
                        "run_id": None,
                        "created_at": updated_at,
                    }
                )
    return {
        "pipeline_id": pipeline_id,
        "stage_code": code,
        "stage_key": spec["stage_key"],
        "label": spec["label"],
        "legacy_stage_key": spec["legacy_stage_key"],
        "legacy_stage_id": legacy_stage_id,
        "default_bucket": spec["default_bucket"],
        "status": status,
        "version": version,
        "current_content": current_content,
        "versions": versions,
        "pending_drafts": [],
        "exports": [],
        "stale": False,
        "stale_reason": None,
        "stale_source_stage": None,
        "stale_source_version": None,
        "updated_at": updated_at,
    }


def _ensure_pipeline_backbone(
    raw: dict[str, Any], pipeline: dict[str, Any], *, persist: bool = False
) -> dict[str, dict[str, Any]]:
    """无损投影或落盘初始化指定剧集的 S1～S6 单一真源阶段集合。"""
    _ensure_backbone_state(raw)
    pipeline_id = pipeline["pipeline_id"]
    now = str(pipeline.get("updated_at") or storage.now_iso())
    stages_map: dict[str, dict[str, Any]] = {}
    for spec in BACKBONE_STAGE_SPECS:
        code = spec["stage_code"]
        bkey = _backbone_key(pipeline_id, code)
        existing = raw["backbone_stages"].get(bkey)
        if isinstance(existing, dict):
            record = existing if persist else dict(existing)
        else:
            legacy = _legacy_stage_by_key(raw, pipeline_id, spec["legacy_stage_key"])
            record = _build_backbone_stage_record(
                pipeline_id, spec, legacy_stage=legacy, now=now
            )
            if persist:
                raw["backbone_stages"][bkey] = record
        stages_map[code] = record
    return stages_map


def _backbone_stage_view(record: dict[str, Any]) -> dict[str, Any]:
    return {
        "stage_code": record["stage_code"],
        "stage_key": record["stage_key"],
        "label": record["label"],
        "legacy_stage_key": record.get("legacy_stage_key"),
        "legacy_stage_id": record.get("legacy_stage_id"),
        "default_bucket": record.get("default_bucket"),
        "status": record.get("status") or "pending",
        "version": int(record.get("version") or 1),
        "current_content": dict(record.get("current_content") or {}),
        "versions": [dict(v) for v in (record.get("versions") or [])],
        "pending_drafts": [dict(d) for d in (record.get("pending_drafts") or [])],
        "exports": [dict(e) for e in (record.get("exports") or [])],
        "stale": bool(record.get("stale")),
        "stale_reason": record.get("stale_reason"),
        "stale_source_stage": record.get("stale_source_stage"),
        "stale_source_version": record.get("stale_source_version"),
        "updated_at": record.get("updated_at"),
    }


def _sync_legacy_stage_to_backbone(
    raw: dict[str, Any], pipeline: dict[str, Any], legacy_stage: dict[str, Any]
) -> None:
    code = LEGACY_TO_BACKBONE_CODE.get(str(legacy_stage.get("stage_key") or ""))
    if code is None:
        return
    stages_map = _ensure_pipeline_backbone(raw, pipeline, persist=True)
    record = stages_map[code]
    record["status"] = str(legacy_stage.get("status") or record.get("status") or "pending")
    record["legacy_stage_id"] = str(legacy_stage.get("stage_id") or "") or record.get("legacy_stage_id")
    record["updated_at"] = str(legacy_stage.get("updated_at") or storage.now_iso())
    legacy_result = legacy_stage.get("result")
    if isinstance(legacy_result, dict) and legacy_result:
        text = str(legacy_result.get("output_text") or "")
        assets = list(legacy_result.get("output_asset_ids") or [])
        if text or assets:
            record["current_content"] = {
                **dict(record.get("current_content") or {}),
                "text": text,
                "output_asset_ids": assets,
            }


def _sync_backbone_to_legacy_stage(
    raw: dict[str, Any], pipeline_id: str, stage_code: str, record: dict[str, Any]
) -> None:
    legacy_key = BACKBONE_TO_LEGACY_KEY.get(stage_code)
    legacy = _legacy_stage_by_key(raw, pipeline_id, legacy_key)
    if legacy is None:
        return
    content = record.get("current_content") or {}
    text = ""
    if isinstance(content, dict):
        text = str(content.get("text") or content.get("script") or content.get("summary") or "")
    legacy["result"] = {
        **dict(legacy.get("result") or {}),
        "output_text": text,
        "backbone_stage_code": stage_code,
        "backbone_version": int(record.get("version") or 1),
    }
    legacy["updated_at"] = record.get("updated_at") or storage.now_iso()


def _shot_view(item: dict[str, Any]) -> dict[str, Any]:
    status = str(item.get("status") or "unknown")
    if status not in SHOT_STATUS:
        status = "unknown"
    result = {
        "project_id": item.get("project_id") or "",
        "shot_id": item.get("shot_id") or "",
        "status": status,
        "next_action": item.get("next_action") or SHOT_NEXT_ACTION.get(status, "reconcile_provider"),
        "target": item.get("target") or "",
        "workflow_id": item.get("workflow_id") or "",
        "version": int(item.get("version") or 1),
        "data_gaps": list(item.get("data_gaps") or []),
        "created_at": item.get("created_at"),
        "updated_at": item.get("updated_at"),
    }
    for field in ("entity_id", "episode_id", "scene_id", "canvas_id", "job_id", "remote_task_id", "asset_id", "version_id"):
        value = item.get(field)
        if value not in (None, ""):
            result[field] = value
    source = item.get("source")
    if isinstance(source, dict) and source:
        result["source"] = dict(source)
    error = item.get("error")
    if isinstance(error, dict) and error:
        result["error"] = dict(error)
    return result


def _latest_shot_records(raw: dict[str, Any], pipeline_id: str) -> list[dict[str, Any]]:
    _ensure_shot_state(raw)
    latest: dict[str, dict[str, Any]] = {}
    for item in raw["shots"].values():
        if item.get("pipeline_id") != pipeline_id:
            continue
        shot_id = str(item.get("shot_id") or "")
        prior = latest.get(shot_id)
        if prior is None or int(item.get("sequence") or 0) > int(prior.get("sequence") or 0):
            latest[shot_id] = item
    return sorted(latest.values(), key=lambda item: str(item.get("shot_id") or ""))


def _pipeline_view(raw: dict[str, Any], item: dict[str, Any]) -> dict[str, Any]:
    _ensure_shot_state(raw)
    _ensure_backbone_state(raw)
    stages = [
        _stage_view(v, item.get("prompt_item_ids") or {})
        for v in raw["stages"].values() if v.get("pipeline_id") == item["pipeline_id"]
    ]
    order = {key: index for index, key in enumerate(STAGE_KEYS)}
    stages.sort(key=lambda s: order.get(s["stage"], 99))
    backbone_map = _ensure_pipeline_backbone(raw, item, persist=False)
    backbone_stages = [
        _backbone_stage_view(backbone_map[code]) for code in BACKBONE_STAGE_CODES
    ]
    return {
        "pipeline_id": item["pipeline_id"],
        "project_id": item.get("project_id") or "",
        "title": item.get("title") or "",
        "episode_code": item.get("episode_code") or "EP01",
        "schema_version": SCHEMA_VERSION_S1_S6,
        "seed": item.get("seed") or "",
        "prompt_library_id": item.get("prompt_library_id") or "",
        "prompt_item_ids": dict(item.get("prompt_item_ids") or {}),
        "production_context": dict(item.get("production_context") or {}),
        "stages": stages,
        "backbone_stages": backbone_stages,
        "orchestration": _orchestration_view(raw, item["pipeline_id"]),
        "shots": [_shot_view(shot) for shot in _latest_shot_records(raw, item["pipeline_id"])],
        "version": item.get("version"),
        "created_at": item.get("created_at"),
        "updated_at": item.get("updated_at"),
    }


def list_pipelines(project_id: str | None) -> dict[str, Any]:
    raw = state().read()
    items = [dict(v) for v in raw["pipelines"].values()]
    if project_id:
        items = [item for item in items if item.get("project_id") == project_id]
    items.sort(key=lambda item: item["pipeline_id"])
    return {
        "pipelines": [_pipeline_view(raw, item) for item in items],
        "revision": raw["revision"],
        "data_status": DATA_STATUS_OK,
        "data_gaps": [],
    }


def create_pipeline(payload: dict[str, Any]) -> dict[str, Any]:
    if not isinstance(payload, dict):
        raise CleanroomException(400, "INVALID_REQUEST", "请求体必须是对象")
    if not str(payload.get("project_id") or "").strip():
        raise CleanroomException(400, "INVALID_REQUEST", "project_id 不能为空")

    def mutate(raw: dict[str, Any]) -> dict[str, Any]:
        _ensure_shot_state(raw)
        raw["seq"] = int(raw.get("seq") or 0) + 1
        pipeline_id = "ep-%04d" % raw["seq"]
        stage_seq = sum(1 for _ in raw["stages"].values())
        now = storage.now_iso()
        prompt_item_ids = payload.get("prompt_item_ids") or {}
        if not isinstance(prompt_item_ids, dict):
            prompt_item_ids = {}
        raw_episode_code = payload.get("episode_code")
        episode_code = (
            storage.sanitize_episode_subdir(str(raw_episode_code))
            if raw_episode_code is not None and str(raw_episode_code).strip()
            else f"EP{raw['seq']:02d}"
        )
        record = {
            "pipeline_id": pipeline_id,
            "project_id": str(payload.get("project_id")),
            "title": str(payload.get("title") or "未命名剧集"),
            "episode_code": episode_code or "EP01",
            "schema_version": SCHEMA_VERSION_S1_S6,
            "seed": str(payload.get("seed") or ""),
            "prompt_library_id": str(payload.get("prompt_library_id") or ""),
            "prompt_item_ids": {k: str(v) for k, v in prompt_item_ids.items()},
            "production_context": dict(payload.get("production_context") or {}),
            "version": 1,
            "created_at": now,
            "updated_at": now,
        }
        raw["pipelines"][pipeline_id] = record
        for key in STAGE_KEYS:
            stage_seq += 1
            stage_id = "stg-%04d" % stage_seq
            raw["stages"][stage_id] = {
                "stage_id": stage_id,
                "pipeline_id": pipeline_id,
                "stage_key": key,
                "status": "pending",
                "version": 1,
                "result": {},
                "production_context": {},
                "started_at": None,
                "finished_at": None,
                "created_at": now,
                "updated_at": now,
            }
        _ensure_pipeline_backbone(raw, record, persist=True)
        _bump(raw)
        return _pipeline_view(raw, record)

    return state().mutate(mutate)


def get_pipeline(pipeline_id: str) -> dict[str, Any]:
    raw = state().read()
    item = raw["pipelines"].get(pipeline_id)
    if item is None:
        raise CleanroomException(404, "PIPELINE_NOT_FOUND", "剧集流水线不存在")
    pipeline = _pipeline_view(raw, item)
    return {"pipeline": pipeline, "revision": raw["revision"]}


# ---------------------------------------------------------------------------
# C12-T3 OpenFilm timeline_manifest
# ---------------------------------------------------------------------------


def _timeline_identifier(value: str, field_name: str) -> str:
    """校验时间线清单中的稳定 ASCII 长标识。"""
    if not isinstance(value, str):
        raise ValueError(f"{field_name} 必须是字符串")
    value = value.strip()
    if not value or len(value) > 128 or not value.isascii() or any(ch.isspace() for ch in value):
        raise ValueError(f"{field_name} 必须是非空 ASCII 标识")
    return value


def validate_timeline_clip_lut(raw_lut: Any) -> dict[str, Any] | None:
    """校验并归一化时间线片段的 overrides.lut。

    约定（QIN-555）：
    - 传 ``None`` 表示清除，落盘时移除 ``overrides.lut`` 键；
    - 拒绝裸文件名字符串、非对象、非法结构、越界 ``intensity`` 或非 ``lut`` 资产（``400 INVALID_TIMELINE_LUT``）；
    - 仅单向只读调用 ``gw.asset_registry.repository.get_asset`` 核验已登记资产存在且未删除（``404 LUT_ASSET_NOT_FOUND``）。
    """
    if raw_lut is None:
        return None
    if isinstance(raw_lut, str):
        raise CleanroomException(
            400,
            "INVALID_TIMELINE_LUT",
            "时间线 LUT 必须引用已登记 LUT 资产 ID，不再接受裸文件名",
        )
    if not isinstance(raw_lut, Mapping):
        raise CleanroomException(
            400,
            "INVALID_TIMELINE_LUT",
            "overrides.lut 必须是包含 lut_asset_id 的对象",
        )
    unknown_keys = set(raw_lut.keys()) - {"lut_asset_id", "intensity"}
    if unknown_keys:
        raise CleanroomException(
            400,
            "INVALID_TIMELINE_LUT",
            "overrides.lut 仅允许包含 lut_asset_id 与 intensity 字段",
        )
    raw_asset_id = raw_lut.get("lut_asset_id")
    if not isinstance(raw_asset_id, str):
        raise CleanroomException(
            400,
            "INVALID_TIMELINE_LUT",
            "lut_asset_id 必须是非空 ASCII 稳定资产 ID",
        )
    lut_asset_id = raw_asset_id.strip()
    if (
        not lut_asset_id
        or len(lut_asset_id) > 128
        or not lut_asset_id.isascii()
        or any(ch.isspace() for ch in lut_asset_id)
        or "/" in lut_asset_id
        or "\\" in lut_asset_id
        or ":" in lut_asset_id
    ):
        raise CleanroomException(
            400,
            "INVALID_TIMELINE_LUT",
            "lut_asset_id 必须是非空 ASCII 稳定资产 ID",
        )

    raw_intensity = raw_lut.get("intensity", 1.0)
    if raw_intensity is None:
        intensity = 1.0
    elif isinstance(raw_intensity, bool) or not isinstance(raw_intensity, (int, float)):
        raise CleanroomException(
            400,
            "INVALID_TIMELINE_LUT",
            "lut intensity 必须是 0.0 到 1.0 之间的有限数字",
        )
    else:
        intensity = float(raw_intensity)
        if not math.isfinite(intensity) or intensity < 0.0 or intensity > 1.0:
            raise CleanroomException(
                400,
                "INVALID_TIMELINE_LUT",
                "lut intensity 必须在 0.0 到 1.0 之间",
            )
        intensity = round(intensity, 6)

    # 仅单向只读查询 asset_registry，避免与 episode_pipeline 产生导入环。
    from gw.asset_registry import repository as asset_registry_repository

    try:
        asset = asset_registry_repository.get_asset(lut_asset_id)
    except CleanroomException as exc:
        if exc.status_code == 404 or exc.code == "ASSET_NOT_FOUND":
            raise CleanroomException(
                404,
                "LUT_ASSET_NOT_FOUND",
                f"LUT 资产 {lut_asset_id} 不存在或已删除",
            ) from None
        raise
    if (
        not isinstance(asset, Mapping)
        or asset.get("trashed")
        or asset.get("deleted")
        or asset.get("deleted_at")
    ):
        raise CleanroomException(
            404,
            "LUT_ASSET_NOT_FOUND",
            f"LUT 资产 {lut_asset_id} 不存在或已删除",
        )
    if str(asset.get("kind") or "").strip().lower() != "lut":
        raise CleanroomException(
            400,
            "INVALID_TIMELINE_LUT",
            f"资产 {lut_asset_id} 不是已登记 LUT 资产",
        )
    return {"lut_asset_id": lut_asset_id, "intensity": intensity}


class TimelineClip(BaseModel):
    """OpenFilm 轻量时间线中的单镜头片段。"""

    model_config = ConfigDict(extra="allow")

    shot_id: str = Field(..., min_length=1, max_length=128)
    asset_id: str = Field(..., min_length=1, max_length=128)
    at: float = Field(..., ge=0)
    duration: float = Field(..., gt=0)
    overrides: dict[str, Any] = Field(default_factory=dict)

    @field_validator("shot_id", "asset_id")
    @classmethod
    def validate_identifier(cls, value: str, info):
        return _timeline_identifier(value, info.field_name)

    @field_validator("at", "duration")
    @classmethod
    def validate_finite_time(cls, value: float, info):
        if not math.isfinite(value):
            raise ValueError(f"{info.field_name} 必须是有限数字")
        return value

    @field_validator("overrides")
    @classmethod
    def validate_overrides(cls, value: dict[str, Any]):
        if not isinstance(value, dict):
            raise ValueError("overrides 必须是对象")
        return value


class TimelineTrack(BaseModel):
    """OpenFilm 时间线轨道；当前首片以静态图 video 轨为主。"""

    model_config = ConfigDict(extra="allow")

    track_id: str = Field(..., min_length=1, max_length=128)
    kind: str = Field(default="video", min_length=1, max_length=32)
    clips: list[TimelineClip] = Field(default_factory=list)

    @field_validator("track_id")
    @classmethod
    def validate_track_identifier(cls, value: str):
        return _timeline_identifier(value, "track_id")

    @field_validator("kind")
    @classmethod
    def validate_kind(cls, value: str):
        value = value.strip().lower()
        if not value or not value.isascii() or any(ch.isspace() for ch in value):
            raise ValueError("kind 必须是非空 ASCII 标识")
        return value


class TimelineManifest(BaseModel):
    """可持久化的 OpenFilm timeline_manifest 数据模型。"""

    model_config = ConfigDict(extra="allow")

    manifest_id: str = Field(..., min_length=1, max_length=128)
    pipeline_id: str = Field(..., min_length=1, max_length=128)
    project_id: str = Field(..., min_length=1, max_length=128)
    schema_version: str = Field(default="openfilm.timeline_manifest.v1", min_length=1, max_length=64)
    version: int = Field(default=1, ge=1)
    tracks: list[TimelineTrack] = Field(..., min_length=1)
    metadata: dict[str, Any] = Field(default_factory=dict)
    created_at: str | None = None
    updated_at: str | None = None

    @field_validator("manifest_id", "pipeline_id", "project_id")
    @classmethod
    def validate_manifest_identifier(cls, value: str, info):
        return _timeline_identifier(value, info.field_name)

    @field_validator("schema_version")
    @classmethod
    def validate_schema_version(cls, value: str):
        if not value.isascii() or any(ch.isspace() for ch in value):
            raise ValueError("schema_version 必须是 ASCII 标识")
        return value


def _ensure_timeline_state(raw: dict[str, Any]) -> None:
    """兼容 C12-T3 之前已落盘的 episode_pipeline 快照。"""
    if not isinstance(raw.get("timeline_manifests"), dict):
        raw["timeline_manifests"] = {}
    if not isinstance(raw.get("timeline_seq"), int):
        raw["timeline_seq"] = 0


def _timeline_response(raw: dict[str, Any], manifest: dict[str, Any]) -> dict[str, Any]:
    """统一时间线响应，同时保留顶层字段方便现有前端逐步接入。"""
    clean = dict(manifest)
    response = {
        "timeline_manifest": clean,
        "manifest": clean,
        "revision": int(raw.get("revision") or 1),
        "data_status": DATA_STATUS_OK,
        "data_gaps": [],
    }
    response.update(clean)
    return response


def _timeline_payload(payload: Mapping[str, Any]) -> tuple[dict[str, Any], Any]:
    """兼容直接 body 与 {timeline_manifest, expected_version} 两种输入。"""
    if not isinstance(payload, Mapping):
        raise CleanroomException(400, "INVALID_TIMELINE_MANIFEST", "timeline_manifest 请求体必须是对象")
    outer = dict(payload)
    nested = outer.get("timeline_manifest")
    if not isinstance(nested, Mapping):
        nested = outer.get("manifest")
    data = dict(nested) if isinstance(nested, Mapping) else dict(outer)
    expected = outer.get("expected_version", data.pop("expected_version", None))
    tracks = data.get("tracks")
    if tracks is None:
        clips = data.get("clips")
        if clips is None:
            clips = data.get("shots")
        if clips is not None:
            tracks = [{"track_id": "video-01", "kind": "video", "clips": clips}]
            data["tracks"] = tracks
    if not isinstance(data.get("tracks"), list) or not data["tracks"]:
        raise CleanroomException(400, "INVALID_TIMELINE_MANIFEST", "timeline_manifest 至少需要一个轨道")
    normalized_tracks = []
    for index, track in enumerate(data["tracks"], start=1):
        if not isinstance(track, Mapping):
            raise CleanroomException(400, "INVALID_TIMELINE_MANIFEST", "轨道必须是对象")
        item = dict(track)
        item.setdefault("track_id", f"track-{index:02d}")
        if "clips" not in item and "segments" in item:
            item["clips"] = item.pop("segments")
        normalized_tracks.append(item)
    data["tracks"] = normalized_tracks
    return data, expected


def _validated_timeline(
    raw: dict[str, Any], pipeline_id: str, payload: Mapping[str, Any], *, version: int, manifest_id: str,
    now: str,
) -> dict[str, Any]:
    pipeline = raw.get("pipelines", {}).get(pipeline_id)
    if pipeline is None:
        raise CleanroomException(404, "PIPELINE_NOT_FOUND", "剧集流水线不存在")
    data, _ = _timeline_payload(payload)
    supplied_pipeline = data.get("pipeline_id")
    if supplied_pipeline not in (None, "", pipeline_id):
        raise CleanroomException(400, "INVALID_TIMELINE_MANIFEST", "pipeline_id 与路径不一致")
    supplied_project = data.get("project_id")
    project_id = str(pipeline.get("project_id") or "")
    if supplied_project not in (None, "", project_id):
        raise CleanroomException(403, "PROJECT_CONTEXT_MISMATCH", "时间线项目与流水线项目不一致")
    data["manifest_id"] = str(data.get("manifest_id") or manifest_id)
    data["pipeline_id"] = pipeline_id
    data["project_id"] = project_id
    data["version"] = version
    data["created_at"] = data.get("created_at") or now
    data["updated_at"] = now
    try:
        model = TimelineManifest.model_validate(data)
    except ValidationError:
        raise CleanroomException(400, "INVALID_TIMELINE_MANIFEST", "timeline_manifest 结构不合法") from None
    tracks = model.tracks
    track_ids = [track.track_id for track in tracks]
    shot_ids = [clip.shot_id for track in tracks for clip in track.clips]
    if len(track_ids) != len(set(track_ids)) or len(shot_ids) != len(set(shot_ids)):
        raise CleanroomException(400, "INVALID_TIMELINE_MANIFEST", "轨道与 shot_id 必须唯一")
    dumped = model.model_dump(mode="json", exclude_none=True)
    for track in dumped.get("tracks") or []:
        for clip in track.get("clips") or []:
            overrides = clip.get("overrides")
            if isinstance(overrides, dict) and "lut" in overrides:
                normalized_lut = validate_timeline_clip_lut(overrides["lut"])
                if normalized_lut is None:
                    overrides.pop("lut", None)
                else:
                    overrides["lut"] = normalized_lut
    return dumped


def _required_timeline_version(value: Any) -> int:
    if isinstance(value, bool) or not isinstance(value, int) or value < 1:
        raise CleanroomException(400, "INVALID_VERSION", "expected_version 必须为正整数")
    return value


def create_timeline_manifest(pipeline_id: str, payload: Mapping[str, Any]) -> dict[str, Any]:
    """创建并持久化一个 OpenFilm timeline_manifest。"""
    def mutate(raw: dict[str, Any]) -> dict[str, Any]:
        _ensure_timeline_state(raw)
        if pipeline_id not in raw.get("pipelines", {}):
            raise CleanroomException(404, "PIPELINE_NOT_FOUND", "剧集流水线不存在")
        existing_id = next(
            (key for key, value in raw["timeline_manifests"].items() if value.get("pipeline_id") == pipeline_id),
            None,
        )
        if existing_id is not None:
            raise CleanroomException(409, "TIMELINE_MANIFEST_EXISTS", "该流水线已有 timeline_manifest")
        raw["timeline_seq"] = int(raw.get("timeline_seq") or 0) + 1
        manifest_id = "timeline-%04d" % raw["timeline_seq"]
        now = storage.now_iso()
        manifest = _validated_timeline(raw, pipeline_id, payload, version=1, manifest_id=manifest_id, now=now)
        raw["timeline_manifests"][manifest_id] = manifest
        _bump(raw)
        return _timeline_response(raw, manifest)

    return state().mutate(mutate)


def get_timeline_manifest(pipeline_id: str) -> dict[str, Any]:
    """读取流水线的 timeline_manifest；不存在时明确 404。"""
    raw = state().read()
    _ensure_timeline_state(raw)
    if pipeline_id not in raw.get("pipelines", {}):
        raise CleanroomException(404, "PIPELINE_NOT_FOUND", "剧集流水线不存在")
    manifest = next(
        (value for value in raw["timeline_manifests"].values() if value.get("pipeline_id") == pipeline_id),
        None,
    )
    if manifest is None:
        raise CleanroomException(404, "TIMELINE_MANIFEST_NOT_FOUND", "timeline_manifest 不存在")
    return _timeline_response(raw, manifest)


def update_timeline_manifest(pipeline_id: str, payload: Mapping[str, Any]) -> dict[str, Any]:
    """以 expected_version CAS 更新现有 timeline_manifest。"""
    data, expected = _timeline_payload(payload)
    if expected is None:
        raise CleanroomException(400, "EXPECTED_VERSION_REQUIRED", "更新 timeline_manifest 必须携带 expected_version")
    expected_int = _required_timeline_version(expected)

    def mutate(raw: dict[str, Any]) -> dict[str, Any]:
        _ensure_timeline_state(raw)
        if pipeline_id not in raw.get("pipelines", {}):
            raise CleanroomException(404, "PIPELINE_NOT_FOUND", "剧集流水线不存在")
        manifest = next(
            (value for value in raw["timeline_manifests"].values() if value.get("pipeline_id") == pipeline_id),
            None,
        )
        if manifest is None:
            raise CleanroomException(404, "TIMELINE_MANIFEST_NOT_FOUND", "timeline_manifest 不存在")
        current = int(manifest.get("version") or 1)
        if expected_int != current:
            raise VersionConflictException(expected_int, current, "timeline_manifest 版本冲突，请重新读取后重试")
        now = storage.now_iso()
        updated = _validated_timeline(
            raw, pipeline_id, data, version=current + 1,
            manifest_id=str(manifest.get("manifest_id") or ""), now=now,
        )
        raw["timeline_manifests"][updated["manifest_id"]] = updated
        _bump(raw)
        return _timeline_response(raw, updated)

    return state().mutate(mutate)


# 便于仓储调用方使用更语义化的名称；仍共享同一 JSON 命名空间与 CAS 实现。
initialize_timeline_manifest = create_timeline_manifest
list_timeline_manifest = get_timeline_manifest


def _find_stage(raw: dict[str, Any], pipeline_id: str, stage_id: str) -> dict[str, Any]:
    if pipeline_id not in raw["pipelines"]:
        raise CleanroomException(404, "PIPELINE_NOT_FOUND", "剧集流水线不存在")
    for item in raw["stages"].values():
        if item.get("pipeline_id") != pipeline_id:
            continue
        # 前端以阶段 key 调用，契约用 stage_id，二者都接受。
        if item.get("stage_id") == stage_id or item.get("stage_key") == stage_id:
            return item
    raise CleanroomException(404, "STAGE_NOT_FOUND", "流水线阶段不存在")


def _touch(raw: dict[str, Any], pipeline: dict[str, Any]) -> None:
    pipeline["updated_at"] = storage.now_iso()
    pipeline["version"] = int(pipeline.get("version") or 1) + 1


def _require_stage_version(payload: dict[str, Any], stage: dict[str, Any]) -> int:
    expected = payload.get("expected_version")
    if type(expected) is not int or expected < 1:
        raise CleanroomException(400, "INVALID_REQUEST", "expected_version 必须为正整数")
    current = int(stage.get("version") or 1)
    if expected != current:
        raise VersionConflictException(expected, current, "阶段版本冲突，请重新读取后重试")
    return expected


def start_stage(pipeline_id: str, stage_id: str, payload: dict[str, Any]) -> dict[str, Any]:
    payload = payload if isinstance(payload, dict) else {}

    def mutate(raw: dict[str, Any]) -> dict[str, Any]:
        stage = _find_stage(raw, pipeline_id, stage_id)
        _require_stage_version(payload, stage)
        if stage.get("status") == "running":
            raise CleanroomException(409, "INVALID_STATE_TRANSITION", "阶段已在运行")
        if stage.get("status") in ("completed", "cancelled"):
            raise CleanroomException(409, "INVALID_STATE_TRANSITION", "阶段已终态，不能重新启动")
        stage["status"] = "running"
        stage["started_at"] = storage.now_iso()
        stage["finished_at"] = None
        stage["version"] = int(stage.get("version") or 1) + 1
        _sync_legacy_stage_to_backbone(raw, raw["pipelines"][pipeline_id], stage)
        _touch(raw, raw["pipelines"][pipeline_id])
        _bump(raw)
        return {"stage": _stage_view(stage, raw["pipelines"][pipeline_id].get("prompt_item_ids") or {})}

    return state().mutate(mutate)


def complete_stage(pipeline_id: str, stage_id: str, payload: dict[str, Any]) -> dict[str, Any]:
    payload = payload if isinstance(payload, dict) else {}

    def mutate(raw: dict[str, Any]) -> dict[str, Any]:
        stage = _find_stage(raw, pipeline_id, stage_id)
        _require_stage_version(payload, stage)
        if stage.get("status") == "pending":
            raise CleanroomException(409, "INVALID_STATE_TRANSITION", "阶段尚未启动，不能直接完成")
        if stage.get("status") in ("completed", "cancelled"):
            raise CleanroomException(409, "INVALID_STATE_TRANSITION", "阶段已终态")
        requested = str(payload.get("status") or "completed")
        if requested not in ("completed", "failed"):
            raise CleanroomException(400, "INVALID_REQUEST", "status 只接受 completed/failed")
        stage["status"] = requested
        stage["result"] = {
            "status": requested,
            "output_asset_ids": list(payload.get("output_asset_ids") or []),
            "output_text": str(payload.get("output_text") or ""),
            "source_job_id": str(payload.get("source_job_id") or ""),
            "message": str(payload.get("message") or ""),
        }
        stage["finished_at"] = storage.now_iso()
        stage["version"] = int(stage.get("version") or 1) + 1
        _sync_legacy_stage_to_backbone(raw, raw["pipelines"][pipeline_id], stage)
        _touch(raw, raw["pipelines"][pipeline_id])
        _bump(raw)
        return {"stage": _stage_view(stage, raw["pipelines"][pipeline_id].get("prompt_item_ids") or {})}

    return state().mutate(mutate)


def cancel_stage(pipeline_id: str, stage_id: str, payload: dict[str, Any]) -> dict[str, Any]:
    payload = payload if isinstance(payload, dict) else {}

    def mutate(raw: dict[str, Any]) -> dict[str, Any]:
        stage = _find_stage(raw, pipeline_id, stage_id)
        _require_stage_version(payload, stage)
        if stage.get("status") in ("completed", "cancelled"):
            raise CleanroomException(409, "INVALID_STATE_TRANSITION", "阶段已终态，不能取消")
        stage["status"] = "cancelled"
        stage["result"] = {"status": "cancelled", "message": str(payload.get("message") or "")}
        stage["finished_at"] = storage.now_iso()
        stage["version"] = int(stage.get("version") or 1) + 1
        _sync_legacy_stage_to_backbone(raw, raw["pipelines"][pipeline_id], stage)
        _touch(raw, raw["pipelines"][pipeline_id])
        _bump(raw)
        return {"stage": _stage_view(stage, raw["pipelines"][pipeline_id].get("prompt_item_ids") or {})}

    return state().mutate(mutate)


def _idempotency_key(value: Any) -> str:
    key = str(value or "").strip()
    if not key or len(key) > 128 or any(ord(char) < 0x21 or ord(char) > 0x7E for char in key):
        raise CleanroomException(400, "IDEMPOTENCY_KEY_REQUIRED", "必须提供有效的 Idempotency-Key")
    return key


def _shot_identifier(value: Any) -> str:
    shot_id = str(value or "").strip()
    if not shot_id or len(shot_id) > 128 or not shot_id.isascii() or any(char.isspace() for char in shot_id):
        raise CleanroomException(400, "INVALID_SHOT_ID", "shot_id 必须是非空 ASCII 标识")
    return shot_id


def _request_fingerprint(payload: dict[str, Any]) -> str:
    encoded = json.dumps(payload, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(encoded.encode("utf-8")).hexdigest()


def _shot_record(raw: dict[str, Any], pipeline_id: str, shot_id: str, *, generation_id: str | None = None) -> dict[str, Any]:
    _ensure_shot_state(raw)
    candidates = [
        item for item in raw["shots"].values()
        if item.get("pipeline_id") == pipeline_id and item.get("shot_id") == shot_id
        and (generation_id is None or item.get("generation_id") == generation_id)
    ]
    if not candidates:
        raise CleanroomException(404, "SHOT_NOT_FOUND", "镜头生成记录不存在")
    return max(candidates, key=lambda item: int(item.get("sequence") or 0))


def _shot_source(target: str, workflow_id: str, output: dict[str, Any], asset_id: str) -> dict[str, Any]:
    source_url = output.get("url") or output.get("content_url")
    if not isinstance(source_url, str) or not source_url.strip():
        source_url = f"/api/god_workflow/assets/{asset_id}/content"
    source = {"provider": target, "source_url": source_url}
    if workflow_id:
        source["workflow_artifact_id"] = workflow_id
    return source


def _task_state(task: dict[str, Any]) -> tuple[str, str]:
    status = str(task.get("status") or task.get("execution_status") or "").strip().lower()
    if status in {"accepted", "queued", "pending"}:
        return "queued", "poll_job"
    if status in {"running", "processing"}:
        return "running", "poll_job"
    if status in {"completed", "succeeded", "success"}:
        return "completed", "review_source"
    if status in {"failed", "cancelled", "canceled", "abandoned"}:
        return ("failed" if status == "failed" else "failed"), "retry_generation"
    if status in {"outcome_unknown", "unknown", "interrupted"}:
        return "unknown", "reconcile_provider"
    return "waiting", "poll_job"


def _registered_output(task: dict[str, Any]) -> dict[str, Any] | None:
    outputs = task.get("outputs")
    if not isinstance(outputs, list):
        return None
    for output in outputs:
        if not isinstance(output, dict) or not output.get("registered"):
            continue
        asset_id = str(output.get("asset_id") or "").strip()
        if asset_id:
            return output
    return None


def reserve_single_shot(
    pipeline_id: str,
    shot_id: str,
    payload: dict[str, Any],
    idempotency_key: Any,
    *,
    actor_key: str = "",
) -> dict[str, Any]:
    """原子预留一条镜头生成意图，确保外部副作用前已有可恢复账本。"""
    if not isinstance(payload, dict):
        raise CleanroomException(400, "INVALID_REQUEST", "请求体必须是 JSON 对象")
    shot_id = _shot_identifier(shot_id)
    key = _idempotency_key(idempotency_key)
    fingerprint = _request_fingerprint(payload)
    source = payload.get("source_context") or {}
    if not isinstance(source, dict):
        raise CleanroomException(400, "INVALID_REQUEST", "来源上下文必须是对象")

    def mutate(raw: dict[str, Any]) -> dict[str, Any]:
        _ensure_shot_state(raw)
        pipeline = raw["pipelines"].get(pipeline_id)
        if pipeline is None:
            raise CleanroomException(404, "PIPELINE_NOT_FOUND", "剧集流水线不存在")
        for item in raw["shots"].values():
            if item.get("idempotency_key") != key:
                continue
            if item.get("request_fingerprint") != fingerprint:
                raise CleanroomException(409, "IDEMPOTENCY_CONFLICT", "幂等键已用于不同请求")
            if item.get("pipeline_id") != pipeline_id or item.get("shot_id") != shot_id:
                raise CleanroomException(409, "IDEMPOTENCY_CONFLICT", "幂等键已用于另一镜头")
            if actor_key and item.get("actor_key") and item.get("actor_key") != actor_key:
                raise CleanroomException(404, "SHOT_NOT_FOUND", "镜头生成记录不存在")
            return {
                "shot": _shot_view(item),
                "generation_id": item["generation_id"],
                # 幂等重放绝不重试不确定的外部副作用；原请求仍在提交时
                # 保留当前账本，调用方可按 next_action 继续读取或人工协调。
                "needs_submit": False,
                "idempotent_replay": True,
            }

        source_project = str(source.get("project_id") or pipeline.get("project_id") or "")
        if source_project != str(pipeline.get("project_id") or ""):
            raise CleanroomException(403, "PROJECT_CONTEXT_MISMATCH", "镜头来源项目与流水线项目不一致")

        expected = payload.get("expected_version")
        if expected is not None:
            try:
                expected_int = int(expected)
            except (TypeError, ValueError):
                raise CleanroomException(400, "INVALID_VERSION", "expected_version 必须为正整数") from None
            if expected_int <= 0:
                raise CleanroomException(400, "INVALID_VERSION", "expected_version 必须为正整数")
            if expected_int != int(pipeline.get("version") or 1):
                raise VersionConflictException(expected_int, int(pipeline.get("version") or 1), "流水线版本冲突，请重新读取后重试")

        latest = _latest_shot_records(raw, pipeline_id)
        prior = next((item for item in latest if item.get("shot_id") == shot_id), None)
        if prior is not None and prior.get("status") in SHOT_ACTIVE_STATUS:
            raise CleanroomException(409, "SHOT_GENERATION_IN_PROGRESS", "该镜头已有生成任务，请使用原幂等键查询")

        raw["shot_seq"] = int(raw.get("shot_seq") or 0) + 1
        sequence = raw["shot_seq"]
        version = 1 + max(
            [int(item.get("version") or 0) for item in raw["shots"].values()
             if item.get("pipeline_id") == pipeline_id and item.get("shot_id") == shot_id] or [0]
        )
        now = storage.now_iso()
        generation_id = "shot-%04d" % sequence
        target = str(payload.get("target") or "local_comfy").strip().lower()
        if target == "comfyui":
            target = "local_comfy"
        elif target == "runninghub":
            target = "rh_cloud"
        if target not in {"local_comfy", "rh_cloud"}:
            raise CleanroomException(400, "INVALID_TARGET", "不支持的执行目标")
        item = {
            "generation_id": generation_id,
            "sequence": sequence,
            "pipeline_id": pipeline_id,
            "project_id": source_project,
            "entity_id": str(source.get("entity_id") or payload.get("entity_id") or ""),
            "episode_id": str(source.get("episode_id") or payload.get("episode_id") or ""),
            "scene_id": str(source.get("scene_id") or payload.get("scene_id") or ""),
            "canvas_id": str(source.get("canvas_id") or payload.get("canvas_id") or ""),
            "shot_id": shot_id,
            "status": "submitting",
            "next_action": "submit_generation",
            "target": target,
            "workflow_id": str(payload.get("workflow_id") or ""),
            "version": version,
            "idempotency_key": key,
            "request_fingerprint": fingerprint,
            "actor_key": actor_key,
            "data_gaps": [],
            "error": {},
            "created_at": now,
            "updated_at": now,
        }
        raw["shots"][generation_id] = item
        _touch(raw, pipeline)
        _bump(raw)
        return {"shot": _shot_view(item), "generation_id": generation_id, "needs_submit": True, "idempotent_replay": False}

    return state().mutate(mutate)


def bind_single_shot(pipeline_id: str, shot_id: str, task: dict[str, Any]) -> dict[str, Any]:
    """把执行器返回的真实任务/资产绑定到镜头；不从缺失字段推造成功。"""
    if not isinstance(task, dict):
        raise CleanroomException(502, "WORKFLOW_PROVIDER_INVALID_RESPONSE", "执行器响应无效")

    def mutate(raw: dict[str, Any]) -> dict[str, Any]:
        item = _shot_record(raw, pipeline_id, _shot_identifier(shot_id))
        pipeline = raw["pipelines"][pipeline_id]
        job_id = str(task.get("job_id") or task.get("task_id") or "").strip()
        if job_id and item.get("job_id") and item.get("job_id") != job_id:
            raise CleanroomException(409, "IDEMPOTENCY_CONFLICT", "任务已绑定到另一 job_id")
        if item.get("status") in {"completed", "failed", "unknown"} and not job_id:
            return {"shot": _shot_view(item), "data_status": "ok", "data_gaps": list(item.get("data_gaps") or [])}

        status, next_action = _task_state(task)
        if not job_id:
            status, next_action = "unknown", "reconcile_provider"
        output = _registered_output(task)
        if status == "completed" and output is None:
            status, next_action = "waiting", "collect_asset"
        item["status"] = status
        item["next_action"] = next_action
        if job_id:
            item["job_id"] = job_id
        remote_id = str(task.get("remote_task_id") or task.get("prompt_id") or "").strip()
        if remote_id:
            item["remote_task_id"] = remote_id
        target = str(task.get("target") or item.get("target") or "")
        if target:
            item["target"] = target
        gaps = task.get("data_gaps")
        item["data_gaps"] = [str(gap) for gap in gaps if str(gap).strip()] if isinstance(gaps, list) else []
        messages = task.get("messages")
        remote_id_missing = bool(task.get("remote_id_missing")) or "remote_task_id_missing" in item["data_gaps"]
        if remote_id_missing:
            status, next_action = "unknown", "reconcile_provider"
        if not job_id and "job_id_missing" not in item["data_gaps"]:
            item["data_gaps"].append("job_id_missing")
        if remote_id_missing and "remote_task_id_missing" not in item["data_gaps"]:
            item["data_gaps"].append("remote_task_id_missing")
        item["status"] = status
        item["next_action"] = next_action
        if status in {"failed", "unknown", "waiting"}:
            code = str(task.get("error_code") or (messages[0] if isinstance(messages, list) and messages else ""))
            if code:
                item["error"] = {"code": code, "message": "任务状态需要人工处理"}

        # 资产只能绑定在有稳定本地 job_id、已确认完成且输出已登记时。
        # 缺少远端身份或处于失败/未知态的输出不能升级为成功资产。
        if output is not None and job_id and status == "completed":
            asset_id = str(output.get("asset_id") or "").strip()
            item["asset_id"] = asset_id
            item["version_id"] = "%s-v%03d" % (asset_id, int(item.get("version") or 1))
            item["source"] = _shot_source(target, str(item.get("workflow_id") or task.get("workflow_id") or ""), output, asset_id)

        item["updated_at"] = storage.now_iso()
        _touch(raw, pipeline)
        _bump(raw)
        return {"shot": _shot_view(item), "data_status": "ok", "data_gaps": list(item.get("data_gaps") or [])}

    return state().mutate(mutate)


def mark_single_shot_failure(pipeline_id: str, shot_id: str, code: str, message: str) -> dict[str, Any]:
    """记录执行器未接入、失败或未知，供轮询/刷新显示下一步。"""
    def mutate(raw: dict[str, Any]) -> dict[str, Any]:
        item = _shot_record(raw, pipeline_id, _shot_identifier(shot_id))
        pipeline = raw["pipelines"][pipeline_id]
        code_value = str(code or "WORKFLOW_EXECUTION_FAILED")
        if code_value in {"WORKFLOW_EXECUTOR_UNAVAILABLE", "NODE_SCHEMA_REQUIRED", "VIDEO_PROVIDER_NOT_CONFIGURED"}:
            status, next_action = "waiting", "configure_executor"
        elif code_value in {"WORKFLOW_SUBMIT_RESULT_UNKNOWN", "OUTCOME_UNKNOWN_NO_REMOTE_ID", "RH_TASK_STATUS_UNKNOWN"}:
            status, next_action = "unknown", "reconcile_provider"
        else:
            status, next_action = "failed", "retry_generation"
        item.update({
            "status": status,
            "next_action": next_action,
            "data_gaps": [code_value],
            "error": {"code": code_value, "message": str(message or "任务未完成")[:300]},
            "updated_at": storage.now_iso(),
        })
        _touch(raw, pipeline)
        _bump(raw)
        return {"shot": _shot_view(item), "data_status": "degraded", "data_gaps": [code_value]}
    return state().mutate(mutate)


def get_single_shot(pipeline_id: str, shot_id: str) -> dict[str, Any]:
    raw = state().read()
    if pipeline_id not in raw.get("pipelines", {}):
        raise CleanroomException(404, "PIPELINE_NOT_FOUND", "剧集流水线不存在")
    item = _shot_record(raw, pipeline_id, _shot_identifier(shot_id))
    return {"shot": _shot_view(item), "revision": raw.get("revision", 1), "data_status": "ok", "data_gaps": list(item.get("data_gaps") or [])}


# ---------------------------------------------------------------------------
# QIN-763: 剧集 S1～S6 单一真源、版本/草稿 CAS 与阶段托管状态机
# ---------------------------------------------------------------------------


def get_backbone_stage(pipeline_id: str, stage_code: str) -> dict[str, Any]:
    """读取单个 S1～S6 规范阶段视图（兼容旧 4 阶段快照无损投影）。"""
    code = normalize_stage_code(stage_code)
    raw = state().read()
    pipeline = raw.get("pipelines", {}).get(pipeline_id)
    if pipeline is None:
        raise CleanroomException(404, "PIPELINE_NOT_FOUND", "剧集流水线不存在")
    stages_map = _ensure_pipeline_backbone(raw, pipeline, persist=False)
    return {
        "pipeline_id": pipeline_id,
        "stage": _backbone_stage_view(stages_map[code]),
        "revision": raw.get("revision", 1),
    }


def _require_positive_int(value: Any, *, field: str, code: str = "INVALID_VERSION") -> int:
    if isinstance(value, bool) or not isinstance(value, int) or value < 1:
        raise CleanroomException(400, code, f"{field} 必须为正整数")
    return value


def _mark_backbone_descendants_stale(
    stages_map: dict[str, dict[str, Any]],
    changed_stage: str,
    *,
    source_version: int,
    reason: str = "upstream_stage_edited",
) -> list[str]:
    """上游主干阶段变更后，将后续 S1～S6 衍生阶段标记为 stale。"""
    if changed_stage not in BACKBONE_STAGE_CODES:
        return []
    start_idx = BACKBONE_STAGE_CODES.index(changed_stage) + 1
    stale_codes: list[str] = []
    for code in BACKBONE_STAGE_CODES[start_idx:]:
        stage = stages_map.get(code)
        if isinstance(stage, dict):
            stage["stale"] = True
            stage["stale_reason"] = reason
            stage["stale_source_stage"] = changed_stage
            stage["stale_source_version"] = int(source_version)
            stale_codes.append(code)
    return stale_codes


def commit_stage_version(
    pipeline_id: str,
    stage_code: str,
    *,
    content: Mapping[str, Any],
    expected_version: int,
    source: str = "manual",
    summary: str = "",
    run_id: str | None = None,
    artifact_refs: list[str] | None = None,
    status: str | None = None,
    allow_while_active: bool = False,
    expected_epoch: int | None = None,
) -> dict[str, Any]:
    """以 expected_version CAS 提交 S1～S6 阶段新版本，并标记下游衍生版本 stale。"""
    code = normalize_stage_code(stage_code)
    expected_int = _require_positive_int(expected_version, field="expected_version")
    if not isinstance(content, Mapping):
        raise CleanroomException(400, "INVALID_STAGE_CONTENT", "content 必须是对象")
    if status is not None and status not in STAGE_STATUS:
        raise CleanroomException(400, "INVALID_REQUEST", f"非法阶段状态：{status}")

    mark_backbone_descendants_stale = _mark_backbone_descendants_stale

    def mutate(raw: dict[str, Any]) -> dict[str, Any]:
        pipeline = raw.get("pipelines", {}).get(pipeline_id)
        if pipeline is None:
            raise CleanroomException(404, "PIPELINE_NOT_FOUND", "剧集流水线不存在")
        orch = _orchestration_view(raw, pipeline_id)
        if expected_epoch is not None and int(expected_epoch) != int(orch["orchestration_epoch"]):
            raise CleanroomException(
                409,
                "ORCHESTRATION_EPOCH_STALE",
                "托管代际已变更（可能已暂停或取消），拒绝写入在途迟到结果",
            )
        if not allow_while_active and orch["status"] in ORCHESTRATION_RUNNING_STATUSES:
            raise CleanroomException(
                409,
                "EPISODE_RUN_ACTIVE",
                "剧集托管运行中，请先暂停托管后再手改阶段内容",
            )
        stages_map = _ensure_pipeline_backbone(raw, pipeline, persist=True)
        record = stages_map[code]
        current = int(record.get("version") or 1)
        if expected_int != current:
            raise VersionConflictException(
                expected_int, current, f"阶段 {code} 版本冲突，请重新读取后重试"
            )
        now = storage.now_iso()
        next_version = current + 1
        copied_content = dict(content)
        version_entry = {
            "version_id": f"{pipeline_id}-{code}-v{next_version:03d}",
            "version": next_version,
            "source": str(source or STAGE_VERSION_SOURCE_MANUAL),
            "summary": str(summary or ""),
            "content": copied_content,
            "artifact_refs": [str(ref) for ref in (artifact_refs or []) if str(ref).strip()],
            "run_id": str(run_id) if run_id else None,
            "created_at": now,
        }
        record["version"] = next_version
        record["current_content"] = copied_content
        record.setdefault("versions", []).append(version_entry)
        record["stale"] = False
        record["stale_reason"] = None
        record["stale_source_stage"] = None
        record["stale_source_version"] = None
        if status is not None:
            record["status"] = status
        elif record.get("status") == "pending":
            record["status"] = "completed"
        record["updated_at"] = now
        stale_stages = mark_backbone_descendants_stale(
            stages_map,
            code,
            source_version=next_version,
            reason=f"{source}_update_{code}",
        )
        _sync_backbone_to_legacy_stage(raw, pipeline_id, code, record)
        _touch(raw, pipeline)
        _bump(raw)
        return {
            "pipeline_id": pipeline_id,
            "stage": _backbone_stage_view(record),
            "stale_downstream_stages": stale_stages,
            "revision": raw["revision"],
        }

    return state().mutate(mutate)


def record_stage_draft(
    pipeline_id: str,
    stage_code: str,
    *,
    content: Mapping[str, Any],
    diff_summary: str = "",
    run_id: str | None = None,
    agent_stage: str | None = None,
    expected_epoch: int | None = None,
    artifact_refs: list[str] | None = None,
) -> dict[str, Any]:
    """Copilot 模式写入候选草稿，绝不覆写阶段 current_content 或推进版本号。"""
    code = normalize_stage_code(stage_code)
    if not isinstance(content, Mapping):
        raise CleanroomException(400, "INVALID_STAGE_CONTENT", "草稿 content 必须是对象")

    def mutate(raw: dict[str, Any]) -> dict[str, Any]:
        pipeline = raw.get("pipelines", {}).get(pipeline_id)
        if pipeline is None:
            raise CleanroomException(404, "PIPELINE_NOT_FOUND", "剧集流水线不存在")
        orch = _orchestration_view(raw, pipeline_id)
        if expected_epoch is not None and int(expected_epoch) != int(orch["orchestration_epoch"]):
            raise CleanroomException(
                409,
                "ORCHESTRATION_EPOCH_STALE",
                "托管代际已变更，拒绝写入迟到候选草稿",
            )
        stages_map = _ensure_pipeline_backbone(raw, pipeline, persist=True)
        record = stages_map[code]
        raw["draft_seq"] = int(raw.get("draft_seq") or 0) + 1
        draft_id = f"draft-{raw['draft_seq']:04d}"
        now = storage.now_iso()
        draft = {
            "draft_id": draft_id,
            "stage_code": code,
            "base_version": int(record.get("version") or 1),
            "status": "pending",
            "content": dict(content),
            "diff_summary": str(diff_summary or ""),
            "run_id": str(run_id) if run_id else None,
            "agent_stage": str(agent_stage) if agent_stage else None,
            "artifact_refs": [str(ref) for ref in (artifact_refs or []) if str(ref).strip()],
            "created_at": now,
            "adopted_at": None,
        }
        record.setdefault("pending_drafts", []).append(draft)
        record["updated_at"] = now
        _bump(raw)
        return {
            "pipeline_id": pipeline_id,
            "draft": dict(draft),
            "stage": _backbone_stage_view(record),
            "revision": raw["revision"],
        }

    return state().mutate(mutate)


def adopt_stage_draft(
    pipeline_id: str,
    stage_code: str,
    draft_id: str,
    *,
    expected_version: int,
) -> dict[str, Any]:
    """显式采纳 Copilot 候选草稿并按 expected_version CAS 生成新阶段版本。"""
    code = normalize_stage_code(stage_code)
    expected_int = _require_positive_int(expected_version, field="expected_version")
    clean_draft_id = str(draft_id or "").strip()
    if not clean_draft_id:
        raise CleanroomException(400, "INVALID_REQUEST", "draft_id 不能为空")

    mark_backbone_descendants_stale = _mark_backbone_descendants_stale

    def mutate(raw: dict[str, Any]) -> dict[str, Any]:
        pipeline = raw.get("pipelines", {}).get(pipeline_id)
        if pipeline is None:
            raise CleanroomException(404, "PIPELINE_NOT_FOUND", "剧集流水线不存在")
        orch = _orchestration_view(raw, pipeline_id)
        if (
            orch["status"] in ORCHESTRATION_RUNNING_STATUSES
            and orch.get("mode") != "copilot"
        ):
            raise CleanroomException(
                409,
                "EPISODE_RUN_ACTIVE",
                "剧集自动托管运行中，请先暂停托管后再采纳候选草稿",
            )
        stages_map = _ensure_pipeline_backbone(raw, pipeline, persist=True)
        record = stages_map[code]
        current = int(record.get("version") or 1)
        if expected_int != current:
            raise VersionConflictException(
                expected_int, current, f"阶段 {code} 版本冲突，无法采纳草稿"
            )
        draft = next(
            (
                item
                for item in record.get("pending_drafts", [])
                if item.get("draft_id") == clean_draft_id
            ),
            None,
        )
        if draft is None:
            raise CleanroomException(404, "STAGE_DRAFT_NOT_FOUND", "候选草稿不存在")
        if draft.get("status") != "pending":
            raise CleanroomException(409, "STAGE_DRAFT_ALREADY_RESOLVED", "候选草稿已处理")
        now = storage.now_iso()
        next_version = current + 1
        copied_content = dict(draft.get("content") or {})
        version_entry = {
            "version_id": f"{pipeline_id}-{code}-v{next_version:03d}",
            "version": next_version,
            "source": STAGE_VERSION_SOURCE_COPILOT_ADOPTED,
            "summary": str(draft.get("diff_summary") or f"采纳草稿 {clean_draft_id}"),
            "content": copied_content,
            "artifact_refs": list(draft.get("artifact_refs") or []),
            "run_id": draft.get("run_id"),
            "draft_id": clean_draft_id,
            "created_at": now,
        }
        draft["status"] = "adopted"
        draft["adopted_at"] = now
        record["version"] = next_version
        record["current_content"] = copied_content
        record.setdefault("versions", []).append(version_entry)
        record["stale"] = False
        record["stale_reason"] = None
        record["stale_source_stage"] = None
        record["stale_source_version"] = None
        if record.get("status") == "pending":
            record["status"] = "completed"
        record["updated_at"] = now
        stale_stages = mark_backbone_descendants_stale(
            stages_map,
            code,
            source_version=next_version,
            reason=f"copilot_adopted_{code}",
        )
        _sync_backbone_to_legacy_stage(raw, pipeline_id, code, record)
        _touch(raw, pipeline)
        _bump(raw)
        return {
            "pipeline_id": pipeline_id,
            "adopted_draft_id": clean_draft_id,
            "stage": _backbone_stage_view(record),
            "stale_downstream_stages": stale_stages,
            "revision": raw["revision"],
        }

    return state().mutate(mutate)


def record_stage_export(
    pipeline_id: str,
    stage_code: str,
    *,
    export_record: Mapping[str, Any],
) -> dict[str, Any]:
    """在物理文件原子落盘成功后，登记阶段导出记录到单一真源。"""
    code = normalize_stage_code(stage_code)

    def mutate(raw: dict[str, Any]) -> dict[str, Any]:
        pipeline = raw.get("pipelines", {}).get(pipeline_id)
        if pipeline is None:
            raise CleanroomException(404, "PIPELINE_NOT_FOUND", "剧集流水线不存在")
        stages_map = _ensure_pipeline_backbone(raw, pipeline, persist=True)
        record = stages_map[code]
        entry = dict(export_record)
        record.setdefault("exports", []).append(entry)
        record["updated_at"] = storage.now_iso()
        _touch(raw, pipeline)
        _bump(raw)
        return {
            "pipeline_id": pipeline_id,
            "stage": _backbone_stage_view(record),
            "export": entry,
            "revision": raw["revision"],
        }

    return state().mutate(mutate)


def get_orchestration(pipeline_id: str) -> dict[str, Any]:
    raw = state().read()
    if pipeline_id not in raw.get("pipelines", {}):
        raise CleanroomException(404, "PIPELINE_NOT_FOUND", "剧集流水线不存在")
    return _orchestration_view(raw, pipeline_id)


def begin_orchestration(
    pipeline_id: str,
    *,
    mode: str,
    action: str,
    stage_range: list[str],
    stop_gates: list[str],
    max_model_calls: int | None = None,
) -> dict[str, Any]:
    """原子预占单剧集托管槽位并递增围栏代际；已有活跃托管时返回 409。"""
    if mode not in ORCHESTRATION_MODES:
        raise CleanroomException(400, "INVALID_ORCHESTRATION_MODE", f"不支持的托管模式：{mode}")
    if action not in ORCHESTRATION_ACTIONS:
        raise CleanroomException(400, "INVALID_EPISODE_ACTION", f"不支持的剧集动作：{action}")
    normalized_range = [normalize_stage_code(code) for code in stage_range]
    if not normalized_range:
        raise CleanroomException(400, "INVALID_STAGE_RANGE", "stage_range 不能为空")
    normalized_gates = [normalize_stage_code(code) for code in stop_gates]
    if max_model_calls is not None:
        _require_positive_int(max_model_calls, field="max_model_calls", code="INVALID_REQUEST")

    def mutate(raw: dict[str, Any]) -> dict[str, Any]:
        pipeline = raw.get("pipelines", {}).get(pipeline_id)
        if pipeline is None:
            raise CleanroomException(404, "PIPELINE_NOT_FOUND", "剧集流水线不存在")
        _ensure_backbone_state(raw)
        existing = _orchestration_view(raw, pipeline_id)
        if existing["status"] in ORCHESTRATION_ACTIVE_STATUSES:
            raise CleanroomException(
                409,
                "EPISODE_RUN_ALREADY_ACTIVE",
                f"剧集 {pipeline_id} 已有进行中的托管任务（status={existing['status']}）",
            )
        stages_map = _ensure_pipeline_backbone(raw, pipeline, persist=True)
        base_versions = {
            code: int(stages_map[code].get("version") or 1) for code in BACKBONE_STAGE_CODES
        }
        snapshots = {
            code: {
                "version": int(stages_map[code].get("version") or 1),
                "content": dict(stages_map[code].get("current_content") or {}),
            }
            for code in BACKBONE_STAGE_CODES
        }
        next_epoch = int(existing["orchestration_epoch"]) + 1
        now = storage.now_iso()
        record = {
            **_default_orchestration_record(pipeline_id),
            "status": "queued",
            "mode": mode,
            "action": action,
            "stage_range": normalized_range,
            "stop_gates": normalized_gates,
            "max_model_calls": max_model_calls,
            "current_stage": normalized_range[0],
            "orchestration_epoch": next_epoch,
            "base_stage_versions": base_versions,
            "stage_snapshots": snapshots,
            "updated_at": now,
        }
        raw["orchestrations"][pipeline_id] = record
        _touch(raw, pipeline)
        _bump(raw)
        return _orchestration_view(raw, pipeline_id)

    return state().mutate(mutate)


def attach_orchestration_run(
    pipeline_id: str,
    *,
    expected_epoch: int,
    run_id: str,
    job_id: str,
    status: str = "running",
    current_stage: str | None = None,
) -> dict[str, Any]:
    """将 agent_runtime 创建的 run_id/job_id 绑定到已预占的剧集托管代际。"""
    def mutate(raw: dict[str, Any]) -> dict[str, Any]:
        pipeline = raw.get("pipelines", {}).get(pipeline_id)
        if pipeline is None:
            raise CleanroomException(404, "PIPELINE_NOT_FOUND", "剧集流水线不存在")
        _ensure_backbone_state(raw)
        record = raw["orchestrations"].get(pipeline_id)
        if not isinstance(record, dict) or int(record.get("orchestration_epoch") or 0) != int(expected_epoch):
            raise CleanroomException(409, "ORCHESTRATION_EPOCH_STALE", "托管代际已变更，无法绑定运行")
        if record.get("status") == "queued":
            record["active_run_id"] = str(run_id)
            record["active_job_id"] = str(job_id)
            record["status"] = status
            if current_stage is not None:
                record["current_stage"] = normalize_stage_code(current_stage)
        elif record.get("status") in {"running", "waiting_review", "paused"}:
            if not record.get("active_run_id"):
                record["active_run_id"] = str(run_id)
            if not record.get("active_job_id"):
                record["active_job_id"] = str(job_id)
        record["updated_at"] = storage.now_iso()
        _bump(raw)
        return _orchestration_view(raw, pipeline_id)

    return state().mutate(mutate)


def abort_orchestration_reservation(
    pipeline_id: str,
    *,
    expected_epoch: int,
    reason: str = "",
) -> None:
    """agent_runtime 建单失败时回滚托管预占，不留死锁。"""
    def mutate(raw: dict[str, Any]) -> None:
        _ensure_backbone_state(raw)
        record = raw["orchestrations"].get(pipeline_id)
        if not isinstance(record, dict) or int(record.get("orchestration_epoch") or 0) != int(expected_epoch):
            return
        record["status"] = "failed"
        record["error"] = {"code": "ORCHESTRATION_START_FAILED", "message": str(reason or "启动失败")}
        record["updated_at"] = storage.now_iso()
        _bump(raw)

    state().mutate(mutate)


def update_orchestration_state(
    pipeline_id: str,
    *,
    expected_epoch: int | None = None,
    status: str | None = None,
    current_stage: str | None = None,
    active_agent_stage: str | None = None,
    waiting_gate_stage: str | None = None,
    last_event_version: int | None = None,
    model_calls_used: int | None = None,
    error: dict[str, Any] | None = None,
    bump_epoch: bool = False,
    clear_active: bool = False,
) -> dict[str, Any]:
    def mutate(raw: dict[str, Any]) -> dict[str, Any]:
        if pipeline_id not in raw.get("pipelines", {}):
            raise CleanroomException(404, "PIPELINE_NOT_FOUND", "剧集流水线不存在")
        _ensure_backbone_state(raw)
        record = raw["orchestrations"].get(pipeline_id)
        if not isinstance(record, dict):
            raise CleanroomException(404, "ORCHESTRATION_NOT_FOUND", "剧集无托管记录")
        if expected_epoch is not None and int(record.get("orchestration_epoch") or 0) != int(expected_epoch):
            raise CleanroomException(409, "ORCHESTRATION_EPOCH_STALE", "托管代际已过期")
        if status is not None:
            if status not in ORCHESTRATION_STATUSES:
                raise CleanroomException(400, "INVALID_REQUEST", f"非法托管状态：{status}")
            record["status"] = status
        if current_stage is not None:
            record["current_stage"] = normalize_stage_code(current_stage)
        if active_agent_stage is not None:
            record["active_agent_stage"] = active_agent_stage
        if waiting_gate_stage is not None:
            record["waiting_gate_stage"] = waiting_gate_stage
        if last_event_version is not None:
            record["last_event_version"] = int(last_event_version)
        if model_calls_used is not None:
            record["model_calls_used"] = int(model_calls_used)
        if error is not None:
            record["error"] = dict(error)
        if bump_epoch:
            record["orchestration_epoch"] = int(record.get("orchestration_epoch") or 0) + 1
        if clear_active:
            record["active_run_id"] = None
            record["active_job_id"] = None
            record["waiting_gate_stage"] = None
        record["updated_at"] = storage.now_iso()
        _bump(raw)
        return _orchestration_view(raw, pipeline_id)

    return state().mutate(mutate)


def pause_orchestration(pipeline_id: str, *, reason: str = "") -> dict[str, Any]:
    """暂停活跃托管、递增围栏代际并记录当前阶段版本快照，开放人工手改。"""
    def mutate(raw: dict[str, Any]) -> dict[str, Any]:
        pipeline = raw.get("pipelines", {}).get(pipeline_id)
        if pipeline is None:
            raise CleanroomException(404, "PIPELINE_NOT_FOUND", "剧集流水线不存在")
        _ensure_backbone_state(raw)
        record = raw["orchestrations"].get(pipeline_id)
        if not isinstance(record, dict) or record.get("status") not in {
            "queued",
            "running",
            "waiting_review",
        }:
            raise CleanroomException(
                409, "INVALID_STATE_TRANSITION", "当前没有可暂停的活跃剧集托管任务"
            )
        stages_map = _ensure_pipeline_backbone(raw, pipeline, persist=True)
        now = storage.now_iso()
        record["orchestration_epoch"] = int(record.get("orchestration_epoch") or 0) + 1
        record["status"] = "paused"
        record["paused_at"] = now
        record["paused_stage_versions"] = {
            code: int(stages_map[code].get("version") or 1) for code in BACKBONE_STAGE_CODES
        }
        if reason:
            record["pause_reason"] = str(reason)
        record["updated_at"] = now
        _touch(raw, pipeline)
        _bump(raw)
        return _orchestration_view(raw, pipeline_id)

    return state().mutate(mutate)


def resume_orchestration(
    pipeline_id: str,
    *,
    expected_version: int,
    target_stage: str | None = None,
) -> dict[str, Any]:
    """校验最新 expected_version 后恢复暂停的托管，并捕获用户手改快照供下游消费。"""
    expected_int = _require_positive_int(expected_version, field="expected_version")

    def mutate(raw: dict[str, Any]) -> dict[str, Any]:
        pipeline = raw.get("pipelines", {}).get(pipeline_id)
        if pipeline is None:
            raise CleanroomException(404, "PIPELINE_NOT_FOUND", "剧集流水线不存在")
        _ensure_backbone_state(raw)
        record = raw["orchestrations"].get(pipeline_id)
        if not isinstance(record, dict) or record.get("status") not in {"paused", "waiting_review"}:
            raise CleanroomException(
                409, "INVALID_STATE_TRANSITION", "当前剧集托管未处于 paused/waiting_review，无法续跑"
            )
        stages_map = _ensure_pipeline_backbone(raw, pipeline, persist=True)
        prev_status = str(record.get("status") or "")
        prev_gate = record.get("waiting_gate_stage")
        prev_current = str(record.get("current_stage") or "S1")
        stage_range = list(record.get("stage_range") or [])
        cas_stage = (
            normalize_stage_code(target_stage)
            if target_stage is not None
            else prev_current
        )
        current_stage_version = int(stages_map[cas_stage].get("version") or 1)
        if expected_int != current_stage_version:
            raise VersionConflictException(
                expected_int,
                current_stage_version,
                f"续跑 CAS 校验失败：阶段 {cas_stage} 当前版本为 {current_stage_version}",
            )
        versions_list = stages_map[cas_stage].get("versions") or []
        latest_source = (
            str(versions_list[-1].get("source") or "")
            if versions_list and isinstance(versions_list[-1], dict)
            else ""
        )
        base_ver = int((record.get("base_stage_versions") or {}).get(cas_stage) or 0)
        manually_edited_after_start = (
            latest_source in USER_CONFIRMED_EDIT_SOURCES
            and current_stage_version > base_ver
        )
        advance_past_cas = (
            prev_status == "waiting_review"
            and cas_stage == (prev_gate or prev_current)
        ) or (
            prev_status == "paused"
            and cas_stage == prev_current
            and manually_edited_after_start
        )
        completed_on_resume = False
        next_exec_stage = cas_stage
        if advance_past_cas and cas_stage in stage_range:
            idx = stage_range.index(cas_stage)
            if idx + 1 < len(stage_range):
                next_exec_stage = stage_range[idx + 1]
            else:
                completed_on_resume = True
        snapshots = {
            code: {
                "version": int(stages_map[code].get("version") or 1),
                "content": dict(stages_map[code].get("current_content") or {}),
                "stale": bool(stages_map[code].get("stale")),
            }
            for code in BACKBONE_STAGE_CODES
        }
        now = storage.now_iso()
        record["orchestration_epoch"] = int(record.get("orchestration_epoch") or 0) + 1
        record["waiting_gate_stage"] = None
        record["error"] = None
        record["stage_snapshots"] = snapshots
        record["resumed_from_version"] = current_stage_version
        record["updated_at"] = now
        if completed_on_resume:
            record["status"] = "completed"
            record["current_stage"] = cas_stage
            record["active_run_id"] = None
            record["active_job_id"] = None
        else:
            record["status"] = "running"
            record["current_stage"] = next_exec_stage
        _touch(raw, pipeline)
        _bump(raw)
        return _orchestration_view(raw, pipeline_id)

    return state().mutate(mutate)


def cancel_orchestration(pipeline_id: str, *, reason: str = "") -> dict[str, Any]:
    """取消活跃托管、递增围栏代际并释放单剧集互斥占用。"""
    def mutate(raw: dict[str, Any]) -> dict[str, Any]:
        pipeline = raw.get("pipelines", {}).get(pipeline_id)
        if pipeline is None:
            raise CleanroomException(404, "PIPELINE_NOT_FOUND", "剧集流水线不存在")
        _ensure_backbone_state(raw)
        record = raw["orchestrations"].get(pipeline_id)
        if not isinstance(record, dict) or record.get("status") not in ORCHESTRATION_ACTIVE_STATUSES:
            raise CleanroomException(
                409, "INVALID_STATE_TRANSITION", "当前没有可取消的活跃剧集托管任务"
            )
        now = storage.now_iso()
        record["orchestration_epoch"] = int(record.get("orchestration_epoch") or 0) + 1
        record["status"] = "cancelled"
        if reason:
            record["cancel_reason"] = str(reason)
        record["updated_at"] = now
        _touch(raw, pipeline)
        _bump(raw)
        return _orchestration_view(raw, pipeline_id)

    return state().mutate(mutate)


def list_active_orchestrations() -> list[dict[str, Any]]:
    """列出全部处于活跃状态的剧集托管记录（供冷启动恢复使用）。"""
    raw = state().read()
    _ensure_backbone_state(raw)
    result: list[dict[str, Any]] = []
    for pipeline_id, item in raw["orchestrations"].items():
        if isinstance(item, dict) and item.get("status") in ORCHESTRATION_ACTIVE_STATUSES:
            result.append(_orchestration_view(raw, pipeline_id))
    return result
