<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/brand/gods-workbench-logo-inverted.svg">
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/brand/gods-workbench-logo.svg">
  <img src="docs/assets/brand/gods-workbench-logo.svg" alt="Gods' Workbench Logo" width="520">
</picture>

<h3>面向 AI 创作者与多媒体团队的本地优先智能创作与数字资产工作台</h3>

<p>
  <a href="https://qinxuedong.github.io/Gods-Workbench-Site/?lang=zh"><strong>🌐 官方网站</strong></a>
  &nbsp;·&nbsp;
  <a href="https://github.com/qinxuedong/Gods-Workbench/releases/tag/v0.2.0"><strong>📦 v0.2.0 发布说明</strong></a>
  &nbsp;·&nbsp;
  <a href="README_EN.md"><strong>📖 English</strong></a>
</p>

[![Release](https://img.shields.io/badge/Release-v0.2.0%20(MVP1)-F59E0B.svg)](https://github.com/qinxuedong/Gods-Workbench/releases/tag/v0.2.0)
[![Python](https://img.shields.io/badge/Python-3.11%2B-3776AB.svg?logo=python&logoColor=white)](https://www.python.org/)
[![FastAPI](https://img.shields.io/badge/FastAPI-0.115%2B-009688.svg?logo=fastapi&logoColor=white)](https://fastapi.tiangolo.com/)
[![License](https://img.shields.io/badge/License-FSL--1.1--Apache--2.0-D22128.svg)](LICENSE)
[![Platform](https://img.shields.io/badge/Platform-Windows%20%7C%20macOS%20%7C%20Linux-0078D6.svg)](#-快速上手)
[![Architecture](https://img.shields.io/badge/Design-Local--First-success.svg)](#-三态隔离与数据安全)

</div>

---

> [!IMPORTANT]
> **核心理念：元数据管理，素材统一 ID。一切内容围绕用户资产展开，确保每一次生成过程与结果都能沉淀为可复用的长期数字资产。**

<div align="center">
  <img src="docs/assets/brand/gods-workbench-github-banner.svg" alt="Gods' Workbench Banner" width="760">
</div>

---

## 📖 项目简介

在以生成式 AI 为驱动的多媒体创作中，分散在聊天窗口与临时文件夹的产物往往转瞬即逝——提示词遗忘、参数丢失、模型版本混乱导致优质内容难以二次复用。

**神工坊（Gods-Workbench）** 是面向创作者个人电脑（Windows / macOS）及个人/团队服务器（如 NAS）的**本地优先（Local-First）**工作台。以 **Python 3.11 + FastAPI** 单进程服务和**零打包原生黑金前端**为核心，将统一资产注册表、智能画布、工作流桥接、分集管线与媒体任务深度打通，默认运行于本地 `2077` 端口，不依赖公有云托管。

---

## 💡 核心能力（v0.2.0 / MVP1）

| 核心维度 | 关键特性与工程基线 |
| :--- | :--- |
| **🗄️ 20 万+ 资产引擎** | 主存储采用单文件 **`asset_registry.sqlite3`**（WAL + 行级事务增量更新，旧 JSON 保留为只读冷备）；支持设备/存储链路并发自适应、跨根迁移指纹与向量复用、长视频看门狗租约与断点续扫。 |
| **🪪 统一资产 ID 与检索** | 确定性单调长 ID（`local_NNNN`、`prj-p-{namespace}-{seq}`），重命名或跨目录移动不掉链；支持 **FTS5 + `sqlite-vec`** 镜头语义双轨召回、多维筛选、9 宫格取帧与独立字体工作区（本地 SFNT + Google/Noto + 国内开源中文索引）。 |
| **🎨 画布与工作流桥接** | 节点式参考画布（`god-canvas`）集成一体化 16:9 视频播放器、Coverflow 母带查看器与文档编辑控制台；支持 ComfyUI / RunningHub / LiblibAI 工作流解析、原生转换与产物回收。 |
| **🔒 CAS 并发与本地主权** | 全核心写操作强制携带 `expected_version` 执行 CAS 乐观锁（冲突返回 HTTP 409）；三态物理隔离、零隐蔽遥测、本地 SQLite 账户认证与一次性恢复码机制。 |

---

## 🚀 快速上手

### 环境要求
- **操作系统**：Windows 10/11（推荐）、macOS 或 Linux（支持 NAS 部署）
- **运行环境**：Python 3.11+、现代 Chromium 内核浏览器（Chrome / Edge / Brave 等）
- **可选工具**：`ffmpeg` / `ffprobe`（媒体处理与切片）、`yt-dlp`（网络素材链接收集，可配置 `GW_YTDLP_PATH`）

### 1. 克隆仓库并安装依赖

```powershell
git clone https://github.com/qinxuedong/Gods-Workbench.git
cd Gods-Workbench

python -m venv .venv
.venv\Scripts\activate

# 标准安装
python -m pip install -r requirements.txt

# 生产级严格哈希校验安装（可选）
python -m pip install --require-hashes -r requirements.lock.hashes
```

<details>
<summary>可选：启用本地镜头语义向量检索（<code>sqlite-vec</code> + CLIP 权重预取）</summary>

在仓库根目录使用同一 Python 环境，于目标实例启动前执行：

```powershell
python -m pip install --require-hashes -r requirements-embedding.lock
python -m gw.asset_registry.prefetch_weights
```

- 默认写入开发态数据根；目标实例使用 `--prod` 时预取命令也加 `--prod`（测试态加 `--test` 并对齐 `GW_DATA_DIR`、`GW_LOCAL_AUTH_DB`、`GW_VIDEO_DATA_DIR`）。
- 初次执行需联网下载模型至 `data/models/embeddings`，已缓存的同一 revision 可离线重跑。

</details>

### 2. 启动工作台

```powershell
# 方式一：Windows 一键生产模式（自动就绪并打开浏览器）
start.bat

# 方式二：命令行生产模式（数据落盘至用户目录，与源码树隔离）
python run.py --prod --open-browser

# 方式三：开发沙盒模式（数据仅落盘于 .local/runtime-dev/）
python run.py
```

> **桌面端客户端**：本公开仓库承载核心服务端与原生 Web 前端（`gw/` + `web/` + `run.py` / `start.bat`）；Tauri 桌面壳与 Windows 安装包由独立发行仓 [`qinxuedong/Gods-Workbench-Desktop`](https://github.com/qinxuedong/Gods-Workbench-Desktop) 维护，遵循 [桌面兼容契约](docs/guides/DESKTOP-COMPATIBILITY-CONTRACT.md)，默认以生产模式托管本地 `127.0.0.1:2077` 服务。

---

## 💾 三态隔离与数据安全

为保证用户工程资产与源码彻底解耦，神工坊严格执行「三态三根」物理隔离与 `Reparse Point / Symlink` 防越界保护：

```text
用户本地生产数据根（Windows 默认：%LOCALAPPDATA%\GodsWorkbench\）
├── data/
│   ├── asset_registry.sqlite3          # 资产注册表主存储（WAL 行级增量）
│   ├── asset_registry_search.sqlite3   # FTS5 全文 + sqlite-vec 镜头向量索引
│   ├── team_messages.sqlite3           # 团队治理状态与消息持久化
│   └── runtime.sqlite3                 # Agent 运行态隔离存储
├── auth/
│   └── auth.sqlite3                    # 本地账户认证与持久化会话
└── video/
    └── video_tasks.sqlite3             # 视频异步任务队列与产物缓存
```

- **生产态（`--prod`）**：落盘至 `%LOCALAPPDATA%\GodsWorkbench\`（Linux/NAS 为指定绝对挂载卷），代码升级或分支切换**绝不**覆盖或污染生产资产。
- **开发沙盒态（默认）**：落盘于仓库内 `.local/runtime-dev/`（受 `.gitignore` 保护）。
- **测试态（`pytest`）**：每例独占 `tmp_path` 临时目录，测试结束即清理。

---

## ⚙️ 命令行参数与进阶配置

<details>
<summary>点击展开：命令行参数（<code>run.py</code>）</summary>

| 参数项 | 默认值 | 功能说明 |
| :--- | :--- | :--- |
| `--prod` | `False` | 启用生产数据根（落盘至用户目录，与源码树完全解耦） |
| `--open-browser` | `False` | 服务健康检查就绪后自动打开默认浏览器 |
| `--port <PORT>` | `2077` | 指定监听端口（如 `2078` 可并行运行多实例） |
| `--migrate` | `False` | 一次性安全迁移旧版本数据至生产数据根（只复制不删源） |
| `--reset <TARGET>` | - | 显式清理开发沙盒 `.local/runtime-dev/` 内指定目标 |

</details>

<details>
<summary>点击展开：工作流桥接配置（RunningHub / ComfyUI / LiblibAI）</summary>

1. **RunningHub 产物回收主机白名单（`GW_WORKFLOW_OUTPUT_HOSTS`）**：
   - 未配置时默认放行 `rh-images-tos.xiaoyaoyou.com,rh-images.xiaoyaoyou.com`；一旦设置将完整替换默认值。
   - 仅接受获准主机的 HTTPS 443 端口与至多 3 次重定向校验（支持 Clash fake-ip `198.18.0.0/15` 代理场景，回环/私网/元数据地址一律拒绝）。
   - 执行与回收分开记账：远端成功但下载未完成时标记 `execution_status=completed`、`collection_status=partial_failed`，修正配置后点击「重试产物回收」沿用原 `job_id` 补全而不重算扣费。
2. **ComfyUI API 图转原生图**：
   - 缺节点 Schema 时读取 ComfyUI `/object_info`；未在线或无法无损映射时返回 `NODE_SCHEMA_REQUIRED` / `UNSUPPORTED_WIDGET_MAPPING` 并拒绝静默破坏原图。
   - 当前阶段边界：普通 JSON 与内嵌工作流 PNG/WebP 优先内部解析；已登录 RH 网页自动读取、无 RH 标识工作流自动上传及完整跨平台验收仍在持续演进。
3. **LiblibAI 接入环境变量**：
   - 需显式配置 `GW_LIBLIB_FETCH_ENABLED=1` 启用，配合 `GW_LIBLIB_URL`、`GW_LIBLIB_API_KEY`、`GW_LIBLIB_TIMEOUT_SECONDS`。

</details>

<details>
<summary>点击展开：媒体工具（<code>GW_FFMPEG</code>）与账户认证（<code>GW_AUTH_MODE</code>）</summary>

1. **FFmpeg 路径解析（`GW_FFMPEG`）**：
   - 未设置时按系统 `PATH` 解析；显式指向包含 `ffmpeg` 与 `ffprobe` 的目录时，若缺失任一工具会立即以 HTTP 503 失败关闭，绝不静默回退 `PATH`。可通过 `GET /api/media/ffmpeg-doctor` 自检。
2. **认证模式（`GW_AUTH_MODE`）**：
   - `local_account`（默认，本地账户 + 持久化 Cookie 会话）、`local`（仅限 `127.0.0.1`/`::1`/`localhost` 隔离测试）、`oidc`（外部 IdP 校验）。
   - `local_account` 首次建号生成 8 条一次性恢复码（`RC-xxxxxxxx-...`），支持页面重置与本机命令兜底：`python -m gw.core.local_accounts_cli reset-password`。

</details>

---

## 📄 开源许可证与合规说明

- **主代码协议**：本项目主代码采用 [**FSL-1.1-Apache-2.0**](LICENSE)（Functional Source License, Version 1.1, Apache 2.0 Future License；Licensor: `qinxuedong`，Effective Date: `2026-11-26`，Change Date: `2028-11-26`，届满后自动转为 Apache License 2.0）。
- **商标与品牌保留**：有关「神工坊」「Gods' Workbench」「Gods-Workbench」及品牌标识的权利保留，请参阅 [`NOTICE`](NOTICE)。
- **贡献者协议与第三方声明**：提交 PR 前须同意 [`CLA.md`](CLA.md)；第三方依赖、字体与索引声明详见 [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md)。
- **商业授权联系**：`343996519@qq.com` / `qinxuedong321@gmail.com`

---

## 💖 支持项目与赞助者

如果 **神工坊（Gods-Workbench）** 为您的创作带来了帮助，欢迎通过爱发电支持作者继续开发与维护（所有赞助将用于日常研发、多模型测试与基础设施支出）：

[![Sponsor on Afdian](https://img.shields.io/badge/%E7%88%B1%E5%8F%91%E7%94%B5-Sponsor%20%E8%B5%9E%E5%8A%A9%E9%A1%B9%E7%9B%AE-946ce6?style=for-the-badge)](https://ifdian.net/a/godsworkbench)

- **鸣谢与署名**：赞助时可在备注中留下您的 GitHub ID 或希望展示的署名，名单将定期自动同步至下方。
- **早期支持者回馈**：您的爱发电支持记录将被长期保留，未来项目若推出增值服务或实现商业化收益，将作为作者自愿性质的「早期支持者感恩回馈」依据（非投资或收益承诺）。

### 致谢名单

<!-- SPONSORS:START -->
_暂无记录，欢迎通过上方入口成为第一位支持者！_
<!-- SPONSORS:END -->

---

## 📈 Star History

[![Star History Chart](https://api.star-history.com/svg?repos=qinxuedong/Gods-Workbench&type=Date)](https://star-history.com/#qinxuedong/Gods-Workbench&Date)

<div align="center">
  <sub>Made with ❤️ for AI Creators and Digital Artisans.</sub>
</div>
