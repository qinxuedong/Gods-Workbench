# -*- coding: utf-8 -*-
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

"""QIN-709 国内开源中文字体索引构建（开发期脚本，不参与运行期）。

用法::

    python tools/build_cn_font_index.py            # 生成索引并更新 sources.json
    python tools/build_cn_font_index.py --verify   # 额外用 GitHub API 复核发行物摘要

设计约束（见 QIN-709 设计表 v2）：

* 仓库零字体二进制，只产出纯 JSON/Gzip 元数据；
* ``distribution="direct"`` 的家族必须逐个文件给齐 ``path``/``size``/``sha256``；
* ``distribution="guide"`` 的家族只登记官方获取信息，``files`` 为空数组；
* 仅接受单文件 ``ttf``/``otf``/``woff2``/``ttc``，官方只发压缩包的家族一律走 ``guide``。
"""

from __future__ import annotations

import argparse
import gzip
import hashlib
import json
import sys
import urllib.request
from pathlib import Path
from typing import Any, Dict, List

ROOT = Path(__file__).resolve().parents[1]
INDEX_DIR = ROOT / "gw" / "fonts" / "indexes"
INDEX_PATH = INDEX_DIR / "cn-fonts.json"
GZ_PATH = INDEX_DIR / "cn-fonts.json.gz"
SOURCES_PATH = INDEX_DIR / "sources.json"

SOURCE_INFO = {
    "id": "cn-fonts",
    "name": "国内开源中文字体",
    "homepage": "https://github.com/qinxuedong/Gods-Workbench",
    "curated": True,
    "url_templates": {
        "repo": [
            "https://cdn.jsdelivr.net/gh/{repo}@{ref}/{path}",
            "https://raw.githubusercontent.com/{repo}/{ref}/{path}",
        ],
        "release": ["https://github.com/{repo}/releases/download/{ref}/{path}"],
    },
}

#: 语言表下标：家族 ``languages`` 字段引用这里的序号。
LANGUAGES = [
    {
        "id": "zh_Hans",
        "name": "Chinese, Simplified",
        "autonym": "简体中文",
        "script": "Hani",
        "population": 0,
        "historical": False,
    },
    {
        "id": "zh_Hant",
        "name": "Chinese, Traditional",
        "autonym": "繁體中文",
        "script": "Hani",
        "population": 0,
        "historical": False,
    },
    {"id": "en", "name": "English", "autonym": "English", "script": "Latn", "population": 0, "historical": False},
    {"id": "ja", "name": "Japanese", "autonym": "日本語", "script": "Jpan", "population": 0, "historical": False},
    {"id": "ko", "name": "Korean", "autonym": "한국어", "script": "Kore", "population": 0, "historical": False},
]
ZH_HANS, ZH_HANT, EN, JA, KO = range(5)

OFL_WENKAI = {
    "path": "OFL.txt",
    "size": 5171,
    "sha256": "1a25e35da1031c6c3436fde545bb9cb5aca954e9873afe510c834b8b79bd21a0",
    "repo": "lxgw/LxgwWenKai",
    "ref": "v1.530",
    "url_kind": "repo",
}
OFL_WENKAI_GB = {
    "path": "OFL.txt",
    "size": 5173,
    "sha256": "a8aa32c38a3402ba4e40fb6d39c913300dd4a0336290dce5c14e3a2f9308d092",
    "repo": "lxgw/LxgwWenKaiGB",
    "ref": "v1.530",
    "url_kind": "repo",
}
OFL_WENKAI_SCREEN = {
    "path": "OFL.txt",
    "size": 6027,
    "sha256": "ba38832f9d7e0ad601a1ab90d58f251ba957532885ef80dca050a611962fd8b6",
    "repo": "lxgw/LxgwWenKai-Screen",
    "ref": "v1.530",
    "url_kind": "repo",
}
OFL_NEOXIHEI = {
    "path": "LICENSE.md",
    "size": 20734,
    "sha256": "bce9800ab47cd0961c2a536d5ecfb983442d58eec1db5ff88a5f1a8d1c682367",
    "repo": "lxgw/LxgwNeoXiHei",
    "ref": "v1.309",
    "url_kind": "repo",
}

