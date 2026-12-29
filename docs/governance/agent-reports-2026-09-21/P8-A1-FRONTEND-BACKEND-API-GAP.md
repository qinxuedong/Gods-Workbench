# P8-A1 前后端 API 缺口基线更新

## 2026-11-02：QIN-514 / GitHub #537

QIN-514 在资产设置中接入旧 JPEG 无损转码工具。前端调用与后端实现均新增以下路径，已加入 `tests/contracts/projects/test_phase8_frontend_backend_api_gap.py` 的 `KNOWN_IMPLEMENTED`：

| 方法 | 路径 | 用途 |
|---|---|---|
| GET | `/api/assets/transcode-jpeg-lossless/scan` | 扫描当前主体可见的待转码 JPEG 与工具状态 |
| POST | `/api/assets/transcode-jpeg-lossless` | 创建异步无损转码任务 |
| GET | `/api/assets/transcode-jpeg-lossless/jobs/{p}` | 按稳定 job ID 轮询任务 |
| POST | `/api/assets/transcode-jpeg-lossless/jobs/{p}/cancel` | 请求在当前文件完成后安全取消 |

这些路径是本票有意新增的已实现接口，不属于未实现路径集合。`KNOWN_UNIMPLEMENTED` 与无静态前端调用的契约基线不变。

### 验证

- 首次 CI 在前端路径全集与已实现路径集合两项断言中发现上述新增路径未登记。
- 本地单独复跑确认是基线未更新，不是运行时或时序偶发。
- 基线更新后的窄测：`python -m pytest tests/contracts/projects/test_phase8_frontend_backend_api_gap.py -v`，7 passed。
- 完整 CI 将随 QIN-514 更新提交重新运行；本报告记录基线变更，不提前宣称全量门禁通过。

## 2026-11-05：QIN-553 / GitHub #618

QIN-553 新增预置 LUT 包的幂等登记能力。后端实现与前端 LUT 库入口各新增以下路径，已同步加入 `tests/contracts/projects/test_phase8_frontend_backend_api_gap.py` 的 `KNOWN_IMPLEMENTED` 与 `KNOWN_BACKEND_PATHS`：

| 方法 | 路径 | 用途 |
|---|---|---|
| POST | `/api/asset-registry/builtin-luts/ensure` | 首次进入 LUT 库时幂等登记内置 LUT 资产（重复调用不重复登记，支持隐藏条目恢复显示） |

该路径是本票有意新增的已实现接口，不属于未实现路径集合。其余基线不变。

### 验证

- 本地首跑守卫在两个集合断言中发现上述新增路径未登记；登记后 `python -m pytest tests/contracts/projects/test_phase8_frontend_backend_api_gap.py -v`，7 passed。
- 完整 CI 将随 QIN-553 提交重新运行；本报告记录基线变更，不提前宣称全量门禁通过。

## 2026-11-20：QIN-630 / GitHub #765

QIN-630 为受信本机启动新增以下已实现接口；该路径已登记在 `tests/contracts/projects/test_phase8_frontend_backend_api_gap.py` 的 `KNOWN_IMPLEMENTED` 与 `KNOWN_BACKEND_PATHS`：

| 方法 | 路径 | 用途 |
|---|---|---|
| POST | `/api/asset-auth/local/trusted-bootstrap` | 使用有效一次性本机票据原子建立或复用本机所有者并兑换本机会话；成功返回 200 与 HttpOnly 会话 Cookie。 |

既有 `GET /api/asset-auth/status` 在本地账户模式的响应增加只读 `trusted_local` 摘要，含 `enabled`、`established`、`needs_manual_claim` 布尔值与 `mode`；不泄露设备密钥、票据、路径或账户名。此为既有路径的响应增量，不新增路径基线。

### 验证

- 补充接口事实后运行 `python -m pytest tests/contracts/projects/test_phase8_frontend_backend_api_gap.py -q`，7 passed。冻结的 `KNOWN_*` 集合、断言与未实现路径集合未改。

## 2026-11-26：QIN-656 / GitHub #818

QIN-656 新增镜头视觉向量设置、状态与异步补跑接口。经 PM 批准，仅将以下三个已实现路径登记到 `tests/contracts/projects/test_phase8_frontend_backend_api_gap.py` 的 `KNOWN_IMPLEMENTED` 与 `KNOWN_BACKEND_PATHS`：

| 方法 | 路径 | 用途 |
|---|---|---|
| POST | `/api/asset-registry/shot-vectors/jobs` | 为资源根异步补跑镜头视觉向量任务 |
| POST | `/api/asset-registry/shot-vectors/settings` | 保存镜头视觉向量开关 |
| GET | `/api/asset-registry/shot-vectors/status` | 读取本地镜头视觉向量依赖与状态 |
| GET | `/api/asset-registry/video-descriptions/settings` | 读取 VLM 镜头描述设置 |
| PUT | `/api/asset-registry/video-descriptions/settings` | 保存 VLM 镜头描述设置 |
| POST | `/api/asset-registry/video-descriptions/jobs` | 异步提交可见视频镜头摘要与标签任务 |

