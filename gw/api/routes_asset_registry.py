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

"""Phase 12 素材注册表 API（真实落盘数据源）。

真实数据源：`gw.asset_registry.repository`（core.storage.JsonState 命名空间
`asset_registry`）+ 允许根目录内的真实本机文件 + ffmpeg/ffprobe 真实媒体处理。

安全口径：
- 认证先于参数校验，未认证一律 401；
- 本机文件访问仅限 `GW_ALLOWED_ROOTS`，未配置即 403 失败关闭，不回显原始绝对路径；
- 外部依赖（ffmpeg / 允许根目录 / 可读取媒体）缺失一律 503，禁止伪造数据。
"""

from __future__ import annotations

import atexit
import hashlib
import importlib.util
import json
import logging
import os
import re
import shutil
import sys
import threading
import time
import uuid
from collections import OrderedDict
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional

from fastapi import APIRouter, Body, Depends, File, Form, Header, Query, Request, Response, status, UploadFile
from fastapi.responses import FileResponse, JSONResponse, StreamingResponse

from gw.asset_registry import dedup_confirm, governance, media_probe, repository as repo, index_jobs
from gw.asset_registry.service import (
    ASSET_REGISTRY_NOT_INTEGRATED,
    DATA_STATUS_NOT_INTEGRATED,
    DATA_STATUS_OK,
    default_asset_registry_service,
)
from gw.core import jxl_tool, storage
from gw.media import lut_render
from gw.fonts import service as fonts_service
from gw.fonts import cache as font_cache
from gw.fonts import catalog as font_catalog
from gw.fonts import downloader as font_downloader
from gw.fonts import install as font_install
from gw.core.auth import require_authenticated, require_edit_access, require_governance_access
from gw.core.errors import CleanroomException
from gw.projects_hub.service import (
    default_projects_service,
    owner_key_for_context,
    require_project_write_context,
)
from gw.settings.models import StorageSettingsPatchRequest
from gw.settings.service import (
    default_storage_allowed_roots_service,
    default_storage_settings_service,
)

from gw.core.asset_visibility import asset_owner_key, asset_request_scope

router = APIRouter(prefix="/api/asset-registry", tags=["asset-registry"], dependencies=[Depends(asset_request_scope)])

MAX_IMPORT_BYTES = 64 * 1024 * 1024


def _read_auth(authorization: Optional[str], x_user_role: str):
    """统一读取权限检查。"""
    return require_authenticated(authorization, x_user_role)


def _edit_auth(authorization: Optional[str], x_user_role: str):
    """统一编辑权限检查。"""
    return require_edit_access(authorization, x_user_role)


def _governance_auth(authorization: Optional[str], x_user_role: str):
    """统一治理权限检查。"""
    return require_governance_access(authorization, x_user_role)


def _payload(payload: Optional[Dict[str, Any]]) -> Dict[str, Any]:
    return payload if isinstance(payload, dict) else {}


def _ids(payload: Dict[str, Any], key: str = "asset_ids") -> List[str]:
    value = payload.get(key) or []
    return [str(item) for item in value] if isinstance(value, list) else []


def _version(payload: Dict[str, Any], *, required: bool = False) -> Optional[int]:
    raw = payload.get("expected_version")
    if raw is None and not required:
        return None
    if type(raw) is not int or raw < 1:
        raise CleanroomException(400, "INVALID_REQUEST", "expected_version 必须为正整数")
    return raw


def _closure_now() -> str:
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")


def _asset_closure_projection(
    result: Dict[str, Any],
    *,
    asset_id: Optional[str] = None,
    operation: str,
    next_action: Optional[str] = None,
    closure_status: str,
    version_id: Optional[str] = None,
    failed_scopes: Optional[List[str]] = None,
) -> Dict[str, Any]:
    """把既有注册表结果补成 C9 收口投影，不改变原有字段。"""
    entry_id = str(result.get("recycle_entry_id") or result.get("entry_id") or "")
    subject: Dict[str, str] = {}
    if asset_id:
        subject["asset_id"] = str(asset_id)
    if version_id:
        subject["version_id"] = str(version_id)
    recovery = {
        "operation": operation,
        "recycle_entry_id": entry_id,
        "state": "completed" if closure_status == "closed" else closure_status,
        "preserved_subjects": [subject] if subject else [],
        "failed_scopes": list(failed_scopes or []),
        "idempotency_key": f"{operation}:{entry_id}" if entry_id else None,
        "occurred_at": _closure_now(),
    }
    return {
        **result,
        "closure_status": closure_status,
        "blocker": None,
        "recovery": recovery,
        "next_action": next_action,
    }


def _recycle_entry_projection(entry: Dict[str, Any]) -> Dict[str, Any]:
    """为回收站读模型补充稳定资产引用和恢复动作。"""
    if entry.get("closure_status") or entry.get("kind") != "asset":
        return entry
    payload = entry.get("payload") if isinstance(entry.get("payload"), dict) else {}
    asset_id = entry.get("asset_id") or payload.get("asset_id")
    return _asset_closure_projection(
        entry,
        asset_id=str(asset_id) if asset_id else None,
        version_id=payload.get("version_id"),
        operation="recycle",
        closure_status="recovery_required",
        next_action="restore_reference",
    )


def _recycle_asset_subject(entry_id: str) -> tuple[Optional[str], Optional[str]]:
    """在删除回收条目真正消费前读取其中的稳定资产/版本引用。"""
    entry = repo.state().read().get("recycle_bin", {}).get(entry_id) or {}
    payload = entry.get("payload") if isinstance(entry.get("payload"), dict) else {}
    asset_id = entry.get("asset_id") or payload.get("asset_id")
    return (str(asset_id) if asset_id else None, payload.get("version_id"))


async def _json_body(request: Request) -> Dict[str, Any]:
    """宽容读取 JSON 请求体；空体或非对象等价于空字典。"""
    try:
        payload = await request.json()
    except Exception:
        return {}
    return payload if isinstance(payload, dict) else {}


def _ascii_filename(name: str, fallback: str = "export") -> str:
    """HTTP 头只能承载 latin-1；中文名降级为 ASCII 回退名，原始名走 filename*。"""
    clean = "".join(ch for ch in (name or "") if ch not in '\\/:*?"<>|\r\n').strip()
    ascii_only = clean.encode("ascii", "ignore").decode("ascii").strip(" ._-")
    return ascii_only or fallback


def _content_disposition(name: str, fallback: str, suffix: str) -> str:
    """RFC 5987 编码附件名，避免中文名触发 latin-1 头编码错误。"""
    from urllib.parse import quote
    clean = "".join(ch for ch in (name or "") if ch not in '\\/:*?"<>|\r\n').strip() or fallback
    return "attachment; filename=\"%s%s\"; filename*=UTF-8''%s%s" % (
        _ascii_filename(clean, fallback), suffix, quote(clean, safe=""), suffix)


def _pdf_response(asset_ids: List[str], name: str) -> Response:
    """把素材清单导出为合法 PDF 字节流。"""
    content, exported = repo.export_pdf_bundle(asset_ids)
    return Response(
        content=content,
        media_type="application/pdf",
        headers={
            "Content-Disposition": _content_disposition(name, "export", ".pdf"),
            "X-PDF-Exported": str(exported),
            "X-PDF-Skipped": "0",
        },
    )


# ---------------------------------------------------------------------------
# 只读真值接口
# ---------------------------------------------------------------------------


def _asset_has_provenance(item: Dict[str, Any]) -> bool:
    """判定资产是否具备来源链登记（不触发磁盘 sidecar 读取，仅核对内存/主库快照）。"""
    prov = item.get("provenance")
    if isinstance(prov, dict) and prov:
        return True
    asset_id = str(item.get("asset_id") or item.get("id") or "").strip()
    if not asset_id:
        return False
    in_mem = default_asset_registry_service._assets.get(asset_id)
    if isinstance(in_mem, dict):
        mem_prov = in_mem.get("provenance")
        if isinstance(mem_prov, dict) and mem_prov:
            return True
    return False


def _annotate_has_provenance(item: Any) -> Any:
    """为响应中的素材条目附加只读 has_provenance 标记（QIN-796，前端按需请求 /provenance）。"""
    if not isinstance(item, dict):
        return item
    out = dict(item)
    out["has_provenance"] = _asset_has_provenance(out)
    return out


def _annotate_list_has_provenance(payload: Any) -> Any:
    if not isinstance(payload, dict):
        return payload
    out = dict(payload)
    for key in ("items", "assets"):
        if isinstance(out.get(key), list):
            out[key] = [_annotate_has_provenance(entry) for entry in out[key]]
    return out


