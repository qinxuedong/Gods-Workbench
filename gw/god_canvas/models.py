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

"""画布核心领域与契约模型。

严格对齐 docs/contracts/CANVAS-INTERFACE-CATALOG.yaml 与 docs/fixtures 夹具规范。
"""

from enum import Enum
from typing import Any

from pydantic import BaseModel, ConfigDict, Field, model_validator


class CanvasMode(str, Enum):
    """画布运行模式。"""

    CLASSIC = "classic"
    SMART = "smart"


class CanvasNodeKind(str, Enum):
    """统合画布的多模态节点词表（覆盖 5 大类 15 常用节点）；旧工作流自定义 kind 继续回环。"""

    # 输入与素材（4）
    TEXT_PROMPT = "text_prompt"
    IMAGE_ASSET = "image_asset"
    VIDEO_ASSET = "video_asset"
    AUDIO_ASSET = "audio_asset"
    # 编剧与镜头（3）
    LLM_GENERATE = "llm_generate"
    SHOT_FRAME = "shot_frame"
    CAMERA_RADAR = "camera_radar"
    # AI 多模态生成（4）
    IMAGE_GENERATE = "image_generate"
    VIDEO_I2V = "video_i2v"
    AUDIO_TTS = "audio_tts"
    WORKFLOW_TOOL = "workflow_tool"
    # 审批与控流（2）
    GATE = "gate"
    CONTACT_SHEET = "contact_sheet"
    # 编组与落盘（2）
    SCENE_SWIMLANE = "scene_swimlane"
    PROJECT_EXPORT = "project_export"
    # 历史兼容枚举
    TEXT_DIALOGUE = "text_dialogue"
    TEXT_MEMO = "text_memo"


class PortDataType(str, Enum):
    """端口承载的数据类型。"""

    TEXT = "TEXT"
    IMAGE = "IMAGE"
    VIDEO = "VIDEO"
    AUDIO = "AUDIO"
    MASK = "MASK"
    LATENT = "LATENT"
    CONDITION = "CONDITION"


class SubCanvasType(str, Enum):
    """项目子画布用途。"""

    STORYBOARD = "storyboard"
    CHARACTER = "character"
    ASSET = "asset"
    DRAFT = "draft"
    REFERENCE = "reference"


class CanvasPort(BaseModel):
    """节点端口的稳定标识与类型。"""

    model_config = ConfigDict(extra="allow")
    port_id: str = Field(..., min_length=1)
    data_type: PortDataType


class NodePosition(BaseModel):
    """节点在画布上的坐标位置。"""

    x: float
    y: float


class NodeReferences(BaseModel):
    """节点引用的外部实体。"""

    model_config = ConfigDict(extra="allow")

    asset_id: str | None = None
    job_id: str | None = None


class CanvasNode(BaseModel):
    """画布拓扑节点实体。"""

    model_config = ConfigDict(extra="allow")

    entity_id: str = Field(..., description="稳定节点标识")
    kind: CanvasNodeKind | str = Field(
        ..., description="多模态类型或旧工作流自定义类型"
    )
    position: NodePosition | None = Field(None, description="节点坐标")
    refs: NodeReferences | None = Field(
        default_factory=NodeReferences, description="节点关联引用"
    )
    ports: list[CanvasPort] | None = None

    @model_validator(mode="after")
    def validate_ports(self):
        identifiers = [port.port_id for port in self.ports or []]
        if len(identifiers) != len(set(identifiers)):
            raise ValueError("节点 port_id 必须唯一")
        return self


class CanvasConnection(BaseModel):
    """画布拓扑连线实体。"""

    model_config = ConfigDict(populate_by_name=True, extra="allow")

    connection_id: str = Field(..., description="稳定连线标识")
    from_node: str = Field(..., alias="from", description="源节点 entity_id")
    to_node: str = Field(..., alias="to", description="目标节点 entity_id")


class CanvasTopology(BaseModel):
    """画布完整拓扑结构（对齐 canvas-workflow-minimal.json 夹具）。"""

    model_config = ConfigDict(populate_by_name=True, extra="allow")

    canvas_id: str = Field(..., description="画布标识")
    project_id: str | None = None
    version: int = Field(1, description="CAS 版本号")
    viewport: dict[str, Any] | None = None
    nodes: list[CanvasNode] = Field(default_factory=list, description="节点列表")
    connections: list[CanvasConnection] = Field(
        default_factory=list, description="连接列表"
    )
    references: dict[str, Any] | None = Field(None, description="画布级别全局引用")

    @model_validator(mode="after")
    def validate_graph(self):
        """验证节点/连线稳定 ID 唯一且连线端点存在。"""
        node_ids = [node.entity_id for node in self.nodes]
        if len(node_ids) != len(set(node_ids)):
            raise ValueError("节点 entity_id 必须唯一")
        connection_ids = [connection.connection_id for connection in self.connections]
        if len(connection_ids) != len(set(connection_ids)):
            raise ValueError("连线 connection_id 必须唯一")
        known_nodes = set(node_ids)
        for connection in self.connections:
            if (
                connection.from_node not in known_nodes
                or connection.to_node not in known_nodes
            ):
                raise ValueError("连线端点必须引用现有节点 entity_id")
        return self