除此三项外，不修改或放宽其他端点、断言或基线规则；`KNOWN_UNIMPLEMENTED` 保持不变。

### 验证

- `python -m pytest tests/contracts/projects/test_phase8_frontend_backend_api_gap.py -q`：7 passed。
- `python -m pytest tests/contracts/assets/test_mvp1_t1_shot_index.py tests/contracts/assets/test_mvp1_t6_shot_search.py -q`：35 passed。
- `node --test tests/frontend/qin-631-native-select-pilot.test.mjs tests/frontend/mvp1-t6-omnibar-asset.test.mjs`：27 passed。
- `ruff check tests/contracts/projects/test_phase8_frontend_backend_api_gap.py`、`node --check web/js/modules/asset-manager.js` 与 `git diff --check`：通过。
- GitHub CI 将随 QIN-656 新提交重新运行；本报告不提前宣称全量门禁通过。

## 2026-11-27：QIN-658 / GitHub #820

QIN-658 增加本机 ASR 状态、设置与资产任务队列入口。经 PM 在 issue #820 确认，仅将以下三个已实现路径登记到 `tests/contracts/projects/test_phase8_frontend_backend_api_gap.py` 的 `KNOWN_IMPLEMENTED` 与 `KNOWN_BACKEND_PATHS`：

| 方法 | 路径 | 用途 |
|---|---|---|
| POST | `/api/asset-registry/asr/jobs` | 对资源根或单视频提交异步台词转写任务 |
| POST | `/api/asset-registry/asr/settings` | 保存可选 ASR 引擎、模型与开关 |
| GET | `/api/asset-registry/asr/status` | 读取本机可选依赖、模型与 ffmpeg 就绪状态 |

除此三项外，不修改其他端点、断言或基线规则；`KNOWN_UNIMPLEMENTED` 保持不变。

### 验证

- `python -m pytest tests/contracts/assets/ -k "asr or transcript or search" -q`：41 passed。
- `python -m pytest tests/contracts/projects/test_phase8_frontend_backend_api_gap.py -q`：7 passed。
- `node --test tests/frontend/*.test.mjs`：1,206 passed；`python -m pytest tests/hygiene -q`：113 passed；`ruff check` 覆盖本票改动 Python 文件：通过。
- 本次 Draft PR 的 Python 与 Frontend 主 CI jobs 为 `skipped`，CLA Assistant 通过；UI 浏览器截图验收仍待完成。不将本地结果记作 CI 或浏览器通过。

## 2026-12-12 QIN-706 / GitHub #923

设置页通过服务端接口检查和配置 CLI。下列路径加入前端已实现基线与后端路由基线。

| 方法 | 路径 | 用途 |
|---|---|---|
| GET / PUT | `/api/cli/setup` | 读取或按版本更新 CLI 账户操作配置 |
| GET | `/api/cli/discovery/{provider}` | 发现服务端 Codex、Gemini、Antigravity 或 LibTV CLI 路径 |
| POST | `/api/cli/probe/{provider}` | 检查受支持的 CLI 能否运行 |
| GET | `/api/cli/login-guide/{provider}` | 读取 Gemini 或 Antigravity 的服务端登录指引 |
| GET / POST | `/api/cli/codex/login` | 读取本次登录进度或发起 Codex 设备授权 |
| GET | `/api/cli/codex/login-status` | 探测 Codex 登录状态 |
| GET / POST | `/api/cli/install/codex` | 查询安装状态或发起固定版本安装 |
| GET / POST | `/api/cli/install/gemini` | 查询安装状态或发起 Gemini 与隔离 Node 安装 |
| GET / POST | `/api/cli/install/agy` | 查询安装状态或发起固定版本 Antigravity 安装 |

旧 `GET /api/gemini-cli/status` 继续注册在后端和接口目录，设置页改用按供应商发现的接口。该旧路由登记在后端路由基线和前端无直接路径引用的契约清单。

验证命令为 `python -m pytest -q tests/contracts/projects/test_phase8_frontend_backend_api_gap.py`。

## 2026-12-15 QIN-707 / GitHub #941

资产库新增本地字体库独立工作区，前端消费只读字体家族目录端点。下列路径加入前端已实现基线与后端路由基线。

| 方法 | 路径 | 用途 |
|---|---|---|
| GET | `/api/fonts/library` | 读取本地已登记字体资产的家族目录（只读，需登录） |
| GET | `/api/fonts/families/{family_id}` | 读取单个字体家族详情（只读，不存在返回 404 `FONT_FAMILY_NOT_FOUND`） |

两条路由由 `gw/api/routes_asset_registry.py` 内的 `fonts_router` 承载（`APIRouter(prefix="/api/fonts")`），业务逻辑在 `gw/fonts/service.py`；按结构护栏「同一领域不新增平行路由载体」不新建 `gw/api/routes_fonts.py`。`KNOWN_UNIMPLEMENTED` 保持不变。

验证命令为 `python -m pytest -q tests/contracts/projects/test_phase8_frontend_backend_api_gap.py`。

## 2026-12-28 QIN-825 / GitHub #1197

