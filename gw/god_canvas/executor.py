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

"""智能画布真实节点执行器与 DAG 级联调度器。

职责：
1. 支持 SINGLE（单节点试跑）与 CASCADE（DAG 拓扑级联 + Gate 门禁暂停/恢复）；
2. 复用仓库既有能力（chat_runtime、即梦 CLI、animatic_generate/TTS、god_workflow、gate_node）；
3. 通过 QIN-754 分桶解析器原子落盘至项目工作区并登记统一资产台账；
4. 关联剧集时兼容回写 S3～S5 阶段引用（不修改 gw/episode_pipeline/*）。
"""

from __future__ import annotations

import base64
import copy
import hashlib
import json
import logging
import os
import re
import threading
from collections import deque
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from gw.core.errors import CleanroomException
from gw.core.storage import (
    PROJECT_WORKSPACE_BUCKETS,
    format_project_media_relative_path,
    resolve_project_workspace_dir,
)
from gw.god_canvas.catalog import validate_node_params
from gw.god_canvas.gate_node import (
    GateEvaluationError,
    resolve_gate_active_subgraph,
)
from gw.god_canvas.models import CanvasNode, CanvasNodeKind, CanvasTopology
from gw.god_canvas.tasks import SmartCanvasRunMode, TaskStatus

logger = logging.getLogger(__name__)

_ASCII_SLUG_RE = re.compile(r"[^A-Za-z0-9._-]+")

_DEFAULT_BUCKET_BY_KIND: dict[str, str] = {
    CanvasNodeKind.IMAGE_GENERATE.value: "02_references",
    CanvasNodeKind.CONTACT_SHEET.value: "02_references",
    CanvasNodeKind.WORKFLOW_TOOL.value: "02_references",
    CanvasNodeKind.AUDIO_TTS.value: "03_animatic",
    CanvasNodeKind.VIDEO_I2V.value: "04_clips",
    CanvasNodeKind.PROJECT_EXPORT.value: "05_exports",
}

_DEFAULT_EXT_BY_KIND: dict[str, str] = {
    CanvasNodeKind.IMAGE_GENERATE.value: ".png",
    CanvasNodeKind.CONTACT_SHEET.value: ".json",
    CanvasNodeKind.WORKFLOW_TOOL.value: ".png",
    CanvasNodeKind.AUDIO_TTS.value: ".wav",
    CanvasNodeKind.VIDEO_I2V.value: ".mp4",
    CanvasNodeKind.PROJECT_EXPORT.value: ".json",
}

_MEDIA_KIND_BY_NODE_KIND: dict[str, str] = {
    CanvasNodeKind.IMAGE_GENERATE.value: "image",
    CanvasNodeKind.CONTACT_SHEET.value: "document",
    CanvasNodeKind.WORKFLOW_TOOL.value: "image",
    CanvasNodeKind.AUDIO_TTS.value: "audio",
    CanvasNodeKind.VIDEO_I2V.value: "video",
    CanvasNodeKind.PROJECT_EXPORT.value: "document",
}

# 1x1 透明 PNG，仅在无二进制内容但节点需生成占位校验清单外不使用
_SAFE_FILENAME_MAX = 80


class NodeExecutionError(Exception):
    """带结构化错误码的节点执行异常。"""

    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code
        self.message = message


def _safe_ascii_filename(prefix: str, job_id: str, entity_id: str, ext: str) -> str:
    """按 GLOBAL-NAMING-SPEC 生成纯 ASCII 安全单段文件名。"""
    clean_prefix = _ASCII_SLUG_RE.sub("_", prefix).strip("._-") or "artifact"
    clean_job = _ASCII_SLUG_RE.sub("_", job_id).strip("._-") or "job"
    clean_entity = _ASCII_SLUG_RE.sub("_", entity_id).strip("._-") or "node"
    clean_ext = ext if ext.startswith(".") else f".{ext}"
    clean_ext = _ASCII_SLUG_RE.sub("", clean_ext)
    if not clean_ext.startswith("."):
        clean_ext = ".bin"
    stem = f"{clean_prefix}_{clean_job}_{clean_entity}"[:_SAFE_FILENAME_MAX]
    return f"{stem}{clean_ext}"


def _node_kind_str(node: CanvasNode) -> str:
    return node.kind.value if isinstance(node.kind, CanvasNodeKind) else str(node.kind)


def _node_params(node: CanvasNode) -> dict[str, Any]:
    raw = node.model_dump(mode="json")
    params = raw.get("params")
    merged = validate_node_params(_node_kind_str(node), params if isinstance(params, dict) else {})
    # 兼容直接挂在节点顶层的字段（如 text / prompt / condition / asset_id）
    for key in (
        "text",
        "prompt",
        "negative_prompt",
        "asset_id",
        "display_path",
        "condition",
        "workflow_id",
        "bucket",
        "episode_code",
        "export_name",
        "shot_code",
        "shot_size",
        "duration_sec",
        "aspect_ratio",
        "model",
        "provider_id",
        "voice",
    ):
        if key in raw and raw[key] is not None and key not in (params or {}):
            merged[key] = raw[key]
    if node.refs and node.refs.asset_id and not merged.get("asset_id"):
        merged["asset_id"] = node.refs.asset_id
    return merged


