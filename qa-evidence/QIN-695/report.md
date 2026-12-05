## 独立 QA 报告 · QIN-695 / PR #900

**结论：通过**（网页运行时）。精确 head `d821181712a8a910dc38190dad692d453d18b512`，与 PR head 一致。
**另有票外观察**：本 PR 的一个 CI 红项经复跑判定为 QIN-681 侧栏树的像素采样 flake，与本票改动无交集，见文末归因。

### 环境与方法

- 独立 worktree detached 检出精确 head，验收期间未改产品代码。
- 真实浏览器：Playwright 系统 Chrome + `TestClient(create_app())`，`page.route("**/*")` 逐请求转发。
- 参考画布走真实入口（系统 → 画布资产 → 参考分组 → 卡片双击），详情画布走卡片点击 + `Backquote` 进入，两者共用 `renderDetailMediaCanvas`。
- 参考画布需替换默认项目/画布服务并放行测试态 CSP eval，否则项目读权限过滤会让卡片数为 0（表现为「功能不可用」的假缺陷）。

### 自动化门禁

| 项 | 结果 |
|---|---|
| 票面 Node 窄测 | 17/17 通过 |
| 官方浏览器契约 `test_qin_695_ref_canvas_shortcut_help_browser.py` | 1 passed (10.39s) |
| 全量 node | 1374 tests / 1372 pass / 2 skipped |
| `tests/hygiene` | 113 passed |
| `cleanroom_admission.py` | exit 0（114 admitted，digest `c37610bb…`） |
| ruff 改动行 / `git diff --check` | 0 / 0 |

### AC 对照

- **AC1 默认折叠**：进入即折叠，无可见文字，`aria-label="快捷键提示"`，`aria-expanded="false"`，位置 `left:14px; top:14px`（不再 `bottom` 贴底）；悬停不展开；关闭重进仍折叠（无本地持久化）。
- **AC2 百分比**：折叠时百分比位于图标右侧；缩放变化在折叠与展开两态均更新（实测 33.3% → 101% 同步）。
- **AC3 点击展开/收起**：展开后 6 段提示全部可见且 724 宽不溢出；再次点击可收起。
- **AC4 鼠标离开自动收起**：离开「图标 + 展开条」热区即收起；在画布空白区移动不会重新展开。
- **AC5 不挡点选**：折叠仅图标与百分比 `pointer-events:auto`，其余 `pointer-events:none`；`elementFromPoint` 命中折叠图标（`closest('[data-detail-media-canvas-help-toggle]')`）；画布中心与节点仍可点选，展开/折叠前后选中节点不变。
- **AC6 展开态不被重绘收回**：同一次打开期间缩放引起的重绘保持展开；百分比展开后回到栏尾（`0 <= helpBox.right - scaleBox.right <= 14`）；关闭重进回到折叠。
- **AC7 图片/视频 × 四宽 × 双主题**：参考画布与详情画布 × 图片 × 视频 × 724/900/1440/1920 × dark/light 共 32 组，全部左上锚定、折叠默认、百分比可见、无页面横溢。
- **AC8 回归**：工具栏、缩略图、快捷键本身、提示文案与缩放行为未变；旧的「无视频停靠沉底」「620px 藏提示只留百分比」「整栏 `pointer-events:none`」三处规则均已改为一致口径；无删除或 skip 既有用例。

判据合计 230 项全部 `ok=true`，`PAGE_ERRORS 0`。截图：`695-expanded-1440-dark.png`（展开态图标 + 6 段提示 + 百分比在栏尾）、`695-724-dark-expanded.png`（窄宽展开不溢出）、`695-detail-1920-light-collapsed.png`（详情画布 light 折叠态）。

### 观察项

- 详情画布在 `light` 主题下舞台仍为深色：`.asset-detail-media-canvas-stage{background:#171a18}`、工具栏 `#0d1016`、提示栏 `rgba(24,29,26,.9)` 均为固定深色字面量，属媒体画布的固有深色舞台设计（画布需深色底衬才可辨图），本票只改位置与折叠、不改配色；主题判据以 `html[data-theme]` 与页面背景为准，已通过。
- **桌面安装版对照未做**：本环境无最新桌面安装包，仅网页运行时。

### 票外 CI 红项归因（与本票无关，判定为 CI 环境时序 flake）

- 红项固定在同一作业 `Python contracts shard b-assets-auth-hygiene`，但**三次运行的失败项各不相同**：

| 运行尝试 | 失败项 | 现象 |
|---|---|---|
| 原运行 | `test_qin_692_…ac7_real_page_scroll_top…` | `Page.wait_for_function: Timeout 30000ms exceeded` |
| 重跑 1 | `test_qin_681_…[900-light]` | `短线位置几乎没有金色像素 dash_gold=0` |
| 重跑 2 | `test_qin_681_…[900-dark]` + `test_qin_692_…ac7` | 同上金色像素为 0；`scroll_state["selfScrollable"]` 为 false |

每次其余用例均稳（`1564 passed / 23 skipped / 1 xfailed / 1 xpassed`），只在这两台浏览器用例上抖。

- 本票改动文件只有 `web/css/pages/asset-manager.css`（提示栏定位/可点区域）、`web/js/modules/asset-manager/media-canvas.js`（折叠/展开与忽略热区）与测试/卫生登记，既不碰外壳侧栏树，也不碰资产库列表滚动容器。
- 在精确 head 本地复跑同样用例全部通过：`test_qin_681_…` 整套 16 passed（两次，29.83s），读数 `stageWidth 628 / clip top 224 left 8 right 263 / dashGold 20`，与 CI 失败读数几何**完全一致**，仅金色像素计数为 0；`test_qin_692_…ac7` 与 `[900-dark]` 同时复跑 2 passed（15.01s）。
- 结论：1.5px 高分隔线的像素取样与列表可滚动判定都依赖渲染落定，CI 高负载下取样帧未绘制完成即取样，属测量时序问题；不是本票回归，也不是 QIN-681 / QIN-692 的功能缺陷。
- 建议：该两处用例在取样前补「合成/列表落定」等待（属票外加固，另开票处理），本 PR 侧按 flake 重跑即可；重跑三次仍未绿，故 PR #900 当前 CI 门禁尚未满足，请 owner 或 PM 决定重跑时机。

### 证据

只读证据分支 `qin-695-evidence`：`qa-evidence/QIN-695/`（结果 JSON、三张截图、本报告）。

直链（只读证据分支 `qin-695-evidence`）：

- 结果 JSON：https://raw.githubusercontent.com/qinxuedong/Gods-Workbench/qin-695-evidence/qa-evidence/QIN-695/qa-695-result.json
- 截图：https://raw.githubusercontent.com/qinxuedong/Gods-Workbench/qin-695-evidence/qa-evidence/QIN-695/695-expanded-1440-dark.png ・ https://raw.githubusercontent.com/qinxuedong/Gods-Workbench/qin-695-evidence/qa-evidence/QIN-695/695-724-dark-expanded.png ・ https://raw.githubusercontent.com/qinxuedong/Gods-Workbench/qin-695-evidence/qa-evidence/QIN-695/695-detail-1920-light-collapsed.png
- 验收脚本：https://raw.githubusercontent.com/qinxuedong/Gods-Workbench/qin-695-evidence/qa-evidence/QIN-695/qa_695_browser.py