LibTV CLI 受控安装、登录/退出、模型目录与多账户档案底座落地，下列 12 个唯一归一化路径（对应 15 个 method+path 路由对）加入 `tests/contracts/projects/test_phase8_frontend_backend_api_gap.py` 的 `KNOWN_IMPLEMENTED` 基线。前端 `web/js/modules/api-settings.js` 已全量包含对应路径字面量。

| 方法 | 路径 | 用途 |
|---|---|---|
| GET | `/api/cli/libtv/status` | 探测环境、版本、登录态与档案摘要（L1 安装中降级只读） |
| GET / POST | `/api/cli/libtv/install` | 查询受控安装/升级计划或发起固定 1.2.2 安装/升级 |
| POST | `/api/cli/libtv/install/cancel` | 取消进行中的安装/升级任务 |
| GET | `/api/cli/libtv/models` | 实时拉取 video/image 模型目录（失败不缓存） |
| POST | `/api/cli/libtv/login/phone/start` | 发起托管档案手机验证码登录（拒绝 default） |
| POST | `/api/cli/libtv/login/phone/verify` | 校验 6 位手机验证码并复检状态（拒绝 default） |
| POST | `/api/cli/libtv/login/web/start` | 发起托管档案浏览器 OAuth 登录（链接仅内存返一次） |
| GET | `/api/cli/libtv/login/web/status` | 读取登录任务状态（不返回链接原文） |
| POST | `/api/cli/libtv/login/cancel` | 取消活跃或被动等待登录任务（活跃态不抢 L2 防互锁） |
| POST | `/api/cli/libtv/logout` | 退出托管档案登录并双复检（拒绝 default） |
| GET / POST | `/api/cli/libtv/profiles` | 读取档案列表（含恢复）或同 L3 创建托管档案 |
| PATCH / DELETE | `/api/cli/libtv/profiles/{p}` | CAS 更新名称/默认指向，或外部 L2 保护下删除托管档案 |

### 2026-12-28 增量登记（QIN-826 / GitHub #1198）

为可灵（Kling）CLI 受控分区部署、浏览器 OAuth 登录、账户余额、模型目录与多账户档案管理新增 11 个唯一路径（14 个方法对），均归属治理权限并纳入 `KNOWN_IMPLEMENTED`：

| 方法 | 路径 | 用途 |
|---|---|---|
| GET | `/api/cli/kling/status` | 三条确定性规则探测环境、区域、Node、版本与登录态（L1 安装中降级只读） |
| GET / POST | `/api/cli/kling/install` | 查询 cn/global 双区安装计划或发起受控 0.5.13 安装/升级（必须手动选区） |
| POST | `/api/cli/kling/install/cancel` | 取消指定区域安装/升级并传播至 L1_node 下载 |
| GET | `/api/cli/kling/models` | 实时拉取 who_am_i 模型与参数规格（供 QIN-827 复用，失败不缓存） |
| GET | `/api/cli/kling/account` | 实时读取会员类型与灵感值余额（严格白名单脱敏） |
| POST | `/api/cli/kling/login/start` | 发起托管档案浏览器 OAuth 登录（拒绝 default，链接仅存内存） |
| GET | `/api/cli/kling/login/status` | 只读查询登录状态并向原发起者一次性交付 oauth_url（不抢 L2、不跑 who_am_i） |
| POST | `/api/cli/kling/login/cancel` | 双分支取消活跃或残留登录任务 |
| POST | `/api/cli/kling/logout` | 退出托管档案登录并执行 who_am_i + .credentials 双复检（拒绝 default） |
| GET / POST | `/api/cli/kling/profiles` | 读取档案列表或创建区域不可变的托管档案 |
| PATCH / DELETE | `/api/cli/kling/profiles/{p}` | CAS 更新名称/默认指向（禁止改区），或外部 L2 保护下删除托管档案 |

`KNOWN_UNIMPLEMENTED` 与 `KNOWN_CONTRACT_WITHOUT_FRONTEND_PATH_LITERAL` 保持不变。

## 2026-12-28 QIN-823 / GitHub #1192

素材库来源根菜单与多选工具栏接入 QIN-726 已落地的 VLM 内容标签批处理任务端点，设置页接入 QIN-822 已合入的本地 FP16 ONNX 视觉模型下载端点。下列归一化路径加入 `KNOWN_IMPLEMENTED` 与 `KNOWN_BACKEND_PATHS`：

| 方法 | 路径 | 用途 |
|---|---|---|
| POST | `/api/asset-registry/content-labels/jobs` | 按资源根或勾选素材提交 VLM 内容标签批处理任务（移出 `KNOWN_CONTRACT_WITHOUT_FRONTEND_PATH_LITERAL`） |
| POST / DELETE | `/api/asset-registry/shot-vectors/download` | 异步下载或取消本地 FP16 ONNX 视觉模型权重（前端当前调用 `POST`） |

`KNOWN_UNIMPLEMENTED` 保持不变。其余基线规则不放宽。

验证命令为 `python -m pytest -q tests/contracts/projects/test_phase8_frontend_backend_api_gap.py`。
