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

"""智能画布任务编排与状态模型。

对齐 run_smart_canvas_task 接口契约（仅 202 Accepted）与 202 黄金夹具；
受理响应必须携带稳定 job_id 与 poll_hint，终态查询时 poll_hint 清空为 None。
"""

from enum import Enum
from typing import Any

from pydantic import BaseModel, ConfigDict, Field


class SmartCanvasRunMode(str, Enum):
    """智能画布任务执行模式。"""

    SINGLE = "single"
    CASCADE = "cascade"


class SmartCanvasTaskRequest(BaseModel):
    """发起智能画布任务请求体。"""

    model_config = ConfigDict(extra="forbid")

    expected_version: int | None = Field(None, description="当前期望 CAS 版本")
    entry_nodes: list[str] = Field(
        ..., min_length=1, description="入口节点 entity_id 集合"
    )
    run_mode: SmartCanvasRunMode = Field(
        default=SmartCanvasRunMode.SINGLE, description="执行模式"
    )
    inputs: dict[str, Any] = Field(default_factory=dict, description="执行输入载荷")


class TaskStatus(str, Enum):
    """任务状态。"""

    ACCEPTED = "accepted"
    RUNNING = "running"
    WAITING_REVIEW = "waiting_review"
    PAUSED = "paused"
    COMPLETED = "completed"
    FAILED = "failed"
    CANCELLED = "cancelled"


class CanvasNodeExecutionRecord(BaseModel):
    """单个画布节点在一次任务中的持久执行记录。"""

    model_config = ConfigDict(extra="allow")

    entity_id: str
    kind: str
    topo_order: int = 0
    state: str = "pending"
    output: dict[str, Any] | None = None
    output_asset_ids: list[str] = Field(default_factory=list)
    error_code: str | None = None
    error_message: str | None = None
    started_at: str | None = None
    finished_at: str | None = None


class SmartCanvasGateResumeRequest(BaseModel):
    """Gate 门禁审批恢复请求体。"""

    model_config = ConfigDict(extra="forbid")

    decision: dict[str, Any] = Field(
        ..., description="符合 gate_node 契约的决策载荷（decision_type/result）"
    )
    node_id: str | None = Field(
        None, description="可选目标 gate 节点 entity_id；省略时自动定位当前 waiting_review 节点"
    )


class SmartCanvasTaskResponse(BaseModel):
    """智能画布任务返回结构（对齐 202 Accepted 契约）。

    202 受理响应必须携带 poll_hint；终态查询（completed/failed/cancelled）时 poll_hint 清空。
    """

    model_config = ConfigDict(extra="allow")

    job_id: str = Field(..., description="异步任务稳定标识")
    state: str = Field(..., description="任务状态")
    poll_hint: str | None = Field(
        None, description="任务轮询或状态查询路径；202 受理时必填，终态清空"
    )
    result: dict[str, Any] | None = Field(None, description="任务完成结果")
    error: str | None = Field(None, description="任务失败原因")
    canvas_id: str | None = Field(None, description="所属画布 ID")
    project_id: str | None = Field(None, description="所属项目 ID")
    run_mode: str | None = Field(None, description="执行模式 single / cascade")
    durability: str | None = Field(None, description="持久化后端 sqlite / memory")
    execution_enabled: bool | None = Field(None, description="真实执行器是否启用")
    node_states: dict[str, dict[str, Any]] | None = Field(
        None, description="各节点执行状态与产出引用"
    )
    output_asset_ids: list[str] | None = Field(
        None, description="本任务落盘并登记的资产 ID 集合"
    )
    error_code: str | None = Field(None, description="结构化错误码")
    interrupted_at: str | None = Field(None, description="重启中断恢复时间戳")
    created_at: str | None = Field(None, description="任务创建时间")
    updated_at: str | None = Field(None, description="任务最后更新时间")
    finished_at: str | None = Field(None, description="任务终态完成时间")
