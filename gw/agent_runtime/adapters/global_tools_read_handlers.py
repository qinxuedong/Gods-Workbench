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

"""全局智能体只读工具处理器集合。"""

from __future__ import annotations

import json
import logging
from collections.abc import Mapping
from typing import Any

from gw.agent_runtime.adapters.global_tools_enrichment import (
    _resolve_asset_ids,
    _resolve_pipeline_id,
)
from gw.agent_runtime.adapters.global_tools_specs import _HELP_ENTRIES, sanitize_text
from gw.core.errors import CleanroomException


def _read_asset_search(_message: str, ctx: Mapping[str, Any]) -> dict[str, Any]:
    from gw.asset_registry import repository as asset_repo
    from gw.core import asset_visibility

    query = str(ctx.get("query") or "").strip() or None
    kind = str(ctx.get("kind") or "").strip() or None
    project_id = str(ctx.get("project_id") or ctx.get("projectId") or "").strip() or None
    limit = max(1, min(int(ctx.get("limit") or 10), 50))
    res = asset_repo.list_assets(
        limit=limit, offset=0, query=query, kind=kind, archived=False, project_id=project_id
    )
    raw_items = list(res.get("items") or []) if isinstance(res, Mapping) else []
    visible_items = [
        item for item in raw_items
        if isinstance(item, Mapping) and asset_visibility.asset_visible(dict(item))
    ]
    cards_items = []
    for item in visible_items[:limit]:
        aid = str(item.get("asset_id") or item.get("id") or "")
        name = sanitize_text(str(item.get("name") or aid))
        tag_names = [
            str(t.get("name") if isinstance(t, Mapping) else t)
            for t in (item.get("tags") or [])
            if t
        ]
        meta_parts = [f"类型：{item.get('kind') or 'unknown'}"]
        if item.get("version") is not None:
            meta_parts.append(f"v{item.get('version')}")
        if tag_names:
            meta_parts.append(f"标签：{', '.join(tag_names[:5])}")
        cards_items.append({
            "id": aid,
            "label": name,
            "meta": " · ".join(meta_parts),
            "preview_url": f"/static/pages/assets.html?asset_id={aid}",
            "kind": item.get("kind"),
            "tags": tag_names,
        })
    found = len(cards_items) > 0
    actions = [{"label": "打开资产库", "href": "/static/pages/assets.html", "action_type": "navigate"}]
    if found:
        actions.append({
            "label": "预览首个素材",
            "href": f"/static/pages/assets.html?asset_id={cards_items[0]['id']}",
            "action_type": "preview",
        })
    return {
        "found": found,
        "total": len(visible_items),
        "title": "素材检索结果",
        "summary": (
            f"在资产库中检出 {len(visible_items)} 条真实素材记录（已展示前 {len(cards_items)} 条）。"
            if found
            else "未在资产库检索到匹配素材（请检查关键词或项目范围）。"
        ),
        "items": cards_items,
        "actions": actions,
    }


def _read_asset_inspect_metadata(_message: str, ctx: Mapping[str, Any]) -> dict[str, Any]:
    from gw.agent_runtime.adapters.pipeline_tools import sanitize_tool_result
    from gw.asset_registry import repository as asset_repo
    from gw.core import asset_visibility

    explicit_id = str(ctx.get("asset_id") or "").strip()
    asset_ids = [explicit_id] if explicit_id else _resolve_asset_ids(ctx, ctx)
    if not asset_ids:
        raise CleanroomException(400, "ASSET_ID_REQUIRED", "请先选择或提供要查询元数据的素材 ID")
    aid = asset_ids[0]
    record = asset_repo.get_asset(aid)
    if not asset_visibility.asset_visible(record):
        raise CleanroomException(403, "ASSET_FORBIDDEN", "当前主体无权查看该素材元数据")
    sanitized = sanitize_tool_result(record)
    name = sanitize_text(str(sanitized.get("name") or aid))
    tags = [
        str(t.get("name") if isinstance(t, Mapping) else t)
        for t in (sanitized.get("tags") or [])
        if t
    ]
    meta_parts = [
        f"类型：{sanitized.get('kind') or 'unknown'}",
        f"版本：v{sanitized.get('version', 1)}",
        f"归档：{'是' if sanitized.get('archived') else '否'}",
    ]
    if tags:
        meta_parts.append(f"标签：{', '.join(tags)}")
    return {
        "found": True,
        "title": "素材元数据摘要",
        "summary": f"已读取素材「{name}」（{aid}）的真实元数据（v{sanitized.get('version', 1)}）。",
        "metadata": sanitized,
        "items": [{
            "id": aid,
            "label": name,
            "meta": " · ".join(meta_parts),
            "preview_url": f"/static/pages/assets.html?asset_id={aid}",
        }],
        "actions": [
            {"label": "在资产库查看详情", "href": f"/static/pages/assets.html?asset_id={aid}", "action_type": "navigate"},
            {"label": "预览素材", "href": f"/static/pages/assets.html?asset_id={aid}", "action_type": "preview"},
        ],
    }


