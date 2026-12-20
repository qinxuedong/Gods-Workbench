# 神工坊 (Gods-Workbench)

<div align="center">

[![Language](https://img.shields.io/badge/Language-English%20%7C%20%E4%B8%AD%E6%96%87-blue.svg)](#-语言切换--language)
[![Python](https://img.shields.io/badge/Python-3.11%2B-3776AB.svg?logo=python&logoColor=white)](https://www.python.org/)
[![FastAPI](https://img.shields.io/badge/FastAPI-0.115%2B-009688.svg?logo=fastapi&logoColor=white)](https://fastapi.tiangolo.com/)
[![License](https://img.shields.io/badge/License-FSL--1.1--Apache--2.0-D22128.svg)](LICENSE)
[![Platform](https://img.shields.io/badge/Platform-Windows-0078D6.svg?logo=windows&logoColor=white)](#-快速上手)
[![Architecture](https://img.shields.io/badge/Design-Local--First-success.svg)](#-数据安全与资产主权)

**面向 AI 创作者与多媒体团队的本地优先、全流程智能创作与数字资产工作台**

[English Version](README_EN.md) | [中文说明](README.md)

</div>

---

> [!IMPORTANT]
> ### 🌟 核心理念与产品哲学
> **元数据管理，素材统一ID。所有的内容都是围绕用户资产展开。保证每一个生成过程和结果都能成为用户可复用长期资产。**

---

## 📖 项目简介

在以生成式 AI 为驱动的多媒体创作时代，散落在聊天窗口、临时文件夹和历史记录中的生成结果往往转瞬即逝——参数丢失、提示词遗忘、模型版本混乱导致优质内容无法二次复用。

**神工坊（Gods-Workbench）** 专为解决这一痛点而生。它是一个**本地优先（Local-First）**、围绕**数字资产全生命周期**构建的高性能创作工作台。神工坊将项目编排、智能画布、分集管线、提示词金库、素材注册表与视频处理深度打通，为创作者打造一体化、确定性、高可控的生产级流水线。

无论单兵作战的数字艺术家，还是追求严谨交付的剧集制作团队，神工坊都确保您的每一次灵感迸发与算力投入，都能完整凝练为具有长久复用价值的数字资产。

---

## 💡 核心亮点

```
                               ┌─────────────────────────────────────────┐
                               │           神工坊 核心资产枢纽            │
                               │        Unified Asset Hub (gw)           │
                               └────────────────────┬────────────────────┘
                                                    │
                 ┌───────────────────┬──────────────┴──────┬───────────────────┐
                 ▼                   ▼                     ▼                   ▼
       ┌──────────────────┐ ┌──────────────────┐ ┌──────────────────┐ ┌──────────────────┐
       │   统一资产 ID    │ │   元数据全链路   │ │   CAS 防冲突并发  │ │   本地优先主权   │
       │ 单调稳定标识体系 │ │ 提示词/参数/溯源 │ │ 乐观锁原子化提交 │ │ 零云端依赖/安全 │
       └──────────────────┘ └──────────────────┘ └──────────────────┘ └──────────────────┘
```

### 1. 统一资产 ID（Unified Asset ID）
- **确定性与不可篡改**：抛弃易失、无序的随机 UUID，采用基于命名空间与单调递增序列的全局确定性资产标识体系（如 `local_NNNN`、`prj-p-{namespace}-{seq}`）。
- **引用拓扑完整性**：无论素材在磁盘中如何重命名、移动目录或跨模块调用，资产 ID 始终保持稳定，彻底消除悬挂引用与孤儿资源，确保跨工程复用的连续性。

### 2. 元数据深度沉淀（Metadata Accumulation）
- **全要素创作快照**：完整记录生成过程中的提示词（Prompts）、正负向权重、模型快照、Seed 种子、采样器配置、前置依赖及演化衍生关系。
- **可复现与可回溯**：告别“盲盒式生成”。每一张渲染图片、每一个生成镜头均携带完整元数据基因，随时一键重放生成环境与复刻创作灵感。

### 3. CAS 版本防冲突机制（Compare-And-Swap）
- **乐观并发控制**：在所有核心写操作中强制贯彻 `expected_version` 校验机制，提供严谨的原子性比对提交保障。
- **数据一致性防护**：在多标签页操作、长耗时任务回填与复杂画布拓扑编辑时，杜绝静默覆盖或脏写（Dirty Write），命中并发版本冲突时返回清晰语义并支持安全合并。

### 4. 资产闭环生产工具链（Closed-Loop Toolchain）
神工坊提供模块化且深度联动的创作矩阵，串联创意到最终交付的全环节：
- **项目中心（Projects Hub）**：支持多工程看板管理、生产排期输入、场次/镜头进度追踪与全生命周期归档流转。
- **神工画布（God Canvas / Smart Canvas）**：节点式可视化交互工作流，支持视口平移缩放、节点智能编组、无损 `.godmap` 与 JSON 拓扑导入导出。
- **分集管线（Episode Pipeline）**：面向剧集叙事的镜头编排与流水线，实现多场次分镜的结构化拆解与批量推进。
- **素材金库与注册表（Asset Library & Registry）**：支持本地海量素材秒级入库、智能标签系统、多维目录树、多模态元数据检索与回收站机制。
- **提示词资产库（Prompt Library）**：结构化沉淀优质 Prompt 模板、关键词词库与组合预设，随时赋能画布节点与生成任务。
- **视频与媒体引擎（Video Tasks & Media Engine）**：本地视频生成任务排队、状态自愈、异步探测与多分辨率规格交付。

### 5. 本地优先与绝对资产主权（Local-First & Sovereignty）
- **数据资产物理归属**：所有工程元数据、素材文件与凭据完全落盘于创作者本地计算机，无需强制联网认证，彻底消除公有云数据泄漏与平台绑架风险。
- **极简原生技术栈**：基于 Python 3.11 + FastAPI 后端与原生现代 Web 前端（Tailwind CSS / Lucide），单进程架构，内存占用低，启动迅捷。

---

## 🚀 快速上手

### 环境要求
- **操作系统**：Windows 10 / 11（推荐，开箱即用支持路径隔离）
- **Python 环境**：Python 3.11+
- **浏览器**：现代 Chromium 内核浏览器（Chrome、Edge、Brave 等）

### 1. 克隆仓库与安装依赖

```powershell
# 1. 克隆本仓库到本地
git clone https://github.com/qinxuedong/Gods-Workbench.git
cd Gods-Workbench

# 2. 安装 Python 依赖（推荐在虚拟环境中执行）
python -m venv .venv
.venv\Scripts\activate
python -m pip install -r requirements.txt

# 生产级安全校验（可选：使用严格哈希锁安装）
python -m pip install --require-hashes -r requirements.lock.hashes
```

网络素材收集可选使用外部工具 yt-dlp。需要时请自行安装并将 `yt-dlp` 加入 PATH，
或通过环境变量 `GW_YTDLP_PATH` 指向其可执行文件；程序优先使用该变量指定的文件。
项目不会自动安装或分发此工具；未安装时，依赖该工具的链接会提示安装，直链和文件收集仍可使用。

#### 可选：预取镜头向量模型

在仓库根目录使用服务的 Python 环境，于目标实例启动前执行：

```powershell
python -m pip install --require-hashes -r requirements-embedding.lock
python -m gw.asset_registry.prefetch_weights
```

默认使用开发态数据根。目标服务使用 `--prod` 时，预取命令也加 `--prod`；测试态加 `--test` 并使用目标实例相同的 `GW_DATA_DIR`、`GW_LOCAL_AUTH_DB` 和 `GW_VIDEO_DATA_DIR`。预取将默认模型保存到该实例的 `data` 根下 `models/embeddings`，已缓存的同一 revision 可离线重跑。初次执行需联网；失败时命令输出错误并返回非零。预取成功后，启动同一实例，确认 SQLite 向量扩展（`sqlite-vec`）可用，再启用镜头向量并重建检索索引。

### 2. 启动运行

#### 方式一：Windows 一键快速启动（推荐）
直接双击运行根目录下的 `start.bat` 脚本：
```cmd
start.bat
```
脚本将自动以生产模式启动单进程服务，并在就绪后唤起默认浏览器打开项目中心。

#### 方式二：命令行生产模式启动
```powershell
python run.py --prod --open-browser
```

#### 方式三：开发沙盒模式启动
用于代码调试与功能开发，数据仅保存在仓库内部沙盒，不影响生产数据：
```powershell
python run.py
```

#### 方式四：官方桌面客户端（预编译安装版）
本公开核心仓库仅承载服务端与原生 Web 前端源码（`gw/` + `web/` + `run.py` / `start.bat`）；Tauri 本地桌面客户端壳与 Windows 一键免配置 `.exe` 安装包已迁出至独立桌面发行版仓库（`qinxuedong/Gods-Workbench-Desktop`），后续随版本发布官方预编译安装包。

桌面端仍遵循与本仓一致的能力握手契约（详见 [兼容契约文档](docs/guides/DESKTOP-COMPATIBILITY-CONTRACT.md)）：启动时探测本机与局域网内的 2077 端口工作台服务；未发现运行中实例时在本地以生产模式拉起核心服务（绑定 `127.0.0.1:2077`），关闭窗口默认隐藏至托盘。源码自部署请使用上述方式一～三。

安全提示：`GW_AUTH_MODE=local` 仅限开发与隔离测试，且只能绑定 `127.0.0.1`、`::1` 或 `localhost`。容器及局域网部署必须显式使用非 local 认证模式，例如 `oidc`。

### 3. 命令行参数说明

| 参数项 | 默认值 | 功能说明 |
| :--- | :--- | :--- |
| `--prod` | `False` | 启用生产数据根（落盘至用户目录，与源码解耦） |
| `--open-browser` | `False` | 服务健康检查就绪后自动在浏览器打开控制台 |
| `--port <PORT>` | `2077` | 指定监听端口（例如指定 `2078` 可同时运行第二实例） |
| `--migrate` | `False` | 一次性安全迁移旧版本数据到生产数据根 |
| `--reset <TARGET>` | - | 显式清理开发沙盒 `.local/runtime-dev` 内的指定路径（受安全沙盒限制） |

### 4. RunningHub 工作流产物回收配置

工作流设置中的 RunningHub API Key 用于解析、提交与查询。云端产物下载还需要在**启动服务的进程环境**中设置 `GW_WORKFLOW_OUTPUT_HOSTS`，填写你已核实并授权的产物 URL 主机名，多个主机用英文逗号分隔（逗号后无需空格）：

```powershell
$env:GW_WORKFLOW_OUTPUT_HOSTS = 'rh-images-tos.xiaoyaoyou.com,rh-images.xiaoyaoyou.com'
```

上例是 RunningHub 产物主机的常见组合：真实 RunningHub 产物通常落在 `rh-images-tos.xiaoyaoyou.com`，`rh-images.xiaoyaoyou.com` 是 RunningHub 文档给出的主机，两者可按需同时列入。配置按精确主机名匹配，不填写协议、路径或通配符。在同一 PowerShell 窗口按上文方式启动服务；调整已运行服务的配置需要由你重启该服务，保持原生产或开发模式及数据根，以继续查询原任务。

未配置 `GW_WORKFLOW_OUTPUT_HOSTS` 时，RunningHub 任务自动使用两个内置默认产物主机 `rh-images-tos.xiaoyaoyou.com` 与 `rh-images.xiaoyaoyou.com`；一旦设置该变量（哪怕只写一个主机）即完全替换默认值。下载仅接受获准主机的 HTTPS 默认端口或 443 端口，并手动跟随至多 3 次重定向，每一跳都重新校验 URL、重新解析并钉住获准地址；TLS SNI 与证书校验始终使用原主机名，证书校验保持开启。非 RunningHub 平台在未配置该变量时产物返回 `OUTPUT_HOSTS_NOT_CONFIGURED`；主机不匹配时返回 `OUTPUT_URL_NOT_ALLOWED`。两种情况都不会下载文件。

使用 Clash fake-ip 等透明代理时，获准主机可能解析到 `198.18.0.0/15` 假地址：白名单内的主机借道该网段会被放行——这一例外等同信任本机代理对获准主机的解析——每跳只解析一次、全部结果核验后钉住首个获准地址完成连接，TLS 证书校验与 Host 头仍使用白名单中的原始主机名。回环、私网、链路本地（含 `169.254.169.254` 元数据地址）、多播及保留地址在白名单内外都一律拒绝。

执行与回收分别记账：远端生成成功，但下载或入库未完成时，`execution_status` 为 `completed`，`collection_status` 为 `partial_failed`，整体任务为 `failed`。这表示**回收未完成**，不表示生成没有发生或没有收费。修正配置后，在工作流任务窗点击“重试产物回收”；服务使用原 `job_id` 和远端任务 ID 回收结果，不再次提交生成。已登记产物保留稳定 `asset_id`，重复回收不会重复入库。

不要将 API Key、带签名/令牌的完整产物 URL 写入示例、问题报告或日志；排查时提供来源主机名、`job_id` 与错误码即可。

### 5. ComfyUI API 图转原生图

API 格式转原生图（包括工作流/素材 JSON、ZIP 导出和原生打开）需要节点的真实 Schema。文档未携带所需 Schema 时，服务读取工作流设置中 ComfyUI 地址的 `/object_info`；`NODE_SCHEMA_REQUIRED` 表示需检查地址、在线状态及节点是否安装，`UNSUPPORTED_WIDGET_MAPPING` 表示当前参数不能无损转换。请保留源文件并使用该节点对应的原生图。

原生回存保留原项目/画布来源，并迁移仍与原字段和值匹配的素材绑定；改值、删节点、换类或把字段接入连线时解除旧绑定。无法确认映射时拒绝保存，原文档和版本保持不变。

### 6. 工作流流转与当前限制

支持普通 JSON 和含完整工作流元数据的 PNG/WebP，通过本地上传、画布拖入或剪贴板解析读取原图。工作台优先内部适配；真实定义不足时保留原文并说明缺项，不猜参数或连线。ComfyUI 页面解析仅作为最后补救，不隐式启动本地服务。右上 CF 控制启停，“导入 ComfyUI”负责打开宿主页并载入，适配由项目管理，实际载入以宿主回执为准。

RH 链接解析不要求先保存或云端运行；平台未提供完整原图时仍可能返回 810。已登录 RH 网页原图自动读取、无 RH 标识的本地/Lib 工作流自动创建并上传 RH 尚未闭合。已有真实 RH 标识的提交携带当前完整执行图；模拟测试通过不等于真实平台运行通过。

明确拒绝保存安全错误码；提交超时、缺远端任务 ID 或结果无法确认时保留 `outcome_unknown`，不可自动重新生成。当前阶段不代表真实 ComfyUI、RH 或跨平台整体验收完成。

---

### 7. 数据存储与 SQLite 数据库 (5 SQLite DBs)

神工坊的数据存储包含以下 5 个主要 SQLite 数据库：
- **`auth.sqlite3`** (`gw/core/runtime_paths.py`, `gw/core/auth.py`): 本地安全认证与用户会话数据库。
- **`team_messages.sqlite3`** (`gw/core/team_messages.py`): 团队治理状态与纯文本消息的持久化。
- **`runtime.sqlite3`** (`gw/agent_runtime/storage/sqlite.py`): Workspace-confined SQLite connection factory for development/test adapters (Agent Runtime)。
- **`video_tasks.sqlite3`** (`gw/video_tasks/store.py`): 视频异步任务 SQLite 存储；状态、幂等和产物登记由事务保护。
- **`asset_registry_search.sqlite3`** (`gw/asset_registry/repository.py`): 配合 `gw/core/sqlite_vec_engine.py` 等用于素材注册表的 FTS5 / sqlite-vec 轻量双轨召回与排序融合索引。

**备份机制 (Backup):**
运行时的备份逻辑在 `gw/core/storage.py` 中，使用 `create_runtime_backup` 对隔离测试态下的 data, auth, video 目录生成带哈希清单的备份至运行时目录的 `backups/` 目录下。

### 8. 平台与环境变量配置

#### FFmpeg 路径配置 (GW_FFMPEG)
视频代理、LUT 视频转码、母带导出、视频任务渲染、媒体探测等能力统一经
`gw/media/ffmpeg_resolver.py` 解析 ffmpeg/ffprobe：

- `GW_FFMPEG` 未设置时按 PATH 解析（`shutil.which`），与历史行为一致；
- `GW_FFMPEG` 指向**同时包含 ffmpeg 与 ffprobe 的目录**（Windows 接受 `.exe` 后缀，
  例如 `set GW_FFMPEG=D:\tools\ffmpeg\bin`）；
- **显式配置无效时失败关闭**：目录不存在或缺少任一工具即视为未找到（HTTP 503，
  稳定错误码），**绝不静默回退 PATH**，避免「配了但没用上」的隐蔽漂移；
- 部署自检：启动日志输出一行摘要（工具有无、来源、版本，无路径回显）；登录后可访问
  `GET /api/media/ffmpeg-doctor`（需认证，返回 found/source/version）。

#### LiblibAI 平台接入 (Liblib Platform)
工作流抓取支持 LiblibAI 平台（`gw/god_workflow/platforms.py`），提供免登录拉取 Liblib 工作流功能（获取模型详情和版本附件 OSS 原始画布）。
相关配置环境变量（`gw/god_workflow/clients.py`）包括：
- `GW_LIBLIB_URL`
- `GW_LIBLIB_API_KEY`
- `GW_LIBLIB_TIMEOUT_SECONDS`
- 必须通过显式设置 `GW_LIBLIB_FETCH_ENABLED=1` 启用该网关接入。

#### 认证模式配置 (GW_AUTH_MODE)
`GW_AUTH_MODE` (`gw/core/config.py`) 支持以下取值：
- **`local_account`**（默认）：使用 SQLite 账户与服务端会话（个人与小型团队）。
- **`local`**：仅供显式开发/测试使用。
- **`oidc`**：当显式设置时启用真实外部 IdP 校验。

#### 登录保持与密码找回（local_account 模式）
- **登录保持**：登录成功后会话持久保存在服务端 SQLite 中，浏览器 Cookie 为长期有效的持久 Cookie，且会话不设空闲或绝对过期时间。关闭浏览器/桌面端或重启服务后仍保持登录，直到主动点击「退出登录」或因重置密码被撤销。
- **恢复码**：首次创建本地账户或旧账户首次登录时，会生成一组 8 条一次性恢复码（格式 `RC-xxxxxxxx-...`），只显示一次，请保存或打印；服务端只保存哈希。
- **用恢复码重置**：在登录页点击「用恢复码重置密码」，输入账户名、一条未使用的恢复码和新密码（8–128 位，需同时包含字母和数字）。成功后该恢复码作废，该账户所有旧会话失效；恢复码尝试同一来源每分钟最多 10 次，超出需一分钟后重试。
- **重新生成恢复码**：在设置页「本地账户恢复码」中输入当前密码后点击「重新生成恢复码」，旧恢复码立即全部作废，新码只显示一次。
- **本机命令兜底**：无法进入网页时，在服务所在电脑运行 `python -m gw.core.local_accounts_cli reset-password`，按提示选择账户并两次输入新密码。命令会撤销该账户全部旧会话与旧恢复码，并仅在终端显示一组新恢复码；不存在可做同样操作的 HTTP 接口。

---

## 💾 数据存储说明

为了保证用户资产与源代码严格解耦，神工坊实施严格的“三态三根”物理隔离规范：

```
 用户本地系统
 └── %LOCALAPPDATA%\GodsWorkbench\ (生产数据根 - 完全脱离 Git 源码树)
     ├── data/                  # 核心资产注册表、项目快照、提示词库 (确定性落盘 JSON)
     ├── auth/auth.sqlite3      # 本地安全认证与用户会话数据库
     └── video/                 # 视频产物、媒体缓存与转码任务流
```

- **生产态（Production Mode）**：
  默认路径位于用户目录 `%LOCALAPPDATA%\GodsWorkbench\`。源码目录更新、代码重构或 Git 分支切换**绝不会**覆盖、篡改或污染您的任何实际工程资产。
- **开发沙盒态（Development Mode）**：
  默认落盘于仓库下的 `.local/runtime-dev/`，该目录受 `.gitignore` 保护，仅供功能调试，不读取亦不污染生产用户资产。
- **测试态（Test Mode）**：
  自动化测试运行于每次独立的系统临时隔离路径（`tmp_path`），测试结束后即刻清理。
- **文件系统防越界保护**：
  存储引擎内置重解析点（Reparse Point / Junction / Symlink）严密探测，杜绝任何利用软链接逃逸出指定根目录或误删敏感系统目录的风险。

---

## 🛡️ 数据安全与资产主权

1. **绝对主权属于用户**
   在神工坊中创建的所有数据（包括工程拓扑、Prompt 词元、图片资产、训练标签及分镜脚本）均采用开放、结构化的 JSON 与标准文件格式直接落盘在用户本地。您拥有 100% 的所有权、迁移权与导出权。
2. **零隐蔽外传与遥测**
   系统不包含任何隐蔽的数据回传探针、不进行非授权的遥测分析、不私自上传用户的创意成果。所有的外部模型接口调用均经过明示的 Provider 协议边界管理。
3. **本地身份认证与访问控制**
   系统内置本地账户管理体系，初始启动无默认弱口令；支持细粒度角色权限隔离，写操作与生命周期变更受到本地鉴权门禁严格护航。
4. **单调序号与孤儿防复用**
   底层持久化预留机制确保：即使系统遭遇意外崩溃，已经分配过的序列号亦绝不二次复用，从根源消除资源错位与覆写隐患。

---

## 📄 开源许可证与商标声明

- **核心代码许可**：本项目主代码采用 [**FSL-1.1-Apache-2.0**](LICENSE)（Functional Source License, Version 1.1, Apache 2.0 Future License，Licensor: `qinxuedong`，Change Date: `2028-11-26`，自生效日起满两年后自动转为 Apache License 2.0）。详情请参阅根目录 [`LICENSE`](LICENSE)。
- **商标与品牌保留**：有关「神工坊」「Gods' Workbench」「Gods-Workbench」及品牌标识的商标权保留条款，请参阅根目录 [`NOTICE`](NOTICE)；未经书面授权不得以官方/整合包名义商业分发或提供竞争性商业托管服务。
- **商业授权联系**：如需商业授权、非 FSL 企业授权或官方品牌合作，请联系 `343996519@qq.com` / `qinxuedong321@gmail.com` 或通过 [GitHub 仓库](https://github.com/qinxuedong/Gods-Workbench) 联系项目所有者。
- **贡献者许可协议（CLA）**：向本仓库提交 Pull Request 前需同意并签署 [`CLA.md`](CLA.md)。
- **第三方声明**：关于第三方依赖、组件、字体与数据集的完整许可声明，请参阅 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。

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

---

<div align="center">
  <sub>Made with ❤️ for AI Creators and Digital Artisans.</sub>
</div>
