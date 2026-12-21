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

"""FCPXML/EDL 时间线导出纯序列化器契约测试。"""

from pathlib import Path
import xml.etree.ElementTree as ET

import pytest

from gw.core.errors import CleanroomException
from gw.media.nle_export import export_edl, export_fcpxml, seconds_to_timecode

SAMPLE_TIMELINE = {
    "manifest_id": "timeline-0001",
    "pipeline_id": "ep-0001",
    "version": 1,
    "tracks": [
        {
            "track_id": "trk-v1",
            "kind": "video",
            "clips": [
                {
                    "clip_id": "clip-v1",
                    "asset_id": "asset-video-01",
                    "name": "Scene 1 Shot A",
                    "at": 0.0,
                    "duration": 5.0,
                    "in_point": 0.0,
                },
                {
                    "clip_id": "clip-v2",
                    "asset_id": "asset-video-02",
                    "name": "Scene 1 Shot B",
                    "at": 5.0,
                    "duration": 4.5,
                    "in_point": 1.0,
                },
            ],
        },
        {
            "track_id": "trk-a1",
            "kind": "audio",
            "clips": [
                {
                    "clip_id": "clip-a1",
                    "asset_id": "asset-audio-01",
                    "name": "BGM Track",
                    "at": 0.0,
                    "duration": 9.5,
                    "in_point": 0.0,
                }
            ],
        },
    ],
}


def test_ac1_golden_fixture_byte_exactness():
    """AC1: 黄金夹具输出逐字节一致。"""
    edl_path = Path("docs/fixtures/nle-export-sample-edl.edl")
    fcpxml_path = Path("docs/fixtures/nle-export-sample-fcpxml.fcpxml")

    assert edl_path.exists()
    assert fcpxml_path.exists()

    expected_edl = edl_path.read_text(encoding="utf-8")
    expected_fcpxml = fcpxml_path.read_text(encoding="utf-8")

    actual_edl = export_edl(SAMPLE_TIMELINE, title="TEST_TIMELINE", fps=24.0)
    actual_fcpxml = export_fcpxml(SAMPLE_TIMELINE, title="TEST_TIMELINE", fps=24.0)

    assert actual_edl == expected_edl
    assert actual_fcpxml == expected_fcpxml


def test_ac2_frame_rate_timecode_accuracy():
    """AC2: 帧率 23.976/25/29.97 时间码正确。"""
    # 23.976 fps
    assert seconds_to_timecode(0.0, fps=23.976) == "00:00:00:00"
    assert seconds_to_timecode(1.0, fps=23.976) == "00:00:01:00"
    assert seconds_to_timecode(10.0, fps=23.976) == "00:00:10:00"

    # 25 fps
    assert seconds_to_timecode(0.0, fps=25.0) == "00:00:00:00"
    assert seconds_to_timecode(1.0, fps=25.0) == "00:00:01:00"
    assert seconds_to_timecode(1.04, fps=25.0) == "00:00:01:01"
    assert seconds_to_timecode(3661.0, fps=25.0) == "01:01:01:00"

    # 29.97 NDF (Non-Drop Frame)
    assert seconds_to_timecode(0.0, fps=29.97, drop_frame=False) == "00:00:00:00"
    assert seconds_to_timecode(1.0, fps=29.97, drop_frame=False) == "00:00:01:00"
    assert seconds_to_timecode(60.0, fps=29.97, drop_frame=False) == "00:01:00:00"

    # 29.97 DF (Drop Frame)
    assert seconds_to_timecode(0.0, fps=29.97, drop_frame=True) == "00:00:00;00"
    # At 1 minute (minute 1), frame numbers 0 and 1 are dropped in DF timecode rendering
    tc_1m_df = seconds_to_timecode(60.0, fps=29.97, drop_frame=True)
    assert tc_1m_df == "00:01:00;02"


