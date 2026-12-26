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

"""Phase 12 A3 剧集流水线 API（真实落盘）。

数据来源：``gw.episode_pipeline.repository``
（core.storage.JsonState 命名空间 ``episode_pipeline``），重启可恢复。

阶段 start/complete/cancel 仍只推进状态机；C8-T2 的单镜头入口复用既有
ComfyUI/RunningHub 工作流执行器，并把真实任务和资产回写到流水线快照。
单实例一致性，多 worker 并发写属部署方职责。
"""

from __future__ import annotations

import json
import re
from typing import Any

from fastapi import APIRouter, Header, Request, status

from gw.core.auth import require_authenticated, require_edit_access
from gw.core.errors import CleanroomException
from gw.episode_pipeline import repository as repo
from gw.episode_pipeline import service as episode_service
from gw.god_workflow import routes as workflow_routes

router = APIRouter(tags=["episode-pipeline-b7"])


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


def _internal_workflow_request(payload: dict[str, Any]) -> Request:
    """把已认证的单镜头请求交给现有工作流 handler，不复制执行逻辑。"""
    raw = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    sent = False

    async def receive():
        nonlocal sent
        if sent:
            return {"type": "http.request", "body": b"", "more_body": False}
        sent = True
        return {"type": "http.request", "body": raw, "more_body": False}

    scope = {
        "type": "http",
        "method": "POST",
        "path": "/api/god_workflow/tasks/execute",
        "raw_path": b"/api/god_workflow/tasks/execute",
        "root_path": "",
        "scheme": "http",
        "query_string": b"",
        "headers": [],
        "client": ("episode-pipeline", 0),
        "server": ("episode-pipeline", 80),
    }
    return Request(scope, receive)