SAMPLE_ZH = "天地玄黄，宇宙洪荒。己已巳 戊戌戍 未末 1234567890"
SAMPLE_ZH_HANT = "天地玄黃，宇宙洪荒。己已巳 戊戌戍 未末 1234567890"


def _face(
    path: str,
    size: int,
    sha256: str,
    weight: int,
    postscript: str,
    style: str = "normal",
) -> Dict[str, Any]:
    return {
        "path": path,
        "size": size,
        "sha256": sha256,
        "style": style,
        "weight": weight,
        "axes": [],
        "postscript": [postscript],
        "role": "font",
        "format": "ttf",
    }


def _direct_family(
    *,
    family: str,
    repo: str,
    ref: str,
    license_file: Dict[str, Any],
    designer: str,
    designer_zh: str,
    category: str,
    languages: List[int],
    scripts: List[str],
    tags: List[str],
    files: List[Dict[str, Any]],
    sample_text: str,
    copyright_text: str,
) -> Dict[str, Any]:
    return {
        "family": family,
        "source": "cn-fonts",
        "designer": designer,
        "designer_zh": designer_zh,
        "categories": [category],
        "subsets": [],
        "languages": languages,
        "scripts": scripts,
        "license": "OFL-1.1",
        "license_path": license_file["path"],
        "license_file": license_file,
        "distribution": "direct",
        "distribution_note": "SIL OFL 1.1：允许通过官方直链程序化下载与本地安装，保留版权与保留字体名。",
        "official_url": f"https://github.com/{repo}/releases/tag/{ref}",
        "url_kind": "release",
        "repo": repo,
        "ref": ref,
        "tags": tags,
        "reserved_names": [],
        "copyright": copyright_text,
        "sample_script": "Hani",
        "sample_text_zh": sample_text,
        "files": files,
    }


def _guide_family(
    *,
    family: str,
    repo: str,
    ref: str,
    license_name: str,
    designer: str,
    designer_zh: str,
    category: str,
    languages: List[int],
    scripts: List[str],
    tags: List[str],
    official_url: str,
    note: str,
    sample_text: str,
    copyright_text: str,
    archive: Dict[str, Any] | None = None,
) -> Dict[str, Any]:
    payload = {
        "family": family,
        "source": "cn-fonts",
        "designer": designer,
        "designer_zh": designer_zh,
        "categories": [category],
        "subsets": [],
        "languages": languages,
        "scripts": scripts,
        "license": license_name,
        "license_path": None,
        "license_file": None,
        "distribution": "guide",
        "distribution_note": note,
        "official_url": official_url,
        "url_kind": "repo",
        "repo": repo,
        "ref": ref,
        "tags": tags,
        "reserved_names": [],
        "copyright": copyright_text,
        "sample_script": "Hani",
        "sample_text_zh": sample_text,
        "files": [],
    }
    if archive:
        payload["archive"] = archive
    return payload


