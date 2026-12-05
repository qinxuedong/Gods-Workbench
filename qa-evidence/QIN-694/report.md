## 独立 QA 报告 · QIN-694 / PR #897

**结论：通过**（网页运行时）。精确 head `49e16aad68932c60277ededb0964f5528020c568`，与 PR head 一致。

### 环境与方法

- 独立 worktree detached 检出精确 head，验收期间未改产品代码。
- 真实浏览器：Playwright 系统 Chrome + `TestClient(create_app())`，`page.route("**/*")` 全量转发；真实入口 `assets.html` 外壳 + 内嵌资产库 iframe，**不是裸 iframe**，四宽均含外壳侧栏展开后的内容区。
- 计数与 facets 在路由层伪造（`categories` / `kinds` 用英文 id：image 3000 / video 2500 / audio 1000 / document 700 / model 200 / font 60 / other 20 / lut 10，合计 7,480），避免 DOM 注入被产品重渲染覆盖。
- 判断式按票面口径：`W = min(A, max(I, (A-96)*2/3+96))`；`I > A` → 横滚；`W == I` → 铺满固有宽；其余 → 2/3 收束。

### 自动化门禁

| 项 | 结果 |
|---|---|
| 票面 Node 窄测 | 77/77 通过 |
| 官方浏览器契约 `test_qin_694_type_chips_narrow_layout.py` | 19 passed (57.67s) |
| 全量 node | 1384 tests / 1382 pass / 2 skipped |
| `tests/hygiene` | 113 passed |
| `cleanroom_admission.py` | exit 0（114 admitted，digest `4b87d6ca…`） |
| ruff 改动行 / `git diff --check` | 0 / 0 |

### 布局模式实测（A=可用宽，I=固有宽，W=实测行宽）

| 窗口 | 侧栏 | iframe 宽 | A | I | 模式 | W |
|---|---|---|---|---|---|---|
| 724 | 展开 | 452 | 432 | 1200 | scroll | 432 |
| 724 | 收起 | 708 | 688 | 1200 | scroll | 688 |
| 900 | 展开 | 628 | 608 | 1200 | scroll | 608 |
| 900 | 收起 | 884 | 864 | 1200 | scroll | 864 |
| 1440 | 展开 | 1144 | 1124 | 1200 | scroll | 1124 |
| 1440 | 收起 | 1400 | 1380 | 1200 | expanded | 1200 |
| 1920 | 展开 | 1624 | 1604 | 1200 | expanded | 1200 |
| 1920 | 收起 | 1880 | 1860 | 1200 | constrained | 1272 |

八组与 dark / light 两主题共 16 组，全部满足公式；`docOverflowX = 0`。

### AC 对照

- **AC1 卡规格**：`min-height 44px`、`padding 5px 9px`、名称 12px、计数 14px 等宽、占比/徽标 11px、图标容器 16px / SVG 13px、圆角 9px、卡间距 8px —— 16 组逐卡量测一致，未缩小。
- **AC2 完整单行**：名称与计数均 `nowrap`、无裁切（`scrollWidth <= clientWidth + 1`），主卡千分位显示 `7,480`，类型名完整。
- **AC3 2/3 收束**：仅空间充裕时维持 2/3 与右侧留白；`constrained` 档 W=1272 且右侧留白保留，不再出现「右侧空闲、左侧挤死」。
- **AC4 扩到 100%**：`expanded` 档 W=I=1200，单卡固有尺寸不变，主卡未被裁切。
- **AC5 滚轮横滚**：`scroll` 档悬停本排滚轮使 `scrollLeft` 由 0 增至采样峰值 `> 0`，页面纵向滚动与下方列表滚动均未被带动；`Shift+滚轮` 仍调整预览大小、不改卡宽。
- **AC6 选中态**：横滚与 2/3→100% 切换后 `.active` / `aria-pressed`、类型色描边与计数均保留。
- **AC7 四宽 + 双主题**：共 16 组全通过（含侧栏展开后内容区）。
- **AC8 回归**：下方工具条、网格卡片、侧栏树、页脚行为未变；既有 QIN-531 / 566 / 580 / 606 断言仅做最小等价更新，无删除或 skip。

判据合计 240 项全部 `ok=true`，`PAGE_ERRORS 0`。截图 `694-724-expanded-dark.png` 目视：类型卡单排、名称与千分位计数完整单行、右侧为裁切起点（即可横滚）。

### 观察项

- 1920 收起态部分卡图标为懒渲染，`svgBox` 可能为空，判据按「为空或宽 13px」判定。
- 采样时序陷阱：`set_viewport_size` 回切会触发产品重渲染并清零 `scrollLeft`，必须等布局落定后再滚并取多次采样峰值，首测的 0/0 属测量时序问题而非产品缺陷。
- **桌面安装版对照未做**：本环境无最新桌面安装包，仅网页运行时。

### 证据

只读证据分支 `qin-694-evidence`：`qa-evidence/QIN-694/`（结果 JSON、两组截图、本报告）。