def plan_execution_order(
    topology: CanvasTopology,
    entry_nodes: list[str],
    run_mode: SmartCanvasRunMode,
) -> list[tuple[CanvasNode, int]]:
    """根据运行模式生成确定性 DAG 执行序列；若存在环路抛出 409 CANVAS_CYCLE_DETECTED。"""
    node_map = {node.entity_id: node for node in topology.nodes}
    missing = [nid for nid in entry_nodes if nid not in node_map]
    if missing:
        raise CleanroomException(
            409,
            "TASK_PRECONDITION_FAILED",
            f"任务入口节点不存在: {', '.join(missing)}",
        )

    if run_mode == SmartCanvasRunMode.SINGLE:
        unique: list[tuple[CanvasNode, int]] = []
        seen: set[str] = set()
        for nid in entry_nodes:
            if nid not in seen:
                seen.add(nid)
                unique.append((node_map[nid], len(unique)))
        return unique

    # CASCADE：从 entry_nodes 出发收集所有可达下游节点形成诱导子图
    adj: dict[str, list[str]] = {nid: [] for nid in node_map}
    for conn in topology.connections:
        if conn.from_node in adj and conn.to_node in node_map:
            adj[conn.from_node].append(conn.to_node)

    reachable: set[str] = set()
    queue: deque[str] = deque()
    for nid in entry_nodes:
        if nid not in reachable:
            reachable.add(nid)
            queue.append(nid)
    while queue:
        cur = queue.popleft()
        for nxt in adj.get(cur, ()):
            if nxt not in reachable:
                reachable.add(nxt)
                queue.append(nxt)

    # Kahn 拓扑排序（诱导子图内检测环路）
    in_degree: dict[str, int] = {nid: 0 for nid in reachable}
    sub_adj: dict[str, list[str]] = {nid: [] for nid in reachable}
    for conn in topology.connections:
        if conn.from_node in reachable and conn.to_node in reachable:
            sub_adj[conn.from_node].append(conn.to_node)
            in_degree[conn.to_node] += 1

    # 保持入口节点与拓扑声明顺序的确定性
    topo_index = {node.entity_id: idx for idx, node in enumerate(topology.nodes)}
    ready = sorted(
        [nid for nid, deg in in_degree.items() if deg == 0],
        key=lambda nid: topo_index.get(nid, 0),
    )
    ordered_ids: list[str] = []
    while ready:
        cur = ready.pop(0)
        ordered_ids.append(cur)
        for nxt in sub_adj[cur]:
            in_degree[nxt] -= 1
            if in_degree[nxt] == 0:
                ready.append(nxt)
                ready.sort(key=lambda nid: topo_index.get(nid, 0))

    if len(ordered_ids) != len(reachable):
        raise CleanroomException(
            409,
            "CANVAS_CYCLE_DETECTED",
            "画布级联拓扑存在环路，无法按 DAG 执行",
        )

    return [(node_map[nid], idx) for idx, nid in enumerate(ordered_ids)]


def _default_llm_complete(payload: dict[str, Any]) -> dict[str, Any]:
    from gw.ai import chat_runtime

    return chat_runtime.complete(payload, agent=False)


def _default_image_generate(payload: dict[str, Any]) -> dict[str, Any]:
    from gw.core import cli_runtime

    return cli_runtime.jimeng_submit_image(
        prompt=str(payload.get("prompt") or ""),
        model_version=str(payload.get("model") or ""),
        aspect_ratio=str(payload.get("aspect_ratio") or "16:9"),
        resolution_type=str(payload.get("resolution_type") or "2k"),
        images=payload.get("images") or None,
        endpoint="/api/canvases/tasks/image_generate",
    )


def _default_video_i2v(payload: dict[str, Any]) -> dict[str, Any]:
    from gw.core import cli_runtime

    submit_fn = getattr(cli_runtime, "jimeng_submit_video", None)
    if callable(submit_fn):
        return submit_fn(
            prompt=str(payload.get("prompt") or ""),
            model_version=str(payload.get("model") or ""),
            aspect_ratio=str(payload.get("aspect_ratio") or "16:9"),
            images=payload.get("images") or None,
            endpoint="/api/canvases/tasks/video_i2v",
        )
    raise NodeExecutionError(
        "VIDEO_PROVIDER_NOT_CONFIGURED",
        "视频生成 CLI/队列适配器尚未配置",
    )


def _default_audio_tts(payload: dict[str, Any]) -> dict[str, Any]:
    from gw.episode_pipeline import service as ep_service

    pipeline_id = str(payload.get("pipeline_id") or "").strip()
    if pipeline_id:
        return ep_service.generate_animatic(pipeline_id, payload)
    raise NodeExecutionError(
        "TTS_PROVIDER_NOT_CONFIGURED",
        "未提供可执行的 animatic/TTS 管线参数或语音合成适配器",
    )


_WORKFLOW_TOOL_RUNNER: Callable[[dict[str, Any]], dict[str, Any]] | None = None


def register_workflow_tool_runner(
    runner: Callable[[dict[str, Any]], dict[str, Any]],
) -> None:
    """由 API 装配层注册 god_workflow 执行回调，避免 god_canvas -> god_workflow 循环依赖。"""
    global _WORKFLOW_TOOL_RUNNER
    _WORKFLOW_TOOL_RUNNER = runner


