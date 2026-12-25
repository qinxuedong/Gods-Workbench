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

"""QIN-780：输入端口连线容量（文本单输入、多图端口白名单）与多图顺序持久化。"""

import pytest

from gw.core.errors import CleanroomException
from gw.god_canvas.catalog import get_input_port_spec, list_node_catalog
from gw.god_canvas.models import (
    CanvasCreateRequest,
    CanvasTopologyUpdateRequest,
)
from gw.god_canvas.service import GodCanvasService


def _topology(node_ids):
    return [
        {"entity_id": node_id, "kind": kind, "position": {"x": idx * 260, "y": 80}}
        for idx, (node_id, kind) in enumerate(node_ids)
    ]


def _conn(conn_id, from_node, from_port, to_node, to_port, data_type):
    return {
        "connection_id": conn_id,
        "from": from_node,
        "from_port": from_port,
        "to": to_node,
        "to_port": to_port,
        "data_type": data_type,
    }


def test_catalog_input_port_capacity_metadata():
    """目录端口暴露 max_connections：参考图/联系表不限，其余输入默认 1。"""
    response = list_node_catalog()
    by_kind = {item.kind.value: item for item in response.nodes}

    image_ref = get_input_port_spec("image_generate", "reference_image")
    assert image_ref is not None
    assert image_ref.max_connections is None
    assert get_input_port_spec("image_generate", "prompt").max_connections == 1

    llm_ref = get_input_port_spec("llm_generate", "reference_image")
    assert llm_ref is not None and llm_ref.max_connections is None
    assert get_input_port_spec("llm_generate", "prompt").max_connections == 1

    contact_images = get_input_port_spec("contact_sheet", "images")
    assert contact_images is not None and contact_images.max_connections is None

    video_first = get_input_port_spec("video_i2v", "image")
    assert video_first is not None and video_first.max_connections == 1

    # 目录序列化必须携带该字段，缺省 1，不限为 null
    payload = response.model_dump(mode="json")
    dumped_kinds = {item["kind"]: item for item in payload["nodes"]}
    assert dumped_kinds["image_generate"]["inputs"][1]["max_connections"] is None
    assert dumped_kinds["image_generate"]["inputs"][0]["max_connections"] == 1
    assert "contact_sheet" in by_kind


def test_patch_rejects_second_text_connection_to_prompt():
    """文本输入默认只接收 1 条连线，第 2 条在 PATCH 时返回 400 且不落盘。"""
    svc = GodCanvasService(seed_golden_fixture=False)
    canvas_id = svc.create_canvas(
        CanvasCreateRequest(project_id="prj-0001", title="容量校验画布")
    ).canvas_id
    nodes = _topology(
        [
            ("nd-prompts", "text_prompt"),
            ("nd-prompts-2", "text_prompt"),
            ("nd-imagegen", "image_generate"),
        ]
    )
    bad_payload = CanvasTopologyUpdateRequest.model_validate(
        {
            "expected_version": 1,
            "nodes": nodes,
            "connections": [
                _conn("conn-1", "nd-prompts", "text", "nd-imagegen", "prompt", "TEXT"),
                _conn("conn-2", "nd-prompts-2", "text", "nd-imagegen", "prompt", "TEXT"),
            ],
        }
    )
    with pytest.raises(CleanroomException) as excinfo:
        svc.update_topology(canvas_id, bad_payload)
    assert excinfo.value.status_code == 400
    assert excinfo.value.code == "INPUT_PORT_CAPACITY_EXCEEDED"
    assert "提示词" in str(excinfo.value.message)
    assert "1 条连线" in str(excinfo.value.message)

    # 拒绝后画布版本与连线均未写入
    assert svc.get_topology(canvas_id).version == 1
    assert svc.get_topology(canvas_id).connections == []

    # 仅保留 1 条文本连线可正常保存
    good_payload = CanvasTopologyUpdateRequest.model_validate(
        {
            "expected_version": 1,
            "nodes": nodes,
            "connections": [
                _conn("conn-1", "nd-prompts", "text", "nd-imagegen", "prompt", "TEXT"),
            ],
        }
    )
    assert svc.update_topology(canvas_id, good_payload).version == 2
    assert len(svc.get_topology(canvas_id).connections) == 1