def _read_episode_stage(tool_name: str, _message: str, ctx: Mapping[str, Any]) -> dict[str, Any]:
    from gw.agent_runtime.adapters.pipeline_tools import sanitize_tool_result
    from gw.episode_pipeline import repository as ep_repo

    project_id = str(ctx.get("project_id") or ctx.get("projectId") or "").strip()
    episode_id = str(ctx.get("episode_id") or ctx.get("episodeId") or "").strip()
    pipeline_id = _resolve_pipeline_id(args=ctx, context=ctx)
    target_href = "/static/pages/production.html"
    if project_id:
        target_href += f"?project_id={project_id}"
        if episode_id:
            target_href += f"&episode_id={episode_id}"
    title = "剧本审阅结果" if tool_name == "episode_review_script" else "编导/分镜方案建议"
    if not pipeline_id:
        return {
            "found": False,
            "title": title,
            "summary": "未找到当前项目/分集对应的剧集流水线记录，请先在制片中心创建或选择分集。",
            "items": [],
            "actions": [{"label": "前往制片中心", "href": target_href, "action_type": "navigate"}],
        }
    detail = ep_repo.get_pipeline(pipeline_id)
    pipeline = detail.get("pipeline") if isinstance(detail, Mapping) and isinstance(detail.get("pipeline"), Mapping) else detail
    stage_code = ep_repo.normalize_stage_code(str(ctx.get("stage") or "S2").strip() or "S2")
    stage_resp = ep_repo.get_backbone_stage(pipeline_id, stage_code)
    stage_data = stage_resp.get("stage") if isinstance(stage_resp, Mapping) and isinstance(stage_resp.get("stage"), Mapping) else stage_resp
    content = (stage_data.get("current_content") or stage_data.get("content")) if isinstance(stage_data, Mapping) else {}
    content_dict = dict(content) if isinstance(content, Mapping) else {}
    stage_status = str(stage_data.get("status") or "pending")
    version = int(stage_data.get("version") or pipeline.get("version") or 1)
    drafts = list(stage_data.get("pending_drafts") or stage_data.get("drafts") or [])
    preview_text = sanitize_text(
        json.dumps(content_dict, ensure_ascii=False)[:180] if content_dict else "当前阶段尚无已落盘正文内容"
    )
    items = [{
        "id": f"{pipeline_id}:{stage_code}",
        "label": f"{pipeline.get('title') or pipeline_id} · {stage_code}（{stage_status} / v{version}）",
        "meta": preview_text,
    }]
    if drafts:
        items.append({
            "id": f"{pipeline_id}:{stage_code}:drafts",
            "label": f"待审草稿：{len(drafts)} 份",
            "meta": f"最新草稿 ID：{drafts[-1].get('draft_id', '-')}",
        })
    return {
        "found": True,
        "pipeline_id": pipeline_id,
        "stage_code": stage_code,
        "version": version,
        "stage_status": stage_status,
        "content": sanitize_tool_result(content_dict),
        "title": title,
        "summary": (
            f"已读取剧集流水线 {pipeline_id} 的 {stage_code} 阶段真源（状态：{stage_status}，当前版本 v{version}，草稿 {len(drafts)} 份），未改动正式版本。"
        ),
        "items": items,
        "actions": [{"label": "前往制片页查看", "href": target_href, "action_type": "navigate"}],
    }


