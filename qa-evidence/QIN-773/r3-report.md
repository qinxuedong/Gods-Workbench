# QIN-773 R3 返工真机验收与四宽双主题证据报告

- 代码提交 SHA：`cdc7a56907acb46e4534ef0982a1e6c9b0ff2975`（已合并 `origin/master` `d7fff60ba8d1ecae2f63012f7ba10e1a22e12d7a`）
- 同 SHA CI run：https://github.com/qinxuedong/Gods-Workbench/actions/runs/51524030446
- Owner R3 最小扩权授权记录：https://github.com/qinxuedong/Gods-Workbench/issues/1092#issuecomment-8022303599
- 机器可读汇总：`qa-evidence/QIN-773/r3-verification-summary.json`（与本目录提交同 commit 绑定）

## 1. 验证边界说明

真实 ego-browser（非 Playwright，无源码切片匹配）加载隔离实例的真实 `/static/embeds/episode-pipeline.html` 页面，点击真实按钮并触发真实键盘/鼠标交互；所有 `/stages/*` 请求（start / complete / cancel / stop）100% 透传到独立隔离实例（独立临时 worktree 的 `.local/runtime-dev`）的真实 FastAPI 状态机与 repository 持久化层。仅对 `GET /api/providers` 注入测试文本模型源，对 `POST /api/chat` 与 `POST /api/chat/agent` 返回脚本化 SSE 流以模拟慢窗口、挂起取消、忽略 abort 的迟到完成与 503 容量超限场景。测试票据仅在内存和跳转瞬间使用，未写入任何日志或截图。

## 2. 真机场景验收汇总（S1–S7）

| 场景 | 核心结果 | 结果 |
|---|---|---|
| S1：pending v1 首次生成剧本 | 先 `/start` 后 `/complete`（status `completed`）落库，后端 `completed v3`，写后刷新徽标「已完成」与正文一致 | PASS |
| S2：外部 running v2 后点生成 | 0 次重复 `/start`，直接 `/complete`（`completed`）HTTP 200（非 400），后端落 `completed v3` | PASS |
| S3：pending 首次生成中途取消并重启 | 取消捕获 `canceling`（取消中…），后端落 `failed v3`（非 `cancelled`）、非报错 toast，随后立即重启到 `completed v5` | PASS |
| S4a：pending 首次资产生成正常完成 | 恰好 1 次 `/start` + 1 次 `/complete`（`completed`），无连续 409，后端 `assets completed` | PASS |
| S4b：pending 资产取消与重启 | 资产取消落 `failed`（无 409），随后立即重启正常完成到 `completed` | PASS |
| S5：已 completed 终态后改稿/重生成/资产再提取 | 送审忙态 `剧本送审中…` 无叠字；按意见修改（正常/取消）、重新生成、资产再提取全部 **0 次 `/stages/` 写请求**，后端 `version=3` 不变，本地改稿与历史归档更新且刷新后 DOM/localStorage 保持 | PASS |
| S6：分镜子步骤与分镜审核/按意见重拆 | 「前往步骤 2」「前往步骤 3」引导按钮与胶囊双向点击全部切换 `aria-pressed`；分镜送审 `分镜送审中…` 无叠字、取消非报错；72 分 failed 出现重拆入口；重拆取消不改稿、正常完成修改镜头字段并写 `storyboard-revised` 历史且刷新保持 | PASS |
| S7：回归（慢窗口互锁、503、迟到保护） | 300ms/2000ms 慢窗口组内互锁与连点 0 增发；503 容量超限 1 次请求不重试+错误 toast+解锁；取消未落定连点 0 新发，迟到 62 分结果丢弃并提示非报错「已取消本次请求」，解锁后再送审 91 分正常生效 | PASS |

## 3. 四宽（724/900/1440/1920）× 双主题（dark/light）矩阵

每格均使用真实 CDP 鼠标事件（`Input.dispatchMouseEvent`，点击前经 `elementFromPoint` 命中校验）先点「送审」进入 `running` 并截图，再点「取消本次请求」进入 `canceling`（`取消中…`）并截图。

- 全部 16 格 `data-theme`（dark/light）与视口宽度精确匹配，0 横向溢出（`overflowX=false`）；
- 浅色底盘披露：`episode-pipeline.css:815`（`--sf-bg: #090a0d !important`）及 `:270–279` 为基线固定黑金规则（本票未改 CSS），light 主题下 `<html data-theme="light">` 生效而外层以下面板底盘维持基线黑金。

| 主题 | 宽度 | running 送审按钮状态/文案 | canceling 元素文案 | data-theme | 横向溢出 | 截图（同 commit 目录） | 结果 |
|---|---|---|---|---|---|---|---|
| dark | 724 | `running` / 剧本送审中… / disabled=True | 取消中… | `dark` / `dark` | False | `QIN-773-r3-dark-724-running.png`、`QIN-773-r3-dark-724-canceling.png` | PASS |
| dark | 900 | `running` / 剧本送审中… / disabled=True | 取消中… | `dark` / `dark` | False | `QIN-773-r3-dark-900-running.png`、`QIN-773-r3-dark-900-canceling.png` | PASS |
| dark | 1440 | `running` / 剧本送审中… / disabled=True | 取消中… | `dark` / `dark` | False | `QIN-773-r3-dark-1440-running.png`、`QIN-773-r3-dark-1440-canceling.png` | PASS |
| dark | 1920 | `running` / 剧本送审中… / disabled=True | 取消中… | `dark` / `dark` | False | `QIN-773-r3-dark-1920-running.png`、`QIN-773-r3-dark-1920-canceling.png` | PASS |
| light | 724 | `running` / 剧本送审中… / disabled=True | 取消中… | `light` / `light` | False | `QIN-773-r3-light-724-running.png`、`QIN-773-r3-light-724-canceling.png` | PASS |
| light | 900 | `running` / 剧本送审中… / disabled=True | 取消中… | `light` / `light` | False | `QIN-773-r3-light-900-running.png`、`QIN-773-r3-light-900-canceling.png` | PASS |
| light | 1440 | `running` / 剧本送审中… / disabled=True | 取消中… | `light` / `light` | False | `QIN-773-r3-light-1440-running.png`、`QIN-773-r3-light-1440-canceling.png` | PASS |
| light | 1920 | `running` / 剧本送审中… / disabled=True | 取消中… | `light` / `light` | False | `QIN-773-r3-light-1920-running.png`、`QIN-773-r3-light-1920-canceling.png` | PASS |
