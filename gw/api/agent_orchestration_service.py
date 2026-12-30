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

"""剧集托管编排阶段推进、门禁暂停与桥接回写领域服务。"""

from __future__ import annotations

import json
from dataclasses import dataclass, field
from typing import Any

from gw.agent_episode.models import BACKBONE_TO_AGENT_STAGES
from gw.agent_runtime.models import (
    Identifier,
    InvocationLimits,
    MessageRole,
    ModelInvocationRequest,
    ModelMessage,
)
from gw.core.errors import CleanroomException
from gw.episode_pipeline import repository as episode_repo


@dataclass
class _OrchestrationContext:
    integration: Any
    run_id: str
    pipeline_id: str
    mode: str
    action: str
    stage_range: list[str]
    stop_gates: set[str]
    max_model_calls: int | None
    epoch: int
    calls_used: int = 0
    executed_stages: list[str] = field(default_factory=list)
    writebacks: list[dict[str, Any]] = field(default_factory=list)


async def _sync_terminal_or_paused_state(
    integration: Any, run_id: str, status_value: str
) -> None:
    if status_value in {"paused", "waiting_review"}:
        await integration._sync_episode_runtime_run_state(
            run_id, target="paused", reason=f"orchestration_{status_value}"
        )
    elif status_value == "completed":
        await integration._sync_episode_runtime_run_state(
            run_id, target="succeeded", reason="episode_orchestration_completed"
        )


async def _handle_stage_model_failure(
    ctx: _OrchestrationContext, stage_code: str, exc: Exception
) -> dict[str, Any]:
    live_after = episode_repo.get_orchestration(ctx.pipeline_id)
    if int(live_after["orchestration_epoch"]) != ctx.epoch or live_after["status"] not in {
        "queued",
        "running",
    }:
        await _sync_terminal_or_paused_state(
            ctx.integration, ctx.run_id, live_after["status"]
        )
        return {
            "status": live_after["status"],
            "executed_stages": ctx.executed_stages,
            "writebacks": ctx.writebacks,
            "model_calls_used": ctx.calls_used,
            "stopped_reason": "epoch_or_state_changed",
        }
    paused_err = episode_repo.update_orchestration_state(
        ctx.pipeline_id,
        expected_epoch=ctx.epoch,
        status="paused",
        current_stage=stage_code,
        model_calls_used=ctx.calls_used,
        error={
            "code": "MODEL_INVOCATION_FAILED",
            "message": f"阶段 {stage_code} 模型调用失败（已暂停等待恢复或人工介入）：{type(exc).__name__}",
            "stage_code": stage_code,
        },
    )
    await ctx.integration._sync_episode_runtime_run_state(
        ctx.run_id,
        target="paused",
        reason=f"MODEL_INVOCATION_FAILED:{stage_code}",
    )
    return {
        "status": paused_err["status"],
        "executed_stages": ctx.executed_stages,
        "writebacks": ctx.writebacks,
        "model_calls_used": ctx.calls_used,
        "error": paused_err["error"],
        "stopped_reason": "model_invocation_failed",
    }


def _build_stage_invocation_request(
    ctx: _OrchestrationContext, stage_code: str
) -> ModelInvocationRequest:
    snapshot = (
        ctx.integration.bridge._load_episode_backbone_snapshot(ctx.pipeline_id)
        if ctx.integration.bridge is not None
        else {}
    )
    return ModelInvocationRequest(
        invocation_id=f"ep:{ctx.run_id}:{stage_code}:{ctx.calls_used + 1}",
        idempotency_key=f"ep:{ctx.run_id}:{stage_code}:e{ctx.epoch}:{ctx.calls_used + 1}",
        model_ref=Identifier("episode-orchestrator"),
        messages=[
            ModelMessage(
                role=MessageRole.user,
                content=json.dumps(
                    {
                        "pipeline_id": ctx.pipeline_id,
                        "stage_code": stage_code,
                        "mode": ctx.mode,
                        "action": ctx.action,
                        "episode_backbone_snapshot": snapshot,
                    },
                    ensure_ascii=False,
                    sort_keys=True,
                ),
            )
        ],
        output_schema=None,
        tools=[],
        limits=InvocationLimits(max_output_tokens=1024, timeout_seconds=30),
    )


async def _writeback_stage_output(
    ctx: _OrchestrationContext, stage_code: str, content_payload: dict[str, Any]
) -> dict[str, Any] | None:
    agent_stages = BACKBONE_TO_AGENT_STAGES.get(stage_code)  # type: ignore[arg-type]
    if agent_stages and ctx.integration.bridge is not None:
        wb = ctx.integration.bridge.sync_stage_writeback(
            pipeline_id=ctx.pipeline_id,
            run_id=ctx.run_id,
            agent_stage=agent_stages[-1],
            content=content_payload,
            mode=ctx.mode,
            orchestration_epoch=ctx.epoch,
            summary=f"orchestration:{ctx.mode}:{ctx.action}:{stage_code}",
        )
        ctx.writebacks.append(wb)
        if not wb.get("written"):
            return {
                "status": episode_repo.get_orchestration(ctx.pipeline_id)["status"],
                "executed_stages": ctx.executed_stages,
                "writebacks": ctx.writebacks,
                "model_calls_used": ctx.calls_used,
                "stopped_reason": wb.get("rejected_reason") or "writeback_rejected",
            }
        return None
    return await _writeback_direct_backbone(ctx, stage_code, content_payload)


