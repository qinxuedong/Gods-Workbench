# QIN-688 返工与 GW-DoD-v1 验收证据

- Issue：[#884](https://github.com/qinxuedong/Gods-Workbench/issues/884)
- PR：[#888](https://github.com/qinxuedong/Gods-Workbench/pull/888)
- 验收 HEAD：`c785f737474ce4b86deddc01f99aaa788a00cee2`
- 基线：`origin/master` `aad0b5a2a0961984598ca018aad2a4c9849e915c`；含 QIN-698 修复提交 `ac2711a2`

## §4.1 命令、退出码、输出与同 SHA CI

| 命令 | 退出码 | 结果 |
| --- | ---: | --- |
| `pytest -q tests/contracts/assets/test_qin_688_document_preview_editor_browser.py` | 0 | 9 passed，28.03s |
| `pytest -q tests/contracts/assets/test_phase11_b4_asset_library.py tests/contracts/assets/test_phase12_pdf.py tests/contracts/assets/test_phase12_success_paths.py` | 0 | 60 passed，33.60s |
| `node --test tests/frontend/qin-559-asset-keyboard.test.mjs tests/frontend/qin-610-backquote-preview-toggle.test.mjs` | 0 | 15 passed，25.11s |
| `pytest -q tests/hygiene/test_cleanroom_hygiene.py` | 0 | 55 passed，9.59s |
| `pytest -q tests/hygiene/test_structure_guardrails.py` | 0 | 21 passed，2.15s |
| `python scripts/fix-hygiene-registry.py --check` | 0 | 准入分片检查通过 |
| `ruff check tests/contracts/assets/test_qin_688_document_preview_editor_browser.py` | 0 | All checks passed |
| `git diff --check origin/master` | 0 | 无空白错误 |

同 SHA GitHub CI：[CI run 47798814319](https://github.com/qinxuedong/Gods-Workbench/actions/runs/47798814319) 6/6 jobs 全部 success（含 shard b）；[CLAAssistant run 47798810853](https://github.com/qinxuedong/Gods-Workbench/actions/runs/47798810853) success。两次 run 的 `headSha` 均为 `c785f737474ce4b86deddc01f99aaa788a00cee2`。

## §4.2 真实产品入口与行为

使用真实 Chrome 打开产品入口 `/static/asset-manager.html?embedded=1`，从资产卡片进入 TXT 详情；自动化契约测试以 `TestClient` 逐请求转发到产品应用，没有真实服务端口。测试开始前移除测试态登录遮罩，确保真实点击命中控件。

新契约覆盖 8 格视口矩阵（724 / 900 / 1440 / 1920 × dark / light），检查详情壳体、工具条、正文区、行号、查找区、状态卡、页脚可见、无零宽与横向溢出；90 行样本的首行和末行差值均限制在 1px 内，末行号必须与正文行数相同。缩放到 110% 后再次检查正文溢出及首末行对齐。

另用真实点击验证查找计数与下一项定位、单项及全部替换、加粗 / 斜体 / H1 / H2 / 列表、缩放、剪贴板、保存；保存返回 200，原 UTF-8 BOM 保留。覆盖可编辑、原文件缺失失败并可重试、远程只读失败态、超过 4 MiB 截断只读、PDF iframe 媒体请求 200 且 `application/pdf`。

手工真实浏览器矩阵实测 8/8 格：页面及所有关键组件 `scrollWidth - clientWidth = 0`，首末行差值均 0px，末行号 38/38。截图由隔离合成 TXT 样本生成：

| 视口 | dark | light |
| ---: | --- | --- |
| 724 | [截图](https://raw.githubusercontent.com/qinxuedong/Gods-Workbench/qin-688-evidence/qa-evidence/QIN-688/724-dark.png) | [截图](https://raw.githubusercontent.com/qinxuedong/Gods-Workbench/qin-688-evidence/qa-evidence/QIN-688/724-light.png) |
| 1440 | [截图](https://raw.githubusercontent.com/qinxuedong/Gods-Workbench/qin-688-evidence/qa-evidence/QIN-688/1440-dark.png) | [截图](https://raw.githubusercontent.com/qinxuedong/Gods-Workbench/qin-688-evidence/qa-evidence/QIN-688/1440-light.png) |

## §4.3 反证与恢复

临时将正文网格属性从 `data-detail-text-grid` 改为 `data-detail-text-grid-counterexample`。命令 `pytest -q tests/contracts/assets/test_qin_688_document_preview_editor_browser.py -k 'eight_cell_geometry and dark and 724' --maxfail=1` 按预期退出 1（1 failed，8 deselected），失败定位到关键网格宽度为 0。恢复属性后原命令退出 0（1 passed，8 deselected）。反证改动已撤销，产品提交无该差异。

## §4.4 受影响入口、状态、副作用与断言

- `renderDetailDocumentPreview` / `initializeDetailTextViewer`：正文加载、编辑与只读展示、错误重试、截断提示、PDF 内嵌预览。
- `syncDetailTextGutter` / `setDetailTextZoom`：输入、选择、查找、滚动、缩放时同步行号与活动行；缩放后使用实际 CSS 行高，避免末尾行号漏项。
- 委托点击处理及 `assetManagerApi`：查找 / 替换 / Markdown / 复制 / 保存；正文仍读写原文件，沿用编码与 BOM，`expected_version` 冲突保留草稿并返回 409；版本库只保存历史快照。
- 缺失原文件、远程素材、超上限截断、编辑中、保存完成与 PDF 媒体响应均有实际浏览器状态断言。未删除或 skip 既有断言；本轮没有替换旧断言。

## §4.5 同 SHA 几何与截图

以上截图对应 HEAD `c785f737474ce4b86deddc01f99aaa788a00cee2`。四宽度双主题下详情壳体、工具条、编辑器网格、行号、查找区、状态卡与页脚均有非零宽度；外层及组件横向溢出为 0。默认缩放首末行差 0px；自动化测试在 110% 缩放后继续断言首末行误差不超过 1px、无溢出、末行号等于正文行数。

## §4.6 返工闭环

- 对独立审核评论 [#7439766470](https://github.com/qinxuedong/Gods-Workbench/pull/888#issuecomment-7439766470)：新增真实 Chrome + `TestClient` 契约护栏，覆盖其要求的 8 格矩阵、行号首末对齐、按钮点击、查找替换、编辑 / 只读 / 错误 / 截断状态及 PDF 媒体响应。
- 对浏览器补验评论 [#7440931721](https://github.com/qinxuedong/Gods-Workbench/pull/888#issuecomment-7440931721)：提供 724 与 1440 宽度、dark 与 light 的四张截图链接，并将验收结果绑定本 SHA。
- 缩放护栏发现末尾 gutter 在 110% 下未覆盖全部行；修正为按实际 CSS 行高计算滚动和 gutter，并固定垂直内边距与正文一致。回归测试现验证 90 行正文的首末行和末行号。
- 本票未修改 CI、依赖锁、主准入账本、顶栏分类表或其他 QIN 票文件。
