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

"""智能画布官方常用节点目录（5 大类 15 节点）。

作为 GET /api/canvases/node-catalog 与执行器参数校验的单一真源。
"""

from __future__ import annotations

import copy
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field

from gw.god_canvas.models import CanvasNodeKind, PortDataType

NodeCategoryKey = Literal[
    "input_asset",
    "script_camera",
    "ai_generate",
    "review_control",
    "group_export",
]

CATEGORY_LABELS: dict[str, str] = {
    "input_asset": "输入与素材",
    "script_camera": "编剧与镜头",
    "ai_generate": "AI 多模态生成",
    "review_control": "审批与控流",
    "group_export": "编组与落盘",
}


class CanvasNodeCatalogPort(BaseModel):
    """节点目录中的标准化输入/输出端口定义。"""

    model_config = ConfigDict(extra="forbid")

    port_id: str = Field(..., min_length=1)
    label: str = Field(..., min_length=1)
    data_type: PortDataType
    required: bool = False
    max_connections: int | None = Field(
        default=1,
        ge=1,
        description="输入端口最大连线数；1 为默认单输入，null 表示不限",
    )


class CanvasNodeCatalogItem(BaseModel):
    """官方节点目录条目。"""

    model_config = ConfigDict(extra="forbid")

    kind: CanvasNodeKind
    category: NodeCategoryKey
    category_label: str
    label_zh: str
    icon_key: str
    description: str
    inputs: list[CanvasNodeCatalogPort] = Field(default_factory=list)
    outputs: list[CanvasNodeCatalogPort] = Field(default_factory=list)
    params_schema: dict[str, Any] = Field(default_factory=dict)
    default_params: dict[str, Any] = Field(default_factory=dict)


class CanvasNodeCategoryGroup(BaseModel):
    """按分类聚合的目录视图。"""

    model_config = ConfigDict(extra="forbid")

    category: NodeCategoryKey
    label: str
    kinds: list[str] = Field(default_factory=list)


class CanvasNodeCatalogResponse(BaseModel):
    """GET /api/canvases/node-catalog 响应结构。"""

    model_config = ConfigDict(extra="forbid")

    version: str = "gw.canvas-node-catalog/v1"
    total: int
    categories: list[CanvasNodeCategoryGroup]
    nodes: list[CanvasNodeCatalogItem]


def _p(
    port_id: str,
    label: str,
    data_type: PortDataType,
    *,
    required: bool = False,
    max_connections: int | None = 1,
) -> CanvasNodeCatalogPort:
    return CanvasNodeCatalogPort(
        port_id=port_id,
        label=label,
        data_type=data_type,
        required=required,
        max_connections=max_connections,
    )