@router.get("", summary="读取素材注册表总览", status_code=status.HTTP_200_OK)
def get_registry_root(
    authorization: Optional[str] = Header(None),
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


_STATUS_INDEX_JOB_TYPES = frozenset({"asset.index", "asset.index.sync"})
_STATUS_ACTIVE_JOB_STATES = frozenset({"queued", "running"})


def _project_status_index_job(
    job: Optional[Dict[str, Any]],
    *,
    fallback_roots: Optional[List[str]] = None,
) -> Optional[Dict[str, Any]]:
    """QIN-790：向前端 /status 投影统一字段的只读索引任务摘要。"""
    if not isinstance(job, dict):
        return None
    job_id = str(job.get("job_id") or job.get("id") or "")
    if not job_id:
        return None
    progress = job.get("progress") if isinstance(job.get("progress"), dict) else {}
    result = job.get("result") if isinstance(job.get("result"), dict) else {}
    scanned_raw = result.get("scanned")
    if scanned_raw is None:
        scanned_raw = progress.get("scanned")
    if scanned_raw is None:
        scanned_raw = job.get("scanned")
    if scanned_raw is None:
        scanned_raw = job.get("indexed_count", 0)
    scanned = int(scanned_raw or 0)
    roots_raw = job.get("roots")
    if not isinstance(roots_raw, list) or not roots_raw:
        req = job.get("request") if isinstance(job.get("request"), dict) else {}
        if not req and isinstance(job.get("_request"), dict):
            req = job.get("_request")
        roots_raw = req.get("roots") if isinstance(req.get("roots"), list) else None
    if not isinstance(roots_raw, list) or not roots_raw:
        roots_raw = fallback_roots if isinstance(fallback_roots, list) else result.get("roots")
    roots = [str(item).strip() for item in (roots_raw or []) if str(item or "").strip()]
    return {
        "id": job_id,
        "job_id": job_id,
        "job_type": str(job.get("job_type") or ""),
        "name": str(job.get("name") or ""),
        "status": str(job.get("status") or ""),
        "phase": str(job.get("phase") or progress.get("phase") or ""),
        "version": int(job.get("version") or 1),
        "scanned": scanned,
        "indexed_count": scanned,
        "progress": progress,
        "result": result or None,
        "error_code": job.get("error_code"),
        "created_at": job.get("created_at"),
        "updated_at": job.get("updated_at"),
        "finished_at": job.get("finished_at") or job.get("updated_at"),
        "roots": roots,
    }


@router.get("/status", summary="读取素材注册表状态", status_code=status.HTTP_200_OK)
def get_registry_status(
    authorization: Optional[str] = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    actor = _read_auth(authorization, x_user_role)
    raw = repo.readonly_registry_snapshot()
    from gw.core.asset_visibility import asset_visible
    hidden_filter = repo.mounted_asset_hidden_filter()
    visible_count = sum(
        asset_visible(asset) and not hidden_filter(asset)
        for asset in raw['assets'].values()
    )
    snapshot = repo.features_snapshot()
    index_svc = index_jobs.service()
    index_listing = index_svc.listing(actor)
    combined_jobs = sorted(
        index_listing + dedup_confirm.service().listing(actor),
        key=lambda item: str(item.get("created_at") or ""),
        reverse=True,
    )[:100]
    status_index_jobs = sorted(
        [
            item for item in index_listing
            if str(item.get("job_type") or "") in _STATUS_INDEX_JOB_TYPES
        ],
        key=lambda item: str(item.get("created_at") or ""),
        reverse=True,
    )
    raw_job_roots: Dict[str, List[str]] = {}
    if status_index_jobs:
        raw_jobs = (index_svc.store.read() or {}).get("jobs") or {}
        if isinstance(raw_jobs, dict):
            for item in status_index_jobs:
                jid = str(item.get("job_id") or item.get("id") or "")
                raw_job = raw_jobs.get(jid) if jid else None
                if not isinstance(raw_job, dict):
                    continue
                req = raw_job.get("_request") if isinstance(raw_job.get("_request"), dict) else {}
                roots_list = req.get("roots")
                if isinstance(roots_list, list):
                    cleaned = [str(r).strip() for r in roots_list if str(r or "").strip()]
                    if cleaned:
                        raw_job_roots[jid] = cleaned
    active_raw = next(
        (
            item for item in status_index_jobs
            if str(item.get("status") or "") in _STATUS_ACTIVE_JOB_STATES
        ),
        None,
    )
    active_job = _project_status_index_job(
        active_raw,
        fallback_roots=raw_job_roots.get(str(active_raw.get("job_id") or active_raw.get("id") or ""))
        if isinstance(active_raw, dict)
        else None,
    )
    last_raw = status_index_jobs[0] if status_index_jobs else None
    last_job = _project_status_index_job(
        last_raw,
        fallback_roots=raw_job_roots.get(str(last_raw.get("job_id") or last_raw.get("id") or ""))
        if isinstance(last_raw, dict)
        else None,
    )
    overview_roots = [
        {
            **item,
            "count": int(item.get("count") or 0),
            "asset_count": int(item.get("count") or 0),
        }
        for item in (index_jobs.root_facets() or [])
        if isinstance(item, dict)
    ]
    return {
        "ready": True,
        "backend": "json-state",
        "revision": raw["revision"],
        "assets_count": visible_count,
        "jobs": combined_jobs,
        "overview": {
            "assets": visible_count,
            "projects": len({e.get("project_id") for e in raw["project_entities"].values()}),
            "canvases": 0,
            "roots": overview_roots,
            "active_job": active_job,
            "last_job": last_job,
            "features": [
                {"id": key, "name": FEATURE_NAMES.get(key, key), "enabled": bool(value),
                 "data_status": DATA_STATUS_OK}
                for key, value in snapshot["features"].items()
            ],
            "index_automation": snapshot["index_automation"],
        },
        "features": [
            {"id": key, "name": FEATURE_NAMES.get(key, key), "enabled": bool(value)}
            for key, value in snapshot["features"].items()
        ],
        "data_status": DATA_STATUS_OK,
        "data_gaps": [],
    }


FEATURE_NAMES = {
    "thumbnail": "自动缩略图",
    "video_storyboard": "视频九宫格缩略图",
    "metadata": "元数据解析",
    "fulltext": "全文检索",
    "font": "字体识别",
    "model": "模型识别",
    "index_automation": "索引自动化",
}


@router.get("/assets", summary="分页读取素材登记", status_code=status.HTTP_200_OK)
def list_registry_assets(
    limit: Optional[str] = Query(None),
    offset: int = Query(0, ge=0),
    dynamic_limit: Optional[int] = Query(None, ge=1, le=1500),
    cursor: Optional[str] = Query(None),
    sort: Optional[str] = Query(None),
    view: Optional[str] = Query(None),
    query: Optional[str] = Query(None),
    search: Optional[str] = Query(None),
    project_id: Optional[str] = Query(None),
    kind: Optional[str] = Query(None),
    category: Optional[str] = Query(None),
    tag: Optional[str] = Query(None),
    include_tags: Optional[str] = Query(None),
    exclude_tags: Optional[str] = Query(None),
    root_id: Optional[str] = Query(None),
    folder_path: Optional[str] = Query(None),
    board_sources: Optional[str] = Query(None),
    collection_id: Optional[str] = Query(None),
    recent_days: Optional[int] = Query(None),
    archived: Optional[bool] = Query(None),
    scope: Optional[str] = Query(None),
    text: Optional[str] = Query(None),
    filters: Optional[str] = Query(None),
    include: Optional[str] = Query(None),
    entity_type: Optional[str] = Query(None),
    entity_id: Optional[str] = Query(None),
    shot_size: Optional[str] = Query(None),
    camera_movement: Optional[str] = Query(None),
    focal_length: Optional[str] = Query(None),
    lighting_phase: Optional[str] = Query(None),
    aspect_ratio: Optional[str] = Query(None),
    include_removed: bool = Query(False),
    authorization: Optional[str] = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    context = _read_auth(authorization, x_user_role)
    structured = any(value is not None for value in (scope, text, filters, include))
    if structured and any(
        value is not None
        for value in (
            entity_type,
            entity_id,
            shot_size,
            camera_movement,
            focal_length,
            lighting_phase,
            aspect_ratio,
        )
    ):
        raise CleanroomException(400, "UNSUPPORTED_FILTER_VALUE", "结构化查询不能混用旧版过滤参数")
    if limit is None:
        effective_limit = 50 if structured else 100
    else:
        try:
            effective_limit = int(limit)
        except (TypeError, ValueError):
            raise CleanroomException(400, "INVALID_LIMIT", "limit 必须是整数") from None
    if type(effective_limit) is not int or effective_limit < 1 or effective_limit > (200 if structured else 1500):
        raise CleanroomException(400, "INVALID_LIMIT", "limit 超出当前查询允许范围")
    structured_text = text
    legacy_text = query or search
    if structured and legacy_text:
        if structured_text and structured_text != legacy_text:
            raise CleanroomException(400, "UNSUPPORTED_FILTER_VALUE", "结构化查询不能混用 query/search")
        structured_text = legacy_text
    if project_id:
        if "?" in project_id:
            project_id = project_id.split("?")[0]
        if project_id != "__all__":
            owner_key = None
            role = str(getattr(context, "role", "") or "")
            try:
                owner_key = owner_key_for_context(context)
            except CleanroomException:
                owner_key = None
            from gw.projects_hub import service as projects_service_module
            if not projects_service_module.default_projects_service.can_read_project(project_id, owner_key=owner_key, role=role):
                raise CleanroomException(404, "PROJECT_NOT_FOUND", "项目不存在")
    return _annotate_list_has_provenance(
        repo.list_assets(effective_limit, offset, query or search, kind, archived, cursor=cursor, sort=sort,
                         view=view, category=category, tag=tag, project_id=project_id,
                         include_tags=include_tags, exclude_tags=exclude_tags, root_id=root_id,
                         collection_id=collection_id, recent_days=recent_days,
                         structured=structured, scope=scope, text=structured_text,
                         filters=filters, include=include,
                         entity_type=entity_type, entity_id=entity_id,
                         shot_size=shot_size, camera_movement=camera_movement,
                         focal_length=focal_length, lighting_phase=lighting_phase,
                         aspect_ratio=aspect_ratio,
                         include_removed=include_removed, dynamic_limit=dynamic_limit,
                         folder_path=folder_path, board_sources=board_sources)
    )


#: 镜头级检索单次返回上限，防止一次下钻把整库镜头全部返回。
MAX_SHOT_SEARCH_LIMIT = 50
DEFAULT_SHOT_SEARCH_LIMIT = 20


def _round_ms(value: Optional[float]) -> Optional[float]:
    """毫秒观测值统一保留 3 位小数；阶段未执行时如实返回 None。"""
    return round(value, 3) if value is not None else None


def _shot_search_limit(raw: Optional[str]) -> int:
    """按字符串解析镜头检索 limit，缺省 20，越界或非整数返回 400。"""
    if raw is None:
        return DEFAULT_SHOT_SEARCH_LIMIT
    try:
        value = int(raw)
    except (TypeError, ValueError):
        raise CleanroomException(400, "INVALID_LIMIT", "limit 必须是整数") from None
    if type(value) is not int or value < 1 or value > MAX_SHOT_SEARCH_LIMIT:
        raise CleanroomException(
            400,
            "INVALID_LIMIT",
            "limit 超出当前查询允许范围（1 到 %d）" % MAX_SHOT_SEARCH_LIMIT,
        )
    return value


def _keyword_recalled_assets(
    query: str, limit: int, *, raw: Optional[Dict[str, Any]] = None
) -> List[str]:
    """补齐「镜头文本命中、但资产检索文档未命中」的候选资产（MVP1-AC4）。

    检索文档只收录资产级标签与路径，镜头标签与摘要由 ``list_assets`` 既有的
    关键词匹配覆盖；这里只取候选 id，词面加权仍由镜头下钻完成，因此不改变
    既有资产检索的召回口径与排序。QIN-565 改为复用同一份只读注册表快照与
    预收敛词面字段，避免逐请求反序列化整表 + 逐条详情装饰 + 挂载探测。
    """
    snapshot = raw if raw is not None else repo.readonly_registry_snapshot()
    try:
        return repo.keyword_recalled_asset_ids(snapshot, query, limit)
    except CleanroomException:
        return []


def _exact_lexical_assets(
    query: str,
    candidate_ids: List[str],
    *,
    raw: Dict[str, Any],
) -> List[str]:
    """筛选与查询严格匹配资产名、主名（stem）或稳定 ID 的精确词面候选。

    仅当查询整体与资产名/主名/ID 严格相等（忽略大小写）时才视为精确词面命中，
    避免泛子串召回（``extra_asset_ids``）将普通词撞车的无关资产/兄弟镜头误提权。
    """
    needle = query.strip().casefold()
    if not needle or not candidate_ids:
        return []
    assets = raw.get("assets", {}) if isinstance(raw, dict) else {}
    if not isinstance(assets, dict):
        return []
    exact: List[str] = []
    for asset_id in candidate_ids:
        record = assets.get(asset_id)
        if not isinstance(record, dict):
            continue
        aid = str(record.get("asset_id") or asset_id).strip().casefold()
        name = str(record.get("name") or "").strip().casefold()
        stem = Path(name).stem.casefold() if name else ""
        if needle in (aid, name, stem):
            exact.append(asset_id)
    return exact


def _decode_shot_vector_frame(source: Path, sample_sec: float) -> bytes:
    """按需加载媒体解码器，避免状态检查触发模型或解码初始化。"""
    from gw.media.keyframe_extractor import decode_keyframe_to_memory

    return decode_keyframe_to_memory(source, sample_sec)


def _shot_vector_model_status() -> Dict[str, Any]:
    """检测依赖、权重缓存与真实 CPU 探针状态（不加载模型权重到内存）。"""
    return repo.shot_vector_model_status()


def _asr_status() -> Dict[str, Any]:
    from gw.asset_registry import asr_transcription

    selected = asr_transcription.settings()
    return {**selected, **asr_transcription.model_status(selected["engine"], selected["model"])}


@router.get("/asr/status", summary="读取本机 ASR 可选依赖状态")
def get_asr_status(
    authorization: Optional[str] = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    _read_auth(authorization, x_user_role)
    return _asr_status()


@router.post("/asr/settings", summary="保存本机 ASR 设置")
def update_asr_settings(
    payload: Optional[Dict[str, Any]] = Body(None),
    authorization: Optional[str] = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    _edit_auth(authorization, x_user_role)
    from gw.asset_registry import asr_transcription

    body = _payload(payload)
    current = asr_transcription.settings()
    enabled = body.get("enabled", current["enabled"])
    engine = body.get("engine", current["engine"])
    model = body.get("model", current["model"])
    if not isinstance(enabled, bool) or not isinstance(engine, str) or not isinstance(model, str):
        raise CleanroomException(400, "INVALID_REQUEST", "ASR 设置字段类型无效")
    try:
        asr_transcription.update_settings(enabled=enabled, engine=engine, model=model)
    except ValueError as exc:
        raise CleanroomException(400, "INVALID_REQUEST", str(exc)) from None
    return _asr_status()


@router.post(
    "/asr/jobs",
    summary="异步转写单视频或资源根内的可见视频",
    status_code=status.HTTP_202_ACCEPTED,
)
def submit_asr_job(
    payload: Optional[Dict[str, Any]] = Body(None),
    authorization: Optional[str] = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
    idempotency_key: Optional[str] = Header(None, alias="Idempotency-Key"),
):
    actor = _edit_auth(authorization, x_user_role)
    body = _payload(payload)
    root_id = body.get("root_id")
    asset_id = body.get("asset_id")
    if (isinstance(root_id, str) and root_id.strip()) == (isinstance(asset_id, str) and asset_id.strip()):
        raise CleanroomException(400, "INVALID_REQUEST", "root_id 与 asset_id 必须且只能提供一个")
    from gw.asset_registry import asr_transcription

    configuration = asr_transcription.settings()
    model_status = asr_transcription.model_status(configuration["engine"], configuration["model"])
    if not configuration["enabled"]:
        raise CleanroomException(409, "ASR_TRACK_DISABLED", "请先在设置中启用语音台词转写")
    if not model_status["ready"]:
        raise CleanroomException(409, "ASR_MODEL_UNAVAILABLE", model_status["message"])
    asset_ids = None
    if asset_id:
        asset_id = str(asset_id).strip()
        snapshot = repo.readonly_registry_snapshot()
        visible = repo.visible_asset_from_snapshot(
            snapshot, asset_id, hidden_filter=repo.mounted_asset_hidden_filter()
        )
        if visible is None:
            raise CleanroomException(404, "ASSET_NOT_FOUND", "素材不存在或当前不可见")
        if repo._asset_category(visible) != "video":
            raise CleanroomException(400, "ASR_VIDEO_REQUIRED", "仅支持转写视频素材")
        root_id = str(visible.get("storage_root_id") or visible.get("root_id") or "")
        if not root_id:
            raise CleanroomException(409, "ASR_SOURCE_UNAVAILABLE", "视频没有可用的本地资源根")
        asset_ids = [asset_id]
    elif not isinstance(root_id, str) or not root_id.strip():
        raise CleanroomException(400, "INVALID_REQUEST", "root_id 不能为空")
    key = idempotency_key or f"asr:{root_id}:{asset_id or 'root'}:{uuid.uuid4().hex}"
    request = {"roots": [str(root_id)], "engine": configuration["engine"], "model": configuration["model"]}
    if asset_ids:
        request["asset_ids"] = asset_ids
    accepted = index_jobs.service().submit("asr_transcription", request, actor, key)
    return JSONResponse(accepted, status_code=status.HTTP_202_ACCEPTED)


_SHOT_VECTOR_EMBEDDER_LOCK = threading.RLock()
_SHOT_VECTOR_EMBEDDER_KEY = None
_SHOT_VECTOR_EMBEDDER = None

#: QIN-616b 查询嵌入精确键缓存：键 = (数据根, 模型 id, 模型版本, 查询原文)。
#: 只做精确键，命中值与现算值逐位一致（encode_text 输出为 list，入库前
#: 固化为 tuple，缓存对象不可被下游原地改写），不改变任何排序结果，只改变
#: 「谁付推理成本」。
#: ``model_version`` 变更即整表失效；容量上限 LRU 逐出最旧键。
_QUERY_EMBED_CACHE: OrderedDict[tuple[str, str, str, str], tuple[float, ...]] = (
    OrderedDict()
)
_QUERY_EMBED_CACHE_LOCK = threading.RLock()
_QUERY_EMBED_CACHE_MAX_ENTRIES = 512
_QUERY_EMBED_CACHE_STATS: Dict[str, Any] = {
    "hits": 0,
    "misses": 0,
    "model_version": None,
}


def _query_embed_cache_snapshot() -> Dict[str, Any]:
    """查询嵌入缓存状态快照（/shot-vectors/status 暴露）。

    bench/QA 逐轮取两次快照差值即得该轮命中数（bench 为串行请求，差值口径
    无并发歧义）。
    """
    with _QUERY_EMBED_CACHE_LOCK:
        return {
            "size": len(_QUERY_EMBED_CACHE),
            "max_entries": _QUERY_EMBED_CACHE_MAX_ENTRIES,
            "hits": _QUERY_EMBED_CACHE_STATS["hits"],
            "misses": _QUERY_EMBED_CACHE_STATS["misses"],
            "model_version": _QUERY_EMBED_CACHE_STATS["model_version"],
        }


def _embedding_runtime_snapshot() -> Dict[str, Any]:
    """嵌入运行时线程/CUDA 配置快照（QIN-616b 阶段0 env 指纹补项）。

    只读已加载的 torch（sys.modules），不主动触发导入与模型加载；未加载时
    字段如实为 null。真机 bench 顺序为先跑检索再抓 /shot-vectors/status，
    此时 torch 已随编码器单例加载，读数完整。
    """
    torch_module = sys.modules.get("torch")
    snapshot: Dict[str, Any] = {
        "torch_loaded": torch_module is not None,
        "torch_version": None,
        "torch_num_threads": None,
        "torch_num_interop_threads": None,
        "cuda_available": None,
        "cuda_device_count": None,
        "cuda_device_name": None,
    }
    if torch_module is None:
        return snapshot
    try:
        snapshot["torch_version"] = str(getattr(torch_module, "__version__", ""))
        snapshot["torch_num_threads"] = int(torch_module.get_num_threads())
        snapshot["torch_num_interop_threads"] = int(
            torch_module.get_num_interop_threads()
        )
    except Exception:
        pass
    try:
        cuda = torch_module.cuda
        snapshot["cuda_available"] = bool(cuda.is_available())
        if snapshot["cuda_available"]:
            snapshot["cuda_device_count"] = int(cuda.device_count())
            snapshot["cuda_device_name"] = str(cuda.get_device_name(0))
    except Exception:
        pass
    return snapshot


# QIN-616c：向量轨降级原因枚举（稳定字符串，只增不改；与 GET /search/shots
# 判定链一一对应，契约测试见 tests/contracts/assets/test_qin_616c_shot_search_vector_reason.py）。
SHOT_VECTOR_REASON_FEATURE_DISABLED = "feature_disabled"  # 开关未启用
SHOT_VECTOR_REASON_MODEL_NOT_READY = "model_not_ready"  # 依赖/权重未就绪
SHOT_VECTOR_REASON_ENGINE_DISABLED = "engine_vector_disabled"  # 引擎向量轨未启用
SHOT_VECTOR_REASON_INDEX_METADATA_MISSING = "index_metadata_missing"  # 索引元数据未写入
SHOT_VECTOR_REASON_INDEX_MODEL_ID_MISSING = "index_model_id_missing"  # 索引缺模型 id
SHOT_VECTOR_REASON_INDEX_DIMENSION_MISMATCH = "index_dimension_mismatch"  # 维数不一致
SHOT_VECTOR_REASON_INDEX_MODEL_MISMATCH = "index_model_mismatch"  # 索引模型非默认模型
SHOT_VECTOR_REASON_QUERY_VECTOR_UNAVAILABLE = "query_vector_unavailable"  # 查询向量未计算
SHOT_VECTOR_REASON_QUERY_VECTOR_ENCODE_ERROR = "query_vector_encode_error"  # 查询向量计算异常
SHOT_VECTOR_REASON_ENGINE_SEARCH_DEGRADED = "engine_vector_search_degraded"  # 引擎侧查询降级


def _shot_vector_readiness(
    *,
    feature_enabled: bool,
    model_status: Dict[str, Any],
    engine: Any,
    index_metadata: Any,
) -> tuple[bool, Optional[str]]:
    """按判定链顺序评估向量轨就绪性，返回 (ready, reason)。

    reason 为 QIN-616c 枚举字符串，就绪时为 None。判定顺序与历史布尔链一致
    （开关 → 模型 → 引擎 → 索引元数据 → 模型 id → 维数），不改变降级语义。
    """
    if not feature_enabled:
        return False, SHOT_VECTOR_REASON_FEATURE_DISABLED
    if not model_status.get("ready"):
        return False, SHOT_VECTOR_REASON_MODEL_NOT_READY
    if not engine.vector_enabled:
        return False, SHOT_VECTOR_REASON_ENGINE_DISABLED
    if index_metadata is None:
        return False, SHOT_VECTOR_REASON_INDEX_METADATA_MISSING
    if not index_metadata.model_id:
        return False, SHOT_VECTOR_REASON_INDEX_MODEL_ID_MISSING
    if index_metadata.dimensions != engine.dimensions:
        return False, SHOT_VECTOR_REASON_INDEX_DIMENSION_MISMATCH
    return True, None


def _encode_shot_query(query: str, *, expected_model_version: Optional[str]):
    """按运行时数据根复用本地编码器，避免每次检索重复加载整模型。

    QIN-616b：模型单例之上加查询嵌入精确键缓存（键含数据根/模型 id/模型
    版本/查询原文），命中路径不再进入推理；``model_version`` 变更即整表
    失效，hit/miss 计数经 /shot-vectors/status 暴露。编码与版本校验语义
    与无缓存时逐位一致（含 ``expected_model_version`` 不符返回 None）。
    """
    global _SHOT_VECTOR_EMBEDDER_KEY, _SHOT_VECTOR_EMBEDDER
    from gw.asset_registry.embedder import DEFAULT_MODEL_ID, LocalMultimodalEmbedder

    key = (str(storage.data_root()), DEFAULT_MODEL_ID)
    with _SHOT_VECTOR_EMBEDDER_LOCK:
        if _SHOT_VECTOR_EMBEDDER_KEY != key or _SHOT_VECTOR_EMBEDDER is None:
            _SHOT_VECTOR_EMBEDDER_KEY = key
            _SHOT_VECTOR_EMBEDDER = LocalMultimodalEmbedder(
                DEFAULT_MODEL_ID, data_root=storage.data_root()
            )
        actual_version = _SHOT_VECTOR_EMBEDDER.model_version
        cache_key = (key[0], key[1], actual_version, query)
        embedding = None
        cleared_cache = False
        previous_version: Optional[str] = None
        with _QUERY_EMBED_CACHE_LOCK:
            previous_version = _QUERY_EMBED_CACHE_STATS["model_version"]
            if previous_version is not None and previous_version != actual_version:
                _QUERY_EMBED_CACHE.clear()
                cleared_cache = True
            cached = _QUERY_EMBED_CACHE.get(cache_key)
            if cached is not None:
                _QUERY_EMBED_CACHE_STATS["model_version"] = actual_version
                _QUERY_EMBED_CACHE.move_to_end(cache_key)
                _QUERY_EMBED_CACHE_STATS["hits"] += 1
                embedding = cached
            else:
                _QUERY_EMBED_CACHE_STATS["misses"] += 1
                # QIN-616g：首推理（或版本切换）完成前不把占位版本（如 "main"）
                # 提前写入统计快照，改为暴露 "resolving"，避免并发 /status 误报。
                if previous_version is None or cleared_cache:
                    _QUERY_EMBED_CACHE_STATS["model_version"] = "resolving"
        if embedding is None:
            # encode_text 现返回 list[float]；入库前固化为 tuple，缓存值
            # 不可被下游原地改写，命中值与现算值逐位一致。
            try:
                embedding = tuple(_SHOT_VECTOR_EMBEDDER.encode_text(query))
            except BaseException:
                with _QUERY_EMBED_CACHE_LOCK:
                    if _QUERY_EMBED_CACHE_STATS["model_version"] == "resolving":
                        _QUERY_EMBED_CACHE_STATS["model_version"] = (
                            None if cleared_cache else previous_version
                        )
                raise
            # 懒加载下 model_version 在推理期间才解析为真实 commit（占位 →
            # 实值）：缓存键、版本统计与期望比较必须取推理后的编码器版本；
            # 取推理前快照会让进程重启后首个请求误判版本不符 →
            # query_vector_unavailable 降级丢命中（QIN-616b QA 复测回归）。
            resolved_version = _SHOT_VECTOR_EMBEDDER.model_version
            with _QUERY_EMBED_CACHE_LOCK:
                if (
                    previous_version is not None
                    and previous_version != resolved_version
                    and not cleared_cache
                ):
                    _QUERY_EMBED_CACHE.clear()
                _QUERY_EMBED_CACHE_STATS["model_version"] = resolved_version
                if resolved_version != actual_version:
                    cache_key = (key[0], key[1], resolved_version, query)
                _QUERY_EMBED_CACHE[cache_key] = embedding
                _QUERY_EMBED_CACHE.move_to_end(cache_key)
                while len(_QUERY_EMBED_CACHE) > _QUERY_EMBED_CACHE_MAX_ENTRIES:
                    _QUERY_EMBED_CACHE.popitem(last=False)
            actual_version = resolved_version
        if (
            not expected_model_version
            or actual_version != expected_model_version
        ):
            return None
        return embedding


_MODEL_DOWNLOAD_LOCK = threading.RLock()
_MODEL_DOWNLOAD_THREADS: Dict[str, threading.Thread] = {}
_MODEL_DOWNLOAD_CANCEL_EVENTS: Dict[str, threading.Event] = {}
_MODEL_DOWNLOAD_RECOVERED: set[str] = set()
_MODEL_DOWNLOAD_SHUTDOWN_ROOTS: set[str] = set()
_MODEL_DOWNLOAD_TERMINAL = {"completed", "failed", "cancelled", "interrupted"}
_MODEL_DOWNLOAD_ERROR_MESSAGES = {
    "INVALID_MIRROR": "模型下载镜像参数无效",
    "MIRROR_UNREACHABLE": "无法连接模型下载源",
    "HTTP_STATUS": "模型下载源返回异常响应",
    "CHECKSUM_MISMATCH": "模型文件大小或内容校验失败",
    "DISK_ERROR": "模型权重写入本地失败",
    "REDIRECT_BLOCKED": "模型下载跳转目标不受信任",
    "DOWNLOAD_FAILED": "模型权重下载失败",
    "CANCELLED": "模型下载任务已取消",
    "INTERRUPTED": "模型下载任务因进程退出中断",
    "PROBE_FAILED": "模型权重已落盘但就绪探针校验失败",
}


def _model_download_job_path(data_root: Path) -> Path:
    return data_root / "models" / "embeddings" / ".onnx-download" / "job.json"


def _read_download_job_raw(data_root: Path) -> Optional[Dict[str, Any]]:
    path = _model_download_job_path(data_root)
    if not path.is_file():
        return None
    try:
        payload = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    return payload if isinstance(payload, dict) else None


def _write_download_job(data_root: Path, job: Dict[str, Any]) -> None:
    path = _model_download_job_path(data_root)
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        tmp_path = path.with_name(f"{path.name}.tmp")
        with tmp_path.open("w", encoding="utf-8") as handle:
            json.dump(job, handle, ensure_ascii=False, indent=2)
            handle.flush()
            try:
                os.fsync(handle.fileno())
            except OSError:
                pass
        os.replace(tmp_path, path)
    except OSError:
        logging.getLogger(__name__).warning("模型下载任务状态落盘失败")


def _file_sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def _model_dir_is_valid(model_dir: Path) -> bool:
    from gw.asset_registry import embedder as embedder_mod

    try:
        if embedder_mod._resolve_onnx_model_files(model_dir) is None:
            return False
        manifest_path = model_dir / "manifest.json"
        if not manifest_path.is_file():
            return False
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    except (OSError, ValueError, TypeError):
        return False
    if not isinstance(manifest, dict):
        return False
    files_meta = manifest.get("files")
    if not isinstance(files_meta, dict):
        return False
    for _remote, local_name in embedder_mod.ONNX_DOWNLOAD_FILES:
        meta = files_meta.get(local_name)
        if not isinstance(meta, dict):
            return False
        path = model_dir / local_name
        if not path.is_file():
            return False
        try:
            if path.stat().st_size != int(meta.get("size_bytes") or -1):
                return False
            if _file_sha256(path) != str(meta.get("sha256") or ""):
                return False
        except (OSError, ValueError):
            return False
    return True


def _cleanup_residual_download_dirs(data_root: Path) -> None:
    """清理 `.onnx-dl-*` 残留：有效目标优先；目标缺失/无效时恢复有效备份；
    备份与目标均不可校验时保留备份目录用于可诊断人工恢复，绝不静默删除。"""
    from gw.asset_registry import embedder as embedder_mod

    cache_root = Path(data_root) / "models" / "embeddings"
    target = cache_root / embedder_mod.ONNX_MODEL_DIR_NAME
    try:
        if not cache_root.is_dir():
            return
        children = [
            child
            for child in list(cache_root.iterdir())
            if child.is_dir() and child.name.startswith(".onnx-dl-")
        ]
    except OSError:
        logging.getLogger(__name__).warning("模型下载残留目录扫描失败")
        return
    for child in children:
        previous = child / "previous"
        try:
            if previous.is_dir():
                target_valid = target.is_dir() and _model_dir_is_valid(target)
                if target_valid:
                    shutil.rmtree(child, ignore_errors=True)
                    continue
                if _model_dir_is_valid(previous):
                    if target.exists():
                        shutil.rmtree(target, ignore_errors=True)
                    previous.rename(target)
                    shutil.rmtree(child, ignore_errors=True)
                    continue
                logging.getLogger(__name__).warning(
                    "模型下载残留备份无法校验，保留目录待人工恢复"
                )
                continue
            shutil.rmtree(child, ignore_errors=True)
        except OSError:
            logging.getLogger(__name__).warning("模型下载残留备份恢复失败")


def _recover_model_download_state(data_root: Path) -> None:
    """启动/首次访问残留恢复：清理临时目录、回滚备份、修正无存活线程的中间态。"""
    root_key = str(Path(data_root).resolve())
    if root_key in _MODEL_DOWNLOAD_RECOVERED:
        return
    with _MODEL_DOWNLOAD_LOCK:
        if root_key in _MODEL_DOWNLOAD_RECOVERED:
            return
        _cleanup_residual_download_dirs(Path(data_root))
        job = _read_download_job_raw(data_root)
        if isinstance(job, dict) and job.get("status") in {"queued", "running"}:
            thread = _MODEL_DOWNLOAD_THREADS.get(root_key)
            if thread is None:
                job["status"] = "interrupted"
                job["error_code"] = "INTERRUPTED"
                job["error_message"] = _MODEL_DOWNLOAD_ERROR_MESSAGES["INTERRUPTED"]
                job["error"] = job["error_message"]
                job["finished_at"] = storage.now_iso()
                _write_download_job(data_root, job)
        _MODEL_DOWNLOAD_RECOVERED.add(root_key)


def _public_download_job(job: Optional[Dict[str, Any]]) -> Optional[Dict[str, Any]]:
    if not isinstance(job, dict):
        return None
    return dict(job)


def _stable_download_job_id() -> str:
    from gw.asset_registry import embedder as embedder_mod

    raw = "|".join(
        (
            embedder_mod.DEFAULT_MODEL_ID,
            embedder_mod.ONNX_DEFAULT_REVISION,
            embedder_mod.ONNX_MODEL_DIR_NAME,
        )
    )
    digest = hashlib.sha256(raw.encode("utf-8")).hexdigest()[:12]
    return f"model-dl-{digest}"


def _start_onnx_model_download(
    *, data_root: Path, mirror: str = "auto"
) -> Dict[str, Any]:
    from gw.asset_registry import embedder as embedder_mod

    clean_mirror = str(mirror or "auto").strip()
    try:
        embedder_mod._resolve_onnx_download_bases(clean_mirror)
    except ValueError as exc:
        raise CleanroomException(400, "INVALID_REQUEST", str(exc)) from None

    _recover_model_download_state(data_root)
    root_key = str(data_root.resolve())
    job_id = _stable_download_job_id()
    worker_holder: Dict[str, Any] = {}
    with _MODEL_DOWNLOAD_LOCK:
        existing = _read_download_job_raw(data_root)
        live_thread = _MODEL_DOWNLOAD_THREADS.get(root_key)
        if isinstance(existing, dict):
            status_value = existing.get("status")
            if status_value in {"queued", "running"} and live_thread is not None:
                return _public_download_job(existing) or existing
            if status_value == "completed" and _model_dir_is_valid(
                embedder_mod.onnx_model_dir(data_root)
            ):
                return _public_download_job(existing) or existing
        attempt = int((existing or {}).get("attempt") or 0) + 1
        state: Dict[str, Any] = {
            "job_id": job_id,
            "attempt": attempt,
            "status": "running",
            "model_id": embedder_mod.DEFAULT_MODEL_ID,
            "source_repo": embedder_mod.ONNX_DEFAULT_REPO_ID,
            "precision": embedder_mod.ONNX_MODEL_PRECISION,
            "mirror": clean_mirror,
            "file": "",
            "file_index": 0,
            "file_count": len(embedder_mod.ONNX_DOWNLOAD_FILES),
            "downloaded_bytes": 0,
            "total_bytes": None,
            "version": None,
            "error_code": None,
            "error_message": None,
            "error": None,
            "started_at": storage.now_iso(),
            "finished_at": None,
        }
        _write_download_job(data_root, state)
        cancel_event = threading.Event()
        thread = threading.Thread(
            target=lambda: worker_holder["fn"](),
            name=f"gw-onnx-model-download-{job_id}-{attempt}",
            daemon=True,
        )
        # 线程对象/占位必须在释放锁前登记，并发 POST 入锁即看到存活任务。
        _MODEL_DOWNLOAD_CANCEL_EVENTS[root_key] = cancel_event
        _MODEL_DOWNLOAD_THREADS[root_key] = thread
        snapshot = dict(state)

    def _still_current(current: Optional[Dict[str, Any]]) -> bool:
        return (
            isinstance(current, dict)
            and current.get("job_id") == job_id
            and int(current.get("attempt") or 0) == attempt
        )

    progress_state = {"last_write": 0.0, "last_file": 0}

    def _on_progress(progress: Dict[str, Any]) -> None:
        with _MODEL_DOWNLOAD_LOCK:
            current = _read_download_job_raw(data_root)
            if not _still_current(current) or current is None:
                return
            if current.get("status") in _MODEL_DOWNLOAD_TERMINAL:
                return
            current["file"] = str(progress.get("file") or "")
            current["file_index"] = int(progress.get("file_index") or 0)
            current["file_count"] = int(progress.get("file_count") or 4)
            current["downloaded_bytes"] = int(
                progress.get("downloaded_bytes") or 0
            )
            current["total_bytes"] = progress.get("total_bytes")
            current["mirror"] = str(progress.get("mirror") or clean_mirror)
            now = time.monotonic()
            if (
                now - progress_state["last_write"] >= 0.5
                or current["file_index"] != progress_state["last_file"]
            ):
                _write_download_job(data_root, current)
                progress_state["last_write"] = now
                progress_state["last_file"] = current["file_index"]

    def _finalize(status_value: str, **fields: Any) -> None:
        with _MODEL_DOWNLOAD_LOCK:
            current = _read_download_job_raw(data_root)
            if not _still_current(current) or current is None:
                return
            if current.get("status") in _MODEL_DOWNLOAD_TERMINAL:
                if current.get("status") == status_value:
                    current.update(fields)
                    current["finished_at"] = storage.now_iso()
                    _write_download_job(data_root, current)
                return
            current.update(fields)
            current["status"] = status_value
            current["finished_at"] = storage.now_iso()
            _write_download_job(data_root, current)

    def _worker() -> None:
        global _SHOT_VECTOR_EMBEDDER, _SHOT_VECTOR_EMBEDDER_KEY
        def cancel_check() -> None:
            if cancel_event.is_set():
                raise embedder_mod.ModelDownloadCancelled()

        try:
            res = embedder_mod.download_onnx_model_weights(
                data_root=data_root,
                mirror=clean_mirror,
                progress_callback=_on_progress,
                cancel_check=cancel_check,
            )
        except embedder_mod.ModelDownloadCancelled:
            if root_key in _MODEL_DOWNLOAD_SHUTDOWN_ROOTS:
                message = _MODEL_DOWNLOAD_ERROR_MESSAGES["INTERRUPTED"]
                _finalize(
                    "interrupted",
                    error_code="INTERRUPTED",
                    error_message=message,
                    error=message,
                )
            else:
                _finalize(
                    "cancelled",
                    error_code="CANCELLED",
                    error_message=_MODEL_DOWNLOAD_ERROR_MESSAGES["CANCELLED"],
                    error=_MODEL_DOWNLOAD_ERROR_MESSAGES["CANCELLED"],
                )
        except embedder_mod.ModelDownloadError as exc:
            message = exc.public_message
            _finalize(
                "failed",
                error_code=exc.error_code,
                error_message=message,
                error=message,
            )
        except Exception:
            message = _MODEL_DOWNLOAD_ERROR_MESSAGES["DOWNLOAD_FAILED"]
            _finalize(
                "failed",
                error_code="DOWNLOAD_FAILED",
                error_message=message,
                error=message,
            )
        else:
            embedder_mod.reset_onnx_probe_cache(data_root)
            probe = embedder_mod.probe_onnx_runtime(data_root, use_cache=False)
            if not probe.get("ok"):
                message = _MODEL_DOWNLOAD_ERROR_MESSAGES["PROBE_FAILED"]
                _finalize(
                    "failed",
                    error_code="PROBE_FAILED",
                    error_message=message,
                    error=message,
                    downloaded_bytes=int(res.get("downloaded_bytes") or 0),
                    total_bytes=res.get("total_bytes"),
                    version=res.get("version"),
                )
            else:
                with _SHOT_VECTOR_EMBEDDER_LOCK:
                    if _SHOT_VECTOR_EMBEDDER is not None:
                        closer = getattr(_SHOT_VECTOR_EMBEDDER, "close", None)
                        if callable(closer):
                            closer()
                    _SHOT_VECTOR_EMBEDDER = None
                    _SHOT_VECTOR_EMBEDDER_KEY = None
                    # 严格保持锁序：先 _SHOT_VECTOR_EMBEDDER_LOCK，后 _QUERY_EMBED_CACHE_LOCK；
                    # 仅清空缓存条目并重置 model_version，保留累计 hits/misses 统计以兼容既有快照契约。
                    with _QUERY_EMBED_CACHE_LOCK:
                        _QUERY_EMBED_CACHE.clear()
                        _QUERY_EMBED_CACHE_STATS["model_version"] = None
                _finalize(
                    "completed",
                    downloaded_bytes=int(res.get("downloaded_bytes") or 0),
                    total_bytes=res.get("total_bytes"),
                    version=res.get("version"),
                    mirror=str(res.get("mirror") or clean_mirror),
                    error_code=None,
                    error_message=None,
                    error=None,
                )
        finally:
            with _MODEL_DOWNLOAD_LOCK:
                if _MODEL_DOWNLOAD_THREADS.get(root_key) is thread:
                    _MODEL_DOWNLOAD_THREADS.pop(root_key, None)
                if _MODEL_DOWNLOAD_CANCEL_EVENTS.get(root_key) is cancel_event:
                    _MODEL_DOWNLOAD_CANCEL_EVENTS.pop(root_key, None)

    worker_holder["fn"] = _worker
    try:
        thread.start()
    except Exception:
        with _MODEL_DOWNLOAD_LOCK:
            if _MODEL_DOWNLOAD_THREADS.get(root_key) is thread:
                _MODEL_DOWNLOAD_THREADS.pop(root_key, None)
            if _MODEL_DOWNLOAD_CANCEL_EVENTS.get(root_key) is cancel_event:
                _MODEL_DOWNLOAD_CANCEL_EVENTS.pop(root_key, None)
        message = _MODEL_DOWNLOAD_ERROR_MESSAGES["DOWNLOAD_FAILED"]
        _finalize(
            "failed",
            error_code="DOWNLOAD_FAILED",
            error_message=message,
            error=message,
        )
        raise CleanroomException(
            500, "MODEL_DOWNLOAD_START_FAILED", "模型下载任务启动失败"
        ) from None
    return snapshot


def shutdown_model_downloads(*, timeout: float = 5.0) -> None:
    """应用退出钩子：登记中断原因、有界等待并落盘 interrupted 终态与清理残留。"""
    with _MODEL_DOWNLOAD_LOCK:
        root_keys = list(_MODEL_DOWNLOAD_THREADS)
        pairs = [
            (
                root_key,
                _MODEL_DOWNLOAD_CANCEL_EVENTS.get(root_key),
                _MODEL_DOWNLOAD_THREADS.get(root_key),
            )
            for root_key in root_keys
        ]
        for root_key, _event, _thread in pairs:
            _MODEL_DOWNLOAD_SHUTDOWN_ROOTS.add(root_key)
    for _root_key, event, _thread in pairs:
        if event is not None:
            event.set()
    deadline = time.monotonic() + max(0.0, float(timeout))
    for _root_key, _event, thread in pairs:
        if thread is not None and thread.is_alive():
            thread.join(timeout=max(0.0, deadline - time.monotonic()))
    with _MODEL_DOWNLOAD_LOCK:
        for root_key, event, thread in pairs:
            data_root = Path(root_key)
            job = _read_download_job_raw(data_root)
            if isinstance(job, dict) and job.get("status") in {"queued", "running"}:
                job["status"] = "interrupted"
                job["error_code"] = "INTERRUPTED"
                job["error_message"] = _MODEL_DOWNLOAD_ERROR_MESSAGES["INTERRUPTED"]
                job["error"] = job["error_message"]
                job["finished_at"] = storage.now_iso()
                _write_download_job(data_root, job)
            if thread is not None and _MODEL_DOWNLOAD_THREADS.get(root_key) is thread:
                _MODEL_DOWNLOAD_THREADS.pop(root_key, None)
            if event is not None and _MODEL_DOWNLOAD_CANCEL_EVENTS.get(root_key) is event:
                _MODEL_DOWNLOAD_CANCEL_EVENTS.pop(root_key, None)
            _cleanup_residual_download_dirs(data_root)
            _MODEL_DOWNLOAD_SHUTDOWN_ROOTS.discard(root_key)


atexit.register(shutdown_model_downloads)
try:
    router.add_event_handler("startup", lambda: _recover_model_download_state(storage.data_root()))
    router.add_event_handler("shutdown", shutdown_model_downloads)
except Exception:
    pass


@router.get("/shot-vectors/status", summary="读取视觉向量状态")
def get_shot_vector_status(
    authorization: Optional[str] = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    _read_auth(authorization, x_user_role)
    enabled = repo.shot_vector_enabled()
    model = _shot_vector_model_status()
    db_path = storage.data_root() / repo.ASSET_SEARCH_INDEX_FILENAME
    vector_store_available = False
    shot_vector_count = 0
    image_vector_count = 0
    if db_path.is_file():
        from gw.core.sqlite_vec_engine import SQLiteVecEngine

        with SQLiteVecEngine(db_path) as engine:
            vector_store_available = engine.vector_enabled
            shot_vector_count = engine.shot_vector_count()
            image_vector_count = engine.image_vector_count()
    else:
        try:
            vector_store_available = importlib.util.find_spec("sqlite_vec") is not None
        except (ImportError, ValueError):
            vector_store_available = False
    ready = bool(model["ready"] and vector_store_available)
    data_root = storage.data_root()
    _recover_model_download_state(data_root)
    with _MODEL_DOWNLOAD_LOCK:
        download_job = _public_download_job(_read_download_job_raw(data_root))
    if not model["ready"]:
        if model.get("onnx_dependencies_ready") and not model.get("weights_cached"):
            message = "本地 FP16 ONNX 视觉模型尚未下载；可在设置中点击一键下载"
        elif model.get("onnx_weights_cached") and model.get("onnx_error_code"):
            message = f"本地 FP16 ONNX 视觉模型不可用（{model.get('onnx_error_code')}）"
        elif model.get("missing_dependencies"):
            message = "缺少本地嵌入依赖：" + ", ".join(model["missing_dependencies"])
        else:
            message = "默认 Chinese-CLIP 权重未缓存；不会自动下载"
    elif not vector_store_available:
        message = "本地 SQLite-vec 视觉向量索引不可用"
    else:
        backend_label = (
            "ONNX FP16"
            if model.get("runtime_backend") == "onnx"
            else "PyTorch"
            if model.get("runtime_backend") == "torch"
            else "本地"
        )
        message = f"{backend_label} 视觉模型与向量索引已就绪"
    return {
        "enabled": enabled,
        **model,
        "vector_store_available": vector_store_available,
        "shot_vector_count": shot_vector_count,
        "image_vector_count": image_vector_count,
        "download_job": download_job,
        "degraded": not enabled or not ready,
        "message": message,
        "query_cache": _query_embed_cache_snapshot(),
        "runtime": _embedding_runtime_snapshot(),
    }


@router.post(
    "/shot-vectors/download",
    summary="异步下载本地 FP16 ONNX 视觉模型权重",
    status_code=status.HTTP_202_ACCEPTED,
)
def download_shot_vector_model(
    payload: Optional[Dict[str, Any]] = Body(None),
    authorization: Optional[str] = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    _edit_auth(authorization, x_user_role)
    body = _payload(payload)
    mirror = body.get("mirror", "auto")
    if not isinstance(mirror, str) or not mirror.strip():
        raise CleanroomException(400, "INVALID_REQUEST", "mirror 必须是非空字符串")
    model = _shot_vector_model_status()
    if not model.get("onnx_dependencies_ready"):
        missing = ", ".join(model.get("onnx_missing_dependencies") or ("onnxruntime", "numpy"))
        raise CleanroomException(
            409,
            "ONNX_RUNTIME_UNAVAILABLE",
            f"当前运行环境缺少 ONNX 推理依赖：{missing}",
        )
    job = _start_onnx_model_download(data_root=storage.data_root(), mirror=mirror.strip())
    return JSONResponse(
        {"download_job": job, "data_status": DATA_STATUS_OK},
        status_code=status.HTTP_202_ACCEPTED,
    )


@router.delete(
    "/shot-vectors/download",
    summary="取消当前本地 FP16 ONNX 模型下载任务",
    status_code=status.HTTP_202_ACCEPTED,
)
def cancel_shot_vector_model_download(
    authorization: Optional[str] = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    _edit_auth(authorization, x_user_role)
    data_root = storage.data_root()
    _recover_model_download_state(data_root)
    root_key = str(data_root.resolve())
    with _MODEL_DOWNLOAD_LOCK:
        job = _read_download_job_raw(data_root)
        if not isinstance(job, dict):
            raise CleanroomException(
                404, "DOWNLOAD_JOB_NOT_FOUND", "当前没有模型下载任务"
            )
        status_value = job.get("status")
        if status_value in {"queued", "running"}:
            event = _MODEL_DOWNLOAD_CANCEL_EVENTS.get(root_key)
            if event is not None:
                event.set()
            snapshot = _public_download_job(job)
            return JSONResponse(
                {"download_job": snapshot, "data_status": DATA_STATUS_OK},
                status_code=status.HTTP_202_ACCEPTED,
            )
        if status_value == "cancelled":
            snapshot = _public_download_job(job)
            return JSONResponse(
                {"download_job": snapshot, "data_status": DATA_STATUS_OK},
                status_code=status.HTTP_202_ACCEPTED,
            )
        raise CleanroomException(
            409, "DOWNLOAD_JOB_NOT_CANCELLABLE", "模型下载任务已结束，无法取消"
        )


@router.post("/shot-vectors/settings", summary="保存镜头视觉向量开关")
def update_shot_vector_settings(
    payload: Optional[Dict[str, Any]] = Body(None),
    authorization: Optional[str] = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    _edit_auth(authorization, x_user_role)
    enabled = _payload(payload).get("enabled")
    if not isinstance(enabled, bool):
        raise CleanroomException(400, "INVALID_REQUEST", "enabled 必须是布尔值")
    repo.set_shot_vector_enabled(enabled)
    return get_shot_vector_status(authorization, x_user_role)


@router.post(
    "/shot-vectors/jobs",
    summary="异步补跑一个资源根的镜头视觉向量",
    status_code=status.HTTP_202_ACCEPTED,
)
def submit_shot_vector_job(
    payload: Optional[Dict[str, Any]] = Body(None),
    authorization: Optional[str] = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
    idempotency_key: Optional[str] = Header(None, alias="Idempotency-Key"),
):
    actor = _edit_auth(authorization, x_user_role)
    root_id = _payload(payload).get("root_id")
    if not isinstance(root_id, str) or not root_id.strip():
        raise CleanroomException(400, "INVALID_REQUEST", "root_id 不能为空")
    status_body = get_shot_vector_status(authorization, x_user_role)
    if not status_body["enabled"]:
        raise CleanroomException(
            409, "SHOT_VECTOR_TRACK_DISABLED", "请先在设置中启用镜头视觉向量"
        )
    if not status_body["ready"]:
        raise CleanroomException(
            409, "SHOT_VECTOR_TRACK_UNAVAILABLE", status_body["message"]
        )
    nonce = idempotency_key or f"shot-vectors:{root_id}:{uuid.uuid4().hex}"
    accepted = index_jobs.service().submit(
        "shot_vectors", {"roots": [root_id]}, actor, nonce
    )
    return JSONResponse(accepted, status_code=status.HTTP_202_ACCEPTED)


@router.get("/video-descriptions/settings", summary="读取 VLM 镜头描述设置")
def get_video_description_settings(
    authorization: Optional[str] = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    _read_auth(authorization, x_user_role)
    from gw.asset_registry import video_descriptions

    config = video_descriptions.get_settings()
    configured = bool(config["provider_id"] and config["model"])
    if configured:
        try:
            video_descriptions.validate_provider_selection(config["provider_id"], config["model"])
        except CleanroomException:
            configured = False
    return {**config, "configured": configured}


@router.put("/video-descriptions/settings", summary="保存 VLM 镜头描述设置")
def update_video_description_settings(
    payload: Optional[Dict[str, Any]] = Body(None),
    authorization: Optional[str] = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    _edit_auth(authorization, x_user_role)
    from gw.asset_registry import video_descriptions

    body = _payload(payload)
    if set(body) - {"auto_enabled", "provider_id", "model", "prompt"}:
        raise CleanroomException(400, "INVALID_REQUEST", "VLM 设置字段无效")
    candidate = video_descriptions.validate_settings(
        {**video_descriptions.get_settings(), **body}
    )
    if candidate["provider_id"] and candidate["model"]:
        video_descriptions.validate_provider_selection(candidate["provider_id"], candidate["model"])
    elif candidate["auto_enabled"]:
        raise CleanroomException(400, "VLM_MODEL_UNAVAILABLE", "开启自动打标前请先选择视觉模型")
    video_descriptions.set_settings(candidate)
    return get_video_description_settings(authorization, x_user_role)


@router.post(
    "/video-descriptions/jobs",
    summary="异步生成视频镜头摘要与标签",
    status_code=status.HTTP_202_ACCEPTED,
)
def submit_video_description_job(
    payload: Optional[Dict[str, Any]] = Body(None),
    authorization: Optional[str] = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
    idempotency_key: Optional[str] = Header(None, alias="Idempotency-Key"),
):
    from uuid import uuid4

    from gw.asset_registry import video_descriptions

    actor = _edit_auth(authorization, x_user_role)
    body = _payload(payload)
    if set(body) - {"asset_id", "root_id"}:
        raise CleanroomException(400, "INVALID_REQUEST", "VLM 任务仅接受 asset_id 或 root_id")
    asset_id = body.get("asset_id")
    root_id = body.get("root_id")
    if bool(asset_id) == bool(root_id):
        raise CleanroomException(400, "INVALID_REQUEST", "asset_id 与 root_id 必须且只能提供一个")
    config = video_descriptions.get_settings()
    if not config["provider_id"] or not config["model"]:
        raise CleanroomException(409, "VLM_MODEL_UNAVAILABLE", "请先在智能检索与媒体分析中选择视觉模型")
    video_descriptions.validate_provider_selection(config["provider_id"], config["model"])

    if asset_id:
        if not isinstance(asset_id, str) or not asset_id.strip():
            raise CleanroomException(400, "INVALID_REQUEST", "asset_id 无效")
        snapshot = repo.readonly_registry_snapshot()
        asset = repo.visible_asset_from_snapshot(snapshot, asset_id.strip())
        if asset is None:
            raise CleanroomException(404, "ASSET_NOT_FOUND", "视频素材不存在或当前不可见")
        metadata = asset.get("metadata")
        segments = metadata.get("video_segments") if isinstance(metadata, dict) else None
        if not isinstance(segments, list) or not segments:
            raise CleanroomException(409, "VIDEO_SEGMENTS_UNAVAILABLE", "该视频尚无可处理的镜头")
        root_id = str(asset.get("root_id") or "")
    elif not isinstance(root_id, str) or not root_id.strip():
        raise CleanroomException(400, "INVALID_REQUEST", "root_id 无效")

    key = idempotency_key or f"video-descriptions:{uuid4().hex}"
    accepted = index_jobs.service().submit(
        "video_descriptions",
        {
            "roots": [root_id.strip()],
            "asset_ids": [asset_id.strip()] if asset_id else [],
            "provider_id": config["provider_id"],
            "model": config["model"],
            "prompt": config["prompt"],
            "trigger": "manual",
        },
        actor,
        key,
    )
    return JSONResponse(accepted, status_code=status.HTTP_202_ACCEPTED)


@router.post(
    "/content-labels/jobs",
    summary="提交内容级标签批处理任务",
    status_code=status.HTTP_202_ACCEPTED,
)
def submit_content_label_job(
    payload: Optional[Dict[str, Any]] = Body(None),
    authorization: Optional[str] = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
    idempotency_key: Optional[str] = Header(None, alias="Idempotency-Key"),
):
    from uuid import uuid4

    from gw.asset_registry import video_descriptions

    actor = _edit_auth(authorization, x_user_role)
    body = _payload(payload)
    if set(body) - {"root_id", "asset_ids", "min_interval_ms"}:
        raise CleanroomException(400, "INVALID_REQUEST", "内容标签任务仅接受 root_id、asset_ids 或 min_interval_ms")
    has_root = "root_id" in body
    has_assets = "asset_ids" in body
    if has_root == has_assets:
        raise CleanroomException(400, "INVALID_REQUEST", "root_id 与 asset_ids 必须且只能提供一个")
    config = video_descriptions.get_settings()
    if not config["provider_id"] or not config["model"]:
        raise CleanroomException(409, "VLM_MODEL_UNAVAILABLE", "请先在智能检索与媒体分析中选择视觉模型")
    video_descriptions.validate_provider_selection(config["provider_id"], config["model"])
    asset_ids: List[str] = []
    if has_root:
        root_id = body.get("root_id")
        if not isinstance(root_id, str) or not root_id.strip():
            raise CleanroomException(400, "INVALID_REQUEST", "root_id 无效")
        roots = [root_id.strip()]
    else:
        raw_ids = body.get("asset_ids")
        if not isinstance(raw_ids, list) or not raw_ids:
            raise CleanroomException(400, "INVALID_REQUEST", "asset_ids 必须为非空数组")
        if any(not isinstance(value, str) or not value.strip() for value in raw_ids):
            raise CleanroomException(400, "INVALID_REQUEST", "asset_ids 项无效")
        asset_ids = list(dict.fromkeys(value.strip() for value in raw_ids))
        if len(asset_ids) > index_jobs.CONTENT_LABEL_MAX_ASSETS:
            raise CleanroomException(400, "INVALID_REQUEST", "asset_ids 数量超出上限")
        snapshot = repo.readonly_registry_snapshot()
        roots = []
        for target_id in asset_ids:
            asset = repo.visible_asset_from_snapshot(snapshot, target_id)
            if asset is None:
                raise CleanroomException(404, "ASSET_NOT_FOUND", f"素材 {target_id} 不存在或当前不可见")
            root_value = str(asset.get("root_id") or "").strip()
            if root_value and root_value not in roots:
                roots.append(root_value)
        if not roots or len(roots) > index_jobs.CONTENT_LABEL_MAX_ROOTS:
            raise CleanroomException(400, "INDEX_ROOT_INVALID", "内容标签来源根数量无效")
        roots = sorted(roots)
    key = idempotency_key or f"content-labels:{uuid4().hex}"
    job_payload = {
        "roots": roots,
        "asset_ids": asset_ids,
        "provider_id": config["provider_id"],
        "model": config["model"],
        "prompt": config["prompt"],
        "trigger": "manual",
    }
    if "min_interval_ms" in body:
        job_payload["min_interval_ms"] = body.get("min_interval_ms")
    accepted = index_jobs.service().submit(
        "content_labels",
        job_payload,
        actor,
        key,
    )
    return JSONResponse(accepted, status_code=status.HTTP_202_ACCEPTED)


@router.get(
    "/search/shots",
    summary="镜头级素材检索",
    status_code=status.HTTP_200_OK,
    responses={
        200: {
            "description": """镜头与转写检索结果（示例均无匹配项）。

正常态：向量轨正常，`vector_track_reason` 为 `null`。

```json
{
  "query": "海边日出",
  "granularity": "shot",
  "limit": 20,
  "items": [],
  "shot_count": 0,
  "transcript_count": 0,
  "vector_track_degraded": false,
  "vector_track_reason": null,
  "perf": {
    "embed_ms": 12.345,
    "fts_ms": 8.102,
    "docvec_ms": 5.201,
    "shotvec_ms": 4.407,
    "hydrate_ms": 2.03
  },
  "data_status": "ok",
  "data_gaps": []
}
```

`perf` 为 QIN-616b 分阶段计时观测（毫秒，纯观测字段、不参与检索行为）：
`embed_ms`＝查询嵌入（含缓存查表）、`fts_ms`＝关键词召回、`docvec_ms`＝文档级
向量召回、`shotvec_ms`＝镜头级向量召回、`hydrate_ms`＝镜头下钻取数。向量轨
未执行时对应阶段为 `null`。

降级态：镜头向量开关未启用，原因枚举为 `feature_disabled`，关键词检索仍可用。

```json
{
  "query": "海边日出",
  "granularity": "shot",
  "limit": 20,
  "items": [],
  "shot_count": 0,
  "transcript_count": 0,
  "vector_track_degraded": true,
  "vector_track_reason": "feature_disabled",
  "perf": {
    "embed_ms": null,
    "fts_ms": 8.102,
    "docvec_ms": null,
    "shotvec_ms": null,
    "hydrate_ms": 2.03
  },
  "data_status": "ok",
  "data_gaps": []
}
```
""",
        },
    },
)
def search_registry_shots(
    q: Optional[str] = Query(None),
    limit: Optional[str] = Query(None),
    authorization: Optional[str] = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    """把候选资产下钻到镜头，返回可直接跳转的起止时间戳（MVP1-AC4）。

    候选资产复用 ``HybridAssetSearcher`` 的双轨召回（关键词/向量、限流与降级
    口径与资产检索完全一致），再按登记镜头做标签与摘要的词面加权。索引文件
    不存在时如实返回 503，不伪造空结果或假成功。
    """
    _read_auth(authorization, x_user_role)
    query = (q or "").strip()
    if not query:
        raise CleanroomException(400, "INVALID_QUERY", "检索词不能为空")
    bounded_limit = _shot_search_limit(limit)

    from gw.asset_registry.hybrid_search import (
        HybridAssetSearcher,
        normalize_shot_records,
    )
    from gw.core.sqlite_vec_engine import MAX_QUERY_LENGTH, SQLiteVecEngine

    if len(query) > MAX_QUERY_LENGTH:
        raise CleanroomException(
            400, "INVALID_QUERY", "检索词长度不得超过 %d 个字符" % MAX_QUERY_LENGTH
        )
    db_path = storage.data_root() / repo.ASSET_SEARCH_INDEX_FILENAME
    if not db_path.is_file():
        raise CleanroomException(
            503,
            "SEARCH_INDEX_NOT_READY",
            "本地检索索引尚未建立，请先重建素材索引",
            extra={"data_status": DATA_STATUS_NOT_INTEGRATED},
            expose_extra_fields={"data_status"},
        )

    # 同一请求只读一次注册表：候选补齐与逐资产下钻共用同一份只读快照，
    # 避免每个候选资产都触发一次整表 JSON 反序列化（QIN-565）。
    registry_snapshot = repo.readonly_registry_snapshot()
    hidden_filter = repo.mounted_asset_hidden_filter()
    # QIN-616f ④：停用来源根集合按请求提升一次。旧实现里每次
    # visible_asset_from_snapshot 调用都重算三文件签名，候选补齐、逐命中
    # 复核与转写补齐都走该函数，签名计算及其伴生的 registry_snapshot
    # 读取被放大到每请求数十次（replica 归因 81.2ms/请求、58.8 次/请求）。
    removed_root_ids = repo.removed_root_ids_for_search()

    def _asset_is_visible(asset_id: str) -> bool:
        return repo.visible_asset_from_snapshot(
            registry_snapshot,
            asset_id,
            hidden_filter=hidden_filter,
            removed_root_ids=removed_root_ids,
        ) is not None

    located: Dict[str, Dict[str, Any]] = {}
    feature_enabled = repo.shot_vector_enabled()
    model_status = _shot_vector_model_status() if feature_enabled else {"ready": False}
    with SQLiteVecEngine(db_path) as engine:
        prefetched_hashes: Dict[str, Dict[int, Optional[str]]] = {}

        def _shot_prefetch(asset_ids: List[str]) -> None:
            """批量预取有镜头段落的候选资产 content_hash，消除 N+1 SQLite 往返。"""
            if not hasattr(engine, "list_shot_hashes_by_assets"):
                return
            video_ids: List[str] = []
            for asset_id in asset_ids:
                record = repo.visible_asset_from_snapshot(
                    registry_snapshot,
                    asset_id,
                    hidden_filter=hidden_filter,
                    removed_root_ids=removed_root_ids,
                )
                if record is None:
                    continue
                located[asset_id] = record
                metadata = record.get("metadata")
                segments = (
                    metadata.get("video_segments") if isinstance(metadata, dict) else None
                )
                if segments:
                    video_ids.append(asset_id)
            if video_ids:
                prefetched_hashes.update(engine.list_shot_hashes_by_assets(video_ids))

        def _shot_provider(asset_id: str) -> List[Dict[str, Any]]:
            """返回该资产已登记镜头；顺带补齐索引中的内容哈希。"""
            record = located.get(asset_id)
            if record is None:
                record = repo.visible_asset_from_snapshot(
                    registry_snapshot,
                    asset_id,
                    hidden_filter=hidden_filter,
                    removed_root_ids=removed_root_ids,
                )
                if record is None:
                    return []
                located[asset_id] = record
            metadata = record.get("metadata")
            segments = metadata.get("video_segments") if isinstance(metadata, dict) else None
            records = normalize_shot_records(segments)
            if not records:
                return []
            if asset_id in prefetched_hashes:
                hashes = prefetched_hashes[asset_id]
            else:
                hashes = {
                    row.shot_index: row.content_hash
                    for row in engine.list_shots(asset_id=asset_id)
                }
            return [
                {**record_row, "content_hash": hashes.get(record_row["shot_index"])}
                for record_row in records
            ]

        index_metadata = engine.index_metadata()
        vector_track_ready, vector_track_reason = _shot_vector_readiness(
            feature_enabled=feature_enabled,
            model_status=model_status,
            engine=engine,
            index_metadata=index_metadata,
        )
        query_vector = None
        embed_ms = None
        if vector_track_ready:
            try:
                from gw.asset_registry.embedder import DEFAULT_MODEL_ID

                if index_metadata.model_id == DEFAULT_MODEL_ID:
                    _embed_started = time.perf_counter()
                    query_vector = _encode_shot_query(
                        query, expected_model_version=index_metadata.model_version
                    )
                    embed_ms = (time.perf_counter() - _embed_started) * 1000.0
                    if query_vector is None:
                        vector_track_ready = False
                        vector_track_reason = (
                            SHOT_VECTOR_REASON_QUERY_VECTOR_UNAVAILABLE
                        )
                else:
                    vector_track_ready = False
                    vector_track_reason = SHOT_VECTOR_REASON_INDEX_MODEL_MISMATCH
            except Exception:
                vector_track_ready = False
                vector_track_reason = SHOT_VECTOR_REASON_QUERY_VECTOR_ENCODE_ERROR

        searcher = HybridAssetSearcher(engine)
        extra_asset_ids = _keyword_recalled_assets(
            query, bounded_limit, raw=registry_snapshot
        )
        exact_asset_ids = _exact_lexical_assets(
            query, extra_asset_ids, raw=registry_snapshot
        )
        results = searcher.search_shots(
            query,
            query_vector=query_vector,
            limit=bounded_limit,
            candidate_limit=100,
            asset_limit=None,
            shot_provider=_shot_provider,
            shot_prefetch=_shot_prefetch,
            asset_filter=_asset_is_visible,
            extra_asset_ids=extra_asset_ids,
            exact_asset_ids=exact_asset_ids,
        )
        stage_timings = dict(searcher.last_stage_timings)
    items = []
    for hit in results.hits:
        if hit.asset_id not in located:
            continue
        # QIN-616f：复用本次请求已构建的 hidden_filter。旧写法让每条命中都
        # 在 visible_asset_from_snapshot 内部重建一次挂载根过滤器（每次重建
        # 都带 root 快照与键计算），命中数即重建次数，纯放大热路径开销。
        if (
            repo.visible_asset_from_snapshot(
                registry_snapshot,
                hit.asset_id,
                hidden_filter=hidden_filter,
                removed_root_ids=removed_root_ids,
            )
            is None
        ):
            continue
        record = located.get(hit.asset_id) or {}
        items.append(
            {
                "asset_id": hit.asset_id,
                "granularity": hit.granularity,
                "name": str(record.get("name") or ""),
                "kind": str(record.get("kind") or ""),
                "display_path": record.get("display_path"),
                "shot_index": hit.shot_index,
                "start_sec": hit.start_sec,
                "end_sec": hit.end_sec,
                "score": round(hit.score, 6),
                "asset_score": round(hit.asset_score, 6),
                "lexical_hits": hit.lexical_hits,
                "tags": list(hit.tags),
                "summary": hit.summary,
                "content_hash": hit.content_hash,
            }
        )
    transcript_items = []
    try:
        from gw.asset_registry import asr_transcription
        from gw.asset_registry.transcript_index import search_transcripts

        if asr_transcription.settings()["enabled"]:
            for match in search_transcripts(query, limit=bounded_limit):
                asset_id = str(match.get("asset_id") or "")
                record = repo.visible_asset_from_snapshot(
                    registry_snapshot,
                    asset_id,
                    hidden_filter=hidden_filter,
                    removed_root_ids=removed_root_ids,
                )
                if record is None:
                    continue
                transcript_items.append({
                    "asset_id": asset_id,
                    "granularity": "transcript",
                    "name": str(record.get("name") or ""),
                    "kind": str(record.get("kind") or ""),
                    "display_path": record.get("display_path"),
                    "segment_idx": int(match["segment_idx"]),
                    "start_sec": float(match["start_sec"]),
                    "end_sec": float(match["end_sec"]),
                    "transcript_text": str(match.get("text") or ""),
                    "score": 0.0,
                    "source": "transcript",
                })
    except (OSError, RuntimeError, ValueError):
        # ASR FTS 缺失或当前 SQLite 不支持时仍保留既有视觉/关键词检索。
        transcript_items = []
    items = (transcript_items + items)[:bounded_limit]
    vector_track_degraded = bool(
        results.vector_track_degraded or not vector_track_ready
    )
    response_reason = vector_track_reason
    if response_reason is None and results.vector_track_degraded:
        # 向量轨就绪但引擎侧查询降级：原因单独成态，便于客户端区分。
        response_reason = SHOT_VECTOR_REASON_ENGINE_SEARCH_DEGRADED
    perf_payload = {
        "embed_ms": _round_ms(embed_ms),
        "fts_ms": _round_ms(stage_timings.get("fts_ms")),
        "docvec_ms": _round_ms(stage_timings.get("docvec_ms")),
        "shotvec_ms": _round_ms(stage_timings.get("shotvec_ms")),
        "hydrate_ms": _round_ms(stage_timings.get("hydrate_ms")),
    }
    return {
        "query": query,
        "granularity": "shot",
        "limit": bounded_limit,
        "items": items,
        "shot_count": sum(1 for item in items if item["granularity"] == "shot"),
        "transcript_count": sum(1 for item in items if item["granularity"] == "transcript"),
        "vector_track_degraded": vector_track_degraded,
        "vector_track_reason": response_reason,
        "perf": perf_payload,
        "data_status": DATA_STATUS_OK,
        "data_gaps": [],
    }


@router.post(
    "/search-index/rebuild",
    summary="从注册表重建本地检索索引（文档 + 镜头 + 元数据）",
    status_code=status.HTTP_200_OK,
)
def rebuild_asset_search_index(
    authorization: Optional[str] = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    """产品化的索引重建入口（MVP1-AC10 / T7-F2）。

    入库本身已带索引写入（``repository._upsert_asset_search_documents``），本端点
    用于索引文件丢失、schema 调整或人工要求全量重建：只读 JSON 注册表真源，
    先写临时文件再原子替换，失败保留旧索引并如实返回 500
    ``SEARCH_INDEX_REBUILD_FAILED``。响应只给统计与索引文件名，不回显绝对路径。
    """
    actor = _edit_auth(authorization, x_user_role)
    try:
        result = repo.rebuild_search_index(
            frame_decoder=_decode_shot_vector_frame,
            sync_vectors=False,
        )
    except CleanroomException:
        raise
    except Exception as exc:
        raise CleanroomException(
            500,
            "SEARCH_INDEX_REBUILD_FAILED",
            "本地检索索引重建失败，已保留原有索引",
        ) from exc
    response = {
        "rebuilt": True,
        "documents": result["documents"],
        "shots": result["shots"],
        "skipped_segments": result["skipped_segments"],
        "index_file": repo.ASSET_SEARCH_INDEX_FILENAME,
        "data_status": DATA_STATUS_OK,
        "data_gaps": [],
    }
    if (
        repo.shot_vector_enabled()
        and repo.shot_vector_model_status()["ready"]
        and repo.count_shots_missing_vectors() > 0
    ):
        try:
            accepted = index_jobs.service().submit(
                "shot_vectors",
                {},
                actor,
                f"rebuild-shot-vectors:{uuid.uuid4().hex}",
            )
            response["vector_job_id"] = accepted["job_id"]
            response["vector_backfill"] = "queued"
        except CleanroomException as exc:
            response["vector_backfill"] = "deferred"
            response["vector_backfill_reason"] = exc.code
            response["data_gaps"] = ["SHOT_VECTORS_BACKFILL_DEFERRED"]
        except RuntimeError:
            response["vector_backfill"] = "deferred"
            response["vector_backfill_reason"] = "INDEX_EXECUTOR_UNAVAILABLE"
            response["data_gaps"] = ["SHOT_VECTORS_BACKFILL_DEFERRED"]
        except Exception:
            response["vector_backfill"] = "deferred"
            response["vector_backfill_reason"] = "SHOT_VECTOR_BACKFILL_SUBMIT_FAILED"
            response["data_gaps"] = ["SHOT_VECTORS_BACKFILL_DEFERRED"]
    return response


@router.post("/assets/produced", summary="回写生产链产物与来源链", status_code=status.HTTP_200_OK)
def register_produced_registry_asset(
    payload: Optional[Dict[str, Any]] = Body(default=None),
    authorization: Optional[str] = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    _edit_auth(authorization, x_user_role)
    body = _payload(payload)
    return default_asset_registry_service.register_produced_asset(
        str(body.get("asset_id") or ""),
        provenance=body.get("provenance"),
        target_root_id=str(body.get("target_root_id") or ""),
        metadata=body.get("metadata") if isinstance(body.get("metadata"), dict) else None,
    )


@router.get("/assets/{asset_id}", summary="读取素材登记详情", status_code=status.HTTP_200_OK)
def get_registry_asset(
    asset_id: str,
    authorization: Optional[str] = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    _read_auth(authorization, x_user_role)
    return {"asset": _annotate_has_provenance(repo.get_asset(asset_id)), "data_status": DATA_STATUS_OK}


@router.get(
    "/assets/{asset_id}/content-labels",
    summary="读取素材内容级标签",
    status_code=status.HTTP_200_OK,
)
def get_registry_asset_content_labels(
    asset_id: str,
    authorization: Optional[str] = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    _read_auth(authorization, x_user_role)
    return {**repo.get_content_labels(asset_id), "data_status": DATA_STATUS_OK}


@router.put(
    "/assets/{asset_id}/content-labels",
    summary="人工审校素材内容级标签",
    status_code=status.HTTP_200_OK,
)
def update_registry_asset_content_labels(
    asset_id: str,
    payload: Optional[Dict[str, Any]] = Body(None),
    authorization: Optional[str] = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    context = _edit_auth(authorization, x_user_role)
    body = _payload(payload)
    if set(body) - {"expected_version", "labels"}:
        raise CleanroomException(400, "INVALID_REQUEST", "内容标签字段无效")
    if "expected_version" not in body or "labels" not in body:
        raise CleanroomException(400, "INVALID_REQUEST", "缺少 expected_version 或 labels")
    raw_asset = repo.get_asset(asset_id)
    if str(getattr(context, "role", "") or "").lower() not in {"editor", "admin", "governor"}:
        raise CleanroomException(404, "ASSET_NOT_FOUND", f"素材 {asset_id} 不存在")
    project_ids = list(raw_asset.get("project_ids") or [])
    if raw_asset.get("project_id") and raw_asset["project_id"] not in project_ids:
        project_ids.append(raw_asset["project_id"])
    for pid in project_ids:
        try:
            require_project_write_context(pid, context)
        except CleanroomException as exc:
            if exc.status_code == 404:
                raise CleanroomException(404, "ASSET_NOT_FOUND", f"素材 {asset_id} 不存在")
            raise
    return {
        **repo.update_content_labels(
            asset_id,
            expected_version=body.get("expected_version"),
            labels=body.get("labels"),
        ),
        "data_status": DATA_STATUS_OK,
    }


@router.get("/assets/{asset_id}/provenance", summary="反查产物来源链", status_code=status.HTTP_200_OK)
def get_registry_asset_provenance(
    asset_id: str,
    authorization: Optional[str] = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    _read_auth(authorization, x_user_role)
    return default_asset_registry_service.provenance_chain(asset_id)


@router.get("/assets/{asset_id}/image-versions", summary="读取素材图片版本", status_code=status.HTTP_200_OK)
def list_image_versions(
    asset_id: str,
    limit: int = Query(500, ge=1, le=500),
    authorization: Optional[str] = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    _read_auth(authorization, x_user_role)
    return repo.list_image_versions(asset_id)


def _require_asset_project_read_access(
    asset_id: str,
    context: Any,
    requested_project_id: Optional[str] = None,
) -> None:
    """校验项目归属资产的读权限与跨项目边界，拦截未授权与跨项目越权读取。"""
    try:
        record = repo.get_asset(asset_id)
    except CleanroomException as exc:
        if exc.code == "ASSET_NOT_FOUND":
            return
        raise
    bound_projects: List[str] = []
    primary_pid = str(record.get("project_id") or "").strip()
    if primary_pid:
        bound_projects.append(primary_pid)
    for pid in record.get("project_ids") or []:
        clean = str(pid or "").strip()
        if clean and clean not in bound_projects:
            bound_projects.append(clean)
    req_pid = str(requested_project_id or "").strip()
    if req_pid and bound_projects and req_pid not in bound_projects:
        raise CleanroomException(
            403,
            "CROSS_PROJECT_ACCESS_DENIED",
            "禁止跨项目读取其他项目的受管资产",
        )
    if not bound_projects:
        return
    owner_key = None
    role = str(getattr(context, "role", "") or "")
    try:
        owner_key = owner_key_for_context(context)
    except CleanroomException:
        owner_key = None
    for pid in bound_projects:
        try:
            default_projects_service.get_project(pid)
        except CleanroomException:
            continue
        if not default_projects_service.can_read_project(pid, owner_key=owner_key, role=role):
            raise CleanroomException(
                403,
                "PROJECT_ACCESS_DENIED",
                "无权读取该项目下的受管资产",
            )


@router.get("/assets/{asset_id}/image-versions/{version_id}/media", summary="读取图片版本媒体", status_code=status.HTTP_200_OK)
def get_image_version_media(
    asset_id: str,
    version_id: str,
    project_id: Optional[str] = Query(None),
    range_header: Optional[str] = Header(None, alias="Range"),
    authorization: Optional[str] = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    context = _read_auth(authorization, x_user_role)
    _require_asset_project_read_access(asset_id, context, project_id)
    path = repo.media_file(asset_id, version_id)
    if path is None:
        record = repo.get_asset(asset_id)
        if record.get("metadata", {}).get("workflow_owner"):
            from gw.god_workflow import registry as workflow_registry
            resolved = workflow_registry.resolve_asset_file(context, asset_id)
            if resolved:
                private_path, asset = resolved
                return _media_file_response(
                    private_path, asset["content_type"], range_header
                )
        repo._unavailable(
            "/api/asset-registry/assets/{asset_id}/image-versions/{version_id}/media",
            "MEDIA_NOT_AVAILABLE", "该版本没有可读取的媒体文件")
    return _media_file_response(
        path,
        _media_type(path),
        range_header,
        {"X-Media-Display": _header_safe(repo.storage.relative_display(path))},
    )


@router.get("/assets/{asset_id}/media", summary="读取素材媒体", status_code=status.HTTP_200_OK)
def get_asset_media(
    asset_id: str,
    project_id: Optional[str] = Query(None),
    range_header: Optional[str] = Header(None, alias="Range"),
    authorization: Optional[str] = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    context = _read_auth(authorization, x_user_role)
    _require_asset_project_read_access(asset_id, context, project_id)
    path = repo.media_file(asset_id)
    if path is None:
        record = repo.get_asset(asset_id)
        if record.get("metadata", {}).get("workflow_owner"):
            from gw.god_workflow import registry as workflow_registry
            resolved = workflow_registry.resolve_asset_file(context, asset_id)
            if resolved:
                private_path, asset = resolved
                return _media_file_response(
                    private_path, asset["content_type"], range_header
                )
        repo._unavailable("/api/asset-registry/assets/{asset_id}/media",
                          "MEDIA_NOT_AVAILABLE", "该素材没有可读取的媒体文件")
    return _media_file_response(
        path,
        _media_type(path),
        range_header,
        {"X-Media-Display": _header_safe(repo.storage.relative_display(path))},
    )


def _header_safe(value: str) -> str:
    """把展示串降级为 HTTP 头可承载的 latin-1 内容。"""
    return (value or "").encode("ascii", "replace").decode("ascii")


def _media_file_response(path, media_type: str, range_header: Optional[str], extra_headers=None):
    """流式返回本地媒体，支持单段 Range 且不把完整文件载入内存。"""
    size = path.stat().st_size
    base_headers = {
        "Accept-Ranges": "bytes",
        "Cache-Control": "private",
        "Content-Length": str(size),
        **(extra_headers or {}),
    }
    if range_header is None:
        return FileResponse(path, media_type=media_type, headers=base_headers)

    match = re.fullmatch(r"bytes=(\d*)-(\d*)", range_header.strip(), re.IGNORECASE)
    if (
        not match
        or size == 0
        or (not match.group(1) and not match.group(2))
        or len(match.group(1)) > 20
        or len(match.group(2)) > 20
    ):
        return Response(
            status_code=416,
            headers={
                "Accept-Ranges": "bytes",
                "Cache-Control": "private",
                "Content-Range": f"bytes */{size}",
                **(extra_headers or {}),
            },
        )

    first, last = match.groups()
    if first:
        start = int(first)
        end = min(int(last), size - 1) if last else size - 1
        if start >= size or end < start:
            start = end = -1
    else:
        suffix_length = int(last)
        if suffix_length <= 0:
            start = end = -1
        else:
            start = max(0, size - suffix_length)
            end = size - 1
    if start < 0:
        return Response(
            status_code=416,
            headers={
                "Accept-Ranges": "bytes",
                "Cache-Control": "private",
                "Content-Range": f"bytes */{size}",
                **(extra_headers or {}),
            },
        )

    length = end - start + 1

    def stream_range():
        with path.open("rb") as media_file:
            media_file.seek(start)
            remaining = length
            while remaining:
                chunk = media_file.read(min(256 * 1024, remaining))
                if not chunk:
                    break
                remaining -= len(chunk)
                yield chunk

    return StreamingResponse(
        stream_range(),
        status_code=206,
        media_type=media_type,
        headers={
            "Accept-Ranges": "bytes",
            "Cache-Control": "private",
            "Content-Length": str(length),
            "Content-Range": f"bytes {start}-{end}/{size}",
            **(extra_headers or {}),
        },
    )


def _media_type(path) -> str:
    suffix = path.suffix.lower()
    return {
        ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg",
        ".jxl": "image/jxl",
        ".gif": "image/gif", ".webp": "image/webp", ".bmp": "image/bmp",
        ".svg": "image/svg+xml", ".mp4": "video/mp4", ".webm": "video/webm",
        ".mov": "video/quicktime", ".mp3": "audio/mpeg", ".wav": "audio/wav",
        ".pdf": "application/pdf", ".txt": "text/plain; charset=utf-8",
        # QIN-554：Cube LUT 是纯文本查找表，按文本下发便于预览直接解析。
        ".cube": "text/plain; charset=utf-8",
        # QIN-707：字体文件按标准字体 MIME 下发，浏览器 FontFace 按同源 URL 加载。
        ".ttf": "font/ttf", ".otf": "font/otf", ".woff": "font/woff",
        ".woff2": "font/woff2", ".ttc": "font/collection", ".otc": "font/collection",
    }.get(suffix, "application/octet-stream")


@router.get("/assets/{asset_id}/video/frame", summary="读取视频帧", status_code=status.HTTP_200_OK)
def get_video_frame(
    asset_id: str,
    at: Optional[float] = Query(None, ge=0),
    authorization: Optional[str] = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    _read_auth(authorization, x_user_role)
    return media_probe.extract_frame(asset_id, float(at or 0))


@router.get("/assets/{asset_id}/video/storyboard", summary="读取视频分镜", status_code=status.HTTP_200_OK)
def get_video_storyboard(
    asset_id: str,
    version: Optional[str] = Query(None),
    cached_only: bool = Query(False),
    authorization: Optional[str] = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    _read_auth(authorization, x_user_role)
    # 缓存根由媒体仓储统一解析（cache_folder 口径），本模块不反向依赖其内部路径规则。
    from gw.media import repository as media_repo

    return media_probe.storyboard(
        asset_id,
        version,
        cache_root=media_repo.cache_root_relative(),
        cached_only=cached_only,
    )


@router.get("/facets", summary="读取素材筛选维度", status_code=status.HTTP_200_OK)
def get_registry_facets(
    authorization: Optional[str] = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    _read_auth(authorization, x_user_role)
    return repo.facets()


@router.post("/builtin-luts/ensure", summary="幂等登记内置 LUT 包",
             status_code=status.HTTP_200_OK)
def ensure_builtin_lut_assets(
    reveal: bool = Query(False, description="true 时恢复显示已隐藏的内置 LUT"),
    authorization: Optional[str] = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    """QIN-553：把内置 LUT 登记为资产（重复调用不产生重复条目）。"""
    _edit_auth(authorization, x_user_role)
    from gw.asset_registry import builtin_luts

    return builtin_luts.ensure_builtin_luts(reveal=reveal)


@router.get("/folders", summary="读取素材文件夹登记", status_code=status.HTTP_200_OK)
def get_registry_folders(
    root_id: Optional[str] = Query(None),
    authorization: Optional[str] = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    _read_auth(authorization, x_user_role)
    return repo.folders(root_id)


@router.get("/governance/overview", summary="读取治理回收概览", status_code=status.HTTP_200_OK)
def get_governance_overview(
    authorization: Optional[str] = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    _governance_auth(authorization, x_user_role)
    return repo.governance_overview()


@router.get("/governance/cascade-preview", summary="读取级联影响预览", status_code=status.HTTP_200_OK)
def get_cascade_preview(
    target_type: str = Query(..., min_length=1),
    target_id: str = Query(..., min_length=1),
    authorization: Optional[str] = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    _governance_auth(authorization, x_user_role)
    if target_type != "asset":
        # 画布/项目域不在本块范围：如实返回空影响集，不伪造跨域关系。
        return {"target_type": target_type, "target_id": target_id,
                "impact": {"assets": [], "projects": [], "canvases": [], "total": 0},
                "data_status": DATA_STATUS_NOT_INTEGRATED,
                "data_gaps": ["governance_store_not_connected"]}
    result = repo.cascade_preview(target_id)
    return {
        "target_type": target_type, "target_id": target_id,
        "impact": {"assets": [target_id], "projects": result["projects"],
                   "canvases": [], "total": len(result["projects"]) + 1},
        "data_status": DATA_STATUS_OK, "data_gaps": [],
    }


def _accepts_governance_gzip(value: Optional[str]) -> bool:
    """遵循客户端对 gzip 及通配编码的质量权重。"""
    weights = {}
    for item in (value or "").split(","):
        parts = item.strip().lower().split(";")
        encoding = parts[0].strip()
        if not encoding:
            continue
        quality = 1.0
        for part in parts[1:]:
            name, sep, raw = part.strip().partition("=")
            if sep and name.strip() == "q":
                try:
                    quality = float(raw.strip())
                except ValueError:
                    quality = 0.0
        weights[encoding] = quality if 0 <= quality <= 1 else 0.0
    return weights.get("gzip", weights.get("*", 0.0)) > 0


@router.get("/governance/suggestions", summary="读取治理建议清单（MVP1-T5，只建议）", status_code=status.HTTP_200_OK)
def get_governance_suggestions(
    authorization: Optional[str] = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
    accept_encoding: Optional[str] = Header(None, alias="Accept-Encoding"),
):
    """治理建议清单：命名/相似名/查重/向量近重/受控打标，只读不落任何字段。"""
    context = _governance_auth(authorization, x_user_role)
    compress = _accepts_governance_gzip(accept_encoding)
    content = governance.build_suggestions_json(
        visibility_key=f"{asset_owner_key(context)}:{context.role}",
        operator_role=context.role,
        compress=compress,
    )
    headers = {"Vary": "Accept-Encoding"}
    if compress:
        headers["Content-Encoding"] = "gzip"
    return Response(content=content, media_type="application/json", headers=headers)


@router.post("/governance/suggestions/confirm", summary="确认单条治理建议（写入确认字段）", status_code=status.HTTP_200_OK)
def confirm_governance_suggestion(
    payload: Optional[Dict[str, Any]] = Body(None),
    authorization: Optional[str] = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    """逐条确认建议：强制 expected_version CAS；确认动作追加只读审计记录。"""
    context = _governance_auth(authorization, x_user_role)
    body = _payload(payload)
    suggestion_id = str(body.get("suggestion_id") or "").strip()
    if not suggestion_id:
        raise CleanroomException(400, "INVALID_REQUEST", "suggestion_id 不能为空")
    expected_version = _version(body, required=True)
    return governance.confirm_suggestion(
        suggestion_id,
        expected_version,
        operator=context.subject or None,
    )


@router.get("/governance/suggestions/confirmations", summary="读取治理建议确认记录", status_code=status.HTTP_200_OK)
def get_governance_suggestion_confirmations(
    authorization: Optional[str] = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    _governance_auth(authorization, x_user_role)
    return governance.list_confirmations()


@router.post(
    "/governance/dedup-confirm-jobs",
    summary="提交疑似重复素材完整 SHA 后台确认任务（QIN-619）",
    status_code=status.HTTP_202_ACCEPTED,
)
def submit_dedup_confirm_job(
    payload: Optional[Dict[str, Any]] = Body(None),
    idempotency_key: Optional[str] = Header(None, alias="Idempotency-Key"),
    authorization: Optional[str] = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    """按文件大小筛疑似重复候选并限速计算完整 SHA-256；返回 202 + job_id + poll_hint。"""
    actor = _governance_auth(authorization, x_user_role)
    body = _payload(payload)
    key = (idempotency_key or str(body.get("idempotency_key") or "")).strip()
    return JSONResponse(
        dedup_confirm.service().submit(body, actor, key),
        status_code=status.HTTP_202_ACCEPTED,
    )


@router.get("/preferences/team", summary="读取团队素材偏好", status_code=status.HTTP_200_OK)
def get_team_preferences(
    authorization: Optional[str] = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    _read_auth(authorization, x_user_role)
    return repo.team_preferences()


@router.get("/presets", summary="读取素材预设", status_code=status.HTTP_200_OK)
def get_registry_presets(
    authorization: Optional[str] = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    _read_auth(authorization, x_user_role)
    return repo.list_presets()


@router.get("/project-directory-templates", summary="读取项目目录模板", status_code=status.HTTP_200_OK)
def get_project_directory_templates(
    project_type: Optional[str] = Query(None),
    authorization: Optional[str] = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    _read_auth(authorization, x_user_role)
    result = repo.list_directory_templates(project_type)
    return {**result, "templates": [_template_view(item, {}) for item in result["templates"]]}


@router.get("/recycle-bin", summary="读取素材回收站", status_code=status.HTTP_200_OK)
def get_recycle_bin(
    authorization: Optional[str] = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    _read_auth(authorization, x_user_role)
    raw = repo.state().read()
    from gw.core.asset_visibility import asset_visible
    visible = [
        _recycle_entry_projection(dict(value))
        for value in raw['recycle_bin'].values()
        if value.get('kind') != 'asset' or asset_visible(value.get('payload', {}))
    ]
    return {"items": visible,
            "assets": [value for value in visible if value.get("kind") == "asset"],
            "projects": [], "canvases": [],
            "revision": raw["revision"], "data_status": DATA_STATUS_OK, "data_gaps": []}


@router.get("/remote-assets", summary="读取远程素材登记", status_code=status.HTTP_200_OK)
def get_remote_assets(
    authorization: Optional[str] = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    _read_auth(authorization, x_user_role)
    return repo.list_remote_assets()


@router.get("/workspace-jobs/{job_id}", summary="读取工作区任务", status_code=status.HTTP_200_OK)
def get_workspace_job(
    job_id: str,
    authorization: Optional[str] = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    actor = _read_auth(authorization, x_user_role)
    if job_id.startswith(dedup_confirm.JOB_ID_PREFIX):
        return dedup_confirm.service().detail(job_id, actor)
    job = index_jobs.service().store.read()["jobs"].get(job_id)
    if job and job.get("project_id"):
        owner_key = None
        role = str(getattr(actor, "role", "") or "")
        try:
            owner_key = owner_key_for_context(actor)
        except CleanroomException:
            owner_key = None
        if not default_projects_service.can_read_project(job["project_id"], owner_key=owner_key, role=role):
            raise CleanroomException(404, "WORKSPACE_JOB_NOT_FOUND", "工作区任务不存在")
    return index_jobs.service().detail(job_id, actor)

# ---------------------------------------------------------------------------
# 写入端点：真实落盘，写后可读回
# ---------------------------------------------------------------------------


@router.post("/assets/import", summary="导入素材登记", status_code=status.HTTP_200_OK)
async def import_registry_assets(
    request: Request,
    authorization: Optional[str] = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    """导入素材：JSON 批量登记，或 multipart 单文件真实落盘到数据目录。

    真实文件写入数据目录（不是素材目录），文件名由服务端生成，不信任调用方路径。
    """
    context = _edit_auth(authorization, x_user_role)
    content_type = (request.headers.get("content-type") or "").lower()
    if "multipart/form-data" in content_type:
        form = await request.form()
        upload = form.get("file")
        if upload is None or not hasattr(upload, "read"):
            raise CleanroomException(400, "INVALID_REQUEST", "缺少 file 上传字段")
        data = await upload.read()
        if not data:
            raise CleanroomException(400, "INVALID_REQUEST", "上传文件为空")
        if len(data) > MAX_IMPORT_BYTES:
            raise CleanroomException(413, "PAYLOAD_TOO_LARGE", "上传文件超过 64MB 上限")
        raw_filename = str(getattr(upload, "filename", "") or form.get("name") or "").strip()
        target_scope = str(form.get("target") or "").strip().lower()
        requested_kind = str(form.get("kind") or "").strip().lower()
        if target_scope == "user-lut" or requested_kind == "lut":
            return repo.import_user_lut_bytes(
                raw_filename or str(form.get("name") or ""),
                data,
                conflict_resolution=str(form.get("conflict_resolution") or "ask"),
                client_request_id=str(form.get("client_request_id") or "") or None,
            )
        name = str(form.get("name") or getattr(upload, "filename", "") or "未命名素材").strip()
        project_id = str(form.get("project_id") or "").strip()
        if project_id:
            require_project_write_context(project_id, context)
            bucket = str(form.get("bucket") or "02_references").strip() or "02_references"
            episode_code = str(form.get("episode_code") or "").strip() or None
            try:
                project = default_projects_service.get_project(project_id)
                project_name = str(getattr(project, "name", "") or project_id)
            except CleanroomException:
                project_name = project_id
            target_dir = storage.resolve_project_workspace_dir(
                project_id,
                project_name,
                bucket=bucket,
                episode_code=episode_code,
                create=True,
            )
            stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
            safe_base = storage.sanitize_ascii_media_filename(
                raw_filename or name,
                default_stem="upload",
                max_len=64,
            )
            disk_name = f"ref_{stamp}_{uuid.uuid4().hex[:8]}_{safe_base}"
            target_path = target_dir / disk_name
            storage.write_file_atomic(target_path, data)
            relative_path = storage.format_project_media_relative_path(
                project_id,
                project_name,
                bucket,
                disk_name,
                episode_code=episode_code,
            )
            asset = repo.register_project_media_asset(
                project_id=project_id,
                bucket=bucket,
                display_path=relative_path,
                name=name,
                kind=requested_kind or _kind_from_name(raw_filename or name),
                size_bytes=len(data),
                episode_code=episode_code,
                metadata={"source": "upload", "original_filename": raw_filename},
            )
            return {
                "asset": asset,
                "assets": [asset],
                "asset_ids": [asset["asset_id"]],
                "revision": repo.state().read()["revision"],
                "data_status": DATA_STATUS_OK,
                "data_gaps": [],
            }
        result = repo.import_assets([{"name": name, "kind": _kind_from_name(name),
                                      "size_bytes": len(data)}], "upload", None)
        asset_id = result["asset_ids"][0]
        # 落盘命名优先取真实上传文件名（QIN-550）：展示名可能不带扩展名，
        # 丢失扩展名会让预览代理按无后缀文件处理。
        target = repo.stored_upload_path(asset_id, str(getattr(upload, "filename", "") or name))

        def mutate(raw: Dict[str, Any]) -> Any:
            item = raw["assets"][asset_id]
            item["display_path"] = None
            item["stored_name"] = target.name
            item["size_bytes"] = len(data)
            return raw
        repo.state().mutate(mutate)
        target.write_bytes(data)
        asset = repo.get_asset(asset_id)
        return {"asset": asset, "assets": [asset], "asset_ids": [asset_id],
                "revision": repo.state().read()["revision"],
                "data_status": DATA_STATUS_OK, "data_gaps": []}
    payload = await _json_body(request)
    items = payload.get("items")
    if not isinstance(items, list) or not items:
        if payload.get("name"):
            items = [payload]
        else:
            raise CleanroomException(400, "INVALID_REQUEST", "缺少 items 或 name")
    return repo.import_assets(items, str(payload.get("source_kind") or "manual"), _version(payload))


def _kind_from_name(name: str) -> str:
    """按扩展名判定素材种类；未命中即为 unknown，不猜测。"""
    suffix = "." + name.rsplit(".", 1)[-1].lower() if "." in name else ""
    # QIN-554：上传的 .cube 与索引扫描同口径登记为 lut，用户 LUT 才能进 LUT 库与预览侧栏。
    if suffix == ".cube":
        return "lut"
    if suffix in {".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp", ".svg", ".tif", ".tiff"}:
        return "image"
    if suffix in {".mp4", ".mov", ".mkv", ".avi", ".webm", ".m4v", ".flv", ".wmv"}:
        return "video"
    if suffix in {".mp3", ".wav", ".flac", ".aac", ".ogg", ".m4a"}:
        return "audio"
    if suffix in {".txt", ".md", ".pdf", ".doc", ".docx", ".xls", ".xlsx", ".csv"}:
        return "document"
    return "unknown"


@router.post("/assets/archive", summary="打包下载所选素材", status_code=status.HTTP_200_OK)
def archive_registry_assets(
    payload: Optional[Dict[str, Any]] = Body(None),
    authorization: Optional[str] = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    """前端「打包下载」入口：把所选素材的真实本地文件打包为 zip。

    无任何可打包文件时 503（不返回空假包）；越界/未配置根目录同样失败关闭。
    """
    _read_auth(authorization, x_user_role)
    body = _payload(payload)
    asset_ids = _ids(body)
    if not asset_ids:
        raise CleanroomException(400, "INVALID_REQUEST", "缺少 asset_ids")
    content = repo.export_archive(asset_ids)
    name = str(body.get("name") or "assets")
    return Response(content=content, media_type="application/zip",
                    headers={"Content-Disposition": _content_disposition(name, "assets", ".zip"),
                             "X-Archive-Filename": _ascii_filename(name, "assets") + ".zip"})


@router.post("/assets/export-pdf", summary="导出素材 PDF", status_code=status.HTTP_200_OK)
def export_registry_pdf(
    payload: Optional[Dict[str, Any]] = Body(None),
    authorization: Optional[str] = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    _read_auth(authorization, x_user_role)
    body = _payload(payload)
    return _pdf_response(_ids(body), str(body.get("name") or "资产导出"))


@router.post("/assets/archive-bundle", include_in_schema=False)
def export_registry_archive(
    payload: Optional[Dict[str, Any]] = Body(None),
    authorization: Optional[str] = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    """把所选素材的本地文件真实打包为 zip（无可用文件即 503）。"""
    _read_auth(authorization, x_user_role)
    body = _payload(payload)
    content = repo.export_archive(_ids(body))
    return Response(content=content, media_type="application/zip",
                    headers={"Content-Disposition": 'attachment; filename="assets.zip"'})


@router.post("/assets/relations", summary="建立素材关系", status_code=status.HTTP_200_OK)
def create_asset_relation(
    payload: Optional[Dict[str, Any]] = Body(None),
    authorization: Optional[str] = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    _edit_auth(authorization, x_user_role)
    body = _payload(payload)
    asset_ids = _ids(body)
    if len(asset_ids) >= 2:
        return repo.related_assets(asset_ids, str(body.get("relation_type") or body.get("kind") or "related"),
                                   _version(body))
    from_asset_id = str(body.get("from_asset_id") or "")
    to_asset_id = str(body.get("to_asset_id") or "")
    if not from_asset_id or not to_asset_id:
        raise CleanroomException(400, "INVALID_REQUEST", "缺少 asset_ids 或 from_asset_id/to_asset_id")
    return repo.create_relation(from_asset_id, to_asset_id,
                                str(body.get("relation_type") or body.get("kind") or "related"),
                                _version(body))


@router.post("/assets/resolve-reference", summary="解析素材引用", status_code=status.HTTP_200_OK)
def resolve_asset_reference(
    payload: Optional[Dict[str, Any]] = Body(None),
    authorization: Optional[str] = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    _read_auth(authorization, x_user_role)
    body = _payload(payload)
    reference = str(body.get("asset_id") or "")
    if not reference:
        raise CleanroomException(400, "INVALID_REQUEST", "缺少 asset_id")
    return repo.resolve_reference(reference)


@router.post("/assets/tags", summary="批量添加标签", status_code=status.HTTP_200_OK)
def add_asset_tags(
    payload: Optional[Dict[str, Any]] = Body(None),
    authorization: Optional[str] = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    _edit_auth(authorization, x_user_role)
    body = _payload(payload)
    names = body.get("names") or body.get("tags") or []
    names = [str(n) for n in names] if isinstance(names, list) else []
    result = repo.add_tags(_ids(body), names, _version(body))
    return {**result, "assets": repo.assets_snapshot(_ids(body))}


@router.patch("/assets/{asset_id}", summary="更新素材登记", status_code=status.HTTP_200_OK)
def update_registry_asset(
    asset_id: str,
    payload: Optional[Dict[str, Any]] = Body(None),
    authorization: Optional[str] = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    context = _read_auth(authorization, x_user_role)
    raw_asset = repo.get_asset(asset_id)
    if str(getattr(context, "role", "") or "").lower() not in {"editor", "admin", "governor"}:
        raise CleanroomException(404, "ASSET_NOT_FOUND", f"素材 {asset_id} 不存在")
    project_ids = list(raw_asset.get("project_ids") or [])
    if raw_asset.get("project_id") and raw_asset["project_id"] not in project_ids:
        project_ids.append(raw_asset["project_id"])
    for pid in project_ids:
        try:
            require_project_write_context(pid, context)
        except CleanroomException as exc:
            if exc.status_code == 404:
                raise CleanroomException(404, "ASSET_NOT_FOUND", f"素材 {asset_id} 不存在")
            raise
    body = _payload(payload)
    _version(body, required=True)
    return repo.update_asset(asset_id, body)


@router.delete("/assets/{asset_id}", summary="删除素材（移入回收站）", status_code=status.HTTP_200_OK)
def delete_registry_asset(
    asset_id: str,
    payload: Optional[Dict[str, Any]] = Body(None),
    authorization: Optional[str] = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
    x_gw_recycler_mode: Optional[str] = Header(None, alias="X-GW-Recycle-Mode"),
):
    context = _read_auth(authorization, x_user_role)
    raw_asset = repo.get_asset(asset_id)
    if str(getattr(context, "role", "") or "").lower() not in {"editor", "admin", "governor"}:
        raise CleanroomException(404, "ASSET_NOT_FOUND", f"素材 {asset_id} 不存在")
    project_ids = list(raw_asset.get("project_ids") or [])
    if raw_asset.get("project_id") and raw_asset["project_id"] not in project_ids:
        project_ids.append(raw_asset["project_id"])
    for pid in project_ids:
        try:
            require_project_write_context(pid, context)
        except CleanroomException as exc:
            if exc.status_code == 404:
                raise CleanroomException(404, "ASSET_NOT_FOUND", f"素材 {asset_id} 不存在")
            raise
    source_id = str(raw_asset.get("storage_root_id") or raw_asset.get("root_id") or "")
    source_policy = default_storage_settings_service.get_snapshot().local_library_read_only
    if source_id and source_policy.get(source_id, False):
        raise CleanroomException(403, "SOURCE_READ_ONLY", "素材来源为只读，不能移入回收站")
    request_payload = _payload(payload)
    recycler_mode = str(request_payload.get("recycler_mode") or x_gw_recycler_mode or "managed")
    if recycler_mode not in {"source", "managed"}:
        raise CleanroomException(400, "INVALID_REQUEST", "回收目录模式不合法")
    result = repo.delete_asset(asset_id, _version(request_payload, required=True), context)
    from gw.asset_registry import lifecycle
    try:
        recycled_revision: list[int] = []
        operation = lifecycle.recycle_asset(
            asset_id,
            result,
            context,
            recycler_mode=recycler_mode,
            on_revision=recycled_revision.append,
        )
        if operation is not None:
            result = {
                **result,
                "operation": operation,
                **({"revision": recycled_revision[-1]} if recycled_revision else {}),
            }
    except Exception:
        from gw.asset_library.service import default_asset_library_service
        stashed = dict((repo.state().read().get("recycle_bin", {}).get(result.get("recycle_entry_id"), {}) or {}).get("payload") or {}).get("library_item")
        if stashed is not None:
            default_asset_library_service.insert_item_snapshot(stashed)
        def undo(raw_state):
            entry = raw_state["recycle_bin"].pop(result.get("recycle_entry_id"), None)
            if entry is not None:
                raw_state["assets"][asset_id] = entry.get("payload") or {}
                repo._bump(raw_state)
        repo.state().mutate(undo)
        raise
    return _asset_closure_projection(
        result,
        asset_id=asset_id,
        version_id=raw_asset.get("version_id"),
        operation="recycle",
        closure_status="recovery_required",
        next_action="restore_reference",
    )


@router.post("/assets/{asset_id}/file-operations/rename", summary="物理重命名单文件",
             status_code=status.HTTP_200_OK)
def rename_asset_file(
    asset_id: str,
    payload: Optional[Dict[str, Any]] = Body(None),
    authorization: Optional[str] = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    context = _edit_auth(authorization, x_user_role)
    raw_asset = repo.get_asset(asset_id)
    project_ids = [
        pid
        for pid in dict.fromkeys(
            [
                str(raw_asset.get("project_id") or "").strip(),
                *(str(p or "").strip() for p in (raw_asset.get("project_ids") or [])),
            ]
        )
        if pid
    ]
    for pid in project_ids:
        require_project_write_context(pid, context)
    from gw.asset_registry import lifecycle
    return lifecycle.rename_file(asset_id, _payload(payload), context)


@router.get("/file-operations/{op_id}", summary="读取单文件操作日志", status_code=status.HTTP_200_OK)
def get_asset_file_operation(
    op_id: str,
    authorization: Optional[str] = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    _read_auth(authorization, x_user_role)
    from gw.asset_registry import lifecycle
    return {"operation": lifecycle.get_operation(op_id), "data_status": "ok"}


@router.post("/assets/{asset_id}/image-versions", summary="创建图片版本", status_code=status.HTTP_200_OK)
def create_image_version(
    asset_id: str,
    payload: Optional[Dict[str, Any]] = Body(None),
    authorization: Optional[str] = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    _edit_auth(authorization, x_user_role)
    body = _payload(payload)
    return repo.create_image_version(
        asset_id, str(body.get("source_path") or ""), _version(body),
        edit=body.get("edit") if isinstance(body.get("edit"), dict) else None,
        canvas_id=str(body.get("canvas_id") or "") or None,
        root_id=str(body.get("root_id") or "") or None,
    )


@router.post("/assets/{asset_id}/derived-assets", summary="登记本地派生物", status_code=status.HTTP_200_OK)
def register_derived_asset(
    asset_id: str,
    payload: Optional[Dict[str, Any]] = Body(None),
    authorization: Optional[str] = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    _edit_auth(authorization, x_user_role)
    body = _payload(payload)
    return repo.register_derived_asset(
        asset_id,
        str(body.get("name") or ""),
        str(body.get("path") or ""),
    )


def _lut_render_http_status(code: str) -> int:
    """渲染错误码到 HTTP 状态：损坏的 Cube 是输入错误，能力缺失才是 503。"""
    if code == "LUT_SOURCE_TOO_LARGE":
        return 413
    if code in {"LUT_CUBE_INVALID", "LUT_CUBE_TOO_LARGE"}:
        return 422
    if code in {"PIL_NOT_AVAILABLE", "FFMPEG_NOT_AVAILABLE", "LUT_RENDER_FAILED"}:
        return 503
    return 400


def _render_lut_asset(
    kind: str, source_path: Path, lut_path: Path, strength: float, target: Path
) -> Dict[str, Any]:
    """QIN-581 渲染桥：把 media 层的稳定错误码翻成统一错误包。

    放在 API 层是刻意的：``gw.media`` 已依赖 ``gw.asset_registry``，若在
    repository 里反向 import 会形成领域环（结构守卫会直接判红）。
    """
    try:
        table = lut_render.load_cube_bytes(lut_path.read_bytes())
        if kind == "image":
            info = lut_render.render_image_to_png(source_path, table, strength, target)
        else:
            info = lut_render.render_video_to_mp4(source_path, lut_path, strength, target)
    except lut_render.LutRenderError as exc:
        raise CleanroomException(
            _lut_render_http_status(exc.code), exc.code, str(exc)
        ) from exc
    return {
        **info,
        "lut": {
            "title": table.get("title") or "",
            "dimension": table["dimension"],
            "size": table["size"],
        },
    }


@router.post("/assets/{asset_id}/lut-renders", summary="保存套用 LUT 后的资产版本", status_code=status.HTTP_200_OK)
def create_lut_render_asset(
    asset_id: str,
    payload: Optional[Dict[str, Any]] = Body(None),
    authorization: Optional[str] = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    """把当前素材按指定 LUT 与强度渲染为新资产，原素材保持不变。"""
    _edit_auth(authorization, x_user_role)
    body = _payload(payload)
    strength = body.get("strength", 1.0)
    return repo.create_lut_render(
        asset_id,
        str(body.get("lut_asset_id") or ""),
        1.0 if strength is None else strength,
        _version(body),
        render=_render_lut_asset,
    )


@router.patch("/assets/{asset_id}/image-versions/{version_id}", summary="更新图片版本", status_code=status.HTTP_200_OK)
def update_image_version(
    asset_id: str,
    version_id: str,
    payload: Optional[Dict[str, Any]] = Body(None),
    authorization: Optional[str] = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    _edit_auth(authorization, x_user_role)
    body = _payload(payload)
    hidden = body.get("hidden")
    return repo.update_image_version(asset_id, version_id, body.get("label"),
                                     _version(body), None if hidden is None else bool(hidden))


@router.delete("/assets/{asset_id}/image-versions/{version_id}", summary="删除图片版本", status_code=status.HTTP_200_OK)
def delete_image_version(
    asset_id: str,
    version_id: str,
    authorization: Optional[str] = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    _edit_auth(authorization, x_user_role)
    return repo.delete_image_version(asset_id, version_id)


@router.post("/assets/{asset_id}/open-local", summary="本机打开前路径准入校验", status_code=status.HTTP_200_OK)
def open_asset_local(
    asset_id: str,
    authorization: Optional[str] = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    """只做路径准入校验，不启动任何外部程序（不调用 explorer/start/subprocess）。"""
    _edit_auth(authorization, x_user_role)
    return repo.open_local(asset_id)


@router.delete("/assets/{asset_id}/relations/{related_asset_id}", summary="删除素材关系", status_code=status.HTTP_200_OK)
def delete_asset_relation(
    asset_id: str,
    related_asset_id: str,
    authorization: Optional[str] = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    _edit_auth(authorization, x_user_role)
    return repo.delete_relation(asset_id, related_asset_id)


@router.delete("/assets/{asset_id}/tags/{tag_id}", summary="删除素材标签", status_code=status.HTTP_200_OK)
def delete_asset_tag(
    asset_id: str,
    tag_id: str,
    authorization: Optional[str] = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    _edit_auth(authorization, x_user_role)
    result = repo.delete_tag(asset_id, tag_id)
    asset = repo.get_asset(asset_id)
    return {**result, "asset": asset, "assets": [asset]}


@router.post("/assets/{asset_id}/video/clip", summary="真实剪辑视频片段", status_code=status.HTTP_200_OK)
def create_video_clip(
    asset_id: str,
    payload: Optional[Dict[str, Any]] = Body(None),
    authorization: Optional[str] = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    _edit_auth(authorization, x_user_role)
    body = _payload(payload)
    start = body.get("start_seconds", body.get("start", 0)) or 0
    end = body.get("end_seconds", body.get("end"))
    if end is None:
        raise CleanroomException(400, "INVALID_REQUEST", "缺少 end_seconds")
    return media_probe.clip(asset_id, float(start), float(end), _version(body))


@router.post("/folders", summary="创建素材文件夹", status_code=status.HTTP_200_OK)
def create_registry_folder(
    payload: Optional[Dict[str, Any]] = Body(None),
    authorization: Optional[str] = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    _edit_auth(authorization, x_user_role)
    body = _payload(payload)
    result = repo.create_folder(str(body.get("name") or ""), body.get("parent"), _version(body))
    return {**result, "folders": repo.folders(body.get("root_id"))["folders"]}

# ---------------------------------------------------------------------------
# 治理 / 索引
# ---------------------------------------------------------------------------


@router.post("/governance/asset-trash/{entry_id}/restore", summary="恢复回收站条目", status_code=status.HTTP_200_OK)
def restore_asset_trash(
    entry_id: str,
    payload: Optional[Dict[str, Any]] = Body(None),
    authorization: Optional[str] = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    context = _governance_auth(authorization, x_user_role)
    asset_id, version_id = _recycle_asset_subject(entry_id)
    result = repo.restore_asset_trash(entry_id, context, _version(_payload(payload), required=True))
    return _asset_closure_projection(
        result,
        asset_id=asset_id or result.get("asset_id"),
        version_id=version_id,
        operation="restore",
        closure_status="closed",
        next_action=None,
    )


@router.post("/governance/assets/{asset_id}/restore", summary="恢复已归档素材", status_code=status.HTTP_200_OK)
def restore_asset(
    asset_id: str,
    payload: Optional[Dict[str, Any]] = Body(None),
    authorization: Optional[str] = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    context = _governance_auth(authorization, x_user_role)
    expected_version = _version(_payload(payload), required=True)
    result = repo.restore_asset(asset_id, context, expected_version)
    return _asset_closure_projection(
        result,
        asset_id=asset_id,
        operation="restore",
        closure_status="closed",
        next_action=None,
    )


@router.post("/governance/audit-outbox/reconcile", summary="重放审计 outbox", status_code=status.HTTP_200_OK)
def reconcile_audit_outbox(
    authorization: Optional[str] = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    _governance_auth(authorization, x_user_role)
    return repo.reconcile_audit_outbox()


@router.post("/governance/canvases/purge-expired", summary="清理过期画布（记录式）", status_code=status.HTTP_200_OK)
def purge_expired_canvases(
    payload: Optional[Dict[str, Any]] = Body(None),
    authorization: Optional[str] = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    """画布域不在本块范围：只记录真实操作条目，不伪造画布状态或删除画布。"""
    _governance_auth(authorization, x_user_role)
    body = _payload(payload)
    days = int(body.get("retention_days") or 30)
    result = repo.purge_expired_canvases(days)
    return {**result, "data_gaps": ["canvas_store_not_connected"]}


@router.post("/governance/canvases/{canvas_id}/restore", summary="恢复画布（记录式）", status_code=status.HTTP_200_OK)
def restore_canvas(
    canvas_id: str,
    payload: Optional[Dict[str, Any]] = Body(None),
    authorization: Optional[str] = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    """画布域不在本块范围：只记录真实操作条目，不伪造画布状态。"""
    _governance_auth(authorization, x_user_role)
    result = repo.restore_canvas(canvas_id)
    return {
        **result,
        "closure_status": "blocked",
        "blocker": {
            "code": "PERSISTENCE_FAILED",
            "scope": "canvas",
            "subject": {"canvas_id": canvas_id},
            "message": "当前路由只记录恢复操作，画布真源未接入，无法确认恢复事实。",
            "retryable": False,
            "observed_at": _closure_now(),
        },
        "recovery": {
            "operation": "restore",
            "recycle_entry_id": None,
            "state": "recovery_required",
            "preserved_subjects": [{"canvas_id": canvas_id}],
            "failed_scopes": ["canvas"],
            "idempotency_key": f"restore:canvas:{canvas_id}",
            "occurred_at": _closure_now(),
        },
        "next_action": "inspect_persisted_state",
        "data_gaps": ["canvas_store_not_connected"],
    }


@router.post("/governance/operations", summary="登记治理操作", status_code=status.HTTP_200_OK)
def execute_governance_operation(
    payload: Optional[Dict[str, Any]] = Body(None),
    authorization: Optional[str] = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    _governance_auth(authorization, x_user_role)
    body = _payload(payload)
    name = str(body.get("operation") or body.get("name") or "").strip()
    if not name:
        raise CleanroomException(400, "INVALID_REQUEST", "缺少 operation")
    return repo.record_operation(name, body)


@router.post("/index/sync", summary="同步素材索引统计", status_code=status.HTTP_200_OK)
def sync_asset_index(
    idempotency_key: Optional[str] = Header(None, alias="Idempotency-Key"),
    payload: Optional[Dict[str, Any]] = Body(None),
    authorization: Optional[str] = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    actor = _edit_auth(authorization, x_user_role)
    body = _payload(payload)
    if body.get("background") is True:
        return JSONResponse(index_jobs.service().submit("sync", body, actor, idempotency_key), status_code=202)
    return repo.index_sync()


@router.post("/reindex", summary="重建素材索引", status_code=status.HTTP_200_OK)
def reindex_registry(
    idempotency_key: Optional[str] = Header(None, alias="Idempotency-Key"),
    payload: Optional[Dict[str, Any]] = Body(None),
    authorization: Optional[str] = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    actor = _edit_auth(authorization, x_user_role)
    body = _payload(payload)
    if body.get("register_root") is not None and body.get("background") is not True:
        raise CleanroomException(400, "INVALID_REQUEST", "登记素材库必须通过后台索引请求提交")
    background = body.get("background", True)
    if type(background) is not bool:
        raise CleanroomException(400, "INVALID_REQUEST", "background 必须为布尔值")
    if not background:
        raise CleanroomException(400, "INVALID_REQUEST", "重建素材索引必须通过后台任务提交")
    if background:
        if "background" not in body and not idempotency_key:
            idempotency_key = uuid.uuid4().hex
        register_root = body.get("register_root")
        if register_root is not None:
            if not isinstance(register_root, dict):
                raise CleanroomException(400, "INVALID_REQUEST", "register_root 必须为对象")
            source_id = str(register_root.get("id") or "").strip()
            source_name = str(register_root.get("name") or "").strip()
            raw_path = register_root.get("path")
            if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]{0,127}", source_id):
                raise CleanroomException(400, "INVALID_REQUEST", "素材来源标识无效")
            if not source_name or len(source_name) > 32:
                raise CleanroomException(400, "INVALID_REQUEST", "素材来源名称必须为 1 到 32 个字符")
            expected_version = _version(register_root, required=True)
            if register_root.get("authorize_root") is True:
                index_payload = {key: value for key, value in body.items() if key != "register_root"}
                index_payload["roots"] = [source_id]
                accepted = index_jobs.service().submit(
                    "reindex", index_payload, actor, idempotency_key, registration=register_root
                )
                registered_root = accepted.get("registered_root") or {"id": source_id, "name": source_name}
                return JSONResponse({**accepted, "registered_root": registered_root}, status_code=202)
            root, prefix = storage.resolve_asset_registration_root(raw_path)
            registered_path = str(root.joinpath(*prefix.split("/"))) if prefix else str(root)
            snapshot = default_storage_settings_service.get_snapshot()
            existing = next((item for item in snapshot.local_libraries if str(item.get("id")) == source_id), None)
            if existing:
                if storage.directory_path_key(str(existing.get("path") or "")) != storage.directory_path_key(registered_path):
                    raise CleanroomException(409, "ASSET_ROOT_ID_CONFLICT", "素材来源标识已用于其他目录")
                source_name = str(existing.get("name") or source_name)
            else:
                duplicate = next((item for item in snapshot.local_libraries
                                  if item.get("path") and
                                  storage.directory_path_key(str(item["path"])) == storage.directory_path_key(registered_path)), None)
                if duplicate:
                    raise CleanroomException(409, "ASSET_ROOT_ALREADY_REGISTERED", "该目录已登记为素材来源")
                entries = [dict(item) for item in snapshot.extra_local_entries]
                entries.append({"id": source_id, "kind": source_id, "name": source_name, "path": registered_path})
                names = dict(snapshot.local_library_names)
                names[source_id] = source_name
                order = [str(item) for item in snapshot.local_library_order if str(item) != source_id]
                order.append(source_id)
                default_storage_settings_service.patch(StorageSettingsPatchRequest(
                    dirs=dict(snapshot.dirs), extra_local_entries=entries,
                    local_library_names=names, local_library_order=order,
                    expected_version=expected_version,
                ))
            index_payload = {key: value for key, value in body.items() if key != "register_root"}
            index_payload["roots"] = [source_id]
            accepted = index_jobs.service().submit("reindex", index_payload, actor, idempotency_key)
            return JSONResponse({**accepted, "registered_root": {"id": source_id, "name": source_name}},
                                status_code=202)
        return JSONResponse(index_jobs.service().submit("reindex", body, actor, idempotency_key), status_code=202)
    return repo.reindex(_version(_payload(payload)))


@router.get("/scan-schedule", summary="读取定时增量扫描配置", status_code=status.HTTP_200_OK)
def get_scan_schedule(
    authorization: Optional[str] = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    _read_auth(authorization, x_user_role)
    return index_jobs.scan_schedule_snapshot()


@router.put("/scan-schedule", summary="更新定时增量扫描配置", status_code=status.HTTP_200_OK)
def put_scan_schedule(
    payload: Optional[Dict[str, Any]] = Body(None),
    authorization: Optional[str] = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    _edit_auth(authorization, x_user_role)
    return index_jobs.update_scan_schedule(_payload(payload))


_LOGGER = logging.getLogger(__name__)
_ROOT_ALIAS_CONFIRM_LOCK = threading.RLock()


def _resolve_root_identity_for_path(raw_path: str) -> Optional[tuple[str, str, bool]]:
    """为任意历史/活跃来源路径解析其真实归属物理根 (root_id, canonical_relpath, root_active)。

    严禁用子目录路径自身生成顶层 root_id；若未命中任何已登记允许根/历史物理根则返回 None。
    """
    text = str(raw_path or "").strip()
    if not text:
        return None
    try:
        normalized = storage.normalize_directory_path(text)
    except CleanroomException:
        return None

    try:
        root, prefix = storage.resolve_asset_registration_root(normalized)
        canonical = storage.canonical_relpath(prefix) if prefix else ""
        return storage.root_identity_id(root), canonical, True
    except CleanroomException:
        pass

    target_path = Path(normalized)
    try:
        resolved_target = target_path.resolve(strict=False)
    except (OSError, RuntimeError, ValueError):
        resolved_target = target_path

    matches: list[tuple[int, str, str, bool]] = []
    for root_rec in storage.storage_roots(allow_removed=True):
        rid = str(root_rec.get("root_id") or "").strip()
        if not rid:
            continue
        is_active = bool(root_rec.get("active"))
        candidates = [str(root_rec.get("path") or ""), *(str(a) for a in (root_rec.get("aliases") or []))]
        for raw_root in candidates:
            if not raw_root:
                continue
            try:
                norm_root = storage.normalize_directory_path(raw_root)
            except CleanroomException:
                continue
            root_path = Path(norm_root)
            rel_obj = None
            for cand_t, cand_r in ((target_path, root_path), (resolved_target, root_path.resolve(strict=False))):
                try:
                    rel_obj = cand_t.relative_to(cand_r)
                    break
                except (OSError, RuntimeError, ValueError):
                    continue
            if rel_obj is None:
                # 兼容 Windows 大小写/分隔符差异
                try:
                    t_key = storage.directory_path_key(normalized)
                    r_key = storage.directory_path_key(norm_root)
                    if t_key == r_key:
                        rel_str = ""
                    else:
                        sep = "\\" if "\\" in r_key else "/"
                        prefix_key = r_key.rstrip("\\/") + sep
                        if t_key.startswith(prefix_key):
                            rel_raw = normalized[len(norm_root.rstrip("\\/")) :].lstrip("\\/")
                            rel_str = storage.canonical_relpath(rel_raw.replace("\\", "/")) if rel_raw else ""
                        else:
                            continue
                except CleanroomException:
                    continue
            else:
                rel_posix = "" if str(rel_obj) == "." else rel_obj.as_posix()
                try:
                    rel_str = storage.canonical_relpath(rel_posix) if rel_posix else ""
                except CleanroomException:
                    continue
            matches.append((len(root_path.parts), rid, rel_str, is_active))
    if not matches:
        return None
    _depth, rid, rel_str, is_active = max(matches, key=lambda item: item[0])
    return rid, rel_str, is_active


def _root_alias_candidate(
    path: Path,
    source: Dict[str, Any],
    bound: Any,
    *,
    root_status: str = "active",
    extra_known_paths: Optional[List[str]] = None,
) -> Optional[Dict[str, Any]]:
    """为已登记（活跃或历史 removed）且经物理等价核验的来源生成别名候选。"""
    source_id = str(source.get("id") or "").strip()
    if not source_id:
        return None
    known_paths = [str(source.get("path") or "")]
    if isinstance(bound, dict) and isinstance(bound.get("aliases"), list):
        known_paths.extend(str(value) for value in bound["aliases"] if value)
    if extra_known_paths:
        known_paths.extend(str(value) for value in extra_known_paths if value)
    same_source = False
    path_text = str(path)
    for raw_known in known_paths:
        if not raw_known:
            continue
        if storage.paths_physically_equivalent(path_text, raw_known):
            same_source = True
            break
        try:
            known_path = Path(storage.normalize_directory_path(raw_known)).resolve(strict=True)
            if os.path.samefile(path, known_path):
                same_source = True
                break
        except (OSError, RuntimeError, ValueError, CleanroomException):
            continue
    if not same_source:
        return None
    root_id = str(source.get("root_id") or "").strip()
    if not root_id and isinstance(bound, dict):
        root_id = str(bound.get("root_id") or "").strip()
    has_explicit_relpath = "canonical_relpath" in source and source.get("canonical_relpath") is not None
    if has_explicit_relpath:
        canonical_relpath = str(source.get("canonical_relpath") or "")
    elif isinstance(bound, dict) and bound.get("canonical_relpath") is not None:
        canonical_relpath = str(bound.get("canonical_relpath") or "")
    else:
        canonical_relpath = ""
    if not root_id:
        resolved = _resolve_root_identity_for_path(str(source.get("path") or ""))
        if resolved is None:
            return None
        root_id, canonical_relpath, _ = resolved
    return {
        "storage_root_id": source_id,
        "name": str(source.get("name") or source_id),
        "root_id": root_id,
        "canonical_relpath": canonical_relpath,
        "root_status": root_status,
        "asset_count": repo.count_assets_for_storage_root(source_id, root_id),
    }


def _collect_removed_root_sources(registry_state: Dict[str, Any]) -> List[Dict[str, Any]]:
    """收集历史已移除（active=False）物理根与 removed_extra_local_entries 对应的候选来源。"""
    purging_roots = registry_state.get("purging_roots") or {}
    purging_ids = {str(k) for k in purging_roots} if isinstance(purging_roots, dict) else set()
    state_aliases = registry_state.get("root_aliases") or {}
    removed_libs = default_storage_settings_service.list_removed_local_libraries()
    active_ids = {
        str(item.get("id") or "")
        for item in default_storage_settings_service.get_snapshot().local_libraries
    }
    all_roots_by_id = {
        str(item.get("root_id") or ""): item
        for item in storage.storage_roots(allow_removed=True)
        if str(item.get("root_id") or "")
    }

    sources: List[Dict[str, Any]] = []
    consumed_lib_ids: set[str] = set()

    for root_rec in storage.storage_roots(allow_removed=True):
        if root_rec.get("active"):
            continue
        rid = str(root_rec.get("root_id") or "").strip()
        rpath = str(root_rec.get("path") or "").strip()
        if not rid or not rpath or rid in purging_ids:
            continue
        raliases = [str(item) for item in (root_rec.get("aliases") or []) if str(item).strip()]
        root_keys = set()
        for raw in [rpath, *raliases]:
            try:
                root_keys.add(storage.directory_path_key(raw))
            except CleanroomException:
                continue

        matched_lib = None
        for lib in removed_libs:
            lid = str(lib.get("id") or "")
            lpath = str(lib.get("path") or "")
            bound = state_aliases.get(lid) if isinstance(state_aliases, dict) else None
            bound_rid = str(bound.get("root_id") or "") if isinstance(bound, dict) else ""
            if lid == rid or (bound_rid == rid and not str((bound or {}).get("canonical_relpath") or "")):
                matched_lib = lib
                break
            if lpath:
                try:
                    if storage.directory_path_key(lpath) in root_keys:
                        matched_lib = lib
                        break
                except CleanroomException:
                    pass

        if matched_lib is None and isinstance(state_aliases, dict):
            for sid, bound in state_aliases.items():
                if (
                    isinstance(bound, dict)
                    and str(bound.get("root_id") or "") == rid
                    and not str(bound.get("canonical_relpath") or "")
                    and sid not in active_ids
                ):
                    matched_lib = {"id": sid, "name": Path(rpath).name or sid, "path": rpath}
                    break

        if matched_lib is not None:
            sid = str(matched_lib.get("id") or rid).strip()
            sname = str(matched_lib.get("name") or Path(rpath).name or sid).strip()
            spath = str(matched_lib.get("path") or rpath).strip()
            consumed_lib_ids.add(sid)
        else:
            # 兜底：早期历史 removed 根仅存在于 allowed_roots.json，无 removed_extra_local_entries
            sid = rid
            sname = Path(rpath).name or rid
            spath = rpath

        sources.append(
            {
                "id": sid,
                "name": sname,
                "path": spath,
                "root_id": rid,
                "canonical_relpath": "",
                "root_active": False,
                "extra_known_paths": [rpath, *raliases],
            }
        )

    for lib in removed_libs:
        sid = str(lib.get("id") or "").strip()
        spath = str(lib.get("path") or "").strip()
        if not sid or not spath or sid in consumed_lib_ids or sid in active_ids or sid in purging_ids:
            continue
        bound = state_aliases.get(sid) if isinstance(state_aliases, dict) else None
        resolved = _resolve_root_identity_for_path(spath)
        if resolved is not None:
            rid, relpath, root_active = resolved
        elif isinstance(bound, dict) and str(bound.get("root_id") or "").strip():
            rid = str(bound.get("root_id") or "").strip()
            if rid not in all_roots_by_id:
                continue
            relpath = str(bound.get("canonical_relpath") or "")
            root_active = bool(all_roots_by_id[rid].get("active"))
        else:
            # 找不到任何真实归属允许根，绝不伪造子目录为顶层 root_id
            continue
        if rid in purging_ids:
            continue
        sources.append(
            {
                "id": sid,
                "name": str(lib.get("name") or Path(spath).name or sid),
                "path": spath,
                "root_id": rid,
                "canonical_relpath": relpath,
                "root_active": root_active,
                "extra_known_paths": [],
            }
        )

    return sources


def _root_alias_path(raw_path: Any) -> tuple[str, Path, str, str]:
    if not isinstance(raw_path, str) or not raw_path.strip():
        raise CleanroomException(400, "INVALID_PATH", "路径参数不合法")
    rejection = storage.describe_resource_folder_rejection(raw_path)
    if rejection:
        raise CleanroomException(403, "RESOURCE_FOLDER_NOT_PERMITTED", rejection)
    normalized = storage.normalize_directory_path(raw_path)
    normalized_rejection = storage.describe_resource_folder_rejection(normalized)
    if normalized_rejection:
        raise CleanroomException(403, "RESOURCE_FOLDER_NOT_PERMITTED", normalized_rejection)
    try:
        path = Path(normalized).resolve(strict=True)
    except (OSError, RuntimeError, ValueError):
        raise CleanroomException(400, "INVALID_PATH", "目录不存在或不可访问") from None
    if not path.is_dir():
        raise CleanroomException(400, "INVALID_PATH", "目录不存在或不可访问")
    try:
        root, prefix = storage.resolve_asset_registration_root(normalized)
    except CleanroomException as exc:
        if exc.code not in ("PATH_OUTSIDE_ALLOWED_ROOTS", "LOCAL_FILE_ACCESS_NOT_ADMITTED"):
            raise
        # 外部 alias 仅在后续与已准入来源通过物理等价验证后才可建议/绑定；
        # 不把候选路径本身加入允许根或用于文件读取。
        return normalized, path, "", ""
    canonical = storage.canonical_relpath(prefix) if prefix else ""
    return normalized, path, storage.root_identity_id(root), canonical


@router.post("/root-aliases/suggestions", summary="建议已登记素材来源的路径别名")
def suggest_root_aliases(
    payload: Optional[Dict[str, Any]] = Body(None),
    authorization: Optional[str] = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    actor = _edit_auth(authorization, x_user_role)
    is_admin = str(getattr(actor, "role", "") or "").lower() == "admin"
    normalized, path, candidate_root_id, _canonical = _root_alias_path(
        _payload(payload).get("path")
    )
    registry_state = repo.state().read()
    state_aliases = registry_state.get("root_aliases", {})
    candidates: List[Dict[str, Any]] = []
    seen_storage_ids: set[str] = set()

    for source in default_storage_settings_service.get_snapshot().local_libraries:
        source_id = str(source.get("id") or "")
        candidate = _root_alias_candidate(
            path, source, state_aliases.get(source_id, {}), root_status="active"
        )
        if candidate and candidate["storage_root_id"] not in seen_storage_ids:
            seen_storage_ids.add(candidate["storage_root_id"])
            candidates.append(candidate)

    # 非管理员无权探测/恢复不在当前允许根目录内的历史 removed 根（与 _require_storage_admin 口径一致）
    if is_admin or candidate_root_id:
        for removed_source in _collect_removed_root_sources(registry_state):
            source_id = str(removed_source.get("id") or "")
            if source_id in seen_storage_ids:
                continue
            candidate = _root_alias_candidate(
                path,
                removed_source,
                state_aliases.get(source_id, {}),
                root_status="removed",
                extra_known_paths=removed_source.get("extra_known_paths"),
            )
            if candidate and candidate["storage_root_id"] not in seen_storage_ids:
                seen_storage_ids.add(candidate["storage_root_id"])
                candidates.append(candidate)

    if not candidates and not candidate_root_id and not is_admin:
        raise CleanroomException(
            403, "PATH_OUTSIDE_ALLOWED_ROOTS", "目标路径不在允许根目录内"
        )
    return {
        "path": normalized,
        "candidates": candidates,
        "revision": registry_state["revision"],
    }


@router.post("/root-aliases/confirm", summary="确认素材来源路径别名")
def confirm_root_alias(
    payload: Optional[Dict[str, Any]] = Body(None),
    authorization: Optional[str] = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    actor = _edit_auth(authorization, x_user_role)
    is_admin = str(getattr(actor, "role", "") or "").lower() == "admin"
    body = _payload(payload)
    expected_version = _version(body, required=True)
    normalized, path, candidate_root_id, _ = _root_alias_path(
        body.get("path")
    )
    source_id = str(body.get("storage_root_id") or "").strip()

    with _ROOT_ALIAS_CONFIRM_LOCK:
        registry_state = repo.state().read()
        state_aliases = registry_state.get("root_aliases", {})

        root_status = "active"
        root_active = True
        extra_known_paths: Optional[List[str]] = None
        source = next(
            (
                item
                for item in default_storage_settings_service.get_snapshot().local_libraries
                if str(item.get("id") or "") == source_id
            ),
            None,
        )
        if source is None:
            removed_source = next(
                (
                    item
                    for item in _collect_removed_root_sources(registry_state)
                    if str(item.get("id") or "") == source_id or str(item.get("root_id") or "") == source_id
                ),
                None,
            )
            if removed_source is not None:
                source = removed_source
                source_id = str(removed_source.get("id") or source_id)
                root_status = "removed"
                root_active = bool(removed_source.get("root_active"))
                extra_known_paths = removed_source.get("extra_known_paths")

        if source is None:
            raise CleanroomException(404, "ROOT_NOT_FOUND", "素材来源根不存在")

        # M1 安全红线：恢复历史 removed 根或改写 allowed_roots.json 仅限管理员
        if root_status == "removed" and not is_admin:
            raise CleanroomException(403, "FORBIDDEN", "仅管理员可恢复已移除的素材来源根")

        candidate = _root_alias_candidate(
            path,
            source,
            state_aliases.get(source_id, {}),
            root_status=root_status,
            extra_known_paths=extra_known_paths,
        )
        if candidate is None:
            if not candidate_root_id:
                raise CleanroomException(
                    403, "PATH_OUTSIDE_ALLOWED_ROOTS", "目标路径不在允许根目录内"
                )
            raise CleanroomException(409, "ROOT_ALIAS_MISMATCH", "该路径未指向所选的已登记来源")

        bound_root_id = candidate["root_id"] or candidate_root_id
        bound_relpath = candidate["canonical_relpath"]

        # 确认是否需要修改 allowed_roots.json：
        # 1) removed 物理根需恢复 active=True（非子目录时同时追加物理根别名）
        # 2) active 顶层持久根（无子目录前缀）在管理员确认时补充物理根别名
        all_roots = {
            str(item.get("root_id") or ""): item
            for item in storage.storage_roots(allow_removed=True)
            if str(item.get("root_id") or "")
        }
        root_rec = all_roots.get(bound_root_id)
        if root_rec is None:
            raise CleanroomException(404, "ROOT_NOT_FOUND", "归属允许根不存在")
        root_is_persistent = root_rec.get("source") == "persistent"
        root_currently_active = bool(root_rec.get("active"))
        needs_allowed_roots_write = bool(
            root_is_persistent and (not root_currently_active or (not bound_relpath and is_admin))
        )
        if (not root_currently_active) and not is_admin:
            raise CleanroomException(403, "FORBIDDEN", "仅管理员可恢复已移除的允许根目录")
        if (not bound_relpath) and (not candidate_root_id) and (not is_admin) and root_is_persistent:
            raise CleanroomException(403, "FORBIDDEN", "仅管理员可为允许根目录绑定外部路径别名")

        # 写盘前先在互斥锁内对注册表真源执行 CAS 预检，避免过期请求触发允许根/设置写盘
        repo._cas(registry_state, expected_version, required=True)

        allowed_token: Optional[Dict[str, Any]] = None
        settings_token: Optional[Dict[str, Any]] = None
        actual_source_id = source_id
        actual_name = str(source.get("name") or source_id)

        try:
            # Step 1：写 allowed_roots.json
            if needs_allowed_roots_write:
                allowed_token = default_storage_allowed_roots_service.restore_and_bind_alias(
                    bound_root_id,
                    normalized,
                    bind_alias=not bool(bound_relpath),
                )

            # Step 2：若为 removed 来源，精确恢复 storage_settings.json 中该条记录（或兜底重建）
            if root_status == "removed":
                settings_token = default_storage_settings_service.restore_or_recreate_removed_entry(
                    source_id=source_id,
                    root_id=bound_root_id,
                    name=actual_name,
                    primary_path=str(source.get("path") or normalized),
                    alias_path=normalized,
                )
                actual_source_id = str(settings_token.get("source_id") or source_id)
                actual_name = str(settings_token.get("name") or actual_name)

            # 回读校验：归属物理根必须在当前活跃允许根中真实存在
            active_root_ids = {
                str(item.get("root_id") or "")
                for item in storage.storage_roots(allow_removed=False)
                if item.get("active")
            }
            if bound_root_id not in active_root_ids:
                raise CleanroomException(
                    500, "ALLOWED_ROOT_RESTORE_INCONSISTENT", "允许根未处于活跃状态，已中止别名绑定"
                )

            # Step 3：CAS 写资产注册表 root_aliases（保留全部既有 asset_id）
            def bind(raw: Dict[str, Any]) -> Dict[str, Any]:
                repo._cas(raw, expected_version, required=True)
                aliases = raw.setdefault("root_aliases", {})
                record = aliases.get(actual_source_id)
                if not isinstance(record, dict):
                    record = {
                        "root_id": bound_root_id,
                        "canonical_relpath": bound_relpath,
                        "aliases": [],
                    }
                    aliases[actual_source_id] = record
                elif record.get("root_id") != bound_root_id:
                    raise CleanroomException(409, "ROOT_ALIAS_IDENTITY_CONFLICT", "素材来源根身份已改变")
                values = record.setdefault("aliases", [])
                if normalized not in values:
                    values.append(normalized)
                    record["canonical_relpath"] = bound_relpath
                    repo._bump(raw)
                elif root_status == "removed":
                    repo._bump(raw)
                return {
                    "bound": True,
                    "restored": root_status == "removed",
                    "storage_root_id": actual_source_id,
                    "name": actual_name,
                    "path": normalized,
                    "root_id": bound_root_id,
                    "canonical_relpath": bound_relpath,
                    "root_status": "active",
                    "revision": raw["revision"],
                }

            result = repo.state().mutate(bind)
        except Exception as primary_exc:
            rollback_errors: List[str] = []
            if settings_token is not None:
                try:
                    default_storage_settings_service.rollback_restored_entry(settings_token)
                except Exception as rb_exc:
                    _LOGGER.exception("QIN-789 storage_settings 回滚失败")
                    rollback_errors.append(f"storage_settings: {rb_exc}")
            if allowed_token is not None:
                try:
                    default_storage_allowed_roots_service.rollback_restore_and_bind_alias(allowed_token)
                except Exception as rb_exc:
                    _LOGGER.exception("QIN-789 allowed_roots 回滚失败")
                    rollback_errors.append(f"allowed_roots: {rb_exc}")
            repo.invalidate_removed_roots_cache()
            index_jobs.invalidate_root_facets_cache()
            if rollback_errors:
                raise CleanroomException(
                    500,
                    "ROOT_ALIAS_ROLLBACK_FAILED",
                    f"别名恢复/绑定失败且回滚未完全成功：{'; '.join(rollback_errors)}",
                ) from primary_exc
            raise

        repo.invalidate_removed_roots_cache()
        index_jobs.invalidate_root_facets_cache()
        return result


# ---------------------------------------------------------------------------
# 配置：偏好 / 能力开关 / 索引自动化
# ---------------------------------------------------------------------------


@router.patch("/preferences/team", summary="更新团队素材偏好", status_code=status.HTTP_200_OK)
def update_team_preferences(
    payload: Optional[Dict[str, Any]] = Body(None),
    authorization: Optional[str] = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    _edit_auth(authorization, x_user_role)
    return repo.update_team_preferences(_payload(payload))


@router.patch("/settings/features/{feature_id}", summary="更新素材能力开关", status_code=status.HTTP_200_OK)
def update_registry_feature(
    feature_id: str,
    payload: Optional[Dict[str, Any]] = Body(None),
    authorization: Optional[str] = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    _edit_auth(authorization, x_user_role)
    body = _payload(payload)
    result = repo.update_feature(feature_id, bool(body.get("enabled")))
    snapshot = repo.features_snapshot()
    feature = {"id": feature_id, "name": FEATURE_NAMES.get(feature_id, feature_id),
               "enabled": result["enabled"], "data_status": DATA_STATUS_OK}
    return {**result, "feature": feature,
            "features": [{"id": key, "name": FEATURE_NAMES.get(key, key), "enabled": bool(value)}
                         for key, value in snapshot["features"].items()]}


@router.patch("/settings/index-automation", summary="更新索引自动化配置", status_code=status.HTTP_200_OK)
def update_index_automation(
    payload: Optional[Dict[str, Any]] = Body(None),
    authorization: Optional[str] = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    _edit_auth(authorization, x_user_role)
    body = _payload(payload)
    interval = body.get("interval_minutes")
    return repo.update_index_automation(
        None if body.get("enabled") is None else bool(body.get("enabled")),
        None if interval is None else int(interval), _version(body))


# ---------------------------------------------------------------------------
# 预设 / 目录模板
# ---------------------------------------------------------------------------


@router.post("/presets", summary="创建素材预设", status_code=status.HTTP_200_OK)
def create_registry_preset(
    payload: Optional[Dict[str, Any]] = Body(None),
    authorization: Optional[str] = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    _edit_auth(authorization, x_user_role)
    body = _payload(payload)
    result = repo.create_preset(str(body.get("name") or ""), body.get("definition") or body.get("payload") or {},
                                _version(body))
    preset = dict(result["preset"])
    preset["id"] = preset["preset_id"]
    return {**result, "preset": preset}


@router.delete("/presets/{preset_id}", summary="删除素材预设", status_code=status.HTTP_200_OK)
def delete_registry_preset(
    preset_id: str,
    authorization: Optional[str] = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    _edit_auth(authorization, x_user_role)
    return repo.delete_preset(preset_id)


@router.post("/project-directory-templates", summary="创建项目目录模板", status_code=status.HTTP_200_OK)
def create_directory_template(
    payload: Optional[Dict[str, Any]] = Body(None),
    authorization: Optional[str] = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    _edit_auth(authorization, x_user_role)
    body = _payload(payload)
    result = repo.create_directory_template(body)
    return {**result, "template": _template_view(result["template"], body)}


@router.patch("/project-directory-templates/{template_id}", summary="更新项目目录模板", status_code=status.HTTP_200_OK)
def update_directory_template(
    template_id: str,
    payload: Optional[Dict[str, Any]] = Body(None),
    authorization: Optional[str] = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    _edit_auth(authorization, x_user_role)
    body = _payload(payload)
    result = repo.update_directory_template(template_id, body)
    return {**result, "template": _template_view(result["template"], body)}


@router.post("/project-directory-templates/{template_id}/archive", summary="归档项目目录模板", status_code=status.HTTP_200_OK)
def archive_directory_template(
    template_id: str,
    payload: Optional[Dict[str, Any]] = Body(None),
    authorization: Optional[str] = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    _edit_auth(authorization, x_user_role)
    body = _payload(payload)
    result = repo.archive_directory_template(template_id, body.get("archived", True), body.get("expected_version"))
    return {**result, "template": _template_view(result["template"], body)}


@router.post("/project-directory-templates/{template_id}/default", summary="设为默认目录模板", status_code=status.HTTP_200_OK)
def set_default_directory_template(
    template_id: str,
    payload: Optional[Dict[str, Any]] = Body(None),
    authorization: Optional[str] = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    _edit_auth(authorization, x_user_role)
    body = _payload(payload)
    result = repo.set_default_directory_template(template_id, body.get("expected_version"))
    return {**result, "template": _template_view(result["template"], body)}


def _template_view(record: Dict[str, Any], request_body: Dict[str, Any]) -> Dict[str, Any]:
    """目录模板对外视图：补齐前端使用的字段名，不改变落盘结构。"""
    view = dict(record)
    view["id"] = record["template_id"]
    folders = list(record.get("folders") or [])
    view["directory_tree"] = folders
    view["folder_count"] = len(folders)
    view["is_archived"] = bool(record.get("archived"))
    view["version"] = int(record.get("version", 1))
    view["slot_mapping"] = record.get("slot_mapping") or {}
    view["usage_count"] = int(record.get("usage_count") or 0)
    return view

# ---------------------------------------------------------------------------
# 项目实体 / 项目门 / 项目回收
# ---------------------------------------------------------------------------


@router.post("/projects/{project_id}/entities", summary="创建项目实体", status_code=status.HTTP_200_OK)
def create_project_entity(
    project_id: str,
    payload: Optional[Dict[str, Any]] = Body(None),
    authorization: Optional[str] = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    context = _read_auth(authorization, x_user_role)
    require_project_write_context(project_id, context)
    body = _payload(payload)
    result = repo.create_project_entity(project_id, str(body.get("name") or ""),
                                        str(body.get("entity_type") or "generic"), body)
    return {**result, "entity": _entity_view(result["entity"])}


@router.patch("/project-entities/{entity_id}", summary="更新项目实体", status_code=status.HTTP_200_OK)
def update_project_entity(
    entity_id: str,
    payload: Optional[Dict[str, Any]] = Body(None),
    authorization: Optional[str] = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    _edit_auth(authorization, x_user_role)
    body = _payload(payload)
    if body.get("state") is not None and body.get("status") is None:
        body["status"] = body["state"]
    result = repo.update_project_entity(entity_id, body)
    return {**result, "entity": _entity_view(result["entity"])}


@router.post("/projects/{project_id}/assets", summary="关联项目素材", status_code=status.HTTP_200_OK)
def link_project_assets(
    project_id: str,
    payload: Optional[Dict[str, Any]] = Body(None),
    authorization: Optional[str] = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    context = _read_auth(authorization, x_user_role)
    require_project_write_context(project_id, context)
    body = _payload(payload)
    asset_ids = _ids(body) or ([str(body["asset_id"])] if body.get("asset_id") else [])
    if not asset_ids:
        raise CleanroomException(400, "INVALID_REQUEST", "缺少 asset_ids")
    result = repo.link_project_assets(project_id, asset_ids, body)
    return {**result, "assets": repo.assets_snapshot(asset_ids)}


@router.get("/projects/{project_id}/gates", summary="按权限发现项目阶段门", status_code=status.HTTP_200_OK)
def list_project_gates(
    project_id: str,
    authorization: Optional[str] = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    """owner与治理角色可读；其他已认证主体只得到空集合，不泄露门或owner。"""
    context = _read_auth(authorization, x_user_role)
    gates = repo.project_gates(
        project_id,
        owner_key=owner_key_for_context(context),
        role=context.role,
    )["gates"]
    return {"project_id": project_id, "gates": gates, "data_status": DATA_STATUS_OK}


@router.get("/project-gates/{gate_id}", summary="读取项目阶段门", status_code=status.HTTP_200_OK)
def get_project_gate(
    gate_id: str,
    authorization: Optional[str] = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    """详情对无权主体隐藏为同一404。"""
    context = _read_auth(authorization, x_user_role)
    result = repo.get_project_gate(
        gate_id,
        owner_key=owner_key_for_context(context),
        role=context.role,
    )
    return {"gate": result["gate"], "data_status": DATA_STATUS_OK}


@router.patch("/project-gates/{gate_id}", summary="更新项目门", status_code=status.HTTP_200_OK)
def update_project_gate(
    gate_id: str,
    payload: Optional[Dict[str, Any]] = Body(None),
    authorization: Optional[str] = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    """owner或治理角色按门自身版本执行状态迁移；项目生命周期屏障在域锁内校验。"""
    context = _read_auth(authorization, x_user_role)
    project_id = default_projects_service.project_id_for_gate(gate_id)
    require_project_write_context(project_id, context)
    body = _payload(payload)
    if body.get("status") is not None and body.get("state") is None:
        body["state"] = body["status"]
    result = repo.update_project_gate(
        gate_id,
        body,
        owner_key=owner_key_for_context(context),
        role=context.role,
    )
    return {"gate": result["gate"], "data_status": DATA_STATUS_OK}

@router.post("/project-recycle/{project_id}/restore", summary="恢复回收站项目（CAS）", status_code=status.HTTP_200_OK)
def restore_project_recycle(
    project_id: str,
    payload: Optional[Dict[str, Any]] = Body(None),
    authorization: Optional[str] = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    """治理权限下接入项目中心恢复状态机，未知项目404、过期版本409。"""
    _governance_auth(authorization, x_user_role)
    result = repo.restore_project_recycle(project_id, _payload(payload).get("expected_version"))
    return {
        **result,
        "closure_status": "closed",
        "blocker": None,
        "recovery": {
            "operation": "restore",
            "recycle_entry_id": None,
            "state": "completed",
            "preserved_subjects": [{"project_id": project_id}],
            "failed_scopes": [],
            "idempotency_key": f"restore:project:{project_id}",
            "occurred_at": _closure_now(),
        },
        "next_action": None,
    }


@router.post("/recycle-bin/{entry_id}/restore", summary="恢复回收站条目", status_code=status.HTTP_200_OK)
def restore_recycle_entry(
    entry_id: str,
    payload: Optional[Dict[str, Any]] = Body(None),
    authorization: Optional[str] = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    context = _governance_auth(authorization, x_user_role)
    asset_id, version_id = _recycle_asset_subject(entry_id)
    body = _payload(payload)
    if body.get("resolution") not in (None, "reject", "suffix"):
        raise CleanroomException(400, "INVALID_REQUEST", "恢复策略不合法")
    resolution = str(body.get("resolution") or "reject")
    from gw.asset_registry import lifecycle
    result = lifecycle.restore_asset_files(
        entry_id,
        resolution,
        context,
        _version(body, required=True),
    )
    return _asset_closure_projection(
        result,
        asset_id=asset_id or result.get("asset_id"),
        version_id=version_id,
        operation="restore",
        closure_status="closed",
        next_action=None,
    )


def _entity_view(record: Dict[str, Any]) -> Dict[str, Any]:
    view = dict(record)
    view["id"] = record["entity_id"]
    view["status"] = record.get("status") or record.get("state") or "pending"
    view["code"] = record.get("code") or record["entity_id"]
    return view


# ---------------------------------------------------------------------------
# 远程素材 / 工作区任务
# ---------------------------------------------------------------------------


@router.post("/remote-assets", summary="登记远程素材", status_code=status.HTTP_200_OK)
def create_remote_asset(
    payload: Optional[Dict[str, Any]] = Body(None),
    authorization: Optional[str] = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    _edit_auth(authorization, x_user_role)
    body = _payload(payload)
    url = str(body.get("url") or "").strip()
    if not url:
        raise CleanroomException(400, "INVALID_REQUEST", "缺少 url")
    result = repo.create_remote_asset(url, str(body.get("name") or ""), _version(body))
    record = dict(result["remote_asset"])
    record["id"] = record["asset_id"]
    record["kind"] = str(body.get("kind") or "remote")
    return {**result, "remote_asset": record, "assets": [record]}


@router.delete("/remote-assets/{asset_id}", summary="删除远程素材", status_code=status.HTTP_200_OK)
def delete_remote_asset(
    asset_id: str,
    authorization: Optional[str] = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    _edit_auth(authorization, x_user_role)
    return repo.delete_remote_asset(asset_id)


@router.post("/workspace-jobs/{job_id}/{action}", summary="操作工作区任务", status_code=status.HTTP_200_OK)
def operate_workspace_job(
    job_id: str,
    action: str,
    payload: Optional[Dict[str, Any]] = Body(None),
    authorization: Optional[str] = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    if job_id.startswith(dedup_confirm.JOB_ID_PREFIX):
        if action not in dedup_confirm.ACTIONS:
            raise CleanroomException(400, "INVALID_ACTION", "不支持的任务操作")
        actor = _edit_auth(authorization, x_user_role)
        return dedup_confirm.service().operate(job_id, action, _payload(payload), actor)
    if action not in index_jobs.ACTIONS:
        raise CleanroomException(400, "INVALID_ACTION", "不支持的任务操作")
    actor = _read_auth(authorization, x_user_role)
    job = index_jobs.service().store.read()["jobs"].get(job_id)
    if not job:
        raise CleanroomException(404, "WORKSPACE_JOB_NOT_FOUND", "工作区任务不存在")
    if job.get("project_id"):
        require_project_write_context(job["project_id"], actor)
    else:
        _edit_auth(authorization, x_user_role)
    return index_jobs.service().operate(job_id, action, _payload(payload), actor)


# ---------------------------------------------------------------------------
# C4-AC5 未归属收件箱
# ---------------------------------------------------------------------------


unassigned_router = APIRouter(prefix="/api/assets", tags=["asset-registry"],
                              dependencies=[Depends(asset_request_scope)])

_jxl_transcode_service_lock = threading.Lock()
_jxl_transcode_service_root: str | None = None
_jxl_transcode_service: jxl_tool.JxlLosslessTranscodeService | None = None


def _jxl_transcode_jobs() -> jxl_tool.JxlLosslessTranscodeService:
    """为当前数据根目录惰性创建单实例转码任务服务。"""
    global _jxl_transcode_service_root, _jxl_transcode_service
    root = str(storage.data_root().resolve())
    with _jxl_transcode_service_lock:
        if _jxl_transcode_service is None or _jxl_transcode_service_root != root:
            _jxl_transcode_service = jxl_tool.JxlLosslessTranscodeService(
                repo.media_file, repo.record_jxl_lossless_transcodes
            )
            _jxl_transcode_service_root = root
        return _jxl_transcode_service


def _scan_jxl_transcode_assets() -> tuple[dict[str, Any], list[dict[str, Any]]]:
    """只扫描可见、登记且可读取的本机 JPEG 素材，不返回物理路径。"""
    raw = repo.state().read()
    registered_count = 0
    available_count = 0
    pending: list[dict[str, Any]] = []
    pending_bytes = 0
    for asset_id, record in raw.get("assets", {}).items():
        if not isinstance(record, dict) or record.get("archived") or not repo._visible(record):
            continue
        display_path = str(record.get("display_path") or "")
        if not display_path:
            versions = raw.get("image_versions", {}).get(asset_id, {})
            ordered_versions = sorted(
                (value for value in versions.values() if isinstance(value, dict)),
                key=lambda value: str(value.get("version_id") or ""),
                reverse=True,
            )
            display_path = next(
                (str(value.get("display_path") or "") for value in ordered_versions if value.get("display_path")),
                "",
            )
        if Path(display_path).suffix.lower() not in {".jpg", ".jpeg"}:
            continue
        registered_count += 1
        try:
            source = repo.media_file(str(asset_id))
            if source is None or not source.is_file():
                continue
            source_stat = source.stat()
        except (CleanroomException, OSError):
            continue
        available_count += 1
        metadata = record.get("metadata") if isinstance(record.get("metadata"), dict) else {}
        previous = metadata.get("jxl_lossless_transcode")
        completed = False
        if isinstance(previous, dict) and previous.get("verified") is True:
            output_relative = str(previous.get("output") or "")
            if output_relative.startswith("media_output/jxl-lossless/") and output_relative.lower().endswith(".jxl"):
                try:
                    output = storage.resolve_output_path(output_relative, must_exist=True)
                    output_stat = output.stat()
                    completed = (
                        int(previous.get("source_size_bytes", -1)) == source_stat.st_size
                        and int(previous.get("source_mtime_ns", -1)) == source_stat.st_mtime_ns
                        and int(previous.get("output_size_bytes", -1)) == output_stat.st_size
                        and output_stat.st_size > 0
                    )
                except (CleanroomException, OSError, TypeError, ValueError):
                    completed = False
        if completed:
            continue
        size_bytes = int(source_stat.st_size)
        pending_bytes += size_bytes
        pending.append(
            {
                "asset_id": str(asset_id),
                "expected_version": int(record.get("version", 1)),
                "source_size_bytes": size_bytes,
                "source_mtime_ns": int(source_stat.st_mtime_ns),
            }
        )
    return (
        {
            "jpeg_assets": registered_count,
            "available_count": available_count,
            "unavailable_count": registered_count - available_count,
            "pending_count": len(pending),
            "pending_bytes": pending_bytes,
            "estimated_savings_min_bytes": pending_bytes // 5,
            "estimated_savings_max_bytes": pending_bytes // 4,
            "originals_retained": True,
            "data_status": "ok",
            "data_gaps": [],
        },
        pending,
    )


@unassigned_router.get(
    "/transcode-jpeg-lossless/scan",
    summary="扫描待无损转码 JPEG 素材",
    status_code=status.HTTP_200_OK,
)
def scan_jxl_lossless_transcodes(
    authorization: Optional[str] = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    context = _read_auth(authorization, x_user_role)
    scan, _ = _scan_jxl_transcode_assets()
    jobs = _jxl_transcode_jobs()
    return {
        **scan,
        "tool_status": jxl_tool.detect_tools(),
        "active_job": jobs.active_for_owner(asset_owner_key(context)),
    }


@unassigned_router.post(
    "/transcode-jpeg-lossless",
    summary="提交 JPEG XL 无损转码任务",
    status_code=status.HTTP_202_ACCEPTED,
)
async def submit_jxl_lossless_transcodes(
    request: Request,
    authorization: Optional[str] = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    context = _edit_auth(authorization, x_user_role)
    jxl_tool._require_tools()
    body = await _json_body(request)
    _, candidates = _scan_jxl_transcode_assets()
    requested_ids = set(_ids(body))
    if requested_ids:
        candidate_ids = {item["asset_id"] for item in candidates}
        if requested_ids - candidate_ids:
            raise CleanroomException(409, "NO_PENDING_JPEG", "所选素材不存在或已无需转码")
        candidates = [item for item in candidates if item["asset_id"] in requested_ids]
    if not candidates:
        raise CleanroomException(409, "NO_PENDING_JPEG", "没有待转码的 JPEG 素材")
    return _jxl_transcode_jobs().submit(candidates, asset_owner_key(context))


@unassigned_router.get(
    "/transcode-jpeg-lossless/jobs/{job_id}",
    summary="读取 JPEG XL 无损转码任务",
    status_code=status.HTTP_200_OK,
)
def get_jxl_lossless_transcode_job(
    job_id: str,
    authorization: Optional[str] = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    context = _read_auth(authorization, x_user_role)
    return _jxl_transcode_jobs().get(job_id, asset_owner_key(context))


@unassigned_router.post(
    "/transcode-jpeg-lossless/jobs/{job_id}/cancel",
    summary="安全取消 JPEG XL 无损转码任务",
    status_code=status.HTTP_200_OK,
)
def cancel_jxl_lossless_transcode_job(
    job_id: str,
    authorization: Optional[str] = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    context = _edit_auth(authorization, x_user_role)
    return _jxl_transcode_jobs().cancel(job_id, asset_owner_key(context))


@unassigned_router.get("/unassigned", summary="未归属收件箱", status_code=status.HTTP_200_OK)
def list_unassigned_inbox(
    limit: int = Query(100, ge=1, le=500),
    offset: int = Query(0, ge=0),
    authorization: Optional[str] = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    """返回当前认证账户自己拥有、且没有 project_id 的资产；匿名一律 401。

    无 workflow_owner 的资产只进入本地实例管理员（role == 'admin'）的收件箱，
    标记 source_unknown=true / origin_label='来源未知'；有主资产
    source_unknown=false / origin_label=null，且只在所有者收件箱出现。
    本接口只读取，绝不自动归属或猜测项目。
    """
    context = _read_auth(authorization, x_user_role)
    return repo.list_unassigned_assets(asset_owner_key(context), limit, offset, role=context.role)


@unassigned_router.post("/{asset_id}/move-to-project", summary="未归属资产移入项目",
                        status_code=status.HTTP_200_OK)
async def move_unassigned_asset_to_project(
    asset_id: str,
    request: Request,
    authorization: Optional[str] = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    """只有资产所有者且对目标项目有写权限才能移动；按资产 CAS，冲突 409；已归属资产 409 拒绝。

    CAS 基准是资产自身版本（收件箱每项的 asset_version），而非库级 revision：
    请求体必须提供正整数 expected_asset_version；仅当其缺省时兼容旧字段
    expected_version（同为资产级版本语义），两者同传以 expected_asset_version 为准。
    无主资产仅本地实例管理员可移动：非管理员与不存在同形 404；管理员移动时在
    同一次 CAS 写入内回填 metadata.workflow_owner，冲突 409 即不回填。
    """
    context = _edit_auth(authorization, x_user_role)
    body = await _json_body(request)
    project_id = str(body.get("project_id") or "").strip()
    expected_version = body.get("expected_asset_version")
    if expected_version is None:
        # 旧字段兼容：仅当新字段缺省时按同一资产级语义读取 expected_version。
        expected_version = body.get("expected_version")
    if not project_id or type(expected_version) is not int or expected_version < 1:
        raise CleanroomException(400, "INVALID_REQUEST",
                                 "必须提供 project_id 与正整数 expected_asset_version")
    # 目标项目写权限：项目owner或治理角色；项目不存在/无权同形 404，归档或回收站 403 只读。
    default_projects_service.require_project_write_access(
        project_id, owner_key=owner_key_for_context(context), role=context.role)
    return repo.move_asset_to_project(asset_id, project_id, expected_version,
                                      asset_owner_key(context), role=context.role)


# ---------------------------------------------------------------------------
# QIN-707：本地字体库只读路由（/api/fonts）。
# 按结构护栏「同一领域不新增平行路由载体」约束，由既有资产域路由模块承载，
# 不新建 gw/api/routes_fonts.py；业务逻辑全部在 gw/fonts/service.py。
# ---------------------------------------------------------------------------
fonts_router = APIRouter(
    prefix="/api/fonts",
    tags=["fonts"],
    dependencies=[Depends(asset_request_scope)],
)


@fonts_router.get(
    "/library", summary="读取本地字体家族目录", status_code=status.HTTP_200_OK
)
def get_font_library(
    authorization: Optional[str] = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    """本地字库家族目录（只读、需认证；未认证 401）。"""
    require_authenticated(authorization, x_user_role)
    return fonts_service.build_library()


@fonts_router.get(
    "/families/{family_id}",
    summary="读取单个字体家族详情",
    status_code=status.HTTP_200_OK,
)
def get_font_family(
    family_id: str,
    authorization: Optional[str] = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    """三源同构详情：本地 → 已安装托管 → 在线索引；均不存在 404。"""
    require_authenticated(authorization, x_user_role)
    family = font_catalog.get_family_detail(family_id)
    if family is None:
        raise CleanroomException(404, "FONT_FAMILY_NOT_FOUND", "字体家族不存在")
    return {"family": family, "data_status": "ok"}


@fonts_router.get(
    "/catalog", summary="读取合并后的在线字库目录", status_code=status.HTTP_200_OK
)
def get_font_catalog(
    source: str = Query(""),
    q: str = Query(""),
    category: str = Query(""),
    language: str = Query(""),
    script: str = Query(""),
    show: str = Query("all"),
    offset: int = Query(0, ge=0),
    limit: int = Query(60, ge=1, le=120),
    authorization: Optional[str] = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    """三源去重合并 + 稀疏分页；``total``/``facets`` 为单一真源。"""
    require_authenticated(authorization, x_user_role)
    return font_catalog.build_catalog(
        source=source,
        category=category,
        language=language,
        script=script,
        query=q,
        show=show,
        offset=offset,
        limit=limit,
    )


@fonts_router.post("/preview", summary="确保单个字面预览缓存", status_code=status.HTTP_200_OK)
async def post_font_preview(
    request: Request,
    authorization: Optional[str] = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    """按需拉取最小字面并做 size/sha256 校验后落预览缓存。"""
    require_authenticated(authorization, x_user_role)
    body = await _json_body(request)
    family_id = str(body.get("family_id") or "")
    face_key = str(body.get("face_key") or "")
    return font_catalog.ensure_preview(family_id, face_key)


@fonts_router.get("/cache/{name}", summary="读取字体预览缓存", status_code=status.HTTP_200_OK)
def get_font_cache(
    name: str,
    authorization: Optional[str] = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    """内容寻址缓存字节，强缓存；不存在 404 FONT_CACHE_MISS。"""
    require_authenticated(authorization, x_user_role)
    if not re.fullmatch(r"[0-9a-f]{64}\.[a-z0-9]{1,8}", name):
        raise CleanroomException(404, "FONT_CACHE_MISS", "预览缓存不存在")
    path = font_cache.preview_dir() / name
    if not path.is_file():
        raise CleanroomException(404, "FONT_CACHE_MISS", "预览缓存不存在")
    return FileResponse(
        path,
        media_type=_media_type(path),
        headers={"Cache-Control": "public, max-age=31536000, immutable"},
    )


@fonts_router.post("/install", summary="安装字体家族到托管目录", status_code=status.HTTP_200_OK)
async def post_font_install(
    request: Request,
    authorization: Optional[str] = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    """逐面下载/复制 + 校验后原子落盘；同 sha256 幂等。"""
    require_authenticated(authorization, x_user_role)
    body = await _json_body(request)
    family_id = str(body.get("family_id") or "")
    face_keys = body.get("face_keys")
    selected = [str(item) for item in face_keys] if isinstance(face_keys, list) else []
    system = bool(body.get("system"))
    return font_catalog.install_family(family_id, selected, system=system)


@fonts_router.get("/installed", summary="读取已安装托管字体", status_code=status.HTTP_200_OK)
def get_font_installed(
    authorization: Optional[str] = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    require_authenticated(authorization, x_user_role)
    return font_install.list_installed()


@fonts_router.get(
    "/installed/{entry_id}/file", summary="读取已安装字体字节", status_code=status.HTTP_200_OK
)
def get_font_installed_file(
    entry_id: str,
    authorization: Optional[str] = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    require_authenticated(authorization, x_user_role)
    path = font_install.file_for_entry(entry_id)
    return FileResponse(path, media_type=_media_type(path))


@fonts_router.patch(
    "/installed/{entry_id}", summary="切换系统字体副本", status_code=status.HTTP_200_OK
)
async def patch_font_installed(
    entry_id: str,
    request: Request,
    authorization: Optional[str] = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    require_authenticated(authorization, x_user_role)
    body = await _json_body(request)
    if not isinstance(body.get("system"), bool):
        raise CleanroomException(400, "INVALID_REQUEST", "必须提供布尔 system")
    return font_install.set_system(entry_id, bool(body.get("system")))


@fonts_router.delete(
    "/installed/{entry_id}", summary="卸载托管字体", status_code=status.HTTP_200_OK
)
def delete_font_installed(
    entry_id: str,
    authorization: Optional[str] = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    require_authenticated(authorization, x_user_role)
    return font_install.uninstall(entry_id)


@fonts_router.get("/settings", summary="读取字体下载设置", status_code=status.HTTP_200_OK)
def get_font_settings(
    authorization: Optional[str] = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    require_authenticated(authorization, x_user_role)
    return {"data_status": "ok", "settings": font_downloader.get_settings()}


@fonts_router.put("/settings", summary="更新字体下载设置", status_code=status.HTTP_200_OK)
async def put_font_settings(
    request: Request,
    authorization: Optional[str] = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    require_authenticated(authorization, x_user_role)
    body = await _json_body(request)
    settings = font_downloader.update_settings(body)
    return {"data_status": "ok", "settings": settings}


__all__ = ["router", "unassigned_router", "fonts_router"]