def build_families() -> List[Dict[str, Any]]:
    families: List[Dict[str, Any]] = []

    families.append(
        _direct_family(
            family="LXGW WenKai",
            repo="lxgw/LxgwWenKai",
            ref="v1.530",
            license_file=OFL_WENKAI,
            designer="LXGW (落霞孤鹜)",
            designer_zh="落霞孤鹜（LXGW）",
            category="SERIF",
            languages=[ZH_HANS, ZH_HANT, EN],
            scripts=["Hani", "Latn"],
            tags=["楷体", "手写"],
            files=[
                _face("LXGWWenKai-Light.ttf", 28625516, "9a50e3f0f51fad60d68152d5191bce1a495bfc4b9ceb1cee24833835511d1dca", 300, "LXGWWenKai-Light"),
                _face("LXGWWenKai-Regular.ttf", 25928940, "2d73eea94ad808999d90c0000c239a84a33b09d4bc6ab6c5b8bbf1eda8a7fc8b", 400, "LXGWWenKai-Regular"),
                _face("LXGWWenKai-Medium.ttf", 25800076, "f4b8a34d1f838fe411540cb7c97b1c384ac9738a876c4104500bc42508b2312a", 500, "LXGWWenKai-Medium"),
            ],
            sample_text=SAMPLE_ZH,
            copyright_text="Copyright 2022 The LXGW WenKai Project Authors",
        )
    )
    families.append(
        _direct_family(
            family="LXGW WenKai Mono",
            repo="lxgw/LxgwWenKai",
            ref="v1.530",
            license_file=OFL_WENKAI,
            designer="LXGW (落霞孤鹜)",
            designer_zh="落霞孤鹜（LXGW）",
            category="MONOSPACE",
            languages=[ZH_HANS, ZH_HANT, EN],
            scripts=["Hani", "Latn"],
            tags=["等宽", "楷体"],
            files=[
                _face("LXGWWenKaiMono-Light.ttf", 28645564, "b3144f534329d6b17188967d3843fb479cef1aa59949e976186d2d6015e3bc01", 300, "LXGWWenKaiMono-Light"),
                _face("LXGWWenKaiMono-Regular.ttf", 25957300, "895ce1d2fa00d5ca3bec0329d38e3190454f4b5fa7b4733f491c419faf9753a1", 400, "LXGWWenKaiMono-Regular"),
                _face("LXGWWenKaiMono-Medium.ttf", 25864536, "87edc1b6e2a5a6aae1f91b0a600538f3b2924e0f69c0080b97e50cd6f8763546", 500, "LXGWWenKaiMono-Medium"),
            ],
            sample_text=SAMPLE_ZH,
            copyright_text="Copyright 2022 The LXGW WenKai Project Authors",
        )
    )
    families.append(
        _direct_family(
            family="LXGW WenKai GB",
            repo="lxgw/LxgwWenKaiGB",
            ref="v1.530",
            license_file=OFL_WENKAI_GB,
            designer="LXGW (落霞孤鹜)",
            designer_zh="落霞孤鹜（LXGW）",
            category="SERIF",
            languages=[ZH_HANS, EN],
            scripts=["Hani", "Latn"],
            tags=["楷体", "大陆字形"],
            files=[
                _face("LXGWWenKaiGB-Light.ttf", 27609656, "cb103ddeb565682569cf429c35d4b61536b40a0c9c903a48d178b87ea7847310", 300, "LXGWWenKaiGB-Light"),
                _face("LXGWWenKaiGB-Regular.ttf", 26170696, "5561d48097d92e5ab99fe7b1459d381bbcdff533bfc479207b089c6860c3990e", 400, "LXGWWenKaiGB-Regular"),
                _face("LXGWWenKaiGB-Medium.ttf", 26162776, "6d30174e433f33c582f6dc2e221aea0d53ca70f2f6ee12929bb60577bb24cc73", 500, "LXGWWenKaiGB-Medium"),
            ],
            sample_text=SAMPLE_ZH,
            copyright_text="Copyright 2022 The LXGW WenKai GB Project Authors",
        )
    )
    families.append(
        _direct_family(
            family="LXGW WenKai Mono GB",
            repo="lxgw/LxgwWenKaiGB",
            ref="v1.530",
            license_file=OFL_WENKAI_GB,
            designer="LXGW (落霞孤鹜)",
            designer_zh="落霞孤鹜（LXGW）",
            category="MONOSPACE",
            languages=[ZH_HANS, EN],
            scripts=["Hani", "Latn"],
            tags=["等宽", "大陆字形"],
            files=[
                _face("LXGWWenKaiMonoGB-Light.ttf", 27630272, "ca0963dc4c644d615b0ea97332044e39803d4b32ef76c079d2734883e2c6ce17", 300, "LXGWWenKaiMonoGB-Light"),
                _face("LXGWWenKaiMonoGB-Regular.ttf", 26198796, "4baa9679b0aae3983a8b03c49f5cccce796b503b95e900120e8e6f3c07a6519c", 400, "LXGWWenKaiMonoGB-Regular"),
                _face("LXGWWenKaiMonoGB-Medium.ttf", 26189908, "34d96d3858ba2c89732e2517f08b236e56047171e82ba0e18f2db7e2921759bc", 500, "LXGWWenKaiMonoGB-Medium"),
            ],
            sample_text=SAMPLE_ZH,
            copyright_text="Copyright 2022 The LXGW WenKai GB Project Authors",
        )
    )
    families.append(
        _direct_family(
            family="LXGW WenKai Screen",
            repo="lxgw/LxgwWenKai-Screen",
            ref="v1.530",
            license_file=OFL_WENKAI_SCREEN,
            designer="LXGW (落霞孤鹜)",
            designer_zh="落霞孤鹜（LXGW）",
            category="SERIF",
            languages=[ZH_HANS, ZH_HANT, EN],
            scripts=["Hani", "Latn"],
            tags=["楷体", "屏幕优化"],
            files=[
                _face("LXGWWenKaiScreen.ttf", 26095590, "abd13364163e3cd84372b333f2fdcee9efb848634668f1c0ce5788dcd059ee61", 400, "LXGWWenKaiScreen"),
            ],
            sample_text=SAMPLE_ZH,
            copyright_text="Copyright 2022 The LXGW WenKai Project Authors",
        )
    )
    families.append(
        _direct_family(
            family="LXGW WenKai GB Screen",
            repo="lxgw/LxgwWenKai-Screen",
            ref="v1.530",
            license_file=OFL_WENKAI_SCREEN,
            designer="LXGW (落霞孤鹜)",
            designer_zh="落霞孤鹜（LXGW）",
            category="SERIF",
            languages=[ZH_HANS, EN],
            scripts=["Hani", "Latn"],
            tags=["楷体", "屏幕优化", "大陆字形"],
            files=[
                _face("LXGWWenKaiGBScreen.ttf", 26456786, "0df4009ac9dce6eb3b8cb4c4e90de67bb9745e8992a255c03a58dd5fe3f1e503", 400, "LXGWWenKaiGBScreen"),
            ],
            sample_text=SAMPLE_ZH,
            copyright_text="Copyright 2022 The LXGW WenKai Project Authors",
        )
    )
    families.append(
        _direct_family(
            family="LXGW WenKai Mono Screen",
            repo="lxgw/LxgwWenKai-Screen",
            ref="v1.530",
            license_file=OFL_WENKAI_SCREEN,
            designer="LXGW (落霞孤鹜)",
            designer_zh="落霞孤鹜（LXGW）",
            category="MONOSPACE",
            languages=[ZH_HANS, ZH_HANT, EN],
            scripts=["Hani", "Latn"],
            tags=["等宽", "屏幕优化"],
            files=[
                _face("LXGWWenKaiMonoScreen.ttf", 26050966, "5588b8631e47250b335dd049907b823845ef709af625ff33bafe3ec98b48d71f", 400, "LXGWWenKaiMonoScreen"),
            ],
            sample_text=SAMPLE_ZH,
            copyright_text="Copyright 2022 The LXGW WenKai Project Authors",
        )
    )
    families.append(
        _direct_family(
            family="LXGW WenKai Mono GB Screen",
            repo="lxgw/LxgwWenKai-Screen",
            ref="v1.530",
            license_file=OFL_WENKAI_SCREEN,
            designer="LXGW (落霞孤鹜)",
            designer_zh="落霞孤鹜（LXGW）",
            category="MONOSPACE",
            languages=[ZH_HANS, EN],
            scripts=["Hani", "Latn"],
            tags=["等宽", "屏幕优化", "大陆字形"],
            files=[
                _face("LXGWWenKaiMonoGBScreen.ttf", 26375494, "2cda8fb9db28d5b3f8928e464e4a7be9d137fab6e93acd04441b0358ce0c3b26", 400, "LXGWWenKaiMonoGBScreen"),
            ],
            sample_text=SAMPLE_ZH,
            copyright_text="Copyright 2022 The LXGW WenKai Project Authors",
        )
    )
    families.append(
        _direct_family(
            family="LXGW Neo XiHei",
            repo="lxgw/LxgwNeoXiHei",
            ref="v1.309",
            license_file=OFL_NEOXIHEI,
            designer="LXGW (落霞孤鹜)",
            designer_zh="落霞孤鹜（LXGW）",
            category="SANS_SERIF",
            languages=[ZH_HANS, EN],
            scripts=["Hani", "Latn"],
            tags=["黑体", "现代"],
            files=[
                _face("LXGWNeoXiHei.ttf", 7475784, "2e938517d1bb2d23c452829bac6c2830a4577d9eebbad22445c5c4191eb4308f", 400, "LXGWNeoXiHei"),
            ],
            sample_text=SAMPLE_ZH,
            copyright_text="Copyright 2023 The LXGW Neo XiHei Project Authors",
        )
    )
    families.append(
        _direct_family(
            family="LXGW Neo XiHei Plus",
            repo="lxgw/LxgwNeoXiHei",
            ref="v1.309",
            license_file=OFL_NEOXIHEI,
            designer="LXGW (落霞孤鹜)",
            designer_zh="落霞孤鹜（LXGW）",
            category="SANS_SERIF",
            languages=[ZH_HANS, EN],
            scripts=["Hani", "Latn"],
            tags=["黑体", "现代", "扩展字集"],
            files=[
                _face("LXGWNeoXiHeiPlus.ttf", 9029950, "868d537bbe7ea83a35a249fca829729ead9337828e0c4709f29be2277c117243", 400, "LXGWNeoXiHeiPlus"),
            ],
            sample_text=SAMPLE_ZH,
            copyright_text="Copyright 2023 The LXGW Neo XiHei Project Authors",
        )
    )

    # ---- 官方仅发压缩包（不引入解压依赖）：只登记官方获取信息 ----
    families.append(
        _guide_family(
            family="Smiley Sans",
            repo="atelier-anchor/smiley-sans",
            ref="v2.0.1",
            license_name="OFL-1.1",
            designer="Atelier Anchor",
            designer_zh="锚点工作室（Atelier Anchor）",
            category="DISPLAY",
            languages=[ZH_HANS, EN],
            scripts=["Hani", "Latn"],
            tags=["标题", "倾斜", "得意黑"],
            official_url="https://github.com/atelier-anchor/smiley-sans/releases/tag/v2.0.1",
            note="SIL OFL 1.1；官方仅发布 zip 压缩包，本工作区不内置解压能力，请下载后本地导入。",
            sample_text=SAMPLE_ZH,
            copyright_text="Copyright 2022 The Smiley Sans Project Authors",
            archive={
                "url": "https://github.com/atelier-anchor/smiley-sans/releases/download/v2.0.1/smiley-sans-v2.0.1.zip",
                "size": 5781344,
                "sha256": "299c0be6c960ae37361762eca76f7d0cd516615435bb96c0d4b98a1e70178a07",
            },
        )
    )
    families.append(
        _guide_family(
            family="Sarasa Gothic",
            repo="be5invis/Sarasa-Gothic",
            ref="v1.0.44",
            license_name="OFL-1.1",
            designer="Belleve Invis",
            designer_zh="Belleve Invis（更纱黑体）",
            category="SANS_SERIF",
            languages=[ZH_HANS, ZH_HANT, EN, JA],
            scripts=["Hani", "Latn", "Jpan"],
            tags=["等宽", "界面", "多语言"],
            official_url="https://github.com/be5invis/Sarasa-Gothic/releases/tag/v1.0.44",
            note="SIL OFL 1.1；官方仅发布 7z/zip 合集，体积远超单文件上限，请下载后本地导入。",
            sample_text=SAMPLE_ZH,
            copyright_text="Copyright 2015-2025 Renzhi Li (Belleve Invis)",
            archive={
                "url": "https://github.com/be5invis/Sarasa-Gothic/releases/download/v1.0.44/SarasaGothic-TTF-1.0.44.7z",
                "size": 162725034,
                "sha256": "41d0cabf379a037a3e92ecd5ead465d9b20ae6559577418e39b1f2e0dcb23fdd",
            },
        )
    )
    families.append(
        _guide_family(
            family="Maple Mono",
            repo="subframe7536/maple-font",
            ref="v7.9",
            license_name="OFL-1.1",
            designer="subframe7536",
            designer_zh="subframe7536",
            category="MONOSPACE",
            languages=[ZH_HANS, EN],
            scripts=["Hani", "Latn"],
            tags=["等宽", "编程", "圆角"],
            official_url="https://github.com/subframe7536/maple-font/releases/tag/v7.9",
            note="SIL OFL 1.1；官方仅发布 zip 发行包，请下载后本地导入。",
            sample_text=SAMPLE_ZH,
            copyright_text="Copyright 2021-2026 Maple Mono Project Authors",
            archive={
                "url": "https://github.com/subframe7536/maple-font/releases/download/v7.9/MapleMono-CN.zip",
                "size": 140799242,
                "sha256": "cb1e79b2c23dff772ae351784ef2b84454a61b3920e9b20bd5db4bf207e4472d",
            },
        )
    )
    families.append(
        _guide_family(
            family="Zhuque Fangsong",
            repo="TrionesType/zhuque",
            ref="v0.212",
            license_name="OFL-1.1",
            designer="TrionesType",
            designer_zh="中航环球（TrionesType）",
            category="SERIF",
            languages=[ZH_HANS, ZH_HANT, EN],
            scripts=["Hani", "Latn"],
            tags=["仿宋", "正文"],
            official_url="https://github.com/TrionesType/zhuque/releases/tag/v0.212",
            note="SIL OFL 1.1；官方仅发布 zip 压缩包，请下载后本地导入。",
            sample_text=SAMPLE_ZH,
            copyright_text="Copyright 2024 The Zhuque Fangsong Project Authors",
            archive={
                "url": "https://github.com/TrionesType/zhuque/releases/download/v0.212/ZhuqueFangsong-v0.212.zip",
                "size": 5743932,
                "sha256": "bb8b661a7643d2296a72d9d10530a00949419c4e527fb61783f73c2ba1a8c062",
            },
        )
    )

    # ---- 厂商免费商用字体：许可不允许第三方内置或程序化再分发，只给官方引导 ----
    families.append(
        _guide_family(
            family="Alibaba PuHuiTi",
            repo="",
            ref="",
            license_name="Alibaba PuHuiTi License",
            designer="Alibaba Design",
            designer_zh="阿里巴巴设计（Alibaba Design）",
            category="SANS_SERIF",
            languages=[ZH_HANS, EN],
            scripts=["Hani", "Latn"],
            tags=["普惠体", "免费商用"],
            official_url="https://fonts.alibabagroup.com/",
            note="阿里巴巴普惠体许可：允许免费商用，但不允许第三方软件内置或程序化再分发，请从官方渠道下载后本地导入。",
            sample_text=SAMPLE_ZH,
            copyright_text="Copyright Alibaba Group",
        )
    )
    families.append(
        _guide_family(
            family="HarmonyOS Sans",
            repo="",
            ref="",
            license_name="HarmonyOS Sans License",
            designer="Huawei",
            designer_zh="华为（HarmonyOS 设计团队）",
            category="SANS_SERIF",
            languages=[ZH_HANS, ZH_HANT, EN],
            scripts=["Hani", "Latn"],
            tags=["鸿蒙", "免费商用"],
            official_url="https://developer.harmonyos.com/cn/docs/design/font-0000001157868583",
            note="HarmonyOS Sans 许可：允许免费商用，但不允许第三方软件内置或程序化再分发，请从官方渠道下载后本地导入。",
            sample_text=SAMPLE_ZH,
            copyright_text="Copyright Huawei Device Co., Ltd.",
        )
    )
    families.append(
        _guide_family(
            family="MiSans",
            repo="",
            ref="",
            license_name="MiSans License",
            designer="Xiaomi",
            designer_zh="小米（MiSans 设计团队）",
            category="SANS_SERIF",
            languages=[ZH_HANS, ZH_HANT, EN],
            scripts=["Hani", "Latn"],
            tags=["小米兰亭", "免费商用"],
            official_url="https://hyperos.mi.com/font/zh/",
            note="MiSans 许可：允许免费商用，但不允许第三方软件内置或程序化再分发，请从官方渠道下载后本地导入。",
            sample_text=SAMPLE_ZH,
            copyright_text="Copyright Xiaomi Inc.",
        )
    )
    families.append(
        _guide_family(
            family="ZCOOL Fonts",
            repo="",
            ref="",
            license_name="ZCOOL Fonts License",
            designer="ZCOOL",
            designer_zh="站酷（ZCOOL）",
            category="DISPLAY",
            languages=[ZH_HANS, EN],
            scripts=["Hani", "Latn"],
            tags=["站酷", "免费商用"],
            official_url="https://www.zcool.com.cn/special/zcoolfonts/",
            note="站酷系列字体许可：允许免费商用，但各字族条款不同且不允许第三方软件内置，请逐条核对官方声明后本地导入。",
            sample_text=SAMPLE_ZH,
            copyright_text="Copyright ZCOOL",
        )
    )
    return families


