# QIN-773 隔离真机四宽双主题与行为验收报告

- 关联 Issue / PR：#1092 / #1094
- DoD：GW-DoD-v1
- 代码基准（merge-base）：`1a7be8ed161c195c57bc6072915829a8d3ccf8f6`
- 验收绑定 head：`733cb50303511d7308d3cd1bafe0b9456e6ee4a9`（Git commit tree `71dcbe836fa69df3e0f75970abe5899395fa05c2`）
- 浏览器：ego-browser（AGENTS §9 指定工具），隔离 `--test` 模式实例（独立临时 `GW_DATA_DIR` / `GW_LOCAL_AUTH_DB` / `GW_VIDEO_DATA_DIR` 与独立 runtime root，与正式/开发实例完全隔离，验收后已停止并清理）
- 页面入口：`/static/embeds/episode-pipeline.html?project_id=...&pipeline_id=...&step=script`（先经 `index.html#gw_trusted=<一次性票据>` 免登建立本地会话，票据与 hash 均未写入截图或报告）
- 采集时间（UTC ISO）：2026-12-23T13:37:15.661Z

## 1. 造数与真实渲染前置

- 在隔离实例通过真实接口创建 `project_type=series` 项目，并通过页面真实创建表单提交创建剧集流水线（`episode-pipelines`）。
- 预置 localStorage 工作台数据使页面自然渲染：剧本正文与创作种子、合法 `script-review` 审核历史（使「按意见修改」按钮渲染）、分镜大纲与 2 个镜头、分镜审核记录。
- 模型预检通过测试态 `GET /api/providers` 桩返回一个已启用文本模型源提供（与前端 `selectedProviderModel` 消费的真实数据结构一致）；聊天生成接口（`/api/chat`、`/api/chat/agent`）在浏览器侧用可控 SSE `ReadableStream` 打桩，产品代码 `episode-pipeline.js` 原样从服务端加载（零源码改写）。
- 主题切换：`localStorage['studio_theme']` 设为 `dark` / `light` 后整页重新加载，由页面内联脚本与 `/static/js/core/theme.js` 原生应用主题类（实测 `dark` 下 `html[data-theme=dark]` 且类 `studio-theme-dark theme-dark`，`light` 下 `html[data-theme=light]` 且类 `theme-light`）。注：剧集嵌入页产品样式 `web/css/pages/episode-pipeline.css:815-824` 将 `--sf-bg` / `--sf-content` 固定为深色硬件面板底色，故浅色模式下底色保持深色硬件面板，按钮、文字与边框对比度清晰可读。

## 2. 四宽（724 / 900 / 1440 / 1920）× 双主题（dark / light）实测表

每一格流程：点击「生成剧本」→ 等待 SSE 请求实际发出 → 连续再点击同一按钮 2 次 → 采集 `running` 几何与计算样式并截图 → 点击「取消本次请求」→ 采集 `canceling` 状态与截图 → 等待慢流断连收尾完成 → 验证按钮解锁、取消按钮移除、非错误 toast。

