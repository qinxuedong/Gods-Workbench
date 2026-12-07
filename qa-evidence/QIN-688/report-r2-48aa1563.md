# QIN-688 返工与 GW-DoD-v1 证据

- Issue：[#884](https://github.com/qinxuedong/Gods-Workbench/issues/884)
- PR：[#888](https://github.com/qinxuedong/Gods-Workbench/pull/888)
- 验收代码 HEAD：`48aa156383e2b005f22234f01773a487f40728b5`
- 基线：`origin/master` `c2880a1c7883d80fe0ff3405aaeaa6084506b60b`
- PR 状态：Open / Ready；未合并。

## §4.1 命令、输出、退出码与同 SHA CI

以下均在最终代码树执行，命令退出码均为 0；反证用例按预期返回 1，详见 §4.3。

| 命令 | 结果 |
| --- | --- |
| `py -3.11 -m pytest tests/contracts/assets/test_qin_688_document_preview_editor_browser.py -q` | 11 passed，38.32s |
| `py -3.11 -m pytest tests/contracts/assets/test_phase11_b4_asset_library.py tests/contracts/assets/test_phase12_pdf.py tests/contracts/assets/test_phase12_success_paths.py -q` | 62 passed，36.10s |
| `node --test tests/frontend/qin-559-asset-keyboard.test.mjs tests/frontend/qin-610-backquote-preview-toggle.test.mjs` | 19 passed，26.67s |
| `node --test tests/frontend/qin-631-native-select-pilot.test.mjs` | 13 passed；60 个冻结原生下拉命中原行号基线 |
| `node --test tests/frontend/typography-governance.test.mjs` | 15 passed |
| `py -3.11 -m pytest tests/hygiene -q` | 113 passed，14.91s |
| `py -3.11 tests/hygiene/cleanroom_admission.py` | 退出码 0；200 issue sets / 186 shards / 114 admitted；digest `d3a43b04d7d665b139b4678b1978960d0da306a8798feb6e7e0a041716c78917` |
| `py -3.11 scripts/fix-hygiene-registry.py --check` | 退出码 0 |
| 改动行 Ruff（对比 `origin/master`） | 6 个 Python 文件；新增/改动行诊断 0 |
| `node --check`（`preview.js`、`settings.js`）；`git diff --check origin/master` | 退出码 0 |

最终 SHA GitHub CI：[run 47840898019](https://github.com/qinxuedong/Gods-Workbench/actions/runs/47840898019) 6/6 jobs success；[CLAAssistant run 47840894466](https://github.com/qinxuedong/Gods-Workbench/actions/runs/47840894466) success。两个 run 的 `headSha` 均为 `48aa156383e2b005f22234f01773a487f40728b5`。

## §4.2 真实浏览器入口与行为

以真实 Chrome 执行 `test_qin_688_document_preview_editor_browser.py`，产品请求经隔离 `TestClient` 路由转发；不是 DOM stub。八格截图矩阵覆盖 `/static/asset-manager.html?embedded=1` 的 724 / 900 / 1440 / 1920 × dark / light。检查正文网格、工具条、查找替换区、三张状态卡、页脚、无横向溢出及首末行行号对齐；缩放 80% / 150% / 200% 后检查对齐与溢出，并在 150% 缩放下进入编辑态复核。

真实产品外壳 `/static/pages/assets.html` 另以 724×900 验收（iframe 实测 440–460px）：点开「详情与版本」后内部详情及恢复按钮立即可见；正文网格高度至少 120px，格式工具条和底栏可见，三张状态卡均非零宽，gutter 与正文首行差不超过 1px。

浏览器行为覆盖延迟恢复 A 后切到 B 再放行：B 的正文、expected_version 与缓存不被 A 污染；点击取消脏草稿弹出确认，拒绝确认保留草稿、确认后才丢弃；查找替换、Markdown、缩放、复制、保存、读取失败重试、远程只读、4 MiB 截断只读及 PDF 原生媒体响应均有断言。PDF 请求为 200、`application/pdf`。

## §4.3 关键接线反证

临时将当前正文网格接线 `data-detail-text-grid` 改为错误属性，运行：

`py -3.11 -m pytest tests/contracts/assets/test_qin_688_document_preview_editor_browser.py -k "eight_cell_geometry and dark and 724" --maxfail=1 -q`

结果按预期 1 failed，说明真实网格缺失会被几何护栏拦住。随后按字节恢复 `preview.js`，相同文件已通过 11/11；`git diff --quiet` 确认反证没有留下产品差异。

## §4.4 入口、状态、副作用与断言

- `loadDetailViewerText`、版本列表/单版本读取、删除与恢复：请求 token 绑定查看器状态、素材主体和正文 key；切页、关闭、重开、A→B→A 后的迟到响应不能更新错误素材或缓存。
- 版本恢复成功后更新当前正文、`expected_version`、状态与缓存，并使旧正文/版本请求失效；外部写入竞争按 `VERSION_CONFLICT` 返回并保留草稿。
- 点击「详情与版本」会同步展开内部详情栏；只读、编辑、读取失败、截断、保存错误与版本历史分别断言。
- 缩放使用组件语义 token 与 `--detail-text-zoom`，行距和 gutter 保持同步；避免新增动态字号赋值并保留原生下拉治理冻结行号。
- 脏草稿取消有二次确认；确认框被拒绝时不清除草稿。未删除或 skip 既有断言。

## §4.5 同 SHA 几何与截图

八格浏览器矩阵和外壳补验均绑定 HEAD `48aa156383e2b005f22234f01773a487f40728b5`。矩阵中首末行误差不超过 1px、横向溢出为 0；真实外壳 724px 的正文高度、控制区、状态卡、版本恢复入口与行号均满足门槛。

| 宽度 | dark | light |
| ---: | --- | --- |
| 724 | [截图](https://raw.githubusercontent.com/qinxuedong/Gods-Workbench/qin-688-evidence/qa-evidence/QIN-688/matrix-724-dark-48aa1563.png) | [截图](https://raw.githubusercontent.com/qinxuedong/Gods-Workbench/qin-688-evidence/qa-evidence/QIN-688/matrix-724-light-48aa1563.png) |
| 900 | [截图](https://raw.githubusercontent.com/qinxuedong/Gods-Workbench/qin-688-evidence/qa-evidence/QIN-688/matrix-900-dark-48aa1563.png) | [截图](https://raw.githubusercontent.com/qinxuedong/Gods-Workbench/qin-688-evidence/qa-evidence/QIN-688/matrix-900-light-48aa1563.png) |
| 1440 | [截图](https://raw.githubusercontent.com/qinxuedong/Gods-Workbench/qin-688-evidence/qa-evidence/QIN-688/matrix-1440-dark-48aa1563.png) | [截图](https://raw.githubusercontent.com/qinxuedong/Gods-Workbench/qin-688-evidence/qa-evidence/QIN-688/matrix-1440-light-48aa1563.png) |
| 1920 | [截图](https://raw.githubusercontent.com/qinxuedong/Gods-Workbench/qin-688-evidence/qa-evidence/QIN-688/matrix-1920-dark-48aa1563.png) | [截图](https://raw.githubusercontent.com/qinxuedong/Gods-Workbench/qin-688-evidence/qa-evidence/QIN-688/matrix-1920-light-48aa1563.png) |

真实 `assets.html` 外壳 724×900：[截图](https://raw.githubusercontent.com/qinxuedong/Gods-Workbench/qin-688-evidence/qa-evidence/QIN-688/shell-724-dark-48aa1563.png)。外壳在 dark/light 测试参数下均执行布局断言；矩阵截图分别呈现两个主题。

## §4.6 审核与 QA 返工闭环

- 独立审核 [#7439766470](https://github.com/qinxuedong/Gods-Workbench/pull/888#issuecomment-7439766470) 的真实 Chrome、四宽双主题、PDF 与交互证据已补齐；R2 [#7480082547](https://github.com/qinxuedong/Gods-Workbench/pull/888#issuecomment-7480082547) 指出的 pending_write 竞争、Cleanroom 失败对账、请求代际、缩放几何、取消草稿与错误清理均纳入实现或回归护栏。获批设计表排除的 Scene / Token 装饰仍未加入。
- QA [#7480702226](https://github.com/qinxuedong/Gods-Workbench/pull/888#issuecomment-7480702226) 四项必改已覆盖：迟到恢复不能跨素材污染正文/版本/cache；详情入口立即展开；真实外壳窄视口正文、控件、状态卡和行号通过；取消脏稿确认且拒绝后保留。
- 修复首轮 CI 发现的两项兼容问题：冻结原生 `<select>` 基线行号恢复；缩放采用语义字号 token，排版门禁通过。未改门禁测试、CI、lock、基础准入账本、分类表或邻票文件。
- 当前环境没有可供本地启动的桌面安装包；本报告只记录网页 Chrome 验证，桌面安装版对照仍请 QA 按项目流程执行。

## 当前交付状态

- 最新代码 SHA：`48aa156383e2b005f22234f01773a487f40728b5`
- 同 SHA CI 6/6 与 CLA 全绿，绑定 §4.1 run；PR 保持 Open / Ready、未合并。Issue #884 的 `needs-fix` 已在 PR 正文、返工回复、同 SHA CI/CLA 与本报告同步后按授权移除，其他流程标签保留；交付评论 [#7485939135](https://github.com/qinxuedong/Gods-Workbench/issues/884#issuecomment-7485939135) 已提请独立审核与 QA 按当前 SHA 验收。
- PR #888 保持 Open / Ready；不合并，不代打审核通过或 QA通过。
