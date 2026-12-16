# Third-Party Software Notices and Information

This project, **Gods-Workbench**, incorporates third-party open source software, fonts, and data assets under their respective licenses. This document provides attribution and licensing notices for these components.

---

## 1. Python Runtime Dependencies

The following open-source Python packages are used by the backend runtime (`gw/`):

| Package | Version | License | Copyright / Upstream |
| :--- | :--- | :--- | :--- |
| **FastAPI** | 0.115+ | MIT | Copyright (c) Sebastián Ramírez |
| **Starlette** | 0.45+ | BSD-3-Clause | Copyright (c) 2018 Encode OSS Ltd. |
| **Pydantic** / **pydantic-core** | 2.10+ | MIT | Copyright (c) 2017-present Pydantic Services Inc. and Samuel Colvin |
| **Uvicorn** | 0.34+ | BSD-3-Clause | Copyright (c) 2017-present Encode OSS Ltd. |
| **AnyIO** | 4.8+ | MIT | Copyright (c) Alex Grönholm |
| **HTTPX** / **HTTPCore** | 0.28+ | BSD-3-Clause | Copyright (c) Encode OSS Ltd. |
| **idna** | 3.10+ | BSD-3-Clause | Copyright (c) 2013-2024, Kim Davies |
| **PyMuPDF** | 1.25+ | AGPL-3.0 / Commercial | Artifex Software, Inc. (Used strictly in independent audit tooling) |
| **Playwright** | 1.50+ | Apache-2.0 | Copyright (c) Microsoft Corporation (Used strictly in test suites) |
| **cryptography** | 46.0.7 | Apache-2.0 OR BSD-3-Clause | Python Cryptographic Authority and individual contributors ([release metadata](https://pypi.org/project/cryptography/46.0.7/)) |
| **psutil** | 7.2.2 | BSD-3-Clause | Giampaolo Rodola and contributors ([release metadata](https://pypi.org/project/psutil/7.2.2/)) |
| **python-multipart** | 0.0.32 | Apache-2.0 | Andrew Dunham; maintained by Kludex ([release metadata](https://pypi.org/project/python-multipart/0.0.32/)) |
| **Pillow** | 12.3.0 | MIT-CMU | Jeffrey Clark and contributors ([release metadata](https://pypi.org/project/pillow/12.3.0/)) |
| **langgraph** | 1.2.12 | MIT | LangChain ([release metadata](https://pypi.org/project/langgraph/1.2.12/)) |
| **jsonschema** | 4.26.0 | MIT | Julian Berman and contributors ([release metadata](https://pypi.org/project/jsonschema/4.26.0/)) |

### 1.1 External Runtime-probed Dependencies（运行时探测的外部依赖）

The following external tools are **not bundled, not distributed, and not installed** by
this project. They are located at runtime (PATH or the `GW_FFMPEG` environment variable)
and the dependent capabilities fail closed (HTTP 503 with a stable error code) when absent.

| Tool | License options | Upstream |
| :--- | :--- | :--- |
| **FFmpeg** / **FFprobe** | LGPL-2.1-or-later, or GPL-2.0-or-later (with configure options enabling GPL components, e.g. libx264 which is GPL-2.0-or-later) | [ffmpeg.org](https://ffmpeg.org) |

> Note: FFmpeg is an optional external dependency located at runtime via `shutil.which`
> (PATH) or the `GW_FFMPEG` directory override; it is invoked as a separate subprocess
> and is never redistributed, vendored, or shipped with Gods-Workbench. Users install
> their own build, whose effective license follows their chosen build configuration.

---

## 2. Frontend Vendor Assets (`web/vendor/`)

Detailed component-level licensing and byte hashes are documented in [`web/vendor/LICENSES.md`](web/vendor/LICENSES.md) and [`web/vendor/MANIFEST.md`](web/vendor/MANIFEST.md).

### 2.1 Lucide Icons (`1.16.0`)
- **License**: ISC License
- **Copyright**: Copyright (c) 2026 Lucide Icons and Contributors
- **Derived Icons (Feather)**: Copyright (c) 2013-present Cole Bemis (MIT License)

### 2.2 Three.js (`0.160.0`)
- **License**: MIT License
- **Copyright**: Copyright (c) 2010-2023 Three.js Authors

### 2.3 Adobe Source Han Sans CN (思源黑体)
- **Files**:
  - `web/vendor/fonts/SourceHanSansCN-Normal.otf` (Weight 400)
  - `web/vendor/fonts/SourceHanSansCN-Medium.otf` (Weight 500)
  - `web/vendor/fonts/SourceHanSansCN-Bold.otf` (Weight 700)
- **License**: SIL Open Font License 1.1 (OFL-1.1)
- **Copyright**: Copyright (c) 2014-2021 Adobe (http://www.adobe.com/), with Reserved Font Name 'Source'.
- **Upstream Release**: Adobe Source Han Sans Version 2.005R

### 2.4 Tailwind CSS Runtime (`3.4.17`)
- **License**: MIT License
- **Copyright**: Copyright (c) Tailwind Labs, Inc.
- **Bundled / Transitive Attributions**:
  - `didyoumean` (1.2.2): Apache-2.0, Copyright (c) 2013-2014 Dave Porter
  - `caniuse-lite`: Creative Commons Attribution 4.0 International (CC-BY-4.0), Alexis Deveria / Can I Use contributors
  - `@alloc/quick-lru` (5.3.0): MIT, Copyright (c) Sindre Sorhus
  - `postcss`: MIT, Copyright 2013 Andrey Sitnik
  - `nanoid`: MIT, Copyright 2017 Andrey Sitnik
  - `picocolors`: ISC, Copyright 2021 Alexey Raspopov
  - `source-map-js`: BSD-3-Clause, Copyright 2009-2011 Mozilla Foundation and contributors
  - `postcss-value-parser`: MIT, Copyright (c) Bogdan Chadkin
  - `normalize-range`: MIT, Copyright (c) James Talmage
  - `postcss-nested`: MIT, Copyright 2014 Andrey Sitnik
  - `postcss-js`: MIT, Copyright 2015 Andrey Sitnik
  - `postcss-selector-parser`: MIT, Copyright (c) Ben Briggs
  - `cssesc`: MIT, Copyright Mathias Bynens
  - `util-deprecate`: MIT, Copyright (c) 2014 Nathan Rajlich
  - `@tailwindcss/forms` (0.5.10): MIT, Copyright (c) Tailwind Labs, Inc.
  - `@tailwindcss/container-queries` (0.1.1): MIT, Copyright (c) Tailwind Labs, Inc.

---

## 3. Image Prompt Datasets (`web/prompt-registry/`)

Detailed attribution and origins are documented in [`web/prompt-registry/NOTICE.md`](web/prompt-registry/NOTICE.md).

| Dataset ID | Items | License | Author / Maintainer | Upstream Source |
| :--- | :--- | :--- | :--- | :--- |
| `banana-prompt-quicker` | 323 | MIT | glidea | [banana-prompt-quicker](https://github.com/glidea/banana-prompt-quicker) |
| `freestylefly-gpt-image-2` | 523 | MIT | freestylefly | [awesome-gpt-image-2](https://github.com/freestylefly/awesome-gpt-image-2) |
| `awesome-gpt-image` | 53 | MIT | Zero Lu | [awesome-gpt-image](https://github.com/ZeroLu/awesome-gpt-image) |
| `awesome-gpt4o-image-prompts`| 76 | MIT | ImgEdify | [Awesome-GPT4o-Image-Prompts](https://github.com/ImgEdify/Awesome-GPT4o-Image-Prompts) |
| `youmind-gpt-image-2` | 126 | CC-BY-4.0 | YouMind OpenLab | [awesome-gpt-image-2](https://github.com/YouMind-OpenLab/awesome-gpt-image-2) |
| `youmind-nano-banana-pro` | 129 | CC-BY-4.0 | YouMind OpenLab | [awesome-nano-banana-pro-prompts](https://github.com/YouMind-OpenLab/awesome-nano-banana-pro-prompts) |

**CC-BY-4.0 dataset attribution:** `youmind-gpt-image-2` is from YouMind OpenLab's *Awesome GPT Image 2* (© 2026), and `youmind-nano-banana-pro` is from YouMind OpenLab's *Awesome Nano Banana Pro Prompts* (© 2025). When sharing or adapting either dataset, retain the YouMind OpenLab attribution, the corresponding upstream link, and the [CC BY 4.0 license](https://creativecommons.org/licenses/by/4.0/); indicate if changes were made. Pinned source details and license texts are in [`web/prompt-registry/NOTICE.md`](web/prompt-registry/NOTICE.md).

---

## 4. Rust Desktop Client Dependencies

> Note (QIN-672): The Tauri desktop client (`clients/desktop/`) and its `Cargo.lock` manifest have been moved out of this public core repository to the dedicated desktop distribution repository (`qinxuedong/Gods-Workbench-Desktop`). The dependency attributions below are retained for reference when building or distributing official desktop installers alongside this core:

| Package | Version | License | Copyright / Upstream |
| :--- | :--- | :--- | :--- |
| **Tauri** | 2.12.4 | Apache-2.0 OR MIT | Tauri contributors ([tauri-apps/tauri](https://github.com/tauri-apps/tauri)) |
| **tauri-build** | 2.7.3 | Apache-2.0 OR MIT | Tauri contributors ([tauri-apps/tauri](https://github.com/tauri-apps/tauri)) |
| **futures-util** | 0.3.34 | MIT OR Apache-2.0 | Futures-rs contributors ([futures-rs](https://github.com/rust-lang/futures-rs)) |
| **if-addrs** | 0.13.4 | MIT OR BSD-3-Clause | messense ([if-addrs](https://github.com/messense/if-addrs)) |
| **reqwest** | 0.12.28 | MIT OR Apache-2.0 | Sean McArthur ([reqwest](https://github.com/seanmonstar/reqwest)) |
| **serde** | 1.0.229 | MIT OR Apache-2.0 | Serde contributors ([serde](https://github.com/serde-rs/serde)) |
| **serde_json** | 1.0.154 | MIT OR Apache-2.0 | Serde contributors ([serde_json](https://github.com/serde-rs/json)) |

---

## 5. License Texts

### Project License (FSL-1.1-Apache-2.0)
See [`LICENSE`](LICENSE) for the full Functional Source License, Version 1.1, Apache 2.0 Future License (`FSL-1.1-Apache-2.0`) text governing Gods-Workbench source code, and [`NOTICE`](NOTICE) for trademark and brand reservations.

### Apache License Version 2.0 (Third-Party Dependencies)
Applies to third-party components explicitly listed under `Apache-2.0` above (for example `Playwright`, `cryptography`, `python-multipart`, `didyoumean`, and Rust `Tauri` ecosystem crates) and as the future license of Gods-Workbench after the Change Date specified in [`LICENSE`](LICENSE). Full text: https://www.apache.org/licenses/LICENSE-2.0.

### SIL Open Font License 1.1
Full OFL-1.1 text is available in [`web/vendor/LICENSES.md`](web/vendor/LICENSES.md#4-sil-open-font-license-11).

### MIT License
```text
Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

### ISC License
```text
Permission to use, copy, modify, and/or distribute this software for any
purpose with or without fee is hereby granted, provided that the above
copyright notice and this permission notice appear in all copies.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES
WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF
MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR
ANY SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES
WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN
ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF
OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.
```

### Creative Commons Attribution 4.0 International (CC-BY-4.0)
You are free to share and adapt the material for any purpose, even commercially, under the condition that appropriate credit is given and a link to the license is provided: https://creativecommons.org/licenses/by/4.0/

---

## 6. Windows 安装版内置运行时（QIN-626 / 已随桌面端迁出至独立发行仓）

本章记录由桌面发行版仓库（`qinxuedong/Gods-Workbench-Desktop`）在构建 Windows NSIS 安装包时随包的 Python 运行时组件与生成清单口径；不删改前述任何声明，也不构成法律合规通过结论。

| 组件 | 精确版本 | 许可 | 版权 / 来源 | 随包许可引用 |
| :--- | :--- | :--- | :--- | :--- |
| **CPython embeddable** | 3.11.9 (win-amd64) | Python-2.0 | Python Software Foundation（[python.org](https://www.python.org/ftp/python/3.11.9/python-3.11.9-embed-amd64.zip)） | `backend/licenses/CPython-3.11.9/LICENSE.txt` |
| **FastAPI** | 0.141.1 | MIT | Sebastián Ramírez / FastAPI contributors | 随包 `dist-info` 许可文件或元数据 |
| **Starlette** | 1.7.0 | BSD-3-Clause | Encode OSS Ltd. | 随包 `dist-info` 许可文件或元数据 |
| **Uvicorn** | 0.54.0 | BSD-3-Clause | Encode OSS Ltd. | 随包 `dist-info` 许可文件或元数据 |
| **Pydantic / pydantic-core** | 2.13.5 / 2.46.5 | MIT | Pydantic Services Inc. 与 Samuel Colvin | 随包 `dist-info` 许可文件或元数据 |
| **AnyIO** | 4.15.1 | MIT | Alex Grönholm | 随包 `dist-info` 许可文件或元数据 |
| **HTTPX / HTTPCore** | 0.28.1 / 1.0.9 | BSD-3-Clause | Encode OSS Ltd. | 随包 `dist-info` 许可文件或元数据 |
| **cryptography** | 46.0.7 | Apache-2.0 OR BSD-3-Clause | Python Cryptographic Authority 及贡献者 | 随包 `dist-info` 许可文件或元数据 |
| **psutil** | 7.2.2 | BSD-3-Clause | Giampaolo Rodola 及贡献者 | 随包 `dist-info` 许可文件或元数据 |
| **python-multipart** | 0.0.32 | Apache-2.0 | Andrew Dunham；Kludex 维护 | 随包 `dist-info` 许可文件或元数据 |
| **Pillow** | 12.3.0 | MIT-CMU | Jeffrey Clark 及贡献者 | 随包 `dist-info` 许可文件或元数据 |
| **PyYAML** | 6.0.3 | MIT | PyYAML 贡献者 | 随包 `dist-info` 许可文件或元数据 |
| **python-dotenv** | 1.2.3 | BSD-3-Clause | Saurabh Kumar 及贡献者 | 随包 `dist-info` 许可文件或元数据 |
| **langgraph** | 1.2.12 | MIT | LangChain | 随包 `dist-info` 许可文件或元数据 |
| **jsonschema** | 4.26.0 | MIT | Julian Berman 及贡献者 | 随包 `dist-info` 许可文件或元数据 |

完整逐项清单以构建产物为准，并随安装包提供：

- `backend/runtime-inventory.json`：记录 CPython 归档 URL 与 SHA-256、依赖锁文件、每个 wheel 的精确文件名、SHA-256、字节数与随包许可文件路径。
- `backend/licenses/RUNTIME-COMPONENTS.md`：由构建脚本读取实际 wheel 元数据生成，逐项登记组件、版本、许可、版权/维护者、来源与随包许可引用；并不把第三方 wheel 泛称为 PSF 许可。
- `backend/licenses/Gods-Workbench/LICENSE`：本项目的 `FSL-1.1-Apache-2.0` 主代码许可全文。

随包边界：安装包不包含 ComfyUI、FFmpeg / ffprobe 可执行文件、AI 模型权重或视频素材；FFmpeg 仍由运行期定位并在缺失时失败关闭。升级与卸载默认保留用户数据根与许可清单，不静默迁移用户素材或模型。

---

## 7. 字库索引数据（QIN-708 / Apache-2.0）

本章记录随源代码分发、**不包含任何字体文件**的索引数据。字体二进制仅在用户显式预览或安装时按需下载并逐字节校验，许可证原文随安装写入本机数据目录。

| 数据 | 来源 | 固定提交 | 文件大小 / SHA-256 | 许可 |
| :--- | :--- | :--- | :--- | :--- |
| `gw/fonts/indexes/sources.json` | [storytold/craft-font-index](https://github.com/storytold/craft-font-index) | `3f2bc2447d657d80a050f3cdf9072e92f65c368d`（QIN-709 追加 `cn-fonts` 登记） | 1,204 B / `fe75e354c0983297373bce922319ca26f3eadbb4018d1df434ef68c05fc3b548` | Apache-2.0 |
| `gw/fonts/indexes/google-fonts.json` | 同上（索引自述提交 `45e3d5269e4a17d823f6d84470bc084dc5ae46f6`） | `3f2bc2447d657d80a050f3cdf9072e92f65c368d` | 5,672,345 B / `89ec33d9c7644963f24c9d749787af85c347b94c3586a5f3a5bd22fe6ae6f8eb` | Apache-2.0 |
| `gw/fonts/indexes/noto.json` | 同上（索引自述提交 `93fac8abebe6c7fed0c5b7d2456d8fa484fa146c`） | `3f2bc2447d657d80a050f3cdf9072e92f65c368d` | 123,691 B / `3c9a615d287f9a4e5a745ce94748dd10dbbcf4eb75370e98456e47534629da55` | Apache-2.0 |
| `gw/fonts/indexes/cn-fonts.json` | 本项目自建（QIN-709 生成，见 `tools/build_cn_font_index.py`） | 索引自述 `qin-709-index-20261216` | 21,888 B / `72dc06eab432749ea9da15b4f9d454d434527620e67bf249b8181118426b13f0` | Apache-2.0（元数据）；字体本身按其家族许可证 |

- 用途：离线浏览 Google Fonts（2,040 族 / 3,781 文件）、Noto（30 族 / 130 文件）与国内开源中文字体（18 族 / 18 文件）的家族元数据、语言/脚本归一与许可信息。
- 边界：索引原样引入、加载期逐字节校验，不在仓库或安装包内分发字体二进制；单个字体的实际授权（如 OFL）以其家族 `license` / `license_file` 元数据为准，并在安装时保存许可证原文。

### 7.1 国内开源/免费商用中文字体授权分级（QIN-709）

`cn-fonts` 家族级 `distribution` 字段区分「可直接程序化下载」与「仅官方获取引导」两类，服务端对后者在查字面之前即返回 `409 FONT_NOT_DISTRIBUTABLE`，不发起任何出向请求。

| 家族 | 上游 | 固定标签 | 许可 | 分发级别 | 说明 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| LXGW WenKai / Mono | [lxgw/LxgwWenKai](https://github.com/lxgw/LxgwWenKai) | `v1.530` | OFL-1.1 | direct | 对每个字重给齐 `size` / `sha256`，安装时保存 `OFL.txt` 原文 |
| LXGW WenKai GB / Mono GB | [lxgw/LxgwWenKaiGB](https://github.com/lxgw/LxgwWenKaiGB) | `v1.530` | OFL-1.1 | direct | 同上 |
| LXGW WenKai Screen 系列 | [lxgw/LxgwWenKai-Screen](https://github.com/lxgw/LxgwWenKai-Screen) | `v1.530` | OFL-1.1 | direct | 同上 |
| LXGW Neo XiHei / Plus | [lxgw/LxgwNeoXiHei](https://github.com/lxgw/LxgwNeoXiHei) | `v1.309` | OFL-1.1 | direct | 同上 |
| Smiley Sans 得意黑 | [atelier-anchor/smiley-sans](https://github.com/atelier-anchor/smiley-sans) | `v2.0.1` | OFL-1.1 | guide | 官方仅发布 zip，本工作区不内置解压能力 |
| Sarasa Gothic 更纱黑体 | [be5invis/Sarasa-Gothic](https://github.com/be5invis/Sarasa-Gothic) | `v1.0.44` | OFL-1.1 | guide | 官方仅发布 7z 合集，体积远超单文件上限 |
| Maple Mono | [subframe7536/maple-font](https://github.com/subframe7536/maple-font) | `v7.9` | OFL-1.1 | guide | 官方仅发布 zip |
| Zhuque Fangsong 朱雀仿宋 | [TrionesType/zhuque](https://github.com/TrionesType/zhuque) | `v0.212` | OFL-1.1 | guide | 官方仅发布 zip |
| Alibaba PuHuiTi 阿里巴巴普惠体 | [fonts.alibabagroup.com](https://fonts.alibabagroup.com/) | — | 阿里普惠体许可 | guide | 允许免费商用，不允许第三方软件内置或程序化再分发 |
| HarmonyOS Sans | [developer.harmonyos.com](https://developer.harmonyos.com/cn/docs/design/font-0000001157868583) | — | HarmonyOS Sans 许可 | guide | 同上 |
| MiSans | [hyperos.mi.com/font/zh](https://hyperos.mi.com/font/zh/) | — | MiSans 许可 | guide | 同上 |
| ZCOOL 站酷系列 | [zcool.com.cn](https://www.zcool.com.cn/special/zcoolfonts/) | — | 站酷字体许可 | guide | 各字族条款不同，需逐条核对官方声明 |

- `guide` 家族在索引内仅登记 `official_url` / `distribution_note` 与实际发行包的大小/摘要（`archive` 字段），**不镜像、不程序化拉取**；详情页只提供只读地址与复制按钮，引导用户自行下载后本地导入。
- `direct` 家族的发行物摘要取自上游 Release 资产元数据，并由 `tools/build_cn_font_index.py --verify` 在开发期复核；运行期仍以索引内的 `size` / `sha256` 逐字节校验，校验失败即拒绝落盘。
- `guide` 家族的 `archive` 摘要：得意黑（Smiley Sans）v2.0.1 的 zip 上游未提供 GitHub `digest`，本仓库在 2026-12-16 一次性下载该 5.8 MB 发行包本地计算 SHA-256 后登记；其余 `guide` 家族（更纱黑体 / Maple Mono / 朱雀仿宋）的摘要直接取自 GitHub API 的 `digest` 字段。