@router.get("/api/episode-pipelines", status_code=status.HTTP_200_OK)
def list_pipelines(
    project_id: str | None = None,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    """按项目读取流水线集合；空集合返回 pipelines: []。"""
    _read(authorization, x_user_role)
    return repo.list_pipelines(project_id)


@router.post("/api/episode-pipelines", status_code=status.HTTP_201_CREATED)
async def create_pipeline(
    request: Request,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    """创建流水线并建立 4 个阶段（script/assets/video/audio_compose）。"""
    _write(authorization, x_user_role)
    return repo.create_pipeline(await _json(request))


@router.get("/api/episode-pipelines/{pipeline_id}", status_code=status.HTTP_200_OK)
def get_pipeline(
    pipeline_id: str,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    """读取单个流水线；不存在 404。"""
    _read(authorization, x_user_role)
    return repo.get_pipeline(pipeline_id)


@router.post(
    "/api/episode-pipelines/{pipeline_id}/stages/{stage_id}/start",
    status_code=status.HTTP_200_OK,
)
async def start_stage(
    pipeline_id: str,
    stage_id: str,
    request: Request,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    """把阶段推进到 running；非法流转 409，CAS 冲突 409。"""
    _write(authorization, x_user_role)
    return repo.start_stage(pipeline_id, stage_id, await _json(request))


@router.post(
    "/api/episode-pipelines/{pipeline_id}/stages/{stage_id}/complete",
    status_code=status.HTTP_200_OK,
)
async def complete_stage(
    pipeline_id: str,
    stage_id: str,
    request: Request,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    """把阶段推进到 completed/failed；未启动直接完成 409。"""
    _write(authorization, x_user_role)
    return repo.complete_stage(pipeline_id, stage_id, await _json(request))


@router.post(
    "/api/episode-pipelines/{pipeline_id}/stages/{stage_id}/cancel",
    status_code=status.HTTP_200_OK,
)
async def cancel_stage(
    pipeline_id: str,
    stage_id: str,
    request: Request,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    """取消阶段；已终态 409。"""
    _write(authorization, x_user_role)
    return repo.cancel_stage(pipeline_id, stage_id, await _json(request))


@router.get(
    "/api/episode-pipelines/{pipeline_id}/timeline-manifest",
    status_code=status.HTTP_200_OK,
    operation_id="get_timeline_manifest_hyphen",
)
@router.get(
    "/api/episode-pipelines/{pipeline_id}/timeline_manifest",
    status_code=status.HTTP_200_OK,
    operation_id="get_timeline_manifest_snake",
)
@router.get(
    "/api/episode-pipelines/{pipeline_id}/timeline",
    status_code=status.HTTP_200_OK,
    operation_id="get_timeline_manifest_legacy",
)
def get_timeline_manifest(
    pipeline_id: str,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    """读取 OpenFilm timeline_manifest；数据来自 episode_pipeline 落盘命名空间。"""
    _read(authorization, x_user_role)
    return repo.get_timeline_manifest(pipeline_id)


@router.post(
    "/api/episode-pipelines/{pipeline_id}/timeline-manifest",
    status_code=status.HTTP_201_CREATED,
    operation_id="create_timeline_manifest_hyphen",
)
@router.post(
    "/api/episode-pipelines/{pipeline_id}/timeline_manifest",
    status_code=status.HTTP_201_CREATED,
    operation_id="create_timeline_manifest_snake",
)
@router.post(
    "/api/episode-pipelines/{pipeline_id}/timeline",
    status_code=status.HTTP_201_CREATED,
    operation_id="create_timeline_manifest_legacy",
)
async def create_timeline_manifest(
    pipeline_id: str,
    request: Request,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    """初始化轻量时间线清单；片段可携带 <img> 的 src 与 #t 覆盖属性。"""
    _write(authorization, x_user_role)
    return repo.create_timeline_manifest(pipeline_id, await _json(request))


@router.put(
    "/api/episode-pipelines/{pipeline_id}/timeline-manifest",
    status_code=status.HTTP_200_OK,
    operation_id="update_timeline_manifest_hyphen",
)
@router.put(
    "/api/episode-pipelines/{pipeline_id}/timeline_manifest",
    status_code=status.HTTP_200_OK,
    operation_id="update_timeline_manifest_snake",
)
@router.put(
    "/api/episode-pipelines/{pipeline_id}/timeline",
    status_code=status.HTTP_200_OK,
    operation_id="update_timeline_manifest_legacy",
)
async def update_timeline_manifest(
    pipeline_id: str,
    request: Request,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    """更新时间线清单；必须携带 expected_version 执行 CAS。"""
    _write(authorization, x_user_role)
    return repo.update_timeline_manifest(pipeline_id, await _json(request))


@router.post(
    "/api/episode-pipelines/{pipeline_id}/shots/{shot_id}/generate",
    status_code=status.HTTP_202_ACCEPTED,
)
async def generate_single_shot(
    pipeline_id: str,
    shot_id: str,
    request: Request,
    idempotency_key: str | None = Header(None, alias="Idempotency-Key"),
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    """提交一个镜头到真实工作流执行器，并持久化来源绑定。"""
    context = _write(authorization, x_user_role)
    payload = await _json(request)
    pipeline = repo.get_pipeline(pipeline_id)["pipeline"]
    source = payload.get("source_context")
    if source is None:
        source = {}
    if isinstance(source, dict):
        source = dict(source)
        source.setdefault("project_id", pipeline.get("project_id") or "")
        source.setdefault("shot_id", shot_id)
        payload["source_context"] = source
    reserved = repo.reserve_single_shot(
        pipeline_id,
        shot_id,
        payload,
        idempotency_key,
        actor_key=f"{getattr(context, 'identity_domain', '')}:{getattr(context, 'subject', '')}",
    )
    if not reserved["needs_submit"]:
        return {
            "shot": reserved["shot"],
            "data_status": "ok",
            "data_gaps": reserved["shot"].get("data_gaps", []),
        }

    try:
        execution = await workflow_routes.execute_task(
            _internal_workflow_request(payload),
            authorization=authorization,
            x_user_role=x_user_role,
            idempotency_key=idempotency_key,
        )
        if not isinstance(execution, dict):
            raise CleanroomException(
                502, "WORKFLOW_PROVIDER_INVALID_RESPONSE", "执行器未返回任务对象"
            )
    except CleanroomException as exc:
        repo.mark_single_shot_failure(pipeline_id, shot_id, exc.code, exc.message)
        raise
    except Exception as exc:
        repo.mark_single_shot_failure(
            pipeline_id, shot_id, "WORKFLOW_SUBMIT_FAILED", type(exc).__name__
        )
        raise CleanroomException(
            503, "WORKFLOW_SUBMIT_FAILED", "工作流执行器提交失败，请读取镜头状态"
        ) from None

    return repo.bind_single_shot(pipeline_id, shot_id, execution)


@router.get(
    "/api/episode-pipelines/{pipeline_id}/shots/{shot_id}",
    status_code=status.HTTP_200_OK,
)
async def get_single_shot(
    pipeline_id: str,
    shot_id: str,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    """读取镜头生成快照；有真实 job_id 时只查询既有任务，不重新提交。"""
    _read(authorization, x_user_role)
    current = repo.get_single_shot(pipeline_id, shot_id)
    shot = current["shot"]
    if not shot.get("job_id") or shot.get("status") in {
        "completed",
        "failed",
        "unknown",
    }:
        return current
    try:
        execution = await workflow_routes.task_status(
            shot["job_id"], authorization=authorization, x_user_role=x_user_role
        )
    except CleanroomException as exc:
        if exc.status_code >= 500:
            return repo.mark_single_shot_failure(
                pipeline_id, shot_id, exc.code, exc.message
            )
        raise
    return repo.bind_single_shot(pipeline_id, shot_id, execution)


# ---------------------------------------------------------------------------
# QIN-763: 剧集 S1～S6 单一真源、草稿采纳、分桶导出与托管编排路由
# ---------------------------------------------------------------------------


async def _episode_agent_identity(
    request: Request,
    authorization: str | None,
    x_user_role: str,
    *,
    write: bool = True,
):
    auth = _write(authorization, x_user_role) if write else _read(authorization, x_user_role)
    integration = getattr(request.app.state, "agent_integration", None)
    if integration is None:
        raise CleanroomException(503, "AGENT_NOT_INTEGRATED", "智能体运行服务尚未就绪")
    _, fingerprint = await integration.authenticate_request(auth)
    return integration, auth, fingerprint


@router.put(
    "/api/episode-pipelines/{pipeline_id}/stages/{stage_code}",
    status_code=status.HTTP_200_OK,
)
async def update_backbone_stage_content(
    pipeline_id: str,
    stage_code: str,
    request: Request,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    """手改剧集 S1～S6 阶段内容（强制 expected_version CAS 并标记下游 stale）。"""
    context = _write(authorization, x_user_role)
    payload = await _json(request)
    return episode_service.update_stage_content(
        pipeline_id,
        stage_code,
        content=payload.get("content") if isinstance(payload.get("content"), dict) else payload.get("content"),
        expected_version=payload.get("expected_version"),
        summary=str(payload.get("summary") or ""),
        status=payload.get("status"),
        auth=context,
    )


@router.post(
    "/api/episode-pipelines/{pipeline_id}/stages/{stage_code}/drafts/{draft_id}/adopt",
    status_code=status.HTTP_200_OK,
)
async def adopt_backbone_stage_draft(
    pipeline_id: str,
    stage_code: str,
    draft_id: str,
    request: Request,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    """显式采纳 Copilot 候选草稿并按 expected_version CAS 生成新版本。"""
    context = _write(authorization, x_user_role)
    payload = await _json(request)
    return episode_service.adopt_stage_draft(
        pipeline_id,
        stage_code,
        draft_id,
        expected_version=payload.get("expected_version"),
        auth=context,
    )


@router.post(
    "/api/episode-pipelines/{pipeline_id}/stages/{stage_code}/export",
    status_code=status.HTTP_201_CREATED,
)
async def export_backbone_stage_artifact(
    pipeline_id: str,
    stage_code: str,
    request: Request,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    """调用 QIN-754 分桶解析器将阶段产物以 100% 纯 ASCII 文件名原子落盘。"""
    context = _write(authorization, x_user_role)
    payload = await _json(request)
    return episode_service.export_stage_artifact(
        pipeline_id,
        stage_code,
        project_name=payload.get("project_name"),
        export_format=str(payload.get("format") or "markdown"),
        bucket_override=payload.get("bucket"),
        filename_stem=payload.get("filename_stem"),
        auth=context,
    )


@router.post(
    "/api/episode-pipelines/{pipeline_id}/orchestration/run",
    status_code=status.HTTP_202_ACCEPTED,
)
async def start_episode_orchestration_route(
    pipeline_id: str,
    request: Request,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    """发起三档托管或剧集「生成/送审/按意见修改」，收敛经 agent_runtime 落盘。"""
    integration, auth, fingerprint = await _episode_agent_identity(
        request, authorization, x_user_role, write=True
    )
    payload = await _json(request)
    return await episode_service.start_episode_orchestration(
        pipeline_id,
        integration=integration,
        auth=auth,
        fingerprint=fingerprint,
        payload=payload,
    )


@router.get(
    "/api/episode-pipelines/{pipeline_id}/orchestration/status",
    status_code=status.HTTP_200_OK,
)
async def get_episode_orchestration_status_route(
    pipeline_id: str,
    request: Request,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    """查询剧集托管运行状态与 agent_runtime 事件游标。"""
    integration, auth, fingerprint = await _episode_agent_identity(
        request, authorization, x_user_role, write=False
    )
    return await episode_service.get_episode_orchestration_status(
        pipeline_id,
        integration=integration,
        auth=auth,
        fingerprint=fingerprint,
    )


@router.post(
    "/api/episode-pipelines/{pipeline_id}/orchestration/pause",
    status_code=status.HTTP_200_OK,
)
async def pause_episode_orchestration_route(
    pipeline_id: str,
    request: Request,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    """暂停活跃剧集托管并递增围栏代际，开放人工手改。"""
    integration, auth, fingerprint = await _episode_agent_identity(
        request, authorization, x_user_role, write=True
    )
    payload = await _json(request)
    return await episode_service.pause_episode_orchestration(
        pipeline_id,
        integration=integration,
        auth=auth,
        fingerprint=fingerprint,
        reason=str(payload.get("reason") or ""),
    )


@router.post(
    "/api/episode-pipelines/{pipeline_id}/orchestration/resume",
    status_code=status.HTTP_200_OK,
)
async def resume_episode_orchestration_route(
    pipeline_id: str,
    request: Request,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    """校验最新 expected_version 后恢复托管并将手改快照注入下游。"""
    integration, auth, fingerprint = await _episode_agent_identity(
        request, authorization, x_user_role, write=True
    )
    payload = await _json(request)
    return await episode_service.resume_episode_orchestration(
        pipeline_id,
        integration=integration,
        auth=auth,
        fingerprint=fingerprint,
        expected_version=payload.get("expected_version"),
        target_stage=payload.get("target_stage"),
    )


@router.post(
    "/api/episode-pipelines/{pipeline_id}/orchestration/cancel",
    status_code=status.HTTP_200_OK,
)
async def cancel_episode_orchestration_route(
    pipeline_id: str,
    request: Request,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    """取消活跃剧集托管并阻断迟到回写。"""
    integration, auth, fingerprint = await _episode_agent_identity(
        request, authorization, x_user_role, write=True
    )
    payload = await _json(request)
    return await episode_service.cancel_episode_orchestration(
        pipeline_id,
        integration=integration,
        auth=auth,
        fingerprint=fingerprint,
        reason=str(payload.get("reason") or ""),
    )


def _derive_animatic_shots_from_pipeline(pipeline_id: str, pipeline: dict[str, Any]) -> list[dict[str, Any]]:
    """当请求体未显式传入 shots 时，从已持久化时间线或流水线镜头快照派生样片输入。"""
    derived: list[dict[str, Any]] = []
    try:
        stored = repo.get_timeline_manifest(pipeline_id)
        manifest = stored.get("timeline_manifest") if isinstance(stored, dict) else None
    except CleanroomException:
        manifest = None
    if isinstance(manifest, dict):
        for track in manifest.get("tracks") or []:
            if not isinstance(track, dict):
                continue
            if str(track.get("kind") or "video").lower() != "video":
                continue
            for clip in track.get("clips") or []:
                if not isinstance(clip, dict):
                    continue
                shot_id = str(clip.get("shot_id") or clip.get("id") or "").strip()
                visual_asset_id = str(clip.get("asset_id") or clip.get("visual_asset_id") or "").strip()
                if not shot_id or not visual_asset_id:
                    continue
                item: dict[str, Any] = {
                    "shot_id": shot_id,
                    "visual_asset_id": visual_asset_id,
                }
                if clip.get("audio_asset_id"):
                    item["audio_asset_id"] = str(clip["audio_asset_id"]).strip()
                if clip.get("audio_duration") is not None:
                    item["audio_duration"] = clip["audio_duration"]
                elif clip.get("duration") is not None:
                    item["fallback_duration"] = clip["duration"]
                if clip.get("subtitle_vtt"):
                    item["subtitle_vtt"] = str(clip["subtitle_vtt"])
                derived.append(item)
    if derived:
        return derived

    raw_shots = pipeline.get("shots")
    shot_items = (
        list(raw_shots.values())
        if isinstance(raw_shots, dict)
        else (list(raw_shots) if isinstance(raw_shots, list) else [])
    )
    for shot in shot_items:
        if not isinstance(shot, dict):
            continue
        shot_id = str(shot.get("shot_id") or shot.get("id") or "").strip()
        visual_asset_id = str(shot.get("asset_id") or shot.get("visual_asset_id") or "").strip()
        if not shot_id or not visual_asset_id:
            continue
        item = {"shot_id": shot_id, "visual_asset_id": visual_asset_id}
        if shot.get("audio_asset_id"):
            item["audio_asset_id"] = str(shot["audio_asset_id"]).strip()
        if shot.get("audio_duration") is not None:
            item["audio_duration"] = shot["audio_duration"]
        elif shot.get("duration") is not None:
            item["fallback_duration"] = shot["duration"]
        if shot.get("subtitle_vtt"):
            item["subtitle_vtt"] = str(shot["subtitle_vtt"])
        derived.append(item)
    if derived:
        return derived

    return _extract_s4_shots_from_backbone(pipeline)


def _safe_ascii_shot_id(raw_id: Any, index: int) -> str:
    text = str(raw_id or "").strip()
    if text:
        cleaned = re.sub(r"[^A-Za-z0-9_.-]+", "_", text).strip("_.-")
        if cleaned:
            return cleaned
    return f"SH{index + 1:03d}"


def _extract_s4_shots_from_backbone(pipeline: dict[str, Any]) -> list[dict[str, Any]]:
    """当尚无 timeline_manifest 与顶层 shots 时，从已保存的 S4 backbone_stages.current_content 派生样片镜头。"""
    backbone = pipeline.get("backbone_stages")
    s4: dict[str, Any] | None = None
    if isinstance(backbone, dict):
        cand = backbone.get("S4") or backbone.get("s4")
        if isinstance(cand, dict):
            s4 = cand
    elif isinstance(backbone, list):
        for entry in backbone:
            if not isinstance(entry, dict):
                continue
            code = str(entry.get("stage_code") or entry.get("stage_key") or "").strip().upper()
            if code == "S4":
                s4 = entry
                break
    if not isinstance(s4, dict):
        return []
    content = s4.get("current_content")
    if content is None:
        return []

    raw_list: list[Any] = []
    if isinstance(content, str):
        text = content.strip()
        if not text:
            return []
        try:
            parsed = json.loads(text)
            content = parsed
        except (ValueError, TypeError):
            # 尝试从 Markdown / 纯文本中提取 SCxx_SHxxx 或 SHxxx 镜头标识
            found_ids = re.findall(r"\b(?:SC\d+_SH\d+|SH\d+)\b", text, flags=re.IGNORECASE)
            if not found_ids:
                return []
            seen: set[str] = set()
            items: list[dict[str, Any]] = []
            for idx, sid in enumerate(found_ids):
                norm = _safe_ascii_shot_id(sid.upper(), idx)
                if norm in seen:
                    continue
                seen.add(norm)
                items.append(
                    {
                        "shot_id": norm,
                        "visual_asset_id": f"s4-placeholder-{norm}",
                        "fallback_duration": 3.0,
                    }
                )
            return items

    if isinstance(content, list):
        raw_list = content
    elif isinstance(content, dict):
        for key in ("shots", "storyboard_shots", "items"):
            candidate = content.get(key)
            if isinstance(candidate, list) and candidate:
                raw_list = candidate
                break
        if not raw_list:
            for text_key in ("text", "raw_text", "markdown"):
                raw_text = content.get(text_key)
                if isinstance(raw_text, str) and raw_text.strip():
                    return _extract_s4_shots_from_backbone(
                        {"backbone_stages": {"S4": {"current_content": raw_text}}}
                    )

    derived: list[dict[str, Any]] = []
    for idx, shot in enumerate(raw_list):
        if not isinstance(shot, dict):
            continue
        shot_id = _safe_ascii_shot_id(shot.get("shot_id") or shot.get("id") or shot.get("code"), idx)
        visual_asset_id = str(
            shot.get("visual_asset_id")
            or shot.get("asset_id")
            or shot.get("image_asset_id")
            or shot.get("canvas_id")
            or f"s4-placeholder-{shot_id}"
        ).strip()
        item: dict[str, Any] = {
            "shot_id": shot_id,
            "visual_asset_id": visual_asset_id,
        }
        if shot.get("audio_asset_id"):
            item["audio_asset_id"] = str(shot["audio_asset_id"]).strip()
        if shot.get("audio_duration") is not None:
            item["audio_duration"] = shot["audio_duration"]
        elif shot.get("fallback_duration") is not None:
            item["fallback_duration"] = shot["fallback_duration"]
        elif shot.get("duration") is not None:
            item["fallback_duration"] = shot["duration"]
        else:
            item["fallback_duration"] = 3.0
        if shot.get("subtitle_vtt"):
            item["subtitle_vtt"] = str(shot["subtitle_vtt"])
        derived.append(item)
    return derived


@router.post(
    "/api/episode-pipelines/{pipeline_id}/animatic",
    status_code=status.HTTP_200_OK,
)
async def generate_pipeline_animatic(
    pipeline_id: str,
    request: Request,
    authorization: str | None = Header(None),
    x_user_role: str = Header("editor", alias="X-User-Role"),
):
    """QIN-785: 轻量动态样片 HTTP 入口，复用 episode_service.generate_animatic 与 CAS 落盘。"""
    context = _write(authorization, x_user_role)
    pipeline = repo.get_pipeline(pipeline_id)["pipeline"]
    project_id = str(pipeline.get("project_id") or "").strip()
    if project_id:
        from gw.projects_hub.service import require_project_write_context

        require_project_write_context(project_id, context)

    payload = await _json(request)
    raw_shots = payload.get("shots")
    shots = (
        raw_shots
        if raw_shots is not None
        else _derive_animatic_shots_from_pipeline(pipeline_id, pipeline)
    )
    audio_fallback_policy = str(payload.get("audio_fallback_policy") or "fail_closed").strip()
    expected_version = payload.get("expected_version")
    run_id = payload.get("run_id")

    return episode_service.generate_animatic(
        project_id=project_id,
        pipeline_id=pipeline_id,
        shots=shots,
        audio_fallback_policy=audio_fallback_policy,
        persist_timeline=True,
        expected_version=expected_version,
        run_id=str(run_id).strip() if run_id is not None and str(run_id).strip() else None,
    )