def _default_workflow_tool(payload: dict[str, Any]) -> dict[str, Any]:
    workflow_id = str(payload.get("workflow_id") or "").strip()
    if not workflow_id:
        raise NodeExecutionError("WORKFLOW_ID_REQUIRED", "workflow_tool 节点缺少 workflow_id")
    if _WORKFLOW_TOOL_RUNNER is None:
        raise NodeExecutionError(
            "WORKFLOW_RUNNER_NOT_CONFIGURED",
            "workflow_tool 执行桥接尚未注册",
        )
    return _WORKFLOW_TOOL_RUNNER(payload)


def _default_write_artifact(
    *,
    project_id: str,
    project_name: str,
    bucket: str,
    filename: str,
    content: bytes,
    episode_code: str | None = None,
) -> tuple[Path, str]:
    """原子落盘产物至 Wave A 项目工作区并返回（物理路径, 受管逻辑路径）。"""
    if bucket not in PROJECT_WORKSPACE_BUCKETS:
        raise NodeExecutionError("INVALID_PROJECT_BUCKET", f"非法项目分桶：{bucket}")
    target_dir = resolve_project_workspace_dir(
        project_id,
        project_name,
        bucket,
        episode_code=episode_code,
        create=True,
    )
    display_path = format_project_media_relative_path(
        project_id,
        project_name,
        bucket,
        filename,
        episode_code=episode_code,
    )
    target_file = target_dir / filename
    tmp_file = target_dir / f".{filename}.tmp"
    try:
        with tmp_file.open("wb") as stream:
            stream.write(content)
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(tmp_file, target_file)
    except OSError as exc:
        try:
            tmp_file.unlink(missing_ok=True)
        except OSError:
            pass
        raise NodeExecutionError(
            "ARTIFACT_WRITE_FAILED", f"产物写盘失败: {exc}"
        ) from exc
    return target_file, display_path


def _default_register_asset(
    *,
    project_id: str,
    bucket: str,
    display_path: str,
    name: str,
    kind: str,
    sha256: str,
    episode_code: str | None = None,
    metadata: dict[str, Any] | None = None,
) -> dict[str, Any]:
    from gw.asset_registry import repository as asset_repo

    return asset_repo.register_project_media_asset(
        project_id=project_id,
        bucket=bucket,
        display_path=display_path,
        name=name,
        kind=kind,
        sha256=sha256,
        episode_code=episode_code,
        metadata=metadata,
    )


def _default_episode_writeback(
    *,
    pipeline_id: str,
    stage_id: str,
    asset_ids: list[str],
    job_id: str,
    output_text: str = "",
) -> dict[str, Any] | None:
    """兼容回写 gw.episode_pipeline.repository 既有阶段接口（不依赖 QIN-763 新方法）。"""
    from gw.episode_pipeline import repository as ep_repo

    try:
        fetched = ep_repo.get_pipeline(pipeline_id)
    except CleanroomException:
        return None
    pipeline = fetched.get("pipeline") if isinstance(fetched.get("pipeline"), dict) else fetched
    stages = pipeline.get("stages") or []
    target_stage = next(
        (
            st
            for st in stages
            if st.get("stage_id") == stage_id
            or st.get("stage") == stage_id
            or st.get("stage_key") == stage_id
            or st.get("key") == stage_id
        ),
        None,
    )
    if target_stage is None:
        return None
    resolved_stage_id = str(target_stage.get("stage_id") or stage_id)
    status_val = str(target_stage.get("status") or "")
    stage_ver = int(target_stage.get("version") or 1)
    if status_val == "pending":
        started = ep_repo.start_stage(
            pipeline_id,
            resolved_stage_id,
            {"expected_version": stage_ver, "source_job_id": job_id},
        )
        stage_ver = int(started.get("stage", {}).get("version") or (stage_ver + 1))
        status_val = "running"
    if status_val == "running":
        return ep_repo.complete_stage(
            pipeline_id,
            resolved_stage_id,
            {
                "expected_version": stage_ver,
                "status": "completed",
                "output_asset_ids": list(asset_ids),
                "output_text": output_text,
                "source_job_id": job_id,
                "message": f"由画布任务 {job_id} 自动回写",
            },
        )
    return None


@dataclass
class CanvasNodeAdapters:
    """可注入后端能力适配器集合，生产默认绑定仓库真实实现。"""

    llm_complete: Callable[[dict[str, Any]], dict[str, Any]] = _default_llm_complete
    image_generate: Callable[[dict[str, Any]], dict[str, Any]] = _default_image_generate
    video_i2v: Callable[[dict[str, Any]], dict[str, Any]] = _default_video_i2v
    audio_tts: Callable[[dict[str, Any]], dict[str, Any]] = _default_audio_tts
    workflow_tool: Callable[[dict[str, Any]], dict[str, Any]] = _default_workflow_tool
    write_artifact: Callable[..., tuple[Path, str]] = _default_write_artifact
    register_asset: Callable[..., dict[str, Any]] = _default_register_asset
    episode_writeback: Callable[..., dict[str, Any] | None] = _default_episode_writeback