class CanvasItem(BaseModel):
    """画布元信息项。"""

    model_config = ConfigDict(extra="ignore")

    canvas_id: str
    title: str
    project_id: str
    version: int
    mode: CanvasMode
    kind: str | None = None
    sub_canvas_type: SubCanvasType | None = None


class CanvasListResponse(BaseModel):
    """画布列表响应体。"""

    canvases: list[CanvasItem] = Field(default_factory=list)


class CanvasCreateRequest(BaseModel):
    """创建画布请求体。"""

    model_config = ConfigDict(extra="ignore")

    project_id: str = Field(default="default", description="所属项目 ID")
    title: str = Field(default="未命名智能画布", min_length=1, description="画布标题")
    mode: CanvasMode = Field(default=CanvasMode.SMART, description="画布模式")
    initial_payload: dict[str, Any] | None = Field(None, description="可选初始拓扑")
    sub_canvas_type: SubCanvasType | None = None

    @model_validator(mode="before")
    @classmethod
    def normalize_create_payload(cls, data: Any) -> Any:
        if isinstance(data, dict):
            pid = data.get("project_id") or data.get("project") or "default"
            raw_title = str(data.get("title") or "").strip()
            title = raw_title if raw_title else "未命名智能画布"
            raw_mode = data.get("mode") or data.get("kind") or "smart"
            mode = (
                "smart" if str(raw_mode).lower() in {"smart", "classic"} else raw_mode
            )
            data["project_id"] = pid
            data["title"] = title
            data["mode"] = mode
        return data


class CanvasMutationResult(BaseModel):
    """画布创建/保存返回结构。"""

    canvas_id: str
    version: int


class CanvasMutationResponse(BaseModel):
    """画布变更统一外层包装。"""

    canvas: CanvasMutationResult


class CanvasTopologyUpdateRequest(BaseModel):
    """更新画布拓扑请求体（带 CAS expected_version）。"""

    model_config = ConfigDict(extra="forbid")

    expected_version: int = Field(..., ge=1, strict=True, description="期望 CAS 版本")
    viewport: dict[str, Any] | None = None
    nodes: list[CanvasNode] = Field(default_factory=list, description="最新节点集合")
    connections: list[CanvasConnection] = Field(
        default_factory=list, description="最新连线集合"
    )
    references: dict[str, Any] | None = Field(None, description="画布级别全局引用")

    @model_validator(mode="after")
    def validate_graph(self):
        """验证更新载荷不会写入悬挂连线或重复 ID。"""
        node_ids = [node.entity_id for node in self.nodes]
        if len(node_ids) != len(set(node_ids)):
            raise ValueError("节点 entity_id 必须唯一")
        connection_ids = [connection.connection_id for connection in self.connections]
        if len(connection_ids) != len(set(connection_ids)):
            raise ValueError("连线 connection_id 必须唯一")
        known_nodes = set(node_ids)
        for connection in self.connections:
            if (
                connection.from_node not in known_nodes
                or connection.to_node not in known_nodes
            ):
                raise ValueError("连线端点必须引用现有节点 entity_id")
        return self

    def validate_input_port_capacities(self) -> None:
        """校验连线数不超过官方目录输入端口容量（未知节点/端口兼容放行）。"""
        from gw.god_canvas.catalog import get_input_port_spec, get_node_spec

        nodes = {node.entity_id: node for node in self.nodes}
        counts: dict[tuple[str, str], int] = {}
        for connection in self.connections:
            to_port = getattr(connection, "to_port", None)
            if not isinstance(to_port, str) or not to_port:
                continue
            node = nodes.get(connection.to_node)
            if node is None:
                continue
            port_spec = get_input_port_spec(node.kind, to_port)
            if port_spec is None or port_spec.max_connections is None:
                continue
            key = (connection.to_node, to_port)
            counts[key] = counts.get(key, 0) + 1
            if counts[key] > port_spec.max_connections:
                node_spec = get_node_spec(node.kind)
                node_label = node_spec.label_zh if node_spec else str(node.kind)
                raise ValueError(
                    f"节点「{node_label}」的输入端口「{port_spec.label}」最多接收 "
                    f"{port_spec.max_connections} 条连线"
                )


class CanvasImportReport(BaseModel):
    """工作流导入结果报告。"""

    nodes_imported: int
    connections_imported: int
    warnings: list[str] = Field(default_factory=list)


class CanvasImportResponse(BaseModel):
    """工作流导入成功响应体。"""

    canvas: CanvasMutationResult
    import_report: CanvasImportReport


class CanvasExportRequest(BaseModel):
    """工作流导出请求。"""

    model_config = ConfigDict(extra="forbid")

    format: str = Field("json", description="导出格式：json | godmap")
    include_resources: bool = Field(False, description="是否内嵌资源描述")


class CanvasExportResponse(BaseModel):
    """历史文件 URL 响应模型；当前最小路由直接返回原始内容。"""

    file_url: str
    content_type: str
