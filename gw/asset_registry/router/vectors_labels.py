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

"""素材注册表 ASR、镜头向量、视频描述与内容标签路由。"""

from __future__ import annotations

import importlib.util
import uuid
from typing import Any

from fastapi import APIRouter, Body, Header, status
from fastapi.responses import JSONResponse

from gw.asset_registry import index_jobs
from gw.asset_registry import repository as repo
from gw.asset_registry.router.common import _edit_auth, _payload, _read_auth
from gw.asset_registry.router.model_downloads import (
    _MODEL_DOWNLOAD_CANCEL_EVENTS,
    _MODEL_DOWNLOAD_LOCK,
    _public_download_job,
    _read_download_job_raw,
    _recover_model_download_state,
    _start_onnx_model_download,
)
from gw.asset_registry.router.vector_runtime import (
    _asr_status,
    _embedding_runtime_snapshot,
    _query_embed_cache_snapshot,
    _shot_vector_model_status,
)
from gw.asset_registry.service import (
    DATA_STATUS_OK,
)
from gw.core import storage
from gw.core.errors import CleanroomException
from gw.projects_hub.service import (
    require_project_write_context,
)

router = APIRouter()


@router.get("/asr/status", summary="读取本机 ASR 可选依赖状态")
def get_asr_status(
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    _read_auth(authorization, x_user_role)
    return _asr_status()


@router.post("/asr/settings", summary="保存本机 ASR 设置")
def update_asr_settings(
    payload: dict[str, Any] | None = Body(None),
    authorization: str | None = Header(None),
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
    payload: dict[str, Any] | None = Body(None),
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
    idempotency_key: str | None = Header(None, alias="Idempotency-Key"),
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


@router.get("/shot-vectors/status", summary="读取视觉向量状态")
def get_shot_vector_status(
    authorization: str | None = Header(None),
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
    payload: dict[str, Any] | None = Body(None),
    authorization: str | None = Header(None),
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
    authorization: str | None = Header(None),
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
    payload: dict[str, Any] | None = Body(None),
    authorization: str | None = Header(None),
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
    payload: dict[str, Any] | None = Body(None),
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
    idempotency_key: str | None = Header(None, alias="Idempotency-Key"),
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
    authorization: str | None = Header(None),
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
    payload: dict[str, Any] | None = Body(None),
    authorization: str | None = Header(None),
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
    payload: dict[str, Any] | None = Body(None),
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
    idempotency_key: str | None = Header(None, alias="Idempotency-Key"),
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
    payload: dict[str, Any] | None = Body(None),
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
    idempotency_key: str | None = Header(None, alias="Idempotency-Key"),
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
    asset_ids: list[str] = []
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
    "/assets/{asset_id}/content-labels",
    summary="读取素材内容级标签",
    status_code=status.HTTP_200_OK,
)
def get_registry_asset_content_labels(
    asset_id: str,
    authorization: str | None = Header(None),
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
    payload: dict[str, Any] | None = Body(None),
    authorization: str | None = Header(None),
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
                raise CleanroomException(404, "ASSET_NOT_FOUND", f"素材 {asset_id} 不存在") from exc
            raise
    return {
        **repo.update_content_labels(
            asset_id,
            expected_version=body.get("expected_version"),
            labels=body.get("labels"),
        ),
        "data_status": DATA_STATUS_OK,
    }

