# QIN-688 返工与 GW-DoD-v1 证据（R4 轮：R3 阻断返工 + Shift+滚轮缩放）

- Issue：[#884](https://github.com/qinxuedong/Gods-Workbench/issues/884)
- PR：[#888](https://github.com/qinxuedong/Gods-Workbench/pull/888)
- 验收代码 HEAD：`999efcaeae148ec9ba07457ec98d69ab84343d89`
- 基线：`origin/master` `c2880a1c7883d80fe0ff3405aaeaa6084506b60b`
- 上一审核结论：[R3 CHANGES_REQUESTED](https://github.com/qinxuedong/Gods-Workbench/pull/888#issuecomment-7487469829)（2 项阻断 + 1 项非阻断建议）
- 上一轮报告存档：`report-r2-48aa1563.md`
- 本轮增量：① R3 两阻断 + 一条非阻断建议全部返工（提交 `0650e429` / `d46c222c`）；
  ② 相国追加需求「预览文档时 Shift + 滚轮缩放字号」已实现并单独取证（提交 `999efcae`，见 §4.7）。
- PR 状态：Open / Ready；未合并，等待独立审核官与 QA 按本 SHA 复验。

## §4.1 命令、输出与退出码（在最终代码树 `999efcae` 串行执行）

| 命令 | 结果 |
| --- | --- |
| `py -3.11 -m pytest tests/contracts/assets/test_qin_688_document_preview_editor_browser.py -q --basetemp=.local/tmp/pytest-browser/run` | **13 passed**，102.13s（R3 轮 12 项 + 本轮新增 Shift+滚轮用例 1 项） |
| `py -3.11 -m pytest tests/contracts/assets/test_phase11_b4_asset_library.py tests/contracts/assets/test_phase12_pdf.py tests/contracts/assets/test_phase12_success_paths.py -q` | 62 passed，36.44s |
| `node --test $(cat tests/frontend/node-files.txt)` | 1415 tests，**1413 pass / 0 fail / 2 skipped**，44.63s |
| `node --test tests/frontend/qin-631-native-select-pilot.test.mjs` | 13 passed（60 处冻结原生下拉按新行号基线精确命中） |
| `py -3.11 -m pytest tests/hygiene -q` | 113 passed，16.96s |
| `py -3.11 scripts/fix-hygiene-registry.py --check` | 退出码 0：基础账本钉、逐条哈希与行式白名单均与工作树一致 |
| `py -3.11 tests/hygiene/cleanroom_admission.py .` | 退出码 0；200 issue sets / 186 shards / 114 admitted；digest `73fc309bc1b97f895119a3372dbd7780c699c79a6f38c276c5f8859627704a73` |
| `py -3.11 -m ruff check <改动测试文件>` | `All checks passed!`（退出码 0） |
| `node --check`（`asset-manager.js`、`asset-manager/preview.js`）、`git diff --check` | 退出码 0 |

> 环境备注（如实记录）：本轮首次以默认 `tmp_path` 复跑浏览器契约时，13 项全绿但 pytest 在会话结束清理临时目录阶段
> 被本机安全删除 shim 拦下（`SAFE_DELETE_BULK_CONFIRM_REQUIRED`，343 项），导致**退出码 1 且无汇总行**。
> 该现象与测试结论无关；改用显式 `--basetemp` 复跑后得到 `13 passed in 102.13s` 与退出码 0，上表取后者。


## §4.2 R3 阻断项返工说明

### R3-B1：724/900 真实外壳展开「详情与版本」时格式栏第二行按钮被正文网格拦腰遮挡

- **根因确认**：`@media (max-width:560px)` 曾为 `.asset-detail-viewer-body.is-inspector-open` 写死
  `grid-template-rows: minmax(508px,1fr) minmax(150px,22vh)`。该固定行高与正文台自然最小高度（含空正文 /
  截断 / 保存失败提示条时更高）无关，容器不足时 `head` 与 `.asset-detail-console-formatbar` 被倒压，
  第二行按钮下移并被紧随其后、带不透明背景的 `.asset-detail-text-grid` 覆盖。
- **改法**（`web/css/pages/asset-manager.css`，仅作用于 `max-width:900px` 且 `is-inspector-open` 的正文台）：
  1. 移除 `508px` 凑数行高，`≤560px` 改为 `minmax(0,1fr) minmax(150px,22vh)`；
  2. `.asset-detail-text-console-stage { overflow:auto }`；`.asset-detail-stage-content` 改纵向 flex +
     `height:auto; min-height:100%`；`.asset-detail-text-console-layout { flex:1 0 auto; height:auto }`，
     正文台不再被外层倒压，空间不足时由正文台自身滚动；
  3. `.asset-detail-console-editor-shell` 在该状态固定为
     `grid-template-rows:auto auto auto minmax(120px,1fr) auto`，正文网格最小可视高度 120px。
- **实测**（真 Chrome，`/static/pages/assets.html` 外壳）：724（iframe 452）与 900（iframe 628）下
  `head` / 格式栏 / 下栏纵向压缩量均为 `0`；格式栏按钮底边 < 正文网格顶边；全部格式栏按钮中心
  `elementFromPoint` 命中自身或子节点（无遮挡）；三张状态卡 `scrollHeight - clientHeight = 0`；
  外壳 `scrollHeight <= clientHeight + 1`；空正文（提示条 34px）场景同样零压缩。

### R3-B2：150%–200% 缩放下多位数行号被 42px 固定槽宽水平裁切

- **根因确认**：`preview.js` 在 `setDetailTextZoom()` 里把 `gutter.style.width` 内联写死成 `42px`，
  压过样式表；样式表第一列同样固定 `54px`、`[data-current-line]::after { left:54px }`。
  R3 把缩放改成字号乘算后槽宽不跟随，四位数行号必然被裁。
- **改法**：
  1. 删除内联 `gutter.style.width = '42px'`，改由 CSS 计算；
  2. CSS 以 `--detail-text-gutter-width = max(42px, 基准字号 × zoom × 0.62 × 位数 + 13px)` 统一派生
     **槽宽 / 正文列宽（槽宽 + 12px）/ 当前行高亮左边界**三处；
  3. `syncDetailTextGutter()` 把实际行数位数写入 `--detail-text-gutter-digits`（下限 4 位），
     仅位数变化时重设，避免抖动。
- **实测**（真 Chrome，1440 外壳 iframe 1144，1004 行文档滚到文末使 `1003/1004` 真正渲染）：
  100% 时槽宽 42（与既有基线一致）；150% 时 53.91；200% 时 67.55，`scrollWidth == clientWidth`
  （41/41、53/53、67/67），槽右边界 49 / 66.91 / 80.55 始终小于正文左边界 61 / 78.91 / 92.55，
  正文网格横向溢出 0，行号与正文首行对齐差 0px。

### 非阻断建议：拒绝放弃草稿后的状态栏文案

- `cancelDetailTextEdit()` / `cancelDetailTextVersionEdit()` 现在返回「是否真的退出编辑态」；
  `closeDetailPreview()` 仅在确实退出时写「已取消…再次关闭可退出详情」；
  详情关闭按钮改为 `if (closeDetailPreview()) invalidateDetailTextRequests()`，
  用户拒绝放弃草稿时不再提前作废在途请求。

## §4.3 反证（新增断言确实能抓住原缺陷）

把 `web/css/pages/asset-manager.css` 与 `web/js/modules/asset-manager/preview.js` 临时回退到返工前
（`git checkout HEAD~1 -- <两文件>`），只跑本轮新增/扩写的断言：

```
py -3.11 -m pytest tests/contracts/assets/test_qin_688_document_preview_editor_browser.py \
  -k "real_shell_724_inspector or wide_zoom_gutter" -q
```

结果：**3 failed**（退出码 1），失败点正是两项阻断的判据：

- `assert 15 <= 1`（724 dark / light：格式栏纵向压缩 15px —— R3-B1）
- `assert 44 <= (41 + 1)`（1440：行号槽 `scrollWidth=44 > clientWidth=41` —— R3-B2）

`git checkout HEAD -- <两文件>` 还原后复跑同一文件：**12 passed**，且 `git diff --quiet` 为真
（反证差异未留在产品分支）。

**本轮新增交互的反证**（只跑新增用例，临时删掉 `preview.js` 中 `type === 'text' && event.shiftKey`
的接管分支）：

```
py -3.11 -m pytest tests/contracts/assets/test_qin_688_document_preview_editor_browser.py \
  -k "shift_wheel" -q
```

结果：**1 failed, 12 deselected**（退出码 1），失败点 `assert zoomed_in != "100%"` →
`AssertionError: 100%` / `assert '100%' != '100%'`——即删除实现后按 Shift 滚轮完全不生效，
证明该用例确实在验证新行为而非既有行为。随后从备份恢复 `preview.js`，`node --check` 通过，
全量 13 项转绿。

## §4.4 同 SHA 几何实测（`r4-guards-raw.json`：八格 + 提示条 + 200% 缩放）

采集脚本 `capture_evidence.py` 已在**交付 SHA `999efcae` 代码树上重采**（截图与读数同批产出）。
与上一提交 `d46c222c` 的旧读数逐字段对比：18 格 × 全部几何字段**零数值差异**
（唯一差别是新增的 `renderedLastLine` 字段，旧文件没有该键），即本轮 Shift+滚轮改动未影响任何几何。

| 用例 | iframe 宽 | 外壳高 | 正文网格高 | head 压缩 | 格式栏压缩 | 下栏压缩 | 外壳溢穿 | 正文台滚动 | 按钮底/网格顶 | 按钮中心未命中 | 状态卡压缩 | 行号槽 cw/sw@字号 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `724-dark-inspector` | 452 | 400.78 | 120.00 | 0 | 0 | 0 | 0 | 42 | 195.2 / 200.2 | 空 | 0/0/0 | 41/41@9.5px |
| `724-dark-notice` | 452 | 434.78 | 120.00 | 0 | 0 | 0 | 0 | 76 | 195.2 / 234.2 | 空 | 0/0/0 | 41/41@9.5px |
| `724-light-inspector` | 452 | 400.78 | 120.00 | 0 | 0 | 0 | 0 | 42 | 195.2 / 200.2 | 空 | 0/0/0 | 41/41@9.5px |
| `724-light-notice` | 452 | 434.78 | 120.00 | 0 | 0 | 0 | 0 | 76 | 195.2 / 234.2 | 空 | 0/0/0 | 41/41@9.5px |
| `900-dark-inspector` | 628 | 354.78 | 120.00 | 0 | 0 | 0 | 0 | 39 | 153.8 / 159.8 | 空 | 0/0/0 | 41/41@11px |
| `900-dark-notice` | 628 | 388.78 | 120.00 | 0 | 0 | 0 | 0 | 73 | 153.8 / 193.8 | 空 | 0/0/0 | 41/41@11px |
| `900-light-inspector` | 628 | 354.78 | 120.00 | 0 | 0 | 0 | 0 | 39 | 153.8 / 159.8 | 空 | 0/0/0 | 41/41@11px |
| `900-light-notice` | 628 | 388.78 | 120.00 | 0 | 0 | 0 | 0 | 73 | 153.8 / 193.8 | 空 | 0/0/0 | 41/41@11px |
| `1440-dark-inspector` | 1144 | 610.00 | 409.22 | 0 | 0 | 0 | 0 | 0 | 153.8 / 159.8 | 空 | 0/0/0 | 41/41@11px |
| `1440-dark-notice` | 1144 | 610.00 | 375.22 | 0 | 0 | 0 | 0 | 0 | 153.8 / 193.8 | 空 | 0/0/0 | 41/41@11px |
| `1440-dark-zoom200` | 1144 | 610.00 | 409.22 | 0 | 0 | 0 | 0 | 0 | 153.8 / 159.8 | 空 | 0/0/0 | **67/67@22px** |
| `1440-light-inspector` | 1144 | 610.00 | 409.22 | 0 | 0 | 0 | 0 | 0 | 153.8 / 159.8 | 空 | 0/0/0 | 41/41@11px |
| `1440-light-notice` | 1144 | 610.00 | 375.22 | 0 | 0 | 0 | 0 | 0 | 153.8 / 193.8 | 空 | 0/0/0 | 41/41@11px |
| `1440-light-zoom200` | 1144 | 610.00 | 409.22 | 0 | 0 | 0 | 0 | 0 | 153.8 / 159.8 | 空 | 0/0/0 | **67/67@22px** |
| `1920-dark-inspector` | 1624 | 790.00 | 589.22 | 0 | 0 | 0 | 0 | 0 | 153.8 / 159.8 | 空 | 0/0/0 | 41/41@11px |
| `1920-dark-notice` | 1624 | 790.00 | 555.22 | 0 | 0 | 0 | 0 | 0 | 153.8 / 193.8 | 空 | 0/0/0 | 41/41@11px |
| `1920-light-inspector` | 1624 | 790.00 | 589.22 | 0 | 0 | 0 | 0 | 0 | 153.8 / 159.8 | 空 | 0/0/0 | 41/41@11px |
| `1920-light-notice` | 1624 | 790.00 | 555.22 | 0 | 0 | 0 | 0 | 0 | 153.8 / 193.8 | 空 | 0/0/0 | 41/41@11px |

说明：

- 「正文台滚动」列是正文台自身的可滚动余量（`stage.scrollHeight - clientHeight`）。724 / 900 展开版本侧栏后，
  控制台自然高度大于可视区，**改由正文台自身滚动承载页脚与状态卡下半部**；1440 / 1920 展开态无需滚动。
  这是 R3 报告建议的「内部容器放开高度裁切 + `overflow:auto`」路径，全部实测为零压缩、零遮挡、零外壳溢穿。
- 900 展开态正文网格由返工前的 `81.6px`（不足 4 行）提升为 `120px`（≥ 4 行可读），回应 R3 的补充观察。

## §4.5 截图（同 SHA）

- 724 dark / light：![724 dark](https://raw.githubusercontent.com/qinxuedong/Gods-Workbench/qin-688-evidence/qa-evidence/QIN-688/r4-inspector-724-dark.png) ![724 light](https://raw.githubusercontent.com/qinxuedong/Gods-Workbench/qin-688-evidence/qa-evidence/QIN-688/r4-inspector-724-light.png)
- 900 dark / light：![900 dark](https://raw.githubusercontent.com/qinxuedong/Gods-Workbench/qin-688-evidence/qa-evidence/QIN-688/r4-inspector-900-dark.png) ![900 light](https://raw.githubusercontent.com/qinxuedong/Gods-Workbench/qin-688-evidence/qa-evidence/QIN-688/r4-inspector-900-light.png)
- 1440 dark / light：![1440 dark](https://raw.githubusercontent.com/qinxuedong/Gods-Workbench/qin-688-evidence/qa-evidence/QIN-688/r4-inspector-1440-dark.png) ![1440 light](https://raw.githubusercontent.com/qinxuedong/Gods-Workbench/qin-688-evidence/qa-evidence/QIN-688/r4-inspector-1440-light.png)
- 1920 dark / light：![1920 dark](https://raw.githubusercontent.com/qinxuedong/Gods-Workbench/qin-688-evidence/qa-evidence/QIN-688/r4-inspector-1920-dark.png) ![1920 light](https://raw.githubusercontent.com/qinxuedong/Gods-Workbench/qin-688-evidence/qa-evidence/QIN-688/r4-inspector-1920-light.png)
- 空正文提示条 724 / 900：![724 notice](https://raw.githubusercontent.com/qinxuedong/Gods-Workbench/qin-688-evidence/qa-evidence/QIN-688/r4-notice-724-dark.png) ![900 notice](https://raw.githubusercontent.com/qinxuedong/Gods-Workbench/qin-688-evidence/qa-evidence/QIN-688/r4-notice-900-dark.png)
- 1440 200% 缩放（1004 行）：![1440 zoom200 dark](https://raw.githubusercontent.com/qinxuedong/Gods-Workbench/qin-688-evidence/qa-evidence/QIN-688/r4-zoom200-1440-dark.png) ![1440 zoom200 light](https://raw.githubusercontent.com/qinxuedong/Gods-Workbench/qin-688-evidence/qa-evidence/QIN-688/r4-zoom200-1440-light.png)

原始读数：`qa-evidence/QIN-688/r4-guards-raw.json`。

## §4.6 范围与红线

- 改动文件：`web/css/pages/asset-manager.css`、`web/js/modules/asset-manager/preview.js`、
  `web/js/modules/asset-manager.js`（仅关闭流程的布尔回传）、
  `tests/contracts/assets/test_qin_688_document_preview_editor_browser.py`、
  `tests/frontend/qin-631-native-select-pilot.test.mjs`（`preview.js` 行位移导致的原生 select 基线行号同步：
  标识与列位置不变，未新增或删除任何裸 `<select>`）、
  `docs/guides/KEYBOARD-SHORTCUTS.md`（Shift + 滚轮条目）、
  `tests/hygiene/fixtures/admissions/issue-556.json`（仅该文档条目的 `sha256` 重算）。
- 零触碰 `.github/workflows/ci.yml`、lock 文件、`cleanroom_admission_metadata.json`、
  `ADMISSION_BASE_METADATA_SHA256`、基础准入账本与 QIN-687 分类表。
- 未删除或 skip 任何既有断言；`qin-610` Backquote 进出编辑合同回归通过。
- 本环境无桌面安装包，桌面安装版对照仍由 QA 独立执行。

## §4.7 追加需求：预览文档时 Shift + 滚轮缩放正文字号

- **范围**：相国在 R3 返工期间追加的确切需求——「在预览文档时，可通过 Shift + 滚轮缩放查看文字大小」。
- **实现**（`web/js/modules/asset-manager/preview.js`，纯新增，不改既有缩放路径）：
  1. 新增 `adjustDetailTextZoomByWheel(event)`：`preventDefault()` 后按滚轮方向取 `±0.05`，
     复用 `setDetailTextZoom()` 这一唯一档位入口（与右下角滑杆、`−`/`＋`、重置按钮共用，
     天然继承 `75%`–`200%` 夹取与 `lineHeight` / 行号槽联动）；
  2. 60ms 节流，避免高精度触控板一次手势把档位一路甩到端值；
  3. 触发条件收紧为三条同时成立：预览类型为 `text`、`event.shiftKey` 为真、
     `event.target` 落在 `.asset-detail-text-console-stage` 内。未按 Shift 时**完全不拦截**，
     正文照常滚动；滚在版本侧栏 / 素材详情栏上不改变字号。
- **实测**（真 Chrome 1440×900，`shiftwheel-raw.json`，dark / light 读数逐项相同）：

| 阶段 | 缩放标签 | 滑杆值 | 正文字号 | 行高 | 行号槽宽 | 正文 scrollTop |
| --- | --- | --- | --- | --- | --- | --- |
| 初始 | 100% | 1 | 12.00 | 24 | 42.00 | 0 |
| 不按 Shift 向下滚 240 | 100% | 1 | 12.00 | 24 | 42.00 | **240**（原生滚动，字号不变） |
| Shift + 向上滚 3 格 | **115%** | 1.15 | **13.80** | **27.60** | 44.36 | 0（缩放不吃滚动） |
| Shift + 向下滚到底 | **75%** | 0.75 | **9.00** | **18.00** | 42.00 | 0（下限精确夹取） |
| 指针移到版本侧栏 + Shift 滚 | 75%（不变） | 0.75 | 9.00 | 18.00 | 42.00 | 0（作用域外不生效） |

  字号 `13.8 = 12 × 1.15`、`9 = 12 × 0.75`，行高与字号严格 2 倍同步；行号槽随缩放窄幅跟随
  （44.36 ≈ `11 × 1.15 × 0.62 × 4 + 13`），未出现裁切（§4.4 的 `cw == sw` 判据覆盖）。

- **截图（同 SHA，1440 dark / light）**：
  100% → ![100 dark](https://raw.githubusercontent.com/qinxuedong/Gods-Workbench/qin-688-evidence/qa-evidence/QIN-688/r4-shiftwheel-1440-dark-100.png)
  ![100 light](https://raw.githubusercontent.com/qinxuedong/Gods-Workbench/qin-688-evidence/qa-evidence/QIN-688/r4-shiftwheel-1440-light-100.png)
  Shift 放大后 115% → ![zoomin dark](https://raw.githubusercontent.com/qinxuedong/Gods-Workbench/qin-688-evidence/qa-evidence/QIN-688/r4-shiftwheel-1440-dark-zoomin.png)
  ![zoomin light](https://raw.githubusercontent.com/qinxuedong/Gods-Workbench/qin-688-evidence/qa-evidence/QIN-688/r4-shiftwheel-1440-light-zoomin.png)
  Shift 缩小到 75% → ![75 dark](https://raw.githubusercontent.com/qinxuedong/Gods-Workbench/qin-688-evidence/qa-evidence/QIN-688/r4-shiftwheel-1440-dark-75.png)
  ![75 light](https://raw.githubusercontent.com/qinxuedong/Gods-Workbench/qin-688-evidence/qa-evidence/QIN-688/r4-shiftwheel-1440-light-75.png)

- **文档**：`docs/guides/KEYBOARD-SHORTCUTS.md`「详情预览」一节补一条快捷键说明（含作用域与
  「不按 Shift 仍滚动正文」的边界）。该文档属 `docs/**` 洁净室准入文件，本轮按最小改动只更新
  `tests/hygiene/fixtures/admissions/issue-556.json` 中**该条目**的 `sha256`
  （`e0fc1d19…` → `2340aef2…`），基础账本、`cleanroom_admission_metadata.json` 与
  `ADMISSION_BASE_METADATA_SHA256` 均未改动，`--check` 与 `pytest tests/hygiene` 113 项全绿。
- **回归**：既有 `−` / `＋` / 滑杆 / 重置四条入口与编辑态、历史版本态的缩放读数在 §4.4 同 SHA
  矩阵中未变；`qin-631` 原生下拉行式白名单按 `preview.js` 新行号同步后 13 项全绿，未新增裸 `<select>`。