_CATALOG_ITEMS: tuple[CanvasNodeCatalogItem, ...] = (
    # ------------------------------------------------------------------
    # 1. 输入与素材（4）
    # ------------------------------------------------------------------
    CanvasNodeCatalogItem(
        kind=CanvasNodeKind.TEXT_PROMPT,
        category="input_asset",
        category_label=CATEGORY_LABELS["input_asset"],
        label_zh="文本提示词",
        icon_key="text-prompt",
        description="输入正向/负向提示词、分镜脚本或系统指令，向下游节点输出文本。",
        inputs=[],
        outputs=[_p("text", "文本输出", PortDataType.TEXT)],
        params_schema={
            "type": "object",
            "properties": {
                "text": {"type": "string", "title": "提示词正文"},
                "negative_prompt": {"type": "string", "title": "负向提示词"},
            },
            "required": ["text"],
        },
        default_params={"text": "", "negative_prompt": ""},
    ),
    CanvasNodeCatalogItem(
        kind=CanvasNodeKind.IMAGE_ASSET,
        category="input_asset",
        category_label=CATEGORY_LABELS["input_asset"],
        label_zh="图像素材",
        icon_key="image-asset",
        description="引用统一资产库中的参考图、角色定妆图或静态帧。",
        inputs=[],
        outputs=[_p("image", "图像输出", PortDataType.IMAGE)],
        params_schema={
            "type": "object",
            "properties": {
                "asset_id": {"type": "string", "title": "资产 ID"},
                "display_path": {"type": "string", "title": "受管路径"},
            },
        },
        default_params={"asset_id": None, "display_path": None},
    ),
    CanvasNodeCatalogItem(
        kind=CanvasNodeKind.VIDEO_ASSET,
        category="input_asset",
        category_label=CATEGORY_LABELS["input_asset"],
        label_zh="视频素材",
        icon_key="video-asset",
        description="引用统一资产库中的参考视频、粗剪片段或动态样片。",
        inputs=[],
        outputs=[_p("video", "视频输出", PortDataType.VIDEO)],
        params_schema={
            "type": "object",
            "properties": {
                "asset_id": {"type": "string", "title": "资产 ID"},
                "display_path": {"type": "string", "title": "受管路径"},
            },
        },
        default_params={"asset_id": None, "display_path": None},
    ),
    CanvasNodeCatalogItem(
        kind=CanvasNodeKind.AUDIO_ASSET,
        category="input_asset",
        category_label=CATEGORY_LABELS["input_asset"],
        label_zh="音频素材",
        icon_key="audio-asset",
        description="引用统一资产库中的对白配音、音效或背景音乐。",
        inputs=[],
        outputs=[_p("audio", "音频输出", PortDataType.AUDIO)],
        params_schema={
            "type": "object",
            "properties": {
                "asset_id": {"type": "string", "title": "资产 ID"},
                "display_path": {"type": "string", "title": "受管路径"},
            },
        },
        default_params={"asset_id": None, "display_path": None},
    ),
    # ------------------------------------------------------------------
    # 2. 编剧与镜头（3）
    # ------------------------------------------------------------------
    CanvasNodeCatalogItem(
        kind=CanvasNodeKind.LLM_GENERATE,
        category="script_camera",
        category_label=CATEGORY_LABELS["script_camera"],
        label_zh="大模型编剧",
        icon_key="llm-generate",
        description="复用 /api/chat 模型路由执行扩写、分镜拆解或提示词润色。",
        inputs=[
            _p("prompt", "文本输入", PortDataType.TEXT, required=False),
            _p(
                "reference_image",
                "参考图",
                PortDataType.IMAGE,
                required=False,
                max_connections=None,
            ),
        ],
        outputs=[_p("text", "生成文本", PortDataType.TEXT)],
        params_schema={
            "type": "object",
            "properties": {
                "system_prompt": {"type": "string", "title": "系统提示词"},
                "prompt": {"type": "string", "title": "补充提示词"},
                "model": {"type": "string", "title": "指定模型"},
                "temperature": {
                    "type": "number",
                    "minimum": 0.0,
                    "maximum": 2.0,
                    "title": "温度",
                },
                "max_tokens": {"type": "integer", "minimum": 1, "title": "最大输出 Token"},
            },
        },
        default_params={
            "system_prompt": "",
            "prompt": "",
            "model": "",
            "temperature": 0.7,
            "max_tokens": 1024,
        },
    ),
    CanvasNodeCatalogItem(
        kind=CanvasNodeKind.SHOT_FRAME,
        category="script_camera",
        category_label=CATEGORY_LABELS["script_camera"],
        label_zh="分镜镜头卡",
        icon_key="shot-frame",
        description="承载单个分镜编号（SCxx_SHxxx）、景别、时长与画幅构图规格。",
        inputs=[
            _p("script", "分镜文本", PortDataType.TEXT, required=False),
            _p("keyframe", "参考关键帧", PortDataType.IMAGE, required=False),
            _p("camera", "机位参数", PortDataType.TEXT, required=False),
        ],
        outputs=[
            _p("shot_spec", "镜头规格", PortDataType.TEXT),
            _p("keyframe", "关键帧", PortDataType.IMAGE),
        ],
        params_schema={
            "type": "object",
            "properties": {
                "shot_code": {"type": "string", "title": "镜头编码"},
                "shot_size": {"type": "string", "title": "景别"},
                "duration_sec": {"type": "number", "minimum": 0.1, "title": "时长(秒)"},
                "aspect_ratio": {"type": "string", "title": "画幅比例"},
            },
        },
        default_params={
            "shot_code": "SC01_SH001",
            "shot_size": "medium",
            "duration_sec": 3.0,
            "aspect_ratio": "16:9",
        },
    ),
    CanvasNodeCatalogItem(
        kind=CanvasNodeKind.CAMERA_RADAR,
        category="script_camera",
        category_label=CATEGORY_LABELS["script_camera"],
        label_zh="机位雷达",
        icon_key="camera-radar",
        description="配置镜头焦段、运镜方式、俯仰角与方位角等影视机位参数。",
        inputs=[_p("context", "镜头上下文", PortDataType.TEXT, required=False)],
        outputs=[_p("camera_prompt", "机位描述", PortDataType.TEXT)],
        params_schema={
            "type": "object",
            "properties": {
                "focal_length_mm": {"type": "number", "minimum": 8, "maximum": 400},
                "movement": {"type": "string", "title": "运镜方式"},
                "azimuth_deg": {"type": "number", "minimum": -180, "maximum": 180},
                "elevation_deg": {"type": "number", "minimum": -90, "maximum": 90},
            },
        },
        default_params={
            "focal_length_mm": 35,
            "movement": "static",
            "azimuth_deg": 0,
            "elevation_deg": 0,
        },
    ),
    # ------------------------------------------------------------------
    # 3. AI 多模态生成（4）
    # ------------------------------------------------------------------
    CanvasNodeCatalogItem(
        kind=CanvasNodeKind.IMAGE_GENERATE,
        category="ai_generate",
        category_label=CATEGORY_LABELS["ai_generate"],
        label_zh="AI 图像生成",
        icon_key="image-generate",
        description="调用图像生成与即梦 CLI 队列生成参考图/关键帧，并落盘项目分桶。",
        inputs=[
            _p("prompt", "提示词", PortDataType.TEXT, required=False),
            _p(
                "reference_image",
                "参考图",
                PortDataType.IMAGE,
                required=False,
                max_connections=None,
            ),
        ],
        outputs=[_p("image", "生成图像", PortDataType.IMAGE)],
        params_schema={
            "type": "object",
            "properties": {
                "provider_id": {"type": "string", "title": "供应商 ID"},
                "model": {"type": "string", "title": "生图模型"},
                "prompt": {"type": "string", "title": "兜底提示词"},
                "aspect_ratio": {"type": "string", "title": "画幅比例"},
                "resolution_type": {"type": "string", "title": "分辨率档位"},
                "bucket": {"type": "string", "title": "目标分桶"},
            },
        },
        default_params={
            "provider_id": "",
            "model": "",
            "prompt": "",
            "aspect_ratio": "16:9",
            "resolution_type": "2k",
            "bucket": "02_references",
        },
    ),
    CanvasNodeCatalogItem(
        kind=CanvasNodeKind.VIDEO_I2V,
        category="ai_generate",
        category_label=CATEGORY_LABELS["ai_generate"],
        label_zh="AI 图生视频",
        icon_key="video-i2v",
        description="调用图生视频与即梦 CLI 队列生成分镜动态片段，并落盘 04_clips。",
        inputs=[
            _p("image", "首帧图像", PortDataType.IMAGE, required=False),
            _p("prompt", "运镜提示词", PortDataType.TEXT, required=False),
        ],
        outputs=[_p("video", "生成视频", PortDataType.VIDEO)],
        params_schema={
            "type": "object",
            "properties": {
                "provider_id": {"type": "string", "title": "供应商 ID"},
                "model": {"type": "string", "title": "视频模型"},
                "prompt": {"type": "string", "title": "运镜提示词"},
                "duration_sec": {"type": "number", "minimum": 1, "maximum": 30},
                "aspect_ratio": {"type": "string", "title": "画幅比例"},
                "bucket": {"type": "string", "title": "目标分桶"},
            },
        },
        default_params={
            "provider_id": "",
            "model": "",
            "prompt": "",
            "duration_sec": 5,
            "aspect_ratio": "16:9",
            "bucket": "04_clips",
        },
    ),
    CanvasNodeCatalogItem(
        kind=CanvasNodeKind.AUDIO_TTS,
        category="ai_generate",
        category_label=CATEGORY_LABELS["ai_generate"],
        label_zh="语音合成 / 样片音轨",
        icon_key="audio-tts",
        description="复用 animatic_generate / TTS 能力生成对白音频或动态样片音轨。",
        inputs=[_p("text", "台词文本", PortDataType.TEXT, required=False)],
        outputs=[_p("audio", "合成音频", PortDataType.AUDIO)],
        params_schema={
            "type": "object",
            "properties": {
                "text": {"type": "string", "title": "台词文本"},
                "voice": {"type": "string", "title": "音色标识"},
                "speed": {"type": "number", "minimum": 0.5, "maximum": 2.0},
                "bucket": {"type": "string", "title": "目标分桶"},
            },
        },
        default_params={
            "text": "",
            "voice": "default",
            "speed": 1.0,
            "bucket": "03_animatic",
        },
    ),
    CanvasNodeCatalogItem(
        kind=CanvasNodeKind.WORKFLOW_TOOL,
        category="ai_generate",
        category_label=CATEGORY_LABELS["ai_generate"],
        label_zh="工作流工具节点",
        icon_key="workflow-tool",
        description="桥接 gw/god_workflow 执行 ComfyUI / RunningHub 工作流并回收输出资产。",
        inputs=[
            _p("prompt", "文本参数", PortDataType.TEXT, required=False),
            _p("image", "图像输入", PortDataType.IMAGE, required=False),
            _p("video", "视频输入", PortDataType.VIDEO, required=False),
            _p("latent", "潜空间输入", PortDataType.LATENT, required=False),
        ],
        outputs=[
            _p("image", "图像输出", PortDataType.IMAGE),
            _p("video", "视频输出", PortDataType.VIDEO),
            _p("text", "元数据输出", PortDataType.TEXT),
        ],
        params_schema={
            "type": "object",
            "required": ["workflow_id"],
            "properties": {
                "workflow_id": {"type": "string", "title": "工作流 ID"},
                "platform": {"type": "string", "title": "执行平台"},
                "prompt_graph": {"type": "object", "title": "ComfyUI API 工作流图"},
                "parameters": {"type": "object", "title": "覆盖参数"},
                "bucket": {"type": "string", "title": "目标分桶"},
            },
        },
        default_params={
            "workflow_id": "",
            "platform": "comfyui",
            "prompt_graph": {},
            "parameters": {},
            "bucket": "02_references",
        },
    ),
    # ------------------------------------------------------------------
    # 4. 审批与控流（2）
    # ------------------------------------------------------------------
    CanvasNodeCatalogItem(
        kind=CanvasNodeKind.GATE,
        category="review_control",
        category_label=CATEGORY_LABELS["review_control"],
        label_zh="门禁审批节点",
        icon_key="gate",
        description="基于 gate_node 契约暂停等待人工审批或条件求值，仅放行命中分支下游。",
        inputs=[_p("in", "条件输入", PortDataType.CONDITION, required=False)],
        outputs=[
            _p("true", "通过分支", PortDataType.CONDITION),
            _p("false", "驳回分支", PortDataType.CONDITION),
        ],
        params_schema={
            "type": "object",
            "properties": {
                "decision_type": {
                    "type": "string",
                    "enum": ["boolean", "choice", "scoring"],
                    "title": "决策类型",
                },
                "require_human_review": {"type": "boolean", "title": "是否暂停人工审批"},
                "options": {
                    "type": "array",
                    "items": {"type": "string"},
                    "title": "多选分支",
                },
                "threshold": {"type": "number", "title": "评分阈值"},
            },
        },
        default_params={
            "decision_type": "boolean",
            "require_human_review": True,
            "options": [],
            "threshold": 70.0,
        },
    ),
    CanvasNodeCatalogItem(
        kind=CanvasNodeKind.CONTACT_SHEET,
        category="review_control",
        category_label=CATEGORY_LABELS["review_control"],
        label_zh="分镜联系表",
        icon_key="contact-sheet",
        description="汇总上游多张图像资产生成审阅清单或网格拼版预览元数据。",
        inputs=[
            _p(
                "images",
                "图像输入",
                PortDataType.IMAGE,
                required=False,
                max_connections=None,
            )
        ],
        outputs=[
            _p("sheet", "联系表图像", PortDataType.IMAGE),
            _p("manifest", "审阅清单", PortDataType.TEXT),
        ],
        params_schema={
            "type": "object",
            "properties": {
                "columns": {"type": "integer", "minimum": 1, "maximum": 8},
                "title": {"type": "string", "title": "联系表标题"},
                "bucket": {"type": "string", "title": "目标分桶"},
            },
        },
        default_params={
            "columns": 3,
            "title": "contact_sheet",
            "bucket": "02_references",
        },
    ),
    # ------------------------------------------------------------------
    # 5. 编组与落盘（2）
    # ------------------------------------------------------------------
    CanvasNodeCatalogItem(
        kind=CanvasNodeKind.SCENE_SWIMLANE,
        category="group_export",
        category_label=CATEGORY_LABELS["group_export"],
        label_zh="场次泳道编组",
        icon_key="scene-swimlane",
        description="按场次/剧集逻辑编组多个画布节点，并在级联执行中透传上下文。",
        inputs=[_p("in", "编组输入", PortDataType.TEXT, required=False)],
        outputs=[_p("out", "编组输出", PortDataType.TEXT)],
        params_schema={
            "type": "object",
            "properties": {
                "scene_code": {"type": "string", "title": "场次编号"},
                "label": {"type": "string", "title": "泳道标题"},
                "member_ids": {
                    "type": "array",
                    "items": {"type": "string"},
                    "title": "成员节点",
                },
            },
        },
        default_params={"scene_code": "SC01", "label": "场次 01", "member_ids": []},
    ),
    CanvasNodeCatalogItem(
        kind=CanvasNodeKind.PROJECT_EXPORT,
        category="group_export",
        category_label=CATEGORY_LABELS["group_export"],
        label_zh="项目落盘导出",
        icon_key="project-export",
        description="汇总上游生成产物并按项目工作区 05_exports（含 EPxx/）规范落盘登记。",
        inputs=[
            _p("video", "视频输入", PortDataType.VIDEO, required=False),
            _p("image", "图像输入", PortDataType.IMAGE, required=False),
            _p("audio", "音频输入", PortDataType.AUDIO, required=False),
            _p("text", "清单输入", PortDataType.TEXT, required=False),
        ],
        outputs=[_p("export_manifest", "导出回执", PortDataType.TEXT)],
        params_schema={
            "type": "object",
            "properties": {
                "bucket": {"type": "string", "title": "目标分桶"},
                "export_name": {"type": "string", "title": "纯 ASCII 导出名"},
                "episode_code": {"type": "string", "title": "分集编号"},
            },
        },
        default_params={
            "bucket": "05_exports",
            "export_name": "canvas_export",
            "episode_code": None,
        },
    ),
)

