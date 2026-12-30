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

"""Phase 12 A4 媒体、缩略图与代理 API（真实接入）。

数据来源：``gw.media.repository``（命名空间 ``media_settings`` /
``media_jobs``）+ 允许根目录内的真实素材文件 + ffmpeg/ffprobe/PIL/httpx 真实能力。

安全口径：
- 本机文件读写必须经 ``resolve_within_roots()``；未配置 ``GW_ALLOWED_ROOTS`` → 403；
- 对外只用 ``relative_display()``，绝不回显调用方原始绝对路径；
- 外部依赖（ffmpeg/PIL/httpx）缺失或异常 → 503 失败关闭，绝不伪造；
- 远端抓取做 SSRF 防护（拒绝内网/回环/链路本地），带超时与 16MB 大小上限。
"""

from __future__ import annotations

from contextlib import asynccontextmanager
from typing import Any

from fastapi import APIRouter, Depends, Header, Request, Response, status
from fastapi.responses import JSONResponse

from gw.core.asset_visibility import asset_request_scope
from gw.core.auth import require_authenticated, require_edit_access
from gw.core.errors import CleanroomException
from gw.media import proxy as media_proxy
from gw.media import repository as repo


@asynccontextmanager
async def _media_lifespan(_app):
    """先恢复索引任务状态，再启动受控冷启动预热并在退出时 join。"""
    from gw.asset_registry import index_jobs

    try:
        jobs = index_jobs.service()
    except CleanroomException as error:
        if error.code != "INDEX_STORE_INVALID":
            raise
        # 损坏索引仍按既有请求时契约返回错误；可选预热不阻断应用启动。
        yield
        return
    repo.start_preview_auto_prewarmer(jobs)
    try:
        yield
    finally:
        repo.stop_preview_auto_prewarmer(jobs)


router = APIRouter(tags=["media-b5"], lifespan=_media_lifespan)


def _read(authorization: str | None, role: str):
    return require_authenticated(authorization, role)


def _write(authorization: str | None, role: str):
    return require_edit_access(authorization, role)


async def _json(request: Request) -> dict[str, Any]:
    try:
        payload = await request.json()
    except Exception:
        return {}
    return payload if isinstance(payload, dict) else {}


def _query_dict(request: Request) -> dict[str, Any]:
    return {key: request.query_params.get(key) for key in request.query_params}


def _if_none_match_hits(header: str | None, etag: str) -> bool:
    """RFC 7232 弱比较：支持逗号列表、``*`` 与 ``W/`` 前缀。"""
    for candidate in (header or "").split(","):
        token = candidate.strip()
        if token == "*" or token == etag or token == "W/" + etag:
            return True
    return False


# ---------------------------------------------------------------------------
# 代理 / 缩略图设置（JsonState 落盘，写后可读回）
# ---------------------------------------------------------------------------