def test_ac3_invalid_input_error_handling():
    """AC3: 非法输入报错不崩。"""
    # Non-dict timeline
    with pytest.raises(CleanroomException) as exc_info:
        export_edl("invalid_string")  # type: ignore[arg-type]
    assert exc_info.value.status_code == 400
    assert exc_info.value.code == "INVALID_TIMELINE_MANIFEST"

    # Missing or non-list tracks
    with pytest.raises(CleanroomException) as exc_info:
        export_fcpxml({"tracks": "not_a_list"})
    assert exc_info.value.status_code == 400
    assert exc_info.value.code == "INVALID_TIMELINE_MANIFEST"

    # Negative duration in clip
    bad_clip_timeline = {
        "tracks": [
            {
                "kind": "video",
                "clips": [
                    {
                        "asset_id": "asset-1",
                        "at": 0.0,
                        "duration": -1.0,
                    }
                ],
            }
        ]
    }
    with pytest.raises(CleanroomException) as exc_info:
        export_edl(bad_clip_timeline)
    assert exc_info.value.status_code == 400
    assert exc_info.value.code == "INVALID_TIMELINE_MANIFEST"

    # Invalid fps
    with pytest.raises(CleanroomException) as exc_info:
        export_edl(SAMPLE_TIMELINE, fps=0.0)
    assert exc_info.value.status_code == 400

    # Incompatible drop_frame fps
    with pytest.raises(CleanroomException) as exc_info:
        seconds_to_timecode(10.0, fps=25.0, drop_frame=True)
    assert exc_info.value.status_code == 400
    assert exc_info.value.code == "INVALID_FRAME_RATE"

    # Invalid asset_paths type
    with pytest.raises(CleanroomException) as exc_info:
        export_fcpxml(SAMPLE_TIMELINE, asset_paths="not_a_mapping")  # type: ignore[arg-type]
    assert exc_info.value.status_code == 400
    assert exc_info.value.code == "INVALID_TIMELINE_MANIFEST"


def _parse_fcpxml(xml_text: str) -> ET.Element:
    """解析受控测试生成的 FCPXML 字符串。"""
    return ET.fromstring(xml_text.split("<!DOCTYPE fcpxml>\n", 1)[1])  # noqa: S314


def test_integer_vs_ntsc_fps_not_misclassified():
    """整数帧率 24/30/60 不得被误判为 NTSC 23.976/29.97/59.94。"""
    xml_24 = export_fcpxml(SAMPLE_TIMELINE, title="T24", fps=24.0)
    fmt_24 = _parse_fcpxml(xml_24).find("./resources/format")
    assert fmt_24 is not None
    assert fmt_24.attrib["name"] == "FFVideoFormat1080p24"
    assert fmt_24.attrib["frameDuration"] == "1/24s"

    xml_23976 = export_fcpxml(SAMPLE_TIMELINE, title="T23976", fps=23.976)
    fmt_23976 = _parse_fcpxml(xml_23976).find("./resources/format")
    assert fmt_23976 is not None
    assert fmt_23976.attrib["name"] == "FFVideoFormat1080p2398"
    assert fmt_23976.attrib["frameDuration"] == "1001/24000s"

    xml_30 = export_fcpxml(SAMPLE_TIMELINE, title="T30", fps=30.0)
    fmt_30 = _parse_fcpxml(xml_30).find("./resources/format")
    assert fmt_30 is not None
    assert fmt_30.attrib["name"] == "FFVideoFormat1080p30"
    assert fmt_30.attrib["frameDuration"] == "1/30s"

    xml_2997 = export_fcpxml(SAMPLE_TIMELINE, title="T2997", fps=29.97)
    fmt_2997 = _parse_fcpxml(xml_2997).find("./resources/format")
    assert fmt_2997 is not None
    assert fmt_2997.attrib["name"] == "FFVideoFormat1080p2997"
    assert fmt_2997.attrib["frameDuration"] == "1001/30000s"

    xml_60 = export_fcpxml(SAMPLE_TIMELINE, title="T60", fps=60.0)
    fmt_60 = _parse_fcpxml(xml_60).find("./resources/format")
    assert fmt_60 is not None
    assert fmt_60.attrib["name"] == "FFVideoFormat1080p60"
    assert fmt_60.attrib["frameDuration"] == "1/60s"

    xml_5994 = export_fcpxml(SAMPLE_TIMELINE, title="T5994", fps=59.94)
    fmt_5994 = _parse_fcpxml(xml_5994).find("./resources/format")
    assert fmt_5994 is not None
    assert fmt_5994.attrib["name"] == "FFVideoFormat1080p5994"
    assert fmt_5994.attrib["frameDuration"] == "1001/60000s"