_CATALOG_BY_KIND: dict[str, CanvasNodeCatalogItem] = {
    item.kind.value: item for item in _CATALOG_ITEMS
}


def list_node_catalog() -> CanvasNodeCatalogResponse:
    """返回 5 大类 15 节点的标准化官方目录（深拷贝防调用方污染）。"""
    categories: list[CanvasNodeCategoryGroup] = []
    for cat_key, label in CATEGORY_LABELS.items():
        kinds = [item.kind.value for item in _CATALOG_ITEMS if item.category == cat_key]
        categories.append(
            CanvasNodeCategoryGroup(category=cat_key, label=label, kinds=kinds)
        )
    return CanvasNodeCatalogResponse(
        total=len(_CATALOG_ITEMS),
        categories=categories,
        nodes=[item.model_copy(deep=True) for item in _CATALOG_ITEMS],
    )


def get_node_spec(kind: str | CanvasNodeKind) -> CanvasNodeCatalogItem | None:
    """按节点类型查询官方目录规范；旧自定义类型返回 None。"""
    key = kind.value if isinstance(kind, CanvasNodeKind) else str(kind or "")
    spec = _CATALOG_BY_KIND.get(key)
    return spec.model_copy(deep=True) if spec is not None else None


def get_input_port_spec(
    kind: str | CanvasNodeKind,
    port_id: str,
) -> CanvasNodeCatalogPort | None:
    """查询官方节点输入端口规范；未知节点/端口返回 None。"""
    key = kind.value if isinstance(kind, CanvasNodeKind) else str(kind or "")
    spec = _CATALOG_BY_KIND.get(key)
    if spec is None:
        return None
    for port in spec.inputs:
        if port.port_id == port_id:
            return port.model_copy(deep=True)
    return None