@router.get("/api/asset-proxy/settings", status_code=status.HTTP_200_OK)
def get_proxy_settings(
    project_id: str | None = None,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    """读取代理设置；凭据字段永不回显。"""
    _read(authorization, x_user_role)
    return repo.get_proxy_settings(project_id)


@router.patch("/api/asset-proxy/settings", status_code=status.HTTP_200_OK)
async def patch_proxy_settings(
    request: Request,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    """更新代理设置；凭据字段一律剥离，不落库不回显。"""
    _write(authorization, x_user_role)
    return repo.patch_proxy_settings(await _json(request))


@router.get("/api/asset-thumbnails/settings", status_code=status.HTTP_200_OK)
def get_thumb_settings(
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    """读取缩略图设置；QIN-525 起一并返回预览缓存统计（分类文件数 / 占用）。"""
    _read(authorization, x_user_role)
    settings = dict(repo.get_thumbnail_settings())
    settings["cache"] = repo.cache_statistics()
    return settings


@router.patch("/api/asset-thumbnails/settings", status_code=status.HTTP_200_OK)
async def patch_thumb_settings(
    request: Request,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    _write(authorization, x_user_role)
    return repo.patch_thumbnail_settings(
        await _json(request), require_expected_version=True
    )


@router.post("/api/asset-thumbnails/cache/switch", status_code=status.HTTP_200_OK)
async def switch_thumb_cache_settings(
    request: Request,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    """切换缓存目录，并按 cache_action 迁移 / 删除 / 保留旧缓存。"""
    _write(authorization, x_user_role)
    return repo.switch_thumbnail_cache(await _json(request))


# ---------------------------------------------------------------------------
# 缩略图
# ---------------------------------------------------------------------------


@router.post("/api/asset-thumbnails/generate", status_code=status.HTTP_200_OK)
async def generate_thumbs(
    request: Request,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    """真实生成缩略图，按设置格式编码并落盘到数据目录。"""
    _write(authorization, x_user_role)
    with repo.manual_preview_activity():
        return repo.generate_thumbnail(await _json(request))


@router.post(
    "/api/asset-thumbnails/generate-background", status_code=status.HTTP_202_ACCEPTED
)
async def generate_thumbs_background(
    request: Request,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    """后台生成：真实执行后返回稳定 job_id + poll_hint，可被 GET /jobs/{job_id} 查到。

    ``scope="library"``（QIN-519）启动全库预览缓存预热：立即 202，由守护线程真实推进，
    进度经 ``GET /api/asset-thumbnails/jobs/{job_id}`` 回读。
    """
    _write(authorization, x_user_role)
    payload = await _json(request)
    if str((payload or {}).get("scope") or "").strip() == repo.PREVIEW_ALL_SCOPE:
        job_id, poll_hint, total = repo.start_preview_all_job(payload)
        return {
            "task": {
                "id": job_id,
                "job_id": job_id,
                "poll_hint": poll_hint,
                "scope": repo.PREVIEW_ALL_SCOPE,
                "total": total,
            },
            "job_id": job_id,
            "poll_hint": poll_hint,
            "scope": repo.PREVIEW_ALL_SCOPE,
            "total": total,
            "data_status": "ok",
            "data_gaps": [],
        }
    job_id, poll_hint = repo.run_background_thumbnail(payload)
    return {
        "task": {"id": job_id, "job_id": job_id, "poll_hint": poll_hint},
        "job_id": job_id,
        "poll_hint": poll_hint,
        "data_status": "ok",
        "data_gaps": [],
    }


@router.get("/api/asset-thumbnails/jobs/{job_id}", status_code=status.HTTP_200_OK)
def get_thumb_job(
    job_id: str,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    """读取后台任务状态；不存在 404。"""
    _read(authorization, x_user_role)
    return repo.get_job(job_id)


@router.post(
    "/api/asset-thumbnails/jobs/{job_id}/control", status_code=status.HTTP_200_OK
)
async def control_thumb_job(
    request: Request,
    job_id: str,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    """暂停 / 继续 / 取消全库预览预热任务（QIN-525）。

    只投递信号并返回任务快照；取消后飞行中的项跑完，``status`` 由预热线程在
    下一个安全点写为 ``cancelled``，调用方按既有轮询读取终态。
    """
    _write(authorization, x_user_role)
    return repo.control_preview_all_job(job_id, await _json(request))


@router.post("/api/asset-thumbnails/delete", status_code=status.HTTP_200_OK)
async def delete_thumbs(
    request: Request,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    """删除真实生成的缩略图缓存；删除后不再返回。"""
    _write(authorization, x_user_role)
    return repo.delete_outputs("thumbnails", await _json(request))


@router.post(
    "/api/asset-thumbnails/generate-storyboards", status_code=status.HTTP_202_ACCEPTED
)
async def generate_storyboards_background(
    request: Request,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    """后台预生成视频九宫格与片段缩略图：返回稳定 job_id + poll_hint。"""
    _write(authorization, x_user_role)
    job_id, poll_hint = repo.run_background_storyboards(await _json(request))
    return {
        "task": {"id": job_id, "job_id": job_id, "poll_hint": poll_hint},
        "job_id": job_id,
        "poll_hint": poll_hint,
        "data_status": "ok",
        "data_gaps": [],
    }


@router.post("/api/asset-thumbnails/delete-storyboards", status_code=status.HTTP_200_OK)
async def delete_storyboards(
    request: Request,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    """删除真实生成的分镜缓存；删除后不再返回。"""
    _write(authorization, x_user_role)
    return repo.delete_outputs("storyboards", await _json(request))


# ---------------------------------------------------------------------------
# 媒体读取
# ---------------------------------------------------------------------------


@router.get(
    "/api/media-preview",
    status_code=status.HTTP_200_OK,
    dependencies=[Depends(asset_request_scope)],
)
def media_preview(
    request: Request,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
    if_none_match: str | None = Header(None, alias="If-None-Match"),
):
    """对允许根目录内的真实文件返回真实缩略字节；越界 403，依赖缺失 503。

    【QIN-588】加挂请求主体上下文：收集箱预览按主体分账解析（遗留收集目录按
    sha256(owner) 隔离）；既有 asset_id/path 调用不受影响（require_authenticated 幂等）。
    【QIN-604】响应带 Cache-Control + ETag；If-None-Match 命中直接 304，不出图。
    """
    _read(authorization, x_user_role)
    payload = _query_dict(request)
    cache_only = payload.pop("cache_only", None) == "1"
    if not cache_only:
        payload = repo.normalize_controlled_preview_url(payload)
    if not cache_only and str(payload.get("metadata") or "").lower() in {"1", "true", "yes"}:
        return media_proxy.descriptor(payload)

    accept = request.headers.get("accept")
    if accept and "_accept" not in payload:
        payload["_accept"] = accept

    with repo.preview_request_activity():
        fast = repo.preview_fast_cache(payload)
        if fast is not None:
            headers = {
                "Cache-Control": (
                    "private, max-age=86400"
                    if fast.get("cacheable")
                    else "private, no-cache, must-revalidate"
                ),
                "Vary": "Accept, Cookie, Authorization",
                "ETag": str(fast["etag"]),
            }
            if fast.get("fallback"):
                headers["X-GW-Preview-Fallback"] = str(fast["fallback"])
            if _if_none_match_hits(if_none_match, headers["ETag"]):
                return Response(status_code=status.HTTP_304_NOT_MODIFIED, headers=headers)
            repo.record_preview_cache_hit()
            return Response(
                content=fast["bytes"],
                media_type=fast["media_type"],
                headers=headers,
            )

        if cache_only:
            # 来源离线时不做源探测、抽帧或描述符读取，也不缓存失败。
            # 缺缓存和不可见资产使用同一响应，不泄漏是否登记。
            return JSONResponse(
                status_code=status.HTTP_404_NOT_FOUND,
                content={"detail": {"code": "PREVIEW_CACHE_MISS", "message": "暂无缓存预览"}},
                headers={"Cache-Control": "private, no-store"},
            )

        # 主体隔离：旧路径仍 private + no-cache；ETag 沿用源 stat 与格式。
        headers = {
            "Cache-Control": "private, no-cache, must-revalidate",
            "Vary": "Accept",
        }
        try:
            descriptor = repo.preview_etag(payload)
            if descriptor is not None:
                etag = str(descriptor["etag"])
                headers["ETag"] = etag
                if descriptor.get("fallback"):
                    headers["X-GW-Preview-Fallback"] = str(descriptor["fallback"])
                if _if_none_match_hits(if_none_match, etag):
                    return Response(status_code=status.HTTP_304_NOT_MODIFIED, headers=headers)
                enriched = dict(payload)
                enriched["_resolved_path"] = descriptor["path"]
                enriched["_settings"] = descriptor["settings"]
                enriched["_cache_dir"] = descriptor["cache_dir"]
                enriched["_source"] = descriptor["source"]
                enriched["_identity"] = descriptor["identity"]
                result = repo.preview_bytes(enriched)
                fast_cache = repo.write_preview_fast_cache(payload, descriptor, result)
                if fast_cache:
                    fast_etag, cacheable = fast_cache
                    headers["ETag"] = fast_etag
                    if cacheable:
                        headers["Cache-Control"] = "private, max-age=86400"
                        headers["Vary"] = "Accept, Cookie, Authorization"
                    if _if_none_match_hits(if_none_match, fast_etag):
                        return Response(status_code=status.HTTP_304_NOT_MODIFIED, headers=headers)
            else:
                # 解析失败不能吞：交给 preview_bytes 重跑完整解析并返回原有错误。
                result = repo.preview_bytes(payload)
        except CleanroomException as exc:
            # 【QIN-796】可重试 503（并发饱和 / 瞬时抽帧失败）附带 Retry-After 与 no-store，
            # 配合前端有界退避重试防止连续滚动时出现静默破图。
            if exc.status_code == status.HTTP_503_SERVICE_UNAVAILABLE and (
                exc.code in {"PREVIEW_DECODE_BUSY", "MEDIA_PROCESS_FAILED"}
                or "retry_after" in (exc.extra or {})
            ):
                retry_after = max(1, int((exc.extra or {}).get("retry_after") or 1))
                envelope = exc.to_envelope().model_dump(exclude_none=True)
                detail = envelope.get("detail")
                if isinstance(detail, dict):
                    detail["retryable"] = True
                    detail["retry_after"] = retry_after
                return JSONResponse(
                    status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                    content=envelope,
                    headers={
                        "Cache-Control": "private, no-store",
                        "Retry-After": str(retry_after),
                    },
                )
            raise
        if result.get("fallback"):
            headers["X-GW-Preview-Fallback"] = str(result["fallback"])
        return Response(content=result["bytes"], media_type=result["media_type"], headers=headers)


# ---------------------------------------------------------------------------
# C11-T4 轻量代理：结构化状态与受控派生内容
# ---------------------------------------------------------------------------


@router.get(
    "/api/media-proxy",
    dependencies=[Depends(asset_request_scope)],
    status_code=status.HTTP_200_OK,
)
def media_proxy_descriptor(
    request: Request,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    """返回真实代理的 ready 状态，或不伪造媒体的规范降级状态。"""
    _read(authorization, x_user_role)
    return media_proxy.descriptor(_query_dict(request))


@router.post(
    "/api/media-proxy",
    dependencies=[Depends(asset_request_scope)],
    status_code=status.HTTP_200_OK,
)
async def media_proxy_descriptor_post(
    request: Request,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    """POST 形态供检索结果直接提交结构化代理请求。"""
    _read(authorization, x_user_role)
    return media_proxy.descriptor(await _json(request))


@router.get(
    "/api/media-proxy/content",
    dependencies=[Depends(asset_request_scope)],
    status_code=status.HTTP_200_OK,
)
def media_proxy_content(
    request: Request,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    """读取代理派生文件；源离线或依赖缺失时返回带动作的 503 错误包。"""
    _read(authorization, x_user_role)
    try:
        path, metadata = media_proxy.artifact_path(_query_dict(request))
        content = path.read_bytes()
    except CleanroomException as exc:
        return JSONResponse(
            status_code=exc.status_code, content=media_proxy.error_payload(exc)
        )
    except OSError:
        error = CleanroomException(503, "MEDIA_PROCESS_FAILED", "代理产物暂时不可读")
        return JSONResponse(status_code=503, content=media_proxy.error_payload(error))
    return Response(
        content=content,
        media_type=metadata.get("media_type") or repo._mime(path),
        headers={"X-Proxy-Artifact": path.name},
    )


def _require_project_read_for_output(
    relative_path: str,
    context: Any,
    *,
    asset_id: str | None = None,
    requested_project_id: str | None = None,
) -> None:
    """对 projects_root/... 受管产物强制执行项目读权限与跨项目边界校验。"""
    normalized = str(relative_path or "").replace("\\", "/")
    prefix = f"{repo.storage.PROJECT_MEDIA_PREFIX}/"
    if not normalized.startswith(prefix):
        return
    import hashlib

    from gw.asset_registry import repository as asset_repo
    from gw.projects_hub.service import default_projects_service, owner_key_for_context

    pieces = normalized.split("/")
    project_dir = pieces[1] if len(pieces) >= 2 else ""
    short_id = project_dir.rsplit("__", 1)[-1] if "__" in project_dir else ""
    candidate_pids: list[str] = []
    if asset_id:
        raw_asset = (asset_repo.state().read().get("assets") or {}).get(str(asset_id))
        if isinstance(raw_asset, dict):
            primary_pid = str(raw_asset.get("project_id") or "").strip()
            if primary_pid and primary_pid not in candidate_pids:
                candidate_pids.append(primary_pid)
            for pid in raw_asset.get("project_ids") or []:
                clean = str(pid or "").strip()
                if clean and clean not in candidate_pids:
                    candidate_pids.append(clean)
    if short_id:
        for proj in default_projects_service.list_projects(archived=None):
            if (
                hashlib.sha256(proj.project_id.encode("utf-8")).hexdigest()[:10] == short_id
                and proj.project_id not in candidate_pids
            ):
                candidate_pids.append(proj.project_id)

    req_pid = str(requested_project_id or "").strip()
    if req_pid and candidate_pids and req_pid not in candidate_pids:
        raise CleanroomException(
            403,
            "CROSS_PROJECT_ACCESS_DENIED",
            "禁止跨项目下载其他项目的受管资产",
        )
    if not candidate_pids:
        raise CleanroomException(
            403,
            "PROJECT_ACCESS_DENIED",
            "无法核实项目产物归属权限，拒绝下载",
        )
    role = str(getattr(context, "role", "") or "")
    try:
        owner_key = owner_key_for_context(context)
    except CleanroomException:
        owner_key = None
    for pid in candidate_pids:
        if not default_projects_service.can_read_project(pid, owner_key=owner_key, role=role):
            raise CleanroomException(
                403,
                "PROJECT_ACCESS_DENIED",
                "无权下载该项目下的受管资产",
            )


@router.get("/api/media-transcode", status_code=status.HTTP_200_OK)
def media_transcode(
    request: Request,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    """真实 ffmpeg 转码并可下载输出；ffmpeg 缺失或失败 503。"""
    params = _query_dict(request)
    project_id = str(params.get("project_id") or "").strip()
    if project_id:
        context = _write(authorization, x_user_role)
        from gw.projects_hub.service import require_project_write_context

        require_project_write_context(project_id, context)
    else:
        _read(authorization, x_user_role)
    result = repo.transcode(params)
    path = repo.storage.resolve_output_path(result["output"])
    if not path.is_file():
        raise CleanroomException(404, "FILE_NOT_FOUND", "转码输出不存在")
    return Response(
        content=path.read_bytes(),
        media_type="video/mp4",
        headers={"X-Transcoded-Bytes": str(result["bytes"])},
    )


@router.get("/api/audio-waveform-data", status_code=status.HTTP_200_OK)
def waveform(
    request: Request,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    """真实 RMS 包络（ffmpeg 解码）；无音频流 400，ffmpeg 缺失 503。"""
    _read(authorization, x_user_role)
    return repo.waveform(_query_dict(request))


@router.get("/api/download-output", status_code=status.HTTP_200_OK)
def download_output(
    request: Request,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    """只允许下载数据目录内的输出文件；越界 403，不存在 404。"""
    context = _read(authorization, x_user_role)
    params = _query_dict(request)
    result = repo.download_path(params)
    _require_project_read_for_output(
        result["relative_path"],
        context,
        asset_id=str(params.get("asset_id") or "").strip() or None,
        requested_project_id=str(params.get("project_id") or "").strip() or None,
    )
    # 响应读取前再次校验，避免把此前准入结果当作永久授权。
    path = repo.storage.resolve_output_path(result["relative_path"])
    from urllib.parse import quote

    safe = (
        "".join(ch for ch in result["filename"] if ch not in '\\/:*?"<>|\r\n').strip()
        or path.name
    )
    ascii_name = safe.encode("ascii", "ignore").decode("ascii").strip() or "output"
    return Response(
        content=path.read_bytes(),
        media_type=repo._mime(path),
        headers={
            "Content-Disposition": f"attachment; filename=\"{ascii_name}\"; filename*=UTF-8''{quote(safe, safe='')}"
        },
    )


# ---------------------------------------------------------------------------
# 远端图片
# ---------------------------------------------------------------------------


@router.post("/api/online-image", status_code=status.HTTP_200_OK)
async def online_image(
    request: Request,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    """真实抓取远端图片；SSRF 受限地址 403，网络失败 503。"""
    context = _write(authorization, x_user_role)
    payload = await _json(request)
    project_id = str(payload.get("project_id") or "").strip()
    if project_id:
        from gw.projects_hub.service import require_project_write_context

        require_project_write_context(project_id, context)
    return repo.fetch_remote_image(payload)


# ---------------------------------------------------------------------------
# FFmpeg 自检（doctor；QIN-607）
# ---------------------------------------------------------------------------


@router.get("/api/media/ffmpeg-doctor", status_code=status.HTTP_200_OK)
def get_media_ffmpeg_doctor(
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    """FFmpeg/FFprobe 部署自检：found/source/version 三态，无绝对路径回显。"""
    _read(authorization, x_user_role)
    from gw.core.ffmpeg_resolver import probe_tool_version, resolve_ffmpeg_tool

    result: dict[str, Any] = {}
    for name in ("ffmpeg", "ffprobe"):
        resolution = resolve_ffmpeg_tool(name)
        entry: dict[str, Any] = {
            "found": resolution.path is not None,
            "source": resolution.source,
        }
        if resolution.path:
            entry["version"] = probe_tool_version(resolution.path)
        else:
            entry["version"] = None
        result[name] = entry
    return result