def test_drop_frame_minute_and_10min_boundaries():
    """29.97 / 59.94 Drop-Frame 在 1 分钟与 10 分钟边界不得产出非法时间码。"""
    # 29.97 DF: frame 1798 / 1799 / 1800
    assert seconds_to_timecode(1798 / 30.0, fps=29.97, drop_frame=True) == "00:00:59;28"
    assert seconds_to_timecode(1799 / 30.0, fps=29.97, drop_frame=True) == "00:00:59;29"
    assert seconds_to_timecode(1800 / 30.0, fps=29.97, drop_frame=True) == "00:01:00;02"

    # 29.97 DF: 10 分钟边界（整 10 分钟不丢帧）
    assert seconds_to_timecode(17981 / 30.0, fps=29.97, drop_frame=True) == "00:09:59;29"
    assert seconds_to_timecode(17982 / 30.0, fps=29.97, drop_frame=True) == "00:10:00;00"
    assert seconds_to_timecode(17983 / 30.0, fps=29.97, drop_frame=True) == "00:10:00;01"
    # 29.97 DF: 11 分钟边界（第 11 分钟恢复丢 2 帧）
    assert seconds_to_timecode(19781 / 30.0, fps=29.97, drop_frame=True) == "00:10:59;29"
    assert seconds_to_timecode(19782 / 30.0, fps=29.97, drop_frame=True) == "00:11:00;02"

    # 59.94 DF: 1 分钟与 10 分钟边界（丢 4 帧）
    assert seconds_to_timecode(3599 / 60.0, fps=59.94, drop_frame=True) == "00:00:59;59"
    assert seconds_to_timecode(3600 / 60.0, fps=59.94, drop_frame=True) == "00:01:00;04"
    assert seconds_to_timecode(35964 / 60.0, fps=59.94, drop_frame=True) == "00:10:00;00"


def test_edl_unique_reel_mapping_prevents_prefix_collision():
    """EDL 前缀相同的不同 asset_id 必须分配互不碰撞的 Reel，同一 asset_id 复用同一 Reel。"""
    manifest = {
        "tracks": [
            {
                "kind": "video",
                "clips": [
                    {"asset_id": "asset-video-01", "name": "A1", "at": 0.0, "duration": 2.0},
                    {"asset_id": "asset-video-02", "name": "A2", "at": 2.0, "duration": 2.0},
                    {"asset_id": "asset-video-03", "name": "A3", "at": 4.0, "duration": 2.0},
                    {"asset_id": "asset-video-01", "name": "A1 repeat", "at": 6.0, "duration": 1.0},
                ],
            }
        ]
    }
    edl = export_edl(manifest, title="REEL_TEST", fps=24.0)
    event_lines = [line for line in edl.splitlines() if line and line[0].isdigit()]
    assert len(event_lines) == 4
    reels = [line.split()[1] for line in event_lines]
    # 前三个不同资产的 Reel 互不相同且长度 <= 8
    assert len(set(reels[:3])) == 3
    assert all(len(r) <= 8 for r in reels)
    # 同一资产 asset-video-01 复用同一 Reel
    assert reels[0] == reels[3]


def test_fcpxml_asset_paths_and_max_asset_duration():
    """FCPXML 支持传入 asset_paths，并按同资产所有片段最大 in_point + duration 计算资源时长。"""
    manifest = {
        "tracks": [
            {
                "kind": "video",
                "clips": [
                    {
                        "asset_id": "asset-shared",
                        "name": "Clip 1",
                        "at": 0.0,
                        "duration": 2.0,
                        "in_point": 1.0,
                    },
                    {
                        "asset_id": "asset-shared",
                        "name": "Clip 2",
                        "at": 2.0,
                        "duration": 3.0,
                        "in_point": 5.0,
                    },
                ],
            }
        ]
    }
    xml_text = export_fcpxml(
        manifest,
        title="PATH_TEST",
        fps=24.0,
        asset_paths={"asset-shared": "/media/scene 01/shot_a.mov"},
    )
    root = _parse_fcpxml(xml_text)
    assets = root.findall("./resources/asset")
    assert len(assets) == 1
    assert assets[0].attrib["src"] == "file:///media/scene%2001/shot_a.mov"
    # 最大 in_point + duration = 5.0 + 3.0 = 8.0s -> 192/24s
    assert assets[0].attrib["duration"] == "192/24s"