class CanvasWorkflowExecutor:
    """智能画布异步 DAG 执行器。"""

    def __init__(self, adapters: CanvasNodeAdapters | None = None) -> None:
        self.adapters = adapters or CanvasNodeAdapters()
        self._lock = threading.RLock()
        self._cancel_events: dict[str, threading.Event] = {}
        self._threads: dict[str, threading.Thread] = {}

    def request_cancel(self, job_id: str) -> None:
        with self._lock:
            ev = self._cancel_events.get(job_id)
            if ev is None:
                ev = threading.Event()
                self._cancel_events[job_id] = ev
            ev.set()

    def is_cancelled(self, job_id: str) -> bool:
        with self._lock:
            ev = self._cancel_events.get(job_id)
            return bool(ev and ev.is_set())

    def wait_for_job(self, job_id: str, timeout: float = 10.0) -> bool:
        with self._lock:
            thread = self._threads.get(job_id)
        if thread is None:
            return True
        thread.join(timeout=timeout)
        return not thread.is_alive()

    def start_job(
        self,
        *,
        job_id: str,
        topology: CanvasTopology,
        project_id: str,
        project_name: str,
        entry_nodes: list[str],
        run_mode: SmartCanvasRunMode,
        inputs: dict[str, Any],
        update_job_fn: Callable[..., Any],
        update_node_fn: Callable[..., Any],
        get_job_fn: Callable[[str], Any],
        prior_outputs: dict[str, dict[str, Any]] | None = None,
        resume_gate_node_id: str | None = None,
        resume_decision: dict[str, Any] | None = None,
    ) -> None:
        """启动受控后台执行线程推进任务状态。"""
        with self._lock:
            cancel_event = threading.Event()
            self._cancel_events[job_id] = cancel_event

        thread = threading.Thread(
            target=self._run_job_safe,
            kwargs={
                "job_id": job_id,
                "topology": copy.deepcopy(topology),
                "project_id": project_id,
                "project_name": project_name,
                "entry_nodes": list(entry_nodes),
                "run_mode": run_mode,
                "inputs": copy.deepcopy(inputs),
                "cancel_event": cancel_event,
                "update_job_fn": update_job_fn,
                "update_node_fn": update_node_fn,
                "get_job_fn": get_job_fn,
                "prior_outputs": copy.deepcopy(prior_outputs or {}),
                "resume_gate_node_id": resume_gate_node_id,
                "resume_decision": copy.deepcopy(resume_decision)
                if resume_decision is not None
                else None,
            },
            name=f"gw-canvas-{job_id}",
            daemon=True,
        )
        with self._lock:
            self._threads[job_id] = thread
        thread.start()

    def _run_job_safe(
        self,
        *,
        job_id: str,
        topology: CanvasTopology,
        project_id: str,
        project_name: str,
        entry_nodes: list[str],
        run_mode: SmartCanvasRunMode,
        inputs: dict[str, Any],
        cancel_event: threading.Event,
        update_job_fn: Callable[..., Any],
        update_node_fn: Callable[..., Any],
        get_job_fn: Callable[[str], Any],
        prior_outputs: dict[str, dict[str, Any]],
        resume_gate_node_id: str | None,
        resume_decision: dict[str, Any] | None,
    ) -> None:
        try:
            self._execute_plan(
                job_id=job_id,
                topology=topology,
                project_id=project_id,
                project_name=project_name,
                entry_nodes=entry_nodes,
                run_mode=run_mode,
                inputs=inputs,
                cancel_event=cancel_event,
                update_job_fn=update_job_fn,
                update_node_fn=update_node_fn,
                get_job_fn=get_job_fn,
                prior_outputs=prior_outputs,
                resume_gate_node_id=resume_gate_node_id,
                resume_decision=resume_decision,
            )
        except Exception as exc:
            logger.exception("画布任务 %s 执行异常: %s", job_id, type(exc).__name__)
            try:
                cur = get_job_fn(job_id)
                if cur and cur.state not in (
                    TaskStatus.COMPLETED.value,
                    TaskStatus.FAILED.value,
                    TaskStatus.CANCELLED.value,
                ):
                    update_job_fn(
                        job_id,
                        TaskStatus.FAILED.value,
                        error=str(exc),
                        error_code="CANVAS_EXECUTION_ERROR",
                    )
            except Exception:
                pass
        finally:
            with self._lock:
                self._threads.pop(job_id, None)

    def _execute_plan(
        self,
        *,
        job_id: str,
        topology: CanvasTopology,
        project_id: str,
        project_name: str,
        entry_nodes: list[str],
        run_mode: SmartCanvasRunMode,
        inputs: dict[str, Any],
        cancel_event: threading.Event,
        update_job_fn: Callable[..., Any],
        update_node_fn: Callable[..., Any],
        get_job_fn: Callable[[str], Any],
        prior_outputs: dict[str, dict[str, Any]],
        resume_gate_node_id: str | None,
        resume_decision: dict[str, Any] | None,
    ) -> None:
        if cancel_event.is_set():
            return
        cur_job = get_job_fn(job_id)
        if cur_job is None or cur_job.state == TaskStatus.CANCELLED.value:
            return
        if cur_job.state != TaskStatus.RUNNING.value:
            update_job_fn(job_id, TaskStatus.RUNNING.value, preserve_result=True)

        plan = plan_execution_order(topology, entry_nodes, run_mode)
        node_outputs: dict[str, dict[str, Any]] = dict(prior_outputs)
        all_assets: list[str] = []
        skipped_nodes: set[str] = set()
        episode_code = inputs.get("episode_code")
        pipeline_id = inputs.get("pipeline_id")
        stage_id = inputs.get("stage_id")

        # 若为 resume，恢复已完成节点的输出与资产列表
        if cur_job.node_states:
            for eid, nstate in cur_job.node_states.items():
                if nstate.get("state") == "completed":
                    if isinstance(nstate.get("output"), dict):
                        node_outputs[eid] = copy.deepcopy(nstate["output"])
                    for aid in nstate.get("output_asset_ids") or []:
                        if aid not in all_assets:
                            all_assets.append(aid)
                elif nstate.get("state") == "skipped":
                    skipped_nodes.add(eid)

        # 建立反向入边映射，供下游节点收集上游产物
        incoming: dict[str, list[str]] = {n.entity_id: [] for n, _ in plan}
        for conn in topology.connections:
            if conn.to_node in incoming:
                incoming[conn.to_node].append(conn.from_node)

        for idx, (node, topo_order) in enumerate(plan):
            eid = node.entity_id
            kind_str = _node_kind_str(node)

            if cancel_event.is_set():
                # 取消后不再调度后续节点
                self._mark_remaining_cancelled(plan[idx:], job_id, update_node_fn)
                return

            existing_state = (cur_job.node_states or {}).get(eid, {}).get("state")
            if existing_state == "completed" and eid != resume_gate_node_id:
                continue
            if eid in skipped_nodes:
                update_node_fn(
                    job_id,
                    eid,
                    state="skipped",
                    kind=kind_str,
                    topo_order=topo_order,
                    mark_finished=True,
                )
                continue

            upstream_data = {
                src: node_outputs[src]
                for src in incoming.get(eid, ())
                if src in node_outputs
            }
            update_node_fn(
                job_id,
                eid,
                state="running",
                kind=kind_str,
                topo_order=topo_order,
                inputs=upstream_data,
                mark_started=True,
            )

            # Gate 节点特殊处理：无决策时进入 waiting_review 暂停下游
            if kind_str == CanvasNodeKind.GATE.value:
                gate_decision = (
                    resume_decision
                    if eid == resume_gate_node_id
                    else self._extract_preconfigured_gate_decision(eid, inputs)
                )
                if gate_decision is None:
                    update_node_fn(
                        job_id,
                        eid,
                        state="waiting_review",
                        kind=kind_str,
                        topo_order=topo_order,
                        output={"awaiting_review": True, "node_id": eid},
                    )
                    update_job_fn(
                        job_id,
                        TaskStatus.WAITING_REVIEW.value,
                        result={
                            "waiting_gate_node_id": eid,
                            "node_outputs": node_outputs,
                            "output_asset_ids": list(all_assets),
                        },
                    )
                    return

                try:
                    evaluation, gate_skipped = resolve_gate_active_subgraph(
                        node.model_dump(mode="json"),
                        gate_decision,
                        topology.connections,
                        nodes=[n.model_dump(mode="json") for n in topology.nodes],
                    )
                except GateEvaluationError as exc:
                    update_node_fn(
                        job_id,
                        eid,
                        state="failed",
                        kind=kind_str,
                        topo_order=topo_order,
                        error_code="GATE_EVALUATION_FAILED",
                        error_message=str(exc),
                        mark_finished=True,
                    )
                    self._mark_remaining_skipped(plan[idx + 1 :], job_id, update_node_fn)
                    update_job_fn(
                        job_id,
                        TaskStatus.FAILED.value,
                        error=str(exc),
                        error_code="GATE_EVALUATION_FAILED",
                    )
                    return

                skipped_nodes.update(gate_skipped)
                gate_out = {
                    "branch": evaluation.branch,
                    "triggered_node_ids": list(evaluation.triggered_node_ids),
                    "skipped_node_ids": sorted(gate_skipped),
                    "elapsed_ms": evaluation.elapsed_ms,
                }
                node_outputs[eid] = gate_out
                update_node_fn(
                    job_id,
                    eid,
                    state="completed",
                    kind=kind_str,
                    topo_order=topo_order,
                    output=gate_out,
                    mark_finished=True,
                )
                continue

            # 普通节点执行
            try:
                node_out, produced_assets = self._execute_single_node(
                    job_id=job_id,
                    node=node,
                    upstream=upstream_data,
                    project_id=project_id,
                    project_name=project_name,
                    job_inputs=inputs,
                    episode_code=episode_code,
                    pipeline_id=pipeline_id,
                    stage_id=stage_id,
                )
            except NodeExecutionError as exc:
                update_node_fn(
                    job_id,
                    eid,
                    state="failed",
                    kind=kind_str,
                    topo_order=topo_order,
                    error_code=exc.code,
                    error_message=exc.message,
                    mark_finished=True,
                )
                self._mark_remaining_skipped(plan[idx + 1 :], job_id, update_node_fn)
                update_job_fn(
                    job_id,
                    TaskStatus.FAILED.value,
                    result={
                        "failed_node_id": eid,
                        "node_outputs": node_outputs,
                        "output_asset_ids": list(all_assets),
                    },
                    error=exc.message,
                    error_code=exc.code,
                )
                return
            except CleanroomException as exc:
                update_node_fn(
                    job_id,
                    eid,
                    state="failed",
                    kind=kind_str,
                    topo_order=topo_order,
                    error_code=exc.code,
                    error_message=exc.message,
                    mark_finished=True,
                )
                self._mark_remaining_skipped(plan[idx + 1 :], job_id, update_node_fn)
                update_job_fn(
                    job_id,
                    TaskStatus.FAILED.value,
                    result={
                        "failed_node_id": eid,
                        "node_outputs": node_outputs,
                        "output_asset_ids": list(all_assets),
                    },
                    error=exc.message,
                    error_code=exc.code,
                )
                return
            except Exception as exc:
                update_node_fn(
                    job_id,
                    eid,
                    state="failed",
                    kind=kind_str,
                    topo_order=topo_order,
                    error_code="NODE_EXECUTION_FAILED",
                    error_message=str(exc),
                    mark_finished=True,
                )
                self._mark_remaining_skipped(plan[idx + 1 :], job_id, update_node_fn)
                update_job_fn(
                    job_id,
                    TaskStatus.FAILED.value,
                    result={
                        "failed_node_id": eid,
                        "node_outputs": node_outputs,
                        "output_asset_ids": list(all_assets),
                    },
                    error=str(exc),
                    error_code="NODE_EXECUTION_FAILED",
                )
                return

            if cancel_event.is_set():
                # 节点刚返回但任务已被取消：不再推进下游，保持 cancelled 终态
                self._mark_remaining_cancelled(plan[idx + 1 :], job_id, update_node_fn)
                return

            node_outputs[eid] = node_out
            for aid in produced_assets:
                if aid not in all_assets:
                    all_assets.append(aid)

            update_node_fn(
                job_id,
                eid,
                state="completed",
                kind=kind_str,
                topo_order=topo_order,
                output=node_out,
                output_asset_ids=produced_assets,
                mark_finished=True,
            )

        if cancel_event.is_set():
            return

        # 若任务绑定了剧集管线 S3~S5 阶段且有产出，自动同步回写
        writeback_result = None
        if pipeline_id and stage_id and (all_assets or node_outputs):
            last_text = ""
            for out in reversed(list(node_outputs.values())):
                if isinstance(out.get("text"), str) and out["text"]:
                    last_text = out["text"]
                    break
            writeback_result = self.adapters.episode_writeback(
                pipeline_id=str(pipeline_id),
                stage_id=str(stage_id),
                asset_ids=list(all_assets),
                job_id=job_id,
                output_text=last_text,
            )

        update_job_fn(
            job_id,
            TaskStatus.COMPLETED.value,
            result={
                "node_outputs": node_outputs,
                "output_asset_ids": list(all_assets),
                "episode_writeback": writeback_result,
            },
        )

    @staticmethod
    def _extract_preconfigured_gate_decision(
        entity_id: str, inputs: dict[str, Any]
    ) -> dict[str, Any] | None:
        decisions = inputs.get("gate_decisions")
        if isinstance(decisions, dict) and isinstance(decisions.get(entity_id), dict):
            return decisions[entity_id]
        return None

    @staticmethod
    def _mark_remaining_skipped(
        remaining: list[tuple[CanvasNode, int]],
        job_id: str,
        update_node_fn: Callable[..., Any],
    ) -> None:
        for node, topo_order in remaining:
            update_node_fn(
                job_id,
                node.entity_id,
                state="skipped",
                kind=_node_kind_str(node),
                topo_order=topo_order,
                mark_finished=True,
            )

    @staticmethod
    def _mark_remaining_cancelled(
        remaining: list[tuple[CanvasNode, int]],
        job_id: str,
        update_node_fn: Callable[..., Any],
    ) -> None:
        for node, topo_order in remaining:
            update_node_fn(
                job_id,
                node.entity_id,
                state="cancelled",
                kind=_node_kind_str(node),
                topo_order=topo_order,
                mark_finished=True,
            )

    def _collect_upstream_text(self, upstream: dict[str, dict[str, Any]]) -> str:
        parts: list[str] = []
        for out in upstream.values():
            for key in ("text", "prompt", "camera_prompt", "shot_spec"):
                val = out.get(key)
                if isinstance(val, str) and val.strip():
                    parts.append(val.strip())
                    break
        return "\n".join(parts)

    def _collect_upstream_assets(
        self, upstream: dict[str, dict[str, Any]]
    ) -> list[str]:
        assets: list[str] = []
        for out in upstream.values():
            aid = out.get("asset_id")
            if isinstance(aid, str) and aid and aid not in assets:
                assets.append(aid)
            for item in out.get("output_asset_ids") or []:
                if isinstance(item, str) and item and item not in assets:
                    assets.append(item)
        return assets

    def _persist_and_register_artifact(
        self,
        *,
        job_id: str,
        entity_id: str,
        kind_str: str,
        project_id: str,
        project_name: str,
        bucket: str,
        filename: str,
        content: bytes,
        episode_code: str | None,
        extra_meta: dict[str, Any] | None = None,
    ) -> tuple[str, str]:
        """先原子写盘，成功后再登记统一资产台账；写盘失败绝不写资产记录。"""
        written_path, display_path = self.adapters.write_artifact(
            project_id=project_id,
            project_name=project_name,
            bucket=bucket,
            filename=filename,
            content=content,
            episode_code=episode_code,
        )
        digest = hashlib.sha256(content).hexdigest()
        media_kind = _MEDIA_KIND_BY_NODE_KIND.get(kind_str, "unknown")
        meta = {
            "source": "god_canvas",
            "job_id": job_id,
            "node_id": entity_id,
            "node_kind": kind_str,
            **(extra_meta or {}),
        }
        registered = self.adapters.register_asset(
            project_id=project_id,
            bucket=bucket,
            display_path=display_path,
            name=written_path.name,
            kind=media_kind,
            sha256=digest,
            episode_code=episode_code,
            metadata=meta,
        )
        asset_id = str(registered.get("asset_id") or "")
        if not asset_id:
            raise NodeExecutionError("ASSET_REGISTER_FAILED", "资产台账登记未返回有效 asset_id")
        return asset_id, display_path

    @staticmethod
    def _extract_binary_from_adapter_result(
        result: dict[str, Any], default_payload: dict[str, Any]
    ) -> tuple[bytes, str | None]:
        raw_bytes = result.get("content_bytes")
        if isinstance(raw_bytes, (bytes, bytearray)):
            return bytes(raw_bytes), result.get("filename")
        b64 = result.get("content_base64")
        if isinstance(b64, str) and b64:
            return base64.b64decode(b64), result.get("filename")
        # 结构化回执 JSON 落盘
        return (
            json.dumps(
                {**default_payload, **result}, ensure_ascii=False, sort_keys=True
            ).encode("utf-8"),
            result.get("filename"),
        )

    def _execute_single_node(
        self,
        *,
        job_id: str,
        node: CanvasNode,
        upstream: dict[str, dict[str, Any]],
        project_id: str,
        project_name: str,
        job_inputs: dict[str, Any],
        episode_code: str | None,
        pipeline_id: str | None,
        stage_id: str | None,
    ) -> tuple[dict[str, Any], list[str]]:
        kind_str = _node_kind_str(node)
        params = _node_params(node)
        node_overrides = (job_inputs.get("node_inputs") or {}).get(node.entity_id)
        if isinstance(node_overrides, dict):
            params.update(node_overrides)
        eff_episode = params.get("episode_code") or episode_code
        upstream_text = self._collect_upstream_text(upstream)
        upstream_assets = self._collect_upstream_assets(upstream)

        # 1. 输入与素材类
        if kind_str in (
            CanvasNodeKind.TEXT_PROMPT.value,
            CanvasNodeKind.TEXT_DIALOGUE.value,
            CanvasNodeKind.TEXT_MEMO.value,
        ):
            text = str(params.get("text") or params.get("prompt") or upstream_text)
            return {
                "text": text,
                "negative_prompt": str(params.get("negative_prompt") or ""),
            }, []

        if kind_str in (
            CanvasNodeKind.IMAGE_ASSET.value,
            CanvasNodeKind.VIDEO_ASSET.value,
            CanvasNodeKind.AUDIO_ASSET.value,
        ):
            aid = params.get("asset_id")
            out = {
                "asset_id": aid,
                "display_path": params.get("display_path"),
                "media_kind": kind_str.replace("_asset", ""),
            }
            return out, ([str(aid)] if aid else [])

        # 2. 编剧与镜头类
        if kind_str == CanvasNodeKind.LLM_GENERATE.value:
            prompt_text = str(params.get("prompt") or upstream_text).strip()
            if not prompt_text:
                raise NodeExecutionError("EMPTY_PROMPT", "llm_generate 缺少输入提示词")
            messages: list[dict[str, str]] = []
            sys_prompt = str(params.get("system_prompt") or "").strip()
            if sys_prompt:
                messages.append({"role": "system", "content": sys_prompt})
            messages.append({"role": "user", "content": prompt_text})
            req: dict[str, Any] = {
                "messages": messages,
                "temperature": params.get("temperature", 0.7),
                "max_tokens": params.get("max_tokens", 1024),
            }
            if params.get("model"):
                req["model"] = params["model"]
            res = self.adapters.llm_complete(req)
            text_out = str(
                res.get("content")
                or res.get("text")
                or res.get("reply")
                or ""
            )
            return {"text": text_out, "model": res.get("model"), "raw": res}, []

        if kind_str == CanvasNodeKind.SHOT_FRAME.value:
            shot_spec = {
                "shot_code": params.get("shot_code", "SC01_SH001"),
                "shot_size": params.get("shot_size", "medium"),
                "duration_sec": params.get("duration_sec", 3.0),
                "aspect_ratio": params.get("aspect_ratio", "16:9"),
                "script": upstream_text,
                "keyframe_asset_ids": upstream_assets,
            }
            return {
                "shot_spec": json.dumps(shot_spec, ensure_ascii=False, sort_keys=True),
                "spec": shot_spec,
            }, []

        if kind_str == CanvasNodeKind.CAMERA_RADAR.value:
            cam_desc = (
                f"focal={params.get('focal_length_mm', 35)}mm, "
                f"movement={params.get('movement', 'static')}, "
                f"azimuth={params.get('azimuth_deg', 0)}deg, "
                f"elevation={params.get('elevation_deg', 0)}deg"
            )
            return {"camera_prompt": cam_desc, "camera": params}, []

        # 3. AI 多模态生成类（含分桶落盘 + 资产台账登记）
        if kind_str in (
            CanvasNodeKind.IMAGE_GENERATE.value,
            CanvasNodeKind.VIDEO_I2V.value,
            CanvasNodeKind.AUDIO_TTS.value,
            CanvasNodeKind.WORKFLOW_TOOL.value,
        ):
            bucket = str(
                params.get("bucket") or _DEFAULT_BUCKET_BY_KIND[kind_str]
            )
            call_payload = {
                **params,
                "prompt": str(params.get("prompt") or upstream_text),
                "text": str(params.get("text") or upstream_text),
                "upstream_asset_ids": upstream_assets,
                "project_id": project_id,
                "pipeline_id": pipeline_id,
            }
            if kind_str == CanvasNodeKind.IMAGE_GENERATE.value:
                res = self.adapters.image_generate(call_payload)
            elif kind_str == CanvasNodeKind.VIDEO_I2V.value:
                res = self.adapters.video_i2v(call_payload)
            elif kind_str == CanvasNodeKind.AUDIO_TTS.value:
                res = self.adapters.audio_tts(call_payload)
            else:
                res = self.adapters.workflow_tool(call_payload)

            if not isinstance(res, dict):
                raise NodeExecutionError("INVALID_ADAPTER_RESULT", "节点执行适配器返回格式非法")

            content_bytes, custom_name = self._extract_binary_from_adapter_result(
                res, {"node_id": node.entity_id, "kind": kind_str}
            )
            filename = custom_name or _safe_ascii_filename(
                kind_str, job_id, node.entity_id, _DEFAULT_EXT_BY_KIND[kind_str]
            )
            asset_id, display_path = self._persist_and_register_artifact(
                job_id=job_id,
                entity_id=node.entity_id,
                kind_str=kind_str,
                project_id=project_id,
                project_name=project_name,
                bucket=bucket,
                filename=filename,
                content=content_bytes,
                episode_code=eff_episode,
                extra_meta={"provider_result_keys": sorted(res.keys())},
            )
            return {
                "asset_id": asset_id,
                "display_path": display_path,
                "bucket": bucket,
                "episode_code": eff_episode,
                "output_asset_ids": [asset_id],
            }, [asset_id]

        # 4. 审阅联系表
        if kind_str == CanvasNodeKind.CONTACT_SHEET.value:
            bucket = str(params.get("bucket") or "02_references")
            manifest = {
                "title": params.get("title", "contact_sheet"),
                "columns": params.get("columns", 3),
                "asset_ids": upstream_assets,
            }
            filename = _safe_ascii_filename(
                "contact_sheet", job_id, node.entity_id, ".json"
            )
            asset_id, display_path = self._persist_and_register_artifact(
                job_id=job_id,
                entity_id=node.entity_id,
                kind_str=kind_str,
                project_id=project_id,
                project_name=project_name,
                bucket=bucket,
                filename=filename,
                content=json.dumps(manifest, ensure_ascii=False, sort_keys=True).encode(
                    "utf-8"
                ),
                episode_code=eff_episode,
            )
            return {
                "asset_id": asset_id,
                "display_path": display_path,
                "manifest": manifest,
                "output_asset_ids": [asset_id],
            }, [asset_id]

        # 5. 编组与落盘导出
        if kind_str == CanvasNodeKind.SCENE_SWIMLANE.value:
            return {
                "scene_code": params.get("scene_code", "SC01"),
                "label": params.get("label", "场次 01"),
                "text": upstream_text,
                "output_asset_ids": upstream_assets,
            }, []

        if kind_str == CanvasNodeKind.PROJECT_EXPORT.value:
            bucket = str(params.get("bucket") or "05_exports")
            export_name = str(params.get("export_name") or "canvas_export")
            filename = _safe_ascii_filename(
                export_name, job_id, node.entity_id, ".json"
            )
            export_doc = {
                "job_id": job_id,
                "project_id": project_id,
                "episode_code": eff_episode,
                "upstream_asset_ids": upstream_assets,
                "text": upstream_text,
            }
            asset_id, display_path = self._persist_and_register_artifact(
                job_id=job_id,
                entity_id=node.entity_id,
                kind_str=kind_str,
                project_id=project_id,
                project_name=project_name,
                bucket=bucket,
                filename=filename,
                content=json.dumps(
                    export_doc, ensure_ascii=False, sort_keys=True
                ).encode("utf-8"),
                episode_code=eff_episode,
            )
            return {
                "asset_id": asset_id,
                "display_path": display_path,
                "bucket": bucket,
                "episode_code": eff_episode,
                "export_manifest": export_doc,
                "output_asset_ids": [asset_id],
            }, [asset_id]

        # 历史自定义节点类型（如 input / output）：透传兼容
        return {
            "kind": kind_str,
            "text": upstream_text,
            "output_asset_ids": upstream_assets,
        }, []


__all__ = [
    "CanvasNodeAdapters",
    "CanvasWorkflowExecutor",
    "NodeExecutionError",
    "plan_execution_order",
    "register_workflow_tool_runner",
]