def build_payload() -> Dict[str, Any]:
    families = build_families()
    return {
        "schema": 1,
        "version": "1.3",
        "source": "cn-fonts",
        "commit": "qin-709-index-20261216",
        "source_info": SOURCE_INFO,
        "languages": LANGUAGES,
        "families": families,
    }


def _dumps(payload: Dict[str, Any]) -> bytes:
    return json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8")


def _sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def write_index() -> Dict[str, Any]:
    payload = build_payload()
    raw = _dumps(payload) + b"\n"
    INDEX_PATH.write_bytes(raw)
    # 仓库只提交纯 JSON；gz 仅登记尺寸/摘要供服务端按需压缩，不落二进制。
    gz = gzip.compress(raw, compresslevel=9, mtime=0)
    families = payload["families"]
    return {
        "source": "cn-fonts",
        "name": SOURCE_INFO["name"],
        "curated": True,
        "path": "indexes/cn-fonts.json",
        "size": len(raw),
        "sha256": _sha256(raw),
        "gz_path": "indexes/cn-fonts.json.gz",
        "gz_size": len(gz),
        "gz_sha256": _sha256(gz),
        "commit": payload["commit"],
        "families": len(families),
        "files": sum(len(item.get("files") or []) for item in families),
    }


def update_sources(entry: Dict[str, Any]) -> Dict[str, Any]:
    payload = json.loads(SOURCES_PATH.read_text(encoding="utf-8"))
    payload["version"] = "1.3"
    indexes = [item for item in payload.get("indexes") or [] if item.get("source") != "cn-fonts"]
    indexes.append(entry)
    payload["indexes"] = indexes
    raw = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8") + b"\n"
    SOURCES_PATH.write_bytes(raw)
    return {
        "size": len(raw),
        "sha256": _sha256(raw),
    }