async def _writeback_direct_backbone(
    ctx: _OrchestrationContext, stage_code: str, content_payload: dict[str, Any]
) -> dict[str, Any] | None:
    try:
        if ctx.mode == "copilot":
            draft_res = episode_repo.record_stage_draft(
                ctx.pipeline_id,
                stage_code,
                content=content_payload,
                diff_summary=f"copilot:{stage_code}",
                run_id=ctx.run_id,
                expected_epoch=ctx.epoch,
            )
            ctx.writebacks.append(
                {
                    "written": True,
                    "writeback_kind": "copilot_draft",
                    "stage_code": stage_code,
                    "draft_id": draft_res["draft"]["draft_id"],
                }
            )
        else:
            cur_ver = int(
                episode_repo.get_backbone_stage(ctx.pipeline_id, stage_code)["stage"][
                    "version"
                ]
            )
            commit_res = episode_repo.commit_stage_version(
                ctx.pipeline_id,
                stage_code,
                content=content_payload,
                expected_version=cur_ver,
                source="agent_writeback",
                summary=f"orchestration:{ctx.mode}:{ctx.action}:{stage_code}",
                run_id=ctx.run_id,
                allow_while_active=True,
                expected_epoch=ctx.epoch,
            )
            ctx.writebacks.append(
                {
                    "written": True,
                    "writeback_kind": "stage_commit",
                    "stage_code": stage_code,
                    "stage_version": commit_res["stage"]["version"],
                }
            )
    except CleanroomException as exc:
        if exc.code in {"ORCHESTRATION_EPOCH_STALE", "VERSION_CONFLICT"}:
            live_after = episode_repo.get_orchestration(ctx.pipeline_id)
            if live_after["status"] in {"paused", "waiting_review"}:
                await ctx.integration._sync_episode_runtime_run_state(
                    ctx.run_id,
                    target="paused",
                    reason=f"writeback_fenced:{exc.code}",
                )
            return {
                "status": live_after["status"],
                "executed_stages": ctx.executed_stages,
                "writebacks": ctx.writebacks,
                "model_calls_used": ctx.calls_used,
                "stopped_reason": exc.code,
            }
        raise
    return None


async def _handle_post_stage_gate(
    ctx: _OrchestrationContext, stage_code: str, produced_text: str
) -> dict[str, Any] | None:
    if ctx.mode == "copilot":
        waiting = episode_repo.update_orchestration_state(
            ctx.pipeline_id,
            expected_epoch=ctx.epoch,
            status="waiting_review",
            current_stage=stage_code,
            waiting_gate_stage=stage_code,
            model_calls_used=ctx.calls_used,
        )
        await ctx.integration._sync_episode_runtime_run_state(
            ctx.run_id, target="paused", reason=f"copilot_draft_ready:{stage_code}"
        )
        return {
            "status": waiting["status"],
            "executed_stages": ctx.executed_stages,
            "writebacks": ctx.writebacks,
            "model_calls_used": ctx.calls_used,
            "stopped_reason": "copilot_draft_ready",
        }

    if ctx.mode != "stage_auto" and stage_code not in ctx.stop_gates:
        return None

    if ctx.max_model_calls is None or ctx.calls_used < int(ctx.max_model_calls):
        review_req = ModelInvocationRequest(
            invocation_id=f"ep:{ctx.run_id}:{stage_code}:review:{ctx.calls_used + 1}",
            idempotency_key=f"ep:{ctx.run_id}:{stage_code}:review:e{ctx.epoch}:{ctx.calls_used + 1}",
            model_ref=Identifier("episode-reviewer"),
            messages=[
                ModelMessage(
                    role=MessageRole.user,
                    content=f"review {stage_code}: {produced_text}",
                )
            ],
            output_schema=None,
            tools=[],
            limits=InvocationLimits(max_output_tokens=512, timeout_seconds=30),
        )
        try:
            await ctx.integration.gateway.invoke(review_req)
        except Exception as exc:
            return await _handle_stage_model_failure(ctx, stage_code, exc)
        ctx.calls_used += 1

    waiting = episode_repo.update_orchestration_state(
        ctx.pipeline_id,
        expected_epoch=ctx.epoch,
        status="waiting_review",
        current_stage=stage_code,
        waiting_gate_stage=stage_code,
        model_calls_used=ctx.calls_used,
    )
    await ctx.integration._sync_episode_runtime_run_state(
        ctx.run_id, target="paused", reason=f"stop_gate_reached:{stage_code}"
    )
    return {
        "status": waiting["status"],
        "waiting_gate_stage": waiting["waiting_gate_stage"],
        "executed_stages": ctx.executed_stages,
        "writebacks": ctx.writebacks,
        "model_calls_used": ctx.calls_used,
        "stopped_reason": "stop_gate_reached",
    }