def _collect_run_status_items(
    conn: Any, project_id: str, wanted_ids: set[str]
) -> tuple[list[dict[str, Any]], int]:
    if project_id:
        run_rows = conn.execute(
            "SELECT run_id, project_id, version, run_json FROM runs WHERE project_id = ? "
            "ORDER BY rowid DESC LIMIT 20",
            (project_id,),
        ).fetchall()
    else:
        run_rows = conn.execute(
            "SELECT run_id, project_id, version, run_json FROM runs ORDER BY rowid DESC LIMIT 20"
        ).fetchall()
    items: list[dict[str, Any]] = []
    failed_count = 0
    for r in run_rows:
        rid = str(r["run_id"])
        if wanted_ids and rid not in wanted_ids:
            continue
        try:
            run_obj = json.loads(r["run_json"])
        except Exception:
            run_obj = {}
        run_status = str(run_obj.get("status") or "unknown")
        err_reason = _latest_run_error_reason(conn, rid)
        if run_status in {"failed", "error", "aborted"} or err_reason:
            failed_count += 1
        meta = f"状态：{run_status} · 项目：{r['project_id']} · v{r['version']}"
        if err_reason:
            meta += f" · 原因：{err_reason}"
        items.append({
            "id": rid,
            "label": f"运行任务 {rid}",
            "status": run_status,
            "error_reason": err_reason or None,
            "meta": meta,
        })
    return items, failed_count


def _latest_run_error_reason(conn: Any, run_id: str) -> str:
    ev_rows = conn.execute(
        "SELECT event_json FROM events WHERE run_id = ? ORDER BY event_seq DESC LIMIT 10",
        (run_id,),
    ).fetchall()
    for ev in ev_rows:
        try:
            ev_obj = json.loads(ev["event_json"])
        except Exception as exc:
            logging.getLogger(__name__).debug("跳过损坏事件 JSON: %s", exc)
            continue
        payload = ev_obj.get("payload") if isinstance(ev_obj, Mapping) else None
        if isinstance(payload, Mapping) and (
            payload.get("error") or payload.get("error_message") or payload.get("reason")
        ):
            return sanitize_text(
                str(payload.get("error_message") or payload.get("error") or payload.get("reason"))
            )
    return ""


def _collect_plan_status_items(
    conn: Any, owner_key: str, wanted_ids: set[str]
) -> tuple[list[dict[str, Any]], int]:
    plan_rows = conn.execute(
        "SELECT plan_id, tool_name, status, error_code, error_message, updated_at "
        "FROM global_agent_plans WHERE owner_key = ? ORDER BY updated_at DESC LIMIT 10",
        (owner_key,),
    ).fetchall()
    items: list[dict[str, Any]] = []
    failed_count = 0
    for pr in plan_rows:
        pid = str(pr["plan_id"])
        if wanted_ids and pid not in wanted_ids:
            continue
        p_status = str(pr["status"] or "")
        err_msg = sanitize_text(str(pr["error_message"] or ""))
        if p_status == "failed":
            failed_count += 1
        meta = f"工具：{pr['tool_name']} · 状态：{p_status}"
        if pr["error_code"] or err_msg:
            meta += f" · 原因：{pr['error_code'] or ''} {err_msg}".strip()
        items.append({
            "id": pid,
            "label": f"计划卡 {pid}",
            "status": p_status,
            "error_reason": err_msg or None,
            "meta": meta,
        })
    return items, failed_count