def validate_node_params(
    kind: str | CanvasNodeKind,
    params: dict[str, Any] | None = None,
    *,
    strict: bool = False,
) -> dict[str, Any]:
    """合并官方节点默认参数并返回副本；strict=True 时按 params_schema.required 校验必填项。"""
    spec = get_node_spec(kind)
    merged: dict[str, Any] = copy.deepcopy(spec.default_params) if spec else {}
    if isinstance(params, dict):
        merged.update(copy.deepcopy(params))
    if strict and spec is not None:
        required_fields = spec.params_schema.get("required") or []
        missing = [
            field
            for field in required_fields
            if field not in merged
            or merged[field] is None
            or (isinstance(merged[field], str) and not merged[field].strip())
        ]
        if missing:
            from gw.core.errors import CleanroomException

            raise CleanroomException(
                status_code=400,
                code="INVALID_NODE_PARAMS",
                message=f"节点 {spec.kind.value} 缺少必填参数：{', '.join(missing)}",
            )
    return merged


__all__ = [
    "CATEGORY_LABELS",
    "CanvasNodeCatalogItem",
    "CanvasNodeCatalogPort",
    "CanvasNodeCatalogResponse",
    "CanvasNodeCategoryGroup",
    "NodeCategoryKey",
    "get_input_port_spec",
    "get_node_spec",
    "list_node_catalog",
    "validate_node_params",
]