async def _run_single_stage(
    ctx: _OrchestrationContext, stage_code: str
) -> dict[str, Any] | None:
    live_orch = episode_repo.get_orchestration(ctx.pipeline_id)
    if int(live_orch["orchestration_epoch"]) != ctx.epoch or live_orch["status"] not in {
        "queued",
        "running",
    }:
        return {
            "status": live_orch["status"],
            "executed_stages": ctx.executed_stages,
            "writebacks": ctx.writebacks,
            "stopped_reason": "epoch_or_state_changed",
        }
    if ctx.max_model_calls is not None and ctx.calls_used >= int(ctx.max_model_calls):
        paused = episode_repo.update_orchestration_state(
            ctx.pipeline_id,
            expected_epoch=ctx.epoch,
            status="paused",
            current_stage=stage_code,
            model_calls_used=ctx.calls_used,
            error={
                "code": "MAX_MODEL_CALLS_REACHED",
                "message": f"达到本次托管模型调用上限 {ctx.max_model_calls}",
            },
        )
        await ctx.integration._sync_episode_runtime_run_state(
            ctx.run_id,
            target="paused",
            reason=f"MAX_MODEL_CALLS_REACHED:{ctx.max_model_calls}",
        )
        return {
            "status": paused["status"],
            "executed_stages": ctx.executed_stages,
            "writebacks": ctx.writebacks,
            "model_calls_used": ctx.calls_used,
            "stopped_reason": "max_model_calls_reached",
        }

    inv_req = _build_stage_invocation_request(ctx, stage_code)
    try:
        inv_res = await ctx.integration.gateway.invoke(inv_req)
    except Exception as exc:
        return await _handle_stage_model_failure(ctx, stage_code, exc)
    ctx.calls_used += 1
    produced_text = str(inv_res.content or "")
    content_payload: dict[str, Any] = {
        "text": produced_text,
        "stage_code": stage_code,
        "action": ctx.action,
    }
    stopped = await _writeback_stage_output(ctx, stage_code, content_payload)
    if stopped is not None:
        return stopped

    ctx.executed_stages.append(stage_code)
    episode_repo.update_orchestration_state(
        ctx.pipeline_id,
        expected_epoch=ctx.epoch,
        current_stage=stage_code,
        model_calls_used=ctx.calls_used,
    )
    return await _handle_post_stage_gate(ctx, stage_code, produced_text)


async def drive_episode_orchestration(
    integration: Any, run_id: str
) -> dict[str, Any]:
    """按 host_episode_orchestrations 驱动 S1～S6 阶段推进、门禁暂停、预算上限与桥接自动回写。"""
    binding = integration.get_episode_orchestration_binding(run_id)
    if binding is None:
        raise CleanroomException(404, "ORCHESTRATION_NOT_FOUND", "未找到剧集托管绑定")
    ctx = _OrchestrationContext(
        integration=integration,
        run_id=run_id,
        pipeline_id=binding["pipeline_id"],
        mode=binding["mode"],
        action=binding["action"],
        stage_range=list(binding["stage_range"] or []),
        stop_gates=set(binding["stop_gates"] or []),
        max_model_calls=binding["max_model_calls"],
        epoch=int(binding["orchestration_epoch"]),
    )
    orch = episode_repo.get_orchestration(ctx.pipeline_id)
    if int(orch["orchestration_epoch"]) != ctx.epoch or orch["status"] not in {
        "queued",
        "running",
    }:
        await _sync_terminal_or_paused_state(integration, run_id, orch["status"])
        return {
            "status": orch["status"],
            "executed_stages": [],
            "stopped_reason": "not_running",
        }

    start_stage = orch.get("current_stage") or (
        ctx.stage_range[0] if ctx.stage_range else "S1"
    )
    pending_stages = (
        ctx.stage_range[ctx.stage_range.index(start_stage) :]
        if start_stage in ctx.stage_range
        else list(ctx.stage_range)
    )
    ctx.calls_used = int(orch.get("model_calls_used") or 0)

    for stage_code in pending_stages:
        stopped = await _run_single_stage(ctx, stage_code)
        if stopped is not None:
            return stopped

    done = episode_repo.update_orchestration_state(
        ctx.pipeline_id,
        expected_epoch=ctx.epoch,
        status="completed",
        model_calls_used=ctx.calls_used,
        clear_active=True,
    )
    await integration._sync_episode_runtime_run_state(
        run_id, target="succeeded", reason="episode_orchestration_completed"
    )
    return {
        "status": done["status"],
        "executed_stages": ctx.executed_stages,
        "writebacks": ctx.writebacks,
        "model_calls_used": ctx.calls_used,
        "stopped_reason": "completed",
    }
