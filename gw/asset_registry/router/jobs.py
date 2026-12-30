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

"""素材注册表状态、治理、索引与工作区任务路由。"""

from __future__ import annotations

import re
import uuid
from typing import Any

from fastapi import APIRouter, Body, Header, Query, Response, status
from fastapi.responses import JSONResponse

from gw.asset_registry import dedup_confirm, governance, index_jobs
from gw.asset_registry import repository as repo
from gw.asset_registry.router.common import (
    FEATURE_NAMES,
    _asset_closure_projection,
    _closure_now,
    _edit_auth,
    _governance_auth,
    _payload,
    _read_auth,
    _recycle_asset_subject,
    _version,
)
from gw.asset_registry.service import DATA_STATUS_NOT_INTEGRATED, DATA_STATUS_OK
from gw.core import storage
from gw.core.asset_visibility import asset_owner_key
from gw.core.errors import CleanroomException
from gw.projects_hub.service import (
    default_projects_service,
    owner_key_for_context,
    require_project_write_context,
)
from gw.settings.models import StorageSettingsPatchRequest
from gw.settings.service import (
    default_storage_settings_service,
)

router = APIRouter()


_STATUS_INDEX_JOB_TYPES = frozenset({"asset.index", "asset.index.sync"})


_STATUS_ACTIVE_JOB_STATES = frozenset({"queued", "running"})


def _project_status_index_job(
    job: dict[str, Any] | None,
    *,
    fallback_roots: list[str] | None = None,
) -> dict[str, Any] | None:
    """向前端 /status 投影统一字段的只读索引任务摘要。"""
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


def _extract_status_job_roots(
    index_svc: Any, status_index_jobs: list[dict[str, Any]]
) -> dict[str, list[str]]:
    raw_job_roots: dict[str, list[str]] = {}
    if not status_index_jobs:
        return raw_job_roots
    raw_jobs = (index_svc.store.read() or {}).get("jobs") or {}
    if not isinstance(raw_jobs, dict):
        return raw_job_roots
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
    return raw_job_roots


def _project_job_with_roots(
    raw_item: dict[str, Any] | None, raw_job_roots: dict[str, list[str]]
) -> dict[str, Any] | None:
    fallback = (
        raw_job_roots.get(str(raw_item.get("job_id") or raw_item.get("id") or ""))
        if isinstance(raw_item, dict)
        else None
    )
    return _project_status_index_job(raw_item, fallback_roots=fallback)


@router.get("/status", summary="读取素材注册表状态", status_code=status.HTTP_200_OK)
def get_registry_status(
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    actor = _read_auth(authorization, x_user_role)
    raw = repo.readonly_registry_snapshot()
    from gw.core.asset_visibility import asset_visible
    hidden_filter = repo.mounted_asset_hidden_filter()
    visible_count = sum(
        asset_visible(asset) and not hidden_filter(asset)
        for asset in raw["assets"].values()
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
        [item for item in index_listing if str(item.get("job_type") or "") in _STATUS_INDEX_JOB_TYPES],
        key=lambda item: str(item.get("created_at") or ""),
        reverse=True,
    )
    raw_job_roots = _extract_status_job_roots(index_svc, status_index_jobs)
    active_raw = next(
        (item for item in status_index_jobs if str(item.get("status") or "") in _STATUS_ACTIVE_JOB_STATES),
        None,
    )
    active_job = _project_job_with_roots(active_raw, raw_job_roots)
    last_job = _project_job_with_roots(status_index_jobs[0] if status_index_jobs else None, raw_job_roots)
    overview_roots = [
        {**item, "count": int(item.get("count") or 0), "asset_count": int(item.get("count") or 0)}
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
                {"id": key, "name": FEATURE_NAMES.get(key, key), "enabled": bool(value), "data_status": DATA_STATUS_OK}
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


@router.get("/governance/overview", summary="读取治理回收概览", status_code=status.HTTP_200_OK)
def get_governance_overview(
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    _governance_auth(authorization, x_user_role)
    return repo.governance_overview()


@router.get("/governance/cascade-preview", summary="读取级联影响预览", status_code=status.HTTP_200_OK)
def get_cascade_preview(
    target_type: str = Query(..., min_length=1),
    target_id: str = Query(..., min_length=1),
    authorization: str | None = Header(None),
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


def _accepts_governance_gzip(value: str | None) -> bool:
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
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
    accept_encoding: str | None = Header(None, alias="Accept-Encoding"),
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
    payload: dict[str, Any] | None = Body(None),
    authorization: str | None = Header(None),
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
    authorization: str | None = Header(None),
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
    payload: dict[str, Any] | None = Body(None),
    idempotency_key: str | None = Header(None, alias="Idempotency-Key"),
    authorization: str | None = Header(None),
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


@router.get("/workspace-jobs/{job_id}", summary="读取工作区任务", status_code=status.HTTP_200_OK)
def get_workspace_job(
    job_id: str,
    authorization: str | None = Header(None),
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


@router.post("/governance/asset-trash/{entry_id}/restore", summary="恢复回收站条目", status_code=status.HTTP_200_OK)
def restore_asset_trash(
    entry_id: str,
    payload: dict[str, Any] | None = Body(None),
    authorization: str | None = Header(None),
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
    payload: dict[str, Any] | None = Body(None),
    authorization: str | None = Header(None),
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
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    _governance_auth(authorization, x_user_role)
    return repo.reconcile_audit_outbox()


@router.post("/governance/canvases/purge-expired", summary="清理过期画布（记录式）", status_code=status.HTTP_200_OK)
def purge_expired_canvases(
    payload: dict[str, Any] | None = Body(None),
    authorization: str | None = Header(None),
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
    payload: dict[str, Any] | None = Body(None),
    authorization: str | None = Header(None),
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
    payload: dict[str, Any] | None = Body(None),
    authorization: str | None = Header(None),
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
    idempotency_key: str | None = Header(None, alias="Idempotency-Key"),
    payload: dict[str, Any] | None = Body(None),
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    actor = _edit_auth(authorization, x_user_role)
    body = _payload(payload)
    if body.get("background") is True:
        return JSONResponse(index_jobs.service().submit("sync", body, actor, idempotency_key), status_code=202)
    return repo.index_sync()


@router.post("/reindex", summary="重建素材索引", status_code=status.HTTP_200_OK)
def reindex_registry(
    idempotency_key: str | None = Header(None, alias="Idempotency-Key"),
    payload: dict[str, Any] | None = Body(None),
    authorization: str | None = Header(None),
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
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    _read_auth(authorization, x_user_role)
    return index_jobs.scan_schedule_snapshot()


@router.put("/scan-schedule", summary="更新定时增量扫描配置", status_code=status.HTTP_200_OK)
def put_scan_schedule(
    payload: dict[str, Any] | None = Body(None),
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    _edit_auth(authorization, x_user_role)
    return index_jobs.update_scan_schedule(_payload(payload))


@router.post("/workspace-jobs/{job_id}/{action}", summary="操作工作区任务", status_code=status.HTTP_200_OK)
def operate_workspace_job(
    job_id: str,
    action: str,
    payload: dict[str, Any] | None = Body(None),
    authorization: str | None = Header(None),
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