def verify_families() -> int:
    """用 GitHub API 复核每个 release 资产的大小与摘要（仅开发期，可离线跳过）。"""
    failures = 0
    for family in build_families():
        repo = family.get("repo") or ""
        ref = family.get("ref") or ""
        if not repo or not ref:
            continue
        entries = list(family.get("files") or [])
        archive = family.get("archive")
        if archive:
            entries.append(archive)
        if not entries:
            continue
        url = f"https://api.github.com/repos/{repo}/releases/tags/{ref}"
        try:
            with urllib.request.urlopen(url, timeout=30) as response:  # noqa: S310 - 固定 api.github.com
                release = json.loads(response.read().decode("utf-8"))
        except Exception as exc:  # noqa: BLE001 - 开发期诊断
            print(f"[verify] {repo}@{ref} 拉取失败：{exc}")
            failures += 1
            continue
        assets = {item.get("name"): item for item in release.get("assets") or []}
        for item in entries:
            name = Path(str(item.get("path") or "")).name or Path(str(item.get("url") or "")).name
            asset = assets.get(name)
            if asset is None:
                print(f"[verify] {repo}@{ref} 缺少资产 {name}")
                failures += 1
                continue
            if int(asset.get("size") or 0) != int(item.get("size") or 0):
                print(f"[verify] {repo}@{ref}/{name} 大小不一致")
                failures += 1
            digest = str(asset.get("digest") or "")
            if digest.startswith("sha256:") and digest.split(":", 1)[1] != str(item.get("sha256") or ""):
                print(f"[verify] {repo}@{ref}/{name} 摘要不一致")
                failures += 1
    return failures


def main(argv: List[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="构建 QIN-709 国内开源中文字体索引")
    parser.add_argument("--verify", action="store_true", help="用 GitHub API 复核发行物大小与摘要")
    args = parser.parse_args(argv)
    entry = write_index()
    sources = update_sources(entry)
    print(json.dumps({"index": entry, "sources": sources}, ensure_ascii=False, indent=2))
    if args.verify:
        failures = verify_families()
        if failures:
            print(f"[verify] 失败 {failures} 项")
            return 1
        print("[verify] 全部发行物大小与摘要一致")
    return 0


if __name__ == "__main__":
    sys.exit(main())