| 主题 | 宽度 (CSS px) | data-theme / html 主题类 | busy disabled / state / aria-busy | busy 文案 | 取消按钮 (whiteSpace, 父容器 flexWrap) | 水平几何与视口/重叠 | canceling 取消按钮状态 | 取消落定后 |
|---|---|---|---|---|---|---|---|---|
| dark | 724 | dark / `studio-theme-dark theme-dark` | True / `running` / `true` | 「剧本生成中…」 | 取消本次请求 (`nowrap`, `wrap`) | busy x[43,555] / cancel x[567,673]，重叠面积 0，在视口内=True | 取消中…（disabled=True，`canceling`） | False / 移除取消按钮 / 非 error toast「已取消本次请求」 |
| dark | 900 | dark / `studio-theme-dark theme-dark` | True / `running` / `true` | 「剧本生成中…」 | 取消本次请求 (`nowrap`, `wrap`) | busy x[60,714] / cancel x[726,832]，重叠面积 0，在视口内=True | 取消中…（disabled=True，`canceling`） | False / 移除取消按钮 / 非 error toast「已取消本次请求」 |
| dark | 1440 | dark / `studio-theme-dark theme-dark` | True / `running` / `true` | 「剧本生成中…」 | 取消本次请求 (`nowrap`, `wrap`) | busy x[60,460] / cancel x[472,578]，重叠面积 0，在视口内=True | 取消中…（disabled=True，`canceling`） | False / 移除取消按钮 / 非 error toast「已取消本次请求」 |
| dark | 1920 | dark / `studio-theme-dark theme-dark` | True / `running` / `true` | 「剧本生成中…」 | 取消本次请求 (`nowrap`, `wrap`) | busy x[60,660] / cancel x[672,778]，重叠面积 0，在视口内=True | 取消中…（disabled=True，`canceling`） | False / 移除取消按钮 / 非 error toast「已取消本次请求」 |
| light | 724 | light / `theme-light` | True / `running` / `true` | 「剧本生成中…」 | 取消本次请求 (`nowrap`, `wrap`) | busy x[43,555] / cancel x[567,673]，重叠面积 0，在视口内=True | 取消中…（disabled=True，`canceling`） | False / 移除取消按钮 / 非 error toast「已取消本次请求」 |
| light | 900 | light / `theme-light` | True / `running` / `true` | 「剧本生成中…」 | 取消本次请求 (`nowrap`, `wrap`) | busy x[60,714] / cancel x[726,832]，重叠面积 0，在视口内=True | 取消中…（disabled=True，`canceling`） | False / 移除取消按钮 / 非 error toast「已取消本次请求」 |
| light | 1440 | light / `theme-light` | True / `running` / `true` | 「剧本生成中…」 | 取消本次请求 (`nowrap`, `wrap`) | busy x[60,460] / cancel x[472,578]，重叠面积 0，在视口内=True | 取消中…（disabled=True，`canceling`） | False / 移除取消按钮 / 非 error toast「已取消本次请求」 |
| light | 1920 | light / `theme-light` | True / `running` / `true` | 「剧本生成中…」 | 取消本次请求 (`nowrap`, `wrap`) | busy x[60,660] / cancel x[672,778]，重叠面积 0，在视口内=True | 取消中…（disabled=True，`canceling`） | False / 移除取消按钮 / 非 error toast「已取消本次请求」 |

统一验证结论（8/8 格全部成立）：
- 连点后 `/api/chat` 请求数始终 `chatCalls = 1`（重复点击 0 次新增派发）；
- `running` 态按钮 `disabled=true`、`aria-busy="true"`、`data-chat-state="running"`，文案为「剧本生成中…」，存在 `.is-loading.chat-action-busy`，`opacity` 回读见 JSON（实测 `0.72`）；
- 「取消本次请求」按钮可见，`white-space: nowrap`、父容器 `flex-wrap: wrap`，与忙碌按钮水平重叠面积均为 `0`，右边界全部小于对应视口宽度（最紧的 724 宽度下 cancel 右边界约 682px < 724px）；
- 点击取消后 `signal.aborted` 变为 `true`，进入 `canceling`：忙碌按钮与取消按钮均显示「取消中…」且 `disabled=true`（或 `data-chat-state="canceling"`），先提示非错误 toast「正在取消本次请求…」；
- 慢上游收尾（约 1.2s 延迟断流）完成后按钮恢复可点击，取消按钮从 DOM 移除，弹出非错误 toast「已取消本次请求」（`class="episode-toast visible"`，无 `error` 类）。

## 3. 慢延迟窗口（300ms / 2000ms）与迟到旧响应丢弃专项

