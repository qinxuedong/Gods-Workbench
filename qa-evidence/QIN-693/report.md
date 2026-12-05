## 独立 QA 报告 · QIN-693 / PR #896

**结论：通过**（网页运行时）。精确 head `deacc8370b643644d2cb513a4da3030daa0bae90`，与 PR head 一致。

### 环境与方法

- 独立 worktree 以 detached 方式检出精确 head，验收期间未改产品代码（工作区干净）。
- 真实浏览器：Playwright 系统 Chrome + `TestClient(create_app())`，`page.route("**/*")` 逐请求转发到应用（媒体 206 降级 200 并删除 `content-range`）。
- 隔离数据目录与鉴权库，不触碰本机会话；真实入口链路：`assets.html` 外壳 → 内嵌资产库 iframe → 系统 → 画布资产 → 参考分组 → 卡片双击进入参考画布。
- `http://testserver` 非安全上下文，复制帧所需的 `ClipboardItem` / `navigator.clipboard.write` 只在 iframe window 内做桩，复制侧实现未被改写。

### 自动化门禁

| 项 | 结果 |
|---|---|
| 票面 Node 窄测 | 18/18 通过 |
| 官方浏览器契约 `test_qin_693_ref_canvas_frame_paste_browser.py` | 1 passed (8.28s) |
| 全量 node（`tests/frontend/node-files.txt`） | 1383 tests / 1381 pass / 2 skipped / exit 0（两 skip 为既有缺运行时依赖项） |
| `tests/hygiene` | 113 passed |
| `cleanroom_admission.py` | exit 0（114 admitted，digest `be5b5fba…`） |
| ruff 改动行 / `git diff --check` | 0 新增诊断 / 0 |

### 独立浏览器验收（AC 对照）

| AC | 实测 |
|---|---|
| AC1 | 粘贴请求为 `POST /api/asset-registry/import`，multipart 含 `file` 与 `root_id`，无 legacy `path` 字段；`/api/local-assets/upload` 命中 0 次；画布出现新对象且选中（`aria-selected=true`）；状态文案「已粘贴并导入当前素材库：…」；落盘后冷读可见 `ast_0001` |
| AC2 | 夹具确认无旧 `dirs.local`（`AC1.no_dirs_local`），仍走通 AC1 → 回归点成立 |
| AC3 | 无可写来源：文案「当前素材库没有可写的存储来源，请先选择一个本地素材来源」；零导入请求、零 legacy 上传、画布对象数 1→1 |
| AC4 | 注入 500：可见「导入失败（QA 注入）」；画布对象 1→1；registry 计数 5→5（无半成品） |
| AC5 | 资产库刷新后 `ast_0001` 仍在 |
| AC6 | 连续两次粘贴：画布对象 1→3、registry 3→5；导入中关闭画布后重开仍 1（过期结果未写入）；切到另一画布不写入且保留其自身对象 `qa693_async_alt` |
| AC7 | 1500ms / 5000ms 两档：响应前持续「正在把剪贴板图片导入当前素材库…」且对象数不变，返回后 +1 |
| AC8 | 复制当前帧写剪贴板 `image/png`、状态「已复制当前帧 · 0:00」；导出单帧 `qa693-video_frame_0.500.png`；矩阵 8 组（724/900/1440/1920 × dark/light）状态可见、旧文案不再出现、`docOverflowX=0` |

判据合计：主路径 56/56、无可写来源分支 4/4、async 慢档与代际 11/11，全部 `ok=true`；`PAGE_ERRORS 0`。

### 观察项（已记录，不判失败）

- 「帧库」按钮在本夹具下为 `disabled`（缺可写 roots 上下文），该入口的浏览器路径未覆盖，已记为观测项 `AC8.frame_library_disabled`；开启路径由官方契约用例覆盖。
- 视频夹具预热报 `MEDIA_PROCESS_FAILED`，真实解码改用另一段可正常解码的 mp4 完成帧复制与单帧导出。
- **桌面安装版对照未做**：本环境无最新桌面安装包，仅完成网页运行时对照；AC 要求的「安装运行时各测一遍」这一半请由持有安装包的同事补齐。

### 证据

只读证据分支 `qin-693-evidence`：`qa-evidence/QIN-693/`（结果 JSON 三份、截图两张、本报告）。