def test_patch_allows_multi_image_port_and_preserves_order():
    """参考图/联系表可接多条图像连线，顺序按 connections 数组顺序持久化。"""
    svc = GodCanvasService(seed_golden_fixture=False)
    canvas_id = svc.create_canvas(
        CanvasCreateRequest(project_id="prj-0001", title="多图顺序画布")
    ).canvas_id
    nodes = _topology(
        [
            ("nd-img-a", "image_asset"),
            ("nd-img-b", "image_asset"),
            ("nd-img-c", "image_asset"),
            ("nd-imagegen", "image_generate"),
            ("nd-sheet", "contact_sheet"),
        ]
    )
    initial = [
        _conn("conn-a", "nd-img-a", "image", "nd-imagegen", "reference_image", "IMAGE"),
        _conn("conn-b", "nd-img-b", "image", "nd-imagegen", "reference_image", "IMAGE"),
        _conn("conn-c", "nd-img-c", "image", "nd-imagegen", "reference_image", "IMAGE"),
        _conn("conn-s1", "nd-img-a", "image", "nd-sheet", "images", "IMAGE"),
        _conn("conn-s2", "nd-img-b", "image", "nd-sheet", "images", "IMAGE"),
    ]
    req = CanvasTopologyUpdateRequest.model_validate(
        {"expected_version": 1, "nodes": nodes, "connections": initial}
    )
    assert svc.update_topology(canvas_id, req).version == 2
    top = svc.get_topology(canvas_id)
    assert [c.model_dump(by_alias=True)["from"] for c in top.connections[:3]] == [
        "nd-img-a",
        "nd-img-b",
        "nd-img-c",
    ]

    # 调整参考图顺序（回调 API 时只重排该端口，其他连线位置不变）
    reordered = [
        initial[2],
        initial[0],
        initial[1],
        initial[3],
        initial[4],
    ]
    req2 = CanvasTopologyUpdateRequest.model_validate(
        {"expected_version": 2, "nodes": nodes, "connections": reordered}
    )
    assert svc.update_topology(canvas_id, req2).version == 3
    top2 = svc.get_topology(canvas_id)
    assert [c.connection_id for c in top2.connections] == [
        "conn-c",
        "conn-a",
        "conn-b",
        "conn-s1",
        "conn-s2",
    ]


def test_patch_rejects_second_connection_to_single_image_port():
    """首帧图像等普通图像输入端口仍只接收 1 条连线。"""
    svc = GodCanvasService(seed_golden_fixture=False)
    canvas_id = svc.create_canvas(
        CanvasCreateRequest(project_id="prj-0001", title="单图端口画布")
    ).canvas_id
    nodes = _topology(
        [
            ("nd-img-a", "image_asset"),
            ("nd-img-b", "image_asset"),
            ("nd-video", "video_i2v"),
        ]
    )
    req = CanvasTopologyUpdateRequest.model_validate(
        {
            "expected_version": 1,
            "nodes": nodes,
            "connections": [
                _conn("conn-a", "nd-img-a", "image", "nd-video", "image", "IMAGE"),
                _conn("conn-b", "nd-img-b", "image", "nd-video", "image", "IMAGE"),
            ],
        }
    )
    with pytest.raises(CleanroomException) as excinfo:
        svc.update_topology(canvas_id, req)
    assert excinfo.value.status_code == 400
    assert excinfo.value.code == "INPUT_PORT_CAPACITY_EXCEEDED"
    assert "首帧图像" in str(excinfo.value.message)


def test_legacy_unknown_node_ports_remain_compatible():
    """非目录自定义节点/未知端口不因新容量规则被拒绝。"""
    svc = GodCanvasService(seed_golden_fixture=False)
    canvas_id = svc.create_canvas(
        CanvasCreateRequest(project_id="prj-0001", title="旧自定义节点画布")
    ).canvas_id
    nodes = _topology(
        [
            ("legacy-a", "process"),
            ("legacy-b", "process"),
            ("legacy-c", "process"),
        ]
    )
    req = CanvasTopologyUpdateRequest.model_validate(
        {
            "expected_version": 1,
            "nodes": nodes,
            "connections": [
                _conn("c1", "legacy-a", "out", "legacy-c", "in", "DEFAULT"),
                _conn("c2", "legacy-b", "out", "legacy-c", "in", "DEFAULT"),
            ],
        }
    )
    assert svc.update_topology(canvas_id, req).version == 2