def _read_task_status_inspect(
    integration: Any, _message: str, ctx: Mapping[str, Any]
) -> dict[str, Any]:
    owner_key = str(ctx.get("_owner_key") or "")
    project_id = str(ctx.get("project_id") or ctx.get("projectId") or "").strip()
    wanted_ids = {
        str(tid).strip()
        for tid in (ctx.get("activeTaskIds") or ctx.get("task_ids") or [])
        if str(tid).strip()
    }
    explicit_run = str(ctx.get("run_id") or ctx.get("task_id") or "").strip()
    if explicit_run:
        wanted_ids.add(explicit_run)

    with integration.database.connect() as conn:
        run_items, run_failed = _collect_run_status_items(conn, project_id, wanted_ids)
        plan_items, plan_failed = _collect_plan_status_items(conn, owner_key, wanted_ids)
    items = run_items + plan_items
    failed_count = run_failed + plan_failed
    found = len(items) > 0
    summary = (
        f"已从运行期数据库检出 {len(items)} 条真实任务/计划记录（其中异常或失败 {failed_count} 条）。"
        if found
        else "当前没有查到关联的后台运行任务或报错记录。"
    )
    return {
        "found": found,
        "total": len(items),
        "failed_count": failed_count,
        "title": "后台任务值班报告",
        "summary": summary,
        "items": items[:15],
        "actions": [{"label": "前往任务中心", "href": "/static/pages/collab.html", "action_type": "navigate"}],
    }


def _read_workbench_help_and_settings(_message: str, _ctx: Mapping[str, Any]) -> dict[str, Any]:
    from gw.settings.service import (
        AgentExecutionSettingsService,
        ChatGenerationSettingsService,
        strip_credential_fields,
    )

    agent_cfg = strip_credential_fields(AgentExecutionSettingsService().get_snapshot())
    chat_cfg = strip_credential_fields(ChatGenerationSettingsService().get_snapshot())
    agent_ver = agent_cfg.get("revision", agent_cfg.get("version", 1))
    chat_ver = chat_cfg.get("revision", chat_cfg.get("version", 1))
    agent_source = (
        agent_cfg.get("effective", {}).get("source")
        if isinstance(agent_cfg.get("effective"), Mapping)
        else agent_cfg.get("effective_source")
    ) or "default"
    chat_source = chat_cfg.get("source") or chat_cfg.get("effective_source") or "default"
    items = [
        {
            "id": "settings-agent-execution",
            "label": f"当前智能体调用上限：{agent_cfg.get('max_model_calls_per_run')} 次/轮（v{agent_ver}）",
            "meta": f"生效来源：{agent_source}",
            "href": "/static/pages/settings.html#section=general",
        },
        {
            "id": "settings-chat-generation",
            "label": f"当前剧集输出预算：{chat_cfg.get('max_output_tokens')} tokens（v{chat_ver}）",
            "meta": f"生效来源：{chat_source}",
            "href": "/static/pages/settings.html#section=general",
        },
        *[
            {"id": f"help-{idx}", "label": entry["title"], "meta": entry["summary"], "href": entry["href"]}
            for idx, entry in enumerate(_HELP_ENTRIES, start=1)
        ],
    ]
    return {
        "found": True,
        "title": "工作台向导与当前设置快照",
        "summary": (
            f"已读取当前真实设置快照（调用上限 {agent_cfg.get('max_model_calls_per_run')} 次/轮，"
            f"输出预算 {chat_cfg.get('max_output_tokens')} tokens）与本地帮助入口。"
        ),
        "settings_snapshot": {"agent_execution": agent_cfg, "chat_generation": chat_cfg},
        "items": items,
        "actions": [
            {"label": "打开系统设置", "href": "/static/pages/settings.html#section=general", "action_type": "navigate"},
            {"label": "打开智能体中心", "href": "/static/pages/agents.html", "action_type": "navigate"},
        ],
    }


def register_read_handlers(service: Any, *, integration: Any) -> None:
    """注册 6 个真实只读工具处理器。"""
    service.register_read_handler("asset_search", _read_asset_search)
    service.register_read_handler("asset_inspect_metadata", _read_asset_inspect_metadata)
    service.register_read_handler(
        "episode_review_script",
        lambda m, c: _read_episode_stage("episode_review_script", m, c),
    )
    service.register_read_handler(
        "episode_suggest_plan",
        lambda m, c: _read_episode_stage("episode_suggest_plan", m, c),
    )
    service.register_read_handler(
        "task_status_inspect",
        lambda m, c: _read_task_status_inspect(integration, m, c),
    )
    service.register_read_handler("workbench_help_and_settings", _read_workbench_help_and_settings)