- 慢延迟窗口（风险表「慢」指定数值 `300ms` 与 `2000ms`）：SSE 流保持挂起，分别在 180ms（300ms 档）与 1000ms（2000ms 档）回读，按钮均 `disabled=true` 且 `chatCalls=1`；再对按钮连续派发 3 次点击后，`chatCalls` 仍均为 `1`（两档都保持只发 1 条请求）。随后点击取消正常解锁。
- 迟到旧响应（上游忽略 `signal` 继续完成）：在 `/api/chat` 请求已真实发出并进入流读取 250ms 后点击「取消本次请求」，打桩流忽略 abort 在约 1.6s 后推送完整 `done` 正文「【迟到结果】这段旧响应正文绝不应写入工作台」。
  - 结果：`scriptOutput` 保持原值未覆盖、`history` 条数未增加（`scriptUnchanged=true`、`historyUnchanged=true`）、按钮恢复 `disabled=false`；
  - 提示：非错误 toast「已取消本次请求」（`cls="episode-toast visible"`，文字颜色 `rgb(237, 218, 179)`，无 `error` 类）。

![取消后迟到响应被丢弃的非错误提示](https://raw.githubusercontent.com/qinxuedong/Gods-Workbench/qin-773-evidence/qa-evidence/QIN-773/QIN-773-dark-1440-late-discarded-toast.png)

## 4. 四宽双主题截图索引（均采集于 head `733cb50303511d7308d3cd1bafe0b9456e6ee4a9`）

| 主题 | 宽度 | running 态 | running 截图 | canceling 态 | canceling 截图 |
|---|---|---|---|---|---|
| dark | 724 | `running` | ![dark 724 running](https://raw.githubusercontent.com/qinxuedong/Gods-Workbench/qin-773-evidence/qa-evidence/QIN-773/QIN-773-dark-724-running.png) | `canceling` | ![dark 724 canceling](https://raw.githubusercontent.com/qinxuedong/Gods-Workbench/qin-773-evidence/qa-evidence/QIN-773/QIN-773-dark-724-canceling.png) |
| dark | 900 | `running` | ![dark 900 running](https://raw.githubusercontent.com/qinxuedong/Gods-Workbench/qin-773-evidence/qa-evidence/QIN-773/QIN-773-dark-900-running.png) | `canceling` | ![dark 900 canceling](https://raw.githubusercontent.com/qinxuedong/Gods-Workbench/qin-773-evidence/qa-evidence/QIN-773/QIN-773-dark-900-canceling.png) |
| dark | 1440 | `running` | ![dark 1440 running](https://raw.githubusercontent.com/qinxuedong/Gods-Workbench/qin-773-evidence/qa-evidence/QIN-773/QIN-773-dark-1440-running.png) | `canceling` | ![dark 1440 canceling](https://raw.githubusercontent.com/qinxuedong/Gods-Workbench/qin-773-evidence/qa-evidence/QIN-773/QIN-773-dark-1440-canceling.png) |
| dark | 1920 | `running` | ![dark 1920 running](https://raw.githubusercontent.com/qinxuedong/Gods-Workbench/qin-773-evidence/qa-evidence/QIN-773/QIN-773-dark-1920-running.png) | `canceling` | ![dark 1920 canceling](https://raw.githubusercontent.com/qinxuedong/Gods-Workbench/qin-773-evidence/qa-evidence/QIN-773/QIN-773-dark-1920-canceling.png) |
| light | 724 | `running` | ![light 724 running](https://raw.githubusercontent.com/qinxuedong/Gods-Workbench/qin-773-evidence/qa-evidence/QIN-773/QIN-773-light-724-running.png) | `canceling` | ![light 724 canceling](https://raw.githubusercontent.com/qinxuedong/Gods-Workbench/qin-773-evidence/qa-evidence/QIN-773/QIN-773-light-724-canceling.png) |
| light | 900 | `running` | ![light 900 running](https://raw.githubusercontent.com/qinxuedong/Gods-Workbench/qin-773-evidence/qa-evidence/QIN-773/QIN-773-light-900-running.png) | `canceling` | ![light 900 canceling](https://raw.githubusercontent.com/qinxuedong/Gods-Workbench/qin-773-evidence/qa-evidence/QIN-773/QIN-773-light-900-canceling.png) |
| light | 1440 | `running` | ![light 1440 running](https://raw.githubusercontent.com/qinxuedong/Gods-Workbench/qin-773-evidence/qa-evidence/QIN-773/QIN-773-light-1440-running.png) | `canceling` | ![light 1440 canceling](https://raw.githubusercontent.com/qinxuedong/Gods-Workbench/qin-773-evidence/qa-evidence/QIN-773/QIN-773-light-1440-canceling.png) |
| light | 1920 | `running` | ![light 1920 running](https://raw.githubusercontent.com/qinxuedong/Gods-Workbench/qin-773-evidence/qa-evidence/QIN-773/QIN-773-light-1920-running.png) | `canceling` | ![light 1920 canceling](https://raw.githubusercontent.com/qinxuedong/Gods-Workbench/qin-773-evidence/qa-evidence/QIN-773/QIN-773-light-1920-canceling.png) |

每张截图对应的 SHA-256、全部计算样式与几何回读、以及迟到丢弃前后完整快照，见同目录 [`four-width-results.json`](https://github.com/qinxuedong/Gods-Workbench/blob/qin-773-evidence/qa-evidence/QIN-773/four-width-results.json)。

## 5. GW-DoD 4.3 改坏反证明细（4 处关键接线）

> 反证均在提交前与当前提交字节完全一致的暂存树（tree `71dcbe836fa69df3e0f75970abe5899395fa05c2`）上执行；改坏后立即用 git 暂存 blob 按字节恢复并校验 SHA-256 一致，恢复后窄测全绿，反证代码从未提交。

| 反证 | 文件 | 改坏退出码 | 改坏后原生结果摘要 |
|---|---|---|---|
| BE-M1-503-detail-pool-summary-removed | `gw/settings/chat.py` | 1（已检出失败） | FAILED tests/contracts/settings/test_qin_773_chat_concurrency_pools.py::test_env_limit_applies_between_requests_via_real_route / 3 failed, 13 passed in 12.55s |
| BE-M2-video-descriptions-misrouted-to-foreground | `gw/asset_registry/video_descriptions.py` | 1（已检出失败） | FAILED tests/contracts/settings/test_qin_773_chat_concurrency_pools.py::test_video_descriptions_video_and_label_jobs_explicitly_use_background_pool / 1 failed, 15 passed in 32.54s |
| FE-M1-chat-lock-registration-removed | `web/js/modules/episode-pipeline.js` | 1（已检出失败） | # pass 0 / # fail 12 |
| FE-M2-stream-and-post-stream-abort-guards-removed | `web/js/modules/episode-pipeline.js` | 1（已检出失败） | # pass 11 / # fail 1 |

恢复后原生复跑：
- 后端：`python -m pytest tests/contracts/settings/test_qin_773_chat_concurrency_pools.py -q --no-header -p no:cacheprovider` → `16 passed in 32.17s`，退出码 `0`。
- 前端：`node --test tests/frontend/qin-773-episode-action-reentry-abort.test.mjs` → `# pass 12` / `# fail 0`，退出码 `0`。

## 6. 观察到的范围外既有基线行为（未改动，供审核知悉）

在隔离实例全新创建流水线的服务端阶段初始状态为 `pending`；`episode-pipeline.js:2244` 既有 `startStageIfNeeded` 仅对 `queued` 等状态调用 `startStage`（未含 `pending`），且 `episode-pipeline.js:2246` 既有 `completeStage` 默认发送 `status: 'succeeded'`（后端 `complete_stage` 仅接受 `completed`/`failed`，见 `gw/episode_pipeline/repository.py:701-703`）。因此全新流水线上剧本正常完成时服务端阶段收尾接口会返回既有 400/409（本地 `scriptOutput` 已先行写入）。上述两行不在本票 diff 内，为遵守可改范围未修改；本票取消路径的按钮解锁、本地不落盘与非错误提示均已实测通过。
